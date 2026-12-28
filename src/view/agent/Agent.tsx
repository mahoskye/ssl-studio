// The Agent panel: opencode status and model, the tidy sequence for the
// current file, and a conversation that can include the selection.
import { appMade } from "../editor/appMade";
import { Icon, type IconName } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { keyboardIsLost } from "../keyboardHome";
import { showPanel } from "../panels/registry";
import { createEffect, createMemo, createSignal, createStore, For, onCleanup, flush, onSettled, Show, snapshot, untrack } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { activeEditor, editorsFiled } from "../editor/EditorGroup";
import { activeLiveEditor, liveSelectionVersion } from "../editor/liveBridge";
import { monaco } from "../editor/monaco";
import { beginsAndEndsAs, longAsScript, blocksInPlace, procedureSpans, lacksTheUnsent, procedureText, standsForDocument, standsForScript } from "../plan/build";
import { searchableText, searchableTextNow } from "../lsp/facts";
import { diagnostics as lspDiagnostics, session as lspSession } from "../lsp/session";
import { analyzeStrictly } from "../lsp/strict";
import { mend } from "./mend";
import { runDataSource, scriptCallName } from "../../shared/callPath";
import { changes, keep, mark, newProblems, newTurn, restoreChanges, see, seeProblem, takenBackIn, undo, wentAlong, type AgentChange } from "./editorTools";
import { review, openReview, problemsOf, refreshSslProposalChecks, type Check, type Problem } from "../editor/Review";
import { customizationsVersion, openCustomizationsHub as openCustomizations } from "../settings/CustomizationsView";
import {
	matchesApplyToGlob,
	parseCustomAgentDocument,
	parsePromptFileDocument,
	parseSkillDocument,
	substitutePromptArguments,
	type AgentCustomizationsSnapshot,
	type AgentPermissionProfile,
	type InstructionItem,
} from "../../shared/agentCustomizations";
import { isLocalModelRef, parseModelRef } from "../../shared/agentModels";
import { activeDoc, activePath, applyText, canonical, documents, folderForPath, historyChanged, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, log, mention, notify, onWorkspaceFullReset, openFile, pathInWorkspace, relativeInWorkspace, save, scriptsCameTo, setState, state, workspaceKey, workspaceResetEpoch } from "../state";
import {
	activeThreadWorkspaceKey,
	agent,
	ask,
	cancelForm,
	chatSessionEpoch,
	chooseModel,
	checkedTurnLevel,
	modelListed,
	chooseReasoningVariant,
	clearEntries,
	clearSavedThreads,
	currentModel,
	currentModelNow,
	deleteThread,
	effectiveAgentModels,
	interrupt,
	isSessionBreak,
	jobIsOut,
	pinThread,
	replyForm,
	replyPermission,
	resetChatSession,
	resume,
	safely,
	budgetFollowed,
	budgetNow,
	setAgent,
	start,
	startNewThread,
	stop,
	switchThread,
	syncWorkspaceThreads,
	turnEnds,
	type Entry,
} from "./store";
import {
	applySimpleUnifiedDiff,
	buildReviewFixPrompt,
	composeQuestion,
	composerSend,
	errorText,
	NOT_SENT,
	waitsWith,
	followsEnd,
	scriptsSaid,
	typedCommand,
	createContextAccumulator,
	extractFencedBlocks,
	groupModels,
	hashContextText,
	modelRef,
	newFilesIn,
	stepAction,
	turnNote,
	type NewFile,
	type FencedBlock,
	type PreparedContextResult,
	type Waiting,
} from "./logic";
import { countHistoryEntries } from "../../shared/houseStyle";
import { formatDiagnosticsForPrompt, formatDiagnosticWithHint, SSL_ESSENTIALS_GUARDRAIL, sslLayout, STARTER_PACK_ITEMS, type DiagnosticLike } from "../../shared/sslStarterPack";
import { buildReplyLinkIndex, followReplyKeyDown, followReplyLink, renderReply, type ReplyLinkIndex } from "./markdown";
import { notePath, proposalOf, resetTidy, runStep, showReview, startTidy, STEPS, tidy } from "./tidy";
import { isAllowedContextPath } from "../plan/assist";
import { contextSaid, room, type ContextBudget } from "../../shared/contextBudget";
import { csvDelimiterForPath, parseCsv } from "../../shared/csv";
import { checkTables } from "../../shared/docTables";
import { frontMatter, many, withFrontMatter } from "../../shared/frontMatter";
import { ChangedLine, LookedLine, ThoughtLine } from "./FoldedLines";
import { askedNext, feedOf, GO_ON, questionParts, TURN_ENDED, type FeedRow } from "./feed";
import { Waited } from "./Waited";
import { wrapInCodeFence } from "../../shared/markdownFences";
import { extractPlanTestCasesFromMarkdown, formatAgentThreadMarkdown, planMarkdownReviewExtraction, type ExtractedPlanTestCase } from "../../shared/menuBar";
import { baseName, dirName, isInside, joinPath, relativeTo, resolvePath } from "../../shared/paths";
import { folderParts } from "../../shared/docSections";
import { byName } from "../../shared/nameOrder";
import { summarizePlanForPrompt } from "../../shared/planSummary";
import { DOC_FOLDERS, frontValue, isCatalog, promptText, registryTitle, slug } from "../../shared/projectDocs";
import type {
	AgentFormPrompt,
	AgentModel,
	AgentPermissionPrompt,
	AgentRuntimeAgentInfo,
	AgentRuntimeCommandInfo,
	DocFile,
	TicketGitCommit,
	Workspace,
	WorkspaceGitRepo,
} from "../../shared/protocol";
import { keysIn, ticketColumn } from "../../shared/registryTickets";
import { describedTables, hasSchemaTables, referencedSchemaTables, tablesSaid } from "../../shared/schemaIndex";
import { renderTemplate } from "../../shared/templater";
import { cut, docsGoverningFile, ticketAtHand as listedTicketAtHand, ticketForFile, ticketNamedIn, ticketWork, workFor, type WorkTextOptions } from "../../shared/workContext";
import { backend, fileExists } from "../backend";
import { ask as askDialog, browseWorkspaceFile, choose, quickPick, quickPickMany } from "../dialogs";
import { refreshDocAudit } from "../docAudit";
import { gitRepos, gitStatus, gitVersion, repoForPath } from "../git";
import { addPlanTest, parsePlan, planTestsOf, printPlan } from "../plan/model";
import { docs, createFileWithText, isTestScript } from "../project";
import { appendNoteToTicket, promoteToKnowledge, saveAsSnippet, staleCatalogSummary, staleCatalogSummaryAsync, ticketAtHand, updateCatalogs, workPrompt } from "../projectDocs";
import { languageFor } from "../editor/languages";
import { recall, remember } from "../graph/canvas";

/** What the button's tip says of the keys (ADR 0109). */
const SEND_KEYS = "Enter; Shift+Enter makes a new line";

export type AgentDraftOptions = {
	cleanContext?: boolean;
	ticket?: string;
	attachFiles?: string[];
	withGoverningDocs?: boolean;
	withDiagnostics?: boolean;
};

/** Pending draft handed into AgentPanel from another panel (e.g. Plan handoffs, stale catalog reconciliation). */
const [pendingDraft, setPendingDraft] = createSignal<(AgentDraftOptions & { text: string; originRoot: string; originResetEpoch: number; seq: number }) | null>(null);
/** Read-only view of the currently queued Agent composer draft (never auto-sends). */
export const pendingAgentDraft = () => pendingDraft();
let draftSeq = 0;

/** Opens the Agent panel and pre-fills the composer box with `text` (never auto-sends). */
export function openAgentWithDraft(text: string, opts?: AgentDraftOptions) {
	ensureAgentWorkspace();
	setPendingDraft({
		text,
		originRoot: workspaceKey(snapshot(state).workspace) ?? "",
		originResetEpoch: workspaceResetEpoch(),
		cleanContext: opts?.cleanContext,
		ticket: opts?.ticket,
		attachFiles: opts?.attachFiles,
		withGoverningDocs: opts?.withGoverningDocs,
		withDiagnostics: opts?.withDiagnostics,
		seq: ++draftSeq,
	});
	showPanel("agent");
}

/**
 * Opens the Agent panel with a pre-filled repair prompt from a failed ReviewView check
 * (never auto-sends or auto-spends tokens; ADR 0058).
 */
export function draftFixWithAgent(input: {
	path?: string;
	title: string;
	checks: readonly Check[];
	proposed: string;
	language?: string;
	note?: string;
	blocked?: string;
	/** Set false for brand-new unsaved files so no phantom ENOENT file chip is attached. */
	attachPath?: boolean;
}) {
	const ws = snapshot(state).workspace;
	const safePath = input.path && ws && isAllowedWorkspaceFile(input.path, ws) ? input.path : undefined;
	const fileLabel = safePath && ws ? relativeInWorkspace(safePath, ws).replace(/\\/g, "/") : input.path ? baseName(input.path) : undefined;
	const text = buildReviewFixPrompt({
		title: input.title,
		fileLabel,
		checks: input.checks,
		proposed: input.proposed,
		language: input.language,
		note: input.note,
		blocked: input.blocked,
		maxCodeChars: room(6000, budgetNow()),
	});
	const shouldAttach = input.attachPath !== false && Boolean(safePath);
	openAgentWithDraft(text, {
		...(shouldAttach && safePath ? { attachFiles: [safePath] } : {}),
		withDiagnostics: true,
	});
}

/** Attaches a workspace text file to the next Agent turn context and focuses the Agent panel. */
export function attachFileToAgent(path: string) {
	ensureAgentWorkspace();
	const ws = snapshot(state).workspace;
	if (!ws || !isInsideWorkspace(path, ws)) return notify("That file is not in this workspace.", "error");
	const owner = folderForPath(path, ws);
	const ownerRel = owner ? relativeTo(owner.path, path).replace(/\\/g, "/") : relativeInWorkspace(path, ws).replace(/\\/g, "/");
	if (!isAllowedContextPath(ownerRel)) return notify("Hidden files and dotfiles cannot be attached to Agent context.", "error");
	const rel = relativeInWorkspace(path, ws).replace(/\\/g, "/");
	const key = canonical(path);
	setAgentCtx((s) => {
		if (!s.attachedFiles.some((f) => canonical(f.path) === key)) {
			s.attachedFiles.push({ path, rel });
		}
	});
	showPanel("agent");
	mention(`Attached ${baseName(path)} to Agent context.`);
}

// Module-level Agent context & draft controls so panel switches preserve unsent work and `Ctrl+Alt+I` shares the exact same selections.
const [draft, setDraft] = createSignal("");
/** Why the question in the box was not sent. */
const [notSent, setNotSent] = createSignal("");
/** The question that is asked when the reply ends. */
const [waiting, setWaiting] = createSignal<readonly Waiting[]>([]);
const [withSelection, setWithSelection] = createSignal(true);
const [activeReplyIndex, setActiveReplyIndex] = createSignal<ReplyLinkIndex | undefined>(undefined);
const [withWork, setWithWork] = createSignal(recall("agent.withWork") !== "no");
type AttachedSkillCtx = {
	id: string;
	name: string;
	path?: string;
	runtimeId?: string;
};
type ActiveCustomAgentCtx = {
	id: string;
	slug: string;
	name: string;
	path?: string;
	model?: string;
	permissionProfile?: AgentPermissionProfile;
	skills?: string[];
	runtimeOnly?: boolean;
};
type AgentContextState = {
	root: string | null;
	pickedTicket: string | null;
	withDiagnostics: boolean;
	withSchema: boolean;
	withRefTables: boolean;
	withRegistries: boolean;
	withState: boolean;
	withGitDiff: boolean;
	withGoverningDocs: boolean;
	attachedFiles: { path: string; rel: string }[];
	attachedSkills: AttachedSkillCtx[];
	activeCustomAgent: ActiveCustomAgentCtx | null;
};
const [agentCtx, setAgentCtx] = createStore<AgentContextState>({
	root: null,
	pickedTicket: null,
	withDiagnostics: true,
	withSchema: false,
	withRefTables: true,
	withRegistries: false,
	withState: false,
	withGitDiff: false,
	withGoverningDocs: false,
	attachedFiles: [],
	attachedSkills: [],
	activeCustomAgent: null,
});
/** What goes along as the person had it, while a draft of the app's own (bring the indexes up to date, build a step) asks for less. */
let lent: { opening: string; before: AgentContextState; selection: boolean; made: AgentContextState } | null = null;

/** Leaves out all that would go along, for one draft of the app's own. `add` puts in what that draft needs. */
export function lendContext(text: string, add: () => void) {
	const { before, selection } = lent ?? { before: snapshot(agentCtx), selection: untrack(withSelection) };
	setWithSelection(false);
	setAgentCtx((s) => {
		s.pickedTicket = "";
		s.withDiagnostics = false;
		s.withSchema = false;
		s.withRefTables = false;
		s.withRegistries = false;
		s.withState = false;
		s.withGitDiff = false;
		s.withGoverningDocs = false;
		s.attachedFiles = [];
		s.attachedSkills = [];
		s.activeCustomAgent = null;
	});
	add();
	lent = { opening: text.trim().slice(0, 60), before, selection, made: JSON.parse(JSON.stringify(snapshot(agentCtx))) };
}

/**
 * The person writes something else, or the draft was sent (`text` left out): what they had goes along again. Without it
 * a click on "Agent" by the indexes left every later question without its ticket, and nothing said so. What they have
 * changed since is theirs, and stays.
 */
export function contextBack(text?: string) {
	if (!lent || (text !== undefined && (!text.trim() || text.includes(lent.opening)))) return;
	const { before, selection, made } = lent;
	lent = null;
	const now = snapshot(agentCtx);
	const theirs = (Object.keys(now) as (keyof AgentContextState)[]).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(made[k]));
	if (!untrack(withSelection)) setWithSelection(selection);
	setAgentCtx((s) => void Object.assign(s, before, { root: s.root }, Object.fromEntries(theirs.map((k) => [k, now[k]]))));
}
type RuntimeSkillItem = { id: string; name: string; description?: string; path?: string };
const [runtimeAgents, setRuntimeAgents] = createSignal<AgentRuntimeAgentInfo[]>([]);
const [runtimeSkills, setRuntimeSkills] = createSignal<RuntimeSkillItem[]>([]);
const [runtimeCommands, setRuntimeCommands] = createSignal<AgentRuntimeCommandInfo[]>([]);
const [latestCustomSnap, setLatestCustomSnap] = createSignal<AgentCustomizationsSnapshot | null>(null);
const [personaModelHint, setPersonaModelHint] = createSignal<string>("");
const [sentTick, setSentTick] = createSignal(0);
const [wsResetTick, setWsResetTick] = createSignal(0);
/** Synchronous preparing lock held across async context assembly before `ask()` sets `agent.busy`. */
const [preparing, setPreparing] = createSignal(false);
let preparingLock = false;
let preparingEpoch = 0;

/** Parses a single-line `/command [args]` composer draft for the inline slash-command picker. */
export function parseSlashDraft(text: string): { query: string; commandSlug: string; args: string } | null {
	if (!text.startsWith("/") || text.includes("\n") || text.includes("\r")) return null;
	const match = /^\/([A-Za-z0-9._-]*)(?:\s+([\s\S]*))?$/.exec(text);
	if (!match) return null;
	const commandSlug = match[1] ?? "";
	const args = (match[2] ?? "").trim();
	return { query: commandSlug.toLowerCase(), commandSlug, args };
}

/** Returns discovered instruction rules whose `applyTo` glob matches `activeRelPath` (workspace-relative). */
export function matchingInstructionsForFile(
	instructions: readonly InstructionItem[],
	activeRelPath: string,
): InstructionItem[] {
	const rel = activeRelPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
	if (!rel) return [];
	return instructions.filter((inst) => Boolean(inst.applyTo?.trim()) && matchesApplyToGlob(rel, inst.applyTo!));
}

const CODE_FILE_RE = /\.(ssl|srvscr|ds|sql|ddl|pks|pkb|xfd|xml|js|ts|css|html)$/i;

/** Per-session tracker of already-sent context slices (key -> contentHash) so unchanged context is skipped and edited context re-sends cleanly. */
let sentContext: { session: string | null; root: string | null; hashes: Map<string, string> } = {
	session: null,
	root: null,
	hashes: new Map(),
};
let lastWorkspaceKey: string | null = null;
let lastWorkspaceRoot: string | null = null;

/** Prunes any attached file chips whose workspace folder was removed in a live multi-root edit (Defect 4.2). */
export function pruneAttachedFilesForWorkspace(ws: Workspace | null = snapshot(state).workspace) {
	const cur = snapshot(agentCtx).attachedFiles;
	if (!cur.length) return;
	const kept = !ws ? [] : cur.filter((f) => isInsideWorkspace(f.path, ws));
	if (kept.length !== cur.length) {
		setAgentCtx((s) => {
			s.attachedFiles = kept;
		});
	}
}

/** True when `path` is inside an open workspace folder and its folder-relative path contains no hidden dotfile or traversal segment. */
function isAllowedWorkspaceFile(path: string, ws: Workspace | null = snapshot(state).workspace): boolean {
	if (!ws || !isInsideWorkspace(path, ws)) return false;
	const owner = folderForPath(path, ws);
	const ownerRel = owner ? relativeTo(owner.path, path).replace(/\\/g, "/") : relativeInWorkspace(path, ws).replace(/\\/g, "/");
	return isAllowedContextPath(ownerRel);
}

/** Evaluates whether `modelRefStr` is non-local using reactive `effectiveAgentModels` and `isLocalModelRef` (B8, Defect 2). */
export function configuredPaidModelFor(
	modelRefStr: string,
	models: readonly AgentModel[],
	ownModels?: readonly string[],
): boolean {
	const parsed = parseModelRef(modelRefStr);
	if (!parsed) return false;
	const effective = effectiveAgentModels(models, ownModels);
	const listed = effective.find((m) => parseModelRef(modelRef(m))?.normalized === parsed.normalized);
	if (listed) return !listed.local;
	return !isLocalModelRef(modelRefStr, ownModels);
}

/**
 * Enter sends, as in VS Code's chat, and so does Ctrl/Cmd+Enter; Shift+Enter and Alt+Enter make a line (ADR 0109). An
 * Enter that ends what an input method writes, and one that is held down, send nothing (C2-08).
 */
export function shouldSendOnComposerKeyDown(e: {
	key: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	shiftKey?: boolean;
	altKey?: boolean;
	repeat?: boolean;
	isComposing?: boolean;
	keyCode?: number;
}): boolean {
	if (e.isComposing || e.keyCode === 229 || e.repeat) return false;
	return e.key === "Enter" && !e.shiftKey && !e.altKey;
}

/** True only while the same workspace identity remains open with no intervening full workspace reset (C2-01, C2-09). */
function sameWorkspaceSession(startKey: string | null, startRoot: string | null, startResetEpoch: number): boolean {
	if (workspaceResetEpoch() !== startResetEpoch) return false;
	const wsNow = snapshot(state).workspace;
	const curKey = workspaceKey(wsNow);
	const curKeyCanon = curKey ? canonical(curKey) : null;
	if (curKeyCanon === startKey) return true;
	// Allow live in-place `Save Workspace As…` migration (Primary unchanged, thread key migrated).
	const curRootCanon = wsNow?.root ? canonical(wsNow.root) : null;
	return Boolean(startRoot && curRootCanon === startRoot && curKeyCanon !== null && activeThreadWorkspaceKey() === curKeyCanon);
}

/** Resolves the Primary project docs root (`docs/` or configured `project.docs`) for read-only subfolder checks (C2-02). */
function primaryDocsRoot(ws: Workspace | null = state.workspace): string {
	const root = ws?.root;
	if (!root) return "";
	const docsParts = (state.project?.docs ?? "docs").split(/[\\/]/).filter((part) => part && part !== ".");
	return joinPath(root, ...docsParts);
}

type DocWriteArea = "specs" | "plans" | "tickets" | "decisions" | "questions" | "reference" | "snippets";

/** Resolves the Primary target folder for a project-doc capture/export area (C2-02). */
export function primaryDocTargetDir(area: DocWriteArea, ws: Workspace | null = state.workspace): string {
	const root = ws?.root;
	if (!root) return "";
	if (area === "plans") {
		const planParts = (state.project?.plans ?? "design").split(/[\\/]/).filter((part) => part && part !== ".");
		return joinPath(root, ...planParts);
	}
	const docsDir = primaryDocsRoot(ws);
	if (!docsDir) return "";
	if (area === "specs") return joinPath(docsDir, DOC_FOLDERS.specs);
	if (area === "tickets") return joinPath(docsDir, DOC_FOLDERS.tickets);
	return joinPath(docsDir, DOC_FOLDERS.knowledge, area);
}

/** True when Primary OR the nested target doc folder (e.g. `docs/specs/`, `docs/knowledge/decisions/`) is read-only (C2-02). */
export function isDocAreaReadOnly(area: DocWriteArea, ws: Workspace | null = state.workspace): boolean {
	if (isPrimaryReadOnly(ws)) return true;
	const dir = primaryDocTargetDir(area, ws);
	return Boolean(dir && isPathReadOnly(dir, ws));
}

/** Builds the Export QuickPick menu items, omitting Primary or nested-RO doc targets while keeping Copy formatted thread (B6, Q4, C2-02). */
export function buildExportThreadItems(
	ticketKey: string,
	primaryRo: boolean,
	targetRo?: { question?: boolean; decision?: boolean; ticket?: boolean },
) {
	const questionRo = primaryRo || Boolean(targetRo?.question);
	const decisionRo = primaryRo || Boolean(targetRo?.decision);
	const ticketRo = primaryRo || Boolean(targetRo?.ticket);
	const writeItems = [
		...(!questionRo
			? [
					{
						label: "Save as Question (docs/knowledge/questions/)",
						value: "question" as const,
						detail: "Create a new knowledge-base Question note",
						icon: "question" as const,
					},
				]
			: []),
		...(!decisionRo
			? [
					{
						label: "Save as Decision",
						value: "decision" as const,
						detail: "Create a numbered decision where the project keeps them",
						icon: "lightbulb" as const,
					},
				]
			: []),
		...(ticketKey && !ticketRo
			? [
					{
						label: `Append to ${ticketKey} ticket notes`,
						value: "ticket" as const,
						detail: `Append dated Q&A summary to ${ticketKey}`,
						icon: "checklist" as const,
					},
				]
			: []),
	];
	const allLocked = writeItems.length === 0;
	return [
		...writeItems,
		{
			label: "Copy formatted thread as Markdown",
			value: "copy" as const,
			detail: allLocked
				? primaryRo
					? "Copy clean Q&A Markdown to clipboard (Primary folder is read-only)"
					: "Copy clean Q&A Markdown to clipboard (target document folders are read-only)"
				: "Copy clean Q&A Markdown to clipboard",
			icon: "copy" as const,
			divide: !allLocked,
		},
	];
}

/** Aggregates ticket Git commits across all open workspace Git repos, deduped by SHA and sorted newest-first (Q3). */
export async function aggregateReleaseNotesCommits(
	ticketKey: string,
	openRepos: readonly WorkspaceGitRepo[],
	fetchLog: (key: string, limit: number, repoRoot?: string) => Promise<TicketGitCommit[]> = (k, lim, r) => backend.gitTicketLog(k, lim, r),
): Promise<TicketGitCommit[]> {
	const activeRepos = openRepos.filter((r) => Boolean(r.status));
	const rawLists =
		activeRepos.length > 0
			? await Promise.all(activeRepos.map((repo) => fetchLog(ticketKey, 25, repo.root).catch(() => [])))
			: [await fetchLog(ticketKey, 25).catch(() => [])];
	const bySha = new Map<string, TicketGitCommit>();
	for (const list of rawLists) {
		for (const c of list) {
			if (!bySha.has(c.sha)) bySha.set(c.sha, c);
		}
	}
	return [...bySha.values()].sort((a, b) => b.time - a.time).slice(0, 25);
}

/** Resets all workspace-scoped Agent context & session state whenever the workspace identity changes (preserving in-place migration on Save Workspace As…; B2, Q1). */
function ensureAgentWorkspace(): boolean {
	const ws = snapshot(state).workspace;
	const rawKey = workspaceKey(ws);
	const curKey = rawKey ? canonical(rawKey) : null;
	const curRoot = ws?.root ? canonical(ws.root) : null;
	if (curKey === lastWorkspaceKey) {
		lastWorkspaceRoot = curRoot;
		pruneAttachedFilesForWorkspace(ws);
		return false;
	}
	if (curKey && curRoot && curRoot === lastWorkspaceRoot && activeThreadWorkspaceKey() === curKey) {
		lastWorkspaceKey = curKey;
		setAgentCtx((s) => {
			s.root = curKey;
		});
		if (sentContext.root !== null) sentContext.root = curKey;
		setSentTick((n) => n + 1);
		return false;
	}
	lastWorkspaceKey = curKey;
	lastWorkspaceRoot = curRoot;
	preparingEpoch++;
	preparingLock = false;
	setPreparing(false);
	setPendingDraft((cur) => (cur && cur.originRoot !== (rawKey ?? "") ? null : cur));
	setActiveReplyIndex(undefined);
	setDraft("");
	setNotSent("");
	setWaiting([]);
	setWithSelection(true);
	setPersonaModelHint("");
	setRuntimeAgents([]);
	setRuntimeSkills([]);
	setRuntimeCommands([]);
	setLatestCustomSnap(null);
	setAgentCtx((s) => {
		s.root = curKey;
		s.pickedTicket = null;
		s.withDiagnostics = true;
		s.withSchema = false;
		s.withRefTables = true;
		s.withRegistries = false;
		s.withState = false;
		s.withGitDiff = false;
		s.withGoverningDocs = false;
		s.attachedFiles = [];
		s.attachedSkills = [];
		s.activeCustomAgent = null;
	});
	sentContext = { session: null, root: curKey, hashes: new Map() };
	syncWorkspaceThreads(curKey, rawKey);
	setSentTick((n) => n + 1);
	return true;
}

// Reset all module-level Agent context, draft, pending handoff, and preparing state on every full workspace
// switch/close — including same-Primary `[A, B] -> [A, C]` and `A -> A` resets even while unmounted (C2-01).
onWorkspaceFullReset(() => {
	lastWorkspaceKey = null;
	lastWorkspaceRoot = null;
	preparingEpoch++;
	preparingLock = false;
	setPreparing(false);
	setPendingDraft(null);
	setActiveReplyIndex(undefined);
	lent = null;
	setDraft("");
	setNotSent("");
	setWaiting([]);
	setWithSelection(true);
	setPersonaModelHint("");
	setRuntimeAgents([]);
	setRuntimeSkills([]);
	setRuntimeCommands([]);
	setLatestCustomSnap(null);
	setAgentCtx((s) => {
		s.root = null;
		s.pickedTicket = null;
		s.withDiagnostics = true;
		s.withSchema = false;
		s.withRefTables = true;
		s.withRegistries = false;
		s.withState = false;
		s.withGitDiff = false;
		s.withGoverningDocs = false;
		s.attachedFiles = [];
		s.attachedSkills = [];
		s.activeCustomAgent = null;
	});
	sentContext = { session: null, root: null, hashes: new Map() };
	setSentTick((n) => n + 1);
	setWsResetTick((n) => n + 1);
});

/** How long the panel waits after a key or a cursor move before it works out its context again. */
const CONTEXT_SETTLE_MS = 250;

/**
 * The ticket this conversation was last asked about, by its name or by a draft that was made for it, with the
 * conversation and the active ticket of that time. A follow-up seldom names it again. Another ticket made the active one
 * since is the person's later word, and goes before it.
 */
const [askedTicket, setAskedTicket] = createSignal<{ ticket: string; epoch: number; active: string } | null>(null);
const talkedTicket = (question: string, files: readonly DocFile[], active: string): string => {
	const named = ticketNamedIn(question, files);
	if (named) return named;
	const asked = askedTicket();
	return asked && asked.epoch === chatSessionEpoch() && asked.active === active ? asked.ticket : "";
};

