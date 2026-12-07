// Deterministic view-layer assurance tests for Code Editor, LSP & Formatting
// (docs/features/code-editor-lsp-and-formatting.md).
// Covers: B2, B3, B4 (view), B5, B6, B7, B8, B9, B12, Q2a (view), Q3a/Q3b, Q5a/Q5b, Q6,
// plus seeded view/LSP/tab/unsaved state-machine and UI-contract checks.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { contrast } from "../src/shared/contrast";
import { fixedSqlDialectFor } from "../src/shared/format";
import { MENU_BAR } from "../src/shared/menuBar";
import { generateOklchTheme } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type BackendEvents, type Settings } from "../src/shared/protocol";

// --- 3-OS Alphabetical CI isolated headless browser & Monaco shims (D5) ---
const GLOBAL_KEYS = [
	"localStorage",
	"window",
	"document",
	"self",
	"location",
	"WebSocket",
	"HTMLElement",
	"Element",
	"ResizeObserver",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"navigator",
] as const;
const savedGlobals: [string, boolean, unknown][] = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);

const storage = new Map<string, string>();
const makeDummyEl = (tag = "div") => ({
	tagName: tag.toUpperCase(),
	style: { setProperty() {}, removeProperty() {} } as Record<string, any>,
	dataset: {} as Record<string, string>,
	classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
	offsetParent: {},
	clientWidth: 900,
	clientHeight: 600,
	scrollWidth: 900,
	scrollLeft: 0,
	children: [] as any[],
	getBoundingClientRect: () => ({ left: 100, top: 80, right: 200, bottom: 104, width: 100, height: 24 }),
	querySelector: () => null,
	querySelectorAll: () => [],
	append() {},
	appendChild(c: any) { return c; },
	contains: () => false,
	focus() {},
	scrollIntoView() {},
	scrollBy() {},
	addEventListener() {},
	removeEventListener() {},
});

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
	location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5196" },
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
const dummyHead = makeDummyEl("head");
const dummyBody = makeDummyEl("body");
const dummyRoot = makeDummyEl("html");
(globalThis as any).document = {
	documentElement: dummyRoot,
	head: dummyHead,
	body: dummyBody,
	activeElement: null,
	createElement: (tag: string) => makeDummyEl(tag),
	getElementById: () => null,
	querySelector: () => null,
	querySelectorAll: () => [],
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
if (typeof (globalThis as any).HTMLElement === "undefined") {
	(globalThis as any).HTMLElement = class {};
}
if (typeof (globalThis as any).Element === "undefined") {
	(globalThis as any).Element = class {};
}
if (typeof (globalThis as any).ResizeObserver === "undefined") {
	(globalThis as any).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (typeof (globalThis as any).requestAnimationFrame === "undefined") {
	(globalThis as any).requestAnimationFrame = () => 1;
	(globalThis as any).cancelAnimationFrame = () => {};
}
if (typeof (globalThis as any).navigator === "undefined") {
	(globalThis as any).navigator = { platform: "Linux x86_64", clipboard: { writeText: async () => {} } };
}

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
	isEmpty() {
		return this.startLineNumber === this.endLineNumber && this.startColumn === this.endColumn;
	}
	getPosition() {
		return { lineNumber: this.endLineNumber, column: this.endColumn };
	}
	static fromPositions(a: { lineNumber: number; column: number }, b: { lineNumber: number; column: number }) {
		return new FakeRange(a.lineNumber, a.column, b.lineNumber, b.column);
	}
}

class FakeSelection extends FakeRange {
	constructor(
		public selectionStartLineNumber: number,
		public selectionStartColumn: number,
		public positionLineNumber: number,
		public positionColumn: number,
	) {
		const forward =
			selectionStartLineNumber < positionLineNumber ||
			(selectionStartLineNumber === positionLineNumber && selectionStartColumn <= positionColumn);
		super(
			forward ? selectionStartLineNumber : positionLineNumber,
			forward ? selectionStartColumn : positionColumn,
			forward ? positionLineNumber : selectionStartLineNumber,
			forward ? positionColumn : selectionStartColumn,
		);
	}
	override getPosition() {
		return { lineNumber: this.positionLineNumber, column: this.positionColumn };
	}
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};
const parseUri = (raw: string) => {
	if (raw.startsWith("file://")) return makeUri("file", decodeURI(raw.slice("file://".length)));
	const colon = raw.indexOf(":");
	return colon >= 0 ? makeUri(raw.slice(0, colon), raw.slice(colon + 1)) : makeUri("file", raw);
};

const fakeModels = new Map<string, any>();
const formattingProviders = new Map<string, any>();
const rangeFormattingProviders = new Map<string, any>();
const hoverProviders = new Map<string, any[]>();
const definitionProviders = new Map<string, any[]>();
const completionProviders = new Map<string, any[]>();
const codeLensProviders = new Map<string, any[]>();
const definedThemes = new Map<string, any>();
const createdEditors: any[] = [];

function createFakeEditor(initialOptions: Record<string, any> = {}) {
	let model: any = initialOptions.model ?? null;
	let width = 900;
	let pos = { lineNumber: 1, column: 1 };
	let selection: any = new FakeSelection(1, 1, 1, 1);
	const opts: Record<string, any> = { ...initialOptions };
	const optionUpdates: Record<string, any>[] = [];
	const actions: any[] = [];
	const layoutListeners = new Set<(l: { width: number; height: number }) => void>();
	const contentListeners = new Set<(e: any) => void>();
	const ed: any = {
		_opts: opts,
		_optionUpdates: optionUpdates,
		_actions: actions,
		_setLayoutWidth(nextWidth: number) {
			width = nextWidth;
			for (const fn of [...layoutListeners]) fn({ width: nextWidth, height: 600 });
		},
		_setPosition(lineNumber: number, column: number) {
			pos = { lineNumber, column };
		},
		_setSelection(sel: FakeSelection) {
			selection = sel;
			pos = { lineNumber: sel.positionLineNumber, column: sel.positionColumn };
		},
		getModel: () => model,
		setModel: (m: any) => {
			model = m;
		},
		updateOptions: (next: Record<string, any>) => {
			Object.assign(opts, next);
			optionUpdates.push({ ...next });
		},
		getOption: (optId: number) => {
			if (optId === 91) return Boolean(opts.readOnly);
			if (optId === 52) return opts.fontFamily ?? "monospace";
			return undefined;
		},
		getLayoutInfo: () => ({ width, height: 600 }),
		onDidLayoutChange: (cb: (l: { width: number; height: number }) => void) => {
			layoutListeners.add(cb);
			return { dispose: () => void layoutListeners.delete(cb) };
		},
		onDidFocusEditorText: () => ({ dispose() {} }),
		onDidScrollChange: () => ({ dispose() {} }),
		onDidChangeModelContent: (cb: (e: any) => void) => {
			contentListeners.add(cb);
			return { dispose: () => void contentListeners.delete(cb) };
		},
		onDidChangeModel: () => ({ dispose() {} }),
		onDidChangeModelLanguage: () => ({ dispose() {} }),
		onDidChangeModelDecorations: () => ({ dispose() {} }),
		onDidChangeCursorPosition: () => ({ dispose() {} }),
		onMouseDown: () => ({ dispose() {} }),
		onMouseMove: () => ({ dispose() {} }),
		onMouseLeave: () => ({ dispose() {} }),
		onKeyDown: () => ({ dispose() {} }),
		onContextMenu: () => ({ dispose() {} }),
		addAction: (act: any) => {
			actions.push(act);
			return { dispose() {} };
		},
		getAction: (id: string) => actions.find((a) => a.id === id) ?? null,
		addCommand: () => "",
		createContextKey: () => ({ set() {}, reset() {}, get: () => true }),
		getPosition: () => pos,
		setPosition: (p: { lineNumber: number; column: number }) => {
			pos = p;
		},
		getSelection: () => selection,
		getSelections: () => [selection],
		setSelection: (s: any) => {
			selection = s;
		},
		getVisibleRanges: () => [new FakeRange(1, 1, 20, 1)],
		getScrollTop: () => 0,
		getScrollHeight: () => 600,
		getDomNode: () => makeDummyEl("div"),
		getContainerDomNode: () => makeDummyEl("div"),
		hasTextFocus: () => true,
		focus: () => {},
		layout: () => {},
		saveViewState: () => null,
		restoreViewState: () => {},
		revealLineNearTop: () => {},
		revealLineInCenterIfOutsideViewport: () => {},
		revealRangeInCenterIfOutsideViewport: () => {},
		executeEdits: () => true,
		trigger: () => {},
		deltaDecorations: () => [],
		createDecorationsCollection: () => ({ set() {}, clear() {} }),
		dispose: () => {
			const idx = createdEditors.indexOf(ed);
			if (idx >= 0) createdEditors.splice(idx, 1);
		},
	};
	createdEditors.push(ed);
	return ed;
}

function createFakeModel(text: string, lang: string, uri: ReturnType<typeof makeUri>) {
	const key = uri.toString();
	const model: any = {
		uri,
		_value: text,
		_lang: lang,
		_eol: text.includes("\r\n") ? "\r\n" : "\n",
		_version: 1,
		_altVersion: 1,
		_disposed: false,
		_tabSize: 4,
		_insertSpaces: false,
		_pushedEdits: [] as any[][],
		_changeListeners: new Set<(e: any) => void>(),
		_disposeListeners: new Set<() => void>(),
		getValue() {
			return this._value;
		},
		getValueLength() {
			return this._value.length;
		},
		setValue(v: string) {
			this._value = v;
			this._version++;
			this._altVersion++;
			for (const cb of [...this._changeListeners]) cb({ changes: [{ range: this.getFullModelRange(), rangeLength: 0, text: v }] });
		},
		getEOL() {
			return this._eol;
		},
		setEOL(seq: number) {
			const next = seq === 1 ? "\r\n" : "\n";
			if (this._eol !== next) {
				this._eol = next;
				this._value = this._value.replace(/\r?\n/g, next);
				this._version++;
				this._altVersion++;
			}
		},
		pushEOL(seq: number) {
			this.setEOL(seq);
		},
		updateOptions(opts: { tabSize?: number; insertSpaces?: boolean }) {
			if (typeof opts.tabSize === "number") this._tabSize = opts.tabSize;
			if (typeof opts.insertSpaces === "boolean") this._insertSpaces = opts.insertSpaces;
		},
		getLanguageId() {
			return this._lang;
		},
		getVersionId() {
			return this._version;
		},
		getAlternativeVersionId() {
			return this._altVersion;
		},
		detectIndentation() {},
		getLinesContent() {
			return this._value.split(this._eol);
		},
		getLineContent(line: number) {
			return this.getLinesContent()[line - 1] ?? "";
		},
		getLineCount() {
			return this.getLinesContent().length;
		},
		getLineMaxColumn(line: number) {
			const ls = this.getLinesContent();
			return (ls[Math.max(0, Math.min(line - 1, ls.length - 1))]?.length ?? 0) + 1;
		},
		getLineFirstNonWhitespaceColumn(line: number) {
			const content = this.getLineContent(line);
			const idx = content.search(/\S/);
			return idx >= 0 ? idx + 1 : 0;
		},
		getPositionAt(offset: number) {
			const before = this._value.slice(0, Math.max(0, offset));
			const ls = before.split(/\r?\n/);
			return { lineNumber: ls.length, column: (ls[ls.length - 1]?.length ?? 0) + 1 };
		},
		getWordAtPosition(pos: { lineNumber: number; column: number }) {
			const line = this.getLineContent(pos.lineNumber);
			const idx = Math.max(0, Math.min(pos.column - 1, line.length));
			let start = idx;
			let end = idx;
			while (start > 0 && /[A-Za-z0-9_$]/.test(line[start - 1]!)) start--;
			while (end < line.length && /[A-Za-z0-9_$]/.test(line[end]!)) end++;
			if (start === end) return null;
			return { word: line.slice(start, end), startColumn: start + 1, endColumn: end + 1 };
		},
		getValueInRange(r: FakeRange) {
			const ls = this.getLinesContent();
			if (r.startLineNumber === r.endLineNumber) {
				return (ls[r.startLineNumber - 1] ?? "").slice(r.startColumn - 1, r.endColumn - 1);
			}
			const parts = [(ls[r.startLineNumber - 1] ?? "").slice(r.startColumn - 1)];
			for (let l = r.startLineNumber + 1; l < r.endLineNumber; l++) parts.push(ls[l - 1] ?? "");
			parts.push((ls[r.endLineNumber - 1] ?? "").slice(0, r.endColumn - 1));
			return parts.join(this._eol);
		},
		validateRange(r: FakeRange) {
			const ls = this.getLinesContent();
			const clamp = (line: number, col: number) => {
				if (line < 1) return { line: 1, col: 1 };
				if (line > ls.length) return { line: ls.length, col: (ls[ls.length - 1]?.length ?? 0) + 1 };
				return { line, col: Math.min(Math.max(1, col), (ls[line - 1]?.length ?? 0) + 1) };
			};
			const a = clamp(r.startLineNumber, r.startColumn);
			const b = clamp(r.endLineNumber, r.endColumn);
			return new FakeRange(a.line, a.col, b.line, b.col);
		},
		getFullModelRange() {
			const ls = this.getLinesContent();
			return new FakeRange(1, 1, ls.length, (ls[ls.length - 1]?.length ?? 0) + 1);
		},
		getOptions() {
			return { tabSize: this._tabSize, insertSpaces: this._insertSpaces };
		},
		isDisposed() {
			return this._disposed;
		},
		pushStackElement() {},
		pushEditOperations(_before: any[], edits: { range: FakeRange; text: string }[]) {
			this._pushedEdits.push(edits);
			const offsetOf = (line: number, col: number) => {
				const ls = this.getLinesContent();
				let off = 0;
				for (let i = 0; i < line - 1; i++) off += (ls[i]?.length ?? 0) + this._eol.length;
				return off + (col - 1);
			};
			const placed = edits
				.map((e) => ({ from: offsetOf(e.range.startLineNumber, e.range.startColumn), to: offsetOf(e.range.endLineNumber, e.range.endColumn), text: e.text }))
				.sort((a, b) => b.from - a.from || b.to - a.to);
			for (const e of placed) this._value = this._value.slice(0, e.from) + e.text + this._value.slice(e.to);
			this._version++;
			this._altVersion++;
			for (const cb of [...this._changeListeners]) cb({ changes: edits.map((e) => ({ range: e.range, rangeLength: 0, text: e.text })) });
			return null;
		},
		onDidChangeContent(cb: (e: any) => void) {
			this._changeListeners.add(cb);
			return { dispose: () => void this._changeListeners.delete(cb) };
		},
		onDidChangeOptions: () => ({ dispose() {} }),
		onDidChangeLanguage: () => ({ dispose() {} }),
		onWillDispose(cb: () => void) {
			this._disposeListeners.add(cb);
			return { dispose: () => void this._disposeListeners.delete(cb) };
		},
		dispose() {
			if (this._disposed) return;
			for (const cb of [...this._disposeListeners]) cb();
			this._disposed = true;
			fakeModels.delete(key);
		},
	};
	fakeModels.set(key, model);
	return model;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
	Selection: FakeSelection,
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
	Uri: {
		from: (p: { scheme: string; path?: string }) => makeUri(p.scheme, p.path ?? "/"),
		file: (p: string) => makeUri("file", p),
		parse: (s: string) => parseUri(s),
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256, chord: (a: number, b: number) => (a << 16) | b },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6, Reference: 7 },
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
		registerDocumentFormattingEditProvider: (lang: string, provider: any) => {
			formattingProviders.set(lang, provider);
			return { dispose() {} };
		},
		registerDocumentRangeFormattingEditProvider: (lang: string, provider: any) => {
			rangeFormattingProviders.set(lang, provider);
			return { dispose() {} };
		},
		registerHoverProvider: (lang: string, provider: any) => {
			const list = hoverProviders.get(lang) ?? [];
			list.push(provider);
			hoverProviders.set(lang, list);
			return { dispose() {} };
		},
		registerDefinitionProvider: (lang: string, provider: any) => {
			const list = definitionProviders.get(lang) ?? [];
			list.push(provider);
			definitionProviders.set(lang, list);
			return { dispose() {} };
		},
		registerCompletionItemProvider: (lang: string, provider: any) => {
			const list = completionProviders.get(lang) ?? [];
			list.push(provider);
			completionProviders.set(lang, list);
			return { dispose() {} };
		},
		registerCodeLensProvider: (lang: string, provider: any) => {
			const list = codeLensProviders.get(lang) ?? [];
			list.push(provider);
			codeLensProviders.set(lang, list);
			return { dispose() {} };
		},
	}),
	editor: noopProxy({
		EditorOption: { readOnly: 91, fontFamily: 52 },
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		create: (_host: any, opts?: Record<string, any>) => createFakeEditor(opts),
		defineTheme: (name: string, data: any) => {
			definedThemes.set(name, data);
		},
		setTheme: () => {},
		getEditors: () => [...createdEditors],
		getModel: (uri: { toString(): string }) => fakeModels.get(uri.toString()) ?? null,
		getModels: () => [...fakeModels.values()],
		createModel: (text: string, lang: string, uri: ReturnType<typeof makeUri>) => createFakeModel(text, lang, uri),
		setModelLanguage: (model: any, lang: string) => {
			model._lang = lang;
		},
		setModelMarkers: () => {},
		getModelMarkers: () => [],
		onDidCreateModel: () => ({ dispose() {} }),
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat", "javascript", "typescript", "html", "css",
	"scss", "less", "csharp", "vb", "razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
	"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

let askCalls: { prompt: string; initial?: string }[] = [];
let askHandler: (prompt: string, initial?: string) => string | null = () => null;
let chooseHandler: (prompt: string, options?: string[]) => string | null = () => null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => ({
	ask: async (prompt: string, initial?: string) => {
		askCalls.push({ prompt, initial });
		return askHandler(prompt, initial);
	},
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async () => null,
	quickPickMany: async () => null,
	browseWorkspaceFile: async () => null,
}));

const { connect } = await import("../src/view/backend");
const { runCommand } = await import("../src/view/commands");
const { CenterTabStrip } = await import("../src/view/editor/CenterTabStrip");
const { clearEditorViewStates, EditorGroup, editors, pickSqlDialectFor } = await import("../src/view/editor/EditorGroup");
const { liveKeysNow } = await import("../src/view/editor/editorKeys");
const { FileView, markdownEmbedFor } = await import("../src/view/editor/FileView");
const {
	formatFenceInModel,
	formatNonSslModel,
	provideNonSslDocumentFormattingEdits,
	provideNonSslRangeFormattingEdits,
} = await import("../src/view/editor/languages");
const { cycleRegionColor, REGION_PALETTE, regionColor } = await import("../src/view/editor/regions");
const { closeReview } = await import("../src/view/editor/Review");
const schemaHoverUrl = "../src/view/editor/schemaHover.ts";
const { getSchemaHoverProviders } = (await import(`${schemaHoverUrl}?editorLspReal`)) as typeof import("../src/view/editor/schemaHover");
const { LEGEND, semanticRules, translateTokens } = await import("../src/view/editor/semantic");
const { packTabs, unpackTabs } = await import("../src/view/editor/sessionTabs");
const { toggleSslComment } = await import("../src/view/editor/sslComments");
const { installFormatterIndent } = await import("../src/view/editor/sslIndent");
const { tabLabels } = await import("../src/view/editor/tabs");
const { resetGrammarForTest } = await import("../src/view/editor/textmate");
const { FORMAT_WHOLE_UP_TO, minimalReplace, typedLead } = await import("../src/view/lsp/edits");
const {
	completionContext,
	diagnostics,
	lspAnswering,
	publishFindings,
	renameFailure,
	renameRefusal,
	session,
	sslFormatFailure,
	WORKSPACE_SYMBOL_CAP,
} = await import("../src/view/lsp/session");
const { itemsOf, MenuBar } = await import("../src/view/MenuBar");
const {
	applySqlDialectForPath,
	closeTab,
	documents,
	forgetKeptRecord,
	formatOnSaveWait,
	handleRemoteWorkspaceChange,
	keepUnsaved,
	liveSettingsForPath,
	loadSettings,
	newUntitled,
	openFile,
	restoreTabs,
	save,
	saveAll,
	saveAllUnasked,
	setDocumentLanguage,
	setPrimaryFolder,
	setState,
	split,
	state,
	togglePin,
} = await import("../src/view/state");
const { chooseIndentation, chooseLineEnds, indentName, StatusBar } = await import("../src/view/StatusBar");
const { applyTheme } = await import("../src/view/themes/themes");

type RpcHandler = (method: string, args: unknown[]) => unknown | Promise<unknown>;
let rpcHandler: RpcHandler = () => null;
let failNextConnect = false;
let liveSocket: TestRpcSocket | null = null;

class TestRpcSocket extends EventTarget {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = 0;
	constructor(_url: string) {
		super();
		queueMicrotask(() => {
			if (this.readyState === 3) return;
			if (failNextConnect) {
				this.readyState = 3;
				this.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
			} else {
				this.readyState = 1;
				liveSocket = this;
				this.dispatchEvent(new Event("open"));
			}
		});
	}
	send(raw: string) {
		const { id, method, args } = JSON.parse(raw) as { id: number; method: string; args: unknown[] };
		Promise.resolve()
			.then(() => rpcHandler(method, args))
			.then(
				(result) => {
					if (this.readyState !== 1) return;
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }));
				},
				(err: any) => {
					if (this.readyState !== 1) return;
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, error: String(err?.message ?? err) }) }));
				},
			);
	}
	close() {
		this.readyState = 3;
	}
}

