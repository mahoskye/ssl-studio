// A command is looked for under the name it has in VS Code. That name has to put our command first, whatever ours is
// called and whatever was used before it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush } from "solid-js";
import { connectTestRpc, disconnectTestRpc, setState, state } from "./viewWithFakeServer";
import type { Command } from "../src/view/commands";
import { filterCommands, orderCommands } from "../src/view/quickRank";
import { EDITOR_COMMANDS } from "../src/shared/editorKeymap";

const { commands, runCommand } = await import("../src/view/commands");
const { createPickerState } = await import("../src/view/QuickPick");

beforeAll(() => connectTestRpc());
afterAll(() => disconnectTestRpc());

let used: string[] = [];
beforeEach(() => (used = []));
const named = new Set(commands.map((c) => c.label.toLowerCase()));
/** The app's commands, and beside them the text editor's that the app has none of its own for. */
const listed: Command[] = [...commands, ...EDITOR_COMMANDS.filter((c) => c.id !== "editor.action.gotoLine" && !named.has(c.label.toLowerCase())).map((c) => ({ ...c, run: () => {} }))];
/** The ids the palette lists for what is typed, best first. */
const found = (typed: string) => filterCommands(typed, orderCommands(listed, used).list).map((c) => c.id);

describe("a command is found under the name VS Code gives it", () => {
	// As VS Code's own command list writes them.
	const VS_CODE: [string, string][] = [
		["File: New File...", "new-file"],
		["File: New Untitled Text File", "new-untitled"],
		["File: New Folder...", "new-folder"],
		["File: New Window", "new-window"],
		["File: Open Folder...", "open-folder"],
		["File: Open File...", "quick-open"],
		["File: Save", "save"],
		["File: Save As...", "save-as"],
		["File: Save All", "save-all"],
		["File: Save All Files", "save-all"],
		["File: Revert File", "revert"],
		["File: Copy Path of Active File", "copy-path"],
		["File: Copy Relative Path of Active File", "copy-relative-path"],
		["File: Reveal Active File in Explorer View", "show-in-explorer"],
		["Workspaces: Close Workspace", "close-workspace"],
		["Go to File...", "quick-open"],
		["Go to Symbol in Editor...", "quick-outline"],
		["Go to Symbol in Workspace...", "symbols"],
		["Go to Line/Column...", "go-to-line"],
		["View: Close Editor", "close"],
		["View: Close Other Editors in Group", "close-others"],
		["View: Close Editors to the Right in Group", "close-right"],
		["View: Close All Editors", "close-all"],
		["View: Keep Editor", "keep-tab"],
		["View: Pin Editor", "pin-tab"],
		["View: Unpin Editor", "pin-tab"],
		["View: Reopen Closed Editor", "reopen-tab"],
		["View: Open Next Editor", "next-tab"],
		["View: Open Previous Editor", "previous-tab"],
		["View: Move Editor Left", "move-tab-left"],
		["View: Move Editor Right", "move-tab-right"],
		["View: Move Editor into Next Group", "move-tab-across"],
		["View: Split Editor", "split"],
		["View: Toggle Word Wrap", "word-wrap"],
		["View: Focus Active Editor Group", "focus-editor"],
		["View: Focus into Primary Side Bar", "focus-side-panel"],
		["View: Toggle Primary Side Bar Visibility", "toggle-sidebar"],
		["View: Toggle Secondary Side Bar Visibility", "toggle-right-panel"],
		["View: Toggle Panel Visibility", "toggle-panel"],
		["View: Toggle Maximized Panel", "toggle-panel-maximize"],
		["View: Reset View Locations", "reset-layout"],
		["View: Toggle Menu Bar", "toggle-menu-bar"],
		["View: Zoom In", "zoom-in"],
		["View: Zoom Out", "zoom-out"],
		["View: Reset Zoom", "zoom-reset"],
		["View: Show Explorer", "explorer"],
		["View: Show Search", "search"],
		["View: Show Source Control", "git"],
		["View: Show Run and Debug", "debug-panel"],
		["View: Toggle Problems", "problems"],
		["View: Toggle Output", "output"],
		["Search: Find in Files", "search"],
		["Search: Replace in Files", "replace-in-files"],
		["Markdown: Open Preview", "toggle-markdown-mode"],
		["Markdown: Open Preview to the Side", "split-markdown-read"],
		// Tables in a document go by the names they have in Obsidian.
		["Table: Add row before", "md-table-row-above"],
		["Table: Add row after", "md-table-row-below"],
		["Table: Add column after", "md-table-col-right"],
		["Table: Delete row", "md-table-row-del"],
		["Table: Sort by column (A to Z)", "md-table-sort-asc"],
		["Git: Checkout to...", "git-switch-branch"],
		["Git: Checkout to (Detached)...", "git-checkout-at"],
		["Git: Unstage All Changes", "git-unstage-all"],
		["Git: Cherry Pick...", "git-cherry-pick"],
		["Git: Merge...", "git-merge-branch"],
		["Git: Push", "git-push"],
		["Git: Publish Branch...", "git-push"],
		["Git: Push Tags", "git-push-tag"],
		["Git: Commit Staged", "git-commit"],
		["Git: Commit (Amend)", "git-amend"],
		["Git: Stash", "git-stash"],
		["Git: Pop Latest Stash", "git-stash-pop"],
		["Git: Apply Stash...", "git-stash"],
		["Merge Conflict: Next Conflict", "git-next-conflict"],
		["Merge Conflict: Accept All Incoming", "git-accept-all-incoming"],
		["Debug: Start Debugging", "debug-run"],
		["Debug: Start Without Debugging", "debug-run"],
		["Debug: Stop", "debug-stop"],
		["Terminal: Focus Find", "terminal-find"],
		["Notifications: Show Notifications", "show-notifications"],
		["Preferences: Open Settings (UI)", "settings"],
		["Preferences: Open User Settings", "settings"],
		["Preferences: Open User Settings (JSON)", "settings-json"],
		["Preferences: Open Keyboard Shortcuts", "keyboard-shortcuts"],
		["Preferences: Color Theme", "color-theme"],
		["Help: About", "about"],
	];

	test("the name typed as VS Code writes it puts our command first, with its group, without the colon, and without the group", () => {
		const elsewhere: string[] = [];
		for (const [name, id] of VS_CODE) {
			for (const typed of [name, name.replace("...", ""), name.replace(": ", " "), name.replace(/^[^:]+: /, "").toLowerCase()]) {
				const first = found(typed)[0];
				if (first !== id) elsewhere.push(`${typed}: ${first ?? "nothing"}, not ${id}`);
			}
		}
		expect(elsewhere).toEqual([]);
	});

	test("the first word of a name is enough where only one command has it", () => {
		expect(found("blame")).toEqual(["git-blame-line"]);
		expect(found("row below")[0]).toBe("md-table-row-below");
		// A branch is gone to more often than a commit.
		expect([found("checkout")[0], found("Checkout to")[0]]).toEqual(["git-switch-branch", "git-switch-branch"]);
	});
});

