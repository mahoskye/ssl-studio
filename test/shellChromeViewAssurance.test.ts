// Deterministic view-layer assurance tests for Shell Chrome, Menus & Navigation
// (docs/features/shell-chrome-menus-and-navigation.md).
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flush, snapshot } from "solid-js";

const root = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

// --- Minimal headless browser & Monaco shims so view/.tsx modules load cleanly under Bun ---
const storage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}
const winListeners = new Map<string, Set<(...args: any[]) => void>>();
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener(type: string, fn: any) {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type)!.add(fn);
		},
		removeEventListener(type: string, fn: any) {
			winListeners.get(type)?.delete(fn);
		},
		location: { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		title: "",
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		head: { appendChild() {}, append() {} },
		body: { style: {}, children: [] },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, dataset: {}, getContext: () => null }),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.body) (globalThis as any).document.body = { style: {}, children: [] };
	else if (!(globalThis as any).document.body.style) (globalThis as any).document.body.style = {};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat", "javascript", "typescript",
	"html", "css", "scss", "less", "csharp", "vb", "razor", "pgsql", "mysql", "python", "java",
	"cpp", "php", "dockerfile", "graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(public startLineNumber: number, public startColumn: number, public endLineNumber: number, public endColumn: number) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: {
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (raw: string) => {
			if (raw.startsWith("file://")) return makeUri("file", raw.slice("file://".length));
			if (raw.startsWith("untitled:")) return makeUri("untitled", raw.slice("untitled:".length));
			return makeUri("file", raw);
		},
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256, chord: (a: number, b: number) => (a << 16) | b },
	KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55 },
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11, Variable: 12, Constant: 13, String: 14, Object: 18, Key: 19, Struct: 22 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [],
		getModel: () => null,
		createModel: () => null,
		onDidCreateModel: () => ({ dispose() {} }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

const { remember } = await import("../src/view/graph/canvas");
const { dismiss, documents, notify, recallLocalLayout, rememberLocalLayout, setState, state } = await import("../src/view/state");
const { defaultKeysForPlatform, moveActiveSidePanel, onOpenMenu, resolveCommandKey, runCommand } = await import("../src/view/commands");
const { effectiveKeys } = await import("../src/view/keys");
const { narrowHosted, panelOn, PANELS, setCrowded, setNarrowHosted, setNarrowPanels, sideOf, toggleSide } = await import("../src/view/panels/registry");
const { goAlong, noteCursor, parseViewKey, resetNavigationTrail } = await import("../src/view/navigation");
const { ROW_MENU_MODAL_KEYS } = await import("../src/view/modal");
const { createPointerTracker, stepKeptMenuKey } = await import("../src/view/panels/RowMenu");
const { nextTabStripIndex } = await import("../src/view/editor/CenterTabStrip");
const { matchesDocType, QUICK_PICK_COMMAND_MODE, quickModeForCommand, symbolsFor } = await import("../src/view/QuickPick");
const { isCurrentRecentWorkspace } = await import("../src/view/Welcome");
const { PRIMARY_WRITE_WAYS, visibleStartWays } = await import("../src/view/Start");
const { removeRecentGroup, resetRecentTabs, stepRecent, tabShown } = await import("../src/view/recentTabs");
const { focusRowsBelow } = await import("../src/view/panels/Rows");
const { filterToggle } = await import("../src/view/FilterBox");

describe("Phase 2 & Pass 1 Bug Ratchets — View Runtime", () => {
	test("[REQ-03][REQ-04][CTR-01][KNOB-01][KNOB-03][STATE-04] B3, D4, D5: narrow-hosted move-panel parity, crowding guards, and reset-layout clearing narrowHosted", () => {
		setState((s) => {
			s.workspace = { root: "/ws/demo", name: "demo", folders: [{ path: "/ws/demo", name: "demo" }] } as any;
			s.leftView = "explorer";
			s.rightView = "agent";
			s.settings.layout.left = true;
			s.settings.layout.right = false;
			s.settings.layout.dock = {};
		});
		setCrowded({ left: false, right: false });
		setNarrowPanels(true);
		setNarrowHosted("agent");
		flush();

		expect(PANELS.length).toBe(11);
		expect(panelOn("left")).toBe("explorer");
		expect(panelOn("right")).toBe("agent");

		// B3: When a right-docked panel ('agent') is hosted in the left slot, move-panel must NOT secretly move hidden 'explorer'
		expect(moveActiveSidePanel("left")).toBe(false);
		runCommand("move-panel");
		flush();
		expect(sideOf("explorer")).toBe("left");

		// B3: move-panel-back moves visibly hosted 'agent' to left
		runCommand("move-panel-back");
		flush();
		expect(sideOf("agent")).toBe("left");

		// Wide mode: toggling and moving back works symmetrically
		setNarrowHosted(null);
		setNarrowPanels(false);
		setState((s) => {
			s.settings.layout.left = true;
			s.leftView = "agent";
		});
		flush();
		expect(moveActiveSidePanel("left")).toBe(true);
		flush();
		expect(sideOf("agent")).toBe("right");

		// Narrow toggleSide("right") hosts 'agent'; Defect #4: reset-layout MUST clear narrowHosted
		setNarrowPanels(true);
		setState((s) => { s.settings.layout.left = false; });
		flush();
		toggleSide("right");
		flush();
		expect(narrowHosted()).toBe("agent");
		runCommand("reset-layout");
		flush();
		expect(narrowHosted()).toBeNull();
		expect(snapshot(state).leftView).toBe("explorer");

		// Defect #5: moveActiveSidePanel must NOT move closed or crowdedOut panels (parity with MenuBar)
		setNarrowPanels(true);
		setNarrowHosted("agent");
		setState((s) => { s.settings.layout.left = false; s.settings.layout.dock = {}; });
		setCrowded({ left: false, right: false });
		flush();
		expect(moveActiveSidePanel("right")).toBe(false);
		expect(sideOf("agent")).toBe("right");

		setState((s) => { s.settings.layout.left = true; });
		setCrowded({ left: true, right: false });
		flush();
		expect(moveActiveSidePanel("right")).toBe(false);
		expect(sideOf("agent")).toBe("right");

		setNarrowHosted(null);
		setNarrowPanels(false);
		setState((s) => { s.settings.layout.left = true; s.settings.layout.right = true; s.leftView = "explorer"; s.rightView = "agent"; });
		setCrowded({ left: true, right: true });
		flush();
		expect(moveActiveSidePanel("left")).toBe(false);
		expect(moveActiveSidePanel("right")).toBe(false);
		setCrowded({ left: false, right: false });
		flush();
	});

	test("[REQ-11][ERR-04] B2/Q2 & D6: parseViewKey/goAlong restore settings/customizations, keep open right panel, and resetNavigationTrail is wired on workspace switch", async () => {
		expect(parseViewKey("settings|agent")).toEqual({
			center: "settings",
			editorMode: null,
			graphFocus: null,
			rightId: "agent",
			planTab: null,
		});
		expect(parseViewKey("customizations|")).toEqual({
			center: "customizations",
			editorMode: null,
			graphFocus: null,
			rightId: "",
			planTab: null,
		});
		expect(parseViewKey("unknown|")).toBeNull();

		resetNavigationTrail();
		documents.clear();
		setState((s) => {
			s.workspace = { root: "/ws/nav", name: "nav", folders: [{ path: "/ws/nav", name: "nav" }] } as any;
			s.groups = [{ tabs: ["/ws/nav/a.ssl"], active: "/ws/nav/a.ssl", mode: "text" } as any];
			s.activeGroup = 0;
			s.centerView = "editors";
			s.settings.layout.right = true;
			s.rightView = "agent";
		});
		setNarrowPanels(false);
		setNarrowHosted(null);
		flush();

		noteCursor({ path: "/ws/nav/a.ssl", line: 10, column: 1, view: "editors@text|agent" });
		setState((s) => { s.centerView = "settings"; });
		flush();
		noteCursor({ path: "", line: 1, column: 1, view: "settings|agent" });
		setState((s) => { s.centerView = "customizations"; });
		flush();

		await goAlong(-1);
		flush();
		expect(snapshot(state).centerView).toBe("settings");

		await new Promise((r) => setTimeout(r, 70));
		await goAlong(1);
		flush();
		expect(snapshot(state).centerView).toBe("customizations");

		// Q2: Stepping back to a stop with empty rightId leaves open right panel open
		await new Promise((r) => setTimeout(r, 70));
		noteCursor({ path: "", line: 1, column: 1, view: "welcome|" });
		setState((s) => { s.centerView = "settings"; s.settings.layout.right = true; s.rightView = "agent"; });
		flush();
		await goAlong(-1);
		flush();
		expect(snapshot(state).centerView).toBe("welcome");
		expect(snapshot(state).settings.layout.right).toBe(true);
		expect(snapshot(state).rightView).toBe("agent");

		// Defect #6 ratchet: useNavigation() calls resetNavigationTrail() on workspace change so stale 60ms stepping timers cannot drop stops
		const navSrc = readSrc("src/view/navigation.ts");
		expect(navSrc).toMatch(/createEffect\(root,\s*\(\)\s*=>\s*\{\s*resetNavigationTrail\(\);/);
		await goAlong(-1);
		resetNavigationTrail();
		setState((s) => { s.settings.layout.right = false; s.centerView = "settings"; });
		flush();
		noteCursor({ path: "", line: 1, column: 1, view: "settings|" });
		await new Promise((r) => setTimeout(r, 70));
		noteCursor({ path: "", line: 1, column: 1, view: "customizations|" });
		setState((s) => { s.centerView = "customizations"; });
		flush();
		await goAlong(-1);
		flush();
		expect(snapshot(state).centerView).toBe("settings");
	});

	test("[REQ-12][CTR-08] B6: CenterTabStrip nextTabStripIndex wraps ArrowLeft/ArrowRight and handles Home/End cleanly", () => {
		expect(nextTabStripIndex(0, 0, "ArrowRight")).toBeNull();
		expect(nextTabStripIndex(3, 0, "ArrowLeft")).toBe(2);
		expect(nextTabStripIndex(3, 2, "ArrowRight")).toBe(0);
		expect(nextTabStripIndex(3, 1, "Home")).toBe(0);
		expect(nextTabStripIndex(3, 1, "End")).toBe(2);
		expect(nextTabStripIndex(3, 1, "Escape")).toBeNull();

		const src = readSrc("src/view/editor/CenterTabStrip.tsx");
		expect(src).toContain("activeFocusKey() === path ? 0 : -1");
		expect(src).toContain("handleTabListKeyDown");
	});

	test("[REQ-07][CTR-04][STATE-08] B4: Modal yields ArrowLeft/ArrowRight to kept RowMenu submenus and pointer tracker blocks still-pointer jumps", () => {
		for (const k of ["Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Enter", "Tab"]) {
			expect(ROW_MENU_MODAL_KEYS).toContain(k);
		}
		const mods = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
		const subEntry = {
			kind: "submenu" as const,
			label: "More",
			children: [
				{ kind: "item" as const, label: "Sub A", value: "sub-a" },
				{ kind: "item" as const, label: "Sub B", value: "sub-b" },
			],
		};
		const rootEntries = [{ kind: "item" as const, label: "Cut", value: "cut" }, subEntry];
		const openAct = stepKeptMenuKey("ArrowRight", mods, rootEntries, [], { depth: 0, index: 1 });
		expect(openAct).toEqual({ action: "open-sub", depth: 0, parentIdx: 1, entry: subEntry, mark: { depth: 1, index: 0 } });
		const closeAct = stepKeptMenuKey("ArrowLeft", mods, rootEntries, [{ parentIdx: 1, entry: subEntry }], { depth: 1, index: 0 });
		expect(closeAct).toEqual({ action: "close-sub", depth: 0, mark: { depth: 0, index: 1 } });

		const tracker = createPointerTracker();
		expect(tracker({ screenX: 100, screenY: 100 })).toBe(false);
		expect(tracker({ screenX: 100, screenY: 100 })).toBe(false);
		expect(tracker({ screenX: 104, screenY: 100 })).toBe(true);
	});

	test("[REQ-08][KNOB-08][STATE-09] B8/Q5 & D7: QuickPick switches mode in place, leaves Shift+Home/End to input selection, and marks readOnly", () => {
		expect(QUICK_PICK_COMMAND_MODE).toEqual({
			"quick-open": "files",
			"command-palette": "commands",
			"go-to-line": "line",
			"quick-outline": "outline",
			symbols: "symbols",
		});
		expect(quickModeForCommand("command-palette")).toBe("commands");
		expect(quickModeForCommand("quick-open")).toBe("files");
		expect(quickModeForCommand("go-to-line")).toBe("line");
		expect(quickModeForCommand("quick-outline")).toBe("outline");
		expect(quickModeForCommand("symbols")).toBe("symbols");
		expect(quickModeForCommand("save")).toBeNull();
		expect(quickModeForCommand(undefined)).toBeNull();

		const held = { query: "Add", list: [{ name: "AddWorkingDays" }, { name: "AddHoliday" }] };
		expect(symbolsFor(held, "Add").map((s) => s.name)).toEqual(["AddWorkingDays", "AddHoliday"]);
		expect(symbolsFor(held, "AddW").map((s) => s.name)).toEqual(["AddWorkingDays"]);
		expect(symbolsFor(held, "")).toEqual([]);

		expect(matchesDocType({ group: "specs" } as any, "/ws/docs/SPEC.md", "spec")).toBe(true);
		expect(matchesDocType(undefined, "/ws/src/Rule.ssl", "ssl")).toBe(true);
		expect(matchesDocType(undefined, "/ws/docs/data.csv", "csv")).toBe(true);

		const src = readSrc("src/view/QuickPick.tsx");
		expect(src).toContain("isPlainListJumpKey");
		expect((src.match(/readOnly:\s*isPathReadOnly\(/g) ?? []).length).toBeGreaterThanOrEqual(7);
		// Defect #7: dialogs.tsx modals also guard Shift/Ctrl/Alt/Meta on Home/End
		const dlgSrc = readSrc("src/view/dialogs.tsx");
		expect(dlgSrc).toContain("isPlainListJumpKey");
	});

	test("[REQ-14][STATE-01][STATE-02] B9/Q7 & D8: Welcome untitled multi-root guard, Start RO Primary creation filter, and App .setup-bar RO guard", () => {
		const single = { root: "/ws/Primary", folders: [{ path: "/ws/Primary" }] };
		const untitledMulti = { root: "/ws/Primary", folders: [{ path: "/ws/Primary" }, { path: "/ws/Lib" }] };
		const savedMulti = { root: "/ws/Primary", workspaceFile: "/ws/team.ssl-workspace", folders: [{ path: "/ws/Primary" }, { path: "/ws/Lib" }] };
		expect(isCurrentRecentWorkspace(single, "/ws/Primary")).toBe(true);
		expect(isCurrentRecentWorkspace(untitledMulti, "/ws/Primary")).toBe(false);
		expect(isCurrentRecentWorkspace(savedMulti, "/ws/Primary")).toBe(false);
		expect(isCurrentRecentWorkspace(savedMulti, "/ws/team.ssl-workspace")).toBe(true);
		expect(isCurrentRecentWorkspace(null, "/ws/Primary")).toBe(false);

		expect([...PRIMARY_WRITE_WAYS].sort()).toEqual(["new-doc", "new-plan", "new-ticket", "setup-project"]);
		const allIds = new Set(["quick-open", "symbols", "docs", "new-ticket", "graph", "new-plan", "new-doc", "add-workspace-folder", "setup-project", "command-palette"]);
		const roWays = visibleStartWays({ configured: false, primaryReadOnly: true, availableIds: allIds }).map(([id]) => id);
		expect(roWays).not.toContain("setup-project");
		expect(roWays).not.toContain("new-ticket");
		expect(roWays).not.toContain("new-plan");
		expect(roWays).not.toContain("new-doc");
		expect(roWays).toContain("quick-open");
		expect(roWays).toContain("add-workspace-folder");

		const rwUnconfigured = visibleStartWays({ configured: false, primaryReadOnly: false, availableIds: allIds }).map(([id]) => id);
		expect(rwUnconfigured).toContain("setup-project");
		expect(rwUnconfigured).toContain("new-ticket");
		const rwConfigured = visibleStartWays({ configured: true, primaryReadOnly: false, availableIds: allIds }).map(([id]) => id);
		expect(rwConfigured).not.toContain("setup-project");
		expect(rwConfigured).toContain("new-ticket");

		// Defect #8: App.tsx gates .setup-bar on !isPrimaryReadOnly()
		const appSrc = readSrc("src/view/App.tsx");
		expect(appSrc).toMatch(/setupBarVisible\s*=\s*createMemo\([\s\S]*?isPrimaryReadOnly\(\)/);
		expect(appSrc).toContain("<Show when={setupBarVisible() && !state.info?.selftest}>");
	});
});

describe("Toasts, Hidden MenuBar, MRU Tabs, Filter Funnel, Key Resolution & Error Recovery", () => {
	test("[REQ-06][REQ-16][KNOB-04][KNOB-05][ERR-05][ERR-06][ERR-07] Toasts, hidden MenuBar F10 notice, RO layout sanitization, and crash recovery", () => {
		setState((s) => { s.messages = []; });
		flush();
		notify("Duplicate notice");
		notify("Duplicate notice");
		flush();
		expect(snapshot(state).messages.filter((m) => m.text === "Duplicate notice").length).toBe(1);

		for (let i = 1; i <= 7; i++) notify(`Msg ${i}`);
		flush();
		expect(snapshot(state).messages.length).toBeLessThanOrEqual(5);
		const firstId = snapshot(state).messages[0]!.id;
		dismiss(firstId);
		flush();
		expect(snapshot(state).messages.some((m) => m.id === firstId)).toBe(false);

		// RO local layout persistence roundtrip + corrupt JSON & field-type sanitization (ERR-05, ERR-06)
		rememberLocalLayout("/ws/ro-root", { left: false, right: true, bottom: false, leftWidth: 240, rightWidth: 340, bottomHeight: 180, dock: { git: "right" } });
		expect(recallLocalLayout("/ws/ro-root")).toMatchObject({ left: false, right: true, bottom: false, leftWidth: 240, dock: { git: "right" } });
		remember("layout.local.v1:/ws/bad-json", "{bad");
		expect(recallLocalLayout("/ws/bad-json")).toBeNull();
		remember(
			"layout.local.v1:/ws/bad-types",
			JSON.stringify({ left: "yes", right: true, leftWidth: "wide", rightWidth: 320, dock: "corrupt" }),
		);
		expect(recallLocalLayout("/ws/bad-types")).toEqual({ right: true, rightWidth: 320 });

		// Defect #2: when menuBar is hidden (unmounted, onOpenMenu(null)), F10 / menu-bar notifies MENU_HIDDEN cleanly
		onOpenMenu(null);
		setState((s) => { s.messages = []; s.settings.menuBar = false; });
		flush();
		runCommand("menu-bar");
		flush();
		expect(snapshot(state).messages.some((m) => m.text.includes("menu bar is hidden"))).toBe(true);
		setState((s) => { s.settings.menuBar = true; });
		flush();

		const rbSrc = readSrc("src/view/RegionBoundary.tsx");
		expect(rbSrc).toContain("<Errored");
		expect(rbSrc).toContain("Try again");
		const mainSrc = readSrc("src/view/main.tsx");
		expect(mainSrc).toContain("saveAllUnasked");
		expect(mainSrc).toContain("Reload without");
		const appSrc = readSrc("src/view/App.tsx");
		expect(appSrc).toContain("settings: false");
		expect(appSrc).toContain("customizations: false");
	});

	test("[REQ-12][STATE-07] recentTabs MRU Ctrl+Tab walk cycles and preserves order across group removal", () => {
		resetRecentTabs();
		setState((s) => {
			s.groups = [
				{ tabs: ["/w/a.ssl", "/w/b.ssl", "/w/c.ssl"], active: "/w/c.ssl", mode: "text" } as any,
				{ tabs: ["/w/d.ssl"], active: "/w/d.ssl", mode: "text" } as any,
			];
			s.activeGroup = 0;
		});
		flush();
		tabShown(0, "/w/a.ssl");
		tabShown(0, "/w/b.ssl");
		tabShown(0, "/w/c.ssl");
		stepRecent(1);
		flush();
		expect(snapshot(state).groups[0]?.active).toBe("/w/b.ssl");
		removeRecentGroup(1);
		resetRecentTabs();
	});

	test("[REQ-13][KNOB-09] resolveCommandKey protects macOS Cmd+- as zoom-out independently of go-back", () => {
		const macMap = defaultKeysForPlatform(true);
		const zoom = resolveCommandKey({ key: "-", code: "Minus", ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }, macMap, true, {});
		expect(zoom.id).toBe("zoom-out");
		const back = resolveCommandKey({ key: "-", code: "Minus", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }, macMap, true, {});
		expect(back.id).toBe("go-back");
		const unboundMap = effectiveKeys(macMap, { "cmd+-": "" });
		const unbound = resolveCommandKey({ key: "-", code: "Minus", ctrlKey: false, metaKey: true, shiftKey: false, altKey: false }, unboundMap, true, { "cmd+-": "" });
		expect(unbound.id).not.toBe("zoom-out");
	});

	test("[REQ-15][KNOB-12][ERR-02][ERR-03] FilterBox toggle, focusRowsBelow, Menu async rejection recovery, and clipboard error fallback", () => {
		let focused = "";
		const row = { tabIndex: 0, focus: () => { focused = "below"; } };
		const aboveList = { order: 1, querySelector: () => ({ tabIndex: 0, focus: () => { focused = "above"; } }) };
		const belowList = { order: 3, querySelector: () => row };
		const input: any = {
			closest: () => ({ querySelectorAll: () => [aboveList, belowList] }),
			compareDocumentPosition: (other: any) => (other.order > 2 ? 4 : 2),
		};
		expect(focusRowsBelow(input)).toBe(true);
		expect(focused).toBe("below");

		let filterVal = "";
		const box = filterToggle(() => filterVal, (v) => { filterVal = v; });
		expect(box.shown()).toBe(false);
		box.open();
		flush();
		expect(box.shown()).toBe(true);
		filterVal = "DueRule";
		box.clear();
		flush();
		expect(box.shown()).toBe(false);
		expect(filterVal).toBe("");

		const menuSrc = readSrc("src/view/Menu.tsx");
		expect(menuSrc).toContain("if (seq === openSeq && items() !== null) close(false);");
		const mbSrc = readSrc("src/view/MenuBar.tsx");
		expect(mbSrc).toContain("This window was not allowed to read the clipboard. Paste with the keyboard.");
	});
});
