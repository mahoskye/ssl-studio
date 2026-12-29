// The everyday task `close` (docs/qa/README.md) and what goes with it, in the running app: tabs, split editors, Open
// Editors, and closing with text that is not saved.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DOUBLE, inApp, RIGHT, type RunningApp } from "./runningApp";

/** The tabs of each group, in order: "one.ssl | two.ssl (selected)". What is said of a tab beside its name stays. */
const tabs = async (app: RunningApp) =>
	(await app.look("main")).split('== tablist "Open files"').slice(1)
		.map((group) => [...group.split("== ")[0]!.matchAll(/\] tab "(.*?)"(?: \{.*?\})?( \(.*?\))?$/gm)].map((tab) => `${tab[1]}${/selected/.test(tab[2] ?? "") ? " (selected)" : ""}`).join(", "))
		.join(" | ");
const shows = (app: RunningApp, wanted: string) => {
	let now = "";
	return app.until(() => `the tabs are ${wanted}. They are ${now}`, async () => (now = await tabs(app)) === wanted);
};
/** The tabs of the first group: a file of the Explorer has the same name. */
const TABS = "[role=tablist]";

test("a file split to two sides is one text, closing one side asks nothing, and closing the last asks what becomes of it", inApp({
	files: { "src/Wells/Depths.ssl": "/* Wells;\r\n", "src/Reports/Depths.ssl": "/* Reports;\r\n" },
	beside: { stations: { "Depths.ssl": "/* Stations;\n" } },
}, async (app) => {
	await app.open("Reports/Depths.ssl");
	await app.sees("1 | /* Reports;");
	await app.keys("mod+\\");
	await shows(app, "Depths.ssl (selected) | Depths.ssl (selected)");
	await app.type("/* New;\n");
	await app.until("the text is on both sides", async () => (await app.look("main")).split("1 | /* New;").length === 3);
	await app.keys("mod+w");
	await shows(app, "Depths.ssl, unsaved changes (selected)");
	expect((await app.front()).dialogs).toEqual([]);
	await app.keys("mod+w");
	await app.sees("Depths.ssl has unsaved changes.");
	await app.keys("escape");
	await shows(app, "Depths.ssl, unsaved changes (selected)");
	expect(app.disk("src/Reports/Depths.ssl")).toBe("/* Reports;\r\n");
	await app.keys("mod+w");
	await app.sees("Depths.ssl has unsaved changes.");
	await app.click("Save");
	await app.saved("src/Reports/Depths.ssl", "/* New;\r\n/* Reports;\r\n");
	await shows(app, "");
	// Closed by mistake it comes back, and what is thrown away then is gone.
	await app.keys("mod+shift+t");
	await app.sees("2 | /* Reports;");
	await app.type("/* Not this;");
	await app.click("Close Depths.ssl (unsaved changes)");
	await app.sees("Depths.ssl has unsaved changes.");
	await app.click("Discard changes");
	await shows(app, "");
	await app.keys("mod+shift+t");
	await app.sees("1 | /* New;");
	expect([app.disk("src/Reports/Depths.ssl"), app.disk("src/Wells/Depths.ssl"), app.disk("../stations/Depths.ssl")]).toEqual(["/* New;\r\n/* Reports;\r\n", "/* Wells;\r\n", "/* Stations;\n"]);
}));

const FIVE = Object.fromEntries(["one", "two", "three", "four", "v1.2 five"].map((name) => [`${name}.ssl`, `/* ${name};\n`]));

test("a file opened for a look gives its tab to the next, one that is kept or written in stays, and closing the others leaves the pinned", inApp({ files: FIVE }, async (app) => {
	const row = (name: string) => app.in("[data-panel=explorer]", name);
	await app.click(await row("one.ssl"));
	await shows(app, "one.ssl, opened for a look (selected)");
	await app.keyboardOn('treeitem "one.ssl"');
	await app.click(await row("two.ssl"));
	await shows(app, "two.ssl, opened for a look (selected)");
	await app.click(await row("two.ssl"), DOUBLE);
	await shows(app, "two.ssl (selected)");
	await app.click(await row("three.ssl"));
	await shows(app, "two.ssl, three.ssl, opened for a look (selected)");
	await app.click(await row("four.ssl"));
	await shows(app, "two.ssl, four.ssl, opened for a look (selected)");
	await app.click(".monaco-editor .view-lines");
	await app.type("/* More;");
	let kept = "two.ssl, four.ssl, unsaved changes";
	for (const name of ["v1.2 five.ssl", "one.ssl"]) {
		// The first click of the two gives the file a row under Open Editors: the second one still meets the same file.
		await app.click(await row(name), DOUBLE);
		await shows(app, `${(kept += `, ${name}`)} (selected)`);
	}
	// Ctrl+Tab goes to the one before, not to the neighbour.
	await app.click(await app.in(TABS, "two.ssl"));
	await app.keys("ctrl+tab");
	await shows(app, "two.ssl, four.ssl, unsaved changes, v1.2 five.ssl, one.ssl (selected)");
	await app.click(await app.in(TABS, "v1.2 five.ssl"), RIGHT);
	await app.click("Pin");
	await shows(app, "v1.2 five.ssl, pinned, two.ssl, four.ssl, unsaved changes, one.ssl (selected)");
	await app.click(await app.in(TABS, "one.ssl"), RIGHT);
	await app.click("Close tabs");
	await app.click("Close others");
	await app.sees("four.ssl has unsaved changes.");
	await app.click("Discard changes");
	await shows(app, "v1.2 five.ssl, pinned, one.ssl (selected)");
	expect(app.disk("four.ssl")).toBe("/* four;\n");
	// Open Editors has the same two. A pinned one is not closed from there, and it is said why.
	expect(await app.look(".explorer-open-list")).toMatch(/v1\.2 five\.ssl\n(\[\d+\] button "Close one\.ssl".*\n)?one\.ssl$/);
	await app.click(".open-editor-row");
	await app.sees("1 | /* v1.2 five;");
	await app.keyboardOn("the code editor");
	await app.click(".open-editor-row .open-editor-close");
	await app.sees("v1.2 five.ssl is pinned. Unpin it to close it");
	await shows(app, "v1.2 five.ssl, pinned (selected), one.ssl");
}));


