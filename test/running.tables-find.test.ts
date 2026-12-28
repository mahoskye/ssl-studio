// The everyday task `registry` (docs/qa/README.md), in the running app: a table sorted, filtered, grouped and searched,
// and what is written into it while it shows its rows in another way than the file has them.
import { expect, test } from "bun:test";
import { cell, inApp, type RunningApp, SHIFT } from "./runningApp";

// A gauge that stands twice, a row without its gauge, a level with a thousands comma, one missing, and a blank line.
const [HEAD, G10, G2, G1, G3, TWICE, NONE] = ["Gauge,River,Level,Seen by", "G-10,Alder,120,Reed", "G-2,Brook,95,Reed", 'G-1,Alder,"1,200",', 'G-3,"Mill, upper",,reed; Hall', "G-2,brook,7,Hall", ",Alder,30,Hall"] as [string, string, string, string, string, string, string];
const file = (...lines: string[]) => `${lines.join("\n")}\n`;
const GAUGES = file(HEAD, G10, G2, "", G1, G3, TWICE, NONE);
const FILES = { "registry/gauges.csv": GAUGES };

/** The numbers of the rows that are shown, from top to bottom. */
const shown = (app: RunningApp) => app.measure<string>(`[...document.querySelectorAll(".table-view .table-row-num")].map((number) => number.innerText).join(" ")`);
/** The row and the column of the chosen cell, as they are counted on the screen. */
const chosen = (app: RunningApp) => app.measure<string>(`(() => { const cell = document.querySelector(".table-view tbody td.cell-selected"); return cell ? Number(cell.parentElement.dataset.row) + 1 + " " + (Number(cell.dataset.col) + 1) : "none"; })()`);
const begin = async (app: RunningApp) => {
	await app.open("gauges.csv");
	await app.until("the rows are there", async () => (await shown(app)) === "1 2 3 4 5 6");
};
const saves = async (app: RunningApp, text: string) => {
	await app.keys("mod+s");
	await app.saved("registry/gauges.csv", text);
};

test("what is typed and pasted into a sorted and filtered table goes into the rows that are seen there", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.click("Level");
	await app.click("Level");
	expect(await shown(app)).toBe("3 1 2 6 5 4");
	await app.click("Filter River");
	await app.type("a");
	await app.keys("escape");
	expect(await shown(app)).toBe("3 1 6");
	await app.click(cell(3, 2));
	await app.keys("down");
	await app.type("Brook");
	await app.keys("tab");
	// The row no longer fits the filter, and stays while one is in it.
	expect(await shown(app)).toBe("3 1 6");
	expect(await chosen(app)).toBe("1 3");
	await app.keys("up", "right");
	expect(await shown(app)).toBe("3 6");
	await app.paste("Hall\nReed");
	await app.sees("Filters are active. Pasting 2 rows will update 2 visible rows.");
	expect(app.disk("registry/gauges.csv")).toBe(GAUGES);
	await app.click("Paste here");
	await app.sees("2 × 1 cells", ".table-footer");
	const pasted = file(HEAD, "G-10,Brook,120,Reed", G2, "", `${G1}Hall`, G3, TWICE, ",Alder,30,Reed");
	await saves(app, pasted);
	await app.click("Clear the filter River: “a”");
	await app.click("Clear");
	expect(await shown(app)).toBe("1 2 3 4 5 6");
	await saves(app, pasted);
}));

test("rows are sorted by two columns, numbers by their value, and the order is written to the file only when it is asked for", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.click("River");
	await app.click("Level", SHIFT);
	expect(await shown(app)).toBe("6 1 3 5 2 4");
	expect(await app.look(".table-reorder-bar")).toContain("Sorted (2)");
	await app.click("Apply sort to file");
	const sorted = file(HEAD, NONE, G10, "", G1, TWICE, G2, G3);
	await saves(app, sorted);
	await app.seesNo("Sorted");
	expect(await shown(app)).toBe("1 2 3 4 5 6");
	await app.keys("mod+z");
	await saves(app, GAUGES);
	// The empty one is last both ways, and a third click takes the sort away again.
	await app.click("Gauge");
	expect(await shown(app)).toBe("3 2 5 4 1 6");
	await app.click("Gauge");
	expect(await shown(app)).toBe("1 4 2 5 3 6");
	await app.click("Gauge");
	expect(await shown(app)).toBe("1 2 3 4 5 6");
	await saves(app, GAUGES);
}));

