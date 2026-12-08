// Deterministic view-layer, CM6 live editor, Inspector, multi-root, read-only,
// keyboard accessibility, pairwise, state-machine, 27-theme WCAG AA contrast,
// and source-invariant assurance tests for Markdown Live Preview & Inspector.
// Spec: docs/features/markdown-live-preview-and-inspector.md
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { history } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { createRoot, flush } from "solid-js";
import { createBackend } from "../src/bun/backend";
import { contrast, TEXT } from "../src/shared/contrast";
import { yamlBoxStep } from "../src/shared/frontMatter";
import { MUTATING_MENU_COMMANDS } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import { resolveReadAssistActiveIndex } from "../src/shared/readAssist";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf8");

// Save/restore ALL global property descriptors cleanly so 3-OS alphabetical CI never leaks across files.
const GLOBAL_KEYS = [
	"window",
	"document",
	"location",
	"localStorage",
	"self",
	"WebSocket",
	"Event",
	"CustomEvent",
	"KeyboardEvent",
	"MouseEvent",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
	"navigator",
	"Element",
	"HTMLElement",
	"Node",
] as const;
const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
for (const key of GLOBAL_KEYS) {
	savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
}

function makeFakeElement(tag = "div") {
	const attrs = new Map<string, string>();
	const listeners = new Map<string, Set<(ev: any) => void>>();
	const classes = new Set<string>();
	const children: any[] = [];
	let focused = false;
	const el: any = {
		tagName: tag.toUpperCase(),
		localName: tag.toLowerCase(),
		nodeType: 1,
		id: "",
		type: "",
		title: "",
		value: "",
		hidden: false,
		disabled: false,
		checked: false,
		tabIndex: 0,
		isConnected: true,
		parentElement: null as any,
		parentNode: null as any,
		style: {} as Record<string, string>,
		dataset: {} as Record<string, string>,
		children,
		childNodes: children,
		offsetWidth: 0,
		offsetHeight: 0,
		selectionStart: 0,
		selectionEnd: 0,
		get className() {
			return [...classes].join(" ");
		},
		set className(v: string) {
			classes.clear();
			for (const part of String(v ?? "").split(/\s+/).filter(Boolean)) classes.add(part);
		},
		classList: {
			add: (...names: string[]) => names.forEach((n) => classes.add(n)),
			remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
			contains: (n: string) => classes.has(n),
			toggle: (n: string, force?: boolean) => (force === undefined ? (classes.has(n) ? (classes.delete(n), false) : (classes.add(n), true)) : force ? (classes.add(n), true) : (classes.delete(n), false)),
		},
		_text: "",
		get textContent() {
			return this._text;
		},
		set textContent(v: string) {
			this._text = String(v ?? "");
		},
		_innerHTML: "",
		get innerHTML() {
			return this._innerHTML;
		},
		set innerHTML(v: string) {
			this._innerHTML = String(v ?? "");
			if (v === "") children.length = 0;
		},
		setAttribute(k: string, v: string) {
			attrs.set(k, String(v));
		},
		getAttribute(k: string) {
			return attrs.has(k) ? attrs.get(k)! : null;
		},
		removeAttribute(k: string) {
			attrs.delete(k);
		},
		hasAttribute(k: string) {
			return attrs.has(k);
		},
		appendChild(child: any) {
			if (child && typeof child === "object") {
				child.parentElement = el;
				child.parentNode = el;
				children.push(child);
			}
			return child;
		},
		append(...nodes: any[]) {
			for (const n of nodes) el.appendChild(n);
		},
		remove() {
			if (el.parentElement) {
				const idx = el.parentElement.children.indexOf(el);
				if (idx >= 0) el.parentElement.children.splice(idx, 1);
				el.parentElement = null;
				el.parentNode = null;
			}
			el.isConnected = false;
		},
		addEventListener(type: string, fn: (ev: any) => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type: string, fn: (ev: any) => void) {
			listeners.get(type)?.delete(fn);
		},
		dispatchEvent(ev: any) {
			ev.target ??= el;
			ev.currentTarget = el;
			let cur: any = el;
			while (cur) {
				ev.currentTarget = cur;
				for (const fn of [...(cur._listeners?.get(ev.type) ?? [])]) fn(ev);
				if (ev._stopPropagation || !ev.bubbles) break;
				cur = cur.parentElement;
			}
			return !ev.defaultPrevented;
		},
		_listeners: listeners,
		focus() {
			focused = true;
			if ((globalThis as any).document) (globalThis as any).document.activeElement = el;
		},
		blur() {
			focused = false;
		},
		get _focused() {
			return focused;
		},
		scrollIntoView() {},
		setSelectionRange(s: number, e: number) {
			el.selectionStart = s;
			el.selectionEnd = e;
		},
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 }),
		closest(sel: string) {
			let cur: any = el;
			while (cur) {
				if (sel.startsWith(".") && cur.classList?.contains(sel.slice(1))) return cur;
				if (cur.tagName?.toLowerCase() === sel.toLowerCase()) return cur;
				cur = cur.parentElement;
			}
			return null;
		},
		contains(target: any) {
			let cur: any = target;
			while (cur) {
				if (cur === el) return true;
				cur = cur.parentElement ?? cur.parentNode;
			}
			return false;
		},
		querySelector(sel: string): any {
			return el.querySelectorAll(sel)[0] ?? null;
		},
		querySelectorAll(sel: string): any[] {
			const out: any[] = [];
			const match = (node: any) => {
				if (!node || typeof node !== "object") return false;
				if (sel.startsWith(".")) return sel.slice(1).split(".").every((c) => Boolean(node.classList?.contains(c)));
				if (sel.includes("[type=")) {
					const m = /^([a-z]+)\[type=["']?([^"'\]]+)["']?\]$/i.exec(sel);
					if (m) return node.tagName?.toLowerCase() === m[1]!.toLowerCase() && (node.type === m[2] || node.getAttribute?.("type") === m[2]);
				}
				return node.tagName?.toLowerCase() === sel.toLowerCase();
			};
			const walk = (node: any) => {
				for (const c of node.children ?? []) {
					if (match(c)) out.push(c);
					walk(c);
				}
			};
			walk(el);
			return out;
		},
	};
	return el;
}

class FakeEvent {
	defaultPrevented = false;
	_stopPropagation = false;
	bubbles: boolean;
	cancelable: boolean;
	target: any = null;
	currentTarget: any = null;
	key = "";
	ctrlKey = false;
	metaKey = false;
	shiftKey = false;
	altKey = false;
	constructor(public type: string, init: Record<string, any> = {}) {
		this.bubbles = Boolean(init.bubbles);
		this.cancelable = init.cancelable !== false;
		Object.assign(this, init);
	}
	preventDefault() {
		this.defaultPrevented = true;
	}
	stopPropagation() {
		this._stopPropagation = true;
	}
}

// Unconditionally install full headless DOM/window shims (all descriptors are captured above and restored in afterAll)
// so any barebones DOM mock leaked by an earlier test file in the same Bun process can never break DOM widget tests (C2-MD-11).
const memStorage = new Map<string, string>();
(globalThis as any).localStorage = {
	getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
	setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
	removeItem: (k: string) => void memStorage.delete(k),
	clear: () => memStorage.clear(),
};
const windowListeners = new Map<string, Set<(ev: any) => void>>();
const fakeLocation = { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" };
(globalThis as any).window = {
	Error,
	Map,
	Set,
	innerWidth: 1200,
	innerHeight: 800,
	addEventListener(type: string, fn: (ev: any) => void) {
		let set = windowListeners.get(type);
		if (!set) {
			set = new Set();
			windowListeners.set(type, set);
		}
		set.add(fn);
	},
	removeEventListener(type: string, fn: (ev: any) => void) {
		windowListeners.get(type)?.delete(fn);
	},
	dispatchEvent(ev: any) {
		for (const fn of [...(windowListeners.get(ev.type) ?? [])]) fn(ev);
		return !ev.defaultPrevented;
	},
	_listeners: windowListeners,
	location: fakeLocation,
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	open: () => null,
};
(globalThis as any).location = fakeLocation;
const fakeBody = makeFakeElement("body");
(globalThis as any).document = {
	body: fakeBody,
	activeElement: fakeBody,
	documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
	createElement: (tag: string) => makeFakeElement(tag),
	getElementById: () => null,
	head: { append() {} },
	querySelector: () => null,
	querySelectorAll: () => [],
	addEventListener() {},
	removeEventListener() {},
};
(globalThis as any).self = globalThis;
(globalThis as any).Event = FakeEvent;
(globalThis as any).KeyboardEvent = FakeEvent;
(globalThis as any).MouseEvent = FakeEvent;
if (typeof (globalThis as any).Node === "undefined") {
	(globalThis as any).Node = class {};
}
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
(globalThis as any).ResizeObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

// Only mock monaco-editor/* and Vite ?worker imports (never mock app source modules).
const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: { from: () => ({}), file: (p: string) => ({ fsPath: p }) },
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: { KeyB: 1, KeyI: 2, KeyX: 3, Backquote: 4, KeyH: 5, KeyK: 6, KeyL: 7, KeyC: 8, Enter: 9, Tab: 10, Backspace: 11 },
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
	}),
	editor: noopProxy({ getEditors: () => [], getModels: () => [], ScrollType: { Immediate: 1 } }),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(REPO_ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));

// Real DialogQueue-backed dialogs.tsx override so alphabetical CI never inherits an earlier suite's stub.
let activeTestOverlay: DialogOverlay | null = null;
const testDialogQueue = DialogQueue.unified((ov) => {
	activeTestOverlay = ov;
});
const currentDialogOverlay = () => activeTestOverlay;
function finishDialogOverlayForTest(value: unknown): boolean {
	const cur = activeTestOverlay;
	if (!cur) return false;
	testDialogQueue.finishOverlay(cur, value);
	return true;
}
async function waitForDialog(timeoutMs = 1000): Promise<DialogOverlay | null> {
	const deadline = Date.now() + timeoutMs;
	while (!activeTestOverlay && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 2));
	}
	return activeTestOverlay;
}
mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), () => ({
	currentDialogOverlay,
	ask: (title: string, value = "", options?: { secret?: boolean }) => testDialogQueue.ask(title, value, options),
	choose: (title: string, buttons: string[], options?: { danger?: string; details?: Record<string, string> }) =>
		testDialogQueue.choose(title, buttons, options),
	quickPick: (options: any) => (options?.canPickMany ? testDialogQueue.quickPickMany(options) : testDialogQueue.quickPick(options)),
	quickPickMany: (options: any) => testDialogQueue.quickPickMany(options),
	browseWorkspaceFile: (options: any) => testDialogQueue.browseWorkspaceFile(options),
	Dialogs: () => null,
	FileBrowserModal: () => null,
}));

const { connect, disconnectForTest } = await import("../src/view/backend");
const { closeReview } = await import("../src/view/editor/Review");
const {
	buildDroppedPathMarkdown,
	cmAutoWrapExtension,
	cmDuplicateLineOrSelection,
	cmInsertFootnote,
	cmInsertLineAbove,
	cmInsertLineBelow,
	cmInsertLink,
	cmInsertTable,
	cmJoinLines,
	cmPastePlain,
	cmSmartBackspace,
	cmSmartEnter,
	cmSmartTabIndent,
	cmSmartTabOutdent,
	cmTableShiftEnter,
	cmToggleBold,
	cmToggleCheckbox,
	cmToggleComment,
	LIVE_COMMANDS,
	runTableAction,
} = await import("../src/view/editor/cmKeymap");
const { buildRelativeLinkCompletions, buildSlashCommandSnippet, cmMarkdownCompletion, placeCompleterPopup } = await import("../src/view/editor/cmCompletion");
const {
	clickedLink,
	docsLinkSignature,
	followRenderedAnchor,
	guardRenderedLinks,
	hoverTargetForAnchor,
	pressBecomes,
	renderedKeepsElement,
	renderedKeepsStyle,
	RENDERED_PURIFY_CONFIG,
	styleWithoutFetches,
} = await import("../src/view/editor/cmLiveShared");
const { calloutCommitText, CalloutWidget, findCalloutTaskBracketOffset } = await import("../src/view/editor/cmLiveCallout");
const { extraCellsNote, mergeTsvIntoTable, parseTsvGrid, TableWidget } = await import("../src/view/editor/cmLiveTable");
const { DetailsWidget, HeadingCopyLinkWidget, settleFolds, widgetRangeNow } = await import("../src/view/editor/cmLivePlugin");
const { extractMermaidErrorLine, resolveMermaidSvgDimensions } = await import("../src/view/editor/cmMermaid");
const { markdownKeysLabel } = await import("../src/view/editor/editorKeys");
const {
	buildHeadingWikiLink,
	bumpSemanticVersion,
	deduplicatedHeadingAnchorsByLine,
	expandTransclusionsMarkdown,
	extractFootnoteDefinition,
	findInlineMathSpans,
	headingWikiLinkForDoc,
	isValidIsoDate,
	MAX_TRANSCLUSION_DEPTH,
	renderCalloutsHtml,
	serializeTableToCsv,
	serializeTableToTsv,
	validateFrontmatterProperty,
} = await import("../src/view/editor/markdownHtml");
const {
	classifySourceCompletion,
	extractLineContextSnippet,
	extractOutgoingLinks,
	findUnlinkedMentions,
	hasUnclosedPriorFence,
	linkifyMentionInText,
	resolveSourceWikiPlace,
} = await import("../src/view/editor/markdownLinks");
const { invalidateImageCache, listWorkspaceImages, pictureDrawnAgain, resolveImageTarget, saveImageAttachment } = await import("../src/view/editor/imageResolve");
const {
	activeMarkdownTab,
	chooseDefaultLinksTab,
	chooseMarkdownPanelTab,
	computeMinimalTextChange,
	defaultMarkdownPanelTab,
	extractDisplayProperties,
	formatCompactHeaderMeta,
	freshResourceValue,
	groupPropertiesForInspector,
	hasUnclosedFrontMatter,
	markdownLinksSummary,
	markdownPanelTabRequest,
	markdownYamlEditorOpen,
	MD_PANEL_TAB_KEY,
	parseMarkdownPanelTab,
	registerMarkdownPanelOpener,
	requestMarkdownInspector,
	resolveSqlSourcePath,
	safeDecodeUriComponent,
	setMarkdownLinksSummary,
	setMarkdownYamlEditorOpen,
} = await import("../src/view/panels/markdownBridge");
const { emitSplitScrollSync, liveEditorAt, onSplitScrollSync, registerLiveEditor, saveMarkdownSyncAnchor, takeMarkdownSyncAnchor, unregisterLiveEditor } = await import("../src/view/editor/liveBridge");
const { mdOutline, setMdOutline } = await import("../src/view/editor/mdOutline");
const { MarkdownLiveEditor, selShortcutTitle } = await import("../src/view/editor/MarkdownLiveEditor");
const { activeDocIfCurrent, createWithText, insertCalloutInteractive, insertImageInteractive, newNoteFromTemplate, templatesFolderPath } = await import("../src/view/templater");
const { applyMinimalModelEdit, Objects, outlineMenuItems } = await import("../src/view/panels/Objects");
const { recall } = await import("../src/view/graph/canvas");
const { isUnlinkedMentionInOwnerScope, MarkdownInspector, shouldYamlBoxUndoModel, unfinishedSearchNote } = await import("../src/view/panels/MarkdownInspector");
const { clampPaletteHeight, formatSnippetForEditor, Palette } = await import("../src/view/panels/Palette");
const { renameHeadingAcrossWorkspace } = await import("../src/view/projectDocs");
const { LIVE_EDITOR_COMMANDS, MARKDOWN_COMMANDS, MARKDOWN_KEYS } = await import("../src/shared/editorKeymap");
const {
	canonical,
	documents,
	forgetKeptRecord,
	handleRemoteWorkspaceChange,
	historyChanged,
	markdownMode,
	setMarkdownMode,
	setState,
	state,
} = await import("../src/view/state");

