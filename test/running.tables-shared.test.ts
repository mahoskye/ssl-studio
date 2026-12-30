// The everyday task `registry` (docs/qa/README.md), in the running app: a table that somebody else writes at the same time.
// Whatever is chosen, marked, cut or asked for in it is still about the row it was about.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { cell, inApp, NEW_LINE, RIGHT, type RunningApp, SHIFT } from "./runningApp";

const HEAD = "Well,Name,Depth";
const ROWS = ["W-01,Mill,1", "W-02,Quarry,2", "W-03,Ferry,3", "W-04,Weir,4", "W-05,Lock,5"];
const TIDE = "W-00,Tide,0";
const lines = (...of: string[]) => of.map((line) => `${line}\n`).join("");
const FILE = "registry/wells.csv";
const files = { [FILE]: lines(HEAD, ...ROWS) };

/** The row and the column that have the keyboard, as they are counted on the screen. */
const at = (app: RunningApp) => app.measure<string>(`(() => { const cell = document.activeElement?.closest(".table-view td[data-col]"); return cell ? Number(cell.parentElement.dataset.row) + 1 + " " + (Number(cell.dataset.col) + 1) : "none"; })()`);
const isAt = (app: RunningApp, where: string) => {
	let now = "";
	return app.until(() => `the keyboard is in ${where}. It is in ${now}`, async () => (now = await at(app)) === where);
};
/** The wells whose rows fit, from top to bottom. */
const wells = (app: RunningApp, fits = "tr[data-row]") => app.measure<string>(`[...document.querySelectorAll(".table-view tbody tr[data-row]")].filter((row) => row.matches(${JSON.stringify(fits)})).map((row) => row.querySelector('[data-col="0"]').innerText.trim()).join()`);
const isListed = (app: RunningApp, wanted: string, fits?: string) => {
	let now = "";
	return app.until(() => `${fits ?? "all"} are ${wanted}. They are ${now}`, async () => (now = await wells(app, fits)) === wanted);
};
/** Somebody else writes the file, and the table has it. */
const writes = async (app: RunningApp, rows: string[], wanted = rows.map((row) => row.split(",")[0]).join()) => {
	writeFileSync(app.path(FILE), lines(HEAD, ...rows));
	await isListed(app, wanted);
};
const saves = async (app: RunningApp, ...rows: string[]) => {
	await app.keys("mod+s");
	await app.saved(FILE, lines(HEAD, ...rows));
};
const inMenu = async (app: RunningApp, words: string) => app.click(await app.in("[role=menu]", words));

test("the menu of a cell, and a list over the table, are for the row they were opened on, wherever it is by then, and for none once it is gone", inApp({ files }, async (app) => {
	await app.open("wells.csv");
	await app.click(cell(2, 2), RIGHT);
	await writes(app, [TIDE, ...ROWS]);
	await inMenu(app, "Delete row");
	await saves(app, TIDE, ROWS[0]!, ...ROWS.slice(2));

	await app.click(cell(3, 2), RIGHT);
	await app.sees("Fill from cell above", "[role=menu]");
	await writes(app, [ROWS[0]!, ...ROWS.slice(2)]);
	await inMenu(app, "Fill from cell above");
	await saves(app, ROWS[0]!, "W-03,Mill,3", ...ROWS.slice(3));

	// Closed without a choice, it gives the keyboard back to that row too, and so does the list of all commands.
	await app.click(cell(3, 2), RIGHT);
	await writes(app, [TIDE, ...ROWS]);
	await app.keys("escape");
	await isAt(app, "5 2");
	await app.keys("mod+shift+p");
	await app.until("the list is open", async () => (await app.keyboard()).startsWith("combobox"));
	await writes(app, ROWS);
	await app.keys("escape");
	await isAt(app, "4 2");
	await app.type("Weir, new");
	await app.keys("enter");
	const now = [...ROWS.slice(0, 3), 'W-04,"Weir, new",4', ROWS[4]!];
	await saves(app, ...now);

	// What the table's own menu does with a row is done with that row.
	await app.click(cell(2, 2));
	await app.click("[aria-label='Table actions']");
	await app.sees("Selected row", "[role=menu]");
	await writes(app, [TIDE, ...now]);
	await inMenu(app, "Selected row");
	await app.click("Delete row");
	await saves(app, TIDE, now[0]!, ...now.slice(2));

	await app.click(cell(3, 2), RIGHT);
	await writes(app, [TIDE, now[0]!, ...now.slice(3)]);
	await inMenu(app, "Delete row");
	const isTold = async () => (await app.front()).notices.some((notice) => notice.includes("changed on the disk while the menu was open"));
	await app.until("it is told", isTold);
	await isListed(app, "W-00,W-01,W-04,W-05");
	expect(app.disk(FILE)).toBe(lines(HEAD, TIDE, now[0]!, ...now.slice(3)));

	// Marked cells between which a row came are marked no more.
	await app.keys("f4");
	await app.until("the notice is gone", async () => !(await isTold()));
	await app.click(cell(2, 2));
	await app.keys("shift+down");
	await app.click(cell(2, 2), RIGHT);
	await writes(app, [TIDE, now[0]!, ...now.slice(2)]);
	await inMenu(app, "Clear");
	await app.until("it is told again", isTold);
	await app.keys("mod+s");
	await isListed(app, "W-00,W-01,W-03,W-04,W-05");
	expect(app.disk(FILE)).toBe(lines(HEAD, TIDE, now[0]!, ...now.slice(2)));
}));

