// Tables in a document, worked in as in a spreadsheet, in the running app.
import { test } from "bun:test";
import { inApp, RIGHT, type RunningApp } from "./runningApp";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
/** A table as somebody writes one by hand: a short row, a row with a cell too many, a bar in a cell, nothing lined up. */
const DEPTHS = lf("# Depths", "", "| Well | Name | Depth |", "|:--|---|---|", "| W-01 | Mill Lane | 12.5 |", "| W-02 | Quarry |", "| W-03 | north \\| south | 31 | dry? |", "", "End");
/** Where a cell of the table stands. The head is row 0. */
const cell = async (app: RunningApp, row: number, column: number): Promise<{ x: number; y: number }> => {
	const find = `(() => { const at = document.querySelector('.cm-md-table [data-row="${row}"][data-col="${column}"]')?.getBoundingClientRect(); return at ? { x: at.right - 14, y: at.y + at.height / 2 } : null; })()`;
	await app.until(`the table has a cell ${row}, ${column}`, async () => (await app.measure(find)) !== null);
	return app.measure(find);
};
const rows = (...of: string[]) => DEPTHS.replace(/(?<=\n\n)\|[^]*\|(?=\n)/, () => of.join("\n"));
/** In the end the keyboard is there, nothing stands in front, and these notices came and no other. */
const comesTo = (app: RunningApp, keyboard: string, ...notices: string[]) =>
	app.until(`the keyboard on ${keyboard}, and said: ${notices.join(" ") || "nothing"}`, async () => {
		const now = await app.front();
		return now.keyboard === keyboard && !now.dialogs.length && now.notices.sort().join("\n") === notices.sort().join("\n");
	});

test("Tab goes from cell to cell and makes a row at the end, and only what was written in changes", inApp({ files: { "docs/depths.md": DEPTHS } }, async (app) => {
	await app.open("depths.md");
	await app.click(await cell(app, 1, 1));
	await app.type(", west");
	await app.keys("tab");
	await app.type("13");
	// The row that is short gets the cell it had none of; the bar and the cell too many stay.
	await app.keys("tab", "tab", "tab");
	await app.type("8.1");
	await app.keys("mod+s");
	const written = ["| Well | Name | Depth |", "|:--|---|---|", "| W-01 | Mill Lane, west | 13 |", "| W-02 | Quarry | 8.1 |", "| W-03 | north \\| south | 31 | dry? |"];
	await app.saved("docs/depths.md", rows(...written));
	await app.keys("shift+tab");
	await app.type("Quarry | pit");
	await app.click(await cell(app, 3, 2));
	await app.keys("tab");
	await app.type("W-04");
	await app.keys("enter");
	await app.type("W-05");
	await app.keys("escape");
	await app.type("After it.");
	await app.keys("mod+s");
	await app.saved("docs/depths.md", rows(...written.slice(0, 3), "| W-02 | Quarry \\| pit | 8.1 |", written[4]!, "| W-04 |  |  |", "| W-05 |  |  |", "", "After it."));
}));

test("a column that is aligned and moved takes its cell along, and the next letter is added to what that cell says", inApp({ files: { "docs/depths.md": DEPTHS } }, async (app) => {
	await app.open("depths.md");
	await app.click(await cell(app, 2, 1));
	await app.click("More table actions: move, delete, align, sort, format, raw");
	await app.click("Align column right");
	await app.type("!");
	await app.keys("mod+s");
	const aligned = rows("| Well | Name | Depth |", "| :--- | ---: | --- |", "| W-01 | Mill Lane | 12.5 |", "| W-02 | Quarry! |", "| W-03 | north \\| south | 31 | dry? |");
	await app.saved("docs/depths.md", aligned);
	await app.click("Move column right");
	await app.type("?");
	await app.keys("alt+up");
	await app.type(".");
	await app.keys("mod+s");
	await app.saved("docs/depths.md", rows("| Well | Depth | Name |", "| :--- | --- | ---: |", "| W-02 |  | Quarry!?. |", "| W-01 | 12.5 | Mill Lane |", "| W-03 | 31 | north \\| south | dry? |"));
	await app.click("Sort rows Z to A by this column");
	await app.click("Delete row");
	await app.keys("mod+s");
	await app.saved("docs/depths.md", rows("| Well | Depth | Name |", "| :--- | --- | ---: |", "| W-03 | 31 | north \\| south | dry? |", "| W-01 | 12.5 | Mill Lane |"));
	await app.keys(...Array(8).fill("mod+z"), "mod+s");
	await app.saved("docs/depths.md", DEPTHS);
}));

test("cells that are marked with the mouse are copied, emptied and pasted over, and the table grows where the paste is larger", inApp({ files: { "docs/depths.md": DEPTHS } }, async (app) => {
	await app.open("depths.md");
	await app.drag(await cell(app, 1, 1), await cell(app, 2, 2));
	await app.sees("2x2 selected");
	await app.keys("mod+c");
	await app.until("the cells are copied", async () => (await app.clipboard()) === "Mill Lane\t12.5\nQuarry\t");
	await app.keys("delete", "mod+s");
	const emptied = rows("| Well | Name | Depth |", "|:--|---|---|", "| W-01 |  |  |", "| W-02 |  |", "| W-03 | north \\| south | 31 | dry? |");
	await app.saved("docs/depths.md", emptied);
	await app.click(await cell(app, 3, 2));
	await app.paste("30\tSand\n28\tClay, wet\n");
	await app.keys("mod+s");
	await app.saved("docs/depths.md", rows("| Well | Name | Depth | Column |", "| :--- | --- | --- | --- |", "| W-01 |  |  |", "| W-02 |  |", "| W-03 | north \\| south | 30 | Sand | dry? |", "|  |  | 28 | Clay, wet |"));
	await app.keys("mod+z", "mod+s");
	await app.saved("docs/depths.md", emptied);
	await comesTo(app, "the document editor");
}));

test("cells that are copied in a spreadsheet become a table in the text, which its menu sorts and adds to", inApp({ files: { "docs/notes.md": "# Notes\r\n\r\nThe wells:\r\n" } }, async (app) => {
	const table = (...of: string[]) => ["# Notes", "", "The wells:", "", ...of].join("\r\n");
	await app.open("notes.md");
	await app.keys("mod+end", "enter");
	await app.paste("Well\tDepth\tNote\nW-2\t8.1\ta|b\nW-10\t\told\nW-1\t12.5\tdry\n");
	await app.keys("mod+s");
	await app.saved("docs/notes.md", (text) => text.trimEnd() === table("| Well | Depth | Note |", "| --- | --- | --- |", "| W-2 | 8.1 | a\\|b |", "| W-10 |  | old |", "| W-1 | 12.5 | dry |"));
	await app.click(await cell(app, 2, 0), RIGHT);
	await app.click("Sort column");
	await app.click("Sort ascending (A–Z)");
	await app.click(await cell(app, 1, 1), RIGHT);
	await app.sees("Table actions");
	await app.click("Insert row below");
	await app.type("W-1b");
	await app.keys("mod+s");
	await app.saved("docs/notes.md", (text) => text.trimEnd() === table("| Well | Depth | Note |", "| --- | --- | --- |", "| W-1 | 12.5 | dry |", "| W-1b |  |  |", "| W-2 | 8.1 | a\\|b |", "| W-10 |  | old |"));
}));
