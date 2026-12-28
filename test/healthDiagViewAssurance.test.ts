// Deterministic view-layer, reactive store, validator, FSM, and wiring
// assurance tests for Health, Problems & Output
// (docs/features/health-problems-and-output.md).
// Strictly saves & restores all globalThis shims, localStorage, state, and
// diagnostics in afterAll for cross-OS CI isolation.
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// @ts-expect-error monaco-editor package exports map "./base/common/uri.js" -> "./esm/vs/base/common/uri.js" without a sibling .d.ts
import { URI as RealMonacoUri } from "monaco-editor/base/common/uri.js";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { DEFAULT_SETTINGS, type DocFile, type Workspace } from "../src/shared/protocol";
import { MAX_OUTPUT_ENTRIES, MAX_OUTPUT_LINE_CHARS, OUTPUT_TIMESTAMPS_KEY, OUTPUT_WORD_WRAP_KEY } from "../src/shared/outputChannels";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import { growth, LINEAR } from "./growth";

const REPO_ROOT = join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// --- Capture full globalThis descriptors for clean 3-OS CI afterAll restoration ---
const SAVED_GLOBAL_KEYS = ["window", "document", "self", "localStorage", "DOMParser", "location"] as const;
const savedGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>(
	SAVED_GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
);
function restoreGlobalDescriptors() {
	for (const [k, desc] of savedGlobalDescriptors) {
		if (desc) Object.defineProperty(globalThis, k, desc);
		else delete (globalThis as any)[k];
	}
}

const storage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener() {},
		removeEventListener() {},
		open: () => null,
		location: { href: "http://127.0.0.1:5190/", protocol: "http:", host: "127.0.0.1:5190" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		title: "",
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		head: { appendChild() {}, append() {} },
		body: { style: {}, children: [] },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, dataset: {}, getContext: () => null }),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.querySelectorAll) (globalThis as any).document.querySelectorAll = () => [];
	if (!(globalThis as any).document.body) (globalThis as any).document.body = { style: {}, children: [] };
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

// --- Minimal Monaco + worker shims (no project modules mocked) ---
type FakeModel = {
	uri: { scheme: string; fsPath: string; path: string; toString(): string };
	_value: string;
	_lang: string;
	_disposed: boolean;
	_changeListeners: Set<(e: any) => void>;
	_disposeListeners: Set<() => void>;
	getValue(): string;
	setValue(v: string): void;
	getEOL(): "\n";
	getLanguageId(): string;
	getVersionId(): number;
	getAlternativeVersionId(): number;
	getOptions(): { tabSize: number; insertSpaces: boolean };
	setEOL(seq: number): void;
	detectIndentation(insertSpaces: boolean, tabSize: number): void;
	getLineCount(): number;
	getLineContent(line: number): string;
	getLineMaxColumn(line: number): number;
	getLineFirstNonWhitespaceColumn(line: number): number;
	getPositionAt(offset: number): { lineNumber: number; column: number };
	getFullModelRange(): any;
	isDisposed(): boolean;
	pushStackElement(): void;
	pushEditOperations(_before: any[], edits: { range: any; text: string }[], _cursor: any): any;
	onDidChangeContent(cb: (e: any) => void): { dispose(): void };
	onDidChangeOptions(cb: () => void): { dispose(): void };
	onWillDispose(cb: () => void): { dispose(): void };
	dispose(): void;
};

const fakeModels = new Map<string, FakeModel>();
const recordedMarkers = new Map<string, any[]>();

const makeUri = (scheme: string, fsPath: string) => {
	if (scheme === "file") {
		const parsed = RealMonacoUri.file(fsPath);
		return {
			scheme: parsed.scheme,
			fsPath: parsed.fsPath,
			path: parsed.path,
			toString: () => parsed.toString(),
		};
	}
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};
// Delegate parsing to real Monaco URI.parse so tolerant %XX / malformed %ZZ decoding matches production identically (C3P3-D5).
const parseUri = (raw: string) => {
	const parsed = RealMonacoUri.parse(raw);
	return {
		scheme: parsed.scheme,
		fsPath: parsed.fsPath,
		path: parsed.path,
		toString: () => parsed.toString(),
	};
};

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
}

function createFakeModel(text: string, lang: string, uri: ReturnType<typeof makeUri>): FakeModel {
	const key = uri.toString();
	let version = 1;
	const model: FakeModel = {
		uri,
		_value: text,
		_lang: lang,
		_disposed: false,
		_changeListeners: new Set(),
		_disposeListeners: new Set(),
		getValue() {
			return this._value;
		},
		setValue(v: string) {
			this._value = v;
			version++;
			for (const cb of [...this._changeListeners]) cb({ changes: [] });
		},
		getEOL: () => "\n",
		getLanguageId() {
			return this._lang;
		},
		getVersionId() {
			return version;
		},
		getAlternativeVersionId() {
			return version;
		},
		getOptions: () => ({ tabSize: 4, insertSpaces: true }),
		setEOL() {},
		detectIndentation() {},
		getLineCount() {
			return this._value.split("\n").length;
		},
		getLineContent(line: number) {
			return this._value.split("\n")[line - 1] ?? "";
		},
		getLineMaxColumn(line: number) {
			return (this._value.split("\n")[line - 1]?.length ?? 0) + 1;
		},
		getLineFirstNonWhitespaceColumn(line: number) {
			const s = this._value.split("\n")[line - 1] ?? "";
			const idx = s.search(/\S/);
			return idx < 0 ? 0 : idx + 1;
		},
		getPositionAt(offset: number) {
			const clamped = Math.max(0, Math.min(offset, this._value.length));
			const before = this._value.slice(0, clamped);
			const lines = before.split("\n");
			return { lineNumber: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
		},
		getFullModelRange() {
			const lc = this.getLineCount();
			return new FakeRange(1, 1, lc, this.getLineMaxColumn(lc));
		},
		isDisposed() {
			return this._disposed;
		},
		pushStackElement() {},
		pushEditOperations(_before, edits) {
			const offsetOf = (line: number, col: number) => {
				const lines = this._value.split("\n");
				let off = 0;
				for (let i = 0; i < line - 1; i++) off += (lines[i]?.length ?? 0) + 1;
				return off + (col - 1);
			};
			for (const edit of edits) {
				const from = offsetOf(edit.range.startLineNumber, edit.range.startColumn);
				const to = offsetOf(edit.range.endLineNumber, edit.range.endColumn);
				this._value = this._value.slice(0, from) + edit.text + this._value.slice(to);
			}
			version++;
			for (const cb of [...this._changeListeners]) cb({ changes: edits });
			return null;
		},
		onDidChangeContent(cb) {
			this._changeListeners.add(cb);
			return { dispose: () => void this._changeListeners.delete(cb) };
		},
		onDidChangeOptions() {
			return { dispose() {} };
		},
		onWillDispose(cb) {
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
	Range: FakeRange,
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
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (s: string) => parseUri(s),
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Function: 11, Method: 5, Constructor: 8, Namespace: 2 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModel: (uri: { toString(): string }) => fakeModels.get(uri.toString()) ?? null,
		getModels: () => [...fakeModels.values()],
		createModel: (text: string, lang: string, uri: ReturnType<typeof makeUri>) => createFakeModel(text, lang, uri),
		setModelLanguage: (model: FakeModel, lang: string) => {
			model._lang = lang;
		},
		setModelMarkers: (model: FakeModel, owner: string, markers: any[]) => {
			recordedMarkers.set(`${model.uri.toString()}::${owner}`, markers);
		},
		onDidCreateModel: () => ({ dispose() {} }),
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

// Isolate dialogs.tsx against other test files' mock.module("../src/view/dialogs.tsx") stubs
// using the real FIFO DialogQueue so cross-file test order on Linux/macOS/Windows stays deterministic.
const [healthDialogOverlay, setHealthDialogOverlay] = createSignal<DialogOverlay | null>(null);
const healthDialogQueue = DialogQueue.unified(setHealthDialogOverlay);
const currentDialogOverlay = () => healthDialogOverlay();
const finishDialogOverlay = (overlay: DialogOverlay, value: any) => healthDialogQueue.finishOverlay(overlay, value);
function installHealthDialogsMock() {
	mock.module(resolve(REPO_ROOT, "src/view/dialogs.tsx"), () => withBrowse({
		currentDialogOverlay,
		finishDialogOverlay,
		ask: (title: string, value = "", options?: { secret?: boolean }) => healthDialogQueue.ask(title, value, options),
		choose: (title: string, buttons: string[], options: { danger?: string; details?: Record<string, string> } = {}) =>
			healthDialogQueue.choose(title, buttons, options),
		quickPick: (options: any) => (options?.canPickMany ? healthDialogQueue.quickPickMany(options) : healthDialogQueue.quickPick(options)),
		quickPickMany: (options: any) => healthDialogQueue.quickPickMany(options),
		browseWorkspaceFile: (options: any) => healthDialogQueue.browseWorkspaceFile({ ...options, exclude: new Set(options?.exclude ?? []) }),
		Dialogs: () => null,
		FileBrowserModal: () => null,
	}));
}
installHealthDialogsMock();

// Dynamic imports AFTER shims are installed
const { connect, disconnectForTest } = await import("../src/view/backend");
const {
	canonical,
	clearOutput,
	documents,
	forgetKeptRecord,
	handleRemoteWorkspaceChange,
	historyChanged,
	isPrimaryReadOnly,
	log,
	logLines,
	notify,
	relativeInWorkspace,
	removeWorkspaceFolder,
	setState,
	state,
} = await import("../src/view/state");
const { closeReview, openComparison } = await import("../src/view/editor/Review");
const { docAuditData, resetDocAuditForTest, useDocAudit } = await import("../src/view/docAudit");
const { createFileWithText, docs, setUpProject, undoSetUp, useProject } = await import("../src/view/project");
const { addDatabaseRegistryRow, exportRtm, generateSchemaDocFromSql, mendLinks, newSchema, newTicket, recordDocApproval, saveDocxExport, saveExportFile, updateCatalogs } = await import("../src/view/projectDocs");
const { recall } = await import("../src/view/graph/canvas");
const {
	diagnostics,
	isAllowedDocumentUri,
	isGitDocumentUri,
	isSafeDiagnosticUri,
	isScratchUri,
	normalizeSeverity,
	publishFindings,
	session,
} = await import("../src/view/lsp/session");
const { isSchemaDoc, TOML_CHARS, trackDoc, trackJson, trackToml, trackXml } = await import("../src/view/docCheck");
const { filterShortcutLabel } = await import("../src/view/FilterBox");
const { focusRowsBelow, focusRowsOrPanelFallback, handleTablistKeyDown } = await import("../src/view/panels/Rows");
const {
	endFollower,
	Output,
	outputFilterButtonTitle,
	OutputHeaderActions,
	outputScrollLocked,
	outputSelectedChannel,
	outputShowTimestamps,
	outputWordWrap,
	selectOutputChannel,
	setOutputScrollLocked,
	setOutputShowTimestamps,
	setOutputWordWrap,
} = await import("../src/view/panels/Output");
const {
	applyCombinedLinkMends,
	captureHealthWorkspaceGuard,
	createHealthActions,
	createHealthScopeState,
	findOpenTaskOffset,
	guessedMendQuestion,
	Health,
	isCheckFixReadOnly,
	isHealthPathReadOnly,
	MAX_HEALTH_ROWS,
	movedLinkMends,
	splitWikiMends,
} = await import("../src/view/panels/Health");
const { canActivateProjectFile, healthScopeReq, requestHealthScope } = await import("../src/view/panels/healthModel");
const {
	captureProblemsWorkspaceGuard,
	collectMergedProblems,
	counts,
	isSafeProblemUri,
	openProblemMenu,
	problemDedupKey,
	problemPath,
	problemRowKey,
	Problems,
	problemsFilterButtonTitle,
	ProblemsHeaderActions,
	problemsPanelState,
	scopedCounts,
	SeverityMark,
} = await import("../src/view/panels/Problems");
const { MAX_PROBLEMS_PER_FILE, MAX_PROBLEMS_TABLE_ROWS } = await import("../src/view/panels/problemsModel");
const {
	applyMinimalModelEdit,
	applyOutlineCollapseAll,
	buildSymbolKeyMap,
	createObjectsFilterState,
	csvColumns,
	groupWorkspaceProcedures,
	mdSections,
	Objects,
	outlineFollow,
	outlineSort,
	planCollapseKey,
	planStages,
	setOutlineFollow,
	setOutlineSort,
	sortSections,
	sortSymbols,
	symbolCollapseKey,
	SymbolOutline,
	symbols,
	symbolsReadyPath,
	useSymbols,
} = await import("../src/view/panels/Objects");
const { StatusBar } = await import("../src/view/StatusBar");

const origWorkspace = snapshot(state.workspace);
const origSettings = structuredClone(snapshot(state.settings));

/** Mulberry32 PRNG for deterministic FSM tests. */
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function resetViewState() {
	closeReview();
	for (const m of [...fakeModels.values()]) {
		publishFindings(m as any, "starlims-lsp", null);
		publishFindings(m as any, "plan", null);
		publishFindings(m as any, "doc-tables", null);
		publishFindings(m as any, "json", null);
		publishFindings(m as any, "toml", null);
		publishFindings(m as any, "xml", null);
		m.dispose();
	}
	fakeModels.clear();
	recordedMarkers.clear();
	documents.clear();
	forgetKeptRecord();
	clearOutput("all");
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.dirty = {};
		s.settings = structuredClone(DEFAULT_SETTINGS);
	});
	problemsPanelState.reset();
	problemsPanelState.setViewMode("tree");
	problemsPanelState.setTableSort({ key: "priority", dir: "asc" });
	resetDocAuditForTest();
	selectOutputChannel("all");
	setOutputScrollLocked(false);
	localStorage.clear();
	// Drain any lingering queued dialog from a failed/cancelled test (bounded loop)
	for (let guard = 0; guard < 32; guard++) {
		const stray = currentDialogOverlay();
		if (!stray) break;
		finishDialogOverlay(stray, null);
		flush();
	}
	flush();
}

beforeEach(() => {
	installHealthDialogsMock();
});

afterEach(() => {
	disconnectForTest();
	resetViewState();
});

afterAll(() => {
	disconnectForTest();
	resetViewState();
	setState((s) => {
		s.workspace = origWorkspace;
		s.settings = structuredClone(origSettings);
	});
	flush();
	restoreGlobalDescriptors();
});

// ============================================================================
// 1. OUTPUT STORE, RING BUFFER, SANITIZATION, PERSISTENCE & ENDFOLLOWER FSM
// ============================================================================

describe("Output store, log sanitization, ring buffer, persistence & endFollower FSM [REQ-13] [REQ-14] [REQ-15] [KNOB-07] [KNOB-08] [KNOB-12] [CTR-06] [STATE-05] [STATE-06] [ERR-09]", () => {
	test("log() sanitizes invalid channel/level, strips ANSI/CR, drops blank lines, caps at 1500, and mirrors error toasts (B14) [REQ-13] [REQ-15] [KNOB-12] [ERR-09]", () => {
		clearOutput("all");
		flush();

		log("\x1b[31mError:\x1b[0m Bench Unit 01 failed\r\n", "bogus-ch" as any, "fatal" as any);
		log("   \r\n\t  ", "lsp"); // whitespace-only dropped
		log("LSP initialized", "lsp", "info");
		notify("Disk write failed for EQ-01", "error");
		flush();

		const entries = snapshot(state.outputEntries);
		expect(entries).toHaveLength(3);
		expect(entries[0]!.channel).toBe("studio"); // sanitized from invalid channel
		expect(entries[0]!.level).toBe("error"); // inferred fallback from "Error: ... failed"
		expect(entries[0]!.text).toBe("Error: Bench Unit 01 failed");
		expect(entries[1]!.channel).toBe("lsp");
		expect(entries[2]!.level).toBe("error");
		expect(entries[2]!.text).toContain("Disk write failed");

		// What is said in passing is kept as well: the note is gone in four seconds (ADR 0070).
		notify("Set 2 documents aside");
		flush();
		const kept = snapshot(state.outputEntries).at(-1)!;
		expect([kept.channel, kept.level, kept.text]).toEqual(["studio", "info", "Set 2 documents aside"]);

		// Scoped channel clear removes only lsp entries
		clearOutput("lsp");
		flush();
		expect(snapshot(state.outputEntries).every((e) => e.channel !== "lsp")).toBe(true);
		expect(snapshot(state.outputEntries)).toHaveLength(3);

		// Cap at 1500 entries (and legacy state.output at 500)
		for (let i = 0; i < 1530; i++) {
			log(`line-${i}`, "docs", "info");
		}
		flush();
		const capped = snapshot(state.outputEntries);
		expect(capped).toHaveLength(1500);
		expect(capped[capped.length - 1]!.text).toBe("line-1529");
		expect(capped[0]!.text).toBe("line-30");
		expect(snapshot(state.output)).toHaveLength(500);

		// Switching workspace root retains session logs (Q4)
		setState((s) => {
			s.workspace = { root: "/ws-a", name: "Primary", folders: [{ path: "/ws-a", name: "Primary" }] } as Workspace;
		});
		flush();
		setState((s) => {
			s.workspace = { root: "/ws-b", name: "Secondary", folders: [{ path: "/ws-b", name: "Secondary" }] } as Workspace;
		});
		flush();
		expect(snapshot(state.outputEntries)).toHaveLength(1500);
	});

	test("Output wordWrap & showTimestamps persist to localStorage while lock/channel stay session-only (Q4) [REQ-14] [KNOB-07] [KNOB-08]", () => {
		setOutputWordWrap(false);
		setOutputShowTimestamps(false);
		selectOutputChannel("lsp");
		setOutputScrollLocked(true);
		flush();

		expect(outputWordWrap()).toBe(false);
		expect(outputShowTimestamps()).toBe(false);
		expect(recall(OUTPUT_WORD_WRAP_KEY)).toBe("off");
		expect(recall(OUTPUT_TIMESTAMPS_KEY)).toBe("off");
		expect(outputSelectedChannel()).toBe("lsp");
		expect(outputScrollLocked()).toBe(true);

		setOutputWordWrap(true);
		setOutputShowTimestamps(true);
		flush();
		expect(recall(OUTPUT_WORD_WRAP_KEY)).toBe("on");
		expect(recall(OUTPUT_TIMESTAMPS_KEY)).toBe("on");
	});

	test("endFollower seeded 200-step FSM follows new lines past 1500-entry ring cap, pauses on scroll-up, and resumes on follow() (B1) [REQ-14] [STATE-05]", () => {
		const rng = mulberry32(424242);
		const follower = endFollower();
		const el = { scrollTop: 0, scrollHeight: 200, clientHeight: 200 };
		let expectedFollowing = true;
		let scrollHeight = 200;

		for (let step = 0; step < 200; step++) {
			const action = Math.floor(rng() * 5);
			if (action <= 1) {
				// New log line arrives (simulating monotonic ID growth even when entry count stays pinned at 1500)
				scrollHeight += 18;
				el.scrollHeight = scrollHeight;
				if (follower.following()) {
					el.scrollTop = el.scrollHeight;
				}
				expect(follower.following()).toBe(expectedFollowing);
				if (expectedFollowing) expect(el.scrollTop).toBe(scrollHeight);
				else expect(el.scrollTop).toBeLessThan(scrollHeight);
			} else if (action === 2) {
				// User scrolls far up (> 40px from bottom) -> pauses tail-following
				el.scrollHeight = Math.max(el.scrollHeight, 600);
				scrollHeight = el.scrollHeight;
				el.scrollTop = 10;
				follower.scrolled(el);
				expectedFollowing = false;
				expect(follower.following()).toBe(false);
			} else if (action === 3) {
				// User scrolls within NEAR_END (< 40px from bottom) -> resumes following
				el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 20);
				follower.scrolled(el);
				expectedFollowing = true;
				expect(follower.following()).toBe(true);
			} else {
				// Channel switch or Scroll Lock unlock calls follow() -> unconditionally resumes & pins to bottom
				follower.follow();
				el.scrollTop = el.scrollHeight;
				expectedFollowing = true;
				expect(follower.following()).toBe(true);
				expect(el.scrollTop).toBe(el.scrollHeight);
			}
		}
	});
});

// ============================================================================
// 2. NON-SSL VALIDATORS (docCheck.ts) & OWNER ISOLATION
// ============================================================================

describe("Non-SSL validators (trackDoc, trackJson, trackXml) and owner isolation [REQ-16] [CTR-02] [CTR-03] [CTR-04] [CTR-07] [ERR-02] [ERR-03] [ERR-04]", () => {
	test("trackDoc flags ADR 0008 table issues, skips schema folder (except schema='.'), and clears on dispose [REQ-16] [CTR-07]", () => {
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws" }] } as Workspace;
			s.project = { schema: "schema" } as any;
		});
		flush();

		const badMd = "# Spec\n\n| A | B | C | D | E |\n| --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 |\n";
		const docModel = createFakeModel(badMd, "markdown", makeUri("file", "/ws/docs/spec.md"));
		trackDoc(docModel as any, "/ws/docs/spec.md");
		flush();

		const diags = diagnostics[docModel.uri.toString()] ?? [];
		expect(diags.length).toBeGreaterThan(0);
		expect(diags[0]!.code).toBe("table-rule");
		expect(diags[0]!.source).toBe("docs");
		expect(diags[0]!.severity).toBe(3);

		// Schema doc skipped when schema = "schema"
		const schemaModel = createFakeModel(badMd, "markdown", makeUri("file", "/ws/schema/TABLES.md"));
		trackDoc(schemaModel as any, "/ws/schema/TABLES.md");
		flush();
		expect(diagnostics[schemaModel.uri.toString()] ?? []).toEqual([]);

		// When schema = ".", root docs are NOT silenced
		setState((s) => {
			s.project = { schema: "." } as any;
		});
		flush();
		const rootMdModel = createFakeModel(badMd, "markdown", makeUri("file", "/ws/README.md"));
		trackDoc(rootMdModel as any, "/ws/README.md");
		flush();
		expect((diagnostics[rootMdModel.uri.toString()] ?? []).length).toBeGreaterThan(0);

		// Dispose clears doc-tables findings without touching other owners
		docModel.dispose();
		flush();
		expect(diagnostics[docModel.uri.toString()] ?? []).toEqual([]);
	});

	test("trackJson reports BOM and EOF backslash faults under owner 'json' and isolates from other owners (B13) [CTR-03] [CTR-07] [ERR-02]", () => {
		const uri = makeUri("file", "/ws/config/bench.json");
		const model = createFakeModel('\uFEFF{"unit":"EQ-01"}', "json", uri);
		trackJson(model as any);
		// Add a separate owner finding on the same model to verify isolation
		publishFindings(model as any, "plan", [{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 2, message: "Plan note", code: "plan", source: "docs" }]);
		flush();

		const combined = diagnostics[uri.toString()] ?? [];
		expect(combined.some((d) => d.code === "json" && d.message.includes("UTF-8 BOM"))).toBe(true);
		expect(combined.some((d) => d.code === "plan")).toBe(true);

		// Clearing plan owner preserves json diagnostic
		publishFindings(model as any, "plan", null);
		flush();
		const jsonOnly = diagnostics[uri.toString()] ?? [];
		expect(jsonOnly).toHaveLength(1);
		expect(jsonOnly[0]!.code).toBe("json");
		model.dispose();
	});

	test("trackXml verifies parsererror namespace, handles WebKit & Gecko text, ignores non-XML and >2M files [CTR-04] [ERR-03]", () => {
		let nextMode: "ok" | "literal" | "webkit" | "gecko" = "ok";
		(globalThis as any).DOMParser = class {
			parseFromString() {
				if (nextMode === "ok") return { querySelectorAll: () => [] };
				if (nextMode === "literal") {
					// Literal <parsererror> in user XML namespace must NOT be treated as a parse failure!
					return {
						querySelectorAll: () => [{ namespaceURI: "http://example.test/custom", textContent: "user element", querySelector: () => null }],
					};
				}
				if (nextMode === "webkit") {
					return {
						querySelectorAll: () => [
							{
								namespaceURI: "http://www.w3.org/1999/xhtml",
								querySelector: () => ({ textContent: "error on line 2 at column 5: Opening and ending tag mismatch: a line 1 and b" }),
								textContent: "",
							},
						],
					};
				}
				return {
					querySelectorAll: () => [
						{
							namespaceURI: "http://www.mozilla.org/newlayout/xml/parsererror.xml",
							querySelector: () => null,
							textContent: "XML Parsing Error: not well-formed\nLocation: file:///bench.xml\nLine Number 1, Column 8:",
						},
					],
				};
			}
		};

		// Non-XML .config skipped
		nextMode = "webkit";
		const iniConfig = createFakeModel("[settings]\nkey=val", "xml", makeUri("file", "/ws/app.config"));
		trackXml(iniConfig as any);
		flush();
		expect(diagnostics[iniConfig.uri.toString()] ?? []).toEqual([]);

		// Literal <parsererror> inside valid XML ignored
		nextMode = "literal";
		const literalXml = createFakeModel("<root><parsererror>ok</parsererror></root>", "xml", makeUri("file", "/ws/lit.xml"));
		trackXml(literalXml as any);
		flush();
		expect(diagnostics[literalXml.uri.toString()] ?? []).toEqual([]);

		// Genuine WebKit parsererror flagged
		nextMode = "webkit";
		const badWebkit = createFakeModel("<a>\n</b>", "xml", makeUri("file", "/ws/bad-wk.xml"));
		trackXml(badWebkit as any);
		flush();
		const wkDiags = diagnostics[badWebkit.uri.toString()] ?? [];
		expect(wkDiags).toHaveLength(1);
		expect(wkDiags[0]!.code).toBe("xml");
		expect(wkDiags[0]!.line).toBe(2);
		expect(wkDiags[0]!.message).toContain("</b>");

		// Genuine Gecko parsererror flagged
		nextMode = "gecko";
		const badGecko = createFakeModel("<root attr=>", "xml", makeUri("file", "/ws/bad-gk.xml"));
		trackXml(badGecko as any);
		flush();
		const gkDiags = diagnostics[badGecko.uri.toString()] ?? [];
		expect(gkDiags).toHaveLength(1);
		expect(gkDiags[0]!.message).toContain("Not well-formed");

		// Oversized XML (> 2,000,000 chars) safely skipped
		const hugeXml = createFakeModel(`<root>${"a".repeat(2_000_050)}</root>`, "xml", makeUri("file", "/ws/huge.xml"));
		trackXml(hugeXml as any);
		flush();
		expect(diagnostics[hugeXml.uri.toString()] ?? []).toEqual([]);
	});
});

