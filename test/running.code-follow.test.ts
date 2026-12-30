// The everyday tasks `follow` and `find` (docs/qa/README.md), in the running app: from a call to its procedure, to the
// other callers and back, and to a name or a place by the keyboard, the breadcrumbs and the outline.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOUBLE, inApp, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

/** Beside the usual ones: a script of the same name with a procedure of the same name, and procedures in a region. */
const FILES = {
	...WELLS,
	"src/Old/Depths.ssl": "/* The old depths;\n:PROCEDURE DepthOf;\n:RETURN 0;\n:ENDPROC;\n",
	"src/Wells/Depths.ssl": `${DEPTHS}\n/* region Checks;\n:PROCEDURE AllDry;\n:PARAMETERS aWells;\n:DECLARE i;\n\n\t:FOR i := 1 :TO Len(aWells);\n\t\t:IF .NOT. DoProc("IsDry", {aWells[i], 3});\n\t\t\t:RETURN .F.;\n\t\t:ENDIF;\n\t:NEXT;\n\n\t:RETURN .T.;\n:ENDPROC;\n/* endregion;\n`,
};

/** Which file is in front, by the folder in the breadcrumbs, and where its cursor is. */
const at = async (app: RunningApp, folder: string, file: string, place: string) => {
	await app.sees(place);
	await app.sees(folder, ".folio-hdr");
	await app.sees(new RegExp(`tab "${file.replace(".", "\\.")}.*selected`));
	await app.keyboardOn("the code editor");
};

/** The files that the list beside the code names: the one it shows, in its head, and those of its rows. */
const listed = (app: RunningApp) =>
	app.measure<string[]>(`[...document.querySelectorAll(".reference-zone-widget .peekview-title, .reference-zone-widget .reference-file")].map((file) => [file.querySelector(".filename, .label-name").innerText, file.querySelector(".dirname, .label-description").innerText].join(" ").trim())`);

test("a call leads to its own procedure, that one to its callers, and Back and Forward go the same way again", inApp({ files: FILES }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	await app.keys("f12");
	await at(app, "src/Wells", "Depths.ssl", "Line 6, column 12.");
	await app.keys("shift+f12");
	/** What the list beside the code says of each row. The list is the editor's, and in no words of the screen. */
	const rows = () => app.measure<string[]>(`[...document.querySelectorAll(".reference-zone-widget .monaco-list-row")].map((row) => row.getAttribute("aria-label").replace(/, full path .*/, ""))`);
	await app.until("the callers are listed", async () => (await rows()).length === 4);
	expect(await rows()).toEqual(["1 symbol in Weekly.ssl", "2 symbols in Depths.ssl", "PROCEDURE DepthOf; in Depths.ssl on line 6 at column 12", 'DoProc("DepthOf", {sWell}); in Depths.ssl on line 17 at column 20']);
	expect(await listed(app)).toEqual(["Depths.ssl src/Wells", "Weekly.ssl src/Reports", "Depths.ssl src/Wells"]);
	await app.click(".reference-zone-widget .monaco-list-row:last-child", DOUBLE);
	// The name in the call is chosen, and the cursor is behind it.
	await at(app, "src/Wells", "Depths.ssl", "Line 17, column 27.");
	await app.back();
	await at(app, "src/Wells", "Depths.ssl", "Line 6, column 12.");
	await app.back();
	await at(app, "src/Reports", "Weekly.ssl", "Line 7, column 42.");
	await app.click("Go Forward");
	await app.sees("Line 6, column 12.");
	await app.click("Go Forward");
	await app.sees("Line 17, column 27.");
	await app.sees(/button "Go Forward.*disabled/);
	expect((await app.front()).notices).toEqual([]);
}));

