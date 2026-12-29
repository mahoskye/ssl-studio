// View-layer runtime, real Solid 2.0.3 createRoot mounted diagnostics, bridges,
// SVG export, Palette, MenuBar, Read-Only, multi-root, async-race, 27-theme WCAG AA
// contrast, and architectural contract assurance tests for Blocks View & Call Graph
// (docs/features/blocks-view-and-call-graph.md).
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, flush, onCleanup, snapshot, untrack } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { TEMPLATES } from "../src/shared/houseStyle";
import { MENU_BAR } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Settings, type Workspace } from "../src/shared/protocol";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import type { ActiveGraphBridge } from "../src/view/graph/graphBridge";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { regionNameRefusal } from "../src/view/blocks/model";

const ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const between = (src: string, start: string, end: string) => {
	const a = src.indexOf(start);
	const b = src.indexOf(end, a + start.length);
	if (a < 0 || b < 0) throw new Error(`Missing anchor: ${start} .. ${end}`);
	return src.slice(a, b);
};

const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const toHex = (r: number, g: number, b: number) =>
	"#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const mixHex = (aHex: string, pct: number, bHex: string) => {
	const a = hex(aHex);
	const b = hex(bHex);
	return toHex(a[0]! * pct + b[0]! * (1 - pct), a[1]! * pct + b[1]! * (1 - pct), a[2]! * pct + b[2]! * (1 - pct));
};

class MiniSvgNode {
	tagName: string;
	attrs = new Map<string, string>();
	children: MiniSvgNode[] = [];
	parentElement: MiniSvgNode | null = null;
	textContent = "";
	constructor(tagName: string, attrs: Record<string, string> = {}, textContent = "") {
		this.tagName = tagName;
		for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
		this.textContent = textContent;
	}
	appendChild(c: MiniSvgNode) {
		c.parentElement = this;
		this.children.push(c);
		return c;
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, v);
	}
	removeAttribute(k: string) {
		this.attrs.delete(k);
	}
	remove() {
		if (!this.parentElement) return;
		const i = this.parentElement.children.indexOf(this);
		if (i >= 0) this.parentElement.children.splice(i, 1);
		this.parentElement = null;
	}
	cloneNode(deep = false): MiniSvgNode {
		const copy = new MiniSvgNode(this.tagName, Object.fromEntries(this.attrs), this.textContent);
		if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true));
		return copy;
	}
	querySelector(sel: string): MiniSvgNode | null {
		if (sel === ":scope > g[transform]") return this.children.find((c) => c.tagName === "g" && c.attrs.has("transform")) ?? null;
		if (sel === ":scope > defs") return this.children.find((c) => c.tagName === "defs") ?? null;
		return null;
	}
	querySelectorAll(list: string): MiniSvgNode[] {
		const classes = list.split(",").map((s) => s.trim().replace(/^\./, ""));
		const out: MiniSvgNode[] = [];
		const walk = (n: MiniSvgNode) => {
			for (const c of n.children) {
				const cls = (c.attrs.get("class") ?? "").split(/\s+/);
				if (classes.some((want) => cls.includes(want))) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	serialize(): string {
		const attrStr = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join("");
		const inner = this.textContent + this.children.map((c) => c.serialize()).join("");
		return `<${this.tagName}${attrStr}>${inner}</${this.tagName}>`;
	}
}

function makeFakeModel(initial: string, language = "ssl", fsPath = "/ws/Sample.ssl") {
	let text = initial;
	let ver = 1;
	let disposed = false;
	const normalized = fsPath.replace(/\\/g, "/");
	const uri = {
		scheme: "file",
		fsPath,
		path: normalized,
		toString: () => `file://${normalized.startsWith("/") ? "" : "/"}${normalized}`,
	};
	const listeners = new Set<() => void>();
	return {
		uri,
		getLanguageId: () => language,
		getValue: () => text,
		setValue(next: string) {
			text = next;
			ver++;
			for (const l of listeners) l();
		},
		getVersionId: () => ver,
		getAlternativeVersionId: () => ver,
		getLineCount: () => text.split("\n").length,
		getLinesContent: () => text.split("\n"),
		getOptions: () => ({ insertSpaces: true, tabSize: 4 }),
		getLineContent: (n: number) => text.split("\n")[n - 1] ?? "",
		getLineMaxColumn: (n: number) => (text.split("\n")[n - 1] ?? "").length + 1,
		getEOL: () => "\n",
		getFullModelRange: () => {
			const lines = text.split("\n");
			return { startLineNumber: 1, startColumn: 1, endLineNumber: lines.length, endColumn: (lines.at(-1) ?? "").length + 1 };
		},
		getPositionAt: (offset: number) => {
			const before = text.slice(0, Math.max(0, Math.min(offset, text.length)));
			const parts = before.split("\n");
			return { lineNumber: parts.length, column: (parts.at(-1) ?? "").length + 1 };
		},
		getOffsetAt: (pos: { lineNumber: number; column: number }) => {
			const lines = text.split("\n");
			let off = 0;
			for (let i = 0; i < pos.lineNumber - 1 && i < lines.length; i++) off += lines[i]!.length + 1;
			return Math.min(text.length, off + Math.max(0, pos.column - 1));
		},
		getValueInRange: () => text,
		pushStackElement() {},
		pushEditOperations(_sel: any, edits: { range?: any; text?: string | null }[]) {
			for (const e of edits) {
				if (typeof e.text !== "string") continue;
				if (e.range?.startLineNumber) {
					const lines = text.split("\n");
					const toOff = (ln: number, col: number) => {
						let off = 0;
						for (let i = 0; i < ln - 1 && i < lines.length; i++) off += lines[i]!.length + 1;
						return Math.min(text.length, off + Math.max(0, col - 1));
					};
					const start = toOff(e.range.startLineNumber, e.range.startColumn);
					const end = toOff(e.range.endLineNumber, e.range.endColumn);
					text = text.slice(0, start) + e.text + text.slice(end);
				} else {
					text = e.text;
				}
			}
			ver++;
			for (const l of listeners) l();
			return null;
		},
		applyEdits(edits: { text?: string | null }[]) {
			if (edits.length === 1 && typeof edits[0]!.text === "string") {
				text = edits[0]!.text;
			}
			ver++;
			for (const l of listeners) l();
		},
		undo() {
			ver++;
		},
		redo() {
			ver++;
		},
		onDidChangeContent(cb: () => void) {
			listeners.add(cb);
			return { dispose: () => void listeners.delete(cb) };
		},
		isDisposed: () => disposed,
		dispose() {
			disposed = true;
			listeners.clear();
		},
	};
}

// =============================================================================
// Full globalThis Descriptor Hygiene & Shared Test Harness (D13)
// =============================================================================
const GLOBAL_KEYS = [
	"localStorage",
	"location",
	"window",
	"document",
	"self",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
	"getComputedStyle",
	"XMLSerializer",
	"HTMLElement",
	"HTMLInputElement",
	"HTMLTextAreaElement",
	"SVGElement",
	"Element",
	"Node",
	"CSS",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const memStorage = new Map<string, string>();
let reducedMotion = false;
let viewportWidth = 1280;
let viewportHeight = 900;
const windowListeners = new Map<string, Set<(...args: any[]) => void>>();
const resizeObservers: Array<{ cb: () => void; targets: Set<any>; disconnected: boolean }> = [];

function installBrowserShims() {
	const makeEl = (tag: string): any => ({
		tagName: tag.toUpperCase(),
		style: {} as Record<string, string>,
		dataset: {} as Record<string, string>,
		classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
		isConnected: true,
		scrollTop: 0,
		offsetWidth: 280,
		offsetHeight: 28,
		offsetParent: {},
		children: [],
		getBoundingClientRect: () => ({ left: 40, top: 80, right: 320, bottom: 108, width: 280, height: 28 }),
		querySelector: () => null,
		querySelectorAll: () => [],
		closest: () => null,
		contains: () => false,
		append() {},
		appendChild(c: any) {
			return c;
		},
		remove() {},
		focus() {},
		select() {},
		blur() {},
		scrollIntoView() {},
		addEventListener() {},
		removeEventListener() {},
		getContext: () => null,
	});
	const loc = { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" };
	(globalThis as any).localStorage = {
		getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
		setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
		removeItem: (k: string) => void memStorage.delete(k),
		clear: () => memStorage.clear(),
	};
	(globalThis as any).location = loc;
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		get innerWidth() {
			return viewportWidth;
		},
		get innerHeight() {
			return viewportHeight;
		},
		location: loc,
		addEventListener(type: string, fn: (...args: any[]) => void) {
			let set = windowListeners.get(type);
			if (!set) windowListeners.set(type, (set = new Set()));
			set.add(fn);
		},
		removeEventListener(type: string, fn: (...args: any[]) => void) {
			windowListeners.get(type)?.delete(fn);
		},
		getSelection: () => null,
		matchMedia: (q: string) => ({
			matches: q.includes("prefers-reduced-motion") ? reducedMotion : false,
			addEventListener() {},
			removeEventListener() {},
		}),
	};
	(globalThis as any).document = {
		documentElement: makeEl("html"),
		head: makeEl("head"),
		body: makeEl("body"),
		activeElement: null,
		createElement: (tag: string) => makeEl(tag),
		getElementById: () => null,
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
	(globalThis as any).self = globalThis;
	(globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
	(globalThis as any).ResizeObserver = class {
		private record: { cb: () => void; targets: Set<any>; disconnected: boolean };
		constructor(cb: () => void) {
			this.record = { cb, targets: new Set(), disconnected: false };
			resizeObservers.push(this.record);
		}
		observe(el: any) {
			this.record.targets.add(el);
		}
		disconnect() {
			this.record.disconnected = true;
		}
	};
	(globalThis as any).CSS = { escape: (s: string) => s };
	if (typeof (globalThis as any).HTMLElement === "undefined") (globalThis as any).HTMLElement = class {};
	if (typeof (globalThis as any).HTMLInputElement === "undefined") (globalThis as any).HTMLInputElement = class extends (globalThis as any).HTMLElement {};
	if (typeof (globalThis as any).HTMLTextAreaElement === "undefined") (globalThis as any).HTMLTextAreaElement = class extends (globalThis as any).HTMLElement {};
	if (typeof (globalThis as any).SVGElement === "undefined") (globalThis as any).SVGElement = class {};
	if (typeof (globalThis as any).Element === "undefined") (globalThis as any).Element = class {};
	if (typeof (globalThis as any).Node === "undefined") (globalThis as any).Node = class {};
}

async function captureSolidDiagnostics(fn: () => Promise<void> | void): Promise<string[]> {
	const found: string[] = [];
	const origWarn = console.warn;
	const origErr = console.error;
	const inspect = (args: unknown[]) => {
		const msg = args.map(String).join(" ");
		if (
			msg.includes("STRICT_READ_UNTRACKED") ||
			msg.includes("PRIMITIVE_IN_EFFECT_CALLBACK") ||
			msg.includes("REACTIVE_WRITE_IN_OWNED_SCOPE") ||
			msg.includes("ReferenceError") ||
			msg.includes("TypeError")
		) {
			const stack = (new Error().stack ?? "").split("\n").slice(2, 10).join(" | ");
			found.push(`${msg} @ ${stack}`);
		}
	};
	console.warn = (...args: unknown[]) => inspect(args);
	console.error = (...args: unknown[]) => inspect(args);
	try {
		await fn();
	} finally {
		console.warn = origWarn;
		console.error = origErr;
	}
	return found;
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

let stateMod: typeof import("../src/view/state");
let backendMod: typeof import("../src/view/backend");
let blocksBridgeMod: typeof import("../src/view/blocks/blocksBridge");
let blocksViewMod: typeof import("../src/view/blocks/BlocksView");
let graphBridgeMod: typeof import("../src/view/graph/graphBridge");
let graphViewMod: typeof import("../src/view/graph/GraphView");
let finderMod: typeof import("../src/view/graph/Finder");
let loadGraphMod: typeof import("../src/view/graph/load");
let minimapMod: typeof import("../src/view/graph/Minimap");
let pictureMod: typeof import("../src/view/graph/picture");
let paletteMod: typeof import("../src/view/panels/Palette");
let projectMod: typeof import("../src/view/project");
let registryMod: typeof import("../src/view/panels/registry");
let reviewMod: typeof import("../src/view/editor/Review");
let sessionMod: typeof import("../src/view/lsp/session");
let menuBarMod: typeof import("../src/view/MenuBar");

let prevWorkspace: Workspace | null = null;
let prevSettings: Settings = structuredClone(DEFAULT_SETTINGS);

async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (pushEvent: (event: string, payload: unknown) => void) => Promise<T>,
): Promise<T> {
	const clients = new Set<any>();
	// Calls the mock is still answering, and when it last heard one: teardown waits for the app to go quiet
	// instead of cutting off whatever the last pushed event set going (slow macOS runners took longer than a
	// fixed sleep, and the cut-off calls failed the run).
	let inFlight = 0;
	let lastActivity = Date.now();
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
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				inFlight++;
				lastActivity = Date.now();
				try {
					const result = await handler(call.method, call.args);
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (e: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(e?.message ?? e) }));
				} finally {
					inFlight--;
					lastActivity = Date.now();
				}
			},
		},
	});
	const prevHost = (globalThis as any).location.host;
	(globalThis as any).location.host = `127.0.0.1:${server.port}`;
	const pushEvent = (event: string, payload: unknown) => {
		const msg = JSON.stringify({ event, payload });
		for (const c of clients) c.send(msg);
	};
	try {
		await backendMod.connect();
		return await fn(pushEvent);
	} finally {
		// Quiet means nothing being answered and nothing new for 50 ms; give up after 5 s rather than hang.
		const giveUpAt = Date.now() + 5000;
		while (Date.now() < giveUpAt && (inFlight > 0 || Date.now() - lastActivity < 50)) {
			await new Promise((r) => setTimeout(r, 10));
		}
		backendMod.disconnectForTest();
		(globalThis as any).location.host = prevHost;
		server.stop(true);
	}
}

let activeLocalOverlay: DialogOverlay | null = null;
const localDialogQueue = DialogQueue.unified((o) => {
	activeLocalOverlay = o;
});
const localPrompts = {
	ask: (title: string, value = "", options?: { secret?: boolean }) => localDialogQueue.ask(title, value, options),
	choose: (title: string, buttons: string[], options?: { danger?: string; details?: Record<string, string> }) =>
		localDialogQueue.choose(title, buttons, options),
};

/**
 * Waits until `ready()` holds, flushing Solid between looks, for at most `timeoutMs` (under the 5 s a test may take). A fixed sleep here was a
 * guess at how long the app takes, and slow macOS runners outlasted it. It does not throw: the `expect` after it
 * says what was not reached.
 */
async function waitUntil(ready: () => boolean, timeoutMs = 3000) {
	const deadline = Date.now() + timeoutMs;
	flush();
	while (!ready() && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 10));
		flush();
	}
}

async function waitForOverlay(timeoutMs = 300) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		flush();
		if (activeLocalOverlay) return activeLocalOverlay;
		await new Promise((r) => setTimeout(r, 5));
	}
	return activeLocalOverlay;
}

function dismissCurrentOverlay(value: any = null) {
	const cur = activeLocalOverlay;
	if (!cur) return;
	if (cur.kind === "dialog") {
		if (value === null) localDialogQueue.finishOverlay(cur, null);
		else if (typeof value === "object" && "button" in value) localDialogQueue.finishOverlay(cur, value);
		else localDialogQueue.finishOverlay(cur, cur.input ? { button: "OK", value: String(value) } : { button: String(value), value: "" });
	} else {
		localDialogQueue.finishOverlay(cur, value);
	}
	flush();
}

