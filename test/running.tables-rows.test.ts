// The everyday task `registry` (docs/qa/README.md), in the running app: rows and columns added, moved and deleted.
import { expect, test } from "bun:test";
import { cell, inApp, RIGHT, type RunningApp, SHIFT } from "./runningApp";

// The second row is short, a blank line stands under it, and the last line has no end.
const LINES = ["Well,Name,Depth,Remark", 'W-01,"Mill Lane, north",12.50,"deep, slow"', "W-02,Quarry", "", 'W-03,"Upper ""old"" shaft",31.00,capped', "W-04,Ferry,4.2,"];
const file = (lines: string[]) => lines.join("\r\n");
const lines = (...of: string[]) => of.map((line) => `${line}\n`).join("");
const [HEAD, W1, W2, , W3, W4] = LINES as [string, string, string, string, string, string];
const FILES = { "registry/wells.csv": file(LINES) };

/** The rows as they stand on the screen from top to bottom, by their first cell. */
const shown = (app: RunningApp) => app.measure<string>(`[...document.querySelectorAll(".table-view tbody tr[data-row] > td[data-col]:nth-child(2)")].map((cell) => cell.innerText.trim()).join(" ")`);
/** The row that has the keyboard, as it is counted on the screen, and what its cell says. */
const at = (app: RunningApp) => app.measure<string>(`(() => { const cell = document.activeElement?.closest(".table-view td[data-col]"); return cell ? Number(cell.parentElement.dataset.row) + 1 + " " + cell.innerText.trim() : "none"; })()`);
const columns = (app: RunningApp) => app.measure<string>(`[...document.querySelectorAll(".table-view .table-th-label")].map((label) => label.innerText.trim()).join(" ")`);
const begin = async (app: RunningApp) => {
	await app.open("wells.csv");
	await app.until("the rows are there", async () => (await shown(app)) === "W-01 W-02 W-03 W-04");
};
const saves = async (app: RunningApp, lines: string[]) => {
	await app.keys("mod+s");
	await app.saved("registry/wells.csv", file(lines));
};
const fromMenu = async (app: RunningApp, on: string, ...entries: string[]) => {
	await app.click(on, RIGHT);
	for (const entry of entries) await app.click(entry);
};

test("rows inserted, doubled, moved and deleted from a cell's menu change their own lines and no other", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await fromMenu(app, cell(2, 2), "Row", "Insert row below");
	await app.type("W-02b");
	await app.keys("enter");
	const inserted = [HEAD, W1, W2, "W-02b,,,", "", W3, W4];
	await saves(app, inserted);
	await fromMenu(app, cell(1, 1), "Row", "Duplicate row");
	// The copy is the one gone on with.
	expect(await at(app)).toBe("2 W-01");
	const doubled = [HEAD, W1, W1, W2, "W-02b,,,", "", W3, W4];
	await saves(app, doubled);
	// The last line has no end: with the one above it, it changes places and still has none. Once with the keys too.
	await fromMenu(app, cell(6, 1), "Row", "Move row up");
	expect(await at(app)).toBe("5 W-04");
	await app.keys("alt+up");
	await fromMenu(app, cell(4, 1), "Row", "Move row down");
	expect(await at(app)).toBe("5 W-04");
	const moved = [HEAD, W1, W1, W2, "W-02b,,,", "", W4, W3];
	expect(await shown(app)).toBe("W-01 W-01 W-02 W-02b W-04 W-03");
	await saves(app, moved);
	await fromMenu(app, cell(6, 3), "Delete row");
	expect(await at(app)).toBe("5 4.2");
	await saves(app, moved.slice(0, -1));
	const before = [HEAD, W1, W1, W2, W4, "", "W-02b,,,", W3];
	for (const lines of [moved, before]) {
		await app.keys("mod+z");
		await saves(app, lines);
	}
	await fromMenu(app, cell(4, 2), "Row", "Insert row above");
	await app.type("W-03b");
	await app.keys("enter");
	await saves(app, before.toSpliced(4, 0, "W-03b,,,"));
}));

test("a column is added, renamed and deleted in every row, and the view's sort stays on its own column", inApp({ files: FILES }, async (app) => {
	const sorted = () => app.measure<string>(`[...document.querySelectorAll('.table-view th[aria-sort="descending"] .table-th-label')].map((label) => label.innerText).join()`);
	await begin(app);
	await app.click("Depth");
	await app.click("Depth");
	expect(await shown(app)).toBe("W-03 W-01 W-04 W-02");
	await fromMenu(app, "Remark", "Add column…");
	await app.type("Seen");
	await app.keys("enter");
	await app.until("the value is asked for", async () => (await app.keyboard()).includes("Default value for existing rows in “Seen”"));
	await app.type("May, June");
	await app.keys("enter");
	const added = [`${HEAD},Seen`, `${W1},"May, June"`, `${W2},,,"May, June"`, "", `${W3},"May, June"`, `${W4},"May, June"`];
	await saves(app, added);
	await fromMenu(app, "Seen", "Rename “Seen”…");
	await app.keys("mod+a");
	await app.type("Seen, by whom");
	await app.keys("enter");
	const renamed = [`${HEAD},"Seen, by whom"`, ...added.slice(1)];
	await saves(app, renamed);
	await fromMenu(app, "Name", "Delete “Name”…");
	await app.keys("escape");
	expect(await columns(app)).toBe("Well Name Depth Remark Seen, by whom");
	await fromMenu(app, "Name", "Delete “Name”…");
	await app.click("Delete column");
	await app.until("the column is gone", async () => (await columns(app)) === "Well Depth Remark Seen, by whom");
	expect(await sorted()).toBe("Depth");
	expect(await shown(app)).toBe("W-03 W-01 W-04 W-02");
	await saves(app, ['Well,Depth,Remark,"Seen, by whom"', 'W-01,12.50,"deep, slow","May, June"', 'W-02,,,"May, June"', "", 'W-03,31.00,capped,"May, June"', 'W-04,4.2,,"May, June"']);
	await app.keys("mod+z");
	await saves(app, renamed);
	expect(await sorted()).toBe("Depth");
	// The first one goes with the comma behind it, not with the one before.
	await fromMenu(app, "Well", "Delete “Well”…");
	await app.click("Delete column");
	await app.until("the column is gone", async () => (await columns(app)) === "Name Depth Remark Seen, by whom");
	expect(await sorted()).toBe("Depth");
	await saves(app, ['Name,Depth,Remark,"Seen, by whom"', '"Mill Lane, north",12.50,"deep, slow","May, June"', 'Quarry,,,"May, June"', "", '"Upper ""old"" shaft",31.00,capped,"May, June"', 'Ferry,4.2,,"May, June"']);
}));

