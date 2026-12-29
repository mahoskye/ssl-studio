// The project's documents in one place: README.md and AGENTS.md first,
// whether or not they exist yet, then the Markdown in the docs folder and the
// plans. Which folders those are comes from .ssl-studio/project.toml.
import { OS } from "../../shared/osWords";
import { Icon } from "../Icon";
import { DocMark, FileMark } from "../FileMark";
import { createAsyncQuery } from "../asyncQuery";
import { modalOpen } from "../modal";
import { createContext, createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, useContext } from "solid-js";
import type { DocFile } from "../../shared/protocol";
import { allReleases, isForRelease } from "../../shared/releases";
import { backend } from "../backend";
import { ask, choose, quickPick, type QuickPickOption } from "../dialogs";
import { localDay } from "../../shared/dates";
import { docChecks, type DocCheck } from "../../shared/docChecks";
import { aggregateDocIssues, applyMultiSelectClick, hasAnyDocIssue, type DocIssueSummary } from "../../shared/docSelection";
import { addToFrontMatterList, frontMatter, frontMatterRefusal, one, withFrontMatter } from "../../shared/frontMatter";
import { CATALOG_AREAS, DOC_FOLDERS, docMatches, homeOfDecisions, homeOfRegistries, isActiveWorkDoc, isBlocked, isCatalog, KNOWLEDGE, plainDocs, progress, progressShort, projectDocLabel, registryTitle, rowTally, SCHEMAS, STATE_FILE, toneOf } from "../../shared/projectDocs";
import { normalizeTag, tagSearchPattern, workspaceTags } from "../../shared/tags";
import { descendantTickets, ticketWork } from "../../shared/workContext";
import { docs, docsError, docsLoading, newDoc, newDocIn, newFolderIn, setUpProject, statusesFor } from "../project";
import {
	archiveTicket,
	cloneTicket,
	closeoutTicket,
	createTicketFolder,
	exportDeploymentManifest,
	exportDocAs,
	exportReleaseBundle,
	exportRtm,
	exportTicketPacket,
	followRename,
	generateSchemaDocFromSql,
	generateSqlFromSchemaDoc,
	generateTestExecutionProtocol,
	importLegacyDoc,
	importTickets,
	isArchivedTicket,
	canExportDocx,
	linkSchemaDocToSql,
	newKnowledge,
	newRegistry,
	newSchema,
	newSpec,
	newState,
	newTicket,
	newTicketFile,
	onboardBrownfieldWorkspace,
	openReleaseReadiness,
	promoteQuestionToDecision,
	recordDocApproval,
	renameTicket,
	setStatus,
	splitTicketSubticket,
	staleCatalogSummaryAsync,
	startFolderCatalogs,
	trashTicket,
	unarchiveTicket,
	updateCatalogs,
	updateManifest,
	whyNotRead,
} from "../projectDocs";
import { codeExcludeGlob, searchFor } from "./Search";
import { manageTemplates, newNoteFromTemplate, templatesFolderPath } from "../templater";
import { folderParts, folderSaid, IMPORT_TICKETS, kindOf, NEW_DOCUMENT, NEW_FOLDER, NEW_PLAN, NEW_REGISTRY, NEW_SPEC, NEW_TICKET, newOfKind, notMarkdown, plainSection, schemaFolderOf, schemaOf, sectionFolder, sectionMenuEntries, SHOW_FOLDER, type DocSection } from "../../shared/docSections";
import { baseName, dirName, isInside, joinPath, relativeTo } from "../../shared/paths";
import { schemaList, schemaRowTitle } from "../../shared/schemaList";
import { isArchivedTicket as isArchivedTicketPath, shownRows, workList, type WorkSort } from "../../shared/workList";
import { activePath, applyText, canonical, documents, fileRenamed, historyChanged, isPathReadOnly, isPrimaryReadOnly, isWorkspaceSettingsReadOnly, notify, onWorkspaceFullReset, openFile, openToSide, save, saveSetting, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import { gitStatus } from "../git";
import { docAuditData, refreshDocAudit } from "../docAudit";
import { changeLetter } from "../../shared/gitStatus";
import { recall, remember } from "../graph/canvas";
import { focusRowsBelow, FoldAll, IconButton, isFolded, ReadOnlyLine, Row, RowGroup, Rows, setFold, type Point } from "./Rows";
import { chooseFromMenu, type RowMenuEntry, rowMenuOpen } from "./RowMenu";
import { Menu, type MenuItem } from "../Menu";
import { FilterBox, filterKey, filterMenuItem, filterToggle } from "../FilterBox";

type DocsPanelContextValue = {
	has: (path: string) => boolean;
	count: () => number;
	handleClick: (file: DocFile, e: MouseEvent) => boolean;
	clear: () => void;
	issuesOf: (path: string) => DocIssueSummary | undefined;
	openBulkMenu: (at: Point) => Promise<void>;
};

const DocsPanelContext = createContext<DocsPanelContextValue>({
	has: () => false,
	count: () => 0,
	handleClick: () => false,
	clear: () => {},
	issuesOf: () => undefined,
	openBulkMenu: async () => {},
});

/**
 * Whether a document can be one of several changed at once (status, tag, release, governance, archive): a Markdown
 * document that is there and is not a catalog. The project's own files (README.md, AGENTS.md, STATE.md) are not:
 * front matter written into a README is hardly ever meant, and "Select all visible" took them with everything
 * else. They are changed one at a time, from their own row or in the Inspector.
 */
export const isBulkSelectable = (file: DocFile) => file.exists && file.group !== "project" && !isCatalog(file) && /\.(md|markdown)$/i.test(file.name);

/**
 * The documents that can be selected and have a row drawn now, in the order their rows are drawn. `drawnRows` are
 * the keys of the rows on the page: a document inside a folded list, under a folded ticket or behind "Show the
 * finished" has none. "Select all visible" took every document the filter let through, drawn or not: with every
 * list folded it said "26 selected" over an empty panel, and the next bulk change was written to all of them.
 */
export function drawnSelectable(selectable: readonly string[], drawnRows: readonly string[]): string[] {
	const can = new Set(selectable);
	return [...new Set(drawnRows)].filter((key) => can.has(key));
}

/** What the bar over a selection says of it: how many documents, and how many of those have no row drawn now. */
export const selectionSaid = (selected: number, notShown: number) => (notShown ? `${selected} selected, ${notShown} of them not shown` : `${selected} selected`);

/** Said where documents are selected to be changed together: which are left out, and how they are changed. */
const NOT_IN_BULK = "The project's own files (README.md, AGENTS.md, STATE.md) are never selected: they are changed one at a time.";

/**
 * Changes one document's front matter; true when the document changed, false when it already read that way. A
 * change the writer refuses (null) is raised, for the caller's own notice to name the document: it was once passed
 * over like a value already set, and a selection was told it "already had" a status that one of its documents
 * did not take. A document that cannot be read is raised the same way, with why: it was passed over like the
 * refusal once was, and counted among those that "already had" the value.
 */
/** True when a document file or target docs folder cannot be modified (Primary RO or nested RO folder; C2-D9). */
export function isDocTargetReadOnly(targetPath?: string): boolean {
	return isPrimaryReadOnly() || Boolean(targetPath && isPathReadOnly(targetPath));
}

const sameWorkspace = (startRoot: string | undefined, startKey: string | null, startEpoch: number) =>
	Boolean(
		startRoot &&
			state.workspace?.root === startRoot &&
			workspaceKey(state.workspace) === startKey &&
			workspaceResetEpoch() === startEpoch,
	);

/** True when at least one out-of-sync or missing catalog lives inside a writable folder (C2-N2). */
export function canUpdateCatalogIssues(issues: readonly DocCheck[]): boolean {
	return issues.some((issue) => !isDocTargetReadOnly(issue.path));
}

/** True when at least one done ticket AND the tickets archive folder are writable (C2-D4). */
export function hasArchivableDoneTickets(allDocs: readonly DocFile[]): boolean {
	const root = state.workspace?.root;
	const project = state.project;
	if (!root || !project || isPrimaryReadOnly()) return false;
	const ticketsRoot = joinPath(root, ...folderParts(project.docs ?? "docs"), DOC_FOLDERS.tickets);
	const ticketArchiveDir = joinPath(ticketsRoot, "archive");
	if (isDocTargetReadOnly(ticketsRoot) || isDocTargetReadOnly(ticketArchiveDir)) return false;
	return allDocs.some(
		(d) =>
			d.exists &&
			d.group === "tickets" &&
			!isCatalog(d) &&
			!isArchivedTicket(d) &&
			!isArchivedTicketPath(d) &&
			toneOf(d.status) === "done" &&
			!isDocTargetReadOnly(d.path) &&
			(!d.ticketFolder || !isDocTargetReadOnly(d.ticketFolder)),
	);
}

/** Counts selected documents whose source, companion ticketFolder, AND destination `archive/` folder are writable (C2-D4). */
export function countArchivableDocs(selected: readonly DocFile[]): number {
	const r = state.workspace?.root;
	if (!r || isPrimaryReadOnly()) return 0;
	const ticketArchiveDir = joinPath(r, ...folderParts(state.project?.docs ?? "docs"), DOC_FOLDERS.tickets, "archive");
	const ticketArchiveRo = isDocTargetReadOnly(ticketArchiveDir);
	return selected.filter((d) => {
		if (isDocTargetReadOnly(d.path)) return false;
		if (d.ticketFolder && isDocTargetReadOnly(d.ticketFolder)) return false;
		if (d.group === "tickets" && !isCatalog(d) && !isArchivedTicket(d) && !isArchivedTicketPath(d)) {
			return !ticketArchiveRo;
		}
		if ((d.group === "specs" || (d.group === "knowledge" && d.kind === "decisions")) && !isCatalog(d) && !/[\\/]archive[\\/]/i.test(d.path)) {
			return !isDocTargetReadOnly(joinPath(dirName(d.path), "archive"));
		}
		return false;
	}).length;
}

/** Builds the Docs panel `+` header menu items respecting Primary and nested Read-Only folders (C2-D2, C2-D4). */
export function buildDocsHeaderMenuItems(): MenuItem[] {
	const root = state.workspace?.root ?? "";
	const docsDir = root ? joinPath(root, ...folderParts(state.project?.docs ?? "docs")) : "";
	const docsRo = isDocTargetReadOnly(docsDir);
	const schemaDir = root ? joinPath(root, ...folderParts(state.project?.schema ?? "schema")) : "";
	const plansDir = root ? joinPath(root, ...folderParts(state.project?.plans ?? "design")) : "";
	const codeDir = root ? joinPath(root, ...folderParts(state.project?.code ?? "src")) : "";
	const testsDir = root ? joinPath(root, ...folderParts(state.project?.tests ?? "tests")) : "";
	const ticketsRo = isDocTargetReadOnly(docsDir ? joinPath(docsDir, DOC_FOLDERS.tickets) : "");
	const specsRo = isDocTargetReadOnly(docsDir ? joinPath(docsDir, DOC_FOLDERS.specs) : "");
	const plansRo = isDocTargetReadOnly(plansDir);
	const knowledgeDir = docsDir ? joinPath(docsDir, DOC_FOLDERS.knowledge) : "";
	const registriesRo = isDocTargetReadOnly(docsDir ? joinPath(docsDir, DOC_FOLDERS.registries) : "");
	const schemaRo = isDocTargetReadOnly(schemaDir);
	const schemaDbRo = isDocTargetReadOnly(schemaDir ? joinPath(schemaDir, "database") : "");
	const templatesRo = isDocTargetReadOnly(templatesFolderPath() ?? (docsDir ? joinPath(docsDir, "templates") : ""));
	const stateRo = isDocTargetReadOnly(docsDir ? joinPath(docsDir, STATE_FILE) : "");
	const canUpdateAnyCatalog = !docsRo || !schemaRo || !isDocTargetReadOnly(codeDir) || !isDocTargetReadOnly(testsDir);
	const canStartFolderCatalog = !docsRo || !isDocTargetReadOnly(codeDir) || !isDocTargetReadOnly(testsDir);
	const groups: MenuItem[][] = [
		[
			...(!ticketsRo
				? [
						{ label: "New ticket…", run: () => void newTicket() },
						{ label: "Import tickets…", run: () => void importTickets() },
					]
				: []),
			...(!specsRo ? [{ label: "New spec…", run: () => void newSpec() }] : []),
			...(!plansRo ? [{ label: "New plan…", run: () => { const ep = workspaceResetEpoch(); void import("../commands").then((m) => { if (workspaceResetEpoch() === ep) m.runCommand("new-plan"); }); } }] : []),
		],
		[
			...(!isDocTargetReadOnly(knowledgeDir ? joinPath(knowledgeDir, "decisions") : "") ? [{ label: "New decision…", run: () => void newKnowledge("decisions") }] : []),
			...(!isDocTargetReadOnly(knowledgeDir ? joinPath(knowledgeDir, "questions") : "") ? [{ label: "New question…", run: () => void newKnowledge("questions") }] : []),
			...(!isDocTargetReadOnly(knowledgeDir ? joinPath(knowledgeDir, "snippets") : "") ? [{ label: "New snippet…", run: () => void newKnowledge("snippets") }] : []),
			...(!isDocTargetReadOnly(knowledgeDir ? joinPath(knowledgeDir, "prompts") : "") ? [{ label: "New prompt…", run: () => void newKnowledge("prompts") }] : []),
			...(!isDocTargetReadOnly(knowledgeDir ? joinPath(knowledgeDir, "reference") : "") ? [{ label: "New reference note…", run: () => void newKnowledge("reference") }] : []),
		],
		!registriesRo
			? [
					{ label: "New registry…", run: () => void newRegistry() },
					{ label: "Update file manifest", run: () => void updateManifest() },
				]
			: [],
		!schemaRo
			? [
					...SCHEMAS.filter((kind) => !isDocTargetReadOnly(schemaDir ? joinPath(schemaDir, kind.id) : "")).map((kind) => ({
						label: newOfKind(kind),
						run: () => void newSchema(kind.id),
					})),
					...(!schemaDbRo ? [{ label: "Generate table doc from SQL…", run: () => void generateSchemaDocFromSql() }] : []),
				]
			: [],
		[
			...(!docsRo
				? [
						{ label: "New document…", run: () => void newDoc() },
						{ label: "New from template…", run: () => void newNoteFromTemplate() },
					]
				: []),
			...(!templatesRo ? [{ label: "Customize templates…", run: () => void manageTemplates() }] : []),
			...(!stateRo ? [{ label: "Project state…", run: () => void newState() }] : []),
			...(canUpdateAnyCatalog ? [{ label: "Update catalogs", run: () => void updateCatalogs() }] : []),
			...(canStartFolderCatalog ? [{ label: "Start folder catalogs", run: () => void startFolderCatalogs() }] : []),
		],
		[
			{ label: "Release Readiness…", run: () => void openReleaseReadiness() },
			{ label: "Export Release Bundle…", run: () => void exportReleaseBundle() },
			{ label: "Export Traceability Matrix (RTM)…", run: () => void exportRtm() },
			...(!docsRo || !schemaRo ? [{ label: "Import Word / HTML doc…", run: () => void importLegacyDoc() }] : []),
			{ label: "Onboard existing workspace…", run: () => void onboardBrownfieldWorkspace() },
		],
	];
	const out: MenuItem[] = [];
	for (const g of groups) {
		if (!g.length) continue;
		if (out.length) out.push("separator");
		out.push(...g);
	}
	return out;
}

/** The menu in two: what makes something new, to choose from in a list one can type in, and the rest. All in one it was as high as the window. */
export function splitDocsMenu(items: readonly MenuItem[]): { fresh: Exclude<MenuItem, "separator">[]; rest: MenuItem[] } {
	const isNew = (item: MenuItem): item is Exclude<MenuItem, "separator"> => item !== "separator" && item.label.startsWith("New ");
	const others = items.filter((item): item is Exclude<MenuItem, "separator"> => item !== "separator" && !isNew(item));
	// Bringing in, keeping in order, giving out: three groups, and none of one entry between two lines.
	const about = [/^(Import|Onboard)/, /^(?!Import|Onboard|Release|Export)/, /^(Release|Export)/];
	const rest = about.map((words) => others.filter((item) => words.test(item.label))).filter((group) => group.length).flatMap((group, at): MenuItem[] => (at ? ["separator", ...group] : group));
	return { fresh: items.filter(isNew), rest };
}

/** "New" of the Docs panel: which kind of document. */
async function newInDocs() {
	const { fresh } = splitDocsMenu(buildDocsHeaderMenuItems());
	const picked = await quickPick<string>({
		title: "New",
		placeholder: "What is it?",
		items: fresh.map((item) => {
			const name = item.label.replace(/^New /, "").replace(/…$/, "");
			return { label: name[0]!.toUpperCase() + name.slice(1), value: item.label };
		}),
	});
	fresh.find((item) => item.label === picked)?.run?.();
}

export async function editDocFrontMatter(path: string, field: string, transform: (text: string) => string | null): Promise<boolean> {
	if (isDocTargetReadOnly(path)) throw new Error("Cannot modify a document inside a read-only workspace folder.");
	const startRoot = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const stillSame = () => (startRoot ? sameWorkspace(startRoot, startWsKey, startEpoch) : workspaceResetEpoch() === startEpoch);
	const key = canonical(path);
	const open = documents.get(key);
	const liveOpen = open && !open.binary && !open.model.isDisposed() ? open : undefined;
	const cur = open?.binary ? null : liveOpen ? liveOpen.model.getValue() : await backend.read(path).then((r) => (r.binary ? null : r.text), () => null);
	if (!stillSame()) return false;
	if (isDocTargetReadOnly(path)) throw new Error("Cannot modify a document inside a read-only workspace folder.");
	if (cur === null) throw new Error(await whyNotRead(path));
	const next = transform(cur);
	if (next === null) throw new Error(frontMatterRefusal(cur, field));
	if (next === cur) return false;
	if (liveOpen) {
		const clean = !state.dirty[key];
		if (!applyText(key, next)) throw new Error(`Could not update open buffer for ${baseName(path)}.`);
		if (clean && !(await save(key, { format: false }))) {
			if (!stillSame()) return false;
			throw new Error(`${baseName(path)} was changed in the editor and could not be saved.`);
		}
		if (!stillSame()) return false;
	} else {
		await backend.historyKeep(path).catch(() => {});
		if (!stillSame()) return false;
		if (isDocTargetReadOnly(path)) throw new Error("Cannot modify a document inside a read-only workspace folder.");
		await backend.write(path, next).catch((e) => {
			if (stillSame()) throw e;
		});
		if (!stillSame()) return false;
		historyChanged.fire(key);
	}
	return true;
}

/** Reactive Docs panel filter, selection, and truncation controller (used by `<Docs />`; C2-D2, C2-D3). */
export function createDocsFilterController() {
	const [filter, setFilter] = createSignal("");
	const [mode, setMode] = createSignal<DocsMode>("all");
	// The text filter is out of sight until the filter menu or Ctrl+F asks for it (ADR 0050).
	const filterBox = filterToggle(filter, setFilter);
	const [releaseFilter, setReleaseFilter] = createSignal("");
	const [activeTag, setActiveTag] = createSignal<string | null>(null);
	const [selectedPaths, setSelectedPaths] = createSignal<Set<string>>(new Set());
	let anchorPath: string | null = null;
	const [truncated, setTruncated] = createSignal<{ folder: string; limit: number; total: number }[]>([]);
	let truncSeq = 0;
	const resetPanelUiState = () => {
		filterBox.clear();
		setMode("all");
		setReleaseFilter("");
		setActiveTag(null);
		setSelectedPaths(new Set<string>());
		anchorPath = null;
		setTruncated([]);
	};
	const stopWsReset = onWorkspaceFullReset(() => {
		truncSeq++;
		resetPanelUiState();
	});
	onCleanup(stopWsReset);
	let prevRoot: string | undefined;
	let prevWsKey: string | null | undefined;
	let prevEpoch: number | undefined;
	let seenWs = false;
	createEffect(
		() => [state.workspace?.root, workspaceKey(state.workspace), workspaceResetEpoch(), state.treeVersion, state.settings.templatesFolder ?? "", docs().length] as const,
		([root, wsKey, epoch]) => {
			const seq = ++truncSeq;
			const switched = seenWs && (root !== prevRoot || wsKey !== prevWsKey || epoch !== prevEpoch);
			seenWs = true;
			prevRoot = root;
			prevWsKey = wsKey;
			prevEpoch = epoch;
			if (switched) {
				resetPanelUiState();
			}
			if (!root) {
				setTruncated([]);
				return () => {
					truncSeq++;
				};
			}
			const stillCurrent = () =>
				seq === truncSeq &&
				state.workspace?.root === root &&
				workspaceKey(state.workspace) === wsKey &&
				workspaceResetEpoch() === epoch;
			void backend
				.docsTruncated()
				.then((list) => {
					if (stillCurrent()) setTruncated(list);
				})
				.catch(() => {
					if (stillCurrent()) setTruncated([]);
				});
			return () => {
				truncSeq++;
			};
		},
	);

	const focusedTicket = () => state.settings.activeTicket?.trim() || "";
	createEffect(
		() => !focusedTicket() && mode() === "ticket",
		(shouldReset) => {
			if (shouldReset) setMode("all");
		},
	);
	const releases = createMemo(() => allReleases(docs().filter((d) => d.exists && !isCatalog(d)).map((d) => d.release)));
	createEffect(
		() => {
			const rel = releaseFilter();
			return Boolean(rel && !releases().some((r) => r.toLowerCase() === rel.toLowerCase()));
		},
		(staleRelease) => {
			if (staleRelease) setReleaseFilter("");
		},
	);
	const tags = createMemo(() => workspaceTags(docs()));
	createEffect(
		() => {
			const tag = activeTag();
			return Boolean(tag && !tags().some((t) => t.tag.toLowerCase() === tag.toLowerCase()));
		},
		(staleTag) => {
			if (staleTag) setActiveTag(null);
		},
	);

	return {
		filter,
		setFilter,
		mode,
		setMode,
		filterBox,
		releaseFilter,
		setReleaseFilter,
		activeTag,
		setActiveTag,
		selectedPaths,
		setSelectedPaths,
		getAnchorPath: () => anchorPath,
		setAnchorPath: (next: string | null) => {
			anchorPath = next;
		},
		truncated,
		setTruncated,
		focusedTicket,
		releases,
		tags,
		resetPanelUiState,
	};
}

type DocsMode = "all" | "active" | "ticket" | "problems";
/** A filter by state, as its chip names it, and as its chip's tooltip says what is shown. */
const MODE_CHIP: Record<DocsMode, string> = { all: "All", active: "Active work", ticket: "This ticket", problems: "With issues" };
const MODE_SAID: Record<DocsMode, string> = {
	all: "every document",
	active: "active and waiting work (tickets, specs, plans, open questions, and docs with an active or waiting status)",
	ticket: "the active ticket with its linked specs, plans, decisions, questions, schemas and registries",
	problems: "documents with broken links, missing files, stale catalogs, audit issues, citation drift or governance warnings",
};

function gitKindOf(path: string) {
	const st = gitStatus();
	if (!st) return null;
	const hit = st.files.find((f) => canonical(f.path) === canonical(path));
	return hit ? (hit.unstaged ?? hit.staged ?? null) : null;
}

function DocRow(props: { file: DocFile; depth?: number }) {
	const panel = useContext(DocsPanelContext);
	const multiSelected = () => panel.has(props.file.path);
	const activeSelected = () => props.file.exists && activePath() === canonical(props.file.path);
	// One click opens it for a look, in a tab the next file clicked takes; a double click keeps the tab.
	// Holding Ctrl/Cmd or Shift selects multiple Markdown documents for bulk actions.
	const open = () => {
		if (props.file.exists) void openFile(props.file.path, { preview: true });
		else void setUpProject();
	};
	const selected = () => multiSelected() || activeSelected();
	const dirty = () => props.file.exists && Boolean(state.dirty[canonical(props.file.path)]);
	const git = () => (props.file.exists ? gitKindOf(props.file.path) : null);
	const projectInfo = () => projectDocLabel(props.file);
	const planRole = () =>
		props.file.group === "plans"
			? /\.plan\.md$/i.test(props.file.name)
				? "plan doc"
				: /\.plan\.json$/i.test(props.file.name)
					? "plan"
					: null
			: null;
	const displayLabel = () => projectInfo()?.label || props.file.heading || props.file.title || props.file.name;
	const docIssues = () => panel.issuesOf(props.file.path);
	return (
		<Row
			class="tree-row doc-row"
			key={props.file.path}
			selected={selected()}
			classList={{ selected: activeSelected(), "multi-selected": multiSelected(), missing: !props.file.exists }}
			style={props.depth ? { "padding-left": `${8 + props.depth * 14}px` } : undefined}
			title={[
				props.file.exists
					? projectInfo()
						? `${projectInfo()!.label} — ${props.file.name}\n${props.file.path}`
						: props.file.path
					: `${displayLabel()} (${props.file.name}) is missing. Click it, or press Enter on it, to create it.`,
				...(docIssues()?.extraMessages ?? []),
			]
				.filter(Boolean)
				.join("\n")}
			draggable={props.file.exists}
			onDragStart={(e) => {
				if (!props.file.exists) return;
				e.dataTransfer?.setData("application/x-ssl-studio-file", props.file.path);
				if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
			}}
			onClick={(e) => panel.handleClick(props.file, e)}
			onActivate={open}
			onKeep={() => props.file.exists && void openFile(props.file.path, { keep: true })}
			onMenu={(at) => void (multiSelected() && panel.count() > 1 ? panel.openBulkMenu(at) : rowMenu(props.file, at))}
			onKey={(e) => {
				if (e.key === "Escape" && panel.count() > 0) {
					panel.clear();
					return true;
				}
				if (!props.file.exists || isDocTargetReadOnly(props.file.path) || (e.key !== "F2" && e.key !== "Delete")) return false;
				const own = Boolean(state.project && canonical(props.file.path) === canonical(state.project.path));
				if (own) return false;
				const startRoot = state.workspace?.root;
				const startWsKey = workspaceKey(state.workspace);
				const startEpoch = workspaceResetEpoch();
				const filePath = props.file.path;
				void import("./Explorer").then((m) => {
					if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
					if (e.key === "F2") void m.renameFile(filePath);
					else void m.trashFile(filePath);
				});
				return true;
			}}
		>
			<DocMark file={props.file} />
			<span class="label">{displayLabel()}</span>
			<Show when={projectInfo()?.fileMeta}>
				{(fileMeta) => <span class="meta project-file-meta">{fileMeta()}</span>}
			</Show>
			<Show when={planRole()}>
				{(role) => <span class="meta">{role()}</span>}
			</Show>
			<Show when={!props.file.exists}>
				<span class="meta warn">missing</span>
			</Show>
			<Show when={props.file.untouched}>
				<span class="meta warn" title="Still the template text: not written yet.">
					template
				</span>
			</Show>
			{/* The tests' and the code's catalogs are listed here, with the project's own files. */}
			<Show when={props.file.catalog?.stale}>
				<span class="meta warn" title="The list in this catalog no longer says what the folder holds. “Update catalogs” writes it afresh.">
					out of date
				</span>
			</Show>
			<Show when={props.file.broken?.length}>
				<span class="meta warn" title={`${props.file.broken!.length} broken ${props.file.broken!.length === 1 ? "link" : "links"}`}>
					{props.file.broken!.length === 1 ? "1 broken" : `${props.file.broken!.length} broken`}
				</span>
			</Show>
			<Show when={(docIssues()?.extraWarn ?? 0) > 0}>
				<span class="meta warn" title={docIssues()!.extraMessages.join("\n")}>
					{docIssues()!.extraWarn === 1 ? "1 warning" : `${docIssues()!.extraWarn} warnings`}
				</span>
			</Show>
			<Show when={dirty()}>
				<span class="tree-dirty-dot" title="Unsaved changes" aria-label="Unsaved changes" />
			</Show>
			<Show when={git()}>
				{(kind) => (
					<span class={`tree-git-badge git-letter ${kind()}`} title={`Git: ${kind()}`} aria-label={`Git: ${kind()}`}>
						{changeLetter(kind())}
					</span>
				)}
			</Show>
		</Row>
	);
}

/** A status as a small word beside a row, in the tone of what it comes to: done, under way, waiting, set aside. */
/** `quiet`: in a narrow panel a ticket that is only waiting shows no mark, and its title has the room; one that is blocked does. */
function Status(props: { status?: string; quiet?: boolean }) {
	return (
		<Show when={props.status}>
			<span class={["meta doc-status", `tone-${toneOf(props.status)}`, { quiet: Boolean(props.quiet) && toneOf(props.status) === "waiting" && !isBlocked(props.status) }]}>{props.status}</span>
		</Show>
	);
}

const OPEN = "Open";
const SIDE = "Open to the side";
const STATE = "Set to ";
const CREATE = "Create it";
const PATH = "Copy path";
const RELATIVE = "Copy path in the project";
const NAME = "Copy name";
const SHOW = "Show in the Explorer";
const SHOW_TICKET_FOLDER = "Browse ticket files in Explorer";
const CREATE_TICKET_FOLDER = "Create ticket folder…";
const NEW_TICKET_FILE = "New file in ticket folder…";
const NEW_SUBTICKET = "New sub-ticket…";
const ARCHIVE_TICKET = "Archive ticket…";
const ARCHIVE_ALL_DONE = "Archive all done tickets…";
const ARCHIVE_RETIRE = "Archive / Retire…";
const RENAME = "Rename…";
const TRASH = `${OS.moveToBin}…`;

/** Atomically moves a ticket (single-file, Layout 1 folder, or Layout 2 file+sibling folder) into `ticketArchiveDir` with workspace-reset & RO rollback guards. */
export async function archiveTicketFilesAtomic(
	file: DocFile,
	ticketArchiveDir: string,
	root: string,
	startWsKey: string | null,
	startEpoch: number,
	retargetScopedFolder: (from: string, to: string) => void,
): Promise<
	| { status: "aborted" }
	| { status: "skipped"; label: string }
	| { status: "moved"; fromPrimary: string; toPrimary: string; fromSibling: string | null; toSibling: string | null; beforeDocs: DocFile[] }
> {
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	const isLayout1 = Boolean(file.ticketFolder && isInside(file.ticketFolder, file.path));
	const isLayout2 = Boolean(file.ticketFolder && !isLayout1);
	const fromPrimary = isLayout1 ? file.ticketFolder! : file.path;
	const label = file.ticket || baseName(fromPrimary);
	const toPrimary = joinPath(ticketArchiveDir, baseName(fromPrimary));
	const fromSibling = isLayout2 ? file.ticketFolder! : null;
	const toSibling = fromSibling ? joinPath(ticketArchiveDir, baseName(fromSibling)) : null;
	if (isDocTargetReadOnly(fromPrimary) || isDocTargetReadOnly(toPrimary) || (fromSibling && isDocTargetReadOnly(fromSibling)) || (toSibling && isDocTargetReadOnly(toSibling))) {
		return { status: "skipped", label };
	}
	const archiveEntries = await backend.list(ticketArchiveDir).catch(() => []);
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	const existingNames = new Set(archiveEntries.map((e) => e.name.toLowerCase()));
	if (existingNames.has(baseName(toPrimary).toLowerCase()) || (toSibling && existingNames.has(baseName(toSibling).toLowerCase()))) {
		return { status: "skipped", label };
	}
	const dirtyTargets = Object.keys(state.dirty).filter(
		(p) =>
			state.dirty[p] &&
			(p === canonical(fromPrimary) ||
				isInside(fromPrimary, p) ||
				Boolean(fromSibling && (p === canonical(fromSibling) || isInside(fromSibling, p)))),
	);
	let allSaved = true;
	for (const p of dirtyTargets) {
		if (!(await save(p))) {
			allSaved = false;
			break;
		}
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	if (!allSaved) return { status: "skipped", label };
	const beforeDocs = await backend.docs().catch(() => docs().slice());
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	if (isDocTargetReadOnly(fromPrimary) || isDocTargetReadOnly(toPrimary) || (fromSibling && isDocTargetReadOnly(fromSibling)) || (toSibling && isDocTargetReadOnly(toSibling))) {
		return { status: "skipped", label };
	}
	try {
		await backend.rename(fromPrimary, toPrimary);
		if (sameWorkspace(root, startWsKey, startEpoch)) fileRenamed(fromPrimary, toPrimary);
		if (fromSibling && toSibling) {
			if (!sameWorkspace(root, startWsKey, startEpoch) || isDocTargetReadOnly(fromSibling) || isDocTargetReadOnly(toSibling)) {
				await backend.rename(toPrimary, fromPrimary).catch(() => {});
				if (sameWorkspace(root, startWsKey, startEpoch)) fileRenamed(toPrimary, fromPrimary);
				if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
				return { status: "skipped", label };
			}
			try {
				await backend.rename(fromSibling, toSibling);
				if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
				fileRenamed(fromSibling, toSibling);
				retargetScopedFolder(fromSibling, toSibling);
			} catch (err) {
				await backend.rename(toPrimary, fromPrimary).catch(() => {});
				if (sameWorkspace(root, startWsKey, startEpoch)) fileRenamed(toPrimary, fromPrimary);
				throw err;
			}
		} else if (isLayout1 && sameWorkspace(root, startWsKey, startEpoch)) {
			retargetScopedFolder(fromPrimary, toPrimary);
		}
	} catch {
		if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
		return { status: "skipped", label };
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	return { status: "moved", fromPrimary, toPrimary, fromSibling, toSibling, beforeDocs };
}

/** Moves a single spec or decision into its local `archive/` subfolder with workspace-reset and RO guards. */
export async function archiveSingleDocAtomic(
	file: DocFile,
	root: string,
	startWsKey: string | null,
	startEpoch: number,
): Promise<{ status: "aborted" } | { status: "skipped"; label: string } | { status: "moved"; dest: string; beforeDocs: DocFile[] }> {
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	const label = file.title || baseName(file.path);
	const archiveDir = joinPath(dirName(file.path), "archive");
	const dest = joinPath(archiveDir, baseName(file.path));
	if (isDocTargetReadOnly(file.path) || isDocTargetReadOnly(dest)) return { status: "skipped", label };
	const existing = await backend.list(archiveDir).catch(() => []);
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	if (existing.some((e) => e.name.toLowerCase() === baseName(dest).toLowerCase())) return { status: "skipped", label };
	const key = canonical(file.path);
	if (state.dirty[key]) {
		const saved = await save(key);
		if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
		if (!saved) return { status: "skipped", label };
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	const beforeDocs = await backend.docs().catch(() => docs().slice());
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	if (isDocTargetReadOnly(file.path) || isDocTargetReadOnly(dest)) return { status: "skipped", label };
	try {
		await backend.rename(file.path, dest);
		if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
		fileRenamed(file.path, dest);
	} catch {
		if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
		return { status: "skipped", label };
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return { status: "aborted" };
	return { status: "moved", dest, beforeDocs };
}

/** Moves a spec or decision into a local `archive/` subfolder after ADR 0009 confirmation, following links. */
export async function archiveSpecOrDecision(file: DocFile): Promise<void> {
	const root = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const archiveDir = joinPath(dirName(file.path), "archive");
	if (isPrimaryReadOnly() || isPathReadOnly(file.path) || isPathReadOnly(archiveDir)) {
		notify("Cannot archive a document inside a read-only workspace folder.", "error");
		return;
	}
	if (!root) return;
	const dest = joinPath(archiveDir, baseName(file.path));
	const relArchive = relativeTo(root, archiveDir).split("\\").join("/");
	const existing = await backend.list(archiveDir).catch(() => []);
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	if (existing.some((e) => e.name.toLowerCase() === baseName(dest).toLowerCase())) {
		notify(`Cannot archive: ${baseName(dest)} already exists in ${relArchive}/.`, "error");
		return;
	}
	const isDecision = file.group === "knowledge" && file.kind === "decisions";
	const targetStatus = isDecision ? "superseded" : "retired";
	const needsStatus = toneOf(file.status) !== "off";
	const ARCHIVE_MARK = `Archive & mark ${targetStatus}`;
	const ARCHIVE_KEEP = "Archive (keep status)";
	const picked = await choose(
		`Move ${file.title || baseName(file.path)} into ${relArchive}/?`,
		needsStatus ? [ARCHIVE_MARK, ARCHIVE_KEEP] : ["Archive"],
	);
	if (!picked) return;
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	if (isDocTargetReadOnly(file.path) || isDocTargetReadOnly(dest)) {
		notify("Cannot archive a document inside a read-only workspace folder.", "error");
		return;
	}
	const key = canonical(file.path);
	if (state.dirty[key]) {
		const saved = await save(key);
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		if (!saved) {
			notify("Save unsaved edits before archiving this document.", "error");
			return;
		}
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	const beforeDocs = await backend.docs().catch(() => docs().slice());
	if (!sameWorkspace(root, startWsKey, startEpoch) || isDocTargetReadOnly(file.path) || isDocTargetReadOnly(dest)) return;
	try {
		await backend.rename(file.path, dest);
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		fileRenamed(file.path, dest);
	} catch (e: any) {
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		setState((s) => {
			s.treeVersion += 1;
		});
		notify(String(e?.message ?? e), "error");
		return;
	}
	// Update status on the moved path directly without invoking the interactive supersede wizard mid-archive.
	if (picked === ARCHIVE_MARK && sameWorkspace(root, startWsKey, startEpoch)) {
		try {
			await editDocFrontMatter(dest, "status", (text) => withFrontMatter(text, "status", targetStatus));
		} catch (e: any) {
			if (!sameWorkspace(root, startWsKey, startEpoch)) return;
			notify(`Archived, but could not update status on ${baseName(dest)}: ${e?.message ?? e}`, "error");
		}
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	setState((s) => {
		s.treeVersion += 1;
	});
	refreshDocAudit();
	try {
		await followRename(file.path, dest, beforeDocs);
	} catch (e: any) {
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		notify(`Archived ${file.title || baseName(file.path)}, but could not update links: ${e?.message ?? e}`, "error");
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	notify(`Archived ${file.title || baseName(file.path)} to ${relArchive}/.`);
}

/** Batch-archives all non-archived tickets whose status is done into `<tickets>/archive/` after ADR 0009 confirmation. */
export async function archiveAllDoneTickets(): Promise<void> {
	const root = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const project = state.project;
	if (isPrimaryReadOnly()) {
		notify("Cannot archive tickets inside a read-only workspace folder.", "error");
		return;
	}
	if (!root || !project) return;
	const docsParts = folderParts(project.docs ?? "docs");
	const ticketsRoot = joinPath(root, ...docsParts, DOC_FOLDERS.tickets);
	const archiveDir = joinPath(ticketsRoot, "archive");
	if (isDocTargetReadOnly(ticketsRoot) || isDocTargetReadOnly(archiveDir)) {
		notify("Cannot archive tickets inside a read-only workspace folder.", "error");
		return;
	}
	const doneTickets = docs().filter(
		(d) =>
			d.exists &&
			d.group === "tickets" &&
			!isCatalog(d) &&
			!isArchivedTicket(d) &&
			!isArchivedTicketPath(d) &&
			toneOf(d.status) === "done" &&
			!isDocTargetReadOnly(d.path) &&
			(!d.ticketFolder || !isDocTargetReadOnly(d.ticketFolder)),
	);
	if (!doneTickets.length) return notify("No writable done tickets to archive.");
	const relArchive = relativeTo(root, archiveDir).split("\\").join("/");
	const preview = doneTickets.slice(0, 4).map((t) => t.ticket || baseName(t.path)).join(", ") + (doneTickets.length > 4 ? ` and ${doneTickets.length - 4} more` : "");
	const GO = `Archive ${doneTickets.length} done ${doneTickets.length === 1 ? "ticket" : "tickets"}`;
	if ((await choose(`Move ${doneTickets.length} done ${doneTickets.length === 1 ? "ticket" : "tickets"} (${preview}) into ${relArchive}/?`, [GO])) !== GO) {
		return;
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	if (isDocTargetReadOnly(ticketsRoot) || isDocTargetReadOnly(archiveDir)) {
		notify("Cannot archive tickets inside a read-only workspace folder.", "error");
		return;
	}
	const { retargetScopedFolder } = await import("./Explorer");
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	let archived = 0;
	const skipped: string[] = [];
	for (const file of doneTickets) {
		const moved = await archiveTicketFilesAtomic(file, archiveDir, root, startWsKey, startEpoch, retargetScopedFolder);
		if (moved.status === "aborted") break;
		if (moved.status === "skipped") {
			skipped.push(moved.label);
			continue;
		}
		if (!sameWorkspace(root, startWsKey, startEpoch)) break;
		archived++;
		if (sameWorkspace(root, startWsKey, startEpoch) && !isWorkspaceSettingsReadOnly() && file.ticket && state.settings.activeTicket?.trim().toLowerCase() === file.ticket.toLowerCase()) {
			await saveSetting({ activeTicket: null }, "workspace").catch(() => {});
		}
		if (!sameWorkspace(root, startWsKey, startEpoch)) break;
		try {
			const coMoved = moved.fromSibling && moved.toSibling ? [{ from: moved.fromSibling, to: moved.toSibling }] : undefined;
			await followRename(moved.fromPrimary, moved.toPrimary, moved.beforeDocs, coMoved);
		} catch (e: any) {
			if (!sameWorkspace(root, startWsKey, startEpoch)) break;
			notify(`Archived ${file.ticket || baseName(moved.fromPrimary)}, but could not update links: ${e?.message ?? e}`, "error");
		}
	}
	if (!sameWorkspace(root, startWsKey, startEpoch)) return;
	if (archived) {
		setState((s) => {
			s.treeVersion += 1;
		});
		refreshDocAudit();
		notify(`Archived ${archived} done ${archived === 1 ? "ticket" : "tickets"} to ${relArchive}/${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}.`);
	} else if (skipped.length) {
		notify(`Could not archive: ${skipped.join(", ")} (already in archive/ or unsaved).`, "error");
	}
}
/**
 * What can be done to a document from its row, without opening it. First what
 * is the document's own: a ticket, a spec, a decision or a question is set to
 * a state (written into the lines it opens with); a catalog is written
 * afresh; the file manifest is updated. Then what any file has: its path and
 * name, its place in the Explorer, a new name, the trash. Right-click, the
 * menu key or Shift+F10 (ADR 0010).
 */
/** Builds context menu entries for a Docs row respecting file, Layout 2 ticketFolder, and destination RO locks (C2-P2-4). */
export function buildDocRowMenuItems(file: DocFile): RowMenuEntry[] | null {
	const root = state.workspace?.root;
	const catalog = isCatalog(file);
	const manifest = file.group === "registries" && /(^|[\\/])files\.csv$/i.test(file.name);
	const markdown = /\.(md|markdown)$/i.test(file.name);
	const contract = file.group === "schema" && file.kind === "interfaces" && !/(^|[\\/])readme\.(md|markdown)$/i.test(file.name);
	const hasStatus =
		markdown &&
		!catalog &&
		(contract ||
			(["tickets", "specs", "knowledge"].includes(file.group) &&
				(file.status || file.group !== "knowledge" || file.kind === "decisions" || file.kind === "questions")));
	const allStates = hasStatus ? statusesFor(file) : [];
	const UPDATE = catalog ? "Update catalogs" : "Update file manifest";
	const own = Boolean(state.project && canonical(file.path) === canonical(state.project.path));
	const isTicket = file.group === "tickets" && !catalog;
	const isArchivableDoc =
		!catalog &&
		(file.group === "specs" || (file.group === "knowledge" && file.kind === "decisions")) &&
		!/[\\/]archive[\\/]/i.test(file.path);
	const isAnsweredQuestion = file.group === "knowledge" && file.kind === "questions" && !catalog && toneOf(file.status) === "done";
	const isSchemaItem = file.group === "schema" && !catalog;
	const isSchemaSql = isSchemaItem && /\.(sql|ddl|pks|pkb)$/i.test(file.name);
	const isSchemaDbMd = isSchemaItem && markdown && file.kind === "database";
	const EXPORT_HTML_COPY = "Copy as rich HTML";
	const EXPORT_JIRA_COPY = "Copy as Jira / Confluence markup";
	const EXPORT_PRINT = "Print / Save as PDF…";
	const EXPORT_HTML_FILE = "Export standalone HTML…";
	const EXPORT_DOCX_FILE = "Export as Word (.docx)…";
	const EXPORT_PACKET_HTML = "Release packet (HTML)…";
	const EXPORT_PACKET_DOCX = "Release packet (Word .docx)…";
	const EXPORT_PACKET_MD = "Release packet (Markdown)…";
	const EXPORT_MANIFEST_MD = "Deployment manifest (Markdown)…";
	const EXPORT_MANIFEST_CSV = "Deployment manifest (CSV)…";
	const EXPORT_MANIFEST_DOCX = "Deployment manifest (Word .docx)…";
	const EXPORT_TICKET_RTM = "Traceability Matrix (RTM)…";
	const GEN_TEST_PROTOCOL = "Generate Test Execution Protocol (IQ/OQ/PQ)…";
	const RECORD_APPROVAL = "Record Approval…";
	const CLONE_TICKET = "Clone ticket…";
	const SPLIT_SUBTICKET = "Split into sub-ticket…";
	const CLOSEOUT_TICKET = "Close out ticket…";
	const UNARCHIVE_TICKET = "Unarchive ticket…";
	const PROMOTE_DECISION = "Promote answer to decision…";
	const DOC_FROM_SQL = "Generate table doc from SQL…";
	const SQL_FROM_DOC = "Generate / update SQL DDL…";
	const LINK_SQL_SOURCE = "Link / change SQL source…";
	const FIND_IN_CODE = "Find usages in code";
	const isFocusedTicket = Boolean(file.ticket && state.settings.activeTicket?.toLowerCase() === file.ticket.toLowerCase());
	const SET_ACTIVE_TICKET = isFocusedTicket ? `Clear active ticket (${file.ticket})` : `Set ${file.ticket} as active ticket`;
	const archived = isTicket && (isArchivedTicket(file) || isArchivedTicketPath(file));

	const statusSubmenu: RowMenuEntry[] = allStates.length
		? [
				{
					label: "Set status",
					children: allStates.map((status) => {
						const current = status.toLowerCase() === (file.status ?? "").toLowerCase();
						return {
							label: status,
							value: `${STATE}${status}`,
							checked: current,
							disabled: current,
						};
					}),
				},
			]
		: [];

	const ro = isDocTargetReadOnly(file.path);
	const ticketFolderRo = Boolean(file.ticketFolder && isDocTargetReadOnly(file.ticketFolder));
	const docsDir = root ? joinPath(root, ...folderParts(state.project?.docs ?? "docs")) : "";
	const ticketsRoot = docsDir ? joinPath(docsDir, DOC_FOLDERS.tickets) : "";
	const ticketArchiveDir = ticketsRoot ? joinPath(ticketsRoot, "archive") : "";
	const ticketsRootRo = isDocTargetReadOnly(ticketsRoot);
	const canArchiveTicket = !ro && !ticketFolderRo && !isDocTargetReadOnly(ticketArchiveDir);
	const canUnarchiveTicket = !ro && !ticketFolderRo && !ticketsRootRo;
	const canArchiveDoc = !ro && !isDocTargetReadOnly(joinPath(dirName(file.path), "archive"));
	const canRenameRow = !ro && !own && !(isTicket && ticketFolderRo);
	const testRunsDir = file.ticketFolder ? joinPath(file.ticketFolder, "test-runs") : docsDir ? joinPath(docsDir, "tests") : "";
	const canGenProtocol = !ro && !isDocTargetReadOnly(testRunsDir);

	const workflowSection: RowMenuEntry[] = ro
		? [
				...(isTicket && file.ticketFolder ? [{ label: "Ticket folder", children: [SHOW_TICKET_FOLDER] }] : []),
				...(isSchemaItem ? [FIND_IN_CODE] : []),
			]
		: [
				...statusSubmenu,
				...(markdown && !catalog ? [RECORD_APPROVAL] : []),
				...(catalog || manifest ? [UPDATE] : []),
				...(isTicket && file.ticket
					? [...(!ticketsRootRo ? [NEW_SUBTICKET, CLONE_TICKET, SPLIT_SUBTICKET] : []), CLOSEOUT_TICKET]
					: []),
				...(isTicket
					? file.ticketFolder
						? [{ label: "Ticket folder", children: ticketFolderRo ? [SHOW_TICKET_FOLDER] : [NEW_TICKET_FILE, SHOW_TICKET_FOLDER] }]
						: [CREATE_TICKET_FOLDER]
					: []),
				...(isAnsweredQuestion ? [PROMOTE_DECISION] : []),
				...(isSchemaSql ? [DOC_FROM_SQL] : []),
				...(isSchemaDbMd ? [SQL_FROM_DOC, LINK_SQL_SOURCE] : []),
				...(isSchemaItem ? [FIND_IN_CODE] : []),
			];

	const ticketPacketEntries: RowMenuEntry[] = [
		EXPORT_PACKET_HTML,
		...(canExportDocx() ? [EXPORT_PACKET_DOCX] : []),
		EXPORT_PACKET_MD,
	];
	const ticketManifestEntries: RowMenuEntry[] = [
		EXPORT_MANIFEST_MD, EXPORT_MANIFEST_CSV,
		...(canExportDocx() ? [EXPORT_MANIFEST_DOCX] : []),
	];
	const ticketAuditEntries: RowMenuEntry[] = [
		EXPORT_TICKET_RTM,
		...(canGenProtocol ? [GEN_TEST_PROTOCOL] : []),
	];
	const exportChildren: RowMenuEntry[] = markdown
		? [
				EXPORT_HTML_COPY,
				EXPORT_JIRA_COPY,
				"separator",
				EXPORT_PRINT,
				EXPORT_HTML_FILE,
				...(canExportDocx() ? [EXPORT_DOCX_FILE] : []),
				...(isTicket && file.ticket
					? ([
							...(ticketPacketEntries.length ? (["separator", ...ticketPacketEntries] as RowMenuEntry[]) : []),
							...(ticketManifestEntries.length ? (["separator", ...ticketManifestEntries] as RowMenuEntry[]) : []),
							...(ticketAuditEntries.length ? (["separator", ...ticketAuditEntries] as RowMenuEntry[]) : []),
						] as RowMenuEntry[])
					: []),
			]
		: [];

	const exportSection: RowMenuEntry[] = exportChildren.length
		? [
				{
					label: "Export",
					children: exportChildren,
				},
			]
		: [];

	const lifecycleSection: RowMenuEntry[] = ro
		? []
		: [
				...(isTicket ? (archived ? (canUnarchiveTicket ? [UNARCHIVE_TICKET] : []) : canArchiveTicket ? [ARCHIVE_TICKET] : []) : []),
				...(isArchivableDoc && canArchiveDoc ? [ARCHIVE_RETIRE] : []),
				...(canRenameRow ? [{ label: RENAME, value: RENAME, keys: "F2" }] : []),
			];

	if (!file.exists && ro) return null;
	return file.exists
		? [
				OPEN,
				SIDE,
				...(isTicket && file.ticket && !isWorkspaceSettingsReadOnly() ? [SET_ACTIVE_TICKET] : []),
				...(workflowSection.length ? (["separator", ...workflowSection] as RowMenuEntry[]) : []),
				...(exportSection.length ? (["separator", ...exportSection] as RowMenuEntry[]) : []),
				"separator",
				{ label: "Copy path", children: [PATH, RELATIVE, NAME] },
				SHOW,
				...(lifecycleSection.length ? (["separator", ...lifecycleSection] as RowMenuEntry[]) : []),
				...(own || ro ? [] : (["separator", { label: TRASH, value: TRASH, keys: "Delete", danger: true }] as RowMenuEntry[])),
			]
		: [CREATE];
}

async function rowMenu(file: DocFile, at: Point) {
	const startRoot = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	const catalog = isCatalog(file);
	const isTicket = file.group === "tickets" && !catalog;
	const UPDATE = catalog ? "Update catalogs" : "Update file manifest";
	const EXPORT_HTML_COPY = "Copy as rich HTML";
	const EXPORT_JIRA_COPY = "Copy as Jira / Confluence markup";
	const EXPORT_PRINT = "Print / Save as PDF…";
	const EXPORT_HTML_FILE = "Export standalone HTML…";
	const EXPORT_DOCX_FILE = "Export as Word (.docx)…";
	const EXPORT_PACKET_HTML = "Release packet (HTML)…";
	const EXPORT_PACKET_DOCX = "Release packet (Word .docx)…";
	const EXPORT_PACKET_MD = "Release packet (Markdown)…";
	const EXPORT_MANIFEST_MD = "Deployment manifest (Markdown)…";
	const EXPORT_MANIFEST_CSV = "Deployment manifest (CSV)…";
	const EXPORT_MANIFEST_DOCX = "Deployment manifest (Word .docx)…";
	const EXPORT_TICKET_RTM = "Traceability Matrix (RTM)…";
	const GEN_TEST_PROTOCOL = "Generate Test Execution Protocol (IQ/OQ/PQ)…";
	const RECORD_APPROVAL = "Record Approval…";
	const CLONE_TICKET = "Clone ticket…";
	const SPLIT_SUBTICKET = "Split into sub-ticket…";
	const CLOSEOUT_TICKET = "Close out ticket…";
	const UNARCHIVE_TICKET = "Unarchive ticket…";
	const PROMOTE_DECISION = "Promote answer to decision…";
	const DOC_FROM_SQL = "Generate table doc from SQL…";
	const SQL_FROM_DOC = "Generate / update SQL DDL…";
	const LINK_SQL_SOURCE = "Link / change SQL source…";
	const FIND_IN_CODE = "Find usages in code";
	const isFocusedTicket = Boolean(file.ticket && state.settings.activeTicket?.toLowerCase() === file.ticket.toLowerCase());
	const SET_ACTIVE_TICKET = isFocusedTicket ? `Clear active ticket (${file.ticket})` : `Set ${file.ticket} as active ticket`;

	const items = buildDocRowMenuItems(file);
	if (!items) return;
	const picked = await chooseFromMenu(`Actions for ${file.ticket ?? file.title ?? file.name}`, items, at);
	if (!picked || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
	if (picked === OPEN) await openFile(file.path, { keep: true });
	else if (picked === SIDE) await openToSide(file.path);
	else if (picked === CREATE) await setUpProject();
	else if (picked === SET_ACTIVE_TICKET && file.ticket) {
		const { setActiveTicket } = await import("../projectDocs");
		if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		await setActiveTicket(isFocusedTicket ? null : file.ticket);
	}
	else if (picked === RECORD_APPROVAL) await recordDocApproval(file.path);
	else if (picked === NEW_SUBTICKET && file.ticket) await newTicket(undefined, undefined, { parent: file.ticket });
	else if (picked === CLONE_TICKET && file.ticket) await cloneTicket(file.path);
	else if (picked === SPLIT_SUBTICKET && file.ticket) await splitTicketSubticket(file.path);
	else if (picked === EXPORT_HTML_COPY) await exportDocAs(file.path, "html-copy");
	else if (picked === EXPORT_JIRA_COPY) await exportDocAs(file.path, "jira-copy");
	else if (picked === EXPORT_PRINT) await exportDocAs(file.path, "print");
	else if (picked === EXPORT_HTML_FILE) await exportDocAs(file.path, "html-download");
	else if (picked === EXPORT_DOCX_FILE) await exportDocAs(file.path, "docx");
	else if (picked === EXPORT_MANIFEST_MD && file.ticket) await exportDeploymentManifest(file.path, file.ticket, "markdown");
	else if (picked === EXPORT_MANIFEST_CSV && file.ticket) await exportDeploymentManifest(file.path, file.ticket, "csv");
	else if (picked === EXPORT_MANIFEST_DOCX && file.ticket) await exportDeploymentManifest(file.path, file.ticket, "docx");
	else if (picked === EXPORT_PACKET_HTML && file.ticket) await exportTicketPacket(file.path, file.ticket, "html");
	else if (picked === EXPORT_PACKET_DOCX && file.ticket) await exportTicketPacket(file.path, file.ticket, "docx");
	else if (picked === EXPORT_PACKET_MD && file.ticket) await exportTicketPacket(file.path, file.ticket, "markdown");
	else if (picked === EXPORT_TICKET_RTM && file.ticket) await exportRtm(undefined, { tickets: [file] });
	else if (picked === GEN_TEST_PROTOCOL && file.ticket) await generateTestExecutionProtocol(file.path);
	else if (picked === CLOSEOUT_TICKET && file.ticket) await closeoutTicket(file.path, file.ticket);
	else if (picked === ARCHIVE_RETIRE) await archiveSpecOrDecision(file);
	else if (picked === PROMOTE_DECISION) await promoteQuestionToDecision(file.path);
	else if (picked === DOC_FROM_SQL) await generateSchemaDocFromSql(file.path);
	else if (picked === SQL_FROM_DOC) await generateSqlFromSchemaDoc(file.path);
	else if (picked === LINK_SQL_SOURCE) await linkSchemaDocToSql(file.path);
	else if (picked === FIND_IN_CODE) {
		const rawStem = (file.name.split(/[\\/]/).pop() || file.title || "").replace(/\.[^.]+$/, "").trim();
		if (rawStem) searchFor(rawStem, { wholeWord: true, include: "", exclude: codeExcludeGlob() });
	}
	else if (picked === ARCHIVE_TICKET) await archiveTicket(file);
	else if (picked === UNARCHIVE_TICKET) await unarchiveTicket(file);
	else if (picked === CREATE_TICKET_FOLDER) await createTicketFolder(file.path);
	else if (picked === NEW_TICKET_FILE && file.ticketFolder) await newTicketFile(file.ticketFolder, file.ticket ?? file.name);
	else if (picked === SHOW_TICKET_FOLDER && file.ticketFolder) {
		const exp = await import("./Explorer");
		if (sameWorkspace(startRoot, startWsKey, startEpoch)) exp.browseFolderInExplorer(file.ticketFolder, `${file.ticket ?? file.name} files`);
	}
	else if (picked === UPDATE) await (catalog ? updateCatalogs() : updateManifest());
	else if (picked.startsWith(STATE)) await setStatus(file.path, picked.slice(STATE.length));
	else if (picked === PATH || picked === RELATIVE || picked === NAME) {
		const cmds = await import("../commands");
		if (sameWorkspace(startRoot, startWsKey, startEpoch)) await cmds.copyPath(picked === PATH ? "whole" : picked === NAME ? "name" : "relative", file.path);
	}
	// The tree's own steps, asking and all: loaded when asked for, since the Explorer is another panel.
	else if (picked === SHOW) {
		const exp = await import("./Explorer");
		if (sameWorkspace(startRoot, startWsKey, startEpoch)) exp.showInExplorer(file.path);
	}
	else if (picked === RENAME) {
		if (isTicket) await renameTicket(file);
		else {
			const exp = await import("./Explorer");
			if (sameWorkspace(startRoot, startWsKey, startEpoch)) await exp.renameFile(file.path);
		}
	}
	else if (picked === TRASH) {
		if (isTicket) await trashTicket(file);
		else {
			const exp = await import("./Explorer");
			if (sameWorkspace(startRoot, startWsKey, startEpoch)) await exp.trashFile(file.path);
		}
	}
}

/** A row for one of the working documents: its title where it has one, and its state. */
function ItemRow(props: {
	file: DocFile;
	depth?: number;
	lead?: string;
	label?: string;
	note?: string;
	aside?: boolean;
	short?: string;
	linkDetail?: string;
	archived?: boolean;
	/**
	 * In a list where rows have rows under them: whether this one has, and whether they are shut away. Leaves a
	 * twisty's room either way. `locked` says why it cannot be shut now (a filter is showing everything it found).
	 */
	fold?: { parent: boolean; shut: boolean; locked?: string; toggle: () => void };
}) {
	const panel = useContext(DocsPanelContext);
	const multiSelected = () => panel.has(props.file.path);
	const activeSelected = () => activePath() === canonical(props.file.path);
	const selected = () => multiSelected() || activeSelected();
	const stale = () => props.file.catalog?.stale;
	const docIssues = () => panel.issuesOf(props.file.path);
	const isFocusedTicket = () =>
		Boolean(
			props.file.group === "tickets" &&
				props.file.ticket &&
				state.settings.activeTicket &&
				state.settings.activeTicket.toLowerCase() === props.file.ticket.toLowerCase(),
		);
	return (
		<Row
			class="tree-row doc-row"
			key={props.file.path}
			selected={selected()}
			classList={{ selected: activeSelected(), "multi-selected": multiSelected(), catalog: isCatalog(props.file), "active-ticket": isFocusedTicket(), "archived-row": Boolean(props.archived) }}
			style={{ "padding-left": `${8 + (props.depth ?? 0) * 14}px` }}
			// Where it is, its state, what it is for, how it is linked, and what is wrong with it: nothing the reader has to keep up by hand.
			title={[
				props.file.path,
				isFocusedTicket() ? "Active focused ticket" : "",
				props.archived ? "Archived ticket" : "",
				props.file.status ? `Status: ${props.file.status}` : "",
				props.file.release ? `Release: ${props.file.release}` : "",
				props.file.ticketFolder
					? (() => {
							const n = props.file.ticketFileCount ?? props.file.ticketFiles?.length ?? 0;
							return `Ticket folder: ${n} ${n === 1 ? "file" : "files"}`;
						})()
					: "",
				props.file.tasks ? `${props.file.tasks.done} of ${props.file.tasks.total} items ticked` : "",
				props.file.tickets?.length ? `${props.file.group === "tickets" ? "Related to" : "For"} ${props.file.tickets.join(", ")}` : "",
				props.linkDetail ? `Linked via: ${props.linkDetail}` : "",
				...(props.file.problems ?? []),
				...(docIssues()?.extraMessages ?? []),
			]
				.filter(Boolean)
				.join("\n")}
			expanded={props.fold?.parent ? !props.fold.shut : undefined}
			onToggle={() => props.fold?.parent && !props.fold.locked && props.fold.toggle()}
			onClick={(e) => panel.handleClick(props.file, e)}
			onActivate={() => void openFile(props.file.path, { preview: true })}
			onKeep={() => void openFile(props.file.path, { keep: true })}
			onMenu={(at) => void (multiSelected() && panel.count() > 1 ? panel.openBulkMenu(at) : rowMenu(props.file, at))}
			draggable={props.file.exists}
			onDragStart={(e) => {
				if (!props.file.exists) return;
				e.dataTransfer?.setData("application/x-ssl-studio-file", props.file.path);
				if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
			}}
			onKey={(e) => {
				if (e.key === "Escape" && panel.count() > 0) {
					panel.clear();
					return true;
				}
				if (isDocTargetReadOnly(props.file.path) || (e.key !== "F2" && e.key !== "Delete")) return false;
				const isTicket = props.file.group === "tickets" && !isCatalog(props.file);
				const startRoot = state.workspace?.root;
				const startWsKey = workspaceKey(state.workspace);
				const startEpoch = workspaceResetEpoch();
				const file = props.file;
				if (isTicket) {
					void (e.key === "F2" ? renameTicket(file) : trashTicket(file));
				} else {
					void import("./Explorer").then((m) => {
						if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
						if (e.key === "F2") void m.renameFile(file.path);
						else void m.trashFile(file.path);
					});
				}
				return true;
			}}
		>
			<Show when={props.fold}>
				{(fold) => (
					<span
						class="twisty"
						aria-hidden="true"
						title={fold().parent ? (fold().locked ?? (fold().shut ? "Show what is under it" : "Hide what is under it")) : undefined}
						// The twisty shuts and opens; the rest of the row opens the document.
						onClick={(e) => fold().parent && (e.stopPropagation(), !fold().locked && fold().toggle())}
						// On a row with nothing under it the twisty's room is the row's: a double click there keeps the tab.
						onDblClick={(e) => fold().parent && e.stopPropagation()}
					>
						<Show when={fold().parent}>
							<Icon name={fold().shut ? "chevron-right" : "chevron-down"} />
						</Show>
					</span>
				)}
			</Show>
			<DocMark file={props.file} />
			{/* Open or shut, in words, for what reads the screen aloud: a list's row has no state for it. */}
			<Show when={props.fold?.parent}>
				<span class="visually-hidden">{props.fold!.locked ? `${props.fold!.locked}.` : props.fold!.shut ? "Shut: what is under it is hidden." : "Open."} </span>
			</Show>
			<span class="label">
				<Show when={isFocusedTicket()}>
					<span class="doc-active-pin" title="Active focused ticket" aria-label="Active focused ticket">
						<Icon name="pinned" />
					</span>
				</Show>
				<Show when={props.lead}>
					<strong class="doc-key">{props.lead}</strong>{" "}
				</Show>
				{props.label ?? (isCatalog(props.file) ? "Catalog" : props.file.title || props.file.name)}
			</span>
			<Show when={props.file.group === "tickets" && !isCatalog(props.file) && props.file.release}>
				<span class="meta doc-release-pill" title={`Release: ${props.file.release}`}>
					{props.file.release}
				</span>
			</Show>
			<Show when={props.archived}>
				<span class="meta doc-archived-badge" title="Archived ticket">
					archived
				</span>
			</Show>
			<Show when={props.note}>
				{/* In a narrow panel a note that has a shorter way of saying itself says it that way, and the title keeps the room. */}
				<span class={["meta", { aside: props.aside, shortens: Boolean(props.short) }]} title={props.short ? props.note : undefined}>
					<span class="long">{props.note}</span>
					<Show when={props.short}>
						<span class="short" aria-hidden="true">
							{props.short}
						</span>
					</Show>
				</span>
			</Show>
			{/* How far through its list a ticket or a spec is: what done looks like, ticked. */}
			<Show when={rowTally(props.file)}>
				{(tally) => (
					<span class={["meta doc-tasks", { "doc-left-open": tally().open }]} title={`${tally().open ? `${props.file.status}, with something open: ` : ""}${props.file.tasks!.done} of ${props.file.tasks!.total} items ticked`}>
						{tally().text}
					</span>
				)}
			</Show>
			<Show when={props.file.ticketFolder && (props.file.ticketFileCount ?? props.file.ticketFiles?.length)}>
				<span
					class="meta doc-folder-badge"
					title={`Ticket folder: ${props.file.ticketFileCount ?? props.file.ticketFiles?.length ?? 0} extra files. Right-click -> Browse ticket files in Explorer.`}
				>
					<Icon name="folder" />
					<span>{props.file.ticketFileCount ?? props.file.ticketFiles?.length ?? 0}</span>
				</span>
			</Show>
			<Show when={stale()}>
				<span class="meta warn" title="The list in this catalog no longer says what the folder holds. “Update catalogs” writes it afresh.">
					out of date
				</span>
			</Show>
			<Show when={props.file.untouched}>
				<span class="meta warn" title="Still the text it started with: not written yet.">
					template
				</span>
			</Show>
			<Show when={(props.file.broken?.length ?? 0) + (props.file.missing?.length ?? 0) > 0}>
				<span
					class="meta warn"
					title={[
						...(props.file.missing ?? []).map((m) => `Missing: ${m}`),
						...(props.file.broken ?? []).map((b) => `Broken link: ${b.href}`),
					].join("\n")}
				>
					{(props.file.broken?.length ?? 0) + (props.file.missing?.length ?? 0)} broken
				</span>
			</Show>
			<Show when={props.file.problems?.length}>
				<span class="meta warn" title={props.file.problems!.join("\n")}>
					{props.file.problems!.length === 1 ? "1 problem" : `${props.file.problems!.length} problems`}
				</span>
			</Show>
			<Show when={(docIssues()?.extraWarn ?? 0) > 0}>
				<span class="meta warn" title={docIssues()!.extraMessages.join("\n")}>
					{docIssues()!.extraWarn === 1 ? "1 warning" : `${docIssues()!.extraWarn} warnings`}
				</span>
			</Show>
			<Status status={props.file.status} quiet={props.file.group === "tickets"} />
			<Show when={Boolean(state.dirty[canonical(props.file.path)])}>
				<span class="tree-dirty-dot" title="Unsaved changes" aria-label="Unsaved changes" />
			</Show>
			<Show when={gitKindOf(props.file.path)}>
				{(kind) => (
					<span class={`tree-git-badge git-letter ${kind()}`} title={`Git: ${kind()}`} aria-label={`Git: ${kind()}`}>
						{changeLetter(kind())}
					</span>
				)}
			</Show>
		</Row>
	);
}

/** Why nothing folds while a filter is on: what it found is shown, shut or not. */
const LOCKED = "Shown open while the filter is narrowing the list";
/** A row with nothing under it, in a list where others have: it leaves a twisty's room and has none. */
const NO_FOLD = { parent: false, shut: false, toggle: () => {} };
/** The name what lies at the top of the schema folder folds under: one no folder there can have, whatever it is called. */
const SCHEMA_TOP = "docs:schema:/";
/** The same for the docs folder. */
const DOCS_TOP = "docs:docs:/";
/** The name a ticket folds under: what is under it (its plans, its specs, the tickets that are part of it) is shut away with it. */
const ticketFold = (file: DocFile) => `docs:ticket:${file.path}`;
/** Reads the documents anew. The disk is watched, so it is seldom needed, and stands in the menu. */
const refreshDocs = () =>
	setState((s) => {
		s.treeVersion += 1;
	});
/** Every name the panel folds under: its groups, the kinds of the knowledge base, and each ticket. */
const allFolds = () => [
	...(["project", "work", "knowledge", "registries", "docs", "schema", "plans", "tags"] as const).map((group) => `docs:${group}`),
	...KNOWLEDGE.map((kind) => `docs:knowledge:${kind.id}`),
	SCHEMA_TOP,
	// The kinds of schema (those the app knows, and the folders the project has made beside them), and the folders
	// inside each.
	...SCHEMAS.map((kind) => `docs:schema:${kind.id}`),
	...schemaList(docs()).kinds.flatMap((kind) => [`docs:schema:${kind.id}`, ...kind.parts.map((part) => `docs:schema:${kind.id}/${part.name}`)]),
	"docs:knowledge:other",
	DOCS_TOP,
	...plainDocs(docs()).folders.map((folder) => `docs:docs:${folder.name}`),
	...docs()
		.filter((file) => file.group === "tickets" || (file.group === "plans" && /\.plan\.json$/i.test(file.name)))
		.map(ticketFold),
];

/**
 * What can be done from the heading of a list, to the list rather than to one
 * of its documents: a new document of the kind it keeps, a new folder in its
 * folder, and the folder's place in the Explorer. Right-click, the menu key or
 * Shift+F10 on the heading (ADR 0010).
 */
async function headMenu(section: DocSection, title: string, at: Point) {
	const project = state.project;
	const root = state.workspace?.root;
	const startWsKey = workspaceKey(state.workspace);
	const startEpoch = workspaceResetEpoch();
	if (!project || !root) return;
	const folder = folderOf(section) ?? sectionFolder(section, project);
	const hasDoneTickets = section === "work" && hasArchivableDoneTickets(docs());
	const sectionDir = joinPath(root, ...folderParts(folder));
	const entries = isDocTargetReadOnly(sectionDir)
		? [SHOW_FOLDER]
		: sectionMenuEntries(section, { archiveAllDone: hasDoneTickets ? ARCHIVE_ALL_DONE : undefined });
	const picked = await chooseFromMenu(`Actions for ${title}, in ${folderSaid(folder)}`, entries, at);
	if (!picked || !sameWorkspace(root, startWsKey, startEpoch)) return;
	if (picked === ARCHIVE_ALL_DONE) return void archiveAllDoneTickets();
	const kind = kindOf(section) ?? KNOWLEDGE.find((known) => picked === newOfKind(known));
	// From the schema's own heading, the kind is the one whose entry was picked; from a kind's heading, that kind.
	const schema = schemaOf(section) ?? (section === "schema" ? SCHEMAS.find((known) => picked === newOfKind(known)) : undefined);
	// A folder made under a kind the app knows is for that kind: its first document is a table, a message or a
	// layout from its template, in the new folder. Elsewhere it is a plain document, where the list holds those.
	const known = schemaOf(section);
	const schemaRoot = sectionFolder("schema", project);
	if (picked === NEW_FOLDER) await newFolderIn(folder, known ? (inFolder) => newSchema(known.id, inFolder.slice(schemaRoot ? schemaRoot.length + 1 : 0)) : plainSection(section));
	else if (picked === SHOW_FOLDER) {
		const path = joinPath(root, ...folderParts(folder));
		// A list is shown for a folder that is not there yet: its first document or folder makes it.
		const there = await backend.list(path).then(
			() => true,
			() => false,
		);
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		if (there) {
			const exp = await import("./Explorer");
			if (sameWorkspace(root, startWsKey, startEpoch)) exp.showInExplorer(path);
		} else notify(`${folderSaid(folder)} is not there yet: the first document or folder made here makes it.`);
	} else if (picked === NEW_DOCUMENT) await newDocIn(folder);
	else if (picked === NEW_TICKET) await newTicket();
	else if (picked === IMPORT_TICKETS) await importTickets();
	else if (picked === NEW_SPEC) await newSpec();
	else if (picked === NEW_REGISTRY) await newRegistry();
	else if (picked === NEW_PLAN) {
		const cmds = await import("../commands");
		if (sameWorkspace(root, startWsKey, startEpoch)) cmds.runCommand("new-plan");
	}
	else if (schema) await newSchema(schema.id, schemaFolderOf(section));
	else if (kind) await newKnowledge(kind.id);
}

/**
 * The folder a list is, as its heading and its menu say it: with no "." in it, and nothing for the project's own
 * folder, which a docs folder set to "." is.
 */
const folderOf = (section: DocSection) => (state.project ? ((section === "registries" ? homeOfRegistries(docs()) : section === "knowledge:decisions" ? ownDecisions() : undefined) ?? sectionFolder(section, state.project)) : undefined);
/** The folder of its own a project keeps its decisions in, from the top of the workspace. */
const ownDecisions = () => {
	const home = homeOfDecisions(docs());
	return home && state.workspace ? relativeTo(state.workspace.root, home.folder).split("\\").join("/") : undefined;
};

/** A group's heading, with the folder it is in. */
const Head = (props: { title: string; folder?: string }) => (
	<>
		{props.title}{" "}
		<Show when={props.folder}>
			<span class="folder">{props.folder}/</span>
		</Show>
	</>
);

/**
 * The work: each ticket with what was planned and spec'd for it under it, a ticket that is part of another under its
 * parent, what is under way first. Finished tickets beyond a few fold away behind a count. Specs for no ticket here follow.
 * Archived tickets (`tickets/archive/...`) stay collapsed in their own subgroup until opened or matched by search.
 */
function Work(props: { files: DocFile[]; empty?: string; filtered?: boolean }) {
	const [all, setAll] = createSignal(false);
	const savedSort = recall("docs.workSort");
	const [sort, setSort] = createSignal<WorkSort>(savedSort === "key" || savedSort === "title" ? savedSort : "status");
	// A ticket that is marked done stays where it is while the pointer is on the list, or the next click would take
	// another one. A moment after the pointer has left, with no menu or question open, it goes to its place.
	const [held, setHeld] = createSignal<ReadonlyMap<string, string | undefined> | null>(null);
	let leaving: ReturnType<typeof setTimeout> | undefined;
	const hold = () => {
		clearTimeout(leaving);
		if (!held()) setHeld(new Map(props.files.map((file) => [file.path, file.status])));
	};
	const letGo = () => {
		clearTimeout(leaving);
		leaving = setTimeout(() => (rowMenuOpen() || modalOpen() ? letGo() : setHeld(null)), 1500);
	};
	onCleanup(() => clearTimeout(leaving));
	const statusFor = (ticket: DocFile) => (held()?.has(ticket.path) ? held()!.get(ticket.path) : ticket.status);
	const chooseSort = (next: WorkSort) => {
		setHeld(null);
		setSort(next);
		remember("docs.workSort", next);
	};
	const [archiveOpen, setArchiveOpen] = createSignal(false);
	// What a filter found is shown, finished or not.
	const list = createMemo(() => workList(props.files, state.workspace?.root, { all: all() || props.filtered, sort: sort(), statusFor }));
	/** How many finished tickets fold away, whether or not they are shown now. */
	const everything = createMemo(() => (props.filtered || sort() !== "status" ? 0 : workList(props.files, state.workspace?.root, { sort: sort(), statusFor }).folded));
	/** Those of them that are done with something of theirs not ticked. */
	const leftOpen = createMemo(() => props.files.filter((d) => d.group === "tickets" && !isCatalog(d) && !/[\\/]archive[\\/]/i.test(d.path) && rowTally(d)?.open).length);
	const catalogs = () => props.files.filter((d) => (d.group === "tickets" || d.group === "specs") && isCatalog(d));
	/** The rows with what is under a shut ticket left out. What a filter found is shown, shut or not. */
	const rows = createMemo(() => shownRows(list().rows, (row) => !props.filtered && isFolded(ticketFold(row.file))));
	const archivedRows = createMemo(() => shownRows(list().archived, (row) => !props.filtered && isFolded(ticketFold(row.file))));
	const archivedTicketCount = createMemo(() => list().archived.filter((r) => r.kind === "ticket").length);
	const archiveExpanded = () => Boolean(props.filtered) || archiveOpen();
	const activeTicketCount = createMemo(() => list().rows.filter((r) => r.kind === "ticket").length);
	const fold = (row: ReturnType<typeof rows>[number]) => ({ parent: row.parent, shut: row.shut, locked: props.filtered ? LOCKED : undefined, toggle: () => setFold(ticketFold(row.file), !row.shut) });
	/** A twisty's room is left before every row only where one of them has a twisty. */
	const anyParent = createMemo(() => [...rows(), ...archivedRows()].some((row) => row.parent));
	const workRowFile = (row: ReturnType<typeof rows>[number]): DocFile =>
		row.kind === "plan"
			? { ...row.file, title: row.file.name.replace(/\.plan\.json$/i, "") }
			: row.kind === "plan-doc"
				? { ...row.file, title: row.file.title || row.file.name.replace(/\.plan\.md$/i, "") }
				: row.file;
	const workRowNote = (row: ReturnType<typeof rows>[number]): string | undefined =>
		row.kind === "ticket" ? undefined : row.kind === "plan" ? "plan" : row.kind === "plan-doc" ? "plan doc" : "spec";
	const renderWorkRow = (row: () => ReturnType<typeof rows>[number], isArchived = false) => {
		const file = createMemo(() => workRowFile(row()));
		const rowFold = createMemo(() => fold(row()));
		return (
			<ItemRow
				file={file()}
				depth={row().depth + (isArchived ? 1 : 0)}
				lead={row().kind === "ticket" ? row().file.ticket : undefined}
				note={workRowNote(row())}
				linkDetail={row().link?.detail}
				archived={isArchived}
				fold={anyParent() ? rowFold() : undefined}
			/>
		);
	};
	return (
		<RowGroup fold="docs:work" label="Work" onMenu={(at) => void headMenu("work", "Work", at)} open={props.filtered} count={props.files.filter((d) => (d.group === "tickets" || d.group === "specs") && !isCatalog(d)).length} head={<Head title="Work" folder={folderOf("work")} />} rows={props.files.some((d) => d.group === "tickets" || d.group === "specs")} empty={<Show when={props.empty}><p class="hint">{props.empty}</p></Show>}>
			<Show when={activeTicketCount() > 1}>
				<div class="docs-work-sort" role="group" aria-label="Sort tickets">
					<span class="docs-sort-label">Sort</span>
					<button type="button" class={{ on: sort() === "status" }} onClick={() => chooseSort("status")}>
						Status
					</button>
					<button type="button" class={{ on: sort() === "key" }} onClick={() => chooseSort("key")}>
						Key
					</button>
					<button type="button" class={{ on: sort() === "title" }} onClick={() => chooseSort("title")}>
						Title
					</button>
				</div>
			</Show>
			<div class="docs-work-rows" role="presentation" onPointerEnter={hold} onPointerLeave={letGo}>
				<For each={rows()} keyed={(row) => `${row.kind}:${row.file.path}`}>
					{(row) => renderWorkRow(row, false)}
				</For>
			</div>
			{/* What is done or set aside is not what the list is opened for: beyond a few, it waits behind its count. */}
			<Show when={everything()}>
				<Row class="tree-row doc-row doc-more" key="finished-tickets" title={all() ? "Leave out the tickets that are done or set aside" : "Show the tickets that are done or set aside"} onActivate={() => setAll(!all())}>
					<span class="label">{all() ? "Hide" : "Show"} the {everything()} finished</span>
					<Show when={leftOpen()}>
						<span class="meta doc-tasks doc-left-open" title={`${leftOpen()} of them ${leftOpen() === 1 ? "has" : "have"} something that is not ticked`}>
							{leftOpen()} still open
						</span>
					</Show>
				</Row>
			</Show>
			{/* The same room for a twisty as the rows above, so that the marks line up down the list. */}
			<For each={list().loose} keyed={(spec) => spec.path}>
				{(spec) => <ItemRow file={spec()} note={spec().tickets?.length ? `for ${spec().tickets!.join(", ")}` : "spec, no ticket"} fold={anyParent() ? NO_FOLD : undefined} />}
			</For>
			<Show when={archivedTicketCount() > 0}>
				<Row
					class="group-head doc-kind foldable docs-archive-head"
					key="docs:work:archive"
					label={`Archive (${archivedTicketCount()})`}
					expanded={archiveExpanded()}
					title={props.filtered ? LOCKED : archiveExpanded() ? "Hide archived tickets" : "Show archived tickets"}
					onActivate={() => !props.filtered && setArchiveOpen((v) => !v)}
					onToggle={() => !props.filtered && setArchiveOpen((v) => !v)}
				>
					<Icon name={archiveExpanded() ? "chevron-down" : "chevron-right"} class="twisty" />
					<span class="head-words">Archive ({archivedTicketCount()})</span>
				</Row>
				<Show when={archiveExpanded()}>
					<For each={archivedRows()} keyed={(row) => `${row.kind}:${row.file.path}`}>
						{(row) => renderWorkRow(row, true)}
					</For>
				</Show>
			</Show>
			<For each={catalogs()} keyed={(catalog) => catalog.path}>
				{(catalog) => (
					<ItemRow
						file={catalog()}
						label={catalog().group === "tickets" ? "Ticket Catalog" : catalog().group === "specs" ? "Spec Catalog" : undefined}
						fold={NO_FOLD}
					/>
				)}
			</For>
		</RowGroup>
	);
}

/** The knowledge base: its decisions, questions, snippets and notes, each kind together. */
function Knowledge(props: { files: DocFile[]; empty?: string; filtered?: boolean }) {
	/** The project's own decisions are among them, wherever it keeps them (ADR 0093). */
	const files = () => [...props.files.filter((d) => d.group === "knowledge"), ...plainDocs(props.files, docs()).decisions.map((d) => ({ ...d, kind: "decisions", title: d.heading }))];
	const kinds = () => [...KNOWLEDGE.map((k) => ({ id: k.id as string, name: k.name })), { id: "", name: "Other" }].map((kind) => ({ ...kind, files: files().filter((d) => !isCatalog(d) && (kind.id ? d.kind === kind.id : !KNOWLEDGE.some((k) => k.id === d.kind))) })).filter((kind) => kind.files.length);
	return (
		<RowGroup fold="docs:knowledge" label="Knowledge base" onMenu={(at) => void headMenu("knowledge", "Knowledge base", at)} open={props.filtered} count={files().filter((d) => !isCatalog(d)).length} role="group" head={<Head title="Knowledge base" folder={folderOf("knowledge")} />} rows={files().length > 0} empty={<Show when={props.empty}><p class="hint">{props.empty}</p></Show>}>
			{/* Each kind is a group of its own inside: it folds by itself. */}
			<For each={kinds()} keyed={(kind) => kind.id || "other"}>
				{(kind) => (
					<RowGroup fold={`docs:knowledge:${kind().id || "other"}`} label={kind().name} onMenu={kind().id ? (at) => void headMenu(`knowledge:${kind().id}` as DocSection, kind().name, at) : undefined} open={props.filtered} count={kind().files.length} headClass="doc-kind" head={kind().name}>
						<For each={kind().files} keyed={(file) => file.path}>
							{(file) => <ItemRow file={file()} depth={1} />}
						</For>
					</RowGroup>
				)}
			</For>
			<Show when={files().some(isCatalog)}>
				<div role="listbox" aria-label="The knowledge base's catalog">
					<For each={files().filter(isCatalog)} keyed={(catalog) => catalog.path}>
						{(catalog) => <ItemRow file={catalog()} />}
					</For>
				</div>
			</Show>
		</RowGroup>
	);
}

/**
 * What the project's data looks like, each kind together: the tables, the messages, the file layouts, then any folder
 * of the project's own under its own name. Inside a kind, a folder is a heading of its own (a system the project
 * exchanges messages with, an area of the database). What lies at the top of the schema folder comes after, and its
 * catalog last, as the other folders' catalogs do (shared/schemaList.ts).
 */
function Schema(props: { files: DocFile[]; empty?: string; filtered?: boolean }) {
	const list = createMemo(() => schemaList(props.files, { configured: state.project?.configured, filtered: props.filtered }));
	const SchemaRows = (p: { items: DocFile[]; baseDepth: number; titleDepth: number }) => {
		const mdStems = createMemo(
			() =>
				new Set(
					p.items
						.filter((f) => /\.(md|markdown)$/i.test(f.name))
						.map((f) => f.name.replace(/\.(md|markdown)$/i, "").toLowerCase()),
				),
		);
		return (
			<For each={p.items} keyed={(file) => file.path}>
				{(file) => {
					const pairedSql = createMemo(
						() =>
							/\.(sql|ddl)$/i.test(file().name) &&
							mdStems().has(file().name.replace(/\.(sql|ddl)$/i, "").toLowerCase()),
					);
					const displayFile = createMemo(() => ({ ...file(), title: schemaRowTitle(file(), p.titleDepth) }));
					return (
						<ItemRow
							file={displayFile()}
							depth={p.baseDepth + (pairedSql() ? 1 : 0)}
							note={pairedSql() ? "DDL" : undefined}
						/>
					);
				}}
			</For>
		);
	};
	return (
		<RowGroup fold="docs:schema" label="Schema" onMenu={(at) => void headMenu("schema", "Schema", at)} open={props.filtered} count={list().count} role="group" head={<Head title="Schema" folder={folderOf("schema")} />} rows={list().kinds.length + list().top.length > 0 || Boolean(list().catalog)} empty={<Show when={props.empty}><p class="hint">{props.empty}</p></Show>}>
			<For each={list().kinds} keyed={(kind) => kind.id}>
				{(kind) => (
					<RowGroup fold={`docs:schema:${kind().id}`} label={kind().name} onMenu={(at) => void headMenu(`schema:${kind().folder}`, kind().name, at)} open={props.filtered} count={kind().count} role={kind().parts.length ? "group" : undefined} headClass="doc-kind" head={kind().name}>
						<Show when={kind().parts.length} fallback={<SchemaRows items={kind().files} baseDepth={1} titleDepth={1} />}>
							{/* With folders inside it, a kind holds groups: what lies in the kind's own folder is a list beside them. */}
							<Show when={kind().files.length}>
								<div role="listbox" aria-label={`${kind().name}, not in a folder of its own`}>
									<SchemaRows items={kind().files} baseDepth={1} titleDepth={1} />
								</div>
							</Show>
							<For each={kind().parts} keyed={(part) => part.folder}>
								{(part) => (
									<RowGroup fold={`docs:schema:${kind().id}/${part().name}`} label={part().name} onMenu={(at) => void headMenu(`schema:${part().folder}`, part().name, at)} open={props.filtered} count={part().files.length} headClass="doc-kind doc-part" head={part().name}>
										<SchemaRows items={part().files} baseDepth={2} titleDepth={2} />
									</RowGroup>
								)}
							</For>
						</Show>
					</RowGroup>
				)}
			</For>
			<Show when={list().top.length}>
				<RowGroup fold={SCHEMA_TOP} label="At the top" open={props.filtered} count={list().top.length} headClass="doc-kind" head="At the top">
					<SchemaRows items={list().top} baseDepth={1} titleDepth={0} />
				</RowGroup>
			</Show>
			<Show when={list().catalog}>
				<div role="listbox" aria-label="The schema's catalog">
					<ItemRow file={list().catalog!} />
				</div>
			</Show>
		</RowGroup>
	);
}

/** Word files and web pages of the docs folder, which no list here had a word about: each opens, and becomes Markdown from its menu. */
function OtherForms() {
	const OPEN = "Open";
	const IMPORT = "Import as Markdown…";
	const whole = (section: DocSection) => (state.workspace ? joinPath(state.workspace.root, folderOf(section) ?? "") : "");
	const [found] = createAsyncQuery(
		() => (folderOf("docs") ? ([workspaceKey(state.workspace), workspaceResetEpoch(), state.treeVersion, whole("docs"), whole("work")] as const) : (false as const)),
		([, , , home, tickets]) =>
			backend.files().then(
				(all) => notMarkdown(all, home, tickets),
				() => [] as string[],
			),
	);
	const list = () => found() ?? [];
	return (
		<Show when={list().length}>
			<RowGroup fold="docs:other-forms" label="Not Markdown" count={list().length} headClass="doc-kind" head="Not Markdown">
				<For each={list()}>
					{(path) => (
						<Row
							class="tree-row doc-row"
							key={path}
							style={{ "padding-left": "22px" }}
							title={`${path}\nNo Markdown: it can be opened, and imported from its menu.`}
							onActivate={() => void openFile(path)}
							onMenu={(at) =>
								void chooseFromMenu(`Actions for ${baseName(path)}`, isPrimaryReadOnly() ? [OPEN] : [OPEN, IMPORT], at).then((picked) => {
									if (picked === OPEN) void openFile(path, { keep: true });
									else if (picked === IMPORT) void importLegacyDoc(undefined, path);
								})
							}
						>
							<FileMark name={path} />
							<span class="label">{relativeTo(whole("docs"), path).replace(/\\/g, "/")}</span>
						</Row>
					)}
				</For>
			</RowGroup>
		</Show>
	);
}

/** The project's other documents: those in a folder of the docs folder under its name, then those at the top. */
function Plain(props: { files: DocFile[]; empty?: string; filtered?: boolean }) {
	const list = createMemo(() => plainDocs(props.files, docs()));
	/** The catalog of the docs folder: the one the app keeps, which says so of itself. */
	const own = (file: DocFile) => isCatalog(file) && file.catalog?.area === "docs";
	const top = () => list().top.filter((file) => !own(file));
	const folders = () => list().folders;
	const Files = (p: { files: DocFile[]; depth?: number }) => <For each={p.files} keyed={(file) => file.path}>{(file) => <DocRow file={file()} depth={p.depth} />}</For>;
	return (
		<RowGroup fold="docs:docs" label="Docs" onMenu={(at) => void headMenu("docs", "Docs", at)} open={props.filtered} count={top().length + folders().reduce((sum, folder) => sum + folder.files.length, 0)} role={folders().length ? "group" : undefined} head={<Head title="Docs" folder={folderOf("docs")} />} rows={folders().length + list().top.length > 0} empty={<Show when={props.empty}><p class="hint">{props.empty}</p></Show>}>
			<Show when={folders().length} fallback={<Files files={top()} />}>
				<For each={folders()} keyed={(folder) => folder.name}>
					{(folder) => (
						<RowGroup fold={`docs:docs:${folder().name}`} label={folder().name} onMenu={(at) => void headMenu(`docs:${folder().name}`, folder().name, at)} open={props.filtered} count={folder().files.length} headClass="doc-kind" head={folder().name}>
							<Files files={folder().files} depth={1} />
						</RowGroup>
					)}
				</For>
				<Show when={top().length}>
					<RowGroup fold={DOCS_TOP} label="At the top" open={props.filtered} count={top().length} headClass="doc-kind" head="At the top">
						<Files files={top()} depth={1} />
					</RowGroup>
				</Show>
			</Show>
			<Show when={list().top.some(own)}>
				<div role="listbox" aria-label="The docs folder's catalog">
					<For each={list().top.filter(own)} keyed={(catalog) => catalog.path}>
						{(catalog) => <ItemRow file={catalog()} />}
					</For>
				</div>
			</Show>
		</RowGroup>
	);
}

/** The registries: each with how far it is. */
function Registries(props: { files: DocFile[]; empty?: string; filtered?: boolean }) {
	const files = () => props.files.filter((d) => d.group === "registries");
	/** All of them in one folder of the project's own: the heading says it, and no row has to. */
	const home = () => homeOfRegistries(docs());
	return (
		<RowGroup fold="docs:registries" label="Registries" onMenu={(at) => void headMenu("registries", "Registries", at)} open={props.filtered} count={files().filter((d) => !isCatalog(d)).length} head={<Head title="Registries" folder={folderOf("registries")} />} rows={files().length > 0} empty={<Show when={props.empty}><p class="hint">{props.empty}</p></Show>}>
			<For each={files().filter((d) => !isCatalog(d))} keyed={(file) => file.path}>
				{(file) => <ItemRow file={{ ...file(), title: `${file().outside && file().outside !== home() ? `${file().outside}/` : ""}${registryTitle(file().name)}` }} note={progress(file())} short={progressShort(file())} />}
			</For>
			<For each={files().filter(isCatalog)} keyed={(catalog) => catalog.path}>
				{(catalog) => <ItemRow file={catalog()} />}
			</For>
		</RowGroup>
	);
}

function Group(props: { title: string; folder?: string; group: DocFile["group"]; files: DocFile[]; empty?: string; filtered?: boolean }) {
	const files = () => props.files.filter((d) => d.group === props.group);
	/** The catalog of this list's own folder: the one the app keeps, which says so of itself. */
	const own = (file: DocFile) => isCatalog(file) && file.catalog?.area === props.group;
	const nonCatalog = () => files().filter((file) => !own(file));
	const chartPaths = () =>
		props.group === "plans"
			? new Set(nonCatalog().filter((f) => /\.plan\.json$/i.test(f.name)).map((f) => canonical(f.path)))
			: null;
	const rowDepth = (file: DocFile) => {
		const charts = chartPaths();
		if (!charts || !/\.plan\.md$/i.test(file.name)) return 0;
		return charts.has(canonical(file.path.replace(/\.plan\.md$/i, ".plan.json"))) ? 1 : 0;
	};
	return (
		<RowGroup
			fold={`docs:${props.group}`}
			label={props.title}
			// The list that is a folder of the project's: "Project" is the files at its top, and has no menu.
			onMenu={props.group === "plans" ? (at) => void headMenu(props.group as DocSection, props.title, at) : undefined}
			open={props.filtered}
			count={nonCatalog().length}
			head={<Head title={props.title} folder={props.folder} />}
			rows={files().length > 0}
			empty={
				<Show when={props.empty}>
					<p class="hint">{props.empty}</p>
				</Show>
			}
		>
			<For each={nonCatalog()} keyed={(file) => file.path}>
				{(file) => <DocRow file={file()} depth={rowDepth(file())} />}
			</For>
			{/* The folder's own catalog last and apart, as the other lists have theirs. */}
			<For each={files().filter(own)} keyed={(catalog) => catalog.path}>
				{(catalog) => <ItemRow file={catalog()} />}
			</For>
		</RowGroup>
	);
}

export function Docs() {
	const reading = () => docsLoading() && !docs().length;
	const failure = () => docsError();
	const settled = () => !reading() && !failure();
	/** What a group with nothing in it says, and how something gets there, where there is a New. */
	const nothing = (what: string, how: string) => (settled() ? (isPrimaryReadOnly() ? what : `${what} ${how}`) : undefined);
	const areas = createMemo(() => CATALOG_AREAS.filter((area) => area !== "schema" || folderParts(state.project?.schema ?? "schema").length > 0));
	const staleCatalogs = createMemo(() => docs().filter((d) => d.exists && d.catalog?.stale));
	const allDocChecks = createMemo(() => docChecks(docs(), areas()));
	const catalogIssues = createMemo(() => allDocChecks().filter((c) => c.fix?.kind === "catalogs"));
	const issuesByPath = createMemo(() => aggregateDocIssues(docs(), allDocChecks(), docAuditData(), canonical));
	const askAgentToReconcile = () => {
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		void staleCatalogSummaryAsync().then(({ prompt }) => {
			if (!prompt || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
			void import("../agent/Agent").then((m) => {
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
				m.openAgentWithDraft(prompt, { cleanContext: true });
			});
		});
	};
	/** Narrows every list in the panel to the documents the words typed are in. */
	const filterCtrl = createDocsFilterController();
	const {
		filter,
		setFilter,
		mode,
		setMode,
		filterBox,
		releaseFilter,
		setReleaseFilter,
		activeTag,
		setActiveTag,
		selectedPaths,
		setSelectedPaths,
		truncated,
		focusedTicket,
		releases,
		tags,
	} = filterCtrl;
	let panelEl: HTMLDivElement | undefined;
	const filtering = () => Boolean(filter().trim()) || mode() !== "all" || Boolean(activeTag()) || Boolean(releaseFilter());
	const hasIssue = (d: DocFile) => hasAnyDocIssue(d, issuesByPath(), canonical);
	const issueCount = createMemo(() => docs().filter((d) => hasIssue(d)).length);

	const orderedVisibleSelectable = (): string[] => {
		const selectable = new Set(visibleSelectablePaths());
		if (panelEl) {
			const seen = new Set<string>();
			const domOrder: string[] = [];
			for (const el of panelEl.querySelectorAll<HTMLElement>("[data-row]")) {
				const key = el.dataset.row ?? "";
				if (selectable.has(key) && !seen.has(key)) {
					seen.add(key);
					domOrder.push(key);
				}
			}
			if (domOrder.length) return domOrder;
		}
		return visibleSelectablePaths();
	};

	const handleRowClick = (file: DocFile, e: MouseEvent): boolean => {
		const ctrl = e.ctrlKey || e.metaKey;
		const shift = e.shiftKey;
		if (ctrl || shift) {
			if (!isBulkSelectable(file)) return false;
			e.preventDefault();
			const fallbackAnchor =
				filterCtrl.getAnchorPath() ??
				(() => {
					const active = activePath();
					if (!active) return null;
					const match = docs().find((d) => isBulkSelectable(d) && canonical(d.path) === active);
					return match?.path ?? null;
				})();
			const res = applyMultiSelectClick(selectedPaths(), orderedVisibleSelectable(), fallbackAnchor, file.path, { ctrl, shift });
			setSelectedPaths(res.selected);
			filterCtrl.setAnchorPath(res.anchor);
			return true;
		}
		if (selectedPaths().size > 0) setSelectedPaths(new Set<string>());
		if (isBulkSelectable(file)) filterCtrl.setAnchorPath(file.path);
		return false;
	};

	const previewNames = (list: DocFile[]) =>
		list
			.slice(0, 4)
			.map((d) => d.ticket || d.title || baseName(d.path))
			.join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");

	const bulkTargetsReadOnly = (targets: readonly DocFile[]) =>
		isPrimaryReadOnly() || (targets.length > 0 && targets.every((d) => isPathReadOnly(d.path)));

	const bulkSetStatus = async () => {
		const rawTargets = selectedDocs();
		if (isPrimaryReadOnly() || bulkTargetsReadOnly(rawTargets)) return notify("Cannot modify documents inside a read-only workspace folder.", "error");
		const targets = rawTargets.filter((d) => !isPathReadOnly(d.path));
		if (!targets.length) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		// Tickets have the project's words for every step. Documents of several kinds are offered those of each kind.
		const usual = targets.every((d) => d.group === "tickets") ? [] : ["open", "in progress", "waiting", "review", "done", "draft", "approved", "decided", "answered", "retired", "superseded"];
		const statusPool = [...new Map([...targets.flatMap((d) => statusesFor(d)), ...usual].toReversed().map((word) => [word.toLowerCase(), word])).values()].toReversed();
		const picked = await quickPick<string>({
			title: `Set status for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"}`,
			placeholder: "Filter statuses…",
			items: statusPool.map((st) => ({
				value: st,
				label: st,
				badge: { text: st, tone: toneOf(st) },
			})),
		});
		if (!picked || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (targets.length > 1) {
			const GO = `Set status on ${targets.length} documents`;
			if ((await choose(`Set status to "${picked}" on ${targets.length} documents (${previewNames(targets)})?`, [GO])) !== GO) {
				return;
			}
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		}
		const todayStr = localDay();
		let changed = 0;
		let failed = 0;
		for (const doc of targets) {
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			try {
				// The status is set whether or not the day it was answered can be: an `answered:` the document writes
				// over several lines is left as it is, and said.
				let answeredLeft = false;
				if (targets.length === 1) {
					await setStatus(doc.path, picked);
					if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
					changed++;
				} else if (
					await editDocFrontMatter(doc.path, "status", (text) => {
						let next = withFrontMatter(text, "status", picked);
						if (next === null) return null;
						if (doc.group === "knowledge" && doc.kind === "questions" && toneOf(picked) === "done") {
							const fm = frontMatter(next);
							if (!one(fm.values.answered)) {
								const dated = withFrontMatter(next, "answered", todayStr);
								if (dated === null) answeredLeft = true;
								else next = dated;
							}
						}
						return next;
					})
				) {
					changed++;
				}
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
				if (answeredLeft) notify(`${baseName(doc.path)} has its status, but not the day it was answered: its answered: is written over several lines. Change it in the text.`, "error");
			} catch (e: any) {
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
				failed++;
				notify(`Could not update ${baseName(doc.path)}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (targets.length > 1) {
			if (changed) {
				setState((s) => {
					s.treeVersion += 1;
				});
				refreshDocAudit();
			}
			if (changed) {
				notify(`Set status to "${picked}" on ${changed} ${changed === 1 ? "document" : "documents"}${failed ? ` (${failed} failed)` : ""}.`);
			} else if (!failed) {
				notify("Selected documents already had that status.");
			}
		} else if (changed) {
			refreshDocAudit();
		}
	};

	const bulkAddTag = async () => {
		const rawTargets = selectedDocs();
		if (isPrimaryReadOnly() || bulkTargetsReadOnly(rawTargets)) return notify("Cannot modify documents inside a read-only workspace folder.", "error");
		const targets = rawTargets.filter((d) => !isPathReadOnly(d.path));
		if (!targets.length) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const existingTags = tags();
		let raw: string | null = null;
		if (existingTags.length) {
			let typed = "";
			const items: QuickPickOption<string>[] = [
				...existingTags.map((b) => ({
					value: b.tag,
					label: `#${b.tag}`,
					icon: "tag" as const,
					detail: `${b.count} ${b.count === 1 ? "doc" : "docs"}`,
				})),
				{
					value: "__new__",
					label: "Enter new tag…",
					icon: "add" as const,
					description: "Type a custom tag name",
					divide: true,
					further: (words) => void (typed = words),
				},
			];
			const chosen = await quickPick<string>({
				title: `Add tag to ${targets.length} selected ${targets.length === 1 ? "document" : "documents"}`,
				placeholder: "Search existing tags or add a new tag…",
				items,
			});
			if (!chosen || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
			raw = chosen === "__new__" ? (await ask(`New tag for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"} (without #)`, typed))?.trim() ?? null : chosen;
		} else {
			raw = (await ask(`Add tag to ${targets.length} selected ${targets.length === 1 ? "document" : "documents"} (without #)`))?.trim() ?? null;
		}
		if (!raw || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		const tag = normalizeTag(raw, { fromYaml: true });
		if (!tag) return notify("Enter a valid tag name (letters, digits, _, -, /).", "error");
		if (targets.length > 1) {
			const GO = `Add #${tag} to ${targets.length} documents`;
			if ((await choose(`Add tag #${tag} to ${targets.length} documents (${previewNames(targets)})?`, [GO])) !== GO) {
				return;
			}
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		}
		let changed = 0;
		let failed = 0;
		for (const doc of targets) {
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			try {
				if (await editDocFrontMatter(doc.path, "tags", (text) => addToFrontMatterList(text, "tags", tag))) changed++;
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			} catch (e: any) {
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
				failed++;
				notify(`Could not update ${baseName(doc.path)}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (changed) {
			setState((s) => {
				s.treeVersion += 1;
			});
			refreshDocAudit();
		}
		if (changed) {
			notify(`Added #${tag} to ${changed} ${changed === 1 ? "document" : "documents"}${failed ? ` (${failed} failed)` : ""}.`);
		} else if (!failed) {
			notify(`Selected documents already have #${tag}.`);
		}
	};

	const bulkSetRelease = async () => {
		const rawTargets = selectedDocs();
		if (isPrimaryReadOnly() || bulkTargetsReadOnly(rawTargets)) return notify("Cannot modify documents inside a read-only workspace folder.", "error");
		const targets = rawTargets.filter((d) => !isPathReadOnly(d.path));
		if (!targets.length) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const existingReleases = releases();
		let val: string | null = null;
		if (existingReleases.length) {
			let typed = "";
			const items: QuickPickOption<string>[] = [
				...existingReleases.map((rel) => ({
					value: rel,
					label: rel,
					icon: "layers" as const,
				})),
				{
					value: "__new__",
					label: "Enter new release…",
					icon: "add" as const,
					description: "Type a release label (e.g. R2026.12)",
					divide: true,
					further: (words) => void (typed = words),
				},
			];
			const chosen = await quickPick<string>({
				title: `Set release for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"}`,
				placeholder: "Search existing releases or enter a new one…",
				items,
			});
			if (!chosen || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
			val = chosen === "__new__" ? (await ask(`Set release for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"} (e.g. R2026.12)`, typed))?.trim() ?? null : chosen;
		} else {
			val = (await ask(`Set release for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"} (e.g. R2026.12)`))?.trim() ?? null;
		}
		if (!val || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (targets.length > 1) {
			const GO = `Set release on ${targets.length} documents`;
			if ((await choose(`Set release: "${val}" on ${targets.length} documents (${previewNames(targets)})?`, [GO])) !== GO) {
				return;
			}
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		}
		let changed = 0;
		let failed = 0;
		for (const doc of targets) {
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			try {
				if (await editDocFrontMatter(doc.path, "release", (text) => withFrontMatter(text, "release", val))) changed++;
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			} catch (e: any) {
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
				failed++;
				notify(`Could not update ${baseName(doc.path)}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (changed) {
			setState((s) => {
				s.treeVersion += 1;
			});
			refreshDocAudit();
		}
		if (changed) {
			notify(`Set release "${val}" on ${changed} ${changed === 1 ? "document" : "documents"}${failed ? ` (${failed} failed)` : ""}.`);
		} else if (!failed) {
			notify("Selected documents already had that release.");
		}
	};

	const bulkGovernance = async () => {
		const rawTargets = selectedDocs();
		if (isPrimaryReadOnly() || bulkTargetsReadOnly(rawTargets)) return notify("Cannot modify documents inside a read-only workspace folder.", "error");
		const targets = rawTargets.filter((d) => !isPathReadOnly(d.path));
		if (!targets.length) return;
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const field = await quickPick<"change-control" | "gxp-impact">({
			title: `Governance field for ${targets.length} selected ${targets.length === 1 ? "document" : "documents"}`,
			searchable: false,
			items: [
				{
					value: "change-control",
					label: "Set change-control ID…",
					icon: "checklist",
					description: "Stamp change-control: <ID> across selected documents",
				},
				{
					value: "gxp-impact",
					label: "Set GxP impact…",
					icon: "pass",
					description: "Stamp gxp-impact: (high / medium / low / none / direct / indirect)",
				},
			],
		});
		if (!field || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		let value: string | null = null;
		if (field === "change-control") {
			value = (await ask(`Change-control ID for ${targets.length} ${targets.length === 1 ? "document" : "documents"} (e.g. CC-2026-042)`))?.trim() ?? null;
		} else {
			value = await quickPick<string>({
				title: `GxP impact for ${targets.length} ${targets.length === 1 ? "document" : "documents"}`,
				searchable: false,
				items: [
					{ value: "high", label: "high", description: "Direct impact on validated GxP data, calculations, or audit trail" },
					{ value: "medium", label: "medium", description: "Moderate impact on regulated workflows or reporting" },
					{ value: "low", label: "low", description: "Low risk / cosmetic or non-critical workflow change" },
					{ value: "none", label: "none", description: "No GxP regulatory impact" },
					{ value: "direct", label: "direct", description: "Direct GxP system impact" },
					{ value: "indirect", label: "indirect", description: "Indirect GxP system impact" },
				],
			});
		}
		if (!value || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (targets.length > 1) {
			const GO = `Set ${field} on ${targets.length} documents`;
			if ((await choose(`Set ${field}: "${value}" on ${targets.length} documents (${previewNames(targets)})?`, [GO])) !== GO) {
				return;
			}
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		}
		let changed = 0;
		let failed = 0;
		for (const doc of targets) {
			if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			try {
				if (await editDocFrontMatter(doc.path, field, (text) => withFrontMatter(text, field, value))) changed++;
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
			} catch (e: any) {
				if (!sameWorkspace(startRoot, startWsKey, startEpoch)) break;
				failed++;
				notify(`Could not update ${baseName(doc.path)}: ${e?.message ?? e}`, "error");
			}
		}
		if (!sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (changed) {
			setState((s) => {
				s.treeVersion += 1;
			});
			refreshDocAudit();
		}
		if (changed) {
			notify(`Set ${field} "${value}" on ${changed} ${changed === 1 ? "document" : "documents"}${failed ? ` (${failed} failed)` : ""}.`);
		} else if (!failed) {
			notify(`Selected documents already had ${field}: "${value}".`);
		}
	};

	const bulkBundleOrRtm = async () => {
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const tickets = selectedDocs().filter((d) => d.group === "tickets" && !isCatalog(d) && d.ticket);
		if (!tickets.length) {
			notify("Select at least one ticket to export a Release Bundle or RTM.");
			return;
		}
		const keys = tickets.map((t) => t.ticket!).slice(0, 4).join(", ") + (tickets.length > 4 ? ` +${tickets.length - 4}` : "");
		const picked = await quickPick<"bundle" | "rtm">({
			title: `Export for ${tickets.length} selected ${tickets.length === 1 ? "ticket" : "tickets"}`,
			searchable: false,
			items: [
				{
					value: "bundle",
					label: "Export Release Bundle…",
					icon: "layers",
					description: `Bundle ${keys} with runbook, checksums, and CAB CSV / DOCX / HTML`,
				},
				{
					value: "rtm",
					label: "Export Traceability Matrix (RTM)…",
					icon: "table",
					description: `Trace specs, tests, test runs, and artifacts for ${keys}`,
				},
			],
		});
		if (!picked || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (picked === "bundle") await exportReleaseBundle(undefined, { tickets });
		else if (picked === "rtm") await exportRtm(undefined, { tickets });
	};

	const bulkArchive = async () => {
		const rawTargets = selectedDocs();
		if (isPrimaryReadOnly() || bulkTargetsReadOnly(rawTargets)) return notify("Cannot archive documents inside a read-only workspace folder.", "error");
		const root = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const project = state.project;
		if (!root || !project) return;
		const docsParts = folderParts(project.docs ?? "docs");
		const ticketArchiveDir = joinPath(root, ...docsParts, DOC_FOLDERS.tickets, "archive");
		const targets = rawTargets.filter((d) => !isPathReadOnly(d.path));
		const ticketsToArchive = isDocTargetReadOnly(ticketArchiveDir)
			? []
			: targets.filter(
					(d) =>
						d.group === "tickets" &&
						!isCatalog(d) &&
						!isArchivedTicket(d) &&
						!isArchivedTicketPath(d) &&
						(!d.ticketFolder || !isDocTargetReadOnly(d.ticketFolder)),
				);
		const docsToArchive = targets.filter(
			(d) =>
				(d.group === "specs" || (d.group === "knowledge" && d.kind === "decisions")) &&
				!isCatalog(d) &&
				!/[\\/]archive[\\/]/i.test(d.path) &&
				!isDocTargetReadOnly(joinPath(dirName(d.path), "archive")),
		);
		const total = ticketsToArchive.length + docsToArchive.length;
		if (!total) {
			notify("Select writable active tickets, specs, or decisions to archive.");
			return;
		}
		const preview = previewNames([...ticketsToArchive, ...docsToArchive]);
		const GO = `Archive ${total} ${total === 1 ? "document" : "documents"}`;
		if ((await choose(`Move ${total} selected ${total === 1 ? "document" : "documents"} (${preview}) into archive/?`, [GO])) !== GO) {
			return;
		}
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		const { retargetScopedFolder } = await import("./Explorer");
		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		let archived = 0;
		const archivedOriginals = new Set<string>();
		const skipped: string[] = [];

		for (const file of ticketsToArchive) {
			const moved = await archiveTicketFilesAtomic(file, ticketArchiveDir, root, startWsKey, startEpoch, retargetScopedFolder);
			if (moved.status === "aborted") break;
			if (moved.status === "skipped") {
				skipped.push(moved.label);
				continue;
			}
			if (!sameWorkspace(root, startWsKey, startEpoch)) break;
			archived++;
			archivedOriginals.add(file.path);
			if (sameWorkspace(root, startWsKey, startEpoch) && !isWorkspaceSettingsReadOnly() && file.ticket && state.settings.activeTicket?.trim().toLowerCase() === file.ticket.toLowerCase()) {
				await saveSetting({ activeTicket: null }, "workspace").catch(() => {});
			}
			if (!sameWorkspace(root, startWsKey, startEpoch)) break;
			try {
				const coMoved = moved.fromSibling && moved.toSibling ? [{ from: moved.fromSibling, to: moved.toSibling }] : undefined;
				await followRename(moved.fromPrimary, moved.toPrimary, moved.beforeDocs, coMoved);
			} catch (e: any) {
				if (!sameWorkspace(root, startWsKey, startEpoch)) break;
				notify(`Archived ${file.ticket || baseName(moved.fromPrimary)}, but could not update links: ${e?.message ?? e}`, "error");
			}
		}

		for (const file of docsToArchive) {
			const moved = await archiveSingleDocAtomic(file, root, startWsKey, startEpoch);
			if (moved.status === "aborted") break;
			if (moved.status === "skipped") {
				skipped.push(moved.label);
				continue;
			}
			if (!sameWorkspace(root, startWsKey, startEpoch)) break;
			archived++;
			archivedOriginals.add(file.path);
			try {
				await followRename(file.path, moved.dest, moved.beforeDocs);
			} catch (e: any) {
				if (!sameWorkspace(root, startWsKey, startEpoch)) break;
				notify(`Archived ${file.title || baseName(file.path)}, but could not update links: ${e?.message ?? e}`, "error");
			}
		}

		if (!sameWorkspace(root, startWsKey, startEpoch)) return;
		if (archivedOriginals.size) {
			setSelectedPaths((prev) => {
				const next = new Set(prev);
				for (const p of archivedOriginals) next.delete(p);
				return next;
			});
		}
		if (archived) {
			setState((s) => {
				s.treeVersion += 1;
			});
			refreshDocAudit();
			notify(`Archived ${archived} ${archived === 1 ? "document" : "documents"}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}.`);
		} else if (skipped.length) {
			notify(`Could not archive: ${skipped.join(", ")} (already in archive/ or unsaved).`, "error");
		}
	};

	const focusedTicketPaths = createMemo(() => {
		const key = focusedTicket();
		if (!key) return new Set<string>();
		const list = docs();
		const paths = new Set<string>();
		const keys = [key, ...descendantTickets(list, key).map((t) => t.ticket).filter((k): k is string => Boolean(k))];
		for (const k of keys) {
			const tDoc = list.find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === k.toLowerCase());
			if (tDoc) paths.add(canonical(tDoc.path));
			for (const g of ticketWork(list, k)) {
				if (g.kind === "ticket") continue;
				for (const f of g.files) paths.add(canonical(f.path));
			}
		}
		return paths;
	});
	// A registry is known by what it is called, not by its file's name.
	/** A file that a folder lacks is listed to be made with a click. One that is read-only has only what there is. */
	const listed = createMemo(() => docs().filter((d) => d.exists || !isDocTargetReadOnly(d.path)));
	const shown = createMemo(() => {
		const list = listed();
		if (!filtering()) return list;
		const tagLower = activeTag()?.toLowerCase() ?? "";
		const relLower = releaseFilter().trim().toLowerCase();
		const tPaths = mode() === "ticket" ? focusedTicketPaths() : null;
		return list.filter((d) => {
			if (tagLower) {
				if (isCatalog(d) || !d.tags?.some((t) => t.toLowerCase() === tagLower)) return false;
			}
			if (relLower) {
				if (isCatalog(d) || !isForRelease(d.release, relLower)) return false;
			}
			if (mode() === "problems") {
				if (!hasIssue(d)) return false;
			} else if (mode() === "ticket") {
				if (isCatalog(d) || !tPaths?.has(canonical(d.path))) return false;
			} else if (mode() === "active") {
				if (!isActiveWorkDoc(d)) return false;
			} else if (isCatalog(d)) {
				return false;
			}
			if (!filter().trim()) return true;
			return docMatches(d.group === "registries" ? { ...d, title: registryTitle(d.name) } : d, filter());
		});
	});
	/** Whether a list has anything to show: while filtering, one that has nothing is left out, heading and all. */
	const has = (...groups: DocFile["group"][]) => !filtering() || shown().some((d) => groups.includes(d.group));
	const visibleSelectablePaths = createMemo(() => shown().filter(isBulkSelectable).map((d) => d.path));
	/** The keys of the rows the panel has drawn, in their order on the page. */
	const rowsDrawn = (): string[] => (panelEl ? [...panelEl.querySelectorAll<HTMLElement>("[data-row]")].map((el) => el.dataset.row ?? "") : []);
	// What passes the filter is not what is on the screen: each list folds by its own rule (a group, a ticket, the
	// finished tickets, the archive), so which rows are drawn is read from the page, and read again when it changes.
	const [drawnRows, setDrawnRows] = createSignal<readonly string[]>([], { equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) });
	onSettled(() => {
		if (!panelEl || typeof MutationObserver === "undefined") return;
		const read = () => setDrawnRows(rowsDrawn());
		const observer = new MutationObserver(read);
		observer.observe(panelEl, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-row"] });
		read();
		return () => observer.disconnect();
	});
	const drawnSelectablePaths = createMemo(() => drawnSelectable(visibleSelectablePaths(), drawnRows()));
	const selectedDocs = createMemo(() => {
		const sel = selectedPaths();
		if (!sel.size) return [] as DocFile[];
		return shown().filter((d) => sel.has(d.path) && isBulkSelectable(d));
	});
	// Prune multi-selected paths against currently visible selectable docs (`shown()`) so hidden/filtered docs are never bulk-mutated.
	createEffect(
		() => visibleSelectablePaths(),
		(paths) => {
			const valid = new Set(paths);
			setSelectedPaths((prev) => {
				if (!prev.size) return prev;
				let changed = false;
				const next = new Set<string>();
				for (const p of prev) {
					if (valid.has(p)) next.add(p);
					else changed = true;
				}
				return changed ? next : prev;
			});
			const curAnchor = filterCtrl.getAnchorPath();
			if (curAnchor && !valid.has(curAnchor)) filterCtrl.setAnchorPath(null);
		},
	);
	const allVisibleSelected = createMemo(() => {
		const vis = drawnSelectablePaths();
		const sel = selectedPaths();
		return vis.length > 0 && vis.every((p) => sel.has(p));
	});
	/** How many of the selected documents have no row drawn now: selected, and then folded away. The bar says so. */
	const selectedNotShown = createMemo(() => {
		const drawn = new Set(drawnRows());
		return selectedDocs().filter((d) => !drawn.has(d.path)).length;
	});
	// "Visible" is what is drawn: the rows on the page at the click, not every document the filter lets through.
	const bulkSelectAllVisible = () => {
		const drawn = drawnSelectable(visibleSelectablePaths(), rowsDrawn());
		setSelectedPaths((prev) => {
			const next = new Set(prev);
			for (const p of drawn) next.add(p);
			return next;
		});
	};
	const bulkClearSelection = () => {
		setSelectedPaths(new Set<string>());
		filterCtrl.setAnchorPath(null);
	};
	const selectedTicketCount = createMemo(() => selectedDocs().filter((d) => d.group === "tickets" && !isCatalog(d) && d.ticket).length);
	const selectedArchivableCount = createMemo(() => countArchivableDocs(selectedDocs()));
	const openBulkMenu = async (at: Point) => {
		const startRoot = state.workspace?.root;
		const startWsKey = workspaceKey(state.workspace);
		const startEpoch = workspaceResetEpoch();
		const n = selectedDocs().length;
		if (!n) return;
		const STATUS = `Set status (${n} selected)…`;
		const TAG = `Add tag (${n} selected)…`;
		const RELEASE = `Set release (${n} selected)…`;
		const GOV = `Governance (${n} selected)…`;
		const BUNDLE = `Release Bundle / RTM (${selectedTicketCount()} tickets)…`;
		const ARCHIVE = `Archive (${selectedArchivableCount()} selected)…`;
		const CLEAR = "Clear selection";
		const ro = bulkTargetsReadOnly(selectedDocs());
		const bundleAllowed = selectedTicketCount() > 0;
		const entries: RowMenuEntry[] = ro
			? [
					...(bundleAllowed ? [BUNDLE, "separator" as const] : []),
					CLEAR,
				]
			: [
					STATUS,
					TAG,
					RELEASE,
					GOV,
					...(bundleAllowed ? ["separator" as const, BUNDLE] : []),
					...(selectedArchivableCount() > 0 ? [ARCHIVE] : []),
					"separator",
					CLEAR,
				];
		const picked = await chooseFromMenu(`${n} selected documents`, entries, at);
		if (!picked || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
		if (picked === STATUS) await bulkSetStatus();
		else if (picked === TAG) await bulkAddTag();
		else if (picked === RELEASE) await bulkSetRelease();
		else if (picked === GOV) await bulkGovernance();
		else if (picked === BUNDLE) await bulkBundleOrRtm();
		else if (picked === ARCHIVE) await bulkArchive();
		else if (picked === CLEAR) bulkClearSelection();
	};
	const panelCtx: DocsPanelContextValue = {
		has: (path) => selectedPaths().has(path),
		count: () => selectedDocs().length,
		handleClick: handleRowClick,
		clear: bulkClearSelection,
		issuesOf: (path) => issuesByPath().get(canonical(path)),
		openBulkMenu,
	};
	return (
		<DocsPanelContext value={panelCtx}>
		<div
			ref={panelEl}
			class="panel-body"
			data-panel="docs"
			onKeyDown={(e) => {
				if (e.key === "Escape" && selectedPaths().size > 0) {
					e.preventDefault();
					bulkClearSelection();
				} else filterKey(e, filterBox);
			}}
		>
			<div class="panel-title">
				<span>Docs</span>
				<Show when={!isPrimaryReadOnly()}>
					<IconButton label="New document" title="New…: a ticket, a spec, a plan, a decision, a table or another document" icon="add" onClick={() => void newInDocs()} />
				</Show>
				<Menu
					floating
					class={filtering() ? "docs-filter-menu on" : "docs-filter-menu"}
					label={filtering() ? "Filter documents: a filter is on" : "Filter documents"}
					title={filtering() ? "Filter: a filter is on. Filter by text, by state, by release" : "Filter by text, by state, by release"}
					items={() => {
						const items: MenuItem[] = [
							filterMenuItem(filterBox, undefined, "Filter by Text…"),
							"separator",
							{ label: "All documents", checked: mode() === "all", run: () => setMode("all") },
							{ label: "Active work", checked: mode() === "active", run: () => setMode("active") },
						];
						if (focusedTicket()) items.push({ label: `This ticket (${focusedTicket()})`, checked: mode() === "ticket", run: () => setMode("ticket") });
						items.push({ label: issueCount() ? `With issues (${issueCount()})` : "With issues", checked: mode() === "problems", run: () => setMode("problems") });
						if (releases().length) {
							items.push("separator", { label: "Every release", checked: !releaseFilter(), run: () => setReleaseFilter("") });
							for (const rel of releases()) items.push({ label: `Release ${rel}`, checked: releaseFilter() === rel, run: () => setReleaseFilter(rel) });
						}
						if (filtering()) {
							items.push("separator", {
								label: "Clear Filters",
								run: () => {
									filterBox.clear();
									setMode("all");
									setReleaseFilter("");
									setActiveTag(null);
								},
							});
						}
						return items;
					}}
				>
					<Icon name={filtering() ? "filter-filled" : "filter"} />
				</Menu>
				<FoldAll names={allFolds} what="group and ticket" why={filtering() ? `Not while filtering. ${LOCKED}.` : undefined} />
				<Menu
					floating
					label="Refresh, import, export and catalogs"
					title="Refresh, import, export, catalogs…"
					items={() => [
						{ label: "Refresh", run: refreshDocs },
						"separator" as const,
						...(isPrimaryReadOnly()
							? [
									{ label: "Release Readiness…", run: () => void openReleaseReadiness() },
									"separator" as const,
									{ label: "Export Release Bundle…", run: () => void exportReleaseBundle() },
									{ label: "Export Traceability Matrix (RTM)…", run: () => void exportRtm() },
								]
							: splitDocsMenu(buildDocsHeaderMenuItems()).rest),
					]}
				>
					<Icon name="ellipsis" />
				</Menu>
			</div>
			<Show when={state.project?.description}>
				<p class="hint">{state.project?.description}</p>
			</Show>
			<Show when={state.project?.error}>
				<p class="hint warn">project.toml could not be read, so the defaults apply: {state.project?.error}</p>
			</Show>
			<Show when={isPrimaryReadOnly()}>
				<ReadOnlyLine what="folder" off="Documents can be read. Creating and changing them is off, and so is setting up the project." />
			</Show>
			{/* One quiet line where the project's files are listed: a folder works without them, and nothing else brings it up (ADR 0102). */}
			<Show when={state.project && !state.project.configured && !isPrimaryReadOnly()}>
				<p class="hint docs-setup">
					Not set up as a project.{" "}
					<button
						type="button"
						class="link"
						title="Adds project settings and the files this folder has not yet, such as README.md and AGENTS.md. It lists them first, and overwrites nothing."
						onClick={() => void setUpProject()}
					>
						Set up…
					</button>
				</p>
			</Show>
			<Show when={reading()}>
				<p class="hint">Reading the project's documents…</p>
			</Show>
			<Show when={!reading() && failure()}>
				<p class="hint warn" role="alert">
					The documents could not be listed: {failure()}.{" "}
					<button type="button" onClick={refreshDocs}>
						Try again
					</button>
				</p>
			</Show>
			{/* Only an index that says something untrue is told of here (ADR 0031). That a folder has none is in Health. */}
			<Show when={staleCatalogs().length > 0}>
				<div class="docs-stale-bar" role="status">
					<span class="docs-stale-text" title={catalogIssues().map((c) => c.text).join("\n")}>
						<Icon name="warning" />
						<span>
							{staleCatalogs().length === 1 ? "1 index out of sync" : `${staleCatalogs().length} indexes out of sync`}
						</span>
					</span>
					<div class="docs-stale-actions">
						<Show when={!isPrimaryReadOnly() && canUpdateCatalogIssues(catalogIssues())}>
							<button type="button" class="docs-stale-btn" title="Rewrite out-of-date or missing INDEX.md catalogs now (manual reconciliation)" onClick={() => void updateCatalogs()}>
								Update
							</button>
						</Show>
						<button type="button" class="docs-stale-btn" title="Open Agent with a reconciliation prompt for out-of-date or missing catalogs" onClick={askAgentToReconcile}>
							Agent
						</button>
					</div>
				</div>
			</Show>
			<Show when={truncated().length > 0}>
				<div class="docs-stale-bar docs-truncation-bar" role="status">
					<span
						class="docs-stale-text"
						title={truncated()
							.map((t) => `${t.folder} capped at ${t.limit} of ${t.total} files — filter or open in Explorer`)
							.join("\n")}
					>
						<Icon name="warning" />
						<span>
							{truncated().length === 1
								? `${truncated()[0]?.folder ?? ""} capped at ${truncated()[0]?.limit ?? 0} of ${truncated()[0]?.total ?? 0} files — filter or open in Explorer`
								: `${truncated().length} folders capped (${truncated()
										.map((t) => `${t.folder}: ${t.limit}/${t.total}`)
										.join(", ")}) — filter or open in Explorer`}
						</span>
					</span>
					<div class="docs-stale-actions">
						<button
							type="button"
							class="docs-stale-btn"
							title={`Open ${truncated()[0]?.folder ?? ""} in Explorer`}
							onClick={() => {
								const root = state.workspace?.root;
								const startWsKey = workspaceKey(state.workspace);
								const startEpoch = workspaceResetEpoch();
								const first = truncated()[0];
								if (!root || !first) return;
								const full = joinPath(root, ...folderParts(first.folder));
								void import("./Explorer").then((m) => {
									if (sameWorkspace(root, startWsKey, startEpoch)) m.showInExplorer(full);
								});
							}}
						>
							Explorer
						</button>
					</div>
				</div>
			</Show>
			<Show when={filterBox.shown() || mode() !== "all" || Boolean(releaseFilter()) || Boolean(activeTag())}>
				{/* Out of sight until the filter menu or Ctrl+F asks for it; a filter that is on is shown here as a chip that clears it (ADR 0050). */}
				<div class="docs-filter-bar">
					<FilterBox
						toggle={filterBox}
						label="Filter the project's documents by title, key, state or what they are about"
						placeholder="Filter"
						value={filter()}
						onInput={setFilter}
						onKeyDown={(e) => e.key === "ArrowDown" && focusRowsBelow(e.currentTarget) && e.preventDefault()}
						onDismiss={(box) => focusRowsBelow(box)}
					/>
					<Show when={mode() !== "all" || releaseFilter() || activeTag()}>
						<div class="docs-filter-chips" role="group" aria-label="Filters that are on">
							<Show when={mode() !== "all"}>
								<button type="button" class="docs-tag-active" title={`Showing ${MODE_SAID[mode()]}. Click to show all documents.`} onClick={() => setMode("all")}>
									<span>{MODE_CHIP[mode()]}</span>
									<Icon name="close" />
								</button>
							</Show>
							<Show when={releaseFilter()}>
								{(rel) => (
									<button type="button" class="docs-tag-active" title={`Showing release ${rel()} only. Click to show every release.`} onClick={() => setReleaseFilter("")}>
										<span>Release {rel()}</span>
										<Icon name="close" />
									</button>
								)}
							</Show>
							<Show when={activeTag()}>
								{(tag) => (
									<button type="button" class="docs-tag-active" title={`Filtering by #${tag()}. Click to clear.`} onClick={() => setActiveTag(null)}>
										<span>#{tag()}</span>
										<Icon name="close" />
									</button>
								)}
							</Show>
						</div>
					</Show>
				</div>
			</Show>
			<Show when={selectedDocs().length > 0}>
				<div
					class="docs-bulk-bar"
					role="region"
					aria-label="Bulk document actions"
					style={{
						display: "flex",
						"flex-direction": "column",
						gap: "4px",
						margin: "0 var(--space-3) var(--space-2)",
						padding: "var(--space-1) var(--space-2)",
						"border-radius": "var(--radius-sm)",
						border: "1px solid color-mix(in srgb, var(--accent) 45%, var(--border))",
						background: "color-mix(in srgb, var(--accent) 10%, transparent)",
						"font-size": "var(--text-xs)",
						flex: "none",
					}}
				>
					<div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "var(--space-2)", "flex-wrap": "wrap" }}>
						<span
							style={{ "font-weight": "500", color: "var(--fg)" }}
							title={`Hold Ctrl/Cmd+Click to toggle docs, Shift+Click for a range, or Escape to clear. ${NOT_IN_BULK}${selectedNotShown() ? " A selected document that is not shown (its list or its ticket is folded) is still changed by the actions below." : ""}`}
						>
							{selectionSaid(selectedDocs().length, selectedNotShown())}
						</span>
						<div style={{ display: "flex", "align-items": "center", gap: "4px" }}>
							<Show when={drawnSelectablePaths().length > 0 && !allVisibleSelected()}>
								<button type="button" class="docs-stale-btn" title={`Select every document whose row is shown below: not those inside a folded list or under a folded ticket. ${NOT_IN_BULK}`} onClick={bulkSelectAllVisible}>
									Select all visible
								</button>
							</Show>
							<button type="button" class="docs-stale-btn" title="Clear selection (Escape)" onClick={bulkClearSelection}>
								Clear
							</button>
						</div>
					</div>
					<div style={{ display: "flex", "flex-wrap": "wrap", gap: "4px" }}>
						<Show when={!bulkTargetsReadOnly(selectedDocs())}>
							<button type="button" class="docs-stale-btn" onClick={() => void bulkSetStatus()}>
								Set status…
							</button>
							<button type="button" class="docs-stale-btn" onClick={() => void bulkAddTag()}>
								Add tag…
							</button>
							<button type="button" class="docs-stale-btn" onClick={() => void bulkSetRelease()}>
								Set release…
							</button>
							<button type="button" class="docs-stale-btn" onClick={() => void bulkGovernance()}>
								Governance…
							</button>
						</Show>
						<button type="button" class="docs-stale-btn" disabled={!selectedTicketCount()} onClick={() => void bulkBundleOrRtm()}>
							Bundle / RTM…
						</button>
						<Show when={!bulkTargetsReadOnly(selectedDocs())}>
							<button type="button" class="docs-stale-btn" disabled={!selectedArchivableCount()} onClick={() => void bulkArchive()}>
								Archive…
							</button>
						</Show>
					</div>
				</div>
			</Show>
			<Rows label="The project's documents">
				<Show when={filtering() && !shown().length}>
					<p class="hint">
						{filter().trim()
							? `No document matches “${filter().trim()}”. Clear the filter to see them all.`
							: releaseFilter()
								? `No matching documents in release ${releaseFilter()}.`
								: activeTag()
									? `No matching documents tagged #${activeTag()}.`
									: mode() === "problems"
										? "No documents with issues right now."
										: mode() === "ticket"
											? `No documents linked to ${focusedTicket()} right now.`
											: "No active or waiting documents right now."}
					</p>
				</Show>
				<Show when={has("project") && (state.project?.configured || listed().some((d) => d.group === "project"))}>
					<Group title="Project" group="project" files={shown()} filtered={filtering()} />
				</Show>
				<Show when={state.project?.configured || docs().some((d) => d.group === "tickets" || d.group === "specs" || d.group === "knowledge" || d.group === "registries")}>
					<Show when={has("tickets", "specs")}>
						<Work files={shown()} filtered={filtering()} empty={nothing("No tickets yet.", "Use New, above, to add the ticket this work comes from.")} />
					</Show>
					<Show when={has("knowledge")}>
						<Knowledge files={shown()} filtered={filtering()} empty={nothing("Nothing kept yet.", "Use New, above, to write down a decision, a question or a snippet.")} />
					</Show>
					<Show when={has("registries")}>
						<Registries files={shown()} filtered={filtering()} empty={nothing("No registries yet.", "Use New, above, to start one: settings, files, database objects.")} />
					</Show>
				</Show>
				<Show when={has("docs")}>
					<Plain files={shown()} filtered={filtering()} empty={nothing("No Markdown files here yet.", "Use New, above, to add one.")} />
					<Show when={!filtering()}>
						<OtherForms />
					</Show>
				</Show>
				<Show when={has("schema")}>
					<Schema files={shown()} filtered={filtering()} empty={nothing("Nothing described yet.", "Use New, above, to describe a table, a message or a file layout.")} />
				</Show>
				<Show when={has("plans")}>
					<Group title="Plans" folder={folderOf("plans")} group="plans" files={shown()} filtered={filtering()} empty={nothing("No plans yet.", "Use New, above, to draw one.")} />
				</Show>
				<Show when={tags().length > 0}>
					<RowGroup fold="docs:tags" label="Tags" count={tags().length} head={<Head title="Tags" />} rows={true}>
						<For each={tags()} keyed={(bucket) => bucket.tag}>
							{(bucket) => (
								<Row
									class="tree-row doc-row"
									classList={{ active: activeTag()?.toLowerCase() === bucket().tag.toLowerCase() }}
									key={`tag:${bucket().tag}`}
									title={`#${bucket().tag} (${bucket().count} ${bucket().count === 1 ? "document" : "documents"}). Click to filter; right-click to search or rename.`}
									onActivate={() => {
										const tag = bucket().tag;
										setActiveTag((cur) => (cur?.toLowerCase() === tag.toLowerCase() ? null : tag));
									}}
									onMenu={(at) => {
										const tag = bucket().tag;
										const startRoot = state.workspace?.root;
										const startWsKey = workspaceKey(state.workspace);
										const startEpoch = workspaceResetEpoch();
										void (async () => {
											const FILTER = activeTag()?.toLowerCase() === tag.toLowerCase() ? "Clear tag filter" : `Filter Docs by #${tag}`;
											const SEARCH = `Search workspace for #${tag} (YAML + prose)`;
											const RENAME_TAG = `Rename #${tag} across workspace…`;
											const docsDirFull = startRoot ? joinPath(startRoot, ...folderParts(state.project?.docs ?? "docs")) : undefined;
											const tagItems: RowMenuEntry[] = isDocTargetReadOnly(docsDirFull) ? [FILTER, SEARCH] : [FILTER, SEARCH, "separator", RENAME_TAG];
											const picked = await chooseFromMenu(`Tag #${tag}`, tagItems, at);
											if (!picked || !sameWorkspace(startRoot, startWsKey, startEpoch)) return;
											if (picked === FILTER) setActiveTag((cur) => (cur?.toLowerCase() === tag.toLowerCase() ? null : tag));
											else if (picked === SEARCH) {
												searchFor(tagSearchPattern(tag), { regex: true, include: "", exclude: "" });
											} else if (picked === RENAME_TAG) {
												const { renameTagAcrossWorkspace } = await import("../projectDocs");
												if (sameWorkspace(startRoot, startWsKey, startEpoch)) await renameTagAcrossWorkspace(tag);
											}
										})();
									}}
								>
									<Icon name="tag" class="icon" />
									<span class="label">#{bucket().tag}</span>
									<span class="meta">{bucket().count}</span>
								</Row>
							)}
						</For>
					</RowGroup>
				</Show>
			</Rows>
		</div>
		</DocsPanelContext>
	);
}