// ============================================================================
// 3. HEALTH PURE REPAIR HELPERS, MULTI-ROOT & PROBLEMS/OUTLINE EXPORTS
// ============================================================================

describe("Health safe repair helpers, Problems scopedCounts/dedup, Outline collapse keys & Multi-root paths [REQ-06] [REQ-07] [REQ-08] [REQ-09] [REQ-12] [REQ-18] [REQ-20] [KNOB-09] [KNOB-10] [KNOB-11] [CTR-08] [CTR-09] [ERR-05] [ERR-06]", () => {
	test("Health safe repairs refuse stale offsets, rewrite multi-mends without drift, and keep guessed wikilinks separate [REQ-06] [CTR-09] [ERR-05] [ERR-06]", () => {
		const md = "# Tasks\n- [ ] Check Bench Unit 01\n- [ ] Verify EQ-01 log\n";
		const exactOff = md.indexOf("[ ] Verify EQ-01 log") + 1;
		expect(findOpenTaskOffset(md, { offset: exactOff, line: 3, text: "Verify EQ-01 log" })).toBe(exactOff);
		// Shifted offset still resolves via line + exact text
		expect(findOpenTaskOffset(md, { offset: exactOff + 10, line: 3, text: "Verify EQ-01 log" })).toBe(exactOff);
		// Stale/altered task text refuses cleanly (-1) so we never tick the wrong checkbox (ERR-05)
		expect(findOpenTaskOffset(md, { offset: exactOff, line: 3, text: "Completely different task" })).toBe(-1);

		// Combined link + wikilink mends on same line apply in reverse column order without column drift
		const line = "See [Old](old.md) and [[OldNote]] today.\n";
		const mended = applyCombinedLinkMends(line, [
			{ kind: "path", edit: { line: 1, column: line.indexOf("old.md"), href: "old.md", instead: "moved/new.md" } },
			{ kind: "wiki", edit: { line: 1, column: line.indexOf("OldNote"), name: "OldNote", href: "[[OldNote]]", instead: "sub/OldNote" } },
		]);
		expect(mended.done).toBe(2);
		expect(mended.text).toBe("See [Old](moved/new.md) and [[sub/OldNote]] today.\n");

		// Guessed wikilinks stay excluded from bulk movedLinkMends (ERR-06)
		const split = splitWikiMends([
			{ line: 1, column: 2, name: "Alpha", href: "[[Alpha]]", instead: "archive/Alpha" },
			{ line: 2, column: 2, name: "Gamma", href: "[[Gamma]]", instead: "Delta" },
		]);
		expect(split.moved).toHaveLength(1);
		expect(split.guessed).toHaveLength(1);
		expect(guessedMendQuestion("SPEC.md", split.guessed)).toContain("SPEC.md");
		expect(guessedMendQuestion("SPEC.md", split.guessed)).toContain("[[Gamma]] → [[Delta]]");

		const bulk = movedLinkMends([
			{
				path: "/ws/docs/SPEC.md",
				fix: { kind: "mend-wikilinks", mends: [...split.moved, ...split.guessed] },
			},
		]);
		expect(bulk.checks).toBe(1);
		expect(bulk.guessed).toBe(1);
		expect(bulk.byPath.get(canonical("/ws/docs/SPEC.md"))?.mends).toHaveLength(1); // only moved, never guessed!
	});

	test("Problems problemPath, problemDedupKey, problemRowKey, counts & scopedCounts preserve untitled URIs and track active vs project [REQ-08] [REQ-09] [REQ-12] [CTR-08]", async () => {
		expect(problemPath("untitled:Untitled-1")).toBe("untitled:Untitled-1");
		expect(problemPath("file:///ws/scripts/EQ01.ssl")).toContain("EQ01.ssl");

		// Dedup key matches normalized path + line + col + code + message
		const k1 = problemDedupKey("/ws/docs/SPEC.md", 10, 1, "table-rule", "5 columns");
		const k2 = problemDedupKey("/ws/docs/SPEC.md", 10, 1, "table-rule", "5 columns");
		const k3 = problemDedupKey("/ws/docs/SPEC.md", 11, 1, "table-rule", "5 columns");
		expect(k1).toBe(k2);
		expect(k1).not.toBe(k3);
		expect(problemRowKey("file:///ws/a.ssl", { line: 4, column: 2, code: "E1", message: "Bad" })).toContain("E1");

		// Live diagnostics populate counts() & scopedCounts() reactively
		const activeModel = createFakeModel("x", "ssl", makeUri("file", "/ws/scripts/EQ01.ssl"));
		const otherModel = createFakeModel("y", "ssl", makeUri("file", "/ws/scripts/EQ02.ssl"));
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws" }] } as Workspace;
			s.groups = [{ tabs: ["/ws/scripts/EQ01.ssl"], active: "/ws/scripts/EQ01.ssl" }];
			s.activeGroup = 0;
		});
		publishFindings(activeModel as any, "starlims-lsp", [
			{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 1, message: "Err 1", code: "E01", source: "starlims-lsp" },
		]);
		publishFindings(otherModel as any, "starlims-lsp", [
			{ line: 2, column: 1, endLine: 2, endColumn: 2, severity: 2, message: "Warn 1", code: "W01", source: "starlims-lsp" },
		]);
		flush();

		expect(counts()).toEqual({ errors: 1, warnings: 1, other: 0 });
		const scoped = scopedCounts();
		expect(scoped.activeLabel).toBe("EQ01.ssl");
		expect(scoped.active.errors).toBe(1);
		expect(scoped.project.warnings).toBe(1);
		expect(scoped.total.total).toBe(2);
		// The change of another file in front of it: that one is what is looked at.
		setState((s) => void (s.centerView = "editors"));
		await openComparison({ title: "What the agent changed: EQ02.ssl", path: "/ws/scripts/EQ02.ssl", before: "x", after: "y", language: "ssl", beforeLabel: "Before", afterLabel: "Now" });
		flush();
		expect(scopedCounts()).toMatchObject({ activeLabel: "EQ02.ssl", active: { warnings: 1 }, project: { errors: 1 } });
		closeReview();
		flush();
		expect(scopedCounts().activeLabel).toBe("EQ01.ssl");
		// Every number and label asks for them: they are gathered once for a change, not once for each.
		const gathered = collectMergedProblems();
		expect(collectMergedProblems()).toBe(gathered);
		publishFindings(otherModel as any, "starlims-lsp", []);
		flush();
		expect([collectMergedProblems() === gathered, counts().warnings]).toEqual([false, 0]);
	});

	test("Outline collapse keys scope per canonical file, applyOutlineCollapseAll toggles only active keys, and prefs persist [REQ-18] [KNOB-09] [KNOB-10] [KNOB-11]", () => {
		setOutlineSort("name");
		setOutlineFollow(false);
		flush();
		expect(recall("outline.sort")).toBe("name");
		expect(recall("outline.follow")).toBe("off");
		setOutlineSort("position");
		setOutlineFollow(true);
		flush();

		const symA = { name: "Init", kind: 12, range: { start: { line: 1, character: 0 }, end: { line: 5, character: 0 } }, selectionRange: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } } } as any;
		const key1 = buildSymbolKeyMap([symA], "/ws/a.ssl").get(symA)!;
		const key2 = buildSymbolKeyMap([symA], "/ws/b.ssl").get(symA)!;
		expect(key1).not.toBe(key2);
		expect(symbolCollapseKey("/ws/a.ssl:sym:", "Init", 0)).toContain("Init@0");
		expect(planCollapseKey("/ws/a.plan.json", "s1")).not.toBe(planCollapseKey("/ws/b.plan.json", "s1"));

		// applyOutlineCollapseAll collapses all active keys when any is open, expands all when all are closed, without touching other files
		const otherFileKey = key2;
		const collapsed = applyOutlineCollapseAll(new Set([otherFileKey]), [key1]);
		expect(collapsed.has(key1)).toBe(true);
		expect(collapsed.has(otherFileKey)).toBe(true);
		const expanded = applyOutlineCollapseAll(collapsed, [key1]);
		expect(expanded.has(key1)).toBe(false);
		expect(expanded.has(otherFileKey)).toBe(true);

		// applyMinimalModelEdit patches only the changed span (ADR 0002)
		const model = createFakeModel("# One\nBody\n# Two\n", "markdown", makeUri("file", "/ws/doc.md"));
		expect(applyMinimalModelEdit(model as any, "# One\nBody\n## Two\n")).toBe(true);
		expect(model.getValue()).toBe("# One\nBody\n## Two\n");
		expect(applyMinimalModelEdit(model as any, "# One\nBody\n## Two\n")).toBe(false);
	});

	test("relativeInWorkspace prefixes folder names cleanly in multi-root workspaces (B11) [REQ-07] [REQ-20]", () => {
		const rootA = join(REPO_ROOT, "ws-primary");
		const rootB = join(REPO_ROOT, "ws-secondary");
		setState((s) => {
			s.workspace = {
				root: rootA,
				name: "Primary",
				folders: [
					{ path: rootA, name: "Primary" },
					{ path: rootB, name: "Secondary", readOnly: true },
				],
			} as Workspace;
		});
		flush();

		expect(relativeInWorkspace(join(rootA, "scripts", "EQ01.ssl")).replace(/\\/g, "/")).toBe("Primary/scripts/EQ01.ssl");
		expect(relativeInWorkspace(join(rootB, "scripts", "EQ02.ssl")).replace(/\\/g, "/")).toBe("Secondary/scripts/EQ02.ssl");
	});
});

