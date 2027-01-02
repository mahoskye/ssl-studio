// A machine whose system has no file watch left, in the running app (test/runningHost.ts makes it so): it is said once, the
// reason stands in Output, and what another program changed meanwhile is there when the window is come back to.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { linkFolder } from "./machine";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS } from "./runningProject";

const SNOW = "/*\n * Procedure: SnowLine\n * How high the snow begins;\n:PROCEDURE SnowLine;\n\t:RETURN 1450;\n:ENDPROC;\n";
/** The window is come back to, as after a look at another program. */
const comesBack = (app: RunningApp) => app.measure("window.dispatchEvent(new Event('focus'))");

test("where the system watches no file it is said once with its reason in Output, and what changed is there when the window is come back to", inApp({ files: { "src/Depths.ssl": DEPTHS, "src/Dry.ssl": ":RETURN 1;\n", "src/Old.ssl": ":RETURN 1;\n" }, env: { SSL_STUDIO_NO_WATCHES: "1" } }, async (app) => {
	const NOTICE = /What other programs change in “[^”]+” may show late: the system does not watch all of it\. It is looked for each time you come back to this window\. Output says why\./;
	await app.sees(NOTICE);
	await app.command("Show Output");
	await app.sees(/Not every change in .+ is told of by the system: no file watch is left\. How many one user may have is set by fs\.inotify\.max_user_watches\./);

	// Of a script that is closed the language server knows only what it is told.
	await app.open("src/Dry.ssl");
	writeFileSync(app.path("src/Snow.ssl"), SNOW);
	writeFileSync(app.path("src/Dry.ssl"), ":RETURN 2;\n");
	rmSync(app.path("src/Old.ssl"));
	mkdirSync(app.path("wells"));
	await app.sees("1 | :RETURN 1;");
	for (let times = 0; times < 3; times++) await comesBack(app);
	await app.sees("1 | :RETURN 2;");
	await app.sees("wells", "[data-panel=explorer]");
	await app.sees("Snow.ssl", "[data-panel=explorer]");
	await app.seesNo("Old.ssl", "[data-panel=explorer]");
	await app.keys("mod+t");
	await app.type("SnowLine");
	await app.sees(/SnowLine.*Snow\.ssl/s, "[role=dialog]");
	await app.keys("escape");

	expect((await app.measure<string>("document.body.innerText")).split("Not every change in").length - 1).toBe(1);
}));

/** Windows moves no folder in which a file is being read, as each one is that was written just now. */
const moved = async (from: string, to: string) => {
	for (const start = Date.now(); ; await Bun.sleep(50))
		try {
			return renameSync(from, to);
		} catch (e) {
			if (process.platform !== "win32" || Date.now() - start > 10_000) throw e;
		}
};

/** The project folder is moved away, and another one put in its place. */
const replaced = (put: Record<string, string>) => inApp({ files: { "src/Lake.ssl": SNOW.replaceAll("SnowLine", "LakeLevel"), "src/Dry.ssl": ":RETURN 1;\n", "src/Wet.ssl": ":RETURN 1;\n" } }, async (app) => {
	const search = async (name: string) => {
		await app.keys("mod+t");
		await app.type(name);
	};
	const gone = (name: string) => app.sees(`${name}, no longer on disk`);
	await app.open("src/Wet.ssl");
	await app.open("src/Dry.ssl");
	await search("LakeLevel");
	await app.sees(/LakeLevel.*Lake\.ssl/s, "[role=dialog]");
	await app.keys("escape");
	await moved(app.folder, `${app.folder}-away`);
	mkdirSync(app.folder);
	for (const [path, text] of Object.entries(put)) {
		mkdirSync(dirname(app.path(path)), { recursive: true });
		writeFileSync(app.path(path), text);
	}
	await comesBack(app);
	await app.seesNo("Lake.ssl", "[data-panel=explorer]");
	await search("LakeLevel");
	await app.sees("No symbols, headings, or tagged documents match.", "[role=dialog]");
	await app.keys("escape");
	await gone("Wet.ssl");
	if (!("src/Dry.ssl" in put)) return gone("Dry.ssl");
	await app.sees("1 | :RETURN 2;");
	await app.sees("Snow.ssl", "[data-panel=explorer]");
	await search("SnowLine");
	await app.sees(/SnowLine.*Snow\.ssl/s, "[role=dialog]");
});

