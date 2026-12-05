// Deterministic view-layer, CM6 live editor, Inspector, multi-root, read-only,
// keyboard accessibility, pairwise, state-machine, 27-theme WCAG AA contrast,
// and source-invariant assurance tests for Markdown Live Preview & Inspector.
// Spec: docs/features/markdown-live-preview-and-inspector.md
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { history } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { flush } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { yamlBoxStep } from "../src/shared/frontMatter";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { resolveReadAssistActiveIndex } from "../src/shared/readAssist";
import type { Workspace } from "../src/shared/protocol";
import darkTheme from "../src/view/themes/studio-dark.json";
import lightTheme from "../src/view/themes/studio-light.json";

const REPO_ROOT = resolve(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf8");

// Save/restore any global shims cleanly so test execution order never leaks across files.
const origWindow = (globalThis as any).window;
const origDocument = (globalThis as any).document;
const origLocation = (globalThis as any).location;
const origLocalStorage = (globalThis as any).localStorage;
const origSelf = (globalThis as any).self;
const origWebSocket = (globalThis as any).WebSocket;
const origEvent = (globalThis as any).Event;

const memStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
		setItem: (k: string, v: string) => void memStorage.set(k, String(v)),
		removeItem: (k: string) => void memStorage.delete(k),
		clear: () => memStorage.clear(),
	};
}
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		addEventListener() {},
		removeEventListener() {},
		location: { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		open: () => null,
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
	if (!(globalThis as any).window.location) {
		(globalThis as any).window.location = { protocol: "http:", host: "127.0.0.1:0", href: "http://127.0.0.1:0/" };
	}
}
if (typeof (globalThis as any).location === "undefined") {
	(globalThis as any).location = (globalThis as any).window.location;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		createElement: () => ({ id: "", style: {}, dataset: {}, textContent: "", setAttribute() {}, appendChild() {}, append() {} }),
		getElementById: () => null,
		head: { append() {} },
		querySelector: () => null,
		querySelectorAll: () => [],
	};
} else if (typeof (globalThis as any).document.querySelector !== "function") {
	(globalThis as any).document.querySelector = () => null;
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}
if (typeof (globalThis as any).Event === "undefined") {
	(globalThis as any).Event = class {
		constructor(public type: string) {}
	};
}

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
	editor: noopProxy({ getEditors: () => [], ScrollType: { Immediate: 1 } }),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(REPO_ROOT, "src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));

const { connect } = await import("../src/view/backend");
const {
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
const { buildRelativeLinkCompletions, buildSlashCommandSnippet, cmMarkdownCompletion } = await import("../src/view/editor/cmCompletion");
const {
	clickedLink,
	docsLinkSignature,
	followRenderedAnchor,
	hoverTargetForAnchor,
	pressBecomes,
	renderedKeepsElement,
	renderedKeepsStyle,
	RENDERED_PURIFY_CONFIG,
	styleWithoutFetches,
} = await import("../src/view/editor/cmLiveShared");
const { calloutCommitText, CalloutWidget, findCalloutTaskBracketOffset } = await import("../src/view/editor/cmLiveCallout");
const { extraCellsNote, mergeTsvIntoTable, parseTsvGrid, TableWidget } = await import("../src/view/editor/cmLiveTable");
const { DetailsWidget, settleFolds, widgetRangeNow } = await import("../src/view/editor/cmLivePlugin");
const { extractMermaidErrorLine, resolveMermaidSvgDimensions } = await import("../src/view/editor/cmMermaid");
const {
	buildHeadingWikiLink,
	bumpSemanticVersion,
	deduplicatedHeadingAnchorsByLine,
	expandTransclusionsMarkdown,
	extractFootnoteDefinition,
	findInlineMathSpans,
	isValidIsoDate,
	MAX_TRANSCLUSION_DEPTH,
	renderCalloutsHtml,
	serializeTableToCsv,
	serializeTableToTsv,
	validateFrontmatterProperty,
} = await import("../src/view/editor/markdownHtml");
const { classifySourceCompletion, extractLineContextSnippet, extractOutgoingLinks, findUnlinkedMentions, hasUnclosedPriorFence, linkifyMentionInText } = await import("../src/view/editor/markdownLinks");
const { invalidateImageCache, pictureDrawnAgain, resolveImageTarget, saveImageAttachment } = await import("../src/view/editor/imageResolve");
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
const { activeDocIfCurrent, createWithText, templatesFolderPath } = await import("../src/view/templater");
const { applyMinimalModelEdit, outlineMenuItems } = await import("../src/view/panels/Objects");
const { recall } = await import("../src/view/graph/canvas");
const { unfinishedSearchNote } = await import("../src/view/panels/MarkdownInspector");
const { clampPaletteHeight, formatSnippetForEditor } = await import("../src/view/panels/Palette");
const { LIVE_EDITOR_COMMANDS, MARKDOWN_COMMANDS, MARKDOWN_KEYS } = await import("../src/shared/editorKeymap");
const { setState } = await import("../src/view/state");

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

afterEach(() => {
	invalidateImageCache();
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.settings.attachmentsFolder = "";
		s.settings.templatesFolder = "";
	});
	flush();
});

