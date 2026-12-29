// Deterministic view-layer assurance tests for Search & Replace
// (docs/features/search-and-replace.md).
// Covers: Q1-Q6, B2-B4, B7, B9, B10a-c, B12, Pairwise Matrix #2 (generated via pairwise.py),
// live keyboard/shortcut routing, real Search.tsx exports, seeded 120-step Search UI
// state-machine, 27-theme WCAG AA contrast sweep, CTR-02/CTR-10/CTR-11/CTR-12 contracts.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { withBrowse } from "./browseStandIn";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createEffect, createRoot, createSignal, flush, snapshot, untrack } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { createMultiRootFileFilter } from "../src/shared/fileGlob";
import { flattenBarEntries, MENU_BAR, menuForLetter } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { isInside } from "../src/shared/paths";
import { DEFAULT_SETTINGS, type SearchHit } from "../src/shared/protocol";
import { DialogQueue, type DialogOverlay } from "../src/view/dialogQueue";
import {
	becomesFound,
	folderScope,
	replacePreviewTitle,
	replaceQuestion,
	SEARCH_LIMIT,
	SEARCH_LINE_WINDOW,
	searchBoxMoved,
	textMark,
} from "../src/shared/searchPattern";
import {
	buildSearchTree,
	byLine,
	collectTreeFolderKeys,
	formatPlaceTrail,
	formatReadOnlySkipNote,
	markedColumns,
	parseDocFilterTokens,
	pruneSearchHitsToWorkspace,
	resolveSearchQuery,
	searchScopeMoved,
	searchShortfall,
	segments,
	shortfallBlocksReplace,
	shortfallCount,
	shouldLetSearchHandleAltKey,
	splitResultPath,
	stepResultKey,
	timedOutEmpty,
	type SearchFileGroup,
	type SearchScopeKind,
	type SearchScopeSnapshot,
} from "../src/view/panels/searchLines";
import * as rowMoves from "../src/view/panels/rowMoves";
import * as searchLinesMod from "../src/view/panels/searchLines";
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";
import { realModels } from "./realEditor";

const readSrc = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

// --- Isolated headless browser & Monaco shims (installed strictly in beforeAll and restored/deleted in afterAll for 3-OS CI hygiene, C2-D4) ---
const GLOBAL_KEYS = [
	"localStorage",
	"window",
	"document",
	"self",
	"CSS",
	"location",
	"getComputedStyle",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"ResizeObserver",
	"MutationObserver",
] as const;
let savedGlobals: [string, boolean, unknown][] = [];
const storage = new Map<string, string>();
const windowListeners = new Map<string, Set<{ fn: (e: any) => void; capture: boolean }>>();

function installBrowserShims() {
	storage.clear();
	windowListeners.clear();
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
	const loc = { href: "http://127.0.0.1:0/", protocol: "http:", host: "127.0.0.1:0" };
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		innerWidth: 1280,
		innerHeight: 900,
		addEventListener(type: string, fn: (e: any) => void, capture?: boolean | AddEventListenerOptions) {
			let set = windowListeners.get(type);
			if (!set) {
				set = new Set();
				windowListeners.set(type, set);
			}
			set.add({ fn, capture: typeof capture === "boolean" ? capture : Boolean(capture?.capture) });
		},
		removeEventListener(type: string, fn: (e: any) => void) {
			const set = windowListeners.get(type);
			if (!set) return;
			for (const entry of set) {
				if (entry.fn === fn) set.delete(entry);
			}
		},
		location: loc,
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
	(globalThis as any).location = loc;
	(globalThis as any).document = {
		title: "",
		documentElement: { dataset: {}, style: { setProperty() {}, getPropertyValue: () => "" } },
		head: { append() {}, appendChild() {} },
		body: { style: {}, children: [], appendChild() {} },
		activeElement: null,
		hasFocus: () => true,
		getElementById: () => null,
		createElement: () => ({
			style: { setProperty() {}, getPropertyValue: () => "" },
			dataset: {},
			getContext: () => null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
			removeEventListener() {},
			setAttribute() {},
			getAttribute: () => null,
			remove() {},
		}),
		querySelector: () => null,
		querySelectorAll: () => [],
		addEventListener() {},
		removeEventListener() {},
	};
	(globalThis as any).self = globalThis;
	(globalThis as any).CSS = { escape: (s: string) => s };
	(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
	(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
	(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
	(globalThis as any).ResizeObserver = class {
		observe() {}
		disconnect() {}
	};
	(globalThis as any).MutationObserver = class {
		observe() {}
		disconnect() {}
	};
}

class FakeRange {
	constructor(
		public startLineNumber: number,
		public startColumn: number,
		public endLineNumber: number,
		public endColumn: number,
	) {}
}

const makeUri = (scheme: string, fsPath: string) => {
	const normalized = fsPath.replace(/\\/g, "/");
	const raw = scheme === "file" ? `file://${normalized.startsWith("/") ? "" : "/"}${normalized}` : `${scheme}:${fsPath}`;
	return { scheme, fsPath, path: normalized, toString: () => raw };
};

const realTexts = await realModels();
const fakeModels = new Map<string, any>();
const modelsMade = new Set<(model: any) => void>();
/** Monaco's own text of a file, that says what was edited in it: it keeps the places of the matches. */
function createFakeModel(value: string, language = "ssl", uri = makeUri("file", "/ws/a.ssl")) {
	const model = realTexts(value, language, uri);
	const [push, stop] = [model.pushEditOperations.bind(model), model.pushStackElement.bind(model)];
	model.stackMarks = [] as number[];
	model.pushedOps = [] as { range: FakeRange; text: string }[][];
	model.pushStackElement = () => (model.stackMarks.push(model.pushedOps.length), stop());
	model.pushEditOperations = (before: any, edits: any[], after: any) => (model.pushedOps.push(edits), push(before, edits, after));
	model.onWillDispose(() => fakeModels.delete(uri.toString()));
	fakeModels.set(uri.toString(), model);
	for (const told of [...modelsMade]) told(model);
	return model;
}

const noopProxy = (base: Record<string, any> = {}): any =>
	new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop as any];
			return () => ({ dispose() {} });
		},
	});

mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({ default: class {} }));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
for (const lang of [
	"markdown", "sql", "yaml", "xml", "ini", "shell", "powershell", "bat",
	"javascript", "typescript", "html", "css", "scss", "less", "csharp", "vb",
	"razor", "pgsql", "mysql", "python", "java", "cpp", "php", "dockerfile",
	"graphql", "r", "perl", "ruby", "go", "rust", "fsharp",
]) {
	mock.module(`monaco-editor/languages/definitions/${lang}/register`, () => ({}));
}

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: FakeRange,
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: {
		from: () => ({}),
		file: (p: string) => makeUri("file", p),
		parse: (raw: string) => {
			if (raw.startsWith("file://")) return makeUri("file", raw.slice("file://".length));
			if (raw.startsWith("untitled:")) return makeUri("untitled", raw.slice("untitled:".length));
			return makeUri("file", raw);
		},
	},
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: { KeyF: 36, KeyZ: 56, KeyY: 55 },
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
		SymbolKind: { Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Function: 11, Variable: 12, Constant: 13, String: 14, Object: 18, Key: 19, Struct: 22 },
		FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
		CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
	}),
	editor: noopProxy({
		EndOfLineSequence: { LF: 0, CRLF: 1 },
		TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 },
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [...fakeModels.values()],
		getModel: (uri: any) => fakeModels.get(uri?.toString?.() ?? "") ?? null,
		createModel: (val: string, lang?: string, uri?: any) => createFakeModel(val, lang ?? "ssl", uri ?? makeUri("file", "/ws/new.ssl")),
		onDidCreateModel: (told: (model: any) => void) => (modelsMade.add(told), { dispose: () => void modelsMade.delete(told) }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

// Isolate src/view/dialogs.tsx with the full DialogQueue.unified export set so 3-OS alphabetical
// LC_ALL=C runs across all 18 *ViewAssurance.test.ts files never collide (C3-D9).
const [searchDialogOverlay, setSearchDialogOverlay] = createSignal<DialogOverlay | null>(null);
const searchDialogQueue = DialogQueue.unified(setSearchDialogOverlay);
const currentDialogOverlay = () => searchDialogOverlay();
const finishDialogOverlay = (overlay: DialogOverlay, value: any) => searchDialogQueue.finishOverlay(overlay, value);
function drainDialogQueue() {
	for (let i = 0; i < 32; i++) {
		const active = currentDialogOverlay();
		if (!active) break;
		finishDialogOverlay(active, null);
		flush();
	}
}
mock.module(resolve(import.meta.dir, "../src/view/dialogs.tsx"), () => withBrowse({
	currentDialogOverlay,
	finishDialogOverlay,
	Dialogs: () => null,
	FileBrowserModal: () => null,
	ask: (title: string, value = "", options?: { secret?: boolean }) => searchDialogQueue.ask(title, value, options),
	choose: (title: string, buttons: string[], options?: { danger?: string; details?: Record<string, string> }) =>
		searchDialogQueue.choose(title, buttons, options),
	quickPick: (options: any) => (options?.canPickMany ? searchDialogQueue.quickPickMany(options) : searchDialogQueue.quickPick(options)),
	quickPickMany: (options: any) => searchDialogQueue.quickPickMany(options),
	browseWorkspaceFile: (options: any) => searchDialogQueue.browseWorkspaceFile(options),
}));

let relativeInWorkspace!: typeof import("../src/view/state").relativeInWorkspace;
let setState!: typeof import("../src/view/state").setState;
let state!: typeof import("../src/view/state").state;
let workspaceKey!: typeof import("../src/view/state").workspaceKey;
let workspaceResetEpoch!: typeof import("../src/view/state").workspaceResetEpoch;
let historyChanged!: typeof import("../src/view/state").historyChanged;
let documents!: typeof import("../src/view/state").documents;
let forgetKeptRecord!: typeof import("../src/view/state").forgetKeptRecord;
let isPathReadOnly!: typeof import("../src/view/state").isPathReadOnly;
let closeReview!: typeof import("../src/view/editor/Review").closeReview;
let connectBackend!: typeof import("../src/view/backend").connect;
let disconnectForTest!: typeof import("../src/view/backend").disconnectForTest;
let Search!: typeof import("../src/view/panels/Search").Search;
let codeExcludeGlob!: typeof import("../src/view/panels/Search").codeExcludeGlob;
let docsFolderGlob!: typeof import("../src/view/panels/Search").docsFolderGlob;
let findInFolder!: typeof import("../src/view/panels/Search").findInFolder;
let focusSearch!: typeof import("../src/view/panels/Search").focusSearch;
let replaceInModel!: typeof import("../src/view/panels/Search").replaceInModel;
let resetSearchState!: typeof import("../src/view/panels/Search").resetSearchState;
let searchFor!: typeof import("../src/view/panels/Search").searchFor;
let showReplace!: typeof import("../src/view/panels/Search").showReplace;
let stepSearchResult!: typeof import("../src/view/panels/Search").stepSearchResult;
let searchExtras!: Record<string, any>;
let searchPlaces!: typeof import("../src/view/searchReplacePlaces");
let COMMANDS!: typeof import("../src/view/commands").commands;
let DEFAULT_KEYS!: typeof import("../src/view/commands").DEFAULT_KEYS;
let installKeys!: typeof import("../src/view/commands").installKeys;
let onOpenMenu!: typeof import("../src/view/commands").onOpenMenu;

let prevLeftView: any;
let prevWorkspace: any;
let prevProject: any;
let prevActiveTicket: any;

beforeAll(async () => {
	savedGlobals = GLOBAL_KEYS.map((k) => [k, k in globalThis, (globalThis as any)[k]]);
	installBrowserShims();
	const stateMod = await import("../src/view/state");
	relativeInWorkspace = stateMod.relativeInWorkspace;
	setState = stateMod.setState;
	state = stateMod.state;
	workspaceKey = stateMod.workspaceKey;
	workspaceResetEpoch = stateMod.workspaceResetEpoch;
	historyChanged = stateMod.historyChanged;
	documents = stateMod.documents;
	forgetKeptRecord = stateMod.forgetKeptRecord;
	isPathReadOnly = stateMod.isPathReadOnly;
	const reviewMod = await import("../src/view/editor/Review");
	closeReview = reviewMod.closeReview;
	const backendMod = await import("../src/view/backend");
	connectBackend = backendMod.connect;
	disconnectForTest = backendMod.disconnectForTest;
	const searchMod = await import("../src/view/panels/Search");
	Search = searchMod.Search;
	codeExcludeGlob = searchMod.codeExcludeGlob;
	docsFolderGlob = searchMod.docsFolderGlob;
	findInFolder = searchMod.findInFolder;
	focusSearch = searchMod.focusSearch;
	replaceInModel = searchMod.replaceInModel;
	resetSearchState = searchMod.resetSearchState;
	searchFor = searchMod.searchFor;
	showReplace = searchMod.showReplace;
	stepSearchResult = searchMod.stepSearchResult;
	searchExtras = searchMod as Record<string, any>;
	searchPlaces = await import("../src/view/searchReplacePlaces");
	const commandsMod = await import("../src/view/commands");
	COMMANDS = commandsMod.commands;
	DEFAULT_KEYS = commandsMod.DEFAULT_KEYS;
	installKeys = commandsMod.installKeys;
	onOpenMenu = commandsMod.onOpenMenu;

	const snap = snapshot(state);
	prevLeftView = snap.leftView;
	prevWorkspace = snap.workspace;
	prevProject = snap.project;
	prevActiveTicket = snap.settings.activeTicket;
});

afterAll(() => {
	try {
		drainDialogQueue();
		resetSearchState?.();
		closeReview?.();
		forgetKeptRecord?.();
		disconnectForTest?.();
		documents?.clear();
		fakeModels.clear();
		storage.clear();
		windowListeners.clear();
		setState?.((s) => {
			s.leftView = prevLeftView;
			s.workspace = prevWorkspace;
			s.project = prevProject;
			s.groups = [{ tabs: [], active: null }];
			s.activeGroup = 0;
			s.dirty = {};
			s.conflicts = {};
			s.messages = [];
			s.settings = structuredClone(DEFAULT_SETTINGS);
			s.settings.activeTicket = prevActiveTicket;
		});
		flush();
	} finally {
		for (const [k, existed, val] of savedGlobals) {
			if (!existed) delete (globalThis as any)[k];
			else (globalThis as any)[k] = val;
		}
		savedGlobals = [];
	}
});

/** Runs `fn` against an ephemeral loopback WebSocket RPC backend, always disconnecting and restoring `location` in `finally`. */
async function withMockBackendWs<T>(
	handler: (method: string, args: unknown[]) => unknown | Promise<unknown>,
	fn: (push: (event: string, payload: unknown) => void) => Promise<T>,
): Promise<T> {
	const clients = new Set<any>();
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(req, srv) {
			if (srv.upgrade(req)) return undefined as any;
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
					let result = await handler(call.method, call.args);
					if (call.method === "settings" && (result === null || result === undefined)) {
						result = { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {} };
					}
					ws.send(JSON.stringify({ id: call.id, result }));
				} catch (err: any) {
					ws.send(JSON.stringify({ id: call.id, error: String(err?.message ?? err) }));
				}
			},
		},
	});
	const push = (event: string, payload: unknown) => {
		const msg = JSON.stringify({ event, payload });
		for (const ws of clients) ws.send(msg);
	};
	const prevLoc = (globalThis as any).location;
	const prevWinLoc = (globalThis as any).window?.location;
	const loc = { protocol: "http:", host: `127.0.0.1:${server.port}`, href: `http://127.0.0.1:${server.port}/` };
	(globalThis as any).location = loc;
	if ((globalThis as any).window) (globalThis as any).window.location = loc;
	try {
		await connectBackend();
		return await fn(push);
	} finally {
		drainDialogQueue();
		disconnectForTest();
		for (const ws of clients) ws.close();
		server.stop(true);
		if (prevLoc === undefined) delete (globalThis as any).location;
		else (globalThis as any).location = prevLoc;
		if ((globalThis as any).window) (globalThis as any).window.location = prevWinLoc;
	}
}

function makeFakeInput(initial = ""): HTMLInputElement & { focused: number; selected: number } {
	return {
		value: initial,
		isConnected: true,
		focused: 0,
		selected: 0,
		focus() {
			this.focused++;
		},
		select() {
			this.selected++;
		},
	} as any;
}

// ============================================================================
// 1. Pairwise Matrix #2 (generated via pairwise.py, 11 rows covering 56/56 pairs)
//    scope (all, code, docs, ticket) × openEditorsOnly × detailsOpen × viewMode × replacing
// ============================================================================

const VIEW_PAIRWISE_MATRIX: readonly {
	scope: Exclude<SearchScopeKind, "custom">;
	openEditorsOnly: boolean;
	detailsOpen: boolean;
	viewMode: "list" | "tree";
	replacing: boolean;
}[] = [
	{ scope: "docs", openEditorsOnly: true, detailsOpen: false, viewMode: "list", replacing: true },
	{ scope: "code", openEditorsOnly: false, detailsOpen: true, viewMode: "tree", replacing: false },
	{ scope: "ticket", openEditorsOnly: true, detailsOpen: true, viewMode: "tree", replacing: true },
	{ scope: "all", openEditorsOnly: true, detailsOpen: false, viewMode: "list", replacing: false },
	{ scope: "ticket", openEditorsOnly: false, detailsOpen: false, viewMode: "list", replacing: true },
	{ scope: "docs", openEditorsOnly: false, detailsOpen: true, viewMode: "tree", replacing: false },
	{ scope: "all", openEditorsOnly: false, detailsOpen: true, viewMode: "list", replacing: true },
	{ scope: "code", openEditorsOnly: true, detailsOpen: false, viewMode: "tree", replacing: true },
	{ scope: "all", openEditorsOnly: false, detailsOpen: true, viewMode: "tree", replacing: false },
	{ scope: "code", openEditorsOnly: true, detailsOpen: true, viewMode: "list", replacing: false },
	{ scope: "ticket", openEditorsOnly: false, detailsOpen: true, viewMode: "tree", replacing: false },
];

