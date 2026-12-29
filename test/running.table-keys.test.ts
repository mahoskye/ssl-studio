// The keys of a table, as a sheet has them, in the running app: where the keyboard is after a start, what Tab writes in the
// text, and moving, marking and going about in the cells.
import { expect, test } from "bun:test";
import { inApp, RIGHT, SHIFT, type RunningApp } from "./runningApp";

/** The words of the cells of that kind, those of a row with a bar between them: of every row that has one. */
const cells = (app: RunningApp, kind: string) =>
	app.measure<string[]>(`[...document.querySelectorAll(".table-view tbody tr[data-row]")].map((tr) => [...tr.querySelectorAll(${JSON.stringify(kind)})]).filter((tds) => tds.length).map((tds) => tds.map((td) => td.textContent.replace(/[\\ue000-\\uf8ff]/g, "")).join("|"))`);
/** All rows, as they are shown. */
const rows = (app: RunningApp) => cells(app, "td[data-col]");
const shows = (app: RunningApp, ...expected: string[]) => app.until(`the table shows ${expected.join(" / ")}`, async () => (await rows(app)).join("\n") === expected.join("\n"));
/** A cell to press, by the place of its row in the file and of its column, from 0. */
const at = (row: number, column: number) => `[data-row="${row}"] > [data-col="${column}"]`;
const CUT = "td[data-cut]";
const MARKED = "td.cell-in-range";
const has = (app: RunningApp, cell: string) => app.until(() => `${cell} has the keyboard`, async () => (await app.keyboard()) === `td "${cell}"`);

test("Tab in the text of a tab-separated file writes a tab, though spaces are set and the file has spaces at its line starts", inApp({
	files: { "wells.tsv": "Well\tKind\tDepth\r\n  W-01\tShaft\t12\r\n  W-02\r\n    W-03\tBore\t8\r\n", "rain.TAB": "Station\tMillimetres\n" },
	settings: { ssl: { format: { indentStyle: "space", indentSize: 2 } } },
}, async (app) => {
	const typed = async (...values: string[]) => {
		await app.toEnd();
		for (const [at, value] of values.entries()) {
			if (at) await app.keys("tab");
			await app.type(value);
		}
		await app.keys("mod+s");
	};
	const wells = app.disk("wells.tsv");
	await app.open("wells.tsv");
	await app.click("Text");
	await app.sees("1 | Well");
	await typed("W-04", "", "31.5");
	await app.saved("wells.tsv", `${wells}W-04\t\t31.5`);
	await app.open("rain.TAB");
	await app.sees("1 | Station");
	await typed("R-1", "4");
	await app.saved("rain.TAB", "Station\tMillimetres\nR-1\t4");
}));

test("after a start the chosen cell of the table in use has the keyboard, and not that of a table beside it", inApp({
	files: { "wells.csv": "Well,Depth\nW-01,12\nW-02,8\n", "gauges.csv": `Gauge,Level\n${Array.from({ length: 400 }, (_, at) => `G-${at + 1}${at % 7 ? `,${at}.5` : ""}`).join("\n")}\n` },
}, async (app) => {
	await app.open("wells.csv");
	await has(app, "W-01");
	await app.keys("down", "mod+\\");
	await app.open("gauges.csv");
	// Far down, in a row that is drawn only when one is there: the third from the end.
	await app.toEnd();
	await app.keys("up", "up");
	await has(app, "397.5");
	await app.again();
	await has(app, "397.5");
	// The arrows go on from it.
	await app.keys("left");
	await has(app, "G-398");
	// The same table in both halves, and the second one in use.
	await app.click({ x: 500, y: 400 });
	await app.open("gauges.csv");
	await app.toStart();
	await has(app, "G-1");
	await app.click({ x: 1100, y: 400 });
	await app.toEnd();
	await app.keys("up");
	await has(app, "398.5");
	await app.again();
	await has(app, "398.5");
	expect(await app.measure<boolean>("document.activeElement.getBoundingClientRect().left > innerWidth / 2")).toBe(true);
	expect(await app.look()).not.toContain("unsaved changes");
}));

const LEVELS = 'Gauge,Level,Remark\r\nG-01,3.2,\r\nG-02,,"low, slow"\r\nG-03,1.1\r\nG-04,7,dry\r\n';