async function withMockBackend<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: () => Promise<T>,
): Promise<T> {
	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined;
			return new Response("ok");
		},
		websocket: {
			async message(ws, raw) {
				const call = JSON.parse(String(raw)) as { id: number; method: string; args: unknown[] };
				try {
					const result = await handler(call.method, call.args);
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const savedLoc = (globalThis as any).location;
	(globalThis as any).location = { protocol: "http:", host: `127.0.0.1:${server.port}` };
	try {
		await connect();
		return await fn();
	} finally {
		disconnectForTest();
		server.stop(true);
		(globalThis as any).location = savedLoc;
	}
}

describe("Health & Problems reactive mount & Pass 2 regression ratchets (D1-D5) [REQ-01] [REQ-02] [REQ-03] [REQ-05] [REQ-07] [REQ-11] [KNOB-01] [KNOB-02] [KNOB-05] [STATE-01] [STATE-02]", () => {
	test("Health() mounts cleanly inside createRoot with populated project docs without TDZ crash (D1) [REQ-01] [REQ-02] [KNOB-02]", async () => {
		const root = "/ws/bench-unit-01";
		const projDocs: DocFile[] = [
			{ path: `${root}/.ssl-studio/project.toml`, name: "project.toml", group: "project", exists: true, untouched: false },
			{ path: `${root}/README.md`, name: "README.md", group: "project", exists: true, untouched: true },
			{ path: `${root}/AGENTS.md`, name: "AGENTS.md", group: "project", exists: false },
		];
		await withMockBackend(
			(method) => (method === "docs" ? projDocs : null),
			async () => {
				setState((s) => {
					s.workspace = { root, name: "Bench", folders: [{ path: root, name: "Bench", primary: true }] } as Workspace;
					s.groups = [{ tabs: [`${root}/README.md`], active: `${root}/README.md` }];
					s.activeGroup = 0;
				});
				flush();

				let stopProj: (() => void) | undefined;
				let stopHealth: (() => void) | undefined;
				try {
					createRoot((dispose) => {
						stopProj = dispose;
						useProject();
					});
					await new Promise((r) => setTimeout(r, 220));
					flush();
					expect(docs().length).toBe(3);

					// Mounting real Health() synchronously evaluates filteredProjectFiles & all memos/effects — must NOT throw TDZ ReferenceError!
					expect(() => {
						createRoot((dispose) => {
							stopHealth = dispose;
							Health();
						});
						flush();
					}).not.toThrow();
				} finally {
					stopHealth?.();
					stopProj?.();
				}
			},
		);
	});

	test("[C2-D2] [REQ-11] [KNOB-05] [KNOB-06] [STATE-03] [STATE-04] Problems() resets filters/folds on same-Primary [A, B] -> [A, C] resets AND while unmounted across A -> B -> A, while preserving filters across tab switches in the same workspace", async () => {
		const rootA = join(REPO_ROOT, "ws-a-d2");
		const rootB = join(REPO_ROOT, "ws-b-d2");
		const rootC = join(REPO_ROOT, "ws-c-d2");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		const wsB: Workspace = {
			root: rootB,
			name: "B",
			folders: [{ path: rootB, name: "B", primary: true }],
		};

		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = wsAB;
					s.groups = [{ tabs: [join(rootA, "docs", "Spec.md")], active: join(rootA, "docs", "Spec.md") }];
					s.activeGroup = 0;
				});
				const docModel = createFakeModel("# A\n", "markdown", makeUri("file", join(rootA, "docs", "Spec.md")));
				publishFindings(docModel as any, "doc-tables", [
					{ line: 2, column: 1, endLine: 2, endColumn: 5, severity: 3, message: "5 columns", code: "table-rule", source: "docs" },
					// Duplicate diagnostic inside diagnostics[uri] must be deduplicated by collectMergedProblems (B3)
					{ line: 2, column: 1, endLine: 2, endColumn: 5, severity: 3, message: "5 columns", code: "table-rule", source: "docs" },
				]);
				flush();

				// Verify B3 deduplication behaviorally
				const merged = collectMergedProblems();
				expect(merged).toHaveLength(1);
				expect(merged[0]!.list).toHaveLength(1);

				// Mount Problems() + ProblemsHeaderActions()
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					ProblemsHeaderActions();
					Problems();
				});
				try {
					flush();
					// Mutate every Problems filter & fold knob
					problemsPanelState.setScope("docs");
					problemsPanelState.setActiveFileOnly(true);
					problemsPanelState.setSeverityFilter({ errors: true, warnings: false, info: true });
					problemsPanelState.filterBox.open();
					problemsPanelState.setQuery("table");
					problemsPanelState.filterBox.settle();
					flush();
					// B2: explicit collapse works while text query is active; typing a fresh query clears collapse overrides
					problemsPanelState.dispatchFold({ type: "toggleCurrent" });
					problemsPanelState.dispatchFold({ type: "collapseAll", uris: [docModel.uri.toString()] });
					flush();

					expect(problemsPanelState.foldState().currentCollapsed).toBe(true);
					expect(problemsPanelState.filterBox.shown()).toBe(true);
					problemsPanelState.setQuery("columns");
					flush();
					expect(problemsPanelState.foldState().currentCollapsed).toBe(false);
					problemsPanelState.dispatchFold({ type: "toggleCurrent" });
					flush();
					expect(problemsPanelState.foldState().currentCollapsed).toBe(true);

					// Failure A: same-Primary [A, B] -> [A, C] full reset while mounted MUST clear all filters & folds
					await handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					expect(problemsPanelState.scope()).toBe("all");
					expect(problemsPanelState.activeFileOnly()).toBe(false);
					expect(problemsPanelState.severityFilter()).toEqual({ errors: true, warnings: true, info: true });
					expect(problemsPanelState.query()).toBe("");
					expect(problemsPanelState.filterBox.shown()).toBe(false);
					expect(problemsPanelState.foldState().currentCollapsed).toBe(false);
					expect(problemsPanelState.foldState().collapsedProjectUris.size).toBe(0);

					// Set a new filter & collapse Current in [A, C], unmount (like switching bottom tab to Output), then remount in SAME workspace & SAME active file -> both filter AND collapsed Current preserved (C2P2-D2)!
					const file1 = join(rootA, "docs", "Spec.md");
					const file2 = join(rootA, "docs", "Other.md");
					setState((s) => {
						s.groups = [{ tabs: [file1, file2], active: file1 }];
						s.activeGroup = 0;
					});
					flush();
					problemsPanelState.filterBox.open();
					problemsPanelState.setQuery("keep-me");
					problemsPanelState.setSeverityFilter({ errors: true, warnings: true, info: false });
					flush();
					problemsPanelState.dispatchFold({ type: "toggleCurrent" });
					flush();
					expect(problemsPanelState.foldState().currentCollapsed).toBe(true);
				} finally {
					dispose();
				}

				// Remount in SAME workspace [A, C] on SAME active file -> user filter AND Current fold state preserved!
				createRoot((d) => {
					dispose = d;
					Problems();
				});
				flush();
				expect(problemsPanelState.query()).toBe("keep-me");
				expect(problemsPanelState.severityFilter().info).toBe(false);
				expect(problemsPanelState.foldState().currentCollapsed).toBe(true);

				// Switching active file while mounted expands Current for the new file
				const file1 = join(rootA, "docs", "Spec.md");
				const file2 = join(rootA, "docs", "Other.md");
				setState((s) => {
					s.groups[0]!.active = file2;
				});
				flush();
				expect(problemsPanelState.foldState().currentCollapsed).toBe(false);

				// Collapse Current on file2, unmount, switch active file to file1 while unmounted, remount -> expands for file1!
				problemsPanelState.dispatchFold({ type: "toggleCurrent" });
				flush();
				expect(problemsPanelState.foldState().currentCollapsed).toBe(true);
				dispose();
				setState((s) => {
					s.groups[0]!.active = file1;
				});
				flush();
				createRoot((d) => {
					dispose = d;
					Problems();
				});
				flush();
				expect(problemsPanelState.foldState().currentCollapsed).toBe(false);

				// Failure B: unmount Problems, switch workspaces [A, C] -> [B] -> [A, C], then remount -> MUST NOT leak old filter!
				dispose();
				await handleRemoteWorkspaceChange(wsB, "reset");
				await handleRemoteWorkspaceChange(wsAC, "reset");
				flush();

				createRoot((d) => {
					dispose = d;
					Problems();
				});
				try {
					flush();
					expect(problemsPanelState.query()).toBe("");
					expect(problemsPanelState.filterBox.shown()).toBe(false);
					expect(problemsPanelState.scope()).toBe("all");
					expect(problemsPanelState.severityFilter()).toEqual({ errors: true, warnings: true, info: true });
					expect(problemsPanelState.foldState().currentCollapsed).toBe(false);
				} finally {
					dispose();
				}
			},
		);
	});

	test("Health.tsx preserves requestHealthScope('project') on mount (D2), resets cleanly without STRICT_READ_UNTRACKED (D7), and never replays consumed seq on remount [REQ-01] [REQ-02] [REQ-03] [REQ-07] [REQ-20] [KNOB-01] [KNOB-02] [STATE-01] [STATE-02]", () => {
		const strictWarnings: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		console.warn = (...args: unknown[]) => {
			strictWarnings.push(args.map(String).join(" "));
		};
		console.error = (...args: unknown[]) => {
			strictWarnings.push(args.map(String).join(" "));
		};
		try {
			// D2 reactive proof: active file is open in ws-a, requestHealthScope("project") fires BEFORE mount
			setState((s) => {
				s.workspace = { root: "/ws/alpha", name: "Alpha", folders: [{ path: "/ws/alpha", name: "Alpha", primary: true }] } as Workspace;
				s.groups = [{ tabs: ["/ws/alpha/README.md"], active: "/ws/alpha/README.md" }];
				s.activeGroup = 0;
			});
			flush();

			requestHealthScope("project");
			flush();

			// Mount 1: pending requestHealthScope("project") MUST win over initial active-file default and NOT be clobbered by workspace-root effect
			const first = createRoot((dispose) => ({ ctrl: createHealthScopeState(), dispose }));
			try {
				flush();
				expect(first.ctrl.healthScope()).toBe("project");

				// Mutate filters & accordion overrides, then switch workspace root -> everything resets cleanly (B7, D2, D7)
				first.ctrl.setHealthMode("warnings");
				first.ctrl.filterBox.open();
				first.ctrl.setHealthQuery("drift");
				first.ctrl.filterBox.settle();
				first.ctrl.setSectionOverrides({ tasks: true });
				flush();
				expect(first.ctrl.filterBox.shown()).toBe(true);

				setState((s) => {
					s.workspace = { root: "/ws/beta", name: "Beta", folders: [{ path: "/ws/beta", name: "Beta", primary: true }] } as Workspace;
				});
				flush();
				expect(first.ctrl.healthMode()).toBe("all");
				expect(first.ctrl.healthQuery()).toBe("");
				expect(first.ctrl.filterBox.shown()).toBe(false);
				expect(first.ctrl.sectionOverrides()).toEqual({});
				expect(first.ctrl.healthScope()).toBe("file");
			} finally {
				first.dispose();
			}

			// Mount 2: already-consumed seq MUST NOT replay on remount (B7)
			const second = createRoot((dispose) => ({ ctrl: createHealthScopeState(), dispose }));
			try {
				flush();
				expect(second.ctrl.healthScope()).toBe("file");
			} finally {
				second.dispose();
			}
		} finally {
			console.warn = origWarn;
			console.error = origErr;
		}
		// Zero Solid 2.0.3 dev diagnostics emitted on mount or workspace switch
		expect(strictWarnings.filter((w) => /STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|REACTIVE_WRITE_IN_OWNED_SCOPE/.test(w))).toEqual([]);
	});

	test("Objects.tsx real sortSymbols, sortSections, outlineSort, and outlineFollow honor Position/Name/Type & Follow prefs [REQ-18] [KNOB-09] [KNOB-10]", () => {
		const syms = [
			{ name: "Zeta", kind: 12, range: { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }, selectionRange: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } } },
			{ name: "Alpha", kind: 5, range: { start: { line: 5, character: 0 }, end: { line: 6, character: 0 } }, selectionRange: { start: { line: 5, character: 0 }, end: { line: 5, character: 5 } } },
			{ name: "Beta", kind: 2, range: { start: { line: 9, character: 0 }, end: { line: 10, character: 0 } }, selectionRange: { start: { line: 9, character: 0 }, end: { line: 9, character: 4 } } },
		] as any[];

		expect(sortSymbols(syms, "position").map((s) => s.name)).toEqual(["Zeta", "Alpha", "Beta"]);
		expect(sortSymbols(syms, "name").map((s) => s.name)).toEqual(["Alpha", "Beta", "Zeta"]);
		expect(sortSymbols(syms, "kind").map((s) => s.name)).toEqual(["Beta", "Alpha", "Zeta"]);

		const secs = [
			{ text: "Zeta", level: 2, line: 1, endLine: 2, slug: "zeta", children: [], openTasks: 0, doneTasks: 0 },
			{ text: "Alpha", level: 1, line: 3, endLine: 4, slug: "alpha", children: [], openTasks: 0, doneTasks: 0 },
			{ text: "Beta", level: 2, line: 5, endLine: 6, slug: "beta", children: [], openTasks: 0, doneTasks: 0 },
		] as any[];

		expect(sortSections(secs, "position").map((s) => s.text)).toEqual(["Zeta", "Alpha", "Beta"]);
		expect(sortSections(secs, "name").map((s) => s.text)).toEqual(["Alpha", "Beta", "Zeta"]);
		expect(sortSections(secs, "kind").map((s) => s.text)).toEqual(["Alpha", "Beta", "Zeta"]);

		for (const mode of ["position", "name", "kind"] as const) {
			for (const follow of [true, false]) {
				setOutlineSort(mode);
				setOutlineFollow(follow);
				flush();
				expect(outlineSort()).toBe(mode);
				expect(outlineFollow()).toBe(follow);
				expect(recall("outline.sort")).toBe(mode);
				expect(recall("outline.follow")).toBe(follow ? "on" : "off");
			}
		}
		setOutlineSort("position");
		setOutlineFollow(true);
		flush();
	});
});

// ============================================================================
// 4. REAL SOLID 2.0.3 DEV-RUNTIME MOUNTS, TRACKTOML & NARROW CSS CONTRACTS
// ============================================================================

describe("Full Solid 2.0.3 dev-runtime mounts, async trackToml seq-guard, and CSS/a11y layout contracts [REQ-01] [REQ-03] [REQ-04] [REQ-05] [REQ-07] [REQ-10] [REQ-11] [REQ-12] [REQ-13] [REQ-14] [REQ-16] [REQ-17] [REQ-18] [REQ-19] [REQ-20] [CTR-01] [CTR-02] [CTR-07] [CTR-10] [CTR-11] [CTR-12] [STATE-01] [STATE-03] [STATE-06] [STATE-07] [STATE-08] [STATE-10] [ERR-01] [ERR-04] [ERR-07] [ERR-08] [ERR-10]", () => {
	test("[C2-D6] [REQ-01] [REQ-03] [REQ-04] [REQ-10] [REQ-12] [REQ-13] [REQ-14] [REQ-17] [REQ-19] [STATE-01] [STATE-03] [STATE-06] [STATE-08] [ERR-01] [ERR-08] [ERR-10] All subsystem components (Health, Problems, Output, Objects, SymbolOutline, useSymbols, StatusBar) mount cleanly under Solid 2.0.3 dev runtime with zero dev warnings", async () => {
		const warnings: string[] = [];
		const origWarn = console.warn;
		const origErr = console.error;
		console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
		console.error = (...args: unknown[]) => warnings.push(args.map(String).join(" "));

		const root = join(REPO_ROOT, "ws-mount-all");
		const sslPath = join(root, "scripts", "EQ01.ssl");
		const mdPath = join(root, "docs", "Spec.md");
		const csvPath = join(root, "docs", "registries", "database.csv");
		const planPath = join(root, "docs", "plans", "flow.plan.json");

		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "LSP offline" };
				if (method === "docAudit") {
					return {
						unusedAttachments: [join(root, "docs", "attachments", "unused.png")],
						openTasks: [{ path: mdPath, name: "Spec.md", group: "specs", line: 3, offset: 14, text: "Check EQ-01" }],
						issues: [{ path: mdPath, line: 5, kind: "broken-anchor", level: "warn", message: "Missing #section" }],
						citationIssues: [],
						truncatedFolders: [{ folder: "docs/archive", limit: 250 }],
					};
				}
				return null;
			},
			async () => {
				const sslModel = createFakeModel(":PROCEDURE Bench;\n:ENDPROC;\n", "ssl", makeUri("file", sslPath));
				const mdModel = createFakeModel("---\ntitle: Spec\n---\n# Heading\n- [ ] Check EQ-01\n", "markdown", makeUri("file", mdPath));
				const csvModel = createFakeModel("ID,Status\nEQ-01,Done\n", "csv", makeUri("file", csvPath));
				const planModel = createFakeModel('{"nodes":[{"id":"1","kind":"start","label":"Start"}]}', "json", makeUri("file", planPath));
				documents.set(canonical(sslPath), { path: sslPath, model: sslModel as any, savedVersion: 1, savedText: sslModel.getValue(), mtime: 1 });
				documents.set(canonical(mdPath), { path: mdPath, model: mdModel as any, savedVersion: 1, savedText: mdModel.getValue(), mtime: 1 });
				documents.set(canonical(csvPath), { path: csvPath, model: csvModel as any, savedVersion: 1, savedText: csvModel.getValue(), mtime: 1 });
				documents.set(canonical(planPath), { path: planPath, model: planModel as any, savedVersion: 1, savedText: planModel.getValue(), mtime: 1 });

				setState((s) => {
					s.workspace = { root, name: "MountAll", folders: [{ path: root, name: "MountAll", primary: true }] };
					s.groups = [{ tabs: [sslPath, mdPath, csvPath, planPath], active: sslPath }];
					s.activeGroup = 0;
				});
				publishFindings(sslModel as any, "starlims-lsp", [
					{ line: 1, column: 1, endLine: 1, endColumn: 10, severity: 2, message: "Style note", code: "S01", source: "starlims-lsp" },
				]);
				log("Workspace ready", "studio", "info");
				selectOutputChannel("all");
				flush();

				let dispose!: () => void;
				try {
					expect(() => {
						createRoot((d) => {
							dispose = d;
							useDocAudit();
							useSymbols();
							StatusBar();
							Health();
							ProblemsHeaderActions();
							Problems();
							OutputHeaderActions();
							Output();
							Objects();
							SymbolOutline({ filter: "", compact: true });
						});
						flush();
					}).not.toThrow();

					// Exercise reactive transitions across file kinds, Problems Table view, and Output empty/all channels
					problemsPanelState.setViewMode("table");
					selectOutputChannel("git");
					setState((s) => {
						s.groups[0]!.active = mdPath;
					});
					flush();

					selectOutputChannel("all");
					setState((s) => {
						s.groups[0]!.active = csvPath;
					});
					flush();

					setState((s) => {
						s.groups[0]!.active = planPath;
					});
					flush();

					setState((s) => {
						s.groups[0]!.active = null;
					});
					flush();
				} finally {
					dispose?.();
					console.warn = origWarn;
					console.error = origErr;
				}
			},
		);

		expect(warnings.filter((w) => /STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|REACTIVE_WRITE_IN_OWNED_SCOPE/.test(w))).toEqual([]);
	});

	test("[REQ-16] [CTR-02] [CTR-07] [ERR-04] trackToml validates asynchronously via backend.tomlProblem, drops stale responses by seq, and clears on dispose", async () => {
		let calls = 0;
		let resolveFirst!: (v: any) => void;
		const firstReply = new Promise((r) => {
			resolveFirst = r;
		});

		await withMockBackend(
			(method, args) => {
				if (method === "tomlProblem") {
					calls++;
					if (calls === 1) return firstReply;
					const text = String(args[0] ?? "");
					return text.includes("= bad") ? { line: 1, column: 5, message: "Invalid TOML value" } : null;
				}
				return null;
			},
			async () => {
				const model = createFakeModel("name = bad\n", "toml", makeUri("file", "/ws/project.toml"));
				trackToml(model as any);
				// Immediately edit before first reply resolves -> triggers debounced second check
				await new Promise((r) => setTimeout(r, 20));
				model.setValue('name = "Bench Unit 01"\n');
				// Wait for 500ms debounce + RPC completion
				await new Promise((r) => setTimeout(r, 560));
				flush();
				expect(calls).toBeGreaterThanOrEqual(2);
				expect(diagnostics[model.uri.toString()] ?? []).toEqual([]);

				// Resolve stale first error AFTER newer clean edit -> MUST be dropped by seq guard!
				resolveFirst({ line: 1, column: 1, message: "STALE TOML ERROR" });
				await new Promise((r) => setTimeout(r, 40));
				flush();
				expect(diagnostics[model.uri.toString()] ?? []).toEqual([]);

				// Trigger genuine invalid TOML -> publishes under owner 'toml'
				model.setValue("x = bad\n");
				await new Promise((r) => setTimeout(r, 560));
				flush();
				const diags = diagnostics[model.uri.toString()] ?? [];
				expect(diags).toHaveLength(1);
				expect(diags[0]!.code).toBe("toml");
				expect(diags[0]!.message).toBe("Invalid TOML value");

				// Dispose clears 'toml' findings
				model.dispose();
				flush();
				expect(diagnostics[model.uri.toString()] ?? []).toEqual([]);
			},
		);
	});

	test("[REQ-17] [REQ-20] [CTR-01] [CTR-11] [CTR-12] [STATE-10] Narrow container-query CSS rules, 27-theme active bottom-bar token, Output focus-visible, and no local SSL validator hold", () => {
		const cssSrc = readSrc("src/view/style.css");
		const stateSrc = readSrc("src/view/state.ts");
		const objSrc = readSrc("src/view/panels/Objects.tsx");

		// CTR-01: state.ts never attaches a local SSL validator; Objects.tsx never calls scrollIntoView (highlight-only Follow Q6)
		expect(stateSrc).not.toMatch(/language === "ssl"[\s\S]{0,60}track/);
		expect(objSrc).not.toContain("scrollIntoView");

		// CTR-12 & STATE-10: Classic Light / 27-theme AA fix, Output focus ring, and narrow container queries
		expect(cssSrc).toContain(
			".bottom-bar .bottom-action.active, .bottom-bar .bottom-action.on, .bottom-bar .menu.bottom-action.on > button { color: var(--strong-fg); background: color-mix(in srgb, var(--accent) 16%, var(--panel-bg));",
		);
		expect(cssSrc).toContain(".output:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }");
		expect(cssSrc).toContain("@container bottom (max-width: 33.8em)");
		expect(cssSrc).toContain("@container problems (max-width: 36.9em)");
		expect(cssSrc).toContain(".pt-code, .pt-file-dir { display: none; }");
		expect(cssSrc).toContain("@container problems (max-width: 32.3em)");
		expect(cssSrc).toContain("@container problems (max-width: 20em)");
	});
});

