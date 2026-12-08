// Deterministic view-layer, Solid 2.0.3 mount, Read-Only lock, LSP silence/facts,
// code-token LRU cache, server copy, and source-invariant assurance tests for
// Reference Panel & Read Assist (docs/features/reference-panel-and-read-assist.md).
// Strictly saves & restores all globalThis shims, localStorage, state, editors,
// and documents in afterAll for cross-OS CI isolation.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, flush, snapshot } from "solid-js";
import { NO_FACTS } from "../src/shared/lexicalTokens";
import { generateOklchTheme } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";

const REPO_ROOT = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// --- Save original global descriptors for clean afterAll restoration (3-OS CI safe) ---
const SAVED_GLOBAL_KEYS = [
	"window",
	"document",
	"self",
	"localStorage",
	"location",
	"requestAnimationFrame",
	"cancelAnimationFrame",
] as const;
const savedGlobalDescriptors = SAVED_GLOBAL_KEYS.map(
	(k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const,
);

const openedUrls: { url: string; target?: string; features?: string }[] = [];
const storage = new Map<string, string>();
// D1: Always install fresh complete shims (never mutate prior test files' partial globals in place)
// and restore originals untouched in afterAll so any bun test file ordering stays isolated.
(globalThis as any).localStorage = {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => void storage.set(k, String(v)),
	removeItem: (k: string) => void storage.delete(k),
	clear: () => storage.clear(),
};
const mockLocation = { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" };
(globalThis as any).location = mockLocation;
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
	location: mockLocation,
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
const makeMockElement = () => ({
	id: "",
	className: "",
	textContent: "",
	style: { setProperty() {}, getPropertyValue: () => "" },
	dataset: {},
	classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
	setAttribute() {},
	getAttribute: () => null,
	removeAttribute() {},
	appendChild() {},
	remove() {},
	addEventListener() {},
	removeEventListener() {},
	getContext: () => null,
	focus() {},
	scrollIntoView() {},
});
(globalThis as any).document = {
	title: "",
	documentElement: {
		dataset: {},
		style: { setProperty() {}, getPropertyValue: () => "" },
		classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
	},
	head: { appendChild() {}, append() {}, querySelector: () => null },
	body: { style: {}, children: [], appendChild() {}, removeChild() {} },
	activeElement: null,
	getElementById: () => null,
	createElement: () => makeMockElement(),
	createTextNode: (t: string) => ({ data: t, nodeValue: t }),
	createComment: (t: string) => ({ data: t }),
	importNode: (n: any) => n,
	querySelector: () => null,
	querySelectorAll: () => [],
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);

// --- Minimal Monaco + worker shims (never mock project modules) ---
let colorizeCalls = 0;
let colorizeHandler: (code: string, lang: string, opts?: any) => Promise<string> = async (code) =>
	code
		.split("\n")
		.map((l) => `<span><span class="mtk1">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span></span><br/>`)
		.join("");

const registeredLangs = [{ id: "ssl" }, { id: "sql" }, { id: "json" }, { id: "markdown" }, { id: "typescript" }, { id: "yaml" }];

const makeUri = (scheme: string, fsPath: string) => {
	const norm = fsPath.replace(/\\/g, "/");
	const path = norm.startsWith("/") ? norm : `/${norm}`;
	const str = scheme === "file" ? `file://${path}` : `${scheme}:${norm}`;
	return { scheme, fsPath, path, toString: () => str };
};

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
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
		constructor(
			public lineNumber: number,
			public column: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	languages: noopProxy({
		CompletionItemKind: new Proxy({}, { get: (_t, p) => String(p) }),
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		getLanguages: () => registeredLangs,
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		getModels: () => [],
		getModel: () => null,
		createModel: () => null,
		colorize: async (code: string, lang: string, opts?: any) => {
			colorizeCalls++;
			return colorizeHandler(code, lang, opts);
		},
	}),
}));

const { connect: connectBackend, disconnectForTest } = await import("../src/view/backend");
const { documents, forgetKeptRecord, setState, state, workspaceResetEpoch } = await import("../src/view/state");
const { editors } = await import("../src/view/editor/EditorGroup");
const { registerLiveEditor } = await import("../src/view/editor/liveBridge");
const { closeReview, openReview } = await import("../src/view/editor/Review");
const { session, lspAnswering, lspReadyEpoch } = await import("../src/view/lsp/session");
const { answerWait } = await import("../src/view/lsp/client");
const { searchableFileText, searchableText, searchableTextNow, sslFacts, sslFactsNow } = await import("../src/view/lsp/facts");
const { loadGrammar, resetGrammarForTest } = await import("../src/view/editor/textmate");
const { currentThemeVersion, applyTheme } = await import("../src/view/themes/themes");
const { colourCode, getCachedCodeTokens, resolveCodeLanguage, tokenizeCodeBlock } = await import("../src/view/editor/markdownCode");
const { serverDown, serverSilent, sslOutlineEmpty } = await import("../src/view/panels/server");
const {
	clampReferenceHeight,
	createReferencePanelState,
	describeElement,
	describeReferenceEntry,
	focusConnectedTreeRow,
	formatReferenceFallback,
	formatReferenceNoMatchText,
	insertReferenceText,
	nextReferenceScratchUri,
	openReferenceUrl,
	Reference,
	resolveReferenceDetailContent,
	resolveTreeRowElement,
	restoreFocusAfterDetailClose,
	shouldCloseReferenceDetailOnPanelKey,
	shouldCloseReferenceScratch,
} = await import("../src/view/panels/Reference");
const { createReadAssistLifecycle } = await import("../src/view/editor/MarkdownLiveEditor");
const { buildReferenceEntries } = await import("../src/shared/referenceCatalog");

async function captureSolidDiagnostics(fn: () => void | Promise<void>): Promise<string[]> {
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
			found.push(msg);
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

async function startLiveSessionForTest(caps: Record<string, any> = { experimental: { ssl: { lexicalTokens: 1 } } }, root = "/ws/app") {
	const origReq = session.client.request;
	const origNotif = session.client.notify;
	const sent: { method: string; params: any }[] = [];
	(session.client as any).notify = (method: string, params: any) => sent.push({ method, params });
	(session.client as any).request = async (method: string, params: any) => {
		sent.push({ method, params });
		if (method === "initialize") return { serverInfo: { name: "starlims-lsp", version: "0.40.0" }, capabilities: caps };
		return null;
	};
	setState((s) => {
		s.lsp = { state: "running", message: "" };
	});
	flush();
	await session.start(root);
	flush();
	return {
		sent,
		restore: () => {
			(session.client as any).request = origReq;
			(session.client as any).notify = origNotif;
		},
	};
}

async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (pushEvent: (event: string, payload: unknown) => void) => Promise<T>,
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
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				try {
					const result = await handler(call.method, call.args);
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (e: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(e?.message ?? e) }));
				}
			},
		},
	});
	const prevHost = mockLocation.host;
	mockLocation.host = `127.0.0.1:${server.port}`;
	const pushEvent = (event: string, payload: unknown) => {
		const msg = JSON.stringify({ event, payload });
		for (const c of clients) c.send(msg);
	};
	try {
		await connectBackend();
		return await fn(pushEvent);
	} finally {
		disconnectForTest();
		mockLocation.host = prevHost;
		server.stop(true);
	}
}

const initialWorkspace = snapshot(state).workspace ? structuredClone(snapshot(state).workspace) : null;
const initialSettings = structuredClone(DEFAULT_SETTINGS);

beforeAll(async () => {
	const origFetch = globalThis.fetch;
	const wasmBytes = readFileSync(resolve(import.meta.dir, "../src/view/public/onig.wasm"));
	const grammarJson = readFileSync(resolve(import.meta.dir, "../src/view/public/grammar/ssl.tmLanguage.json"), "utf8");
	(globalThis as any).fetch = async (url: string) => {
		if (String(url).includes("onig.wasm")) return new Response(wasmBytes);
		if (String(url).includes("ssl.tmLanguage.json")) return new Response(grammarJson, { headers: { "Content-Type": "application/json" } });
		return origFetch(url as any);
	};
	try {
		await loadGrammar();
	} finally {
		(globalThis as any).fetch = origFetch;
	}
});

function makeFakeModel(fsPath: string, text: string, lang = "ssl") {
	let val = text;
	let curLang = lang;
	let ver = 1;
	let disposed = false;
	return {
		uri: makeUri("file", fsPath),
		getValue: () => val,
		setValue: (next: string) => {
			val = next;
			ver++;
		},
		setLanguageId: (next: string) => {
			curLang = next;
		},
		getLanguageId: () => curLang,
		getVersionId: () => ver,
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
		},
		onDidChangeContent: () => ({ dispose() {} }),
		onWillDispose: () => ({ dispose() {} }),
		getOffsetAt: (pos: { lineNumber: number; column: number }) => {
			const lines = val.split("\n");
			let off = 0;
			for (let i = 0; i < pos.lineNumber - 1 && i < lines.length; i++) off += lines[i]!.length + 1;
			return off + Math.max(0, pos.column - 1);
		},
	};
}

function makeFakeMonaco(model: any, visible = true) {
	const typed: string[] = [];
	let focused = false;
	return {
		typed,
		wasFocused: () => focused,
		editor: {
			getModel: () => model,
			getDomNode: () => ({ offsetParent: visible ? {} : null }),
			focus: () => {
				focused = true;
			},
			trigger: (_src: string, _id: string, payload?: { text?: string }) => {
				if (payload?.text) typed.push(payload.text);
			},
		} as any,
	};
}

