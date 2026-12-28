// Deterministic view-layer, Solid 2.0.3 mount, early-output/exit replay, Q1 RO advisory,
// Q2 Option C copy/clear/native-paste, Q4 overrideable Find, Q5 focus-return, 27-theme CSS AA,
// WAI-ARIA listbox nav, and selftest view contract tests for Integrated Terminal & Self-Test
// (docs/features/integrated-terminal-and-selftest.md).
// Strictly saves & restores all globalThis shims, WebSocket, localStorage, and state in afterAll.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { MENU_BAR } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import type { TerminalInfo, TerminalProfile } from "../src/shared/terminal";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import darkClassic from "../src/view/themes/studio-dark.json";
import lightClassic from "../src/view/themes/studio-light.json";
import { allAnswered } from "./late";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// --- Save ALL original global property descriptors for 3-OS alphabetical CI restoration ---
const GLOBAL_KEYS = [
	"window",
	"document",
	"self",
	"location",
	"localStorage",
	"navigator",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
	"WebSocket",
	"matchMedia",
	"Element",
	"HTMLElement",
	"HTMLInputElement",
	"HTMLTextAreaElement",
] as const;
const savedGlobalDescriptors = GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);

function restoreGlobals() {
	for (const [k, desc] of savedGlobalDescriptors) {
		if (desc) Object.defineProperty(globalThis, k, desc);
		else delete (globalThis as any)[k];
	}
}

// --- Lightweight DOM & browser shims (never mutate prior test files' globals) ---
const storage = new Map<string, string>();
const openedUrls: { url: string; target?: string; features?: string }[] = [];
let clipboardReadImpl: () => Promise<string> = async () => "pasted line 1\r\npasted line 2";
let liveCssTokens: Record<string, string> = {
	"--panel-bg": "#1e1b18",
	"--fg": "#ddd6cc",
	"--strong-fg": "#f4efe8",
	"--muted": "#a3998d",
	"--accent": "#d48b4b",
	"--selected": "#35302a",
	"--error": "#e06c6c",
	"--warning": "#e0b050",
	"--info": "#6ca4e0",
	"--ok": "#68b87a",
	"--code-font": '"JetBrains Mono", monospace',
};

type FakeEl = FakeHTMLElement;

let focusedEl: FakeEl | null = null;
const schemeListeners = new Set<() => void>();
let rafSeq = 0;
const pendingRafs = new Map<number, ReturnType<typeof setTimeout>>();
let cancelledRafCount = 0;

function matchesSingleSelector(el: FakeEl, raw: string): boolean {
	let s = raw.trim();
	if (!s) return false;
	for (const attr of [...s.matchAll(/\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)]) {
		const name = attr[1]!;
		const expected = attr[2] ?? attr[3] ?? attr[4];
		const actual = name === "type" ? (el as any).type ?? el.getAttribute("type") : el.getAttribute(name);
		if (expected === undefined) {
			if (actual === null || actual === undefined) return false;
		} else if (String(actual ?? "") !== expected) {
			return false;
		}
	}
	s = s.replace(/\[[^\]]+\]/g, "");
	const classes = [...s.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]!);
	for (const c of classes) {
		if (!el.classList.contains(c)) return false;
	}
	const tag = s.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
	if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
	return true;
}

function matchesSelectorList(el: FakeEl, sel: string): boolean {
	return sel.split(",").some((part) => matchesSingleSelector(el, part));
}

class FakeElement {
	tagName: string;
	id = "";
	className = "";
	textContent = "";
	value = "";
	type = "";
	disabled = false;
	readOnly = false;
	isConnected = true;
	clientWidth = 640;
	clientHeight = 220;
	parentElement: FakeEl | null = null;
	children: FakeEl[] = [];
	attrs = new Map<string, string>();
	listeners = new Map<string, ((e: any) => void)[]>();
	style = { setProperty() {}, getPropertyValue: () => "" };
	dataset: Record<string, string> = {};
	private _classes = new Set<string>();
	classList = {
		add: (...cs: string[]) => cs.forEach((c) => this._classes.add(c)),
		remove: (...cs: string[]) => cs.forEach((c) => this._classes.delete(c)),
		toggle: (c: string) => (this._classes.has(c) ? this._classes.delete(c) : this._classes.add(c)),
		contains: (c: string) => this._classes.has(c) || this.className.split(/\s+/).includes(c),
	};
	constructor(tag = "div") {
		this.tagName = tag.toUpperCase();
	}
	setAttribute(k: string, v: string) {
		this.attrs.set(k, String(v));
		if (k === "class") this.className = String(v);
		if (k === "type") this.type = String(v);
	}
	getAttribute(k: string): string | null {
		return k === "class" ? this.className : (this.attrs.get(k) ?? null);
	}
	removeAttribute(k: string) {
		this.attrs.delete(k);
	}
	appendChild(c: any) {
		if (c && typeof c === "object") {
			c.parentElement = this as unknown as FakeEl;
			this.children.push(c);
		}
		return c;
	}
	insertBefore(c: any, ref?: any) {
		if (c && typeof c === "object") {
			c.parentElement = this as unknown as FakeEl;
			const idx = ref ? this.children.indexOf(ref) : -1;
			if (idx >= 0) this.children.splice(idx, 0, c);
			else this.children.push(c);
		}
		return c;
	}
	removeChild(c: any) {
		const idx = this.children.indexOf(c);
		if (idx >= 0) this.children.splice(idx, 1);
		if (c && typeof c === "object") c.parentElement = null;
		return c;
	}
	replaceChildren(...cs: any[]) {
		for (const old of this.children) if (old && typeof old === "object") old.parentElement = null;
		this.children.length = 0;
		for (const c of cs) this.appendChild(c);
	}
	remove() {
		this.parentElement?.removeChild(this);
	}
	addEventListener(ev: string, fn: (e: any) => void) {
		const list = this.listeners.get(ev) ?? [];
		list.push(fn);
		this.listeners.set(ev, list);
	}
	removeEventListener(ev: string, fn: (e: any) => void) {
		const list = this.listeners.get(ev);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	dispatchEvent(ev: any) {
		const list = this.listeners.get(ev.type) ?? [];
		for (const fn of [...list]) fn(ev);
		return !ev.defaultPrevented;
	}
	contains(other: any): boolean {
		for (let cur = other; cur; cur = cur.parentElement) if (cur === (this as unknown)) return true;
		return false;
	}
	matches(sel: string) {
		return matchesSelectorList(this as unknown as FakeEl, sel);
	}
	querySelectorAll(sel: string): FakeEl[] {
		const out: FakeEl[] = [];
		const walk = (node: FakeEl) => {
			for (const c of node.children) {
				if (!c || typeof c !== "object" || !c.attrs) continue;
				if (matchesSelectorList(c, sel)) out.push(c);
				walk(c);
			}
		};
		walk(this as unknown as FakeEl);
		return out;
	}
	querySelector(sel: string): FakeEl | null {
		return this.querySelectorAll(sel)[0] ?? null;
	}
	closest(sel: string): FakeEl | null {
		let cur: FakeEl | null = this as unknown as FakeEl;
		while (cur) {
			if (matchesSelectorList(cur, sel)) return cur;
			cur = cur.parentElement;
		}
		return null;
	}
	focus() {
		focusedEl = this as unknown as FakeEl;
	}
	select() {}
	scrollIntoView() {}
	cloneNode() {
		return makeEl(this.tagName.toLowerCase());
	}
}
class FakeHTMLElement extends FakeElement {}
class FakeHTMLInputElement extends FakeHTMLElement {
	constructor() {
		super("input");
	}
}
class FakeHTMLTextAreaElement extends FakeHTMLElement {
	constructor() {
		super("textarea");
	}
}

function makeEl(tag = "div"): FakeEl {
	const low = tag.toLowerCase();
	if (low === "input") return new FakeHTMLInputElement();
	if (low === "textarea") return new FakeHTMLTextAreaElement();
	return new FakeHTMLElement(low);
}

(globalThis as any).Element = FakeElement;
(globalThis as any).HTMLElement = FakeHTMLElement;
(globalThis as any).HTMLInputElement = FakeHTMLInputElement;
(globalThis as any).HTMLTextAreaElement = FakeHTMLTextAreaElement;

(globalThis as any).localStorage = {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => void storage.set(k, String(v)),
	removeItem: (k: string) => void storage.delete(k),
	clear: () => storage.clear(),
};
(globalThis as any).navigator = {
	platform: "Linux x86_64",
	userAgent: "SSL-Studio-Test",
	clipboard: {
		readText: () => clipboardReadImpl(),
		writeText: async () => {},
	},
};
(globalThis as any).window = {
	Error,
	Map,
	Set,
	innerWidth: 1280,
	innerHeight: 900,
	addEventListener() {},
	removeEventListener() {},
	open: (url: string, target?: string, features?: string) => {
		openedUrls.push({ url, target, features });
		return null;
	},
	location: { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" },
	matchMedia: () => ({
		matches: false,
		addEventListener: (_ev: string, fn: () => void) => schemeListeners.add(fn),
		removeEventListener: (_ev: string, fn: () => void) => schemeListeners.delete(fn),
	}),
};
(globalThis as any).location = (globalThis as any).window.location;
(globalThis as any).matchMedia = (globalThis as any).window.matchMedia;
const bodyEl = makeEl("body");
/** Those who want to know what in the page gets the keyboard. */
const pageFocusListeners: ((e: any) => void)[] = [];
const docRootEl = makeEl("html");
(globalThis as any).document = {
	title: "",
	documentElement: docRootEl,
	head: makeEl("head"),
	body: bodyEl,
	get activeElement() {
		return focusedEl;
	},
	getElementById: () => null,
	createElement: (tag: string) => makeEl(tag),
	createTextNode: (t: string) => ({ nodeType: 3, data: t, nodeValue: t }),
	createComment: (t: string) => ({ nodeType: 8, data: t }),
	importNode: (n: any) => n,
	querySelector: (sel: string) => bodyEl.querySelector(sel),
	querySelectorAll: (sel: string) => bodyEl.querySelectorAll(sel),
	addEventListener(type: string, fn: (e: any) => void) {
		if (type === "focusin") pageFocusListeners.push(fn);
	},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).getComputedStyle = () => ({
	getPropertyValue: (name: string) => liveCssTokens[name] ?? "",
});
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
	const id = ++rafSeq;
	const timer = setTimeout(() => {
		pendingRafs.delete(id);
		cb(Date.now());
	}, 0);
	pendingRafs.set(id, timer);
	return id;
};
(globalThis as any).cancelAnimationFrame = (id: number) => {
	const timer = pendingRafs.get(id);
	if (timer !== undefined) {
		clearTimeout(timer);
		pendingRafs.delete(id);
		cancelledRafCount++;
	}
};
(globalThis as any).ResizeObserver = class {
	observe() {}
	disconnect() {}
};

// --- Fake WebSocket driving real src/view/backend.ts RPC + push events ---
type RpcHandler = (method: string, args: unknown[]) => unknown | Promise<unknown>;
let rpcHandler: RpcHandler = async () => null;
let pushServerEvent: ((event: string, payload: unknown) => void) = () => {};

class FakeWebSocket {
	static OPEN = 1;
	readyState = 1;
	private listeners = new Map<string, ((e: any) => void)[]>();
	constructor(_url: string) {
		pushServerEvent = (event, payload) => {
			this.emit("message", { data: JSON.stringify({ event, payload }) });
		};
		queueMicrotask(() => this.emit("open", {}));
	}
	addEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (e: any) => void) {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	private emit(type: string, ev: any) {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
	}
	send(raw: string) {
		const msg = JSON.parse(raw) as { id: number; method: string; args: unknown[] };
		void Promise.resolve()
			.then(() => rpcHandler(msg.method, msg.args))
			.then(
				(result) => this.emit("message", { data: JSON.stringify({ id: msg.id, result }) }),
				(err) => this.emit("message", { data: JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }) }),
			);
	}
	close() {
		this.readyState = 3;
		this.emit("close", {});
	}
}
(globalThis as any).WebSocket = FakeWebSocket;