/** Makes a ticket the one that goes along, as a draft handed over for it asks. */
export function goesWithTicket(ticket: string) {
	setAgentCtx((s) => {
		s.pickedTicket = ticket;
	});
	setWithWork(true);
	remember("agent.withWork", "yes");
}

/** Auto-detected ticket (reactive): the one the question or its conversation names > explicit workspace activeTicket > file-specific ticket > single in-progress ticket. */
function resolvedAutoTicket(): string {
	const active = state.settings.activeTicket?.trim() ?? "";
	return talkedTicket(draft(), docs(), active) || active || ticketForFile(docs(), activePath(), state.workspace?.root) || ticketAtHand();
}

/** Auto-detected ticket (imperative): reads unflushed `snapshot(state)` so workspace/tab/setting switches are seen immediately. */
function resolvedAutoTicketNow(question = untrack(draft)): string {
	const cur = snapshot(state);
	const root = cur.workspace?.root;
	const curPath = cur.groups[cur.activeGroup]?.active ?? null;
	const allDocs = untrack(docs);
	const scopedDocs = root ? allDocs.filter((d) => isInside(root, d.path)) : allDocs;
	const explicit = cur.settings.activeTicket?.trim() ?? "";
	const talked = untrack(() => talkedTicket(question, scopedDocs, explicit));
	if (talked) return talked;
	if (explicit) return explicit;
	const byFile = ticketForFile(scopedDocs, curPath, root);
	if (byFile) return byFile;
	if (curPath) {
		const openDoc = documents.get(curPath);
		if (openDoc && !openDoc.binary) {
			if (curPath.toLowerCase().endsWith(".plan.json")) {
				const t = parsePlan(openDoc.model.getValue()).plan?.ticket;
				if (typeof t === "string" && t.trim()) return t.trim();
			} else if (/\.(md|markdown)$/i.test(curPath)) {
				const { values } = frontMatter(openDoc.model.getValue());
				const fromOpen = many(values.ticket)[0] ?? many(values.tickets)[0] ?? "";
				if (fromOpen) return fromOpen;
			}
		}
	}
	return listedTicketAtHand(scopedDocs, curPath);
}

/** Current ticket & extra-context options configured in the Agent panel (honored by `Ctrl+Alt+I` too). */
export function currentAgentContext(): { includeWork: boolean; ticket: string; workOptions: WorkTextOptions } {
	ensureAgentWorkspace();
	const ctx = snapshot(agentCtx);
	const picked = ctx.pickedTicket;
	const auto = resolvedAutoTicketNow();
	const ticket = picked === null ? auto : picked;
	const includeWork = Boolean(ticket) && (picked !== null || untrack(withWork));
	const ws = snapshot(state).workspace;
	const safeFiles = !ws
		? []
		: ctx.attachedFiles.filter((f) => {
				if (!isInsideWorkspace(f.path, ws)) return false;
				const owner = folderForPath(f.path, ws);
				const ownerRel = owner ? relativeTo(owner.path, f.path) : relativeInWorkspace(f.path, ws);
				return isAllowedContextPath(ownerRel);
			});
	return {
		includeWork,
		ticket,
		workOptions: {
			includeSchema: ctx.withSchema,
			includeRegistries: ctx.withRegistries,
			includeState: ctx.withState,
			ticketFiles: safeFiles,
		},
	};
}

/** Human-readable status text for each Tidy step state. */
const STEP_LABEL: Record<string, string> = {
	pending: "Pending",
	running: "Running",
	review: "In review",
	accepted: "Accepted",
	rejected: "Rejected",
	unchanged: "Unchanged",
	failed: "Failed",
};

/** A step's state as a mark: not yet, under way, waiting to be looked at, taken, turned down, nothing to change, failed. */
const STEP_ICON: Record<string, IconName> = { pending: "circle-outline", running: "sync", review: "eye", accepted: "pass-filled", rejected: "close", unchanged: "dash", failed: "error" };

/** The most of a procedure that goes with a question, as much as of an attached file. */
const PROCEDURE_CHARS = 3500;
/** The most of the list of the project's scripts, some thirty names; more on a model with more room. */
const SCRIPT_NAMES_CHARS = 1200;

/** At the end of what is said of a procedure of which only the beginning goes along: how much of it that is, which another model has another room for. */
const cutShort = (sent: number) => `, first ${sent} characters`;
const CUT_SHORT = /^procedure ([^,]+),.*, first (\d+) characters$/;

/** `script` is the whole script's text, when the code is one procedure of it and the model has room for the rest too. */
type QuestionCode = { label: string; code: string; script?: string; /** The text of the script, where the code is all of it. */ whole?: string };

/** Where the user is when they ask. Taken at once: the agent may have to start first, and they can go to another file meanwhile. */
/** Where a question is asked: the selection, or the place of the cursor. */
type AskedAt = { selected: { label: string; code: string } | null; model: monaco.editor.ITextModel | null; at: monaco.IPosition | null };
function askedAt(): AskedAt {
	const editor = activeLiveEditor() ? null : activeEditor();
	return { selected: selectionContext(), model: editor?.getModel() ?? null, at: editor?.getPosition() ?? null };
}

/**
 * The code that goes with a question: the selection, or with nothing selected the procedure the cursor is in. Outside
 * any procedure it is the whole script, when that is no longer than a procedure may be: older scripts do their work in
 * their own lines, and a question asked there went without the code it was about.
 */
export async function codeForQuestion(asked = askedAt()): Promise<QuestionCode | null> {
	const { selected, model, at } = asked;
	if (selected || !model || !at || model.isDisposed() || model.getLanguageId() !== "ssl") return selected;
	const { Function: procedure, Method: method } = monaco.languages.SymbolKind;
	const inside = (list: monaco.languages.DocumentSymbol[]): monaco.languages.DocumentSymbol | undefined => {
		for (const symbol of list) {
			if (at.lineNumber < symbol.range.startLineNumber || at.lineNumber > symbol.range.endLineNumber) continue;
			return symbol.kind === procedure || symbol.kind === method ? symbol : inside(symbol.children ?? []);
		}
	};
	const found = inside(await lspSession.documentSymbols(model).catch(() => []));
	if (model.isDisposed()) return null;
	const most = room(PROCEDURE_CHARS, budgetNow());
	const script = model.getValue();
	if (!found) return script.trim() && script.length <= most ? { label: `the whole script, lines 1-${model.getLineCount()}`, code: script, whole: script } : null;
	const { startLineNumber, endLineNumber } = found.range;
	const code = model.getValueInRange({ startLineNumber, startColumn: 1, endLineNumber, endColumn: model.getLineMaxColumn(endLineNumber) });
	const sent = cut(code, most);
	const label = `procedure ${found.name}, lines ${startLineNumber}-${endLineNumber}${sent === code ? "" : cutShort(most)}`;
	// Only to a model with room to spare: to a small one the rest would push out what the user chose to send.
	const whole = sent.trim() === script.trim();
	return { label, code: sent, ...(whole ? { whole: script } : budgetNow().scale > 1 && script.length <= most ? { script } : {}) };
}

/**
 * The code that would go with a question now, asked again as the cursor, the text, the file or the editor changes: what
 * is said beside the question is then what `codeForQuestion` finds when it is sent. An editor that was away behind a
 * review is another one when it is back.
 */
export function followCode(on: () => boolean) {
	// Separate content edits from cursor-selection moves so moving the cursor never triggers gitDiff/disk reads.
	const [contentEdited, setContentEdited] = createSignal(0);
	const [selectionMoved, setSelectionMoved] = createSignal(0);
	const doc = createMemo(() => activeDoc());
	createEffect(
		() => [doc(), editorsFiled(), activeEditor()] as const,
		([doc, , editor]) => {
			// Told once typing or moving pauses, not at each key: what reads these looks through the whole file (the
			// tables a script names, the context's size), which on every key of a large script held up the typing.
			let edited: ReturnType<typeof setTimeout> | undefined;
			let moved: ReturnType<typeof setTimeout> | undefined;
			const move = () => {
				clearTimeout(moved);
				moved = setTimeout(() => setSelectionMoved((n) => n + 1), CONTEXT_SETTLE_MS);
			};
			const d1 = doc?.model.onDidChangeContent(() => {
				clearTimeout(edited);
				edited = setTimeout(() => setContentEdited((n) => n + 1), CONTEXT_SETTLE_MS);
			});
			const d2 = editor?.onDidChangeCursorSelection(move);
			// A new editor is given its file and its place just after.
			move();
			return () => {
				clearTimeout(edited);
				clearTimeout(moved);
				d1?.dispose();
				d2?.dispose();
			};
		},
	);
	const [codeToSend] = createAsyncQuery(
		// The model too: a larger one takes a script that a smaller one is not sent.
		() => (on() ? ([activePath(), editorsFiled(), contentEdited(), selectionMoved(), liveSelectionVersion(), budgetFollowed()] as const) : null),
		() => untrack(() => codeForQuestion()),
	);
	return { contentEdited, selectionMoved, codeToSend };
}

/** What goes with a question, said before it is sent: "procedure DaysLeft, lines 40-58, of LotRules.ssl", or that nothing does. */
export const codeSaid = (code: { label: string; script?: string } | null | undefined, path: string | null | undefined): string =>
	code ? `${code.label}, of ${baseName(path ?? "")}${code.script ? ", and the rest of the script" : ""}` : NO_CODE;
export const NO_CODE = "No code goes with this question";
/** Outside a procedure the whole script goes if the model has room for it, and that is known once opencode has listed the models. */
const NOT_YET_KNOWN = "The whole script goes with it, if the model has room";

const linesSaid = ({ startLineNumber: from, endLineNumber: to }: { startLineNumber: number; endLineNumber: number }) => (from === to ? `line ${from}` : `lines ${from}-${to}`);

/** The selection in the editor in front, if there is one. */
export function selectionContext(): { label: string; code: string } | null {
	const live = activeLiveEditor();
	if (live) {
		const sel = live.getSelection();
		if (!sel.isEmpty()) return { label: linesSaid(sel), code: live.getSelectedText() };
		return null;
	}
	const editor = activeEditor();
	const model = editor?.getModel();
	if (!editor || !model) return null;
	const selection = editor.getSelection();
	if (selection && !selection.isEmpty()) return { label: linesSaid(selection), code: model.getValueInRange(selection) };
	return null;
}

/**
 * Where the names of tables are looked for: the selection where there is one, as `selectionContext` finds it, and
 * the whole of the document if not. A Markdown editor gives its text as it is; a code editor gives its model, so
 * that the text can be read without its comments (`searchableText`: a table named only in a comment is not used).
 */
function tableSearchPlace(doc: { model: monaco.editor.ITextModel; binary?: unknown } | undefined): { text: string } | { model: monaco.editor.ITextModel; selection: monaco.Selection | null } | null {
	const live = activeLiveEditor();
	if (live) {
		if (!live.getSelection().isEmpty()) return { text: live.getSelectedText() };
	} else {
		const editor = activeEditor();
		const model = editor?.getModel();
		const selection = editor?.getSelection();
		if (model && !model.isDisposed() && selection && !selection.isEmpty()) return { model, selection };
	}
	return doc && !doc.binary && !doc.model.isDisposed() ? { model: doc.model, selection: null } : null;
}

async function readForPrompt(path: string, rootOverride?: string): Promise<string | null> {
	const root = rootOverride ?? snapshot(state).workspace?.root;
	if (!root || !isInside(root, path)) return null;
	const rel = relativeTo(root, path).replace(/\\/g, "/");
	if (!isAllowedContextPath(rel)) return null;
	const open = documents.get(canonical(path));
	if (open) return open.model.getValue();
	return backend.read(path).then((f) => (f.binary ? null : f.text)).catch(() => null);
}

/** Reads an attached file from ANY open workspace folder (Primary or secondary) after enforcing dotfile guards (B1). */
async function readWorkspaceFileForPrompt(path: string, ws: Workspace | null = snapshot(state).workspace): Promise<string | null> {
	if (!ws || !isInsideWorkspace(path, ws)) return null;
	const owner = folderForPath(path, ws);
	if (!owner) return null;
	const rel = relativeTo(owner.path, path).replace(/\\/g, "/");
	if (!isAllowedContextPath(rel)) return null;
	const open = documents.get(canonical(path));
	if (open) return open.model.getValue();
	return backend.read(path).then((f) => (f.binary ? null : f.text), () => null);
}

/** Builds ticket-filtered registry rows when a ticket is active, or a compact registry index when standalone. */
async function buildRegistrySlice(all: DocFile[], ticketKey: string, rootOverride?: string): Promise<string> {
	const regs = all.filter((d) => d.group === "registries" && /\.(csv|tsv|tab)$/i.test(d.name));
	if (!regs.length) return "";
	if (ticketKey) {
		const ticketLower = ticketKey.toLowerCase();
		const knownSet = new Set([ticketLower]);
		const parts: string[] = [];
		for (const reg of regs) {
			const csvText = await readForPrompt(reg.path, rootOverride);
			if (!csvText) continue;
			const parsed = parseCsv(csvText, { prefer: csvDelimiterForPath(reg.path) });
			const tCol = ticketColumn(parsed);
			if (tCol < 0) continue;
			const matched = parsed.rows.filter((cells) =>
				keysIn(cells[tCol]?.text ?? "", knownSet).some((k) => k.toLowerCase() === ticketLower),
			);
			if (!matched.length) continue;
			const headers = parsed.header.map((c) => c.text.trim());
			parts.push(
				`REGISTRY ${registryTitle(reg.name)} (rows for ${ticketKey}):\n` +
					headers.join(" | ") +
					"\n" +
					matched.slice(0, 15).map((r) => headers.map((_, i) => (r[i]?.text ?? "").replace(/\s+/g, " ")).join(" | ")).join("\n") +
					(matched.length > 15 ? `\n… and ${matched.length - 15} more rows` : ""),
			);
		}
		if (parts.length) return parts.join("\n\n");
	}
	return (
		"PROJECT REGISTRIES:\n" +
		regs
			.slice(0, 10)
			.map((d) => `- ${registryTitle(d.name)} (${d.rows ?? 0} rows)`)
			.join("\n") +
		(regs.length > 10 ? `\n- … and ${regs.length - 10} more registries` : "")
	);
}

type GoverningContextItem = {
	file: DocFile;
	reason: string;
	forFiles: string[];
};

/**
 * Collects unique governing docs (`docsGoverningFile()`) for the active code/SQL file and
 * modified Git code/SQL files across ALL open workspace roots — even when they belong to
 * another ticket or when no ticket is active (Q3).
 */
export function collectGoverningDocsForContext(
	allDocs: readonly DocFile[],
	root: string,
	activeFile: string | null | undefined,
	gitStatusOverride?: ReturnType<typeof gitStatus>,
	wsOverride?: Workspace | null,
	gitReposOverride?: readonly WorkspaceGitRepo[],
): GoverningContextItem[] {
	if (!root) return [];
	const ws = wsOverride !== undefined ? wsOverride : snapshot(state).workspace;
	const candidates: string[] = [];
	const seenCode = new Set<string>();
	const addCode = (p?: string | null) => {
		if (!p) return;
		if (ws ? !isInsideWorkspace(p, ws) : !isInside(root, p)) return;
		const k = canonical(p);
		if (seenCode.has(k)) return;
		seenCode.add(k);
		candidates.push(p);
	};
	if (activeFile && CODE_FILE_RE.test(activeFile)) addCode(activeFile);
	const repos = gitReposOverride !== undefined ? gitReposOverride : gitRepos();
	if (repos && repos.length > 0) {
		for (const repo of repos) {
			for (const f of repo.status?.files ?? []) {
				if (CODE_FILE_RE.test(f.path)) addCode(f.path);
			}
		}
	} else {
		const st = gitStatusOverride !== undefined ? gitStatusOverride : gitStatus();
		if (st) {
			for (const f of st.files) {
				if (CODE_FILE_RE.test(f.path)) addCode(f.path);
			}
		}
	}
	if (!candidates.length && activeFile) addCode(activeFile);

	const byDoc = new Map<string, GoverningContextItem>();
	for (const codePath of candidates) {
		const ownerRoot = (ws && folderForPath(codePath, ws)?.path) ?? root;
		const relCode = (ws && (ws.folders?.length ?? 0) > 1 ? relativeInWorkspace(codePath, ws) : relativeTo(root, codePath)).replace(/\\/g, "/");
		for (const g of docsGoverningFile(allDocs, codePath, ownerRoot)) {
			const dk = canonical(g.file.path);
			const prev = byDoc.get(dk);
			if (!prev) {
				byDoc.set(dk, { file: g.file, reason: g.reason, forFiles: [relCode] });
			} else if (!prev.forFiles.includes(relCode)) {
				prev.forFiles.push(relCode);
			}
		}
	}
	return [...byDoc.values()].slice(0, 6);
}

function formatGoverningDocExcerpt(doc: DocFile, raw: string, budget: ContextBudget): string {
	const clean = raw.replace(/\r\n/g, "\n").trim();
	if (doc.path.toLowerCase().endsWith(".plan.json")) {
		return summarizePlanForPrompt(clean) ?? cut(clean, room(1400, budget));
	}
	const body = frontMatter(clean).body.trim();
	return cut(body || clean, room(1800, budget));
}

/** Resolves the Git repository owning `activeFile`, falling back to Primary (Q3). */
export function resolveGitDiffRepo(
	activeFile: string | null | undefined,
	ws: Workspace | null | undefined,
	reposOverride?: readonly WorkspaceGitRepo[],
): WorkspaceGitRepo | null {
	const list = reposOverride ?? gitRepos();
	if (list && list.length > 0) {
		if (activeFile) {
			let best: WorkspaceGitRepo | null = null;
			let bestLen = -1;
			for (const repo of list) {
				const roots = repo.folderRoots?.length ? repo.folderRoots : [repo.root];
				for (const r of roots) {
					if (isInside(r, activeFile) && r.length > bestLen) {
						best = repo;
						bestLen = r.length;
					}
				}
			}
			if (best?.status) return best;
		}
		if (ws?.root) {
			const primaryCanon = canonical(ws.root);
			const primaryRepo = list.find(
				(r) => canonical(r.root) === primaryCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === primaryCanon)),
			);
			if (primaryRepo?.status) return primaryRepo;
		}
		return list.find((r) => Boolean(r.status)) ?? null;
	}
	return repoForPath(activeFile);
}

/** Fetches compact staged + unstaged unified diff scoped to the active file's Git repo (fallback Primary, labelling repo in multi-root; Q3). */
export async function buildGitDiffSlice(
	activeFile?: string | null,
	ws?: Workspace | null,
	reposOverride?: readonly WorkspaceGitRepo[],
): Promise<string> {
	const budget = budgetNow();
	const fit = (text: string, limit: number) => cut(text, room(limit, budget));
	const targetRepo = resolveGitDiffRepo(activeFile, ws, reposOverride);
	const repoRoot = targetRepo?.root;
	const [stagedDiff, unstagedDiff] = await Promise.all([
		backend.gitDiff({ staged: true, maxBytes: room(24000, budget), ...(repoRoot ? { repoRoot } : {}) }).catch(() => ""),
		backend.gitDiff({ maxBytes: room(24000, budget), ...(repoRoot ? { repoRoot } : {}) }).catch(() => ""),
	]);
	const label = ws && (ws.folders?.length ?? 0) > 1 && targetRepo?.name ? ` (${targetRepo.name})` : "";
	const chunks: string[] = [];
	if (stagedDiff.trim()) chunks.push(`STAGED GIT DIFF${label}:\n${wrapInCodeFence(fit(stagedDiff.trim(), 5500), "diff")}`);
	if (unstagedDiff.trim()) chunks.push(`UNSTAGED GIT DIFF${label}:\n${wrapInCodeFence(fit(unstagedDiff.trim(), 5500), "diff")}`);
	if (!chunks.length) return "";
	return fit(chunks.join("\n\n"), 9500);
}

type PreparedContext = PreparedContextResult;
type ExtraContextFlags = {
	withDiagnostics?: boolean;
	withGitDiff: boolean;
	withGoverningDocs: boolean;
	withRefTables: boolean;
};

type PreparedContextSnapshot = {
	root?: string;
	workspace?: Workspace | null;
	allDocs?: readonly DocFile[];
	activePath?: string | null;
	activeDoc?: ReturnType<typeof activeDoc>;
	activeDiagnostics?: readonly DiagnosticLike[];
	gitStatus?: ReturnType<typeof gitStatus>;
	gitRepos?: readonly WorkspaceGitRepo[];
	activeCustomAgent?: AgentContextState["activeCustomAgent"];
	attachedSkills?: AgentContextState["attachedSkills"];
	matchingRules?: readonly InstructionItem[];
	runtimeAgentIds?: ReadonlySet<string>;
	runtimeSkillIds?: ReadonlySet<string>;
	/** The whole script a question's procedure is from (`QuestionCode`). */
	script?: string;
	question?: string;
};

/**
 * Computes the exact pending context delta (persona/skills, applyTo rules, live LSP diagnostics,
 * ticket work, Git diff, governing docs, schema, referenced tables, registries, STATE.md, attached files)
 * with content-hash change detection and an incremental budget for the model in use (`budgetNow`)
 * so slices that don't fit are never marked sent.
 */
async function prepareContextDelta(
	ticket: string,
	workOpts: WorkTextOptions,
	alreadySent: ReadonlyMap<string, string>,
	flags: ExtraContextFlags = (() => {
		const ctx = snapshot(agentCtx);
		return {
			withDiagnostics: ctx.withDiagnostics,
			withGitDiff: ctx.withGitDiff,
			withGoverningDocs: ctx.withGoverningDocs,
			withRefTables: ctx.withRefTables,
		};
	})(),
	contextSnapshot?: PreparedContextSnapshot,
): Promise<PreparedContext> {
	const curState = snapshot(state);
	const ctxNow = snapshot(agentCtx);
	const wsNow = contextSnapshot?.workspace !== undefined ? contextSnapshot.workspace : curState.workspace;
	const root = contextSnapshot?.root ?? (wsNow?.root ?? "");
	const all = (contextSnapshot?.allDocs ?? untrack(docs)).filter((d) => d.exists && !isCatalog(d));
	const activePathNow = contextSnapshot !== undefined ? (contextSnapshot.activePath ?? null) : (curState.groups[curState.activeGroup]?.active ?? null);
	const activeDocNow = contextSnapshot !== undefined ? contextSnapshot.activeDoc : (activePathNow ? documents.get(activePathNow) : undefined);
	const gitStatusNow = contextSnapshot !== undefined ? contextSnapshot.gitStatus : untrack(gitStatus);
	const gitReposNow = contextSnapshot !== undefined ? contextSnapshot.gitRepos : untrack(gitRepos);
	const customAgent = contextSnapshot?.activeCustomAgent !== undefined ? contextSnapshot.activeCustomAgent : ctxNow.activeCustomAgent;
	const attachedSkills = contextSnapshot?.attachedSkills !== undefined ? contextSnapshot.attachedSkills : ctxNow.attachedSkills;
	const runtimeAgentIds = contextSnapshot?.runtimeAgentIds;
	const runtimeSkillIds = contextSnapshot?.runtimeSkillIds;
	const activeRelForRules =
		activePathNow && wsNow && isInsideWorkspace(activePathNow, wsNow)
			? relativeInWorkspace(activePathNow, wsNow).replace(/\\/g, "/")
			: activePathNow && root && isInside(root, activePathNow)
				? relativeTo(root, activePathNow).replace(/\\/g, "/")
				: "";
	const matchingRules =
		contextSnapshot?.matchingRules !== undefined
			? contextSnapshot.matchingRules
			: matchingInstructionsForFile(untrack(latestCustomSnap)?.instructions ?? [], activeRelForRules);
	const budget = budgetNow();
	const fit = (text: string, limit: number) => cut(text, room(limit, budget));
	const { addSlice, finish } = createContextAccumulator(alreadySent, budget.total, cut);

	// 0. Selected Custom Agent persona & explicitly attached Skills come first so bulky optional slices never crowd them out (ADR 0053, ADR 0057).
	// When opencode has natively loaded the agent or skill, pass its native ID in `ask()` instead of truncating a duplicate inline copy.
	const agentLoadedNatively = Boolean(customAgent && runtimeAgentIds?.has(customAgent.slug.toLowerCase()));
	if (customAgent && customAgent.path && !agentLoadedNatively) {
		try {
			const res = await backend.customizationRead(customAgent.path);
			const parsed = parseCustomAgentDocument(res.text, customAgent.name);
			if (parsed.body) {
				addSlice(
					`agent:${customAgent.id}`,
					`agent:${parsed.name}`,
					`CUSTOM AGENT PERSONA (${parsed.name}):\n${fit(parsed.body, 3200)}`,
				);
			}
		} catch {
			// Skip if persona file was removed.
		}
	}
	for (const sk of attachedSkills) {
		const isNative =
			(sk.runtimeId && runtimeSkillIds?.has(sk.runtimeId.toLowerCase())) ||
			runtimeSkillIds?.has(sk.id.toLowerCase()) ||
			runtimeSkillIds?.has(sk.name.toLowerCase());
		if (isNative) continue;
		if (!sk.path) continue;
		try {
			const res = await backend.customizationRead(sk.path);
			const parsed = parseSkillDocument(res.text, sk.name);
			if (parsed.body) {
				addSlice(
					`skill:${sk.id}`,
					`skill:${parsed.name}`,
					`AGENT SKILL (${parsed.name}):\n${fit(parsed.body, 3500)}`,
				);
			}
		} catch {
			// Skip if skill file was removed.
		}
	}
	// 0b. File-scoped instruction rules (`applyTo` frontmatter globs) matching the active editor file (ADR 0057).
	for (const inst of matchingRules.slice(0, 4)) {
		try {
			const res = await backend.customizationRead(inst.path);
			const clean = frontMatter(res.text).body.trim() || res.text.trim();
			if (clean) {
				addSlice(
					`rule:${inst.id}`,
					`rule:${inst.name}`,
					`INSTRUCTION RULE (${inst.name}, applyTo: ${inst.applyTo}):\n${fit(clean, 1800)}`,
				);
			}
		} catch {
			// Skip if rule file was removed.
		}
	}

	// 0c. Live diagnostics (errors & warnings) for the active allowed workspace editor file (ADR 0058, DEF-4).
	if (flags.withDiagnostics && activePathNow && isAllowedWorkspaceFile(activePathNow, wsNow)) {
		const rawDiags: readonly DiagnosticLike[] =
			contextSnapshot?.activeDiagnostics !== undefined
				? contextSnapshot.activeDiagnostics
				: activeDocNow && !activeDocNow.binary && !activeDocNow.model.isDisposed()
					? (untrack(() => lspDiagnostics[activeDocNow.model.uri.toString()]) ?? [])
					: [];
		const actionable = rawDiags.filter((d) => d.severity <= 2);
		if (actionable.length > 0) {
			const fileLabel = activeRelForRules || baseName(activePathNow);
			const diagText = formatDiagnosticsForPrompt(actionable, fileLabel, room(25, budget), room(2400, budget));
			if (diagText) {
				addSlice(`diagnostics:${canonical(activePathNow)}`, `diagnostics (${actionable.length})`, diagText);
			}
		}
	}

	// 0d. The script around the procedure a question is about: what it calls, and what calls it, is mostly there.
	if (contextSnapshot?.script && activePathNow) {
		const name = activeRelForRules || baseName(activePathNow);
		addSlice(`script:${canonical(activePathNow)}`, "the rest of the script", `THE WHOLE SCRIPT ${name}, for what the procedure asked about calls and what calls it:\n${wrapInCodeFence(contextSnapshot.script, "ssl")}`);
	}

	// 1. Core ticket work (without standalone toggles so each slice is independently hash-tracked across Turn 1 and Turn 2+).
	const sentByTicket = new Set<string>();
	if (ticket) {
		const ticketKey = `ticket:${ticket.toLowerCase()}`;
		const wf = workFor(all, ticket);
		const work = await untrack(() => workPrompt(ticket, { includeSchema: false, includeRegistries: false, includeState: false, ticketFiles: [], budget }));
		const addedNow = work ? addSlice(ticketKey, work.label, work.text) : false;
		const alreadyCurrent = Boolean(work && work.text.trim() && alreadySent.get(ticketKey) === hashContextText(work.text.trim()));
		if ((addedNow || alreadyCurrent) && wf) {
			sentByTicket.add(canonical(wf.ticket.path));
			for (const s of wf.specs) sentByTicket.add(canonical(s.path));
			for (const p of (wf.plans ?? []).slice(0, 6)) sentByTicket.add(canonical(p.path));
		}
	}

	// 1b. Compact staged + unstaged Git diff scoped to active file's repo (fallback Primary; Q3).
	if (flags.withGitDiff) {
		const diffText = await buildGitDiffSlice(activePathNow, wsNow, gitReposNow);
		if (diffText) addSlice("git-diff", "git diff", diffText);
	}

	// 1c. Governing docs for active / changed code & SQL files across all open workspace roots (Q3).
	if (flags.withGoverningDocs && root) {
		const govItems = collectGoverningDocsForContext(all, root, activePathNow, gitStatusNow, wsNow, gitReposNow);
		for (const item of govItems) {
			const dk = canonical(item.file.path);
			if (sentByTicket.has(dk)) continue;
			const raw = await readForPrompt(item.file.path, root);
			if (raw === null) continue;
			const rel = relativeTo(root, item.file.path).replace(/\\/g, "/");
			const excerpt = formatGoverningDocExcerpt(item.file, raw, budget);
			if (!excerpt) continue;
			addSlice(
				`gov:${dk}`,
				baseName(item.file.path),
				`GOVERNING DOC ${rel} (${item.reason}, for ${item.forFiles.slice(0, 3).join(", ")}):\n${excerpt}`,
			);
		}
	}

	// 2. STATE.md
	if (workOpts.includeState) {
		const stDoc = all.find((d) => d.group === "project" && /^state\.md$/i.test(d.name));
		if (stDoc) {
			const txt = await readForPrompt(stDoc.path, root);
			if (txt?.trim()) {
				addSlice("state", "STATE.md", "PROJECT STATE (STATE.md):\n" + fit(txt.replace(/\r\n/g, "\n").trim(), 1800));
			}
		}
	}

	// 3. Project Schema (with overflow notice past 25)
	if (workOpts.includeSchema) {
		const schemas = all.filter((d) => d.group === "schema");
		if (schemas.length) {
			const shown = schemas.slice(0, 25);
			const more = schemas.length - shown.length;
			const schemaText =
				"PROJECT SCHEMA (summary):\n" +
				shown.map((d) => `- ${d.title || d.name}${d.status ? ` (${d.status})` : ""}${d.summary ? `. ${d.summary}` : ""}`).join("\n") +
				(more > 0 ? `\n- … and ${more} more schema docs` : "");
			addSlice("schema", "schema", schemaText);
		}
	}

	// 3b. The project's tables, those that the code or the question names first. Without them a model makes up its own.
	if (flags.withRefTables) {
		// A project that describes no table has none to send, and the text is not prepared for the search.
		const place = hasSchemaTables(all) ? tableSearchPlace(activeDocNow) : null;
		const code = !place ? "" : "text" in place ? place.text : await searchableText(place.model, place.selection);
		const described = await describedTables(`${code}\n${contextSnapshot?.question ?? ""}`, all, budget, (path) => readForPrompt(path, root));
		const count = described.tables?.length ?? 0;
		// Always in the same order: the same tables are then not sent again when another script is open.
		const said = tablesSaid({ ...described, tables: described.tables?.toSorted((a, b) => byName(a.name, b.name)) });
		if (said.length) addSlice("tables", count ? `${count} ${count === 1 ? "table" : "tables"}` : "table names", said.join("\n"));
	}

	// 3c. Which scripts there are, by path. Asked for a handover or a plan, a model otherwise names scripts nobody wrote.
	// The backend names them from the folder of the code on.
	const codeFolder = root ? resolvePath(root, snapshot(state).project?.code ?? "src") : "";
	const codeFiles = root ? ((await backend.catalogFiles("code").catch(() => null))?.map((path) => resolvePath(codeFolder, path)) ?? null) : null;
	if (codeFiles) addSlice("scripts", codeFiles.length ? `${codeFiles.length} script ${codeFiles.length === 1 ? "name" : "names"}` : "no scripts yet", scriptsSaid(codeFiles.map((path) => relativeTo(root, path).replace(/\\/g, "/")), activeDocNow ? relativeTo(root, activeDocNow.path).replace(/\\/g, "/") : "", room(SCRIPT_NAMES_CHARS, budget)));

	// 4. Project Registries (unified across Turn 1 and Turn 2+: ticket-filtered rows when a ticket is active!).
	if (workOpts.includeRegistries) {
		const regKey = ticket ? `registries:${ticket.toLowerCase()}` : "registries:all";
		const regText = await buildRegistrySlice(all, ticket, root);
		if (regText) addSlice(regKey, "registries", regText);
	}

	// 5. Attached files (strictly guarded inside any open workspace folder and excluding hidden dotfiles; B1).
	for (const tf of workOpts.ticketFiles ?? []) {
		const content = wsNow ? await readWorkspaceFileForPrompt(tf.path, wsNow) : await readForPrompt(tf.path, root);
		if (content !== null) {
			addSlice(
				`file:${canonical(tf.path)}`,
				baseName(tf.rel),
				`ATTACHED FILE ${tf.rel}:\n${fit(content.replace(/\r\n/g, "\n"), 3500)}`,
			);
		}
	}

	// 6. What SSL is and is not, once in a conversation: Tidy and the builds say it, and without it a chat answers in calls
	// SSL does not have. Whatever is in front: asked from a ticket, or with nothing open, a model that was told "a script"
	// wrote Visual Basic. Last, so that it never takes the room of what the user chose to send. A project with the starter
	// pack's rule already sends the same.
	const known = matchingRules.some((r) => /ssl-language-essentials/i.test(r.id));
	// The script a new one is to look like is the first one that was in front: another file is no reason to send it again.
	const told = alreadySent.has("ssl-essentials");
	const beside = told ? undefined : await scriptBeside(codeFiles ?? [], activeDocNow?.path, root);
	const layout = told ? "" : sslLayout(beside);
	// The beginning of a script goes along: which one is said, also where no code was to go with the question.
	if (!told) addSlice("ssl-essentials", `${known ? "script layout" : "SSL essentials"}${beside ? `, how ${baseName(beside.name)} begins` : ""}`, known ? layout : `${SSL_ESSENTIALS_GUARDRAIL}\n\n${layout}`);

	return finish();
}

