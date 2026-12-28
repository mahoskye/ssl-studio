// The Explorer, in the running app: what it lists, and files that are made, moved, copied and dragged in it. What is
// dragged of the tabs is here too.
import { expect, test } from "bun:test";
import type { Browser, Point } from "../tools/workday/browser";
import { CTRL, inApp, type RunningApp, SHIFT } from "./runningApp";

/** The tree as it stands, a row after the other: a folder with whether it is open, and what else is said of a row. */
const tree = async (app: RunningApp) =>
	[...(await app.look("[data-panel=explorer] [role=tree]")).matchAll(/\] treeitem "(.*?)"(?: \{.*?\})?(?: \((.*?)\))?$/gm)].map((row) => `${row[1]}${row[2] ? ` (${row[2].replace(", HAS THE KEYBOARD", "").replace("HAS THE KEYBOARD", "here")})` : ""}`);
const stands = (app: RunningApp, wanted: string[]) => {
	let now: string[] = [];
	return app.until(() => `the tree is\n${wanted.join("\n")}\nIt is\n${now.join("\n")}`, async () => (now = await tree(app)).join("\n") === wanted.join("\n"));
};
/** The number `look` gives a row, by its name and which of them it is when there are two: a tab may have the name as well. */
const row = async (app: RunningApp, name: string, which = 0) => {
	let at: string | undefined;
	await app.until(`a row ${name}`, async () => Boolean((at = [...(await app.look("[data-panel=explorer]")).matchAll(/^\[(\d+)\] treeitem "(.*?)"/gm)].filter((found) => found[2] === name)[which]?.[1])));
	return at!;
};
/**
 * Drags, and lets go only when the place shows that it takes what is held (`shown`). `RunningApp.drag` lets go at once, which
 * is before the browser has asked the place: nothing was ever dropped.
 */
const carry = async (app: RunningApp, from: string, to: string | Point, shown: string) => {
	const { browser, at } = app as unknown as { browser: Browser; at(what: string | Point): Promise<Point> };
	const start = await at.call(app, from);
	const end = await at.call(app, to);
	const mouse = (type: string, place: Point, more = {}) => browser.send("Input.dispatchMouseEvent", { type, ...place, button: "left", ...more });
	await browser.move(start);
	await mouse("mousePressed", start, { clickCount: 1 });
	for (let step = 1; step <= 4; step++) await mouse("mouseMoved", { x: start.x + ((end.x - start.x) * step) / 4, y: start.y + ((end.y - start.y) * step) / 4 }, { buttons: 1 });
	await app.until(`${shown} is there`, async () => {
		for (const x of [end.x + 1, end.x]) await mouse("mouseMoved", { ...end, x }, { buttons: 1 });
		return app.measure<boolean>(`Boolean(document.querySelector(${JSON.stringify(shown)}))`);
	});
	await mouse("mouseReleased", end, { clickCount: 1 });
};

test("the tree leaves out what a build makes, and a file or folder is made by a path, but not over one that is there", inApp({
	files: { "src/Wells/Dry.ssl": "/* Dry;\n", ".vscode/settings.json": "{}\n", ".gitignore": "logs/\n", "logs/a.txt": "a\n", "node_modules/m/x.js": "x", "dist/x.js": "x", "docs/list.csv": "a\n" },
	git: true,
}, async (app) => {
	await stands(app, [".vscode (closed)", "docs (closed)", "logs (closed)", "src (closed)", ".gitignore"]);
	await app.click(await row(app, "src"));
	await app.click("New file");
	await app.sees("New file in src");
	await app.type("Wells/Dry.ssl");
	await app.keys("enter");
	await app.sees("There is a file src/Wells/Dry.ssl already.");
	await app.keys("mod+a");
	await app.type("Wells/North/v1.2 Levels.ssl");
	await app.keys("enter");
	await app.until("the file is open", async () => (await app.keyboard()) === "the code editor");
	await stands(app, [".vscode (closed)", "docs (closed)", "logs (closed)", "src (expanded)", "Wells (expanded)", "North (expanded)", "v1.2 Levels.ssl (selected)", "Dry.ssl", ".gitignore"]);
	expect(app.disk("src/Wells/North/v1.2 Levels.ssl")).toBe("");
	await app.type("/* Levels;");
	await app.keys("mod+s");
	await app.saved("src/Wells/North/v1.2 Levels.ssl", "/* Levels;");
	// A folder is where one goes on: the keyboard is on it. Escape makes nothing.
	await app.click(await row(app, "docs"));
	await app.click("New folder");
	await app.type("maps/old");
	await app.keys("enter");
	await app.until("the keyboard is on the folder", async () => (await app.keyboard()).startsWith('treeitem "old'));
	await app.click("New file");
	await app.sees("New file in docs/maps/old");
	await app.type("not.md");
	await app.keys("escape");
	await app.until("the question is gone", async () => (await app.front()).dialogs.length === 0);
	expect(app.git("status", "--porcelain", "-uall")).toBe('?? "src/Wells/North/v1.2 Levels.ssl"');
	expect(app.there("docs/maps/old")).toBe(true);
}));