test("a command's name typed out never puts another command in front, whatever was used last", () => {
	const elsewhere: string[] = [];
	for (const command of listed) {
		// The worst that can have been used: every other command after this one.
		const last = [...listed.filter((c) => c !== command), command];
		for (const name of [command.label, ...(command.names ?? [])]) {
			for (const typed of [name, name.replace(/…$/, "..."), name.replace(/…$/, "")]) {
				const first = filterCommands(typed, last)[0]?.id;
				if (first !== command.id) elsewhere.push(`${typed}: ${first ?? "nothing"}, not ${command.id}`);
			}
		}
	}
	expect(elsewhere).toEqual([]);
});

test("no two commands go by the same name, and none by the name of one of the text editor's", () => {
	const plain = (name: string) => name.toLowerCase().replace(/…$/, "");
	const of = new Map<string, string>();
	const twice: string[] = [];
	for (const { id, label, names = [] } of listed) {
		for (const name of [label, ...names].map(plain)) {
			if ((of.get(name) ?? id) !== id) twice.push(`${name}: ${of.get(name)} and ${id}`);
			of.set(name, id);
		}
	}
	expect(twice).toEqual([]);
});

test("the names the commands had before are still found, each before all others", () => {
	const before: [string, string][] = [
		["Open folder", "open-folder"],
		["File: Close Workspace", "close-workspace"],
		["Go to symbol in file", "quick-outline"],
		["Go to symbol", "symbols"],
		["Go to line", "go-to-line"],
		["New untitled file", "new-untitled"],
		["Save as", "save-as"],
		["Save all", "save-all"],
		["Close tab", "close"],
		["Close other tabs", "close-others"],
		["Close tabs to the right", "close-right"],
		["Close all tabs", "close-all"],
		["Keep tab open", "keep-tab"],
		["Reopen closed tab", "reopen-tab"],
		["Go to the tab used before", "recent-tab"],
		["Go back through the tabs used", "recent-tab-back"],
		["Next tab", "next-tab"],
		["Previous tab", "previous-tab"],
		["Move tab left", "move-tab-left"],
		["Move tab right", "move-tab-right"],
		["Copy path", "copy-path"],
		["Copy path in the project", "copy-relative-path"],
		["Focus editor", "focus-editor"],
		["Focus side panel", "focus-side-panel"],
		["Explorer: Reveal active file in Explorer", "show-in-explorer"],
		["Git: Next Conflict", "git-next-conflict"],
		["Git: Accept All Both", "git-accept-all-both"],
		["Toggle side bar", "toggle-sidebar"],
		["Toggle bottom panel", "toggle-panel"],
		["Toggle right panel", "toggle-right-panel"],
		["Open settings", "settings"],
		["Show keyboard shortcuts", "keyboard-shortcuts"],
	];
	expect(before.filter(([name, id]) => found(name)[0] !== id).map(([name, id]) => `${name}: ${found(name)[0]}, not ${id}`)).toEqual([]);
});

