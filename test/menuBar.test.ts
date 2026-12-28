import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	applyRecentPathDelete,
	applyRecentPathRename,
	askedByKey,
	boxMenu,
	compactRecentPath,
	FIELD_COMMANDS,
	flattenBarEntries,
	formatRecentFileItem,
	formatRecentFolderItem,
	isBarSubmenu,
	letterItem,
	MENU_BAR,
	menuForLetter,
	mergeRecentPath,
	missing,
	stepMenu,
	type BarEntry,
	type BarLeafEntry,
} from "../src/shared/menuBar";

const entries = (name: string) => MENU_BAR.find((menu) => menu.name === name)!.entries;
const leaves = (name: string) => flattenBarEntries(entries(name));
const named = (name: string, label: string) => leaves(name).find((entry) => entry.label === label) as BarLeafEntry;

/** Recursively collects every menu panel's direct entry list (root + every submenu). */
function allPanels(list: readonly BarEntry[]): (readonly BarEntry[])[] {
	const out: (readonly BarEntry[])[] = [list];
	for (const entry of list) {
		if (isBarSubmenu(entry)) out.push(...allPanels(entry.entries));
	}
	return out;
}

describe("the menu bar's menus", () => {
	test("are the seven VS Code menus (including Run), in their order", () => {
		expect(MENU_BAR.map((menu) => menu.name)).toEqual(["File", "Edit", "Selection", "View", "Go", "Run", "Help"]);
	});

	test("each opens with its own first letter", () => {
		for (const menu of MENU_BAR) expect(menu.name[0]!.toLowerCase()).toBe(menu.letter);
		expect(new Set(MENU_BAR.map((menu) => menu.letter)).size).toBe(MENU_BAR.length);
	});

	test("every top-level menu stays compact via submenus so none forces vertical scrolling", () => {
		for (const menu of MENU_BAR) {
			const nonSep = menu.entries.filter((e) => e !== "separator");
			expect(nonSep.length).toBeLessThanOrEqual(17);
		}
		// Submenus exist in File, Edit, View, Go, and Run.
		for (const name of ["File", "Edit", "View", "Go", "Run"]) {
			expect(entries(name).some((e) => isBarSubmenu(e))).toBe(true);
		}
	});

	test("every command a menu runs (including inside submenus) is one of the app's commands", () => {
		// The command list is not loaded here (it brings the editor with it): its ids are read from where they are written.
		const source = readFileSync(join(import.meta.dir, "../src/view/commands.ts"), "utf8");
		const ids = new Set([...source.matchAll(/\{\s*id:\s*"([a-z0-9-]+)"/g)].map((found) => found[1]));
		expect(ids.size).toBeGreaterThan(50);
		const asked = MENU_BAR.flatMap((menu) => flattenBarEntries(menu.entries)).flatMap((entry) => ("command" in entry ? [entry.command] : []));
		expect(asked.filter((id) => !ids.has(id))).toEqual([]);
	});

	test("a menu holds no command of its own: every entry is a separator, submenu, app command, or editor command", () => {
		for (const menu of MENU_BAR) {
			for (const panel of allPanels(menu.entries)) {
				for (const entry of panel) {
					expect(entry === "separator" || isBarSubmenu(entry) || "command" in entry || "editor" in entry).toBe(true);
				}
			}
		}
	});

	test("the commands a text box has of its own are entries of the Edit and Selection menus", () => {
		const ids = MENU_BAR.flatMap((menu) => flattenBarEntries(menu.entries)).flatMap((entry) => ("editor" in entry ? [entry.editor] : []));
		for (const id of Object.keys(FIELD_COMMANDS)) expect(ids).toContain(id);
		expect(Object.values(FIELD_COMMANDS).sort()).toEqual(["copy", "cut", "paste", "redo", "selectAll", "undo"]);
	});

	test("no menu or submenu starts or ends with a line, is empty, or has two lines together", () => {
		for (const menu of MENU_BAR) {
			for (const panel of allPanels(menu.entries)) {
				expect(panel.length).toBeGreaterThan(0);
				expect(panel[0]).not.toBe("separator");
				expect(panel[panel.length - 1]).not.toBe("separator");
				panel.forEach((entry, at) => expect(entry === "separator" && panel[at + 1] === "separator").toBe(false));
			}
		}
	});

	test("no menu or submenu names two entries alike", () => {
		for (const menu of MENU_BAR) {
			for (const panel of allPanels(menu.entries)) {
				const labels = panel.flatMap((entry) => (entry === "separator" ? [] : [entry.label]));
				expect(new Set(labels).size).toBe(labels.length);
			}
		}
	});

	test("what works on the text asks for a file shown as text", () => {
		for (const menu of MENU_BAR)
			for (const entry of flattenBarEntries(menu.entries)) {
				if (!("editor" in entry)) continue;
				// Undo and redo are the text's own, whichever way the file is shown.
				expect(entry.needs).toBe(entry.editor === "undo" || entry.editor === "redo" ? "file" : "text");
			}
	});

	test("Run menu exposes VS Code-aligned debugging, stepping, breakpoints submenu, and settings commands", () => {
		const runCmds = leaves("Run").flatMap((e) => ("command" in e ? [e.command] : []));
		for (const cmd of [
			"debug-run",
			"debug-stop",
			"debug-continue",
			"debug-pause",
			"debug-step-over",
			"debug-step-into",
			"debug-step-out",
			"debug-step-back",
			"debug-toggle-breakpoint",
			"debug-conditional-breakpoint",
			"debug-logpoint",
			"debug-clear-breakpoints",
			"debug-panel",
			"debug-console",
			"debug-settings",
		]) {
			expect(runCmds).toContain(cmd);
		}
		const newBp = entries("Run").find((e) => isBarSubmenu(e) && e.label === "New Breakpoint");
		expect(newBp).toBeDefined();
		expect(isBarSubmenu(newBp!) && newBp.entries.length).toBe(2);
	});
});

describe("what an entry needs", () => {
	const nothing = { folder: false, file: false, text: false };
	const folder = { folder: true, file: false, text: false };
	const blocks = { folder: true, file: true, text: false };
	const text = { folder: true, file: true, text: true };

	test("with nothing open, only what needs nothing can run", () => {
		expect(missing(named("File", "Open folder…"), nothing)).toBe("");
		expect(missing(named("File", "Settings…"), nothing)).toBe("");
		expect(missing(named("Run", "Debugger Settings…"), nothing)).toBe("");
		expect(missing(named("Help", "About SSL Studio"), nothing)).toBe("");
		expect(missing(named("File", "New file…"), nothing)).toBe("Open a folder first");
		expect(missing(named("File", "Save"), nothing)).toBe("Open a file first");
		expect(missing(named("Run", "Start Debugging"), nothing)).toBe("Open a folder first");
	});

	test("a folder is enough for what is about the folder", () => {
		expect(missing(named("File", "New file…"), folder)).toBe("");
		expect(missing(named("Go", "Go to file…"), folder)).toBe("");
		expect(missing(named("File", "Save"), folder)).toBe("Open a file first");
	});

	test("with no file open, the text's commands ask for a file, not for text", () => {
		expect(missing(named("Edit", "Find"), folder)).toBe("Open a file first");
		expect(missing(named("Run", "Toggle Breakpoint"), folder)).toBe("Open a file first");
	});

	test("a file shown as blocks or as a page can be saved and undone, not searched", () => {
		expect(missing(named("File", "Save"), blocks)).toBe("");
		expect(missing(named("Edit", "Undo"), blocks)).toBe("");
		expect(missing(named("Edit", "Find"), blocks)).toBe("For a file shown as text");
		expect(missing(named("Edit", "Format document"), blocks)).toBe("For a file shown as text");
	});

	test("a file shown as text has everything", () => {
		for (const menu of MENU_BAR) {
			for (const panel of allPanels(menu.entries)) {
				for (const entry of panel) expect(missing(entry, text)).toBe("");
			}
		}
	});

	test("a line and a submenu header need nothing", () => {
		expect(missing("separator", nothing)).toBe("");
		const subEntry = entries("File").find((e) => isBarSubmenu(e))!;
		expect(missing(subEntry, nothing)).toBe("");
	});
});

describe("the keyboard in the bar", () => {
	test("Alt and a letter finds its menu, in either case", () => {
		expect(menuForLetter("f")).toBe(0);
		expect(menuForLetter("G")).toBe(4);
		expect(menuForLetter("r")).toBe(5);
		expect(menuForLetter("R")).toBe(5);
		expect(menuForLetter("h")).toBe(6);
		expect(menuForLetter("x")).toBe(-1);
		// Where Alt and a letter types a character, the key is that character.
		expect(menuForLetter("ƒ")).toBe(-1);
	});

	test("Left and Right go round at the ends", () => {
		expect(stepMenu(0, 1)).toBe(1);
		expect(stepMenu(MENU_BAR.length - 1, 1)).toBe(0);
		expect(stepMenu(0, -1)).toBe(MENU_BAR.length - 1);
		expect(stepMenu(2, -1, 3)).toBe(1);
	});

	test("a letter goes to the next entry that starts with it, and round", () => {
		const labels = ["Save", "Save all", null, "Revert file", "Settings…"];
		expect(letterItem(labels, "s", -1)).toBe(0);
		expect(letterItem(labels, "s", 0)).toBe(1);
		expect(letterItem(labels, "S", 1)).toBe(4);
		expect(letterItem(labels, "s", 4)).toBe(0);
		expect(letterItem(labels, "r", 3)).toBe(3);
		expect(letterItem(labels, "x", 0)).toBe(-1);
		expect(letterItem([], "s", -1)).toBe(-1);
	});

	test("a letter never lands on a line between entries", () => {
		expect(letterItem([null, "Cut", null], "c", 1)).toBe(1);
		expect(letterItem([null, null], "c", -1)).toBe(-1);
	});
});

describe("the window's parts", () => {
	test("each side and the bottom panel has its entry in View (including Appearance submenu), and the layout can be put back", () => {
		for (const command of ["toggle-sidebar", "toggle-panel", "toggle-right-panel", "reset-layout"])
			expect(leaves("View").some((entry) => "command" in entry && entry.command === command)).toBe(true);
	});

	test("a file's name can be copied from File -> File Actions, beside its paths", () => {
		const copySub = entries("File").find((e) => isBarSubmenu(e) && e.label === "File Actions");
		expect(copySub).toBeDefined();
		const labels = isBarSubmenu(copySub!) ? copySub.entries.map((entry) => (entry === "separator" ? "" : entry.label)) : [];
		expect(labels.indexOf("Copy file name")).toBe(labels.indexOf("Copy path in the project") + 1);
		expect(missing(named("File", "Copy file name"), { folder: true, file: false, text: false })).toBe("Open a file first");
	});
});

describe("a right-click on a text box", () => {
	const box = { selected: true, editable: true, filled: true, canPaste: true };
	test("offers the box's own four, in the order they are everywhere", () => {
		expect(boxMenu(box)).toEqual(["cut", "copy", "paste", "selectAll"]);
	});

	test("offers nothing to cut or copy with nothing selected", () => {
		expect(boxMenu({ ...box, selected: false })).toEqual(["paste", "selectAll"]);
	});

	test("offers no paste where the window may not read the clipboard", () => {
		expect(boxMenu({ ...box, canPaste: false })).toEqual(["cut", "copy", "selectAll"]);
	});

	test("a box that cannot be typed in is only copied from", () => {
		expect(boxMenu({ ...box, editable: false })).toEqual(["copy", "selectAll"]);
	});

	test("an empty box that cannot be pasted into has no menu at all", () => {
		expect(boxMenu({ selected: false, editable: true, filled: false, canPaste: false })).toEqual([]);
	});
});

describe("a menu asked for by its key", () => {
	test("is one whose key was pressed after the last press of the pointer, a moment ago", () => {
		expect(askedByKey(5000, 3000, 5010)).toBe(true);
		// No pointer was ever pressed.
		expect(askedByKey(5000, 0, 5200)).toBe(true);
	});

	test("a click is not: the pointer was pressed last, whatever button the event says", () => {
		// The key was pressed a moment before it: that alone does not make the menu the key's.
		expect(askedByKey(4800, 5000, 5010)).toBe(false);
		expect(askedByKey(4999, 5000, 5010)).toBe(false);
		expect([askedByKey(5000, 5000, 5010), askedByKey(5001, 5000, 5010)]).toEqual([true, true]);
		// The key was never pressed.
		expect(askedByKey(0, 5000, 5010)).toBe(false);
		expect(askedByKey(0, 0, 10)).toBe(false);
	});

	test("a key pressed long ago does not make a later menu the key's", () => {
		expect(askedByKey(1000, 0, 9000)).toBe(false);
		expect([askedByKey(1000, 0, 2000), askedByKey(1000, 0, 2001)]).toEqual([true, false]);
	});
});

describe("cascading submenus and Run menu integration", () => {
	test("MenuBar.tsx wires cascading submenus with placeSubmenu clamping, hover intent, keyboard navigation, and debug command guards", () => {
		const src = readFileSync(join(import.meta.dir, "../src/view/MenuBar.tsx"), "utf8");
		expect(src).toContain("placeSubmenu(");
		expect(src).toContain('class="menu-pop menubar-submenu"');
		expect(src).toContain("data-menubar-depth");
		expect(src).toContain('aria-haspopup="menu"');
		expect(src).toContain("clearTimers()");
		expect(src).toContain("debugCommandWhy(");
		expect(src).toContain("ACTIVE_DEBUG_KEY_HINTS");
	});

	test("Settings.tsx supports deep-linking directly to the Debugger & Runner category", () => {
		const settingsSrc = readFileSync(join(import.meta.dir, "../src/view/Settings.tsx"), "utf8");
		expect(settingsSrc).toContain('trimmed.toLowerCase() === "debug"');
		expect(settingsSrc).toContain('setActiveCategory("debug")');
	});

	test("File menu places Open Recent submenu right under Open folder… with dynamic wiring", () => {
		const fileEntries = entries("File");
		const openFolderIdx = fileEntries.findIndex((e) => e !== "separator" && e.label === "Open folder…");
		const openRecent = fileEntries[openFolderIdx + 1];
		expect(openRecent).toBeDefined();
		expect(isBarSubmenu(openRecent!) && openRecent.label === "Open Recent" && openRecent.dynamic === "open-recent").toBe(true);
		const recentCmds = isBarSubmenu(openRecent!) ? flattenBarEntries(openRecent.entries).flatMap((e) => ("command" in e ? [e.command] : [])) : [];
		expect(recentCmds).toEqual(["reopen-tab", "open-recent", "clear-recent"]);

		const menuBarSrc = readFileSync(join(import.meta.dir, "../src/view/MenuBar.tsx"), "utf8");
		expect(menuBarSrc).toContain("buildOpenRecentEntries(");
		expect(menuBarSrc).toContain("refreshRecentFolders(");
	});
});

describe("Open Recent pure path helpers", () => {
	test("mergeRecentPath moves items to the front, deduplicates, ignores empty strings, and enforces limit", () => {
		const folded = (p: string) => p.toLowerCase();
		expect(mergeRecentPath(["/a/one.ssl", "/a/two.ssl"], "/a/TWO.ssl", 10, folded)).toEqual(["/a/TWO.ssl", "/a/one.ssl"]);
		expect(mergeRecentPath(["/a/1", "/a/2", "/a/3"], "/a/4", 3)).toEqual(["/a/4", "/a/1", "/a/2"]);
		expect(mergeRecentPath(["/a/1"], "   ", 5)).toEqual(["/a/1"]);
	});

	test("applyRecentPathRename and applyRecentPathDelete keep MRU lists in sync with file mutations", () => {
		const list = ["/ws/src/a.ssl", "/ws/src/b.ssl", "/ws/docs/note.md"];
		expect(applyRecentPathRename(list, (p) => (p === "/ws/src/a.ssl" ? "/ws/src/b.ssl" : p))).toEqual(["/ws/src/b.ssl", "/ws/docs/note.md"]);
		expect(applyRecentPathDelete(list, (p) => p.startsWith("/ws/src/"))).toEqual(["/ws/docs/note.md"]);
	});

	test("compactRecentPath and label formatters keep folder and file hints concise", () => {
		expect(compactRecentPath("/home/alex/projects/due-dates")).toBe("~/projects/due-dates");
		expect(compactRecentPath("C:\\Users\\alex\\work\\starlims")).toBe("~/work/starlims");
		expect(compactRecentPath("/home/alex/very/deep/nested/workspace/folder/name", 28)).toContain("…/");
		expect(formatRecentFolderItem("/home/alex/projects/due-dates")).toEqual({
			label: "due-dates",
			hint: "~/projects",
		});
		expect(formatRecentFileItem("/ws/src/DueDates/Availability.ssl", "/ws")).toEqual({
			label: "Availability.ssl",
			hint: "src/DueDates",
		});
		expect(formatRecentFileItem("/ws/README.md", "/ws")).toEqual({
			label: "README.md",
			hint: "",
		});
	});
});
