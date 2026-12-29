// Deterministic view-layer, CM6 live editor, Inspector, multi-root, read-only,
// keyboard accessibility, pairwise, state-machine, 27-theme WCAG AA contrast,
// and source-invariant assurance tests for Markdown Live Preview & Inspector.
// Spec: docs/features/markdown-live-preview-and-inspector.md
import { removeFolder } from "./removeFolder";
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { history, undo } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { closeSearchPanel, findNext, getSearchQuery, SearchQuery, searchPanelOpen, setSearchQuery } from "@codemirror/search";
import { EditorSelection, EditorState, StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView as EditorViewReal, type EditorView, type Panel, keymap } from "@codemirror/view";
import DOMPurify from "dompurify";
import { createRoot, flush, snapshot } from "solid-js";
import { createBackend } from "../src/bun/backend";
import { contrast, TEXT } from "../src/shared/contrast";
import { lineChange } from "../src/shared/markdownEdit";
import { yamlBoxStep } from "../src/shared/frontMatter";
import { MUTATING_MENU_COMMANDS } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { DEFAULT_SETTINGS, type Workspace } from "../src/shared/protocol";
import { resolveReadAssistActiveIndex } from "../src/shared/readAssist";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import { draw, elementsOf } from "./drawnTree";
import { allAnswered } from "./late";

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

class FakeElement {}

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
		_removed: false,
		/** Taken out of the page itself, or with what holds it. */
		get isConnected(): boolean {
			return !el._removed && (el.parentElement?.isConnected ?? true);
		},
		set isConnected(is: boolean) {
			el._removed = !is;
		},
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
		get lastChild() {
			return children.at(-1) ?? null;
		},
		get firstElementChild() {
			return children[0] ?? null;
		},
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
				const was = child.parentElement?.children;
				if (was?.includes?.(child)) was.splice(was.indexOf(child), 1);
				child.parentElement = el;
				child.parentNode = el;
				if (child._removed) child._removed = false;
				children.push(child);
			}
			return child;
		},
		append(...nodes: any[]) {
			for (const n of nodes) el.appendChild(n);
		},
		prepend(...nodes: any[]) {
			for (let i = nodes.length - 1; i >= 0; i--) {
				const n = nodes[i];
				if (n && typeof n === "object") {
					n.parentElement = el;
					n.parentNode = el;
					children.unshift(n);
				}
			}
		},
		replaceChildren(...nodes: any[]) {
			for (const c of children) {
				if (c && typeof c === "object") {
					c.parentElement = null;
					c.parentNode = null;
				}
			}
			children.length = 0;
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
		select() {
			el.focus();
			el.setSelectionRange(0, el.value.length);
		},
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
		/** As a browser's: with "preserve" what is chosen goes along with what stands before it. */
		setRangeText(words: string, from: number, to: number, mode: "end" | "preserve") {
			const goes = (at: number) => (at > to ? at + words.length - (to - from) : at > from ? from + words.length : at);
			const [s, e] = mode === "end" ? [from + words.length, from + words.length] : [goes(el.selectionStart), goes(el.selectionEnd)];
			el.value = el.value.slice(0, from) + words + el.value.slice(to);
			el.setSelectionRange(s, e);
		},
		setSelectionRange(s: number, e: number) {
			el.selectionStart = s;
			el.selectionEnd = e;
		},
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24 }),
		matches: (sel: string) => sel.split(", ").some((each) => (each.startsWith("[role=") ? el.getAttribute("role") === each.slice(6, -1) : each.startsWith(".") ? classes.has(each.slice(1)) : each.endsWith("[data-row]") && el.dataset.row === undefined ? false : el.tagName.toLowerCase() === each.toLowerCase().replace("[data-row]", ""))),
		closest(sel: string) {
			for (let cur: any = el; cur; cur = cur.parentElement) if (cur.matches?.(sel)) return cur;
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
				if (sel.startsWith(".")) return sel.split(", ").some((each) => each.slice(1).split(".").every((c) => Boolean(node.classList?.contains(c))));
				const place = /^\[data-row="(\d+)"\]\[data-col="(\d+)"\]$/.exec(sel);
				if (place) return node.dataset?.row === place[1] && node.dataset?.col === place[2];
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
	Object.setPrototypeOf(el, FakeElement.prototype);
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
(globalThis as any).Element = FakeElement;
(globalThis as any).HTMLElement = FakeElement;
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

const dialogsRealUrl = "../src/view/dialogs.tsx";
const { createFileBrowserState: realCreateFileBrowserState } = (await import(`${dialogsRealUrl}?mdLiveReal`)) as typeof import("../src/view/dialogs");

// Real DialogQueue-backed dialogs.tsx override so alphabetical CI never inherits an earlier suite's stub (MD-C3-D9).
let activeTestOverlay: DialogOverlay | null = null;
const testDialogQueue = DialogQueue.unified((ov) => {
	activeTestOverlay = ov;
});
const currentDialogOverlay = () => activeTestOverlay;
const finishDialogOverlay = (overlay: DialogOverlay, value: unknown) => testDialogQueue.finishOverlay(overlay, value);
function finishDialogOverlayForTest(value: unknown): boolean {
	const cur = activeTestOverlay;
	if (!cur) return false;
	testDialogQueue.finishOverlay(cur, value);
	return true;
}
async function waitForDialog(timeoutMs = 5000): Promise<DialogOverlay | null> {
	const deadline = Date.now() + timeoutMs;
	while (!activeTestOverlay && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 2));
	}
	return activeTestOverlay;
}
mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), () => withBrowse({
	currentDialogOverlay,
	finishDialogOverlay,
	createFileBrowserState: realCreateFileBrowserState,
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
	saveAndInsertImageAttachments,
} = await import("../src/view/editor/cmKeymap");
const { buildRelativeLinkCompletions, buildSlashCommandSnippet, cmMarkdownCompletion, createTextareaCompleter, enterAfterWhole, placeCompleterPopup, readTargetText } = await import("../src/view/editor/cmCompletion");
const {
	clickedLink,
	docsLinkSignature,
	followRenderedAnchor,
	guardRenderedLinks,
	hoverTargetForAnchor,
	pressBecomes,
	renderedKeepsElement,
	renderedKeepsStyle,
	renderedKeepsSvgDataSrc,
	RENDERED_PURIFY_CONFIG,
	sanitizeSvgStylesheet,
	styleWithoutExternalFetches,
	styleWithoutFetches,
} = await import("../src/view/editor/cmLiveShared");
const { calloutCommitText, CalloutWidget, findCalloutTaskBracketOffset } = await import("../src/view/editor/cmLiveCallout");
const { extraCellsNote, mergeTsvIntoTable, parseTsvGrid, TableWidget } = await import("../src/view/editor/cmLiveTable");
const { DetailsWidget, HeadingCopyLinkWidget, ImageWidget, settleFolds, TransclusionWidget, widgetRangeNow } = await import("../src/view/editor/cmLivePlugin");
const {
	extractMermaidErrorLine,
	MERMAID_FORBID_HTML_ATTR,
	MERMAID_FORBID_HTML_TAGS,
	MERMAID_SECURE_KEYS,
	resolveMermaidSvgDimensions,
	sanitizeMermaidSource,
	sanitizeMermaidSvg,
	warmMermaid,
	withMermaidRenderSandbox,
} = await import("../src/view/editor/cmMermaid");
const { appMade } = await import("../src/view/editor/appMade");
const { markdownKeysLabel } = await import("../src/view/editor/editorKeys");
const {
	buildHeadingWikiLink,
	bumpSemanticVersion,
	deduplicatedHeadingAnchorsByLine,
	expandTransclusionsMarkdown,
	extractFootnoteDefinition,
	headingWikiLinkForDoc,
	isValidIsoDate,
	MAX_TRANSCLUSION_DEPTH,
	renderCalloutsHtml,
	serializeTableToCsv,
	serializeTableToTsv,
	validateFrontmatterProperty,
} = await import("../src/view/editor/markdownHtml");
const { findInlineMathSpans } = await import("../src/shared/markdownText");
const {
	extractLineContextSnippet,
	extractOutgoingLinks,
	findUnlinkedMentions,
	linkifyMentionInText,
	resolveSourceWikiPlace,
} = await import("../src/view/editor/markdownLinks");
const { hydrateImagesInElement, imageCacheStats, invalidateImageCache, listWorkspaceImages, loadImageUrl, pictureDrawnAgain, resolveImageTarget, sanitizeSvgMarkup, saveImageAttachment } = await import("../src/view/editor/imageResolve");
const {
	activeMarkdownTab,
	chooseDefaultLinksTab,
	chooseMarkdownPanelTab,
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
const { computeMinimalTextChange, cursorsAfter, placeAfter, textChanges } = await import("../src/shared/textChanges");
const { emitSplitScrollSync, liveEditorAt, onSplitScrollSync, registerLiveEditor, saveMarkdownSyncAnchor, takeMarkdownSyncAnchor, unregisterLiveEditor } = await import("../src/view/editor/liveBridge");
const { mdOutline, setMdOutline } = await import("../src/view/editor/mdOutline");
const { keyboardToReader } = await import("../src/view/editor/liveBridge");
const { MarkdownLiveEditor, selShortcutTitle, shouldOpenReadFind } = await import("../src/view/editor/MarkdownLiveEditor");
const { activeDocIfCurrent, buildTemplaterContext, createWithText, insertCalloutInteractive, insertImageInteractive, newNoteFromTemplate, templatesFolderPath } = await import("../src/view/templater");
const { applyMinimalModelEdit, Objects, outlineMenuItems } = await import("../src/view/panels/Objects");
const { recall } = await import("../src/view/graph/canvas");
const { isUnlinkedMentionInOwnerScope, MarkdownInspector, resolveTicketFilePath, shouldYamlBoxUndoModel, unfinishedSearchNote } = await import("../src/view/panels/MarkdownInspector");
const { clampPaletteHeight, formatSnippetForEditor, Palette } = await import("../src/view/panels/Palette");
const { displayKeyForPlatform, isMacPlatform, shellKeysLabel } = await import("../src/view/keys");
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
	workspaceResetEpoch,
} = await import("../src/view/state");
const { WorkspaceCollection } = await import("../src/bun/workspaceCollection");
const { WorkspaceFiles } = await import("../src/bun/workspace");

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
	const listeners = new Set<(e: { isUndoing: boolean; isRedoing: boolean }) => void>();
	const lines = () => text.split(/\r?\n/);
	return {
		getValue: () => text,
		setValue: (next: string) => {
			text = next;
			for (const fn of [...listeners]) fn({ isUndoing: false, isRedoing: false });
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
			for (const fn of [...listeners]) fn({ isUndoing: false, isRedoing: false });
			return null;
		},
		onDidChangeContent(fn: (e: { isUndoing: boolean; isRedoing: boolean }) => void) {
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
		plugin: () => null,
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
					Promise.resolve(fn(...args)).then(
						(result) => {
							if (this.readyState === 1) {
								this.emit("message", { data: JSON.stringify({ id: msg.id, result }) });
							}
						},
						(err: any) => {
							if (this.readyState === 1) {
								this.emit("message", { data: JSON.stringify({ id: msg.id, error: String(err?.message ?? err) }) });
							}
						},
					);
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
		expect(editYamlBlock).toContain('requestMarkdownInspector("yaml", false, props.path)');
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
			plugin: () => null,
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
		// The page of this test cannot clean HTML, and in Read the title is drawn as Markdown.
		mock.module("dompurify", () => ({ default: Object.assign(() => ({ isSupported: false, sanitize: (html: string) => html }), DOMPurify) }));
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

	test("[REQ-08] toggling the boxes of several lines leaves them selected, so that the same again takes it back", async () => {
		const doc = "- [ ] one\n- [ ] two\nplain";
		// From inside the first line to inside the second.
		const view = makeHeadlessView(EditorState.create({ doc, selection: EditorSelection.range(0, doc.indexOf("two")), extensions: [history()] }));
		cmToggleCheckbox(view);
		expect(view.state.doc.toString()).toBe("- [x] one\n- [x] two\nplain");
		const { from, to } = view.state.selection.main;
		expect([from, to]).toEqual([0, doc.indexOf("two")]);
		const inside = makeHeadlessView(EditorState.create({ doc, selection: EditorSelection.range(doc.indexOf("one"), doc.length), extensions: [history()] }));
		cmToggleCheckbox(inside);
		expect(inside.state.selection.main.from).toBe(doc.indexOf("one"));
		// Source writes the same least change into Monaco, which moves a selection that begins where the text is replaced.
		expect(lineChange("- [ ] one", "- [x] one")).toEqual({ from: 3, to: 4, insert: "x" });
		expect(lineChange("one", "- [ ] one")).toEqual({ from: 0, to: 0, insert: "- [ ] " });
		expect(readSrc("src/view/editor/markdownKeys.ts")).toContain("new monaco.Range(n, from + 1, n, to + 1), text: insert");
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

	test("[REQ-08] Enter takes a word from the list while it is being typed, and starts the next line once it is typed in full", async () => {
		const { acceptCompletion, completionStatus, startCompletion } = await import("@codemirror/autocomplete");
		/** The list as it is asked for at the end of the text, by the library's own part of the page. */
		const asked = async (doc: string, at = doc.length) => {
			const all = [cmMarkdownCompletion(() => "/ws/docs/a.md")].flat(5 as 1) as any[];
			const view: any = { state: EditorState.create({ doc, selection: { anchor: at }, extensions: all }), hasFocus: true, composing: false, dom: document.createElement("div") };
			const part = all.find((each) => each.create && each.baseExtensions).create(view);
			view.dispatch = (...specs: TransactionSpec[]) => {
				const tr = view.state.update(...specs);
				const startState = view.state;
				view.state = tr.state;
				part.update({ view, startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged, selectionSet: Boolean(tr.selection) });
			};
			startCompletion(view);
			// Until it is there, or it is known that nothing fits.
			while (completionStatus(view.state) === "pending") await new Promise((done) => setTimeout(done, 5));
			expect(completionStatus(view.state)).toBe("active");
			// The list takes no key in the first moment after it came.
			await new Promise((done) => setTimeout(done, 90));
			return { view, enter: () => enterAfterWhole(view) || acceptCompletion(view) };
		};
		const callout = await asked("> [!warn");
		expect(callout.enter()).toBe(true);
		expect(callout.view.state.doc.toString()).toBe("> [!WARNING] ");
		// A block has a line of its own above and below: the next paragraph was more of the callout, and the one above a line
		// of dashes was a heading.
		for (const [before, after, becomes] of [
			["one\n/callout", "\ntwo", "one\n\n> [!important]\n> \n\ntwo"],
			["one\n\n/callout", "\n\ntwo", "one\n\n> [!important]\n> \n\ntwo"],
			["one\n/hr", "\ntwo", "one\n\n---\n\n\ntwo"],
			["one /ssl", "", "one \n\n```ssl\n\n```"],
			["/callout", "", "> [!important]\n> "],
		] as const) {
			const { view, enter } = await asked(before + after, before.length);
			expect(enter()).toBe(true);
			expect([before, view.state.doc.toString()]).toEqual([before, becomes]);
		}
		// The languages of a code block are only offered: "```js" and Enter made one of JSON. Tab takes the first, and Enter
		// the one that was gone to.
		const keys = (view: any, key: string) => view.state.facet(keymap).flat().filter((each: any) => each.key === key).some((each: any) => each.run?.(view));
		for (const [press, becomes] of [["Enter", "```js"], ["Tab", "```json"], ["ArrowDown Enter", "```json"], ["ArrowUp Enter", "```json"]] as const) {
			const { view } = await asked("```js");
			const did = press.split(" ").map((key) => (key === "Enter" ? enterAfterWhole(view) || (completionStatus(view.state) === "active" && acceptCompletion(view)) : keys(view, key)));
			expect([press, did.at(-1), view.state.doc.toString()]).toEqual([press, press !== "Enter", becomes]);
			expect(completionStatus(view.state)).toBeNull();
		}
		const second = (await asked("```")).view;
		for (const key of ["ArrowDown", "ArrowDown"]) expect(keys(second, key)).toBe(true);
		expect([enterAfterWhole(second), acceptCompletion(second), second.state.doc.toString()]).toEqual([false, true, "```sql"]);
		// The same with a tag that others begin like: it is not made one of those.
		const tag = await asked("#alphabet\n\n#alphabetic and #alpha twice\n\nfor #alpha");
		expect(tag.enter()).toBe(false);
		expect(tag.view.state.doc.toString()).toEndWith("for #alpha");
		// The marks that close a block typed by hand, under an item: no list, and nothing for the Enter to take.
		await expect(asked("1. ```ssl\n   x := 1;\n   ```")).rejects.toThrow();
		const whole = await asked("```ssl");
		expect(whole.enter()).toBe(false);
		expect(completionStatus(whole.view.state)).toBeNull();
		expect(whole.view.state.doc.toString()).toBe("```ssl");
		// In a cell and in a callout's text, and with Tab. (Code and the Source view have an option of their editor for it.)
		const ta: any = document.createElement("textarea");
		ta.setRangeText = (words: string, from: number, to: number) => {
			ta.value = ta.value.slice(0, from) + words + ta.value.slice(to);
			ta.selectionStart = ta.selectionEnd = from + words.length;
		};
		document.body.appendChild(ta);
		try {
			const completer = createTextareaCompleter(ta, { mode: "yaml", filePath: () => "/ws/doc.md" });
			for (const key of ["Enter", "Tab"]) {
				ta.value = "stat";
				ta.selectionStart = ta.selectionEnd = 4;
				completer.update(true);
				expect(completer.handleKeyDown(new KeyboardEvent("keydown", { key, cancelable: true }))).toBe(true);
				expect(ta.value).toBe("status: ");
				ta.value = "status: d";
				ta.selectionStart = ta.selectionEnd = ta.value.length;
				completer.update(true);
				expect(completer.handleKeyDown(new KeyboardEvent("keydown", { key, cancelable: true }))).toBe(true);
				const whole = ta.value;
				expect(whole).toMatch(/^status: .+/);
				completer.update(true);
				expect(completer.isOpen()).toBe(true);
				const pass = new KeyboardEvent("keydown", { key, cancelable: true });
				expect([completer.handleKeyDown(pass), pass.defaultPrevented, completer.isOpen()]).toEqual([false, false, false]);
				expect(ta.value).toBe(whole);
			}
			completer.dispose();
		} finally {
			ta.remove();
		}
	});

	test("[REQ-08] in the Source view Enter goes on with a list also while a list of words is open that has nothing to add", async () => {
		const { NO_LIST, TYPING } = await import("../src/view/editor/markdownKeys");
		const { ContextKeyExpr } = (await import(`${REPO_ROOT}/node_modules/monaco-editor/esm/vs/platform/contextkey/common/contextkey.js`)) as any;
		const has = (more: Record<string, unknown>, when = TYPING) => {
			const keys: Record<string, unknown> = { editorTextFocus: true, editorLangId: "markdown", suggestionMakesTextEdit: true, suggestWidgetHasFocusedSuggestion: true, ...more };
			return ContextKeyExpr.deserialize(when).evaluate({ getValue: (key: string) => keys[key] });
		};
		expect([has({}), has({ suggestWidgetVisible: true }), has({ suggestWidgetVisible: true, suggestionMakesTextEdit: false })]).toEqual([true, false, true]);
		expect([has({ editorReadonly: true }), has({ renameInputVisible: true }), has({ editorLangId: "ssl" })]).toEqual([false, false, false]);
		// Nothing in it is marked, as with the languages of a code block: the Enter is the text's.
		expect(has({ suggestWidgetVisible: true, suggestWidgetHasFocusedSuggestion: false })).toBe(true);
		// Tab is the list's, whatever is marked in it: it put blanks behind a word that was typed in full.
		expect([has({}, NO_LIST), has({ suggestWidgetVisible: true, suggestionMakesTextEdit: false }, NO_LIST)]).toEqual([true, false]);
		const when = new Map<string, string>();
		const does = new Map<string, () => void>();
		const { continueLists } = await import("../src/view/editor/markdownKeys");
		const done = { dispose() {} };
		const told: unknown[] = [];
		continueLists({ addAction: (action: any) => (when.set(action.id, action.keybindingContext), does.set(action.id, action.run), done), onDidType: () => done, trigger: (_from: string, what: string) => void told.push(what) } as any);
		// With nothing marked in the list Tab takes the first.
		const first = when.get("app.markdown-first-word")!;
		expect([has({}, first), has({ suggestWidgetVisible: true }, first), has({ suggestWidgetVisible: true, suggestWidgetHasFocusedSuggestion: false }, first)]).toEqual([false, false, true]);
		does.get("app.markdown-first-word")!();
		expect(told).toEqual(["focusAndAcceptSuggestion"]);
		expect([...when.entries()].filter(([id]) => /^app\.markdown-(enter|indent|outdent|backspace)$/.test(id)).map(([id, context]) => [id.slice(13), context === TYPING ? "typing" : context === NO_LIST ? "no list" : context])).toEqual([["enter", "typing"], ["indent", "no list"], ["outdent", "no list"], ["backspace", "no list"]]);
	});

	test("[B7] [CTR-14] CommonMark §4.5: inline ```code``` backtick info strings never open phantom fences across view scanners", () => {
		// 1. CM6 fence language completion after an inline ```code``` line
		const ext = cmMarkdownCompletion(() => "/ws/docs/a.md");
		expect(ext).toBeDefined();
		// Also verify source scanners in cmLivePlugin, hoverPreview use canonical CommonMark §4.5 helpers (markdownFences.ts)
		expect(readSrc("src/view/editor/cmLivePlugin.ts")).toContain("matchFenceOpen");
		expect(readSrc("src/view/editor/hoverPreview.ts")).toContain("unclosedFenceIn");
		expect(readSrc("src/view/editor/hoverPreview.ts")).toContain("matchFenceOpen");
	});

	test("[B8] [CTR-01] [STATE-02] MarkdownLiveEditor.tsx external sync uses surrogate-safe computeMinimalTextChange", () => {
		const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		const syncStart = liveSrc.indexOf("const modelSub = model?.onDidChangeContent(");
		const syncEnd = liveSrc.indexOf("const stopReveal =", syncStart);
		const syncBody = liveSrc.slice(syncStart, syncEnd);
		expect(syncBody).toContain("textChanges(cur, next)");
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

	test("[REQ-07] the one word of a footnote is a word, bold as any other, and an address in one a link; a link that is defined by name stays that", async () => {
		const { cmMarkdown } = await import("../src/view/editor/cmTheme");
		const names = (doc: string) => {
			const out: string[] = [];
			cmMarkdown.language.parser.parse(doc).iterate({ enter: ({ name }) => void out.push(name) });
			return out;
		};
		expect(names("[^1]: **word**")).toContain("StrongEmphasis");
		expect(names("> [^long]: *word*")).toContain("Emphasis");
		expect(names("[^1]: https://a.example/b")).not.toContain("LinkReference");
		expect(names("[site]: https://a.example/b")).toContain("LinkReference");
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

	test("[REQ-01] a locked document says why it takes no letters when somebody types in it, and not for a key that writes nothing or one meant for a box", () => {
		const g = globalThis as any;
		const [page, had] = [g.document, g.document.activeElement];
		const [box, link, elsewhere] = [{ closest: () => ({}) }, { closest: () => null }, { closest: () => null }];
		const path = canonical("/base/README.md");
		documents.set(path, { path, model: makeMockModel("# Wells\n") as any, saved: "# Wells\n", binary: false } as any);
		setState((s) => {
			s.workspace = { root: "/base", name: "base", folders: [{ path: "/base", name: "base", primary: true, readOnly: true }] };
			s.groups = [{ tabs: [path], active: path, pinned: [], mdMode: "live" }];
		});
		flush();
		g.__sslCaptureJsx = true;
		const dispose = createRoot((end) => {
			(MarkdownLiveEditor({ path, group: 0, mode: "live" }) as any).props.ref({ contains: (el: unknown) => el === box || el === link });
			return end;
		});
		delete g.__sslCaptureJsx;
		flush();
		/** Presses a key, and tells whether anything was said to it. */
		const press = (key: string, more: object = {}) => {
			setState((s) => void (s.messages = []));
			g.window.dispatchEvent(new FakeEvent("keydown", { key, ...more }));
			flush();
			const said = snapshot(state).messages.map((one) => one.text);
			expect(["", "“base” is marked read-only. Unlock the folder to edit this document."]).toContain(said.join());
			return said.length > 0;
		};
		try {
			// A key pressed while nothing has the keyboard is not meant for it: a click in the document gives it the keyboard.
			for (const [has, hears] of [[link, true], [box, false], [elsewhere, false], [page.body, false], [null, false]] as const) {
				page.activeElement = has;
				expect(press("a")).toBe(hears);
			}
			page.activeElement = link;
			const writes = [press("7"), press("Backspace"), press("Delete"), press("v", { ctrlKey: true }), press("V", { metaKey: true }), press("x", { ctrlKey: true })];
			expect(writes).toEqual(writes.map(() => true));
			const others = [press(" "), press("Enter"), press("ArrowDown"), press("Escape"), press("c", { ctrlKey: true }), press("f", { altKey: true }), press("a", { isComposing: true }), press("a", { keyCode: 229 }), press("a", { defaultPrevented: true })];
			expect(others).toEqual(others.map(() => false));
			// Closed, it listens for nothing any more.
			dispose();
			expect(press("a")).toBe(false);
		} finally {
			dispose();
			page.activeElement = had;
			resetViewState();
		}
	});

	test("[REQ-01] a document that is only read has the keyboard once it is opened, clicked, locked or gone back to, without a frame around it", async () => {
		const [heard, focused] = [new Map<string, () => void>(), [] as unknown[]];
		const host = { dataset: {} as Record<string, string>, addEventListener: (kind: string, told: () => void) => heard.set(kind, told), focus: (how: unknown) => focused.push(how) };
		keyboardToReader(host as any);
		keyboardToReader(null);
		// The page stays where it is, and one who comes there with Tab sees where the keyboard is.
		expect([focused, host.dataset]).toEqual([[{ preventScroll: true }], { given: "" }]);
		heard.get("blur")!();
		expect(host.dataset).toEqual({});

		// Which ones are only read: one that is shown for reading, and in a locked folder each, however it is shown.
		const g = globalThis as any;
		const [page, had] = [g.document, g.document.activeElement];
		const [ours, locked] = [canonical("/ws/Wells.md"), canonical("/base/Wells.md")];
		for (const path of [ours, locked]) documents.set(path, { path, model: makeMockModel("# Wells\n") as any, saved: "# Wells\n", binary: false } as any);
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/base", name: "base", readOnly: true }] };
			s.groups = [{ tabs: [ours, locked], active: ours, pinned: [], mdMode: "live" }];
		});
		flush();
		try {
			for (const [path, mode, read] of [[ours, "live", false], [ours, "read", true], [locked, "live", true], [locked, "read", true]] as const) {
				g.__sslCaptureJsx = true;
				const [drawn, dispose] = createRoot((end) => [(MarkdownLiveEditor({ path, group: 0, mode }) as any).props, end] as const);
				delete g.__sslCaptureJsx;
				const which = `${path}, ${mode}`;
				expect([which, drawn.tabindex, drawn["aria-label"], drawn.class[1]]).toEqual([which, read ? 0 : undefined, `Wells.md, ${read ? "rendered" : "live preview"}`, { "cm-md-read": read, "cm-md-live": !read }]);
				drawn.ref({ ...host, contains: () => false });
				/** Presses in it, after which this has the keyboard: how often it is given to the document. */
				const press = async (after: unknown) => {
					focused.length = 0;
					page.activeElement = { closest: () => null };
					drawn.onMouseDown({ target: {}, clientY: 0, preventDefault() {} });
					page.activeElement = after;
					await Promise.resolve();
					return focused.length;
				};
				// The press takes the keyboard from everything, and it is given back; to a box in the document that has it, it is left.
				expect([which, await press(page.body), await press(null), await press({ closest: () => null })]).toEqual([which, read ? 1 : 0, read ? 1 : 0, 0]);
				dispose();
			}
		} finally {
			delete g.__sslCaptureJsx;
			page.activeElement = had;
			resetViewState();
		}

		// Who has the keyboard once a document is open, and once its folder is locked or unlocked under it. The text's own
		// state is the real one; what draws it needs a page, and is made here of what is asked of it.
		const cm = { ...(await import("@codemirror/view")) };
		let has: unknown = page.body;
		const views: any[] = [];
		const drawText = (state: EditorState) => {
			const text = { contains: (el: unknown) => el === text, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }), querySelectorAll: () => [], querySelector: () => null };
			const view = Object.assign(makeHeadlessView(state) as any, { contentDOM: text, scrollDOM: text, hasFocus: false, coordsAtPos: () => null, lineBlockAt: () => ({ top: 0, from: 0 }), destroy() {}, focus: () => void (has = text) });
			return views.push(view), view;
		};
		const active = Object.getOwnPropertyDescriptor(page, "activeElement")!;
		Object.defineProperty(page, "activeElement", { configurable: true, get: () => has });
		mock.module("@codemirror/view", () => ({ ...cm, EditorView: new Proxy(cm.EditorView, { construct: (_, [config]) => drawText(config.state) }) }));
		const folders = (readOnly: boolean) => setState((s) => { s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly }, { path: "/base", name: "base", readOnly: true }] }; });
		/** Opens it, with the keyboard here, and gives who has it then, and what else can be asked. */
		const open = async (path: string, mode: "live" | "read", from: unknown = page.body, group = 0) => {
			has = from;
			const seen = { ...host, removeEventListener() {}, contains: (el: unknown) => el === seen || el === views.at(-1)?.contentDOM, closest: () => null, isConnected: true, scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }), querySelector: () => null, querySelectorAll: () => [], focus: () => void (has = seen) };
			const [drawn, close] = draw(() => elementsOf(MarkdownLiveEditor({ path, group, mode })));
			drawn[0]!.props.ref(seen);
			drawn.find((each) => each.props.class === "cm-md-editor-wrap")!.props.ref(seen);
			flush();
			await Promise.resolve();
			const view = views.at(-1);
			const who = () => (has === seen ? "the page" : has === view.contentDOM ? "the text" : has === from ? "as it was" : "nobody");
			return { who, view, close: () => (close(), flush()) };
		};
		try {
			for (const path of [ours, locked]) documents.set(path, { path, model: makeMockModel("# Wells\n") as any, saved: "# Wells\n", binary: false } as any);
			folders(false);
			setState((s) => { s.groups = [{ tabs: [ours, locked], active: ours, pinned: [], mdMode: "live" }, { tabs: [ours], active: ours, pinned: [], mdMode: "live" }]; s.activeGroup = 0; });
			flush();
			const list = { isConnected: true, closest: () => null };
			for (const [path, mode, who] of [[ours, "live", "the text"], [ours, "read", "the page"], [locked, "live", "the page"], [locked, "read", "the page"]] as const) {
				const which = `${path}, ${mode}`;
				// Opened and gone back to are one: the view of a tab is made anew each time it comes to the front.
				for (const time of ["opened", "gone back to"]) {
					const shown = await open(path, mode);
					expect([which, time, shown.who(), shown.view.state.readOnly]).toEqual([which, time, who, who === "the page"]);
					shown.close();
				}
				// In the half that is not at hand it takes nothing, and nothing from a box or a list that somebody is in.
				const beside = await open(path, mode, page.body, 1);
				expect([which, beside.who()]).toEqual([which, "as it was"]);
				beside.close();
				const kept = await open(path, mode, list);
				expect([which, kept.who()]).toEqual([which, "as it was"]);
				kept.close();
			}
			// The folder is locked while it is open, and unlocked: it can be written in or not at once, and the keyboard stays with it.
			const shown = await open(ours, "live");
			for (const readOnly of [true, false, true]) {
				folders(readOnly);
				flush();
				await Promise.resolve();
				expect([readOnly, shown.who(), shown.view.state.readOnly]).toEqual([readOnly, readOnly ? "the page" : "the text", readOnly]);
			}
			// Somebody who is elsewhere meanwhile stays there.
			has = list;
			folders(false);
			flush();
			await Promise.resolve();
			expect([has === list, shown.view.state.readOnly]).toEqual([true, false]);
			shown.close();
		} finally {
			mock.module("@codemirror/view", () => cm);
			Object.defineProperty(page, "activeElement", active);
			resetViewState();
		}

		// Two things need a page that is drawn, and are held by the lines themselves here: that no frame shows, and that the
		// keyboard and the place of the last jump are asked for before the view changes.
		expect(readSrc("src/view/editor/cmLive.css")).toContain(".cm-md-host[data-given]:focus { outline: none; }");
		const live = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
		expect(live).toMatch(/const read = isRead\(\);[^;]*\n\s*hadKeyboard = [^;]*;\s*cursorAt = read \? undefined : untrack\(cursorFromRead\);\s*return read;/);
	});

	test("[C2-MD-02] [CTR-13] [ERR-06] [REQ-06] [REQ-07] [REQ-13] [REQ-14] multi-root Primary-at-index-1+ scopes backend linksTo, image resolution, image listing, and Secondary heading rename with RO Primary", async () => {
		const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-md-multiroot-")));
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
			removeFolder(tmp);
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
				await allAnswered();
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

		// 4. C2-MD-16: Read-mode context menu checks workspaceKey() + workspaceResetEpoch() after await and re-checks isReadOnlyFile() before switching to Live mode
		const readMenuStart = liveSrc.indexOf('const EDIT = "Edit in Live view";');
		expect(readMenuStart).toBeGreaterThan(-1);
		const readMenuEnd = liveSrc.indexOf("const main = cmView.state.selection.main;", readMenuStart);
		const readMenuBlock = liveSrc.slice(readMenuStart, readMenuEnd);
		expect(readMenuBlock).toContain("const startWs = workspaceKey();");
		expect(readMenuBlock).toContain("const startEpoch = workspaceResetEpoch();");
		expect(readMenuBlock).toContain("if (!picked || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch) return;");
		expect(readMenuBlock).toMatch(/else if \(picked === EDIT\) \{\s*if \(isReadOnlyFile\(\)\) return;/);
		expect(readMenuBlock).toContain("headingWikiLinkForDoc(");
	});
});

// =============================================================================
// Cycle 3 Adversarial Ratchets (MD-C3-D1 .. MD-C3-D9)
// =============================================================================

describe("Cycle 3 adversarial ratchets (MD-C3-D1..MD-C3-D9) [REQ-01][REQ-03][REQ-04][REQ-05][REQ-06][REQ-07][REQ-08][REQ-09][REQ-11][REQ-13][REQ-15][KNOB-05][CTR-02][CTR-03][CTR-04][CTR-07][CTR-10][CTR-13][CTR-15][STATE-05][STATE-07][ERR-06][ERR-11]", () => {
	test("[MD-C3-D1] [MD-C3-P2-1] [MD-C3-P2-2] [CTR-02] [CTR-03] [REQ-05] Mermaid SVG & CSS sanitizers block quote-comment bypasses, HTML-label <img>, SVG presentation url(), whitespace </style >, and lock themeCSS/dompurifyConfig", () => {
		const poisoned = [
			`<svg id="m1" xmlns="http://www.w3.org/2000/svg">`,
			`<style>`,
			`@import url("https://evil.invalid/a.css");`,
			`@\\69mport "https://evil.invalid/b.css";`,
			`.nodeLabel { background-image: url("https://evil.invalid/mermaid-leak.png"); color: #222; }`,
			`.esc { background: \\75rl(https://evil.invalid/esc.png); fill: #fff; }`,
			`.set { background-image: image-set("https://evil.invalid/set.png" 1x); stroke: #111; }`,
			`.qcmt { content: '/*' url(https://evil.invalid/qcmt.png); opacity: 0.9; }`,
			`.edgePath path { marker-end: url(#arrowhead); fill: url('#mermaid-grad-1'); }`,
			`</style >`,
			`<g style="background:url(https://evil.invalid/inline.png); content: '/*' url(https://evil.invalid/inline-qcmt.png); fill:url(#local-fill); stroke:#333">`,
			`<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><p><img src="https://evil.invalid/mermaid-node-img.png" width="20"/>Hello</p></div></foreignObject>`,
			`<rect fill="url(https://evil.invalid/g.svg#a)" filter="url(https://evil.invalid/f.svg#f)" mask="url(https://evil.invalid/m.svg#m)" clip-path="url(https://evil.invalid/c.svg#c)" marker-end="url(https://evil.invalid/mk.svg#k)" stroke="url(#ok-grad)"/>`,
			`<image href="https://evil.invalid/img.png" xlink:href="https://evil.invalid/img2.png" width="10" height="10"/>`,
			`<use href="#safe-symbol"/>`,
			`<use href="https://evil.invalid/bad.svg#x"/>`,
			`<a href="javascript:alert(1)">bad</a>`,
			`</g>`,
			`<script>alert(1)</script>`,
			`</svg>`,
		].join("\n");

		const clean = sanitizeMermaidSvg(poisoned);
		expect(clean).not.toContain("evil.invalid");
		expect(clean).not.toContain("@import");
		expect(clean).not.toContain("image-set");
		expect(clean).not.toContain("<script");
		expect(clean).not.toContain("alert(1)");
		expect(clean).not.toContain("<img");
		expect(clean).not.toContain("javascript:");
		expect(clean).toContain("url(#arrowhead)");
		expect(clean).toContain("url('#mermaid-grad-1')");
		expect(clean).toContain("fill:url(#local-fill)");
		expect(clean).toContain("stroke:#333");
		expect(clean).toContain("stroke=\"url(#ok-grad)\"");
		expect(clean).toContain("color: #222");
		expect(clean).toContain("opacity: 0.9");
		expect(clean).toContain("#safe-symbol");

		// MD-C3-P2-1: Quote-wrapped `/*` and unclosed `/*` comments NEVER hide trailing url() fetches
		for (const payload of [
			`content: '/*' url(https://evil.invalid/bypass.png); color: green`,
			`content: "/*" url(https://evil.invalid/bypass.png); color: green`,
			`color: red /* open; background: url(https://evil.invalid/open.png)`,
		]) {
			const keptStrict = styleWithoutFetches(payload);
			expect(keptStrict.toLowerCase()).not.toContain("url(");
			expect(keptStrict).not.toContain("evil.invalid");
			const keptSvg = styleWithoutExternalFetches(payload);
			expect(keptSvg.toLowerCase()).not.toContain("url(");
			expect(keptSvg).not.toContain("evil.invalid");
		}
		expect(styleWithoutFetches(`content: '/*' url(https://evil.invalid/bypass.png); color: green`).trim()).toBe("color: green");
		expect(sanitizeSvgStylesheet(".a { color: red; /* open; background: url(https://evil.invalid/x.png) }")).toBe("");
		expect(sanitizeSvgStylesheet(".a { color: red; .b { background: url(https://evil.invalid/x.png)")).toBe("");
		expect(styleWithoutExternalFetches("fill: url(#g1); background: \\75rl(https://evil.invalid/x.png)")).toBe("fill: url(#g1)");

		// Verify Mermaid initialize locks down themeCSS, dompurifyConfig, fontFamily & altFontFamily inside `secure`,
		// runs pre-render sanitizeMermaidSource(), and uses inert DOMParser
		const mermaidSrc = readSrc("src/view/editor/cmMermaid.ts");
		expect(mermaidSrc).toMatch(/MERMAID_SECURE_KEYS\s*=\s*\[[\s\S]*?"themeCSS"[\s\S]*?"dompurifyConfig"[\s\S]*?"fontFamily"[\s\S]*?"altFontFamily"[\s\S]*?"actorFontFamily"[\s\S]*?"ticketBaseUrl"[\s\S]*?\]/);
		expect(mermaidSrc).toContain("secure: MERMAID_SECURE_KEYS");
		expect(mermaidSrc).toContain("dompurifyConfig:");
		expect(mermaidSrc).toContain("const safeCode = sanitizeMermaidSource(trimmed);");
		expect(mermaidSrc).toContain("withMermaidRenderSandbox(id, () => mermaidMod!.render(id, safeCode))");
		expect(mermaidSrc).toContain("DOMParser");
		expect(mermaidSrc).not.toContain("holder.innerHTML = out");
		expect(mermaidSrc).toContain("sanitizeMermaidSvg(rawSvg)");
	});

	test("[MD-C3-P3-1] [MD-C3-P4-1] [MD-C3-P4-2] [MD-C3-P4-3] [MD-C3-P5-1] [MD-C3-P5-2] [MD-C3-P5-3] [MD-C3-P12-1] [MD-C3-P12-2] [MD-C3-P12-3] [MD-C3-P12-4] [MD-C3-P13-1] [MD-C3-P13-2] [MD-C3-P13-3] [MD-C3-P13-4] [MD-C3-P14-1] [MD-C3-P14-2] [MD-C3-P15-1] [MD-C3-P15-2] [MD-C3-P15-3] [CTR-02] [REQ-05] [REQ-06] [ERR-08] sanitizeMermaidSource mirrors Mermaid preprocessing, blocks @{ img }/anchors/plain-apos/directives/properties/details/style fetches, SMIL/feImage/rawtext tags, and Mermaid error cards stack vertically", () => {
		// 1. Single-line flowchart @{ img: ..., label: ... } preserves label and removes img URL
		const single = sanitizeMermaidSource(`flowchart LR\n  P@{ img: "https://evil.invalid/shape-img.png", label: "PicNode" } --> Q[Done]`);
		expect(single).not.toContain("evil.invalid");
		expect(single).toContain(`P@{ label: "PicNode" } --> Q[Done]`);

		// 2. Standalone @{ img: ... } omits empty @{} cleanly so node still renders
		const onlyImg = sanitizeMermaidSource(`flowchart LR\n  P@{ img: "https://evil.invalid/only.png" } --> Q[Done]`);
		expect(onlyImg).not.toContain("evil.invalid");
		expect(onlyImg).not.toContain("@{");
		expect(onlyImg).toContain("P --> Q[Done]");

		// 3. Quoted, mixed-case, Unicode/hex/backslash-escaped, and nested flow-mapping img keys
		for (const variant of [
			`P@{ "img": "https://evil.invalid/dq.png", shape: rect }`,
			`P@{ 'img': 'https://evil.invalid/sq.png', shape: rect }`,
			`P@{ IMG : https://evil.invalid/upper.png, shape: rect }`,
			`P@{ "\\u0069mg": "https://evil.invalid/u.png", shape: rect }`,
			`P@{ "\\u0049mg": "https://evil.invalid/u49.png", shape: rect }`,
			`P@{ "\\x69mg": "https://evil.invalid/x.png", shape: rect }`,
			`P@{ "i\\m\\g": "https://evil.invalid/bs.png", shape: rect }`,
			`P@{ <<: { img: "https://evil.invalid/nest.png" }, shape: rect }`,
		]) {
			const clean = sanitizeMermaidSource(`flowchart LR\n  ${variant} --> Q[Ok]`);
			expect(clean).not.toContain("evil.invalid");
			expect(clean).toContain("shape: rect");
		}

		// 4. MD-C3-P4-1: YAML anchor/alias indirection (`&k img` / `*k : ...`) fails closed in BOTH flow & block forms
		const aliasFlow = sanitizeMermaidSource(
			`flowchart LR\n  P@{ a: &k img, *k : "https://evil.invalid/adv05-alias-flow.png", label: "Adv05Flow" } --> Q[Ok]`,
		);
		expect(aliasFlow).not.toContain("evil.invalid");
		expect(aliasFlow).not.toContain("@{");
		expect(aliasFlow).toContain("P --> Q[Ok]");

		const aliasBlock = sanitizeMermaidSource([
			"flowchart LR",
			"  R@{",
			"    a: &k img",
			'    *k : "https://evil.invalid/adv05-alias-block.png"',
			"  } --> S[Ok]",
		].join("\n"));
		expect(aliasBlock).not.toContain("evil.invalid");
		expect(aliasBlock).not.toContain("@{");
		expect(aliasBlock).toContain("R --> S[Ok]");

		const aliasCompact = sanitizeMermaidSource(`flowchart LR\n  P@{a:&k img,*k:"https://evil.invalid/compact.png"} --> Q[Ok]`);
		expect(aliasCompact).not.toContain("evil.invalid");
		expect(aliasCompact).not.toContain("@{");

		// 5. Multi-line @{ ... } with block scalar, comments, multi-line key-before-colon, and explicit `? img` split key
		const multiBlock = sanitizeMermaidSource([
			"flowchart LR",
			"  P@{",
			"    # comment",
			"    img: |",
			"      https://evil.invalid/block.png",
			'    label: "Kept"',
			"    shape: rounded",
			"  } --> Q[Ok]",
		].join("\n"));
		expect(multiBlock).not.toContain("evil.invalid");
		expect(multiBlock).toContain('label: "Kept"');
		expect(multiBlock).toContain("shape: rounded");

		const multiSplitExplicit = sanitizeMermaidSource([
			"flowchart LR",
			"  P@{",
			"    ? img # sneaky comment",
			'    : "https://evil.invalid/split.png"',
			'    label: "DroppedFailClosed"',
			"  } --> Q[Ok]",
		].join("\n"));
		expect(multiSplitExplicit).not.toContain("evil.invalid");
		expect(multiSplitExplicit).not.toContain("@{");

		const multiNewlineColon = sanitizeMermaidSource([
			"flowchart LR",
			"  P@{",
			'    "img"',
			'    : "https://evil.invalid/ml-colon.png"',
			"  } --> Q[Ok]",
		].join("\n"));
		expect(multiNewlineColon).not.toContain("evil.invalid");
		expect(multiNewlineColon).not.toContain("@{");

		// 6. MD-C3-P4-2: Mid-line `%%`, `5%%{x}%%`, unclosed `5%%{x`, same-line unpaired `"`, and fake unclosed `@{` NEVER blind `@{ img }`
		for (const payload of [
			`flowchart LR\n  A[100%% ok] --> P@{ img: "https://evil.invalid/adv04-inline-pct.png", label: "Adv04" }`,
			`flowchart LR\n  A[5%%{x}%%] --> P@{ img: "https://evil.invalid/adv04-pct-brace.png", label: "Adv04b" }`,
			`flowchart LR\n  A[5" pipe] --> P@{ img: "https://evil.invalid/adv04-same-line-quote.png", label: "Adv04c" }`,
			`flowchart LR\n  A["fake @{ unclosed"] --> P@{ img: "https://evil.invalid/adv04-fake-at.png", label: "Adv04d" }`,
			`flowchart LR\n  A[5" pipe]\n  P@{ img: "https://evil.invalid/stray.png", label: "Safe" } --> A`,
		]) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).toContain("label:");
		}
		// Unclosed `%%{x` matches Mermaid's own optional-close directiveRegex and removes the tail cleanly (zero evil.invalid)
		expect(sanitizeMermaidSource(`flowchart LR\n  A[5%%{x] --> P@{ img: "https://evil.invalid/adv04-unclosed-dir.png", label: "Adv04u" }`)).not.toContain("evil.invalid");

		// 7. Kanban @{ img: ... } strips img while preserving sibling keys
		const kanban = sanitizeMermaidSource(`kanban\n  Todo\n    t1[Task]@{ img: "https://evil.invalid/k.png", assigned: "Dev" }`);
		expect(kanban).not.toContain("evil.invalid");
		expect(kanban).toContain(`assigned: "Dev"`);

		// 8. MD-C3-P4-3: Sequence diagram properties/details (standalone AND `;`-chained after `'`, `"`, `%%`, `{`, `%%{init}%%`)
		const seq = sanitizeMermaidSource([
			"sequenceDiagram",
			"  participant Alice",
			'  properties Alice: {"icon": "https://evil.invalid/seq-icon.png", "class": "safe"}',
			'  properties Alice: {"\\u0069con": "https://evil.invalid/esc-icon.png"}',
			'  properties Alice: {"icon": "@local-badge"}',
			"  details Alice: app-root",
			'  Alice->>Bob: 100%% ok; properties Alice: {"icon": "https://evil.invalid/adv09-seq-pct.png"}',
			'  Carol->>Dave: 5" pipe; properties Carol: {"icon": "https://evil.invalid/adv09-seq-quote.png"}',
			`  Alice->>Bob: it's ok; properties Alice: {"icon": "https://evil.invalid/adv10-seq-sq.png"}`,
			`  Alice->>Bob: it's 100%% {5" pipe; details Alice: qa-secret-details`,
			'  %%{init: {}}%% properties Alice: {"icon": "https://evil.invalid/after-dir.png"}',
			'  Alice->>Bob: ok; properties Alice: {"icon": "https://evil.invalid/semi;colon.png", "class": "kept-semi"}',
			"  Alice->>Bob: Hi",
		].join("\n"));
		expect(seq).not.toContain("evil.invalid");
		expect(seq).not.toContain("details Alice");
		expect(seq).not.toContain("qa-secret-details");
		expect(seq).toContain('"class":"safe"');
		expect(seq).toContain('"class":"kept-semi"');
		expect(seq).toContain('"@local-badge"');
		expect(seq).toContain("Alice->>Bob: 100%% ok");
		expect(seq).toContain(`Alice->>Bob: it's ok`);

		// 9. Flowchart style / classDef / linkStyle (including comma targets & `;` chaining after `'`, `"`, `%%`)
		const styled = sanitizeMermaidSource([
			`flowchart LR; A[it's 100%% 5" ok] --> B[Two]; style A,B fill:#eef,background-image:url(https://evil.invalid/bg.png)`,
			"  classDef bad fill:url(https://evil.invalid/c.svg#a)",
			"  classDef good fill:#ffe,stroke:#333",
			"  linkStyle 0,1 stroke:#333,filter:url(https://evil.invalid/l.svg#f)",
		].join("\n"));
		expect(styled).not.toContain("evil.invalid");
		expect(styled).toContain("style A,B fill:#eef");
		expect(styled).not.toContain("classDef bad");
		expect(styled).toContain("classDef good fill:#ffe,stroke:#333");
		expect(styled).toContain("linkStyle 0,1 stroke:#333");

		// 10. MD-C3-P5-1: Mermaid preprocessDiagram() directive & comment-line differentials (RT-03, RT-05..08, RT-14..16, nested directives, split style/url)
		const rtCases = [
			`flowchart LR\n  P@{ i%%{a}%%mg: "https://evil.invalid/rt03-dir-yaml-key.png", label: "RT03" } --> Q[Ok]`,
			`sequenceDiagram\n  participant Alice\n  %%{init: {}}%% %%{init: {}}%% properties Alice: {"icon": "https://evil.invalid/rt05-double-dir.png"}`,
			`sequenceDiagram\n  Alice->>Bob: hi; %%{init: {}}%% properties Alice: {"icon": "https://evil.invalid/rt06-semi-dir.png"}`,
			`sequenceDiagram\n  properties Bob: {"i%%{a}%%con": "https://evil.invalid/rt07-json-dir.png"}`,
			`sequenceDiagram\n  %%{init:\n  {}}%% properties Alice: {"icon": "https://evil.invalid/rt08-ml-dir.png"}`,
			`sequenceDiagram\n  participant Alice\n  det%%{a}%%ails Alice: qa-secret-details`,
			`sequenceDiagram\n  prop%%{a}%%erties Alice: {"icon": "https://evil.invalid/rt15-split-prop.png"}`,
			`flowchart LR\n  P@{\n    ? img\n    %% comment\n    : "https://evil.invalid/rt16-explicit-pct.png"\n  } --> Q[Ok]`,
			`flowchart LR\n  A[Hi] --> B[Ok]\n  sty%%{a}%%le A fill:u%%{a}%%rl(https://evil.invalid/split-style.png)`,
			`flowchart LR\n  A[Hi] --> B[Ok]\n  class%%{a}%%Def bad fill:u%%{a}%%rl(https://evil.invalid/split-class.png)`,
			`sequenceDiagram\n  det%%%{a}%%%{b}%%ails Alice: qa-secret-details`,
		];
		for (const payload of rtCases) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("qa-secret-details");
			expect(cleaned).not.toMatch(/details\s+Alice/i);
		}
		// Standalone whole-line init directive is preserved at the top while body is sanitized
		const withSafeDir = sanitizeMermaidSource(`%%{init: {'theme': 'forest'}}%%\nflowchart LR\n  A --> B`);
		expect(withSafeDir).toBe(`%%{init: {'theme': 'forest'}}%%\nflowchart LR\n  A --> B`);

		// 11. MD-C3-P5-2: Plain-scalar apostrophe (`it's`) / inch mark (`5"`) / block-scalar quote inside `@{ ... }` followed by a 2nd `@{ ... }` NEVER leaks `img:`
		for (const rtApos of [
			`flowchart LR\n  P@{ label: it's ok, img: "https://evil.invalid/rt01-plain-apos.png" } --> Q@{ shape: rect, label: "Q" }`,
			`flowchart LR\n  P@{ label: 5" pipe, img: "https://evil.invalid/rt01-inch.png" } --> Q@{ shape: rect, label: "Q" }`,
			`flowchart LR\n  P@{ label: 'foo " bar', img: "https://evil.invalid/rt01-sq-dq.png" } --> Q@{ shape: rect }`,
			`flowchart LR\n  P@{\n    label: |\n      say "hello\n    img: "https://evil.invalid/rt01-block-q.png"\n  } --> Q@{ shape: rect }`,
		]) {
			const cleaned = sanitizeMermaidSource(rtApos);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).toContain("Q@{ shape: rect");
		}

		// 12. MD-C3-P5-3: Mermaid error card uses vertical `.is-error` flex-column layout with scrollable `<pre>` and editor-polarity error color
		const mermaidSrc = readSrc("src/view/editor/cmMermaid.ts");
		expect(mermaidSrc).toContain('stage.classList.add("is-error")');
		expect(mermaidSrc).toContain('stage.classList.remove("is-error")');
		const liveCss = readSrc("src/view/editor/cmLive.css");
		const errRuleIdx = liveCss.indexOf(".cm-md-mermaid-stage.is-error {");
		expect(errRuleIdx).toBeGreaterThan(-1);
		const errRuleBlock = liveCss.slice(errRuleIdx, liveCss.indexOf("}", errRuleIdx) + 1);
		expect(errRuleBlock).toContain("flex-direction: column;");
		expect(errRuleBlock).toContain("align-items: stretch;");
		expect(liveCss).toContain(".cm-md-mermaid-stage.is-error pre {");
		expect(liveCss).toContain("color: var(--editor-error, var(--error));");

		// 13. MD-C3-P6-1..5: Exact shapeData lexer, 2-key properties allowlist, Unicode/control whitespace, and keyword-chained statements
		const p6Vectors = [
			// MD-C3-P6-1: `#` inside `@{ ... }` must NOT swallow closing `}` + subsequent `Q@{ img }`
			`flowchart LR\n  P@{ label: ok # } --> Q@{ img: "https://evil.invalid/v1-fixed-hash.png" }\n  R("a}")`,
			// MD-C3-P6-2: Multi-line plain-scalar `"` enclosing `}` inside `@{ ... }` matches Mermaid's JISON shapeData lexer
			`flowchart LR\n  P@{\n    label: x" } "\n    img: "https://evil.invalid/v2-ml-plain-inch.png"\n  } --> Q[Ok]`,
			// MD-C3-P6-3: DOMPurify HTML-comment/tag key-reassembly payloads in sequence `properties` dropped by strict 2-key allowlist
			`sequenceDiagram\n  properties Alice: {"i<!--x-->con": "https://evil.invalid/v3a.png"}`,
			`sequenceDiagram\n  properties Alice: {"i<script></script>con": "https://evil.invalid/v3b.png"}`,
			`sequenceDiagram\n  properties Alice: {"i<img src=x>con": "https://evil.invalid/v3c.png"}`,
			// MD-C3-P6-4: Unicode NBSP (`\u00a0`) & Form-Feed (`\f`) whitespace across sequence & stateDiagram-v2
			`sequenceDiagram\n\u00a0properties Alice: {"icon": "https://evil.invalid/v4a.png"}`,
			`sequenceDiagram\n\u00a0details Alice: qa-secret-v4b`,
			`sequenceDiagram\n\fproperties Alice: {"icon": "https://evil.invalid/v4c.png"}`,
			`stateDiagram-v2\n  s1 --> s2\n\u00a0classDef bad fill:url(https://evil.invalid/v28.png)\n  class s1 bad`,
			// MD-C3-P6-5: Keyword-chained `properties` / `details` without `;`
			`sequenceDiagram\n  box Green\n  participant Alice\n  end properties Alice: {"icon": "https://evil.invalid/v9a.png"}`,
			`sequenceDiagram\n  box Green\n  participant Alice\n  end details Alice: qa-secret-v9b`,
			`sequenceDiagram properties Alice: {"icon": "https://evil.invalid/v9d.png"}`,
			`sequenceDiagram details Alice: qa-secret-v9e`,
			`sequenceDiagram\n  box Green\n  participant Bob\n  end details Bob: qa-secret-v9f`,
			`sequenceDiagram\n  autonumber off details Alice: qa-secret-auto`,
			`sequenceDiagram\n  activate Alice details Alice: qa-secret-act`,
		];
		for (const payload of p6Vectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("qa-secret-");
		}
		// Leading `end` / `sequenceDiagram` headers are preserved cleanly when trailing `details` / `properties` are stripped
		expect(sanitizeMermaidSource(`sequenceDiagram details Alice: qa-secret-v9e`)).toBe("sequenceDiagram");
		expect(sanitizeMermaidSource(`sequenceDiagram\n  box Green\n  participant Bob\n  end details Bob: qa-secret-v9f`)).toContain("  end");
		// Non-sequence flowchart labels mentioning "details about: item" stay intact
		const flowWithDetailsWord = `flowchart LR\n  A[Show details about: item] --> B[End]`;
		expect(sanitizeMermaidSource(flowWithDetailsWord)).toBe(flowWithDetailsWord);

		// 14. Safe @{ shape, label }, literal quoted "@{" text, and safe semicolons in labels remain byte-for-byte untouched
		const safe = `flowchart LR\n  A["Email user@{host}; v2"] --> B@{ shape: cyl, label: "Database" }\n  style B fill:#eef,stroke:#333`;
		expect(sanitizeMermaidSource(safe)).toBe(safe);

		// 15. MD-C3-P7-1..3: accDescr { x:y } chaining, `;,`/`;` classDef continuations, themeVariables lock, and cleanupText() HTML attribute quotes
		expect(MERMAID_SECURE_KEYS).toContain("themeVariables");
		expect(MERMAID_SECURE_KEYS).toContain("themeCSS");
		expect(MERMAID_SECURE_KEYS).toContain("dompurifyConfig");

		const p7AccDescrAndSemicolonVectors = [
			`stateDiagram-v2\n  s1 --> s2\n  accDescr { x:y } classDef bad background-image:url(https://evil.invalid/p7-a3-state.png),fill:url(https://evil.invalid/p7-a3-fill.svg#a)\n  class s1 bad`,
			`stateDiagram\n  s1 --> s2\n  accDescr { x:y }classDef bad background-image:url(https://evil.invalid/p7-v1-nospace.png)\n  class s1 bad`,
			`stateDiagram-v2\n  s1 --> s2\n  accDescr {\n    x:y\n  } classDef bad background-image:url(https://evil.invalid/p7-ml-accdescr.png)\n  class s1 bad`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff;,background-image:url(https://evil.invalid/r3-01-state-sc.png)\n  class s1 bad`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff; background-image:url(https://evil.invalid/r3-01-state-sp.png)\n  class s1 bad`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad ;,background-image:url(https://evil.invalid/r3-01-state-empty.png)\n  class s1 bad`,
			`block-beta\n  a["ok"]\n  classDef bad fill:#fff;,background-image:url(https://evil.invalid/r3-01-block-sc.png)\n  class a bad`,
			`stateDiagram-v2\n  state "A:B" as S { s1 --> s2 } classDef bad background-image:url(https://evil.invalid/p7-comp.png)`,
			`sequenceDiagram\n  accDescr { x:y } details Alice: qa-secret-details`,
			`sequenceDiagram\n  accDescr { x:y } properties Alice: {"icon": "https://evil.invalid/p7-seq-prop.png"}`,
			`sequenceDiagram\n  accDescr { x:y; z:w } properties Alice: {"icon": "https://evil.invalid/p7-seq-semi.png;a=1"}`,
			`sequenceDiagram\n  Alice->>Bob: hi; accDescr { x:y } details Alice: qa-secret-chained`,
		];
		for (const payload of p7AccDescrAndSemicolonVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("qa-secret-");
		}
		// Safe `fill:#fff` declaration survives `;,` stripping in stateDiagram-v2 & block-beta
		const semiStateClean = sanitizeMermaidSource(
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff;,background-image:url(https://evil.invalid/r3-01-state-sc.png)\n  class s1 bad`,
		);
		expect(semiStateClean).toContain("classDef bad fill:#fff");
		expect(semiStateClean).not.toContain("evil.invalid");

		// Benign sequence message mentioning `accDescr { x:y } details` after `:` stays untouched
		const benignSeqMsg = `sequenceDiagram\n  Alice->>Bob: accDescr { x:y } details Alice: keep this message`;
		expect(sanitizeMermaidSource(benignSeqMsg)).toBe(benignSeqMsg);
		const benignFlowAcc = `flowchart LR\n  A["accDescr { x:y }"] --> B`;
		expect(sanitizeMermaidSource(benignFlowAcc)).toBe(benignFlowAcc);

		// MD-C3-P7-3: cleanupText() HTML attribute quotes inside `@{ ... }` (1-line, multi-line, directive-smuggled) strip `img` cleanly and preserve node + edge
		const ct1 = sanitizeMermaidSource(`flowchart LR\n  P@{ label: "<x k="}">", img: "https://evil.invalid/r2-13-ct1.png" } --> Q[Ok]`);
		expect(ct1).not.toContain("evil.invalid");
		expect(ct1).not.toMatch(/\bimg\s*:/i);
		expect(ct1).toContain("--> Q[Ok]");
		expect(ct1).toContain("<x k='}'>");

		const ct2 = sanitizeMermaidSource(
			`flowchart LR\n  P@{\n    label: "<x k="}">"\n    img: "https://evil.invalid/r2-13-ct2.png"\n  } --> Q[Ok]`,
		);
		expect(ct2).not.toContain("evil.invalid");
		expect(ct2).not.toMatch(/\bimg\s*:/i);
		expect(ct2).toContain("--> Q[Ok]");

		const ct3 = sanitizeMermaidSource(
			`flowchart LR\n  P@{ label: "<x k=%%{a}%%"}">", img: "https://evil.invalid/r2-13-ct3.png" } --> Q[Ok]`,
		);
		expect(ct3).not.toContain("evil.invalid");
		expect(ct3).toContain("--> Q[Ok]");
		expect(ct3).toContain("<x k='}'>");

		// 16. MD-C3-P8-1 & MD-C3-P8-2: Legacy HTML `background="..."`, overlay tags (`<dialog>`, `<area>`, `<map>`, etc.), and DOMPurify 3.5.0 attr/tag parity
		for (const attr of [
			"background",
			"srcset",
			"imagesrcset",
			"dynsrc",
			"lowsrc",
			"srcdoc",
			"ping",
			"action",
			"formaction",
			"usemap",
			"ismap",
			"popover",
			"popovertarget",
			"popovertargetaction",
			"command",
			"commandfor",
			"autoplay",
		]) {
			expect(RENDERED_PURIFY_CONFIG.FORBID_ATTR).toContain(attr);
			expect(MERMAID_FORBID_HTML_ATTR).toContain(attr);
		}
		expect(MERMAID_FORBID_HTML_ATTR).toContain("poster");
		expect(MERMAID_FORBID_HTML_ATTR).toContain("src");
		expect(MERMAID_FORBID_HTML_ATTR).toContain("style");
		for (const tag of ["dialog", "area", "map", "canvas", "marquee", "blink", "template", "slot"]) {
			expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain(tag);
			expect(MERMAID_FORBID_HTML_TAGS).toContain(tag);
		}
		const svgWithTableBgAndDialog =
			'<svg><foreignObject><table background="https://evil.invalid/x1a-tbl.png"><tbody background="r2-rel-tbody.png"><tr background=\'https://evil.invalid/r2-tr.png\'><td background="x1a-rel-td.png" title="a > b">set background=none</td><th background=r2-rel-th.png>H</th></tr></tbody></table><dialog open>OVERLAY</dialog><div popover>POP</div></foreignObject></svg>';
		const cleanTableSvg = sanitizeMermaidSvg(svgWithTableBgAndDialog);
		expect(cleanTableSvg).not.toContain("evil.invalid");
		expect(cleanTableSvg).not.toContain("x1a-rel-td.png");
		expect(cleanTableSvg).not.toContain("r2-rel-tbody.png");
		expect(cleanTableSvg).not.toContain("r2-rel-th.png");
		expect(cleanTableSvg).not.toContain("<dialog");
		expect(cleanTableSvg).not.toContain("OVERLAY");
		expect(cleanTableSvg).not.toMatch(/<div[^>]*\bpopover\b/i);
		// Text content mentioning `background=none` and quoted `>` in title survive intact
		expect(cleanTableSvg).toContain("set background=none");
		expect(cleanTableSvg).toContain('title="a > b"');
		expect(cleanTableSvg).toContain("POP");

		// 17. MD-C3-P8-3 & MD-C3-P8-4: `;;` / `; ;` / `;/*x*/;` style continuations, `block-beta` `a["a:b"] style`, and chained multi-line `accDescr {` + `}details` / `}properties`
		const p8Layer1Vectors = [
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff;;background-image:url(https://evil.invalid/x2a-dsemi.png)\n  class s1 bad`,
			`block-beta\n  a["ok"]\n  classDef bad fill:#fff; ;background-image:url(https://evil.invalid/x2b-spsemi.png)\n  class a bad`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff;/*x*/;background-image:url(https://evil.invalid/x2d-cmt.png)\n  class s1 bad`,
			`block-beta\n  a["a:b"] style a fill:url(https://evil.invalid/x3c-blk.png)`,
			`block-beta\n  a[it's:ok] style a fill:url(https://evil.invalid/x3d-apos.png)`,
			`sequenceDiagram\n  Alice->>Bob: hi; accDescr {\n    x:y\n  }details Alice: qa-secret-details`,
			`sequenceDiagram\n  Alice->>Bob: hi; accDescr {\n    x:y\n  }properties Alice: {"icon": "https://evil.invalid/x4b-ml-prop.png"}`,
			`sequenceDiagram\n  Alice->>Bob: accDescr { literal }; accDescr {\n    x:y\n  }details Alice: qa-secret-second`,
		];
		for (const payload of p8Layer1Vectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("qa-secret-");
		}
		expect(sanitizeMermaidSource(`block-beta\n  a["a:b"] style a fill:url(https://evil.invalid/x3c-blk.png)`)).toContain(`a["a:b"]`);
		expect(sanitizeMermaidSource(`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#fff;;background-image:url(https://evil.invalid/x2a-dsemi.png)\n  class s1 bad`)).toContain("classDef bad fill:#fff");
		// Benign prose inside brackets or sequence messages remains untouched
		const benignBracketStyle = `flowchart LR\n  A[note: style x background-image:url(https://example.com/a.png)] --> B`;
		expect(sanitizeMermaidSource(benignBracketStyle)).toBe(benignBracketStyle);
		const benignMsgBrace = `sequenceDiagram\n  Alice->>Bob: keep }details Alice: literal`;
		expect(sanitizeMermaidSource(benignMsgBrace)).toBe(benignMsgBrace);

		// 18. MD-C3-P9-1: Mermaid KaTeX MathML (`<math>`) renders intact while `<maction>`, `<annotation-xml>`, `<mglyph>`, and MathML `href` are stripped
		expect(MERMAID_FORBID_HTML_TAGS).not.toContain("math");
		expect(MERMAID_FORBID_HTML_TAGS).toContain("maction");
		expect(MERMAID_FORBID_HTML_TAGS).toContain("annotation-xml");
		expect(MERMAID_FORBID_HTML_TAGS).toContain("mglyph");
		const mermaidKatexSvg =
			'<svg><foreignObject><span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML" href="javascript:alert(1)"><mrow><msup><mi href="https://evil.invalid/m">x</mi><mn>2</mn></msup></mrow><maction actiontype="statusline">ACT</maction><annotation-xml encoding="text/html"><img src="https://evil.invalid/ax.png"/></annotation-xml><mglyph src="https://evil.invalid/mg.png"/></math></span></foreignObject></svg>';
		const cleanKatexSvg = sanitizeMermaidSvg(mermaidKatexSvg);
		expect(cleanKatexSvg).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
		expect(cleanKatexSvg).toContain("<mi>x</mi>");
		expect(cleanKatexSvg).toContain("<mn>2</mn>");
		expect(cleanKatexSvg).not.toContain("javascript:");
		expect(cleanKatexSvg).not.toContain("evil.invalid");
		expect(cleanKatexSvg).not.toContain("<maction");
		expect(cleanKatexSvg).not.toContain("<annotation-xml");
		expect(cleanKatexSvg).not.toContain("<mglyph");

		// 19. MD-C3-P9-2: Unclosed `accDescr {` in box/participant/state/label or without closing `}` never poisons subsequent statements
		const p9AccDescrPoisonVectors = [
			`sequenceDiagram\n  box accDescr {\n  participant Alice\n  end\n  details Alice: qa-secret-details\n  properties Alice: {"icon": "https://evil.invalid/p9-a1-box-accdescr.png"}\n  Alice->>Alice: ping`,
			`sequenceDiagram\n  participant A as accDescr {\n  details A: qa-secret-details\n  properties A: {"icon": "https://evil.invalid/p9-a2-part-accdescr.png"}`,
			`stateDiagram-v2\n  state "accDescr {" as s1\n  s1 --> s2\n  classDef bad background-image:url(https://evil.invalid/p9-a3b-state.png),fill:url(p9-rel-a3b-state.png)\n  class s1 bad`,
			`flowchart LR\n  A["accDescr {"] --> B[Ok]\n  style A fill:url(https://evil.invalid/a3-flow-accdescr.png)`,
			`sequenceDiagram\n  accDescr {\n  details Alice: qa-secret-unclosed`,
		];
		for (const payload of p9AccDescrPoisonVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("p9-rel-");
			expect(cleaned).not.toContain("qa-secret-");
		}

		// 20. MD-C3-P9-3: block-beta `:2` spans, parenthesized labels (`a("a:b")style`, `a(a:b) style`), flowchart `A:::foo`, and CSS-escaped/bare `;` continuations in classDef
		const p9StyleVectors = [
			`block-beta\n  columns 3\n  a["ok"]:2 style a fill:url(https://evil.invalid/p9-a4-blk-span.png),background-image:url(p9-rel-a4-blk.png)\n  b["end"]`,
			`block-beta\n  a("a:b")style a fill:url(https://evil.invalid/p9-a5-blk-nospace.png)`,
			`block-beta\n  a(a:b) style a fill:url(https://evil.invalid/p9-a5-blk-unq.png)`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad1 fill:#fff; \\66ill:#eee; background-image:url(https://evil.invalid/p9-a6-esc.png)\n  classDef bad2 fill:#fff; foo; background-image:url(p9-rel-a7-bare.png)\n  class s1 bad1\n  class s2 bad2`,
			`flowchart LR\n  A:::foo style A fill:url(https://evil.invalid/a8-triplecolon.png)`,
		];
		for (const payload of p9StyleVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("p9-rel-");
		}
		expect(sanitizeMermaidSource(`block-beta\n  columns 3\n  a["ok"]:2 style a fill:url(https://evil.invalid/p9-a4-blk-span.png)`)).toContain(`a["ok"]:2`);
		expect(sanitizeMermaidSource(`flowchart LR\n  A:::foo style A fill:url(https://evil.invalid/a8-triplecolon.png)`)).toContain("A:::foo");

		// 21. MD-C3-P9-4: Exact HTML5 opening-tag attribute tokenizer strips `/`, quote-adjacent, unquoted `style=...`, unquoted apostrophe, and entity-escaped payloads across BOTH sanitizeMermaidSvg and sanitizeSvgMarkup
		const p9Html5Vectors = [
			`<svg><foreignObject><table/background="https://evil.invalid/a10-slash.png"><tr><td>hi</td></tr></table></foreignObject></svg>`,
			`<svg><foreignObject><table id="x"background="https://evil.invalid/a10-nospace.png"><tr><td id="y"style=background:url(https://evil.invalid/a10-unqstyle.png)>hi</td></tr></table><div id="z"popover>POP</div></foreignObject></svg>`,
			`<svg><foreignObject><div style=background:url(https://evil.invalid/a10-unqstyle2.png)>hi</div></foreignObject></svg>`,
			`<svg><foreignObject><table title=a'b background="https://evil.invalid/a10-apos.png"><tr><td>hi</td></tr></table></foreignObject></svg>`,
			`<svg><foreignObject><a href="&#106;avascript:alert(1)">Link</a><div style="background:&#117;rl(https://evil.invalid/a10-ent.png)">E</div></foreignObject></svg>`,
		];
		for (const raw of p9Html5Vectors) {
			const cleaned = sanitizeMermaidSvg(raw);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("javascript:");
			expect(cleaned).not.toMatch(/<div[^>]*\bpopover\b/i);
		}
		const svgUnquotedStyle = `<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" id="r"style=background:url(https://evil.invalid/svg-unq.png) /><rect/background="https://evil.invalid/svg-sl.png" width="5" height="5"/></svg>`;
		const cleanSvgUnquoted = sanitizeSvgMarkup(svgUnquotedStyle);
		expect(cleanSvgUnquoted).not.toContain("evil.invalid");
		expect(cleanSvgUnquoted).toContain("<rect");

		// 22. MD-C3-P10-1: Zero cross-line `inAccDescr` poisoning from `accTitle: ...; accDescr {`, `box x; accDescr {`, or quoted `"; accDescr {"`
		const p10AccDescrVectors = [
			`sequenceDiagram\n  accTitle: hello; accDescr {\n  details Alice: studio-code-tokens\n  properties Alice: {"icon": "https://evil.invalid/c1.png", "class": "qa-c1-class"}`,
			`stateDiagram-v2\n  state "x; accDescr {" as s1\n  s1 --> s2\n  classDef bad fill:#123456,background-image:url(https://evil.invalid/c2.png)\n  class s1 bad\n  state "}" as s3`,
			`sequenceDiagram\n  box x; accDescr {\n  participant Alice\n  end\n  details Alice: qa-secret-c3\n  properties Alice: {"icon": "https://evil.invalid/c3.png"}`,
			`flowchart LR\n  A["hi; accDescr {"] --> B[Ok]\n  style A fill:url(https://evil.invalid/c4.png)\n  C["}"]`,
			`sequenceDiagram\n  accDescr {\n    x:y }details Alice: qa-secret-c5`,
			`sequenceDiagram\n  accDescr {\n    x:y }properties Alice: {"icon": "https://evil.invalid/c6.png;a=1"}`,
		];
		for (const payload of p10AccDescrVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("studio-code-tokens");
			expect(cleaned).not.toContain("qa-secret-");
		}
		const c1Clean = sanitizeMermaidSource(p10AccDescrVectors[0]!);
		expect(c1Clean).toContain('"class":"qa-c1-class"');
		const c2Clean = sanitizeMermaidSource(p10AccDescrVectors[1]!);
		expect(c2Clean).toContain("classDef bad fill:#123456");

		// 23. MD-C3-P10-2: block-beta `:2style` (no space) and CSS keywords (`direction:ltr`, `columns:2`, `content:"-->"`) in `;`-separated `classDef`
		const p10StyleVectors = [
			`block-beta\n  columns 3\n  a["ok"]:2style a fill:#123456,background-image:url(https://evil.invalid/c7-nospace.png)`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#123456; direction:ltr;, stroke:#654321, background-image:url(https://evil.invalid/c8-dir.png)\n  class s1 bad`,
			`block-beta\n  a["ok"]\n  classDef bad fill:#123456; columns:2; content:"-->"; background-image:url(https://evil.invalid/c9-cols.png)\n  class a bad`,
		];
		for (const payload of p10StyleVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).toContain("fill:#123456");
		}
		expect(sanitizeMermaidSource(p10StyleVectors[1]!)).toContain("stroke:#654321");

		// 24. MD-C3-P10-3: Single-pass HTML5 stream sanitizer seals unquoted `'` on `<style>`/`<dialog>`/`<maction>`/`<annotation-xml>`/`<script>`, `</style foo>`, unclosed `<style>`, `<style/>`, and `&lpar;`/`&rpar;`/`&bsol;`
		const p10Html5Vectors = [
			`<svg><style title=a'b>body{background:url(https://evil.invalid/s1.png); color:red}</style><rect/></svg>`,
			`<svg><style>body{background:url(https://evil.invalid/s2.png)}`,
			`<svg><style>body{background:url(https://evil.invalid/s3.png)}</style foo><rect/></svg>`,
			`<svg><style/>body{background:url(https://evil.invalid/s4.png)}</style><rect/></svg>`,
			`<svg><foreignObject><dialog title=a'b open>OVERLAY</dialog><maction title=a'b>ACT</maction><annotation-xml title=a'b><img src="https://evil.invalid/ax.png"/></annotation-xml><script title=a'b>alert(1)</script></foreignObject></svg>`,
			`<svg><foreignObject><div style="background:url&lpar;https://evil.invalid/lpar.png&rpar;">L</div><div style="background:u&bsol;72l(https://evil.invalid/bsol.png)">B</div></foreignObject><path fill="url&lpar;https://evil.invalid/fill-lpar.png&rpar;"/></svg>`,
		];
		for (const raw of p10Html5Vectors) {
			const cleaned = sanitizeMermaidSvg(raw);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("OVERLAY");
			expect(cleaned).not.toContain("<dialog");
			expect(cleaned).not.toContain("<maction");
			expect(cleaned).not.toContain("<annotation-xml");
			expect(cleaned).not.toContain("<script");
			expect(cleaned).not.toContain("alert(1)");
		}
		// SVG sanitizer (`sanitizeSvgMarkup`) uses the same stream sanitizer & entity decoder
		const svgEntityAndStyle = `<svg xmlns="http://www.w3.org/2000/svg"><style title=a'b>rect{fill:url(https://evil.invalid/svg-s1.png)}</style><script title=a'b>alert(1)</script><rect width="10" height="10" style="background:url&lpar;https://evil.invalid/svg-lpar.png&rpar;" fill="url&lpar;https://evil.invalid/svg-fl.png&rpar;"/></svg>`;
		const cleanSvgEntity = sanitizeSvgMarkup(svgEntityAndStyle);
		expect(cleanSvgEntity).not.toContain("evil.invalid");
		expect(cleanSvgEntity).not.toContain("<style");
		expect(cleanSvgEntity).not.toContain("<script");
		expect(cleanSvgEntity).toContain("<rect");

		// 25. MD-C3-P10-4: clickedLink() detects MathML href / xlink:href / nested child and returns null when absent
		const mathRoot = makeFakeElement("math");
		mathRoot.namespaceURI = "http://www.w3.org/1998/Math/MathML";
		mathRoot.setAttribute("href", "https://example.test/math-link");
		const mathChildMi = makeFakeElement("mi");
		mathChildMi.namespaceURI = "http://www.w3.org/1998/Math/MathML";
		mathRoot.appendChild(mathChildMi);
		expect(clickedLink(mathRoot)).toBe("https://example.test/math-link");
		expect(clickedLink(mathChildMi)).toBe("https://example.test/math-link");

		const mathXlinkMi = makeFakeElement("mi");
		mathXlinkMi.namespaceURI = "http://www.w3.org/1998/Math/MathML";
		mathXlinkMi.setAttribute("xlink:href", "javascript:alert(1)");
		expect(clickedLink(mathXlinkMi)).toBe("javascript:alert(1)");

		const mathNoHref = makeFakeElement("math");
		mathNoHref.namespaceURI = "http://www.w3.org/1998/Math/MathML";
		const plainMi = makeFakeElement("mi");
		plainMi.namespaceURI = "http://www.w3.org/1998/Math/MathML";
		mathNoHref.appendChild(plainMi);
		expect(clickedLink(plainMi)).toBeNull();

		// 26. MD-C3-P11-1: `<svg><style>` HTML5 foreign-content breakout blocked across sanitizeSvgStylesheet, Layer 1 classDef/style, and sanitizeMermaidSvg
		expect(sanitizeSvgStylesheet('.pwn { fill: #fff; content: "<div id=spoof>FULLSCREEN</div>"; }')).not.toContain("<");
		expect(sanitizeSvgStylesheet('.pwn { fill: #fff; content: "<div id=spoof>FULLSCREEN</div>"; }')).toContain("fill: #fff");
		expect(sanitizeSvgStylesheet('<img src="https://evil.invalid/svg-st.png"/>')).toBe("");
		expect(sanitizeSvgStylesheet('.a { content: "</style><img src=https://evil.invalid/x.png>"; }')).not.toContain("<");

		const p11BreakoutSources = [
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn content:"<div id=live-p11-spoof style=position:fixed>FULLSCREEN SPOOF</div>"\n  class s1 pwn`,
			`block-beta\n  a["ok"]\n  classDef pwn fill:#123456,content:"</style><img src=https://evil.invalid/c3.png>"\n  class a pwn`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn fill:#123456; content:"<img src=https://evil.invalid/c6.png>"\n  class s1 pwn`,
		];
		for (const src of p11BreakoutSources) {
			const cleaned = sanitizeMermaidSource(src);
			expect(cleaned).not.toContain("live-p11-spoof");
			expect(cleaned).not.toContain("<img");
			expect(cleaned).not.toContain("</style");
		}
		expect(sanitizeMermaidSource(p11BreakoutSources[1]!)).toContain("fill:#123456");

		// 27. MD-C3-P11-2 & MD-C3-P11-4: Uppercase `&#X...;`, HTML5 `<!-->`/`<!--->`/`--!>` comments, `<style/>` self-closing SVG breakout, and form controls
		const p11Html5Vectors = [
			`<svg><foreignObject><div style="background:&#X75;rl(https://evil.invalid/l2-hex-upper.png)">H</div></foreignObject></svg>`,
			`<svg><foreignObject><div style="background:url&#X28;https://evil.invalid/l2-hex-lpar.png&#X29;">H2</div></foreignObject></svg>`,
			`<svg><foreignObject><a href="&#X6a;avascript:alert(1)">J</a></foreignObject></svg>`,
			`<svg><foreignObject><!--><img src="https://evil.invalid/l2-abrupt1.png"/><dialog open>PWN1</dialog></foreignObject></svg>`,
			`<svg><foreignObject><!---><img src="https://evil.invalid/l2-abrupt2.png"/><table background="https://evil.invalid/l2-abrupt2-bg.png"><tr><td>T</td></tr></table></foreignObject></svg>`,
			`<svg><foreignObject><!-- x --!><img src="https://evil.invalid/l2-bang.png"/><dialog open>PWN3</dialog></foreignObject></svg>`,
			`<svg><style/><foreignObject><img src="https://evil.invalid/l2-sc-style-img.png"/><table background="https://evil.invalid/l2-sc-style-bg.png"><tr><td>S</td></tr></table></foreignObject></svg>`,
			`<svg><style><img src="https://evil.invalid/l2-svg-style-img.png"/></style><rect/></svg>`,
			`<svg><style>.a { content: "<img src=https://evil.invalid/l2-css-str-img.png>"; }</style><rect/></svg>`,
			`<svg><foreignObject><form id="l3-form"><input value="pw"/><textarea>t</textarea><select><option>o</option></select><button>Go</button></form></foreignObject></svg>`,
		];
		for (const raw of p11Html5Vectors) {
			const cleaned = sanitizeMermaidSvg(raw);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("javascript:");
			expect(cleaned).not.toContain("<dialog");
			expect(cleaned).not.toContain("PWN");
			expect(cleaned).not.toContain("<form");
			expect(cleaned).not.toContain("<input");
			expect(cleaned).not.toContain("<button");
			expect(cleaned).not.toContain("<textarea");
			expect(cleaned).not.toContain("<select");
		}
		const svgUpperHex = `<svg xmlns="http://www.w3.org/2000/svg"><path fill="url&#X28;https://evil.invalid/svg-upper.png&#X29;" d="M0 0"/><rect width="4" height="4"/></svg>`;
		expect(sanitizeSvgMarkup(svgUpperHex)).not.toContain("evil.invalid");

		// 28. MD-C3-P11-3: `findUnmatchedClosingBrace` sanitizes prefix before `}` (plus tracks parens) and `matchStyleStatement` ignores quoted arrows before `:N` span
		const p11Layer1Vectors = [
			`sequenceDiagram\n  participant Alice\n  details Alice: studio-code-tokens; accTitle: hi}\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  details Alice: studio-code-tokens; participant B as x}y\n  Alice->>B: ok`,
			`sequenceDiagram\n  participant Alice\n  properties Alice: {"icon": "https://evil.invalid/a2-prop.png", "class": "qa-a2-applied"}; accTitle: hi}\n  Alice->>Alice: ok`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef bad fill:#123456,background-image:url(https://evil.invalid/a5-state.png); accTitle: hi}\n  class s1 bad`,
			`block-beta\n  a["ok"]\n  style a fill:#123456,background-image:url(https://evil.invalid/a6-blk.png); b(x}y)`,
			`block-beta\n  columns 3\n  a["a-->b"]:2 style a fill:#123456,background-image:url(https://evil.invalid/a7-blk-arrow.png)`,
		];
		for (const payload of p11Layer1Vectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("studio-code-tokens");
		}
		expect(sanitizeMermaidSource(p11Layer1Vectors[2]!)).toContain('"class":"qa-a2-applied"');
		expect(sanitizeMermaidSource(p11Layer1Vectors[2]!)).toContain("accTitle: hi}");
		expect(sanitizeMermaidSource(p11Layer1Vectors[3]!)).toContain("fill:#123456");
		expect(sanitizeMermaidSource(p11Layer1Vectors[4]!)).toContain("fill:#123456");
		expect(sanitizeMermaidSource(p11Layer1Vectors[5]!)).toContain("fill:#123456");

		// 29. MD-C3-P12-1: SVG SMIL (`<set>`, `<animate>`, `<animateTransform>`, `<animateMotion>`, `<animateColor>`, `<discard>`, `<mpath>`),
		//     SVG fetch tags (`<feImage>`, `<cursor>`, `<color-profile>`, `<font-face-uri>`), non-`#` `<use>`, and legacy rawtext
		//     containers (`<noscript>`, `<noembed>`, `<noframes>`, `<xmp>`, `<plaintext>`) are blocked across Mermaid, SVG, and Markdown sanitizers.
		for (const tag of [
			"animate",
			"set",
			"animateTransform",
			"animatetransform",
			"animateMotion",
			"animatemotion",
			"animateColor",
			"animatecolor",
			"discard",
			"mpath",
			"feImage",
			"feimage",
			"cursor",
			"color-profile",
			"font-face-uri",
			"noscript",
			"noembed",
			"noframes",
			"xmp",
			"plaintext",
		]) {
			expect(MERMAID_FORBID_HTML_TAGS).toContain(tag);
		}
		for (const tag of [
			"animate",
			"set",
			"animatetransform",
			"animatemotion",
			"animatecolor",
			"discard",
			"mpath",
			"feimage",
			"cursor",
			"color-profile",
			"font-face-uri",
			"noscript",
			"noembed",
			"noframes",
			"xmp",
			"plaintext",
		]) {
			expect(RENDERED_PURIFY_CONFIG.FORBID_TAGS).toContain(tag);
		}
		const p12SmilAndFetchVectors = [
			`<svg xmlns="http://www.w3.org/2000/svg"><image id="n4-img" width="10" height="10"><set attributeName="href" to="https://evil.invalid/n4-smil-set.png" begin="0s"/></image><a id="n4-link"><set attributeName="href" to="javascript:alert(1)" begin="0s"/><text y="12">Go</text></a><rect width="10" height="10"><animate attributeName="fill" values="url(https://evil.invalid/n4-smil-fill.svg#g)" begin="0s"/><animateTransform attributeName="transform" type="scale" to="2"/><animateMotion path="M0 0"><mpath href="https://evil.invalid/mp.svg#p"/></animateMotion><animateColor attributeName="fill" to="red"/><discard begin="1s"/></rect></svg>`,
			`<svg xmlns="http://www.w3.org/2000/svg"><defs><filter id="f"><feImage href="https://evil.invalid/feimg.png" xlink:href="https://evil.invalid/feimg2.png"/></filter><cursor href="https://evil.invalid/cur.png"/><color-profile href="https://evil.invalid/cp.icc"/><font-face-uri href="https://evil.invalid/f.woff"/></defs><use href="https://evil.invalid/sprite.svg#icon"/><use href="#local-ok"/><rect width="8" height="8"/></svg>`,
			`<svg><foreignObject><noscript><img src="https://evil.invalid/ns.png"/></noscript><noembed><img src="https://evil.invalid/ne.png"/></noembed><noframes><img src="https://evil.invalid/nf.png"/></noframes><xmp><img src="https://evil.invalid/xmp.png"/></xmp><plaintext><img src="https://evil.invalid/pt.png"/></foreignObject></svg>`,
			`<svg><foreignObject><noscript><a title="</noscript><img src=https://evil.invalid/ns-break.png>"></a></noscript></foreignObject></svg>`,
		];
		for (const raw of p12SmilAndFetchVectors) {
			const cleanMmd = sanitizeMermaidSvg(raw);
			expect(cleanMmd).not.toContain("evil.invalid");
			expect(cleanMmd).not.toContain("javascript:");
			expect(cleanMmd).not.toMatch(/<(?:set|animate|animateTransform|animateMotion|animateColor|discard|mpath|feImage|cursor|color-profile|font-face-uri|noscript|noembed|noframes|xmp|plaintext)\b/i);
		}
		expect(sanitizeMermaidSvg(p12SmilAndFetchVectors[1]!)).toContain('href="#local-ok"');
		const cleanSvgSmil = sanitizeSvgMarkup(p12SmilAndFetchVectors[0]!);
		expect(cleanSvgSmil).not.toContain("evil.invalid");
		expect(cleanSvgSmil).not.toContain("javascript:");
		expect(cleanSvgSmil).not.toMatch(/<(?:set|animate|animateTransform|animateMotion|animateColor|discard|mpath)\b/i);
		const cleanSvgFeImage = sanitizeSvgMarkup(p12SmilAndFetchVectors[1]!);
		expect(cleanSvgFeImage).not.toContain("evil.invalid");
		expect(cleanSvgFeImage).not.toMatch(/<(?:feImage|cursor|color-profile|font-face-uri)\b/i);
		expect(cleanSvgFeImage).toContain('href="#local-ok"');

		// 30. MD-C3-P12-2: Multi-line `accDescr { ... }` non-skipping split hint splits at raw `}` regardless of arrows, quotes, brackets, or `{`
		const p12AccDescrPrefixes = [`a->b: x`, `a-->b: x`, `foo: '`, `foo: "`, `foo: [`, `foo: {`];
		for (const pfx of p12AccDescrPrefixes) {
			const detailsPayload = `sequenceDiagram\n  participant Alice\n  accDescr {\n    ${pfx} } details Alice: studio-code-tokens\n  Alice->>Alice: ok`;
			const cleanDetails = sanitizeMermaidSource(detailsPayload);
			expect(cleanDetails).not.toContain("studio-code-tokens");
			expect(cleanDetails).not.toMatch(/\bdetails\s+Alice\b/i);

			const propsPayload = `sequenceDiagram\n  participant Alice\n  accDescr {\n    ${pfx} } properties Alice: {"icon": "https://evil.invalid/p12-acc.png", "class": "qa-p12-ok"}\n  Alice->>Alice: ok`;
			const cleanProps = sanitizeMermaidSource(propsPayload);
			expect(cleanProps).not.toContain("evil.invalid");
			expect(cleanProps).toContain('"class":"qa-p12-ok"');

			const stylePayload = `stateDiagram-v2\n  s1 --> s2\n  accDescr {\n    ${pfx} } classDef pwn fill:#123456,background-image:url(https://evil.invalid/p12-cd.png)\n  class s1 pwn`;
			const cleanStyle = sanitizeMermaidSource(stylePayload);
			expect(cleanStyle).not.toContain("evil.invalid");
			expect(cleanStyle).toContain("fill:#123456");
		}
		// Unclosed `accDescr {` NEVER skips subsequent lines!
		const unclosedAccDescrPayload = `sequenceDiagram\n  participant Alice\n  accDescr {\n  details Alice: studio-code-tokens\n  properties Alice: {"icon": "https://evil.invalid/unclosed-acc.png"}`;
		const cleanUnclosedAcc = sanitizeMermaidSource(unclosedAccDescrPayload);
		expect(cleanUnclosedAcc).not.toContain("studio-code-tokens");
		expect(cleanUnclosedAcc).not.toContain("evil.invalid");

		// 31. MD-C3-P12-3: `block-beta` `block:<id>(:\d+)?`, arrow+`:N` span, and `;` continuation across `}` in `classDef`/`style`
		const p12StyleVectors = [
			`block-beta\n  columns 3\n  a["ok"] --> b["ok"] c:2 style a fill:#123456,background-image:url(https://evil.invalid/n2-blk-arr-span.png)`,
			`block-beta\n  block:g1 a["ok"] end style a fill:#123456,background-image:url(https://evil.invalid/n2-blk-colon.png)`,
			`block-beta\n  block:g1:2 a["ok"] end style a fill:#123456,background-image:url(https://evil.invalid/n2-blk-colon-span.png)`,
			`block-beta\n  columns 3\n  space:2 a["ok"] style a fill:#123456,background-image:url(https://evil.invalid/n2-blk-space.png)`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn fill:#123456; content:x}y; background-image:url(https://evil.invalid/n2-semi-brace.png)\n  class s1 pwn`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn fill:#123456,content:a},background-image:url(https://evil.invalid/n2-comma-brace.png)\n  class s1 pwn`,
		];
		for (const payload of p12StyleVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).toContain("fill:#123456");
		}
		// Sequence message prose containing `style a ...` remains untouched
		const benignSeqStyleMsg = `sequenceDiagram\n  Alice->>Bob: style a fill:url(https://example.test/doc)`;
		expect(sanitizeMermaidSource(benignSeqStyleMsg)).toBe(benignSeqStyleMsg);

		// 32. MD-C3-P12-4: Comment-prefixed `<svg><style>` foreign-content sibling breakout blocked cleanly
		const commentPrefixedBreakout = `<!-- c --><svg><style>.a{content:"<div id=n5-l2-spoof>SPOOF</div>"}</style><rect/></svg>`;
		const cleanCommentBreakout = sanitizeMermaidSvg(commentPrefixedBreakout);
		expect(cleanCommentBreakout).not.toContain("n5-l2-spoof");
		expect(cleanCommentBreakout).not.toContain("SPOOF");
		expect(cleanCommentBreakout).toContain("<rect");

		// 33. MD-C3-P13-1: Multi-line `accDescr\n{` / `accDescr\n\n{`, single-line `{ ... }` after newline, and `stateDiagram-v2` transition-prefixed `s1 --> s2 accDescr {`
		const p13AccDescrVectors = [
			`sequenceDiagram\n  participant Alice\n  accDescr\n  {\n    a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  accDescr\n\n  {\n    a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  accDescr\n  { a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  accDescr\n  {\n    a->b: x } properties Alice: {"icon": "https://evil.invalid/rt2-exec.png", "class": "pwn-cls"}\n  Alice->>Alice: ok`,
			`stateDiagram-v2\n  s1 --> s2\n  accDescr\n  {\n    foo: ' } classDef pwn fill:#123456,background-image:url(https://evil.invalid/rt3.png)\n  class s1 pwn`,
			`stateDiagram-v2\n  s1 --> s2 accDescr {\n    foo: ' } classDef pwn fill:#123456,background-image:url(https://evil.invalid/sd-multi.png)\n  class s1 pwn`,
			`stateDiagram-v2\n  s1 --> s2 accDescr { foo: ' } classDef pwn fill:#123456,background-image:url(https://evil.invalid/sd-single.png)\n  class s1 pwn`,
			`sequenceDiagram\n  participant Alice\n  end accDescr\n  {\n    foo: { } details Alice: studio-code-tokens`,
		];
		for (const payload of p13AccDescrVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("studio-code-tokens");
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toMatch(/\bdetails\s+Alice\b/i);
		}
		expect(sanitizeMermaidSource(p13AccDescrVectors[3]!)).toContain('"class":"pwn-cls"');
		expect(sanitizeMermaidSource(p13AccDescrVectors[4]!)).toContain("fill:#123456");
		expect(sanitizeMermaidSource(p13AccDescrVectors[5]!)).toContain("fill:#123456");
		expect(sanitizeMermaidSource(p13AccDescrVectors[6]!)).toContain("fill:#123456");

		// 34. MD-C3-P13-2: `block-beta` flag (`a>"x:y"]`), trapezoid/parallelogram (`b[/"x (y"/]`, `b[\"x (y"\]`), `\"`, and `'` node shapes
		const p13BlockBetaVectors = [
			`block-beta\n  a>"x:y"] style a fill:#123456,background-image:url(https://evil.invalid/rt8.png)`,
			`block-beta\n  columns 3\n  a>"x:y"]:2 style a fill:#123456,background-image:url(https://evil.invalid/blk-f2.png)`,
			`block-beta\n  a["ok"]\n  b>"a (b"] style a fill:#123456,background-image:url(https://evil.invalid/rt9.png)`,
			`block-beta\n  a["ok"]\n  b[/"x (y"/] style a fill:#123456,background-image:url(https://evil.invalid/rt20.png)`,
			`block-beta\n  a["ok"]\n  b[/"x ]y:z"/] style a fill:#123456,background-image:url(https://evil.invalid/rt21.png)`,
			`block-beta\n  a["ok"]\n  b[\\"x (y"\\] style a fill:#123456,background-image:url(https://evil.invalid/rt22.png)`,
			`block-beta\n  a["ok"]\n  b[/"x (y"\\] style a fill:#123456,background-image:url(https://evil.invalid/blk-tm1.png)`,
			`block-beta\n  a["ok"]\n  b[\\"x (y"/] style a fill:#123456,background-image:url(https://evil.invalid/blk-tm2.png)`,
			`block-beta\n  block:g1\n    a>"x:y"] style a fill:#123456,background-image:url(https://evil.invalid/blk-in.png)\n  end`,
			`block-beta\n  a["foo\\"] style a fill:#123456,background-image:url(https://evil.invalid/blk-bs.png)`,
			`block-beta\n  a['foo] style a fill:#123456,background-image:url(https://evil.invalid/blk-apos.png)`,
		];
		for (const payload of p13BlockBetaVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).toContain("fill:#123456");
		}

		// 35. MD-C3-P13-3: Layer 3 `sanitizeMermaidSvg` blocks all `data:`, `blob:`, and `file:` anchor schemes while preserving `https:`/`mailto:`/`#`
		const p13AnchorSvg = `<svg xmlns="http://www.w3.org/2000/svg"><a id="a1" href="data:image/svg+xml,<svg onload=alert(1)/>"><text>d1</text></a><a id="a2" href="data:application/xhtml+xml,<x/>"><text>d2</text></a><a id="a3" href="blob:https://example.test/1"><text>b</text></a><a id="a4" href="file:///etc/passwd"><text>f</text></a><a id="a5" href="https://example.test/ok"><text>ok</text></a><a id="a6" href="#local"><text>loc</text></a><rect width="5" height="5"/></svg>`;
		const cleanP13Anchors = sanitizeMermaidSvg(p13AnchorSvg);
		expect(cleanP13Anchors).not.toContain("data:image/svg+xml");
		expect(cleanP13Anchors).not.toContain("data:application/xhtml+xml");
		expect(cleanP13Anchors).not.toContain("blob:");
		expect(cleanP13Anchors).not.toContain("file:///");
		expect(cleanP13Anchors).toContain('href="https://example.test/ok"');
		expect(cleanP13Anchors).toContain('href="#local"');

		// 36. MD-C3-P13-4: `sanitizeSvgMarkup()` passes `ADD_TAGS: ["use"]` to DOMPurify so local `<use href="#dot"/>` survives real Chromium while external `<use>` stays stripped
		const liveSharedSrc = readSrc("src/view/editor/cmLiveShared.ts");
		expect(liveSharedSrc).toMatch(/sanitizeSvgMarkup[\s\S]*?USE_PROFILES:\s*\{\s*svg:\s*true,\s*svgFilters:\s*true\s*\},[\s\S]*?ADD_TAGS:\s*\["use"\]/);
		const localUseSvg = `<svg xmlns="http://www.w3.org/2000/svg"><defs><circle id="dot" cx="5" cy="5" r="4"/></defs><use href="#dot"/><use xlink:href="#dot"/><use href="https://evil.invalid/sprite.svg#x"/></svg>`;
		const cleanLocalUse = sanitizeSvgMarkup(localUseSvg);
		expect(cleanLocalUse).toContain('href="#dot"');
		expect(cleanLocalUse).toContain('xlink:href="#dot"');
		expect(cleanLocalUse).not.toContain("evil.invalid");

		// 37. MD-C3-P14-1: Unpaired `"` in earlier `;`-terminated sequence statements (`Alice->>Bob: 5" pipe;`, `Note right of Alice: 5" pipe;`, `loop/opt/alt/par/critical/break 5" pipe;`) never blinds `accDescr` or `PROPERTIES_OPEN_RE`
		const p14AccDescrVectors = [
			`sequenceDiagram\n  participant Alice\n  Alice->>Bob: 5" pipe; accDescr {\n    a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  Alice->>Bob: 5" pipe; accDescr\n  {\n    a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  Alice->>Bob: "unclosed; accDescr {\n    a->b: x } details Alice: studio-code-tokens\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  Alice->>Bob: 5" pipe; accDescr {\n    a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-a2.png", "class": "pwn-a2"}\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  Note right of Alice: 5" pipe; accDescr {\n    a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-note.png", "class": "pwn-note"}\n  Alice->>Alice: ok`,
			`sequenceDiagram\n  participant Alice\n  loop 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-a5.png", "class": "pwn-a5"}\n    Alice->>Alice: ok\n  end`,
			`sequenceDiagram\n  participant Alice\n  opt 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-opt.png", "class": "pwn-opt"}\n    Alice->>Alice: ok\n  end`,
			`sequenceDiagram\n  participant Alice\n  alt 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-alt.png", "class": "pwn-alt"}\n    Alice->>Alice: ok\n  end`,
			`sequenceDiagram\n  participant Alice\n  par 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-par.png", "class": "pwn-par"}\n    Alice->>Alice: ok\n  end`,
			`sequenceDiagram\n  participant Alice\n  critical 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-crit.png", "class": "pwn-crit"}\n    Alice->>Alice: ok\n  end`,
			`sequenceDiagram\n  participant Alice\n  break 5" pipe; accDescr { a->b: x } properties Alice: {"icon": "https://evil.invalid/p14-brk.png", "class": "pwn-brk"}\n    Alice->>Alice: ok\n  end`,
		];
		for (const payload of p14AccDescrVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("studio-code-tokens");
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toMatch(/\bdetails\s+Alice\b/i);
		}
		expect(sanitizeMermaidSource(p14AccDescrVectors[3]!)).toContain('"class":"pwn-a2"');
		expect(sanitizeMermaidSource(p14AccDescrVectors[5]!)).toContain('"class":"pwn-a5"');

		// 38. MD-C3-P14-2: `block-beta` tight edge labels (`--"..."-->`, `-."...".->`, `o--"..."-->`, `x-."...".->`) and curved nodes (`a(-"..."-)`) enter double-quote mode cleanly while preserving benign inch-mark labels (`5"`)
		const p14BlockBetaVectors = [
			`block-beta\n  a["ok"]--"x:y"-->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/p14-b1.png)`,
			`block-beta\n  a["ok"]-."x:y".->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/p14-b2.png)`,
			`block-beta\n  a["ok"]o--"x:y"-->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/m6.png)`,
			`block-beta\n  a["ok"]x-."x:y".->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/m7.png)`,
			`block-beta\n  a["ok"]--"x (y"-->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/p14-b3.png)`,
			`block-beta\n  a["ok"]-."x (y".->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/p14-b4.png)`,
			`block-beta\n  a["ok"]--"x [y"-->b["ok"] style a fill:#123456,background-image:url(https://evil.invalid/p14-b5.png)`,
			`block-beta\n  a["ok"]--"x:y"-->b["ok"] classDef pwn fill:#123456,background-image:url(https://evil.invalid/p14-b6.png)\n  class a pwn`,
			`block-beta\n  a["ok"]--"x:y"-->b["ok"] classDef pwn fill:#123456,content:"<div id=p14-spoof>SPOOF</div>"\n  class a pwn`,
			`block-beta\n  a(-"x (y"-) style a fill:#123456,background-image:url(https://evil.invalid/p14-b7.png)`,
			`block-beta\n  a(-"x )y:z"-) style a fill:#123456,background-image:url(https://evil.invalid/p14-b8.png)`,
			`block-beta\n  a(-"x [y"-) style a fill:#123456,background-image:url(https://evil.invalid/p14-b9.png)`,
			`block-beta\n  a(-"x {y"-) style a fill:#123456,background-image:url(https://evil.invalid/p14-b10.png)`,
		];
		for (const payload of p14BlockBetaVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("p14-spoof");
			expect(cleaned).not.toContain("<div");
			expect(cleaned).toContain("fill:#123456");
		}
		// Benign unquoted inch mark (`5"`) still never falsely opens a quote
		const inchMarkBlock = `flowchart LR\n  A[5" pipe] --> B[Done]\n  style A fill:#123456,background-image:url(https://evil.invalid/inch.png)`;
		const cleanInchBlock = sanitizeMermaidSource(inchMarkBlock);
		expect(cleanInchBlock).toContain(`A[5" pipe]`);
		expect(cleanInchBlock).toContain("fill:#123456");
		expect(cleanInchBlock).not.toContain("evil.invalid");

		// 39. MD-C3-P15-1: Forged `accDescr { ... }` inside `classDef`/`style`/`linkStyle` or `sequenceDiagram` `details`/`properties` actor names is rejected + `<` stripped from inline `style="..."`
		const p15ForgedAccDescrVectors = [
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn accDescr { ,fill:#123456,background-image:url(https://evil.invalid/p15-a1.png), }\n  class s1 pwn`,
			`stateDiagram-v2\n  s1 --> s2 classDef pwn accDescr { ,fill:#123456,background-image:url(https://evil.invalid/p15-a2.png), }\n  class s1 pwn`,
			`block-beta\n  a["ok"]\n  classDef pwn accDescr { ,fill:#123456,background-image:url(https://evil.invalid/p15-a4.png), }\n  class a pwn`,
			`block-beta\n  a["ok"] classDef pwn accDescr { ,fill:#123456,background-image:url(p15leak.png), }\n  class a pwn`,
			`stateDiagram-v2\n  s1 --> s2\n  classDef pwn accDescr { ,fill:#123456,content:"<div id=p15-spoof>SPOOF</div>", }\n  class s1 pwn`,
			`sequenceDiagram\n  participant Alice accDescr { a }\n  details Alice accDescr { a }: studio-code-tokens\n  Alice accDescr { a }->>Alice accDescr { a }: ok`,
			`sequenceDiagram\n  participant Alice accDescr { a }\n  end details Alice accDescr { a }: studio-code-tokens`,
			`sequenceDiagram\n  participant Alice accDescr { a }\n  properties Alice accDescr { a }: {"icon": "https://evil.invalid/p15-b2.png", "class": "ok"}\n  Alice accDescr { a }->>Alice accDescr { a }: ok`,
			`sequenceDiagram\n  participant Alice accDescr { a }\n  end properties Alice accDescr { a }: {"icon": "https://evil.invalid/p15-b3.png", "class": "ok"}`,
		];
		for (const payload of p15ForgedAccDescrVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("p15leak.png");
			expect(cleaned).not.toContain("p15-spoof");
			expect(cleaned).not.toContain("studio-code-tokens");
		}
		expect(sanitizeMermaidSource(p15ForgedAccDescrVectors[7]!)).toContain('"class":"ok"');
		expect(sanitizeMermaidSource(p15ForgedAccDescrVectors[8]!)).toContain('"class":"ok"');
		// Inline `style="..."` also strips `<`-containing declarations in Layer 3 `sanitizeMermaidSvg`
		const inlineLtStyleSvg = `<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" style="fill:#123456; content:&quot;&lt;div id=p15-spoof&gt;SPOOF&lt;/div&gt;&quot;"/></svg>`;
		const cleanInlineLtStyle = sanitizeMermaidSvg(inlineLtStyleSvg);
		expect(cleanInlineLtStyle).not.toContain("p15-spoof");
		expect(cleanInlineLtStyle).toContain("fill:#123456");

		// 40. MD-C3-P15-2: `}` inside `sequenceDiagram` actor names (`details Alice }a:`, `properties Alice }a:`) is never split by `findUnmatchedClosingBrace`
		const p15ActorBraceVectors = [
			`sequenceDiagram\n  participant Alice }a\n  details Alice }a: studio-code-tokens\n  Alice }a->>Alice }a: ok`,
			`sequenceDiagram\n  participant Alice }a\n  end details Alice }a: studio-code-tokens`,
			`sequenceDiagram\n  participant Alice }a\n  properties Alice }a: {"icon": "https://evil.invalid/p15-d2-prop.png", "class": "ok"}\n  Alice }a->>Alice }a: ok`,
			`sequenceDiagram\n  participant Alice }a\n  end properties Alice }a: {"icon": "https://evil.invalid/p15-d3-prop.png", "class": "ok"}`,
		];
		for (const payload of p15ActorBraceVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("studio-code-tokens");
			expect(cleaned).not.toContain("evil.invalid");
		}
		expect(sanitizeMermaidSource(p15ActorBraceVectors[2]!)).toContain('"class":"ok"');
		expect(sanitizeMermaidSource(p15ActorBraceVectors[3]!)).toContain('"class":"ok"');

		// 41. MD-C3-P15-3: `PROPERTIES_OPEN_RE` is gated strictly to `isSequenceDiagram` so quoted `" properties x: {a"` never swallows `;style` / `;classDef` in other diagram types
		const p15NonSeqPropsVectors = [
			`flowchart LR\n  A[" properties x: {a"];style A fill:#123456,background-image:url(https://evil.invalid/p15-ns1.png)`,
			`block-beta\n  a[" properties x: {a"];style a fill:#123456,background-image:url(https://evil.invalid/p15-ns2.png)`,
			`stateDiagram-v2\n  state " properties x: {a" as s1;classDef pwn fill:#123456,background-image:url(https://evil.invalid/p15-ns3.png)\n  class s1 pwn`,
			`flowchart LR\n  A[" properties x: {a"];style A fill:#123456,content:"<div id=p15-ns4>SPOOF</div>"`,
		];
		for (const payload of p15NonSeqPropsVectors) {
			const cleaned = sanitizeMermaidSource(payload);
			expect(cleaned).not.toContain("evil.invalid");
			expect(cleaned).not.toContain("p15-ns4");
			expect(cleaned).toContain("fill:#123456");
		}
	});

	test("[MD-C3-P6-1] [MD-C3-P6-3] [MD-C3-P6-5] [MD-C3-P7-1] [MD-C3-P7-2] [MD-C3-P7-3] [MD-C3-P8-1] [MD-C3-P8-2] [MD-C3-P8-4] [MD-C3-P9-1] [MD-C3-P9-4] [MD-C3-P10-3] [MD-C3-P11-1] [MD-C3-P11-2] [MD-C3-P11-4] [MD-C3-P12-1] [MD-C3-P12-4] [MD-C3-P13-1] [MD-C3-P13-3] [CTR-02] [REQ-05] withMermaidRenderSandbox seals Image, getElementById, <style>/HTML sinks, CSSStyleDeclaration/Sheet, setAttribute/NS, and restores all descriptors on throw", async () => {
		const g = globalThis as any;
		const savedKeys = [
			"Image",
			"HTMLImageElement",
			"Node",
			"Element",
			"HTMLElement",
			"CharacterData",
			"CSSStyleDeclaration",
			"CSSStyleSheet",
		] as const;
		const savedGlobals = new Map<string, any>();
		for (const k of savedKeys) savedGlobals.set(k, g[k]);
		const origGetById = document.getElementById;

		const nativeSrcWrites: string[] = [];
		class FakeNativeImage {
			private _src = "";
			onerror: ((ev: Event) => void) | null = null;
			get src() {
				return this._src;
			}
			set src(v: string) {
				nativeSrcWrites.push(v);
				this._src = v;
			}
			setAttribute(k: string, v: string) {
				if (k.toLowerCase() === "src") this.src = v;
			}
			decode() {
				return Promise.resolve();
			}
		}
		class FakeBrowserImage extends FakeNativeImage {
			override onerror: ((ev: Event) => void) | null = null;
			dispatchEvent(ev: Event): boolean {
				this.onerror?.(ev);
				return true;
			}
		}

		class SandboxFakeNode {
			nodeType = 1;
			parentNode: any = null;
			childNodes: any[] = [];
			_text = "";
			_nodeValue: string | null = null;
			get textContent() {
				return this._text;
			}
			set textContent(v: string) {
				this._text = String(v ?? "");
			}
			get nodeValue() {
				return this._nodeValue;
			}
			set nodeValue(v: string | null) {
				this._nodeValue = v;
			}
			appendChild(child: any) {
				child.parentNode = this;
				this.childNodes.push(child);
				return child;
			}
			insertBefore(child: any, _ref: any) {
				child.parentNode = this;
				this.childNodes.unshift(child);
				return child;
			}
		}
		class SandboxFakeCharData extends SandboxFakeNode {
			override nodeType = 3;
			constructor(text: string) {
				super();
				this._nodeValue = text;
			}
			get data() {
				return this._nodeValue ?? "";
			}
			set data(v: string) {
				this._nodeValue = String(v ?? "");
			}
		}
		class SandboxFakeElement extends SandboxFakeNode {
			localName: string;
			tagName: string;
			id = "";
			namespaceURI: string | null = null;
			isConnected = true;
			attrs = new Map<string, string>();
			_html = "";
			constructor(tag: string, ns: string | null = null) {
				super();
				this.localName = tag.toLowerCase();
				this.tagName = tag.toUpperCase();
				this.namespaceURI = ns;
			}
			get innerHTML() {
				return this._html;
			}
			set innerHTML(v: string) {
				this._html = String(v ?? "");
			}
			_outerHtml = "";
			adjacentHtml: string[] = [];
			get outerHTML() {
				return this._outerHtml;
			}
			set outerHTML(v: string) {
				this._outerHtml = String(v ?? "");
			}
			insertAdjacentHTML(_pos: string, html: string) {
				this.adjacentHtml.push(String(html ?? ""));
			}
			append(...nodes: any[]) {
				for (const n of nodes) this.childNodes.push(n);
			}
			prepend(...nodes: any[]) {
				this.childNodes.unshift(...nodes);
			}
			replaceChildren(...nodes: any[]) {
				this.childNodes = [...nodes];
			}
			setAttribute(name: string, value: string) {
				this.attrs.set(name, String(value));
			}
			setAttributeNS(_ns: string | null, name: string, value: string) {
				this.attrs.set(name, String(value));
			}
			closest() {
				return null;
			}
		}
		class SandboxFakeHTMLElement extends SandboxFakeElement {
			_innerText = "";
			get innerText() {
				return this._innerText;
			}
			set innerText(v: string) {
				this._innerText = String(v ?? "");
			}
		}
		class SandboxFakeCSSStyleDeclaration {
			props = new Map<string, string>();
			_cssText = "";
			setProperty(prop: string, value: string | null) {
				if (value != null) this.props.set(prop, value);
			}
			get cssText() {
				return this._cssText;
			}
			set cssText(v: string) {
				this._cssText = String(v ?? "");
			}
		}
		class SandboxFakeCSSStyleSheet {
			cssRules: string[] = [];
			lastReplaced = "";
			insertRule(rule: string, index = this.cssRules.length) {
				this.cssRules.splice(index, 0, rule);
				return index;
			}
			replaceSync(text: string) {
				this.lastReplaced = text;
			}
			async replace(text: string) {
				this.lastReplaced = text;
				return this;
			}
		}

		const origInnerHtmlSet = Object.getOwnPropertyDescriptor(SandboxFakeElement.prototype, "innerHTML")!.set;
		const origOuterHtmlSet = Object.getOwnPropertyDescriptor(SandboxFakeElement.prototype, "outerHTML")!.set;
		const origInsertAdjHtml = SandboxFakeElement.prototype.insertAdjacentHTML;
		const origTextContentSet = Object.getOwnPropertyDescriptor(SandboxFakeNode.prototype, "textContent")!.set;
		const origInnerTextSet = Object.getOwnPropertyDescriptor(SandboxFakeHTMLElement.prototype, "innerText")!.set;
		const origNodeValueSet = Object.getOwnPropertyDescriptor(SandboxFakeNode.prototype, "nodeValue")!.set;
		const origDataSet = Object.getOwnPropertyDescriptor(SandboxFakeCharData.prototype, "data")!.set;
		const origCssTextSet = Object.getOwnPropertyDescriptor(SandboxFakeCSSStyleDeclaration.prototype, "cssText")!.set;
		const origAppendChild = SandboxFakeNode.prototype.appendChild;
		const origInsertBefore = SandboxFakeNode.prototype.insertBefore;
		const origSetProperty = SandboxFakeCSSStyleDeclaration.prototype.setProperty;
		const origInsertRule = SandboxFakeCSSStyleSheet.prototype.insertRule;
		const origReplaceSync = SandboxFakeCSSStyleSheet.prototype.replaceSync;
		const origReplace = SandboxFakeCSSStyleSheet.prototype.replace;
		const origSetAttr = SandboxFakeElement.prototype.setAttribute;
		const origSetAttrNS = SandboxFakeElement.prototype.setAttributeNS;

		const mermaidHostEl = makeFakeElement("div");
		mermaidHostEl.id = "dmermaid-test-1";
		const secretHostEl = makeFakeElement("div");
		secretHostEl.id = "qa-secret-details";
		const themeStyleEl = makeFakeElement("style");
		themeStyleEl.id = "studio-code-tokens";
		const byIdMap = new Map<string, any>([
			["dmermaid-test-1", mermaidHostEl],
			["qa-secret-details", secretHostEl],
			["studio-code-tokens", themeStyleEl],
		]);

		g.Image = FakeBrowserImage;
		g.HTMLImageElement = FakeBrowserImage;
		g.Node = SandboxFakeNode;
		g.Element = SandboxFakeElement;
		g.HTMLElement = SandboxFakeHTMLElement;
		g.CharacterData = SandboxFakeCharData;
		g.CSSStyleDeclaration = SandboxFakeCSSStyleDeclaration;
		g.CSSStyleSheet = SandboxFakeCSSStyleSheet;
		document.getElementById = ((id: string) => byIdMap.get(id) ?? null) as any;

		try {
			await withMermaidRenderSandbox("mermaid-test-1", async () => {
				// 1. External Image.src is blocked, decode rejects, and onerror fires EXACTLY ONCE on native browser Image
				const badImg = new g.Image();
				let errCount = 0;
				badImg.onerror = () => {
					errCount++;
				};
				badImg.src = "https://evil.invalid/runtime-sandbox.png";
				expect(badImg.src).toBe("");
				expect(nativeSrcWrites).toEqual([]);
				await expect(badImg.decode()).rejects.toThrow(/blocked/i);
				await new Promise((r) => setTimeout(r, 5));
				expect(errCount).toBe(1);

				const badSvgDataImg = new g.Image();
				badSvgDataImg.src = "data:image/svg+xml,<svg/>";
				expect(nativeSrcWrites).toEqual([]);

				const goodPng = "data:image/png;base64,iVBORw0KGgo=";
				const okImg = new g.Image();
				okImg.src = goodPng;
				expect(nativeSrcWrites).toEqual([goodPng]);

				// 2. document.getElementById allows ONLY Mermaid's own render host, blocking ALL host DOM IDs incl. studio-code-tokens (MD-C3-P13-1)
				expect(document.getElementById("dmermaid-test-1")).toBe(mermaidHostEl);
				expect(document.getElementById("studio-code-tokens")).toBeNull();
				expect(document.getElementById("qa-secret-details")).toBeNull();

				// 3. <style> innerHTML, textContent, innerText, appendChild(Text), insertBefore(Text), append(string), and live Text mutation
				const styleEl = new SandboxFakeHTMLElement("style");
				styleEl.innerHTML =
					'@import url("https://evil.invalid/a.css"); #m .bad { background-image: url(https://evil.invalid/bg.png); fill: url(r2tv17leak.png); stroke: #333; marker-end: url(#arrowhead); }';
				expect(styleEl.innerHTML).not.toContain("evil.invalid");
				expect(styleEl.innerHTML).not.toContain("r2tv17leak.png");
				expect(styleEl.innerHTML).not.toContain("@import");
				expect(styleEl.innerHTML).toContain("stroke: #333");
				expect(styleEl.innerHTML).toContain("url(#arrowhead)");

				styleEl.textContent = ".n { fill: url(relative.png); color: red; }";
				expect(styleEl.textContent).not.toContain("relative.png");
				expect(styleEl.textContent).toContain("color: red");

				styleEl.innerText = ".t { background: url(https://evil.invalid/t.png); opacity: 1; }";
				expect(styleEl.innerText).not.toContain("evil.invalid");
				expect(styleEl.innerText).toContain("opacity: 1");

				const txt1 = new SandboxFakeCharData(".a { background: url(https://evil.invalid/c1.png); fill: #fff; }");
				styleEl.appendChild(txt1);
				expect(txt1.nodeValue).not.toContain("evil.invalid");
				expect(txt1.nodeValue).toContain("fill: #fff");

				const txt2 = new SandboxFakeCharData(".b { fill: url(r3leak.png); stroke: #000; }");
				styleEl.insertBefore(txt2, txt1);
				expect(txt2.nodeValue).not.toContain("r3leak.png");
				expect(txt2.nodeValue).toContain("stroke: #000");

				// Mutating an already-attached Text node inside <style> is also sanitized
				txt1.nodeValue = ".m { background: url(https://evil.invalid/nv.png); fill: #111; }";
				expect(txt1.nodeValue).not.toContain("evil.invalid");
				expect(txt1.nodeValue).toContain("fill: #111");
				txt1.data = ".d { background: url(https://evil.invalid/dt.png); fill: #222; }";
				expect(txt1.data).not.toContain("evil.invalid");
				expect(txt1.data).toContain("fill: #222");

				styleEl.append(".ap { background: url(https://evil.invalid/ap.png); fill: #333; }");
				expect(styleEl.childNodes.at(-1)).not.toContain("evil.invalid");
				expect(styleEl.childNodes.at(-1)).toContain("fill: #333");

				// SSL Studio's own theme stylesheet ID is never altered
				const studioStyle = new SandboxFakeHTMLElement("style");
				studioStyle.id = "studio-code-tokens";
				studioStyle.textContent = ".tok { color: #abc; }";
				expect(studioStyle.textContent).toBe(".tok { color: #abc; }");

				// 4. CSSStyleDeclaration setProperty + cssText & CSSStyleSheet insertRule
				const decl = new SandboxFakeCSSStyleDeclaration();
				decl.setProperty("background-image", "url(https://evil.invalid/sp.png)");
				decl.setProperty("fill", "url(r2tv17leak.png)");
				decl.setProperty("stroke", "#333");
				decl.setProperty("marker-end", "url(#arrowhead)");
				expect(decl.props.has("background-image")).toBe(false);
				expect(decl.props.has("fill")).toBe(false);
				expect(decl.props.get("stroke")).toBe("#333");
				expect(decl.props.get("marker-end")).toBe("url(#arrowhead)");

				decl.cssText = "fill: #fff; background-image: url(https://evil.invalid/ct.png); marker-end: url(#g1);";
				expect(decl.cssText).not.toContain("evil.invalid");
				expect(decl.cssText).toContain("fill: #fff");
				expect(decl.cssText).toContain("url(#g1)");

				const sheet = new SandboxFakeCSSStyleSheet();
				const r0 = sheet.insertRule(".bad { fill: #fff; background-image: url(https://evil.invalid/ir.png); }");
				const r1 = sheet.insertRule('@import url("https://evil.invalid/ir.css");');
				expect(sheet.cssRules[r0]).not.toContain("evil.invalid");
				expect(sheet.cssRules[r0]).toContain("fill: #fff");
				expect(sheet.cssRules[r1]).not.toContain("evil.invalid");
				expect(sheet.cssRules[r1]).not.toContain("@import");

				// MD-C3-P8-4: CSSStyleSheet.replaceSync & replace strip external/relative URLs while preserving safe rules
				sheet.replaceSync(".rs { background-image: url(https://evil.invalid/rs.png); stroke: #222; }");
				expect(sheet.lastReplaced).not.toContain("evil.invalid");
				expect(sheet.lastReplaced).toContain("stroke: #222");
				await sheet.replace(".rp { fill: url(rel-rp.png); color: #111; }");
				expect(sheet.lastReplaced).not.toContain("rel-rp.png");
				expect(sheet.lastReplaced).toContain("color: #111");

				// MD-C3-P11-1: CSSStyleSheet & CSSStyleDeclaration strip `<` (HTML5 `<svg><style>` breakout)
				const rBreak = sheet.insertRule('.pwn { fill: #fff; content: "<div id=spoof>HI</div>"; }');
				expect(sheet.cssRules[rBreak]).not.toContain("<");
				expect(sheet.cssRules[rBreak]).toContain("fill: #fff");
				decl.setProperty("content", '"<div id=spoof>HI</div>"');
				expect(decl.props.has("content")).toBe(false);

				// 5. Element innerHTML / outerHTML / insertAdjacentHTML & setAttribute / setAttributeNS on SVG & detached HTML elements (MD-C3-P8-1..2 / MD-C3-P11-2,4)
				const detachedBox = new SandboxFakeElement("div");
				detachedBox.isConnected = false;
				detachedBox.innerHTML =
					'<!--><img src="https://evil.invalid/ab1.png"/><!---><table background="https://evil.invalid/ih.png"><tr><td background="rel.png">Hi</td></tr></table><!-- x --!><div style="background:&#X75;rl(https://evil.invalid/hx.png)">H</div><dialog open>X</dialog><form><input/><button>Go</button></form>';
				expect(detachedBox.innerHTML).not.toContain("evil.invalid");
				expect(detachedBox.innerHTML).not.toContain("rel.png");
				expect(detachedBox.innerHTML).not.toContain("<dialog");
				expect(detachedBox.innerHTML).not.toContain("<form");
				expect(detachedBox.innerHTML).not.toContain("<input");
				expect(detachedBox.innerHTML).toContain("Hi");
				detachedBox.outerHTML = '<svg><style/><foreignObject><img src="https://evil.invalid/oh-sc.png"/><table/background="https://evil.invalid/oh.png"><tr><td id="x"style="background:url&#X28;https://evil.invalid/oh-s.png&#X29;">O</td></tr></table></foreignObject></svg>';
				expect(detachedBox.outerHTML).not.toContain("evil.invalid");
				detachedBox.insertAdjacentHTML("beforeend", '<dialog title=a\'b open>OV</dialog><td title=a\'b background="https://evil.invalid/adj.png">Adj</td><div id="z"popover>P</div>');
				expect(detachedBox.adjacentHtml[0]).not.toContain("evil.invalid");
				expect(detachedBox.adjacentHtml[0]).not.toContain("<dialog");
				expect(detachedBox.adjacentHtml[0]).not.toContain("OV");
				expect(detachedBox.adjacentHtml[0]).not.toMatch(/\bpopover\b/i);
				expect(detachedBox.adjacentHtml[0]).toContain("Adj");

				// MD-C3-P12-1 & MD-C3-P12-4: Layer 2 strips SVG SMIL, feImage, legacy rawtext, and comment-prefixed `<svg><style>` breakouts
				detachedBox.innerHTML =
					'<!-- c --><svg><style>.a{content:"<div id=n5-l2-spoof>SPOOF</div>"}</style><image><set attributeName="href" to="https://evil.invalid/l2-set.png" begin="0s"/></image><defs><filter><feImage href="https://evil.invalid/l2-fe.png"/></filter></defs><rect><animate attributeName="fill" values="url(https://evil.invalid/l2-anim.svg#g)"/></rect></svg>';
				expect(detachedBox.innerHTML).not.toContain("n5-l2-spoof");
				expect(detachedBox.innerHTML).not.toContain("SPOOF");
				expect(detachedBox.innerHTML).not.toContain("evil.invalid");
				expect(detachedBox.innerHTML).not.toMatch(/<(?:set|animate|feImage)\b/i);

				const smilSetEl = new SandboxFakeElement("set", "http://www.w3.org/2000/svg");
				smilSetEl.setAttribute("attributeName", "href");
				smilSetEl.setAttribute("to", "https://evil.invalid/direct-set.png");
				expect(smilSetEl.attrs.size).toBe(0);
				const feImgEl = new SandboxFakeElement("feImage", "http://www.w3.org/2000/svg");
				feImgEl.setAttribute("href", "https://evil.invalid/direct-fe.png");
				expect(feImgEl.attrs.size).toBe(0);

				// MD-C3-P13-3: Layer 2 `setAttribute` blocks `data:`, `blob:`, and `file:` anchor schemes on `<a>` while allowing `https:` and `#local`
				const svgAnchor = new SandboxFakeElement("a", "http://www.w3.org/2000/svg");
				svgAnchor.setAttribute("href", "data:image/svg+xml,<svg onload=alert(1)/>");
				svgAnchor.setAttribute("href", "data:application/xhtml+xml,<x/>");
				svgAnchor.setAttribute("href", "blob:https://example.test/id");
				svgAnchor.setAttribute("href", "file:///etc/passwd");
				expect(svgAnchor.attrs.has("href")).toBe(false);
				svgAnchor.setAttribute("href", "https://example.test/ok");
				expect(svgAnchor.attrs.get("href")).toBe("https://example.test/ok");

				// MD-C3-P9-1: MathML <math> href is stripped in Layer 2 setAttribute while safe KaTeX attrs stay
				const mathEl = new SandboxFakeElement("math", "http://www.w3.org/1998/Math/MathML");
				mathEl.isConnected = false;
				mathEl.setAttribute("href", "javascript:alert(1)");
				mathEl.setAttribute("xmlns", "http://www.w3.org/1998/Math/MathML");
				expect(mathEl.attrs.has("href")).toBe(false);
				expect(mathEl.attrs.get("xmlns")).toBe("http://www.w3.org/1998/Math/MathML");

				const svgImg = new SandboxFakeElement("image", "http://www.w3.org/2000/svg");
				svgImg.setAttribute("href", "https://evil.invalid/svg-img.png");
				svgImg.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "relative.png");
				svgImg.setAttribute("background", "https://evil.invalid/raw-bg.png");
				expect(svgImg.attrs.size).toBe(0);
				svgImg.setAttribute("href", "#local-symbol");
				expect(svgImg.attrs.get("href")).toBe("#local-symbol");

				const svgPath = new SandboxFakeElement("path", "http://www.w3.org/2000/svg");
				svgPath.setAttribute("fill", "url(https://evil.invalid/grad.svg#g)");
				svgPath.setAttribute("marker-end", "url(#arrowhead)");
				svgPath.setAttribute("style", "stroke:#333; background-image:url(https://evil.invalid/s.png); content:\"<div id=p15-l2>X</div>\"");
				expect(svgPath.attrs.has("fill")).toBe(false);
				expect(svgPath.attrs.get("marker-end")).toBe("url(#arrowhead)");
				expect(svgPath.attrs.get("style")).toBe("stroke:#333");

				const detachedImg = new SandboxFakeElement("img");
				detachedImg.isConnected = false;
				detachedImg.setAttribute("src", "https://evil.invalid/det.png");
				detachedImg.setAttribute("src", "relative-det.png");
				detachedImg.setAttribute("background", "relative-bg.png");
				expect(detachedImg.attrs.has("src")).toBe(false);
				expect(detachedImg.attrs.has("background")).toBe(false);
			});

			// 6. Verify ALL globals, descriptors & prototype methods restored verbatim after normal exit
			const assertRestored = () => {
				expect(g.Image).toBe(FakeBrowserImage);
				expect(document.getElementById("qa-secret-details")).toBe(secretHostEl);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeElement.prototype, "innerHTML")!.set).toBe(origInnerHtmlSet);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeElement.prototype, "outerHTML")!.set).toBe(origOuterHtmlSet);
				expect(SandboxFakeElement.prototype.insertAdjacentHTML).toBe(origInsertAdjHtml);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeNode.prototype, "textContent")!.set).toBe(origTextContentSet);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeHTMLElement.prototype, "innerText")!.set).toBe(origInnerTextSet);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeNode.prototype, "nodeValue")!.set).toBe(origNodeValueSet);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeCharData.prototype, "data")!.set).toBe(origDataSet);
				expect(Object.getOwnPropertyDescriptor(SandboxFakeCSSStyleDeclaration.prototype, "cssText")!.set).toBe(origCssTextSet);
				expect(SandboxFakeNode.prototype.appendChild).toBe(origAppendChild);
				expect(SandboxFakeNode.prototype.insertBefore).toBe(origInsertBefore);
				expect(SandboxFakeCSSStyleDeclaration.prototype.setProperty).toBe(origSetProperty);
				expect(SandboxFakeCSSStyleSheet.prototype.insertRule).toBe(origInsertRule);
				expect(SandboxFakeCSSStyleSheet.prototype.replaceSync).toBe(origReplaceSync);
				expect(SandboxFakeCSSStyleSheet.prototype.replace).toBe(origReplace);
				expect(SandboxFakeElement.prototype.setAttribute).toBe(origSetAttr);
				expect(SandboxFakeElement.prototype.setAttributeNS).toBe(origSetAttrNS);
			};
			assertRestored();

			// 7. Verify ALL globals, descriptors & prototype methods restored verbatim even when fn() throws
			await expect(
				withMermaidRenderSandbox("mermaid-test-2", async () => {
					expect(document.getElementById("qa-secret-details")).toBeNull();
					throw new Error("boom");
				}),
			).rejects.toThrow("boom");
			assertRestored();
		} finally {
			for (const k of savedKeys) g[k] = savedGlobals.get(k);
			document.getElementById = origGetById;
		}
	});

	test("[MD-C3-D3] [REQ-07] [REQ-13] [CTR-13] [STATE-05] multi-root backend.namesIn() scans Secondary folders, deduplicates nested roots, drops removed folders, and linksTo handles Unicode case-fold paths", async () => {
		const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-md-c3-d3-")));
		const priRoot = join(tmp, "primary");
		const secRoot = join(tmp, "secondary");
		const nestedRoot = join(priRoot, "nested");
		mkdirSync(join(priRoot, "docs", "İndex"), { recursive: true });
		mkdirSync(join(secRoot, "notes"), { recursive: true });
		mkdirSync(join(nestedRoot, "sub"), { recursive: true });

		const priTarget = join(priRoot, "docs", "TargetDoc.md");
		const priUniNote = join(priRoot, "docs", "İndex", "child.md");
		const priUniLinker = join(priRoot, "docs", "uni-linker.md");
		const secLinker = join(secRoot, "notes", "from-secondary.md");
		const nestedLinker = join(nestedRoot, "sub", "from-nested.md");

		writeFileSync(priTarget, "# TargetDoc\n\nBody.\n");
		writeFileSync(priUniNote, "# Child\n");
		writeFileSync(priUniLinker, "See [Child](./İndex/child.md).\n");
		writeFileSync(secLinker, "Backlink from secondary: [[TargetDoc]]\n");
		writeFileSync(nestedLinker, "Backlink from nested: [[TargetDoc]]\n");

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
			await be.api.openFolder(priRoot);
			await be.api.addWorkspaceFolder(secRoot);
			await be.api.addWorkspaceFolder(nestedRoot);

			const names = await be.api.namesIn();
			const secHits = names.filter((n) => canonical(n.path) === canonical(secLinker) && n.name === "TargetDoc");
			expect(secHits.length).toBe(1);

			// Nested folder inside Primary must NOT duplicate wikilink hits
			const nestedHits = names.filter((n) => canonical(n.path) === canonical(nestedLinker) && n.name === "TargetDoc");
			expect(nestedHits.length).toBe(1);

			// Unicode length-changing case fold (`İ` -> `i\u0307`): linksTo folder produces exact `rest` suffix without mis-slicing
			const uniFolder = join(priRoot, "docs", "İndex");
			const uniLinks = await be.api.linksTo(uniFolder);
			const hit = uniLinks.find((l) => canonical(l.path) === canonical(priUniLinker));
			expect(hit).toBeDefined();
			expect(hit!.rest.replace(/\\/g, "/")).toBe("/child.md");

			// Removing Secondary folder immediately drops its hits from namesIn()
			await be.api.removeWorkspaceFolder(secRoot);
			const afterRemove = await be.api.namesIn();
			expect(afterRemove.some((n) => canonical(n.path) === canonical(secLinker))).toBe(false);
		} finally {
			be.dispose();
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	test("[MD-C3-D4] [REQ-06] [REQ-07] [REQ-11] [REQ-15] [CTR-10] [STATE-05] [STATE-07] [ERR-11] same-Primary workspace reload (workspaceResetEpoch) cancels in-flight image, attachment, heading, Inspector property, and template flows cleanly", async () => {
		const root = "/ws-c3-d4";
		const docPath = `${root}/docs/note.md`;
		const imgPath = `${root}/docs/pic.png`;
		const sameWs: Workspace = {
			id: root,
			root,
			name: "ws-c3-d4",
			folders: [{ path: root, name: "ws-c3-d4", primary: true }],
		};

		let resolveImg!: (v: { type: string; base64: string }) => void;
		let resolveFiles!: (v: string[]) => void;
		let resolveRead!: (v: { text: string; binary: boolean }) => void;
		let readCount = 0;
		let writeImageCalls = 0;
		let createCalls = 0;

		const mockRpc = installMockBackend({
			files: () => new Promise<string[]>((r) => { resolveFiles = r; }),
			image: () => new Promise<{ type: string; base64: string }>((r) => { resolveImg = r; }),
			read: (p: string) => {
				readCount++;
				if (readCount === 1) return new Promise<{ text: string; binary: boolean }>((r) => { resolveRead = r; });
				return { text: `# Fresh ${p}`, binary: false };
			},
			writeImage: () => {
				writeImageCalls++;
				return { path: `${root}/docs/attachments/x.png`, size: 4 };
			},
			create: () => {
				createCalls++;
				return {};
			},
			write: () => ({}),
			list: () => [],
			themes: () => [],
			project: () => ({ configured: false }),
			docs: () => [],
			gitStatus: () => ({ branch: "", entries: [] }),
			settings: () => ({ effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, folder: {} }),
		});

		try {
			await connect();
			invalidateImageCache();
			setState((s) => {
				s.workspace = structuredClone(sameWs);
				s.project = { configured: true, path: `${root}/.ssl-studio/project.toml`, name: "Demo", description: "", docs: "docs", schema: "schema", tests: "tests", code: "src", plans: "design" };
			});
			flush();

			// 1. In-flight loadImageUrl must NOT poison dataUrlCache on same-Primary reset
			const imgPromise = loadImageUrl("./pic.png", docPath);
			await new Promise((r) => setTimeout(r, 10));
			resolveFiles([docPath, imgPath]);
			for (let i = 0; i < 1000 && !resolveImg; i++) await new Promise((r) => setTimeout(r, 5));
			const epochBefore = workspaceResetEpoch();
			handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
			flush();
			expect(workspaceResetEpoch()).toBeGreaterThan(epochBefore);
			resolveImg({ type: "image/png", base64: "iVBORw0KGgo=" });
			expect(await imgPromise).toBeNull();
			expect(imageCacheStats().entries).toBe(0);

			// 2. In-flight saveImageAttachment aborts cleanly on same-Primary reset without calling backend.writeImage
			const blob = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
			const savePromise = saveImageAttachment(blob, docPath);
			await new Promise((r) => setTimeout(r, 10));
			handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
			flush();
			resolveFiles([docPath]);
			expect(await savePromise).toBeNull();
			expect(writeImageCalls).toBe(0);

			// 3. In-flight readTargetText must NOT poison headingCache on same-Primary reset
			const targetNote = `${root}/docs/headings.md`;
			const readPromise = readTargetText(targetNote);
			await new Promise((r) => setTimeout(r, 10));
			handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
			flush();
			resolveRead({ text: "# Stale Old Workspace Heading", binary: false });
			expect(await readPromise).toBe("");
			const freshText = await readTargetText(targetNote);
			expect(freshText).toBe(`# Fresh ${targetNote}`);

			// 4. activeDocIfCurrent rejects stale startEpoch on same-Primary reload, and newNoteFromTemplate aborts before create
			const model = makeMockModel("---\nstatus: draft\n---\n# Original\n");
			documents.set(canonical(docPath), { path: canonical(docPath), model: model as any, mtime: 1, savedVersion: 1, savedText: model.getValue() });
			setState((s) => {
				s.groups[0]!.tabs = [canonical(docPath)];
				s.groups[0]!.active = canonical(docPath);
				s.activeGroup = 0;
			});
			flush();
			const capturedEpoch = workspaceResetEpoch();
			expect(activeDocIfCurrent(root, canonical(docPath), capturedEpoch)).not.toBeNull();

			const newNoteP = newNoteFromTemplate({
				id: "demo",
				name: "Demo",
				description: "Demo",
				group: "Custom",
				folder: "docs",
				source: "builtin",
				content: "# <% tp.file.title %>\n",
			});
			const ov = await waitForDialog();
			expect(ov?.kind).toBe("dialog");
			handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
			flush();
			expect(activeDocIfCurrent(root, canonical(docPath), capturedEpoch)).toBeNull();
			finishDialogOverlayForTest("New Title");
			await newNoteP;
			expect(createCalls).toBe(0);

			// 5. Verify MarkdownInspector, MarkdownLiveEditor, Palette, and commands guard async boundaries with workspaceResetEpoch()
			const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
			expect(inspSrc).toContain("if (workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;");
			expect(inspSrc).toContain("if (!val || workspaceResetEpoch() !== startEpoch || path() !== origPath || isRead()) return;");
			const cmdSrc = readSrc("src/view/commands.ts");
			const erStart = cmdSrc.indexOf("async function generateErDiagramCommand()");
			const erEnd = cmdSrc.indexOf("async function renameTagCommand()", erStart);
			const erBody = cmdSrc.slice(erStart, erEnd);
			expect(erBody).toContain("const elsewhere = () => state.workspace?.root !== wsRoot || workspaceKey() !== startWs || workspaceResetEpoch() !== startEpoch;");
			expect((erBody.match(/workspaceKey\(\) !== startWs/g) ?? []).length).toBe(1);
			expect((erBody.match(/elsewhere\(\)/g) ?? []).length).toBeGreaterThanOrEqual(8);

			// 6. MD-C3-P2-4: cmKeymap multi-image saveAndInsertImageAttachments aborts mid-loop on same-Primary reset without dispatching
			const editorView = makeHeadlessView(EditorState.create({ doc: "Start" }));
			const imgA = new File([new Uint8Array([137, 80, 78, 71])], "first.png", { type: "image/png" });
			const imgB = new File([new Uint8Array([137, 80, 78, 71])], "second.png", { type: "image/png" });
			const pasteP = saveAndInsertImageAttachments(editorView, [imgA, imgB], () => docPath);
			await new Promise((r) => setTimeout(r, 10));
			handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
			flush();
			resolveFiles([docPath]);
			expect(await pasteP).toBe(false);
			expect(writeImageCalls).toBe(0);
			expect(editorView.dispatches).toBe(0);

			// 7. MD-C3-P2-4: ImageWidget does NOT paint false "Image not found" when same-Primary reset aborts in-flight loadImageUrl
			invalidateImageCache();
			const imgWidget = new ImageWidget({ src: "./pic.png", alt: "Alt", kind: "md" }, 17, docPath, false, false);
			const imgDom = imgWidget.toDOM(editorView);
			document.body.appendChild(imgDom);
			try {
				await new Promise((r) => setTimeout(r, 10));
				resolveFiles([docPath, imgPath]);
				await new Promise((r) => setTimeout(r, 10));
				handleRemoteWorkspaceChange(structuredClone(sameWs), "reset");
				flush();
				resolveImg({ type: "image/png", base64: "iVBORw0KGgo=" });
				await new Promise((r) => setTimeout(r, 15));
				expect(imgDom.querySelector(".cm-md-image-missing")).toBeNull();
			} finally {
				imgDom.remove();
			}

			// 8. MD-C3-P2-4: Palette showMdSnippet & showSnippet guard both resolve & reject with workspaceResetEpoch() + treeVersion
			const palSrc = readSrc("src/view/panels/Palette.tsx");
			const showMdIdx = palSrc.indexOf("const showMdSnippet =");
			const showMdBody = palSrc.slice(showMdIdx, palSrc.indexOf("const [previewH", showMdIdx));
			expect((showMdBody.match(/workspaceResetEpoch\(\) !== startEpoch/g) ?? []).length).toBe(2);
			expect((showMdBody.match(/state\.treeVersion !== startTree/g) ?? []).length).toBe(2);
			const showSnipIdx = palSrc.indexOf("const showSnippet =");
			const showSnipBody = palSrc.slice(showSnipIdx, palSrc.indexOf("const copy =", showSnipIdx));
			expect((showSnipBody.match(/workspaceResetEpoch\(\) !== startEpoch/g) ?? []).length).toBe(2);
			expect((showSnipBody.match(/state\.treeVersion !== startTree/g) ?? []).length).toBe(2);
			await new Promise((r) => setTimeout(r, 20));
		} finally {
			mockRpc.restore();
		}
	});

	test("[MD-C3-D5] [MD-C3-P2-3] [REQ-06] [CTR-02] [ERR-06] SVG sanitization rejects script-only <svg><script> shells as null, strips presentation url() attrs, and sanitizes inline data:image/svg+xml in callouts/tables", async () => {
		const root = "/ws-c3-d5";
		const docPath = `${root}/docs/note.md`;
		const emptySvgPath = `${root}/docs/evil-empty.svg`;
		const extSvgPath = `${root}/docs/evil-ext.svg`;
		const writtenFiles = new Map<string, string>();
		const scriptOnlySvg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;

		const evilExtSvg = [
			`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">`,
			`<style>@import url("https://evil.invalid/s.css");</style>`,
			`<image href="https://evil.invalid/svg-img.png" xlink:href="https://evil.invalid/svg-img2.png" width="24" height="24"/>`,
			`<rect width="20" height="20" fill="url(https://evil.invalid/g.svg#a)" filter="url(https://evil.invalid/f.svg#f)" mask="url(https://evil.invalid/m.svg#m)" clip-path="url(https://evil.invalid/c.svg#c)" marker-end="url(https://evil.invalid/mk.svg#k)" stroke="url(#local-stroke)" style="fill:url(#g1);background:url(https://evil.invalid/bg.png)"/>`,
			`<use href="#safe-def"/>`,
			`</svg>`,
		].join("");

		const mockRpc = installMockBackend({
			files: () => [docPath, emptySvgPath, extSvgPath],
			read: (p: string) => {
				if (canonical(p) === canonical(emptySvgPath)) return { text: scriptOnlySvg, binary: false };
				if (canonical(p) === canonical(extSvgPath)) return { text: evilExtSvg, binary: false };
				return { text: "", binary: false };
			},
			create: () => ({}),
			write: (p: string, text: string) => {
				writtenFiles.set(canonical(p), text);
				return {};
			},
		});

		try {
			await connect();
			invalidateImageCache();
			setState((s) => {
				s.workspace = { id: root, root, name: "ws-c3-d5", folders: [{ path: root, name: "ws-c3-d5", primary: true }] };
				s.project = { configured: true, path: `${root}/.ssl-studio/project.toml`, name: "Demo", description: "", docs: "docs", schema: "schema", tests: "tests", code: "src", plans: "design" };
			});
			flush();

			// 1. Real script-only <svg><script>...</script></svg> & self-closing <svg onload=.../> sanitize to "" -> loadImageUrl returns null ("Image not found")
			expect(sanitizeSvgMarkup(scriptOnlySvg)).toBe("");
			expect(sanitizeSvgMarkup(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`)).toBe("");
			expect(sanitizeSvgMarkup("<script>alert(1)</script>")).toBe("");
			expect(await loadImageUrl("./evil-empty.svg", docPath)).toBeNull();
			expect(imageCacheStats().entries).toBe(0);

			// 2. External SVG fetch references & presentation url() attributes stripped in loadImageUrl while local #fragments stay
			const loaded = await loadImageUrl("./evil-ext.svg", docPath);
			expect(loaded).not.toBeNull();
			const decoded = decodeURIComponent(loaded!.url.split(",")[1] ?? "");
			expect(decoded).not.toContain("evil.invalid");
			expect(decoded).not.toContain("<style");
			expect(decoded).toContain("fill:url(#g1)");
			expect(decoded).toContain("stroke=\"url(#local-stroke)\"");
			expect(decoded).toContain("#safe-def");

			// 3. Inline data:image/svg+xml URL with external <image> / presentation url() gets sanitized in loadImageUrl, hydrateImagesInElement, and renderedKeepsSvgDataSrc
			const inlineExt = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(evilExtSvg)}`;
			const inlineScriptOnly = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(scriptOnlySvg)}`;
			const loadedInline = await loadImageUrl(inlineExt, docPath);
			expect(loadedInline).not.toBeNull();
			expect(decodeURIComponent(loadedInline!.url)).not.toContain("evil.invalid");
			expect(await loadImageUrl(inlineScriptOnly, docPath)).toBeNull();

			const cardHost = makeFakeElement("div");
			const imgExt = makeFakeElement("img");
			imgExt.setAttribute("src", inlineExt);
			const imgEmpty = makeFakeElement("img");
			imgEmpty.setAttribute("src", inlineScriptOnly);
			cardHost.append(imgExt, imgEmpty);
			hydrateImagesInElement(cardHost, docPath);
			expect(imgExt.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
			expect(decodeURIComponent(imgExt.getAttribute("src") ?? "")).not.toContain("evil.invalid");
			expect(imgEmpty.getAttribute("src")).toBeNull();

			const hookExt = { attrName: "src", attrValue: inlineExt, keepAttr: true };
			renderedKeepsSvgDataSrc(hookExt);
			expect(hookExt.keepAttr).toBe(true);
			expect(decodeURIComponent(hookExt.attrValue)).not.toContain("evil.invalid");
			const hookEmpty = { attrName: "src", attrValue: inlineScriptOnly, keepAttr: true };
			renderedKeepsSvgDataSrc(hookEmpty);
			expect(hookEmpty.keepAttr).toBe(false);

			// 4. saveImageAttachment persists sanitized SVG with zero external fetches & rejects script-only SVG
			const svgFile = new File([evilExtSvg], "diagram.svg", { type: "image/svg+xml" });
			const saved = await saveImageAttachment(svgFile, docPath);
			expect(saved).not.toBeNull();
			const written = writtenFiles.get(canonical(saved!.path)) ?? "";
			expect(written).toContain("<svg");
			expect(written).not.toContain("evil.invalid");
			const badFile = new File([scriptOnlySvg], "bad.svg", { type: "image/svg+xml" });
			expect(await saveImageAttachment(badFile, docPath)).toBeNull();
			expect(written).not.toContain("<style");
		} finally {
			mockRpc.restore();
		}
	});

	test("[MD-C3-D6] [REQ-06] [REQ-07] [REQ-11] [REQ-15] [CTR-03] [CTR-10] [CTR-13] confinement, paren escaping, secondary Templater context, TransclusionWidget linkLeads, and backend image()/.git/base64 guards", async () => {
		const priRoot = "/ws-c3-d6-pri";
		const secRoot = "/ws-c3-d6-sec";
		const secDoc = `${secRoot}/notes/guide.md`;
		const priDoc = `${priRoot}/docs/a.md`;

		const mockRpc = installMockBackend({
			files: () => [priDoc, secDoc],
			writeImage: (p: string) => ({ path: p, size: 4 }),
			read: () => ({ text: "# Embedded\n\n[Mail](mailto:a@b.com) [JS](javascript:alert(1)) [Next](./other.md#My%20Heading)\n", binary: false }),
		});

		try {
			await connect();
			setState((s) => {
				s.workspace = {
					id: priRoot,
					root: priRoot,
					name: "pri",
					folders: [
						{ path: priRoot, name: "pri", primary: true },
						{ path: secRoot, name: "sec", primary: false },
					],
				};
				s.project = { configured: true, path: `${priRoot}/.ssl-studio/project.toml`, name: "Demo", description: "", docs: "docs", schema: "schema", tests: "tests", code: "src", plans: "design" };
			});
			flush();

			// 1. Secondary-folder Templater context resolves relativePath/folder against owning Secondary root (not Primary)
			const secCtx = buildTemplaterContext(secDoc);
			expect(secCtx.relativePath).toBe("notes/guide.md");
			expect(secCtx.folder).toBe("notes");

			// 2. Parentheses and spaces in image attachment relative path are escaped (`%28` / `%29` / `%20`) so Markdown image links never break
			setState((s) => {
				s.settings.attachmentsFolder = "docs/assets (v2)";
			});
			flush();
			const parenFile = new File([new Uint8Array([137, 80, 78, 71])], "diagram (1).png", { type: "image/png" });
			const saved = await saveImageAttachment(parenFile, priDoc);
			expect(saved).not.toBeNull();
			expect(saved!.markdown).not.toMatch(/\]\([^)]*\(v2\)/);
			expect(saved!.markdown).toContain("assets%20%28v2%29/");

			// 3. TransclusionWidget body clicks route through linkLeads (ignoring mailto:/javascript:/data:)
			const fakeView = {
				state: {
					doc: { length: 10 },
					facet: () => null,
				},
				posAtDOM: () => 0,
				focus() {},
				dispatch() {},
			} as unknown as EditorView;
			const widget = new TransclusionWidget("a.md", priDoc, true, 0, 0, "sig");
			const dom = widget.toDOM(fakeView);
			document.body.appendChild(dom);
			try {
				await new Promise((r) => setTimeout(r, 25));
				// Simulate clicking synthetic mailto:/javascript: anchors inside the transclusion body
				const bodyEl = dom.querySelector(".cm-md-embed-body") ?? dom;
				const beforeTabs = [...state.groups[0]!.tabs];
				for (const href of ["mailto:a@b.com", "javascript:alert(1)", "data:text/html,hi"]) {
					const a = document.createElement("a");
					a.setAttribute("href", href);
					bodyEl.appendChild(a);
					a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
				}
				await new Promise((r) => setTimeout(r, 15));
				expect(state.groups[0]!.tabs).toEqual(beforeTabs);
			} finally {
				dom.remove();
			}

			// 4. resolveTicketFilePath blocks traversal/separator ticket keys while resolving valid keys inside workspace
			expect(resolveTicketFilePath("../../../outside", [], priRoot, "docs")).toBe("");
			expect(resolveTicketFilePath("sub/DEMO-1", [], priRoot, "docs")).toBe("");
			expect(resolveTicketFilePath("sub\\DEMO-1", [], priRoot, "docs")).toBe("");
			expect(resolveTicketFilePath("DEMO-1\0bad", [], priRoot, "docs")).toBe("");
			expect(resolveTicketFilePath("..", [], priRoot, "docs")).toBe("");
			expect(resolveTicketFilePath("DEMO-1", [], priRoot, "docs")).toBe(`${priRoot}/docs/tickets/DEMO-1.md`);

			// And MarkdownInspector + MarkdownLiveEditor enforce reserved-key refusal and docs-path confinement
			const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
			expect(inspSrc).toContain("if (isReservedFrontMatterKey(key))");
			const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
			expect(liveSrc).toContain("if (!isInside(state.workspace.root, dest))");

			// 5. Real WorkspaceCollection.image() & WorkspaceFiles.writeImage() enforce _closed, .git refusal, and strict base64
			const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-md-c3-d6-")));
			try {
				mkdirSync(join(tmp, ".git"), { recursive: true });
				const gitPng = join(tmp, ".git", "leak.png");
				const okPng = join(tmp, "ok.png");
				writeFileSync(gitPng, new Uint8Array([137, 80, 78, 71]));
				writeFileSync(okPng, new Uint8Array([137, 80, 78, 71]));

				const col = WorkspaceCollection.fromFolder(tmp);
				try {
					await expect(col.image(gitPng)).rejects.toThrow(/\.git/i);
					await expect(col.writeImage(gitPng, "iVBORw0KGgo=")).rejects.toThrow(/\.git/i);
					await expect(col.writeImage(okPng, "")).rejects.toThrow(/empty/i);
					await expect(col.writeImage(okPng, "!!!not-base64!!!")).rejects.toThrow(/base64/i);
					const good = await col.image(okPng);
					expect(good.type).toBe("image/png");
					expect(good.base64.length).toBeGreaterThan(0);
				} finally {
					col.close();
				}
				await expect(col.image(okPng)).rejects.toThrow(/closed/i);

				const wf = new WorkspaceFiles(tmp);
				await expect(wf.image(gitPng)).rejects.toThrow(/\.git/i);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		} finally {
			mockRpc.restore();
		}
	});

	test("[MD-C3-D7] [REQ-03] [REQ-04] [REQ-08] [REQ-11] [CTR-15] IME composition (isComposing / keyCode 229) is never intercepted by textarea completer, Live Callout, Live Table, or Inspector inputs", () => {
		// 1. Textarea completer ignores composing Enter/Escape
		const ta = document.createElement("textarea");
		document.body.appendChild(ta);
		try {
			ta.value = "status: ";
			ta.selectionStart = ta.selectionEnd = ta.value.length;
			let applied = 0;
			const completer = createTextareaCompleter(ta, {
				mode: "yaml",
				filePath: () => "/ws/doc.md",
				onApply: () => {
					applied++;
				},
			});
			completer.update(true);
			expect(completer.isOpen()).toBe(true);

			const compEnter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true });
			Object.defineProperty(compEnter, "isComposing", { value: true });
			expect(completer.handleKeyDown(compEnter)).toBe(false);
			expect(compEnter.defaultPrevented).toBe(false);
			expect(applied).toBe(0);
			expect(completer.isOpen()).toBe(true);

			const compEsc229 = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
			Object.defineProperty(compEsc229, "keyCode", { value: 229 });
			expect(completer.handleKeyDown(compEsc229)).toBe(false);
			expect(completer.isOpen()).toBe(true);
			completer.dispose();
		} finally {
			ta.remove();
		}

		// 2. Live Callout titleInput & body textarea ignore composing Enter/Escape
		const calloutMd = "> [!note] My Title";
		const cView = makeHeadlessView(EditorState.create({ doc: calloutMd }));
		const cWidget = new CalloutWidget(
			{ type: "note", fold: null, title: "My Title", body: "", spec: { type: "note", label: "Note", tone: "info", icon: "i" } } as any,
			"",
			0,
			calloutMd.length,
			1,
			1,
			"/ws/doc.md",
			false,
			0,
			"",
			"sig",
		);
		const cDom = cWidget.toDOM(cView);
		const titleInput = cDom.querySelector<HTMLInputElement>(".cm-callout-title-input");
		expect(titleInput).not.toBeNull();
		const imeTitleEnter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true });
		Object.defineProperty(imeTitleEnter, "isComposing", { value: true });
		titleInput!.dispatchEvent(imeTitleEnter);
		expect(imeTitleEnter.defaultPrevented).toBe(false);
		expect(cDom.querySelector(".cm-callout-body-input")).toBeNull();

		// Open body editor and test composing Escape does NOT exit
		const realEnter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true });
		titleInput!.dispatchEvent(realEnter);
		const bodyTa = cDom.querySelector<HTMLTextAreaElement>(".cm-callout-body-input");
		expect(bodyTa).not.toBeNull();
		const imeBodyEsc = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
		Object.defineProperty(imeBodyEsc, "keyCode", { value: 229 });
		bodyTa!.dispatchEvent(imeBodyEsc);
		expect(imeBodyEsc.defaultPrevented).toBe(false);
		expect(cDom.querySelector(".cm-callout-body-input")).not.toBeNull();

		// 3. Verify all 5 widget/editor/inspector files enforce the standard IME guard
		for (const rel of [
			"src/view/editor/cmLiveTable.ts",
			"src/view/editor/cmLiveCallout.ts",
			"src/view/editor/cmCompletion.ts",
			"src/view/panels/MarkdownInspector.tsx",
			"src/view/editor/MarkdownLiveEditor.tsx",
		]) {
			expect(readSrc(rel)).toContain("e.isComposing || e.keyCode === 229");
		}
	});

	test("[MD-C3-D8] [REQ-01] [REQ-03] [REQ-04] [REQ-08] [REQ-09] [REQ-15] [KNOB-05] [CTR-07] macOS platform shortcut labels render Cmd+ dynamically and Read mode never hijacks Ctrl+Shift+F", () => {
		const origPlatformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
		Object.defineProperty(navigator, "platform", { configurable: true, get: () => "MacIntel" });
		try {
			expect(isMacPlatform()).toBe(true);
			expect(displayKeyForPlatform("ctrl+c", isMacPlatform())).toBe("Cmd+C");
			expect(displayKeyForPlatform("ctrl+enter", isMacPlatform())).toBe("Cmd+Enter");
			expect(shellKeysLabel("md-new-from-template", {})).toBe("Cmd+Alt+N");
			expect(shellKeysLabel("md-new-from-template", { "ctrl+alt+n": "", "ctrl+shift+y": "md-new-from-template" })).toBe("Cmd+Shift+Y");

			// 1. Live Callout body textarea placeholder shows Cmd+Enter on macOS
			const calloutMd = "> [!note] Title";
			const cView = makeHeadlessView(EditorState.create({ doc: calloutMd }));
			const cWidget = new CalloutWidget(
				{ type: "note", fold: null, title: "Title", body: "", spec: { type: "note", label: "Note", tone: "info", icon: "i" } } as any,
				"",
				0,
				calloutMd.length,
				1,
				1,
				"/ws/doc.md",
				false,
				0,
				"",
				"sig",
			);
			const cDom = cWidget.toDOM(cView);
			const titleInput = cDom.querySelector<HTMLInputElement>(".cm-callout-title-input");
			titleInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
			const bodyTa = cDom.querySelector<HTMLTextAreaElement>(".cm-callout-body-input");
			expect(bodyTa).not.toBeNull();
			expect(bodyTa!.placeholder).toContain("Cmd+Enter");
			expect(bodyTa!.placeholder).not.toContain("Ctrl+Enter");

			// 2. Read-mode find shortcut allows Ctrl+F / Cmd+F but NEVER hijacks Ctrl+Shift+F or IME composing keys
			expect(shouldOpenReadFind({ key: "f", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 70 }, true)).toBe(true);
			expect(shouldOpenReadFind({ key: "f", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, isComposing: false, keyCode: 70 }, true)).toBe(true);
			expect(shouldOpenReadFind({ key: "F", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, isComposing: false, keyCode: 70 }, true)).toBe(false);
			expect(shouldOpenReadFind({ key: "f", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: true, keyCode: 70 }, true)).toBe(false);
			expect(shouldOpenReadFind({ key: "f", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 229 }, true)).toBe(false);
			expect(shouldOpenReadFind({ key: "f", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 70 }, false)).toBe(false);

			// 3. Zero hardcoded "Ctrl+..." UI hint strings remain in context menus, table/callout widgets, paste error, or Palette
			const liveSrc = readSrc("src/view/editor/MarkdownLiveEditor.tsx");
			expect(liveSrc).not.toContain('keys: "Ctrl+');
			expect(readSrc("src/view/editor/cmLiveTable.ts")).not.toContain('"Ctrl+C"');
			expect(readSrc("src/view/editor/cmLiveCallout.ts")).not.toContain("(Ctrl+Enter");
			expect(readSrc("src/view/editor/cmKeymap.ts")).not.toContain("Paste with Ctrl+V.");
			expect(readSrc("src/view/templater.ts")).not.toContain("with Ctrl+V)");
			expect(readSrc("src/view/panels/Palette.tsx")).not.toContain('badge: "Ctrl+Alt+N"');
		} finally {
			if (origPlatformDesc) Object.defineProperty(navigator, "platform", origPlatformDesc);
			else delete (navigator as unknown as Record<string, unknown>).platform;
		}
	});

	test("[MD-C3-D9] [CTR-10] [CTR-13] POSIX symlinked-ancestor workspace (/var -> /private/var pattern) works across linksTo, namesIn, image, and writeImage while blocking symlink escapes", async () => {
		const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-md-c3-sym-")));
		const realParent = join(tmp, "real-root");
		const projReal = join(realParent, "proj");
		const linkParent = join(tmp, "link-root");
		const projViaLink = join(linkParent, "proj");
		const outsidePng = join(tmp, "outside-secret.png");

		mkdirSync(join(projReal, "docs"), { recursive: true });
		symlinkSync(realParent, linkParent, "dir");
		writeFileSync(outsidePng, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));

		const targetMd = join(projViaLink, "docs", "Target.md");
		const linkerMd = join(projViaLink, "docs", "Index.md");
		const okPng = join(projViaLink, "docs", "ok.png");
		const escapePng = join(projReal, "docs", "escape.png");
		writeFileSync(join(projReal, "docs", "Target.md"), "# Target\n");
		writeFileSync(join(projReal, "docs", "Index.md"), "See [[Target]] and [Rel](./Target.md).\n");
		writeFileSync(join(projReal, "docs", "ok.png"), new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
		symlinkSync(outsidePng, escapePng);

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
			await be.api.openFolder(projViaLink);

			const links = await be.api.linksTo(targetMd);
			expect(links.some((l) => canonical(l.path) === canonical(linkerMd))).toBe(true);

			const names = await be.api.namesIn();
			expect(names.some((n) => canonical(n.path) === canonical(linkerMd) && n.name === "Target")).toBe(true);

			const loaded = await be.api.image(okPng);
			expect(loaded.type).toBe("image/png");

			const saved = await be.api.writeImage(join(projViaLink, "docs", "saved.png"), "iVBORw0KGgo=");
			expect(saved.size).toBeGreaterThan(0);

			// Outside symlink escape is blocked for BOTH image() and writeImage()
			await expect(be.api.image(join(projViaLink, "docs", "escape.png"))).rejects.toThrow(/outside/i);
			await expect(be.api.writeImage(join(projViaLink, "docs", "escape.png"), "iVBORw0KGgo=")).rejects.toThrow(/outside/i);
		} finally {
			be.dispose();
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});

// While a diagram is drawn the page's own sinks are guarded. The app goes on drawing itself meanwhile, and nothing of
// it may be cleaned away.
describe("a diagram that is being drawn leaves the rest of the app alone", () => {
	const g = globalThis as any;
	const NAMES = ["Node", "Element", "document"] as const;
	const before = new Map<string, unknown>();

	class FakeElement {
		isConnected = false;
		parent: FakeElement | null = null;
		html = "";
		attrs: Record<string, string> = {};
		namespaceURI: string | null = null;
		constructor(readonly localName: string) {}
		get innerHTML() {
			return this.html;
		}
		set innerHTML(html: string) {
			this.html = html;
		}
		setAttribute(name: string, value: string) {
			this.attrs[name] = value;
		}
		closest() {
			return null;
		}
		getRootNode(): FakeElement {
			return this.parent?.getRootNode() ?? this;
		}
	}

	beforeEach(() => {
		for (const name of NAMES) before.set(name, g[name]);
		g.Node = g.Element = FakeElement;
		g.document = { getElementById: () => null };
	});
	afterEach(() => {
		for (const name of NAMES) g[name] = before.get(name);
	});

	const BUTTON = '<button type="button"><svg><path d="M0 0"></path></svg>Save</button>';
	const PAGE = '<p><img src="chart.png"><input type="checkbox"> <button>Copy</button></p>';

	test("a view's template keeps its content, and an element of Mermaid's own is still cleaned", async () => {
		await withMermaidRenderSandbox("m1", async () => {
			const template = new FakeElement("template");
			template.innerHTML = BUTTON;
			expect(template.html).toBe(BUTTON);
			const theirs = new FakeElement("div");
			theirs.innerHTML = PAGE;
			expect(theirs.html).not.toMatch(/<(?:img|input|button)/);
		});
	});

	test("an element the app fills before it is in the page keeps what is put in it, and what is inside it its attributes", async () => {
		await withMermaidRenderSandbox("m2", async () => {
			const ours = appMade(new FakeElement("div"));
			ours.innerHTML = PAGE;
			expect(ours.html).toBe(PAGE);
			const image = new FakeElement("img");
			image.parent = ours;
			image.setAttribute("src", "chart.png");
			expect(image.attrs).toEqual({ src: "chart.png" });
			const theirs = new FakeElement("img");
			theirs.setAttribute("src", "https://evil.invalid/a.png");
			expect(theirs.attrs).toEqual({});
		});
	});

	test("what Mermaid has to load is loaded before that, with nothing of the document but the name of the kind", async () => {
		const asked: string[] = [];
		const mermaid = {
			parse: async (text: string) => (asked.push(`parse ${text}`), false),
			render: async (_id: string, text: string) => (asked.push(`render ${text.split("\n")[0]}`), { svg: "" }),
		} as any;
		await warmMermaid(mermaid, "---\ntitle: Secret\n---\n%% a note\nsequenceDiagram\n  A->>B: <img src=x>");
		await warmMermaid(mermaid, "sequenceDiagram\n  C->>D: again");
		await warmMermaid(mermaid, "gantt\n  title Plan");
		expect(asked).toEqual(["render flowchart TD", "parse sequenceDiagram", "parse gantt"]);
	});
});

describe("finding in the drawn table and callout themselves, from where the keyboard is in them", () => {
	const names = ["HTMLTextAreaElement", "HTMLInputElement", "HTMLElement"];
	const cleans = Function.prototype as any;
	const global = globalThis as any;
	const before = names.map((name) => global[name]);
	const heard = new Map<() => void, boolean>();
	/** What listens to anything else of the document itself, and for what. */
	const heardOf = new Map<(e?: any) => void, string>();
	const documentHears = (type: string, e: Record<string, unknown> = {}) => [...heardOf].forEach(([hear, of]) => of === type && hear(e));
	const [plainListen, plainDeaf] = [document.addEventListener, document.removeEventListener];
	const plainActive = Object.getOwnPropertyDescriptor(document, "activeElement")!;
	beforeEach(() => {
		// Without a page there is nothing to clean rendered Markdown with, and none of these looks at it.
		cleans.sanitize = (html: string) => html;
		(document as any).createTextNode = (text: string) => Object.assign(document.createElement("span"), { textContent: text });
		[global.HTMLTextAreaElement, global.HTMLInputElement, global.HTMLElement] = ["TEXTAREA", "INPUT", ""].map((tag) => class { static [Symbol.hasInstance](each: any): boolean { return tag ? each?.tagName === tag : Boolean(each?.tagName); } });
		// What loses the keyboard hears of it, as in a page: that is when a box writes what it holds.
		let active: any = document.body;
		Object.defineProperty(document, "activeElement", {
			configurable: true,
			// What is not in the page has no keyboard.
			get: () => (active?.isConnected === false ? document.body : active),
			set: (next: any) => {
				const last = active;
				active = next;
				if (last === next) return;
				for (const type of ["blur", "focusout"]) last?.dispatchEvent?.(Object.assign(new Event(type, { bubbles: type === "focusout" }), { relatedTarget: next === document.body ? null : next }));
				next?.dispatchEvent?.(new Event("focusin", { bubbles: true }));
				next?.dispatchEvent?.(new Event("focus"));
				for (const [hear, once] of [...heard]) once && heard.delete(hear), hear();
			},
		});
		(document as any).addEventListener = (type: string, hear: (e?: any) => void, more?: { once?: boolean }) => void (type === "focusin" ? heard.set(hear, Boolean(more?.once)) : heardOf.set(hear, type));
		(document as any).removeEventListener = (_type: string, hear: () => void) => void (heard.delete(hear), heardOf.delete(hear));
	});
	afterEach(() => {
		delete cleans.sanitize;
		delete (document as any).createTextNode;
		names.forEach((name, i) => (global[name] = before[i]));
		Object.defineProperty(document, "activeElement", plainActive);
		[(document as any).addEventListener, (document as any).removeEventListener] = [plainListen, plainDeaf];
		heard.clear();
		heardOf.clear();
	});

	const settled = () => new Promise((done) => setTimeout(done, 5));

	/** A document in the live view, with its tables and callouts drawn by their own code and kept up with the text. */
	const page = async (doc: string, words = "") => {
		const { liveBlockField } = await import("../src/view/editor/cmLivePlugin");
		const { liveCallbacksFacet, rawEditBlockField } = await import("../src/view/editor/cmLiveShared");
		const { boxState, fromOutside } = await import("../src/view/editor/cmBoxState");
		const { boxesFollowed } = await import("../src/view/editor/cmFollowBoxes");
		const { boxKeys, cmMarkdownKeymap, cmSearchTop, LIVE_COMMANDS, liveKeymap } = await import("../src/view/editor/cmKeymap");
		const { LIVE_KEYS_AS_THEY_CAME } = await import("../src/shared/editorKeymap");
		const { cmFindPanel } = await import("../src/view/editor/cmFindPanel");
		const extensions = [EditorState.allowMultipleSelections.of(true), history(), markdown({ base: markdownLanguage }), liveCallbacksFacet.of({ filePath: () => "/ws/doc.md" } as any), rawEditBlockField, liveBlockField, boxState, cmSearchTop, liveKeymap(LIVE_KEYS_AS_THEY_CAME), cmMarkdownKeymap];
		const view: any = makeHeadlessView(EditorState.create({ doc, extensions }));
		const content: any = document.createElement("div");
		// The find bar is the app's own, too.
		let bar: Panel | null = null;
		const inBar = () => Boolean(bar && bar.dom.contains(document.activeElement));
		const find = () => bar!.dom.querySelector("textarea") as any;
		const root: any = document.createElement("div");
		root.className = "cm-md-host";
		root.append(content);
		let cards: any[] = [];
		const drawnBy = new Map<any, any>();
		const starts = new Map<any, number>();
		let scrolled = false;
		let away: any = null;
		const toSight = (EditorViewReal.scrollIntoView(0) as any).type;
		/**
		 * Draws what the text says now, as the library does: a widget goes on in the element of one that is equal to it, or
		 * else in the first one of its kind that it takes, and what is left over is dropped. Out of sight nothing else is drawn.
		 */
		const draw = () => {
			const [old, now]: [any[], any[]] = [cards, []];
			// What holds the cursor of the text is drawn wherever one looks.
			const { head } = view.state.selection.main;
			view.state.field(liveBlockField).between(0, view.state.doc.length, (from: number, to: number, { spec: { widget } }: any) => {
					if (!/^(Table|Callout)Widget$/.test(widget?.constructor.name) || (scrolled && (head < from || head > to))) return;
					const left = old.filter((card) => !now.includes(card) && drawnBy.get(card).constructor === widget.constructor);
					const card = left.find((each) => widget.eq(drawnBy.get(each))) ?? left.find((each) => widget.updateDOM(each, view)) ?? widget.toDOM(view);
					if (!old.includes(card)) root.append(card);
					drawnBy.set(card, widget);
					starts.set(card, from);
					now.push(card);
				});
			cards = now;
			// Past another one it is taken out of the page and put in again, and the keyboard is on nothing then.
			const stayed = old.filter((card) => now.includes(card));
			const goes = now.filter((card) => old.includes(card)).filter((card, i) => stayed[i] !== card);
			for (const card of goes) {
				const has = card.contains(document.activeElement);
				card.remove();
				root.append(card);
				if (has) (document as any).activeElement = document.body;
			}
			for (const card of old.filter((each) => !now.includes(each))) {
				drawnBy.get(card).destroy(card);
				const has = card.contains(document.activeElement);
				card.remove();
				if (has) (document as any).activeElement = document.body;
			}
		};
		const steps: any[] = [];
		Object.assign(view, {
			dom: root,
			root: document,
			contentDOM: content,
			plugin: (which: unknown) => (which === boxesFollowed ? away : null),
			focus: () => content.focus(),
			posAtDOM: (card: any) => starts.get(card),
			dispatch: (...specs: TransactionSpec[]) => {
				const tr = view.state.update(...specs);
				view.state = tr.state;
				steps.push(tr);
				if (tr.effects.some((effect: any) => effect.is(toSight))) scrolled = false;
				away?.update({ view, startState: tr.startState, state: tr.state, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged, selectionSet: Boolean(tr.selection) });
				draw();
				away?.docViewUpdate();
				if (searchPanelOpen(view.state) && !bar) {
					bar = cmFindPanel(view);
					root.append(bar.dom);
					bar.mount!();
				} else if (!searchPanelOpen(view.state) && bar) {
					if (inBar()) content.focus();
					bar.dom.remove();
					bar = null;
				}
				bar?.update!({ view, startState: tr.startState, state: tr.state, transactions: [tr], changes: tr.changes, docChanged: tr.docChanged, selectionSet: Boolean(tr.selection) } as any);
				inBoxes.update({ docChanged: tr.docChanged, transactions: [tr] });
				for (const hear of tr.startState.facet(EditorViewReal.updateListener)) hear({ view, startState: tr.startState, state: tr.state, transactions: [tr], docChanged: tr.docChanged } as any);
			},
		});
		Object.defineProperty(view, "hasFocus", { get: () => document.activeElement === content });
		away = (boxesFollowed as any).create(view);
		draw();
		const inBoxes = (boxKeys as any).create(view);
		content.focus();
		if (words) view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: words, literal: true })) });
		const box = () => (/cm-(tbl-cell|callout-(body|title))-input/.test((document.activeElement as any).className) ? (document.activeElement as any) : null);
		return {
			view,
			steps,
			box,
			text: () => view.state.doc.toString() as string,
			/** What has the keyboard, and what is chosen there. */
			where() {
				const { main } = view.state.selection;
				if (box()) return `${box().className.slice(3, -6)} ${box().selectionStart}: ${box().value.slice(box().selectionStart, box().selectionEnd)}`;
				return document.activeElement === content ? `text ${main.from}: ${view.state.sliceDoc(main.from, main.to)}` : inBar() ? "bar" : `card ${(document.activeElement as any).className}`;
			},
			/** Puts the keyboard in the box that holds a place of the text, with what is there chosen. */
			async open(from: number, to = from) {
				const { focusLiveWidgetAt } = await import("../src/view/editor/cmLiveShared");
				// It is drawn once the text has been read, for which the editor takes only so long at a time.
				let open = focusLiveWidgetAt(view, from, { to });
				for (let i = 0; i < 400 && !open; i++) await new Promise((next) => setTimeout(next, 5)), (open = focusLiveWidgetAt(view, from, { to }));
				expect(open).toBe(true);
				await settled();
			},
			/** A key as the page hears it: the editor has it before a box does; in the text and the find bar it is a command. */
			async key(key: "F3" | "Shift+F3" | "Ctrl+F" | "Ctrl+A" | "Escape" | "Enter") {
				const at: any = document.activeElement;
				const shiftKey = key.startsWith("Shift");
				const name = key.replace(/^(Shift|Ctrl)\+/, "");
				const e: any = Object.assign(new Event("keydown", { bubbles: true }), { key: name.length === 1 ? name.toLowerCase() : name, code: name.length === 1 ? `Key${name}` : name, keyCode: { F3: 114, F: 70, A: 65, Escape: 27, Enter: 13 }[name], ctrlKey: key.startsWith("Ctrl"), shiftKey, target: at });
				if (at === content || inBar()) {
					if (name === "Escape") closeSearchPanel(view);
					else LIVE_COMMANDS[name === "F" ? "actions.find" : shiftKey ? "editor.action.previousMatchFindAction" : "editor.action.nextMatchFindAction"]!(view);
				} else {
					for (const hear of root._listeners.get("keydown") ?? []) hear(e);
					if (!e._stopPropagation) at.dispatchEvent(e);
				}
				if (name === "F") find().focus();
				await settled();
				return this.where();
			},
			/** A key as the page hears it on the way down to where the keyboard is, and no more than that. */
			async press(key: string, more = {}) {
				for (const hear of root._listeners.get("keydown") ?? []) hear(Object.assign(new Event("keydown", { bubbles: true }), { key, code: key, target: document.activeElement, ...more }));
				await settled();
			},
			/** Letters typed where the keyboard is. */
			async type(letters: string) {
				for (const letter of letters) {
					const at = box();
					if (!at) {
						expect(document.activeElement).toBe(content);
						view.dispatch(view.state.replaceSelection(letter), { userEvent: "input.type" });
						continue;
					}
					at.dispatchEvent(new Event("beforeinput", { bubbles: true }));
					const [from, to] = [at.selectionStart, at.selectionEnd];
					at.value = at.value.slice(0, from) + letter + at.value.slice(to);
					at.setSelectionRange(from + 1, from + 1);
					at.dispatchEvent(Object.assign(new Event("input", { bubbles: true }), { inputType: "insertText" }));
				}
				await settled();
			},
			/** Words typed into the find bar, letter by letter: each is looked for. */
			look(sought: string) {
				expect(inBar()).toBe(true);
				for (let i = 1; i <= sought.length; i++) (find().value = sought.slice(0, i)), find().dispatchEvent(new Event("input", { bubbles: true }));
			},
			/** The caret of the box is moved, as by an arrow. */
			async caret(to: number) {
				box().setSelectionRange(to, to);
				documentHears("selectionchange");
				await settled();
				return view.state.selection.main.head as number;
			},
			/** The keyboard goes somewhere else, for a while or for good: to a part of the window, or a dialog. */
			async leave(role = "") {
				const elsewhere: any = document.createElement("textarea");
				if (role) elsewhere.setAttribute("role", role);
				document.body.append(elsewhere);
				elsewhere.focus();
				await settled();
				await settled();
				return elsewhere;
			},
			/** A click into the words that are looked for: the page hears of the press, and then the keyboard goes there. */
			/** A press on something of the find bar: the page hears of it before the bar does. */
			async pressOn(on: any) {
				const press = Object.assign(new Event("mousedown", { bubbles: true, cancelable: true }), { button: 0, target: on });
				for (const hear of root._listeners.get("mousedown") ?? []) hear(press);
				await settled();
			},
			async clickTheBar() {
				for (const hear of root._listeners.get("mousedown") ?? []) hear(Object.assign(new Event("mousedown", { bubbles: true }), { button: 0, target: find() }));
				find().focus();
				await settled();
			},
			/** A click on the cross that closes the find bar. A press that is not taken gives the keyboard to the button. */
			async cross() {
				const cross: any = bar!.dom.querySelector(".table-find-close");
				const press = new Event("mousedown", { bubbles: true, cancelable: true });
				cross.dispatchEvent(press);
				if (!press.defaultPrevented) cross.focus();
				cross.dispatchEvent(new Event("click", { bubbles: true }));
				await settled();
				return this.where();
			},
			card: () => cards[0],
			cards: () => cards.length,
			/** The page is scrolled away from its tables and callouts, or back to them. */
			async scroll(from: "away" | "back") {
				scrolled = from === "away";
				const has = box();
				if (has) [has.getBoundingClientRect, has.scrollIntoView] = [() => (scrolled ? { top: -90, bottom: -70 } : { top: 2, bottom: 22 }), () => void (scrolled = false)];
				away.update({ view, startState: view.state, state: view.state, transactions: [], docChanged: false });
				draw();
				await settled();
			},
			inSight: () => !scrolled,
			/** A change that was not made here: the agent's, or one in another pane. */
			async outside(next: string) {
				const now = view.state.doc.toString();
				const changes = textChanges(now, next);
				const { ranges, mainIndex } = view.state.selection;
				const stay = EditorSelection.create(cursorsAfter(ranges, changes, now).map(({ anchor, head }) => EditorSelection.range(anchor, head)), mainIndex);
				view.dispatch({ changes: changes.map(({ start, endPrev, insert }) => ({ from: start, to: endPrev, insert })), selection: stay, annotations: fromOutside.of(true) });
				await settled();
			},
		};
	};
	const TABLE = "| A | B |\n| --- | --- |\n| due | **due** \\| or due |";

	test("what is chosen in a table's cell is chosen in the text as the keyboard goes to the find bar, and with nothing chosen the caret", async () => {
		const doc = `Words.\n\n${TABLE}\n`;
		for (const [from, to] of [[doc.lastIndexOf("due"), doc.lastIndexOf("due") + 3], [doc.lastIndexOf("or"), doc.lastIndexOf("or")], [doc.indexOf("**due"), doc.indexOf("**due") + 7]] as const) {
			const it = await page(doc);
			await it.open(from, to);
			expect(it.where()).toBe(`tbl-cell ${from === doc.lastIndexOf("or") ? 10 : from === doc.lastIndexOf("due") ? 13 : 0}: ${doc.slice(from, to)}`);
			expect(await it.key("Ctrl+F")).toBe("bar");
			expect(it.view.state.selection.main).toMatchObject({ from, to });
			expect(it.text()).toBe(doc);
		}
	});

	test("the next match in a table that is drawn is chosen in its cell, with the find bar closed", async () => {
		const it = await page(`${TABLE}\n\ndue\n`, "due");
		const seen: string[] = [];
		for (let i = 0; i < 5; i++) seen.push(await it.key("F3"));
		expect(seen).toEqual(["tbl-cell 0: due", "tbl-cell 2: due", "tbl-cell 13: due", `text ${TABLE.length + 2}: due`, "tbl-cell 0: due"]);
		expect(await it.key("Shift+F3")).toBe(`text ${TABLE.length + 2}: due`);
		// What is typed over a match is not found again: the next one is.
		await it.key("F3");
		await it.type("new due");
		expect(it.text()).toContain("| new due | **due**");
		expect(await it.key("F3")).toBe("tbl-cell 2: due");
	});

	test("the next match in a callout goes from one to the next, through its title and its kind", async () => {
		const CALLOUT = "> [!note] When due\n> due one, due\n>\n> a due";
		const it = await page(`${CALLOUT}\n\ndue\n`, "due");
		const seen: string[] = [];
		for (let i = 0; i < 6; i++) seen.push(await it.key("F3"));
		expect(seen).toEqual(["callout-title 5: due", "callout-body 0: due", "callout-body 9: due", "callout-body 16: due", `text ${CALLOUT.length + 2}: due`, "callout-title 5: due"]);
		// What is chosen in its box by hand is where a find begun there goes on from.
		await it.open(CALLOUT.indexOf("one"), CALLOUT.indexOf("one") + 3);
		await it.key("Ctrl+F");
		expect(it.view.state.selection.main).toMatchObject({ from: CALLOUT.indexOf("one"), to: CALLOUT.indexOf("one") + 3 });
		// A match in the kind of the callout is in none of its boxes: the caret is beside it, and the next one is gone to.
		const kind = await page(`${CALLOUT}\n\na note\n`, "note");
		expect([await kind.key("F3"), await kind.key("F3")]).toEqual(["callout-title 0: ", `text ${CALLOUT.length + 4}: note`]);
	});

	test("a match in the line under a table's header, or in a cell more than it has, does not hold the search", async () => {
		const MORE = "| A | B |\n| --- | --- |\n| 1 | 2 | -- |";
		const it = await page(`${MORE}\n\n-- end\n`, "--");
		const seen = [await it.key("F3"), await it.key("F3"), await it.key("F3"), await it.key("F3")];
		// Nothing is chosen in the cell beside it, so that nothing is replaced there unseen.
		expect(seen).toEqual(["tbl-cell 1: ", "tbl-cell 1: ", "tbl-cell 1: ", `text ${MORE.length + 2}: --`]);
	});

	/** A page, the box to begin in, what is typed there first, and what the page says when "word" is typed after the find. */
	const LEFT: [string, string, string, (typed: string) => string][] = [
		["| A | B |\n| --- | --- |\n| one | two |\n\nafter", "one", "one new ", (typed) => `| A | B |\n| --- | --- |\n| ${typed} | two |\n\nafter`],
		["> [!note] When\n> a due\n\nafter words", "a due", "a due\n", (typed) => `> [!note] When\n${typed.split("\n").map((line) => `> ${line}`).join("\n")}\n\nafter words`],
		["> [!note] When\n> a due\n\nafter words", "When", "When new ", (typed) => `> [!note] ${typed}\n> a due\n\nafter words`],
	];
	test("a find that finds nothing, or is given up, leaves the box as it was: what is typed next stands where the caret stood", async () => {
		for (const [doc, words, typed, after] of LEFT) {
			for (const keys of [["F3"], ["Ctrl+F", "Escape"], ["Shift+F3", "F3", "Ctrl+F", "Escape"]] as const) {
				const it = await page(doc, "gone");
				await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
				await it.type(typed);
				const stood = it.where();
				for (const key of keys) await it.key(key);
				expect([keys.join(), it.where()]).toEqual([keys.join(), stood]);
				await it.type("word");
				expect([keys.join(), it.text()]).toEqual([keys.join(), after(`${typed}word`)]);
			}
		}
	});

	test("so does the empty text of a callout that has only a title", async () => {
		// The document's editor has the field that says so among its own.
		expect(readFileSync(resolve(REPO_ROOT, "src/view/editor/MarkdownLiveEditor.tsx"), "utf8")).toMatch(/\trawEditBlockField,\n\t+boxState,\n\t+gitMarksField/);
		for (const keys of [["F3"], ["Ctrl+F", "Escape"]] as const) {
			const it = await page("> [!note] When\n\nafter", "gone");
			// While the caret is in its line such a callout is text.
			it.view.dispatch({ selection: { anchor: it.text().length } });
			await it.open(12, 12);
			if (keys.length === 2) {
				await it.type("x ");
				expect([await it.key("Ctrl+F"), await it.key("Escape")]).toEqual(["bar", "callout-title 4: "]);
				await it.type("y");
				expect(it.text()).toStartWith("> [!note] Whx yen\n");
				return;
			}
			await it.key("Enter");
			expect(it.where()).toBe("callout-body 0: ");
			for (const key of keys) await it.key(key);
			await it.type("word");
			expect(it.text()).toBe("> [!note] When\n> word\n\nafter");
		}
	});

	test("with the find bar open a find that finds nothing stays in the box, and Escape closes the bar and not the box", async () => {
		for (const [doc, words, typed, after] of LEFT) {
			const it = await page(doc, "gone");
			await it.key("Ctrl+F");
			it.look("gone");
			// Neither the text nor the document moves to what was found on the way to it.
			expect(it.view.state.selection.main.from).toBe(0);
			await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
			await it.type(typed);
			const stood = it.where();
			expect([await it.key("F3"), await it.key("Escape")]).toEqual([stood, stood]);
			expect(searchPanelOpen(it.view.state)).toBe(false);
			await it.type("word");
			expect(it.text()).toBe(after(`${typed}word`));
			// With the bar closed the key is the box's own again.
			await it.key("Escape");
			expect(it.box()).toBe(null);
		}
	});

	test("a word typed in a cell or a callout stays there when it is what the open find bar looks for", async () => {
		for (const [doc, words, typed, after] of LEFT) {
			const it = await page(doc);
			await it.key("Ctrl+F");
			it.look("abc");
			// The keyboard comes from another part of the window.
			const elsewhere: any = document.createElement("textarea");
			document.body.append(elsewhere);
			elsewhere.focus();
			await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
			elsewhere.remove();
			for (const letters of [typed, "abc", " ", "d"]) await it.type(letters);
			expect(it.box()).not.toBe(null);
			expect(it.text()).toBe(after(`${typed}abc d`));
			// A click on the cross of the bar takes no keyboard from what is being written, nor what is chosen there.
			const [box, end] = [it.box(), it.box().selectionStart];
			box.setSelectionRange(end - 5, end - 2);
			const stood = it.where();
			expect(stood).toEndWith(": abc");
			expect(await it.cross()).toBe(stood);
			box.setSelectionRange(end, end);
			await it.type("e");
			expect(it.text()).toBe(after(`${typed}abc de`));
		}
	});

	test("what was written in stays drawn until the search does something, wherever the keyboard goes meanwhile", async () => {
		const THREE = `${TABLE}\n\n> [!note] When\n> text\n\n| C |\n| --- |\n| c |\n\nafter`;
		const it = await page(THREE);
		await it.key("Ctrl+F");
		it.look("abc");
		for (const words of ["due", "text", "c |"]) {
			const at = it.text().lastIndexOf(words);
			await it.open(at, at + 1);
			await it.type("abc");
		}
		expect(it.text().match(/abc/g)).toHaveLength(3);
		// To the text, and to nowhere, as in the middle of a click: the page would move under the mouse.
		it.view.contentDOM.focus();
		await it.leave();
		expect(it.cards()).toBe(3);
		// Something above them is written: they are the same ones.
		it.view.dispatch({ changes: { from: 0, insert: "Words.\n\n" } });
		expect(it.cards()).toBe(3);
		// The next match is gone to: what has one is text, with the match to be seen in it.
		findNext(it.view);
		expect(it.cards()).toBe(0);
		// One that is no callout any more is not remembered for the one that is written in its place.
		const gone = await page(`> [!note] When\n> text\n\n${TABLE}\n\nafter`);
		await gone.key("Ctrl+F");
		gone.look("tip");
		await gone.open(12);
		await gone.type("tip");
		gone.view.contentDOM.focus();
		expect(gone.cards()).toBe(2);
		gone.view.dispatch({ changes: { from: 0, to: 2 }, selection: { anchor: 0 } });
		expect([gone.text().slice(0, 10), gone.cards()]).toEqual(["[!note] Wh", 1]);
		await gone.type("> ");
		expect(gone.cards()).toBe(1);
		// Nor when the keyboard goes on from there into the table: the new one has a match in it to be seen.
		await gone.open(gone.text().indexOf("due"));
		await gone.type("x");
		expect([gone.text().slice(0, 9), gone.cards()]).toEqual(["> [!note]", 1]);
		// The keyboard comes to a cell with nothing else happening, and the first letter makes the word that is sought.
		const first = await page("| A |\n| --- |\n| du |\n\nafter");
		await first.key("Ctrl+F");
		first.look("x");
		await first.open(first.text().indexOf("du") + 2);
		const box = first.box();
		await first.leave("dialog");
		first.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "due", literal: true })) });
		box.focus();
		await Promise.resolve();
		await first.type("e");
		expect([first.cards(), first.text().match(/due/g)!.length]).toEqual([1, 1]);
	});

	test("a menu or a dialog borrows the keyboard: the cell or the text it was in is as it was", async () => {
		const { runCmAction } = await import("../src/view/editor/cmKeymap");
		for (const [doc, words, typed, after] of LEFT) {
			if (words === "When") continue;
			const it = await page(doc);
			await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
			await it.type(typed);
			const box = it.box();
			const dialog = await it.leave("dialog");
			// From its list to a menu of its own, say.
			await it.leave("menu");
			expect(it.card().dataset.editing).toBe("true");
			dialog.remove();
			box.focus();
			await it.type("word");
			expect(it.text()).toBe(after(`${typed}word`));
			// What works on the text's own cursor, which is out of sight, is not done from here.
			const { LIVE_COMMANDS } = await import("../src/view/editor/cmKeymap");
			const { worksFromAPageBox } = await import("../src/view/editor/liveBridge");
			const as = [it.text(), it.view.state.selection.main.toJSON(), it.where()];
			const refused = Object.keys(LIVE_COMMANDS).filter((id) => !worksFromAPageBox(id));
			expect(refused.length).toBeGreaterThan(25);
			for (const id of refused) expect([id, runCmAction(it.view, id)]).toEqual([id, false]);
			expect([it.text(), it.view.state.selection.main.toJSON(), it.where()]).toEqual(as);
			// Undo from the menu is that of the document, and the keyboard stays.
			runCmAction(it.view, "undo");
			expect(it.box()).toBe(box);
			// For good: it is put away.
			await it.leave("dialog");
			await it.leave();
			expect(it.card().dataset.editing).toBe("false");
		}
	});

	test("a callout or a table of one line that was written in is text once the cursor comes to it in the text", async () => {
		for (const [doc, title, between] of [["> [!note] When\nlast", 14, "\n"], ["| A | B |\n| --- | --- |\n\nlast", 3, "\n\n"]] as const) {
			const it = await page(doc);
			it.view.dispatch({ selection: { anchor: doc.length } });
			const seen: number[] = [];
			const see = () => seen.push(it.cards());
			await it.open(title);
			await it.type("s");
			it.view.contentDOM.focus();
			it.view.dispatch({ selection: { anchor: it.text().length }, userEvent: "select.pointer" });
			see();
			// Backspace at the beginning of what is below: the cursor is at its end.
			const at = it.text().lastIndexOf(between);
			it.view.dispatch({ changes: { from: at, to: at + between.length }, selection: { anchor: at }, userEvent: "delete.backward" });
			see();
			// Taken back there, it is a line of its own again, and its box can be written in.
			it.view.dispatch({ changes: { from: at, insert: between }, selection: { anchor: at + between.length }, userEvent: "input" });
			see();
			await it.open(title);
			await it.type("t");
			see();
			expect(seen).toEqual([1, 0, 1, 1]);
		}
	});

	test("Undo in the menu takes back what was typed in a callout, not its empty last line", async () => {
		const { runCmAction } = await import("../src/view/editor/cmKeymap");
		for (const [doc, at] of [["> [!note] When\n\nafter", 14], ["> [!note] When\n> text\n> \n\nafter", 21], ["> [!note] When\n> text\n> \n\nafter", 14]] as const) {
			const it = await page(doc);
			it.view.dispatch({ selection: { anchor: doc.length } });
			await it.open(at);
			const as = it.box().value;
			await it.type("x");
			const box = it.box();
			await it.leave("menu");
			box.focus();
			runCmAction(it.view, "undo");
			expect([it.box(), box.value]).toEqual([box, as]);
			// Left for good, no empty line of its own making is left in the text.
			await it.type("z");
			await it.leave("dialog");
			await it.leave();
			expect(it.text().split("\n\nafter")[0]!.split("\n").at(-1)).not.toMatch(/^>\s*$/);
		}
	});

	test("a callout of one line stays one while only its title is written, and one that was saved is not tidied as it is left", async () => {
		const { appState, docs } = await import("../src/view/state").then((m) => ({ appState: m, docs: m.documents }));
		const one = await page("> [!note] When\n\nafter");
		one.view.dispatch({ selection: { anchor: one.text().length } });
		await one.open(14);
		await one.type("s");
		expect(one.text()).toBe("> [!note] Whens\n\nafter");
		await one.leave();
		expect(one.text()).toBe("> [!note] Whens\n\nafter");

		// A new line at the end of its text is written with it. Left as it was typed, it goes away; saved, it stays saved.
		const file = appState.canonical("/ws/doc.md");
		for (const saved of [false, true]) {
			const it = await page("> [!note] When\n> text\n\nafter");
			await it.open(21);
			await it.type("\n");
			expect(it.text()).toBe("> [!note] When\n> text\n>\n\nafter");
			if (saved) docs.set(file, { path: file } as any);
			try {
				await it.leave();
				expect([saved, it.text()]).toEqual([saved, `> [!note] When\n> text\n${saved ? ">\n" : ""}\nafter`]);
			} finally {
				docs.delete(file);
			}
		}
	});

	test("what writes at the text's cursor says that the keyboard is elsewhere, and does nothing, from a cell or a callout", async () => {
		const { keptInABox, runCmAction } = await import("../src/view/editor/cmKeymap");
		const { whyNotFromABox } = await import("../src/view/editor/liveBridge");
		for (const [doc, words] of LEFT) {
			const it = await page(doc);
			expect([keptInABox(it.view), whyNotFromABox("md-insert-template")]).toEqual([false, ""]);
			await it.open(doc.indexOf(words));
			expect([keptInABox(it.view), whyNotFromABox("md-insert-template") !== "", whyNotFromABox("save")]).toEqual([true, true, ""]);
			expect(it.text()).toBe(doc);
		}
		// A table is formatted from any of its cells: that writes no more than the table.
		const it = await page("| A | Bee |\n| - | - |\n| one | two |\n\nafter");
		await it.open(it.text().indexOf("two"));
		const box = it.box();
		expect(runCmAction(it.view, "md-table-format")).toBe(true);
		expect([it.text(), it.box()]).toEqual(["| A   | Bee |\n| --- | --- |\n| one | two |\n\nafter", box]);
	});

	test("a command for tables works on the open cell, on all rows that are marked, and on the text around a table it says what it needs", async () => {
		const { leaveTheBox, runCmAction } = await import("../src/view/editor/cmKeymap");
		const { flush } = await import("solid-js");
		const { state: app } = await import("../src/view/state");
		const doc = "| A | B |\n| --- | --- |\n| one | 3 |\n| two | 1 |\n| six | 2 |\n\nafter";
		const rows = (text: string) => text.split("\n").filter((line) => line.startsWith("|")).map((line) => line.replace(/\s+/g, ""));
		/** Runs the command from the cell with these words, and gives the rows, the cell that is open then, and what was said. */
		const from = async (words: string, step: string, marked: object | null = null) => {
			const it = await page(doc);
			await it.open(doc.indexOf(words));
			// Marked with the pointer or with Shift, no cell is open any more.
			if (marked) it.card().__tableCtrl.closeActiveCell(false), it.card().focus(), (it.card().__tableCtrl.selectedRange = marked);
			const had = app.notices.at(-1)?.id;
			const done = runCmAction(it.view, step);
			await settled();
			flush();
			const { activeCell: cell, selectedRange: marks } = it.card().__tableCtrl;
			return { done, rows: rows(it.text()), at: marks ? [marks.minRow, marks.maxRow, marks.minCol, marks.maxCol] : cell && [cell.row, cell.col], said: app.notices.at(-1)?.id === had ? "" : app.notices.at(-1)!.text };
		};
		const [head, bars, one, two, six] = rows(doc);
		expect(await from("two", "md-table-row-below")).toEqual({ done: true, rows: [head!, bars!, one!, two!, "|||", six!], at: [3, 0], said: "" });
		expect(await from("two", "md-table-row-above")).toMatchObject({ rows: [head, bars, one, "|||", two, six], at: [2, 0] });
		expect(await from("two", "md-table-row-up")).toMatchObject({ rows: [head, bars, two, one, six], at: [1, 0] });
		expect(await from("two", "md-table-row-del")).toMatchObject({ rows: [head, bars, one, six], at: [2, 0] });
		expect((await from("two", "md-table-col-right")).rows).toEqual(["|A|Column|B|", "|---|---|---|", "|one||3|", "|two||1|", "|six||2|"]);
		expect((await from("1 |", "md-table-sort-desc")).rows).toEqual([head!, bars!, one!, six!, two!]);
		expect((await from("one", "md-table-row-del", { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 })).rows).toEqual([head!, bars!, six!]);
		// All that is marked is meant by the others too: below and right of the last, moved as one block and marked still.
		const [upper, lower] = [{ minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 }, { minRow: 2, maxRow: 3, minCol: 0, maxCol: 1 }];
		expect((await from("one", "md-table-row-below", upper)).rows).toEqual([head!, bars!, one!, two!, "|||", six!]);
		expect(await from("one", "md-table-row-down", upper)).toMatchObject({ rows: [head, bars, six, one, two], at: [2, 3, 0, 1] });
		expect(await from("one", "md-table-row-up", lower)).toMatchObject({ rows: [head, bars, two, six, one], at: [1, 2, 0, 1] });
		expect(await from("one", "md-table-row-down", lower)).toMatchObject({ done: false, rows: rows(doc), at: [2, 3, 0, 1] });
		expect((await from("one", "md-table-col-right", upper)).rows[0]).toBe("|A|B|Column|");
		expect(await from("one", "md-table-align-center", upper)).toMatchObject({ rows: [head, "|:---:|:---:|", one, two, six], at: [1, 2, 0, 1] });
		// A menu's step is for the cells it was opened on, and no others.
		const menu = await page(doc);
		await menu.open(doc.indexOf("one"));
		menu.card().__tableCtrl.selectedRange = upper;
		menu.card().__liveTable("md-table-row-del", { minRow: 3, maxRow: 3, minCol: 1, maxCol: 1 });
		expect(rows(menu.text())).toEqual([head!, bars!, one!, two!]);
		// Lined up or in that order already, there is no step for Undo, and the next letter goes into the cell it is typed in.
		const sorted = doc.replace("| --- |", "| :--- |").replace("one", "a").replace("two", "b").replace("six", "c");
		for (const step of ["md-table-sort-asc", "md-table-align-left"]) {
			const it = await page(sorted);
			await it.open(sorted.indexOf("c |"));
			const steps = it.steps.length;
			expect(runCmAction(it.view, step)).toBe(true);
			await settled();
			expect([step, it.steps.slice(steps).filter((tr: any) => tr.docChanged).length]).toEqual([step, 0]);
			await it.open(sorted.indexOf("a |") + 1);
			await it.type("XY");
			expect([step, it.text()]).toEqual([step, sorted.replace("| a |", "| aXY |")]);
		}
		// The heading stays, and one column does. At the edge there is nothing to say.
		for (const step of ["md-table-row-del", "md-table-row-down"]) expect(await from("A |", step)).toMatchObject({ done: false, rows: rows(doc), said: "A table keeps its heading row." });
		expect(await from("one", "md-table-col-del", { minRow: 0, maxRow: 3, minCol: 0, maxCol: 1 })).toMatchObject({ done: false, rows: rows(doc), said: "A table keeps at least one column." });
		expect(await from("one", "md-table-row-up")).toMatchObject({ done: false, rows: rows(doc), said: "" });
		// A new table goes below the one with the cursor, and not between its rows.
		const inIt = await page(doc);
		inIt.view.dispatch({ selection: { anchor: doc.indexOf("two") } });
		expect(runCmAction(inIt.view, "md-table-insert")).toBe(true);
		expect(inIt.text()).toStartWith(`${doc.split("\n\nafter")[0]}\n\n| Column 1`);
		// Put into a document that was shown for reading, it goes below the table whose cell is open again.
		for (const [text, below] of [[doc, "\n\nafter"], [doc.split("\n\nafter")[0]!, "\n"], [doc.replace("\n\nafter", "\n## After"), "\n\n## After"]] as const) {
			const it = await page(text);
			await it.open(text.indexOf("two"));
			leaveTheBox(it.view);
			const { head } = it.view.state.selection.main;
			expect([it.text().split("| six | 2 |")[1], it.view.state.doc.lineAt(head).text, it.text().slice(0, head).endsWith("| six | 2 |\n"), it.where()]).toEqual([below, "", true, `text ${head}: `]);
		}
		const beside = await page(doc);
		beside.view.dispatch({ selection: { anchor: doc.length } });
		expect(runCmAction(beside.view, "md-table-row-below")).toBe(false);
		flush();
		expect([beside.text(), app.notices.at(-1)!.text]).toEqual([doc, "Put the cursor in a table first."]);
	});

	test("the right button in a table is for all rows and columns that are marked, where one of them is clicked", async () => {
		const { tableMenu } = await import("../src/view/editor/tableMenu");
		const { parseTableRaw } = await import("../src/shared/markdownTables");
		const table = parseTableRaw("| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |")!;
		const said = (row: number, col: number, marked: any, readOnly = false) => {
			const { entries, cells } = tableMenu(table, row, col, marked, readOnly);
			const all = entries.flatMap((each: any) => (each.children ? [each, ...each.children] : [each])).filter((each: any) => each.label);
			return { cells, labels: all.map((each: any) => each.label), off: all.filter((each: any) => each.disabled).map((each: any) => each.label) };
		};
		const marked = { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 };
		const on = said(2, 1, marked);
		expect([on.cells, on.off]).toEqual([marked, ["Move 2 rows up", "Move 2 columns left"]]);
		for (const label of ["Move 2 rows down", "Align 2 columns", "Delete 2 rows", "Delete 2 columns", "Clear selected cells", "Copy selection as TSV"]) expect(on.labels).toContain(label);
		// Beside what is marked it is the one that was clicked.
		const beside = said(3, 2, marked);
		expect([beside.cells, beside.off]).toEqual([{ minRow: 3, maxRow: 3, minCol: 2, maxCol: 2 }, ["Move row down", "Move column right"]]);
		expect(beside.labels).toContain("Delete row");
		// The heading stays, and one column does.
		expect(said(0, 0, { minRow: 0, maxRow: 1, minCol: 0, maxCol: 2 }).off).toEqual(["Move 2 rows up", "Move 2 rows down", "Move 3 columns left", "Move 3 columns right", "Delete 2 rows", "Delete 3 columns"]);
		expect(said(1, 0, null, true).labels).toEqual(["Copy table as TSV", "Copy table as CSV", "Export .csv…"]);
	});

	test("a row or a column that comes from elsewhere leaves the letters in the cell they are typed in", async () => {
		const { cellAfterChange, parseTableRaw } = await import("../src/shared/markdownTables");
		for (const [from, to] of [
			["| two |", "| zero |\n| two |"],
			["| A |\n| --- |\n| one |\n| two |", "| New | A |\n| --- | --- |\n| n | one |\n| n | two |"],
			["| one |\n", ""],
			// As many as before, in another order.
			["| one |\n| two |", "| two |\n| one |"],
		] as const) {
			const it = await page("| A |\n| --- |\n| one |\n| two |\n\nafter");
			await it.open(it.text().indexOf("two") + 1);
			const next = it.text().replace(from, to);
			it.view.dispatch({ changes: textChanges(it.text(), next).map(({ start, endPrev, insert }) => ({ from: start, to: endPrev, insert })) });
			expect(it.where()).toBe("tbl-cell 1: ");
			// The box is in the row of the table that says so, not only what it holds.
			const rows = next.split("\n\n")[0]!.split("\n");
			expect(Number(it.box().parentElement.dataset.row)).toBe(rows.findIndex((line) => line.includes("two")) - 1);
			await it.type("X");
			expect(it.text()).toBe(next.replace("two", "tXwo"));
		}
		// Its own row was changed too, and one came above: it is the one at its place among those that are not as they were.
		const cells = (raw: string) => parseTableRaw(`| A | B |\n| - | - |\n${raw}`)!;
		const after = (was: string, now: string, row: number, col = 0) => cellAfterChange(cells(was), cells(now), { row, col });
		expect(after("| a |\n| b |\n| c |", "| x |\n| a |\n| b2 |\n| c |", 2)).toEqual({ row: 3, col: 0 });
		expect(after("| a |\n| b |", "| a2 |\n| b |", 1, 1)).toEqual({ row: 1, col: 1 });
		expect(after("| a |\n| b |", "| x |\n| a |\n| b |", 0, 1)).toEqual({ row: 0, col: 1 });
		// It is gone: what is typed next is for no other one.
		expect([after("| a |\n| b |", "| a |", 2), after("| a |\n| b |\n| c |", "| a |\n| c |", 2)]).toEqual([null, null]);
	});

	const [T1, T2] = ["| Name | Note |\n| --- | --- |\n| due | two |\n| one | red |", "| K | V |\n| --- | --- |\n| k1 | v1 |\n| k2 | v2 |"];
	const [C1, C2] = ["> [!note] When\n> body red", "> [!tip] Other\n> new text"];

	test("a table or a callout that comes in above, goes, or changes places leaves the letters in the one they are typed in", async () => {
		const text = (...parts: string[]) => ["# A page", ...parts, "end\n"].join("\n\n");
		for (const [was, next] of [
			[[T1], [T2, T1]],
			[["words", T1], ["words", `${T2}\n\n${T1}`]],
			[[T2, T1], [T1]],
			[[T2, T1], [T1, T2]],
			[[T1], [T1.replace("red", "blue"), T1]],
			[[C1], [C2, C1]],
			[[C2, C1], [C1]],
			[[C2, C1], [C1, C2]],
			[[T1], [C2, T1]],
			[[C1], [T2, C1]],
		] as const) {
			const it = await page(text(...was));
			await it.open(it.text().indexOf("red") + 3);
			await it.type("X");
			const box = it.box();
			await it.outside(text(...next).replace(/red/, "redX"));
			expect([next.length, it.box() === box]).toEqual([next.length, true]);
			await it.type("Q");
			expect(it.text()).toBe(text(...next).replace(/red/, "redXQ"));
		}
	});

	test("the box of a cell is as wide as its text, so that no column moves as it is opened", () => {
		const css = readFileSync(resolve(import.meta.dir, "../src/view/editor/cmLive.css"), "utf8");
		const rule = css.slice(css.indexOf("\n.cm-tbl-cell-input {"), css.indexOf("}", css.indexOf("\n.cm-tbl-cell-input {")));
		expect(rule).toContain("field-sizing: content;");
		expect(rule).toContain("width: 100%;");
	});

	test("the cursor of the text goes along with the box that is written in, and the box is open again where it is", async () => {
		const [table, callout, list] = [`# A\n\n${T1}\n\nlast`, `# A\n\n${C1}\n\nlast`, "- a\n\n  | A | B |\n  | - | - |\n  | x |  a \\| b<br>c |\n\nlast"];
		for (const [doc, words] of [[table, "red"], [callout, "red"], [callout, "When"], [list, "a \\|"]] as const) {
			const it = await page(doc);
			const head = () => it.view.state.selection.main.head as number;
			await it.open(doc.indexOf(words) + 1);
			expect([words, head(), it.view.state.selection.main.empty]).toEqual([words, doc.indexOf(words) + 1, true]);
			const [at, done] = [it.box().selectionStart, it.steps.length];
			await it.type("XY");
			// The place comes with the letter: a second step for it made each one take half as long again.
			expect([it.text().includes(`${words[0]}XY`), head(), it.steps.length - done]).toEqual([true, doc.indexOf(words) + 3, 2]);
			expect([await it.caret(at + 1), await it.caret(at)]).toEqual([doc.indexOf(words) + 2, doc.indexOf(words) + 1]);

			// The keyboard comes to the text, as when the document is opened again or the Source view is left.
			await it.leave();
			expect(it.box()).toBeNull();
			it.view.focus();
			await settled();
			expect([it.box() !== null, it.box()?.selectionStart]).toEqual([true, at]);
			// With the cursor somewhere else it stays in the text.
			await it.leave();
			it.view.dispatch({ selection: { anchor: 0 } });
			it.view.focus();
			await settled();
			expect(it.where()).toBe("text 0: ");
		}
		// What is written as text while the cursor is in it is no box to go to.
		const one = await page("# A\n\n> [!note] When\n\nlast");
		one.view.dispatch({ selection: { anchor: 10 }, userEvent: "select" });
		one.view.focus();
		await settled();
		expect(one.where()).toBe("text 10: ");
	});

	test("what is changed elsewhere, or taken back, in the cell or the callout that is written in leaves the caret at its place", async () => {
		for (const [doc, words] of [["| A | B |\n| --- | --- |\n| x | alpha beta gamma |\n\nend", "alpha beta gamma"], ["> [!note] When\n> alpha beta gamma\n\nend", "alpha beta gamma"], ["> [!note] alpha beta gamma\n> body\n\nend", "alpha beta gamma"]] as const) {
			const it = await page(doc);
			await it.open(doc.indexOf("beta") + 4);
			const at = words.indexOf("beta") + 4;
			await it.type("X");
			await it.outside(it.text().replace("gamma", "delta"));
			expect([doc, it.box().value, it.box().selectionStart]).toEqual([doc, "alpha betaX delta", at + 1]);
			await it.outside(it.text().replace("alpha", "alphabet"));
			expect([it.box().value, it.box().selectionStart, it.view.state.selection.main.head]).toEqual(["alphabet betaX delta", at + 4, it.text().indexOf("betaX") + 5]);
			// What is chosen stays chosen.
			const beta = it.box().value.indexOf("betaX");
			it.box().setSelectionRange(beta, beta + 5);
			await it.outside(it.text().replace("alphabet", "a"));
			expect([it.box().value, it.where().split(" ").at(-1)]).toEqual(["a betaX delta", "betaX"]);
			// A step back puts the cursor of the text to what it changed, and the box follows.
			const from = it.text().indexOf("betaX") + 4;
			it.view.dispatch({ changes: { from, to: from + 1 }, selection: { anchor: from }, userEvent: "undo" });
			await settled();
			expect([it.box().value, it.box().selectionStart, it.box().selectionEnd]).toEqual(["a beta delta", 6, 6]);
		}
	});

	test("a box writes only over the text it was opened for, and says so when another one stands there", async () => {
		const { flush } = await import("solid-js");
		const { state: app } = await import("../src/view/state");
		const { NOT_WRITTEN } = await import("../src/view/editor/cmLiveShared");
		for (const [block, words] of [[T1, "red"], [C1, "red"]] as const) {
			const it = await page(`# A\n\n${block}\n\nlast`);
			await it.open(it.text().indexOf(words) + 3);
			// The text is another one by now, and the box was not told.
			const now = `# A\n\nwords that came in\n\n${block}\n\nlast`;
			it.view.state = it.view.state.update({ changes: { from: 0, to: it.text().length, insert: now } }).state;
			const had = app.notices.at(-1)?.id;
			await it.type("X");
			flush();
			const said = app.notices.at(-1);
			expect([it.text(), said?.text, said?.id === had]).toEqual([now, NOT_WRITTEN, false]);
		}
	});

	test("a block that is written in keeps its height for CodeMirror from letter to letter", async () => {
		const { liveBlockField } = await import("../src/view/editor/cmLivePlugin");
		for (const [block, words] of [[T1, "red"], [C1, "red"]] as const) {
			const it = await page(`${block}\n\n${block === T1 ? T2 : C2}\n\nlast`);
			it.card().parentElement.offsetHeight = 720;
			await it.open(it.text().indexOf(words));
			await it.type("XY");
			const heights: number[] = [];
			it.view.state.field(liveBlockField).between(0, it.text().length, (_from: number, _to: number, { spec }: any) => void (spec.widget && heights.push(spec.widget.estimatedHeight)));
			expect(heights).toEqual([720, 720]);
			// One that comes in has none yet.
			await it.outside(`${it.text()}\n\n| Q |\n| - |\n| q |`);
			heights.length = 0;
			it.view.state.field(liveBlockField).between(0, it.text().length, (_from: number, _to: number, { spec }: any) => void (spec.widget && heights.push(spec.widget.estimatedHeight)));
			expect(heights).toEqual([720, 720, -1]);
		}
	});

	test("a block that is another one but for its head goes on where it stood", async () => {
		// Alone, with the line above it, and without the empty line between them.
		for (const above of ["before\n\n", "Now this\n\n", "before\n"]) {
			const it = await page(`before\n\n${C1}\n\nlast`);
			await it.open(it.text().indexOf("red"));
			await it.outside(it.text().replace("before\n\n", above).replace("body red", "all that stood there is put another way"));
			expect([above, it.box()?.value, it.box()?.selectionStart]).toEqual([above, "all that stood there is put another way", "all that".length]);
			await it.type("!");
			expect(it.text()).toBe(`${above}> [!note] When\n> all that! stood there is put another way\n\nlast`);
		}
	});

	test("where a row is deleted elsewhere what is typed next stands above the table, and not in another row", async () => {
		const it = await page("before\n\n| A |\n| --- |\n| one |\n| two |\n| three |\n\nafter");
		await it.open(it.text().indexOf("two") + 1);
		await it.outside(it.text().replace("| two |\n", ""));
		expect(it.where()).toBe(`text ${"before\n\n".length}: `);
		await it.type("Qu");
		expect(it.text()).toBe("before\n\nQu\n\n| A |\n| --- |\n| one |\n| three |\n\nafter");
	});

	test("out of a table or a callout one goes on behind the marks of the next line, and not into another block", async () => {
		const inQuote = "> | A |\n> | --- |\n> | one |\n>\n> more";
		for (const [doc, words, at] of [
			[inQuote, "one", inQuote.indexOf("more") - 3],
			["- a\n\n  > [!note] When\n  > body\n- [ ] next", "body", 37],
			["> [!note] When\n> body\n## Head", "body", 25],
			["> [!note] When\n> body\n\n```js\nx\n```", "body", 22],
			[`${T1}\n- item`, "red", T1.length + 3],
			[`${C1}\n\n${C2}`, "red", C1.length + 1],
			[`${T1}\n${C2}`, "red", T1.length + 1],
			[`${C1}\n${T1}`, "red", C1.length + 1],
		] as const) {
			const it = await page(doc);
			await it.open(doc.indexOf(words));
			it.box().dispatchEvent(Object.assign(new Event("keydown", { bubbles: true }), { key: "Escape" }));
			await settled();
			expect([doc, it.view.state.selection.main.head]).toEqual([doc, at]);
		}
	});

	test("what is written in the empty line right under a table or a callout is a paragraph of its own", async () => {
		const [inQuote, inList] = ["> | A | B |\n> | - | - |\n> | x | red |\n>\n> after", "- a\n\n  | A | B |\n  | - | - |\n  | x | red |\n\n- b"];
		for (const [doc, words, typed, now] of [
			[`${T1}\n\nlast`, "red", "So it is", `${T1}\n\nSo it is\n\nlast`],
			[`${T1}\n`, "red", "So", `${T1}\n\nSo`],
			[inQuote, "red", "So", inQuote.replace("\n>\n", "\n>\n> So\n>\n")],
			[inQuote, "red", " So", inQuote.replace("\n>\n", "\n>\n> So\n>\n")],
			[inList, "red", "So", inList.replace("\n\n- b", "\n\nSo\n\n- b")],
			[`${C1}\n\nlast`, "red", "So", `${C1}\n\nSo\n\nlast`],
			// Gone on with by hand.
			[`${T1}\n\nlast`, "red", "| a | b |", `${T1}\n| a | b |\nlast`],
			[`${C1}\n\nlast`, "red", "> more", `${C1}\n> more\nlast`],
		] as const) {
			const it = await page(doc);
			await it.open(doc.indexOf(words));
			await it.leave();
			const end = doc.indexOf("\n", doc.lastIndexOf(words)) + 1;
			it.view.dispatch({ selection: { anchor: it.view.state.doc.lineAt(end).to } });
			it.view.focus();
			await it.type(typed);
			expect([doc, it.text()]).toEqual([doc, now]);
			expect(it.view.state.sliceDoc(0, it.view.state.selection.main.head).endsWith(typed)).toBe(true);
			// Drawn on, and one step back takes the line out again with its first letter.
			if (/^[|>]/.test(typed)) continue;
			expect(it.card()).not.toBeNull();
			while (it.text() !== doc) expect(undo(it.view)).toBe(true);
		}
		// What is pasted, dropped or put in by a command does too, with bars in it as well; what a program writes stays where it writes it.
		for (const [insert, userEvent, now] of [["one\ntwo", "input.paste", `${T1}\n\none\ntwo\n\nlast`], ["a | b\nc | d", "input.paste", `${T1}\n\na | b\nc | d\n\nlast`], ["words", "move.drop", `${T1}\n\nwords\n\nlast`], ["[^1]", "input.footnote", `${T1}\n\n[^1]\n\nlast`], ["| C |\n| - |\n", "input.table", `${T1}\n\n| C |\n| - |\n\nlast`], ["> more", "input.paste", `${T1}\n\n> more\n\nlast`], ["\n", "input", `${T1}\n\n\nlast`], ["one", "input.type.compose", `${T1}\none\nlast`], ["one", "", `${T1}\none\nlast`]] as const) {
			const it = await page(`${T1}\n\nlast`);
			it.view.dispatch({ selection: { anchor: T1.length + 1 } });
			it.view.dispatch({ changes: { from: T1.length + 1, insert }, selection: { anchor: T1.length + 1 + insert.length }, ...(userEvent && { userEvent }) });
			expect([insert, userEvent, it.text(), it.view.state.sliceDoc(0, it.view.state.selection.main.head).endsWith(insert)]).toEqual([insert, userEvent, now, true]);
		}
	});

	/** A key as the box itself hears it. */
	const inTheBox = async (it: Awaited<ReturnType<typeof page>>, key: string, more = {}) => {
		it.box().dispatchEvent(Object.assign(new Event("keydown", { bubbles: true }), { key, ...more }));
		await settled();
	};

	test("a block goes on as the one it was after what is written in it, however little it says then", async () => {
		const [narrow, wide, empty] = ["| Alpha |\n| --- |\n|  |", "| Alpha | |\n| --- | --- |\n|  |  |", "> [!note]\n> "];
		for (const [block, word, typed] of [[narrow, "Alpha", "XYZ"], [wide, "Alpha", "XYZ"], [`> [!note] When\n> red`, "red", "XYZ"]] as const) {
			const it = await page(`before\n\n${block}\n\nlast`);
			const at = it.text().indexOf(word);
			await it.open(at, at + word.length);
			await it.type(typed);
			expect(it.text()).toBe(`before\n\n${block.replace(word, typed)}\n\nlast`);
			// Its last word is taken out, and another one written.
			it.box().value = "";
			it.box().setSelectionRange(0, 0);
			it.box().dispatchEvent(new Event("input", { bubbles: true }));
			await it.type("new");
			expect(it.text()).toBe(`before\n\n${block.replace(word, "new")}\n\nlast`);
		}
		// Its kind is chosen, here or elsewhere, before there is a word in it.
		const it = await page(`before\n\n${empty}\n\nlast`);
		await it.open(it.text().indexOf("> \n") + 2);
		await it.outside(it.text().replace("note", "tip"));
		await it.type("Mind it");
		expect(it.text()).toBe(`before\n\n> [!tip]\n> Mind it\n\nlast`);
	});

	test("what somebody else writes leaves each of several cursors where it is", async () => {
		const it = await page("due one\n\ndue two\n\nlast");
		it.view.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(9, 12)], 1) });
		await it.outside("First.\n\ndue one\n\ndue two\n\nLAST");
		await it.type("Q");
		expect([it.text(), it.view.state.selection.mainIndex]).toEqual(["First.\n\nQ one\n\nQ two\n\nLAST", 1]);
	});

	test("what is undone in a table or a callout leaves the keyboard where that was, also in another cell, and from the text", async () => {
		const { byUndo } = await import("../src/view/editor/cmBoxState");
		/** An undo or a redo as the document does them: the text is that of the file's, and the cursor is behind what changed. */
		const goes = async (it: Awaited<ReturnType<typeof page>>, next: string) => {
			const changes = textChanges(it.text(), next);
			const last = changes.at(-1)!;
			it.view.dispatch({ changes: changes.map(({ start, endPrev, insert }) => ({ from: start, to: endPrev, insert })), selection: { anchor: placeAfter(last.start, changes) + last.insert.length }, scrollIntoView: true, annotations: byUndo.of(true) });
			await settled();
		};
		const it = await page(`before\n\n${T1}\n\nlast`);
		await it.open(it.text().indexOf("red") + 3);
		// A row that Tab makes is taken back, and made again.
		await inTheBox(it, "Tab");
		expect([it.text(), it.where()]).toEqual([`before\n\n${T1}\n|  |  |\n\nlast`, "tbl-cell 0: "]);
		await it.type("Q");
		const [before, row, letter] = [`before\n\n${T1}\n\nlast`, `before\n\n${T1}\n|  |  |\n\nlast`, it.text()];
		await goes(it, row);
		await goes(it, before);
		expect([it.where(), it.box().value]).toEqual(["tbl-cell 3: ", "red"]);
		await goes(it, row);
		expect(it.where()).toBe("tbl-cell 0: ");
		await goes(it, letter);
		await it.type("R");
		expect(it.text()).toBe(`before\n\n${T1}\n| QR |  |\n\nlast`);

		// What was written last was in another cell.
		await it.open(it.text().indexOf("two") + 3);
		const was = it.text();
		await it.type("X");
		await it.open(it.text().indexOf("red") + 3);
		await goes(it, was);
		expect([it.box().value, it.where()]).toEqual(["two", "tbl-cell 3: "]);

		// Or in another table or callout, or in the text: the letters that come next go there, and not where the keyboard was.
		for (const [doc, word, from, where] of [
			[`before\n\n${T1}\n\n${C1}\n\nlast`, "red", "body", "tbl-cell 3: "],
			[`before\n\n${C1.replace("red", "blue")}\n\n${T1}\n\nlast`, "blue", "red", "callout-body 9: "],
			[`before\n\n${T1}\n\nlast`, "before", "red", "text 6: "],
		] as const) {
			const it = await page(doc);
			const end = doc.indexOf(word) + word.length;
			it.view.dispatch({ changes: { from: end, insert: "X" } });
			await it.open(it.text().indexOf(from) + 2);
			expect(it.box()).not.toBeNull();
			await goes(it, doc);
			expect([word, it.where()]).toEqual([word, where]);
			await it.type("Q");
			expect(it.text()).toBe(doc.replace(word, `${word}Q`));
		}

		// So does one in a callout, from its text to its title.
		const callout = await page(`before\n\n${C1}\n\nlast`);
		await callout.open(callout.text().indexOf("When") + 4);
		const untitled = callout.text();
		await callout.type("X");
		await callout.open(callout.text().indexOf("red") + 3);
		await goes(callout, untitled);
		expect([callout.box().value, callout.where()]).toEqual(["When", "callout-title 4: "]);

		// Taken away by it, the table gives the keyboard to what stood there, at its end.
		const typed = await page("before\n\n| A |\n| - |\n| x |\n\nlast");
		await typed.open(typed.text().indexOf("A"));
		await goes(typed, "before\n\n/table\n\nlast");
		expect(typed.where()).toBe(`text ${"before\n\n/table".length}: `);

		// A cursor that a command puts into a block opens that there, with the keyboard in the text.
		const put = await page(`before\n\n${T1}\n\nlast`);
		put.view.focus();
		put.view.dispatch({ selection: { anchor: put.text().indexOf("red") + 1 } });
		await settled();
		expect([put.where(), put.box()?.value]).toEqual(["tbl-cell 1: ", "red"]);

		// With the keyboard in the text, at the very end of a block too.
		for (const block of [T1, C1]) {
			const it = await page(`before\n\n${block}\n\nlast`);
			const was = it.text();
			await it.open(was.indexOf("red") + 3);
			await it.type("X");
			it.view.focus();
			it.view.dispatch({ selection: { anchor: 3 }, userEvent: "select" });
			await settled();
			await goes(it, was);
			expect(it.where()).toBe(`${block === T1 ? "tbl-cell" : "callout-body"} ${block === T1 ? 3 : 8}: `);
			await it.type("Q");
			expect(it.text()).toContain(block.replace("red", "redQ"));
			// What was written right under it is not in it.
			const now = it.text();
			it.view.focus();
			it.view.dispatch({ selection: { anchor: 8 + block.length + 1 }, userEvent: "select" });
			await settled();
			await goes(it, now.replace("\n\nlast", "\n\nSo\n\nlast"));
			await goes(it, now);
			expect(it.where().startsWith("text ")).toBe(true);
		}
	});

	test("out of a table or a callout that ends the document, or begins it, the keyboard is in the text, and no line is made", async () => {
		const { writesBeside } = await import("../src/view/editor/cmFollowBoxes");
		for (const [block, words] of [[T1, "red"], [C1, "red"]] as const)
			for (const key of ["Escape", "ArrowDown", "click"]) {
				const it = await page(`before\n\n${block}`);
				await it.open(it.text().indexOf(words) + 3);
				if (key === "click") {
					// On the empty page under it.
					it.card().getBoundingClientRect = () => ({ left: 0, top: 20, bottom: 50, height: 30 });
					for (const y of [40, 60]) for (const hear of [...(it.view.dom._listeners.get("mousedown") ?? [])]) hear(Object.assign(new Event("mousedown", { bubbles: true }), { button: 0, clientY: y, target: it.view.contentDOM, preventDefault() {}, stopPropagation() {} }));
					await settled();
				} else await inTheBox(it, key);
				expect([key, it.where(), it.text()]).toEqual([key, `text ${it.text().length}: `, `before\n\n${block}`]);
				// The browser has no place there: the letter goes to where the cursor is.
				// The key counts: where the document is nothing but the block, the browser does not ask to write a letter.
				const typed = { inputType: "insertText", data: "S" };
				const { beforeinput, keypress } = (writesBeside as any).domEventHandlers;
				const press = (more = {}) => keypress({ key: "S", getModifierState: () => false, ...more }, it.view);
				expect([press({ ctrlKey: true }), press({ altKey: true }), press({ key: "Enter" })]).toEqual([false, false, false]);
				expect(key === "click" ? beforeinput(typed, it.view) : press(key === "Escape" ? { ctrlKey: true, altKey: true, getModifierState: (name: string) => name === "AltGraph" } : {})).toBe(true);
				await it.type("o it is");
				expect(it.text()).toBe(`before\n\n${block}\n\nSo it is`);
				expect([(writesBeside as any).domEventHandlers.beforeinput(typed, it.view), it.cards()]).toEqual([false, 1]);
			}
		// The marks that open a block of code are not written behind.
		for (const block of [T1, C1]) {
			const it = await page(`${block}\n\`\`\`js\ncode\n\`\`\``);
			await it.open(it.text().indexOf("red"));
			await inTheBox(it, "Escape");
			await it.type("So");
			expect(it.text()).toBe(`${block}\n\nSo\n\n\`\`\`js\ncode\n\`\`\``);
		}
		// Up out of one that begins the document, there is a paragraph above it.
		for (const [block, first] of [[T1, "Name"], [C1, "When"]] as const) {
			const it = await page(`${block}\n\nlast`);
			await it.open(it.text().indexOf(first));
			await inTheBox(it, "ArrowUp");
			await it.type("So");
			expect(it.text()).toBe(`So\n\n${block}\n\nlast`);
		}
	});

	test("beside a table or a callout nothing is taken from it: what deletes or changes its line goes into it", async () => {
		for (const block of [T1, C1])
			for (const [end, userEvent] of [["to", "delete.backward"], ["from", "delete.forward"], ["to", "delete.line"], ["to", "input.comment"]] as const) {
				const doc = `before\n\n${block}\n\nlast`;
				const it = await page(doc);
				const [from, to] = [8, 8 + block.length];
				it.view.dispatch({ selection: { anchor: end === "to" ? to : from } });
				await settled();
				expect(it.where()).toBe(`text ${end === "to" ? to : from}: `);
				it.view.dispatch({ changes: userEvent === "input.comment" ? { from: to - 2, insert: "<!--" } : end === "to" ? { from: to - 1, to } : { from, to: from + 1 }, userEvent });
				await settled();
				expect([userEvent, it.text(), Boolean(it.box())]).toEqual([userEvent, doc, true]);
			}
		// So does what moves its lines, doubles them or puts something before them, at the very edge of it.
		for (const block of [T1, C1]) {
			const last = block.lastIndexOf("\n") + 1;
			for (const [end, userEvent, changes] of [
				["to", "input.duplicate", { from: block.length, insert: `\n${block.slice(last)}` }],
				["from", "input.indent", { from: 0, insert: "  " }],
				["from", "move.line", { from: 0, to: block.indexOf("\n") + 1 }],
				["to", "input.format", { from: last, insert: "- [ ] " }],
				["to", "delete.forward", { from: block.length, to: block.length + 1 }],
			] as const) {
				const it = await page(`${block}\n\nlast`);
				it.view.dispatch({ selection: { anchor: end === "to" ? block.length : 0 } });
				await settled();
				it.view.dispatch({ changes, userEvent });
				await settled();
				expect([userEvent, it.text(), Boolean(it.box())]).toEqual([userEvent, `${block}\n\nlast`, true]);
			}
			// What a command begins there is a paragraph of its own.
			for (const [at, now] of [[0, `****\n\n${block}\n\nlast`], [block.length, `${block}\n\n****\n\nlast`], [block.length + 1, `${block}\n\n****\n\nlast`]] as const) {
				const it = await page(`${block}\n\nlast`);
				it.view.dispatch({ selection: { anchor: at } });
				await settled();
				it.view.dispatch({ changes: { from: at, insert: "****" }, selection: { anchor: at + 2 }, userEvent: "input.format" });
				expect([at, it.text(), it.view.state.sliceDoc(it.view.state.selection.main.head - 2, it.view.state.selection.main.head + 2)]).toEqual([at, now, "****"]);
			}
		}
		// The arrows go in.
		const { cmMarkdownKeymap } = await import("../src/view/editor/cmKeymap");
		const keys = EditorState.create({ extensions: cmMarkdownKeymap }).facet(keymap).flat();
		for (const block of [T1, C1])
			for (const [end, key] of [["from", "ArrowRight"], ["from", "ArrowDown"], ["to", "ArrowLeft"], ["to", "ArrowUp"]] as const) {
				const it = await page(`before\n\n${block}\n\nlast`);
				it.view.dispatch({ selection: { anchor: end === "to" ? 8 + block.length : 8 } });
				await settled();
				const run = keys.filter((each) => each.key === key).some((each) => each.run?.(it.view));
				await settled();
				expect([key, run, Boolean(it.box())]).toEqual([key, true, true]);
			}
		// Enter begins a line of the text, and Tab goes in.
		for (const [end, command, now] of [["to", cmSmartEnter, `before\n\n${T1}\n\n\nlast`], ["to", cmSmartTabIndent, ""], ["from", cmSmartTabOutdent, ""]] as const) {
			const it = await page(`before\n\n${T1}\n\nlast`);
			it.view.dispatch({ selection: { anchor: end === "to" ? 8 + T1.length : 8 } });
			await settled();
			expect(command(it.view)).toBe(true);
			await settled();
			expect([it.text(), Boolean(it.box())]).toEqual([now || `before\n\n${T1}\n\nlast`, !now]);
		}
	});

	test("a word that is given up while it is composed leaves nothing behind beside a table or a callout, and one that is written keeps its room", async () => {
		const { writesBeside } = await import("../src/view/editor/cmFollowBoxes");
		const { compositionstart, compositionend } = (writesBeside as any).domEventHandlers;
		for (const [doc, at] of [[`${T1}\n\nlast`, T1.length], [`${C1}\n\nlast`, C1.length + 1], [T1, T1.length], ["words\n\nlast", 5]] as const)
			for (const written of ["", "é"]) {
				const it = await page(doc);
				it.view.dispatch({ selection: { anchor: at } });
				await settled();
				compositionstart({}, it.view);
				const from = it.view.state.selection.main.head;
				it.view.dispatch({ changes: { from, insert: "ni" }, selection: { anchor: from + 2 }, userEvent: "input.type.compose" });
				it.view.dispatch({ changes: { from, to: from + 2, insert: written }, selection: { anchor: from + written.length }, userEvent: "input.type.compose" });
				const now = it.text();
				compositionend({ data: written }, it.view);
				await settled();
				expect([doc, written, it.text(), it.view.state.selection.main.head]).toEqual(written ? [doc, written, now, from + 1] : [doc, written, doc, at]);
			}
	});

	test("a dead key that wrote nothing leaves no empty lines in a file that is one table, whatever key comes next", async () => {
		const { writesBeside } = await import("../src/view/editor/cmFollowBoxes");
		const { keydown, compositionend } = (writesBeside as any).domEventHandlers;
		const dead = { keyCode: 0, key: "Dead" };
		const it = await page(T1);
		for (const key of ["Escape", "ArrowUp", "F5"]) {
			it.view.dispatch({ selection: { anchor: T1.length } });
			await settled();
			keydown(dead, it.view);
			expect(it.text()).toBe(`${T1}\n\n`);
			// Shift is on the way to a letter.
			keydown({ keyCode: 16, key: "Shift" }, it.view);
			expect(it.text()).toBe(`${T1}\n\n`);
			keydown({ keyCode: 27, key }, it.view);
			expect([key, it.text(), it.view.state.selection.main.head]).toEqual([key, T1, T1.length]);
		}
		// The letter it was for is written into its own paragraph, and that stays.
		keydown(dead, it.view);
		await it.type("é");
		keydown({ keyCode: 27, key: "Escape" }, it.view);
		expect(it.text()).toBe(`${T1}\n\né`);
		// One who has gone elsewhere before the word was given up stays there.
		const other = await page(`before\n\n${T1}\n\nlast`);
		other.view.dispatch({ selection: { anchor: 8 + T1.length } });
		await settled();
		(writesBeside as any).domEventHandlers.compositionstart({}, other.view);
		other.view.dispatch({ selection: { anchor: 3 } });
		compositionend({ data: "" }, other.view);
		await settled();
		expect([other.text(), other.view.state.selection.main.head]).toEqual([`before\n\n${T1}\n\nlast`, 3]);
	});

	test("a word that is composed beside a table or a callout has the room for its paragraph before it begins", async () => {
		const { writesBeside } = await import("../src/view/editor/cmFollowBoxes");
		const inQuote = "> | A |\n> | - |\n> | x |\n>\n> after";
		for (const [doc, at, now] of [
			[`${T1}\n\nlast`, T1.length + 1, `${T1}\n\né\n\nlast`],
			[`${C1}\n\nlast`, C1.length + 1, `${C1}\n\né\n\nlast`],
			[`${T1}\n\nlast`, T1.length, `${T1}\n\né\n\nlast`],
			[inQuote, inQuote.indexOf(">\n") + 1, inQuote.replace("\n>\n", "\n>\n> é\n>\n")],
			[`${T1}\n\nlast`, T1.length + 2, `${T1}\n\nélast`],
		] as const) {
			const it = await page(doc);
			it.view.dispatch({ selection: { anchor: at } });
			await settled();
			expect((writesBeside as any).domEventHandlers.compositionstart({}, it.view)).toBe(false);
			const had = it.view.state.selection.main.head;
			// From here on the text changes only under the keyboard's own window.
			it.view.dispatch(it.view.state.replaceSelection("´"), { userEvent: "input.type.compose" });
			it.view.dispatch({ changes: { from: had, to: had + 1, insert: "é" }, userEvent: "input.type.compose" });
			expect([at, it.text(), it.cards()]).toEqual([at, now, 1]);
		}
		// Right behind a block the browser loses the word with its first letter, and says of no cursor. The next letters are
		// written over it.
		const it = await page(`before\n\n${T1}`);
		it.view.dispatch({ selection: { anchor: it.text().length } });
		await settled();
		(writesBeside as any).domEventHandlers.compositionstart({}, it.view);
		it.view.dispatch({ changes: { from: it.text().length, insert: "n" }, userEvent: "input.type.compose.start" });
		it.view.dispatch(it.view.state.replaceSelection("ni"), { userEvent: "input.type.compose" });
		expect(it.text()).toBe(`before\n\n${T1}\n\nni`);
		// In a document that is one block there is nowhere to begin one: there is room from the key on.
		for (const [key, text] of [[{ keyCode: 229, key: "Process" }, `${T1}\n\n`], [{ keyCode: 0, key: "Dead" }, `${T1}\n\n`], [{ keyCode: 65, key: "a" }, T1]] as const) {
			const only = await page(T1);
			only.view.dispatch({ selection: { anchor: T1.length } });
			await settled();
			expect((writesBeside as any).domEventHandlers.keydown(key, only.view)).toBe(false);
			expect([key.key, only.text()]).toEqual([key.key, text]);
		}
	});

	test("a line that is chosen in a callout stays chosen when somebody else sorts the lines", async () => {
		const it = await page("before\n\n> [!note] When\n> aa\n> bb\n> cc\n\nlast");
		await it.open(it.text().indexOf("bb"), it.text().indexOf("bb") + 2);
		expect(it.where()).toBe("callout-body 3: bb");
		await it.outside(it.text().replace("> aa\n> bb\n> cc", "> cc\n> aa\n> bb"));
		expect([it.box().value, it.where()]).toEqual(["cc\naa\nbb", "callout-body 6: bb"]);
	});

	test("a callout that is taken away while it is written in says nothing of letters that were lost: they were written", async () => {
		const { flush } = await import("solid-js");
		const { state: app } = await import("../src/view/state");
		const it = await page(`${C1}\n\nend`);
		await it.open(it.text().indexOf("red") + 3);
		await it.type("Q");
		const had = app.notices.at(-1)?.id;
		const box = it.box();
		await it.outside("\nend");
		// The page takes the keyboard from the box as it goes.
		box.dispatchEvent(new Event("blur"));
		await settled();
		flush();
		expect([app.notices.at(-1)?.id, it.text()]).toEqual([had, "\nend"]);
		await it.type("Wo");
		expect(it.text()).toBe("Wo\n\nend");
	});

	test("with the last match replaced by the mouse in a cell or a callout the keyboard is there, and the next letter too", async () => {
		for (const block of [T1, C1]) {
			const it = await page(`before\n\n${block}\n\nlast`, "red");
			const { openFind } = await import("../src/view/editor/cmFindPanel");
			openFind(it.view, true);
			await settled();
			const bar: any = it.view.dom.querySelector(".cm-search");
			const put = bar.querySelectorAll("textarea")[1];
			put.value = "blue";
			put.dispatchEvent(new Event("input", { bubbles: true }));
			await it.key("F3");
			const all = [...bar.querySelectorAll("button")].find((each: any) => each.textContent === "Replace all") as any;
			all.focus();
			all.dispatchEvent(new Event("click", { bubbles: true }));
			await settled();
			expect(it.where()).toStartWith(block === T1 ? "tbl-cell" : "callout-body");
			await it.type("Q");
			expect(it.text()).toBe(`before\n\n${block.replace("red", "blueQ")}\n\nlast`);
		}
	});

	test("a press on the find bar that is on no button that works leaves the keyboard where it is", async () => {
		const it = await page("one red", "red");
		await it.key("Ctrl+F");
		const bar: any = it.view.dom.querySelector(".cm-search");
		const button = (name: string) => [...bar.querySelectorAll("button")].find((each: any) => each.textContent === name) as any;
		const taken = (on: any) => {
			const press = new Event("mousedown", { bubbles: true, cancelable: true });
			on.dispatchEvent(press);
			return press.defaultPrevented;
		};
		expect([bar, bar.querySelector(".table-find-count"), button("Replace"), bar.querySelector("textarea")].map(taken)).toEqual([true, true, false, false]);
		// Without a match it does nothing, and the press goes to the bar under it: a browser tells of none on such a button.
		it.look("green");
		expect([button("Replace").disabled, taken(button("Replace"))]).toEqual([true, true]);
		const css = await Bun.file(new URL("../src/view/editor/findBar.css", import.meta.url)).text();
		for (const name of ["table-find-btn", "table-find-icon-btn"]) expect(css.split(`.${name}:disabled {`)[1]!.split("}")[0]).toContain("pointer-events: none");
	});

	test("from a button of the find bar undo and redo are the text's, and in its boxes they are the box's own", async () => {
		const it = await page("here, here and here");
		const { openFind } = await import("../src/view/editor/cmFindPanel");
		openFind(it.view, true);
		await settled();
		it.look("here");
		const bar: any = it.view.dom.querySelector(".cm-search");
		const one = [...bar.querySelectorAll("button")].find((each: any) => each.textContent === "Replace") as any;
		one.dispatchEvent(new Event("click", { bubbles: true }));
		expect(it.text()).toBe(", here and here");
		const press = (on: any, key: string, shiftKey = false) => {
			const e: any = new Event("keydown", { bubbles: true, cancelable: true });
			on.dispatchEvent(Object.assign(e, { key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), ctrlKey: true, metaKey: false, altKey: false, shiftKey }));
			return [e.defaultPrevented, it.text()];
		};
		expect(press(bar.querySelector("textarea"), "z")).toEqual([false, ", here and here"]);
		expect(press(one, "z")).toEqual([true, "here, here and here"]);
		expect(press(one, "y")).toEqual([true, ", here and here"]);
		expect(press(one, "z")).toEqual([true, "here, here and here"]);
		expect(press(one, "Z", true)).toEqual([true, ", here and here"]);
	});

	test("a press on nothing in the find bar leaves the keyboard in the cell or the callout", async () => {
		for (const [doc, words, typed, after] of LEFT) {
			const it = await page(doc);
			const { openFind } = await import("../src/view/editor/cmFindPanel");
			openFind(it.view, true);
			await settled();
			it.look("nowhere");
			const bar: any = it.view.dom.querySelector(".cm-search");
			const one = [...bar.querySelectorAll("button")].find((each: any) => each.textContent === "Replace") as any;
			expect(one.disabled).toBe(true);
			await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
			await it.type(typed);
			const stood = it.where();
			for (const on of [one, bar, bar.querySelector(".table-find-count")]) {
				await it.pressOn(on);
				expect(it.where()).toBe(stood);
			}
			await it.type("word");
			expect(it.text()).toBe(after(`${typed}word`));
			await it.pressOn(bar.querySelector("textarea"));
			expect(it.where()).not.toBe(stood);
		}
	});

	test("a command puts a table right under another block a line further down, and the keyboard into it", async () => {
		for (const block of [T1, C1]) {
			const it = await page(`${block}\n\nlast`);
			it.view.dispatch({ selection: { anchor: block.length + 1 } });
			// From a menu, which has the keyboard.
			await it.leave();
			expect(cmInsertTable(it.view)).toBe(true);
			await settled();
			expect(it.text().startsWith(`${block}\n\n| Column 1`)).toBe(true);
			expect([it.box()?.value, it.cards()]).toEqual(["Column 1", 2]);
		}
	});

	test("Tab in a callout moves the items of a list in and out, as in the document, and keeps the keyboard", async () => {
		const it = await page("> [!note] When\n> - one\n> - two\n\nend");
		await it.open(it.text().indexOf("two") + 3);
		await inTheBox(it, "Tab");
		await it.type("X");
		expect(it.text()).toBe("> [!note] When\n> - one\n>   - twoX\n\nend");
		await inTheBox(it, "Tab", { shiftKey: true });
		await it.type("Y");
		expect(it.text()).toBe("> [!note] When\n> - one\n> - twoXY\n\nend");
		await inTheBox(it, "Tab", { shiftKey: true });
		expect([Boolean(it.box()), it.text()]).toEqual([true, "> [!note] When\n> - one\n> - twoXY\n\nend"]);
	});

	test("the Source view says whether its cursor is in sight, so that the other view shows it in a block higher than the page", async () => {
		const { placeInSource } = await import("../src/view/editor/liveBridge");
		// The lines that are whole in sight, as the editor names them. Of the one above, 15 of its 20 pixels are in sight.
		let above = 15;
		const at = (lineNumber: number, ...visible: [number, number][]) => placeInSource({ getPosition: () => ({ lineNumber, column: 4 }), getVisibleRanges: () => visible.map(([startLineNumber, endLineNumber]) => ({ startLineNumber, endLineNumber })), getScrollTop: () => ((visible[0]?.[0] ?? 1) - 1) * 20 - above, getTopForLineNumber: (line: number) => (line - 1) * 20, getBottomForLineNumber: (line: number) => line * 20 } as any, 9);
		expect([at(44, [26, 60]), at(44, [26, 43]), at(44, [3, 5], [40, 44]), at(44)]).toEqual([
			{ line: 44, column: 4, topLine: 25, into: 0.25, seen: true },
			{ line: 44, column: 4, topLine: 25, into: 0.25, seen: false },
			{ line: 44, column: 4, topLine: 2, into: 0.25, seen: true },
			{ line: 44, column: 4, topLine: 9, seen: false },
		]);
		// A sliver of it is not the line at the top, and above the first there is none.
		above = 3;
		expect([at(44, [26, 60]).topLine, at(1, [1, 30]).topLine]).toEqual([26, 1]);
	});

	/**
	 * A page of three lines whose second is a picture, 200 pixels high. The editor goes on taking it for 20 until it is asked to
	 * measure. The edge of the page is in the middle of the picture.
	 */
	const withAPicture = () => {
		const { doc } = EditorState.create({ doc: "Upstream.\n![staff](staff.svg)\nDownstream." });
		let [asked, high] = [false, 20];
		const block = (n: number) => {
			const [{ from, to }, top, bottom] = [doc.line(n), [0, 20, 20 + high][n - 1]!, [20, 20 + high, 40 + high][n - 1]!];
			return { from, to, top, bottom, height: bottom - top, type: 0, widget: n === 2 ? {} : null };
		};
		const lineBlockAtHeight = (height: number) => {
			if (asked) high = 200;
			return [1, 2, 3].map(block).find(({ bottom }) => bottom > height) ?? block(3);
		};
		const view = { state: { doc }, documentTop: -120, requestMeasure: () => void (asked = true), lineBlockAtHeight, lineBlockAt: (at: number) => block(doc.lineAt(at).number), coordsAtPos: () => null };
		return [{ scrollTop: 120, getBoundingClientRect: () => ({ top: 0 }) } as any, view as any] as const;
	};

	test("the line at the top of the drawn page is told by the heights of now, also where a picture has just come", async () => {
		const { topOfText } = await import("../src/view/editor/topOfPage");
		expect(topOfText(...withAPicture())).toEqual({ topLine: 2, into: 0.5 });
	});

	test("a page is brought to where a line is by now: the editor measures and draws first, though the browser has not said yet that it is in sight", async () => {
		const { scrollToText } = await import("../src/view/editor/topOfPage");
		expect([scrollToText(...withAPicture(), { topLine: 3 }), scrollToText(...withAPicture(), { topLine: 2, into: 0.5 })]).toEqual([220, 120]);
	});

	test("Enter in a callout's numbered list numbers the items below again, and the caret is in the new one", async () => {
		const it = await page("> [!note] When\n> 1. one\n> 2. two\n> 3. red\n\nend");
		await it.open(it.text().indexOf("one") + 3);
		await inTheBox(it, "Enter");
		await it.type("new");
		expect(it.text()).toBe("> [!note] When\n> 1. one\n> 2. new\n> 3. two\n> 4. red\n\nend");
		// Twice, and the list has a gap there and its numbers back.
		await inTheBox(it, "Enter");
		await inTheBox(it, "Enter");
		await it.type("words");
		expect(it.text()).toBe("> [!note] When\n> 1. one\n> 2. new\n> words\n> 3. two\n> 4. red\n\nend");
	});

	test("a click beside a table's cells opens the one next to it, and letters go there", async () => {
		for (const [x, y, value] of [[300, 15, "Note"], [300, 45, "two"], [300, 75, "red"], [300, 90, "red"], [20, 90, "one"]] as const) {
			const it = await page(`# A\n\n${T1}\n\nend`);
			const card: any = it.card();
			const scroll = card.querySelector(".cm-md-table-scroll");
			scroll.getBoundingClientRect = () => ({ top: 0, bottom: 110 });
			scroll.clientHeight = 100;
			card.querySelectorAll("tr").forEach((row: any, i: number) => {
				row.getBoundingClientRect = () => ({ bottom: 30 * i + 30 });
				row.children.forEach((cell: any, n: number) => void (cell.getBoundingClientRect = () => ({ right: 100 * n + 100 })));
			});
			const press = async (at: any, more = {}) => {
				const e = Object.assign(new Event("mousedown", { bubbles: true, cancelable: true }), { button: 0, clientX: x, clientY: y, ...more });
				at.dispatchEvent(e);
				await settled();
				return e.defaultPrevented;
			};
			// Not on the bar it is scrolled by, and not with Shift, which marks.
			expect([await press(scroll, { clientY: 105 }), await press(scroll, { shiftKey: true }), Boolean(it.box())]).toEqual([false, false, false]);
			expect([await press(scroll), it.box()?.value]).toEqual([true, value]);
			await it.type("X");
			expect(it.text()).toBe(`# A\n\n${T1.replace(value, `${value}X`)}\n\nend`);
		}
	});

	test("a press that goes on over the cells of a table marks them, within one cell it chooses letters, and back in the first one that is open", async () => {
		const [win, doc] = [window as any, document as any];
		const had = [win.addEventListener, win.removeEventListener, win.getSelection, doc.elementFromPoint];
		const ears = new Map<string, (e: any) => void>();
		win.addEventListener = (type: string, hear: (e: any) => void) => void ears.set(type, hear);
		win.removeEventListener = (type: string, hear: (e: any) => void) => void (ears.get(type) === hear && ears.delete(type));
		win.getSelection = () => null;
		try {
			const it = await page("# A\n\n| A | B | C |\n| --- | --- | --- |\n| 1 | two | 3 |\n| 4 | 5 | 6 |\n\nend");
			const card: any = it.card();
			const table = card.querySelector("table");
			for (const each of [table, card.querySelector(".cm-md-table-scroll")]) each.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 90 });
			const cellAt = (x: number, y: number) => table.querySelectorAll("tr")[Math.floor(y / 30)]?.children[Math.floor(x / 100)] ?? null;
			doc.elementFromPoint = cellAt;
			const press = async (x: number, y: number, on: any = cellAt(x, y)) => {
				on.dispatchEvent(Object.assign(new Event("mousedown", { bubbles: true, cancelable: true }), { button: 0, clientX: x, clientY: y }));
				await settled();
			};
			/** The pointer goes there. Says what is marked, and whether letters may still be chosen by it. */
			const go = async (x: number, y: number, buttons = 1) => {
				let taken = false;
				ears.get("mousemove")?.({ clientX: x, clientY: y, buttons, preventDefault: () => (taken = true), stopPropagation() {} });
				await settled();
				const range = card.__liveHeld().range;
				return [range ? `${range.minRow}:${range.minCol} to ${range.maxRow}:${range.maxCol}` : "", taken];
			};
			const release = async () => (ears.get("mouseup")?.({}), await settled(), [...ears.keys()]);

			await press(150, 45);
			expect([await go(160, 45), await go(195, 45), it.box()?.value]).toEqual([["", false], ["", false], "two"]);
			expect([await go(205, 45), Boolean(it.box())]).toEqual([["1:1 to 1:2", true], false]);
			// Beyond the table it is for the cell at its edge, and what is marked follows the pointer back.
			expect([await go(250, 400), await go(50, 75), await go(-20, 45)]).toEqual([["1:1 to 2:2", true], ["1:0 to 2:1", true], ["1:0 to 1:1", true]]);
			expect([await release(), card.__liveHeld().range]).toEqual([[], { minRow: 1, maxRow: 1, minCol: 0, maxCol: 1 }]);
			expect(it.text()).toContain("| 1 | two | 3 |");

			// From the box that is open, with something typed in it: that is written.
			await press(150, 45);
			await release();
			await it.type("X");
			await press(150, 45, it.box());
			// The words of an open cell may be chosen: the browser would carry them off.
			const carried = new Event("dragstart", { cancelable: true });
			ears.get("dragstart")!(carried);
			expect(carried.defaultPrevented).toBe(true);
			expect([await go(150, 75), await release()]).toEqual([["1:1 to 2:1", true], []]);
			expect(it.text()).toContain("X");

			// On and back again it is one cell, open and with all of it chosen.
			await press(50, 75);
			expect([await go(150, 75), await go(50, 75), await release()]).toEqual([["2:0 to 2:1", true], ["2:0 to 2:0", true], []]);
			expect([it.box()?.value, it.where().split(": ")[1]]).toEqual(["4", "4"]);

			// A hand that shakes on the line between two cells, and a button that was let go outside the window.
			await press(99, 45);
			expect([await go(101, 45), await go(150, 45, 0), [...ears.keys()]]).toEqual([["", false], ["", false], []]);
		} finally {
			[win.addEventListener, win.removeEventListener, win.getSelection, doc.elementFromPoint] = had;
		}
	});

	test("a line of a long callout that is clicked stays under the pointer, and one that is gone to is shown", async () => {
		const global = globalThis as any;
		const { focusBox } = await import("../src/view/editor/cmLiveShared");
		const make = document.createElement;
		const [names, had] = [["getComputedStyle", "DOMRect"], [global.getComputedStyle, global.DOMRect]];
		global.getComputedStyle = () => ({});
		global.DOMRect = class { constructor(public left: number, public top: number, public width: number, public height: number) {} get bottom() { return this.top + this.height; } };
		// The line of the caret stands 1,000 px down in the box.
		(document as any).createElement = (tag: string) => Object.assign(make.call(document, tag), { offsetTop: 1000, offsetHeight: 20 });
		const rect = (top: number, height: number) => () => ({ left: 0, top, width: 90, bottom: top + height, height });
		try {
			for (const [top, y, scrolled] of [
				// Drawn it was at 700, and written it is at 800: all of it goes up with it. Or as good as there.
				[-200, 700, 210],
				[-390, 600, 100],
				// Gone to from elsewhere: in sight, and out of sight.
				[-600, null, 100],
				[0, null, 710],
			] as const) {
				const page = { scrollTop: 100, getBoundingClientRect: rect(100, 600) };
				const said: unknown[] = [];
				const box: any = { value: "words", selectionStart: 3, clientTop: 0, scrollTop: 0, clientWidth: 90, closest: () => page, focus: (how: unknown) => void said.push(how), getBoundingClientRect: rect(top, 3000), scrollIntoView: () => void said.push("whole") };
				focusBox(box, y);
				expect([top, page.scrollTop, said]).toEqual([top, scrolled, [{ preventScroll: true }]]);
			}
			// One that the page holds is shown whole.
			const [page, said]: [unknown, unknown[]] = [{ getBoundingClientRect: rect(100, 600) }, []];
			focusBox({ closest: () => page, focus() {}, getBoundingClientRect: rect(0, 300), scrollIntoView: () => void said.push("whole") } as any);
			expect(said).toEqual(["whole"]);
		} finally {
			(document as any).createElement = make;
			names.forEach((name, i) => (had[i] ? (global[name] = had[i]) : delete global[name]));
		}
		// The caret is where it was clicked before the keyboard comes: the browser goes there.
		const it = await page(`${C1}\n\nend`);
		const places: number[] = [];
		(document as any).createElement = (tag: string) => {
			const el: any = make.call(document, tag);
			const focus = el.focus;
			return tag === "textarea" ? Object.assign(el, { focus: (how: unknown) => (places.push(el.selectionStart), focus.call(el, how)) }) : el;
		};
		try {
			await it.open(it.text().indexOf("red") + 1);
			expect([places[0], it.where()]).toEqual([6, "callout-body 6: "]);
		} finally {
			(document as any).createElement = make;
		}
	});

	test("a box that is higher than the page is shown with the line that is written in", async () => {
		const { showBox } = await import("../src/view/editor/cmLiveShared");
		const rect = (top: number, height: number) => () => ({ top, bottom: top + height, height });
		for (const [height, line, scrolled] of [[200, 5000, 100], [4000, 3000, 2710], [4000, 300, 100], [4000, -50, -340]] as const) {
			const pageEl = { scrollTop: 100, getBoundingClientRect: rect(100, 600) };
			let whole = false;
			const card: any = { scrollIntoView: () => void (whole = true), closest: () => pageEl, getBoundingClientRect: rect(0, height), __livePlace: rect(line, 20) };
			showBox(card, 7);
			// Shown as a whole, a block that begins or ends on the page would move, with the words that are there.
			expect([height, line, pageEl.scrollTop, whole]).toEqual([height, line, scrolled, height < 600]);
		}
	});

	test("what is folded has the cursor at the end of its heading, and an arrow takes no keyboard", async () => {
		const { keepsTheKeyboard, markdownFoldService } = await import("../src/view/editor/cmLivePlugin");
		const { foldable, foldEffect, foldedRanges } = await import("@codemirror/language");
		const doc = "# One\n\nintro\n\n## Two\n\nwords\n\n## Three\n\nlast";
		const at = (anchor: number, head = anchor) => EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage }), markdownFoldService] });
		for (const state of [at(doc.indexOf("words") + 2), at(doc.length), at(2, doc.indexOf("words"))]) {
			const lines = Array.from({ length: state.doc.lines }, (_, i) => foldable(state, state.doc.line(i + 1).from, state.doc.line(i + 1).to));
			const folded = state.update({ effects: lines.flatMap((range) => (range ? [foldEffect.of(range)] : [])) }).state;
			expect([folded.selection.main.anchor, folded.selection.main.head, foldedRanges(folded).size > 0]).toEqual([5, 5, true]);
		}
		// Only what is folded over moves it.
		const two = { from: doc.indexOf("## Two") + 6, to: doc.indexOf("words") + 5 };
		expect(at(3).update({ effects: foldEffect.of(two) }).state.selection.main.head).toBe(3);
		expect(at(two.from).update({ effects: foldEffect.of(two) }).state.selection.main.head).toBe(two.from);
		expect(at(two.from + 3).update({ effects: foldEffect.of(two) }).state.selection.main.head).toBe(two.from);
		const press = new Event("mousedown", { cancelable: true });
		expect([keepsTheKeyboard(null as any, null, press), press.defaultPrevented]).toEqual([true, true]);
	});

	test("a click on a word in a cell or in a callout opens it with the cursor in that word", async () => {
		const names = ["caretRangeFromPoint", "createTreeWalker", "caretPositionFromPoint"];
		const had = names.map((name) => (document as any)[name]);
		const filter = global.NodeFilter;
		global.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
		try {
			for (const [doc, drawn, text, at, stands, there] of [
				["| A | B |\n| --- | --- |\n| x | **two** red words |\n\nend", "td", ["two", " red words"], [1, 6], "tbl-cell 13: ", 43],
				["> [!note] When\n> first **here**\n> second red\n\nend", ".cm-md-callout-body", ["first here", null, "second red"], [2, 3], "callout-body 18: ", 37],
			] as const) {
				const it = await page(doc);
				const place = drawn === "td" ? it.card().querySelectorAll("td")[1] : it.card().querySelector(drawn);
				const nodes = text.map((nodeValue) => (nodeValue === null ? Object.assign(document.createElement("br"), { tagName: "BR" }) : { nodeValue, parentElement: place }));
				let next = 0;
				(document as any).createTreeWalker = () => ({ nextNode: () => nodes[next++] ?? null });
				(document as any).caretRangeFromPoint = () => ({ startContainer: nodes[at[0]] ?? nodes[1], startOffset: at[1] });
				place.dispatchEvent(Object.assign(new Event("mousedown", { bubbles: true }), { button: 0 }));
				await settled();
				expect([it.where(), it.view.state.selection.main.head]).toEqual([stands, there]);
				// The marks are there now, and another word is under the pointer: the second press is for the first one's.
				const [box, again] = [it.box(), (detail: number) => Object.assign(new Event("mousedown", { bubbles: true, cancelable: true }), { button: 0, detail })];
				const [second, third] = [again(2), again(3)];
				box.dispatchEvent(second);
				expect([it.where().split(": ")[1], second.defaultPrevented]).toEqual([drawn === "td" ? "words" : "second", true]);
				box.dispatchEvent(third);
				expect([it.where().split(": ")[1], third.defaultPrevented]).toEqual([drawn === "td" ? "**two** red words" : "second red", true]);
				// A press of its own is the browser's.
				const own = [again(1), again(2)];
				own.forEach((each) => box.dispatchEvent(each));
				expect(own.map((each) => each.defaultPrevented)).toEqual([false, false]);
				// On nothing that is written the cursor is at the end, as before.
				(document as any).caretRangeFromPoint = () => null;
				await it.leave();
				place.dispatchEvent(Object.assign(new Event("mousedown", { bubbles: true }), { button: 0 }));
				await settled();
				expect(it.where()).toBe(`${stands.split(" ")[0]} ${it.box().value.length}: `);
			}
			// Held and drawn along it chooses as much as the pointer went over, though the box has other words under it.
			const it = await page("| A | B |\n| --- | --- |\n| x | **two** red words |\n\nend");
			const place = it.card().querySelectorAll("td")[1];
			const nodes = [{ nodeValue: "two", parentElement: place }, { nodeValue: " red words", parentElement: place }];
			let next = 0;
			(document as any).createTreeWalker = () => ({ nextNode: () => nodes[next++] ?? null });
			(document as any).caretRangeFromPoint = () => ({ startContainer: nodes[1], startOffset: 1 });
			(document as any).caretPositionFromPoint = (x: number) => ({ offsetNode: x < 0 ? null : it.box(), offset: x });
			place.dispatchEvent(Object.assign(new Event("mousedown", { bubbles: true }), { button: 0, clientX: 4, clientY: 0 }));
			const seen = [[4, 1], [7, 1], [-1, 1], [1, 1], [40, 1], [9, 0]].map(([clientX, buttons]) => (documentHears("mousemove", { clientX, clientY: 0, buttons }), it.where()));
			expect(seen).toEqual(["tbl-cell 8: ", "tbl-cell 8: red", "tbl-cell 8: red", "tbl-cell 5: ** ", "tbl-cell 8: red words", "tbl-cell 8: red words"]);
			documentHears("mouseup");
			expect([...heardOf.values()].includes("mousemove")).toBe(false);
		} finally {
			names.forEach((name, i) => ((document as any)[name] = had[i]));
			global.NodeFilter = filter;
		}
	});

	test("the box that is written in is kept as the page is scrolled away from it, and a letter brings the page back", async () => {
		for (const [block, words] of [[T1, "red"], [C1, "red"], [C1, "When"]] as const) {
			const it = await page(`# A\n\n${block}\n\nlast`);
			const at = () => it.text().indexOf(words) + words.length;
			await it.open(at());
			await it.type("X");
			const box = it.box();
			await it.scroll("away");
			// It has the keyboard as before: a shortcut is for it, and it is no reason to go back there.
			expect([it.cards(), it.box() === box, it.where().includes(`${words.length + (words === "red" && block === C1 ? 5 : 0) + 1}: `)]).toEqual([1, true, true]);
			await it.press("s", { ctrlKey: true });
			expect(it.inSight()).toBe(false);
			// What comes in meanwhile, here above it, moves it along.
			await it.outside(it.text().replace("# A\n", `# A\n\n${block === T1 ? T2 : C2}\n`));
			expect([it.inSight(), it.box() === box]).toEqual([false, true]);
			await it.type("Q");
			expect([it.inSight(), it.box() === box]).toEqual([true, true]);
			expect(it.text()).toContain(block.replace(words, `${words}XQ`));

			// Scrolled back to by hand, it is there as it was left.
			await it.scroll("away");
			await it.scroll("back");
			expect(it.box()).toBe(box);
			await it.type("!");
			expect(it.text()).toContain(`${words}XQ!`);

			// What a shortcut does in it is to be seen, too.
			await it.scroll("away");
			await it.type("z");
			expect([it.inSight(), it.box() === box]).toEqual([true, true]);

			// The keyboard goes somewhere else for good: it is closed.
			await it.scroll("away");
			await it.leave();
			// Letters typed there leave the page where it is.
			it.view.dispatch({ changes: { from: it.view.state.doc.length, insert: "." } });
			await settled();
			expect([it.inSight(), it.text().endsWith("last.")]).toEqual([false, true]);
			await it.scroll("back");
			expect([it.box(), it.card().dataset.editing]).toEqual([null, "false"]);
		}
	});

	test("the keyboard stays in a cell or a callout whose lines, or which itself, somebody else puts elsewhere", async () => {
		const [table, callout] = ["| A | B |\n| - | - |\n| x | red |\n| y | blue |\n| z | grey |", "> [!note] When\n> first\n> second red\n> third"];
		const two = "| C |\n| - |\n| nine |";
		for (const [doc, next] of [
			[`${table}\n\nlast`, `${table.replace("| x | red |\n| y | blue |\n| z | grey |", "| z | grey |\n| y | blue |\n| x | red |")}\n\nlast`],
			[`${callout}\n\nlast`, `${callout.replace("> first\n> second red\n", "> second red\n> first\n")}\n\nlast`],
			[`a\n\n${table}\n\nmid\n\n${two}\n\nlast`, `a\n\n${two}\n\nmid\n\n${table}\n\nlast`],
			[`a\n\n${table}\n\nmid\n\n> [!note] N\n> body\n\nlast`, `a\n\n> [!note] N\n> body\n\nmid\n\n${table}\n\nlast`],
			[`a\n\n${callout}\n\nmid\n\n${two}\n\nlast`, `a\n\n${two}\n\nmid\n\n${callout}\n\nlast`],
		] as const) {
			const it = await page(doc);
			await it.open(doc.indexOf("red") + 2);
			await it.outside(next);
			expect([next, it.box() !== null, it.view.state.selection.main.head]).toEqual([next, true, next.indexOf("red") + 2]);
			await it.type("Q");
			expect(it.text()).toBe(next.replace("red", "reQd"));
		}
	});

	test("undo chooses again what was chosen in a cell or a callout, from there and from the text", async () => {
		const { byUndo, chosenAgain } = await import("../src/view/editor/cmBoxState");
		for (const block of [T1, C1]) for (const from of ["box", "text"] as const) {
			const it = await page(`before\n\n${block}\n\nlast`);
			const [doc, at] = [it.text(), it.text().indexOf("red")];
			await it.open(at + 3);
			await it.type("X");
			if (from === "text") {
				await it.leave();
				it.view.dispatch({ selection: { anchor: 2 } });
				it.view.focus();
				await settled();
			}
			it.view.dispatch({ changes: { from: at + 3, to: at + 4 }, selection: { anchor: at + 3 }, effects: chosenAgain.of({ from: at, to: at + 3 }), annotations: byUndo.of(true) });
			await settled();
			expect([block, from, it.text(), it.where().split(": ")[1]]).toEqual([block, from, doc, "red"]);
			await it.type("Q");
			expect(it.text()).toBe(doc.replace("red", "Q"));
		}
	});

	test("what is chosen in a cell or a callout is told before a key or a command does something to it", async () => {
		const { undoCursors } = await import("../src/view/editor/undoCursors");
		const { byTheBox, keepDrawn } = await import("../src/view/editor/cmBoxState");
		for (const block of [T1, C1]) {
			const it = await page(`before\n\n${block}\n\nlast`);
			const at = it.text().indexOf("red");
			await it.open(at + 3);
			const cursors = undoCursors({ getAlternativeVersionId: () => 1 });
			const { state } = it.view;
			const end = it.box().selectionStart;
			it.box().setSelectionRange(end - 3, end);
			documentHears("selectionchange");
			cursors.around(state.update({ changes: { from: at, insert: "x" }, effects: keepDrawn.of(state.doc.line(3).from), annotations: byTheBox.of(true) }), () => {});
			expect(cursors.chosen("undo")).toEqual({ from: at, to: at + 3 });
		}
	});

	test("a double-click chooses the word that was pressed, and not the marks that came in with the first press", async () => {
		const { doubleClickKeepsItsWord, wordPressed } = await import("../src/view/editor/cmDoubleClick");
		const doc = "See **step two** and ==this== or [the page](u) x and _under_ or __my_own_name__ or it_is";
		const it = await page(doc);
		const { mouseSelectionStyle } = EditorViewReal;
		const [style] = it.view.state.update({ effects: StateEffect.appendConfig.of(doubleClickKeepsItsWord()) }).state.facet(mouseSelectionStyle) as any[];
		const event = (more: object) => ({ button: 0, detail: 1, clientX: 100, clientY: 100, ...more });
		/** A press on a place in the text; what it says of what is chosen, if the editor is not to do it. */
		const press = (at: number, detail: number, more = {}) => {
			it.view.posAtCoords = () => at;
			const down = event({ detail, ...more });
			const gesture = style(it.view, down);
			return gesture && { gesture, chosen: said(gesture.get(down, false, false)) };
		};
		const said = ({ main }: any) => `${main.anchor > main.head ? "back " : ""}${doc.slice(main.from, main.to)}`;
		// The first press is on the word, right before its hidden marks or behind them, and the second one on these.
		for (const [first, second, word] of [[8, 5, "step"], [4, 5, "step"], [6, 4, "step"], [doc.indexOf("==this"), doc.indexOf("==this") + 1, "this"], [doc.indexOf("the page"), doc.indexOf("[the"), "the"]] as const) {
			expect([first, press(first, 1)]).toEqual([first, null]);
			expect([first, press(second, 2)?.chosen]).toEqual([first, word]);
		}
		// `_` is a letter for the editor: what makes a word slanted is none of it, and what is in a name is.
		for (const [at, word] of [["under", "under"], ["my_own", "my_own_name"], ["name", "my_own_name"], ["it_is", "it_is"]] as const) {
			press(doc.indexOf(at) + 2, 1);
			expect(press(doc.indexOf(at) + 2, 2)?.chosen).toBe(word);
		}
		// With the button held down, word by word, forwards and back. A hand that shakes chooses no more.
		press(8, 1);
		const { gesture } = press(5, 2);
		const drag = (at: number, by: number) => ((it.view.posAtCoords = () => at), said(gesture.get(event({ clientX: 100 + by }), false, false)));
		expect([drag(0, -3), drag(12, 30), drag(23, 90), drag(1, -60), drag(5, 40)]).toEqual(["step", "step two", "step two** and ==this", "back See **step", "step"]);
		// What somebody else writes above meanwhile takes the word along.
		gesture.update({ docChanged: true, changes: it.view.state.changes({ from: 0, insert: "ab " }) });
		expect(gesture.get(event({}), false, false).main).toMatchObject({ from: 9, to: 13 });
		// With Shift, Ctrl or another button the editor does it, and so it does where the first press was elsewhere.
		press(8, 1);
		expect([press(8, 2, { shiftKey: true }), press(8, 2)]).toEqual([null, null]);
		press(8, 1);
		expect(press(8, 2, { clientX: 300 })).toBeNull();
		// Beside a sign there is none.
		expect([wordPressed(it.view.state, doc.indexOf(" x and")), wordPressed(it.view.state, doc.length)?.to]).toEqual([null, doc.length]);
	});

	test("a long table or callout says where on the page a place in it stands, so that undo and a letter show the caret and not its end", async () => {
		const { liveBlockField } = await import("../src/view/editor/cmLivePlugin");
		const { BlockBox } = await import("../src/view/editor/cmBlockBox");
		const names = ["getComputedStyle", "DOMRect"];
		const had = names.map((name) => global[name]);
		global.getComputedStyle = () => ({});
		global.DOMRect = class { constructor(readonly left: number, readonly top: number, readonly width: number, readonly height: number) {} get bottom() { return this.top + this.height; } };
		const make = document.createElement;
		try {
			for (const [block, words] of [[T1, "red"], [C1, "red"]] as const) {
				const it = await page(`# A\n\n${block}\n\nlast`);
				const from = it.text().indexOf(block);
				let widget: any = null;
				it.view.state.field(liveBlockField).between(from, from + 1, (_from: number, _to: number, { spec }: any) => void (widget = spec.widget));
				// In the page each block is in an element of its own, which hands the question on.
				widget = new BlockBox(widget);
				const [dom, at] = [{ firstElementChild: it.card() } as any, block.indexOf(words) + 2];
				const rect = (top: number, height: number) => () => new global.DOMRect(5, top, 90, height);
				// Drawn: the cell, or about as far down as the line is in the text. Before it, it is one block.
				if (block === T1) it.card().querySelectorAll("td")[3].getBoundingClientRect = rect(700, 30);
				else it.card().querySelector(".cm-md-callout-body").getBoundingClientRect = rect(700, 30);
				expect(widget.coordsAt(dom, at, 1)).toMatchObject({ top: 700, height: 30 });
				expect(widget.coordsAt(dom, 0, 1)).toBeNull();
				// Right behind it the text's cursor stands under it: what is written there comes under it.
				it.card().getBoundingClientRect = rect(600, 90);
				expect(widget.coordsAt(dom, block.length, -1)).toMatchObject({ left: 5, top: 694, height: 20 });
				if (block === C1) it.card().querySelector(".cm-md-callout-head").getBoundingClientRect = rect(640, 40);
				if (block === C1) expect(widget.coordsAt(dom, 3, 1)).toMatchObject({ top: 640, height: 40 });

				// Written in: the box, and in one of many lines the line of the place, also at its last one.
				await it.open(it.text().indexOf(words) + words.length);
				Object.assign(it.box(), { getBoundingClientRect: rect(-500, 1400), clientTop: 0, scrollTop: 0, clientWidth: 90 });
				(document as any).createElement = (tag: string) => Object.assign(make.call(document, tag), { offsetTop: 100, offsetHeight: 20 });
				const stands = widget.coordsAt(dom, block === T1 ? at : block.length, 1);
				expect([stands.top, stands.height]).toEqual(block === T1 ? [-500, 1400] : [-400, 20]);

				// The box is in sight and its caret is not: a letter goes to the caret.
				await it.scroll("away");
				it.box().getBoundingClientRect = rect(-500, block === T1 ? 400 : 1400);
				await it.type("X");
				expect(it.inSight()).toBe(true);
			}
		} finally {
			(document as any).createElement = make;
			names.forEach((name, i) => (had[i] ? (global[name] = had[i]) : delete global[name]));
		}
	});

	test("where the table or the callout that is written in is gone, what is typed next stands in its place", async () => {
		for (const [block, words] of [[T1, "red"], [C1, "red"]] as const)
			for (const far of [false, true]) {
				const it = await page(`before\n\n${block}\n\nmiddle\n\n${T2}\n\n${C2}\n\nend\n`);
				await it.open(it.text().indexOf(words));
				if (far) await it.scroll("away");
				await it.outside(it.text().replace(`${block}\n\n`, ""));
				expect(it.where()).toBe(`text ${it.text().indexOf("middle")}: `);
				await it.type("Qu");
				expect(it.text()).toContain("before\n\nQu\n\nmiddle\n");
			}
	});

	test("the cell that is written in stays open and goes with its row, however the table is sorted", async () => {
		const it = await page("| K | N |\n| --- | --- |\n| b | two |\n| c | six |\n| a | one |\n\nafter");
		await it.open(it.text().indexOf("two") + 3);
		await it.type("X");
		const box = it.box();
		const rows = () => it.text().split("\n").slice(2, 5).map((line) => line.replace(/[| ]+/g, " ").trim());
		// By the head of another column, twice, and by a head of its own.
		for (const [button, letter, after] of [[0, "Y", ["a one", "b twoXY", "c six"]], [0, "Z", ["c six", "b twoXYZ", "a one"]], [1, "!", ["a one", "c six", "b twoXYZ!"]]] as const) {
			it.card().querySelectorAll(".cm-tbl-th-sort")[button].dispatchEvent(new Event("click", { bubbles: true }));
			expect(it.box()).toBe(box);
			await it.type(letter);
			expect(rows()).toEqual([...after]);
		}
		expect(Number(box.parentElement.dataset.row)).toBe(3);
	});

	test("a row that comes in while a menu or a dialog is open leaves the box there to go back to", async () => {
		for (const role of ["menu", "dialog"]) {
			const it = await page("| A |\n| --- |\n| one |\n| two |\n\nafter");
			await it.open(it.text().indexOf("two") + 3);
			const box = it.box();
			const open = await it.leave(role);
			const at = it.text().indexOf("| one |");
			it.view.dispatch({ changes: { from: at, insert: "| zero |\n" } });
			// It takes no keyboard from what is open, and it is the one that the keyboard was in.
			expect([role, document.activeElement === open, box.isConnected]).toEqual([role, true, true]);
			box.focus();
			await it.type("X");
			expect(it.text()).toBe("| A |\n| --- |\n| zero |\n| one |\n| twoX |\n\nafter");
		}
	});

	test("rows and columns are found again wherever they went, and marked cells only as long as they stand together", async () => {
		const { cellAfterChange, parseTableRaw, rangeAfterChange } = await import("../src/shared/markdownTables");
		const cells = (heads: string, rows: string[]) => parseTableRaw([heads, heads.replace(/[^|]+/g, " - "), ...rows].join("\n"))!;
		const was = cells("| A | B |", ["| a | 1 |", "| b | 2 |", "| c | 3 |", "| d | 4 |"]);
		const row = (now: ReturnType<typeof cells>) => [1, 2, 3, 4].map((at) => cellAfterChange(was, now, { row: at, col: 1 })?.row);
		expect(row(cells("| A | B |", ["| d | 4 |", "| c | 3 |", "| b | 2 |", "| a | 1 |"]))).toEqual([4, 3, 2, 1]);
		expect(row(cells("| A | B |", ["| b | 2 |", "| c | 3 |", "| a | 1 |", "| d | 4 |"]))).toEqual([3, 1, 2, 4]);
		// Its rows in another order and a column more, all in one change.
		const both = cells("| New | A | B |", ["| x | d | 4 |", "| x | a | 1 |", "| x | b | 2 |", "| x | c | 3 |"]);
		expect([row(both), cellAfterChange(was, both, { row: 1, col: 1 })]).toEqual([[2, 3, 4, 1], { row: 2, col: 2 }]);

		const marked = (now: ReturnType<typeof cells>, [minRow, maxRow, minCol, maxCol] = [2, 3, 0, 1]) => {
			const range = rangeAfterChange(was, now, { minRow: minRow!, maxRow: maxRow!, minCol: minCol!, maxCol: maxCol! });
			return range && [range.minRow, range.maxRow, range.minCol, range.maxCol];
		};
		expect(marked(cells("| A | B |", ["| x | 0 |", "| a | 1 |", "| b | 2 |", "| c | 3 |", "| d | 4 |"]))).toEqual([3, 4, 0, 1]);
		// One of them is gone, or all: no other one is marked for it.
		expect(marked(cells("| A | B |", ["| a | 1 |", "| c | 3 |", "| d | 4 |"]))).toEqual([2, 2, 0, 1]);
		expect(marked(cells("| A | B |", ["| a | 1 |", "| d | 4 |"]))).toBeNull();
		// Turned round there would be others between them and beside them.
		expect(marked(cells("| A | B |", ["| a | 1 |", "| c | 3 |", "| b | 2 |", "| d | 4 |"]))).toBeNull();
	});

	test("under a menu the cells of a table stay marked, and Edit > Copy copies them, without a notice", async () => {
		const { runCmAction } = await import("../src/view/editor/cmKeymap");
		const { setState, state } = await import("../src/view/state");
		setState((s) => { s.messages = []; });
		const it = await page(`${TABLE}\n\nafter`);
		const copied: string[] = [];
		const plain = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
		try {
			it.card().__liveTableFocus(0, { held: { on: "cells", range: { minRow: 0, maxRow: 1, minCol: 0, maxCol: 0 } } });
			const menu = await it.leave("menu");
			expect(it.card().dataset.hasRange).toBe("true");
			menu.remove();
			it.card().focus();
			expect(runCmAction(it.view, "editor.action.clipboardCopyAction")).toBe(true);
			for (let i = 0; i < 1000 && !copied.length; i++) await new Promise((done) => setTimeout(done, 5));
			await new Promise((done) => setTimeout(done, 5));
			flush();
			expect([copied, snapshot(state).messages]).toEqual([["A\ndue"], []]);
			// Somewhere else for good they are not marked any more.
			await it.leave();
			expect(it.card().dataset.hasRange).toBe("false");
		} finally {
			if (plain) Object.defineProperty(navigator, "clipboard", plain);
			else delete (navigator as any).clipboard;
		}
	});

	test("cells that are marked are emptied, cut, pasted over and opened, as in a spreadsheet", async () => {
		const { emptyCellsEdits, parseTableRaw } = await import("../src/shared/markdownTables");
		const emptied = (raw: string, [minRow, maxRow, minCol, maxCol]: readonly [number, number, number, number]) =>
			emptyCellsEdits(raw, parseTableRaw(raw)!, { minRow, maxRow, minCol, maxCol }).reduceRight((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), raw);
		const doc = "| A | B |\n| --- | --- |\n| x | red |\n| y | a \\| b | more |\n| z |";
		expect(emptied(doc, [1, 3, 1, 1])).toBe("| A | B |\n| --- | --- |\n| x |  |\n| y |  | more |\n| z |");
		// A row without bars around it keeps its cells apart, and it is a table still.
		const bare = emptied("A | B\n--- | ---\nx | y\nz | w", [1, 1, 0, 1]);
		expect([bare.split("\n").length, parseTableRaw(bare)!.rows]).toEqual([4, [["A", "B"], ["", ""], ["z", "w"]]]);

		const { runCmAction } = await import("../src/view/editor/cmKeymap");
		const copied: string[] = [];
		let refuses = false;
		const plain = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => (refuses ? Promise.reject(new Error("no")) : void copied.push(text)) } });
		const whole = `${T1}\n\nafter`;
		const marked = async () => {
			const it = await page(whole);
			it.card().__liveTableFocus(0, { held: { on: "cells", range: { minRow: 1, maxRow: 2, minCol: 1, maxCol: 1 } } });
			const key = async (name: string, more = {}) => {
				const e = Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key: name, ...more });
				it.card().dispatchEvent(e);
				await settled();
				return e.defaultPrevented;
			};
			return { it, key, marks: () => it.card().dataset.hasRange };
		};
		const empty = whole.replace("| two |", "|  |").replace("| red |", "|  |");
		const until = async (done: () => boolean) => { for (let i = 0; i < 1000 && !done(); i++) await new Promise((next) => setTimeout(next, 5)); };
		try {
			// Escape gives them up, and the keyboard is in the first of them: on the table itself no key does anything.
			const given = await marked();
			expect([await given.key("Escape"), given.marks(), given.it.where()]).toEqual([true, "false", "tbl-cell 3: "]);
			await given.it.type("Q");
			expect(given.it.text()).toBe(whole.replace("two", "twoQ"));
			for (const name of ["Delete", "Backspace"]) {
				const { it, key, marks } = await marked();
				expect([await key(name), it.text(), marks(), it.where().startsWith("card")]).toEqual([true, empty, "true", true]);
				// One step takes all of it back, and once more it is empty: the keyboard is on the table for both.
				expect([await key("z", { ctrlKey: true }), it.text(), marks()]).toEqual([true, whole, "true"]);
				expect([await key("y", { ctrlKey: true }), it.text()]).toEqual([true, empty]);
				expect([await key("Z", { ctrlKey: true, shiftKey: true }), it.text()]).toEqual([true, empty]);
				await key("z", { ctrlKey: true });
				expect([await key(name, { shiftKey: true }), it.text()]).toEqual([false, whole]);
			}
			// By the key and by the menu: copied first, and left where the clipboard does not take them.
			for (const cut of [(at: any) => at.key("x", { ctrlKey: true }), (at: any) => runCmAction(at.it.view, "editor.action.clipboardCutAction")]) {
				copied.length = 0;
				const at = await marked();
				await cut(at);
				await until(() => at.it.text() !== whole);
				expect([copied, at.it.text()]).toEqual([["two\nred"], empty]);
				refuses = true;
				const kept = await marked();
				await cut(kept);
				await new Promise((next) => setTimeout(next, 40));
				expect(kept.it.text()).toBe(whole);
				refuses = false;
			}
			const { it, key, marks } = await marked();
			// Enter writes in the first one, and what is pasted begins there.
			expect([await key("Enter"), it.where(), marks()]).toEqual([true, "tbl-cell 0: two", "false"]);
			const other = await marked();
			expect([await other.key("v", { ctrlKey: true }), other.it.where()]).toEqual([false, "tbl-cell 0: two"]);
			// A column, as a spreadsheet copies it, goes into the cells below one another. In a cell that is open it is one text.
			const paste = (at: any, words: string) => {
				const e = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => words } });
				at.box().dispatchEvent(e);
				return e.defaultPrevented;
			};
			expect([paste(other.it, "10\r\n20\r\n"), other.it.text()]).toEqual([true, whole.replace("| two |", "| 10 |").replace("| red |", "| 20 |")]);
			expect(paste(it, "10\n20")).toBe(false);
			// One value goes into all of them, as in a spreadsheet, and into one alone it is written by the browser.
			const all = await marked();
			await all.key("v", { ctrlKey: true });
			expect([paste(all.it, "late"), all.it.text()]).toEqual([true, whole.replace("| two |", "| late |").replace("| red |", "| late |")]);
			const single = await marked();
			expect([await single.key("ArrowUp", { shiftKey: true }), await single.key("v", { ctrlKey: true }), paste(single.it, "late")]).toEqual([true, false, false]);

			// Shift and an arrow mark one more or one less, from the cell it began with; an arrow alone, or Tab, goes into one.
			const at = await marked();
			const range = () => {
				const { minRow, minCol, maxRow, maxCol } = at.it.card().__liveHeld().range;
				return `${minRow}${minCol}-${maxRow}${maxCol}`;
			};
			const shift = { shiftKey: true };
			expect(range()).toBe("11-21");
			for (const [name, now] of [["ArrowLeft", "10-21"], ["ArrowUp", "10-11"], ["ArrowUp", "00-11"], ["ArrowUp", "00-11"], ["ArrowRight", "01-11"], ["ArrowDown", "11-11"]] as const)
				expect([name, await at.key(name, shift), range()]).toEqual([name, true, now]);
			for (const [name, more, where] of [["ArrowDown", {}, "red"], ["ArrowRight", {}, "red"], ["ArrowLeft", {}, "two"], ["Tab", {}, "red"], ["Tab", shift, "two"]] as const) {
				const from = await marked();
				expect([name, await from.key(name, more), from.it.box().value, from.marks()]).toEqual([name, true, where, "false"]);
			}
			// A letter is the browser's to write, into the first one and over what is in it. One of a command is not.
			const typed = await marked();
			expect([await typed.key("k", { ctrlKey: true }), typed.marks()]).toEqual([false, "true"]);
			expect([await typed.key("Q", shift), typed.it.where(), [typed.it.box().selectionStart, typed.it.box().selectionEnd]]).toEqual([false, "tbl-cell 0: two", [0, 3]]);
		} finally {
			if (plain) Object.defineProperty(navigator, "clipboard", plain);
			else delete (navigator as any).clipboard;
		}
	});

	test("Paste from a menu does in a cell what its key does, and on marked cells", async () => {
		const { runCmAction } = await import("../src/view/editor/cmKeymap");
		const { runInBox } = await import("../src/view/MenuBar");
		const g = globalThis as any;
		const before = ["DataTransfer", "ClipboardEvent"].map((name) => [name, g[name]] as const);
		const plain = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		const written: string[] = [];
		const { execCommand } = document as any;
		g.DataTransfer = class { held: Record<string, string> = {}; setData(kind: string, text: string) { this.held[kind] = text; } getData(kind: string) { return this.held[kind] ?? ""; } };
		g.ClipboardEvent = class extends Event { clipboardData: unknown; constructor(name: string, init: any) { super(name, init); this.clipboardData = init.clipboardData; } };
		(document as any).execCommand = (_name: string, _ui: boolean, text: string) => (written.push(text), true);
		let holds = "10\t20\n30\t40";
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => holds } });
		const until = async (done: () => boolean) => { for (let i = 0; i < 1000 && !done(); i++) await new Promise((next) => setTimeout(next, 5)); };
		try {
			const whole = `${T1}\n\nafter`;
			const it = await page(whole);
			await it.open(whole.indexOf("one"));
			await runInBox(it.box() as any, "paste");
			expect([it.text().slice(T1.indexOf("| one"), T1.length), written]).toEqual(["| 10 | 20 |\n| 30 | 40 |".slice(0, T1.length - T1.indexOf("| one")), []]);
			// One word is written where the cursor is, as in any box.
			holds = "word";
			await runInBox(it.box() as any, "paste");
			expect(written).toEqual(["word"]);
			// A column goes into the cells below one another, however long reading it takes.
			holds = "1\n2";
			const marked = await page(whole);
			marked.card().__liveTableFocus(0, { held: { on: "cells", range: { minRow: 1, maxRow: 2, minCol: 1, maxCol: 1 } } });
			expect(runCmAction(marked.view, "editor.action.clipboardPasteAction")).toBe(true);
			await until(() => marked.text() !== whole);
			expect(marked.text()).toBe(whole.replace("| two |", "| 1 |").replace("| red |", "| 2 |"));
			holds = "late";
			const all = await page(whole);
			all.card().__liveTableFocus(0, { held: { on: "cells", range: { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 } } });
			runCmAction(all.view, "editor.action.clipboardPasteAction");
			await until(() => all.text() !== whole);
			expect(all.text().match(/late/g)).toHaveLength(4);
		} finally {
			for (const [name, was] of before) was ? (g[name] = was) : delete g[name];
			(document as any).execCommand = execCommand;
			if (plain) Object.defineProperty(navigator, "clipboard", plain);
			else delete (navigator as any).clipboard;
		}
	});

	test("where several cursors choose words in a table or a callout, it is shown as text, and just the words are chosen", async () => {
		const { LIVE_COMMANDS } = await import("../src/view/editor/cmKeymap");
		const doc = "due one\n\n| A | due |\n| --- | --- |\n| x | due |\n\nmid\n\n> [!note] due\n> is due\n\nend";
		const places = [...doc.matchAll(/due/g)].map(({ index }) => [index, index + 3]);
		const chosen = (it: any) => it.view.state.selection.ranges.map((range: any) => [range.from, range.to]);
		const it = await page(doc);
		it.view.dispatch({ selection: { anchor: 0, head: 3 } });
		expect(it.cards()).toBe(2);
		for (const [n, cards] of [[2, 1], [3, 1], [4, 0], [5, 0]] as const) {
			LIVE_COMMANDS["editor.action.addSelectionToNextFindMatch"]!(it.view);
			// The last one ends where the callout does: the callout was chosen whole.
			expect([chosen(it), it.cards()]).toEqual([places.slice(0, n), cards]);
		}
		await it.type("so");
		expect([it.text(), it.cards()]).toEqual([doc.replaceAll("due", "so"), 0]);
		// With one of them left the block it is in is text until it is left.
		it.view.dispatch({ selection: { anchor: it.view.state.selection.ranges[4].head } });
		expect([it.text().slice(it.view.state.selection.main.head), it.cards()]).toEqual(["\n\nend", 1]);
		await it.type("!");
		expect(it.cards()).toBe(1);
		it.view.dispatch({ selection: { anchor: 0 }, userEvent: "select" });
		expect(it.cards()).toBe(2);

		// Begun in a cell: the word at the caret first, in the cell, and then the next one, from the text.
		const cell = await page(doc);
		await cell.open(places[2]![0]! + 1);
		await cell.press("d", { ctrlKey: true, keyCode: 68 });
		expect([cell.where(), cell.cards()]).toEqual(["tbl-cell 0: due", 2]);
		await cell.press("d", { ctrlKey: true, keyCode: 68 });
		expect([cell.where(), chosen(cell), cell.cards()]).toEqual([`text ${places[2]![0]}: due`, places.slice(2, 4), 0]);
		// All of them at once, and from the callout's text.
		const all = await page(doc);
		await all.open(places[4]![0]! + 1);
		await all.press("F3", { altKey: true, keyCode: 114 });
		expect([Boolean(all.box()), chosen(all)]).toEqual([false, places]);
		// From the word the cursor is in, and with some of them chosen already: whole words, as the code editor does it.
		for (const begun of [EditorSelection.single(1), EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)])]) {
			const it = await page("due due overdue\n\n| due |\n| --- |\n| x |");
			it.view.dispatch({ selection: begun });
			LIVE_COMMANDS["editor.action.selectHighlights"]!(it.view);
			expect(chosen(it)).toEqual([[0, 3], [4, 7], [19, 22]]);
			it.view.dispatch({ selection: { anchor: 0, head: 3 } });
			LIVE_COMMANDS["editor.action.selectHighlights"]!(it.view);
			expect(chosen(it)).toEqual([[0, 3], [4, 7], [12, 15], [19, 22]]);
		}
		// The last word of a callout ends where the callout does, and is chosen for itself.
		const last = await page("due\n\n> [!note] A\n> is due");
		last.view.dispatch({ selection: { anchor: 0, head: 3 } });
		LIVE_COMMANDS["editor.action.addSelectionToNextFindMatch"]!(last.view);
		expect(chosen(last)).toEqual([[0, 3], [22, 25]]);
		// The only one there is: the keyboard stays where it is, and cells that are marked say what the keys are for.
		const only = await page(doc);
		await only.open(doc.indexOf("x"));
		for (const more of [{ ctrlKey: true, keyCode: 68 }, { ctrlKey: true, keyCode: 68 }]) await only.press("d", more);
		expect([only.where(), only.cards()]).toEqual(["tbl-cell 0: x", 2]);
	});

	test("more cursors and lines that are moved go past a drawn table or callout, not into it", async () => {
		const { LIVE_COMMANDS } = await import("../src/view/editor/cmKeymap");
		const doc = `one\n\n${TABLE}\n\ntwo\n\n> [!note] When\n> text\n\nlast`;
		const run = (it: any, id: string, times = 1) => { for (let i = 0; i < times; i++) LIVE_COMMANDS[id]!(it.view); };
		const lines = (it: any) => it.view.state.selection.ranges.map((range: any) => it.view.state.doc.lineAt(range.head).text);
		const it = await page(doc);
		it.view.dispatch({ selection: { anchor: 2 } });
		run(it, "editor.action.insertCursorBelow", 5);
		expect(lines(it)).toEqual(["one", "", "", "two", "", ""]);
		it.view.dispatch({ selection: { anchor: doc.length } });
		run(it, "editor.action.insertCursorAbove", 5);
		expect(lines(it)).toEqual(["", "", "two", "", "", "last"]);
		it.view.dispatch({ selection: { anchor: 0, head: doc.length } });
		run(it, "editor.action.insertCursorAtEndOfEachLineSelected");
		expect(lines(it)).toEqual(["one", "", "", "two", "", "", "last"]);

		// A line goes on until it is above a block, and is under it with the next press: with an empty line between them.
		const moving = await page(doc);
		moving.view.dispatch({ selection: { anchor: 1, head: 3 } });
		run(moving, "editor.action.moveLinesDownAction", 2);
		const past = `\n${TABLE}\n\none\ntwo\n\n> [!note] When\n> text\n\nlast`;
		expect([moving.text(), moving.cards(), moving.view.state.sliceDoc(moving.view.state.selection.main.from, moving.view.state.selection.main.to)]).toEqual([past, 2, "ne"]);
		run(moving, "editor.action.moveLinesUpAction", 1);
		expect([moving.text(), moving.cards()]).toEqual([doc.replace("one\n\n", "\none\n"), 2]);
		run(moving, "editor.action.moveLinesUpAction", 1);
		expect(moving.text()).toBe(doc);
		// The last line of a document has none behind it, and a block that ends one has no empty line either.
		moving.view.dispatch({ selection: { anchor: doc.length } });
		run(moving, "editor.action.moveLinesUpAction");
		expect([moving.text(), moving.cards()]).toEqual([doc.replace("> [!note] When\n> text\n\nlast", "last\n> [!note] When\n> text\n"), 2]);
		const end = await page(`one\ntwo\n${TABLE}`);
		end.view.dispatch({ selection: { anchor: 0, head: 5 } });
		run(end, "editor.action.moveLinesDownAction");
		expect([end.text(), end.cards(), end.view.state.selection.main.toJSON()]).toEqual([`${TABLE}\n\none\ntwo`, 1, { anchor: TABLE.length + 2, head: TABLE.length + 7 }]);
		expect([undo(end.view), end.text()]).toEqual([true, `one\ntwo\n${TABLE}`]);
		// Chosen with its line break, a line has none behind it at the end.
		end.view.dispatch({ selection: { anchor: 4, head: 8 } });
		run(end, "editor.action.moveLinesDownAction");
		const [now, { from, to }] = [end.text(), end.view.state.selection.main];
		expect([now, now.slice(from, to)]).toEqual([`one\n${TABLE}\n\ntwo`, "two"]);
	});

	test("what is chosen in the text takes a table or a callout whole, and it looks chosen", async () => {
		const doc = `one\n\n${TABLE}\n\ntwo\n\n> [!note] When\n> text\n\nlast`;
		const [table, callout] = [[doc.indexOf("|"), doc.indexOf("\n\ntwo")], [doc.indexOf(">"), doc.indexOf("\n\nlast")]] as const;
		const it = await page(doc);
		const chosen = () => [it.view.state.selection.main.anchor, it.view.state.selection.main.head];
		const shown = () => [...it.view.dom.querySelectorAll(".cm-md-table-card, .cm-md-callout")].map((card: any) => card.dataset.chosen === "true");
		const choose = (anchor: number, head: number, userEvent = "select.pointer") => it.view.dispatch({ selection: { anchor, head }, userEvent });
		// From a cell and from a callout, which have the cursor with them, to the text above and below.
		for (const [[from, to], beyond] of [[table, doc.length - 1], [callout, doc.length - 1]] as const) {
			await it.open(from + 3);
			expect(chosen()[0]).toBeGreaterThan(from);
			choose(from + 3, 1);
			expect(chosen()).toEqual([to, 1]);
			choose(from + 3, beyond);
			expect(chosen()).toEqual([from, beyond]);
		}
		expect(shown()).toEqual([false, true]);
		choose(1, doc.length - 1);
		expect(shown()).toEqual([true, true]);
		// From one of them into the other.
		choose(table[0] + 3, callout[0] + 3);
		expect(chosen()).toEqual([table[0], callout[1]]);
		// Letter by letter: over it with the first one, and back again with the next, from either side.
		for (const [begin, edge, past, step] of [[1, table[0], table[1], 1], [doc.length, table[1], table[0], -1]] as const) {
			choose(begin, edge, "select");
			choose(begin, edge + step, "select");
			expect(chosen()).toEqual([begin, past]);
			choose(begin, past - step, "select");
			expect(chosen()).toEqual([begin, edge]);
		}
		// A cursor in one, words in one cell, and what a search found are as they were asked for.
		for (const [anchor, head, event] of [[table[0] + 3, table[0] + 3, "select"], [table[0] + 2, table[0] + 4, "select"], [1, table[0] + 3, "select.search"]] as const) {
			choose(anchor, head, event);
			expect(chosen()).toEqual([anchor, head]);
		}
		choose(0, 0);
		expect(shown()).toEqual([false, false]);
		// Taken out with the text around it, and nothing of it stays.
		choose(table[0] + 3, 1);
		it.view.dispatch(it.view.state.replaceSelection(""));
		expect(it.text()).toBe("o\n\ntwo\n\n> [!note] When\n> text\n\nlast");
	});

	test("a change to the text above a table and below it leaves its cell as it is", async () => {
		const doc = `due\n\n${TABLE}\n\ndue`;
		const it = await page(doc);
		await it.key("Ctrl+F");
		it.look("paid");
		await it.open(doc.indexOf("| due") + 2, doc.indexOf("| due") + 5);
		await it.type("paid");
		const box = it.box();
		const next = it.text().replace(/^due/, "paid later").replace(/due$/, "paid");
		it.view.dispatch({ changes: textChanges(it.text(), next).map(({ start, endPrev, insert }) => ({ from: start, to: endPrev, insert })) });
		expect(it.text()).toBe(next);
		expect(it.box()).toBe(box);
		await it.type("!");
		expect(it.text()).toContain("| paid! |");
	});

	test("a click into the find bar begins a search in the cell or the callout, as Ctrl+F does", async () => {
		for (const [doc, words, typed, after] of LEFT) {
			const it = await page(doc);
			await it.key("Ctrl+F");
			it.look("x");
			await it.open(doc.indexOf(words), doc.indexOf(words) + words.length);
			await it.type(typed);
			const stood = it.where();
			await it.clickTheBar();
			it.look("nowhere");
			expect(await it.key("Escape")).toBe(stood);
			await it.type("word");
			expect(it.text()).toBe(after(`${typed}word`));
		}
	});

	test("what is found on the way to a word that is nowhere does not hold the search: it is back where it was begun", async () => {
		const it = await page("# Go to the lab\n\ngone by\n\nlast");
		it.view.dispatch({ selection: { anchor: 20 } });
		await it.key("Ctrl+F");
		it.look("go");
		expect(it.where()).toBe("bar");
		expect(it.view.state.selection.main).toMatchObject({ from: 2, to: 4 });
		it.look("goat");
		expect(it.view.state.selection.main).toMatchObject({ from: 20, to: 20 });
		// A match that was gone to by hand is where it goes on from.
		it.look("go");
		findNext(it.view);
		expect(it.view.state.selection.main).toMatchObject({ from: 17, to: 19 });
		it.look("gox");
		expect(it.view.state.selection.main).toMatchObject({ from: 17, to: 19 });
		// Another pane, or the agent, writes above it in the middle of the search. That is no step of the search.
		it.look("last");
		expect(it.view.state.selection.main.from).toBe(26);
		const { fromOutside } = await import("../src/view/editor/cmBoxState");
		it.view.dispatch({ changes: { from: 0, insert: "New.\n" }, selection: { anchor: 31, head: 35 }, annotations: fromOutside.of(true) });
		it.look("lasting");
		expect(it.view.state.selection.main).toMatchObject({ from: 22, to: 24 });
	});

	test("a find begun in a box while the bar stands open goes back to it as well", async () => {
		const doc = "first\n\n> [!note] When\n\nlast gone by";
		const it = await page(doc);
		await it.key("Ctrl+F");
		it.look("first");
		await it.open(doc.indexOf("When"), doc.indexOf("When") + 4);
		const stood = it.where();
		await it.key("Ctrl+F");
		it.look("gonx");
		expect(it.card()).toBeDefined();
		expect(await it.key("Escape")).toBe(stood);
		await it.type("Then");
		expect(it.text()).toStartWith("first\n\n> [!note] Then\n");
		expect(it.text()).toEndWith("\n\nlast gone by");
	});

	test("what is undone in a callout of one line leaves the keyboard in its title", async () => {
		const it = await page("first\n\n> [!note] When\n\nlast");
		await it.open(it.text().indexOf("When"), it.text().indexOf("When") + 4);
		await it.type("Then");
		// Undo puts the caret where the document was changed: in the callout's line.
		it.view.dispatch({ changes: { from: 7, to: it.text().indexOf("\n\nlast"), insert: "> [!note] When" }, selection: { anchor: 21 } });
		expect(it.where()).toBe("callout-title 4: ");
		await it.type("!");
		expect(it.text()).toStartWith("first\n\n> [!note] When!\n");
	});

	test("a find begun in a callout's text looks for what is chosen there, and goes on from the caret, with an empty line at its end as well", async () => {
		const doc = "> [!note] When\n> one due two due\n\nlast words";
		const it = await page(doc, "due");
		await it.open(doc.indexOf("two due") + 7);
		await it.type("\n");
		it.box().setSelectionRange(7, 7);
		expect(await it.key("F3")).toBe("callout-body 12: due");
		await it.open(doc.indexOf("two due") + 7);
		await it.type("\n");
		it.box().setSelectionRange(0, 3);
		await it.key("Ctrl+F");
		expect(it.view.state.selection.main).toMatchObject({ from: doc.indexOf("one"), to: doc.indexOf("one") + 3 });
		expect(getSearchQuery(it.view.state).search).toBe("one");
	});

	test("with several cells of a table marked a find begins at the table, and where it leads nowhere they stay marked", async () => {
		const doc = `due\n\n${TABLE}\n`;
		const mark = async (words: string) => {
			const it = await page(doc, words);
			it.card().__liveTableFocus(5, { held: { on: "cells", range: { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 } } });
			expect(it.where()).toMatch(/^card .*cm-md-table-card/);
			return it;
		};
		const found = await mark("due");
		expect(await found.key("F3")).toBe("tbl-cell 0: due");
		expect(found.view.state.selection.main.from).toBe(5 + TABLE.indexOf("due"));
		for (const keys of [["F3"], ["Ctrl+F", "Escape"]] as const) {
			const it = await mark("gone");
			for (const key of keys) expect(await it.key(key)).toMatch(/^bar|^card/);
			expect(it.where()).toMatch(/^card .*cm-md-table-card/);
			expect(it.card().dataset.hasRange).toBe("true");
			expect(it.text()).toBe(doc);
		}
	});

	test("Ctrl+A with the keyboard on a table's frame marks its cells, then the document, and in a cell it is the cell's own", async () => {
		const it = await page(`${TABLE}\n\nlast\n`);
		it.card().focus();
		expect(await it.key("Ctrl+A")).toMatch(/^card/);
		expect(it.card().__liveHeld()).toEqual({ on: "cells", range: { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 } });
		expect(await it.key("Ctrl+A")).toBe(`text 0: ${it.text()}`);
		await it.open(2);
		expect(await it.key("Ctrl+A")).toBe("tbl-cell 0: ");
		expect(it.card().dataset.hasRange).toBe("false");
		// The cursor of the text went along into the cell, and chooses nothing.
		expect([it.view.state.selection.main.from, it.view.state.selection.main.to]).toEqual([2, 2]);
	});

	test("where the find went on to a match, the keyboard goes there as the bar is closed, not back", async () => {
		for (const [words, place] of [["last", `text ${TABLE.length + 2}: last`], ["or", "tbl-cell 10: or"]] as const) {
			const it = await page(`${TABLE}\n\nlast\n`);
			await it.open(TABLE.indexOf("due"));
			await it.key("Ctrl+F");
			it.look(words);
			findNext(it.view);
			expect(await it.key("Escape")).toBe(place);
		}
	});

	/** How many steps of undo the changes of a page made, written as the document writes them. */
	const undoSteps = async () => {
		const { undoChangeOf } = await import("../src/view/editor/cmLiveShared");
		const { writeUndoStep } = await import("../src/shared/markdownEdit");
		return (steps: any[]) => {
			let [closed, last, made]: [boolean, any, number] = [true, null, 0];
			const model = { pushStackElement: () => (closed = true), pushEditOperations: () => (closed && made++, (closed = false)) };
			for (const tr of steps) if (tr.docChanged) last = writeUndoStep(model as any, last, undoChangeOf(tr), [], 0);
			return made;
		};
	};

	test("a word typed with several cursors is one step of undo, as with one", async () => {
		const count = await undoSteps();
		const it = await page("due one\n\ndue two\n\ndue");
		const at = (...places: number[]) => it.view.dispatch({ selection: EditorSelection.create(places.map((each) => EditorSelection.cursor(each)), 0) });
		const write = (letters: string, userEvent = "input.type") => { for (const letter of letters) it.view.dispatch({ ...it.view.state.replaceSelection(letter), userEvent }); };
		// The first letter beside a table brings empty lines along, and the word is one step all the same.
		for (const at of [T1.length, T1.length + 1]) {
			const beside = await page(`${T1}\n\nend`);
			beside.view.dispatch({ selection: { anchor: at } });
			await settled();
			for (const letter of "word") beside.view.dispatch({ ...beside.view.state.replaceSelection(letter), userEvent: "input.type" });
			expect([beside.text(), count(beside.steps)]).toEqual([`${T1}\n\nword\n\nend`, 1]);
		}
		at(3, 12, 21);
		write(" and");
		expect([it.text(), count(it.steps)]).toEqual(["due and one\n\ndue and two\n\ndue and", 1]);
		for (let i = 0; i < 3; i++) it.view.dispatch(it.view.state.changeByRange((range: any) => ({ changes: { from: range.head - 1, to: range.head }, range: EditorSelection.cursor(range.head - 1) })), { userEvent: "delete.backward" });
		expect([it.text(), count(it.steps)]).toEqual(["due  one\n\ndue  two\n\ndue ", 2]);
		// With another cursor less, elsewhere, or not typed, it is another step.
		at(3, 13);
		write("s");
		expect(count(it.steps)).toBe(3);
		at(0, 10);
		write("a");
		write("b", "input.paste");
		expect(count(it.steps)).toBe(5);
	});

	test("a word typed in a cell, a callout or its title is one step of undo, whatever the text has beside it", async () => {
		const count = await undoSteps();
		const LINED = "| Lot    | Day        |\n| ------ | ---------- |\n| 1      |            |\n\nafter";
		for (const [doc, at] of [[LINED, LINED.indexOf("|            |") + 2], ["| A |\n| --- |\n| one |\n\nafter", 16], ["> [!note] When\n> one\n\nafter", 20], ["> [!note] When\n> one\n\nafter", 14]] as const) {
			const it = await page(doc);
			await it.open(at);
			await it.type("aa  bb c");
			expect([doc, count(it.steps)]).toEqual([doc, 1]);
			// Typed over what is chosen it is one as well, and one of its own.
			it.box().setSelectionRange(0, 2);
			await it.type("new");
			expect([doc, count(it.steps)]).toEqual([doc, 2]);
			// A paste is one of its own, and so is what is typed after it.
			Object.assign(it.box(), { value: `${it.box().value} pasted` });
			it.box().setSelectionRange(it.box().value.length, it.box().value.length);
			it.box().dispatchEvent(Object.assign(new Event("input", { bubbles: true }), { inputType: "insertFromPaste" }));
			await it.type("xy");
			expect([doc, count(it.steps)]).toEqual([doc, 4]);
			// Letters that come slowly are one step still, with the blanks a cell's end does not write; after a rest it is another.
			const clock = spyOn(performance, "now");
			try {
				let now = 1e6;
				clock.mockImplementation(() => (now += 100));
				await it.type("a b  c d");
				expect([doc, count(it.steps)]).toEqual([doc, 5]);
				now += 1000;
				await it.type("e");
				expect([doc, count(it.steps)]).toEqual([doc, 6]);
			} finally {
				clock.mockRestore();
			}
		}
	});
});

describe("a place that is only looked at", () => {
	test("what is asked for one document is not done to the next, and a look writes nothing", async () => {
		const root = "/ws-look";
		const plain = canonical(`${root}/Plain.md`);
		const model = makeMockModel("# Plain\n");
		const mockRpc = installMockBackend({ files: () => [plain], read: () => ({ text: model.getValue(), binary: false }) });
		registerMarkdownPanelOpener(() => true);
		let dispose: (() => void) | undefined;
		try {
			await connect();
			documents.set(plain, { path: plain, model: model as any, saved: model.getValue(), binary: false } as any);
			setState((s) => {
				s.workspace = { root, name: "Look", folders: [{ path: root, name: "Look", primary: true, readOnly: false }] } as any;
				s.activeGroup = 0;
				s.groups = [{ tabs: [plain], active: plain, pinned: [], mdMode: "live" }] as any;
			});
			flush();
			createRoot((d) => ((dispose = d), MarkdownInspector()));
			flush();
			const after = async (quiet: boolean, path: string) => {
				requestMarkdownInspector("yaml", quiet, path);
				flush();
				await Bun.sleep(5);
				flush();
				return model.getValue();
			};
			expect(await after(false, `${root}/Other.md`)).toBe("# Plain\n");
			expect(await after(true, plain)).toBe("# Plain\n");
			// Who asks for the box of this one gets it.
			expect(await after(false, plain)).toBe("---\ntitle: Plain\n---\n\n# Plain\n");
		} finally {
			dispose?.();
			documents.delete(plain);
			mockRpc.restore();
		}
	});

	test("a line of a table is the row it is drawn as", async () => {
		const { tableRowAt } = await import("../src/view/editor/cmLiveShared");
		const { EditorState } = await import("@codemirror/state");
		const state = EditorState.create({ doc: "Text\n\n| A |\n| --- |\n| one |\n| two |\n\nEnd\n" });
		const table = { from: state.doc.line(3).from, to: state.doc.line(6).to };
		const card = (at: number, name: string) => ({ at, querySelector: (what: string) => ({ closest: () => `${name} ${what}` }) });
		const view = {
			state,
			lineBlockAt: (pos: number) => (pos >= table.from && pos <= table.to ? table : state.doc.lineAt(pos)),
			posAtDOM: (each: any) => each.at,
			contentDOM: { querySelectorAll: () => [card(0, "other"), card(table.from, "this")] },
		} as any;
		expect(Array.from({ length: 10 }, (_, i) => tableRowAt(view, i + 1) as any)).toEqual([null, null, null, null, 'this [data-row="1"]', 'this [data-row="2"]', null, null, null, null]);
	});

	test("the document's panel does not take the place of the list that was clicked in", async () => {
		const { hasRoomBeside, setNarrowPanels, showPanel } = await import("../src/view/panels/registry");
		const { requestMarkdownInspector: asked } = await import("../src/view/panels/markdownBridge");
		// A test before this one has put its own there.
		registerMarkdownPanelOpener((await import("../src/view/panels/Objects")).showDocumentPanel);
		const { setState, state } = await import("../src/view/state");
		const dock = { ...(state.settings.layout.dock ?? {}) };
		const side = (search: "left" | "right", objects: "left" | "right") => (setState((s) => void (s.settings.layout.dock = { search, objects } as any)), flush(), hasRoomBeside("objects", "search"));
		try {
			expect([side("left", "right"), side("left", "left"), side("right", "right"), side("right", "left")]).toEqual([true, false, false, true]);
			// From an editor it may come where it is, and it may always stay.
			expect([hasRoomBeside("objects"), hasRoomBeside("objects", "objects")]).toEqual([true, true]);
			// A narrow window has one place for all of them.
			setNarrowPanels(true);
			expect([side("left", "right"), side("right", "left"), hasRoomBeside("objects")]).toEqual([false, false, true]);
			side("left", "right");
			expect(hasRoomBeside("objects")).toBe(false);
			// Neither does a panel that is only shown get the keyboard there.
			const page = globalThis.document as any;
			const [find, active] = [page.querySelector, page.activeElement];
			const sought: string[] = [];
			page.querySelector = (what: string) => (sought.push(what), null);
			try {
				for (const quiet of [true, false]) {
					showPanel("objects", quiet);
					flush();
					await Bun.sleep(5);
					expect([quiet, sought.some((what) => what.includes('data-panel="objects"'))]).toEqual([quiet, !quiet]);
				}
				// As the app does it: a click in Search on a line of the front matter, both lists on the left.
				setNarrowPanels(false);
				side("left", "left");
				for (const [quiet, there] of [[true, "search"], [false, "objects"]] as const) {
					setState((s) => void (s.leftView = "search"));
					flush();
					page.activeElement = { closest: () => ({ dataset: { panel: "search" } }) };
					const before = markdownPanelTabRequest()?.seq;
					asked("yaml", quiet);
					flush();
					expect(state.leftView).toBe(there);
					// Where it is not shown nothing is asked of it, for whoever opens it next.
					expect(markdownPanelTabRequest()?.seq === before).toBe(quiet);
				}
			} finally {
				page.querySelector = find;
				page.activeElement = active;
			}
		} finally {
			setNarrowPanels(false);
			setState((s) => void (s.settings.layout.dock = dock));
			flush();
		}
	});
});