beforeAll(async () => {
	for (const key of GLOBAL_KEYS) savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
	installBrowserShims();

	mock.module(resolve(ROOT, "src/view/graph/graphExtra.css"), () => ({}));
	mock.module(resolve(ROOT, "src/view/plan/planExtra.css"), () => ({}));
	mock.module(`${resolve(ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
	mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
	mock.module("monaco-editor/features/register.all", () => ({}));
	mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
	for (const lang of [
		"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat",
		"javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb",
		"razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
		"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
	]) {
		mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
	}
	class FakeRange {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
		static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
			return new FakeRange(a.lineNumber, a.column, b.lineNumber, b.column);
		}
	}
	const noopProxy = (base: Record<string, any> = {}): any =>
		new Proxy(base, {
			get(target, prop) {
				if (prop in target) return target[prop as any];
				return () => ({ dispose() {} });
			},
		});
	mock.module("monaco-editor/editor/editor.api", () => ({
		Range: FakeRange,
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
		KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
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
			colorize: async (t: string) => t,
			getEditors: () => [],
			getModels: () => [],
			getModel: () => null,
			createModel: (val: string, lang?: string) => makeFakeModel(val, lang ?? "ssl"),
			createDiffEditor: () => ({
				setModel() {},
				getOriginalEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null }),
				getModifiedEditor: () => ({ createContextKey() {}, focus() {}, getModel: () => null }),
				onDidUpdateDiff: () => ({ dispose() {} }),
				getLineChanges: () => [],
				updateOptions() {},
				layout() {},
				dispose() {},
			}),
			onDidCreateModel: () => ({ dispose() {} }),
			onDidChangeMarkers: () => ({ dispose() {} }),
			setModelMarkers() {},
			getModelMarkers: () => [],
			registerEditorOpener: () => ({ dispose() {} }),
		}),
	}));

	stateMod = await import("../src/view/state");
	backendMod = await import("../src/view/backend");
	blocksBridgeMod = await import("../src/view/blocks/blocksBridge");
	blocksViewMod = await import("../src/view/blocks/BlocksView");
	graphBridgeMod = await import("../src/view/graph/graphBridge");
	graphViewMod = await import("../src/view/graph/GraphView");
	finderMod = await import("../src/view/graph/Finder");
	loadGraphMod = await import("../src/view/graph/load");
	minimapMod = await import("../src/view/graph/Minimap");
	pictureMod = await import("../src/view/graph/picture");
	paletteMod = await import("../src/view/panels/Palette");
	projectMod = await import("../src/view/project");
	registryMod = await import("../src/view/panels/registry");
	reviewMod = await import("../src/view/editor/Review");
	sessionMod = await import("../src/view/lsp/session");
	menuBarMod = await import("../src/view/MenuBar");

	prevWorkspace = snapshot(stateMod.state).workspace;
	prevSettings = structuredClone(snapshot(stateMod.state).settings);
});

beforeEach(() => {
	while (activeLocalOverlay) dismissCurrentOverlay(null);
	memStorage.clear();
	windowListeners.clear();
	resizeObservers.length = 0;
	reducedMotion = false;
	viewportWidth = 1280;
	viewportHeight = 900;
	reviewMod.closeReview();
	blocksBridgeMod.registerBlocksView(0, undefined);
	blocksViewMod.resetBlocksSessionCache();
	graphViewMod.resetGraphState();
	sessionMod.session.reset();
	stateMod.documents.clear();
	stateMod.forgetKeptRecord();
	stateMod.setState((s) => {
		s.workspace = null;
		s.project = null;
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.centerView = "editors";
		s.groups = [{ tabs: [], active: null, pinned: [], mode: "text" }];
		s.activeGroup = 0;
		s.dirty = {};
		s.conflicts = {};
		s.messages = [];
		s.lsp = { state: "stopped" };
		s.treeVersion = 0;
	});
	flush();
});

afterAll(() => {
	while (activeLocalOverlay) dismissCurrentOverlay(null);
	backendMod?.disconnectForTest();
	reviewMod?.closeReview();
	blocksBridgeMod?.registerBlocksView(0, undefined);
	blocksViewMod?.resetBlocksSessionCache();
	graphViewMod?.resetGraphState();
	sessionMod?.session.reset();
	stateMod?.documents.clear();
	stateMod?.forgetKeptRecord();
	if (stateMod) {
		stateMod.setState((s) => {
			s.workspace = prevWorkspace;
			s.settings = structuredClone(prevSettings);
			s.centerView = "editors";
			s.groups = [{ tabs: [], active: null, pinned: [], mode: "text" }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.messages = [];
			s.lsp = { state: "stopped" };
		});
		flush();
	}
	memStorage.clear();
	windowListeners.clear();
	resizeObservers.length = 0;
	for (const key of GLOBAL_KEYS) {
		const desc = savedDescriptors.get(key);
		if (desc) Object.defineProperty(globalThis, key, desc);
		else delete (globalThis as any)[key];
	}
});

// =============================================================================
// 1. REAL SOLID 2.0.3 createRoot MOUNT DIAGNOSTICS & CYCLE 2 RATCHETS (D1-D13)
// =============================================================================
describe("Cycle 2 Real Solid 2.0.3 Mounts & Adversarial Ratchets (D1-D13)", () => {
	test("[D13][REQ-01][REQ-03][REQ-11][REQ-15][REQ-16][REQ-20][REQ-22][STATE-04] Real createRoot mounts of BlocksView, GraphView, Finder, Minimap & Palette emit zero Solid 2.0.3 diagnostics and clean up bridges & listeners", async () => {
		const rootA = join("/ws", "eq-lab");
		const scriptPath = join(rootA, "src", "EqCalc.ssl");
		const model = makeFakeModel(":PROCEDURE CheckEq;\n\t:RETURN .T.;\n:ENDPROC;\n", "ssl", scriptPath);
		stateMod.documents.set(scriptPath, { path: scriptPath, model, mtime: 1, savedVersion: 1, savedText: model.getValue(), binary: false } as any);
		stateMod.setState((s) => {
			s.workspace = { root: rootA, name: "EqLab", folders: [{ path: rootA, name: "EqLab", primary: true, readOnly: false }] };
			s.centerView = "editors";
			s.groups = [{ tabs: [scriptPath], active: scriptPath, pinned: [], mode: "blocks" }];
			s.activeGroup = 0;
			s.lsp = { state: "stopped" };
		});
		flush();

		const diags = await captureSolidDiagnostics(async () => {
			let finderRef: (() => void) | undefined;
			const disposeBlocks = createRoot((d) => {
				blocksViewMod.BlocksView({ path: scriptPath, group: 0 });
				return d;
			});
			flush();
			expect(blocksBridgeMod.activeBlocksView()?.path).toBe(scriptPath);
			expect(typeof blocksBridgeMod.activeBlocksView()?.openFilter).toBe("function");

			const disposeGraph = createRoot((d) => {
				graphViewMod.GraphView();
				return d;
			});
			flush();
			// GraphView registers graphBridge only while centerView === "graph" (never hijacks Palette while hidden)
			expect(graphBridgeMod.activeGraphBridge()).toBeNull();

			const disposeFinder = createRoot((d) => {
				finderMod.Finder({
					choices: [{ id: "a", name: "CheckEq", where: "src/EqCalc.ssl" }],
					label: "Find procedure",
					title: "Find",
					placeholder: "Filter…",
					none: (q) => `No match for ${q}`,
					onChoose() {},
					onRef: (fn) => {
						finderRef = fn;
					},
				});
				return d;
			});
			const disposeMini = createRoot((d) => {
				minimapMod.Minimap({
					content: { width: 400, height: 300 },
					view: { x: 0, y: 0, scale: 1 },
					host: () => document.createElement("div") as any,
					boxes: [{ x: 10, y: 10, width: 100, height: 40, kind: "node" }],
					onMove() {},
				});
				return d;
			});
			const disposePalette = createRoot((d) => {
				paletteMod.Palette();
				return d;
			});
			flush();
			expect(typeof finderRef).toBe("function");

			// Switch centerView to graph to exercise Graph Palette mode & activeGraphBridge registration inside mounted Palette
			stateMod.setState((s) => {
				s.centerView = "graph";
			});
			flush();
			expect(graphBridgeMod.activeGraphBridge()).not.toBeNull();

			disposeBlocks();
			disposeGraph();
			disposeFinder();
			disposeMini();
			disposePalette();
			flush();
			expect(blocksBridgeMod.activeBlocksView()).toBeUndefined();
			expect(graphBridgeMod.activeGraphBridge()).toBeNull();
			expect(finderRef).toBeUndefined();
		});
		expect(diags).toEqual([]);
	});

	test("[D1][REQ-11][REQ-14][CTR-07][STATE-04][STATE-05] Call Graph stays mounted on live Save Workspace As / Primary promotion while active, and fully resets on same-key [A,B]->[A,C] full reset", async () => {
		const rootA = join("/ws", "eq-a");
		const rootB = join("/ws", "eq-b");
		const rootC = join("/ws", "eq-c");
		const wsAB: Workspace = {
			root: rootA,
			name: "EqA",
			folders: [
				{ path: rootA, name: "EqA", primary: true, readOnly: false },
				{ path: rootB, name: "EqB", primary: false, readOnly: false },
			],
		};
		const wsSaved: Workspace = {
			...wsAB,
			workspaceFile: join(rootA, "lab.ssl-workspace"),
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "EqA",
			folders: [
				{ path: rootA, name: "EqA", primary: true, readOnly: false },
				{ path: rootC, name: "EqC", primary: false, readOnly: false },
			],
		};

		// Exercise the exact App.tsx mount lifecycle contract under real Solid 2.0.3 reactivity + handleWorkspaceChanged
		await withMockBackendWs(
			(method) => {
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return null;
				if (method === "files") return [];
				if (method === "sizes") return {};
				return null;
			},
			async (pushEvent) => {
				stateMod.setState((s) => {
					s.workspace = wsAB;
					s.centerView = "graph";
				});
				flush();

				let mounted = false;
				let instance = 0;
				let resetCount = 0;
				const dispose = createRoot((d) => {
					const [graphMounted, setGraphMounted] = createSignal(false);
					const [graphInstance, setGraphInstance] = createSignal(1);
					const wsRoot = createMemo(() => stateMod.workspaceKey() || stateMod.state.workspace?.root);
					const stopReset = stateMod.onWorkspaceFullReset(() => {
						resetCount++;
						setGraphMounted(false);
						setGraphInstance((v) => v + 1);
						graphViewMod.resetGraphState();
					});
					createEffect(
						() => ({ m: graphMounted(), i: graphInstance() }),
						({ m, i }) => {
							mounted = m;
							instance = i;
						},
					);
					// Mirror App.tsx D1 fix: live workspaceKey change while active never blanks graphMounted
					onCleanup(stopReset);
					createEffect(
						() => wsRoot(),
						() => {
							if (!untrack(() => Boolean(stateMod.state.workspace) && stateMod.state.centerView === "graph")) {
								setGraphMounted(false);
								setGraphInstance((v) => v + 1);
							}
							graphViewMod.resetGraphState();
						},
						{ defer: true },
					);
					createEffect(
						() => ({ show: Boolean(stateMod.state.workspace) && stateMod.state.centerView === "graph", gen: graphInstance() }),
						({ show }: { show: boolean }) => {
							if (show) setGraphMounted(true);
						},
					);
					graphViewMod.GraphView();
					return d;
				});
				flush();
				expect(mounted).toBe(true);
				expect(instance).toBe(1);

				// 1. Live Save Workspace As changes workspaceKey() while centerView === "graph" -> stays mounted (never blanks!)
				stateMod.setState((s) => {
					s.workspace = wsSaved;
				});
				flush();
				expect(mounted).toBe(true);
				expect(graphBridgeMod.activeGraphBridge()).not.toBeNull();

				// 2. Same-Primary full workspace reset ([A, B] -> [A, C]) fires onWorkspaceFullReset & bumps instance
				stateMod.setState((s) => {
					s.workspace = wsAB;
				});
				flush();
				graphViewMod.setGraphTicketHighlight("EQ-01");
				flush();
				expect(graphViewMod.graphTicketHighlight()).toBe("EQ-01");
				pushEvent("workspaceChanged", { workspace: wsAC, reason: "reset" });
				// Wait for the reset itself rather than a fixed 40 ms, which a slow runner can outlast.
				await waitUntil(() => resetCount >= 1);
				flush();
				expect(resetCount).toBeGreaterThanOrEqual(1);
				expect(instance).toBeGreaterThan(1);
				expect(graphViewMod.graphTicketHighlight()).toBeNull();

				dispose();
				flush();
			},
		);

		// Verify App.tsx wires onWorkspaceFullReset, keyed graphInstance, and active-graph guard
		const appSrc = readSrc("src/view/App.tsx");
		const appMount = between(appSrc, "const [graphMounted, setGraphMounted] = createSignal(false);", "const layout = () => state.settings.layout;");
		expect(appMount).toContain("onWorkspaceFullReset");
		expect(appMount).toContain("graphInstance");
		expect(appMount).toContain("workspaceKey()");
		expect(appSrc).toContain("when={graphMounted() ? graphInstance() : 0} keyed");
	});

	test("[D2][P2-1][P3-1][P3-2][REQ-16][CTR-11] Finder portals .graph-find-list with fixed placement, preserves internal scrollTop, repositions on ResizeObserver sidebar toggles, and cleans up listeners", () => {
		// Exact 720x800 live Chromium repro: anchorLeft=570, listWidth=341, vw=720 -> offset=-199 -> [371, 712]
		const narrowOffset = finderMod.clampFinderListOffset(570, 341, 720, 8);
		expect(narrowOffset).toBe(-199);
		expect(570 + narrowOffset).toBeGreaterThanOrEqual(8);
		expect(570 + narrowOffset + 341).toBeLessThanOrEqual(720 - 8);

		// Normal wide viewport keeps left: 0 offset
		expect(finderMod.clampFinderListOffset(120, 280, 1440, 8)).toBe(0);
		// Left-edge negative anchor shifts right into margin
		expect(finderMod.clampFinderListOffset(2, 280, 720, 8)).toBe(6);
		// Non-finite or zero widths return 0 safely
		expect(finderMod.clampFinderListOffset(Number.NaN, 280, 720)).toBe(0);
		expect(finderMod.clampFinderListOffset(570, 0, 720)).toBe(0);

		// P2-1: placeFinderList computes fixed viewport coordinates that clear narrow .center + right Palette sidebar
		const withRightSidebar = finderMod.placeFinderList(
			{ left: 355, top: 68, bottom: 98 },
			{ width: 341.2, height: 224 },
			{ width: 1024, height: 800 },
			8,
		);
		expect(withRightSidebar.left).toBe(355);
		expect(withRightSidebar.top).toBe(102);
		expect(withRightSidebar.left + 341.2).toBeLessThanOrEqual(1024 - 8);

		// Flips upward when near bottom of short viewport
		const nearBottom = finderMod.placeFinderList(
			{ left: 570, top: 700, bottom: 730 },
			{ width: 341, height: 220 },
			{ width: 720, height: 800 },
			8,
		);
		expect(nearBottom.left).toBe(371);
		expect(nearBottom.top).toBeLessThan(700);
		expect(nearBottom.top).toBeGreaterThanOrEqual(8);

		// P3-1 & P3-2: bindFinderViewportTracking ignores internal dropdown scroll, reacts to external scroll & ResizeObserver sidebar reflow, and cleans up cleanly
		const NodeCtor = (globalThis as any).Node;
		const childLi = new NodeCtor();
		const externalContainer = new NodeCtor();
		const listEl: any = Object.assign(new NodeCtor(), {
			scrollTop: 60,
			style: { maxHeight: "147px", left: "270px", top: "166px" } as Record<string, string>,
			contains: (t: unknown) => t === listEl || t === childLi,
		});
		const graphBar: any = { tag: "graph-bar" };
		const centerEl: any = { tag: "center" };
		let anchorRect = { left: 270, top: 134, bottom: 162 };
		const boxEl: any = {
			parentElement: graphBar,
			closest: (sel: string) => (sel === ".graph-bar" ? graphBar : sel === ".center" ? centerEl : null),
			getBoundingClientRect: () => anchorRect,
		};
		let repositionCount = 0;
		const repositionSpy = () => {
			repositionCount++;
			const placed = finderMod.placeFinderList(anchorRect, { width: 341, height: 224 }, { width: 720, height: 800 }, 8);
			listEl.style.left = `${placed.left}px`;
			listEl.style.top = `${placed.top}px`;
		};

		resizeObservers.length = 0;
		const stopTracking = finderMod.bindFinderViewportTracking({
			getBox: () => boxEl,
			getList: () => listEl,
			reposition: repositionSpy,
		});
		expect(resizeObservers).toHaveLength(1);
		const ro = resizeObservers[0]!;
		expect(ro.targets.has(boxEl)).toBe(true);
		expect(ro.targets.has(graphBar)).toBe(true);
		expect(ro.targets.has(centerEl)).toBe(true);

		// P3-1: capture-phase scroll events from listEl or its child <li> MUST NOT invoke reposition() or reset scrollTop/maxHeight
		for (const fn of windowListeners.get("scroll") ?? []) fn({ target: listEl });
		for (const fn of windowListeners.get("scroll") ?? []) fn({ target: childLi });
		expect(repositionCount).toBe(0);
		expect(listEl.scrollTop).toBe(60);
		expect(listEl.style.maxHeight).toBe("147px");

		// External container scroll DOES trigger reposition()
		for (const fn of windowListeners.get("scroll") ?? []) fn({ target: externalContainer });
		expect(repositionCount).toBe(1);

		// P3-2: Ctrl+B sidebar collapse shifts anchor from left:270/bottom:162 -> left:53/bottom:133; ResizeObserver re-anchors immediately
		anchorRect = { left: 53, top: 105, bottom: 133 };
		ro.cb();
		expect(repositionCount).toBe(2);
		expect(listEl.style.left).toBe("53px");
		expect(listEl.style.top).toBe("137px");

		// P4-1: positionFinderElement re-clamps left after maxHeight/overflowY introduces a +10px scrollbar (341.2 -> 351.2 on 720px viewport)
		const scrollbarListEl: any = {
			style: {} as Record<string, string>,
			scrollTop: 48,
			scrollHeight: 222,
			get offsetWidth() {
				return this.style.maxHeight ? 351.2 : 341.2;
			},
			getBoundingClientRect() {
				return { width: this.style.maxHeight ? 351.2 : 341.2, height: this.style.maxHeight ? 147 : 222 };
			},
		};
		const narrowAnchorEl: any = {
			getBoundingClientRect: () => ({ left: 569.92, top: 72, bottom: 100.09, right: 680, width: 110.08, height: 28.09 }),
		};
		finderMod.positionFinderElement(narrowAnchorEl, scrollbarListEl, { width: 720, height: 260 }, 8);
		expect(scrollbarListEl.style.left).toBe("360.8px");
		expect(parseFloat(scrollbarListEl.style.left) + 351.2).toBeLessThanOrEqual(720 - 8);
		expect(scrollbarListEl.scrollTop).toBe(48);

		// Cleanup disconnects ResizeObserver and removes resize & scroll listeners
		stopTracking();
		expect(ro.disconnected).toBe(true);
		expect(windowListeners.get("resize")?.size ?? 0).toBe(0);
		expect(windowListeners.get("scroll")?.size ?? 0).toBe(0);

		// Finder renders .graph-find-list inside <Portal> with position: fixed, scrollTop preservation & scrollbar mousedown guard
		const finderSrc = readSrc("src/view/graph/Finder.tsx");
		expect(finderSrc).toContain("<Portal>");
		expect(finderSrc).toContain('listEl.style.position = "fixed";');
		expect(finderSrc).toContain('listEl.style.left = "0px";');
		expect(finderSrc).toContain("const prevScrollTop = listEl.scrollTop;");
		expect(finderSrc).toContain("positionFinderElement(");
		expect(finderSrc).toContain("bindFinderViewportTracking(");
		expect(finderSrc).toContain("onMouseDown={(e) => e.preventDefault()}");

		// Mounted Finder registers & unregisters onRef cleanly under Solid 2.0.3
		let focusFn: (() => void) | undefined;
		const dispose = createRoot((d) => {
			finderMod.Finder({
				choices: [{ id: "1", name: "RunEq", where: "src/Eq.ssl" }],
				label: "Find",
				title: "Find",
				placeholder: "Find…",
				none: () => "None",
				onChoose() {},
				onRef: (fn) => {
					focusFn = fn;
				},
			});
			return d;
		});
		flush();
		expect(typeof focusFn).toBe("function");
		focusFn?.();
		flush();
		dispose();
		flush();
		expect(focusFn).toBeUndefined();
		expect(windowListeners.get("resize")?.size ?? 0).toBe(0);
		expect(windowListeners.get("scroll")?.size ?? 0).toBe(0);
	});

	test("[D3][CTR-11] Single .block-ticket-pill CSS block, .graph-list-ticket-badge & .g-doc-pill pass WCAG AA >= 4.5:1 across all 27 themes (incl. Split Warm, Paper, Stone, Slate Dusk)", () => {
		const styleCss = readSrc("src/view/style.css");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const extraCss = readSrc("src/view/graph/graphExtra.css");

		// D3 regression guard: exactly ONE `.block-ticket-pill {` block in style.css (no stale duplicate overriding color/radius)
		const ticketPillBlocks = [...styleCss.matchAll(/\.block-ticket-pill\s*\{[^}]*\}/g)].map((m) => m[0]!);
		expect(ticketPillBlocks).toHaveLength(1);
		const ticketPillColorVar = ticketPillBlocks[0]!.match(/color:\s*var\((--[a-z-]+)\)/)?.[1];
		expect(ticketPillColorVar).toBe("--strong-fg");
		expect(ticketPillBlocks[0]!).toContain("border-radius: 999px");

		const badgeBlock = extraCss.match(/\.graph-list-ticket-badge\s*\{[^}]*\}/)?.[0] ?? "";
		const badgeColorVar = badgeBlock.match(/color:\s*var\((--[a-z-]+)\)/)?.[1];
		expect(badgeColorVar).toBeDefined();

		const docPillBlocks = [...graphSrc.matchAll(/class="g-doc-pill"[\s\S]{0,2500}?<\/g>/g)].map((m) => m[0]!);
		expect(docPillBlocks.length).toBe(2);
		const pillColorVars = docPillBlocks.flatMap((blk) => [...blk.matchAll(/fill:\s*"var\((--[a-z-]+)\)"/g)].map((m) => m[1]!));
		expect(pillColorVars.length).toBe(4);

		const allThemes = [
			{
				id: "classic-dark",
				bg: dark.colors["editor.background"]!,
				side: dark.colors["sideBar.background"]!,
				hover: dark.colors["list.hoverBackground"]!,
				selected: dark.colors["list.activeSelectionBackground"]!,
				acc: dark.colors["focusBorder"]!,
				fg: dark.colors["editor.foreground"]!,
				strong: dark.colors["tab.activeForeground"]!,
			},
			{
				id: "classic-light",
				bg: light.colors["editor.background"]!,
				side: light.colors["sideBar.background"]!,
				hover: light.colors["list.hoverBackground"]!,
				selected: light.colors["list.activeSelectionBackground"]!,
				acc: light.colors["focusBorder"]!,
				fg: light.colors["editor.foreground"]!,
				strong: light.colors["tab.activeForeground"]!,
			},
			...allOklchThemes().map((t) => ({
				id: t.id,
				bg: t.studio.editorBg ?? t.colors["editor.background"]!,
				side: t.studio.editorStripBg ?? t.colors["sideBar.background"]!,
				hover: t.studio.editorLineHl ?? t.studio.hover,
				selected: t.studio.editorLineHl ?? t.studio.selected,
				acc: t.studio.editorAccent ?? t.colors["focusBorder"]!,
				fg: t.studio.editorFg ?? t.colors["editor.foreground"]!,
				strong: t.studio.editorStrong ?? t.studio.strongFg,
			})),
		];
		const pickToken = (t: (typeof allThemes)[number], cssVar: string) => {
			if (cssVar === "--accent") return t.acc;
			if (cssVar === "--strong-fg") return t.strong;
			if (cssVar === "--fg") return t.fg;
			throw new Error(`Unexpected CSS var: ${cssVar}`);
		};

		const failures: string[] = [];
		for (const t of allThemes) {
			const pillFg = pickToken(t, ticketPillColorVar!);
			for (const [surfaceName, surf] of [
				["bg", t.bg],
				["side", t.side],
				["hover", t.hover],
				["selected", t.selected],
			] as const) {
				const restRatio = contrast(pillFg, mixHex(t.acc, 0.12, surf));
				const hoverRatio = contrast(pillFg, mixHex(t.acc, 0.18, surf));
				if (restRatio < TEXT) failures.push(`${t.id} block-ticket-pill rest on ${surfaceName}: ${restRatio.toFixed(2)}`);
				if (hoverRatio < TEXT) failures.push(`${t.id} block-ticket-pill hover on ${surfaceName}: ${hoverRatio.toFixed(2)}`);
			}
			const badgeFg = pickToken(t, badgeColorVar!);
			for (const [surfaceName, surf] of [
				["bg", t.bg],
				["side", t.side],
				["hover", t.hover],
			] as const) {
				const ratio = contrast(badgeFg, mixHex(t.acc, 0.1, surf));
				if (ratio < TEXT) failures.push(`${t.id} ticket-badge on ${surfaceName}: ${ratio.toFixed(2)}`);
			}
			for (const pv of pillColorVars) {
				const docPillFg = pickToken(t, pv);
				const ratio = contrast(docPillFg, mixHex(t.acc, 0.12, t.side));
				if (ratio < TEXT) failures.push(`${t.id} g-doc-pill (${pv}): ${ratio.toFixed(2)}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("[D4][REQ-04][REQ-08][CTR-04][CTR-05] MenuBar Edit -> Find enables & routes to BlocksView.openFilter, and BlocksView listens for Ctrl+F/Z/Y on .blocks container", () => {
		const rootA = join("/ws", "eq-lab");
		const scriptPath = join(rootA, "src", "EqCalc.ssl");
		const model = makeFakeModel(":PROCEDURE CheckEq;\n\t:RETURN .T.;\n:ENDPROC;\n", "ssl", scriptPath);
		stateMod.documents.set(scriptPath, { path: scriptPath, model, mtime: 1, savedVersion: 1, savedText: model.getValue(), binary: false } as any);
		stateMod.setState((s) => {
			s.workspace = { root: rootA, name: "EqLab", folders: [{ path: rootA, name: "EqLab", primary: true, readOnly: false }] };
			s.centerView = "editors";
			s.groups = [{ tabs: [scriptPath], active: scriptPath, pinned: [], mode: "blocks" }];
			s.activeGroup = 0;
		});
		flush();

		let openedFilter = 0;
		blocksBridgeMod.registerBlocksView(0, {
			path: scriptPath,
			insertText: () => true,
			openFilter: () => {
				openedFilter++;
				return true;
			},
		});
		flush();

		const editMenu = MENU_BAR.find((m) => m.name === "Edit")!;
		const editItems = menuBarMod.itemsOf(editMenu.entries, null);
		const findItem = editItems.find((it) => it !== "separator" && it.kind === "item" && it.label === "Find");
		expect(findItem !== "separator" && findItem?.kind).toBe("item");
		if (findItem && findItem !== "separator" && findItem.kind === "item") {
			expect(findItem.why).toBe("");
			findItem.run();
		}
		expect(openedFilter).toBe(1);

		// Structural check: BlocksView attaches onKeyDown={onKey} on outer .blocks, checks Ctrl+F before button early-return, and guards Shift/Alt modifiers (P2-3)
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		expect(src).toContain('<div class="blocks" onKeyDown={onKey}>');
		const onKey = between(src, "const onKey = (e: KeyboardEvent) => {", "let scroller:");
		expect(onKey.indexOf('key === "f"')).toBeLessThan(onKey.indexOf('closest("input, textarea, button, a")'));
		expect(onKey.indexOf('key === "z"')).toBeLessThan(onKey.indexOf('closest("input, textarea, button, a")'));
		expect(onKey).toContain("mod && !e.shiftKey && !e.altKey && key === \"f\"");
		expect(onKey).toContain("mod && !e.altKey && key === \"z\"");
		expect(onKey).toContain("mod && !e.shiftKey && !e.altKey && key === \"y\"");
		expect(onKey).toContain("inTextControl");
		expect(onKey).toContain("isPathReadOnly(props.path)");

		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		expect(graphSrc).not.toContain('(e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f"');
		expect(graphSrc).toContain('(e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f"');

		// The scripts nobody calls: chosen in the bar, found without the tests, listed, and each with a box in the picture.
		expect(graphSrc).toContain('<option value="uncalled">Scripts nobody calls</option>');
		expect(graphSrc).toContain("visible(g, filter(), isTestScript)");
		expect(graphSrc).toContain("return uncalledScripts(g, isTestScript).filter(");
		expect(graphSrc).toMatch(/<Show when=\{uncalled\(\)\}>\s*\{\(found\) => \(\s*<ul class="graph-uncalled">\s*<For each=\{found\(\)\}>/);
		expect(graphSrc).toContain("keep.nodes.has(`${s.path}#`) && hasOwnBox(g, s.path)");
	});

	test("[D5][KNOB-09][CTR-07][STATE-03] BlocksView clears module-level session caches via onWorkspaceFullReset even when unmounted across A->B->A or same-Primary [A,B]->[A,C]", async () => {
		const rootA = join("/ws", "eq-a");
		const rootB = join("/ws", "eq-b");
		const rootC = join("/ws", "eq-c");
		const wsAB: Workspace = {
			root: rootA,
			name: "EqA",
			folders: [
				{ path: rootA, name: "EqA", primary: true, readOnly: false },
				{ path: rootB, name: "EqB", primary: false, readOnly: false },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "EqA",
			folders: [
				{ path: rootA, name: "EqA", primary: true, readOnly: false },
				{ path: rootC, name: "EqC", primary: false, readOnly: false },
			],
		};
		const src = readSrc("src/view/blocks/BlocksView.tsx");
		expect(src).toContain("onWorkspaceFullReset(resetBlocksSessionCache)");
		const resetFn = between(src, "export function resetBlocksSessionCache(): void {", "onWorkspaceFullReset(resetBlocksSessionCache);");
		expect(resetFn).toContain("collapsedByPath.clear()");
		expect(resetFn).toContain("codeOpenByPath.clear()");
		expect(resetFn).toContain("scrollTopByPath.clear()");

		// Verify live onWorkspaceFullReset fires resetBlocksSessionCache on same-Primary [A,B]->[A,C] even with BlocksView unmounted
		let resetObserved = 0;
		const stop = stateMod.onWorkspaceFullReset(() => {
			resetObserved++;
		});
		try {
			await withMockBackendWs(
				(method) => {
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					if (method === "project") return null;
					if (method === "files") return [];
					return null;
				},
				async (pushEvent) => {
					stateMod.setState((s) => {
						s.workspace = wsAB;
					});
					flush();
					pushEvent("workspaceChanged", { workspace: wsAC, reason: "reset" });
					await waitUntil(() => resetObserved >= 1);
					flush();
					expect(resetObserved).toBeGreaterThanOrEqual(1);
				},
			);
		} finally {
			stop();
		}
	});

	test("[D6][REQ-11][STATE-05][ERR-02] session.supports('ssl/callGraph') is reactive across LSP initialize and reset so GraphView's capability banner never gets stuck", async () => {
		const rootA = join("/ws", "eq-lsp");
		let observedSupport: boolean | null = null as boolean | null;
		let memoRuns = 0;

		const dispose = createRoot((d) => {
			createEffect(
				() => sessionMod.session.supports("ssl/callGraph"),
				(v) => {
					memoRuns++;
					observedSupport = v;
				},
			);
			return d;
		});
		flush();
		expect(observedSupport).toBe(false);
		const runsBeforeInit = memoRuns;

		// Simulate real LSP initialize response populating experimental.ssl.callGraph = 1
		const origReq = sessionMod.session.client.request.bind(sessionMod.session.client);
		const origNotify = sessionMod.session.client.notify.bind(sessionMod.session.client);
		(sessionMod.session.client as any).request = async (method: string) => {
			if (method === "initialize") {
				return {
					serverInfo: { name: "starlims-lsp", version: "0.39.0" },
					capabilities: { experimental: { ssl: { callGraph: 1, syntaxTree: 1 } } },
				};
			}
			return null;
		};
		(sessionMod.session.client as any).notify = () => {};
		try {
			await sessionMod.session.start(rootA);
			flush();
			expect(memoRuns).toBeGreaterThan(runsBeforeInit);
			expect(observedSupport).toBe(true);

			// Reset clears capabilities reactively back to false
			sessionMod.session.reset();
			flush();
			expect(observedSupport).toBe(false);
		} finally {
			(sessionMod.session.client as any).request = origReq;
			(sessionMod.session.client as any).notify = origNotify;
			dispose();
			flush();
		}
	});

	test("[D7][REQ-19][CTR-06][CTR-09][STATE-09][ERR-08][ERR-09] savePicture normalizes paths (nested RO & escape), fires historyChanged, keeps history on overwrite, coordinates open buffers, cleans 0-byte orphans, and aborts on workspace switch", async () => {
		const origGetComputedStyle = (globalThis as any).getComputedStyle;
		const origXMLSerializer = (globalThis as any).XMLSerializer;
		(globalThis as any).getComputedStyle = () => ({
			getPropertyValue: (k: string) => (k === "--bg" ? "#fbf5ec" : k === "fill" ? "#1f1d1a" : ""),
		});
		(globalThis as any).XMLSerializer = class {
			serializeToString(node: MiniSvgNode) {
				return node.serialize();
			}
		};

		const svg = new MiniSvgNode("svg");
		const g = new MiniSvgNode("g", { transform: "translate(0,0)" });
		g.appendChild(new MiniSvgNode("rect", { class: "g-node", width: "40", height: "20" }));
		svg.appendChild(g);

		const rootA = join("/ws", "eq-pic");
		const frozenSub = join(rootA, "frozen");
		const wsMain: Workspace = {
			root: rootA,
			name: "EqPic",
			folders: [
				{ path: rootA, name: "EqPic", primary: true, readOnly: false },
				{ path: frozenSub, name: "FrozenSub", primary: false, readOnly: true },
			],
		};
		const wsOther: Workspace = {
			root: join("/ws", "eq-other"),
			name: "EqOther",
			folders: [{ path: join("/ws", "eq-other"), name: "EqOther", primary: true, readOnly: false }],
		};

		const createdPaths: string[] = [];
		const writtenPaths: string[] = [];
		const trashedPaths: string[] = [];
		const keptPaths: string[] = [];
		const historyEvents: string[] = [];
		const existingSet = new Set<string>();
		let failNextWrite = false;
		const stopHist = stateMod.historyChanged.listen((p) => historyEvents.push(p));

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "create") {
						const p = String(args[0]);
						if (existingSet.has(stateMod.canonical(p))) throw new Error("EEXIST: file already exists");
						createdPaths.push(p);
						return null;
					}
					if (method === "write") {
						const p = String(args[0]);
						if (failNextWrite) {
							failNextWrite = false;
							throw new Error("ENOSPC: disk full");
						}
						writtenPaths.push(p);
						return { mtime: 42 };
					}
					if (method === "sizes") {
						const paths = args[0] as string[];
						const out: Record<string, number> = {};
						for (const p of paths) out[p] = 0;
						return out;
					}
					if (method === "trash") {
						trashedPaths.push(String(args[0]));
						return null;
					}
					if (method === "read") return { path: String(args[0]), text: "<svg>old</svg>", mtime: 1 };
					if (method === "historyKeep") {
						keptPaths.push(String(args[0]));
						return true;
					}
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					return null;
				},
				async () => {
					stateMod.setState((s) => {
						s.workspace = wsMain;
						s.messages = [];
					});
					flush();

					// 1. Traversal escape (`../outside.svg`) refused cleanly
					const pEscape = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/call-graph.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("../outside.svg");
					await pEscape;
					expect(createdPaths).toHaveLength(0);
					expect(writtenPaths).toHaveLength(0);
					expect(snapshot(stateMod.state).messages.some((m) => m.kind === "error" && m.text.includes("inside the workspace"))).toBe(true);

					// 2. Normalized nested RO (`sub/../frozen/chart.svg`) refused cleanly
					stateMod.setState((s) => { s.messages = []; });
					const pNestedRo = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/call-graph.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("sub/../frozen/chart.svg");
					await pNestedRo;
					expect(createdPaths).toHaveLength(0);
					expect(snapshot(stateMod.state).messages.some((m) => m.text.includes("FrozenSub") && m.text.includes("read-only"))).toBe(true);

					// 3. Fresh closed file -> create + write + historyChanged + treeVersion bump
					const freshPath = join(rootA, "docs", "eq-graph.svg");
					const treeBefore = stateMod.state.treeVersion;
					const pFresh = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/eq-graph.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/eq-graph.svg");
					await pFresh;
					expect(stateMod.canonical(createdPaths[0]!)).toBe(stateMod.canonical(freshPath));
					expect(stateMod.canonical(writtenPaths[0]!)).toBe(stateMod.canonical(freshPath));
					expect(historyEvents).toContain(stateMod.canonical(freshPath));
					expect(stateMod.state.treeVersion).toBe(treeBefore + 1);

					// 4. Existing closed file -> prompts Replace, calls historyKeep BEFORE write, fires historyChanged
					existingSet.add(stateMod.canonical(freshPath));
					writtenPaths.length = 0;
					historyEvents.length = 0;
					const pReplace = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/eq-graph.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/eq-graph.svg");
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("Replace");
					await pReplace;
					expect(keptPaths.map(stateMod.canonical)).toContain(stateMod.canonical(freshPath));
					expect(writtenPaths.map(stateMod.canonical)).toContain(stateMod.canonical(freshPath));
					expect(historyEvents).toContain(stateMod.canonical(freshPath));

					// 5. Open binary buffer (existing on disk) -> refuses cleanly with error toast
					const binPath = join(rootA, "docs", "bin.svg");
					const binCanon = stateMod.canonical(binPath);
					existingSet.add(binCanon);
					stateMod.documents.set(binCanon, { path: binPath, model: makeFakeModel("", "plaintext", binPath), mtime: 1, savedVersion: 1, binary: { size: 99 } } as any);
					stateMod.setState((s) => { s.messages = []; });
					writtenPaths.length = 0;
					const pBin = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/bin.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/bin.svg");
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("Replace");
					await pBin;
					expect(writtenPaths).toHaveLength(0);
					expect(snapshot(stateMod.state).messages.some((m) => m.kind === "error" && m.text.includes("binary"))).toBe(true);
					stateMod.documents.delete(binCanon);

					// 5b. [P2-2] Open binary buffer whose disk file was externally deleted -> cleans up 0-byte orphan via backend.trash
					const ghostBinPath = join(rootA, "docs", "ghost-bin.svg");
					const ghostBinCanon = stateMod.canonical(ghostBinPath);
					stateMod.documents.set(ghostBinCanon, { path: ghostBinPath, model: makeFakeModel("", "plaintext", ghostBinPath), mtime: 1, savedVersion: 1, binary: { size: 64 } } as any);
					trashedPaths.length = 0;
					const pGhostBin = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/ghost-bin.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/ghost-bin.svg");
					await pGhostBin;
					expect(trashedPaths.map(stateMod.canonical)).toContain(ghostBinCanon);
					stateMod.documents.delete(ghostBinCanon);

					// 5c. [P2-2] Existing open text .svg buffer -> calls historyKeep BEFORE save, updates buffer & writes cleanly
					const openSvgPath = join(rootA, "docs", "open-chart.svg");
					const openSvgCanon = stateMod.canonical(openSvgPath);
					const openSvgModel = makeFakeModel("<svg>old</svg>", "xml", openSvgPath);
					existingSet.add(openSvgCanon);
					stateMod.documents.set(openSvgCanon, { path: openSvgPath, model: openSvgModel, mtime: 1, savedVersion: 1, savedText: "<svg>old</svg>", binary: false } as any);
					keptPaths.length = 0;
					writtenPaths.length = 0;
					const pOpenSvg = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/open-chart.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/open-chart.svg");
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("Replace");
					await pOpenSvg;
					expect(keptPaths.map(stateMod.canonical)).toContain(openSvgCanon);
					expect(openSvgModel.getValue()).toContain("<svg xmlns=");
					expect(writtenPaths.map(stateMod.canonical)).toContain(openSvgCanon);
					stateMod.documents.delete(openSvgCanon);

					// 6. Write failure after create cleans up 0-byte orphan via backend.trash
					failNextWrite = true;
					const orphanPath = join(rootA, "docs", "orphan.svg");
					const pOrphan = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/orphan.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					dismissCurrentOverlay("docs/orphan.svg");
					await pOrphan;
					expect(trashedPaths.map(stateMod.canonical)).toContain(stateMod.canonical(orphanPath));

					// 7. Workspace switch mid-prompt aborts cleanly
					writtenPaths.length = 0;
					const pSwitch = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "docs/switched.svg", localPrompts);
					expect(await waitForOverlay()).toBeTruthy();
					stateMod.setState((s) => { s.workspace = wsOther; });
					flush();
					dismissCurrentOverlay("docs/switched.svg");
					await pSwitch;
					expect(writtenPaths).toHaveLength(0);
				},
			);
		} finally {
			stopHist();
			(globalThis as any).getComputedStyle = origGetComputedStyle;
			(globalThis as any).XMLSerializer = origXMLSerializer;
		}
	});

	test("[D8][REQ-12][REQ-18][CTR-07][STATE-05] GraphView clears stale around-focus and Impact state when a secondary folder is removed live", async () => {
		const rootA = join("/ws", "eq-main");
		const rootB = join("/ws", "eq-lib");
		const scriptA = join(rootA, "src", "Main.ssl");
		const scriptB = join(rootB, "src", "LibHelper.ssl");
		const wsAB: Workspace = {
			root: rootA,
			name: "EqMain",
			folders: [
				{ path: rootA, name: "EqMain", primary: true, readOnly: false },
				{ path: rootB, name: "EqLib", primary: false, readOnly: false },
			],
		};
		const wsAOnly: Workspace = {
			root: rootA,
			name: "EqMain",
			folders: [{ path: rootA, name: "EqMain", primary: true, readOnly: false }],
		};

		const origCaps = sessionMod.session.capabilities;
		const origReq = sessionMod.session.request.bind(sessionMod.session);
		sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		(sessionMod.session as any).request = async (method: string) => {
			if (method === "ssl/callGraph") {
				return {
					scripts: [
						{ uri: makeUri("file", scriptA).toString(), procedures: [{ name: "MainEntry", range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } } }] },
						{ uri: makeUri("file", scriptB).toString(), procedures: [{ name: "CalcUnit", range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } } }] },
					],
					calls: [
						{ from: { uri: makeUri("file", scriptA).toString(), procedure: "MainEntry" }, to: { uri: makeUri("file", scriptB).toString(), procedure: "CalcUnit" }, kind: "DoProc" },
					],
				};
			}
			return null;
		};

		try {
			await withMockBackendWs(
				(method) => {
					if (method === "sizes") return { [scriptA]: 120, [scriptB]: 120 };
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					return null;
				},
				async () => {
					stateMod.setState((s) => {
						s.workspace = wsAB;
						s.centerView = "graph";
						s.lsp = { state: "running" };
					});
					flush();

					const diags = await captureSolidDiagnostics(async () => {
						const dispose = createRoot((d) => {
							graphViewMod.GraphView();
							return d;
						});
						try {
							flush();
							await waitUntil(() => graphBridgeMod.activeGraphBridge() !== null);
							flush();

							const bridge = graphBridgeMod.activeGraphBridge()!;
							expect(bridge).not.toBeNull();
							// Focus secondary folder B script -> enters "around" mode
							bridge.focusTarget(`${scriptB}#`);
							flush();
							expect(bridge.filterMode()).toBe("around");

							// Remove secondary folder B live (same Primary workspaceKey!) -> exits "around" cleanly
							stateMod.setState((s) => {
								s.workspace = wsAOnly;
							});
							flush();
							expect(bridge.filterMode()).toBe("all");
						} finally {
							dispose();
							flush();
						}
					});
					expect(diags).toEqual([]);
				},
			);
		} finally {
			sessionMod.session.capabilities = origCaps;
			(sessionMod.session as any).request = origReq;
		}
	});

	test("[D9][REQ-09][REQ-15][REQ-21][STATE-09] BlocksView scriptCalls ignores stale indexing retry after path change; GraphView & Palette guard async flows across unmount/reset", async () => {
		const rootA = join("/ws", "eq-race");
		const path1 = join(rootA, "src", "First.ssl");
		const path2 = join(rootA, "src", "Second.ssl");
		stateMod.documents.set(path1, { path: path1, model: makeFakeModel(":PROCEDURE One;\n:ENDPROC;\n", "ssl", path1), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.documents.set(path2, { path: path2, model: makeFakeModel(":PROCEDURE Two;\n:ENDPROC;\n", "ssl", path2), mtime: 1, savedVersion: 1, binary: false } as any);
		stateMod.setState((s) => {
			s.workspace = { root: rootA, name: "EqRace", folders: [{ path: rootA, name: "EqRace", primary: true, readOnly: false }] };
			s.lsp = { state: "running" };
		});
		flush();

		let resolveFirstCallGraph!: (v: any) => void;
		const requestedUris: string[] = [];
		const origCaps = sessionMod.session.capabilities;
		const origReq = sessionMod.session.request.bind(sessionMod.session);
		const origReady = (sessionMod.session as any).ready.bind(sessionMod.session);
		sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1, syntaxTree: 1 } } };
		(sessionMod.session as any).ready = async () => {};
		(sessionMod.session as any).request = (method: string, params: any) => {
			if (method === "ssl/syntaxTree") return Promise.resolve({ version: 1, nodes: [] });
			if (method === "ssl/callGraph") {
				const uri = String(params?.textDocument?.uri ?? "");
				requestedUris.push(uri);
				if (uri.includes("First.ssl")) {
					return new Promise((r) => {
						resolveFirstCallGraph = r;
					});
				}
				return Promise.resolve({ indexing: false, scripts: [], calls: [] });
			}
			return Promise.resolve(null);
		};

		try {
			const [activeScript, setActiveScript] = createSignal(path1);
			const dispose = createRoot((d) => {
				blocksViewMod.BlocksView({
					get path() {
						return activeScript();
					},
					group: 0,
				});
				return d;
			});
			flush();
			await waitUntil(() => requestedUris.some((u) => u.includes("First.ssl")));
			expect(requestedUris.some((u) => u.includes("First.ssl"))).toBe(true);

			// Switch props.path to Second.ssl BEFORE First.ssl's callGraph resolves with indexing: true
			setActiveScript(path2);
			flush();
			await waitUntil(() => requestedUris.some((u) => u.includes("Second.ssl")));
			const countBeforeResolve = requestedUris.length;
			resolveFirstCallGraph({ indexing: true, scripts: [], calls: [] });
			// A check that nothing more is asked for, so a fixed wait stays: a slow runner cannot fail it.
			await new Promise((r) => setTimeout(r, 680));
			// Zero stale retry requests for First.ssl should have fired!
			expect(requestedUris.slice(countBeforeResolve).some((u) => u.includes("First.ssl"))).toBe(false);

			dispose();
			flush();
		} finally {
			sessionMod.session.capabilities = origCaps;
			(sessionMod.session as any).request = origReq;
			(sessionMod.session as any).ready = origReady;
		}

		// Verify GraphView & Palette async unmount/workspace-switch guards
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const menuFn = between(graphSrc, "const openGraphNodeMenu =", "const legend = createMemo");
		expect(menuFn).toContain("const stillHere = () => !closed && currentFoldKey() === startWs && workspaceResetEpoch() === startEpoch && currentFoldersSig() === startFolders;");
		expect(menuFn.split("if (!stillHere()) return;").length).toBeGreaterThanOrEqual(5);

		const schemaFn = between(graphSrc, "const schemaTablesForScript =", "createEffect(");
		expect(schemaFn).toContain("workspaceResetEpoch() !== startEpoch");
		expect(schemaFn).toContain("schemaScanSeq !== startScan");

		const openDocFn = between(graphSrc, "const openGoverningDoc =", "let handledFocusReq = 0;");
		expect(openDocFn).toContain("workspaceResetEpoch() !== startEpoch");

		const paletteSrc = readSrc("src/view/panels/Palette.tsx");
		const showSnipFn = between(paletteSrc, "const showSnippet = (file: DocFile) => {", "const copy = async");
		expect(showSnipFn).toContain("if (paletteDisposed || workspaceResetEpoch() !== startEpoch || untrack(wsKey) !== startWs || state.treeVersion !== startTree) return;");
		expect(showSnipFn.indexOf("paletteDisposed")).toBeLessThan(showSnipFn.indexOf("snippetCache.set("));
	});

	describe("[REQ-06][REQ-08][STATE-09] what an edit of the cards leaves behind", () => {
		/** A text with Monaco's history: steps that stay open until a stop, and a number for each state that undo brings back. */
		const textWithHistory = (text: string, path: string) => {
			const model = makeFakeModel(text, "ssl", path) as any;
			type Step = { before: string; after: string; from: number; to: number };
			const [done, undone]: [Step[], Step[]] = [[], []];
			let [alt, highest, open] = [1, 1, false];
			let own = text;
			const tell = new Set<() => void>();
			const lines = () => own.split("\n");
			const offset = (line: number, column: number) => lines().slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0) + column - 1;
			const became = (value: string, id: number) => ((own = value), (alt = id), (version += 1), tell.forEach((f) => f()));
			let version = 1;
			return Object.assign(model, {
				getValue: () => own,
				getValueLength: () => own.length,
				getLinesContent: lines,
				getLineCount: () => lines().length,
				getLineContent: (n: number) => lines()[n - 1]!,
				getLineMaxColumn: (n: number) => lines()[n - 1]!.length + 1,
				getVersionId: () => version,
				getAlternativeVersionId: () => alt,
				getEOL: () => "\n",
				getOptions: () => ({ tabSize: 4, insertSpaces: false }),
				onDidChangeContent: (f: () => void) => (tell.add(f), { dispose: () => void tell.delete(f) }),
				pushStackElement: () => void (open = false),
				pushEditOperations: (_: unknown, edits: { range: any; text: string }[]) => {
					const before = own;
					let next = own;
					for (const e of [...edits].sort((a, b) => b.range.startLineNumber - a.range.startLineNumber))
						next = next.slice(0, offset(e.range.startLineNumber, e.range.startColumn)) + e.text + next.slice(offset(e.range.endLineNumber, e.range.endColumn));
					const id = ++highest;
					if (open) Object.assign(done.at(-1)!, { after: next, to: id });
					else done.push({ before, after: next, from: alt, to: id });
					undone.length = 0;
					open = true;
					became(next, id);
					return null;
				},
				undo: () => { const s = done.pop(); if (s) (open = false), undone.push(s), became(s.before, s.from); },
				popStackElement: () => void (open = done.length > 0),
				redo: () => { const s = undone.pop(); if (s) done.push(s), became(s.after, s.to); },
			});
		};
		const SCRIPT = [":PROCEDURE GaugeLevel;", "\t:RETURN 1;", ":ENDPROC;", "", ":PROCEDURE WellDepth;", "\t:RETURN 2;", ":ENDPROC;", "", ":PROCEDURE RainSum;", "\t:RETURN 3;", ":ENDPROC;"];
		/** The view as it is mounted, its keys, and a language server that marks each line it is asked to format. */
		const mounted = async (run: (view: { model: any; key: (key: string, more?: object) => Promise<void>; settle: () => Promise<void>; filter: () => any; chosen: () => string; scroller: any; focused: () => number }) => Promise<void>, script = SCRIPT) => {
			const root = join("/ws", "gauges");
			const path = join(root, "src", "Levels.ssl");
			const model = textWithHistory(script.join("\n"), path);
			const session = sessionMod.session as any;
			const kept = { request: session.request, waitReady: session.waitReady, documentSymbols: session.documentSymbols, formatRanges: session.formatRanges };
			session.waitReady = async () => {};
			session.documentSymbols = async () => [];
			session.formatRanges = async (m: any, [[from, to]]: [number, number][]) =>
				m.getLinesContent().slice(from, to! + 1).flatMap((l: string, i: number) => (l && !l.endsWith("~") ? [{ range: { startLineNumber: from! + i + 1, startColumn: 1, endLineNumber: from! + i + 1, endColumn: l.length + 1 }, text: `${l}~` }] : []));
			const structure = () => {
				const text: string[] = model.getLinesContent();
				const line = (at: number) => ({ start: { line: at, character: 0 }, end: { line: at, character: text[at]!.length } });
				const within = (from: number, until: number): any[] => {
					const nodes: any[] = [];
					for (let i = from; i < until; i++) {
						const [, kind, name] = /^(:PROCEDURE|\/\* region) (\w+)/.exec(text[i]!) ?? [];
						if (text[i]!.includes("???")) nodes.push({ kind: "error", range: line(i) });
						if (!name) continue;
						const region = kind !== ":PROCEDURE";
						let open = 1;
						const end = text.findIndex((other, at) => at > i && (region ? (open += other.startsWith("/* region") ? 1 : other.startsWith("/* endregion") ? -1 : 0) === 0 : other.startsWith(":ENDPROC")));
						nodes.push({ kind: region ? "region" : "procedure", ...(!region && { keyword: "PROCEDURE" }), name, range: { start: line(i).start, end: line(end).end }, ...(region && { headerRange: line(i), closerRange: line(end) }), children: within(i + 1, end) });
						i = end;
					}
					return nodes;
				};
				return { nodes: within(0, text.length) };
			};
			session.request = async (method: string) => (method === "ssl/syntaxTree" ? structure() : null);
			stateMod.documents.set(path, { path, model, mtime: 1, savedVersion: 1, savedText: model.getValue(), binary: false } as any);
			stateMod.setState((s) => {
				s.workspace = { root, name: "gauges", folders: [{ path: root, name: "gauges", primary: true, readOnly: false }] };
				s.groups = [{ tabs: [path], active: path, pinned: [], mode: "blocks" }];
				s.activeGroup = 0;
				s.cursor = { line: 1, column: 1 };
				s.lsp = { state: "running" };
			});
			flush();
			(globalThis as any).__sslCaptureJsx = true;
			let view: any;
			const dispose = createRoot((d) => ((view = blocksViewMod.BlocksView({ path, group: 0 })), d));
			// What the view is made of, with what its conditions hide: it is written down once, as it stood when it was made.
			const frame = (node: any): any[] => (Array.isArray(node) ? node.flatMap(frame) : node?.props ? [node, ...frame(node.props.children)] : []);
			const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)), flush(); };
			await settle();
			const all = frame(view);
			const outer = all.find((n) => typeof n.props.onKeyDown === "function");
			const list = all.find((n) => String(n.props.class ?? "").includes("blocks-scroll"));
			let focused = 0;
			const scroller = Object.assign(Object.create((globalThis as any).HTMLElement.prototype), { isConnected: true, scrollTop: 0, querySelector: () => null, querySelectorAll: () => [], children: [], parentElement: null, focus: () => void focused++ });
			list.props.ref(scroller);
			try {
				await run({
					model,
					settle,
					filter: () => all.find((n: any) => n.props.class === "wb-filter-input"),
					key: async (key, more = {}) => {
						outer.props.onKeyDown({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: null, preventDefault() {}, stopPropagation() {}, ...more });
						await settle();
					},
					chosen: () => /^:PROCEDURE (\w+)/.exec(model.getLinesContent()[stateMod.state.cursor.line! - 1] ?? "")?.[1] ?? "none",
					scroller,
					focused: () => focused,
				});
			} finally {
				(globalThis as any).__sslCaptureJsx = false;
				dispose();
				Object.assign(session, kept);
				flush();
			}
		};
		const names = (model: any) => model.getLinesContent().filter((l: string) => l.startsWith(":PROC")).map((l: string) => l.slice(11));

		test("a card that is moved past another is formatted, and the other is not", async () => {
			stateMod.setState((s) => void (s.settings.formatOnSave = true));
			await mounted(async ({ model, key }) => {
				await key("ArrowDown", { altKey: true });
				expect(names(model)).toEqual(["WellDepth;", "GaugeLevel;~", "RainSum;"]);
				expect(model.getLinesContent().filter((l: string) => l.endsWith("~"))).toEqual([":PROCEDURE GaugeLevel;~", "\t:RETURN 1;~", ":ENDPROC;~"]);
			});
		});
		test("a card is moved without a format where changed lines are not formatted on save", async () => {
			await mounted(async ({ model, key }) => {
				await key("ArrowDown", { altKey: true });
				expect(names(model)).toEqual(["WellDepth;", "GaugeLevel;", "RainSum;"]);
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(SCRIPT.join("\n"));
			});
		});
		test("undo and redo of a move choose the card that was moved", async () => {
			stateMod.setState((s) => void (s.settings.formatOnSave = true));
			await mounted(async ({ model, key, chosen }) => {
				await key("ArrowDown", { altKey: true });
				await key("ArrowDown", { altKey: true });
				expect([names(model).at(-1), chosen()]).toEqual(["GaugeLevel;~", "GaugeLevel"]);
				await key("z", { ctrlKey: true });
				expect([names(model)[1], chosen()]).toEqual(["GaugeLevel;~", "GaugeLevel"]);
				await key("z", { ctrlKey: true });
				expect([model.getValue(), chosen()]).toEqual([SCRIPT.join("\n"), "GaugeLevel"]);
				await key("y", { ctrlKey: true });
				expect([names(model)[1], chosen()]).toEqual(["GaugeLevel;~", "GaugeLevel"]);
			});
		});
		test("undo of an edit made elsewhere since does not go to the card that was moved before it", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				await key("ArrowDown", { altKey: true });
				await key("ArrowDown");
				expect(chosen()).toBe("RainSum");
				const moved = model.getValue();
				model.pushStackElement();
				model.pushEditOperations([], [{ range: { startLineNumber: 10, startColumn: 1, endLineNumber: 10, endColumn: 12 }, text: "\t:RETURN 4;" }]);
				model.pushStackElement();
				await settle();
				await key("z", { ctrlKey: true });
				expect([model.getValue(), chosen()]).toEqual([moved, "RainSum"]);
				await key("z", { ctrlKey: true });
				expect(chosen()).toBe("GaugeLevel");
			});
		});
		test("the card that comes up is chosen after one is deleted, and the deleted one after an undo", async () => {
			await mounted(async ({ model, key, chosen }) => {
				const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
				const remove = async () => {
					await key("Delete");
					finishDialogOverlay(currentDialogOverlay()!, { button: "Delete", value: "" });
					await key("Shift");
				};
				await key("ArrowDown");
				expect(chosen()).toBe("WellDepth");
				await remove();
				expect([names(model), chosen()]).toEqual([["GaugeLevel;", "RainSum;"], "RainSum"]);
				await remove();
				expect([names(model), chosen()]).toEqual([["GaugeLevel;"], "GaugeLevel"]);
				await key("z", { ctrlKey: true });
				expect([names(model), chosen()]).toEqual([["GaugeLevel;", "RainSum;"], "RainSum"]);
			});
		});
		test("keys that come before the cards are read again go by the text as it is then, in their order", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
				const session = sessionMod.session as any;
				const read = session.request;
				await key("ArrowDown", { altKey: true });
				await key("ArrowDown", { altKey: true });
				const moved = model.getValue();
				expect([names(model), chosen()]).toEqual([["WellDepth;", "RainSum;", "GaugeLevel;"], "GaugeLevel"]);
				let answer = () => {};
				session.request = (...asked: any[]) => new Promise((give) => (answer = () => give(read(...asked))));
				// The second undo comes while the cards of the first are still on their way, and Up in between.
				await key("z", { ctrlKey: true });
				await key("ArrowUp");
				await key("z", { ctrlKey: true });
				await key("End");
				await key("ArrowUp");
				await key("Delete");
				expect([names(model), chosen(), currentDialogOverlay()]).toEqual([["WellDepth;", "GaugeLevel;", "RainSum;"], "GaugeLevel", null]);
				answer();
				await settle();
				expect([model.getValue(), chosen()]).toEqual([SCRIPT.join("\n"), "GaugeLevel"]);
				answer();
				await settle();
				expect([chosen(), (currentDialogOverlay() as any)?.title]).toEqual(["WellDepth", "Delete WellDepth? Undo brings it back."]);
				finishDialogOverlay(currentDialogOverlay()!, { button: "", value: "" });
				expect(model.getValue()).not.toBe(moved);
			});
		});
		/** A language server that keeps the structure back until `answer` is called. */
		const slowServer = () => {
			const session = sessionMod.session as any;
			const read = session.request;
			let answer = () => {};
			session.request = (...asked: any[]) => new Promise((give) => (answer = () => give(read(...asked))));
			return { answer: () => answer() };
		};
		test("a key that waited and brings up a question or a box is the last one, and what came behind it moves nothing", async () => {
			for (const opens of ["Delete", "Enter"]) {
				await mounted(async ({ model, key, chosen, settle }) => {
					const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
					model.pushEditOperations([], [{ range: { startLineNumber: 11, startColumn: 10, endLineNumber: 11, endColumn: 10 }, text: "\n\nnRain := 7;\n\nnRain := 8;\n\n:PROCEDURE SnowDepth;\n:ENDPROC;" }]);
					await new Promise((r) => setTimeout(r, 320));
					await settle();
					await key("ArrowDown", { altKey: true });
					const server = slowServer();
					await key("z", { ctrlKey: true });
					expect(chosen()).toBe("GaugeLevel");
					for (const pressed of ["ArrowDown", "ArrowDown", "ArrowDown", opens, "ArrowDown", "ArrowDown"]) await key(pressed);
					expect([chosen(), currentDialogOverlay()]).toEqual(["GaugeLevel", null]);
					server.answer();
					await settle();
					expect([opens, stateMod.state.cursor.line]).toEqual([opens, 13]);
					const question = currentDialogOverlay() as any;
					expect(question?.title ?? "none").toBe(opens === "Delete" ? "Delete line 13, “nRain := 7;”? Undo brings it back." : "none");
					if (question) finishDialogOverlay(question, { button: "", value: "" });
					else await key("Escape");
					await key("ArrowDown");
					expect(stateMod.state.cursor.line).toBe(15);
				});
			}
		});
		test("a card moved with the keys held down goes no further than its lines are read, and by one place for each press of its own", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				const server = slowServer();
				await key("ArrowDown", { altKey: true });
				for (let held = 0; held < 3; held++) await key("ArrowDown", { altKey: true, repeat: true });
				server.answer();
				await settle();
				expect([names(model), chosen()]).toEqual([["WellDepth;", "GaugeLevel;", "RainSum;"], "GaugeLevel"]);
				await key("ArrowUp", { altKey: true, repeat: true });
				expect(names(model)).toEqual(["GaugeLevel;", "WellDepth;", "RainSum;"]);
				await key("ArrowDown", { altKey: true });
				await key("ArrowDown", { altKey: true });
				server.answer();
				await settle();
				server.answer();
				await settle();
				expect([names(model), chosen()]).toEqual([["WellDepth;", "RainSum;", "GaugeLevel;"], "GaugeLevel"]);
			});
		});
		test("keys that wait for a language server that does not answer are carried out all the same, by the cards there are", async () => {
			await mounted(async ({ model, key, chosen }) => {
				await key("ArrowDown", { altKey: true });
				slowServer();
				await key("z", { ctrlKey: true });
				await key("ArrowDown");
				expect([model.getValue(), chosen()]).toEqual([SCRIPT.join("\n"), "GaugeLevel"]);
				for (const from = Date.now(); chosen() === "GaugeLevel" && Date.now() - from < 4000; ) await new Promise((r) => setTimeout(r, 40)), flush();
				expect(chosen()).toBe("WellDepth");
				await key("ArrowDown");
				expect(chosen()).toBe("RainSum");
			});
		}, 20_000);
		test("a question before a deletion says what is deleted by its first words", async () => {
			await mounted(async ({ model, key, settle }) => {
				const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
				const asked = async (line: number) => {
					stateMod.setState((s) => void (s.cursor = { line, column: 1 }));
					await settle();
					await key("Delete");
					const question = currentDialogOverlay()!;
					finishDialogOverlay(question, { button: "", value: "" });
					await settle();
					return (question as any).title as string;
				};
				model.pushEditOperations([], [{ range: { startLineNumber: 12, startColumn: 1, endLineNumber: 12, endColumn: 1 }, text: "\n\nnRain  := 7;\n\n--;\nWriteLevelsOfAllTheGaugesOfTheRiver(aGauges, dFrom, dUntil, nLevel);\nnRain := 8;" }].map((e) => ({ ...e, range: { startLineNumber: 11, startColumn: 10, endLineNumber: 11, endColumn: 10 } })));
				await new Promise((r) => setTimeout(r, 320));
				await settle();
				expect(await asked(13)).toBe("Delete line 13, “nRain := 7;”? Undo brings it back.");
				expect(await asked(16)).toBe("Delete lines 15-17, “WriteLevelsOfAllTheGaugesOfTheRiver(aGauges, dFrom, dUntil,…” and what follows it? Undo brings it back.");
			});
		});
		test("a move and its format are one step, also when the cursor is put elsewhere in between", async () => {
			stateMod.setState((s) => void (s.settings.formatOnSave = true));
			await mounted(async ({ model, key }) => {
				const session = sessionMod.session as any;
				const format = session.formatRanges;
				session.formatRanges = async (...asked: any[]) => (model.pushStackElement(), format(...asked));
				await key("ArrowDown", { altKey: true });
				expect(names(model)[1]).toBe("GaugeLevel;~");
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(SCRIPT.join("\n"));
			});
		});
		test("Down in the filter goes to the first card that fits", async () => {
			await mounted(async ({ key, filter, chosen, focused, settle }) => {
				await key("f", { ctrlKey: true });
				filter().props.onInput({ currentTarget: { value: "rain" } });
				await settle();
				expect(chosen()).toBe("GaugeLevel");
				filter().props.onKeyDown({ key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
				await settle();
				expect([chosen(), focused()]).toEqual(["RainSum", 1]);
			});
		});
		const GROUPED = [...SCRIPT, "", "/* region Snow;", "", ":PROCEDURE SnowDepth;", "\t:RETURN 4;", ":ENDPROC;", "", "/* endregion;", "", "/* region Tide;", "", "/* endregion;"];
		/** The procedures and the regions, one behind the other: what is in a region stands between its name and a stroke. */
		const order = (model: any) => model.getLinesContent().flatMap((l: string) => /^(?::PROCEDURE|\/\* region) (\w+)/.exec(l)?.[1] ?? (l.startsWith("/* endregion") ? "|" : [])).join(" ");
		/** Answers the list that has come up with the entry of that name. */
		const pick = async (label: string) => {
			const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
			const list = currentDialogOverlay() as any;
			finishDialogOverlay(list, list.items.find((item: any) => item.label === label)?.value ?? null);
			return list as { title: string; items: { label: string; detail?: string; badge?: { text: string } }[] };
		};
		test("Move to region… brings all chosen procedures there in one step, and the keys go on from them", async () => {
			const { activeBlocksView } = await import("../src/view/blocks/blocksBridge");
			await mounted(async ({ model, key, chosen, focused, settle }) => {
				await key("ArrowDown", { shiftKey: true });
				expect(chosen()).toBe("WellDepth");
				activeBlocksView()!.moveToRegion!();
				await settle();
				const list = await pick("Tide");
				await settle();
				expect([list.title, ...list.items.map((item) => [item.label, item.detail, item.badge?.text].filter(Boolean).join(", "))]).toEqual(["Move 2 procedures to a region", "Snow, 1 procedure · line 13", "Tide, 0 procedures · line 21", "No region, Out of all regions, current", "New region…, Around what is chosen, under a name of its own"]);
				expect([order(model), chosen(), focused() > 0]).toEqual(["RainSum Snow SnowDepth | Tide GaugeLevel WellDepth |", "WellDepth", true]);
				// They are chosen still: the next step takes both.
				await key("ArrowUp", { altKey: true });
				expect(order(model)).toBe("RainSum Snow SnowDepth | GaugeLevel WellDepth Tide |");
				await key("z", { ctrlKey: true });
				await key("z", { ctrlKey: true });
				expect([model.getValue(), chosen()]).toEqual([GROUPED.join("\n"), "WellDepth"]);
			}, GROUPED);
		});
		test("a step into a region and out of it keeps the card chosen, and Escape or a plain step ends that several are", async () => {
			await mounted(async ({ model, key, chosen }) => {
				await key("End");
				await key("ArrowUp");
				await key("ArrowUp");
				await key("ArrowUp");
				expect(chosen()).toBe("RainSum");
				await key("ArrowDown", { altKey: true });
				expect([order(model), chosen()]).toEqual(["GaugeLevel WellDepth Snow RainSum SnowDepth | Tide |", "RainSum"]);
				await key("ArrowUp", { altKey: true });
				expect([model.getValue(), chosen()]).toEqual([GROUPED.join("\n"), "RainSum"]);
				await key("ArrowUp", { shiftKey: true });
				await key("Escape");
				await key("ArrowUp", { altKey: true });
				expect(order(model)).toBe("WellDepth GaugeLevel RainSum Snow SnowDepth | Tide |");
				await key("ArrowDown", { shiftKey: true });
				await key("ArrowDown");
				await key("ArrowUp", { altKey: true });
				expect(order(model)).toBe("WellDepth RainSum GaugeLevel Snow SnowDepth | Tide |");
			}, GROUPED);
		});
		test("a script of which every procedure is deleted is empty, and one undo brings it back", async () => {
			const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
			await mounted(async ({ model, key, settle }) => {
				await key("a", { ctrlKey: true });
				await key("Delete");
				finishDialogOverlay(currentDialogOverlay()!, { button: "Delete", value: "" });
				await settle();
				expect(model.getValue()).toBe("");
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(SCRIPT.join("\n"));
			});
		});
		test("all chosen procedures are deleted together, and put into a new region together, each a step to undo", async () => {
			const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
			await mounted(async ({ model, key, chosen, settle }) => {
				await key("a", { ctrlKey: true });
				await key("Delete");
				const question = currentDialogOverlay() as any;
				expect(question.title).toBe("Delete 4 procedures: GaugeLevel, WellDepth, RainSum and 1 more? Undo brings them back.");
				finishDialogOverlay(question, { button: "Delete", value: "" });
				await settle();
				expect(order(model)).toBe("Snow | Tide |");
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(GROUPED.join("\n"));
				await key("Escape");
				await key("Home");
				await key("ArrowDown", { shiftKey: true });
				const { activeBlocksView } = await import("../src/view/blocks/blocksBridge");
				activeBlocksView()!.moveToRegion!();
				await settle();
				await pick("New region…");
				await settle();
				finishDialogOverlay(currentDialogOverlay()!, { button: "OK", value: "Wells" });
				await settle();
				expect([order(model), chosen()]).toEqual(["Wells GaugeLevel WellDepth | RainSum Snow SnowDepth | Tide |", "WellDepth"]);
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(GROUPED.join("\n"));
			}, GROUPED);
		});
		/** Procedures and regions as a text, each procedure by its name and what it returns: `Rain 1 [Snow Depth 2 ]`. */
		const written = (cards: string) =>
			cards.replace(/\[(\w+)|\]|(\w+) (\S+)/g, (_, region, name, returns) => (region ? `/* region ${region};\n` : name ? `:PROCEDURE ${name};\n\t:RETURN ${returns};\n:ENDPROC;\n` : "/* endregion;\n")).split(/(?<=\n) /).join("\n").trimEnd().split("\n");
		const cards = (model: any) => (model.getValue() as string).replace(/~/g, "").replace(/\/\* region (\w+);|\/\* endregion;|:PROCEDURE (\w+);\s*:RETURN ([^;]+);\n:ENDPROC;/g, (_, region, name, returns) => (region ? `[${region}` : name ? `${name} ${returns}` : "]")).split(/\s*\n\s*/).join(" ").trim();
		/** The question that is asked now, and what is answered: nothing, or the button. */
		const answered = async (settle: () => Promise<void>, button = "") => {
			const { currentDialogOverlay, finishDialogOverlay } = await import("../src/view/dialogs");
			const question = currentDialogOverlay() as any;
			if (question) finishDialogOverlay(question, { button, value: "" });
			await settle();
			return question?.title as string | undefined;
		};
		const said = () => snapshot(stateMod.state).messages.map((m) => m.text);
		/** A change that somebody else makes to the text: a line at its top. The cursor stays in the line it was in. */
		const changedElsewhere = async (model: any, settle: () => Promise<void>) => {
			model.pushStackElement();
			model.pushEditOperations([], [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: "nLevel := 0;\n" }]);
			model.pushStackElement();
			stateMod.setState((s) => void (s.cursor = { line: s.cursor.line! + 1, column: 1 }));
			await new Promise((r) => setTimeout(r, 320));
			await settle();
		};
		const moveTo = async (region: string, settle: () => Promise<void>) => {
			const { activeBlocksView } = await import("../src/view/blocks/blocksBridge");
			activeBlocksView()!.moveToRegion!();
			await settle();
			const list = await pick(region);
			await settle();
			return list.title;
		};
		test("of two procedures with one name it is always the chosen one that is moved and deleted, after a step, an undo and a move to a region", async () => {
			await mounted(async ({ model, key, settle }) => {
				await key("ArrowDown");
				await key("ArrowDown");
				await key("ArrowUp", { shiftKey: true });
				await key("ArrowUp", { altKey: true });
				expect(cards(model)).toBe("Rain 2 Read 3 Read 1 Tide 4 [Snow ]");
				await key("Delete");
				expect(await answered(settle)).toBe("Delete 2 procedures: Rain and Read in line 5? Undo brings them back.");
				await key("z", { ctrlKey: true });
				await key("Delete");
				expect(await answered(settle)).toBe("Delete 2 procedures: Rain and Read in line 9? Undo brings them back.");
				await moveTo("Snow", settle);
				expect(cards(model)).toBe("Read 1 Tide 4 [Snow Rain 2 Read 3 ]");
				await key("Delete");
				await answered(settle, "Delete");
				expect(cards(model)).toBe("Read 1 Tide 4 [Snow ]");
				// What is brought back is chosen as it was.
				await key("z", { ctrlKey: true });
				await key("ArrowUp", { altKey: true });
				expect(cards(model)).toBe("Read 1 Tide 4 Rain 2 Read 3 [Snow ]");
				await key("ArrowDown", { shiftKey: true });
				await key("Escape");
				await key("Delete");
				expect(await answered(settle)).toBe("Delete Read in line 13? Undo brings it back.");
			}, written("Read 1 Rain 2 Read 3 Tide 4 [Snow ]"));
		});
		test("a change made elsewhere leaves several chosen, but not where it could be another one of that name", async () => {
			for (const [text, asked] of [["Hail 1 Rain 2 Read 3", "Delete 2 procedures: Hail and Rain? Undo brings them back."], ["Read 1 Rain 2 Read 3", "Delete Rain? Undo brings it back."]] as const)
				await mounted(async ({ model, key, settle }) => {
					await key("ArrowDown", { shiftKey: true });
					await changedElsewhere(model, settle);
					await key("Delete");
					expect(await answered(settle)).toBe(asked);
				}, written(text));
		});
		test("the moved cards stay chosen when the format makes the lines above them longer", async () => {
			stateMod.setState((s) => void (s.settings.formatOnSave = true));
			const breaks = () => void ((sessionMod.session as any).formatRanges = async (m: any, [[from, to]]: [number, number][]) => m.getLinesContent().slice(from, to! + 1).flatMap((l: string, i: number) => (l.includes(",") ? [{ range: { startLineNumber: from! + i + 1, startColumn: 1, endLineNumber: from! + i + 1, endColumn: l.length + 1 }, text: l.replace(",", ",\n\t\t") }] : [])));
			await mounted(async ({ model, key, chosen }) => {
				breaks();
				await key("ArrowDown", { shiftKey: true });
				await key("ArrowDown", { shiftKey: true });
				await key("ArrowDown", { altKey: true });
				expect([names(model), chosen(), model.getLineCount()]).toEqual([["Tide;", "Rain;", "Hail;", "Snow;"], "Snow", 18]);
				await key("ArrowUp", { altKey: true });
				expect([names(model), chosen()]).toEqual([["Rain;", "Hail;", "Snow;", "Tide;"], "Snow"]);
			}, written("Rain 1,2 Hail 1,2 Snow 1,2 Tide 4"));
			await mounted(async ({ key, chosen, settle }) => {
				breaks();
				await key("ArrowDown");
				await key("ArrowDown", { shiftKey: true });
				await moveTo("No region", settle);
				expect(chosen()).toBe("Ebb");
				await key("Delete");
				expect(await answered(settle)).toBe("Delete 2 procedures: Depth and Ebb? Undo brings them back.");
			}, written("[Snow Depth 1,2 ] [Tide Ebb 2 ]"));
		});
		test("a move to a region formats what was moved and nothing else, no code that could not be read, and is one step to undo", async () => {
			stateMod.setState((s) => void (s.settings.formatOnSave = true));
			const text = written("[Snow Depth 1 ] [Tide Ebb ??? Flood 3 ]");
			await mounted(async ({ model, key, settle }) => {
				await key("ArrowDown");
				await key("ArrowDown", { shiftKey: true });
				await moveTo("No region", settle);
				expect(cards(model)).toBe("[Snow ] Depth 1 [Tide Flood 3 ] Ebb ???");
				expect(model.getLinesContent().filter((l: string) => l.endsWith("~"))).toEqual([":PROCEDURE Depth;~", "\t:RETURN 1;~", ":ENDPROC;~", ":PROCEDURE Ebb;~", ":ENDPROC;~"]);
				await key("z", { ctrlKey: true });
				expect(model.getValue()).toBe(text.join("\n"));
			}, text);
		});
		test("a card is brought into a folded region within a folded one and is seen there, and goes on from there", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				await key("ArrowDown");
				await key("ArrowDown");
				await key("ArrowLeft");
				await key("ArrowUp");
				await key("ArrowLeft");
				await key("Home");
				expect(await moveTo("Snow", settle)).toBe("Move Rain to a region");
				expect([cards(model), chosen()]).toEqual(["[Weather [Snow Depth 2 Rain 1 ] ] Fog 3", "Rain"]);
				await key("ArrowDown", { altKey: true });
				expect([cards(model), chosen()]).toEqual(["[Weather [Snow Depth 2 ] Rain 1 ] Fog 3", "Rain"]);
			}, written("Rain 1 [Weather [Snow Depth 2 ] ] Fog 3"));
		});
		test("what was asked about a text that has changed meanwhile is not done, and that is said", async () => {
			const { currentDialogOverlay } = await import("../src/view/dialogs");
			const { activeBlocksView } = await import("../src/view/blocks/blocksBridge");
			await mounted(async ({ model, key, settle }) => {
				await key("ArrowDown", { shiftKey: true });
				activeBlocksView()!.moveToRegion!();
				await settle();
				await changedElsewhere(model, settle);
				await pick("Snow");
				await settle();
				expect([cards(model), said().at(-1)]).toEqual(["nLevel := 0; Rain 1 Hail 2 [Snow ]", "The text changed while the region was asked for. Nothing was moved: try again."]);
				await key("Delete");
				expect((currentDialogOverlay() as any).title).toStartWith("Delete 2 procedures");
				await changedElsewhere(model, settle);
				await answered(settle, "Delete");
				expect([cards(model), said().at(-1)]).toEqual(["nLevel := 0; nLevel := 0; Rain 1 Hail 2 [Snow ]", "The text changed while this was asked. Nothing was deleted: try again."]);
			}, written("Rain 1 Hail 2 [Snow ]"));
		});
		test("a step of cards that stand apart is not made, and that is said; the cursor on another card ends that several are chosen", async () => {
			await mounted(async ({ model, key, settle }) => {
				await key("ArrowDown");
				await key("ArrowDown", { shiftKey: true });
				await key("ArrowUp", { altKey: true });
				expect([cards(model), said().at(-1)]).toEqual(["Rain 1 Hail 2 [Snow Depth 3 ]", "The chosen procedures do not stand one behind the other. “Move to region…” takes them all."]);
				for (const line of [1, 5]) {
					stateMod.setState((s) => void (s.cursor = { line, column: 1 }));
					await settle();
				}
				await key("ArrowUp", { altKey: true });
				expect(cards(model)).toBe("Hail 2 Rain 1 [Snow Depth 3 ]");
			}, written("Rain 1 Hail 2 [Snow Depth 3 ]"));
		});
		test("all are chosen from wherever the cursor is, and what comes up after several are deleted is the card that follows", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				expect(chosen()).toBe("none");
				await key("a", { ctrlKey: true });
				await key("Delete");
				expect(await answered(settle)).toBe("Delete 4 procedures: Rain, Hail, Snow and 1 more? Undo brings them back.");
				await key("Escape");
				await key("ArrowDown");
				// The one the cursor is on stays the one the keys go on from.
				await key("a", { ctrlKey: true });
				expect(chosen()).toBe("Hail");
				await key("Escape");
				await key("ArrowDown", { shiftKey: true });
				await key("Delete");
				await answered(settle, "Delete");
				expect([cards(model), chosen()]).toEqual(["nLevel := 0; Rain 1 Tide 4", "Tide"]);
				// Of the last ones it is the one before them.
				await key("Delete");
				await answered(settle, "Delete");
				expect(chosen()).toBe("Rain");
			}, ["nLevel := 0;", "", ...written("Rain 1 Hail 2 Snow 3 Tide 4")]);
		});
		test("from a line of its code a procedure is moved to a region", async () => {
			await mounted(async ({ model, key, chosen, settle }) => {
				await key("Enter");
				await key("ArrowDown");
				expect(chosen()).toBe("none");
				expect(await moveTo("Snow", settle)).toBe("Move Rain to a region");
				expect(cards(model)).toBe("Hail 2 [Snow Rain 1 ]");
			}, written("Rain 1 Hail 2 [Snow ]"));
		});
		test("a button that goes away with its card gives the keyboard to the cards, and one elsewhere does not", async () => {
			const { rememberKeyboard } = await import("../src/view/keyboardHome");
			await mounted(async ({ key, scroller, focused }) => {
				const button = (parentElement: any) => Object.assign(Object.create((globalThis as any).HTMLElement.prototype), { isConnected: true, parentElement, children: [], matches: () => false, getClientRects: () => [1] });
				const other = button(Object.assign(Object.create((globalThis as any).HTMLElement.prototype), { children: [], parentElement: null, isConnected: true }));
				rememberKeyboard(other);
				other.isConnected = false;
				await key("ArrowDown", { altKey: true });
				expect(focused()).toBe(0);
				const moveDown = button(scroller);
				rememberKeyboard(moveDown);
				await key("ArrowDown", { altKey: true });
				expect(focused()).toBe(0);
				moveDown.isConnected = false;
				await key("ArrowUp", { altKey: true });
				expect(focused()).toBe(1);
			});
		});
	});

	test("[D10][REQ-06][ERR-04] wrap() and addNewRegion() check name !== null so empty OK triggers ERR-04 blank-name refusal instead of silently aborting", () => {
		expect(regionNameRefusal("")).toBeString();
		expect(regionNameRefusal("   ")).toBeString();
		expect(regionNameRefusal("\t  \t")).toBeString();
		expect(regionNameRefusal("", "added")).toContain("added");
		expect(regionNameRefusal("Helpers")).toBeNull();

		const src = readSrc("src/view/blocks/BlocksView.tsx");
		const wrap = between(src, "const wrap = async (n: Node) => {", "const remove = async (n: Node) => {");
		expect(wrap).toContain("while (name !== null && regionNameRefusal(name))");
		expect(wrap).toContain("if (name === null) return;");
		expect(wrap).toContain("name.trim()");

		const addRegion = between(src, "const addNewRegion = async () => {", "const scrollToLocalProcedure = (");
		expect(addRegion).toContain('while (name !== null && regionNameRefusal(name, "added"))');
		expect(addRegion).toContain("if (name === null) return;");
		expect(addRegion).toContain("name.trim()");
	});

	test("[D11][REQ-09][REQ-18][CTR-06][CTR-07][ERR-09] BlocksView matches secondary-folder citations via isInsideWorkspace & relativeInWorkspace; GraphView refuses nested-RO docs/tickets pre-prompt", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const traceFn = between(blocksSrc, "const [traceData] = createAsyncQuery", "const allFileCitations = createMemo");
		expect(traceFn).toContain("isInsideWorkspace(resolved)");
		expect(traceFn).not.toContain("isInside(wsRoot, resolved)");
		expect(traceFn).toMatch(/folderForPath\(/);
		expect(traceFn).toMatch(/relativeInWorkspace\(/);
		expect(blocksSrc).not.toContain("relativeTo(state.workspace?.root, pl.path)");
		expect(blocksSrc).not.toContain("relativeTo(state.workspace?.root, c.docPath)");

		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const appendFn = between(graphSrc, "const appendImpactToTicket = async () => {", "const toggleTicketSubgraph = () => {");
		const lockedDirIdx = appendFn.indexOf("lockedTicketsDir");
		const pickIdx = appendFn.indexOf("await pickTicketQuickPick(");
		expect(lockedDirIdx).toBeGreaterThan(-1);
		expect(pickIdx).toBeGreaterThan(lockedDirIdx);
		expect(appendFn.slice(pickIdx)).toContain("isPathReadOnly(picked.path)");
	});

	test("[D12][CTR-11] preferredScrollBehavior honors prefers-reduced-motion: reduce", () => {
		reducedMotion = false;
		expect(blocksViewMod.preferredScrollBehavior()).toBe("smooth");
		reducedMotion = true;
		expect(blocksViewMod.preferredScrollBehavior()).toBe("auto");

		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		expect(blocksSrc).not.toContain('behavior: "smooth"');
		expect(blocksSrc).toContain("behavior: preferredScrollBehavior()");
	});
});