function setWorkspace(ws: Workspace | null) {
	closeReview();
	registerLiveEditor(0, undefined);
	setState((s) => {
		s.workspace = ws;
		s.centerView = "editors";
		s.activeGroup = 0;
		s.groups = [{ tabs: [], active: null, mode: "text", preview: null, pinned: [] }];
		s.messages = [];
		s.lsp = { state: "stopped", message: "" };
		s.settings = structuredClone(DEFAULT_SETTINGS);
	});
	flush();
}

afterEach(() => {
	closeReview();
	registerLiveEditor(0, undefined);
	documents.clear();
	forgetKeptRecord();
	disconnectForTest();
	session.reset();
	delete editors[0];
	openedUrls.length = 0;
	setWorkspace(null);
	storage.clear();
	colorizeCalls = 0;
	colorizeHandler = async (code) =>
		code
			.split("\n")
			.map((l) => `<span><span class="mtk1">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</span></span><br/>`)
			.join("");
});

afterAll(() => {
	resetGrammarForTest();
	closeReview();
	registerLiveEditor(0, undefined);
	documents.clear();
	forgetKeptRecord();
	disconnectForTest();
	session.reset();
	delete editors[0];
	setState((s) => {
		s.workspace = initialWorkspace;
		s.settings = structuredClone(initialSettings);
	});
	flush();
	for (const [key, desc] of savedGlobalDescriptors) {
		if (desc) Object.defineProperty(globalThis, key, desc);
		else delete (globalThis as any)[key];
	}
});

