// Deterministic view-layer, Solid 2.0.3 mount, Read-Only lock, LSP silence/facts,
// code-token LRU cache, server copy, and source-invariant assurance tests for
// Reference Panel & Read Assist (docs/features/reference-panel-and-read-assist.md).
// Strictly saves & restores all globalThis shims, localStorage, state, editors,
// and documents in afterAll for cross-OS CI isolation.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEffect, createMemo, createRoot, createSignal, flush } from "solid-js";
import { NO_FACTS } from "../src/shared/lexicalTokens";
import { generateOklchTheme } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";

const REPO_ROOT = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// --- Save original globals for clean afterAll restoration ---
const hadWindow = "window" in globalThis;
const origWindow = (globalThis as any).window;
const hadDocument = "document" in globalThis;
const origDocument = (globalThis as any).document;
const hadSelf = "self" in globalThis;
const origSelf = (globalThis as any).self;
const hadLocalStorage = "localStorage" in globalThis;
const origLocalStorage = (globalThis as any).localStorage;
const hadRaf = "requestAnimationFrame" in globalThis;
const origRaf = (globalThis as any).requestAnimationFrame;
const hadCaf = "cancelAnimationFrame" in globalThis;
const origCaf = (globalThis as any).cancelAnimationFrame;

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

const { documents, setState, state } = await import("../src/view/state");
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
	restoreFocusAfterDetailClose,
	shouldCloseReferenceDetailOnPanelKey,
	shouldCloseReferenceScratch,
} = await import("../src/view/panels/Reference");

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
	let ver = 1;
	let disposed = false;
	return {
		uri: makeUri("file", fsPath),
		getValue: () => val,
		setValue: (next: string) => {
			val = next;
			ver++;
		},
		getLanguageId: () => lang,
		getVersionId: () => ver,
		isDisposed: () => disposed,
		dispose: () => {
			disposed = true;
		},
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
		s.settings = { ...DEFAULT_SETTINGS };
	});
	flush();
}

afterEach(() => {
	closeReview();
	registerLiveEditor(0, undefined);
	documents.clear();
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
	delete editors[0];
	if (hadWindow) (globalThis as any).window = origWindow;
	else delete (globalThis as any).window;
	if (hadDocument) (globalThis as any).document = origDocument;
	else delete (globalThis as any).document;
	if (hadSelf) (globalThis as any).self = origSelf;
	else delete (globalThis as any).self;
	if (hadLocalStorage) (globalThis as any).localStorage = origLocalStorage;
	else delete (globalThis as any).localStorage;
	if (hadRaf) (globalThis as any).requestAnimationFrame = origRaf;
	else delete (globalThis as any).requestAnimationFrame;
	if (hadCaf) (globalThis as any).cancelAnimationFrame = origCaf;
	else delete (globalThis as any).cancelAnimationFrame;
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

	test("real Solid 2.0.3 createRoot mount of Reference() runs cleanly across WS & LSP transitions with zero TDZ or untracked-read errors [REQ-04] [STATE-01] [STATE-03] [STATE-04] [B7]", () => {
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
			(session as any).lexicalTokens = origLex;
			(session as any).nameTokens = origNames;
			(session as any).scratchLexical = origScratch;
		}
	});

	test("W1: sslFactsNow triggers Solid reactivity on deferred arrival; mid-flight model edit discards stale answer & falls back to grammar [REQ-17] [CTR-09] [STATE-08] [ERR-08]", async () => {
		const origLex = session.lexicalTokens;
		const origNames = session.nameTokens;
		let dispose!: () => void;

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
		expect(mdLive).toContain("overlay: Boolean(lightbox() || mermaidBox())");
		expect(mdLive).toContain("else if (!assistFrame) assistFrame = requestAnimationFrame(applyReadAssist);");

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
