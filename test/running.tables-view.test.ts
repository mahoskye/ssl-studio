// The everyday task `registry` (docs/qa/README.md), in the running app: a table that shows less than its file, or in another
// order: wide ones, groups, hidden and held columns, what is copied out of them, and where one was in it.
import { expect, test } from "bun:test";
import { cell, DOUBLE, inApp, RIGHT, type RunningApp } from "./runningApp";

/** The rows on the screen from top to bottom, each as its cells with a stroke between; a group as its name and count. */
const rows = (app: RunningApp) => app.measure<string[]>(`[...document.querySelectorAll(".table-view tbody tr:not(.table-virt-spacer)")].map((row) => row.dataset.row === undefined ? row.innerText.replace(/[\\ue000-\\uf8ff\\s]+/g, " ").trim() : [...row.querySelectorAll("td[data-col]")].map((cell) => cell.innerText.trim()).join("|"))`);
/** The row and the column of the chosen cell, as they are counted on the screen. */
const chosen = (app: RunningApp) => app.measure<string>(`(() => { const cell = document.querySelector(".table-view tbody td.cell-selected"); return cell ? Number(cell.parentElement.dataset.row) + 1 + " " + (Number(cell.dataset.col) + 1) : "none"; })()`);
const lines = (...of: string[]) => of.map((line) => `${line}\n`).join("");

const GAUGES = lines("Gauge,River,Level,Seen by", "G-10,Alder,120,Reed", "G-2,Brook,95,Reed", "G-1,Alder,,", 'G-3,"Mill | upper",7,"Hall, Dale"');

test("in a table wider than the window the chosen cell comes into sight, beside a column that is held", inApp({
	files: { "registry/days.csv": lines(...["Station", "R-1", "R-2"].map((first, row) => [first, ...Array.from({ length: 40 }, (_, day) => (row ? day * row : `Day ${day + 1}`))].join())) },
}, async (app) => {
	/** How far a cell's edges are inside the table's, on the left and on the right. */
	const inside = (row: number, column: number) => app.measure<[number, number]>(`(() => { const cell = document.querySelector('${cell(row, column)}').getBoundingClientRect(), box = document.querySelector(".table-scroll").getBoundingClientRect(); return [cell.left - box.left, box.right - cell.right]; })()`);
	await app.open("days.csv");
	await app.sees("R-2");
	await app.click("Station", RIGHT);
	await app.click("Column layout");
	await app.click("Freeze “Station” to left");
	const held = await inside(1, 1);
	await app.click(cell(1, 2));
	await app.keys("end");
	expect((await inside(1, 41))[1]).toBeGreaterThanOrEqual(-1);
	expect((await inside(1, 2))[1]).toBeGreaterThan(1000);
	expect(await inside(1, 1)).toEqual(held);
	await app.type("400");
	await app.keys("tab");
	// Tab after the last cell of a row goes to the first one of the next.
	expect(await chosen(app)).toBe("2 1");
	await app.keys("end", ...Array.from({ length: 25 }, () => "left"));
	expect(await chosen(app)).toBe("2 16");
	// Not under the held column.
	expect((await inside(2, 16))[0]).toBeGreaterThanOrEqual(held[0] + 40);
	await app.type("1500");
	await app.keys("enter", "mod+s");
	await app.saved("registry/days.csv", (text) => text.split("\n")[1]!.endsWith(",38,400") && text.split("\n")[2]!.split(",")[15] === "1500" && text.split("\n")[2]!.endsWith(",76,78"));
}));

test("a table one comes back to has the sort, the filter, the hidden column and the chosen cell it was left with, and all but the filter after a restart", inApp({ files: { "registry/gauges.csv": GAUGES, "AGENTS.md": "# Gauges\n" } }, async (app) => {
	await app.open("gauges.csv");
	await app.sees("Alder");
	await app.click("Level");
	await app.click("Seen by", RIGHT);
	await app.click("Column layout");
	await app.click("Hide “Seen by”");
	await app.click("Filter River");
	await app.type("a");
	await app.keys("escape");
	await app.click(cell(1, 3));
	await app.open("AGENTS.md");
	await app.sees("Gauges");
	// Not with Ctrl+P: that chooses the first cell (R59).
	await app.click('[role=tab][title*="gauges.csv"]');
	await app.sees("2 of 4 rows");
	expect(await rows(app)).toEqual(["G-1|Alder|", "G-10|Alder|120"]);
	expect(await chosen(app)).toBe("1 3");
	await app.type("121");
	await app.keys("enter", "mod+s");
	await app.saved("registry/gauges.csv", GAUGES.replace("120", "121"));
	await app.click(cell(1, 2));
	await app.again();
	await app.until("its cell is chosen", async () => (await chosen(app)) === "1 2");
	expect(await rows(app)).toEqual(["G-1|Alder|", "G-3|Mill | upper|7", "G-2|Brook|95", "G-10|Alder|121"]);
	// The cell should have the keyboard as well (R2).
	await app.click("1 hidden");
	await app.click("Seen by");
	await app.sees("Hall, Dale");
	expect(app.disk("registry/gauges.csv")).toBe(GAUGES.replace("120", "121"));
}));