test("undo and redo of what somebody else wrote leave one in the row one was in", inApp({ files }, async (app) => {
	await app.open("wells.csv");
	await app.click(cell(2, 2));
	await app.type("Pit");
	await app.keys("enter", "up");
	const pit = ROWS.with(1, "W-02,Pit,2");
	await saves(app, ...pit);
	await writes(app, [TIDE, ...pit]);
	await isAt(app, "3 2");
	await app.keys("mod+z");
	await isListed(app, "W-01,W-02,W-03,W-04,W-05");
	await isAt(app, "2 2");
	await app.keys("mod+y");
	await isListed(app, "W-00,W-01,W-02,W-03,W-04,W-05");
	await isAt(app, "3 2");
	await app.keys("mod+z");
	await isAt(app, "2 2");
	await app.type("Pond");
	await app.keys("enter");
	await saves(app, ...ROWS.with(1, "W-02,Pond,2"));
	// A step of one's own goes back to where it was made.
	await app.click(cell(4, 2), RIGHT);
	await inMenu(app, "Delete row");
	await app.keys("mod+z");
	await isListed(app, "W-01,W-02,W-03,W-04,W-05");
	await isAt(app, "4 2");
}));

test("ticked rows are pasted into a table without the names of the columns, and cut ones are moved, also when the file was written meanwhile", inApp({ files: { ...files, "registry/new.csv": "" } }, async (app) => {
	await app.open("wells.csv");
	await app.click(cell(2, 1));
	await app.keys("shift+space", "mod+c");
	// For a sheet the names stand over them.
	await app.until("it is copied", async () => (await app.clipboard()).replaceAll("\r", "") === "Well\tName\tDepth\nW-02\tQuarry\t2");
	await app.keys("down", "down", "mod+v");
	await saves(app, ...ROWS.with(3, ROWS[1]!));
	// An empty file has none yet, and takes them.
	await app.open("new.csv");
	await app.sees("Nothing is in this file yet.");
	await app.keys("mod+v", "mod+s");
	await app.saved("registry/new.csv", lines(HEAD, ROWS[1]!).replaceAll("\n", NEW_LINE));

	await app.open("wells.csv");
	await writes(app, ROWS);
	await app.click(cell(2, 1));
	await isListed(app, "W-02", "tr.row-selected");
	await app.keys("mod+x");
	await app.until("they are marked", () => app.measure<boolean>(`document.querySelectorAll('.table-view [data-row="1"] [data-cut]').length === 3`));
	await writes(app, [TIDE, ...ROWS]);
	expect(await app.measure<string>(`[...new Set([...document.querySelectorAll(".table-view [data-cut]")].map((cell) => cell.parentElement.dataset.row))].join()`)).toBe("2");
	await app.keys("down", "down", "mod+v");
	await saves(app, TIDE, ROWS[0]!, ",,", ROWS[2]!, ROWS[1]!, ROWS[4]!);
}));

test("ticks, the last box that was ticked, two marked cells and a row that the filter would hide go along with their rows", inApp({ files }, async (app) => {
	await app.open("wells.csv");
	const TICKED = "tr.row-selected";
	await app.click("[aria-label='Select row 3']");
	await writes(app, [TIDE, ...ROWS]);
	await isListed(app, "W-03", TICKED);
	// With Shift it goes from the last one to this one.
	await app.click("[aria-label='Select row 6']", SHIFT);
	await isListed(app, "W-03,W-04,W-05", TICKED);
	await writes(app, [TIDE, ...ROWS.slice(0, 3), ROWS[4]!]);
	await isListed(app, "W-03,W-05", TICKED);
	await app.click("[aria-label='Select row 4']");
	await app.click("[aria-label='Select row 5']");

	await app.click(cell(3, 2));
	await app.keys("shift+down");
	const MARKED = "tr:has(td.cell-in-range)";
	await isListed(app, "W-02,W-03", MARKED);
	await writes(app, ROWS);
	await isListed(app, "W-02,W-03", MARKED);
	await app.keys("delete");
	await saves(app, ROWS[0]!, "W-02,,2", "W-03,,3", ...ROWS.slice(3));

	// Named otherwise it fits the filter no more, and stays in sight as long as one is at it.
	await writes(app, ROWS);
	await app.click("Filter Name");
	await app.type("r");
	await app.keys("escape");
	await isListed(app, "W-02,W-03,W-04");
	await app.click(cell(3, 2));
	await app.type("Pit");
	await app.keys("tab", "mod+s");
	const pit = ROWS.with(2, "W-03,Pit,3");
	await app.saved(FILE, lines(HEAD, ...pit));
	await isListed(app, "W-02,W-03,W-04");
	// The keyboard is elsewhere, so that nothing else keeps the row in sight.
	await app.keys("mod+shift+e");
	await app.until("the keyboard is in the list of files", async () => (await app.keyboard()).startsWith("treeitem"));
	await writes(app, [TIDE, ...pit], "W-02,W-03,W-04");
	await app.sees("3 of 6 rows");
	await isListed(app, "W-02,W-03,W-04");
}));

