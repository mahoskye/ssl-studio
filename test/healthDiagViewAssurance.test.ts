// Deterministic view-layer, reactive store, validator, FSM, and wiring
// assurance tests for Health, Problems & Output
// (docs/features/health-problems-and-output.md).
// Strictly saves & restores all globalThis shims, localStorage, state, and
// diagnostics in afterAll for cross-OS CI isolation.
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRoot, createSignal, flush, snapshot } from "solid-js";
import { DEFAULT_SETTINGS, type DocFile, type Workspace } from "../src/shared/protocol";
import { OUTPUT_TIMESTAMPS_KEY, OUTPUT_WORD_WRAP_KEY } from "../src/shared/outputChannels";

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
const hadDOMParser = "DOMParser" in globalThis;
const origDOMParser = (globalThis as any).DOMParser;
const hadLocation = "location" in globalThis;
const origLocation = (globalThis as any).location;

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
	onWillDispose(cb: () => void): { dispose(): void };
	dispose(): void;
};

const fakeModels = new Map<string, FakeModel>();
const recordedMarkers = new Map<string, any[]>();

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

// Dynamic imports AFTER shims are installed
const { connect } = await import("../src/view/backend");
const { clearOutput, documents, log, notify, relativeInWorkspace, setState, state } = await import("../src/view/state");
const { docs, useProject } = await import("../src/view/project");
const { filterToggle } = await import("../src/view/FilterBox");
const { recall } = await import("../src/view/graph/canvas");
const { diagnostics, publishFindings } = await import("../src/view/lsp/session");
const { trackDoc, trackJson, trackXml } = await import("../src/view/docCheck");
const {
	endFollower,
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
	createHealthScopeState,
	findOpenTaskOffset,
	guessedMendQuestion,
	Health,
	movedLinkMends,
	splitWikiMends,
} = await import("../src/view/panels/Health");
const { requestHealthScope } = await import("../src/view/panels/healthModel");
const { counts, problemDedupKey, problemPath, problemRowKey, scopedCounts } = await import("../src/view/panels/Problems");
const {
	applyMinimalModelEdit,
	applyOutlineCollapseAll,
	buildSymbolKeyMap,
	outlineFollow,
	outlineSort,
	planCollapseKey,
	setOutlineFollow,
	setOutlineSort,
	sortSections,
	sortSymbols,
	symbolCollapseKey,
} = await import("../src/view/panels/Objects");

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
	for (const m of [...fakeModels.values()]) {
		publishFindings(m as any, "starlims-lsp", null);
		publishFindings(m as any, "plan", null);
		publishFindings(m as any, "doc-tables", null);
		publishFindings(m as any, "json", null);
		publishFindings(m as any, "xml", null);
		m.dispose();
	}
	fakeModels.clear();
	recordedMarkers.clear();
	documents.clear();
	clearOutput("all");
	setState((s) => {
		s.workspace = null;
		s.project = null;
		s.groups = [{ tabs: [], active: null }];
		s.activeGroup = 0;
		s.settings = { ...DEFAULT_SETTINGS };
	});
	selectOutputChannel("all");
	setOutputScrollLocked(false);
	localStorage.clear();
	flush();
}

afterEach(() => {
	resetViewState();
});

