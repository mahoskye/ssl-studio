// The folders of a workspace, in the running app: one that is only to be read.
import { expect, test } from "bun:test";
import { inApp, RIGHT, type RunningApp } from "./runningApp";

/** The number `look` gives a row of the Explorer: a tab may have the same name. */
const row = async (app: RunningApp, name: string) => {
	let at: string | undefined;
	await app.until(`a row ${name}`, async () => Boolean((at = [...(await app.look("[data-panel=explorer]")).matchAll(/^\[(\d+)\] treeitem "(.*?)"/gm)].find((found) => found[2] === name)?.[1])));
	return at!;
};

test("a folder of the workspace that is marked read-only is changed by no way there is, and can be written in again when it is unlocked", inApp({
	files: { "Depths.ssl": "/* gauge;\n" },
	beside: { stations: { "Rain.ssl": "/* gauge there;\r\n", "Snow.ssl": "/* Snow;\n" } },
}, async (app) => {
	await app.open("Rain.ssl");
	await app.sees("1 | /* gauge there;");
	await app.type("/* Kept;\n");
	await app.click(await row(app, "stations"), RIGHT);
	await app.click("Mark as Read-Only");
	// What is not saved yet is asked about first.
	await app.sees("“stations” has 1 unsaved file (Rain.ssl).");
	await app.click("Save & Lock");
	const folder = await row(app, "stations Read-only");
	const kept = "/* Kept;\r\n/* gauge there;\r\n";
	expect(app.disk("../stations/Rain.ssl")).toBe(kept);
	await app.click(".monaco-editor .view-lines");
	await app.type("/* Not this;");
	await app.keys("mod+s");
	await app.sees("“stations” is marked read-only. Unlock the folder to save changes.");
	await app.click(await row(app, "Snow.ssl"));
	await app.keys("mod+x");
	await app.sees("Cannot cut files from a read-only workspace folder. Use Copy instead.");
	await app.keys("delete");
	await app.sees("Cannot move files inside a read-only workspace folder to the trash.");
	await app.click(await row(app, "Depths.ssl"));
	await app.keys("mod+c");
	await app.click(folder);
	await app.keys("mod+v");
	await app.sees("Cannot copy files into a read-only workspace folder.");
	// Replace goes past it, and says so.
	await app.keys("mod+shift+h");
	await app.type("gauge");
	await app.click("Replace");
	await app.type("meter");
	await app.sees("2 results in 2 files");
	await app.click("Replace all");
	await app.keys("enter");
	await app.sees("Replaced 1 match in 1 file. Skipped 1 read-only file.");
	expect([app.disk("Depths.ssl"), app.disk("../stations/Rain.ssl"), app.disk("../stations/Snow.ssl"), app.there("../stations/Depths.ssl")]).toEqual(["/* meter;\n", kept, "/* Snow;\n", false]);
	await app.keys("mod+shift+e");
	await app.click(await row(app, "stations Read-only"), RIGHT);
	await app.click("Make Writable");
	await row(app, "stations");
	await app.open("Rain.ssl");
	await app.sees("2 | /* gauge there;");
	await app.keys("mod+end");
	await app.type("/* This;");
	await app.keys("mod+s");
	await app.saved("../stations/Rain.ssl", `${kept}/* This;`);
}));