test("cells that are cut stay until they are pasted, and then go there in one step, over their own places and into another table", inApp({
	files: { "gauges.csv": LEVELS, "old.tsv": "Gauge\tLevel\nG-90\t0.4\n" },
}, async (app) => {
	const undone = async () => {
		await app.keys("mod+z", "mod+s");
		await app.saved("gauges.csv", LEVELS);
	};
	await app.open("gauges.csv");
	await has(app, "G-01");
	// The level and the remark of the first two gauges.
	await app.keys("right", "shift+right", "shift+down", "mod+x");
	expect(await cells(app, CUT)).toEqual(["3.2|", "|low, slow"]);
	// One frame around the four.
	expect(await app.measure<string[]>(`[...document.querySelectorAll("${CUT}")].map((td) => td.dataset.cut + (getComputedStyle(td, "::after").backgroundImage.includes("gradient") ? "" : ", not drawn"))`)).toEqual(["top left", "top right", "bottom left", "right bottom"]);
	await shows(app, "G-01|3.2|", "G-02||low, slow", "G-03|1.1|", "G-04|7|dry");
	await app.until("they are in the clipboard", async () => (await app.clipboard()) === "3.2\t\n\tlow, slow");
	// One row further down, half on themselves.
	await app.keys("left", "mod+v");
	await has(app, "3.2");
	expect(await cells(app, CUT)).toEqual([]);
	expect(await cells(app, MARKED)).toEqual(["3.2|", "|low, slow"]);
	await app.keys("mod+s");
	await app.saved("gauges.csv", 'Gauge,Level,Remark\r\nG-01,,\r\nG-02,3.2,\r\nG-03,,"low, slow"\r\nG-04,7,dry\r\n');
	// The clipboard has them still: pasted again they are a copy.
	await app.click(at(3, 1));
	await app.keys("mod+v");
	await shows(app, "G-01||", "G-02|3.2|", "G-03||low, slow", "G-04|3.2|", "||low, slow");
	await app.keys("mod+z");
	await undone();

	// The rows that are ticked, into another file with a column less, and back out of it with one step.
	await app.click("[aria-label='Select row 3']");
	await app.click("[aria-label='Select row 4']");
	await app.keys("mod+x");
	await app.until("they are in the clipboard as they are copied", async () => (await app.clipboard()) === "Gauge\tLevel\tRemark\nG-03\t1.1\t\nG-04\t7\tdry");
	await app.open("old.tsv");
	await has(app, "G-90");
	await app.keys("down", "mod+v");
	await has(app, "G-03");
	await shows(app, "G-90|0.4", "G-03|1.1", "G-04|7");
	expect((await app.front()).notices).toEqual([expect.stringContaining("The last column copied was left out")]);
	await app.keys("mod+s");
	await app.saved("old.tsv", "Gauge\tLevel\nG-90\t0.4\nG-03\t1.1\nG-04\t7\n");
	await app.open("gauges.csv");
	await shows(app, "G-01|3.2|", "G-02||low, slow", "||", "||dry");
	await app.keys("mod+s");
	await app.saved("gauges.csv", LEVELS.replace("G-03,1.1", ",").replace("G-04,7", ","));
	await undone();
	await app.open("old.tsv");
	await shows(app, "G-90|0.4");
}));

test("Escape, another copy and typing let go of what was cut, and in a read-only table it is copied only", inApp({
	files: { "gauges.csv": LEVELS },
	beside: { old: { "wells.csv": "Well,Depth\nW-01,12\n" } },
}, async (app) => {
	/** The levels, after what is done with the first one cut, and it is pasted onto the last. */
	const pastedAfter = async (work: () => Promise<unknown>, cut = () => app.keys("mod+x")) => {
		await app.click(at(0, 1));
		await cut();
		await app.until("it is cut", async () => (await cells(app, CUT)).join() === "3.2");
		await work();
		await app.until("it is not cut any more", async () => !(await cells(app, CUT)).length);
		await app.click(at(3, 1));
		await app.keys("mod+v");
		await app.until("it is pasted", async () => (await rows(app))[3] !== "G-04|7|dry");
		const levels = (await rows(app)).map((row) => row.split("|")[1]);
		await app.keys("mod+z");
		await app.until("it is taken back", async () => (await rows(app))[3] === "G-04|7|dry");
		return levels;
	};
	await app.open("gauges.csv");
	await app.sees("low, slow");
	const fromTheMenu = async () => (await app.click(at(0, 1), RIGHT), await app.click("Cut cell"));
	expect(await pastedAfter(() => app.keys("escape"), fromTheMenu)).toEqual(["3.2", "", "1.1", "3.2"]);
	expect(await pastedAfter(() => app.keys("down", "down", "mod+c"))).toEqual(["3.2", "", "1.1", "1.1"]);
	expect(await pastedAfter(async () => (await app.keys("down"), await app.type("4"), await app.keys("escape")))).toEqual(["3.2", "", "1.1", "3.2"]);
	expect(app.disk("gauges.csv")).toBe(LEVELS);

	await app.click("old", RIGHT);
	await app.click("Mark as Read-Only");
	await app.open("wells.csv");
	await has(app, "W-01");
	await app.keys("mod+x");
	await app.until("it is copied", async () => (await app.clipboard()) === "W-01");
	expect(await cells(app, CUT)).toEqual([]);
	expect((await app.front()).notices).toEqual([]);
}));