// ============================================================================
// 5. CYCLE 2 BEHAVIORAL RATCHETS (D1, D3, D4, D5, D7, D8)
// ============================================================================

describe("Cycle 2 Behavioral Ratchets (D1, D3, D4, D5, D7, D8) [REQ-01] [REQ-05] [REQ-06] [REQ-07] [REQ-08] [REQ-11] [REQ-12] [REQ-14] [REQ-15] [REQ-17] [REQ-18] [REQ-20] [KNOB-01] [KNOB-02] [KNOB-03] [CTR-07] [CTR-09] [CTR-10] [CTR-12] [STATE-02] [STATE-03] [STATE-07] [STATE-09] [ERR-05] [ERR-06] [ERR-07]", () => {
	test("[C2-D5] [REQ-11] [REQ-14] [REQ-20] [CTR-12] focusRowsBelow resolves [data-row] inside .problems-wrap and [data-rows-scope], and Output wires tabindex=0 + FilterBox focus return", () => {
		const focused: string[] = [];
		const row1 = { tabIndex: -1, focus: () => focused.push("row-1") };
		const row2 = { tabIndex: 0, focus: () => focused.push("row-2") };
		const list = {
			querySelector: (sel: string) => (sel.includes('tabindex="0"') ? row2 : row1),
		};
		const problemsWrap = { querySelectorAll: (sel: string) => (sel === "[data-rows]" ? [list] : []) };
		const filterInput: any = {
			closest: (sel: string) => (sel === ".problems-wrap" ? problemsWrap : null),
			compareDocumentPosition: () => 4,
		};
		expect(focusRowsBelow(filterInput)).toBe(true);
		expect(focused).toEqual(["row-2"]);

		// Also resolves [data-rows-scope] fallback
		focused.length = 0;
		const scopedInput: any = {
			closest: (sel: string) => (sel === "[data-rows-scope]" ? problemsWrap : null),
			compareDocumentPosition: () => 4,
		};
		expect(focusRowsBelow(scopedInput)).toBe(true);
		expect(focused).toEqual(["row-2"]);

		// Output panel exposes keyboard-focusable log box + onDismiss / ArrowDown focus return
		const outSrc = readSrc("src/view/panels/Output.tsx");
		expect(outSrc).toContain("tabindex={0}");
		expect(outSrc).toContain("onDismiss={() => box?.focus()}");
		expect(outSrc).toContain('if (e.key === "ArrowDown" && box)');
	});

	test("[C2-D1] [REQ-01] [REQ-05] [KNOB-01] [KNOB-02] [KNOB-03] [STATE-02] createHealthScopeState resets filters, overrides, and pinned scope on same-Primary [A, B] -> [A, C] full reset", async () => {
		const rootA = join(REPO_ROOT, "ws-a-d1");
		const rootB = join(REPO_ROOT, "ws-b-d1");
		const rootC = join(REPO_ROOT, "ws-c-d1");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = wsAB;
					s.groups = [{ tabs: [join(rootA, "README.md")], active: join(rootA, "README.md") }];
					s.activeGroup = 0;
				});
				flush();

				const mounted = createRoot((dispose) => ({ ctrl: createHealthScopeState(), dispose }));
				try {
					mounted.ctrl.chooseScope("project");
					mounted.ctrl.setHealthMode("warnings");
					mounted.ctrl.filterBox.open();
					mounted.ctrl.setHealthQuery("drift");
					mounted.ctrl.filterBox.settle();
					mounted.ctrl.setSectionOverrides({ tasks: true });
					flush();

					await handleRemoteWorkspaceChange(wsAC, "reset");
					flush();

					expect(mounted.ctrl.healthMode()).toBe("all");
					expect(mounted.ctrl.healthQuery()).toBe("");
					expect(mounted.ctrl.filterBox.shown()).toBe(false);
					expect(mounted.ctrl.sectionOverrides()).toEqual({});
				} finally {
					mounted.dispose();
				}
			},
		);
	});

	test("[C2-D1] [REQ-06] [REQ-07] [CTR-09] [CTR-10] [ERR-05] [ERR-07] Health async mutators abort cleanly on same-Primary [A, B] -> [A, C] mid-await/mid-modal switch, re-check RO after confirmation, and block nested RO setup rows", async () => {
		const rootA = join(REPO_ROOT, "ws-a-mut");
		const rootB = join(REPO_ROOT, "ws-b-mut");
		const rootC = join(REPO_ROOT, "ws-c-mut");
		const nestedRoDir = join(rootA, ".ssl-studio");
		const nestedDocsRo = join(rootA, "docs", "locked");

		const wsAB = (readOnlyA = false): Workspace => ({
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: readOnlyA },
				{ path: rootB, name: "B" },
			],
		});
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		const wsNestedRo: Workspace = {
			root: rootA,
			name: "NestedRO",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: false },
				{ path: nestedRoDir, name: "StudioConfig", readOnly: true },
				{ path: nestedDocsRo, name: "LockedDocs", readOnly: true },
			],
		};

		// Nested RO inside writable Primary blocks project setup file & check fixes (D1 #5)
		setState((s) => {
			s.workspace = wsNestedRo;
		});
		flush();
		expect(isPrimaryReadOnly()).toBe(false);
		const missingProjToml: DocFile = {
			path: join(nestedRoDir, "project.toml"),
			name: "project.toml",
			group: "project",
			exists: false,
		};
		expect(isHealthPathReadOnly(missingProjToml.path)).toBe(true);
		expect(canActivateProjectFile(missingProjToml, isHealthPathReadOnly(missingProjToml.path))).toBe(false);
		expect(
			isCheckFixReadOnly(
				{
					level: "warn",
					text: "Broken link",
					path: join(nestedDocsRo, "Note.md"),
					fix: { kind: "links", mends: [{ line: 1, column: 1, href: "a.md", instead: "b.md" }] },
				},
				join(rootA, "docs"),
			),
		).toBe(true);

		const writes: string[] = [];
		const trashes: string[] = [];
		const keeps: string[] = [];
		let holdRead: (() => void) | null = null;
		const docTask = join(rootA, "docs", "Tasks.md");
		const docCite = join(rootA, "docs", "Cite.md");
		const targetSsl = join(rootA, "scripts", "EQ01.ssl");
		const docAdr = join(rootA, "docs", "adr", "0001-bench.md");
		const docWiki = join(rootA, "docs", "Wiki.md");
		const orphanImg = join(rootA, "docs", "attachments", "unused.png");

		const disk = new Map<string, string>([
			[canonical(docTask), "# Tasks\n- [ ] Verify Bench Unit 01\n"],
			[canonical(docCite), "# Cite\nSee [EQ01](../scripts/EQ01.ssl#L1-L2)\n```ssl\n:OLD;\n```\n"],
			[canonical(targetSsl), ":PROCEDURE Bench;\n:ENDPROC;\n"],
			[canonical(docAdr), "---\ntitle: Bench ADR\n---\n# Body\n"],
			[canonical(docWiki), "See [[OldNote]] and [[GuessNote]].\n"],
		]);

		const actions = createHealthActions({
			reanchorableCitations: () => [
				{
					docPath: docCite,
					docLine: 2,
					targetPath: targetSsl,
					citation: { href: "../scripts/EQ01.ssl#L1-L2", file: "../scripts/EQ01.ssl", from: 1, to: 2, line: 2 },
					kind: "shifted",
					level: "warn",
					text: "Moved citation",
					reanchor: { from: 3, to: 4 },
				},
			],
			filteredOrphans: () => [orphanImg],
			bulkMends: () =>
				movedLinkMends([
					{
						path: docWiki,
						fix: { kind: "mend-wikilinks", mends: [{ line: 1, column: 6, name: "OldNote", href: "[[OldNote]]", instead: "sub/OldNote" }] },
					},
					{
						path: docCite,
						fix: { kind: "links", mends: [{ line: 2, column: 11, href: "../scripts/EQ01.ssl#L1-L2", instead: "../scripts/EQ02.ssl#L1-L2" }] },
					},
				]),
			schemaDirPath: () => join(rootA, "schema"),
			registriesDirPath: () => join(rootA, "docs", "registries"),
		});

		await withMockBackend(
			async (method, args) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				if (method === "read") {
					const p = canonical(String(args[0]));
					if (holdRead) {
						await new Promise<void>((r) => {
							const done = r;
							const prev = holdRead;
							holdRead = () => {
								prev?.();
								done();
							};
						});
					}
					return { binary: false, text: disk.get(p) ?? "", mtime: 100 };
				}
				if (method === "historyKeep") {
					keeps.push(canonical(String(args[0])));
					return true;
				}
				if (method === "write") {
					writes.push(canonical(String(args[0])));
					return { mtime: 200 };
				}
				if (method === "trash") {
					trashes.push(canonical(String(args[0])));
					return true;
				}
				return null;
			},
			async () => {
				const resetToAB = () => {
					setState((s) => {
						s.workspace = wsAB(false);
					});
					flush();
				};

				// 1. Mid-readDocText same-Primary [A, B] -> [A, C] switch aborts tickOpenTask, reanchorIssue, fixReciprocalAdr, non-guessed mendWikiLinks
				for (const runOne of [
					() =>
						actions.tickOpenTask({
							path: docTask,
							name: "Tasks.md",
							group: "tickets",
							line: 2,
							offset: disk.get(canonical(docTask))!.indexOf("[ ]") + 1,
							text: "Verify Bench Unit 01",
						}),
					() =>
						actions.reanchorIssue({
							docPath: docCite,
							docLine: 2,
							targetPath: targetSsl,
							citation: { href: "../scripts/EQ01.ssl#L1-L2", file: "../scripts/EQ01.ssl", from: 1, to: 2, line: 2 },
							kind: "shifted",
							level: "warn",
							text: "Moved",
							reanchor: { from: 3, to: 4 },
						}),
					() => actions.fixReciprocalAdr({ path: docAdr, field: "supersedes", value: "0000" }),
					() =>
						actions.mendWikiLinks(docWiki, [
							{ line: 1, column: 6, name: "OldNote", href: "[[OldNote]]", instead: "sub/OldNote" },
						]),
				]) {
					resetToAB();
					holdRead = () => {};
					const p = runOne();
					await new Promise((r) => setTimeout(r, 25));
					await handleRemoteWorkspaceChange(wsAC, "reset");
					const release = holdRead;
					holdRead = null;
					release?.();
					await p;
				}
				expect(writes).toEqual([]);

				// 2. Mid-choose() same-Primary [A, B] -> [A, C] switch aborts refreshExcerptIssue, reanchorAll, trashOrphanAttachment, trashAllOrphans, guessed mendWikiLinks, mendAllBrokenLinks
				for (const runModal of [
					() =>
						actions.refreshExcerptIssue({
							docPath: docCite,
							docLine: 2,
							targetPath: targetSsl,
							citation: { href: "../scripts/EQ01.ssl#L1-L2", file: "../scripts/EQ01.ssl", from: 1, to: 2, line: 2 },
							kind: "drifted",
							level: "warn",
							text: "Drifted",
						}),
					() => actions.reanchorAll(),
					() => actions.trashOrphanAttachment(orphanImg),
					() => actions.trashAllOrphans(),
					() =>
						actions.mendWikiLinks(docWiki, [
							{ line: 1, column: 22, name: "GuessNote", href: "[[GuessNote]]", instead: "OtherNote" },
						]),
					() => actions.mendAllBrokenLinks(),
				]) {
					resetToAB();
					const p = runModal();
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					await handleRemoteWorkspaceChange(wsAC, "reset");
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: ov.buttons[0]!, value: "" });
					await p;
				}
				expect(writes).toEqual([]);
				expect(trashes).toEqual([]);

				// 3. Mid-choose() RO toggle blocks trashOrphanAttachment AND trashAllOrphans (D1 #4)
				for (const runTrash of [
					() => actions.trashOrphanAttachment(orphanImg),
					() => actions.trashAllOrphans(),
				]) {
					resetToAB();
					const p = runTrash();
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					// Toggle Primary folder Read-Only WHILE confirmation dialog is open!
					setState((s) => {
						s.workspace = wsAB(true);
					});
					flush();
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: ov.buttons[0]!, value: "" });
					await p;
				}
				expect(trashes).toEqual([]);

				// 4. Happy-path closed-file writeDocEdit records historyKeep BEFORE write and fires historyChanged
				resetToAB();
				const histEvents: string[] = [];
				const stopHist = historyChanged.listen((p) => histEvents.push(p));
				try {
					await actions.writeDocEdit(docTask, "# Tasks\n- [x] Verify Bench Unit 01\n");
					expect(keeps).toEqual([canonical(docTask)]);
					expect(writes).toEqual([canonical(docTask)]);
					expect(histEvents).toContain(canonical(docTask));
				} finally {
					stopHist();
				}
			},
		);
	});

	test("[C2-D3] [REQ-08] [REQ-15] [STATE-09] useDocAudit clears stale data, drops in-flight promises, never double-counts schemaDrift (B5), and re-logs on same-Primary [A, B] -> [A, C] full reset", async () => {
		const rootA = join(REPO_ROOT, "ws-a-d3");
		const rootB = join(REPO_ROOT, "ws-b-d3");
		const rootC = join(REPO_ROOT, "ws-c-d3");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		let auditCall = 0;
		let resolveStaleAudit!: (res: any) => void;
		const stalePromise = new Promise((r) => {
			resolveStaleAudit = r;
		});

		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				if (method === "docAudit") {
					auditCall++;
					if (auditCall === 1) {
						return {
							unusedAttachments: [join(rootA, "docs", "old.png")],
							openTasks: [],
							issues: [{ path: join(rootA, "docs", "Spec.md"), line: 1, kind: "schema-drift", level: "warn", message: "Drift 1" }],
							schemaDrift: [{ table: "EQ01", schemaPath: join(rootA, "schema", "EQ01.md"), sqlPath: join(rootA, "sql", "EQ01.sql"), added: ["COL1"], modified: [], dropped: [] }],
							citationIssues: [],
						};
					}
					if (auditCall === 2) return stalePromise;
					return {
						unusedAttachments: [],
						openTasks: [],
						issues: [{ path: join(rootA, "docs", "Fresh.md"), line: 2, kind: "broken-anchor", level: "warn", message: "Fresh warning" }],
						citationIssues: [],
					};
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = wsAB;
				});
				flush();
				let dispose: (() => void) | undefined;
				let resetDone: Promise<void> | undefined;
				try {
					createRoot((d) => {
						dispose = d;
						useDocAudit();
					});
					flush();
					await new Promise((r) => setTimeout(r, 80));
					flush();
					expect(docAuditData().unusedAttachments).toHaveLength(1);
					const firstDocsLogs = snapshot(state.outputEntries).filter((e) => e.channel === "docs");
					expect(firstDocsLogs).toHaveLength(1);
					// B5: schemaDrift is NOT double-counted into warnCount ("1 warning", never "2 warnings")
					expect(firstDocsLogs[0]!.text).toContain("1 warning,");

					// Kick off a slow audit in [A, B] (auditCall === 2)
					setState((s) => {
						s.treeVersion += 1;
					});
					flush();
					await new Promise((r) => setTimeout(r, 40));

					// Trigger same-Primary [A, B] -> [A, C] full reset BEFORE slow audit resolves
					resetDone = handleRemoteWorkspaceChange(wsAC, "reset");
					flush();
					// Immediately cleared to EMPTY synchronously on full reset
					expect(docAuditData().unusedAttachments).toEqual([]);
					expect(docAuditData().issues).toEqual([]);

					await resetDone;
					await new Promise((r) => setTimeout(r, 80));
					flush();

					// Now resolve the stale [A, B] promise -> MUST be dropped!
					resolveStaleAudit({
						unusedAttachments: [join(rootA, "docs", "STALE.png")],
						openTasks: [],
						issues: [{ path: join(rootA, "docs", "Stale.md"), line: 1, kind: "broken-anchor", level: "warn", message: "STALE" }],
						citationIssues: [],
					});
					await new Promise((r) => setTimeout(r, 40));
					flush();

					expect(docAuditData().unusedAttachments).toEqual([]);
					expect(docAuditData().issues.map((i) => i.message)).toEqual(["Fresh warning"]);
					// Even though warnCount (1) matched, a fresh Output summary line was logged for the new workspace!
					expect(snapshot(state.outputEntries).filter((e) => e.channel === "docs").length).toBeGreaterThanOrEqual(2);
				} finally {
					await resetDone?.catch(() => {});
					dispose?.();
				}
			},
		);
	});

	test("[C2-D4] [REQ-08] [REQ-12] [REQ-20] [CTR-07] [STATE-03] removing a folder in multi-root workspace (remote & local) disposes non-tabbed only-read JSON/SSL models, untracks LSP, purges diagnostics, and preserves dirty tabs & remaining roots", async () => {
		const rootA = join(REPO_ROOT, "ws-a-d4");
		const rootB = join(REPO_ROOT, "ws-b-d4");
		const fileA = join(rootA, "scripts", "EQ01.ssl");
		const fileBJson = join(rootB, "scripts", "EQ02.json");
		const fileBSsl = join(rootB, "scripts", "EQ03.ssl");
		const fileBDirty = join(rootB, "scripts", "EQ04.json");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsA: Workspace = {
			root: rootA,
			name: "A",
			folders: [{ path: rootA, name: "A", primary: true }],
		};

		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				if (method === "removeWorkspaceFolder") return wsA;
				return null;
			},
			async () => {
				const seedWorkspace = () => {
					setState((s) => {
						s.workspace = wsAB;
						s.groups = [{ tabs: [canonical(fileA), canonical(fileBDirty)], active: canonical(fileA) }];
						s.activeGroup = 0;
						s.dirty = { [canonical(fileBDirty)]: true };
					});
					const modelA = createFakeModel(":PROCEDURE A;\n:ENDPROC;\n", "ssl", makeUri("file", fileA));
					const modelBJson = createFakeModel("{bad", "json", makeUri("file", fileBJson));
					const modelBSsl = createFakeModel(":PROCEDURE B;\n:ENDPROC;\n", "ssl", makeUri("file", fileBSsl));
					const modelBDirty = createFakeModel("{dirty", "json", makeUri("file", fileBDirty));
					documents.set(canonical(fileA), { path: fileA, model: modelA as any, savedVersion: 1, savedText: modelA.getValue(), mtime: 1 });
					documents.set(canonical(fileBJson), { path: fileBJson, model: modelBJson as any, savedVersion: 1, savedText: "{bad", mtime: 1 });
					documents.set(canonical(fileBSsl), { path: fileBSsl, model: modelBSsl as any, savedVersion: 1, savedText: modelBSsl.getValue(), mtime: 1 });
					documents.set(canonical(fileBDirty), { path: fileBDirty, model: modelBDirty as any, savedVersion: 1, savedText: "{}", mtime: 1 });
					session.track(modelBSsl as any);
					publishFindings(modelA as any, "starlims-lsp", [
						{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 2, message: "Warn in A", code: "W1", source: "starlims-lsp" },
					]);
					publishFindings(modelBJson as any, "json", [
						{ line: 1, column: 2, endLine: 1, endColumn: 5, severity: 1, message: "Bad JSON in B", code: "json", source: "docs" },
					]);
					publishFindings(modelBSsl as any, "starlims-lsp", [
						{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 1, message: "Err in B SSL", code: "E2", source: "starlims-lsp" },
					]);
					publishFindings(modelBDirty as any, "json", [
						{ line: 1, column: 2, endLine: 1, endColumn: 5, severity: 1, message: "Dirty JSON in B", code: "json", source: "docs" },
					]);
					flush();
					return { modelA, modelBJson, modelBSsl, modelBDirty };
				};

				// 1. Remote live mutation removing folder B
				const r1 = seedWorkspace();
				expect(counts()).toEqual({ errors: 3, warnings: 1, other: 0 });
				await handleRemoteWorkspaceChange(wsA, "mutation");
				flush();

				expect(r1.modelBJson.isDisposed()).toBe(true);
				expect(r1.modelBSsl.isDisposed()).toBe(true);
				expect(documents.has(canonical(fileBJson))).toBe(false);
				expect(documents.has(canonical(fileBSsl))).toBe(false);
				expect(diagnostics[r1.modelBJson.uri.toString()]).toBeUndefined();
				expect(diagnostics[r1.modelBSsl.uri.toString()]).toBeUndefined();
				expect((session as any).tracked?.has(r1.modelBSsl.uri.toString())).toBe(false);
				// Dirty tab in B and open tab in A MUST survive!
				expect(r1.modelBDirty.isDisposed()).toBe(false);
				expect(r1.modelA.isDisposed()).toBe(false);
				expect(counts()).toEqual({ errors: 1, warnings: 1, other: 0 });

				// Clean up before testing local removeWorkspaceFolder path
				resetViewState();
				setState((s) => {
					s.workspace = wsAB;
					s.groups = [{ tabs: [canonical(fileA)], active: canonical(fileA) }];
					s.activeGroup = 0;
				});
				const mOnlyRead = createFakeModel("{bad", "json", makeUri("file", fileBJson));
				documents.set(canonical(fileBJson), { path: fileBJson, model: mOnlyRead as any, savedVersion: 1, savedText: "{bad", mtime: 1 });
				publishFindings(mOnlyRead as any, "json", [
					{ line: 1, column: 2, endLine: 1, endColumn: 5, severity: 1, message: "Local remove B", code: "json", source: "docs" },
				]);
				flush();
				expect(counts().errors).toBe(1);

				// 2. Local removeWorkspaceFolder removing folder B
				expect(await removeWorkspaceFolder(rootB)).toBe(true);
				flush();
				expect(mOnlyRead.isDisposed()).toBe(true);
				expect(documents.has(canonical(fileBJson))).toBe(false);
				expect(counts().errors).toBe(0);
			},
		);
	});

	test("[C2-D7] [REQ-06] [CTR-09] [ERR-07] projectDocs mendLinks calls backend.historyKeep BEFORE backend.write, fires historyChanged, and aborts if target becomes RO mid-historyKeep", async () => {
		const root = join(REPO_ROOT, "ws-d7");
		const docPath = join(root, "docs", "Spec.md");
		const origLine = "See [Moved](old.md) here.\n";
		const callOrder: string[] = [];
		const historyEvents: string[] = [];
		let lockDuringKeep = false;
		const stopHist = historyChanged.listen((p) => historyEvents.push(p));

		try {
			await withMockBackend(
				(method, args) => {
					if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
					if (method === "read") return { binary: false, text: origLine, mtime: 100 };
					if (method === "historyKeep") {
						callOrder.push(`historyKeep:${canonical(String(args[0]))}`);
						if (lockDuringKeep) {
							setState((s) => {
								s.workspace = { root, name: "D7", folders: [{ path: root, name: "D7", primary: true, readOnly: true }] };
							});
							flush();
						}
						return true;
					}
					if (method === "write") {
						callOrder.push(`write:${canonical(String(args[0]))}`);
						return { mtime: 200 };
					}
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = { root, name: "D7", folders: [{ path: root, name: "D7", primary: true }] };
					});
					flush();

					// 1. Happy path: historyKeep runs BEFORE write and broadcasts historyChanged
					await mendLinks(docPath, [{ line: 1, column: origLine.indexOf("old.md"), href: "old.md", instead: "moved/new.md" }]);
					expect(callOrder).toEqual([`historyKeep:${canonical(docPath)}`, `write:${canonical(docPath)}`]);
					expect(historyEvents).toContain(canonical(docPath));

					// 2. Folder toggled RO during historyKeep -> aborts BEFORE backend.write!
					callOrder.length = 0;
					lockDuringKeep = true;
					await mendLinks(docPath, [{ line: 1, column: origLine.indexOf("old.md"), href: "old.md", instead: "moved/new.md" }]);
					expect(callOrder).toEqual([`historyKeep:${canonical(docPath)}`]);
				},
			);
		} finally {
			stopHist();
		}
	});

	test("[C2-D8] [REQ-07] [REQ-17] [REQ-18] [STATE-07] [ERR-05] Objects filter clears on full workspace reset, useSymbols debounced timers ignore disposed models safely, and Health RO row tooltips omit mutating hints", async () => {
		const rootA = join(REPO_ROOT, "ws-a-d8");
		const rootB = join(REPO_ROOT, "ws-b-d8");
		const wsA: Workspace = { root: rootA, name: "A", folders: [{ path: rootA, name: "A", primary: true }] };
		const wsB: Workspace = { root: rootB, name: "B", folders: [{ path: rootB, name: "B", primary: true }] };

		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = wsA;
				});
				flush();

				// 1. Objects filter clears on full workspace reset and cleans up listener on dispose
				const objFilter = createRoot((dispose) => ({ ctrl: createObjectsFilterState(), dispose }));
				try {
					objFilter.ctrl.filterBox.open();
					objFilter.ctrl.setFilter("heading");
					objFilter.ctrl.filterBox.settle();
					flush();
					expect(objFilter.ctrl.filter()).toBe("heading");
					expect(objFilter.ctrl.filterBox.shown()).toBe(true);

					await handleRemoteWorkspaceChange(wsB, "reset");
					flush();
					expect(objFilter.ctrl.filter()).toBe("");
					expect(objFilter.ctrl.filterBox.shown()).toBe(false);
				} finally {
					objFilter.dispose();
				}

				// 2. useSymbols debounced readers (MD + SSL) exit cleanly if model is disposed before timer fires (C2P2-D3)
				const mdPath = join(rootB, "docs", "Outline.md");
				const mdModel = createFakeModel("# Section 1\nBody\n", "markdown", makeUri("file", mdPath));
				const sslPath = join(rootB, "scripts", "EQ01.ssl");
				const sslModel = createFakeModel(":PROCEDURE Bench;\n:ENDPROC;\n", "ssl", makeUri("file", sslPath));
				documents.set(canonical(mdPath), { path: mdPath, model: mdModel as any, savedVersion: 1, savedText: mdModel.getValue(), mtime: 1 });
				documents.set(canonical(sslPath), { path: sslPath, model: sslModel as any, savedVersion: 1, savedText: sslModel.getValue(), mtime: 1 });
				setState((s) => {
					s.groups = [{ tabs: [canonical(mdPath), canonical(sslPath)], active: canonical(mdPath) }];
					s.activeGroup = 0;
				});
				let stopSyms!: () => void;
				const origDocSymbols = session.documentSymbols.bind(session);
				let sslSymbolCalls = 0;
				(session as any).documentSymbols = async (m: any) => {
					sslSymbolCalls++;
					return origDocSymbols(m);
				};
				createRoot((d) => {
					stopSyms = d;
					useSymbols();
				});
				try {
					flush();
					// Trigger debounced readMd (250ms), then dispose the model immediately
					mdModel.setValue("# Section 1\n## Section 2\n");
					mdModel.dispose();
					await new Promise((r) => setTimeout(r, 310));

					// Switch to SSL, reset call counter after initial load, trigger 400ms debounced change, dispose immediately -> must NOT invoke documentSymbols!
					setState((s) => {
						s.groups[0]!.active = canonical(sslPath);
					});
					flush();
					sslSymbolCalls = 0;
					sslModel.setValue(":PROCEDURE Bench2;\n:ENDPROC;\n");
					sslModel.dispose();
					await new Promise((r) => setTimeout(r, 460));
					expect(sslSymbolCalls).toBe(0);
				} finally {
					(session as any).documentSymbols = origDocSymbols;
					stopSyms();
				}
			},
		);

		// 3. Nested RO schema/database inside writable schema/ blocks createSchemaForUndocRef (C2P2-D3)
		const rootNested = join(REPO_ROOT, "ws-nested-db");
		const schemaDir = join(rootNested, "schema");
		const dbDir = join(schemaDir, "database");
		setState((s) => {
			s.workspace = {
				root: rootNested,
				name: "NestedDb",
				folders: [
					{ path: rootNested, name: "NestedDb", primary: true, readOnly: false },
					{ path: dbDir, name: "DbLocked", readOnly: true },
				],
			};
		});
		flush();
		expect(isHealthPathReadOnly(schemaDir)).toBe(false);
		expect(isHealthPathReadOnly(dbDir)).toBe(true);
		const nestedActions = createHealthActions({
			reanchorableCitations: () => [],
			filteredOrphans: () => [],
			bulkMends: () => movedLinkMends([]),
			schemaDirPath: () => schemaDir,
			databaseSchemaDirPath: () => dbDir,
			registriesDirPath: () => join(rootNested, "docs", "registries"),
		});
		await nestedActions.createSchemaForUndocRef({ object: "EQ01_TABLE", kind: "table", path: join(rootNested, "src", "Q.sql"), line: 1 });
		expect(currentDialogOverlay()).toBeNull();

		// 4. Health row tooltips gate mutating hints on RO checks
		const healthSrc = readSrc("src/view/panels/Health.tsx");
		expect(healthSrc).toContain("check.fix && !checkFixReadOnly(check)");
		expect(healthSrc).toContain("issue.fix && !docIssueFixReadOnly(issue)");
		expect(healthSrc).toContain('isHealthPathReadOnly(task.path) ? " (read-only)." : "; Space ticks the box; menu key has both."');
		expect(healthSrc).toContain('!isHealthPathReadOnly(issue.docPath) && (issue.reanchor || issue.kind === "drifted")');
	});

	test("[C2P2-D1] [REQ-06] [REQ-07] [CTR-09] [CTR-10] [ERR-05] [ERR-07] Health-delegated projectDocs & setUpProject mutators abort cleanly on same-Primary [A, B] -> [A, C] full reset and mid-modal RO toggle", async () => {
		const rootA = join(REPO_ROOT, "ws-a-p2d1");
		const rootB = join(REPO_ROOT, "ws-b-p2d1");
		const rootC = join(REPO_ROOT, "ws-c-p2d1");
		const docSpec = join(rootA, "docs", "specs", "EQ01.md");
		const sqlFile = join(rootA, "schema", "EQ01.sql");
		const schemaMd = join(rootA, "schema", "database", "EQ01.md");
		const dbCsv = join(rootA, "docs", "registries", "database.csv");

		const wsAB = (readOnlyA = false): Workspace => ({
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true, readOnly: readOnlyA },
				{ path: rootB, name: "B" },
			],
		});
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		const projMeta = { path: join(rootA, ".ssl-studio", "project.toml"), name: "Bench", docs: "docs", schema: "schema", tests: "tests", code: "src" } as any;

		const mutations: string[] = [];
		let holdMethod: string | null = null;
		let releaseHold: (() => void) | null = null;
		const releaseHeldRpc = () => {
			const fn = releaseHold;
			releaseHold = null;
			fn?.();
		};
		const waitIfHeld = async (method: string) => {
			if (holdMethod === method) {
				await new Promise<void>((r) => {
					const prev = releaseHold;
					releaseHold = () => {
						prev?.();
						r();
					};
				});
			}
		};

		const origLinkLine = "See [Moved](old.md) here.\n";
		const disk = new Map<string, string>([
			[canonical(docSpec), `---\ntitle: EQ01\n---\n${origLinkLine}`],
			[canonical(sqlFile), "CREATE TABLE EQ01 (ID INT);\n"],
			[canonical(schemaMd), "---\ntitle: EQ01\n---\n| Column | Type | Key | Notes |\n| --- | --- | --- | --- |\n| ID | INT | | |\n| OLD_COL | TEXT | | |\n"],
			[canonical(dbCsv), "Object,Kind,Used by,Ticket,Status,Notes\n"],
		]);

		await withMockBackend(
			async (method, args) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				if (method === "project") return projMeta;
				if (method === "gitLog") return [];
				if (method === "list") return [{ name: "database", kind: "dir" }];
				if (method === "setupPreview") return ["README.md", "AGENTS.md"];
				if (method === "docs") {
					await waitIfHeld("docs");
					return [
						{ path: docSpec, name: "specs/EQ01.md", group: "specs", exists: true },
						{ path: dbCsv, name: "registries/database.csv", group: "registries", exists: true },
					];
				}
				if (method === "read") {
					await waitIfHeld("read");
					const p = canonical(String(args[0]));
					if (!disk.has(p)) throw new Error("ENOENT");
					return { binary: false, text: disk.get(p)!, mtime: 100 };
				}
				if (method === "historyKeep") {
					await waitIfHeld("historyKeep");
					return true;
				}
				if (method === "write" || method === "create" || method === "setupProject") {
					mutations.push(`${method}:${String(args[0] ?? "")}`);
					return method === "setupProject" ? ["README.md"] : { mtime: 200 };
				}
				return null;
			},
			async () => {
				const resetToAB = () => {
					setState((s) => {
						s.workspace = wsAB(false);
						s.project = projMeta;
					});
					flush();
				};

				// 1. mendLinks mid-read AND mid-historyKeep same-Primary [A, B] -> [A, C] reset -> zero writes!
				for (const holdOn of ["read", "historyKeep"] as const) {
					resetToAB();
					holdMethod = holdOn;
					releaseHold = null;
					const p = mendLinks(docSpec, [{ line: 4, column: origLinkLine.indexOf("old.md"), href: "old.md", instead: "new.md" }]);
					for (let i = 0; i < 500 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 10));
					await handleRemoteWorkspaceChange(wsAC, "reset");
					holdMethod = null;
					releaseHeldRpc();
					await p;
				}

				// 2. updateCatalogs mid-docs same-Primary [A, B] -> [A, C] reset -> zero writes/creates!
				resetToAB();
				holdMethod = "docs";
				releaseHold = null;
				{
					const p = updateCatalogs();
					for (let i = 0; i < 500 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 10));
					await handleRemoteWorkspaceChange(wsAC, "reset");
					holdMethod = null;
					releaseHeldRpc();
					await p;
				}

				// 3. addDatabaseRegistryRow mid-read same-Primary [A, B] -> [A, C] reset -> zero writes!
				resetToAB();
				holdMethod = "read";
				releaseHold = null;
				{
					const p = addDatabaseRegistryRow("EQ01_ITEMS", sqlFile, 1);
					for (let i = 0; i < 500 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 10));
					await handleRemoteWorkspaceChange(wsAC, "reset");
					holdMethod = null;
					releaseHeldRpc();
					await p;
				}

				// 4. recordDocApproval mid-ask same-Primary [A, B] -> [A, C] reset -> zero writes!
				resetToAB();
				{
					const p = recordDocApproval(docSpec);
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					await handleRemoteWorkspaceChange(wsAC, "reset");
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: "OK", value: "QA Reviewer" });
					await p;
				}

				// 5. generateSchemaDocFromSql mid-dropped-column-choose same-Primary [A, B] -> [A, C] reset -> zero writes!
				resetToAB();
				{
					const p = generateSchemaDocFromSql(sqlFile, schemaMd);
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					await handleRemoteWorkspaceChange(wsAC, "reset");
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: ov.buttons[0]!, value: "" });
					await p;
				}

				// 6. newSchema & newTicket mid-ask same-Primary [A, B] -> [A, C] reset -> zero creates/writes!
				for (const runPrompt of [
					() => newSchema("database", undefined, "EQ01_NEW"),
					() => newTicket("LIMS-77"),
				]) {
					resetToAB();
					const p = runPrompt();
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					await handleRemoteWorkspaceChange(wsAC, "reset");
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: "OK", value: "Bench Title" });
					await p;
				}

				// 7. setUpProject mid-choose same-Primary [A, B] -> [A, C] reset AND mid-choose Primary RO toggle -> zero setupProject calls!
				for (const mode of ["reset", "ro"] as const) {
					resetToAB();
					const p = setUpProject();
					for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
					const ov = currentDialogOverlay();
					expect(ov?.kind).toBe("dialog");
					if (mode === "reset") {
						await handleRemoteWorkspaceChange(wsAC, "reset");
					} else {
						setState((s) => {
							s.workspace = wsAB(true);
						});
						flush();
					}
					if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: ov.buttons[0]!, value: "" });
					await p;
				}

				expect(mutations).toEqual([]);
			},
		);
	});

	test("[C2P3-D1] [C2P3-D2] [C2P3-D3] [REQ-06] [CTR-09] [ERR-05] Inner helpers writeCatalog, writeDocEdit, and start abort cleanly on same-Primary/A->A full resets mid-catalogFiles/read/historyKeep/create", async () => {
		const rootA = join(REPO_ROOT, "ws-a-p3");
		const rootB = join(REPO_ROOT, "ws-b-p3");
		const rootC = join(REPO_ROOT, "ws-c-p3");
		const docSpec = join(rootA, "docs", "specs", "EQ01.md");
		const docTask = join(rootA, "docs", "tickets", "LIMS-1.md");
		const specsIndex = join(rootA, "docs", "specs", "INDEX.md");
		const srcIndex = join(rootA, "src", "INDEX.md");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		const projMeta = { path: join(rootA, ".ssl-studio", "project.toml"), name: "Bench", docs: "docs", schema: "schema", tests: "tests", code: "src" } as any;

		const writes: string[] = [];
		const creates: string[] = [];
		const histEvents: string[] = [];
		const stopHist = historyChanged.listen((p) => histEvents.push(p));

		let holdMethod: string | null = null;
		let holdPredicate: ((args: unknown[]) => boolean) | null = null;
		let releaseHold: (() => void) | null = null;
		const releaseHeldRpc = () => {
			const fn = releaseHold;
			releaseHold = null;
			fn?.();
		};
		const maybeHold = async (method: string, args: unknown[]) => {
			if (holdMethod === method && (!holdPredicate || holdPredicate(args))) {
				await new Promise<void>((r) => {
					const prev = releaseHold;
					releaseHold = () => {
						prev?.();
						r();
					};
				});
			}
		};

		const taskText = "# LIMS-1\n- [ ] Verify Bench Unit 01\n";
		const disk = new Map<string, string>([
			[canonical(docSpec), "---\ntitle: EQ01\n---\n# EQ01\n"],
			[canonical(docTask), taskText],
			[canonical(specsIndex), "# Specs\n<!-- catalog -->\n- stale\n<!-- /catalog -->\n"],
			[canonical(srcIndex), "# Code\n<!-- catalog -->\n- stale\n<!-- /catalog -->\n"],
		]);

		try {
			await withMockBackend(
				async (method, args) => {
					if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
					if (method === "lspState") return { state: "stopped", detail: "" };
					if (method === "project") return projMeta;
					if (method === "docs") {
						return [
							{ path: docSpec, name: "specs/EQ01.md", group: "specs", exists: true, title: "EQ01" },
							{ path: specsIndex, name: "specs/INDEX.md", group: "specs", exists: true, catalog: { area: "specs" } },
							{ path: srcIndex, name: "src/INDEX.md", group: "code", exists: true, catalog: { area: "code" } },
						];
					}
					if (method === "catalogFiles") {
						await maybeHold("catalogFiles", args);
						return ["EQ01.ssl"];
					}
					if (method === "read") {
						await maybeHold("read", args);
						const p = canonical(String(args[0]));
						if (!disk.has(p)) throw new Error("ENOENT");
						return { binary: false, text: disk.get(p)!, mtime: 100 };
					}
					if (method === "historyKeep") {
						await maybeHold("historyKeep", args);
						return true;
					}
					if (method === "create") {
						await maybeHold("create", args);
						creates.push(canonical(String(args[0])));
						return true;
					}
					if (method === "write") {
						writes.push(canonical(String(args[0])));
						return { mtime: 200 };
					}
					return null;
				},
				async () => {
					const resetToAB = () => {
						setState((s) => {
							s.workspace = wsAB;
							s.project = projMeta;
						});
						flush();
					};

					// 1. C2P3-D1: updateCatalogs -> writeCatalog mid-current(INDEX.md) AND mid-catalogFiles same-Primary [A, B] -> [A, C] reset -> zero post-reset writes/creates!
					for (const mode of ["read", "catalogFiles"] as const) {
						resetToAB();
						holdMethod = mode;
						holdPredicate = mode === "read" ? (a) => String(a[0]).toLowerCase().endsWith("index.md") : null;
						releaseHold = null;
						const p = updateCatalogs();
						for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
						expect(releaseHold).not.toBeNull();
						// Clear any earlier catalog area writes completed before the held RPC paused
						writes.length = 0;
						creates.length = 0;
						histEvents.length = 0;
						await handleRemoteWorkspaceChange(wsAC, "reset");
						holdMethod = null;
						holdPredicate = null;
						releaseHeldRpc();
						await p;
						expect(writes).toEqual([]);
						expect(creates).toEqual([]);
						expect(histEvents).toEqual([]);
					}

					// 2. C2P3-D2: Health actions.tickOpenTask & reanchorAll -> writeDocEdit mid-historyKeep same-Primary [A, B] -> [A, C] reset -> zero writes & zero historyChanged!
					resetToAB();
					const docCiteA = join(rootA, "docs", "specs", "CITE-A.md");
					const docCiteB = join(rootA, "docs", "specs", "CITE-B.md");
					disk.set(canonical(docCiteA), "# Cite A\nSee [EQ01](src/EQ01.ssl#L1-L2).\n");
					disk.set(canonical(docCiteB), "# Cite B\nSee [EQ01](src/EQ01.ssl#L1-L2).\n");
					const actions = createHealthActions({
						reanchorableCitations: () => [
							{
								kind: "shifted",
								level: "warn",
								text: "Code shifted",
								docPath: docCiteA,
								docLine: 2,
								targetPath: join(rootA, "src", "EQ01.ssl"),
								citation: { line: 2, href: "src/EQ01.ssl#L1-L2", file: "src/EQ01.ssl", from: 1, to: 2 },
								reanchor: { from: 4, to: 5 },
							},
							{
								kind: "shifted",
								level: "warn",
								text: "Code shifted",
								docPath: docCiteB,
								docLine: 2,
								targetPath: join(rootA, "src", "EQ01.ssl"),
								citation: { line: 2, href: "src/EQ01.ssl#L1-L2", file: "src/EQ01.ssl", from: 1, to: 2 },
								reanchor: { from: 4, to: 5 },
							},
						],
						filteredOrphans: () => [],
						bulkMends: () => movedLinkMends([]),
						schemaDirPath: () => join(rootA, "schema"),
						registriesDirPath: () => join(rootA, "docs", "registries"),
					});
					holdMethod = "historyKeep";
					holdPredicate = null;
					releaseHold = null;
					{
						const p = actions.tickOpenTask({
							path: docTask,
							name: "LIMS-1.md",
							group: "tickets",
							line: 2,
							offset: taskText.indexOf("[ ]") + 1,
							text: "Verify Bench Unit 01",
						});
						for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
						expect(releaseHold).not.toBeNull();
						await handleRemoteWorkspaceChange(wsAC, "reset");
						holdMethod = null;
						releaseHeldRpc();
						await p;
					}
					expect(writes).toEqual([]);
					expect(histEvents).toEqual([]);

					// 2b. C2P3-D2 batch loop break: reanchorAll aborts cleanly on doc 1 mid-historyKeep without touching doc 2!
					resetToAB();
					holdMethod = "historyKeep";
					holdPredicate = null;
					releaseHold = null;
					{
						const p = actions.reanchorAll();
						for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
						const ov = currentDialogOverlay();
						expect(ov?.kind).toBe("dialog");
						if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: "Re-anchor all", value: "" });
						for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
						expect(releaseHold).not.toBeNull();
						await handleRemoteWorkspaceChange(wsAC, "reset");
						holdMethod = null;
						releaseHeldRpc();
						await p;
					}
					expect(writes).toEqual([]);
					expect(histEvents).toEqual([]);

					// 3a. C2P3-D3: newSchema -> start() mid-current(path) A -> A full reset -> zero creates/writes!
					resetToAB();
					let readSeenForTarget = 0;
					holdMethod = "read";
					holdPredicate = (a) => {
						if (!String(a[0]).toLowerCase().endsWith("eq01_start.md")) return false;
						readSeenForTarget++;
						// Hold on the 2nd read (inside start(), after newSchema's own existing check)
						return readSeenForTarget === 2;
					};
					releaseHold = null;
					{
						const p = newSchema("database", undefined, "EQ01_START");
						for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
						const ov = currentDialogOverlay();
						expect(ov?.kind).toBe("dialog");
						if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: "OK", value: "EQ01_START" });
						for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
						expect(releaseHold).not.toBeNull();
						// Identical A -> A full reset (same root + same workspaceKey, bumped workspaceResetEpoch)
						await handleRemoteWorkspaceChange(wsAB, "reset");
						holdMethod = null;
						holdPredicate = null;
						releaseHeldRpc();
						expect(await p).toBe(false);
					}
					expect(creates).toEqual([]);
					expect(writes).toEqual([]);
					expect(histEvents).toEqual([]);

					// 3b. C2P3-D3: newSchema -> start() -> createFileWithText mid-backend.create A -> A full reset -> aborts before backend.write, no openFile/treeVersion bump!
					resetToAB();
					holdMethod = "create";
					holdPredicate = null;
					releaseHold = null;
					{
						const p = newSchema("database", undefined, "EQ01_CREATE");
						for (let i = 0; i < 333 && !currentDialogOverlay(); i++) await new Promise((r) => setTimeout(r, 15));
						const ov = currentDialogOverlay();
						expect(ov?.kind).toBe("dialog");
						if (ov?.kind === "dialog") finishDialogOverlay(ov, { button: "OK", value: "EQ01_CREATE" });
						for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
						expect(releaseHold).not.toBeNull();
						await handleRemoteWorkspaceChange(wsAB, "reset");
						const treeAfterReset = snapshot(state).treeVersion;
						holdMethod = null;
						releaseHeldRpc();
						expect(await p).toBe(false);
						expect(snapshot(state).treeVersion).toBe(treeAfterReset);
						expect(snapshot(state).groups[0]!.tabs).toEqual([]);
					}
					expect(writes).toEqual([]);
					expect(histEvents).toEqual([]);
				},
			);
		} finally {
			stopHist();
		}
	});

	test("[C2P4-D1] [C2P4-D2] [C2P4-N1] [REQ-07] [CTR-09] [CTR-10] [ERR-05] [ERR-07] exportRtm, saveExportFile, saveDocxExport, undoSetUp, and 0-byte cleanup abort cleanly across resets and RO toggles", async () => {
		resetViewState();
		const rootA = join(REPO_ROOT, "ws-a-p4");
		const rootB = join(REPO_ROOT, "ws-b-p4");
		const rootC = join(REPO_ROOT, "ws-c-p4");
		const mkWs = (second: string, primaryRo = false): Workspace => ({
			root: rootA,
			name: "ws-a-p4",
			folders: [
				{ name: "ws-a-p4", path: rootA, primary: true, readOnly: primaryRo },
				{ name: "ws-2", path: second, primary: false, readOnly: false },
			],
		});
		const wsAB = mkWs(rootB, false);
		const wsAC = mkWs(rootC, false);
		const wsABRo = mkWs(rootB, true);
		const projMeta = {
			configured: true,
			path: join(rootA, ".ssl-studio", "project.toml"),
			name: "ws-a-p4",
			description: "Bench Unit 01",
			docs: "docs",
			tickets: "docs/tickets",
			specs: "docs/specs",
			decisions: "docs/decisions",
			knowledge: "docs/knowledge",
			registries: "docs/registries",
			schema: "schema",
			plans: "plans",
			code: "src",
			tests: "tests",
			archive: "docs/archive",
			exists: true,
		};

		const ticketPath = join(rootA, "docs", "tickets", "LIMS-401.md");
		const existingExportPath = join(rootA, "docs", "exports", "rtm.csv");
		const readmePath = join(rootA, "README.md");

		const writes: string[] = [];
		const creates: string[] = [];
		const exportDocxCalls: string[] = [];
		const sizesCalls: string[] = [];
		const trashCalls: string[] = [];
		let setupUndoCalls = 0;
		const histEvents: string[] = [];
		const stopHist = historyChanged.listen((k) => histEvents.push(k));

		let holdMethod: string | null = null;
		let rejectWrite = false;
		const existingFiles = new Set<string>([canonical(existingExportPath)]);
		const zeroByteFiles = new Set<string>();
		let releaseHold: (() => void) | null = null;
		const releaseHeldRpc = () => {
			const fn = releaseHold;
			releaseHold = null;
			fn?.();
		};
		const maybeHold = async (method: string) => {
			if (holdMethod === method) {
				await new Promise<void>((r) => {
					const prev = releaseHold;
					releaseHold = () => {
						prev?.();
						r();
					};
				});
			}
		};

		try {
			await withMockBackend(
				async (method, args) => {
					if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
					if (method === "lspState") return { state: "stopped", detail: "" };
					if (method === "project") {
						await maybeHold("project");
						return projMeta;
					}
					if (method === "docs") {
						return [
							{ path: ticketPath, name: "LIMS-401.md", group: "tickets", exists: true, ticket: "LIMS-401", title: "Bench Unit 01 check", status: "in progress" },
							{ path: readmePath, name: "README.md", group: "project", exists: true, title: "README" },
						];
					}
					if (method === "gitHeadSha") {
						await maybeHold("gitHeadSha");
						return "deadbeef";
					}
					if (method === "stat") {
						await maybeHold("stat");
						return existingFiles.has(canonical(String(args[0]))) ? { isDir: false, size: 12, mtime: 100 } : null;
					}
					if (method === "read") {
						await maybeHold("read");
						const p = canonical(String(args[0]));
						if (p === canonical(ticketPath)) return { binary: false, text: "---\nticket: LIMS-401\nstatus: in progress\n---\n# LIMS-401\n", mtime: 100 };
						if (existingFiles.has(p)) return { binary: false, text: "col\nval\n", mtime: 100 };
						throw new Error("ENOENT");
					}
					if (method === "create") {
						await maybeHold("create");
						const c = canonical(String(args[0]));
						creates.push(c);
						zeroByteFiles.add(c);
						return true;
					}
					if (method === "historyKeep") {
						await maybeHold("historyKeep");
						return true;
					}
					if (method === "write") {
						await maybeHold("write");
						if (rejectWrite) throw new Error("EIO disk full");
						writes.push(canonical(String(args[0])));
						return { mtime: 200 };
					}
					if (method === "sizes") {
						const paths = (args[0] as string[]) ?? [];
						sizesCalls.push(...paths.map((p) => canonical(p)));
						const out: Record<string, number> = {};
						for (const p of paths) {
							const c = canonical(p);
							if (existingFiles.has(c)) out[p] = 12;
							else if (zeroByteFiles.has(c)) out[p] = 0;
						}
						return out;
					}
					if (method === "trash") {
						trashCalls.push(canonical(String(args[0])));
						return true;
					}
					if (method === "exportDocx") {
						await maybeHold("exportDocx");
						exportDocxCalls.push(canonical(String((args[0] as any)?.path ?? "")));
						return { path: String((args[0] as any)?.path ?? "") };
					}
					if (method === "setupPreview") return ["README.md"];
					if (method === "setupProject") return ["README.md"];
					if (method === "setupUndo") {
						setupUndoCalls++;
						await maybeHold("setupUndo");
						return { removed: ["README.md"], kept: [] };
					}
					return null;
				},
				async () => {
					let stopProject: (() => void) | undefined;
					createRoot((dispose) => {
						stopProject = dispose;
						useProject();
					});
					const resetToAB = () => {
						setState((s) => {
							s.workspace = wsAB;
							s.project = projMeta;
							s.messages = [];
							s.groups = [{ tabs: [], active: null }];
							s.activeGroup = 0;
						});
						flush();
					};
					const waitDialog = async (prev?: unknown) => {
						for (let i = 0; i < 30; i++) {
							flush();
							const cur = currentDialogOverlay();
							if (cur && cur !== prev) return cur;
							await new Promise((r) => setTimeout(r, 15));
						}
						flush();
						return currentDialogOverlay();
					};
					try {
						resetToAB();
						for (let i = 0; i < 333 && docs().length === 0; i++) await new Promise((r) => setTimeout(r, 15));
						expect(docs().length).toBeGreaterThan(0);

						// 1a. C2P4-D1: exportRtm("docx") mid-gitHeadSha under both [A, B] -> [A, C] and identical A -> A full resets -> zero dialogs, zero exportDocx!
						for (const nextWs of [wsAC, wsAB] as const) {
							resetToAB();
							for (let i = 0; i < 333 && docs().length === 0; i++) await new Promise((r) => setTimeout(r, 15));
							expect(docs().length).toBeGreaterThan(0);
							holdMethod = "gitHeadSha";
							releaseHold = null;
							const p = exportRtm("docx");
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							await handleRemoteWorkspaceChange(nextWs, "reset");
							holdMethod = null;
							releaseHeldRpc();
							await p;
							flush();
							expect(currentDialogOverlay()).toBeNull();
						}
						expect(exportDocxCalls).toEqual([]);
						expect(writes).toEqual([]);

						// 1b. C2P4-D1: saveExportFile(desktop:true) new file mid-backend.create under identical A -> A reset -> zero write/historyChanged/treeVersion bump!
						resetToAB();
						holdMethod = "create";
						releaseHold = null;
						{
							const p = saveExportFile("docs/exports/new-rtm.csv", "new-rtm.csv", "id,title\nLIMS-401,EQ01\n", "text/csv", { desktop: true });
							const ov = await waitDialog();
							expect(ov?.kind).toBe("dialog");
							if (ov?.kind === "dialog") {
								finishDialogOverlay(ov, { button: "OK", value: "docs/exports/new-rtm.csv" });
								flush();
							}
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							await handleRemoteWorkspaceChange(wsAB, "reset");
							const treeAfterReset = snapshot(state).treeVersion;
							holdMethod = null;
							releaseHeldRpc();
							expect(await p).toBe(false);
							expect(snapshot(state).treeVersion).toBe(treeAfterReset);
						}
						expect(writes).toEqual([]);
						expect(histEvents).toEqual([]);

						// 1c. C2P4-D1: saveExportFile(desktop:true) existing file mid-historyKeep under A -> A reset AND mid-historyKeep RO toggle -> zero write/historyChanged!
						for (const trigger of ["reset", "ro"] as const) {
							resetToAB();
							holdMethod = "historyKeep";
							releaseHold = null;
							const p = saveExportFile("docs/exports/rtm.csv", "rtm.csv", "id,title\nLIMS-401,EQ01\n", "text/csv", { desktop: true });
							const ov1 = await waitDialog();
							expect(ov1?.kind).toBe("dialog");
							if (ov1?.kind === "dialog") {
								finishDialogOverlay(ov1, { button: "OK", value: "docs/exports/rtm.csv" });
								flush();
							}
							const ov2 = await waitDialog(ov1);
							expect(ov2?.kind).toBe("dialog");
							if (ov2?.kind === "dialog") {
								finishDialogOverlay(ov2, { button: "Overwrite file", value: "" });
								flush();
							}
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							if (trigger === "reset") await handleRemoteWorkspaceChange(wsAB, "reset");
							else setState((s) => { s.workspace = wsABRo; });
							const treeBeforeRelease = snapshot(state).treeVersion;
							holdMethod = null;
							releaseHeldRpc();
							expect(await p).toBe(false);
							expect(snapshot(state).treeVersion).toBe(treeBeforeRelease);
						}
						expect(writes).toEqual([]);
						expect(histEvents).toEqual([]);

						// 1d. C2P4-D1: saveDocxExport mid-exportDocx under identical A -> A full reset -> returns false, zero treeVersion bump!
						resetToAB();
						holdMethod = "exportDocx";
						releaseHold = null;
						{
							const p = saveDocxExport("docs/exports/rtm-doc.docx", "RTM", undefined, "# RTM\n");
							const ov = await waitDialog();
							expect(ov?.kind).toBe("dialog");
							if (ov?.kind === "dialog") {
								finishDialogOverlay(ov, { button: "OK", value: "docs/exports/rtm-doc.docx" });
								flush();
							}
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							await handleRemoteWorkspaceChange(wsAB, "reset");
							const treeAfterReset = snapshot(state).treeVersion;
							holdMethod = null;
							releaseHeldRpc();
							expect(await p).toBe(false);
							expect(snapshot(state).treeVersion).toBe(treeAfterReset);
						}

						// 2a. C2P4-D2: undoSetUp mid-setupUndo under [A, B] -> [A, C] and A -> A resets -> does NOT close new session's README tab or bump treeVersion!
						for (const nextWs of [wsAC, wsAB] as const) {
							resetToAB();
							holdMethod = "setupUndo";
							releaseHold = null;
							const p = undoSetUp();
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							await handleRemoteWorkspaceChange(nextWs, "reset");
							// Simulate user opening README.md in the newly reset session before stale undoSetUp settles
							setState((s) => {
								s.groups = [{ tabs: [canonical(readmePath)], active: canonical(readmePath) }];
							});
							const treeBeforeRelease = snapshot(state).treeVersion;
							holdMethod = null;
							releaseHeldRpc();
							await p;
							expect(snapshot(state).groups[0]!.tabs).toEqual([canonical(readmePath)]);
							expect(snapshot(state).treeVersion).toBe(treeBeforeRelease);
						}

						// 2b. C2P4-D2: setUpProject toast Undo callback no-ops after an identical A -> A reset!
						resetToAB();
						const undoCountBeforeToast = setupUndoCalls;
						{
							const p = setUpProject();
							const ov = await waitDialog();
							expect(ov?.kind).toBe("dialog");
							if (ov?.kind === "dialog") {
								finishDialogOverlay(ov, { button: "Create the file", value: "" });
								flush();
							}
							await p;
							const undoToast = snapshot(state).messages.find((m) => m.action?.label === "Undo");
							expect(undoToast?.action).toBeDefined();
							await handleRemoteWorkspaceChange(wsAB, "reset");
							undoToast!.action!.run();
							await new Promise((r) => setTimeout(r, 30));
							expect(setupUndoCalls).toBe(undoCountBeforeToast);
						}

						// 3. C2P4-N1: createFileWithText & saveExportFile 0-byte cleanup skips backend.sizes/backend.trash when write fails concurrently with reset or RO toggle!
						for (const trigger of ["reset", "ro"] as const) {
							resetToAB();
							sizesCalls.length = 0;
							trashCalls.length = 0;
							holdMethod = "write";
							rejectWrite = true;
							releaseHold = null;
							const dest = join(rootA, "docs", `orphan-${trigger}.md`);
							const p = createFileWithText(dest, "# test\n").catch(() => "threw");
							for (let i = 0; i < 333 && !releaseHold; i++) await new Promise((r) => setTimeout(r, 15));
							expect(releaseHold).not.toBeNull();
							if (trigger === "reset") await handleRemoteWorkspaceChange(wsAB, "reset");
							else setState((s) => { s.workspace = wsABRo; });
							holdMethod = null;
							releaseHeldRpc();
							const res = await p;
							expect(trigger === "reset" ? res === false : res === "threw").toBe(true);
							expect(sizesCalls).toEqual([]);
							expect(trashCalls).toEqual([]);
							rejectWrite = false;
						}
					} finally {
						stopProject?.();
					}
				},
			);
		} finally {
			stopHist();
		}
	});
});

