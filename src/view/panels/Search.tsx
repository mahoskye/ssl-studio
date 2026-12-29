// Workspace search, results grouped by file; and, from the same box, a
// replace across files. What would be replaced is shown in the results
// before anything is written, and nothing is written until it is confirmed.
// The search, the preview and the replace all find their matches with the
// one expression (src/shared/searchPattern.ts), so they agree.
import { shownPath } from "../../shared/osWords";
import { Icon } from "../Icon";
import { FileMark } from "../FileMark";
import { Menu, type MenuItem } from "../Menu";
import { createEffect, createMemo, createSignal, For, onCleanup, onFlush, Show, snapshot, untrack } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { monaco } from "../editor/monaco";
import { symbolPath } from "../editor/regions";
import { session } from "../lsp/session";
import type { DocFile, SearchHit } from "../../shared/protocol";
import { backend } from "../backend";
import { choose, quickPick } from "../dialogs";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { activePath, canonical, displayName, documents, fileChangedOnDisk, folderForPath, historyChanged, isInsideWorkspace, isPathReadOnly, isUntitled, notify, onWorkspaceFullReset, openFile, openToSide, relativeInWorkspace, save, saveAll, setState, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";
import { baseName, isInside, relativeTo } from "../../shared/paths";
import { csvDelimiterForPath, parseCsv } from "../../shared/csv";
import { createMultiRootFileFilter, folderPattern } from "../../shared/fileGlob";
import { frontMatter, HEADING, many, one, plainMarkdown } from "../../shared/frontMatter";
import { overlapsProtectedSpan, planLineBreadcrumb, protectedMarkdownSpans, type TextSpan } from "../../shared/menuBar";
import { DOC_FOLDERS, isCatalog, toneOf } from "../../shared/projectDocs";
import {
	applyPreserveCase,
	becomesFound,
	changedSinceSearch,
	folderScope,
	openBatches,
	replacePreviewTitle,
	replaceQuestion,
	replaceSearched,
	searchBoxMoved,
	SEARCH_LIMIT,
	SEARCH_LINE_WINDOW,
	type OpenText,
	type ReplaceEdit,
	type SearchOptions,
} from "../../shared/searchPattern";
import { outline } from "../../shared/outline";
import { workspaceTags } from "../../shared/tags";
import { codeMatchesRef, descendantTickets, scriptsForTicket, ticketForFile, ticketWork } from "../../shared/workContext";
import { recall, remember } from "../graph/canvas";
import { boxHistory } from "./boxHistory";
import { nodeLines, parsePlan } from "../plan/model";
import { docs } from "../project";
import { ticketAtHand } from "../projectDocs";
import { followMatches, matchesDue, matchesNow, placeOfMatch, type ListedHit, type Search as Followed } from "../searchReplacePlaces";
import { chooseFromMenu, type RowMenuEntry } from "./RowMenu";
import { focusRowsBelow, IconButton, Row, Rows, type Point } from "./Rows";
import { showPanel } from "./registry";
import {
	buildSearchTree,
	byFile,
	byLine,
	byParts,
	canPreviewReplaceLine,
	collectTreeFolderKeys,
	formatPlaceTrail,
	formatReadOnlySkipNote,
	markedColumns,
	parseDocFilterTokens,
	pruneSearchHitsToWorkspace,
	resolveSearchQuery,
	searchAltToggleKey,
	searchScopeMoved,
	searchShortfall,
	segments,
	shortfallBlocksReplace,
	shortfallCount,
	shouldRecoverSearchFocus,
	splitResultPath,
	stepResultKey,
	timedOutEmpty,
	type LineHit,
	type ParsedDocFilters,
	type SearchFileGroup,
	type SearchScopeKind,
	type SearchScopeSnapshot,
	type SearchTreeNode,
} from "./searchLines";

const count = (n: number, oneWord: string, manyWord = `${oneWord}s`) => `${n} ${n === 1 ? oneWord : manyWord}`;

/** Platform-aware shortcut label for Replace All (`Ctrl+Alt+Enter` on Win/Linux, `Cmd+Alt+Enter` on macOS; C3-Q1 / C3-D8). */
export const replaceAllShortcutLabel = (mac = isMacPlatform()): string => displayKeyForPlatform("ctrl+alt+enter", mac);

/** How much of a line is shown before its first match. */
const LEAD = 14;
const VIEW_MODE_KEY = "search.viewMode";

/** The row for replacing is open. Kept while the panel is away, as what was typed in it is. */
const [replacing, setReplacing] = createSignal(false);
/** The rows for which files to look in are open. */
const [choosing, setChoosing] = createSignal(false);
/** Restrict search results to currently open editor tabs (VS Code's Open Editors toggle). */
const [openEditorsOnly, setOpenEditorsOnly] = createSignal(false);
/** Preserve casing of each replaced match (VS Code's Preserve Case `AB`, Alt+P). */
const [preserveCase, setPreserveCase] = createSignal(false);
/** Honor default workspace excludes and `.gitignore` (VS Code's Use Exclude Settings and Ignore Files). */
const [useExcludes, setUseExcludes] = createSignal(true);
/** Tree view (nested compacted folders) vs flat file list, persisted across reloads. */
const [treeView, setTreeView] = createSignal(recall(VIEW_MODE_KEY) === "tree");
const [replacement, setReplacement] = createSignal("");
/** What is searched for on somebody else's word. */
type Asked = { query: string; preserveScope?: boolean; replacement?: string } & SearchOptions;
const [safeDocs, setSafeDocs] = createSignal(true);
const [include, setInclude] = createSignal("");
const [exclude, setExclude] = createSignal("");

/**
 * Shows the Search panel scoped to a specific folder (relative to workspace root). Both boxes are set, and shown:
 * what a scope chosen before was leaving out (the Code scope leaves out the documents) would go on being left out.
 */
export function findInFolder(relFolder: string) {
	const scope = folderScope(relFolder);
	setTicketScopeKey(null);
	setOpenEditorsOnly(false);
	setInclude(scope.include);
	setExclude(scope.exclude);
	setChoosing(true);
	setFocusTick((n) => n + 1);
	if (typed()) setScopeRunTick((n) => n + 1);
	showPanel("search");
}

/** Shows the Search panel with its row for replacing open. */
export function showReplace(seed?: string) {
	setReplacing(true);
	if (seed) {
		setRequest({ query: seed, preserveScope: true });
	} else {
		setFocusTick((n) => n + 1);
	}
	showPanel("search");
}

/** Shows Search, seeding from a selection if given or focusing and selecting the query box. */
export function focusSearch(seed?: string) {
	if (seed) {
		setRequest({ query: seed, preserveScope: true });
	} else {
		setFocusTick((n) => n + 1);
	}
	showPanel("search");
}

// The expression that is searched for is never run in the window. A regular expression can take minutes over one
// line ("(a+)+$" on a line of thirty letters), nothing can stop it once it runs, and while it runs here the
// window answers to nothing. It used to be run here for an open file with unsaved changes (to search it), for
// each row of the list (to show what a match would become), and for a replace in an open file. The backend runs
// it now, under its time budget, for the open files too (`backend.searchScan` with their texts); and what a
// replace does here is worked out from what that search found: where each match and its groups lie.

/** Makes the edits of a replace in an open file's text, as one undoable step. Says how many. */
export function replaceInModel(model: monaco.editor.ITextModel, edits: readonly ReplaceEdit[]): number {
	if (!edits.length) return 0;
	model.pushStackElement();
	model.pushEditOperations(
		[],
		edits.map((edit) => ({ range: new monaco.Range(edit.line, edit.column, edit.line, edit.column + edit.length), text: edit.text })),
		() => null,
	);
	model.pushStackElement();
	return edits.length;
}

/**
 * What a replace makes of one file's text, from the matches listed in it and under the Safe Docs guards: the
 * protected parts of a Markdown document are left and counted, and a `.plan.json` that would no longer be JSON is
 * left as it is. Null when the text is not the one that was searched last (`replaceSearched`). Every replace worked
 * out in the window comes through here: the preview, the check of a plan, and the replace in an open file.
 */
let activePreserveCase: boolean | null = null;
function replaceGuarded(path: string, text: string, listed: readonly SearchHit[] | undefined, with_: string, regex: boolean, protect: boolean, maxSamples: number) {
	const spans = protect && /\.(md|markdown)$/i.test(path) ? protectedMarkdownSpans(text) : null;
	return replaceSearched(text, untrack(marks)[path], listed, with_, regex, {
		skip: spans ? (match) => overlapsProtectedSpan(match.column, match.length, spans.get(match.line)) : undefined,
		json: protect && /\.plan\.json$/i.test(path),
		maxSamples,
		preserveCase: activePreserveCase ?? preserveCase(),
	});
}

/** The hits of each file, by the path the search gave it. */
function hitsByPath(hits: readonly ListedHit[]): Map<string, ListedHit[]> {
	const map = new Map<string, ListedHit[]>();
	for (const hit of hits) {
		const list = map.get(hit.path);
		if (list) list.push(hit);
		else map.set(hit.path, [hit]);
	}
	return map;
}

const [request, setRequest] = createSignal<Asked | null>(null);
const [focusTick, setFocusTick] = createSignal(0);
const [scopeRunTick, setScopeRunTick] = createSignal(0);
/** Consumes a pending `focusTick` once so sidebar remounts never replay stale focus triggers (D1 / C2-D2). */
export function consumeFocusTick(): boolean {
	if (!untrack(focusTick)) return false;
	setFocusTick(0);
	return true;
}
/** Consumes a pending `scopeRunTick` once so sidebar remounts never re-run Search and wipe dismissed rows (D1 / C2-D2). */
export function consumeScopeRunTick(): boolean {
	if (!untrack(scopeRunTick)) return false;
	setScopeRunTick(0);
	return true;
}
/** Read-only snapshot of pending Search trigger ticks (used by lifecycle regression tests). */
export const peekPendingTicks = () => ({ focus: focusTick(), scopeRun: scopeRunTick() });
/** Moves focus back to `#search-input` after reactive flush when a focused transient Search control unmounts or disables (C2-P2-D1). */
export function recoverSearchFocus(prev: Element | null, targetInput: HTMLInputElement | null | undefined) {
	const wasInSearch = Boolean(prev && prev.closest?.('[data-panel="search"]'));
	if (!wasInSearch) return;
	onFlush(() => {
		const active = document.activeElement;
		if (
			shouldRecoverSearchFocus({
				wasInSearch,
				prevConnected: Boolean(prev!.isConnected),
				activeIsBodyOrNull: !active || active === document.body,
				inputConnected: Boolean(targetInput?.isConnected),
			})
		) {
			targetInput!.focus();
		}
	});
}
/** Sets the typed Search box signal (used by lifecycle regression tests). */
export const setTypedForTest = (query: string) => void setTyped(query);
/** Sets the active ticket scope key signal (used by Primary-promotion regression tests, C2-D8). */
export const setTicketScopeForTest = (key: string | null) => void setTicketScopeKey(key);
/** Read-only snapshot of key Search state signals (used by Cycle 2 lifecycle regression tests). */
export const peekSearchStateForTest = () => ({
	typed: untrack(typed),
	asked: untrack(asked),
	hits: untrack(hits),
	ticketScopeKey: untrack(ticketScopeKey),
	choosing: untrack(choosing),
	include: untrack(include),
	exclude: untrack(exclude),
	replacing: untrack(replacing),
	status: untrack(status),
});
/** Shows the Search panel with this searched for: a table cell or code check asks where a value appears in code. With `replacement`, the row for it is open and filled in: what is replaced is still the user's to say. */
export function searchFor(query: string, options: Omit<Asked, "query"> = {}) {
	setRequest({ query, ...options });
	showPanel("search");
}

// What was searched for, how, and what was found: kept while the panel is away, with the replacement and the file
// patterns, so that coming back to it is coming back to the same search.
const [typed, setTyped] = createSignal("");
const [hits, setHits] = createSignal<ListedHit[]>([]);
/**
 * For each file with a hit, the mark of its text as it was searched (`textMark`). A replace is made in a file only
 * while its text still has that mark: the hits are places in the text that was searched. An open file that was
 * written in is searched again a moment later (`followMatches`).
 */
const [marks, setMarks] = createSignal<Record<string, string>>({});
/** Counts the searches made: what is worked out once for each of them goes by it. */
const [listings, setListings] = createSignal(0);

/** Files in the order of their paths, one folder of the workspace after the other. One without a file on disk comes last. */
function inPathOrder<T extends { path: string }>(of: readonly T[]): T[] {
	const ws = untrack(() => state.workspace);
	const folders = workspaceFolders(ws).map((folder) => folder.path);
	const parts = new Map<string, string[]>();
	for (const { path } of of) {
		if (parts.has(path)) continue;
		const owner = folderForPath(path, ws);
		parts.set(path, owner ? [String(folders.indexOf(owner.path)), ...relativeTo(owner.path, path).split(/[\\/]/)] : [String(folders.length), path]);
	}
	return [...of].sort((a, b) => byParts(parts.get(a.path)!, parts.get(b.path)!));
}

/** Lists what a search found, and no longer what the one before it did. */
function listFound(found: SearchHit[] = [], by?: Followed) {
	setHits(followMatches(found, by));
	setMarks(by ? Object.fromEntries(found.map(({ path }) => [path, by.marks[path]!])) : {});
	setListings((n) => n + 1);
}

/** An open file was written in and searched again: its matches stand where those before them stood in the list. */
function listFoundIn(path: string, found: ListedHit[], mark: string | undefined) {
	setMarks(({ [path]: _, ...others }) => (mark && found.length ? { ...others, [path]: mark } : others));
	setHits((all) => {
		const at = all.findIndex((hit) => hit.path === path);
		const others = all.filter((hit) => hit.path !== path);
		return (at < 0 ? inPathOrder([...others, ...found]) : others.toSpliced(at, 0, ...found)).slice(0, SEARCH_LIMIT);
	});
}
const [regex, setRegex] = createSignal(false);
const [caseSensitive, setCaseSensitive] = createSignal(false);
const [wholeWord, setWholeWord] = createSignal(false);
/** Where the panel stands: nothing asked yet, searching, the last search answered or failed. */
const [status, setStatus] = createSignal<"idle" | "busy" | "done" | "failed">("idle");
const [asked, setAsked] = createSignal("");
const [effectiveAsked, setEffectiveAsked] = createSignal("");
/** The switches and the files the results on screen were found with: a replace uses these, not what has been changed since. */
const [searched, setSearched] = createSignal<SearchOptions & { syntheticQuery?: boolean; openEditorsOnly?: boolean }>({});
/** The `files to include` / `files to exclude` scope that produced the current results (B4 scope-drift guard). */
const [searchedDetails, setSearchedDetails] = createSignal<SearchScopeSnapshot>({ choosing: false, include: "", exclude: "" });
const [failure, setFailure] = createSignal("");
const [docFilterNote, setDocFilterNote] = createSignal("");
/** True when post-filters (`heading:` / `task:`) narrowed results to specific lines within files. */
const [lineFiltered, setLineFiltered] = createSignal(false);
/** True when backend/dirty search hit `SEARCH_LIMIT` before post-filtering or deduping. */
const [truncated, setTruncated] = createSignal(false);
/** True when the backend's scan ran out of time: what is listed is only what was found in the files it got to. */
const [timedOut, setTimedOut] = createSignal(false);
/** The files the search was for, too, that were not looked in because `.gitignore` names them. */
const [ignoredFiles, setIgnoredFiles] = createSignal(0);
/** Active ticket key when scoped to an active ticket via explicit `paths` allowlist. */
const [ticketScopeKey, setTicketScopeKey] = createSignal<string | null>(null);
/** Re-entrancy guard for Replace All and Replace Preview flows. */
const [replaceActive, setReplaceActive] = createSignal(false);
let replaceBusy = false;
/** Monotonic ownership token so an abandoned Replace/Preview promise's `finally` never unlocks a newer workspace's lock (C3-D1). */
let replaceToken = 0;
/** The files and the matches, by their numbers, that were taken off the current list before Replace All. */
const [dismissedFiles, setDismissedFiles] = createSignal<Set<string>>(new Set());
const [dismissedMatches, setDismissedMatches] = createSignal<ReadonlySet<number>>(new Set());
/** Collapsed file and folder rows (`file:<path>`, `dir:<relDir>`) for the current search session. */
const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
/** The number of the first match of the row that one is at. */
const [activeMatch, setActiveMatch] = createSignal<number | null>(null);
/** Optional single-file or single-line scope handed to `executeReplace` by inline row Replace buttons. */
let pendingReplaceTarget: { path: string; line?: number } | null = null;
/** Preserves remaining dismissed files/lines across the refresh right after an inline single-line/file replace (Q2). */
let keepDismissedOnNextRun = false;
/** Active debounce timer for live typing search, cleared on workspace switch, unmount, or explicit run. */
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
function clearDebounce() {
	if (debounceTimer !== null) {
		clearTimeout(debounceTimer);
		debounceTimer = null;
	}
}
/** Document-level Markdown protected-span cache for open editors keyed by canonical path and model version. */
const openMdSpanCache = new Map<string, { version: number; spans: Map<number, TextSpan[]> }>();
let latest = 0;
let lastWorkspaceKey: string | undefined;
let lastPrimaryRoot: string | undefined;
let lastFolderSig: string | undefined;
let lastWorkspaceRoots = new Set<string>();

// Synchronously clear workspace-scoped search state on full workspace switch/close (C2-D5),
// while preserving active query & hits across live mutations like Save Workspace As… and Primary switches.
onWorkspaceFullReset(() => {
	lastWorkspaceKey = undefined;
	lastPrimaryRoot = undefined;
	lastFolderSig = undefined;
	lastWorkspaceRoots = new Set<string>();
	resetSearchState();
});

/** Steps forward (F4) or backward (Shift+F4) through visible search results from anywhere in the IDE. */
export function stepSearchResult(dir: 1 | -1): boolean {
	if (matchesDue()) {
		void matchesNow().then(() => stepSearchResult(dir) || notify("No search results to navigate."));
		return true;
	}
	const ws = snapshot(state).workspace;
	const keepPath = (p: string) => isUntitled(p) || isInsideWorkspace(p, ws);
	const pruned = pruneSearchHitsToWorkspace(untrack(hits), untrack(marks), keepPath);
	if (pruned.pruned) {
		setHits(pruned.hits);
		setMarks(pruned.marks);
	}
	const skipFiles = untrack(dismissedFiles);
	const skipMatches = untrack(dismissedMatches);
	let lines = byLine(pruned.hits.filter((h) => !skipFiles.has(canonical(h.path)) && !skipMatches.has(h.id)));
	if (!lines.length) return false;
	const active = untrack(activeMatch);
	let here = lines.find((l) => l.matches.some((match) => match.id === active));
	const stood = active !== null && !here ? placeOfMatch(active) : undefined;
	if (stood && keepPath(stood.path)) {
		// The match that one is at is no longer listed: it is gone on from where it was.
		here = { ...stood, text: "", matches: [] };
		const next = lines.findIndex((l) => l.path === stood.path && (l.line > stood.line || (l.line === stood.line && l.matches[0]!.column >= stood.column)));
		lines = inPathOrder(lines.toSpliced(next < 0 ? lines.length : next, 0, here));
	}
	let ordered: LineHit[];
	if (untrack(treeView)) {
		const byPath = new Map<string, LineHit[]>();
		for (const line of lines) {
			const arr = byPath.get(line.path);
			if (arr) arr.push(line);
			else byPath.set(line.path, [line]);
		}
		const fileGroups: SearchFileGroup[] = [...byPath].map(([path, fileLines]) => ({
			path,
			relPath: isUntitled(path) ? displayName(path) : relativeInWorkspace(path, ws),
			lines: fileLines,
			matchCount: fileLines.reduce((n, l) => n + l.matches.length, 0),
		}));
		ordered = [];
		const walk = (nodes: readonly SearchTreeNode[]) => {
			for (const node of nodes) {
				if (node.kind === "folder") walk(node.children);
				else ordered.push(...node.file.lines);
			}
		};
		walk(buildSearchTree(fileGroups));
	} else {
		ordered = lines;
	}
	const keyOf = (l: LineHit) => (l === here ? "here" : String(l.matches[0]!.id));
	const nextKey = stepResultKey(ordered.map(keyOf), here ? "here" : null, dir);
	const target = ordered.find((l) => keyOf(l) === nextKey)!;
	const first = target.matches[0]!;
	setActiveMatch(first.id!);
	// Expand its file (and any ancestor folders in tree view) so the active row is visible in the panel.
	setCollapsed((prev) => {
		if (!prev.size) return prev;
		const next = new Set(prev);
		next.delete(`file:${target.path}`);
		const relPath = isUntitled(target.path) ? "" : relativeInWorkspace(target.path, ws).replace(/\\/g, "/");
		const parts = relPath.split("/").slice(0, -1);
		let acc = "";
		for (const part of parts) {
			acc = acc ? `${acc}/${part}` : part;
			next.delete(`dir:${acc}`);
		}
		return next;
	});
	void openFile(target.path, {
		preview: true,
		reveal: { line: target.line, column: first.column, endLine: target.line, endColumn: first.column + first.length },
	});
	return true;
}

/** Copies text to the clipboard using the app's native bridge with browser fallback. */
async function copyTextLocal(text: string, said: string) {
	const copied = (await backend.clipboard(text).catch(() => false)) || (await navigator.clipboard?.writeText(text).then(() => true, () => false));
	notify(copied ? said : `Could not reach the clipboard. It was: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`, copied ? "info" : "error");
}

/** Clears workspace-scoped Search state whenever the open workspace changes (A -> B). */
export function resetSearchState() {
	clearDebounce();
	latest++;
	replaceToken++;
	replaceBusy = false;
	activePreserveCase = null;
	pendingReplaceTarget = null;
	keepDismissedOnNextRun = false;
	setRequest(null);
	setFocusTick(0);
	setScopeRunTick(0);
	setReplaceActive(false);
	listFound();
	setStatus("idle");
	setAsked("");
	setEffectiveAsked("");
	setSearched({});
	setSearchedDetails({ choosing: false, include: "", exclude: "" });
	setFailure("");
	setDocFilterNote("");
	setLineFiltered(false);
	setTruncated(false);
	setTimedOut(false);
	setIgnoredFiles(0);
	setDismissedFiles(new Set<string>());
	setDismissedMatches(new Set<number>());
	setCollapsed(new Set<string>());
	setActiveMatch(null);
	setTicketScopeKey(null);
	setOpenEditorsOnly(false);
	setUseExcludes(true);
	setInclude("");
	setExclude("");
	setChoosing(false);
	openMdSpanCache.clear();
}

// --- Search query history (persisted across reloads) ---------------------------
const searches = boxHistory("search.history");
const replacements = boxHistory("search.replacements");
/** A search typed is kept once it has stood this long, or the box is left: not each word on the way to it. */
const STANDS_MS = 2000;
let standing: ReturnType<typeof setTimeout> | undefined;
/** ArrowUp and ArrowDown (also with Alt) in one of the two boxes. True when the box holds another text now. */
function stepThrough(history: ReturnType<typeof boxHistory>, e: KeyboardEvent & { currentTarget: HTMLInputElement }): boolean {
	if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return false;
	const text = e.key === "ArrowUp" ? history.older(e.currentTarget.value) : history.newer();
	if (text === undefined) return false;
	e.preventDefault();
	e.currentTarget.value = text;
	return true;
}

// --- Expanded metadata search grammar ----------------------------------------

const normStatus = (s?: string) => (s ?? "").toLowerCase().replace(/[-_]+/g, " ").trim();

const GROUP_ALIASES: Record<string, string> = {
	spec: "specs",
	specs: "specs",
	ticket: "tickets",
	tickets: "tickets",
	plan: "plans",
	plans: "plans",
	registry: "registries",
	registries: "registries",
	schema: "schema",
	schemas: "schema",
	knowledge: "knowledge",
	doc: "docs",
	docs: "docs",
	project: "project",
};

const KIND_ALIASES: Record<string, string> = {
	decision: "decisions",
	decisions: "decisions",
	adr: "decisions",
	question: "questions",
	questions: "questions",
	snippet: "snippets",
	snippets: "snippets",
	database: "database",
	interface: "interfaces",
	interfaces: "interfaces",
	file: "files",
	files: "files",
};

const TASK_OPEN_RE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)+\[ \]/;
const TASK_DONE_RE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)+\[[xX]\]/;
const TASK_ANY_RE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)+\[[ xX]\]/;