describe("Pairwise Matrix #2: View Scopes, Details, View Mode & Replace Drawer [KNOB-03][KNOB-04][KNOB-05][KNOB-08][KNOB-10][REQ-04][REQ-06][REQ-08][REQ-12][STATE-04]", () => {
	const sampleHits: SearchHit[] = [
		{ path: "/ws/app/src/DueDates/Rule.ssl", line: 12, column: 10, length: 6, text: "sToken := oldVal;" },
		{ path: "/ws/app/src/DueDates/Rule.ssl", line: 12, column: 25, length: 6, text: "sToken := oldVal; // oldVal" },
		{ path: "/ws/app/docs/specs/DueDates.md", line: 5, column: 1, length: 6, text: "oldVal reference in spec" },
		{ path: "/ws/ref/lib/Helpers.ssl", line: 3, column: 4, length: 6, text: ":DECLARE oldVal;" },
	];

	for (const [idx, row] of VIEW_PAIRWISE_MATRIX.entries()) {
		test(`row #${idx + 1}: scope=${row.scope} openOnly=${row.openEditorsOnly} details=${row.detailsOpen} view=${row.viewMode} replacing=${row.replacing}`, () => {
			// 1. Doc filter grammar activates outside "code" scope and disables in "code" scope (REQ-07/KNOB-10)
			const resolved = resolveSearchQuery({
				rawQuery: "tag:due-dates oldVal",
				regex: false,
				caseSensitive: false,
				wholeWord: false,
				scope: row.scope,
			});
			if (row.scope === "code") {
				expect(resolved.hasDocMetaFilters).toBe(false);
				expect(resolved.freeText).toBe("tag:due-dates oldVal");
			} else {
				expect(resolved.hasDocMetaFilters).toBe(true);
				expect(resolved.parsed.tags).toEqual(["due-dates"]);
				expect(resolved.freeText).toBe("oldVal");
			}

			// 2. Details drawer gates active include/exclude scope (KNOB-04 / REQ-04 / B4)
			const baseSnap: SearchScopeSnapshot = { choosing: row.detailsOpen, include: "src/**", exclude: "docs/**" };
			const editedSnap: SearchScopeSnapshot = { choosing: row.detailsOpen, include: "lib/**", exclude: "docs/**" };
			const drift = searchScopeMoved(baseSnap, editedSnap);
			if (row.detailsOpen) expect(drift).toContain("changed since the search");
			else expect(drift).toBe("");

			// 3. Multi-root filter + openEditorsOnly scoping consistency (KNOB-05 / B2)
			const openSet = new Set(["/ws/app/src/DueDates/Rule.ssl", "/ws/app/docs/specs/DueDates.md"]);
			const inc = row.detailsOpen ? (row.scope === "docs" ? "docs/**" : row.scope === "code" ? "src/**" : "") : "";
			const exc = row.detailsOpen && row.scope === "code" ? "docs/**" : "";
			const filter = createMultiRootFileFilter(inc, exc);
			const filtered = sampleHits.filter((h) => {
				if (row.openEditorsOnly && !openSet.has(h.path)) return false;
				const isRef = h.path.startsWith("/ws/ref/");
				const rel = h.path.replace(/^\/ws\/(?:app|ref)\//, "");
				const prefixed = `${isRef ? "ref" : "app"}/${rel}`;
				return filter(rel, prefixed);
			});

			// 4. List vs Tree view preserves exact hit count rollup (KNOB-08 / REQ-08)
			const lines = byLine(filtered);
			const groupsMap = new Map<string, SearchFileGroup>();
			for (const line of lines) {
				const rel = line.path.replace(/^\/ws\//, "");
				let g = groupsMap.get(line.path);
				if (!g) {
					g = { path: line.path, relPath: rel, lines: [], matchCount: 0 };
					groupsMap.set(line.path, g);
				}
				g.lines.push(line);
				g.matchCount += line.matches.length;
			}
			const groups = [...groupsMap.values()];
			const totalFromList = groups.reduce((acc, g) => acc + g.matchCount, 0);
			if (row.viewMode === "tree") {
				const tree = buildSearchTree(groups);
				const totalFromTree = tree.reduce((acc, n) => acc + (n.kind === "folder" ? n.matchCount : n.file.matchCount), 0);
				expect(totalFromTree).toBe(totalFromList);
				if (groups.some((g) => g.relPath.includes("/"))) {
					expect(collectTreeFolderKeys(tree).length).toBeGreaterThan(0);
				}
			} else {
				for (const g of groups) {
					const split = splitResultPath(g.relPath);
					expect(split.name.length).toBeGreaterThan(0);
				}
			}

			// 5. Inline replacement diff preview when Replace drawer is open (KNOB-03 / REQ-12)
			if (row.replacing) {
				const hit0 = sampleHits[0]!;
				const preview = becomesFound(hit0.text, hit0.textOffset ?? 0, hit0, "newVal", false, true);
				expect(preview).toBe("newVal");
			}
		});
	}
});

// ============================================================================
// 2. Real Search.tsx Exports, Multi-Root Scoping (B2), Scope-Drift (B4/Q6),
//    Untitled Buffers (B7), Workspace Reset/Prune (B9), RO Disclosure (Q5),
//    and Clean Tab Undoable Replace (STATE-07)
// ============================================================================

describe("Search.tsx Exports & Ratchets B2/B4/B7/B9/B10/Q1/Q2/Q5/Q6 [REQ-04][REQ-06][REQ-15][REQ-16][REQ-17][REQ-18][STATE-01][STATE-05][STATE-07][STATE-09][ERR-04][ERR-08]", () => {
	beforeEach(() => {
		setState((s) => {
			s.leftView = "explorer";
			s.project = null;
			s.workspace = {
				root: "/ws/app",
				name: "app",
				workspaceFile: "/ws/app/qa.ssl-workspace",
				folders: [
					{ path: "/ws/app", name: "app", primary: true },
					{ path: "/ws/ref", name: "ref", readOnly: true },
				],
			};
		});
		flush();
	});

	test("[STATE-07][REQ-16] replaceInModel applies multi-line edits inside a single undoable stack boundary", () => {
		const model = createFakeModel("alpha one\nalpha two alpha\nkeep line\n");
		expect(replaceInModel(model, [])).toBe(0);
		expect(model.stackMarks).toEqual([]);

		const applied = replaceInModel(model, [
			{ line: 1, column: 1, length: 5, text: "BETA" },
			{ line: 2, column: 1, length: 5, text: "BETA" },
			{ line: 2, column: 11, length: 5, text: "BETA" },
		]);
		expect(applied).toBe(3);
		expect(model.getValue()).toBe("BETA one\nBETA two BETA\nkeep line\n");
		// Exactly two pushStackElement calls sandwiching one pushEditOperations call -> 1 undo step
		expect(model.stackMarks).toEqual([0, 1]);
		expect(model.pushedOps.length).toBe(1);
	});

	test("[REQ-04][REQ-06][KNOB-03][KNOB-10][Q6] findInFolder, showReplace, focusSearch, searchFor & scope globs switch panel cleanly", () => {
		findInFolder("src/DueDates");
		flush();
		expect(snapshot(state).leftView).toBe("search");

		setState((s) => {
			s.leftView = "explorer";
		});
		flush();
		showReplace("needle");
		flush();
		expect(snapshot(state).leftView).toBe("search");

		setState((s) => {
			s.leftView = "explorer";
		});
		flush();
		focusSearch("other");
		flush();
		expect(snapshot(state).leftView).toBe("search");

		setState((s) => {
			s.leftView = "explorer";
		});
		flush();
		searchFor("exactTerm", { wholeWord: true });
		flush();
		expect(snapshot(state).leftView).toBe("search");

		expect(codeExcludeGlob()).toContain("docs/**");
		expect(codeExcludeGlob()).toContain("README.md");
		expect(codeExcludeGlob()).toContain("AGENTS.md");
		expect(docsFolderGlob()).toBe("docs/**");

		// Custom project folders propagate into codeExcludeGlob & docsFolderGlob
		setState((s) => {
			s.project = { docs: "documentation", plans: "flowcharts", schema: "db" } as any;
		});
		flush();
		expect(codeExcludeGlob()).toContain("documentation/**");
		expect(codeExcludeGlob()).toContain("flowcharts/**");
		expect(codeExcludeGlob()).toContain("db/**");
		expect(docsFolderGlob()).toBe("documentation/**");

		// folderScope resets exclude and keeps dot-prefixed folders intact
		expect(folderScope(".github/workflows")).toEqual({ include: ".github/workflows/**", exclude: "" });
		expect(folderScope("")).toEqual({ include: "", exclude: "" });
	});

	test("B4 & ERR-04 [REQ-04][KNOB-04][ERR-04] searchScopeMoved blocks Replace on include/exclude or drawer drift", () => {
		expect(
			searchScopeMoved(
				{ choosing: true, include: "src/**", exclude: "" },
				{ choosing: true, include: " src/** ", exclude: " " },
			),
		).toBe("");
		expect(
			searchScopeMoved(
				{ choosing: false, include: "src/**", exclude: "docs/**" },
				{ choosing: false, include: "other/**", exclude: "tmp/**" },
			),
		).toBe("");
		expect(
			searchScopeMoved(
				{ choosing: true, include: "src/**", exclude: "" },
				{ choosing: true, include: "docs/**", exclude: "" },
			),
		).toContain("files to include or exclude have changed");
		expect(
			searchScopeMoved(
				{ choosing: true, include: "src/**", exclude: "" },
				{ choosing: true, include: "src/**", exclude: "**/*.md" },
			),
		).toContain("files to include or exclude have changed");
		expect(
			searchScopeMoved(
				{ choosing: false, include: "src/**", exclude: "" },
				{ choosing: true, include: "src/**", exclude: "" },
			),
		).toContain("files to include or exclude have changed");
		// Query text drift also refuses Replace via searchBoxMoved
		expect(searchBoxMoved("oldQuery", "newQuery")).toContain("search box holds another text");
		expect(searchBoxMoved("same", "same")).toBe("");
	});

	test("Q5 & ERR-08 [REQ-15][REQ-18][ERR-08] formatReadOnlySkipNote formats upfront RO disclosure for prompts and QuickPick", () => {
		expect(formatReadOnlySkipNote(0)).toBe("");
		expect(formatReadOnlySkipNote(-2)).toBe("");
		expect(formatReadOnlySkipNote(1)).toBe("1 read-only file will be skipped.");
		expect(formatReadOnlySkipNote(3)).toBe("3 read-only files will be skipped.");
		expect(formatReadOnlySkipNote(1, "detail")).toBe("1 read-only file skipped");
		expect(formatReadOnlySkipNote(4, "detail")).toBe("4 read-only files skipped");

		const q = replaceQuestion({
			query: "oldVal",
			replacement: "newVal",
			caseSensitive: true,
			wholeWord: false,
			regex: false,
			matches: 5,
			files: 2,
			safeDocs: true,
		});
		const withRo = `${q} ${formatReadOnlySkipNote(2)}`;
		expect(withRo).toContain("2 read-only files will be skipped.");
		expect(withRo).toContain("match case");
		expect(withRo).toContain("local history");
		expect(withRo).toContain("Safe docs skips");
		expect(replacePreviewTitle({ query: "oldVal", replacement: "newVal", matches: 5, files: 2 })).toContain("2 files");
	});

	test("B9 & STATE-05 [REQ-18][STATE-05] pruneSearchHitsToWorkspace drops removed secondary-root hits & marks cleanly", () => {
		const hits: SearchHit[] = [
			{ path: "/ws/app/a.ssl", line: 1, column: 1, length: 3, text: "foo" },
			{ path: "/ws/ref/b.ssl", line: 2, column: 1, length: 3, text: "foo" },
		];
		const marks = { "/ws/app/a.ssl": "m1", "/ws/ref/b.ssl": "m2" };

		// All still present -> no-op
		const same = pruneSearchHitsToWorkspace(hits, marks, (p) => isInside("/ws/app", p) || isInside("/ws/ref", p));
		expect(same.pruned).toBe(false);
		expect(same.hits.length).toBe(2);

		// Secondary root removed -> /ws/ref dropped from both hits and marks
		const afterDrop = pruneSearchHitsToWorkspace(hits, marks, (p) => isInside("/ws/app", p));
		expect(afterDrop.pruned).toBe(true);
		expect(afterDrop.hits.map((h) => h.path)).toEqual(["/ws/app/a.ssl"]);
		expect(afterDrop.marks).toEqual({ "/ws/app/a.ssl": "m1" });

		// workspaceKey distinguishes standalone primary vs multi-root workspace with same primary root
		const multiKey = workspaceKey();
		setState((s) => {
			s.workspace = { root: "/ws/app", name: "app", folders: [{ path: "/ws/app", name: "app", primary: true }] };
		});
		flush();
		const singleKey = workspaceKey();
		expect(singleKey).not.toBe(multiKey);
	});

	test("B2 [REQ-06][REQ-18] multi-root relativeInWorkspace disambiguates identically named files across roots", () => {
		const primaryRel = relativeInWorkspace("/ws/app/docs/notes.md");
		const refRel = relativeInWorkspace("/ws/ref/docs/notes.md");
		expect(primaryRel).toBe("app/docs/notes.md");
		expect(refRel).toBe("ref/docs/notes.md");
		expect(primaryRel).not.toBe(refRel);

		// Scoping to ref/** includes ref/docs/notes.md and excludes app/docs/notes.md
		const filter = createMultiRootFileFilter("ref/**", "");
		expect(filter("docs/notes.md", primaryRel)).toBe(false);
		expect(filter("docs/notes.md", refRel)).toBe(true);
	});

	test("stepSearchResult returns false cleanly when no hits exist", () => {
		expect(stepSearchResult(1)).toBe(false);
		expect(stepSearchResult(-1)).toBe(false);
	});

	test("D1 [STATE-04][STATE-05][REQ-04][REQ-11] scopeRunTick and focusTick consume once across panel unmount/remount and clear on workspace reset", () => {
		const extras = searchExtras as {
			consumeFocusTick?: () => boolean;
			consumeScopeRunTick?: () => boolean;
			peekPendingTicks?: () => { focus: number; scopeRun: number };
			resetSearchState?: () => void;
			setTypedForTest?: (q: string) => void;
		};
		expect(typeof extras.consumeFocusTick, "D1: consumeFocusTick must be exported").toBe("function");
		expect(typeof extras.consumeScopeRunTick, "D1: consumeScopeRunTick must be exported").toBe("function");
		expect(typeof extras.resetSearchState, "D1: resetSearchState must be exported").toBe("function");
		expect(typeof extras.peekPendingTicks, "D1: peekPendingTicks must be exported").toBe("function");

		// Simulate typing a query, triggering Explorer -> Find in folder…, then mounting Search -> dismissing -> unmounting -> remounting
		extras.resetSearchState!();
		extras.setTypedForTest?.("DueDate");
		flush();
		findInFolder("src/DueDates");
		flush();
		expect(extras.peekPendingTicks!().scopeRun).toBeGreaterThan(0);
		expect(extras.peekPendingTicks!().focus).toBeGreaterThan(0);

		let runs = 0;
		let focuses = 0;
		const mountOnce = () => {
			let dispose!: () => void;
			createRoot((d) => {
				dispose = d;
				createEffect(
					() => extras.peekPendingTicks!().focus,
					(tick) => {
						if (!tick) return;
						if (extras.consumeFocusTick!()) focuses++;
					},
				);
				createEffect(
					() => extras.peekPendingTicks!().scopeRun,
					(tick) => {
						if (!tick) return;
						if (extras.consumeScopeRunTick!()) runs++;
					},
				);
			});
			flush();
			return dispose;
		};

		// Mount #1 (opening Search from Explorer Find in folder…): runs & focuses ONCE
		const unmount1 = mountOnce();
		expect(runs).toBe(1);
		expect(focuses).toBe(1);
		expect(extras.peekPendingTicks!()).toEqual({ focus: 0, scopeRun: 0 });
		unmount1();

		// Mount #2 (normal sidebar switch Search -> Explorer -> Search): MUST NOT re-run or wipe dismissed rows!
		const unmount2 = mountOnce();
		expect(runs).toBe(1);
		expect(focuses).toBe(1);
		unmount2();

		// Workspace switch before opening Search: resetSearchState() clears any pending ticks so Workspace B does not run stale query
		findInFolder("docs");
		flush();
		expect(extras.peekPendingTicks!().scopeRun).toBeGreaterThan(0);
		extras.resetSearchState!();
		flush();
		expect(extras.peekPendingTicks!()).toEqual({ focus: 0, scopeRun: 0 });
		const unmount3 = mountOnce();
		expect(runs).toBe(1);
		expect(focuses).toBe(1);
		unmount3();
	});

	test("D1, D2 & D3 [STATE-04][STATE-05][STATE-08][REQ-16][REQ-17][REQ-18] Search.tsx consumes ticks, guards post-replace refresh with latest===startSearchId, and uses sameWorkspace() across all async steps", () => {
		const src = readSrc("src/view/panels/Search.tsx");

		// D1: Search() effects consume focusTick and scopeRunTick, and resetSearchState zeroes both
		const resetBlock = src.slice(src.indexOf("function resetSearchState()"), src.indexOf("// --- Search query history"));
		expect(resetBlock).toContain("setFocusTick(0)");
		expect(resetBlock).toContain("setScopeRunTick(0)");
		expect(src).toContain("consumeFocusTick()");
		expect(src).toContain("consumeScopeRunTick()");

		// D2: Post-replace refresh checks latest === startSearchId before setting keepDismissedOnNextRun or calling run()
		const refreshStart = src.indexOf("if (ranReplace &&");
		expect(refreshStart).toBeGreaterThan(0);
		const refreshBlock = src.slice(refreshStart, refreshStart + 260);
		expect(refreshBlock).toContain("latest === startSearchId");
		expect(refreshBlock).toContain("sameWorkspace()");

		// D3: No bare `state.workspace?.root !== startRoot` or `state.workspace?.root === startRoot` omitting workspaceKey() inside run/executeReplace/previewReplace
		const runFn = src.slice(src.indexOf("const run = async"), src.indexOf("const scheduleSearch ="));
		const replaceAndPreview = src.slice(src.indexOf("const executeReplace = async"), src.indexOf("const summary = () =>"));
		for (const [label, body] of [
			["run", runFn],
			["executeReplace+previewReplace", replaceAndPreview],
		] as const) {
			const bareRootChecks = [...body.matchAll(/state\.workspace\?\.root\s*(?:!==|===)\s*startRoot(?![^\n]*workspaceKey\(\))/g)];
			expect(bareRootChecks.length, `D3: bare startRoot checks in ${label}`).toBe(0);
		}
		// D3 companion: previewReplace snapshots preserveCase into activePreserveCase and resets in finally
		const previewFn = src.slice(src.indexOf("const previewReplace = async"), src.indexOf("const summary = () =>"));
		expect(previewFn).toContain("activePreserveCase = keepCase");
		expect(previewFn).toContain("activePreserveCase = null");
	});
});

// ============================================================================
// 3. Keyboard, Shortcuts, Q4 & B3 Live Alt+C/W/R/P Exemption
// ============================================================================

describe("Keyboard Routing, Shortcuts & B3/Q4 [REQ-02][REQ-03][REQ-10][KNOB-01][KNOB-02][KNOB-09][KNOB-11]", () => {
	test("Q4 [KNOB-11][REQ-03] default keybindings have Ctrl+Shift+H on replace-in-files, Ctrl+Alt+I on agent-ask, both as VS Code, and F4/Shift+F4/Ctrl+Shift+F wired", () => {
		expect(DEFAULT_KEYS["ctrl+shift+f"]).toBe("search");
		expect(DEFAULT_KEYS["ctrl+shift+h"]).toBe("replace-in-files");
		expect(DEFAULT_KEYS["f4"]).toBe("search-next-match");
		expect(DEFAULT_KEYS["shift+f4"]).toBe("search-prev-match");
		expect(DEFAULT_KEYS["ctrl+alt+enter"]).toBe("open-link");

		// ADR 0064: the key VS Code opens its chat with, and no other.
		expect(Object.entries(DEFAULT_KEYS).filter(([, id]) => id === "agent-ask")).toEqual([["ctrl+alt+i", "agent-ask"]]);
		expect(COMMANDS.some((c) => c.id === "agent-ask")).toBe(true);
		expect(COMMANDS.some((c) => c.id === "replace-in-files")).toBe(true);
		const menuCommands = flattenBarEntries(MENU_BAR.flatMap((m) => m.entries))
			.filter((e): e is Extract<typeof e, { command: string }> => "command" in e)
			.map((e) => e.command);
		expect(menuCommands).toContain("replace-in-files");
		expect(menuCommands).toContain("search");
	});

	test("B3 [REQ-03][KNOB-01][KNOB-02] shouldLetSearchHandleAltKey exempts Alt+C/W/R/P inside Search while preserving Menu Bar elsewhere", () => {
		// Prove Alt+R actually collides with a Menu Bar menu ("Run")
		expect(menuForLetter("r")).toBeGreaterThanOrEqual(0);

		const allowedInSearch = new Set(["c", "w", "r", "p"]);
		for (const code of Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i))) {
			const evt = { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: code };
			expect(shouldLetSearchHandleAltKey(evt, true), `inSearch Alt+${code}`).toBe(allowedInSearch.has(code));
			expect(shouldLetSearchHandleAltKey({ ...evt, key: code.toUpperCase() }, true), `inSearch Alt+${code.toUpperCase()}`).toBe(
				allowedInSearch.has(code),
			);
			expect(shouldLetSearchHandleAltKey(evt, false), `outsideSearch Alt+${code}`).toBe(false);
		}

		// Modifiers disqualify
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, key: "r" }, true)).toBe(false);
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: true, key: "r" }, true)).toBe(false);
		expect(shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: true, shiftKey: false, key: "r" }, true)).toBe(false);
		expect(shouldLetSearchHandleAltKey({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, key: "r" }, true)).toBe(false);
	});

	test("B3 live installKeys keydown handler lets Alt+R and Ctrl+Alt+Enter pass through inside [data-panel=search]", () => {
		const hadHTMLElement = "HTMLElement" in globalThis;
		const prevHTMLElement = (globalThis as any).HTMLElement;
		const hadElement = "Element" in globalThis;
		const prevElement = (globalThis as any).Element;
		class FakeEl {
			closest(_sel: string) {
				return null;
			}
		}
		(globalThis as any).HTMLElement = FakeEl;
		(globalThis as any).Element = FakeEl;

		const beforeCount = windowListeners.get("keydown")?.size ?? 0;
		installKeys();
		const listeners = [...(windowListeners.get("keydown") ?? [])];
		expect(listeners.length).toBeGreaterThan(beforeCount);
		const handler = listeners[listeners.length - 1]!.fn;

		let openedMenuIdx: number | undefined;
		onOpenMenu((idx) => {
			openedMenuIdx = idx;
		});
		try {
			const inSearchTarget = Object.assign(new FakeEl(), {
				tagName: "INPUT",
				closest(sel: string) {
					if (sel.split(",").some((part) => part.trim() === '[data-panel="search"]')) return {};
					return null;
				},
			});
			const outsideTarget = Object.assign(new FakeEl(), {
				tagName: "DIV",
				closest() {
					return null;
				},
			});

			let prevented = false;
			let stopped = false;
			handler({
				key: "r",
				altKey: true,
				ctrlKey: false,
				metaKey: false,
				shiftKey: false,
				target: inSearchTarget,
				preventDefault() {
					prevented = true;
				},
				stopPropagation() {
					stopped = true;
				},
			});
			expect(prevented).toBe(false);
			expect(stopped).toBe(false);
			expect(openedMenuIdx).toBeUndefined();

			// Outside Search, Alt+R DOES open the Run menu (proving B3 selectively exempts only Search!)
			handler({
				key: "r",
				altKey: true,
				ctrlKey: false,
				metaKey: false,
				shiftKey: false,
				target: outsideTarget,
				preventDefault() {
					prevented = true;
				},
				stopPropagation() {
					stopped = true;
				},
			});
			expect(prevented).toBe(true);
			expect(openedMenuIdx).toBe(menuForLetter("r"));

			// Ctrl+Alt+Enter inside Search yields to Search's Replace All instead of open-link
			prevented = false;
			stopped = false;
			handler({
				key: "Enter",
				altKey: true,
				ctrlKey: true,
				metaKey: false,
				shiftKey: false,
				target: inSearchTarget,
				preventDefault() {
					prevented = true;
				},
				stopPropagation() {
					stopped = true;
				},
			});
			expect(prevented).toBe(false);
			expect(stopped).toBe(false);

			// The same in the code editor's own find box, whose Replace All says that this is its key.
			const inFindBox = Object.assign(new FakeEl(), { tagName: "TEXTAREA", closest: (sel: string) => (sel.split(",").some((part) => part.trim().endsWith(".find-widget")) ? {} : null) });
			handler({ key: "Enter", altKey: true, ctrlKey: true, metaKey: false, shiftKey: false, target: inFindBox, preventDefault: () => void (prevented = true), stopPropagation: () => void (stopped = true) });
			expect(prevented).toBe(false);
			expect(stopped).toBe(false);
		} finally {
			onOpenMenu(null);
			(globalThis as any).window.removeEventListener?.("keydown", handler);
			if (!hadHTMLElement) delete (globalThis as any).HTMLElement;
			else (globalThis as any).HTMLElement = prevHTMLElement;
			if (!hadElement) delete (globalThis as any).Element;
			else (globalThis as any).Element = prevElement;
		}
	});

	test("[REQ-10] stepResultKey wraps forward (+1) and backward (-1) cleanly", () => {
		const keys = ["/a.ssl:1", "/a.ssl:5", "/b.ssl:2"];
		expect(stepResultKey([], null, 1)).toBeNull();
		expect(stepResultKey(keys, null, 1)).toBe("/a.ssl:1");
		expect(stepResultKey(keys, null, -1)).toBe("/b.ssl:2");
		expect(stepResultKey(keys, "/a.ssl:1", 1)).toBe("/a.ssl:5");
		expect(stepResultKey(keys, "/b.ssl:2", 1)).toBe("/a.ssl:1");
		expect(stepResultKey(keys, "/a.ssl:1", -1)).toBe("/b.ssl:2");
		expect(stepResultKey(keys, "/gone.ssl:9", 1)).toBe("/a.ssl:1");
		expect(stepResultKey(keys, "/gone.ssl:9", -1)).toBe("/b.ssl:2");
	});
});