// --- Third-party browser-canvas xterm & Monaco worker shims (never mock project modules!) ---
type FakeXtermRecord = {
	options: Record<string, any>;
	writes: string[];
	pastes: string[];
	cleared: number;
	focused: number;
	disposed: number;
	selection: string;
	clearSelectionCalls: number;
	selectAllCalls: number;
	cols: number;
	rows: number;
	keyHandler?: (ev: any) => boolean;
	dataListeners: ((d: string) => void)[];
	webLinkClick?: (ev: any, uri: string) => void;
	searchCalls: { dir: "next" | "prev"; q: string; opts: any }[];
	clearDecorationsCalls: number;
	searchResult: boolean;
	throwOnRegex: boolean;
	fitCalls: number;
};

const xtermRecords: FakeXtermRecord[] = [];

class FakeFitAddon {
	rec!: FakeXtermRecord;
	fit() {
		this.rec.fitCalls++;
		this.rec.cols = 104;
		this.rec.rows = 28;
	}
}
class FakeSearchAddon {
	rec!: FakeXtermRecord;
	findNext(q: string, opts: any) {
		this.rec.searchCalls.push({ dir: "next", q, opts });
		if (this.rec.throwOnRegex && opts?.regex) {
			new RegExp(q); // throws on invalid regex like "["
		}
		return this.rec.searchResult;
	}
	findPrevious(q: string, opts: any) {
		this.rec.searchCalls.push({ dir: "prev", q, opts });
		if (this.rec.throwOnRegex && opts?.regex) {
			new RegExp(q);
		}
		return this.rec.searchResult;
	}
	clearDecorations() {
		this.rec.clearDecorationsCalls++;
	}
}
class FakeWebLinksAddon {
	handler: (ev: any, uri: string) => void;
	constructor(handler: (ev: any, uri: string) => void) {
		this.handler = handler;
	}
}
class FakeXTerm {
	rec: FakeXtermRecord;
	options: Record<string, any>;
	constructor(opts: Record<string, any>) {
		this.options = { ...opts };
		this.rec = {
			options: this.options,
			writes: [],
			pastes: [],
			cleared: 0,
			focused: 0,
			disposed: 0,
			selection: "",
			clearSelectionCalls: 0,
			selectAllCalls: 0,
			cols: 80,
			rows: 24,
			dataListeners: [],
			searchCalls: [],
			clearDecorationsCalls: 0,
			searchResult: true,
			throwOnRegex: true,
			fitCalls: 0,
		};
		xtermRecords.push(this.rec);
	}
	get cols() {
		return this.rec.cols;
	}
	get rows() {
		return this.rec.rows;
	}
	loadAddon(addon: any) {
		if (addon instanceof FakeFitAddon) addon.rec = this.rec;
		else if (addon instanceof FakeSearchAddon) addon.rec = this.rec;
		else if (addon instanceof FakeWebLinksAddon) this.rec.webLinkClick = addon.handler;
	}
	open(_el: any) {}
	write(data: string) {
		this.rec.writes.push(data);
	}
	paste(data: string) {
		this.rec.pastes.push(data);
		for (const l of this.rec.dataListeners) l(data);
	}
	clear() {
		this.rec.cleared++;
	}
	focus() {
		this.rec.focused++;
	}
	dispose() {
		this.rec.disposed++;
	}
	hasSelection() {
		return this.rec.selection.length > 0;
	}
	getSelection() {
		return this.rec.selection;
	}
	clearSelection() {
		this.rec.clearSelectionCalls++;
		this.rec.selection = "";
	}
	selectAll() {
		this.rec.selectAllCalls++;
		this.rec.selection = "all-text";
	}
	attachCustomKeyEventHandler(fn: (ev: any) => boolean) {
		this.rec.keyHandler = fn;
	}
	onData(fn: (d: string) => void) {
		this.rec.dataListeners.push(fn);
		return { dispose() {} };
	}
}

mock.module("@xterm/xterm", () => ({ Terminal: FakeXTerm }));
mock.module("@xterm/xterm/css/xterm.css", () => ({}));
mock.module("@xterm/addon-fit", () => ({ FitAddon: FakeFitAddon }));
mock.module("@xterm/addon-search", () => ({ SearchAddon: FakeSearchAddon }));
mock.module("@xterm/addon-web-links", () => ({ WebLinksAddon: FakeWebLinksAddon }));
mock.module(`${resolve(REPO_ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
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
const makeUri = (scheme: string, fsPath: string) => {
	const norm = fsPath.replace(/\\/g, "/");
	const path = norm.startsWith("/") ? norm : `/${norm}`;
	const str = scheme === "file" ? `file://${path}` : `${scheme}:${norm}`;
	return { scheme, fsPath, path, toString: () => str };
};
const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Uri: {
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (s: string) => (s.startsWith("file://") ? makeUri("file", s.slice(7)) : makeUri(s.split(":")[0] ?? "file", s)),
	},
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Position: class {
		constructor(public lineNumber: number, public column: number) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 },
	KeyCode: { KeyC: 33, KeyV: 52, KeyF: 36 },
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	languages: noopProxy({
		CompletionItemKind: new Proxy({}, { get: (_t, p) => String(p) }),
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		getLanguages: () => [{ id: "ssl" }, { id: "markdown" }],
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		getModels: () => [],
		getModel: () => null,
		createModel: () => null,
	}),
}));

// Isolate dialogs.tsx against other test files' mock.module("../src/view/dialogs.tsx") stubs
// using the real FIFO DialogQueue so cross-file test order on Linux/macOS/Windows stays deterministic.
const [termDialogOverlay, setTermDialogOverlay] = createSignal<DialogOverlay | null>(null);
const termDialogQueue = DialogQueue.unified(setTermDialogOverlay);
const termCurrentDialogOverlay = () => termDialogOverlay();
const termFinishDialogOverlay = (overlay: DialogOverlay, value: any) => termDialogQueue.finishOverlay(overlay, value);
function installTerminalDialogsMock() {
	mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), () => withBrowse({
		currentDialogOverlay: termCurrentDialogOverlay,
		finishDialogOverlay: termFinishDialogOverlay,
		ask: (title: string, value = "", options?: { secret?: boolean }) => termDialogQueue.ask(title, value, options),
		choose: (title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}) =>
			termDialogQueue.choose(title, buttons, options),
		quickPick: (options: any) => (options?.canPickMany ? termDialogQueue.quickPickMany(options) : termDialogQueue.quickPick(options)),
		quickPickMany: (options: any) => termDialogQueue.quickPickMany(options),
		browseWorkspaceFile: (options: any) => termDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
		Dialogs: () => null,
		FileBrowserModal: () => null,
	}));
}
installTerminalDialogsMock();

// Dynamically import project modules AFTER shims are installed
const { connect, disconnectForTest } = await import("../src/view/backend");
const stateMod = await import("../src/view/state");
const { closeReview } = await import("../src/view/editor/Review");
const menuBarMod = await import("../src/view/MenuBar");
const commandsMod = await import("../src/view/commands");
const keysMod = await import("../src/view/keys");
const termMod = await import("../src/view/panels/Terminal");
const { errors: selftestErrors } = await import("../src/view/errors");
const selftestMod = await import("../src/view/selftest");
const { CLOSE_LANGUAGE, CLOSE_MARK, CLOSE_MARK_LATE, CLOSE_TOLD, CLOSE_UNTITLED, selftestClose } = await import("../src/view/selftestClose");

const WS_PRIMARY: Workspace = {
	id: "/ws/primary",
	root: "/ws/primary",
	name: "primary",
	folders: [{ path: "/ws/primary", name: "primary", primary: true }],
};

const WS_MULTI: Workspace = {
	id: "/ws/primary",
	root: "/ws/primary",
	name: "primary (Workspace)",
	folders: [
		{ path: "/ws/primary", name: "Primary", primary: true },
		{ path: "/ws/secondary", name: "Secondary" },
		{ path: "/ws/ref-ro", name: "RefLib", readOnly: true },
	],
};

function setWorkspace(ws: Workspace | null) {
	stateMod.setState((s) => {
		s.workspace = ws;
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.messages = [];
	});
	flush();
}

