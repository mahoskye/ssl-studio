// The Explorer, in the running app: what it lists, and files that are made, moved, copied and dragged in it. What is
// dragged of the tabs is here too.
import { expect, test } from "bun:test";
import type { Point } from "../tools/workday/browser";
import { CTRL, inApp, type RunningApp, SHIFT } from "./runningApp";

/** The tree as it stands, a row after the other: a folder with whether it is open, and what else is said of a row. */
const tree = async (app: RunningApp) =>
	[...(await app.look("[data-panel=explorer] [role=tree]")).matchAll(/\] treeitem "(.*?)"(?: \{.*?\})?(?: \((.*?)\))?$/gm)].map((row) => `${row[1]}${row[2] ? ` (${row[2].replace(", HAS THE KEYBOARD", "").replace("HAS THE KEYBOARD", "here")})` : ""}`);
const stands = (app: RunningApp, wanted: string[]) => {
	let now: string[] = [];
	return app.until(() => `the tree is\n${wanted.join("\n")}\nIt is\n${now.join("\n")}`, async () => (now = await tree(app)).join("\n") === wanted.join("\n"));
};
/** The rows of the Explorer: a tab may have the same name. */
const TREE = "[data-panel=explorer]";

test("the tree leaves out what a build makes, and a file or folder is made by a path, but not over one that is there", inApp({
	files: { "src/Wells/Dry.ssl": "/* Dry;\n", ".vscode/settings.json": "{}\n", ".gitignore": "logs/\n", "logs/a.txt": "a\n", "node_modules/m/x.js": "x", "dist/x.js": "x", "docs/list.csv": "a\n" },
	git: true,
}, async (app) => {
	await stands(app, [".vscode (closed)", "docs (closed)", "logs (closed)", "src (closed)", ".gitignore"]);
	await app.click(await app.in(TREE, "src"));
	await app.click("New file");
	await app.sees("New file in src");
	await app.type("Wells/Dry.ssl");
	await app.keys("enter");
	await app.sees("There is a file src/Wells/Dry.ssl already.");
	await app.keys("mod+a");
	await app.type("Wells/North/v1.2 Levels.ssl");
	await app.keys("enter");
	await app.until("the file is open", async () => (await app.keyboard()) === "the code editor");
	await stands(app, [".vscode (closed)", "docs (closed)", "logs (closed)", "src (expanded)", "Wells (expanded)", "North (expanded)", "v1.2 Levels.ssl U (selected)", "Dry.ssl", ".gitignore"]);
	expect(app.disk("src/Wells/North/v1.2 Levels.ssl")).toBe("");
	await app.type("/* Levels;");
	await app.keys("mod+s");
	await app.saved("src/Wells/North/v1.2 Levels.ssl", "/* Levels;");
	// A folder is where one goes on: the keyboard is on it. Escape makes nothing.
	await app.click(await app.in(TREE, "docs"));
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
	for (const name of ["src", "Wells"]) await app.click(await app.in(TREE, name));
	await app.click(await app.in(TREE, "Depths.ssl"));
	await app.click(await app.in(TREE, "v1.2 Old.ssl", 1), SHIFT);
	await app.keys("mod+c");
	await app.click(await app.in(TREE, "Reports"));
	await app.keys("mod+v");
	await stands(app, ["docs (closed)", "src (expanded)", "Reports (expanded)", "Depths.ssl", "Dry copy.ssl", "Dry.ssl", "v1.2 Old.ssl (here)", "Wells (expanded)", "Depths.ssl (selected)", "Dry.ssl", "v1.2 Old.ssl"]);
	expect(["Depths", "Dry copy", "Dry", "v1.2 Old"].map((name) => app.disk(`src/Reports/${name}.ssl`))).toEqual(["/* Depths;\r\n", "/* Dry;\n", "/* Other;\n", "/* Old;\n"]);
	// Two that do not stand together, cut: they are where they were until they are pasted.
	await app.click(await app.in(TREE, "Dry copy.ssl"));
	await app.click(await app.in(TREE, "v1.2 Old.ssl", 1), CTRL);
	await app.keys("mod+x");
	await app.sees('"Dry copy.ssl (cut, waiting to be pasted)"');
	expect(app.there("src/Reports/Dry copy.ssl")).toBe(true);
	await app.click(await app.in(TREE, "docs"));
	await app.keys("mod+v");
	await app.until("both are moved", () => app.there("docs/Dry copy.ssl") && app.there("docs/v1.2 Old.ssl") && !app.there("src/Reports/Dry copy.ssl") && !app.there("src/Reports/v1.2 Old.ssl"));
	await app.seesNo("waiting to be pasted");
	await app.click(await app.in(TREE, "Depths.ssl", 1));
	await app.keys("mod+x");
	await app.click(await app.in(TREE, "Wells"));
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
	await app.toEnd();
	await app.type("/* In May;\n");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", "/* Depths;\r\n/* In May;\r\n");
	await app.type("/* Not saved;");
	await app.drag(await app.in(TREE, "Depths.ssl"), await app.in(TREE, "stations"), ".drop-into");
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
	for (const name of ["docs", "maps"]) await app.click(await app.in(TREE, name));
	await app.drag(await app.in(TREE, "north.md"), await app.in(TREE, "src"), ".drop-into");
	await app.click("Cancel");
	expect(app.there("docs/maps/north.md")).toBe(true);
	await app.drag(await app.in(TREE, "north.md"), await app.in(TREE, "src"), ".drop-into");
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
	await app.drag(await tab("one", 0), behind, ".drop-end");
	await app.until("it is in the second group", async () => (await tabs()).join(" | ") === "two.ssl,three.ssl | three.ssl,four.ssl,one.ssl, unsaved changes");
	// It is in front there and has the keyboard.
	await app.keys("mod+s");
	await app.saved("one.ssl", "/* First;\n/* one;\n");
	// In its own row it only changes its place.
	await app.drag(await tab("three", 0), await tab("two", 0), ".tab.drop-before");
	await app.until("the order is changed", async () => (await tabs()).join(" | ") === "three.ssl,two.ssl | three.ssl,four.ssl,one.ssl");
	expect(app.disk("four.ssl")).toBe("/* four;\n");
}));