test("a project folder in whose place another program puts another one is shown as it is now: tabs, Explorer and the search for symbols", replaced({ "src/Dry.ssl": ":RETURN 2;\n", "src/Snow.ssl": SNOW }));

test("a project folder in whose place another program puts an empty one is shown as it is now: tabs, Explorer and the search for symbols", replaced({}));

/** Scripts that call a procedure of another one, for what the language server knows of open and closed ones. */
const CALLS = (name: string, more = "") => `:PROCEDURE ${name};\n:DECLARE nDepth;\n\n\tnDepth := ExecFunction("Wells.Depths.DepthOf", {"W-01"});\n${more}\t:RETURN nDepth;\n:ENDPROC;\n`;
const MORE = '\tnDepth := ExecFunction("Wells.Depths.DepthOf", {"W-02"});\n';
const BELOW = (text: string) => text.replaceAll("DepthOf", "DepthBelow");
const SOURCE = ":PROCEDURE DepthOf;\n:PARAMETERS sWell;\n\n\t:RETURN 12;\n:ENDPROC;\n";
/** The scripts as they are opened, and as they are in the folder that is put in their place: one is gone, one has come, and one that is closed says something else. */
const BEFORE = { "src/Wells/Depths.ssl": SOURCE, "src/Reports/Weekly.ssl": CALLS("Weekly"), "src/Reports/Dry.ssl": CALLS("Dry"), "src/Reports/Old.ssl": CALLS("Old") };
const AFTER = { "src/Wells/Depths.ssl": SOURCE, "src/Reports/Weekly.ssl": CALLS("Weekly"), "src/Reports/Dry.ssl": CALLS("Dry", MORE), "src/Reports/Rain.ssl": CALLS("Rain") };
/** The folder goes, and another one with these files stands in its place at once. */
const putInPlace = async (folder: string, files: Record<string, string>) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(`${folder}-new`, path)), { recursive: true });
		writeFileSync(join(`${folder}-new`, path), text);
	}
	await moved(folder, `${folder}-away`);
	await moved(`${folder}-new`, folder);
	rmSync(`${folder}-away`, { recursive: true, force: true });
};
/** The procedures in the picture of the calls. */
const inGraph = async (app: RunningApp) => [...(await app.look(".graph")).matchAll(/\] button "(\w+): procedure in [\w./]+?\.ssl/g)].map(([, name]) => name).sort().join();
/** What the language server knows of the depths: every call in the graph, where a call leads, and who calls. */
const known = async (app: RunningApp, procedures: string[], reports = "Reports") => {
	await app.keys("ctrl+shift+g");
	// The graph is read again by itself, and waits until the server has read all.
	let calls: string | undefined;
	await app.until(`drawn are ${procedures}`, async () => (await inGraph(app)) === procedures.join() && Boolean((calls = /\d+ procedures, \d+ calls/.exec(await app.look())?.[0])));
	await app.open(`${reports}/Weekly.ssl`);
	await app.goTo(4, 42);
	// A server that is still reading leads nowhere, and the key is pressed once more.
	for (const from = Date.now(); !(await app.look()).match(/tab "Depths\.ssl.*selected/) && Date.now() - from < 20_000; await Bun.sleep(700)) await app.keys("f12");
	await app.sees(/tab "Depths\.ssl.*selected/);
	await app.sees("Line 1, column 12.");
	await app.keys("shift+f12");
	const rows = () => app.measure<string[]>(`[...document.querySelectorAll(".reference-zone-widget .monaco-list-row")].map((row) => row.getAttribute("aria-label").replace(/, full path .*/, ""))`);
	await app.until("the callers are listed", async () => (await rows()).length > 1);
	const callers = (await rows()).filter((row) => /^\d/.test(row)).sort();
	await app.keys("escape");
	return { calls, callers };
};
/** Another name for the procedure is typed, in the open script that has it. A server that is still reading gives no box for it, and says so. The box has the keyboard a moment after it is there. */
const named = async (app: RunningApp) => {
	await app.open("Wells/Depths.ssl");
	await app.goTo(1, 14);
	for (let shown = ""; shown !== "the box"; ) {
		await app.keys("f2");
		await app.until("the box for a new name, or why there is none", async () =>
			Boolean((shown = await app.measure<string>(`document.activeElement?.matches(".rename-box input") && document.activeElement.value === "DepthOf" ? "the box" : document.querySelector(".monaco-editor-overlaymessage")?.textContent ?? ""`))));
		if (shown !== "the box") await app.keys("escape");
	}
	await app.keys("mod+a");
	await app.type("DepthBelow");
};

/** The folder with these scripts is replaced while two of them are open; `nested`: it lies in another one of the project. */
const knownAfter = (nested: boolean) => inApp(nested ? { files: { "Readme.md": "# Wells\n" }, beside: { "wells/gauges": BEFORE } } : { files: BEFORE }, async (app) => {
	const folder = nested ? app.path("gauges") : app.folder;
	const disk = (path: string) => app.disk(nested ? `gauges/${path}` : path);
	await app.open("Wells/Depths.ssl");
	await app.open("Reports/Weekly.ssl");
	// One call more, which stands in no file.
	await app.goTo(5);
	await app.type(MORE.trim());
	await app.keys("enter");
	await app.sees('tab "Weekly.ssl, unsaved changes"');
	await known(app, ["DepthOf", "Dry", "Old", "Weekly"]);

	await putInPlace(folder, AFTER);
	await comesBack(app);
	const now = await known(app, ["DepthOf", "Dry", "Rain", "Weekly"]);
	expect(now).toEqual({ calls: "4 procedures, 3 calls", callers: ["1 symbol in Depths.ssl", "1 symbol in Rain.ssl", "2 symbols in Dry.ssl", "2 symbols in Weekly.ssl"] });
	await app.again();
	expect(await known(app, ["DepthOf", "Dry", "Rain", "Weekly"])).toEqual(now);

	// By a copy of itself: nothing in it is new, and it is another folder all the same.
	await putInPlace(folder, AFTER);
	await comesBack(app);
	expect(await known(app, ["DepthOf", "Dry", "Rain", "Weekly"])).toEqual(now);
	await named(app);
	await app.keys("enter");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 4 files, which are not saved yet.");
	await app.keys("mod+alt+s");
	for (const path of ["src/Wells/Depths.ssl", "src/Reports/Dry.ssl", "src/Reports/Rain.ssl"] as const) await app.until(`${path} has the new name`, () => disk(path) === BELOW(AFTER[path]));
	await app.until("the open script is saved with both calls", () => disk("src/Reports/Weekly.ssl").split("DepthBelow").length === 3 && !disk("src/Reports/Weekly.ssl").includes("DepthOf"));
});

test("a project folder in whose place another program puts another one is known to the language server as after a new start: open scripts, one with unsaved text among them, and closed ones", knownAfter(false));

test("so is a project folder that lies in another one, and is put in its place by itself", knownAfter(true));

/** Long scripts of a folder that is read before the others: the server is a while over them. */
const FILL = Object.fromEntries(Array.from({ length: 150 }, (_, n) => [`src/Aquifer/Layer${n}.ssl`, `:PROCEDURE Layer${n};\n:DECLARE nSum;\n${"\tnSum := nSum + 1;\n".repeat(1500)}\t:RETURN nSum;\n:ENDPROC;\n`]));

test("a rename that is asked for while a folder that was replaced is read again is made in every script or in none, and it is said which", inApp({ files: { ...AFTER, ...FILL } }, async (app) => {
	await named(app);
	await putInPlace(app.folder, { ...AFTER, ...FILL });
	await comesBack(app);
	await app.keys("enter");
	const said = async () => (await app.front()).notices.map((each) => each.replace(/^ERROR /, "")).find((each) => /^(Renamed|Nothing was renamed|Cannot rename|Rename cancelled)/.test(each));
	await app.until("it is said what came of it", async () => Boolean(await said()));
	if (!(await said())!.startsWith("Renamed")) {
		expect(await app.look()).not.toContain("unsaved changes");
		await named(app);
		await app.keys("enter");
	}
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 4 files, which are not saved yet.");
}));

test("a new date on a project folder that lies in another one, and an open script whose file is away for a while, leave the callers of its procedure known", inApp({ files: { "Readme.md": "# Wells\n" }, beside: { "wells/gauges": AFTER } }, async (app) => {
	const all = ["DepthOf", "Dry", "Rain", "Weekly"];
	await app.open("Wells/Depths.ssl");
	const before = await known(app, all);
	utimesSync(app.path("gauges"), 1_000_000, 1_000_000);
	// Told of after it.
	writeFileSync(app.path("Later.md"), "# Later\n");
	await app.sees("Later.md", "[data-panel=explorer]");
	expect(await known(app, all)).toEqual(before);

	rmSync(app.path("gauges/src/Wells/Depths.ssl"));
	await app.sees("Depths.ssl, no longer on disk");
	writeFileSync(app.path("gauges/src/Wells/Depths.ssl"), SOURCE);
	await app.seesNo("no longer on disk");
	expect(await known(app, all)).toEqual(before);
	await named(app);
	await app.keys("enter");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 4 files, which are not saved yet.");
}));

test("scripts that another program writes right before their project folder is away for a moment are known to the language server when it is there again", inApp({ files: AFTER }, async (app) => {
	await app.open("Wells/Depths.ssl");
	await known(app, ["DepthOf", "Dry", "Rain", "Weekly"]);
	await app.open("Reports/Dry.ssl");
	for (const [name, text] of [["Rain", CALLS("Rain", MORE)], ["Snow", CALLS("Snow")], ["Dry", CALLS("Dry")]] as const) writeFileSync(app.path(`src/Reports/${name}.ssl`), text);
	await moved(app.folder, `${app.folder}-away`);
	// Only Linux tells at once that the folder itself is gone.
	if (process.platform !== "linux") await comesBack(app);
	// By now all three were looked for, and were not there.
	await app.sees("Dry.ssl, no longer on disk");
	await moved(`${app.folder}-away`, app.folder);
	await comesBack(app);
	await app.seesNo("no longer on disk");
	const now = await known(app, ["DepthOf", "Dry", "Rain", "Snow", "Weekly"]);
	expect(now).toEqual({ calls: "5 procedures, 4 calls", callers: ["1 symbol in Depths.ssl", "1 symbol in Dry.ssl", "1 symbol in Snow.ssl", "1 symbol in Weekly.ssl", "2 symbols in Rain.ssl"] });
}));

test("a folder within a project in whose place another program puts another one, or that it gives another name, is in the call graph and in a rename as it is now", inApp({ files: BEFORE }, async (app) => {
	await app.open("Wells/Depths.ssl");
	await app.open("Reports/Weekly.ssl");
	// No list of the callers is opened first: a script that was read for it is told of by itself when it is gone.
	// The graph is there while it happens. It says that it is not as the scripts are, and is right once it is read again.
	await app.keys("ctrl+shift+g");
	await app.until("the graph is drawn", async () => (await inGraph(app)) === "DepthOf,Dry,Old,Weekly");
	// Both come from and go to a place that the app does not watch.
	const [away, other] = [`${app.folder}-away`, `${app.folder}-other`];
	for (const [path, text] of Object.entries(AFTER)) {
		mkdirSync(dirname(join(other, path)), { recursive: true });
		writeFileSync(join(other, path), text);
	}
	await moved(app.path("src/Reports"), away);
	await moved(join(other, "src/Reports"), app.path("src/Reports"));
	await app.click("Scripts changed — Refresh Call Graph");
	await app.until("the graph has the script that came, and not the one that is gone", async () => (await inGraph(app)) === "DepthOf,Dry,Rain,Weekly");
	await moved(app.path("src/Reports"), app.path("src/Papers"));
	await app.sees("Weekly.ssl, no longer on disk");
	await app.keys("ctrl+shift+g");
	await known(app, ["DepthOf", "Dry", "Rain", "Weekly"], "Papers");
	await named(app);
	await app.keys("enter");
	// The four that are there, and the tab whose script is gone: it stays open with its text. The script that went is not among them.
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 5 files, which are not saved yet.");
}));

/** A project that is opened by a link, with another folder beside it that the link can be turned to. */
const BY_LINK = {
	files: BEFORE,
	before: (folder: string) => {
		cpSync(folder, `${folder}-autumn`, { recursive: true });
		writeFileSync(join(`${folder}-autumn`, "src/Wells/Depths.ssl"), "/* autumn;\n:RETURN 2;\n");
		renameSync(folder, `${folder}-spring`);
		linkFolder(`${folder}-spring`, folder);
	},
};

test("what was typed and not saved, and the tabs, are there after a restart when another program has turned the link that the project was opened by", inApp(BY_LINK, async (app) => {
	await app.open("Reports/Weekly.ssl");
	await app.open("Wells/Depths.ssl");
	await app.goTo(1, 1);
	await app.type("/* mine;");
	await app.keys("mod+n");
	await app.type("Read the gauge.");
	/** How many of the two texts are kept, each to its last letter: with every folder that they are kept for. */
	const kept = () => [...new Bun.Glob("**/unsaved*/**/[fu]-*.json").scanSync({ cwd: app.base, dot: true })].filter((each) => /\/\* mine;|Read the gauge\./.test(readFileSync(join(app.base, each), "utf8"))).length;
	await app.until("it is kept", () => kept() === 2);
	rmSync(app.folder, { force: true });
	linkFolder(`${app.folder}-autumn`, app.folder);
	await comesBack(app);
	await app.until("it is kept with the other folder too", () => kept() === 4);
	await app.again();
	await app.sees('tab "Weekly.ssl');
	await app.sees("Read the gauge.");
	await app.open("Wells/Depths.ssl");
	await app.sees("/* mine;");
	// Nothing was written meanwhile, and a save asks which of the two is meant.
	await app.keys("mod+s");
	await app.until("it is asked", async () => (await app.front()).dialogs.length > 0);
	expect(app.disk("src/Wells/Depths.ssl")).toBe("/* autumn;\n:RETURN 2;\n");
}));

test("unsaved text that stayed with the folder a link led to before is told of once when the link was turned while the app was closed, and is there again when the link leads back", inApp(BY_LINK, async (app) => {
	const turn = (to: "spring" | "autumn") => {
		rmSync(app.folder, { force: true });
		linkFolder(`${app.folder}-${to}`, app.folder);
	};
	const TOLD = /led to .*-spring before\. Unsaved text is kept with that folder \((?:Depths\.ssl, Untitled-1|Untitled-1, Depths\.ssl)\)\. Open that folder to have it back\./;
	const told = async () => (await app.front()).notices.some((each) => TOLD.test(each));
	await app.open("Wells/Depths.ssl");
	await app.goTo(1, 1);
	await app.type("/* mine;");
	await app.keys("mod+n");
	await app.type("Read the gauge.");
	await app.until("it is kept", () => [...new Bun.Glob("**/unsaved*/**/[fu]-*.json").scanSync({ cwd: app.base, dot: true })].filter((each) => /\/\* mine;|Read the gauge\./.test(readFileSync(join(app.base, each), "utf8"))).length === 2);
	await app.again(() => turn("autumn"));
	await app.until("it is told of", told);
	await app.open("Wells/Depths.ssl");
	await app.sees("/* autumn;");
	// Once: it is the same folder at the next start.
	await app.again();
	await app.sees("/* autumn;");
	expect(await told()).toBe(false);
	await app.again(() => turn("spring"));
	await app.sees("Read the gauge.");
	expect(await told()).toBe(false);
}));
