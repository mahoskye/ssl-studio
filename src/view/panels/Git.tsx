// Source control: what has changed since the last commit, what of it is
// staged for the next one, and the commit itself. A row shows its change
// beside what git has of the file; its menu stages it, takes it out again,
// or lets its changes go (after asking). Beside the branch stands the one
// step over the network that is due: publish, pull or push (ADR 0022).
import { OS } from "../../shared/osWords";
import { Icon } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { createContext, createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack, useContext } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { branchBeside, canFetch, lastCommitProblem, remoteDue } from "../../shared/gitRemote";
import { amendProblem, branchLabel, changeLetter, changeWord, chosenSaid, commitAsks, commitProblem, GIT_ACTIONS, NOTHING_STAGED, namesSaid, rowMenuEntries, SETTLED, SETTLED_NOT_STAGED, stagedOf, standsOn, stashName, stepMessage, unstagedOf, type GitFile, type GitStatus } from "../../shared/gitStatus";
import { formatTicketChangelog } from "../../shared/markdownDiff";
import { detectBranchTicketMismatch, ticketsOfBranch } from "../../shared/menuBar";
import type { RowMenuEntry } from "../../shared/contextMenu";
import { baseName, relativeTo } from "../../shared/paths";
import type { DocFile, GitGraphCommit, GitOwnChanges, GitStashResult, TicketGitCommit, WorkspaceGitRepo } from "../../shared/protocol";
import { codeMatchesRef, docsToLookAt, ticketsForFile, ticketsNotOver, ticketsToOffer, ticketWork } from "../../shared/workContext";
import { backend } from "../backend";
import { docAuditData } from "../docAudit";
import { languageFor } from "../editor/languages";
import { openComparison } from "../editor/Review";
import { FileMark } from "../FileMark";
import { branchText, canTrashInHost, commit, discard, discardMany, gitFailure, gitRepos, gitStatus, gitVersion, isOwnRepository, openConflict, projectLeft, refreshGit, remoteStepOf, repoAt, repoStatusFor, savedForCommit, showChange, showSide, stage, takeEverywhere, takeSide, tellGit, unstage, workIn, workOn } from "../git";
import { recall, remember } from "../graph/canvas";
import { CommitLanes, LanesBelow, lanesWidth } from "./CommitLanes";
import { commitLanes } from "../../shared/commitLanes";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { docs } from "../project";
import { appendNoteToTicket, staleCatalogSummary, ticketAtHand, updateCatalogs, updateManifest } from "../projectDocs";
import { activePath, canonical, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, mention, mentionDone, notify, onWorkspaceFullReset, openFile, state, workspaceFolders, workspaceKey } from "../state";
import {
	buildGitFileTree,
	buildRepoCommitDraft,
	canOfferGitInit,
	collectGitTreeFolderKeys,
	commitSubjectMetrics,
	folderRowMenuEntries,
	folderTrailInRepo,
	formatRelativeCommitTime,
	graphHeightFrom,
	GRAPH_MIN_H,
	nextGraphHeight,
	graphLabels,
	parseGitDecorations,
	parseStoredGraphOpen,
	parseStoredViewMode,
	pruneRepoDrafts,
	relPathInRepo,
	resolveCommitFileTarget,
	resolveTicketCommitKey,
	type GitTreeNode,
} from "./gitTree";
import { choose } from "../dialogs";
import { chooseFromMenu } from "./RowMenu";
import { rowPick } from "./rowPick";
import { SectionSplitter } from "./SectionSplitter";
import { IconButton, ReadOnlyLine, Row, Rows, type Point, type RowsApi } from "./Rows";

const { show: SHOW, open: OPEN, stage: STAGE, unstage: UNSTAGE, stash: STASH, discard: DISCARD, trash: TRASH, copyPath: COPY_PATH, copyRelative: COPY_RELATIVE, copyName: COPY_NAME, showInExplorer: SHOW_EXPLORER } = GIT_ACTIONS;

const VIEW_MODE_KEY = "git.viewMode";
const GRAPH_OPEN_KEY = "git.graphOpen";
const GRAPH_HEIGHT_KEY = "git.graphHeight";
const REPOS_OPEN_KEY = "git.reposOpen";

/** Per-repository commit message drafts (keyed by canonical repo root). Kept across panel hides and live folder edits. */
const [repoMessages, setRepoMessages] = createSignal<Record<string, string>>({});
/** Where a commit is being made. The signal draws it, and says it only then: two presses in one moment are told apart by the set. */
const committing = new Set<string>();
const [busyRepos, setBusyRepos] = createSignal<ReadonlySet<string>>(committing);
const isCommitting = (key: string, now: boolean) => (now ? committing.add(key) : committing.delete(key), setBusyRepos(new Set(committing)));
const [initializing, setInitializing] = createSignal(false);
const [initializingRepos, setInitializingRepos] = createSignal<Set<string>>(new Set());
/** Tree view (compacted folders) vs flat file list, persisted across reloads like VS Code. */
const [treeView, setTreeView] = createSignal(parseStoredViewMode(recall(VIEW_MODE_KEY)) === "tree");
/** Bottom Graph (recent local commits) accordion open state, persisted across reloads (defaults open). */
const [graphOpen, setGraphOpen] = createSignal(parseStoredGraphOpen(recall(GRAPH_OPEN_KEY)));
/** How high the Graph was dragged, in pixels; null while it has the share of the panel it begins with. */
const [graphHeight, setGraphHeight] = createSignal(graphHeightFrom(recall(GRAPH_HEIGHT_KEY)));
/** Top Source Control Repositories accordion open state in multi-root workspaces (defaults open). */
const [reposOpen, setReposOpen] = createSignal(recall(REPOS_OPEN_KEY) !== "false");
/** The last commit a repository's box is changing instead of making a new one, by canonical repo root. */
const [amending, setAmending] = createSignal<Record<string, { sha: string; message: string }>>({});
/** The repositories whose stashes are listed, by canonical root. Shut until asked: only then does git say which they are. */
const [stashesOpen, setStashesOpen] = createSignal<ReadonlySet<string>>(new Set());
/** What git last said of them, by the same root: there at once when the panel is shown again. */
const [stashesOf, setStashesOf] = createSignal<Readonly<Record<string, GitStashResult>>>({});
let messageRoot: string | undefined;
let commitDiffReq = 0;

/** Carries tree indentation depth & directory-trail visibility into `FileRow` without altering its props signature. */
const GitTreeDepthContext = createContext<{ depth: () => number; showDir: () => boolean }>({
	depth: () => 0,
	showDir: () => true,
});
/** Carries owning repository metadata into `FileRow` / `GitTreeNodeView` inside stacked multi-root repo sections. */
const GitRepoContext = createContext<{
	root: () => string;
	repoTop: () => string | null;
	folderRoots: () => readonly string[] | undefined;
	readOnly: () => boolean;
} | null>(null);

/** One quiet row that says how many stashes a repository has. It opens to them, each with what can be done with it. */
export const StashRows = (props: { root: string; count: number; readOnly: boolean }) => {
	const open = () => stashesOpen().has(canonical(props.root));
	const toggle = () =>
		setStashesOpen((was) => {
			const next = new Set(was);
			if (!next.delete(canonical(props.root))) next.add(canonical(props.root));
			return next;
		});
	createEffect(
		() => (open() ? { root: props.root, v: gitVersion() } : null),
		(asked) => {
			if (!asked) return;
			let over = false;
			void backend
				.gitStash("list", undefined, asked.root)
				.catch((e: any): GitStashResult => ({ ok: false, message: String(e?.message ?? e) }))
				.then((found) => over || setStashesOf((was) => ({ ...was, [canonical(asked.root)]: found })));
			return () => void (over = true);
		},
	);
	const listed = () => stashesOf()[canonical(props.root)];
	const role = () => (treeView() ? "treeitem" : "option");
	const said = () => `${props.count} ${props.count === 1 ? "stash" : "stashes"}`;
	const choose = async (entry: NonNullable<GitStashResult["entries"]>[number], at?: Point) => (await import("../commands")).gitStashChoose(entry, props.root, props.readOnly, { at });
	return (
		<>
			<Row class="tree-row git-stashes" role={role()} level={treeView() ? 1 : undefined} expanded={open()} key={`stashes:${props.root}`} label={said()} title={open() ? "Hide them" : "Show what is put aside"} onActivate={toggle} onToggle={toggle}>
				<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
				<span class="label">{said()}</span>
				<Show when={!treeView()}>
					<span class="visually-hidden">{open() ? "Open." : "Shut."}</span>
				</Show>
			</Row>
			<Show when={open()}>
				<For each={listed()?.entries ?? []} keyed={(entry) => entry.id ?? entry.ref}>
					{(entry) => (
						<Row class="tree-row git-stash" role={role()} level={treeView() ? 2 : undefined} key={`stash:${props.root}:${entry().id ?? entry().ref}`} label={stashName(entry().message)} title={`${entry().ref}: ${entry().message}. Enter asks what to do with it, and so does the menu key.`} onActivate={() => void choose(entry())} onMenu={(at) => void choose(entry(), at)}>
							<span class="label">{stashName(entry().message)}</span>
						</Row>
					)}
				</For>
				<Show when={listed()?.ok === false}>
					<p class="hint git-more">The stashes could not be read. git said: {listed()?.message}</p>
				</Show>
			</Show>
		</>
	);
};

/** As many files as a list shows: a folder of thousands that git was never told to ignore must not become thousands of rows. */
const ROWS_SHOWN = 500;
/** How many commits the graph begins with, and how many more it brings each time it is asked. */
const GRAPH_STEP = 25;
const GRAPH_MORE = 50;
/** The row of all that the branch brings, among the commits of which one is open. */
const OWN = "own";
/** The row of all that another branch brings, which somebody asked to look at. */
const REVIEWED = "reviewed";
const More = (props: { count: number }) => (
	<Show when={props.count > 0}>
		<p class="hint git-more">
			And {props.count} more, not listed. "Stage all" and "Unstage all" act on every one of them.
		</p>
	</Show>
);

const CODE_OR_SQL_RE = /\.(ssl|srvscr|ds|sql|ddl|pks|pkb|xfd|xml|js|ts|html|css)$/i;

/** What a folder with a repository of its own is called in the list, where a file has its change. */
const OWN_REPOSITORY = "a repository of its own";
/**
 * What the menu offers for such a folder. It has no change to show, no text to open and nothing to go back to: a
 * file's menu offered it "Move to trash…", which took the whole folder with its own history.
 */
const ownRepositoryMenu = (inWorkspace: boolean): RowMenuEntry[] => [
	STAGE,
	"separator",
	{ label: "Copy path", children: [COPY_PATH, ...(inWorkspace ? [COPY_RELATIVE] : []), COPY_NAME] },
	...(inWorkspace ? [SHOW_EXPLORER] : []),
];