afterAll(() => {
	resetViewState();
	if (hadLocation) (globalThis as any).location = origLocation;
	else delete (globalThis as any).location;
	if (hadDOMParser) (globalThis as any).DOMParser = origDOMParser;
	else delete (globalThis as any).DOMParser;
	if (hadLocalStorage) (globalThis as any).localStorage = origLocalStorage;
	else delete (globalThis as any).localStorage;
	if (hadWindow) (globalThis as any).window = origWindow;
	else delete (globalThis as any).window;
	if (hadDocument) (globalThis as any).document = origDocument;
	else delete (globalThis as any).document;
	if (hadSelf) (globalThis as any).self = origSelf;
	else delete (globalThis as any).self;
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

		// Scoped channel clear removes only lsp entries
		clearOutput("lsp");
		flush();
		expect(snapshot(state.outputEntries).every((e) => e.channel !== "lsp")).toBe(true);
		expect(snapshot(state.outputEntries)).toHaveLength(2);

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
		expect(bulk.byPath.get("/ws/docs/SPEC.md")?.mends).toHaveLength(1); // only moved, never guessed!
	});

	test("Problems problemPath, problemDedupKey, problemRowKey, counts & scopedCounts preserve untitled URIs and track active vs project [REQ-08] [REQ-09] [REQ-12] [CTR-08]", () => {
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

	test("Problems filterToggle closes cleanly on workspace switch via problemsFilterBox.clear() (D4) [REQ-11] [KNOB-05]", () => {
		const [q, setQ] = createSignal("");
		const box = filterToggle(q, setQ);
		box.open();
		setQ("bench");
		flush();
		expect(box.shown()).toBe(true);
		// Blurring while non-empty keeps filter bar open (ADR 0050)
		box.settle();
		flush();
		expect(box.shown()).toBe(true);
		// Workspace switch calling clear() clears text AND hides the filter bar
		box.clear();
		flush();
		expect(q()).toBe("");
		expect(box.shown()).toBe(false);

		const probSrc = readSrc("src/view/panels/Problems.tsx");
		expect(probSrc).toContain("problemsFilterBox.clear();");
		expect(probSrc).not.toMatch(/if \(root !== lastProblemsRoot\)[\s\S]{0,220}setProblemsQuery\(""\)/);
	});

	test("Health.tsx preserves requestHealthScope('project') on mount (D2), resets cleanly without STRICT_READ_UNTRACKED (D7), uses formatHealthReport (D3), shows MD findings (D6), pluralizes CTA (D8), and shows filtered-empty CSV card (D5) [REQ-01] [REQ-02] [REQ-03] [REQ-07] [REQ-20] [KNOB-01] [KNOB-02] [STATE-01] [STATE-02]", () => {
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
		// D7: Zero Solid 2.0.3 STRICT_READ_UNTRACKED diagnostics emitted on mount or workspace switch
		expect(strictWarnings.filter((w) => w.includes("STRICT_READ_UNTRACKED"))).toEqual([]);

		const healthSrc = readSrc("src/view/panels/Health.tsx");
		expect(healthSrc).toContain("let lastWorkspaceRoot: string | undefined = state.workspace?.root;");
		expect(healthSrc).toContain("formatHealthReport(");
		expect(healthSrc).toContain('isFiltering() ? "No matching issues in this table" : "Table reads cleanly"');
		// D6: Markdown active-file section renders live Findings (e.g. secondary multi-root / untitled MD table-rule) and guards clean card
		const mdStart = healthSrc.indexOf('activeFileView().kind === "markdown"');
		const sqlStart = healthSrc.indexOf('activeFileView().kind === "sql"');
		const mdBlock = healthSrc.slice(mdStart, sqlStart);
		expect(mdBlock).toContain("{renderFindingsSection()}");
		expect(mdBlock).toContain("activeFileByRule().length === 0");
		// D8: Clean singular/plural wording on Project Health CTA ("1 warning" / "1 item", never "1 warnings")
		expect(mdBlock).toContain('count(projectSummary().warnings, "warning")');
		expect(mdBlock).toContain('count(projectSummary().attention, "item")');

		// W1: Problems.tsx drives its Tree fold state directly via reduceProblemsFoldState
		const probSrc = readSrc("src/view/panels/Problems.tsx");
		expect(probSrc).toContain("reduceProblemsFoldState(");
	});

	test("Objects.tsx real sortSymbols, sortSections, outlineSort, and outlineFollow honor Position/Name/Type & Follow prefs (W2) [REQ-18] [KNOB-09] [KNOB-10]", () => {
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
// 4. CROSS-PANEL WIRING, MULTI-ROOT/RO, STALE-DROP & NARROW CSS CONTRACTS
// ============================================================================

describe("Cross-panel wiring, RO/multi-root guards, stale-drop races, and narrow CSS contracts [REQ-01] [REQ-03] [REQ-04] [REQ-05] [REQ-07] [REQ-10] [REQ-11] [REQ-12] [REQ-17] [REQ-19] [REQ-20] [CTR-01] [CTR-02] [CTR-10] [CTR-11] [CTR-12] [STATE-01] [STATE-02] [STATE-03] [STATE-04] [STATE-05] [STATE-06] [STATE-07] [STATE-08] [STATE-09] [STATE-10] [ERR-01] [ERR-05] [ERR-07] [ERR-08] [ERR-10]", () => {
	test("Health.tsx & App.tsx enforce B4/B6/B7/B8/B9/B10/B11/Q1, filtered-empty cards, RO locks, and server banners [REQ-01] [REQ-03] [REQ-05] [REQ-07] [CTR-10] [CTR-11] [STATE-01] [STATE-02] [ERR-01] [ERR-07] [ERR-08]", () => {
		const healthSrc = readSrc("src/view/panels/Health.tsx");
		const appSrc = readSrc("src/view/App.tsx");

		// Q1: Activity Bar healthWarnings uses countActivityHealthWarnings (includes truncatedFolders, excludes projectFilesAttention)
		expect(appSrc).toContain("countActivityHealthWarnings(");
		expect(appSrc).toContain("truncatedFolders?.length");

		// B4: Markdown active-file table-rule dedup
		expect(healthSrc).toContain("deduplicateActiveFileFindings(");
		// B6: Safe Meter reading (limit <= 0)
		expect(healthSrc).toContain("formatMeterReading(");
		// B7: Single-shot healthScopeReq seq + workspace switch resets healthMode & filterBox
		expect(healthSrc).toContain("lastHandledHealthScopeSeq");
		expect(healthSrc).toContain('setHealthMode("all")');
		expect(healthSrc).toContain("filterBox?.clear()");
		// B8: activeFileByRule reads filteredActiveFindings + line-disambiguated proc row key
		expect(healthSrc).toContain("groupFindingsByRule(filteredActiveFindings())");
		expect(healthSrc).toContain("`${p.name}:${p.line}`");
		// B9: Registries & Project setup files respect filters
		expect(healthSrc).toContain("filteredRegistries");
		expect(healthSrc).toContain("filteredProjectFiles");
		// B10: RO Primary disables missing project setup row click and updates tooltip (CTR-10 / ERR-07)
		expect(healthSrc).toContain("lockedMissing");
		expect(healthSrc).toContain("else if (!isPrimaryReadOnly()) void setUpProject()");
		expect(healthSrc).toContain("Primary folder is read-only.");
		// B11: Multi-root relativeInWorkspace used across reports & tooltips
		expect(healthSrc).toContain("relativeInWorkspace(");
		// STATE-01: Clear filter CTA in filtered-empty cards
		expect(healthSrc).toContain("clearHealthFilters");
		expect(healthSrc).toContain("No matching project items");
		// ERR-01: serverDown / serverSilent banners
		expect(healthSrc).toContain("serverDown");
		expect(healthSrc).toContain("serverSilent");
		// ERR-08: Truncated doc folders section
		expect(healthSrc).toContain("Truncated doc folders");
	});

	test("Problems.tsx, Output.tsx, docAudit.ts, session.ts & state.ts enforce B1/B2/B3/B5/B14/Q2/Q3/Q4/Q5 [REQ-10] [REQ-11] [REQ-12] [REQ-14] [REQ-16] [CTR-01] [CTR-02] [CTR-08] [CTR-11] [STATE-03] [STATE-04] [STATE-05] [STATE-06] [STATE-09]", () => {
		const probSrc = readSrc("src/view/panels/Problems.tsx");
		const outSrc = readSrc("src/view/panels/Output.tsx");
		const auditSrc = readSrc("src/view/docAudit.ts");
		const sessionSrc = readSrc("src/view/lsp/session.ts");
		const stateSrc = readSrc("src/view/state.ts");

		// B2: Query change auto-expands once via deferred effect; explicit collapse works while filtering
		expect(probSrc).toContain("createEffect(\n\t\tproblemsQuery,");
		expect(probSrc).toContain("const currentOpen = () => !currentCollapsed();");
		// B3: Live diagnostics[uri] deduplicated via seenKeys
		expect(probSrc).toContain("const seenKeys = new Set<string>();");
		// Q2: RowMenu wired on Tree Current, Tree Project, and Table rows
		expect(probSrc).toContain("openProblemMenu");
		expect(probSrc).toContain("formatProblemCopyText");
		expect(probSrc.match(/onMenu=\{\(at\) => void openProblemMenu/g)?.length).toBe(3);
		// Q5: Inline muted directory in Table view File cell
		expect(probSrc).toContain('class="pt-file-dir"');

		// B1 & Q4: Output tracks last entry ID past 1500 cap, calls end.follow() on unlock/switch, persists wrap/timestamps
		expect(outSrc).toContain("list[list.length - 1]?.id ?? 0");
		expect(outSrc).toContain("end.follow(");
		expect(outSrc).toContain("OUTPUT_WORD_WRAP_KEY");
		expect(outSrc).toContain("OUTPUT_TIMESTAMPS_KEY");
		expect(outSrc).toContain("countOutputByChannel(state.outputEntries)[ch]");
		expect(outSrc).toContain("Show All Channels"); // STATE-06 empty channel recovery link

		// B5 & STATE-09: docAudit does NOT double-count schemaDrift in warnCount and guards stale seq
		expect(auditSrc).not.toContain("+ (merged.schemaDrift?.length ?? 0)");
		expect(auditSrc).toContain("700");
		expect(auditSrc).toContain("dirtyBuffers");

		// B14 & Q3 & CTR-01/CTR-02: state.ts skips strict trackJson on .jsonc/.ssl-workspace/.code-workspace, splits output chunks, never runs local SSL validator
		expect(stateSrc).toContain("!isJsoncPath(path)");
		expect(stateSrc).toContain("sanitizeOutputChannel");
		expect(stateSrc).toContain("sanitizeOutputLevel");
		expect(stateSrc).toContain("splitLogLines(entry.text)");
		expect(stateSrc).not.toMatch(/language === "ssl"[\s\S]{0,60}track/);
		expect(sessionSrc).toContain("splitLogLines(");
	});

	test("Objects.tsx, registry.ts & style.css enforce B11/B16/Q5/Q6, stale-drop, RO guards & narrow layouts [REQ-17] [REQ-18] [REQ-19] [REQ-20] [CTR-01] [CTR-10] [CTR-12] [STATE-07] [STATE-08] [STATE-10] [ERR-01] [ERR-07] [ERR-10]", () => {
		const objSrc = readSrc("src/view/panels/Objects.tsx");
		const regSrc = readSrc("src/view/panels/registry.ts");
		const cssSrc = readSrc("src/view/style.css");

		// B11: Procedures uses relativeInWorkspace + line-disambiguated Row key
		expect(objSrc).toContain("relativeInWorkspace(monaco.Uri.parse(uri).fsPath)");
		expect(objSrc).toContain("${s().location.uri}#${s().name}:${s().location.range.start.line}");
		// Q6: objects hidden on .plan.json in Activity Bar; Follow cursor is highlight-only (no scrollIntoView in Objects.tsx)
		expect(regSrc).toContain("if (!path || isPlanPath(path)) return false;");
		expect(objSrc).not.toContain("scrollIntoView");
		// STATE-07: stale-drop & epoch refresh
		expect(objSrc).toContain("lspReadyEpoch");
		expect(objSrc).toContain("if (!current || seq !== reqSeq) return;");
		expect(objSrc).toContain("clearTimeout(timer);");
		// CTR-10 / ERR-07: Read-Only checks block MD outline moves/renames & SSL region color writes
		expect(objSrc).toContain("isPathReadOnly(");
		// ERR-01 & ERR-10: LSP down/silent guidance & non-outline hint
		expect(objSrc).toContain("serverDown");
		expect(objSrc).toContain("serverSilent");

		// B16: Classic Light / 27-theme AA fix on .bottom-bar .bottom-action.active/.on
		expect(cssSrc).toContain(
			".bottom-bar .bottom-action.active, .bottom-bar .bottom-action.on, .bottom-bar .menu.bottom-action.on > button { color: var(--strong-fg); background: color-mix(in srgb, var(--accent) 16%, var(--panel-bg));",
		);
		// Q5 & STATE-10: narrow container queries for bottom bar & Problems Table .pt-file-dir
		expect(cssSrc).toContain("@container bottom (max-width: 440px)");
		expect(cssSrc).toContain("@container problems (max-width: 480px)");
		expect(cssSrc).toContain(".pt-code, .pt-file-dir { display: none; }");
		expect(cssSrc).toContain("@container problems (max-width: 420px)");
		expect(cssSrc).toContain("@container problems (max-width: 260px)");
	});
});