const RAIN = Array.from({ length: 2000 }, (_, i) => `R-${i + 1},Gauge,${i % 7}`);

test("whoever looks elsewhere in a long table stays there, and in a sorted one the row that is shown next is chosen for one that is gone", inApp({ files: { ...files, "registry/rain.csv": lines(HEAD, ...RAIN) } }, async (app) => {
	await app.open("rain.csv");
	await app.click(cell(3, 2));
	await app.wheel(20000, ".table-scroll");
	/** The row that is in the middle of what is in sight, by the number in its name. */
	const inSight = () => app.measure<number>(`(() => { const box = document.querySelector(".table-scroll").getBoundingClientRect(); return Number(document.elementFromPoint(box.left + 100, box.top + box.height / 2).closest("tr")?.querySelector('[data-col="0"]')?.innerText.slice(2)); })()`);
	let [was, rows] = [0, [...RAIN]];
	// A little further down, where the row of the cell is drawn still, and far down, where it is not and where how high the
	// rows above are is only guessed.
	for (const [by, least] of [[400, 15], [20000, 300]] as const) {
		await app.measure(`document.querySelector(".table-scroll").scrollTop = ${by}`);
		await app.until("it is scrolled, and stands still", async () => was === (was = await inSight()) && was > least);
		rows = [`R-0${by},Snow,0`, ...rows];
		writeFileSync(app.path("registry/rain.csv"), lines(HEAD, ...rows));
		await app.sees(`${rows.length} rows`);
		await app.until("it stands still again", async () => was === (await inSight()));
		expect(await inSight()).toBe(was);
	}
	await app.type("Melt");
	await app.keys("enter", "mod+s");
	await app.saved("registry/rain.csv", lines(HEAD, ...rows.with(4, "R-3,Melt,2")));

	await app.open("wells.csv");
	const turned = ["W-01,Mill,3", "W-02,Quarry,1", "W-03,Ferry,5", "W-04,Weir,2", "W-05,Lock,4"];
	await writes(app, turned);
	await app.click("Depth");
	await isListed(app, "W-02,W-04,W-01,W-05,W-03");
	await app.click(cell(4, 2));
	await writes(app, turned.toSpliced(3, 1), "W-02,W-01,W-05,W-03");
	await isAt(app, "1 2");
}));

test("a long table that comes to the front again shows the rows it showed, also when somebody else added some above them meanwhile", inApp({ files: { ...files, "registry/rain.csv": lines(HEAD, ...RAIN) } }, async (app) => {
	/** The first row that is whole in sight, and how far below the names of the columns it begins. */
	const inSight = () => app.measure<string>(`(() => { const top = document.querySelector(".table-scroll thead th").getBoundingClientRect().bottom; const row = [...document.querySelectorAll(".table-scroll tbody tr[data-row]")].find((row) => row.getBoundingClientRect().top >= top - 1); return row ? row.querySelector('[data-col="0"]').innerText.trim() + " at " + Math.round(row.getBoundingClientRect().top - top) : ""; })()`);
	await app.open("rain.csv");
	await app.click(cell(3, 2));
	await app.wheel(20000, ".table-scroll");
	let [was, rows] = ["", [...RAIN]];
	for (const [by, more] of [[400, 1], [20000, 30], [20000, 0]] as const) {
		await app.measure(`document.querySelector(".table-scroll").scrollTop = ${by}`);
		await app.until("it is scrolled, and stands still", async () => was === (was = await inSight()) && !/^(R-1 .*)?$/.test(was));
		await app.open("wells.csv");
		await app.sees("5 rows");
		rows = [...Array.from({ length: more }, (_, i) => `R-0${by}${i},Snow,0`), ...rows];
		writeFileSync(app.path("registry/rain.csv"), lines(HEAD, ...rows));
		await app.open("rain.csv");
		await app.sees(`${rows.length} rows`);
		let now = "";
		await app.until("it stands still again", async () => now === (now = await inSight()) && now !== "");
		expect(now).toBe(was);
	}
}));