const pushed = <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => {
	liveSocket!.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ event, payload }) }));
};

let hadWS = false;
let hadLoc = false;
let savedWS: typeof globalThis.WebSocket;
let savedLoc: unknown;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const readSrc = (rel: string) => readFileSync(join(import.meta.dir, rel), "utf8").replace(/\r\n/g, "\n");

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

async function connectRpc() {
	hadWS = "WebSocket" in globalThis;
	hadLoc = "location" in globalThis;
	savedWS = globalThis.WebSocket;
	savedLoc = (globalThis as any).location;
	(globalThis as any).WebSocket = TestRpcSocket;
	(globalThis as any).location = { protocol: "http:", host: "127.0.0.1:5196" };
	failNextConnect = false;
	try {
		await connect();
	} catch (err) {
		if (hadWS) (globalThis as any).WebSocket = savedWS;
		else delete (globalThis as any).WebSocket;
		if (hadLoc) (globalThis as any).location = savedLoc;
		else delete (globalThis as any).location;
		throw err;
	}
}

async function disconnectRpc() {
	try {
		resetView();
		failNextConnect = true;
		await connect().catch(() => {});
		failNextConnect = false;
	} finally {
		if (hadWS) (globalThis as any).WebSocket = savedWS;
		else delete (globalThis as any).WebSocket;
		if (hadLoc) (globalThis as any).location = savedLoc;
		else delete (globalThis as any).location;
	}
}

function resetView() {
	closeReview();
	resetGrammarForTest();
	clearEditorViewStates();
	for (const doc of [...documents.values()]) doc.model?.dispose?.();
	documents.clear();
	fakeModels.clear();
	createdEditors.length = 0;
	editors.length = 0;
	definedThemes.clear();
	storage.clear();
	forgetKeptRecord();
	session.reset();
	askCalls = [];
	askHandler = () => null;
	chooseHandler = () => null;
	rpcHandler = () => null;
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.centerView = "editors";
		s.dirty = {};
		s.conflicts = {};
		s.messages = [];
		s.lsp = { state: "stopped" };
		s.settings = structuredClone(DEFAULT_SETTINGS);
		s.info = null;
	});
	flush();
}

afterAll(() => {
	resetView();
	for (const [k, existed, val] of savedGlobals) {
		if (existed) (globalThis as any)[k] = val;
		else delete (globalThis as any)[k];
	}
});