test("Ctrl+A marks the table as its filter and order show it, and in an open cell its words; Ctrl and an arrow go to the edge of the filled cells", inApp({
	files: { "gauges.csv": `${LEVELS}G-05,,\r\nG-06,0.5,dry\r\n` },
}, async (app) => {
	await app.open("gauges.csv");
	await has(app, "G-01");
	// Largest first; the gauges with no level are last, as they are the other way round.
	await app.click("Level");
	await app.until("sorted", async () => (await rows(app))[0] === "G-06|0.5|dry");
	expect((await rows(app)).map((row) => row.slice(0, 4))).toEqual(["G-06", "G-03", "G-01", "G-04", "G-02", "G-05"]);
	await app.click("Level");
	await app.until("sorted the other way", async () => (await rows(app))[0] === "G-04|7|dry");
	expect((await rows(app)).map((row) => row.slice(0, 4))).toEqual(["G-04", "G-01", "G-03", "G-06", "G-02", "G-05"]);
	await app.click(at(3, 1));
	await app.keys("mod+down");
	await has(app, "0.5");
	await app.keys("mod+shift+up");
	expect(await cells(app, MARKED)).toEqual(["7", "3.2", "1.1", "0.5"]);
	await app.keys("mod+left");
	await has(app, "G-04");
	expect(await cells(app, MARKED)).toEqual([]);
	await app.keys("mod+a");
	expect(await cells(app, MARKED)).toEqual(await rows(app));
	expect(await app.keyboard()).toBe('td "G-04"');
	await app.click(at(3, 2), RIGHT);
	await app.click("Filter by “dry”");
	await shows(app, "G-04|7|dry", "G-06|0.5|dry");
	await app.click(at(3, 0));
	await app.keys("mod+a", "mod+c");
	await app.until("the rows that are shown are copied", async () => (await app.clipboard()) === "G-04\t7\tdry\nG-06\t0.5\tdry");
	// In an open cell the words of the cell are marked, and nothing else.
	await app.keys("escape", "f2", "mod+a");
	await app.type("G-40");
	await app.keys("enter", "mod+s");
	await app.saved("gauges.csv", `${LEVELS.replace("G-04", "G-40")}G-05,,\r\nG-06,0.5,dry\r\n`);
}));

