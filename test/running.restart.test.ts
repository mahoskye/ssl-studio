// The app opened again, as on the next morning: where the keyboard is, and what a save writes, in the running app.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";

test("with two sides open the keyboard comes back to the one in use, and a save writes what was typed there", inApp({
	files: { "a.txt": "Old wells\n", "Dry.ssl": "/* Dry;\n", "Wet.ssl": "/* Wet;\n" },
}, async (app) => {
	await app.open("a.txt");
	await app.open("Wet.ssl");
	await app.open("a.txt");
	await app.keys("mod+\\");
	await app.open("Dry.ssl");
	await app.sees("1 | /* Dry;");
	await app.again();
	await app.sees("1 | /* Dry;");
	await app.until("the code has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("/* Seen; ");
	await app.keys("mod+s");
	await app.saved("Dry.ssl", "/* Seen; /* Dry;\n");
	expect(app.disk("a.txt")).toBe("Old wells\n");
	expect(await app.look()).not.toContain("unsaved changes");
	// The other way round: the first side in use.
	await app.click({ x: 500, y: 300 });
	await app.keys("mod+home");
	await app.type("Newer. ");
	await app.keys("mod+s");
	await app.saved("a.txt", "Newer. Old wells\n");
	await app.again();
	await app.sees("Newer. Old wells");
	await app.until("the code has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("Newest. ");
	await app.keys("mod+s");
	await app.saved("a.txt", (text) => /Newest\. /.test(text));
	expect(app.disk("Dry.ssl")).toBe("/* Seen; /* Dry;\n");
}));

const WELLS = ["Well,Depth,Dug,Note", ...Array.from({ length: 90 }, (_, n) => `W-${n + 1},${n % 7 ? 12 + n : ""},19${10 + n},${n % 5 ? "" : "at the mill"}`)].join("\r\n") + "\r\n";
const ROUND = `# The round\n\n${Array.from({ length: 70 }, (_, n) => `Gauge ${n + 1} is read at noon.${n % 4 ? "" : " Whoever has the round that day writes the figure down and goes on along the river to the next one, whatever the weather is."}\n`).join("\n")}`;

test("the same table and the same document in both halves come back in each where that half was left, morning after morning", inApp({ files: { "registry/wells.csv": WELLS, "docs/round.md": ROUND } }, async (app: RunningApp) => {
	const box = (half: number, of: string) => app.measure<{ x: number; y: number }>(`(() => { const all = document.querySelectorAll(${JSON.stringify(of)})[${half}].getBoundingClientRect(); return { x: all.left + all.width / 2, y: all.top + 200 }; })()`);
	/** Of each half: the row and the column of the chosen cell, and what it says. */
	const cells = () => app.measure<string[]>("[...document.querySelectorAll('.table-view')].map((table) => { const cell = table.querySelector('td.cell-selected'); const all = table.getBoundingClientRect(), at = cell?.getBoundingClientRect(); return cell ? [cell.closest('tr').dataset.row, cell.dataset.col, cell.textContent.trim(), at.top >= all.top && at.bottom <= all.bottom ? 'in sight' : 'out of sight'].join(' ') : 'none'; })");
	/** Of each half: the number of the first gauge that is in sight. */
	const gauges = () => app.measure<number[]>("[...document.querySelectorAll('.cm-md-host')].map((page) => { const edge = page.getBoundingClientRect().top; const first = [...page.querySelectorAll('.cm-line')].find((line) => /^Gauge/.test(line.textContent) && line.getBoundingClientRect().bottom > edge + 6); return Number(/^Gauge (\\d+)/.exec(first?.textContent ?? '')?.[1] ?? 0); })");
	const comesBack = async <T,>(now: () => Promise<T[]>, left: T[], same = (one: T, other: T) => one === other) => {
		let at: T[] = [];
		await app.until(() => `each half is where it was, at ${left.join(" and ")}. It is at ${at.join(" and ")}`, async () => (at = await now()).length === left.length && at.every((each, half) => same(each, left[half]!)), 8000);
	};
	await app.open("wells.csv");
	await app.sees("W-3");
	await app.keys("mod+\\");
	await app.until("the table is in both halves", async () => (await cells()).length === 2);
	await app.click(await box(1, ".table-view"));
	await app.keys("right", "down", "down");
	await app.click(await box(0, ".table-view"));
	await app.keys(...Array.from({ length: 31 }, () => "down"), "right", "right");
	const chosen = await cells();
	expect(chosen[0]).not.toBe(chosen[1]!);
	expect(chosen.every((cell) => /^\d+ \d .*in sight$/.test(cell))).toBe(true);
	for (const _ of ["one morning", "the next"]) {
		await app.again();
		await comesBack(cells, chosen);
	}
	// The left half goes on from its own cell.
	await app.keys("down");
	await app.until("one cell further down", async () => Number((await cells())[0]!.split(" ")[0]) === Number(chosen[0]!.split(" ")[0]) + 1);
	expect((await cells())[1]).toBe(chosen[1]!);
	for (const half of [1, 0]) {
		await app.click(await box(half, ".table-view"));
		await app.open("round.md");
	}
	await app.until("the document is in both halves", async () => (await gauges()).length === 2);
	await app.wheel(600, await box(0, ".cm-md-host"));
	await app.wheel(1500, await box(1, ".cm-md-host"));
	const tops = await gauges();
	expect(Math.min(tops[0]! - 1, tops[1]! - tops[0]!)).toBeGreaterThan(3);
	await app.again();
	// The line at the top is whole again.
	await comesBack(gauges, tops, (now, left) => now === left || now === left - 1);
	expect([app.disk("registry/wells.csv"), app.disk("docs/round.md")]).toEqual([WELLS, ROUND]);
}));