test("a column dragged elsewhere is moved in the view only, until its order is written to the file", inApp({ files: FILES }, async (app) => {
	await begin(app);
	const before = await app.measure<{ x: number; y: number }>(`(() => { const r = document.querySelector('.table-view th[data-col="1"]').getBoundingClientRect(); return { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
	await app.drag("Depth", before);
	expect(await columns(app)).toBe("Well Depth Name Remark");
	// What is typed goes to the column that is shown, not to the one that was in its place.
	await app.click(cell(4, 3));
	await app.type("4.4");
	await app.keys("tab");
	expect(await at(app)).toBe("4 Ferry");
	await saves(app, [HEAD, W1, W2, "", W3, "W-04,Ferry,4.4,"]);
	await app.click("Apply to file");
	await saves(app, ["Well,Depth,Name,Remark", 'W-01,12.50,"Mill Lane, north","deep, slow"', "W-02,,Quarry", "", 'W-03,31.00,"Upper ""old"" shaft",capped', "W-04,4.4,Ferry,"]);
	expect(await columns(app)).toBe("Well Depth Name Remark");
	await app.seesNo("Columns reordered");
	await app.keys("mod+z");
	await saves(app, [HEAD, W1, W2, "", W3, "W-04,Ferry,4.4,"]);
	expect(await columns(app)).toBe("Well Depth Name Remark");
}));

test("a row dragged by its number goes where it is dropped, and no row is moved while the rows are sorted", inApp({ files: FILES }, async (app) => {
	const number = async (row: number, below = 0.5) => app.measure<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-row="${row - 1}"] .table-row-num').getBoundingClientRect(), line = document.querySelector('[data-row="${row - 1}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: line.top + line.height * ${below} }; })()`);
	await begin(app);
	await app.drag(await number(1), await number(3, 0.8));
	expect(await shown(app)).toBe("W-02 W-03 W-01 W-04");
	const down = [HEAD, W2, W3, "", W1, W4];
	await saves(app, down);
	await app.drag(await number(4), await number(1, 0.2));
	expect(await shown(app)).toBe("W-04 W-02 W-03 W-01");
	await saves(app, [HEAD, W4, W2, "", W3, W1]);
	await app.click("Well");
	expect(await shown(app)).toBe("W-01 W-02 W-03 W-04");
	await app.drag(await number(4), await number(1, 0.2));
	await app.click(cell(1, 1));
	await app.keys("alt+down");
	await app.until("it is said why", async () => (await app.front()).notices.includes("Clear or apply the active sort before reordering rows."));
	expect(await shown(app)).toBe("W-01 W-02 W-03 W-04");
	await saves(app, [HEAD, W4, W2, "", W3, W1]);
}));

test("ticked rows are filled and deleted together, and one that a filter hides is left alone", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.click("Select row 1");
	await app.click("Select row 4", SHIFT);
	await app.click("Select row 3");
	await app.sees("3 rows selected");
	await app.click("Filter Depth");
	await app.type(".");
	await app.keys("escape");
	expect(await shown(app)).toBe("W-01 W-03 W-04");
	await app.sees("2 rows selected (1 hidden ignored)");
	await app.click("Set column…");
	await app.type("Remark");
	await app.keys("enter");
	await app.until("the value is asked for", async () => (await app.keyboard()).includes("Value for “Remark” across 2 selected rows"));
	await app.type("to do");
	await app.keys("enter");
	const filled = [HEAD, W1.replace('"deep, slow"', "to do"), W2, "", W3, `${W4}to do`];
	await saves(app, filled);
	await app.click("Delete");
	await app.sees("Delete 2 selected rows?");
	await app.click("Delete rows");
	await app.until("the rows are gone", async () => (await shown(app)) === "W-03");
	await saves(app, [HEAD, W2, "", W3]);
	await app.keys("mod+z");
	await saves(app, filled);
}));

test("a status that the list does not have is typed once: the box for one's own begins with it", inApp({ files: { "registry/visits.csv": lines("Visit,Status", "V-1,read", "V-2,open", "V-3,open") } }, async (app) => {
	await app.open("visits.csv");
	await app.click("Select row 2");
	await app.click("Select row 3");
	await app.sees("2 rows selected");
	await app.click("Set Status…");
	await app.type("frozen over");
	await app.keys("enter");
	await app.until("the box begins with it", async () => (await app.look("[role=dialog]")).includes('= "frozen over"'));
	await app.keys("enter", "mod+s");
	await app.saved("registry/visits.csv", lines("Visit,Status", "V-1,read", "V-2,frozen over", "V-3,frozen over"));
}));
