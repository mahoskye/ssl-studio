// The everyday task `registry` (docs/qa/README.md), in the running app: the file under the table. What it is written in, its
// text, a change of it from outside, a long one and an empty one.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { cell, inApp, NEW_LINE, type RunningApp } from "./runningApp";

/** The rows on the screen from top to bottom, each as its cells with a stroke between. */
const rows = (app: RunningApp) => app.measure<string[]>(`[...document.querySelectorAll(".table-view tbody tr[data-row]")].map((row) => [...row.querySelectorAll("td[data-col]")].map((cell) => cell.innerText.trim()).join("|"))`);
/** The row and the column that have the keyboard, as they are counted on the screen. */
const at = (app: RunningApp) => app.measure<string>(`(() => { const cell = document.activeElement?.closest(".table-view td[data-col]"); return cell ? (cell.parentElement.dataset.row === undefined ? "new" : Number(cell.parentElement.dataset.row) + 1) + " " + (Number(cell.dataset.col) + 1) : "none"; })()`);
const lines = (...of: string[]) => of.map((line) => `${line}\n`).join("");

test("a file with semicolons in Windows-1252 stays one, and a letter it cannot hold is refused before anything is written", inApp({
	files: { "registry/pegel.csv": Buffer.from('Pegel;Fluß;Höhe;Notiz\r\nP-1;Mühlbach;1,5;"eins; zwei"\r\nP-2;Große Au;2,75\r\n', "latin1") },
}, async (app) => {
	const bytes = () => readFileSync(app.path("registry/pegel.csv"), "latin1");
	const saves = async (text: string) => {
		await app.keys("mod+s");
		await app.until(() => `the file is ${JSON.stringify(text)}. It is ${JSON.stringify(bytes())}`, () => bytes() === text);
	};
	await app.open("pegel.csv");
	await app.sees("Große Au");
	expect(await rows(app)).toEqual(["P-1|Mühlbach|1,5|eins; zwei", "P-2|Große Au|2,75|"]);
	await app.click(cell(2, 3));
	await app.type("3,5");
	await app.keys("tab");
	await app.type("Zufluß; neu");
	await app.keys("enter");
	const written = 'Pegel;Fluß;Höhe;Notiz\r\nP-1;Mühlbach;1,5;"eins; zwei"\r\nP-2;Große Au;3,5;"Zufluß; neu"\r\n';
	await saves(written);
	await app.click(cell(1, 4));
	await app.type("Pegel ≥ 2");
	await app.keys("enter", "mod+s");
	await app.until("the refusal is told", async () => (await app.front()).notices.some((notice) => notice.includes("Windows-1252, which has no way to write “≥”")));
	expect(bytes()).toBe(written);
	await app.sees('tab "pegel.csv, unsaved changes"');
	await app.keys("mod+z");
	await app.click(cell(1, 4));
	await app.keys("delete");
	await saves(written.replace('"eins; zwei"', ""));
}));

test("the table and its text are one: what is changed in the one is in the other, and undone from there", inApp({
	files: { "registry/wells.tsv": lines("Well\tName, long\tDepth", "W-01\tMill Lane\t12.5", "W-02\tQuarry\t8.1") },
}, async (app) => {
	await app.open("wells.tsv");
	await app.sees("Quarry");
	await app.click(cell(2, 2));
	// The cell is still open as the text is asked for.
	await app.type('Pit "B"');
	await app.click("Text");
	await app.sees("code editor");
	expect((await app.look(".monaco-editor")).split("\n").slice(1, 4).map((line) => line.replace(/^ *\d+ \| /, "").replace(/\s+/g, " "))).toEqual(["Well Name, long Depth", "W-01 Mill Lane 12.5", 'W-02 "Pit ""B""" 8.1']);
	await app.click(".monaco-editor .view-lines");
	await app.toEnd();
	// At a person's pace, as words are offered while a script is written: there Tab would take "Mill" for this one.
	for (const word of ["W-03", "Mil"]) {
		await app.type(word, 90);
		await app.keys("tab");
	}
	await app.type("31");
	await app.keys("enter");
	await app.click("Table");
	await app.sees("3 rows");
	expect(await rows(app)).toEqual(["W-01|Mill Lane|12.5", 'W-02|Pit "B"|8.1', "W-03|Mil|31"]);
	await app.click(cell(3, 3));
	await app.type("32");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.tsv", lines("Well\tName, long\tDepth", "W-01\tMill Lane\t12.5", 'W-02\t"Pit ""B"""\t8.1', "W-03\tMil\t32"));
	await app.click("Text");
	await app.sees("code editor");
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+z", "mod+s");
	await app.saved("registry/wells.tsv", lines("Well\tName, long\tDepth", "W-01\tMill Lane\t12.5", 'W-02\t"Pit ""B"""\t8.1', "W-03\tMil\t31"));
}));