afterAll(() => {
	if (origWindow === undefined) delete (globalThis as any).window;
	else (globalThis as any).window = origWindow;
	if (origDocument === undefined) delete (globalThis as any).document;
	else (globalThis as any).document = origDocument;
	if (origLocation === undefined) delete (globalThis as any).location;
	else (globalThis as any).location = origLocation;
	if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
	else (globalThis as any).localStorage = origLocalStorage;
	if (origSelf === undefined) delete (globalThis as any).self;
	else (globalThis as any).self = origSelf;
	if (origWebSocket === undefined) delete (globalThis as any).WebSocket;
	else (globalThis as any).WebSocket = origWebSocket;
	if (origEvent === undefined) delete (globalThis as any).Event;
	else (globalThis as any).Event = origEvent;
});

// =============================================================================
// 1. Phase 1 Defect Ratchets (B1–B11) & Q3–Q6 Behavioral Contracts
// =============================================================================

describe("Phase 1 defect ratchets (B1-B11) & confirmed Q3-Q6 contracts [REQ-01][REQ-05][REQ-06][REQ-07][REQ-08][REQ-09][CTR-03][CTR-04][CTR-11][CTR-12][CTR-13][CTR-14][CTR-15][ERR-01][ERR-04][ERR-12]", () => {
	test("[B1] [REQ-08] cmKeymap.ts drop handler escapes spaces, #, ?, and () via single-arg linkWritten()", () => {
		const src = readSrc("src/view/editor/cmKeymap.ts");
		// Passing relRaw as both path and `was` bypassed segment escaping in docLinks.ts:105-108.
		expect(src).not.toContain('linkWritten(relRaw.replace(/\\\\/g, "/"), relRaw.replace(/\\\\/g, "/"))');
		expect(src).toContain('linkWritten(relRaw.replace(/\\\\/g, "/"))');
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

	test("[B5] [CTR-15] CM6 widget buttons & checkboxes activate on keyboard click (ADR 0010), never mousedown-only or click-swallowed", () => {
		const mermaidSrc = readSrc("src/view/editor/cmMermaid.ts");
		const pluginSrc = readSrc("src/view/editor/cmLivePlugin.ts");
		const calloutSrc = readSrc("src/view/editor/cmLiveCallout.ts");

		// cmMermaid.ts buttons must listen to click (with mousedown preventing focus steal)
		expect(mermaidSrc).toContain('zoomBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('svgBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('pngBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('editBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('copyBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('doneBtn.addEventListener("click"');
		expect(mermaidSrc).toContain('lineBtn.addEventListener("click"');

		// cmLivePlugin.ts interactive buttons & CheckboxWidget must handle click (Space/Enter)
		const imgToolsBlock = pluginSrc.slice(pluginSrc.indexOf("const makeBtn ="), pluginSrc.indexOf("tools.appendChild("));
		expect(imgToolsBlock).toContain('btn.addEventListener("click"');
		const cbBlock = pluginSrc.slice(pluginSrc.indexOf("class CheckboxWidget"), pluginSrc.indexOf("class CodeHeaderWidget"));
		expect(cbBlock).toContain("onToggleCheckbox");
		// Checkbox click handler must actually toggle (not just preventDefault and drop Space key activation!)
		expect(cbBlock).toMatch(/addEventListener\("click"[\s\S]{0,220}toggle/i);
		const codeHdrBlock = pluginSrc.slice(pluginSrc.indexOf("class CodeHeaderWidget"), pluginSrc.indexOf("class HeadingCopyLinkWidget"));
		expect(codeHdrBlock).toContain('fmtBtn.addEventListener("click"');
		expect(codeHdrBlock).toContain('btn.addEventListener("click"');
		const headingBtnBlock = pluginSrc.slice(pluginSrc.indexOf("class HeadingCopyLinkWidget"), pluginSrc.indexOf("class FootnoteRefWidget"));
		expect(headingBtnBlock).toContain('btn.addEventListener("click"');
		const transBlock = pluginSrc.slice(pluginSrc.indexOf("class TransclusionWidget"), pluginSrc.indexOf("export type FoldKept"));
		expect(transBlock).toContain('titleBtn.addEventListener("click"');
		expect(transBlock).toContain('editBtn.addEventListener("click"');
		const detailsBlock = pluginSrc.slice(pluginSrc.indexOf("class DetailsWidget"), pluginSrc.indexOf("class MathWidget"));
		expect(detailsBlock).toMatch(/editBtn\.addEventListener\("click"[\s\S]{0,160}enterRaw/);

		// cmLiveCallout.ts fold button & body task checkboxes handle keyboard click
		expect(calloutSrc).toContain('foldBtn.addEventListener("click"');
		const calloutCbBlock = calloutSrc.slice(calloutSrc.indexOf("if (taskBrackets.length === boxes.length)"), calloutSrc.indexOf("const renderPicker ="));
		expect(calloutCbBlock).toMatch(/box\.addEventListener\("click"[\s\S]{0,220}onToggleCheckbox/);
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

	test("[B9] [CTR-03] [STATE-06] MarkdownInspector.tsx portaled hover card installs guardRenderedLinks", () => {
		const inspSrc = readSrc("src/view/panels/MarkdownInspector.tsx");
		expect(inspSrc).toContain("guardRenderedLinks");
		const hoverCardIdx = inspSrc.indexOf("md-hover-body md");
		expect(hoverCardIdx).toBeGreaterThan(-1);
		const hoverCardSlice = inspSrc.slice(hoverCardIdx - 120, hoverCardIdx + 900);
		expect(hoverCardSlice).toContain("guardRenderedLinks");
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

	test("[B11] [CTR-11] all 27 built-in themes (including Split Warm dual polarity) meet WCAG AA (>= 4.5:1) across Markdown Live & Inspector surfaces", () => {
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

		// CSS source invariant: .md .md-tag (hover cards / chrome) must use local var(--strong-fg) + var(--accent),
		// never leaking var(--editor-accent) into dark-chrome portaled hover cards on Split Warm,
		// while .cm-editor .cm-md-tag uses --editor-strong + --editor-accent for Split Warm's light paper surface!
		const cmLiveCss = readSrc("src/view/editor/cmLive.css");
		const editorTagIdx = cmLiveCss.indexOf(".cm-editor .cm-md-tag,\n.cm-editor .md .md-tag {");
		expect(editorTagIdx).toBeGreaterThan(-1);
		const editorTagRule = cmLiveCss.slice(editorTagIdx, cmLiveCss.indexOf("}", editorTagIdx) + 1);
		expect(editorTagRule).toContain("color: var(--editor-strong, var(--strong-fg));");
		const chromeTagIdx = cmLiveCss.indexOf("\n.md .md-tag {");
		expect(chromeTagIdx).toBeGreaterThan(-1);
		const chromeTagRule = cmLiveCss.slice(chromeTagIdx, cmLiveCss.indexOf("}", chromeTagIdx) + 1);
		expect(chromeTagRule).toContain("color: var(--strong-fg);");
		expect(chromeTagRule).not.toContain("var(--editor-accent");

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
			// Editor Live/Read surfaces
			expect(contrast(s.editorFg, s.editorBg), `${name} editor prose`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 13, s.editorBg)), `${name} .cm-md-tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorStrong, mix(s.editorAccent, 20, s.editorBg)), `${name} .cm-md-tag:hover`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorFg, mix(s.editorWarning, 28, s.editorBg)), `${name} .cm-md-highlight`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorAccent, s.editorBg), `${name} .cm-md-link`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorWarning, s.editorBg), `${name} .cm-md-link-broken`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorMuted, s.editorBg), `${name} .cm-md-link-missing`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorInfo, mix(s.editorInfo, 10, s.editorBg)), `${name} callout info`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorOk, mix(s.editorOk, 10, s.editorBg)), `${name} callout ok`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorWarning, mix(s.editorWarning, 10, s.editorBg)), `${name} callout warning`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.editorError, mix(s.editorError, 10, s.editorBg)), `${name} callout error`).toBeGreaterThanOrEqual(TEXT);
			// Inspector & portaled hover-card chrome surfaces (on sideBg)
			expect(contrast(s.strongFg, mix(s.accent, 13, s.sideBg)), `${name} hover-card .md-tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mix(s.accent, 20, s.sideBg)), `${name} hover-card .md-tag:hover`).toBeGreaterThanOrEqual(TEXT);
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