function docPropValues(doc: DocFile, key: string): string[] {
	switch (key) {
		case "owner":
			return doc.owner ? [doc.owner] : [];
		case "reviewer":
			return doc.reviewer ? [doc.reviewer] : [];
		case "release":
			return doc.release ? [doc.release] : [];
		case "priority":
			return doc.priority ? [doc.priority] : [];
		case "version":
			return doc.version ? [doc.version] : [];
		case "approved-by":
		case "approvedby":
			return doc.approvedBy ? [doc.approvedBy] : [];
		case "approved-date":
		case "approveddate":
			return doc.approvedDate ? [doc.approvedDate] : [];
		case "change-control":
		case "changecontrol":
			return doc.changeControl ? [doc.changeControl] : [];
		case "gxp-impact":
		case "gxpimpact":
			return doc.gxpImpact ? [doc.gxpImpact] : [];
		case "source":
			return doc.source ? [doc.source] : [];
		case "blocks":
			return doc.blocks ?? [];
		case "blocked-by":
		case "blockedby":
			return doc.blockedBy ?? [];
		case "supersedes":
			return doc.supersedes ?? [];
		case "superseded-by":
		case "supersededby":
			return doc.supersededBy ?? [];
		default:
			return [];
	}
}

function docMatchesMetadata(doc: DocFile, parsed: ParsedDocFilters): boolean {
	if (!doc.exists || isCatalog(doc)) return false;
	if (parsed.tags.length) {
		const dTags = (doc.tags ?? []).map((t) => t.toLowerCase());
		if (!parsed.tags.every((wanted) => dTags.includes(wanted.toLowerCase()))) return false;
	}
	if (parsed.statuses.length) {
		const dNorm = normStatus(doc.status);
		const dTone = toneOf(doc.status);
		if (!parsed.statuses.every((wanted) => dNorm === normStatus(wanted) || dTone === normStatus(wanted))) return false;
	}
	if (parsed.tickets.length) {
		const keys = new Set<string>(
			[
				doc.ticket,
				...(doc.tickets ?? []),
				doc.pairedPlan?.ticket,
				...(doc.forTickets?.map((t) => t.key) ?? []),
			]
				.filter((k): k is string => Boolean(k))
				.map((k) => k.toLowerCase()),
		);
		if (!parsed.tickets.every((wanted) => keys.has(wanted.toLowerCase()))) return false;
	}
	if (parsed.parents.length) {
		const p = (doc.parent ?? "").toLowerCase();
		if (!parsed.parents.every((wanted) => p === wanted.toLowerCase())) return false;
	}
	if (parsed.groups.length) {
		if (!parsed.groups.some((g) => (GROUP_ALIASES[g] ?? g) === doc.group.toLowerCase())) return false;
	}
	if (parsed.kinds.length) {
		const k = (doc.kind ?? "").toLowerCase();
		const g = doc.group.toLowerCase();
		if (!parsed.kinds.some((wanted) => {
			const norm = KIND_ALIASES[wanted] ?? wanted;
			return k === norm || (!k && (GROUP_ALIASES[wanted] ?? wanted) === g);
		})) return false;
	}
	if (parsed.props.length) {
		for (const { key, value } of parsed.props) {
			const vals = docPropValues(doc, key);
			const wanted = value.toLowerCase();
			if (!vals.some((v) => v.toLowerCase() === wanted || v.toLowerCase().includes(wanted))) return false;
		}
	}
	return true;
}

/** Reads a file's text from an open editor buffer when available, else from disk. */
async function currentTextFor(path: string): Promise<string> {
	const at = canonical(path);
	const open = documents.get(at);
	if (open && !open.binary) return open.model.getValue();
	if (!isUntitled(at) && !isInsideWorkspace(at, snapshot(state).workspace)) return "";
	return backend.read(path).then((r) => (r.binary ? "" : r.text), () => "");
}

/** Computes a `Row Key · Column` breadcrumb for a matched line/column inside a CSV/TSV/TAB file. */
function csvBreadcrumbForLine(text: string, lineNumber: number, matchCol: number, path?: string): string {
	const table = parseCsv(text, path ? { prefer: csvDelimiterForPath(path) } : undefined);
	if (!table.header.length) return "";
	// Compute 0-based char offset of each 1-based line start.
	const lineStarts: number[] = [0];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "\n") lineStarts.push(i + 1);
	}
	const lineStart = lineStarts[lineNumber - 1];
	if (lineStart === undefined) return "";
	const offset = lineStart + Math.max(0, matchCol - 1);

	const colNameAt = (idx: number) => table.header[idx]?.text.trim() || `Col ${idx + 1}`;
	const colInCells = (cells: { start: number; end: number }[]) => {
		let best = 0;
		for (let c = 0; c < cells.length; c++) {
			const cell = cells[c]!;
			if (offset >= cell.start && offset <= cell.end) return c;
			if (cell.start <= offset) best = c;
		}
		return best;
	};

	const headStart = table.header[0]?.start ?? 0;
	const headEnd = table.header[table.header.length - 1]?.end ?? 0;
	if (offset >= headStart && offset <= headEnd) {
		return `Header · ${colNameAt(colInCells(table.header))}`;
	}

	for (let r = 0; r < table.rows.length; r++) {
		const row = table.rows[r]!;
		if (!row.length) continue;
		const rowStart = row[0]!.start;
		const rowEnd = row[row.length - 1]!.end;
		if (offset >= rowStart && offset <= rowEnd) {
			const rawKey = row[0]?.text.trim() || row.find((c) => c.text.trim())?.text.trim() || `Row ${r + 1}`;
			const rowKey = rawKey.length > 28 ? `${rawKey.slice(0, 27)}…` : rawKey;
			return `${rowKey} · ${colNameAt(colInCells(row))}`;
		}
	}
	return "";
}

// The project's folders as patterns, said as any folder to search in is (folderPattern): a folder's name is not a
// pattern, and one that opens with a dot keeps it. "" where the folder is the workspace's own.
const docsGlob = () => folderPattern(state.project?.docs ?? "docs");
const plansGlob = () => folderPattern(state.project?.plans ?? "design");
const schemaGlob = () => folderPattern(state.project?.schema ?? "schema");
/**
 * What a search leaves out to look in code only: the Code scope's own words. The other panels that search the code
 * (a document's "Find in code", a schema name's uses) ask for it here, so that the search they start is the Code
 * scope and its chip lights; each used to write the list for itself, and the lists had come apart.
 */
export const codeExcludeGlob = () =>
	[
		docsGlob() || `${DOC_FOLDERS.tickets}/**, ${DOC_FOLDERS.specs}/**, ${DOC_FOLDERS.knowledge}/**, ${DOC_FOLDERS.registries}/**`,
		plansGlob(),
		schemaGlob(),
		"README.md",
		"AGENTS.md",
		"**/INDEX.md",
	]
		.filter(Boolean)
		.join(", ");
const docsIncludeGlob = () =>
	[
		docsGlob() || `${DOC_FOLDERS.tickets}/**, ${DOC_FOLDERS.specs}/**, ${DOC_FOLDERS.knowledge}/**, ${DOC_FOLDERS.registries}/**`,
		plansGlob(),
		schemaGlob(),
		"*.md",
	]
		.filter(Boolean)
		.join(", ");
/** What a search looks in to look in the project's documents only, or every Markdown file where the documents are the workspace's own folder. */
export const docsFolderGlob = () => docsGlob() || "**/*.md";

export type SearchTestHooks = {
	replaceAll: () => Promise<void>;
	previewReplace: () => Promise<void>;
	replaceInFile: (path: string) => void;
	replaceInLine: (path: string, line: number) => void;
	onSearchShortcut: (e: KeyboardEvent) => boolean;
	toggleOpenEditorsOnly: () => void;
	setReplacement: (val: string) => void;
};