const WELLS = "# Wells\n\n[Depths](../src/Wells/Depths.ssl), [dry](../src/Wells/Dry.ssl#L1), [map](maps/north.md)\n";

test("several files are chosen and copied beside one of the same name, then cut and pasted, and one whose name is taken stays where it was", inApp({
	files: { "src/Wells/Depths.ssl": "/* Depths;\r\n", "src/Wells/Dry.ssl": "/* Dry;\n", "src/Wells/v1.2 Old.ssl": "/* Old;\n", "src/Reports/Dry.ssl": "/* Other;\n", "docs/wells.md": WELLS, "docs/maps/north.md": "# North\n" },
}, async (app) => {
	for (const name of ["src", "Wells"]) await app.click(await row(app, name));
	await app.click(await row(app, "Depths.ssl"));
	await app.click(await row(app, "v1.2 Old.ssl"), SHIFT);
	await app.keys("mod+c");
	await app.click(await row(app, "Reports"));
	await app.keys("mod+v");
	await stands(app, ["docs (closed)", "src (expanded)", "Reports (expanded)", "Depths.ssl", "Dry copy.ssl", "Dry.ssl", "v1.2 Old.ssl (here)", "Wells (expanded)", "Depths.ssl (selected)", "Dry.ssl", "v1.2 Old.ssl"]);
	expect(["Depths", "Dry copy", "Dry", "v1.2 Old"].map((name) => app.disk(`src/Reports/${name}.ssl`))).toEqual(["/* Depths;\r\n", "/* Dry;\n", "/* Other;\n", "/* Old;\n"]);
	// Two that do not stand together, cut: they are where they were until they are pasted.
	await app.click(await row(app, "Dry copy.ssl"));
	await app.click(await row(app, "v1.2 Old.ssl"), CTRL);
	await app.keys("mod+x");
	await app.sees('"Dry copy.ssl (cut, waiting to be pasted)"');
	expect(app.there("src/Reports/Dry copy.ssl")).toBe(true);
	await app.click(await row(app, "docs"));
	await app.keys("mod+v");
	await app.until("both are moved", () => app.there("docs/Dry copy.ssl") && app.there("docs/v1.2 Old.ssl") && !app.there("src/Reports/Dry copy.ssl") && !app.there("src/Reports/v1.2 Old.ssl"));
	await app.seesNo("waiting to be pasted");
	await app.click(await row(app, "Depths.ssl"));
	await app.keys("mod+x");
	await app.click(await row(app, "Wells"));
	await app.keys("mod+v");
	await app.sees("already exists: src/Wells/Depths.ssl");
	expect(app.there("src/Reports/Depths.ssl")).toBe(true);
	expect(app.disk("docs/wells.md")).toBe(WELLS);
}));

