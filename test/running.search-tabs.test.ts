// The everyday task `close` (docs/qa/README.md) and what goes with it, in the running app: tabs, split editors, Open
// Editors, and closing with text that is not saved.
import { expect, test } from "bun:test";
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
/** The number `look` gives a tab, or a row of the Explorer: a name may be on both. */
const numbered = async (app: RunningApp, role: "tab" | "treeitem", name: string) => {
	let at: string | undefined;
	await app.until(`a ${role} ${name}`, async () => Boolean((at = (await app.look(role === "tab" ? "main" : "[data-panel=explorer]")).match(new RegExp(`\\[(\\d+)\\] ${role} "${name.replaceAll(".", "\\.")}`))?.[1])));
	return at!;
};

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
	await app.keys("mod+w");
	await app.click("Discard changes");
	await shows(app, "");
	await app.keys("mod+shift+t");
	await app.sees("1 | /* New;");
	expect([app.disk("src/Reports/Depths.ssl"), app.disk("src/Wells/Depths.ssl"), app.disk("../stations/Depths.ssl")]).toEqual(["/* New;\r\n/* Reports;\r\n", "/* Wells;\r\n", "/* Stations;\n"]);
}));

const FIVE = Object.fromEntries(["one", "two", "three", "four", "v1.2 five"].map((name) => [`${name}.ssl`, `/* ${name};\n`]));

test("a file opened for a look gives its tab to the next, one that is kept or written in stays, and closing the others leaves the pinned", inApp({ files: FIVE }, async (app) => {
	const row = (name: string) => numbered(app, "treeitem", name);
	await app.click(await row("one.ssl"));
	await shows(app, "one.ssl, opened for a look (selected)");
	expect(await app.keyboard()).toBe('treeitem "one.ssl"');
	await app.click(await row("two.ssl"));
	await shows(app, "two.ssl, opened for a look (selected)");
	await app.click(await row("two.ssl"), DOUBLE);
	await app.click(await row("three.ssl"));
	await app.click(await row("four.ssl"));
	await shows(app, "two.ssl, four.ssl, opened for a look (selected)");
	await app.click(".monaco-editor .view-lines");
	await app.type("/* More;");
	await app.click(await row("v1.2 five.ssl"), DOUBLE);
	await app.click(await row("one.ssl"), DOUBLE);
	await shows(app, "two.ssl, four.ssl, unsaved changes, v1.2 five.ssl, one.ssl (selected)");
	// Ctrl+Tab goes to the one before, not to the neighbour.
	await app.click(await numbered(app, "tab", "two.ssl"));
	await app.keys("ctrl+tab");
	await shows(app, "two.ssl, four.ssl, unsaved changes, v1.2 five.ssl, one.ssl (selected)");
	await app.click(await numbered(app, "tab", "v1.2 five.ssl"), RIGHT);
	await app.click("Pin");
	await shows(app, "v1.2 five.ssl, pinned, two.ssl, four.ssl, unsaved changes, one.ssl (selected)");
	await app.click(await numbered(app, "tab", "one.ssl"), RIGHT);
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
	expect(await app.keyboard()).toBe("the code editor");
	await app.click(".open-editor-row .open-editor-close");
	await app.sees("v1.2 five.ssl is pinned. Unpin it to close it");
	await shows(app, "v1.2 five.ssl, pinned (selected), one.ssl");
}));

/**
 * `again` gives the app another address, and a browser keeps what a window remembers by address: its tabs and its layout
 * were gone. With this it comes back where it was, as the app's own window does.
 */
const atOneAddress = (app: RunningApp) => {
	const port = (app as unknown as { port: number }).port;
	Object.defineProperty(app, "port", { get: () => port, set() {} });
};

test("the app comes back as it was closed: both groups with their tabs, the pinned, the text that was not saved and the place in it", inApp({
	files: FIVE,
	beside: { stations: { "Rain.ssl": "/* Rain;\r\n/* Snow;\r\n" } },
}, async (app) => {
	atOneAddress(app);
	for (const name of ["two.ssl", "one.ssl", "Rain.ssl"]) await app.open(name);
	await app.sees("2 | /* Snow;");
	await app.keys("mod+end");
	await app.type("/* Wind;");
	await app.click(await numbered(app, "tab", "one.ssl"), RIGHT);
	await app.click("Pin");
	await app.click(await numbered(app, "tab", "Rain.ssl"));
	await app.keys("mod+\\");
	await app.open("four.ssl");
	await app.sees("1 | /* four;");
	const before = "one.ssl, pinned, two.ssl, Rain.ssl, unsaved changes (selected) | Rain.ssl, unsaved changes, four.ssl (selected)";
	await shows(app, before);
	await app.again();
	await shows(app, before);
	expect(app.disk("../stations/Rain.ssl")).toBe("/* Rain;\r\n/* Snow;\r\n");
	await app.click(await numbered(app, "tab", "Rain.ssl"));
	await app.type(" and frost;");
	await app.sees("3 | /* Wind; and frost;");
	await app.keys("mod+s");
	await app.saved("../stations/Rain.ssl", "/* Rain;\r\n/* Snow;\r\n/* Wind; and frost;");
	await shows(app, before.replaceAll(", unsaved changes", ""));
}));