const WELLS = lines("Well,Name,Depth", "W-01,Mill,1", "W-02,Quarry,2");
const OUTSIDE = lines("Well,Name,Depth", "W-00,Ferry,0", "W-01,Mill,1", "W-02,Quarry,2");

test("a file changed on the disk is shown as it is now, and what is typed over it meanwhile is not saved without a question", inApp({ files: { "registry/wells.csv": WELLS } }, async (app) => {
	await app.open("wells.csv");
	await app.sees("Quarry");
	await app.click(cell(2, 2));
	writeFileSync(app.path("registry/wells.csv"), OUTSIDE);
	await app.sees("Ferry");
	expect(await rows(app)).toEqual(["W-00|Ferry|0", "W-01|Mill|1", "W-02|Quarry|2"]);
	expect(await at(app)).toBe("3 2");
	// Now while a cell is open.
	await app.keys("up");
	await app.keys("f2");
	await app.type(" Lane");
	writeFileSync(app.path("registry/wells.csv"), WELLS);
	await app.keys("enter");
	await app.until("it is told", async () => (await app.front()).notices.some((notice) => notice.includes("wells.csv changed on disk while you have unsaved edits.")));
	expect(await rows(app)).toEqual(["W-00|Ferry|0", "W-01|Mill Lane|1", "W-02|Quarry|2"]);
	await app.keys("mod+s");
	await app.sees("wells.csv changed on disk after you opened it. Saving would replace what is there.");
	await app.click("Cancel");
	expect(app.disk("registry/wells.csv")).toBe(WELLS);
	await app.keys("mod+s");
	await app.click("Overwrite the file on disk");
	await app.saved("registry/wells.csv", OUTSIDE.replace("Mill", "Mill Lane"));
	await app.until("nothing is unsaved", async () => !(await app.look("[role=tablist]")).includes("unsaved"));
}));

test("what is chosen goes along with its row when somebody else adds rows and takes some away, also behind another tab", inApp({
	files: { "registry/wells.csv": WELLS, "registry/depths.csv": lines("Read,Depth", "2,dry", "2,dry", "5,wet"), "notes.md": "# Notes\n" },
}, async (app) => {
	const writes = async (name: string, text: string, shown: string) => {
		writeFileSync(app.path(name), text);
		await app.sees(shown);
	};
	await app.open("wells.csv");
	await app.click(cell(2, 2));
	await writes("registry/wells.csv", OUTSIDE, "Ferry");
	expect(await at(app)).toBe("3 2");
	await app.type("Quarry pit");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.csv", OUTSIDE.replace("Quarry", "Quarry pit"));
	// Its row is gone: the next one is chosen, or the one before where there is none.
	await app.click(cell(2, 2));
	await writes("registry/wells.csv", lines("Well,Name,Depth", "W-00,Ferry,0", "W-02,Quarry pit,2", "W-04,Weir,4"), "Weir");
	expect(await at(app)).toBe("2 2");
	await app.keys("down");
	await writes("registry/wells.csv", lines("Well,Name,Depth", "W-00,Ferry,0", "W-02,Quarry deep,2"), "Quarry deep");
	expect(await at(app)).toBe("2 2");
	// Behind another tab.
	await app.open("notes.md");
	writeFileSync(app.path("registry/wells.csv"), lines("Well,Name,Depth", "W-00,Ferry,0", "W-01,Mill,1", "W-02,Quarry deep,2"));
	await app.open("wells.csv");
	await app.sees("Mill");
	await app.until("the keyboard is in the third row", async () => (await at(app)) === "3 2");
	// Nothing names a row here, and two say the same.
	await app.open("depths.csv");
	await app.click(cell(3, 2));
	await writes("registry/depths.csv", lines("Read,Depth", "7,frozen", "2,dry", "2,dry", "5,wet"), "frozen");
	expect(await at(app)).toBe("4 2");
}));