test("the app comes back as it was closed: both groups with their tabs, the pinned, the text that was not saved and the place in it", inApp({
	files: FIVE,
	beside: { stations: { "Rain.ssl": "/* Rain;\r\n/* Snow;\r\n" } },
}, async (app) => {
	for (const name of ["two.ssl", "one.ssl", "Rain.ssl"]) await app.open(name);
	await app.sees("2 | /* Snow;");
	await app.toEnd();
	await app.type("/* Wind;");
	await app.click(await app.in(TABS, "one.ssl"), RIGHT);
	await app.click("Pin");
	await app.click(await app.in(TABS, "Rain.ssl"));
	await app.keys("mod+\\");
	await app.open("four.ssl");
	await app.sees("1 | /* four;");
	const before = "one.ssl, pinned, two.ssl, Rain.ssl, unsaved changes (selected) | Rain.ssl, unsaved changes, four.ssl (selected)";
	await shows(app, before);
	await app.again();
	await shows(app, before);
	expect(app.disk("../stations/Rain.ssl")).toBe("/* Rain;\r\n/* Snow;\r\n");
	await app.click(await app.in(TABS, "Rain.ssl"));
	await app.type(" and frost;");
	await app.sees("3 | /* Wind; and frost;");
	await app.keys("mod+s");
	await app.saved("../stations/Rain.ssl", "/* Rain;\r\n/* Snow;\r\n/* Wind; and frost;");
	await shows(app, before.replaceAll(", unsaved changes", ""));
}));

test("after a crash the tabs are those of the moment before it, and the unsaved text is in them", inApp({
	files: { "one.ssl": "/* one;\n", "two.ssl": "/* two;\n", "three.ssl": "/* three;\n" },
}, async (app) => {
	/** Whether the app has written these words down among its own files: what it is still to write a crash may take. */
	const kept = (name: RegExp, words: string) => app.until(`the app has kept ${words}`, () => {
		const own = join(app.base, "home");
		return readdirSync(own, { recursive: true, encoding: "utf8" }).some((path) => name.test(basename(path)) && readFileSync(join(own, path), "utf8").includes(words));
	});
	for (const name of ["one.ssl", "two.ssl"]) await app.open(name);
	await app.sees("1 | /* two;");
	await app.type("/* Rain;");
	await app.click(await app.in(TABS, "one.ssl"), RIGHT);
	await app.click("Pin");
	await kept(/^f-.*\.json$/, "/* Rain;");
	await app.click(await app.in(TABS, "two.ssl"));
	await app.keys("mod+\\");
	await app.open("three.ssl");
	const before = "one.ssl, pinned, two.ssl, unsaved changes (selected) | two.ssl, unsaved changes, three.ssl (selected)";
	await shows(app, before);
	await kept(/^tabs\.json$/, "three.ssl");
	await app.killed();
	await shows(app, before);
	await app.sees("1 | /* Rain;/* two;");
	expect(app.disk("two.ssl")).toBe("/* two;\n");
	// Of one that was closed nothing is left.
	await app.keys("mod+w");
	await shows(app, "one.ssl, pinned, two.ssl, unsaved changes (selected) | two.ssl, unsaved changes (selected)");
	await app.killed();
	await shows(app, "one.ssl, pinned, two.ssl, unsaved changes (selected) | two.ssl, unsaved changes (selected)");
}));

test("a file that is unsaved in two tabs of the browser is said to be, in both, and what one gives up the other still has after a crash", inApp({
	files: { "one.ssl": "/* one;\n", "two.ssl": "/* two;\n" },
}, async (app) => {
	const kept = (words: string) => app.until(`the app has kept ${words}`, () => {
		const own = join(app.base, "home");
		return readdirSync(own, { recursive: true, encoding: "utf8" }).some((path) => /^f-.*\.json$/.test(basename(path)) && readFileSync(join(own, path), "utf8").includes(words));
	});
	const SAID = "one.ssl has unsaved text in two tabs of the browser.";
	await app.open("two.ssl");
	await app.open("one.ssl");
	await app.sees("1 | /* one;");
	await app.type("/* Rain;");
	await kept("/* Rain;");
	await app.copied(async () => {
		await app.sees("1 | /* Rain;/* one;");
		// What is unsaved in one alone is nobody else's matter.
		await app.open("two.ssl");
		await app.sees("1 | /* two;");
		await app.type("/* Wind;");
		await kept("/* Wind;");
		await app.seesNo("in two tabs of the browser");
		await app.open("one.ssl");
		await app.sees("1 | /* Rain;/* one;");
		await app.type("/* Snow;");
		await app.sees(SAID);
		await app.keys("mod+w");
		await app.click("Discard changes");
		await shows(app, "two.ssl, unsaved changes (selected)");
		await app.keys("mod+s");
		await app.saved("two.ssl", "/* Wind;/* two;\n");
	});
	await app.sees(SAID);
	await app.sees("1 | /* Rain;/* one;");
	await app.killed();
	await shows(app, "two.ssl (selected), one.ssl, unsaved changes");
	await app.open("one.ssl");
	await app.sees("/* Rain;");
	expect(app.disk("one.ssl")).toBe("/* one;\n");
}));