const origWorkspace = state.workspace;
const origSettings = structuredClone(DEFAULT_SETTINGS);

/** Captures Solid 2.0.3 dev diagnostics during live createRoot mounts. */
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

/** Minimal Monaco ITextModel mock supporting live Markdown editing & content listeners. */
function makeMockModel(initial: string) {
	let text = initial;
	let disposed = false;
	const listeners = new Set<() => void>();
	const lines = () => text.split(/\r?\n/);
	return {
		getValue: () => text,
		setValue: (next: string) => {
			text = next;
			for (const fn of [...listeners]) fn();
		},
		getEOL: () => (text.includes("\r\n") ? "\r\n" : "\n"),
		getLineCount: () => lines().length,
		getLineContent: (ln: number) => lines()[ln - 1] ?? "",
		getLanguageId: () => "markdown",
		getOffsetAt: ({ lineNumber, column }: { lineNumber: number; column: number }) => {
			const parts = text.split("\n");
			let off = 0;
			for (let i = 0; i < Math.min(lineNumber - 1, parts.length); i++) off += parts[i]!.length + 1;
			return Math.min(text.length, off + Math.max(0, column - 1));
		},
		getPositionAt: (offset: number) => {
			const clamped = Math.max(0, Math.min(offset, text.length));
			const before = text.slice(0, clamped).split("\n");
			return { lineNumber: before.length, column: before[before.length - 1]!.length + 1 };
		},
		pushStackElement() {},
		pushEditOperations(_s: any, edits: any[]) {
			for (const e of [...edits].reverse()) {
				const from = this.getOffsetAt({ lineNumber: e.range.startLineNumber, column: e.range.startColumn });
				const to = this.getOffsetAt({ lineNumber: e.range.endLineNumber, column: e.range.endColumn });
				text = text.slice(0, from) + e.text + text.slice(to);
			}
			for (const fn of [...listeners]) fn();
			return null;
		},
		onDidChangeContent(fn: () => void) {
			listeners.add(fn);
			return { dispose: () => listeners.delete(fn) };
		},
		isDisposed: () => disposed,
		dispose() {
			disposed = true;
			listeners.clear();
		},
	};
}

function resetViewState() {
	for (let i = 0; i < 16 && currentDialogOverlay(); i++) finishDialogOverlayForTest(null);
	invalidateImageCache();
	closeReview();
	documents.clear();
	forgetKeptRecord();
	disconnectForTest();
	setMdOutline(null);
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.centerView = "editors";
		s.activeGroup = 0;
		s.groups = [{ tabs: [], active: null, pinned: [] }];
		s.dirty = {};
		s.settings = structuredClone(DEFAULT_SETTINGS);
	});
	flush();
}

function makeHeadlessView(stateInit: EditorState): EditorView & { dispatches: number } {
	const view: any = {
		state: stateInit,
		dispatches: 0,
		dom: { isConnected: true, querySelectorAll: () => [] },
		focus() {},
		posAtCoords: () => 0,
		dispatch(...specs: TransactionSpec[]) {
			this.dispatches++;
			const tr = this.state.update(...specs);
			this.state = tr.state;
		},
	};
	return view as EditorView & { dispatches: number };
}

/** Lightweight mock WebSocket RPC harness for testing imageResolve multi-root & read-only behavior. */
function installMockBackend(handlers: Record<string, (...args: any[]) => any>) {
	const calls: { method: string; args: any[] }[] = [];
	const prevWs = (globalThis as any).WebSocket;
	class MockWs {
		static CONNECTING = 0;
		static OPEN = 1;
		static CLOSING = 2;
		static CLOSED = 3;
		readyState = 1;
		private listeners = new Map<string, Set<(ev: any) => void>>();
		constructor() {
			queueMicrotask(() => this.emit("open", {}));
		}
		addEventListener(type: string, fn: (ev: any) => void) {
			let set = this.listeners.get(type);
			if (!set) {
				set = new Set();
				this.listeners.set(type, set);
			}
			set.add(fn);
		}
		removeEventListener(type: string, fn: (ev: any) => void) {
			this.listeners.get(type)?.delete(fn);
		}
		private emit(type: string, ev: any) {
			for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
		}
		send(raw: string) {
			const msg = JSON.parse(raw);
			const args: any[] = Array.isArray(msg.args) ? msg.args : [];
			calls.push({ method: msg.method, args });
			const fn = handlers[msg.method];
			queueMicrotask(() => {
				if (!fn) {
					this.emit("message", { data: JSON.stringify({ id: msg.id, error: `unhandled ${msg.method}` }) });
					return;
				}
				try {
					const result = fn(...args);
					this.emit("message", { data: JSON.stringify({ id: msg.id, result }) });
				} catch (err: any) {
					this.emit("message", { data: JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }) });
				}
			});
		}
		close() {
			this.readyState = 3;
		}
	}
	(globalThis as any).WebSocket = MockWs;
	return {
		calls,
		restore: () => {
			(globalThis as any).WebSocket = prevWs;
		},
	};
}

beforeEach(() => {
	resetViewState();
});

afterEach(() => {
	resetViewState();
});

afterAll(() => {
	resetViewState();
	setState((s) => {
		s.workspace = origWorkspace;
		s.settings = structuredClone(origSettings);
	});
	flush();
	for (const [key, desc] of savedDescriptors) {
		if (desc) Object.defineProperty(globalThis, key, desc);
		else delete (globalThis as any)[key];
	}
});

// =============================================================================
// 1. Phase 1 Defect Ratchets (B1–B11) & Q3–Q6 Behavioral Contracts
// =============================================================================

