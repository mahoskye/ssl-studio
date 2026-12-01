// Source control: what has changed since the last commit, what of it is
// staged for the next one, and the commit itself. A row shows its change
// beside what git has of the file; its menu stages it, takes it out again,
// or lets its changes go (after asking). Everything stays on this machine:
// there is no fetch, pull or push here (ADR 0022).
import { Icon } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { createContext, createEffect, createMemo, createSignal, For, onSettled, Show, useContext } from "solid-js";
import { createAsyncQuery } from "../asyncQuery";
import { branchLabel, changeLetter, changeWord, commitProblem, GIT_ACTIONS, rowMenuEntries, stagedOf, unstagedOf, type GitFile } from "../../shared/gitStatus";
import { draftCommitMessage, formatTicketChangelog } from "../../shared/markdownDiff";
import { detectBranchTicketMismatch } from "../../shared/menuBar";
import type { RowMenuEntry } from "../../shared/contextMenu";
import { baseName, dirName, isInside, relativeTo, resolvePath } from "../../shared/paths";
import type { DocFile, GitGraphCommit, TicketGitCommit, WorkspaceGitRepo } from "../../shared/protocol";
import { codeMatchesRef, docsGoverningFile, ticketsForFile, ticketWork } from "../../shared/workContext";
import { backend } from "../backend";
import { docAuditData } from "../docAudit";
import { languageFor } from "../editor/languages";
import { openComparison } from "../editor/Review";
import { FileMark } from "../FileMark";
import { branchText, commit, discard, discardMany, gitFailure, gitRepos, gitStatus, gitVersion, isOwnRepository, refreshGit, showChange, stage, unstage } from "../git";
import { recall, remember } from "../graph/canvas";
import { docs } from "../project";
import { appendNoteToTicket, staleCatalogSummary, ticketAtHand, updateCatalogs, updateManifest } from "../projectDocs";
import { activePath, canonical, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, notify, openFile, state } from "../state";
import {
	buildGitFileTree,
	collectGitTreeFolderKeys,
	commitSubjectMetrics,
	formatRelativeCommitTime,
	parseGitDecorations,
	type GitTreeNode,
} from "./gitTree";
import { chooseFromMenu } from "./RowMenu";
import { IconButton, Row, Rows, type Point } from "./Rows";

const { show: SHOW, open: OPEN, stage: STAGE, unstage: UNSTAGE, discard: DISCARD, trash: TRASH, copyPath: COPY_PATH, copyRelative: COPY_RELATIVE, copyName: COPY_NAME, showInExplorer: SHOW_EXPLORER } = GIT_ACTIONS;

const VIEW_MODE_KEY = "git.viewMode";
const GRAPH_OPEN_KEY = "git.graphOpen";

/** What the next commit is to say. Kept while the panel is away: a message half written is not lost to a look at another panel. */
const [message, setMessage] = createSignal("");
const [busy, setBusy] = createSignal(false);
const [initializing, setInitializing] = createSignal(false);
/** Tree view (compacted folders) vs flat file list, persisted across reloads like VS Code. */
const [treeView, setTreeView] = createSignal(recall(VIEW_MODE_KEY) === "tree");
/** Bottom Graph (recent local commits) accordion open state, persisted across reloads (defaults open). */
const [graphOpen, setGraphOpen] = createSignal(recall(GRAPH_OPEN_KEY) !== "false");
let messageRoot: string | undefined;
let commitDiffReq = 0;

/** Carries tree indentation depth & directory-trail visibility into `FileRow` without altering its props signature. */
const GitTreeDepthContext = createContext<{ depth: () => number; showDir: () => boolean }>({
	depth: () => 0,
	showDir: () => true,
});

/** As many files as a list shows: a folder of thousands that git was never told to ignore must not become thousands of rows. */
const ROWS_SHOWN = 500;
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