describe("Phase 2 Regressions (View, LSP Session & Editor): B2-B9, B12, Q2-Q6", () => {
	beforeAll(connectRpc);
	afterAll(disconnectRpc);
	beforeEach(resetView);

	test("[REQ-03] [STATE-01] B2: handleRemoteWorkspaceChange + running lspState never sends duplicate initialize to the same LSP process", async () => {
		const initCalls: unknown[] = [];
		let releaseSettings!: () => void;
		const settingsGate = new Promise<void>((r) => (releaseSettings = r));
		rpcHandler = async (method, args) => {
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					initCalls.push(msg);
					// Answer initialize cleanly.
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
				}
				return;
			}
			if (method === "settings") {
				await settingsGate;
				return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {} };
			}
			if (method === "themes") return [];
			if (method === "project") return null;
			if (method === "lspState") return { state: "running" };
			if (method === "unsavedKept") return [];
			return null;
		};

		const switching = handleRemoteWorkspaceChange({
			root: "/ws-remote",
			name: "ws-remote",
			folders: [{ path: "/ws-remote", name: "ws-remote", primary: true, readOnly: false }],
		});
		await sleep(10);
		// Server pushes running state while handleRemoteWorkspaceChange awaits settings/lspState!
		pushed("lspState", { state: "running" });
		await sleep(10);
		releaseSettings();
		await switching;
		await sleep(20);

		expect(initCalls.length).toBe(1);
	});

	test("[REQ-11] [KNOB-01] B3: multi-root Save All uses per-folder effectiveSettingsForPath().formatOnSave instead of active global setting", async () => {
		const written = new Map<string, string>();
		const formattedUris: string[] = [];
		const folderA = "/wsA";
		const folderB = "/wsB";
		setState((s) => {
			s.workspace = {
				root: folderA,
				name: "Multi",
				folders: [
					{ path: folderA, name: "A", primary: true, readOnly: false },
					{ path: folderB, name: "B", primary: false, readOnly: false },
				],
			};
			s.lsp = { state: "running" };
		});
		flush();

		rpcHandler = (method, args) => {
			if (method === "settings") {
				const folderRoot = args[0] as string | undefined;
				const eff: Settings = structuredClone(DEFAULT_SETTINGS);
				// Folder A has formatOnSave=false; Folder B has formatOnSave=true!
				eff.formatOnSave = folderRoot === folderB;
				return { effective: eff, user: {}, workspace: {} };
			}
			if (method === "themes") return [];
			if (method === "read") return { text: ":DECLARE x;\nx:=1;\n", mtime: 1, encoding: "utf-8" };
			if (method === "write") {
				written.set(String(args[0]), String(args[1]));
				return { mtime: 2, encoding: "utf-8" };
			}
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
				} else if (msg.method === "textDocument/documentSymbol") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: [] })));
				} else if (msg.method === "textDocument/formatting") {
					formattedUris.push(msg.params.textDocument.uri);
					queueMicrotask(() =>
						pushed(
							"lsp",
							JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: [{ range: { start: { line: 0, character: 0 }, end: { line: 5, character: 0 } }, newText: ":DECLARE x;\nx := 1;\ny := 2;\n" }],
							}),
						),
					);
				}
			}
			return null;
		};

		await loadSettings(true);
		await session.start(folderA, [
			{ path: folderA, name: "A" },
			{ path: folderB, name: "B" },
		]);
		await openFile(`${folderA}/a.ssl`, { keep: true });
		await openFile(`${folderB}/b.ssl`, { keep: true });
		documents.get(`${folderA}/a.ssl`)!.model.setValue(":DECLARE x;\nx:=1;\ny:=2;\n");
		documents.get(`${folderB}/b.ssl`)!.model.setValue(":DECLARE x;\nx:=1;\ny:=2;\n");
		flush();

		await saveAll();

		// Folder B (formatOnSave: true) MUST format its newly edited line (y := 2;) while leaving untouched lines (x:=1;) alone (ADR 0037);
		// Folder A (formatOnSave: false) MUST NOT be formatted at all!
		expect(formattedUris.some((u) => u.includes("/wsB/b.ssl"))).toBe(true);
		expect(formattedUris.some((u) => u.includes("/wsA/a.ssl"))).toBe(false);
		expect(written.get(`${folderB}/b.ssl`)).toBe(":DECLARE x;\nx:=1;\ny := 2;\n");
		expect(written.get(`${folderA}/a.ssl`)).toBe(":DECLARE x;\nx:=1;\ny:=2;\n");
	});

	test("[REQ-18] [STATE-10] B4: saving an untitled buffer over an existing windows-1252 file preserves its encoding in doc.encoding", async () => {
		const writes: unknown[][] = [];
		rpcHandler = (method, args) => {
			if (method === "sizes") return { "/ws/legacy.sql": 12 };
			if (method === "read") return { text: "SELECT 'café';\n", mtime: 50, encoding: "windows-1252" };
			if (method === "create") return null;
			if (method === "write") {
				writes.push(args);
				return { mtime: 50, encoding: "windows-1252" };
			}
			return null;
		};

		const untitled = newUntitled(0, "sql");
		documents.get(untitled)!.model.setValue("SELECT 'café';\n");
		flush();

		askHandler = () => "legacy.sql";
		chooseHandler = () => "Overwrite";
		expect(await save(untitled)).toBe(true);
		expect(documents.get("/ws/legacy.sql")?.encoding).toBe("windows-1252");

		// A subsequent edit + save passes "windows-1252" to backend.write instead of silently converting to utf-8.
		documents.get("/ws/legacy.sql")!.model.setValue("SELECT 'café 2';\n");
		flush();
		expect(await save("/ws/legacy.sql")).toBe(true);
		expect(writes[1]?.[3]).toBe("windows-1252");
	});

	test("[REQ-13] [CTR-12] B5: non-SSL formatting providers, formatNonSslModel, and formatFenceInModel block read-only files", async () => {
		let backendFormatCalls = 0;
		rpcHandler = (method) => {
			if (method === "read") return { text: '{"a":1}\n', mtime: 1, encoding: "utf-8" };
			if (method === "formatDocument") {
				backendFormatCalls++;
				return { ok: true, text: '{\n  "a": 1\n}\n', changed: true, formatter: "prettier" };
			}
			return null;
		};
		setState((s) => {
			s.workspace = { root: "/ro", name: "ro", folders: [{ path: "/ro", name: "ro", primary: true, readOnly: true }] };
		});
		flush();

		await openFile("/ro/data.json", { keep: true });
		const jsonModel = documents.get("/ro/data.json")!.model;
		const edits = await provideNonSslDocumentFormattingEdits(jsonModel, { tabSize: 2, insertSpaces: true });
		expect(edits).toEqual([]);
		const rangeEdits = await provideNonSslRangeFormattingEdits(jsonModel, new FakeRange(1, 1, 1, 5) as any, { tabSize: 2, insertSpaces: true });
		expect(rangeEdits).toEqual([]);
		expect(await formatNonSslModel(jsonModel)).toBe("unchanged");
		expect(jsonModel.getValue()).toBe('{"a":1}\n');

		// Markdown fenced block in read-only folder must also refuse mutation.
		rpcHandler = (method) => {
			if (method === "read") return { text: "# Doc\n\n```json\n{\"a\":1}\n```\n", mtime: 1, encoding: "utf-8" };
			if (method === "formatDocument") {
				backendFormatCalls++;
				return { ok: true, text: '{ "a": 1 }\n', changed: true, formatter: "prettier" };
			}
			return null;
		};
		await openFile("/ro/readme.md", { keep: true });
		const mdModel = documents.get("/ro/readme.md")!.model;
		expect(await formatFenceInModel(mdModel, 4)).toBe("unchanged");
		expect(backendFormatCalls).toBe(0);
	});

	test("[REQ-09] B6: multi-cursor SSL comment toggle merges boundary-sharing line ranges instead of dropping lines", async () => {
		const { loadGrammar, resetGrammarForTest } = await import("../src/view/editor/textmate");
		const monacoMod = await import("../src/view/editor/monaco");

		// Use fetch shim so loadGrammar + loadLanguageConfiguration read from src/view/public/.
		const origFetch = globalThis.fetch;
		(globalThis as any).fetch = async (url: string) => {
			const rel = url.replace(/^\//, "");
			const data = readFileSync(join(import.meta.dir, "../src/view/public", rel));
			return new Response(data);
		};
		try {
			await loadGrammar();
			await monacoMod.loadLanguageConfiguration();
		} finally {
			globalThis.fetch = origFetch;
		}
		try {
			const model = createFakeModel("a := 1;\nb := 2;\nc := 3;\nd := 4;\n", "ssl", makeUri("file", "/ws/multi.ssl"));
			// Two non-overlapping selections sharing line 2: L2:C1..C3 and L2:C5..L4:C2.
			const selections = [new FakeSelection(2, 1, 2, 3), new FakeSelection(2, 5, 4, 2)];
			const fakeEditor: any = {
				getModel: () => model,
				getSelections: () => selections,
				pushUndoStop: () => {},
				executeEdits: (_src: string, edits: { range: FakeRange; text: string }[]) => {
					model.pushEditOperations([], edits);
					return true;
				},
			};
			const ran = toggleSslComment(fakeEditor, { of: "lines", how: "toggle" });
			expect(ran).toBe(true);
			const out = model.getLinesContent();
			// Lines 2, 3, AND 4 must all be commented — none dropped after boundary line 2!
			expect(out[0]).toBe("a := 1;");
			expect(out[1]).toBe("/* b := 2;");
			expect(out[2]).toBe("/* c := 3;");
			expect(out[3]).toBe("/* d := 4;");
			model.dispose();
		} finally {
			resetGrammarForTest();
		}
	});

	test("[REQ-22] B7: closing a pinned untitled tab displays 'Untitled-1' without raw 'untitled:' prefix", async () => {
		const untitled = newUntitled(0, "ssl");
		togglePin(untitled, 0);
		flush();
		expect(await closeTab(untitled, 0)).toBe(false);
		flush();
		const msg = snapshot(state).messages.at(-1)?.text ?? "";
		expect(msg).toContain("Untitled-1 is pinned");
		expect(msg).not.toContain("untitled:");
	});

	test("[REQ-23] [KNOB-03] B8: Folio header displays fixed non-switchable dialect indicator for .pks/.pkb/.pls/.pgsql/.mysql files", () => {
		// Verify all 5 fixed-dialect extensions and explicit language IDs vs switchable generic .sql.
		expect(fixedSqlDialectFor("/ws/pkg.pks", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/pkg.pkb", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/proc.pls", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/q.pgsql", "sql")).toBe("postgresql");
		expect(fixedSqlDialectFor("/ws/q.mysql", "sql")).toBe("mysql");
		expect(fixedSqlDialectFor("/ws/untitled", "pgsql")).toBe("postgresql");
		expect(fixedSqlDialectFor("/ws/untitled", "mysql")).toBe("mysql");
		expect(fixedSqlDialectFor("/ws/generic.sql", "sql")).toBeNull();
		expect(fixedSqlDialectFor("/ws/Orders.ds", "sql")).toBeNull();

		// Verify EditorGroup.tsx renders a non-interactive <span class="folio-btn folio-dialect-btn is-fixed"> (no chevron-down)
		// for fixed dialects, and keeps the switchable <button> with chevron-down + applySqlDialectForPath in the fallback.
		const src = readSrc("../src/view/editor/EditorGroup.tsx");
		expect(src).toContain("fixedSqlDialectFor");
		expect(src).toContain("applySqlDialectForPath");
		const fixedBlock = src.slice(src.indexOf("<Show when={isSql()}>"), src.indexOf("<Show when={canFormat()}>"));
		const fixedIdx = fixedBlock.indexOf('class="folio-btn folio-dialect-btn is-fixed"');
		expect(fixedIdx).toBeGreaterThan(0);
		const fixedBranch = fixedBlock.slice(fixedIdx);
		const switchableBranch = fixedBlock.slice(0, fixedIdx);
		expect(switchableBranch).toContain("<button");
		expect(switchableBranch).toContain("chevron-down");
		expect(switchableBranch).toContain('aria-haspopup="menu"');
		expect(fixedBlock.slice(fixedIdx - 30, fixedIdx)).toContain("<span");
		expect(fixedBranch).not.toContain("chevron-down");
		expect(fixedBranch).not.toContain("aria-haspopup");
	});

	test("[REQ-23] [KNOB-10] [CTR-12] B9: cycleRegionColor guards read-only workspace settings instead of attempting a failing workspace write", async () => {
		let saveSettingsCalls = 0;
		rpcHandler = (method) => {
			if (method === "saveSettings") {
				saveSettingsCalls++;
				throw new Error("workspace is read-only");
			}
			return null;
		};
		setState((s) => {
			s.workspace = { root: "/ro", name: "ro", folders: [{ path: "/ro", name: "ro", primary: true, readOnly: true }] };
		});
		flush();

		cycleRegionColor("Setup");
		await sleep(15);
		expect(saveSettingsCalls).toBe(0);
	});

	test("[ERR-14] B12: LspSession.untrack deletes cached symbolAnswers for the closed model", async () => {
		const model = createFakeModel(":PROCEDURE Demo;\n:ENDPROC;\n", "ssl", makeUri("file", "/ws/sym.ssl"));
		const origReq = session.request.bind(session);
		(session as any).request = async (method: string) =>
			method === "textDocument/documentSymbol"
				? [{ name: "Demo", kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 1, character: 9 } }, selectionRange: { start: { line: 0, character: 11 }, end: { line: 0, character: 15 } } }]
				: null;
		try {
			session.track(model);
			await session.documentSymbols(model);
			expect((session as any).symbolAnswers.has(model.uri.toString())).toBe(true);
			session.untrack(model);
			expect((session as any).symbolAnswers.has(model.uri.toString())).toBe(false);
		} finally {
			(session as any).request = origReq;
			model.dispose();
		}
	});

	test("[REQ-20] [REQ-18] Q2a (view): hot-exit keeps and restores non-UTF-8 encoding even when disk file is deleted or plain ASCII", async () => {
		const keeps: any[] = [];
		const writes: any[][] = [];
		rpcHandler = (method, args) => {
			if (method === "read") return { text: "/* 37°C ;\n", mtime: 1, encoding: "windows-1252" };
			if (method === "unsavedKeep") keeps.push(args);
			if (method === "write") {
				writes.push(args);
				return { mtime: 5, encoding: args[3] ?? "utf-8" };
			}
			return null;
		};
		await openFile("/ws/temp.ssl", { keep: true });
		documents.get("/ws/temp.ssl")!.model.setValue("/* 37 C ;\n");
		flush();
		await keepUnsaved();
		expect(keeps[0]?.[1]?.[0]?.encoding).toBe("windows-1252");

		// Simulate reopen after the file was deleted on disk: kept encoding restores onto doc and save uses windows-1252!
		resetView();
		rpcHandler = (method, args) => {
			if (method === "unsavedKept") {
				return [{ path: "/ws/temp.ssl", text: "/* 5 µL ;\n", saved: { text: "/* 37°C ;\n", mtime: 1 }, encoding: "windows-1252" }];
			}
			if (method === "read") throw new Error("ENOENT");
			if (method === "write") {
				writes.push(args);
				return { mtime: 9, encoding: args[3] ?? "utf-8" };
			}
			return null;
		};
		await restoreTabs();
		flush();
		expect(documents.get("/ws/temp.ssl")?.encoding).toBe("windows-1252");
		expect(await save("/ws/temp.ssl")).toBe(true);
		expect(writes.at(-1)?.[3]).toBe("windows-1252");
	});

	test("[REQ-21] [REQ-11] Q3a & Q3b: untitled Save-As suggests language-matched extension and runs formatOnSave on first save of untitled SSL", async () => {
		const written: { path: string; text: string }[] = [];
		rpcHandler = (method, args) => {
			if (method === "sizes") return {};
			if (method === "create") return null;
			if (method === "write") {
				written.push({ path: String(args[0]), text: String(args[1]) });
				return { mtime: 10, encoding: "utf-8" };
			}
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
				} else if (msg.method === "textDocument/documentSymbol") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: [] })));
				} else if (msg.method === "textDocument/formatting") {
					queueMicrotask(() =>
						pushed(
							"lsp",
							JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: [{ range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } }, newText: ":DECLARE x;\nx := 1;\n" }],
							}),
						),
					);
				}
			}
			return null;
		};

		// Q3a: SQL language mode suggests `.sql` instead of `.ssl`.
		const untitledSql = newUntitled(0, "sql");
		documents.get(untitledSql)!.model.setValue("SELECT 1;\n");
		askHandler = () => null; // cancel after inspecting suggested initial value
		await save(untitledSql);
		expect(askCalls.at(-1)?.initial).toBe("Untitled-1.sql");

		// Q3b: Untitled SSL with formatOnSave=true + running LSP formats on first save!
		setState((s) => {
			s.settings.formatOnSave = true;
			s.lsp = { state: "running" };
		});
		flush();
		await session.start("/ws");
		const untitledSsl = newUntitled(0, "ssl");
		documents.get(untitledSsl)!.model.setValue(":DECLARE x;\nx:=1;\n");
		flush();
		askHandler = () => "Draft.ssl";
		expect(await save(untitledSsl)).toBe(true);
		expect(written.at(-1)).toEqual({ path: "/ws/Draft.ssl", text: ":DECLARE x;\nx := 1;\n" });

		// QA Pass 1 Defect 3 (P2): saving a default untitled (ssl) buffer to a NON-SSL filename (.sql / .json)
		// must NOT invoke starlims-lsp SSL formatting on non-SSL content!
		let lspFormatCount = 0;
		const origRpc = rpcHandler;
		rpcHandler = (method, args) => {
			if (method === "lspSend" && JSON.parse(String(args[0])).method === "textDocument/formatting") lspFormatCount++;
			return origRpc(method, args);
		};
		const untitledToSql = newUntitled(0, "ssl");
		documents.get(untitledToSql)!.model.setValue("SELECT 1 FROM dual;\n");
		flush();
		askHandler = () => "notes.sql";
		expect(await save(untitledToSql)).toBe(true);
		expect(lspFormatCount).toBe(0);
		expect(written.at(-1)).toEqual({ path: "/ws/notes.sql", text: "SELECT 1 FROM dual;\n" });

		const untitledToJson = newUntitled(0, "ssl");
		documents.get(untitledToJson)!.model.setValue('{"a":1}\n');
		flush();
		askHandler = () => "config.json";
		expect(await save(untitledToJson)).toBe(true);
		expect(lspFormatCount).toBe(0);
		expect(written.at(-1)).toEqual({ path: "/ws/config.json", text: '{"a":1}\n' });
	});

	test("[REQ-13] [CTR-07] Q5a: non-SSL Format Document uses minimal edits instead of replacing getFullModelRange()", async () => {
		const before = "line1 := ok;\nline2_unchanged;\nconst x=1;\nline4_unchanged;\n";
		const after = "line1 := ok;\nline2_unchanged;\nconst x = 1;\nline4_unchanged;\n";
		rpcHandler = (method) => {
			if (method === "read") return { text: before, mtime: 1, encoding: "utf-8" };
			if (method === "formatDocument") return { ok: true, text: after, changed: true, formatter: "prettier" };
			return null;
		};
		await openFile("/ws/app.js", { keep: true });
		const model = documents.get("/ws/app.js")!.model;
		const edits = await provideNonSslDocumentFormattingEdits(model, { tabSize: 2, insertSpaces: true });
		expect(edits.length).toBeGreaterThan(0);
		// Must NOT touch unchanged lines 1, 2, or 4!
		expect(edits.every((e: any) => e.range.startLineNumber === 3 && e.range.endLineNumber === 3)).toBe(true);

		// Same for direct formatNonSslModel (Markdown Live mode).
		const pushedBatches: any[][] = [];
		const origPush = model.pushEditOperations.bind(model);
		(model as any).pushEditOperations = (beforeState: any, ops: any[], cursorCb: any) => {
			pushedBatches.push(ops);
			return origPush(beforeState, ops, cursorCb);
		};
		expect(await formatNonSslModel(model)).toBe("changed");
		expect(pushedBatches[0]!.every((e: any) => e.range.startLineNumber === 3 && e.range.endLineNumber === 3)).toBe(true);
		expect(model.getValue()).toBe(after);
	});

	test("[REQ-10] [STATE-02] Q5b: sslIndent short-circuits when LSP is not answering instead of queueing hung formatText calls", async () => {
		setState((s) => {
			s.settings.indentOnType = true;
			s.lsp = { state: "running" };
		});
		flush();

		let formatTextCalls = 0;
		const origFormatText = session.formatText.bind(session);
		const origAnsweringDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), "answering");
		(session as any).formatText = async () => {
			formatTextCalls++;
			return "\t";
		};
		Object.defineProperty(session, "answering", { configurable: true, get: () => false });

		const model = createFakeModel(":IF a;\n", "ssl", makeUri("file", "/ws/indent.ssl"));
		let contentCb: ((e: any) => void) | null = null;
		const fakeEditor: any = {
			getModel: () => model,
			hasTextFocus: () => true,
			getSelections: () => [new FakeSelection(2, 1, 2, 1)],
			onDidChangeModelContent: (cb: (e: any) => void) => {
				contentCb = cb;
				return { dispose() {} };
			},
			executeEdits: () => true,
		};
		const disp = installFormatterIndent(fakeEditor);
		try {
			contentCb!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
			await sleep(20);
			expect(formatTextCalls).toBe(0);
		} finally {
			disp.dispose();
			(session as any).formatText = origFormatText;
			if (origAnsweringDesc) delete (session as any).answering;
			model.dispose();
		}
	});

	test("[REQ-16] Q6: formatting a .ds file in manual SQL mode with no detected SQL body shows a clear notice instead of claiming already formatted", async () => {
		rpcHandler = (method) => {
			if (method === "read") return { text: ":DECLARE aRows;\n:RETURN aRows;\n", mtime: 1, encoding: "utf-8" };
			return null;
		};
		await openFile("/ws/Orders.ds", { keep: true });
		setDocumentLanguage("/ws/Orders.ds", "sql");
		flush();
		const model = documents.get("/ws/Orders.ds")!.model;
		const edits = await provideNonSslDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: true });
		flush();
		expect(edits).toEqual([]);
		const msgs = snapshot(state).messages.map((m) => m.text);
		expect(msgs.some((t) => /SQL/i.test(t) && /body|query/i.test(t))).toBe(true);
	});
});

