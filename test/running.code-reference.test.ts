// The everyday task `write` (docs/qa/README.md), in the running app: a name of the language is looked up beside the
// code, read, and written where the cursor is.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const PANEL = "[data-panel=reference]";
const CATALOG = "[aria-label='SSL Reference catalog']";
/** The sections that stand in the catalog, with what each counts. */
const sections = async (app: RunningApp) => [...(await app.look(CATALOG)).matchAll(/treeitem "([A-Z][A-Z ]+)(?: (\d+))?"/g)].map(([, name, count]) => `${name} ${count ?? "all"}`);

test("a name found in the Reference by a part of it is read and written at the cursor", inApp({ files: WELLS }, async (app) => {
	const before = app.disk("src/Reports/Weekly.ssl");
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.keys("ctrl+g");
	await app.type("8:1");
	await app.keys("enter");
	await app.sees("Line 8, column 1.");
	await app.click("Reference");
	await app.sees("Filter the reference");
	await app.type("limsstr");
	await app.sees('treeitem "LimsString"', CATALOG);
	expect(await sections(app)).toEqual(["FUNCTIONS 1"]);
	await app.keys("down", "down", "down", "enter");
	await app.sees('LimsString(NIL) returns "NIL".', PANEL);
	await app.sees("Functions › String", PANEL);
	await app.click("Insert");
	await app.until("the editor has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("(1);");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", before.replace("	aAdd(aLines", "LimsString(1);	aAdd(aLines"));
}));

test("Clear filter in the Reference takes away the words and the section, and the cross of a section only the section", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.click("Reference");
	await app.sees("FUNCTIONS", CATALOG);
	const all = await sections(app);
	expect(all.length).toBeGreaterThan(8);
	await app.click("Filter by section");
	await app.keys("down", "down", "down", "down", "enter");
	await app.sees('button "Filter section: Keywords"', PANEL);
	await app.sees('button "Keywords" {Clear section filter}', PANEL);
	expect((await sections(app)).map((one) => one.split(" ")[0])).toEqual(["KEYWORDS"]);
	// The word is one of a function, and there is none in this section.
	await app.click("Filter the reference");
	await app.type("limsstr");
	await app.sees("No entry matches", PANEL);
	await app.click(`${PANEL} [title="Clear section filter"]`);
	await app.sees('treeitem "LimsString"', CATALOG);
	await app.sees(/textbox "Filter the reference" \(= "limsstr"/, PANEL);
	await app.click("Filter by section");
	await app.keys("end", "up", "up", "enter");
	await app.sees("No entry matches", PANEL);
	await app.click("Clear filter");
	await app.sees('button "Filter by section"', PANEL);
	await app.seesNo("Clear section filter", PANEL);
	expect(await sections(app)).toEqual(all);
	await app.seesNo("limsstr", PANEL);
}));

const NOTE = "# The upper wells\n\nThe first one is dry in July.\n\nThe second one is read by hand.\n\n- the ladder is loose\n- the lid sticks\n\nThe third one has a logger.\n";

test("while a document is read, what comes after the cursor and the pointer is dim, and the later of the two counts", inApp({ files: { ...WELLS, "docs/notes/upper-wells.md": NOTE } }, async (app) => {
	const LINES = NOTE.split("\n").filter(Boolean).map((line) => line.replace(/^[#-] /, ""));
	/** The dim lines, from the first of them on. How dim one is, is in no words of the screen. */
	const dim = () => app.measure<string[]>(`[...document.querySelectorAll(".cm-md-read-below")].map((line) => line.innerText.trim()).filter(Boolean)`);
	const dimFrom = (line: number) => app.until(`all from “${LINES[line] ?? "nothing"}” on is dim`, async () => (await dim()).join("\n") === LINES.slice(line).join("\n"));
	/** The pointer over a line of the document, counted with the empty ones. */
	const over = (line: number) => app.hover(`.cm-content > :nth-child(${line})`);
	await app.open("upper-wells.md");
	await app.sees("The third one has a logger.");
	await dimFrom(1);
	await over(5);
	await dimFrom(3);
	await app.keys("down", "down", "down", "down", "down", "down");
	await app.sees("Line 7, ");
	await dimFrom(4);
	await over(3);
	await dimFrom(4);
	// In the finished view there is no cursor.
	await app.click("Read");
	await over(3);
	await dimFrom(2);
	await over(10);
	await dimFrom(6);
}));
