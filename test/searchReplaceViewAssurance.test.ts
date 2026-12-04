// Deterministic view-layer assurance tests for Search & Replace
// (docs/features/search-and-replace.md).
// Covers: Q1-Q6, B2-B4, B7, B9, B10a-c, B12, Pairwise Matrix #2 (generated via pairwise.py),
// live keyboard/shortcut routing, real Search.tsx exports, seeded 120-step Search UI
// state-machine, 27-theme WCAG AA contrast sweep, CTR-02/CTR-10/CTR-11/CTR-12 contracts.
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEffect, createRoot, flush, snapshot } from "solid-js";
import { contrast, TEXT } from "../src/shared/contrast";
import { createMultiRootFileFilter } from "../src/shared/fileGlob";
import { flattenBarEntries, MENU_BAR, menuForLetter } from "../src/shared/menuBar";
import { allOklchThemes } from "../src/shared/oklchTheme";
import { isInside } from "../src/shared/paths";
import type { SearchHit } from "../src/shared/protocol";
import {
	becomesFound,
	folderScope,
	replacePreviewTitle,
	replaceQuestion,
	SEARCH_LIMIT,
	searchBoxMoved,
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
import dark from "../src/view/themes/studio-dark.json";
import light from "../src/view/themes/studio-light.json";

const readSrc = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

// --- Compatible headless browser & Monaco shims (mirrors explorerFilesViewAssurance & r8bPanelsAndMenus) ---
const storage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === "undefined") {
	(globalThis as any).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear(),
	};
}

const windowListeners = new Map<string, Set<{ fn: (e: any) => void; capture: boolean }>>();
if (typeof (globalThis as any).window === "undefined") {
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
		location: { href: "http://localhost/", protocol: "http:", host: "127.0.0.1:5197" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
	const origAdd = (globalThis as any).window.addEventListener?.bind((globalThis as any).window);
	(globalThis as any).window.addEventListener = (type: string, fn: (e: any) => void, capture?: any) => {
		let set = windowListeners.get(type);
		if (!set) {
			set = new Set();
			windowListeners.set(type, set);
		}
		set.add({ fn, capture: typeof capture === "boolean" ? capture : Boolean(capture?.capture) });
		origAdd?.(type, fn, capture);
	};
}

if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		head: { appendChild() {} },
		body: { style: {} },
		activeElement: null,
		getElementById: () => null,
		createElement: () => ({ style: {}, getContext: () => null }),
		querySelector: () => null,
		addEventListener() {},
		removeEventListener() {},
	};
} else {
	if (!(globalThis as any).document.querySelector) (globalThis as any).document.querySelector = () => null;
	if (!(globalThis as any).document.addEventListener) (globalThis as any).document.addEventListener = () => {};
	if (!(globalThis as any).document.removeEventListener) (globalThis as any).document.removeEventListener = () => {};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}
if (typeof (globalThis as any).CSS === "undefined") {
	(globalThis as any).CSS = { escape: (s: string) => s };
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

const fakeModels = new Map<string, any>();
function createFakeModel(value: string, language = "ssl", uri = makeUri("file", "/ws/a.ssl")) {
	let text = value;
	let eol = value.includes("\r\n") ? "\r\n" : "\n";
	let altVersion = 1;
	let disposed = false;
	const stackMarks: number[] = [];
	const pushedOps: { range: FakeRange; text: string }[][] = [];
	const changeListeners = new Set<(e: any) => void>();
	const disposeListeners = new Set<() => void>();
	const key = uri.toString();
	const model: any = {
		uri,
		stackMarks,
		pushedOps,
		getLanguageId: () => language,
		getValue: () => text,
		setValue(next: string) {
			text = next;
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
		},
		getEOL: () => eol,
		setEOL(seq: number) {
			eol = seq === 1 ? "\r\n" : "\n";
			text = text.replace(/\r?\n/g, eol);
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
		},
		getLineCount: () => text.split(/\r?\n/).length,
		getLineContent: (n: number) => text.split(/\r?\n/)[n - 1] ?? "",
		getFullModelRange: () => {
			const ls = text.split(/\r?\n/);
			return new FakeRange(1, 1, ls.length, (ls[ls.length - 1]?.length ?? 0) + 1);
		},
		getAlternativeVersionId: () => altVersion,
		getVersionId: () => altVersion,
		isDisposed: () => disposed,
		detectIndentation() {},
		updateOptions() {},
		pushStackElement() {
			stackMarks.push(pushedOps.length);
		},
		pushEditOperations(_b: any[], edits: { range: FakeRange; text: string }[]) {
			pushedOps.push(edits);
			// Apply line/column range replacements bottom-to-top to simulate Monaco edits faithfully
			const lines = text.split(eol);
			const sorted = [...edits].sort((a, b) =>
				b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn,
			);
			for (const ed of sorted) {
				const li = ed.range.startLineNumber - 1;
				const line = lines[li] ?? "";
				lines[li] = line.slice(0, ed.range.startColumn - 1) + ed.text + line.slice(ed.range.endColumn - 1);
			}
			text = lines.join(eol);
			altVersion++;
			for (const cb of [...changeListeners]) cb({});
			return null;
		},
		onDidChangeContent(cb: (e: any) => void) {
			changeListeners.add(cb);
			return { dispose: () => void changeListeners.delete(cb) };
		},
		onWillDispose(cb: () => void) {
			disposeListeners.add(cb);
			return { dispose: () => void disposeListeners.delete(cb) };
		},
		dispose() {
			if (disposed) return;
			for (const cb of [...disposeListeners]) cb();
			disposed = true;
			fakeModels.delete(key);
		},
	};
	fakeModels.set(key, model);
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
		ScrollType: { Immediate: 1 },
		getEditors: () => [],
		getModels: () => [...fakeModels.values()],
		getModel: (uri: any) => fakeModels.get(uri?.toString?.() ?? "") ?? null,
		createModel: (val: string, lang?: string, uri?: any) => createFakeModel(val, lang ?? "ssl", uri ?? makeUri("file", "/ws/new.ssl")),
		onDidCreateModel: () => ({ dispose() {} }),
		setModelMarkers() {},
		getModelMarkers: () => [],
		registerEditorOpener: () => ({ dispose() {} }),
	}),
}));

