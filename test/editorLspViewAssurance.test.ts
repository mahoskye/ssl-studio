// Deterministic view-layer assurance tests for Code Editor, LSP & Formatting
// (docs/features/code-editor-lsp-and-formatting.md).
// Covers: B2, B3, B4 (view), B5, B6, B7, B8, B9, B12, Q2a (view), Q3a/Q3b, Q5a/Q5b, Q6,
// plus seeded view/LSP/tab/unsaved state-machine and UI-contract checks.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createMemo, createRoot, createSignal, flush, snapshot } from "solid-js";
import { contrast, luminance } from "../src/shared/contrast";
import { fixedSqlDialectFor } from "../src/shared/format";
import { MENU_BAR } from "../src/shared/menuBar";
import { generateOklchTheme } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type BackendEvents, type Settings } from "../src/shared/protocol";
import { type DialogOverlay, DialogQueue } from "../src/view/dialogQueue";
import { allAnswered } from "./late";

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
const renameProviders = new Map<string, any>();
const hoverProviders = new Map<string, any[]>();
const definitionProviders = new Map<string, any[]>();
const completionProviders = new Map<string, any[]>();
const codeLensProviders = new Map<string, any[]>();
const definedThemes = new Map<string, any>();
const createdEditors: any[] = [];
let fakeKeybindingItems: any[] = [];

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
	const heard: [string, (e: any) => void][] = [];
	const ed: any = {
		/** Tells those who listen that the editor took up another file, or moved its cursor. */
		_tell: (what: string, e?: any) => heard.forEach(([name, hear]) => name === what && hear(e)),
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
		onDidChangeModel: (hear: (e: any) => void) => (heard.push(["onDidChangeModel", hear]), { dispose() {} }),
		onDidBlurEditorText: () => ({ dispose() {} }),
		onDidChangeModelLanguage: () => ({ dispose() {} }),
		onDidChangeModelDecorations: () => ({ dispose() {} }),
		onDidChangeCursorPosition: (hear: (e: any) => void) => (heard.push(["onDidChangeCursorPosition", hear]), { dispose() {} }),
		onDidType: () => ({ dispose() {} }),
		onDidChangeCursorSelection: () => ({ dispose() {} }),
		onMouseDown: () => ({ dispose() {} }),
		onMouseMove: () => ({ dispose() {} }),
		onMouseLeave: () => ({ dispose() {} }),
		onKeyDown: () => ({ dispose() {} }),
		onContextMenu: () => ({ dispose() {} }),
		getContribution: () => null,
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
		getTopForLineNumber: (line: number) => (line - 1) * 20,
		getBottomForLineNumber: (line: number) => line * 20,
		getTopForPosition: (line: number) => (line - 1) * 20,
		setScrollTop: () => {},
		getDomNode: () => makeDummyEl("div"),
		getContainerDomNode: () => makeDummyEl("div"),
		_standaloneKeybindingService: {
			getKeybindings: () => fakeKeybindingItems,
		},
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
		_lastAlt: 1000,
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
		// One step back or forward for each push, as the editor's own model has it when each push is a step: the
		// alternative version is the one the text had before, and the event says which way it went.
		_past: [] as { value: string; alt: number }[],
		_ahead: [] as { value: string; alt: number }[],
		undo() {
			this._step(this._past, this._ahead, { isUndoing: true });
		},
		redo() {
			this._step(this._ahead, this._past, { isRedoing: true });
		},
		_step(from: { value: string; alt: number }[], to: { value: string; alt: number }[], way: object) {
			const step = from.pop();
			if (!step) return;
			to.push({ value: this._value, alt: this._altVersion });
			this._value = step.value;
			this._version++;
			this._altVersion = step.alt;
			for (const cb of [...this._changeListeners]) cb({ changes: [], ...way });
		},
		pushEditOperations(_before: any[], edits: { range: FakeRange; text: string }[]) {
			this._pushedEdits.push(edits);
			this._past.push({ value: this._value, alt: this._altVersion });
			this._ahead.length = 0;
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
			this._altVersion = ++this._lastAlt;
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
		registerRenameProvider: (lang: string, provider: any) => {
			renameProviders.set(lang, provider);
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

// Isolate dialogs.tsx with a real FIFO DialogQueue.unified export set so 3-OS alphabetical CI
// never collides with sibling view test files (C3-14), while keeping test handler overrides ergonomic.
const [viewDialogOverlay, setViewDialogOverlay] = createSignal<DialogOverlay | null>(null);
const viewDialogQueue = DialogQueue.unified(setViewDialogOverlay);
const currentDialogOverlay = () => viewDialogOverlay();
const finishDialogOverlay = (overlay: DialogOverlay, value: any) => viewDialogQueue.finishOverlay(overlay, value);
function drainDialogQueue() {
	for (let i = 0; i < 32; i++) {
		const active = currentDialogOverlay();
		if (!active) break;
		finishDialogOverlay(active, null);
		flush();
	}
}

let askCalls: { prompt: string; initial?: string }[] = [];
let askHandler: (prompt: string, initial?: string) => string | null | Promise<string | null> = () => null;
let chooseHandler: (prompt: string, options?: string[]) => string | null | Promise<string | null> = () => null;
let quickPickHandler: ((options: any) => any) | null = null;
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	currentDialogOverlay,
	finishDialogOverlay,
	Dialogs: () => null,
	FileBrowserModal: () => null,
	ask: async (prompt: string, initial?: string) => {
		askCalls.push({ prompt, initial });
		return askHandler(prompt, initial);
	},
	choose: async (prompt: string, options?: string[]) => chooseHandler(prompt, options),
	quickPick: async (options?: any) => (quickPickHandler ? quickPickHandler(options) : null),
	quickPickMany: async (options?: any) => (quickPickHandler ? quickPickHandler(options) : null),
	browseWorkspaceFile: async (options?: any) => viewDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
}));