function formatCommitDate(ms: number): string {
	const d = new Date(ms);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Platform-aware commit shortcut label (`Cmd+Enter` on macOS, `Ctrl+Enter` on Windows/Linux; C3-Q1 Option A, C3-7). */
export const commitShortcutLabel = (mac = isMacPlatform()): string => displayKeyForPlatform("ctrl+enter", mac);
/** Platform-aware repo multi-select click hint (`Cmd+Click` on macOS, `Ctrl+Click` elsewhere; C3-7). */
export const repoMultiSelectLabel = (mac = isMacPlatform()): string => (mac ? "Cmd+Click" : "Ctrl+Click");

/** Selected repository roots filter in Source Control Repositories (empty = show all repositories stacked, matching VS Code). */
const [selectedRepoRoots, setSelectedRepoRoots] = createSignal<Set<string>>(new Set());
/** Focused repository root driving Graph, Ticket commits, and header overflow actions in multi-root workspaces. */
const [focusedRepoRoot, setFocusedRepoRoot] = createSignal<string | null>(null);
/** The repository that was chosen in the panel, while it is one of those that are open. */
export const chosenGitRepo = (): WorkspaceGitRepo | undefined => {
	const root = untrack(focusedRepoRoot);
	return root ? (untrack(gitRepos) ?? []).find((repo) => canonical(repo.root) === canonical(root)) : undefined;
};
/** Monotonic reset epoch so in-flight init/commit `finally` blocks from an earlier workspace never wipe a new workspace's busy state (C3-8). */
let gitPanelResetEpoch = 0;

const messageForRepo = (repoRoot: string): string => repoMessages()[canonical(repoRoot)] ?? "";
const setMessageForRepo = (repoRoot: string, next: string | ((prev: string) => string)) => {
	const key = canonical(repoRoot);
	if (!key) return;
	setRepoMessages((prev) => {
		const cur = prev[key] ?? "";
		const val = typeof next === "function" ? next(cur) : next;
		return { ...prev, [key]: val };
	});
};
const amendOf = (repoRoot: string) => amending()[canonical(repoRoot)];
const endAmend = (repoRoot: string) =>
	setAmending((all) => {
		const next = { ...all };
		delete next[canonical(repoRoot)];
		return next;
	});

/** The last commit, when it may still be changed; says why and gives null when not. */
async function lastCommitFor(repoRoot: string, step: "amend" | "undo", stops: () => boolean) {
	const last = await tellGit("Git could not be asked about the last commit", stops, () => backend.gitLastCommit(repoRoot));
	const problem = last && lastCommitProblem(last.said, step);
	if (problem) notify(`${problem}.`);
	return last && !problem ? last.said : null;
}

/** The branch that is looked at beside the one that is checked out, by its whole name for git, until it is put away. */
const [reviewed, setReviewed] = createSignal<{ root: string; ref: string } | null>(null);
/** The row of the graph that is open, as it was left: the panel is drawn anew each time it is shown. */
const [expandedCommit, setExpandedCommit] = createSignal<string | null>(null);
/** The one that was asked for and is not drawn yet: its row is opened and gets the keyboard once, and not each time the panel is drawn. */
let toOpen: ReturnType<typeof reviewed> = null;
/** Shows all that a branch brings as the first row of the graph, open. */
export function reviewBranch(root: string, ref: string) {
	setGraphOpen(true);
	setFocusedRepoRoot(root);
	toOpen = { root, ref };
	setReviewed(toOpen);
}

/** What the panel does when a command asks for it, while it is drawn. */
let doInPanel: ((step: "commit" | "stage-all" | "unstage-all", root: string) => Promise<void>) | null = null;
/** Commits or stages everything as the panel's own buttons do. The panel may only be drawn in a moment, when the command has just opened it. */
export async function askOfPanel(step: "commit" | "stage-all" | "unstage-all", root: string, stops: () => boolean) {
	for (let tries = 0; !doInPanel && tries < 40; tries++) await new Promise((next) => setTimeout(next, 25));
	if (!stops()) await doInPanel?.(step, root);
}

/** Puts the keyboard at the end of a repository's message. The box may only be drawn in a moment, when a command has just opened the panel. */
export function typeMessageFor(repoRoot: string, tries = 20) {
	const key = canonical(repoRoot);
	setTimeout(() => {
		const box = [...document.querySelectorAll<HTMLTextAreaElement>("textarea[data-message-for]")].find((each) => each.dataset.messageFor === key);
		if (box) {
			box.focus();
			box.setSelectionRange(box.value.length, box.value.length);
		} else if (tries > 1) typeMessageFor(repoRoot, tries - 1);
	}, 25);
}

const UNCHANGED = "The last commit is as it was";
/** Turns the message box to the last commit. Words already typed stay, as its new message; an empty box takes its old one. */
export async function startAmend(repoRoot: string): Promise<void> {
	const stops = workIn(repoRoot, UNCHANGED);
	const last = await lastCommitFor(repoRoot, "amend", stops);
	if (!last || stops()) return;
	setAmending((all) => ({ ...all, [canonical(repoRoot)]: { sha: last.sha, message: last.message } }));
	setMessageForRepo(repoRoot, (cur) => (cur.trim() ? cur : last.message));
	typeMessageFor(repoRoot);
}

function cancelAmend(repoRoot: string) {
	const was = amendOf(repoRoot);
	endAmend(repoRoot);
	// The old message was only lent to the box; words typed since are the user's.
	if (was) setMessageForRepo(repoRoot, (cur) => (cur.trim() === was.message.trim() ? "" : cur));
}

/** Takes the last commit back. Its changes stay staged, and its message is put in the box when that is empty. */
export async function undoLastCommit(repoRoot: string): Promise<void> {
	const isStale = projectLeft();
	const stops = workIn(repoRoot, UNCHANGED);
	const last = await lastCommitFor(repoRoot, "undo", stops);
	if (!last) return;
	const undone = await tellGit(UNCHANGED, stops, () => backend.gitUndoCommit(last.sha, repoRoot));
	if (isStale()) return;
	if (undone) {
		cancelAmend(repoRoot);
		setMessageForRepo(repoRoot, (cur) => (cur.trim() ? cur : undone.said));
		mention(`Undid “${undone.said.split("\n")[0]}”. Its changes are staged again.`);
		typeMessageFor(repoRoot);
	}
	await refreshGit();
}

const runGitRemote = async (step: "fetch" | "pull" | "push", repoRoot: string, publish = false) => {
	const { gitRemoteForRepo } = await import("../commands");
	await gitRemoteForRepo(step, repoRoot || undefined, publish ? { publish } : {});
};

const UNDER_WAY = { fetch: "Fetching…", pull: "Pulling…", push: "Pushing…" } as const;

/** The one step over the network that is due beside the branch; nothing at all when there is none. */
const RemoteDue = (props: { root: string; status: GitStatus | null | undefined; name?: string; locked?: boolean }) => {
	const going = () => remoteStepOf(props.root);
	const due = () => (props.status ? remoteDue(props.status, props.locked) : "");
	const words = () => {
		const st = props.status;
		const where = props.name ? ` in ${props.name}` : "";
		if (due() === "publish") return { text: "Publish", icon: "arrow-up" as const, title: `The branch ${st!.branch} follows no branch on a remote yet. Push it to one${where}.` };
		if (due() === "pull") return { text: `Pull ${st!.behind}`, icon: "arrow-down" as const, title: `${st!.upstream} has ${st!.behind} ${st!.behind === 1 ? "commit" : "commits"} you don't have. Pull${where}.` };
		return { text: `Push ${st!.ahead}`, icon: "arrow-up" as const, title: `${st!.ahead} ${st!.ahead === 1 ? "commit is" : "commits are"} only on this machine. Push to ${st!.upstream}${where}.` };
	};
	return (
		<Show when={going() || due()}>
			<button
				type="button"
				class="git-remote-btn"
				aria-disabled={going() ? "true" : undefined}
				title={going() ? "Git is asking the remote" : words().title}
				onClick={() => !going() && void runGitRemote(due() === "pull" ? "pull" : "push", props.root, due() === "publish")}
			>
				<Icon name={going() ? "sync" : words().icon} />
				<span>{going() ? UNDER_WAY[going()!] : words().text}</span>
			</button>
		</Show>
	);
};

/** Says that the box changes the last commit, and lets that go. */
const AmendNote = (props: { root: string }) => (
	<Show when={amendOf(props.root)}>
		{(last) => (
			<p class="git-amend-note" role="status">
				<Icon name="edit" />
				<span title={last().message}>Changing the last commit: {last().message.split("\n")[0]}</span>
				<button type="button" class="link" onClick={() => cancelAmend(props.root)}>
					Cancel
				</button>
			</p>
		)}
	</Show>
);

/** Said over the message where a commit would be made on no branch: it is easily left behind, and then listed nowhere. */
const AloneNote = (props: { root: string; status: GitStatus | null | undefined }) => (
	<Show when={props.status?.detached}>
		<p class="git-amend-note" role="status">
			<Icon name="git-commit" />
			<span title="A commit is checked out, and no branch. What is committed here belongs to none until one is made.">On no branch, at {props.status!.branch}</span>
			<button type="button" class="link" onClick={() => void import("../commands").then((c) => c.gitCreateBranchForRepo(props.root))}>
				Create branch…
			</button>
		</p>
	</Show>
);

/** Clears module-scoped Source Control UI state on full workspace switch/close even when GitPanel is unmounted (Cycle 2 D5). */
function resetGitPanelWorkspaceState() {
	gitPanelResetEpoch += 1;
	messageRoot = undefined;
	commitDiffReq += 1;
	setRepoMessages({});
	setAmending({});
	setSelectedRepoRoots(new Set<string>());
	setFocusedRepoRoot(null);
	setReviewed(null);
	setExpandedCommit(null);
	committing.clear();
	setBusyRepos(new Set<string>());
	setInitializing(false);
	setInitializingRepos(new Set<string>());
}
onWorkspaceFullReset(resetGitPanelWorkspaceState);

type MountedGitPanelForTest = {
	collapsed: () => Set<string>;
	setCollapsed: (next: Set<string>) => void;
	expandedCommit: () => string | null;
	setExpandedCommit: (sha: string | null) => void;
	driftOpen: () => boolean;
	setDriftOpen: (v: boolean) => void;
	commitsOpen: () => boolean;
	setCommitsOpen: (v: boolean) => void;
	commitScope: () => "active" | "file";
	setCommitScope: (v: "active" | "file") => void;
	initRepoFor: (targetRoot?: string, isRo?: boolean) => Promise<void>;
	make: (root?: string) => Promise<void>;
	stageAll: () => Promise<boolean>;
	moreMenuItems: () => MenuItem[];
	graph: () => { commits: string[]; older: boolean; brought: string[] };
	showOlderCommits: () => void;
	/** The menu of a commit of the graph, as a right-click on its row opens it. */
	commitMenu: (shortSha: string) => void;
	ticketChips: () => string[];
};
let mountedPanelForTest: MountedGitPanelForTest | null = null;

/** Test seam exposing module-scoped & live mounted Source Control state for reset/staleness verification. */
export function gitPanelStateForTest() {
	return {
		drafts: repoMessages,
		amending,
		selectedRepos: selectedRepoRoots,
		focusedRepo: focusedRepoRoot,
		initializing,
		mounted: () => mountedPanelForTest,
		seedForTest: (drafts: Record<string, string>, selected: string[], focused: string | null) => {
			setRepoMessages({ ...drafts });
			setSelectedRepoRoots(new Set(selected.map((r) => canonical(r))));
			setFocusedRepoRoot(focused);
		},
	};
}

const isRepoReadOnly = (repo: WorkspaceGitRepo | null | undefined): boolean =>
	Boolean(repo && (repo.readOnly || isPathReadOnly(repo.root) || repo.folderRoots?.some((fr) => isPathReadOnly(fr))));
/** Filters blocked action values from a Git context menu and collapses redundant separators. */
function filterGitMenuByValues(entries: RowMenuEntry[], blocked: Set<string>): RowMenuEntry[] {
	const out: RowMenuEntry[] = [];
	for (const entry of entries) {
		if (entry === "separator") {
			if (out.length && out[out.length - 1] !== "separator") out.push(entry);
			continue;
		}
		if (typeof entry === "string") {
			if (!blocked.has(entry)) out.push(entry);
			continue;
		}
		if ("value" in entry && entry.value && blocked.has(entry.value)) continue;
		out.push(entry);
	}
	while (out.length && out[out.length - 1] === "separator") out.pop();
	return out;
}
/** Filters a file's context menu to read-only actions when the repository/folder is locked. */
function filterReadOnlyGitMenu(entries: RowMenuEntry[]): RowMenuEntry[] {
	return filterGitMenuByValues(entries, new Set<string>([STAGE, UNSTAGE, DISCARD, TRASH]));
}
/** Omits OS-trash action in browser host where moving files to trash is unavailable (Q2). */
function filterBrowserTrashMenu(entries: RowMenuEntry[]): RowMenuEntry[] {
	return filterGitMenuByValues(entries, new Set<string>([TRASH]));
}

export function GitPanel() {
	// git is asked again each time the panel is shown: a folder that has become a repository since (`git init` in a
	// terminal, a clone that finished) is found on a look at this panel, not only when the app is started again.
	onSettled(() => {
		void refreshGit();
	});
	const repoList = createMemo<WorkspaceGitRepo[]>(() => gitRepos() ?? []);
	const multiRepo = createMemo(() => repoList().length > 1);
	const isPrimaryRepo = (repo: WorkspaceGitRepo) => {
		const primary = state.workspace?.root;
		if (!primary) return false;
		const pCanon = canonical(primary);
		return canonical(repo.root) === pCanon || Boolean(repo.folderRoots?.some((r) => canonical(r) === pCanon));
	};
	const visibleRepos = createMemo<WorkspaceGitRepo[]>(() => {
		const list = repoList();
		const selected = selectedRepoRoots();
		if (!selected.size) return list;
		const filtered = list.filter((r) => selected.has(canonical(r.root)));
		return filtered.length ? filtered : list;
	});
	const currentRepo = createMemo<WorkspaceGitRepo | null>(() => {
		const list = repoList();
		if (!list.length) return null;
		const focused = focusedRepoRoot();
		if (focused) {
			const hit = list.find((r) => canonical(r.root) === canonical(focused));
			if (hit) return hit;
		}
		const vis = visibleRepos();
		return vis.find((r) => isPrimaryRepo(r)) ?? vis.find((r) => r.status) ?? vis[0] ?? list[0] ?? null;
	});
	const currentRepoRoot = () => currentRepo()?.root ?? state.workspace?.root ?? "";
	const currentStatus = () => {
		const repo = currentRepo();
		return repo ? repo.status : gitStatus();
	};
	const repoReadOnly = () => Boolean(isRepoReadOnly(currentRepo()) || (currentRepoRoot() && isPathReadOnly(currentRepoRoot())));
	const currentBranchText = () => {
		const cur = currentStatus();
		return cur ? branchLabel(cur) : branchText();
	};
	const toggleRepoSelection = (root: string, additive: boolean) => {
		const key = canonical(root);
		setFocusedRepoRoot(root);
		setSelectedRepoRoots((prev) => {
			if (additive) {
				const next = new Set(prev);
				if (next.has(key)) next.delete(key);
				else next.add(key);
				// If every repo is selected, normalize back to empty (= "all").
				if (next.size >= repoList().length) return new Set<string>();
				return next;
			}
			// Clicking the sole filtered repo clears the filter back to showing all repos (VS Code toggle).
			if (prev.size === 1 && prev.has(key)) return new Set<string>();
			return new Set<string>([key]);
		});
	};
	const clearRepoFilter = () => setSelectedRepoRoots(new Set<string>());
	createEffect(
		() => {
			const wsKey = workspaceKey(state.workspace) || undefined;
			const activeRoots = (state.workspace?.folders ?? []).map((f) => canonical(f.path));
			if (!activeRoots.length && state.workspace?.root) activeRoots.push(canonical(state.workspace.root));
			const root = wsKey ? `${wsKey}\x1f${activeRoots.join("\0")}` : undefined;
			return [root, activeRoots] as const;
		},
		([root, activeRoots]) => {
			if (root !== messageRoot) {
				messageRoot = root;
				setRepoMessages((prev) => pruneRepoDrafts(prev, activeRoots));
				setSelectedRepoRoots((prev) => {
					const keep = new Set(activeRoots);
					const next = new Set([...prev].filter((k) => keep.has(k)));
					return next.size ? next : new Set<string>();
				});
				setFocusedRepoRoot((prev) => (prev && activeRoots.includes(canonical(prev)) ? prev : null));
			}
		},
	);
	const staged = () => {
		const cur = currentStatus();
		return cur ? stagedOf(cur) : [];
	};
	const changes = () => {
		const cur = currentStatus();
		return cur ? unstagedOf(cur) : [];
	};
	const conflicts = createMemo(() => changes().filter((f) => f.unstaged === "conflict"));
	const ordinaryChanges = createMemo(() => changes().filter((f) => f.unstaged !== "conflict"));
	const isDiscardableFile = (f: GitFile) =>
		Boolean(f.unstaged && f.unstaged !== "conflict" && !isOwnRepository(f) && (f.unstaged !== "untracked" || canTrashInHost()));
	const discardableChanges = createMemo(() => ordinaryChanges().filter(isDiscardableFile));
	const primaryRepo = createMemo(() => repoList().find((r) => isPrimaryRepo(r)) ?? null);
	const primaryStatus = () => primaryRepo()?.status ?? gitStatus();
	const primaryReadOnly = () => Boolean(isRepoReadOnly(primaryRepo()) || isPrimaryReadOnly());
	/** Files staged above the workspace's folder: not listed, and in the commit all the same. */
	const above = () => currentStatus()?.stagedOutside ?? 0;
	const stagedTotal = () => staged().length + above();
	const [driftOpen, setDriftOpen] = createSignal(false);
	const [commitsOpen, setCommitsOpen] = createSignal(false);
	const [commitScope, setCommitScope] = createSignal<"active" | "file">("active");
	const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
	/** The commit all files of which are listed, not only the first ones. */
	const [allFilesOf, setAllFilesOf] = createSignal<string | null>(null);
	/** The button for more goes away or down: the keyboard goes to the first row that it brings. */
	const goesOnAt = (button: HTMLElement, rows: string) => {
		const list = button.closest("ul");
		const shown = list?.querySelectorAll(rows).length ?? 0;
		if (!list) return;
		const seen = new MutationObserver(() => {
			const next = list.querySelectorAll<HTMLElement>(rows)[shown];
			if (!next) return;
			seen.disconnect();
			if (document.activeElement === button || document.activeElement === document.body) next.focus({ preventScroll: true });
		});
		seen.observe(list, { childList: true, subtree: true });
		setTimeout(() => seen.disconnect(), 10_000);
	};
	const MoreFiles = (at: { commit: TicketGitCommit; shown: number }) => (
		<Show when={at.commit.files.length > at.shown && allFilesOf() !== at.commit.sha}>
			<li>
				<button type="button" class="git-graph-more" onClick={(e) => (goesOnAt(e.currentTarget, ".git-commit-file-btn"), setAllFilesOf(at.commit.sha))}>
					{`Show ${at.commit.files.length - at.shown} more ${at.commit.files.length - at.shown === 1 ? "file" : "files"}`}
				</button>
			</li>
		</Show>
	);
	// Reset component-local Source Control disclosure state on full workspace switch/close even while GitPanel stays mounted (C3-8).
	const stopPanelReset = onWorkspaceFullReset(() => {
		setDriftOpen(false);
		setCommitsOpen(false);
		setCommitScope("active");
		setCollapsed(new Set<string>());
	});
	onCleanup(stopPanelReset);
	const activeTicketKey = () => state.settings.activeTicket?.trim() || "";
	const fileTicketKey = createMemo(() => {
		const fromFile = ticketsForFile(docs(), activePath(), state.workspace?.root)[0];
		return fromFile || ticketAtHand() || "";
	});
	const displayedCommitTicket = createMemo(() =>
		resolveTicketCommitKey(commitScope(), activeTicketKey(), fileTicketKey()),
	);
	const branchMismatch = createMemo(() => detectBranchTicketMismatch(primaryStatus()?.branch, activeTicketKey(), docs().flatMap((d) => d.ticket ?? [])));
	const runGitCmd = async (id: string) => {
		const { runCommand } = await import("../commands");
		runCommand(id);
	};
	const runGitSwitchBranch = async (repoRoot?: string) => {
		const { gitSwitchBranchForRepo } = await import("../commands");
		await gitSwitchBranchForRepo(repoRoot);
	};
	const runGitStashFiles = async (paths: string[], repoRoot?: string) => (await import("../commands")).gitStashFiles(paths, repoRoot);
	const runGitStash = async (repoRoot?: string) => {
		const { gitStashForRepo } = await import("../commands");
		await gitStashForRepo(repoRoot);
	};

	const isCollapsed = (key: string) => collapsed().has(key);
	const toggleCollapsed = (key: string) =>
		setCollapsed((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});

	const toggleViewMode = () => {
		const next = !treeView();
		setTreeView(next);
		remember(VIEW_MODE_KEY, next ? "tree" : "list");
	};

	const toggleGraphOpen = () => {
		const next = !graphOpen();
		setGraphOpen(next);
		remember(GRAPH_OPEN_KEY, next ? "true" : "false");
	};

	let graphEl: HTMLElement | undefined;
	/** What the Graph and the changes above it have between them. */
	const graphRoom = () => graphEl?.parentElement?.clientHeight ?? 0;
	const dragGraph = (down: number) => {
		const next = nextGraphHeight(graphEl?.offsetHeight ?? GRAPH_MIN_H, down, graphRoom());
		setGraphHeight(next);
		remember(GRAPH_HEIGHT_KEY, String(next));
	};
	const resetGraph = () => {
		setGraphHeight(null);
		remember(GRAPH_HEIGHT_KEY, "");
	};
	/** With no change to list above it the Graph has the whole panel, and there is nothing to divide. */
	const graphAlone = () => !multiRepo() && !(currentStatus()?.files.length ?? 0);

	const toggleReposOpen = () => {
		const next = !reposOpen();
		setReposOpen(next);
		remember(REPOS_OPEN_KEY, next ? "true" : "false");
	};

	const relOfIn = (
		path: string,
		repo?: { root: string; repoTop?: string | null; folderRoots?: readonly string[] } | string,
	) => {
		if (typeof repo === "string") return relPathInRepo(path, repo || currentRepoRoot() || state.workspace?.root);
		const target = repo ?? currentRepo();
		return relPathInRepo(path, target?.root || state.workspace?.root, target?.repoTop, target?.folderRoots);
	};
	const relOf = (path: string) => relOfIn(path);

	const stagedTree = createMemo<GitTreeNode[]>(() =>
		treeView() ? buildGitFileTree(staged().slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOf(file.path) })), "staged") : [],
	);
	const changesTree = createMemo<GitTreeNode[]>(() =>
		treeView() ? buildGitFileTree(ordinaryChanges().slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOf(file.path) })), "changes") : [],
	);
	const conflictTree = createMemo<GitTreeNode[]>(() =>
		treeView() ? buildGitFileTree(conflicts().slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOf(file.path) })), "merge") : [],
	);

	const allCollapsibleKeys = createMemo(() => {
		const keys: string[] = [];
		if (multiRepo()) {
			for (const repo of visibleRepos()) {
				const rk = canonical(repo.root);
				keys.push(`repo:${rk}`);
				if (!repo.status) continue;
				const rStaged = stagedOf(repo.status);
				const rChanges = unstagedOf(repo.status);
				const rConflicts = rChanges.filter((f) => f.unstaged === "conflict");
				const rOrdinary = rChanges.filter((f) => f.unstaged !== "conflict");
				if (rConflicts.length) keys.push(`repo:${rk}:merge`);
				if (rStaged.length) keys.push(`repo:${rk}:staged`);
				if (rOrdinary.length) keys.push(`repo:${rk}:changes`);
				if (treeView()) {
					keys.push(
						...collectGitTreeFolderKeys(buildGitFileTree(rConflicts.slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOfIn(file.path, repo) })), `repo:${rk}:merge`)),
						...collectGitTreeFolderKeys(buildGitFileTree(rStaged.slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOfIn(file.path, repo) })), `repo:${rk}:staged`)),
						...collectGitTreeFolderKeys(buildGitFileTree(rOrdinary.slice(0, ROWS_SHOWN).map((file) => ({ file, relPath: relOfIn(file.path, repo) })), `repo:${rk}:changes`)),
					);
				}
			}
			return keys;
		}
		if (conflicts().length) keys.push("sec:merge");
		if (staged().length) keys.push("sec:staged");
		if (ordinaryChanges().length) keys.push("sec:changes");
		if (treeView()) {
			keys.push(
				...collectGitTreeFolderKeys(conflictTree()),
				...collectGitTreeFolderKeys(stagedTree()),
				...collectGitTreeFolderKeys(changesTree()),
			);
		}
		return keys;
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
		if (!allCollapsed()) setStashesOpen(new Set<string>());
		setCollapsed(allCollapsed() ? new Set<string>() : new Set(keys));
	};

	// Non-blocking pre-commit doc readiness advisory for staged changes:
	// untouched governing docs, drifted #L citations, stale/unstaged companion .plan.md for .plan.json,
	// broken links/anchors/YAML issues in staged .md files, open ticket tasks & questions,
	// newly added .ssl/.sql/.ds files missing from files.csv/database.csv, and stale INDEX.md catalogs.
	const docDrift = createMemo(() => {
		const root = state.workspace?.root;
		const pSt = primaryStatus();
		const stFiles = pSt ? stagedOf(pSt) : [];
		const chFiles = pSt ? unstagedOf(pSt) : [];
		type EmptyDrift = {
			governing: { file: DocFile; reason: string; unstaged?: GitFile }[];
			citations: NonNullable<ReturnType<typeof docAuditData>["citationIssues"]>;
			stalePlanSpecs: { planName: string; specPath: string; reason: string; unstaged?: GitFile }[];
			mdIssues: { path: string; line: number; label: string; detail: string }[];
			openTasks: ReturnType<typeof docAuditData>["openTasks"];
			openQuestions: DocFile[];
			unregisteredAdded: { path: string; rel: string; targetReg: DocFile; missingIn: string }[];
			hasFilesReg: boolean;
			staleCatalogCount: number;
			total: number;
		};
		if (!root || !stFiles.length) {
			return {
				governing: [],
				citations: [],
				stalePlanSpecs: [],
				mdIssues: [],
				openTasks: [],
				openQuestions: [],
				unregisteredAdded: [],
				hasFilesReg: false,
				staleCatalogCount: 0,
				total: 0,
			} as EmptyDrift;
		}
		const allDocs = docs();
		const docsByCanon = new Map(allDocs.filter((d) => d.exists).map((d) => [canonical(d.path), d]));
		const stagedSet = new Set(stFiles.map((f) => canonical(f.path)));
		const unstagedByPath = new Map(chFiles.map((f) => [canonical(f.path), f]));
		const stagedCode = stFiles.filter((f) => CODE_OR_SQL_RE.test(f.path));

		// 1. Untouched governing docs for staged code/SQL files
		const govMap = new Map<string, { file: DocFile; reason: string; unstaged?: GitFile }>();
		for (const cf of stagedCode) {
			for (const g of docsToLookAt(allDocs, cf.path, root)) {
				const k = canonical(g.file.path);
				if (stagedSet.has(k) || govMap.has(k)) continue;
				govMap.set(k, { file: g.file, reason: g.reason, unstaged: unstagedByPath.get(k) });
			}
		}

		// 2. Drifted #L code citations pointing into staged files
		const audit = docAuditData();
		const citations = (audit.citationIssues ?? []).filter((ci) => stagedSet.has(canonical(ci.targetPath)));

		// 3. Staged .plan.json files whose companion .plan.md is stale or unstaged
		const stalePlanSpecs: EmptyDrift["stalePlanSpecs"] = [];
		for (const sf of stFiles) {
			if (sf.staged === "deleted" || !sf.path.toLowerCase().endsWith(".plan.json")) continue;
			const specPath = sf.path.replace(/\.plan\.json$/i, ".plan.md");
			const specKey = canonical(specPath);
			if (stagedSet.has(specKey)) continue;
			const unstagedSpec = unstagedByPath.get(specKey);
			const specDoc = docsByCanon.get(specKey);
			const planDoc = docsByCanon.get(canonical(sf.path));
			if (unstagedSpec) {
				stalePlanSpecs.push({ planName: baseName(sf.path), specPath, reason: "modified, unstaged", unstaged: unstagedSpec });
			} else if (specDoc?.exists) {
				const older = Boolean(planDoc?.mtime && specDoc.mtime && planDoc.mtime > specDoc.mtime);
				stalePlanSpecs.push({
					planName: baseName(sf.path),
					specPath: specDoc.path,
					reason: older ? "plan doc older than plan" : "not staged with plan",
				});
			}
		}

		// 4. Broken links / anchors / YAML issues inside staged .md files
		const stagedMdSet = new Set(
			stFiles
				.filter((f) => f.staged !== "deleted" && /\.(md|markdown)$/i.test(f.path))
				.map((f) => canonical(f.path)),
		);
		const mdIssues: EmptyDrift["mdIssues"] = [];
		if (stagedMdSet.size) {
			for (const d of allDocs) {
				if (!d.exists || !stagedMdSet.has(canonical(d.path)) || !d.broken?.length) continue;
				for (const b of d.broken) {
					mdIssues.push({
						path: d.path,
						line: b.line,
						label: `${baseName(d.path)}:${b.line}`,
						detail: `broken link (${b.href})`,
					});
				}
			}
			for (const iss of audit.issues) {
				if (!stagedMdSet.has(canonical(iss.path))) continue;
				if (iss.kind === "orphan" || iss.kind === "stale") continue;
				mdIssues.push({
					path: iss.path,
					line: iss.line,
					label: `${baseName(iss.path)}:${iss.line}`,
					detail: `${iss.kind}: ${iss.message}`,
				});
			}
		}

		// 5. Open checklist tasks (- [ ]) and open Questions on ticket(s) touched by staged changes
		const stagedTicketKeys: string[] = [];
		const stagedTicketSet = new Set<string>();
		for (const sf of stFiles) {
			for (const k of ticketsForFile(allDocs, sf.path, root)) {
				const kl = k.toLowerCase();
				if (stagedTicketSet.has(kl)) continue;
				stagedTicketSet.add(kl);
				stagedTicketKeys.push(k);
			}
		}
		const ticketScopePaths = new Set<string>();
		const openQuestionsMap = new Map<string, DocFile>();
		for (const k of stagedTicketKeys) {
			const tDoc = allDocs.find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === k.toLowerCase());
			if (tDoc) ticketScopePaths.add(canonical(tDoc.path));
			for (const grp of ticketWork(allDocs, k)) {
				if (grp.kind === "spec") {
					for (const sp of grp.files) ticketScopePaths.add(canonical(sp.path));
				} else if (grp.kind === "question") {
					for (const q of grp.files) {
						const qk = canonical(q.path);
						if (!openQuestionsMap.has(qk)) openQuestionsMap.set(qk, q);
					}
				}
			}
		}
		const openTasks = stagedTicketSet.size
			? audit.openTasks.filter(
					(t) => (t.ticket && stagedTicketSet.has(t.ticket.toLowerCase())) || ticketScopePaths.has(canonical(t.path)),
				)
			: [];
		const openQuestions = [...openQuestionsMap.values()];

		// 6. Newly added (.ssl / .sql / .ds) files not yet listed in files.csv or database.csv
		const filesReg = allDocs.find((d) => d.exists && d.group === "registries" && /^files\.(csv|tsv|tab)$/i.test(d.name));
		const dbReg = allDocs.find((d) => d.exists && d.group === "registries" && /^database\.(csv|tsv|tab)$/i.test(d.name));
		const unregisteredAdded: EmptyDrift["unregisteredAdded"] = [];
		if (filesReg || dbReg) {
			for (const sf of stFiles) {
				if (sf.staged !== "added" || !/\.(ssl|sql|ds)$/i.test(sf.path)) continue;
				const inFiles = Boolean(filesReg?.codeRefs?.some((ref) => codeMatchesRef(sf.path, ref, root)));
				const inDb = Boolean(dbReg?.codeRefs?.some((ref) => codeMatchesRef(sf.path, ref, root)));
				if (inFiles || inDb) continue;
				const isSql = /\.sql$/i.test(sf.path);
				const targetReg = (isSql && dbReg) || filesReg || dbReg!;
				const missingIn =
					isSql && filesReg && dbReg
						? "files.csv / database.csv"
						: isSql && dbReg
							? dbReg.name
							: filesReg
								? filesReg.name
								: dbReg!.name;
				unregisteredAdded.push({
					path: sf.path,
					rel: relativeTo(root, sf.path).replace(/\\/g, "/"),
					targetReg,
					missingIn,
				});
			}
		}

		const catSummary = staleCatalogSummary();
		const staleCatalogCount = catSummary.stale.length + catSummary.missing.length;
		const governing = [...govMap.values()];
		const total =
			governing.length +
			citations.length +
			stalePlanSpecs.length +
			mdIssues.length +
			openTasks.length +
			openQuestions.length +
			unregisteredAdded.length +
			(staleCatalogCount > 0 ? 1 : 0);
		return {
			governing,
			citations,
			stalePlanSpecs,
			mdIssues,
			openTasks,
			openQuestions,
			unregisteredAdded,
			hasFilesReg: Boolean(filesReg),
			staleCatalogCount,
			total,
		};
	});

	/** How many commits the graph asks for, and for which repository: one more than it shows says whether there are older ones. */
	const [graphWants, setGraphWants] = createSignal({ root: "", many: GRAPH_STEP });
	const graphMany = () => (graphWants().root === currentRepoRoot() ? graphWants().many : GRAPH_STEP);
	const [askedCommits] = createAsyncQuery(
		() => {
			const root = currentRepoRoot();
			const st = currentStatus();
			return root && st && !st.initial ? { root, v: gitVersion(), many: graphMany() } : null;
		},
		async ({ root, many }): Promise<{ root: string; commits: GitGraphCommit[]; older: boolean }> => {
			const found = await backend.gitRecentLog(many + 1, root).catch(() => []);
			return { root, commits: found.slice(0, many), older: found.length > many };
		},
	);
	const recentCommits = () => askedCommits()?.commits;
	const olderCommits = () => askedCommits()?.older === true;
	const graphLanes = createMemo(() => commitLanes(recentCommits() ?? []));
	/** All that the branch brings, as one row above its commits. The graph does not wait for it. */
	const [askedOwn] = createAsyncQuery(
		() => {
			const root = currentRepoRoot();
			const st = currentStatus();
			return root && st && !st.initial ? { root, v: gitVersion() } : null;
		},
		async ({ root }) => ({ root, own: await backend.gitOwnChanges(root).catch(() => null) }),
	);
	type Brought = TicketGitCommit & { since: { sha: string; name: string; tip: string }; many: number };
	const broughtBy = (found: { root: string; own: GitOwnChanges | null } | undefined): Brought | null => {
		if (!found?.own?.commits || found.root !== currentRepoRoot()) return null;
		const { branch, base, since, sha, commits, files } = found.own;
		return { sha: `${since}..${sha}`, shortSha: branch, time: 0, author: "", subject: "", files, since: { sha: since, name: base, tip: sha }, many: commits };
	};
	const ownChanges = createMemo(() => broughtBy(askedOwn()));
	/** The same of a branch that somebody asked to look at. It goes when the branch has nothing of its own any more. */
	const reviewedHere = () => {
		const at = reviewed();
		return at && canonical(at.root) === canonical(currentRepoRoot()) ? at : null;
	};
	const [askedReview] = createAsyncQuery(
		() => {
			const at = reviewedHere();
			return at && currentStatus() ? { root: currentRepoRoot(), ref: at.ref, v: gitVersion() } : null;
		},
		async ({ root, ref }) => ({ root, own: await backend.gitOwnChanges(root, ref).catch(() => null) }),
	);
	const reviewedChanges = createMemo(() => (reviewedHere() ? broughtBy(askedReview()) : null));
	let reviewedRow: HTMLButtonElement | undefined;
	createEffect(
		() => (reviewedChanges() ? reviewedHere() : null),
		(at) => {
			// Once for each time it is asked for: after that the row is open or closed as it was left.
			if (!at || at !== toOpen) return;
			toOpen = null;
			setExpandedCommit(REVIEWED);
			setTimeout(() => reviewedRow?.focus());
		},
	);
	const showOlderCommits = () => setGraphWants({ root: currentRepoRoot(), many: graphMany() + GRAPH_MORE });
	/** The first look, not one for older commits or after a change: the list stays while it is asked again. */
	const graphLoading = () => askedCommits.loading && !(recentCommits()?.length && askedCommits()?.root === currentRepoRoot());

	const [ticketCommits] = createAsyncQuery(
		() => {
			const root = currentRepoRoot();
			const key = displayedCommitTicket();
			const hasRepo = Boolean(currentStatus());
			return root && key && hasRepo ? { root, key, v: gitVersion() } : null;
		},
		async ({ root, key }) => backend.gitTicketLog(key, 15, root).catch(() => []),
	);
	/** Why the box cannot commit now, or not make the last commit again when that is what it is doing. */
	const boxProblem = (status: GitStatus | null, repoRoot: string, words = messageForRepo(repoRoot)) => {
		const last = amendOf(repoRoot);
		return last ? amendProblem(status, words, last.message) : commitProblem(status, words);
	};
	const commitLabel = (repoRoot: string, count: number) => (amendOf(repoRoot) ? (count ? `Amend (+${count})` : "Amend") : count > 0 ? `Commit (${count})` : "Commit");
	const commitTitle = (repoRoot: string, count: number, where = "") =>
		amendOf(repoRoot)
			? `Make the last commit again${count ? ` with the ${count} staged ${count === 1 ? "file" : "files"}` : " with this message"}${where} (${commitShortcutLabel()})`
			: `Commit the ${count} staged ${count === 1 ? "file" : "files"}${where} (${commitShortcutLabel()})`;
	const message = () => messageForRepo(currentRepoRoot());
	// While a merge is under way the box has what git would write of it, unless something was typed there.
	const offered = new Map<string, string>();
	createEffect(
		() => (gitRepos() ?? [{ root: currentRepoRoot(), status: currentStatus() }]).map((repo) => [repo.root, stepMessage(repo.status, docs().flatMap((d) => d.ticket ?? []))] as const),
		(all) => {
			for (const [root, said] of all) {
				const before = offered.get(root);
				if (said === before) continue;
				setMessageForRepo(root, (typed) => (!typed.trim() || typed === before ? (said ?? "") : typed));
				if (said === undefined) offered.delete(root);
				else offered.set(root, said);
			}
		},
	);
	const setMessage = (next: string | ((prev: string) => string)) => setMessageForRepo(currentRepoRoot(), next);
	const isRepoBusy = (repoRoot: string) => busyRepos().has(canonical(repoRoot));
	const isRepoInitializing = (repoRoot: string) => initializingRepos().has(canonical(repoRoot));
	const problem = () =>
		repoReadOnly()
			? "This workspace folder is read-only"
			: isRepoBusy(currentRepoRoot())
				? "The commit is being made"
				: boxProblem(currentStatus() ?? null, currentRepoRoot());
	const subjectMetrics = createMemo(() => commitSubjectMetrics(message()));
	const folderIn = (path: string, repo?: { root?: string | null; repoTop?: string | null; folderRoots?: readonly string[] } | string) => {
		if (typeof repo === "string") return folderTrailInRepo(path, repo || currentRepoRoot() || state.workspace?.root);
		const target = repo ?? currentRepo();
		return folderTrailInRepo(path, target?.root || state.workspace?.root, target?.repoTop, target?.folderRoots);
	};
	/** Candidate ticket prefixes: the active ticket, then what the staged files say, then changed files, then the active file. */
	const suggestedTicketsFor = (stFiles: readonly GitFile[], chFiles: readonly GitFile[], repo: { root?: string; branch?: string }) => {
		const allDocs = docs();
		const root = state.workspace?.root;
		const keys: string[] = [];
		const add = (k: string) => {
			if (k && !keys.some((x) => x.toLowerCase() === k.toLowerCase())) keys.push(k);
		};
		const paths = [...stFiles, ...chFiles].map((f) => f.path);
		const last = ((askedCommits()?.root === repo.root && recentCommits()) || []).slice(0, 3).map((c) => c.subject);
		const stillMeant = (of: readonly string[]) => ticketsNotOver(of, allDocs, paths, last);
		const addOf = (files: readonly GitFile[]) => ticketsToOffer(files.map((f) => stillMeant(ticketsForFile(allDocs, f.path, root))), ticketAtHand()).forEach(add);
		// The ticket at work first: it is the one that is meant most often.
		if (state.settings.activeTicket?.trim()) add(state.settings.activeTicket.trim());
		else ticketsOfBranch(repo.branch, allDocs.flatMap((d) => d.ticket ?? [])).forEach((k) => add(k.toUpperCase()));
		const atWork = keys.length;
		addOf(stFiles);
		if (keys.length === atWork) addOf(chFiles);
		if (!keys.length) {
			for (const k of stillMeant(ticketsForFile(allDocs, activePath(), root))) add(k);
			if (!keys.length) stillMeant([ticketAtHand()]).forEach(add);
		}
		return keys.slice(0, 3);
	};
	const suggestedTickets = createMemo(() => suggestedTicketsFor(staged(), changes(), { root: currentRepoRoot(), branch: currentStatus()?.branch }));
	const textMentionsKey = (text: string, key: string) => {
		const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![A-Za-z0-9_-])${esc}(?![A-Za-z0-9_-])`, "i").test(text);
	};
	const messageMentionsKey = (key: string) => textMentionsKey(message(), key);
	// A merge has its message from git, and its files are the other branch's: no ticket is offered for it.
	const visibleTicketChips = createMemo(() => (currentStatus()?.merging !== undefined ? [] : suggestedTickets().filter((k) => !messageMentionsKey(k))));
	const applyTicketPrefix = (cur: string, key: string) => {
		const trimmed = cur.trimStart();
		// Combine cleanly if message already opens with `<KEY[, KEY2]>: ...`
		const m = /^([A-Za-z][A-Za-z0-9_-]*-\d+(?:\s*,\s*[A-Za-z][A-Za-z0-9_-]*-\d+)*):(\s*.*)$/s.exec(trimmed);
		if (m) return `${m[1]}, ${key}:${m[2]}`;
		return `${key}: ${trimmed}`;
	};
	/** The cursor goes to the end of the message: what follows the key is typed next, and the button has gone. */
	const toMessage = (chip: HTMLElement) => {
		const box = chip.closest("form")?.querySelector("textarea");
		queueMicrotask(() => {
			box?.focus();
			box?.setSelectionRange(box.value.length, box.value.length);
		});
	};
	const prependTicketKey = (key: string, chip: HTMLElement) => {
		setMessage((cur) => applyTicketPrefix(cur, key));
		toMessage(chip);
	};
	const prependTicketKeyForRepo = (repoRoot: string, key: string, chip: HTMLElement) => {
		setMessageForRepo(repoRoot, (cur) => applyTicketPrefix(cur, key));
		toMessage(chip);
	};
	const NOT_MADE = "Could not initialize repository";
	const initRepoFor = async (targetRoot?: string, isRo?: boolean) => {
		const root = targetRoot || currentRepoRoot() || "";
		const rk = canonical(root);
		if (initializing() || (rk && isRepoInitializing(root))) return;
		if (isRo ?? repoReadOnly()) {
			notify("Cannot initialize a Git repository in a read-only workspace folder.", "error");
			return;
		}
		const startEpoch = gitPanelResetEpoch;
		setInitializing(true);
		if (rk) setInitializingRepos((prev) => new Set(prev).add(rk));
		try {
			const made = await tellGit(NOT_MADE, workIn(root || undefined, NOT_MADE), () => backend.gitInit(root || undefined));
			if (!made) return;
			mentionDone(made.said.ok, made.said.message);
			await refreshGit();
		} finally {
			if (gitPanelResetEpoch === startEpoch) {
				setInitializing(false);
				if (rk) {
					setInitializingRepos((prev) => {
						const next = new Set(prev);
						next.delete(rk);
						return next;
					});
				}
			}
		}
	};
	const initRepo = async () => initRepoFor(currentRepoRoot() || undefined, repoReadOnly());
	const act = async (action: string | null, file: GitFile, repoRoot: string) => {
		if (action === OPEN) await openFile(file.path, { keep: true });
		else if (action === SHOW) await showChange(file, false);
		else if (action === STAGE) await stage([file]);
		else if (action === UNSTAGE) await unstage([file], repoRoot);
		else if (action === GIT_ACTIONS.acceptCurrent) await takeSide(file, "current");
		else if (action === GIT_ACTIONS.acceptIncoming) await takeSide(file, "incoming");
		else if (action === GIT_ACTIONS.currentChanges) await showSide(file, "current");
		else if (action === GIT_ACTIONS.incomingChanges) await showSide(file, "incoming");
		else if (action === GIT_ACTIONS.acceptAllCurrent) await takeEverywhere(file.path, "current");
		else if (action === GIT_ACTIONS.acceptAllIncoming) await takeEverywhere(file.path, "incoming");
		else if (action === GIT_ACTIONS.acceptAllBoth) await takeEverywhere(file.path, "both");
		else if (action === STASH) await runGitStashFiles([file.path], repoRoot);
		else if (action === DISCARD || action === TRASH) await discard(file);
		else if (action === COPY_PATH || action === COPY_RELATIVE || action === COPY_NAME) {
			await (await import("../commands")).copyPath(action === COPY_PATH ? "whole" : action === COPY_NAME ? "name" : "relative", file.path);
		} else if (action === SHOW_EXPLORER) {
			(await import("./Explorer")).showInExplorer(file.path);
		}
	};
	/** Several chosen: what goes for all of them. A change is shown, and a file opened, one at a time. */
	const menuForSeveral = async (files: GitFile[], isStaged: boolean, readOnly: boolean, repoRoot: string | undefined, at: Point) => {
		const stops = workOn(files[0]!, "Nothing was done");
		const COPY_PATHS = "Copy paths";
		const stashable = !isStaged && !readOnly && files.every((f) => f.unstaged !== "conflict" && !isOwnRepository(f));
		const entries: RowMenuEntry[] = [
			...folderRowMenuEntries({ staged: isStaged, isMerge: files.some((f) => f.unstaged === "conflict"), discardableCount: files.filter(isDiscardableFile).length, readOnly }),
			"separator",
			...(stashable ? [STASH] : []),
			COPY_PATHS,
		];
		const action = await chooseFromMenu(`Actions for ${files.length} files`, entries[0] === "separator" ? [COPY_PATHS] : entries, at);
		if (!action || stops()) return;
		if (action === STAGE) await stageAllFiles(files);
		else if (action === UNSTAGE) await unstage(files, repoRoot);
		else if (action === STASH) await runGitStashFiles(files.map((f) => f.path), repoRoot);
		else if (action === DISCARD) await discardMany(files, `${files.length} chosen files`);
		else if (action === COPY_PATHS) await (await import("../commands")).copyText(files.map((f) => f.path).join("\n"), `Copied ${files.length} paths.`);
	};
	const menu = async (file: GitFile, isStaged: boolean, repoRoot: string, at: Point) => {
		const stops = workOn(file, "Nothing was done");
		const inWorkspace = Boolean(state.workspace && isInsideWorkspace(file.path));
		const entries = !isStaged && isOwnRepository(file) ? ownRepositoryMenu(inWorkspace) : rowMenuEntries(file, isStaged, inWorkspace);
		const isRo = Boolean(isRepoReadOnly(repoAt(repoRoot)) || isPathReadOnly(file.path) || (!multiRepo() && repoReadOnly()));
		const hostFiltered = canTrashInHost() ? entries : filterBrowserTrashMenu(entries);
		const finalEntries = isRo ? filterReadOnlyGitMenu(hostFiltered) : hostFiltered;
		const action = await chooseFromMenu(`Actions for ${baseName(file.path)}`, finalEntries, at);
		if (!action || stops()) return;
		if (action === SHOW) await showChange(file, isStaged);
		else await act(action, file, repoRoot);
	};
	/**
	 * Of files that somebody was asked about, those that are changed still at the answer, as git lists them then. One that
	 * was taken from the disk meanwhile is none of them: its removal was not asked about, and over one that git does not
	 * know it would refuse all the others.
	 */
	const stillChanged = async (asked: readonly GitFile[], root: string): Promise<GitFile[]> => {
		await refreshGit();
		const status = repoStatusFor(root);
		if (!status) return [...asked];
		const now = new Map(unstagedOf(status).map((file) => [canonical(file.path), file]));
		return asked.flatMap((was) => {
			const file = now.get(canonical(was.path));
			return file && (file.unstaged !== "deleted" || was.unstaged === "deleted") ? [file] : [];
		});
	};
	/**
	 * What to do about a commit that cannot be made. With a message and changes, and only none of them staged, it is
	 * asked whether all of them are meant, as VS Code asks; so it is with files that were in conflict and have none of
	 * git's marks left. Else it is said why not. Gives what is to be staged first, and null where it does not go on.
	 */
	const mayCommit = async (why: string, text: string, root: string, stops: () => boolean): Promise<(() => Promise<boolean>) | null> => {
		const status = repoStatusFor(root);
		const atAnswer = (asked: readonly GitFile[], take: (left: GitFile[]) => Promise<boolean>) => async () => {
			const left = await stillChanged(asked, root);
			return !stops() && take(left);
		};
		// What the merge brought in without a conflict is staged by git. Put right afterwards, it would go in as it came.
		const again = status?.merging !== undefined ? status.files.filter((file) => file.staged && file.unstaged === "modified") : [];
		const changedAgain = `${namesSaid(again.map((file) => file.path))} ${again.length === 1 ? "was" : "were"} changed after git had staged ${again.length === 1 ? "it" : "them"}`;
		if (!why) {
			if (!again.length) return async () => true;
			const [WITH, WITHOUT] = again.length === 1 ? ["Stage it and commit", "Commit without the change"] : ["Stage them and commit", "Commit without the changes"];
			const answer = await choose(`${changedAgain}. What was changed since is not in the commit.`, [WITH!, WITHOUT!]);
			// Not without the change after all, where git does not take it.
			return answer === WITH ? atAnswer(again, stage) : answer ? async () => true : null;
		}
		if (why === SETTLED_NOT_STAGED && text.trim() && status) {
			const settled = unstagedOf(status).filter((file) => file.settled);
			const all = [...settled, ...again];
			// What else is changed stays where it is, and that is said: with files named one after another it read as if they were all there were.
			const rest = unstagedOf(status).filter((file) => !all.includes(file) && !isOwnRepository(file));
			const out = rest.length ? ` ${rest.length === 1 ? "Another changed file stays" : `${rest.length} other changed files stay`} out: ${namesSaid(rest.map((file) => file.path))}.` : "";
			const STAGE_THEM = "Stage and commit";
			if ((await choose(`${namesSaid(settled.map((file) => file.path))} ${settled.length === 1 ? "has" : "have"} no conflict left${again.length ? `, and ${changedAgain}` : ""}. Stage ${all.length === 1 ? "it" : "them"} and commit?${out}`, [STAGE_THEM])) !== STAGE_THEM) return null;
			// Marks that came back meanwhile are not staged: the commit says that the file is in conflict.
			return atAnswer(all, (left) => stage(left.filter((file) => file.unstaged !== "conflict" || file.settled)));
		}
		const files = status ? unstagedOf(status).filter((file) => !isOwnRepository(file)) : [];
		const open = files.find((file) => file.unstaged === "conflict" && !file.settled);
		if (open && why.startsWith(baseName(open.path))) return notify(`${why}.`, "info", { label: "Go to the conflict", run: () => void openConflict(open.path) }), null;
		if (why !== NOTHING_STAGED || !text.trim() || !files.length) return notify(`${why}.`), null;
		const all = `Stage ${files.length === 1 ? "it" : `all ${files.length}`} and commit`;
		if ((await choose(`Nothing is staged. ${files.length === 1 ? `Commit ${baseName(files[0]!.path)}` : `Commit all ${files.length} changed files`}?`, [all])) !== all) return null;
		return atAnswer(unstagedOf(status!), async (left) => {
			if (left.some((file) => !isOwnRepository(file))) return stageAllFiles(left);
			return notify(`Not committed: ${namesSaid(files.map((file) => file.path))} ${files.length === 1 ? "has gone, or has" : "have gone, or have"} no change any more.`), false;
		});
	};
	/** The files a commit would take now: the staged ones, or all of them where none is. */
	const agentIsDone = async (status: GitStatus | null): Promise<boolean> => {
		if (!status) return true;
		const files = stagedOf(status).length ? stagedOf(status) : unstagedOf(status);
		return (await import("../agent/editorTools")).agentDoneWith(files.map((file) => file.path));
	};
	/** Commits in the repository whose Commit was pressed, and in no other, whatever comes to the project or goes from it while something is asked. */
	const make = async (root = currentRepoRoot()) => {
		if (isRepoReadOnly(repoAt(root)) || isPathReadOnly(root)) return notify("This workspace folder is read-only.");
		const key = canonical(root);
		if (committing.has(key)) return notify("The commit is being made.");
		const isStale = projectLeft();
		const stops = workIn(root, amendOf(root) ? UNCHANGED : "Not committed");
		// The words as they are now: what is typed while something is asked, or staged, is not of this commit.
		const submitted = messageForRepo(root);
		const problem = () => boxProblem(repoStatusFor(root), root, submitted);
		if (submitted.trim() && (!(await savedForCommit(root, stops)) || !(await agentIsDone(repoStatusFor(root))))) return;
		if (stops()) return;
		const stageFirst = await mayCommit(problem(), submitted, root, stops);
		if (!stageFirst || stops()) return;
		if (committing.has(key)) return notify("The commit is being made.");
		isCommitting(key, true);
		try {
			if (!(await stageFirst()) || stops()) return;
			// Staged for this commit just now, or asked about: what stands in its way by now is said.
			if (problem()) return notify(`${problem()}.`);
			const amend = amendOf(root)?.sha;
			const made = await commit(submitted.trim(), root, amend, stops);
			if (isStale()) return;
			if (made && amend) endAmend(root);
			if (made && messageForRepo(root) === submitted) setMessageForRepo(root, "");
			// Until the list is without what was committed, a second press would be for the same files.
			await refreshGit();
		} finally {
			// In another project nothing is under way, or another commit is.
			if (!isStale()) isCommitting(key, false);
		}
	};
	const stageAll = () => stageAllFiles(changes());
	const draftMessage = () => {
		const st = staged();
		if (!st.length) return notify("Stage files first to draft a commit message.");
		const primaryKey = suggestedTickets()[0] || activeTicketKey() || "";
		const ticketDoc = primaryKey
			? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === primaryKey.toLowerCase())
			: undefined;
		const drafted = buildRepoCommitDraft({
			staged: st,
			repo: currentRepo(),
			fallbackRoot: state.workspace?.root,
			ticketKey: primaryKey || undefined,
			ticketTitle: ticketDoc?.title,
		});
		if (drafted) setMessage(drafted);
	};
	/** Stages what is meant by "all": what git cannot take, or should not unasked, is left out and said. False where git took none. */
	const stageAllFiles = async (all: readonly GitFile[]): Promise<boolean> => {
		const isStale = projectLeft();
		// A folder with a repository of its own is not one of the files. Given to git in the one command with them,
		// one that has no commit yet made git refuse the lot ("does not have a commit checked out"): nothing was
		// staged. One that has a commit was put into the commit as a pointer to it, unasked.
		const own = all.filter(isOwnRepository);
		// A file that was in conflict and has none of git's marks left is staged with the others.
		const open = all.filter((f) => f.unstaged === "conflict" && !f.settled);
		const stageable = all.filter((f) => !own.includes(f) && !open.includes(f));
		const taken = await stage(stageable);
		if (isStale()) return false;
		if (own.length) {
			notify(
				own.length === 1
					? `Left out ${baseName(own[0]!.path)}: a folder with a git repository of its own is not staged with the files. Stage it from its own row if that is meant.`
					: `Left out ${own.length} folders with git repositories of their own: they are not staged with the files. Stage one from its own row if that is meant.`,
			);
		}
		if (open.length) {
			notify(`Not staged: ${namesSaid(open.map((f) => f.path))} ${open.length === 1 ? "is" : "are"} still in conflict.`, "info", { label: `Open ${baseName(open[0]!.path)}`, run: () => void openConflict(open[0]!.path) });
		}
		return taken;
	};
	const draftMessageForRepo = (repo: WorkspaceGitRepo) => {
		const st = repo.status ? stagedOf(repo.status) : [];
		if (!st.length) return notify("Stage files first to draft a commit message.");
		const ch = repo.status ? unstagedOf(repo.status) : [];
		const suggested = isPrimaryRepo(repo) ? suggestedTicketsFor(st, ch, { root: repo.root, branch: repo.status?.branch }) : [];
		const primaryKey = suggested[0] || (isPrimaryRepo(repo) ? activeTicketKey() : "") || "";
		const ticketDoc = primaryKey
			? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === primaryKey.toLowerCase())
			: undefined;
		const drafted = buildRepoCommitDraft({
			staged: st,
			repo,
			ticketKey: primaryKey || undefined,
			ticketTitle: ticketDoc?.title,
		});
		if (drafted) setMessageForRepo(repo.root, drafted);
	};
	const stageFolderFiles = async (files: readonly GitFile[]) => {
		await stageAllFiles(files);
	};
	const folderMenu = async (
		folder: Extract<GitTreeNode, { kind: "folder" }>,
		isStaged: boolean,
		isMerge: boolean,
		repoRoot: string | undefined,
		readOnly: boolean,
		at: Point,
	) => {
		const isStale = projectLeft();
		const discardable = folder.files.filter(isDiscardableFile);
		const entries = folderRowMenuEntries({
			staged: isStaged,
			isMerge,
			discardableCount: discardable.length,
			readOnly,
		});
		if (!entries.length) return;
		const action = await chooseFromMenu(`Actions for ${folder.relDir}`, entries, at);
		if (!action || isStale()) return;
		if (action === STAGE) await stageFolderFiles(folder.files);
		else if (action === UNSTAGE) await unstage(folder.files, repoRoot);
		else if (action === DISCARD) await discardMany(folder.files, folder.relDir);
	};
	type CommitFileEntry = TicketGitCommit["files"][number];
	/** `since`: it stands for all commits after that one. */
	type SeenCommit = TicketGitCommit & { since?: { sha: string; name: string; tip: string } };
	const resolveCommitFile = (f: CommitFileEntry) =>
		resolveCommitFileTarget(
			f,
			currentRepo(),
			state.workspace?.root,
			workspaceFolders().map((folder) => folder.path),
		);
	const openCommitFileDiff = async (commitItem: SeenCommit, f: CommitFileEntry) => {
		const resolved = resolveCommitFile(f);
		if (!resolved) return;
		const root = currentRepoRoot() || state.workspace?.root;
		const isStale = projectLeft();
		const req = ++commitDiffReq;
		const stale = () => req !== commitDiffReq || (currentRepoRoot() || state.workspace?.root) !== root || isStale();
		const outside = f.inWorkspace === false && !resolved.inWorkspace;
		const repoPath = resolved.repoPath;
		const targetPath = outside ? (root || resolved.gitTarget) : resolved.gitTarget;
		const displayPath = resolved.displayPath;
		try {
			const { before, after } = await backend.gitCommitFile(targetPath, commitItem.since?.tip ?? commitItem.sha, repoPath, commitItem.since?.sha, root);
			if (stale()) return;
			if (before === null && after === null) {
				notify(`Could not read text diff for ${f.path} at commit ${commitItem.shortSha}.`, "error");
				return;
			}
			await openComparison({
				title: `${commitItem.shortSha}: ${baseName(f.path)}`,
				path: displayPath,
				before: before ?? "",
				after: after ?? "",
				beforeLabel: before === null ? (commitItem.since ? `(not there where it left ${commitItem.since.name})` : "(not in parent)") : commitItem.since ? `where it left ${commitItem.since.name}` : `${commitItem.shortSha}~1`,
				afterLabel: after === null ? "(deleted)" : commitItem.shortSha,
				language: languageFor(displayPath),
				effect: commitItem.since ? `All that the commits of ${commitItem.shortSha} changed in ${f.path} since it left ${commitItem.since.name}. Nothing here changes the file.` : `${commitItem.shortSha} (${commitItem.subject}) — commit diff for ${f.path}. Nothing here changes the file.`,
			});
		} catch (e: any) {
			if (stale()) return;
			notify(`Could not open commit diff for ${f.path}: ${String(e?.message ?? e)}`, "error");
		}
	};
	const openCommitCurrentFile = (f: CommitFileEntry) => {
		const resolved = resolveCommitFile(f);
		if (!resolved) return;
		if (!resolved.fullPath) {
			notify(`${f.path} is outside the open workspace folder.`);
			return;
		}
		void openFile(resolved.fullPath, { keep: true });
	};
	const commitFileMenu = async (commitItem: SeenCommit, f: CommitFileEntry, at: Point) => {
		const isStale = projectLeft();
		const VIEW_DIFF = "View commit diff";
		const OPEN_CUR = "Open current file";
		const resolved = resolveCommitFile(f);
		const entries = resolved?.inWorkspace ? [VIEW_DIFF, OPEN_CUR] : [VIEW_DIFF];
		const action = await chooseFromMenu(baseName(f.path), entries, at);
		if (!action || isStale()) return;
		if (action === VIEW_DIFF) await openCommitFileDiff(commitItem, f);
		else if (action === OPEN_CUR) openCommitCurrentFile(f);
	};
	/** The files of a commit in the graph, or of all that a branch brings. */
	const GraphFiles = (at: { commit: SeenCommit }) => (
		<>
			<For each={allFilesOf() === at.commit.sha ? at.commit.files : at.commit.files.slice(0, 12)}>
				{(f) => {
					const stClass = f.status.startsWith("A")
						? "added"
						: f.status.startsWith("D")
							? "deleted"
							: "modified";
					return (
						<li>
							<button
								type="button"
								class="git-commit-file-btn"
								title={`${f.path} — Click to view commit diff (${at.commit.since ? at.commit.since.name : `${at.commit.shortSha}~1`}..${at.commit.shortSha}); right-click for more`}
								onClick={() => void openCommitFileDiff(at.commit, f)}
								onContextMenu={(e) => {
									e.preventDefault();
									e.stopPropagation();
									const box = e.currentTarget.getBoundingClientRect();
									void commitFileMenu(
										at.commit,
										f,
										e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 16, y: box.bottom },
									);
								}}
								onKeyDown={(e) => {
									if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
										e.preventDefault();
										const box = e.currentTarget.getBoundingClientRect();
										void commitFileMenu(at.commit, f, { x: box.left + 16, y: box.bottom });
									}
								}}
							>
								<span class={`git-letter ${stClass}`}>{f.status[0] ?? "M"}</span>
								<span class="label">{f.path}</span>
							</button>
						</li>
					);
				}}
			</For>
			<MoreFiles commit={at.commit} shown={12} />
		</>
	);
	/** What can be done with a commit of the graph. Where the folder is read-only it can still be named, compared with and gone to (ADR 0117). */
	const commitMenu = async (commitItem: GitGraphCommit, at: Point) => {
		const isStale = projectLeft();
		const root = currentRepoRoot() || undefined;
		const place = { ref: commitItem.sha, name: commitItem.shortSha };
		const ID = "Copy Commit ID";
		const MESSAGE = "Copy Commit Message";
		const TAG = "Create Tag…";
		const BRANCH = "Create Branch…";
		const CHECKOUT = "Switch to This Commit";
		const SINCE = "Files Changed Since…";
		const REVERT = "Revert Commit…";
		const isLast = recentCommits()?.[0]?.sha === commitItem.sha;
		const action = await chooseFromMenu(`${commitItem.shortSha} ${commitItem.subject}`, [...(isLast ? [] : [CHECKOUT]), ...(repoReadOnly() ? [] : [TAG, BRANCH, REVERT]), ...(isLast ? [] : [SINCE]), ID, MESSAGE], at);
		if (!action || isStale()) return;
		const { copyText, gitCheckoutAtForRepo, gitCreateBranchForRepo, gitCreateTagForRepo, gitFilesSinceCommand, gitRevertForRepo } = await import("../commands");
		if (action === ID) await copyText(commitItem.sha, `Copied the ID of ${commitItem.shortSha}.`);
		else if (action === MESSAGE) await copyText(await backend.gitCommitMessage(commitItem.sha, root).catch(() => commitItem.subject), `Copied the message of ${commitItem.shortSha}.`);
		else if (action === CHECKOUT) await gitCheckoutAtForRepo(root, place);
		else if (action === TAG) await gitCreateTagForRepo(root, place);
		else if (action === BRANCH) await gitCreateBranchForRepo(root, place);
		else if (action === REVERT) await gitRevertForRepo(root, commitItem.sha);
		else if (action === SINCE) await gitFilesSinceCommand(root, place);
	};
	const buildTicketChangelog = (key: string): string => {
		const list = ticketCommits() ?? [];
		if (!list.length) return "";
		const tDoc = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === key.toLowerCase());
		return formatTicketChangelog(key, list, { title: tDoc?.title });
	};
	const copyTicketChangelog = async (key: string) => {
		const md = buildTicketChangelog(key);
		if (!md) return notify(`No local commits mentioning ${key} to copy.`);
		await (await import("../commands")).copyText(md, `Copied ${key} changelog.`);
	};
	const appendTicketChangelog = async (key: string) => {
		const md = buildTicketChangelog(key);
		if (!md) return notify(`No local commits mentioning ${key} to append.`);
		await appendNoteToTicket(key, "Commits", md);
	};
	const moreMenuItems = (): MenuItem[] => {
		const ro = repoReadOnly();
		if (!currentStatus()) {
			const canInit = canOfferGitInit({
				multiRepo: multiRepo(),
				gitFailure: gitFailure(),
				repoError: currentRepo()?.error,
			});
			return [
				...(canInit
					? [
							{
								label: "Initialize Repository",
								disabled: ro,
								why: ro ? "Read-only workspace folder" : undefined,
								run: () => void (multiRepo() && currentRepoRoot() ? initRepoFor(currentRepoRoot(), ro) : initRepo()),
							},
							"separator" as const,
						]
					: []),
				...(multiRepo()
					? [
							{ label: "Show Line Commit & Ticket (Blame)", run: () => void runGitCmd("git-blame-line") },
							"separator" as const,
							{ label: "Show Repositories", checked: reposOpen(), run: toggleReposOpen },
							{ label: "View as Tree", checked: treeView(), run: toggleViewMode },
							{ label: "Show Graph", checked: graphOpen(), run: toggleGraphOpen },
							"separator" as const,
						]
					: []),
				{ label: "Refresh", run: () => void refreshGit() },
			];
		}
		const prob = problem();
		const activeRepo = multiRepo() ? currentRepo() : null;
		const root = currentRepoRoot();
		const locked = { disabled: ro, why: ro ? "Read-only workspace folder" : undefined };
		// What others have made can be taken in, and gone to, in a locked folder as well (ADR 0117).
		return [
			{
				label: amendOf(root) ? "Amend" : "Commit",
				keys: commitShortcutLabel(),
				disabled: Boolean(prob),
				why: prob || undefined,
				run: () => void make(root),
			},
			{
				label: "Draft Commit Message",
				disabled: ro || !staged().length,
				why: ro ? "Read-only workspace folder" : staged().length ? undefined : "Stage files first to draft a commit message",
				run: () => (activeRepo ? draftMessageForRepo(activeRepo) : draftMessage()),
			},
			{ label: "Amend Last Commit…", ...locked, checked: Boolean(amendOf(root)), run: () => void (amendOf(root) ? cancelAmend(root) : startAmend(root)) },
			{ label: "Undo Last Commit", ...locked, run: () => void undoLastCommit(root) },
			"separator",
			{ label: "Fetch", run: () => void runGitRemote("fetch", root) },
			{ label: "Pull", run: () => void runGitRemote("pull", root) },
			{ label: "Push", ...locked, run: () => void runGitRemote("push", root) },
			"separator",
			{
				label: "Stage All Changes",
				disabled: ro || !ordinaryChanges().length,
				run: () => void stageAll(),
			},
			{
				label: "Unstage All Changes",
				disabled: ro || !staged().length,
				run: () => void unstage(staged(), currentRepoRoot() || undefined),
			},
			{
				label: "Discard All Changes…",
				disabled: ro || !discardableChanges().length,
				run: () => void discardMany(ordinaryChanges()),
			},
			"separator",
			{ label: "Switch Branch…", run: () => void runGitSwitchBranch(root || undefined) },
			{ label: "Create Branch…", ...locked, run: async () => void (await import("../commands")).gitCreateBranchForRepo(root || undefined) },
			currentStatus()?.merging === undefined
				? { label: "Merge Branch…", ...locked, run: async () => void (await import("../commands")).gitMergeBranchForRepo(root || undefined) }
				: { label: { merge: "Abort Merge…", "cherry-pick": "Abort Cherry-Pick…", revert: "Abort Revert…" }[currentStatus()?.step ?? "merge"], ...locked, run: async () => void (await import("../commands")).gitAbortMergeForRepo(root || undefined) },
			{ label: "Review Branch…", run: async () => void (await import("../commands")).gitReviewBranchForRepo(root || undefined) },
			{ label: "Cherry-Pick…", ...locked, run: async () => void (await import("../commands")).gitCherryPickForRepo(root || undefined) },
			{ label: "Revert Commit…", ...locked, run: async () => void (await import("../commands")).gitRevertForRepo(root || undefined) },
			{ label: "Create Tag…", ...locked, run: async () => void (await import("../commands")).gitCreateTagForRepo(root || undefined) },
			{ label: "Stash…", disabled: ro, why: ro ? "Read-only workspace folder" : undefined, run: () => void runGitStash(currentRepoRoot() || undefined) },
			{ label: "Show Line Commit & Ticket (Blame)", run: () => void runGitCmd("git-blame-line") },
			{ label: "Files Changed Since…", run: async () => void (await import("../commands")).gitFilesSinceCommand(root || undefined) },
			"separator",
			...(multiRepo() ? [{ label: "Show Repositories", checked: reposOpen(), run: toggleReposOpen }] : []),
			{ label: "View as Tree", checked: treeView(), run: toggleViewMode },
			{ label: "Show Graph", checked: graphOpen(), run: toggleGraphOpen },
		];
	};
	/** All that a branch brings, taken together, as one row above the commits. One that was asked for can be put away. */
	const BroughtRow = (at: { own: Brought; id: string; words: string; onClose?: () => void }) => {
		const open = () => expandedCommit() === at.id;
		return (
			<li class={["git-graph-item git-graph-own", { expanded: open() }]}>
				<div class="git-graph-own-head">
					<button ref={(el) => void (at.onClose && (reviewedRow = el))} type="button" class="git-graph-row" aria-expanded={open() ? "true" : "false"} title={`All that ${at.own.shortSha} has and ${at.own.since.name} does not, file by file`} onClick={() => setExpandedCommit(open() ? null : at.id)}>
						<span class="git-graph-main">
							<span class="git-graph-top">
								<span class="git-graph-subj">{at.words}</span>
							</span>
							<span class="git-graph-meta">
								<span class="git-graph-author">{`${at.own.many} ${at.own.many === 1 ? "commit" : "commits"}, ${at.own.files.length} ${at.own.files.length === 1 ? "file" : "files"}${at.onClose ? `, against ${at.own.since.name}` : ""}`}</span>
							</span>
						</span>
					</button>
					<Show when={at.onClose}>
						<IconButton label="Put the branch away" title={`Put ${at.own.shortSha} away`} icon="close" onClick={() => at.onClose!()} />
					</Show>
				</div>
				<Show when={open()}>
					<ul class="git-commit-files git-graph-files">
						<GraphFiles commit={at.own} />
					</ul>
				</Show>
			</li>
		);
	};
	const doForCommand = async (step: "commit" | "stage-all" | "unstage-all", root: string) => {
		const status = repoStatusFor(root);
		if (step === "stage-all") {
			const files = status ? unstagedOf(status) : [];
			if (!files.length) return notify(status && stagedOf(status).length ? "Everything that is changed is staged already." : "Nothing is changed.");
			return void (await stageAllFiles(files));
		}
		if (step === "unstage-all") {
			const files = status ? stagedOf(status) : [];
			return void (files.length ? await unstage(files, root) : notify("Nothing is staged."));
		}
		// As in VS Code, where a message is asked for when there is none yet. Here it has its place.
		if (!messageForRepo(root).trim()) return typeMessageFor(root);
		await make(root);
	};
	doInPanel = doForCommand;
	onCleanup(() => {
		if (doInPanel === doForCommand) doInPanel = null;
	});
	const testHandle: MountedGitPanelForTest = {
		collapsed,
		setCollapsed: (next) => setCollapsed(next),
		expandedCommit,
		setExpandedCommit: (sha) => setExpandedCommit(sha),
		driftOpen,
		setDriftOpen: (v) => setDriftOpen(v),
		commitsOpen,
		setCommitsOpen: (v) => setCommitsOpen(v),
		commitScope,
		setCommitScope: (v) => setCommitScope(v),
		initRepoFor,
		make,
		stageAll,
		moreMenuItems,
		graph: () => ({ commits: (recentCommits() ?? []).map((c) => c.shortSha), older: olderCommits(), brought: [reviewedChanges(), ownChanges()].flatMap((own) => (own ? [`${own.shortSha} against ${own.since.name}: ${own.many}, ${own.files.length}`] : [])) }),
		showOlderCommits,
		commitMenu: (shortSha) => void commitMenu(recentCommits()!.find((c) => c.shortSha === shortSha)!, { x: 1, y: 1 }),
		ticketChips: visibleTicketChips,
	};
	mountedPanelForTest = testHandle;
	onCleanup(() => {
		if (mountedPanelForTest === testHandle) mountedPanelForTest = null;
	});
	const IndentGuides = (props: { depth: number }) => (
		<Show when={props.depth > 0}>
			<For each={Array.from({ length: props.depth }, (_, i) => i)}>
				{(idx) => <span class="git-guide" style={{ left: `${14 + idx * 14}px` }} aria-hidden="true" />}
			</For>
		</Show>
	);
	/** The rows chosen together, with Ctrl or Shift: what is staged, unstaged or discarded at once. */
	const lists = new Map<string, RowsApi>();
	const pick = rowPick<{ file: GitFile; staged: boolean; root: string }>(() => [...lists.values()].flatMap((list) => list.keys()));
	const FileRow = (props: { file: GitFile; staged: boolean }) => {
		const treeCtx = useContext(GitTreeDepthContext);
		const repoCtx = useContext(GitRepoContext);
		const rowRoot = () => repoCtx?.root() ?? (currentRepoRoot() || state.workspace?.root || "");
		const rowRepoInfo = () =>
			repoCtx
				? { root: repoCtx.root(), repoTop: repoCtx.repoTop(), folderRoots: repoCtx.folderRoots() }
				: currentRepo() ?? { root: rowRoot(), repoTop: null, folderRoots: undefined };
		const rowRo = () => Boolean(repoCtx ? repoCtx.readOnly() : repoReadOnly());
		const kind = () => (props.staged ? props.file.staged : props.file.unstaged)!;
		const name = () => baseName(props.file.path);
		const settled = () => kind() === "conflict" && Boolean(props.file.settled);
		const word = () => (settled() ? SETTLED : changeWord(kind()));
		/** Not a file: a folder with a repository of its own, which git here lists as one new name. */
		const own = () => !props.staged && isOwnRepository(props.file);
		const depth = () => treeCtx.depth();
		const showDir = () => treeCtx.showDir();
		// Two repositories may list one file.
		const rowKey = () => `${props.staged ? "staged" : "changed"}:${rowRoot()}:${props.file.path}`;
		const item = createMemo(() => ({ file: props.file, staged: props.staged, root: rowRoot() }));
		pick.drawn(rowKey, item);
		/** What a button or the menu of this row is for: the chosen ones of its own list, when it is one of them. */
		const chosen = () => pick.with(rowKey(), item()).filter((one) => one.staged === props.staged && one.root === rowRoot()).map((one) => one.file);
		const many = () => (pick.has(rowKey()) ? chosen().length : 1);
		return (
			<Row
				class="tree-row git-row"
				role={treeView() ? "treeitem" : "option"}
				level={treeView() ? depth() + 1 : undefined}
				key={rowKey()}
				selected={pick.has(rowKey())}
				classList={{ "multi-selected": pick.has(rowKey()) }}
				onClick={(e) => pick.click(rowKey(), e)}
				onStep={(to, extend) => pick.step(rowKey(), to, extend)}
				onKey={(e) => pick.key(e)}
				onChord={(e) => pick.key(e)}
				style={depth() > 0 ? { "padding-left": `${12 + depth() * 14}px` } : undefined}
				label={name()}
				title={
					own()
						? `${relOfIn(props.file.path, rowRepoInfo())}: a folder with a git repository of its own. git here does not look inside it, and it is not discarded or moved to ${OS.theBin} from this list. The menu key has more.`
						: `${relOfIn(props.file.path, rowRepoInfo())}: ${word()}${props.file.from ? `, was ${relOfIn(props.file.from, rowRepoInfo())}` : ""}. ${kind() === "untracked" ? "Enter opens it" : "Enter shows the change"}; the menu key has more.`
				}
				onActivate={() => void showChange(props.file, props.staged)}
				onMenu={(at) => {
					const files = chosen();
					if (files.length > 1) return void menuForSeveral(files, props.staged, rowRo() || files.some((f) => isPathReadOnly(f.path)), rowRoot() || undefined, at);
					pick.none();
					void menu(props.file, props.staged, rowRoot(), at);
				}}
			>
				<IndentGuides depth={depth()} />
				<FileMark name={name()} folder={own() ? { open: false } : undefined} />
				<span class={["label", { gone: kind() === "deleted" }]}>
					<span class="git-file-name">{name()}</span>
					<Show when={own()}>
						<span class="git-folder">{OWN_REPOSITORY}</span>
					</Show>
					<Show when={props.staged && isOwnRepository(props.file)}>
						<span class="git-folder">{OWN_REPOSITORY}</span>
					</Show>
					<Show when={showDir() && folderIn(props.file.path, rowRepoInfo())}>
						<span class="git-folder">{folderIn(props.file.path, rowRepoInfo())}</span>
					</Show>
				</span>
				{/* Zero-width-cost hover overlay matching VS Code: Open File, Discard, Stage/Unstage. */}
				<span class="git-acts" onClick={(e) => e.stopPropagation()}>
					<Show when={!own() && !isOwnRepository(props.file) && kind() !== "deleted"}>
						<button
							type="button"
							tabindex={-1}
							title="Open File"
							aria-label={`Open ${name()}`}
							onClick={() => void openFile(props.file.path, { keep: true })}
						>
							<Icon name="go-to-file" />
						</button>
					</Show>
					<Show when={!props.staged && kind() !== "conflict" && !own()}>
						<Show when={!rowRo() && !isPathReadOnly(props.file.path) && (kind() !== "untracked" || canTrashInHost())}>
							<button type="button" tabindex={-1} title={many() > 1 ? `Discard the changes to ${many()} files…` : kind() === "untracked" ? `${OS.moveToBin}…` : "Discard changes…"} aria-label={`${kind() === "untracked" && many() < 2 ? OS.moveToBin : "Discard the changes to"} ${chosenSaid(name(), many())}`} onClick={() => void (many() > 1 ? discardMany(chosen(), `${many()} chosen files`) : discard(props.file))}>
								<Icon name="discard" />
							</button>
						</Show>
					</Show>
					<Show when={!rowRo() && !isPathReadOnly(props.file.path)}>
						<button type="button" tabindex={-1} title={`${props.staged ? "Unstage" : "Stage"} ${many() > 1 ? `${many()} files` : "Changes"}`} aria-label={`${props.staged ? "Unstage" : "Stage"} ${chosenSaid(name(), many())}`} onClick={() => void (props.staged ? unstage(chosen(), rowRoot() || undefined) : many() > 1 ? stageAllFiles(chosen()) : stage([props.file]))}>
							<Icon name={props.staged ? "remove" : "add"} />
						</button>
					</Show>
				</span>
				<span class={["git-letter", settled() ? "settled" : kind()]} aria-label={own() ? OWN_REPOSITORY : word()}>
					<Show when={settled()} fallback={changeLetter(kind())}>
						<Icon name="check" />
					</Show>
				</span>
			</Row>
		);
	};
	/** The files of a part. A row is the same element for as long as its file is in the part: a press on it holds while git is looked at again. */
	const FileRows = (props: { files: GitFile[]; staged: boolean }) => (
		<For each={props.files.slice(0, ROWS_SHOWN)} keyed={(file) => file.path}>
			{(file) => <FileRow file={file()} staged={props.staged} />}
		</For>
	);
	const GitTreeNodeView = (props: { node: GitTreeNode; staged: boolean; depth: number; isMerge?: boolean }) => {
		const repoCtx = useContext(GitRepoContext);
		const nodeRoot = () => repoCtx?.root() ?? (currentRepoRoot() || undefined);
		const nodeRo = () => Boolean(repoCtx ? repoCtx.readOnly() : repoReadOnly());
		return (
			<Show
				when={props.node.kind === "folder" ? props.node : null}
				fallback={
					<GitTreeDepthContext value={{ depth: () => props.depth, showDir: () => false }}>
						<FileRow file={(props.node as Extract<GitTreeNode, { kind: "file" }>).file} staged={props.staged} />
					</GitTreeDepthContext>
				}
			>
				{(folderNode) => {
					const open = () => !isCollapsed(folderNode().key);
					const folderDiscardable = () => folderNode().files.filter(isDiscardableFile);
					return (
						<>
							<Row
								class="tree-row git-folder-row"
								role="treeitem"
								level={props.depth + 1}
								expanded={open()}
								key={folderNode().key}
								style={{ "padding-left": `${8 + props.depth * 14}px` }}
								label={folderNode().name}
								title={`${folderNode().relDir} (${folderNode().count} ${folderNode().count === 1 ? "change" : "changes"})`}
								onActivate={() => toggleCollapsed(folderNode().key)}
								onToggle={() => toggleCollapsed(folderNode().key)}
								onMenu={(at) => void folderMenu(folderNode(), props.staged, Boolean(props.isMerge), nodeRoot(), nodeRo(), at)}
							>
								<IndentGuides depth={props.depth} />
								<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
								<FileMark name={folderNode().name} folder={{ open: open() }} />
								<span class="label git-folder-title">{folderNode().name}</span>
								<span class="git-acts" onClick={(e) => e.stopPropagation()}>
									<Show when={!nodeRo() && !props.staged && !props.isMerge && folderDiscardable().length > 0}>
										<button
											type="button"
											tabindex={-1}
											title={`Discard Changes in ${folderNode().relDir}…`}
											aria-label={`Discard changes in ${folderNode().relDir}`}
											onClick={() => void discardMany(folderNode().files, folderNode().relDir)}
										>
											<Icon name="discard" />
										</button>
									</Show>
									<Show when={!nodeRo() && !props.isMerge}>
										<button
											type="button"
											tabindex={-1}
											title={props.staged ? `Unstage ${folderNode().relDir}` : `Stage ${folderNode().relDir}`}
											aria-label={`${props.staged ? "Unstage" : "Stage"} changes in ${folderNode().relDir}`}
											onClick={() => void (props.staged ? unstage(folderNode().files, nodeRoot()) : stageFolderFiles(folderNode().files))}
										>
											<Icon name={props.staged ? "remove" : "add"} />
										</button>
									</Show>
								</span>
								<span class="git-count-pill">{folderNode().count}</span>
							</Row>
							<Show when={open()}>
								<For each={folderNode().children} keyed={(child) => child.key}>
									{(child) => <GitTreeNodeView node={child()} staged={props.staged} depth={props.depth + 1} isMerge={props.isMerge} />}
								</For>
							</Show>
						</>
					);
				}}
			</Show>
		);
	};
	const SectionHeader = (props: {
		foldKey: string;
		title: string;
		count: number;
		tone?: "merge";
		actions?: any;
	}) => {
		const open = () => !isCollapsed(props.foldKey);
		return (
			<div class={["git-sec-head", { merge: props.tone === "merge" }]}>
				<button
					type="button"
					class="git-sec-toggle"
					aria-expanded={open() ? "true" : "false"}
					onClick={() => toggleCollapsed(props.foldKey)}
				>
					<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
					<Show when={props.tone === "merge"}>
						<Icon name="git-merge" class="git-merge-icon" />
					</Show>
					<span class="git-sec-title">{props.title}</span>
				</button>
				<Show when={props.actions}>
					<span class="git-sec-acts" onClick={(e) => e.stopPropagation()}>
						{props.actions}
					</span>
				</Show>
				<span class={["git-count-pill", { merge: props.tone === "merge" }]}>{props.count}</span>
			</div>
		);
	};
	const BranchMismatchBanner = () => (
		<Show when={branchMismatch()}>
			{(mismatch) => (
				<div class="git-branch-mismatch" role="status" aria-label="Branch and active ticket mismatch">
					<div class="git-branch-mismatch-msg">
						<Icon name="warning" />
						<span>
							Branch is <strong>{mismatch().branchTicket}</strong>, active ticket is <strong>{mismatch().activeTicket}</strong>.
						</span>
					</div>
					<Show when={!primaryReadOnly()}>
						<div class="git-branch-mismatch-acts">
							<button
								type="button"
								class="link"
								onClick={() => void runGitSwitchBranch(primaryRepo()?.root || state.workspace?.root || undefined)}
							>
								Switch branch…
							</button>
							<button
								type="button"
								class="link"
								onClick={() => void runGitStash(primaryRepo()?.root || state.workspace?.root || undefined)}
							>
								Stash…
							</button>
						</div>
					</Show>
				</div>
			)}
		</Show>
	);
	/** One quiet line under the commit, where it is looked for: nothing is wrong, and nothing stands over the message (ADR 0108). */
	const DocDriftAdvisory = () => (
		<Show when={docDrift().total > 0}>
			<div class="git-drift" role="region" aria-label="Documentation drift advisory">
				<button
					type="button"
					class="git-drift-toggle"
					aria-expanded={driftOpen() ? "true" : "false"}
					title="What may have to change along with what is staged: its plan, its spec, its ticket, links that lead nowhere. A commit does not wait for it."
					onClick={() => setDriftOpen((v) => !v)}
				>
					<Icon name={driftOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
					<Icon name="note" class="git-drift-icon" />
					<span class="git-drift-title">
						Doc readiness · {docDrift().total} {docDrift().total === 1 ? "note" : "notes"}
					</span>
				</button>
				<Show when={driftOpen()}>
					<div class="git-drift-body">
						<Show when={docDrift().governing.length > 0}>
							<p class="git-drift-sub">Plans, specs and tickets not changed with it</p>
							<ul class="git-drift-list">
								<For each={docDrift().governing.slice(0, 8)}>
									{(item) => (
										<li>
											<span class="git-drift-label" title={`${relativeTo(state.workspace?.root, item.file.path)} (${item.reason})`}>
												{item.file.ticket ? `${item.file.ticket}: ` : ""}
												{item.file.title || item.file.name}
												<span class="meta"> · {item.reason}</span>
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(item.file.path, { keep: true })}>
													Open
												</button>
												<Show when={!primaryReadOnly() && item.unstaged}>
													{(gf) => (
														<button type="button" class="link" title="Stage this modified doc for the commit" onClick={() => void stage([gf()])}>
															Stage
														</button>
													)}
												</Show>
											</span>
										</li>
									)}
								</For>
							</ul>
						</Show>
						<Show when={docDrift().stalePlanSpecs.length > 0}>
							<p class="git-drift-sub">Staged plans with stale or unstaged plan docs</p>
							<ul class="git-drift-list">
								<For each={docDrift().stalePlanSpecs.slice(0, 6)}>
									{(item) => (
										<li>
											<span class="git-drift-label" title={`${relativeTo(state.workspace?.root, item.specPath)} (${item.reason})`}>
												{baseName(item.specPath)} <span class="meta">· {item.reason}</span>
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(item.specPath, { keep: true })}>
													Open
												</button>
												<Show when={!primaryReadOnly() && item.unstaged}>
													{(gf) => (
														<button type="button" class="link" title="Stage companion plan doc alongside plan" onClick={() => void stage([gf()])}>
															Stage
														</button>
													)}
												</Show>
											</span>
										</li>
									)}
								</For>
							</ul>
						</Show>
						<Show when={docDrift().mdIssues.length > 0}>
							<p class="git-drift-sub">Issues in staged Markdown ({docDrift().mdIssues.length})</p>
							<ul class="git-drift-list">
								<For each={docDrift().mdIssues.slice(0, 6)}>
									{(iss) => (
										<li>
											<span class="git-drift-label" title={`${iss.label}: ${iss.detail}`}>
												{iss.label} <span class="meta">· {iss.detail}</span>
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(iss.path, { reveal: { line: iss.line }, keep: true })}>
													Open
												</button>
											</span>
										</li>
									)}
								</For>
								<Show when={docDrift().mdIssues.length > 6}>
									<li class="meta">… and {docDrift().mdIssues.length - 6} more</li>
								</Show>
							</ul>
						</Show>
						<Show when={docDrift().openTasks.length > 0}>
							<p class="git-drift-sub">Open ticket tasks ({docDrift().openTasks.length})</p>
							<ul class="git-drift-list">
								<For each={docDrift().openTasks.slice(0, 6)}>
									{(t) => (
										<li>
											<span class="git-drift-label" title={`${t.name}:${t.line} — ${t.text}`}>
												{t.ticket ? `${t.ticket}: ` : ""}{t.text}
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(t.path, { reveal: { line: t.line }, keep: true })}>
													Open
												</button>
											</span>
										</li>
									)}
								</For>
								<Show when={docDrift().openTasks.length > 6}>
									<li class="meta">… and {docDrift().openTasks.length - 6} more</li>
								</Show>
							</ul>
						</Show>
						<Show when={docDrift().openQuestions.length > 0}>
							<p class="git-drift-sub">Open ticket questions ({docDrift().openQuestions.length})</p>
							<ul class="git-drift-list">
								<For each={docDrift().openQuestions.slice(0, 6)}>
									{(q) => (
										<li>
											<span class="git-drift-label" title={relativeTo(state.workspace?.root, q.path)}>
												{q.title || q.name}
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(q.path, { keep: true })}>
													Open
												</button>
											</span>
										</li>
									)}
								</For>
							</ul>
						</Show>
						<Show when={docDrift().unregisteredAdded.length > 0}>
							<p class="git-drift-sub">New scripts/SQL missing from registries</p>
							<ul class="git-drift-list">
								<For each={docDrift().unregisteredAdded.slice(0, 6)}>
									{(u) => (
										<li>
											<span class="git-drift-label" title={`${u.rel} is not yet listed in ${u.missingIn}`}>
												{baseName(u.path)} <span class="meta">· missing in {u.missingIn}</span>
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(u.targetReg.path, { keep: true })}>
													Open
												</button>
											</span>
										</li>
									)}
								</For>
								<Show when={docDrift().hasFilesReg && !primaryReadOnly()}>
									<li>
										<span class="meta">Refresh files.csv manifest to include newly added files</span>
										<span class="git-drift-acts">
											<button type="button" class="link" onClick={() => void updateManifest()}>
												Update manifest
											</button>
										</span>
									</li>
								</Show>
							</ul>
						</Show>
						<Show when={docDrift().citations.length > 0}>
							<p class="git-drift-sub">Drifted #L citations into staged files</p>
							<ul class="git-drift-list">
								<For each={docDrift().citations.slice(0, 6)}>
									{(ci) => (
										<li>
											<span class="git-drift-label" title={ci.text}>
												{baseName(ci.docPath)}:{ci.docLine} <span class="meta">({ci.kind})</span>
											</span>
											<span class="git-drift-acts">
												<button type="button" class="link" onClick={() => void openFile(ci.docPath, { reveal: { line: ci.docLine }, keep: true })}>
													Open
												</button>
											</span>
										</li>
									)}
								</For>
							</ul>
						</Show>
						<Show when={docDrift().staleCatalogCount > 0 && !primaryReadOnly()}>
							<div class="git-drift-catalog">
								<span>
									{docDrift().staleCatalogCount === 1
										? "1 INDEX.md catalog out of sync"
										: `${docDrift().staleCatalogCount} INDEX.md catalogs out of sync`}
								</span>
								<button
									type="button"
									class="link"
									title="Manually reconcile out-of-date INDEX.md catalogs (ADR 0031)"
									onClick={() => void updateCatalogs()}
								>
									Update catalogs
								</button>
							</div>
						</Show>
					</div>
				</Show>
			</div>
		</Show>
	);
	const RepoChangesSection = (props: { repo: WorkspaceGitRepo }) => {
		const repoKey = () => canonical(props.repo.root);
		const foldKey = () => `repo:${repoKey()}`;
		const open = () => !isCollapsed(foldKey());
		const isRo = () => isRepoReadOnly(props.repo);
		const isPrim = () => isPrimaryRepo(props.repo);
		const st = () => props.repo.status;
		const rBranchShort = () => {
			const cur = st();
			return cur ? branchBeside(cur, isRo()) : "";
		};
		const rStaged = () => {
			const cur = st();
			return cur ? stagedOf(cur) : [];
		};
		const rChanges = () => {
			const cur = st();
			return cur ? unstagedOf(cur) : [];
		};
		const rConflicts = createMemo(() => rChanges().filter((f) => f.unstaged === "conflict"));
		const rOrdinary = createMemo(() => rChanges().filter((f) => f.unstaged !== "conflict"));
		const rDiscardable = createMemo(() => rOrdinary().filter(isDiscardableFile));
		const rAbove = () => st()?.stagedOutside ?? 0;
		const rStagedTotal = () => rStaged().length + rAbove();
		const totalCount = () => st()?.files.length ?? 0;
		const msg = () => messageForRepo(props.repo.root);
		const metrics = createMemo(() => commitSubjectMetrics(msg()));
		const rBusy = () => isRepoBusy(props.repo.root);
		const rInit = () => isRepoInitializing(props.repo.root);
		const rProb = () =>
			isRo()
				? "This workspace folder is read-only"
				: rBusy()
					? "The commit is being made"
					: boxProblem(st(), props.repo.root);
		const rTickets = createMemo(() =>
			isPrim() ? suggestedTicketsFor(rStaged(), rChanges(), { root: props.repo.root, branch: st()?.branch }).filter((k) => !textMentionsKey(msg(), k)) : [],
		);
		const rStagedTree = createMemo<GitTreeNode[]>(() =>
			treeView()
				? buildGitFileTree(
						rStaged()
							.slice(0, ROWS_SHOWN)
							.map((file) => ({ file, relPath: relOfIn(file.path, props.repo) })),
						`${foldKey()}:staged`,
					)
				: [],
		);
		const rChangesTree = createMemo<GitTreeNode[]>(() =>
			treeView()
				? buildGitFileTree(
						rOrdinary()
							.slice(0, ROWS_SHOWN)
							.map((file) => ({ file, relPath: relOfIn(file.path, props.repo) })),
						`${foldKey()}:changes`,
					)
				: [],
		);
		const rConflictTree = createMemo<GitTreeNode[]>(() =>
			treeView()
				? buildGitFileTree(
						rConflicts()
							.slice(0, ROWS_SHOWN)
							.map((file) => ({ file, relPath: relOfIn(file.path, props.repo) })),
						`${foldKey()}:merge`,
					)
				: [],
		);
		const focusThisRepo = () => setFocusedRepoRoot(props.repo.root);
		const isFocused = () => canonical(currentRepoRoot()) === repoKey();
		return (
			<section
				class={["git-repo-section", { focused: isFocused(), readonly: isRo() }]}
				aria-label={`${props.repo.name} repository`}
				onFocusIn={focusThisRepo}
				onMouseDown={focusThisRepo}
			>
				<div class="git-repo-section-head">
					<button
						type="button"
						class="git-repo-section-toggle"
						aria-expanded={open() ? "true" : "false"}
						title={`${props.repo.name} — ${props.repo.root}${isRo() ? " (Read-only)" : ""}`}
						onClick={() => {
							focusThisRepo();
							toggleCollapsed(foldKey());
						}}
					>
						<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
						<Icon name="repo" class="git-repo-icon" />
						{/* Which one is the primary folder says the list of repositories over it: here the word took the name's room. */}
						<span class="git-repo-name">{props.repo.name}</span>
						<Show when={isRo()}>
							<span class="ws-badge ws-badge-ro" title="Read-only repository">
								<Icon name="lock" />
							</span>
						</Show>
					</button>
					<div class="git-repo-section-acts" onClick={(e) => e.stopPropagation()}>
						<Show when={st()}>
							<Show when={!isRo()}>
								<span class="git-repo-hover-acts">
									<IconButton
										label={`Git stash in ${props.repo.name}`}
										title={`Stash changes / pop stash in ${props.repo.name}…`}
										icon="layers"
										onClick={() => void runGitStash(props.repo.root)}
									/>
								</span>
							</Show>
							<button
								type="button"
								class="git-repo-branch-pill"
								title={`${standsOn(st())}. Click to switch local branch in ${props.repo.name}.`}
								onClick={() => void runGitSwitchBranch(props.repo.root)}
							>
								<Icon name="git-branch" />
								<span>{rBranchShort()}</span>
							</button>
							<RemoteDue root={props.repo.root} status={st()} name={props.repo.name} locked={isRo()} />
						</Show>
						<Show when={totalCount() > 0}>
							<span class="git-count-pill">{totalCount()}</span>
						</Show>
					</div>
				</div>
				<Show when={open()}>
					<GitRepoContext
						value={{
							root: () => props.repo.root,
							repoTop: () => props.repo.repoTop ?? null,
							folderRoots: () => props.repo.folderRoots,
							readOnly: isRo,
						}}
					>
						<div class="git-repo-section-body">
							<Show when={props.repo.error}>
								<p class="hint warn" role="alert">
									git could not be asked: {props.repo.error}
								</p>
							</Show>
							<Show when={!props.repo.error && st() === null}>
								<div class="git-empty-repo compact">
									<p class="hint">{props.repo.name} doesn't have a Git repository.</p>
									<button
										type="button"
										class="primary git-init-btn"
										disabled={isRo()}
										aria-disabled={rInit() || isRo() ? "true" : undefined}
										title={isRo() ? "Unlock this folder to initialize a Git repository" : `Initialize a local Git repository in ${props.repo.name}`}
										onClick={() => void initRepoFor(props.repo.root, isRo())}
									>
										<Icon name="repo" />
										<span>{rInit() ? "Initializing…" : "Initialize Repository"}</span>
									</button>
								</div>
							</Show>
							<Show when={st()}>
								<Show when={isRo()}>
									<ReadOnlyLine what="folder" off="Changes, the log and who wrote a line can be looked at, and what is new can be pulled. Staging, discarding, committing and pushing are off." />
								</Show>
								<Show when={isPrim()}>
									<BranchMismatchBanner />
								</Show>
								<Show when={!isRo()}>
									<form class="git-commit" onSubmit={(e) => (e.preventDefault(), void make(props.repo.root))}>
										<AmendNote root={props.repo.root} />
										<AloneNote root={props.repo.root} status={st()} />
										<Show when={rTickets().length > 0}>
											<div class="git-ticket-chips">
												<For each={rTickets()}>
													{(key) => (
														<button
															type="button"
															class="git-ticket-chip"
															title={`Add ${key} to commit message prefix`}
															onClick={(e) => prependTicketKeyForRepo(props.repo.root, key, e.currentTarget)}
														>
															+ {key}:
														</button>
													)}
												</For>
											</div>
										</Show>
										<div class={["git-message-box", { warn: metrics().level === "warn", over: metrics().level === "over" }]}>
											<div class="git-message-row">
												<textarea
													aria-label={`Commit message for ${props.repo.name}`}
													data-message-for={canonical(props.repo.root)}
													placeholder={`Message (${commitShortcutLabel()} to commit on "${st()?.branch || "HEAD"}")`}
													rows={2}
													spellcheck="true"
													value={msg()}
													onInput={(e) => setMessageForRepo(props.repo.root, e.currentTarget.value)}
													onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), void make(props.repo.root))}
												/>
												<button
													type="button"
													class="git-draft-btn"
													aria-label={`Draft commit message for ${props.repo.name}`}
													aria-disabled={!rStaged().length ? "true" : undefined}
													title={rStaged().length ? "Draft commit message from staged files" : "Stage files first to draft a commit message"}
													onClick={() => draftMessageForRepo(props.repo)}
												>
													<Icon name="sparkle" />
												</button>
											</div>
											<Show when={metrics().length > 40}>
												<span
													class={["git-subject-count", metrics().level]}
													title={`First line is ${metrics().length} characters (recommended ≤ 50, max 72)`}
												>
													{metrics().length}/50
												</span>
											</Show>
										</div>
										<button
											type="submit"
											class="primary git-commit-btn"
											aria-disabled={rProb() && !commitAsks(st(), msg(), rProb()) ? "true" : undefined}
											title={commitAsks(st(), msg(), rProb()) || rProb() || commitTitle(props.repo.root, rStagedTotal(), ` in ${props.repo.name}`)}
										>
											<Icon name="check" />
											<span>{rBusy() ? "Committing…" : commitLabel(props.repo.root, rStagedTotal())}</span>
										</button>
									</form>
								</Show>
								<Show when={isPrim()}>
									<DocDriftAdvisory />
								</Show>
								<Show when={rAbove()}>
									<p class="hint warn git-above-note" role="status">
										{rAbove()} more staged {rAbove() === 1 ? "file is" : "files are"} above this folder in the repository, and not listed here. A commit takes {rAbove() === 1 ? "it" : "them"} too.
									</p>
								</Show>
								<Show when={!isRo() && !(st()?.files.length ?? 0)}>
									<p class="hint git-clean-hint">No changes detected.</p>
								</Show>
								<Show when={st()?.files.length || st()?.stashes}>
									<Rows label={`${st()?.files.length ? "Changed files" : "Stashes"} in ${props.repo.name}`} multi api={(rows) => void lists.set(props.repo.root, rows)} role={treeView() ? "tree" : "group"} class="tree git-changes-tree">
										<Show when={rConflicts().length > 0}>
											<SectionHeader foldKey={`${foldKey()}:merge`} title="Merge Changes" count={rConflicts().length} tone="merge" />
											<Show when={!isCollapsed(`${foldKey()}:merge`)}>
												<Show
													when={treeView()}
													fallback={<FileRows files={rConflicts()} staged={false} />}
												>
													<For each={rConflictTree()} keyed={(node) => node.key}>
														{(node) => <GitTreeNodeView node={node()} staged={false} depth={0} isMerge={true} />}
													</For>
												</Show>
												<More count={rConflicts().length - ROWS_SHOWN} />
											</Show>
										</Show>
										<Show when={rStaged().length > 0}>
											<SectionHeader
												foldKey={`${foldKey()}:staged`}
												title="Staged Changes"
												count={rStaged().length}
												actions={
													<Show when={!isRo()}>
														<IconButton
															label={`Unstage all in ${props.repo.name}`}
															title="Unstage All Changes"
															icon="remove"
															onClick={() => void unstage(rStaged(), props.repo.root)}
														/>
													</Show>
												}
											/>
											<Show when={!isCollapsed(`${foldKey()}:staged`)}>
												<Show
													when={treeView()}
													fallback={<FileRows files={rStaged()} staged={true} />}
												>
													<For each={rStagedTree()} keyed={(node) => node.key}>
														{(node) => <GitTreeNodeView node={node()} staged={true} depth={0} />}
													</For>
												</Show>
												<More count={rStaged().length - ROWS_SHOWN} />
											</Show>
										</Show>
										<Show when={rOrdinary().length > 0}>
											<SectionHeader
												foldKey={`${foldKey()}:changes`}
												title="Changes"
												count={rOrdinary().length}
												actions={
													<Show when={!isRo()}>
														<>
															<Show when={rDiscardable().length > 0}>
																<IconButton
																	label={`Discard all changes in ${props.repo.name}`}
																	title="Discard All Changes…"
																	icon="discard"
																	onClick={() => void discardMany(rOrdinary(), props.repo.name)}
																/>
															</Show>
															<IconButton
																label={`Stage all in ${props.repo.name}`}
																title="Stage All Changes"
																icon="add"
																onClick={() => void stageAllFiles(rChanges())}
															/>
														</>
													</Show>
												}
											/>
											<Show when={!isCollapsed(`${foldKey()}:changes`)}>
												<Show
													when={treeView()}
													fallback={<FileRows files={rOrdinary()} staged={false} />}
												>
													<For each={rChangesTree()} keyed={(node) => node.key}>
														{(node) => <GitTreeNodeView node={node()} staged={false} depth={0} />}
													</For>
												</Show>
												<More count={rOrdinary().length - ROWS_SHOWN} />
											</Show>
										</Show>
										<Show when={st()?.stashes}>{(count) => <StashRows root={props.repo.root} count={count()} readOnly={isRo()} />}</Show>
									</Rows>
								</Show>
							</Show>
						</div>
					</GitRepoContext>
				</Show>
			</section>
		);
	};
	return (
		<div class="panel-body" data-panel="git">
			<div class="panel-title">
				<span>Source control</span>
				<div class="git-title-actions">
					<Show when={currentStatus() || repoList().some((r) => Boolean(r.status))}>
						<IconButton
							label={treeView() ? "View changes as list" : "View changes as tree"}
							title={treeView() ? "View as List" : "View as Tree"}
							icon={treeView() ? "list-flat" : "list-tree"}
							onClick={toggleViewMode}
						/>
						<Show when={allCollapsibleKeys().length > 0}>
							<IconButton
								label={allCollapsed() ? "Expand all change groups" : "Collapse all change groups"}
								title={allCollapsed() ? "Expand All" : "Collapse All"}
								icon={allCollapsed() ? "expand-all" : "collapse-all"}
								onClick={toggleCollapseAll}
							/>
						</Show>
					</Show>
					<IconButton label="Ask git again" title="Refresh" icon="refresh" onClick={() => void refreshGit()} />
					<Menu floating label="More Source Control actions" title="Views and More Actions…" items={moreMenuItems}>
						<Icon name="ellipsis" />
					</Menu>
				</div>
			</div>
			<Show when={multiRepo()}>
				<section class={["git-repos-list", { open: reposOpen() }]} aria-label="Source Control Repositories">
					<div class="git-repos-head-row">
						<button
							type="button"
							class="git-repos-toggle"
							aria-expanded={reposOpen() ? "true" : "false"}
							onClick={toggleReposOpen}
						>
							<Icon name={reposOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
							<span class="git-repos-head">Source Control Repositories</span>
							<span class="git-count-pill">{repoList().length}</span>
						</button>
						<Show when={selectedRepoRoots().size > 0}>
							<button
								type="button"
								class="link git-repos-show-all"
								title="Show all workspace repositories in Changes"
								onClick={clearRepoFilter}
							>
								Show all
							</button>
						</Show>
					</div>
					<Show when={reposOpen()}>
						<div class="git-repos-items" role="list">
							<For each={repoList()}>
								{(repo) => {
									const rk = () => canonical(repo.root);
									const filtered = () => selectedRepoRoots().size > 0;
									const selected = () => selectedRepoRoots().has(rk());
									const focused = () => canonical(currentRepoRoot()) === rk();
									const count = () => repo.status?.files.length ?? 0;
									return (
										<button
											type="button"
											class={[
												"git-repo-hdr",
												{
													active: selected(),
													focused: !filtered() && focused(),
													dimmed: filtered() && !selected(),
													readonly: isRepoReadOnly(repo),
												},
											]}
											aria-pressed={filtered() ? (selected() ? "true" : "false") : focused() ? "true" : "false"}
											title={`${repo.name} — ${repo.root}${isRepoReadOnly(repo) ? " (Read-only)" : ""}. Click to filter & focus; ${repoMultiSelectLabel()} to multi-select.`}
											onClick={(e) => toggleRepoSelection(repo.root, e.ctrlKey || e.metaKey || e.shiftKey)}
										>
											<Icon name="repo" />
											<span class="git-repo-name">{repo.name}</span>
											<Show when={isPrimaryRepo(repo)}>
												<span class="ws-badge ws-badge-primary">Primary</span>
											</Show>
											<Show when={isRepoReadOnly(repo)}>
												<span class="ws-badge ws-badge-ro" title="Read-only repository">
													<Icon name="lock" />
												</span>
											</Show>
											<span class="git-repo-branch">
												{repo.status ? branchLabel(repo.status) : repo.error ? "git error" : "no git"}
											</span>
											<Show when={count() > 0}>
												<span class="git-count-pill">{count()}</span>
											</Show>
										</button>
									);
								}}
							</For>
						</div>
					</Show>
				</section>
			</Show>
			<Show when={!multiRepo() && repoReadOnly()}>
				<ReadOnlyLine what="folder" off="Changes, the log and who wrote a line can be looked at, and what is new can be pulled. Staging, discarding, committing and pushing are off." />
			</Show>
			<Show when={gitFailure()}>
				<p class="hint warn" role="alert">
					git could not be asked: {gitFailure()}
				</p>
			</Show>
			<Show when={currentStatus() === undefined && !multiRepo() && !gitFailure()}>
				<p class="hint" role="status">
					Asking git…
				</p>
			</Show>
			{/* What changed after a step, for whoever cannot see the lists move. */}
			<p class="visually-hidden" role="status">
				{currentStatus() ? `${staged().length} staged, ${changes().length} not staged` : ""}
			</p>
			<Show when={multiRepo()}>
				<div class="git-changes-body multi" role="region" aria-label="Workspace repository changes">
					<For each={visibleRepos()} keyed={(r) => canonical(r.root)}>
						{(repo) => <RepoChangesSection repo={repo()} />}
					</For>
				</div>
			</Show>
			<Show when={!multiRepo() && currentStatus() === null && !gitFailure()}>
				<div class="git-empty-repo">
					<p class="hint">
						The folder currently open doesn't have a Git repository. Initialize a local repository to track changes, stage files, and commit directly from SSL Studio.
					</p>
					<button
						type="button"
						class="primary git-init-btn"
						disabled={repoReadOnly()}
						aria-disabled={initializing() || repoReadOnly() ? "true" : undefined}
						title={repoReadOnly() ? "Unlock this folder to initialize a Git repository" : "Initialize a local Git repository"}
						onClick={() => void initRepo()}
					>
						<Icon name="repo" />
						<span>{initializing() ? "Initializing…" : "Initialize Repository"}</span>
					</button>
				</div>
			</Show>
			<Show when={!multiRepo() && currentStatus()}>
				<div class="git-repo-bar">
					<button
						type="button"
						class="git-branch-btn"
						style={{ "--name-room": `calc(${Math.min(8, currentBranchText().length)}ch + 2.6em)` }}
						title={
								currentStatus()?.upstream
									? `Branch ${currentBranchText()} (follows ${currentStatus()?.upstream}). Click to switch local branch.`
									: `${standsOn(currentStatus(), currentBranchText())}. Click to switch local branch.`
						}
						onClick={() => void runGitSwitchBranch(currentRepoRoot() || undefined)}
					>
						<Icon name="git-branch" />
						<span class="git-branch-name">{currentBranchText()}</span>
						<Show when={currentStatus()?.initial}>
							<span class="git-branch-note">initial</span>
						</Show>
					</button>
					<RemoteDue root={currentRepoRoot()} status={currentStatus()} locked={repoReadOnly()} />
					<div class="git-repo-acts">
						<Show when={!repoReadOnly()}>
							<IconButton label="Git stash" title="Stash changes / pop stash…" icon="layers" onClick={() => void runGitStash(currentRepoRoot() || undefined)} />
						</Show>
						<IconButton label="Line blame" title="Show Git commit & ticket for the current line" icon="eye" onClick={() => void runGitCmd("git-blame-line")} />
					</div>
				</div>
				<BranchMismatchBanner />
				<Show when={!repoReadOnly()}>
					<form class="git-commit" onSubmit={(e) => (e.preventDefault(), void make())}>
						<AmendNote root={currentRepoRoot()} />
						<AloneNote root={currentRepoRoot()} status={currentStatus()} />
						<Show when={visibleTicketChips().length > 0 && (staged().length > 0 || changes().length > 0 || message().trim())}>
							<div class="git-ticket-chips">
								<For each={visibleTicketChips()}>
									{(key) => (
										<button
											type="button"
											class="git-ticket-chip"
											title={`Add ${key} to commit message prefix`}
											onClick={(e) => prependTicketKey(key, e.currentTarget)}
										>
											+ {key}:
										</button>
									)}
								</For>
							</div>
						</Show>
						<div class={["git-message-box", { warn: subjectMetrics().level === "warn", over: subjectMetrics().level === "over" }]}>
							<div class="git-message-row">
								<textarea
									aria-label="Commit message"
									data-message-for={canonical(currentRepoRoot() || "")}
									placeholder={`Message (${commitShortcutLabel()} to commit on "${currentStatus()?.branch || "HEAD"}")`}
									rows={2}
									spellcheck="true"
									value={message()}
									onInput={(e) => setMessage(e.currentTarget.value)}
									onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), void make())}
								/>
								<button
									type="button"
									class="git-draft-btn"
									aria-label="Draft commit message"
									aria-disabled={!staged().length ? "true" : undefined}
									title={staged().length ? "Draft commit message from staged files and active ticket" : "Stage files first to draft a commit message"}
									onClick={draftMessage}
								>
									<Icon name="sparkle" />
								</button>
							</div>
							<Show when={subjectMetrics().length > 40}>
								<span
									class={["git-subject-count", subjectMetrics().level]}
									title={`First line is ${subjectMetrics().length} characters (recommended ≤ 50, max 72)`}
								>
									{subjectMetrics().length}/50
								</span>
							</Show>
						</div>
						{/* Not the button's own "disabled": it keeps the keyboard, and says why it does nothing. */}
						<button
							type="submit"
							class="primary git-commit-btn"
							aria-disabled={problem() && !commitAsks(currentStatus(), message(), problem()) ? "true" : undefined}
							title={commitAsks(currentStatus(), message(), problem()) || problem() || commitTitle(currentRepoRoot(), stagedTotal())}
						>
							<Icon name="check" />
							<span>{isRepoBusy(currentRepoRoot()) ? "Committing…" : commitLabel(currentRepoRoot(), stagedTotal())}</span>
						</button>
					</form>
				</Show>
				<DocDriftAdvisory />
				<Show when={above()}>
					<p class="hint warn git-above-note" role="status">
						{above()} more staged {above() === 1 ? "file is" : "files are"} above this folder in the repository, and not listed here. A commit takes {above() === 1 ? "it" : "them"} too.
					</p>
				</Show>
				<div class="git-changes-body">
					<Show when={!(currentStatus()?.files.length ?? 0)}>
						<p class="hint git-clean-hint">No changes detected.</p>
					</Show>
					<Show when={currentStatus()?.files.length || currentStatus()?.stashes}>
						<Rows label={currentStatus()?.files.length ? "Changed files" : "Stashes"} multi api={(rows) => void lists.set("", rows)} role={treeView() ? "tree" : "group"} class="tree git-changes-tree">
							<Show when={conflicts().length > 0}>
								<SectionHeader foldKey="sec:merge" title="Merge Changes" count={conflicts().length} tone="merge" />
								<Show when={!isCollapsed("sec:merge")}>
									<Show
										when={treeView()}
										fallback={<FileRows files={conflicts()} staged={false} />}
									>
										<For each={conflictTree()} keyed={(node) => node.key}>
											{(node) => <GitTreeNodeView node={node()} staged={false} depth={0} isMerge={true} />}
										</For>
									</Show>
									<More count={conflicts().length - ROWS_SHOWN} />
								</Show>
							</Show>
							<Show when={staged().length > 0}>
								<SectionHeader
									foldKey="sec:staged"
									title="Staged Changes"
									count={staged().length}
									actions={
										<Show when={!repoReadOnly()}>
											<IconButton label="Unstage all" title="Unstage All Changes" icon="remove" onClick={() => void unstage(staged(), currentRepoRoot() || undefined)} />
										</Show>
									}
								/>
								<Show when={!isCollapsed("sec:staged")}>
									<Show
										when={treeView()}
										fallback={<FileRows files={staged()} staged={true} />}
									>
										<For each={stagedTree()} keyed={(node) => node.key}>
											{(node) => <GitTreeNodeView node={node()} staged={true} depth={0} />}
										</For>
									</Show>
									<More count={staged().length - ROWS_SHOWN} />
								</Show>
							</Show>
							<Show when={ordinaryChanges().length > 0}>
								<SectionHeader
									foldKey="sec:changes"
									title="Changes"
									count={ordinaryChanges().length}
									actions={
										<Show when={!repoReadOnly()}>
											<>
												<Show when={discardableChanges().length > 0}>
													<IconButton
														label="Discard all changes"
														title="Discard All Changes…"
														icon="discard"
														onClick={() => void discardMany(ordinaryChanges())}
													/>
												</Show>
												<IconButton label="Stage all" title="Stage All Changes" icon="add" onClick={() => void stageAll()} />
											</>
										</Show>
									}
								/>
								<Show when={!isCollapsed("sec:changes")}>
									<Show
										when={treeView()}
										fallback={<FileRows files={ordinaryChanges()} staged={false} />}
									>
										<For each={changesTree()} keyed={(node) => node.key}>
											{(node) => <GitTreeNodeView node={node()} staged={false} depth={0} />}
										</For>
									</Show>
									<More count={ordinaryChanges().length - ROWS_SHOWN} />
								</Show>
							</Show>
							<Show when={currentStatus()?.stashes}>{(count) => <StashRows root={currentRepoRoot()} count={count()} readOnly={repoReadOnly()} />}</Show>
						</Rows>
					</Show>
				</div>
			</Show>
			<Show when={currentStatus()}>
				<Show when={graphOpen() && !graphAlone()}>
					<SectionSplitter label="Height of the graph" value={graphHeight() ?? graphEl?.offsetHeight ?? GRAPH_MIN_H} min={GRAPH_MIN_H} max={Math.max(GRAPH_MIN_H, graphRoom())} onDrag={dragGraph} onReset={resetGraph} />
				</Show>
				<section
					ref={(el) => (graphEl = el)}
					class={["git-accordion git-graph", { open: graphOpen(), tall: graphAlone(), sized: graphHeight() !== null && !graphAlone() }]}
					style={{ height: graphOpen() && !graphAlone() && graphHeight() !== null ? `${graphHeight()}px` : undefined }}
					aria-label="Commit graph"
				>
					<div class="git-accordion-head">
						<button
							type="button"
							class="git-accordion-toggle"
							aria-expanded={graphOpen() ? "true" : "false"}
							onClick={toggleGraphOpen}
						>
							<Icon name={graphOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
							<span class="git-accordion-title">Graph</span>
							<Show when={multiRepo() && currentRepo()}>
								<span class="git-graph-repo-tag">{currentRepo()?.name}</span>
							</Show>
							<Show when={!currentStatus()?.initial && !graphLoading() && (recentCommits()?.length ?? 0) > 0}>
								<span class="git-count-pill" title={olderCommits() ? "There are older commits than these" : undefined}>{`${recentCommits()?.length ?? 0}${olderCommits() ? "+" : ""}`}</span>
							</Show>
						</button>
						{/* The way to a colleague's work, in sight also when nothing is due beside the branch. */}
						<Show when={canFetch(currentStatus())}>
							<IconButton label="Fetch" title={`Fetch: ask ${currentStatus()?.upstream} what is new, without changing any file`} icon="repo-fetch" onClick={() => !remoteStepOf(currentRepoRoot()) && void runGitRemote("fetch", currentRepoRoot())} />
						</Show>
					</div>
					<Show when={graphOpen()}>
						<div class="git-accordion-body">
							<Show
								when={!currentStatus()?.initial && !graphLoading() && (recentCommits()?.length ?? 0) > 0}
								fallback={
									<p class="hint git-graph-empty">
										{currentStatus()?.initial
											? "No commits yet on this branch."
											: graphLoading()
												? "Loading commit history…"
												: "No local commits found."}
									</p>
								}
							>
								<ul class="git-graph-list">
									<Show when={reviewedChanges()}>
										{(other) => <BroughtRow own={other()} id={REVIEWED} words={other().shortSha} onClose={() => setReviewed(null)} />}
									</Show>
									<Show when={ownChanges()}>
										{(own) => <BroughtRow own={own()} id={OWN} words={own().shortSha === own().since.name.replace(/^[^/]*\//, "") ? `Not on ${own().since.name} yet` : `This branch against ${own().since.name}`} />}
									</Show>
									<For each={recentCommits()}>
										{(c, idx) => {
											const isHead = () => idx() === 0;
											const isMerge = () => c.parents.length > 1;
											const badges = createMemo(() => graphLabels(parseGitDecorations(c.refs.join(", "))));
											const expanded = () => expandedCommit() === c.sha;
											return (
												<li class={["git-graph-item", { expanded: expanded(), head: isHead() }]}>
													<button
														type="button"
														class="git-graph-row"
														aria-expanded={c.files.length > 0 ? (expanded() ? "true" : "false") : undefined}
														title={`${c.shortSha} · ${c.author} · ${new Date(c.time).toLocaleString()}\n${c.subject}${c.files.length ? `\n${c.files.length} changed ${c.files.length === 1 ? "file" : "files"} (click to inspect)` : ""}`}
														onClick={() => c.files.length > 0 && setExpandedCommit(expanded() ? null : c.sha)}
														onContextMenu={(e) => {
															e.preventDefault();
															e.stopPropagation();
															const box = e.currentTarget.getBoundingClientRect();
															void commitMenu(c, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 16, y: box.bottom });
														}}
														onKeyDown={(e) => {
															if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
																e.preventDefault();
																const box = e.currentTarget.getBoundingClientRect();
																void commitMenu(c, { x: box.left + 16, y: box.bottom });
															}
														}}
													>
														<CommitLanes row={graphLanes()[idx()]!} head={isHead()} merge={isMerge()} />
														<span class="git-graph-main">
															<span class="git-graph-top">
																<span class="git-graph-subj">{c.subject}</span>
																<span class="git-graph-age">{formatRelativeCommitTime(c.time)}</span>
															</span>
															<span class="git-graph-meta">
																<code class="git-commit-sha">{c.shortSha}</code>
																<span class="git-graph-author">{c.author}</span>
																<Show when={badges().length > 0}>
																	<span class="git-ref-list">
																		<For each={badges()}>
																			{(b) => (
																				<span class={`git-ref-badge ${b.kind}`} title={b.on ? `${b.label}, and ${b.on.join(", ")}` : b.label}>
																					{b.label}
																					<Show when={b.on}>
																						<Icon name="cloud" />
																					</Show>
																				</span>
																			)}
																		</For>
																	</span>
																</Show>
															</span>
														</span>
													</button>
													<Show when={expanded() && c.files.length > 0}>
														<ul class="git-commit-files git-graph-files" style={{ "padding-left": `${lanesWidth(Math.max(1, graphLanes()[idx()]!.below.length))}px` }}>
															<LanesBelow row={graphLanes()[idx()]!} />
															<GraphFiles commit={c} />
														</ul>
													</Show>
												</li>
											);
										}}
									</For>
									<Show when={olderCommits()}>
										<li>
											<button type="button" class="git-graph-more older" aria-disabled={askedCommits.loading ? "true" : undefined} onClick={(e) => !askedCommits.loading && (goesOnAt(e.currentTarget, ".git-graph-row"), showOlderCommits())}>
												{askedCommits.loading ? "Loading older commits…" : "Show older commits"}
											</button>
										</li>
									</Show>
								</ul>
							</Show>
						</div>
					</Show>
				</section>
				<Show when={displayedCommitTicket()}>
					{(key) => (
						<section class={["git-accordion git-ticket-log", { open: commitsOpen() }]} aria-label={`Commits mentioning ${key()}`}>
							<div class="git-accordion-head">
								<button
									type="button"
									class="git-accordion-toggle"
									aria-expanded={commitsOpen() ? "true" : "false"}
									onClick={() => setCommitsOpen((v) => !v)}
								>
									<Icon name={commitsOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
									<span class="git-accordion-title">Ticket commits · {key()}</span>
									<span class="git-count-pill">{ticketCommits.loading ? "…" : (ticketCommits()?.length ?? 0)}</span>
								</button>
								<Show when={!ticketCommits.loading && (ticketCommits()?.length ?? 0) > 0}>
									<span class="git-accordion-acts">
										<IconButton
											label="Copy ticket changelog"
											title={`Copy ${key()} commits as a Markdown bullet list`}
											icon="copy"
											onClick={() => void copyTicketChangelog(key())}
										/>
										<Show when={!isPrimaryReadOnly()}>
											<IconButton
												label="Append to ticket"
												title={`Append ${key()} commit changelog to the ticket document`}
												icon="note"
												onClick={() => void appendTicketChangelog(key())}
											/>
										</Show>
									</span>
								</Show>
							</div>
							<Show when={commitsOpen()}>
								<div class="git-ticket-scope" role="group" aria-label="Ticket commit filter source">
									<button
										type="button"
										class={{ on: Boolean(activeTicketKey()) && (commitScope() === "active" || !fileTicketKey()) }}
										disabled={!activeTicketKey()}
										title={activeTicketKey() ? `Show commits mentioning active ticket ${activeTicketKey()}` : "No active ticket set"}
										onClick={() => setCommitScope("active")}
									>
										Active ticket{activeTicketKey() ? ` (${activeTicketKey()})` : ""}
									</button>
									<button
										type="button"
										class={{ on: Boolean(fileTicketKey()) && (commitScope() === "file" || !activeTicketKey()) }}
										disabled={!fileTicketKey()}
										title={fileTicketKey() ? `Show commits mentioning current file's ticket ${fileTicketKey()}` : "Current file is not linked to a ticket"}
										onClick={() => setCommitScope("file")}
									>
										Current file{fileTicketKey() ? ` (${fileTicketKey()})` : ""}
									</button>
								</div>
								<div class="git-accordion-body git-ticket-log-body">
									<Show
										when={!ticketCommits.loading && (ticketCommits()?.length ?? 0) > 0}
										fallback={
											<p class="hint">
												{ticketCommits.loading ? "Loading local commits…" : `No local commits mentioning ${key()} yet.`}
											</p>
										}
									>
										<ul class="git-commit-list">
											<For each={ticketCommits()}>
												{(c) => (
													<li class="git-commit-item">
														<div class="git-commit-line" title={`${c.sha}\n${c.author} · ${new Date(c.time).toLocaleString()}\n${c.subject}`}>
															<code class="git-commit-sha">{c.shortSha}</code>
															<span class="git-commit-subj">{c.subject}</span>
															<span class="meta git-commit-date">{formatCommitDate(c.time)}</span>
														</div>
														<Show when={c.files.length > 0}>
															<ul class="git-commit-files">
																<For each={allFilesOf() === c.sha ? c.files : c.files.slice(0, 8)}>
																	{(f) => {
																		const stClass = f.status.startsWith("A")
																			? "added"
																			: f.status.startsWith("D")
																				? "deleted"
																				: "modified";
																		return (
																			<li>
																				<button
																					type="button"
																					class="git-commit-file-btn"
																					title={`${f.path} — Click to view commit diff (${c.shortSha}~1..${c.shortSha}); right-click for more`}
																					onClick={() => void openCommitFileDiff(c, f)}
																					onContextMenu={(e) => {
																						e.preventDefault();
																						e.stopPropagation();
																						const box = e.currentTarget.getBoundingClientRect();
																						void commitFileMenu(
																							c,
																							f,
																							e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + 16, y: box.bottom },
																						);
																					}}
																					onKeyDown={(e) => {
																						if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
																							e.preventDefault();
																							const box = e.currentTarget.getBoundingClientRect();
																							void commitFileMenu(c, f, { x: box.left + 16, y: box.bottom });
																						}
																					}}
																				>
																					<span class={`git-letter ${stClass}`}>{f.status[0] ?? "M"}</span>
																					<span class="label">{f.path}</span>
																				</button>
																			</li>
																		);
																	}}
																</For>
																<MoreFiles commit={c} shown={8} />
															</ul>
														</Show>
													</li>
												)}
											</For>
										</ul>
									</Show>
								</div>
							</Show>
						</section>
					)}
				</Show>
			</Show>
		</div>
	);
}