test("a script with text that is not saved is dragged into the second folder: the link to it and its history follow, and saving writes it there and not where it was", inApp({
	files: { "src/Wells/Depths.ssl": "/* Depths;\r\n", "src/Wells/Dry.ssl": "/* Dry;\n", "docs/wells.md": WELLS, "docs/maps/north.md": "# North\n\nBack to [the wells](../wells.md#wells).\n" },
	beside: { stations: { "Rain.ssl": "/* Rain;\n" } },
}, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("1 | /* Depths;");
	await app.keys("mod+end");
	await app.type("/* In May;\n");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", "/* Depths;\r\n/* In May;\r\n");
	await app.type("/* Not saved;");
	await carry(app, await row(app, "Depths.ssl"), await row(app, "stations"), ".drop-into");
	await app.sees("Move Depths.ssl into stations?");
	expect(app.there("src/Wells/Depths.ssl")).toBe(true);
	await app.keys("enter");
	await app.sees("One place in docs/wells.md still says the old name, Depths.ssl.");
	await app.click("Update it");
	await app.saved("docs/wells.md", WELLS.replace("../src/Wells/Depths.ssl", "../../stations/Depths.ssl"));
	expect(app.disk("../stations/Depths.ssl")).toBe("/* Depths;\r\n/* In May;\r\n");
	await app.sees(/tab "Depths\.ssl, unsaved changes"/);
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+s");
	await app.saved("../stations/Depths.ssl", "/* Depths;\r\n/* In May;\r\n/* Not saved;");
	expect(app.there("src/Wells/Depths.ssl")).toBe(false);
	await app.click("History");
	await app.until("the version from before the move and the one from after it", async () => (await app.look("[data-panel=history] [role=listbox]")).match(/option "File Saved/g)?.length === 2);
	await app.keys("mod+shift+e");
	// A document takes its own links along. A drop that is thought better of leaves all as it is.
	for (const name of ["docs", "maps"]) await app.click(await row(app, name));
	await carry(app, await row(app, "north.md"), await row(app, "src"), ".drop-into");
	await app.click("Cancel");
	expect(app.there("docs/maps/north.md")).toBe(true);
	await carry(app, await row(app, "north.md"), await row(app, "src"), ".drop-into");
	await app.click("Move");
	await app.click("Update them");
	await app.saved("src/north.md", "# North\n\nBack to [the wells](../docs/wells.md#wells).\n");
	await app.saved("docs/wells.md", WELLS.replace("../src/Wells/Depths.ssl", "../../stations/Depths.ssl").replace("maps/north.md", "../src/north.md"));
	expect([app.there("docs/maps/north.md"), app.disk("../stations/Rain.ssl")]).toEqual([false, "/* Rain;\n"]);
}));

test("a tab is dragged behind those of the other group and goes on with its text there, and in its own row it goes before the one it is let go on", inApp({ files: { "one.ssl": "/* one;\n", "two.ssl": "/* two;\n", "three.ssl": "/* three;\n", "four.ssl": "/* four;\n" } }, async (app) => {
	const tabs = async () => (await app.look("main")).split('== tablist "Open files"').slice(1).map((group) => [...group.split("== ")[0]!.matchAll(/\[(\d+)\] tab "(.*?)"/g)].map((tab) => tab[2]!).join());
	const tab = async (name: string, group: number) => (await app.look("main")).split('== tablist "Open files"')[group + 1]!.match(new RegExp(`\\[(\\d+)\\] tab "${name}`))![1]!;
	for (const name of ["one.ssl", "two.ssl", "three.ssl"]) await app.open(name);
	await app.keys("mod+\\");
	await app.open("four.ssl");
	expect(await tabs()).toEqual(["one.ssl,two.ssl,three.ssl", "three.ssl,four.ssl"]);
	await app.click(await tab("one", 0));
	await app.sees("1 | /* one;");
	await app.type("/* First;\n");
	const behind = await app.measure<Point>("(() => { const row = [...document.querySelectorAll('[role=tablist][aria-label=\"Open files\"]')][1].getBoundingClientRect(); return { x: row.right - 12, y: row.top + row.height / 2 }; })()");
	await carry(app, await tab("one", 0), behind, ".drop-end");
	await app.until("it is in the second group", async () => (await tabs()).join(" | ") === "two.ssl,three.ssl | three.ssl,four.ssl,one.ssl, unsaved changes");
	// It is in front there and has the keyboard.
	await app.keys("mod+s");
	await app.saved("one.ssl", "/* First;\n/* one;\n");
	// In its own row it only changes its place.
	await carry(app, await tab("three", 0), await tab("two", 0), ".tab.drop-before");
	await app.until("the order is changed", async () => (await tabs()).join(" | ") === "three.ssl,two.ssl | three.ssl,four.ssl,one.ssl");
	expect(app.disk("four.ssl")).toBe("/* four;\n");
}));