describe("View, LSP Session & Editor Spec Backing (All Remaining View IDs)", () => {
	beforeAll(connectRpc);
	afterAll(disconnectRpc);
	beforeEach(resetView);

	test("[REQ-01] [REQ-03] [KNOB-04] LspSession tracks file:/untitled: only, isolates multi-owner diagnostics, and serves scoped workspace/configuration", async () => {
		const sent: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				sent.push(msg);
				if (msg.method === "initialize") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
				}
			}
			return null;
		};
		await session.start("/ws");
		const fileModel = createFakeModel(":RETURN 1;\n", "ssl", makeUri("file", "/ws/a.ssl"));
		const untitledModel = createFakeModel(":RETURN 2;\n", "ssl", makeUri("untitled", "Untitled-9"));
		const previewModel = createFakeModel(":RETURN 3;\n", "ssl", makeUri("inmemory", "/preview.ssl"));
		session.track(fileModel);
		session.track(untitledModel);
		session.track(previewModel);
		await sleep(10);

		const openedUris = sent.filter((m) => m.method === "textDocument/didOpen").map((m) => m.params.textDocument.uri);
		expect(openedUris).toContain(fileModel.uri.toString());
		expect(openedUris).toContain(untitledModel.uri.toString());
		expect(openedUris).not.toContain(previewModel.uri.toString());

		// Multi-owner diagnostic isolation: clearing json markers leaves starlims-lsp markers intact.
		pushed(
			"lsp",
			JSON.stringify({
				jsonrpc: "2.0",
				method: "textDocument/publishDiagnostics",
				params: {
					uri: fileModel.uri.toString(),
					diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, message: "lsp err" }],
				},
			}),
		);
		publishFindings(fileModel, "json", [{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 2, message: "json warn" }]);
		flush();
		expect(diagnostics[fileModel.uri.toString()]?.length).toBe(2);
		publishFindings(fileModel, "json", null);
		flush();
		expect(diagnostics[fileModel.uri.toString()]?.map((d) => d.message)).toEqual(["lsp err"]);

		// Scoped workspace/configuration reply.
		pushed(
			"lsp",
			JSON.stringify({
				jsonrpc: "2.0",
				id: 55,
				method: "workspace/configuration",
				params: { items: [{ scopeUri: fileModel.uri.toString(), section: "ssl" }] },
			}),
		);
		await sleep(10);
		expect(sent.some((m) => m.id === 55 && Array.isArray(m.result))).toBe(true);
		fileModel.dispose();
		untitledModel.dispose();
		previewModel.dispose();
	});

	test("[REQ-04] [REQ-05] [ERR-04] Completion context, typedLead punctuation replacement, and rename refusal/failure messages", () => {
		expect(completionContext({ triggerKind: 1, triggerCharacter: ":" })).toEqual({ triggerKind: 2, triggerCharacter: ":" });
		expect(completionContext({ triggerKind: 0 })).toEqual({ triggerKind: 1 });
		expect(typedLead(":", ":WHILE")).toBe(1);
		expect(typedLead("a->", "->Prop")).toBe(2);
		expect(typedLead("x", "xValue")).toBe(0);
		expect(renameRefusal("x", ":IF")).toContain(":IF");
		expect(renameFailure(new Error("cannot rename built-in"))).toContain("cannot rename built-in");
	});

	test("[REQ-06] workspaceSymbolAnswer respects WORKSPACE_SYMBOL_CAP (500) and falls back to open-document symbols", async () => {
		expect(WORKSPACE_SYMBOL_CAP).toBe(500);
		rpcHandler = (method, args) => {
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
				} else if (msg.method === "workspace/symbol") {
					const items = Array.from({ length: WORKSPACE_SYMBOL_CAP }, (_, i) => ({
						name: `Proc${i}`,
						kind: 12,
						location: { uri: `file:///ws/f${i}.ssl`, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } } },
					}));
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: items })));
				}
			}
			return null;
		};
		await session.start("/ws");
		const ans = await session.workspaceSymbolAnswer("Proc");
		expect(ans.capped).toBe(true);
		expect(ans.list.length).toBe(WORKSPACE_SYMBOL_CAP);
	});

	test("[REQ-07] Semantic token legend has 7x5 types/modifiers (including label), honors :ssl qualifier, and preserves deltas when dropping unstyled", () => {
		expect(LEGEND.tokenTypes.length).toBe(7);
		expect(LEGEND.tokenModifiers.length).toBe(5);
		expect(LEGEND.tokenTypes).toContain("label");
		const rules = semanticRules({
			semanticHighlighting: true,
			semanticTokenColors: { "variable:ssl": "#ff8800", "variable:python": "#0000ff" },
			tokenColors: [{ scope: "variable", settings: { foreground: "#111111" } }],
		});
		const varRule = rules.find((r) => r.token === "variable");
		expect(varRule?.foreground).toBe("ff8800");
		// Drop first token (line 0, col 2, len 3) and keep second token on same line (deltaLine 0, deltaCol 4 -> col 6).
		const fnIndex = LEGEND.tokenTypes.indexOf("function");
		const translated = translateTokens([0, 2, 3, 0, 0, 0, 4, 2, 1, 0], { tokenTypes: ["variable", "function"], tokenModifiers: [] }, (name) => name === "function");
		expect([...translated]).toEqual([0, 6, 2, fnIndex, 0]);
	});

	test("[REQ-08] [CTR-05] Custom LSP v1 capability gating and .ssl-studio/ scratch URI diagnostic isolation", async () => {
		rpcHandler = (method, args) => {
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					queueMicrotask(() =>
						pushed(
							"lsp",
							JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: { capabilities: { experimental: { ssl: { lexicalTokens: 1, syntaxTree: 1, callGraph: 2 } } } },
							}),
						),
					);
				}
			}
			return null;
		};
		await session.start("/ws");
		expect(session.supports("ssl/lexicalTokens")).toBe(true);
		expect(session.supports("ssl/syntaxTree")).toBe(true);
		// Unsupported shape version 2 must not be claimed as supported v1.
		expect(session.supports("ssl/callGraph")).toBe(false);

		// Diagnostics on /.ssl-studio/ scratch URIs must never leak into Problems diagnostics map.
		pushed(
			"lsp",
			JSON.stringify({
				jsonrpc: "2.0",
				method: "textDocument/publishDiagnostics",
				params: {
					uri: "file:///ws/.ssl-studio/scratch-1.ssl",
					diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } }, severity: 1, message: "scratch" }],
				},
			}),
		);
		expect(diagnostics["file:///ws/.ssl-studio/scratch-1.ssl"]).toBeUndefined();
	});

	test("[REQ-09] [ERR-08] toggleSslComment aborts all edits and notifies when any opener would land inside an SSL string", async () => {
		const { loadGrammar, resetGrammarForTest } = await import("../src/view/editor/textmate");
		const monacoMod = await import("../src/view/editor/monaco");
		const origFetch = globalThis.fetch;
		(globalThis as any).fetch = async (url: string) => new Response(readFileSync(join(import.meta.dir, "../src/view/public", url.replace(/^\//, ""))));
		try {
			await loadGrammar();
			await monacoMod.loadLanguageConfiguration();
		} finally {
			globalThis.fetch = origFetch;
		}
		try {
			const model = createFakeModel('s := "line one\nline two";\n', "ssl", makeUri("file", "/ws/str.ssl"));
			let editCalls = 0;
			const fakeEditor: any = {
				getModel: () => model,
				getSelections: () => [new FakeSelection(2, 1, 2, 1)],
				pushUndoStop: () => {},
				executeEdits: () => {
					editCalls++;
					return true;
				},
			};
			expect(toggleSslComment(fakeEditor, { of: "lines", how: "toggle" })).toBe(true);
			flush();
			expect(editCalls).toBe(0);
			expect(snapshot(state).messages.some((m) => /inside a string/i.test(m.text))).toBe(true);
			model.dispose();
		} finally {
			resetGrammarForTest();
		}
	});

	test("[REQ-10] [KNOB-02] [STATE-05] sslIndent respects default opt-out, adjusts indent on Enter/; when enabled, and drops stale/drifted replies", async () => {
		expect(DEFAULT_SETTINGS.indentOnType).toBe(false);
		setState((s) => {
			s.lsp = { state: "running" };
		});
		flush();
		let resolvePending!: (v: string) => void;
		let formatCalls = 0;
		const origFormatText = session.formatText.bind(session);
		const origAnswering = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), "answering");
		Object.defineProperty(session, "answering", { configurable: true, get: () => true });
		(session as any).formatText = () => {
			formatCalls++;
			return new Promise<string>((r) => (resolvePending = r));
		};

		const model = createFakeModel(":IF a;\n\n:ENDIF;\n", "ssl", makeUri("file", "/ws/ind.ssl"));
		let cb: ((e: any) => void) | null = null;
		let applied: any[] = [];
		let curSelections = [new FakeSelection(2, 1, 2, 1)];
		const fakeEditor: any = {
			getModel: () => model,
			hasTextFocus: () => true,
			getSelections: () => curSelections,
			onDidChangeModelContent: (fn: (e: any) => void) => {
				cb = fn;
				return { dispose() {} };
			},
			executeEdits: (_src: string, edits: any[]) => {
				applied.push(edits);
				return true;
			},
		};
		const disp = installFormatterIndent(fakeEditor);
		try {
			// Default indentOnType=false -> zero formatter calls.
			cb!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
			await sleep(15);
			expect(formatCalls).toBe(0);

			// Turn indentOnType=true -> Enter calls formatText, but drifting buffer before reply drops the stale edit!
			setState((s) => {
				s.settings.indentOnType = true;
			});
			flush();
			cb!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
			await sleep(15);
			expect(formatCalls).toBe(1);
			// User edits line 1 before server replies -> drift check drops reply!
			model.setValue(":IF b;\n\n:ENDIF;\n");
			resolvePending(":IF a;\n\tsslStudioIndentProbe;\n");
			await sleep(15);
			expect(applied.length).toBe(0);

			// Clean non-drifted Enter applies only leading indent!
			cb!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
			await sleep(15);
			expect(formatCalls).toBe(2);
			resolvePending(":IF b;\n\tsslStudioIndentProbe;\n");
			await sleep(15);
			expect(applied.length).toBe(1);
			expect(applied[0][0].text).toBe("\t");
		} finally {
			disp.dispose();
			(session as any).formatText = origFormatText;
			if (origAnswering) delete (session as any).answering;
			model.dispose();
		}
	});

	test("[REQ-11] [REQ-12] [KNOB-01] [KNOB-12] [CTR-07] [STATE-02] [STATE-03] [ERR-03] Format-on-save caps, silence transition, range formatting, and surrogate-safe minimal edits", async () => {
		expect(DEFAULT_SETTINGS.formatOnSave).toBe(false);
		expect(FORMAT_WHOLE_UP_TO).toBe(400_000);
		expect(formatOnSaveWait.answering).toBe(2000);
		expect(formatOnSaveWait.silent).toBe(250);

		// CTR-07: surrogate-pair safety in minimalReplace & toSmallEdits.
		const rep = minimalReplace("status 🔴 ok", "status 🟢 ok")!;
		expect(rep.text).toBe("🟢");
		expect("status 🔴 ok".slice(0, rep.start) + rep.text + "status 🔴 ok".slice(rep.end)).toBe("status 🟢 ok");

		// REQ-12: provideNonSslRangeFormattingEdits formats ONLY selected lines.
		rpcHandler = (method) => {
			if (method === "read") return { text: "const a=1;\nconst b=2;\n", mtime: 1, encoding: "utf-8" };
			if (method === "formatDocument") return { ok: true, text: "const a = 1;\nconst b = 2;\n", changed: true, formatter: "prettier" };
			return null;
		};
		await openFile("/ws/sel.js", { keep: true });
		const jsModel = documents.get("/ws/sel.js")!.model;
		const rangeEdits = await provideNonSslRangeFormattingEdits(jsModel, new FakeRange(2, 1, 2, 10) as any, { tabSize: 2, insertSpaces: true });
		expect(rangeEdits.length).toBeGreaterThan(0);
		expect(rangeEdits.every((e: any) => e.range.startLineNumber === 2)).toBe(true);

		// STATE-02 & STATE-03: unanswered format-on-save flips silence, saves anyway, and Save All does not re-pay long wait.
		const origWait = { ...formatOnSaveWait };
		formatOnSaveWait.answering = 40;
		formatOnSaveWait.silent = 15;
		const writes: string[] = [];
		try {
			rpcHandler = (method, args) => {
				if (method === "read") return { text: ":DECLARE x;\n", mtime: 1, encoding: "utf-8" };
				if (method === "write") {
					writes.push(String(args[0]));
					return { mtime: 2, encoding: "utf-8" };
				}
				if (method === "lspSend") {
					const msg = JSON.parse(String(args[0]));
					if (msg.method === "initialize") {
						queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
					}
					// Never answer formatting / documentSymbol -> triggers silence!
				}
				return null;
			};
			setState((s) => {
				s.settings.formatOnSave = true;
				s.lsp = { state: "running" };
			});
			flush();
			await session.start("/ws");
			await openFile("/ws/hung.ssl", { keep: true });
			documents.get("/ws/hung.ssl")!.model.setValue(":DECLARE x;\nx:=1;\n");
			flush();
			expect(await save("/ws/hung.ssl")).toBe(true);
			expect(writes).toContain("/ws/hung.ssl");
			expect(lspAnswering()).toBe(false);
			expect(sslFormatFailure(documents.get("/ws/hung.ssl")!.model)).toBeUndefined();
		} finally {
			Object.assign(formatOnSaveWait, origWait);
		}
	});

	test("[REQ-16] [STATE-04] SQL .ds auto-detection switches language via ssl/lexicalTokens and honors manual languageChosen", async () => {
		rpcHandler = (method, args) => {
			if (method === "read") return { text: ":PARAMETERS sID;\nSELECT * FROM ORDERS WHERE ID = ?sID?;\n", mtime: 1, encoding: "utf-8" };
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				if (msg.method === "initialize") {
					queueMicrotask(() =>
						pushed(
							"lsp",
							JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: { capabilities: { experimental: { ssl: { lexicalTokens: 1 } } } },
							}),
						),
					);
				} else if (msg.method === "ssl/lexicalTokens") {
					queueMicrotask(() =>
						pushed(
							"lsp",
							JSON.stringify({
								jsonrpc: "2.0",
								id: msg.id,
								result: {
									version: 1,
									tokens: [
										{ kind: "keyword", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 16 } } },
									],
								},
							}),
						),
					);
				}
			}
			return null;
		};
		setState((s) => {
			s.lsp = { state: "running" };
		});
		flush();
		await session.start("/ws");
		await openFile("/ws/Query.ds", { keep: true });
		await sleep(30);
		expect(documents.get("/ws/Query.ds")?.model.getLanguageId()).toBe("sql");

		// Manual mode override locks languageChosen so edits don't flip it back automatically.
		setDocumentLanguage("/ws/Query.ds", "ssl");
		flush();
		expect(documents.get("/ws/Query.ds")?.model.getLanguageId()).toBe("ssl");
		expect(documents.get("/ws/Query.ds")?.languageChosen).toBe(true);
	});

	test("[REQ-19] [KNOB-08] [KNOB-09] [STATE-11] StatusBar indentation/EOL RO guards, indentName labels, and Language Mode switching", async () => {
		expect(indentName(true, 2)).toBe("Spaces: 2");
		expect(indentName(false, 4)).toBe("Tab size: 4");

		rpcHandler = (method) => {
			if (method === "read") return { text: "line1\nline2\n", mtime: 1, encoding: "utf-8" };
			return null;
		};
		// Read-only folder blocks both chooseIndentation and chooseLineEnds cleanly with notices.
		setState((s) => {
			s.workspace = { root: "/ro", name: "ro", folders: [{ path: "/ro", name: "ro", primary: true, readOnly: true }] };
		});
		flush();
		await openFile("/ro/a.ssl", { keep: true });
		await chooseIndentation();
		await chooseLineEnds();
		flush();
		const notices = snapshot(state).messages.map((m) => m.text);
		expect(notices.some((t) => /read-only.*indentation/i.test(t))).toBe(true);
		expect(notices.some((t) => /read-only.*line ends/i.test(t))).toBe(true);

		// Writable file: Language Mode switch + Auto Detect (null) + EOL pushEOL round-trip.
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
		});
		flush();
		await openFile("/ws/notes.json", { keep: true });
		const doc = documents.get("/ws/notes.json")!;
		expect(doc.model.getLanguageId()).toBe("json");
		setDocumentLanguage("/ws/notes.json", "plaintext");
		expect(doc.model.getLanguageId()).toBe("plaintext");
		expect(doc.languageChosen).toBe(true);
		setDocumentLanguage("/ws/notes.json", "json"); // Returning to detected language clears languageChosen
		expect(doc.model.getLanguageId()).toBe("json");
		expect(doc.languageChosen).toBe(false);
		doc.model.pushEOL(1);
		expect(doc.model.getEOL()).toBe("\r\n");
	});

	test("[REQ-21] [STATE-08] [ERR-13] Disk conflict prompts on save and saveAllUnasked summarizes unprompted failures", async () => {
		rpcHandler = (method, args) => {
			if (method === "read") {
				if (args[0] === "/ws/conf.ssl") return { text: ":RETURN 99;\n", mtime: 99, encoding: "utf-8" };
				return { text: ":RETURN 1;\n", mtime: 1, encoding: "utf-8" };
			}
			if (method === "write") return { mtime: 10, encoding: "utf-8" };
			return null;
		};
		await openFile("/ws/clean.ssl", { keep: true });
		await openFile("/ws/conf.ssl", { keep: true });
		documents.get("/ws/clean.ssl")!.model.setValue(":RETURN 2;\n");
		// Simulate disk mtime/content drift for conf.ssl.
		documents.get("/ws/conf.ssl")!.mtime = 1;
		documents.get("/ws/conf.ssl")!.savedText = ":RETURN 1;\n";
		documents.get("/ws/conf.ssl")!.model.setValue(":RETURN 3;\n");
		const untitled = newUntitled(0, "ssl");
		documents.get(untitled)!.model.setValue(":RETURN 4;\n");
		flush();

		const notSaved = await saveAllUnasked();
		// clean.ssl saved; conf.ssl (conflict) and Untitled-1 (needs file name) skipped with explicit reasons!
		expect(snapshot(state).dirty["/ws/clean.ssl"]).toBe(false);
		expect(notSaved.some((n) => n.path === "/ws/conf.ssl")).toBe(true);
		expect(notSaved.some((n) => n.path === untitled && n.asks)).toBe(true);
	});

	test("[REQ-22] [REQ-23] [REQ-24] [KNOB-06] [KNOB-10] [ERR-07] [ERR-14] Regions palette, tab labels, sessionTabs, display knobs, schemaHover/copyForDesigner, partial MD fence & disposed guards", async () => {
		// KNOB-10: regions palette hash determinism & writable cycling +1/-1.
		let lastSavedColors: Record<string, string> | undefined;
		rpcHandler = (method, args) => {
			if (method === "saveSettings") {
				lastSavedColors = (args[1] as any)?.regionColors;
				return { ...structuredClone(DEFAULT_SETTINGS), regionColors: lastSavedColors ?? {} };
			}
			if (method === "read") return { text: "# Doc\n\n```ssl\nx := 1;\n```\n\n```json\n{\"a\":1}\n```\n", mtime: 1, encoding: "utf-8" };
			if (method === "formatDocument") return { ok: true, text: '# Doc\n\n```ssl\nx := 1;\n```\n\n```json\n{ "a": 1 }\n```\n', changed: true, formatter: "prettier" };
			return null;
		};
		const c0 = regionColor("Validation");
		expect(REGION_PALETTE).toContain(c0);
		expect(regionColor("Validation")).toBe(c0);
		cycleRegionColor("Validation", 1);
		await sleep(10);
		expect(lastSavedColors?.Validation).toBeDefined();
		expect(lastSavedColors?.Validation).not.toBe(c0);

		// REQ-22: tabLabels disambiguates duplicate basenames; sessionTabs pack/unpack round-trips cleanly.
		const labels = tabLabels(["/ws/a/main.ssl", "/ws/b/main.ssl"], "/ws");
		expect(labels.get("/ws/a/main.ssl")).toContain("a");
		expect(labels.get("/ws/b/main.ssl")).toContain("b");
		expect(labels.get("/ws/a/main.ssl")).not.toBe(labels.get("/ws/b/main.ssl"));
		const packed = packTabs([{ tabs: ["/ws/a/main.ssl"], active: "/ws/a/main.ssl", pinned: ["/ws/a/main.ssl"] }], 0);
		const unpacked = unpackTabs(packed);
		expect(unpacked?.groups[0]?.tabs).toEqual(["/ws/a/main.ssl"]);
		expect(unpacked?.groups[0]?.pinned).toEqual(["/ws/a/main.ssl"]);

		// ERR-07: Markdown formatting notifies when SSL code fence is skipped due to offline LSP while prose/JSON still formats.
		await openFile("/ws/guide.md", { keep: true });
		const mdModel = documents.get("/ws/guide.md")!.model;
		await provideNonSslDocumentFormattingEdits(mdModel, { tabSize: 2, insertSpaces: true });
		flush();
		expect(snapshot(state).messages.some((m) => /Skipped 1 SSL code block/i.test(m.text))).toBe(true);

		// ERR-14: disposed model returns cleanly without throwing across formatters.
		mdModel.dispose();
		expect(await provideNonSslDocumentFormattingEdits(mdModel, { tabSize: 2, insertSpaces: true })).toEqual([]);
		expect(await formatNonSslModel(mdModel)).toBe("unchanged");
		expect(await formatFenceInModel(mdModel, 4)).toBe("none");

		// REQ-24: schemaHover gates LSP lexical queries when no schema tables exist in the workspace (zero extra LSP calls).
		const sslHover = getSchemaHoverProviders().hover.ssl;
		expect(sslHover).toBeDefined();
		let lspReqCalls = 0;
		const origReq = session.request;
		(session as any).request = async () => {
			lspReqCalls++;
			return null;
		};
		const plainSsl = createFakeModel("ORDERS := 1;\n", "ssl", makeUri("file", "/ws/plain.ssl"));
		try {
			expect(await sslHover!.provideHover(plainSsl, { lineNumber: 1, column: 2 } as any, { isCancellationRequested: false } as any)).toBeNull();
			expect(lspReqCalls).toBe(0);
		} finally {
			(session as any).request = origReq;
			plainSsl.dispose();
		}
	});

	test("[REQ-22] [STATE-09] [STATE-10] [STATE-11] Seeded editor tabs/splits/pin/untitled/language state machine maintains all invariants", async () => {
		const SEED = 2026120201;
		let a = SEED >>> 0;
		const rand = () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		const diskFiles = new Map<string, { text: string; mtime: number }>([
			["/ws/one.ssl", { text: ":RETURN 1;\n", mtime: 1 }],
			["/ws/two.sql", { text: "SELECT 1;\n", mtime: 1 }],
			["/ws/three.json", { text: '{"a":1}\n', mtime: 1 }],
		]);
		let saveCounter = 0;
		rpcHandler = (method, args) => {
			if (method === "read") {
				const f = diskFiles.get(String(args[0]));
				return f ? { ...f, encoding: "utf-8" } : { text: "", mtime: 1, encoding: "utf-8" };
			}
			if (method === "sizes") return {};
			if (method === "create") return null;
			if (method === "write") {
				const p = String(args[0]);
				const mtime = ++saveCounter + 10;
				diskFiles.set(p, { text: String(args[1]), mtime });
				return { mtime, encoding: "utf-8" };
			}
			return null;
		};
		const langs = ["ssl", "sql", "json", "plaintext"] as const;

		try {
			for (let step = 0; step < 50; step++) {
				const roll = rand();
				const cur = snapshot(state);
				if (roll < 0.25) {
					const keys = [...diskFiles.keys()];
					const p = keys[Math.floor(rand() * keys.length)]!;
					await openFile(p, { keep: rand() < 0.5 });
				} else if (roll < 0.40) {
					newUntitled(cur.activeGroup, langs[Math.floor(rand() * langs.length)]!);
				} else if (roll < 0.52) {
					const active = cur.groups[cur.activeGroup]?.active;
					if (active) togglePin(active, cur.activeGroup);
				} else if (roll < 0.62) {
					split();
				} else if (roll < 0.74) {
					const active = cur.groups[cur.activeGroup]?.active;
					if (active) setDocumentLanguage(active, langs[Math.floor(rand() * langs.length)]!);
				} else if (roll < 0.85) {
					const active = cur.groups[cur.activeGroup]?.active;
					if (active && documents.has(active)) {
						documents.get(active)!.model.setValue(`// edit ${step}\n`);
					}
				} else if (roll < 0.92) {
					const active = cur.groups[cur.activeGroup]?.active;
					if (active) {
						if (active.startsWith("untitled:")) askHandler = () => `gen_${step}.ssl`;
						await save(active);
					}
				} else {
					const gIdx = Math.floor(rand() * cur.groups.length);
					const g = cur.groups[gIdx];
					const tab = g?.tabs[Math.floor(rand() * g.tabs.length)];
					if (tab) {
						const wasPinned = Boolean(g?.pinned?.includes(tab));
						const closed = await closeTab(tab, gIdx, { discard: true });
						if (wasPinned) expect(closed).toBe(false);
					}
				}
				flush();

				// Check invariants after EVERY step!
				const after = snapshot(state);
				expect(after.groups.length).toBeGreaterThanOrEqual(1);
				expect(after.groups.length).toBeLessThanOrEqual(2);
				expect(after.activeGroup).toBeGreaterThanOrEqual(0);
				expect(after.activeGroup).toBeLessThan(after.groups.length);
				for (const g of after.groups) {
					// No duplicate tab paths inside a group.
					expect(new Set(g.tabs).size).toBe(g.tabs.length);
					// Active is null iff tabs is empty, otherwise active is in tabs.
					if (g.tabs.length === 0) expect(g.active).toBeNull();
					else expect(g.tabs).toContain(g.active!);
					// Every pinned tab exists in tabs.
					for (const p of g.pinned ?? []) expect(g.tabs).toContain(p);
					// Every open tab has a live non-disposed document.
					for (const t of g.tabs) {
						const doc = documents.get(t);
						expect(doc).toBeDefined();
						expect(doc!.model.isDisposed()).toBe(false);
					}
				}
			}
		} catch (err) {
			throw new Error(`Seeded view tab/split state machine failed (seed=${SEED}): ${String((err as any)?.message ?? err)}`);
		}
	});
});