test("the rows are copied and exported as they are seen: sorted, filtered, in the order of the columns and without a hidden one", inApp({ files: { "registry/gauges.csv": GAUGES } }, async (app) => {
	const seen = async (entry: string) => {
		await app.click("Table actions");
		await app.click("Copy / Export visible rows");
		await app.click(entry);
	};
	await app.open("gauges.csv");
	await app.sees("Alder");
	await app.click("Level");
	await app.click("Filter Level");
	await app.click('.table-filter-item:last-child input');
	await app.keys("escape");
	expect(await rows(app)).toEqual(["G-3|Mill | upper|7|Hall, Dale", "G-2|Brook|95|Reed", "G-10|Alder|120|Reed"]);
	await app.click(cell(4, 4));
	await app.keys("alt+left", "alt+left");
	await app.click("Level", RIGHT);
	await app.click("Column layout");
	await app.click("Hide “Level”");
	expect(await rows(app)).toEqual(["G-3|Hall, Dale|Mill | upper", "G-2|Reed|Brook", "G-10|Reed|Alder"]);
	await seen("As Markdown table");
	await app.until("it is copied", async () => (await app.clipboard()).replace(/\r/g, "") === "| Gauge | Seen by | River |\n| --- | --- | --- |\n| G-3 | Hall, Dale | Mill \\| upper |\n| G-2 | Reed | Brook |\n| G-10 | Reed | Alder |");
	await seen("Export visible rows as CSV file…");
	await app.until("the place is asked for", async () => (await app.keyboard()) === 'combobox "File name"');
	await app.sees("Export 3 visible rows as CSV");
	await app.keys("enter");
	await app.saved("registry/gauges-filtered.csv", lines("Gauge,Seen by,River", 'G-3,"Hall, Dale",Mill | upper', "G-2,Reed,Brook", "G-10,Reed,Alder"));
	// The rows that are ticked are copied alone.
	await app.click("Select row 2");
	await app.click("Copy CSV");
	await app.until("it is copied", async () => (await app.clipboard()).replace(/\r/g, "") === "Gauge,Seen by,River\nG-2,Reed,Brook");
	expect(app.disk("registry/gauges.csv")).toBe(GAUGES);
}));

test("a table without names of columns is read as one, and is given another separator without a value of it changed", inApp({ files: { "registry/readings.csv": '1;Reed;x\r\n2;"Dale; Hall";y, z\r\n3;Hall\r\n' } }, async (app) => {
	const format = async (entry: string) => {
		await app.click("Table actions");
		await app.click("Table format");
		await app.click(entry);
	};
	await app.open("readings.csv");
	await app.sees("Dale; Hall");
	await format("First row is header");
	expect(await rows(app)).toEqual(["1|Reed|x", "2|Dale; Hall|y, z", "3|Hall|"]);
	await app.click(cell(1, 2));
	// A comma in the first line would make it a file with commas: it is put in quotes.
	await app.type("Reed, M.");
	await app.keys("enter", "mod+s");
	const quoted = '1;"Reed, M.";x\r\n2;"Dale; Hall";y, z\r\n3;Hall\r\n';
	await app.saved("registry/readings.csv", quoted);
	expect(await rows(app)).toEqual(["1|Reed, M.|x", "2|Dale; Hall|y, z", "3|Hall|"]);
	await format("Convert file delimiter to…");
	await app.until("the separators are there", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type("Comma");
	await app.keys("enter", "mod+s");
	await app.saved("registry/readings.csv", '1,"Reed, M.",x\r\n2,"Dale; Hall","y, z"\r\n3,Hall\r\n');
	expect(await rows(app)).toEqual(["1|Reed, M.|x", "2|Dale; Hall|y, z", "3|Hall|"]);
	await app.keys("mod+z", "mod+s");
	await app.saved("registry/readings.csv", quoted);
	expect(await rows(app)).toEqual(["1|Reed, M.|x", "2|Dale; Hall|y, z", "3|Hall|"]);
}));

test("rows in groups: one that is given another river goes to its group, and a closed group opens for what is found in it", inApp({ files: { "registry/gauges.csv": GAUGES } }, async (app) => {
	await app.open("gauges.csv");
	await app.sees("Alder");
	await app.click("River", RIGHT);
	await app.click("Group by “River”");
	expect(await rows(app)).toEqual(["Alder 2 rows", "G-10|Alder|120|Reed", "G-1|Alder||", "Brook 1 row", "G-2|Brook|95|Reed", "Mill | upper 1 row", "G-3|Mill | upper|7|Hall, Dale"]);
	await app.click(cell(3, 2), DOUBLE);
	await app.keys("mod+a");
	await app.type("brook");
	await app.keys("enter");
	const grouped = ["Alder 1 row", "G-10|Alder|120|Reed", "Brook 2 rows", "G-2|Brook|95|Reed", "G-1|brook||", "Mill | upper 1 row", "G-3|Mill | upper|7|Hall, Dale"];
	expect(await rows(app)).toEqual(grouped);
	await app.click("Brook 2 rows");
	expect(await rows(app)).toEqual(grouped.filter((row) => !/brook\|/i.test(row)));
	await app.keys("mod+f");
	await app.type("G-2");
	await app.sees("1/1");
	expect(await rows(app)).toEqual(grouped);
	expect(await chosen(app)).toBe("2 1");
	await app.keys("escape", "mod+s");
	await app.saved("registry/gauges.csv", GAUGES.replace("G-1,Alder", "G-1,brook"));
}));
