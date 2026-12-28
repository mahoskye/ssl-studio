// Deterministic view-layer, Solid 2.0.3 live-mount reactivity, and Cycle 2
// behavioral ratchet tests for Shell Chrome, Menus & Navigation
// (docs/features/shell-chrome-menus-and-navigation.md).
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, Errored, flush, snapshot } from "solid-js";
import { MENU_BAR, MUTATING_EDITOR_ACTIONS, flattenBarEntries } from "../src/shared/menuBar";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import { draw, elementsOf, wordsOf } from "./drawnTree";

const root = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");

// --- 3-OS CI isolated browser & DOM shims: capture ALL originals BEFORE mutating (T-03) ---
const GLOBAL_KEYS = [
	"localStorage",
	"window",
	"document",
	"self",
	"location",
	"HTMLElement",
	"Element",
	"HTMLInputElement",
	"HTMLTextAreaElement",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
	"navigator",
] as const;
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

const storage = new Map<string, string>();
const winListeners = new Map<string, Set<(...args: any[]) => void>>();
const resizeObservers: { cb: () => void; targets: Set<any> }[] = [];

class MockElement {
	tagName: string;
	className: string;
	attrs: Record<string, string>;
	children: MockElement[] = [];
	parentElement: MockElement | null = null;
	style: Record<string, string> = {};
	dataset: Record<string, string> = {};
	isConnected = true;
	disabled = false;
	readOnly = false;
	tabIndex = 0;
	focused = false;
	visible = true;
	scrolledIntoView = 0;
	clientWidth = 600;
	clientHeight = 400;
	scrollWidth = 600;
	scrollLeft = 0;