// ============================================================================
// 4. Result Presentation, Doc Filter Grammar, Synthetic Queries & Shortfalls
// ============================================================================

describe("Result Rendering, Doc Filter Grammar & Shortfalls [REQ-07][REQ-08][REQ-09][REQ-11][STATE-03][STATE-10][CTR-07]", () => {
	test("[REQ-08][CTR-07] byLine merges multi-hit lines, segments windows excerpts, and markedColumns aligns with marks", () => {
		const lines = byLine([
			{ path: "/ws/a.ssl", line: 10, column: 25, length: 3, text: "    foo bar baz foo end" },
			{ path: "/ws/a.ssl", line: 10, column: 5, length: 3, text: "    foo bar baz foo end" },
			{ path: "/ws/a.ssl", line: 10, column: 6, length: 2, text: "    foo bar baz foo end" }, // overlapping inner
			{ path: "/ws/a.ssl", line: 10, column: 10, length: 0, text: "    foo bar baz foo end" }, // zero-length
		]);
		expect(lines.length).toBe(1);
		expect(lines[0]!.matches.map((m) => m.column)).toEqual([5, 6, 10, 25]);
		expect(markedColumns(lines[0]!)).toEqual([5]); // column 25 is beyond 23-char line; 6 overlaps 5; 10 is length 0

		// Windowed excerpt with textOffset > 0 prepends ellipsis
		const windowed = segments({
			path: "/ws/wide.ssl",
			line: 2,
			text: "prefix target suffix",
			textOffset: 50,
			matches: [{ column: 58, length: 6 }],
		});
		expect(windowed[0]!.text.startsWith("…")).toBe(true);
		expect(windowed.filter((s) => s.match).map((s) => s.text)).toEqual(["target"]);
	});

	test("[REQ-08][REQ-09] splitResultPath, formatPlaceTrail & compacted buildSearchTree", () => {
		expect(splitResultPath("src/DueDates/Rule.ssl")).toEqual({ name: "Rule.ssl", dir: "src/DueDates" });
		expect(splitResultPath("README.md")).toEqual({ name: "README.md", dir: "" });
		expect(formatPlaceTrail(["Doc Title", "Section A", "Detail"], { dropRootTitle: true })).toBe("Section A › Detail");
		expect(formatPlaceTrail(["Only Title"], { dropRootTitle: true })).toBe("Only Title");
		expect(formatPlaceTrail(["Region", "ProcA"])).toBe("Region › ProcA");

		const tree = buildSearchTree([
			{ path: "/ws/a/b/c/One.ssl", relPath: "a/b/c/One.ssl", lines: [], matchCount: 3 },
			{ path: "/ws/a/b/c/Two.ssl", relPath: "a/b/c/Two.ssl", lines: [], matchCount: 2 },
			{ path: "/ws/Root.ssl", relPath: "Root.ssl", lines: [], matchCount: 1 },
		]);
		// Single-child folder chain a -> b -> c compacts into "a/b/c", sorted before top-level files
		expect(tree.length).toBe(2);
		expect(tree[0]!.kind).toBe("folder");
		if (tree[0]!.kind === "folder") {
			expect(tree[0]!.name).toBe("a/b/c");
			expect(tree[0]!.matchCount).toBe(5);
			expect(tree[0]!.fileCount).toBe(2);
		}
		expect(tree[1]!.kind).toBe("file");
		expect(collectTreeFolderKeys(tree)).toEqual(["dir:a/b/c"]);
	});

	test("[REQ-07][STATE-10] parseDocFilterTokens & resolveSearchQuery cover all token kinds and synthesize filter-only preview regex", () => {
		const parsed = parseDocFilterTokens(
			'tag:#billing status:"In Review" ticket:T-10 parent:EPIC-1 group:specs kind:spec heading:Overview task:open owner:qa https://example.com Me:sField customkey:val',
		);
		expect(parsed.tags).toEqual(["billing"]);
		expect(parsed.statuses).toEqual(["In Review"]);
		expect(parsed.tickets).toEqual(["T-10"]);
		expect(parsed.parents).toEqual(["EPIC-1"]);
		expect(parsed.groups).toEqual(["specs"]);
		expect(parsed.kinds).toEqual(["spec"]);
		expect(parsed.headings).toEqual(["Overview"]);
		expect(parsed.tasks).toEqual(["open"]);
		expect(parsed.props).toEqual([{ key: "owner", value: "qa" }]);
		// URL scheme https:// and uppercase SSL Me:sField are NEVER treated as filter tokens
		expect(parsed.text).toContain("https://example.com");
		expect(parsed.text).toContain("Me:sField");
		expect(parsed.customProps.map((c) => c.key)).toEqual(["customkey"]);

		// Filter-only query produces syntheticQuery: true so Replace is disabled cleanly (STATE-10)
		const synTag = resolveSearchQuery({ rawQuery: "tag:billing", regex: false, caseSensitive: false, wholeWord: false, scope: "all" });
		expect(synTag.syntheticQuery).toBe(true);
		expect(synTag.effectiveRegex).toBe(true);
		expect(synTag.effectiveQuery.length).toBeGreaterThan(0);

		const synTask = resolveSearchQuery({ rawQuery: "task:done", regex: false, caseSensitive: false, wholeWord: false, scope: "docs" });
		expect(synTask.syntheticQuery).toBe(true);
		expect(new RegExp(synTask.effectiveQuery).test("- [x] Verified")).toBe(true);
		expect(new RegExp(synTask.effectiveQuery).test("- [ ] Pending")).toBe(false);

		const synHeading = resolveSearchQuery({ rawQuery: "heading:*", regex: false, caseSensitive: false, wholeWord: false, scope: "docs" });
		expect(synHeading.syntheticQuery).toBe(true);
		expect(new RegExp(synHeading.effectiveQuery).test("## Summary")).toBe(true);

		// Regex mode disables doc filter parsing completely
		const regMode = resolveSearchQuery({ rawQuery: "tag:billing", regex: true, caseSensitive: false, wholeWord: false, scope: "docs" });
		expect(regMode.hasDocMetaFilters).toBe(false);
		expect(regMode.syntheticQuery).toBe(false);
		expect(regMode.effectiveQuery).toBe("tag:billing");

		// Literal whitespace query is preserved untouched
		const spaces = resolveSearchQuery({ rawQuery: "   ", regex: false, caseSensitive: false, wholeWord: false, scope: "all" });
		expect(spaces.effectiveQuery).toBe("   ");
		expect(spaces.effectiveRegex).toBe(false);
	});

	test("[STATE-03][ERR-02][ERR-03] shortfall detection, summary wording, and timedOutEmpty", () => {
		expect(searchShortfall({ hits: 10, limit: SEARCH_LIMIT, truncated: false, timedOut: false })).toBeNull();
		expect(searchShortfall({ hits: SEARCH_LIMIT, limit: SEARCH_LIMIT, truncated: false, timedOut: false })).toBe("limit");
		expect(searchShortfall({ hits: 12, limit: SEARCH_LIMIT, truncated: true, timedOut: false })).toBe("limit");
		expect(searchShortfall({ hits: 12, limit: SEARCH_LIMIT, truncated: false, timedOut: true })).toBe("time");

		expect(shortfallBlocksReplace(null, SEARCH_LIMIT)).toBe("");
		expect(shortfallBlocksReplace("limit", SEARCH_LIMIT)).toContain("2000");
		expect(shortfallBlocksReplace("time", SEARCH_LIMIT)).toContain("ran out of time");

		expect(shortfallCount(null, "12 results", 12, SEARCH_LIMIT)).toBe("12 results");
		expect(shortfallCount("limit", "2000 results", SEARCH_LIMIT, SEARCH_LIMIT)).toBe("The first 2000 results");
		expect(shortfallCount("limit", "50 results", 50, SEARCH_LIMIT)).toContain("Partial results");
		expect(shortfallCount("time", "50 results", 50, SEARCH_LIMIT)).toContain("ran out of time");
		expect(timedOutEmpty("needle", " in src/**")).toContain("Nothing found for “needle” in src/**");
	});
});

// ============================================================================
// 5. Seeded 120-Step Search UI State-Machine driving real Search.tsx exports
//    (Q2, B4, B9, STATE-01..05, STATE-09, C2-D4)
// ============================================================================