const RAIN = lines("Station,Day,Rain", ...Array.from({ length: 4000 }, (_, i) => `R-${i + 1},2026-01-01,${i % 7}`));

test("in a table of 4,000 rows what is typed goes into the chosen row, also when it was scrolled out of sight", inApp({ files: { "registry/rain.csv": RAIN } }, async (app) => {
	const inSight = (row: number) => app.measure<boolean>(`(() => { const cell = document.querySelector('${cell(row, 1)}'), box = document.querySelector(".table-scroll").getBoundingClientRect(); if (!cell) return false; const r = cell.getBoundingClientRect(); return r.top >= box.top + document.querySelector(".table-view thead").offsetHeight - 1 && r.bottom <= box.bottom + 1; })()`);
	await app.open("rain.csv");
	await app.sees("R-10");
	// Only the rows about the ones in sight are drawn.
	expect((await rows(app)).length).toBeLessThan(200);
	await app.toEnd();
	expect([await at(app), await inSight(4000)]).toEqual(["4000 3", true]);
	await app.type("41.5");
	await app.keys("enter", "up");
	await app.toStart();
	expect([await at(app), await inSight(1)]).toEqual(["1 1", true]);
	await app.keys("pagedown", "pagedown", "pageup", "end");
	const [row] = (await at(app)).split(" ").map(Number) as [number];
	expect(row).toBeGreaterThan(5);
	expect(await inSight(row)).toBe(true);
	await app.wheel(40000, ".table-scroll");
	await app.until("the row is out of sight", async () => !(await inSight(row)));
	await app.type("77");
	await app.until("it is in sight again", () => inSight(row));
	await app.keys("enter", "mod+f");
	await app.type("R-3210");
	await app.until("the row that is found is in sight", () => inSight(3210));
	await app.keys("escape");
	expect(await at(app)).toBe("3210 1");
	await app.keys("mod+s");
	await app.saved("registry/rain.csv", RAIN.replace(/\d+\n$/, "41.5\n").replace(new RegExp(`(\nR-${row},2026-01-01,)\\d`), "$177"));
}));

test("an empty file takes a table that is pasted, or the names of its columns, and separates them as its name says", inApp({ files: { "registry/new.csv": "", "registry/new.tsv": "" } }, async (app) => {
	await app.open("new.csv");
	await app.sees("Nothing is in this file yet.");
	await app.paste('Well\tName\r\nW-01\tMill, north\r\nW-02\t"two\nlines"\r\n');
	expect(await at(app)).toBe("1 1");
	await app.keys("mod+s");
	await app.saved("registry/new.csv", 'Well,Name\nW-01,"Mill, north"\nW-02,"two\nlines"\n'.replaceAll("\n", NEW_LINE));
	await app.open("new.tsv");
	await app.sees("Nothing is in this file yet.");
	await app.click("name its columns…");
	await app.type("Well, Name,,Depth");
	await app.keys("enter");
	await app.until("the first cell is chosen", async () => (await at(app)) === "new 1");
	await app.type("W-1");
	await app.keys("tab", "tab");
	await app.type("a, b");
	await app.keys("enter", "mod+s");
	await app.saved("registry/new.tsv", "Well\tName\tDepth\nW-1\t\ta, b\n".replaceAll("\n", NEW_LINE));
}));