// =============================================================================
// 2. RUNTIME BEHAVIOR: SVG EXPORT, BRIDGES, PALETTE AVAILABILITY & RO GUARDS
// =============================================================================
describe("Runtime View Contracts — SVG Picture Export, Bridges & Palette", () => {
	test("[REQ-19][CTR-09][CTR-11][ERR-08][ERR-09] pictureOf reads Split Warm local --bg, strips .g-far/.g-edge-hit, XML-escapes --bg, and savePicture refuses RO Primary pre-prompt", async () => {
		const origGetComputedStyle = (globalThis as any).getComputedStyle;
		const origXMLSerializer = (globalThis as any).XMLSerializer;
		try {
			const svg = new MiniSvgNode("svg");
			const g = new MiniSvgNode("g", { transform: "translate(0,0)" });
			g.appendChild(new MiniSvgNode("rect", { class: "g-node", width: "40", height: "20" }));
			g.appendChild(new MiniSvgNode("path", { class: "g-edge-hit", d: "M0,0" }));
			g.appendChild(new MiniSvgNode("text", { class: "g-far" }, "FarLabel"));
			svg.appendChild(g);

			// Split Warm: documentElement has dark chrome --bg (#17120c), while svg inside .graph has light paper --bg (#fbf5ec)
			(globalThis as any).getComputedStyle = (el: unknown) => ({
				getPropertyValue: (k: string) => {
					if (k === "--bg") return el === svg ? "#fbf5ec" : "#17120c";
					if (k === "fill") return "rgb(31, 29, 26)";
					return "";
				},
			});
			(globalThis as any).XMLSerializer = class {
				serializeToString(node: MiniSvgNode) {
					return node.serialize();
				}
			};
			expect(pictureMod.pictureOf(svg as any, { width: 0, height: 100 })).toBe("");
			expect(pictureMod.pictureOf(svg as any, { width: Number.NaN, height: 100 })).toBe("");

			const splitExport = pictureMod.pictureOf(svg as any, { width: 200, height: 100 });
			expect(splitExport).toContain('fill="#fbf5ec"');
			expect(splitExport).not.toContain('fill="#17120c"');
			expect(splitExport).not.toContain("FarLabel");
			expect(splitExport).not.toContain("M0,0");

			// XML escaping of --bg
			(globalThis as any).getComputedStyle = () => ({
				getPropertyValue: (k: string) => (k === "--bg" ? `"#fff" & <script>` : k === "fill" ? "#111" : ""),
			});
			const escaped = pictureMod.pictureOf(svg as any, { width: 120, height: 80 });
			expect(escaped).toContain(`&quot;#fff&quot; &amp; &lt;script&gt;`);

			// RO Primary workspace refuses savePicture synchronously before opening ask()
			const roWs: Workspace = {
				root: "/ro-primary",
				name: "FrozenProd",
				folders: [{ path: "/ro-primary", name: "FrozenProd", primary: true, readOnly: true }],
			};
			stateMod.setState((s) => {
				s.workspace = roWs;
				s.messages = [];
			});
			flush();
			let prompted = 0;
			await pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "graph.svg", {
				ask: () => {
					prompted++;
					return Promise.resolve(null);
				},
			});
			flush();
			expect(prompted).toBe(0);
			expect(snapshot(stateMod.state).messages.some((m) => m.text.includes("FrozenProd") && m.text.includes("read-only"))).toBe(true);
		} finally {
			(globalThis as any).getComputedStyle = origGetComputedStyle;
			(globalThis as any).XMLSerializer = origXMLSerializer;
		}
	});

	test("[REQ-20][REQ-21][REQ-22][KNOB-01][KNOB-10][CTR-05][CTR-06][ERR-09] Palette availability, preview clamp, snippet format, blocksBridge, graphBridge & RO insert guards", async () => {
		const checkAvail = (centerView: "editors" | "graph", active: string | null, lang = "ssl", binary = false) => {
			if (active) {
				stateMod.documents.set(active, { path: active, binary, model: { getLanguageId: () => lang } as any } as any);
			}
			stateMod.setState((s) => {
				s.centerView = centerView;
				s.groups = [{ tabs: active ? [active] : [], active, pinned: [], mode: "text" }];
				s.activeGroup = 0;
				s.kindVersion += 1;
			});
			flush();
			return registryMod.isPanelAvailable("palette");
		};
		expect(checkAvail("graph", null)).toBe(true);
		expect(checkAvail("editors", "/ws/Orders.ssl", "ssl")).toBe(true);
		expect(checkAvail("editors", "/ws/Notes.md", "markdown")).toBe(true);
		expect(checkAvail("editors", "/ws/Flow.plan.json", "json")).toBe(true);
		expect(checkAvail("editors", "/ws/data.json", "json")).toBe(false);
		expect(checkAvail("editors", "/ws/img.png", "ssl", true)).toBe(false);
		expect(checkAvail("editors", null)).toBe(false);

		expect(paletteMod.clampPaletteHeight(null)).toBe(190);
		expect(paletteMod.clampPaletteHeight("not-a-number")).toBe(190);
		expect(paletteMod.clampPaletteHeight("20")).toBe(80);
		expect(paletteMod.clampPaletteHeight("999")).toBe(440);
		expect(paletteMod.clampPaletteHeight("260")).toBe(260);
		expect(paletteMod.formatSnippetForEditor("SELECT 1", "query.sql", false)).toBe("SELECT 1");

		const actions: string[] = [];
		const fakeBridge: ActiveGraphBridge = {
			mode: () => "graph",
			setMode: (m) => actions.push(`mode:${m}`),
			filterMode: () => "all",
			setFilterMode: (m) => actions.push(`filter:${m}`),
			folding: () => true,
			allFolded: () => false,
			anyFolded: () => false,
			foldAll: (f) => actions.push(`fold:${f}`),
			gathered: () => true,
			toggleGathered: () => actions.push("gather"),
			unresolved: () => true,
			unresolvedCount: () => 1,
			toggleUnresolved: () => actions.push("unresolved"),
			fit: () => actions.push("fit"),
			refresh: () => actions.push("refresh"),
			tally: () => "1 script, 2 procedures",
			legend: () => [],
			targets: () => [{ id: "/ws/A.ssl#", label: "A.ssl", meta: "2 procedures" }],
			focusTarget: (id) => actions.push(`focus:${id}`),
		};
		const disposeGraph = graphBridgeMod.registerGraphBridge(fakeBridge);
		flush();
		try {
			expect(graphBridgeMod.activeGraphBridge()).toBe(fakeBridge);
			graphBridgeMod.activeGraphBridge()!.setMode("list");
			graphBridgeMod.activeGraphBridge()!.setFilterMode("cross");
			graphBridgeMod.activeGraphBridge()!.fit();
			expect(actions).toEqual(["mode:list", "filter:cross", "fit"]);
		} finally {
			disposeGraph();
			flush();
		}
		expect(graphBridgeMod.activeGraphBridge()).toBeNull();

		const inserted: string[] = [];
		const handle = { path: "/ws/Orders.ssl", insertText: (text: string) => (inserted.push(text), true) };
		stateMod.setState((s) => {
			s.workspace = {
				root: "/ws",
				name: "WS",
				folders: [
					{ path: "/ws", name: "WS", primary: true, readOnly: false },
					{ path: "/ro", name: "FrozenLib", primary: false, readOnly: true },
				],
			};
			s.centerView = "editors";
			s.groups = [{ tabs: ["/ws/Orders.ssl"], active: "/ws/Orders.ssl", pinned: [], mode: "blocks" }];
			s.activeGroup = 0;
			s.messages = [];
		});
		stateMod.documents.set("/ws/Orders.ssl", { path: "/ws/Orders.ssl", binary: false, model: {} as any } as any);
		blocksBridgeMod.registerBlocksView(0, handle);
		flush();
		try {
			expect(blocksBridgeMod.activeBlocksView()).toBe(handle);
			paletteMod.insertTemplate(TEMPLATES[0]!);
			expect(inserted.length).toBe(1);

			stateMod.setState((s) => {
				s.centerView = "graph";
			});
			flush();
			expect(blocksBridgeMod.activeBlocksView()).toBeUndefined();
			stateMod.setState((s) => {
				s.centerView = "editors";
				s.groups[0]!.mode = "text";
			});
			flush();
			expect(blocksBridgeMod.activeBlocksView()).toBeUndefined();
			stateMod.setState((s) => {
				s.groups[0]!.mode = "blocks";
			});
			await reviewMod.openReview({
				title: "Diff",
				original: "a",
				proposed: "b",
				language: "ssl",
				compare: { left: "Before", right: "After" },
				replaceable: true,
				onAccept: () => {},
			});
			flush();
			paletteMod.insertTemplate(TEMPLATES[0]!);
			expect(inserted.length).toBe(1);
			reviewMod.closeReview();
			flush();

			stateMod.documents.set("/ro/Frozen.ssl", { path: "/ro/Frozen.ssl", binary: false, model: {} as any } as any);
			stateMod.setState((s) => {
				s.groups = [{ tabs: ["/ro/Frozen.ssl"], active: "/ro/Frozen.ssl", pinned: [], mode: "blocks" }];
				s.messages = [];
			});
			flush();
			const beforeCount = inserted.length;
			paletteMod.insertTemplate(TEMPLATES[0]!);
			await paletteMod.insertSnippet(
				{ path: "/ws/docs/knowledge/snippets/demo.ssl", name: "demo.ssl", exists: true, group: "knowledge", kind: "snippets" } as any,
				async () => ":RETURN 1;",
			);
			flush();
			expect(inserted.length).toBe(beforeCount);
			expect(snapshot(stateMod.state).messages.some((m) => m.text.toLowerCase().includes("read-only"))).toBe(true);
		} finally {
			expect(blocksBridgeMod.unregisterBlocksView(0, handle)).toBe(true);
			expect(blocksBridgeMod.unregisterBlocksView(0, handle)).toBe(false);
		}
	});
});

