// The everyday task `registry` (docs/qa/README.md), in the running app: several cells marked, copied, pasted, filled and
// emptied, and what the foot of the table says of them.
import { expect, test } from "bun:test";
import { cell, inApp, type RunningApp, SHIFT } from "./runningApp";

// The third row is short of one cell, the fourth has the first one only.
const LEVELS = 'Gauge,Read on,Level,Flow\nG-1,2026-05-01,12,"3,5"\nG-2,2026-05-08,"1,234",\nG-3,2026-05-15,dry\nG-4\nG-5,2026-05-29,8,7\n';
const FILES = { "registry/levels.csv": LEVELS };

const foot = async (app: RunningApp) => (await app.look(".table-footer")).split("\n").slice(3).join(", ");
/** What is on the clipboard, with the line ends that Windows makes of all of them put back. */
const copied = async (app: RunningApp) => (await app.clipboard()).replace(/\r\n/g, "\n");
const begin = async (app: RunningApp) => {
	await app.open("levels.csv");
	await app.sees("G-5");
};
const saves = async (app: RunningApp, text: string) => {
	await app.keys("mod+s");
	await app.saved("registry/levels.csv", text);
};

test("a block from Excel is pasted over rows shorter than the head and past the last one, and every value is in the file", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.click(cell(3, 3));
	await app.paste('"dry,\nsince ""May"""\t0\r\n5\t6\r\n8.5\t\r\n10\t11\r\n');
	await app.sees("4 × 2 cells", ".table-footer");
	await saves(app, 'Gauge,Read on,Level,Flow\nG-1,2026-05-01,12,"3,5"\nG-2,2026-05-08,"1,234",\nG-3,2026-05-15,"dry,\nsince ""May""",0\nG-4,,5,6\nG-5,2026-05-29,8.5,\n,,10,11\n');
	expect((await app.front()).notices).toEqual([]);
	await app.keys("mod+z");
	await saves(app, LEVELS);
	// A paste adds rows and no columns: what finds none is left out, and that is said.
	await app.click(cell(1, 3));
	await app.paste("13\t4\t99\n14\t5\t99");
	await app.until("the notice is there", async () => (await app.front()).notices.length > 0);
	expect((await app.front()).notices).toEqual([expect.stringMatching(/^Pasted 2 × 2 cells \((Ctrl|Cmd)\+Z to undo\)\. The last column copied was left out: /)]);
	await saves(app, LEVELS.replace('12,"3,5"', "13,4").replace('"1,234",', "14,5"));
}));

test("marked cells are copied as Excel takes them, and one value or a block fills all the cells that are marked", inApp({ files: { "registry/levels.csv": LEVELS.replace("dry", '"dry\nsince ""May"""') } }, async (app) => {
	const text = LEVELS.replace("dry", '"dry\nsince ""May"""');
	await begin(app);
	// Marked from the last cell back to the first.
	await app.click(cell(4, 4));
	await app.click(cell(2, 3), SHIFT);
	await app.keys("mod+c");
	await app.until("the cells are copied", async () => (await copied(app)) === '1,234\t\n"dry\nsince ""May"""\t\n\t');
	await app.click(cell(1, 1));
	await app.keys("shift+down", "mod+c");
	await app.until("two cells are copied", async () => (await copied(app)) === "G-1\nG-2");
	await app.click(cell(2, 2));
	await app.keys("shift+down", "shift+down", "shift+down", "shift+right", "mod+v");
	await app.sees("4 × 2 cells", ".table-footer");
	await saves(app, 'Gauge,Read on,Level,Flow\nG-1,2026-05-01,12,"3,5"\nG-2,G-1,G-1,\nG-3,G-2,G-2\nG-4,G-1,G-1\nG-5,G-2,G-2,7\n');
	await app.keys("mod+z");
	await app.click(cell(1, 4));
	await app.keys("mod+c", "down", "shift+down", "shift+down", "mod+v");
	await saves(app, text.replace('"1,234",', '"1,234","3,5"').replace('"""\n', '""","3,5"\n').replace("G-4", 'G-4,,,"3,5"'));
}));

