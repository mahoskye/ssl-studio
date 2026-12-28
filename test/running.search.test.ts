// The everyday tasks `find` and `replace` (docs/qa/README.md), in the running app: searching over the files of the
// workspace, and replacing in them.
import { expect, test } from "bun:test";
import { DOUBLE, inApp, RIGHT, type RunningApp } from "./runningApp";

const RAIN = '/* Rain by day;\n:PROCEDURE RainOf;\n:PARAMETERS sStation;\n:DECLARE nRain, nRainfall;\n\n\tnRain := 0;\n\n\t:RETURN nRain;\n:ENDPROC;\n';
const STATIONS = {
	"src/Rain/Totals.ssl": RAIN,
	"src/Rain/Totals.old.ssl": "/* rain;\n",
	"src/Snow/Depth.ssl": "/* Snow and rain;\n:PROCEDURE Depth;\n:RETURN 0;\n:ENDPROC;\n",
	"docs/rain.md": "# Rain\n\nThe rain gauge.\n",
	"registry/stations.csv": "Station,Kind\r\nS-01,rain\r\nS-02,\r\n",
	"out/rain.txt": "rain rain\n",
	".gitignore": "out/\n",
};

/** The rows of the results: a file with how many matches it has, and under an open one its lines. */
const rows = async (app: RunningApp) => [...(await app.look("[aria-label='Search results']")).matchAll(/treeitem "(.*?)"(?= [{(]|$)/gm)].map((row) => row[1]!);
/** The files only, each with its folder and its number. */
const files = async (app: RunningApp) => (await rows(app)).filter((row) => !/^\d+ /.test(row));
const finds = async (app: RunningApp, says: string, list: string[]) => {
	// A row under the pointer has its buttons where the number is.
	await app.hover({ x: 1000, y: 300 });
	let now = "";
	const wanted = `${says}: ${list.join(", ")}`;
	await app.until(() => `the results are\n${wanted}\nThey are\n${now}`, async () => {
		const status = (await app.look("[data-panel=search] [role=status]")).split("\n").find((line) => /result/.test(line)) ?? "";
		return (now = `${status}: ${(await files(app)).join(", ")}`) === wanted;
	});
};
/** Until the results stand under the names of their procedures. Those come after the results, and move them down under the pointer. */
const placed = (app: RunningApp, name: string) => app.sees(new RegExp(`^${name}$`, "m"), "[aria-label='Search results']");

test("a search takes the case, whole words, a pattern and the files that are named into account, each by itself and together", inApp({ files: STATIONS }, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("rain");
	await finds(app, "11 results in 5 files", ["rain.md docs 2", "stations.csv registry 1", "Totals.old.ssl src/Rain 1", "Totals.ssl src/Rain 6", "Depth.ssl src/Snow 1"]);
	await app.keys("alt+w");
	await finds(app, "6 results in 5 files", ["rain.md docs 2", "stations.csv registry 1", "Totals.old.ssl src/Rain 1", "Totals.ssl src/Rain 1", "Depth.ssl src/Snow 1"]);
	await app.keys("alt+w", "alt+c");
	await finds(app, "4 results in 4 files", ["rain.md docs 1", "stations.csv registry 1", "Totals.old.ssl src/Rain 1", "Depth.ssl src/Snow 1"]);
	await app.keys("alt+c");
	await app.click("Toggle Search Details");
	await app.click("Files to include");
	await app.type("*.ssl, registry");
	await app.click("Files to exclude");
	await app.type("*.old.*");
	await finds(app, "8 results in 3 files · filtered", ["stations.csv registry 1", "Totals.ssl src/Rain 6", "Depth.ssl src/Snow 1"]);
	// With the boxes away the patterns are, too. What .gitignore names is searched when that is asked for.
	await app.click("Toggle Search Details");
	await app.sees("11 results in 5 files");
	await app.click("Search it too");
	await finds(app, "13 results in 6 files", ["rain.md docs 2", "rain.txt out 2", "stations.csv registry 1", "Totals.old.ssl src/Rain 1", "Totals.ssl src/Rain 6", "Depth.ssl src/Snow 1"]);
	// A pattern goes by lines, the empty cell at the end of a CRLF line too. A half written one is said to be wrong.
	await app.click("#search-input");
	await app.keys("alt+r", "mod+a");
	await app.type("n\\w+fall|S-0[12],$");
	await finds(app, "2 results in 2 files", ["stations.csv registry 1", "Totals.ssl src/Rain 1"]);
	// The three switches together: the pattern, then in just this case, then as whole words too.
	await app.keys("mod+a");
	await app.type("R\\w+f|s-0[12],$");
	await finds(app, "3 results in 2 files", ["stations.csv registry 1", "Totals.ssl src/Rain 2"]);
	await app.keys("alt+c");
	await finds(app, "2 results in 1 file", ["Totals.ssl src/Rain 2"]);
	await app.keys("alt+w");
	await finds(app, "1 result in 1 file", ["Totals.ssl src/Rain 1"]);
	await app.keys("mod+a");
	await app.type("n(rain");
	await app.sees(/== alert/);
	expect(await rows(app)).toEqual([]);
}));

test("a file of the results is folded and opened, F4 goes through the matches, and Enter goes to one with the match marked", inApp({ files: STATIONS }, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("rain");
	await app.sees("11 results in 5 files");
	await placed(app, "RainOf");
	const all = await rows(app);
	expect(all).toHaveLength(15);
	await app.click("Totals.ssl src/Rain");
	await app.seesNo("RainOf", "[aria-label='Search results']");
	expect((await rows(app)).filter((row) => /^\d+ /.test(row))).toEqual(["1 # Rain", "3 The rain gauge.", "2 S-01,rain", "1 /* rain;", "1 /* Snow and rain;"]);
	// F4 opens the fold it goes into.
	for (const seen of [/1 # Rain".*selected/, /3 The rain gauge.*selected/, /2 S-01,rain".*selected/, /1 \/\* rain;".*selected/, /1 \/\* Rain by day;".*selected/]) {
		await app.keys("f4");
		await app.sees(seen, "[aria-label='Search results']");
	}
	await app.click("Totals.ssl src/Rain");
	await app.seesNo("RainOf", "[aria-label='Search results']");
	await app.click("Totals.ssl src/Rain");
	await app.sees("RainOf", "[aria-label='Search results']");
	await app.keys("down", "down", "down");
	expect(await app.keyboard()).toBe('treeitem "4 :DECLARE nRain, nRainfall;"');
	await app.keys("enter");
	await app.until("the editor has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("Wet");
	await app.sees("4 | :DECLARE nWet, nRainfall;");
	// The search goes over what is in the editor and not saved.
	await app.click("Refresh search");
	await app.sees("10 results in 5 files");
	await app.click("View search results as tree");
	await app.click("Collapse all results");
	await app.until("three folders", async () => (await rows(app)).join() === "docs 2,registry 1,src 7");
	expect(app.disk("src/Rain/Totals.ssl")).toBe(RAIN);
}));

const GAUGES = "# Gauges\n\n```\nweir\n```\n[the weir](weir/list.md) is by the weir.\n\n[[weir]] and `weir`\n";
const LEVELS = '/* The weir;\r\n:PROCEDURE Weir;\r\n:DECLARE sWeir;\r\n\r\n\tsWeir := "weir";\r\n\r\n\t:RETURN sWeir;\r\n:ENDPROC;\r\n';
const OLD = '/* weir;\n/* weir two;\n:PROCEDURE Old;\n:RETURN "weir";\n:ENDPROC;\n';

test("a word is replaced in one file and then in all others of two folders, but for the match that was taken out and the addresses of links", inApp({
	files: { "src/Rivers/Levels.ssl": LEVELS, "src/Rivers/v1.2 old.ssl": OLD, "docs/gauges.md": GAUGES, "docs/weir/list.md": "# List\n\nweirs\n", "registry/gauges.csv": "Gauge,Place\r\nG-01,weir\r\nG-02,\r\n" },
	beside: { stations: { "rain.md": "The weir station\n", "Levels.ssl": "/* weir;\n" } },
}, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("weir");
	await app.keys("alt+c", "alt+w");
	await app.click("Replace across files");
	await app.click("Replace");
	await app.type("sluice");
	await finds(app, "14 results in 6 files", ["gauges.md wells/docs 6", "gauges.csv wells/registry 1", "Levels.ssl wells/src/Rivers 2", "v1.2 old.ssl wells/src/Rivers 3", "Levels.ssl stations 1", "rain.md stations 1"]);
	await placed(app, "Old");
	await app.hover("2 /* weir becomes sluice two;");
	await app.click("Dismiss match on line 2");
	await app.sees("13 results in 6 files");
	expect(await app.keyboard()).toBe('textbox "Replace"');
	// One of two files of a name: the other stays as it is.
	await app.hover("Levels.ssl wells/src/Rivers 2");
	await app.click("Replace all matches in Levels.ssl");
	await app.saved("src/Rivers/Levels.ssl", LEVELS.replaceAll("weir", "sluice"));
	await app.sees("Replaced 2 matches in 1 file.");
	expect(app.disk("../stations/Levels.ssl")).toBe("/* weir;\n");
	await app.sees("11 results in 5 files");
	await app.click("Replace all");
	await app.sees("Replace 9 matches of “weir” (match case, whole word) in 5 files with “sluice”?");
	expect(app.disk("docs/gauges.md")).toBe(GAUGES);
	await app.keys("enter");
	await app.saved("src/Rivers/v1.2 old.ssl", OLD.replace("weir;", "sluice;").replace('"weir"', '"sluice"'));
	await app.sees("Replaced 9 matches in 5 files.");
	expect(app.disk("docs/gauges.md")).toBe("# Gauges\n\n```\nsluice\n```\n[the sluice](weir/list.md) is by the sluice.\n\n[[weir]] and `sluice`\n");
	expect(app.disk("registry/gauges.csv")).toBe("Gauge,Place\r\nG-01,sluice\r\nG-02,\r\n");
	expect([app.disk("docs/weir/list.md"), app.disk("../stations/rain.md"), app.disk("../stations/Levels.ssl")]).toEqual(["# List\n\nweirs\n", "The sluice station\n", "/* sluice;\n"]);
}));

test("a pattern is replaced as the preview shows it, in an open file only in the editor, and History has the other as it was", inApp({
	files: { "src/A.ssl": '/* A;\n:PROCEDURE Run;\n\tnA := Level("G-01", 1);\n:ENDPROC;\n', "src/B.ssl": '/* B;\r\n:PROCEDURE Run;\r\n\tnB := Level("G-02", 1) + level("", 2);\r\n:ENDPROC;\r\n', "src/C.txt": 'Level("G-04", 12)\n' },
}, async (app) => {
	const [a, b, c] = ["src/A.ssl", "src/B.ssl", "src/C.txt"].map((path) => app.disk(path)) as [string, string, string];
	await app.open("A.ssl");
	await app.sees("1 | /* A;");
	await app.toEnd();
	await app.type('/* Level("G-03", 1);');
	await app.keys("mod+shift+h", "alt+r");
	await app.type('level\\("(.*?)", (\\d)\\)');
	await app.click("Replace");
	await app.type('Height($2, "$1")');
	await finds(app, "4 results in 2 files", ["A.ssl src 2", "B.ssl src 2"]);
	await app.sees('nB := Level("G-02", 1) becomes Height(1, "G-02") + level("", 2) becomes Height(2, "") ;');
	await app.click("Replace all");
	await app.click("Preview changes…");
	await app.sees('L3: nA := Level("G-01", 1); -> nA := Height(1, "G-01");');
	expect(app.disk("src/B.ssl")).toBe(b);
	await app.keys("enter");
	await app.sees("Replaced 4 matches in 2 files. A.ssl had unsaved changes: it is changed in the editor and not saved.");
	expect([app.disk("src/A.ssl"), app.disk("src/B.ssl"), app.disk("src/C.txt")]).toEqual([a, b.replace('Level("G-02", 1) + level("", 2)', 'Height(1, "G-02") + Height(2, "")'), c]);
	await app.sees('5 | /* Height(1, "G-03");');
	// One undo takes back all of it in the open file. The other is got back from History.
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+z");
	await app.sees(/nA := Level\("G-01", 1\);\n.*\n.*Level\("G-03", 1\);/);
	await app.open("B.ssl");
	await app.click("History");
	await app.click("Before Replace");
	await app.click("Restore this snapshot");
	await app.sees('nB := Level("G-02", 1) + level("", 2);', ".monaco-editor");
	await app.keys("mod+s");
	await app.saved("src/B.ssl", b);
}));

test("the word chosen in the editor is what is searched for, in the folder that is asked for, and in the open files only", inApp({
	files: { "src/Wells/Depths.ssl": '/* gauge;\n:PROCEDURE DepthOf;\n:RETURN "gauge";\n:ENDPROC;\n', "src/Wells Old/Depths.ssl": "/* gauge old;\n", "src/gauge.ssl": "gauge two;\n", "docs/list.md": "gauge\n" },
	beside: { stations: { "src/Depths.ssl": "/* gauge there;\n", "gauges.md": "gauges\n" } },
}, async (app) => {
	await app.open("src/gauge.ssl");
	await app.sees("1 | gauge two;");
	const word = await app.measure<{ x: number; y: number }>("(() => { const line = document.querySelector('.view-line span').getBoundingClientRect(); return { x: line.left + 12, y: line.top + line.height / 2 }; })()");
	await app.click(word, DOUBLE);
	await app.keys("mod+shift+f");
	await app.sees('textbox "Search" (= "gauge", HAS THE KEYBOARD)');
	await finds(app, "7 results in 6 files", ["list.md wells/docs 1", "gauge.ssl wells/src 1", "Depths.ssl wells/src/Wells 2", "Depths.ssl wells/src/Wells Old 1", "gauges.md stations 1", "Depths.ssl stations/src 1"]);
	const inFolder = async (name: string, which?: number) => {
		await app.keys("mod+shift+e");
		await app.click(await app.in("[data-panel=explorer]", name, which), RIGHT);
		await app.click("Find in folder…");
	};
	// Two folders of the workspace have a src: the one that was pressed is meant.
	await inFolder("stations");
	await finds(app, "2 results in 2 files · filtered", ["gauges.md stations 1", "Depths.ssl stations/src 1"]);
	await inFolder("src", 1);
	await finds(app, "4 results in 3 files · filtered", ["gauge.ssl wells/src 1", "Depths.ssl wells/src/Wells 2", "Depths.ssl wells/src/Wells Old 1"]);
	await app.click("Search only in Open Editors");
	await finds(app, "1 result in 1 file · open editors", ["gauge.ssl wells/src 1"]);
	// A click shows the place and leaves the keyboard in the list, so that the arrows go on.
	await app.click("Search only in Open Editors");
	await finds(app, "4 results in 3 files · filtered", ["gauge.ssl wells/src 1", "Depths.ssl wells/src/Wells 2", "Depths.ssl wells/src/Wells Old 1"]);
	await placed(app, "DepthOf");
	await app.click('3 :RETURN "gauge";');
	await app.sees('3 | :RETURN "gauge";');
	await app.sees(/tab "Depths\.ssl, opened for a look/);
	expect(await app.keyboard()).toBe('treeitem "3 :RETURN "gauge";"');
	// So Delete takes the match off the list, and nothing out of the file.
	await app.keys("delete");
	await app.sees("3 results in 3 files");
	await app.sees('3 | :RETURN "gauge";');
	await app.seesNo("unsaved changes");
}));