describe("Integrated Terminal — View Layer, Solid 2.0.3 Mount & Phase 1 Bug Ratchets", () => {
	let termSeq = 0;
	const backendCalls: { method: string; args: unknown[] }[] = [];

	beforeAll(async () => {
		await connect();
	});

	beforeEach(() => {
		installTerminalDialogsMock();
		closeReview();
		stateMod.documents.clear();
		stateMod.forgetKeptRecord();
		(globalThis as any).navigator.platform = "Linux x86_64";
	});

	afterEach(() => {
		termMod.resetAllTerminalViews();
		termMod.setTerminalTabsRailOverride(null);
		clipboardReadImpl = async () => "pasted line 1\r\npasted line 2";
		xtermRecords.length = 0;
		backendCalls.length = 0;
		openedUrls.length = 0;
		storage.clear();
		focusedEl = null;
		selftestErrors.length = 0;
		cancelledRafCount = 0;
		for (const timer of pendingRafs.values()) clearTimeout(timer);
		pendingRafs.clear();
		schemeListeners.clear();
		closeReview();
		stateMod.documents.clear();
		stateMod.forgetKeptRecord();
		stateMod.setState((s) => {
			s.info = null;
			s.lsp = { state: "stopped" };
			s.bottomView = "problems";
			s.centerView = "editors";
		});
		setWorkspace(null);
		rpcHandler = async () => null;
	});

	afterAll(() => {
		termMod.resetAllTerminalViews();
		closeReview();
		stateMod.documents.clear();
		stateMod.forgetKeptRecord();
		disconnectForTest();
		setWorkspace(null);
		storage.clear();
		restoreGlobals();
	});

	function installDefaultBackend(opts: { profiles?: TerminalProfile[]; onCreate?: (req: any, created: TerminalInfo) => void } = {}) {
		const profs: TerminalProfile[] = opts.profiles ?? [
			{ id: "bash", label: "bash", shell: "/bin/bash", args: ["-i"], isDefault: true },
			{ id: "sh", label: "sh", shell: "/bin/sh" },
		];
		rpcHandler = async (method, args) => {
			backendCalls.push({ method, args });
			if (method === "terminalProfiles") return profs;
			if (method === "terminalCreate") {
				const req = (args[0] ?? {}) as any;
				const id = `vterm-${++termSeq}`;
				const prof = profs.find((p) => p.id === req.profileId) ?? profs[0]!;
				const created: TerminalInfo = {
					id,
					title: req.title?.trim() || prof.label,
					profileId: prof.id,
					shell: prof.shell,
					cwd: req.cwd ?? stateMod.state.workspace?.root ?? "/ws/primary",
					pty: true,
					alive: true,
					exitCode: null,
				};
				opts.onCreate?.(req, created);
				return created;
			}
			if (method === "terminalWrite" || method === "terminalResize" || method === "terminalKill") return undefined;
			if (method === "clipboard") return true;
			return null;
		};
	}

	test("[ERR-03][REQ-03][KNOB-04] B1 & Q1: buffers early terminalData & immediate terminalExit before terminalCreate resolves and emits Read-Only advisory", async () => {
		setWorkspace(WS_MULTI);
		installDefaultBackend({
			onCreate: (_req, created) => {
				// Emit data & exit BEFORE RPC reply resolves on the client!
				pushServerEvent("terminalData", { id: created.id, data: "EARLY_PROMPT$ " });
				if (created.title === "ImmediateCrash") {
					pushServerEvent("terminalExit", { id: created.id, exitCode: 127, signal: null });
				}
			},
		});

		// 1. Spawn inside Read-Only folder -> Q1 startup advisory + early prompt replayed on open
		const roInfo = await termMod.createTerminal(undefined, "RefLib", "/ws/ref-ro");
		flush();
		expect(roInfo).not.toBeNull();
		expect(roInfo!.alive).toBe(true);
		const rtRo = xtermRecords.at(-1)!;

		// Mount into stage so pendingOutput flushes into xterm.write
		const stage = makeEl("div") as unknown as HTMLDivElement;
		expect(termMod.mountTerminalIntoStage(stage, roInfo!.id)).toBe(true);
		const joined = rtRo.writes.join("");
		expect(joined).toContain('Note: "RefLib" is marked Read-Only in SSL Studio; OS shell commands are not restricted.');
		expect(joined).toContain("EARLY_PROMPT$ ");

		// 2. Spawn shell that exits immediately before terminalCreate returns -> alive: false & exitCode: 127 preserved!
		const deadInfo = await termMod.createTerminal(undefined, "ImmediateCrash", "/ws/primary");
		flush();
		expect(deadInfo).not.toBeNull();
		expect(deadInfo!.alive).toBe(false);
		expect(deadInfo!.exitCode).toBe(127);
		expect(termMod.mountTerminalIntoStage(stage, deadInfo!.id)).toBe(true);
		const rtDead = xtermRecords.at(-1)!;
		expect(rtDead.writes.join("")).toContain("Process exited with code 127");
	});

	test("[STATE-01][STATE-02][REQ-04][REQ-09] B5 & B6: createTerminal before mount avoids double-spawn; restart preserves cwd and blocks concurrent double-Enter", async () => {
		setWorkspace(WS_MULTI);
		installDefaultBackend();

		// B6: Simulate `terminal-new`: call createTerminal() BEFORE `<Terminal />` mounts
		const pending = termMod.createTerminal(undefined, "Secondary", "/ws/secondary");
		const dispose = createRoot((d) => {
			termMod.Terminal();
			return d;
		});
		try {
			await pending;
			flush();
			await allAnswered();
			// Exactly ONE terminalCreate call (no mount auto-spawn double-spawn!)
			const creates = backendCalls.filter((c) => c.method === "terminalCreate");
			expect(creates.length).toBe(1);
			expect(termMod.terminalCount()).toBe(1);

			// Simulate exit on that secondary-folder terminal
			const id = (creates[0]!.args[0] as any)?.cwd === "/ws/secondary" ? (await Promise.resolve(termMod.terminalCount())) : 0;
			expect(id).toBe(1);
			const firstTermId = `vterm-${termSeq}`;
			pushServerEvent("terminalExit", { id: firstTermId, exitCode: 0, signal: null });
			flush();

			// Fire TWO rapid Enter presses ("\r", "\r") on the exited terminal -> must trigger ONLY ONE restart preserving `/ws/secondary`!
			const rt = xtermRecords[0]!;
			for (const listener of rt.dataListeners) {
				listener("\r");
				listener("\r");
			}
			await allAnswered();
			const createsAfter = backendCalls.filter((c) => c.method === "terminalCreate");
			expect(createsAfter.length).toBe(2);
			expect((createsAfter[1]!.args[0] as any).cwd).toBe("/ws/secondary");
			expect((createsAfter[1]!.args[0] as any).title).toBe("Secondary");
			expect(termMod.terminalCount()).toBe(1);
		} finally {
			dispose();
		}
	});

	test("[STATE-04] B2: unmounted workspace reset clears terminals; in-flight spawn self-kills on reset; unsaved multi-root Primary switch keeps shells alive", async () => {
		setWorkspace(WS_MULTI);
		installDefaultBackend();

		// Spawn shell while Terminal is unmounted
		const t1 = await termMod.createTerminal();
		expect(t1).not.toBeNull();
		expect(termMod.terminalCount()).toBe(1);

		// Mount Terminal and switch Primary in an UNSAVED multi-root workspace (changes workspaceKey while roots overlap!)
		const dispose = createRoot((d) => {
			termMod.Terminal();
			return d;
		});
		try {
			flush();
			stateMod.setState((s) => {
				s.workspace = {
					id: "/ws/secondary",
					root: "/ws/secondary",
					name: "Secondary (Workspace)",
					folders: [
						{ path: "/ws/secondary", name: "Secondary", primary: true },
						{ path: "/ws/primary", name: "Primary" },
					],
				};
			});
			flush();
			// Live shell MUST survive unsaved Primary switch!
			expect(termMod.terminalCount()).toBe(1);
		} finally {
			dispose();
		}

		// While `<Terminal />` is UNMOUNTED, full workspace switch to unrelated workspace via `resetAllTerminalViews` clears immediately
		// AND test in-flight `createTerminal` across a reset kills itself instead of leaking!
		let releaseCreate!: (v: TerminalInfo) => void;
		rpcHandler = (method, args) => {
			backendCalls.push({ method, args });
			if (method === "terminalCreate") {
				return new Promise<TerminalInfo>((res) => {
					releaseCreate = res;
				});
			}
			return null;
		};
		const inFlight = termMod.createTerminal();
		await Promise.resolve();
		// Trigger full workspace reset while terminalCreate is in flight
		termMod.resetAllTerminalViews();
		flush();
		expect(termMod.terminalCount()).toBe(0);
		releaseCreate({
			id: "late-orphan-term",
			title: "bash",
			profileId: "bash",
			shell: "/bin/bash",
			cwd: "/ws/primary",
			pty: true,
			alive: true,
			exitCode: null,
		});
		expect(await inFlight).toBeNull();
		flush();
		expect(termMod.terminalCount()).toBe(0);
		expect(backendCalls.some((c) => c.method === "terminalKill" && c.args[0] === "late-orphan-term")).toBe(true);
	});

	test("[REQ-07][REQ-08][KNOB-07][CTR-06][ERR-07] Q2 Option C, Q4 & B9: Ctrl+C copies+clears, Ctrl+V/Ctrl+Shift+V native-paste, Find respects key overrides, & WebLinks blocks unsafe schemes", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		const created = await termMod.createTerminal();
		expect(created).not.toBeNull();
		const rt = xtermRecords.at(-1)!;
		expect(rt.keyHandler).toBeDefined();
		expect(rt.webLinkClick).toBeDefined();

		const mkKey = (key: string, mods: Record<string, boolean> = {}) => {
			const ev = {
				type: "keydown",
				key,
				ctrlKey: Boolean(mods.ctrlKey),
				metaKey: Boolean(mods.metaKey),
				altKey: Boolean(mods.altKey),
				shiftKey: Boolean(mods.shiftKey),
				defaultPrevented: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
			};
			return ev;
		};

		// 1. Ctrl+C with selection -> preventDefault, copies, AND clears selection so 2nd Ctrl+C passes SIGINT!
		rt.selection = "selected-output";
		const evCopy = mkKey("c", { ctrlKey: true });
		expect(rt.keyHandler!(evCopy)).toBe(false);
		expect(evCopy.defaultPrevented).toBe(true);
		expect(rt.clearSelectionCalls).toBe(1);
		expect(rt.selection).toBe("");

		const evSigint = mkKey("c", { ctrlKey: true });
		expect(rt.keyHandler!(evSigint)).toBe(true);
		expect(evSigint.defaultPrevented).toBe(false);

		// 2. Q2 Option C: Ctrl+V AND Ctrl+Shift+V return false WITHOUT preventDefault() (native paste)
		const evCtrlV = mkKey("v", { ctrlKey: true });
		expect(rt.keyHandler!(evCtrlV)).toBe(false);
		expect(evCtrlV.defaultPrevented).toBe(false);

		const evCtrlShiftV = mkKey("V", { ctrlKey: true, shiftKey: true });
		expect(rt.keyHandler!(evCtrlShiftV)).toBe(false);
		expect(evCtrlShiftV.defaultPrevented).toBe(false);

		// 3. Q4: Ctrl+F opens Find by default, but yields when user unbinds `ctrl+f: ""`
		const evFindDefault = mkKey("f", { ctrlKey: true });
		expect(rt.keyHandler!(evFindDefault)).toBe(false);
		expect(evFindDefault.defaultPrevented).toBe(true);

		stateMod.setState((s) => {
			s.settings.keys = { "ctrl+f": "" };
		});
		flush();
		const evFindUnbound = mkKey("f", { ctrlKey: true });
		expect(rt.keyHandler!(evFindUnbound)).toBe(true);
		expect(evFindUnbound.defaultPrevented).toBe(false);

		// 4. WebLinksAddon safety: Ctrl+click HTTPS opens with noopener,noreferrer; plain click & javascript:/file: blocked
		rt.webLinkClick!({ ctrlKey: false, metaKey: false }, "https://example.com");
		expect(openedUrls.length).toBe(0);
		rt.webLinkClick!({ ctrlKey: true, metaKey: false }, "javascript:alert(1)");
		rt.webLinkClick!({ ctrlKey: true, metaKey: false }, "file:///etc/passwd");
		expect(openedUrls.length).toBe(0);
		rt.webLinkClick!({ ctrlKey: true, metaKey: false }, "https://example.com/docs");
		expect(openedUrls).toEqual([{ url: "https://example.com/docs", target: "_blank", features: "noopener,noreferrer" }]);
	});

	test("[REQ-10][STATE-06] B7: themeVersion(), themeMaterial, codeFont, fontSize, and uiScale live-sync into active xterm instances", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		const dispose = createRoot((d) => {
			termMod.Terminal();
			return d;
		});
		try {
			flush();
			await allAnswered();
			flush();
			expect(xtermRecords.length).toBe(1);
			const rt = xtermRecords[0]!;
			expect(rt.options.fontFamily).toBe('"JetBrains Mono", monospace');

			// Update codeFont + themeMaterial + fontSize + uiScale independently and verify live xterm resync (B7)
			liveCssTokens["--code-font"] = '"IBM Plex Mono", monospace';
			liveCssTokens["--panel-bg"] = "#f4f2ee";
			liveCssTokens["--fg"] = "#1f1d1a";
			stateMod.setState((s) => {
				s.settings.codeFont = "IBM Plex Mono";
				s.settings.fontSize = 16;
				s.settings.uiScale = 1.25;
				s.settings.themeMaterial = "moss";
			});
			flush();
			await allAnswered();

			expect(rt.options.fontFamily).toBe('"IBM Plex Mono", monospace');
			// fontSize = clamp(round((16 - 1) * 1.25), 10, 28) = 19
			expect(rt.options.fontSize).toBe(19);
			expect(rt.options.theme.background).toBe("#f4f2ee");
			expect(readSrc("src/view/panels/Terminal.tsx")).toContain("themeVersion(),");
			expect(readSrc("src/view/panels/Terminal.tsx")).toContain("state.settings.themeMaterial,");
			expect(readSrc("src/view/panels/Terminal.tsx")).toContain("state.settings.codeFont,");
		} finally {
			dispose();
			liveCssTokens["--code-font"] = '"JetBrains Mono", monospace';
			liveCssTokens["--panel-bg"] = "#1e1b18";
			liveCssTokens["--fg"] = "#ddd6cc";
		}
	});

	// Generated via pairwise.py (12 rows covering 66/66 pairs across override x count x caseSens x regex x dir)
	const UI_PAIRWISE = [
		{ override: null as boolean | null, count: 2, caseSens: true, regex: true, dir: "prev" as const },
		{ override: false, count: 0, caseSens: false, regex: false, dir: "next" as const },
		{ override: true, count: 3, caseSens: true, regex: false, dir: "next" as const },
		{ override: false, count: 1, caseSens: false, regex: true, dir: "prev" as const },
		{ override: null, count: 0, caseSens: false, regex: true, dir: "next" as const },
		{ override: true, count: 1, caseSens: true, regex: false, dir: "prev" as const },
		{ override: true, count: 2, caseSens: false, regex: false, dir: "next" as const },
		{ override: false, count: 3, caseSens: true, regex: true, dir: "prev" as const },
		{ override: null, count: 3, caseSens: false, regex: false, dir: "prev" as const },
		{ override: true, count: 0, caseSens: true, regex: true, dir: "prev" as const },
		{ override: null, count: 1, caseSens: true, regex: true, dir: "next" as const },
		{ override: false, count: 2, caseSens: false, regex: false, dir: "next" as const },
	];

	test("[KNOB-05][KNOB-06][REQ-08][ERR-07] D1 & D3 & P3a: real 12-row pairwise tabs-rail & Find matrix, Solid 2.0.3 non-stale search/toggles, invalid regex catch, and cross-tab clearDecorations", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		// 1. Exercise ALL 12 pairwise rows against real Terminal.tsx `showTerminalTabsRail()` and `FakeSearchAddon`
		for (const row of UI_PAIRWISE) {
			termMod.resetAllTerminalViews();
			termMod.setTerminalTabsRailOverride(row.override);
			xtermRecords.length = 0;
			const created: TerminalInfo[] = [];
			for (let i = 0; i < row.count; i++) {
				const t = await termMod.createTerminal("bash", `sh-${i}`);
				if (t) created.push(t);
			}
			flush();

			const expectedRail = row.count === 0 ? false : row.override !== null ? row.override : row.count >= 2;
			expect(termMod.showTerminalTabsRail()).toBe(expectedRail);

			if (row.count > 0) {
				const activeRec = xtermRecords.at(-1)!;
				activeRec.searchResult = true;
				termMod.openTerminalFind();
				// Exercise real `runTerminalFind` direction + caseSensitive + regex options on FakeSearchAddon
				if (row.caseSens !== termMod.terminalFindState().caseSensitive) {
					termMod.toggleTerminalFindCaseSensitive();
				}
				if (row.regex !== termMod.terminalFindState().regex) {
					termMod.toggleTerminalFindRegex();
				}
				flush();
				activeRec.searchCalls.length = 0;
				const ok = termMod.runTerminalFind(row.dir, { query: "needle" });
				expect(ok).toBe(true);
				expect(activeRec.searchCalls).toEqual([
					{ dir: row.dir, q: "needle", opts: { caseSensitive: row.caseSens, regex: row.regex, incremental: false } },
				]);
			}
		}

		// 2. D1 ratchet: Solid 2.0.3 batched updates MUST immediately search with fresh query / toggle values WITHOUT flush()!
		termMod.resetAllTerminalViews();
		termMod.setTerminalTabsRailOverride(null);
		xtermRecords.length = 0;
		const t1 = (await termMod.createTerminal("bash", "first"))!;
		const t2 = (await termMod.createTerminal("bash", "second"))!;
		flush();
		expect(termMod.showTerminalTabsRail()).toBe(true);
		termMod.toggleTerminalTabsRail();
		flush();
		expect(termMod.showTerminalTabsRail()).toBe(false);
		termMod.toggleTerminalTabsRail();
		flush();
		expect(termMod.showTerminalTabsRail()).toBe(true);

		const rec1 = xtermRecords[0]!;
		const rec2 = xtermRecords[1]!;
		rec2.searchResult = false;
		termMod.openTerminalFind();

		// Single-shot query insert (no flush before checking searchCalls!): MUST NOT read stale ""
		const firstFound = termMod.updateTerminalFindQuery("NO_SUCH_STRING_999");
		expect(firstFound).toBe(false);
		expect(rec2.searchCalls.at(-1)).toEqual({
			dir: "next",
			q: "NO_SUCH_STRING_999",
			opts: { caseSensitive: false, regex: false, incremental: false },
		});
		flush();
		expect(termMod.terminalFindState().notFound).toBe(true);

		// Toggle Match Case (no prior flush!): MUST immediately search with caseSensitive: true
		rec2.searchResult = true;
		const caseFound = termMod.toggleTerminalFindCaseSensitive();
		expect(caseFound).toBe(true);
		expect(rec2.searchCalls.at(-1)).toEqual({
			dir: "next",
			q: "NO_SUCH_STRING_999",
			opts: { caseSensitive: true, regex: false, incremental: false },
		});
		flush();
		expect(termMod.terminalFindState().notFound).toBe(false);

		// Toggle Regex (no prior flush!): MUST immediately search with regex: true
		termMod.toggleTerminalFindRegex();
		expect(rec2.searchCalls.at(-1)).toEqual({
			dir: "next",
			q: "NO_SUCH_STRING_999",
			opts: { caseSensitive: true, regex: true, incremental: false },
		});
		flush();

		// Invalid regex `[unclosed` MUST be caught safely and immediately mark notFound = true
		const badFound = termMod.updateTerminalFindQuery("[unclosed");
		expect(badFound).toBe(false);
		flush();
		expect(termMod.terminalFindState().notFound).toBe(true);

		// Clearing query clears decorations and resets notFound
		const clearsBeforeEmpty = rec2.clearDecorationsCalls;
		termMod.updateTerminalFindQuery("");
		flush();
		expect(rec2.clearDecorationsCalls).toBeGreaterThan(clearsBeforeEmpty);
		expect(termMod.terminalFindState().notFound).toBe(false);

		// P3a: switching tabs before closing Find clears decorations across ALL terminal runtimes
		const c1Before = rec1.clearDecorationsCalls;
		const c2Before = rec2.clearDecorationsCalls;
		termMod.selectTerminalFromListbox(t1.id);
		flush();
		termMod.closeTerminalFind();
		flush();
		expect(rec1.clearDecorationsCalls).toBeGreaterThan(c1Before);
		expect(rec2.clearDecorationsCalls).toBeGreaterThan(c2Before);
		expect(termMod.terminalFindState().open).toBe(false);
		expect(t2.id).not.toBe(t1.id);

		// P3a: Escape handler sits on `.term-find-bar` (via handleTerminalFindBarKeyDown) so Escape closes Find from any find-bar button too
		const termSrc = readSrc("src/view/panels/Terminal.tsx");
		expect(termSrc).toMatch(/class="term-find-bar"[\s\S]{0,220}handleTerminalFindBarKeyDown/);
		expect(termSrc).toMatch(/handleTerminalFindBarKeyDown[\s\S]{0,600}e\.key === "Escape"[\s\S]{0,120}closeTerminalFind\(\)/);
	});

	test("[REQ-18][STATE-02] D2: WAI-ARIA listbox ArrowUp/ArrowDown/Home/End keeps focus in .term-tabs while Enter commits focus into xterm", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		const { nextTerminalListboxIndex } = await import("../src/shared/terminal");

		const stage = makeEl("div");
		stage.className = "term-stage";
		const tabsAside = makeEl("aside");
		tabsAside.className = "term-tabs";
		const opts = [0, 1, 2].map(() => {
			const row = makeEl("div");
			row.className = "term-tab-row";
			row.setAttribute("role", "option");
			tabsAside.appendChild(row);
			return row;
		});

		let dispose = () => {};
		try {
			const t1 = (await termMod.createTerminal("bash", "tab-0"))!;
			const t2 = (await termMod.createTerminal("bash", "tab-1"))!;
			const t3 = (await termMod.createTerminal("bash", "tab-2"))!;
			const list = [t1, t2, t3];
			flush();

			createRoot((d) => {
				dispose = d;
				termMod.Terminal({ initialStageEl: stage as any });
			});
			flush();
			await Promise.resolve();
			await Promise.resolve();

			// Focus last option inside `.term-tabs`
			opts[2]!.focus();
			expect(document.activeElement).toBe(opts[2] as any);
			const focusSnapshot = xtermRecords.map((r) => r.focused);

			// Sequential keyboard listbox steps: ArrowUp -> ArrowUp -> Home -> End -> ArrowDown
			let cur = 2;
			for (const [key, expectedIdx] of [
				["ArrowUp", 1],
				["ArrowUp", 0],
				["Home", 0],
				["End", 2],
				["ArrowDown", 0],
			] as const) {
				const nextIdx = nextTerminalListboxIndex(cur, key, list.length);
				expect(nextIdx).toBe(expectedIdx);
				cur = nextIdx!;
				termMod.selectTerminalFromListbox(list[cur]!.id, opts[cur]!);
				flush();
				await Promise.resolve();
				await Promise.resolve();
				// Focus MUST stay on the listbox option — xterm MUST NOT hijack focus!
				expect(document.activeElement).toBe(opts[cur] as any);
				expect(xtermRecords.map((r) => r.focused)).toEqual(focusSnapshot);
			}

			// Pressing Enter/Space directly on `[role="option"]` commits and DOES focus the active xterm runtime
			const focusedBeforeCommit = xtermRecords[0]!.focused;
			let preventedDirect = false;
			const handledDirect = termMod.handleTerminalTabRowKeyDown(t1, {
				key: "Enter",
				target: opts[0] as any,
				currentTarget: opts[0] as any,
				preventDefault: () => {
					preventedDirect = true;
				},
			});
			expect(handledDirect).toBe(true);
			expect(preventedDirect).toBe(true);
			flush();
			await Promise.resolve();
			await Promise.resolve();
			expect(xtermRecords[0]!.focused).toBe(focusedBeforeCommit + 1);

			// N1 ratchet: keydown bubbling from a child `<button class="term-tab-act">` (Kill / Restart)
			// MUST NOT be intercepted or `preventDefault()`-ed by `.term-tab-row`!
			const killBtn = makeEl("button");
			killBtn.className = "term-tab-act";
			opts[2]!.appendChild(killBtn);
			killBtn.focus();
			const focusBeforeChildKeys = xtermRecords.map((r) => r.focused);
			for (const childKey of ["Enter", " ", "ArrowUp", "ArrowDown", "Home", "End", "Delete"] as const) {
				let preventedChild = false;
				const handledChild = termMod.handleTerminalTabRowKeyDown(t3, {
					key: childKey,
					target: killBtn as any,
					currentTarget: opts[2] as any,
					preventDefault: () => {
						preventedChild = true;
					},
				});
				expect(handledChild).toBe(false);
				expect(preventedChild).toBe(false);
			}
			flush();
			await Promise.resolve();
			await Promise.resolve();
			// Focus remained on child button, no xterm focus hijack, and no unintended kill
			expect(document.activeElement).toBe(killBtn as any);
			expect(xtermRecords.map((r) => r.focused)).toEqual(focusBeforeChildKeys);
			expect(termMod.terminalCount()).toBe(3);

			// Delete directly on `[role="option"]` DOES kill the terminal
			let preventedDel = false;
			const handledDel = termMod.handleTerminalTabRowKeyDown(t3, {
				key: "Delete",
				target: opts[2] as any,
				currentTarget: opts[2] as any,
				preventDefault: () => {
					preventedDel = true;
				},
			});
			expect(handledDel).toBe(true);
			expect(preventedDel).toBe(true);
			flush();
			expect(termMod.terminalCount()).toBe(2);
		} finally {
			dispose();
		}
	});

	test("[REQ-07][CTR-06][ERR-07][STATE-03] D3 & P3b: pasteActiveTerminal pastes via xterm, toasts on clipboard denial, blocks exited shells, and rollback resets views", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		const t1 = (await termMod.createTerminal("bash", "paste-shell"))!;
		flush();
		const rec = xtermRecords[0]!;

		// 1. Happy path: menu Paste reads clipboard -> calls rt.term.paste(text) -> writes to PTY
		clipboardReadImpl = async () => "echo pasted-ok\r\n";
		await termMod.pasteActiveTerminal();
		expect(rec.pastes).toEqual(["echo pasted-ok\r\n"]);
		expect(backendCalls.some((c) => c.method === "terminalWrite" && c.args[0] === t1.id && c.args[1] === "echo pasted-ok\r\n")).toBe(true);

		// 2. ERR-07: clipboard permission denial shows actionable error toast without crashing
		stateMod.setState((s) => {
			s.messages = [];
		});
		flush();
		clipboardReadImpl = async () => {
			throw new Error("NotAllowedError");
		};
		await termMod.pasteActiveTerminal();
		flush();
		expect(stateMod.state.messages.some((m) => m.kind === "error" && m.text.includes("Could not read from clipboard"))).toBe(true);
		expect(rec.pastes.length).toBe(1);

		// 3. STATE-03: once shell exits, pasteActiveTerminal is a strict no-op even if clipboard succeeds
		clipboardReadImpl = async () => "should-not-paste";
		pushServerEvent("terminalExit", { id: t1.id, exitCode: 0, signal: null });
		flush();
		await termMod.pasteActiveTerminal();
		expect(rec.pastes.length).toBe(1);

		// 4. P3b: state.ts failed-keep workspace rollback path resets terminal views alongside resetChatSession
		const stateSrc = readSrc("src/view/state.ts");
		expect(stateSrc).toMatch(/if \(back\)\s*\{[\s\S]{0,180}resetChatSession\(false\);\s*runWorkspaceFullResets\(\);/);
	});

	test("[REQ-05][REQ-07][REQ-08][CTR-06] C2-D3 & I-2 Option A: textBox/contextMenu exclude .xterm-helper-textarea and MenuBar Edit/Selection routes Copy, Paste, Find, Select all to focused Terminal", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		// 1. `.xterm-helper-textarea` MUST NOT be misclassified as a plain HTML text box
		const panel = makeEl("div");
		panel.className = "term-panel";
		const xtermWrap = makeEl("div");
		xtermWrap.className = "term-xterm";
		const helperTextarea = makeEl("textarea");
		helperTextarea.className = "xterm-helper-textarea";
		xtermWrap.appendChild(helperTextarea);
		panel.appendChild(xtermWrap);

		const findBar = makeEl("div");
		findBar.className = "term-find-bar";
		const findInput = makeEl("input");
		findInput.type = "search";
		findInput.className = "term-find-input";
		findBar.appendChild(findInput);
		panel.appendChild(findBar);

		expect(menuBarMod.textBox(helperTextarea as unknown as Element)).toBeNull();
		expect(menuBarMod.textBox(findInput as unknown as Element)).toBe(findInput as unknown as HTMLElement);
		expect(menuBarMod.isTerminalFocus(helperTextarea as unknown as Element)).toBe(true);
		// Find input inside `.term-panel` IS a real text box, so `isTerminalFocus` returns false
		expect(menuBarMod.isTerminalFocus(findInput as unknown as Element)).toBe(false);

		const ctxSrc = readSrc("src/view/contextMenu.ts");
		expect(ctxSrc).toContain(".cm-content, .inputarea, .ime-text-area, .native-edit-context, .xterm-helper-textarea");

		// 2. With a live active terminal (and ZERO open files in the editor), MenuBar Edit & Selection route to Terminal
		const t1 = (await termMod.createTerminal("bash", "menu-shell"))!;
		flush();
		const rec = xtermRecords[0]!;
		const editMenu = MENU_BAR.find((m) => m.name === "Edit")!;
		const selMenu = MENU_BAR.find((m) => m.name === "Selection")!;

		const leafMap = (entries: ReturnType<typeof menuBarMod.itemsOf>) =>
			new Map(
				entries
					.filter((e): e is Extract<typeof e, { kind: "item" }> => e !== "separator" && e.kind === "item")
					.map((e) => [e.label, e]),
			);

		const editNoSel = leafMap(menuBarMod.itemsOf(editMenu.entries, null, { inTerminal: true }));
		expect(editNoSel.get("Undo")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Redo")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Cut")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Replace")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Toggle line comment")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Toggle block comment")?.why).toBe("Not available in the terminal");
		expect(editNoSel.get("Copy")?.why).toBe("Select text in the terminal first");
		expect(editNoSel.get("Paste")?.why).toBe("");
		expect(editNoSel.get("Find")?.why).toBe("");

		// Paste via MenuBar calls rt.term.paste() -> PTY write
		clipboardReadImpl = async () => "menubar-paste\r\n";
		editNoSel.get("Paste")!.run();
		await allAnswered();
		expect(rec.pastes).toEqual(["menubar-paste\r\n"]);

		// Find via MenuBar opens Terminal Find
		editNoSel.get("Find")!.run();
		flush();
		expect(termMod.terminalFindState().open).toBe(true);
		termMod.closeTerminalFind();
		flush();

		// Selection -> Select all selects all terminal text; other Selection actions disabled
		const selItems = leafMap(menuBarMod.itemsOf(selMenu.entries, null, { inTerminal: true }));
		expect(selItems.get("Select all")?.why).toBe("");
		expect(selItems.get("Join lines")?.why).toBe("Not available in the terminal");
		selItems.get("Select all")!.run();
		expect(rec.selectAllCalls).toBe(1);
		expect(rec.selection).toBe("all-text");

		// With selection active, Edit -> Copy is enabled
		const editWithSel = leafMap(menuBarMod.itemsOf(editMenu.entries, null, { inTerminal: true }));
		expect(editWithSel.get("Copy")?.why).toBe("");

		// Once terminal exits, Edit -> Paste is disabled with "Terminal has exited"
		pushServerEvent("terminalExit", { id: t1.id, exitCode: 0, signal: null });
		flush();
		const editExited = leafMap(menuBarMod.itemsOf(editMenu.entries, null, { inTerminal: true }));
		expect(editExited.get("Paste")?.why).toBe("Terminal has exited");
	});

	describe("who has the keyboard when the panel comes back (ADR 0064)", () => {
		/** Mounts the panel as the shell does when the bottom panel is shown, and waits for a shell that is being started. */
		async function showPanel() {
			const stage = makeEl("div");
			stage.className = "term-stage";
			let dispose = () => {};
			createRoot((d) => {
				dispose = d;
				termMod.Terminal({ initialStageEl: stage as any });
			});
			await settle();
			return { stage, dispose };
		}
		async function settle() {
			flush();
			await allAnswered();
			flush();
			await Promise.resolve();
		}
		const host = (stage: FakeEl) => stage.children[0]!;
		/** The keyboard goes into the shell: the browser says so to everything above the box that has it. */
		const typeIn = (stage: FakeEl) => {
			const box = makeEl("textarea");
			host(stage).appendChild(box);
			box.focus();
			host(stage).dispatchEvent({ type: "focusin", target: box });
			return box;
		};
		const editor = () => {
			const el = makeEl("textarea");
			el.focus();
			return el;
		};

		test("a script opened after a document keeps the keyboard, with the terminal shown again below it", async () => {
			setWorkspace(WS_PRIMARY);
			installDefaultBackend();
			await termMod.createTerminal("bash", "tests");
			const first = await showPanel();
			expect(xtermRecords[0]!.focused).toBeGreaterThan(0);
			first.dispose(); // A document is in front: the bottom panel is away.
			const script = editor();
			const before = xtermRecords[0]!.focused;
			const again = await showPanel();
			try {
				expect(xtermRecords[0]!.focused).toBe(before);
				expect(document.activeElement).toBe(script as any);
			} finally {
				again.dispose();
			}
		});

		test("a reload with the terminal in the layout starts a shell and leaves the keyboard alone", async () => {
			setWorkspace(WS_PRIMARY);
			installDefaultBackend();
			const { dispose } = await showPanel();
			try {
				expect(xtermRecords.length).toBe(1);
				expect(xtermRecords[0]!.focused).toBe(0);
			} finally {
				dispose();
			}
		});

		test("a terminal that was asked for gets the keyboard, also when its shell is still to be started", async () => {
			setWorkspace(WS_PRIMARY);
			installDefaultBackend();
			editor();
			commandsMod.runCommand("terminal");
			await settle();
			const { dispose } = await showPanel();
			try {
				expect(xtermRecords.length).toBe(1);
				expect(xtermRecords[0]!.focused).toBeGreaterThan(0);
			} finally {
				dispose();
			}
		});

		test("who was typing in the terminal goes on typing there when it is drawn again", async () => {
			setWorkspace(WS_PRIMARY);
			installDefaultBackend();
			await termMod.createTerminal("bash", "tests");
			const first = await showPanel();
			typeIn(first.stage);
			// Taken out of the page with the keyboard in it: nothing else has it.
			host(first.stage).isConnected = false;
			host(first.stage).dispatchEvent({ type: "focusout" });
			first.dispose();
			focusedEl = null;
			await settle();
			const before = xtermRecords[0]!.focused;
			const again = await showPanel();
			expect(xtermRecords[0]!.focused).toBe(before + 1);
			// And not once the keyboard was taken elsewhere while the terminal was still in the page.
			host(again.stage).isConnected = true;
			typeIn(again.stage);
			focusedEl = null;
			host(again.stage).dispatchEvent({ type: "focusout" });
			await settle();
			again.dispose();
			const third = await showPanel();
			expect(xtermRecords[0]!.focused).toBe(before + 1);
			third.dispose();
		});

		test("a script opened after a document was typed in does not lose the keyboard to the terminal that had it before", async () => {
			setWorkspace(WS_PRIMARY);
			installDefaultBackend();
			await termMod.createTerminal("bash", "tests");
			const first = await showPanel();
			typeIn(first.stage);
			// A document is opened: the panel goes with the keyboard in it, and the document has the keyboard.
			host(first.stage).isConnected = false;
			host(first.stage).dispatchEvent({ type: "focusout" });
			first.dispose();
			const text = editor();
			for (const tell of pageFocusListeners) tell({ type: "focusin", target: text });
			// Then a script: for a moment nothing has the keyboard, and the panel is back before the script's editor is.
			focusedEl = null;
			await settle();
			const before = xtermRecords[0]!.focused;
			const again = await showPanel();
			expect(xtermRecords[0]!.focused).toBe(before);
			again.dispose();
		});
	});

	test("[REQ-05][REQ-08][STATE-01] C2-D4: runCommand('terminal-find') from closed panel + auto-spawn retains Find focus without xterm stealing focus", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		stateMod.setState((s) => {
			s.settings.layout.bottom = false;
			s.bottomView = "problems";
		});
		flush();

		const stage = makeEl("div");
		stage.className = "term-stage";
		const findBar = makeEl("div");
		findBar.className = "term-find-bar";
		const findInput = makeEl("input");
		findInput.className = "term-find-input";
		findBar.appendChild(findInput);

		// Invoke Terminal: Find while bottom panel is closed and 0 terminals exist
		commandsMod.runCommand("terminal-find");
		flush();
		expect(stateMod.state.settings.layout.bottom).toBe(true);
		expect(stateMod.state.bottomView).toBe("terminal");

		let dispose = () => {};
		try {
			// Mount <Terminal /> immediately after terminal-find (triggers auto-spawn + mountTerminalIntoStage)
			createRoot((d) => {
				dispose = d;
				termMod.Terminal({ initialStageEl: stage as any, initialFindInputEl: findInput as any });
			});
			flush();
			await allAnswered();
			flush();
			await Promise.resolve();
			await Promise.resolve();

			expect(termMod.terminalFindState().open).toBe(true);
			expect(xtermRecords.length).toBe(1);
			// xterm MUST NOT have stolen focus while Find is open!
			expect(xtermRecords[0]!.focused).toBe(0);
			expect(document.activeElement).toBe(findInput as any);

			// Closing Find returns focus cleanly into xterm
			termMod.closeTerminalFind();
			flush();
			expect(termMod.terminalFindState().open).toBe(false);
			expect(xtermRecords[0]!.focused).toBe(1);
		} finally {
			dispose();
		}
	});

	test("[REQ-09][STATE-03][STATE-04][ERR-02] C2-D5: restartTerminal falls back to Primary after live secondary removal, aborts on mid-kill reset, and createTerminal suppresses stale catch toast", async () => {
		setWorkspace(WS_MULTI);
		installDefaultBackend();

		// 1. Spawn in secondary folder, then remove secondary folder live from workspace
		const tSec = (await termMod.createTerminal("bash", "Secondary", "/ws/secondary"))!;
		expect(tSec.cwd).toBe("/ws/secondary");
		stateMod.setState((s) => {
			s.workspace = {
				id: "/ws/primary",
				root: "/ws/primary",
				name: "primary",
				folders: [{ path: "/ws/primary", name: "Primary", primary: true }],
			};
		});
		flush();

		backendCalls.length = 0;
		await termMod.restartTerminal(tSec.id);
		flush();
		const restartCreate = backendCalls.find((c) => c.method === "terminalCreate");
		expect(restartCreate).toBeDefined();
		// Removed folder cwd MUST NOT be forwarded (falls back to Primary cwd: undefined)
		expect((restartCreate!.args[0] as any)?.cwd).toBeUndefined();
		expect(termMod.terminalCount()).toBe(1);

		// 2. Full workspace reset while restartTerminal's killTerminal is in flight MUST abort with 0 terminalCreate calls
		const liveTerm = (await termMod.createTerminal("bash", "MidKill"))!;
		flush();
		let resolveKill!: () => void;
		backendCalls.length = 0;
		rpcHandler = (method, args) => {
			backendCalls.push({ method, args });
			if (method === "terminalKill") {
				return new Promise<void>((res) => {
					resolveKill = res;
				});
			}
			return null;
		};
		const restartPending = termMod.restartTerminal(liveTerm.id);
		await Promise.resolve();
		termMod.resetAllTerminalViews();
		resolveKill();
		await restartPending;
		expect(backendCalls.some((c) => c.method === "terminalCreate")).toBe(false);

		// 3. Rejected createTerminal after workspace reset MUST NOT emit stale error toast
		let rejectCreate!: (e: Error) => void;
		stateMod.setState((s) => {
			s.messages = [];
		});
		flush();
		rpcHandler = (method, args) => {
			backendCalls.push({ method, args });
			if (method === "terminalCreate") {
				return new Promise((_res, rej) => {
					rejectCreate = rej;
				});
			}
			return null;
		};
		const failedCreate = termMod.createTerminal();
		await Promise.resolve();
		termMod.resetAllTerminalViews();
		rejectCreate(new Error("no workspace open"));
		expect(await failedCreate).toBeNull();
		flush();
		expect(stateMod.state.messages.length).toBe(0);
	});

	test("[REQ-10][STATE-04][STATE-06] I-1 Option A & C2-D6: full switch [A,B]->[A,C] while mounted keeps empty state, schemeRaf cancels on unmount, and commands.ts evaluates mac platform dynamically", async () => {
		const wsAB: Workspace = {
			id: "/ws/ab.ssl-workspace",
			root: "/ws/a",
			name: "AB",
			folders: [
				{ path: "/ws/a", name: "FolderA", primary: true },
				{ path: "/ws/b", name: "FolderB" },
			],
		};
		const wsAC: Workspace = {
			id: "/ws/ac.ssl-workspace",
			root: "/ws/a",
			name: "AC",
			folders: [
				{ path: "/ws/a", name: "FolderA", primary: true },
				{ path: "/ws/c", name: "FolderC" },
			],
		};
		setWorkspace(wsAB);
		installDefaultBackend();

		let dispose = () => {};
		try {
			createRoot((d) => {
				dispose = d;
				termMod.Terminal();
			});
			flush();
			await allAnswered();
			flush();
			expect(termMod.terminalCount()).toBe(1);
			const createsBeforeSwitch = backendCalls.filter((c) => c.method === "terminalCreate").length;

			// I-1 Option A: full workspace reset `[A, B] -> [A, C]` while <Terminal /> stays mounted clears terminals
			// and remains on empty state with ZERO unsolicited auto-spawn
			termMod.resetAllTerminalViews();
			stateMod.setState((s) => {
				s.workspace = wsAC;
			});
			flush();
			await allAnswered();
			flush();
			expect(termMod.terminalCount()).toBe(0);
			expect(backendCalls.filter((c) => c.method === "terminalCreate").length).toBe(createsBeforeSwitch);

			// C2-D6: scheme change rAF scheduled right before unmount MUST be cancelled on dispose
			expect(schemeListeners.size).toBeGreaterThanOrEqual(1);
			const cancelledBefore = cancelledRafCount;
			for (const fn of schemeListeners) fn();
			dispose();
			dispose = () => {};
			expect(cancelledRafCount).toBeGreaterThan(cancelledBefore);
		} finally {
			dispose();
		}

		// C2-D6: commands.ts evaluates navigator.platform dynamically instead of freezing top-level onMac
		try {
			(globalThis as any).navigator.platform = "Linux x86_64";
			expect(commandsMod.keymap()["alt+arrowleft"]).toBe("go-back");
			expect(commandsMod.keymap()["cmd+-"]).toBeUndefined();

			(globalThis as any).navigator.platform = "MacIntel";
			expect(commandsMod.keymap()["alt+arrowleft"]).toBeUndefined();
			expect(commandsMod.keymap()["cmd+-"]).toBe("zoom-out");
			expect(commandsMod.keymap()["ctrl+-"]).toBe("go-back");
			const resolvedMac = commandsMod.resolveCommandKey(
				{ key: "-", code: "Minus", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false },
				commandsMod.keymap(),
			);
			expect(resolvedMac.id).toBe("zoom-out");
		} finally {
			(globalThis as any).navigator.platform = "Linux x86_64";
		}
	});

	test("[REQ-03][REQ-04][REQ-05][REQ-13][REQ-15][ERR-09] Test-Honesty: mounted TerminalHeaderActions (Primary idx 1 + nested RO), live commands, and behavioral selftest()/selftestClose() error paths", async () => {
		// 1. Mounted TerminalHeaderActions + Primary at index 1 + nested RO subfolder inside writable Primary
		const wsNestedRo: Workspace = {
			id: "/ws/nested.ssl-workspace",
			root: "/ws/primary",
			name: "NestedRO",
			folders: [
				{ path: "/ws/secondary", name: "Secondary" },
				{ path: "/ws/primary", name: "Primary", primary: true },
				{ path: "/ws/primary/vendor-ro", name: "VendorRO", readOnly: true },
				{ path: "/ws/ref-ro", name: "RefLib", readOnly: true },
			],
		};
		setWorkspace(wsNestedRo);
		installDefaultBackend();

		const t1 = (await termMod.createTerminal("bash", "Alpha", "/ws/primary"))!;
		expect(t1.cwd).toBe("/ws/primary");
		const t2 = (await termMod.createTerminal("sh", "Vendor", "/ws/primary/vendor-ro"))!;
		pushServerEvent("terminalExit", { id: t2.id, exitCode: 2, signal: null });
		flush();

		let disposeHeader = () => {};
		try {
			createRoot((d) => {
				disposeHeader = d;
				termMod.TerminalHeaderActions();
			});
			flush();
			await allAnswered();
			flush();

			const profileItems = termMod.buildTerminalProfileMenuItems();
			expect(Array.isArray(profileItems)).toBe(true);
			const labels = profileItems.filter((i) => i !== "separator").map((i) => i.label);
			expect(labels).toContain("Alpha");
			expect(labels).toContain("Vendor (exited)");
			expect(labels).toContain("New bash (Default)");
			expect(labels).toContain("New sh");
			expect(labels).toContain("New Terminal in Secondary");
			expect(labels).toContain("New Terminal in Primary");
			expect(labels).toContain("New Terminal in VendorRO (Read-Only)");
			expect(labels).toContain("New Terminal in RefLib (Read-Only)");

			// Active terminal is t2 (exited) -> More menu disables Paste with "Terminal has exited"
			const moreItems = termMod.buildTerminalMoreMenuItems();
			expect(Array.isArray(moreItems)).toBe(true);
			const pasteItem = moreItems.find((i) => i !== "separator" && i.label === "Paste");
			expect(pasteItem && pasteItem !== "separator" && pasteItem.disabled).toBe(true);
			expect(pasteItem && pasteItem !== "separator" && pasteItem.why).toBe("Terminal has exited");

			// Switching via profile menu item activates Alpha (alive) -> Paste becomes enabled
			const alphaItem = profileItems.find((i) => i !== "separator" && i.label === "Alpha");
			if (alphaItem && alphaItem !== "separator") alphaItem.run();
			flush();
			const moreAlive = termMod.buildTerminalMoreMenuItems();
			const pasteAlive = moreAlive.find((i) => i !== "separator" && i.label === "Paste");
			expect(pasteAlive && pasteAlive !== "separator" && pasteAlive.disabled).toBe(false);
		} finally {
			disposeHeader();
		}

		// 2. Live commands: terminal toggle open/close & terminal-new single-spawn
		termMod.resetAllTerminalViews();
		backendCalls.length = 0;
		stateMod.setState((s) => {
			s.settings.layout.bottom = false;
			s.bottomView = "problems";
		});
		flush();
		commandsMod.runCommand("terminal");
		flush();
		expect(stateMod.state.settings.layout.bottom).toBe(true);
		expect(stateMod.state.bottomView).toBe("terminal");
		// In sight, with the keyboard in the code: the key goes to it, as in VS Code. It hid the terminal, and the command
		// typed next went into the script.
		const doc = document as any;
		const was = Object.getOwnPropertyDescriptor(doc, "activeElement");
		const at = (inside: boolean) => Object.defineProperty(doc, "activeElement", { configurable: true, writable: true, value: { closest: (sel: string) => (inside && sel.includes('[data-panel="terminal"]') ? {} : null) } });
		at(false);
		commandsMod.runCommand("terminal");
		flush();
		expect(stateMod.state.settings.layout.bottom).toBe(true);
		at(true);
		commandsMod.runCommand("terminal");
		flush();
		expect(stateMod.state.settings.layout.bottom).toBe(false);
		if (was) Object.defineProperty(doc, "activeElement", was);
		else delete doc.activeElement;

		commandsMod.runCommand("terminal-new");
		await allAnswered();
		flush();
		expect(stateMod.state.settings.layout.bottom).toBe(true);
		expect(stateMod.state.bottomView).toBe("terminal");
		expect(backendCalls.filter((c) => c.method === "terminalCreate").length).toBe(1);

		// 3. Real behavioral execution of selftest(): failing backend.files() caught -> selftestDone({ ok: false })
		const doneReports: any[] = [];
		stateMod.setState((s) => {
			s.workspace = WS_PRIMARY;
			s.info = {
				app: "test",
				host: "app",
				lsp: { ok: true, path: "/fake/lsp", version: "1.0" },
				opencode: { ok: false },
				selftest: true,
			};
			s.lsp = { state: "running" };
		});
		flush();
		rpcHandler = async (method, args) => {
			if (method === "files") throw new Error("simulated workspace scan failure");
			if (method === "selftestDone") {
				doneReports.push(args[0]);
				return undefined;
			}
			return null;
		};
		await selftestMod.selftest();
		expect(doneReports.length).toBe(1);
		expect(doneReports[0].ok).toBe(false);
		expect(Array.isArray(doneReports[0].errors)).toBe(true);
		expect(doneReports[0].errors.some((e: string) => e.includes("simulated workspace scan failure"))).toBe(true);

		// 4. Real behavioral execution of selftestClose(): workspace with no .ssl file -> selftestNote({ stage: "failed" })
		const closeNotes: any[] = [];
		rpcHandler = async (method, args) => {
			if (method === "files") return [];
			if (method === "selftestNote") {
				closeNotes.push(args[0]);
				return undefined;
			}
			return null;
		};
		await selftestClose();
		expect(closeNotes.length).toBeGreaterThanOrEqual(1);
		expect(closeNotes.at(-1)?.stage).toBe("failed");
		expect(String(closeNotes.at(-1)?.error ?? "")).toContain("no SSL file");
		expect(await selftestMod.editorKeysCheck({} as any)).toEqual({ read: false });
	}, 20_000);

	// ============================================================================
	// Cycle 3 Adversarial QA Ratchets (C3-D3, C3-D7 .. C3-D12)
	// ============================================================================
	test("[REQ-07][CTR-06] C3-D3: WebLinksAddon rejects credentialed/control/backslash URLs and opens normalized safe href", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		await termMod.createTerminal("bash", "links");
		const rec = xtermRecords.at(-1)!;
		openedUrls.length = 0;

		rec.webLinkClick?.({ ctrlKey: true, metaKey: false }, "https://user:pass@evil.com/path");
		rec.webLinkClick?.({ ctrlKey: true, metaKey: false }, "https://evil.com\t/path");
		rec.webLinkClick?.({ ctrlKey: true, metaKey: false }, "https://evil.com\\@trusted.com");
		rec.webLinkClick?.({ ctrlKey: true, metaKey: false }, "https://");
		expect(openedUrls).toEqual([]);

		rec.webLinkClick?.({ ctrlKey: true, metaKey: false }, "  https://example.com/docs  ");
		expect(openedUrls).toEqual([{ url: "https://example.com/docs", target: "_blank", features: "noopener,noreferrer" }]);
	});

	test("[REQ-04] with the last terminal that is killed its panel goes and leaves the keyboard to the editor, and one of two leaves both alone", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		termMod.resetAllTerminalViews();
		await termMod.createTerminal("bash", "gauges");
		await termMod.createTerminal("bash", "wells");
		flush();
		const doc = document as any;
		const was = Object.getOwnPropertyDescriptor(doc, "activeElement")!;
		const asked: string[] = [];
		const stop = stateMod.focusRequest.listen((target) => asked.push(target));
		const kill = async () => {
			termMod.killActiveTerminal();
			flush();
			await Bun.sleep(1);
			return [termMod.terminalCount(), stateMod.state.settings.layout.bottom, ...asked];
		};
		const opened = (view: "terminal" | "problems") => {
			stateMod.setState((s: any) => {
				s.bottomView = view;
				s.settings.layout.bottom = true;
			});
			flush();
		};
		try {
			opened("terminal");
			// The button that was pressed has it, until it goes with the panel.
			Object.defineProperty(doc, "activeElement", { configurable: true, get: () => (termMod.terminalCount() ? makeEl("button") : bodyEl) });
			expect(await kill()).toEqual([1, true]);
			expect(await kill()).toEqual([0, false, "editor"]);
			expect(await kill()).toEqual([0, false, "editor"]);
			// Killed by its command while the problems are in front: they stay.
			await termMod.createTerminal("bash", "gauges");
			opened("problems");
			expect(await kill()).toEqual([0, true, "editor"]);
		} finally {
			stop();
			Object.defineProperty(doc, "activeElement", was);
		}
	});

	test("[REQ-06][REQ-08][KNOB-06][REQ-18] C3-D7 & C3-D8: IME composition guards across xterm/tabs/Find and live Alt+C / Alt+R Find match toggles", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		const t1 = (await termMod.createTerminal("bash", "one"))!;
		const t2 = (await termMod.createTerminal("bash", "two"))!;
		flush();
		const rec = xtermRecords.at(-1)!;

		// C3-D7: xterm attachCustomKeyEventHandler yields during IME composition (isComposing or keyCode 229)
		expect(termMod.terminalFindState().open).toBe(false);
		expect(
			rec.keyHandler?.({
				type: "keydown",
				key: "f",
				ctrlKey: true,
				metaKey: false,
				altKey: false,
				shiftKey: false,
				isComposing: true,
				preventDefault() {},
			}),
		).toBe(true);
		expect(termMod.terminalFindState().open).toBe(false);
		expect(
			rec.keyHandler?.({
				type: "keydown",
				key: "f",
				ctrlKey: true,
				metaKey: false,
				altKey: false,
				shiftKey: false,
				isComposing: false,
				keyCode: 229,
				preventDefault() {},
			}),
		).toBe(true);
		expect(termMod.terminalFindState().open).toBe(false);

		// C3-D7: tabs rail row keydown ignores IME composition
		const fakeRow = { parentElement: null };
		let rowPrevented = false;
		const handledIme = termMod.handleTerminalTabRowKeyDown(t2, {
			key: "Delete",
			target: fakeRow,
			currentTarget: fakeRow,
			isComposing: true,
			keyCode: 229,
			preventDefault: () => {
				rowPrevented = true;
			},
		} as any);
		expect(handledIme).toBe(false);
		expect(rowPrevented).toBe(false);
		expect(termMod.terminalCount()).toBe(2);

		// C3-D7 & C3-D8: Find bar IME Escape/Enter guard + Alt+C / Alt+R (and macOS Option+C/R) match toggles
		const handleFindBarKey = (termMod as any).handleTerminalFindBarKeyDown as ((e: any) => boolean) | undefined;
		const handleFindInputKey = (termMod as any).handleTerminalFindInputKeyDown as ((e: any) => boolean) | undefined;
		expect(typeof handleFindBarKey).toBe("function");
		expect(typeof handleFindInputKey).toBe("function");

		termMod.openTerminalFind();
		flush();
		expect(termMod.terminalFindState().open).toBe(true);

		// IME composing Escape MUST NOT close Find bar
		expect(
			handleFindBarKey!({
				key: "Escape",
				isComposing: true,
				keyCode: 229,
				preventDefault() {},
				stopPropagation() {},
			}),
		).toBe(false);
		expect(termMod.terminalFindState().open).toBe(true);

		// IME composing Enter MUST NOT trigger runTerminalFind
		rec.searchCalls.length = 0;
		termMod.updateTerminalFindQuery("needle");
		rec.searchCalls.length = 0;
		expect(
			handleFindInputKey!({
				key: "Enter",
				shiftKey: false,
				isComposing: false,
				keyCode: 229,
				preventDefault() {},
				stopPropagation() {},
			}),
		).toBe(false);
		expect(rec.searchCalls.length).toBe(0);

		// C3-D8: Alt+C toggles Match Case, Alt+R toggles Regex, macOS Option+C ("ç"/KeyC) & Option+R ("®"/KeyR) work, AltGraph ignored
		// Also verify native DOM KeyboardEvent.prototype.getModifierState receiver binding (never throws Illegal invocation)
		expect(termMod.terminalFindState().caseSensitive).toBe(false);
		expect(termMod.terminalFindState().regex).toBe(false);
		let stopped = false;
		const strictCaseEvt = {
			key: "c",
			code: "KeyC",
			altKey: true,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			getModifierState(this: unknown, _m: string) {
				if (this !== strictCaseEvt) throw new TypeError("Illegal invocation");
				return false;
			},
			preventDefault() {},
			stopPropagation() {
				stopped = true;
			},
		};
		expect(handleFindBarKey!(strictCaseEvt)).toBe(true);
		expect(stopped).toBe(true);
		flush();
		expect(termMod.terminalFindState().caseSensitive).toBe(true);

		expect(
			handleFindBarKey!({
				key: "®",
				code: "KeyR",
				altKey: true,
				ctrlKey: false,
				metaKey: false,
				shiftKey: false,
				preventDefault() {},
				stopPropagation() {},
			}),
		).toBe(true);
		flush();
		expect(termMod.terminalFindState().regex).toBe(true);

		// AltGraph typing must NOT toggle Match Case
		expect(
			handleFindBarKey!({
				key: "c",
				code: "KeyC",
				altKey: true,
				ctrlKey: false,
				metaKey: false,
				shiftKey: false,
				getModifierState: (m: string) => m === "AltGraph",
				preventDefault() {},
				stopPropagation() {},
			}),
		).toBe(false);
		flush();
		expect(termMod.terminalFindState().caseSensitive).toBe(true);

		// Non-composing Escape closes Find bar cleanly
		expect(
			handleFindBarKey!({
				key: "Escape",
				isComposing: false,
				keyCode: 27,
				preventDefault() {},
				stopPropagation() {},
			}),
		).toBe(true);
		flush();
		expect(termMod.terminalFindState().open).toBe(false);
		void t1;
	});

	test("[REQ-07][REQ-09][STATE-03][STATE-04][ERR-07] C3-D10: post-await stale-epoch & disposed/exited guards in pasteActiveTerminal and renameTerminal", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();

		// 1. Workspace resets while clipboard.readText() is pending -> must NOT paste into disposed xterm
		await termMod.createTerminal("bash", "paste-race-1");
		const rec1 = xtermRecords.at(-1)!;
		let resolveClip1!: (v: string) => void;
		clipboardReadImpl = () => new Promise<string>((res) => { resolveClip1 = res; });
		const pasteP1 = termMod.pasteActiveTerminal();
		termMod.resetAllTerminalViews();
		resolveClip1("stale pasted text");
		await pasteP1;
		expect(rec1.pastes).toEqual([]);

		// 2. Workspace resets while clipboard.readText() rejects -> must NOT emit stale error toast
		await termMod.createTerminal("bash", "paste-race-2");
		let rejectClip2!: (e: Error) => void;
		clipboardReadImpl = () => new Promise<string>((_res, rej) => { rejectClip2 = rej; });
		stateMod.setState((s) => { s.messages = []; });
		const pasteP2 = termMod.pasteActiveTerminal();
		termMod.resetAllTerminalViews();
		rejectClip2(new Error("NotAllowedError"));
		await pasteP2;
		expect(stateMod.state.messages.length).toBe(0);

		// 3. Terminal exits while clipboard.readText() is pending -> must NOT paste "\r" or trigger unintended restart
		const t3 = (await termMod.createTerminal("bash", "paste-race-3"))!;
		const rec3 = xtermRecords.at(-1)!;
		let resolveClip3!: (v: string) => void;
		clipboardReadImpl = () => new Promise<string>((res) => { resolveClip3 = res; });
		backendCalls.length = 0;
		const pasteP3 = termMod.pasteActiveTerminal();
		pushServerEvent?.("terminalExit", { id: t3.id, exitCode: 0, signal: null });
		flush();
		resolveClip3("\r");
		await pasteP3;
		expect(rec3.pastes).toEqual([]);
		expect(backendCalls.some((c) => c.method === "terminalCreate")).toBe(false);

		// 4. renameTerminal: stale ask() resolution after workspace reset ignored; control chars stripped on valid rename
		const t4 = (await termMod.createTerminal("bash", "orig"))!;
		const renameP1 = termMod.renameTerminal(t4.id);
		flush();
		const req1 = termCurrentDialogOverlay();
		expect(req1?.kind).toBe("dialog");
		termMod.resetAllTerminalViews();
		termFinishDialogOverlay(req1!, { button: "OK", value: "StaleRename" });
		await renameP1;
		flush();
		expect(termMod.terminalCount()).toBe(0);

		const t5 = (await termMod.createTerminal("bash", "clean"))!;
		const renameP2 = termMod.renameTerminal(t5.id);
		flush();
		const req2 = termCurrentDialogOverlay();
		expect(req2?.kind).toBe("dialog");
		termFinishDialogOverlay(req2!, { button: "OK", value: "build\n\x1b[31m\u009b2J" });
		await renameP2;
		flush();
		const profileItems = termMod.buildTerminalProfileMenuItems();
		const firstItem = profileItems[0];
		expect(firstItem && typeof firstItem === "object" && "label" in firstItem ? firstItem.label : "").toBe("build[31m2J");
	});

	test("[REQ-05][REQ-08][KNOB-07] C3-D11: macOS remapped Terminal shortcuts render Cmd+ and keys.ts / resolveCommandKey resist prototype pollution", async () => {
		setWorkspace(WS_PRIMARY);
		installDefaultBackend();
		(globalThis as any).navigator.platform = "MacIntel";
		stateMod.setState((s) => {
			s.settings = {
				...structuredClone(DEFAULT_SETTINGS),
				keys: {
					"ctrl+shift+k": "terminal-new",
					"ctrl+shift+f": "terminal-find",
				},
			};
		});
		flush();
		await termMod.createTerminal("bash", "mac-term");
		expect(termMod.newTerminalShortcutLabel()).toBe("Cmd+Shift+K");
		expect(termMod.findShortcutLabel()).toBe("Cmd+Shift+F");
		const moreItems = termMod.buildTerminalMoreMenuItems();
		const findItem = moreItems.find((i) => typeof i === "object" && "label" in i && i.label === "Find in Terminal…");
		expect(findItem && typeof findItem === "object" && "keys" in findItem ? findItem.keys : "").toBe("Cmd+Shift+F");

		// Physical-Ctrl default chord (`ctrl+shift+\``) remains Ctrl+Shift+` on macOS
		stateMod.setState((s) => { s.settings = structuredClone(DEFAULT_SETTINGS); });
		flush();
		expect(termMod.newTerminalShortcutLabel()).toBe("Ctrl+Shift+`");
		expect(termMod.findShortcutLabel()).toBe("Cmd+F");

		// Prototype pollution guards on keys.ts & commands.ts
		expect(keysMod.displayKey("ctrl+constructor")).toBe("Ctrl+Constructor");
		expect(keysMod.displayKey("__proto__")).toBe("__proto__");
		expect(keysMod.displayKey("toString")).toBe("ToString");
		const emptyEff = keysMod.effectiveKeys({});
		expect(keysMod.conflict("constructor", "save", emptyEff)).toBeUndefined();
		expect(keysMod.conflict("toString", "save", emptyEff)).toBeUndefined();
		expect(keysMod.conflict("__proto__", "save", emptyEff)).toBeUndefined();
		expect(
			commandsMod.resolveCommandKey(
				{ key: "constructor", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
				{ "ctrl+s": "save" },
				false,
				{},
			).id,
		).toBeUndefined();
		expect(
			commandsMod.resolveCommandKey(
				{ key: "toString", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
				{ "ctrl+s": "save" },
				false,
				{},
			).id,
		).toBeUndefined();
	});
});