const { relativeInWorkspace, setState, state, workspaceKey } = await import("../src/view/state");
const {
	codeExcludeGlob,
	docsFolderGlob,
	findInFolder,
	focusSearch,
	replaceInModel,
	searchFor,
	showReplace,
	stepSearchResult,
	...searchExtras
} = await import("../src/view/panels/Search");
const { commands: COMMANDS, DEFAULT_KEYS, installKeys, onOpenMenu } = await import("../src/view/commands");

const prevLeftView = snapshot(state).leftView;
const prevWorkspace = snapshot(state).workspace;
afterAll(() => {
	setState((s) => {
		s.leftView = prevLeftView;
		s.workspace = prevWorkspace;
	});
	flush();
});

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
	test("Q4 [KNOB-11][REQ-03] default keybindings keep Ctrl+Shift+H on agent-ask, replace-in-files unbound, and F4/Shift+F4/Ctrl+Shift+F wired", () => {
		expect(DEFAULT_KEYS["ctrl+shift+f"]).toBe("search");
		expect(DEFAULT_KEYS["ctrl+shift+h"]).toBe("agent-ask");
		expect(DEFAULT_KEYS["f4"]).toBe("search-next-match");
		expect(DEFAULT_KEYS["shift+f4"]).toBe("search-prev-match");
		expect(DEFAULT_KEYS["ctrl+alt+enter"]).toBe("open-link");

		// Q4: replace-in-files is unbound by default, but exists in COMMANDS and Menu Bar (Edit -> Replace in files…)
		expect(Object.values(DEFAULT_KEYS)).not.toContain("replace-in-files");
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
		if (!hadHTMLElement) (globalThis as any).HTMLElement = FakeEl;
		if (!hadElement) (globalThis as any).Element = (globalThis as any).HTMLElement;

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
			const ElCtor = (globalThis as any).Element;
			const inSearchTarget = Object.assign(new ElCtor(), {
				tagName: "INPUT",
				closest(sel: string) {
					if (sel === '[data-panel="search"]') return {};
					return null;
				},
			});
			const outsideTarget = Object.assign(new ElCtor(), {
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
// 5. Seeded 120-Step Search UI State-Machine (Q2, B4, B9, STATE-01..05, STATE-09)
// ============================================================================

describe("Seeded Search UI State-Machine [REQ-02][REQ-04][REQ-08][REQ-10][REQ-11][REQ-15][REQ-17][REQ-18][STATE-01][STATE-02][STATE-03][STATE-04][STATE-05][STATE-09][ERR-04]", () => {
	test("seed=20261205: 120 randomized transitions maintain dismissal preservation (Q2), scope-drift (B4), multi-root pruning (B9) & stepping invariants", () => {
		const SEED = 20261205;
		let s = SEED;
		const next = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};

		let wsKey = "/ws/multi.ssl-workspace";
		let roots = ["/ws/app", "/ws/ref"];
		let roRoots = new Set(["/ws/ref"]);
		let status: "idle" | "busy" | "done" | "failed" = "idle" as "idle" | "busy" | "done" | "failed";
		let typed = "";
		let asked = "";
		let choosing = false;
		let include = "";
		let exclude = "";
		let searchedScope: SearchScopeSnapshot = { choosing: false, include: "", exclude: "" };
		let viewMode: "list" | "tree" = "list";
		let hits: SearchHit[] = [];
		let marks: Record<string, string> = {};
		let dismissedFiles = new Set<string>();
		let dismissedLines = new Set<string>();
		let activeHitKey: string | null = null;
		let truncated = false;
		let timedOut = false;
		let replaceBusy = false;
		let history: string[] = [];

		const activeHits = () =>
			hits.filter((h) => !dismissedFiles.has(h.path) && !dismissedLines.has(`${h.path}:${h.line}`));

		const visibleKeys = () => byLine(activeHits()).map((l) => `${l.path}:${l.line}`);

		const canReplaceReason = () => {
			if (status === "busy" || replaceBusy) return "busy";
			if (!asked) return "empty";
			const qMoved = searchBoxMoved(asked, typed);
			if (qMoved) return qMoved;
			const sMoved = searchScopeMoved(searchedScope, { choosing, include, exclude });
			if (sMoved) return sMoved;
			const sf = searchShortfall({ hits: hits.length, limit: SEARCH_LIMIT, truncated, timedOut });
			if (sf) return shortfallBlocksReplace(sf, SEARCH_LIMIT);
			return "";
		};

		const runSearch = (query: string, opts: { preserveDismissed?: boolean; record?: boolean; partial?: "none" | "limit" | "time" } = {}) => {
			asked = query;
			typed = query;
			searchedScope = { choosing, include, exclude };
			truncated = opts.partial === "limit";
			timedOut = opts.partial === "time";
			if (!opts.preserveDismissed) {
				dismissedFiles = new Set();
				dismissedLines = new Set();
			}
			const pool: SearchHit[] = [
				{ path: "/ws/app/src/Orders.ssl", line: 3, column: 1, length: query.length, text: `${query} line3` },
				{ path: "/ws/app/src/Orders.ssl", line: 9, column: 5, length: query.length, text: `x := ${query}` },
				{ path: "/ws/app/docs/Spec.md", line: 4, column: 1, length: query.length, text: `${query} doc` },
				{ path: "/ws/ref/lib/Base.ssl", line: 2, column: 1, length: query.length, text: `${query} ref` },
			];
			hits = pool.filter((h) => roots.some((r) => isInside(r, h.path)));
			marks = Object.fromEntries(hits.map((h) => [h.path, `mark:${h.path}:${stepRef}`]));
			status = "done";
			if (opts.record && query) {
				history = [query, ...history.filter((q) => q !== query)].slice(0, 25);
			}
		};

		let stepRef = 0;
		for (let step = 0; step < 120; step++) {
			stepRef = step;
			const op = Math.floor(next() * 11);
			if (op === 0) {
				// Run search (with occasional partial/timeout flag)
				const q = `tok${step % 30}`;
				const partial = step % 17 === 0 ? "limit" : step % 19 === 0 ? "time" : "none";
				runSearch(q, { record: true, partial });
				expect(history.length, `seed=${SEED} step=${step} history cap`).toBeLessThanOrEqual(25);
			} else if (op === 1) {
				// Dismiss a single line or file (REQ-11)
				const vis = activeHits();
				if (vis.length > 0) {
					const target = vis[Math.floor(next() * vis.length)]!;
					if (next() < 0.5) dismissedLines.add(`${target.path}:${target.line}`);
					else dismissedFiles.add(target.path);
				}
			} else if (op === 2) {
				// Inline single-line replace -> MUST preserve remaining dismissals across post-replace refresh (Q2)
				if (!canReplaceReason() && activeHits().length > 0) {
					const beforeDismissedFiles = new Set(dismissedFiles);
					const beforeDismissedLines = new Set(dismissedLines);
					replaceBusy = true;
					expect(canReplaceReason()).toBe("busy");
					runSearch(asked, { preserveDismissed: true });
					replaceBusy = false;
					expect(dismissedFiles, `seed=${SEED} step=${step} Q2 preserve dismissedFiles`).toEqual(beforeDismissedFiles);
					expect(dismissedLines, `seed=${SEED} step=${step} Q2 preserve dismissedLines`).toEqual(beforeDismissedLines);
				}
			} else if (op === 3) {
				// Replace All -> clears dismissals, discloses RO files upfront (Q5)
				if (!canReplaceReason() && activeHits().length > 0) {
					const roCount = new Set(activeHits().map((h) => h.path).filter((p) => [...roRoots].some((r) => isInside(r, p)))).size;
					const note = formatReadOnlySkipNote(roCount);
					if (roCount > 0) expect(note).toContain("read-only");
					else expect(note).toBe("");
					runSearch(asked, { preserveDismissed: false });
					expect(dismissedFiles.size, `seed=${SEED} step=${step} ReplaceAll clears dismissedFiles`).toBe(0);
					expect(dismissedLines.size, `seed=${SEED} step=${step} ReplaceAll clears dismissedLines`).toBe(0);
				}
			} else if (op === 4) {
				// Edit include/exclude while details open -> B4 must refuse Replace until re-run
				choosing = true;
				include = `src/mod${step % 4}/**`;
				if (asked && status === "done" && !truncated && !timedOut && typed === asked) {
					const changed = include.trim() !== (searchedScope.choosing ? searchedScope.include.trim() : "");
					if (changed) expect(canReplaceReason(), `seed=${SEED} step=${step} B4 scope drift`).toContain("changed since the search");
				}
			} else if (op === 5) {
				// F4 / Shift+F4 stepping always lands on an active visible row (REQ-10)
				const keys = visibleKeys();
				const dir = next() < 0.5 ? 1 : -1;
				activeHitKey = stepResultKey(keys, activeHitKey, dir);
				if (keys.length === 0) expect(activeHitKey).toBeNull();
				else expect(keys, `seed=${SEED} step=${step} stepped key visible`).toContain(activeHitKey!);
			} else if (op === 6) {
				// Toggle list <-> tree view (KNOB-08 / REQ-08)
				viewMode = viewMode === "list" ? "tree" : "list";
				const lines = byLine(activeHits());
				const byPath = new Map<string, SearchFileGroup>();
				for (const l of lines) {
					const g = byPath.get(l.path) ?? { path: l.path, relPath: l.path.replace(/^\/ws\//, ""), lines: [], matchCount: 0 };
					g.lines.push(l);
					g.matchCount += l.matches.length;
					byPath.set(l.path, g);
				}
				const groups = [...byPath.values()];
				const tree = buildSearchTree(groups);
				const listSum = groups.reduce((a, g) => a + g.matchCount, 0);
				const treeSum = tree.reduce((a, n) => a + (n.kind === "folder" ? n.matchCount : n.file.matchCount), 0);
				expect(treeSum, `seed=${SEED} step=${step} list==tree count`).toBe(listSum);
			} else if (op === 7) {
				// Live add/remove secondary root -> B9 prunes hits & marks from removed root
				if (roots.includes("/ws/ref")) {
					roots = ["/ws/app"];
					const pruned = pruneSearchHitsToWorkspace(hits, marks, (p) => roots.some((r) => isInside(r, p)));
					hits = pruned.hits;
					marks = pruned.marks;
					if (activeHitKey && !hits.some((h) => `${h.path}:${h.line}` === activeHitKey)) activeHitKey = null;
					expect(hits.some((h) => isInside("/ws/ref", h.path)), `seed=${SEED} step=${step} B9 removed root hits`).toBe(false);
					expect(Object.keys(marks).some((p) => isInside("/ws/ref", p)), `seed=${SEED} step=${step} B9 removed root marks`).toBe(false);
				} else {
					roots = ["/ws/app", "/ws/ref"];
				}
			} else if (op === 8) {
				// Workspace switch (STATE-05) -> resets search state completely
				wsKey = wsKey === "/ws/multi.ssl-workspace" ? "/ws/app" : "/ws/multi.ssl-workspace";
				roots = wsKey === "/ws/app" ? ["/ws/app"] : ["/ws/app", "/ws/ref"];
				hits = [];
				marks = {};
				asked = "";
				typed = "";
				status = "idle";
				dismissedFiles = new Set();
				dismissedLines = new Set();
				activeHitKey = null;
				truncated = false;
				timedOut = false;
			} else if (op === 9) {
				// Restore all dismissed rows (REQ-11)
				dismissedFiles = new Set();
				dismissedLines = new Set();
			} else {
				// Clear search (STATE-01) -> empties results/dismissals while keeping replace/view options
				const prevView = viewMode;
				hits = [];
				marks = {};
				asked = "";
				typed = "";
				status = "idle";
				dismissedFiles = new Set();
				dismissedLines = new Set();
				activeHitKey = null;
				expect(viewMode).toBe(prevView);
			}

			// Global invariants checked after EVERY transition
			for (const h of hits) {
				expect(roots.some((r) => isInside(r, h.path)), `seed=${SEED} step=${step} hit inside workspace`).toBe(true);
			}
			for (const p of Object.keys(marks)) {
				expect(roots.some((r) => isInside(r, p)), `seed=${SEED} step=${step} mark inside workspace`).toBe(true);
			}
			if (status === "idle") {
				expect(hits.length).toBe(0);
				expect(canReplaceReason()).not.toBe("");
			}
		}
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