// ============================================================================
// 6. CYCLE 3 ADVERSARIAL HARDENING RATCHETS (C3-D1..C3-D14, C3-W1..C3-W6)
// ============================================================================

describe("Cycle 3 Adversarial Hardening — Redaction, Confinement, Bounds, Severity, Multi-Root, Lifecycle, Cross-OS & A11y [REQ-01] [REQ-03] [REQ-05] [REQ-06] [REQ-07] [REQ-08] [REQ-11] [REQ-12] [REQ-13] [REQ-14] [REQ-15] [REQ-16] [REQ-17] [REQ-18] [REQ-19] [REQ-20] [KNOB-01] [KNOB-12] [CTR-02] [CTR-04] [CTR-06] [CTR-07] [CTR-08] [CTR-09] [CTR-12] [CTR-13] [STATE-01] [STATE-02] [STATE-05] [STATE-07] [ERR-01] [ERR-03] [ERR-04] [ERR-05] [ERR-07] [ERR-09]", () => {
	test("[C3-D1] [C3-D3] [C3-W1] [C3-W2] notify('error') redacts both toast & Output, and logLines bounds mega-lines & 5,000-line bursts cleanly [CTR-13] [REQ-13] [REQ-15] [KNOB-12] [ERR-09]", () => {
		clearOutput("all");
		const ghTok = ["ghp", "abcdef1234567890abcdef12345678"].join("_");
		notify(`fatal: https://alice:DemoSecret99@git.example.test/repo.git Authorization: Bearer ${ghTok}`, "error");
		flush();

		const toast = snapshot(state.messages).at(-1);
		expect(toast?.text).toBeDefined();
		expect(toast!.text).not.toContain("DemoSecret99");
		expect(toast!.text).not.toContain(ghTok);
		expect(toast!.text).toContain("[REDACTED]");

		const lastEntry = snapshot(state.outputEntries).at(-1);
		expect(lastEntry?.text).toBeDefined();
		expect(lastEntry!.text).not.toContain("DemoSecret99");
		expect(lastEntry!.text).not.toContain(ghTok);

		// Mega-line (200 KB) + 5,000-line burst stay strictly bounded
		clearOutput("all");
		log(`${"X".repeat(200_000)}`, "lsp", "info");
		flush();
		expect(snapshot(state.outputEntries)).toHaveLength(1);
		expect(snapshot(state.outputEntries)[0]!.text.length).toBeLessThanOrEqual(MAX_OUTPUT_LINE_CHARS + 20);
		expect(snapshot(state.outputEntries)[0]!.text.endsWith("… [truncated]")).toBe(true);

		const burst = Array.from({ length: 5000 }, (_, i) => `burst-${i + 1}`);
		logLines(burst, "agent", "info");
		flush();
		expect(snapshot(state.outputEntries)).toHaveLength(MAX_OUTPUT_ENTRIES);
		expect(snapshot(state.outputEntries)[0]!.text).toBe(`burst-${5000 - MAX_OUTPUT_ENTRIES + 1}`);
		expect(snapshot(state.outputEntries).at(-1)!.text).toBe("burst-5000");
		expect(snapshot(state.output).length).toBeLessThanOrEqual(500);

		// Sixteen times the lines are sixteen times the work: what is kept is not gone through again for each line.
		const lines = (n: number) => Array.from({ length: n * 10 }, (_, i) => `burst-${i + 1}`);
		expect(growth(lines, (some) => (logLines(some, "agent", "info"), flush()), 4)).toBeLessThan(LINEAR);
	});

	test("[C3-D2] [C3-D4] [C3-D12] [C3-W3] [C3-W4] URI confinement rejects .git/.SSL-STUDIO/%2essl-studio/non-file schemes & out-of-range severities never crash [REQ-03] [REQ-08] [REQ-12] [REQ-20] [CTR-08] [CTR-13] [ERR-01] [ERR-07]", () => {
		// Case-insensitive & percent-encoded scratch + .git + disallowed schemes
		expect(isScratchUri("file:///ws/.SSL-STUDIO/scratch.ssl")).toBe(true);
		expect(isScratchUri("file:///ws/%2essl-studio/scratch.ssl")).toBe(true);
		expect(isScratchUri("file:///ws/src/EQ01.ssl")).toBe(false);

		expect(isGitDocumentUri("file:///ws/.git/config")).toBe(true);
		expect(isGitDocumentUri("file:///ws/.GIT/HEAD")).toBe(true);
		expect(isGitDocumentUri("file:///ws/%2egit/config")).toBe(true);
		expect(isGitDocumentUri("file:///ws/src/EQ01.ssl")).toBe(false);

		expect(isAllowedDocumentUri("file:///ws/src/EQ01.ssl")).toBe(true);
		expect(isAllowedDocumentUri("untitled:Untitled-1")).toBe(true);
		expect(isAllowedDocumentUri("javascript:alert(1)")).toBe(false);
		expect(isAllowedDocumentUri("https://evil.test/x.ssl")).toBe(false);
		expect(isAllowedDocumentUri("__proto__")).toBe(false);
		expect(isAllowedDocumentUri("constructor")).toBe(false);

		for (const badUri of [
			"file:///ws/.SSL-STUDIO/tmp.ssl",
			"file:///ws/%2essl-studio/tmp.ssl",
			"file:///C:/ws/.ssl-studio./tmp.ssl",
			"file:///C:/ws/.ssl-studio:$DATA/tmp.ssl",
			"file:///C:/ws/.ssl-studio%20/tmp.ssl",
			"file:///ws/.git/config",
			"file:///ws/.git%00/config",
			"file:///ws/a%00b.ssl",
			"file:///ws/a%0ab.ssl",
			"file:///ws/a%2500b.ssl",
			// C3P3-D5: malformed %ZZ sibling + tolerant double-encoded escapes under real Monaco URI.parse
			"file:///ws/a%ZZ/%2500foo.ssl",
			"file:///ws/a%ZZ/%252egit/config",
			"file:///ws/a%ZZ/%252essl-studio/tmp.ssl",
			"file:///ws/%FF%00/foo.ssl",
			"javascript:alert(1)",
			"https://evil.test/a.ssl",
		]) {
			expect(isSafeDiagnosticUri(badUri), `reject ${badUri}`).toBe(false);
			expect(isSafeProblemUri(badUri), `reject ${badUri}`).toBe(false);
		}
		// Legitimate literal `%` in filenames remains allowed under real Monaco URI.parse
		expect(isSafeDiagnosticUri("file:///ws/100%real/app.ssl")).toBe(true);
		expect(isSafeProblemUri("file:///ws/100%real/app.ssl")).toBe(true);
		expect(isAllowedDocumentUri("file:///ws/.git%00/config")).toBe(false);
		expect(isAllowedDocumentUri("file:///ws/a%00b.ssl")).toBe(false);
		expect(isAllowedDocumentUri("file:///ws/a%0ab.ssl")).toBe(false);
		expect(isAllowedDocumentUri("file:///ws/a%ZZ/%2500foo.ssl")).toBe(false);
		expect(isGitDocumentUri("file:///ws/a%ZZ/%252egit/config")).toBe(true);
		expect(isScratchUri("file:///ws/a%ZZ/%252essl-studio/tmp.ssl")).toBe(true);
		expect(isScratchUri("file:///C:/ws/.ssl-studio./tmp.ssl")).toBe(true);
		expect(isScratchUri("file:///C:/ws/.ssl-studio:$DATA/tmp.ssl")).toBe(true);
		expect(isScratchUri("file:///C:/ws/.ssl-studio%20/tmp.ssl")).toBe(true);

		// Out-of-range severities normalize cleanly to valid 1..4
		expect(normalizeSeverity(0)).toBe(1);
		expect(normalizeSeverity(-5)).toBe(1);
		expect(normalizeSeverity(5)).toBe(1);
		expect(normalizeSeverity(Number.NaN)).toBe(1);
		expect(normalizeSeverity("bad")).toBe(1);
		expect(normalizeSeverity(2)).toBe(2);
		expect(normalizeSeverity(3)).toBe(3);
		expect(normalizeSeverity(4)).toBe(4);

		// publishFindings rejects .git & .SSL-STUDIO models and normalizes bad severities
		const gitModel = createFakeModel("[core]\n", "ini", makeUri("file", "/ws/.git/config"));
		const scratchModel = createFakeModel("x", "ssl", makeUri("file", "/ws/.SSL-STUDIO/check.ssl"));
		const okModel = createFakeModel("x = 1;\n", "ssl", makeUri("file", "/ws/src/EQ01.ssl"));
		try {
			publishFindings(gitModel as any, "test-owner", [
				{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 1, message: "git leak" },
			]);
			publishFindings(scratchModel as any, "test-owner", [
				{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 1, message: "scratch leak" },
			]);
			publishFindings(okModel as any, "test-owner", [
				{ line: 1, column: 1, endLine: 1, endColumn: 2, severity: 99 as any, message: "bad sev 99" },
				{ line: 1, column: 2, endLine: 1, endColumn: 3, severity: 0 as any, message: "bad sev 0" },
				{ line: 1, column: 3, endLine: 1, endColumn: 4, severity: Number.NaN as any, message: "bad sev NaN" },
			]);
			flush();

			const merged = collectMergedProblems();
			expect(merged.some((m) => m.uri.includes(".git"))).toBe(false);
			expect(merged.some((m) => m.uri.includes(".SSL-STUDIO"))).toBe(false);
			const okEntry = merged.find((m) => m.uri === okModel.uri.toString());
			expect(okEntry?.list).toHaveLength(3);
			expect(okEntry!.list.every((d) => d.severity === 1)).toBe(true);

			// SeverityMark mounts cleanly under Solid createRoot for out-of-range severities
			for (const badSev of [0, -1, 5, Number.NaN, "bad" as any]) {
				const dispose = createRoot((d) => {
					const el = SeverityMark({ severity: badSev });
					expect(el).toBeDefined();
					return d;
				});
				dispose();
			}
		} finally {
			publishFindings(gitModel as any, "test-owner", null);
			publishFindings(scratchModel as any, "test-owner", null);
			publishFindings(okModel as any, "test-owner", null);
			gitModel.dispose();
			scratchModel.dispose();
			okModel.dispose();
		}
	});

	test("[C3-D6] [C3-W4] groupWorkspaceProcedures disambiguates duplicate multi-root folder basenames and blocks .git/.SSL-STUDIO/outside URIs [REQ-19] [REQ-20] [STATE-07]", () => {
		const rootA = "/team-a/src";
		const rootB = "/team-b/src";
		const mkSym = (uri: string, name: string, line: number) => ({
			name,
			kind: 12,
			location: { uri, range: { start: { line, character: 0 }, end: { line: line + 2, character: 0 } } },
		});
		const rawSymbols = [
			mkSym(`file://${rootA}/EQ01.ssl`, "RunAlpha", 10),
			mkSym(`file://${rootB}/EQ01.ssl`, "RunBeta", 5),
			mkSym(`file://${rootA}/.git/hooks/evil.ssl`, "GitHook", 1),
			mkSym(`file://${rootA}/.SSL-STUDIO/tmp.ssl`, "ScratchProc", 1),
			mkSym("javascript:alert(1)", "JsInject", 1),
			mkSym("file:///outside/other.ssl", "OutsideProc", 1),
		];
		// Simulate colliding relativeInWorkspace() when both multi-root folders share name "src"
		const groups = groupWorkspaceProcedures(rawSymbols, {
			canonicalize: (p) => p.replace(/\\/g, "/").toLowerCase(),
			relativePath: (p) => {
				const norm = p.replace(/\\/g, "/");
				if (norm.startsWith(`${rootA}/`)) return `src/${norm.slice(rootA.length + 1)}`;
				if (norm.startsWith(`${rootB}/`)) return `src/${norm.slice(rootB.length + 1)}`;
				return norm;
			},
			isInsideWorkspace: (p) => {
				const norm = p.replace(/\\/g, "/");
				return norm.startsWith(`${rootA}/`) || norm.startsWith(`${rootB}/`);
			},
		});

		expect(groups).toHaveLength(2);
		expect(new Set(groups.map((g) => g.key)).size).toBe(2);
		expect(new Set(groups.map((g) => g.file)).size).toBe(2);
		expect(groups.map((g) => g.file)).toEqual(["team-a/src/EQ01.ssl", "team-b/src/EQ01.ssl"]);
		expect(groups[0]!.items.map((s) => s.name)).toEqual(["RunAlpha"]);
		expect(groups[1]!.items.map((s) => s.name)).toEqual(["RunBeta"]);

		// C3P2-N1: cross-bucket uniqueness when another folder already uses the first disambiguated label (`a/src/EQ01.ssl`)
		const crossGroups = groupWorkspaceProcedures(
			[
				mkSym("file:///x/a/src/EQ01.ssl", "ProcXA", 1),
				mkSym("file:///x/b/src/EQ01.ssl", "ProcXB", 1),
				mkSym("file:///y/src/EQ01.ssl", "ProcY", 1),
			],
			{
				canonicalize: (p) => p.replace(/\\/g, "/").toLowerCase(),
				relativePath: (p) => {
					const norm = p.replace(/\\/g, "/");
					if (norm.startsWith("/x/a/src/")) return `src/${norm.slice("/x/a/src/".length)}`;
					if (norm.startsWith("/x/b/src/")) return `src/${norm.slice("/x/b/src/".length)}`;
					if (norm.startsWith("/y/")) return `a/${norm.slice("/y/".length)}`;
					return norm;
				},
			},
		);
		expect(crossGroups).toHaveLength(3);
		expect(new Set(crossGroups.map((g) => g.file)).size).toBe(3);
		expect(new Set(crossGroups.map((g) => g.key)).size).toBe(3);
	});

	test("[C3-D7] [C3-W6] onWorkspaceFullReset clears module-level Outline signals & queued healthScopeReq even while unmounted [REQ-01] [KNOB-01] [STATE-02] [STATE-07]", async () => {
		const rootA = join(REPO_ROOT, "ws-c3-d7-a");
		const rootB = join(REPO_ROOT, "ws-c3-d7-b");
		const rootC = join(REPO_ROOT, "ws-c3-d7-c");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		const mdPath = join(rootA, "docs", "guide.md");
		const mdModel = createFakeModel("# Heading One\n## Sub Heading\n", "markdown", makeUri("file", mdPath));
		try {
			await withMockBackend(
				(method) => {
					if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
					if (method === "lspState") return { state: "stopped", detail: "" };
					return null;
				},
				async () => {
					setState((s) => {
						s.workspace = wsAB;
						s.groups = [{ tabs: [canonical(mdPath)], active: canonical(mdPath) }];
						s.activeGroup = 0;
					});
					documents.set(canonical(mdPath), { path: mdPath, model: mdModel as any, savedVersion: 1, savedText: mdModel.getValue(), mtime: 0 });

					// Mount useSymbols briefly to populate module-level symbols/mdSections, then unmount!
					const stopSymbols = createRoot((dispose) => {
						useSymbols();
						return dispose;
					});
					flush();
					expect(mdSections().length).toBeGreaterThan(0);
					expect(symbols().length).toBeGreaterThan(0);
					expect(symbolsReadyPath()).toBe(canonical(mdPath));
					stopSymbols();

					// Queue a Health scope request while Health is unmounted
					requestHealthScope("project");
					flush();
					expect(healthScopeReq()?.scope).toBe("project");

					// Trigger same-Primary [A, B] -> [A, C] full reset while BOTH Objects & Health are unmounted
					await handleRemoteWorkspaceChange(wsAC, "reset");
					flush();

					expect(healthScopeReq()).toBeNull();
					expect(symbols()).toEqual([]);
					expect(symbolsReadyPath()).toBeNull();
					expect(mdSections()).toEqual([]);
					expect(csvColumns()).toEqual([]);
					expect(planStages()).toEqual([]);

					// Re-opening a file and mounting Health does NOT replay old workspace's queued "project" jump
					setState((s) => {
						s.groups = [{ tabs: [canonical(mdPath)], active: canonical(mdPath) }];
					});
					flush();
					let mountedScope = "";
					const stopHealth = createRoot((dispose) => {
						const ctrl = createHealthScopeState();
						mountedScope = ctrl.healthScope();
						return dispose;
					});
					flush();
					expect(mountedScope).toBe("file");
					stopHealth();
				},
			);
		} finally {
			documents.delete(canonical(mdPath));
			mdModel.dispose();
		}
	});

	test("[C3-D8] [C3-W6] Problems & Health context menus abort cleanly when workspace resets mid-menu [REQ-06] [REQ-12] [CTR-09] [ERR-05]", async () => {
		const rootA = join(REPO_ROOT, "ws-c3-d8-a");
		const rootB = join(REPO_ROOT, "ws-c3-d8-b");
		const rootC = join(REPO_ROOT, "ws-c3-d8-c");
		const wsAB: Workspace = {
			root: rootA,
			name: "AB",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootB, name: "B" },
			],
		};
		const wsAC: Workspace = {
			root: rootA,
			name: "AC",
			folders: [
				{ path: rootA, name: "A", primary: true },
				{ path: rootC, name: "C" },
			],
		};
		let readCalls = 0;
		await withMockBackend(
			(method) => {
				if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), workspace: {}, user: {} };
				if (method === "lspState") return { state: "stopped", detail: "" };
				if (method === "read") {
					readCalls++;
					return { text: "x", binary: false };
				}
				return null;
			},
			async () => {
				setState((s) => {
					s.workspace = wsAB;
				});
				const probGuard = captureProblemsWorkspaceGuard();
				const healthGuard = captureHealthWorkspaceGuard();
				expect(probGuard()).toBe(true);
				expect(healthGuard()).toBe(true);

				// Open Problems context menu, then trigger full workspace reset while menu is open
				const uri = makeUri("file", join(rootA, "src", "EQ01.ssl")).toString();
				const menuPromise = openProblemMenu(
					uri,
					{ uri, line: 1, column: 1, endLine: 1, endColumn: 5, severity: 1, message: "Err", code: "E1" },
					{ x: 10, y: 10 },
				);
				await handleRemoteWorkspaceChange(wsAC, "reset");
				await menuPromise;

				expect(probGuard()).toBe(false);
				expect(healthGuard()).toBe(false);
				expect(readCalls).toBe(0);

				// Source contract: all 7 Health menu handlers + copyHealthReport guard with captureHealthWorkspaceGuard
				const healthSrc = readSrc("src/view/panels/Health.tsx");
				for (const fn of ["driftMenu", "undocRefMenu", "copyHealthReport", "docIssueMenu", "openTaskMenu", "citationMenu", "orphanMenu", "checkMenu"]) {
					const idx = healthSrc.indexOf(`const ${fn} = async`);
					expect(idx, `${fn} exists`).toBeGreaterThan(-1);
					const slice = healthSrc.slice(idx, idx + 1500);
					expect(slice, `${fn} captures workspace guard`).toContain("captureHealthWorkspaceGuard()");
					expect(slice, `${fn} checks guard after await`).toContain("!sameWorkspace()");
				}
			},
		);
	});

	test("[C3-D9] [C3-D10] [C3-D11] [C3-D14] [C3-W5] Cross-OS shortcut labels, empty-state focus retention, IME guards, WAI-ARIA tablist keys, Output disposal & DOM bounds [REQ-04] [REQ-05] [REQ-09] [REQ-10] [REQ-11] [REQ-14] [REQ-18] [REQ-19] [REQ-20] [KNOB-12] [CTR-12] [STATE-01]", () => {
		// C3-D9: Dynamic macOS Cmd+F vs Windows/Linux Ctrl+F labels
		expect(filterShortcutLabel(true)).toBe("Cmd+F");
		expect(filterShortcutLabel(false)).toBe("Ctrl+F");
		expect(problemsFilterButtonTitle(true)).toContain("(Cmd+F)");
		expect(problemsFilterButtonTitle(false)).toContain("(Ctrl+F)");
		expect(outputFilterButtonTitle(true)).toContain("(Cmd+F)");
		expect(outputFilterButtonTitle(false)).toContain("(Ctrl+F)");

		// C3-D10: focusRowsOrPanelFallback moves focus to panel container when no [data-row] exists (never drops to BODY)
		const focusedTargets: string[] = [];
		const fallbackEl = {
			focus: () => focusedTargets.push("health-scroll"),
			matches: (s: string) => s === ".health-scroll",
		};
		const emptyPanel = {
			matches: (s: string) => s === ".health",
			focus: () => focusedTargets.push("health-panel"),
			querySelectorAll: () => [],
			querySelector: (s: string) => (s === ".health-scroll" ? fallbackEl : null),
		};
		const fakeInput: any = {
			closest: (sel: string) => (sel === ".health" || sel === ".panel-body" ? emptyPanel : null),
			compareDocumentPosition: () => 4,
		};
		expect(focusRowsOrPanelFallback(fakeInput, ".health", [".health-scroll", ".health"])).toBe(true);
		expect(focusedTargets).toEqual(["health-scroll"]);

		// C3-D11 & C3-D14: handleTablistKeyDown navigates ArrowRight/ArrowLeft/Home/End and ignores IME composing events
		const tabs = ["problems", "output", "terminal", "debug"] as const;
		let active: string = "problems";
		const focusedTabs: string[] = [];
		const fire = (opts: Partial<KeyboardEvent>) => {
			let prevented = false;
			const handled = handleTablistKeyDown(
				{
					key: "ArrowRight",
					isComposing: false,
					keyCode: 39,
					ctrlKey: false,
					metaKey: false,
					altKey: false,
					preventDefault: () => {
						prevented = true;
					},
					...opts,
				} as KeyboardEvent,
				tabs,
				active as (typeof tabs)[number],
				(n) => {
					active = n;
				},
				(n) => focusedTabs.push(n),
			);
			return { handled, prevented };
		};

		// IME composition (isComposing: true or keyCode: 229) must NOT switch tabs
		expect(fire({ key: "ArrowRight", isComposing: true })).toEqual({ handled: false, prevented: false });
		expect(active).toBe("problems");
		expect(fire({ key: "ArrowRight", keyCode: 229 })).toEqual({ handled: false, prevented: false });
		expect(active).toBe("problems");

		// Normal WAI-ARIA navigation with wrap-around
		expect(fire({ key: "ArrowRight" })).toEqual({ handled: true, prevented: true });
		expect(active).toBe("output");
		expect(fire({ key: "End" })).toEqual({ handled: true, prevented: true });
		expect(active).toBe("debug");
		expect(fire({ key: "ArrowRight" })).toEqual({ handled: true, prevented: true });
		expect(active).toBe("problems");
		expect(fire({ key: "ArrowLeft" })).toEqual({ handled: true, prevented: true });
		expect(active).toBe("debug");
		expect(fire({ key: "Home" })).toEqual({ handled: true, prevented: true });
		expect(active).toBe("problems");
		expect(focusedTabs).toEqual(["output", "debug", "problems", "debug", "problems"]);

		// Source wiring for IME guards, empty-state fallback, Output disposal guard, and DOM row caps
		const healthSrc = readSrc("src/view/panels/Health.tsx");
		const objectsSrc = readSrc("src/view/panels/Objects.tsx");
		const explorerSrc = readSrc("src/view/panels/Explorer.tsx");
		const outputSrc = readSrc("src/view/panels/Output.tsx");
		const appSrc = readSrc("src/view/App.tsx");
		expect(healthSrc).toContain("if (e.isComposing || e.keyCode === 229) return;");
		expect(healthSrc).toContain("focusRowsOrPanelFallback(box, \".health\"");
		expect(healthSrc).toContain("handleTablistKeyDown(");
		expect(objectsSrc).toContain("if (e.isComposing || e.keyCode === 229) return;");
		expect(objectsSrc).toContain("focusRowsOrPanelFallback(box, \".doc-outline-panel\"");
		expect(explorerSrc).toContain("focusRowsOrPanelFallback(box, \".explorer-outline-body\"");
		expect(appSrc).toContain("handleTablistKeyDown(");
		expect(outputSrc).toContain("!disposed && box?.isConnected && !scrollLocked()");
		expect(MAX_PROBLEMS_PER_FILE).toBe(500);
		expect(MAX_PROBLEMS_TABLE_ROWS).toBe(1000);
		expect(MAX_HEALTH_ROWS).toBe(100);
	});

	test("[C3-D13] trackToml & trackXml clamp line/column >= 1, trackToml skips >2M & cancels on dispose, and trackDoc reacts to late project.schema load [REQ-16] [CTR-02] [CTR-04] [ERR-03] [ERR-04]", async () => {
		const root = join(REPO_ROOT, "ws-c3-d13");
		const mkProject = (schema: string) => ({
			configured: true,
			path: join(root, "project.toml"),
			name: "D13",
			description: "",
			docs: "docs",
			schema,
			tests: "tests",
			code: "scripts",
			plans: "design",
		});
		setState((s) => {
			s.workspace = { root, name: "D13", folders: [{ path: root, name: "D13", primary: true }] };
			s.project = mkProject("../escape");
		});
		// Traversal in `project.schema` must not silence table checks
		expect(isSchemaDoc(join(root, "..", "escape", "T.md"))).toBe(false);

		// Delayed project.schema resolution: doc under `db-schema/T.md` starts checked (default "schema"), then clears when `state.project.schema = "db-schema"` loads
		setState((s) => {
			s.project = null;
		});
		const wideTable = "| ColA | ColB | ColC | ColD | ColE |\n| --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 |\n";
		const schemaDocPath = join(root, "db-schema", "ORDERS.md");
		const docModel = createFakeModel(wideTable, "markdown", makeUri("file", schemaDocPath));
		const tomlModel = createFakeModel("bad = [\n", "toml", makeUri("file", join(root, "project.toml")));
		const hugeTomlModel = createFakeModel("a = 1\n".repeat(Math.ceil((TOML_CHARS + 10) / 6)), "toml", makeUri("file", join(root, "huge.toml")));
		const disposeTomlModel = createFakeModel("bad = [\n", "toml", makeUri("file", join(root, "dispose.toml")));
		const xmlModel = createFakeModel("<root><broken></root>", "xml", makeUri("file", join(root, "bad.xml")));

		const prevDOMParser = (globalThis as any).DOMParser;
		let tomlRpcCount = 0;
		let resolveSlowToml: ((v: any) => void) | null = null;
		try {
			trackDoc(docModel as any, schemaDocPath);
			flush();
			expect((diagnostics[docModel.uri.toString()] ?? []).length).toBeGreaterThan(0);

			// Now simulate backend.project() finishing with custom `schema = "db-schema"`
			setState((s) => {
				s.project = mkProject("db-schema");
			});
			flush();
			expect(diagnostics[docModel.uri.toString()] ?? []).toEqual([]);

			// trackToml: clamps line <= 0 to 1, skips >TOML_CHARS IPC, and ignores late answer after dispose
			await withMockBackend(
				(method) => {
					if (method === "tomlProblem") {
						tomlRpcCount++;
						if (tomlRpcCount === 1) return { line: 0, message: "Zero line fault" };
						return new Promise((resolve) => {
							resolveSlowToml = resolve;
						});
					}
					return null;
				},
				async () => {
					trackToml(tomlModel as any);
					for (const end = Date.now() + 5000; !diagnostics[tomlModel.uri.toString()]?.length && Date.now() < end; flush()) await new Promise((r) => setTimeout(r, 5));
					expect(diagnostics[tomlModel.uri.toString()]?.[0]?.line).toBe(1);
					expect(diagnostics[tomlModel.uri.toString()]?.[0]?.message).toBe("Zero line fault");

					const countBeforeHuge = tomlRpcCount;
					trackToml(hugeTomlModel as any);
					await new Promise((r) => setTimeout(r, 20));
					expect(tomlRpcCount).toBe(countBeforeHuge); // Did NOT ship >2M TOML over IPC

					trackToml(disposeTomlModel as any);
					await new Promise((r) => setTimeout(r, 10));
					disposeTomlModel.dispose();
					resolveSlowToml?.({ line: -5, message: "Late after dispose" });
					await new Promise((r) => setTimeout(r, 20));
					flush();
					expect(diagnostics[disposeTomlModel.uri.toString()]).toBeUndefined();
				},
			);

			// trackXml: clamps line/column <= 0 safely to >= 1
			(globalThis as any).DOMParser = class {
				parseFromString() {
					return {
						querySelectorAll: () => [
							{
								namespaceURI: "http://www.mozilla.org/newlayout/xml/parsererror.xml",
								querySelector: () => null,
								textContent: "XML Parsing Error: mismatched tag\nLine Number 0, Column 0:",
							},
						],
					};
				}
			};
			trackXml(xmlModel as any);
			flush();
			const xmlDiags = diagnostics[xmlModel.uri.toString()] ?? [];
			expect(xmlDiags).toHaveLength(1);
			expect(xmlDiags[0]!.line).toBe(1);
			expect(xmlDiags[0]!.column).toBeGreaterThanOrEqual(1);
		} finally {
			(globalThis as any).DOMParser = prevDOMParser;
			docModel.dispose();
			tomlModel.dispose();
			hugeTomlModel.dispose();
			if (!disposeTomlModel.isDisposed()) disposeTomlModel.dispose();
			xmlModel.dispose();
		}
	});
});