// ============================================================================
// 1. B1/Q3 Read-Only Insert Lock, URL Safety, Fallback, Height Clamp & Mount
// ============================================================================
describe("Reference Panel View — B1 RO insert lock, URL safety, Solid 2 mount & B4/B5/B7 [REQ-04] [REQ-05] [REQ-06] [REQ-08] [KNOB-04] [CTR-03] [CTR-04] [CTR-05] [STATE-01] [STATE-03] [STATE-04] [ERR-02] [ERR-04] [ERR-05] [ERR-09]", () => {
	test("B1/Q3: insertReferenceText blocks Read-Only folders fail-closed across Monaco and CM6 Live, allows writable [REQ-06] [CTR-05] [ERR-04]", async () => {
		setWorkspace({
			root: "/ws/app",
			name: "multi",
			folders: [
				{ path: "/ws/app", name: "app", primary: true, readOnly: false },
				{ path: "/ws/lib", name: "lib", primary: false, readOnly: true },
			],
		});

		// 1. Read-Only folder file in visible Monaco -> MUST return false, emit error toast, and NOT type or focus
		const roPath = "/ws/lib/src/Frozen.ssl";
		const roModel = makeFakeModel(roPath, ":DECLARE n;");
		const roMonaco = makeFakeMonaco(roModel, true);
		editors[0] = roMonaco.editor;
		documents.set(roPath, { path: roPath, model: roModel as any, language: "ssl", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [roPath];
			s.groups[0]!.active = roPath;
		});
		flush();

		expect(insertReferenceText("SQLExecute")).toBe(false);
		flush();
		expect(roMonaco.typed).toEqual([]);
		expect(roMonaco.wasFocused()).toBe(false);
		expect(state.messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// 2. Read-Only folder file with CM6 Live handle registered -> still blocked fail-closed!
		const liveInserted: string[] = [];
		registerLiveEditor(0, { path: roPath, insertText: (t: string) => liveInserted.push(t) } as any);
		expect(insertReferenceText("AAdd")).toBe(false);
		expect(liveInserted).toEqual([]);
		registerLiveEditor(0, undefined);

		// 3. Writable Primary file in CM6 Live -> inserts cleanly
		const rwMd = "/ws/app/docs/note.md";
		const rwMdModel = makeFakeModel(rwMd, "# Note", "markdown");
		documents.set(rwMd, { path: rwMd, model: rwMdModel as any, language: "markdown", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [rwMd];
			s.groups[0]!.active = rwMd;
		});
		flush();
		registerLiveEditor(0, { path: rwMd, insertText: (t: string) => liveInserted.push(t) } as any);
		expect(insertReferenceText("LimsType")).toBe(true);
		expect(liveInserted).toEqual(["LimsType"]);
		registerLiveEditor(0, undefined);

		// 4. Writable Primary file in visible Monaco -> inserts cleanly
		const rwSsl = "/ws/app/src/Work.ssl";
		const rwModel = makeFakeModel(rwSsl, "");
		const rwMonaco = makeFakeMonaco(rwModel, true);
		editors[0] = rwMonaco.editor;
		documents.set(rwSsl, { path: rwSsl, model: rwModel as any, language: "ssl", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [rwSsl];
			s.groups[0]!.active = rwSsl;
		});
		flush();
		expect(insertReferenceText("SQLExecute")).toBe(true);
		expect(rwMonaco.typed).toEqual(["SQLExecute"]);

		// 5. Blocked in Call Graph, ReviewView, binary tab, and hidden Monaco (W3)
		setState((s) => {
			s.centerView = "graph";
		});
		flush();
		expect(insertReferenceText("AAdd")).toBe(false);
		setState((s) => {
			s.centerView = "editors";
		});
		flush();
		await openReview({
			title: "Diff",
			original: "a",
			proposed: "b",
			language: "ssl",
			compare: { left: "Before", right: "After" },
			replaceable: true,
			onAccept: () => {},
		});
		expect(insertReferenceText("AAdd")).toBe(false);
		closeReview();

		// W3: Binary tab in writable folder -> refused with toast & zero edits
		const binPath = "/ws/app/assets/icon.png";
		documents.set(binPath, { path: binPath, model: null, binary: true, language: "plaintext", eol: "\n" } as any);
		setState((s) => {
			s.messages = [];
			s.groups[0]!.tabs = [binPath];
			s.groups[0]!.active = binPath;
		});
		flush();
		expect(insertReferenceText("AAdd")).toBe(false);
		flush();
		expect(state.messages.some((m) => /Open an editable text file to insert AAdd\./.test(m.text))).toBe(true);

		// W3: Hidden Monaco (offsetParent: null, e.g. while Blocks or Read mode covers Monaco) -> refused with toast & zero edits
		const hiddenMonaco = makeFakeMonaco(rwModel, false);
		editors[0] = hiddenMonaco.editor;
		setState((s) => {
			s.messages = [];
			s.groups[0]!.tabs = [rwSsl];
			s.groups[0]!.active = rwSsl;
		});
		flush();
		expect(insertReferenceText("AAdd")).toBe(false);
		flush();
		expect(hiddenMonaco.typed).toEqual([]);
		expect(hiddenMonaco.wasFocused()).toBe(false);
		expect(state.messages.some((m) => /Switch to an editable text view to insert AAdd\./.test(m.text))).toBe(true);
	});

	test("D2/D4: restoreFocusAfterDetailClose never drops to document.body; formatReferenceNoMatchText trims whitespace [REQ-09] [KNOB-01] [STATE-02]", () => {
		// D2: 1) entry visible -> focuses entry row
		const focused: string[] = [];
		let filterFocused = 0;
		expect(
			restoreFocusAfterDetailClose(
				"entry:fn:AAdd",
				(k) => {
					focused.push(k);
					return k === "entry:fn:AAdd";
				},
				"sec:functions",
				() => filterFocused++,
			),
		).toBe("entry");
		expect(focused).toEqual(["entry:fn:AAdd"]);
		expect(filterFocused).toBe(0);

		// D2: 2) entry collapsed after Collapse all -> falls back to visible tree row
		focused.length = 0;
		expect(
			restoreFocusAfterDetailClose(
				"entry:fn:AAdd",
				(k) => {
					focused.push(k);
					return k === "sec:functions";
				},
				"sec:functions",
				() => filterFocused++,
			),
		).toBe("fallback");
		expect(focused).toEqual(["entry:fn:AAdd", "sec:functions"]);
		expect(filterFocused).toBe(0);

		// D2: 3) no visible tree row -> falls back to filter input
		focused.length = 0;
		expect(
			restoreFocusAfterDetailClose(
				"entry:fn:AAdd",
				() => false,
				null,
				() => filterFocused++,
			),
		).toBe("filter");
		expect(filterFocused).toBe(1);

		// P2-1: detached treeEl or detached row returns false so restoreFocusAfterDetailClose reaches filterEl
		let detachedRowFocused = 0;
		const detachedRow = {
			dataset: { row: "entry:functions:aadd" },
			isConnected: false,
			focus: () => detachedRowFocused++,
		};
		const detachedTree = { isConnected: false, querySelectorAll: () => [detachedRow as any] };
		expect(focusConnectedTreeRow(detachedTree, "entry:functions:aadd")).toBe(false);
		expect(detachedRowFocused).toBe(0);

		// Connected tree holding a detached child row also refuses focus; connected row succeeds
		let connectedRowFocused = 0;
		const connectedRow = {
			dataset: { row: "sec:functions" },
			isConnected: true,
			focus: () => connectedRowFocused++,
			scrollIntoView: () => {},
		};
		const connectedTree = { isConnected: true, querySelectorAll: () => [detachedRow as any, connectedRow as any] };
		expect(focusConnectedTreeRow(connectedTree, "entry:functions:aadd")).toBe(false);
		expect(focusConnectedTreeRow(connectedTree, "sec:functions")).toBe(true);
		expect(connectedRowFocused).toBe(1);

		// End-to-end P2-1 composition: detached tree -> focusConnectedTreeRow returns false -> filterEl focused
		let emptyFilterFocused = 0;
		expect(
			restoreFocusAfterDetailClose(
				"entry:functions:aadd",
				(k) => focusConnectedTreeRow(detachedTree, k),
				null,
				() => emptyFilterFocused++,
			),
		).toBe("filter");
		expect(emptyFilterFocused).toBe(1);

		// P2-2: panel-level Escape closes open detail when not already handled by Menu/filter input
		expect(shouldCloseReferenceDetailOnPanelKey({ key: "Escape", defaultPrevented: false }, true)).toBe(true);
		expect(shouldCloseReferenceDetailOnPanelKey({ key: "Escape", defaultPrevented: true }, true)).toBe(false);
		expect(shouldCloseReferenceDetailOnPanelKey({ key: "Escape", defaultPrevented: false }, false)).toBe(false);
		expect(shouldCloseReferenceDetailOnPanelKey({ key: "Enter", defaultPrevented: false }, true)).toBe(false);

		// D4: whitespace-only filter trims and falls back to section label cleanly
		expect(formatReferenceNoMatchText("   ", "operators")).toBe("No entry matches “Operators”.");
		expect(formatReferenceNoMatchText("  sql  ", "all")).toBe("No entry matches “sql”.");
		expect(formatReferenceNoMatchText("", "functions")).toBe("No entry matches “Functions”.");
		expect(formatReferenceNoMatchText("\t\n ", "all")).toBe("No entry matches “”.");
	});

	test("W2: resolveReferenceDetailContent reacts to live serverSilent() fallback and upgrades when late hover resolves [REQ-05] [STATE-03] [ERR-02]", async () => {
		const entry = { detail: "AAdd(a, v)", doc: "Appends an element to an array." };
		// Static branch matrix
		expect(resolveReferenceDetailContent({ entry: null, loading: true, detailText: undefined, silent: true })).toEqual({
			silentFallback: false,
			markdown: undefined,
		});
		expect(resolveReferenceDetailContent({ entry, loading: true, detailText: undefined, silent: false })).toEqual({
			silentFallback: false,
			markdown: undefined,
		});
		expect(resolveReferenceDetailContent({ entry, loading: true, detailText: undefined, silent: true })).toEqual({
			silentFallback: true,
			markdown: "`AAdd(a, v)`\n\nAppends an element to an array.",
		});
		expect(resolveReferenceDetailContent({ entry, loading: false, detailText: "**Full hover**", silent: true })).toEqual({
			silentFallback: false,
			markdown: "**Full hover**",
		});

		// Live reactive pipeline: LspClient unanswered request -> lspAnswering()=false -> serverSilent() truthy -> silentFallback=true -> upgrade on answer
		const origWaitMs = answerWait.ms;
		const origSendRaw = (session.client as any).sendRaw;
		setState((s) => {
			s.lsp = { state: "running", message: "" };
		});
		flush();

		let dispose!: () => void;
		try {
			answerWait.ms = 25;
			(session.client as any).sendRaw = async () => {};

			const [loading, setLoading] = createSignal(true);
			const [detailText, setDetailText] = createSignal<string | undefined>(undefined);
			let latest = { silentFallback: false, markdown: undefined as string | undefined };

			dispose = createRoot((d) => {
				const view = createMemo(() =>
					resolveReferenceDetailContent({
						entry,
						loading: loading(),
						detailText: detailText(),
						silent: Boolean(serverSilent()),
					}),
				);
				createEffect(view, (v) => {
					latest = v;
				});
				return d;
			});
			flush();
			expect(latest).toEqual({ silentFallback: false, markdown: undefined });

			// Fire an unanswered LSP request so LspClient marks the server silent after 25ms
			const pending = session.client.request("textDocument/hover", { textDocument: { uri: "file:///a.ssl" }, position: { line: 0, character: 0 } });
			pending.catch(() => {});
			await new Promise((r) => setTimeout(r, 60));
			flush();

			expect(lspAnswering()).toBe(false);
			expect(serverSilent()).toBe(
				"The language server is not answering. Click “LSP not answering” in the status bar to restart it.",
			);
			expect(latest).toEqual({
				silentFallback: true,
				markdown: "`AAdd(a, v)`\n\nAppends an element to an array.",
			});

			// Late hover arrives -> immediately upgrades out of silent fallback to full hover Markdown
			setDetailText("## AAdd\nFull hover docs from server.");
			setLoading(false);
			flush();
			expect(latest).toEqual({
				silentFallback: false,
				markdown: "## AAdd\nFull hover docs from server.",
			});
		} finally {
			dispose?.();
			session.client.rejectAll("test-cleanup");
			(session.client as any).sendRaw = origSendRaw;
			answerWait.ms = origWaitMs;
			flush();
		}
		expect(lspAnswering()).toBe(true);
		expect(serverSilent()).toBe("");
	});

	test("openReferenceUrl blocks non-HTTP(S) schemes; formatReferenceFallback & clampReferenceHeight guard bounds [CTR-04] [ERR-09] [KNOB-04]", () => {
		expect(openReferenceUrl("https://mahoskye.github.io/starlims-ssl-reference/")).toBe(true);
		expect(openedUrls[0]).toEqual({
			url: "https://mahoskye.github.io/starlims-ssl-reference/",
			target: "_blank",
			features: "noopener,noreferrer",
		});
		expect(openReferenceUrl("javascript:alert(1)")).toBe(false);
		expect(openReferenceUrl("file:///etc/passwd")).toBe(false);
		expect(openReferenceUrl("data:text/html,hi")).toBe(false);
		expect(openedUrls).toHaveLength(1);

		expect(formatReferenceFallback({ detail: "AAdd(a, v)", doc: "Appends." })).toBe("`AAdd(a, v)`\n\nAppends.");
		expect(formatReferenceFallback({ detail: "Only detail" })).toBe("`Only detail`");
		expect(formatReferenceFallback({ doc: "Only doc" })).toBe("Only doc");
		expect(formatReferenceFallback({})).toBe("");

		expect(clampReferenceHeight(null)).toBe(220);
		expect(clampReferenceHeight("  ")).toBe(220);
		expect(clampReferenceHeight("NaN")).toBe(220);
		expect(clampReferenceHeight("Infinity")).toBe(220);
		expect(clampReferenceHeight("10")).toBe(100);
		expect(clampReferenceHeight("999")).toBe(520);
		expect(clampReferenceHeight("310")).toBe(310);
	});

	test("B4/B5: describeElement clamps 1-char probe, uses unique scratch URIs, and guards cross-epoch didClose [REQ-08] [CTR-03] [ERR-05]", async () => {
		const u1 = nextReferenceScratchUri("/ws/a");
		const u2 = nextReferenceScratchUri("/ws/a");
		expect(u1).not.toBe(u2);
		expect(u1).toContain("/.ssl-studio/reference-scratch-");

		const notifications: { method: string; params: any }[] = [];
		const requests: { method: string; params: any }[] = [];
		const origWait = session.waitReady;
		const origReq = session.request;
		const origNotify = session.client.notify;

		try {
			// When LSP is not running (epoch 0), describeElement catches cleanly and never sends stray didClose
			(session as any).waitReady = async () => {
				throw new Error("language server not running");
			};
			expect(await describeElement("A", "/ws/a")).toBe("");

			// W4: Pure scratch-close guard covers happy path (same live epoch), epoch bump, stopped LSP, epoch 0, and null URI
			expect(shouldCloseReferenceScratch("file:///s.ssl", 2, 2, "running")).toBe(true);
			expect(shouldCloseReferenceScratch("file:///s.ssl", 2, 3, "running")).toBe(false);
			expect(shouldCloseReferenceScratch("file:///s.ssl", 2, 2, "stopped")).toBe(false);
			expect(shouldCloseReferenceScratch("file:///s.ssl", 0, 0, "running")).toBe(false);
			expect(shouldCloseReferenceScratch(null, 2, 2, "running")).toBe(false);

			// W4: Happy path with live non-zero epoch -> sends matching didClose for the exact opened scratch URI
			let liveEpoch = 3;
			setState((s) => {
				s.lsp = { state: "running", message: "" };
			});
			flush();
			(session as any).waitReady = async () => {};
			(session.client as any).notify = (method: string, params: any) => notifications.push({ method, params });
			(session as any).request = async (method: string, params: any) => {
				requests.push({ method, params });
				return { contents: { kind: "markdown", value: "**AAdd** full" } };
			};
			const fullOut = await describeReferenceEntry(
				{ label: "AAdd", hoverProbe: { text: "AAdd", line: 0, character: 1 } },
				"/ws/a",
				() => liveEpoch,
			);
			expect(fullOut).toBe("**AAdd** full");
			const openNotif = notifications.find((n) => n.method === "textDocument/didOpen");
			const closeNotif = notifications.find((n) => n.method === "textDocument/didClose");
			expect(openNotif).toBeDefined();
			expect(closeNotif).toBeDefined();
			expect(closeNotif!.params.textDocument.uri).toBe(openNotif!.params.textDocument.uri);

			// W4: Mid-flight LSP restart bumps epoch (3 -> 4) while state stays "running" -> MUST skip stale didClose
			notifications.length = 0;
			requests.length = 0;
			(session as any).request = async (method: string, params: any) => {
				requests.push({ method, params });
				liveEpoch = 4;
				return { contents: { kind: "markdown", value: "**AAdd** restarted" } };
			};
			await describeReferenceEntry(
				{ label: "AAdd", hoverProbe: { text: "AAdd", line: 0, character: 1 } },
				"/ws/a",
				() => liveEpoch,
			);
			expect(notifications.some((n) => n.method === "textDocument/didOpen")).toBe(true);
			expect(notifications.some((n) => n.method === "textDocument/didClose")).toBe(false);

			// When LSP stops mid-flight on a non-zero epoch, 1-char name clamps character to 0 and skips stray didClose
			notifications.length = 0;
			requests.length = 0;
			(session as any).request = async (method: string, params: any) => {
				requests.push({ method, params });
				setState((s) => {
					s.lsp = { state: "stopped", message: "" };
				});
				flush();
				return { contents: { kind: "markdown", value: "**A** docs" } };
			};
			const out = await describeElement("A", "/ws/a");
			expect(out).toBe("**A** docs");
			expect(requests[0]?.method).toBe("textDocument/hover");
			expect(requests[0]?.params.position).toEqual({ line: 0, character: 0 });
			expect(notifications.some((n) => n.method === "textDocument/didOpen")).toBe(true);
			expect(notifications.some((n) => n.method === "textDocument/didClose")).toBe(false);

			// B4: Entry without hoverProbe (symbolic operator `==`) MUST resolve immediately with zero LSP calls
			notifications.length = 0;
			requests.length = 0;
			const opText = await describeReferenceEntry(
				{ label: "==", detail: "Relational & Equality operator — Strict Equals (exact match)", hoverProbe: undefined },
				"/ws/a",
			);
			expect(opText).toBe("`Relational & Equality operator — Strict Equals (exact match)`");
			expect(requests).toHaveLength(0);
			expect(notifications).toHaveLength(0);

			// Empty LSP hover falls back cleanly to detail + doc
			(session as any).request = async () => ({ contents: "" });
			const fallbackText = await describeReferenceEntry(
				{ label: "DQ", detail: "Chr(39)", doc: "Single quote", hoverProbe: { text: "DQ", line: 0, character: 1 } },
				"/ws/a",
			);
			expect(fallbackText).toBe("`Chr(39)`\n\nSingle quote");
		} finally {
			(session as any).waitReady = origWait;
			(session as any).request = origReq;
			(session.client as any).notify = origNotify;
		}
	});

	test("real Solid 2.0.3 createRoot mount of Reference() runs cleanly across WS & LSP transitions with zero TDZ or Solid dev diagnostics [REQ-04] [STATE-01] [STATE-03] [STATE-04] [B7]", async () => {
		const diags = await captureSolidDiagnostics(() => {
			setWorkspace({
				root: "/ws/one",
				name: "one",
				folders: [{ path: "/ws/one", name: "one", primary: true, readOnly: false }],
			});
			const dispose = createRoot((d) => {
				expect(() => Reference()).not.toThrow();
				return d;
			});
			try {
				flush();
				// Transition LSP state & workspace root while mounted
				setState((s) => {
					s.lsp = { state: "starting", message: "" };
				});
				flush();
				setState((s) => {
					s.lsp = { state: "failed", message: "boom" };
				});
				flush();
				setState((s) => {
					s.workspace = {
						root: "/ws/two",
						name: "two",
						folders: [{ path: "/ws/two", name: "two", primary: true, readOnly: true }],
					};
				});
				flush();
				expect(lspReadyEpoch()).toBe(0);
			} finally {
				dispose();
			}
		});
		expect(diags).toEqual([]);
	});
});

// ============================================================================
// 2. Code Highlighting LRU Cache (B10) & colourCode
// ============================================================================
describe("markdownCode.ts — resolveCodeLanguage, LRU cache, stale themeVer guard (B10) & colourCode [REQ-13] [REQ-15] [KNOB-07] [STATE-07]", () => {
	test("resolveCodeLanguage maps aliases, rejects prototype keys, and resolves unknown extensions cleanly", () => {
		expect(resolveCodeLanguage("SSL")).toBe("ssl");
		expect(resolveCodeLanguage("srvscr")).toBe("ssl");
		expect(resolveCodeLanguage("yml")).toBe("yaml");
		expect(resolveCodeLanguage("constructor")).toBeNull();
		expect(resolveCodeLanguage("__proto__")).toBeNull();
		expect(resolveCodeLanguage("")).toBeNull();
		expect(resolveCodeLanguage(null)).toBeNull();
	});

	test("B10: stale themeVer never wipes active cache; LRU evicts past 200 blocks; theme change invalidates cleanly", async () => {
		const ver = currentThemeVersion();
		const spans = await tokenizeCodeBlock(":DECLARE n;", "ssl", ver);
		expect(spans).toEqual([[{ from: 0, to: 11, className: "mtk1" }]]);
		expect(colorizeCalls).toBe(1);

		// Cache hit avoids redundant Monaco colorize
		expect(getCachedCodeTokens(":DECLARE n;", "ssl", ver)).toEqual(spans!);
		expect(await tokenizeCodeBlock(":DECLARE n;", "ssl", ver)).toEqual(spans);
		expect(colorizeCalls).toBe(1);

		// B10: Calling with stale older themeVer returns undefined/null WITHOUT wiping the active cache!
		expect(getCachedCodeTokens(":DECLARE n;", "ssl", ver - 1)).toBeUndefined();
		expect(await tokenizeCodeBlock(":DECLARE n;", "ssl", ver - 1)).toBeNull();
		expect(getCachedCodeTokens(":DECLARE n;", "ssl", ver)).toEqual(spans!);

		// LRU cap = 200: inserting 205 unique blocks evicts earliest entries
		for (let i = 0; i < 205; i++) {
			await tokenizeCodeBlock(`n := ${i};`, "ssl", ver);
		}
		expect(getCachedCodeTokens(":DECLARE n;", "ssl", ver)).toBeUndefined();
		expect(getCachedCodeTokens("n := 204;", "ssl", ver)).toBeDefined();

		// Theme revision bump invalidates cache cleanly
		applyTheme(generateOklchTheme("paper", "walnut"));
		const ver2 = currentThemeVersion();
		expect(ver2).toBeGreaterThan(ver);
		expect(getCachedCodeTokens("n := 204;", "ssl", ver2)).toBeUndefined();
	});

	test("colourCode stamps language@themeVer, skips unknown langs, and re-colours on theme change [REQ-15]", async () => {
		const codeEl: any = {
			classList: ["language-ssl"],
			dataset: {},
			textContent: ":RETURN .T.;\n",
			innerHTML: "",
			isConnected: true,
		};
		const plainEl: any = {
			classList: ["language-constructor"],
			dataset: {},
			textContent: "noop",
			innerHTML: "",
			isConnected: true,
		};
		const root: any = { querySelectorAll: () => [codeEl, plainEl] };
		await colourCode(root);
		expect(codeEl.dataset.coloured).toBe(`ssl@${currentThemeVersion()}`);
		expect(codeEl.innerHTML).toContain("mtk1");
		expect(plainEl.dataset.coloured).toBeUndefined();

		const callsBefore = colorizeCalls;
		await colourCode(root); // already stamped for current theme
		expect(colorizeCalls).toBe(callsBefore);

		applyTheme(generateOklchTheme("obsidian", "walnut"));
		await colourCode(root); // re-colours on theme change
		expect(colorizeCalls).toBe(callsBefore + 1);
	});
});

// ============================================================================
// 3. LSP Facts Cache (facts.ts) & Shared Server Status Copy (server.ts)
// ============================================================================
describe("facts.ts & server.ts — caching, stale discard, data sources & status copy [REQ-17] [REQ-18] [CTR-09] [CTR-10] [STATE-08] [ERR-01] [ERR-02] [ERR-08]", () => {
	test("sslFacts, sslFactsNow, searchableText, searchableTextNow & searchableFileText handle caching, edits, disposal, and SQL/DS", async () => {
		const origLex = session.lexicalTokens;
		const origNames = session.nameTokens;
		const origScratch = session.scratchLexical;
		let lexCalls = 0;
		const live = await startLiveSessionForTest();

		try {
			(session as any).lexicalTokens = async () => {
				lexCalls++;
				return [{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 14 } } }];
			};
			(session as any).nameTokens = async () => [
				{ line: 1, character: 0, length: 4, type: "variable", modifiers: ["declaration"] },
			];
			(session as any).scratchLexical = async (_text: string, name: string) =>
				name.endsWith(".ds") ? [] : [{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } } }];

			// SSL model: cached per version
			const sslModel = makeFakeModel("/ws/Script.ssl", "/* hidden TBL;\nORDERS := 1;", "ssl");
			const f1 = await sslFacts(sslModel as any);
			const f2 = await sslFacts(sslModel as any);
			expect(lexCalls).toBe(1);
			expect(f1.lexical).toHaveLength(1);
			expect(f2).toEqual(f1);
			expect(sslFactsNow(sslModel as any)).toEqual(f1);

			const plain = await searchableText(sslModel as any);
			expect(plain).not.toContain("hidden TBL");
			expect(plain).toContain("ORDERS := 1;");
			expect(searchableTextNow(sslModel as any)).toBe(plain);

			// Selection slicing
			const sel = await searchableText(sslModel as any, { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 7 });
			expect(sel).toBe("ORDERS");

			// Editing bumps version -> re-queries
			sslModel.setValue("/* hidden TBL;\nSAMPLES := 2;");
			await sslFacts(sslModel as any);
			expect(lexCalls).toBe(2);

			// Disposed model returns NO_FACTS / ""
			sslModel.dispose();
			expect(await sslFacts(sslModel as any)).toEqual(NO_FACTS);
			expect(await searchableText(sslModel as any)).toBe("");
			expect(searchableTextNow(sslModel as any)).toBe("");

			// Non-SSL SQL model skips LSP and strips SQL comments locally
			const sqlModel = makeFakeModel("/ws/query.sql", "select ID -- OLD_TBL\nfrom ORDERS", "sql");
			expect(await sslFacts(sqlModel as any)).toEqual(NO_FACTS);
			const sqlOut = await searchableText(sqlModel as any);
			expect(sqlOut).not.toContain("OLD_TBL");
			expect(sqlOut).toContain("from ORDERS");

			// Closed files via searchableFileText (SSL vs SQL data source)
			const closedSsl = await searchableFileText("/* note X;\nORDERS := 1;", "/ws/Closed.ssl");
			expect(closedSsl).not.toContain("note X");
			expect(closedSsl).toContain("ORDERS := 1;");

			const closedDs = await searchableFileText("select ID -- OLD\nfrom ORDERS", "/ws/Query.ds");
			expect(closedDs).not.toContain("OLD");
			expect(closedDs).toContain("from ORDERS");
		} finally {
			live.restore();
			(session as any).lexicalTokens = origLex;
			(session as any).nameTokens = origNames;
			(session as any).scratchLexical = origScratch;
		}
	});

	test("W1: sslFactsNow triggers Solid reactivity on deferred arrival; mid-flight model edit discards stale answer & falls back to grammar [REQ-17] [CTR-09] [STATE-08] [ERR-08]", async () => {
		const origLex = session.lexicalTokens;
		const origNames = session.nameTokens;
		let dispose!: () => void;
		const live = await startLiveSessionForTest();

		try {
			// Part A: deferred promise -> sslFactsNow returns undefined while pending, then triggers createEffect via arrived()
			let resolveLexA!: (v: any) => void;
			let resolveNamesA!: (v: any) => void;
			(session as any).lexicalTokens = () => new Promise((r) => (resolveLexA = r));
			(session as any).nameTokens = () => new Promise((r) => (resolveNamesA = r));

			const deferredModel = makeFakeModel("/ws/Deferred.ssl", "/* hidden;\nORDERS := 1;", "ssl");
			const seen: Array<any> = [];
			dispose = createRoot((d) => {
				createEffect(
					() => sslFactsNow(deferredModel as any),
					(val) => {
						seen.push(val);
					},
				);
				return d;
			});
			flush();

			expect(seen).toHaveLength(1);
			expect(seen[0]).toBeUndefined();
			// While LSP is pending, searchableTextNow still strips SSL comments via TextMate grammar fallback
			const grammarNow = searchableTextNow(deferredModel as any);
			expect(grammarNow).not.toContain("hidden");
			expect(grammarNow).toContain("ORDERS := 1;");

			resolveLexA([{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } } }]);
			resolveNamesA([{ line: 1, character: 0, length: 6, type: "variable", modifiers: ["declaration"] }]);
			await new Promise((r) => setTimeout(r, 0));
			flush();

			expect(seen.length).toBeGreaterThanOrEqual(2);
			expect(seen[seen.length - 1]?.lexical).toHaveLength(1);
			expect(seen[seen.length - 1]?.names).toHaveLength(1);

			// Part B: mid-flight edit bumps version before LSP answers -> stale tokens discarded (NO_FACTS) & searchableText uses grammar on latest text
			let resolveLexB!: (v: any) => void;
			let resolveNamesB!: (v: any) => void;
			(session as any).lexicalTokens = () => new Promise((r) => (resolveLexB = r));
			(session as any).nameTokens = () => new Promise((r) => (resolveNamesB = r));

			const staleModel = makeFakeModel("/ws/Stale.ssl", "/* old;\nKEEP := 1;", "ssl");
			const pendingFacts = sslFacts(staleModel as any);
			const pendingSearchable = searchableText(staleModel as any);

			// Mutate model mid-flight!
			staleModel.setValue("/* new comment;\nUPDATED := 2;");

			// Stale server answer arrives claiming line 1 (UPDATED) was a comment
			resolveLexB([{ kind: "comment", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 13 } } }]);
			resolveNamesB([]);

			expect(await pendingFacts).toEqual(NO_FACTS);
			const safeText = await pendingSearchable;
			expect(safeText).not.toContain("new comment");
			expect(safeText).toContain("UPDATED := 2;");
		} finally {
			dispose?.();
			live.restore();
			(session as any).lexicalTokens = origLex;
			(session as any).nameTokens = origNames;
		}
	});

	test("serverDown(), serverSilent(), and sslOutlineEmpty() match every LSP lifecycle state [REQ-18] [CTR-10] [ERR-01] [ERR-02]", () => {
		setState((s) => {
			s.lsp = { state: "running", message: "" };
		});
		flush();
		expect(serverDown()).toBe("");
		expect(lspAnswering()).toBe(true);
		expect(serverSilent()).toBe("");
		expect(sslOutlineEmpty({ reading: "reading", failure: "", count: 0, filter: "" })).toBe("Reading this file's outline…");
		expect(sslOutlineEmpty({ reading: "read", failure: "", count: 0, filter: "" })).toBe(
			"This file has no regions, procedures or public variables yet.",
		);
		expect(sslOutlineEmpty({ reading: "read", failure: "", count: 0, filter: "", compact: true })).toBe(
			"No regions or procedures yet.",
		);
		expect(sslOutlineEmpty({ reading: "read", failure: "", count: 4, filter: "foo" })).toBe(
			"Nothing here matches “foo”. Clear the filter to see everything.",
		);
		expect(sslOutlineEmpty({ reading: "failed", failure: "bad rpc", count: 0, filter: "" })).toBe(
			"The language server could not list this file's outline: bad rpc",
		);

		setState((s) => {
			s.lsp = { state: "starting", message: "" };
		});
		flush();
		expect(serverDown()).toBe("The language server is starting.");
		expect(sslOutlineEmpty({ reading: "idle", failure: "", count: 0, filter: "" })).toContain("The language server is starting.");

		setState((s) => {
			s.lsp = { state: "restarting", message: "" };
		});
		flush();
		expect(serverDown()).toBe("The language server is starting.");

		setState((s) => {
			s.lsp = { state: "failed", message: "exit 1" };
		});
		flush();
		expect(serverDown()).toBe("The language server has failed (exit 1). Click “LSP” in the status bar to restart it.");

		setState((s) => {
			s.lsp = { state: "stopped", message: "" };
		});
		flush();
		expect(serverDown()).toBe("The language server is not running. Click “LSP” in the status bar to restart it.");
	});
});