describe("Seeded Search UI State-Machine [REQ-02][REQ-04][REQ-08][REQ-10][REQ-11][REQ-15][REQ-17][REQ-18][STATE-01][STATE-02][STATE-03][STATE-04][STATE-05][STATE-09][ERR-04]", () => {
	test("seed=20261205: 120 randomized transitions drive real Search.tsx mount/unmount, exports, state.workspace pruning (B9) & stepping invariants", async () => {
		const SEED = 20261205;
		let s = SEED;
		const next = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};

		const poolFor = (query: string, roots: readonly string[]): SearchHit[] =>
			[
				{ path: "/ws/app/src/Orders.ssl", line: 3, column: 1, length: query.length, text: `${query} line3` },
				{ path: "/ws/app/src/Orders.ssl", line: 9, column: 5, length: query.length, text: `x := ${query}` },
				{ path: "/ws/app/docs/Spec.md", line: 4, column: 1, length: query.length, text: `${query} doc` },
				{ path: "/ws/ref/lib/Base.ssl", line: 2, column: 1, length: query.length, text: `${query} ref` },
			].filter((h) => roots.some((r) => isInside(r, h.path)));

		let roots = ["/ws/app", "/ws/ref"];
		let wsFile: string | undefined = "/ws/multi.ssl-workspace";
		const applyWs = () => {
			setState((st) => {
				st.workspace = {
					id: wsFile ?? roots[0]!,
					root: roots[0]!,
					name: wsFile ? "multi" : "app",
					...(wsFile ? { workspaceFile: wsFile } : {}),
					folders: roots.map((r, i) => ({
						path: r,
						name: r.endsWith("/ref") ? "ref" : "app",
						...(i === 0 ? { primary: true } : {}),
						...(r.endsWith("/ref") ? { readOnly: true } : {}),
					})),
				};
			});
			flush();
		};

		const openedPaths: string[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") {
					const q = String(args[0] ?? "");
					const found = poolFor(q, roots);
					const marks = Object.fromEntries(found.map((h) => [h.path, textMark(h.text)]));
					return { hits: found, timedOut: false, marks };
				}
				if (method === "files") return poolFor("x", roots).map((h) => h.path);
				if (method === "read") {
					const p = String(args[0] ?? "");
					openedPaths.push(p);
					if (!roots.some((r) => isInside(r, p))) throw new Error(`outside the workspace: ${p}`);
					return { path: p, text: "line1\nline2\nline3\n", mtime: 1 };
				}
				if (method === "docs") return [];
				return null;
			},
			async () => {
				resetSearchState();
				applyWs();
				const inputEl = makeFakeInput();
				let dispose: (() => void) | null = null;
				const mount = () => {
					if (dispose) return;
					createRoot((d) => {
						dispose = d;
						Search({ initialInputEl: inputEl });
					});
					flush();
				};
				const unmount = () => {
					dispose?.();
					dispose = null;
				};

				let searchedScope: SearchScopeSnapshot = { choosing: false, include: "", exclude: "" };
				let history: string[] = [];

				try {
					mount();
					for (let step = 0; step < 120; step++) {
						const op = Math.floor(next() * 10);
						if (op === 0) {
							// Run real search via searchFor()
							mount();
							const q = `tok${step % 30}`;
							searchFor(q);
							flush();
							await Bun.sleep(10);
							flush();
							searchedScope = { choosing: false, include: "", exclude: "" };
							history = [q, ...history.filter((x) => x !== q)].slice(0, 25);
							expect(history.length, `seed=${SEED} step=${step} history cap`).toBeLessThanOrEqual(25);
						} else if (op === 1) {
							// Focus Search with seed via real focusSearch()
							mount();
							focusSearch(`tok${step % 15}`);
							flush();
							await Bun.sleep(10);
							flush();
						} else if (op === 2) {
							// Open Replace drawer via real showReplace()
							mount();
							showReplace(`tok${step % 15}`);
							flush();
							await Bun.sleep(10);
							flush();
						} else if (op === 3) {
							// Real findInFolder() scopes include & clears exclude (Q6 / B4)
							const scope = folderScope(`src/mod${step % 4}`);
							findInFolder(`src/mod${step % 4}`);
							flush();
							await Bun.sleep(10);
							flush();
							if (scope.include) {
								const drift = searchScopeMoved(searchedScope, { choosing: true, include: scope.include, exclude: "" });
								if (searchedScope.include !== scope.include || !searchedScope.choosing) {
									expect(drift, `seed=${SEED} step=${step} B4 scope drift`).toContain("changed since the search");
								}
							}
							searchedScope = { choosing: true, include: scope.include, exclude: "" };
						} else if (op === 4) {
							// Real F4 / Shift+F4 stepping via stepSearchResult()
							const beforeLen = openedPaths.length;
							const stepped = stepSearchResult(next() < 0.5 ? 1 : -1);
							flush();
							if (stepped) {
								await Bun.sleep(5);
								for (const p of openedPaths.slice(beforeLen)) {
									expect(roots.some((r) => isInside(r, p)), `seed=${SEED} step=${step} stepped path inside workspace`).toBe(true);
								}
							}
						} else if (op === 5) {
							// Toggle panel mount / unmount (STATE-04) — ticks must not replay on remount (D1)
							if (dispose) unmount();
							else mount();
							expect(searchExtras.peekPendingTicks!()).toEqual({ focus: 0, scopeRun: 0 });
						} else if (op === 6) {
							// Live add / remove secondary root (B9) while mounted OR unmounted
							if (roots.includes("/ws/ref")) {
								roots = ["/ws/app"];
								applyWs();
								// Drain any loopback WS read frames already queued before /ws/ref was removed.
								await Bun.sleep(10);
								// Even if Search is unmounted, stepping must never open /ws/ref
								const beforeLen = openedPaths.length;
								stepSearchResult(1);
								await Bun.sleep(5);
								for (const p of openedPaths.slice(beforeLen)) {
									expect(isInside("/ws/ref", p), `seed=${SEED} step=${step} removed root never opened`).toBe(false);
								}
							} else {
								roots = ["/ws/app", "/ws/ref"];
								applyWs();
							}
						} else if (op === 7) {
							// Live Save Workspace As… (same roots, workspaceFile toggled) preserves active state
							wsFile = wsFile ? undefined : "/ws/multi.ssl-workspace";
							applyWs();
						} else if (op === 8) {
							// Full resetSearchState (STATE-01 / STATE-05)
							resetSearchState();
							flush();
							expect(stepSearchResult(1), `seed=${SEED} step=${step} idle step false`).toBe(false);
							expect(searchExtras.peekPendingTicks!()).toEqual({ focus: 0, scopeRun: 0 });
						} else {
							// Verify list vs tree rollup parity on current workspace pool
							const curHits = poolFor("tok", roots);
							const lines = byLine(curHits);
							const byPath = new Map<string, SearchFileGroup>();
							for (const l of lines) {
								const g = byPath.get(l.path) ?? { path: l.path, relPath: relativeInWorkspace(l.path), lines: [], matchCount: 0 };
								g.lines.push(l);
								g.matchCount += l.matches.length;
								byPath.set(l.path, g);
							}
							const groups = [...byPath.values()];
							const tree = buildSearchTree(groups);
							const listSum = groups.reduce((a, g) => a + g.matchCount, 0);
							const treeSum = tree.reduce((a, n) => a + (n.kind === "folder" ? n.matchCount : n.file.matchCount), 0);
							expect(treeSum, `seed=${SEED} step=${step} list==tree count`).toBe(listSum);
							// RO disclosure parity
							const roCount = groups.filter((g) => isPathReadOnly(g.path)).length;
							expect(Boolean(formatReadOnlySkipNote(roCount))).toBe(roCount > 0);
						}
					}
				} finally {
					unmount();
					resetSearchState();
					documents.clear();
					setState((st) => {
						st.groups = [{ tabs: [], active: null }];
						st.activeGroup = 0;
						st.messages = [];
					});
					flush();
				}
			},
		);
	});
});

// ============================================================================
// 6. Accessibility, Reduced Motion, 27-Theme WCAG AA Contrast (B12),
//    Window Isolation (CTR-02), Source Invariants (CTR-10) & Public Hygiene (CTR-12)
// ============================================================================