/** How much of a script shows what the project's scripts look like: its heading and a first procedure. */
const BEGINS_LINES = 40;

/**
 * The beginning of a script that a new one is to look like: the one in front, or the first beside it. An inherited
 * project of forty scripts with short headings got new ones with the long heading of ours, for want of being shown one.
 * One that is empty, as a new file is, shows nothing: the next is taken.
 */
async function scriptBeside(paths: readonly string[], open: string | undefined, root: string): Promise<{ name: string; begins: string; keepsChanges: boolean } | undefined> {
	// A test, or a snippet kept with the documents, is no example of the project's code, in front or not.
	const docs = folderParts(snapshot(state).project?.docs ?? "docs");
	const isExample = (path: string) => /\.ssl$/i.test(path) && !isTestScript(path) && !(docs.length && isInside(joinPath(root, ...docs), path));
	const scripts = paths.filter(isExample);
	const inOrder = new Set([...(open && isExample(open) ? [open] : []), ...scripts.filter((each) => open && isInside(dirName(open), each)), ...scripts]);
	const read = await Promise.all([...inOrder].slice(0, 8).map(async (path) => ({ path, lines: ((await readForPrompt(path, root)) ?? "").split(/\r?\n/).slice(0, BEGINS_LINES) })));
	const keepsChanges = read.some(({ lines }) => countHistoryEntries(lines) > 0);
	for (const { path, lines } of read) {
		const begins = lines.join("\n").trim().slice(0, 2400);
		if (begins) return { name: relativeTo(root, path).replace(/\\/g, "/"), begins, keepsChanges };
	}
	return undefined;
}

/**
 * Whether the agent works on the open files with the app's own tools (ADR 0076). A model that cannot use tools, and an
 * opencode that will not have them, answer in words and blocks of code, which the review puts in their place.
 */
let toolsRefused = false;
async function worksInEditors(): Promise<boolean> {
	const { status, models } = snapshot(agent);
	if (status.state !== "ready") return false;
	const chosen = parseModelRef(currentModelNow())?.normalized;
	const model = models.find((m) => `${m.providerID}/${m.id}`.toLowerCase() === chosen);
	if (!model?.tools) return false;
	const given = await backend.agent("editorTools", []).catch(() => false);
	if (given !== true && !toolsRefused) log("opencode did not take the editor's tools: the agent answers in the conversation, and Review change puts its code in place.", "agent", "info");
	toolsRefused = given !== true;
	return given === true;
}

/** How other scripts reach the one asked about, which nothing in its text says. Tests written without it called themselves. */
function calledFromOutside(file: string): string | undefined {
	const code = snapshot(state).project?.code ?? "";
	if (/\.ds$/i.test(file)) return `It is run from a script as ${runDataSource(file, code)}.`;
	if (!/\.(?:ssl|srvscr)$/i.test(file)) return;
	const name = scriptCallName(file, code);
	return `Another script, a test for one, calls it as ExecFunction("${name}", {...}), and a procedure in it as ExecFunction("${name}.Procedure", {...}). DoProc reaches only what is in the same script. If it is a class: CreateUdObject("${name}").`;
}

/** What goes with a question. `shown`: what the person wrote, when what is asked is a command's text. `about`: where it was written, when that is not what is in front now. */
type WithQuestion = { ticket?: string; workOptions?: WorkTextOptions; shown?: string; about?: Pick<Waiting, "path" | "at"> };