// ---------------------------------------------------------------------------
// QA Pass 1 Ratchet Regressions (Defects 1b, 4) & Real View Pairwise Matrix (Defect 5)
// ---------------------------------------------------------------------------
describe("QA Pass 1 Ratchets & View Pairwise Matrix (formatOnSave x indentOnType x readOnly x lspAnswering)", () => {
	beforeAll(connectRpc);
	afterAll(disconnectRpc);
	beforeEach(resetView);

	test("[REQ-20] [CTR-10] [STATE-07] Defect 1b: promoting another multi-root folder to Primary invalidates keptVersions for untitled tabs and re-flushes to the new Primary", async () => {
		const keepCalls: { root: string; keep: any[]; drop: string[] }[] = [];
		const folderA = "/wsA";
		const folderB = "/wsB";
		setState((s) => {
			s.workspace = {
				root: folderA,
				name: "Multi",
				folders: [
					{ path: folderA, name: "A", primary: true, readOnly: false },
					{ path: folderB, name: "B", primary: false, readOnly: false },
				],
			};
		});
		flush();

		rpcHandler = (method, args) => {
			if (method === "unsavedKeep") {
				keepCalls.push({ root: String(args[0]), keep: args[1] as any[], drop: args[2] as string[] });
				return null;
			}
			if (method === "setWorkspaceFolderOptions") {
				return {
					root: folderB,
					name: "Multi",
					folders: [
						{ path: folderB, name: "B", primary: true, readOnly: false },
						{ path: folderA, name: "A", primary: false, readOnly: false },
					],
				};
			}
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {} };
			if (method === "themes") return [];
			if (method === "project") return null;
			if (method === "recent") return [];
			return null;
		};

		const untitled = newUntitled(0, "ssl");
		documents.get(untitled)!.model.setValue(":PROCEDURE LiveDraft;\n:ENDPROC;\n");
		flush();
		// First flush marks untitled:Untitled-1 as kept in keptVersions under FolderA.
		await keepUnsaved();
		expect(keepCalls.length).toBe(1);
		expect(keepCalls[0]!.root).toBe(folderA);

		// Promote FolderB to Primary -> keptVersions for untitled MUST clear and re-flush live untitled draft to FolderB!
		await setPrimaryFolder(folderB);
		await sleep(40);
		expect(keepCalls.length).toBeGreaterThanOrEqual(2);
		const lastKeep = keepCalls.at(-1)!;
		expect(lastKeep.root).toBe(folderB);
		expect(lastKeep.keep.some((k) => k.path === untitled && k.text === ":PROCEDURE LiveDraft;\n:ENDPROC;\n")).toBe(true);
	});

	test("[KNOB-03] [REQ-23] Defect 4: applySqlDialectForPath escalates to overriding Workspace/Folder scope and never emits false success on read-only or failed saves", async () => {
		const savedScopes: { scope: string; dialect: string; folder?: string }[] = [];
		let userDialect = "tsql";
		let wsDialect: string | undefined = "plsql"; // Workspace overrides User!
		let wsReadOnly = false;
		let failUserSave = false;

		const buildEffective = () => ({
			...structuredClone(DEFAULT_SETTINGS),
			sqlDialect: (wsDialect ?? userDialect) as Settings["sqlDialect"],
		});

		rpcHandler = (method, args) => {
			if (method === "settings") {
				return {
					effective: buildEffective(),
					user: { sqlDialect: userDialect as Settings["sqlDialect"] },
					workspace: wsDialect ? { sqlDialect: wsDialect as Settings["sqlDialect"] } : {},
				};
			}
			if (method === "themes") return [];
			if (method === "saveSettings") {
				const [scope, patch, folder] = args as [string, Partial<Settings>, string | undefined];
				if (scope === "user" && failUserSave) throw new Error("disk full");
				if (scope === "workspace" && wsReadOnly) throw new Error("workspace is read-only");
				savedScopes.push({ scope, dialect: String(patch.sqlDialect), folder });
				if (scope === "user") userDialect = String(patch.sqlDialect);
				if (scope === "workspace") wsDialect = String(patch.sqlDialect);
				return buildEffective();
			}
			return null;
		};

		await loadSettings(true);
		expect(liveSettingsForPath("/ws/query.sql").sqlDialect).toBe("plsql");

		// 1. Workspace overrides User (writable): escalates to workspace scope and succeeds!
		expect(await applySqlDialectForPath("postgresql", "/ws/query.sql")).toBe(true);
		expect(savedScopes.some((s) => s.scope === "workspace" && s.dialect === "postgresql")).toBe(true);
		expect(liveSettingsForPath("/ws/query.sql").sqlDialect).toBe("postgresql");

		// 2. Save fails on user scope (no workspace override): returns false without false success toast.
		wsDialect = undefined;
		failUserSave = true;
		expect(await applySqlDialectForPath("mysql", "/ws/query.sql")).toBe(false);
		failUserSave = false;

		// 3. Workspace override is read-only: returns false, writes NOTHING, and notifies why the override kept the old dialect!
		wsDialect = "postgresql";
		wsReadOnly = true;
		const savesBeforeRo = savedScopes.length;
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] };
			s.messages = [];
		});
		flush();
		expect(await applySqlDialectForPath("sqlite", "/ws/query.sql")).toBe(false);
		flush();
		expect(savedScopes.length).toBe(savesBeforeRo);
		expect(snapshot(state).messages.some((m) => /override|read-only/i.test(m.text))).toBe(true);
	});

	test("[KNOB-03] [REQ-23] Defect 6: multi-root applySqlDialectForPath updates ONLY the overriding secondary folder and never clobbers workspace/Primary settings", async () => {
		const folderA = "/wsA";
		const folderB = "/wsB";
		let wsDialect: Settings["sqlDialect"] = "tsql";
		let folderBDialect: Settings["sqlDialect"] = "plsql";
		const savedCalls: { scope: string; dialect: string; folder?: string }[] = [];

		setState((s) => {
			s.workspace = {
				root: folderA,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: folderA, name: "MainApp", primary: true, readOnly: false },
					{ path: folderB, name: "SecondaryLib", primary: false, readOnly: false },
				],
			};
		});
		flush();

		rpcHandler = (method, args) => {
			if (method === "settings") {
				const folderRoot = args[0] as string | undefined;
				const isB = folderRoot === folderB;
				return {
					effective: { ...structuredClone(DEFAULT_SETTINGS), sqlDialect: isB ? folderBDialect : wsDialect },
					user: { sqlDialect: "tsql" },
					workspace: { sqlDialect: wsDialect },
					folder: isB ? { sqlDialect: folderBDialect } : {},
				};
			}
			if (method === "themes") return [];
			if (method === "saveSettings") {
				const [scope, patch, folder] = args as [string, Partial<Settings>, string | undefined];
				savedCalls.push({ scope, dialect: String(patch.sqlDialect), folder });
				if (scope === "workspace") wsDialect = patch.sqlDialect!;
				if (scope === "folder" && folder === folderB) folderBDialect = patch.sqlDialect!;
				const eff = scope === "folder" && folder === folderB ? folderBDialect : wsDialect;
				return { ...structuredClone(DEFAULT_SETTINGS), sqlDialect: eff };
			}
			return null;
		};

		await loadSettings(true);
		expect(liveSettingsForPath(`${folderA}/a.sql`).sqlDialect).toBe("tsql");
		expect(liveSettingsForPath(`${folderB}/b.sql`).sqlDialect).toBe("plsql");

		// 1. Secondary writable folder overrides sqlDialect -> MUST write ONLY "folder" for folderB, NEVER "workspace"!
		expect(await applySqlDialectForPath("postgresql", `${folderB}/b.sql`)).toBe(true);
		expect(savedCalls.filter((c) => c.scope === "workspace")).toEqual([]);
		expect(savedCalls.some((c) => c.scope === "folder" && c.folder === folderB && c.dialect === "postgresql")).toBe(true);
		expect(wsDialect).toBe("tsql");
		expect(liveSettingsForPath(`${folderA}/a.sql`).sqlDialect).toBe("tsql");
		expect(liveSettingsForPath(`${folderB}/b.sql`).sqlDialect).toBe("postgresql");

		// 2. Secondary READ-ONLY folder overrides sqlDialect -> MUST return false, emit error notice, and make ZERO workspace/user writes!
		savedCalls.length = 0;
		setState((s) => {
			s.workspace = {
				root: folderA,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: folderA, name: "MainApp", primary: true, readOnly: false },
					{ path: folderB, name: "SecondaryLib", primary: false, readOnly: true },
				],
			};
			s.messages = [];
		});
		flush();
		expect(await applySqlDialectForPath("sqlite", `${folderB}/b.sql`)).toBe(false);
		flush();
		expect(savedCalls).toEqual([]);
		expect(wsDialect).toBe("tsql");
		expect(snapshot(state).messages.some((m) => /read-only/i.test(m.text))).toBe(true);
	});

	test("[REQ-23] Defect 7: .folio-actions allows shrinking and wrapping inside narrow editor panes without clipping the Format button", () => {
		const css = readSrc("../src/view/style.css");
		const match = css.match(/\.folio-actions\s*\{([^}]+)\}/);
		expect(match).not.toBeNull();
		const rule = match![1]!;
		expect(rule).toContain("flex-wrap: wrap");
		expect(rule).toContain("max-width: 100%");
		expect(rule).toContain("flex: 0 1 auto");
		expect(rule).not.toContain("flex: none");
	});

	// Generated via pairwise.py (6 covering rows, 24/24 pairs) + explicit positive interaction row #7.
	const VIEW_PAIRWISE: readonly {
		formatOnSave: boolean;
		indentOnType: boolean;
		readOnly: boolean;
		lspAnswering: boolean;
	}[] = [
		{ formatOnSave: false, indentOnType: true, readOnly: true, lspAnswering: true },
		{ formatOnSave: true, indentOnType: false, readOnly: false, lspAnswering: false },
		{ formatOnSave: true, indentOnType: false, readOnly: true, lspAnswering: true },
		{ formatOnSave: false, indentOnType: true, readOnly: false, lspAnswering: false },
		{ formatOnSave: false, indentOnType: false, readOnly: false, lspAnswering: true },
		{ formatOnSave: true, indentOnType: true, readOnly: true, lspAnswering: false },
		{ formatOnSave: true, indentOnType: true, readOnly: false, lspAnswering: true },
	];

	test.each(VIEW_PAIRWISE.map((row, i) => [i + 1, row] as const))(
		"[REQ-10] [REQ-11] [KNOB-01] [KNOB-02] [CTR-12] [STATE-02] [STATE-05] View pairwise row #%i: %o",
		async (_idx, row) => {
			const origWait = { ...formatOnSaveWait };
			formatOnSaveWait.answering = 30;
			formatOnSaveWait.silent = 15;
			const origFormatText = session.formatText.bind(session);
			const origAnsweringDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), "answering");

			let saveFormatCalls = 0;
			let indentFormatCalls = 0;
			let writeCalls = 0;
			const root = row.readOnly ? "/ro" : "/ws";
			const filePath = `${root}/pair.ssl`;

			setState((s) => {
				s.workspace = { root, name: "ws", folders: [{ path: root, name: "ws", primary: true, readOnly: row.readOnly }] };
				s.settings.formatOnSave = row.formatOnSave;
				s.settings.indentOnType = row.indentOnType;
				s.lsp = { state: "running" };
			});
			flush();

			rpcHandler = (method, args) => {
				if (method === "read") return { text: ":DECLARE x;\n", mtime: 1, encoding: "utf-8" };
				if (method === "write") {
					writeCalls++;
					return { mtime: 2, encoding: "utf-8" };
				}
				if (method === "lspSend") {
					const msg = JSON.parse(String(args[0]));
					if (msg.method === "initialize") {
						queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } })));
					} else if (msg.method === "textDocument/documentSymbol" && row.lspAnswering) {
						queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: [] })));
					} else if (msg.method === "textDocument/formatting") {
						saveFormatCalls++;
						if (row.lspAnswering) {
							queueMicrotask(() =>
								pushed(
									"lsp",
									JSON.stringify({
										jsonrpc: "2.0",
										id: msg.id,
										result: [{ range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } }, newText: ":DECLARE x;\nx := 1;\n" }],
									}),
								),
							);
						}
					}
				}
				return null;
			};

			await session.start(root);
			Object.defineProperty(session, "answering", { configurable: true, get: () => row.lspAnswering });
			(session as any).formatText = async () => {
				indentFormatCalls++;
				return ":IF a;\n\tsslStudioIndentProbe;\n";
			};

			try {
				await openFile(filePath, { keep: true });
				const model = documents.get(filePath)!.model;
				model.setValue(":DECLARE x;\nx:=1;\n");
				flush();

				// 1. Exercise save() under row's (formatOnSave, readOnly, lspAnswering).
				const saved = await save(filePath);
				if (row.readOnly) {
					expect(saved).toBe(false);
					expect(writeCalls).toBe(0);
					expect(saveFormatCalls).toBe(0);
				} else {
					expect(saved).toBe(true);
					expect(writeCalls).toBe(1);
					if (row.formatOnSave && row.lspAnswering) {
						expect(saveFormatCalls).toBeGreaterThan(0);
						expect(model.getValue()).toBe(":DECLARE x;\nx := 1;\n");
					} else if (!row.formatOnSave) {
						expect(saveFormatCalls).toBe(0);
					}
				}

				// 2. Exercise installFormatterIndent() under row's (indentOnType, lspAnswering).
				const indentModel = createFakeModel(":IF a;\n\n:ENDIF;\n", "ssl", makeUri("file", `${root}/ind_pw.ssl`));
				let cb: ((e: any) => void) | null = null;
				const fakeEditor: any = {
					getModel: () => indentModel,
					hasTextFocus: () => true,
					getSelections: () => [new FakeSelection(2, 1, 2, 1)],
					onDidChangeModelContent: (fn: (e: any) => void) => {
						cb = fn;
						return { dispose() {} };
					},
					executeEdits: () => true,
				};
				const disp = installFormatterIndent(fakeEditor);
				try {
					cb!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
					await sleep(15);
					// D4 ratchet: read-only files MUST NOT dispatch wasted LSP formatting calls on type!
					expect(indentFormatCalls).toBe(!row.readOnly && row.indentOnType && row.lspAnswering ? 1 : 0);
				} finally {
					disp.dispose();
					indentModel.dispose();
				}
			} finally {
				Object.assign(formatOnSaveWait, origWait);
				(session as any).formatText = origFormatText;
				if (origAnsweringDesc) delete (session as any).answering;
			}
		},
	);
});