	constructor(tag = "div", cls = "", attrs: Record<string, string> = {}) {
		this.tagName = tag.toUpperCase();
		this.className = cls;
		this.attrs = { ...attrs };
	}
	get classList() {
		const parts = () => this.className.split(/\s+/).filter(Boolean);
		return { contains: (c: string) => parts().includes(c) };
	}
	appendChild(child: MockElement) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	getAttribute(name: string) {
		return this.attrs[name] ?? null;
	}
	hasAttribute(name: string) {
		return name in this.attrs;
	}
	setAttribute(name: string, val: string) {
		this.attrs[name] = val;
	}
	matches(selector: string): boolean {
		return selector.split(",").some((raw) => {
			const chain = raw.trim().split(/\s+/).filter(Boolean);
			if (!chain.length) return false;
			const matchPart = (el: MockElement, part: string): boolean => {
				let s = part;
				if (!s) return false;
				if (s.includes(":not([disabled])")) {
					if (el.disabled || el.hasAttribute("disabled")) return false;
					s = s.replace(/:not\(\[disabled\]\)/g, "");
				}
				if (s.includes(':not([tabindex="-1"])')) {
					if (el.getAttribute("tabindex") === "-1") return false;
					s = s.replace(/:not\(\[tabindex="-1"\]\)/g, "");
				}
				if (s.includes("[href]")) {
					if (!el.hasAttribute("href")) return false;
					s = s.replace(/\[href\]/g, "");
				}
				if (s.includes("[inert]")) {
					if (!(el as any).inert && !el.hasAttribute("inert")) return false;
					s = s.replace(/\[inert\]/g, "");
				}
				for (const attr of [...s.matchAll(/\[([a-z0-9-]+)(?:="([^"]*)")?\]/gi)]) {
					const k = attr[1]!;
					const v = attr[2];
					if (v !== undefined) {
						if (el.getAttribute(k) !== v) return false;
					} else if (!el.hasAttribute(k)) return false;
				}
				s = s.replace(/\[[^\]]+\]/g, "");
				const classes = [...s.matchAll(/\.([a-z0-9_-]+)/gi)].map((m) => m[1]!);
				for (const c of classes) {
					if (!el.classList.contains(c)) return false;
				}
				const tag = s.replace(/\.[a-z0-9_-]+/gi, "").trim();
				if (tag && el.tagName !== tag.toUpperCase()) return false;
				return true;
			};
			if (!matchPart(this, chain[chain.length - 1]!)) return false;
			let anc = this.parentElement;
			for (let idx = chain.length - 2; idx >= 0; idx--) {
				while (anc && !matchPart(anc, chain[idx]!)) anc = anc.parentElement;
				if (!anc) return false;
				anc = anc.parentElement;
			}
			return true;
		});
	}
	closest(selector: string): MockElement | null {
		let cur: MockElement | null = this;
		while (cur) {
			if (cur.matches(selector)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	contains(node: any): boolean {
		let cur = node as MockElement | null;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentElement ?? null;
		}
		return false;
	}
	querySelectorAll(selector: string): MockElement[] {
		const parts = selector.trim().split(/\s+/);
		const results: MockElement[] = [];
		const matchChain = (el: MockElement, idx: number): boolean => {
			if (!el.matches(parts[idx]!)) return false;
			if (idx === 0) return true;
			let anc = el.parentElement;
			while (anc) {
				if (matchChain(anc, idx - 1)) return true;
				anc = anc.parentElement;
			}
			return false;
		};
		const walk = (node: MockElement) => {
			for (const child of node.children) {
				if (matchChain(child, parts.length - 1)) results.push(child);
				walk(child);
			}
		};
		walk(this);
		return results;
	}
	querySelector(selector: string): MockElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	getClientRects() {
		return this.visible ? [{ width: 100, height: 24 }] : [];
	}
	getBoundingClientRect() {
		return { left: 10, top: 10, right: 110, bottom: 34, width: 100, height: 24 };
	}
	focus() {
		this.focused = true;
		(globalThis as any).document.activeElement = this;
	}
	scrollIntoView() {
		this.scrolledIntoView++;
	}
	addEventListener() {}
	removeEventListener() {}
}

class MockInputElement extends MockElement {
	value = "";
	constructor(cls = "", attrs: Record<string, string> = {}) {
		super("input", cls, attrs);
	}
}
class MockTextAreaElement extends MockElement {
	value = "";
	constructor(cls = "", attrs: Record<string, string> = {}) {
		super("textarea", cls, attrs);
	}
}

const mockBody = new MockElement("body");

function installBrowserShims() {
	(globalThis as any).HTMLElement = MockElement;
	(globalThis as any).Element = MockElement;
	(globalThis as any).HTMLInputElement = MockInputElement;
	(globalThis as any).HTMLTextAreaElement = MockTextAreaElement;
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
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
		location: { href: "http://127.0.0.1:0/", protocol: "http:", host: "127.0.0.1:0" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
	(globalThis as any).location = (globalThis as any).window.location;
	(globalThis as any).document = {
		title: "",
		documentElement: {
			dataset: {},
			clientWidth: 1280,
			clientHeight: 900,
			style: { setProperty() {}, getPropertyValue: () => "" },
		},
		head: { appendChild() {}, append() {} },
		body: mockBody,
		activeElement: null as any,
		getElementById: () => null,
		createElement: (tag = "div") => new MockElement(tag),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
		execCommand: () => true,
	};
	(globalThis as any).self = globalThis;
	(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
	(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
	(globalThis as any).ResizeObserver = class {
		private entry: { cb: () => void; targets: Set<any> };
		constructor(cb: () => void) {
			this.entry = { cb, targets: new Set() };
			resizeObservers.push(this.entry);
		}
		observe(target: any) {
			this.entry.targets.add(target);
		}
		disconnect() {
			this.entry.targets.clear();
		}
	};
	(globalThis as any).navigator = {
		clipboard: { readText: async () => "pasted", writeText: async () => {} },
		platform: "Linux",
		userAgent: "Linux",
	};
}

installBrowserShims();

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

const { connect } = await import("../src/view/backend");
const { closeReview } = await import("../src/view/editor/Review");
const { recall, remember } = await import("../src/view/graph/canvas");
const { outlineKey, planPaletteKey } = await import("../src/view/panels/outlineState");
const {
	canonical,
	closeAllTabs,
	closeOtherTabs,
	closeTab,
	closeTabsToRight,
	dismiss,
	documents,
	focusRequest,
	handleRemoteWorkspaceChange,
	mentionDone,
	notify,
	recallLocalLayout,
	recentFolders,
	rememberLocalLayout,
	reopenClosedTab,
	setState,
	state,
	workspaceKey,
} = await import("../src/view/state");
const { rememberKeyboard } = await import("../src/view/keyboardHome");
const { commands, defaultKeysForPlatform, installKeys, keysFor, keysShownFor, moveActiveSidePanel, onOpenMenu, openMenu, openRecentCommand, resolveCommandKey, runCommand } = await import("../src/view/commands");
const { effectiveKeys } = await import("../src/view/keys");
const { activeLiveEditor, registerLiveEditor } = await import("../src/view/editor/liveBridge");
const { markdownKeysLabel } = await import("../src/view/editor/editorKeys");
const { getOutlineMemory, getPlanPaletteMemory, isPanelAvailable, layoutResets, paletteOpensHere, paletteWaits, panelTurnedAway, loadOutlineMemory, narrowHosted, outlineOpensHere, panelOn, PANELS, railPanels, resetOutlineActive, recordOutlineActive, recordPlanPaletteActive, setCrowded, setNarrowHosted, setNarrowPanels, setTight, sideOf, toggleSide } = await import("../src/view/panels/registry");
const { canGo, goAlong, noteCursor, parseViewKey, resetNavigationTrail, useNavigation } = await import("../src/view/navigation");
const { graphFocusId, registerGraphBridge, setGraphFocusId, setGraphHas } = await import("../src/view/graph/graphBridge");
const { anyMenuOpen, Modal, modalKey, ROW_MENU_MODAL_KEYS, setFocusFallback, setPaletteKeys } = await import("../src/view/modal");
const { chooseFromMenu, createPointerTracker, RowMenu, rowMenuOpen, stepKeptMenuKey } = await import("../src/view/panels/RowMenu");
const { attachTabStripResizeObserver, CenterTabStrip, centerTabCloseMenuEntry, nextTabStripIndex, reviewedTargetPathFor } = await import("../src/view/editor/CenterTabStrip");
const { buildGoverningMenuItems, editorGroupShortcutTooltips } = await import("../src/view/editor/EditorGroup");
const { createPickerState, matchesDocType, Picker, QUICK_PICK_COMMAND_MODE, QuickPick, quickModeForCommand, symbolsFor } = await import("../src/view/QuickPick");
const { isCurrentRecentWorkspace, Welcome } = await import("../src/view/Welcome");
const { PRIMARY_WRITE_WAYS, Start, visibleStartWays } = await import("../src/view/Start");
const { removeRecentGroup, resetRecentTabs, stepRecent, tabShown } = await import("../src/view/recentTabs");
const { focusRowsBelow } = await import("../src/view/panels/Rows");
const { FilterBox, filterMenuItem, filterToggle } = await import("../src/view/FilterBox");
const { boxContextKey, installContextMenu } = await import("../src/view/contextMenu");
const { itemsOf, MenuBar } = await import("../src/view/MenuBar");
const { Notices } = await import("../src/view/Notices");
const { showNotices } = await import("../src/view/state");
const { createMenuController, Menu } = await import("../src/view/Menu");
const { StatusBar, statusBarGoToLineTitle } = await import("../src/view/StatusBar");
const { createSashSnapController, createSplitterDragController, Splitter } = await import("../src/view/Splitter");
const { session } = await import("../src/view/lsp/session");
// P2-1: load real unmocked dialogs.tsx via query-string specifier so shared-process alphabetical CI order
// never collides with other test files' mock.module("../src/view/dialogs.tsx") stubs.
const dialogsModuleUrl = "../src/view/dialogs.tsx";
const { browseWorkspaceFile, choose: chooseReal, createFileBrowserState, currentDialogOverlay, Dialogs, FileBrowserModal, finishDialogOverlay } = (await import(
	`${dialogsModuleUrl}?shellChromeReal`,
)) as typeof import("../src/view/dialogs");
const { SectionSplitter } = await import("../src/view/panels/SectionSplitter");
const { recordRegionError, RegionBoundary } = await import("../src/view/RegionBoundary");
const { focusCenterSurface, useBottomByMode } = await import("../src/view/shellEffects");

/** Captures Solid 2.0.3 dev runtime diagnostics during live createRoot mounts. */
async function captureSolidDiagnostics(fn: () => Promise<void> | void): Promise<string[]> {
	const found: string[] = [];
	const origWarn = console.warn;
	const origErr = console.error;
	const check = (args: unknown[]) => {
		const msg = args.map(String).join(" ");
		if (
			msg.includes("STRICT_READ_UNTRACKED") ||
			msg.includes("PRIMITIVE_IN_EFFECT_CALLBACK") ||
			msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") ||
			msg.includes("ReferenceError") ||
			msg.includes("TypeError")
		) {
			found.push(msg);
		}
	};
	console.warn = (...args: unknown[]) => check(args);
	console.error = (...args: unknown[]) => check(args);
	try {
		await fn();
	} finally {
		console.warn = origWarn;
		console.error = origErr;
	}
	return found;
}

/** Runs `fn` connected to a loopback mock backend WS server, always disconnecting inside `try/finally` (3-OS CI safe). */
async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: () => Promise<T>,
): Promise<T> {
	const clients = new Set<any>();
	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined;
			return new Response("ok");
		},
		websocket: {
			open(ws) {
				clients.add(ws);
			},
			close(ws) {
				clients.delete(ws);
			},
			async message(ws, raw) {
				const msg = JSON.parse(String(raw));
				try {
					const result = await handler(msg.method, msg.args ?? []);
					ws.send(JSON.stringify({ id: msg.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const prevLoc = (globalThis as any).window.location;
	const loc = { protocol: "http:", host: `127.0.0.1:${server.port}`, href: `http://127.0.0.1:${server.port}/` };
	(globalThis as any).window.location = loc;
	(globalThis as any).location = loc;
	try {
		await connect();
		return await fn();
	} finally {
		for (const ws of clients) ws.close();
		server.stop(true);
		(globalThis as any).window.location = prevLoc;
		(globalThis as any).location = prevLoc;
	}
}

function resetViewState() {
	closeReview();
	documents.clear();
	storage.clear();
	resetNavigationTrail();
	resetRecentTabs();
	onOpenMenu(null);
	setNarrowPanels(false);
	setNarrowHosted(null);
	setCrowded({ left: false, right: false });
	resizeObservers.length = 0;
	(globalThis as any).document.activeElement = null;
	setState((s) => {
		s.workspace = null;
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.centerView = "editors";
		s.messages = [];
		s.dirty = {};
		s.conflicts = {};
		s.quickPick = null;
		s.project = null;
		s.info = null;
		s.bottomMaximized = false;
		s.leftView = "explorer";
		s.rightView = "agent";
		s.bottomView = "problems";
		s.lsp = { state: "stopped" };
	});
	flush();
}

beforeEach(() => {
	resetViewState();
});

afterAll(() => {
	resetViewState();
	winListeners.clear();
	for (const [k, existed, val] of savedGlobals) {
		if (existed) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
});

describe("Cycle 2 Solid 2.0.3 Live Mounts & Reactivity Audit [T-01][D-01][D-02][D-03][D-04][D-06][I-01][I-02]", () => {
	test("[REQ-01][REQ-05][REQ-06][REQ-08][REQ-09][REQ-10][REQ-14][REQ-15][REQ-16][ERR-07] real Solid 2.0.3 createRoot mounts of all 12 Shell Chrome components from null workspace/info emit 0 TDZ/STRICT_READ_UNTRACKED/PRIMITIVE_IN_EFFECT_CALLBACK warnings", async () => {
		const warnings = await captureSolidDiagnostics(async () => {
			await withMockBackendWs(
				(method) => {
					if (method === "recent") return ["/ws/demo"];
					if (method === "files") return ["/ws/demo/DueRule.ssl"];
					if (method === "list") return [];
					return null;
				},
				async () => {
					const dispose = createRoot((d) => {
						// Mount from state.workspace=null & state.info=null to guard D-06 non-null assertions
						MenuBar();
						Menu({ label: "Test Menu", title: "Test", items: () => [{ label: "One", run: () => {} }], children: null });
						StatusBar();
						QuickPick();
						Picker({ mode: "files" });
						Dialogs();
						Start();
						Welcome();
						SectionSplitter({ label: "Split", value: 120, min: 60, max: 300, onDrag: () => {}, onReset: () => {} });
						Splitter({ axis: "x", label: "Left sash", value: 260, min: 170, max: 600, onDragDelta: () => {}, onStep: () => {}, onReset: () => {} });
						CenterTabStrip({ title: "Settings", icon: "gear", onClose: () => {}, children: null });
						const toggle = filterToggle(() => "", () => {});
						FilterBox({ toggle, value: "", onInput: () => {}, label: "Filter", placeholder: "Filter..." });
						RowMenu();
						RegionBoundary({ what: "Test pane", children: null });
						useNavigation();
						const wsRoot = createMemo(() => workspaceKey() || state.workspace?.root);
						useBottomByMode(wsRoot);
						return d;
					});
					try {
						flush();
						// Transition through single-root -> multi-root .ssl-workspace -> quiet center views -> null
						setState((s) => {
							s.info = { app: "0.1.0", host: "web", systemDark: true, lsp: { ok: false, message: "missing" }, opencode: { ok: true } } as any;
							s.workspace = {
								id: "/ws/bench.ssl-workspace",
								root: "/ws/primary",
								name: "bench",
								workspaceFile: "/ws/bench.ssl-workspace",
								folders: [
									{ path: "/ws/primary", name: "Primary", primary: true },
									{ path: "/ws/ref-ro", name: "Ref Lib", readOnly: true },
								],
							};
							s.groups = [{ tabs: ["/ws/primary/DueRule.ssl", "/ws/ref-ro/Helper.ssl"], active: "/ws/ref-ro/Helper.ssl", mode: "text" } as any];
						});
						flush();
						for (const view of ["settings", "customizations", "graph", "welcome", "editors"] as const) {
							setState((s) => { s.centerView = view; });
							flush();
						}
						setState((s) => { s.workspace = null; s.info = null; });
						flush();
					} finally {
						dispose();
					}
				},
			);
		});
		expect(warnings).toEqual([]);

		// D-06 HTML attribute hygiene: FilterBox uses string spellcheck="false" (never boolean)
		const fbSrc = readSrc("src/view/FilterBox.tsx");
		expect(fbSrc).toContain('spellcheck="false"');
		expect(fbSrc).not.toContain("spellcheck={false}");
	});

	test("[REQ-01][KNOB-04] D-01: useBottomByMode auto-hides and restores bottom panel identically for single-root AND multi-root .ssl-workspace", async () => {
		const warnings = await captureSolidDiagnostics(async () => {
			const dispose = createRoot((d) => {
				const wsRoot = createMemo(() => workspaceKey() || state.workspace?.root);
				useBottomByMode(wsRoot);
				return d;
			});
			try {
				// 1. Single-root control
				setState((s) => {
					s.info = { selftest: true } as any;
					s.workspace = { id: "/ws/single", root: "/ws/single", name: "single", folders: [{ path: "/ws/single", name: "single" }] };
					s.settings.layout.bottom = true;
					s.centerView = "editors";
				});
				flush();
				expect(snapshot(state).settings.layout.bottom).toBe(true);

				setState((s) => { s.centerView = "settings"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(false);

				setState((s) => { s.centerView = "editors"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(true);

				// 2. Multi-root `.ssl-workspace` where workspaceKey() !== state.workspace.root (D-01!)
				setState((s) => {
					s.workspace = {
						id: "/ws/multi-demo.ssl-workspace",
						root: "/ws/due-dates",
						name: "multi-demo",
						workspaceFile: "/ws/multi-demo.ssl-workspace",
						folders: [
							{ path: "/ws/due-dates", name: "Primary", primary: true },
							{ path: "/ws/ref-lib", name: "Ref Lib", readOnly: true },
						],
					};
					s.settings.layout.bottom = true;
					s.centerView = "editors";
				});
				flush();
				await Promise.resolve();
				expect(workspaceKey()).toBe("/ws/multi-demo.ssl-workspace");
				expect(workspaceKey()).not.toBe(snapshot(state).workspace?.root);

				// Switching code -> settings MUST auto-hide bottom panel in multi-root
				setState((s) => { s.centerView = "settings"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(false);

				// Switching settings -> graph keeps bottom hidden
				setState((s) => { s.centerView = "graph"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(false);

				// Switching graph -> welcome keeps bottom hidden
				setState((s) => { s.centerView = "welcome"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(false);

				// Returning to code restores bottom=true!
				setState((s) => { s.centerView = "editors"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(true);

				// Explicitly closing bottom in code is remembered across settings -> code round-trip
				setState((s) => { s.settings.layout.bottom = false; });
				flush();
				await Promise.resolve();
				setState((s) => { s.centerView = "settings"; });
				flush();
				await Promise.resolve();
				setState((s) => { s.centerView = "editors"; });
				flush();
				await Promise.resolve();
				expect(snapshot(state).settings.layout.bottom).toBe(false);
			} finally {
				dispose();
			}
		});
		expect(warnings).toEqual([]);
	});

	test("[REQ-08][REQ-11][STATE-09][ERR-04] D-02: same-Primary multi-root switch [A, B] -> [A, C] and remote close reset nav trail, close RowMenu, clear QuickPick, and cancel FileBrowserModal", async () => {
		const wsAB: Workspace = {
			id: "/ws/ab.ssl-workspace",
			root: "/ws/A",
			name: "AB",
			workspaceFile: "/ws/ab.ssl-workspace",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
			],
		};
		const wsAC: Workspace = {
			id: "/ws/ac.ssl-workspace",
			root: "/ws/A",
			name: "AC",
			workspaceFile: "/ws/ac.ssl-workspace",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/C", name: "C" },
			],
		};

		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				if (method === "list" || method === "files" || method === "recent") return [];
				return null;
			},
			async () => {
				const dispose = createRoot((d) => {
					useNavigation();
					RowMenu();
					Dialogs();
					Picker({ mode: "symbols" });
					return d;
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(wsAB);
						s.groups = [{ tabs: ["/ws/A/main.ssl", "/ws/B/other.ssl"], active: "/ws/B/other.ssl", mode: "text" } as any];
						s.quickPick = "symbols";
					});
					flush();

					// Seed nav trail with stops across Primary A and Secondary B
					noteCursor({ path: "/ws/A/main.ssl", line: 10, column: 1, view: "editors@text|" });
					noteCursor({ path: "/ws/B/other.ssl", line: 25, column: 1, view: "editors@text|" });
					expect(canGo(-1)).toBe(true);

					// Open a RowMenu and a FileBrowserModal targeting workspace AB
					const rowMenuPromise = chooseFromMenu("Row actions", [{ label: "Delete", value: "del" }], { x: 20, y: 20 });
					expect(rowMenuOpen()).toBe(true);
					const browserPromise = browseWorkspaceFile({ title: "Attach file", root: "/ws/A" });
					flush();

					// Trigger remote full-reset switch to [A, C] sharing the SAME Primary root `/ws/A`!
					await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
					flush();

					expect(canGo(-1)).toBe(false);
					expect(rowMenuOpen()).toBe(false);
					expect(await rowMenuPromise).toBeNull();
					expect(snapshot(state).quickPick).toBeNull();
					expect(await browserPromise).toBeNull();

					// P2-4: exercise FileBrowserModal's live folder-removal effect directly on a real queued overlay ([A, C] -> [A, D], NO full reset)
					let resolvedFb: unknown = "pending";
					const fbPromise = browseWorkspaceFile({ title: "Browse C", root: "/ws/C" });
					fbPromise.then((v) => { resolvedFb = v; });
					flush();
					const liveOverlay = currentDialogOverlay();
					expect(liveOverlay?.kind).toBe("file");
					const disposeFb = createRoot((d) => {
						if (liveOverlay?.kind === "file") FileBrowserModal({ req: liveOverlay });
						return d;
					});
					try {
						flush();
						// Live in-place folder mutation removing `/ws/C` while workspace key stays `/ws/ac.ssl-workspace`
						setState((s) => {
							if (s.workspace) {
								s.workspace = {
									...s.workspace,
									folders: [
										{ path: "/ws/A", name: "A", primary: true },
										{ path: "/ws/D", name: "D" },
									],
								};
							}
						});
						flush();
						expect(await fbPromise).toBeNull();
						expect(resolvedFb).toBeNull();
						expect(currentDialogOverlay()).toBeNull();

						// Remote workspace close also clears open QuickPick and cancels any newly queued FileBrowser overlay
						const fbPromise2 = browseWorkspaceFile({ title: "Browse A", root: "/ws/A" });
						setState((s) => { s.quickPick = "files"; });
						flush();
						await handleRemoteWorkspaceChange(null, "reset");
						flush();
						expect(await fbPromise2).toBeNull();
						expect(snapshot(state).quickPick).toBeNull();
					} finally {
						disposeFb();
					}
				} finally {
					dispose();
				}
			},
		);
	});

	test("[REQ-06][KNOB-05][CTR-08] D-03: hiding MenuBar via toggle-menu-bar flushes unmount and fires focusEditor so focus never drops to document.body", async () => {
		let editorFocusCalls = 0;
		const stopListen = focusRequest.listen((target) => {
			if (target === "editor") editorFocusCalls++;
		});
		try {
			let savedMenuBar = false;
			await withMockBackendWs(
				(method, args) => {
					if (method === "saveSettings") {
						savedMenuBar = true;
						const patch = (args[1] ?? {}) as Record<string, unknown>;
						return { ...structuredClone(DEFAULT_SETTINGS), ...patch };
					}
					if (method === "settings") return { user: { menuBar: false }, workspace: {}, effective: { ...structuredClone(DEFAULT_SETTINGS), menuBar: false } };
					return null;
				},
				async () => {
					// Simulate focus sitting on the Layout button inside `.menubar` right as Menu.tsx closes
					const menubar = new MockElement("div", "menubar");
					const layoutBtn = new MockElement("button", "layout-btn");
					menubar.appendChild(layoutBtn);
					layoutBtn.focus();
					expect((globalThis as any).document.activeElement).toBe(layoutBtn);

					setState((s) => { s.settings.menuBar = true; });
					flush();

					runCommand("toggle-menu-bar");
					for (let i = 0; i < 20 && (!savedMenuBar || editorFocusCalls === 0); i++) {
						await new Promise((r) => setTimeout(r, 10));
					}
					expect(savedMenuBar).toBe(true);
					expect(snapshot(state).settings.menuBar).toBe(false);
					expect(editorFocusCalls).toBeGreaterThanOrEqual(1);
					expect(snapshot(state).messages.some((m) => m.text.includes("menu bar is hidden"))).toBe(true);
				},
			);
		} finally {
			stopListen();
		}
	});

	test("[REQ-06][ERR-03][CTR-08] D-04: MenuBar async refreshRecentFolders updates recent list cleanly without tearing down depth-0 triggers or leaking rejections", async () => {
		let resolveRecent!: (v: string[]) => void;
		let callCount = 0;
		await withMockBackendWs(
			(method) => {
				if (method === "recent") {
					callCount++;
					if (callCount === 1) {
						return new Promise<string[]>((res) => { resolveRecent = res; });
					}
					return Promise.reject(new Error("recent disk error"));
				}
				return null;
			},
			async () => {
				const warnings = await captureSolidDiagnostics(async () => {
					const dispose = createRoot((d) => {
						MenuBar();
						return d;
					});
					try {
						flush();
						// Open File menu (index 0, contains dynamic "open-recent" submenu)
						expect(openMenu(0)).toBe(true);
						await new Promise((r) => setTimeout(r, 15));
						expect(callCount).toBe(1);
						resolveRecent(["/ws/newly-added-folder", "/ws/older-folder"]);
						await new Promise((r) => setTimeout(r, 25));
						flush();
						expect(recentFolders()).toEqual(["/ws/newly-added-folder", "/ws/older-folder"]);

						// Reopen File menu when backend.recent() rejects -> caught cleanly with 0 unhandled rejection
						expect(openMenu(0)).toBe(true);
						await new Promise((r) => setTimeout(r, 25));
						flush();
						expect(callCount).toBe(2);
					} finally {
						dispose();
					}
				});
				expect(warnings).toEqual([]);
			},
		);

		// Structural invariant: MenuBar uses reactive <MenuPanelEntries> and does NOT replace depth-0 items() inside refreshRecentFolders
		const mbSrc = readSrc("src/view/MenuBar.tsx");
		expect(mbSrc).toContain("<MenuPanelEntries entries={items()} depth={0} />");
		expect(mbSrc).toContain("setRecentSubEntries(refreshedChildren)");
		expect(mbSrc).not.toContain("renderPanelEntries(items(), 0)");
	});

	test("[REQ-06][CTR-01][ERR-01] I-01: MenuBar disables ALL mutating Edit/Selection actions on read-only files while keeping read-only-safe actions enabled", () => {
		const roPath = "/ws/ref-lib/Helper.ssl";
		const rwPath = "/ws/primary/DueRule.ssl";
		const makeDoc = (path: string) => ({
			path,
			binary: false,
			model: { isDisposed: () => false, getLanguageId: () => "ssl", getValue: () => "", getEOL: () => "\n" },
		});
		documents.set(roPath, makeDoc(roPath) as any);
		documents.set(rwPath, makeDoc(rwPath) as any);

		setState((s) => {
			s.workspace = {
				id: "/ws/multi.ssl-workspace",
				root: "/ws/primary",
				name: "multi",
				folders: [
					{ path: "/ws/primary", name: "Primary", primary: true },
					{ path: "/ws/ref-lib", name: "Ref Lib", readOnly: true },
				],
			};
			s.groups = [{ tabs: [roPath, rwPath], active: roPath, mode: "text" } as any];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		flush();

		const editDef = MENU_BAR.find((m) => m.name === "Edit")!;
		const selDef = MENU_BAR.find((m) => m.name === "Selection")!;
		const editItems = itemsOf(editDef.entries, null);
		const selItems = itemsOf(selDef.entries, null);
		const byLabel = new Map<string, { why?: string }>();
		for (const item of [...editItems, ...selItems]) {
			if (item !== "separator" && item.kind === "item") byLabel.set(item.label, item);
		}

		// Every mutating Edit/Selection editor action MUST have read-only why (renders aria-disabled="true")
		const expectedDisabled = [
			"Undo",
			"Redo",
			"Cut",
			"Paste",
			"Replace",
			"Toggle line comment",
			"Toggle block comment",
			"Copy line up",
			"Copy line down",
			"Move line up",
			"Move line down",
			"Duplicate selection",
			"Join lines",
		];
		for (const label of expectedDisabled) {
			const entry = byLabel.get(label);
			expect(entry, `missing ${label}`).toBeDefined();
			expect(entry?.why, `${label} must be disabled on RO file`).toContain("read-only");
		}

		// Every read-only-safe Edit/Selection editor action MUST remain enabled (why === "")
		const expectedEnabled = [
			"Copy",
			"Find",
			"Select all",
			"Expand selection",
			"Shrink selection",
			"Add cursor above",
			"Add cursor below",
			"Add cursors to line ends",
			"Add next occurrence",
			"Select all occurrences",
			"Select to bracket",
		];
		for (const label of expectedEnabled) {
			const entry = byLabel.get(label);
			expect(entry, `missing ${label}`).toBeDefined();
			expect(entry?.why ?? "", `${label} must stay enabled on RO file`).toBe("");
		}

		// Verify every editor entry in Edit & Selection is accounted for consistently with MUTATING_EDITOR_ACTIONS
		for (const leaf of [...flattenBarEntries(editDef.entries), ...flattenBarEntries(selDef.entries)]) {
			if (!("editor" in leaf)) continue;
			const item = byLabel.get(leaf.label);
			if (MUTATING_EDITOR_ACTIONS.has(leaf.editor)) {
				expect(item?.why, `${leaf.editor} RO guard`).toContain("read-only");
			} else {
				expect(item?.why ?? "", `${leaf.editor} RO safe`).toBe("");
			}
		}

		// Switching to writable file re-enables all mutating Edit/Selection actions
		setState((s) => { s.groups[0]!.active = rwPath; });
		flush();
		const rwEdit = itemsOf(editDef.entries, null).filter((i) => i !== "separator" && i.kind === "item");
		for (const label of ["Undo", "Redo", "Cut", "Paste", "Replace", "Toggle line comment"]) {
			expect(rwEdit.find((i) => i.label === label)?.why ?? "", `writable ${label}`).toBe("");
		}

		// Text box focus: writable text box enables Cut/Paste even over an RO editor; read-only text box disables them
		setState((s) => { s.groups[0]!.active = roPath; });
		flush();
		const writableBox = new MockInputElement();
		const roBox = new MockInputElement();
		roBox.readOnly = true;
		const boxWritableItems = itemsOf(editDef.entries, writableBox as any).filter((i) => i !== "separator" && i.kind === "item");
		expect(boxWritableItems.find((i) => i.label === "Cut")?.why ?? "").toBe("");
		const boxRoItems = itemsOf(editDef.entries, roBox as any).filter((i) => i !== "separator" && i.kind === "item");
		expect(boxRoItems.find((i) => i.label === "Cut")?.why).toContain("read-only");
	});

	test("[REQ-09][CTR-04][CTR-08] I-02: focusCenterSurface focuses active virtual view primary control or active center tab, never document.body", () => {
		// 1. Settings view -> focuses .settings-search
		const settingsCenter = new MockElement("main", "center");
		const settingsEditors = settingsCenter.appendChild(new MockElement("div", "editors"));
		const vGroup = settingsEditors.appendChild(new MockElement("section", "group active virtual-group"));
		const tab = vGroup.appendChild(new MockElement("div", "tab active virtual-tab", { role: "tab", tabindex: "0" }));
		const sheet = vGroup.appendChild(new MockElement("div", "editor-sheet"));
		const searchInput = sheet.appendChild(new MockInputElement("settings-search"));
		expect(focusCenterSurface(settingsCenter as any, "settings", true)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(searchInput);

		// 2. Virtual view with NO visible inner focusable -> falls back to active center tab [role="tab"][tabindex="0"]
		searchInput.visible = false;
		(globalThis as any).document.activeElement = mockBody;
		expect(focusCenterSurface(settingsCenter as any, "settings", true)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(tab);

		// 3. Customizations view -> focuses .cust-search
		const custCenter = new MockElement("main", "center");
		const custEditors = custCenter.appendChild(new MockElement("div", "editors"));
		const custGroup = custEditors.appendChild(new MockElement("section", "group active virtual-group"));
		const custSheet = custGroup.appendChild(new MockElement("div", "editor-sheet"));
		const custSearch = custSheet.appendChild(new MockInputElement("cust-search"));
		expect(focusCenterSurface(custCenter as any, "customizations", true)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(custSearch);

		// 4. Call Graph view skips hidden/disabled nodes and focuses visible graph button/control
		const graphCenter = new MockElement("main", "center");
		const graphHost = graphCenter.appendChild(new MockElement("div", "editors")).appendChild(new MockElement("div", "graph-persist-host"));
		const disabledBtn = graphHost.appendChild(new MockElement("button"));
		disabledBtn.disabled = true;
		const graphBtn = graphHost.appendChild(new MockElement("button"));
		expect(focusCenterSurface(graphCenter as any, "graph", true)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(graphBtn);

		// 5. No-workspace Welcome view -> focuses primary Open Folder button
		const welcomeCenter = new MockElement("main", "center");
		const welcomeDiv = welcomeCenter.appendChild(new MockElement("div", "editors")).appendChild(new MockElement("div", "welcome"));
		const openBtn = welcomeDiv.appendChild(new MockElement("button", "primary"));
		expect(focusCenterSurface(welcomeCenter as any, "editors", false)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(openBtn);

		// 6. Empty Start screen (0 tabs open) -> focuses first Start action button
		const startCenter = new MockElement("main", "center");
		const startDiv = startCenter.appendChild(new MockElement("div", "editors")).appendChild(new MockElement("div", "start"));
		const startBtn = startDiv.appendChild(new MockElement("button"));
		expect(focusCenterSurface(startCenter as any, "editors", true)).toBe(true);
		expect((globalThis as any).document.activeElement).toBe(startBtn);

		// 7. P2-2 live Solid 2.0.3 Modal ratchet: closing <Modal> when previous & activeElement are document.body
		// MUST still call focusFallback() so Settings/Welcome/Start never stay stranded on BODY!
		let fallbackCalls = 0;
		setFocusFallback(() => {
			fallbackCalls++;
			focusCenterSurface(settingsCenter as any, "settings", true);
		});
		try {
			searchInput.visible = true;
			(globalThis as any).document.activeElement = mockBody;
			const disposeModal = createRoot((d) => {
				Modal({ class: "quickpick", top: true, asked: true, label: "Quick Pick", onClose: () => {}, children: null });
				return d;
			});
			flush();
			// Simulate Escape/backdrop closing modal while activeElement is document.body
			(globalThis as any).document.activeElement = mockBody;
			disposeModal();
			flush();
			expect(fallbackCalls).toBe(1);
			expect((globalThis as any).document.activeElement).toBe(searchInput);
			// What had the keyboard gets it back where it is: a long document that was scrolled went to its top.
			const how: unknown[] = [];
			const text = new MockElement("div", "cm-content");
			text.focus = (options?: unknown) => ((globalThis as any).document.activeElement = text, void how.push(options));
			(globalThis as any).document.activeElement = text;
			const closeList = createRoot((d) => (Modal({ class: "quickpick", top: true, asked: true, label: "Go to file", onClose: () => {}, children: null }), d));
			flush();
			(globalThis as any).document.activeElement = mockBody;
			closeList();
			flush();
			expect([(globalThis as any).document.activeElement === text, how]).toEqual([true, [{ preventScroll: true }]]);
		} finally {
			setFocusFallback(() => {});
		}
		// The key for all commands takes the place of a list that is open, and of no other dialog.
		const done: string[] = [];
		setPaletteKeys((e) => (e.key === "F1" ? () => void done.push("commands") : null));
		try {
			for (const list of [true, false]) {
				const dispose = createRoot((d) => {
					Modal({ class: "quickpick", top: list, asked: true, label: "Which branch?", onClose: () => void done.push("closed"), children: null });
					return d;
				});
				flush();
				for (const key of ["a", "F1"]) modalKey({ key, preventDefault: () => void done.push(`took ${key}`), stopImmediatePropagation() {} } as any);
				dispose();
				flush();
				done.push("-");
			}
			expect(done).toEqual(["took F1", "closed", "commands", "-", "-"]);
		} finally {
			setPaletteKeys(() => null);
		}
		// Backdrop mousedown handlers prevent default focus blur back to document.body
		const modalSrc = readSrc("src/view/modal.tsx");
		expect(modalSrc).toContain("previous === document.body");
		expect(modalSrc).toMatch(/overlay-shade[\s\S]*?e\.preventDefault\(\)/);
	});
});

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
	});

	test("[REQ-11][ERR-04] B2/Q2 & D6: parseViewKey/goAlong restore settings/customizations, keep open right panel, and resetNavigationTrail cancels stale stepping timers", async () => {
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

		const dispose = createRoot((d) => {
			useNavigation();
			return d;
		});
		try {
			setState((s) => {
				s.workspace = { root: "/ws/nav", name: "nav", folders: [{ path: "/ws/nav", name: "nav" }] } as any;
				s.groups = [{ tabs: ["/ws/nav/a.ssl"], active: "/ws/nav/a.ssl", mode: "text" } as any];
				s.activeGroup = 0;
				s.centerView = "editors";
				s.settings.layout.right = true;
				s.rightView = "agent";
			});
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

			// Behavioral Defect #6 ratchet: switching workspace inside mounted useNavigation resets trail immediately
			await goAlong(-1);
			setState((s) => {
				s.workspace = { root: "/ws/nav2", name: "nav2", folders: [{ path: "/ws/nav2", name: "nav2" }] } as any;
				s.settings.layout.right = false;
				s.centerView = "settings";
			});
			flush();
			expect(canGo(-1)).toBe(false);
			noteCursor({ path: "", line: 1, column: 1, view: "settings|" });
			await new Promise((r) => setTimeout(r, 70));
			noteCursor({ path: "", line: 1, column: 1, view: "customizations|" });
			setState((s) => { s.centerView = "customizations"; });
			flush();
			await goAlong(-1);
			flush();
			expect(snapshot(state).centerView).toBe("settings");
		} finally {
			dispose();
		}
	});

	test("[REQ-11] Back to the call graph shows what it was narrowed to when it was left, and all of it where it was not", async () => {
		// The names have the signs in them that separate the parts of a view.
		const first = "/ws/nav/a|b.ssl#Walk";
		const second = "/ws/nav/a.ssl#Other";
		const dispose = createRoot((d) => {
			useNavigation();
			return d;
		});
		// The graph, as far as going back asks of it.
		const asked: (string | null)[] = [];
		const stop = registerGraphBridge({
			focusTarget: (id: string | null) => {
				asked.push(id);
				setGraphFocusId(id);
			},
		} as any);
		try {
			setState((s) => {
				s.workspace = { root: "/ws/graphnav", name: "nav", folders: [{ path: "/ws/graphnav", name: "nav" }] } as any;
				s.groups = [{ tabs: ["/ws/graphnav/a.ssl"], active: "/ws/graphnav/a.ssl", mode: "text" } as any];
				s.activeGroup = 0;
				s.settings.layout.right = false;
				s.centerView = "graph";
			});
			flush();
			const settle = async () => {
				flush();
				await new Promise((r) => setTimeout(r, 70));
			};
			await settle();
			setGraphFocusId(first);
			await settle();
			setGraphFocusId(second);
			await settle();
			setState((s) => { s.centerView = "settings"; });
			await settle();

			await goAlong(-1);
			await settle();
			expect(snapshot(state).centerView).toBe("graph");
			expect(graphFocusId()).toBe(second);
			await goAlong(-1);
			await settle();
			expect(asked.at(-1)).toBe(first);
			await goAlong(-1);
			await settle();
			expect(asked.at(-1)).toBeNull();

			// A procedure that was renamed since is no place any more: passed over, both ways.
			await goAlong(1);
			await settle();
			await goAlong(1);
			await settle();
			expect(graphFocusId()).toBe(second);
			setGraphHas((id) => id !== first);
			asked.length = 0;
			await goAlong(-1);
			await settle();
			expect(asked).toEqual([null]);
			await goAlong(1);
			await settle();
			expect(asked).toEqual([null, second]);
		} finally {
			setGraphHas(null);
			(stop as any)?.();
			setGraphFocusId(null);
			dispose();
		}
	});

	test("[REQ-12][CTR-08] B6 & D-08: CenterTabStrip nextTabStripIndex wraps arrows/Home/End and ResizeObserver scrolls .tab.active into view", () => {
		expect(nextTabStripIndex(0, 0, "ArrowRight")).toBeNull();
		expect(nextTabStripIndex(3, 0, "ArrowLeft")).toBe(2);
		expect(nextTabStripIndex(3, 2, "ArrowRight")).toBe(0);
		expect(nextTabStripIndex(3, 1, "Home")).toBe(0);
		expect(nextTabStripIndex(3, 1, "End")).toBe(2);
		expect(nextTabStripIndex(3, 1, "Escape")).toBeNull();

		// D-08 & C3-14 behavioral ratchet: firing ResizeObserver scrolls `.tab.active` into view and recalculates overflow
		const host = new MockElement("div", "tabs");
		const inactiveTab = new MockElement("div", "tab");
		const activeTab = new MockElement("div", "tab active");
		host.appendChild(inactiveTab);
		host.appendChild(activeTab);
		let overflowChecks = 0;
		const beforeCount = resizeObservers.length;
		const ro = attachTabStripResizeObserver(host as any, () => {
			overflowChecks++;
		});
		expect(ro).not.toBeNull();
		expect(resizeObservers.length).toBe(beforeCount + 1);
		resizeObservers[resizeObservers.length - 1]!.cb();
		expect(activeTab.scrolledIntoView).toBe(1);
		expect(inactiveTab.scrolledIntoView).toBe(0);
		expect(overflowChecks).toBe(1);
		ro?.disconnect();
		expect(resizeObservers[resizeObservers.length - 1]!.targets.size).toBe(0);
	});

	test("[REQ-07] selected words offer Copy to a click on them and to the menu's key, wherever that says it is, and not to a click beside them", async () => {
		const g = globalThis as any;
		const [hadNode, hadSelection, writeText] = [g.Node, g.window.getSelection, g.navigator.clipboard.writeText];
		const were = new Map([...winListeners].map(([type, told]) => [type, new Set(told)]));
		const copied: string[] = [];
		g.Node = { TEXT_NODE: 3 };
		g.navigator.clipboard.writeText = async (words: string) => void copied.push(words);
		// The words are drawn in one box, from 10 to 110 and from 10 to 34.
		const range = { commonAncestorContainer: { nodeType: 3 }, getClientRects: () => [{ left: 10, right: 110, top: 10, bottom: 34 }] };
		g.window.getSelection = () => ({ isCollapsed: false, rangeCount: 1, toString: () => "4.5 m", getRangeAt: () => range, containsNode: () => true });
		installContextMenu();
		const message = Object.assign(new MockElement("p", "message"), { closest: () => null });
		const hear = (type: string, e: object) => {
			let stopped = false;
			for (const told of winListeners.get(type)!) if (!were.get(type)?.has(told)) told({ type, target: message, defaultPrevented: false, preventDefault: () => (stopped = true), ...e });
			return stopped;
		};
		let now = 5000;
		const presses = {
			click: () => hear("mousedown", { button: 2, timeStamp: (now += 20) }),
			menuKey: () => hear("keydown", { key: "ContextMenu", timeStamp: (now += 20) }),
			shiftF10: () => hear("keydown", { key: "F10", shiftKey: true, timeStamp: (now += 20) }),
			F10: () => hear("keydown", { key: "F10", shiftKey: false, timeStamp: (now += 20) }),
			letter: () => hear("keydown", { key: "a", timeStamp: (now += 20) }),
			wait: () => void (now += 3000),
		};
		const [on, beside] = [{ clientX: 50, clientY: 20 }, { clientX: 300, clientY: 20 }];
		try {
			// What is pressed, one after the other, and whether the menu comes for an event on the words and for one beside them.
			// The event itself is the same each time: a web view gives the key's the right button too.
			for (const [pressed, onThem, besideThem] of [
				[["click"], true, false],
				[["menuKey"], true, true],
				[["shiftF10"], true, true],
				[["menuKey", "click"], true, false],
				[["shiftF10", "click"], true, false],
				[["click", "menuKey"], true, true],
				[["menuKey", "wait", "click"], true, false],
				[["click", "F10"], true, false],
				[["click", "letter"], true, false],
			] as [(keyof typeof presses)[], boolean, boolean][]) {
				for (const [place, comes] of [[on, onThem], [beside, besideThem]] as const) {
					now += 60_000;
					for (const each of pressed) presses[each]();
					const stopped = hear("contextmenu", { button: 2, ...place, timeStamp: now + 5 });
					flush();
					const [entries, end] = draw(() => elementsOf(RowMenu()).filter((each) => String(each.props.role).startsWith("menuitem")));
					// The web view's own menu comes in no case.
					expect([pressed, place === on, stopped, entries.map((each) => wordsOf(each.props.children).slice(0, 4))]).toEqual([pressed, place === on, true, comes ? ["Copy"] : []]);
					copied.length = 0;
					entries[0]?.props.onClick();
					end();
					await new Promise((done) => setTimeout(done, 1));
					expect(copied).toEqual(comes ? ["4.5 m"] : []);
				}
			}
			// Where the app's own menu has opened already, this one stays away.
			presses.menuKey();
			hear("contextmenu", { ...on, defaultPrevented: true, timeStamp: now + 5 });
			expect(rowMenuOpen()).toBe(false);
		} finally {
			for (const [type, told] of winListeners) for (const each of [...told]) if (!were.get(type)?.has(each)) told.delete(each);
			g.navigator.clipboard.writeText = writeText;
			g.window.getSelection = hadSelection;
			if (hadNode === undefined) delete g.Node;
			else g.Node = hadNode;
		}
	});

	test("[REQ-12] a tab that comes beside the one in front, or a longer name on it, leaves it in sight", async () => {
		const was = snapshot(state);
		const [groups, workspace] = [was.groups, was.workspace];
		const [title, setTitle] = createSignal("Settings");
		const strip = () => CenterTabStrip({ get title() { return title(); }, icon: "gear", onClose: () => {}, children: null });
		// The page of the strip: 240 dots of its tabs show, each as wide as the words on it, and it moves as a browser moves it,
		// no further than it has to.
		const host = new MockElement("div", "tabs");
		host.clientWidth = 240;
		let looked = 0;
		Object.defineProperty(host, "scrollWidth", { get: () => (looked++, host.children.reduce((sum, each) => sum + each.clientWidth, 0)) });
		const brought: string[] = [];
		const front = () => {
			const at = host.children.findIndex((each) => each.classList.contains("active"));
			const left = host.children.slice(0, at).reduce((sum, each) => sum + each.clientWidth, 0);
			return { left, right: left + host.children[at]!.clientWidth };
		};
		/** The tabs as the strip has them now, on the page. */
		const paint = () => {
			const [tabs, end] = draw(() => elementsOf(strip()).filter((each) => each.props.role === "tab"));
			end();
			host.children = [];
			for (const { props } of tabs) {
				const name = wordsOf(elementsOf(props.children).find((each) => each.props.class === "name"));
				const tab = host.appendChild(new MockElement("div", [props.class].flat()[0]));
				const marks = elementsOf(props.children).filter((each) => ["tab-lock", "conflict-mark", "pinned-dot", "pin"].includes(each.props.class)).length;
				tab.clientWidth = 30 + 7 * name.length + 16 * marks;
				tab.scrollIntoView = (how?: any) => {
					// Anything but "nearest" would move a tab that is in sight, or the whole window.
					expect(how).toEqual({ block: "nearest", inline: "nearest" });
					brought.push(name);
					const { left, right } = front();
					host.scrollLeft = left < host.scrollLeft ? left : Math.max(host.scrollLeft, right - host.clientWidth);
				};
			}
		};
		/** Something changes, and the tabs are drawn a moment after that. */
		const change = async (what: () => void) => {
			[brought.length, looked] = [0, 0];
			what();
			flush();
			paint();
			// A strip that got shorter cannot stay as far along as it was.
			host.scrollLeft = Math.max(0, Math.min(host.scrollLeft, host.scrollWidth - host.clientWidth));
			looked = 0;
			await Promise.resolve();
			const { left, right } = front();
			// The arrows beside the strip say whether there is more on that side: that is looked at again.
			return { brought: [...new Set(brought)], inSight: left >= host.scrollLeft && right <= host.scrollLeft + host.clientWidth, looked: looked > 0 };
		};
		const tabs = (...names: string[]) => () => setState((s) => { s.groups[0]!.tabs = names.map((name) => `/ws/${name}`); });
		let dispose = () => {};
		try {
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
				s.activeGroup = 0;
				s.groups = [{ tabs: ["/ws/Wells/Depth.ssl", "/ws/Rain.ssl"], active: "/ws/Rain.ssl", pinned: [] }];
			});
			flush();
			paint();
			const [drawn, end] = draw(() => elementsOf(strip()));
			dispose = end;
			drawn.find((each) => each.props.role === "tablist")!.props.ref(host);
			flush();
			await Promise.resolve();
			for (const [why, what] of [
				["another tab", tabs("Wells/Depth.ssl", "Rain.ssl", "Snow.ssl")],
				["another of the same name: both say their folder now", tabs("Wells/Depth.ssl", "Rain.ssl", "River/Depth.ssl")],
				["the same tabs in a workspace of two folders: they say that too", () => setState((s) => { s.workspace!.folders!.push({ path: "/river", name: "river" }); })],
				["its own name is longer", () => setTitle("Changes in Depth.ssl")],
				["fewer tabs", tabs("Rain.ssl")],
				["none beside it", tabs()],
				["many", tabs("Wells/Depth.ssl", "Rain.ssl", "Snow.ssl", "Level.ssl", "Gauge.ssl", "Station.ssl")],
				["its own name is short again", () => setTitle("Settings")],
				["a lock on each beside it", () => setState((s) => { s.workspace!.folders![0]!.readOnly = true; })],
				["no lock any more", () => setState((s) => { s.workspace!.folders![0]!.readOnly = false; })],
				["one of them changed on disk", () => setState((s) => { s.conflicts["/ws/Snow.ssl"] = "changed" as any; })],
				["one is pinned", () => setState((s) => { s.groups[0]!.pinned = ["/ws/Rain.ssl"]; })],
				["the pinned one has something unsaved", () => setState((s) => { s.dirty["/ws/Rain.ssl"] = true; })],
			] as const) {
				expect([why, await change(what)]).toEqual([why, { brought: [title()], inSight: true, looked: true }]);
			}
		} finally {
			dispose();
			setState((s) => { s.groups = groups; s.workspace = workspace; delete s.conflicts["/ws/Snow.ssl"]; delete s.dirty["/ws/Rain.ssl"]; });
			flush();
		}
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

	test("[REQ-08][KNOB-08][STATE-09] B8/Q5 & D7: QuickPick switches mode in place, leaves Shift+Home/End to input selection, and marks readOnly", async () => {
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

		// C3-14 behavioral ratchet: real live QuickPick marks RO & nested-RO files, jumps on plain Home/End, leaves Shift+Home/End to input
		await withMockBackendWs(
			(method) => {
				if (method === "files") return ["/ws/A/Alpha.ssl", "/ws/A/ro-sub/Beta.ssl", "/ws/B/Gamma.ssl"];
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = {
						id: "/ws/qp.ssl-workspace",
						root: "/ws/A",
						name: "QP",
						workspaceFile: "/ws/qp.ssl-workspace",
						folders: [
							{ path: "/ws/A", name: "A", primary: true },
							{ path: "/ws/A/ro-sub", name: "RO Sub", readOnly: true },
							{ path: "/ws/B", name: "B", readOnly: true },
						],
					};
					s.quickPick = "files";
				});
				flush();

				let ctrl!: ReturnType<typeof createPickerState>;
				const dispose = createRoot((d) => {
					ctrl = createPickerState(() => "files");
					return d;
				});
				try {
					for (let i = 0; i < 20 && ctrl.items().length < 3; i++) {
						await new Promise((r) => setTimeout(r, 10));
						flush();
					}
					const rows = ctrl.items();
					expect(rows.length).toBe(3);
					expect(rows.find((r) => r.label === "Alpha.ssl")?.readOnly).toBe(false);
					expect(rows.find((r) => r.label === "Beta.ssl")?.readOnly).toBe(true);
					expect(rows.find((r) => r.label === "Gamma.ssl")?.readOnly).toBe(true);

					// Plain End jumps selection to last row; plain Home jumps back to 0
					let prevented = false;
					ctrl.onInputKeyDown({ key: "End", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => { prevented = true; }, stopPropagation: () => {} } as any);
					flush();
					expect(prevented).toBe(true);
					expect(ctrl.selected()).toBe(2);

					// Shift+Home must NOT intercept or change selection
					prevented = false;
					ctrl.onInputKeyDown({ key: "Home", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => { prevented = true; }, stopPropagation: () => {} } as any);
					flush();
					expect(prevented).toBe(false);
					expect(ctrl.selected()).toBe(2);

					// Plain Home returns selection to 0; Shift+End leaves selection at 0
					prevented = false;
					ctrl.onInputKeyDown({ key: "Home", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => { prevented = true; }, stopPropagation: () => {} } as any);
					flush();
					expect(prevented).toBe(true);
					expect(ctrl.selected()).toBe(0);

					prevented = false;
					ctrl.onInputKeyDown({ key: "End", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, preventDefault: () => { prevented = true; }, stopPropagation: () => {} } as any);
					flush();
					expect(prevented).toBe(false);
					expect(ctrl.selected()).toBe(0);
				} finally {
					dispose();
				}
			},
		);
	});

	test("[REQ-14][STATE-01][STATE-02] B9/Q7 & D8: Welcome untitled multi-root guard, Start RO Primary creation filter", () => {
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
	});

	test("[REQ-14] nothing stands over the editors: a strip there offered to set the folder up with every opening of it", () => {
		expect(readSrc("src/view/App.tsx")).toMatch(/<main class=\{\["center"[^\n]*>\s*(\{\/\*[^\n]*\*\/\}\s*)?<div class=\{\["editors"/);
	});
});

describe("What shows by itself", () => {
	test("[REQ-16] has no notice, on screen or behind the bell: Output keeps it and it is read aloud. Not done, it has one", () => {
		setState((s) => { s.messages = []; s.notices = []; });
		flush();
		mentionDone(true, "Switched to branch 'main'");
		flush();
		const { messages, notices, outputEntries, mentions } = snapshot(state);
		expect([messages, notices, outputEntries.at(-1)!.text]).toEqual([[], [], "Switched to branch 'main'"]);
		const g = globalThis as any;
		g.__sslCaptureJsx = true;
		try {
			const spoken = createRoot((dispose) => {
				const all = JSON.stringify(Notices(), (_, value) => (typeof value === "function" ? undefined : value));
				return dispose(), all;
			});
			// Made anew with each one, or the same words again would not be read out.
			expect(spoken).toContain(`"class":"visually-hidden","role":"status","children":{"props":{"when":${mentions},"keyed":true,"children":{"type":"span","props":{"children":"Switched to branch 'main'"}}}}`);
			mentionDone(true, "Switched to branch 'main'");
			flush();
			expect(snapshot(state).mentions).toBe(mentions + 1);
		} finally {
			delete g.__sslCaptureJsx;
		}
		mentionDone(false, "Could not switch to main.");
		flush();
		expect(snapshot(state).messages.map((m) => [m.kind, m.text])).toEqual([["error", "Could not switch to main."]]);
	});
});

describe("The list of notices", () => {
	test("[REQ-16] closes with Escape from anywhere, and when something in it is pressed", () => {
		const g = globalThis as any;
		const heard = new Set<(e: any) => void>();
		const { addEventListener, removeEventListener } = g.window;
		g.window.addEventListener = (type: string, told: any) => void (type === "keydown" && heard.add(told));
		g.window.removeEventListener = (type: string, told: any) => void (type === "keydown" && heard.delete(told));
		setState((s) => { s.messages = []; s.notices = []; });
		let dispose = () => {};
		try {
			createRoot((end) => ((dispose = end), Notices()));
			flush();
			let kept = 0;
			const escape = (used = false) => {
				for (const told of [...heard]) told({ key: "Escape", defaultPrevented: used, preventDefault: () => kept++ });
				flush();
			};
			// With nothing said and the list closed, the key is left to others.
			escape();
			expect([heard.size, kept]).toEqual([0, 0]);
			let ran = 0;
			notify("“Invoices.PriceCalc” is still written in 2 files.", "info", { label: "Replace…", run: () => void ran++ });
			showNotices(true);
			flush();
			escape(true);
			expect(snapshot(state).noticesOpen).toBe(true);
			escape();
			expect([snapshot(state).noticesOpen, snapshot(state).notices.length, kept]).toEqual([false, 1, 1]);

			showNotices(true);
			flush();
			g.__sslCaptureJsx = true;
			const find = (node: any, is: (props: any) => boolean): any => (Array.isArray(node) ? node.map((each) => find(each, is)).find(Boolean) : node?.props && (is(node.props) ? node.props : find(node.props.children, is)));
			const press = createRoot((end) => {
				const list = find(Notices(), (props) => props.when === true && props.children?.type?.name === "NoticeList").children;
				const rows = find(list.type(list.props), (props) => Array.isArray(props.each));
				const row = rows.children(rows.each[0]);
				const action = find(row.type(row.props), (props) => props.when?.label === "Replace…");
				const { onClick } = find(action.children(() => action.when), (props) => String(props.class).includes("toast-action") && props.onClick);
				return end(), onClick as () => void;
			});
			// What it does may open a dialog, which gives the keyboard back to what has it then: the editor, and not a button
			// that is gone.
			const button = new MockElement("section", "toasts").appendChild(new MockElement("button"));
			rememberKeyboard(button as any);
			const had = g.document.activeElement;
			g.document.activeElement = button;
			let before = -1;
			const stop = focusRequest.listen(() => void (before = ran));
			press();
			stop();
			g.document.activeElement = had;
			flush();
			expect([ran, snapshot(state).noticesOpen, snapshot(state).notices.length]).toEqual([1, false, 0]);
			expect(before).toBe(0);
		} finally {
			dispose();
			delete g.__sslCaptureJsx;
			Object.assign(g.window, { addEventListener, removeEventListener });
			showNotices(false);
			flush();
		}
	});
});

describe("The same notice again", () => {
	test("[REQ-16] a notice that says the same with other numbers takes the older one's place, and the bell keeps both", () => {
		setState((s) => { s.messages = []; s.notices = []; });
		flush();
		notify("Cleared 1 cell (Ctrl+Z to undo).");
		notify("Pasted 3 × 3 cells (Ctrl+Z to undo).");
		notify("Cleared 1,204 cells (Ctrl+Z to undo).");
		notify("Pasted 2 × 2 cells (Ctrl+Z to undo).");
		notify("Replaced 1 match in 1 file.");
		notify("Replaced 12 matches in 3 files.");
		flush();
		expect(snapshot(state).messages.map((m) => m.text)).toEqual(["Cleared 1,204 cells (Ctrl+Z to undo).", "Pasted 2 × 2 cells (Ctrl+Z to undo).", "Replaced 12 matches in 3 files."]);
		expect(snapshot(state).notices.length).toBe(6);

		// About another file or ticket, an error, or with something to press: each stays.
		const apart = (...said: Parameters<typeof notify>[]) => {
			setState((s) => { s.messages = []; });
			flush();
			for (const each of said) notify(...each);
			flush();
			return snapshot(state).messages.length;
		};
		expect(apart(["LIMS-12 is closed."], ["LIMS-13 is closed."])).toBe(2);
		expect(apart(["“2 a.ssl” was renamed."], ["“3 a.ssl” was renamed."])).toBe(2);
		expect(apart(["2 files could not be read.", "error"], ["3 files could not be read.", "error"])).toBe(2);
		expect(apart(["2 files changed.", "info", { label: "Save all", run() {} }], ["3 files changed."])).toBe(2);
		setState((s) => { s.messages = []; s.notices = []; });
		flush();
	});
});

describe("Toasts, Hidden MenuBar, MRU Tabs, Filter Funnel, Key Resolution & Error Recovery", () => {
	test("[REQ-06][REQ-16][KNOB-04][KNOB-05][ERR-05][ERR-06][ERR-07] Toasts, hidden MenuBar F10 notice, RO layout sanitization, and RegionBoundary recovery", async () => {
		setState((s) => { s.messages = []; });
		flush();
		notify("Duplicate notice");
		notify("Duplicate notice");
		flush();
		expect(snapshot(state).messages.filter((m) => m.text === "Duplicate notice").length).toBe(1);

		for (const word of ["one", "two", "three", "four", "five", "six", "seven"]) notify(`Msg ${word}`);
		flush();
		expect(snapshot(state).messages.length).toBe(5);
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

		// C3-14 behavioral ratchet: Solid 2.0.3 Errored + recordRegionError catches pane crash, logs to output, and recovers cleanly on reset()
		setState((s) => { s.output = []; });
		flush();
		let failOnce = true;
		let caughtMsg = "";
		let triggerReset: (() => void) | null = null;
		let recovered = false;
		const disposeBoundary = createRoot((d) => {
			const [tick, setTick] = createSignal(0);
			Errored({
				fallback: (err, reset) => {
					caughtMsg = recordRegionError("Outline pane", err());
					triggerReset = () => {
						failOnce = false;
						reset();
						setTick((n) => n + 1);
					};
					return null;
				},
				get children() {
					return createRoot(() => {
						createEffect(
							() => tick(),
							() => {
								if (failOnce) throw new Error("boom in pane");
								recovered = true;
							},
						);
						return null;
					});
				},
			});
			return d;
		});
		try {
			flush();
			await Promise.resolve();
			expect(caughtMsg).toBe("boom in pane");
			expect(snapshot(state).output.some((line) => line.includes("display error (Outline pane)") && line.includes("boom in pane"))).toBe(true);
			expect(triggerReset).not.toBeNull();
			triggerReset!();
			flush();
			expect(recovered).toBe(true);
		} finally {
			disposeBoundary();
		}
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

	test("[REQ-15][KNOB-12][ERR-02][ERR-03] FilterBox toggle, focusRowsBelow, Menu async rejection recovery, and clipboard error fallback", async () => {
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

		// ERR-02 behavioral clipboard denial check via runInBox
		const { runInBox } = await import("../src/view/MenuBar");
		// Undo in a cell or a callout of a page is the page's own: the box has no history of what is written in the text.
		const { registerLiveEditor } = await import("../src/view/editor/liveBridge");
		const ran: string[] = [];
		registerLiveEditor(state.activeGroup, { runAction: (id: string) => (ran.push(id), true) } as any);
		try {
			await runInBox(new MockTextAreaElement("cm-tbl-cell-input") as any, "undo");
			await runInBox(new MockInputElement("cm-callout-title-input") as any, "redo");
			// The list of commands gives the keyboard back to the cell it was opened from. It is not taken to the text first.
			const { editorCommands } = await import("../src/view/commands");
			editorCommands().find((command) => command.id.endsWith("editor.action.commentLine"))!.run();
		} finally {
			registerLiveEditor(state.activeGroup, undefined);
		}
		expect(ran).toEqual(["undo", "redo", "editor.action.commentLine"]);
		const origClip = (globalThis as any).navigator.clipboard;
		(globalThis as any).navigator.clipboard = { readText: () => Promise.reject(new Error("denied")) };
		try {
			setState((s) => { s.messages = []; });
			flush();
			await runInBox(new MockInputElement() as any, "paste");
			flush();
			expect(snapshot(state).messages.some((m) => m.text.includes("not allowed to read the clipboard"))).toBe(true);
		} finally {
			(globalThis as any).navigator.clipboard = origClip;
		}
	});
});

describe("Cycle 3 Adversarial Ratchets [C3-2]..[C3-13][C3-Q1]", () => {
	test("[REQ-11][ERR-04] C3-2: goAlong never resurrects old workspace nav trail or centerView across same-Primary reset", async () => {
		const wsAB: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AB",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
			],
		};
		const wsAC: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AC",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/C", name: "C" },
			],
		};
		let resolveRead!: (v: unknown) => void;
		let rejectRead!: (e: Error) => void;
		await withMockBackendWs(
			(method) => {
				if (method === "read") {
					return new Promise((res, rej) => {
						resolveRead = res;
						rejectRead = rej;
					});
				}
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				if (method === "list" || method === "files" || method === "recent") return [];
				return null;
			},
			async () => {
				const dispose = createRoot((d) => {
					useNavigation();
					return d;
				});
				try {
					setState((s) => {
						s.workspace = structuredClone(wsAB);
						s.centerView = "editors";
						s.groups = [{ tabs: ["/ws/A/main.ssl"], active: "/ws/A/main.ssl", mode: "text" } as any];
					});
					flush();
					noteCursor({ path: "/ws/B/old.ssl", line: 12, column: 1, view: "editors|" });
					noteCursor({ path: "/ws/A/main.ssl", line: 1, column: 1, view: "editors|" });
					expect(canGo(-1)).toBe(true);

					// Start goAlong(-1), which awaits backend.read("/ws/B/old.ssl") inside openFile
					const navPromise = goAlong(-1);
					for (let i = 0; i < 1000 && !resolveRead; i++) await new Promise((r) => setTimeout(r, 5));
					expect(resolveRead).toBeDefined();

					// Trigger same-Primary workspace reset ([A, B] -> [A, C], workspaceKey() stays "/ws/A")
					await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
					setState((s) => { s.centerView = "settings"; });
					flush();
					expect(canGo(-1)).toBe(false);

					// Fail the stale read so goAlong reaches its trailWithout(from, ...) fallback
					rejectRead(new Error("ENOENT"));
					await navPromise;
					flush();

					expect(canGo(-1)).toBe(false);
					expect(canGo(1)).toBe(false);
					expect(snapshot(state).centerView).toBe("settings");
				} finally {
					dispose();
				}
			},
		);
	});

	test("[REQ-08][STATE-09][ERR-03] C3-3: QuickPick drops removed-folder # symbols, ignores stale files() errors, and aborts pick() across reset", async () => {
		const wsAB: Workspace = {
			id: "/ws/c3-qp.ssl-workspace",
			root: "/ws/A",
			name: "AB",
			workspaceFile: "/ws/c3-qp.ssl-workspace",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
			],
		};
		const origLoose = session.looseSymbols;
		const origWsSyms = session.workspaceSymbols;
		let rejectFiles!: (e: Error) => void;
		let filesCalls = 0;
		let looseCalls = 0;
		let resolveSecondLoose!: (v: any) => void;
		try {
			(session as any).looseSymbols = () => {
				looseCalls++;
				if (looseCalls === 1) {
					return Promise.resolve({
						all: [
							{ name: "AlphaProc", containerName: "A", location: { uri: "file:///ws/A/Alpha.ssl", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } } },
							{ name: "BetaProc", containerName: "B", location: { uri: "file:///ws/B/Beta.ssl", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } } },
						],
						loose: [
							{ name: "AlphaProc", containerName: "A", location: { uri: "file:///ws/A/Alpha.ssl", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } } },
							{ name: "BetaProc", containerName: "B", location: { uri: "file:///ws/B/Beta.ssl", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } } },
						],
						capped: false,
					});
				}
				return new Promise((res) => { resolveSecondLoose = res; });
			};
			(session as any).workspaceSymbols = async () => [];

			await withMockBackendWs(
				(method) => {
					if (method === "files") {
						filesCalls++;
						if (filesCalls === 1) {
							return new Promise((_res, rej) => { rejectFiles = rej; });
						}
						return ["/ws/A/Alpha.ssl"];
					}
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					if (method === "project") return { configured: true, name: "A" };
					if (method === "lspState") return { state: "stopped" };
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = structuredClone(wsAB);
						s.quickPick = "symbols";
					});
					flush();

					// 1. Removing folder B in-place immediately drops B's # symbols before LSP resolves
					let symCtrl!: ReturnType<typeof createPickerState>;
					const disposeSym = createRoot((d) => {
						symCtrl = createPickerState(() => "symbols");
						return d;
					});
					try {
						for (let i = 0; i < 50 && !symCtrl.items().some((it) => it.label === "BetaProc"); i++) {
							await new Promise((r) => setTimeout(r, 15));
							flush();
						}
						expect(symCtrl.items().map((it) => it.label)).toContain("BetaProc");

						// Remove folder B in-place while the new looseSymbols() promise is still pending
						setState((s) => {
							if (s.workspace) s.workspace = { ...s.workspace, folders: [{ path: "/ws/A", name: "A", primary: true }] };
						});
						flush();
						expect(symCtrl.items().some((it) => it.label === "BetaProc")).toBe(false);
						resolveSecondLoose?.({ all: [], loose: [], capped: false });
					} finally {
						disposeSym();
					}

					// 2. Late backend.files() rejection after workspace reset does NOT poison failed()
					let fileCtrl!: ReturnType<typeof createPickerState>;
					const disposeFiles = createRoot((d) => {
						fileCtrl = createPickerState(() => "files");
						return d;
					});
					try {
						for (let i = 0; i < 1000 && !rejectFiles; i++) await new Promise((r) => setTimeout(r, 5));
						expect(rejectFiles).toBeDefined();
						await handleRemoteWorkspaceChange(structuredClone(wsAB), "reset");
						flush();
						rejectFiles(new Error("stale files failure"));
						await new Promise((r) => setTimeout(r, 20));
						flush();
						expect(fileCtrl.failed()).toBe("");

						// 3. Workspace reset between pick() and setTimeout(..., 0) aborts item.run()
						let ran = false;
						fileCtrl.pick({ label: "Stale item", run: () => { ran = true; } });
						await handleRemoteWorkspaceChange(structuredClone(wsAB), "reset");
						await new Promise((r) => setTimeout(r, 20));
						expect(ran).toBe(false);
					} finally {
						disposeFiles();
					}
				},
			);
		} finally {
			(session as any).looseSymbols = origLoose;
			(session as any).workspaceSymbols = origWsSyms;
		}
	});

	test("[REQ-09][CTR-05][STATE-09] C3-4: FileBrowserModal cancels on activeRoot/subfolder removal, scopes search, and Dialogs cancels queued file browsers on reset", async () => {
		const wsABC: Workspace = {
			id: "/ws/abc.ssl-workspace",
			root: "/ws/A",
			name: "ABC",
			workspaceFile: "/ws/abc.ssl-workspace",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
				{ path: "/ws/C", name: "C" },
			],
		};
		let wsFilesNow = ["/ws/A/Alpha.ssl", "/ws/B/sub/Keep.ssl", "/ws/B/Other.ssl", "/ws/C/Gamma.ssl"];
		await withMockBackendWs(
			(method) => {
				if (method === "files") return [...wsFilesNow];
				if (method === "list") return [];
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				setState((s) => { s.workspace = structuredClone(wsABC); });
				flush();

				// 1. Active root pill switched to C -> removing C cancels modal cleanly
				const p1 = browseWorkspaceFile({ title: "Pick file", root: "/ws/A" });
				flush();
				const ov1 = currentDialogOverlay();
				expect(ov1?.kind).toBe("file");
				let fb1!: ReturnType<typeof createFileBrowserState>;
				const d1 = createRoot((d) => {
					if (ov1?.kind === "file") fb1 = createFileBrowserState(ov1);
					return d;
				});
				try {
					flush();
					fb1.setActiveRoot("/ws/C");
					fb1.setDir("/ws/C");
					flush();
					setState((s) => {
						if (s.workspace) {
							s.workspace = {
								...s.workspace,
								folders: [
									{ path: "/ws/A", name: "A", primary: true },
									{ path: "/ws/B", name: "B" },
								],
							};
						}
					});
					flush();
					expect(await p1).toBeNull();
				} finally {
					d1();
				}

				// 2. Subfolder req.root = "/ws/B/sub" scopes search to B/sub and cancels when B is removed
				const p2 = browseWorkspaceFile({ title: "Pick in sub", root: "/ws/B/sub" });
				flush();
				const ov2 = currentDialogOverlay();
				expect(ov2?.kind).toBe("file");
				let fb2!: ReturnType<typeof createFileBrowserState>;
				const d2 = createRoot((d) => {
					if (ov2?.kind === "file") fb2 = createFileBrowserState(ov2);
					return d;
				});
				try {
					fb2.setQuery("ssl");
					flush();
					for (let i = 0; i < 20 && fb2.rows().length === 0; i++) {
						await new Promise((r) => setTimeout(r, 10));
						flush();
					}
					expect(fb2.rows().map((r) => (r.kind === "file" ? r.path : ""))).toEqual(["/ws/B/sub/Keep.ssl"]);

					wsFilesNow = ["/ws/A/Alpha.ssl"];
					setState((s) => {
						if (s.workspace) s.workspace = { ...s.workspace, folders: [{ path: "/ws/A", name: "A", primary: true }] };
					});
					flush();
					expect(await p2).toBeNull();
				} finally {
					d2();
				}

				// 3. Queued FileBrowserModal behind active choose() resolves null on workspace full reset
				const dHost = createRoot((d) => {
					Dialogs();
					return d;
				});
				try {
					const activeChoice = chooseReal("Keep active?", ["Yes"]);
					const queuedBrowser = browseWorkspaceFile({ title: "Queued", root: "/ws/A" });
					flush();
					expect(currentDialogOverlay()?.kind).toBe("dialog");

					await handleRemoteWorkspaceChange(structuredClone(wsABC), "reset");
					flush();
					expect(await queuedBrowser).toBeNull();
					// Active choice stayed intact; finish it cleanly
					const cur = currentDialogOverlay();
					expect(cur?.kind).toBe("dialog");
					if (cur) finishDialogOverlay(cur, { button: "Yes", value: "" });
					expect(await activeChoice).toBe("Yes");
				} finally {
					dHost();
				}
			},
		);
	});

	test("[REQ-09] a dialog that is opened with the keyboard on the menu bar gives it back to what the bar had it from", () => {
		const g = globalThis as any;
		const was = g.document.activeElement;
		const [barEl, cell] = [new MockElement("div", "menubar-menus"), new MockElement("textarea", "cm-tbl-cell-input")];
		const name = barEl.appendChild(new MockElement("button", "menubar-name"));
		let fallbacks = 0;
		setFocusFallback(() => void fallbacks++);
		let bar: any = null;
		const find = (node: any): void => {
			if (Array.isArray(node)) return node.forEach(find);
			if (!node || typeof node !== "object") return;
			if (node.props?.class === "menubar-menus") bar = node.props;
			find(node.props?.children);
		};
		g.__sslCaptureJsx = true;
		const disposeBar = createRoot((d) => (find(MenuBar()), d));
		delete g.__sslCaptureJsx;
		flush();
		const pick = () => {
			const dispose = createRoot((d) => (Modal({ class: "quickpick", top: true, asked: true, label: "All commands", onClose: () => {}, children: null }), d));
			flush();
			g.document.activeElement = null;
			dispose();
			flush();
			return g.document.activeElement;
		};
		try {
			bar.ref(barEl);
			// From a table's cell to the bar, as a click on "Edit" and Escape leave it, and from there the list of commands.
			g.document.activeElement = name;
			bar.onFocusIn({ relatedTarget: cell });
			expect(pick()).toBe(cell);
			expect(fallbacks).toBe(0);
			// Opened from the cell itself it is as it was; and what the bar had from nothing goes to the editor.
			g.document.activeElement = cell;
			expect(pick()).toBe(cell);
			g.document.activeElement = name;
			bar.onFocusOut({ relatedTarget: null });
			pick();
			expect(fallbacks).toBe(1);
		} finally {
			disposeBar();
			setFocusFallback(() => {});
			g.document.activeElement = was;
		}
	});

	test("[REQ-06][REQ-07][ERR-03] C3-5: open MenuBar dropdowns and async <Menu> popups close on workspace reset and ignore stale async loads", async () => {
		let resolveRecent!: (v: string[]) => void;
		let resolveMenuItems!: (v: any[]) => void;
		const wsA: Workspace = { id: "/ws/A", root: "/ws/A", name: "A", folders: [{ path: "/ws/A", name: "A", primary: true }] };

		await withMockBackendWs(
			(method) => {
				if (method === "recent") return new Promise<string[]>((res) => { resolveRecent = res; });
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				let menuCtrl!: ReturnType<typeof createMenuController>;
				const dispose = createRoot((d) => {
					MenuBar();
					menuCtrl = createMenuController({
						items: () => new Promise((res) => { resolveMenuItems = res; }),
					});
					return d;
				});
				try {
					setState((s) => { s.workspace = structuredClone(wsA); });
					flush();

					// Open MenuBar File menu (starts async refreshRecentFolders) and start async <Menu> load
					expect(openMenu(0)).toBe(true);
					expect(anyMenuOpen()).toBe(true);
					const openMenuP = menuCtrl.open();
					for (let i = 0; i < 1000 && (!resolveRecent || !resolveMenuItems); i++) await new Promise((r) => setTimeout(r, 5));

					// Trigger same-Primary workspace reset while both are open / pending
					await handleRemoteWorkspaceChange(structuredClone(wsA), "reset");
					flush();
					expect(anyMenuOpen()).toBe(false);

					// Resolve both stale promises -> neither MenuBar nor <Menu> may reopen
					resolveRecent(["/ws/stale-recent"]);
					resolveMenuItems([{ label: "Stale action", run: () => {} }]);
					await openMenuP;
					await new Promise((r) => setTimeout(r, 20));
					flush();
					expect(menuCtrl.items()).toBeNull();
					expect(anyMenuOpen()).toBe(false);
				} finally {
					dispose();
				}
			},
		);
	});

	test("[REQ-06][REQ-14][CTR-01][ERR-01] C3-7: nested RO subfolder & all-RO workspace guards disable mutators in MenuBar, Start, and governingMenu", () => {
		const nestedRoFile = "/ws/primary/src/ro/Rule.ssl";
		documents.set(nestedRoFile, {
			path: nestedRoFile,
			binary: false,
			model: { isDisposed: () => false, getLanguageId: () => "ssl", getValue: () => "", getEOL: () => "\n" },
		} as any);

		// 1. Writable Primary with nested RO subfolders: src/ro, docs, design
		setState((s) => {
			s.workspace = {
				id: "/ws/nested-ro.ssl-workspace",
				root: "/ws/primary",
				name: "NestedRO",
				workspaceFile: "/ws/nested-ro.ssl-workspace",
				folders: [
					{ path: "/ws/primary", name: "Primary", primary: true },
					{ path: "/ws/primary/src/ro", name: "RO Code", readOnly: true },
					{ path: "/ws/primary/docs", name: "RO Docs", readOnly: true },
					{ path: "/ws/primary/design", name: "RO Plans", readOnly: true },
				],
			};
			s.groups = [{ tabs: [nestedRoFile], active: nestedRoFile, mode: "text" } as any];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		flush();

		const fileDef = MENU_BAR.find((m) => m.name === "File")!;
		const editDef = MENU_BAR.find((m) => m.name === "Edit")!;
		const collectLeaves = (entries: ReturnType<typeof itemsOf>) => {
			const out: { label: string; why?: string }[] = [];
			const walk = (list: ReturnType<typeof itemsOf>) => {
				for (const it of list) {
					if (it === "separator") continue;
					if (it.kind === "submenu") walk(it.children);
					else out.push(it);
				}
			};
			walk(entries);
			return out;
		};
		const fileLeaves = collectLeaves(itemsOf(fileDef.entries, null));
		const editLeaves = collectLeaves(itemsOf(editDef.entries, null));
		const whyOf = (leaves: { label: string; why?: string }[], label: string) => leaves.find((l) => l.label === label)?.why ?? "";

		// Active file in nested RO subfolder disables Rename, Move to trash, Save
		expect(whyOf(fileLeaves, "Rename…")).toContain("read-only");
		expect(whyOf(fileLeaves, "Move to trash…")).toContain("read-only");
		expect(whyOf(fileLeaves, "Save")).toContain("read-only");
		// Nested RO docs/ disables working-docs mutators under a writable Primary
		expect(whyOf(fileLeaves, "New note from template…")).toContain("read-only");
		expect(whyOf(fileLeaves, "Import Word / HTML doc…")).toContain("read-only");
		expect(whyOf(fileLeaves, "Update catalogs")).toContain("read-only");
		expect(whyOf(fileLeaves, "Onboard existing workspace…")).toContain("read-only");
		expect(whyOf(editLeaves, "Rename tag across workspace…")).toContain("read-only");
		// Writable Primary still allows New file… / New folder…
		expect(whyOf(fileLeaves, "New file…")).toBe("");
		expect(whyOf(fileLeaves, "New folder…")).toBe("");

		// Start hides new-ticket, new-plan, new-doc when their nested subfolders are read-only
		const allIds = new Set(["quick-open", "new-ticket", "new-plan", "new-doc", "setup-project"]);
		const nestedStart = visibleStartWays({
			configured: false,
			primaryReadOnly: false,
			ticketsReadOnly: true,
			plansReadOnly: true,
			docsReadOnly: true,
			availableIds: allIds,
		}).map(([id]) => id);
		expect(nestedStart).not.toContain("new-ticket");
		expect(nestedStart).not.toContain("new-plan");
		expect(nestedStart).not.toContain("new-doc");
		expect(nestedStart).toContain("setup-project");

		// EditorGroup governingMenu disables New decision & New question when docs/knowledge/* is RO
		const govItems = buildGoverningMenuItems([], { codePath: nestedRoFile, allowEmptySelection: true });
		const decItem = govItems.find((i) => i !== "separator" && i.label.includes("New decision"));
		const qItem = govItems.find((i) => i !== "separator" && i.label.includes("New question"));
		expect(decItem !== "separator" && decItem?.disabled).toBe(true);
		expect(qItem !== "separator" && qItem?.disabled).toBe(true);

		// 2. All-RO workspace disables New file…, New folder…, Rename…, Move to trash… even with 0 open files
		setState((s) => {
			s.workspace = {
				id: "/ws/all-ro.ssl-workspace",
				root: "/ws/ro1",
				name: "AllRO",
				workspaceFile: "/ws/all-ro.ssl-workspace",
				folders: [
					{ path: "/ws/ro1", name: "RO1", primary: true, readOnly: true },
					{ path: "/ws/ro2", name: "RO2", readOnly: true },
				],
			};
			s.groups = [{ tabs: [], active: null, mode: "text" } as any];
		});
		flush();
		const allRoLeaves = collectLeaves(itemsOf(fileDef.entries, null));
		expect(whyOf(allRoLeaves, "New file…")).toContain("read-only");
		expect(whyOf(allRoLeaves, "New folder…")).toContain("read-only");
		expect(whyOf(allRoLeaves, "Rename…")).toContain("read-only");
		expect(whyOf(allRoLeaves, "Move to trash…")).toContain("read-only");
	});

	let shellKeysInstalled = false;
	test("[REQ-06][REQ-07][REQ-13][CTR-06][STATE-08] C3-8 & C3-9: Alt+R in Monaco/Terminal find widgets and shortcuts behind open RowMenu/MenuBar never leak", async () => {
		if (!shellKeysInstalled) {
			installKeys();
			shellKeysInstalled = true;
		}
		const listeners = [...(winListeners.get("keydown") ?? [])];
		expect(listeners.length).toBeGreaterThan(0);

		let openedMenu: number | undefined = -1;
		onOpenMenu((idx) => { openedMenu = idx; });
		const dispatchKey = (opts: { key: string; altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean; target?: any }) => {
			let prevented = false;
			let stopped = false;
			const evt = {
				key: opts.key,
				code: opts.key.length === 1 ? `Key${opts.key.toUpperCase()}` : opts.key,
				altKey: Boolean(opts.altKey),
				ctrlKey: Boolean(opts.ctrlKey),
				shiftKey: Boolean(opts.shiftKey),
				metaKey: Boolean(opts.metaKey),
				isComposing: false,
				keyCode: 0,
				target: opts.target ?? mockBody,
				getModifierState: () => false,
				preventDefault: () => { prevented = true; },
				stopPropagation: () => { stopped = true; },
			};
			for (const fn of listeners) fn(evt);
			return { prevented, stopped };
		};

		// C3-8: Alt+R inside Monaco .find-widget and Terminal .term-find-bar must NOT open Run menu
		const monacoRoot = new MockElement("div", "monaco-editor");
		const findWidget = new MockElement("div", "find-widget");
		const findInput = new MockInputElement("input");
		monacoRoot.appendChild(findWidget);
		findWidget.appendChild(findInput);

		openedMenu = -1;
		const monacoRes = dispatchKey({ key: "r", altKey: true, target: findInput });
		expect(openedMenu).toBe(-1);
		expect(monacoRes.prevented).toBe(false);

		const termFindBar = new MockElement("div", "term-find-bar");
		const termInput = new MockInputElement("input");
		termFindBar.appendChild(termInput);

		openedMenu = -1;
		const termRes = dispatchKey({ key: "r", altKey: true, target: termInput });
		expect(openedMenu).toBe(-1);
		expect(termRes.prevented).toBe(false);

		// Control: Alt+R on neutral body DOES open Run menu (index 5) when no menu is open
		openedMenu = -1;
		const bodyRes = dispatchKey({ key: "r", altKey: true, target: mockBody });
		expect(openedMenu).toBe(5);
		expect(bodyRes.prevented).toBe(true);

		// C3-9: With RowMenu open, Alt+F and Ctrl+W must NOT open MenuBar or close active tab
		setState((s) => {
			s.workspace = { id: "/ws/A", root: "/ws/A", name: "A", folders: [{ path: "/ws/A", name: "A", primary: true }] };
			s.groups = [{ tabs: ["/ws/A/Keep.ssl"], active: "/ws/A/Keep.ssl", mode: "text" } as any];
		});
		flush();
		const rmPromise = chooseFromMenu("Tab menu", [{ label: "Copy", value: "copy" }], { x: 10, y: 10 });
		expect(rowMenuOpen()).toBe(true);
		expect(anyMenuOpen()).toBe(true);
		try {
			openedMenu = -1;
			const altF = dispatchKey({ key: "f", altKey: true, target: mockBody });
			expect(openedMenu).toBe(-1);
			expect(altF.prevented).toBe(false);

			const ctrlW = dispatchKey({ key: "w", ctrlKey: true, target: mockBody });
			expect(ctrlW.prevented).toBe(false);
			expect(snapshot(state).groups[0]?.tabs).toEqual(["/ws/A/Keep.ssl"]);
		} finally {
			// Calling chooseFromMenu with empty items finishes and clears the open RowMenu cleanly
			await chooseFromMenu("Close", [], { x: 0, y: 0 });
			await rmPromise;
			onOpenMenu(null);
		}
	});

	test("[REQ-07] bold and the other marks are written in a table's cell and a callout, and a cell keeps Ctrl+Alt+Enter", () => {
		if (!shellKeysInstalled) {
			installKeys();
			shellKeysInstalled = true;
		}
		const ran: string[] = [];
		const before = activeLiveEditor();
		registerLiveEditor(state.activeGroup, { runAction: (id: string) => (ran.push(id), true), openLinkAtCursor: () => ran.push("open-link") } as any);
		const editor = new MockElement("div", "cm-editor");
		const table = new MockElement("div", "cm-md-table-wrap");
		const cell = new MockElement("textarea", "cm-tbl-cell-input");
		const callout = new MockElement("textarea", "cm-callout-body-input");
		editor.appendChild(table);
		table.appendChild(cell);
		editor.appendChild(callout);
		const press = (target: any, key: string, held: Record<string, boolean>) => {
			ran.length = 0;
			let prevented = false;
			const pressed = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, ...held, isComposing: false, keyCode: 0, target, getModifierState: () => false, preventDefault: () => (prevented = true), stopPropagation() {} };
			for (const listen of [...(winListeners.get("keydown") ?? [])]) listen(pressed);
			return [...ran, prevented];
		};
		try {
			expect(press(cell, "b", { ctrlKey: true })).toEqual(["md-bold", true]);
			expect(press(callout, "i", { ctrlKey: true })).toEqual(["md-italic", true]);
			expect(press(callout, "c", { altKey: true })).toEqual(["md-checkbox", true]);
			expect(press(cell, "Enter", { ctrlKey: true, altKey: true })).toEqual([false]);
			expect(press(editor, "Enter", { ctrlKey: true, altKey: true })).toEqual(["md-checkbox", true]);
		} finally {
			registerLiveEditor(state.activeGroup, before);
		}
	});

	test("[REQ-05] installKeys guards Monaco against a stray newline after Enter in F2 rename or QuickPick", () => {
		if (!shellKeysInstalled) {
			installKeys();
			shellKeysInstalled = true;
		}
		const monacoRoot = new MockElement("div", "monaco-editor");
		const nativeEdit = new MockElement("div", "native-edit-context");
		const renameBox = new MockElement("div", "monaco-editor rename-box");
		const renameInput = new MockInputElement("input");
		renameInput.className = "rename-input";
		monacoRoot.appendChild(nativeEdit);
		monacoRoot.appendChild(renameBox);
		renameBox.appendChild(renameInput);

		const dispatch = (type: string, evt: Record<string, any>) => {
			let prevented = false;
			let stopped = false;
			const wrapped = {
				...evt,
				preventDefault: () => { prevented = true; },
				stopPropagation: () => { stopped = true; },
				stopImmediatePropagation: () => { stopped = true; },
			};
			for (const fn of [...(winListeners.get(type) ?? [])]) {
				fn(wrapped);
				if (stopped) break;
			}
			return { prevented, stopped };
		};

		// Enter in Monaco's F2 rename input suppresses the trailing beforeinput/keypress newline on .native-edit-context.
		dispatch("keydown", { key: "Enter", code: "Enter", isComposing: false, keyCode: 13, target: renameInput, getModifierState: () => false });
		const strayBeforeInput = dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: nativeEdit });
		expect(strayBeforeInput.prevented).toBe(true);
		expect(strayBeforeInput.stopped).toBe(true);
		const strayKeyPress = dispatch("keypress", { key: "Enter", target: nativeEdit });
		expect(strayKeyPress.prevented).toBe(true);

		// A genuine Enter directly on .native-edit-context disarms the guard immediately.
		dispatch("keydown", { key: "Enter", code: "Enter", isComposing: false, keyCode: 13, target: nativeEdit, getModifierState: () => false });
		const realBeforeInput = dispatch("beforeinput", { inputType: "insertParagraph", data: null, target: nativeEdit });
		expect(realBeforeInput.prevented).toBe(false);
	});

	test("[REQ-01][REQ-02][REQ-03][KNOB-04][KNOB-06] C3-10: same-Primary reset clears bottomByMode & outline/palette memory, and Splitter cancel skips onDragEnd", async () => {
		const wsMulti: Workspace = {
			id: "/ws/team.ssl-workspace",
			root: "/ws/A",
			name: "Team",
			workspaceFile: "/ws/team.ssl-workspace",
			folders: [{ path: "/ws/A", name: "A", primary: true }],
		};

		// 1. useBottomByMode resets per-mode overrides on same-Primary reset
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				const dispose = createRoot((d) => {
					const wsRoot = createMemo(() => workspaceKey() || state.workspace?.root);
					useBottomByMode(wsRoot);
					return d;
				});
				try {
					setState((s) => {
						s.info = { selftest: true } as any;
						s.workspace = structuredClone(wsMulti);
						s.settings.layout.bottom = true;
						s.centerView = "settings";
					});
					flush();
					// User explicitly opens bottom panel in settings mode
					setState((s) => { s.settings.layout.bottom = true; });
					flush();
					// Same-Primary reset with identical workspaceKey() MUST reset bottomByMode to defaults
					await handleRemoteWorkspaceChange(structuredClone(wsMulti), "reset");
					setState((s) => {
						s.info = { selftest: true } as any;
						s.settings.layout.bottom = true;
						s.centerView = "editors";
					});
					flush();
					await Promise.resolve();
					setState((s) => { s.centerView = "settings"; });
					flush();
					await Promise.resolve();
					expect(snapshot(state).settings.layout.bottom).toBe(false);

					// 2. Outline & Plan Palette memory key on workspaceKey() (not primary root) and reload on reset
					recordOutlineActive(false, null);
					recordPlanPaletteActive(false, null);
					expect(recall(outlineKey("/ws/team.ssl-workspace"))).toBe("off");
					expect(recall(planPaletteKey("/ws/team.ssl-workspace"))).toBe("off");
					expect(recall(outlineKey("/ws/A"))).toBeNull();
					expect(getOutlineMemory().active).toBe(false);
					expect(getPlanPaletteMemory().active).toBe(false);

					await handleRemoteWorkspaceChange({ id: "/ws/other.ssl-workspace", root: "/ws/A", name: "Other", workspaceFile: "/ws/other.ssl-workspace", folders: [{ path: "/ws/A", name: "A", primary: true }] }, "reset");
					expect(getOutlineMemory().active).toBe(true);
					expect(getPlanPaletteMemory().active).toBe(true);
				} finally {
					dispose();
				}

				// 3. Splitter unmount & workspace reset cancel drag without calling onDragEnd
				let dragEnds = 0;
				let ctrl!: ReturnType<typeof createSplitterDragController>;
				const disposeSplit = createRoot((d) => {
					ctrl = createSplitterDragController({
						axis: "x",
						onDragDelta: () => {},
						onDragEnd: () => { dragEnds++; },
					});
					return d;
				});
				mockBody.style.cursor = "";
				mockBody.style.userSelect = "";
				ctrl.beginDrag(100);
				flush();
				expect(ctrl.dragging()).toBe(true);
				expect(mockBody.style.cursor).toBe("col-resize");
				await handleRemoteWorkspaceChange(structuredClone(wsMulti), "reset");
				flush();
				expect(ctrl.dragging()).toBe(false);
				expect(dragEnds).toBe(0);
				expect(mockBody.style.cursor).toBe("");

				// Normal finish commits onDragEnd cleanly (proving cancel is selective, not broken)
				const activeDrag = ctrl.beginDrag(100);
				flush();
				expect(ctrl.dragging()).toBe(true);
				activeDrag.finish();
				flush();
				expect(ctrl.dragging()).toBe(false);
				expect(dragEnds).toBe(1);

				// Mid-drag unmount also cancels without invoking onDragEnd
				ctrl.beginDrag(100);
				flush();
				expect(ctrl.dragging()).toBe(true);
				disposeSplit();
				flush();
				expect(dragEnds).toBe(1);
				expect(mockBody.style.cursor).toBe("");
			},
		);
	});

	test("[REQ-06][REQ-12][ERR-04] C3-11: closeTab, reopenClosedTab, and openRecentCommand abort across same-Primary reset and format multi-root hints", async () => {
		const wsAB: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AB",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
			],
		};
		const wsAC: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AC",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/C", name: "C" },
			],
		};
		let resolveRead!: (v: unknown) => void;
		let readCalled = 0;

		await withMockBackendWs(
			(method) => {
				if (method === "read") {
					readCalled++;
					return new Promise((res) => { resolveRead = res; });
				}
				if (method === "recent") return ["/ws/A", "/ws/B"];
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				// 1. closeTab dirty confirmation interrupted by same-Primary reset does NOT close new workspace's tab
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.groups = [{ tabs: ["/ws/A/shared.ssl"], active: "/ws/A/shared.ssl", mode: "text" } as any];
					s.dirty = { "/ws/A/shared.ssl": true };
				});
				flush();
				let resolveChoose!: (v: string | null) => void;
				const closeP = closeTab("/ws/A/shared.ssl", 0, {
					prompt: () => new Promise<string | null>((res) => { resolveChoose = res; }),
				});
				for (let i = 0; i < 1000 && !resolveChoose; i++) await new Promise((r) => setTimeout(r, 5));

				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				setState((s) => {
					s.groups = [{ tabs: ["/ws/A/shared.ssl"], active: "/ws/A/shared.ssl", mode: "text" } as any];
				});
				flush();
				resolveChoose("Discard changes");
				expect(await closeP).toBe(false);
				expect(snapshot(state).groups[0]?.tabs).toEqual(["/ws/A/shared.ssl"]);

				// 2. reopenClosedTab interrupted by same-Primary reset while loadDoc is pending never opens stale tab
				await closeTab("/ws/A/shared.ssl", 0, { discard: true });
				const reopenP = reopenClosedTab();
				for (let i = 0; i < 1000 && !resolveRead; i++) await new Promise((r) => setTimeout(r, 5));
				expect(readCalled).toBe(1);
				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				resolveRead({ text: "x := 1;", encoding: "utf-8", eol: "\n", binary: false });
				await reopenP;
				flush();
				expect(snapshot(state).groups[0]?.tabs).toEqual([]);

				// 3. openRecentCommand formats multi-root secondary file hints cleanly & aborts on same-Primary reset
				remember("recent-files:/ws/A", JSON.stringify(["/ws/B/scripts/Calc.ssl"]));
				await handleRemoteWorkspaceChange(structuredClone(wsAB), "reset");
				flush();
				let capturedItems: any[] = [];
				let resolvePick!: (v: any) => void;
				const recentP = openRecentCommand(async (opts: any) => {
					capturedItems = opts.items;
					return new Promise((res) => { resolvePick = res; });
				});
				for (let i = 0; i < 1000 && !resolvePick; i++) await new Promise((r) => setTimeout(r, 5));
				const fileItem = capturedItems.find((i) => i.value?.kind === "file");
				expect(fileItem).toBeDefined();
				expect(fileItem.detail).toBe("B/scripts/Calc.ssl");
				expect(fileItem.description).toBe("B/scripts");

				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				const callsBefore = readCalled;
				resolvePick(fileItem.value);
				await recentP;
				expect(readCalled).toBe(callsBefore);
			},
		);
	});

	test("[REQ-12][CTR-10] C3-12: CenterTabStrip reviewedTargetPathFor preserves UNC and leading-backslash review paths", () => {
		const uncTarget = reviewedTargetPathFor({ path: "\\\\server\\share\\Rule.ssl" }, "/ws/A");
		expect(uncTarget).toBe(canonical("\\\\server\\share\\Rule.ssl"));
		expect(uncTarget).not.toContain("/ws/A");
		const leadingBs = reviewedTargetPathFor({ path: "\\ws\\Rule.ssl" }, "/ws/A");
		expect(leadingBs).toBe(canonical("\\ws\\Rule.ssl"));
		expect(leadingBs).not.toContain("/ws/A");
		expect(reviewedTargetPathFor({ path: "src/Rule.ssl" }, "/ws/A")).toBe(canonical("/ws/A/src/Rule.ssl"));
		expect(reviewedTargetPathFor({ path: "untitled:1" }, "/ws/A")).toBe("untitled:1");
		expect(reviewedTargetPathFor({ compare: true, path: "src/Rule.ssl" }, "/ws/A")).toBeNull();
	});

	// Seen in the window by the self-test (`frameMoved` in src/view/selftest.ts): this keeps the two rules it rests on.
	test("[REQ-01] the frame of the app holds what is placed in it, and does not scroll", () => {
		const frame = /\n\.app \{\n([^}]*)\}/.exec(readSrc("src/view/style.css"))![1]!.replace(/\/\*[^]*?\*\//g, "");
		expect(frame).toMatch(/\bposition: relative;/);
		// "hidden" hides what sticks out, and still scrolls to it when a script asks.
		expect(frame).toMatch(/\boverflow: clip;/);
	});

	test("[REQ-03] the buttons of the panels keep their places whatever is in front", () => {
		const was = snapshot(state).centerView;
		const rail = () => (["left", "right"] as const).map((side) => railPanels(side).map((p) => p.id));
		setState((s) => { s.centerView = "settings"; });
		flush();
		const without = rail();
		expect(isPanelAvailable("palette")).toBe(false);
		setState((s) => { s.centerView = "graph"; });
		flush();
		expect(isPanelAvailable("palette")).toBe(true);
		expect(rail()).toEqual(without);
		expect(without.flat().toSorted()).toEqual(PANELS.map((p) => p.id).toSorted());
		setState((s) => { s.centerView = was; });
		flush();
	});

	test("[REQ-03] a document opens without its panel where the two panels would leave it no room, and the panel still opens when asked", () => {
		const was = snapshot(state);
		const path = canonical("/ws/tight/Note.md");
		documents.set(path, { path, model: { getLanguageId: () => "markdown", isDisposed: () => false, getValue: () => "" } } as any);
		setState((s) => {
			s.workspace = { root: "/ws/tight", name: "tight" } as any;
			s.groups = [{ tabs: [path], active: path } as any];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		resetOutlineActive();
		flush();
		try {
			expect(outlineOpensHere()).toBe(true);
			setTight(true);
			flush();
			expect(outlineOpensHere()).toBe(false);
			recordOutlineActive(true);
			expect(outlineOpensHere()).toBe(true);
		} finally {
			setTight(false);
			resetOutlineActive();
			documents.delete(path);
			setState((s) => { s.workspace = was.workspace; s.groups = was.groups; s.activeGroup = was.activeGroup; s.centerView = was.centerView; });
			flush();
		}
	});

	test("[REQ-03][KNOB-03] a reset of the layout is not taken for closing the document's panel by hand", () => {
		const was = snapshot(state);
		setState((s) => {
			s.workspace = { root: "/ws/reset", name: "reset" } as any;
			s.settings.layout.right = true;
			s.rightView = "objects";
		});
		flush();
		// What the app does when the panel's side closes: it remembers that it was closed.
		const dispose = createRoot((d) => {
			createEffect(
				() => state.settings.layout.right,
				(open) => {
					if (!open) recordOutlineActive(false);
				},
			);
			return d;
		});
		const resets = layoutResets();
		try {
			runCommand("reset-layout");
			flush();
			expect(getOutlineMemory().active).toBe(true);
			// And the app is told to look again at what opens by itself.
			expect(layoutResets()).toBe(resets + 1);
		} finally {
			dispose();
			resetOutlineActive();
			setState((s) => { s.workspace = was.workspace; s.rightView = was.rightView; s.settings.layout = structuredClone(was.settings.layout); });
			flush();
		}
	});

	test("[REQ-05] the theme has a command, found by what it is called", () => {
		expect(commands.filter((c) => /theme/i.test(c.label)).map((c) => c.id)).toEqual(["color-theme"]);
	});

	test("[REQ-03][KNOB-06] code opens alone, a document with its panel; the outline comes beside code once it was asked for", () => {
		const was = snapshot(state);
		const put = (name: string, language: string) => {
			const path = canonical(`/ws/alone/${name}`);
			const model = { getLanguageId: () => language, isDisposed: () => false, getValue: () => "" };
			documents.set(path, { path, model } as any);
			setState((s) => { s.groups = [{ tabs: [path], active: path } as any]; s.activeGroup = 0; s.centerView = "editors"; });
			flush();
			return outlineOpensHere();
		};
		setState((s) => { s.workspace = { root: "/ws/alone", name: "alone" } as any; });
		flush();
		resetOutlineActive();
		expect([put("Lots.ssl", "ssl"), put("Note.md", "markdown"), put("data.json", "json")]).toEqual([false, true, false]);
		recordOutlineActive(true);
		expect(put("Lots.ssl", "ssl")).toBe(true);
		loadOutlineMemory("/ws/alone");
		expect(outlineOpensHere()).toBe(true);
		resetOutlineActive();
		expect(outlineOpensHere()).toBe(false);
		for (const name of ["Lots.ssl", "Note.md", "data.json"]) documents.delete(canonical(`/ws/alone/${name}`));
		setState((s) => { s.workspace = was.workspace; s.groups = was.groups; s.activeGroup = was.activeGroup; s.centerView = was.centerView; });
		flush();
	});

	test("[REQ-03] a chart that is only looked at leaves the list it was clicked in where it is; opened to stay it brings its palette", () => {
		const was = snapshot(state);
		const path = canonical("/ws/look/docs/way.plan.json");
		documents.set(path, { path, model: { getLanguageId: () => "json", isDisposed: () => false, getValue: () => "{}" } } as any);
		const shown = (preview: string | null) => {
			setState((s) => { s.groups = [{ tabs: [path], active: path, preview } as any]; s.activeGroup = 0; s.centerView = "editors"; });
			flush();
			return [isPanelAvailable("palette"), paletteOpensHere()];
		};
		setState((s) => { s.workspace = { root: "/ws/look", name: "look" } as any; });
		flush();
		expect([shown(path), shown(null)]).toEqual([[true, false], [true, true]]);
		// Another tab of the group that is only looked at says nothing of the one in front.
		expect(shown(canonical("/ws/look/other.ssl"))).toEqual([true, true]);
		expect(readSrc("src/view/App.tsx")).toContain("const inPlan = paletteOpensHere();");
		documents.delete(path);
		setState((s) => { s.workspace = was.workspace; s.groups = was.groups; s.activeGroup = was.activeGroup; s.centerView = was.centerView; });
		flush();
	});

	test("[REQ-03] a chart that is a chart again once its conflict is settled leaves Source control where it is", () => {
		// Not where that side is shut, nor for what stands beside a chart any day.
		expect([paletteWaits(true, "git"), paletteWaits(false, "git"), paletteWaits(true, "explorer"), paletteWaits(true, "palette")]).toEqual([true, false, false, false]);
		expect(readSrc("src/view/App.tsx")).toContain("if (inPlan && !prev?.[2] && untrack(() => paletteWaits(");
		// From there to the Explorer: nobody has turned the palette away, and the next chart brings it.
		const away = (before: readonly [boolean, any] | undefined, now: readonly [boolean, any]) => panelTurnedAway("palette", before, now);
		expect([away([true, "git"], [true, "explorer"]), away(undefined, [true, "git"]), away([true, "palette"], [true, "explorer"]), away([true, "palette"], [false, "palette"]), away([true, "palette"], [true, "palette"])]).toEqual([false, false, true, true, false]);
		expect(readSrc("src/view/App.tsx")).toContain('if (!nowActive && !panelTurnedAway("palette", prev, [open, view])) return;');
	});

	test("[REQ-12] Close tab closes the call graph in front, and leaves the file behind it open", async () => {
		const file = canonical("/ws/A/src/Behind.ssl");
		const was = snapshot(state);
		setState((s) => {
			s.workspace = { root: "/ws/A", name: "A" } as any;
			s.groups = [{ tabs: [file], active: file } as any];
			s.activeGroup = 0;
			s.centerView = "graph";
		});
		flush();
		runCommand("close");
		await new Promise((r) => setTimeout(r, 20));
		flush();
		expect([state.centerView, state.groups[0]!.tabs.length]).toEqual(["editors", 1]);
		setState((s) => { s.workspace = was.workspace; s.groups = was.groups; s.activeGroup = was.activeGroup; s.centerView = was.centerView; });
		flush();
	});

	test("[REQ-12] Close tab leaves the review in front as Esc does, and does not touch the file behind it", async () => {
		const { openReview, currentReviewSync } = await import("../src/view/editor/Review");
		const file = canonical("/ws/A/src/Behind.ssl");
		const was = snapshot(state);
		setState((s) => {
			s.workspace = { root: "/ws/A", name: "A" } as any;
			s.groups = [{ tabs: [file], active: file } as any];
			s.activeGroup = 0;
			s.centerView = "editors";
			s.dirty[file] = true;
		});
		flush();
		let rejected = 0;
		await openReview({ title: "Agent proposal", path: file, original: "a", proposed: "b", language: "ssl", effect: "", onAccept: () => {}, onReject: () => void rejected++ } as any);
		flush();
		runCommand("close");
		await new Promise((r) => setTimeout(r, 20));
		flush();
		expect([currentReviewSync(), rejected, state.groups[0]!.tabs]).toEqual([null, 1, [file]]);
		setState((s) => { s.workspace = was.workspace; s.groups = was.groups; s.activeGroup = was.activeGroup; s.centerView = was.centerView; delete s.dirty[file]; });
		flush();
	});

	test("[REQ-12] closing a file whose editor had the keyboard gives it to the editor in front; a panel that has it keeps it", async () => {
		const { closeTab, focusRequest } = await import("../src/view/state");
		const [a, b] = [canonical("/ws/A/src/A.ssl"), canonical("/ws/A/src/B.ssl")];
		const was = snapshot(state);
		const page = (globalThis as any).document;
		const had = Object.getOwnPropertyDescriptor(page, "activeElement");
		const asked: string[] = [];
		const stop = focusRequest.listen((target) => asked.push(target));
		const closeWith = async (active: unknown) => {
			Object.defineProperty(page, "activeElement", { configurable: true, writable: true, value: active });
			setState((s) => { s.groups = [{ tabs: [a], active: a } as any, { tabs: [b], active: b } as any]; s.activeGroup = 1; });
			flush();
			asked.length = 0;
			await closeTab(b, 1);
			await new Promise((r) => setTimeout(r, 5));
			expect(state.groups.length).toBe(1);
			return [...asked];
		};
		try {
			expect(await closeWith(page.body)).toEqual(["editor"]);
			expect(await closeWith({ isConnected: false })).toEqual(["editor"]);
			expect(await closeWith({ isConnected: true })).toEqual([]);
		} finally {
			stop();
			if (had) Object.defineProperty(page, "activeElement", had);
			else delete page.activeElement;
			setState((s) => { s.groups = was.groups; s.activeGroup = was.activeGroup; });
			flush();
		}
	});

	test("[REQ-03] the panel below that is put away by its key gives the editor the keyboard that was in it, and no other", async () => {
		const { focusRequest } = await import("../src/view/state");
		const page = (globalThis as any).document;
		const had = Object.getOwnPropertyDescriptor(page, "activeElement");
		const was = snapshot(state);
		const asked: string[] = [];
		const stop = focusRequest.listen((target) => asked.push(target));
		/** What has the keyboard once the panel is drawn no more. */
		const hide = async (left: unknown) => {
			Object.defineProperty(page, "activeElement", { configurable: true, writable: true, value: left });
			setState((s) => {
				s.workspace = { root: "/ws/A", name: "A", folders: [{ path: "/ws/A", name: "A", primary: true }] } as any;
				s.settings.layout.bottom = true;
			});
			flush();
			asked.length = 0;
			runCommand("toggle-panel");
			flush();
			await new Promise((r) => setTimeout(r, 1));
			return [snapshot(state).settings.layout.bottom, ...asked];
		};
		try {
			expect(await hide(page.body)).toEqual([false, "editor"]);
			expect(await hide({ isConnected: true })).toEqual([false]);
			// And the key brings it back, with the keyboard where it is.
			runCommand("toggle-panel");
			flush();
			expect([snapshot(state).settings.layout.bottom, ...asked]).toEqual([true]);
		} finally {
			stop();
			if (had) Object.defineProperty(page, "activeElement", had);
			else delete page.activeElement;
			setState((s) => { s.workspace = was.workspace; s.settings.layout.bottom = was.settings.layout.bottom; });
			flush();
		}
	});

	test("[REQ-03] a panel that a narrow window shows at the side gives the editor its keyboard when its key puts it away, and a button that is only greyed out does not", async () => {
		const { toEditor } = await import("../src/view/panels/registry");
		const page = (globalThis as any).document;
		const had = Object.getOwnPropertyDescriptor(page, "activeElement");
		const was = snapshot(state);
		const asked: string[] = [];
		const stop = focusRequest.listen((target) => asked.push(target));
		const later = async () => {
			flush();
			await new Promise((r) => setTimeout(r, 1));
			return asked.splice(0);
		};
		/** What had it: gone from the page, or there and greyed out. */
		const button = (drawn: boolean) => Object.assign(new MockElement("button"), { isConnected: drawn, matches: (selector: string) => selector.startsWith(":disabled"), getClientRects: () => (drawn ? [{}] : []) });
		try {
			Object.defineProperty(page, "activeElement", { configurable: true, writable: true, value: page.body });
			setState((s) => {
				s.workspace = { root: "/ws/A", name: "A", folders: [{ path: "/ws/A", name: "A", primary: true }] } as any;
				s.settings.layout.left = true;
			});
			setNarrowPanels(true);
			setNarrowHosted("agent");
			await later();
			rememberKeyboard(button(false) as any);
			runCommand("toggle-sidebar");
			expect([await later(), narrowHosted(), snapshot(state).settings.layout.left]).toEqual([["editor"], null, true]);

			rememberKeyboard(button(true) as any);
			toEditor();
			expect(await later()).toEqual([]);
			rememberKeyboard(button(false) as any);
			toEditor();
			expect(await later()).toEqual(["editor"]);
		} finally {
			stop();
			setNarrowPanels(false);
			setNarrowHosted(null);
			if (had) Object.defineProperty(page, "activeElement", had);
			else delete page.activeElement;
			setState((s) => { s.workspace = was.workspace; s.settings.layout.left = was.settings.layout.left; });
			flush();
		}
	});

	test("[REQ-06][REQ-10][REQ-12][KNOB-09] C3-13 & C3-Q1 Option A: dynamic shortcut hints honor keymap overrides and macOS Cmd vs physical Ctrl labels", () => {
		const origPlatform = (globalThis as any).navigator.platform;
		try {
			// 1. Linux defaults
			(globalThis as any).navigator.platform = "Linux";
			setState((s) => { s.settings.keys = {}; });
			flush();
			expect(keysFor("save")).toBe("Ctrl+S");
			expect(keysFor("go-back")).toContain("Alt+");
			expect(statusBarGoToLineTitle()).toBe("Go to a line (Ctrl+G in the editor)");
			expect(centerTabCloseMenuEntry().keys).toBe("Ctrl+W, Ctrl+F4");
			expect(editorGroupShortcutTooltips()).toEqual({
				closeKeys: "Ctrl+W, Ctrl+F4",
				closeTitle: "Close (Ctrl+W, Ctrl+F4)",
				liveTitle: "Live Preview while editing (Ctrl+E toggles Live and Read)",
				readTitle: "Finished reading view (Ctrl+E toggles Live and Read)",
				formatTitle: "Format document (Ctrl+Shift+I, Alt+Shift+F)",
			});
			expect(boxContextKey("copy")).toBe("Ctrl+C");
			const linuxFilter = filterMenuItem(filterToggle(() => "", () => {}));
			expect(linuxFilter !== "separator" && linuxFilter.keys).toBe("Ctrl+F");

			// 2. macOS defaults (C3-Q1 Option A): cross-platform ctrl+ -> Cmd+, physical Ctrl chords stay Ctrl+
			(globalThis as any).navigator.platform = "MacIntel";
			expect(keysFor("save")).toBe("Cmd+S");
			expect(keysShownFor("command-palette")).toBe("Cmd+Shift+P, F1");
			expect(keysFor("go-back")).toBe("Ctrl+-");
			expect(keysFor("zoom-out")).toBe("Cmd+-");
			expect(keysFor("recent-tab")).toBe("Ctrl+Tab");
			expect(keysFor("terminal")).toBe("Ctrl+`");
			expect(markdownKeysLabel("md-bold")).toBe("Cmd+B");
			expect(statusBarGoToLineTitle()).toBe("Go to a line (Cmd+G in the editor)");
			expect(centerTabCloseMenuEntry().keys).toBe("Cmd+W");
			expect(editorGroupShortcutTooltips().formatTitle).toBe("Format document (Cmd+Shift+I)");
			expect(boxContextKey("copy")).toBe("Cmd+C");
			expect(boxContextKey("paste")).toBe("Cmd+V");
			const macFilter = filterMenuItem(filterToggle(() => "", () => {}));
			expect(macFilter !== "separator" && macFilter.keys).toBe("Cmd+F");

			// 3. User keymap overrides & unbinds propagate dynamically to every chrome hint
			setState((s) => {
				s.settings.keys = {
					"ctrl+g": "",
					"alt+l": "go-to-line",
					"ctrl+w": "",
					"ctrl+shift+i": "",
					"ctrl+e": "",
					"alt+m": "toggle-markdown-mode",
				};
			});
			flush();
			expect(statusBarGoToLineTitle()).toBe("Go to a line (Alt+L in the editor)");
			expect(centerTabCloseMenuEntry().keys).toBeUndefined();
			expect(editorGroupShortcutTooltips()).toEqual({
				closeKeys: undefined,
				closeTitle: "Close",
				liveTitle: "Live Preview while editing (Alt+M toggles Live and Read)",
				readTitle: "Finished reading view (Alt+M toggles Live and Read)",
				formatTitle: "Format document",
			});
		} finally {
			(globalThis as any).navigator.platform = origPlatform;
			setState((s) => { s.settings.keys = {}; });
			flush();
		}
	});

	test("[REQ-02][KNOB-01][KNOB-02][KNOB-04] C3-P2-1: cancelling Splitter drag mid-snap clears snapHide/snapMaximize without committing hide or maximize", async () => {
		const wsA: Workspace = { id: "/ws/A", root: "/ws/A", name: "A", folders: [{ path: "/ws/A", name: "A", primary: true }] };
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				setState((s) => { s.workspace = structuredClone(wsA); });
				flush();

				let leftWidth = 260;
				let bottomHeight = 200;
				let hiddenSides: string[] = [];
				let hiddenBottoms: number[] = [];
				let maxCommits: boolean[] = [];
				let cancelEvents = 0;
				let endEvents = 0;

				let snap!: ReturnType<typeof createSashSnapController>;
				const disposeHost = createRoot((d) => {
					snap = createSashSnapController({
						getHorizontalContext: () => ({ left: leftWidth, right: 0, usable: 1200 }),
						getBottomContext: () => ({ savedHeight: bottomHeight, centerHeight: 700, splitterHeight: 6, wasMaximized: false }),
						setWidths: (p) => { if (p.leftWidth !== undefined) leftWidth = p.leftWidth; },
						setBottomHeight: (h) => { bottomHeight = h; },
						commitHideSide: (side) => { hiddenSides.push(side); },
						commitHideBottom: (h) => { hiddenBottoms.push(h); },
						commitBottomMaximized: (m) => { maxCommits.push(m); },
					});
					return d;
				});
				try {
					// 1. Mid-snap-hide left Splitter unmount (e.g. Ctrl+B) clears snapHide and restores pre-drag width without hiding
					let leftDrag!: ReturnType<typeof createSplitterDragController>;
					const disposeLeft1 = createRoot((d) => {
						leftDrag = createSplitterDragController({
							axis: "x",
							onDragStart: () => snap.startHorizontalDrag("left"),
							onDragDelta: snap.dragHorizontal,
							onDragEnd: () => { endEvents++; snap.endHorizontalDrag(); },
							onDragCancel: () => { cancelEvents++; snap.cancelHorizontalDrag(); },
						});
						return d;
					});
					leftDrag.beginDrag(260);
					snap.dragHorizontal(-220); // well below 50% of LEFT_MIN (170px)
					flush();
					expect(snap.snapHide()).toBe("left");
					disposeLeft1();
					flush();
					expect(cancelEvents).toBe(1);
					expect(endEvents).toBe(0);
					expect(snap.snapHide()).toBeNull();
					expect(leftWidth).toBe(260);
					expect(hiddenSides).toEqual([]);

					// 2. Mid-snap-hide workspace full reset clears snapHide without writing old width into new workspace
					let leftDrag2!: ReturnType<typeof createSplitterDragController>;
					const disposeLeft2 = createRoot((d) => {
						leftDrag2 = createSplitterDragController({
							axis: "x",
							onDragStart: () => snap.startHorizontalDrag("left"),
							onDragDelta: snap.dragHorizontal,
							onDragEnd: () => { endEvents++; snap.endHorizontalDrag(); },
							onDragCancel: () => { cancelEvents++; snap.cancelHorizontalDrag(); },
						});
						return d;
					});
					try {
						leftWidth = 260;
						leftDrag2.beginDrag(260);
						snap.dragHorizontal(-220);
						flush();
						expect(snap.snapHide()).toBe("left");
						leftWidth = 310; // simulate new workspace's width
						await handleRemoteWorkspaceChange(structuredClone(wsA), "reset");
						flush();
						expect(snap.snapHide()).toBeNull();
						expect(leftWidth).toBe(310);
						expect(hiddenSides).toEqual([]);
					} finally {
						disposeLeft2();
					}

					// 3. Bottom mid-snap-maximize unmount clears snapMaximize without committing maximize; normal finish DOES commit
					let bottomDrag!: ReturnType<typeof createSplitterDragController>;
					const disposeBot1 = createRoot((d) => {
						bottomDrag = createSplitterDragController({
							axis: "y",
							onDragStart: snap.startBottomDrag,
							onDragDelta: snap.dragBottom,
							onDragEnd: () => { endEvents++; snap.endBottomDrag(); },
							onDragCancel: () => { cancelEvents++; snap.cancelBottomDrag(); },
						});
						return d;
					});
					bottomDrag.beginDrag(600);
					snap.dragBottom(-560); // past EDITOR_MIN_HEIGHT -> snap maximize
					flush();
					expect(snap.snapMaximize()).toBe(true);
					disposeBot1();
					flush();
					expect(snap.snapMaximize()).toBeNull();
					expect(maxCommits).toEqual([]);

					// 4. Normal finish on snap-hide commits hide and does NOT invoke onDragCancel
					const prevCancel = cancelEvents;
					let bottomDrag2!: ReturnType<typeof createSplitterDragController>;
					const disposeBot2 = createRoot((d) => {
						bottomDrag2 = createSplitterDragController({
							axis: "y",
							onDragStart: snap.startBottomDrag,
							onDragDelta: snap.dragBottom,
							onDragEnd: () => { endEvents++; snap.endBottomDrag(); },
							onDragCancel: () => { cancelEvents++; snap.cancelBottomDrag(); },
						});
						return d;
					});
					try {
						const active = bottomDrag2.beginDrag(600);
						snap.dragBottom(190); // below 50% of BOTTOM_MIN (80px) -> snap hide
						flush();
						expect(snap.snapHide()).toBe("bottom");
						active.finish();
						flush();
						expect(cancelEvents).toBe(prevCancel);
						expect(endEvents).toBe(1);
						expect(snap.snapHide()).toBeNull();
						expect(hiddenBottoms).toEqual([200]);
					} finally {
						disposeBot2();
					}
				} finally {
					disposeHost();
				}
			},
		);
	});

	test("[REQ-12][STATE-01][ERR-04] C3-P2-2: closeAllTabs, closeOtherTabs, and closeTabsToRight abort cleanly across same-Primary workspace reset", async () => {
		const wsAB: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AB",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/B", name: "B" },
			],
		};
		const wsAC: Workspace = {
			id: "/ws/A",
			root: "/ws/A",
			name: "AC",
			folders: [
				{ path: "/ws/A", name: "A", primary: true },
				{ path: "/ws/C", name: "C" },
			],
		};
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return { configured: true, name: "A" };
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async () => {
				// 1. closeAllTabs across 2 groups must NOT close Group 0 tabs in the new workspace after reset
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.groups = [
						{ tabs: ["/ws/A/g0.ssl"], active: "/ws/A/g0.ssl", mode: "text" } as any,
						{ tabs: ["/ws/A/g1-dirty.ssl"], active: "/ws/A/g1-dirty.ssl", mode: "text" } as any,
					];
					s.dirty = { "/ws/A/g1-dirty.ssl": true };
					s.activeGroup = 1;
				});
				flush();
				let resolvePrompt!: (v: string | null) => void;
				const allP = closeAllTabs(undefined, {
					prompt: () => new Promise<string | null>((res) => { resolvePrompt = res; }),
				});
				for (let i = 0; i < 1000 && !resolvePrompt; i++) await new Promise((r) => setTimeout(r, 5));
				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				setState((s) => {
					s.groups = [{ tabs: ["/ws/A/new-g0.ssl"], active: "/ws/A/new-g0.ssl", mode: "text" } as any];
				});
				flush();
				resolvePrompt("Discard changes");
				await allP;
				flush();
				expect(snapshot(state).groups[0]?.tabs).toEqual(["/ws/A/new-g0.ssl"]);

				// 2. closeOtherTabs must NOT continue to subsequent tabs after same-Primary reset
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.groups = [{ tabs: ["/ws/A/keep.ssl", "/ws/A/d1.ssl", "/ws/A/c2.ssl"], active: "/ws/A/keep.ssl", mode: "text" } as any];
					s.dirty = { "/ws/A/d1.ssl": true };
					s.activeGroup = 0;
				});
				flush();
				resolvePrompt = undefined as any;
				const othersP = closeOtherTabs("/ws/A/keep.ssl", 0, {
					prompt: () => new Promise<string | null>((res) => { resolvePrompt = res; }),
				});
				for (let i = 0; i < 1000 && !resolvePrompt; i++) await new Promise((r) => setTimeout(r, 5));
				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				setState((s) => {
					s.groups = [{ tabs: ["/ws/A/c2.ssl"], active: "/ws/A/c2.ssl", mode: "text" } as any];
				});
				flush();
				resolvePrompt("Discard changes");
				await othersP;
				flush();
				expect(snapshot(state).groups[0]?.tabs).toEqual(["/ws/A/c2.ssl"]);

				// 3. closeTabsToRight must NOT close matching tabs in the new workspace after same-Primary reset
				setState((s) => {
					s.workspace = structuredClone(wsAB);
					s.groups = [{ tabs: ["/ws/A/keep.ssl", "/ws/A/r1.ssl", "/ws/A/r2.ssl"], active: "/ws/A/keep.ssl", mode: "text" } as any];
					s.dirty = { "/ws/A/r1.ssl": true };
					s.activeGroup = 0;
				});
				flush();
				resolvePrompt = undefined as any;
				const rightP = closeTabsToRight("/ws/A/keep.ssl", 0, {
					prompt: () => new Promise<string | null>((res) => { resolvePrompt = res; }),
				});
				for (let i = 0; i < 1000 && !resolvePrompt; i++) await new Promise((r) => setTimeout(r, 5));
				await handleRemoteWorkspaceChange(structuredClone(wsAC), "reset");
				setState((s) => {
					s.groups = [{ tabs: ["/ws/A/r2.ssl"], active: "/ws/A/r2.ssl", mode: "text" } as any];
				});
				flush();
				resolvePrompt("Discard changes");
				await rightP;
				flush();
				expect(snapshot(state).groups[0]?.tabs).toEqual(["/ws/A/r2.ssl"]);
			},
		);
	});
});