test("the foot of the table counts the marked cells and adds up the numbers among them, one with a thousands comma too", inApp({ files: FILES }, async (app) => {
	const said = (n: number) => app.measure<string>(`(${n}).toLocaleString()`);
	await begin(app);
	await app.click(cell(1, 3));
	// One cell: its whole column, 12, 1,234, a word, nothing and 8.
	expect(await foot(app)).toBe(`Level, Non-empty 4, Distinct 4, Sum ${await said(1254)}`);
	await app.drag(cell(1, 3), cell(4, 3));
	expect(await foot(app)).toBe(`4 × 1 cells, Count 4, Non-empty 3, Distinct 3, Sum ${await said(1246)}, Avg ${await said(623)}`);
	await app.click(cell(3, 1));
	await app.click(cell(4, 2), SHIFT);
	expect(await foot(app)).toBe("2 × 2 cells, Count 4, Non-empty 3, Distinct 3");
}));

test("marked cells are filled down and to the right and emptied by the keyboard, each in one step to undo", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.click(cell(2, 3));
	await app.keys("shift+down", "shift+down", "mod+d");
	const down = LEVELS.replace("dry", '"1,234"').replace("G-4", 'G-4,,"1,234"');
	await saves(app, down);
	await app.click(cell(1, 3));
	await app.keys("shift+right", "shift+down", "mod+r");
	const right = down.replace('12,"3,5"', "12,12").replace('"1,234",\n', '"1,234","1,234"\n');
	await saves(app, right);
	// With one cell marked the one above it is taken.
	await app.click(cell(5, 4));
	await app.keys("up", "up", "mod+d");
	const one = right.replace('2026-05-15,"1,234"', '2026-05-15,"1,234","1,234"');
	await saves(app, one);
	await app.click(cell(1, 1));
	await app.click(cell(2, 3), SHIFT);
	await app.keys("delete");
	await saves(app, one.replace("G-1,2026-05-01,12,12", ",,,12").replace('G-2,2026-05-08,"1,234"', ",,"));
	expect((await app.front()).notices).toEqual([]);
	for (const before of [one, right, down, LEVELS]) {
		await app.keys("mod+z");
		await saves(app, before);
	}
}));

test("the corner of a cell is dragged on as a series: names and dates count on, and a word is repeated", inApp({ files: FILES }, async (app) => {
	const corner = async (to: string) => {
		const [x, y] = await app.measure<[number, number]>(`(() => { const r = document.querySelector(${JSON.stringify(to)}).getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()`);
		await app.drag(".table-fill-handle", { x, y });
	};
	await begin(app);
	await app.click(cell(1, 1));
	await app.click(cell(1, 2), SHIFT);
	await corner(cell(4, 2));
	await app.sees("4 × 2 cells", ".table-footer");
	const counted = LEVELS.replace("2026-05-08", "2026-05-02").replace("2026-05-15", "2026-05-03").replace("G-4", "G-4,2026-05-04");
	await saves(app, counted);
	await app.keys("mod+z");
	// Two that are marked say how far it is from one to the next.
	await app.click(cell(2, 2));
	await app.click(cell(3, 2), SHIFT);
	await corner(cell(4, 2));
	await saves(app, LEVELS.replace("G-4", "G-4,2026-05-22"));
	await app.keys("mod+z");
	// Upwards it counts back.
	await app.click(cell(5, 2));
	await corner(cell(4, 2));
	await saves(app, LEVELS.replace("G-4", "G-4,2026-05-28"));
	await app.click(cell(3, 3));
	await corner(cell(4, 3));
	await saves(app, LEVELS.replace("G-4", "G-4,2026-05-28,dry"));
}));