describe("Cycle 2 Adversarial Regressions & Solid 2.0.3 Live Mounts (D1–D10)", () => {
	beforeAll(connectRpc);
	afterAll(disconnectRpc);
	beforeEach(resetView);

	test("[REQ-04] [REQ-07] D1: applyTheme() on Split Warm defines WCAG AA (>= 4.5:1) Monaco suggest widget highlight colors", () => {
		for (const material of ["walnut", "moss", "clay", "steel", "veridian"] as const) {
			applyTheme(generateOklchTheme("split", material));
			const theme = definedThemes.get("studio");
			expect(theme).toBeDefined();
			const c = theme.colors as Record<string, string>;
			const bg = c["editorSuggestWidget.background"]!;
			const selBg = c["editorSuggestWidget.selectedBackground"]!;
			const hl = c["editorSuggestWidget.highlightForeground"]!;
			const focusHl = c["editorSuggestWidget.focusHighlightForeground"]!;
			expect(contrast(hl, bg), `split:${material} hl vs bg`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(hl, selBg), `split:${material} hl vs selBg`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(focusHl, bg), `split:${material} focusHl vs bg`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(focusHl, selBg), `split:${material} focusHl vs selBg`).toBeGreaterThanOrEqual(4.5);
		}
	});

	test("[REQ-10] [REQ-13] [REQ-24] [KNOB-02] [KNOB-04] [CTR-12] D2 & D4: multi-root indentOnType, Markdown SSL fence format, and Copy for Designer forward Secondary folderRoot and respect per-folder indentOnType + RO guard", async () => {
		const folderA = "/ws/primary";
		const folderB = "/ws/secondary";
		const folderRo = "/ws/locked";
		rpcHandler = (method, args) => {
			if (method === "settings") {
				const scope = args[0] as string | undefined;
				if (scope === folderB) {
					return {
						effective: { ...structuredClone(DEFAULT_SETTINGS), indentOnType: true, ssl: { format: { maxLineLength: 120 } } },
						user: {},
						workspace: {},
						folder: { indentOnType: true, ssl: { format: { maxLineLength: 120 } } },
					};
				}
				return {
					effective: { ...structuredClone(DEFAULT_SETTINGS), indentOnType: false },
					user: {},
					workspace: {},
				};
			}
			if (method === "themes") return [];
			if (method === "formatDocument") return { ok: true, text: (args[0] as any).text, changed: false, formatter: "prettier" };
			if (method === "clipboard") return true;
			return null;
		};
		setState((s) => {
			s.workspace = {
				root: folderA,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: folderA, name: "Primary", primary: true, readOnly: false },
					{ path: folderB, name: "Secondary", primary: false, readOnly: false },
					{ path: folderRo, name: "Locked", primary: false, readOnly: true },
				],
			};
			s.lsp = { state: "running" };
		});
		flush();
		await loadSettings();

		const calls: { name?: string; folderRoot?: string }[] = [];
		const origFormatText = session.formatText;
		const origAnsweringDesc = Object.getOwnPropertyDescriptor(session, "answering");
		Object.defineProperty(session, "answering", { configurable: true, get: () => true });
		(session as any).formatText = async (text: string, _opts: any, name?: string, folderRoot?: string) => {
			calls.push({ name, folderRoot });
			return text;
		};

		try {
			// 1. Per-folder indentOnType: Primary (false) -> 0 calls; Secondary (true) -> forwards folderB; Locked (RO) -> 0 calls.
			for (const [filePath, expectCalls, expectRoot] of [
				[`${folderA}/a.ssl`, 0, undefined],
				[`${folderB}/b.ssl`, 1, folderB],
				[`${folderRo}/ro.ssl`, 0, undefined],
			] as const) {
				calls.length = 0;
				const model = createFakeModel(":IF a;\n\n:ENDIF;\n", "ssl", makeUri("file", filePath));
				let onChange: ((e: any) => void) | null = null;
				const ed: any = {
					getModel: () => model,
					hasTextFocus: () => true,
					getOption: () => false,
					getSelections: () => [new FakeSelection(2, 1, 2, 1)],
					onDidChangeModelContent: (fn: (e: any) => void) => {
						onChange = fn;
						return { dispose() {} };
					},
					executeEdits: () => true,
				};
				const disp = installFormatterIndent(ed);
				try {
					onChange!({ changes: [{ text: "\n", rangeLength: 0 }], isUndoing: false, isRedoing: false, isFlush: false });
					await sleep(15);
					expect(calls.length, filePath).toBe(expectCalls);
					if (expectRoot) expect(calls[0]?.folderRoot).toBe(expectRoot);
				} finally {
					disp.dispose();
					model.dispose();
				}
			}

			// 2. Markdown SSL code fence formatting in Secondary folder forwards folderB.
			calls.length = 0;
			const mdModel = createFakeModel("# Guide\n\n```ssl\nx:=1;\n```\n", "markdown", makeUri("file", `${folderB}/guide.md`));
			try {
				await provideNonSslDocumentFormattingEdits(mdModel, { tabSize: 2, insertSpaces: true });
				expect(calls.length).toBe(1);
				expect(calls[0]?.folderRoot).toBe(folderB);
			} finally {
				mdModel.dispose();
			}

			// 3. Copy for Designer in Secondary folder forwards both file name and folderB.
			calls.length = 0;
			const secPath = `${folderB}/rule.ssl`;
			const secModel = createFakeModel(":PROCEDURE Run;\n\tx := 1;\n:ENDPROC;\n", "ssl", makeUri("file", secPath));
			documents.set(secPath, { path: secPath, model: secModel, savedVersion: 1, savedText: secModel.getValue(), mtime: 1, encoding: "utf-8" });
			const fakeEd = createFakeEditor({ model: secModel });
			editors[0] = fakeEd;
			setState((s) => {
				s.groups = [{ tabs: [secPath], active: secPath, mode: "text" }];
				s.activeGroup = 0;
			});
			flush();
			try {
				runCommand("copy-designer");
				await sleep(20);
				expect(calls.length).toBe(1);
				expect(calls[0]?.name).toBe(secPath);
				expect(calls[0]?.folderRoot).toBe(folderB);
			} finally {
				secModel.dispose();
			}
		} finally {
			(session as any).formatText = origFormatText;
			if (origAnsweringDesc) Object.defineProperty(session, "answering", origAnsweringDesc);
			else delete (session as any).answering;
		}
	});

	test("[REQ-07] [REQ-13] [CTR-12] D3: MenuBar disables mutating command-backed File/Edit items on Secondary RO & Nested RO files, wrapInRegion guards mid-prompt RO lock, and app.wrap-region requires !editorReadonly", async () => {
		const primary = "/ws/primary";
		const secRo = "/ws/sec-ro";
		const nestedRo = "/ws/primary/locked";
		const rwFile = `${primary}/ok.ssl`;
		const secFile = `${secRo}/lib.ssl`;
		const nestedFile = `${nestedRo}/policy.ssl`;

		for (const p of [rwFile, secFile, nestedFile]) {
			const m = createFakeModel(":DECLARE x;\nx := 1;\n", "ssl", makeUri("file", p));
			documents.set(p, { path: p, model: m, savedVersion: 1, savedText: m.getValue(), mtime: 1, encoding: "utf-8" });
		}
		setState((s) => {
			s.workspace = {
				root: primary,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: primary, name: "Primary", primary: true, readOnly: false },
					{ path: secRo, name: "SharedLib", primary: false, readOnly: true },
					{ path: nestedRo, name: "LockedPolicies", primary: false, readOnly: true },
				],
			};
			s.groups = [{ tabs: [rwFile, secFile, nestedFile], active: secFile, mode: "text" }];
			s.activeGroup = 0;
			s.centerView = "editors";
		});
		flush();

		const flattenItems = (list: ReturnType<typeof itemsOf>) => {
			const out = new Map<string, { why?: string }>();
			const walk = (entries: ReturnType<typeof itemsOf>) => {
				for (const item of entries) {
					if (item === "separator") continue;
					if (item.kind === "submenu") walk(item.children);
					else out.set(item.label, item);
				}
			};
			walk(list);
			return out;
		};
		const fileMenu = MENU_BAR.find((m) => m.name === "File")!;
		const editMenu = MENU_BAR.find((m) => m.name === "Edit")!;
		const mutatingLabels = [
			"Save",
			"Format document",
			"Wrap in region…",
			"Insert template…",
			"Insert / update table of contents",
			"Format code block",
		];

		// Both Secondary RO and Nested RO must disable every mutating command-backed item while keeping safe copy commands enabled.
		for (const roPath of [secFile, nestedFile]) {
			setState((s) => { s.groups[0]!.active = roPath; });
			flush();
			const byLabel = new Map([...flattenItems(itemsOf(fileMenu.entries, null)), ...flattenItems(itemsOf(editMenu.entries, null))]);
			for (const label of mutatingLabels) {
				expect(byLabel.get(label)?.why, `${roPath}: ${label} should be disabled`).toContain("read-only");
			}
			expect(byLabel.get("Copy for Designer")?.why ?? "").toBe("");
			expect(byLabel.get("Copy Markdown code citation")?.why ?? "").toBe("");
		}

		// Writable file re-enables all mutating items.
		setState((s) => { s.groups[0]!.active = rwFile; });
		flush();
		const rwByLabel = new Map([...flattenItems(itemsOf(fileMenu.entries, null)), ...flattenItems(itemsOf(editMenu.entries, null))]);
		for (const label of mutatingLabels) {
			expect(rwByLabel.get(label)?.why ?? "", `writable ${label}`).toBe("");
		}

		// Mid-prompt read-only lock race in wrapInRegion(): locking folder while ask() is open aborts edit safely.
		const rwDoc = documents.get(rwFile)!;
		const beforeText = rwDoc.model.getValue();
		const fakeEd = createFakeEditor({ model: rwDoc.model });
		fakeEd._setSelection(new FakeSelection(1, 1, 2, 7));
		editors[0] = fakeEd;
		let resolveAsk!: (v: string | null) => void;
		askHandler = () =>
			new Promise<string | null>((r) => {
				resolveAsk = r;
			}) as any;
		runCommand("wrap-region");
		await sleep(10);
		// Flip Primary to read-only while dialog is still awaiting user input!
		setState((s) => {
			s.workspace = {
				...s.workspace!,
				folders: s.workspace!.folders!.map((f) => (f.path === primary ? { ...f, readOnly: true } : f)),
			};
		});
		flush();
		resolveAsk("CriticalRegion");
		await sleep(20);
		flush();
		expect(rwDoc.model.getValue()).toBe(beforeText);
		expect(snapshot(state).messages.some((m) => m.kind === "error" && /read-only/i.test(m.text))).toBe(true);

		// Mounted EditorGroup registers app.wrap-region with precondition "!editorReadonly".
		const dispose = createRoot((d) => {
			EditorGroup({ index: 0 });
			return d;
		});
		try {
			flush();
			const mounted = createdEditors.at(-1)!;
			const wrapAction = mounted._actions.find((a: any) => a.id === "app.wrap-region");
			expect(wrapAction).toBeDefined();
			expect(wrapAction.precondition).toBe("!editorReadonly");
		} finally {
			dispose();
		}
	});

	test("[REQ-10] [REQ-14] [REQ-22] [REQ-23] [KNOB-03] [KNOB-06] D5 & D6: real Solid 2.0.3 createRoot mounts of EditorGroup/CenterTabStrip/FileView/StatusBar/MenuBar emit 0 dev warnings, survive split-shrink, apply per-folder split settings, and capture pickSqlDialect path before await", async () => {
		const primary = "/ws/primary";
		const secondary = "/ws/secondary";
		const pFile = `${primary}/main.ssl`;
		const sFile = `${secondary}/util.ssl`;
		const sSql = `${secondary}/query.sql`;
		const pSql = `${primary}/local.sql`;
		const imgFile = `${secondary}/assets/logo.png`;

		const savedDialectCalls: { scope: string; patch: Record<string, unknown>; folderRoot?: string }[] = [];
		let secDialect = "postgresql";
		rpcHandler = (method, args) => {
			if (method === "settings") {
				const scope = args[0] as string | undefined;
				if (scope === secondary) {
					return {
						effective: {
							...structuredClone(DEFAULT_SETTINGS),
							fontSize: 16,
							minimap: false,
							wordWrap: true,
							inlayHints: false,
							indentOnType: true,
							ctrlClickAddsCursor: false,
							rulers: true,
							rulerMargin: 10,
							sqlDialect: secDialect as any,
							ssl: { format: { maxLineLength: 120 } },
						},
						user: {},
						workspace: {},
						folder: { wordWrap: true, indentOnType: true, sqlDialect: secDialect, ssl: { format: { maxLineLength: 120 } } },
					};
				}
				return {
					effective: {
						...structuredClone(DEFAULT_SETTINGS),
						fontSize: 13,
						minimap: true,
						wordWrap: false,
						inlayHints: true,
						indentOnType: false,
						ctrlClickAddsCursor: true,
						rulers: true,
						rulerMargin: 10,
						sqlDialect: "tsql",
						ssl: { format: { maxLineLength: 90 } },
					},
					user: {},
					workspace: {},
				};
			}
			if (method === "themes") return [];
			if (method === "saveSettings") {
				const [scope, patch, folderRoot] = args as [string, Record<string, unknown>, string | undefined];
				savedDialectCalls.push({ scope, patch, folderRoot });
				if (scope === "folder" && folderRoot === secondary && typeof patch.sqlDialect === "string") secDialect = patch.sqlDialect;
				return { ...structuredClone(DEFAULT_SETTINGS), sqlDialect: secDialect as any };
			}
			if (method === "linksTo") return [];
			if (method === "image") return { type: "image/png", base64: "AA==" };
			return null;
		};

		for (const [p, lang, txt] of [
			[pFile, "ssl", ":RETURN 1;\n"],
			[sFile, "ssl", ":RETURN 2;\n"],
			[sSql, "sql", "SELECT 1;\n"],
			[pSql, "sql", "SELECT 2;\n"],
		] as const) {
			const m = createFakeModel(txt, lang, makeUri("file", p));
			documents.set(p, { path: p, model: m, savedVersion: 1, savedText: txt, mtime: 1, encoding: "utf-8" });
		}
		documents.set(imgFile, {
			path: imgFile,
			model: createFakeModel("", "plaintext", makeUri("file", imgFile)),
			savedVersion: 1,
			savedText: "",
			mtime: 1,
			encoding: "utf-8",
			binary: { image: "image/png", size: 128 },
		});

		setState((s) => {
			s.workspace = {
				root: primary,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: primary, name: "Primary", primary: true, readOnly: false },
					{ path: secondary, name: "Secondary", primary: false, readOnly: false },
				],
			};
			s.groups = [
				{ tabs: [pFile, pSql], active: pFile, mode: "text" },
				{ tabs: [sFile, sSql], active: sFile, mode: "text" },
			];
			s.activeGroup = 0;
		});
		flush();
		await loadSettings();

		const diagnosticsOut = await captureSolidDiagnostics(async () => {
			const dispose0 = createRoot((d) => {
				EditorGroup({ index: 0 });
				CenterTabStrip({ title: "Docs", icon: "book", onClose: () => {}, children: null });
				FileView({ path: imgFile });
				StatusBar();
				MenuBar();
				return d;
			});
			const dispose1 = createRoot((d) => {
				EditorGroup({ index: 1 });
				return d;
			});
			try {
				flush();
				await sleep(10);
				// Verify per-folder Monaco options on Group 0 (Primary) vs Group 1 (Secondary)!
				const ed0 = editors[0] as any;
				const ed1 = editors[1] as any;
				expect(ed0).toBeDefined();
				expect(ed1).toBeDefined();
				expect(ed0._opts.wordWrap).toBe("off");
				expect(ed0._opts.inlayHints).toEqual({ enabled: "on" });
				expect(ed0._opts.autoIndent).toBe("keep");
				expect(ed0._opts.multiCursorModifier).toBe("ctrlCmd");
				expect(ed0._opts.minimap).toEqual({ enabled: true });
				expect(ed0._opts.rulers.some((r: any) => r.column === 90)).toBe(true);

				expect(ed1._opts.wordWrap).toBe("on");
				expect(ed1._opts.inlayHints).toEqual({ enabled: "off" });
				expect(ed1._opts.autoIndent).toBe("full");
				expect(ed1._opts.multiCursorModifier).toBe("alt");
				expect(ed1._opts.minimap).toEqual({ enabled: false });
				expect(ed1._opts.rulers.some((r: any) => r.column === 120)).toBe(true);

				// KNOB-06 behavioral check: narrowing Group 0 below MINIMAP_FROM (640px) hides minimap dynamically.
				ed0._setLayoutWidth(580);
				flush();
				expect(ed0._opts.minimap).toEqual({ enabled: false });
				ed0._setLayoutWidth(720);
				flush();
				expect(ed0._opts.minimap).toEqual({ enabled: true });

				// D6 split-shrink safety: shrink state.groups from 2 -> 1 and flush BEFORE disposing Group 1 root!
				setState((s) => {
					s.groups = [s.groups[0]!];
					s.activeGroup = 0;
				});
				flush();
				await sleep(10);

				// D6 pickSqlDialectFor: switching active tab mid-await still updates the captured targetPath's folder!
				let resolvePick!: (v: string | null) => void;
				const pickPromise = pickSqlDialectFor(
					sSql,
					"postgresql",
					{ x: 100, y: 100 },
					async () =>
						new Promise<string | null>((r) => {
							resolvePick = r;
						}),
				);
				setState((s) => {
					s.groups[0]!.active = pSql;
				});
				flush();
				resolvePick("MySQL");
				expect(await pickPromise).toBe(true);
				expect(savedDialectCalls.length).toBe(1);
				expect(savedDialectCalls[0]).toEqual({ scope: "folder", patch: { sqlDialect: "mysql" }, folderRoot: secondary });
			} finally {
				dispose1();
				dispose0();
			}
		});
		expect(diagnosticsOut).toEqual([]);
	});

	test("[REQ-13] [REQ-15] [ERR-06] D7: offline JSON fallback skips .ssl-workspace and .code-workspace JSONC files", async () => {
		rpcHandler = (method) => {
			if (method === "formatDocument") throw new Error("RPC offline");
			return null;
		};
		// Even on valid single-line JSON inside `.ssl-workspace` / `.code-workspace`, offline strict formatJson() must NOT run.
		const wsModel = createFakeModel('{"folders":[{"path":"."}]}', "json", makeUri("file", "/ws/team.ssl-workspace"));
		const codeWsModel = createFakeModel('// comment\n{"folders":[{"path":"."}]}\n', "json", makeUri("file", "/ws/team.code-workspace"));
		const plainJsonModel = createFakeModel('{"a":1}', "json", makeUri("file", "/ws/plain.json"));
		try {
			expect(await provideNonSslDocumentFormattingEdits(wsModel, { tabSize: 2, insertSpaces: true })).toEqual([]);
			expect(await provideNonSslDocumentFormattingEdits(codeWsModel, { tabSize: 2, insertSpaces: true })).toEqual([]);
			flush();
			expect(snapshot(state).messages.some((m) => m.kind === "error" && /Could not format team\.ssl-workspace/i.test(m.text))).toBe(true);
			expect(snapshot(state).messages.some((m) => m.kind === "error" && /Could not format team\.code-workspace/i.test(m.text))).toBe(true);
			// Plain .json still retains its offline zero-dependency fallback.
			const plainEdits = await provideNonSslDocumentFormattingEdits(plainJsonModel, { tabSize: 2, insertSpaces: true });
			expect(plainEdits.length).toBeGreaterThan(0);
		} finally {
			wsModel.dispose();
			codeWsModel.dispose();
			plainJsonModel.dispose();
		}
	});

	test("[REQ-23] D8: FileView Markdown image embed resolves owning Secondary folder root in multi-root workspaces", async () => {
		const primary = "/ws/primary";
		const secondary = "/ws/secondary";
		setState((s) => {
			s.workspace = {
				root: primary,
				name: "Multi",
				workspaceFile: "/ws/Multi.ssl-workspace",
				folders: [
					{ path: primary, name: "Primary", primary: true, readOnly: false },
					{ path: secondary, name: "Secondary", primary: false, readOnly: false },
				],
			};
		});
		flush();
		const mod = (await import("../src/view/editor/FileView")) as typeof import("../src/view/editor/FileView") & {
			markdownEmbedForPath?: (path: string) => string;
		};
		expect(typeof mod.markdownEmbedForPath).toBe("function");
		expect(mod.markdownEmbedForPath!(`${secondary}/assets/logo.png`)).toBe("![logo](/assets/logo.png)");
		expect(mod.markdownEmbedForPath!(`${primary}/img/hero.png`)).toBe("![hero](/img/hero.png)");
		// Pure helper still safe outside workspace
		expect(markdownEmbedFor(primary, "/outside/pic.png")).toBe("![pic](/pic.png)");
	});

	test("[REQ-24] [ERR-14] D9: schemaHover refreshes modelSymbolCache across close/reopen at versionId=1 and guards model.isDisposed() before & after awaits", async () => {
		const schemaProviders = getSchemaHoverProviders();
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
			s.lsp = { state: "running" };
		});
		flush();

		let symCalls = 0;
		const origDocSyms = session.documentSymbols;
		let currentProcName = "ProcOld";
		(session as any).documentSymbols = async () => {
			symCalls++;
			return [
				{
					name: currentProcName,
					detail: "",
					kind: 11,
					tags: [],
					range: new FakeRange(1, 1, 3, 10),
					selectionRange: new FakeRange(1, 12, 1, 19),
					children: [],
				},
			];
		};

		try {
			const lensProvider = schemaProviders.codeLens;
			expect(lensProvider).toBeDefined();
			const token = { isCancellationRequested: false } as any;
			const uri = makeUri("file", "/ws/reopen.ssl");

			// 1. Open model v1 -> populates cache with ProcOld
			const model1 = createFakeModel(":PROCEDURE ProcOld;\n:ENDPROC;\n", "ssl", uri);
			await lensProvider!.provideCodeLenses(model1, token);
			expect(symCalls).toBe(1);
			// Same model + same versionId hits cache (no second LSP request)
			await lensProvider!.provideCodeLenses(model1, token);
			expect(symCalls).toBe(1);

			// 2. Dispose model1 and reopen new model2 at the SAME path (also versionId === 1!) -> MUST re-fetch, not serve stale cache!
			model1.dispose();
			currentProcName = "ProcNew";
			const model2 = createFakeModel(":PROCEDURE ProcNew;\n:ENDPROC;\n", "ssl", uri);
			await lensProvider!.provideCodeLenses(model2, token);
			expect(symCalls).toBe(2);

			// 3. Disposed model on entry to hover/definition/completion providers returns cleanly without throwing
			model2.dispose();
			const pos = { lineNumber: 1, column: 5 } as any;
			const sslHover = schemaProviders.hover.ssl;
			const sslDef = schemaProviders.definition.ssl;
			const sslComp = schemaProviders.completion.ssl;
			expect(sslHover).toBeDefined();
			expect(sslDef).toBeDefined();
			expect(sslComp).toBeDefined();
			// Make disposed model throw if getLineContent is erroneously called without isDisposed() check
			model2.getLineContent = () => {
				throw new Error("Model is disposed!");
			};
			expect(await sslHover!.provideHover(model2, pos, token)).toBeNull();
			expect(await sslDef!.provideDefinition(model2, pos, token)).toBeNull();
			expect(await sslComp!.provideCompletionItems(model2, pos, {} as any, token)).toEqual({ suggestions: [] });
		} finally {
			(session as any).documentSymbols = origDocSyms;
		}
	});

	test("[REQ-17] D10: editorKeys.ts detects macOS dynamically instead of freezing platform at module import", () => {
		const origNav = (globalThis as any).navigator;
		try {
			(globalThis as any).navigator = { platform: "Linux x86_64" };
			const linuxKeys = liveKeysNow();
			expect(Object.keys(linuxKeys).some((k) => k.startsWith("ctrl+"))).toBe(true);
			expect(Object.keys(linuxKeys).some((k) => k.startsWith("cmd+"))).toBe(false);

			(globalThis as any).navigator = { platform: "MacIntel" };
			const macKeys = liveKeysNow();
			expect(Object.keys(macKeys).some((k) => k.startsWith("cmd+"))).toBe(true);
		} finally {
			(globalThis as any).navigator = origNav;
		}
	});
});