test("cells moved into another file go back in both files or in neither: when one has gone on, is closed or is read-only", inApp({
	files: { "gauges.csv": LEVELS, "old.csv": "Gauge,Level\nG-90,0.4\n" },
	beside: { store: { "wells.csv": "Well,Depth\nW-01,12\nW-02\n" } },
}, async (app) => {
	const inTheTree = (name: string) => app.click(`[role=treeitem][title$="${name}"]`);
	const says = (...words: string[]) => app.until(`a notice says ${words.join(" … ")}`, async () => (await app.front()).notices.some((notice) => words.every((each) => notice.includes(each))));
	const MOVED = ["G-90|0.4", "G-03|1.1"];
	// One click on each file, which opens it for a look only.
	await inTheTree("gauges.csv");
	await app.sees("low, slow");
	await app.click(at(2, 0));
	await app.keys("shift+right", "mod+x");
	await inTheTree("old.csv");
	await app.click(at(0, 1));
	await app.keys("home", "down", "mod+v");
	await shows(app, ...MOVED);

	// The first file has gone on since: nothing goes back in the second one, in its table and in its text.
	await app.open("gauges.csv");
	await app.click(at(0, 2));
	await app.type("dry");
	await app.keys("enter");
	const further = ["G-01|3.2|dry", "G-02||low, slow", "||", "G-04|7|dry"];
	await shows(app, ...further);
	await app.open("old.csv");
	await app.keys("mod+z");
	await says("gauges.csv has been changed since", "Undo there first");
	await shows(app, ...MOVED);
	await app.click("Text");
	await app.sees("3 | G-03,1.1");
	await app.keys("mod+z");
	await app.sees("3 | G-03,1.1");
	await app.click("Table");
	await app.click("Show");
	await shows(app, ...further);
	// There it goes back a step at a time, and the move in both.
	await app.keys("mod+z", "mod+z");
	await shows(app, "G-01|3.2|", "G-02||low, slow", "G-03|1.1|", "G-04|7|dry");
	await app.open("old.csv");
	await shows(app, "G-90|0.4");
	expect(await app.look()).not.toContain("unsaved changes");

	// Done again, saved, and the first file closed.
	await app.keys("mod+y", "mod+s");
	await app.saved("old.csv", "Gauge,Level\nG-90,0.4\nG-03,1.1\n");
	await app.open("gauges.csv");
	await app.keys("mod+s");
	await app.saved("gauges.csv", LEVELS.replace("G-03,1.1", ","));
	// The app hears of it a moment after it is on the disk, and asks before it closes a file that is not saved.
	await app.seesNo("unsaved changes");
	await app.keys("mod+w");
	await shows(app, ...MOVED);
	await app.keys("mod+z");
	await says("gauges.csv is closed");
	await shows(app, ...MOVED);
	await app.click("Open");
	await shows(app, "G-01|3.2|", "G-02||low, slow", "||", "G-04|7|dry");
	await app.keys("mod+z", "mod+s");
	await app.saved("gauges.csv", LEVELS);
	await app.open("old.csv");
	await shows(app, "G-90|0.4");
	await app.keys("mod+s");
	await app.saved("old.csv", "Gauge,Level\nG-90,0.4\n");

	// One cell out of a folder that is marked read-only after that; and the next one, cut before it was, is only copied.
	await app.open("wells.csv");
	await has(app, "W-01");
	await app.keys("mod+x");
	await app.open("old.csv");
	await app.toStart();
	await app.keys("mod+v", "mod+s");
	await app.saved("old.csv", "Gauge,Level\nW-01,0.4\n");
	await app.open("wells.csv");
	await shows(app, "|12", "W-02|");
	await app.keys("mod+s");
	// Before it marks a folder, too.
	await app.saved("../store/wells.csv", "Well,Depth\n,12\nW-02\n");
	await app.seesNo("unsaved changes");
	await app.keys("right", "mod+x");
	await app.click("store", RIGHT);
	await app.click("Mark as Read-Only");
	await app.open("old.csv");
	await app.keys("right", "mod+v");
	await says("wells.csv is marked read-only", "copied and not moved");
	await shows(app, "W-01|12");
	await app.keys("mod+z", "mod+z");
	await says("“store” is marked read-only");
	await shows(app, "W-01|0.4");
	await app.open("wells.csv");
	await shows(app, "|12", "W-02|");
	expect(await app.look()).not.toContain("unsaved changes");
}));

test("what is cut goes to one place, but for what finds no column there; from a file that was changed or closed since it is a copy", inApp({
	files: { "gauges.csv": LEVELS, "new.csv": "" },
}, async (app) => {
	const asItWas = async (steps = 1) => {
		for (let step = 0; step < steps; step++) await app.keys("mod+z");
		await shows(app, "G-01|3.2|", "G-02||low, slow", "G-03|1.1|", "G-04|7|dry");
	};
	await app.open("gauges.csv");
	// One cell, onto three that are marked.
	await app.click(at(0, 1));
	await app.keys("mod+x");
	await app.click(at(1, 1));
	await app.keys("shift+down", "shift+down", "mod+v");
	await shows(app, "G-01||", "G-02|3.2|low, slow", "G-03|1.1|", "G-04|7|dry");
	await asItWas();
	// Two columns, onto the last one there is.
	await app.click(at(3, 1));
	await app.keys("shift+right", "mod+x");
	await app.click(at(0, 2));
	await app.keys("mod+v");
	await shows(app, "G-01|3.2|7", "G-02||low, slow", "G-03|1.1|", "G-04||dry");
	await asItWas();
	// The rows are others once one over them is deleted.
	await app.click(at(2, 0));
	await app.keys("shift+right", "mod+x");
	await app.click(at(1, 0), RIGHT);
	await app.click("Delete row");
	await shows(app, "G-01|3.2|", "G-03|1.1|", "G-04|7|dry");
	await app.click(at(0, 0));
	await app.keys("mod+v");
	await shows(app, "G-03|1.1|", "G-03|1.1|", "G-04|7|dry");
	await asItWas(2);
	// The first line read as a row: it is counted with them then.
	const firstLine = async () => (await app.click("Table actions"), await app.click("Table format"), await app.click("First row is header"));
	await app.click(at(0, 1));
	await app.keys("mod+x");
	await firstLine();
	await app.click(at(4, 1));
	await app.keys("mod+v");
	await shows(app, "Gauge|Level|Remark", "G-01|3.2|", "G-02||low, slow", "G-03|1.1|", "G-04|3.2|dry");
	await app.keys("mod+z");
	await firstLine();
	await asItWas(0);
	// From the menu, into an empty file, out of a clipboard that has the line ends of Windows.
	await app.click(at(2, 0));
	await app.keys("shift+right", "shift+down");
	await app.click(at(3, 1), RIGHT);
	await app.click("Cut 2 × 2 cells");
	await app.until("they are in the clipboard", async () => (await app.clipboard()) === "G-03\t1.1\nG-04\t7");
	await app.open("new.csv");
	await app.paste("G-03\t1.1\r\nG-04\t7\r\n");
	await app.keys("mod+s");
	await app.saved("new.csv", (text) => text.replace(/\r/g, "").trimEnd() === "G-03,1.1\nG-04,7");
	await app.open("gauges.csv");
	await shows(app, "G-01|3.2|", "G-02||low, slow", "||", "||dry");
	await asItWas();
	await app.open("new.csv");
	await app.until("the other file is empty again", async () => !(await rows(app)).length);

	await app.open("gauges.csv");
	await app.click(at(3, 0));
	await app.keys("mod+x", "mod+w");
	await app.until("it is closed", async () => !(await app.look()).includes("low, slow"));
	await app.keys("mod+v", "mod+s");
	await app.until("it is told as a copy", async () => (await app.front()).notices.some((notice) => notice.includes("gauges.csv is closed") && notice.includes("copied and not moved")));
	await app.saved("new.csv", (text) => text.trimEnd() === "G-04");
	expect(app.disk("gauges.csv")).toBe(LEVELS);
}));