async function runAskAbout(
	question: string,
	includeSelection: boolean,
	includeWork = false,
	extra?: WithQuestion,
	releasePreparing?: () => void,
) {
	ensureAgentWorkspace();
	const curState = snapshot(state);
	const wsNow = curState.workspace;
	const inFront = curState.groups[curState.activeGroup]?.active ?? null;
	const about = extra?.about && extra.about.path !== inFront ? extra.about : undefined;
	const path = about ? about.path : inFront;
	const root = wsNow?.root ?? "";
	const rawKey = workspaceKey(wsNow);
	const ctx = snapshot(agentCtx);
	const asked: AskedAt = about ? { selected: null, model: (about.path && documents.get(about.path)?.model) || null, at: about.at ?? null } : askedAt();
	newTurn();
	const file = path ? (wsNow ? relativeInWorkspace(path, wsNow).replace(/\\/g, "/") : relativeTo(root, path)) : "";
	const named = ctx.pickedTicket === null ? ticketNamedIn(question, untrack(docs)) : "";
	// A draft made for a ticket gives back what goes along once it is sent, and what follows is still about that ticket.
	const madeFor = named || (lent ? (ctx.pickedTicket ?? "") : "");
	if (madeFor) setAskedTicket({ ticket: madeFor, epoch: chatSessionEpoch(), active: curState.settings.activeTicket?.trim() ?? "" });
	const ticket = includeWork ? named || (extra?.ticket ?? resolvedAutoTicketNow(question)) : "";
	const workOpts = extra?.workOptions ?? {};

	// Reset delta tracker whenever starting a brand-new conversation session or switching workspaces.
	const curKey = rawKey ? canonical(rawKey) : null;
	const curRootCanon = root ? canonical(root) : null;
	const startResetEpoch = workspaceResetEpoch();
	const sameWorkspace = () => sameWorkspaceSession(curKey, curRootCanon, startResetEpoch);
	const effectiveKey = () => {
		const k = workspaceKey(snapshot(state).workspace);
		return k ? canonical(k) : curKey;
	};
	// How much may go along depends on the model, and a model's size is known once opencode has given its list.
	if (snapshot(agent).status.state !== "ready") await start();
	await modelListed();
	if (!sameWorkspace()) return false;
	const context = includeSelection ? await codeForQuestion(asked) : null;
	if (!sameWorkspace()) return false;
	const editorTools = await worksInEditors();
	if (!sameWorkspace()) return false;
	const chatSession = snapshot(agent).chatSession;
	const chatEpoch = chatSessionEpoch();
	if (!chatSession || sentContext.session !== chatSession || sentContext.root !== curKey) {
		sentContext = { session: chatSession, root: curKey, hashes: new Map() };
	}

	const rtAgents = untrack(runtimeAgents);
	const rtSkills = untrack(runtimeSkills);
	const isAgentReady = snapshot(agent).status.state === "ready";
	const rtAgentIdSet = new Set(isAgentReady ? rtAgents.map((a) => a.id.toLowerCase()) : []);
	const rtSkillByLower = new Map<string, string>();
	if (isAgentReady) {
		for (const rs of rtSkills) {
			rtSkillByLower.set(rs.id.toLowerCase(), rs.id);
			if (rs.name) rtSkillByLower.set(rs.name.toLowerCase(), rs.id);
		}
	}
	const resolvedNativeSkillIds: string[] = [];
	const rtSkillIdSet = new Set<string>();
	for (const sk of ctx.attachedSkills) {
		const hit =
			(sk.runtimeId && rtSkillByLower.get(sk.runtimeId.toLowerCase())) ||
			rtSkillByLower.get(sk.id.toLowerCase()) ||
			rtSkillByLower.get(sk.name.toLowerCase());
		if (hit) {
			if (!resolvedNativeSkillIds.includes(hit)) resolvedNativeSkillIds.push(hit);
			rtSkillIdSet.add(hit.toLowerCase());
			rtSkillIdSet.add(sk.id.toLowerCase());
			rtSkillIdSet.add(sk.name.toLowerCase());
			if (sk.runtimeId) rtSkillIdSet.add(sk.runtimeId.toLowerCase());
		}
	}
	const activeRuntimeAgent =
		ctx.activeCustomAgent && isAgentReady
			? rtAgents.find((a) => a.id.toLowerCase() === ctx.activeCustomAgent!.slug.toLowerCase())?.id
			: undefined;

	const activeDocForAsk = path ? documents.get(path) : undefined;
	const activeDiagsForAsk =
		path && isAllowedWorkspaceFile(path, wsNow) && activeDocForAsk && !activeDocForAsk.binary && !activeDocForAsk.model.isDisposed()
			? (untrack(() => lspDiagnostics[activeDocForAsk.model.uri.toString()]) ?? [])
			: [];
	const prepared = await prepareContextDelta(
		ticket,
		workOpts,
		sentContext.hashes,
		{
			withDiagnostics: ctx.withDiagnostics,
			withGitDiff: ctx.withGitDiff,
			withGoverningDocs: ctx.withGoverningDocs,
			withRefTables: ctx.withRefTables,
		},
		{
			root,
			workspace: wsNow,
			allDocs: untrack(docs),
			activePath: path,
			activeDoc: activeDocForAsk,
			activeDiagnostics: activeDiagsForAsk,
			gitStatus: untrack(gitStatus),
			gitRepos: untrack(gitRepos),
			activeCustomAgent: ctx.activeCustomAgent,
			attachedSkills: ctx.attachedSkills,
			matchingRules: matchingInstructionsForFile(untrack(latestCustomSnap)?.instructions ?? [], file),
			runtimeAgentIds: rtAgentIdSet,
			runtimeSkillIds: rtSkillIdSet,
			script: context?.script,
			question,
		},
	);
	const attached = await Promise.all((workOpts.ticketFiles ?? []).map(async (file) => ({ at: file.path, all: await readWorkspaceFileForPrompt(file.path, wsNow) })));
	if (!sameWorkspace()) return false;
	// The conversation's session was ended while the context was being read (another model was picked, New, opencode
	// stopped). What was prepared is what that session had not seen yet, and asking with its id would carry on the
	// session that was just ended, on the model just changed away from: prepared again for the conversation as it is.
	if (chatSessionEpoch() !== chatEpoch) return runAskAbout(question, includeSelection, includeWork, extra, releasePreparing);
	if (snapshot(agent).busy) {
		notify("The agent is still working on the last request.");
		return false;
	}
	const undone = takenBackIn(untrack(() => snapshot(agent).chatSession));
	const text = composeQuestion(question, context && { ...context, file, calledAs: calledFromOutside(file) }, prepared.text || undefined, {
		permissionProfile: ctx.activeCustomAgent?.permissionProfile ?? "sandbox",
		editorTools,
		takenBack: undone.files,
	});
	// A script or an attached file went along whole, and the agent is told not to read what is there: unless it was left
	// out for want of room.
	const lines = (of: string) => of.replaceAll("\r\n", "\n");
	for (const { at, all } of [...(path ? [{ at: path, all: context?.script ?? context?.whole ?? null }] : []), ...attached]) {
		if (all?.trim() && lines(text).includes(lines(all).trim())) wentAlong(canonical(at), all);
	}
	const nativeLabels = [
		...(activeRuntimeAgent && ctx.activeCustomAgent ? [`agent:${ctx.activeCustomAgent.name}`] : []),
		...resolvedNativeSkillIds.map((id) => `skill:${id}`),
	];
	const withWhat = [context ? `${file} ${context.label}` : "", ...nativeLabels, ...prepared.labels].filter(Boolean).join("; ");
	const isCatalogPrompt = /INDEX\.md|Update catalogs/i.test(question);
	// With the tools each edit is checked, as in a build. At its own level a 35B model thought for 5 to 13 minutes about one
	// ticket, in circles, and wrote no file.
	const reasoningVariant = curState.settings.agentReasoningVariant?.trim() || (editorTools ? checkedTurnLevel() : undefined);
	// If the user explicitly sends a single-line `/command [args]` matching an opencode runtime-only command (no local Hub file),
	// dispatch it through `POST /api/session/{id}/command` so opencode expands and executes its native command template (P2-8).
	const runtimeCommandCall = (() => {
		if (!isAgentReady) return undefined;
		const parsedCmd = parseSlashDraft(question.trim());
		if (!parsedCmd?.commandSlug) return undefined;
		const slugLower = parsedCmd.commandSlug.toLowerCase();
		const hasHubPrompt = (untrack(latestCustomSnap)?.prompts ?? []).some(
			(p) => p.command.replace(/^\//, "").toLowerCase() === slugLower,
		);
		if (hasHubPrompt) return undefined;
		const rtCmd = untrack(runtimeCommands).find((c) => c.name.toLowerCase() === slugLower);
		return rtCmd ? { name: rtCmd.name, ...(parsedCmd.args ? { args: parsedCmd.args } : {}) } : undefined;
	})();
	// Hand off synchronously to `ask()`, which sets `agent.busy = true` before its first await,
	// so switching workspaces mid-turn cannot leave the new workspace stuck on "Preparing context…".
	releasePreparing?.();
	const reply = await ask(text, {
		title: "SSL Studio chat",
		keep: true,
		...(editorTools ? { editorTools } : {}),
		sessionID: chatSession ?? undefined,
		...(resolvedNativeSkillIds.length ? { skills: resolvedNativeSkillIds } : {}),
		...(activeRuntimeAgent ? { agent: activeRuntimeAgent } : {}),
		...(runtimeCommandCall ? { command: runtimeCommandCall } : {}),
		...(ctx.activeCustomAgent?.permissionProfile ? { permissionProfile: ctx.activeCustomAgent.permissionProfile } : {}),
		...(reasoningVariant ? { variant: reasoningVariant } : {}),
		show: `${extra?.shown ?? question}${withWhat ? `  (with ${withWhat})` : ""}${includeSelection && !context ? `  (${NO_CODE.toLowerCase()})` : ""}`,
		turn: {
			ticket: ticket || undefined,
			codePath: path && wsNow && isInsideWorkspace(path, wsNow) ? path : undefined,
			...(context && path && context.code.trim() !== documents.get(canonical(path))?.model.getValue().trim() ? { codePart: context.label } : {}),
			isCatalogPrompt,
		},
	});
	if (reply) undone.told();
	// Discard post-await session & context hash updates if the workspace changed mid-turn.
	if (!sameWorkspace()) {
		if (reply?.sessionID && reply.sessionID !== chatSession) {
			void backend.agent("closeSession", [reply.sessionID]).catch(() => {});
		}
		return true;
	}
	const latestKey = effectiveKey();
	// Ended during the turn (see chatSessionEpoch): the reply's session is not the conversation's any more, so the
	// next question starts a new one, with the model the picker now shows and the whole context.
	if (reply && chatSessionEpoch() === chatEpoch) {
		if (reply.blocked || reply.outcome === "timeout") {
			// Q5: Never reuse a session stopped by the UNGUARDED_TOOLS guard or a timed-out turn.
			if (reply.sessionID) void backend.agent("closeSession", [reply.sessionID]).catch(() => {});
			resetChatSession(false);
			sentContext = { session: null, root: latestKey, hashes: new Map() };
			setSentTick((n) => n + 1);
		} else {
			setAgent((s) => {
				s.chatSession = reply.sessionID;
			});
			// Commit context slice hashes ONLY when the turn actually succeeded (never on failed/interrupted turns!).
			if (reply.outcome === "succeeded") {
				if (sentContext.session !== reply.sessionID) {
					// Brand-new session: populate ONLY from slices actually sent in this turn (never copy dead session hashes).
					sentContext = { session: reply.sessionID, root: latestKey, hashes: new Map(prepared.slices) };
				} else {
					sentContext.root = latestKey;
					for (const [k, v] of prepared.slices) sentContext.hashes.set(k, v);
				}
				setSentTick((n) => n + 1);
			}
		}
	} else if (reply?.sessionID && reply.sessionID !== chatSession) {
		// Brand-new kept session created during Turn 1 after a mid-turn model switch or reset: close so it never leaks.
		void backend.agent("closeSession", [reply.sessionID]).catch(() => {});
	}
	return true;
}

export async function askAbout(
	question: string,
	includeSelection: boolean,
	includeWork = false,
	extra?: WithQuestion,
): Promise<boolean> {
	if (snapshot(agent).busy || jobIsOut() || preparingLock) {
		notify("The agent is still working on the last request.");
		return false;
	}
	const myPrepEpoch = ++preparingEpoch;
	const releasePreparing = () => {
		if (preparingEpoch !== myPrepEpoch) return;
		preparingLock = false;
		setPreparing(false);
	};
	preparingLock = true;
	setPreparing(true);
	try {
		return await runAskAbout(question, includeSelection, includeWork, extra, releasePreparing);
	} finally {
		releasePreparing();
	}
}

/** Asks with what the panel is set to send along. `asks` is a command's text, where the question is one. */
function askWith(next: Waiting, asks = next.text): Promise<boolean> {
	const ctx = snapshot(agentCtx);
	return askAbout(asks, untrack(withSelection), Boolean(next.ticket) && (ctx.pickedTicket !== null || untrack(withWork)), {
		...(asks === next.text ? {} : { shown: next.text }),
		ticket: next.ticket,
		about: next,
		workOptions: {
			includeSchema: ctx.withSchema,
			includeRegistries: ctx.withRegistries,
			includeState: ctx.withState,
			ticketFiles: ctx.attachedFiles,
		},
	});
}

const writtenNow = (question: string): Waiting => {
	const { pickedTicket } = snapshot(agentCtx);
	return { text: question, path: activePath(), at: askedAt().at, ticket: pickedTicket === null ? resolvedAutoTicketNow(question) : pickedTicket };
};

/** Has a question wait for the reply that is out. */
export const askWhenDone = (question: string) => {
	const next = writtenNow(question);
	setWaiting((before) => waitsWith(before, next));
};
/** What stands in the box, what waits, and why something was not sent. */
export const composerNow = () => ({ draft: untrack(draft), waiting: untrack(waiting).map((each) => each.text).join("\n\n") || null, notSent: untrack(notSent) });

/** The panel's own way to ask, which knows the commands; null while the panel is out of sight. */
let askFromPanel: ((next: Waiting) => void) | null = null;

/** Says later whether the project that is open now still is. */
function whileOpen(): () => boolean {
	const ws = snapshot(state).workspace;
	const rawKey = workspaceKey(ws);
	const [key, root, reset] = [rawKey ? canonical(rawKey) : null, ws?.root ? canonical(ws.root) : null, workspaceResetEpoch()];
	return () => sameWorkspaceSession(key, root, reset);
}

/** Asks the first question that waits, now that nothing is out. */
function nextQuestion() {
	const [next, ...rest] = untrack(waiting);
	if (!next || snapshot(agent).busy || jobIsOut() || preparingLock || (!askFromPanel && typedCommand(next.text))) return;
	setWaiting(rest);
	if (askFromPanel) return askFromPanel(next);
	ensureAgentWorkspace();
	const here = whileOpen();
	void askWith(next)
		.catch((e) => (notify(`The question was not sent: ${errorText(e)}`, "error"), false))
		.then((sent) => void (!sent && here() && questionBack("", next)));
}

/** Puts what waits back in the box, before what is being typed there, after `unsent`: a question that was not sent. */
function questionBack(why = "", unsent?: Waiting) {
	const back = [...(unsent ? [unsent] : []), ...untrack(waiting)];
	if (!back.length) return;
	setWaiting([]);
	setDraft((typed) => [...back.map((each) => each.text), typed].filter((text) => text.trim()).join("\n\n"));
	setNotSent(why);
}

/** Takes one of the questions that wait away. The others go on waiting; with `edit` it comes back in the box. */
export function takeBack(each: Waiting, edit = false) {
	setWaiting((all) => all.filter((other) => other !== each));
	if (edit) setDraft((typed) => [each.text, typed].filter((text) => text.trim()).join("\n\n"));
}
/** What waits, in the order it is asked in. */
export const waitingNow = () => untrack(waiting);

turnEnds.add((well) => (well ? nextQuestion() : questionBack(NOT_SENT)));

/** A file a reply is compared with, as it was read: its text, or why it has none to compare with. */
export type ReviewTarget = { text: string } | { refused: "binary" | "unreadable"; reason?: string };

/** Reads the file a reply is to be compared with: from its editor when it is open (unsaved edits and all), else from disk. */
async function readReviewTarget(path: string): Promise<ReviewTarget> {
	const open = documents.get(canonical(path));
	if (open) return open.binary || open.model.isDisposed() ? { refused: "binary" } : { text: open.model.getValue() };
	try {
		const file = await backend.read(path);
		return file.binary ? { refused: "binary" } : { text: file.text };
	} catch (e: any) {
		return { refused: "unreadable", reason: String(e?.message ?? e) };
	}
}

/**
 * Why a reply cannot be compared with a file, or put into it, as the file is now; null when it can. `compared` is
 * the text the comparison was made against, when one has been made: a file that no longer holds that text was
 * changed since (in its editor or on disk), and the proposal, made for the text as it was, would write over the
 * change. The rule the tidy steps keep for their own proposals (tidy.ts), here for a file that need not be open.
 *
 * A file that could not be read, or is not text, used to be taken as empty: the comparison showed the whole reply
 * as new lines, and accepting it wrote the reply over the file.
 */
export function reviewTargetRefusal(rel: string, now: ReviewTarget, compared?: string): string | null {
	if ("refused" in now) {
		const reason = now.reason ? ` (${now.reason})` : "";
		if (compared === undefined) return `${rel} ${now.refused === "binary" ? "is not text" : `could not be read${reason}`}, so the reply was not compared with it. Nothing was changed.`;
		return `${rel} ${now.refused === "binary" ? "is no longer text" : `can no longer be read${reason}`}. Nothing was written: reject, and ask for Review diff again.`;
	}
	if (compared !== undefined && now.text !== compared) return `${rel} was changed after this proposal was made. Nothing was written: reject, and ask for Review diff again so the changes are not overwritten.`;
	return null;
}

/**
 * Whether a reply has something to hold against the file it was about. Without code it has nothing for a script; for a
 * document only the document written anew, which a message about the work is not. `text` is the document's, if open.
 */
export function offersReview(reply: string, path: string | undefined, text: string | undefined): boolean {
	const blocks = extractFencedBlocks(reply);
	if (!/\.(md|markdown)$/i.test(path ?? "")) return blocks.length > 0;
	if (planMarkdownReviewExtraction("markdown", blocks).mode === "use-block") return true;
	return text === undefined ? /^\s*(---|#{1,6}[ \t])/.test(reply) : standsForDocument(text, reply);
}

/** Extracts the best fenced code/Markdown block (prompting when multiple blocks exist) and opens side-by-side ReviewView against a workspace file. */
export async function reviewProposedEdit(replyText: string, preferredPath?: string, sentPart?: string, elsewhere = false, fresh?: NewFile) {
	const curWs = snapshot(state).workspace;
	const root = curWs?.root;
	if (!root) return notify("Open a folder first.");
	const startRawKey = workspaceKey(curWs);
	const startKey = startRawKey ? canonical(startRawKey) : null;
	const startRoot = canonical(root);
	const startReset = workspaceResetEpoch();
	const stillSameWs = () => sameWorkspaceSession(startKey, startRoot, startReset);

	const curActive = activePath() || "";
	const openCur = fresh ? pathInWorkspace(fresh.path, curWs) : preferredPath || curActive;
	if (fresh && !isAllowedWorkspaceFile(openCur, curWs)) return notify(`${fresh.path} is not a place in this workspace that a file can be written to.`, "error");
	let targetPath = !elsewhere && openCur && isAllowedWorkspaceFile(openCur, curWs) ? openCur : "";
	if (!targetPath) {
		const chosen = await browseWorkspaceFile({
			title: "Select workspace file to diff against",
			root,
		});
		if (!stillSameWs()) return;
		const wsAfterPick = snapshot(state).workspace;
		if (!chosen || !isInsideWorkspace(chosen.path, wsAfterPick)) return;
		if (!isAllowedWorkspaceFile(chosen.path, wsAfterPick)) {
			return notify("Hidden files and dotfiles cannot be modified from an Agent diff proposal.", "error");
		}
		targetPath = chosen.path;
	}

	const rel = relativeInWorkspace(targetPath).replace(/\\/g, "/");
	// A path the reply calls new and that is there already is compared with, as any other file.
	const creates = Boolean(fresh) && !documents.has(canonical(targetPath)) && !(await fileExists(targetPath));
	const target = creates ? { text: "" } : await readReviewTarget(targetPath);
	if (!stillSameWs()) return;
	if ("refused" in target) return notify(reviewTargetRefusal(rel, target) ?? `${rel} could not be read.`, "error");
	const original = target.text;
	const targetLang = languageFor(targetPath).toLowerCase();
	const blocks = fresh ? [{ lang: "", code: fresh.code }] : extractFencedBlocks(replyText);
	const extraction = planMarkdownReviewExtraction(targetLang, blocks);
	const chosenBlock: FencedBlock | null = extraction.mode === "use-block" ? extraction.block : null;

	const eol = original.includes("\r\n") ? "\r\n" : "\n";
	const rawProposed = (chosenBlock ? chosenBlock.code : replyText.trim()).replace(/\r?\n/g, eol);
	let proposed = rawProposed.endsWith("\n") ? rawProposed : `${rawProposed}${eol}`;
	let blocked: string | undefined;
	const checks: Check[] = [];
	const isDiffBlock = Boolean(chosenBlock && (/^(diff|patch)$/i.test(chosenBlock.lang) || /^@@\s+-\d+/m.test(chosenBlock.code)));
	if (isDiffBlock && chosenBlock) {
		const patched = applySimpleUnifiedDiff(original, chosenBlock.code, targetPath, [rel]);
		if (patched !== null) {
			proposed = patched;
		} else {
			blocked =
				"This unified diff patch could not be cleanly applied to the target file (mismatched target, multi-file diff, or invalid hunk). Accepting is blocked so raw diff syntax cannot overwrite the file.";
			checks.push({
				label: "Unified diff patch",
				ok: false,
				detail: "Could not apply cleanly to the target file; review manually instead of accepting raw diff syntax",
			});
			notify("The reply contains a unified diff patch that could not be cleanly applied; Accept is blocked.", "error");
		}
	}
	// A procedure that comes back alone is compared with that procedure: against the whole script, everything else
	// in it was marked for removal. What is neither that nor the whole of the file has no place that can be told.
	const part = sentPart && preferredPath && canonical(preferredPath) === canonical(targetPath) ? sentPart : undefined;
	if (!isDiffBlock && original.trim()) {
		let whole = !part || beginsAndEndsAs(original, rawProposed);
		if (chosenBlock && targetLang === "ssl") {
			const pieces = blocks.filter((block) => block === chosenBlock || !block.lang || /^ssl$/i.test(block.lang)).map((block) => block.code.replace(/\r?\n/g, eol));
			const [ours, theirs, ...trees] = await Promise.all([original, rawProposed, ...pieces].map((text) => lspSession.scratchTree(text))).catch(() => [null, null]);
			if (!stillSameWs()) return;
			const placed = ours && theirs && blocksInPlace(original, ours, pieces.map((code, n) => ({ code, tree: trees[n]! })));
			if (placed) {
				proposed = placed.text;
				if (placed.left) checks.push({ label: "Not in this review", ok: null, detail: `${placed.left} code ${placed.left === 1 ? "block" : "blocks"} of the reply ${placed.left === 1 ? "has" : "have"} no place in this script` });
			}
			const [, name, sent] = CUT_SHORT.exec(part ?? "") ?? [];
			const held = name && ours && procedureText(original, procedureSpans(ours), name);
			if (held) {
				// What the procedure is in the proposal: an edit put in its place leaves the end that was not sent as it is.
				const after = await lspSession.scratchTree(proposed).catch(() => null);
				if (!stillSameWs()) return;
				if (lacksTheUnsent(held, Number(sent), (after && procedureText(proposed, procedureSpans(after), name)) || rawProposed)) {
					blocked = `Only the first ${Number(sent).toLocaleString("en-US")} characters of ${name} went with the question, and the reply is without the rest: accepting it would remove that. Copy what you want from it, or select the lines you mean and ask about those.`;
					checks.push({ label: "Whole procedure", ok: false, detail: "The end that was not sent is missing from the reply" });
				}
			}
			if (ours && theirs) whole = Boolean(placed) || (standsForScript(ours, theirs, Boolean(part)) && (procedureSpans(ours).length > 0 || longAsScript(original, rawProposed))) || (whole && !procedureSpans(ours).length);
		}
		if (targetLang === "markdown") whole = standsForDocument(original, rawProposed);
		if (!whole && !blocked && targetLang === "markdown") {
			blocked = `This reply is not ${rel} written anew: accepting it would put the reply in place of everything the document says. Copy what you want from it, or ask for the whole document.`;
			checks.push({ label: "Whole document", ok: false, detail: "The reply does not begin as the document does, or lacks most of its headings" });
		}
		if (!whole && !blocked) {
			blocked = `This reply is only a piece of code, and accepting it would remove the rest of ${rel}. ${part ? `Only ${part} went with the question. ` : ""}Copy what you want from it, or ask for the whole procedure.`;
			checks.push({ label: "Whole procedure or file", ok: false, detail: "The reply is neither, so where it goes cannot be told" });
		}
	}
	const targetReadOnly = isPathReadOnly(targetPath, snapshot(state).workspace);
	if (!blocked && targetReadOnly) {
		blocked = `${rel} is inside a read-only workspace folder. You can inspect this diff, but accepting edits is disabled.`;
	}

	let reviewNote: string | undefined;
	let problems: Problem[] | undefined;
	if (!blocked && (targetLang === "ssl" || /\.(ssl|srvscr|ds)$/i.test(targetPath))) {
		const analysis = await analyzeStrictly(proposed, baseName(targetPath), original).catch(() => null);
		if (!stillSameWs()) return;
		if (!analysis || analysis.timedOut) {
			checks.push({
				label: "SSL language server check",
				ok: null,
				detail: "Language server did not answer; verify manually.",
			});
		} else {
			const errs = analysis.diagnostics.filter((d) => d.severity === 1);
			const warns = analysis.diagnostics.filter((d) => d.severity === 2);
			checks.push({
				label: "No SSL errors",
				ok: errs.length === 0,
				detail: errs.length
					? `${errs.length} error${errs.length === 1 ? "" : "s"} — Line ${errs[0]!.line}: ${errs[0]!.message}`
					: warns.length
						? `${warns.length} warning${warns.length === 1 ? "" : "s"}`
						: "0 errors, 0 warnings",
			});
			const topFindings = [...errs, ...warns].slice(0, 12);
			if (topFindings.length) {
				reviewNote = topFindings.map((d) => `- ${formatDiagnosticWithHint(d)}`).join("\n");
				problems = problemsOf(analysis.diagnostics);
			}
		}
	} else if (!blocked && (targetLang === "markdown" || /\.(md|markdown)$/i.test(targetPath))) {
		const tableFindings = checkTables(proposed);
		if (tableFindings.length) {
			checks.push({
				label: "Markdown tables (ADR 0008)",
				ok: false,
				detail: `${tableFindings.length} ${tableFindings.length === 1 ? "issue" : "issues"} — line ${tableFindings[0]!.line}: ${tableFindings[0]!.message}`,
			});
		} else {
			checks.push({
				label: "Markdown tables (ADR 0008)",
				ok: true,
				detail: "Within 4-column and cell-width limits",
			});
		}
	} else if (!blocked && /\.(csv|tsv|tab)$/i.test(targetPath)) {
		const parsed = parseCsv(proposed, { prefer: csvDelimiterForPath(targetPath) });
		if (parsed.problems.length) {
			checks.push({
				label: "CSV/TSV column consistency",
				ok: false,
				detail: parsed.problems.join(" "),
			});
		} else {
			checks.push({
				label: "CSV/TSV column consistency",
				ok: true,
				detail: `${parsed.header.length} columns × ${parsed.rows.length} rows`,
			});
		}
	}

	await openReview({
		title: creates ? `New file: ${rel}` : `Agent proposal: ${rel}`,
		...(creates ? { acceptLabel: "Create file" } : {}),
		path: targetPath,
		original,
		proposed,
		language: languageFor(targetPath),
		...(checks.length ? { checks } : {}),
		...(reviewNote ? { note: reviewNote } : {}),
		...(problems ? { problems } : {}),
		...(blocked ? { blocked } : {}),
		...(!blocked && (targetLang === "ssl" || /\.(ssl|srvscr|ds)$/i.test(targetPath))
			? {
					onRefreshChecks: async (nextText: string) => {
						const refreshed = await analyzeStrictly(nextText, baseName(targetPath), original).catch(() => null);
						return refreshSslProposalChecks(checks, refreshed, true);
					},
					// Only for errors in the code: what else a check says is not something edits to it can answer.
					...(!targetReadOnly && !checks.some((c) => c.ok === false && c.label !== "No SSL errors") ? { mend: (text: string, wanted: () => boolean) => mend(text, targetPath, original, wanted) } : {}),
				}
			: {}),
		...(!targetReadOnly
			? {
					onFixWithAgent: (editedProposed: string, live?: { checks?: Check[]; note: string | undefined }) =>
						draftFixWithAgent({
							path: targetPath,
							title: `Agent proposal: ${rel}`,
							checks: live?.checks ?? checks,
							proposed: editedProposed,
							language: languageFor(targetPath),
							note: live ? live.note : reviewNote,
							blocked,
							attachPath: Boolean(documents.has(canonical(targetPath)) || original.length > 0),
						}),
				}
			: {}),
		effect: creates
			? `Accepting creates ${rel} with the proposed text in it.`
			: documents.get(canonical(targetPath))
			? `Accepting puts the right side into ${rel} as one undoable editor edit (not saved yet).`
			: `Accepting saves the right side to ${rel} on disk.`,
		onAccept: async (final) => {
			if (blocked) throw new Error(blocked);
			const key = canonical(targetPath);
			// Read again, and held against what the proposal was compared with, before anything is written: the review
			// may have stood open a while, and the file may have been edited, saved over or opened since.
			const wsNow = snapshot(state).workspace;
			const rootNow = wsNow?.root;
			if (!stillSameWs() || !wsNow || !rootNow || canonical(rootNow) !== startRoot || !isInsideWorkspace(targetPath, wsNow)) {
				throw new Error("The workspace changed while this proposal was open. Nothing was written.");
			}
			if (isPathReadOnly(targetPath, wsNow)) {
				throw new Error(`${rel} is inside a read-only workspace folder. Nothing was written.`);
			}
			if (creates) {
				if (await fileExists(targetPath)) throw new Error(`${rel} has been made since this review was opened. Nothing was written: reject, and ask for the review again.`);
				if (!stillSameWs() || !(await createFileWithText(targetPath, final))) throw new Error(`${rel} was not created.`);
				void scriptsCameTo(targetPath, targetPath, "file");
				setState((s) => { s.treeVersion += 1; });
				await openFile(targetPath, { keep: true });
				return notify(`Created ${rel}.`);
			}
			const stale = reviewTargetRefusal(rel, await readReviewTarget(targetPath), original);
			if (!stillSameWs()) {
				throw new Error("The workspace changed while this proposal was open. Nothing was written.");
			}
			if (stale) throw new Error(stale);
			const openNow = documents.get(key);
			if (openNow && !openNow.model.isDisposed()) {
				if (!applyText(key, final)) {
					throw new Error(`${rel} could not be updated because its editor was closed.`);
				}
			} else {
				await backend.historyKeep(targetPath).catch(() => {});
				if (!stillSameWs()) {
					throw new Error("The workspace changed while this proposal was open. Nothing was written.");
				}
				if (isPathReadOnly(targetPath, snapshot(state).workspace)) {
					throw new Error(`${rel} is inside a read-only workspace folder. Nothing was written.`);
				}
				const openedDuringKeep = documents.get(key);
				if (openedDuringKeep && !openedDuringKeep.model.isDisposed()) {
					const recheck = reviewTargetRefusal(rel, await readReviewTarget(targetPath), original);
					if (!stillSameWs()) {
						throw new Error("The workspace changed while this proposal was open. Nothing was written.");
					}
					if (recheck) throw new Error(recheck);
					if (!applyText(key, final)) {
						throw new Error(`${rel} could not be updated because its editor was closed.`);
					}
				} else {
					await backend.write(targetPath, final);
					if (!stillSameWs()) return;
					historyChanged.fire(key);
					void scriptsCameTo(targetPath, targetPath, "file");
					setState((s) => { s.treeVersion += 1; });
				}
			}
			if (!stillSameWs()) return;
			notify(`Applied reviewed edit to ${rel}.`);
		},
	});
}

/** Inserts or appends `answerMd` into the `## Answer` section of a question document. */
function withQuestionAnswer(docText: string, answerMd: string): string {
	const eol = docText.includes("\r\n") ? "\r\n" : "\n";
	const cleanAnswer = answerMd.replace(/\r?\n/g, eol).trim();
	const headingRe = /^(##\s+Answer[^\r\n]*)(\r?\n|$)/im;
	const match = headingRe.exec(docText);
	if (!match) {
		const sep = docText.endsWith("\n") ? eol : `${eol}${eol}`;
		return `${docText}${sep}## Answer${eol}${eol}${cleanAnswer}${eol}`;
	}
	const afterHeading = match.index + match[0].length;
	const rest = docText.slice(afterHeading);
	const nextHeading = /^#{1,6}\s+/m.exec(rest);
	const sectionEnd = nextHeading ? afterHeading + nextHeading.index : docText.length;
	const existingSection = docText.slice(afterHeading, sectionEnd).trim();
	const before = docText.slice(0, afterHeading);
	const tail = docText.slice(sectionEnd);
	const body = existingSection ? `${existingSection}${eol}${eol}${cleanAnswer}` : cleanAnswer;
	return `${before}${eol}${body}${eol}${tail ? `${eol}${tail}` : ""}`;
}

/**
 * A question document with a reply written into its `## Answer`, and its status set to answered when that is asked
 * for. `unmarked` says the status could not be set: the front-matter writer leaves alone a value written over
 * several lines, and a block that is not closed, and answers null. The answer is written all the same, and the
 * caller says that the document was not marked: it used to say only that the answer was recorded.
 */
export function answeredQuestion(docText: string, answerMd: string, mark: boolean): { text: string; unmarked: boolean } {
	const text = withQuestionAnswer(docText, answerMd);
	if (!mark) return { text, unmarked: false };
	const marked = withFrontMatter(text, "status", "answered");
	return marked === null ? { text, unmarked: true } : { text: marked, unmarked: false };
}

/**
 * Applies a computed document update to either an open editor buffer (refusing if the buffer
 * drifted from `expectedText` while async reads/historyKeep ran; ADR 0009, C3-P2-04) or a closed
 * workspace file (with pre-write `historyKeep`, workspace-reset/RO re-checks, and `historyChanged.fire`).
 */
export async function writeCheckedDocUpdate(options: {
	path: string;
	expectedText: string;
	nextText: string;
	stillSameWs: () => boolean;
	readOnlyError: string;
	staleError: string;
	closedEditorError: string;
}): Promise<"ok" | "stale" | "aborted"> {
	const key = canonical(options.path);
	const tryApplyOpen = async (openDoc: { model: monaco.editor.ITextModel }): Promise<"ok" | "stale" | "aborted"> => {
		if (openDoc.model.getValue() !== options.expectedText) {
			notify(options.staleError, "error");
			return "stale";
		}
		const clean = !state.dirty[key];
		if (!applyText(key, options.nextText)) {
			notify(options.closedEditorError, "error");
			return "aborted";
		}
		if (clean) await save(key, { format: false });
		return options.stillSameWs() ? "ok" : "aborted";
	};
	const openNow = documents.get(key);
	if (openNow && !openNow.model.isDisposed()) {
		return tryApplyOpen(openNow);
	}
	await backend.historyKeep(options.path).catch(() => {});
	if (!options.stillSameWs()) return "aborted";
	if (isPathReadOnly(options.path, snapshot(state).workspace)) {
		notify(options.readOnlyError, "error");
		return "aborted";
	}
	const openedDuringKeep = documents.get(key);
	if (openedDuringKeep && !openedDuringKeep.model.isDisposed()) {
		return tryApplyOpen(openedDuringKeep);
	}
	await backend.write(options.path, options.nextText);
	if (!options.stillSameWs()) return "aborted";
	historyChanged.fire(key);
	return "ok";
}

/** Creates a new spec document in `docs/specs/` from an Agent reply, pre-linked to the active ticket. */
export async function saveReplyAsSpec(replyText: string, ticketKey?: string): Promise<string | null> {
	const ws = snapshot(state).workspace;
	const root = ws?.root;
	if (!root || !state.project) {
		notify("Open a folder first.");
		return null;
	}
	if (isPrimaryReadOnly(ws)) {
		notify("Cannot save a spec because the Primary workspace folder is read-only.", "error");
		return null;
	}
	const docsParts = (state.project.docs ?? "docs").split(/[\\/]/).filter((part) => part && part !== ".");
	const specsDir = joinPath(root, ...docsParts, DOC_FOLDERS.specs);
	if (isPathReadOnly(specsDir, ws)) {
		notify("Cannot save a spec because docs/specs/ is read-only.", "error");
		return null;
	}
	const startRawKey = workspaceKey(ws);
	const startKey = startRawKey ? canonical(startRawKey) : null;
	const startRoot = canonical(root);
	const startReset = workspaceResetEpoch();
	const stillSameWs = () => sameWorkspaceSession(startKey, startRoot, startReset);
	const headingMatch = /^#\s+([^\r\n]+)/m.exec(replyText.trim());
	const defaultTitle = headingMatch ? headingMatch[1]!.trim() : "";
	const title = (await askDialog("Spec title", defaultTitle))?.trim();
	if (!title || !stillSameWs()) return null;
	const fileSlug = slug(title);
	if (!fileSlug) {
		notify("Give the spec a title with at least one letter or digit.", "error");
		return null;
	}
	const dest = joinPath(specsDir, `${fileSlug}.md`);
	if (isPathReadOnly(dest, snapshot(state).workspace)) {
		notify("Cannot save a spec because its destination folder is read-only.", "error");
		return null;
	}
	if (await fileExists(dest)) {
		if (!stillSameWs()) return null;
		const OPEN_EXISTING = "Open existing spec";
		const picked = await choose(`${relativeTo(root, dest)} already exists.`, [OPEN_EXISTING]);
		if (picked === OPEN_EXISTING && stillSameWs()) {
			await openFile(dest, { keep: true });
			return dest;
		}
		return null;
	}
	if (!stillSameWs()) return null;
	if (isPrimaryReadOnly(snapshot(state).workspace) || isPathReadOnly(dest, snapshot(state).workspace)) {
		notify("Cannot save a spec because its destination folder is read-only.", "error");
		return null;
	}
	const linkedTicket = ticketKey?.trim() || state.settings.activeTicket?.trim() || ticketAtHand() || "";
	const fmLines = [
		"---",
		`title: ${frontValue(title)}`,
		...(linkedTicket ? [`ticket: ${linkedTicket}`] : []),
		"status: draft",
		"---",
		"",
	];
	const cleanBody = replyText.trim().replace(/^#\s+[^\r\n]+\r?\n+/, "");
	const content = `${fmLines.join("\n")}# ${title}\n\n${cleanBody}\n`;
	let createdFile = false;
	const cleanupEmptyFile = async () => {
		if (!createdFile || !stillSameWs() || isPathReadOnly(dest, snapshot(state).workspace)) return;
		const sizes = await backend.sizes([dest]).catch(() => null);
		if (sizes?.[dest] === 0 && stillSameWs() && !isPathReadOnly(dest, snapshot(state).workspace)) {
			await backend.trash(dest).catch(() => {});
		}
	};
	try {
		await backend.create(dest, "file");
		createdFile = true;
		if (!stillSameWs()) return null;
		if (isPrimaryReadOnly(snapshot(state).workspace) || isPathReadOnly(dest, snapshot(state).workspace)) {
			await cleanupEmptyFile();
			notify("Cannot save a spec because its destination folder is read-only.", "error");
			return null;
		}
		await backend.write(dest, content);
	} catch (e: any) {
		await cleanupEmptyFile();
		if (!stillSameWs()) return null;
		notify(String(e?.message ?? e), "error");
		return null;
	}
	if (!stillSameWs()) return null;
	historyChanged.fire(canonical(dest));
	setState((s) => { s.treeVersion += 1; });
	refreshDocAudit();
	await openFile(dest, { keep: true });
	notify(`Saved spec ${baseName(dest)}${linkedTicket ? ` linked to ${linkedTicket}` : ""}.`);
	return dest;
}

/**
 * Where a session ended and the next question starts another (store.ts, SESSION_BREAK): a note like the thread's
 * other notes, under a rule drawn across the conversation. The rule is above the words, not to either side of
 * them: the panel is usually narrow, the words then take two lines, and rules beside them shrank to nothing.
 */
function SessionBreakLine(props: { text: string }) {
	return (
		<div class="entry note" style={{ "border-top": "1px solid var(--border)", "padding-top": "var(--space-3)", "text-align": "center" }}>
			<pre>{props.text}</pre>
		</div>
	);
}

const STOPPED_BY_YOU = turnNote("stopped by you", {});

/**
 * What the button under a turn without an answer does. To go on needs no more than those words. A question that is asked
 * again goes the way of any other: a command is one, and the script and the ticket go with it.
 */
export const askOn = (next: string) => (next === GO_ON || !askFromPanel ? void safely("The question was not sent", () => askAbout(next, false)) : askFromPanel(writtenNow(next)));

/** A turn that ended without its answer: that it did, why, what it took, and the way to go on. */
function TurnEnded(props: { entry: Entry }) {
	const lines = () => props.entry.text.split("\n");
	const last = () => !agent.busy && !preparing() && agent.entries.findLast((e) => !isSessionBreak(e))?.id === props.entry.id;
	const next = () => askedNext(agent.entries, Boolean(agent.chatSession));
	const goesOn = () => next() === GO_ON;
	return (
		<div class={["entry agent-ended", { mine: lines()[0] === STOPPED_BY_YOU }]} role="status">
			<Show when={lines()[0] !== STOPPED_BY_YOU}><Icon name="warning" /></Show>
			<div>
				<strong>{lines()[0]}</strong>
				<For each={lines().slice(1)}>{(line) => <p>{line}</p>}</For>
			</div>
			<Show when={last() && next()}>
				<button
					type="button"
					title={goesOn() ? `Asks the agent: ${GO_ON}` : agent.chatSession ? "Asks the same again." : "Asks the same again, in a new session. What the agent has changed until then stays."}
					onClick={() => askOn(next())}
				>
					{goesOn() ? "Continue" : "Ask again"}
				</button>
			</Show>
		</div>
	);
}

/** What was asked, and under it in one quiet line what went with it. */
function Question(props: { text: string }) {
	const parts = () => questionParts(props.text);
	return (
		<>
			<pre>{parts().asked}</pre>
			<Show when={parts().withIt}>
				<p class="agent-with" title={parts().withIt}>{parts().withIt}</p>
			</Show>
		</>
	);
}

/** One row of the conversation: something written or changed, or a folded line of what the agent looked at or thought. */
function FeedLine(props: { row: FeedRow }) {
	const written = () => (props.row.kind === "entry" ? props.row.entry : undefined);
	const looked = () => (props.row.kind === "looked" ? props.row : undefined);
	const thought = () => (props.row.kind === "thought" ? props.row : undefined);
	const changed = () => (props.row.kind === "changed" ? props.row : undefined);
	return (
		<>
			<Show when={written()}>
				{(e) => (
					<Show when={e().meta !== TURN_ENDED} fallback={<TurnEnded entry={e()} />}>
					<Show when={isSessionBreak(e())} fallback={<EntryView entry={e()} />}>
						<SessionBreakLine text={e().text} />
					</Show>
					</Show>
				)}
			</Show>
			<Show when={looked()}>{(line) => <LookedLine steps={line().steps} live={line().live} />}</Show>
			<Show when={thought()}>{(line) => <ThoughtLine thoughts={line().thoughts} live={line().live} />}</Show>
			<Show when={changed()}>{(line) => <ChangedLine steps={line().steps} />}</Show>
		</>
	);
}

/** One entry of the conversation. A reply is Markdown with 1-click actions to capture it into project docs or diff it in ReviewView. */
function EntryView(props: { entry: Entry }) {
	const html = createMemo(() => (props.entry.role === "agent" ? renderReply(props.entry.text, activeReplyIndex()) : ""));
	const entryTicket = () => props.entry.turn?.ticket;
	const entryCode = () => props.entry.turn?.codePath;
	const activeTicketForReply = () =>
		entryTicket() ||
		state.settings.activeTicket?.trim() ||
		(agentCtx.pickedTicket || "").trim() ||
		ticketForFile(docs(), entryCode(), state.workspace?.root) ||
		"";
	const openQuestionsForTicket = createMemo(() => {
		const key = activeTicketForReply();
		if (!key) return [] as DocFile[];
		return ticketWork(docs(), key).find((g) => g.kind === "question")?.files ?? [];
	});
	const hasCatalogDrift = () => {
		if (!props.entry.turn?.isCatalogPrompt && !/INDEX\.md/i.test(props.entry.text)) return false;
		const { stale, missing } = staleCatalogSummary();
		return stale.length > 0 || missing.length > 0;
	};
	const copyReply = () => {
		void import("../commands").then((m) => m.copyText(props.entry.text, "Copied agent reply."));
	};
	const replyCodeBlocks = createMemo(() => extractFencedBlocks(props.entry.text));
	const extractedTests = createMemo(() =>
		props.entry.role === "agent" && !props.entry.streaming ? extractPlanTestCasesFromMarkdown(props.entry.text) : [],
	);
	const addReplyToPlanTests = async () => {
		const ws = snapshot(state).workspace;
		const root = ws?.root;
		if (!root) return notify("Open a folder first.");
		if (isPrimaryReadOnly(ws)) return notify("Cannot add tests to a plan because the Primary workspace folder is read-only.", "error");
		const candidates = extractedTests();
		if (!candidates.length) return;

		const allDocs = docs().filter((d) => d.exists && !isCatalog(d));
		const plans = allDocs.filter((d) => d.group === "plans" && d.path.toLowerCase().endsWith(".plan.json"));
		if (!plans.length) return notify("No .plan.json files exist in this project yet. Create one with New plan… first.");
		const writablePlans = plans.filter((p) => !isPathReadOnly(p.path, ws));
		if (!writablePlans.length) {
			return notify("Cannot add tests because the plan folder is read-only.", "error");
		}
		const startRawKey = workspaceKey(ws);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = canonical(root);
		const startReset = workspaceResetEpoch();
		const stillSameWs = () => sameWorkspaceSession(startKey, startRoot, startReset);

		const curTicket = activeTicketForReply().toLowerCase();
		const govPaths = new Set(
			(entryCode() || activePath() ? docsGoverningFile(allDocs, (entryCode() || activePath())!, root) : []).map((g) =>
				canonical(g.file.path),
			),
		);
		const orderedPlans = [...writablePlans].sort((a, b) => {
			const aGov = govPaths.has(canonical(a.path)) ? 0 : 1;
			const bGov = govPaths.has(canonical(b.path)) ? 0 : 1;
			const aTkt = curTicket && (a.ticket?.toLowerCase() === curTicket || a.tickets?.some((t) => t.toLowerCase() === curTicket)) ? 0 : 1;
			const bTkt = curTicket && (b.ticket?.toLowerCase() === curTicket || b.tickets?.some((t) => t.toLowerCase() === curTicket)) ? 0 : 1;
			return aGov - bGov || aTkt - bTkt || byName(a.title || a.name, b.title || b.name);
		});

		const pickedPlan = await quickPick<DocFile>({
			title: `Add ${candidates.length} test ${candidates.length === 1 ? "case" : "cases"} to which Plan?`,
			placeholder: "Choose a .plan.json file…",
			items: orderedPlans.map((p) => ({
				label: p.title || p.name,
				value: p,
				detail: relativeTo(root, p.path).replace(/\\/g, "/"),
				badge: p.ticket ? { text: p.ticket, tone: "active" } : undefined,
				icon: "graph",
			})),
		});
		if (!pickedPlan || !stillSameWs()) return;
		if (isPathReadOnly(pickedPlan.path, snapshot(state).workspace)) {
			return notify(`Cannot update ${baseName(pickedPlan.path)} because it is inside a read-only workspace folder.`, "error");
		}

		let selectedTests: ExtractedPlanTestCase[] = candidates;
		if (candidates.length > 1) {
			const picked = await quickPickMany<ExtractedPlanTestCase>({
				title: `Select test cases to add to ${pickedPlan.title || pickedPlan.name}`,
				placeholder: "Filter test cases…",
				items: candidates.map((tc) => ({
					label: tc.title,
					value: tc,
					detail: tc.node ? `node ${tc.node}` : undefined,
					description: [tc.given ? `Given: ${tc.given}` : "", tc.expect ? `Expect: ${tc.expect}` : ""].filter(Boolean).join(" · "),
					icon: "beaker",
				})),
				initialSelected: candidates,
				confirmLabel: "Add tests",
			});
			if (!picked || !picked.length || !stillSameWs()) return;
			selectedTests = picked;
		}

		const key = canonical(pickedPlan.path);
		const open = documents.get(key);
		const raw = open ? open.model.getValue() : await backend.read(pickedPlan.path).then((r) => (r.binary ? null : r.text), () => null);
		if (!stillSameWs()) return;
		if (raw === null) return notify(`Could not read ${baseName(pickedPlan.path)}.`, "error");
		if (isPathReadOnly(pickedPlan.path, snapshot(state).workspace)) {
			return notify(`Cannot update ${baseName(pickedPlan.path)} because it is inside a read-only workspace folder.`, "error");
		}
		const parsed = parsePlan(raw);
		if (!parsed.plan) return notify(`Could not parse ${baseName(pickedPlan.path)}: ${parsed.error}`, "error");

		const existingTitles = new Set(planTestsOf(parsed.plan).map((t) => t.title.trim().toLowerCase()));
		const validNodeIds = new Set(parsed.plan.nodes.map((n) => n.id));
		let updated = parsed.plan;
		let added = 0;
		for (const tc of selectedTests) {
			if (existingTitles.has(tc.title.trim().toLowerCase())) continue;
			existingTitles.add(tc.title.trim().toLowerCase());
			const resolvedNode = tc.node && validNodeIds.has(tc.node) ? tc.node : undefined;
			updated = addPlanTest(updated, {
				title: tc.title,
				...(resolvedNode ? { node: resolvedNode } : {}),
				...(tc.given ? { given: tc.given } : {}),
				...(tc.expect ? { expect: tc.expect } : {}),
				...(tc.notes ? { notes: tc.notes } : {}),
			});
			added++;
		}
		if (!added) {
			return notify(`All selected test cases are already present in ${baseName(pickedPlan.path)}.`);
		}
		const printed = printPlan(updated, raw);
		const written = await writeCheckedDocUpdate({
			path: pickedPlan.path,
			expectedText: raw,
			nextText: printed,
			stillSameWs,
			readOnlyError: `Cannot update ${baseName(pickedPlan.path)} because it is inside a read-only workspace folder.`,
			staleError: `${baseName(pickedPlan.path)} was edited while preparing tests. Try again so your edits are not overwritten.`,
			closedEditorError: `Could not update ${baseName(pickedPlan.path)} because its editor was closed.`,
		});
		if (written !== "ok") return;
		if (!stillSameWs()) return;
		setState((s) => { s.treeVersion += 1; });
		await openFile(pickedPlan.path, { keep: true });
		notify(`Added ${added} test ${added === 1 ? "case" : "cases"} to ${baseName(pickedPlan.path)}.`);
	};
	const saveReplySnippet = async () => {
		const ws = snapshot(state).workspace;
		if (isPrimaryReadOnly(ws)) {
			return notify("Cannot save a snippet because the Primary workspace folder is read-only.", "error");
		}
		if (isDocAreaReadOnly("snippets", ws)) {
			return notify("Cannot save a snippet because docs/knowledge/snippets/ is read-only.", "error");
		}
		const blocks = replyCodeBlocks();
		if (!blocks.length) return;
		const startRawKey = workspaceKey(ws);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = ws?.root ? canonical(ws.root) : null;
		const startReset = workspaceResetEpoch();
		const chosen =
			blocks.length === 1
				? blocks[0]!
				: await quickPick<FencedBlock>({
						title: "Save which code block as a kept snippet?",
						placeholder: "Filter code blocks by language or preview…",
						items: blocks.map((b, i) => {
							const lines = b.code.split("\n");
							const firstLine = lines.find((l) => l.trim())?.trim() ?? "";
							return {
								label: `Block ${i + 1} (${b.lang || "code"})`,
								value: b,
								icon: "code" as const,
								detail: `${lines.length} ${lines.length === 1 ? "line" : "lines"}`,
								description: firstLine ? firstLine.slice(0, 96) : undefined,
								keywords: `${b.lang || "code"} ${firstLine}`,
							};
						}),
					});
		if (!chosen || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		if (isDocAreaReadOnly("snippets", snapshot(state).workspace)) {
			return notify("Cannot save a snippet because docs/knowledge/snippets/ is read-only.", "error");
		}
		await saveAsSnippet(chosen.code, chosen.lang);
	};
	const answerOpenQuestion = async () => {
		const ws = snapshot(state).workspace;
		const root = ws?.root;
		if (!root) return notify("Open a folder first.");
		if (isPrimaryReadOnly(ws)) return notify("Cannot record an answer because the Primary workspace folder is read-only.", "error");
		const questions = openQuestionsForTicket();
		if (!questions.length) return;
		const writableQuestions = questions.filter((q) => !isPathReadOnly(q.path, ws));
		if (!writableQuestions.length) {
			return notify("Cannot record an answer because the question document is in a read-only workspace folder.", "error");
		}
		const startRawKey = workspaceKey(ws);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = canonical(root);
		const startReset = workspaceResetEpoch();
		const stillSameWs = () => sameWorkspaceSession(startKey, startRoot, startReset);
		let target: DocFile | null = writableQuestions[0]!;
		if (writableQuestions.length > 1) {
			target = await quickPick<DocFile>({
				title: `Answer which open question for ${activeTicketForReply()}?`,
				placeholder: "Filter open questions by title or file name…",
				items: writableQuestions.map((q) => ({
					label: q.title || q.name,
					value: q,
					icon: "question" as const,
					detail: q.name,
					description: q.summary || undefined,
					keywords: `${q.title ?? ""} ${q.name} ${q.summary ?? ""}`,
				})),
			});
		}
		if (!target || !stillSameWs()) return;
		if (isPathReadOnly(target.path, snapshot(state).workspace)) {
			return notify("Cannot record an answer because the question document is in a read-only workspace folder.", "error");
		}
		const WRITE_MARK = "Write answer & mark answered";
		const WRITE_ONLY = "Write answer only";
		const action = await choose(`Write this reply into "## Answer" of ${target.title || target.name}?`, [WRITE_MARK, WRITE_ONLY]);
		if (!action || !stillSameWs()) return;
		const key = canonical(target.path);
		const open = documents.get(key);
		const cur = open ? open.model.getValue() : await backend.read(target.path).then((r) => (r.binary ? null : r.text), () => null);
		if (!stillSameWs()) return;
		if (cur === null) return notify("Could not read the question document.", "error");
		if (isPathReadOnly(target.path, snapshot(state).workspace)) {
			return notify("Cannot record an answer because the question document is in a read-only workspace folder.", "error");
		}
		const { text: next, unmarked } = answeredQuestion(cur, props.entry.text, action === WRITE_MARK);
		const written = await writeCheckedDocUpdate({
			path: target.path,
			expectedText: cur,
			nextText: next,
			stillSameWs,
			readOnlyError: "Cannot record an answer because the question document is in a read-only workspace folder.",
			staleError: `${target.title || baseName(target.path)} was edited while recording the answer. Try again so your edits are not overwritten.`,
			closedEditorError: "Could not update the question document because its editor was closed.",
		});
		if (written !== "ok") return;
		if (!stillSameWs()) return;
		setState((s) => { s.treeVersion += 1; });
		refreshDocAudit();
		await openFile(target.path, { keep: true });
		if (unmarked) notify(`Recorded answer in ${target.title || baseName(target.path)}, but it was not marked answered: its status is written over several lines, or its front matter is not closed. Change the status in the text.`, "error");
		else notify(`Recorded answer in ${target.title || baseName(target.path)}.`);
	};
	const primaryReadOnly = () => isPrimaryReadOnly(state.workspace);
	const areaLocked = (area: DocWriteArea) => isDocAreaReadOnly(area, state.workspace);
	const plansLocked = () => {
		const ws = state.workspace;
		if (isPrimaryReadOnly(ws)) return true;
		const plans = docs().filter((d) => d.exists && !isCatalog(d) && d.group === "plans" && d.path.toLowerCase().endsWith(".plan.json"));
		return plans.length ? plans.every((p) => isPathReadOnly(p.path, ws)) : isDocAreaReadOnly("plans", ws);
	};
	const catalogsLocked = () => primaryReadOnly() || Boolean(primaryDocsRoot(state.workspace) && isPathReadOnly(primaryDocsRoot(state.workspace), state.workspace));
	const questionsLocked = () => {
		const ws = state.workspace;
		if (isPrimaryReadOnly(ws)) return true;
		const qs = openQuestionsForTicket();
		return qs.length ? qs.every((q) => isPathReadOnly(q.path, ws)) : isDocAreaReadOnly("questions", ws);
	};
	const ticketTargetLocked = (key: string) => {
		const ws = state.workspace;
		if (isPrimaryReadOnly(ws)) return true;
		const doc = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
		return doc ? isPathReadOnly(doc.path, ws) : isDocAreaReadOnly("tickets", ws);
	};
	const roTipFor = (locked: boolean, fallback: string) =>
		locked ? (primaryReadOnly() ? "Primary workspace folder is read-only." : "Target document folder is read-only.") : fallback;
	const review_ = (elsewhere = false) => void safely("Could not open the review", () => reviewProposedEdit(newFiles().files.length ? newFiles().rest : props.entry.text, entryCode(), props.entry.turn?.codePart, elsewhere));
	const newFiles = createMemo(() => (props.entry.streaming ? { files: [], rest: props.entry.text } : newFilesIn(props.entry.text)));
	const canReview = () => {
		const path = entryCode();
		return offersReview(newFiles().files.length ? newFiles().rest : props.entry.text, path, path ? documents.get(canonical(path))?.model.getValue() : undefined);
	};
	const saveItems = (): MenuItem[] => {
		const text = props.entry.text;
		const ticketKey = activeTicketForReply() || undefined;
		const locked = (is: boolean) => ({ disabled: is, why: roTipFor(is, "") });
		const promote = (area: "decisions" | "questions" | "reference", what: string) => () => void safely(`Could not save ${what}`, () => promoteToKnowledge(area, { body: text, ticket: ticketKey, codePath: entryCode() }));
		return [
			...(ticketKey ? [{ label: `Note on ${ticketKey}`, ...locked(ticketTargetLocked(ticketKey)), run: () => void safely("Could not append note to ticket", () => appendNoteToTicket(ticketKey, text)) }] : []),
			...(openQuestionsForTicket().length ? [{ label: "Answer to an open question…", ...locked(questionsLocked()), run: () => void safely("Could not record answer", () => answerOpenQuestion()) }] : []),
			{ label: "Spec…", ...locked(areaLocked("specs")), run: () => void safely("Could not save spec", () => saveReplyAsSpec(text, ticketKey)) },
			{ label: "Decision", ...locked(areaLocked("decisions")), run: promote("decisions", "decision") },
			{ label: "Question", ...locked(areaLocked("questions")), run: promote("questions", "question") },
			{ label: "Reference note", ...locked(areaLocked("reference")), run: promote("reference", "note") },
			...(replyCodeBlocks().length ? [{ label: "Snippet", ...locked(areaLocked("snippets")), run: () => void safely("Could not save snippet", () => saveReplySnippet()) }] : []),
			...(extractedTests().length ? [{ label: `Test cases of a plan (${extractedTests().length})…`, ...locked(plansLocked()), run: () => void safely("Could not add tests to plan", () => addReplyToPlanTests()) }] : []),
			"separator",
			...(hasCatalogDrift() ? [{ label: "Update catalogs", ...locked(catalogsLocked()), run: () => void safely("Could not update catalogs", () => updateCatalogs()) }] : []),
			{ label: "Compare with another file…", run: () => review_(true) },
		];
	};
	return (
		<div class={["entry", props.entry.role, { streaming: Boolean(props.entry.streaming) }]} aria-busy={props.entry.streaming ? "true" : undefined}>
			<Show when={props.entry.role === "agent"} fallback={<Show when={props.entry.role === "user"} fallback={<pre>{props.entry.text}</pre>}><Question text={props.entry.text} /></Show>}>
				<div ref={appMade} class="md" innerHTML={html()} onClick={(e) => void followReplyLink(e)} onKeyDown={followReplyKeyDown} />
				<Show when={!props.entry.streaming && props.entry.text.trim()}>
					<div class="agent-reply-actions" role="group" aria-label="Capture reply">
						<button type="button" class="link" title="Copy reply as Markdown" onClick={copyReply}>
							Copy
						</button>
						<For each={newFiles().files}>
							{(file) => (
								<button type="button" class="link" title={`See ${file.path} before it is created`} onClick={() => void safely("Could not open the review", () => reviewProposedEdit(props.entry.text, undefined, undefined, false, file))}>
									Create {baseName(file.path)}
								</button>
							)}
						</For>
						<Show when={canReview()}>
							<button type="button" class="link" title={`See the change in ${entryCode() ? baseName(entryCode()!) : "the open file"} before anything is applied`} onClick={() => review_()}>
								Review change
							</button>
						</Show>
						<Menu floating class="agent-reply-more" label="Save this reply" title="Keep this reply as a note, spec, decision, snippet or answer" items={saveItems}>
							Save as…
						</Menu>
					</div>
				</Show>
			</Show>
		</div>
	);
}

/** The files the agent changed, until they are kept or undone: as VS Code has them, over the question box. */
function ChangedFiles(props: { leave: () => void }) {
	const list = () => changes.list;
	const total = () => list().reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }), { added: 0, removed: 0 });
	const isBusy = () => agent.busy && !agent.elsewhere;
	// The button that was pressed goes with its file: the keyboard goes on to the next one, or to the question. Several
	// files go one after another, and each is saved: that is looked at once the last of them is done.
	let section: HTMLElement | undefined;
	const press = (act: () => Promise<unknown>) => () =>
		void act().then(() => {
			flush();
			if (document.activeElement && document.activeElement !== document.body) return;
			const next = snapshot(changes).list.length ? section?.querySelector<HTMLElement>("button.primary") : null;
			if (next) next.focus();
			else props.leave();
		});
	createEffect(() => workspaceKey(), () => restoreChanges());
	// A file that is opened again has its marks again.
	createEffect(
		() => [activePath(), activeDoc()?.model, list().find((c) => c.path === activePath())?.after] as const,
		([path, model, after]) => {
			if (path && model && after !== undefined) mark(path, snapshot(changes).list.find((c) => c.path === path));
		},
	);
	const name = (path: string) => (list().filter((c) => baseName(c.path) === baseName(path)).length > 1 ? relativeInWorkspace(path) : baseName(path));
	return (
		<Show when={list().length}>
			<section ref={section} class="agent-changes" aria-label="Files the agent changed">
				<Show when={list().length > 1}>
					<div class="agent-change">
						<strong>{list().length} files changed</strong>
						<Counts of={total()} />
						<NewProblems of={list()} />
						<button type="button" class="primary" disabled={isBusy()} title="Keep every change" onClick={press(() => keep())}>Keep</button>
						<button type="button" disabled={isBusy()} title="Put every file back as it was" onClick={press(() => undo())}>Undo</button>
					</div>
				</Show>
				<ul>
					<For each={list()}>
						{(change) => (
							<li class="agent-change">
								<button type="button" class="link agent-change-name" title={`See what changed in ${relativeInWorkspace(change.path)}`} onClick={() => see(change.path)}>{name(change.path)}</button>
								<Show when={change.before === null}><span class="agent-change-new">new</span></Show>
								<Counts of={change} />
								<NewProblems of={[change]} />
								<button type="button" class={{ primary: list().length === 1 }} disabled={isBusy()} aria-label={`Keep the change in ${baseName(change.path)}`} onClick={press(() => keep([change.path]))}>Keep</button>
								<button type="button" disabled={isBusy()} aria-label={`Undo the change in ${baseName(change.path)}`} onClick={press(() => undo([change.path]))}>Undo</button>
							</li>
						)}
					</For>
				</ul>
			</section>
		</Show>
	);
}

/** How many problems the language server finds in these files that were not there before the agent, and the way to the first. */
function NewProblems(props: { of: readonly AgentChange[] }) {
	const withSome = createMemo(() => props.of.map((change) => ({ change, found: newProblems(change) })).filter((each) => each.found.length));
	const many = () => withSome().reduce((sum, each) => sum + each.found.length, 0);
	const words = () => `${many()} new ${many() === 1 ? "problem" : "problems"}`;
	return (
		<Show when={many()}>
			<button
				type="button"
				class={["link agent-change-problems", { error: withSome().some((each) => each.found[0]!.severity === 1) }]}
				aria-label={props.of.length === 1 ? `${words()} in ${baseName(props.of[0]!.path)}` : `${words()} in the changed files`}
				title={`${words()} since the agent's change:\n${withSome().flatMap((each) => each.found.map((d) => `${baseName(each.change.path)}:${d.line} ${d.message}`)).slice(0, 5).join("\n")}`}
				onClick={() => void seeProblem(withSome()[0]!.change)}
			>
				<Icon name={withSome().some((each) => each.found[0]!.severity === 1) ? "error" : "warning"} /> {many()}
			</button>
		</Show>
	);
}

function Counts(props: { of: { added: number; removed: number } }) {
	return (
		<span class="agent-change-counts" aria-label={`${props.of.added} lines added, ${props.of.removed} removed`}>
			<span class="added">+{props.of.added}</span> <span class="removed">−{props.of.removed}</span>
		</span>
	);
}

/** Inline approval card for opt-in interactive/read-only opencode `permission.asked` events (`shell` never allows "always"). */
function PermissionApprovalCard(props: { prompt: AgentPermissionPrompt }) {
	const [submitting, setSubmitting] = createSignal(false);
	const decide = async (decision: "once" | "always" | "reject") => {
		if (submitting()) return;
		setSubmitting(true);
		try {
			await replyPermission(props.prompt.sessionID, props.prompt.id, decision);
		} finally {
			setSubmitting(false);
		}
	};
	return (
		<div class="agent-approval-card" role="alertdialog" aria-label={`Permission requested: ${props.prompt.action}`}>
			<div class="agent-approval-head">
				<Icon name="shield" />
				<strong>Permission requested</strong>
				<span class="agent-approval-badge">{props.prompt.action}</span>
			</div>
			<Show when={props.prompt.message}>
				<p class="agent-approval-msg">{props.prompt.message}</p>
			</Show>
			<Show when={props.prompt.resources.length > 0}>
				<ul class="agent-approval-resources">
					<For each={props.prompt.resources.slice(0, 8)}>
						{(res) => (
							<li>
								<code>{res}</code>
							</li>
						)}
					</For>
				</ul>
			</Show>
			<div class="agent-approval-actions">
				<button type="button" class="primary" disabled={submitting()} onClick={() => void decide("once")}>
					Allow once
				</button>
				<Show when={props.prompt.allowAlways}>
					<button type="button" disabled={submitting()} onClick={() => void decide("always")}>
						Allow always
					</button>
				</Show>
				<button type="button" disabled={submitting()} onClick={() => void decide("reject")}>
					Deny
				</button>
			</div>
		</div>
	);
}

/** Inline question form card for opt-in interactive opencode `form.created` events. */
function FormPromptCard(props: { form: AgentFormPrompt }) {
	const initial: Record<string, unknown> = {};
	for (const f of props.form.fields) {
		if (f.type === "boolean") initial[f.key] = false;
		else if (f.options?.length) initial[f.key] = f.options[0]!.value;
		else initial[f.key] = "";
	}
	const [values, setValues] = createStore<Record<string, unknown>>(initial);
	const [submitting, setSubmitting] = createSignal(false);
	const submit = async (e: Event) => {
		e.preventDefault();
		if (submitting()) return;
		setSubmitting(true);
		try {
			await replyForm(props.form.sessionID, props.form.id, { ...snapshot(values) });
		} finally {
			setSubmitting(false);
		}
	};
	const cancel = async () => {
		if (submitting()) return;
		setSubmitting(true);
		try {
			await cancelForm(props.form.sessionID, props.form.id);
		} finally {
			setSubmitting(false);
		}
	};
	return (
		<form class="agent-approval-card agent-form-card" onSubmit={(e) => void submit(e)} aria-label={props.form.title}>
			<div class="agent-approval-head">
				<Icon name="question" />
				<strong>{props.form.title}</strong>
			</div>
			<div class="agent-form-fields">
				<For each={props.form.fields}>
					{(field) => (
						<label class="agent-form-field">
							<span class="agent-form-label">
								{field.title}
								<Show when={field.required}> *</Show>
							</span>
							<Show when={field.description}>
								<span class="agent-form-desc">{field.description}</span>
							</Show>
							<Show
								when={field.type === "boolean"}
								fallback={
									<Show
										when={Boolean(field.options?.length)}
										fallback={
											<input
												type={field.type === "number" ? "number" : "text"}
												required={Boolean(field.required)}
												value={String(values[field.key] ?? "")}
												onInput={(e) => {
													const raw = e.currentTarget.value;
													setValues((s) => {
														s[field.key] = field.type === "number" ? (raw === "" ? "" : Number(raw)) : raw;
													});
												}}
											/>
										}
									>
										<select
											value={String(values[field.key] ?? "")}
											onChange={(e) => {
												const val = e.currentTarget.value;
												setValues((s) => {
													s[field.key] = val;
												});
											}}
										>
											<For each={field.options ?? []}>
												{(opt) => <option value={opt.value}>{opt.label}</option>}
											</For>
										</select>
									</Show>
								}
							>
								<input
									type="checkbox"
									checked={Boolean(values[field.key])}
									onChange={(e) => {
										const checked = e.currentTarget.checked;
										setValues((s) => {
											s[field.key] = checked;
										});
									}}
								/>
							</Show>
						</label>
					)}
				</For>
			</div>
			<div class="agent-approval-actions">
				<button type="submit" class="primary" disabled={submitting()}>
					Submit
				</button>
				<button type="button" disabled={submitting()} onClick={() => void cancel()}>
					Cancel
				</button>
			</div>
		</form>
	);
}

/**
 * The prompts the project keeps in its knowledge base (ADR 0026): what its own people ask the agent again and again.
 * One still as its template has no words to offer.
 */
export const keptPrompts = (): DocFile[] => docs().filter((d) => d.exists && d.group === "knowledge" && d.kind === "prompts" && !isCatalog(d) && !d.untouched && /\.(md|markdown)$/i.test(d.name) && !/(^|[\\/])readme\.(md|markdown)$/i.test(d.name));

/** A kept prompt's words as they stand: in the editor if it is open there, on disk otherwise. */
async function wordsOf(file: DocFile): Promise<string> {
	const open = documents.get(canonical(file.path));
	return promptText(open ? open.model.getValue() : (await backend.read(file.path)).text);
}

/** Questions someone reading SSL they did not write tends to have. Each is sent with the selection, like any other. */
const CODE_STARTERS = ["Explain what this does, step by step.", "What could go wrong here, and with which input?", "Which cases should a test of this cover?", "Is anything here against the house style?"];
const TICKET_STARTERS = ["Where would I begin with this, and what does it touch?", "What does this leave open that I should ask about?", "Which cases should the tests of this cover?"];
const DOC_STARTERS = ["Does this still agree with the scripts?", "What is missing here for someone new to the project?", "What in this can be misunderstood?"];

/** What to ask first goes by what is in front: "step by step" fits a script, and says nothing of a ticket. */
export function startersFor(path: string | null | undefined, ticket: boolean): readonly string[] {
	if (!/\.(md|markdown)$/i.test(path ?? "")) return CODE_STARTERS;
	return ticket ? TICKET_STARTERS : DOC_STARTERS;
}

export function AgentPanel() {
	let unmounted = false;
	const starters = () => {
		const path = activePath();
		return startersFor(path, docs().some((d) => d.group === "tickets" && Boolean(path) && canonical(d.path) === canonical(path!)));
	};
	onCleanup(() => {
		unmounted = true;
	});
	onSettled(() => {
		void resume();
	});
	createEffect(
		() => [workspaceKey(state.workspace), state.workspace?.root, state.workspace?.folders?.map((f) => f.path).join("\0") ?? "", wsResetTick()] as const,
		() => {
			ensureAgentWorkspace();
		},
	);
	const replyLinkIndex = createMemo(() => buildReplyLinkIndex(docs(), state.workspace?.root), {
		equals: (a, b) => a.fingerprint === b.fingerprint,
	});
	createEffect(
		() => replyLinkIndex(),
		(idx) => {
			setActiveReplyIndex(idx);
		},
	);
	/** The box the question is typed in, for a starter to hand the keyboard to. */
	let box: HTMLTextAreaElement | undefined;
	createEffect(
		() => pendingDraft(),
		(handed) => {
			if (!handed) return;
			let cancelled = false;
			let awaitingConfirm = false;
			const stillOriginWs = () =>
				workspaceResetEpoch() === handed.originResetEpoch &&
				(workspaceKey(snapshot(state).workspace) ?? "") === handed.originRoot;
			void (async () => {
				if (!stillOriginWs()) {
					setPendingDraft((cur) => (cur?.seq === handed.seq ? null : cur));
					return;
				}
				const existing = untrack(draft).trim();
				if (existing && existing !== handed.text.trim()) {
					const REPLACE = "Replace draft";
					awaitingConfirm = true;
					const picked = await choose("Replace your current Agent draft?", [REPLACE]);
					awaitingConfirm = false;
					if (cancelled) return;
					if (picked !== REPLACE || !stillOriginWs()) {
						setPendingDraft((cur) => (cur?.seq === handed.seq ? null : cur));
						return;
					}
				}
				if (cancelled || !stillOriginWs()) {
					setPendingDraft((cur) => (cur?.seq === handed.seq ? null : cur));
					return;
				}
				setPendingDraft((cur) => (cur?.seq === handed.seq ? null : cur));
				ensureAgentWorkspace();
				const curWs = snapshot(state).workspace;
				if (!stillOriginWs()) return;
				const nextFiles: { path: string; rel: string }[] = [];
				if (curWs && handed.attachFiles?.length) {
					const seen = new Set<string>();
					for (const rawPath of handed.attachFiles) {
						if (!rawPath || !isInsideWorkspace(rawPath, curWs)) continue;
						const owner = folderForPath(rawPath, curWs);
						const ownerRel = owner ? relativeTo(owner.path, rawPath).replace(/\\/g, "/") : relativeInWorkspace(rawPath, curWs).replace(/\\/g, "/");
						if (!isAllowedContextPath(ownerRel)) continue;
						const rel = relativeInWorkspace(rawPath, curWs).replace(/\\/g, "/");
						const key = canonical(rawPath);
						if (seen.has(key)) continue;
						seen.add(key);
						nextFiles.push({ path: rawPath, rel });
					}
				}
				const add = () => {
					if (handed.withDiagnostics !== undefined) {
						setAgentCtx((s) => {
							s.withDiagnostics = Boolean(handed.withDiagnostics);
						});
					}
					const handoffTicket = handed.ticket?.trim();
					if (handoffTicket) goesWithTicket(handoffTicket);
					if (handed.withGoverningDocs) {
						setAgentCtx((s) => {
							s.withGoverningDocs = true;
						});
					}
					if (nextFiles.length) {
						setAgentCtx((s) => {
							for (const f of nextFiles) {
								if (!s.attachedFiles.some((cur) => canonical(cur.path) === canonical(f.path))) {
									s.attachedFiles.push(f);
								}
							}
						});
					}
				};
				if (handed.cleanContext) lendContext(handed.text, add);
				else add();
				setDraft(handed.text);
				setNotSent("");
				queueMicrotask(() => {
					if (!unmounted) box?.focus();
				});
			})();
			return () => {
				cancelled = true;
				if (awaitingConfirm) {
					setPendingDraft((cur) => (cur?.seq === handed.seq ? null : cur));
				}
			};
		},
	);
	const isBusy = () => agent.busy || agent.job || preparing();
	const { contentEdited, selectionMoved, codeToSend } = followCode(withSelection);
	const autoTicket = createMemo(() => (contentEdited(), resolvedAutoTicket()));
	const allTickets = createMemo(() =>
		docs()
			.filter((d) => d.exists && d.group === "tickets" && d.ticket)
			.sort((a, b) => (a.ticket ?? "").localeCompare(b.ticket ?? "", undefined, { numeric: true })),
	);
	const ticket = createMemo(() => {
		const picked = agentCtx.pickedTicket;
		return picked === null ? autoTicket() : picked;
	});
	const activeTicketDoc = createMemo(() => {
		const key = ticket();
		return key ? allTickets().find((d) => d.ticket?.toLowerCase() === key.toLowerCase()) : undefined;
	});
	const detectedRefTables = createMemo(() => {
		contentEdited();
		selectionMoved();
		liveSelectionVersion();
		const doc = activeDoc();
		if (!doc || doc.binary) return [] as DocFile[];
		const all = docs();
		if (!hasSchemaTables(all)) return [] as DocFile[];
		const place = tableSearchPlace(doc);
		const txt = !place ? "" : "text" in place ? place.text : searchableTextNow(place.model, place.selection);
		return referencedSchemaTables(txt, all, 6);
	});
	const detectedGoverningDocs = createMemo(() => {
		const ws = state.workspace;
		const root = ws?.root ?? "";
		if (!root) return [] as GoverningContextItem[];
		gitVersion();
		return collectGoverningDocsForContext(
			docs().filter((d) => d.exists && !isCatalog(d)),
			root,
			activePath(),
			undefined,
			ws,
			gitRepos(),
		);
	});
	// Declared above `preSendEstimate` so Solid 2.0.3's eager createMemo init never hits a TDZ ReferenceError on `modelOf`.
	const effectiveModels = createMemo(() => effectiveAgentModels(agent.models, state.settings.agentOwnModels));
	const modelOf = (ref: string) => {
		const parsed = parseModelRef(ref);
		if (!parsed) return undefined;
		return effectiveModels().find((m) => parseModelRef(modelRef(m))?.normalized === parsed.normalized);
	};
	const usable = () => effectiveModels().filter((m) => m.tools || m.local);
	const currentModelInUsable = () => {
		const parsed = parseModelRef(currentModel());
		return Boolean(parsed && usable().some((m) => parseModelRef(modelRef(m))?.normalized === parsed.normalized));
	};
	/** True whenever the configured/active model is non-local — works both pre-start and after live `agentOwnModels` Settings edits (B8, Q2, Defect 2). */
	const configuredPaidModel = () => configuredPaidModelFor(currentModel(), agent.models, state.settings.agentOwnModels);
	const activeModelVariants = createMemo(() => modelOf(currentModel())?.variants ?? []);
	const activeRelPath = createMemo(() => {
		const p = activePath();
		const ws = state.workspace;
		if (!p || !ws || !isInsideWorkspace(p, ws)) return "";
		return relativeInWorkspace(p, ws).replace(/\\/g, "/");
	});
	const matchingRules = createMemo(() => matchingInstructionsForFile(latestCustomSnap()?.instructions ?? [], activeRelPath()));
	const activeFileDiagnostics = createMemo(() => {
		const p = activePath();
		const ws = state.workspace;
		const doc = activeDoc();
		if (!p || !ws || !isAllowedWorkspaceFile(p, ws) || !doc || doc.binary || doc.model.isDisposed()) return [] as DiagnosticLike[];
		const list = lspDiagnostics[doc.model.uri.toString()] ?? [];
		return list.filter((d) => d.severity <= 2);
	});
	// Real measured next-turn delta size & token budget (approx 1 token ≈ 4 chars), debounced (350ms) and decoupled from cursor-selection moves.
	const rawDeltaSrc = createMemo(
		() => {
			const ws = state.workspace;
			const rawRoot = ws?.root;
			const rawKey = workspaceKey(ws);
			if (!rawRoot || !rawKey) return null;
			const curKey = canonical(rawKey);
			// Wait for ensureAgentWorkspace() to reset agentCtx before kicking off an initial or cross-workspace query.
			if (agentCtx.root !== curKey) return null;
			const targetTicket = ticket();
			const sendWork = Boolean(targetTicket) && (agentCtx.pickedTicket !== null || withWork());
			const files = agentCtx.attachedFiles.map((f) => ({ path: f.path, rel: f.rel }));
			const customAgent = agentCtx.activeCustomAgent ? { ...agentCtx.activeCustomAgent } : null;
			const skills = agentCtx.attachedSkills.map((sk) => ({ ...sk }));
			const rules = matchingRules();
			const activeDiags = activeFileDiagnostics();
			const ready = agent.status.state === "ready";
			const rtAgentIds = ready ? runtimeAgents().map((a) => a.id.toLowerCase()) : [];
			const rtSkillIds = ready ? runtimeSkills().map((s) => s.id.toLowerCase()) : [];
			const allDocs = docs();
			const curPath = activePath() ?? "";
			const curDoc = activeDoc();
			const gitSt = gitStatus();
			const reposSnap = gitRepos();
			return {
				root: rawRoot,
				wsKey: rawKey,
				workspaceSnapshot: ws,
				ticket: sendWork ? targetTicket : "",
				withDiag: agentCtx.withDiagnostics,
				activeDiags,
				diagKey: agentCtx.withDiagnostics
					? activeDiags.map((d) => `${d.severity}:${d.line}:${d.column ?? 0}:${d.code ?? ""}:${d.message}`).join("\n")
					: "",
				schema: agentCtx.withSchema,
				refTables: agentCtx.withRefTables,
				refTableKey: agentCtx.withRefTables ? detectedRefTables().map((d) => canonical(d.path)).join(",") : "",
				regs: agentCtx.withRegistries,
				st: agentCtx.withState,
				gitDiff: agentCtx.withGitDiff,
				govDocs: agentCtx.withGoverningDocs,
				gitVer: gitVersion(),
				gitStatusSnapshot: gitSt,
				gitReposSnapshot: reposSnap,
				docsSnapshot: allDocs,
				docsSig: `${allDocs.length}:${allDocs.map((d) => `${d.path}|${d.exists ? 1 : 0}|${d.title ?? ""}|${d.summary ?? ""}|${d.status ?? ""}|${d.ticket ?? ""}|${(d.tickets ?? []).join(",")}|${d.specs?.length ?? 0}|${d.plans?.length ?? 0}|${d.ticketFileCount ?? 0}|${d.rows ?? ""}`).join("\n")}`,
				curPath,
				activeDocSnapshot: curDoc,
				files,
				filesKey: files.map((f) => `${f.path}|${f.rel}`).join("\n"),
				activeCustomAgent: customAgent,
				customAgentKey: customAgent ? `${customAgent.id}|${customAgent.slug}|${customAgent.path ?? ""}` : "",
				attachedSkills: skills,
				skillsKey: skills.map((sk) => `${sk.id}|${sk.path ?? ""}|${sk.runtimeId ?? ""}`).join("\n"),
				matchingRules: rules,
				rulesKey: rules.map((r) => `${r.id}|${r.applyTo ?? ""}`).join("\n"),
				rtAgentIds,
				rtAgentKey: rtAgentIds.join(","),
				rtSkillIds,
				rtSkillKey: rtSkillIds.join(","),
				customVer: customizationsVersion(),
				tree: state.treeVersion,
				sent: sentTick(),
				budget: budgetFollowed(),
				script: withSelection() ? codeToSend()?.script : undefined,
				ed: contentEdited(),
				session: agent.chatSession ?? "",
			};
		},
		{
			equals: (a, b) =>
				a === b ||
				Boolean(
					a &&
						b &&
						a.root === b.root &&
						a.wsKey === b.wsKey &&
						a.ticket === b.ticket &&
						a.withDiag === b.withDiag &&
						a.diagKey === b.diagKey &&
						a.schema === b.schema &&
						a.refTables === b.refTables &&
						a.refTableKey === b.refTableKey &&
						a.regs === b.regs &&
						a.st === b.st &&
						a.gitDiff === b.gitDiff &&
						a.govDocs === b.govDocs &&
						a.gitVer === b.gitVer &&
						a.docsSig === b.docsSig &&
						a.curPath === b.curPath &&
						a.activeDocSnapshot === b.activeDocSnapshot &&
						a.filesKey === b.filesKey &&
						a.customAgentKey === b.customAgentKey &&
						a.skillsKey === b.skillsKey &&
						a.rulesKey === b.rulesKey &&
						a.rtAgentKey === b.rtAgentKey &&
						a.rtSkillKey === b.rtSkillKey &&
						a.customVer === b.customVer &&
						a.tree === b.tree &&
						a.sent === b.sent &&
						a.budget === b.budget &&
						a.script === b.script &&
						a.ed === b.ed &&
						a.session === b.session,
				),
		},
	);
	const [debouncedDeltaSrc, setDebouncedDeltaSrc] = createSignal<ReturnType<typeof rawDeltaSrc>>(null);
	let deltaSrcInitialized = false;
	createEffect(
		() => rawDeltaSrc(),
		(next) => {
			if (!next) {
				deltaSrcInitialized = false;
				setDebouncedDeltaSrc(null);
				return;
			}
			if (!deltaSrcInitialized) {
				deltaSrcInitialized = true;
				setDebouncedDeltaSrc(next);
				return;
			}
			const timer = setTimeout(() => setDebouncedDeltaSrc(next), 350);
			return () => clearTimeout(timer);
		},
	);
	const [measuredDelta] = createAsyncQuery(debouncedDeltaSrc, (src) =>
		untrack(async () => {
			if (!src.root || !src.wsKey) return { chars: 0, breakdown: [] as PreparedContext["breakdown"], dropped: [] as string[] };
			const curKey = canonical(src.wsKey);
			const already = sentContext.session === (src.session || null) && sentContext.root === curKey ? sentContext.hashes : new Map<string, string>();
			const prepared = await prepareContextDelta(
				src.ticket,
				{
					includeSchema: src.schema,
					includeRegistries: src.regs,
					includeState: src.st,
					ticketFiles: src.files,
				},
				already,
				{
					withDiagnostics: src.withDiag,
					withGitDiff: src.gitDiff,
					withGoverningDocs: src.govDocs,
					withRefTables: src.refTables,
				},
				{
					root: src.root,
					workspace: src.workspaceSnapshot,
					allDocs: src.docsSnapshot,
					activePath: src.curPath || null,
					activeDoc: src.activeDocSnapshot,
					activeDiagnostics: src.activeDiags,
					gitStatus: src.gitStatusSnapshot,
					gitRepos: src.gitReposSnapshot,
					activeCustomAgent: src.activeCustomAgent,
					attachedSkills: src.attachedSkills,
					matchingRules: src.matchingRules,
					runtimeAgentIds: new Set(src.rtAgentIds),
					runtimeSkillIds: new Set(src.rtSkillIds),
					script: src.script,
				},
			);
			return { chars: prepared.text.length, breakdown: prepared.breakdown, dropped: prepared.dropped };
		}),
	);
	const preSendEstimate = createMemo(() => {
		contentEdited();
		selectionMoved();
		liveSelectionVersion();
		let chars = draft().length;
		const parts: string[] = [];
		if (draft().trim()) parts.push(`prompt (~${Math.ceil(draft().length / 4)} tok)`);
		if (withSelection()) {
			const sent = codeToSend();
			if (sent?.code) {
				chars += sent.code.length;
				parts.push(`${sent.label} (~${Math.ceil(sent.code.length / 4)} tok)`);
			}
		}
		const delta = measuredDelta();
		let droppedCount = 0;
		if (delta) {
			chars += delta.chars;
			droppedCount = delta.dropped.length;
			for (const b of delta.breakdown) {
				if (b.status === "sent") parts.push(`${b.label} (sent)`);
				else if (b.status === "dropped") parts.push(`${b.label} (omitted: over budget)`);
				else if (b.status === "edited") parts.push(`${b.label} (updated ~${Math.ceil(b.chars / 4)} tok)`);
				else parts.push(`${b.label} (~${Math.ceil(b.chars / 4)} tok)`);
			}
		}
		const tokens = Math.ceil(chars / 4);
		const activeModel = modelOf(currentModel());
		// A model whose size is known is asked for no more than it takes; of another only a small context can be counted on.
		const warn = Boolean(((!activeModel || activeModel.local) && tokens > (activeModel?.context ? activeModel.context / 4 : 3500)) || droppedCount > 0);
		return { tokens, chars, warn, droppedCount, summary: parts.length ? parts.join(" + ") : "No context attached yet" };
	});
	const pickContextFile = async () => {
		const startWs = snapshot(state).workspace;
		const root = startWs?.root;
		if (!root) return notify("Open a folder first.");
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = canonical(root);
		const startReset = workspaceResetEpoch();
		const curAttached = snapshot(agentCtx).attachedFiles;
		const already = new Set(curAttached.map((f) => canonical(f.path)));
		const ticketFiles = (activeTicketDoc()?.ticketFiles ?? []).filter(
			(f) => !already.has(canonical(f.path)) && isInside(root, f.path) && isAllowedContextPath(relativeTo(root, f.path)),
		);
		const picked = await browseWorkspaceFile({
			title: "Attach file to Agent",
			root,
			pinned: ticketFiles.map((f) => ({ path: f.path, rel: f.rel, detail: f.rel })),
			pinnedLabel: ticket() || "Ticket",
			exclude: curAttached.map((f) => f.path),
		});
		if (!picked || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		const wsNow = snapshot(state).workspace;
		if (!wsNow || !isInsideWorkspace(picked.path, wsNow)) return;
		const owner = folderForPath(picked.path, wsNow);
		const ownerRel = owner ? relativeTo(owner.path, picked.path).replace(/\\/g, "/") : relativeInWorkspace(picked.path, wsNow).replace(/\\/g, "/");
		if (!isAllowedContextPath(ownerRel)) {
			notify("Hidden files and dotfiles cannot be attached to Agent context.", "error");
			return;
		}
		const rel = relativeInWorkspace(picked.path, wsNow).replace(/\\/g, "/");
		setAgentCtx((s) => {
			if (!s.attachedFiles.some((f) => canonical(f.path) === canonical(picked.path))) {
				s.attachedFiles.push({ path: picked.path, rel });
			}
		});
	};
	const pickedTicketMissing = createMemo(() => {
		const picked = agentCtx.pickedTicket;
		return Boolean(picked) && !allTickets().some((t) => t.ticket === picked);
	});
	let modelSelectEl: HTMLSelectElement | undefined;
	createEffect(
		() => [usable(), currentModel()] as const,
		([, model]) => {
			if (modelSelectEl && modelSelectEl.value !== model) modelSelectEl.value = model;
		},
	);
	const feed = createMemo(() => feedOf(agent.entries, agent.busy && !agent.elsewhere));
	// The conversation follows the reply as it is written, until the user scrolls up to read.
	let scroller: HTMLDivElement | undefined;
	let pinned = true;
	let lastTop = 0;
	const toEnd = () => {
		pinned = true;
		if (scroller) scroller.scrollTop = scroller.scrollHeight;
	};
	createEffect(
		() => [agent.entries.reduce((n, e) => n + e.text.length, agent.entries.length), agent.busy] as const,
		() => {
			if (pinned && scroller) scroller.scrollTop = scroller.scrollHeight;
		},
	);
	// It stays at its end too when it gets lower or narrower: a smaller window, or the list of changed files coming under it.
	onSettled(() => {
		if (!scroller) return;
		const observer = new ResizeObserver(() => {
			if (pinned && scroller) scroller.scrollTop = scroller.scrollHeight;
		});
		observer.observe(scroller);
		return () => observer.disconnect();
	});
	createEffect(draft, (text) => contextBack(text));
	// "Stop" goes away with the reply, and the keyboard was on it: what follows is mostly another question.
	createEffect(
		() => agent.busy,
		(busy, was) => {
			// With something written in it, a second Enter that was meant for the button would send that.
			if (was && !busy) setTimeout(() => keyboardIsLost() && !untrack(draft).trim() && box?.focus());
		},
	);
	const send = () => {
		const result = composerSend(untrack(draft), snapshot(agent).busy || jobIsOut() || preparingLock);
		setDraft(result.draft);
		setNotSent("");
		if (result.wait) askWhenDone(result.wait);
		if (result.send) askNow(writtenNow(result.send));
	};
	const askNow = (next: Waiting) => {
		toEnd();
		ensureAgentWorkspace();
		const here = whileOpen();
		const command = commandIn(next.text);
		void (async () => {
			const asks = command ? await applySlashCommand(command.item, command.args) : next.text;
			const sent = asks !== null && await safely("The question was not sent", () => askWith(next, asks));
			if (sent) contextBack();
			else if (here()) questionBack("", next);
		})();
	};
	askFromPanel = askNow;
	onCleanup(() => {
		if (askFromPanel === askNow) askFromPanel = null;
	});
	// A command that was to be asked while the panel was out of sight.
	onSettled(() => void queueMicrotask(() => !unmounted && nextQuestion()));

	const pickModel = async (select: HTMLSelectElement) => {
		const saved = await safely("The model was not changed", () => chooseModel(select.value));
		// Declined, or not saved: the list goes back to the model still in use.
		if (!saved) select.value = currentModelNow();
	};
	const newConversation = () => {
		questionBack();
		sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
		setSentTick((n) => n + 1);
		setAskedTicket(null);
		startNewThread();
		toEnd();
		box?.focus();
	};
	const clearConversation = async () => {
		if (isBusy()) return;
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		if (agent.entries.length > 0) {
			const CLEAR = "Clear conversation";
			if ((await choose("Clear the current conversation view? Saved conversations stay in History.", [CLEAR], { danger: CLEAR })) !== CLEAR) return;
		}
		if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset) || isBusy()) return;
		sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
		setSentTick((n) => n + 1);
		clearEntries();
	};
	const hasExportableThread = createMemo(() =>
		agent.entries.some((e) => (e.role === "user" || e.role === "agent") && e.text.trim().length > 0),
	);
	const formatThreadDate = (ms: number) => {
		const d = new Date(ms);
		if (Number.isNaN(d.getTime())) return "";
		return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
	};
	const openThreadHistory = async () => {
		if (isBusy()) return notify("Wait for the current reply to finish before switching conversations.");
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		const stillSameWs = () => !unmounted && sameWorkspaceSession(startKey, startRoot, startReset);
		const stillValid = () => stillSameWs() && !isBusy();
		const threads = agent.threads;
		if (!threads.length) return notify("No saved conversations for this workspace yet.");
		const activeThread = agent.activeThreadId ? threads.find((t) => t.id === agent.activeThreadId) : undefined;
		const hasPinned = threads.some((t) => t.pinned);
		const NEW_ID = "__new__";
		const TOGGLE_PIN = "__toggle_pin__";
		const DELETE_CURRENT = "__delete_current__";
		const CLEAR_ALL = "__clear_all__";
		const picked = await quickPick<string>({
			title: `Agent conversation history (${threads.length})`,
			placeholder: "Switch to a saved workspace thread…",
			items: [
				...threads.map((t) => {
					const msgCount = t.entryCount ?? t.entries.filter((e) => e.role === "user" || e.role === "agent").length;
					return {
						label: t.title,
						value: t.id,
						checked: t.id === agent.activeThreadId,
						badge: t.ticket
							? { text: t.ticket, tone: "active" as const }
							: t.pinned
								? { text: "Pinned", tone: "muted" as const }
								: undefined,
						detail: `${t.pinned ? "Pinned · " : ""}${msgCount} ${msgCount === 1 ? "msg" : "msgs"} · ${formatThreadDate(t.updatedAt)}`,
						icon: (t.pinned ? "pinned" : "note") as IconName,
					};
				}),
				{ label: "Start new conversation", value: NEW_ID, icon: "add", divide: true },
				...(activeThread
					? [
							{
								label: activeThread.pinned ? "Unpin current conversation" : "Pin current conversation",
								value: TOGGLE_PIN,
								icon: (activeThread.pinned ? "pin" : "pinned") as IconName,
								detail: activeThread.pinned ? "Allow automatic pruning on clear" : "Keep across history clears and pruning",
							},
							{
								label: "Delete current conversation",
								value: DELETE_CURRENT,
								icon: "trash" as const,
								danger: true,
							},
						]
					: []),
				{
					label: hasPinned ? "Clear unpinned thread history…" : "Clear saved thread history…",
					value: CLEAR_ALL,
					icon: "clear-all",
					danger: true,
				},
			],
		});
		if (!picked || !stillValid()) return;
		if (picked === NEW_ID) {
			newConversation();
			return;
		}
		if (picked === TOGGLE_PIN && activeThread) {
			const nextPinned = !activeThread.pinned;
			const ok = await pinThread(activeThread.id, nextPinned);
			if (ok && stillSameWs()) {
				mention(nextPinned ? "Pinned current conversation." : "Unpinned current conversation.");
			}
			return;
		}
		if (picked === DELETE_CURRENT && activeThread) {
			const DELETE = "Delete conversation";
			if ((await choose(`Delete "${activeThread.title}" from workspace history?`, [DELETE], { danger: DELETE })) !== DELETE) return;
			if (!stillValid()) return;
			const ok = await deleteThread(activeThread.id);
			if (ok && stillSameWs()) {
				sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
				setSentTick((n) => n + 1);
				notify("Deleted conversation from workspace history.");
			}
			return;
		}
		if (picked === CLEAR_ALL) {
			if (hasPinned) {
				const CLEAR_UNPINNED = "Clear unpinned";
				const CLEAR_EVERY = "Clear all (including pinned)";
				const action = await choose("Clear saved Agent conversation threads for this workspace?", [CLEAR_UNPINNED, CLEAR_EVERY], {
					danger: CLEAR_EVERY,
				});
				if ((action !== CLEAR_UNPINNED && action !== CLEAR_EVERY) || !stillValid()) return;
				const keepPinned = action === CLEAR_UNPINNED;
				const curAgent = snapshot(agent);
				const activeIsPinned = Boolean(
					curAgent.activeThreadId && curAgent.threads.find((t) => t.id === curAgent.activeThreadId)?.pinned,
				);
				if (!keepPinned || !activeIsPinned) {
					sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
					setSentTick((n) => n + 1);
				}
				clearSavedThreads(keepPinned);
				notify(keepPinned ? "Cleared unpinned Agent history (pinned conversations kept)." : "Cleared all saved Agent history for this workspace.");
			} else {
				const CONFIRM = "Clear history";
				if ((await choose("Clear all saved Agent conversation threads for this workspace?", [CONFIRM], { danger: CONFIRM })) !== CONFIRM) return;
				if (!stillValid()) return;
				sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
				setSentTick((n) => n + 1);
				clearSavedThreads(false);
				notify("Cleared saved Agent history for this workspace.");
			}
			return;
		}
		sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
		setSentTick((n) => n + 1);
		switchThread(picked);
		toEnd();
	};
	const exportThread = async () => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		const key = ticket() || state.settings.activeTicket?.trim() || ticketAtHand() || "";
		const md = formatAgentThreadMarkdown(agent.entries, { ticket: key || undefined });
		if (!md) return notify("There is no conversation to export yet.");
		const primaryRo = isPrimaryReadOnly(startWs);
		const ticketDoc = key
			? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase())
			: undefined;
		const targetRo = {
			question: isDocAreaReadOnly("questions", startWs),
			decision: isDocAreaReadOnly("decisions", startWs),
			ticket: Boolean(key) && (ticketDoc ? isPathReadOnly(ticketDoc.path, startWs) : isDocAreaReadOnly("tickets", startWs)),
		};
		const items = buildExportThreadItems(key, primaryRo, targetRo);
		const allWritesLocked = items.length === 1;
		const picked = await quickPick<"question" | "decision" | "ticket" | "copy">({
			title: "Export Agent conversation",
			placeholder: allWritesLocked
				? primaryRo
					? "Primary folder is read-only — copy formatted Markdown…"
					: "Target document folders are read-only — copy formatted Markdown…"
				: "Choose where to save this conversation…",
			items,
		});
		if (!picked || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		if (picked === "copy") {
			await (await import("../commands")).copyText(md, "Copied formatted Agent thread.");
			return;
		}
		const wsNow = snapshot(state).workspace;
		if (isPrimaryReadOnly(wsNow)) {
			return notify("Cannot write to the Primary workspace folder because it is read-only.", "error");
		}
		if (picked === "question") {
			if (isDocAreaReadOnly("questions", wsNow)) {
				return notify("Cannot save a Question because docs/knowledge/questions/ is read-only.", "error");
			}
			await promoteToKnowledge("questions", { body: md, ticket: key || undefined });
		} else if (picked === "decision") {
			if (isDocAreaReadOnly("decisions", wsNow)) {
				return notify("Cannot save a Decision because docs/knowledge/decisions/ is read-only.", "error");
			}
			await promoteToKnowledge("decisions", { body: md, ticket: key || undefined });
		} else if (picked === "ticket" && key) {
			const curTicketDoc = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
			if (curTicketDoc ? isPathReadOnly(curTicketDoc.path, wsNow) : isDocAreaReadOnly("tickets", wsNow)) {
				return notify(`Cannot append to ${key} because its ticket folder is read-only.`, "error");
			}
			await appendNoteToTicket(key, md);
		}
	};
	const loadKeptPrompt = (file: DocFile) => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		void (async () => {
			try {
				const words = await wordsOf(file);
				if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
				if (!words) return notify(`${file.title || file.name} has no words in it yet.`);
				let finalText = words;
				if (words.includes("<%") || words.includes("{{")) {
					const curWs = snapshot(state).workspace;
					const root = curWs?.root ?? "";
					const curPath = activePath() ?? "";
					const relPath = curPath && curWs ? relativeInWorkspace(curPath, curWs).replace(/\\/g, "/") : curPath && root ? relativeTo(root, curPath).replace(/\\/g, "/") : "";
					const fileName = curPath ? baseName(curPath) : "";
					const curDocMeta = curPath ? docs().find((d) => d.exists && canonical(d.path) === canonical(curPath)) : undefined;
					const title = curDocMeta?.title || (fileName ? fileName.replace(/\.[^.]+$/, "") : state.project?.name || state.workspace?.name || "Project");
					const dirRel = curPath && curWs ? relativeInWorkspace(dirName(curPath), curWs).replace(/\\/g, "/") : curPath && root ? relativeTo(root, dirName(curPath)).replace(/\\/g, "/") : "";
					const folder = dirRel;
					const rendered = await renderTemplate(words, {
						title,
						fileName,
						relativePath: relPath,
						fullPath: curPath || undefined,
						folder: folder === "." ? "" : folder,
						projectName: state.project?.name || state.workspace?.name || "Project",
						ticket: ticket() || state.settings.activeTicket?.trim() || "",
						selection: selectionContext()?.code ?? "",
						prompt: (label, def) => askDialog(label, def),
						suggest: async (labels, values, placeholder) => {
							if (!labels.length) return null;
							const idx = await quickPick<number>({
								title: placeholder || "Choose an option",
								placeholder: "Filter options…",
								items: labels.map((label, i) => ({
									label,
									value: i,
									detail: values[i] !== undefined && values[i] !== label ? String(values[i]) : undefined,
								})),
							});
							if (idx === null) return null;
							return values[idx] ?? labels[idx] ?? null;
						},
						clipboard: () => navigator.clipboard?.readText().catch(() => "") ?? "",
					});
					if (rendered.cancelled || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
					finalText = rendered.text;
				}
				setDraft(finalText);
				setNotSent("");
				box?.focus();
			} catch (e: any) {
				notify(String(e?.message ?? e), "error");
			}
		})();
	};
	/** Modified code/SQL files across ALL open Git repos that have governing specs, plans, schema docs, or tickets (Q3). */
	const changedCodeWithDocs = createMemo(() => {
		const ws = state.workspace;
		const root = ws?.root;
		if (!ws || !root) return [] as { rel: string; docs: string[] }[];
		const repos = gitRepos();
		const files: { path: string }[] = [];
		const seen = new Set<string>();
		const pushFile = (p: string) => {
			const k = canonical(p);
			if (seen.has(k)) return;
			seen.add(k);
			files.push({ path: p });
		};
		if (repos && repos.length > 0) {
			for (const repo of repos) {
				for (const f of repo.status?.files ?? []) pushFile(f.path);
			}
		} else {
			const st = gitStatus();
			for (const f of st?.files ?? []) pushFile(f.path);
		}
		if (!files.length) return [] as { rel: string; docs: string[] }[];
		const allDocs = docs();
		const out: { rel: string; docs: string[] }[] = [];
		for (const f of files) {
			if (!/\.(ssl|srvscr|ds|sql|ddl|pks|pkb|xfd|xml|js|ts|css|html)$/i.test(f.path)) continue;
			const ownerRoot = folderForPath(f.path, ws)?.path ?? root;
			const gov = docsGoverningFile(allDocs, f.path, ownerRoot);
			if (!gov.length) continue;
			out.push({
				rel: ((ws.folders?.length ?? 0) > 1 ? relativeInWorkspace(f.path, ws) : relativeTo(root, f.path)).replace(/\\/g, "/"),
				docs: gov.slice(0, 6).map((g) => relativeTo(root, g.file.path).replace(/\\/g, "/")),
			});
		}
		return out;
	});
	const docDriftStarterPrompt = () => {
		const changed = changedCodeWithDocs();
		if (!changed.length) return "";
		const lines = changed.slice(0, 10).map((c) => `- \`${c.rel}\` → governed by ${c.docs.map((d) => `\`${d}\``).join(", ")}`);
		return `Check whether the modified code files below have drifted from their governing project docs (specs, plans, schema docs, or #L code citations) and propose concise updates:\n\n${lines.join("\n")}`;
	};
	const releaseNotesStarterPrompt = () => {
		const key = ticket();
		if (!key) return "";
		const title = activeTicketDoc()?.title;
		return `Draft concise release notes and a dated STATE.md completion update for ${key}${title ? ` (${title})` : ""}, summarizing what changed, impacted STARLIMS objects, verification steps, and any rollback notes.`;
	};
	/** Grounds the doc-drift starter in actual Git diff + governing doc excerpts for tool-less local models. */
	const runDocDriftStarter = () => {
		const text = docDriftStarterPrompt();
		if (!text) return;
		setAgentCtx((s) => {
			s.withGitDiff = true;
			s.withGoverningDocs = true;
		});
		setWithSelection(false);
		setDraft(text);
		setNotSent("");
		const govCount = detectedGoverningDocs().length;
		notify(
			`Enabled + Git diff and + Governing docs (${govCount} ${govCount === 1 ? "doc" : "docs"}) for doc-drift review.`,
		);
		box?.focus();
	};
	/** Grounds release-notes drafting in local Git commits across ALL open Git repos for the active ticket + current Git diff + STATE.md (Q3). */
	const runReleaseNotesStarter = async () => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		const key = ticket();
		if (!key) return;
		setAgentCtx((s) => {
			s.withGitDiff = true;
			s.withState = true;
		});
		const commits = await aggregateReleaseNotesCommits(key, untrack(gitRepos) ?? []);
		if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		const basePrompt = releaseNotesStarterPrompt();
		let fullPrompt = basePrompt;
		if (commits.length) {
			const summaryLines = commits.slice(0, 15).map((c) => {
				const files = c.files
					.slice(0, 4)
					.map((f) => `${f.status[0] ?? "M"} ${f.path}`)
					.join(", ");
				const more = c.files.length > 4 ? ` (+${c.files.length - 4} more)` : "";
				return `- ${c.shortSha} ${c.subject}${files ? ` [${files}${more}]` : ""}`;
			});
			if (commits.length > 15) summaryLines.push(`- … and ${commits.length - 15} earlier commits`);
			fullPrompt = `${basePrompt}\n\nLocal commits mentioning ${key} (${commits.length}):\n${summaryLines.join("\n")}`;
		}
		setDraft(fullPrompt);
		setNotSent("");
		notify(
			commits.length
				? `Embedded ${commits.length} local ${commits.length === 1 ? "commit" : "commits"} for ${key} and enabled + Git diff & + STATE.md.`
				: `Enabled + Git diff & + STATE.md for ${key} release notes (no local commits mentioning ${key} yet).`,
		);
		box?.focus();
	};
	const customSnap = latestCustomSnap;
	onCleanup(
		onWorkspaceFullReset(() => {
			setNotSent("");
			setLatestCustomSnap(null);
			deltaSrcInitialized = false;
			setDebouncedDeltaSrc(null);
		}),
	);
	createEffect(
		() => [workspaceKey(state.workspace) ?? "", state.workspace?.root ?? "", customizationsVersion(), wsResetTick()] as const,
		([expectedKey, expectedRoot]) => {
			let cancelled = false;
			const startKey = expectedKey ? canonical(expectedKey) : null;
			const startRoot = expectedRoot ? canonical(expectedRoot) : null;
			const startReset = workspaceResetEpoch();
			void backend.customizations().then(
				(snap) => {
					if (!cancelled && !unmounted && sameWorkspaceSession(startKey, startRoot, startReset)) setLatestCustomSnap(snap);
				},
				() => {
					if (!cancelled && !unmounted && sameWorkspaceSession(startKey, startRoot, startReset)) setLatestCustomSnap(null);
				},
			);
			return () => {
				cancelled = true;
			};
		},
	);
	createEffect(
		() => [agent.status.state, workspaceKey(state.workspace) ?? "", state.workspace?.root ?? "", customizationsVersion(), wsResetTick()] as const,
		([st, expectedKey, expectedRoot]) => {
			if (st !== "ready") {
				setRuntimeAgents([]);
				setRuntimeSkills([]);
				setRuntimeCommands([]);
				return;
			}
			let cancelled = false;
			const startKey = expectedKey ? canonical(expectedKey) : null;
			const startRoot = expectedRoot ? canonical(expectedRoot) : null;
			const startReset = workspaceResetEpoch();
			void Promise.allSettled([
				backend.agent("agents", []) as Promise<AgentRuntimeAgentInfo[]>,
				backend.agent("skills", [[]]) as Promise<RuntimeSkillItem[]>,
				backend.agent("commands", []) as Promise<AgentRuntimeCommandInfo[]>,
			]).then(([agRes, skRes, cmdRes]) => {
				if (cancelled || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
				setRuntimeAgents(agRes.status === "fulfilled" && Array.isArray(agRes.value) ? agRes.value : []);
				setRuntimeSkills(skRes.status === "fulfilled" && Array.isArray(skRes.value) ? skRes.value : []);
				setRuntimeCommands(cmdRes.status === "fulfilled" && Array.isArray(cmdRes.value) ? cmdRes.value : []);
			});
			return () => {
				cancelled = true;
			};
		},
	);

	const activatePersona = async (persona: ActiveCustomAgentCtx | null) => {
		setPersonaModelHint("");
		setAgentCtx((s) => {
			s.activeCustomAgent = persona;
		});
		sentContext = { session: null, root: lastWorkspaceKey, hashes: new Map() };
		setSentTick((n) => n + 1);
		resetChatSession();
		if (!persona) return;
		// Auto-attach declared persona skills (matching Hub skills or opencode runtime skills).
		const wantedSkills = persona.skills ?? [];
		if (wantedSkills.length) {
			const hubSkills = untrack(customSnap)?.skills ?? [];
			const rtSkills = untrack(runtimeSkills);
			const toAdd: AttachedSkillCtx[] = [];
			for (const ref of wantedSkills) {
				const lower = ref.trim().toLowerCase();
				if (!lower) continue;
				const hubHit = hubSkills.find((sk) => sk.name.toLowerCase() === lower || sk.id.toLowerCase() === lower);
				const rtHit = rtSkills.find((rs) => rs.id.toLowerCase() === lower || rs.name.toLowerCase() === lower);
				if (hubHit) {
					toAdd.push({
						id: hubHit.id,
						name: hubHit.name,
						path: hubHit.path,
						...(rtHit ? { runtimeId: rtHit.id } : {}),
					});
				} else if (rtHit) {
					toAdd.push({
						id: `runtime:${rtHit.id}`,
						name: rtHit.name || rtHit.id,
						runtimeId: rtHit.id,
					});
				}
			}
			if (toAdd.length) {
				setAgentCtx((s) => {
					for (const item of toAdd) {
						if (!s.attachedSkills.some((x) => x.id === item.id || x.name.toLowerCase() === item.name.toLowerCase())) {
							s.attachedSkills.push(item);
						}
					}
				});
			}
		}
		// Handle persona model hint safely: auto-switch ONLY if confirmed local; otherwise show a one-click confirmation chip.
		const hinted = persona.model?.trim() ?? "";
		if (hinted) {
			const parsedHint = parseModelRef(hinted);
			const parsedCur = parseModelRef(currentModelNow());
			if (parsedHint && parsedHint.normalized !== parsedCur?.normalized) {
				const eff = effectiveAgentModels(snapshot(agent).models, snapshot(state).settings.agentOwnModels);
				const localInCatalog = eff.find((m) => parseModelRef(modelRef(m))?.normalized === parsedHint.normalized && m.local);
				if (localInCatalog) {
					const switched = await chooseModel(modelRef(localInCatalog));
					if (switched) notify(`Switched to persona model ${modelRef(localInCatalog)}.`);
				} else {
					setPersonaModelHint(hinted);
				}
			}
		}
	};

	const availableSkillCount = createMemo(() => {
		const seen = new Set<string>();
		for (const sk of customSnap()?.skills ?? []) seen.add(sk.name.toLowerCase());
		for (const rs of runtimeSkills()) seen.add((rs.name || rs.id).toLowerCase());
		return seen.size;
	});

	const availableAgentCount = createMemo(() => {
		const hub = customSnap()?.agents ?? [];
		const rtVisible = runtimeAgents().filter((a) => !a.hidden);
		return hub.length + rtVisible.length;
	});

	const pickSkill = async () => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		const hubSkills = customSnap()?.skills ?? [];
		const rtSkills = runtimeSkills();
		const rtByLower = new Map<string, RuntimeSkillItem>();
		for (const rs of rtSkills) {
			rtByLower.set(rs.id.toLowerCase(), rs);
			if (rs.name) rtByLower.set(rs.name.toLowerCase(), rs);
		}
		type SkillChoice = {
			key: string;
			ctx: AttachedSkillCtx;
			badge: { text: string; tone: "active" | "muted" };
			detail: string;
		};
		const choices: SkillChoice[] = [];
		const seenLower = new Set<string>();
		for (const sk of hubSkills) {
			const rtHit = rtByLower.get(sk.name.toLowerCase()) ?? rtByLower.get(sk.id.toLowerCase());
			seenLower.add(sk.name.toLowerCase());
			if (rtHit) seenLower.add(rtHit.id.toLowerCase());
			choices.push({
				key: sk.id,
				ctx: { id: sk.id, name: sk.name, path: sk.path, ...(rtHit ? { runtimeId: rtHit.id } : {}) },
				badge: {
					text: rtHit ? `${sk.scope === "workspace" ? "Workspace" : "User"} · opencode` : sk.scope === "workspace" ? "Workspace" : "User",
					tone: sk.scope === "workspace" ? "active" : "muted",
				},
				detail: sk.description,
			});
		}
		for (const rs of rtSkills) {
			const lowerId = rs.id.toLowerCase();
			const lowerName = (rs.name || rs.id).toLowerCase();
			if (seenLower.has(lowerId) || seenLower.has(lowerName)) continue;
			seenLower.add(lowerId);
			choices.push({
				key: `runtime:${rs.id}`,
				ctx: { id: `runtime:${rs.id}`, name: rs.name || rs.id, runtimeId: rs.id },
				badge: { text: "opencode", tone: "muted" },
				detail: rs.description || "Loaded in opencode runtime",
			});
		}
		if (!choices.length) {
			const picked = await choose("No Agent Skills (SKILL.md) found yet. Open Agent Customizations to create one?", ["Open Customizations"]);
			if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
			if (picked === "Open Customizations") openCustomizations("skills");
			return;
		}
		const already = new Set(snapshot(agentCtx).attachedSkills.map((s) => s.id));
		const picked = await quickPick<string>({
			title: "Attach Agent Skill to next turn",
			placeholder: "Search discovered Workspace, User, and opencode skills…",
			items: [
				...choices.map((c) => ({
					label: c.ctx.name,
					value: c.key,
					checked: already.has(c.key),
					badge: c.badge,
					detail: c.detail,
					icon: "extensions" as const,
				})),
				{ label: "Configure Agent Customizations…", value: "__open__", icon: "gear", divide: true },
			],
		});
		if (!picked || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		if (picked === "__open__") return openCustomizations("skills");
		const found = choices.find((c) => c.key === picked);
		if (!found) return;
		setAgentCtx((s) => {
			const exists = s.attachedSkills.some((x) => x.id === found.ctx.id);
			if (exists) s.attachedSkills = s.attachedSkills.filter((x) => x.id !== found.ctx.id);
			else s.attachedSkills.push(found.ctx);
		});
	};

	const pickCustomAgent = async () => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		const hubList = customSnap()?.agents ?? [];
		const rtList = runtimeAgents().filter((a) => !a.hidden);
		const rtById = new Map(rtList.map((a) => [a.id.toLowerCase(), a]));
		type AgentChoice = {
			key: string;
			ctx: ActiveCustomAgentCtx;
			badge: { text: string; tone: "active" | "muted" };
			detail: string;
		};
		const choices: AgentChoice[] = [];
		const seenSlugs = new Set<string>();
		for (const a of hubList) {
			const slugLower = (a.slug || a.name).toLowerCase();
			seenSlugs.add(slugLower);
			const loaded = rtById.has(slugLower);
			const metaBits = [
				a.permissionProfile && a.permissionProfile !== "sandbox" ? `profile:${a.permissionProfile}` : "",
				a.model ? `model:${a.model}` : "",
				a.skills?.length ? `${a.skills.length} ${a.skills.length === 1 ? "skill" : "skills"}` : "",
				a.description,
			].filter(Boolean);
			choices.push({
				key: a.id,
				ctx: {
					id: a.id,
					slug: a.slug || a.name,
					name: a.name,
					path: a.path,
					...(a.model ? { model: a.model } : {}),
					...(a.permissionProfile ? { permissionProfile: a.permissionProfile } : {}),
					...(a.skills?.length ? { skills: a.skills } : {}),
				},
				badge: {
					text: loaded ? `${a.scope === "workspace" ? "Workspace" : "User"} · opencode` : a.scope === "workspace" ? "Workspace" : "User",
					tone: a.scope === "workspace" ? "active" : "muted",
				},
				detail: metaBits.join(" · "),
			});
		}
		for (const ra of rtList) {
			if (seenSlugs.has(ra.id.toLowerCase())) continue;
			seenSlugs.add(ra.id.toLowerCase());
			choices.push({
				key: `runtime:${ra.id}`,
				ctx: {
					id: `runtime:${ra.id}`,
					slug: ra.id,
					name: ra.name || ra.id,
					...(ra.model ? { model: ra.model } : {}),
					runtimeOnly: true,
				},
				badge: { text: `opencode · ${ra.mode}`, tone: "muted" },
				detail: ra.description || "Built-in or discovered opencode agent",
			});
		}
		if (!choices.length) {
			openCustomizations("agents");
			return;
		}
		const curId = snapshot(agentCtx).activeCustomAgent?.id ?? "";
		const picked = await quickPick<string>({
			title: "Select Agent Persona",
			placeholder: "Choose a custom agent or opencode runtime agent…",
			items: [
				{ label: "Default SSL Studio Assistant", value: "__default__", checked: !curId, icon: "sparkle" },
				...choices.map((c) => ({
					label: c.ctx.name,
					value: c.key,
					checked: curId === c.key,
					badge: c.badge,
					detail: c.detail,
					icon: "hubot" as const,
				})),
				{ label: "Configure Custom Agents…", value: "__open__", icon: "gear", divide: true },
			],
		});
		if (!picked || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
		if (picked === "__open__") return openCustomizations("agents");
		if (picked === "__default__") {
			await activatePersona(null);
			return;
		}
		const found = choices.find((c) => c.key === picked);
		if (found) await activatePersona(found.ctx);
	};

	// Inline `/` slash-command picker (ADR 0057): blends Hub prompts/commands + opencode runtime commands with `$ARGUMENTS` expansion.
	type SlashItem = {
		key: string;
		command: string;
		slug: string;
		title: string;
		description: string;
		badge: string;
		path?: string;
		/** The prompt itself, for one that comes with SSL Studio and is in no file here. */
		text?: string;
		agent?: string;
		hasArguments?: boolean;
	};
	const allSlashItems = createMemo((): SlashItem[] => {
		const out: SlashItem[] = [];
		const seen = new Set<string>();
		for (const pf of customSnap()?.prompts ?? []) {
			const slug = pf.command.replace(/^\//, "").toLowerCase();
			if (!slug || seen.has(slug)) continue;
			seen.add(slug);
			out.push({
				key: pf.id,
				command: pf.command.startsWith("/") ? pf.command : `/${pf.command}`,
				slug,
				title: pf.title,
				description: pf.description,
				badge: pf.source === "opencode" ? "opencode" : pf.scope === "workspace" ? "Workspace" : "User",
				path: pf.path,
				agent: pf.agent,
				hasArguments: pf.hasArguments,
			});
		}
		// What comes with SSL Studio is there without being installed; a file of the same name, above, is the one meant.
		for (const own of STARTER_PACK_ITEMS) {
			if (own.kind !== "prompt" || seen.has(own.slug)) continue;
			seen.add(own.slug);
			const { title, description } = parsePromptFileDocument(own.content, own.slug);
			out.push({ key: own.id, command: `/${own.slug}`, slug: own.slug, title: title || own.name, description: title || description || own.description, badge: "", text: own.content });
		}
		// opencode's own commands work with its tools, on files and git. Without tools they only ask in vain.
		const withTools = (agentCtx.activeCustomAgent?.permissionProfile ?? "sandbox") !== "sandbox";
		for (const rc of withTools ? runtimeCommands() : []) {
			const slug = rc.name.replace(/^\//, "").toLowerCase();
			if (!slug || seen.has(slug)) continue;
			seen.add(slug);
			out.push({
				key: `runtime:${slug}`,
				command: `/${rc.name.replace(/^\//, "")}`,
				slug,
				title: rc.name,
				description: rc.description || "opencode runtime command",
				badge: "opencode",
			});
		}
		return out.sort((a, b) => Number(a.badge === "opencode") - Number(b.badge === "opencode") || a.slug.localeCompare(b.slug));
	});
	const [slashDismissedFor, setSlashDismissedFor] = createSignal<string | null>(null);
	const [slashIndex, setSlashIndex] = createSignal(0);
	const parsedSlash = createMemo(() => {
		const d = draft();
		// Once the name is written the list is done: what follows is said to the command.
		if (slashDismissedFor() === d || /^\/\S+\s/.test(d)) return null;
		return parseSlashDraft(d);
	});
	const slashMatches = createMemo(() => {
		const parsed = parsedSlash();
		if (!parsed) return [] as SlashItem[];
		const q = parsed.query;
		const list = allSlashItems();
		if (!q) return list.slice(0, 10);
		return list
			.filter((item) => item.slug.includes(q) || item.title.toLowerCase().includes(q) || item.description.toLowerCase().includes(q))
			.sort((a, b) => Number(b.slug.startsWith(q)) - Number(a.slug.startsWith(q)) || a.slug.localeCompare(b.slug))
			.slice(0, 10);
	});
	createEffect(
		() => [parsedSlash()?.query ?? "", slashMatches().length] as const,
		([, len]) => {
			setSlashIndex((idx) => (len === 0 ? 0 : Math.min(idx, len - 1)));
		},
	);
	/** Writes a command's name in the box, for what the person wants to add. Its text goes along when it is sent. */
	const pickCommand = (command: string, args = "") => {
		setDraft(`${command} ${args}`);
		setNotSent("");
		box?.focus();
	};
	/** The command a question is, with what was written after it. */
	const commandIn = (question: string) => {
		const typed = typedCommand(question);
		const item = typed && untrack(allSlashItems).find((i) => i.slug === typed.name);
		return item && (item.path || item.text) ? { item, args: typed.args } : null;
	};
	/** What a command asks, with its persona put on when it names one that is here. Null when it could not be read, which is said, or is not wanted any more. */
	const applySlashCommand = async (item: SlashItem, rawArgs: string): Promise<string | null> => {
		const startWs = snapshot(state).workspace;
		const startRawKey = workspaceKey(startWs);
		const startKey = startRawKey ? canonical(startRawKey) : null;
		const startRoot = startWs?.root ? canonical(startWs.root) : null;
		const startReset = workspaceResetEpoch();
		try {
			const text = item.text ?? (await backend.customizationRead(item.path!)).text;
			if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return null;
			const parsed = parsePromptFileDocument(text, item.slug);
			const expanded = substitutePromptArguments(parsed.body || text, rawArgs);
			if (parsed.agent) {
				const hubHit = (untrack(customSnap)?.agents ?? []).find(
					(a) => a.slug.toLowerCase() === parsed.agent!.toLowerCase() || a.name.toLowerCase() === parsed.agent!.toLowerCase(),
				);
				const rtHit = untrack(runtimeAgents).find((a) => a.id.toLowerCase() === parsed.agent!.toLowerCase());
				if (hubHit) {
					await activatePersona({
						id: hubHit.id,
						slug: hubHit.slug || hubHit.name,
						name: hubHit.name,
						path: hubHit.path,
						...(hubHit.model ? { model: hubHit.model } : {}),
						...(hubHit.permissionProfile ? { permissionProfile: hubHit.permissionProfile } : {}),
						...(hubHit.skills?.length ? { skills: hubHit.skills } : {}),
					});
				} else if (rtHit) {
					await activatePersona({
						id: `runtime:${rtHit.id}`,
						slug: rtHit.id,
						name: rtHit.name || rtHit.id,
						...(rtHit.model ? { model: rtHit.model } : {}),
						runtimeOnly: true,
					});
				}
				// Re-check workspace & mount state after awaiting persona/model prompt so a switch never leaks drafts (P2-8).
				if (unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return null;
			}
			return expanded;
		} catch (e: any) {
			notify(`The command ${item.command} could not be read, so nothing was sent: ${String(e?.message ?? e)}`, "error");
			return null;
		}
	};
	const onComposerKeyDown = (e: KeyboardEvent) => {
		if (e.isComposing || e.keyCode === 229) return;
		const matches = slashMatches();
		const parsed = parsedSlash();
		if (parsed && matches.length > 0) {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setSlashIndex((i) => (i + 1) % matches.length);
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setSlashIndex((i) => (i - 1 + matches.length) % matches.length);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setSlashDismissedFor(draft());
				return;
			}
			if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey))) {
				const chosen = matches[slashIndex()] ?? matches[0];
				if (chosen) {
					e.preventDefault();
					pickCommand(chosen.command, parsed.args);
					return;
				}
			}
		}
		if (shouldSendOnComposerKeyDown(e)) {
			e.preventDefault();
			send();
		}
		// Held down, it makes no lines in the box that it has just emptied.
		else if (e.repeat && e.key === "Enter" && !e.shiftKey) e.preventDefault();
	};

	const promptMenuItems = (): MenuItem[] => {
		const items: MenuItem[] = [];
		const kept = keptPrompts();
		if (kept.length) {
			for (const file of kept) items.push({ label: file.title || file.name, run: () => loadKeptPrompt(file) });
			items.push("separator");
		}
		const extraPrompts = (customSnap()?.prompts ?? []).filter((p) => p.source !== "knowledge");
		if (extraPrompts.length) {
			for (const pf of extraPrompts) {
				items.push({
					label: `${pf.command} — ${pf.title}`,
					run: () => pickCommand(pf.command.startsWith("/") ? pf.command : `/${pf.command}`),
				});
			}
			items.push("separator");
		}
		const contextual: MenuItem[] = [];
		if (changedCodeWithDocs().length) {
			contextual.push({
				label: `Check doc drift for ${changedCodeWithDocs().length} changed ${changedCodeWithDocs().length === 1 ? "file" : "files"}`,
				run: () => runDocDriftStarter(),
			});
		}
		if (ticket()) {
			contextual.push({
				label: `Draft release notes / STATE.md update (${ticket()})`,
				run: () => void runReleaseNotesStarter(),
			});
		}
		const curPath = activePath() ?? "";
		const ws = state.workspace;
		const root = ws?.root ?? "";
		const activeIsSsl = Boolean(curPath && (activeDoc()?.model.getLanguageId() === "ssl" || /\.(ssl|srvscr|ds)$/i.test(curPath)));
		const govDocs = detectedGoverningDocs();
		if (activeIsSsl && (ticket() || govDocs.length > 0)) {
			const relSsl = ws ? relativeInWorkspace(curPath, ws).replace(/\\/g, "/") : root ? relativeTo(root, curPath).replace(/\\/g, "/") : baseName(curPath);
			contextual.push({
				label: "Review active SSL against spec & decisions",
				run: () => {
					if (govDocs.length > 0) setAgentCtx((s) => { s.withGoverningDocs = true; });
					setDraft(
						`Review \`${relSsl}\` against its governing spec, plan, and settled project decisions. List any behavioral mismatches, missing guardrails, or house-style issues with exact line references.`,
					);
					setNotSent("");
					box?.focus();
				},
			});
		}
		if (state.workspace) {
			contextual.push({
				label: "Draft an ADR decision record (Context / Decision / Consequences)",
				run: () => {
					const key = ticket();
					setDraft(
						`Draft a concise ADR decision record${key ? ` for ${key}` : ""} with YAML frontmatter (title, status: proposed${key ? `, ticket: ${key}` : ""}) and clear sections: ## Context, ## Decision, and ## Consequences.`,
					);
					setNotSent("");
					box?.focus();
				},
			});
		}
		const activeDocMeta = curPath ? docs().find((d) => d.exists && canonical(d.path) === canonical(curPath)) : undefined;
		const hasSpecOrTicket = Boolean(ticket() || activeDocMeta?.group === "specs" || govDocs.some((g) => g.file.group === "specs"));
		if (hasSpecOrTicket) {
			contextual.push({
				label: "Generate test cases from active spec / ticket",
				run: () => {
					if (!ticket() && govDocs.length > 0) setAgentCtx((s) => { s.withGoverningDocs = true; });
					const targetLabel = ticket()
						? `${ticket()} and its linked specs`
						: activeDocMeta?.title || baseName(curPath) || "the active spec";
					setDraft(
						`Generate concrete test cases (happy path, boundary conditions, null/empty inputs, and STARLIMS regression checks) from ${targetLabel}. Format each case with Given / When / Expect and a Markdown checklist.`,
					);
					setNotSent("");
					box?.focus();
				},
			});
		}
		const { stale, missing } = staleCatalogSummary();
		const totalCat = stale.length + missing.length;
		if (totalCat) {
			contextual.push({
				label: `Reconcile ${totalCat === 1 ? "1 out-of-sync index" : `${totalCat} out-of-sync indexes`}`,
				run: () => {
					const startWs = snapshot(state).workspace;
					const startRawKey = workspaceKey(startWs);
					const startKey = startRawKey ? canonical(startRawKey) : null;
					const startRoot = startWs?.root ? canonical(startWs.root) : null;
					const startReset = workspaceResetEpoch();
					void staleCatalogSummaryAsync().then(({ prompt }) => {
						if (!prompt || unmounted || !sameWorkspaceSession(startKey, startRoot, startReset)) return;
						setWithSelection(false);
						setDraft(prompt);
						setNotSent("");
						box?.focus();
					});
				},
			});
		}
		if (contextual.length) {
			items.push(...contextual, "separator");
		}
		for (const text of starters()) items.push({ label: text, run: () => (setDraft(text), setNotSent(""), box?.focus()) });
		return items;
	};
	const tidyBlocked = () => {
		const doc = activeDoc();
		const ws = state.workspace;
		if (!doc) return "Open an SSL file to tidy it.";
		if (doc.model.getLanguageId() !== "ssl") return "Tidy works on SSL files. This is not one.";
		if (!ws || !isInsideWorkspace(doc.path, ws)) return "Open an SSL file inside the workspace to tidy it.";
		if (!isAllowedWorkspaceFile(doc.path, ws)) return "Cannot tidy hidden files or workspace metadata.";
		if (isPathReadOnly(doc.path, ws)) return "Cannot tidy a file inside a read-only workspace folder.";
		if (isPrimaryReadOnly(ws)) return "Cannot tidy while the Primary workspace folder is read-only (tidy notes are written to Primary design/).";
		if (isPathReadOnly(notePath(doc.path, ws.root, ws), ws)) return "Cannot tidy while the target tidy notes folder (design/) is read-only.";
		if (isBusy()) return "The agent is still working on the last request.";
		if (tidy.steps.includes("review")) return "A step is under review. Accept or reject it first.";
		return "";
	};
	const tidyStepReadOnlyReason = () => {
		const ws = state.workspace;
		const target = tidy.path;
		if (!target || !ws) return "";
		if (!isInsideWorkspace(target, ws)) return "The file being tidied is outside the open workspace.";
		if (isPathReadOnly(target, ws)) return "Cannot run tidy steps while this file's workspace folder is read-only.";
		if (isPrimaryReadOnly(ws)) return "Cannot run tidy steps while the Primary workspace folder is read-only.";
		if (isPathReadOnly(notePath(target, ws.root, ws), ws)) return "Cannot run tidy steps while the target tidy notes folder (design/) is read-only.";
		return "";
	};
	const canDismissTidy = () => Boolean(tidy.path) && !tidy.steps.includes("running") && !tidy.steps.includes("review");

	const moreItems = (): MenuItem[] => {
		const server = agent.status.serverMode === "service" ? "local service" : agent.status.serverMode === "remote" ? "remote" : "private";
		const nothingYet = "There is no conversation yet.";
		return [
			{ label: "Tidy this file, step by step", disabled: Boolean(tidyBlocked()), why: tidyBlocked(), run: () => void safely("Tidy did not start", startTidy) },
			{ label: "Insert a prompt…", run: () => void insertPrompt() },
			"separator",
			{ label: "Export conversation…", disabled: isBusy() || !hasExportableThread(), why: isBusy() ? "Wait for the reply." : nothingYet, run: () => void safely("Could not export conversation", () => exportThread()) },
			{ label: "Clear conversation", disabled: isBusy() || !agent.entries.length, why: isBusy() ? "Wait for the reply." : nothingYet, run: () => void clearConversation() },
			"separator",
			{ label: "Instructions, skills and prompts…", run: () => openCustomizations("skills") },
			{ label: "Agent settings…", run: () => void import("../commands").then((m) => m.openSettings("agent")) },
			agent.status.state === "ready"
				? { label: `Stop opencode ${agent.status.version ?? ""} (${server})`, run: () => void stop() }
				: { label: "Start opencode", disabled: agent.status.state === "starting", why: "opencode is starting.", run: () => void start() },
		];
	};
	const insertPrompt = async () => {
		const prompts = promptMenuItems().filter((item) => item !== "separator");
		const picked = await quickPick<number>({ title: "Insert a prompt", placeholder: "Prompts of this project, and questions to start from", items: prompts.map((item, value) => ({ label: item.label, value })) });
		if (picked !== null && !unmounted) prompts[picked]?.run();
	};
	const pickTicket = async () => {
		const [AUTO, NONE] = ["__auto__", ""];
		const picked = await quickPick<string>({
			title: "Which ticket is the question about?",
			placeholder: "Sends the ticket with its specs, decisions and open questions",
			items: [
				{ label: "The one at hand", value: AUTO, detail: autoTicket() || "none right now" },
				...allTickets().map((doc) => ({ label: doc.ticket!, value: doc.ticket!, detail: doc.title ?? "" })),
				{ label: "None", value: NONE },
			],
		});
		if (picked === null || unmounted) return;
		setAgentCtx((s) => { s.pickedTicket = picked === AUTO ? null : picked; });
		setWithWork(picked !== NONE);
		remember("agent.withWork", picked === NONE ? "no" : "yes");
	};
	const ticketGoes = () => Boolean(ticket()) && (agentCtx.pickedTicket !== null || withWork());
	const count = (n: number) => (n ? ` (${n})` : "");
	type Extra = "withDiagnostics" | "withRefTables" | "withSchema" | "withRegistries" | "withState" | "withGitDiff" | "withGoverningDocs";
	/** These go along unless they are taken off: there is nothing to show of them where there are none. */
	const ON_BY_ITSELF = new Set<Extra>(["withDiagnostics", "withRefTables"]);
	/** What can go along at a click: its name in the menu and on its chip, and whether there is any of it here. */
	const extras = (): { key: Extra; icon: IconName; label: string; chip: string; title: string; any: boolean }[] => [
		{ key: "withDiagnostics", icon: "warning", label: `Problems in this file${count(activeFileDiagnostics().length)}`, chip: `${activeFileDiagnostics().length} ${activeFileDiagnostics().length === 1 ? "problem" : "problems"}`, title: "Errors and warnings the language server found in this file", any: activeFileDiagnostics().length > 0 },
		{ key: "withRefTables", icon: "table", label: "The project's tables", chip: "Tables", title: `Columns of the project's tables, starting with the ones this code uses${detectedRefTables().length ? `: ${detectedRefTables().map((d) => d.title || d.name).join(", ")}` : ""}`, any: hasSchemaTables(docs()) },
		{ key: "withGoverningDocs", icon: "book", label: `Documents about this code${count(detectedGoverningDocs().length)}`, chip: "Its documents", title: detectedGoverningDocs().map((g) => g.file.title || g.file.name).join(", ") || "Specs, decisions and notes that name this code", any: detectedGoverningDocs().length > 0 },
		{ key: "withSchema", icon: "table", label: "Summary of all project tables", chip: "All tables", title: "A summary of the project's schema", any: true },
		{ key: "withRegistries", icon: "list-flat", label: ticket() ? `Registry rows about ${ticket()}` : "Registries, in short", chip: "Registries", title: "Rows of the project's CSV registries", any: true },
		{ key: "withState", icon: "note", label: "Project state (STATE.md)", chip: "STATE.md", title: "The summary in STATE.md", any: true },
		{ key: "withGitDiff", icon: "source-control", label: "Changes not committed yet", chip: "Git changes", title: "The staged and unstaged diff", any: Boolean(resolveGitDiffRepo(activePath(), state.workspace, gitRepos())?.status ?? gitStatus()) },
	];
	const goesWith = createMemo(() => {
		const chips: { id: string; icon: IconName; label: string; title: string; off: () => void }[] = [];
		const code = withSelection() ? codeToSend() : null;
		const file = baseName(activePath() ?? "");
		const unknownYet = withSelection() && !code && agent.status.state !== "ready" && activeDoc()?.model.getLanguageId() === "ssl";
		if (code) chips.push({ id: "code", icon: "file", label: /^the whole script/.test(code.label) ? file : code.label, title: codeSaid(code, activePath()), off: () => setWithSelection(false) });
		else if (unknownYet) chips.push({ id: "code", icon: "file", label: file, title: NOT_YET_KNOWN, off: () => setWithSelection(false) });
		if (ticketGoes()) chips.push({
			id: "ticket",
			icon: "tag",
			label: ticket(),
			title: pickedTicketMissing() ? "This ticket is not in the project's list" : `${activeTicketDoc()?.title || ticket()}, with its specs, decisions and open questions`,
			off: () => {
				setAgentCtx((s) => { s.pickedTicket = ""; });
				setWithWork(false);
				remember("agent.withWork", "no");
			},
		});
		for (const extra of extras()) if (agentCtx[extra.key] && (extra.any || !ON_BY_ITSELF.has(extra.key))) chips.push({ id: extra.key, icon: extra.icon, label: extra.chip, title: extra.title, off: () => setAgentCtx((s) => { s[extra.key] = false; }) });
		const persona = agentCtx.activeCustomAgent;
		if (persona) {
			const profile = persona.permissionProfile && persona.permissionProfile !== "sandbox" ? ` · ${persona.permissionProfile}` : "";
			chips.push({ id: "persona", icon: "hubot", label: `${persona.name}${profile}`, title: `The agent answers as ${persona.name}`, off: () => void safely("Could not take the agent off", () => activatePersona(null)) });
		}
		return chips;
	});
	const contextItems = (): MenuItem[] => {
		const inFront = activeDoc();
		const rules = matchingRules();
		return [
			{ label: inFront ? `Code of ${baseName(inFront.path)}` : "Code of the open file", checked: withSelection(), disabled: !inFront, why: "No file is open.", run: () => setWithSelection(!withSelection()) },
			...(allTickets().length || agentCtx.pickedTicket ? [{ label: ticketGoes() ? `Ticket ${ticket()}…` : "Ticket…", checked: ticketGoes(), run: () => void pickTicket() }] : []),
			...extras().filter((extra) => extra.any || (agentCtx[extra.key] && !ON_BY_ITSELF.has(extra.key))).map((extra) => ({ label: extra.label, checked: agentCtx[extra.key], run: () => setAgentCtx((s) => { s[extra.key] = !s[extra.key]; }) })),
			"separator",
			{ label: "File…", run: () => void pickContextFile() },
			{ label: "Skill…", disabled: !availableSkillCount(), why: "No skill was found for this project.", run: () => void pickSkill() },
			...(availableAgentCount() > 0 || agentCtx.activeCustomAgent ? [{ label: "Answer as…", run: () => void pickCustomAgent() }] : []),
			...(rules.length ? ["separator" as const, { label: `Instructions that apply to this file (${rules.length})…`, run: () => openCustomizations("instructions") }] : []),
		];
	};

	return (
		<div class="panel-body agent" data-panel="agent">
			<div class="panel-title">
				<span>Agent</span>
				<div class="agent-header-actions">
					<button type="button" class="agent-hdr-btn" aria-label="New conversation" disabled={isBusy()} title={isBusy() ? "Wait for this reply, or stop it, before starting a new conversation." : "New conversation: the agent will not see the earlier questions"} onClick={newConversation}>
						<Icon name="add" />
					</button>
					<button
						type="button"
						class="agent-hdr-btn"
						aria-label="Conversation history"
						disabled={isBusy()}
						title={agent.threads.length ? `Earlier conversations (${agent.threads.length})` : "Earlier conversations"}
						onClick={() => void safely("Could not open thread history", () => openThreadHistory())}
					>
						<Icon name="history" />
					</button>
					<Menu floating class="agent-more" label="More for the agent" title="Tidy, prompts, export and settings" items={moreItems}>
						<Icon name="ellipsis" />
					</Menu>
				</div>
			</div>
			{/* A server that is only not started yet needs no word: the first question starts it. */}
			<Show when={agent.status.state === "starting" || agent.status.state === "failed"}>
				<div class="agent-status" role="status">
					<span class={`dot ${agent.status.state}`} aria-hidden="true" />
					<span>{agent.status.state === "starting" ? "Starting opencode…" : "opencode failed"}</span>
				</div>
			</Show>
			{/* Why it is off, when startup failed or the configured server URL / binary could not be used. */}
			<Show when={agent.status.message || (state.info?.opencode && !state.info.opencode.ok && state.info.opencode.message)}>
				<p class="agent-note warn">{agent.status.message || state.info?.opencode?.message}</p>
			</Show>

			{/* Here while a file is being tidied. It starts from the menu above. */}
			<Show when={tidy.path}>
			<section class="tidy" aria-label="Tidy">
				<div class="tidy-head">
					<strong>Tidy</strong>
					<span class="spacer" />
					<Show when={canDismissTidy()}>
						<button type="button" onClick={() => resetTidy()} title="Close this tidy checklist">
							Dismiss
						</button>
					</Show>
					<button type="button" onClick={() => void safely("Tidy did not start", startTidy)} disabled={Boolean(tidyBlocked())} title={tidyBlocked() || (tidy.path && tidy.path === activePath() ? "Start again from step 1" : "Tidy the file in the editor, one reviewed step at a time")}>
						{tidy.path === activePath() ? "Restart" : "Tidy the open file"}
					</button>
				</div>
				<p class="tidy-about">{relativeInWorkspace(tidy.path!, state.workspace)}</p>
					<For each={STEPS}>
						{(step, i) => {
							const action = () => {
								const baseAct = stepAction(tidy.steps[i()]!, { busy: isBusy(), reviewOpen: review() !== null && review() === proposalOf(i()) });
								const roReason = tidy.steps[i()] !== "review" ? tidyStepReadOnlyReason() : "";
								return roReason ? { ...baseAct, disabled: true, title: roReason } : baseAct;
							};
							return (
								<>
									<div class={["tidy-step", tidy.steps[i()]!, { next: i() === tidy.steps.findIndex((s) => s !== "accepted" && s !== "unchanged") }]}>
										<Icon name={STEP_ICON[tidy.steps[i()]!] ?? "circle-outline"} class="icon" />
										<span class="label">
											{i() + 1}. {step.title}
										</span>
										<Show when={tidy.steps[i()] !== "pending" && tidy.steps[i()] !== "running"}>
											<span class="meta">{STEP_LABEL[tidy.steps[i()]!] ?? tidy.steps[i()]}</span>
										</Show>
										<button type="button" disabled={action().disabled} title={action().title} onClick={() => void (tidy.steps[i()] === "review" ? safely("The review did not open", () => showReview(i())) : runStep(i()))}>
											{action().label}
										</button>
									</div>
									<Show when={tidy.problems[i()]}>
										<p class="tidy-problem" role="status">{tidy.problems[i()]}</p>
									</Show>
								</>
							);
						}}
					</For>
					<p class="tidy-about">Notes go to {tidy.path ? relativeTo(state.workspace?.root, notePath(tidy.path, state.workspace?.root, state.workspace)) : ""}. Accepted steps are edits in the editor: save to keep them.</p>
			</section>
			</Show>

			<div class="conversation" ref={scroller} role="log" aria-label="Conversation with the agent" onScroll={() => { if (scroller) ({ pinned, top: lastTop } = followsEnd(scroller, { pinned, top: lastTop })); }}>
				<For
					each={feed()}
					keyed={(row) => row.id}
					fallback={
						<div class="agent-start">
							<p class="agent-note">Ask about the code in front of you, or type / for commands. What the agent changes is marked in the file, and you keep it or undo it.</p>
							{/* The project's own: what it keeps under its knowledge base's prompts. First, since the project chose them. Put in the box like the others, never sent from here. */}
							<Show when={keptPrompts().length}>
								<p class="agent-kept">Kept in this project</p>
								<ul class="agent-starters" aria-label="Prompts kept in this project">
									<For each={keptPrompts()}>
										{(file) => (
											<li>
												<button
													type="button"
													title={`Put this prompt in the box below${file.summary ? `: ${file.summary}` : ""}`}
													onClick={() => loadKeptPrompt(file)}
												>
													{file.title || file.name}
												</button>
											</li>
										)}
									</For>
								</ul>
							</Show>
							{/* Questions to start from: one puts its words in the box, to send as they are or to change first. */}
							<Show when={keptPrompts().length}>
								<p class="agent-kept">Questions to start from</p>
							</Show>
							<ul class="agent-starters" aria-label="Questions to start from">
								<For each={starters()}>
									{(text) => (
										<li>
											<button type="button" title="Put this in the box below" onClick={() => (setDraft(text), setNotSent(""), box?.focus())}>
												{text}
											</button>
										</li>
									)}
								</For>
							</ul>
						</div>
					}
				>
					{(row) => <FeedLine row={row()} />}
				</For>
				<For each={agent.pendingPermissions}>
					{(p) => <PermissionApprovalCard prompt={p} />}
				</For>
				<For each={agent.pendingForms}>
					{(f) => <FormPromptCard form={f} />}
				</For>
				<Show when={isBusy() && !agent.entries.some((e) => e.streaming) && agent.pendingPermissions.length === 0 && agent.pendingForms.length === 0}>
					<p class="agent-waiting" role="status">
						{preparing() && !agent.busy
							? "Preparing context…"
							: agent.stopping
								? "Stopping…"
								: agent.elsewhere
									? `The agent is working on a plan, a tidy or a review. Its answer appears there, not in this conversation.${agent.trouble ? ` ${agent.trouble}` : ""}`
									: agent.trouble || agent.doing || (agent.entries.at(-1)?.role === "user" ? "Waiting for the agent. A local model can take a while, and what it writes into a file shows when all of it is there." : "Working…")}
						<Show when={agent.busy && !agent.stopping}> <Waited /></Show>
					</p>
				</Show>
			</div>
			<ChangedFiles leave={() => box?.focus()} />
			<form class="composer" onSubmit={(e) => (e.preventDefault(), send())}>
				<Show when={parsedSlash() && slashMatches().length > 0}>
					<div class="agent-slash-menu" role="listbox" aria-label="Slash commands">
						<For each={slashMatches()}>
							{(item, idx) => (
								<button
									type="button"
									role="option"
									aria-selected={idx() === slashIndex() ? "true" : "false"}
									class={["agent-slash-item", { active: idx() === slashIndex() }]}
									onMouseEnter={() => setSlashIndex(idx())}
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => pickCommand(item.command, parsedSlash()?.args)}
								>
									<span class="agent-slash-cmd">{item.command}</span>
									<span class="agent-slash-desc">{item.description || item.title}</span>
									<Show when={item.badge}><span class="agent-slash-badge">{item.badge}</span></Show>
								</button>
							)}
						</For>
					</div>
				</Show>
				<Show when={waiting().length > 0}>
					<div class="composer-waits" role="group" aria-label="Asked when this reply ends">
						<For each={waiting()}>
							{(each, at) => (
								<div class="composer-next">
									<Icon name="history" />
									<span class="composer-next-text" title={each.text}>
										<strong>{at() ? "Then:" : "Next:"}</strong> {each.text}
										<Show when={each.path && each.path !== activePath()}><span class="muted"> · {baseName(each.path!)}</span></Show>
									</span>
									<button type="button" class="icon-btn" aria-label={`Edit the question “${each.text.slice(0, 60)}”`} title="Put it back in the box" onClick={() => (takeBack(each, true), box?.focus())}>
										<Icon name="edit" />
									</button>
									<button type="button" class="icon-btn" aria-label={`Take the question “${each.text.slice(0, 60)}” away`} title="Do not ask it" onClick={() => (takeBack(each), box?.focus())}>
										<Icon name="close" />
									</button>
								</div>
							)}
						</For>
					</div>
				</Show>
				<textarea
					ref={box}
					aria-label="Question for the agent"
					placeholder={agent.busy || agent.job ? "Type the next question: it is asked when this reply ends" : "Ask about this code or type / for commands"}
					value={draft()}
					onInput={(e) => {
						setSlashDismissedFor(null);
						setDraft(e.currentTarget.value);
						setNotSent("");
					}}
					onKeyDown={onComposerKeyDown}
				/>
				<Show when={notSent()}>
					<p class="composer-note" role="status">
						{notSent()}
					</p>
				</Show>
				{/* Only what goes with the question, each taken off with a click. The rest is in "Add context". */}
				<div class="agent-ctx-chips" role="group" aria-label="Goes with the question">
					<Menu floating class="agent-add" label="Add context" title="Choose what to send with the question: code, ticket, tables, documents, files, skills" items={contextItems} home={() => box}>
						<Icon name="add" /> Context
					</Menu>
					<For each={goesWith()} keyed={(chip) => chip.id}>
						{(chip) => (
							<button type="button" class="agent-ctx-chip active" aria-label={`Leave out ${chip().label}`} title={`${chip().title}. Click to leave it out.`} onClick={() => chip().off()}>
								<Icon name={chip().icon} />
								<span>{chip().label}</span>
								<Icon name="close" />
							</button>
						)}
					</For>
					<Show when={personaModelHint()}>
						{(hint) => (
							<button
								type="button"
								class="agent-ctx-chip agent-ctx-hint"
								title={`Persona suggests model ${hint()}. Click to confirm switching models.`}
								onClick={() => {
									const target = hint();
									void safely("The model was not changed", async () => {
										const ok = await chooseModel(target);
										if (ok) setPersonaModelHint("");
									});
								}}
							>
								<Icon name="sparkle" />
								<span>Use {hint()}…</span>
							</button>
						)}
					</Show>
					<For each={agentCtx.attachedSkills}>
						{(sk) => (
							<button
								type="button"
								class="agent-ctx-chip active"
								aria-label={`Remove skill ${sk.name}`}
								title={`Remove skill "${sk.name}" from prompt context`}
								onClick={() => setAgentCtx((s) => { s.attachedSkills = s.attachedSkills.filter((x) => x.id !== sk.id); })}
							>
								<Icon name="extensions" />
								<span>{sk.name}</span>
								<Icon name="close" />
							</button>
						)}
					</For>
					<For each={agentCtx.attachedFiles}>
						{(tf) => (
							<button
								type="button"
								class="agent-ctx-chip active"
								aria-label={`Remove attached file ${tf.rel}`}
								title={`Remove ${tf.rel} from prompt context`}
								onClick={() => setAgentCtx((s) => { s.attachedFiles = s.attachedFiles.filter((x) => x.path !== tf.path); })}
							>
								<span>{tf.rel.split("/").pop()}</span>
								<Icon name="close" />
							</button>
						)}
					</For>
				</div>
				<Show when={configuredPaidModel()}>
					<p class="composer-note">The chosen model is not local: prompts may cost money.</p>
				</Show>
				<div class="composer-bar">
					<Show
						when={usable().length}
						fallback={
							<button type="button" class="agent-model-name" disabled={agent.status.state === "starting"} title="Start opencode to choose another model" onClick={() => void start()}>
								{state.settings.agentModel?.split("/").at(-1) || "Choose a model"}
							</button>
						}
					>
						<select class="agent-pick" aria-label="Model" title="Choose the model. $ marks models that may cost money; you are asked before one is used." ref={modelSelectEl} value={currentModel()} onChange={(e) => void pickModel(e.currentTarget)}>
							{/* A saved model opencode does not list must not read as the first one in the list. */}
							<Show when={!currentModelInUsable()}>
								<option value={currentModel()} disabled>
									{!currentModel()
										? "No model chosen"
										: modelOf(currentModel())
											? `${currentModel()} (does not support tools)`
											: `${currentModel()} (not in the list below)`}
								</option>
							</Show>
							{/* Under headings: a provider may offer hundreds, and the ones on this machine come first. */}
							<For each={groupModels(usable())} keyed={(g) => g.label}>
								{(group) => (
									<optgroup label={group().label}>
										<For each={group().models} keyed={(m) => modelRef(m)}>
											{(m) => (
												<option value={modelRef(m())}>
													{m().local ? `${m().name}${contextSaid(m().context) && !m().name.toUpperCase().includes(contextSaid(m().context)) ? ` ${contextSaid(m().context)}` : ""} · ${m().providerID}` : `$ ${m().name}`}
												</option>
											)}
										</For>
									</optgroup>
								)}
							</For>
						</select>
						<Show when={activeModelVariants().length > 0 || Boolean(state.settings.agentReasoningVariant)}>
							<select
								class="agent-pick"
								aria-label="Reasoning"
								title="How long the model reasons before it answers. More is slower, but better at finding faults in code. Auto: the model's own level, but none where it works in your files and each edit is checked."
								value={state.settings.agentReasoningVariant ?? ""}
								onChange={(e) => void safely("The reasoning variant was not changed", () => chooseReasoningVariant(e.currentTarget.value))}
							>
								<option value="">Reasoning auto</option>
								<Show when={Boolean(state.settings.agentReasoningVariant) && !activeModelVariants().includes(state.settings.agentReasoningVariant!)}>
									<option value={state.settings.agentReasoningVariant!}>{state.settings.agentReasoningVariant} (not on this model: its default is used)</option>
								</Show>
								<For each={activeModelVariants()}>{(v) => <option value={v}>{`Reasoning ${v}`}</option>}</For>
							</select>
						</Show>
					</Show>
					<span class="spacer" />
					{/* The size of what goes is said when it matters; otherwise it is in Send's tip. */}
					<Show when={preSendEstimate().warn || preSendEstimate().droppedCount > 0}>
						<span
							class="agent-token-meter warn"
							title={`Sent with your question: ${preSendEstimate().summary}${preSendEstimate().droppedCount > 0 ? ` (${preSendEstimate().droppedCount} left out: more than this model is sent at once)` : " (large for a small local model: consider taking something off)"}`}
						>
							{preSendEstimate().droppedCount > 0 ? `${preSendEstimate().droppedCount} left out` : `~${preSendEstimate().tokens} tokens`}
						</span>
					</Show>
					<Show
						when={agent.busy}
						fallback={
							<button class="primary" type="submit" disabled={isBusy()} title={`Send (${SEND_KEYS})${preSendEstimate().tokens > 0 ? `. About ${preSendEstimate().tokens.toLocaleString("en-US")} tokens: ${preSendEstimate().summary}` : ""}`}>
								Send
							</button>
						}
					>
						<Show when={draft().trim()}>
							<button type="submit" class="primary" title={`Ask this when the reply ends (${SEND_KEYS})`}>
								Ask next
							</button>
						</Show>
						<button type="button" class="agent-stop" title={agent.stopping ? "opencode was asked to stop this reply. Press again to ask once more." : "Stop this reply"} onClick={() => void safely("The reply was not stopped", interrupt)}>
							<Icon name="debug-stop" /> {agent.stopping ? "Stopping…" : "Stop"}
						</button>
					</Show>
				</div>
			</form>
		</div>
	);
}