test("a name is found by its initials, a file by a part of its folder with a line, and the one that is marked is the one that opens", inApp({ files: FILES }, async (app) => {
	await app.open("Weekly.ssl");
	await app.keys("mod+t");
	await app.type("dpo", 30);
	await app.sees('option "DepthOf src/Wells/Depths.ssl"');
	await app.hover("DepthOf src/Old/Depths.ssl");
	await app.sees(/option "DepthOf src\/Old\/Depths\.ssl" \(selected\)/);
	await app.keys("enter");
	await at(app, "src/Old", "Depths.ssl", "Line 2, column 12.");
	await app.keys("mod+p");
	await app.type("depths");
	await app.sees(/option "Depths\.ssl src\/Old\/Depths\.ssl" \(selected\)/);
	// The pointer marks what it moves to. Where it lies still it marks nothing, and the arrows go on from there.
	await app.hover("Depths.ssl src/Wells/Depths.ssl");
	await app.sees(/option "Depths\.ssl src\/Wells\/Depths\.ssl" \(selected\)/);
	await app.keys("up");
	await app.sees(/option "Depths\.ssl src\/Old\/Depths\.ssl" \(selected\)/);
	await app.keys("mod+a");
	await app.type("wells/dep:15:3");
	await app.sees(/option "Depths\.ssl src\/Wells\/Depths\.ssl" \(selected\)/);
	await app.keys("enter");
	await at(app, "src/Wells", "Depths.ssl", "Line 15, column 3.");
	// Two tabs of one name each say their folder.
	await app.sees('tab "Depths.ssl · src/Old"');
	await app.keys("mod+shift+o");
	await app.type("dry");
	await app.sees('option "AllDry Checks · line 23"');
	await app.sees(/option "IsDry line 13" \(selected\)/);
	await app.keys("enter");
	await app.sees("Line 13, column 12.");
	await app.keys("mod+shift+o");
	await app.type("rain");
	await app.sees("Nothing in this file's outline matches.");
	await app.keys("enter", "escape");
	await at(app, "src/Wells", "Depths.ssl", "Line 13, column 12.");
}));

test("the breadcrumbs and the outline say where the cursor is and lead to a name, in the order that is asked for", inApp({ files: FILES, size: { width: 1440, height: 1100 } }, async (app) => {
	const OUTLINE = "[aria-label='Outline of the open file']";
	const names = async () => [...(await app.look(OUTLINE)).matchAll(/treeitem "([^"]*)"/g)].map(([, name]) => name);
	await app.open("Wells/Depths.ssl");
	await app.sees("Checks 14", OUTLINE);
	await app.goTo(28, 9);
	await app.sees("AllDry The cursor is in here 12", OUTLINE);
	await app.sees(/Wells\n.*›\n.*button "Checks"\n.*›\n.*button "AllDry"/, ".folio-hdr");
	await app.click(".folio-sub-inner .crumb:last-child");
	await at(app, "src/Wells", "Depths.ssl", "Line 23, column 12.");
	expect(await names()).toEqual(["DepthOf 6", "sWell", "IsDry 8", "sWell", "nBottom", "Checks 14", "AllDry The cursor is in here 12", "aWells"]);
	await app.click("Outline options");
	await app.click("Sort by: Name");
	await app.until("by their names", async () => (await names())[0] === "Checks 14");
	expect(await names()).toEqual(["Checks 14", "AllDry The cursor is in here 12", "aWells", "DepthOf 6", "sWell", "IsDry 8", "nBottom", "sWell"]);
	await app.click("Outline options");
	await app.click(await app.in("[role=menu]", "Filter…"));
	await app.type("bott");
	await app.until("one name is left, with what it is in", async () => (await names()).join() === "IsDry 8,nBottom");
	await app.click("nBottom");
	await app.sees("IsDry The cursor is in here 8", OUTLINE);
	await app.sees(/Line 14, column \d+\./);
	await app.keyboardOn("the code editor");
}));

test("with several folders open, the list of callers names each file with its folder in front", inApp({ files: FILES, beside: { stations: { "src/Sites.ssl": "/* The stations;\n:PROCEDURE Sites;\n:RETURN 0;\n:ENDPROC;\n" } } }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	await app.keys("shift+f12");
	await app.until("the callers are listed", async () => (await listed(app)).length === 3);
	expect(await listed(app)).toEqual(["Weekly.ssl wells/src/Reports", "Weekly.ssl wells/src/Reports", "Depths.ssl wells/src/Wells"]);
}));