// =============================================================================
// 3. ARCHITECTURAL CONTRACTS, SPEC DEFAULTS & PUBLIC REPO HYGIENE
// =============================================================================
describe("Architectural Contracts, Spec Defaults & Public Repo Hygiene (CTR-01..12)", () => {
	test("[REQ-04][REQ-05][REQ-07][REQ-08][REQ-10][REQ-13][REQ-18][KNOB-03][KNOB-04][KNOB-08][KNOB-09][CTR-01][CTR-05][CTR-06][CTR-07][ERR-06][ERR-09] Blocks & Graph RO guards, drag format scope, Impact Q5/N3, collapseAll, and zero local SSL parsing", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const spec = readSrc("docs/features/blocks-view-and-call-graph.md");

		// ADR 0003 & circular dep guards
		expect(blocksSrc).not.toMatch(/^\s*import\s+[^\n]*from\s+["']\.\.\/commands["']/m);
		expect(blocksSrc).toContain("payload.path !== props.path");
		expect(blocksSrc).toContain("if (!e.defaultPrevented)");
		expect(blocksSrc).toContain('session.request("ssl/syntaxTree"');
		expect(blocksSrc).toContain("session.formatRanges(");
		expect(readSrc("src/view/graph/load.ts")).toContain('session.request("ssl/callGraph"');
		expect(graphSrc).toContain("loadGraph(");

		// All write paths enforce isPathReadOnly(props.path) and beginEdit
		const onKey = between(blocksSrc, "const onKey = (e: KeyboardEvent) => {", "let scroller:");
		expect(onKey).not.toContain("setEditing(node.key)");
		expect(onKey).not.toContain("setEditing(conditionKey(node))");
		expect(onKey).toContain("beginEdit(node.key)");
		expect(onKey).toContain("beginEdit(conditionKey(node))");
		expect(onKey).toContain("resolveBlockKeyAction(");

		expect(between(blocksSrc, "const commitCondition = (n: Node, value: string, leaving = false) => {", "const commitEdit = (n: Node, text: string, leaving = false) => {")).toContain("isPathReadOnly(props.path)");
		expect(between(blocksSrc, "const commitEdit = (n: Node, text: string, leaving = false) => {", "const drop = (e: DragEvent, line: number) => {")).toContain("isPathReadOnly(props.path)");
		expect(between(blocksSrc, "const formatLines = async (", "const formatEdited = async (")).toContain("isPathReadOnly(props.path)");
		const wrap = between(blocksSrc, "const wrap = async (n: Node) => {", "const remove = async (n: Node) => {");
		expect(wrap.slice(wrap.indexOf("if (name === null) return;"))).toContain("isPathReadOnly(props.path)");
		const remove = between(blocksSrc, "const remove = async (n: Node) => {", "const opened = (");
		expect(remove.slice(remove.indexOf('!== "Delete") return;'))).toContain("isPathReadOnly(props.path)");
		const addRegion = between(blocksSrc, "const addNewRegion = async () => {", "const scrollToLocalProcedure = (");
		expect(addRegion.slice(addRegion.indexOf("if (name === null) return;"))).toContain("isPathReadOnly(props.path)");

		// Per-folder formatOnSave on card drag relocation & visible selection resolution
		const dropCard = between(blocksSrc, "const dropCardPayload = async (", "const insertRawAt = (");
		expect(dropCard).toContain("resolveLiveSettingsForPath(props.path).formatOnSave");
		expect(dropCard).not.toContain("state.settings.formatOnSave");
		expect(between(blocksSrc, "const findSelectedKey = () => {", "const clampLine = (line: number) => {")).toContain("resolveVisibleSelectionKey");
		expect(between(blocksSrc, "const visible = createMemo(() => {", "const selectedNode = () => {")).toContain("hideEntries: Boolean(normFilter())");
		expect(blocksSrc.split("\n").find((l) => l.includes("const editable = (n: Node) =>")) ?? "").toContain("isNonEditableCloser");

		// Collapse all keeps regions open and closes comment banners
		const collapseFn = between(blocksSrc, "const collapseAll = (all: boolean) => {", "const totalDiag =");
		expect(collapseFn).not.toContain('c.kind === "block"');
		expect(collapseFn).toContain('if (c.kind === "comment") all ? collapsed().add(c.fold) : collapsed().delete(c.fold);');
		expect(collapseFn).toContain('if (c.kind === "region" && !all) collapsed().delete(c.fold);');

		// Impact QuickPick, seed mode, header wrapping & spec defaults
		const impactFn = between(graphSrc, "const runTicketImpactAnalysis = async (", "let handledImpactReq = 0;");
		expect(impactFn).toContain("buildImpactPickTargets");
		expect(impactFn).toContain("resolveImpactSeedMode(");
		expect(impactFn).toMatch(/quickPick(?:<[^>]+>)?\(/);
		expect(graphSrc).toContain('createSignal<Filter>({ mode: "all", depth: 1 })');
		expect(graphSrc).toContain("const [impactHops, setImpactHops] = createSignal(4);");
		expect(spec).toContain("| `KNOB-03` | Graph filter | `all`, `depth:1` |");
		expect(spec).toContain("| `KNOB-08` | Impact hops | `4` (def), `1..6` |");

		const headerBlock = between(graphSrc, "<aside", "Copy Markdown");
		expect(headerBlock).toContain('flex: "1 1 130px"');
		expect(headerBlock).toContain('"min-width": "130px"');
		expect(headerBlock).toContain('"margin-left": "auto"');
	});

	test("[STATE-04][ERR-01][ERR-02][ERR-03][ERR-05][ERR-07][CTR-11] Persistent Graph mount, RegionBoundary isolation, Split Warm polarity, ELK error clear, empty condition & snippet error guards", () => {
		const appSrc = readSrc("src/view/App.tsx");
		const editorSrc = readSrc("src/view/editor/EditorGroup.tsx");
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const styleCss = readSrc("src/view/style.css");
		const paletteSrc = readSrc("src/view/panels/Palette.tsx");

		expect(appSrc).toContain("graphMounted()");
		expect(appSrc).toMatch(/display:\s*state\.centerView === "graph"\s*\?\s*"flex"\s*:\s*"none"/);
		expect(editorSrc).toMatch(/<RegionBoundary[^>]*>\s*<BlocksView/s);
		expect(graphSrc).toContain('if (progress().startsWith("Layout failed: ")) setProgress("");');
		expect(graphSrc).toContain("setProgress(`Layout failed: ${e?.message ?? e}`);");
		expect(blocksSrc).toContain("A condition cannot be empty; edit the statement in text to remove it.");

		const dropSnippet = between(blocksSrc, "const dropSnippetFile = async (", "const endLine = () =>");
		expect(dropSnippet).toContain("if (res.binary) return;");
		expect(dropSnippet).toContain("The snippet could not be read:");
		expect(paletteSrc).toContain("workspaceKey() !== startWs");

		const splitLine = styleCss.split("\n").find((l) => l.includes('[data-split="true"]') && l.includes(".blocks")) ?? "";
		expect(splitLine).toContain(".blocks");
		expect(splitLine).toContain(".graph");
	});

	test("[CTR-12] Public repository hygiene: zero forbidden work or legacy demo identifiers across Blocks, Graph, Palette, and spec", () => {
		const scanFiles = [
			"docs/features/blocks-view-and-call-graph.md",
			"src/view/panels/Palette.tsx",
			"test/blocksGraphAssurance.test.ts",
			"test/blocksGraphViewAssurance.test.ts",
			...readdirSync(resolve(ROOT, "src/view/blocks")).map((f) => join("src/view/blocks", f)),
			...readdirSync(resolve(ROOT, "src/view/graph")).map((f) => join("src/view/graph", f)),
		];
		const forbidden = [
			new RegExp("\\b" + "BA" + "L\\b"),
			new RegExp("\\b" + "BAL_" + "[A-Z0-9_]+"),
			new RegExp("\\b" + "balance" + "Demo\\b", "i"),
		];
		for (const rel of scanFiles) {
			const content = readSrc(rel);
			for (const rx of forbidden) {
				expect(rx.test(content), `Forbidden pattern ${rx} found in ${rel}`).toBe(false);
			}
		}
	});
});

// =============================================================================
// 6. CYCLE 3 ADVERSARIAL RUNTIME, SECURITY, IME, MULTI-ROOT & SYMLINK RATCHETS
// =============================================================================
describe("Cycle 3 Adversarial Runtime & Hardening Ratchets (C3-BG-01..C3-BG-12)", () => {
	test("[C3-BG-01][REQ-19][CTR-06][CTR-07][STATE-05][STATE-09][ERR-08] savePicture aborts cleanly on same-Primary workspaceResetEpoch() bump during ask or overwrite choose", async () => {
		const root = join("/ws", "same-primary-svg");
		const wsSame: Workspace = { root, name: "SamePrimary", folders: [{ path: root, name: "SamePrimary", primary: true, readOnly: false }] };
		const svg = new MiniSvgNode("svg");
		svg.appendChild(new MiniSvgNode("g", { transform: "translate(0,0)" }));
		(globalThis as any).getComputedStyle = () => ({ getPropertyValue: (k: string) => (k === "--bg" ? "#ffffff" : "") });
		(globalThis as any).XMLSerializer = class {
			serializeToString(n: MiniSvgNode) {
				return n.serialize();
			}
		};

		const calls: string[] = [];
		await withMockBackendWs(
			(method) => {
				calls.push(method);
				if (method === "create") return undefined;
				if (method === "write") return undefined;
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return null;
				if (method === "files") return [];
				if (method === "sizes") return {};
				return null;
			},
			async (pushEvent) => {
				stateMod.setState((s) => {
					s.workspace = wsSame;
				});
				flush();

				// 1. Trigger same-Primary full workspace reset while savePicture waits on askPrompt
				const p1 = pictureMod.savePicture(svg as any, { width: 160, height: 100 }, "docs/graph.svg", localPrompts);
				expect(await waitForOverlay()).not.toBeNull();
				const epochBefore = stateMod.workspaceResetEpoch();
				// Full reset: close workspace then re-open exact same Primary root -> same workspaceKey(), bumped epoch!
				pushEvent("workspaceChanged", { workspace: null, settings: { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) }, project: null, files: [] });
				await waitUntil(() => stateMod.state.workspace === null);
				pushEvent("workspaceChanged", { workspace: wsSame, settings: { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) }, project: null, files: [] });
				await waitUntil(() => stateMod.workspaceResetEpoch() > epochBefore && stateMod.state.workspace?.root === root);
				expect(stateMod.workspaceResetEpoch()).toBeGreaterThan(epochBefore);
				expect(stateMod.state.workspace?.root).toBe(root);
				calls.length = 0;

				dismissCurrentOverlay("docs/stale-after-reset.svg");
				await p1;
				expect(calls.filter((m) => m === "create" || m === "write")).toEqual([]);
			},
		);

		// 2. Trigger same-Primary reset while savePicture waits on overwrite choosePrompt
		const calls2: string[] = [];
		await withMockBackendWs(
			(method) => {
				calls2.push(method);
				if (method === "create") throw new Error("already exists");
				if (method === "historyKeep" || method === "write") return undefined;
				if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
				if (method === "project") return null;
				if (method === "files") return [];
				return null;
			},
			async (pushEvent) => {
				stateMod.setState((s) => {
					s.workspace = wsSame;
				});
				flush();
				const p2 = pictureMod.savePicture(svg as any, { width: 160, height: 100 }, "docs/existing.svg", localPrompts);
				expect(await waitForOverlay()).not.toBeNull();
				dismissCurrentOverlay("docs/existing.svg");
				// Wait for "already exists" overwrite prompt
				const confirmOverlay = await waitForOverlay();
				expect(confirmOverlay).not.toBeNull();
				const epochBefore = stateMod.workspaceResetEpoch();
				pushEvent("workspaceChanged", { workspace: null, settings: { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) }, project: null, files: [] });
				await waitUntil(() => stateMod.state.workspace === null);
				pushEvent("workspaceChanged", { workspace: wsSame, settings: { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) }, project: null, files: [] });
				await waitUntil(() => stateMod.workspaceResetEpoch() > epochBefore && stateMod.state.workspace?.root === root);
				expect(stateMod.workspaceResetEpoch()).toBeGreaterThan(epochBefore);
				calls2.length = 0;

				dismissCurrentOverlay("Replace");
				await p2;
				expect(calls2.filter((m) => m === "historyKeep" || m === "write")).toEqual([]);
			},
		);
	});

	test("[C3-BG-01][C3-BG-02][REQ-11][REQ-14][STATE-05][STATE-06][STATE-09] Mounted GraphView re-refreshes automatically on same-Primary full workspace reset and resets transient state cleanly", async () => {
		const root = join("/ws", "graph-same-reset");
		const scriptA = join(root, "src", "Alpha.ssl");
		const wsSame: Workspace = { root, name: "AlphaWs", folders: [{ path: root, name: "AlphaWs", primary: true, readOnly: false }] };
		let loadCount = 0;
		const origCaps = sessionMod.session.capabilities;
		const origReq = sessionMod.session.request.bind(sessionMod.session);
		const origReady = (sessionMod.session as any).waitReady.bind(sessionMod.session);
		const origReset = (sessionMod.session as any).reset.bind(sessionMod.session);
		const origEnsureStarted = (sessionMod.session as any).ensureStarted.bind(sessionMod.session);
		sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		(sessionMod.session as any).waitReady = async () => {};
		(sessionMod.session as any).reset = () => {
			origReset();
			sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		};
		(sessionMod.session as any).ensureStarted = async () => {};
		(sessionMod.session as any).request = async (method: string) => {
			if (method === "ssl/callGraph") {
				loadCount++;
				return {
					indexing: false,
					nodes: [
						{ id: "s:a", kind: "script", name: "Alpha", location: { uri: makeUri("file", scriptA).toString() } },
						{ id: "p:a", kind: "procedure", name: "RunAlpha", parent: "s:a", location: { uri: makeUri("file", scriptA).toString(), range: { start: { line: 0 }, end: { line: 2 } } } },
					],
					edges: [],
				};
			}
			return null;
		};

		try {
			await withMockBackendWs(
				(method) => {
					if (method === "sizes") return { [scriptA]: 100 };
					if (method === "lspState") return { state: "running" };
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					if (method === "project") return null;
					if (method === "files") return [];
					return null;
				},
				async (pushEvent) => {
					stateMod.setState((s) => {
						s.workspace = wsSame;
						s.centerView = "graph";
						s.lsp = { state: "running" };
					});
					flush();

					const diags = await captureSolidDiagnostics(async () => {
						const dispose = createRoot((d) => {
							graphViewMod.GraphView();
							return d;
						});
						try {
							flush();
							await waitUntil(() => loadCount >= 1 && graphBridgeMod.activeGraphBridge() !== null);
							flush();
							expect(loadCount).toBe(1);
							const bridge = graphBridgeMod.activeGraphBridge()!;
							// By the name the graph itself gives it, as every caller has it: a path is written another way on Windows.
							const drawn = () => bridge.targets().find((each) => each.label.includes("Alpha"));
							await waitUntil(() => Boolean(drawn()));
							bridge.focusTarget(drawn()!.id);
							flush();
							expect(bridge.filterMode()).toBe("around");

							// Same-Primary full reset while LSP stays "running" must clear filter AND trigger a fresh loadGraph()!
							const before = loadCount;
							const epochBefore = stateMod.workspaceResetEpoch();
							pushEvent("workspaceChanged", { workspace: wsSame, reason: "reset" });
							await waitUntil(() => stateMod.workspaceResetEpoch() > epochBefore);
							// Re-enter Graph view to read bridge after reset (handleRemoteWorkspaceChange resets centerView -> "editors")
							stateMod.setState((s) => {
								s.centerView = "graph";
							});
							await waitUntil(() => loadCount > before && graphBridgeMod.activeGraphBridge()?.filterMode() === "all");

							expect(stateMod.workspaceResetEpoch()).toBeGreaterThan(epochBefore);
							const refreshedBridge = graphBridgeMod.activeGraphBridge()!;
							expect(refreshedBridge.filterMode()).toBe("all");
							expect(loadCount).toBeGreaterThan(before);
						} finally {
							dispose();
							flush();
						}
					});
					expect(diags).toEqual([]);
				},
			);
		} finally {
			sessionMod.session.capabilities = origCaps;
			(sessionMod.session as any).request = origReq;
			(sessionMod.session as any).waitReady = origReady;
			(sessionMod.session as any).reset = origReset;
			(sessionMod.session as any).ensureStarted = origEnsureStarted;
		}
	});

	test("[C3-BG-05][C3-BG-10][REQ-11][REQ-12][REQ-18][CTR-07][CTR-08] Multi-root custom secondary display name ticket matching, openGraphFocusedOn exact-path precedence, and loadGraph .ssl-studio/ scratch filter", async () => {
		const primaryRoot = join("/ws", "mr-app");
		const secRoot = join("/opt", "repos", "starlims-core");
		const shadowedPath = join(primaryRoot, "sub", "sharedlib", "src", "Helpers.ssl");
		const secPath = join(secRoot, "src", "Helpers.ssl");
		const secOnlyPath = join(secRoot, "src", "CoreOnly.ssl");
		const wsMr: Workspace = {
			root: primaryRoot,
			name: "MrApp",
			folders: [
				{ path: primaryRoot, name: "MrApp", primary: true, readOnly: false },
				{ path: secRoot, name: "SharedLib", primary: false, readOnly: false },
			],
		};

		const origCaps = sessionMod.session.capabilities;
		const origReq = sessionMod.session.request.bind(sessionMod.session);
		const origReady = (sessionMod.session as any).waitReady.bind(sessionMod.session);

		try {
			// Part A: Multi-root custom display name + openGraphFocusedOn exact-path precedence
			sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
			(sessionMod.session as any).waitReady = async () => {};
			(sessionMod.session as any).request = async (method: string) => {
				if (method === "ssl/callGraph") {
					return {
						indexing: false,
						nodes: [
							// Shadowed path appears BEFORE secPath in scripts list and has 2 procedures (distinct tally!)
							{ id: "s:shadow", kind: "script", name: "Helpers", location: { uri: makeUri("file", shadowedPath).toString() } },
							{ id: "p:shadow1", kind: "procedure", name: "ShadowOne", parent: "s:shadow", location: { uri: makeUri("file", shadowedPath).toString(), range: { start: { line: 0 }, end: { line: 2 } } } },
							{ id: "p:shadow2", kind: "procedure", name: "ShadowTwo", parent: "s:shadow", location: { uri: makeUri("file", shadowedPath).toString(), range: { start: { line: 4 }, end: { line: 6 } } } },
							// Exact secPath appears AFTER shadowedPath and has a unique procedure `RealSecProc`
							{ id: "s:sec", kind: "script", name: "Helpers", location: { uri: makeUri("file", secPath).toString() } },
							{ id: "p:sec", kind: "procedure", name: "RealSecProc", parent: "s:sec", location: { uri: makeUri("file", secPath).toString(), range: { start: { line: 0 }, end: { line: 2 } } } },
							// Secondary-only script referenced via custom display name `SharedLib/src/CoreOnly.ssl`
							{ id: "s:seconly", kind: "script", name: "CoreOnly", location: { uri: makeUri("file", secOnlyPath).toString() } },
							{ id: "p:seconly", kind: "procedure", name: "CoreHelper", parent: "s:seconly", location: { uri: makeUri("file", secOnlyPath).toString(), range: { start: { line: 0 }, end: { line: 2 } } } },
						],
						edges: [
							{ from: "p:shadow1", to: "p:shadow2", kind: "DoProc", sites: [{ uri: makeUri("file", shadowedPath).toString(), line: 1 }] },
						],
					};
				}
				return null;
			};

			await withMockBackendWs(
				(method) => {
					if (method === "sizes") {
						return {
							[shadowedPath]: 80,
							[shadowedPath.replace(/\\/g, "/")]: 80,
							[secPath]: 120,
							[secPath.replace(/\\/g, "/")]: 120,
							[secOnlyPath]: 90,
							[secOnlyPath.replace(/\\/g, "/")]: 90,
						};
					}
					if (method === "docs") {
						return [
							{
								path: join(primaryRoot, "docs", "tickets", "TKT-901.md"),
								name: "TKT-901.md",
								group: "tickets",
								exists: true,
								ticket: "TKT-901",
								title: "SharedLib helpers",
								codeRefs: ["SharedLib/src/CoreOnly.ssl"],
							},
						];
					}
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					if (method === "project") return null;
					if (method === "files") return [];
					return null;
				},
				async () => {
					stateMod.setState((s) => {
						s.workspace = wsMr;
						s.centerView = "graph";
						s.lsp = { state: "running" };
					});
					flush();

					const dispose = createRoot((d) => {
						projectMod.useProject();
						graphViewMod.GraphView();
						return d;
					});
					try {
						flush();
						// Wait for useProject's debounce (150 ms) and loadGraph() to land, however long that takes here
						await waitUntil(() => projectMod.docs().length === 1 && (graphBridgeMod.activeGraphBridge()?.targets().length ?? 0) > 0);
						flush();

						// Custom display name `SharedLib/src/Helpers.ssl` matches secondary disk path `/opt/repos/starlims-core/src/Helpers.ssl`
						expect(projectMod.docs().length).toBe(1);
						graphViewMod.setGraphTicketHighlight("TKT-901");
						flush();
						expect(graphViewMod.graphHighlightedCount()).toBe(1);

						// openGraphFocusedOn exact-path precedence picks secPath (`RealSecProc`) instead of shadowedPath earlier in g.scripts!
						graphViewMod.openGraphFocusedOn(secPath, "RealSecProc");
						flush();
						const bridge = graphBridgeMod.activeGraphBridge()!;
						expect(bridge.filterMode()).toBe("around");
						expect(bridge.focusId?.()?.replace(/\\/g, "/")).toBe(`${secPath.replace(/\\/g, "/")}#RealSecProc`);
					} finally {
						dispose();
						flush();
					}
				},
			);

			// Part B: loadGraph leaves out `.ssl-studio/` scratch files, as scripts and as callers (C3-BG-10)
			// Forward-slashed synthetic paths, so Uri.parse(uri).fsPath agrees across Windows and POSIX.
			const scratchUri = makeUri("file", "/ws/mr-app/.ssl-studio/Scratch.ssl").toString();
			const realPath = "/ws/mr-app/src/Real.ssl";
			const realUri = makeUri("file", realPath).toString();
			const at = (uri: string) => ({ uri, range: { start: { line: 0 }, end: { line: 1 } } });
			(sessionMod.session as any).request = async () => ({
				indexing: false,
				nodes: [
					{ id: "s:scratch", kind: "script", name: "Scratch", location: { uri: scratchUri } },
					{ id: "p:scratch", kind: "procedure", name: "ScratchProc", parent: "s:scratch", location: at(scratchUri) },
					{ id: "s:real", kind: "script", name: "Real", location: { uri: realUri } },
					{ id: "p:real", kind: "procedure", name: "Run", parent: "s:real", location: at(realUri) },
				],
				edges: [{ from: "p:scratch", to: "p:real", kind: "DoProc", sites: [{ uri: scratchUri, line: 1 }] }],
			});
			const kept = await loadGraphMod.loadGraph(() => {});
			expect(kept.scripts.map((s) => s.path.replace(/\\/g, "/"))).toEqual([realPath]);
			expect(kept.edges.every((e) => !e.from.includes(".ssl-studio") && !e.to.includes(".ssl-studio"))).toBe(true);
		} finally {
			sessionMod.session.capabilities = origCaps;
			(sessionMod.session as any).request = origReq;
			(sessionMod.session as any).waitReady = origReady;
		}
	});

	test("[REQ-11] a call graph asked for while the server still reads the project waits for it, and says so", async () => {
		const was = { request: sessionMod.session.request, ready: sessionMod.session.waitReady };
		const at = (name: string) => ({ uri: makeUri("file", `/ws/app/src/${name}.ssl`).toString(), range: { start: { line: 0 }, end: { line: 1 } } });
		const nodes = [
			{ id: "s:a", kind: "script", name: "A", location: at("A") },
			{ id: "p:a", kind: "procedure", name: "Run", parent: "s:a", location: at("A") },
			{ id: "s:b", kind: "script", name: "B", location: at("B") },
			{ id: "p:b", kind: "procedure", name: "Go", parent: "s:b", location: at("B") },
		];
		let asked = 0;
		(sessionMod.session as any).waitReady = async () => {};
		(sessionMod.session as any).request = async () => (++asked < 3 ? { indexing: true, nodes: nodes.slice(0, 2), edges: [] } : { indexing: false, nodes, edges: [] });
		try {
			const said: string[] = [];
			const whole = await loadGraphMod.loadGraph((says) => said.push(says));
			expect([asked, whole.truncated, whole.scripts.length]).toEqual([3, false, 2]);
			expect(said[0]).toBe("The language server is still reading the project: 1 script so far…");
			// One that never ends is shown as far as it got, and says that it is not all.
			asked = -1000;
			expect((await loadGraphMod.loadGraph(() => {}, undefined, 0)).truncated).toBe(true);
			// Whoever left does not wait on.
			const gone = new AbortController();
			const reading = loadGraphMod.loadGraph(() => gone.abort(), gone.signal);
			expect(reading).rejects.toThrow();
		} finally {
			(sessionMod.session as any).request = was.request;
			(sessionMod.session as any).waitReady = was.ready;
		}
	});

	test("[REQ-01] a Blocks view that is not there yet gets the keyboard when it is, unless somebody has it", () => {
		const took: string[] = [];
		const handle = (path: string) => ({ path, insertText: () => true, takeKeyboard: () => void took.push(path) });
		blocksBridgeMod.focusBlocks(7);
		blocksBridgeMod.registerBlocksView(7, handle("/a.ssl"));
		expect(took).toEqual(["/a.ssl"]);
		// Once: the next one to be opened there does not take it unasked.
		blocksBridgeMod.registerBlocksView(7, handle("/b.ssl"));
		expect(took).toEqual(["/a.ssl"]);
		blocksBridgeMod.focusBlocks(7);
		expect(took).toEqual(["/a.ssl", "/b.ssl"]);
		blocksBridgeMod.registerBlocksView(7, undefined);
		const at = (tagName: string, inside = "") => ({ tagName, isConnected: true, closest: (css: string) => (inside && css.includes(inside) ? {} : null) }) as any;
		expect([null, at("BODY"), at("BUTTON", ".mode-switch"), at("DIV", '[role="tab"]')].every(blocksBridgeMod.keyboardIsFree)).toBe(true);
		expect(blocksBridgeMod.keyboardIsFree(at("INPUT"))).toBe(false);
	});

	test("[C3-BG-06][C3-BG-07][C3-BG-11][REQ-08][REQ-16][CTR-11] Dynamic macOS shortcut labels, Keys Finder row, and IME composition guard on Graph window Ctrl+F", async () => {
		const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
		try {
			Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true, writable: true });
			const macBlocks = blocksViewMod.blocksShortcutLabels();
			expect(macBlocks.find).toBe("Cmd+F");
			expect(macBlocks.undo).toBe("Cmd+Z");
			expect(macBlocks.moveUp).toBe("Move up (Option+Up)");
			expect(macBlocks.moveDown).toBe("Move down (Option+Down)");
			expect(macBlocks.filter).toBe("Filter regions and procedures (Cmd+F)");
			expect(macBlocks.overview).toContain("Cmd+F");
			expect(macBlocks.overview).toContain("Option+Up/Down");
			expect(macBlocks.overview).toContain("Cmd+Z");
			expect(macBlocks.overview).not.toContain("Ctrl+");

			const macGraphKeys = graphViewMod.graphKeysRows();
			expect(macGraphKeys[0]?.[0]).toBe("Cmd+F");

			Object.defineProperty(globalThis, "navigator", { value: { platform: "Linux x86_64" }, configurable: true, writable: true });
			const linuxBlocks = blocksViewMod.blocksShortcutLabels();
			expect(linuxBlocks.find).toBe("Ctrl+F");
			expect(linuxBlocks.moveUp).toBe("Move up (Alt+Up)");
			expect(graphViewMod.graphKeysRows()[0]?.[0]).toBe("Ctrl+F");
		} finally {
			if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc);
			else delete (globalThis as any).navigator;
		}

		// Runtime IME guard on GraphView window-level Ctrl+F listener (onWindowKey)
		stateMod.setState((s) => {
			s.centerView = "graph";
			s.lsp = { state: "stopped" };
		});
		flush();
		const dispose = createRoot((d) => {
			graphViewMod.GraphView();
			return d;
		});
		try {
			flush();
			const keyListeners = [...(windowListeners.get("keydown") ?? [])];
			expect(keyListeners.length).toBeGreaterThan(0);
			let prevented = 0;
			const composingEvt = {
				ctrlKey: true,
				metaKey: false,
				shiftKey: false,
				altKey: false,
				key: "f",
				isComposing: true,
				keyCode: 70,
				target: null,
				preventDefault: () => { prevented++; },
				stopPropagation: () => {},
			};
			const keyCode229Evt = { ...composingEvt, isComposing: false, keyCode: 229 };
			for (const fn of keyListeners) {
				fn(composingEvt);
				fn(keyCode229Evt);
			}
			expect(prevented).toBe(0);
		} finally {
			dispose();
			flush();
		}
	});

	test("[C3-BG-02][C3-BG-03][C3-BG-04][C3-BG-06][C3-BG-09][C3-BG-11] Hardening contract verification across BlocksView, GraphView, Finder, and EditorGroup", () => {
		const blocksSrc = readSrc("src/view/blocks/BlocksView.tsx");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		const finderSrc = readSrc("src/view/graph/Finder.tsx");
		const editorGroupSrc = readSrc("src/view/editor/EditorGroup.tsx");

		// C3-BG-03: peer-sync/external-edit version anchor prevents silent overwrite of open inline edit
		expect(between(blocksSrc, "const beginEdit =", "const commitCondition =")).toContain("editStartVersion = model && !model.isDisposed() ? model.getVersionId() : -1;");
		expect(between(blocksSrc, "const commitCondition =", "const commitEdit =")).toContain("hasInlineEditDrifted(editStartVersion, model.getVersionId(), editStartEpoch, workspaceResetEpoch())");
		expect(between(blocksSrc, "const commitEdit =", "const drop =")).toContain("hasInlineEditDrifted(editStartVersion, model.getVersionId(), editStartEpoch, workspaceResetEpoch())");
		expect(blocksSrc).toContain("The text changed while you were editing this block. Copy your text or press Escape to drop it.");

		// C3-BG-P2-02: both wrap() and addNewRegion() abort inside their regionNameRefusal re-prompt loops on unmount/path-switch/epoch-bump
		for (const fnBody of [
			between(blocksSrc, "const wrap = async (n: Node) => {", "const remove = async (n: Node) => {"),
			between(blocksSrc, "const addNewRegion = async () => {", "const scrollToLocalProcedure ="),
		]) {
			expect(fnBody).toContain("const stillAlive = () => !blocksDisposed && props.path === startPath && workspaceResetEpoch() === startEpoch && !model.isDisposed() && doc()?.model === model;");
			expect(fnBody.split("if (!stillAlive()) return;").length - 1).toBeGreaterThanOrEqual(3);
			expect(fnBody.indexOf("if (!stillAlive()) return;")).toBeLessThan(fnBody.indexOf("while (name !== null && regionNameRefusal("));
		}

		// C3-BG-02: BlocksView clears editing() on path switch and full workspace reset
		const pathReset = between(blocksSrc, "() => props.path,", "{ defer: true },");
		expect(pathReset).toContain("setEditing(null);");
		const epochReset = between(blocksSrc, "() => blocksResetEpoch(),", "{ defer: true },");
		expect(epochReset).toContain("setEditing(null);");
		expect(epochReset).toContain("setFilterText(\"\");");

		// C3-BG-04: GraphView uses null-prototype actions/KIND_WORDS and Object.hasOwn guards
		expect(graphSrc).toContain("Object.assign(Object.create(null), {");
		expect(graphSrc).toContain("Object.hasOwn(actions, key)");
		expect(graphSrc).toContain("Object.hasOwn(KIND_WORDS, kind)");
		expect(blocksSrc).toContain("Object.hasOwn(d, key)");

		// C3-BG-06: IME composition guards across BlocksView, Finder, and GraphView
		expect(blocksSrc.split("if (e.isComposing || e.keyCode === 229) return;").length - 1).toBeGreaterThanOrEqual(5);
		expect(finderSrc).toContain("if (e.isComposing || e.keyCode === 229) return;");
		expect(graphSrc.split("if (e.isComposing || e.keyCode === 229) return;").length - 1).toBeGreaterThanOrEqual(6);

		// C3-BG-09 & C3-BG-11: Escape focus restoration (incl. List-mode Finder) + Keys close button
		expect(graphSrc).toContain("const closeKeys =");
		expect(graphSrc).toContain("const closeLegend =");
		expect(graphSrc).toContain("const closeImpact =");
		expect(graphSrc).toContain('aria-label="Close keys"');
		expect(graphSrc).toContain('graphRootEl?.querySelector<HTMLElement>(".graph-find-open")');

		// C3-BG-01: EditorGroup app.show-in-call-graph checks workspaceResetEpoch() across async imports
		const showInGraph = between(editorGroupSrc, 'id: "app.show-in-call-graph"', "let disposeGitMarks:");
		expect(showInGraph).toContain("workspaceResetEpoch() !== startEpoch");
	});

	test("[C3-BG-12][REQ-10][REQ-19][CTR-06][CTR-07][ERR-09] POSIX symlinked-ancestor workspace roots enforce nested Read-Only guards and relativeInWorkspace cleanly", async () => {
		const tmpBase = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-bg-sym-")));
		try {
			const realRoot = join(tmpBase, "real-ws");
			const nestedRoDir = join(realRoot, "src", "locked");
			mkdirSync(nestedRoDir, { recursive: true });
			const writableFile = join(realRoot, "src", "Open.ssl");
			const lockedFile = join(nestedRoDir, "Frozen.ssl");
			writeFileSync(writableFile, ":PROCEDURE OpenProc;\n:ENDPROC;\n");
			writeFileSync(lockedFile, ":PROCEDURE FrozenProc;\n:ENDPROC;\n");

			const linkRoot = join(tmpBase, "link-ws");
			let hasSymlink = false;
			{
				symlinkSync(realRoot, linkRoot, "dir");
				hasSymlink = true;
			}

			const activeRoot = hasSymlink ? realpathSync.native(linkRoot) : realRoot;
			stateMod.setState((s) => {
				s.workspace = {
					root: activeRoot,
					name: "SymWs",
					folders: [
						{ path: activeRoot, name: "SymWs", primary: true, readOnly: false },
						{ path: nestedRoDir, name: "Locked", primary: false, readOnly: true },
					],
				};
			});
			flush();

			expect(stateMod.isInsideWorkspace(writableFile)).toBe(true);
			expect(stateMod.isInsideWorkspace(lockedFile)).toBe(true);
			expect(stateMod.isPathReadOnly(writableFile)).toBe(false);
			expect(stateMod.isPathReadOnly(lockedFile)).toBe(true);
			expect(stateMod.relativeInWorkspace(lockedFile).replace(/\\/g, "/")).toBe("Locked/Frozen.ssl");

			// savePicture into nested RO subfolder must refuse fail-closed with zero writes
			const svg = new MiniSvgNode("svg");
			svg.appendChild(new MiniSvgNode("g", { transform: "translate(0,0)" }));
			(globalThis as any).getComputedStyle = () => ({ getPropertyValue: (k: string) => (k === "--bg" ? "#ffffff" : "") });
			(globalThis as any).XMLSerializer = class {
				serializeToString(n: MiniSvgNode) {
					return n.serialize();
				}
			};
			let writeAttempted = false;
			await withMockBackendWs(
				(method) => {
					if (method === "create" || method === "write") writeAttempted = true;
					return null;
				},
				async () => {
					const p = pictureMod.savePicture(svg as any, { width: 120, height: 80 }, "src/locked/out.svg", localPrompts);
					expect(await waitForOverlay()).not.toBeNull();
					dismissCurrentOverlay("src/locked/out.svg");
					await p;
				},
			);
			expect(writeAttempted).toBe(false);
		} finally {
			rmSync(tmpBase, { recursive: true, force: true });
		}
	});

	test("[C3-BG-Q1][REQ-11][CTR-07][CTR-08][CTR-11][STATE-05][ERR-02] Call Graph Option A quiet stale indicator reacts to local save & peer fileChanged for workspace SSL/DS scripts only, clears on successful Refresh / reset / close, and passes 27-theme WCAG AA", async () => {
		// 1. Pure path filter covers all 6 SSL/DS extensions case-insensitively and excludes .ssl-studio/ & non-scripts
		for (const ok of [
			"/ws/src/Order.ssl",
			"/ws/src/Legacy.SRVSCR",
			"/ws/src/Query.ds",
			"/ws/src/Export.ssl.txt",
			"/ws/src/Old.srvscr.txt",
			"/ws/src/Lookup.DS.TXT",
		]) {
			expect(stateMod.isCallGraphScriptPath(ok)).toBe(true);
		}
		for (const bad of [
			"/ws/.ssl-studio/Scratch.ssl",
			"/ws\\.ssl-studio\\Scratch.ds",
			"/ws/docs/notes.md",
			"/ws/.ssl-studio/settings.json",
			"/ws/docs/registries/codes.csv",
		]) {
			expect(stateMod.isCallGraphScriptPath(bad)).toBe(false);
		}

		// 2. Runtime mounted GraphView lifecycle: local save, peer fileChanged, mid-flight edit, failed refresh, reset & close
		const rootPrimary = join("/ws", "stale-primary");
		const rootSec = join("/ws", "stale-sec");
		const scriptPrimary = join(rootPrimary, "src", "Main.ssl");
		const scriptSecDs = join(rootSec, "src", "Lookup.ds");
		const scratchScript = join(rootPrimary, ".ssl-studio", "Scratch.ssl");
		const docFile = join(rootPrimary, "docs", "Notes.md");
		const externalScript = join("/outside", "Other.ssl");
		const wsMr: Workspace = {
			root: rootPrimary,
			name: "StalePrimary",
			folders: [
				{ path: rootPrimary, name: "StalePrimary", primary: true, readOnly: false },
				{ path: rootSec, name: "StaleSec", primary: false, readOnly: false },
			],
		};

		let callGraphCount = 0;
		let failNextLoad = false;
		let holdNextLoad: ((v: any) => void) | null = null;
		const sampleGraphResponse = () => ({
			indexing: false,
			nodes: [
				{ id: "s:main", kind: "script", name: "Main", location: { uri: makeUri("file", scriptPrimary).toString() } },
				{ id: "p:main", kind: "procedure", name: "RunMain", parent: "s:main", location: { uri: makeUri("file", scriptPrimary).toString(), range: { start: { line: 0 }, end: { line: 2 } } } },
			],
			edges: [],
		});

		const origCaps = sessionMod.session.capabilities;
		const origReq = sessionMod.session.request.bind(sessionMod.session);
		const origReady = (sessionMod.session as any).waitReady.bind(sessionMod.session);
		const origReset = (sessionMod.session as any).reset.bind(sessionMod.session);
		const origEnsureStarted = (sessionMod.session as any).ensureStarted.bind(sessionMod.session);
		sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		(sessionMod.session as any).waitReady = async () => {};
		(sessionMod.session as any).reset = () => {
			origReset();
			sessionMod.session.capabilities = { experimental: { ssl: { callGraph: 1 } } };
		};
		(sessionMod.session as any).ensureStarted = async () => {};
		(sessionMod.session as any).request = async (method: string) => {
			if (method === "ssl/callGraph") {
				callGraphCount++;
				if (failNextLoad) {
					failNextLoad = false;
					throw new Error("simulated callGraph error");
				}
				if (holdNextLoad) {
					const held = new Promise((r) => {
						holdNextLoad = r;
					});
					return held;
				}
				return sampleGraphResponse();
			}
			return null;
		};

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "sizes") return { [scriptPrimary]: 100 };
					if (method === "lspState") return { state: "running" };
					if (method === "write") return { mtime: Date.now() };
					if (method === "read") {
						const p = String(args[0] ?? "");
						return { text: p.endsWith(".ds") ? "SELECT 1" : ":PROCEDURE RunMain;\n:ENDPROC;\n", mtime: Date.now(), binary: false };
					}
					if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
					if (method === "project") return null;
					if (method === "files") return [];
					return null;
				},
				async (pushEvent) => {
					const mainModel = makeFakeModel(":PROCEDURE RunMain;\n:ENDPROC;\n", "ssl", scriptPrimary);
					stateMod.documents.set(scriptPrimary, {
						path: scriptPrimary,
						model: mainModel,
						mtime: 1,
						savedVersion: 1,
						savedText: mainModel.getValue(),
						binary: false,
					} as any);
					stateMod.setState((s) => {
						s.workspace = wsMr;
						s.centerView = "graph";
						s.lsp = { state: "running" };
					});
					flush();

					const dispose = createRoot((d) => {
						graphViewMod.GraphView();
						return d;
					});
					try {
						flush();
						await waitUntil(() => callGraphCount >= 1 && (graphBridgeMod.activeGraphBridge()?.targets().length ?? 0) > 0);
						flush();
						const bridge = graphBridgeMod.activeGraphBridge()!;
						expect(callGraphCount).toBe(1);
						expect(bridge.scriptsStale?.()).toBe(false);

						// Non-SSL docs, .ssl-studio/ scratch, external paths & stale prior-epoch events must NOT mark stale
						stateMod.scriptsChanged.fire(docFile);
						stateMod.scriptsChanged.fire(scratchScript);
						stateMod.scriptsChanged.fire(externalScript);
						stateMod.scriptsChanged.fire(scriptPrimary, stateMod.workspaceResetEpoch() - 1);
						pushEvent("fileChanged", { path: docFile });
						pushEvent("fileChanged", { path: scratchScript });
						// A check that nothing marks stale, so a fixed wait stays: a slow runner cannot fail it.
						await new Promise((r) => setTimeout(r, 30));
						flush();
						expect(bridge.scriptsStale?.()).toBe(false);

						// Local save of open workspace SSL script marks stale WITHOUT auto-refreshing
						mainModel.setValue(":PROCEDURE RunMain;\n  x := 1;\n:ENDPROC;\n");
						const saved = await stateMod.save(scriptPrimary, { format: false });
						expect(saved).toBe(true);
						flush();
						expect(bridge.scriptsStale?.()).toBe(true);
						expect(callGraphCount).toBe(1);

						// Failed Refresh leaves stale indicator active
						failNextLoad = true;
						bridge.refresh();
						await waitUntil(() => callGraphCount >= 2);
						// The failed load is handled a few microtasks after the call: let them run.
						await new Promise((r) => setTimeout(r, 10));
						flush();
						expect(callGraphCount).toBe(2);
						expect(bridge.scriptsStale?.()).toBe(true);

						// Successful Refresh clears stale indicator
						bridge.refresh();
						await waitUntil(() => callGraphCount >= 3 && bridge.scriptsStale?.() === false);
						flush();
						expect(callGraphCount).toBe(3);
						expect(bridge.scriptsStale?.()).toBe(false);

						// WebSocket peer `fileChanged` on secondary-folder `.ds` marks stale WITHOUT auto-refreshing
						pushEvent("fileChanged", { path: scriptSecDs });
						await waitUntil(() => bridge.scriptsStale?.() === true);
						flush();
						expect(bridge.scriptsStale?.()).toBe(true);
						expect(callGraphCount).toBe(3);

						// Script change arriving mid-flight during Refresh keeps stale=true when older snapshot returns
						let resolveHeld!: (v: any) => void;
						holdNextLoad = (v: any) => {
							resolveHeld(v);
						};
						const origReqInner = (sessionMod.session as any).request;
						(sessionMod.session as any).request = (method: string) => {
							if (method === "ssl/callGraph") {
								callGraphCount++;
								return new Promise((r) => {
									resolveHeld = r;
								});
							}
							return origReqInner(method);
						};
						bridge.refresh();
						await waitUntil(() => callGraphCount >= 4);
						stateMod.scriptsChanged.fire(scriptPrimary);
						resolveHeld(sampleGraphResponse());
						(sessionMod.session as any).request = origReqInner;
						holdNextLoad = null;
						await new Promise((r) => setTimeout(r, 30));
						flush();
						expect(bridge.scriptsStale?.()).toBe(true);

						// Full workspace reset clears stale indicator
						const epochBeforeStaleReset = stateMod.workspaceResetEpoch();
						const loadsBeforeStaleReset = callGraphCount;
						pushEvent("workspaceChanged", { workspace: wsMr, reason: "reset" });
						await waitUntil(() => stateMod.workspaceResetEpoch() > epochBeforeStaleReset);
						stateMod.setState((s) => {
							s.centerView = "graph";
						});
						// The reset reloads the graph: wait for that load to land, or it clears the stale mark set below.
						await waitUntil(() => callGraphCount > loadsBeforeStaleReset && graphBridgeMod.activeGraphBridge()?.scriptsStale?.() === false);
						await new Promise((r) => setTimeout(r, 10));
						flush();
						expect(graphBridgeMod.activeGraphBridge()?.scriptsStale?.()).toBe(false);

						// A folder that is another one since is told of by itself, with all scripts in it
						pushEvent("folderReplaced", { path: rootSec });
						await waitUntil(() => graphBridgeMod.activeGraphBridge()?.scriptsStale?.() === true);
						expect(graphBridgeMod.activeGraphBridge()?.scriptsStale?.()).toBe(true);
						graphBridgeMod.activeGraphBridge()!.refresh();
						await waitUntil(() => graphBridgeMod.activeGraphBridge()?.scriptsStale?.() === false);
						expect(graphBridgeMod.activeGraphBridge()?.scriptsStale?.()).toBe(false);

						// Mark stale via scriptsCameTo when renaming a script away to a non-script (Main.ssl -> Main.txt), then close clears stale
						await stateMod.scriptsCameTo(join(rootPrimary, "src", "Main.txt"), scriptPrimary, "file");
						await waitUntil(() => graphBridgeMod.activeGraphBridge()?.scriptsStale?.() === true);
						expect(graphBridgeMod.activeGraphBridge()?.scriptsStale?.()).toBe(true);
						stateMod.setState((s) => {
							s.workspace = null;
						});
						flush();
						expect(graphBridgeMod.activeGraphBridge()?.scriptsStale?.()).toBe(false);
					} finally {
						dispose();
						flush();
					}
				},
			);
		} finally {
			sessionMod.session.capabilities = origCaps;
			(sessionMod.session as any).request = origReq;
			(sessionMod.session as any).waitReady = origReady;
			(sessionMod.session as any).reset = origReset;
			(sessionMod.session as any).ensureStarted = origEnsureStarted;
		}

		// 3. 27-theme WCAG AA contrast (>= 4.5:1) for `.graph-stale-btn` rest (10%) & hover (16%) on `--tab-bg`
		const extraCss = readSrc("src/view/graph/graphExtra.css");
		expect(extraCss).toContain(".graph-stale-btn");
		expect(extraCss).toContain("color: var(--strong-fg);");
		const graphSrc = readSrc("src/view/graph/GraphView.tsx");
		expect(graphSrc).toContain('aria-label="Scripts changed — Refresh Call Graph"');
		expect(graphSrc).toContain('<Icon name="refresh" />');

		const allThemes = [
			{
				id: "classic-dark",
				tabBg: "#16181d",
				acc: dark.colors["focusBorder"]!,
				strong: dark.colors["tab.activeForeground"]!,
			},
			{
				id: "classic-light",
				tabBg: "#eceef1",
				acc: light.colors["focusBorder"]!,
				strong: light.colors["tab.activeForeground"]!,
			},
			...allOklchThemes().map((t) => ({
				id: t.id,
				tabBg: t.studio.editorStripBg ?? t.studio.tabBg,
				acc: t.studio.editorAccent ?? t.colors["focusBorder"]!,
				strong: t.studio.editorStrong ?? t.studio.strongFg,
			})),
		];
		const contrastFailures: string[] = [];
		for (const t of allThemes) {
			const restRatio = contrast(t.strong, mixHex(t.acc, 0.1, t.tabBg));
			const hoverRatio = contrast(t.strong, mixHex(t.acc, 0.16, t.tabBg));
			if (restRatio < TEXT) contrastFailures.push(`${t.id} graph-stale-btn rest: ${restRatio.toFixed(2)}`);
			if (hoverRatio < TEXT) contrastFailures.push(`${t.id} graph-stale-btn hover: ${hoverRatio.toFixed(2)}`);
		}
		expect(contrastFailures).toEqual([]);
	});
});