const { connect } = await import("../src/view/backend");
const { resolveCommandKey, runCommand } = await import("../src/view/commands");
const { CenterTabStrip } = await import("../src/view/editor/CenterTabStrip");
const { clearEditorViewStates, EditorGroup, editors, folioDialectIndicator, pickSqlDialectFor } = await import("../src/view/editor/EditorGroup");
const {
	editorKeysOf,
	editorTakesKey,
	liveKeysNow,
	liveTakesKey,
	markdownCommandOn,
	markdownKeysNow,
	normalizeGlobalKeyForPlatform,
	readEditorKeys,
	resetEditorKeysForTest,
	shellCommandOn,
} = await import("../src/view/editor/editorKeys");
const { FileView, markdownEmbedFor } = await import("../src/view/editor/FileView");
const { pickLanguageMode } = await import("../src/view/editor/languagePicker");
const {
	formatFenceInModel,
	formatNonSslModel,
	provideNonSslDocumentFormattingEdits,
	provideNonSslRangeFormattingEdits,
} = await import("../src/view/editor/languages");
const { cycleRegionColor, REGION_PALETTE, regionColor } = await import("../src/view/editor/regions");
const { closeReview } = await import("../src/view/editor/Review");
const schemaHoverUrl = "../src/view/editor/schemaHover.ts";
const { getSchemaHoverProviders, openSchemaAtCursor } = (await import(`${schemaHoverUrl}?editorLspReal`)) as typeof import("../src/view/editor/schemaHover");
const { LEGEND, semanticRules, translateTokens } = await import("../src/view/editor/semantic");
const { packTabs, unpackTabs } = await import("../src/view/editor/sessionTabs");
const { toggleSslComment } = await import("../src/view/editor/sslComments");
const { installFormatterIndent, installPasteAndIndent } = await import("../src/view/editor/sslIndent");
const { tabLabels } = await import("../src/view/editor/tabs");
const { resetGrammarForTest } = await import("../src/view/editor/textmate");
const { bindable, defaultKeysForPlatform, effectiveKeys, keysOf } = await import("../src/view/keys");
const { FORMAT_WHOLE_UP_TO, minimalReplace, typedLead } = await import("../src/view/lsp/edits");
const {
	completionContext,
	diagnostics,
	lspAnswering,
	publishFindings,
	registerProviders,
	renameFailure,
	renameRefusal,
	session,
	sslFormatFailure,
	WORKSPACE_SYMBOL_CAP,
} = await import("../src/view/lsp/session");
const { itemsOf, MenuBar } = await import("../src/view/MenuBar");
const { applyGlobalShortcutRebind, planEditorShortcutConflict, planGlobalShortcutConflict } = await import("../src/view/Settings");
const {
	addWorkspaceFolder,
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
	removeWorkspaceFolder,
	reopenClosedTab,
	restoreTabs,
	save,
	saveAll,
	outlived,
	saveAllUnasked,
	dismiss,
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
const mockSettingsReply = () => ({ effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, problems: [] });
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
	drainDialogQueue();
	closeReview();
	resetGrammarForTest();
	clearEditorViewStates();
	fakeKeybindingItems = [];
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
	quickPickHandler = null;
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

	test("[REQ-09] what the editor closes by itself it also types over: no pair of two characters and one", async () => {
		const { monaco, loadLanguageConfiguration } = await import("../src/view/editor/monaco");
		const languages = monaco.languages as any;
		const { setLanguageConfiguration } = languages;
		const origFetch = globalThis.fetch;
		(globalThis as any).fetch = async (url: string) => new Response(readFileSync(join(import.meta.dir, "../src/view/public", url.replace(/^\//, ""))));
		let given: any;
		languages.setLanguageConfiguration = (_id: string, config: any) => ((given = config), { dispose() {} });
		try {
			await loadLanguageConfiguration();
		} finally {
			globalThis.fetch = origFetch;
			languages.setLanguageConfiguration = setLanguageConfiguration;
		}
		const pairs = given.autoClosingPairs.map((pair: any) => `${pair.open} ${pair.close}`);
		expect(pairs).toContain("( )");
		// "/*" put a ";" after the cursor that the one typed at the end of the comment did not replace: ";;".
		expect(pairs).not.toContain("/* ;");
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

	test("[REQ-22] the pane that has the keyboard is the one that commands are for, and a press that leaves it elsewhere changes nothing", async () => {
		const g = globalThis as any;
		const heard: any[] = [];
		let dispose = () => {};
		const was = snapshot(state).activeGroup;
		const active = Object.getOwnPropertyDescriptor(document, "activeElement");
		let has: any = null;
		Object.defineProperty(document, "activeElement", { configurable: true, get: () => has });
		g.__sslCaptureJsx = true;
		try {
			const pane: any = createRoot((d) => ((dispose = d), EditorGroup({ index: 1 })));
			const here = { ...makeDummyEl("section"), addEventListener: (...how: unknown[]) => void heard.push(how) };
			pane.props.ref(here);
			const on = (name: string) => heard.find(([type]) => type === name)!;
			/** The pane that commands are for after what is done, with the first one before. */
			const after = (done: () => void) => {
				setState((s) => { s.activeGroup = 0; });
				flush();
				done();
				flush();
				return state.activeGroup;
			};
			// A table's cell and a callout keep the press to themselves: only what listens on the way down hears it.
			expect(on("mousedown")[2]).toBe(true);
			const [press, comes] = [on("mousedown")[1], on("focusin")[1]];
			expect(after(comes)).toBe(1);
			has = { closest: () => null };
			expect(after(press)).toBe(1);
			has = { closest: () => here };
			expect(after(press)).toBe(1);
			// The keyboard is in the other pane. A box to tick here leaves it there, and Ctrl+S is for what is written in.
			has = { closest: () => ({}) };
			expect(after(press)).toBe(0);
			expect(after(() => pane.props.onMouseDown({ defaultPrevented: true }))).toBe(0);
			// A press that nothing keeps to itself is for this pane, also beside its text.
			expect(after(() => pane.props.onMouseDown({ defaultPrevented: false }))).toBe(1);
		} finally {
			delete g.__sslCaptureJsx;
			if (active) Object.defineProperty(document, "activeElement", active);
			else delete (document as any).activeElement;
			dispose();
			setState((s) => { s.activeGroup = was; });
			flush();
		}
	});

	test("[REQ-22] while a document is shown in its own view, the code editor behind it says nothing of where the cursor is", async () => {
		rpcHandler = (method) => (method === "read" ? { text: "a\nb\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		let dispose = () => {};
		const cursor = () => (flush(), { ...snapshot(state).cursor });
		try {
			for (const [path, says] of [["/ws/Said.md", { line: 21, column: 38 }], ["/ws/Said.ssl", { line: 2, column: 1 }]] as const) {
				await openFile(path, { keep: true });
				createRoot((d) => ((dispose = d), EditorGroup({ index: 0 })));
				flush();
				const editor = createdEditors.at(-1)!;
				for (const [what, told] of [["onDidChangeModel", undefined], ["onDidChangeCursorPosition", { position: { lineNumber: 2, column: 1 }, source: "model" }]] as const) {
					setState((s) => { s.activeGroup = 0; s.cursor = { line: 21, column: 38 }; });
					flush();
					editor._setPosition(2, 1);
					editor._tell(what, told);
					expect([path, what, cursor()]).toEqual([path, what, says]);
				}
				dispose();
			}
		} finally {
			dispose();
		}
	});

	test("[REQ-22] a line is brought into sight by the size the editor has now, not by the one it had behind another view", async () => {
		rpcHandler = (method) => (method === "read" ? { text: "a\nb\nc\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		await openFile("/ws/Marks.ssl", { keep: true });
		let dispose = () => {};
		try {
			createRoot((d) => ((dispose = d), EditorGroup({ index: 0 })));
			flush();
			const editor = createdEditors.at(-1)!;
			const did: string[] = [];
			editor.layout = () => void did.push("measured");
			editor.revealRangeInCenterIfOutsideViewport = () => void did.push("brought into sight");
			await openFile("/ws/Marks.ssl", { keep: true, reveal: { line: 3 } });
			flush();
			expect(did).toEqual(["measured", "brought into sight"]);
		} finally {
			dispose();
		}
	});

	test("[REQ-12] the tab of the open file stays in sight when the ones before it get a lock", async () => {
		rpcHandler = (method) => (method === "read" ? { text: "a\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		const was = snapshot(state).workspace;
		for (const path of ["/ws/a/Wide.ssl", "/ws/Seen.ssl"]) await openFile(path, { keep: true });
		flush();
		const g = globalThis as any;
		let [dispose, brought] = [() => {}, 0];
		g.__sslCaptureJsx = true;
		try {
			const walk = (node: any): void => {
				if (Array.isArray(node)) return node.forEach(walk);
				if (!node || typeof node !== "object") return;
				if (Array.isArray(node.props?.each) && typeof node.props.children === "function") return node.props.each.forEach((item: unknown) => walk(node.props.children(item, () => 0)));
				if (node.props?.role === "tab" && /Seen/.test(String(node.props.title))) node.props.ref({ scrollIntoView: () => void brought++ });
				walk(node.props?.children);
			};
			createRoot((d) => ((dispose = d), walk(EditorGroup({ index: 0 }))));
			const after = async (done: () => unknown) => (await settle(), (brought = 0), await done(), await settle(), brought > 0);
			const settle = async () => (flush(), await new Promise((r) => setTimeout(r, 5)));
			expect(await after(() => {})).toBe(false);
			const locked = (readOnly: boolean) => setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly }] }));
			expect(await after(() => locked(true))).toBe(true);
			// The same folders read again change no tab, and whoever has scrolled the strip stays where they are.
			expect(await after(() => locked(true))).toBe(false);
			expect(await after(() => locked(false))).toBe(true);
			// And when it is gone to, by its name in the Explorer or by Ctrl+Tab: no tab changes with that.
			expect(await after(() => openFile("/ws/a/Wide.ssl"))).toBe(false);
			expect(await after(() => openFile("/ws/Seen.ssl"))).toBe(true);
		} finally {
			delete g.__sslCaptureJsx;
			dispose();
			setState((s) => void (s.workspace = was));
			flush();
		}
	});

	test("[REQ-12] a click on a file's tab gives the keyboard to the file; the arrow keys keep it on the tabs", async () => {
		const { focusRequest } = await import("../src/view/state");
		rpcHandler = (method) => (method === "read" ? { text: "a\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		await openFile("/ws/TabA.ssl", { keep: true });
		await openFile("/ws/TabB.ssl", { keep: true });
		flush();
		const asked: string[] = [];
		const g = globalThis as any;
		let stop = () => {};
		let dispose = () => {};
		g.__sslCaptureJsx = true;
		try {
			const list: any[] = [];
			const walk = (node: any): void => {
				if (Array.isArray(node)) return node.forEach(walk);
				if (!node || typeof node !== "object") return;
				if (Array.isArray(node.props?.each) && typeof node.props.children === "function") return node.props.each.forEach((item: unknown) => walk(node.props.children(item, () => 0)));
				if (node.props?.role === "tab") list.push(node);
				walk(node.props?.children);
			};
			createRoot((d) => ((dispose = d), walk(EditorGroup({ index: 0 }))));
			flush();
			const tab = list.find((node) => node.props.role === "tab" && /TabA/.test(String(node.props.title)))!;
			stop = focusRequest.listen((target) => asked.push(target));
			const target = (button: unknown) => ({ target: { closest: () => button }, button: 0 });
			tab.props.onMouseDown(target(null));
			tab.props.onClick(target({}));
			flush();
			expect([state.groups[0]!.active, asked]).toEqual(["/ws/TabA.ssl", []]);
			tab.props.onClick(target(null));
			expect(asked).toEqual(["editor"]);
			const el = {};
			tab.props.onKeyDown({ target: el, currentTarget: el, key: "ArrowRight", preventDefault() {} });
			await new Promise((r) => setTimeout(r, 5));
			expect([state.groups[0]!.active, asked]).toEqual(["/ws/TabB.ssl", ["editor"]]);
		} finally {
			delete g.__sslCaptureJsx;
			stop();
			dispose();
		}
	});

	test("[REQ-12] a button that turns a file to another view gives the keyboard to that view, for scripts, plans, tables and documents alike", async () => {
		const { focusRequest, markdownMode, planMode, tableTextMode } = await import("../src/view/state");
		const { runCommand } = await import("../src/view/commands");
		const plan = JSON.stringify({ version: 1, title: "Read the gauges", nodes: [], edges: [] });
		rpcHandler = (method, args) => (method === "read" ? { text: String(args[0]).endsWith(".json") ? plan : "a\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		const g = globalThis as any;
		/** Who got the keyboard: the code editor, a document's page, or whichever other view stands there. */
		const got: string[] = [];
		const page = (css: string) => ({ dataset: {}, addEventListener() {}, focus: () => got.push(css === ".cm-md-host" ? "page" : css.includes(".table-view") && css.includes(".plan [tabindex]") ? "view" : css) });
		/** What is not there yet takes it once it is, and is asked for here. */
		const stop = focusRequest.listen((target) => got.push(target));
		/** The buttons beside the tabs, with what their file is shown as after each, and who got the keyboard then. */
		const pressed = async (path: string, shown: () => unknown) => {
			await openFile(path, { keep: true });
			flush();
			let dispose = () => {};
			g.__sslCaptureJsx = true;
			try {
				const buttons: any[] = [];
				const walk = (node: any, inSwitch = false): void => {
					if (Array.isArray(node)) return node.forEach((one) => walk(one, inSwitch));
					if (!node?.props || ("when" in node.props && !node.props.when)) return;
					if (inSwitch && node.type === "button") return void buttons.push(node);
					walk(node.props.children, inSwitch || node.props.class === "mode-switch");
				};
				const pane: any = createRoot((d) => ((dispose = d), EditorGroup({ index: 0 })));
				pane.props.ref({ ...makeDummyEl("section"), addEventListener() {}, querySelector: page });
				walk(pane);
				flush();
				createdEditors.at(-1)!.focus = () => void got.push("text");
				const after: unknown[] = [];
				// And the shortcut for it, which takes the view away that the keyboard is in.
				const ways = [...buttons.map((button) => [button.props.children, button.props.onClick] as const), ["Ctrl+B", () => runCommand("blocks")] as const];
				for (const [name, turn] of ways) {
					await new Promise((r) => setTimeout(r, 5));
					got.length = 0;
					turn();
					await new Promise((r) => setTimeout(r, 5));
					flush();
					after.push([name, shown(), [...new Set(got)].sort().join()]);
				}
				return after;
			} finally {
				delete g.__sslCaptureJsx;
				dispose();
			}
		};
		try {
			expect(await pressed("/ws/Stage.ssl", () => state.groups[0]!.mode ?? "text")).toEqual([["Text", "text", "editor,text"], ["Blocks", "blocks", "editor"], ["Ctrl+B", "text", "editor,text"]]);
			expect(await pressed("/ws/Gauge.plan.json", () => planMode("/ws/Gauge.plan.json", 0))).toEqual([["Source", "source", "editor,text"], ["Text", "text", "editor,view"], ["Chart", "chart", "editor,view"], ["Ctrl+B", "text", "editor,view"]]);
			expect(await pressed("/ws/Stations.csv", () => tableTextMode("/ws/Stations.csv", 0))).toEqual([["Text", true, "editor,text"], ["Table", false, "editor,view"], ["Ctrl+B", true, "editor,text"]]);
			expect(await pressed("/ws/Levels.md", () => markdownMode("/ws/Levels.md", 0))).toEqual([["Source", "source", "editor,text"], ["Live", "live", "editor,page"], ["Read", "read", "editor,page"], ["Ctrl+B", "live", "editor,page"]]);
		} finally {
			stop();
			setState((s) => { s.groups[0]!.mode = "text"; });
			flush();
		}
	});

	test("[REQ-12] what is opened to be worked on gets the keyboard; a look at a file from a list leaves it in the list", async () => {
		const { focusRequest } = await import("../src/view/state");
		rpcHandler = (method) => (method === "read" ? { text: "a\n", mtime: 1, encoding: "utf-8" } : method === "settings" ? mockSettingsReply() : null);
		const asked: string[] = [];
		const stop = focusRequest.listen((target) => asked.push(target));
		const after = async (opening: Promise<unknown>) => (await opening, flush(), asked.splice(0).length > 0);
		try {
			expect(await after(openFile("/ws/Levels.ssl", { keep: true }))).toBe(true);
			// It was open already, with the keyboard somewhere else: asked for by name, it gets it all the same.
			expect(await after(openFile("/ws/Levels.ssl", { keep: true }))).toBe(true);
			expect(await after(openFile("/ws/Rain.ssl", { preview: true }))).toBe(false);
			expect(await after(openFile("/ws/Snow.ssl", { quiet: true }))).toBe(false);
			expect(await after(openFile("/ws/Wells.ssl", { keep: true, reveal: { line: 1, column: 1, preserveFocus: true } }))).toBe(false);
		} finally {
			stop();
		}
	});

	test("[REQ-23] [KNOB-03] B8: Folio dialect indicator renders fixed read-only badge for .pks/.pkb/.pls/.pgsql/.mysql and switchable control for generic .sql / SQL .ds", async () => {
		// Verify all 5 fixed-dialect extensions and explicit language IDs vs switchable generic .sql via EditorGroup's real helper.
		expect(fixedSqlDialectFor("/ws/pkg.pks", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/pkg.pkb", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/proc.pls", "sql")).toBe("plsql");
		expect(fixedSqlDialectFor("/ws/q.pgsql", "sql")).toBe("postgresql");
		expect(fixedSqlDialectFor("/ws/q.mysql", "sql")).toBe("mysql");
		expect(fixedSqlDialectFor("/ws/untitled", "pgsql")).toBe("postgresql");
		expect(fixedSqlDialectFor("/ws/untitled", "mysql")).toBe("mysql");
		expect(fixedSqlDialectFor("/ws/generic.sql", "sql")).toBeNull();
		expect(fixedSqlDialectFor("/ws/Orders.ds", "sql")).toBeNull();

		const pgInd = folioDialectIndicator("/ws/q.pgsql", "pgsql", "tsql");
		expect(pgInd.fixed).toBe(true);
		expect(pgInd.id).toBe("postgresql");
		expect(pgInd.title).toContain("fixed by file type");
		const plInd = folioDialectIndicator("/ws/pkg.pks", "sql", "tsql");
		expect(plInd.fixed).toBe(true);
		expect(plInd.id).toBe("plsql");
		const genericInd = folioDialectIndicator("/ws/generic.sql", "sql", "tsql");
		expect(genericInd.fixed).toBe(false);
		expect(genericInd.id).toBe("tsql");
		expect(genericInd.title).toContain("Click to switch");

		// Behavioral guard: pickSqlDialectFor refuses fixed-dialect files without even opening the menu!
		let pickerOpened = 0;
		expect(
			await pickSqlDialectFor("/ws/q.pgsql", "postgresql", { x: 0, y: 0 }, async () => {
				pickerOpened++;
				return "MySQL";
			}),
		).toBe(false);
		expect(pickerOpened).toBe(0);

		// Behavioral Solid 2.0.3 live mount for both fixed-dialect and switchable SQL tabs with zero runtime diagnostics.
		rpcHandler = (method) => {
			if (method === "read") return { text: "SELECT 1;\n", mtime: 1, encoding: "utf-8" };
			if (method === "linksTo") return [];
			if (method === "settings") return mockSettingsReply();
			return null;
		};
		await openFile("/ws/q.pgsql");
		await openFile("/ws/generic.sql");
		const diags = await captureSolidDiagnostics(() => {
			const dispose = createRoot((d) => {
				EditorGroup({ index: 0 });
				return d;
			});
			try {
				flush();
				setState((s) => {
					s.groups[0]!.active = "/ws/q.pgsql";
				});
				flush();
			} finally {
				dispose();
			}
		});
		expect(diags).toEqual([]);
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
		expect(askCalls.at(-1)?.initial).toBe("/ws/Untitled-1.sql");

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

	test("[REQ-10] a line that another program writes is no Enter: nothing is indented for it, nor for a ; that comes from there", async () => {
		const { writeAnew } = await import("../src/view/editor/writeAnew");
		setState((s) => {
			s.lsp = { state: "running" };
			s.settings.indentOnType = true;
		});
		flush();
		let asked = 0;
		const origFormatText = session.formatText.bind(session);
		Object.defineProperty(session, "answering", { configurable: true, get: () => true });
		(session as any).formatText = async () => (asked++, "\tsslStudioIndentProbe;\n");
		const text = ":IF bOk;\nx := 1;\n:ENDIF;\n:RETURN 1\n";
		const model = createFakeModel(text, "ssl", makeUri("file", "/ws/elsewhere.ssl"));
		const disp = installFormatterIndent({
			getModel: () => model,
			hasTextFocus: () => true,
			getOption: () => false,
			getSelections: () => [new FakeSelection(2, 5, 2, 5)],
			pushUndoStop() {},
			onDidChangeModelContent: (fn: any) => model.onDidChangeContent(fn),
			executeEdits: () => (asked++, true),
		} as any);
		try {
			writeAnew(model, text.replace(":RETURN", "\n:RETURN"), []);
			writeAnew(model, model.getValue().replace(":RETURN 1", ":RETURN 1;"), []);
			await sleep(15);
			expect([model.getValue(), asked]).toEqual([":IF bOk;\nx := 1;\n:ENDIF;\n\n:RETURN 1;\n", 0]);
			// The same change by hand is one.
			model.pushEditOperations([], [{ range: { startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 1 }, text: "\n" }], () => null);
			await sleep(15);
			expect(asked).toBeGreaterThan(0);
		} finally {
			disp.dispose();
			(session as any).formatText = origFormatText;
			delete (session as any).answering;
			model.dispose();
		}
	});

	test("[REQ-10] Enter under a line that opens a block goes one level in at once, and a ; that ends one takes its line back out, with nothing asked and the formatter's indentation off", async () => {
		const { loadGrammar, resetGrammarForTest } = await import("../src/view/editor/textmate");
		const origFetch = globalThis.fetch;
		(globalThis as any).fetch = async (url: string) => new Response(readFileSync(join(import.meta.dir, "../src/view/public", url.replace(/^\//, ""))));
		let grammar!: Awaited<ReturnType<typeof loadGrammar>>;
		try {
			grammar = await loadGrammar();
		} finally {
			globalThis.fetch = origFetch;
		}
		const orig = { formatText: session.formatText, blockWords: session.blockWords };
		let formatCalls = 0;
		(session as any).formatText = async (text: string) => (formatCalls++, text);
		(session as any).blockWords = async () => ({
			hold: new Set([":IF", ":ELSE", ":PROCEDURE", ":CASE"]),
			begin: new Set([":IF", ":PROCEDURE", ":BEGINCASE"]),
			turn: new Set([":ELSE", ":CASE"]),
			end: new Set([":ENDIF", ":ENDPROC", ":ENDCASE"]),
		});
		type Options = { spaces?: number; locked?: boolean; edited?: number; before?: string };
		/** Presses Enter at the end of each line given, as the editor does with `autoIndent: "keep"`, and gives the text it leaves. */
		const enter = (text: string, at: number[], options: Options = {}) => {
			const lines = text.split("\n");
			for (const line of [...at].sort((a, b) => b - a)) lines.splice(line, 0, /^\s*/.exec(lines[line - 1]!)![0]);
			return pressed("\n", lines, [...at].sort((a, b) => a - b).map((line, i) => line + i + 1), options);
		};
		/** Types ";" at the end of each line given, or before what `before` says is left of the line, and gives the text it leaves. */
		const end = (text: string, at: number[], options: Options = {}) => {
			const after = options.before ?? "";
			return pressed(";", text.split("\n").map((line, i) => (at.includes(i + 1) ? `${line.slice(0, line.length - after.length)};${after}` : line)), at, options);
		};
		/** Has a model read by the grammar. As the editor's own: an edit leaves the lines under it unread, and reading a line reads those above it. */
		const readable = (model: any, stale: Set<number>) => {
			model.tokenization = {
				isCheapToTokenize: (line: number) => ![...stale].some((old) => old < line),
				forceTokenization: (line: number) => void stale.forEach((old) => old <= line && stale.delete(old)),
				getLineTokens(line: number) {
					let stack: any = null;
					for (const above of model.getLinesContent().slice(0, line - 1)) stack = grammar.tokenizeLine2(above, stack, 500).ruleStack;
					const { tokens } = grammar.tokenizeLine2(model.getLineContent(line), stack, 500);
					return {
						getCount: () => tokens.length / 2,
						getEndOffset: (i: number) => tokens[i * 2 + 2] ?? model.getLineContent(line).length,
						getStandardTokenType: (i: number) => (tokens[i * 2 + 1]! & 0x300) >>> 8,
					};
				},
				getTokenTypeIfInsertingCharacter(line: number, column: number, put: string) {
					let stack: any = null;
					for (const above of model.getLinesContent().slice(0, line - 1)) stack = grammar.tokenizeLine2(above, stack, 500).ruleStack;
					const text = model.getLineContent(line);
					const { tokens } = grammar.tokenizeLine2(text.slice(0, column - 1) + put + text.slice(column - 1), stack, 500);
					const at = [...tokens.keys()].filter((i) => i % 2 === 0 && tokens[i]! <= column - 1).at(-1)!;
					return (tokens[at + 1]! & 0x300) >>> 8;
				},
			};
			return model;
		};
		const pressed = async (key: string, lines: string[], at: number[], options: Options) => {
			const model = createFakeModel(lines.join("\n"), "ssl", makeUri("file", "/ws/enter.ssl"));
			if (options.spaces) model.updateOptions({ insertSpaces: true, tabSize: options.spaces });
			readable(model, new Set([...at, ...(options.edited ? [options.edited] : [])]));
			let cb!: (e: any) => void;
			let cursors = at.map((line) => [line, model.getLineMaxColumn(line) - (options.before?.length ?? 0)] as const).map(([line, column]) => new FakeSelection(line, column, line, column));
			const disp = installFormatterIndent({
				getModel: () => model,
				hasTextFocus: () => true,
				getOption: () => options.locked ?? false,
				getSelections: () => cursors,
				pushUndoStop() {},
				onDidChangeModelContent: (fn: any) => ((cb = fn), { dispose() {} }),
				executeEdits: (_: string, edits: any[], after: () => any[]) => {
					const now = model.getLinesContent();
					for (const { range, text: put } of edits) now[range.startLineNumber - 1] = now[range.startLineNumber - 1].slice(0, range.startColumn - 1) + put + now[range.startLineNumber - 1].slice(range.endColumn - 1);
					model.setValue(now.join("\n"));
					cursors = after();
					return true;
				},
			} as any);
			for (const told of (session as any).readyListeners) told();
			await sleep(1);
			cb({ changes: at.map(() => ({ text: key, rangeLength: 0 })) });
			// No timer, no answer awaited: it is done before anything else can happen.
			await Promise.resolve();
			const out = { text: model.getValue(), cursors: cursors.map((c) => [c.positionLineNumber, c.positionColumn]) };
			disp.dispose();
			model.dispose();
			return out;
		};
		try {
			setState((s) => {
				s.settings.indentOnType = false;
			});
			flush();
			expect(await enter("\t:IF a;", [1])).toEqual({ text: "\t:IF a;\n\t\t", cursors: [[2, 3]] });
			expect((await enter("  :if a;", [1], { spaces: 2 })).text).toBe("  :if a;\n    ");
			// A comment after it, a ";" in a string, and a condition over several lines, from which the block goes in once.
			expect((await enter(':IF a == ";"; /* why;', [1])).text).toBe(':IF a == ";"; /* why;\n\t');
			expect(await enter(":IF a\n\t\t.AND. b;", [2])).toEqual({ text: ":IF a\n\t\t.AND. b;\n\t", cursors: [[3, 2]] });
			// Two cursors, each by its own line, whichever was put there first.
			expect((await enter(":IF a;\nx := 1;\n:ELSE;", [3, 1])).text).toBe(":IF a;\n\t\nx := 1;\n:ELSE;\n\t");
			expect(await enter(":IF a;\nx := 1;\n:ELSE;", [1, 3])).toEqual({ text: ":IF a;\n\t\nx := 1;\n:ELSE;\n\t", cursors: [[2, 2], [5, 2]] });
			// A line above was changed a moment ago, and has not been read again yet: typing fast is no reason to stay.
			expect((await enter("x := 1;\ny := 1;\n:IF a;", [3], { edited: 1 })).text).toBe("x := 1;\ny := 1;\n:IF a;\n\t");
			// Everything else keeps the indentation of the line above, as it did.
			for (const text of ["\tx := 1;", "\t:ENDIF;", "\t:IF a", ":IF a; x := 1; :ENDIF;", '\ts := "', "/* :IF a;", 's := "\n\t:IF a;', ""]) {
				const last = text.split("\n").length;
				expect((await enter(text, [last])).text).toBe(`${text}\n${/^\s*/.exec(text.split("\n")[last - 1]!)![0]}`);
			}
			expect((await enter(":IF a;", [1], { locked: true })).text).toBe(":IF a;\n");
			// Code that Enter takes down with it goes where it belongs (ADR 0090), and the cursor stays in front of it.
			const down = (text: string, code: string) => {
				const lines = text.split("\n");
				const own = /^\s*/.exec(lines.at(-1)!)![0];
				return pressed("\n", [...lines, own + code], [lines.length + 1], { before: code });
			};
			expect(await down("\t:IF a;", "x := 1;")).toEqual({ text: "\t:IF a;\n\t\tx := 1;", cursors: [[2, 3]] });
			expect(await down(":PROCEDURE A;\n\tx := 1;", ":ENDPROC;")).toEqual({ text: ":PROCEDURE A;\n\tx := 1;\n:ENDPROC;", cursors: [[3, 1]] });
			expect((await down(":IF a;\n\tx := 1;", ":ELSE;")).text).toEndWith("\n:ELSE;");
			// ":ENDIF;" was typed in front of code, and only Enter leaves it alone on its line: it goes out, and the code with it.
			expect((await down("\t:IF a;\n\t\tx := 1;\n\t\t:ENDIF;", "y := 1;")).text).toBe("\t:IF a;\n\t\tx := 1;\n\t:ENDIF;\n\ty := 1;");
			// The code brought its own tab along, and got that of the line above as well.
			expect((await down("\tx := 1;", "\ty := 1;")).text).toBe("\tx := 1;\n\ty := 1;");
			// In the middle of a statement, under an empty line and in a comment nothing is known of where it belongs.
			for (const [text, code] of [["\tx :=", "\t1;"], ["\t", "y := 1;"], ["\t/* why", "\tso;"]] as const) expect((await down(text, code)).text).toBe(`${text}\n\t${code}`);

			// The line goes level with its own block, over blocks that have ended, and the cursor stays behind the ";".
			expect(await end(":IF a;\n\tx := 1;\n\t:ENDIF", [3])).toEqual({ text: ":IF a;\n\tx := 1;\n:ENDIF;", cursors: [[3, 8]] });
			expect((await end("\t:if a;\n\t\t:IF b;\n\t\t\tx := 1;\n\t\t:ELSE;\n\t\t:ENDIF;\n\t\t:else", [6])).text).toEndWith("\n\t:else;");
			expect((await end(":BEGINCASE;\n:CASE a;\n\tx := 1;\n\t:CASE b", [4])).text).toEndWith("\n:CASE b;");
			expect((await end("  :IF a;\n    :IF b; x := 1; :ENDIF;\n    :ENDIF", [3], { spaces: 2 })).text).toEndWith("\n  :ENDIF;");
			// Code in a string or a comment is no block.
			expect((await end(':IF a;\n\ts := ":IF b;";\n\t/* :IF c;\n\t:ENDIF', [4])).text).toEndWith("\n:ENDIF;");
			// Two cursors, and an edit further up that has not been read again yet.
			expect((await end(":IF a;\n\t:ENDIF\n:IF b;\n\t:ENDIF", [2, 4])).text).toBe(":IF a;\n:ENDIF;\n:IF b;\n:ENDIF;");
			expect((await end("x := 1;\n:IF a;\n\t:ENDIF", [3], { edited: 1 })).text).toEndWith("\n:ENDIF;");
			// Out and never in; nothing that ends no block, has none to end, or is not alone on its line or finished.
			for (const text of ["\t:IF a;\n:ENDIF", "\t:IF a;\n    :ENDIF", ":IF a;\n\tx := 1", "\t:ENDIF", ":IF a;\n\tx := 1; :ENDIF", ':IF a;\n\ts := ":ENDIF', ":IF a;\n\t:ENDIF; /* why"]) expect((await end(text, [text.split("\n").length])).text).toBe(`${text};`);
			expect((await end(":IF a;\n\t:ENDIF x", [2], { before: " x" })).text).toBe(":IF a;\n\t:ENDIF; x");
			expect((await end(":IF a;\n\t:ENDIF", [2], { locked: true })).text).toBe(":IF a;\n\t:ENDIF;");
			expect(formatCalls).toBe(0);

			// "Paste and Indent": `¦` is the cursor, or the two ends of what is selected.
			const { monaco } = await import("../src/view/editor/monaco");
			const { createModel } = monaco.editor;
			const page = new EventTarget();
			const paste = async (text: string, copied: string | null, options: Options & { language?: string; lineOf?: string; twice?: boolean } = {}) => {
				const [a, b = a] = [...text.matchAll(/¦/g)].map((mark, i) => {
					const above = text.slice(0, mark.index).replaceAll("¦", "").split("\n");
					return i < 2 ? { line: above.length, column: above.at(-1)!.length + 1 } : null!;
				});
				const model = readable(createFakeModel(text.replaceAll("¦", ""), options.language ?? "ssl", makeUri("file", "/ws/paste.ssl")), new Set());
				if (options.spaces) model.updateOptions({ insertSpaces: true, tabSize: options.spaces });
				let action: any;
				let plain = "";
				let held: any = null;
				Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => (copied === null ? Promise.reject(new Error("no")) : copied) } });
				(monaco.editor as any).createModel = (own: string, language: string) => readable(createFakeModel(own, language, makeUri("inmemory", "/paste")), new Set());
				const disp = installPasteAndIndent({
					addAction: (each: any) => ((action = each), { dispose() {} }),
					getModel: () => held ?? model,
					getContainerDomNode: () => ({ ownerDocument: page }),
					hasTextFocus: () => true,
					getOption: () => options.locked ?? false,
					getSelections: () => [held ? new FakeSelection(2, 2, 2, 2) : new FakeSelection(a!.line, a!.column, b!.line, b!.column), ...(options.twice && !held ? [new FakeSelection(1, 1, 1, 1)] : [])],
					getPosition: () => ({ lineNumber: 1, column: 1 }),
					pushUndoStop() {},
					revealPositionInCenterIfOutsideViewport() {},
					trigger: (_: string, how: string, { text: put, pasteOnNewLine }: any) => void (plain = `${how}${pasteOnNewLine ? " above" : ""} ${put}`),
					executeEdits: (_: string, [{ range, text: put }]: any[]) => {
						const now = model.getLinesContent();
						model.setValue([...now.slice(0, range.startLineNumber - 1), now[range.startLineNumber - 1].slice(0, range.startColumn - 1) + put + now[range.endLineNumber - 1].slice(range.endColumn - 1), ...now.slice(range.endLineNumber)].join("\n"));
						return true;
					},
				} as any);
				// Copied from this editor before, from the second line of another file, with nothing chosen or with something.
				if (options.lineOf !== undefined) held = createFakeModel(options.lineOf, "ssl", makeUri("file", "/ws/from.ssl"));
				if (options.lineOf !== undefined) page.dispatchEvent(new Event("copy"));
				held = null;
				await action.run();
				disp.dispose();
				return plain || model.getValue();
			};
			const block = ":IF b;\n\t\t\ty := 1;\n\n\t\t:ENDIF;";
			try {
				const learned = installFormatterIndent({ onDidChangeModelContent: () => ({ dispose() {} }) } as any);
				await sleep(1);
				learned.dispose();
				// Where Enter has put the cursor, at the start of an empty line, and over what is selected.
				expect(await paste(":IF a;\n\t¦\n:ENDIF;", block)).toBe(":IF a;\n\t:IF b;\n\t\ty := 1;\n\n\t:ENDIF;\n:ENDIF;");
				expect(await paste(":IF a;\n¦\n:ENDIF;", block)).toBe(":IF a;\n\t:IF b;\n\t\ty := 1;\n\n\t:ENDIF;\n:ENDIF;");
				expect(await paste(":IF a;\n\t¦x := 1;\n\tz := 1;¦\n:ENDIF;", block)).toBe(":IF a;\n\t:IF b;\n\t\ty := 1;\n\n\t:ENDIF;\n:ENDIF;");
				// A line that brought its own tab does not get another one.
				expect(await paste(":IF a;\n\t¦", "\ty := 1;")).toBe(":IF a;\n\ty := 1;");
				// In front of the indentation that the line has already, it takes the place of that.
				expect(await paste(":IF a;\n¦\t\n:ENDIF;", "y := 1;")).toBe(":IF a;\n\ty := 1;\n:ENDIF;");
				// Whole lines in front of code leave that code in its place.
				expect(await paste("\tx := 1;\n\t¦z := 1;", "a := 1;\r\nb := 1;\r\n")).toBe("\tx := 1;\n\ta := 1;\n\tb := 1;\n\tz := 1;");
				// Over whole lines, up to the beginning of the next one or into its blanks: that one keeps its own.
				for (const end of ["¦\t", "\t¦"]) expect(await paste(`:IF a;\n\t¦x := 1;\n${end}z := 1;`, "a := 1;\n")).toBe(":IF a;\n\ta := 1;\n\tz := 1;");
				// The end of a block goes to its beginning, wherever the cursor stands.
				expect(await paste(":IF a;\n\tx := 1;\n\t¦", ":ELSE;\n\ty := 1;")).toBe(":IF a;\n\tx := 1;\n:ELSE;\n\ty := 1;");
				expect(await paste("  :IF a;\n¦", "\ty := 1;\n\t\tz := 1;", { spaces: 2 })).toBe("  :IF a;\n    y := 1;\n      z := 1;");
				// Another language goes by its lines, and an open bracket.
				expect(await paste('{\n¦\n}', '"a": {\n\t\t\t"b": 1\n\t\t}', { language: "json" })).toBe('{\n\t"a": {\n\t\t"b": 1\n\t}\n}');
				// What a string says stays: only the code around it moves. SQL that was laid out with the code moves with it.
				const letter = 'sText := "Dear reader,\nthe gauge at the ford\n   \n  Level: 3 cm";';
				expect(await paste(":IF a;\n\t:IF b;\n\t\t¦", `${letter}\nx := 1;`)).toBe(`:IF a;\n\t:IF b;\n\t\t${letter}\n\t\tx := 1;`);
				// It stays too where it is set in like code, by a blank or by tabs: only SQL is laid out with the code.
				for (const said of ['sText := "Level of the well\n\t\tis high";', 'sText := "Level\n is high";', 'sText := "Select a well\n\t\tfrom the list";', 'sText := "Close the valve\n\t\tOR call the office";', 'sText := "Level = high\n\t\tat the ford";', 'sText := "\n\t\tFROM: the office\n\t\tTO: the field";']) expect(await paste(":IF a;\n\t:IF b;\n\t\t¦", said)).toBe(`:IF a;\n\t:IF b;\n\t\t${said}`);
				for (const [begins, goesOn] of [["select LEVEL", "from LEVELS"], ["Select Level", "From Levels Where Well = ?"], [" where DEPTH > 10", "and SITE = ?"], [" order by WELL,", "LEVEL"], ["with latest as (", "select max(DAY) from LEVELS)"], ["exec RECALC", "@SITE = ?"]]) expect(await paste(":IF a;\n\t:IF b;\n\t\t¦", `sSql := "${begins}\n\t\t${goesOn}";`)).toBe(`:IF a;\n\t:IF b;\n\t\tsSql := "${begins}\n\t\t\t${goesOn}";`);
				expect(await paste(":IF a;\n\t¦", 'sSql := "\n\t\t\tSELECT A\n\n\t\t\t\tFROM B\n\t\t";\n\t\tx := 1;')).toBe(':IF a;\n\tsSql := "\n\t\tSELECT A\n\n\t\t\tFROM B\n\t";\n\tx := 1;');
				expect(await paste(":IF a;\n\t¦", "\u00a0x := 1;\n\u00a0y := 1;")).toBe(":IF a;\n\t\u00a0x := 1;\n\t\u00a0y := 1;");
				// Into a string it goes by its lines: SQL has no ";" at their ends.
				const query = "SELECT WELL,\n\t\t\tLEVEL\n\t\tFROM LEVELS";
				expect(await paste('\tsSql := "\n¦\n\t";', query)).toBe('\tsSql := "\n\t\tSELECT WELL,\n\t\t\tLEVEL\n\t\tFROM LEVELS\n\t";');
				expect(await paste('\tsSql := "\n\t\t\t-- all\n¦\n\t";', query)).toBe('\tsSql := "\n\t\t\t-- all\n\t\t\tSELECT WELL,\n\t\t\t\tLEVEL\n\t\t\tFROM LEVELS\n\t";');
				// Within a statement: where the line that is written over stood, or the one above, or one level in from its first.
				expect(await paste("aAll := {\n\t\t1,\n¦\t\t2,\n\t\t3,¦\n\t\t4};", "\t20,\n\t30,")).toBe("aAll := {\n\t\t1,\n\t\t20,\n\t\t30,\n\t\t4};");
				expect(await paste("aAll := {\n\t\t1,\n¦\t\t\t2,¦\n\t\t4};", "20,")).toBe("aAll := {\n\t\t1,\n\t\t\t20,\n\t\t4};");
				expect(await paste("aAll := {1,\n\t\t2,\n¦", "3,\n\t\t\t4};")).toBe("aAll := {1,\n\t\t2,\n\t\t3,\n\t\t4};");
				expect(await paste("aAll := {1,\n\t\t2,\n¦", "Sum(3,\n\t\t\t4),\n\t\t5};")).toBe("aAll := {1,\n\t\t2,\n\t\tSum(3,\n\t\t\t4),\n\t\t5};");
				expect(await paste("\tnAll := 1 +\n¦", "2;")).toBe("\tnAll := 1 +\n\t\t2;");
				// A line that was copied with nothing chosen goes above the one with the cursor, as with Ctrl+V, and tears none.
				expect(await paste(":IF a;\n\tnTwo := ¦1;", "nOne := 1;\r\n", { lineOf: ":IF b;\nnOne := 1;" })).toBe(":IF a;\n\tnOne := 1;\n\tnTwo := 1;");
				expect(await paste("nTwo := ¦1;", "nOne := 1;\n", { lineOf: "x := 1;\ny := 1;" })).toBe("paste nOne := 1;\n");
				// With several cursors the plain paste does it, which puts such a line above each.
				expect(await paste("nTwo := ¦1;", "nOne := 1;\n", { lineOf: ":IF b;\nnOne := 1;", twice: true })).toBe("paste above nOne := 1;\n");
				// Behind text it goes in as it is, and in a file that is locked not at all.
				expect(await paste("x := ¦", block)).toBe(`paste ${block}`);
				expect(await paste("\t¦", block, { locked: true })).toBe("\t");
				expect(await paste("\t¦", null)).toBe("\t");
				expect(snapshot(state).notices.at(-1)!.text).toContain("Paste with the keyboard");
			} finally {
				(monaco.editor as any).createModel = createModel;
			}
		} finally {
			Object.assign(session, orig);
			resetGrammarForTest();
		}
	});

	test("[REQ-04] The right button on a parameter's name shown between the code opens the editor's menu, and leaves the keyboard there", async () => {
		const { installMenuOnHints } = await import("../src/view/editor/hintMenu");
		const { monaco } = await import("../src/view/editor/monaco");
		(monaco.editor as any).MouseTargetType = { CONTENT_TEXT: 6, CONTENT_EMPTY: 7 };
		const did: string[] = [];
		let press!: (e: any) => void;
		installMenuOnHints({
			onContextMenu: (hear: any) => ((press = hear), { dispose() {} }),
			focus: () => did.push("keyboard"),
			getSelections: () => [{ containsPosition: ({ lineNumber }: any) => lineNumber === 3 }],
			setPosition: ({ lineNumber, column }: any) => did.push(`${lineNumber}:${column}`),
			getContribution: (id: string) => id === "editor.contrib.contextmenu" && { showContextMenu: (at: string) => did.push(`menu ${at}`) },
		} as any);
		const at = (type: number, lineNumber: number, column: number, injectedText: object | null) => {
			did.length = 0;
			press({ event: "here", target: { type, position: { lineNumber, column }, detail: { injectedText } } });
			return [...did];
		};
		expect(at(6, 7, 25, {})).toEqual(["keyboard", "7:25", "menu here"]);
		// What is chosen stays chosen, and the text itself has the library's own menu.
		expect(at(6, 3, 5, {})).toEqual(["keyboard", "menu here"]);
		expect([at(6, 7, 25, null), at(7, 7, 25, null)]).toEqual([[], []]);
	});

	test("[REQ-25] A jump ends the step that Ctrl+Z takes back, and the editor's own indentation leaves a line with the cursor", async () => {
		const { installUndoStops } = await import("../src/view/editor/undoStops");
		const lines = ["x := 1;", "\t", "\t\t", "y := 1;"];
		const done: string[] = [];
		const model: any = {
			_trimAutoWhitespaceLines: [2, 3],
			getLineCount: () => lines.length,
			getLineContent: (line: number) => lines[line - 1],
			getLineMaxColumn: (line: number) => lines[line - 1]!.length + 1,
			popStackElement: () => done.push("reopen"),
			pushStackElement: () => done.push("end"),
			pushEditOperations: (_: unknown, edits: any[]) => done.push(...edits.map((e) => `empty ${e.range.startLineNumber}:${e.range.startColumn}-${e.range.endColumn}`)),
		};
		let moved!: (e: any) => void;
		let unsaved = true;
		const stops = installUndoStops({ getModel: () => model, onDidChangeCursorSelection: (fn: any) => ((moved = fn), { dispose() {} }) } as any, () => unsaved);
		const to = (line: number, was = 5, now = 5) => {
			done.length = 0;
			moved({ selection: new FakeSelection(line, 1, line, 1), secondarySelections: [], modelVersionId: now, oldModelVersionId: was });
			return [...done];
		};
		// Typing moves the cursor too, and is one step with what was typed before it.
		expect(to(4, 4, 5)).toEqual([]);
		// A file that was just saved is not made unsaved by a look at another line.
		unsaved = false;
		expect(to(4)).toEqual(["end"]);
		unsaved = true;
		// Line 3 still has the cursor. Line 2 goes with the step that indented it, and only once.
		expect(to(3)).toEqual(["reopen", "empty 2:1-2", "end"]);
		expect(to(4)).toEqual(["end"]);
		stops.dispose();
		// It is the editor's own word for these lines: without it nothing is emptied, and this would not be noticed.
		expect(readFileSync(join(import.meta.dir, "../node_modules/monaco-editor/esm/vs/editor/common/model/textModel.js"), "utf8")).toContain("this._trimAutoWhitespaceLines = result.trimAutoWhitespaceLineNumbers");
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

	test("[REQ-22] [REQ-23] [REQ-24] [KNOB-10] [ERR-07] [ERR-14] Regions palette, tab labels, sessionTabs, schemaHover/copyForDesigner, partial MD fence & disposed guards", async () => {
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
				await allAnswered();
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

		// With the keyboard in a cell or a callout: what works on the text's cursor, which is out of sight, is not for it.
		const cell: any = { matches: (which: string) => which.includes(".cm-tbl-cell-input"), closest: () => null, readOnly: false };
		const selectionMenu = MENU_BAR.find((m) => m.name === "Selection")!;
		const g = globalThis as any;
		const boxes = ["HTMLInputElement", "HTMLTextAreaElement"].map((name) => [name, g[name]] as const);
		for (const [name, kind] of boxes) g[name] = kind ?? class {};
		const inCell = new Map([...flattenItems(itemsOf(editMenu.entries, cell)), ...flattenItems(itemsOf(selectionMenu.entries, cell))]);
		for (const [name, kind] of boxes) kind ? (g[name] = kind) : delete g[name];
		for (const label of ["Toggle line comment", "Toggle block comment", "Expand selection", "Copy line down", "Move line up", "Duplicate selection", "Join lines", "Add cursor below"]) {
			expect([label, inCell.get(label)?.why]).toEqual([label, "For the code: the keyboard is in a text box"]);
		}
		for (const label of ["Undo", "Find", "Replace", "Select all", "Select all occurrences"]) expect([label, inCell.get(label)?.why ?? ""]).toEqual([label, ""]);

		// On the table itself, with cells marked or after a click beside them: Copy, Cut and Paste are for the cells, and what writes at the
		// text's cursor is for nobody. The same for the app's own commands from a cell.
		const { NOT_FROM_A_BOX } = await import("../src/view/editor/liveBridge");
		const onTable = (marked: boolean, read = false) => {
			const card: any = { closest: (which: string) => (which.includes(".cm-md-table-card") ? card : null), classList: { contains: (name: string) => read && name === "is-read" }, dataset: { hasRange: String(marked) } };
			return new Map([editMenu, selectionMenu].flatMap((menu) => [...flattenItems(itemsOf(menu.entries, null, { from: card }))]));
		};
		for (const marked of [true, false]) {
			const all = onTable(marked);
			const why = (label: string) => all.get(label)?.why ?? "";
			expect([why("Copy"), why("Cut"), why("Select all"), why("Insert template…")]).toEqual([marked ? "" : NOT_FROM_A_BOX, marked ? "" : NOT_FROM_A_BOX, "", NOT_FROM_A_BOX]);
		}
		expect(["Copy", "Cut", "Paste"].map((label) => onTable(true, true).get(label)?.why ?? "")).toEqual(["", NOT_FROM_A_BOX, NOT_FROM_A_BOX]);
		expect(onTable(true).get("Paste")?.why ?? "").not.toBe(NOT_FROM_A_BOX);
		expect(rwByLabel.get("Copy")?.why ?? "").toBe("");
		const said = snapshot(state).messages.length;
		const active = Object.getOwnPropertyDescriptor(document, "activeElement");
		Object.defineProperty(document, "activeElement", { configurable: true, get: () => ({ closest: () => ({}) }) });
		runCommand("md-insert-template");
		if (active) Object.defineProperty(document, "activeElement", active);
		else delete (document as any).activeElement;
		flush();
		expect(snapshot(state).messages.slice(said).map((m) => m.text)).toEqual([NOT_FROM_A_BOX]);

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
		const pNote = `${primary}/note.md`;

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
			[pNote, "markdown", "One line.\n"],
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
				{ tabs: [pFile, pSql, pNote], active: pFile, mode: "text" },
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
				// Enter after a name typed in full is a new line, not the name taken from the list once more.
				expect(ed0._opts.acceptSuggestionOnEnter).toBe("smart");
				expect(ed0._opts.minimap).toEqual({ enabled: true });
				expect(ed0._opts.rulers.some((r: any) => r.column === 90)).toBe(true);

				expect(ed1._opts.wordWrap).toBe("on");
				expect(ed1._opts.inlayHints).toEqual({ enabled: "off" });
				expect(ed1._opts.autoIndent).toBe("full");
				expect(ed1._opts.multiCursorModifier).toBe("alt");
				expect(ed1._opts.minimap).toEqual({ enabled: false });
				expect(ed1._opts.rulers.some((r: any) => r.column === 120)).toBe(true);

				// A paragraph of a document is one line: it is wrapped, whatever is set for code.
				const showFirst = (path: string) => (setState((s) => { s.groups[0]!.active = path; }), flush(), ed0._opts.wordWrap);
				expect([showFirst(pNote), showFirst(pFile)]).toEqual(["on", "off"]);
				// Words are offered while code is written, and not while prose is.
				const offered = (path: string) => (showFirst(path), ed0._opts.quickSuggestions);
				expect([offered(pNote), offered(pFile)]).toEqual([false, { other: true, comments: false, strings: false }]);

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

describe("Cycle 3 Adversarial Regressions (View, LSP Session & Editor): C3-1, C3-2, C3-4..C3-8, C3-11..C3-13", () => {
	beforeAll(connectRpc);
	afterAll(disconnectRpc);
	beforeEach(resetView);

	test("[REQ-03] [REQ-06] [STATE-01] [CTR-04] C3-1: addWorkspaceFolder, removeWorkspaceFolder, and setPrimaryFolder initialize restarted LSP with updated rootUri/workspaceFolders and never didOpen removed-folder tabs", async () => {
		const folderA = "/ws/alpha";
		const folderB = "/ws/beta";
		const fileA = `${folderA}/Main.ssl`;
		const fileB = `${folderB}/Helper.ssl`;
		const wsA = { root: folderA, name: "alpha", folders: [{ path: folderA, name: "alpha", primary: true, readOnly: false }] };
		const wsAB = {
			root: folderA,
			name: "alpha",
			folders: [
				{ path: folderA, name: "alpha", primary: true, readOnly: false },
				{ path: folderB, name: "beta", primary: false, readOnly: false },
			],
		};
		const wsBA = {
			root: folderB,
			name: "beta",
			folders: [
				{ path: folderB, name: "beta", primary: true, readOnly: false },
				{ path: folderA, name: "alpha", primary: false, readOnly: false },
			],
		};

		const sentLsp: any[] = [];
		const respondInit = (id: unknown) => {
			pushed(
				"lsp",
				JSON.stringify({
					jsonrpc: "2.0",
					id,
					result: {
						serverInfo: { name: "starlims-lsp", version: "0.33.1" },
						capabilities: { experimental: { ssl: { lexicalTokens: 1, syntaxTree: 1, callGraph: 1 } } },
					},
				}),
			);
		};

		rpcHandler = (method, args) => {
			if (method === "read") return { text: ":PROCEDURE Run;\n:ENDPROC;\n", mtime: 1, encoding: "utf-8" };
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "recent") return [];
			if (method === "lspSend") {
				const msg = JSON.parse(String(args[0]));
				sentLsp.push(msg);
				if (msg.method === "initialize") queueMicrotask(() => respondInit(msg.id));
				return null;
			}
			// Simulate real backend.ts syncLiveMutation: emit workspaceChanged("mutation") -> lspState("stopped") -> lspState("running") BEFORE RPC resolves!
			if (method === "addWorkspaceFolder") {
				pushed("workspaceChanged", { workspace: wsAB, reason: "mutation" });
				pushed("lspState", { state: "stopped" });
				pushed("lspState", { state: "running" });
				return wsAB;
			}
			if (method === "setWorkspaceFolderOptions") {
				pushed("workspaceChanged", { workspace: wsBA, reason: "mutation" });
				pushed("lspState", { state: "stopped" });
				pushed("lspState", { state: "running" });
				return wsBA;
			}
			if (method === "removeWorkspaceFolder") {
				pushed("workspaceChanged", { workspace: wsA, reason: "mutation" });
				pushed("lspState", { state: "stopped" });
				pushed("lspState", { state: "running" });
				return wsA;
			}
			return null;
		};

		setState((s) => {
			s.workspace = wsA;
			s.lsp = { state: "running" };
		});
		flush();
		session.setRoot(wsA.root, wsA.folders);
		await session.ensureStarted(wsA.root, wsA.folders);
		await openFile(fileA);

		// 1. addWorkspaceFolder(folderB) -> new initialize MUST carry BOTH alpha & beta!
		sentLsp.length = 0;
		await addWorkspaceFolder(folderB);
		await sleep(25);
		const addInit = sentLsp.find((m) => m.method === "initialize");
		expect(addInit).toBeDefined();
		expect(addInit.params.rootUri).toBe(makeUri("file", folderA).toString());
		expect(addInit.params.workspaceFolders.map((f: any) => f.uri)).toEqual([
			makeUri("file", folderA).toString(),
			makeUri("file", folderB).toString(),
		]);

		// Open a clean tab in folderB before promoting / removing.
		await openFile(fileB);

		// 2. setPrimaryFolder(folderB) -> new initialize MUST carry rootUri = folderB and folderB first!
		sentLsp.length = 0;
		expect(await setPrimaryFolder(folderB)).toBe(true);
		await sleep(25);
		const primaryInit = sentLsp.find((m) => m.method === "initialize");
		expect(primaryInit).toBeDefined();
		expect(primaryInit.params.rootUri).toBe(makeUri("file", folderB).toString());
		expect(primaryInit.params.workspaceFolders[0].uri).toBe(makeUri("file", folderB).toString());

		// 3. removeWorkspaceFolder(folderB) -> new initialize MUST carry ONLY folderA AND MUST NOT didOpen removed fileB!
		setState((s) => {
			s.workspace = wsAB;
		});
		flush();
		session.setRoot(wsAB.root, wsAB.folders);
		sentLsp.length = 0;
		expect(await removeWorkspaceFolder(folderB)).toBe(true);
		await sleep(25);
		const remInit = sentLsp.find((m) => m.method === "initialize");
		expect(remInit).toBeDefined();
		expect(remInit.params.rootUri).toBe(makeUri("file", folderA).toString());
		expect(remInit.params.workspaceFolders.map((f: any) => f.uri)).toEqual([makeUri("file", folderA).toString()]);
		const reopenedUris = sentLsp.filter((m) => m.method === "textDocument/didOpen").map((m) => m.params.textDocument.uri);
		expect(reopenedUris).toContain(makeUri("file", fileA).toString());
		expect(reopenedUris).not.toContain(makeUri("file", fileB).toString());
	});

	test("[REQ-07] [REQ-23] C3-2: applyTheme defines Split Warm Monaco inputbox & active toggle tokens with light editor polarity while keeping dark chrome menu border", () => {
		const splitTheme = generateOklchTheme("split", "walnut");
		applyTheme(splitTheme as any);
		const defined = definedThemes.get("studio");
		expect(defined).toBeDefined();
		expect(defined.base).toBe("vs");
		const c = defined.colors as Record<string, string>;
		expect(luminance(c["input.background"]!)).toBeGreaterThan(0.5);
		expect(contrast(c["input.foreground"]!, c["input.background"]!)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(c["input.placeholderForeground"]!, c["input.background"]!)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(c["inputOption.activeForeground"]!, c["inputOption.activeBackground"]!)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(c["input.border"]!, c["input.background"]!)).toBeGreaterThanOrEqual(3.0);
		// Right-click menu sits on dark chrome sideBar.background so menu.border keeps dark-chrome studio.inputBorder!
		expect(c["menu.border"]).toBe(splitTheme.studio.inputBorder);
	});

	test("[REQ-13] a button does not teach a key that edits the text; Settings still lists it, and the user's own key is taught", async () => {
		const { allKeysFor, keysFor, keysShownFor } = await import("../src/view/commands");
		const chosen = { ...state.settings.keys };
		try {
			resetEditorKeysForTest();
			fakeKeybindingItems = [
				{
					command: "editor.action.joinLines",
					when: { serialize: () => "editorTextFocus" },
					resolvedKeybinding: { getChords: () => [{ metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, keyLabel: "J" }] },
				},
			];
			expect(readEditorKeys()).toBe(true);
			expect([keysFor("toggle-panel"), keysShownFor("toggle-panel"), allKeysFor("toggle-panel")]).toEqual(["", "", "Ctrl+J"]);
			expect(keysFor("terminal")).toBe("Ctrl+`");
			setState((s) => { s.settings.keys = { "ctrl+j": "toggle-panel" }; });
			flush();
			expect(keysFor("toggle-panel")).toBe("Ctrl+J");
		} finally {
			setState((s) => { s.settings.keys = chosen; });
			resetEditorKeysForTest();
			fakeKeybindingItems = [];
		}
	});

	test("[REQ-17] [KNOB-07] C3-4: macOS shellOn resolves cross-platform ctrl+ shell bindings for cmd+ editor chords while honoring user overrides and ADR 0034", () => {
		const origNav = (globalThis as any).navigator;
		try {
			(globalThis as any).navigator = { platform: "MacIntel", clipboard: { writeText: async () => {} } };
			resetEditorKeysForTest();
			// Populate fake Monaco keybinding service with real macOS Cmd bindings for colliding commands.
			fakeKeybindingItems = [
				{
					command: "editor.action.nextMatchFindAction",
					when: { serialize: () => "editorFocus" },
					resolvedKeybinding: { getChords: () => [{ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, keyLabel: "G" }] },
				},
				{
					command: "editor.action.previousMatchFindAction",
					when: { serialize: () => "editorFocus" },
					resolvedKeybinding: { getChords: () => [{ metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, keyLabel: "G" }] },
				},
				{
					command: "editor.action.joinLines",
					when: { serialize: () => "editorTextFocus" },
					resolvedKeybinding: { getChords: () => [{ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, keyLabel: "J" }] },
				},
				{
					command: "editor.action.addSelectionToNextFindMatch",
					when: { serialize: () => "editorTextFocus" },
					resolvedKeybinding: { getChords: () => [{ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, keyLabel: "D" }] },
				},
			];
			expect(readEditorKeys()).toBe(true);

			const defaultShellMap = effectiveKeys(defaultKeysForPlatform(true), {});
			const defaultShell = { map: defaultShellMap, chosen: {} as Record<string, string> };

			// Cmd+G and Cmd+Shift+G find; "go to line" and the call graph are on the Ctrl key itself (ADR 0133).
			expect(shellCommandOn("cmd+g", defaultShell, true)).toBeUndefined();
			expect(shellCommandOn("cmd+shift+g", defaultShell, true)).toBeUndefined();
			expect(shellCommandOn("ctrl+g", defaultShell, true)).toBe("go-to-line");
			expect(shellCommandOn("ctrl+shift+g", defaultShell, true)).toBe("graph");
			expect(editorTakesKey(["cmd+g"], defaultShell)).toBe(true);
			expect(editorTakesKey(["cmd+shift+g"], defaultShell)).toBe(true);
			expect(editorKeysOf("editor.action.nextMatchFindAction", defaultShell)).toEqual(["cmd+g"]);

			// Cmd+J (joinLines) beats default shell toggle-panel (ADR 0034), AND Cmd+D has no shell conflict.
			expect(editorTakesKey(["cmd+j", "ctrl+j"], defaultShell)).toBe(true);
			expect(liveTakesKey(["cmd+j", "ctrl+j"], defaultShell)).toBe(true);
			expect(editorTakesKey(["cmd+d", "ctrl+d"], defaultShell)).toBe(true);

			// User shell rebind stored cross-platform under "ctrl+j": "save" MUST override Monaco on macOS!
			const userShellOverrides = { "ctrl+j": "save", "ctrl+d": "save" };
			const userShell = { map: effectiveKeys(defaultKeysForPlatform(true), userShellOverrides), chosen: userShellOverrides };
			expect(editorTakesKey(["cmd+j", "ctrl+j"], userShell)).toBe(false);
			expect(liveTakesKey(["cmd+j", "ctrl+j"], userShell)).toBe(false);
			expect(editorTakesKey(["cmd+d", "ctrl+d"], userShell)).toBe(false);

			// Physical-Ctrl chords (MAC_PHYSICAL_CTRL_KEYS like "ctrl+-") must NOT alias to "cmd+-": cmd+- stays zoom-out.
			expect(shellCommandOn("cmd+-", defaultShell, true)).toBe("zoom-out");
		} finally {
			resetEditorKeysForTest();
			fakeKeybindingItems = [];
			(globalThis as any).navigator = origNav;
		}
	});

	test("[REQ-03] [REQ-05] [CTR-12] [STATE-09] [ERR-14] C3-5: stale ensureModel, reopenClosedTab, and provideRenameEdits abort cleanly on workspace reset, null target, or mid-rename RO lock", async () => {
		const ws1 = { root: "/ws1", name: "ws1", folders: [{ path: "/ws1", name: "ws1", primary: true, readOnly: false }] };
		const ws2 = { root: "/ws2", name: "ws2", folders: [{ path: "/ws2", name: "ws2", primary: true, readOnly: false }] };

		// 1. ensureModel mid-read workspace reset returns null and never leaks a zombie doc or sends didOpen!
		let resolveRead!: (v: any) => void;
		const sentLsp: any[] = [];
		rpcHandler = (method, args) => {
			if (method === "read") return new Promise((r) => (resolveRead = r));
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "lspState") return { state: "stopped" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			if (method === "lspSend") {
				sentLsp.push(JSON.parse(String(args[0])));
				return null;
			}
			return null;
		};
		setState((s) => {
			s.workspace = ws1;
		});
		flush();
		const ensurePromise = session.ensureModel(makeUri("file", "/ws1/Target.ssl").toString());
		await sleep(5);
		await handleRemoteWorkspaceChange(ws2, "reset");
		resolveRead({ text: ":PROCEDURE Target;\n:ENDPROC;\n", mtime: 1, encoding: "utf-8" });
		expect(await ensurePromise).toBeNull();
		expect(documents.has("/ws1/Target.ssl")).toBe(false);
		expect(sentLsp.some((m) => m.method === "textDocument/didOpen" && m.params?.textDocument?.uri?.includes("Target.ssl"))).toBe(false);

		// 2. reopenClosedTab mid-read workspace reset leaks zero models and opens zero tabs!
		setState((s) => {
			s.workspace = ws1;
		});
		flush();
		rpcHandler = (method) => {
			if (method === "read") return { text: ":RETURN 1;\n", mtime: 1, encoding: "utf-8" };
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "lspState") return { state: "stopped" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			return null;
		};
		await openFile("/ws1/Closed.ssl");
		await closeTab("/ws1/Closed.ssl", 0, { discard: true });
		expect(documents.has("/ws1/Closed.ssl")).toBe(false);

		let resolveReopenRead!: (v: any) => void;
		rpcHandler = (method) => {
			if (method === "read") return new Promise((r) => (resolveReopenRead = r));
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "lspState") return { state: "stopped" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			return null;
		};
		const reopenPromise = reopenClosedTab();
		await sleep(5);
		await handleRemoteWorkspaceChange(ws2, "reset");
		resolveReopenRead({ text: ":RETURN 1;\n", mtime: 1, encoding: "utf-8" });
		await reopenPromise;
		expect(documents.has("/ws1/Closed.ssl")).toBe(false);
		expect(snapshot(state).groups[0]!.tabs).toEqual([]);

		// 3. provideRenameEdits refuses when target ensureModel returns null OR target locks RO mid-await!
		const notices: string[] = [];
		registerProviders((msg) => notices.push(msg));
		const renameProvider = renameProviders.get("ssl");
		expect(renameProvider).toBeDefined();

		const origRequest = session.request.bind(session);
		const origEnsure = session.ensureModel;
		try {
			setState((s) => {
				s.workspace = ws1;
			});
			flush();
			const srcModel = createFakeModel(":DECLARE x;\nx := 1;\n", "ssl", makeUri("file", "/ws1/Src.ssl"));
			const outsideUri = makeUri("file", "/outside/Ghost.ssl").toString();

			// 3a. ensureModel returns null for outside-workspace target -> MUST refuse with 0 edits!
			(session as any).request = async () => ({
				changes: {
					[srcModel.uri.toString()]: [{ range: { start: { line: 0, character: 9 }, end: { line: 0, character: 10 } }, newText: "y" }],
					[outsideUri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "y" }],
				},
			});
			session.ensureModel = async (u) => (u === outsideUri ? null : srcModel);
			const resNull = await renameProvider.provideRenameEdits(srcModel, { lineNumber: 1, column: 10 }, "y");
			expect(resNull.edits).toEqual([]);
			expect(resNull.rejectReason).toContain("could not open");

			// 3b. Folder locks RO while ensureModel is awaiting -> MUST refuse with 0 edits!
			const peerUri = makeUri("file", "/ws1/Peer.ssl").toString();
			(session as any).request = async () => ({
				changes: {
					[peerUri]: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "y" }],
				},
			});
			session.ensureModel = async () => {
				setState((s) => {
					s.workspace = { root: "/ws1", name: "ws1", folders: [{ path: "/ws1", name: "ws1", primary: true, readOnly: true }] };
				});
				flush();
				return createFakeModel("x := 1;\n", "ssl", makeUri("file", "/ws1/Peer.ssl"));
			};
			const resRo = await renameProvider.provideRenameEdits(srcModel, { lineNumber: 1, column: 10 }, "y");
			expect(resRo.edits).toEqual([]);
			expect(resRo.rejectReason).toMatch(/read-only/i);
		} finally {
			(session as any).request = origRequest;
			session.ensureModel = origEnsure;
		}
	});

	test("[REQ-11] [REQ-19] [CTR-12] [STATE-03] [STATE-10] C3-6: mid-await RO lock races abort save+formatChanged, SSL format providers, chooseIndentation, chooseLineEnds, and pickLanguageMode", async () => {
		const path = "/ws/App.ssl";
		let writeCalls = 0;
		rpcHandler = (method) => {
			if (method === "read") return { text: ":DECLARE x;\n", mtime: 1, encoding: "utf-8" };
			if (method === "write") {
				writeCalls++;
				return { mtime: 2, encoding: "utf-8" };
			}
			return null;
		};
		setState((s) => {
			s.lsp = { state: "running" };
			s.settings = { ...structuredClone(DEFAULT_SETTINGS), formatOnSave: true };
		});
		flush();
		await openFile(path);
		const doc = documents.get(path)!;
		doc.model.setValue(":DECLARE x;\nx:=1;\n");
		flush();

		// 1. save() + formatChanged() when folder becomes RO mid-format -> neither mutates buffer nor calls backend.write!
		const origDocSyms = session.documentSymbols.bind(session);
		const origFmtDoc = session.formatRangesAsDocument.bind(session);
		const origReq = session.request.bind(session);
		try {
			(session as any).documentSymbols = async () => [];
			(session as any).formatRangesAsDocument = async () => {
				setState((s) => {
					s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] };
				});
				flush();
				return [{ range: new FakeRange(2, 1, 2, 6), text: "x := 1;" }];
			};
			expect(await save(path)).toBe(false);
			expect(writeCalls).toBe(0);
			expect(doc.model.getValue()).toBe(":DECLARE x;\nx:=1;\n");

			// 2. SSL provideDocumentFormattingEdits & provideDocumentRangeFormattingEdits re-check RO after await!
			registerProviders();
			const sslFmt = formattingProviders.get("ssl");
			const sslRangeFmt = rangeFormattingProviders.get("ssl");
			expect(sslFmt).toBeDefined();
			expect(sslRangeFmt).toBeDefined();

			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
			});
			flush();
			(session as any).request = async () => {
				setState((s) => {
					s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] };
				});
				flush();
				return [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } }, newText: "x := 1;" }];
			};
			expect(await sslFmt.provideDocumentFormattingEdits(doc.model, { tabSize: 4, insertSpaces: false })).toEqual([]);

			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
			});
			flush();
			expect(await sslRangeFmt.provideDocumentRangeFormattingEdits(doc.model, new FakeRange(1, 1, 2, 6), { tabSize: 4, insertSpaces: false })).toEqual([]);
		} finally {
			(session as any).documentSymbols = origDocSyms;
			(session as any).formatRangesAsDocument = origFmtDoc;
			(session as any).request = origReq;
		}

		// 3. chooseIndentation & chooseLineEnds re-check RO after awaiting menu selection!
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
		});
		flush();
		const beforeOpts = doc.model.getOptions();
		let pushEolCalls = 0;
		const origPushEol = doc.model.pushEOL.bind(doc.model);
		doc.model.pushEOL = (seq: number) => {
			pushEolCalls++;
			return origPushEol(seq);
		};
		await chooseLineEnds(undefined, async () => {
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] };
			});
			flush();
			return "CRLF: two characters, as on Windows";
		});
		expect(pushEolCalls).toBe(0);

		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
		});
		flush();
		await chooseIndentation(undefined, async (label) => {
			if (label.startsWith("Indentation")) return "spaces";
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }] };
			});
			flush();
			return "2";
		});
		expect(doc.model.getOptions()).toEqual(beforeOpts);

		// 4. pickLanguageMode cancels if workspace resets while QuickPick is open!
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: false }] };
		});
		flush();
		let resolvePick!: (v: string | null) => void;
		quickPickHandler = () => new Promise((r) => (resolvePick = r));
		const pickPromise = pickLanguageMode();
		await sleep(5);
		rpcHandler = (method) => {
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "lspState") return { state: "stopped" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			return null;
		};
		await handleRemoteWorkspaceChange(
			{ root: "/ws2", name: "ws2", folders: [{ path: "/ws2", name: "ws2", primary: true, readOnly: false }] },
			"reset",
		);
		resolvePick("sql");
		await pickPromise;
		expect(doc.model.isDisposed()).toBe(true);
	});

	test("[REQ-21] C3-7: untitled Save-As preserves Windows UNC (\\\\server\\share\\...) and rooted backslash (\\abs\\...) paths instead of prefixing workspace root", async () => {
		const writtenPaths: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "sizes") return {};
			if (method === "create") return null;
			if (method === "write") {
				writtenPaths.push(String(args[0]));
				return { mtime: 1, encoding: "utf-8" };
			}
			return null;
		};

		// 1. Windows UNC path must never be prefixed with the project's folder, which is on that share here
		setState((s) => {
			s.workspace = { root: "\\\\fileserver\\lims", name: "lims", folders: [{ path: "\\\\fileserver\\lims", name: "lims", primary: true, readOnly: false }] };
		});
		flush();
		const u1 = newUntitled(0, "ssl");
		askHandler = () => "\\\\fileserver\\lims\\Out.ssl";
		expect(await save(u1)).toBe(true);
		expect(writtenPaths.at(-1)).toBe("\\\\fileserver\\lims\\Out.ssl");

		// 2. Rooted backslash path under a Windows drive workspace root resolves from that drive root (C:\ws\abs\Out.ssl), not to C:\ws\ws\abs\Out.ssl!
		setState((s) => {
			s.workspace = { root: "C:\\ws", name: "ws", folders: [{ path: "C:\\ws", name: "ws", primary: true, readOnly: false }] };
		});
		flush();
		const u2 = newUntitled(0, "ssl");
		askHandler = () => "\\ws\\abs\\Out.ssl";
		expect(await save(u2)).toBe(true);
		expect(writtenPaths.at(-1)).toBe("C:\\ws\\abs\\Out.ssl");
	});

	test("[REQ-22] [STATE-09] [ERR-14] C3-8: Discard & Remove on a Secondary folder disposes dirty non-tabbed documents (e.g. closed files edited by cross-file rename)", async () => {
		const primary = "/ws/primary";
		const secondary = "/ws/secondary";
		const closedPeer = `${secondary}/ClosedPeer.ssl`;
		const wsBoth = {
			root: primary,
			name: "primary",
			folders: [
				{ path: primary, name: "primary", primary: true, readOnly: false },
				{ path: secondary, name: "secondary", primary: false, readOnly: false },
			],
		};
		const wsPrimary = {
			root: primary,
			name: "primary",
			folders: [{ path: primary, name: "primary", primary: true, readOnly: false }],
		};

		rpcHandler = (method) => {
			if (method === "read") return { text: ":DECLARE x;\n", mtime: 1, encoding: "utf-8" };
			if (method === "removeWorkspaceFolder") return wsPrimary;
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "recent") return [];
			return null;
		};
		setState((s) => {
			s.workspace = wsBoth;
		});
		flush();

		// Load a Secondary file via ensureModel (no tab open!) and dirty it as cross-file Rename does.
		const peerModel = await session.ensureModel(makeUri("file", closedPeer).toString());
		expect(peerModel).not.toBeNull();
		peerModel!.setValue(":DECLARE y;\n");
		flush();
		expect(documents.has(closedPeer)).toBe(true);
		expect(snapshot(state).dirty[closedPeer]).toBe(true);
		expect(snapshot(state).groups[0]!.tabs).not.toContain(closedPeer);

		chooseHandler = () => "Discard & Remove";
		expect(await removeWorkspaceFolder(secondary)).toBe(true);
		flush();

		expect(documents.has(closedPeer)).toBe(false);
		expect(peerModel!.isDisposed()).toBe(true);
		expect(snapshot(state).dirty[closedPeer]).toBeFalsy();
	});

	test("[REQ-05] [STATE-09] a rename across files opens every file it changed as an unsaved tab, and says how many", async () => {
		const src = "/ws/Src.ssl";
		const peers = ["/ws/PeerOne.ssl", "/ws/PeerTwo.ssl"];
		const all = [src, ...peers];
		const written: string[] = [];
		rpcHandler = (method, args) => {
			if (method === "read") return { text: "Combine();\n", mtime: 1, encoding: "utf-8" };
			if (method === "write") return written.push(String(args[0])), { mtime: 2, encoding: "utf-8" };
			return null;
		};
		registerProviders();
		const provider = renameProviders.get("ssl");
		const at = { lineNumber: 1, column: 3 };
		const whole = { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } };
		const origRequest = session.request;
		let targets = all;
		(session as any).request = async (method: string, params: any) =>
			method === "textDocument/prepareRename"
				? { range: whole, placeholder: "Combine" }
				: method === "ssl/callGraph"
					? { nodes: [], edges: [] }
				: { changes: Object.fromEntries(targets.map((path) => [makeUri("file", path).toString(), [{ range: whole, newText: params.newName }]])) };
		/** The edits put in as the editor's own service does it: at once when the provider has answered. */
		const rename = async (newName: string, apply = true) => {
			const model = documents.get(src)!.model;
			await provider.resolveRenameLocation(model, at);
			const made = await provider.provideRenameEdits(model, at, newName);
			expect(made.rejectReason).toBeUndefined();
			if (apply) for (const e of made.edits) fakeModels.get(e.resource.toString()).pushEditOperations([], [{ range: e.textEdit.range, text: e.textEdit.text }]);
			await allAnswered();
			flush();
		};
		const said = () => snapshot(state).messages.map((m) => m.text);
		const tabs = () => snapshot(state).groups.map((g) => [...g.tabs]);
		try {
			await openFile(src);
			flush();

			// Asked for and then given up (Escape, or a key typed meanwhile): nothing was changed, opened or said.
			await rename("Never", false);
			expect(tabs()[0]).toEqual([src]);
			expect(said()).toEqual([]);

			// A rename that stays in the file at hand is plain to see there.
			targets = [src];
			await rename("MergeAnswers");
			expect(tabs()[0]).toEqual([src]);
			expect(said()).toEqual([]);

			// One that reaches closed files: each has a tab, unsaved, behind the file that was being written in.
			targets = all;
			await rename("JoinAnswers");
			expect(tabs()[0]).toEqual(all);
			expect(snapshot(state).groups[0]!.active).toBe(src);
			for (const path of all) expect(snapshot(state).dirty[path]).toBe(true);
			expect(said()).toEqual(["Renamed “Combine” to “JoinAnswers” in 3 files, which are not saved yet."]);
			expect(written).toEqual([]);

			// The notice's button writes them all.
			const { action } = snapshot(state).messages[0]!;
			expect(action?.label).toBe("Save all");
			action!.run();
			for (let i = 0; i < 5000 && all.some((path) => snapshot(state).dirty[path]); i++) await sleep(1), flush();
			expect(written.toSorted()).toEqual(all.toSorted());
			for (const path of all) expect(snapshot(state).dirty[path]).toBeFalsy();

			// A file that has its tab in the other group is not given a second one.
			await closeTab(peers[0]!, 0);
			await closeTab(peers[1]!, 0);
			split();
			flush();
			await openFile(peers[0]!, { group: 1 });
			await openFile(src, { group: 0 });
			flush();
			await rename("Combined");
			expect(tabs().flat().filter((path) => path === peers[0])).toHaveLength(1);
			expect(tabs()[0]).toContain(peers[1]!);
		} finally {
			(session as any).request = origRequest;
		}
	});

	/** A rename of `Combine` in three files, put in as the editor's own service does it. `calls` are what the server's call graph has. */
	test("[REQ-06] a procedure opened from a search or the call graph has the cursor on its name", async () => {
		const { openAtName, takeReveal } = await import("../src/view/state");
		const was = { workspace: snapshot(state).workspace, lsp: snapshot(state).lsp };
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws" }] } as any;
			s.lsp = { state: "running" } as any;
		});
		flush();
		rpcHandler = (method) => (method === "read" ? { text: ":PROCEDURE Other;\n:ENDPROC;\n:PROCEDURE Combine;\n:ENDPROC;\n", mtime: 1, encoding: "utf-8" } : null);
		const { nameOnLine } = session;
		const asked: number[] = [];
		const landed = () => takeReveal("/ws/Named.ssl");
		try {
			(session as any).nameOnLine = async (_model: any, line: number) => (asked.push(line), { startLineNumber: line, startColumn: 12, endLineNumber: line, endColumn: 19 });
			await openAtName("/ws/Named.ssl", 3);
			flush();
			expect(asked).toEqual([3]);
			expect(landed()).toMatchObject({ line: 3, column: 12 });
			// With no name to be had the file opens at the line all the same.
			(session as any).nameOnLine = async () => {
				throw new Error("no answer");
			};
			await openAtName("/ws/Named.ssl", 1);
			flush();
			expect(landed()).toMatchObject({ line: 1, column: 1 });
		} finally {
			Object.assign(session, { nameOnLine });
			setState((s) => void Object.assign(s, was));
			flush();
		}
	});

	const renameIn = async (left: string[], body: (tools: { models: () => any[]; texts: () => string[]; said: () => string[]; act: (label: string) => void }) => Promise<void>, more: Record<string, string> = {}) => {
		const all = ["/ws/Src.ssl", "/ws/PeerOne.ssl", "/ws/PeerTwo.ssl"];
		const whole = { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } };
		const savedDisk = new Map<string, string>(Object.entries(more));
		rpcHandler = (method, args) => {
			if (method === "files") return [...all, ...Object.keys(more)];
			if (method === "read") {
				const p = String(args[0] ?? "");
				return { text: savedDisk.get(p) ?? "Combine();\n", mtime: savedDisk.has(p) ? 2 : 1, encoding: "utf-8" };
			}
			if (method === "write") {
				if (typeof args[0] === "string" && typeof args[1] === "string") savedDisk.set(args[0], args[1]);
				return { mtime: 2, encoding: "utf-8" };
			}
			return null;
		};
		registerProviders();
		const provider = renameProviders.get("ssl");
		const uri = (path: string) => makeUri("file", path).toString();
		const origRequest = session.request;
		(session as any).request = async (method: string, params: any) => {
			if (method === "textDocument/prepareRename") return { range: whole, placeholder: "Combine" };
			// The server says what it left before it answers with the edits.
			for (const message of left) pushed("lsp", JSON.stringify({ jsonrpc: "2.0", method: "window/showMessage", params: { type: 2, message } }));
			return { changes: Object.fromEntries(all.map((path) => [uri(path), [{ range: whole, newText: params.newName }]])) };
		};
		const models = () => all.map((path) => documents.get(path)?.model as any);
		try {
			await openFile(all[0]!);
			flush();
			const at = { lineNumber: 1, column: 3 };
			await provider.resolveRenameLocation(models()[0], at);
			const made = await provider.provideRenameEdits(models()[0], at, "Merge");
			for (const e of made.edits) fakeModels.get(e.resource.toString()).pushEditOperations([], [{ range: e.textEdit.range, text: e.textEdit.text }]);
			await sleep(10);
			flush();
			await body({
				models,
				texts: () => models().map((m) => m.getValue().split("(")[0]!),
				said: () => snapshot(state).messages.map((m) => m.text),
				act: (label) => snapshot(state).messages.find((m) => m.action?.label === label)!.action!.run(),
			});
		} finally {
			(session as any).request = origRequest;
		}
	};

	/** As the server words it. */
	const leftOne = "Rename left 1 call of Combine as written: it may also mean a procedure of that name in another script. Check: Other.ssl (1)";

	test("[REQ-05] a rename says once what it left on the old name, and keeps saying it", async () => {
		await renameIn([leftOne], async ({ said }) => {
			expect(said()).toEqual(["Renamed “Combine” to “Merge” in 3 files, which are not saved yet.", leftOne]);
			const left = snapshot(state).messages[1]!;
			expect([left.kind, left.action?.label]).toEqual(["error", "Show them"]);
		});
	});

	test("[REQ-05] a rename that reached every call says nothing more", async () => {
		await renameIn([], async ({ said }) => {
			expect(said()).toEqual(["Renamed “Combine” to “Merge” in 3 files, which are not saved yet."]);
		});
	});

	test("[REQ-05] a rename says where the old name still stands in quotes, and that goes when it is put right", async () => {
		await renameIn(
			[],
			async ({ said, models }) => {
				const still = () => {
					flush();
					return state.messages.filter((m) => m.text.includes("in quotes")).map((m) => m.now!());
				};
				const read = createRoot((dispose) => ({ dispose, of: createMemo(() => state.messages.find((m) => m.text.includes("in quotes"))?.now?.() ?? null) }));
				expect(said().at(-1)).toBe("“Combine” still stands in quotes on line 2 of PeerOne.ssl: a rename leaves text as it is.");
				expect(snapshot(state).messages.at(-1)!.action?.label).toBe("Show it");
				models()[1].setValue('Merge();\naTests := {"Merge"};\n');
				expect(still()).toEqual([null]);
				// And whoever shows it is told so, without anything else having happened.
				expect(read.of()).toBeNull();
				read.dispose();
			},
			{ "/ws/PeerOne.ssl": 'Combine();\naTests := {"Combine"};\n' },
		);
	});

	test("[REQ-05] where one of two is put right, the notice names the line of the one that is left", async () => {
		await renameIn(
			[],
			async ({ models }) => {
				const now = () => {
					flush();
					return snapshot(state).messages.find((m) => m.text.includes("in quotes"))!.now!();
				};
				expect(now()).toContain("in 2 places");
				models()[1].setValue('Merge();\naTests := {"Merge"};\n\naMore := {"Combine"};\n');
				expect(now()).toBe("“Combine” still stands in quotes on line 4 of PeerOne.ssl: a rename leaves text as it is.");
			},
			{ "/ws/PeerOne.ssl": 'Combine();\naTests := {"Combine"};\n\naMore := {"Combine"};\n' },
		);
	});

	test("[REQ-05] a rename says which plan still has the old name, and its notice follows what is saved", async () => {
		const plans = {
			"/ws/design/Src.plan.json": '{ "implements": "Src.Combine" }',
			// The same name, of another script; and a plan of this script that does not have it.
			"/ws/design/Elsewhere.plan.json": '{ "implements": "Elsewhere.Combine" }',
			"/ws/design/PeerOne.plan.json": '{ "implements": "PeerOne.CombineAll" }',
			// The format's own field of that name says nothing of the procedure.
			"/ws/design/PeerTwo.plan.json": '{ "Combine": 1, "title": "PeerTwo", "nodes": [{ "id": "Combine", "kind": "Combine", "text": "Go" }] }',
		};
		await renameIn([], async () => {
			const said = () => {
				flush();
				const over = new Set(outlived());
				return state.messages.filter((m) => !over.has(m.id)).map((m) => m.now?.() ?? m.text);
			};
			await allAnswered();
			const plan = "“Combine” is still written in Src.plan.json.";
			expect(said()).toEqual(["Renamed “Combine” to “Merge” in 3 files, which are not saved yet.", plan]);
			await save("/ws/PeerOne.ssl");
			expect(said()).toEqual(["Renamed “Combine” to “Merge” in 3 files, 2 of them not saved yet.", plan]);
			await save("/ws/PeerTwo.ssl");
			await save("/ws/Src.ssl");
			expect(said()).toEqual([plan]);
		}, plans);
	});

	test("[REQ-05] the old name is looked for in a plan's words, and not in the marks of its format", async () => {
		const { planWords } = await import("../src/view/renames");
		const plan = JSON.stringify({ version: 1, title: "Src", nodes: [{ id: "n1", kind: "step", text: "Check the lot\nReleaseLot frees it" }], built: { units: [{ name: "Combine", nodes: ["n1"] }] } });
		const words = planWords("/ws/Src.plan.json", plan);
		expect(words).toEqual(["Src", "Check the lot\nReleaseLot frees it", "Combine"]);
		expect(planWords("/ws/Src.plan.md", "# ReleaseLot")).toEqual(["# ReleaseLot"]);
		await renameIn([], async ({ said }) => {
			await allAnswered();
			expect(said().filter((text) => text.includes("still written"))).toEqual(["“Combine” is still written in Src.plan.json."]);
		}, { "/ws/design/Src.plan.json": plan });
	});

	test("[REQ-05] undoing a rename in one file asks about the others, and takes it back in all of them", async () => {
		await renameIn([leftOne], async ({ models, texts, said }) => {
			const asked: unknown[] = [];
			chooseHandler = (prompt, buttons) => (asked.push([prompt, buttons]), "Undo in all 3 files");
			models()[0].undo();
			await sleep(10);
			flush();
			expect(asked).toEqual([["Undo the rename of “Combine” to “Merge” in the 2 other files too?", ["Undo in all 3 files", "Only in Src.ssl"]]]);
			expect(texts()).toEqual(["Combine", "Combine", "Combine"]);
			// What was said of the rename is not so any more, and nothing is left to save.
			expect(said()).toEqual(["“Combine” is back in all 3 files."]);

			// And forward again: in all of them, without a question.
			models()[0].redo();
			await sleep(10);
			flush();
			expect(texts()).toEqual(["Merge", "Merge", "Merge"]);
			expect(asked).toHaveLength(1);
			expect(said().slice(-2)).toEqual([
				"Renamed “Combine” to “Merge” in 3 files, which are not saved yet.",
				leftOne,
			]);

			// Saved meanwhile: what is taken back has to be saved again, in every file.
			await saveAll();
			models()[1].undo();
			await sleep(10);
			flush();
			expect(texts()).toEqual(["Combine", "Combine", "Combine"]);
			expect(said().at(-1)).toBe("“Combine” is back in all 3 files, which are not saved yet.");
			expect(snapshot(state).messages.at(-1)?.action?.label).toBe("Save all");
		});
	});

	test("[REQ-05] a rename undone in one file only is said to stand in the others, with a way to undo it there", async () => {
		await renameIn([], async ({ models, texts, said, act }) => {
			// Cancel calls the undo off: the rename stands in every file, and that is said again.
			chooseHandler = () => null;
			models()[0].undo();
			await sleep(10);
			flush();
			expect(texts()).toEqual(["Merge", "Merge", "Merge"]);
			expect(said()).toEqual(["Renamed “Combine” to “Merge” in 3 files, which are not saved yet."]);

			chooseHandler = (_prompt, buttons) => buttons![1]!;
			models()[0].undo();
			await sleep(10);
			flush();
			expect(texts()).toEqual(["Combine", "Merge", "Merge"]);
			expect(said()).toEqual(["“Combine” is back in Src.ssl, and 2 files still have “Merge”: PeerOne.ssl; PeerTwo.ssl."]);
			expect(snapshot(state).messages[0]!.kind).toBe("error");
			act("Undo there too");
			await sleep(10);
			flush();
			expect(texts()).toEqual(["Combine", "Combine", "Combine"]);
			expect(said()).toEqual(["“Combine” is back in all 3 files."]);
		});
	});

	test("[REQ-05] a file written in since the rename is not undone from elsewhere: it is named", async () => {
		await renameIn([], async ({ models, texts, said }) => {
			models()[1].pushEditOperations([], [{ range: new FakeRange(1, 10, 1, 10), text: "nOne" }]);
			const asked: string[][] = [];
			chooseHandler = (_prompt, buttons) => (asked.push(buttons!), buttons![0]!);
			models()[0].undo();
			await sleep(10);
			flush();
			expect(asked).toEqual([["Undo in 2 files", "Only in Src.ssl"]]);
			expect(texts()).toEqual(["Combine", "Merge", "Combine"]);
			expect(said()).toEqual(["“Combine” is back in 2 files, and 1 file still has “Merge”: PeerOne.ssl, changed since."]);

			// Closed without saving, it has the name it had on disk, and is nothing to speak of.
			snapshot(state).messages.forEach((m) => dismiss(m.id));
			models()[0].redo();
			await sleep(10);
			await closeTab("/ws/PeerOne.ssl", 0, { discard: true });
			flush();
			snapshot(state).messages.forEach((m) => dismiss(m.id));
			chooseHandler = (_prompt, buttons) => buttons![0]!;
			models()[0].undo();
			await sleep(10);
			flush();
			expect(said()).toEqual(["“Combine” is back in both files."]);
		});
	});

	test("[REQ-05] a caller saved, closed, and reopened before undo is named reopened since and the modal count matches", async () => {
		await renameIn([], async ({ models, texts, said }) => {
			await saveAll();
			await closeTab("/ws/PeerOne.ssl", 0);
			await openFile("/ws/PeerOne.ssl");
			flush();
			snapshot(state).messages.forEach((m) => dismiss(m.id));
			const asked: [string, string[]][] = [];
			chooseHandler = (prompt, buttons) => (asked.push([prompt, buttons!]), buttons![0]!);
			models()[0].undo();
			await sleep(10);
			flush();
			expect(asked).toEqual([["Undo the rename of “Combine” to “Merge” in the 1 other file that can still be undone too?", ["Undo in 2 files", "Only in Src.ssl"]]]);
			expect(texts()).toEqual(["Combine", "Merge", "Combine"]);
			expect(said()).toEqual(["“Combine” is back in 2 files (not saved yet), and 1 file still has “Merge”: PeerOne.ssl, reopened since."]);
		});
	});

	test("[REQ-24] [STATE-09] [ERR-14] C3-11: schemaHover clears caches on same-Primary reset, blocks late documentSymbols write-back across LSP restart, guards openSchemaAtCursor reset, and renders Cmd+Click on macOS", async () => {
		const schemaProviders = getSchemaHoverProviders();
		const wsAB = {
			root: "/ws/primary",
			name: "primary",
			folders: [
				{ path: "/ws/primary", name: "primary", primary: true, readOnly: false },
				{ path: "/ws/b", name: "b", primary: false, readOnly: false },
			],
		};
		const wsAC = {
			root: "/ws/primary",
			name: "primary",
			folders: [
				{ path: "/ws/primary", name: "primary", primary: true, readOnly: false },
				{ path: "/ws/c", name: "c", primary: false, readOnly: false },
			],
		};

		rpcHandler = (method) => {
			if (method === "settings") return mockSettingsReply();
			if (method === "project") return null;
			if (method === "lspState") return { state: "running" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			return null;
		};
		setState((s) => {
			s.workspace = wsAB;
			s.lsp = { state: "running" };
		});
		flush();

		// 1. Same-Primary reset ([A,B] -> [A,C]) invalidates modelSymbolCache even though workspace.root did not change!
		const origDocSyms = session.documentSymbols;
		let symCalls = 0;
		let resolveSlowSyms!: (list: any[]) => void;
		try {
			(session as any).documentSymbols = async () => {
				symCalls++;
				return [{ name: `Proc${symCalls}`, detail: "", kind: 11, tags: [], range: new FakeRange(1, 1, 2, 10), selectionRange: new FakeRange(1, 1, 1, 10), children: [] }];
			};
			const token = { isCancellationRequested: false } as any;
			const model = createFakeModel(":PROCEDURE Run;\n:ENDPROC;\n", "ssl", makeUri("file", "/ws/primary/Same.ssl"));
			await schemaProviders.codeLens!.provideCodeLenses(model, token);
			expect(symCalls).toBe(1);
			// Cached hit
			await schemaProviders.codeLens!.provideCodeLenses(model, token);
			expect(symCalls).toBe(1);

			// Same-Primary full reset ([A,B] -> [A,C]) MUST clear modelSymbolCache!
			await handleRemoteWorkspaceChange(wsAC, "reset");
			setState((s) => {
				s.lsp = { state: "running" };
			});
			flush();
			await schemaProviders.codeLens!.provideCodeLenses(model, token);
			expect(symCalls).toBe(2);

			// 2. In-flight documentSymbols spanning LSP restart must NOT poison the freshly cleared modelSymbolCache!
			(session as any).documentSymbols = () => new Promise((r) => (resolveSlowSyms = r));
			const modelRace = createFakeModel(":PROCEDURE Race;\n:ENDPROC;\n", "ssl", makeUri("file", "/ws/primary/Race.ssl"));
			const slowLensPromise = schemaProviders.codeLens!.provideCodeLenses(modelRace, token);
			await sleep(5);
			// Trigger LSP restart -> clears modelSymbolCache!
			setState((s) => {
				s.lsp = { state: "stopped" };
			});
			flush();
			setState((s) => {
				s.lsp = { state: "running" };
			});
			flush();
			// Late reply from pre-restart LSP resolves now — must NOT be written into new cache!
			resolveSlowSyms([{ name: "StaleProc", detail: "", kind: 11, tags: [], range: new FakeRange(1, 1, 2, 10), selectionRange: new FakeRange(1, 1, 1, 10), children: [] }]);
			await slowLensPromise;
			let postRestartCalls = 0;
			(session as any).documentSymbols = async () => {
				postRestartCalls++;
				return [{ name: "FreshProc", detail: "", kind: 11, tags: [], range: new FakeRange(1, 1, 2, 10), selectionRange: new FakeRange(1, 1, 1, 10), children: [] }];
			};
			await schemaProviders.codeLens!.provideCodeLenses(modelRace, token);
			expect(postRestartCalls).toBe(1);
		} finally {
			(session as any).documentSymbols = origDocSyms;
		}

		// 3. macOS platform hover hints render "Cmd+Click" instead of hardcoded "Ctrl+Click", and openSchemaAtCursor cancels on reset!
		const { docs, useProject } = await import("../src/view/project");
		const origNav = (globalThis as any).navigator;
		let disposeProject = () => {};
		try {
			(globalThis as any).navigator = { platform: "MacIntel", clipboard: { writeText: async () => {} } };
			const schemaPath = "/ws/primary/schema/ORDERS.md";
			rpcHandler = (method) => {
				if (method === "project") return { root: "/ws/primary", path: "/ws/primary/.ssl-studio/project.toml", schema: "schema" };
				if (method === "docs") {
					return [
						{
							path: schemaPath,
							name: "ORDERS.md",
							title: "ORDERS",
							group: "schema",
							kind: "table",
							exists: true,
							schemaObjects: ["ORDERS"],
							summary: "Customer orders table",
						},
					];
				}
				if (method === "read") return { text: "# ORDERS\n\nCustomer orders table.\n", mtime: 1, encoding: "utf-8" };
				if (method === "settings") return mockSettingsReply();
				if (method === "lspState") return { state: "stopped" };
				if (method === "recent") return [];
				if (method === "unsavedKept") return [];
				return null;
			};
			disposeProject = createRoot((d) => {
				useProject();
				return d;
			});
			flush();
			for (let i = 0; i < 250 && docs().length === 0; i++) await sleep(20);
			expect(docs().length).toBe(1);
			const sqlModel = createFakeModel("SELECT * FROM ORDERS;\n", "sql", makeUri("file", "/ws/primary/q.sql"));
			const hoverRes = await schemaProviders.hover.sql!.provideHover(sqlModel, { lineNumber: 1, column: 16 } as any, { isCancellationRequested: false } as any);
			const hoverMd = hoverRes?.contents?.map((c: any) => c.value).join("\n") ?? "";
			expect(hoverMd).toContain("Cmd+Click or F12");
			expect(hoverMd).not.toContain("Ctrl+Click");

			// openSchemaAtCursor QuickPick cancelled by workspace reset must not open stale schema file!
			let resolveSchemaPick!: (v: any) => void;
			quickPickHandler = () => new Promise((r) => (resolveSchemaPick = r));
			const openSchemaPromise = openSchemaAtCursor();
			await sleep(5);
			await handleRemoteWorkspaceChange(wsAB, "reset");
			resolveSchemaPick({ path: schemaPath, name: "ORDERS.md" });
			await openSchemaPromise;
			expect(documents.has(schemaPath)).toBe(false);
		} finally {
			disposeProject();
			(globalThis as any).navigator = origNav;
		}
	});

	test("[REQ-24] Copy for Designer puts the formatted text on the clipboard, and says so", async () => {
		const path = "/ws/ForDesigner.ssl";
		let copied = "";
		rpcHandler = (method, args) => {
			if (method === "read") return { text: "x:=1;\n", mtime: 1, encoding: "utf-8" };
			if (method === "clipboard") {
				copied = String(args[0]);
				return true;
			}
			return null;
		};
		await openFile(path);
		editors[0] = createFakeEditor({ model: documents.get(path)!.model });
		setState((s) => {
			s.lsp = { state: "running" };
			s.messages = [];
		});
		flush();
		const own = session.formatText;
		try {
			(session as any).formatText = async (text: string) => text.replace("x:=1;", "x := 1;");
			runCommand("copy-designer");
			await allAnswered();
			expect(copied).toBe("x := 1;\n");
			expect(snapshot(state).messages.at(-1)?.text).toBe("Copied the file, formatted, for Designer.");
		} finally {
			(session as any).formatText = own;
		}
	});

	test("[REQ-06] [REQ-08] [REQ-24] [ERR-03] [ERR-07] [ERR-14] C3-12: copyForDesigner honest unformatted notice, disposed/stale non-SSL format feedback suppression, formatFailures clearing, and isScratchUri/.srvscr.txt hygiene", async () => {
		const path = "/ws/Script.ssl";
		let copiedText = "";
		rpcHandler = (method, args) => {
			if (method === "read") return { text: "x:=1;\n", mtime: 1, encoding: "utf-8" };
			if (method === "clipboard") {
				copiedText = String(args[0]);
				return true;
			}
			return null;
		};
		await openFile(path);
		const doc = documents.get(path)!;
		const ed = createFakeEditor({ model: doc.model });
		editors[0] = ed;

		// 1a. copyForDesigner with LSP stopped copies unformatted text and says "unformatted" (never "formatted"!).
		setState((s) => {
			s.lsp = { state: "stopped" };
			s.messages = [];
		});
		flush();
		runCommand("copy-designer");
		await allAnswered();
		expect(copiedText).toBe("x:=1;\n");
		const stopMsg = snapshot(state).messages.at(-1)?.text ?? "";
		expect(stopMsg).toContain("unformatted");
		expect(stopMsg).not.toContain(", formatted,");

		// 1b. copyForDesigner when LSP formatText rejects also says "unformatted".
		const origFmtText = session.formatText.bind(session);
		try {
			setState((s) => {
				s.lsp = { state: "running" };
				s.messages = [];
			});
			flush();
			(session as any).formatText = async () => {
				throw new Error("timeout");
			};
			runCommand("copy-designer");
			await allAnswered();
			const failMsg = snapshot(state).messages.at(-1)?.text ?? "";
			expect(failMsg).toContain("unformatted");
			expect(failMsg).not.toContain(", formatted,");
		} finally {
			(session as any).formatText = origFmtText;
		}

		// 2. computeNonSslFormat / provideNonSslDocumentFormattingEdits suppresses stale error toast if model drifts or disposes mid-format!
		let resolveBadFmt!: (v: any) => void;
		rpcHandler = (method) => {
			if (method === "formatDocument") return new Promise((r) => (resolveBadFmt = r));
			return null;
		};
		const xmlModel = createFakeModel("<root></root>\n", "xml", makeUri("file", "/ws/Bad.xml"));
		setState((s) => {
			s.messages = [];
		});
		flush();
		const fmtPromise = provideNonSslDocumentFormattingEdits(xmlModel, { tabSize: 2, insertSpaces: true });
		await sleep(5);
		// User edits the buffer before backend returns error -> stale error toast MUST be suppressed!
		xmlModel.setValue("<root><ok/></root>\n");
		resolveBadFmt({ ok: false, error: "Unclosed tag" });
		expect(await fmtPromise).toEqual([]);
		expect(snapshot(state).messages.length).toBe(0);

		// 3. sslFormatFailure clears on untrack(model) and on LSP down/reset!
		registerProviders();
		const sslFmt = formattingProviders.get("ssl");
		const origReq = session.request.bind(session);
		try {
			(session as any).request = async () => {
				throw new Error("syntax boom");
			};
			const fModel = createFakeModel("bad\n", "ssl", makeUri("file", "/ws/Fail.ssl"));
			session.track(fModel);
			await sslFmt.provideDocumentFormattingEdits(fModel, { tabSize: 4, insertSpaces: false });
			expect(sslFormatFailure(fModel)).toBe("syntax boom");
			session.untrack(fModel);
			expect(sslFormatFailure(fModel)).toBeUndefined();

			// Also clears on session.reset() / LSP down
			session.track(fModel);
			await sslFmt.provideDocumentFormattingEdits(fModel, { tabSize: 4, insertSpaces: false });
			expect(sslFormatFailure(fModel)).toBe("syntax boom");
			session.reset();
			expect(sslFormatFailure(fModel)).toBeUndefined();
		} finally {
			(session as any).request = origReq;
		}

		// 4. isScratchUri survives malformed %ZZ URI without throwing URIError, and formatText/scratchLexical preserve .srvscr.txt!
		const sentUris: string[] = [];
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
								result: { capabilities: { experimental: { ssl: { lexicalTokens: 1 } } } },
							}),
						),
					);
				} else if (msg.method === "textDocument/didOpen") {
					// A server that has started is asked its keywords too (ADR 0068), under a name of its own.
					if (!msg.params.textDocument.uri.includes("/keywords-")) sentUris.push(msg.params.textDocument.uri);
				} else if (msg.method === "textDocument/formatting") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: [] })));
				} else if (msg.method === "ssl/lexicalTokens") {
					queueMicrotask(() => pushed("lsp", JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tokens: [] } })));
				}
			}
			return null;
		};
		session.setRoot("/ws", [{ path: "/ws", name: "ws" }]);
		await session.ensureStarted("/ws", [{ path: "/ws", name: "ws" }]);
		// Malformed percent encoding in publishDiagnostics must NOT throw URIError!
		expect(() =>
			pushed(
				"lsp",
				JSON.stringify({
					jsonrpc: "2.0",
					method: "textDocument/publishDiagnostics",
					params: { uri: "file:///ws/bad%ZZname.ssl", diagnostics: [] },
				}),
			),
		).not.toThrow();

		sentUris.length = 0;
		await session.formatText(":RETURN 1;\n", { tabSize: 4, insertSpaces: false }, "/ws/Run.srvscr.txt");
		await session.scratchLexical(":RETURN 1;\n", "/ws/Run.srvscr.txt");
		expect(sentUris.length).toBe(2);
		expect(sentUris.every((u) => u.endsWith(".srvscr.txt"))).toBe(true);
	});

	test("[REQ-22] [REQ-23] C3-13: narrow split tab-strip container-query rules and compact Folio breadcrumb ellipsis prevent mid-character clipping", () => {
		const css = readSrc("../src/view/style.css");
		expect(css).toContain("container-name: editor-group");
		expect(css).toContain("@container editor-group (max-width: 26.2em)");
		expect(css).toContain("@container editor-group (max-width: 20em)");
		expect(css).toContain(".folio-crumb-path");
		expect(css).toMatch(/\.folio-crumb-path\s*\{[^}]*text-overflow:\s*ellipsis/);

		const egSrc = readSrc("../src/view/editor/EditorGroup.tsx");
		expect(egSrc).toContain('class="folio-crumb-path"');
		expect(egSrc).toContain("Switch to Blocks view");
		expect(egSrc).toContain("Switch to Text view");
	});

	test("[REQ-17] [KNOB-07] C3-P2-1: macOS Settings conflict planner resolves cmd+ captures against ctrl+ Markdown & Global maps without duplicate Cmd+B rows", () => {
		const origNav = (globalThis as any).navigator;
		try {
			(globalThis as any).navigator = { platform: "MacIntel", clipboard: { writeText: async () => {} } };
			const mdMap = markdownKeysNow();
			const macDefaults = defaultKeysForPlatform(true);
			const shellMap = effectiveKeys(macDefaults, {});
			const labels: Record<string, string> = { "toggle-sidebar": "Toggle sidebar", save: "Save" };
			const labelOf = (id: string) => labels[id] ?? id;

			// 1. macOS cmd+i / cmd+b resolve to ctrl+i / ctrl+b Markdown keys; cmd+- stays distinct from physical ctrl+-.
			expect(markdownCommandOn("cmd+i", mdMap, true)).toBe("md-italic");
			expect(markdownCommandOn("cmd+b", mdMap, true)).toBe("md-bold");
			expect(normalizeGlobalKeyForPlatform("cmd+b", true)).toBe("ctrl+b");
			expect(normalizeGlobalKeyForPlatform("cmd+-", true)).toBe("cmd+-");
			expect(normalizeGlobalKeyForPlatform("ctrl+-", true)).toBe("ctrl+-");

			// 2. bindEditor conflict planner warns about Markdown on cmd+i (no shell conflict) and BOTH shell + Markdown on cmd+b.
			const edItalic = planEditorShortcutConflict("editor.action.commentLine", "cmd+i", {
				shellMap,
				shellChosen: {},
				mdKeys: mdMap,
				editorNow: {},
				editorTakes: () => false,
				labelOf,
				mac: true,
			});
			expect(edItalic.markdown).toBe("md-italic");
			expect(edItalic.question).toContain("Markdown");
			expect(edItalic.question).toContain("Toggle italic");

			const edBold = planEditorShortcutConflict("editor.action.commentLine", "cmd+b", {
				shellMap,
				shellChosen: {},
				mdKeys: mdMap,
				editorNow: {},
				editorTakes: () => false,
				labelOf,
				mac: true,
			});
			expect(edBold.shells).toBe("toggle-sidebar");
			expect(edBold.markdown).toBe("md-bold");
			expect(edBold.question).toContain("Toggle sidebar");
			expect(edBold.question).toContain("Toggle bold");

			// 3. bind Global conflict planner normalizes cmd+b -> ctrl+b, detects BOTH toggle-sidebar & md-bold, displays "Cmd+B",
			//    and rebinding releases toggle-sidebar instead of leaving duplicate Cmd+B bindings.
			const globalBold = planGlobalShortcutConflict("save", "cmd+b", {
				shellMap,
				shellChosen: {},
				mdKeys: mdMap,
				editorNow: {},
				editorChosen: {},
				editorTakes: () => false,
				labelOf,
				mac: true,
			});
			expect(globalBold.key).toBe("ctrl+b");
			expect(globalBold.taken).toBe("toggle-sidebar");
			expect(globalBold.markdown).toBe("md-bold");
			expect(globalBold.question).toContain("Cmd+B");
			expect(globalBold.question).toContain("Toggle sidebar");
			expect(globalBold.question).toContain("Toggle bold");

			const updatedOverrides = applyGlobalShortcutRebind(macDefaults, {}, "save", globalBold.key, true);
			const nextMap = effectiveKeys(macDefaults, updatedOverrides);
			expect(keysOf("toggle-sidebar", nextMap)).toEqual([]);
			expect(keysOf("save", nextMap)).toEqual(["ctrl+b"]);
			expect(nextMap["cmd+b"]).toBeUndefined();

			// 4. C3-P3-1: legacy macOS `{ "cmd+b": "open-folder", "ctrl+b": "" }` and mixed-case `{ "Cmd+B": "open-folder" }`
			//    overrides trigger conflict detection (whether caller passes raw "cmd+b" or pre-normalized "ctrl+b")
			//    and applyGlobalShortcutRebind strips them cleanly so stale cmd+b never hijacks newly bound Save at runtime!
			const legacyCases: Record<string, string>[] = [
				{ "cmd+b": "open-folder", "ctrl+b": "" },
				{ "Cmd+B": "open-folder" },
			];
			for (const legacyOverrides of legacyCases) {
				const legacyMap = effectiveKeys(macDefaults, legacyOverrides);
				for (const incomingKey of ["cmd+b", "ctrl+b"]) {
					const plan = planGlobalShortcutConflict("save", incomingKey, {
						shellMap: legacyMap,
						shellChosen: legacyOverrides,
						mdKeys: mdMap,
						editorNow: {},
						editorChosen: {},
						editorTakes: () => false,
						labelOf: (id) => ({ "open-folder": "Open folder", "toggle-sidebar": "Toggle sidebar", save: "Save" })[id] ?? id,
						mac: true,
					});
					expect(plan.key).toBe("ctrl+b");
					expect(plan.taken).toBe("open-folder");
					expect(plan.question).toContain("Open folder");

					const nextOverrides = applyGlobalShortcutRebind(macDefaults, legacyOverrides, "save", incomingKey, true);
					expect(Object.keys(nextOverrides).some((k) => k.toLowerCase() === "cmd+b")).toBe(false);
					const reboundMap = effectiveKeys(macDefaults, nextOverrides);
					expect(reboundMap["cmd+b"]).toBeUndefined();
					expect(keysOf("save", reboundMap)).toEqual(["ctrl+b"]);
					expect(keysOf("open-folder", reboundMap)).not.toContain("cmd+b");
					expect(keysOf("open-folder", reboundMap)).not.toContain("ctrl+b");
					// Runtime dispatch of Cmd+B on macOS MUST run "save", never hijacked by stale "open-folder"!
					expect(resolveCommandKey({ key: "b", metaKey: true }, reboundMap, true, nextOverrides).id).toBe("save");
				}
			}

			// 5. Physical-Ctrl ctrl+- (go-back) and macOS cmd+- (zoom-out) stay independent across applyGlobalShortcutRebind.
			const cmdMinusRebound = applyGlobalShortcutRebind(macDefaults, {}, "save", "cmd+-", true);
			const cmdMinusMap = effectiveKeys(macDefaults, cmdMinusRebound);
			expect(cmdMinusMap["cmd+-"]).toBe("save");
			expect(cmdMinusMap["ctrl+-"]).toBe("go-back");

			const ctrlMinusRebound = applyGlobalShortcutRebind(macDefaults, {}, "save", "ctrl+-", true);
			const ctrlMinusMap = effectiveKeys(macDefaults, ctrlMinusRebound);
			expect(ctrlMinusMap["ctrl+-"]).toBe("save");
			expect(ctrlMinusMap["cmd+-"]).toBe("zoom-out");

			// 6. macOS Cmd+C refusal displays "Cmd+C" (not "Ctrl+C"), and Settings.tsx validates raw key before normalizing.
			const cmdCCheck = bindable("cmd+c");
			expect(cmdCCheck.ok).toBe(false);
			if (!cmdCCheck.ok) {
				expect(cmdCCheck.why).toContain("Cmd+C");
				expect(cmdCCheck.why).not.toContain("Ctrl+C");
			}

			// Dynamic platform check: Settings.tsx must not freeze platform in a static module-level `const onMac`.
			const settingsSrc = readSrc("../src/view/Settings.tsx");
			expect(settingsSrc).not.toMatch(/\bconst\s+onMac\s*=/);
			expect(settingsSrc).toContain("applyGlobalShortcutRebind(");
		} finally {
			(globalThis as any).navigator = origNav;
		}
	});

	test("[REQ-24] [STATE-09] C3-P2-2: schemaHover loadPlanSummary and loadDocCitations guard cache writes across workspace reset without relying on treeVersion shift", async () => {
		const { docs, useProject } = await import("../src/view/project");
		const schemaProviders = getSchemaHoverProviders();
		const wsA = { root: "/ws/a", name: "a", folders: [{ path: "/ws/a", name: "a", primary: true, readOnly: false }] };
		const wsB = { root: "/ws/a", name: "a", folders: [{ path: "/ws/a", name: "a", primary: true, readOnly: false }] };
		const planPath = "/ws/a/docs/plans/flow.plan.json";
		const specPath = "/ws/a/docs/specs/run.md";
		let planReads = 0;
		let specReads = 0;
		let pausePlanRead = true;
		let pauseSpecRead = false;
		let resolveSlowPlan: ((v: any) => void) | null = null;
		let resolveSlowSpec: ((v: any) => void) | null = null;
		let planPayload = JSON.stringify({
			title: "Old Plan",
			nodes: [{ id: "n1", text: "Step", ref: "ProcA" }],
			targets: [{ script: "Run.ssl", procedures: ["ProcA"] }],
		});

		rpcHandler = (method, args) => {
			if (method === "project") return { root: "/ws/a", path: "/ws/a/.ssl-studio/project.toml", schema: "schema" };
			if (method === "docs") {
				return [
					{
						path: planPath,
						name: "flow.plan.json",
						title: "Flow",
						group: "plans",
						kind: "plan",
						exists: true,
						codeRefs: ["Run.ssl"],
					},
					{
						path: specPath,
						name: "run.md",
						title: "Run Spec",
						group: "knowledge",
						kind: "specs",
						exists: true,
						codeRefs: ["Run.ssl"],
					},
				];
			}
			if (method === "read") {
				const p = String(args[0] ?? "");
				if (p === planPath) {
					planReads++;
					if (pausePlanRead) {
						pausePlanRead = false;
						return new Promise((r) => (resolveSlowPlan = r));
					}
					return { text: planPayload, mtime: planReads, encoding: "utf-8" };
				}
				if (p === specPath) {
					specReads++;
					if (pauseSpecRead) {
						pauseSpecRead = false;
						return new Promise((r) => (resolveSlowSpec = r));
					}
					return { text: "# Run\n\nSee `Run.ssl:1`.\n", mtime: specReads, encoding: "utf-8" };
				}
			}
			if (method === "settings") return mockSettingsReply();
			if (method === "lspState") return { state: "running" };
			if (method === "recent") return [];
			if (method === "unsavedKept") return [];
			return null;
		};
		setState((s) => {
			s.workspace = wsA;
			s.lsp = { state: "running" };
		});
		flush();

		const origDocSyms = session.documentSymbols;
		let disposeProj = () => {};
		try {
			(session as any).documentSymbols = async () => [
				{ name: "ProcA", detail: "", kind: 11, tags: [], range: new FakeRange(1, 1, 2, 10), selectionRange: new FakeRange(1, 12, 1, 17), children: [] },
			];
			disposeProj = createRoot((d) => {
				useProject();
				return d;
			});
			flush();
			for (let i = 0; i < 250 && docs().length === 0; i++) await sleep(20);
			const sslModel = createFakeModel(":PROCEDURE ProcA;\n:ENDPROC;\n", "ssl", makeUri("file", "/ws/a/Run.ssl"));
			const token = { isCancellationRequested: false } as any;

			// 1. Start CodeLens (triggers loadPlanSummary first), reset workspace mid-read before plan resolves!
			const prePlanTreeVer = snapshot(state).treeVersion;
			const firstLens = schemaProviders.codeLens!.provideCodeLenses(sslModel, token);
			for (let i = 0; i < 1000 && !resolveSlowPlan; i++) await sleep(5);
			expect(resolveSlowPlan).not.toBeNull();
			await handleRemoteWorkspaceChange(wsB, "reset");
			// Restore pre-reset treeVersion so docVersionStamp() produces the EXACT same cache version string:
			// proving the workspaceResetEpoch() === startEpoch guard (not treeVersion shift) blocked stale planCache write-back!
			setState((s) => {
				s.lsp = { state: "running" };
				s.treeVersion = prePlanTreeVer;
			});
			flush();
			resolveSlowPlan!({ text: planPayload, mtime: 1, encoding: "utf-8" });
			expect(await firstLens).toBeNull();

			// 2. Next pass MUST re-read plan fresh (not cached from pre-reset) even with identical treeVersion,
			//    and now hits slow loadDocCitations -> reset mid-read!
			for (let i = 0; i < 250 && docs().length === 0; i++) await sleep(20);
			planPayload = JSON.stringify({
				title: "Fresh Plan",
				nodes: [{ id: "n1", text: "Step", ref: "ProcA" }],
				targets: [{ script: "Run.ssl", procedures: ["ProcA"] }],
			});
			const plansBefore = planReads;
			const preSpecTreeVer = snapshot(state).treeVersion;
			pauseSpecRead = true;
			const secondLens = schemaProviders.codeLens!.provideCodeLenses(sslModel, token);
			for (let i = 0; i < 1000 && !resolveSlowSpec; i++) await sleep(5);
			expect(planReads).toBeGreaterThan(plansBefore);
			expect(resolveSlowSpec).not.toBeNull();
			await handleRemoteWorkspaceChange(wsA, "reset");
			setState((s) => {
				s.lsp = { state: "running" };
				s.treeVersion = preSpecTreeVer;
			});
			flush();
			resolveSlowSpec!({ text: "# Run\n\nSee `Run.ssl:1`.\n", mtime: 1, encoding: "utf-8" });
			expect(await secondLens).toBeNull();

			// 3. Third pass after second reset MUST re-read spec fresh even with identical treeVersion!
			for (let i = 0; i < 250 && docs().length === 0; i++) await sleep(20);
			const specsBefore = specReads;
			const thirdResult = await schemaProviders.codeLens!.provideCodeLenses(sslModel, token);
			expect(thirdResult).not.toBeNull();
			expect(specReads).toBeGreaterThan(specsBefore);
		} finally {
			disposeProj();
			(session as any).documentSymbols = origDocSyms;
		}
	});
});