/** Selected repository root when multiple workspace folders have separate repos. */
const [selectedRepoRoot, setSelectedRepoRoot] = createSignal<string | null>(null);
/** Filters a file's context menu to read-only actions when the repository/folder is locked. */
function filterReadOnlyGitMenu(entries: RowMenuEntry[]): RowMenuEntry[] {
	const blocked = new Set<string>([STAGE, UNSTAGE, DISCARD, TRASH]);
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
	const currentRepo = createMemo<WorkspaceGitRepo | null>(() => {
		const list = repoList();
		if (!list.length) return null;
		const wanted = selectedRepoRoot();
		if (wanted) {
			const hit = list.find((r) => canonical(r.root) === canonical(wanted));
			if (hit) return hit;
		}
		return list.find((r) => isPrimaryRepo(r)) ?? list.find((r) => r.status) ?? list[0] ?? null;
	});
	const currentRepoRoot = () => currentRepo()?.root ?? state.workspace?.root ?? "";
	const currentStatus = () => {
		const repo = currentRepo();
		return repo ? repo.status : gitStatus();
	};
	const repoReadOnly = () => Boolean(currentRepo()?.readOnly || (currentRepoRoot() && isPathReadOnly(currentRepoRoot())));
	const currentBranchText = () => (currentStatus() ? branchLabel(currentStatus()!) : branchText());
	createEffect(
		() => state.workspace?.root,
		(root) => {
			if (root !== messageRoot) {
				messageRoot = root;
				setMessage("");
				setSelectedRepoRoot(null);
			}
		},
	);
	const staged = () => (currentStatus() ? stagedOf(currentStatus()!) : []);
	const changes = () => (currentStatus() ? unstagedOf(currentStatus()!) : []);
	const conflicts = createMemo(() => changes().filter((f) => f.unstaged === "conflict"));
	const ordinaryChanges = createMemo(() => changes().filter((f) => f.unstaged !== "conflict"));
	const discardableChanges = createMemo(() => ordinaryChanges().filter((f) => !isOwnRepository(f)));
	/** Files staged above the workspace's folder: not listed, and in the commit all the same. */
	const above = () => currentStatus()?.stagedOutside ?? 0;
	const stagedTotal = () => staged().length + above();
	const [driftOpen, setDriftOpen] = createSignal(false);
	const [commitsOpen, setCommitsOpen] = createSignal(false);
	const [commitScope, setCommitScope] = createSignal<"active" | "file">("active");
	const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
	const [expandedCommit, setExpandedCommit] = createSignal<string | null>(null);
	const activeTicketKey = () => state.settings.activeTicket?.trim() || "";
	const fileTicketKey = createMemo(() => {
		const fromFile = ticketsForFile(docs(), activePath(), state.workspace?.root)[0];
		return fromFile || ticketAtHand() || "";
	});
	const displayedCommitTicket = createMemo(() =>
		commitScope() === "file" ? fileTicketKey() || activeTicketKey() : activeTicketKey() || fileTicketKey(),
	);
	const branchMismatch = createMemo(() => detectBranchTicketMismatch(currentStatus()?.branch, activeTicketKey()));
	const runGitCmd = async (id: string) => {
		const { runCommand } = await import("../commands");
		runCommand(id);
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

	const relOf = (path: string) => {
		const rel = relativeTo(currentRepoRoot() || state.workspace?.root, path);
		return rel === path ? baseName(path) : rel;
	};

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
		setCollapsed(allCollapsed() ? new Set<string>() : new Set(keys));
	};

	// Non-blocking pre-commit doc readiness advisory for staged changes:
	// untouched governing docs, drifted #L citations, stale/unstaged companion .plan.md for .plan.json,
	// broken links/anchors/YAML issues in staged .md files, open ticket tasks & questions,
	// newly added .ssl/.sql/.ds files missing from files.csv/database.csv, and stale INDEX.md catalogs.
	const docDrift = createMemo(() => {
		const root = state.workspace?.root;
		const stFiles = staged();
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
		const unstagedByPath = new Map(changes().map((f) => [canonical(f.path), f]));
		const stagedCode = stFiles.filter((f) => CODE_OR_SQL_RE.test(f.path));

		// 1. Untouched governing docs for staged code/SQL files
		const govMap = new Map<string, { file: DocFile; reason: string; unstaged?: GitFile }>();
		for (const cf of stagedCode) {
			for (const g of docsGoverningFile(allDocs, cf.path, root)) {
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
		const filesReg = allDocs.find((d) => d.exists && d.group === "registries" && /^files\.(csv|tsv)$/i.test(d.name));
		const dbReg = allDocs.find((d) => d.exists && d.group === "registries" && /^database\.(csv|tsv)$/i.test(d.name));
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

	const [recentCommits] = createAsyncQuery(
		() => {
			const root = currentRepoRoot();
			const st = currentStatus();
			return root && st && !st.initial ? { root, v: gitVersion() } : null;
		},
		async ({ root }): Promise<GitGraphCommit[]> => backend.gitRecentLog(25, root).catch(() => []),
	);

	const [ticketCommits] = createAsyncQuery(
		() => {
			const root = currentRepoRoot();
			const key = displayedCommitTicket();
			const hasRepo = Boolean(currentStatus());
			return root && key && hasRepo ? { root, key, v: gitVersion() } : null;
		},
		async ({ root, key }) => backend.gitTicketLog(key, 15, root).catch(() => []),
	);
	const problem = () =>
		repoReadOnly()
			? "This workspace folder is read-only"
			: busy()
				? "The commit is being made"
				: commitProblem(currentStatus() ?? null, message());
	const subjectMetrics = createMemo(() => commitSubjectMetrics(message()));
	const folder = (path: string) => {
		const dir = relativeTo(currentRepoRoot() || state.workspace?.root, dirName(path));
		return dir === dirName(path) || !dir ? "" : dir;
	};
	/** Candidate ticket prefixes inferred from staged files first, then active focus / changed files, then active file. */
	const suggestedTickets = createMemo(() => {
		const allDocs = docs();
		const root = state.workspace?.root;
		const keys: string[] = [];
		const add = (k: string) => {
			if (k && !keys.some((x) => x.toLowerCase() === k.toLowerCase())) keys.push(k);
		};
		for (const f of staged()) {
			for (const k of ticketsForFile(allDocs, f.path, root)) add(k);
		}
		if (state.settings.activeTicket?.trim()) add(state.settings.activeTicket.trim());
		if (!keys.length) {
			for (const f of changes()) {
				for (const k of ticketsForFile(allDocs, f.path, root)) add(k);
			}
		}
		if (!keys.length) {
			for (const k of ticketsForFile(allDocs, activePath(), root)) add(k);
			if (!keys.length) add(ticketAtHand());
		}
		return keys.slice(0, 4);
	});
	const messageMentionsKey = (key: string) => {
		const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![A-Za-z0-9_-])${esc}(?![A-Za-z0-9_-])`, "i").test(message());
	};
	const visibleTicketChips = createMemo(() => suggestedTickets().filter((k) => !messageMentionsKey(k)));
	const prependTicketKey = (key: string) => {
		setMessage((cur) => {
			const trimmed = cur.trimStart();
			// Combine cleanly if message already opens with `<KEY[, KEY2]>: ...`
			const m = /^([A-Za-z][A-Za-z0-9_-]*-\d+(?:\s*,\s*[A-Za-z][A-Za-z0-9_-]*-\d+)*):(\s*.*)$/s.exec(trimmed);
			if (m) return `${m[1]}, ${key}:${m[2]}`;
			return `${key}: ${trimmed}`;
		});
	};
	const initRepo = async () => {
		if (initializing()) return;
		if (repoReadOnly()) {
			notify("Cannot initialize a Git repository in a read-only workspace folder.", "error");
			return;
		}
		setInitializing(true);
		try {
			const res = await backend.gitInit(currentRepoRoot() || undefined);
			notify(res.message, res.ok ? "info" : "error");
			await refreshGit();
		} catch (e: any) {
			notify(`Could not initialize repository: ${String(e?.message ?? e)}`, "error");
		} finally {
			setInitializing(false);
		}
	};
	const act = async (action: string | null, file: GitFile) => {
		if (action === OPEN) await openFile(file.path, { keep: true });
		else if (action === SHOW) await showChange(file, false);
		else if (action === STAGE) await stage([file]);
		else if (action === UNSTAGE) await unstage([file], currentRepoRoot() || undefined);
		else if (action === DISCARD || action === TRASH) await discard(file);
		else if (action === COPY_PATH || action === COPY_RELATIVE || action === COPY_NAME) {
			await (await import("../commands")).copyPath(action === COPY_PATH ? "whole" : action === COPY_NAME ? "name" : "relative", file.path);
		} else if (action === SHOW_EXPLORER) {
			(await import("./Explorer")).showInExplorer(file.path);
		}
	};
	const menu = async (file: GitFile, isStaged: boolean, at: Point) => {
		const inWorkspace = Boolean(state.workspace && isInsideWorkspace(file.path));
		const entries = !isStaged && isOwnRepository(file) ? ownRepositoryMenu(inWorkspace) : rowMenuEntries(file, isStaged, inWorkspace);
		const finalEntries = repoReadOnly() || isPathReadOnly(file.path) ? filterReadOnlyGitMenu(entries) : entries;
		const action = await chooseFromMenu(`Actions for ${baseName(file.path)}`, finalEntries, at);
		if (action === SHOW) await showChange(file, isStaged);
		else await act(action, file);
	};
	const make = async () => {
		if (problem()) return notify(`${problem()}.`);
		const submitted = message();
		const root = state.workspace?.root;
		const repoRoot = currentRepoRoot() || undefined;
		setBusy(true);
		let made = false;
		try {
			made = await commit(submitted.trim(), repoRoot);
		} finally {
			setBusy(false);
		}
		if (made && state.workspace?.root === root && message() === submitted) setMessage("");
	};
	const stageAll = async () => {
		const all = changes();
		// A folder with a repository of its own is not one of the files. Given to git in the one command with them,
		// one that has no commit yet made git refuse the lot ("does not have a commit checked out"): nothing was
		// staged. One that has a commit was put into the commit as a pointer to it, unasked.
		const own = all.filter(isOwnRepository);
		const stageable = all.filter((f) => f.unstaged !== "conflict").filter((f) => !isOwnRepository(f));
		const skipped = all.length - stageable.length - own.length;
		if (stageable.length) await stage(stageable);
		if (own.length) {
			notify(
				own.length === 1
					? `Left out ${baseName(own[0]!.path)}: a folder with a git repository of its own is not staged with the files. Stage it from its own row if that is meant.`
					: `Left out ${own.length} folders with git repositories of their own: they are not staged with the files. Stage one from its own row if that is meant.`,
			);
		}
		if (skipped > 0) {
			notify(
				skipped === 1
					? "Skipped 1 conflicted file: resolve merge conflicts before staging it."
					: `Skipped ${skipped} conflicted files: resolve merge conflicts before staging them.`,
			);
		}
	};
	const draftMessage = () => {
		const st = staged();
		if (!st.length) return notify("Stage files first to draft a commit message.");
		const primaryKey = suggestedTickets()[0] || activeTicketKey() || "";
		const ticketDoc = primaryKey
			? docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === primaryKey.toLowerCase())
			: undefined;
		const drafted = draftCommitMessage({
			staged: st,
			root: state.workspace?.root,
			ticketKey: primaryKey || undefined,
			ticketTitle: ticketDoc?.title,
		});
		if (drafted) setMessage(drafted);
	};
	const stageFolderFiles = async (files: readonly GitFile[]) => {
		const stageable = files.filter((f) => f.unstaged !== "conflict" && !isOwnRepository(f));
		if (stageable.length) await stage(stageable);
	};
	type CommitFileEntry = TicketGitCommit["files"][number];
	const openCommitFileDiff = async (commitItem: TicketGitCommit, f: CommitFileEntry) => {
		const root = currentRepoRoot() || state.workspace?.root;
		if (!root) return;
		const req = ++commitDiffReq;
		const stale = () => req !== commitDiffReq || (currentRepoRoot() || state.workspace?.root) !== root;
		const outside = f.inWorkspace === false;
		const repoPath = f.repoPath || (outside ? f.path : undefined);
		let targetPath: string;
		if (outside) {
			targetPath = root;
		} else {
			const full = resolvePath(root, f.path);
			if (!isInside(root, full)) return;
			targetPath = full;
		}
		const displayPath = outside ? (repoPath ?? f.path) : targetPath;
		try {
			const { before, after } = await backend.gitCommitFile(targetPath, commitItem.sha, repoPath);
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
				beforeLabel: before === null ? "(not in parent)" : `${commitItem.shortSha}~1`,
				afterLabel: after === null ? "(deleted)" : commitItem.shortSha,
				language: languageFor(displayPath),
				effect: `${commitItem.shortSha} (${commitItem.subject}) — commit diff for ${f.path}. Nothing here changes the file.`,
			});
		} catch (e: any) {
			if (stale()) return;
			notify(`Could not open commit diff for ${f.path}: ${String(e?.message ?? e)}`, "error");
		}
	};
	const openCommitCurrentFile = (f: CommitFileEntry) => {
		const root = currentRepoRoot() || state.workspace?.root;
		if (!root) return;
		if (f.inWorkspace === false) {
			notify(`${f.path} is outside the open workspace folder.`);
			return;
		}
		const full = resolvePath(root, f.path);
		if (isInside(root, full)) void openFile(full, { keep: true });
	};
	const commitFileMenu = async (commitItem: TicketGitCommit, f: CommitFileEntry, at: Point) => {
		const VIEW_DIFF = "View commit diff";
		const OPEN_CUR = "Open current file";
		const entries = f.inWorkspace === false ? [VIEW_DIFF] : [VIEW_DIFF, OPEN_CUR];
		const action = await chooseFromMenu(baseName(f.path), entries, at);
		if (action === VIEW_DIFF) await openCommitFileDiff(commitItem, f);
		else if (action === OPEN_CUR) openCommitCurrentFile(f);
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
		await appendNoteToTicket(key, md);
	};
	const moreMenuItems = (): MenuItem[] => {
		const ro = repoReadOnly();
		if (!currentStatus()) {
			return [
				{
					label: "Initialize Repository",
					disabled: ro,
					why: ro ? "Read-only workspace folder" : undefined,
					run: () => void initRepo(),
				},
				"separator",
				{ label: "Refresh", run: () => void refreshGit() },
			];
		}
		const prob = problem();
		return [
			{ label: "Commit", keys: "Ctrl+Enter", disabled: Boolean(prob), why: prob || undefined, run: () => void make() },
			{
				label: "Draft Commit Message",
				disabled: ro || !staged().length,
				why: ro ? "Read-only workspace folder" : staged().length ? undefined : "Stage files first to draft a commit message",
				run: draftMessage,
			},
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
				run: () => void discardMany(discardableChanges()),
			},
			"separator",
			{ label: "Switch Branch…", disabled: ro, why: ro ? "Read-only workspace folder" : undefined, run: () => void runGitCmd("git-switch-branch") },
			{ label: "Stash…", disabled: ro, why: ro ? "Read-only workspace folder" : undefined, run: () => void runGitCmd("git-stash") },
			{ label: "Show Line Commit & Ticket (Blame)", run: () => void runGitCmd("git-blame-line") },
			"separator",
			{ label: "View as Tree", checked: treeView(), run: toggleViewMode },
			{ label: "Show Graph", checked: graphOpen(), run: toggleGraphOpen },
		];
	};
	const IndentGuides = (props: { depth: number }) => (
		<Show when={props.depth > 0}>
			<For each={Array.from({ length: props.depth }, (_, i) => i)}>
				{(idx) => <span class="git-guide" style={{ left: `${14 + idx * 14}px` }} aria-hidden="true" />}
			</For>
		</Show>
	);
	const FileRow = (props: { file: GitFile; staged: boolean }) => {
		const treeCtx = useContext(GitTreeDepthContext);
		const kind = () => (props.staged ? props.file.staged : props.file.unstaged)!;
		const name = () => baseName(props.file.path);
		/** Not a file: a folder with a repository of its own, which git here lists as one new name. */
		const own = () => !props.staged && isOwnRepository(props.file);
		const depth = () => treeCtx.depth();
		const showDir = () => treeCtx.showDir();
		return (
			<Row
				class="tree-row git-row"
				role={treeView() ? "treeitem" : "option"}
				level={treeView() ? depth() + 1 : undefined}
				key={`${props.staged ? "staged" : "changed"}:${props.file.path}`}
				style={depth() > 0 ? { "padding-left": `${12 + depth() * 14}px` } : undefined}
				label={name()}
				title={
					own()
						? `${relativeTo(state.workspace?.root, props.file.path)}: a folder with a git repository of its own. git here does not look inside it, and it is not discarded or moved to the trash from this list. The menu key has more.`
						: `${relativeTo(state.workspace?.root, props.file.path)}: ${changeWord(kind())}${props.file.from ? `, was ${relativeTo(state.workspace?.root, props.file.from)}` : ""}. Enter shows the change; the menu key has more.`
				}
				onActivate={() => void showChange(props.file, props.staged)}
				onMenu={(at) => void menu(props.file, props.staged, at)}
			>
				<IndentGuides depth={depth()} />
				<FileMark name={name()} folder={own() ? { open: false } : undefined} />
				<span class={["label", { gone: kind() === "deleted" }]}>
					<span class="git-file-name">{name()}</span>
					<Show when={own()}>
						<span class="git-folder">{OWN_REPOSITORY}</span>
					</Show>
					<Show when={showDir() && folder(props.file.path)}>
						<span class="git-folder">{folder(props.file.path)}</span>
					</Show>
				</span>
				{/* Zero-width-cost hover overlay matching VS Code: Open File, Discard, Stage/Unstage. */}
				<span class="git-acts" onClick={(e) => e.stopPropagation()}>
					<Show when={!own() && kind() !== "deleted"}>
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
						<Show when={!repoReadOnly() && !isPathReadOnly(props.file.path)}>
							<button type="button" tabindex={-1} title={kind() === "untracked" ? "Move to trash…" : "Discard changes…"} aria-label={`${kind() === "untracked" ? "Move to trash" : "Discard the changes to"} ${name()}`} onClick={() => void discard(props.file)}>
								<Icon name="discard" />
							</button>
						</Show>
					</Show>
					<Show when={!repoReadOnly() && !isPathReadOnly(props.file.path)}>
						<button type="button" tabindex={-1} title={props.staged ? "Unstage Changes" : "Stage Changes"} aria-label={`${props.staged ? "Unstage" : "Stage"} ${name()}`} onClick={() => void (props.staged ? unstage([props.file], currentRepoRoot() || undefined) : stage([props.file]))}>
							<Icon name={props.staged ? "remove" : "add"} />
						</button>
					</Show>
				</span>
				<span class={`git-letter ${kind()}`} aria-label={own() ? OWN_REPOSITORY : changeWord(kind())}>
					{changeLetter(kind())}
				</span>
			</Row>
		);
	};
	const GitTreeNodeView = (props: { node: GitTreeNode; staged: boolean; depth: number; isMerge?: boolean }) => (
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
				const folderDiscardable = () => folderNode().files.filter((f) => f.unstaged && f.unstaged !== "conflict" && !isOwnRepository(f));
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
						>
							<IndentGuides depth={props.depth} />
							<Icon name={open() ? "chevron-down" : "chevron-right"} class="twisty" />
							<FileMark name={folderNode().name} folder={{ open: open() }} />
							<span class="label git-folder-title">{folderNode().name}</span>
							<span class="git-acts" onClick={(e) => e.stopPropagation()}>
								<Show when={!repoReadOnly() && !props.staged && !props.isMerge && folderDiscardable().length > 0}>
									<button
										type="button"
										tabindex={-1}
										title={`Discard Changes in ${folderNode().relDir}…`}
										aria-label={`Discard changes in ${folderNode().relDir}`}
										onClick={() => void discardMany(folderDiscardable(), folderNode().relDir)}
									>
										<Icon name="discard" />
									</button>
								</Show>
								<Show when={!repoReadOnly() && !props.isMerge}>
									<button
										type="button"
										tabindex={-1}
										title={props.staged ? `Unstage ${folderNode().relDir}` : `Stage ${folderNode().relDir}`}
										aria-label={`${props.staged ? "Unstage" : "Stage"} changes in ${folderNode().relDir}`}
										onClick={() => void (props.staged ? unstage(folderNode().files, currentRepoRoot() || undefined) : stageFolderFiles(folderNode().files))}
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
	return (
		<div class="panel-body" data-panel="git">
			<div class="panel-title">
				<span>Source control</span>
				<div class="git-title-actions">
					<Show when={currentStatus()}>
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
				<div class="git-repos-list" role="region" aria-label="Workspace repositories">
					<div class="git-repos-head">Repositories ({repoList().length})</div>
					<For each={repoList()}>
						{(repo) => {
							const active = () => canonical(currentRepoRoot()) === canonical(repo.root);
							const count = () => repo.status?.files.length ?? 0;
							return (
								<button
									type="button"
									class={["git-repo-hdr", { active: active(), readonly: Boolean(repo.readOnly) }]}
									aria-pressed={active() ? "true" : "false"}
									title={`${repo.name} — ${repo.root}${repo.readOnly ? " (Read-only)" : ""}`}
									onClick={() => setSelectedRepoRoot(repo.root)}
								>
									<Icon name="repo" />
									<span class="git-repo-name">{repo.name}</span>
									<Show when={isPrimaryRepo(repo)}>
										<span class="ws-badge ws-badge-primary">Primary</span>
									</Show>
									<Show when={repo.readOnly}>
										<span class="ws-badge ws-badge-ro" title="Read-only repository">
											<Icon name="lock" />
										</span>
									</Show>
									<span class="git-repo-branch">
										{repo.status ? branchLabel(repo.status) : "no git"}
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
			<Show when={repoReadOnly()}>
				<div class="panel-ro-banner" role="status">
					<Icon name="lock" />
					<span>Read-only folder — diffs, log, and blame remain viewable; staging, discarding, and commits are disabled.</span>
				</div>
			</Show>
			<Show when={gitFailure()}>
				<p class="hint warn" role="alert">
					git could not be asked: {gitFailure()}
				</p>
			</Show>
			<Show when={currentStatus() === undefined && !gitFailure()}>
				<p class="hint" role="status">
					Asking git…
				</p>
			</Show>
			{/* What changed after a step, for whoever cannot see the lists move. */}
			<p class="visually-hidden" role="status">
				{currentStatus() ? `${staged().length} staged, ${changes().length} not staged` : ""}
			</p>
			<Show when={currentStatus() === null}>
				<div class="git-empty-repo">
					<p class="hint">
						{multiRepo() && currentRepo()
							? `${currentRepo()!.name} doesn't have a Git repository.`
							: "The folder currently open doesn't have a Git repository."}{" "}
						Initialize a local repository to track changes, stage files, and commit directly from SSL Studio.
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
			<Show when={currentStatus()}>
				<div class="git-repo-bar">
					<button
						type="button"
						class="git-branch-btn"
						disabled={repoReadOnly()}
						title={
							repoReadOnly()
								? `Branch ${currentBranchText()} (read-only folder — branch switching disabled)`
								: currentStatus()!.upstream
									? `Branch ${currentBranchText()} (follows ${currentStatus()!.upstream}). Click to switch local branch. Remote fetch/pull/push stays in git itself (ADR 0022).`
									: `Branch ${currentBranchText()}. Click to switch local branch.`
						}
						onClick={() => !repoReadOnly() && void runGitCmd("git-switch-branch")}
					>
						<Icon name="git-branch" />
						<span class="git-branch-name">{currentBranchText()}</span>
						<Show when={currentStatus()!.initial}>
							<span class="git-branch-note">initial</span>
						</Show>
					</button>
					<div class="git-repo-acts">
						<Show when={!repoReadOnly()}>
							<IconButton label="Git stash" title="Stash changes / pop stash…" icon="layers" onClick={() => void runGitCmd("git-stash")} />
						</Show>
						<IconButton label="Line blame" title="Show Git commit & ticket for the current line" icon="eye" onClick={() => void runGitCmd("git-blame-line")} />
					</div>
				</div>
				<Show when={branchMismatch()}>
					{(mismatch) => (
						<div class="git-branch-mismatch" role="status" aria-label="Branch and active ticket mismatch">
							<div class="git-branch-mismatch-msg">
								<Icon name="warning" />
								<span>
									Branch is <strong>{mismatch().branchTicket}</strong>, active ticket is <strong>{mismatch().activeTicket}</strong>.
								</span>
							</div>
							<div class="git-branch-mismatch-acts">
								<button type="button" class="link" onClick={() => void runGitCmd("git-switch-branch")}>
									Switch branch…
								</button>
								<button type="button" class="link" onClick={() => void runGitCmd("git-stash")}>
									Stash…
								</button>
							</div>
						</div>
					)}
				</Show>
				<Show when={docDrift().total > 0}>
					<div class="git-drift" role="region" aria-label="Documentation drift advisory">
						<button
							type="button"
							class="git-drift-toggle"
							aria-expanded={driftOpen() ? "true" : "false"}
							title="Non-blocking pre-commit checklist: governing docs, open ticket tasks/questions, plan specs, staged Markdown issues, registries, citations, and catalogs"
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
									<p class="git-drift-sub">Untouched governing docs</p>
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
														<Show when={!repoReadOnly() && item.unstaged}>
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
														<Show when={!repoReadOnly() && item.unstaged}>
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
										<Show when={docDrift().hasFilesReg && !isPrimaryReadOnly()}>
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
								<Show when={docDrift().staleCatalogCount > 0 && !isPrimaryReadOnly()}>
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
				<form class="git-commit" onSubmit={(e) => (e.preventDefault(), void make())}>
					<Show when={!repoReadOnly() && visibleTicketChips().length > 0}>
						<div class="git-ticket-chips">
							<For each={visibleTicketChips()}>
								{(key) => (
									<button
										type="button"
										class="git-ticket-chip"
										title={`Add ${key} to commit message prefix`}
										onClick={() => prependTicketKey(key)}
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
								placeholder={
									repoReadOnly()
										? "Read-only folder (commits disabled)"
										: `Message (Ctrl+Enter to commit on "${currentStatus()!.branch || "HEAD"}")`
								}
								rows={2}
								spellcheck="true"
								readonly={repoReadOnly()}
								value={message()}
								onInput={(e) => !repoReadOnly() && setMessage(e.currentTarget.value)}
								onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), void make())}
							/>
							<button
								type="button"
								class="git-draft-btn"
								aria-label="Draft commit message"
								aria-disabled={repoReadOnly() || !staged().length ? "true" : undefined}
								title={repoReadOnly() ? "Read-only folder" : staged().length ? "Draft commit message from staged files and active ticket" : "Stage files first to draft a commit message"}
								onClick={() => !repoReadOnly() && draftMessage()}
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
						aria-disabled={problem() ? "true" : undefined}
						title={problem() || `Commit the ${stagedTotal()} staged ${stagedTotal() === 1 ? "file" : "files"} (Ctrl+Enter)`}
					>
						<Icon name="check" />
						<span>{busy() ? "Committing…" : stagedTotal() > 0 ? `Commit (${stagedTotal()})` : "Commit"}</span>
					</button>
				</form>
				<Show when={above()}>
					<p class="hint warn git-above-note" role="status">
						{above()} more staged {above() === 1 ? "file is" : "files are"} above this folder in the repository, and not listed here. A commit takes {above() === 1 ? "it" : "them"} too.
					</p>
				</Show>
				<div class="git-changes-body">
					<Show when={!currentStatus()!.files.length}>
						<p class="hint git-clean-hint">No changes detected.</p>
					</Show>
					<Show when={currentStatus()!.files.length}>
						<Rows label="Changed files" role={treeView() ? "tree" : "group"} class="tree git-changes-tree">
							<Show when={conflicts().length > 0}>
								<SectionHeader foldKey="sec:merge" title="Merge Changes" count={conflicts().length} tone="merge" />
								<Show when={!isCollapsed("sec:merge")}>
									<Show
										when={treeView()}
										fallback={<For each={conflicts().slice(0, ROWS_SHOWN)}>{(file) => <FileRow file={file} staged={false} />}</For>}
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
										fallback={<For each={staged().slice(0, ROWS_SHOWN)}>{(file) => <FileRow file={file} staged={true} />}</For>}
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
														onClick={() => void discardMany(discardableChanges())}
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
										fallback={<For each={ordinaryChanges().slice(0, ROWS_SHOWN)}>{(file) => <FileRow file={file} staged={false} />}</For>}
									>
										<For each={changesTree()} keyed={(node) => node.key}>
											{(node) => <GitTreeNodeView node={node()} staged={false} depth={0} />}
										</For>
									</Show>
									<More count={ordinaryChanges().length - ROWS_SHOWN} />
								</Show>
							</Show>
						</Rows>
					</Show>
				</div>
				<section class={["git-accordion git-graph", { open: graphOpen(), tall: !currentStatus()!.files.length }]} aria-label="Commit graph">
					<div class="git-accordion-head">
						<button
							type="button"
							class="git-accordion-toggle"
							aria-expanded={graphOpen() ? "true" : "false"}
							onClick={toggleGraphOpen}
						>
							<Icon name={graphOpen() ? "chevron-down" : "chevron-right"} class="twisty" />
							<span class="git-accordion-title">Graph</span>
							<Show when={!currentStatus()!.initial && !recentCommits.loading && (recentCommits()?.length ?? 0) > 0}>
								<span class="git-count-pill">{recentCommits()!.length}</span>
							</Show>
						</button>
					</div>
					<Show when={graphOpen()}>
						<div class="git-accordion-body">
							<Show
								when={!currentStatus()!.initial && !recentCommits.loading && (recentCommits()?.length ?? 0) > 0}
								fallback={
									<p class="hint git-graph-empty">
										{currentStatus()!.initial
											? "No commits yet on this branch."
											: recentCommits.loading
												? "Loading commit history…"
												: "No local commits found."}
									</p>
								}
							>
								<ul class="git-graph-list">
									<For each={recentCommits()}>
										{(c, idx) => {
											const isHead = () => idx() === 0;
											const isMerge = () => c.parents.length > 1;
											const badges = () => parseGitDecorations(c.refs.join(", "));
											const expanded = () => expandedCommit() === c.sha;
											return (
												<li class={["git-graph-item", { expanded: expanded(), head: isHead() }]}>
													<button
														type="button"
														class="git-graph-row"
														aria-expanded={expanded() ? "true" : "false"}
														title={`${c.shortSha} · ${c.author} · ${new Date(c.time).toLocaleString()}\n${c.subject}${c.files.length ? `\n${c.files.length} changed ${c.files.length === 1 ? "file" : "files"} (click to inspect)` : ""}`}
														onClick={() => setExpandedCommit(expanded() ? null : c.sha)}
													>
														<span class="git-graph-rail" aria-hidden="true">
															<span class={["git-graph-line top", { hide: idx() === 0 }]} />
															<span class={["git-graph-node", { head: isHead(), merge: isMerge() }]} />
															<span class={["git-graph-line bottom", { hide: idx() === (recentCommits()?.length ?? 1) - 1 }]} />
														</span>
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
																		<For each={badges().slice(0, 3)}>
																			{(b) => <span class={`git-ref-badge ${b.kind}`}>{b.label}</span>}
																		</For>
																	</span>
																</Show>
															</span>
														</span>
													</button>
													<Show when={expanded() && c.files.length > 0}>
														<ul class="git-commit-files git-graph-files">
															<For each={c.files.slice(0, 12)}>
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
																			>
																				<span class={`git-letter ${stClass}`}>{f.status[0] ?? "M"}</span>
																				<span class="label">{f.path}</span>
																			</button>
																		</li>
																	);
																}}
															</For>
															<Show when={c.files.length > 12}>
																<li class="meta">… and {c.files.length - 12} more</li>
															</Show>
														</ul>
													</Show>
												</li>
											);
										}}
									</For>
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
																<For each={c.files.slice(0, 8)}>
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
																<Show when={c.files.length > 8}>
																	<li class="meta">… and {c.files.length - 8} more</li>
																</Show>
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