test("a document is saved as a Word file by the words that somebody else's program has for it", () => {
	for (const typed of ["export to word", "Save as Word", "export as word"]) expect([typed, found(typed)[0]]).toEqual([typed, "export-docx"]);
	// Its words are not in the way of those for saving.
	expect(found("save as")[0]).toBe("save-as");
});

test("what was used last is still first where the name was not typed out", () => {
	expect(found("git: st")[0]).toBe("git-stage-all");
	for (const last of ["git-stash", "git-stage-selected"]) {
		used = [last, "save"];
		expect(found("git: st")[0]).toBe(last);
		expect(found("").slice(0, 2)).toEqual([last, "save"]);
	}
	// Typed out, a name that only VS Code has comes before it.
	expect(found("git stash")[0]).toBe("git-stash");
});

test("the row says which other name was found, and only when its own name does not answer", () => {
	let palette!: ReturnType<typeof createPickerState>;
	const dispose = createRoot((d) => ((palette = createPickerState(() => "commands")), d));
	flush();
	const firstFor = (typed: string) => {
		palette.setText(`>${typed}`);
		flush();
		const { label, note } = palette.items()[0]!;
		return { label, note };
	};
	const says = "Switch to another local Git branch";
	try {
		expect(firstFor("checkout")).toEqual({ label: "Git: Switch Branch…", note: `Git: Checkout to… · ${says}` });
		expect(firstFor("switch branch")).toEqual({ label: "Git: Switch Branch…", note: says });
		// Its second line answers as well, and is on the row already.
		expect(firstFor("another local git branch")).toEqual({ label: "Git: Switch Branch…", note: says });
		// A command that has no second line shows the other name alone.
		expect(firstFor("save all files")).toEqual({ label: "File: Save All", note: "File: Save All Files" });
	} finally {
		dispose();
	}
});

test("a panel below that is asked for has the keyboard, and goes when it is asked for from within", async () => {
	const doc = document as any;
	const before = [doc.querySelector, Object.getOwnPropertyDescriptor(doc, "activeElement")] as const;
	let has = "the text";
	const part = (name: string) => ({ focus: () => void (has = name), closest: (place: string) => place === "section.bottom" });
	const parts: Record<string, any> = { problems: { '[data-rows] [data-row][tabindex="0"]': part("the chosen problem"), "[data-rows]": part("the list") }, output: { ".output": part("the log") }, debug: { '[role="tab"][aria-selected="true"]': part("the grid's tab") } };
	doc.querySelector = (what: string) => (what === "section.bottom > :last-child" ? { querySelector: (each: string) => parts[state.bottomView]?.[each] ?? null } : null);
	Object.defineProperty(doc, "activeElement", { configurable: true, get: () => ({ closest: (place: string) => (has !== "the text" && place === "section.bottom" ? {} : null) }) });
	const asked = async (id: string) => {
		runCommand(id);
		await Bun.sleep(1);
		flush();
		return [state.settings.layout.bottom && state.bottomView, has];
	};
	setState((s) => {
		s.workspace = { root: "/lab", folders: [{ path: "/lab", name: "lab" }] } as any;
		s.settings.layout.bottom = false;
	});
	flush();
	try {
		expect(await asked("problems")).toEqual(["problems", "the chosen problem"]);
		expect(await asked("output")).toEqual(["output", "the log"]);
		expect(await asked("debug-console")).toEqual(["debug", "the grid's tab"]);
		expect((await asked("debug-console"))[0]).toBe(false);
		has = "the text";
		// In sight, but typed in elsewhere: it is gone to, not put away.
		await asked("problems");
		has = "the text";
		expect(await asked("problems")).toEqual(["problems", "the chosen problem"]);
	} finally {
		doc.querySelector = before[0];
		if (before[1]) Object.defineProperty(doc, "activeElement", before[1]);
		else delete doc.activeElement;
	}
});

test("the keyboard shortcuts in Settings are found by the same names", async () => {
	const { shortcutAnswers } = await import("../src/view/Settings");
	const row = (id: string) => ({ ...commands.find((c) => c.id === id)!, context: "Global" as const, keysText: "Ctrl+W" });
	const closeTab = commands.find((c) => c.names?.includes("Close tab"))!;
	expect(closeTab.label).not.toContain("tab");
	expect(["close tab", closeTab.label, "ctrl+w", "global"].map((looked) => shortcutAnswers(row(closeTab.id), looked))).toEqual([true, true, true, true]);
	expect(shortcutAnswers(row(closeTab.id), "new folder")).toBe(false);
});