test("a column's values are ticked off and on, each with how many rows the other filters leave it", inApp({ files: FILES }, async (app) => {
	const values = () => app.measure<string>(`[...document.querySelectorAll(".table-filter-item")].map((item) => (item.querySelector("input").checked ? "+" : "-") + item.querySelector(".table-filter-check").innerText.trim() + " " + item.querySelector(".table-filter-count").innerText).join("; ")`);
	const value = (n: number) => `.table-filter-item:nth-child(${n})`;
	await begin(app);
	await app.click("Filter Level");
	expect(await values()).toBe("+7 1; +30 1; +95 1; +120 1; +1,200 1; +(empty) 1");
	await app.click(`${value(1)} input`);
	await app.click(`${value(6)} input`);
	expect(await shown(app)).toBe("1 2 3 6");
	await app.keys("escape");
	expect(await app.keyboard()).toBe('button "Filter Level"');
	await app.click("Filter River");
	// One river, written in two ways.
	expect(await values()).toBe("+Alder 3; +Brook 1; +Mill, upper 0");
	await app.hover(value(2));
	await app.click(`${value(2)} .table-filter-only`);
	expect(await shown(app)).toBe("2");
	expect(await app.look(".table-bar")).toContain("1 of 6 rows");
	await app.keys("escape");
	await app.click("Clear the filter Level: 4 selected");
	expect(await shown(app)).toBe("2 5");
	await app.click("River: Brook");
	await app.click("Select all");
	expect(await shown(app)).toBe("1 2 3 4 5 6");
}));

test("a word is found cell by cell, replaced in one and then in all the marked cells, and each is one step to undo", inApp({ files: FILES }, async (app) => {
	const count = () => app.look(".table-find-count");
	await begin(app);
	await app.keys("mod+f");
	await app.type("reed");
	expect([await count(), await chosen(app)]).toEqual(["== status\n1/3", "1 4"]);
	await app.keys("enter", "enter");
	expect([await count(), await chosen(app)]).toEqual(["== status\n3/3", "4 4"]);
	await app.keys("enter", "shift+enter", "shift+enter");
	expect([await count(), await chosen(app)]).toEqual(["== status\n2/3", "2 4"]);
	await app.keys("mod+h");
	await app.type("Reed, M.");
	await app.keys("enter");
	const one = GAUGES.replace(G2, 'G-2,Brook,95,"Reed, M."');
	// It has the word still, so the next one is gone to.
	expect(await chosen(app)).toBe("4 4");
	await saves(app, one);
	await app.click("Match case");
	expect([await count(), await chosen(app)]).toEqual(["== status\n1/1", "4 4"]);
	await app.click("Match case");
	await app.keys("escape");
	expect(await app.keyboard()).toMatch(/^td "/);
	// Only in the marked cells.
	await app.click(cell(1, 4));
	await app.keys("shift+down", "mod+f");
	await app.click("In selection");
	expect(await count()).toBe("== status\n1/2");
	await app.click("Replace with");
	await app.keys("mod+a");
	await app.type("Dale");
	await app.keys("mod+enter");
	await app.sees("2 replaced");
	const marked = one.replace("120,Reed", "120,Dale").replace("Reed, M.", "Dale, M.");
	await saves(app, marked);
	await app.keys("escape", "mod+z");
	await saves(app, one);
	await app.keys("mod+z");
	await saves(app, GAUGES);
}));

test("a row that stands twice and one without its key are gone to with F8, and once mended they are no issues", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.sees('button "3 issues"');
	await app.keys("f8");
	expect(await chosen(app)).toBe("2 1");
	await app.keys("f8", "f8");
	expect(await chosen(app)).toBe("6 1");
	await app.keys("shift+f8");
	expect(await chosen(app)).toBe("5 1");
	// After the last comes the first, and the other way round.
	await app.keys("f8", "f8");
	expect(await chosen(app)).toBe("2 1");
	await app.keys("shift+f8");
	expect(await chosen(app)).toBe("6 1");
	await app.click("3 issues");
	expect(await shown(app)).toBe("2 5 6");
	await app.click(cell(5, 1));
	await app.type("G-4");
	await app.keys("enter");
	// One mend is the end of two issues.
	await app.sees('button "1 issue"');
	expect(await chosen(app)).toBe("6 1");
	await app.type("G-5");
	await app.keys("enter");
	await app.seesNo(/\d issues?"/);
	expect(await shown(app)).toBe("1 2 3 4 5 6");
	await saves(app, file(HEAD, G10, G2, "", G1, G3, "G-4,brook,7,Hall", "G-5,Alder,30,Hall"));
}));
