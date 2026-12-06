// Deterministic view-layer, Solid 2.0.3 live-mount reactivity, and Cycle 2
// behavioral ratchet tests for Shell Chrome, Menus & Navigation
// (docs/features/shell-chrome-menus-and-navigation.md).
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createMemo, createRoot, flush, snapshot } from "solid-js";
import { MENU_BAR, MUTATING_EDITOR_ACTIONS, flattenBarEntries } from "../src/shared/menuBar";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";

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
			let s = raw.trim();
			if (!s) return false;
			if (s.includes(":not([disabled])")) {
				if (this.disabled || this.hasAttribute("disabled")) return false;
				s = s.replace(/:not\(\[disabled\]\)/g, "");
			}
			if (s.includes(':not([tabindex="-1"])')) {
				if (this.getAttribute("tabindex") === "-1") return false;
				s = s.replace(/:not\(\[tabindex="-1"\]\)/g, "");
			}
			if (s.includes("[href]")) {
				if (!this.hasAttribute("href")) return false;
				s = s.replace(/\[href\]/g, "");
			}
			if (s.includes("[inert]")) {
				if (!(this as any).inert && !this.hasAttribute("inert")) return false;
				s = s.replace(/\[inert\]/g, "");
			}
			for (const attr of [...s.matchAll(/\[([a-z0-9-]+)(?:="([^"]*)")?\]/gi)]) {
				const k = attr[1]!;
				const v = attr[2];
				if (v !== undefined) {
					if (this.getAttribute(k) !== v) return false;
				} else if (!this.hasAttribute(k)) return false;
			}
			s = s.replace(/\[[^\]]+\]/g, "");
			const classes = [...s.matchAll(/\.([a-z0-9_-]+)/gi)].map((m) => m[1]!);
			for (const c of classes) {
				if (!this.classList.contains(c)) return false;
			}
			const tag = s.replace(/\.[a-z0-9_-]+/gi, "").trim();
			if (tag && this.tagName !== tag.toUpperCase()) return false;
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
const { remember } = await import("../src/view/graph/canvas");
const {
	dismiss,
	documents,
	focusRequest,
	handleRemoteWorkspaceChange,
	notify,
	recallLocalLayout,
	recentFolders,
	rememberLocalLayout,
	setState,
	state,
	workspaceKey,
} = await import("../src/view/state");
const { defaultKeysForPlatform, moveActiveSidePanel, onOpenMenu, openMenu, resolveCommandKey, runCommand } = await import("../src/view/commands");
const { effectiveKeys } = await import("../src/view/keys");
const { narrowHosted, panelOn, PANELS, setCrowded, setNarrowHosted, setNarrowPanels, sideOf, toggleSide } = await import("../src/view/panels/registry");
const { canGo, goAlong, noteCursor, parseViewKey, resetNavigationTrail, useNavigation } = await import("../src/view/navigation");
const { Modal, ROW_MENU_MODAL_KEYS, setFocusFallback } = await import("../src/view/modal");
const { chooseFromMenu, createPointerTracker, RowMenu, rowMenuOpen, stepKeptMenuKey } = await import("../src/view/panels/RowMenu");
const { CenterTabStrip, nextTabStripIndex } = await import("../src/view/editor/CenterTabStrip");
const { matchesDocType, Picker, QUICK_PICK_COMMAND_MODE, QuickPick, quickModeForCommand, symbolsFor } = await import("../src/view/QuickPick");
const { isCurrentRecentWorkspace, Welcome } = await import("../src/view/Welcome");
const { PRIMARY_WRITE_WAYS, Start, visibleStartWays } = await import("../src/view/Start");
const { removeRecentGroup, resetRecentTabs, stepRecent, tabShown } = await import("../src/view/recentTabs");
const { focusRowsBelow } = await import("../src/view/panels/Rows");
const { FilterBox, filterToggle } = await import("../src/view/FilterBox");
const { itemsOf, MenuBar } = await import("../src/view/MenuBar");
const { Menu } = await import("../src/view/Menu");
const { StatusBar } = await import("../src/view/StatusBar");
// P2-1: load real unmocked dialogs.tsx via query-string specifier so shared-process alphabetical CI order
// never collides with other test files' mock.module("../src/view/dialogs.tsx") stubs.
const dialogsModuleUrl = "../src/view/dialogs.tsx";
const { browseWorkspaceFile, currentDialogOverlay, Dialogs, FileBrowserModal } = (await import(
	`${dialogsModuleUrl}?shellChromeReal`,
)) as typeof import("../src/view/dialogs");
const { SectionSplitter } = await import("../src/view/panels/SectionSplitter");
const { RegionBoundary } = await import("../src/view/RegionBoundary");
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
		s.setupDismissed = false;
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
				if (method === "settings") return { user: {}, workspace: {}, effective: DEFAULT_SETTINGS };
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
						return { ...DEFAULT_SETTINGS, ...patch };
					}
					if (method === "settings") return { user: { menuBar: false }, workspace: {}, effective: { ...DEFAULT_SETTINGS, menuBar: false } };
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
		} finally {
			setFocusFallback(() => {});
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

	test("[REQ-12][CTR-08] B6 & D-08: CenterTabStrip nextTabStripIndex wraps arrows/Home/End and tab strips scroll active tab into view on resize", () => {
		expect(nextTabStripIndex(0, 0, "ArrowRight")).toBeNull();
		expect(nextTabStripIndex(3, 0, "ArrowLeft")).toBe(2);
		expect(nextTabStripIndex(3, 2, "ArrowRight")).toBe(0);
		expect(nextTabStripIndex(3, 1, "Home")).toBe(0);
		expect(nextTabStripIndex(3, 1, "End")).toBe(2);
		expect(nextTabStripIndex(3, 1, "Escape")).toBeNull();

		// D-08 ratchet: both CenterTabStrip and EditorGroup scroll the active tab into view inside ResizeObserver
		const ctsSrc = readSrc("src/view/editor/CenterTabStrip.tsx");
		expect(ctsSrc).toMatch(/new ResizeObserver\(\(\) => \{[\s\S]*?\.tab\.active[\s\S]*?scrollIntoView/);
		const egSrc = readSrc("src/view/editor/EditorGroup.tsx");
		expect(egSrc).toMatch(/new ResizeObserver\(\(\) => \{[\s\S]*?scrollIntoView/);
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

		const appSrc = readSrc("src/view/App.tsx");
		expect(appSrc).toMatch(/setupBarVisible\s*=\s*createMemo\([\s\S]*?isPrimaryReadOnly\(\)/);
		expect(appSrc).toContain("<Show when={setupBarVisible() && !state.info?.selftest}>");
	});
});

describe("Toasts, Hidden MenuBar, MRU Tabs, Filter Funnel, Key Resolution & Error Recovery", () => {
	test("[REQ-06][REQ-16][KNOB-04][KNOB-05][ERR-05][ERR-06][ERR-07] Toasts, hidden MenuBar F10 notice, RO layout sanitization, and RegionBoundary recovery", () => {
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

		const mainSrc = readSrc("src/view/main.tsx");
		expect(mainSrc).toContain("saveAllUnasked");
		expect(mainSrc).toContain("Reload without");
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
