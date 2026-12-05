// Deterministic view-layer, Solid 2.0.3 mount, early-output/exit replay, Q1 RO advisory,
// Q2 Option C copy/clear/native-paste, Q4 overrideable Find, Q5 focus-return, 27-theme CSS AA,
// WAI-ARIA listbox nav, and selftest view contract tests for Integrated Terminal & Self-Test
// (docs/features/integrated-terminal-and-selftest.md).
// Strictly saves & restores all globalThis shims, WebSocket, localStorage, and state in afterAll.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, flush } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import type { TerminalInfo, TerminalProfile } from "../src/shared/terminal";
import darkClassic from "../src/view/themes/studio-dark.json";
import lightClassic from "../src/view/themes/studio-light.json";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// --- Save all original globals for clean afterAll restoration ---
const savedGlobals: [string, boolean, unknown][] = [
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
].map((k) => [k, k in globalThis, (globalThis as any)[k]]);

function restoreGlobals() {
	for (const [k, had, val] of savedGlobals) {
		if (had) (globalThis as any)[k] = val;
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

type FakeEl = {
	tagName: string;
	id: string;
	className: string;
	textContent: string;
	value: string;
	disabled: boolean;
	isConnected: boolean;
	clientWidth: number;
	clientHeight: number;
	parentElement: FakeEl | null;
	children: FakeEl[];
	attrs: Map<string, string>;
	listeners: Map<string, ((e: any) => void)[]>;
	style: { setProperty: (k: string, v: string) => void; getPropertyValue: (k: string) => string };
	dataset: Record<string, string>;
	classList: { add: (...c: string[]) => void; remove: (...c: string[]) => void; toggle: (c: string) => void; contains: (c: string) => boolean };
	setAttribute: (k: string, v: string) => void;
	getAttribute: (k: string) => string | null;
	removeAttribute: (k: string) => void;
	appendChild: (c: any) => any;
	insertBefore: (c: any, ref?: any) => any;
	removeChild: (c: any) => any;
	replaceChildren: (...c: any[]) => void;
	remove: () => void;
	addEventListener: (ev: string, fn: (e: any) => void) => void;
	removeEventListener: (ev: string, fn: (e: any) => void) => void;
	dispatchEvent: (ev: any) => boolean;
	querySelectorAll: (sel: string) => FakeEl[];
	querySelector: (sel: string) => FakeEl | null;
	closest: (sel: string) => FakeEl | null;
	focus: () => void;
	select: () => void;
	scrollIntoView: () => void;
	cloneNode: () => FakeEl;
};

let focusedEl: FakeEl | null = null;
function makeEl(tag = "div"): FakeEl {
	const attrs = new Map<string, string>();
	const listeners = new Map<string, ((e: any) => void)[]>();
	const classes = new Set<string>();
	const el: FakeEl = {
		tagName: tag.toUpperCase(),
		id: "",
		className: "",
		textContent: "",
		value: "",
		disabled: false,
		isConnected: true,
		clientWidth: 640,
		clientHeight: 220,
		parentElement: null,
		children: [],
		attrs,
		listeners,
		style: { setProperty() {}, getPropertyValue: () => "" },
		dataset: {},
		classList: {
			add: (...cs) => cs.forEach((c) => classes.add(c)),
			remove: (...cs) => cs.forEach((c) => classes.delete(c)),
			toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c)),
			contains: (c) => classes.has(c) || el.className.split(/\s+/).includes(c),
		},
		setAttribute(k, v) {
			attrs.set(k, String(v));
			if (k === "class") el.className = String(v);
		},
		getAttribute: (k) => (k === "class" ? el.className : attrs.get(k) ?? null),
		removeAttribute: (k) => void attrs.delete(k),
		appendChild(c) {
			if (c && typeof c === "object") {
				c.parentElement = el;
				el.children.push(c);
			}
			return c;
		},
		insertBefore(c, ref) {
			if (c && typeof c === "object") {
				c.parentElement = el;
				const idx = ref ? el.children.indexOf(ref) : -1;
				if (idx >= 0) el.children.splice(idx, 0, c);
				else el.children.push(c);
			}
			return c;
		},
		removeChild(c) {
			const idx = el.children.indexOf(c);
			if (idx >= 0) el.children.splice(idx, 1);
			if (c && typeof c === "object") c.parentElement = null;
			return c;
		},
		replaceChildren(...cs) {
			for (const old of el.children) if (old && typeof old === "object") old.parentElement = null;
			el.children.length = 0;
			for (const c of cs) el.appendChild(c);
		},
		remove() {
			el.parentElement?.removeChild(el);
		},
		addEventListener(ev, fn) {
			const list = listeners.get(ev) ?? [];
			list.push(fn);
			listeners.set(ev, list);
		},
		removeEventListener(ev, fn) {
			const list = listeners.get(ev);
			if (!list) return;
			const idx = list.indexOf(fn);
			if (idx >= 0) list.splice(idx, 1);
		},
		dispatchEvent(ev) {
			const list = listeners.get(ev.type) ?? [];
			for (const fn of [...list]) fn(ev);
			return !ev.defaultPrevented;
		},
		querySelectorAll(sel) {
			const out: FakeEl[] = [];
			const walk = (node: FakeEl) => {
				for (const c of node.children) {
					if (!c || typeof c !== "object" || !c.attrs) continue;
					if (matchesSimpleSelector(c, sel)) out.push(c);
					walk(c);
				}
			};
			walk(el);
			return out;
		},
		querySelector(sel) {
			return el.querySelectorAll(sel)[0] ?? null;
		},
		closest(sel) {
			let cur: FakeEl | null = el;
			while (cur) {
				if (matchesSimpleSelector(cur, sel)) return cur;
				cur = cur.parentElement;
			}
			return null;
		},
		focus() {
			focusedEl = el;
		},
		select() {},
		scrollIntoView() {},
		cloneNode() {
			return makeEl(tag);
		},
	};
	return el;
}