// ============================================================================
// 2. 27-Theme Terminal CSS WCAG AA Contrast, Commands & Selftest Contracts
// ============================================================================
describe("Integrated Terminal & Self-Test — 27-Theme CSS AA, Commands & Source Invariants", () => {
	function mixSrgb(fgHex: string, fgPct: number, bgHex: string): string {
		const p = (hex: string) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as const;
		const [r1, g1, b1] = p(fgHex);
		const [r2, g2, b2] = p(bgHex);
		const a = fgPct / 100;
		const ch = (x: number, y: number) => Math.round(x * a + y * (1 - a)).toString(16).padStart(2, "0");
		return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
	}

	test("[REQ-18][CTR-05] B8: all 27 built-in themes clear WCAG AA (>=4.5:1) for .term-find-btn.active, .term-tab-row.exited, and .term-tab-exit", () => {
		const css = readSrc("src/view/style.css");
		// B8 ratchets: exited tab name must use italic (not opacity: 0.72), active Find btn uses --strong-fg on 16% accent tint
		expect(css).toContain(".term-tab-row.exited .term-tab-name { font-style: italic; }");
		expect(css).not.toContain(".term-tab-row.exited .term-tab-name { opacity: 0.72; }");
		expect(css).toContain(".term-find-btn.active { color: var(--strong-fg); background: color-mix(in srgb, var(--accent) 16%, var(--panel-bg));");
		// C3-D9 & C3-P2-D3: Terminal bottom-bar wraps at <=580px so DEBUG CONSOLE never clips across narrow (720px) OR medium (900px) widths
		const extractBalanced = (src: string, header: string): string => {
			const start = src.indexOf(header);
			if (start < 0) return "";
			const open = src.indexOf("{", start);
			if (open < 0) return "";
			let depth = 0;
			for (let i = open; i < src.length; i++) {
				if (src[i] === "{") depth++;
				else if (src[i] === "}") {
					depth--;
					if (depth === 0) return src.slice(open + 1, i);
				}
			}
			return "";
		};
		const max580Block = extractBalanced(css, "@container bottom (max-width: 44.6em)");
		expect(max580Block).toContain(".bottom-bar:has(.bottom-terminal-acts)");
		expect(max580Block).toContain(".bottom-bar:has(.bottom-terminal-acts) .bottom-tabs");
		expect(max580Block).toContain(".bottom-bar:has(.bottom-terminal-acts) .bottom-tab-acts");
		expect(css).not.toContain("@container bottom (max-width: 27.7em)");
		expect(css).toContain("@container bottom (max-width: 36.9em)");

		const allThemes = [
			...allOklchThemes().map((t) => ({
				name: t.name,
				panelBg: t.studio.panelBg,
				muted: t.studio.muted,
				strongFg: t.studio.strongFg,
				accent: t.studio.accent,
				selected: t.studio.selected,
				warning: t.studio.warning,
			})),
			{
				name: "classic-dark",
				panelBg: darkClassic.colors["panel.background"] ?? darkClassic.colors["sideBar.background"]!,
				muted: darkClassic.colors["descriptionForeground"]!,
				strongFg: darkClassic.colors["tab.activeForeground"]!,
				accent: darkClassic.colors["focusBorder"]!,
				selected: darkClassic.colors["list.activeSelectionBackground"]!,
				warning: darkClassic.colors["editorWarning.foreground"]!,
			},
			{
				name: "classic-light",
				panelBg: lightClassic.colors["panel.background"] ?? lightClassic.colors["sideBar.background"]!,
				muted: lightClassic.colors["descriptionForeground"]!,
				strongFg: lightClassic.colors["tab.activeForeground"]!,
				accent: lightClassic.colors["focusBorder"]!,
				selected: lightClassic.colors["list.activeSelectionBackground"]!,
				warning: lightClassic.colors["editorWarning.foreground"]!,
			},
		];
		expect(allThemes.length).toBe(27);

		for (const t of allThemes) {
			expect(contrast(t.strongFg, mixSrgb(t.accent, 16, t.panelBg)), `${t.name} .term-find-btn.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.muted, t.panelBg), `${t.name} .term-tab-row.exited`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, t.selected), `${t.name} .term-tab-row.selected.exited`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mixSrgb(t.warning, 16, t.panelBg)), `${t.name} .term-tab-exit`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("[REQ-05][REQ-06][REQ-18][CTR-12] Q5/B6/B8: commands, menu bar, focus return, listbox roving tabindex, and source invariants", () => {
		const cmdSrc = readSrc("src/view/commands.ts");
		const keysSrc = readSrc("src/view/keys.ts");
		expect(keysSrc).toContain('"ctrl+`": "terminal"');
		expect(keysSrc).toContain('"ctrl+shift+`": "terminal-new"');
		expect(cmdSrc).toContain("shouldTerminalAllowShellCommand");
		// Q5: toggleTerminal returns focus to editor when hiding bottom panel
		const toggleIdx = cmdSrc.indexOf("const toggleTerminal =");
		expect(toggleIdx).toBeGreaterThan(-1);
		expect(cmdSrc.slice(toggleIdx, toggleIdx + 700)).toContain("focusEditor()");
		// B6: terminal-new kicks off createTerminal() before showBottom("terminal")
		const newIdx = cmdSrc.indexOf('{ id: "terminal-new"');
		expect(newIdx).toBeGreaterThan(-1);
		const newSlice = cmdSrc.slice(newIdx, newIdx + 600);
		expect(newSlice.indexOf("t.createTerminal()")).toBeGreaterThan(-1);
		expect(newSlice.indexOf('showBottom("terminal")')).toBeGreaterThan(-1);
		expect(newSlice.indexOf("t.createTerminal()")).toBeLessThan(newSlice.indexOf('showBottom("terminal")'));
		// Active debug F-keys yield when .term-xterm is focused
		expect(cmdSrc).toContain('!targetEl?.closest(".term-xterm")');

		const termSrc = readSrc("src/view/panels/Terminal.tsx");
		// CTR-12: existing source-invariant contracts preserved
		expect(termSrc).toContain('data-terminal-new="true"');
		expect(termSrc).toContain('data-terminal-kill="true"');
		expect(termSrc).toContain('data-terminal-clear="true"');
		expect(termSrc).toContain("workspaceKey(state.workspace)");
		expect(termSrc).toContain("FitAddon");
		expect(termSrc).toContain("SearchAddon");
		expect(termSrc).toContain("WebLinksAddon");
		expect(termSrc).not.toMatch(/^\s*import\s+[^;]*from\s+["']\.\.\/commands["']/m);
		// B8: roving tabindex & WAI-ARIA listbox nav & dynamic tooltip
		expect(termSrc).toContain("tabindex={isSelected() ? 0 : -1}");
		expect(termSrc).toContain("nextTerminalListboxIndex(");
		expect(termSrc).toContain("newTerminalShortcutLabel()");
		// Q2: Paste routes through xterm paste() and disables on exited terminal
		expect(termSrc).toContain("rt.term.paste(text)");
		expect(termSrc).toContain('why: hasTerm ? "Terminal has exited" : "Open a terminal first"');
		// Q1: Read-Only folder badge in multi-root menu & tooltip
		expect(termSrc).toContain("New Terminal in ${folder.name} (Read-Only)");

		const menuSrc = readSrc("src/shared/menuBar.ts");
		expect(menuSrc).toContain('forFolder("Terminal", "terminal")');
		expect(menuSrc).toContain('forFolder("New terminal", "terminal-new")');
	});

	test("[REQ-13][REQ-14][REQ-15][REQ-16][STATE-07][STATE-08][ERR-09] B11: selftest view modules guarantee error-caught selftestDone, settings cleanup, and isolation", () => {
		const selfSrc = readSrc("src/view/selftest.ts");
		// B11: editorKeysCheck restores saved editorKeys in finally
		const ekIdx = selfSrc.indexOf("async function editorKeysCheck");
		const ekEnd = selfSrc.indexOf("async function liveKeysCheck");
		expect(selfSrc.slice(ekIdx, ekEnd)).toContain("finally {");
		// B11: null doc/editor check instead of unchecked bang deref
		expect(selfSrc).toContain('if (!doc || !editor) throw new Error("editor did not open');
		// B11: cycle/docsSetup/work/writing wrapped in try/catch before selftestDone
		const docsIdx = selfSrc.indexOf('import("./selftestDocs")');
		const doneIdx = selfSrc.indexOf("await backend.selftestDone(report)");
		const tail = selfSrc.slice(docsIdx, doneIdx);
		expect((tail.match(/catch \(e: any\)/g) ?? []).length).toBeGreaterThanOrEqual(2);

		// selftestClose markers & two-start contract
		expect(CLOSE_MARK).toContain("selftest");
		expect(CLOSE_MARK_LATE).toContain("selftest");
		expect(CLOSE_TOLD).toBe(".selftest-kept");
		expect(CLOSE_UNTITLED).toContain("selftest");
		expect(CLOSE_LANGUAGE).toBe("sql");
		const closeSrc = readSrc("src/view/selftestClose.ts");
		expect(closeSrc).toContain("setInterval");
		expect(closeSrc).toContain("reopened(note)");
		expect(closeSrc).toContain('note("saved"');

		// selftestCycle & selftestDocs contracts
		expect(readSrc("src/view/selftestCycle.ts")).toContain("selftestCycle");
		expect(readSrc("src/view/selftestDocs.ts")).toContain("selftestDocsSetup");
		expect(readSrc("src/view/selftestDocs.ts")).toContain("selftestWork");
		expect(readSrc("src/view/selftestDocs.ts")).toContain("selftestWriting");

		// Isolation gates across main, App, state, Explorer, Rows, project
		const mainSrc = readSrc("src/view/main.tsx");
		expect(mainSrc).toContain("if (state.info?.selftestClose)");
		expect(mainSrc).toContain("else if (state.info?.selftest)");
		// C3-D12: main.tsx, selftest.ts, and selftestClose.ts redact secrets before recording/displaying errors
		expect(mainSrc).toContain("redactSecrets(");
		expect(selfSrc).toContain("redactSecrets(");
		expect(closeSrc).toContain("redactSecrets(");
		expect(readSrc("src/view/App.tsx")).toContain("!state.info?.selftest");
		expect(readSrc("src/view/state.ts")).toContain("curStart.info?.selftest || curStart.info?.selftestClose");
		expect(readSrc("src/view/panels/Explorer.tsx")).toContain("!state.info?.selftest && !state.info?.selftestClose");
		expect(readSrc("src/view/panels/Rows.tsx")).toContain("state.info?.selftest || state.info?.selftestClose");
		expect(readSrc("src/view/project.ts")).toContain("!state.info?.selftest");
	});
});
