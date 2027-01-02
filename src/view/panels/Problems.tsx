// VS Code-aligned Problems panel: Tree view & Table view toggle, active file
// promoted to the top as a normal collapsible file group with clean hairline
// delineation from other project files, and single-bar header actions (ADR 0050).
import { Icon, type IconName } from "../Icon";
import { createEffect, createMemo, createRoot, createSignal, For, runWithOwner, Show, untrack } from "solid-js";
import { monaco } from "../editor/monaco";
import { closedFiles, useClosedProblems } from "../closedProblems";
import { docAuditData } from "../docAudit";
import { diagnostics, isSafeDiagnosticUri, normalizeSeverity, type Diagnostic } from "../lsp/session";
import { canonical, displayName, isInsideWorkspace, isUntitled, onWorkspaceFullReset, openFile, relativeInWorkspace, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { docIssueCode } from "../../shared/contextMenu";
import { baseName, dirName, hasControlChars, hasDotGitSegment, hasScratchSegment } from "../../shared/paths";
import { FilterBox, filterKey, filterMenuItem, filterShortcutLabel, filterToggle } from "../FilterBox";
import { isMacPlatform } from "../keys";
import { Menu } from "../Menu";
import { focusRowsBelow, Row, Rows, type Point } from "./Rows";
import { chooseFromMenu, type RowMenuEntry } from "./RowMenu";
import { frontUnchecked, serverDown, serverSilent } from "./server";
import { fileInFront } from "../editor/Review";
import { FileMark } from "../FileMark";
import {
	addTallies,
	buildProblemTableRows,
	closedProblems,
	DEFAULT_SEVERITY_FILTER,
	diagnosticMatchesQuery,
	firstFiles,
	formatProblemCopyText,
	INITIAL_PROBLEMS_FOLD_STATE,
	isProjectProblemsOpen,
	isSeverityFiltered,
	MAX_CLOSED_PROBLEMS,
	MAX_PROBLEMS_PER_FILE,
	MAX_PROBLEMS_TABLE_ROWS,
	nextTableSort,
	partitionProblems,
	reduceProblemsFoldState,
	severityAllowed,
	tallyDiagnostics,
	type ProblemFileGroup,
	type ProblemsFoldAction,
	type ProblemsFoldState,
	type ProblemsSeverityFilter,
	type ProblemsSourceScope,
	type ProblemsTableSort,
	type ProblemsTableSortKey,
	type ProblemsViewMode,
	type ProblemTally,
} from "./problemsModel";

const MARK: (IconName | null)[] = [null, "error", "warning", "info", "circle-small-filled"];
const CLASS = ["", "error", "warning", "info", "hint"];
/** What a severity mark means, in a word: read out, and shown on hover. */
export const SEVERITY = ["", "Error", "Warning", "Note", "Hint"];

/** True when a diagnostic URI is allowed to surface and open from Problems (blocks `.git`, `.ssl-studio`, and non-file/untitled schemes). */
export function isSafeProblemUri(uri: string): boolean {
	return isSafeDiagnosticUri(uri);
}

/** Platform-aware tooltip for the Problems filter funnel button (`Cmd+F` on macOS, `Ctrl+F` elsewhere). */
export const problemsFilterButtonTitle = (mac = isMacPlatform()): string =>
	`Filter Problems by text, active file, severity, or source (${filterShortcutLabel(mac)})`;

/** Captures workspace identity & full-reset epoch before async Problems menu actions so mid-action switches abort cleanly. */
export function captureProblemsWorkspaceGuard() {
	const startRoot = state.workspace?.root ?? "";
	const startKey = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	return () =>
		(state.workspace?.root ?? "") === startRoot &&
		workspaceKey() === startKey &&
		workspaceResetEpoch() === startEpoch;
}

/** Resolves a diagnostic URI to a path `openFile()` understands, preserving `untitled:` buffers verbatim. */
export function problemPath(uri: string): string {
	return isUntitled(uri) ? uri : monaco.Uri.parse(uri).fsPath;
}

/** Collision-free dedup key incorporating file, line, column, code, and message so same-line findings never drop each other. */
export function problemDedupKey(fsPath: string, line: number, column: number, code: string, message: string): string {
	return `${fsPath}:${line}:${column}:${code}:${message}`;
}

/** Stable Row key for a diagnostic, disambiguated across multiple findings on the same line. */
export function problemRowKey(uri: string, d: Pick<Diagnostic, "line" | "column" | "code" | "message">): string {
	return `${uri}#${d.line}:${d.column}:${d.code ?? ""}:${d.message}`;
}

type FileProblems = { uri: string; path: string; canonPath: string; list: Diagnostic[] };
let merged: (() => FileProblems[]) | undefined;

/** The problems of the whole project by file. Gathered once for a change, however many counts, labels and lists show them. */
export function collectMergedProblems(): FileProblems[] {
	merged ??= runWithOwner(null, () => createRoot(() => createMemo(gatherProblems)));
	return merged();
}

function gatherProblems(): FileProblems[] {
	const byPath = new Map<string, FileProblems>();
	const seenKeys = new Set<string>();
	for (const [uri, list] of Object.entries(diagnostics)) {
		if (!list?.length || !isSafeProblemUri(uri)) continue;
		const path = problemPath(uri);
		const fsPath = canonical(path);
		const entry = byPath.get(fsPath) ?? { uri, path, canonPath: fsPath, list: [] };
		for (const raw of list) {
			const sev = normalizeSeverity(raw.severity);
			const d: Diagnostic = raw.severity === sev ? raw : { ...raw, severity: sev };
			const dedupKey = problemDedupKey(fsPath, d.line, d.column ?? 1, d.code ?? "", d.message);
			if (seenKeys.has(dedupKey)) continue;
			seenKeys.add(dedupKey);
			entry.list.push(d);
		}
		if (entry.list.length) byPath.set(fsPath, entry);
	}
	// Fold workspace-wide doc audit issues (broken #heading anchors, malformed YAML, ADR 0008 tables,
	// code citations, duplicate headings, schema drift, orphan & stale docs) into Problems under
	// `source: "docs"`, deduplicated against already-open file diagnostics.
	const hasWorkspace = Boolean(state.workspace?.root);
	for (const issue of docAuditData().issues) {
		if (!issue.path || hasControlChars(issue.path) || hasDotGitSegment(issue.path) || hasScratchSegment(issue.path)) continue;
		if (hasWorkspace && !isInsideWorkspace(issue.path)) continue;
		const fsPath = canonical(issue.path);
		const code = docIssueCode(issue.kind);
		const col = issue.column ?? 1;
		const dedupKey = problemDedupKey(fsPath, issue.line, col, code, issue.message);
		if (seenKeys.has(dedupKey)) continue;
		seenKeys.add(dedupKey);
		const uri = monaco.Uri.file(issue.path).toString();
		const entry = byPath.get(fsPath) ?? { uri, path: issue.path, canonPath: fsPath, list: [] };
		entry.list.push({
			uri,
			line: issue.line,
			column: col,
			endLine: issue.line,
			endColumn: col + 1,
			severity: issue.level === "warn" ? 2 : 3,
			message: issue.message,
			code,
			source: "docs",
		});
		byPath.set(fsPath, entry);
	}
	return [...byPath.values()];
}

export const counts = () => {
	const c = { errors: 0, warnings: 0, other: 0 };
	for (const { list } of collectMergedProblems()) {
		for (const d of list) d.severity === 1 ? c.errors++ : d.severity === 2 ? c.warnings++ : c.other++;
	}
	return c;
};

/** Independent problem counts split between the currently active file and all other project files. */
export const scopedCounts = (): { active: ProblemTally; project: ProblemTally; total: ProblemTally; activeLabel: string | null } => {
	const current = fileInFront();
	const activeCanon = current ? canonical(current) : null;
	let activeList: Diagnostic[] = [];
	const projectList: Diagnostic[] = [];
	for (const entry of collectMergedProblems()) {
		if (activeCanon && entry.canonPath === activeCanon) activeList = entry.list;
		else projectList.push(...entry.list);
	}
	const active = tallyDiagnostics(activeList);
	const project = tallyDiagnostics(projectList);
	return {
		active,
		project,
		total: {
			errors: active.errors + project.errors,
			warnings: active.warnings + project.warnings,
			other: active.other + project.other,
			total: active.total + project.total,
		},
		activeLabel: current ? (isUntitled(current) ? displayName(current) : baseName(current)) : null,
	};
};

const openCanonPaths = (): Set<string> => new Set(state.groups.flatMap((group) => group.tabs.map((tab) => canonical(tab))));

type ClosedProblems = FileProblems & { label: string; docs: boolean };
let closedOnes: { entries: () => ClosedProblems[]; tally: () => ProblemTally } | undefined;

/**
 * The files that are not open and have findings. One that was opened since the server was asked has its own in the list of
 * the open ones. There can be thousands: what a file is called is worked out once, and only when they or the tabs change.
 */
const closedEntries = () =>
	(closedOnes ??= runWithOwner(null, () =>
		createRoot(() => {
			const named = createMemo(() =>
				closedFiles().map(({ uri, list }): ClosedProblems => {
					const path = problemPath(uri);
					return { uri, path, canonPath: canonical(path), list, label: relForProblemUri(uri), docs: isDocPath(path) };
				}),
			);
			const entries = createMemo(() => {
				const open = openCanonPaths();
				return named().filter(({ canonPath }) => !open.has(canonPath));
			});
			return { entries, tally: createMemo(() => entries().reduce((sum, { list }) => addTallies(sum, tallyDiagnostics(list)), tallyDiagnostics([]))) };
		}),
	))!;

/** What is counted of them while Problems shows them. The counts on the tab and the status bar are without these (ADR 0138). */
export const closedTally = (): ProblemTally | null => (state.bottomView === "problems" && state.settings.layout.bottom && closedFiles().length ? closedEntries().tally() : null);

/** The mark for a severity, named for assistive tech. */
export function SeverityMark(props: { severity: number }) {
	const sev = () => normalizeSeverity(props.severity);
	return (
		<span class={`sev ${CLASS[sev()]}`} role="img" aria-label={SEVERITY[sev()]} title={SEVERITY[sev()]}>
			<Show when={MARK[sev()]}>{(name) => <Icon name={name()} />}</Show>
		</span>
	);
}

// Shared reactive state between bottom-tabs header actions and the Problems body.
const [problemsScope, setProblemsScope] = createSignal<ProblemsSourceScope>("all");
const [activeFileOnly, setActiveFileOnly] = createSignal(false);
const [severityFilter, setSeverityFilter] = createSignal<ProblemsSeverityFilter>({ ...DEFAULT_SEVERITY_FILTER });
const [problemsQuery, setProblemsQuery] = createSignal("");
/** The one rule whose findings are shown, as `ruleOf` names it, or null for all of them. */
const [problemsRule, setProblemsRule] = createSignal<string | null>(null);
/** What a finding is called where findings are told apart by their rule. */
export const ruleOf = (d: { code?: string }): string => d.code ?? "(no code)";
const [viewMode, setViewMode] = createSignal<ProblemsViewMode>("tree");
const [tableSort, setTableSort] = createSignal<ProblemsTableSort>({ key: "priority", dir: "asc" });
const [foldState, setFoldState] = createSignal<ProblemsFoldState>(INITIAL_PROBLEMS_FOLD_STATE);
const dispatchFold = (action: ProblemsFoldAction) => setFoldState((prev) => reduceProblemsFoldState(prev, action));
const currentCollapsed = () => foldState().currentCollapsed;
const collapsedProjectUris = () => foldState().collapsedProjectUris;
const projectOpenOverride = () => foldState().projectOpenOverride;
const setCurrentCollapsed = (next: boolean | ((v: boolean) => boolean)) => {
	setFoldState((prev) => {
		const want = typeof next === "function" ? next(prev.currentCollapsed) : next;
		return want !== prev.currentCollapsed ? reduceProblemsFoldState(prev, { type: "toggleCurrent" }) : prev;
	});
};
/** Whether the files that are not open are listed: null until somebody says so, and then only what was looked for is. */
const [closedOverride, setClosedOverride] = createSignal<boolean | null>(null);
const problemsFilterBox = filterToggle(problemsQuery, setProblemsQuery);
let lastProblemsRoot: string | undefined;
let lastProblemsActivePath: string | null | undefined;

const clearAllProblemsFilters = () => {
	problemsFilterBox.clear();
	setSeverityFilter({ ...DEFAULT_SEVERITY_FILTER });
	setActiveFileOnly(false);
	setProblemsRule(null);
	setProblemsScope("all");
};

const resetProblemsWorkspaceState = () => {
	clearAllProblemsFilters();
	dispatchFold({ type: "resetWorkspace" });
	setClosedOverride(null);
};

// Always clear module-level Problems filters & folds on full workspace resets (even while unmounted or same-Primary [A,B]->[A,C]).
onWorkspaceFullReset(() => {
	lastProblemsRoot = untrack(() => state.workspace?.root);
	lastProblemsActivePath = undefined;
	resetProblemsWorkspaceState();
});

/** Exposed Problems filter/fold state controller for deterministic reactive tests. */
export const problemsPanelState = {
	scope: problemsScope,
	setScope: setProblemsScope,
	activeFileOnly,
	setActiveFileOnly,
	severityFilter,
	setSeverityFilter,
	query: problemsQuery,
	setQuery: setProblemsQuery,
	filterBox: problemsFilterBox,
	foldState,
	dispatchFold,
	viewMode,
	setViewMode,
	tableSort,
	setTableSort,
	reset: () => {
		lastProblemsActivePath = undefined;
		resetProblemsWorkspaceState();
	},
};

const isDocPath = (path: string) => /\.(md|markdown|json|toml|xml|csv|tsv|tab)$/i.test(path);
const isDocDiag = (uri: string, d: Diagnostic): boolean => d.source === "docs" || isDocPath(problemPath(uri));

const isProblemsFiltering = () =>
	isSeverityFiltered(severityFilter()) ||
	Boolean(problemsQuery().trim()) ||
	problemsRule() !== null ||
	activeFileOnly() ||
	problemsScope() !== "all";

const toggleSeverity = (key: keyof ProblemsSeverityFilter) => {
	setSeverityFilter((prev) => ({ ...prev, [key]: !prev[key] }));
};

/** Shows Problems with the findings of one rule. What it was narrowed by until then could hide them. */
export const showRuleInProblems = (rule: string) => {
	clearAllProblemsFilters();
	setProblemsRule(rule);
	dispatchFold({ type: "queryChanged" });
	setState((s) => {
		s.bottomView = "problems";
		s.settings.layout.bottom = true;
	});
};

const collapseAllProblems = () => {
	dispatchFold({ type: "collapseAll", uris: [...collectMergedProblems(), ...closedFiles()].map((e) => e.uri) });
};

const expandAllProblems = () => {
	dispatchFold({ type: "expandAll" });
};

/**
 * Compact VS Code-style Problems controls mounted directly in the single `.bottom-tabs`
 * header bar (Filter funnel, Collapse All in Tree view, and View as Tree / Table toggle).
 */
export function ProblemsHeaderActions() {
	const hasDocIssues = createMemo(() =>
		collectMergedProblems().some(({ uri, list }) => list.some((d) => isDocDiag(uri, d))),
	);
	const scopeCounts = createMemo(() => {
		let code = 0;
		let docsN = 0;
		for (const { uri, list } of collectMergedProblems()) {
			for (const d of list) {
				if (isDocDiag(uri, d)) docsN++;
				else code++;
			}
		}
		return { all: code + docsN, code, docs: docsN };
	});

	return (
		<div class="bottom-problems-acts">
			<Menu
				floating
				class={isProblemsFiltering() ? "bottom-action docs-filter-menu on" : "bottom-action docs-filter-menu"}
				label={isProblemsFiltering() ? "Filter Problems: a filter is on" : "Filter Problems"}
				title={problemsFilterButtonTitle()}
				items={() => [
					filterMenuItem(problemsFilterBox, undefined, "Filter by Text…"),
					...(fileInFront()
						? [
								"separator" as const,
								{ label: "Show Active File Only", checked: activeFileOnly(), run: () => setActiveFileOnly((v) => !v) },
							]
						: []),
					"separator",
					{ label: "Show Errors", checked: severityFilter().errors, run: () => toggleSeverity("errors") },
					{ label: "Show Warnings", checked: severityFilter().warnings, run: () => toggleSeverity("warnings") },
					{ label: "Show Notes & Hints", checked: severityFilter().info, run: () => toggleSeverity("info") },
					...(hasDocIssues()
						? [
								"separator" as const,
								{ label: `All Sources (${scopeCounts().all})`, checked: problemsScope() === "all", run: () => setProblemsScope("all") },
								{ label: `Code Only (${scopeCounts().code})`, checked: problemsScope() === "code", run: () => setProblemsScope("code") },
								{ label: `Docs Only (${scopeCounts().docs})`, checked: problemsScope() === "docs", run: () => setProblemsScope("docs") },
							]
						: []),
					...(viewMode() === "tree"
						? [
								"separator" as const,
								{ label: "Expand All Files", run: expandAllProblems },
								{ label: "Collapse All Files", run: collapseAllProblems },
							]
						: []),
					...(isProblemsFiltering()
						? [
								"separator" as const,
								{ label: "Clear Filters", run: clearAllProblemsFilters },
							]
						: []),
				]}
			>
				<Icon name={isProblemsFiltering() ? "filter-filled" : "filter"} />
			</Menu>
			<Show when={viewMode() === "tree"}>
				<button
					type="button"
					class="bottom-action"
					title="Collapse All"
					aria-label="Collapse all problem file groups"
					onClick={collapseAllProblems}
				>
					<Icon name="collapse-all" />
				</button>
			</Show>
			<button
				type="button"
				data-problems-view-toggle="true"
				class={`bottom-action${viewMode() === "table" ? " active" : ""}`}
				title={viewMode() === "tree" ? "View as Table" : "View as Tree"}
				aria-label={viewMode() === "tree" ? "View problems as Table" : "View problems as Tree"}
				aria-pressed={viewMode() === "table" ? "true" : "false"}
				onClick={() => setViewMode((m) => (m === "tree" ? "table" : "tree"))}
			>
				<Icon name={viewMode() === "tree" ? "table" : "list-tree"} />
			</button>
			<span class="bottom-tab-sep" aria-hidden="true" />
		</div>
	);
}

const relForProblemUri = (uri: string) => {
	if (isUntitled(uri)) return displayName(uri);
	return relativeInWorkspace(problemPath(uri));
};

/** Context menu for a Problems row (Open / Copy message / Copy full / Copy code), guarded against mid-menu workspace resets. */
export async function openProblemMenu(uri: string, diag: Diagnostic, at: Point) {
	const sameWorkspace = captureProblemsWorkspaceGuard();
	const sev = normalizeSeverity(diag.severity);
	const OPEN = "Open";
	const COPY_MSG = "Copy message";
	const COPY_FULL = "Copy message with location";
	const COPY_CODE = diag.code ? `Copy rule code (${diag.code})` : "";
	const items: RowMenuEntry[] = [
		OPEN,
		"separator",
		COPY_MSG,
		COPY_FULL,
		...(COPY_CODE ? [COPY_CODE] : []),
	];
	const picked = await chooseFromMenu(`${SEVERITY[sev]} at line ${diag.line}`, items, at);
	if (!picked || !sameWorkspace()) return;
	if (picked === OPEN) {
		if (!isSafeProblemUri(uri)) return;
		await openFile(problemPath(uri), {
			reveal: { line: diag.line, column: diag.column, endLine: diag.endLine, endColumn: diag.endColumn },
		});
		return;
	}
	const { copyText } = await import("../commands");
	if (!sameWorkspace()) return;
	const display = relForProblemUri(uri);
	if (picked === COPY_MSG) {
		await copyText(formatProblemCopyText(diag, display, "message"), "Copied problem message.");
	} else if (picked === COPY_FULL) {
		await copyText(formatProblemCopyText(diag, display, "full"), "Copied problem with location.");
	} else if (COPY_CODE && picked === COPY_CODE) {
		await copyText(formatProblemCopyText(diag, display, "code"), `Copied rule code ${diag.code}.`);
	}
}

export function Problems() {
	const mergedFiles = createMemo(collectMergedProblems);
	useClosedProblems();

	const hasDocIssues = createMemo(() =>
		mergedFiles().some(({ uri, list }) => list.some((d) => isDocDiag(uri, d))),
	);
	createEffect(
		() => state.workspace?.root,
		(root) => {
			if (root !== lastProblemsRoot) {
				lastProblemsRoot = root;
				lastProblemsActivePath = undefined;
				resetProblemsWorkspaceState();
			}
		},
	);
	createEffect(
		() => !hasDocIssues() && problemsScope() !== "all",
		(shouldReset) => {
			if (shouldReset) setProblemsScope("all");
		},
	);
	createEffect(
		() => !fileInFront() && activeFileOnly(),
		(shouldReset) => {
			if (shouldReset) setActiveFileOnly(false);
		},
	);
	// When switching to a different active file, expand its group so its diagnostics are immediately visible;
	// remounting Problems on the same active file (e.g. Problems -> Output -> Problems) preserves collapsed state (C2P2-D2).
	createEffect(fileInFront, (path) => {
		if (path !== lastProblemsActivePath) {
			const hadPrev = lastProblemsActivePath !== undefined;
			lastProblemsActivePath = path;
			if (hadPrev) dispatchFold({ type: "activeFileChanged" });
		}
	});
	// When typing a new filter query, auto-expand file groups once so matches surface immediately;
	// subsequent chevron clicks and Collapse All remain fully responsive while filtering (B2).
	createEffect(
		problemsQuery,
		() => {
			dispatchFold({ type: "queryChanged" });
		},
		{ defer: true },
	);

	const rel = relForProblemUri;

	/** The findings of each file that the filters let through. A file's name and kind are asked for once. */
	const filtered = <T extends FileProblems>(files: readonly T[], labelOf: (file: T) => string, isDoc: (file: T) => boolean): T[] => {
		if (!isProblemsFiltering()) return [...files];
		const scope = problemsScope();
		const sev = severityFilter();
		const q = problemsQuery();
		const rule = problemsRule();
		return files
			.map((file) => {
				const label = labelOf(file);
				const doc = isDoc(file);
				const list = file.list.filter((d) => {
					const ofDocs = doc || d.source === "docs";
					if (scope === "docs" && !ofDocs) return false;
					if (scope === "code" && ofDocs) return false;
					if (!severityAllowed(d.severity, sev)) return false;
					if (rule !== null && ruleOf(d) !== rule) return false;
					return diagnosticMatchesQuery(d, label, q);
				});
				return { ...file, list };
			})
			.filter((file) => file.list.length > 0);
	};

	// By itself: what is typed in an open file is not looked for among thousands of these.
	const closed = createMemo(() => {
		const files = filtered(closedEntries().entries(), (file) => file.label, (file) => file.docs);
		const labels = new Map(files.map(({ uri, label }) => [uri, label]));
		return { ...closedProblems(files, (g) => labels.get(g.uri)!), labels };
	});
	const closedOpen = () => closedOverride() ?? (Boolean(problemsQuery().trim()) || problemsRule() !== null);
	const closedDrawn = createMemo(() => firstFiles(closed().files, MAX_CLOSED_PROBLEMS));

	const filteredPartition = createMemo(() => {
		const cur = fileInFront();
		return partitionProblems({
			entries: filtered(mergedFiles(), (file) => rel(file.uri), (file) => isDocPath(file.path)),
			activePath: cur,
			activeCanonPath: cur ? canonical(cur) : null,
			openCanonPaths: openCanonPaths(),
			displayPath: (g: ProblemFileGroup) => rel(g.uri),
		});
	});

	const hasActiveTextOrSevFilter = () => Boolean(problemsQuery().trim()) || problemsRule() !== null || isSeverityFiltered(severityFilter());
	const currentOpen = () => !currentCollapsed();
	const projectSectionOpen = () =>
		isProjectProblemsOpen(filteredPartition(), projectOpenOverride(), hasActiveTextOrSevFilter(), currentOpen());

	const projectEntries = createMemo<[string, Diagnostic[]][]>(() =>
		filteredPartition().projectFiles.map((f) => [f.uri, f.list]),
	);

	const tableRows = createMemo(() =>
		buildProblemTableRows(filteredPartition(), {
			activeOnly: activeFileOnly(),
			displayPath: (g) => closed().labels.get(g.uri) ?? rel(g.uri),
			fileName: (g) => (isUntitled(g.uri) ? displayName(g.uri) : baseName(g.path)),
			sort: tableSort(),
			closedFiles: closed().files,
		}),
	);

	const activeFileDisplay = createMemo(() => {
		const path = fileInFront();
		if (!path) return null;
		const name = isUntitled(path) ? displayName(path) : baseName(path);
		let dir = "";
		if (!isUntitled(path) && isInsideWorkspace(path)) {
			const r = relativeInWorkspace(path).split("\\").join("/");
			const d = dirName(r);
			dir = d === "." || d === r ? "" : d;
		}
		return { path, name, dir };
	});

	const isProjectFileCollapsed = (uri: string) => collapsedProjectUris().has(uri);
	const toggleProjectFile = (uri: string) => {
		dispatchFold({ type: "toggleProjectFile", uri });
	};

	const renderTally = (tally: ProblemTally) => (
		<span class="meta tally">
			<Show when={tally.errors > 0}>
				<span title={`${tally.errors} × error`}>
					<SeverityMark severity={1} /> {tally.errors}
				</span>
			</Show>
			<Show when={tally.warnings > 0}>
				<span title={`${tally.warnings} × warning`}>
					<SeverityMark severity={2} /> {tally.warnings}
				</span>
			</Show>
			<Show when={tally.other > 0}>
				<span title={`${tally.other} × note/hint`}>
					<SeverityMark severity={3} /> {tally.other}
				</span>
			</Show>
		</span>
	);

	/** One file that is not in front, with its findings. */
	const fileGroup = (entry: () => [string, Diagnostic[]]) => {
		const uri = () => entry()[0];
		const list = () => entry()[1];
		const sorted = createMemo(() => [...list()].sort((a, b) => a.severity - b.severity || a.line - b.line));
		const fileOpen = () => !isProjectFileCollapsed(uri());
		const fileLabel = () => (isUntitled(uri()) ? displayName(uri()) : baseName(problemPath(uri())));
		const fileDir = () => {
			if (isUntitled(uri())) return "";
			const r = rel(uri()).split("\\").join("/");
			const d = dirName(r);
			return d === "." || d === r ? "" : d;
		};
		return (
			<div class="problems-file-group">
				<button
					type="button"
					class="tree-row file-head problems-file-row foldable"
					aria-expanded={fileOpen() ? "true" : "false"}
					title={isUntitled(uri()) ? displayName(uri()) : problemPath(uri())}
					onClick={() => toggleProjectFile(uri())}
				>
					<Icon name={fileOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
					<FileMark name={rel(uri())} />
					<span class="label">{fileLabel()}</span>
					<Show when={fileDir()}>
						<span class="problems-file-dir">{fileDir()}</span>
					</Show>
					<span class="meta tally">
						<For each={[1, 2, 3, 4].filter((severity) => list().some((d) => d.severity === severity))}>
							{(severity) => (
								<span title={`${list().filter((d) => d.severity === severity).length} × ${SEVERITY[severity]!.toLowerCase()}`}>
									<SeverityMark severity={severity} /> {list().filter((d) => d.severity === severity).length}
								</span>
							)}
						</For>
					</span>
				</button>
				<Show when={fileOpen()}>
					<div role="listbox" aria-label={rel(uri())}>
						<For each={sorted().slice(0, MAX_PROBLEMS_PER_FILE)} keyed={(d) => problemRowKey(uri(), d)}>
							{(d) => (
								<Row
									class="tree-row problem"
									key={problemRowKey(uri(), d())}
									style={{ "padding-left": "22px" }}
									title={`${SEVERITY[normalizeSeverity(d().severity)]}: ${d().message}${d().code ? ` [${d().code}]` : ""} (line ${d().line}, column ${d().column})`}
									onActivate={() => {
										if (!isSafeProblemUri(uri())) return;
										const diag = d();
										void openFile(problemPath(uri()), {
											reveal: { line: diag.line, column: diag.column, endLine: diag.endLine, endColumn: diag.endColumn },
										});
									}}
									onMenu={(at) => void openProblemMenu(uri(), d(), at)}
								>
									<SeverityMark severity={d().severity} />
									<span class="label">{d().message}</span>
									<Show when={d().code}>
										<span class="code">{d().code}</span>
									</Show>
									<span class="meta">
										{d().line}:{d().column}
									</span>
								</Row>
							)}
						</For>
						<Show when={sorted().length > MAX_PROBLEMS_PER_FILE}>
							<p class="hint">Showing first {MAX_PROBLEMS_PER_FILE} of {sorted().length} problems in this file.</p>
						</Show>
					</div>
				</Show>
			</div>
		);
	};

	const activeFilterChips = createMemo(() => {
		const chips: { id: string; label: string; clear: () => void }[] = [];
		const rule = problemsRule();
		if (rule !== null) chips.push({ id: "rule", label: `${rule} only`, clear: () => setProblemsRule(null) });
		if (activeFileOnly()) chips.push({ id: "active", label: "Active file only", clear: () => setActiveFileOnly(false) });
		if (problemsScope() === "code") chips.push({ id: "code", label: "Code only", clear: () => setProblemsScope("all") });
		if (problemsScope() === "docs") chips.push({ id: "docs", label: "Docs only", clear: () => setProblemsScope("all") });
		const sev = severityFilter();
		if (!sev.errors) chips.push({ id: "no-err", label: "Errors hidden", clear: () => toggleSeverity("errors") });
		if (!sev.warnings) chips.push({ id: "no-warn", label: "Warnings hidden", clear: () => toggleSeverity("warnings") });
		if (!sev.info) chips.push({ id: "no-info", label: "Notes hidden", clear: () => toggleSeverity("info") });
		return chips;
	});

	const onSortHeader = (col: Exclude<ProblemsTableSortKey, "priority">) => {
		setTableSort((cur) => nextTableSort(cur, col));
	};

	const sortArrow = (col: Exclude<ProblemsTableSortKey, "priority">): IconName | null => {
		const s = tableSort();
		if (s.key !== col) return null;
		return s.dir === "asc" ? "arrow-up" : "arrow-down";
	};

	return (
		<div class="problems-wrap" onKeyDown={(e) => filterKey(e, problemsFilterBox)}>
			{/* ADR 0050: Filter bar stays completely hidden until requested or a filter chip is active */}
			<Show when={problemsFilterBox.shown() || activeFilterChips().length > 0}>
				<div class="problems-filter-bar">
					<FilterBox
						toggle={problemsFilterBox}
						label="Filter problems by message, rule code, or file path"
						placeholder="Filter (e.g. text, rule code, file)…"
						value={problemsQuery()}
						onInput={setProblemsQuery}
						onKeyDown={(e) => e.key === "ArrowDown" && focusRowsBelow(e.currentTarget) && e.preventDefault()}
						onDismiss={(box) => {
							if (!focusRowsBelow(box)) box.closest(".problems-wrap")?.querySelector<HTMLElement>("[data-rows]")?.focus();
						}}
					/>
					<Show when={activeFilterChips().length > 0}>
						<div class="docs-filter-chips" role="group" aria-label="Active Problems filters">
							<For each={activeFilterChips()}>
								{(chip) => (
									<button type="button" class="docs-tag-active" title={`Remove filter: ${chip.label}`} onClick={chip.clear}>
										<span>{chip.label}</span>
										<Icon name="close" />
									</button>
								)}
							</For>
						</div>
					</Show>
				</div>
			</Show>

			<Rows class="problems" label="Problems in workspace">
				<Show when={serverDown()}>
					<p class="hint warn">{serverDown()} Open files are not checked until it runs.</p>
				</Show>
				<Show when={serverSilent()}>
					<p class="hint warn">{serverSilent()} Open files are not checked until it answers.</p>
				</Show>

				{/* ==================== TREE VIEW (VS CODE DEFAULT) ==================== */}
				<Show when={viewMode() === "tree"}>
					{/* Active file promoted cleanly to the top as a normal collapsible file group */}
					<Show when={activeFileDisplay()}>
						{(file) => {
							const curGroup = () => filteredPartition().activeFile;
							const curTally = () => filteredPartition().activeTally;
							const hasActiveProblems = () => Boolean(curGroup()?.list.length);
							return (
								<div class={`problems-active-group${hasActiveProblems() ? "" : " clean"}`} data-problems-zone="current">
									<Show
										when={hasActiveProblems()}
										fallback={
											<div class="tree-row file-head problems-file-row current clean" title={file().path}>
												<FileMark name={file().name} />
												<span class="label">{file().name}</span>
												<Show when={file().dir}>
													<span class="problems-file-dir">{file().dir}</span>
												</Show>
												<span class="problems-current-tag">Current</span>
												<span class="problems-clean-note">
													<Show when={!frontUnchecked()} fallback={<span>Not checked</span>}>
														<Icon name="check" />
														<span>{isProblemsFiltering() ? "No matches" : "No problems"}</span>
													</Show>
												</span>
											</div>
										}
									>
										<button
											type="button"
											class="tree-row file-head problems-file-row current foldable"
											aria-expanded={currentOpen() ? "true" : "false"}
											title={`${file().path} (Current file — click to ${currentOpen() ? "collapse" : "expand"})`}
											onClick={() => setCurrentCollapsed((v) => !v)}
										>
											<Icon name={currentOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
											<FileMark name={file().name} />
											<span class="label">{file().name}</span>
											<Show when={file().dir}>
												<span class="problems-file-dir">{file().dir}</span>
											</Show>
											<span class="problems-current-tag">Current</span>
											{renderTally(curTally())}
										</button>
										<Show when={currentOpen() && curGroup()}>
											{(group) => (
												<div role="listbox" aria-label={`Problems in ${file().name}`}>
													<For each={group().list.slice(0, MAX_PROBLEMS_PER_FILE)} keyed={(d) => problemRowKey(group().uri, d)}>
														{(d) => (
															<Row
																class="tree-row problem"
																key={problemRowKey(group().uri, d())}
																style={{ "padding-left": "22px" }}
																title={`${SEVERITY[normalizeSeverity(d().severity)]}: ${d().message}${d().code ? ` [${d().code}]` : ""} (line ${d().line}, column ${d().column})`}
																onActivate={() => {
																	if (!isSafeProblemUri(group().uri)) return;
																	const diag = d();
																	void openFile(problemPath(group().uri), {
																		reveal: { line: diag.line, column: diag.column, endLine: diag.endLine, endColumn: diag.endColumn },
																	});
																}}
																onMenu={(at) => void openProblemMenu(group().uri, d(), at)}
															>
																<SeverityMark severity={d().severity} />
																<span class="label">{d().message}</span>
																<Show when={d().code}>
																	<span class="code">{d().code}</span>
																</Show>
																<span class="meta">
																	{d().line}:{d().column}
																</span>
															</Row>
														)}
													</For>
													<Show when={group().list.length > MAX_PROBLEMS_PER_FILE}>
														<p class="hint">Showing first {MAX_PROBLEMS_PER_FILE} of {group().list.length} problems in this file.</p>
													</Show>
												</div>
											)}
										</Show>
									</Show>
								</div>
							);
						}}
					</Show>

					{/* Other project files clearly separated underneath a slim collapsible divider */}
					<Show when={!activeFileOnly()}>
						<Show
							when={projectEntries().length > 0}
							fallback={
								<Show when={!activeFileDisplay()}>
									<p class="hint">
										{problemsScope() === "code"
											? serverDown() || serverSilent()
												? "Code is not checked."
												: "No code problems in open files."
											: problemsScope() === "docs"
												? "No document problems found."
												: isProblemsFiltering()
													? "No matching problems found."
													: serverDown() || serverSilent()
														? "No problems in workspace documents."
														: "No problems in open files or workspace documents."}
									</p>
								</Show>
							}
						>
							<div class="problems-project-group" data-problems-zone="project">
								<Show when={activeFileDisplay()}>
									<button
										type="button"
										class="problems-divider"
										aria-expanded={projectSectionOpen() ? "true" : "false"}
										title={projectSectionOpen() ? "Collapse other project files" : "Expand other project files"}
										onClick={() => dispatchFold({ type: "toggleProjectSection", currentlyOpen: projectSectionOpen() })}
									>
										<Icon name={projectSectionOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
										<span class="problems-divider-label">Other project files</span>
										<span class="problems-divider-count">{projectEntries().length}</span>
										<span class="spacer" />
										{renderTally(filteredPartition().projectTally)}
									</button>
								</Show>
								<Show when={!activeFileDisplay() || projectSectionOpen()}>
									<For each={projectEntries()} keyed={([uri]) => uri}>
										{fileGroup}
									</For>
								</Show>
							</div>
						</Show>
						<Show when={closed().files.length > 0}>
							<div class="problems-project-group" data-problems-zone="closed">
								<button
									type="button"
									class="problems-divider"
									aria-expanded={closedOpen() ? "true" : "false"}
									title={closedOpen() ? "Collapse files that are not open" : "Expand files that are not open"}
									onClick={() => setClosedOverride(!closedOpen())}
								>
									<Icon name={closedOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
									<span class="problems-divider-label">Files not open</span>
									<span class="problems-divider-count">{closed().files.length}</span>
									<span class="spacer" />
									{renderTally(closed().tally)}
								</button>
								<Show when={closedOpen()}>
									<For each={closedDrawn().map((f): [string, Diagnostic[]] => [f.uri, f.list])} keyed={([uri]) => uri}>
										{fileGroup}
									</For>
									<Show when={closedDrawn().length < closed().files.length}>
										<p class="hint">
											Showing first {closedDrawn().length} of {closed().files.length} files. Filter to narrow results.
										</p>
									</Show>
								</Show>
							</div>
						</Show>
					</Show>
				</Show>

				{/* ==================== TABLE VIEW (VS CODE VIEW AS TABLE) ==================== */}
				<Show when={viewMode() === "table"}>
					<div class="problems-table" data-problems-view="table">
						<div class="problems-table-head" role="row">
							<button type="button" class="pt-col pt-sev" title="Sort by severity" onClick={() => onSortHeader("severity")}>
								<span class="visually-hidden">Severity</span>
								<Icon name={sortArrow("severity") ?? "info"} />
							</button>
							<button type="button" class="pt-col pt-code" title="Sort by code" onClick={() => onSortHeader("code")}>
								<span>Code</span>
								<Show when={sortArrow("code")}>{(ic) => <Icon name={ic()} />}</Show>
							</button>
							<button type="button" class="pt-col pt-msg" title="Sort by message" onClick={() => onSortHeader("message")}>
								<span>Message</span>
								<Show when={sortArrow("message")}>{(ic) => <Icon name={ic()} />}</Show>
							</button>
							<button type="button" class="pt-col pt-file" title="Sort by file" onClick={() => onSortHeader("file")}>
								<span>File</span>
								<Show when={sortArrow("file")}>{(ic) => <Icon name={ic()} />}</Show>
							</button>
						</div>

						<Show
							when={tableRows().length > 0}
							fallback={
								<p class="hint">
									{activeFileOnly() && activeFileDisplay()
										? frontUnchecked()
											? `${activeFileDisplay()!.name} is not checked.`
											: `No problems in ${activeFileDisplay()!.name}.`
										: isProblemsFiltering()
											? "No matching problems found."
											: serverDown() || serverSilent()
												? "No problems in workspace documents."
												: "No problems in open files or workspace documents."}
								</p>
							}
						>
							<div role="listbox" aria-label="Problems table">
								<For each={tableRows().slice(0, MAX_PROBLEMS_TABLE_ROWS)}>
									{(item, index) => {
										const before = () => tableRows()[index() - 1];
										const breakOf = () => {
											if (tableSort().key !== "priority") return "";
											// Said over the first row too: the tab does not count these.
											if (item.isClosed) return before()?.isClosed ? "" : "Files not open";
											return !item.isCurrent && before()?.isCurrent ? "Other project files" : "";
										};
										return (
											<>
												<Show when={breakOf()}>
													<div class="problems-table-divider" role="separator">
														<span>{breakOf()}</span>
													</div>
												</Show>
												<Row
													class={`problems-table-row${item.isCurrent ? " current" : ""}`}
													key={problemRowKey(item.uri, item.diagnostic)}
													title={`${SEVERITY[normalizeSeverity(item.diagnostic.severity)]}: ${item.diagnostic.message}${item.diagnostic.code ? ` [${item.diagnostic.code}]` : ""} — ${item.relPath}:${item.diagnostic.line}:${item.diagnostic.column}`}
													onActivate={() => {
														if (!isSafeProblemUri(item.uri)) return;
														void openFile(problemPath(item.uri), {
															reveal: {
																line: item.diagnostic.line,
																column: item.diagnostic.column,
																endLine: item.diagnostic.endLine,
																endColumn: item.diagnostic.endColumn,
															},
														});
													}}
													onMenu={(at) => void openProblemMenu(item.uri, item.diagnostic, at)}
												>
													<span class="pt-cell pt-sev">
														<SeverityMark severity={item.diagnostic.severity} />
													</span>
													<span class="pt-cell pt-code">{item.diagnostic.code ?? ""}</span>
													<span class="pt-cell pt-msg">{item.diagnostic.message}</span>
													<span class="pt-cell pt-file">
														<FileMark name={item.fileName} />
														<span class="pt-file-name">{item.fileName}</span>
														<Show when={item.dirPath}>
															<span class="pt-file-dir">{item.dirPath}</span>
														</Show>
														<span class="pt-file-loc">
															[{item.diagnostic.line}, {item.diagnostic.column}]
														</span>
													</span>
												</Row>
											</>
										);
									}}
								</For>
								<Show when={tableRows().length > MAX_PROBLEMS_TABLE_ROWS}>
									<p class="hint">Showing first {MAX_PROBLEMS_TABLE_ROWS} of {tableRows().length} problems. Filter to narrow results.</p>
								</Show>
							</div>
						</Show>
					</div>
				</Show>
			</Rows>
		</div>
	);
}

export { endFollower, Output, OutputHeaderActions } from "./Output";