// ============================================================================
// 4. Source-Invariant & CSS Wiring Contracts (B2, B3, B7, B9, B11, CTR-11, CTR-12)
// ============================================================================
describe("Source-invariant & CSS contracts across Reference, CM6, Read Assist & styles [CTR-01] [CTR-11] [CTR-12] [REQ-09] [REQ-11] [KNOB-06] [STATE-06]", () => {
	test("Reference.tsx preserves all wiring invariants, ARIA roving tree (B2), fold overrides (B3), silence note (B4), and Show accessors (B7)", () => {
		const ref = readSrc("src/view/panels/Reference.tsx");
		expect(ref).toContain('data-rows=""');
		expect(ref).toContain('role="treeitem"');
		expect(ref).toContain("aria-level={");
		expect(ref).toContain("effectiveActiveTreeKey()");
		expect(ref).toContain("stepReferenceTree(");
		expect(ref).toContain("collapseAllReferenceFolds(");
		expect(ref).toContain("clearReferenceFilterOverrides(");
		expect(ref).toContain("isPathReadOnly(doc.path)");
		expect(ref).toContain("disabled={activeReadOnly()}");
		expect(ref).toContain('data-ref-silent-note="true"');
		expect(ref).toContain("if (!entry.hoverProbe) return short();");
		expect(ref).toContain("restoreFocusAfterDetailClose(");
		expect(ref).toContain("focusConnectedTreeRow(");
		expect(ref).toContain("!container.isConnected");
		expect(ref).toContain("shouldCloseReferenceDetailOnPanelKey(");
		expect(ref).toContain("shouldCloseReferenceScratch(");
		expect(ref).toContain("ref={filterEl}");
		expect(ref).toContain("formatReferenceNoMatchText(");
		expect(ref).toContain("resolveReferenceDetailContent(");
		expect(ref).toContain("() => setOpen(null)");
		expect(ref).toContain("onKeyDown={followReplyKeyDown}");
		expect(ref).not.toMatch(/^\s*import\s+[^;]*from\s+["']\.\.\/commands["']/m);
		// B7: no un-narrowed direct indexing or non-null renderReply(details()!)
		expect(ref).not.toContain("renderReply(details()!)");
		expect(ref).not.toContain("REFERENCE_SECTION_MAP[sectionFilter() as ReferenceSectionId].label}</span>");
	});

	test("cmCodeHighlight.ts & cmLivePlugin.ts use numeric quoteDepth & fenceContainerIndent (B9); MarkdownLiveEditor clears Read Assist on mermaidBox (B11)", () => {
		const hl = readSrc("src/view/editor/cmCodeHighlight.ts");
		expect(hl).toContain("scanQuotePrefix(open.quotePrefix).depth");
		expect(hl).toContain("fenceContainerIndent(startLine.text, open.quotePrefix)");
		expect(hl).toContain("stripQuotePrefix(state.doc.line(n).text, quoteDepth)");

		const plugin = readSrc("src/view/editor/cmLivePlugin.ts");
		expect(plugin).toContain("fenceContainerIndent(startLine.text, open.quotePrefix)");
		expect(plugin).toContain("stripQuotePrefix(rawLine, quoteDepth)");

		const mdLive = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		expect(mdLive).toContain("lightbox() || mermaidBox()");
		expect(mdLive).toContain("overlay: () => Boolean(lightbox() || mermaidBox())");
		expect(mdLive).toContain("else if (!assistFrame) assistFrame = requestAnimationFrame(applyReadAssist);");
		expect(mdLive).toContain("readAssist.scheduleReadAssistDeferred()");

		const cmCss = readSrc("src/view/editor/cmLive.css");
		expect(cmCss).toContain(".cm-md-host .cm-md-read-below");
		expect(cmCss).toContain("opacity: 0.68;");
		expect(cmCss).toContain("prefers-reduced-motion: reduce");

		const css = readSrc("src/view/style.css");
		expect(css).toContain(".ref-insert-btn:disabled");
		expect(css).toContain(".ref-silent-note");
		expect(css).toContain(".ref-tree");
	});
});

// ============================================================================
// 5. Cycle 2 Adversarial Ratchet Regressions (C2-1 .. C2-8)
// ============================================================================
describe("Cycle 2 Ratchet — C2-1..C2-8 behavioral Solid 2.0.3, multi-root, disposal & LSP regressions [REQ-04] [REQ-05] [REQ-06] [REQ-08] [REQ-09] [REQ-11] [REQ-15] [REQ-16] [REQ-17] [CTR-03] [CTR-05] [CTR-08] [CTR-09] [CTR-12] [STATE-03] [STATE-04] [STATE-06] [STATE-07] [STATE-08] [ERR-04] [ERR-05] [ERR-08]", () => {
	test("C2-1: createReferencePanelState clears open & activeTreeKey on same-Primary [B, A] -> [C, A] full reset via onWorkspaceFullReset while preserving Q5 filter/sectionFilter and ignoring live folder mutations [REQ-04] [REQ-05] [STATE-03] [STATE-04]", async () => {
		const sampleEntries = buildReferenceEntries([
			{ label: "SQLExecute", kind: 3, detail: "SQLExecute(sSql)", doc: "Runs SQL." },
			{ label: "==", kind: 24, detail: "Strict Equals" },
		]);
		const sqlEntry = sampleEntries.find((e) => e.label === "SQLExecute")!;
		const eqEntry = sampleEntries.find((e) => e.label === "==")!;
		expect(sqlEntry).toBeDefined();
		expect(eqEntry).toBeDefined();
		expect(eqEntry.hoverProbe).toBeUndefined();

		const wsBA: Workspace = {
			root: "/ws/primaryA",
			name: "ws-ba",
			workspaceFile: "/ws/ba.ssl-workspace",
			folders: [
				{ path: "/ws/secB", name: "secB", primary: false, readOnly: true },
				{ path: "/ws/primaryA", name: "primaryA", primary: true, readOnly: false },
			],
		};
		const wsBAMutated: Workspace = {
			...wsBA,
			folders: [
				...wsBA.folders!,
				{ path: "/ws/secExtra", name: "secExtra", primary: false, readOnly: false },
			],
		};
		const wsCA: Workspace = {
			root: "/ws/primaryA",
			name: "ws-ca",
			workspaceFile: "/ws/ca.ssl-workspace",
			folders: [
				{ path: "/ws/secC", name: "secC", primary: false, readOnly: true },
				{ path: "/ws/primaryA", name: "primaryA", primary: true, readOnly: false },
			],
		};

		const diags = await captureSolidDiagnostics(async () => {
			await withMockBackendWs(
				(method) => {
					if (method === "settings") {
						return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, folders: {} };
					}
					if (method === "themes") return [];
					if (method === "project") return null;
					if (method === "docs") return [];
					if (method === "workspace") return wsBA;
					return null;
				},
				async (pushEvent) => {
					setWorkspace(wsBA);
					let ctrl!: ReturnType<typeof createReferencePanelState>;
					const dispose = createRoot((d) => {
						ctrl = createReferencePanelState();
						return d;
					});
					try {
						flush();
						ctrl.setFilter("sql");
						ctrl.setSectionFilter("operators");
						ctrl.setOpen(eqEntry);
						ctrl.setActiveTreeKey(`entry:${eqEntry.key}`);
						flush();

						expect(ctrl.open()?.key).toBe(eqEntry.key);
						expect(ctrl.activeTreeKey()).toBe(`entry:${eqEntry.key}`);

						// 1. Live multi-root mutation (reason: "mutation") MUST NOT clear open detail pane!
						const epochBeforeMut = workspaceResetEpoch();
						pushEvent("workspaceChanged", { workspace: wsBAMutated, reason: "mutation" });
						await Bun.sleep(25);
						flush();
						expect(workspaceResetEpoch()).toBe(epochBeforeMut);
						expect(ctrl.open()?.key).toBe(eqEntry.key);

						// 2. Same-Primary full workspace reset ([B, A] -> [C, A], state.workspace.root stays "/ws/primaryA"!)
						//    MUST clear open() & activeTreeKey() while preserving Q5 filter() and sectionFilter()!
						const epochBeforeReset = workspaceResetEpoch();
						pushEvent("workspaceChanged", { workspace: wsCA, reason: "reset" });
						await Bun.sleep(30);
						flush();
						expect(workspaceResetEpoch()).toBeGreaterThan(epochBeforeReset);
						expect(state.workspace?.root).toBe("/ws/primaryA");
						expect(ctrl.open()).toBeNull();
						expect(ctrl.activeTreeKey()).toBeNull();
						expect(ctrl.filter()).toBe("sql");
						expect(ctrl.sectionFilter()).toBe("operators");

						// 3. Mid-flight describeReferenceEntry started before a full reset MUST abort without sending stale didClose
						const origWait = session.waitReady;
						const origReq = session.request;
						const origNotif = session.client.notify;
						const sentNotifs: string[] = [];
						let resolveHover!: (v: any) => void;
						try {
							setState((s) => {
								s.lsp = { state: "running", message: "" };
							});
							flush();
							(session as any).waitReady = async () => {};
							(session.client as any).notify = (method: string) => sentNotifs.push(method);
							(session as any).request = () => new Promise((r) => (resolveHover = r));
							const pendingDesc = describeReferenceEntry(sqlEntry, "/ws/primaryA", () => 2);
							await Bun.sleep(5);
							pushEvent("workspaceChanged", { workspace: wsBA, reason: "reset" });
							await Bun.sleep(20);
							resolveHover({ contents: { kind: "markdown", value: "**STALE HOVER**" } });
							const result = await pendingDesc;
							// Must return fallback (not stale hover from previous workspace) and send ZERO didClose!
							expect(result).not.toContain("STALE HOVER");
							expect(sentNotifs.includes("textDocument/didClose")).toBe(false);
						} finally {
							(session as any).waitReady = origWait;
							(session as any).request = origReq;
							(session.client as any).notify = origNotif;
						}
					} finally {
						dispose();
					}
					// 4. After dispose, subsequent full reset must not throw or leak listeners
					pushEvent("workspaceChanged", { workspace: null, reason: "reset" });
					await Bun.sleep(15);
					flush();
				},
			);
		});
		expect(diags).toEqual([]);
	});

	test("C2-2: facts.ts short-circuits epoch 0, retries reactively after session.open(model), and discards language-switched or epoch-stale answers [REQ-16] [REQ-17] [CTR-09] [STATE-08] [ERR-08]", async () => {
		const origLex = session.lexicalTokens;
		const origNames = session.nameTokens;
		let lexCalls = 0;
		let nameCalls = 0;

		try {
			// 1. Offline epoch === 0 MUST short-circuit without calling session.lexicalTokens / nameTokens
			(session as any).lexicalTokens = async () => {
				lexCalls++;
				return null;
			};
			(session as any).nameTokens = async () => {
				nameCalls++;
				return null;
			};
			const offlineModel = makeFakeModel("/ws/app/Offline.ssl", "/* comment;\nA := 1;", "ssl");
			expect(lspReadyEpoch()).toBe(0);
			expect(await sslFacts(offlineModel as any)).toEqual(NO_FACTS);
			expect(lexCalls).toBe(0);
			expect(nameCalls).toBe(0);

			// 2. Start live LSP session -> pre-didOpen null MUST NOT poison the cache and retries reactively once didOpen runs!
			const live = await startLiveSessionForTest({
				experimental: { ssl: { lexicalTokens: 1 } },
				semanticTokensProvider: { legend: { tokenTypes: ["variable"], tokenModifiers: ["declaration"] } },
			});
			try {
				const origHasOpen = session.hasOpen;
				let opened = false;
				(session as any).hasOpen = () => opened;
				(session as any).lexicalTokens = async () => {
					lexCalls++;
					return opened
						? [{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 12 } } }]
						: null;
				};
				(session as any).nameTokens = async () => {
					nameCalls++;
					return opened ? [{ line: 1, character: 0, length: 6, type: "variable", modifiers: ["declaration"] }] : null;
				};
				try {
					const raceModel = makeFakeModel("/ws/app/Race.ssl", "/* comment;\nORDERS := 1;", "ssl");
					// First call before didOpen completes -> returns NO_FACTS
					expect(await sslFacts(raceModel as any)).toEqual(NO_FACTS);
					expect(lexCalls).toBe(1);
					// Once didOpen completes -> subsequent sslFacts() MUST retry and return real facts!
					opened = true;
					const retryFacts = await sslFacts(raceModel as any);
					expect(lexCalls).toBe(2);
					expect(retryFacts.lexical).toHaveLength(1);
					expect(retryFacts.names).toHaveLength(1);
				} finally {
					(session as any).hasOpen = origHasOpen;
				}

				// 2b. Real session.track(model) -> open(model) bumps lspDocOpenEpoch so reactive sslFactsNow upgrades automatically!
				const seenOpenUpgrade: any[] = [];
				const trackedModel = makeFakeModel("/ws/app/TrackedUpgrade.ssl", "/* comment;\nITEM := 1;", "ssl");
				(session as any).lexicalTokens = async (m: any) =>
					session.hasOpen(m)
						? [{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 11 } } }]
						: null;
				(session as any).nameTokens = async (m: any) =>
					session.hasOpen(m) ? [{ line: 1, character: 0, length: 4, type: "variable", modifiers: ["declaration"] }] : null;
				const disposeTrack = createRoot((d) => {
					createEffect(
						() => sslFactsNow(trackedModel as any),
						(v) => {
							seenOpenUpgrade.push(v);
						},
					);
					return d;
				});
				try {
					flush();
					// Not opened yet -> returns undefined, resolves null without poisoning
					await Bun.sleep(10);
					flush();
					expect(seenOpenUpgrade.some((v) => v?.lexical?.length === 1)).toBe(false);
					// Now session.track(model) asynchronously runs session.open(model) -> bumps lspDocOpenEpoch -> auto-upgrades!
					session.track(trackedModel as any);
					await Bun.sleep(20);
					flush();
					expect(seenOpenUpgrade[seenOpenUpgrade.length - 1]?.lexical).toHaveLength(1);
					expect(seenOpenUpgrade[seenOpenUpgrade.length - 1]?.names).toHaveLength(1);
				} finally {
					disposeTrack();
					session.untrack(trackedModel as any);
				}

				// 3. Mid-flight language toggle (ssl -> sql on .ds) inside searchableText MUST NOT use stale SSL language
				let resolveLex!: (v: any) => void;
				(session as any).lexicalTokens = () => new Promise((r) => (resolveLex = r));
				(session as any).nameTokens = async () => [];
				const dsModel = makeFakeModel("/ws/app/Orders.ds", "select ID -- OLD_TBL\nfrom ORDERS", "ssl");
				const pending = searchableText(dsModel as any);
				dsModel.setLanguageId("sql");
				resolveLex([]);
				const plainSql = await pending;
				expect(plainSql).not.toContain("OLD_TBL");
				expect(plainSql).toContain("from ORDERS");
				expect(await sslFacts(dsModel as any)).toEqual(NO_FACTS);

				// 4. Mid-flight LSP reset (epoch changes 1 -> 0) discards stale sslFacts answer
				let resolveEpochLex!: (v: any) => void;
				(session as any).lexicalTokens = () => new Promise((r) => (resolveEpochLex = r));
				(session as any).nameTokens = async () => [];
				const epochModel = makeFakeModel("/ws/app/EpochRace.ssl", "/* c;\nX := 1;", "ssl");
				const pendingEpoch = sslFacts(epochModel as any);
				session.reset();
				flush();
				resolveEpochLex([{ kind: "comment", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } }]);
				expect(await pendingEpoch).toEqual(NO_FACTS);
			} finally {
				live.restore();
			}
		} finally {
			(session as any).lexicalTokens = origLex;
			(session as any).nameTokens = origNames;
		}
	});

	test("C2-3: .ref-sec-head-wrap hides .ref-count on hover/focus-within and onTreeKeyDown navigates cleanly from sibling .ref-sec-web [CTR-12] [REQ-04] [REQ-09]", async () => {
		const css = readSrc("src/view/style.css");
		expect(css).toMatch(/\.ref-sec-head-wrap:hover\s+\.ref-count[\s\S]*?\.ref-sec-head-wrap:focus-within\s+\.ref-count\s*\{[^}]*(visibility:\s*hidden|opacity:\s*0)/);

		// Behavioral keyboard test from .ref-sec-web sibling button inside .ref-sec-head-wrap
		const focusedRows: string[] = [];
		const makeFakeRow = (rowKey: string) => ({
			dataset: { row: rowKey },
			isConnected: true,
			focus: () => focusedRows.push(rowKey),
			scrollIntoView: () => {},
			closest: (sel: string) => (sel === "[data-row]" ? undefined : null),
		});
		const secGuidesRow = makeFakeRow("sec:guides");
		const guideRow0 = makeFakeRow("guide:getting-started");
		const secWebBtn = {
			closest: (sel: string) => {
				if (sel === "[data-row]") return null;
				if (sel === ".ref-sec-head-wrap") return { querySelector: (q: string) => (q === "[data-row]" ? secGuidesRow : null) };
				return null;
			},
		};
		expect(resolveTreeRowElement(secWebBtn as any)).toBe(secGuidesRow as any);

		const fakeTree = {
			isConnected: true,
			querySelectorAll: () => [secGuidesRow, guideRow0] as any,
		};
		let ctrl!: ReturnType<typeof createReferencePanelState>;
		const dispose = createRoot((d) => {
			ctrl = createReferencePanelState({ treeEl: () => fakeTree });
			return d;
		});
		try {
			flush();
			// Expand Guides so ArrowDown from sec:guides (.ref-sec-web) steps into the first guide row
			ctrl.toggleSection("guides");
			flush();
			const visible = ctrl.visibleTreeItems();
			expect(visible[0]?.key).toBe("sec:guides");
			expect(visible.length).toBeGreaterThan(1);
			const nextGuideKey = visible[1]!.key;
			guideRow0.dataset.row = nextGuideKey;

			let arrowPrevented = false;
			ctrl.onTreeKeyDown({
				key: "ArrowDown",
				target: secWebBtn,
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				preventDefault: () => {
					arrowPrevented = true;
				},
			} as any);
			flush();
			expect(arrowPrevented).toBe(true);
			expect(focusedRows).toEqual([nextGuideKey]);
			expect(ctrl.activeTreeKey()).toBe(nextGuideKey);

			// Enter on .ref-sec-web MUST NOT be intercepted by tree navigation so the link button itself fires
			let enterPrevented = false;
			ctrl.onTreeKeyDown({
				key: "Enter",
				target: secWebBtn,
				ctrlKey: false,
				metaKey: false,
				altKey: false,
				preventDefault: () => {
					enterPrevented = true;
				},
			} as any);
			expect(enterPrevented).toBe(false);
		} finally {
			dispose();
		}
	});

	test("C2-4: session.scratchLexical preserves uppercase compound .DS.TXT and .SSL.TXT extensions [REQ-16] [CTR-03] [CTR-08]", async () => {
		const live = await startLiveSessionForTest({ experimental: { ssl: { lexicalTokens: 1 } } });
		try {
			const origReq = session.client.request;
			(session.client as any).request = async (method: string, params: any) => {
				live.sent.push({ method, params });
				if (method === "ssl/lexicalTokens") return { tokens: [] };
				return null;
			};
			try {
				await searchableFileText("select ID -- OLD_TBL\nfrom ORDERS", "/ws/app/Query.DS.TXT");
				await searchableFileText("/* note;\nA := 1;", "/ws/app/Script.SSL.TXT");
			} finally {
				(session.client as any).request = origReq;
			}
			const opens = live.sent
				.filter((m) => m.method === "textDocument/didOpen")
				.map((m) => String(m.params?.textDocument?.uri ?? ""));
			expect(opens.some((u) => /\.ds\.txt$/i.test(u))).toBe(true);
			expect(opens.some((u) => /\.ssl\.txt$/i.test(u))).toBe(true);
		} finally {
			live.restore();
		}
	});

	test("C2-5: Reference closeDetail(true) and Markdown Read Assist lifecycle cancel focus/rAF cleanly on disposal with zero Solid 2 dev warnings [REQ-09] [REQ-11] [STATE-03] [STATE-06]", async () => {
		const sampleEntry = buildReferenceEntries([{ label: "AAdd", kind: 3, detail: "AAdd(a, v)" }])[0]!;
		const diags = await captureSolidDiagnostics(async () => {
			// Part A: Reference closeDetail(true) disposed before microtask runs -> zero focus calls!
			let filterFocused = 0;
			let treeFocused = 0;
			const connectedFilter = { isConnected: true, focus: () => filterFocused++ };
			const connectedTree = {
				isConnected: true,
				querySelectorAll: () => [{ dataset: { row: `entry:${sampleEntry.key}` }, isConnected: true, focus: () => treeFocused++ }] as any,
			};
			let ctrl!: ReturnType<typeof createReferencePanelState>;
			const disposeRef = createRoot((d) => {
				ctrl = createReferencePanelState({ treeEl: () => connectedTree, filterEl: () => connectedFilter });
				return d;
			});
			flush();
			ctrl.setOpen(sampleEntry);
			flush();
			ctrl.closeDetail(true);
			// Unmount BEFORE queued microtask runs!
			disposeRef();
			await Promise.resolve();
			await Promise.resolve();
			expect(treeFocused).toBe(0);
			expect(filterFocused).toBe(0);

			// Part A2: Mounted Reference with detached filterEl (isConnected: false) never focuses detached input
			const detachedFilter = { isConnected: false, focus: () => filterFocused++ };
			const emptyTree = { isConnected: false, querySelectorAll: () => [] as any };
			let ctrl2!: ReturnType<typeof createReferencePanelState>;
			const disposeRef2 = createRoot((d) => {
				ctrl2 = createReferencePanelState({ treeEl: () => emptyTree, filterEl: () => detachedFilter });
				return d;
			});
			try {
				flush();
				ctrl2.setOpen(sampleEntry);
				flush();
				ctrl2.closeDetail(true);
				await Promise.resolve();
				await Promise.resolve();
				expect(filterFocused).toBe(0);
			} finally {
				disposeRef2();
			}

			// Part B: Markdown Read Assist lifecycle (onFocusOut microtask + overlay + toggle + disposal)
			const prevRaf = globalThis.requestAnimationFrame;
			const prevCaf = globalThis.cancelAnimationFrame;
			let nextRafId = 1;
			const queuedRafs = new Map<number, FrameRequestCallback>();
			let rafScheduledCount = 0;
			let rafCancelledCount = 0;
			(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
				const id = nextRafId++;
				rafScheduledCount++;
				queuedRafs.set(id, cb);
				return id;
			};
			(globalThis as any).cancelAnimationFrame = (id: number) => {
				if (queuedRafs.delete(id)) rafCancelledCount++;
			};

			try {
				let applyCount = 0;
				let clearCount = 0;
				const [isRead, setIsRead] = createSignal(false);
				const [enabled, setEnabled] = createSignal(true);
				const [overlay, setOverlay] = createSignal(false);
				let ra!: ReturnType<typeof createReadAssistLifecycle>;
				const disposeRa = createRoot((d) => {
					ra = createReadAssistLifecycle({
						isRead,
						enabled,
						overlay,
						apply: () => applyCount++,
						clearDom: () => clearCount++,
					});
					return d;
				});
				flush();
				expect(queuedRafs.size).toBe(1);
				// Run scheduled rAF -> applies Read Assist cleanly
				for (const [id, cb] of [...queuedRafs.entries()]) {
					queuedRafs.delete(id);
					cb(0);
				}
				expect(applyCount).toBe(1);

				// Opening lightbox / mermaidBox clears immediately & cancels pending rAF
				ra.scheduleReadAssist();
				expect(queuedRafs.size).toBe(1);
				setOverlay(true);
				flush();
				expect(queuedRafs.size).toBe(0);
				expect(rafCancelledCount).toBeGreaterThanOrEqual(1);
				expect(clearCount).toBeGreaterThanOrEqual(1);

				// Closing overlay & toggling setting off clears immediately
				setOverlay(false);
				flush();
				expect(queuedRafs.size).toBe(1);
				setEnabled(false);
				flush();
				expect(queuedRafs.size).toBe(0);
				setEnabled(true);
				setIsRead(true);
				flush();
				expect(queuedRafs.size).toBe(1);

				// Critical C2-5 race: onFocusOut calls scheduleReadAssistDeferred(), then tab unmounts BEFORE microtask!
				const rafsBeforeDispose = rafScheduledCount;
				ra.scheduleReadAssistDeferred();
				disposeRa();
				expect(ra.isDisposed()).toBe(true);
				expect(queuedRafs.size).toBe(0);
				await Promise.resolve();
				await Promise.resolve();
				// Zero new rAFs may be scheduled after disposal!
				expect(rafScheduledCount).toBe(rafsBeforeDispose);
				expect(queuedRafs.size).toBe(0);
			} finally {
				(globalThis as any).requestAnimationFrame = prevRaf;
				(globalThis as any).cancelAnimationFrame = prevCaf;
			}
		});
		expect(diags).toEqual([]);
	});

	test("C2-6: insertReferenceText blocks nested-RO subfolder inside writable Primary, Primary at index 1+ with RO sibling, stale live.path, and mismatched Monaco model; activeReadOnly tracks state.kindVersion [REQ-06] [CTR-05] [ERR-04]", () => {
		// Multi-root with RO sibling at index 0, writable Primary at index 1, and nested-RO subfolder inside Primary
		setWorkspace({
			root: "/ws/primary",
			name: "multi",
			folders: [
				{ path: "/ws/ro-lib", name: "ro-lib", primary: false, readOnly: true },
				{ path: "/ws/primary", name: "primary", primary: true, readOnly: false },
				{ path: "/ws/primary/frozen", name: "frozen", primary: false, readOnly: true },
			],
		});

		// 1. Nested-RO file inside writable Primary -> blocked fail-closed!
		const nestedRo = "/ws/primary/frozen/Locked.ssl";
		const nestedModel = makeFakeModel(nestedRo, ":DECLARE x;");
		const nestedMonaco = makeFakeMonaco(nestedModel, true);
		editors[0] = nestedMonaco.editor;
		documents.set(nestedRo, { path: nestedRo, model: nestedModel as any, language: "ssl", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [nestedRo];
			s.groups[0]!.active = nestedRo;
		});
		flush();
		expect(insertReferenceText("SQLExecute")).toBe(false);
		expect(nestedMonaco.typed).toEqual([]);

		// 1b. activeReadOnly() tracks state.kindVersion when a nested-RO doc flips binary -> text without changing activePath
		let ctrl!: ReturnType<typeof createReferencePanelState>;
		const dispose = createRoot((d) => {
			ctrl = createReferencePanelState();
			return d;
		});
		try {
			flush();
			expect(ctrl.activeReadOnly()).toBe(true);
			documents.set(nestedRo, { path: nestedRo, model: nestedModel as any, binary: { size: 12 }, language: "ssl", eol: "\n" } as any);
			setState((s) => {
				s.kindVersion++;
			});
			flush();
			expect(ctrl.activeReadOnly()).toBe(false);
			documents.set(nestedRo, { path: nestedRo, model: nestedModel as any, language: "ssl", eol: "\n" } as any);
			setState((s) => {
				s.kindVersion++;
			});
			flush();
			expect(ctrl.activeReadOnly()).toBe(true);
		} finally {
			dispose();
		}

		// 2. Writable Primary file, but stale activeLiveEditor still points at a DIFFERENT (or RO) file -> blocked!
		const rwMd = "/ws/primary/docs/Guide.md";
		const rwMdModel = makeFakeModel(rwMd, "# Guide", "markdown");
		documents.set(rwMd, { path: rwMd, model: rwMdModel as any, language: "markdown", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [rwMd];
			s.groups[0]!.active = rwMd;
		});
		flush();
		const staleLiveInserted: string[] = [];
		registerLiveEditor(0, { path: "/ws/primary/docs/Other.md", insertText: (t: string) => staleLiveInserted.push(t) } as any);
		expect(insertReferenceText("AAdd")).toBe(false);
		expect(staleLiveInserted).toEqual([]);
		registerLiveEditor(0, undefined);

		// 3. Writable Primary file, but Monaco editor still holds a DIFFERENT (mismatched) model -> blocked!
		const rwSsl = "/ws/primary/src/Work.ssl";
		const rwModel = makeFakeModel(rwSsl, "");
		const mismatchedMonaco = makeFakeMonaco(nestedModel, true);
		editors[0] = mismatchedMonaco.editor;
		documents.set(rwSsl, { path: rwSsl, model: rwModel as any, language: "ssl", eol: "\n" } as any);
		setState((s) => {
			s.groups[0]!.tabs = [rwSsl];
			s.groups[0]!.active = rwSsl;
		});
		flush();
		expect(insertReferenceText("SQLExecute")).toBe(false);
		expect(mismatchedMonaco.typed).toEqual([]);
	});

	test("C2-7: colourCode clears data-coloured stamp when element disconnects mid-await so reconnect re-colours cleanly; cmCodeHighlight bumps requestSeq when missing is empty [REQ-15] [STATE-07]", async () => {
		let resolveColor!: (html: string) => void;
		colorizeHandler = () => new Promise<string>((r) => (resolveColor = r));
		const codeEl: any = {
			classList: ["language-ssl"],
			dataset: {},
			textContent: ":RETURN .T.;\n",
			innerHTML: "",
			isConnected: true,
		};
		const root: any = { querySelectorAll: () => [codeEl] };
		const firstRun = colourCode(root);
		// Disconnect while colorize is in flight
		codeEl.isConnected = false;
		resolveColor('<span><span class="mtk1">:RETURN .T.;</span></span>');
		await firstRun;
		expect(codeEl.innerHTML).toBe("");
		expect(codeEl.dataset.coloured).toBeUndefined();

		// Reconnect at same themeVer -> next colourCode MUST colour it!
		codeEl.isConnected = true;
		colorizeHandler = async () => '<span><span class="mtk2">:RETURN .T.;</span></span>';
		await colourCode(root);
		expect(codeEl.innerHTML).toContain("mtk2");
		expect(codeEl.dataset.coloured).toBe(`ssl@${currentThemeVersion()}`);

		// Verify cmCodeHighlight cancels in-flight requestSeq when missing.length === 0
		const cmHl = readSrc("src/view/editor/cmCodeHighlight.ts");
		expect(cmHl).toMatch(/if \(missing\.length\) \{[\s\S]*?\} else \{\s*this\.requestSeq\+\+;/);
	});

	test("C2-8: describeElement short-circuits empty/whitespace names with zero LSP traffic [REQ-08] [ERR-05]", async () => {
		let calls = 0;
		const origWait = session.waitReady;
		const origReq = session.request;
		const origNotif = session.client.notify;
		try {
			(session as any).waitReady = async () => {
				calls++;
			};
			(session as any).request = async () => {
				calls++;
				return { contents: "unexpected" };
			};
			(session.client as any).notify = () => {
				calls++;
			};
			expect(await describeElement("", "/ws/app")).toBe("");
			expect(await describeElement("   \t\n ", "/ws/app")).toBe("");
			expect(calls).toBe(0);
		} finally {
			(session as any).waitReady = origWait;
			(session as any).request = origReq;
			(session.client as any).notify = origNotif;
		}
	});
});