describe("Phase 1 defect ratchets (B1-B11) & confirmed Q3-Q6 contracts [REQ-01][REQ-05][REQ-06][REQ-07][REQ-08][REQ-09][CTR-03][CTR-04][CTR-11][CTR-12][CTR-13][CTR-14][CTR-15][ERR-01][ERR-04][ERR-12]", () => {
	test("[B1] [REQ-08] [CTR-13] buildDroppedPathMarkdown escapes spaces, #, ?, (), and ] in labels while blocking cross-root drops", () => {
		const primaryRoot = "/ws-primary";
		const secRoot = "/ws-secondary";
		const curPath = "/ws-primary/docs/guide.md";

		// Special URL characters & `]` in filename MUST be escaped cleanly
		const imgDrop = buildDroppedPathMarkdown({
			curPath,
			droppedPath: "/ws-primary/docs/my img [v2] #1?a=(b).png",
			ownerRoot: primaryRoot,
			primaryRoot,
		});
		expect("snippet" in imgDrop).toBe(true);
		if ("snippet" in imgDrop) {
			expect(imgDrop.snippet).toContain("![my img [v2\\] #1?a=(b)](");
			expect(imgDrop.snippet).toContain("%20");
			expect(imgDrop.snippet).toContain("%23");
			expect(imgDrop.snippet).toContain("%3F");
			expect(imgDrop.snippet).toContain("%28");
			expect(imgDrop.snippet).toContain("%29");
		}

		// Regular non-md file escapes `]` in link text
		const codeDrop = buildDroppedPathMarkdown({
			curPath,
			droppedPath: "/ws-primary/code/calc[1].ssl",
			ownerRoot: primaryRoot,
			primaryRoot,
		});
		expect(codeDrop).toEqual({ snippet: "[calc[1\\].ssl](../code/calc[1].ssl)" });

		// Cross-root image/file drops MUST be rejected instead of emitting broken `../../otherRoot/...`
		const crossImg = buildDroppedPathMarkdown({
			curPath: "/ws-secondary/docs/sec.md",
			droppedPath: "/ws-primary/assets/logo.png",
			ownerRoot: secRoot,
			primaryRoot,
		});
		expect("error" in crossImg).toBe(true);

		const crossShiftMd = buildDroppedPathMarkdown({
			curPath: "/ws-secondary/docs/sec.md",
			droppedPath: "/ws-primary/docs/spec.md",
			shiftKey: true,
			ownerRoot: secRoot,
			primaryRoot,
		});
		expect("error" in crossShiftMd).toBe(true);
	});

	test("[B2] [Q4] [CTR-13] [REQ-06] [REQ-07] [KNOB-03] resolveImageTarget & saveImageAttachment scope to owning secondary workspace folder", async () => {
		const primaryRoot = "/ws-primary";
		const secondaryRoot = "/ws-secondary";
		const secDoc = "/ws-secondary/docs/guide.md";
		const secImg = "/ws-secondary/docs/diagram.png";
		const writtenPaths: string[] = [];

		const mockRpc = installMockBackend({
			files: () => ["/ws-primary/docs/other.png", secImg],
			writeImage: (filePath: string) => {
				writtenPaths.push(filePath);
				return { path: filePath };
			},
			create: (filePath: string) => {
				writtenPaths.push(filePath);
				return {};
			},
			write: () => ({}),
		});
		try {
			await connect();
			const ws: Workspace = {
				root: primaryRoot,
				name: "Primary",
				folders: [
					{ path: primaryRoot, name: "Primary", primary: true, readOnly: false },
					{ path: secondaryRoot, name: "Secondary", readOnly: false },
				],
			};
			setState((s) => {
				s.workspace = ws;
				s.project = {
					configured: true,
					path: `${primaryRoot}/project.toml`,
					name: "Demo",
					description: "",
					docs: "docs",
					schema: "schema",
					plans: "design",
					tests: "tests",
					code: ".",
				};
				s.settings.attachmentsFolder = "";
			});
			flush();

			// Relative image in secondary workspace folder MUST resolve inside secondaryRoot!
			const resolved = await resolveImageTarget("./diagram.png", secDoc);
			expect(resolved?.filePath).toBe(secImg);
			// ERR-06: Explicit traversal escaping owning secondary folder MUST be rejected!
			expect(await resolveImageTarget("../../../etc/passwd", secDoc)).toBeNull();

			// Pasting an image into a secondary folder Markdown file MUST save inside secondaryRoot, NOT primaryRoot!
			const blob = new File([new Uint8Array([137, 80, 78, 71])], "arch.png", { type: "image/png" });
			const saved = await saveImageAttachment(blob, secDoc);
			expect(saved).not.toBeNull();
			expect(saved!.path.startsWith(secondaryRoot)).toBe(true);
			expect(saved!.path.startsWith(primaryRoot)).toBe(false);
			expect(writtenPaths.some((p) => p.startsWith(secondaryRoot))).toBe(true);
		} finally {
			mockRpc.restore();
		}
	});

	test("[B2] [Q4] [CTR-13] multi-root owning folder root helper is wired across LiveEditor, cmLivePlugin, markdownLinks, hoverPreview & MarkdownInspector", () => {
		for (const file of [
			"src/view/editor/MarkdownLiveEditor.tsx",
			"src/view/editor/cmLivePlugin.ts",
			"src/view/editor/imageResolve.ts",
			"src/view/editor/markdownLinks.ts",
			"src/view/editor/hoverPreview.ts",
			"src/view/panels/MarkdownInspector.tsx",
		]) {
			const src = readSrc(file);
			expect(src, `${file} must resolve owning workspace folder via folderForPath`).toContain("folderForPath");
		}
		// Primary-rooted project features stay Primary-scoped (Q4)
		expect(templatesFolderPath()).toBeNull();
		setState((s) => {
			s.workspace = {
				root: "/ws-primary",
				name: "Primary",
				folders: [
					{ path: "/ws-primary", name: "Primary", primary: true },
					{ path: "/ws-secondary", name: "Secondary" },
				],
			};
		});
		flush();
		expect(templatesFolderPath()).toBe("/ws-primary/docs/templates");
	});

	test("[B3] [Q3] [CTR-12] [ERR-12] saveImageAttachment refuses writes inside a read-only workspace folder without hitting backend", async () => {
		const roRoot = "/ws-readonly";
		const roDoc = "/ws-readonly/docs/guide.md";
		const mockRpc = installMockBackend({
			files: () => [],
			writeImage: () => {
				throw new Error("must not write to read-only folder");
			},
			create: () => {
				throw new Error("must not create in read-only folder");
			},
		});
		try {
			await connect();
			setState((s) => {
				s.workspace = {
					root: roRoot,
					name: "Locked",
					folders: [{ path: roRoot, name: "Locked", primary: true, readOnly: true }],
				};
			});
			flush();

			const blob = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
			const saved = await saveImageAttachment(blob, roDoc);
			expect(saved).toBeNull();
			expect(mockRpc.calls.some((c) => c.method === "writeImage" || c.method === "create")).toBe(false);
		} finally {
			mockRpc.restore();
		}
	});

	test("[B3] [Q3] [B10] [CTR-12] [ERR-12] Read-only guards cover LiveEditor, Table export, and Inspector workflow mutations per Q3", () => {
		const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		const tableSrc = readSrc("src/view/editor/cmLiveTable.ts");
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");

		// LiveEditor: followWiki, CREATE_MISSING, onSaveCodeSnippet, Read-mode context menu EDIT
		const followWikiBlock = liveSrc.slice(liveSrc.indexOf("const followWiki = async"), liveSrc.indexOf("const followTicket ="));
		expect(followWikiBlock).toContain("isPathReadOnly(dest)");
		const saveSnippetBlock = liveSrc.slice(liveSrc.indexOf("onSaveCodeSnippet:"), liveSrc.indexOf("onFormatCode:"));
		expect(saveSnippetBlock).toContain("isPathReadOnly");
		expect(liveSrc).toContain("!isPathReadOnly(brokenLeads.file)");
		expect(liveSrc).toContain("isPathReadOnly(missingTargetPath)");
		// B10: Read-mode context menu does not offer Edit in Live view when file is read-only
		const readCtxBlock = liveSrc.slice(liveSrc.indexOf("if (isRead()) {"), liveSrc.indexOf("const main = cmView.state.selection.main;"));
		expect(readCtxBlock).toContain("!isReadOnlyFile()");

		// Table CSV export guards read-only destination & compares canonical roots (QA-7)
		const exportBlock = tableSrc.slice(tableSrc.indexOf("const exportCsv ="), tableSrc.indexOf("const dispatchEdit ="));
		expect(exportBlock).toContain("isPathReadOnly(dest)");
		expect(exportBlock).toContain("canonical(exportRoot) === canonical(appState.workspace.root)");

		// Inspector: followWiki RO guard + Q3 read-only folder gating on status/Promote/Ticket Work/Linked Tickets/SQL Source/Export menu
		const inspWikiBlock = inspSrc.slice(inspSrc.indexOf("const followWiki = async"), inspSrc.indexOf("const ticketFile ="));
		expect(inspWikiBlock).toContain("isPathReadOnly(dest)");
		expect(inspSrc).toContain("isPathReadOnly(p)");
		expect(inspSrc).toContain("isPrimaryReadOnly");
		// QA-3: exportMenuItems gates Generate Test Execution Protocol on !isPrimaryReadOnly()
		const exportMenuBlock = inspSrc.slice(inspSrc.indexOf("const exportMenuItems ="), inspSrc.indexOf("// --- Obsidian Hover Page Preview"));
		expect(exportMenuBlock).toContain("!isPrimaryReadOnly()");
		// Status menu must not be interactive when the file is read-only
		expect(inspSrc).toContain('rowProps.fact.key === "status" && listed() && !isFileReadOnly()');
		// Promote / SQL Source / Linked Tickets / Ticket Work unlink respect read-only folder state
		expect(inspSrc).toContain("!isFileReadOnly()");
		// QA-7: Inspector link row tooltips scope relativeTo via owningRoot
		const linksSection = inspSrc.slice(inspSrc.indexOf("currentBacklinks().length > 0"), inspSrc.indexOf("<Show when={hoverCard()}>"));
		expect(linksSection).not.toContain("relativeTo(state.workspace?.root,");
	});

	test("[B4] [CTR-04] [ERR-01] [ERR-04] LiveEditor context-menu EDIT_YAML delegates to ensureFrontmatterAndOpenYaml instead of raw (1,1) insert", () => {
		const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		const editYamlIdx = liveSrc.indexOf("} else if (picked === EDIT_YAML) {");
		expect(editYamlIdx).toBeGreaterThan(-1);
		const editYamlBlock = liveSrc.slice(editYamlIdx, liveSrc.indexOf("} else if (picked === FORMAT_BLOCK", editYamlIdx));
		// Must NOT blindly inject `---title:...` at line 1 col 1 (which buries `<!-- template: ... -->` and ignores unclosed YAML!)
		expect(editYamlBlock).not.toContain("new monaco.Range(1, 1, 1, 1)");
		expect(editYamlBlock).toContain('requestMarkdownInspector("yaml")');
	});

	test("[B5] [CTR-15] [C2-MD-10] [C2-MD-13] [C2-MD-18] CalloutWidget, DetailsWidget & HeadingCopyLinkWidget handle keyboard click events, mouse+window Escape, and Read-mode listener disposal", () => {
		const toggledOffsets: number[] = [];
		const dispatches: any[] = [];
		const st = EditorState.create({
			doc: "> [!NOTE] Demo\n> - [ ] Ship it",
			extensions: [markdown({ base: markdownLanguage })],
		});
		const fakeView: any = {
			state: st,
			dom: makeFakeElement("div"),
			focus() {},
			posAtDOM: () => 0,
			dispatch(spec: any) {
				dispatches.push(spec);
			},
		};
		const parsed = {
			type: "note",
			spec: { type: "note", label: "Note", icon: "i", tone: "info" },
			title: "Demo",
			fold: null,
			body: "",
			raw: "> [!NOTE] Demo",
		};
		const callout = new CalloutWidget(parsed as any, "", 0, st.doc.length, 1, 1, "/ws/docs/a.md", false, 0, "", "d0");
		const dom = callout.toDOM(fakeView) as any;
		const typeBtn = dom.querySelector(".cm-callout-type-btn");
		const pickerEl = dom.querySelector(".cm-callout-type-picker");
		expect(typeBtn).toBeTruthy();
		expect(pickerEl).toBeTruthy();
		expect(pickerEl.hidden).toBe(true);
		expect(typeBtn.getAttribute("aria-expanded")).toBe("false");
		const baseKeydown = windowListeners.get("keydown")?.size ?? 0;
		const baseMousedown = windowListeners.get("mousedown")?.size ?? 0;

		// Mouse click (mousedown preventDefault + click) opens picker, sets aria-expanded, and focuses active pick (C2-MD-13)
		typeBtn.dispatchEvent(new FakeEvent("mousedown", { bubbles: true }));
		typeBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
		expect(pickerEl.hidden).toBe(false);
		expect(typeBtn.getAttribute("aria-expanded")).toBe("true");
		expect(pickerEl.querySelectorAll("button").length).toBeGreaterThan(0);
		const activePick = pickerEl.querySelector(".cm-callout-pick.active");
		expect(activePick?._focused).toBe(true);

		// Even if focus remains outside pickerEl (e.g. on .cm-content after mouse interaction),
		// window capture Escape MUST dismiss the picker, clear aria-expanded, restore focus to typeBtn, and clean up listeners!
		typeBtn.blur();
		const winEsc = new FakeEvent("keydown", { key: "Escape", bubbles: true });
		(globalThis as any).window.dispatchEvent(winEsc);
		expect(winEsc.defaultPrevented).toBe(true);
		expect(pickerEl.hidden).toBe(true);
		expect(typeBtn.getAttribute("aria-expanded")).toBe("false");
		expect(typeBtn._focused).toBe(true);
		expect(windowListeners.get("keydown")?.size ?? 0).toBe(baseKeydown);

		// Opening again and pressing Escape inside picker also closes it
		typeBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
		expect(pickerEl.hidden).toBe(false);
		const firstPick = pickerEl.querySelectorAll("button")[0];
		firstPick.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
		expect(pickerEl.hidden).toBe(true);
		expect(typeBtn._focused).toBe(true);

		// Opening again and pressing Escape directly on typeBtn also closes it
		typeBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
		expect(pickerEl.hidden).toBe(false);
		typeBtn.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
		expect(pickerEl.hidden).toBe(true);
		expect(windowListeners.get("keydown")?.size ?? 0).toBe(baseKeydown);

		// C2-MD-18: Switching to Read mode while callout type picker is open MUST dispose window listeners,
		// reset aria-expanded="false", and NEVER swallow Escape in Read mode (e.g. closing Ctrl+F search)
		typeBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
		expect(pickerEl.hidden).toBe(false);
		expect(typeBtn.getAttribute("aria-expanded")).toBe("true");
		expect(windowListeners.get("keydown")?.size ?? 0).toBe(baseKeydown + 1);
		expect(windowListeners.get("mousedown")?.size ?? 0).toBe(baseMousedown + 1);
		const readCallout = new CalloutWidget(parsed as any, "", 0, st.doc.length, 1, 1, "/ws/docs/a.md", true, 0, "", "d0");
		expect(readCallout.updateDOM(dom, fakeView)).toBe(true);
		expect(pickerEl.hidden).toBe(true);
		expect(typeBtn.getAttribute("aria-expanded")).toBe("false");
		expect(windowListeners.get("keydown")?.size ?? 0).toBe(baseKeydown);
		expect(windowListeners.get("mousedown")?.size ?? 0).toBe(baseMousedown);
		const readEsc = new FakeEvent("keydown", { key: "Escape", bubbles: true });
		(globalThis as any).window.dispatchEvent(readEsc);
		expect(readEsc.defaultPrevented).toBe(false);

		// HeadingCopyLinkWidget activates on keyboard click (ADR 0010)
		const hWidget = new HeadingCopyLinkWidget("Intro", "/ws/docs/a.md", "[[a#Intro]]");
		const hBtn = hWidget.toDOM() as any;
		expect(hBtn.getAttribute("aria-label")).toBe("Copy link [[a#Intro]]");
		hBtn.dispatchEvent(new FakeEvent("click", { bubbles: true }));
		expect(hBtn.classList.contains("is-copied")).toBe(true);

		// DetailsWidget & CheckboxWidget & Mermaid buttons bind click (keyboard Space/Enter)
		const pluginSrc = readSrc("src/view/editor/cmLivePlugin.ts");
		expect(pluginSrc.slice(pluginSrc.indexOf("class DetailsWidget"), pluginSrc.indexOf("class MathWidget"))).toMatch(
			/editBtn\.addEventListener\("click"[\s\S]{0,160}enterRaw/,
		);
		expect(pluginSrc.slice(pluginSrc.indexOf("class CheckboxWidget"), pluginSrc.indexOf("class CodeHeaderWidget"))).toMatch(
			/addEventListener\("click"[\s\S]{0,220}toggle/i,
		);
		void dispatches;
		void toggledOffsets;
	});

	test("[B6] [CTR-15] [REQ-08] all CM6 editing/navigation commands (including Shift-Enter, PastePlain & AutoWrap) return false & dispatch zero changes in readOnly mode", () => {
		const doc = "| A | B |\n| - | - |\n| 1 | 2 |\n\n- [ ] task\nline two\n";
		const roState = EditorState.create({
			doc,
			selection: EditorSelection.cursor(doc.indexOf("- [ ]") + 2),
			extensions: [EditorState.readOnly.of(true), markdown({ base: markdownLanguage }), history()],
		});
		const roTableState = EditorState.create({
			doc,
			selection: EditorSelection.cursor(doc.indexOf("| 1 |") + 2),
			extensions: [EditorState.readOnly.of(true), markdown({ base: markdownLanguage }), history()],
		});

		const commandsToCheck: [string, (v: EditorView) => boolean, EditorState][] = [
			["cmToggleBold", cmToggleBold, roState],
			["cmInsertLink", cmInsertLink, roState],
			["cmToggleCheckbox", cmToggleCheckbox, roState],
			["cmInsertFootnote", cmInsertFootnote, roState],
			["cmInsertTable", cmInsertTable, roState],
			["runTableAction(format)", (v) => runTableAction(v, "md-table-format"), roTableState],
			["cmTableShiftEnter", cmTableShiftEnter, roTableState],
			["cmSmartEnter", cmSmartEnter, roState],
			["cmSmartTabIndent", cmSmartTabIndent, roState],
			["cmSmartTabOutdent", cmSmartTabOutdent, roState],
			["cmSmartBackspace", cmSmartBackspace, roState],
			["cmToggleComment", cmToggleComment, roState],
			["cmDuplicateLineOrSelection", cmDuplicateLineOrSelection, roState],
			["cmJoinLines", cmJoinLines, roState],
			["cmInsertLineBelow", cmInsertLineBelow, roState],
			["cmInsertLineAbove", cmInsertLineAbove, roState],
			["cmPastePlain", cmPastePlain, roState],
		];

		for (const [name, fn, st] of commandsToCheck) {
			const view = makeHeadlessView(st);
			const handled = fn(view);
			expect(handled, `${name} must return false in readOnly mode`).toBe(false);
			expect(view.dispatches, `${name} must not dispatch in readOnly mode`).toBe(0);
		}

		// QA-2: cmAutoWrapExtension also guards view.state.readOnly
		expect(cmAutoWrapExtension).toBeDefined();
		const keymapSrc = readSrc("src/view/editor/cmKeymap.ts");
		const autoWrapBlock = keymapSrc.slice(keymapSrc.indexOf("export const cmAutoWrapExtension"), keymapSrc.indexOf("export function extractImageFiles"));
		expect(autoWrapBlock).toContain("if (view.state.readOnly) return false;");
	});

	test("[QA-1] [CTR-13] [REQ-07] [REQ-08] multi-root relative link completion & rendered widget wikilink/ticket routing work cleanly from Secondary folders", () => {
		const secondaryRoot = "/ws-secondary";
		const here = "/ws-secondary/docs/guide.md";
		const completions = buildRelativeLinkCompletions({
			here,
			ownerRoot: secondaryRoot,
			docs: [
				{ group: "specs", name: "PrimarySpec.md", path: "/ws-primary/docs/specs/PrimarySpec.md", exists: true, title: "Primary Spec" },
			],
			workspaceFiles: [
				"/ws-primary/src/Primary.ssl",
				"/ws-secondary/docs/sibling.md",
				"/ws-secondary/code/helper.ssl",
				here,
			],
		});
		// Must NEVER propose cross-root ../ws-primary/... links that fail linkLeads(href, here, secondaryRoot)
		expect(completions.some((c) => c.insert.includes("ws-primary") || c.detail.includes(".."))).toBe(false);
		expect(completions.some((c) => c.insert === "sibling.md")).toBe(true);
		expect(completions.some((c) => c.insert === "../code/helper.ssl")).toBe(true);

		// Source-mode markdownLinks.ts & CM6 cmCompletion.ts both use buildRelativeLinkCompletions / ownerRoot
		expect(readSrc("src/view/editor/cmCompletion.ts")).toContain("folderForPath");
		expect(readSrc("src/view/editor/markdownLinks.ts")).toContain("buildRelativeLinkCompletions");

		// Rendered wikilink/ticket anchors emit data-md-wiki / data-md-ticket and route to onFollowWiki / onFollowTicket
		const mdHtmlSrc = readSrc("src/view/editor/markdownHtml.ts");
		expect(mdHtmlSrc).toContain('data-md-ticket');
		expect(mdHtmlSrc).toContain('data-md-wiki');
		const followed: string[] = [];
		const stubCb: any = {
			onFollowWiki: (w: string) => followed.push(`wiki:${w}`),
			onFollowTicket: (t: string) => followed.push(`ticket:${t}`),
			onFollowLink: (h: string) => followed.push(`href:${h}`),
		};
		const wikiAnchor = { dataset: { mdWiki: "PrimarySpec#Intro" }, getAttribute: () => "../ws-primary/docs/specs/PrimarySpec.md#intro" } as any;
		const ticketAnchor = { dataset: { mdTicket: "DEMO-1" }, getAttribute: () => "../ws-primary/docs/tickets/DEMO-1.md" } as any;
		const relAnchor = { dataset: {}, getAttribute: () => "./sibling.md" } as any;
		followRenderedAnchor(wikiAnchor, stubCb);
		followRenderedAnchor(ticketAnchor, stubCb);
		followRenderedAnchor(relAnchor, stubCb);
		expect(followed).toEqual(["wiki:PrimarySpec#Intro", "ticket:DEMO-1", "href:./sibling.md"]);
		expect(hoverTargetForAnchor(wikiAnchor).kind).toBe("wiki");
		expect(hoverTargetForAnchor(ticketAnchor).kind).toBe("ticket");
		expect(hoverTargetForAnchor(relAnchor).kind).toBe("href");
	});

	test("[QA-4] [CTR-01] [REQ-14] Objects.tsx applyMinimalModelEdit uses surrogate-safe computeMinimalTextChange", () => {
		const objectsSrc = readSrc("src/view/panels/Objects.tsx");
		const fnBlock = objectsSrc.slice(objectsSrc.indexOf("export function applyMinimalModelEdit"), objectsSrc.indexOf("function findSectionInfo"));
		expect(fnBlock).toContain("computeMinimalTextChange");
		expect(fnBlock).not.toContain("prev.charCodeAt(");

		// Behavioral check with emoji sharing UTF-16 high surrogate (\uD83D)
		let value = "## 🔴 Alpha\nBody\n";
		const editsApplied: { range: any; text: string }[] = [];
		const fakeModel: any = {
			uri: { scheme: "untitled", fsPath: "" },
			getValue: () => value,
			getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
			pushStackElement() {},
			pushEditOperations(_: any, ops: any[]) {
				for (const op of ops) {
					editsApplied.push(op);
					value = value.slice(0, op.range.startColumn - 1) + op.text + value.slice(op.range.endColumn - 1);
				}
			},
		};
		expect(applyMinimalModelEdit(fakeModel, "## 🟢 Alpha\nBody\n")).toBe(true);
		expect(value).toBe("## 🟢 Alpha\nBody\n");
		expect(editsApplied[0]!.text.startsWith("🟢")).toBe(true);
	});

	test("[QA-8] [REQ-03] [REQ-04] [REQ-06] [REQ-07] [CTR-06] [STATE-07] TableWidget, CalloutWidget & DetailsWidget re-render links when docs() index updates", () => {
		// 1. docsLinkSignature changes across async startup load, renames, title & status edits
		const emptyDocs: any[] = [];
		const loadedDocs: any[] = [
			{ group: "specs", name: "Due-soon-report.md", path: "/ws/docs/specs/Due-soon-report.md", exists: true, title: "Due soon report" },
			{ group: "tickets", name: "DEMO-101.md", path: "/ws/docs/tickets/DEMO-101.md", exists: true, ticket: "DEMO-101", title: "Due dates", status: "in-progress" },
		];
		const updatedDocs: any[] = [
			loadedDocs[0],
			{ ...loadedDocs[1], status: "done" },
		];
		const sig0 = docsLinkSignature(emptyDocs);
		const sig1 = docsLinkSignature(loadedDocs);
		const sig2 = docsLinkSignature(updatedDocs);
		expect(sig0).not.toBe(sig1);
		expect(sig1).not.toBe(sig2);
		expect(docsLinkSignature(loadedDocs)).toBe(sig1);

		// 2. TableWidget eq() & updateDOM() respond to docsSig changes even when raw Markdown is unchanged
		const rawTbl = "| Link | Ticket |\n| --- | --- |\n| [[Due-soon-report]] | DEMO-101 |";
		const t0 = new TableWidget(rawTbl, 0, rawTbl.length, 1, "/ws-sec/guide.md", false, sig0);
		const t0Same = new TableWidget(rawTbl, 0, rawTbl.length, 1, "/ws-sec/guide.md", false, sig0);
		const t1 = new TableWidget(rawTbl, 0, rawTbl.length, 1, "/ws-sec/guide.md", false, sig1);
		expect(t0.eq(t0Same)).toBe(true);
		expect(t0.eq(t1)).toBe(false);

		let syncCalls = 0;
		const fakeDom: any = {
			__tableCtrl: {
				view: null,
				raw: rawTbl,
				from: 0,
				to: rawTbl.length,
				startLine: 1,
				filePath: "/ws-sec/guide.md",
				readMode: false,
				docsSig: sig0,
				table: null,
				activeCell: null,
				pendingFocus: null,
				closeActiveCell() {},
				syncAll() {
					syncCalls++;
				},
			},
		};
		// Same docsSig -> no redundant syncAll
		expect(t0Same.updateDOM(fakeDom, {} as any)).toBe(true);
		expect(syncCalls).toBe(0);
		// Changed docsSig (async docs() load finished!) -> syncAll re-renders table links!
		expect(t1.updateDOM(fakeDom, {} as any)).toBe(true);
		expect(syncCalls).toBe(1);
		expect(fakeDom.__tableCtrl.docsSig).toBe(sig1);

		// 3. CalloutWidget & DetailsWidget eq() detect docsSig changes
		const parsedCallout: any = { spec: { type: "note", tone: "info", label: "Note", icon: "" }, title: "Refs", fold: null };
		const c0 = new CalloutWidget(parsedCallout, "See [[Due-soon-report]] and DEMO-101", 0, 40, 1, 2, "/ws-sec/guide.md", false, 0, "", sig0);
		const c0Same = new CalloutWidget(parsedCallout, "See [[Due-soon-report]] and DEMO-101", 0, 40, 1, 2, "/ws-sec/guide.md", false, 0, "", sig0);
		const c1 = new CalloutWidget(parsedCallout, "See [[Due-soon-report]] and DEMO-101", 0, 40, 1, 2, "/ws-sec/guide.md", false, 0, "", sig1);
		expect(c0.eq(c0Same)).toBe(true);
		expect(c0.eq(c1)).toBe(false);

		const d0 = new DetailsWidget("Summary", "See [[Due-soon-report]]", false, 50, 0, "/ws-sec/guide.md", false, 0, sig0);
		const d0Same = new DetailsWidget("Summary", "See [[Due-soon-report]]", false, 50, 0, "/ws-sec/guide.md", false, 0, sig0);
		const d1 = new DetailsWidget("Summary", "See [[Due-soon-report]]", false, 50, 0, "/ws-sec/guide.md", false, 0, sig1);
		expect(d0.eq(d0Same)).toBe(true);
		expect(d0.eq(d1)).toBe(false);

		// 4. cmLivePlugin.ts threads docsSig into TableWidget, CalloutWidget, DetailsWidget & TransclusionWidget
		const pluginSrc = readSrc("src/view/editor/cmLivePlugin.ts");
		expect(pluginSrc).toContain("docsLinkSignature(docs())");
		const matchCtorCalls = (cls: string) => {
			const calls: string[] = [];
			const needle = `new ${cls}(`;
			let idx = 0;
			while ((idx = pluginSrc.indexOf(needle, idx)) !== -1) {
				let depth = 0;
				let end = idx + needle.length - 1;
				for (let i = end; i < pluginSrc.length; i++) {
					const ch = pluginSrc[i];
					if (ch === "(") depth++;
					else if (ch === ")") {
						depth--;
						if (depth === 0) {
							end = i + 1;
							break;
						}
					}
				}
				calls.push(pluginSrc.slice(idx, end));
				idx = end;
			}
			return calls;
		};
		const tableCalls = matchCtorCalls("TableWidget");
		expect(tableCalls.length).toBeGreaterThanOrEqual(2);
		for (const call of tableCalls) expect(call).toContain("docsSig");
		const calloutCalls = matchCtorCalls("CalloutWidget");
		expect(calloutCalls.length).toBeGreaterThanOrEqual(2);
		for (const call of calloutCalls) expect(call).toContain("docsSig");
		const detailsCalls = matchCtorCalls("DetailsWidget");
		expect(detailsCalls.length).toBeGreaterThanOrEqual(1);
		for (const call of detailsCalls) expect(call).toContain("docsSig");
		const transCalls = matchCtorCalls("TransclusionWidget");
		expect(transCalls.length).toBeGreaterThanOrEqual(2);
		for (const call of transCalls) expect(call).toContain("docsSig");
	});

	test("[B7] [CTR-14] CommonMark §4.5: inline ```code``` backtick info strings never open phantom fences across view scanners", () => {
		// 1. Source-mode hasUnclosedPriorFence
		expect(hasUnclosedPriorFence("```inline``` is not a fence\n")).toBe(false);
		expect(hasUnclosedPriorFence("```ssl\n:DECLARE x;\n")).toBe(true);
		expect(hasUnclosedPriorFence("```ssl\n:DECLARE x;\n```\n")).toBe(false);

		// 2. CM6 fence language completion after an inline ```code``` line
		const ext = cmMarkdownCompletion(() => "/ws/docs/a.md");
		expect(ext).toBeDefined();
		// Also verify source scanners in cmCompletion, cmLivePlugin, hoverPreview use canonical CommonMark §4.5 helpers (markdownFences.ts)
		expect(readSrc("src/view/editor/cmCompletion.ts")).toContain("unclosedFenceIn");
		expect(readSrc("src/view/editor/cmLivePlugin.ts")).toContain("matchFenceOpen");
		expect(readSrc("src/view/editor/hoverPreview.ts")).toContain("unclosedFenceIn");
		expect(readSrc("src/view/editor/hoverPreview.ts")).toContain("matchFenceOpen");
		// 3. Classify Source completion after inline ```code``` line works
		expect(classifySourceCompletion("```s", "", hasUnclosedPriorFence("```inline``` prose\n\n"))).toEqual({ kind: "fence", typed: "s" });
	});

	test("[B8] [CTR-01] [STATE-02] MarkdownLiveEditor.tsx external sync uses surrogate-safe computeMinimalTextChange", () => {
		const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		const syncStart = liveSrc.indexOf("const modelSub = model?.onDidChangeContent(");
		const syncEnd = liveSrc.indexOf("const stopReveal =", syncStart);
		const syncBody = liveSrc.slice(syncStart, syncEnd);
		expect(syncBody).toContain("computeMinimalTextChange");
		expect(syncBody).not.toContain("cur.charCodeAt(");

		// Behavioral verification: replacing one emoji with another sharing high surrogate never splits surrogate pair
		const diff = computeMinimalTextChange("status: 🔴 blocked", "status: 🟢 done");
		expect(diff).not.toBeNull();
		const applied = "status: 🔴 blocked".slice(0, diff!.start) + diff!.insert + "status: 🔴 blocked".slice(diff!.endPrev);
		expect(applied).toBe("status: 🟢 done");
		expect(diff!.insert.startsWith("🟢")).toBe(true);
	});

	test("[B9] [CTR-03] [STATE-06] guardRenderedLinks prevents top-level navigation and routes unguarded href clicks safely", () => {
		const host = makeFakeElement("div");
		const anchor = makeFakeElement("a");
		anchor.setAttribute("href", "https://example.org/spec");
		host.appendChild(anchor);
		const followed: string[] = [];
		const stop = guardRenderedLinks(host, (href) => followed.push(href));
		const ev = new FakeEvent("click", { bubbles: true, target: anchor });
		anchor.dispatchEvent(ev);
		expect(ev.defaultPrevented).toBe(true);
		expect(followed).toEqual(["https://example.org/spec"]);
		stop();

		// MarkdownInspector portaled hover card also attaches guardRenderedLinks
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		const hoverCardIdx = inspSrc.indexOf("md-hover-body md");
		expect(hoverCardIdx).toBeGreaterThan(-1);
		expect(inspSrc.slice(hoverCardIdx - 120, hoverCardIdx + 900)).toContain("guardRenderedLinks");
	});

	test("[Q6] [REQ-07] [REQ-09] footnote auto-numbering skips YAML frontmatter and fenced code blocks across Live, Slash, and Source", () => {
		const md = [
			"---",
			'note: "[^9]"',
			"---",
			"",
			"```md",
			"Example [^7] inside fence",
			"```",
			"",
			"Body paragraph [^1].",
		].join("\n");

		// Slash command
		const slash = buildSlashCommandSnippet("footnote", { docText: md });
		expect(slash?.insert).toBe("[^2]");
		expect(slash?.appendEnd).toContain("[^2]: ");

		// CM6 command
		const st = EditorState.create({
			doc: md,
			selection: EditorSelection.cursor(md.length),
			extensions: [markdown({ base: markdownLanguage })],
		});
		const view = makeHeadlessView(st);
		expect(cmInsertFootnote(view)).toBe(true);
		expect(view.state.doc.toString()).toContain("Body paragraph [^1].[^2]");
		expect(view.state.doc.toString()).toContain("[^2]: ");
		expect(view.state.doc.toString()).not.toContain("[^10]");

		// Source-mode markdownKeys.ts uses shared nextFootnoteNumber
		const keysSrc = readSrc("src/view/editor/markdownKeys.ts");
		expect(keysSrc).toContain("nextFootnoteNumber");
	});

	test("[B11] [C2-MD-05] [C2-MD-14] [C2-MD-19] [C2-MD-20] [CTR-11] all 27 built-in themes (including Split Warm dual polarity) meet WCAG AA (>= 4.5:1) across all Markdown Live, Hover & Inspector surfaces and :hover states, and callout actions overlay cleanly at narrow widths", () => {
		const parseHex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
		const mix = (fg: string, pct: number, bg: string) => {
			const a = parseHex(fg);
			const b = parseHex(bg);
			const t = pct / 100;
			const r = Math.round(a[0]! * t + b[0]! * (1 - t));
			const g = Math.round(a[1]! * t + b[1]! * (1 - t));
			const bl = Math.round(a[2]! * t + b[2]! * (1 - t));
			return `#${[r, g, bl].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
		};

		// CSS source invariants verifying fixed foreground/tint tokens for all 19 Cycle 2 contrast rules (C2-MD-05 + C2-MD-14 + C2-MD-20)
		// and C2-MD-19 callout-actions overlay positioning so narrow 720px headers never crush callout titles
		const cmLiveCss = readSrc("src/view/editor/cmLive.css");
		const styleCss = readSrc("src/view/style.css");
		const ruleOf = (css: string, selector: string) => {
			const idx = css.indexOf(selector);
			expect(idx, `Missing CSS rule ${selector}`).toBeGreaterThan(-1);
			return css.slice(idx, css.indexOf("}", idx) + 1);
		};
		expect(ruleOf(cmLiveCss, ".cm-md-callout-head,\n.md .md-callout-head {")).toContain("position: relative;");
		const actionsRule = ruleOf(cmLiveCss, ".cm-callout-actions {");
		expect(actionsRule).toContain("position: absolute;");
		expect(actionsRule).toContain("pointer-events: none;");
		expect(actionsRule).toContain("background: color-mix(");
		expect(ruleOf(cmLiveCss, ".cm-md-callout:hover .cm-callout-actions,\n.cm-md-callout:focus-within .cm-callout-actions,\n.cm-md-callout[data-editing=\"true\"] .cm-callout-actions {")).toContain("pointer-events: auto;");
		expect(ruleOf(cmLiveCss, ".cm-callout-action-btn {")).toContain("color: var(--editor-fg, var(--fg));");
		expect(ruleOf(cmLiveCss, "\n.cm-md-prop-tag {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".cm-md-prop-tag:hover,\n.cm-md-prop-tag:focus-visible {")).toContain("20%");
		expect(ruleOf(cmLiveCss, ".cm-md-props-edit.active {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".md-work-unlink:hover {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".cm-md-table-toolbar button.active,\n.cm-tbl-bar button.active {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".cm-md-table-toolbar button.danger:hover:not(:disabled),\n.cm-tbl-bar button.danger:hover:not(:disabled) {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".cm-md-img-btn.active {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".cm-editor .cm-md-tag,\n.cm-editor .md .md-tag {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, "\n.md .md-tag {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, "\n.md .md-tag {")).not.toContain("var(--editor-accent");
		expect(ruleOf(cmLiveCss, ".cm-editor .cm-md-fm-search-line {")).toContain("color: var(--editor-fg, var(--fg));");
		expect(ruleOf(cmLiveCss, ".cm-md-fn-ref-read {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".cm-md-fn-ref-read:hover {")).toContain("16%");
		expect(ruleOf(cmLiveCss, ".cm-md-mermaid-err-banner {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".cm-md-mermaid-err-line-btn {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".cm-md-mermaid-err-line-btn:hover {")).toContain("14%, var(--editor-bg, var(--bg))");
		expect(ruleOf(cmLiveCss, ".cm-tbl-range-badge {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".cm-tbl-th-sort:hover,\n.cm-tbl-th-sort.is-sorted {")).toContain("color: var(--editor-strong, var(--strong-fg));");
		expect(ruleOf(cmLiveCss, ".md-hover-step-kind.kind-decision {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(cmLiveCss, ".md-hover-step-kind.kind-end {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-insp-btn.active {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-insp-btn-accent {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-insp-btn-accent:hover {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-insp-prop-row .cm-md-prop-tag {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-inspector .md-work-btn.active {")).toContain("color: var(--strong-fg);");
		expect(ruleOf(styleCss, ".md-usage-group-count {")).toContain("color: var(--fg);");

		const themes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkTheme, "#7fc98f", "#d4a652", "#ff647e", "#6eb4ff", "#9aa0a6"],
					["Classic Light", lightTheme, "#267238", "#9a6700", "#be2841", "#0969da", "#5a6069"],
				] as const
			).map(([name, t, ok, warn, err, info, muted]) => {
				const c = t.colors as Record<string, string>;
				return {
					name,
					s: {
						sideBg: c["sideBar.background"]!,
						panelBg: c["panel.background"] ?? c["sideBar.background"]!,
						bg: c["editor.background"]!,
						fg: c["sideBar.foreground"]!,
						strongFg: c["tab.activeForeground"]!,
						muted: c["descriptionForeground"] ?? muted,
						accent: c["focusBorder"]!,
						ok: c["testing.iconPassed"] ?? ok,
						warning: c["editorWarning.foreground"] ?? warn,
						error: c["editorError.foreground"] ?? err,
						info: c["editorInfo.foreground"] ?? info,
						editorBg: c["editor.background"]!,
						editorFg: c["editor.foreground"]!,
						editorStrong: c["tab.activeForeground"]!,
						editorMuted: c["descriptionForeground"] ?? muted,
						editorAccent: c["focusBorder"]!,
						editorOk: c["testing.iconPassed"] ?? ok,
						editorWarning: c["editorWarning.foreground"] ?? warn,
						editorError: c["editorError.foreground"] ?? err,
						editorInfo: c["editorInfo.foreground"] ?? info,
					},
				};
			}),
		];
		expect(themes).toHaveLength(27);

		for (const { name, s } of themes) {
			const panelBg = (s as any).panelBg ?? s.sideBg;
			// Editor Live/Read surfaces (including all 13 Cycle 2 ratcheted rules & :hover states)
			expect(contrast(s.editorFg, s.editorBg), `${name} editor prose`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 13, s.editorBg)), `${name} .cm-md-tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 20, s.editorBg)), `${name} .cm-md-tag:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorFg, mix(s.editorWarning, 28, s.editorBg)), `${name} .cm-md-highlight`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorFg, mix(s.editorWarning, 8, s.editorBg)), `${name} .cm-md-fm-search-line`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 13, s.editorBg)), `${name} .cm-md-fn-ref-read`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 16, s.editorBg)), `${name} .cm-md-fn-ref-read:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorError, 10, s.editorBg)), `${name} .cm-md-mermaid-err-banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorError, 14, s.editorBg)), `${name} .cm-md-mermaid-err-line-btn:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 14, s.editorBg)), `${name} .cm-tbl-range-badge / .cm-tbl-th-sort`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorAccent, s.editorBg), `${name} .cm-md-link`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorWarning, s.editorBg), `${name} .cm-md-link-broken`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorMuted, s.editorBg), `${name} .cm-md-link-missing`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorInfo, mix(s.editorInfo, 10, s.editorBg)), `${name} callout info`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorOk, mix(s.editorOk, 10, s.editorBg)), `${name} callout ok`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorWarning, mix(s.editorWarning, 10, s.editorBg)), `${name} callout warning`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorError, mix(s.editorError, 10, s.editorBg)), `${name} callout error`).toBeGreaterThanOrEqual(TEXT);
			// Inspector & portaled hover-card chrome surfaces (on sideBg / panelBg)
			expect(contrast(s.strongFg, mix(s.accent, 18, panelBg)), `${name} .cm-md-table-toolbar button.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 20, panelBg)), `${name} .cm-md-img-btn.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.error, 12, panelBg)), `${name} .cm-tbl-bar button.danger:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 12, s.sideBg)), `${name} .cm-md-props-edit.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.error, 12, s.sideBg)), `${name} .md-work-unlink:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 18, s.editorBg)), `${name} .cm-tbl-bar button.active on editor`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 20, s.editorBg)), `${name} .cm-md-img-btn.active on editor`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorError, 12, s.editorBg)), `${name} .cm-tbl-bar button.danger:hover on editor`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 13, s.sideBg)), `${name} hover-card .md-tag / .cm-md-prop-tag / .md-insp-btn.active / .md-work-btn.active`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 18, s.sideBg)), `${name} .cm-md-prop-tag:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 20, s.sideBg)), `${name} hover-card .md-tag:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 8, panelBg)), `${name} .md-insp-btn-accent`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 16, panelBg)), `${name} .md-insp-btn-accent:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mix(s.fg, 8, s.sideBg)), `${name} .md-usage-group-count`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.warning, 16, s.sideBg)), `${name} .md-hover-step-kind.kind-decision`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.ok, 16, s.sideBg)), `${name} .md-hover-step-kind.kind-end`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.warning, mix(s.warning, 12, s.sideBg)), `${name} .cm-md-prop-issue`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.error, 12, s.sideBg)), `${name} .md-insp-warn-pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.ok, 12, s.sideBg)), `${name} .md-readiness-badge.ready`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.warning, 12, s.sideBg)), `${name} .md-readiness-badge.pending`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, mix(s.fg, 8, s.sideBg)), `${name} .md-sql-pill.none`).toBeGreaterThanOrEqual(TEXT);
		}
	});
});

// =============================================================================
// 2. Pairwise Matrix 2 & Bridge / Inspector / Outline / Palette Contracts
//    [REQ-10][REQ-11][REQ-12][REQ-13][REQ-14][REQ-15][REQ-16][REQ-17][REQ-18]
//    [KNOB-02][KNOB-04][KNOB-05][KNOB-06][KNOB-08][KNOB-09][KNOB-10]
// =============================================================================

describe("Inspector, bridge, outline, palette & keybinding parity [REQ-10][REQ-11][REQ-12][REQ-13][REQ-14][REQ-15][REQ-16][REQ-17][REQ-18][KNOB-02][KNOB-04][KNOB-05][KNOB-06][KNOB-08][KNOB-09][KNOB-10]", () => {
	// 2-way covering array generated via pairwise.py (10 rows covering all 57 pairs of 72 combos)
	const PANEL_PAIRWISE: readonly {
		readingHighlight: boolean;
		panelTabStored: string | null;
		hasMeta: boolean;
		outlineSort: "position" | "name" | "kind";
		outlineFollow: "on" | "off";
	}[] = [
		{ readingHighlight: true, panelTabStored: "info", hasMeta: false, outlineSort: "kind", outlineFollow: "off" },
		{ readingHighlight: false, panelTabStored: "outline", hasMeta: true, outlineSort: "name", outlineFollow: "on" },
		{ readingHighlight: true, panelTabStored: null, hasMeta: true, outlineSort: "position", outlineFollow: "off" },
		{ readingHighlight: false, panelTabStored: null, hasMeta: false, outlineSort: "kind", outlineFollow: "on" },
		{ readingHighlight: false, panelTabStored: "info", hasMeta: false, outlineSort: "position", outlineFollow: "on" },
		{ readingHighlight: true, panelTabStored: "outline", hasMeta: false, outlineSort: "name", outlineFollow: "off" },
		{ readingHighlight: true, panelTabStored: "outline", hasMeta: true, outlineSort: "kind", outlineFollow: "on" },
		{ readingHighlight: false, panelTabStored: "info", hasMeta: true, outlineSort: "name", outlineFollow: "off" },
		{ readingHighlight: false, panelTabStored: null, hasMeta: true, outlineSort: "name", outlineFollow: "on" },
		{ readingHighlight: true, panelTabStored: "outline", hasMeta: true, outlineSort: "position", outlineFollow: "off" },
	];

	test.each(PANEL_PAIRWISE)(
		"[KNOB-02][KNOB-08][KNOB-09][STATE-08] pairwise panel tab, reading highlight & outline controls %j",
		({ readingHighlight, panelTabStored, hasMeta, outlineSort, outlineFollow }) => {
			// KNOB-08 / STATE-08: Document panel Info vs Outline tab resolution
			const expected = panelTabStored === "info" || panelTabStored === "outline" ? panelTabStored : hasMeta ? "info" : "outline";
			expect(defaultMarkdownPanelTab(hasMeta, panelTabStored)).toBe(expected);

			// KNOB-02: Reading highlight cursor floor + hover ahead respects enabled toggle
			const activeIdx = resolveReadAssistActiveIndex({ enabled: readingHighlight, unitCount: 5, cursorIndex: 1, pointerIndex: 3 });
			expect(activeIdx).toBe(readingHighlight ? 3 : null);
			const cursorFloor = resolveReadAssistActiveIndex({ enabled: readingHighlight, unitCount: 5, cursorIndex: 4, pointerIndex: 1 });
			expect(cursorFloor).toBe(readingHighlight ? 4 : null);

			// KNOB-09: Outline sort & follow persistence via outlineMenuItems()
			const sortLabel = outlineSort === "position" ? "Sort by: Position" : outlineSort === "name" ? "Sort by: Name" : "Sort by: Type";
			const sortItem = outlineMenuItems().find((i) => typeof i === "object" && i.label === sortLabel);
			expect(sortItem).toBeDefined();
			if (sortItem && typeof sortItem === "object") sortItem.run();
			flush();
			expect(recall("outline.sort")).toBe(outlineSort);
			expect((outlineMenuItems().find((i) => typeof i === "object" && i.label === sortLabel) as any)?.checked).toBe(true);

			const wantFollow = outlineFollow === "on";
			const followItem = outlineMenuItems().find((i) => typeof i === "object" && i.label === "Follow cursor");
			expect(followItem).toBeDefined();
			if (followItem && typeof followItem === "object" && Boolean(followItem.checked) !== wantFollow) {
				followItem.run();
				flush();
			}
			expect(recall("outline.follow")).toBe(wantFollow ? "on" : "off");
			expect(Boolean((outlineMenuItems().find((i) => typeof i === "object" && i.label === "Follow cursor") as any)?.checked)).toBe(wantFollow);
		},
	);

	test("[REQ-10][REQ-11][REQ-12][REQ-13][REQ-17][KNOB-08][KNOB-10][STATE-05][STATE-08][ERR-01][ERR-05][ERR-09][ERR-10][ERR-11] Inspector bridge, property grouping, validation, links & Palette helpers", () => {
		expect(MD_PANEL_TAB_KEY).toBe("md.panel.tab");
		expect(parseMarkdownPanelTab("info")).toBe("info");
		expect(parseMarkdownPanelTab("bad")).toBeNull();
		let opened = 0;
		registerMarkdownPanelOpener(() => {
			opened++;
		});
		chooseMarkdownPanelTab("outline");
		flush();
		expect(activeMarkdownTab()).toBe("outline");
		requestMarkdownInspector("links");
		flush();
		expect(opened).toBe(1);
		expect(markdownPanelTabRequest()?.focus).toBe("links");
		setMarkdownYamlEditorOpen(true);
		flush();
		expect(markdownYamlEditorOpen()).toBe(true);
		setMarkdownYamlEditorOpen(false);
		setMarkdownLinksSummary({ path: "/ws/a.md", backlinks: 2, outgoing: 3, unlinked: 1, broken: 1, total: 6 });
		flush();
		expect(markdownLinksSummary()?.broken).toBe(1);

		const compact = formatCompactHeaderMeta({ ticket: "DEMO-1", status: "in-progress", totalLinks: 6, brokenLinks: 1 });
		expect(compact).toMatchObject({ ticketLabel: "DEMO-1", statusLabel: "in-progress", linksLabel: "Links (6)", brokenCount: 1 });
		expect(chooseDefaultLinksTab({ backlinks: 2, outgoing: 3, unlinked: 1, brokenOutgoing: 1 })).toBe("outgoing");
		expect(chooseDefaultLinksTab({ backlinks: 2, outgoing: 3, unlinked: 1, brokenOutgoing: 0 })).toBe("backlinks");
		expect(chooseDefaultLinksTab({ backlinks: 0, outgoing: 0, unlinked: 2, brokenOutgoing: 0 })).toBe("unlinked");

		// Property extraction, grouping & validation
		const facts = extractDisplayProperties({ title: "Skip", status: "active", version: "1.0", owner: "QA", tags: ["a", ""] });
		expect(facts.map((f) => f.key)).toEqual(["status", "version", "owner", "tags"]);
		const grouped = groupPropertiesForInspector(facts);
		expect(grouped.primary.map((f) => f.key)).toEqual(["status", "tags"]);
		expect(grouped.governance.map((f) => f.key)).toEqual(["version", "owner"]);
		expect(isValidIsoDate("2026-02-28")).toBe(true);
		expect(isValidIsoDate("2026-02-30")).toBe(false);
		expect(bumpSemanticVersion("1.2", "minor")).toBe("1.3");
		expect(bumpSemanticVersion("1.2", "major")).toBe("2.0");
		expect(
			validateFrontmatterProperty("due", "2026-02-31", {
				knownTickets: new Set(["demo-1"]),
				existingFiles: new Set(),
			})?.kind,
		).toBe("invalid-date");
		expect(
			validateFrontmatterProperty("ticket", "NOPE-9", {
				knownTickets: new Set(["demo-1"]),
				existingFiles: new Set(),
				workspaceRoot: "/ws",
			})?.kind,
		).toBe("unknown-ticket");
		expect(
			validateFrontmatterProperty("specs", "docs/specs/missing.md", {
				knownTickets: new Set(),
				existingFiles: new Set(["/ws/docs/specs/real.md"]),
				workspaceRoot: "/ws",
				docPath: "/ws/docs/tickets/DEMO-1.md",
			})?.kind,
		).toBe("missing-file");

		// SQL source path & traversal rejection + unclosed YAML + URI decode + freshResourceValue
		expect(resolveSqlSourcePath("schema/db/t.sql", "/ws/schema/db/t.md", "/ws")).toBe("/ws/schema/db/t.sql");
		expect(resolveSqlSourcePath("../../../etc/passwd", "/ws/schema/db/t.md", "/ws")).toBe("");
		expect(hasUnclosedFrontMatter("---\ntitle: A\nbody")).toBe(true);
		expect(hasUnclosedFrontMatter("<!-- template: name=\"T\" -->\n---\ntitle: A\n")).toBe(true);
		expect(hasUnclosedFrontMatter("---\ntitle: A\n---\nbody")).toBe(false);
		expect(safeDecodeUriComponent("%E0%A4%A")).toBe("%E0%A4%A");
		expect(freshResourceValue(true, { key: "k", value: 1 }, "k")).toBeUndefined();
		expect(freshResourceValue(false, { key: "other", value: 1 }, "k")).toBeUndefined();
		expect(freshResourceValue(false, { key: "k", value: 42 }, "k")).toBe(42);

		// ERR-09: unfinishedSearchNote timeout disclosure
		expect(unfinishedSearchNote(false, 2, "uses")).toBe("");
		expect(unfinishedSearchNote(true, 0, "uses")).toContain("not known");
		expect(unfinishedSearchNote(true, 3, "mentions")).toContain("more mentions");

		// ERR-11: activeDocIfCurrent aborts when workspace root or active tab switches mid-prompt
		setState((s) => {
			s.workspace = { root: "/ws-a", name: "A", folders: [{ path: "/ws-a", name: "A", primary: true }] };
			s.groups[0]!.active = "/ws-a/docs/one.md";
		});
		flush();
		expect(activeDocIfCurrent("/ws-other", "/ws-a/docs/one.md")).toBeNull();
		expect(activeDocIfCurrent("/ws-a", "/ws-a/docs/two.md")).toBeNull();

		// Outgoing links, unlinked mentions, linkify
		const outgoing = extractOutgoingLinks("See [Spec](./spec.md) and [[Guide]] and [Web](https://example.com)", "/ws/docs/a.md", [
			{ group: "specs", name: "spec.md", path: "/ws/docs/spec.md", exists: true, title: "Spec" },
		], { root: "/ws" });
		expect(outgoing.some((o) => o.kind === "link")).toBe(true);
		expect(outgoing.some((o) => o.kind === "wiki" && o.broken)).toBe(true);
		expect(outgoing.some((o) => o.kind === "web")).toBe(true);
		const mentions = findUnlinkedMentions(
			{ path: "/ws/docs/specs/sample-intake.md", title: "Sample Intake", stem: "sample-intake" },
			[{ path: "/ws/docs/notes.md", name: "notes.md", text: "We updated Sample Intake today." }],
			new Set(),
		);
		expect(mentions).toHaveLength(1);
		expect(linkifyMentionInText("We updated Sample Intake today.", 1, 11, "Sample Intake", "sample-intake")).toBe(
			"We updated [[sample-intake|Sample Intake]] today.",
		);
		expect(extractLineContextSnippet("line 1\n  line 2  \nline 3", 2)).toBe("line 2");

		// Palette height clamp & snippet formatting
		expect(clampPaletteHeight(null)).toBe(190);
		expect(clampPaletteHeight("10")).toBe(80);
		expect(clampPaletteHeight("999")).toBe(440);
		expect(formatSnippetForEditor("SELECT 1;", "query.sql", true)).toBe("```sql\nSELECT 1;\n```\n");
		expect(formatSnippetForEditor("SELECT 1;", "query.sql", false)).toBe("SELECT 1;");
	});

	test("[KNOB-05][KNOB-06][CTR-07] keybinding 1:1 parity between LIVE_COMMANDS and LIVE_EDITOR_COMMANDS & 7 Markdown defaults", () => {
		expect(Object.keys(LIVE_COMMANDS).sort()).toEqual([...LIVE_EDITOR_COMMANDS].sort());
		expect(MARKDOWN_COMMANDS).toHaveLength(7);
		expect(Object.values(MARKDOWN_KEYS)).toContain("md-bold");
		expect(Object.values(MARKDOWN_KEYS)).toContain("md-checkbox");
	});

	test("[REQ-18][STATE-01] liveBridge anchors, split scroll sync, and mdOutline state round-trip cleanly", () => {
		saveMarkdownSyncAnchor(0, "/ws/a.md", { line: 12, column: 3, topLine: 8 });
		expect(takeMarkdownSyncAnchor(0, "/ws/a.md")).toMatchObject({ line: 12, column: 3, topLine: 8 });
		expect(takeMarkdownSyncAnchor(0, "/ws/a.md")).toBeNull();

		let received = 0;
		const off = onSplitScrollSync((p) => {
			if (p.path === "/ws/a.md") received = p.topLine;
		});
		emitSplitScrollSync(0, "/ws/a.md", 42, 0.5);
		expect(received).toBe(42);
		off();

		const dummy = { path: "/ws/a.md", group: 0 } as any;
		registerLiveEditor(0, dummy);
		expect(liveEditorAt(0)).toBe(dummy);
		unregisterLiveEditor(0, dummy);
		expect(liveEditorAt(0)).toBeUndefined();

		setMdOutline({ path: "/ws/a.md", headings: [{ id: "intro", text: "Intro", level: 1, line: 1 }], activeId: "intro", goTo: () => {} });
		flush();
		expect(mdOutline()?.activeId).toBe("intro");
		setMdOutline(null);
		flush();
	});
});

// =============================================================================
// 3. Security, Sanitization, Transclusions, Math, Mermaid, YAML FSM & Source Contracts
//    [CTR-02][CTR-03][CTR-04][CTR-05][CTR-06][CTR-08][CTR-09][CTR-10][CTR-16]
//    [STATE-04][STATE-07][ERR-02][ERR-03][ERR-06][ERR-07][ERR-08]
// =============================================================================

describe("Security, sanitization, widgets, YAML box FSM & error recovery [CTR-02][CTR-03][CTR-04][CTR-05][CTR-06][CTR-08][CTR-09][CTR-10][CTR-16][STATE-04][STATE-07][ERR-02][ERR-03][ERR-06][ERR-07][ERR-08]", () => {
	test("[CTR-02][CTR-03][ERR-06] rendered HTML sanitization blocks style/form/svg/autoplay/CSS-url and allows only checkbox inputs", () => {
		expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain("style");
		expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain("form");
		expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain("svg");
		expect(RENDERED_PURIFY_CONFIG.FORBID_ATTR).toContain("autoplay");
		expect(renderedKeepsElement("input", "checkbox")).toBe(true);
		expect(renderedKeepsElement("input", "text")).toBe(false);
		expect(styleWithoutFetches("color: red; background: u\\72l(https://evil.test/x.png)")).toBe("color: red");
		const attr = { attrName: "style", attrValue: "background: image-set('https://x/a.png')", keepAttr: true };
		renderedKeepsStyle(attr);
		expect(attr.keepAttr).toBe(false);

		// Deferred pointer capture & link extraction
		expect(pressBecomes(2, 1, 1)).toBe("press");
		expect(pressBecomes(5, 0, 1)).toBe("pan");
		expect(pressBecomes(10, 10, 0)).toBe("released");
		expect(clickedLink({ nodeType: 1, localName: "a", getAttribute: (k: string) => (k === "xlink:href" ? "https://a.test" : null), parentElement: null })).toBe("https://a.test");
		expect(renderCalloutsHtml('<blockquote><p>[!note] Safe<br>Body</p></blockquote>')).toContain("md-callout");
	});

	test("[REQ-05][REQ-06][REQ-07][ERR-07][ERR-08][CTR-06] KaTeX math spans, Mermaid errors/sizing, footnote extraction, and bounded transclusion cycles", async () => {
		// Math skips currency while detecting valid LaTeX
		expect(findInlineMathSpans("Costs $100 and $200 today")).toEqual([]);
		expect(findInlineMathSpans("Formula $x^2 + y^2 = z^2$ works")).toHaveLength(1);
		expect(extractMermaidErrorLine("Parse error on line 4:\nExpecting 'EOF'").line).toBe(4);
		expect(resolveMermaidSvgDimensions(null, null, "0 0 400 200")).toEqual({ width: 400, height: 200 });
		expect(buildHeadingWikiLink("Guide", "Setup")).toBe("[[Guide#Setup]]");
		expect(deduplicatedHeadingAnchorsByLine("# A\n## B\n## B\n").get(3)).toBe("b-1");
		expect(extractFootnoteDefinition("```md\n[^1]: fake\n```\n\n[^1]: real note\n", "1")).toEqual({ text: "real note", line: 5 });

		// Bounded transclusion depth & cycle protection
		expect(MAX_TRANSCLUSION_DEPTH).toBe(2);
		const expanded = await expandTransclusionsMarkdown("![[a]]", "/ws/root.md", async (inner) => {
			if (inner === "a") return { key: "a", docKey: "a", title: "A", path: "/ws/a.md", markdown: "![[b]]" };
			if (inner === "b") return { key: "b", docKey: "b", title: "B", path: "/ws/b.md", markdown: "![[a]]\n![[c]]" };
			return { key: "c", docKey: "c", title: "C", path: "/ws/c.md", markdown: "deep" };
		});
		expect(expanded).toContain("max embed depth reached");
	});

	test("[CTR-05][CTR-06][STATE-07] Callout no-op commit, Details settleFolds, Table TSV/CSV, extraCellsNote, widgetRangeNow & pictureDrawnAgain", () => {
		const shown = { type: "note", title: "Note", fold: null, body: "Hello" };
		expect(calloutCommitText(shown, shown, "> [!NOTE]\n> Hello", false, "", null)).toBeNull();
		expect(findCalloutTaskBracketOffset("> - [ ] item")).toBe(4);
		expect(settleFolds([{ open: true, body: "B" }], ["A", "B"])).toEqual([undefined, { open: true, body: "B" }]);
		expect(parseTsvGrid("A\tB\n1\t2")).toEqual([
			["A", "B"],
			["1", "2"],
		]);
		const tbl = { prefix: "", startLine: 0, endLine: 2, alignments: ["none", "none"] as const, rows: [["A", "B"], ["1", "2"]], extra: [[], ["extra1"]] };
		expect(mergeTsvIntoTable(tbl as any, 1, 0, "X\tY\tZ")?.text).toContain("Z");
		expect(extraCellsNote(tbl as any, 1, false)?.label).toBe("+1");
		expect(serializeTableToTsv(tbl as any)).toBe("A\tB\n1\t2");
		expect(serializeTableToCsv(tbl as any)).toBe("A,B\n1,2");
		expect(widgetRangeNow({ posAtDOM: () => 5, state: { doc: { length: 20 } } } as any, {} as any, 6)).toEqual({ from: 5, to: 11 });
		expect(pictureDrawnAgain("missing.png", "/ws/a.md", 1)).toBe(0);
	});

	test("[STATE-04][CTR-04][ERR-02][ERR-03] seeded YAML box state-machine holds fence lines, flushes clean edits, and reports lost drafts", () => {
		// Typing `---` inside raw YAML box MUST be held back with an inline refusal, never truncating frontmatter!
		const step1 = yamlBoxStep("title: A", "title: A", "title: A\n---", "input");
		expect(step1.write).toBeNull();
		expect(step1.say).toBeTruthy();

		// Fixing the fence line resumes writing immediately
		const step2 = yamlBoxStep("title: A", "title: A\n---", "title: A\nstatus: active", "input");
		expect(step2.write).toBe("title: A\nstatus: active");
		expect(step2.say).toBeNull();

		// Closing while holding an unwriteable fence line reports lost text cleanly
		const step3 = yamlBoxStep("title: A", "title: A\n---", "title: A\n---", "close");
		expect(step3.write).toBeNull();
		expect(step3.lost).toBeTruthy();
	});

	test("[CTR-09][ERR-12] createWithText cleans up 0-byte orphan file if write fails", async () => {
		const trashed: string[] = [];
		const api = {
			create: async () => {},
			write: async () => {
				throw new Error("disk full");
			},
			sizes: async (paths: string[]) => Object.fromEntries(paths.map((p) => [p, 0])),
			trash: async (p: string) => {
				trashed.push(p);
			},
		};
		await expect(createWithText(api as any, "/ws/docs/new.md", "# Title")).rejects.toThrow("disk full");
		expect(trashed).toEqual(["/ws/docs/new.md"]);
	});

	test("[CTR-08][CTR-16][Q5] Inspector async guards, Solid 2.0.3 contracts, Source marksFor contract, and public hygiene", () => {
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		expect(inspSrc).toContain("freshResourceValue");
		expect(inspSrc).toContain("unfinishedSearchNote");
		expect(inspSrc).toContain("safeDecodeUriComponent");
		expect(inspSrc).toContain("InlinePropInput");
		expect(inspSrc).toContain("holdsPendingEdit");
		expect(inspSrc).toContain("hidesTemplateHeader");
		expect(inspSrc).toContain("withTitleFrontMatter");
		expect(inspSrc).toContain("sayNotEditedHere");
		// Q5: Source-mode Ctrl+Click links contract uses marksFor
		const mdLinksSrc = readSrc("src/view/editor/markdownLinks.ts");
		expect(mdLinksSrc).toContain('import { marksFor } from "./markdownLive"');
		// CTR-16: Public hygiene — zero legacy balance/BAL demo identifiers in feature spec or new assurance tests
		const specSrc = readSrc("docs/features/markdown-live-preview-and-inspector.md");
		expect(specSrc).not.toMatch(/\bBAL-\d+\b|analytical balance/i);
	});
});

// =============================================================================
// 3. Cycle 2 Adversarial Assurance Ratchets (C2-MD-01..C2-MD-10)
//    Real Solid 2.0.3 createRoot mounts, Primary-at-index-1+ multi-root backend,
//    nested RO subfolders, onWorkspaceFullReset same-Primary switches, closed-file
//    historyChanged broadcasts, Source #Heading links, and keyboard/focus traps.
// =============================================================================

describe("Cycle 2 adversarial ratchets (C2-MD-01..C2-MD-10) [REQ-02][REQ-03][REQ-04][REQ-06][REQ-07][REQ-08][REQ-10][REQ-13][REQ-14][REQ-15][KNOB-05][CTR-01][CTR-04][CTR-06][CTR-08][CTR-09][CTR-11][CTR-12][CTR-13][CTR-15][STATE-07][STATE-08][ERR-06][ERR-11][ERR-12]", () => {
	test("[C2-MD-01] [C2-MD-10] [CTR-08] [REQ-10] [REQ-14] [REQ-15] live Solid 2.0.3 createRoot mounts of MarkdownInspector, Objects, Palette & MarkdownLiveEditor emit zero diagnostics and clean up mdOutline across group switch", async () => {
		const root = "/ws-solid-mount";
		const mdPath = "/ws-solid-mount/docs/notes.md";
		const canonMd = canonical(mdPath);
		const model = makeMockModel("---\ntitle: Live Mount\nstatus: draft\n---\n\n# Overview\n\n- [ ] Check diagnostics\n");

		const mockRpc = installMockBackend({
			files: () => [mdPath],
			list: () => [],
			linksTo: () => [],
			namesIn: () => [],
			searchScan: () => ({ hits: [], timedOut: false }),
			gitBase: () => null,
			settings: () => ({ effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, folder: {} }),
		});

		try {
			await connect();
			documents.set(canonMd, {
				path: mdPath,
				model: model as any,
				saved: model.getValue(),
				binary: false,
			} as any);
			setState((s) => {
				s.workspace = {
					root,
					name: "SolidMount",
					folders: [{ path: root, name: "SolidMount", primary: true, readOnly: false }],
				};
				s.project = {
					configured: true,
					path: `${root}/project.toml`,
					name: "SolidMount",
					description: "",
					docs: "docs",
					schema: "schema",
					plans: "design",
					tests: "tests",
					code: ".",
				};
				s.centerView = "editors";
				s.activeGroup = 0;
				s.groups = [{ tabs: [canonMd], active: canonMd, pinned: [], mdMode: "live" }];
			});
			flush();

			const diagnostics = await captureSolidDiagnostics(async () => {
				const disposeInspector = createRoot((dispose) => {
					MarkdownInspector();
					return dispose;
				});
				const disposeObjects = createRoot((dispose) => {
					Objects();
					return dispose;
				});
				const disposePalette = createRoot((dispose) => {
					Palette();
					return dispose;
				});
				const disposeEditor = createRoot((dispose) => {
					MarkdownLiveEditor({ path: canonMd, group: 0 });
					return dispose;
				});
				flush();

				// Trigger YAML & Links focus requests, Read mode switch, and back to Live
				requestMarkdownInspector("yaml");
				flush();
				requestMarkdownInspector("links");
				flush();
				setMarkdownMode(canonMd, "read", 0);
				flush();
				setMarkdownMode(canonMd, "live", 0);
				flush();
				await new Promise((r) => setTimeout(r, 20));
				flush();

				// C2-MD-10: Switch activeGroup away BEFORE unmounting MarkdownLiveEditor; mdOutline MUST still clear!
				expect(mdOutline()?.path).toBe(canonMd);
				setState((s) => {
					s.activeGroup = 1;
				});
				flush();
				disposeEditor();
				flush();
				expect(mdOutline()).toBeNull();

				disposePalette();
				disposeObjects();
				disposeInspector();
				flush();
			});

			expect(diagnostics).toEqual([]);
		} finally {
			mockRpc.restore();
		}
	});

	test("[C2-MD-02] [CTR-13] [ERR-06] [REQ-06] [REQ-07] [REQ-13] [REQ-14] multi-root Primary-at-index-1+ scopes backend linksTo, image resolution, image listing, and Secondary heading rename with RO Primary", async () => {
		const tmp = mkdtempSync(join(tmpdir(), "ssl-md-multiroot-"));
		const secRoot = join(tmp, "secondary");
		const priRoot = join(tmp, "primary");
		mkdirSync(join(secRoot, "docs"), { recursive: true });
		mkdirSync(join(priRoot, "docs"), { recursive: true });
		const secTarget = join(secRoot, "docs", "guide.md");
		const secLinker = join(secRoot, "docs", "index.md");
		const secImg = join(secRoot, "docs", "sec-diagram.png");
		const priImg = join(priRoot, "docs", "only-in-primary.png");
		writeFileSync(secTarget, "# Guide\n\n## Old Heading\n\nBody.\n");
		writeFileSync(secLinker, "See [Guide](/docs/guide.md#old-heading) and [Rel](./guide.md).\n");
		writeFileSync(secImg, new Uint8Array([137, 80, 78, 71]));
		writeFileSync(priImg, new Uint8Array([137, 80, 78, 71]));

		const be = createBackend({
			emit() {},
			pick: async () => null,
			trash: async () => {},
			app: REPO_ROOT,
			kind: "app",
			quit() {},
		});
		try {
			await be.ready;
			// Primary at index 1 (NOT index 0), Secondary at index 0
			await be.api.openFolder(secRoot);
			await be.api.addWorkspaceFolder(priRoot, { primary: true, readOnly: true });
			const backlinks = await be.api.linksTo(secTarget);
			expect(backlinks.some((l) => canonical(l.path) === canonical(secLinker))).toBe(true);
		} finally {
			be.dispose();
		}

		// View-layer multi-root isolation: resolveImageTarget & listWorkspaceImages & renameHeadingAcrossWorkspace
		const written = new Map<string, string>();
		const mockRpc = installMockBackend({
			files: () => [secTarget, secLinker, secImg, priImg],
			read: (p: string) => {
				if (canonical(p) === canonical(secTarget)) return { text: readFileSync(secTarget, "utf8"), binary: false };
				if (canonical(p) === canonical(secLinker)) return { text: readFileSync(secLinker, "utf8"), binary: false };
				return { text: "", binary: false };
			},
			write: (p: string, text: string) => {
				written.set(canonical(p), text);
				return {};
			},
			historyKeep: () => true,
		});

		try {
			await connect();
			setState((s) => {
				s.workspace = {
					root: priRoot,
					name: "Primary",
					folders: [
						{ path: secRoot, name: "Secondary", primary: false, readOnly: false },
						{ path: priRoot, name: "Primary", primary: true, readOnly: true },
					],
				};
			});
			flush();

			// Cross-root bare image MUST NOT leak from Primary into Secondary doc (CTR-13 / ERR-06)
			const missingInSec = await resolveImageTarget("only-in-primary.png", secTarget);
			expect(missingInSec?.filePath).not.toBe(priImg);
			if (missingInSec?.filePath) {
				expect(missingInSec.filePath.startsWith(secRoot)).toBe(true);
			}
			expect((await resolveImageTarget("sec-diagram.png", secTarget))?.filePath).toBe(secImg);

			// Scoped image listing returns ONLY owning Secondary folder images
			const secImages = await listWorkspaceImages(secRoot);
			expect(secImages).toEqual([secImg]);

			// Renaming a heading in writable Secondary MUST succeed even while Primary is Read-Only,
			// rewrite sibling Secondary root-relative `/docs/guide.md#old-heading` references,
			// and broadcast closed-file `historyChanged` events (C2-MD-06)!
			const histFired: string[] = [];
			const stopHist = historyChanged.listen((p) => histFired.push(p));
			try {
				const renamePromise = renameHeadingAcrossWorkspace(secTarget, 3);
				expect((await waitForDialog())?.kind).toBe("dialog");
				finishDialogOverlayForTest({ button: "OK", value: "New Heading" });
				const confirm = await waitForDialog(250);
				if (confirm?.kind === "dialog") {
					finishDialogOverlayForTest({ button: "Rename heading", value: "" });
				}
				await renamePromise;
			} finally {
				stopHist();
			}

			expect(written.get(canonical(secTarget))).toContain("## New Heading");
			expect(written.get(canonical(secLinker))).toContain("/docs/guide.md#new-heading");
			expect(histFired).toContain(canonical(secTarget));
			expect(histFired).toContain(canonical(secLinker));
		} finally {
			mockRpc.restore();
			rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
		}
	});

	test("[C2-MD-03] [C2-MD-06] [CTR-09] [CTR-12] [ERR-11] [ERR-12] nested RO subfolders, rename-heading MenuBar RO lock, post-await workspace switch abort & closed-file historyChanged", async () => {
		expect(MUTATING_MENU_COMMANDS.has("rename-heading")).toBe(true);

		const priRoot = "/ws-nested-ro";
		const lockedSub = "/ws-nested-ro/docs/locked";
		const lockedNote = "/ws-nested-ro/docs/locked/guide.md";
		const writableNote = "/ws-nested-ro/docs/open/guide.md";
		const historyEvents: string[] = [];
		const stopHist = historyChanged.listen((p) => historyEvents.push(p));

		let slowFilesResolve: ((v: string[]) => void) | null = null;
		const mockRpc = installMockBackend({
			files: () => {
				if (slowFilesResolve) return [];
				return [lockedNote, writableNote];
			},
			sizes: () => ({}),
			create: () => ({}),
			write: () => ({}),
			writeImage: (p: string) => ({ path: p }),
		});

		try {
			await connect();
			setState((s) => {
				s.workspace = {
					root: priRoot,
					name: "Primary",
					folders: [
						{ path: priRoot, name: "Primary", primary: true, readOnly: false },
						{ path: lockedSub, name: "LockedSub", primary: false, readOnly: true },
					],
				};
				s.project = {
					configured: true,
					path: `${priRoot}/project.toml`,
					name: "Primary",
					description: "",
					docs: "docs",
					schema: "schema",
					plans: "design",
					tests: "tests",
					code: ".",
				};
			});
			flush();

			// Nested RO subfolder inside writable Primary blocks saveImageAttachment without hitting backend
			const png = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
			expect(await saveImageAttachment(png, lockedNote)).toBeNull();
			expect(mockRpc.calls.some((c) => c.method === "writeImage")).toBe(false);

			// Nested RO subfolder typed into newNoteFromTemplate prompt is blocked BEFORE fileExists/create
			const tpl = {
				id: "simple-note",
				name: "Simple Note",
				description: "Test note template",
				group: "Notes" as const,
				folder: "docs",
				source: "builtin" as const,
				content: "# <% tp.file.title %>\n",
			};
			const newNoteP = newNoteFromTemplate(tpl);
			expect((await waitForDialog())?.kind).toBe("dialog");
			finishDialogOverlayForTest({ button: "OK", value: "Nested Spec" });
			expect((await waitForDialog())?.kind).toBe("dialog");
			finishDialogOverlayForTest({ button: "OK", value: "docs/locked/nested-spec.md" });
			await newNoteP;
			expect(mockRpc.calls.some((c) => c.method === "create" || c.method === "write")).toBe(false);

			// Writable PNG attachment save emits historyChanged (C2-MD-06)
			const savedPng = await saveImageAttachment(png, writableNote);
			expect(savedPng).not.toBeNull();
			expect(historyEvents).toContain(canonical(savedPng!.path));

			// Empty/stripped SVG is rejected cleanly without creating a file (ERR-06)
			const badSvg = new File(["<script>alert(1)</script>"], "bad.svg", { type: "image/svg+xml" });
			const createBefore = mockRpc.calls.filter((c) => c.method === "create").length;
			expect(await saveImageAttachment(badSvg, writableNote)).toBeNull();
			expect(mockRpc.calls.filter((c) => c.method === "create").length).toBe(createBefore);

			// createWithText emits historyChanged on success (C2-MD-06)
			const okApi = { create: async () => {}, write: async () => ({ mtime: Date.now() }), sizes: async () => ({}), trash: async () => {} };
			await createWithText(okApi, "/ws-nested-ro/docs/open/created.md", "# Created\n");
			expect(historyEvents).toContain(canonical("/ws-nested-ro/docs/open/created.md"));

			// Post-await workspace switch during saveImageAttachment aborts cleanly before backend.writeImage
			const callsBefore = mockRpc.calls.filter((c) => c.method === "writeImage").length;
			const slowBlob = {
				name: "race.png",
				type: "image/png",
				arrayBuffer: async () => {
					// Simulate switching workspace while reading clipboard image bytes
					setState((s) => {
						s.workspace = {
							root: "/ws-other",
							name: "Other",
							folders: [{ path: "/ws-other", name: "Other", primary: true, readOnly: false }],
						};
					});
					flush();
					return new Uint8Array([137, 80, 78, 71]).buffer;
				},
			} as unknown as File;
			expect(await saveImageAttachment(slowBlob, writableNote)).toBeNull();
			expect(mockRpc.calls.filter((c) => c.method === "writeImage").length).toBe(callsBefore);
		} finally {
			stopHist();
			mockRpc.restore();
		}
	});

	test("[C2-MD-04] [STATE-07] [STATE-08] [CTR-08] onWorkspaceFullReset clears Markdown caches/bridge signals and forces fresh queries on same-Primary switch [A, B] -> [A, C]", async () => {
		const rootA = "/ws-same-pri-a";
		const rootB = "/ws-sec-b";
		const rootC = "/ws-sec-c";
		const docA = `${rootA}/docs/note.md`;
		const canonA = canonical(docA);
		let filesCallCount = 0;

		const mockRpc = installMockBackend({
			files: () => {
				filesCallCount++;
				return filesCallCount === 1 ? [docA, `${rootB}/old.png`] : [docA, `${rootC}/new.png`];
			},
			linksTo: () => [],
			namesIn: () => [],
			settings: () => ({ effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, folder: {} }),
			themes: () => [],
			list: () => [],
			project: () => null,
			docs: () => [],
			recent: () => [],
			open: () => null,
			workspaceFile: () => null,
			gitStatus: () => null,
			gitRepos: () => [],
			customizations: () => [],
			diagnostics: () => [],
			historyList: () => [],
			agentInfo: () => null,
			info: () => ({ version: "test", lsp: false, git: false, opencode: false }),
		});

		try {
			await connect();
			setState((s) => {
				s.workspace = {
					root: rootA,
					name: "A",
					folders: [
						{ path: rootA, name: "A", primary: true, readOnly: false },
						{ path: rootB, name: "B", primary: false, readOnly: false },
					],
				};
			});
			flush();

			// Seed liveBridge syncAnchor, markdownBridge transient signals, and imageResolve cache
			saveMarkdownSyncAnchor(0, canonA, { line: 12, column: 3, topLine: 8 });
			requestMarkdownInspector("links");
			setMarkdownYamlEditorOpen(true);
			setMarkdownLinksSummary({ path: canonA, backlinks: 2, outgoing: 1, unlinked: 0, broken: 0, total: 3 });
			expect(await listWorkspaceImages()).toContain(`${rootB}/old.png`);

			// Trigger same-Primary full workspace reset ([A, B] -> [A, C])
			const nextWs: Workspace = {
				root: rootA,
				name: "A",
				folders: [
					{ path: rootA, name: "A", primary: true, readOnly: false },
					{ path: rootC, name: "C", primary: false, readOnly: false },
				],
			};
			await handleRemoteWorkspaceChange(nextWs, "reset");
			flush();

			// All transient caches and bridge signals MUST be cleared
			expect(takeMarkdownSyncAnchor(0, canonA)).toBeNull();
			expect(markdownPanelTabRequest()).toBeNull();
			expect(markdownYamlEditorOpen()).toBe(false);
			expect(markdownLinksSummary()).toBeNull();

			// imageResolve cache MUST re-fetch fresh workspace files for [A, C] instead of serving stale [A, B]
			const freshImages = await listWorkspaceImages();
			expect(freshImages).toContain(`${rootC}/new.png`);
			expect(freshImages).not.toContain(`${rootB}/old.png`);
		} finally {
			mockRpc.restore();
		}
	});

	test("[C2-MD-07] [C2-MD-08] [C2-MD-09] [CTR-01] [CTR-06] [REQ-02] [REQ-07] [REQ-14] minimal-diff link fix, Source-mode #Heading wikilinks, and disambiguated heading copy-link invalidation", () => {
		// C2-MD-07: computeMinimalTextChange replaces ONLY the broken href span, never the full document
		const before = "# Title\n\nKeep line 1.\nSee [Old](missing.md) here.\nKeep line 2.\n";
		const after = "# Title\n\nKeep line 1.\nSee [Old](found.md) here.\nKeep line 2.\n";
		const diff = computeMinimalTextChange(before, after);
		expect(diff).not.toBeNull();
		expect(diff!.start).toBeGreaterThan(0);
		expect(diff!.endPrev).toBeLessThan(before.length);
		expect(before.slice(0, diff!.start) + diff!.insert + before.slice(diff!.endPrev)).toBe(after);

		// C2-MD-08: Source-mode resolveSourceWikiPlace resolves [[Doc#Heading]], [[#Heading]], and |alias
		const root = "/ws";
		const here = canonical("/ws/docs/a.md");
		const allDocs = [
			{ group: "specs", name: "a.md", path: "/ws/docs/a.md", exists: true, title: "Doc A" },
			{ group: "specs", name: "b.md", path: "/ws/docs/b.md", exists: true, title: "Doc B" },
		] as any[];
		const headingLine = (h: string) => (h.toLowerCase() === "setup" ? 14 : undefined);

		const selfLink = resolveSourceWikiPlace("#Setup", { here, primaryRoot: root, docs: allDocs, headingLine });
		expect(selfLink?.place).toEqual({ file: here, line: 14 });

		const selfAlias = resolveSourceWikiPlace("#Setup|Jump to setup", { here, primaryRoot: root, docs: allDocs, headingLine });
		expect(selfAlias?.place).toEqual({ file: here, line: 14 });

		const selfEscapedTablePipe = resolveSourceWikiPlace("#Setup\\|Jump in table", { here, primaryRoot: root, docs: allDocs, headingLine });
		expect(selfEscapedTablePipe?.place).toEqual({ file: here, line: 14 });

		const crossHeading = resolveSourceWikiPlace("b#Install|Install steps", { here, primaryRoot: root, docs: allDocs, headingLine });
		expect(crossHeading?.place).toEqual({ file: canonical("/ws/docs/b.md"), heading: "Install" });
		expect(crossHeading?.tooltip).toContain("#Install");

		expect(resolveSourceWikiPlace("#Nonexistent", { here, primaryRoot: root, docs: allDocs, headingLine })).toBeNull();

		// C2-MD-09: Duplicate filename stems disambiguate via nameFor and invalidate HeadingCopyLinkWidget.eq()
		const dupDocs = [
			{ group: "docs", name: "README.md", path: "/ws/README.md", exists: true, title: "Root Readme" },
			{ group: "tickets", name: "README.md", path: "/ws/docs/tickets/T-1/README.md", exists: true, title: "T-1 Readme" },
		] as any[];
		const linkRoot = headingWikiLinkForDoc("/ws/README.md", "Deploy", dupDocs, "/ws", canonical);
		const linkSub = headingWikiLinkForDoc("/ws/docs/tickets/T-1/README.md", "Deploy", dupDocs, "/ws", canonical);
		expect(linkRoot).not.toBe(linkSub);
		expect(linkSub).toContain("T-1/README#Deploy");

		const w1 = new HeadingCopyLinkWidget("Deploy", "/ws/docs/tickets/T-1/README.md", "[[README#Deploy]]");
		const w2 = new HeadingCopyLinkWidget("Deploy", "/ws/docs/tickets/T-1/README.md", linkSub);
		const w3 = new HeadingCopyLinkWidget("Deploy", "/ws/docs/tickets/T-1/README.md", linkSub);
		expect(w1.eq(w2)).toBe(false);
		expect(w2.eq(w3)).toBe(true);
	});

	test("[C2-MD-10] [CTR-04] [KNOB-05] [REQ-08] [REQ-15] YAML Ctrl+Z draft guard, Read-mode picker cancel preservation, completer clamping & dynamic markdownKeysLabel", async () => {
		// 1. YAML textarea Ctrl+Z MUST NOT undo Monaco model while holding a refused or uncommitted draft
		expect(shouldYamlBoxUndoModel({ yamlRefusal: "Cannot write --- inside front matter", value: "title: A\n---", written: "title: A" })).toBe(false);
		expect(shouldYamlBoxUndoModel({ yamlRefusal: null, value: "title: A\ndraft", written: "title: A" })).toBe(false);
		expect(shouldYamlBoxUndoModel({ yamlRefusal: null, value: "title: A", written: "title: A" })).toBe(true);

		// 2. placeCompleterPopup flips upward when measured popup height overflows bottom edge and clamps X
		const flipped = placeCompleterPopup(
			{ left: 1120, top: 700, bottom: 724, width: 220 },
			{ width: 260, height: 190 },
			{ width: 1200, height: 800 },
		);
		expect(flipped.left + 260).toBeLessThanOrEqual(1200 - 8);
		expect(flipped.top).toBe(700 - 190 - 4);
		expect(flipped.top).toBeGreaterThanOrEqual(8);

		// 3. markdownKeysLabel tracks settings.markdownKeys overrides dynamically and macOS platform
		setState((s) => {
			s.settings.markdownKeys = { "ctrl+b": "", "alt+b": "md-bold" };
		});
		flush();
		expect(markdownKeysLabel("md-bold")).toBe("Alt+B");

		// 4. Cancelling insertCalloutInteractive / insertImageInteractive from Read mode leaves Read mode untouched
		const root = "/ws-read-cancel";
		const mdPath = `${root}/docs/read.md`;
		const canonMd = canonical(mdPath);
		const model = makeMockModel("# Read Only View\n\nProse.\n");
		const mockRpc = installMockBackend({
			files: () => [mdPath, `${root}/docs/pic.png`],
		});
		try {
			await connect();
			documents.set(canonMd, { path: mdPath, model: model as any, saved: model.getValue(), binary: false } as any);
			setState((s) => {
				s.workspace = { root, name: "ReadCancel", folders: [{ path: root, name: "ReadCancel", primary: true, readOnly: false }] };
				s.activeGroup = 0;
				s.groups = [{ tabs: [canonMd], active: canonMd, pinned: [], mdMode: "read" }];
			});
			flush();

			expect(markdownMode(canonMd, 0)).toBe("read");
			const calloutP = insertCalloutInteractive();
			expect((await waitForDialog())?.kind).toBe("pick");
			finishDialogOverlayForTest(null);
			await calloutP;
			expect(markdownMode(canonMd, 0)).toBe("read");

			const imgP = insertImageInteractive();
			expect((await waitForDialog())?.kind).toBe("pick");
			finishDialogOverlayForTest(null);
			await imgP;
			expect(markdownMode(canonMd, 0)).toBe("read");
		} finally {
			mockRpc.restore();
		}
	});

	test("[C2-MD-12] [C2-MD-15] [C2-MD-16] [C2-MD-17] [CTR-08] [CTR-13] [KNOB-05] [REQ-08] [REQ-10] [REQ-13] Secondary unlinked-mentions isolation & live backlink summary, dynamic selection-bubble tooltips & Read-mode context-menu guards", async () => {
		// 1. C2-MD-12 pure scope matrix: unlinked mentions only apply to Primary docs scanning Primary files
		expect(isUnlinkedMentionInOwnerScope("/ws-pri/docs/Guide.md", "/ws-pri/docs/Notes.md", "/ws-pri", "/ws-pri")).toBe(true);
		expect(isUnlinkedMentionInOwnerScope("/ws-pri/docs/Guide.md", null, "/ws-pri", "/ws-pri")).toBe(true);
		expect(isUnlinkedMentionInOwnerScope("/ws-sec/docs/Guide.md", "/ws-pri/docs/Notes.md", "/ws-sec", "/ws-pri")).toBe(false);
		expect(isUnlinkedMentionInOwnerScope("/ws-sec/docs/Guide.md", null, "/ws-sec", "/ws-pri")).toBe(false);
		expect(isUnlinkedMentionInOwnerScope("/ws-sec/docs/Guide.md", "/ws-sec/docs/Notes.md", "/ws-sec", "/ws-pri")).toBe(false);
		expect(isUnlinkedMentionInOwnerScope("/ws-pri/docs/Guide.md", "/ws-sec/docs/Notes.md", "/ws-pri", "/ws-pri")).toBe(false);
		expect(isUnlinkedMentionInOwnerScope("/ws-pri/docs/Guide.md", "/ws-pri/docs/Notes.md", undefined, "/ws-pri")).toBe(false);

		// 2. C2-MD-12 & C2-MD-17 live mounted MarkdownInspector behavior:
		// Opening a Secondary doc MUST NOT scan Primary docs() for unlinked mentions,
		// AND MUST still publish live markdownLinksSummary() backlink counts (never stranded at null) with zero Solid diagnostics!
		const priRoot = "/ws-c2-12-pri";
		const secRoot = "/ws-c2-12-sec";
		const priNotes = `${priRoot}/docs/Notes.md`;
		const secGuide = `${secRoot}/Guide.md`;
		const secLinker = `${secRoot}/Index.md`;
		const canonSec = canonical(secGuide);
		const model = makeMockModel("# Secondary Guide\n\nLives in Secondary folder.\n");
		const scanCalls: string[] = [];
		const mockRpc = installMockBackend({
			files: () => [priNotes, secGuide, secLinker],
			linksTo: () => [{ path: secLinker, line: 3, text: "See [Guide](./Guide.md)" }],
			namesIn: () => [],
			searchScan: (q: string) => {
				scanCalls.push(q);
				return { hits: [{ path: priNotes, line: 1, column: 1, text: "Mentions Guide here" }], timedOut: false };
			},
			read: (p: string) => ({ text: p === priNotes ? "Mentions Guide here." : model.getValue(), binary: false }),
		});
		let dispose: (() => void) | undefined;
		try {
			await connect();
			documents.set(canonSec, { path: secGuide, model: model as any, saved: model.getValue(), binary: false } as any);
			setState((s) => {
				s.workspace = {
					root: priRoot,
					name: "MultiRoot",
					folders: [
						{ path: secRoot, name: "Secondary", primary: false, readOnly: false },
						{ path: priRoot, name: "Primary", primary: true, readOnly: false },
					],
				};
				s.activeGroup = 0;
				s.groups = [{ tabs: [canonSec], active: canonSec, pinned: [], mdMode: "live" }];
			});
			flush();

			const diags = await captureSolidDiagnostics(async () => {
				createRoot((d) => {
					dispose = d;
					MarkdownInspector();
				});
				flush();
				await new Promise((r) => setTimeout(r, 40));
				flush();
			});
			expect(diags).toEqual([]);
			// Secondary doc MUST trigger zero unlinked-mention searchScans against Primary docs
			expect(scanCalls).toEqual([]);
			// C2-MD-17: markdownLinksSummary MUST publish live Secondary backlinks (not remain stranded at null!)
			expect(markdownLinksSummary()).toEqual({
				path: canonSec,
				backlinks: 1,
				outgoing: 0,
				unlinked: 0,
				broken: 0,
				total: 1,
			});
		} finally {
			dispose?.();
			mockRpc.restore();
		}

		// 3. C2-MD-15: selection bubble tooltips follow live settings.markdownKeys dynamically (never hardcoded Ctrl+B/I/K)
		setState((s) => {
			s.settings.markdownKeys = { "ctrl+b": "", "alt+b": "md-bold", "ctrl+k": "" };
		});
		flush();
		expect(selShortcutTitle("Bold", "md-bold")).toBe("Bold (Alt+B)");
		expect(selShortcutTitle("Insert Markdown link", "md-link")).toBe("Insert Markdown link");
		const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		expect(liveSrc).toContain('title={selShortcutTitle("Bold", "md-bold")}');
		expect(liveSrc).toContain('title={selShortcutTitle("Italic", "md-italic")}');
		expect(liveSrc).toContain('title={selShortcutTitle("Inline code", "md-code")}');
		expect(liveSrc).toContain('title={selShortcutTitle("Highlight ==text==", "md-highlight")}');
		expect(liveSrc).toContain('title={selShortcutTitle("Insert Markdown link", "md-link")}');
		expect(liveSrc).not.toContain('title="Bold (Ctrl+B)"');
		expect(liveSrc).not.toContain('title="Italic (Ctrl+I)"');
		expect(liveSrc).not.toContain('title="Inline code (Ctrl+`)"');
		expect(liveSrc).not.toContain('title="Highlight ==text== (Ctrl+Alt+H)"');
		expect(liveSrc).not.toContain('title="Insert Markdown link (Ctrl+K)"');

		// 4. C2-MD-16: Read-mode context menu checks workspaceKey() after await and re-checks isReadOnlyFile() before switching to Live mode
		const readMenuStart = liveSrc.indexOf('const EDIT = "Edit in Live view";');
		expect(readMenuStart).toBeGreaterThan(-1);
		const readMenuEnd = liveSrc.indexOf("const main = cmView.state.selection.main;", readMenuStart);
		const readMenuBlock = liveSrc.slice(readMenuStart, readMenuEnd);
		expect(readMenuBlock).toContain("const startWs = workspaceKey();");
		expect(readMenuBlock).toContain("if (!picked || workspaceKey() !== startWs) return;");
		expect(readMenuBlock).toMatch(/else if \(picked === EDIT\) \{\s*if \(isReadOnlyFile\(\)\) return;/);
		expect(readMenuBlock).toContain("headingWikiLinkForDoc(");
	});
});