test("while the language server is yet to be started, the outline says that it is starting, and then has the procedures", inApp({ files: WELLS, env: { SSL_STUDIO_HOLDS_LSP: "1" } }, async (app) => {
	const OUTLINE = "[aria-label='Outline of the open file']";
	const said = () => app.measure<string>(`[...document.querySelectorAll(".hint")].map((hint) => hint.textContent).find((text) => /This file's outline/.test(text)) ?? ""`);
	await app.open("Depths.ssl");
	await app.until("the outline says something of the server", async () => (await said()) !== "");
	expect(await said()).toBe("The language server is starting. This file's outline comes from it.");
	writeFileSync(join(app.base, "lsp-may-start"), "");
	await app.sees("DepthOf", OUTLINE);
	expect(await said()).toBe("");
}));

test("Format and Fix All asked for while the language server is yet to be started say that it is starting, and nothing of a restart", inApp({ files: WELLS, env: { SSL_STUDIO_HOLDS_LSP: "1" } }, async (app) => {
	const notices = async () => (await app.front()).notices.join(" | ");
	await app.open("Depths.ssl");
	await app.keys("mod+shift+i");
	await app.until("Format says something", async () => (await notices()) !== "");
	expect(await notices()).toContain("The language server is starting. When it runs, ask again to format SSL files.");
	await app.command("SSL: Fix All");
	await app.until("so does Fix All", async () => (await notices()).includes("ask again to run SSL Quick Fixes."));
	expect(await notices()).not.toContain("not running");
	// Said until it runs, and then it formats.
	writeFileSync(join(app.base, "lsp-may-start"), "");
	await app.until("the notices are gone", async () => (await notices()) === "");
}));

test("Copy for Designer and the SSL in a document, asked for while the language server is yet to be started, say that it is starting, and are formatted once it runs", inApp({ files: { ...WELLS, "src/Wells/Rough.ssl": ":PROCEDURE Level;\n:RETURN 1;\n:ENDPROC;\n", "docs/level.md": "# Level\n\n```ssl\n:PROCEDURE Level;\n:RETURN 1;\n:ENDPROC;\n```\n" }, env: { SSL_STUDIO_HOLDS_LSP: "1" } }, async (app) => {
	const said = async (words: string) => app.until(`it says: ${words}`, async () => (await app.front()).notices.join(" | ").includes(words));
	await app.open("level.md");
	await app.command("Format document");
	await said("Skipped 1 SSL code block because the language server is starting.");
	await app.click("Designer");
	await said("Copied the SSL code block for Designer (unformatted — the language server is starting; copy again when it runs).");
	await app.open("Rough.ssl");
	await app.sees("PROCEDURE Level");
	await app.keys("mod+shift+c");
	await said("Copied the file for Designer (unformatted — the language server is starting; copy again when it runs).");
	expect(await app.clipboard()).toBe(":PROCEDURE Level;\n:RETURN 1;\n:ENDPROC;\n");
	expect((await app.front()).notices.join(" | ")).not.toContain("not running");
	writeFileSync(join(app.base, "lsp-may-start"), "");
	await app.sees("Level", "[aria-label='Outline of the open file']");
	await app.keys("mod+shift+c");
	await said("formatted, for Designer.");
	expect(await app.clipboard()).toContain("\n\t:RETURN 1;");
}));

test("while the language server starts again after it stopped by itself, Go to Symbol and the blocks say that it is starting", inApp({ files: { ...WELLS, "src/Bare.ssl": ":RETURN 1;\n", "src/Other.ssl": ":RETURN 2;\n" }, env: { SSL_STUDIO_HOLDS_LSP: "1" } }, async (app) => {
	writeFileSync(join(app.base, "lsp-may-start"), "");
	await app.open("Bare.ssl");
	await app.command("Go to Symbol in Editor");
	await app.sees("This file has no symbols.", "[role=dialog]");
	writeFileSync(join(app.base, "lsp-dies"), "");
	await app.sees("The language server is starting.", "[role=dialog]");
	await app.keys("escape");
	await app.open("Other.ssl");
	await app.click("Blocks");
	await app.sees("The language server is starting. The blocks come from it.");
	// And then they are there.
	writeFileSync(join(app.base, "lsp-may-start"), "");
	await app.until("the blocks are drawn", async () => !(await app.look()).includes("The blocks come from it"));
	await app.sees("Collapse all");
}));
