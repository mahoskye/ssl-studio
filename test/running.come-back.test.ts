// What is come back to, in the running app: a table with its chosen cells, the terminal after its last one was killed, a
// list after its filter was taken away. The keyboard is there, and the next key does what it did before.
import { expect, test } from "bun:test";
import { inApp, RIGHT, SHIFT, type RunningApp } from "./runningApp";

const GAUGES = "Gauge,Level\nG-01,3.2\nG-02,\nG-03,1.1\nG-04,7\n";
/** A cell to press, by the place of its row in the file and of its column, from 0. */
const at = (row: number, column: number) => `[data-row="${row}"] > [data-col="${column}"]`;
const has = (app: RunningApp, what: string) => app.until(() => `the keyboard is on ${what}`, async () => (await app.keyboard()) === what);
const marked = (app: RunningApp, words: string) => app.until(`marked is ${words}`, async () => (await app.measure<string>(`[...document.querySelectorAll("td.cell-in-range")].map((td) => td.innerText.trim()).join("|")`)) === words);

test("a table that is come back to has the cells that were marked, and a press of the right button within them keeps them", inApp({ files: { "gauges.csv": GAUGES, "src/Level.ssl": ":RETURN 1;\n" } }, async (app) => {
	await app.open("gauges.csv");
	await has(app, 'td "G-01"');
	// Two rows of the second column, and there and back by name and by the last editor's key.
	await app.click(at(2, 1));
	await app.click(at(3, 1), SHIFT);
	await marked(app, "1.1|7");
	for (const back of [() => app.open("gauges.csv"), () => app.keys("ctrl+tab")]) {
		await app.open("src/Level.ssl");
		await app.sees("1 | :RETURN 1;");
		await back();
		await marked(app, "1.1|7");
		await has(app, 'td "7"');
	}
	// The right button on the cell the marking began at, with the keyboard here and with it in the script.
	await app.click(at(2, 1), RIGHT);
	await app.sees("Copy 2 × 1 cells");
	await app.keys("escape");
	await marked(app, "1.1|7");
	await app.keys("delete", "mod+s");
	await app.saved("gauges.csv", "Gauge,Level\nG-01,3.2\nG-02,\nG-03,\nG-04,\n");
	// One of its own that is chosen comes back too, and a cell beside what is marked ends the marking.
	await app.keys("mod+z");
	await app.click(at(0, 0), RIGHT);
	await app.sees("Copy row");
	await app.keys("escape");
	await marked(app, "");
	await app.open("src/Level.ssl");
	await app.open("gauges.csv");
	await has(app, 'td "G-01"');
	expect(app.disk("gauges.csv")).toBe("Gauge,Level\nG-01,3.2\nG-02,\nG-03,\nG-04,\n");
}));

const SCRIPTS = Object.fromEntries(["Deep", "Dry", "New", "Old", "Shut", "Wide"].map((name) => [`src/${name}.ssl`, `:RETURN SQLExecute("SELECT NAME FROM WELLS WHERE KIND = '${name}'");\n`]));

test("the panel goes with its last terminal and comes back with a new one, and a filter that is taken away leaves the keyboard in its box", inApp({
	files: { ...SCRIPTS, "schema/WELLS.md": "# WELLS\n\n| Column | Type |\n| ------ | ---- |\n| NAME | text |\n| KIND | text |\n" },
}, async (app) => {
	await app.open("src/Deep.ssl");
	const terminals = () => app.measure<number>(`document.querySelectorAll('[data-panel="terminal"] .xterm').length`);
	await app.keys("ctrl+`");
	await app.until("a terminal is there", async () => (await terminals()) === 1);
	await app.click("Kill active terminal");
	await app.until("the panel is gone", async () => (await app.measure<number>(`document.querySelectorAll("section.bottom").length`)) === 0);
	await app.type("/* seen;");
	await app.keys("mod+s");
	await app.saved("src/Deep.ssl", `/* seen;${SCRIPTS["src/Deep.ssl"]}`);
	await app.keys("ctrl+`");
	await app.until("a new terminal is there", async () => (await terminals()) === 1);
	await app.type("echo made > made.txt");
	await app.keys("enter");
	await app.until("the command was run", () => app.there("made.txt"));
	await app.saved("src/Deep.ssl", `/* seen;${SCRIPTS["src/Deep.ssl"]}`);
	// The list of the scripts that use a table.
	await app.open("schema/WELLS.md");
	await app.click('[aria-label="Markdown document panel"] [role=tab]');
	await app.click("Filter the uses");
	const uses = ".md-schema-usages";
	const box = 'search "Filter code and registry usages"';
	for (const take of [() => app.click("Clear filter"), () => app.keys("tab", "enter")]) {
		await app.type("Dry");
		await app.seesNo("Shut.ssl", uses);
		await take();
		await app.sees("Shut.ssl", uses);
		await has(app, box);
	}
}));