describe("A11y, 27-Theme WCAG AA Contrast (B12) & Architectural Contracts [CTR-02][CTR-10][CTR-11][CTR-12][STATE-02][ERR-01]", () => {
	const parseHex = (h: string): [number, number, number] => [
		parseInt(h.slice(1, 3), 16),
		parseInt(h.slice(3, 5), 16),
		parseInt(h.slice(5, 7), 16),
	];
	const toHex = ([r, g, b]: [number, number, number]) =>
		"#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
	const mix = (a: string, pct: number, b: string) => {
		const ca = parseHex(a);
		const cb = parseHex(b);
		const p = pct / 100;
		return toHex([ca[0] * p + cb[0] * (1 - p), ca[1] * p + cb[1] * (1 - p), ca[2] * p + cb[2] * (1 - p)]);
	};
	const extractMixPct = (css: string, selectorRe: RegExp, label: string): number => {
		const m = css.match(selectorRe);
		expect(m, `selector ${label} must exist in style.css`).not.toBeNull();
		const pct = m![0]!.match(/background:\s*color-mix\([^;]*?(\d+(?:\.\d+)?)%/);
		expect(pct, `color-mix % in ${label}`).not.toBeNull();
		return Number(pct![1]!);
	};

	test("B12 [CTR-11][STATE-02][ERR-01] Search ARIA roles, B10c aria-pressed chips, reduced motion, and 27-theme WCAG AA contrast (>= 4.5:1)", () => {
		const searchTsx = readSrc("src/view/panels/Search.tsx");
		const styleCss = readSrc("src/view/style.css");

		// ARIA roles & error/live semantics
		expect(searchTsx).toContain('role="search"');
		expect(searchTsx).toContain('role="tree"');
		expect(searchTsx).toContain('role="treeitem"');
		expect(searchTsx).toContain('role="alert"');
		expect(searchTsx).toContain('role="status"');
		expect(searchTsx).toContain('aria-invalid={status() === "failed" ? "true" : undefined}');
		// B10c: All 3 doc filter token chip groups expose aria-pressed
		expect((searchTsx.match(/aria-pressed=\{hasQueryToken\(/g) ?? []).length).toBeGreaterThanOrEqual(3);

		// Non-color diff cues (strikethrough + underline) and reduced-motion static bar (STATE-02)
		expect(styleCss).toMatch(/\.tree-row\.hit del\s*\{[^}]*text-decoration:\s*line-through/);
		expect(styleCss).toMatch(/\.tree-row\.hit ins\s*\{[^}]*text-decoration:\s*underline/);
		expect(styleCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.search-progress\.busy \.search-progress-bar\s*\{[^}]*animation:\s*none/);

		// Extract actual tint percentages directly from style.css so CSS regressions break this test!
		const docsChipPct = extractMixPct(styleCss, /\.docs-tag-active\s*\{[^}]*\}/, ".docs-tag-active");
		const errBannerPct = extractMixPct(styleCss, /\.search-error-banner\s*\{[^}]*\}/, ".search-error-banner");
		const delPct = extractMixPct(styleCss, /\.tree-row\.hit del\s*\{[^}]*\}/, ".tree-row.hit del");
		const insPct = extractMixPct(styleCss, /\.tree-row\.hit ins\s*\{[^}]*\}/, ".tree-row.hit ins");
		const markPct = extractMixPct(styleCss, /\.search-results \.tree-row\.hit mark\s*\{[^}]*\}/, ".search-results .tree-row.hit mark");

		const allThemes = [
			...allOklchThemes().map((t) => ({ name: t.name, ...t.studio })),
			{
				name: "Classic Dark",
				sideBg: dark.colors["sideBar.background"]!,
				accent: dark.colors["focusBorder"]!,
				error: dark.colors["editorError.foreground"]!,
				ok: dark.colors["testing.iconPassed"]!,
				fg: dark.colors["editor.foreground"]!,
				strongFg: dark.colors["tab.activeForeground"]!,
				selected: dark.colors["list.activeSelectionBackground"]!,
				buttonBg: dark.colors["button.background"]!,
				buttonFg: dark.colors["button.foreground"]!,
				inputBg: dark.colors["input.background"]!,
				inputFg: dark.colors["input.foreground"]!,
			},
			{
				name: "Classic Light",
				sideBg: light.colors["sideBar.background"]!,
				accent: light.colors["focusBorder"]!,
				error: light.colors["editorError.foreground"]!,
				ok: light.colors["testing.iconPassed"]!,
				fg: light.colors["editor.foreground"]!,
				strongFg: light.colors["tab.activeForeground"]!,
				selected: light.colors["list.activeSelectionBackground"]!,
				buttonBg: light.colors["button.background"]!,
				buttonFg: light.colors["button.foreground"]!,
				inputBg: light.colors["input.background"]!,
				inputFg: light.colors["input.foreground"]!,
			},
		];
		expect(allThemes.length).toBe(27);

		for (const t of allThemes) {
			expect(contrast(t.buttonFg, t.buttonBg), `${t.name} .search-inline-toggles button.on`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.error, errBannerPct, t.sideBg)), `${t.name} .search-error-banner`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.fg, t.selected), `${t.name} .search-count-badge`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, t.selected), `${t.name} .search-doc-tokens button.on`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.error, delPct, t.sideBg)), `${t.name} .tree-row.hit del`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.ok, insPct, t.sideBg)), `${t.name} .tree-row.hit ins`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.strongFg, mix(t.accent, markPct, t.sideBg)), `${t.name} .tree-row.hit mark`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(t.inputFg, t.inputBg), `${t.name} .search-input-box > input`).toBeGreaterThanOrEqual(TEXT);
			// B12: Classic Light previously failed at 4.33:1 with 14% tint; 10% achieves >= 4.61:1 across all 27 themes
			expect(contrast(t.accent, mix(t.accent, docsChipPct, t.sideBg)), `${t.name} .docs-tag-active`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("[CTR-02][CTR-10][B7][B10][Q1][Q2] window regex isolation and Search.tsx structural invariants stay intact", () => {
		const src = readSrc("src/view/panels/Search.tsx");

		// CTR-02: Zero user-regex execution in the browser window
		for (const forbidden of ["matchesOn(", "searchPattern(", "replaceIn(", "replaceSafeInText(", "scanTextBuffer("]) {
			expect(src, `CTR-02 forbids ${forbidden}`).not.toContain(forbidden);
		}
		// Never statically import ../commands (avoid circular view bundle)
		expect(src).not.toMatch(/import\s+[^;]*from\s+["']\.\.\/commands["']/);

		// CTR-10 + Phase 2 ratchets wired in Search.tsx
		expect(src).toContain("backend.searchScan(");
		expect(src).not.toContain("backend.search(");
		expect(src).toContain("openBatches(");
		expect(src).toContain("replaceSearched(");
		expect(src).toContain("becomesFound(");
		expect(src).toContain("replaceQuestion(");
		expect(src).toContain("backend.historyKeep(");
		expect(src).toContain("historyChanged.fire("); // B10a
		expect(src).toContain("activePreserveCase"); // B10b
		expect(src).toContain("isUntitled(at)"); // B7
		expect(src).toContain("keepDismissedOnNextRun"); // Q2
		expect(src).toContain("formatReadOnlySkipNote("); // Q5
		expect(src).toContain("searchScopeMoved("); // B4
		expect(src).toContain("pruneSearchHitsToWorkspace("); // B9
		expect(src).toContain("workspaceKey()"); // B9
		expect(src).toContain("session.scratchSymbols(");
		expect(src).not.toContain("session.ensureModel(");
		expect(src).toContain("onCleanup(() => placesSeq++)");
		expect(src).toContain("resetSearchState()");
	});

	test("[CTR-12] public repository hygiene: Search files and spec contain zero forbidden legacy or private identifiers", () => {
		const files = [
			"src/shared/searchPattern.ts",
			"src/view/panels/Search.tsx",
			"src/view/panels/searchLines.ts",
			"src/view/asyncQuery.ts",
			"docs/features/search-and-replace.md",
		];
		const forbidden = [/\bBAL\b/, /balance[_-]?demo/i, /opencode\/service\.json/i, /Bearer\s+[A-Za-z0-9._-]{16,}/];
		for (const rel of files) {
			const body = readSrc(rel);
			for (const re of forbidden) {
				expect(re.test(body), `${rel} matched forbidden pattern ${re}`).toBe(false);
			}
		}
	});
});

// ============================================================================
// 7. Cycle 2 Adversarial QA Bug Ratchets (C2-D2, C2-D3, C2-D5, C2-D6, C2-D7, C2-D8)
// ============================================================================

describe("Cycle 2 Adversarial QA Bug Ratchets — Live Solid 2.0.3 Mount, Unmounted F4, Focus, RO Diffs & Primary Ticket Scope", () => {
	test("C2-D2 [REQ-03][REQ-04][REQ-14][STATE-04][STATE-08] real Solid 2.0.3 createRoot mount of Search emits 0 TDZ / STRICT_READ_UNTRACKED / PRIMITIVE_IN_EFFECT_CALLBACK diagnostics", async () => {
		const warnings: string[] = [];
		const errors: string[] = [];
		const origWarn = console.warn;
		const origError = console.error;
		console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
		console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));

		let scanCalls = 0;
		const mdPath = "/ws/app/docs/Spec.md";
		const planPath = "/ws/app/design/Flow.plan.json";
		const sslPath = "/ws/app/src/Rule.ssl";
		const roPath = "/ws/app/nested-ro/Frozen.ssl";
		const mdText = "---\nstatus: open\n---\n\nneedle [needle](needle.md)\n";
		const planText = '{\n  "version": 1,\n  "title": "needle",\n  "groups": [],\n  "nodes": [],\n  "edges": []\n}\n';

		try {
			await withMockBackendWs(
				(method, args) => {
					if (method === "searchScan") {
						scanCalls++;
						const hits: SearchHit[] = [
							{ path: mdPath, line: 5, column: 1, length: 6, text: "needle [needle](needle.md)" },
							{ path: planPath, line: 3, column: 13, length: 6, text: '  "title": "needle",' },
							{ path: sslPath, line: 1, column: 1, length: 6, text: "needle := 1;" },
							{ path: roPath, line: 1, column: 1, length: 6, text: "needle := 2;" },
						];
						return {
							hits,
							timedOut: false,
							marks: {
								[mdPath]: textMark(mdText),
								[planPath]: textMark(planText),
								[sslPath]: textMark("needle := 1;\n"),
								[roPath]: textMark("needle := 2;\n"),
							},
						};
					}
					if (method === "read") {
						const p = String(args[0] ?? "");
						if (p === mdPath) return { path: p, text: mdText, mtime: 1 };
						if (p === planPath) return { path: p, text: planText, mtime: 1 };
						return { path: p, text: "needle := 1;\n", mtime: 1 };
					}
					if (method === "files") return [mdPath, planPath, sslPath, roPath];
					return null;
				},
				async () => {
					resetSearchState();
					setState((s) => {
						s.workspace = null;
					});
					flush();

					const inputEl = makeFakeInput();
					let dispose!: () => void;
					createRoot((d) => {
						dispose = d;
						Search({ initialInputEl: inputEl });
					});
					flush();

					// Open multi-root workspace with nested read-only child
					setState((s) => {
						s.workspace = {
							id: "/ws/app",
							root: "/ws/app",
							name: "app (Workspace)",
							folders: [
								{ path: "/ws/app", name: "app", primary: true },
								{ path: "/ws/app/nested-ro", name: "NestedRO", readOnly: true },
							],
						};
					});
					flush();

					// Trigger focusSearch, showReplace (activates safeDocInfo & places on .md/.plan.json/.ssl), and findInFolder
					focusSearch();
					flush();
					showReplace("needle");
					flush();
					await Bun.sleep(25);
					flush();
					expect(scanCalls).toBeGreaterThanOrEqual(1);

					const callsBeforeFind = scanCalls;
					findInFolder("src");
					flush();
					await Bun.sleep(25);
					flush();
					expect(scanCalls).toBe(callsBeforeFind + 1);

					// D1 on REAL Search() mount: unmount & remount must NOT re-trigger searchScan
					const callsBeforeRemount = scanCalls;
					dispose();
					createRoot((d) => {
						dispose = d;
						Search({ initialInputEl: inputEl });
					});
					flush();
					await Bun.sleep(20);
					flush();
					expect(scanCalls).toBe(callsBeforeRemount);

					// Save Workspace As… (workspace key changes while sharing roots) must preserve hits & query
					setState((s) => {
						s.workspace = {
							id: "/ws/app/saved.ssl-workspace",
							root: "/ws/app",
							name: "saved",
							workspaceFile: "/ws/app/saved.ssl-workspace",
							folders: [
								{ path: "/ws/app", name: "app", primary: true },
								{ path: "/ws/app/nested-ro", name: "NestedRO", readOnly: true },
							],
						};
					});
					flush();
					expect(searchExtras.peekSearchStateForTest?.().hits.length ?? 1).toBeGreaterThan(0);

					// Remove secondary folder in place
					setState((s) => {
						s.workspace = {
							id: "/ws/app/saved.ssl-workspace",
							root: "/ws/app",
							name: "saved",
							workspaceFile: "/ws/app/saved.ssl-workspace",
							folders: [{ path: "/ws/app", name: "app", primary: true }],
						};
					});
					flush();
					dispose();
				},
			);
		} finally {
			console.warn = origWarn;
			console.error = origError;
			resetSearchState();
		}

		const badSolid = [...warnings, ...errors].filter((m) =>
			/STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|ON_FLUSH_IN_OWNED_SCOPE|ReferenceError|Cannot access/i.test(m),
		);
		expect(badSolid).toEqual([]);
	});

	test("C2-D3 [REQ-10][REQ-18][STATE-05] unmounted stepSearchResult (F4) prunes removed-folder hits instead of calling openFile on them", async () => {
		const readCalls: string[] = [];
		let roots = ["/ws/app", "/ws/sec"];
		await withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") {
					return {
						hits: [
							{ path: "/ws/app/keep.ssl", line: 1, column: 1, length: 6, text: "needle := 1;" },
							{ path: "/ws/sec/removed.ssl", line: 1, column: 1, length: 6, text: "needle := 2;" },
						],
						timedOut: false,
						marks: {
							"/ws/app/keep.ssl": textMark("needle := 1;\n"),
							"/ws/sec/removed.ssl": textMark("needle := 2;\n"),
						},
					};
				}
				if (method === "read") {
					const p = String(args[0] ?? "");
					readCalls.push(p);
					if (!roots.some((r) => isInside(r, p))) throw new Error(`outside the workspace: ${p}`);
					return { path: p, text: "needle := 1;\n", mtime: 1 };
				}
				if (method === "files") return ["/ws/app/keep.ssl", "/ws/sec/removed.ssl"];
				return null;
			},
			async () => {
				resetSearchState();
				setState((s) => {
					s.messages = [];
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app (Workspace)",
						folders: [
							{ path: "/ws/app", name: "app", primary: true },
							{ path: "/ws/sec", name: "sec" },
						],
					};
				});
				flush();

				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					Search({ initialInputEl: makeFakeInput() });
				});
				flush();

				showReplace("needle");
				flush();
				await Bun.sleep(25);
				flush();

				// Unmount Search (e.g., switched sidebar to Explorer), then remove secondary folder /ws/sec
				dispose();
				roots = ["/ws/app"];
				setState((s) => {
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app",
						folders: [{ path: "/ws/app", name: "app", primary: true }],
					};
				});
				flush();

				// Step twice with F4: both steps must land on /ws/app/keep.ssl and NEVER attempt to read /ws/sec/removed.ssl
				readCalls.length = 0;
				expect(stepSearchResult(1)).toBe(true);
				expect(stepSearchResult(1)).toBe(true);
				await Bun.sleep(25);
				flush();

				expect(readCalls).not.toContain("/ws/sec/removed.ssl");
				expect(readCalls).toContain("/ws/app/keep.ssl");
				expect(snapshot(state).messages.some((m) => /outside the workspace/i.test(m.text))).toBe(false);
				resetSearchState();
			},
		);
	});

	test("C2-D5 [REQ-03][KNOB-01][KNOB-02] onSearchShortcut handles Alt+C/W/R/P and Ctrl+Alt+Enter across header title bar, form, status bar, and results", () => {
		const src = readSrc("src/view/panels/Search.tsx");
		const panelStart = src.indexOf('<div class="panel-body" data-panel="search">');
		expect(panelStart).toBeGreaterThan(0);
		const panelJsx = src.slice(panelStart);
		// Every focusable region inside [data-panel="search"] routes through onSearchShortcut
		expect(panelJsx).toMatch(/<div class="panel-title"[^>]*onKeyDown=\{\(e\)\s*=>\s*void onSearchShortcut\(e\)\}/);
		expect(panelJsx).toMatch(/<div class="search-status-bar"[^>]*onKeyDown=\{\(e\)\s*=>\s*void onSearchShortcut\(e\)\}/);
		expect(panelJsx).toContain("if (onSearchShortcut(e)) return;");
		expect(panelJsx).toMatch(/<div class="search-results-wrap"[^>]*onKeyDown=\{\(e\)\s*=>\s*void onSearchShortcut\(e\)\}/);
	});

	test("C2-D6 [REQ-11][CTR-11] Rows restores focus to the list container when deleting the last visible row instead of dropping focus to document.body", () => {
		const shouldRestoreFocus = (rowMoves as Record<string, any>).shouldRestoreFocus as
			| ((listCount: number, dropped: boolean, activeIsList: boolean) => boolean)
			| undefined;
		expect(typeof shouldRestoreFocus, "C2-D6: rowMoves.shouldRestoreFocus must be exported").toBe("function");
		// Last row deleted (listCount === 0, dropped === true) MUST restore focus to container so focus never drops to document.body!
		expect(shouldRestoreFocus!(0, true, false)).toBe(true);
		// Empty list without dropped focus does not steal focus
		expect(shouldRestoreFocus!(0, false, false)).toBe(false);
		expect(shouldRestoreFocus!(0, false, true)).toBe(false);
		// Non-empty list restores both when dropped and when container already holds focus
		expect(shouldRestoreFocus!(2, true, false)).toBe(true);
		expect(shouldRestoreFocus!(2, false, true)).toBe(true);
		expect(shouldRestoreFocus!(2, false, false)).toBe(false);

		const rowsSrc = readSrc("src/view/panels/Rows.tsx");
		expect(rowsSrc).toContain("shouldRestoreFocus(list.length, dropped, active === el)");
		expect(rowsSrc).not.toContain("if (list.length && (dropped || active === el)) restore(list);");
	});

	test("C2-D7 [REQ-12][REQ-18][ERR-08] locked sibling and nested Read-Only rows suppress inline <del>/<ins> replace diff previews", () => {
		const canPreviewReplaceLine = (searchLinesMod as Record<string, any>).canPreviewReplaceLine as
			| ((p: { replacing: boolean; syntheticQuery?: boolean; readOnly: boolean; textOffset?: number; textLength: number; lineWindow: number }) => boolean)
			| undefined;
		expect(typeof canPreviewReplaceLine, "C2-D7: searchLines.canPreviewReplaceLine must be exported").toBe("function");

		// Writable row with Replace open -> shows inline diff
		expect(
			canPreviewReplaceLine!({
				replacing: true,
				syntheticQuery: false,
				readOnly: false,
				textOffset: 0,
				textLength: 40,
				lineWindow: SEARCH_LINE_WINDOW,
			}),
		).toBe(true);
		// Read-only row -> suppressed (falls back to <mark>)
		expect(
			canPreviewReplaceLine!({
				replacing: true,
				syntheticQuery: false,
				readOnly: true,
				textOffset: 0,
				textLength: 40,
				lineWindow: SEARCH_LINE_WINDOW,
			}),
		).toBe(false);
		// Synthetic query / truncated / Replace closed -> suppressed
		expect(
			canPreviewReplaceLine!({
				replacing: true,
				syntheticQuery: true,
				readOnly: false,
				textOffset: 0,
				textLength: 40,
				lineWindow: SEARCH_LINE_WINDOW,
			}),
		).toBe(false);
		expect(
			canPreviewReplaceLine!({
				replacing: true,
				syntheticQuery: false,
				readOnly: false,
				textOffset: 0,
				textLength: SEARCH_LINE_WINDOW,
				lineWindow: SEARCH_LINE_WINDOW,
			}),
		).toBe(false);

		// Verify nested RO & RO-parent fail-closed semantics with isPathReadOnly
		setState((s) => {
			s.workspace = {
				id: "/ws/app",
				root: "/ws/app",
				name: "app",
				folders: [
					{ path: "/ws/app", name: "App", primary: true },
					{ path: "/ws/app/nested-ro", name: "NestedRO", readOnly: true },
					{ path: "/ws/ref", name: "RefLib", readOnly: true },
					{ path: "/ws/ref/child", name: "ChildInRo", readOnly: false },
				],
			};
		});
		flush();
		expect(isPathReadOnly("/ws/app/src/Rule.ssl")).toBe(false);
		expect(isPathReadOnly("/ws/app/nested-ro/Frozen.ssl")).toBe(true);
		expect(isPathReadOnly("/ws/ref/Shared.ssl")).toBe(true);
		expect(isPathReadOnly("/ws/ref/child/Inside.ssl")).toBe(true);

		const searchSrc = readSrc("src/view/panels/Search.tsx");
		expect(searchSrc).toContain("canPreviewReplaceLine(");
		expect(searchSrc).toContain("if (searched().syntheticQuery || isPathReadOnly(line.path)) return new Map<number, string>();");
	});

	test("C2-D8 [REQ-06][REQ-18][STATE-05] live Primary folder promotion clears stale ticketScopeKey instead of leaving an orphaned ticket chip", () => {
		expect(typeof searchExtras.setTicketScopeForTest, "C2-D8: setTicketScopeForTest must be exported").toBe("function");
		expect(typeof searchExtras.peekSearchStateForTest, "C2-D8: peekSearchStateForTest must be exported").toBe("function");

		resetSearchState();
		setState((s) => {
			s.workspace = {
				id: "/ws/multi.ssl-workspace",
				root: "/ws/a",
				name: "multi",
				workspaceFile: "/ws/multi.ssl-workspace",
				folders: [
					{ path: "/ws/a", name: "FolderA", primary: true },
					{ path: "/ws/b", name: "FolderB" },
				],
			};
		});
		flush();

		let dispose!: () => void;
		createRoot((d) => {
			dispose = d;
			Search({ initialInputEl: makeFakeInput() });
		});
		flush();

		try {
			// Activate ticket scope on FolderA (Primary)
			searchExtras.setTicketScopeForTest!("T-10");
			flush();
			expect(searchExtras.peekSearchStateForTest!().ticketScopeKey).toBe("T-10");

			// Promote FolderB to Primary live (workspaceKey stays /ws/multi.ssl-workspace; roots overlap)
			setState((s) => {
				s.workspace = {
					id: "/ws/multi.ssl-workspace",
					root: "/ws/b",
					name: "multi",
					workspaceFile: "/ws/multi.ssl-workspace",
					folders: [
						{ path: "/ws/a", name: "FolderA" },
						{ path: "/ws/b", name: "FolderB", primary: true },
					],
				};
			});
			flush();
			expect(searchExtras.peekSearchStateForTest!().ticketScopeKey).toBeNull();

			// Also verify unmounted Primary promotion clears stale ticketScopeKey on remount
			searchExtras.setTicketScopeForTest!("T-20");
			flush();
			dispose();
			setState((s) => {
				s.workspace = {
					id: "/ws/multi.ssl-workspace",
					root: "/ws/a",
					name: "multi",
					workspaceFile: "/ws/multi.ssl-workspace",
					folders: [
						{ path: "/ws/a", name: "FolderA", primary: true },
						{ path: "/ws/b", name: "FolderB" },
					],
				};
			});
			flush();
			createRoot((d) => {
				dispose = d;
				Search({ initialInputEl: makeFakeInput() });
			});
			flush();
			expect(searchExtras.peekSearchStateForTest!().ticketScopeKey).toBeNull();
		} finally {
			dispose();
			resetSearchState();
		}
	});

	test("C2-P2-D1 [REQ-03][REQ-11][CTR-11] unmounting or disabling a focused transient Search control recovers focus to #search-input instead of dropping to document.body", async () => {
		const shouldRecoverSearchFocus = (searchLinesMod as Record<string, any>).shouldRecoverSearchFocus as
			| ((p: { wasInSearch: boolean; prevConnected: boolean; activeIsBodyOrNull: boolean; inputConnected: boolean }) => boolean)
			| undefined;
		expect(typeof shouldRecoverSearchFocus, "C2-P2-D1: searchLines.shouldRecoverSearchFocus must be exported").toBe("function");

		// Unmounted transient button (Restore N / Clear filters / scope chip) dropped focus to document.body -> recover!
		expect(shouldRecoverSearchFocus!({ wasInSearch: true, prevConnected: false, activeIsBodyOrNull: true, inputConnected: true })).toBe(true);
		// Newly disabled button inside Search dropped focus to document.body -> recover!
		expect(shouldRecoverSearchFocus!({ wasInSearch: true, prevConnected: true, activeIsBodyOrNull: true, inputConnected: true })).toBe(true);
		// Control kept focus (e.g. Refresh button still focused) -> do NOT steal focus!
		expect(shouldRecoverSearchFocus!({ wasInSearch: true, prevConnected: true, activeIsBodyOrNull: false, inputConnected: true })).toBe(false);
		// Another control/modal/editor took focus -> do NOT hijack!
		expect(shouldRecoverSearchFocus!({ wasInSearch: true, prevConnected: false, activeIsBodyOrNull: false, inputConnected: true })).toBe(false);
		// Focus was outside Search or input is disconnected -> do NOT touch focus!
		expect(shouldRecoverSearchFocus!({ wasInSearch: false, prevConnected: false, activeIsBodyOrNull: true, inputConnected: true })).toBe(false);
		expect(shouldRecoverSearchFocus!({ wasInSearch: true, prevConnected: false, activeIsBodyOrNull: true, inputConnected: false })).toBe(false);

		// Verify Search.tsx wires keepFocusInSearch via onFlush across transient-control actions
		const searchSrc = readSrc("src/view/panels/Search.tsx");
		expect(searchSrc).toContain("shouldRecoverSearchFocus(");
		expect(searchSrc).toContain("keepFocusInSearch(");
		for (const fnSig of [
			"const flip =",
			"const restoreDismissed =",
			"const clearAllFilters =",
			"const applyScope =",
			"const applyTicketScope =",
			"const toggleOpenEditorsOnly =",
			"const toggleUseExcludes =",
			"const toggleDetails =",
			"const toggleQueryToken =",
		]) {
			const idx = searchSrc.indexOf(fnSig);
			expect(idx, `${fnSig} must exist in Search.tsx`).toBeGreaterThan(0);
			const end = searchSrc.indexOf("\n\t};", idx);
			expect(end, `${fnSig} end must exist in Search.tsx`).toBeGreaterThan(idx);
			expect(searchSrc.slice(idx, end), `${fnSig} must call keepFocusInSearch`).toContain("keepFocusInSearch(");
		}

		// Live Solid 2.0.3 onFlush verification: recoverSearchFocus moves focus to inputEl when a transient button unmounts/disables to document.body,
		// leaves focus alone when a connected button (like Refresh) keeps focus, and emits 0 Solid diagnostics.
		const recoverSearchFocus = searchExtras.recoverSearchFocus as
			| ((prev: Element | null, targetInput: HTMLInputElement | null | undefined) => void)
			| undefined;
		expect(typeof recoverSearchFocus, "C2-P2-D1: Search.tsx must export recoverSearchFocus").toBe("function");

		const warnings: string[] = [];
		const origWarn = console.warn;
		console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
		const prevActive = (globalThis as any).document.activeElement;
		try {
			const inputEl = makeFakeInput("needle");
			const transientBtn = {
				isConnected: true,
				closest(sel: string) {
					return sel === '[data-panel="search"]' ? {} : null;
				},
			} as any;

			// Case 1: Restore N unmounts during flush -> activeElement drops to document.body -> inputEl receives focus
			(globalThis as any).document.activeElement = transientBtn;
			recoverSearchFocus!(transientBtn, inputEl);
			transientBtn.isConnected = false;
			(globalThis as any).document.activeElement = (globalThis as any).document.body;
			flush();
			await Promise.resolve();
			await Promise.resolve();
			expect(inputEl.focused).toBe(1);

			// Case 2: Refresh stays connected & focused -> inputEl must NOT steal focus
			const refreshBtn = {
				isConnected: true,
				closest(sel: string) {
					return sel === '[data-panel="search"]' ? {} : null;
				},
			} as any;
			(globalThis as any).document.activeElement = refreshBtn;
			recoverSearchFocus!(refreshBtn, inputEl);
			flush();
			await Promise.resolve();
			await Promise.resolve();
			expect(inputEl.focused).toBe(1);

			// Case 3: Modal/editor took focus after button unmounted -> inputEl must NOT hijack focus
			const modalBtn = { isConnected: true, closest: () => null } as any;
			const chipBtn = {
				isConnected: true,
				closest(sel: string) {
					return sel === '[data-panel="search"]' ? {} : null;
				},
			} as any;
			(globalThis as any).document.activeElement = chipBtn;
			recoverSearchFocus!(chipBtn, inputEl);
			chipBtn.isConnected = false;
			(globalThis as any).document.activeElement = modalBtn;
			flush();
			await Promise.resolve();
			await Promise.resolve();
			expect(inputEl.focused).toBe(1);
		} finally {
			(globalThis as any).document.activeElement = prevActive;
			console.warn = origWarn;
		}

		const badSolid = warnings.filter((m) => /STRICT_READ_UNTRACKED|PRIMITIVE_IN_EFFECT_CALLBACK|ON_FLUSH_IN_OWNED_SCOPE/i.test(m));
		expect(badSolid).toEqual([]);
	});

	test("C2-P3-D1 & C2-P4-D1 [REQ-03][REQ-11][REQ-17][CTR-11] all hover row action buttons prevent mousedown focus steal and recover non-[data-row] focus across Dismiss & inline Replace without breaking Rows keyboard Delete handoff", () => {
		const searchSrc = readSrc("src/view/panels/Search.tsx");
		// Every hover action button (.search-row-act, covering hit/file/folder Dismiss and hit/file Replace) must suppress mousedown focus steal
		const actButtons = [...searchSrc.matchAll(/<button\b(?:(?!<\/button>)[\s\S])*?class="(?:search-dismiss )?search-row-act"(?:(?!<\/button>)[\s\S])*?<\/button>/g)];
		expect(actButtons.length).toBe(5);
		for (const [idx, m] of actButtons.entries()) {
			expect(m[0], `hover action button #${idx + 1} must prevent mousedown focus steal`).toContain("onMouseDown={(e) => e.preventDefault()}");
		}
		// Programmatic/assistive focus on any button.search-row-act (or newly disabled header button) recovers via keepRowActionFocus
		// across all 5 row-action handlers without intercepting [data-row] keyboard Delete handoff to Rows.tsx.
		for (const fnSig of ["const dismissFile =", "const dismissFiles =", "const dismissLine =", "const replaceInFile =", "const replaceInLine ="]) {
			const idx = searchSrc.indexOf(fnSig);
			expect(idx, `${fnSig} must exist`).toBeGreaterThan(0);
			const end = searchSrc.indexOf("\n\t};", idx);
			expect(end, `${fnSig} end must exist`).toBeGreaterThan(idx);
			expect(searchSrc.slice(idx, end), `${fnSig} must call keepRowActionFocus`).toContain("keepRowActionFocus(");
		}
		expect(searchSrc).toContain('if (prev && !prev.matches?.("[data-row]")) keepFocusInSearch(prev);');
	});
});

// ============================================================================
// 8. Cycle 3 Adversarial QA View Ratchets (C3-D1, C3-D2, C3-D3, C3-D4, C3-D8, C3-D9)
// ============================================================================

