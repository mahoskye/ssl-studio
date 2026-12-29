// The Blocks view of a script, in the running app: what is changed, moved, put in and taken out there is changed in the
// text, on those lines and no others.
import { expect, test } from "bun:test";
import type { Point } from "../tools/workday/browser";
import { but, CTRL, DOUBLE, inApp, SHIFT, type RunningApp } from "./runningApp";

/** A script as a person left it: a blank too many here and there, a semicolon in a text, a statement over two lines. */
const WET = `/* Which stations are wet;

:PROCEDURE IsWet;
:PARAMETERS nRain, sName;
:DEFAULT sName, "";
:DECLARE i, nSum;

	nSum := 0;
	:FOR i := 1 :TO 3;
		nSum += nRain;
	:NEXT;

	:IF nSum > 2 .AND. nRain > 1;
		:RETURN .T.;
	:ELSE;
		InfoMes("dry;  "
			+ sName);
	:ENDIF;

	:RETURN   .F.;
:ENDPROC;

/* region Snow;
/* How deep the snow is;
:PROCEDURE Snow;
:RETURN 0;
:ENDPROC;
/* endregion;
`;
const FILE = "src/Rain/Wet.v2.ssl";
/** The block that is chosen: how its words begin, after the number of its line. */
const chosen = (app: RunningApp, words: string) => {
	let now = "";
	return app.until(() => `chosen is ${words}. It is ${now}`, async () => {
		now = await app.measure<string>(`(document.querySelector("[aria-label^='Script and procedure'] .selected")?.innerText ?? "").replace(/[\\uE000-\\uF8FF\\s]+/g, " ").trim()`);
		return now.startsWith(words);
	});
};
/** Opens the script, and its blocks with the code of the procedure IsWet shown. */
const blocks = async (app: RunningApp) => {
	await app.open(FILE);
	await app.click("Blocks");
	await app.until("the blocks have the keyboard", async () => (await app.keyboard()).startsWith('group "Script and procedure workbench'));
	await app.keys("down");
	await chosen(app, "IsWet");
	await app.keys("enter");
	await app.sees("InfoMes", "[aria-label^='Script and procedure']");
};

test("a condition and a statement edited in the blocks are changed in the text on their own lines, and an empty condition is refused", inApp({ files: { [FILE]: WET.replaceAll("\n", "\r\n") } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down", "down", "down", "down", "down");
	await chosen(app, "13 :IF");
	await app.keys("enter");
	await app.sees('textbox "Condition in line 13" (= "nSum > 2 .AND. nRain > 1", HAS THE KEYBOARD)');
	await app.keys("end");
	await app.type(' .OR. sName=="Mill;"');
	await app.keys("enter", "down", "enter");
	await app.sees('textbox "Line 14" (= ":RETURN .T.;", HAS THE KEYBOARD)');
	await app.keys("mod+a");
	await app.type(":RETURN nSum>3;");
	await app.keys("mod+enter", "mod+s");
	const wanted = but(WET, ["nRain > 1;", 'nRain > 1 .OR. sName == "Mill;";'], [":RETURN .T.;", ":RETURN nSum > 3;"]);
	await app.saved(FILE, wanted.replaceAll("\n", "\r\n"));
	// All the lines of a statement are in the box, and all of them are what it was.
	await app.keys("down", "down");
	await chosen(app, '16 InfoMes("dry;');
	await app.keys("enter");
	expect(await app.measure<string>("document.activeElement.value")).toBe('\t\tInfoMes("dry;  "\n\t\t\t+ sName);');
	await app.keys("mod+a");
	await app.type("InfoMes(sName);");
	await app.keys("mod+enter", "mod+s");
	await app.saved(FILE, but(wanted, ['InfoMes("dry;  "\n\t\t\t+ sName);', "InfoMes(sName);"]).replaceAll("\n", "\r\n"));
	await app.keys("up", "up", "up", "enter", "mod+a", "delete", "enter");
	await app.sees("A condition cannot be empty; edit the statement in text to remove it.");
	await app.keys("escape", "mod+z", "mod+z", "mod+z", "mod+s");
	await app.saved(FILE, WET.replaceAll("\n", "\r\n"));
}));

