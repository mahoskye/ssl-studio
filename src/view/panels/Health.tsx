// Health panel: split between the active document (SSL size limits, procedures,
// findings, and file-scoped doc/schema/citation checks) and workspace-wide
// project governance (collapsible accordions with calm, high-signal defaults).
import { OS } from "../../shared/osWords";
import { Icon } from "../Icon";
import { FileMark } from "../FileMark";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { reanchorCitation, refreshCitationExcerpt } from "../../shared/codeCitations";
import { withLinkFiles } from "../../shared/docLinks";
import { addToFrontMatterList, frontMatter, many, withFrontMatter } from "../../shared/frontMatter";
import { level } from "../../shared/houseStyle";
import { withNames } from "../../shared/namedLinks";
import type { AuditCitationIssue, OpenTaskItem, SchemaDriftItem, UndocumentedSchemaRef, WorkspaceDocIssue } from "../../shared/protocol";
import { tasks } from "../../shared/tasks";
import { descendantTickets, ticketWork } from "../../shared/workContext";
import { backend } from "../backend";
import { choose, quickPick } from "../dialogs";
import { docAuditData, refreshDocAudit } from "../docAudit";
import { monaco } from "../editor/monaco";
import { diagnostics, normalizeSeverity } from "../lsp/session";
import { size } from "../StatusBar";
import { activeDoc, activePath, applyText, canonical, documents, fileRemoved, historyChanged, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, mention, notify, onWorkspaceFullReset, openFile, relativeInWorkspace, save, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { baseName, dirName, isInside, joinPath } from "../../shared/paths";
import { symbols } from "./Objects";
import { ruleOf, SeverityMark, SEVERITY, showRuleInProblems } from "./Problems";
import { focusRowsBelow, focusRowsOrPanelFallback, handleTablistKeyDown, IconButton, ReadOnlyLine, Row, Rows, type Point } from "./Rows";
import { chooseFromMenu, type RowMenuEntry } from "./RowMenu";
import { Menu } from "../Menu";
import { FilterBox, filterKey, filterMenuItem, filterToggle } from "../FilterBox";
import { serverDown, serverSilent } from "./server";
import { openStyleProfile } from "../StyleProfile";
import { docs, setUpProject } from "../project";
import { releaseChecks, useReleaseChecks } from "../releaseChecks";
import { checksSummary, docChecks, mendKeepsName, type DocCheck, type DocCheckFix, type LinkMend, type WikiLinkMend } from "../../shared/docChecks";
import { folderParts } from "../../shared/docSections";
import { CATALOG_AREAS, DOC_FOLDERS, isCatalog, projectDocLabel, registryTitle, toneOf } from "../../shared/projectDocs";
import { addDatabaseRegistryRow, generateSchemaDocFromSql, mendLinks, newSchema, newTicket, recordDocApproval, updateCatalogs } from "../projectDocs";
import {
	canActivateProjectFile,
	classifyHealthFile,
	clearHealthScopeRequest,
	countProjectFileAttention,
	deduplicateActiveFileFindings,
	formatHealthReport,
	formatMeterReading,
	formatProjectFileState,
	healthScopeReq,
	isProjectSectionOpen,
	projectFileMatchesFilter,
	sliceActiveFileHealth,
	summarizeProjectHealth,
	worstSizeAlert,
	type HealthScope,
	type ProjectSectionCounts,
	type ProjectSectionId,
} from "./healthModel";

let lastHandledHealthScopeSeq = 0;

// Clear any queued scope-navigation request on full workspace reset even when Health is unmounted (C3-D7).
onWorkspaceFullReset(() => {
	lastHandledHealthScopeSeq = 0;
	clearHealthScopeRequest();
});

/** Maximum rows rendered in Health check/drift/citation/orphan sections to keep DOM bounded. */
export const MAX_HEALTH_ROWS = 100;

const PROCEDURE = new Set([monaco.languages.SymbolKind.Function, monaco.languages.SymbolKind.Method]);

function procedures(list = symbols()): monaco.languages.DocumentSymbol[] {
	return list.flatMap((s) => (PROCEDURE.has(s.kind) ? [s] : procedures(s.children ?? [])));
}

/** How many of the longest procedures are listed. */
const LONGEST = 8;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const ALL_PROJECT_SECTIONS: readonly ProjectSectionId[] = [
	"truncated",
	"drift",
	"work",
	"citations",
	"docIssues",
	"tasks",
	"undoc",
	"orphans",
	"registries",
	"projectFiles",
];

/**
 * Locates an unchecked Markdown checklist box (`[ ]`) in live document text via `tasks(text)`,
 * matching `(offset, text)` first and falling back to `(line, text)` so stale offsets after edits
 * never corrupt another task or prose text.
 */
export function findOpenTaskOffset(text: string, task: Pick<OpenTaskItem, "offset" | "line" | "text">): number {
	const list = tasks(text);
	const exact = list.find((t) => !t.done && t.offset === task.offset && t.text === task.text && t.offset > 0);
	if (exact && text[exact.offset] === " ") return exact.offset;
	const byLine = list.find((t) => !t.done && t.line === task.line && t.text === task.text && t.offset > 0);
	if (byLine && text[byLine.offset] === " ") return byLine.offset;
	return -1;
}

export type CombinedLinkMend =
	| { kind: "path"; edit: LinkMend }
	| { kind: "wiki"; edit: WikiLinkMend };

/**
 * Applies mixed path-link and wikilink mends to one document in reverse `(line, column)` order
 * so earlier edits on the same line never shift columns of later edits.
 */
export function applyCombinedLinkMends(
	text: string,
	mends: readonly CombinedLinkMend[],
): { text: string; done: number } {
	const seen = new Set<string>();
	const unique: CombinedLinkMend[] = [];
	for (const m of mends) {
		const key =
			m.kind === "wiki"
				? `wiki:${m.edit.line}:${m.edit.column}:${m.edit.name}`
				: `path:${m.edit.line}:${m.edit.column ?? ""}:${m.edit.href}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(m);
	}
	unique.sort((a, b) => b.edit.line - a.edit.line || (b.edit.column ?? 0) - (a.edit.column ?? 0));
	let cur = text;
	let done = 0;
	for (const m of unique) {
		const res = m.kind === "wiki" ? withNames(cur, [m.edit]) : withLinkFiles(cur, [m.edit]);
		if (res.done > 0 && res.text !== cur) {
			cur = res.text;
			done += res.done;
		}
	}
	return { text: cur, done };
}

/**
 * A document's wikilink mends, apart: the ones that keep the link's name (the same file, at the place it moved
 * to) and the ones that would give the link another note's name. The second kind is a guess from the likeness
 * of two names, and the link may be to a note nobody has written yet.
 */
export function splitWikiMends(mends: readonly WikiLinkMend[]): { moved: WikiLinkMend[]; guessed: WikiLinkMend[] } {
	return { moved: mends.filter((m) => mendKeepsName(m)), guessed: mends.filter((m) => !mendKeepsName(m)) };
}

/** What is asked before links are given another note's name: each link as it is written, and as it would be. */
export function guessedMendQuestion(docName: string, guessed: readonly WikiLinkMend[]): string {
	const shown = guessed.slice(0, 3).map((m) => `[[${m.name}]] → [[${m.instead}]]`);
	const more = guessed.length - shown.length;
	const pairs = `${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
	return guessed.length === 1
		? `Rewrite ${pairs} in ${docName}? No note has the name as written. The new name is the closest there is, and may be a different note.`
		: `Rewrite ${guessed.length} wikilinks in ${docName}: ${pairs}? No note has these names as written. The new names are the closest there are, and may be a different notes.`;
}

/**
 * What "Mend all broken links" makes: the mends of every link whose file moved, by document. A wikilink that
 * would be given another note's name is not among them, since nobody has looked at it: `guessed` counts the ones
 * left for their own rows, and `checks` the checks that have something for the bulk mend.
 */
export function movedLinkMends(
	checks: readonly { path: string; fix: { kind: "links"; mends: LinkMend[] } | { kind: "mend-wikilinks"; mends: WikiLinkMend[] } }[],
): { byPath: Map<string, { path: string; mends: CombinedLinkMend[] }>; links: number; checks: number; guessed: number } {
	const byPath = new Map<string, { path: string; mends: CombinedLinkMend[] }>();
	let links = 0;
	let withMends = 0;
	let guessed = 0;
	for (const check of checks) {
		const mends: CombinedLinkMend[] =
			check.fix.kind === "mend-wikilinks"
				? splitWikiMends(check.fix.mends).moved.map((edit) => ({ kind: "wiki", edit }))
				: check.fix.mends.map((edit) => ({ kind: "path", edit }));
		if (check.fix.kind === "mend-wikilinks") guessed += check.fix.mends.length - mends.length;
		if (!mends.length) continue;
		const key = canonical(check.path);
		const entry = byPath.get(key) ?? { path: check.path, mends: [] };
		entry.mends.push(...mends);
		byPath.set(key, entry);
		links += mends.length;
		withMends++;
	}
	return { byPath, links, checks: withMends, guessed };
}

/** Reactive Health scope, filter, and workspace-switch controller used by `Health()`. */
export function createHealthScopeState() {
	// Scope switcher: active document vs workspace-wide project health.
	const [healthScope, setHealthScope] = createSignal<HealthScope>(activePath() ? "file" : "project");
	let userPinnedScope = false;
	const chooseScope = (next: HealthScope) => {
		userPinnedScope = true;
		setHealthScope(next);
	};

	// Honor explicit scope jumps from StatusBar, EditorGroup banners, and selftests once per monotonic seq.
	createEffect(healthScopeReq, (req) => {
		if (!req || req.seq <= lastHandledHealthScopeSeq) return;
		lastHandledHealthScopeSeq = req.seq;
		userPinnedScope = true;
		setHealthScope(req.scope);
	});

	// If no tab was explicitly chosen yet and a file opens, switch smoothly to Current File.
	createEffect(activePath, (path) => {
		if (userPinnedScope) return;
		setHealthScope(path ? "file" : "project");
	});

	// Per-section accordion overrides for the Project tab (reset on workspace switch).
	const [sectionOverrides, setSectionOverrides] = createSignal<Partial<Record<ProjectSectionId, boolean>>>({});
	// Compact Health filter bar (All / Active ticket / Warnings + text search).
	const [healthMode, setHealthMode] = createSignal<"all" | "ticket" | "warnings">("all");
	const [healthQuery, setHealthQuery] = createSignal("");
	// The text filter is out of sight until the filter menu or Ctrl+F asks for it (ADR 0050).
	const filterBox = filterToggle(healthQuery, setHealthQuery);
	// Initialize from the current workspace root and defer so mounting never clobbers a pending requestHealthScope jump (D2).
	let lastWorkspaceRoot: string | undefined = state.workspace?.root;
	const resetScopeAndFilters = () => {
		userPinnedScope = false;
		setSectionOverrides({});
		setHealthMode("all");
		filterBox.clear();
		setHealthScope(untrack(activePath) ? "file" : "project");
	};
	createEffect(
		() => state.workspace?.root,
		(root) => {
			if (root !== lastWorkspaceRoot) {
				lastWorkspaceRoot = root;
				resetScopeAndFilters();
			}
		},
		{ defer: true },
	);
	// Also reset on same-Primary full resets (e.g. [A, B] -> [A, C] or A -> A) via workspace full-reset listener.
	onCleanup(
		onWorkspaceFullReset(() => {
			lastWorkspaceRoot = untrack(() => state.workspace?.root);
			resetScopeAndFilters();
		}),
	);

	return {
		healthScope,
		chooseScope,
		sectionOverrides,
		setSectionOverrides,
		healthMode,
		setHealthMode,
		healthQuery,
		setHealthQuery,
		filterBox,
	};
}

/** Captures workspace identity & full-reset epoch before async Health prompts/reads so mid-action switches abort cleanly. */
export function captureHealthWorkspaceGuard() {
	const startRoot = state.workspace?.root ?? "";
	const startKey = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	return () =>
		(state.workspace?.root ?? "") === startRoot &&
		workspaceKey() === startKey &&
		workspaceResetEpoch() === startEpoch;
}

/** True when a Health write target cannot be mutated (Primary RO or nested RO folder; C2-D9). */
export function isHealthPathReadOnly(targetPath?: string): boolean {
	return isPrimaryReadOnly() || Boolean(targetPath && isPathReadOnly(targetPath));
}

/** True when a DocCheck auto-fix cannot run because its target folder/file is read-only (C2-N2). */
export function isCheckFixReadOnly(check: DocCheck, docsDir: string): boolean {
	if (!check.fix) return true;
	if (check.fix.kind === "ticket") {
		const ticketsDir = docsDir ? joinPath(docsDir, DOC_FOLDERS.tickets) : "";
		return isHealthPathReadOnly(ticketsDir);
	}
	if (check.fix.kind === "catalogs") return isHealthPathReadOnly(check.path || docsDir);
	if (check.fix.kind === "links" || check.fix.kind === "mend-wikilinks" || check.fix.kind === "choose-name") return isHealthPathReadOnly(check.path);
	return isHealthPathReadOnly(check.fix.path);
}

/**
 * Health repair & maintenance actions (workspace-switch and post-confirm RO guarded; ADR 0009, ADR 0056).
 * Exported so both `Health()` and behavioral assurance tests drive the exact same async handlers.
 */
export function createHealthActions(deps: {
	reanchorableCitations: () => readonly AuditCitationIssue[];
	filteredOrphans: () => readonly string[];
	bulkMends: () => ReturnType<typeof movedLinkMends>;
	schemaDirPath: () => string;
	databaseSchemaDirPath?: () => string;
	registriesDirPath: () => string;
}) {
	/** Reads live editor text when open as a non-disposed text buffer, otherwise reads from disk. */
	const readDocText = async (path: string): Promise<string | null> => {
		const open = documents.get(canonical(path));
		if (open?.binary) return null;
		if (open && !open.binary && !open.model.isDisposed()) return open.model.getValue();
		return backend.read(path).then((r) => (r.binary ? null : r.text), () => null);
	};

	/** Applies an edit to an open or closed document: clean open buffers save to disk; dirty buffers stay unsaved (ADR 0009). */
	const writeDocEdit = async (path: string, next: string) => {
		if (isHealthPathReadOnly(path)) throw new Error("Cannot modify a document inside a read-only workspace folder.");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const key = canonical(path);
		const open = documents.get(key);
		if (open?.binary) throw new Error(`${baseName(path)} is a binary file and cannot be edited as text.`);
		if (open && !open.binary && !open.model.isDisposed()) {
			const clean = !state.dirty[key];
			if (!applyText(key, next)) throw new Error(`Could not update open buffer for ${baseName(path)}.`);
			if (clean && !(await save(key, { format: false }))) {
				if (!sameWorkspace()) return;
				throw new Error(`${baseName(path)} was changed in the editor and could not be saved.`);
			}
		} else {
			await backend.historyKeep(path).catch(() => {});
			if (!sameWorkspace()) return;
			if (isHealthPathReadOnly(path)) throw new Error("Cannot modify a document inside a read-only workspace folder.");
			await backend.write(path, next);
			if (!sameWorkspace()) return;
			historyChanged.fire(key);
		}
	};

	const tickOpenTask = async (task: OpenTaskItem) => {
		if (isHealthPathReadOnly(task.path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const cur = await readDocText(task.path);
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(task.path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		if (cur === null) return notify("Could not read the document.", "error");
		const offset = findOpenTaskOffset(cur, task);
		if (offset < 0) return notify("Could not locate that task box — the document changed. Open it to tick it.", "error");
		const next = `${cur.slice(0, offset)}x${cur.slice(offset + 1)}`;
		try {
			await writeDocEdit(task.path, next);
			if (!sameWorkspace()) return;
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			mention(`Ticked off task in ${task.ticket ?? task.title ?? baseName(task.path)}.`);
		} catch (e: any) {
			notify(`Could not update ${baseName(task.path)}: ${e?.message ?? e}`, "error");
		}
	};

	const reanchorIssue = async (issue: AuditCitationIssue) => {
		if (!issue.reanchor) return;
		if (isHealthPathReadOnly(issue.docPath)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const cur = await readDocText(issue.docPath);
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(issue.docPath)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		if (cur === null) return notify("Could not read the document.", "error");
		const next = reanchorCitation(cur, issue.citation, issue.reanchor.from, issue.reanchor.to);
		if (next === cur) return;
		try {
			await writeDocEdit(issue.docPath, next);
			if (!sameWorkspace()) return;
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Re-anchored citation to L${issue.reanchor.from}-L${issue.reanchor.to}.`);
		} catch (e: any) {
			notify(`Could not update ${baseName(issue.docPath)}: ${e?.message ?? e}`, "error");
		}
	};

	const refreshExcerptIssue = async (issue: AuditCitationIssue) => {
		if (issue.kind !== "drifted") return;
		if (isHealthPathReadOnly(issue.docPath)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const [docText, targetText] = await Promise.all([readDocText(issue.docPath), readDocText(issue.targetPath)]);
		if (!sameWorkspace()) return;
		if (docText === null || targetText === null) return notify("Could not read the document or cited file.", "error");
		const previewNext = refreshCitationExcerpt(docText, issue.citation, targetText);
		if (!previewNext || previewNext === docText) return notify("Could not find a following fenced code block to refresh.", "error");
		const REFRESH = "Refresh excerpt";
		const rangeLabel = issue.citation.from === issue.citation.to ? `L${issue.citation.from}` : `L${issue.citation.from}-L${issue.citation.to}`;
		if (
			(await choose(
				`Replace the quoted snippet in ${baseName(issue.docPath)} (line ${issue.docLine}) with current lines ${rangeLabel} from ${baseName(issue.targetPath)}?`,
				[REFRESH],
			)) !== REFRESH
		) {
			return;
		}
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(issue.docPath)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		// Re-read both buffers after confirmation so concurrent edits are never overwritten.
		const [freshDoc, freshTarget] = await Promise.all([readDocText(issue.docPath), readDocText(issue.targetPath)]);
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(issue.docPath)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		if (freshDoc === null || freshTarget === null) return notify("Could not read the document or cited file.", "error");
		const next = refreshCitationExcerpt(freshDoc, issue.citation, freshTarget);
		if (!next || next === freshDoc) return notify("Could not refresh excerpt — the document changed since.", "error");
		try {
			await writeDocEdit(issue.docPath, next);
			if (!sameWorkspace()) return;
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Refreshed quoted excerpt in ${baseName(issue.docPath)}.`);
		} catch (e: any) {
			notify(`Could not update ${baseName(issue.docPath)}: ${e?.message ?? e}`, "error");
		}
	};

	const reanchorAll = async (subset?: readonly AuditCitationIssue[]) => {
		const list = (subset ?? deps.reanchorableCitations()).filter((c) => Boolean(c.reanchor) && !isHealthPathReadOnly(c.docPath));
		if (!list.length) return;
		const sameWorkspace = captureHealthWorkspaceGuard();
		const byDoc = new Map<string, AuditCitationIssue[]>();
		for (const item of list) {
			const k = canonical(item.docPath);
			byDoc.set(k, [...(byDoc.get(k) ?? []), item]);
		}
		const GO = "Re-anchor all";
		const answer = await choose(
			`Re-anchor ${count(list.length, "code citation")} across ${count(byDoc.size, "document")}?`,
			[GO],
		);
		if (answer !== GO || !sameWorkspace()) return;
		let updated = 0;
		let changedFiles = 0;
		let failed = 0;
		for (const [, docItems] of byDoc) {
			if (!sameWorkspace()) break;
			const docPath = docItems[0]!.docPath;
			if (isHealthPathReadOnly(docPath)) {
				failed++;
				notify(`Cannot update ${baseName(docPath)}: folder is read-only.`, "error");
				continue;
			}
			let cur = await readDocText(docPath);
			if (!sameWorkspace()) break;
			if (cur === null) continue;
			let docUpdated = 0;
			for (const item of docItems) {
				if (!item.reanchor) continue;
				const next = reanchorCitation(cur, item.citation, item.reanchor.from, item.reanchor.to);
				if (next !== cur) {
					cur = next;
					docUpdated++;
				}
			}
			if (docUpdated > 0) {
				try {
					await writeDocEdit(docPath, cur);
					if (!sameWorkspace()) break;
					updated += docUpdated;
					changedFiles++;
				} catch (e: any) {
					if (!sameWorkspace()) break;
					failed++;
					notify(`Could not update ${baseName(docPath)}: ${e?.message ?? e}`, "error");
				}
			}
		}
		if (!sameWorkspace()) return;
		if (changedFiles) {
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
		}
		if (updated) {
			notify(`Re-anchored ${count(updated, "citation")}${failed ? ` (${failed} ${failed === 1 ? "file" : "files"} failed)` : ""}.`);
		} else if (!failed) {
			notify("Citations were already up to date.");
		}
	};

	const trashOrphanAttachment = async (path: string) => {
		if (isHealthPathReadOnly(path)) return notify(`Cannot move a file inside a read-only workspace folder to ${OS.bin}.`, "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const root = state.workspace?.root ?? "";
		const rel = root ? relativeInWorkspace(path).split("\\").join("/") : baseName(path);
		const TRASH = OS.moveToBin;
		if ((await choose(`Move unused attachment ${rel} to ${OS.theBin}?`, [TRASH], { danger: TRASH })) !== TRASH) return;
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(path)) return notify(`Cannot move a file inside a read-only workspace folder to ${OS.bin}.`, "error");
		try {
			await backend.trash(path);
			if (!sameWorkspace()) return;
			fileRemoved(path);
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Moved unused attachment ${baseName(path)} to ${OS.bin}.`);
		} catch (e: any) {
			notify(`Could not move to ${OS.bin}: ${e?.message ?? e}`, "error");
		}
	};

	const trashAllOrphans = async () => {
		const list = deps.filteredOrphans().filter((p) => !isHealthPathReadOnly(p));
		if (!list.length) return;
		const sameWorkspace = captureHealthWorkspaceGuard();
		const TRASH_ALL = `${OS.binVerb} ${list.length} unused`;
		const preview = list.slice(0, 4).map(baseName).join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");
		const picked = await choose(
			`Move ${count(list.length, "unused attachment")} (${preview}) to ${OS.theBin}?`,
			[TRASH_ALL],
			{ danger: TRASH_ALL },
		);
		if (picked !== TRASH_ALL || !sameWorkspace()) return;
		let trashed = 0;
		let failed = 0;
		for (const p of list) {
			if (!sameWorkspace()) break;
			if (isHealthPathReadOnly(p)) {
				failed++;
				notify(`Cannot move ${baseName(p)} to ${OS.bin}: folder is read-only.`, "error");
				continue;
			}
			try {
				await backend.trash(p);
				if (!sameWorkspace()) break;
				fileRemoved(p);
				trashed++;
			} catch (e: any) {
				if (!sameWorkspace()) break;
				failed++;
				notify(`Could not move ${baseName(p)} to ${OS.bin}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace()) return;
		if (trashed) {
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Moved ${count(trashed, "unused attachment")} to ${OS.bin}${failed ? ` (${failed} failed)` : ""}.`);
		}
	};

	/** Asks which of the documents of that name a link means, and writes the name that is that one's alone. */
	const chooseName = async (path: string, fix: Extract<DocCheckFix, { kind: "choose-name" }>) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const instead = await quickPick<string>({
			title: `What [[${fix.name}]] means in ${baseName(path)}`,
			placeholder: "Choose a document…",
			items: fix.choices.map((name, at) => ({ label: name, value: name, icon: "file" as const, ...(at === 0 ? { detail: "Where the link leads now" } : {}) })),
		});
		if (!instead || !sameWorkspace()) return;
		await mendWikiLinks(path, fix.places.map((place) => ({ ...place, name: fix.name, instead })), true);
	};
	const mendWikiLinks = async (path: string, all: WikiLinkMend[], chosen = false) => {
		if (isHealthPathReadOnly(path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		// A mend that gives a link another note's name is a guess: `[[Release 2.1 notes]]` may be a note not written
		// yet, and not a slip for `Release-2.0-notes`. It is shown, old name and new, and made only on the person's word.
		const { moved, guessed } = chosen ? { moved: all, guessed: [] } : splitWikiMends(all);
		let mends = all;
		if (guessed.length) {
			const REWRITE = guessed.length === 1 ? "Rewrite link" : `Rewrite ${guessed.length} links`;
			const MOVED_ONLY = `Mend ${count(moved.length, "moved link")} only`;
			const picked = await choose(guessedMendQuestion(baseName(path), guessed), moved.length ? [REWRITE, MOVED_ONLY] : [REWRITE]);
			if (!picked || !sameWorkspace()) return;
			if (picked === MOVED_ONLY) mends = moved;
		}
		if (isHealthPathReadOnly(path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const before = await readDocText(path);
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		if (before === null) return notify("Could not read the document.", "error");
		const { text: after, done } = withNames(before, mends);
		if (!done || after === before) return notify("Those wikilinks could not be mended — the document may have already changed.");
		try {
			await writeDocEdit(path, after);
			if (!sameWorkspace()) return;
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Mended ${count(done, "wikilink")} in ${baseName(path)}.`);
		} catch (e: any) {
			notify(`Could not update ${baseName(path)}: ${e?.message ?? e}`, "error");
		}
	};

	const fixReciprocalAdr = async (fixSpec: { path: string; field: "supersedes" | "superseded-by"; value: string }) => {
		if (isHealthPathReadOnly(fixSpec.path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		const before = await readDocText(fixSpec.path);
		if (!sameWorkspace()) return;
		if (isHealthPathReadOnly(fixSpec.path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		if (before === null) return notify("Could not read the decision document.", "error");
		const fm = frontMatter(before);
		const existing = many(fm.values[fixSpec.field]);
		const next = existing.length
			? addToFrontMatterList(before, fixSpec.field, fixSpec.value)
			: withFrontMatter(before, fixSpec.field, fixSpec.value);
		// Null says the field is laid out over several lines and was left alone: it is not said to list the value already.
		if (next === null) return notify(`Could not add ${fixSpec.field}: ${fixSpec.value} to ${baseName(fixSpec.path)}: the field is written over several lines. Add it in the text.`, "error");
		if (next === before) return notify(`${baseName(fixSpec.path)} already lists ${fixSpec.field}: ${fixSpec.value}.`);
		try {
			await writeDocEdit(fixSpec.path, next);
			if (!sameWorkspace()) return;
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
			notify(`Added ${fixSpec.field}: ${fixSpec.value} to ${baseName(fixSpec.path)}.`);
		} catch (e: any) {
			notify(`Could not update ${baseName(fixSpec.path)}: ${e?.message ?? e}`, "error");
		}
	};

	const runRecordApproval = async (path: string) => {
		if (isHealthPathReadOnly(path)) return notify("Cannot modify a document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		await recordDocApproval(path);
		if (sameWorkspace()) refreshDocAudit();
	};

	const mendAllBrokenLinks = async () => {
		// Only the links whose files moved, grouped by canonical(check.path): the prompt says "where their files
		// moved", and a wikilink that would be given another note's name is left to its own row, which asks.
		const { byPath, links: totalLinks, checks: withMends, guessed } = deps.bulkMends();
		if (withMends < 2) return;
		const sameWorkspace = captureHealthWorkspaceGuard();
		const uniquePaths = [...byPath.values()].map((e) => e.path);
		const preview =
			uniquePaths
				.slice(0, 4)
				.map((p) => baseName(p))
				.join(", ") + (uniquePaths.length > 4 ? ` and ${uniquePaths.length - 4} more` : "");
		const GO = "Mend all links";
		const picked = await choose(
			`Rewrite ${count(totalLinks, "broken link")} across ${count(byPath.size, "document")} (${preview}) to point at where their files moved?${
				guessed ? ` ${count(guessed, "wikilink")} that would be given a different note's name ${guessed === 1 ? "is" : "are"} not among them: mend ${guessed === 1 ? "it" : "them"} one at a time.` : ""
			}`,
			[GO],
		);
		if (picked !== GO || !sameWorkspace()) return;
		const mendedPaths = new Set<string>();
		let mendedLinks = 0;
		let failed = 0;
		for (const [key, entry] of byPath) {
			if (!sameWorkspace()) break;
			if (isHealthPathReadOnly(entry.path)) {
				failed++;
				notify(`Cannot update ${baseName(entry.path)}: folder is read-only.`, "error");
				continue;
			}
			const before = await readDocText(entry.path);
			if (!sameWorkspace()) break;
			if (before === null) continue;
			const { text: after, done } = applyCombinedLinkMends(before, entry.mends);
			if (!done || after === before) continue;
			try {
				await writeDocEdit(entry.path, after);
				if (!sameWorkspace()) break;
				mendedPaths.add(key);
				mendedLinks += done;
			} catch (e: any) {
				if (!sameWorkspace()) break;
				failed++;
				notify(`Could not update ${baseName(entry.path)}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace()) return;
		if (mendedPaths.size) {
			setState((s) => { s.treeVersion += 1; });
			refreshDocAudit();
		}
		if (mendedLinks) {
			notify(`Mended ${count(mendedLinks, "link")} across ${count(mendedPaths.size, "document")}${failed ? ` (${failed} failed)` : ""}.`);
		} else if (!failed) {
			notify("No links needed mending — the documents may have already changed.");
		}
	};

	const syncSchemaFromSql = async (sqlPath: string, schemaPath?: string) => {
		if (isHealthPathReadOnly(schemaPath ?? deps.schemaDirPath())) return notify("Cannot modify a schema document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		try {
			await generateSchemaDocFromSql(sqlPath, schemaPath);
			if (sameWorkspace()) refreshDocAudit();
		} catch (e: any) {
			notify(String(e?.message ?? e), "error");
		}
	};

	const createSchemaForUndocRef = async (ref: UndocumentedSchemaRef) => {
		const targetDir = deps.databaseSchemaDirPath ? deps.databaseSchemaDirPath() : deps.schemaDirPath();
		if (isHealthPathReadOnly(targetDir)) return notify("Cannot create a schema document inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		try {
			await newSchema("database", undefined, ref.object);
			if (sameWorkspace()) refreshDocAudit();
		} catch (e: any) {
			notify(String(e?.message ?? e), "error");
		}
	};

	const addUndocRefToDatabaseCsv = async (ref: UndocumentedSchemaRef) => {
		if (isHealthPathReadOnly(deps.registriesDirPath())) return notify("Cannot update registries inside a read-only workspace folder.", "error");
		const sameWorkspace = captureHealthWorkspaceGuard();
		try {
			await addDatabaseRegistryRow(ref.object, ref.path, ref.line);
			if (sameWorkspace()) refreshDocAudit();
		} catch (e: any) {
			notify(String(e?.message ?? e), "error");
		}
	};

	return {
		readDocText,
		writeDocEdit,
		tickOpenTask,
		reanchorIssue,
		refreshExcerptIssue,
		reanchorAll,
		trashOrphanAttachment,
		trashAllOrphans,
		mendWikiLinks,
		chooseName,
		fixReciprocalAdr,
		runRecordApproval,
		mendAllBrokenLinks,
		syncSchemaFromSql,
		createSchemaForUndocRef,
		addUndocRefToDatabaseCsv,
	};
}

export function Health() {
	const limits = () => state.settings.limits;
	const {
		healthScope,
		chooseScope,
		sectionOverrides,
		setSectionOverrides,
		healthMode,
		setHealthMode,
		healthQuery,
		setHealthQuery,
		filterBox,
	} = createHealthScopeState();
	const [procsOpen, setProcsOpen] = createSignal(true);

	const findings = () => {
		const doc = activeDoc();
		if (!doc) return [];
		const uri = doc.model.uri.toString();
		return Object.hasOwn(diagnostics, uri) ? (diagnostics[uri] ?? []) : [];
	};
	const groupFindingsByRule = (list: readonly { code?: string; severity: number }[]) => {
		const map = new Map<string, { count: number; severity: 1 | 2 | 3 | 4 }>();
		for (const d of list) {
			const sev = normalizeSeverity(d.severity);
			const key = ruleOf(d);
			const entry = map.get(key) ?? { count: 0, severity: sev };
			entry.count++;
			entry.severity = Math.min(entry.severity, sev) as 1 | 2 | 3 | 4;
			map.set(key, entry);
		}
		return [...map].sort((a, b) => a[1].severity - b[1].severity || b[1].count - a[1].count);
	};
	const procs = () =>
		procedures()
			.map((p) => ({ name: p.name, line: p.selectionRange.startLineNumber, lines: p.range.endLineNumber - p.range.startLineNumber + 1 }))
			.sort((a, b) => b.lines - a.lines);
	/** Each procedure's length against the longest: the bars show where the script's weight is. */
	const share = (lines: number) => `${Math.max(3, Math.round((lines / Math.max(1, procs()[0]?.lines ?? 1)) * 100))}%`;

	const Meter = (props: { label: string; title?: string; value: number; limit: number; unit?: string; near?: number }) => {
		const reading = () => formatMeterReading(props.value, props.limit, props.unit);
		const tone = () => level(props.value, props.limit, props.near);
		return (
			<div class="meter-row" title={props.title}>
				<span>{props.label}</span>
				<span class={tone()}>{reading().text}</span>
				<div class="bar">
					<div class={`fill ${tone()}`} style={{ width: `${reading().pct}%` }} />
				</div>
			</div>
		);
	};

	/** What the tickets, specs, knowledge base and registries need from someone. */
	// A schema folder that is the project's own folder is no folder of descriptions: it has no catalog to ask for.
	const areas = () => CATALOG_AREAS.filter((area) => area !== "schema" || folderParts(state.project?.schema ?? "schema").length > 0);
	useReleaseChecks(() => healthScope() === "project");
	const checks = createMemo(() => [...releaseChecks(), ...docChecks(docs(), areas())]);
	const auditResult = docAuditData;
	const citationIssues = () => auditResult().citationIssues ?? [];
	const orphanAttachments = () => auditResult().unusedAttachments;
	const openTasks = () => auditResult().openTasks;
	const schemaDrift = () => auditResult().schemaDrift ?? [];
	const undocumentedRefs = () => auditResult().undocumentedRefs ?? [];
	const truncatedFolders = () => auditResult().truncatedFolders ?? [];
	// Citation & schema-drift issues have dedicated actionable sections below.
	const docAuditIssues = () => auditResult().issues.filter((i) => i.kind !== "citation" && i.kind !== "schema-drift");

	const activeTicketKey = () => state.settings.activeTicket?.trim() || "";
	createEffect(
		() => !activeTicketKey() && healthMode() === "ticket",
		(shouldReset) => {
			if (shouldReset) setHealthMode("all");
		},
	);
	const activeTicketScope = createMemo(() => {
		const key = activeTicketKey();
		if (!key) return { paths: new Set<string>(), folders: [] as string[], keys: new Set<string>() };
		const allDocs = docs();
		const desc = descendantTickets(allDocs, key);
		const keys = new Set<string>([key.toLowerCase()]);
		const paths = new Set<string>();
		const folders: string[] = [];
		const addTicket = (k: string) => {
			keys.add(k.toLowerCase());
			const tDoc = allDocs.find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === k.toLowerCase());
			if (tDoc) {
				paths.add(canonical(tDoc.path));
				if (tDoc.ticketFolder) folders.push(tDoc.ticketFolder);
			}
			for (const g of ticketWork(allDocs, k)) {
				if (g.kind === "ticket") continue;
				for (const f of g.files) {
					paths.add(canonical(f.path));
					if (f.ticketFolder) folders.push(f.ticketFolder);
				}
			}
		};
		addTicket(key);
		for (const d of desc) if (d.ticket) addTicket(d.ticket);
		return { paths, folders, keys };
	});
	const inActiveTicket = (filePath: string, ticket?: string) => {
		const scope = activeTicketScope();
		if (ticket && scope.keys.has(ticket.toLowerCase())) return true;
		const c = canonical(filePath);
		if (scope.paths.has(c)) return true;
		return scope.folders.some((f) => isInside(f, filePath));
	};
	const matchesQuery = (...parts: (string | undefined)[]) => {
		const q = healthQuery().trim().toLowerCase();
		if (!q) return true;
		const hay = parts.filter(Boolean).join(" ").toLowerCase();
		return q.split(/\s+/).every((w) => hay.includes(w));
	};
	const isFiltering = () => healthMode() !== "all" || Boolean(healthQuery().trim());
	const clearHealthFilters = () => {
		setHealthMode("all");
		setHealthQuery("");
		filterBox?.clear();
	};

	const filteredChecks = createMemo(() =>
		checks().filter((c) => {
			if (healthMode() === "warnings" && c.level !== "warn") return false;
			if (healthMode() === "ticket" && !inActiveTicket(c.path)) return false;
			return matchesQuery(c.text, c.path, baseName(c.path));
		}),
	);
	const filteredDocIssues = createMemo(() =>
		docAuditIssues().filter((i) => {
			if (healthMode() === "warnings" && i.level !== "warn") return false;
			if (healthMode() === "ticket" && !inActiveTicket(i.path)) return false;
			return matchesQuery(i.message, i.path, baseName(i.path), i.kind);
		}),
	);
	const filteredOpenTasks = createMemo(() =>
		openTasks().filter((t) => {
			if (healthMode() === "warnings") return false;
			if (healthMode() === "ticket" && !inActiveTicket(t.path, t.ticket)) return false;
			return matchesQuery(t.text, t.ticket, t.title, t.path, baseName(t.path));
		}),
	);
	const filteredCitations = createMemo(() =>
		citationIssues().filter((c) => {
			if (healthMode() === "warnings" && c.level !== "warn") return false;
			if (healthMode() === "ticket" && !inActiveTicket(c.docPath) && !inActiveTicket(c.targetPath)) return false;
			return matchesQuery(c.text, c.docPath, c.targetPath, baseName(c.docPath), c.kind);
		}),
	);
	const filteredOrphans = createMemo(() =>
		orphanAttachments().filter((p) => {
			if (healthMode() === "warnings") return false;
			if (healthMode() === "ticket" && !inActiveTicket(p)) return false;
			return matchesQuery(p, baseName(p));
		}),
	);
	const filteredSchemaDrift = createMemo(() =>
		schemaDrift().filter((item) => {
			if (healthMode() === "ticket" && !inActiveTicket(item.schemaPath) && !inActiveTicket(item.sqlPath)) return false;
			return matchesQuery(item.table, item.schemaPath, item.sqlPath, baseName(item.schemaPath), ...item.added, ...item.modified, ...item.dropped);
		}),
	);
	const filteredUndocRefs = createMemo(() =>
		undocumentedRefs().filter((ref) => {
			if (healthMode() === "warnings") return false;
			if (healthMode() === "ticket" && !inActiveTicket(ref.path)) return false;
			return matchesQuery(ref.object, ref.path, baseName(ref.path));
		}),
	);
	const filteredTruncated = createMemo(() =>
		truncatedFolders().filter((t) => matchesQuery(t.folder, String(t.limit))),
	);
	const docsDirPath = () => {
		const r = state.workspace?.root;
		return r ? joinPath(r, ...folderParts(state.project?.docs ?? "docs")) : "";
	};
	const schemaDirPath = () => {
		const r = state.workspace?.root;
		return r ? joinPath(r, ...folderParts(state.project?.schema ?? "schema")) : "";
	};
	const databaseSchemaDirPath = () => {
		const base = schemaDirPath();
		if (!base) return "";
		const kept = docs().find((file) => file.group === "schema" && file.kind === "database")?.name.split(/[\\/]/)[0];
		return joinPath(base, kept || "database");
	};
	const registriesDirPath = () => {
		const d = docsDirPath();
		return d ? joinPath(d, DOC_FOLDERS.registries) : "";
	};
	const checkFixReadOnly = (check: DocCheck): boolean => isCheckFixReadOnly(check, docsDirPath());
	const docIssueFixReadOnly = (issue: WorkspaceDocIssue): boolean => !issue.fix || isHealthPathReadOnly(issue.fix.path);

	const mendableChecks = createMemo(() =>
		filteredChecks().filter(
			(c): c is DocCheck & { fix: { kind: "links"; mends: LinkMend[] } | { kind: "mend-wikilinks"; mends: WikiLinkMend[] } } =>
				(c.fix?.kind === "links" || c.fix?.kind === "mend-wikilinks") && c.fix.mends.length > 0 && !isHealthPathReadOnly(c.path),
		),
	);
	/** What "Mend all broken links" would make: only the links whose files moved, never a guess at another note's name. */
	const bulkMends = createMemo(() => movedLinkMends(mendableChecks()));
	const mendableDocCount = createMemo(() => bulkMends().byPath.size);
	const reanchorableCitations = createMemo(() =>
		filteredCitations().filter((c) => Boolean(c.reanchor) && !isHealthPathReadOnly(c.docPath)),
	);

	// The working documents, or a catalog the app keeps: a project with scripts and a code catalog has that to check.
	// A call to a script that is gone is told of in a project without any.
	const hasWork = () => checks().length > 0 || docs().some((d) => d.exists && (d.group === "tickets" || d.group === "specs" || d.group === "knowledge" || d.group === "registries" || Boolean(d.catalog)));
	/** Each registry with how many of its rows are done: how far a migration has come, list by list. */
	const registries = createMemo(() =>
		docs()
			.filter((d) => d.exists && d.group === "registries" && !isCatalog(d) && d.rows !== undefined)
			.map((d) => {
				const total = d.tally?.total ?? d.rows ?? 0;
				const done = d.tally ? d.tally.by.filter(([status]) => toneOf(status) === "done").reduce((n, [, count]) => n + count, 0) : 0;
				const left = d.tally ? d.tally.by.filter(([status]) => toneOf(status) !== "done").map(([status, count]) => `${count} ${status || "with no status"}`) : [];
				return { file: d, title: registryTitle(d.name), total, done, counted: Boolean(d.tally), left };
			}),
	);
	const projectFiles = createMemo(() => docs().filter((d) => d.group === "project"));
	const projectFilesAttention = createMemo(() => countProjectFileAttention(projectFiles()));
	const filteredRegistries = createMemo(() =>
		registries().filter((r) => {
			if (healthMode() === "warnings") return false;
			if (healthMode() === "ticket" && !inActiveTicket(r.file.path)) return false;
			return matchesQuery(r.title, r.file.name, r.file.path, ...r.left);
		}),
	);
	const filteredProjectFiles = createMemo(() =>
		projectFiles().filter((f) => {
			const info = projectDocLabel(f);
			return projectFileMatchesFilter(f, {
				mode: healthMode(),
				query: healthQuery(),
				inActiveTicket: inActiveTicket(f.path),
				label: info?.label,
				fileMeta: info?.fileMeta,
			});
		}),
	);

	const activeRegistry = createMemo(() => {
		const path = activePath();
		if (!path) return undefined;
		const key = canonical(path);
		return registries().find((r) => canonical(r.file.path) === key);
	});

	const activeSizeAlert = createMemo(() => {
		const s = size();
		if (!s) return "ok" as const;
		return worstSizeAlert([
			level(s.bytes, limits().bytes),
			level(s.codeLines, limits().codeLines),
			level(s.historyEntries, limits().historyEntries, 1),
		]);
	});

	const activeFileKind = createMemo(() =>
		classifyHealthFile(activePath(), {
			hasSslSize: Boolean(activePath() && size()),
			isRegistry: Boolean(activeRegistry()),
		}),
	);
	const activeHasAuditTableIssues = createMemo(() => {
		const p = activePath();
		if (!p) return false;
		const key = canonical(p);
		return docAuditIssues().some((i) => i.kind === "table" && canonical(i.path) === key);
	});

	// Active-file scoped health slice (uses unfiltered counts for accurate badge/status, filtered lists for display).
	const activeFileRaw = createMemo(() => {
		const list = deduplicateActiveFileFindings(activeFileKind(), findings(), activeHasAuditTableIssues());
		return sliceActiveFileHealth({
			path: activePath(),
			canonicalize: canonical,
			hasSslSize: Boolean(activePath() && size()),
			isRegistry: Boolean(activeRegistry()),
			sizeAlert: activeSizeAlert(),
			findingsCount: list.length,
			findingErrors: list.filter((d) => d.severity === 1).length,
			findingWarnings: list.filter((d) => d.severity === 2).length,
			checks: checks(),
			docIssues: docAuditIssues(),
			citations: citationIssues(),
			schemaDrift: schemaDrift(),
			undocRefs: undocumentedRefs(),
			openTasks: openTasks(),
		});
	});

	const filteredActiveFindings = createMemo(() => {
		const deduped = deduplicateActiveFileFindings(activeFileKind(), findings(), activeHasAuditTableIssues());
		return deduped.filter((d) => {
			if (healthMode() === "warnings" && d.severity > 2) return false;
			return matchesQuery(d.code, d.message);
		});
	});

	const activeFileView = createMemo(() => {
		const list = filteredActiveFindings();
		return sliceActiveFileHealth({
			path: activePath(),
			canonicalize: canonical,
			hasSslSize: Boolean(activePath() && size()),
			isRegistry: Boolean(activeRegistry()),
			sizeAlert: activeSizeAlert(),
			findingsCount: list.length,
			findingErrors: list.filter((d) => d.severity === 1).length,
			findingWarnings: list.filter((d) => d.severity === 2).length,
			checks: filteredChecks(),
			docIssues: filteredDocIssues(),
			citations: filteredCitations(),
			schemaDrift: filteredSchemaDrift(),
			undocRefs: filteredUndocRefs(),
			openTasks: filteredOpenTasks(),
		});
	});

	const activeFileByRule = createMemo(() => groupFindingsByRule(filteredActiveFindings()));

	const activeFileProcs = createMemo(() => {
		const list = procs();
		if (!healthQuery().trim()) return list;
		return list.filter((p) => matchesQuery(p.name));
	});

	// Project-wide summary & default accordion counts (unfiltered for badge, filtered for displayed sections).
	const projectRawCounts = createMemo<ProjectSectionCounts>(() => ({
		truncated: truncatedFolders().length,
		drift: schemaDrift().length,
		workTotal: checks().length,
		workWarnings: checks().filter((c) => c.level === "warn").length,
		citationsTotal: citationIssues().length,
		citationWarnings: citationIssues().filter((c) => c.level === "warn").length,
		docIssuesTotal: docAuditIssues().length,
		docIssueWarnings: docAuditIssues().filter((i) => i.level === "warn").length,
		tasks: openTasks().length,
		undoc: undocumentedRefs().length,
		orphans: orphanAttachments().length,
		registries: registries().length,
		projectFilesTotal: projectFiles().length,
		projectFilesAttention: projectFilesAttention(),
	}));
	const projectSummary = createMemo(() => summarizeProjectHealth(projectRawCounts()));

	const projectFilteredCounts = createMemo<ProjectSectionCounts>(() => ({
		truncated: filteredTruncated().length,
		drift: filteredSchemaDrift().length,
		workTotal: filteredChecks().length,
		workWarnings: filteredChecks().filter((c) => c.level === "warn").length,
		citationsTotal: filteredCitations().length,
		citationWarnings: filteredCitations().filter((c) => c.level === "warn").length,
		docIssuesTotal: filteredDocIssues().length,
		docIssueWarnings: filteredDocIssues().filter((i) => i.level === "warn").length,
		tasks: filteredOpenTasks().length,
		undoc: filteredUndocRefs().length,
		orphans: filteredOrphans().length,
		registries: filteredRegistries().length,
		projectFilesTotal: filteredProjectFiles().length,
		projectFilesAttention: countProjectFileAttention(filteredProjectFiles()),
	}));

	const secOpen = (id: ProjectSectionId) =>
		isProjectSectionOpen(id, projectFilteredCounts(), sectionOverrides(), isFiltering());
	const toggleSec = (id: ProjectSectionId) => {
		const currentlyOpen = secOpen(id);
		setSectionOverrides((prev) => ({ ...prev, [id]: !currentlyOpen }));
	};
	const setAllProjectSections = (open: boolean) => {
		const next: Partial<Record<ProjectSectionId, boolean>> = {};
		for (const id of ALL_PROJECT_SECTIONS) next[id] = open;
		setSectionOverrides(next);
	};

	const {
		tickOpenTask,
		reanchorIssue,
		refreshExcerptIssue,
		reanchorAll,
		trashOrphanAttachment,
		trashAllOrphans,
		mendWikiLinks,
		chooseName,
		fixReciprocalAdr,
		runRecordApproval,
		mendAllBrokenLinks,
		syncSchemaFromSql,
		createSchemaForUndocRef,
		addUndocRefToDatabaseCsv,
	} = createHealthActions({
		reanchorableCitations,
		filteredOrphans,
		bulkMends,
		schemaDirPath,
		databaseSchemaDirPath,
		registriesDirPath,
	});

	const exportRtmFromHealth = async () => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		try {
			const mod = (await import("../projectDocs")) as { exportRtm?: () => Promise<void> };
			if (!sameWorkspace()) return;
			if (typeof mod.exportRtm === "function") await mod.exportRtm();
			else notify("Export Traceability Matrix (RTM) is not available yet.", "error");
		} catch (e: any) {
			if (!sameWorkspace()) return;
			notify(String(e?.message ?? e), "error");
		}
	};

	const driftCountsLabel = (item: SchemaDriftItem) =>
		[
			item.added.length ? `+${item.added.length} added` : "",
			item.modified.length ? `~${item.modified.length} modified` : "",
			item.dropped.length ? `-${item.dropped.length} dropped` : "",
		]
			.filter(Boolean)
			.join(" / ");

	const driftTooltip = (item: SchemaDriftItem) => {
		const rel = (p: string) => (state.workspace ? relativeInWorkspace(p).split("\\").join("/") : baseName(p));
		return [
			`${item.table}: ${rel(item.schemaPath)} vs ${rel(item.sqlPath)}`,
			item.added.length ? `Added in SQL: ${item.added.join(", ")}` : "",
			item.modified.length ? `Modified in SQL: ${item.modified.join(", ")}` : "",
			item.dropped.length ? `Dropped in SQL: ${item.dropped.join(", ")}` : "",
			"Click or press Enter to open the schema doc.",
		]
			.filter(Boolean)
			.join("\n");
	};

	const driftMenu = async (item: SchemaDriftItem, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const OPEN_DOC = "Open schema document";
		const OPEN_SQL = `Open ${baseName(item.sqlPath)}`;
		const SYNC = "Sync from SQL…";
		const items: RowMenuEntry[] = isHealthPathReadOnly(item.schemaPath) ? [OPEN_DOC, OPEN_SQL] : [OPEN_DOC, OPEN_SQL, "separator", SYNC];
		const picked = await chooseFromMenu(item.table, items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === OPEN_DOC) await openFile(item.schemaPath);
		else if (picked === OPEN_SQL) await openFile(item.sqlPath);
		else if (picked === SYNC) await syncSchemaFromSql(item.sqlPath, item.schemaPath);
	};

	const undocRefMenu = async (ref: UndocumentedSchemaRef, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const OPEN = `Open at line ${ref.line}`;
		const CREATE_DOC = "Create schema doc…";
		const ADD_CSV = "Add to database.csv";
		const SHOW = "Show in the Explorer";
		const inWs = isInsideWorkspace(ref.path);
		const writes: RowMenuEntry[] = [
			...(!isHealthPathReadOnly(databaseSchemaDirPath()) ? [CREATE_DOC] : []),
			...(!isHealthPathReadOnly(registriesDirPath()) ? [ADD_CSV] : []),
		];
		const items: RowMenuEntry[] = [
			OPEN,
			...(writes.length ? (["separator", ...writes] as RowMenuEntry[]) : []),
			...(inWs ? (["separator", SHOW] as RowMenuEntry[]) : []),
		];
		const picked = await chooseFromMenu(ref.object, items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === OPEN) await openFile(ref.path, { reveal: { line: ref.line } });
		else if (picked === CREATE_DOC) await createSchemaForUndocRef(ref);
		else if (picked === ADD_CSV) await addUndocRefToDatabaseCsv(ref);
		else if (picked === SHOW) {
			const mod = await import("./Explorer");
			if (!sameWorkspace()) return;
			mod.showInExplorer(ref.path);
		}
	};

	const copyHealthReport = async () => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const rel = (p: string) => (state.workspace ? relativeInWorkspace(p).split("\\").join("/") : baseName(p));
		const name = state.project?.name || state.workspace?.name || "Workspace";
		const s = activePath() ? size() : null;
		const report = formatHealthReport({
			workspaceName: name,
			mode: healthMode(),
			activeTicketKey: activeTicketKey(),
			query: healthQuery(),
			rel,
			activeScript:
				activePath() && s
					? {
							path: activePath()!,
							bytes: s.bytes,
							codeLines: s.codeLines,
							historyEntries: s.historyEntries,
							limits: limits(),
							findingsCount: filteredActiveFindings().length,
						}
					: null,
			projectFiles: filteredProjectFiles(),
			checks: filteredChecks(),
			docIssues: filteredDocIssues(),
			schemaDrift: filteredSchemaDrift(),
			undocRefs: filteredUndocRefs(),
			truncated: filteredTruncated(),
			openTasks: filteredOpenTasks(),
			citations: filteredCitations(),
			orphans: filteredOrphans(),
			registries: filteredRegistries(),
		});
		const { copyText } = await import("../commands");
		if (!sameWorkspace()) return;
		await copyText(report, "Copied Health report as Markdown.");
	};

	const docIssueFixLabel = (issue: WorkspaceDocIssue) =>
		issue.fix?.kind === "record-approval"
			? "Approve…"
			: issue.fix?.kind === "reciprocal-adr"
				? `Add ${issue.fix.field}`
				: "";
	const docIssueFixTitle = (issue: WorkspaceDocIssue) =>
		issue.fix?.kind === "record-approval"
			? `Record approval metadata on ${baseName(issue.fix.path)}`
			: issue.fix?.kind === "reciprocal-adr"
				? `Add ${issue.fix.field}: ${issue.fix.value} to ${baseName(issue.fix.path)}`
				: "";
	const runDocIssueFix = (issue: WorkspaceDocIssue) => {
		if (!issue.fix) return;
		if (issue.fix.kind === "record-approval") void runRecordApproval(issue.fix.path);
		else if (issue.fix.kind === "reciprocal-adr") void fixReciprocalAdr(issue.fix);
	};

	const docIssueMenu = async (issue: WorkspaceDocIssue, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const OPEN = "Open at line";
		const SHOW = "Show in the Explorer";
		const FIX =
			issue.fix?.kind === "record-approval"
				? "Record approval…"
				: issue.fix?.kind === "reciprocal-adr"
					? `Add ${issue.fix.field}: ${issue.fix.value}`
					: "";
		const inWs = isInsideWorkspace(issue.path);
		const items: RowMenuEntry[] = [
			OPEN,
			...(FIX && !docIssueFixReadOnly(issue) ? (["separator", FIX] as RowMenuEntry[]) : []),
			...(inWs ? (["separator", SHOW] as RowMenuEntry[]) : []),
		];
		const picked = await chooseFromMenu(baseName(issue.path), items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === OPEN) await openFile(issue.path, { reveal: { line: issue.line, column: issue.column } });
		else if (FIX && picked === FIX) runDocIssueFix(issue);
		else if (picked === SHOW) {
			const mod = await import("./Explorer");
			if (!sameWorkspace()) return;
			mod.showInExplorer(issue.path);
		}
	};
	const openTaskMenu = async (task: OpenTaskItem, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const OPEN = "Open at line";
		const TICK = "Mark task done";
		const items: RowMenuEntry[] = isHealthPathReadOnly(task.path) ? [OPEN] : [OPEN, "separator", TICK];
		const picked = await chooseFromMenu(task.ticket ? `${task.ticket} task` : baseName(task.path), items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === OPEN) await openFile(task.path, { reveal: { line: task.line } });
		else if (picked === TICK) await tickOpenTask(task);
	};
	const citationMenu = async (issue: AuditCitationIssue, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const OPEN_DOC = "Open document at citation";
		const OPEN_TARGET = `Open ${baseName(issue.targetPath)} at L${issue.citation.from}`;
		const REANCHOR = issue.reanchor ? `Re-anchor to L${issue.reanchor.from}-L${issue.reanchor.to}` : "";
		const REFRESH = issue.kind === "drifted" ? "Refresh excerpt from live file…" : "";
		const fixes = isHealthPathReadOnly(issue.docPath) ? [] : [...(REANCHOR ? [REANCHOR] : []), ...(REFRESH ? [REFRESH] : [])];
		const items: RowMenuEntry[] = [OPEN_DOC, OPEN_TARGET, ...(fixes.length ? (["separator", ...fixes] as RowMenuEntry[]) : [])];
		const picked = await chooseFromMenu("Code citation", items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === OPEN_DOC) await openFile(issue.docPath, { reveal: { line: issue.docLine } });
		else if (picked === OPEN_TARGET) await openFile(issue.targetPath, { reveal: { line: issue.citation.from } });
		else if (REANCHOR && picked === REANCHOR) await reanchorIssue(issue);
		else if (REFRESH && picked === REFRESH) await refreshExcerptIssue(issue);
	};
	const orphanMenu = async (imgPath: string, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const PREVIEW = "Preview image";
		const SHOW = "Show in the Explorer";
		const TRASH = `${OS.moveToBin}…`;
		const inWs = isInsideWorkspace(imgPath);
		const items: RowMenuEntry[] = [
			PREVIEW,
			...(inWs ? [SHOW] : []),
			...(!isHealthPathReadOnly(imgPath) ? (["separator", { label: TRASH, value: TRASH, danger: true }] as RowMenuEntry[]) : []),
		];
		const picked = await chooseFromMenu(baseName(imgPath), items, at);
		if (!picked || !sameWorkspace()) return;
		if (picked === PREVIEW) await openFile(imgPath);
		else if (picked === SHOW) {
			const mod = await import("./Explorer");
			if (!sameWorkspace()) return;
			mod.showInExplorer(imgPath);
		} else if (picked === TRASH) await trashOrphanAttachment(imgPath);
	};

	/** A mend that asks before it is made: one of its wikilinks would be given another note's name. */
	const asksFirst = (check: DocCheck) => check.fix?.kind === "mend-wikilinks" && splitWikiMends(check.fix.mends).guessed.length > 0;
	const fixLabel = (check: DocCheck) =>
		check.fix?.kind === "catalogs"
			? "Update"
			: check.fix?.kind === "links" || check.fix?.kind === "mend-wikilinks"
				? asksFirst(check)
					? "Mend…"
					: "Mend"
				: check.fix?.kind === "choose-name"
					? "Choose…"
					: check.fix?.kind === "reciprocal-adr"
					? `Add ${check.fix.field}`
					: check.fix?.kind === "record-approval"
						? "Approve…"
						: "Start it";
	/** What mending a document's links does, in a line: where the one link will lead, or how many will be pointed where their files are. */
	const mendTitle = (mends: LinkMend[]) => (mends.length === 1 ? `Point the link at ${mends[0]!.instead}, where a file of that name is` : `Point ${mends.length} links at where files of their names are`);
	const wikiMendTitle = (mends: WikiLinkMend[]) => {
		// Where a link would be given another note's name, the title says it is a likeness and that it asks.
		const guessed = splitWikiMends(mends).guessed.length;
		if (mends.length === 1) return `Point [[${mends[0]!.name}]] at [[${mends[0]!.instead}]]${guessed ? ", the closest name there is: asks first" : ""}`;
		return guessed ? `Point ${mends.length} wikilinks at notes, ${guessed} of them at the closest name there is: asks first` : `Point ${mends.length} wikilinks at matching notes`;
	};
	const fixTitle = (check: DocCheck) =>
		check.fix?.kind === "catalogs"
			? "Write every catalog afresh from the documents in its folder"
			: check.fix?.kind === "ticket"
				? `Start ${check.fix.key} as a ticket of its own`
				: check.fix?.kind === "links"
					? mendTitle(check.fix.mends)
					: check.fix?.kind === "mend-wikilinks"
						? wikiMendTitle(check.fix.mends)
						: check.fix?.kind === "choose-name"
							? `Say which document [[${check.fix.name}]] means, and write its exact name`
							: check.fix?.kind === "reciprocal-adr"
							? `Add ${check.fix.field}: ${check.fix.value} to ${baseName(check.fix.path)}`
							: check.fix?.kind === "record-approval"
								? `Record approval metadata on ${baseName(check.fix.path)}`
								: "";
	const fix = (check: DocCheck) => {
		if (!check.fix || checkFixReadOnly(check)) return;
		if (check.fix.kind === "catalogs") void updateCatalogs();
		else if (check.fix.kind === "ticket") void newTicket(check.fix.key, check.fix.related);
		else if (check.fix.kind === "links") void mendLinks(check.path, check.fix.mends);
		else if (check.fix.kind === "mend-wikilinks") void mendWikiLinks(check.path, check.fix.mends);
		else if (check.fix.kind === "choose-name") void chooseName(check.path, check.fix);
		else if (check.fix.kind === "reciprocal-adr") void fixReciprocalAdr(check.fix);
		else if (check.fix.kind === "record-approval") void runRecordApproval(check.fix.path);
	};
	/** A check's document, at the place the check is about where it is about one. */
	const openCheck = (check: DocCheck) => openFile(check.path, check.line ? { reveal: { line: check.line } } : {});
	/** A check's menu: open its document, or put it right where the IDE can. */
	const checkMenu = async (check: DocCheck, at: Point) => {
		const sameWorkspace = captureHealthWorkspaceGuard();
		const open = "Open the document";
		const put =
			check.fix?.kind === "catalogs"
				? "Update the catalogs"
				: check.fix?.kind === "ticket"
					? `Start ${check.fix.key} as a ticket`
					: check.fix?.kind === "links"
						? mendTitle(check.fix.mends)
						: check.fix?.kind === "mend-wikilinks"
							? wikiMendTitle(check.fix.mends)
							: check.fix?.kind === "choose-name"
								? `Choose what [[${check.fix.name}]] means…`
								: check.fix?.kind === "reciprocal-adr"
								? `Add ${check.fix.field}: ${check.fix.value}`
								: check.fix?.kind === "record-approval"
									? "Record approval…"
									: "";
		const picked = await chooseFromMenu("What to do about it", [open, ...(put && !checkFixReadOnly(check) ? (["separator", put] as RowMenuEntry[]) : [])], at);
		if (!picked || !sameWorkspace()) return;
		if (picked === open) await openCheck(check);
		else if (picked && picked === put) fix(check);
	};
	const bindTaskSpace = (taskSource: () => readonly OpenTaskItem[]) => {
		let boundEl: HTMLElement | undefined;
		const onTaskSpace = (e: KeyboardEvent) => {
			if (e.isComposing || e.keyCode === 229) return;
			if (isPrimaryReadOnly()) return;
			if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
			const row = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-row]");
			const rowKey = row?.dataset.row;
			if (!rowKey) return;
			const task = taskSource().find((t) => `${t.path}:${t.line}:${t.offset}` === rowKey);
			if (!task || isHealthPathReadOnly(task.path)) return;
			e.preventDefault();
			e.stopPropagation();
			void tickOpenTask(task);
		};
		onCleanup(() => boundEl?.removeEventListener("keydown", onTaskSpace, true));
		return (el: HTMLElement) => {
			boundEl?.removeEventListener("keydown", onTaskSpace, true);
			boundEl = el;
			el.addEventListener("keydown", onTaskSpace, true);
		};
	};

	/** Reusable VS Code-style collapsible section chrome for both tabs. */
	const Section = (props: {
		id?: string;
		title: string;
		tooltip?: string;
		badge?: string | number;
		badgeTone?: "warn" | "ok" | "muted";
		open: boolean;
		onToggle: () => void;
		action?: JSX.Element;
		ref?: (el: HTMLElement) => void;
		children: JSX.Element;
	}) => (
		<section class={`health-sec${props.open ? " open" : ""}`} data-health-section={props.id} ref={props.ref}>
			<div class="health-sec-head">
				<button
					type="button"
					class="health-sec-toggle"
					aria-expanded={props.open ? "true" : "false"}
					title={props.tooltip ?? (props.open ? `Collapse ${props.title}` : `Expand ${props.title}`)}
					onClick={() => props.onToggle()}
				>
					<Icon name={props.open ? "chevron-down" : "chevron-right"} />
					<h3 class="health-sec-title">{props.title}</h3>
					<Show when={props.badge !== undefined && props.badge !== ""}>
						<span class={`health-sec-badge ${props.badgeTone ?? "muted"}`}>{props.badge}</span>
					</Show>
				</button>
				<Show when={props.action}>
					<div class="health-sec-acts">{props.action}</div>
				</Show>
			</div>
			<Show when={props.open}>
				<div class="health-sec-body">{props.children}</div>
			</Show>
		</section>
	);

	// Shared row list renderers used by both Current File and Project tabs.
	const renderCheckRows = (items: () => readonly DocCheck[]) => (
		<>
			<Rows class="health-rows" role="listbox" label="What the working documents need">
				<For each={items().slice(0, MAX_HEALTH_ROWS)}>
					{(check) => (
						<Row
							class="check-row health-row clickable"
							key={`${check.path}:${check.line ?? 0}:${check.text}`}
							label={check.text}
							title={`${check.text}\nClick it, or press Enter, to open the document.${check.fix && !checkFixReadOnly(check) ? ` The menu key, or a right-click, offers: ${fixTitle(check).toLowerCase()}.` : ""}`}
							onActivate={() => void openCheck(check)}
							onMenu={(at) => void checkMenu(check, at)}
						>
							<span class={`check-mark ${check.level}`} aria-hidden="true">
								<Icon name={check.level === "warn" ? "warning" : "circle-small-filled"} />
							</span>
							<span class="label">{check.text}</span>
							<Show when={check.fix && !checkFixReadOnly(check)}>
								{/* For the pointer. From the keyboard the row's menu has it: a control inside a row is not a stop of its own (ADR 0010). */}
								<span class="health-row-acts">
									<button type="button" class="link" tabindex={-1} title={fixTitle(check)} onClick={(e) => (e.stopPropagation(), fix(check))}>
										{fixLabel(check)}
									</button>
								</span>
							</Show>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > MAX_HEALTH_ROWS}>
				<p class="hint">Showing first {MAX_HEALTH_ROWS} of {items().length} work checks.</p>
			</Show>
		</>
	);

	const renderDocIssueRows = (items: () => readonly WorkspaceDocIssue[], showFileMeta: boolean) => (
		<>
			<Rows class="health-rows" role="listbox" label="Workspace document checks">
				<For each={items().slice(0, 60)}>
					{(issue) => (
						<Row
							class="check-row health-row clickable"
							key={`${issue.path}:${issue.line}:${issue.kind}:${issue.message}`}
							label={issue.message}
							title={`${relativeInWorkspace(issue.path)}:${issue.line} — ${issue.message}\nClick or press Enter to open.${issue.fix && !docIssueFixReadOnly(issue) ? ` Menu key offers: ${docIssueFixTitle(issue).toLowerCase()}.` : ""}`}
							onActivate={() => void openFile(issue.path, { reveal: { line: issue.line, column: issue.column } })}
							onMenu={(at) => void docIssueMenu(issue, at)}
						>
							<span class={`check-mark ${issue.level}`} aria-hidden="true">
								<Icon name={issue.level === "warn" ? "warning" : "circle-small-filled"} />
							</span>
							<span class="label">
								{issue.message}
								<Show when={showFileMeta}>
									{" "}
									<span class="meta">({baseName(issue.path)}:{issue.line})</span>
								</Show>
								<Show when={!showFileMeta && issue.line > 1}>
									{" "}
									<span class="meta">L{issue.line}</span>
								</Show>
							</span>
							<Show when={issue.fix && !docIssueFixReadOnly(issue)}>
								<span class="health-row-acts">
									<button
										type="button"
										class="link"
										tabindex={-1}
										title={docIssueFixTitle(issue)}
										onClick={(e) => (e.stopPropagation(), runDocIssueFix(issue))}
									>
										{docIssueFixLabel(issue)}
									</button>
								</span>
							</Show>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > 60}>
				<p class="hint">Showing first 60 of {items().length} document checks (all appear in Problems → Docs).</p>
			</Show>
		</>
	);

	const renderDriftRows = (items: () => readonly SchemaDriftItem[]) => (
		<>
			<Rows class="health-rows" role="listbox" label="Schema drift between SQL DDL and Markdown docs">
				<For each={items().slice(0, MAX_HEALTH_ROWS)}>
					{(item) => (
						<Row
							class="check-row health-row clickable"
							key={`drift:${item.schemaPath}:${item.table}`}
							label={`${item.table} ${driftCountsLabel(item)}`}
							title={driftTooltip(item)}
							onActivate={() => void openFile(item.schemaPath)}
							onMenu={(at) => void driftMenu(item, at)}
						>
							<span class="check-mark warn" aria-hidden="true">
								<Icon name="warning" />
							</span>
							<span class="label">
								<strong>{item.table}</strong> <span class="meta">{driftCountsLabel(item)}</span>
							</span>
							<Show when={!isHealthPathReadOnly(item.schemaPath)}>
								<span class="health-row-acts">
									<button
										type="button"
										class="link"
										tabindex={-1}
										title={`Sync ${baseName(item.schemaPath)} from ${baseName(item.sqlPath)}`}
										onClick={(e) => (e.stopPropagation(), void syncSchemaFromSql(item.sqlPath, item.schemaPath))}
									>
										Sync SQL
									</button>
								</span>
							</Show>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > MAX_HEALTH_ROWS}>
				<p class="hint">Showing first {MAX_HEALTH_ROWS} of {items().length} schema drift items.</p>
			</Show>
		</>
	);

	const renderUndocRows = (items: () => readonly UndocumentedSchemaRef[], showFileMeta: boolean) => (
		<>
			<Rows class="health-rows" role="listbox" label="Undocumented tables queried in SQL and data source files">
				<For each={items().slice(0, 60)}>
					{(ref) => (
						<Row
							class="check-row health-row clickable"
							key={`undoc:${ref.path}:${ref.line}:${ref.object}`}
							label={`${ref.object} (${baseName(ref.path)}:${ref.line})`}
							title={`Undocumented table ${ref.object} queried at ${relativeInWorkspace(ref.path)}:${ref.line}.\nClick or press Enter to open.${!isHealthPathReadOnly(databaseSchemaDirPath()) && !isHealthPathReadOnly(registriesDirPath()) ? " Menu key offers Create schema doc or Add to database.csv." : !isHealthPathReadOnly(databaseSchemaDirPath()) ? " Menu key offers Create schema doc." : !isHealthPathReadOnly(registriesDirPath()) ? " Menu key offers Add to database.csv." : ""}`}
							onActivate={() => void openFile(ref.path, { reveal: { line: ref.line } })}
							onMenu={(at) => void undocRefMenu(ref, at)}
						>
							<span class="check-mark note" aria-hidden="true">
								<Icon name="database" />
							</span>
							<span class="label">
								<strong>{ref.object}</strong>{" "}
								<span class="meta">{showFileMeta ? `${baseName(ref.path)}:${ref.line}` : `L${ref.line}`}</span>
							</span>
							<Show when={!isHealthPathReadOnly(databaseSchemaDirPath()) || !isHealthPathReadOnly(registriesDirPath())}>
								<span class="health-row-acts">
									<Show when={!isHealthPathReadOnly(databaseSchemaDirPath())}>
										<button
											type="button"
											class="link"
											tabindex={-1}
											title={`Create a database schema doc for ${ref.object}`}
											onClick={(e) => (e.stopPropagation(), void createSchemaForUndocRef(ref))}
										>
											Schema doc
										</button>
									</Show>
									<Show when={!isHealthPathReadOnly(registriesDirPath())}>
										<button
											type="button"
											class="link"
											tabindex={-1}
											title={`Add ${ref.object} to registries/database.csv citing ${relativeInWorkspace(ref.path)}`}
											onClick={(e) => (e.stopPropagation(), void addUndocRefToDatabaseCsv(ref))}
										>
											+ CSV
										</button>
									</Show>
								</span>
							</Show>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > 60}>
				<p class="hint">Showing first 60 of {items().length} undocumented SQL table references.</p>
			</Show>
		</>
	);

	const renderCitationRows = (items: () => readonly AuditCitationIssue[]) => (
		<>
			<Rows class="health-rows" role="listbox" label="Drifted code citations">
				<For each={items().slice(0, MAX_HEALTH_ROWS)}>
					{(issue) => (
						<Row
							class="check-row health-row clickable"
							key={`${issue.docPath}:${issue.docLine}:${issue.citation.href}`}
							label={issue.text}
							title={`${issue.text}\nClick or Enter to open ${baseName(issue.docPath)} at line ${issue.docLine}.${!isHealthPathReadOnly(issue.docPath) && (issue.reanchor || issue.kind === "drifted") ? " Menu key has Re-anchor / Refresh excerpt." : ""}`}
							onActivate={() => void openFile(issue.docPath, { reveal: { line: issue.docLine } })}
							onMenu={(at) => void citationMenu(issue, at)}
						>
							<span class={`check-mark ${issue.level}`} aria-hidden="true">
								<Icon name={issue.level === "warn" ? "warning" : "circle-small-filled"} />
							</span>
							<span class="label">{issue.text}</span>
							<Show when={!isHealthPathReadOnly(issue.docPath) && (issue.reanchor || issue.kind === "drifted")}>
								<span class="health-row-acts">
									<Show when={issue.reanchor}>
										<button
											type="button"
											class="link"
											tabindex={-1}
											title={`Update citation to #L${issue.reanchor!.from}-L${issue.reanchor!.to}`}
											onClick={(e) => (e.stopPropagation(), void reanchorIssue(issue))}
										>
											Re-anchor
										</button>
									</Show>
									<Show when={issue.kind === "drifted"}>
										<button
											type="button"
											class="link"
											tabindex={-1}
											title={`Replace quoted snippet with current lines from ${baseName(issue.targetPath)}`}
											onClick={(e) => (e.stopPropagation(), void refreshExcerptIssue(issue))}
										>
											Refresh
										</button>
									</Show>
								</span>
							</Show>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > MAX_HEALTH_ROWS}>
				<p class="hint">Showing first {MAX_HEALTH_ROWS} of {items().length} code citations.</p>
			</Show>
		</>
	);

	const renderOpenTaskRows = (items: () => readonly OpenTaskItem[], showSourceMeta: boolean) => (
		<>
			<Rows class="health-rows" role="listbox" label="Open checklist tasks">
				<For each={items().slice(0, 50)}>
					{(task) => (
						<Row
							class="check-row health-row task-check-row clickable"
							key={`${task.path}:${task.line}:${task.offset}`}
							label={task.text}
							title={`${task.ticket ? `${task.ticket} — ` : ""}${relativeInWorkspace(task.path)}:${task.line}\nEnter opens at line ${task.line}${isHealthPathReadOnly(task.path) ? " (read-only)." : "; Space ticks the box; menu key has both."}`}
							onActivate={() => void openFile(task.path, { reveal: { line: task.line } })}
							onKeep={() => void openFile(task.path, { keep: true, reveal: { line: task.line } })}
							onMenu={(at) => void openTaskMenu(task, at)}
						>
							<button
								type="button"
								class="task-tick-btn"
								tabindex={-1}
								disabled={isHealthPathReadOnly(task.path)}
								title={isHealthPathReadOnly(task.path) ? "Document folder is read-only" : "Mark task done (Space)"}
								aria-label={`Mark done: ${task.text}`}
								onClick={(e) => (e.stopPropagation(), !isHealthPathReadOnly(task.path) && void tickOpenTask(task))}
							>
								<Icon name="circle-outline" />
							</button>
							<span class="label">
								<Show when={showSourceMeta && task.ticket}>
									<strong class="doc-key">{task.ticket}</strong>{" "}
								</Show>
								{task.text}
								<Show when={showSourceMeta && !task.ticket}>
									{" "}
									<span class="meta">({baseName(task.path)})</span>
								</Show>
								<Show when={!showSourceMeta}>
									{" "}
									<span class="meta">L{task.line}</span>
								</Show>
							</span>
						</Row>
					)}
				</For>
			</Rows>
			<Show when={items().length > 50}>
				<p class="hint">Showing first 50 of {items().length} open tasks.</p>
			</Show>
		</>
	);

	/** What the working documents need of this file, and the calls in it that lead nowhere: counted beside its name, for every kind of file. */
	const renderWorkSection = () => (
		<Show when={activeFileView().checks.length > 0}>
			<section class="health-file-sec">
				<div class="health-file-sec-head">
					<h3>
						Work &amp; links <span class="meta">{activeFileView().checks.length}</span>
					</h3>
				</div>
				{renderCheckRows(() => activeFileView().checks)}
			</section>
		</Show>
	);

	const renderFindingsSection = () => (
		<section class="health-file-sec">
			<div class="health-file-sec-head">
				<h3>
					Findings <span class="meta">{activeFileByRule().reduce((n, [, e]) => n + e.count, 0)}</span>
				</h3>
				<Show when={activeFileByRule().length > 0}>
					<button
						type="button"
						class="link health-sec-action"
						onClick={() =>
							setState((s) => {
								s.bottomView = "problems";
								s.settings.layout.bottom = true;
							})
						}
					>
						Open Problems
					</button>
				</Show>
			</div>
			<Show
				when={activeFileByRule().length}
				fallback={
					<p class="hint">
						{serverDown()
							? `${serverDown()} This file is not checked until it runs.`
							: serverSilent()
								? `${serverSilent()} This file is not checked until it answers.`
								: isFiltering()
									? "No matching findings in this file."
									: "No findings in this file."}
					</p>
				}
			>
				<Rows class="health-rows" role="listbox" label="Findings in this file, by rule">
					<For each={activeFileByRule()}>
						{([rule, entry]) => (
							<Row
								class="meter-row compact clickable"
								key={rule}
								label={rule}
								title={`${rule}: ${count(entry.count, "finding")} (${SEVERITY[normalizeSeverity(entry.severity)]!.toLowerCase()}). Click, or press Enter, to see them in Problems.`}
								onActivate={() => showRuleInProblems(rule)}
							>
								<SeverityMark severity={entry.severity} />
								<span class="label">{rule}</span>
								<span class="meta">{entry.count}</span>
							</Row>
						)}
					</For>
				</Rows>
			</Show>
		</section>
	);

	const activeRelativeDir = createMemo(() => {
		const path = activePath();
		if (!path) return "";
		if (!isInsideWorkspace(path)) return "";
		const rel = relativeInWorkspace(path).split("\\").join("/");
		const dir = dirName(rel);
		return dir === "." || dir === rel ? "" : dir;
	});

	const statusIconFor = (tone: "ok" | "warn" | "error" | "note") =>
		tone === "error" ? "error" : tone === "warn" ? "warning" : tone === "note" ? "info" : "check";

	let fileScopeTabEl: HTMLButtonElement | undefined;
	let projectScopeTabEl: HTMLButtonElement | undefined;

	return (
		<div class="panel-body health" data-panel="health" onKeyDown={(e) => filterKey(e, filterBox)}>
			<div class="panel-title">
				<span>Health</span>
				<Menu
					floating
					class={isFiltering() ? "docs-filter-menu on" : "docs-filter-menu"}
					label={isFiltering() ? "Filter Health: a filter is on" : "Filter Health"}
					title={isFiltering() ? "Filter: a filter is on. Filter by text, ticket or warnings" : "Filter by text, ticket or warnings"}
					items={() => [
						filterMenuItem(filterBox, undefined, "Filter by Text…"),
						"separator",
						{ label: "Everything", checked: healthMode() === "all", run: () => setHealthMode("all") },
						...(activeTicketKey() ? [{ label: `Active ticket (${activeTicketKey()})`, checked: healthMode() === "ticket", run: () => setHealthMode("ticket") }] : []),
						{ label: "Warnings only", checked: healthMode() === "warnings", run: () => setHealthMode("warnings") },
						...(isFiltering()
							? [
									"separator" as const,
									{
										label: "Clear Filters",
										run: () => {
											filterBox.clear();
											setHealthMode("all");
										},
									},
								]
							: []),
					]}
				>
					<Icon name={isFiltering() ? "filter-filled" : "filter"} />
				</Menu>
				<Menu
					floating
					label="More Health Actions"
					title="More Health Actions…"
					items={() => [
						{ label: "Style Profile…", run: () => openStyleProfile() },
						{ label: "Copy Health report (Markdown)", run: () => void copyHealthReport() },
						{ label: "Export Traceability Matrix (RTM)…", run: () => void exportRtmFromHealth() },
						...(healthScope() === "project"
							? [
									"separator" as const,
									{ label: "Expand All Sections", run: () => setAllProjectSections(true) },
									{ label: "Collapse All Sections", run: () => setAllProjectSections(false) },
									{ label: "Reset Section Collapse", run: () => setSectionOverrides({}) },
								]
							: []),
					]}
				>
					<Icon name="ellipsis" />
				</Menu>
			</div>
			<Show when={healthScope() === "file" && activePath() ? isHealthPathReadOnly(activePath()!) : isPrimaryReadOnly()}>
				<ReadOnlyLine what="folder" off="The checks go on. Quick fixes and repairs of documents are off." />
			</Show>

			{/* Top-level scope split: active document vs workspace-wide project governance */}
			<div
				class="health-tabs"
				role="tablist"
				aria-label="Health scope"
				onKeyDown={(e) =>
					handleTablistKeyDown(
						e,
						["file", "project"] as const,
						healthScope(),
						chooseScope,
						(next) => (next === "file" ? fileScopeTabEl : projectScopeTabEl)?.focus(),
					)
				}
			>
				<button
					ref={fileScopeTabEl}
					type="button"
					role="tab"
					data-health-tab="file"
					class={healthScope() === "file" ? "health-tab active" : "health-tab"}
					aria-selected={healthScope() === "file" ? "true" : "false"}
					title={activePath() ? `Health for ${baseName(activePath()!)}` : "Active file health"}
					onClick={() => chooseScope("file")}
				>
					<span class="health-tab-label">Current File</span>
					<Show when={activePath()}>
						<Show
							when={activeFileRaw().badgeCount > 0}
							fallback={
								<span class="health-tab-ok" aria-label="Healthy">
									<Icon name="check" />
								</span>
							}
						>
							<span class={`health-tab-badge ${activeFileRaw().tone}`}>{activeFileRaw().badgeCount}</span>
						</Show>
					</Show>
				</button>
				<button
					ref={projectScopeTabEl}
					type="button"
					role="tab"
					data-health-tab="project"
					class={healthScope() === "project" ? "health-tab active" : "health-tab"}
					aria-selected={healthScope() === "project" ? "true" : "false"}
					title="Workspace-wide project health, docs, schema drift, and open tasks"
					onClick={() => chooseScope("project")}
				>
					<span class="health-tab-label">Project</span>
					<Show
						when={projectSummary().warnings > 0}
						fallback={
							<Show
								when={projectSummary().attention > 0}
								fallback={
									<span class="health-tab-ok" aria-label="All project checks clear">
										<Icon name="check" />
									</span>
								}
							>
								<span class="health-tab-badge note">{projectSummary().attention}</span>
							</Show>
						}
					>
						<span class="health-tab-badge warn">{projectSummary().warnings}</span>
					</Show>
				</button>
			</div>

			<Show when={filterBox.shown() || healthMode() !== "all"}>
				{/* Out of sight until the filter menu or Ctrl+F asks for it; a filter by kind is shown as a chip that clears it (ADR 0050). */}
				<div class="health-filter-bar">
					<FilterBox
						toggle={filterBox}
						label="Filter Health findings, tasks, citations, and attachments"
						placeholder="Filter health"
						value={healthQuery()}
						onInput={setHealthQuery}
						onKeyDown={(e) => e.key === "ArrowDown" && focusRowsBelow(e.currentTarget) && e.preventDefault()}
						onDismiss={(box) => focusRowsOrPanelFallback(box, ".health", [".health-scroll", ".health-tab.active", ".health"])}
					/>
					<Show when={healthMode() !== "all"}>
						<div class="docs-filter-chips" role="group" aria-label="Filters that are on">
							<button
								type="button"
								class="docs-tag-active"
								title={healthMode() === "ticket" ? `Showing only Health items for ${activeTicketKey()} and its linked work. Click to show all.` : "Showing only warning-level checks and citations. Click to show all."}
								onClick={() => setHealthMode("all")}
							>
								<span>{healthMode() === "ticket" ? `Ticket ${activeTicketKey()}` : "Warnings"}</span>
								<Icon name="close" />
							</button>
						</div>
					</Show>
				</div>
			</Show>

			<div class="health-scroll" tabindex={-1}>
				{/* ==================== ACTIVE DOCUMENT SCOPE ==================== */}
				<Show when={healthScope() === "file"}>
					<Show
						when={activePath()}
						fallback={
							<div class="health-clean">
								<Icon name="file" />
								<div class="health-clean-copy">
									<strong>No file is open</strong>
									<p>Open an SSL script, Markdown document, SQL file, or registry to inspect its health.</p>
									<button type="button" class="link" onClick={() => chooseScope("project")}>
										View Project Health
									</button>
								</div>
							</div>
						}
					>
						{(path) => (
							<>
								<div class="health-file-head" title={path()}>
									<FileMark name={baseName(path())} />
									<div class="health-file-id">
										<span class="health-file-name">{baseName(path())}</span>
										<Show when={activeRelativeDir()}>
											<span class="health-file-dir">{activeRelativeDir()}</span>
										</Show>
									</div>
									<span class={`health-status-pill ${activeFileRaw().tone}`}>
										<Icon name={statusIconFor(activeFileRaw().tone)} />
										<span>{activeFileRaw().statusLabel}</span>
									</span>
								</div>

								{/* SSL script: house limits, findings by rule, longest procedures, incoming citations */}
								<Show when={activeFileView().kind === "ssl" && size()}>
									{renderWorkSection()}
									<section class="health-file-sec">
										<div class="health-file-sec-head">
											<h3 title="The house limits for one script (program decision 0006)">Size limits</h3>
											<IconButton label="Style profile" title="Open the style profile" icon="gear" onClick={() => openStyleProfile()} />
										</div>
										<Meter label="Bytes" value={size()?.bytes ?? 0} limit={limits().bytes} unit="KB" />
										<Meter label="Code lines" value={size()?.codeLines ?? 0} limit={limits().codeLines} />
										<Meter
											label="Banner changes"
											title="Modification entries in the file's banner, against the house limit (program decision 0006). These are not the snapshots in Local history."
											value={size()?.historyEntries ?? 0}
											limit={limits().historyEntries}
											near={1}
										/>
									</section>

									{renderFindingsSection()}

									<Section
										title="Procedures"
										badge={activeFileProcs().length}
										open={procsOpen()}
										onToggle={() => setProcsOpen((v) => !v)}
									>
										<Show
											when={activeFileProcs().length > 0}
											fallback={<p class="hint">{healthQuery().trim() ? "No matching procedures." : "No procedures in this file."}</p>}
										>
											<Show when={activeFileProcs().length > LONGEST}>
												<p class="hint">The {LONGEST} longest:</p>
											</Show>
											<Rows class="health-rows" role="listbox" label="The longest procedures">
												<For each={activeFileProcs().slice(0, LONGEST)}>
													{(p) => (
														<Row
															class="meter-row sized clickable"
															key={`${p.name}:${p.line}`}
															label={`${p.name}, ${count(p.lines, "line")}`}
															title={`${p.name}: ${count(p.lines, "line")}. Click it, or press Enter on it, to go to it.`}
															onActivate={() => activePath() && void openFile(activePath()!, { reveal: { line: p.line } })}
														>
															<span class="label">{p.name}</span>
															<span class="meta">{count(p.lines, "line")}</span>
															<span class="bar" aria-hidden="true">
																<span class="fill plain" style={{ width: share(p.lines) }} />
															</span>
														</Row>
													)}
												</For>
											</Rows>
										</Show>
									</Section>

									<Show when={activeFileView().citations.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3 title="Markdown #L citations pointing at this script that drifted or went out of range">
													Citations to this script <span class="meta">{activeFileView().citations.length}</span>
												</h3>
												<Show when={activeFileView().citations.some((c) => Boolean(c.reanchor) && !isHealthPathReadOnly(c.docPath))}>
													<button type="button" class="link health-sec-action" onClick={() => void reanchorAll(activeFileView().citations)}>
														Re-anchor all
													</button>
												</Show>
											</div>
											{renderCitationRows(() => activeFileView().citations)}
										</section>
									</Show>
								</Show>

								{/* Markdown document: scoped work/link checks, doc checks, drift, citations, open tasks */}
								<Show when={activeFileView().kind === "markdown"}>
									<Show when={activeFileView().schemaDrift.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Schema drift <span class="meta">{activeFileView().schemaDrift.length}</span>
												</h3>
											</div>
											{renderDriftRows(() => activeFileView().schemaDrift)}
										</section>
									</Show>

									{renderWorkSection()}

									<Show when={activeFileView().citations.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Code citations <span class="meta">{activeFileView().citations.length}</span>
												</h3>
												<Show when={activeFileView().citations.some((c) => Boolean(c.reanchor) && !isHealthPathReadOnly(c.docPath))}>
													<button type="button" class="link health-sec-action" onClick={() => void reanchorAll(activeFileView().citations)}>
														Re-anchor all
													</button>
												</Show>
											</div>
											{renderCitationRows(() => activeFileView().citations)}
										</section>
									</Show>

									<Show when={activeFileView().docIssues.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Document checks <span class="meta">{activeFileView().docIssues.length}</span>
												</h3>
											</div>
											{renderDocIssueRows(() => activeFileView().docIssues, false)}
										</section>
									</Show>

									<Show when={activeFileView().openTasks.length > 0}>
										<section class="health-file-sec" ref={bindTaskSpace(() => activeFileView().openTasks)}>
											<div class="health-file-sec-head">
												<h3>
													Open tasks <span class="meta">{activeFileView().openTasks.length}</span>
												</h3>
											</div>
											{renderOpenTaskRows(() => activeFileView().openTasks, false)}
										</section>
									</Show>

									<Show when={activeFileByRule().length > 0}>{renderFindingsSection()}</Show>

									<Show
										when={
											activeFileView().schemaDrift.length === 0 &&
											activeFileView().checks.length === 0 &&
											activeFileView().citations.length === 0 &&
											activeFileView().docIssues.length === 0 &&
											activeFileView().openTasks.length === 0 &&
											activeFileByRule().length === 0
										}
									>
										<div class="health-clean ok">
											<Icon name="pass" />
											<div class="health-clean-copy">
												<strong>{isFiltering() ? "No matching issues in this document" : "All checks passing"}</strong>
												<p>
													{isFiltering()
														? "Try clearing the active filter to see all health checks."
														: "Links, anchors, tables, citations, and tasks in this document look good."}
												</p>
												<Show
													when={isFiltering()}
													fallback={
														<Show when={projectSummary().attention > 0}>
															<button type="button" class="link" onClick={() => chooseScope("project")}>
																View Project Health ({projectSummary().warnings > 0 ? count(projectSummary().warnings, "warning") : count(projectSummary().attention, "item")})
															</button>
														</Show>
													}
												>
													<button type="button" class="link" data-clears-filter="" onClick={clearHealthFilters}>
														Clear filter
													</button>
												</Show>
											</div>
										</div>
									</Show>
								</Show>

								{/* SQL / .ds file: schema drift, undocumented tables queried here, findings & citations */}
								<Show when={activeFileView().kind === "sql"}>
									{renderWorkSection()}
									<Show when={activeFileView().schemaDrift.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Schema drift <span class="meta">{activeFileView().schemaDrift.length}</span>
												</h3>
											</div>
											{renderDriftRows(() => activeFileView().schemaDrift)}
										</section>
									</Show>

									<Show when={activeFileView().undocRefs.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Undocumented tables <span class="meta">{activeFileView().undocRefs.length}</span>
												</h3>
											</div>
											{renderUndocRows(() => activeFileView().undocRefs, false)}
										</section>
									</Show>

									<Show when={activeFileByRule().length > 0}>{renderFindingsSection()}</Show>

									<Show when={activeFileView().citations.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Citations <span class="meta">{activeFileView().citations.length}</span>
												</h3>
											</div>
											{renderCitationRows(() => activeFileView().citations)}
										</section>
									</Show>

									<Show
										when={
											activeFileView().schemaDrift.length === 0 &&
											activeFileView().undocRefs.length === 0 &&
											activeFileView().checks.length === 0 &&
											activeFileByRule().length === 0 &&
											activeFileView().citations.length === 0
										}
									>
										<div class="health-clean ok">
											<Icon name="pass" />
											<div class="health-clean-copy">
												<strong>{isFiltering() ? "No matching issues in this file" : "No schema drift or undocumented tables"}</strong>
												<p>
													{isFiltering()
														? "Try clearing the active filter to see all health checks."
														: "All tables queried in this file match your documented schema."}
												</p>
												<Show when={isFiltering()}>
													<button type="button" class="link" data-clears-filter="" onClick={clearHealthFilters}>
														Clear filter
													</button>
												</Show>
											</div>
										</div>
									</Show>
								</Show>

								{/* CSV / TSV Registry */}
								<Show when={activeFileView().kind === "registry"}>
									<Show when={activeRegistry()}>
										{(reg) => (
											<section class="health-file-sec">
												<div class="health-file-sec-head">
													<h3>Registry progress</h3>
												</div>
												<div class="meter-row">
													<span>{reg().title}</span>
													<span class="meta">{reg().counted ? `${reg().done} of ${reg().total} done` : count(reg().total, "row")}</span>
													<Show when={reg().counted}>
														<div class="bar">
															<div class="fill" style={{ width: `${reg().total ? Math.round((reg().done / reg().total) * 100) : 0}%` }} />
														</div>
													</Show>
												</div>
												<Show when={reg().left.length > 0}>
													<p class="hint">Remaining: {reg().left.join(", ")}</p>
												</Show>
											</section>
										)}
									</Show>

									<Show when={activeFileView().checks.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Table checks <span class="meta">{activeFileView().checks.length}</span>
												</h3>
											</div>
											{renderCheckRows(() => activeFileView().checks)}
										</section>
									</Show>

									<Show when={activeFileByRule().length > 0}>{renderFindingsSection()}</Show>

									<Show when={!activeRegistry() && activeFileView().checks.length === 0 && activeFileByRule().length === 0}>
										<div class="health-clean ok">
											<Icon name="pass" />
											<div class="health-clean-copy">
												<strong>{isFiltering() ? "No matching issues in this table" : "Table reads cleanly"}</strong>
												<p>
													{isFiltering()
														? "Try clearing the active filter to see all table checks."
														: "No formatting or parsing issues detected in this file."}
												</p>
												<Show when={isFiltering()}>
													<button type="button" class="link" data-clears-filter="" onClick={clearHealthFilters}>
														Clear filter
													</button>
												</Show>
											</div>
										</div>
									</Show>
								</Show>

								{/* Other file types (or SSL before size loads) */}
								<Show when={activeFileView().kind === "other" || (activeFileView().kind === "ssl" && !size())}>
									{renderWorkSection()}
									<Show when={activeFileByRule().length > 0}>{renderFindingsSection()}</Show>
									<Show when={activeFileView().citations.length > 0}>
										<section class="health-file-sec">
											<div class="health-file-sec-head">
												<h3>
													Code citations <span class="meta">{activeFileView().citations.length}</span>
												</h3>
											</div>
											{renderCitationRows(() => activeFileView().citations)}
										</section>
									</Show>
									<Show when={activeFileByRule().length === 0 && activeFileView().citations.length === 0 && activeFileView().checks.length === 0}>
										<div class="health-clean ok">
											<Icon name="pass" />
											<div class="health-clean-copy">
												<strong>{isFiltering() ? "No matching findings in this file" : "No findings in this file"}</strong>
												<p>
													{isFiltering()
														? "Try clearing the active filter to see all findings."
														: "Switch to Project to review workspace-wide docs, schema drift, and open tasks."}
												</p>
												<Show
													when={isFiltering()}
													fallback={
														<button type="button" class="link" onClick={() => chooseScope("project")}>
															View Project Health
														</button>
													}
												>
													<button type="button" class="link" data-clears-filter="" onClick={clearHealthFilters}>
														Clear filter
													</button>
												</Show>
											</div>
										</div>
									</Show>
								</Show>
							</>
						)}
					</Show>
				</Show>

				{/* ==================== PROJECT-WIDE SCOPE ==================== */}
				<Show when={healthScope() === "project"}>
					{/* Calm triage overview strip */}
					<div class="health-overview" role="region" aria-label="Project health summary">
						<Show
							when={!projectSummary().clean}
							fallback={
								<div class="health-overview-ok">
									<Icon name="pass" />
									<span>All project checks are clear</span>
								</div>
							}
						>
							<Show
								when={projectSummary().warnings > 0 || healthMode() === "warnings"}
								fallback={
									<span class="health-stat-pill ok" title="No warning-level issues across the project">
										<Icon name="check" />
										<span>0 warnings</span>
									</span>
								}
							>
								<button
									type="button"
									class={`health-stat-pill warn${healthMode() === "warnings" ? " active" : ""}`}
									title={healthMode() === "warnings" ? "Click to show all items" : "Filter to warnings only"}
									onClick={() => setHealthMode((m) => (m === "warnings" ? "all" : "warnings"))}
								>
									<Icon name="warning" />
									<span>{count(projectSummary().warnings, "warning")}</span>
								</button>
							</Show>
							<Show when={projectSummary().tasks > 0}>
								<button
									type="button"
									class="health-stat-pill muted"
									title="Expand Open tasks"
									onClick={() => {
										if (healthMode() === "warnings") setHealthMode("all");
										setSectionOverrides((prev) => ({ ...prev, tasks: true }));
									}}
								>
									<Icon name="checklist" />
									<span>{count(projectSummary().tasks, "task")}</span>
								</button>
							</Show>
							<Show when={projectSummary().notes > 0}>
								<span class="health-stat-pill muted" title="Informational notes, undocumented SQL references, and unused attachments">
									<Icon name="info" />
									<span>{count(projectSummary().notes, "note")}</span>
								</span>
							</Show>
						</Show>
					</div>

					{/* 1. Critical scan truncation */}
					<Show when={filteredTruncated().length > 0}>
						<Section
							id="truncated"
							title="Truncated doc folders"
							badge={filteredTruncated().length}
							badgeTone="warn"
							open={secOpen("truncated")}
							onToggle={() => toggleSec("truncated")}
						>
							<Rows class="health-rows" role="listbox" label="Truncated documentation folders">
								<For each={filteredTruncated()}>
									{(item) => (
										<Row
											class="check-row health-row"
											key={`trunc:${item.folder}`}
											label={`${item.folder} reached ${item.limit} files`}
											title={`Folder ${item.folder}/ has more than ${item.limit} files. Only the first ${item.limit} files are indexed.`}
										>
											<span class="check-mark warn" aria-hidden="true">
												<Icon name="warning" />
											</span>
											<span class="label">
												Folder <code>{item.folder}/</code> reached the {item.limit}-file scan limit; additional files were not indexed.
											</span>
										</Row>
									)}
								</For>
							</Rows>
						</Section>
					</Show>

					{/* 2. Schema drift */}
					<Show when={filteredSchemaDrift().length > 0}>
						<Section
							id="drift"
							title="Schema drift"
							tooltip="Schema Markdown documents whose column tables differ from their source SQL DDL"
							badge={filteredSchemaDrift().length}
							badgeTone="warn"
							open={secOpen("drift")}
							onToggle={() => toggleSec("drift")}
						>
							{renderDriftRows(filteredSchemaDrift)}
						</Section>
					</Show>

					{/* 3. Work & links */}
					<Show when={hasWork() && (!isFiltering() || filteredChecks().length > 0)}>
						<Section
							id="work"
							title="Work"
							tooltip="The tickets, specs, knowledge base and registries under the docs folder: what is out of date, not written, or named and not there"
							badge={checksSummary(filteredChecks()) || (isFiltering() ? "0" : "ok")}
							badgeTone={filteredChecks().some((c) => c.level === "warn") ? "warn" : filteredChecks().length === 0 && !isFiltering() ? "ok" : "muted"}
							open={secOpen("work")}
							onToggle={() => toggleSec("work")}
							action={
								<Show when={!isPrimaryReadOnly() && bulkMends().checks >= 2}>
									<button
										type="button"
										class="link health-sec-action"
										title={`Mend broken links across ${count(mendableDocCount(), "document")}`}
										onClick={() => void mendAllBrokenLinks()}
									>
										Mend all
									</button>
								</Show>
							}
						>
							<Show
								when={filteredChecks().length}
								fallback={
									<p class="hint">
										{isFiltering()
											? "No matching work checks."
											: "Every catalog says what its folder holds, every registry reads as a table, and nothing is named that is not there."}
									</p>
								}
							>
								{renderCheckRows(filteredChecks)}
							</Show>
						</Section>
					</Show>

					{/* 4. Code citations */}
					<Show when={filteredCitations().length > 0}>
						<Section
							id="citations"
							title="Code citations"
							tooltip="Markdown #L10-L20 code citations whose line numbers drifted or went out of range"
							badge={filteredCitations().length}
							badgeTone={filteredCitations().some((c) => c.level === "warn") ? "warn" : "muted"}
							open={secOpen("citations")}
							onToggle={() => toggleSec("citations")}
							action={
								<Show when={!isPrimaryReadOnly() && reanchorableCitations().length > 0}>
									<button
										type="button"
										class="link health-sec-action"
										title={`Re-anchor all ${reanchorableCitations().length} shifted code citations`}
										onClick={() => void reanchorAll()}
									>
										Re-anchor all
									</button>
								</Show>
							}
						>
							{renderCitationRows(filteredCitations)}
						</Section>
					</Show>

					{/* 5. Document checks (collapsed by default when info-only) */}
					<Show when={filteredDocIssues().length > 0}>
						<Section
							id="docIssues"
							title="Document checks"
							tooltip="Workspace-wide Markdown checks: broken #heading anchors, malformed YAML frontmatter, and ADR 0008 table readability"
							badge={filteredDocIssues().length}
							badgeTone={filteredDocIssues().some((i) => i.level === "warn") ? "warn" : "muted"}
							open={secOpen("docIssues")}
							onToggle={() => toggleSec("docIssues")}
						>
							{renderDocIssueRows(filteredDocIssues, true)}
						</Section>
					</Show>

					{/* 6. Open tasks (collapsed by default) */}
					<Show when={filteredOpenTasks().length > 0}>
						<Section
							id="tasks"
							title="Open tasks"
							tooltip="Unchecked - [ ] tasks across active tickets, specs, and project notes"
							badge={filteredOpenTasks().length}
							open={secOpen("tasks")}
							onToggle={() => toggleSec("tasks")}
							ref={bindTaskSpace(filteredOpenTasks)}
						>
							{renderOpenTaskRows(filteredOpenTasks, true)}
						</Section>
					</Show>

					{/* 7. Undocumented SQL / .ds tables (collapsed by default) */}
					<Show when={filteredUndocRefs().length > 0}>
						<Section
							id="undoc"
							title="Undocumented SQL tables"
							tooltip="Tables queried in .sql and .ds files that are not documented in schema/ or database.csv"
							badge={filteredUndocRefs().length}
							open={secOpen("undoc")}
							onToggle={() => toggleSec("undoc")}
						>
							{renderUndocRows(filteredUndocRefs, true)}
						</Section>
					</Show>

					{/* 8. Unused attachments (collapsed by default) */}
					<Show when={filteredOrphans().length > 0}>
						<Section
							id="orphans"
							title="Unused attachments"
							tooltip="Images in attachments folders not referenced by any Markdown document"
							badge={filteredOrphans().length}
							open={secOpen("orphans")}
							onToggle={() => toggleSec("orphans")}
							action={
								<Show when={filteredOrphans().some((p) => !isHealthPathReadOnly(p))}>
									<button
										type="button"
										class="link health-sec-action"
										title={`Move all ${filteredOrphans().filter((p) => !isHealthPathReadOnly(p)).length} writable unused attachments to ${OS.theBin}`}
										onClick={() => void trashAllOrphans()}
									>
										{OS.binVerb} all…
									</button>
								</Show>
							}
						>
							<Rows class="health-rows" role="listbox" label="Unused attachment images">
								<For each={filteredOrphans().slice(0, MAX_HEALTH_ROWS)}>
									{(imgPath) => (
										<Row
											class="check-row health-row clickable"
											key={imgPath}
											label={baseName(imgPath)}
											title={`Unused attachment ${relativeInWorkspace(imgPath)}. Click to preview${isHealthPathReadOnly(imgPath) ? "." : `; Delete moves to ${OS.bin}.`}`}
											onActivate={() => void openFile(imgPath)}
											onMenu={(at) => void orphanMenu(imgPath, at)}
											onKey={(e) => {
												if (isHealthPathReadOnly(imgPath) || e.key !== "Delete") return false;
												void trashOrphanAttachment(imgPath);
												return true;
											}}
										>
											<span class="check-mark note" aria-hidden="true">
												<Icon name="file-media" />
											</span>
											<span class="label">{baseName(imgPath)}</span>
											<Show when={!isHealthPathReadOnly(imgPath)}>
												<span class="health-row-acts">
													<button
														type="button"
														class="link"
														tabindex={-1}
														title={`Move ${baseName(imgPath)} to ${OS.bin} (Delete)`}
														onClick={(e) => (e.stopPropagation(), void trashOrphanAttachment(imgPath))}
													>
														{OS.binVerb}
													</button>
												</span>
											</Show>
										</Row>
									)}
								</For>
							</Rows>
							<Show when={filteredOrphans().length > MAX_HEALTH_ROWS}>
								<p class="hint">Showing first {MAX_HEALTH_ROWS} of {filteredOrphans().length} unused attachments.</p>
							</Show>
						</Section>
					</Show>

					{/* 9. Registries */}
					<Show when={filteredRegistries().length > 0}>
						<Section
							id="registries"
							title="Registries"
							tooltip="Each registry under the docs folder, with how many of its rows are done"
							badge={filteredRegistries().length}
							open={secOpen("registries")}
							onToggle={() => toggleSec("registries")}
						>
							<Rows class="health-rows" role="listbox" label="How far each registry has come">
								<For each={filteredRegistries()}>
									{(r) => (
										<Row
											class="meter-row sized clickable"
											key={r.file.path}
											label={r.title}
											title={r.counted ? `${r.title}: ${r.done} of ${r.total} done.${r.left.length ? ` Left: ${r.left.join(", ")}.` : ""} Click it, or press Enter on it, to open it.` : `${r.title}: ${count(r.total, "row")}. It has no status column, so how far it is cannot be told.`}
											onActivate={() => void openFile(r.file.path)}
										>
											<span class="label">{r.title}</span>
											<span class="meta">{r.counted ? `${r.done} of ${r.total}` : count(r.total, "row")}</span>
											<Show when={r.counted}>
												<span class="bar" aria-hidden="true">
													<span class="fill" style={{ display: "block", width: `${r.total ? Math.round((r.done / r.total) * 100) : 0}%` }} />
												</span>
											</Show>
										</Row>
									)}
								</For>
							</Rows>
						</Section>
					</Show>

					{/* 10. Project setup files (auto-open when any missing/template, collapsed when all written) */}
					<Show when={filteredProjectFiles().length > 0}>
						<Section
							id="project"
							title="Project"
							tooltip="Project setup files (project.toml, README, AGENTS, STATE)"
							badge={
								countProjectFileAttention(filteredProjectFiles()) > 0
									? `${countProjectFileAttention(filteredProjectFiles())} to set up`
									: `${filteredProjectFiles().length}/${filteredProjectFiles().length}`
							}
							badgeTone={countProjectFileAttention(filteredProjectFiles()) > 0 ? "warn" : "ok"}
							open={secOpen("projectFiles")}
							onToggle={() => toggleSec("projectFiles")}
						>
							<Rows class="health-rows" role="listbox" label="The project's files">
								<For each={filteredProjectFiles()}>
									{(file) => {
										const info = projectDocLabel(file);
										const label = info?.label ?? file.name;
										const pathReadOnly = () => isHealthPathReadOnly(file.path);
										const lockedMissing = () => !canActivateProjectFile(file, pathReadOnly());
										return (
											<Row
												class={lockedMissing() ? "meter-row compact" : "meter-row compact clickable"}
												key={file.name}
												title={
													file.exists
														? `${label} (${file.name}): ${formatProjectFileState(file)}. ${file.path}`
														: lockedMissing()
															? `${label} (${file.name}) is missing. ${isPrimaryReadOnly() ? "Primary folder is read-only." : "Target folder is read-only."}`
															: `${label} (${file.name}) is missing. Click it, or press Enter on it, to create it.`
												}
												onActivate={() => {
													if (file.exists) void openFile(file.path);
													else if (!pathReadOnly()) void setUpProject();
												}}
											>
												<span class="health-project-label">
													<span>{label}</span>
													<Show when={info?.fileMeta}>
														<span class="project-file-meta">{info!.fileMeta}</span>
													</Show>
												</span>
												<Show
													when={file.exists && !file.untouched}
													fallback={
														<span class="meta warn">
															<Icon name="warning" /> {file.exists ? "template" : "missing"}
														</span>
													}
												>
													<span class="meta">
														<Icon name="check" />
														<span class="visually-hidden">written</span>
													</span>
												</Show>
											</Row>
										);
									}}
								</For>
							</Rows>
						</Section>
					</Show>

					<Show
						when={
							isFiltering() &&
							filteredTruncated().length === 0 &&
							filteredSchemaDrift().length === 0 &&
							filteredChecks().length === 0 &&
							filteredCitations().length === 0 &&
							filteredDocIssues().length === 0 &&
							filteredOpenTasks().length === 0 &&
							filteredUndocRefs().length === 0 &&
							filteredOrphans().length === 0 &&
							filteredRegistries().length === 0 &&
							filteredProjectFiles().length === 0
						}
					>
						<div class="health-clean">
							<Icon name="filter" />
							<div class="health-clean-copy">
								<strong>No matching project items</strong>
								<p>No warnings, tasks, registries, or project files match the active filter.</p>
								<button type="button" class="link" data-clears-filter="" onClick={clearHealthFilters}>
									Clear filter
								</button>
							</div>
						</div>
					</Show>
				</Show>
			</div>
		</div>
	);
}