test("in a sorted table with a hidden column the frame, the marking and Ctrl with an arrow go by what is shown, also on the blank last row", inApp({
	files: { "snow.csv": "Course,Depth,Density,Remark,Weight\nS-01,80,,,12\nS-02,95,0.3,,\nS-03,60,,wet,8\nS-04,,,,\n" },
}, async (app) => {
	/** The column of the cell with the keyboard, and whether that is on the blank last row. */
	const place = () => app.measure<string>(`document.activeElement.dataset.col + (document.activeElement.closest("tfoot") ? " blank" : "")`);
	await app.open("snow.csv");
	await has(app, "S-01");
	await app.click("Depth");
	await app.until("sorted", async () => (await rows(app))[0] === "S-03|60||wet|8");
	await app.click("Depth", RIGHT);
	await app.click("Column layout");
	await app.click("Hide “Depth”");
	await shows(app, "S-03||wet|8", "S-01|||12", "S-02|0.3||", "S-04|||");

	// Over the gap to the next filled cell, and in the column over the empty one to the end.
	await app.click(at(0, 0));
	await app.keys("mod+right");
	await has(app, "12");
	await app.keys("mod+left");
	await has(app, "S-01");
	await app.click(at(1, 0));
	await app.keys("mod+right");
	await has(app, "0.3");

	// The first two rows as they are shown, which are the third and the first of the file.
	await app.click(at(2, 0));
	await app.keys("shift+down", "mod+x");
	expect(await app.measure<string[]>(`[...document.querySelectorAll("${CUT}")].map((td) => td.textContent + ": " + td.dataset.cut)`)).toEqual(["S-03: top right left", "S-01: right bottom left"]);
	await app.keys("escape");
	expect(await cells(app, CUT)).toEqual([]);
	expect(await cells(app, MARKED)).toEqual(["S-03", "S-01"]);

	// From the whole table to a few cells of it, with a key and with a click.
	await app.keys("mod+a");
	expect(await cells(app, MARKED)).toEqual(await rows(app));
	await app.keys("shift+down");
	expect(await cells(app, MARKED)).toEqual(["S-01", "S-02"]);
	await app.keys("mod+a");
	await app.click(at(3, 2), SHIFT);
	expect(await cells(app, MARKED)).toEqual(["S-02|0.3", "S-04|"]);

	await app.click(at(3, 3));
	await app.keys("down");
	expect(await place()).toBe("3 blank");
	await app.keys("mod+left");
	expect(await place()).toBe("0 blank");
	await app.keys("mod+right");
	expect(await place()).toBe("4 blank");
	await app.keys("mod+up");
	await has(app, "12");
	await app.click(at(3, 3));
	await app.keys("down", "mod+a");
	expect(await cells(app, MARKED)).toEqual(await rows(app));
}));