describe("Cycle 3 Adversarial QA View Ratchets [REQ-03][REQ-06][REQ-15][REQ-16][REQ-18][KNOB-01][KNOB-02][KNOB-05][KNOB-11][CTR-04][CTR-11][STATE-05][STATE-08][STATE-09][ERR-08]", () => {
	test("C3-D1 [STATE-05][STATE-08] resetSearchState clears queued searchFor request so stale queries never fire in the next workspace", async () => {
		let scanCalls = 0;
		await withMockBackendWs(
			(method) => {
				if (method === "searchScan") {
					scanCalls++;
					return { hits: [], timedOut: false, marks: {} };
				}
				if (method === "files") return [];
				return null;
			},
			async () => {
				resetSearchState();
				setState((s) => {
					s.workspace = {
						id: "/ws/next",
						root: "/ws/next",
						name: "next",
						folders: [{ path: "/ws/next", name: "next", primary: true }],
					};
				});
				flush();

				// Queue a search request BEFORE Search mounts, then simulate a full workspace reset
				searchFor("stale-prev-workspace-query");
				resetSearchState();

				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					Search({ initialInputEl: makeFakeInput() });
				});
				flush();
				await Bun.sleep(25);
				flush();
				dispose();

				expect(scanCalls).toBe(0);
				expect(searchExtras.peekSearchStateForTest().asked).toBe("");
			},
		);
	});

	test("C3-D1 & C3-D9 [STATE-05][STATE-08][STATE-09][REQ-15][REQ-16] same-Primary workspace reset aborts in-flight executeReplace without post-reset mutations or clobbering new workspace replaceBusy lock", async () => {
		const fileA = "/ws/app/a.ssl";
		const fileText = "needle := 1;\n";
		const replaceCalls: { id: number; resolve: (v: any) => void }[] = [];
		let callSeq = 0;

		await withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") {
					return {
						hits: [{ path: fileA, line: 1, column: 1, length: 6, text: "needle := 1;" }],
						timedOut: false,
						marks: { [fileA]: textMark(fileText) },
					};
				}
				if (method === "replace") {
					const id = ++callSeq;
					return new Promise((resolve) => {
						replaceCalls.push({ id, resolve });
					});
				}
				if (method === "read") return { path: String(args[0] ?? ""), text: fileText, mtime: 1 };
				if (method === "files") return [fileA];
				if (method === "project") return null;
				if (method === "themes") return [];
				if (method === "unsavedList") return [];
				if (method === "unsavedCount") return undefined;
				if (method === "lspState") return { state: "stopped" };
				return null;
			},
			async (push) => {
				resetSearchState();
				setState((s) => {
					s.messages = [];
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app (Workspace)",
						folders: [
							{ path: "/ws/app", name: "app", primary: true },
							{ path: "/ws/sec1", name: "sec1" },
						],
					};
				});
				flush();

				let hooks: any = null;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					(Search as any)({
						initialInputEl: makeFakeInput(),
						onTestHooks: (h: any) => {
							hooks = h;
						},
					});
				});
				flush();
				expect(hooks, "Search must expose onTestHooks for live behavioral replace/preview tests").toBeTruthy();

				showReplace("needle");
				flush();
				await Bun.sleep(25);
				flush();
				hooks.setReplacement("fixed");

				// Start Replace #1 via live confirmation modal
				const rep1 = hooks.replaceAll();
				flush();
				const overlay1 = currentDialogOverlay();
				expect(overlay1?.kind).toBe("dialog");
				finishDialogOverlay(overlay1!, { button: "Replace", value: "" });
				await Bun.sleep(20);
				expect(replaceCalls.length).toBe(1);

				// Trigger a SAME-PRIMARY full workspace reset (root & workspaceKey remain identical, epoch bumps!)
				const epochBefore = workspaceResetEpoch();
				push("workspaceChanged", {
					reason: "reset",
					workspace: {
						id: "/ws/app",
						root: "/ws/app",
						name: "app (Workspace)",
						folders: [
							{ path: "/ws/app", name: "app", primary: true },
							{ path: "/ws/sec2", name: "sec2" },
						],
					},
				});
				await Bun.sleep(30);
				flush();
				expect(workspaceResetEpoch()).toBeGreaterThan(epochBefore);

				// Start Search + Replace #2 in the NEW workspace while Replace #1 is still in-flight
				setState((s) => {
					s.messages = [];
				});
				showReplace("needle");
				flush();
				await Bun.sleep(25);
				flush();
				hooks.setReplacement("fixed2");
				const rep2 = hooks.replaceAll();
				flush();
				const overlay2 = currentDialogOverlay();
				expect(overlay2?.kind).toBe("dialog");
				finishDialogOverlay(overlay2!, { button: "Replace", value: "" });
				await Bun.sleep(20);
				expect(replaceCalls.length).toBe(2);

				// Now settle abandoned Replace #1: it must NOT notify, NOT refresh, and NOT unlock Replace #2!
				replaceCalls[0]!.resolve([{ path: fileA, count: 1 }]);
				await rep1;
				await Bun.sleep(20);
				flush();
				expect(snapshot(state).messages.some((m) => /Replaced 1 match/.test(m.text))).toBe(false);

				// Because Replace #2 is still locked, attempting a 3rd replace must be blocked (no 3rd dialog!)
				void hooks.replaceAll();
				flush();
				expect(currentDialogOverlay()).toBeNull();

				// Finish Replace #2 cleanly
				replaceCalls[1]!.resolve([{ path: fileA, count: 1 }]);
				await rep2;
				await Bun.sleep(20);
				flush();
				expect(snapshot(state).messages.some((m) => /Replaced 1 match/.test(m.text))).toBe(true);

				dispose();
				resetSearchState();
			},
		);
	});

	test("C3-D2 & C3-D9 [ERR-08][REQ-15][REQ-16][REQ-18] live executeReplace re-checks Read-Only status after confirmation modal before editing a dirty open Monaco tab", async () => {
		const dirtyPath = "/ws/app/Dirty.ssl";
		const dirtyText = "needle := 1;\n";

		await withMockBackendWs(
			(method) => {
				if (method === "searchScan") {
					return {
						hits: [{ path: dirtyPath, line: 1, column: 1, length: 6, text: "needle := 1;" }],
						timedOut: false,
						marks: { [dirtyPath]: textMark(dirtyText) },
					};
				}
				if (method === "files") return [dirtyPath];
				return null;
			},
			async () => {
				resetSearchState();
				const model = createFakeModel(dirtyText, "ssl", makeUri("file", dirtyPath));
				documents.set(dirtyPath, {
					path: dirtyPath,
					model,
					savedVersion: 0,
					savedText: "orig := 0;\n",
					mtime: 1,
				});
				setState((s) => {
					s.messages = [];
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app",
						folders: [{ path: "/ws/app", name: "app", primary: true, readOnly: false }],
					};
					s.groups = [{ tabs: [dirtyPath], active: dirtyPath }];
					s.dirty = { [dirtyPath]: true };
				});
				flush();

				let hooks: any = null;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					(Search as any)({
						initialInputEl: makeFakeInput(),
						onTestHooks: (h: any) => {
							hooks = h;
						},
					});
				});
				flush();

				showReplace("needle");
				flush();
				await Bun.sleep(25);
				flush();
				hooks.setReplacement("mutated");

				// Open Replace confirmation modal while folder is writable
				const rep = hooks.replaceAll();
				flush();
				const overlay = currentDialogOverlay();
				expect(overlay?.kind).toBe("dialog");

				// Toggle folder Read-Only WHILE confirmation dialog is open!
				setState((s) => {
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app",
						folders: [{ path: "/ws/app", name: "app", primary: true, readOnly: true }],
					};
				});
				flush();

				finishDialogOverlay(overlay!, { button: "Replace", value: "" });
				await rep;
				await Bun.sleep(20);
				flush();

				// Dirty model MUST remain completely untouched and RO skip disclosed!
				expect(model.getValue()).toBe(dirtyText);
				expect(model.pushedOps.length).toBe(0);
				expect(snapshot(state).messages.some((m) => /read-only/i.test(m.text))).toBe(true);

				documents.delete(dirtyPath);
				model.dispose();
				dispose();
				resetSearchState();
			},
		);
	});

	test("[REQ-16] a replace in an open file keeps the file in History first, and leaves it alone when that cannot be done", async () => {
		const path = "/ws/app/Open.ssl";
		const text = "needle := 1;\n";
		let keepFails = true;
		const calls: string[] = [];
		await withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") return { hits: [{ path, line: 1, column: 1, length: 6, text: "needle := 1;" }], timedOut: false, marks: { [path]: textMark(text) } };
				if (method === "files") return [path];
				if (method === "read") return { path, text, mtime: 1 };
				if (method === "historyKeep") {
					calls.push("keep");
					if (keepFails) throw new Error("history is full");
				}
				if (method === "write") {
					calls.push(`write ${args[1]}`);
					return { mtime: 2 };
				}
				return null;
			},
			async () => {
				resetSearchState();
				const model = createFakeModel(text, "ssl", makeUri("file", path));
				documents.set(path, { path, model: model as any, savedVersion: model.getAlternativeVersionId(), savedText: text, mtime: 1 });
				setState((s) => {
					s.messages = [];
					s.workspace = { id: "/ws/app", root: "/ws/app", name: "app", folders: [{ path: "/ws/app", name: "app", primary: true, readOnly: false }] };
					s.groups = [{ tabs: [path], active: path }];
					s.dirty = {};
				});
				flush();
				let hooks: any = null;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					(Search as any)({ initialInputEl: makeFakeInput(), onTestHooks: (h: any) => (hooks = h) });
				});
				flush();
				const replace = async () => {
					showReplace("needle");
					flush();
					await Bun.sleep(25);
					flush();
					hooks.setReplacement("thread");
					const run = hooks.replaceAll();
					flush();
					finishDialogOverlay(currentDialogOverlay()!, { button: "Replace", value: "" });
					await run;
					await Bun.sleep(20);
					flush();
				};
				try {
					await replace();
					expect(model.getValue()).toBe(text);
					expect(calls).toEqual(["keep"]);
					expect(snapshot(state).messages.some((m) => m.text.includes("its copy for local history was not made"))).toBe(true);

					keepFails = false;
					await replace();
					expect(model.getValue()).toBe("thread := 1;\n");
					expect(calls).toEqual(["keep", "keep", "write thread := 1;\n"]);
				} finally {
					documents.delete(path);
					model.dispose();
					dispose();
					resetSearchState();
				}
			},
		);
	});

	test("C3-D3 [REQ-16][CTR-04] peer historyChanged WebSocket event triggers local historyChanged listeners", async () => {
		const seen: string[] = [];
		const off = historyChanged.listen((p) => seen.push(p));
		try {
			await withMockBackendWs(
				() => null,
				async (push) => {
					push("historyChanged", { path: "/ws/app/PeerEdited.ssl" });
					await Bun.sleep(25);
					flush();
					expect(seen).toContain("/ws/app/PeerEdited.ssl");
				},
			);
		} finally {
			off();
		}
	});

	test("C3-D4 [REQ-06][REQ-18][KNOB-05] Search Open Editors passes canonical absolute paths so duplicate folder names never collide", async () => {
		const seenOptions: any[] = [];
		const v1File = "/ws/v1/app/Rule.ssl";

		await withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") {
					seenOptions.push(args[1]);
					return { hits: [], timedOut: false, marks: {} };
				}
				if (method === "files") return [v1File, "/ws/v2/app/Rule.ssl"];
				return null;
			},
			async () => {
				resetSearchState();
				setState((s) => {
					s.workspace = {
						id: "/ws/dup.ssl-workspace",
						root: "/ws/v1/app",
						name: "dup",
						workspaceFile: "/ws/dup.ssl-workspace",
						folders: [
							{ path: "/ws/v1/app", name: "app", primary: true },
							{ path: "/ws/v2/app", name: "app" },
						],
					};
					s.groups = [{ tabs: [v1File], active: v1File }];
					s.dirty = {};
				});
				flush();

				let hooks: any = null;
				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					(Search as any)({
						initialInputEl: makeFakeInput(),
						onTestHooks: (h: any) => {
							hooks = h;
						},
					});
				});
				flush();

				hooks.toggleOpenEditorsOnly();
				focusSearch("needle");
				flush();
				await Bun.sleep(25);
				flush();

				expect(seenOptions.length).toBeGreaterThan(0);
				const lastOpts = seenOptions[seenOptions.length - 1];
				expect(lastOpts?.paths).toEqual([v1File]);

				dispose();
				resetSearchState();
			},
		);
	});

	test("C3-D8 [REQ-03][KNOB-01][KNOB-02][KNOB-11][CTR-11] macOS Option+C/W/R/P toggles match switches and Replace All tooltip formats platform-appropriately (C3-Q1 Option A)", () => {
		// 1. macOS Option+C/W/R/P produces composed characters ("ç", "∑", "®", "π") with physical KeyC/W/R/P codes
		for (const [key, code] of [
			["ç", "KeyC"],
			["∑", "KeyW"],
			["®", "KeyR"],
			["π", "KeyP"],
		] as const) {
			expect(
				shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key, code } as any, true),
				`macOS Option+${code} (${key}) must be claimed by Search`,
			).toBe(true);
		}
		// Plain ASCII non-C/W/R/P letter on a non-QWERTY layout whose physical code happens to be KeyC must NOT be hijacked
		expect(
			shouldLetSearchHandleAltKey({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: "j", code: "KeyC" } as any, true),
		).toBe(false);

		// 2. Live Search onSearchShortcut handles macOS Option+C/W/R/P events
		let hooks: any = null;
		let dispose!: () => void;
		resetSearchState();
		createRoot((d) => {
			dispose = d;
			(Search as any)({
				initialInputEl: makeFakeInput(),
				onTestHooks: (h: any) => {
					hooks = h;
				},
			});
		});
		flush();
		try {
			showReplace();
			flush();
			for (const [key, code] of [
				["ç", "KeyC"],
				["∑", "KeyW"],
				["®", "KeyR"],
				["π", "KeyP"],
			] as const) {
				let prevented = false;
				let stopped = false;
				const handled = hooks.onSearchShortcut({
					altKey: true,
					ctrlKey: false,
					metaKey: false,
					shiftKey: false,
					key,
					code,
					preventDefault: () => {
						prevented = true;
					},
					stopPropagation: () => {
						stopped = true;
					},
				} as any);
				expect(handled, `onSearchShortcut must handle macOS Option+${code}`).toBe(true);
				expect(prevented).toBe(true);
				expect(stopped).toBe(true);
			}
		} finally {
			dispose();
			resetSearchState();
		}

		// 3. Platform-aware Replace All shortcut label (C3-Q1 Option A)
		expect(typeof searchExtras.replaceAllShortcutLabel).toBe("function");
		expect(searchExtras.replaceAllShortcutLabel(false)).toBe("Ctrl+Alt+Enter");
		expect(searchExtras.replaceAllShortcutLabel(true)).toBe("Cmd+Alt+Enter");
		const searchSrc = readSrc("src/view/panels/Search.tsx");
		expect(searchSrc).not.toContain('"Replace All (Ctrl+Alt+Enter)"');
		expect(searchSrc).toContain("replaceAllShortcutLabel(");
	});

	/** The panel as it is drawn: the things with these properties. */
	const drawnWith = (tree: unknown, fits: (props: any) => boolean) => {
		const found: any[] = [];
		const look = (one: any) => {
			if (Array.isArray(one)) return one.forEach(look);
			if (typeof one === "function" && !one.length) return look(untrack(one));
			if (!one || typeof one !== "object" || !one.props) return;
			if (one.type?.name === "For") return (one.props.each ?? []).forEach((item: unknown) => look(one.props.children(one.props.keyed ? () => item : item, () => 0)));
			if (["FileGroupView", "FilePlaces", "HitRow"].includes(one.type?.name)) return look(one.type(one.props));
			if (fits(one.props)) found.push(one.props);
			look("fallback" in one.props && !one.props.when ? one.props.fallback : one.props.children);
		};
		look(tree);
		return found;
	};
	/** Runs with the panel in place, and with every search that was made. */
	const withPanel = (run: (tree: () => unknown, asked: string[]) => Promise<void>, found: { hits: unknown[]; marks: object; text: string } = { hits: [], marks: {}, text: "" }) => {
		const asked: string[] = [];
		return withMockBackendWs(
			(method, args) => {
				if (method === "searchScan") return (asked.push(String(args[0])), { hits: found.hits, truncated: false, timedOut: false, marks: found.marks });
				if (method === "read") return { path: String(args[0]), text: found.text, mtime: 1 };
				return method === "files" ? found.hits.map((hit: any) => hit.path) : null;
			},
			async () => {
				resetSearchState();
				setState((s) => void (s.workspace = { id: "/ws/app", root: "/ws/app", name: "app", folders: [{ path: "/ws/app", name: "app", primary: true }] }));
				flush();
				(globalThis as any).__sslCaptureJsx = true;
				let dispose!: () => void;
				/** Drawn again: what is found is kept outside the panel, and is in it as soon as it is drawn. */
				const draw = () => {
					dispose?.();
					let tree: unknown;
					createRoot((d) => ((dispose = d), (tree = (Search as any)({ initialInputEl: makeFakeInput(untrack(() => searchExtras.peekSearchStateForTest().typed)) }))));
					flush();
					return tree;
				};
				try {
					await run(draw, asked);
				} finally {
					delete (globalThis as any).__sslCaptureJsx;
					dispose();
					resetSearchState();
				}
			},
		);
	};
	test("one click on a hit shows it and leaves the keyboard in the list, where Delete takes the hit off; a double click goes into the file", async () => {
		const { takeReveal } = await import("../src/view/state");
		const text = "x\nneedle := 1;\n";
		const path = "/ws/app/a.ssl";
		await withPanel(
			async (draw) => {
				draw();
				focusSearch("needle");
				flush();
				await Bun.sleep(40);
				flush();
				const [hit] = drawnWith(draw(), (props) => props.label === "needle := 1;");
				hit.onActivate();
				await Bun.sleep(30);
				flush();
				expect(takeReveal(path)).toMatchObject({ line: 2, column: 1, endColumn: 7, preserveFocus: true });
				hit.onKeep();
				await Bun.sleep(30);
				flush();
				expect(takeReveal(path)).toMatchObject({ line: 2, preserveFocus: false });
			},
			{ hits: [{ path, line: 2, column: 1, text: "needle := 1;", length: 6 }], marks: { [path]: textMark(text) }, text },
		);
		// The three that show a file ask for it: code, a document, a table.
		for (const file of ["EditorGroup", "MarkdownLiveEditor", "TableView"]) expect(readSrc(`src/view/editor/${file}.tsx`)).toMatch(/!(?:r\.)?preserveFocus/);
	});
	test("ArrowUp goes back one search after the other, also when each has been run in between, and the replacement has its own way back", async () => {
		storage.clear();
		const { boxHistory } = await import("../src/view/panels/boxHistory");
		await withPanel(async (draw, asked) => {
			const tree = draw();
			/** Until it is so. How long a search takes to be asked for is the machine's. */
			const until = async (what: string, holds: () => boolean) => {
				for (const from = Date.now(); !holds(); await Bun.sleep(5)) if (Date.now() - from > 10_000) throw new Error(`Not within 10 s: ${what}`);
			};
			/** A box, and a key pressed in it: what it holds afterwards, once that has been searched for. */
			const box = (fits: (props: any) => boolean, runs = true) => {
				const [props] = drawnWith(tree, fits);
				const el: any = { value: "", selectionStart: 0, selectionEnd: 0 };
				const on = (extra: object) => ({ currentTarget: el, preventDefault() {}, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });
				const ran = () => until(`"${el.value}" is searched for, after ${asked.join(", ")}`, () => !runs || asked.at(-1) === el.value);
				return {
					type: async (text: string) => ((el.value = text), props.onInput(on({})), flush(), await ran()),
					leave: () => (props.onBlur(on({})), flush()),
					key: async (key: string) => (props.onKeyDown(on({ key })), flush(), await ran(), el.value),
				};
			};
			const search = box((props) => props.id === "search-input");
			for (const text of ["first", "second", "third"]) (await search.type(text), search.leave());
			// The search that is there is no step back, and the one that is shown and run is where the next step begins.
			expect([await search.key("ArrowUp"), await search.key("ArrowUp")]).toEqual(["second", "first"]);
			expect(asked.slice(-2)).toEqual(["second", "first"]);
			expect([await search.key("ArrowDown"), await search.key("ArrowDown")]).toEqual(["second", "third"]);
			// Something typed is a new beginning.
			await search.key("ArrowUp");
			await search.type("secondly");
			expect([await search.key("ArrowUp"), await search.key("ArrowUp"), await search.key("ArrowUp")]).toEqual(["third", "second", "first"]);
			// One that has stood for a while is kept, though the box was not left: another typed over it was the end of it.
			await search.type("fourth");
			await until("the search is kept", () => boxHistory("search.history").older("") === "fourth");
			await search.type("fifth");
			expect(await search.key("ArrowUp")).toBe("fourth");

			const replace = box((props) => "data-replace-input" in props, false);
			for (const text of ["Gauge", "Station", ""]) (await replace.type(text), replace.leave());
			expect([await replace.key("ArrowUp"), await replace.key("ArrowUp"), await replace.key("ArrowDown"), await replace.key("ArrowDown")]).toEqual(["Station", "Gauge", "Station", ""]);
		});
		// Kept for the next time the app is opened.
		expect(boxHistory("search.replacements").older("")).toBe("Station");
	}, 15_000);

	test("C3-P2-D1 [REQ-18][STATE-05][STATE-08] in-flight Search run() prunes hits & marks from a secondary folder removed before searchScan resolves", async () => {
		const fileA = "/ws/app/keep.ssl";
		const fileB = "/ws/sec/removed.ssl";
		let resolveScan!: (v: any) => void;
		const scanPending = new Promise<any>((resolve) => {
			resolveScan = resolve;
		});

		await withMockBackendWs(
			(method) => {
				if (method === "searchScan") return scanPending;
				if (method === "files") return [fileA, fileB];
				return null;
			},
			async () => {
				resetSearchState();
				setState((s) => {
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app (Workspace)",
						folders: [
							{ path: "/ws/app", name: "app", primary: true },
							{ path: "/ws/sec", name: "sec" },
						],
					};
				});
				flush();

				let dispose!: () => void;
				createRoot((d) => {
					dispose = d;
					Search({ initialInputEl: makeFakeInput() });
				});
				flush();

				// Start search while both folders are open
				focusSearch("needle");
				flush();
				await Bun.sleep(15);

				// Remove secondary folder /ws/sec BEFORE searchScan resolves (same Primary, no full reset)
				setState((s) => {
					s.workspace = {
						id: "/ws/app",
						root: "/ws/app",
						name: "app",
						folders: [{ path: "/ws/app", name: "app", primary: true }],
					};
				});
				flush();

				// Now resolve the in-flight searchScan with hits from BOTH folders
				resolveScan({
					hits: [
						{ path: fileA, line: 1, column: 1, length: 6, text: "needle := 1;" },
						{ path: fileB, line: 1, column: 1, length: 6, text: "needle := 2;" },
					],
					timedOut: false,
					marks: {
						[fileA]: textMark("needle := 1;\n"),
						[fileB]: textMark("needle := 2;\n"),
					},
				});
				await Bun.sleep(25);
				flush();

				const snap = searchExtras.peekSearchStateForTest();
				expect(snap.hits.map((h: any) => h.path)).toEqual([fileA]);

				dispose();
				resetSearchState();
			},
		);
	});

	test("C3-P2-D2 [STATE-05][STATE-08] openFileMenu reveal re-checks workspaceResetEpoch, root, workspaceKey, and isInsideWorkspace after async Explorer import", () => {
		const src = readSrc("src/view/panels/Search.tsx");
		const start = src.indexOf('else if (picked === "reveal")');
		expect(start).toBeGreaterThan(0);
		const end = src.indexOf('else if (picked === "copy-path")', start);
		expect(end).toBeGreaterThan(start);
		const block = src.slice(start, end);
		expect(block).toContain("import(\"./Explorer\").then(");
		expect(block).toContain("workspaceResetEpoch() !== startEpoch");
		expect(block).toContain("isInsideWorkspace(path");
	});

	// What is found is kept by its places in the text, and an open file is written in after that. The search, the files and the
	// text of an open file are the app's own here.
	describe("the list of matches while the files are written in", () => {
		const range = (line: number, column: number, endLine: number, endColumn: number) => ({ startLineNumber: line, startColumn: column, endLineNumber: endLine, endColumn });
		type Edit = [at: ReturnType<typeof range>, text: string];
		type Bench = {
			at: (name: string) => string;
			open: (name: string) => Promise<any>;
			/** Closes a file, its changes saved or given up. */
			close: (name: string, saved?: boolean) => Promise<void>;
			/** Writes in a text as somebody does who can undo it: each call is a step. */
			type: (model: any, ...edits: Edit[]) => void;
			undo: (model: any, times?: number) => void;
			search: (query: string, options?: object) => Promise<void>;
			/** The rows there are to see, as "file:line text". */
			rows: () => string[];
			/** Waits for these rows. */
			lists: (...rows: string[]) => Promise<void>;
			/** Presses Delete on the row of this text, which takes it off the list. */
			takeOff: (text: string) => void;
			/** Where F4 goes. */
			step: (dir?: 1 | -1) => Promise<string>;
			/** Where a click on the row of this text goes. */
			click: (text: string) => Promise<string>;
			/** Presses "Preview", and gives the first lines of the list there is then. */
			preview: (text: string) => Promise<string[]>;
			/** Says yes, and gives what was asked. */
			replace: (what: (hooks: any) => Promise<void> | void, text: string) => Promise<string>;
			disk: (name: string) => string;
			said: () => string[];
			/** Each search that was made, and the files it was made in where it was not in all of them. */
			searches: string[];
			until: (holds: () => boolean) => Promise<void>;
			settle: () => Promise<void>;
			/** What somebody does while the app waits: for the search, or for the copy in local history. */
			meanwhile: { searched?: () => void; kept?: () => void };
		};
		/** The files of one folder. Those of "../rivers/" are in a second folder of the workspace. */
		const bench = async (texts: Record<string, string>, run: (bench: Bench) => Promise<void>) => {
			const { WorkspaceCollection } = await import("../src/bun/workspaceCollection");
			const { closeTab, openFile, save, takeReveal } = await import("../src/view/state");
			const base = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-places-")));
			const root = join(base, "gauges");
			const at = (name: string) => (name.startsWith("untitled:") ? name : join(root, ...name.split("/")));
			const nameOf = (path: string) => (path.startsWith("untitled:") ? path : relative(root, path).replace(/\\/g, "/"));
			for (const [name, text] of Object.entries(texts)) {
				mkdirSync(dirname(at(name)), { recursive: true });
				writeFileSync(at(name), text);
			}
			const folders = ["gauges", "rivers"].map((name, i) => ({ path: join(base, name), name, primary: !i })).filter((folder) => existsSync(folder.path));
			const files = WorkspaceCollection.fromFolders(folders);
			const searches: string[] = [];
			const meanwhile: Bench["meanwhile"] = {};
			const settle = async () => (flush(), await Bun.sleep(20), flush());
			const until = async (holds: () => boolean) => {
				for (const end = Date.now() + 5000; !holds() && Date.now() < end; ) await settle();
			};
			const quiet = () => until(() => searchExtras.peekSearchStateForTest().status !== "busy");
			await withMockBackendWs(
				async (method, args: any[]) => {
					if (method === "searchScan") {
						searches.push(args[0] + (args[1].paths?.length === 0 ? ` in ${args[2].map((each: any) => nameOf(each.path))}` : ""));
						const scan = await files.searchScan(args[0], args[1], args[2]);
						const { searched } = meanwhile;
						meanwhile.searched = undefined;
						searched?.();
						return scan;
					}
					if (method === "read") return files.read(args[0]);
					if (method === "write") return files.write(args[0], args[1]);
					if (method === "files") return Object.keys(texts).map(at);
					if (method === "historyKeep") meanwhile.kept?.();
					if (method === "replace")
						return Promise.all(
							args[3].map(async (path: string) => {
								const made = await files.replaced(path, args[0], args[1], args[2]);
								if (made?.count) await files.write(path, made.after);
								return { path, count: made?.count ?? 0, ...(made?.changed ? { changed: true } : {}) };
							}),
						);
					return null;
				},
				async () => {
					resetSearchState();
					setState((s) => {
						s.workspace = { id: root, root, name: "gauges", folders };
						s.groups = [{ tabs: [], active: null }];
						s.activeGroup = 0;
						s.dirty = {};
						s.messages = [];
					});
					flush();
					let hooks: any;
					let dispose: (() => void) | undefined;
					/** Drawn again: what is found is kept outside the panel, and is in it as soon as it is drawn. */
					const draw = () => {
						dispose?.();
						let tree: unknown;
						createRoot((d) => ((dispose = d), (tree = (Search as any)({ initialInputEl: makeFakeInput(untrack(() => searchExtras.peekSearchStateForTest().typed)), onTestHooks: (h: any) => (hooks = h) }))));
						flush();
						return tree;
					};
					(globalThis as any).__sslCaptureJsx = true;
					draw();
					await settle();
					const drawn = () => drawnWith(draw(), (props) => /^tree-row (file-head|hit)$/.test(props.class));
					const rows = () => {
						let file = "";
						return drawn().flatMap(({ class: kind, title, label }) => (kind.endsWith("hit") ? [`${file}:${/^Line (\d+)/.exec(title)![1]} ${label}`] : ((file = nameOf(title)), [])));
					};
					const opened: string[] = [];
					const goesTo = async () => {
						let to: any;
						await until(() => Boolean(state.groups[0]!.active && (to = takeReveal(state.groups[0]!.active))));
						await settle();
						return `${nameOf(state.groups[0]!.active!)}:${to.line}:${to.column}-${to.endColumn}`;
					};
					try {
						await run({
							at,
							open: async (name) => {
								await openFile(at(name), { keep: true });
								await settle();
								opened.push(at(name));
								return documents.get(at(name))!.model;
							},
							close: async (name, saved = false) => {
								if (saved) await save(at(name));
								await closeTab(at(name), 0, { discard: true });
								await settle();
							},
							type: (model, ...edits) => {
								model.pushStackElement();
								model.pushEditOperations([], edits.map(([where, text]) => ({ range: where, text })), () => null);
								model.pushStackElement();
								flush();
							},
							undo: (model, times = 1) => {
								for (let i = 0; i < times; i++) model.undo();
								flush();
							},
							search: async (query, options = {}) => (searchFor(query, options), await settle(), await quiet()),
							rows,
							lists: async (...expected) => {
								await until(() => rows().join("\n") === expected.join("\n"));
								expect(rows()).toEqual(expected);
							},
							takeOff: (text) => (drawn().find((props) => props.label === text)!.onKey({ key: "Delete" }), flush()),
							step: async (dir = 1) => {
								expect(stepSearchResult(dir)).toBe(true);
								return goesTo();
							},
							click: (text) => {
								drawn().find((props) => props.label === text)!.onActivate();
								return goesTo();
							},
							preview: async (text) => {
								hooks.setReplacement(text);
								flush();
								const done = hooks.previewReplace();
								await until(() => Boolean(currentDialogOverlay()));
								const list: any = currentDialogOverlay();
								finishDialogOverlay(list, null);
								await done;
								return list.items.map((item: any) => [item.label, item.description].filter(Boolean).join(": "));
							},
							replace: async (what, text) => {
								hooks.setReplacement(text);
								setState((s) => void (s.messages = []));
								flush();
								const done = what(hooks);
								let title = "";
								await until(() => {
									const dialog: any = currentDialogOverlay();
									if (dialog) finishDialogOverlay(dialog, { button: dialog.buttons[0], value: ((title = dialog.title), "") });
									return snapshot(state).messages.length > 0;
								});
								await done;
								await quiet();
								return title;
							},
							disk: (name) => readFileSync(at(name), "utf8"),
							said: () => snapshot(state).messages.map((m) => m.text),
							searches,
							until,
							settle,
							meanwhile,
						});
					} finally {
						for (const path of new Set([...opened, ...snapshot(state).groups[0]!.tabs])) await closeTab(path, 0, { discard: true });
						delete (globalThis as any).__sslCaptureJsx;
						dispose!();
						resetSearchState();
						await settle();
					}
				},
			);
			files.close();
			rmSync(base, { recursive: true, force: true });
		};

		const gauge = "nLevel := 1;\n:DECLARE nLevel, nFlow;\nnFlow := nLevel * nLevel;\n:RETURN nLevel;\n";
		/** Five lines with a match each, two of them the same. */
		const five = "/* level one;\n/* level;\n/* level three;\n/* level;\n/* level five;\n";

		test("the list follows an open file: what has moved, what is gone, what is typed anew, and what an undo brings back", async () => {
			await bench({ "gauge.ssl": gauge, "well.ssl": "nLevel := 7;\n" }, async ({ open, close, type, undo, search, rows, lists, searches }) => {
				const model = await open("gauge.ssl");
				await search("nLevel");
				const found = ["gauge.ssl:1 nLevel := 1;", "gauge.ssl:2 :DECLARE nLevel, nFlow;", "gauge.ssl:3 nFlow := nLevel * nLevel;", "gauge.ssl:4 :RETURN nLevel;", "well.ssl:1 nLevel := 7;"];
				expect(rows()).toEqual(found);
				expect(searches).toEqual(["nLevel"]);
				// One is written in, one line is deleted, of the two on a line the second goes to one of its own, and there is a new one.
				for (const edit of [[range(1, 1, 1, 1), "/* River;\n\n"], [range(3, 4, 3, 4), "w"], [range(4, 1, 5, 1), ""], [range(4, 17, 4, 17), "\n\t"], [range(7, 1, 7, 1), "NLEVEL"]] satisfies Edit[]) {
					type(model, edit);
					await Bun.sleep(1);
				}
				await lists("gauge.ssl:4 nFlow := nLevel", "gauge.ssl:5 * nLevel;", "gauge.ssl:6 :RETURN nLevel;", "gauge.ssl:7 NLEVEL", "well.ssl:1 nLevel := 7;");
				expect(searchExtras.peekSearchStateForTest().hits.map((hit: any) => hit.column)).toEqual([10, 4, 9, 1, 1]);
				// Looked for once after all that, and only in this file.
				expect(searches).toEqual(["nLevel", "nLevel in gauge.ssl"]);
				// Of five steps three are taken back: the line that was deleted is there again, and what was typed before it stays.
				undo(model, 3);
				await lists("gauge.ssl:4 :DECLARE nLevel, nFlow;", "gauge.ssl:5 nFlow := nLevel * nLevel;", "gauge.ssl:6 :RETURN nLevel;", "well.ssl:1 nLevel := 7;");
				// With nothing left in it the file goes from the list, and comes back to its place.
				type(model, [model.getFullModelRange(), ""]);
				await lists("well.ssl:1 nLevel := 7;");
				await close("gauge.ssl");
				await lists(...found);
			});
			// With the switches of the search, and what is found by one that asks for lines of a kind.
			await bench({ "docs/rounds.md": "- [ ] Level of the Wye\n- [x] Level of the Ouse\n" }, async ({ open, type, search, lists }) => {
				const model = await open("docs/rounds.md");
				await search("task:open Level", { caseSensitive: true });
				type(model, [range(1, 1, 1, 1), "Level\n- [ ] Levels\n- [ ] level\n"]);
				await lists("docs/rounds.md:2 - [ ] Levels", "docs/rounds.md:4 - [ ] Level of the Wye");
				await search("Level", { wholeWord: true });
				await lists("docs/rounds.md:1 Level", "docs/rounds.md:3 - [ ] level", "docs/rounds.md:4 - [ ] Level of the Wye", "docs/rounds.md:5 - [x] Level of the Ouse");
				type(model, [range(1, 6, 1, 6), "s"], [range(2, 12, 2, 13), ""]);
				await lists("docs/rounds.md:2 - [ ] Level", "docs/rounds.md:3 - [ ] level", "docs/rounds.md:4 - [ ] Level of the Wye", "docs/rounds.md:5 - [x] Level of the Ouse");
			});
		});

		test("a first match that is typed into an open file is listed, if the file is one of those that were searched, and nothing is searched or listed for any other word", async () => {
			await bench({ "gauge.ssl": "nLevel := 1;\n", "old/gauge.ssl": "nFlow := 2;\n", "well.ssl": "nDepth := 7;\n", "weir.ssl": "nWidth := 3;\n", "rain.sql": "SELECT 1\n" }, async ({ open, type, undo, search, rows, lists, searches, until, settle, meanwhile, at }) => {
				const [well, weir, old, rain] = [await open("well.ssl"), await open("weir.ssl"), await open("old/gauge.ssl"), await open("rain.sql")];
				// One is written in while the search is made: the text that it had is what was searched.
				meanwhile.searched = () => type(weir, [range(2, 1, 2, 1), "nLevel := 4;\n"]);
				await search("nLevel", { include: "*.ssl", exclude: "old/**" });
				const GAUGE = "gauge.ssl:1 nLevel := 1;";
				await lists(GAUGE, "weir.ssl:2 nLevel := 4;");
				expect(searches.splice(0)).toEqual(["nLevel", "nLevel in weir.ssl"]);
				// Other words: the list is not made again for them.
				const before = searchExtras.peekSearchStateForTest().hits;
				type(old, [range(1, 1, 1, 1), "nLevel := 5;\n"]);
				type(rain, [range(1, 1, 1, 1), "-- nLevel\n"]);
				type(well, [range(1, 1, 1, 1), "nHead := 8;\n"]);
				await until(() => searches.length > 0);
				await settle();
				expect(searches.splice(0)).toEqual(["nLevel in well.ssl"]);
				expect(searchExtras.peekSearchStateForTest().hits).toBe(before);
				// Made once more, the search has read the open files as they are: one with nothing in it is not searched again by itself.
				await search("nLevel", { include: "*.ssl", exclude: "old/**" });
				await until(() => !searchPlaces.matchesDue());
				expect(searches.splice(0)).toEqual(["nLevel"]);
				type(well, [range(1, 1, 1, 6), "nLevel"]);
				await lists(GAUGE, "weir.ssl:2 nLevel := 4;", "well.ssl:1 nLevel := 8;");
				undo(well);
				await lists(GAUGE, "weir.ssl:2 nLevel := 4;");
				expect(searches.splice(0)).toEqual(["nLevel in well.ssl", "nLevel in well.ssl"]);
				// The one that is opened after the search is one of those that were searched as well.
				await search("nWidth", { include: "*.ssl" });
				await lists("weir.ssl:1 nWidth := 3;");
				const gauge = await open("gauge.ssl");
				type(gauge, [range(1, 1, 1, 7), "nWidth"]);
				await lists("gauge.ssl:1 nWidth := 1;", "weir.ssl:1 nWidth := 3;");
				expect([rows().length, searches]).toEqual([2, ["nWidth", "nWidth in gauge.ssl"]]);
				expect(readFileSync(at("gauge.ssl"), "utf8")).toBe("nLevel := 1;\n");
			});
		});

		test("Replace all takes every match that stands in the text, also after one undo of several, a line that was moved and one commented out and in", async () => {
			const cases: [does: (model: any, bench: Bench) => void, after: string][] = [
				[(model, { type, undo }) => (type(model, [range(1, 1, 1, 1), "/* River;\n"]), type(model, [range(3, 1, 4, 1), ""]), undo(model)), `/* River;\n${five}`],
				// As Alt+Down does it: the line below is written anew above.
				[(model, { type }) => type(model, [range(1, 1, 1, 1), "/* level;\n"], [range(1, 14, 2, 10), ""]), "/* level;\n/* level one;\n/* level three;\n/* level;\n/* level five;\n"],
				[(model, { type }) => (type(model, [range(3, 1, 3, 16), "/* /* level three;"]), type(model, [range(3, 1, 3, 19), "/* level three;"])), five],
				// Written in once more while it is searched again.
				[(model, { type, meanwhile }) => {
					type(model, [range(1, 1, 1, 1), "\n"]);
					meanwhile.searched = () => type(model, [range(1, 1, 1, 1), "\n"]);
				}, `\n\n${five}`],
			];
			for (const [does, after] of cases)
				await bench({ "gauge.ssl": five, "well.ssl": "/* level;\n" }, async (on) => {
					const model = await on.open("gauge.ssl");
					await on.search("level");
					does(model, on);
					// Pressed at once, while the last of it has not been searched yet.
					expect(await on.replace((hooks) => hooks.replaceAll(), "stage")).toStartWith("Replace 6 matches of “level” in 2 files");
					expect(model.getValue()).toBe(after.replaceAll("level", "stage"));
					expect(on.disk("well.ssl")).toBe("/* stage;\n");
					expect(on.said()[0]).toStartWith("Replaced 6 matches in 2 files.");
				});
		});

		test("F4 goes to the match after the one that it is at, also where that was written over or its line was deleted, and Shift+F4 to the one before", async () => {
			await bench({ "gauge.ssl": gauge, "well.ssl": "nLevel := 7;\n" }, async ({ type, undo, search, step, at }) => {
				await search("nLevel");
				expect([await step(), await step()]).toEqual(["gauge.ssl:1:1-7", "gauge.ssl:2:10-16"]);
				// Opened by F4, after the search. F4 is pressed each time before the text has been searched again.
				const model = documents.get(at("gauge.ssl"))!.model;
				type(model, [range(1, 1, 1, 1), "\n\n"]);
				expect(await step()).toBe("gauge.ssl:5:10-16");
				type(model, [range(5, 10, 5, 25), "2"]);
				expect([await step(), await step()]).toEqual(["gauge.ssl:6:9-15", "well.ssl:1:1-7"]);
				await step(-1);
				type(model, [range(6, 9, 6, 15), "0"]);
				expect(await step(-1)).toBe("gauge.ssl:4:10-16");
				undo(model);
				expect(await step()).toBe("gauge.ssl:6:9-15");
			});
			await bench({ "gauge.ssl": five, "well.ssl": "/* level;\n" }, async ({ type, search, step, at }) => {
				await search("level");
				expect([await step(), await step()]).toEqual(["gauge.ssl:1:4-9", "gauge.ssl:2:4-9"]);
				const model = documents.get(at("gauge.ssl"))!.model;
				// "Three" comes to stand on the line where the one was that is deleted.
				type(model, [range(2, 1, 3, 1), ""]);
				expect(await step()).toBe("gauge.ssl:2:4-9");
				type(model, [range(2, 1, 3, 1), ""]);
				expect(await step(-1)).toBe("gauge.ssl:1:4-9");
				// The last of the file, and then all of the first line but its end.
				expect([await step(-1), await step(-1)]).toEqual(["well.ssl:1:4-9", "gauge.ssl:3:4-9"]);
				type(model, [range(2, 10, 3, 15), ""]);
				expect(await step()).toBe("well.ssl:1:4-9");
				expect(await step()).toBe("gauge.ssl:1:4-9");
				type(model, [range(1, 1, 1, 14), ""]);
				expect(await step()).toBe("gauge.ssl:2:4-9");
			});
			// The next match comes to stand at the very place of the one that is deleted.
			await bench({ "gauge.ssl": "nLevel := 1;\nnLevel := 2;\nnLevel := 3;\nnLevel := 4;\n" }, async ({ type, search, takeOff, step, at }) => {
				await search("nLevel");
				await step();
				type(documents.get(at("gauge.ssl"))!.model, [range(1, 1, 2, 1), ""]);
				expect(await step()).toBe("gauge.ssl:1:1-7");
				// It goes by what is taken off the list.
				takeOff("nLevel := 3;");
				expect(await step()).toBe("gauge.ssl:3:1-7");
			});
		});

		test("a click on a row and the preview of a replace go by the text as it is at that moment", async () => {
			await bench({ "gauge.ssl": five, "well.ssl": "/* level;\n" }, async ({ open, type, search, click, preview }) => {
				const model = await open("gauge.ssl");
				await search("level");
				type(model, [range(1, 1, 1, 1), "/* River;\n"]);
				expect(await click("/* level three;")).toBe("gauge.ssl:4:4-9");
				type(model, [range(1, 1, 3, 1), ""]);
				expect(await preview("stage")).toEqual([
					"Apply replace (5 matches in 2 files)",
					"gauge.ssl (4 changes): L1: /* level; -> /* stage;",
					"well.ssl (1 change): L1: /* level; -> /* stage;",
				]);
			});
		});

		test("a row that is taken off the list stays off wherever its line goes, takes no other with it, and is not replaced", async () => {
			const cases: [does: (model: any, bench: Bench) => Promise<void> | void, listed: string[], after: string][] = [
				// Its line is deleted: the one below comes to stand there and is listed. Then that is undone.
				[async (model, { type, lists, undo }) => {
					type(model, [range(2, 1, 3, 1), ""]);
					await lists("gauge.ssl:1 /* level one;", "gauge.ssl:2 /* level three;", "gauge.ssl:3 /* level;", "gauge.ssl:4 /* level five;", "well.ssl:1 /* The level;");
					undo(model);
				}, ["1 /* level one;", "3 /* level three;", "4 /* level;", "5 /* level five;"], "/* stage one;\n/* level;\n/* stage three;\n/* stage;\n/* stage five;\n"],
				// It is deleted, and stays so.
				[(model, { type }) => type(model, [range(2, 1, 3, 1), ""]), ["1 /* level one;", "2 /* level three;", "3 /* level;", "4 /* level five;"], "/* stage one;\n/* stage three;\n/* stage;\n/* stage five;\n"],
				// Joined with the line above, which has a match of its own.
				[(model, { type }) => type(model, [range(1, 14, 2, 1), " "]), ["1 /* level one; /* level;", "2 /* level three;", "3 /* level;", "4 /* level five;"], "/* stage one; /* level;\n/* stage three;\n/* stage;\n/* stage five;\n"],
				// Typed right before it, and lines above.
				[(model, { type }) => (type(model, [range(2, 4, 2, 4), "low"]), type(model, [range(1, 1, 1, 1), "\n\n"])), ["3 /* level one;", "5 /* level three;", "6 /* level;", "7 /* level five;"], "\n\n/* stage one;\n/* lowlevel;\n/* stage three;\n/* stage;\n/* stage five;\n"],
				// The line above is moved down past it.
				[(model, { type }) => type(model, [range(1, 1, 1, 1), "/* level;\n"], [range(1, 14, 2, 10), ""]), ["2 /* level one;", "3 /* level three;", "4 /* level;", "5 /* level five;"], "/* level;\n/* stage one;\n/* stage three;\n/* stage;\n/* stage five;\n"],
			];
			for (const [does, listed, after] of cases)
				await bench({ "gauge.ssl": five, "well.ssl": "/* The level;\n" }, async (on) => {
					const model = await on.open("gauge.ssl");
					await on.search("level");
					on.takeOff("/* level;");
					await does(model, on);
					await on.lists(...listed.map((row) => `gauge.ssl:${row}`), "well.ssl:1 /* The level;");
					const unsaved = model.getValue() !== five;
					await on.replace((hooks) => hooks.replaceAll(), "stage");
					expect(model.getValue()).toBe(after);
					expect(on.disk("well.ssl")).toBe("/* The stage;\n");
					// One with unsaved changes is not saved for the replace.
					expect(on.disk("gauge.ssl")).toBe(unsaved ? five : after);
				});
			// Where its line is deleted, the next match comes to stand at the very place.
			await bench({ "gauge.ssl": "nLevel := 1;\nnLevel := 2;\nnLevel := 3;\n" }, async ({ open, type, search, takeOff, lists }) => {
				const model = await open("gauge.ssl");
				await search("nLevel");
				takeOff("nLevel := 2;");
				type(model, [range(2, 1, 3, 1), ""]);
				await lists("gauge.ssl:1 nLevel := 1;", "gauge.ssl:2 nLevel := 3;");
			});
		});

		test("a row that is taken off stays off when its file is closed or another program writes to it, and is not replaced on the disk", async () => {
			// It is on one line with another match since: in a closed file a line is replaced in whole or not at all.
			await bench({ "gauge.ssl": five }, async ({ open, close, type, search, takeOff, replace, disk }) => {
				const model = await open("gauge.ssl");
				await search("level");
				takeOff("/* level;");
				type(model, [range(1, 14, 2, 1), " "]);
				await close("gauge.ssl", true);
				await replace((hooks) => hooks.replaceAll(), "stage");
				expect(disk("gauge.ssl")).toBe("/* level one; /* level;\n/* stage three;\n/* stage;\n/* stage five;\n");
			});
			// Another program wrote to it: the line is known by what it says.
			await bench({ "gauge.ssl": five, "well.ssl": "/* The level;\n" }, async ({ at, search, takeOff, replace, lists }) => {
				await search("level");
				takeOff("/* level three;");
				writeFileSync(at("gauge.ssl"), `/* River;\n${five}`);
				await replace((hooks) => hooks.replaceInLine(at("well.ssl"), 1), "stage");
				await lists("gauge.ssl:2 /* level one;", "gauge.ssl:3 /* level;", "gauge.ssl:5 /* level;", "gauge.ssl:6 /* level five;");
			});
		});

		test("the match that one row was replaced in is back in the list when that is undone, and what was taken off is still off", async () => {
			await bench({ "gauge.ssl": five }, async ({ open, type, undo, search, takeOff, replace, lists, disk }) => {
				const model = await open("gauge.ssl");
				await search("level");
				takeOff("/* level three;");
				await replace((hooks) => hooks.replaceInLine(model.uri.fsPath, 2), "stage");
				await lists("gauge.ssl:1 /* level one;", "gauge.ssl:4 /* level;", "gauge.ssl:5 /* level five;");
				expect(disk("gauge.ssl")).toBe(five.replace("/* level;", "/* stage;"));
				undo(model);
				const all = ["gauge.ssl:1 /* level one;", "gauge.ssl:2 /* level;", "gauge.ssl:4 /* level;", "gauge.ssl:5 /* level five;"];
				await lists(...all);
				// Also when the line that was taken off is not there at the time of the replace.
				type(model, [range(3, 1, 4, 1), ""]);
				await replace((hooks) => hooks.replaceInLine(model.uri.fsPath, 5), "stage");
				await lists("gauge.ssl:1 /* level one;", "gauge.ssl:2 /* level;", "gauge.ssl:3 /* level;");
				undo(model, 2);
				await lists(...all);
			});
		});

		test("what is typed while a replace keeps the file in local history is there afterwards, and the match is replaced where it has gone", async () => {
			await bench({ "gauge.ssl": gauge }, async ({ open, type, search, replace, disk, meanwhile }) => {
				const model = await open("gauge.ssl");
				await search("nLevel");
				meanwhile.kept = () => type(model, [range(1, 1, 1, 1), "nLevel := 0;\n"]);
				await replace((hooks) => hooks.replaceInLine(model.uri.fsPath, 4), "nStage");
				expect(model.getValue()).toBe(`nLevel := 0;\n${gauge.replace(":RETURN nLevel", ":RETURN nStage")}`);
				// It had no changes when it was asked for, and has some now that are not the replace's.
				expect(disk("gauge.ssl")).toBe(gauge);
			});
		});

		test("the parts of what an expression found, by number and by name, are those of the line as it is now", async () => {
			await bench({ "gauge.ssl": 'x := 1; Read("Wye", 12);\nRead("Severn", 7);\n' }, async ({ open, type, search, lists, replace }) => {
				const model = await open("gauge.ssl");
				await search('Read\\("(?<river>\\w+)", (?=(\\d+))', { regex: true });
				type(model, [range(1, 1, 1, 9), "\t"]);
				await replace((hooks) => hooks.replaceAll(), "Level($2, $<river>, ");
				expect(model.getValue()).toBe("\tLevel(12, Wye, 12);\nLevel(7, Severn, 7);\n");
				while (model.canUndo()) model.undo();
				await search('Read\\("(\\w+)", (?=(\\d+))', { regex: true });
				// The number it looked ahead to is no part of the match, and is what would be written.
				type(model, [range(1, 21, 1, 23), "n"]);
				await lists('gauge.ssl:2 Read("Severn", 7);');
			});
		});

		test("a file with another text than the one that was searched is searched again when it is opened, and one with the same text is not", async () => {
			await bench({ "gauge.ssl": gauge, "well.ssl": "nLevel := 7;\n" }, async ({ at, open, type, search, searches, lists, meanwhile }) => {
				await search("nLevel");
				const model = await open("gauge.ssl");
				// It was written to by another program before it was opened.
				writeFileSync(at("well.ssl"), "\n\n\tnLevel := 8;\n");
				await open("well.ssl");
				await lists("gauge.ssl:1 nLevel := 1;", "gauge.ssl:2 :DECLARE nLevel, nFlow;", "gauge.ssl:3 nFlow := nLevel * nLevel;", "gauge.ssl:4 :RETURN nLevel;", "well.ssl:3 nLevel := 8;");
				expect(searches).toEqual(["nLevel", "nLevel in well.ssl"]);
				let kept = 5;
				const { deltaDecorations } = model;
				model.deltaDecorations = (old: string[], now: unknown[], ...rest: unknown[]) => ((kept += now.length - old.length), deltaDecorations.call(model, old, now, ...rest));
				// It is typed in while the search goes on.
				meanwhile.searched = () => type(model, [range(1, 1, 1, 1), "\n"]);
				await search("nLevel :=");
				await lists("gauge.ssl:2 nLevel := 1;", "well.ssl:3 nLevel := 8;");
				expect(searches.slice(2)).toEqual(["nLevel :=", "nLevel := in gauge.ssl"]);
				// Of the search before it the text keeps no places.
				expect(kept).toBe(1);
			});
		});

		test("while a file that was written in cannot be searched its rows stay in the list, and a replace leaves it as it is", async () => {
			await bench({ "gauge.ssl": five, "well.ssl": "/* level;\n" }, async ({ open, type, search, replace, lists, disk, said, meanwhile }) => {
				const model = await open("gauge.ssl");
				await search("level");
				type(model, [range(1, 1, 3, 1), ""]);
				meanwhile.searched = () => {
					throw new Error("the search ran out of time");
				};
				await replace((hooks) => hooks.replaceAll(), "stage");
				expect([model.getValue(), disk("well.ssl")]).toEqual(["/* level three;\n/* level;\n/* level five;\n", "/* stage;\n"]);
				expect(said().join()).toContain("gauge.ssl");
				// Searched again after the replace.
				await lists("gauge.ssl:1 /* level three;", "gauge.ssl:2 /* level;", "gauge.ssl:3 /* level five;");
			});
		});

		test("files are listed by folder of the workspace and by path, those with unsaved text among the others and new texts last", async () => {
			// A number is read as a number, small and capital letters count alike, and a folder stands by its name.
			const names = ["9.ssl", "10.ssl", "rivers/ouse.ssl", "rivers/wye/low.ssl", "rivers.ssl", "Snow.ssl", "../rivers/9.ssl", "../rivers/severn.ssl"];
			await bench(Object.fromEntries(names.map((name) => [name, "nLevel := 1;\n"])), async ({ open, type, search, rows, step }) => {
				const files = () => rows().map((row) => row.slice(0, row.lastIndexOf(":", row.indexOf(" "))));
				const { newUntitled } = await import("../src/view/state");
				const untitled = newUntitled();
				type(documents.get(untitled)!.model, [range(1, 1, 1, 1), "nLevel "]);
				const all = [...names, untitled];
				await search("nLevel");
				expect(files()).toEqual(all);
				for (const name of ["../rivers/9.ssl", "rivers/ouse.ssl", "9.ssl"]) type(await open(name), [range(1, 12, 1, 12), "0"]);
				await search("nLevel ");
				expect(files()).toEqual(all);
				expect([await step(), await step()]).toEqual(["9.ssl:1:1-8", "10.ssl:1:1-8"]);
				// All of a file goes and comes: it is where it was.
				type(documents.get(untitled)!.model, [range(1, 1, 1, 8), ""]);
				expect(await step(-1)).toBe("9.ssl:1:1-8");
				expect(files()).toEqual(names);
			});
		});

		test("of more matches than are listed the first by path are listed, unsaved or not", async () => {
			await bench({ "creek.ssl": "nLevel := 1;\n", "gauge.ssl": "nLevel := 1;\n".repeat(SEARCH_LIMIT - 2), "well.ssl": "nLevel := 7;\n" }, async ({ at, open, type, search, step }) => {
				const counted = () => {
					const { hits } = searchExtras.peekSearchStateForTest();
					return ["creek.ssl", "gauge.ssl", "well.ssl"].map((name) => hits.filter((hit: any) => hit.path === at(name)).length);
				};
				const creek = await open("creek.ssl");
				type(creek, [range(2, 1, 2, 1), "nLevel := 2;\n"]);
				await search("nLevel");
				expect(counted()).toEqual([2, SEARCH_LIMIT - 2, 0]);
				type(creek, [range(3, 1, 3, 1), "nLevel := 3;\n"]);
				expect(await step(-1)).toBe(`gauge.ssl:${SEARCH_LIMIT - 3}:1-7`);
				expect(counted()).toEqual([3, SEARCH_LIMIT - 3, 0]);
			});
		});
	});
});