function matchesSimpleSelector(el: FakeEl, sel: string): boolean {
	if (sel.startsWith(".")) return el.className.split(/\s+/).includes(sel.slice(1));
	const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
	if (attr) {
		const val = el.getAttribute(attr[1]!);
		return attr[2] === undefined ? val !== null : val === attr[2];
	}
	return el.tagName.toLowerCase() === sel.toLowerCase();
}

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
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
(globalThis as any).location = (globalThis as any).window.location;
const bodyEl = makeEl("body");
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
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).getComputedStyle = () => ({
	getPropertyValue: (name: string) => liveCssTokens[name] ?? "",
});
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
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

// Dynamically import project modules AFTER shims are installed
const { connect } = await import("../src/view/backend");
const stateMod = await import("../src/view/state");
const termMod = await import("../src/view/panels/Terminal");
const { CLOSE_LANGUAGE, CLOSE_MARK, CLOSE_MARK_LATE, CLOSE_TOLD, CLOSE_UNTITLED } = await import("../src/view/selftestClose");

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

	afterEach(() => {
		termMod.resetAllTerminalViews();
		termMod.setTerminalTabsRailOverride(null);
		clipboardReadImpl = async () => "pasted line 1\r\npasted line 2";
		xtermRecords.length = 0;
		backendCalls.length = 0;
		openedUrls.length = 0;
		storage.clear();
		focusedEl = null;
		setWorkspace(null);
		rpcHandler = async () => null;
	});

	afterAll(() => {
		termMod.resetAllTerminalViews();
		stateMod.documents.clear();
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
			await Bun.sleep(20);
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
			await Bun.sleep(40);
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
			await Bun.sleep(25);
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
			await Bun.sleep(30);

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

		// P3a: Escape handler sits on `.term-find-bar` so Escape closes Find from any find-bar button too
		const termSrc = readSrc("src/view/panels/Terminal.tsx");
		expect(termSrc).toMatch(/class="term-find-bar"[\s\S]{0,220}e\.key === "Escape"[\s\S]{0,120}closeTerminalFind\(\)/);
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
		expect(css).toContain("@container bottom (max-width: 360px)");
		expect(css).toContain("@container bottom (max-width: 480px)");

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
		expect(cmdSrc).toContain('"ctrl+`": "terminal"');
		expect(cmdSrc).toContain('"ctrl+shift+`": "terminal-new"');
		expect(cmdSrc).toContain("shouldTerminalAllowShellCommand");
		// Q5: toggleTerminal returns focus to editor when hiding bottom panel
		const toggleIdx = cmdSrc.indexOf("const toggleTerminal =");
		expect(toggleIdx).toBeGreaterThan(-1);
		expect(cmdSrc.slice(toggleIdx, toggleIdx + 360)).toContain("focusEditor()");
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
		expect(CLOSE_LANGUAGE).toBe("ssl");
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
		expect(readSrc("src/view/main.tsx")).toContain("if (state.info?.selftestClose)");
		expect(readSrc("src/view/main.tsx")).toContain("else if (state.info?.selftest)");
		expect(readSrc("src/view/App.tsx")).toContain("!state.info?.selftest");
		expect(readSrc("src/view/state.ts")).toContain("curStart.info?.selftest || curStart.info?.selftestClose");
		expect(readSrc("src/view/panels/Explorer.tsx")).toContain("!state.info?.selftest && !state.info?.selftestClose");
		expect(readSrc("src/view/panels/Rows.tsx")).toContain("state.info?.selftest || state.info?.selftestClose");
		expect(readSrc("src/view/project.ts")).toContain("!state.info?.selftest");
	});
});