export function Search(props?: { initialInputEl?: HTMLInputElement | null; onTestHooks?: (hooks: SearchTestHooks) => void }) {
	let input = (props?.initialInputEl ?? undefined) as HTMLInputElement;
	const keepFocusInSearch = (prev: Element | null = document.activeElement) => recoverSearchFocus(prev, input);

	const currentWsKey = createMemo(() => workspaceKey() ?? "");
	const currentWsRoots = createMemo(() => workspaceFolders().map((f) => canonical(f.path)));
	const currentPrimaryRoot = createMemo(() => canonical(state.workspace?.root ?? ""));
	createEffect(
		() => [currentWsKey(), currentWsRoots(), currentPrimaryRoot()] as const,
		([nextKey, nextRoots, nextPrimary]) => {
			const primaryChanged = lastPrimaryRoot !== undefined && nextPrimary !== lastPrimaryRoot;
			if (lastWorkspaceKey === undefined) {
				lastWorkspaceKey = nextKey;
				lastWorkspaceRoots = new Set(nextRoots);
				lastPrimaryRoot = nextPrimary;
				if (primaryChanged) setTicketScopeKey(null);
				return;
			}
			if (nextKey !== lastWorkspaceKey) {
				const overlaps =
					Boolean(nextKey) &&
					lastWorkspaceRoots.size > 0 &&
					nextRoots.some((r) => lastWorkspaceRoots.has(r));
				lastWorkspaceKey = nextKey;
				lastWorkspaceRoots = new Set(nextRoots);
				lastPrimaryRoot = nextPrimary;
				// Preserve active results across live key transitions sharing open roots (Save Workspace As…, untitled Primary switch);
				// reset cleanly when closing or switching to an unrelated workspace (C2-D5).
				if (!overlaps) {
					lastFolderSig = undefined;
					resetSearchState();
				} else if (primaryChanged) {
					setTicketScopeKey(null);
				}
			} else {
				lastWorkspaceRoots = new Set(nextRoots);
				lastPrimaryRoot = nextPrimary;
				if (primaryChanged) setTicketScopeKey(null);
			}
		},
	);
	const currentFolderSig = createMemo(() =>
		(state.workspace?.folders ?? (state.workspace ? [{ path: state.workspace.root }] : []))
			.map((f) => canonical(f.path))
			.join("\n"),
	);
	createEffect(
		() => currentFolderSig(),
		(sig) => {
			if (lastFolderSig === undefined) {
				lastFolderSig = sig;
				return;
			}
			if (sig === lastFolderSig) return;
			lastFolderSig = sig;
			// When a secondary folder is removed in place in a multi-root workspace, drop stale out-of-workspace hits.
			const ws = snapshot(state).workspace;
			const keepPath = (p: string) => isUntitled(p) || isInsideWorkspace(p, ws);
			const next = untrack(() => pruneSearchHitsToWorkspace(hits(), marks(), keepPath));
			if (next.pruned) {
				setHits(next.hits);
				setMarks(next.marks);
			}
		},
	);

	const folderRelFor = (absPath: string): string => {
		const owner = folderForPath(absPath);
		if (owner) return relativeTo(owner.path, absPath).replace(/\\/g, "/");
		const root = state.workspace?.root;
		return root ? relativeTo(root, absPath).replace(/\\/g, "/") : relativeInWorkspace(absPath).replace(/\\/g, "/");
	};

	const [workspaceFiles] = createAsyncQuery(
		() => (state.workspace?.root ? `${workspaceResetEpoch()}#${workspaceKey()}#${state.treeVersion}` : false),
		() => backend.files().catch(() => [] as string[]),
	);

	const activeTicketScope = createMemo(() => {
		const root = state.workspace?.root;
		const allDocs = docs();
		const key = state.settings.activeTicket?.trim() || ticketForFile(allDocs, activePath(), root) || ticketAtHand();
		if (!key) return null;
		const found = allDocs.find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
		if (!found) return null;
		const descendants = descendantTickets(allDocs, key);
		const allWs = workspaceFiles() ?? [];
		const pathSet = new Set<string>();
		const addRel = (absPath: string) => {
			if (!root || !isInside(root, absPath)) return;
			const canonPath = canonical(absPath);
			if (canonPath) pathSet.add(canonPath);
		};
		const addTicketTree = (ticketDoc: typeof found) => {
			addRel(ticketDoc.path);
			if (ticketDoc.ticketFolder) {
				for (const filePath of allWs) {
					if (isInside(ticketDoc.ticketFolder, filePath)) addRel(filePath);
				}
				for (const [docPath] of documents) {
					if (isInside(ticketDoc.ticketFolder, docPath)) addRel(docPath);
				}
			}
			const tKey = ticketDoc.ticket;
			if (!tKey) return;
			for (const group of ticketWork(allDocs, tKey)) {
				if (group.kind === "ticket") continue;
				for (const ref of group.files) addRel(ref.path);
			}
		};
		addTicketTree(found);
		for (const desc of descendants) addTicketTree(desc);
		// Resolve referenced scripts across the ticket & all descendant tickets against real workspace paths.
		const refs = scriptsForTicket(allDocs, key, { includeDescendants: true });
		let resolvedScripts = 0;
		if (refs.length) {
			for (const filePath of allWs) {
				if (refs.some((ref) => codeMatchesRef(filePath, ref, root))) {
					addRel(filePath);
					resolvedScripts++;
				}
			}
		}
		const extras = [
			descendants.length ? `${descendants.length} sub-${descendants.length === 1 ? "ticket" : "tickets"}` : "",
			resolvedScripts ? `${resolvedScripts} ${resolvedScripts === 1 ? "script" : "scripts"}` : "",
		].filter(Boolean);
		return {
			key,
			paths: [...pathSet],
			tip: `Search ${key}${extras.length ? ` (${extras.join(", ")})` : ""}, its folder, and all linked specs/plans/decisions`,
		};
	});

	const activeTicketKey = () => {
		const ticket = ticketScopeKey();
		return ticket && activeTicketScope()?.key === ticket ? ticket : null;
	};
	const scopeActive = (inc: string, exc = "") =>
		!activeTicketKey() && !openEditorsOnly() && (choosing() ? include().trim() === inc && exclude().trim() === exc : !inc && !exc);
	const inCodeScope = () => scopeActive("", codeExcludeGlob());
	const inDocsScope = () => scopeActive(docsIncludeGlob(), "");

	onCleanup(clearDebounce);

	type RunOverrides = {
		query?: string;
		regex?: boolean;
		caseSensitive?: boolean;
		wholeWord?: boolean;
		choosing?: boolean;
		include?: string;
		exclude?: string;
		ticketScopeKey?: string | null;
		openEditorsOnly?: boolean;
		useExcludes?: boolean;
		record?: boolean;
	};

	const run = async (overrides: RunOverrides = {}) => {
		clearDebounce();
		const rawQuery = overrides.query ?? input.value;
		const prevAsked = asked();
		const mine = ++latest;
		const startRoot = state.workspace?.root;
		setDocFilterNote("");
		setLineFiltered(false);
		setTruncated(false);
		setTimedOut(false);
		setIgnoredFiles(0);
		if (!rawQuery) {
			listFound();
			setAsked("");
			setEffectiveAsked("");
			setStatus("idle");
			setSearched({});
			setSearchedDetails({ choosing: false, include: "", exclude: "" });
			setFailure("");
			setDismissedFiles(new Set<string>());
			setDismissedMatches(new Set<number>());
			keepDismissedOnNextRun = false;
			setCollapsed(new Set<string>());
			setActiveMatch(null);
			keepFocusInSearch();
			return;
		}
		const prevActive = document.activeElement;
		const startWsKey = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		const sameWorkspace = () => state.workspace?.root === startRoot && workspaceKey() === startWsKey && workspaceResetEpoch() === startEpoch;
		const keepDismissed = keepDismissedOnNextRun;
		keepDismissedOnNextRun = false;
		if (!keepDismissed) {
			setDismissedFiles(new Set<string>());
			setDismissedMatches(new Set<number>());
		}
		if (rawQuery !== prevAsked) {
			setCollapsed(new Set<string>());
			setActiveMatch(null);
		}
		clearTimeout(standing);
		if (overrides.record !== false) (searches.leave(), searches.add(rawQuery));
		else standing = setTimeout(() => untrack(asked) === rawQuery && searches.add(rawQuery), STANDS_MS);
		setStatus("busy");
		setAsked(rawQuery);
		keepFocusInSearch(prevActive);

		const curChoosing = overrides.choosing ?? choosing();
		const curInclude = overrides.include ?? include();
		const curExclude = overrides.exclude ?? exclude();
		const curTicketScopeKey = overrides.ticketScopeKey !== undefined ? overrides.ticketScopeKey : ticketScopeKey();
		const curOpenOnly = overrides.openEditorsOnly ?? openEditorsOnly();
		const curUseExcludes = overrides.useExcludes ?? useExcludes();
		const curRegex = overrides.regex ?? regex();
		const curCaseSensitive = overrides.caseSensitive ?? caseSensitive();
		const curWholeWord = overrides.wholeWord ?? wholeWord();

		const baseInclude = curChoosing ? curInclude : "";
		const baseExclude = curChoosing ? curExclude : "";
		const activeTicket = curTicketScopeKey && activeTicketScope()?.key === curTicketScopeKey ? activeTicketScope() : null;
		const isScopeActive = (inc: string, exc = "") =>
			!curTicketScopeKey && !curOpenOnly && (curChoosing ? curInclude.trim() === inc && curExclude.trim() === exc : !inc && !exc);
		const scopeKind: SearchScopeKind = isScopeActive("", codeExcludeGlob())
			? "code"
			: isScopeActive(docsIncludeGlob(), "")
				? "docs"
				: activeTicket
					? "ticket"
					: curOpenOnly || baseInclude.trim() || baseExclude.trim()
						? "custom"
						: "all";

		const preParsed = !curRegex && scopeKind !== "code" ? parseDocFilterTokens(rawQuery) : undefined;
		const customMatchedByPath = new Map<string, Record<string, string | string[]>>();
		const keysSeen = new Set<string>();

		if (preParsed?.customProps.length) {
			const mdDocs = docs().filter((d) => d.exists && !isCatalog(d) && /\.(md|markdown)$/i.test(d.path)).slice(0, 200);
			await Promise.all(
				mdDocs.map(async (d) => {
					const text = await currentTextFor(d.path);
					if (!text) return;
					const fm = frontMatter(text).values;
					if (Object.keys(fm).length) {
						customMatchedByPath.set(canonical(d.path), fm);
						for (const k of Object.keys(fm)) keysSeen.add(k.toLowerCase());
					}
				}),
			);
			if (mine !== latest || !sameWorkspace()) return;
		}

		const resolved = resolveSearchQuery({
			rawQuery,
			regex: curRegex,
			caseSensitive: curCaseSensitive,
			wholeWord: curWholeWord,
			scope: scopeKind,
			knownCustomKeys: keysSeen,
			parsed: preParsed,
		});

		const { parsed, activeCustomProps, effectiveQuery, effectiveRegex, effectiveCase, effectiveWhole, syntheticQuery, hasDocMetaFilters, hasHeadingFilter, hasTaskFilter } = resolved;
		let effectiveInclude = baseInclude;
		let effectiveExclude = baseExclude;
		let effectivePaths: string[] | undefined = activeTicket ? activeTicket.paths : undefined;

		const filterNotes: string[] = [
			...parsed.tags.map((t) => `tag:${t}`),
			...parsed.statuses.map((s) => `status:${s}`),
			...parsed.tickets.map((t) => `ticket:${t}`),
			...parsed.parents.map((p) => `parent:${p}`),
			...parsed.groups.map((g) => `group:${g}`),
			...parsed.kinds.map((k) => `kind:${k}`),
			...parsed.props.map((p) => `${p.key}:${p.value}`),
			...activeCustomProps.map((p) => `${p.key}:${p.value}`),
			...parsed.headings.map((h) => `heading:${h}`),
			...parsed.tasks.map((t) => `task:${t}`),
		];

		let allowedDocSet: Set<string> | null = null;

		if (hasDocMetaFilters) {
			let matchedDocs = docs().filter((d) => docMatchesMetadata(d, parsed));
			if (activeCustomProps.length) {
				matchedDocs = matchedDocs.filter((d) => {
					const fm = customMatchedByPath.get(canonical(d.path));
					if (!fm) return false;
					return activeCustomProps.every(({ key, value }) => {
						const rawVal = fm[key];
						if (rawVal === undefined) return false;
						const wanted = value.toLowerCase();
						const list = many(rawVal);
						const joined = one(rawVal).toLowerCase();
						return joined === wanted || joined.includes(wanted) || list.some((item) => item.toLowerCase() === wanted || item.toLowerCase().includes(wanted));
					});
				});
			}
			if (hasHeadingFilter || hasTaskFilter) {
				matchedDocs = matchedDocs.filter((d) => /\.(md|markdown)$/i.test(d.path));
			}
			// Intersect with active ticket paths or include/exclude scope instead of overwriting them (canonical paths avoid multi-root collisions, C3-D4).
			if (effectivePaths !== undefined) {
				const ticketPathSet = new Set(effectivePaths.map((p) => canonical(p)));
				matchedDocs = matchedDocs.filter((d) => ticketPathSet.has(canonical(d.path)));
			}
			if (baseInclude.trim() || baseExclude.trim()) {
				const scopeFilter = createMultiRootFileFilter(baseInclude, baseExclude);
				matchedDocs = matchedDocs.filter((d) => scopeFilter(folderRelFor(d.path), relativeInWorkspace(d.path).replace(/\\/g, "/")));
			}
			setDocFilterNote(`${filterNotes.join(" ")} (${matchedDocs.length} ${matchedDocs.length === 1 ? "doc" : "docs"})`);
			if (!matchedDocs.length) {
				listFound();
				setTruncated(false);
				setSearched({ regex: effectiveRegex, caseSensitive: effectiveCase, wholeWord: effectiveWhole, ...(syntheticQuery ? { syntheticQuery: true } : {}), ...(curOpenOnly ? { openEditorsOnly: true } : {}) });
				setSearchedDetails({ choosing: curChoosing, include: curInclude, exclude: curExclude });
				setStatus("done");
				return;
			}
			allowedDocSet = new Set(matchedDocs.map((d) => canonical(d.path)));
			effectivePaths = matchedDocs.map((d) => canonical(d.path));
			effectiveInclude = "";
			effectiveExclude = "";
		} else if (hasHeadingFilter || hasTaskFilter) {
			setDocFilterNote(filterNotes.join(" "));
			if (effectivePaths !== undefined) {
				effectivePaths = effectivePaths.filter((p) => /\.(md|markdown)$/i.test(p));
			} else if (!effectiveInclude.trim()) {
				effectiveInclude = "*.md, *.markdown";
			}
		}

		// Restrict to currently open editor tabs when VS Code's "Search only in Open Editors" toggle is active.
		const openTabSet = curOpenOnly ? new Set(state.groups.flatMap((g) => g.tabs).map(canonical)) : null;
		if (openTabSet) {
			const openFilter = createMultiRootFileFilter(effectiveInclude, effectiveExclude);
			const openCanonPaths: string[] = [];
			let hasOpenUntitled = false;
			for (const tabPath of openTabSet) {
				const doc = documents.get(tabPath);
				if (doc?.binary) continue;
				if (allowedDocSet && !allowedDocSet.has(tabPath)) continue;
				if (isUntitled(tabPath)) {
					if (!baseInclude.trim() && !hasDocMetaFilters && !hasHeadingFilter && !hasTaskFilter) hasOpenUntitled = true;
					continue;
				}
				if (isInsideWorkspace(tabPath)) {
					const relPath = relativeInWorkspace(tabPath).replace(/\\/g, "/");
					if (!openFilter(folderRelFor(tabPath), relPath)) continue;
					if ((hasHeadingFilter || hasTaskFilter) && !/\.(md|markdown)$/i.test(relPath)) continue;
					openCanonPaths.push(tabPath);
				}
			}
			if (effectivePaths !== undefined) {
				const openSet = new Set(openCanonPaths);
				effectivePaths = effectivePaths.filter((p) => openSet.has(canonical(p)));
			} else {
				effectivePaths = openCanonPaths;
			}
			effectiveInclude = "";
			effectiveExclude = "";
			if (!effectivePaths.length && !hasOpenUntitled) {
				listFound();
				setTruncated(false);
				setSearched({ regex: effectiveRegex, caseSensitive: effectiveCase, wholeWord: effectiveWhole, paths: [], ...(syntheticQuery ? { syntheticQuery: true } : {}), openEditorsOnly: true });
				setSearchedDetails({ choosing: curChoosing, include: curInclude, exclude: curExclude });
				setEffectiveAsked(effectiveQuery);
				setLineFiltered(hasHeadingFilter || hasTaskFilter);
				setStatus("done");
				return;
			}
		}

		const backendOptions: SearchOptions = {
			regex: effectiveRegex,
			caseSensitive: effectiveCase,
			wholeWord: effectiveWhole,
			...(effectiveInclude ? { include: effectiveInclude } : {}),
			...(effectiveExclude ? { exclude: effectiveExclude } : {}),
			...(effectivePaths !== undefined ? { paths: effectivePaths } : {}),
			...(curUseExcludes ? {} : { useExcludes: false }),
		};
		setSearched({ ...backendOptions, ...(syntheticQuery ? { syntheticQuery: true } : {}), ...(curOpenOnly ? { openEditorsOnly: true } : {}) });
		setSearchedDetails({ choosing: curChoosing, include: curInclude, exclude: curExclude });
		setEffectiveAsked(effectiveQuery);
		setLineFiltered(hasHeadingFilter || hasTaskFilter);

		/** Of what was found, the lines that `heading:` and `task:` ask for (only Markdown files have such lines). */
		const onSuchLines = async (found: SearchHit[]): Promise<SearchHit[]> => {
			if (!hasHeadingFilter && !hasTaskFilter) return found;
			const texts = new Map<string, string[]>();
			const filtered: SearchHit[] = [];
			for (const h of found) {
				if (!/\.(md|markdown)$/i.test(h.path)) continue;
				let lineText = h.text;
				if (h.textOffset) {
					const canon = canonical(h.path);
					const lines = texts.get(canon) ?? (await currentTextFor(h.path)).split(/\r?\n/);
					texts.set(canon, lines);
					lineText = lines[h.line - 1] ?? h.text;
				}
				if (hasHeadingFilter) {
					const m = HEADING.exec(lineText);
					if (!m) continue;
					const headingPlain = plainMarkdown(m[2]!).toLowerCase();
					if (!parsed.headings.every((wanted) => wanted === "*" || headingPlain.includes(wanted.toLowerCase()))) continue;
				}
				if (hasTaskFilter) {
					const matchesTask = parsed.tasks.every((mode) =>
						mode === "open" ? TASK_OPEN_RE.test(lineText) : mode === "done" ? TASK_DONE_RE.test(lineText) : TASK_ANY_RE.test(lineText),
					);
					if (!matchesTask) continue;
				}
				filtered.push(h);
			}
			return filtered;
		};
		/** The same search in one file as it is now, which was written in since. */
		const look = async (path: string) => {
			const text = await currentTextFor(path);
			const scan = await backend.searchScan(effectiveQuery, { ...backendOptions, paths: [] }, openBatches([{ path, text }])[0]!);
			return scan.timedOut ? null : { hits: await onSuchLines(scan.hits), mark: scan.marks?.[path] };
		};

		try {
			// The open files with unsaved changes go with the search as they are in the editor, so that freshly edited
			// text is searched and not what is on disk of it. The backend searches them, in place of the files of their
			// names: the expression is not run here (see `replaceInModel`).
			const open: OpenText[] = [];
			const dirtyFilter = createMultiRootFileFilter(effectiveInclude, effectiveExclude);
			const pathAllowSet = effectivePaths !== undefined ? new Set(effectivePaths.map((p) => canonical(p))) : null;
			/** Whether an open file is one of those that are asked for. */
			const isAskedFor = (at: string): boolean => {
				if (allowedDocSet && !allowedDocSet.has(at)) return false;
				if (openTabSet && !openTabSet.has(at)) return false;
				if (isUntitled(at)) return !(openTabSet ? baseInclude.trim() || hasDocMetaFilters || hasHeadingFilter || hasTaskFilter : effectiveInclude.trim() || pathAllowSet !== null);
				if (!isInsideWorkspace(at) || (pathAllowSet !== null && !pathAllowSet.has(at))) return false;
				return dirtyFilter(folderRelFor(at), relativeInWorkspace(at).replace(/\\/g, "/"));
			};
			const versions = new Map<Parameters<Followed["pathOf"]>[0], number>();
			for (const [docPath, doc] of documents) {
				versions.set(doc.model, doc.model.getVersionId());
				const at = canonical(docPath);
				if ((!state.dirty[at] && !(openTabSet && isUntitled(at) && openTabSet.has(at))) || doc.binary || !isAskedFor(at)) continue;
				open.push({ path: docPath, text: doc.model.getValue() });
			}
			const pathOf: Followed["pathOf"] = (model) => {
				for (const [docPath, doc] of documents) if (doc.model === model) return isAskedFor(canonical(docPath)) ? docPath : undefined;
				return undefined;
			};

			let merged: SearchHit[] = [];
			let ranOutOfTime = false;
			let ignored = 0;
			const found: Record<string, string> = {};
			// One call, but for more unsaved text than a call carries: the rest follows in calls that read no file
			// (`paths: []`), one after another and none once the time has run out.
			for (const [index, batch] of openBatches(open).entries()) {
				// Asked for with whether the scan was cut short: a scan that ran out of time gives only some of what is there.
				const scan = await backend.searchScan(effectiveQuery, index ? { ...backendOptions, paths: [] } : backendOptions, batch);
				if (mine !== latest || !sameWorkspace()) return;
				merged = merged.concat(scan.hits);
				Object.assign(found, scan.marks);
				ranOutOfTime = scan.timedOut;
				ignored += scan.ignored ?? 0;
				if (ranOutOfTime) break;
			}
			const wasTruncated = merged.length >= SEARCH_LIMIT;

			merged = await onSuchLines(merged);
			if (mine !== latest || !sameWorkspace()) return;

			// Drop any hits/marks from secondary folders removed while `searchScan` or post-filtering was in flight (C3-P2-D1).
			const liveWsNow = snapshot(state).workspace;
			const prunedNow = pruneSearchHitsToWorkspace(merged, found, (p) => isUntitled(p) || isInsideWorkspace(p, liveWsNow));
			if (prunedNow.pruned) {
				merged = prunedNow.hits;
				for (const key of Object.keys(found)) {
					if (!(key in prunedNow.marks)) delete found[key];
				}
			}
			// The files with unsaved text come after those on disk, and each stands at its own place all the same.
			merged = inPathOrder(merged);
			if (merged.length > SEARCH_LIMIT) merged = merged.slice(0, SEARCH_LIMIT);
			const prevDone = document.activeElement;
			setTruncated(wasTruncated);
			setTimedOut(ranOutOfTime);
			setIgnoredFiles(ignored);
			listFound(merged, { key: JSON.stringify([rawQuery, backendOptions, curOpenOnly]), marks: found, look, open: versions, pathOf, found: listFoundIn });
			setStatus("done");
			keepFocusInSearch(prevDone);
		} catch (e: any) {
			if (mine !== latest || !sameWorkspace()) return;
			const prevFail = document.activeElement;
			listFound();
			setTruncated(false);
			setTimedOut(false);
			setFailure(String(e?.message ?? e));
			setStatus("failed");
			keepFocusInSearch(prevFail);
		}
	};

	// A file of the list that is saved is looked in again: the list went on showing a line that was changed since.
	let savedTimer: ReturnType<typeof setTimeout> | undefined;
	const stopListening = historyChanged.listen((path) => {
		if (!path || replaceBusy || !untrack(hits).some((hit) => canonical(hit.path) === path)) return;
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => {
			if (!debounceTimer && !replaceBusy && untrack(status) === "done" && untrack(asked)) ((keepDismissedOnNextRun = true), void run({ query: untrack(asked), record: false }));
		}, 400);
	});
	onCleanup(() => (stopListening(), clearTimeout(savedTimer)));

	const scheduleSearch = (overrides: RunOverrides = {}, delayMs?: number) => {
		clearDebounce();
		const q = overrides.query ?? (input ? input.value : typed());
		if (!q) {
			void run({ ...overrides, query: "", record: false });
			return;
		}
		const wait = delayMs ?? (regex() ? 320 : 210);
		debounceTimer = setTimeout(() => {
			debounceTimer = null;
			void run({ ...overrides, record: false });
		}, wait);
	};

	const clearSearch = () => {
		setTyped("");
		if (input) input.value = "";
		void run({ query: "", record: false });
		input?.focus();
	};

	// Focus & select query box when invoked via Ctrl+Shift+F / Replace in files without a selection seed.
	createEffect(
		() => focusTick(),
		(tick) => {
			if (!tick || !input) return;
			if (!consumeFocusTick()) return;
			queueMicrotask(() => {
				if (!input.isConnected) return;
				input.focus();
				input.select();
			});
		},
	);

	// Re-run search immediately when `findInFolder()` scopes to a folder while a query is already typed (B4 / Q6 / D1).
	createEffect(
		() => scopeRunTick(),
		(tick) => {
			if (!tick) return;
			if (!consumeScopeRunTick()) return;
			untrack(() => {
				const q = typed();
				if (!q) return;
				void run({
					query: q,
					include: include(),
					exclude: exclude(),
					choosing: choosing(),
					ticketScopeKey: ticketScopeKey(),
					openEditorsOnly: openEditorsOnly(),
					record: false,
				});
			});
		},
	);

	// A search asked for from elsewhere is put in the box and run, as if it had been typed.
	createEffect(
		() => request(),
		(wanted) => {
			if (!wanted || !input) return;
			setRequest(null);
			searches.leave();
			input.value = wanted.query;
			setTyped(wanted.query);
			queueMicrotask(() => {
				if (!input.isConnected) return;
				input.focus();
				input.select();
			});
			if (wanted.preserveScope) {
				void untrack(() => run({ query: wanted.query }));
				return;
			}
			if (wanted.replacement !== undefined) (setReplacing(true), setReplacement(wanted.replacement));
			const nextRegex = Boolean(wanted.regex);
			const nextWhole = Boolean(wanted.wholeWord);
			const nextCase = Boolean(wanted.caseSensitive);
			const nextInc = wanted.include ?? "";
			const nextExc = wanted.exclude ?? "";
			const nextChoosing = Boolean(nextInc.trim() || nextExc.trim());
			setRegex(nextRegex);
			setWholeWord(nextWhole);
			setCaseSensitive(nextCase);
			setTicketScopeKey(null);
			setOpenEditorsOnly(false);
			setInclude(nextInc);
			setExclude(nextExc);
			setChoosing(nextChoosing);
			void untrack(() =>
				run({
					query: wanted.query,
					regex: nextRegex,
					wholeWord: nextWhole,
					caseSensitive: nextCase,
					include: nextInc,
					exclude: nextExc,
					choosing: nextChoosing,
					ticketScopeKey: null,
					openEditorsOnly: false,
				}),
			);
		},
	);
	// A switch changes what the results on screen mean, so they are fetched again.
	const flip = (kind: "caseSensitive" | "wholeWord" | "regex", set: (v: boolean) => void, now: boolean) => {
		const prev = document.activeElement;
		const next = !now;
		set(next);
		if (typed()) void run({ [kind]: next });
		keepFocusInSearch(prev);
	};

	const visibleHits = createMemo(() => {
		const skipFiles = dismissedFiles();
		const skipMatches = dismissedMatches();
		if (!skipFiles.size && !skipMatches.size) return hits();
		return hits().filter((h) => !skipFiles.has(canonical(h.path)) && !skipMatches.has(h.id));
	});

	const dismissedHitCount = createMemo(() => Math.max(0, hits().length - visibleHits().length));

	const keepRowActionFocus = (prev: Element | null) => {
		if (prev && !prev.matches?.("[data-row]")) keepFocusInSearch(prev);
	};

	const dismissFile = (path: string) => {
		const prev = document.activeElement;
		setDismissedFiles((prevSet) => {
			const next = new Set(prevSet);
			next.add(canonical(path));
			return next;
		});
		keepRowActionFocus(prev);
	};

	const dismissFiles = (paths: readonly string[]) => {
		const prev = document.activeElement;
		setDismissedFiles((prevSet) => {
			const next = new Set(prevSet);
			for (const path of paths) next.add(canonical(path));
			return next;
		});
		keepRowActionFocus(prev);
	};

	const dismissLine = (line: LineHit) => {
		const prev = document.activeElement;
		setDismissedMatches((prevSet) => new Set([...prevSet, ...line.matches.map((match) => match.id!)]));
		keepRowActionFocus(prev);
	};

	const restoreDismissed = () => {
		const prev = document.activeElement;
		setDismissedFiles(new Set<string>());
		setDismissedMatches(new Set<number>());
		keepFocusInSearch(prev);
	};

	const rel = (path: string) => (isUntitled(path) ? displayName(path) : relativeInWorkspace(path));
	const matchesIn = (list: readonly LineHit[]) => list.reduce((n, line) => n + line.matches.length, 0);

	const groups = createMemo<[string, LineHit[]][]>((before) => byFile(byLine(visibleHits()), before));

	const fileGroups = createMemo<SearchFileGroup[]>(() =>
		groups().map(([path, lines]) => ({
			path,
			relPath: rel(path),
			lines,
			matchCount: matchesIn(lines),
		})),
	);

	const searchTree = createMemo<SearchTreeNode[]>(() => (treeView() ? buildSearchTree(fileGroups()) : []));

	const isCollapsed = (key: string) => collapsed().has(key);
	const toggleCollapsed = (key: string) =>
		setCollapsed((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});

	const allCollapsibleKeys = createMemo(() => {
		const fileKeys = groups().map(([path]) => `file:${path}`);
		return treeView() ? [...collectTreeFolderKeys(searchTree()), ...fileKeys] : fileKeys;
	});

	const allCollapsed = createMemo(() => {
		const keys = allCollapsibleKeys();
		if (!keys.length) return false;
		const shut = collapsed();
		return keys.every((k) => shut.has(k));
	});

	const toggleCollapseAll = () => {
		const keys = allCollapsibleKeys();
		if (!keys.length) return;
		setCollapsed(allCollapsed() ? new Set<string>() : new Set(keys));
	};

	const toggleViewMode = () => {
		const next = !treeView();
		setTreeView(next);
		remember(VIEW_MODE_KEY, next ? "tree" : "list");
	};

	// Where each line sits: SSL region › procedure (from starlims-lsp via ephemeral scratchSymbols),
	// Markdown # Heading (from shared/outline), or CSV/TSV Row Key · Column (from shared/csv).
	// Asked for once for each search and, of a file that is written in after it, once for each time that is searched again.
	let placed = { listing: -1, files: new Map<string, { mark: string | undefined; labels: Map<number, string> }>() };
	let placesSeq = 0;
	onCleanup(() => placesSeq++);
	const [places] = createAsyncQuery(
		() => ({ epoch: workspaceResetEpoch(), wsKey: workspaceKey() ?? "", root: state.workspace?.root ?? "", listing: listings(), marks: marks() }),
		async ({ epoch: startEpoch, wsKey: startWsKey, root: startRoot, listing, marks: searchedAs }) => {
			const mine = ++placesSeq;
			const rawHits = untrack(hits);
			const all = new Map<number, string>();
			if (placed.listing !== listing) placed = { listing, files: new Map() };
			if (!rawHits.length) return all;
			let sslChecked = 0;
			const sameWs = () => {
				const ws = snapshot(state).workspace;
				return workspaceResetEpoch() === startEpoch && (ws?.root ?? "") === startRoot && (workspaceKey(ws) ?? "") === startWsKey;
			};
			const labelsIn = async (path: string, lines: readonly LineHit[]): Promise<Map<number, string>> => {
				const out = new Map<number, string>();
				const say = (line: LineHit, label: string) => {
					for (const match of line.matches) out.set(match.id!, label);
				};
				if (!isUntitled(path) && !isInsideWorkspace(path, snapshot(state).workspace)) return out;
				if (/\.(md|markdown)$/i.test(path)) {
					const text = await currentTextFor(path);
					if (!text) return out;
					const mdSymbols = outline("markdown", text);
					for (const line of lines) {
						const trail: string[] = [];
						const walk = (nodes: typeof mdSymbols) => {
							for (const n of nodes) {
								if (line.line >= n.line && line.line <= n.endLine) {
									trail.push(n.name);
									if (n.children?.length) walk(n.children);
									break;
								}
							}
						};
						walk(mdSymbols);
						const label = formatPlaceTrail(trail, { dropRootTitle: true });
						if (label) say(line, label);
					}
					return out;
				}
				if (/\.(csv|tsv|tab)$/i.test(path)) {
					const text = await currentTextFor(path);
					if (!text) return out;
					for (const line of lines) {
						const crumb = csvBreadcrumbForLine(text, line.line, line.matches[0]?.column ?? 1, path);
						if (crumb) say(line, crumb);
					}
					return out;
				}
				if (/\.plan\.json$/i.test(path)) {
					const text = await currentTextFor(path);
					if (!text) return out;
					const parsed = parsePlan(text);
					if (!parsed.plan) return out;
					const nLines = nodeLines(text, parsed.plan);
					const groupById = new Map(parsed.plan.groups.map((g) => [g.id, g.name]));
					const nodeById = new Map(parsed.plan.nodes.map((n) => [n.id, n]));
					const lineToNodeId = new Map<number, string>();
					for (const [id, ln] of nLines) lineToNodeId.set(ln, id);
					for (const line of lines) {
						const directId = lineToNodeId.get(line.line);
						if (directId) {
							const n = nodeById.get(directId);
							if (n) {
								const stage = n.group ? groupById.get(n.group) : undefined;
								const kindLabel =
									n.kind === "decision" ? "Decision" : n.kind === "call" ? "Call" : n.kind === "start" ? "Start" : n.kind === "end" ? "End" : "Step";
								const cleanTxt = n.text.replace(/\s+/g, " ").trim() || directId;
								const shortTxt = cleanTxt.length > 38 ? `${cleanTxt.slice(0, 37)}…` : cleanTxt;
								say(line, `${stage || kindLabel} › ${shortTxt}`);
								continue;
							}
						}
						const crumb = planLineBreadcrumb(text, line.line);
						if (crumb) say(line, crumb);
					}
					return out;
				}
				if (!/\.(ssl|srvscr|ds)$/i.test(path) || sslChecked >= 60) return out;
				sslChecked++;
				const text = await currentTextFor(path);
				if (!text) return out;
				const symbols = await session.scratchSymbols(text).catch(() => []);
				for (const line of lines) {
					say(
						line,
						symbolPath(symbols, line.line)
							.filter((s) => s.kind === monaco.languages.SymbolKind.Namespace || s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method)
							.map((s) => s.name)
							.join(" › "),
					);
				}
				return out;
			};
			for (const [path, lines] of byFile(byLine(rawHits))) {
				let known = placed.files.get(path);
				if (!known || known.mark !== searchedAs[path]) {
					known = { mark: searchedAs[path], labels: await labelsIn(path, lines) };
					if (mine !== placesSeq || !sameWs()) return all;
					placed.files.set(path, known);
				}
				for (const [id, label] of known.labels) all.set(id, label);
			}
			return all;
		},
	);
	const place = (line: LineHit) => places()?.get(line.matches[0]!.id!) ?? "";
	const byPlace = (list: LineHit[]) => {
		const map = new Map<string, LineHit[]>();
		for (const line of list) map.set(place(line), [...(map.get(place(line)) ?? []), line]);
		return [...map];
	};
	/** The switches that narrow a search, by the names on their buttons: what to try without when nothing is found. */
	const switchesOn = () => [caseSensitive() ? "Aa" : "", wholeWord() ? "ab" : "", regex() ? ".*" : ""].filter(Boolean);
	const narrowed = () => Boolean(searched().include?.trim() || searched().exclude?.trim() || searched().paths !== undefined || searched().openEditorsOnly);

	const topTags = createMemo(() => workspaceTags(docs()).slice(0, 4));
	/** Distinct statuses actually present across workspace docs (with sensible fallback if none exist yet). */
	const workspaceStatuses = createMemo(() => {
		const counts = new Map<string, { label: string; count: number }>();
		for (const d of docs()) {
			if (!d.exists || isCatalog(d) || !d.status?.trim()) continue;
			const raw = d.status.trim();
			const norm = normStatus(raw);
			const existing = counts.get(norm);
			if (existing) existing.count++;
			else counts.set(norm, { label: raw, count: 1 });
		}
		const list = [...counts.values()]
			.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
			.slice(0, 8);
		if (list.length) return list;
		return ["open", "in progress", "draft", "done"].map((label) => ({ label, count: 0 }));
	});

	const formatToken = (key: string, val: string) => (/\s/.test(val) ? `${key}:"${val}"` : `${key}:${val}`);
	const toggleQueryToken = (token: string) => {
		const prev = document.activeElement;
		const cur = input ? input.value : typed();
		const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const re = new RegExp(`(?:^|\\s)${esc}(?=\\s|$)`, "i");
		const next = re.test(cur) ? cur.replace(re, " ").replace(/\s+/g, " ").trim() : `${token}${cur.trim() ? ` ${cur.trim()}` : ""}`;
		if (input) input.value = next;
		setTyped(next);
		void run({ query: next });
		keepFocusInSearch(prev);
	};
	const hasQueryToken = (token: string) => {
		const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?:^|\\s)${esc}(?=\\s|$)`, "i").test(typed());
	};
	const showDocChips = () =>
		!inCodeScope() &&
		(inDocsScope() ||
			Boolean(docFilterNote()) ||
			/\b(?:tag|status|ticket|parent|group|kind|heading|task):/i.test(typed()));

	const applyScope = (inc: string, exc = "") => {
		const prev = document.activeElement;
		const nextChoosing = Boolean(inc || exc);
		setTicketScopeKey(null);
		setOpenEditorsOnly(false);
		setInclude(inc);
		setExclude(exc);
		setChoosing(nextChoosing);
		if (typed()) void run({ ticketScopeKey: null, openEditorsOnly: false, include: inc, exclude: exc, choosing: nextChoosing });
		keepFocusInSearch(prev);
	};

	const applyTicketScope = (key: string) => {
		const prev = document.activeElement;
		setTicketScopeKey(key);
		setOpenEditorsOnly(false);
		setInclude("");
		setExclude("");
		setChoosing(false);
		if (typed()) void run({ ticketScopeKey: key, openEditorsOnly: false, include: "", exclude: "", choosing: false });
		keepFocusInSearch(prev);
	};

	const toggleOpenEditorsOnly = () => {
		const prev = document.activeElement;
		const next = !openEditorsOnly();
		setOpenEditorsOnly(next);
		if (next) setTicketScopeKey(null);
		if (typed()) void run({ openEditorsOnly: next, ...(next ? { ticketScopeKey: null } : {}) });
		keepFocusInSearch(prev);
	};

	const toggleUseExcludes = () => {
		const prev = document.activeElement;
		const next = !useExcludes();
		setUseExcludes(next);
		if (typed()) void run({ useExcludes: next });
		keepFocusInSearch(prev);
	};

	const toggleDetails = () => {
		const prev = document.activeElement;
		const nextChoosing = !choosing();
		setChoosing(nextChoosing);
		// Patterns that were narrowing the results stop when their boxes go, and start when they come back.
		if (typed() && (include().trim() || exclude().trim())) void run({ choosing: nextChoosing });
		keepFocusInSearch(prev);
	};

	const activeScopeChip = createMemo<{ label: string; title: string; clear: () => void } | null>(() => {
		const ticket = activeTicketKey();
		if (ticket) {
			return {
				label: ticket,
				title: `Scoped to ${ticket}. Click to search all workspace files.`,
				clear: () => applyScope("", ""),
			};
		}
		if (inCodeScope()) {
			return {
				label: "Code",
				title: "Scoped to code files only. Click to search all workspace files.",
				clear: () => applyScope("", ""),
			};
		}
		if (inDocsScope()) {
			return {
				label: "Docs",
				title: "Scoped to project docs, plans, and schema. Click to search all workspace files.",
				clear: () => applyScope("", ""),
			};
		}
		return null;
	});

	const hasCustomFilter = () => Boolean(activeScopeChip()) || openEditorsOnly() || !useExcludes() || !safeDocs();

	const clearAllFilters = () => {
		const prev = document.activeElement;
		setTicketScopeKey(null);
		setOpenEditorsOnly(false);
		setInclude("");
		setExclude("");
		setChoosing(false);
		setCaseSensitive(false);
		setWholeWord(false);
		setRegex(false);
		if (typed()) {
			void run({
				ticketScopeKey: null,
				openEditorsOnly: false,
				include: "",
				exclude: "",
				choosing: false,
				caseSensitive: false,
				wholeWord: false,
				regex: false,
			});
		}
		keepFocusInSearch(prev);
	};

	// --- replacing -------------------------------------------------------------

	/** The matches a replace would make, file by file: what is listed and not dismissed. */
	const listedBy = createMemo(() => hitsByPath(visibleHits()));
	/** Where the groups of a regular expression's match lie, by the match's file, line and column: for what it would become. */
	const groupsAt = createMemo(() => {
		const map = new Map<string, SearchHit>();
		for (const hit of hits()) if (hit.groups || hit.named) map.set(`${hit.path}\n${hit.line}\n${hit.column}`, hit);
		return map;
	});

	// Document-level Safe Docs cache for Markdown protected spans & .plan.json validation during Replace preview.
	let safeCacheSeq = 0;
	onCleanup(() => safeCacheSeq++);
	/** Asked for again after another search, and when one that is not open has another text: an open one is looked at as it is. */
	const safeDocsFound = createMemo(() => JSON.stringify([listings(), ...Object.entries(marks()).filter(([path]) => /\.(md|markdown|plan\.json)$/i.test(path) && !documents.has(canonical(path)))]));
	const [safeDocInfo] = createAsyncQuery(
		() => {
			if (!replacing() || !safeDocs() || searched().syntheticQuery) return null;
			const uniquePaths = Object.keys(untrack(marks)).filter((path) => /\.(md|markdown|plan\.json)$/i.test(path));
			if (!uniquePaths.length) return null;
			return { epoch: workspaceResetEpoch(), wsKey: workspaceKey() ?? "", root: state.workspace?.root ?? "", found: safeDocsFound(), paths: uniquePaths };
		},
		async (req) => {
			const mine = ++safeCacheSeq;
			const mdSpans = new Map<string, Map<number, TextSpan[]>>();
			const planTexts = new Map<string, string>();
			const sameWs = () => {
				const ws = snapshot(state).workspace;
				return workspaceResetEpoch() === req.epoch && (ws?.root ?? "") === req.root && (workspaceKey(ws) ?? "") === req.wsKey;
			};
			for (const path of req.paths) {
				if (mine !== safeCacheSeq || !sameWs()) return { mdSpans, planTexts };
				if (!isUntitled(path) && !isInsideWorkspace(path, snapshot(state).workspace)) continue;
				const canon = canonical(path);
				const text = await currentTextFor(path);
				if (mine !== safeCacheSeq || !sameWs()) return { mdSpans, planTexts };
				if (!text) continue;
				if (/\.(md|markdown)$/i.test(path)) mdSpans.set(canon, protectedMarkdownSpans(text));
				else if (/\.plan\.json$/i.test(path)) planTexts.set(canon, text);
			}
			return { mdSpans, planTexts };
		},
	);

	const markdownSpansFor = (path: string): Map<number, TextSpan[]> | undefined => {
		const canon = canonical(path);
		const open = documents.get(canon);
		if (open && !open.binary) {
			const version = open.model.getVersionId();
			const cached = openMdSpanCache.get(canon);
			if (cached && cached.version === version) return cached.spans;
			const spans = protectedMarkdownSpans(open.model.getValue());
			openMdSpanCache.set(canon, { version, spans });
			return spans;
		}
		return safeDocInfo()?.mdSpans.get(canon);
	};

	const allowedLinesFor = (path: string, fileLines: readonly LineHit[]): ReadonlySet<number> | undefined => {
		const skipMatches = dismissedMatches();
		const off = new Set(hits().filter((hit) => hit.path === path && skipMatches.has(hit.id)).map((hit) => hit.line));
		return lineFiltered() || off.size ? new Set(fileLines.map((l) => l.line).filter((line) => !off.has(line))) : undefined;
	};

	const invalidPlanPaths = createMemo(() => {
		const bad = new Set<string>();
		if (!replacing() || !safeDocs() || searched().syntheticQuery) return bad;
		const info = safeDocInfo();
		for (const [path] of groups()) {
			if (!/\.plan\.json$/i.test(path)) continue;
			const canon = canonical(path);
			const open = documents.get(canon);
			const text = open && !open.binary ? open.model.getValue() : info?.planTexts.get(canon);
			if (!text) continue;
			// A plan changed since the search says nothing here: the replace itself leaves it as it is.
			if (replaceGuarded(path, text, listedBy().get(path), replacement(), Boolean(searched().regex), true, 0)?.invalidJson) bad.add(canon);
		}
		return bad;
	});

	/** How many of the matches in each of these files Safe docs leaves as they are; undefined while the documents are still read. */
	const stayingIn = (files: readonly (readonly [string, readonly LineHit[]])[]): Map<string, number> | undefined => {
		const out = new Map<string, number>();
		for (const [path, lines] of files) {
			if (/\.plan\.json$/i.test(path)) {
				if (safeDocInfo.loading) return undefined;
				if (invalidPlanPaths().has(canonical(path))) out.set(path, matchesIn(lines));
			} else if (/\.(md|markdown)$/i.test(path)) {
				const spans = markdownSpansFor(path);
				if (!spans) return undefined;
				const kept = lines.reduce((n, line) => n + line.matches.filter((match) => overlapsProtectedSpan(match.column, match.length, spans.get(line.line))).length, 0);
				if (kept) out.set(path, kept);
			}
		}
		return out;
	};
	/** What each marked match of a line would become, by the column it starts at (using document-level Safe Docs spans). */
	const becomes = (line: LineHit) => {
		if (searched().syntheticQuery || isPathReadOnly(line.path)) return new Map<number, string>();
		const canon = canonical(line.path);
		if (safeDocs() && /\.plan\.json$/i.test(line.path) && invalidPlanPaths().has(canon)) {
			return new Map<number, string>();
		}
		let lineSpans: TextSpan[] | undefined;
		if (safeDocs() && /\.(md|markdown)$/i.test(line.path)) {
			const docSpans = markdownSpansFor(line.path);
			if (!docSpans && safeDocInfo.loading) return new Map<number, string>();
			lineSpans = docSpans?.get(line.line);
		}
		const entries: [number, string][] = [];
		const isRegex = Boolean(searched().regex);
		const keepCase = preserveCase();
		const where = isRegex ? groupsAt() : null;
		for (const match of line.matches) {
			if (overlapsProtectedSpan(match.column, match.length, lineSpans)) continue;
			// From where the search found the match and its groups: the expression is not run again here.
			const text = becomesFound(line.text, line.textOffset ?? 0, where?.get(`${line.path}\n${line.line}\n${match.column}`) ?? match, replacement(), isRegex);
			if (text !== undefined) {
				const off = line.textOffset ?? 0;
				const start = match.column - 1 - off;
				const out = keepCase && start >= 0 && start + match.length <= line.text.length ? applyPreserveCase(line.text.slice(start, start + match.length), text) : text;
				entries.push([match.column, out]);
			}
		}
		return new Map(entries);
	};
	/** How the list on screen falls short of all there is to find, when it does: the summary says so and a replace is refused. */
	const shortfall = () => searchShortfall({ hits: hits().length, limit: SEARCH_LIMIT, truncated: truncated(), timedOut: timedOut() });
	/** Why "Replace all" cannot be pressed now; "" when it can. */
	const noReplace = (ignoreReplaceActive = false) => {
		if (status() === "busy" || (!ignoreReplaceActive && replaceActive())) return "The search is still running";
		if (searched().syntheticQuery) return "Enter search text to replace — filter-only queries cannot replace";
		if (status() !== "done" || !visibleHits().length) return "Search for something first: what is found is what is replaced";
		// What is replaced is the text that was searched. With another text typed in the box since, and Enter not
		// pressed, that is no longer the text on screen: nothing is replaced until the box and the list agree again.
		const moved = searchBoxMoved(asked(), typed());
		if (moved) return moved;
		const scopeDrift = searchScopeMoved(searchedDetails(), { choosing: choosing(), include: include(), exclude: exclude() });
		if (scopeDrift) return scopeDrift;
		// A list cut short by the match limit or by the scan's time budget is not all there is to replace.
		return shortfallBlocksReplace(shortfall(), SEARCH_LIMIT);
	};
	/** Waits until what was typed a moment ago is searched again, so that what is asked about is what is replaced. Says whether it still can be. */
	const searchedAgain = async (): Promise<boolean> => {
		const mine = ++replaceToken;
		replaceBusy = true;
		await matchesNow();
		if (mine !== replaceToken) return false;
		replaceBusy = false;
		return !noReplace(true);
	};
	const executeReplace = async (skipConfirm: boolean) => {
		const target = pendingReplaceTarget;
		pendingReplaceTarget = null;
		if (replaceBusy || noReplace(true)) return;
		/** The matches of the row that is replaced in, where it is for one: it may stand on another line in a moment. */
		const only = target?.line === undefined ? undefined : new Set(groups().find(([p]) => p === target.path)?.[1].find((l) => l.line === target.line)?.matches.map((match) => match.id));
		if (matchesDue() && !(await searchedAgain())) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		const sameWorkspace = () => state.workspace?.root === startRoot && workspaceKey() === startWsKey && workspaceResetEpoch() === startEpoch;
		const startSearchId = latest;
		const stillValid = () => sameWorkspace() && latest === startSearchId;
		// What the box held when the list was found: the search made again after the replace is that one.
		const searchedFor = asked();
		const query = effectiveAsked() || searchedFor;
		const options = searched();
		const with_ = replacement();
		const rawGroups = groups();
		const matchedGroups = target
			? rawGroups
					.filter(([p]) => p === target.path)
					.map(([p, lines]) => [p, only ? lines.filter((l) => l.matches.some((match) => only.has(match.id))) : lines] as [string, LineHit[]])
					.filter(([, lines]) => lines.length > 0)
			: rawGroups;
		if (!matchedGroups.length) return;
		const activeGroups = matchedGroups.filter(([p]) => !isPathReadOnly(p));
		let skippedReadOnly = matchedGroups.length - activeGroups.length;
		if (!activeGroups.length) {
			notify("Cannot replace: all matching files are inside read-only workspace folders.", "error");
			return;
		}
		const paths = activeGroups.map(([path]) => path);
		const total = activeGroups.reduce((n, [, lines]) => n + matchesIn(lines), 0);
		const protect = safeDocs();
		const keepCase = preserveCase();
		const searchedAs = marks();
		/** What a replace makes of an open file as it is at this moment. Null when it was written in and not searched again. */
		const worked = (path: string, text: string) =>
			replaceGuarded(path, text, listedBy().get(path)?.filter((hit) => !only || only.has(hit.id)), with_, Boolean(options.regex), protect, 0);

		const myReplaceToken = ++replaceToken;
		replaceBusy = true;
		activePreserveCase = keepCase;
		setReplaceActive(true);
		let handoffToPreview = false;
		let ranReplace = false;
		replaceBody: try {
			if (!skipConfirm) {
				// The question names what is replaced: the text that was searched, with the switches it was searched with.
				// The number in it is what will be replaced: it asked about 5 matches and replaced the 2 that are no link targets.
				const staying = protect ? stayingIn(activeGroups) : new Map<string, number>();
				const stay = staying && [...staying.values()].reduce((sum, n) => sum + n, 0);
				if (stay !== undefined && stay === total) {
					notify(`${stay === 1 ? "The one match is" : `All ${stay} matches are`} in link targets, YAML keys or a plan that would break, and Safe docs leaves those as they are. Turn it off in the scope menu to replace them too.`, "info");
					return;
				}
				const inFiles = staying ? activeGroups.filter(([path, lines]) => (staying.get(path) ?? 0) < matchesIn(lines)).length : paths.length;
				const prompt = replaceQuestion({ query, regex: options.regex, caseSensitive: options.caseSensitive, wholeWord: options.wholeWord, replacement: with_, matches: total - (stay ?? 0), files: inFiles, safeDocs: protect, paths, staying: stay });
				const roTail = formatReadOnlySkipNote(skippedReadOnly, "sentence");
				const fullPrompt = roTail ? `${prompt} ${roTail}` : prompt;
				if (paths.length > 1) {
					const REPLACE = "Replace all";
					const PREVIEW = "Preview changes…";
					const answer = await choose(fullPrompt, [REPLACE, PREVIEW]);
					if (!stillValid()) return;
					if (answer === PREVIEW) {
						handoffToPreview = true;
						break replaceBody;
					}
					if (answer !== REPLACE) return;
				} else {
					const answer = await choose(fullPrompt, ["Replace"]);
					if (!stillValid()) return;
					if (answer !== "Replace") return;
				}
			}

			ranReplace = true;
			setStatus("busy");
			let done = 0;
			let files = 0;
			let skippedProtected = 0;
			const unsaved: string[] = [];
			const skippedJson: string[] = [];
			const failed: string[] = [];
			/** The files left as they are because their text is no longer the one that was searched. */
			const changed: string[] = [];
			const onDiskPaths: string[] = [];
			const linesByPath: Record<string, number[]> = {};
			const asSearched: Record<string, string> = {};
			try {
				for (const [path, fileLines] of activeGroups) {
					if (!stillValid()) return;
					const at = canonical(path);
					// Re-verify Read-Only and folder membership after confirmation/awaits so live RO toggles or folder removals cannot be bypassed (C3-D2).
					const liveWs = snapshot(state).workspace;
					if (isPathReadOnly(path, liveWs)) {
						skippedReadOnly++;
						continue;
					}
					if (!isUntitled(at) && !isInsideWorkspace(at, liveWs)) {
						failed.push(`${baseName(path)}: its folder is no longer in the workspace`);
						continue;
					}
					const allowedLines = only ? new Set(fileLines.map((l) => l.line)) : allowedLinesFor(path, fileLines);
					const mark = searchedAs[path];

					const doc = documents.get(at);
					const tabbed = state.groups.some((group) => group.tabs.includes(at));
					if (!doc || doc.binary || (!tabbed && !state.dirty[at])) {
						// Route all closed-file replacements (including safeDocs and partial lines) through locked backend.replace.
						// It is given the mark of the text that was searched, and leaves a file that is no longer that text.
						onDiskPaths.push(path);
						if (allowedLines) linesByPath[path] = [...allowedLines];
						if (mark !== undefined) asSearched[path] = mark;
						continue;
					}

					let sim = worked(path, doc.model.getValue());
					if (!sim) {
						changed.push(path);
						continue;
					}
					skippedProtected += sim.skippedProtected;
					if (sim.invalidJson) {
						skippedJson.push(baseName(path));
						continue;
					}
					if (!sim.count) continue;
					const isUnsaved = () => Boolean(state.dirty[at]) || isUntitled(at);
					if (!isUnsaved()) {
						// The file as it was goes into local history first, as the question said it would. Where that copy
						// could not be made the file is left and said so: the replace went on without it, and was then saved.
						const notKept = await backend.historyKeep(at).then(
							() => "",
							(e: any) => String(e?.message ?? e),
						);
						if (!stillValid()) return;
						if (notKept) {
							failed.push(`${baseName(path)}: its copy for local history was not made (${notKept})`);
							continue;
						}
						historyChanged.fire(at);
						const afterKeepWs = snapshot(state).workspace;
						if (isPathReadOnly(path, afterKeepWs)) {
							skippedReadOnly++;
							continue;
						}
						if (!isUntitled(at) && !isInsideWorkspace(at, afterKeepWs)) {
							failed.push(`${baseName(path)}: its folder is no longer in the workspace`);
							continue;
						}
						// It may have been typed into while its copy for local history was made. Closed, it is left.
						await matchesNow();
						if (!stillValid()) return;
						sim = doc.model.isDisposed() ? null : worked(path, doc.model.getValue());
						if (!sim) {
							changed.push(path);
							continue;
						}
					}
					const wasUnsaved = isUnsaved();
					const replaced = replaceInModel(doc.model, sim.edits);
					if (!replaced) continue;
					done += replaced;
					files++;
					if (wasUnsaved) unsaved.push(path);
					else {
						const saved = await save(at, { format: false });
						if (!stillValid()) return;
						if (!saved) failed.push(`${baseName(path)}: it is changed in the editor, and could not be saved`);
					}
				}
				if (onDiskPaths.length) {
					if (!stillValid()) return;
					const replaceOptions: SearchOptions = {
						regex: options.regex,
						caseSensitive: options.caseSensitive,
						wholeWord: options.wholeWord,
						safeDocs: protect,
						asSearched,
						...(keepCase ? { preserveCase: true } : {}),
						...(Object.keys(linesByPath).length ? { linesByPath } : {}),
					};
					const results = await backend.replace(query, with_, replaceOptions, onDiskPaths);
					if (!stillValid()) return;
					for (const result of results) {
						if (result.changed) {
							changed.push(result.path);
							continue;
						}
						if (result.skippedProtected) skippedProtected += result.skippedProtected;
						if (result.invalidJson) {
							skippedJson.push(baseName(result.path));
							continue;
						}
						if (result.error) failed.push(`${baseName(result.path)}: ${result.error}`);
						if (!result.count) continue;
						done += result.count;
						files++;
						historyChanged.fire(canonical(result.path));
						await fileChangedOnDisk(result.path, { treeAfter: true });
						if (!stillValid()) return;
					}
				}
			} catch (e: any) {
				if (!stillValid()) return;
				failed.push(String(e?.message ?? e));
			}
			if (!stillValid()) return;
			setState((s) => {
				s.treeVersion += 1;
			});
			const protectedNote = skippedProtected
				? ` (${count(skippedProtected, "protected doc match", "protected doc matches")} skipped by Safe docs)`
				: "";
			const differs = done !== total && !failed.length && !skippedProtected && !skippedJson.length && !changed.length && !skippedReadOnly
				? ` ${count(total, "match", "matches")} were listed: a file has changed since the search.`
				: "";
			const readOnlyNote = skippedReadOnly ? ` Skipped ${count(skippedReadOnly, "read-only file")}.` : "";
			const note = `Replaced ${count(done, "match", "matches")} in ${count(files, "file")}.${protectedNote}${differs}${readOnlyNote}`;
			if (unsaved.length) {
				notify(
					`${note} ${unsaved.length === 1 ? `${baseName(unsaved[0]!)} had unsaved changes: it is changed in the editor and not saved.` : `${unsaved.length} files had unsaved changes: they are changed in the editor and not saved.`}`,
					"info",
					{ label: "Save all", run: () => void saveAll() },
				);
			} else notify(note);
			if (skippedJson.length) {
				notify(`Skipped ${skippedJson.join(", ")}: replacement would break .plan.json JSON syntax.`, "error");
			}
			if (changed.length) notify(changedSinceSearch(changed.map(baseName)), "error");
			if (failed.length) notify(`Not replaced: ${failed.join("; ")}`, "error");
		} finally {
			if (replaceToken === myReplaceToken) {
				replaceBusy = false;
				activePreserveCase = null;
				setReplaceActive(false);
			}
		}
		if (handoffToPreview) {
			if (stillValid()) await previewReplace();
			return;
		}
		if (ranReplace && sameWorkspace() && latest === startSearchId) {
			// Preserve remaining dismissed files/lines after inline single-line/file replace (Q2).
			if (target) keepDismissedOnNextRun = true;
			// The search that was replaced from, made again: not whatever has been typed in the box meanwhile, which
			// nobody pressed Enter on.
			await run({ query: searchedFor });
		}
	};
	const replaceAll = () => executeReplace(false);
	const previewReplace = async () => {
		if (replaceBusy || noReplace(true)) return;
		if (matchesDue() && !(await searchedAgain())) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		const sameWorkspace = () => state.workspace?.root === startRoot && workspaceKey() === startWsKey && workspaceResetEpoch() === startEpoch;
		const startSearchId = latest;
		const stillValid = () => sameWorkspace() && latest === startSearchId;
		const query = effectiveAsked() || asked();
		const options = searched();
		const with_ = replacement();
		const keepCase = preserveCase();
		const rawGroups = groups();
		const activeGroups = rawGroups.filter(([p]) => !isPathReadOnly(p));
		let skippedReadOnly = rawGroups.length - activeGroups.length;
		if (!activeGroups.length) {
			notify("Cannot preview replace: all matching files are inside read-only workspace folders.");
			return;
		}
		const protect = safeDocs();

		type PreviewRow = {
			path: string;
			relPath: string;
			count: number;
			skippedProtected: number;
			invalidJson: boolean;
			/** Its text is no longer the one that was searched: a replace leaves it as it is. */
			changed?: boolean;
			sampleLine?: number;
			sampleSummary?: string;
		};
		const rows: PreviewRow[] = [];
		let totalMatches = 0;
		let totalProtected = 0;
		let invalidCount = 0;
		let changedCount = 0;

		const myReplaceToken = ++replaceToken;
		replaceBusy = true;
		activePreserveCase = keepCase;
		setReplaceActive(true);
		let applyAfter = false;
		let openTarget: { path: string; line?: number } | null = null;
		try {
			for (const [path, fileLines] of activeGroups) {
				const liveWs = snapshot(state).workspace;
				if (isPathReadOnly(path, liveWs)) {
					skippedReadOnly++;
					continue;
				}
				if (!isUntitled(path) && !isInsideWorkspace(path, liveWs)) continue;
				const text = await currentTextFor(path);
				if (!stillValid()) return;
				const res = replaceGuarded(path, text, listedBy().get(path), with_, Boolean(options.regex), protect, 1);
				// A file that is not the text that was searched any more (or cannot be read now) is shown as that: the
				// replace leaves it as it is, and what it would have become cannot be told from another text.
				if (!res) {
					changedCount++;
					rows.push({
						path,
						relPath: rel(path),
						count: 0,
						skippedProtected: 0,
						invalidJson: false,
						changed: true,
						sampleLine: fileLines[0]?.line,
						sampleSummary: "Skipped: changed since the search. Search again to replace in it",
					});
					continue;
				}
				totalProtected += res.skippedProtected;
				if (res.invalidJson) {
					invalidCount++;
					rows.push({
						path,
						relPath: rel(path),
						count: 0,
						skippedProtected: res.skippedProtected,
						invalidJson: true,
						sampleLine: fileLines[0]?.line,
						sampleSummary: "Skipped: replacement would produce invalid JSON",
					});
					continue;
				}
				if (!res.count && !res.skippedProtected) continue;
				totalMatches += res.count;
				const sample = res.samples[0];
				const trim = (s: string) => (s.length > 36 ? `${s.slice(0, 35)}…` : s);
				rows.push({
					path,
					relPath: rel(path),
					count: res.count,
					skippedProtected: res.skippedProtected,
					invalidJson: false,
					sampleLine: sample?.line ?? fileLines[0]?.line,
					sampleSummary: sample
						? `L${sample.line}: ${trim(sample.before)} -> ${trim(sample.after)}`
						: res.skippedProtected
							? `${count(res.skippedProtected, "match", "matches")} protected by Safe docs`
							: undefined,
				});
			}

			const readyFiles = rows.filter((r) => r.count > 0 && !r.invalidJson).length;
			const roDetail = formatReadOnlySkipNote(skippedReadOnly, "detail");
			const APPLY = "__apply__";
			const picked = await quickPick<string>({
				// "Apply" below replaces with no further question, so what is replaced is named here too.
				title: replacePreviewTitle({ query, regex: options.regex, caseSensitive: options.caseSensitive, wholeWord: options.wholeWord, replacement: with_, matches: totalMatches, files: readyFiles }),
				placeholder: roDetail ? `Apply replace or inspect a file (${roDetail})…` : "Apply replace or pick a file to inspect…",
				items: [
					...(totalMatches > 0
						? [
								{
									label: `Apply replace (${count(totalMatches, "match", "matches")} in ${count(readyFiles, "file")})`,
									value: APPLY,
									icon: "check" as const,
									detail: [
										roDetail,
										totalProtected ? `${totalProtected} protected skipped` : "",
										invalidCount ? `${invalidCount} invalid JSON skipped` : "",
										changedCount ? `${changedCount} changed since the search skipped` : "",
									]
										.filter(Boolean)
										.join(" · ") || "Local history snapshots kept before writing",
								},
							]
						: []),
					...rows.map((r, idx) => ({
						label: `${r.relPath} (${r.invalidJson ? "invalid JSON" : r.changed ? "changed since the search" : count(r.count, "change")})`,
						value: r.path,
						file: baseName(r.path),
						danger: r.invalidJson || r.changed,
						divide: idx === 0 && totalMatches > 0,
						description: r.sampleSummary,
						detail: r.skippedProtected && !r.invalidJson ? `${r.skippedProtected} protected` : undefined,
					})),
				],
				empty: rows.length ? "No matching files." : roDetail ? `No eligible matches remain to replace (${roDetail}).` : "No eligible matches remain to replace.",
			});
			if (!stillValid()) return;
			if (!picked) return;
			if (picked === APPLY) {
				applyAfter = true;
			} else {
				const targetRow = rows.find((r) => r.path === picked);
				if (targetRow) openTarget = { path: targetRow.path, line: targetRow.sampleLine };
			}
		} finally {
			if (replaceToken === myReplaceToken) {
				replaceBusy = false;
				activePreserveCase = null;
				setReplaceActive(false);
			}
		}
		if (applyAfter) {
			if (stillValid()) await executeReplace(true);
			return;
		}
		if (openTarget && sameWorkspace() && (isUntitled(openTarget.path) || isInsideWorkspace(openTarget.path, snapshot(state).workspace))) {
			await openFile(openTarget.path, { keep: true, ...(openTarget.line ? { reveal: { line: openTarget.line } } : {}) });
		}
	};

	const summary = () => {
		if (status() === "busy") return "Searching…";
		if (status() === "failed") return failure() || `The search for “${asked()}” failed.`;
		if (status() === "idle") return "";
		const filterTail = docFilterNote() ? ` [${docFilterNote()}]` : "";
		const openTail = searched().openEditorsOnly ? " · open editors" : "";
		const scopeTail = narrowed() && !docFilterNote() && !searched().openEditorsOnly ? " · filtered" : "";
		if (!visibleHits().length) {
			if (dismissedHitCount()) return `All ${count(hits().length, "result")} dismissed`;
			if (timedOut()) return timedOutEmpty(asked(), filterTail);
			return `No results found${filterTail}${openTail}${scopeTail}`;
		}
		const countText = shortfallCount(shortfall(), count(visibleHits().length, "result"), hits().length, SEARCH_LIMIT);
		return `${countText} in ${count(groups().length, "file")}${filterTail}${openTail}${scopeTail}`;
	};

	const replaceInFile = (path: string) => {
		if (isPathReadOnly(path)) return notify("Cannot replace inside a read-only workspace folder.", "error");
		if (noReplace()) return notify(`${noReplace()}.`);
		const prev = document.activeElement;
		pendingReplaceTarget = { path };
		void executeReplace(true);
		keepRowActionFocus(prev);
	};

	const replaceInLine = (path: string, line: number) => {
		if (isPathReadOnly(path)) return notify("Cannot replace inside a read-only workspace folder.", "error");
		if (noReplace()) return notify(`${noReplace()}.`);
		const prev = document.activeElement;
		pendingReplaceTarget = { path, line };
		void executeReplace(true);
		keepRowActionFocus(prev);
	};

	const openMatch = (line: LineHit, keep: boolean): void => {
		// What was typed a moment ago is searched again first: the row may stand on another line, or be gone.
		if (matchesDue()) {
			void matchesNow().then(() => {
				const now = groups().find(([path]) => path === line.path)?.[1].find((each) => each.matches[0]!.id === line.matches[0]!.id);
				if (now) openMatch(now, keep);
			});
			return;
		}
		const first = line.matches[0]!;
		setActiveMatch(first.id!);
		searches.add(asked());
		void openFile(line.path, {
			...(keep ? { keep: true } : { preview: true }),
			// One click shows the place and leaves the keyboard on the hit, as VS Code does: Delete, which takes a hit off the
			// list, deleted the text in the file. A double click or Enter goes to it.
			reveal: { line: line.line, column: first.column, endLine: line.line, endColumn: first.column + first.length, preserveFocus: !keep },
		});
	};

	const openMatchToSide = async (line: LineHit) => {
		const startEpoch = workspaceResetEpoch();
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const first = line.matches[0]!;
		setActiveMatch(first.id!);
		searches.add(asked());
		await openToSide(line.path);
		if (workspaceResetEpoch() !== startEpoch || state.workspace?.root !== startRoot || workspaceKey() !== startWsKey) return;
		if (!isUntitled(line.path) && !isInsideWorkspace(line.path, snapshot(state).workspace)) return;
		await openFile(line.path, {
			group: state.activeGroup,
			keep: true,
			reveal: { line: line.line, column: first.column, endLine: line.line, endColumn: first.column + first.length },
		});
	};

	const openHitMenu = async (line: LineHit, at: Point) => {
		const startEpoch = workspaceResetEpoch();
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const first = line.matches[0]!;
		const canReplace = replacing() && !noReplace() && !isPathReadOnly(line.path);
		const entries: RowMenuEntry[] = [
			{ label: "Open Match", value: "open", keys: "Enter" },
			{ label: "Open to the Side", value: "side" },
			"separator",
			{ label: "Copy Line", value: "copy-line" },
			{ label: "Copy Match", value: "copy-match" },
			{ label: "Copy Path", value: "copy-path" },
			{ label: "Copy Relative Path", value: "copy-rel" },
			"separator",
			...(canReplace ? [{ label: "Replace", value: "replace" }] : []),
			{ label: "Dismiss", value: "dismiss", keys: "Del" },
		];
		const picked = await chooseFromMenu(`Match on line ${line.line}`, entries, at);
		if (!picked || workspaceResetEpoch() !== startEpoch || state.workspace?.root !== startRoot || workspaceKey() !== startWsKey) return;
		if (!isUntitled(line.path) && !isInsideWorkspace(line.path, snapshot(state).workspace)) return;
		if (picked === "open") openMatch(line, true);
		else if (picked === "side") void openMatchToSide(line);
		else if (picked === "copy-line") void copyTextLocal(line.text.trim(), "Copied matched line.");
		else if (picked === "copy-match") {
			const off = line.textOffset ?? 0;
			const start = Math.max(0, first.column - 1 - off);
			const matched = line.text.slice(start, start + first.length);
			void copyTextLocal(matched, `Copied “${matched}”.`);
		} else if (picked === "copy-path") void copyTextLocal(`${line.path}:${line.line}`, `Copied ${baseName(line.path)}:${line.line}`);
		else if (picked === "copy-rel") void copyTextLocal(`${rel(line.path)}:${line.line}`, `Copied ${rel(line.path)}:${line.line}`);
		else if (picked === "replace") replaceInLine(line.path, line.line);
		else if (picked === "dismiss") dismissLine(line);
	};

	const openFileMenu = async (path: string, lines: readonly LineHit[], at: Point) => {
		const startEpoch = workspaceResetEpoch();
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const canReplace = replacing() && !noReplace() && !isPathReadOnly(path);
		const entries: RowMenuEntry[] = [
			{ label: "Open File", value: "open" },
			{ label: "Open to the Side", value: "side" },
			...(!isUntitled(path) ? [{ label: "Reveal in Explorer", value: "reveal" }] : []),
			"separator",
			{ label: "Copy Path", value: "copy-path" },
			{ label: "Copy Relative Path", value: "copy-rel" },
			{ label: "Copy File Name", value: "copy-name" },
			{ label: "Copy All Matches in File", value: "copy-all" },
			"separator",
			...(canReplace ? [{ label: "Replace in File", value: "replace" }] : []),
			{ label: "Dismiss", value: "dismiss", keys: "Del" },
		];
		const picked = await chooseFromMenu(`Results in ${baseName(path)}`, entries, at);
		if (!picked || workspaceResetEpoch() !== startEpoch || state.workspace?.root !== startRoot || workspaceKey() !== startWsKey) return;
		if (!isUntitled(path) && !isInsideWorkspace(path, snapshot(state).workspace)) return;
		if (picked === "open") void openFile(path, { keep: true });
		else if (picked === "side") void openToSide(path);
		else if (picked === "reveal") {
			void import("./Explorer").then((m) => {
				if (workspaceResetEpoch() !== startEpoch || state.workspace?.root !== startRoot || workspaceKey() !== startWsKey) return;
				if (!isInsideWorkspace(path, snapshot(state).workspace)) return;
				m.showInExplorer(path);
			});
		}
		else if (picked === "copy-path") void copyTextLocal(path, `Copied ${path}`);
		else if (picked === "copy-rel") void copyTextLocal(rel(path), `Copied ${rel(path)}`);
		else if (picked === "copy-name") void copyTextLocal(displayName(path), `Copied ${displayName(path)}`);
		else if (picked === "copy-all") {
			const dump = lines.map((l) => `${l.line}: ${l.text.trim()}`).join("\n");
			void copyTextLocal(dump, `Copied ${count(lines.length, "matched line", "matched lines")}.`);
		} else if (picked === "replace") replaceInFile(path);
		else if (picked === "dismiss") dismissFile(path);
	};

	const openFolderMenu = async (relDir: string, filePaths: readonly string[], at: Point) => {
		const startEpoch = workspaceResetEpoch();
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey();
		const entries: RowMenuEntry[] = [
			{ label: "Find in Folder…", value: "find" },
			{ label: "Copy Relative Path", value: "copy-rel" },
			"separator",
			{ label: "Dismiss Folder", value: "dismiss", keys: "Del" },
		];
		const picked = await chooseFromMenu(`Folder ${relDir}`, entries, at);
		if (!picked || workspaceResetEpoch() !== startEpoch || state.workspace?.root !== startRoot || workspaceKey() !== startWsKey) return;
		if (picked === "find") {
			findInFolder(relDir);
		} else if (picked === "copy-rel") void copyTextLocal(relDir, `Copied ${relDir}`);
		else if (picked === "dismiss") dismissFiles(filePaths);
	};

	const onSearchShortcut = (e: KeyboardEvent) => {
		const altKey = searchAltToggleKey(e);
		if (altKey === "c") {
			e.preventDefault();
			e.stopPropagation();
			flip("caseSensitive", setCaseSensitive, caseSensitive());
			return true;
		}
		if (altKey === "w") {
			e.preventDefault();
			e.stopPropagation();
			flip("wholeWord", setWholeWord, wholeWord());
			return true;
		}
		if (altKey === "r") {
			e.preventDefault();
			e.stopPropagation();
			flip("regex", setRegex, regex());
			return true;
		}
		if (altKey === "p" && replacing()) {
			e.preventDefault();
			e.stopPropagation();
			setPreserveCase(!preserveCase());
			return true;
		}
		if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key === "Enter" && replacing()) {
			e.preventDefault();
			e.stopPropagation();
			if (noReplace()) notify(`${noReplace()}.`);
			else void replaceAll();
			return true;
		}
		return false;
	};

	props?.onTestHooks?.({
		replaceAll,
		previewReplace,
		replaceInFile,
		replaceInLine,
		onSearchShortcut,
		toggleOpenEditorsOnly,
		setReplacement,
	});

	const IndentGuides = (props: { depth: number }) => (
		<Show when={props.depth > 0}>
			<For each={Array.from({ length: props.depth }, (_, i) => i)}>
				{(idx) => <span class="search-guide" style={{ left: `${12 + idx * 14}px` }} aria-hidden="true" />}
			</For>
		</Show>
	);

	const HitRow = (props: { line: LineHit; depth: number }) => {
		const rowKey = () => `${props.line.path}:${props.line.line}`;
		const isActive = () => props.line.matches.some((match) => match.id === activeMatch());
		/** The line's parts, each marked match with the column it starts at. */
		const parts = () => {
			const columns = markedColumns(props.line);
			let mark = 0;
			return segments(props.line, LEAD).map((part) => ({ ...part, column: part.match ? columns[mark++] : undefined }));
		};
		// A line cut short for the list (or a synthetic filter-only query, or a read-only folder file) cannot show inline diffs: it is only marked (C2-D7).
		const after = createMemo(() =>
			canPreviewReplaceLine({
				replacing: replacing(),
				syntheticQuery: searched().syntheticQuery,
				readOnly: isPathReadOnly(props.line.path),
				textOffset: props.line.textOffset,
				textLength: props.line.text.length,
				lineWindow: SEARCH_LINE_WINDOW,
			})
				? becomes(props.line)
				: null,
		);
		const canReplace = () => replacing() && !noReplace() && !isPathReadOnly(props.line.path);
		return (
			<Row
				class="tree-row hit"
				classList={{ selected: isActive() }}
				role="treeitem"
				level={props.depth + 1}
				selected={isActive()}
				key={rowKey()}
				style={{ "padding-left": `${8 + props.depth * 14}px` }}
				label={props.line.text.trim()}
				title={`Line ${props.line.line}${props.line.matches.length > 1 ? `, ${props.line.matches.length} matches` : ""}: ${props.line.text.trim()}`}
				// To stay or for a look, a result opens at its match.
				onKeep={() => openMatch(props.line, true)}
				onActivate={() => openMatch(props.line, false)}
				onKey={(e) => {
					if (e.key === "Delete") {
						dismissLine(props.line);
						return true;
					}
				}}
				onMenu={(at) => void openHitMenu(props.line, at)}
			>
				<IndentGuides depth={props.depth} />
				<span class="search-line-num">{props.line.line}</span>
				<span class="label">
					{/* A dozen characters of what comes before: in a side panel's width, more would push the match itself out of sight. */}
					<For each={parts()}>
						{(part) =>
							!part.match ? (
								part.text
							) : (
								<Show when={after()?.has(part.column!)} fallback={<mark>{part.text}</mark>}>
									{/* What is there now, struck out, and what would stand in its place. */}
									<del>{part.text}</del>
									<span class="visually-hidden"> becomes </span>
									<ins>{after()?.get(part.column!) ?? ""}</ins>
									<span class="visually-hidden"> </span>
								</Show>
							)
						}
					</For>
				</span>
				<span class="search-row-actions">
					<Show when={canReplace()}>
						<button
							type="button"
							class="search-row-act"
							tabindex={-1}
							title={`Replace match on line ${props.line.line}`}
							aria-label={`Replace match on line ${props.line.line}`}
							onMouseDown={(e) => e.preventDefault()}
							onClick={(e) => {
								e.stopPropagation();
								replaceInLine(props.line.path, props.line.line);
							}}
						>
							<Icon name="replace" />
						</button>
					</Show>
					<button
						type="button"
						class="search-dismiss search-row-act"
						tabindex={-1}
						title="Dismiss (Delete)"
						aria-label={`Dismiss match on line ${props.line.line}`}
						onMouseDown={(e) => e.preventDefault()}
						onClick={(e) => {
							e.stopPropagation();
							dismissLine(props.line);
						}}
					>
						<Icon name="close" />
					</button>
				</span>
			</Row>
		);
	};

	const FilePlaces = (props: { list: LineHit[]; depth: number }) => {
		const grouped = createMemo(() => byPlace(props.list));
		return (
			<For each={grouped()} keyed={([where]) => where}>
				{(entry) => {
					const where = () => entry()[0];
					const lines = () => entry()[1];
					return (
						<Show
							when={where()}
							fallback={
								<For each={lines()} keyed={(line) => line.matches[0]!.id}>
									{(line) => <HitRow line={line()} depth={props.depth} />}
								</For>
							}
						>
							<div class="tree-row place" style={{ "padding-left": `${8 + props.depth * 14}px` }} title={where()} aria-hidden="true">
								<IndentGuides depth={props.depth} />
								<span class="label">{where()}</span>
							</div>
							<For each={lines()} keyed={(line) => line.matches[0]!.id}>
								{(line) => <HitRow line={line()} depth={props.depth} />}
							</For>
						</Show>
					);
				}}
			</For>
		);
	};

	const FileGroupView = (props: { path: string; relPath: string; list: LineHit[]; depth: number; showDir: boolean }) => {
		const foldKey = () => `file:${props.path}`;
		const open = () => !isCollapsed(foldKey());
		const split = () => splitResultPath(props.relPath);
		const readOnly = () => isPathReadOnly(props.path);
		const canReplace = () => replacing() && !noReplace() && !readOnly();
		return (
			<>
				<Row
					class="tree-row file-head"
					role="treeitem"
					level={props.depth + 1}
					expanded={open()}
					key={foldKey()}
					style={{ "padding-left": `${6 + props.depth * 14}px` }}
					label={split().name}
					title={readOnly() ? `${shownPath(props.path)} (Read-only)` : shownPath(props.path)}
					onActivate={() => toggleCollapsed(foldKey())}
					onKeep={() => {
						void openFile(props.path, { keep: true });
						return true;
					}}
					onToggle={() => toggleCollapsed(foldKey())}
					onKey={(e) => {
						if (e.key === "Delete") {
							dismissFile(props.path);
							return true;
						}
					}}
					onMenu={(at) => void openFileMenu(props.path, props.list, at)}
				>
					<IndentGuides depth={props.depth} />
					<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
					<FileMark name={props.path} />
					<Show when={readOnly()}>
						<span class="search-ro-lock" title="Read-only folder">
							<Icon name="lock" />
						</span>
					</Show>
					<span class="search-file-label">
						<span class="search-file-name">{split().name}</span>
						<Show when={props.showDir && split().dir}>
							<span class="search-file-dir">{split().dir}</span>
						</Show>
					</span>
					<span class="search-count-badge" title={`${count(matchesIn(props.list), "match", "matches")} in ${split().name}`}>
						{matchesIn(props.list)}
					</span>
					<span class="search-row-actions">
						<Show when={canReplace()}>
							<button
								type="button"
								class="search-row-act"
								tabindex={-1}
								title={`Replace all in ${split().name}`}
								aria-label={`Replace all matches in ${split().name}`}
								onMouseDown={(e) => e.preventDefault()}
								onClick={(e) => {
									e.stopPropagation();
									replaceInFile(props.path);
								}}
							>
								<Icon name="replace-all" />
							</button>
						</Show>
						<button
							type="button"
							class="search-dismiss search-row-act"
							tabindex={-1}
							title={`Dismiss ${props.relPath} (Delete)`}
							aria-label={`Dismiss ${props.relPath} from results`}
							onMouseDown={(e) => e.preventDefault()}
							onClick={(e) => {
								e.stopPropagation();
								dismissFile(props.path);
							}}
						>
							<Icon name="close" />
						</button>
					</span>
				</Row>
				<Show when={open()}>
					<FilePlaces list={props.list} depth={props.depth + 1} />
				</Show>
			</>
		);
	};

	const TreeNodeView = (props: { node: SearchTreeNode; depth: number }) => (
		<Show
			when={props.node.kind === "folder" ? props.node : null}
			fallback={(() => {
				const file = () => (props.node as Extract<SearchTreeNode, { kind: "file" }>).file;
				return <FileGroupView path={file().path} relPath={file().relPath} list={file().lines} depth={props.depth} showDir={false} />;
			})()}
		>
			{(folder) => {
				const open = () => !isCollapsed(folder().key);
				return (
					<>
						<Row
							class="tree-row search-folder-head"
							role="treeitem"
							level={props.depth + 1}
							expanded={open()}
							key={folder().key}
							style={{ "padding-left": `${6 + props.depth * 14}px` }}
							label={folder().name}
							title={`${folder().relDir} (${count(folder().matchCount, "result")} in ${count(folder().fileCount, "file")})`}
							onActivate={() => toggleCollapsed(folder().key)}
							onToggle={() => toggleCollapsed(folder().key)}
							onKey={(e) => {
								if (e.key === "Delete") {
									dismissFiles(folder().filePaths);
									return true;
								}
							}}
							onMenu={(at) => void openFolderMenu(folder().relDir, folder().filePaths, at)}
						>
							<IndentGuides depth={props.depth} />
							<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
							<FileMark name={folder().name} folder={{ open: open() }} />
							<span class="search-folder-name">{folder().name}</span>
							<span class="search-count-badge" title={`${count(folder().matchCount, "result")} in ${count(folder().fileCount, "file")}`}>
								{folder().matchCount}
							</span>
							<span class="search-row-actions">
								<button
									type="button"
									class="search-dismiss search-row-act"
									tabindex={-1}
									title={`Dismiss ${folder().relDir} (Delete)`}
									aria-label={`Dismiss folder ${folder().relDir} from results`}
									onMouseDown={(e) => e.preventDefault()}
									onClick={(e) => {
										e.stopPropagation();
										dismissFiles(folder().filePaths);
									}}
								>
									<Icon name="close" />
								</button>
							</span>
						</Row>
						<Show when={open()}>
							<For each={folder().children} keyed={(child) => child.key}>
								{(child) => <TreeNodeView node={child()} depth={props.depth + 1} />}
							</For>
						</Show>
					</>
				);
			}}
		</Show>
	);

	const hasAnyQueryOrResults = () => Boolean(typed() || hits().length || status() !== "idle");

	const filterMenuItems = (): MenuItem[] => {
		const ticket = activeTicketScope();
		const items: MenuItem[] = [
			{ label: "All files", checked: scopeActive("", ""), run: () => applyScope("", "") },
			{ label: "Code only", checked: inCodeScope(), run: () => applyScope("", codeExcludeGlob()) },
			{ label: "Docs only", checked: inDocsScope(), run: () => applyScope(docsIncludeGlob(), "") },
		];
		if (ticket) {
			items.push({
				label: `This ticket (${ticket.key})`,
				checked: ticketScopeKey() === ticket.key,
				run: () => applyTicketScope(ticket.key),
			});
		}
		const replaceBlock = noReplace();
		items.push(
			"separator",
			{
				label: "Safe docs (protect YAML, links & JSON)",
				checked: safeDocs(),
				run: () => setSafeDocs(!safeDocs()),
			},
			{
				label: "Preview replace changes…",
				disabled: Boolean(replaceBlock),
				why: replaceBlock || undefined,
				run: () => void previewReplace(),
			},
		);
		if (hasCustomFilter() || include().trim() || exclude().trim()) {
			items.push("separator", {
				label: "Clear Scope & Options",
				run: () => {
					const prev = document.activeElement;
					setTicketScopeKey(null);
					setOpenEditorsOnly(false);
					setInclude("");
					setExclude("");
					setChoosing(false);
					setUseExcludes(true);
					setSafeDocs(true);
					if (typed()) {
						void run({
							ticketScopeKey: null,
							openEditorsOnly: false,
							include: "",
							exclude: "",
							choosing: false,
							useExcludes: true,
						});
					}
					keepFocusInSearch(prev);
				},
			});
		}
		return items;
	};

	return (
		<div class="panel-body" data-panel="search">
			<div class="panel-title" onKeyDown={(e) => void onSearchShortcut(e)}>
				<span>Search</span>
				<div class="search-title-actions">
					<IconButton
						label="Refresh search"
						title="Refresh"
						icon="refresh"
						disabled={!typed() && status() === "idle"}
						onClick={() => void run({ query: typed() })}
					/>
					<IconButton
						label="Clear search results"
						title="Clear Search Results"
						icon="clear-all"
						disabled={!hasAnyQueryOrResults()}
						onClick={clearSearch}
					/>
					<Menu
						floating
						class={hasCustomFilter() ? "docs-filter-menu on" : "docs-filter-menu"}
						label={hasCustomFilter() ? "Search scope and options: a scope or option is active" : "Search scope and options"}
						title="Scope (All, Code, Docs, Ticket), Safe docs & Replace preview"
						items={filterMenuItems}
					>
						<Icon name={hasCustomFilter() ? "filter-filled" : "filter"} />
					</Menu>
					<IconButton
						label={treeView() ? "View search results as list" : "View search results as tree"}
						title={treeView() ? "View as List" : "View as Tree"}
						icon={treeView() ? "list-flat" : "list-tree"}
						disabled={!groups().length}
						onClick={toggleViewMode}
					/>
					<IconButton
						label={allCollapsed() ? "Expand all results" : "Collapse all results"}
						title={allCollapsed() ? "Expand All" : "Collapse All"}
						icon={allCollapsed() ? "expand-all" : "collapse-all"}
						disabled={!groups().length}
						onClick={toggleCollapseAll}
					/>
				</div>
			</div>
			<form
				class="search-form"
				role="search"
				onSubmit={(e) => (e.preventDefault(), void run())}
				// Trigger search on Enter for search/include/exclude inputs, never for Replace With or checkboxes.
				onKeyDown={(e) => {
					if (onSearchShortcut(e)) return;
					if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
					if (e.target.type === "checkbox" || e.target.hasAttribute("data-replace-input")) {
						e.preventDefault();
						return;
					}
					e.preventDefault();
					void run();
				}}
			>
				<div class="search-widget">
					<button
						type="button"
						class="search-fold"
						title={replacing() ? "Toggle Replace (Hide)" : "Toggle Replace"}
						aria-label="Replace across files"
						aria-expanded={replacing() ? "true" : "false"}
						onClick={() => {
							const prev = document.activeElement;
							setReplacing(!replacing());
							keepFocusInSearch(prev);
						}}
					>
						<Icon name={replacing() ? "chevron-down" : "chevron-right"} />
					</button>
					<div class="search-inputs">
						<div class="search-row">
							<div class={["search-input-box", { invalid: status() === "failed" }]}>
								<input
									// The keyboard comes with being asked for (`focusSearch`, `showPanel`), not with being drawn: after a
									// restart with Search open, what was typed went into this box and not into the script (ADR 0064).
									ref={(el) => (input = el)}
									value={typed()}
									onInput={(e) => {
										searches.leave();
										const val = e.currentTarget.value;
										setTyped(val);
										scheduleSearch({ query: val });
									}}
									onBlur={() => {
										searches.leave();
										if (asked() === typed()) searches.add(typed());
									}}
									id="search-input"
									data-autofocus=""
									spellcheck="false"
									autocomplete="off"
									aria-label="Search"
									aria-invalid={status() === "failed" ? "true" : undefined}
									placeholder="Search"
									onKeyDown={(e) => {
										const el = e.currentTarget;
										if (stepThrough(searches, e)) {
											setTyped(el.value);
											scheduleSearch({ query: el.value }, 120);
											return;
										}
										if (e.key === "ArrowUp") return e.preventDefault();
										if (e.key === "ArrowDown" && focusRowsBelow(el)) e.preventDefault();
									}}
								/>
								<div class="search-inline-toggles">
									<IconButton
										label="Match case"
										title="Match Case (Alt+C)"
										icon="case-sensitive"
										pressed={caseSensitive()}
										onClick={() => flip("caseSensitive", setCaseSensitive, caseSensitive())}
									/>
									<IconButton
										label="Match whole word"
										title="Match Whole Word (Alt+W)"
										icon="whole-word"
										pressed={wholeWord()}
										onClick={() => flip("wholeWord", setWholeWord, wholeWord())}
									/>
									<IconButton
										label="Use a regular expression"
										title="Use Regular Expression (Alt+R)"
										icon="regex"
										pressed={regex()}
										onClick={() => flip("regex", setRegex, regex())}
									/>
								</div>
							</div>
						</div>
						<Show when={replacing()}>
							<div class="search-row search-replace-row">
								<div class="search-input-box">
									<input
										data-replace-input=""
										spellcheck="false"
										autocomplete="off"
										aria-label="Replace"
										placeholder="Replace"
										title={regex() ? "Replace ($1 for capture group, $& for whole match)" : "Replace"}
										value={replacement()}
										onInput={(e) => (replacements.leave(), setReplacement(e.currentTarget.value))}
										onBlur={() => (replacements.leave(), replacements.add(replacement()))}
										onKeyDown={(e) => void (stepThrough(replacements, e) && setReplacement(e.currentTarget.value))}
									/>
									<div class="search-inline-toggles">
										<IconButton
											label="Preserve Case"
											title="Preserve Case (Alt+P)"
											icon="preserve-case"
											pressed={preserveCase()}
											onClick={() => setPreserveCase(!preserveCase())}
										/>
									</div>
								</div>
								{/* Not the button's own "disabled": it keeps the keyboard, and says why it does nothing. */}
								<button
									type="button"
									class="search-replace search-replace-icon"
									aria-label="Replace all"
									aria-disabled={noReplace() ? "true" : undefined}
									title={noReplace() || `Replace All (${replaceAllShortcutLabel()})`}
									onClick={() => (noReplace() ? notify(`${noReplace()}.`) : void replaceAll())}
								>
									<Icon name="replace-all" />
								</button>
							</div>
						</Show>
					</div>
				</div>
				<Show when={!choosing()}>
					<div class="search-details-seam">
						<Show when={activeScopeChip() || openEditorsOnly() || !useExcludes()}>
							<div class="docs-filter-chips" role="group" aria-label="Active search scope">
								<Show when={activeScopeChip()}>
									{(chip) => (
										<button type="button" class="docs-tag-active" title={chip().title} onClick={chip().clear}>
											<span>{chip().label}</span>
											<Icon name="close" />
										</button>
									)}
								</Show>
								<Show when={openEditorsOnly()}>
									<button type="button" class="docs-tag-active" title="Searching open editors only. Click to search all files." onClick={toggleOpenEditorsOnly}>
										<span>Open Editors</span>
										<Icon name="close" />
									</button>
								</Show>
								<Show when={!useExcludes()}>
									<button type="button" class="docs-tag-active" title="Searching ignored and excluded files. Click to restore default excludes." onClick={toggleUseExcludes}>
										<span>Ignored included</span>
										<Icon name="close" />
									</button>
								</Show>
							</div>
						</Show>
						<button
							type="button"
							class="search-details-toggle"
							aria-label="Toggle Search Details"
							aria-expanded="false"
							title="Toggle Search Details (files to include/exclude)"
							onClick={toggleDetails}
						>
							<Icon name="ellipsis" />
						</button>
					</div>
				</Show>
				<Show when={choosing()}>
					<div class="search-details">
						<div class="search-detail-field">
							<div class="search-field-head">
								<label class="search-field-label" for="search-include-input">
									files to include
								</label>
								<button
									type="button"
									class="search-details-toggle"
									aria-label="Toggle Search Details"
									aria-expanded="true"
									title="Hide files to include/exclude"
									onClick={toggleDetails}
								>
									<Icon name="ellipsis" />
								</button>
							</div>
							<div class="search-input-box">
								<input
									id="search-include-input"
									spellcheck="false"
									autocomplete="off"
									aria-label="Files to include"
									title="Patterns with commas between: *.ssl, src/DueDates, docs/**/*.md. Empty for every file."
									placeholder="e.g. *.ssl, src/**/include"
									value={include()}
									onInput={(e) => {
										const val = e.currentTarget.value;
										setTicketScopeKey(null);
										setInclude(val);
										if (typed()) scheduleSearch({ ticketScopeKey: null, include: val }, 280);
									}}
								/>
								<div class="search-inline-toggles">
									<IconButton
										label="Search only in Open Editors"
										title="Search only in Open Editors"
										icon="book"
										pressed={openEditorsOnly()}
										onClick={toggleOpenEditorsOnly}
									/>
								</div>
							</div>
						</div>
						<div class="search-detail-field">
							<label class="search-field-label" for="search-exclude-input">
								files to exclude
							</label>
							<div class="search-input-box">
								<input
									id="search-exclude-input"
									spellcheck="false"
									autocomplete="off"
									aria-label="Files to exclude"
									title="Patterns with commas between: tests, *.md. These are left out even when included above."
									placeholder=""
									value={exclude()}
									onInput={(e) => {
										const val = e.currentTarget.value;
										setTicketScopeKey(null);
										setExclude(val);
										if (typed()) scheduleSearch({ ticketScopeKey: null, exclude: val }, 280);
									}}
								/>
								<div class="search-inline-toggles">
									<IconButton
										label="Use Exclude Settings and Ignore Files"
										title={
											useExcludes()
												? "Use Exclude Settings and Ignore Files (On — skipping .gitignore, dist, build, node_modules)"
												: "Use Exclude Settings and Ignore Files (Off — searching ignored and excluded files)"
										}
										icon="exclude"
										pressed={useExcludes()}
										onClick={toggleUseExcludes}
									/>
								</div>
							</div>
						</div>
						<Show when={activeScopeChip()}>
							{(chip) => (
								<div class="docs-filter-chips" role="group" aria-label="Active search scope">
									<button type="button" class="docs-tag-active" title={chip().title} onClick={chip().clear}>
										<span>{chip().label}</span>
										<Icon name="close" />
									</button>
								</div>
							)}
						</Show>
					</div>
				</Show>
				<Show when={showDocChips()}>
					<div class="search-doc-tokens" role="group" aria-label="Document metadata filter chips">
						<For each={topTags()}>
							{(bucket) => {
								const tok = formatToken("tag", bucket.tag);
								return (
									<button
										type="button"
										class={{ on: hasQueryToken(tok) }}
										aria-pressed={hasQueryToken(tok) ? "true" : "false"}
										title={`Filter Docs by #${bucket.tag} (${bucket.count})`}
										onClick={() => toggleQueryToken(tok)}
									>
										#{bucket.tag}
									</button>
								);
							}}
						</For>
						<For each={workspaceStatuses()}>
							{(st) => {
								const tok = formatToken("status", st.label);
								return (
									<button
										type="button"
										class={{ on: hasQueryToken(tok) }}
										aria-pressed={hasQueryToken(tok) ? "true" : "false"}
										title={`Filter Docs by ${tok}${st.count ? ` (${st.count})` : ""}`}
										onClick={() => toggleQueryToken(tok)}
									>
										status:{st.label}
									</button>
								);
							}}
						</For>
						<button
							type="button"
							class={{ on: hasQueryToken("task:open") }}
							aria-pressed={hasQueryToken("task:open") ? "true" : "false"}
							title="Match unchecked checklist tasks (- [ ])"
							onClick={() => toggleQueryToken("task:open")}
						>
							task:open
						</button>
					</div>
				</Show>
			</form>
			<div class={["search-progress", { busy: status() === "busy" }]} aria-hidden="true">
				<div class="search-progress-bar" />
			</div>
			<Show when={status() === "failed"}>
				<div class="search-error-banner" role="alert">
					<Icon name="error" />
					<span>{summary()}</span>
				</div>
			</Show>
			<Show when={status() !== "failed" && status() !== "idle"}>
				<div class="search-status-bar" role="status" onKeyDown={(e) => void onSearchShortcut(e)}>
					<span class="search-status-text">{summary()}</span>
					<Show when={dismissedHitCount() > 0}>
						<button type="button" class="link search-status-action" onClick={restoreDismissed}>
							Restore {dismissedHitCount()}
						</button>
					</Show>
					<Show when={status() === "done" && ignoredFiles() > 0 && !docFilterNote()}>
						<span class="search-status-left-out">
							{count(ignoredFiles(), "file")} not searched: .gitignore names {ignoredFiles() === 1 ? "it" : "them"}.{" "}
							<button type="button" class="link search-status-action" onClick={toggleUseExcludes} title="Search the files that .gitignore names and the folders that are left out (dist, build, node_modules), too">
								Search {ignoredFiles() === 1 ? "it" : "them"} too
							</button>
						</span>
					</Show>
					<Show when={status() === "done" && !visibleHits().length && !dismissedHitCount() && (narrowed() || switchesOn().length > 0)}>
						<button type="button" class="link search-status-action" onClick={clearAllFilters}>
							Clear filters
						</button>
					</Show>
				</div>
			</Show>
			<div class="search-results-wrap" onKeyDown={(e) => void onSearchShortcut(e)}>
				<Rows role="tree" label="Search results" class="tree search-results">
					<Show
						when={treeView()}
						fallback={
							<For each={fileGroups()} keyed={(fg) => fg.path}>
								{(fg) => <FileGroupView path={fg().path} relPath={fg().relPath} list={fg().lines} depth={0} showDir={true} />}
							</For>
						}
					>
						<For each={searchTree()} keyed={(node) => node.key}>
							{(node) => <TreeNodeView node={node()} depth={0} />}
						</For>
					</Show>
				</Rows>
			</div>
		</div>
	);
}