test("a statement and a whole procedure are moved past what is beside them, nothing else is touched, and what is deleted is asked about", inApp({ files: { [FILE]: WET } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down");
	await chosen(app, "8 nSum := 0;");
	await app.keys("alt+down");
	await chosen(app, "11 nSum := 0;");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\tnSum := 0;\n\t:FOR i := 1 :TO 3;\n\t\tnSum += nRain;\n\t:NEXT;\n", "\t:FOR i := 1 :TO 3;\n\t\tnSum += nRain;\n\t:NEXT;\n\tnSum := 0;\n"]));
	await app.keys("alt+up");
	await chosen(app, "8 nSum := 0;");
	await app.keys("home", "down");
	await chosen(app, "IsWet");
	await app.keys("alt+down");
	await app.keys("mod+s");
	// It goes into the region that is next to it, above what is there.
	const [head, wet, snow] = [WET.slice(0, WET.indexOf(":PROCEDURE IsWet")), WET.slice(WET.indexOf(":PROCEDURE IsWet"), WET.indexOf("/* region")), WET.slice(WET.indexOf("/* region"))];
	await app.saved(FILE, `${head}${but(snow, ["/* region Snow;\n", `/* region Snow;\n\n${wet.trimEnd()}\n\n`])}`);
	await chosen(app, "IsWet");
	await app.keys("alt+down", "mod+s");
	await app.saved(FILE, `${head}${but(snow, ["/* region Snow;\n", "/* region Snow;\n\n"], ["/* endregion;", `\n${wet.trimEnd()}\n/* endregion;`])}`);
	await chosen(app, "IsWet");
	await app.keys("mod+z", "mod+z");
	// The keys go by the blocks as they are now, however soon they are pressed.
	await app.keys("down", "down", "down", "down");
	await chosen(app, "8 nSum := 0;");
	await app.keys("delete");
	await app.sees("Delete line 8, “nSum := 0;”? Undo brings it back.");
	await app.keys("escape", "delete");
	await app.click("Delete");
	await chosen(app, "8 :FOR");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\tnSum := 0;\n", ""]));
	await app.keys("mod+z", "mod+s");
	await app.saved(FILE, WET);
	await chosen(app, "8 nSum := 0;");
	// After the last one it is the one before that is gone on with.
	await app.keys(...Array(9).fill("down"));
	await chosen(app, "20 :RETURN .F.;");
	await app.keys("delete");
	await app.click("Delete");
	await chosen(app, "13 :IF");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\t:RETURN   .F.;\n", ""]));
}));

test("a template of the Palette goes in behind the chosen block, as deep as that stands, and is filled in there and in the text", inApp({ files: { [FILE]: WET } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down", "down", "down");
	await chosen(app, "10 nSum += nRain;");
	await app.click("Palette");
	await app.click(":IF … :ELSE");
	await chosen(app, "11 :IF condition ;");
	await app.keys("mod+s");
	const put = (condition: string, then = "") => but(WET, ["\t\tnSum += nRain;\n", `\t\tnSum += nRain;\n\t\t:IF ${condition};\n${then}\n\t\t:ELSE;\n\n\t\t:ENDIF;\n`]);
	await app.saved(FILE, put("condition"));
	await app.click(".selected .b-cond", DOUBLE);
	await app.sees('textbox "Condition in line 11" (= "condition", HAS THE KEYBOARD)');
	await app.keys("mod+a");
	await app.type("nRain>9");
	await app.keys("enter");
	await chosen(app, "11 :IF nRain > 9 ;");
	// The text has its cursor on the same line.
	await app.click("Text");
	await app.sees("Line 11, column");
	await app.until("the text has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("down");
	await app.type("\t\t\tnSum += 1;");
	await app.click("Blocks");
	await chosen(app, "12 nSum += 1;");
	await app.click("Add to script");
	await app.click("New Region…");
	await app.type("Wind");
	await app.keys("enter");
	await app.keys("mod+s");
	await app.saved(FILE, `${put("nRain > 9", "\t\t\tnSum += 1;")}\n/* region Wind;\n\n/* endregion;\n`);
}));

const TOLD = but(WET, [":PROCEDURE IsWet;", "/* It is wet from 3 mm\n   in three days;\n:PROCEDURE IsWet;"]);

test("a procedure is put with its comment into a region of its own, and one dragged above it comes with its comment and out of the region it was in", inApp({ files: { [FILE]: TOLD } }, async (app) => {
	await blocks(app);
	await app.keys("enter");
	await app.click("More block actions");
	await app.click("Wrap in a region…");
	await app.type("Rain");
	await app.keys("enter", "mod+s");
	const wrapped = but(TOLD, ["/* It is wet", "/* region Rain;\n/* It is wet"], [":RETURN   .F.;\n:ENDPROC;\n", ":RETURN   .F.;\n:ENDPROC;\n/* endregion;\n"]);
	await app.saved(FILE, wrapped);
	await app.sees("1 procedure · 23 lines");
	const over = await app.measure<Point>(`(() => { const box = document.querySelector("[aria-label='Drag IsWet']").getBoundingClientRect(); return { x: box.right + 200, y: box.y + box.height / 2 }; })()`);
	await app.drag("[aria-label='Drag Snow']", over, ".drop, .drop-below");
	await app.keys("mod+s");
	const snow = "/* How deep the snow is;\n:PROCEDURE Snow;\n:RETURN 0;\n:ENDPROC;\n";
	await app.saved(FILE, but(wrapped, [snow, ""], ["/* region Rain;\n", `/* region Rain;\n\n${snow}\n`]));
	await app.keys("mod+z", "mod+s");
	await app.saved(FILE, wrapped);
}));

const GAUGES = ["Rain", "Hail", "Snow", "Sleet", "Dew", "Fog", "Flood", "Ebb", "Flow", "Surge", "Melt", "Drift", "Ice", "Depth", "Level"];
/** What is read at a gauge: a procedure with two comments on it, and written as no formatter leaves it. */
const read = (name: string) => `/* Who reads it: the watch;\n/* ${name} of the day;\n:PROCEDURE ${name};\n:PARAMETERS sGauge;\n\n\t:RETURN   sGauge+"${name}";\n:ENDPROC;\n`;
/** The script with its procedures in no region, in Weather and in Tide, with the line ends of Windows. */
const gauges = (free: string[], weather: string[], tide: string[]) =>
	["/* The gauges of the river;\n", ...free.map(read), ...[["Weather", weather] as const, ["Tide", tide] as const].map(([name, all]) => ["/* region " + name + ";\n", ...all.map(read), "/* endregion;\n"].join("\n"))].join("\n").replaceAll("\n", "\r\n");

test("fifteen procedures are seen at once and go into regions and out of them without the mouse, each move a step to undo", inApp({ files: { "src/Gauges.ssl": gauges(GAUGES, [], []) } }, async (app) => {
	await app.open("Gauges.ssl");
	await app.click("Blocks");
	await app.until("the blocks have the keyboard", async () => (await app.keyboard()).startsWith('group "Script and procedure workbench'));
	await app.click(".blocks-bar [aria-label='Collapse all']");
	/** The cards that are in sight as a whole. */
	const seen = () => app.measure<string[]>(`(() => { const list = document.querySelector("[aria-label^='Script and procedure']").getBoundingClientRect(); return [...document.querySelectorAll("[data-proc-name]")].filter((card) => { const box = card.getBoundingClientRect(); return box.top >= list.top && box.bottom <= list.bottom; }).map((card) => card.dataset.procName); })()`);
	await app.until("all fifteen are in sight", async () => (await seen()).length === 15);
	await app.click("[data-proc-name='rain'] .block-label");
	await app.keys("shift+down", "shift+down");
	await app.sees("3 chosen");
	await app.command("Move to region…");
	await app.sees("Move 3 procedures to a region");
	await app.type("wea");
	await app.keys("enter");
	await chosen(app, "Snow");
	await app.keys("mod+s");
	const moved = gauges(GAUGES.slice(3), ["Rain", "Hail", "Snow"], []);
	await app.saved("src/Gauges.ssl", moved);
	// The keyboard is on them still, and they are chosen: together they go out of the region above it, and in again.
	await app.keys("alt+up", "alt+up", "alt+up", "mod+s");
	await app.saved("src/Gauges.ssl", gauges([...GAUGES.slice(3, 13), "Rain", "Hail", "Snow", "Depth", "Level"], [], []));
	await app.keys("mod+z", "mod+z", "mod+z", "mod+s");
	await app.saved("src/Gauges.ssl", moved);
	// One of them alone, by the menu of its card.
	await app.keys("escape", "up");
	await chosen(app, "Hail");
	await app.click(".selected [aria-label='More block actions']");
	await app.click("Move to region…");
	await app.sees(/option "Weather.*current/);
	await app.type("no region");
	await app.keys("enter");
	await chosen(app, "Hail");
	await app.keys("mod+s");
	await app.saved("src/Gauges.ssl", but(moved, [read("Hail").replaceAll("\n", "\r\n") + "\r\n", ""], ["/* endregion;\r\n\r\n/* region Tide", `/* endregion;\r\n\r\n${read("Hail").replaceAll("\n", "\r\n")}\r\n/* region Tide`]));
	await app.keys("mod+z", "mod+z", "mod+s");
	await app.saved("src/Gauges.ssl", gauges(GAUGES, [], []));
}));

/** Opens a script and shows its blocks. They have the keyboard. */
const inBlocks = async (app: RunningApp, file: string) => {
	await app.open(file);
	await app.click("Blocks");
	await app.until("the blocks have the keyboard", async () => (await app.keyboard()).startsWith('group "Script and procedure workbench'));
};

const PLAIN = ":PROCEDURE Rain;\n:RETURN 1;\n:ENDPROC;\n";

test("a procedure goes with both its comments to the first line of the file and away from there, and one under a header stays under it", inApp({ files: { "src/Gauges.ssl": `${PLAIN}\n${read("Hail")}\n${read("Snow")}`.replaceAll("\n", "\r\n"), "src/Wells.ssl": `/* The wells;\n/* and how they are read;\n\n${read("Depth")}\n${read("Level")}` } }, async (app) => {
	const written = (...names: string[]) => names.map((name) => (name === "Rain" ? PLAIN : read(name))).join("\n").replaceAll("\n", "\r\n");
	const now = (...names: string[]) => app.saved("src/Gauges.ssl", written(...names));
	const card = (name: string) => `[data-proc-name='${name.toLowerCase()}']`;
	await inBlocks(app, "Gauges.ssl");
	await app.click(`${card("Hail")} .block-label`);
	await app.sees("Who reads it: the watch Hail of the day", card("Hail"));
	await app.keys("alt+up", "mod+s");
	await now("Hail", "Rain", "Snow");
	await app.sees("Who reads it: the watch Hail of the day", card("Hail"));
	await app.seesNo("File header", "[aria-label^='Script and procedure']");
	await app.keys("alt+down", "alt+down", "mod+s");
	await now("Rain", "Snow", "Hail");
	// What comes to stand first because another one is deleted is whole as well.
	await app.click(`${card("Rain")} .block-label`);
	await app.keys("delete");
	await app.click("Delete");
	await chosen(app, "Snow");
	await app.keys("alt+down", "mod+s");
	await app.saved("src/Gauges.ssl", (text) => text.trim() === written("Hail", "Snow").trim());
	await inBlocks(app, "Wells.ssl");
	await app.sees("and how they are read", ".wb-banner");
	await app.click(`${card("Level")} .block-label`);
	await app.keys("alt+up", "alt+up", "mod+s");
	await app.saved("src/Wells.ssl", `/* The wells;\n/* and how they are read;\n\n${read("Level")}\n${read("Depth")}`);
}));

const TIDES = `nLevel := 1;\nInfoMes(nLevel);\n\n${read("Rain")}\n${read("Hail")}\n${read("Snow")}\n/* region Tide;\n\n${read("Ebb")}\n/* endregion;\n`;

test("several cards are chosen with the mouse and dragged, wrapped and asked about together, and no other than those that are seen", inApp({ files: { "src/Tides.ssl": TIDES, "src/Other.ssl": `${PLAIN}\n${read("Hail")}`, "src/Gauge.ssl": `:CLASS Gauge;\n:INHERIT Object;\n:DECLARE nLevel;\n\n${read("Rain")}` } }, async (app) => {
	const label = (name: string) => `[data-proc-name='${name}'] .block-label`;
	const several = (n: number) => app.until(`${n} are chosen`, async () => (await app.measure<string>(`document.querySelector(".wb-chosen").innerText`)) === (n > 1 ? `${n} chosen` : ""));
	const heights = () => app.measure<number[]>(`[...document.querySelectorAll(".wb-card")].map((card) => card.getBoundingClientRect().height)`);
	const small = async (cards: number) => app.until(`${cards} cards of one line`, async () => { const now = await heights(); return now.length === cards && now.every((height) => height < 32); });
	await inBlocks(app, "Tides.ssl");
	await app.click(".blocks-bar [aria-label='Collapse all']");
	await small(5);
	// The arrow of a card whose code shows makes it one line again.
	await app.click(label("rain"));
	await app.keys("enter");
	await app.sees('"Rain"', "[data-proc-name='rain']");
	await app.click("[data-proc-name='rain'] .twisty");
	await small(5);
	await app.click(label("rain"));
	await app.click(label("snow"), CTRL);
	await several(2);
	await app.click(label("snow"), CTRL);
	await several(1);
	await app.click(label("snow"), CTRL);
	await several(2);
	await app.click(".selected [aria-label='More block actions']");
	await app.sees("Delete 2 procedures");
	await app.keys("escape");
	const under = await app.measure<Point>(`(() => { const box = document.querySelector("[data-proc-name='ebb'] .block-head").getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.bottom - 4 }; })()`);
	await app.drag("[aria-label='Drag Snow']", under, ".drop-below");
	await app.keys("mod+s");
	const [rain, hail, snow, ebb] = ["Rain", "Hail", "Snow", "Ebb"].map(read);
	await app.saved("src/Tides.ssl", but(TIDES, [`${rain}\n`, ""], [`${snow}\n`, ""], [ebb!, `${ebb}\n${rain}\n${snow}`]));
	await app.keys("mod+z", "mod+s");
	await app.saved("src/Tides.ssl", TIDES);
	// One in a folded region is not among them.
	await app.keys("mod+a");
	await several(4);
	await app.click("[data-card-label='Tide'] .twisty");
	await several(3);
	await app.keys("delete");
	await app.sees("Delete 3 procedures: Rain, Hail and Snow? Undo brings them back.");
	await app.keys("escape");
	await app.click(label("rain"));
	await app.click(label("hail"), SHIFT);
	await several(2);
	await app.command("Wrap in region…");
	await app.type("Water");
	await app.keys("enter", "mod+s");
	await app.saved("src/Tides.ssl", but(TIDES, [`${rain}\n${hail}`, `/* region Water;\n${rain}\n${hail}/* endregion;\n`]));
	await several(2);
	await app.keys("mod+z", "mod+s");
	await app.saved("src/Tides.ssl", TIDES);
	await several(2);
	// Another script has procedures of the same names, and none of them was chosen.
	await inBlocks(app, "Other.ssl");
	await chosen(app, "Rain");
	await several(1);
	await inBlocks(app, "Gauge.ssl");
	await app.click(".blocks-bar [aria-label='Collapse all']");
	await small(2);
}));
