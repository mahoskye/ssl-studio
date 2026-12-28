// Source control: what git says has changed in the workspace, kept up to
// date, and the steps of making a commit. Everything is asked of the
// backend, which asks the user's own git (src/bun/git.ts). Only a fetch, a
// pull or a push leaves this machine, and only when the user asks for one.
import { OS } from "../shared/osWords";
import { createEffect, createMemo, createSignal, onSettled, snapshot } from "solid-js";
import type { Side } from "../shared/conflicts";
import { branchLabel, changeWord, conflictSaid, GIT_ACTIONS, hasConflictMarks, namesSaid, stagedOf, type GitFile, type GitStatus } from "../shared/gitStatus";
import type { GitRemoteResult, RemoteOptions, RemoteStep } from "../shared/gitRemote";
import { baseName, isInside } from "../shared/paths";
import { changeAt, chosenOf, partsBetween, sameLines, type PartChange } from "../shared/stageParts";
import type { BackendEvents, WorkspaceGitRepo } from "../shared/protocol";
import { backend, inApp, on } from "./backend";
import { choose, quickPick } from "./dialogs";
import { currentReviewSync, followComparison, openReview, partStep, type Compared } from "./editor/Review";
import { languageFor } from "./editor/languages";
import { activePath, canonical, changingOnDisk, conflictsUnsaved, documents, fileChangedOnDisk, fileRemoved, historyChanged, isInsideWorkspace, isPathReadOnly, isUntitled, log, mention, notify, onWorkspaceFullReset, openFile, revert, save, setConflictedPaths, setState, state, workspaceKey } from "./state";

/** True when OS trash is available (desktop app host; browser host cannot move files to trash). */
export const canTrashInHost = (): boolean => inApp || snapshot(state).info?.host === "app";

/** What git says for the Primary folder: null outside a repository (or with no git), undefined before it was first asked. */
const [status, setStatus] = createSignal<GitStatus | null | undefined>(undefined);
/** Per-repository statuses across all workspace folders (deduplicated by git top-level). */
const [repos, setRepos] = createSignal<WorkspaceGitRepo[] | undefined>(undefined);
/** Why git could not be asked, when it could not. */
const [failure, setFailure] = createSignal("");
/** Counts up whenever what git has of the files may have changed: the marks in the editors' margins are read again. */
const [gitVersion, setGitVersion] = createSignal(0);
/** The step over the network a repository is at, by its root: its button says so until git has answered. */
const [remoteSteps, setRemoteSteps] = createSignal<Record<string, RemoteStep>>({});
export const remoteStepOf = (repoRoot: string): RemoteStep | undefined => remoteSteps()[canonical(repoRoot)];
export { failure as gitFailure, repos as gitRepos, gitVersion, status as gitStatus };

let asking = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let statusRoot: string | undefined;
/** `state.treeVersion` value bumped by `discard()` right before its direct `refreshGit()` call, so the deferred effect does not trigger a duplicate status poll. */
let suppressedTreeVersion = -1;
/** Bumped on every full workspace reset so same-key resets re-poll git and abort in-flight async continuations. */
const [resetNonce, setResetNonce] = createSignal(0);
let resetEpoch = 0;

/** Workspace identity including key, Primary root, folder paths, and full-reset epoch (stable across live readOnly toggles). */
export function gitWorkspaceIdentity(): string {
	const ws = snapshot(state).workspace;
	if (!ws) return "";
	const key = workspaceKey(ws) ?? "";
	const roots = (ws.folders ?? []).map((f) => canonical(f.path)).join("\0");
	return `${resetEpoch}\x1f${key}\x1f${canonical(ws.root)}\x1f${roots}`;
}

function resetGitWorkspaceState() {
	resetEpoch += 1;
	asking += 1;
	showingChange += 1;
	clearTimeout(timer);
	timer = undefined;
	statusRoot = undefined;
	suppressedTreeVersion = -1;
	setFailure("");
	setStatus(undefined);
	setRepos(undefined);
	setRemoteSteps({});
	setResetNonce((n) => n + 1);
}
onWorkspaceFullReset(resetGitWorkspaceState);

type GitChangeKind = NonNullable<GitFile["unstaged"] | GitFile["staged"]>;
const reposKindCache = new WeakMap<WorkspaceGitRepo[], Map<string, GitChangeKind>>();

/** Builds/caches a canonical-path -> git-change Map across all workspace repos so Explorer rows look up status in O(1). */
export function gitKindMapForAll(): Map<string, GitChangeKind> {
	const list = repos();
	if (list && list.length) {
		let map = reposKindCache.get(list);
		if (!map) {
			map = new Map();
			for (const repo of list) {
				if (!repo.status) continue;
				for (const f of repo.status.files) {
					const key = canonical(f.path);
					if (map.has(key)) continue;
					const kind = f.unstaged ?? f.staged ?? null;
					if (kind) map.set(key, kind);
				}
			}
			reposKindCache.set(list, map);
		}
		return map;
	}
	const st = status();
	if (!st) return new Map();
	const map = new Map<string, GitChangeKind>();
	for (const f of st.files) {
		const key = canonical(f.path);
		if (map.has(key)) continue;
		const kind = f.unstaged ?? f.staged ?? null;
		if (kind) map.set(key, kind);
	}
	return map;
}

/** Finds the workspace git repository that owns `path` (longest matching folder root wins). */
export const repoForPath = (path: string | null | undefined): WorkspaceGitRepo | null => repoAmong(repos(), path);

function repoAmong(list: readonly WorkspaceGitRepo[] | undefined, path: string | null | undefined): WorkspaceGitRepo | null {
	if (!path) return null;
	if (!list?.length) return null;
	let best: WorkspaceGitRepo | null = null;
	let bestLen = -1;
	for (const repo of list) {
		const roots = repo.folderRoots?.length ? repo.folderRoots : [repo.root];
		for (const r of roots) {
			if (isInside(r, path) && r.length > bestLen) {
				best = repo;
				bestLen = r.length;
			}
		}
	}
	return best;
}

/** Asks git again, now. Answers that come back out of order are dropped. */
export async function refreshGit(): Promise<void> {
	clearTimeout(timer);
	const mine = ++asking;
	const ws = snapshot(state).workspace;
	const wsRoot = ws?.root;
	const root = ws ? workspaceKey(ws) || ws.root : undefined;
	const startId = gitWorkspaceIdentity();
	if (!wsRoot || !root) {
		statusRoot = undefined;
		setFailure("");
		setStatus(undefined);
		setRepos(undefined);
		setConflictedPaths((conflicts = []));
		return;
	}
	if (statusRoot !== root) {
		setStatus(undefined);
		setRepos(undefined);
		setFailure("");
	}
	try {
		const multiFolder = (ws.folders?.length ?? 0) > 1;
		let primaryStatus: GitStatus | null;
		let nextRepos: WorkspaceGitRepo[];
		let repoErrors: string[] = [];
		if (multiFolder) {
			const rawRepos = await backend.gitRepos();
			if (mine !== asking || gitWorkspaceIdentity() !== startId) return;
			const primaryCanon = canonical(wsRoot);
			const primaryEntry = rawRepos.find(
				(r) => canonical(r.root) === primaryCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === primaryCanon)),
			);
			primaryStatus = primaryEntry ? primaryEntry.status : null;
			nextRepos = rawRepos;
			repoErrors = rawRepos.filter((r) => Boolean(r.error)).map((r) => `${r.name}: ${r.error}`);
		} else {
			const next = await backend.gitStatus();
			primaryStatus = next;
			if (mine !== asking || gitWorkspaceIdentity() !== startId) return;
			const primary = ws.folders?.find((f) => f.primary) ?? ws.folders?.[0];
			nextRepos = [{ root: wsRoot, name: ws.name, folderRoots: [wsRoot], readOnly: Boolean(primary && isPathReadOnly(primary.path, ws)), status: next }];
		}
		const firstForRoot = statusRoot !== root;
		statusRoot = root;
		if (repoErrors.length) {
			const joined = repoErrors.join("; ");
			setFailure(joined);
			log(`git status failed: ${joined}`, "git", "error");
		} else {
			setFailure("");
		}
		setStatus(primaryStatus);
		setRepos(nextRepos);
		answered = nextRepos;
		conflicts = [
			...nextRepos.flatMap((repo) => repo.status?.files ?? []).filter((file) => file.unstaged === "conflict" && !file.settled).map((file) => canonical(file.path)),
			// What git could not say this time, over a lock file for one, is as it said last: a page is not turned over that.
			...conflicts.filter((path) => repoAmong(nextRepos, path)?.error),
		];
		setConflictedPaths(conflicts);
		if (firstForRoot && primaryStatus) {
			log(`Repository ready on ${branchLabel(primaryStatus)} (${primaryStatus.files.length} changed ${primaryStatus.files.length === 1 ? "file" : "files"}).`, "git", "info");
		}
	} catch (e: any) {
		if (mine !== asking || gitWorkspaceIdentity() !== startId) return;
		if (statusRoot !== root) setStatus(undefined);
		if (statusRoot !== root) setRepos(undefined);
		const msg = String(e?.message ?? e);
		setFailure(msg);
		log(`git status failed: ${msg}`, "git", "error");
	}
	setGitVersion((v) => v + 1);
	void followComparison();
}

/** What git answered last, there at once: the signals above say it only when the next drawing begins. */
let answered: readonly WorkspaceGitRepo[] = [];
/** The files in conflict that are not settled yet, as git last said of each repository. */
let conflicts: string[] = [];
/** What git answered last of one file; undefined where it lists none of that name. */
const listedNow = (path: string): GitFile | undefined => repoAmong(answered, path)?.status?.files.find((each) => canonical(each.path) === canonical(path));

/** Asks git again soon: a run of saves or file changes is one question. */
export function refreshGitSoon() {
	clearTimeout(timer);
	timer = setTimeout(() => void refreshGit(), 400);
}

/** Handles a peer browser tab's Git mutation event: reconciles open tabs/history on disk changes and refreshes Git status & gutter marks (C3-3). */
export async function handlePeerGitChanged(payload: BackendEvents["gitChanged"]): Promise<void> {
	const startId = gitWorkspaceIdentity();
	if (!startId) return;
	// After what the app did itself this comes too: with what it asks then it is one question.
	if (payload.outside) return refreshGitSoon();
	if (payload.diskChanged) {
		if (payload.path) {
			historyChanged.fire(canonical(payload.path));
		} else {
			await reconcileOpenTabsForRepo(payload.repoRoot);
			if (gitWorkspaceIdentity() !== startId) return;
			bumpTreeWithoutDoubleGitPoll();
		}
	}
	await refreshGit();
}

/** Keeps the status in step with the workspace: when a folder opens, when files change, and when the window is come back to. Called once, from the window. */
export function useGit() {
	const root = createMemo(() => [workspaceKey(state.workspace) || undefined, resetNonce()] as const);
	createEffect(root, () => {
		statusRoot = undefined;
		setStatus(undefined);
		setRepos(undefined);
		setFailure("");
		void refreshGit();
	});
	// Refresh multi-repo list whenever workspace folders or read-only/primary flags change without resetting Primary root.
	const foldersSig = createMemo(() =>
		(state.workspace?.folders ?? []).map((f) => `${f.path}|${f.name}|${f.primary ? 1 : 0}|${f.readOnly ? 1 : 0}`).join("\n"),
	);
	createEffect(
		foldersSig,
		() => {
			if (snapshot(state).workspace) void refreshGit();
		},
		{ defer: true },
	);
	// What was typed into a file in conflict is saved or given up: it may have its view back. Not at once, as somebody who
	// saves in the middle of a line types on.
	createEffect(conflictsUnsaved, () => refreshGitSoon(), { defer: true });
	// A save, a new file, a rename, a change on disk: each moves the tree's version.
	createEffect(
		() => state.treeVersion,
		(version) => {
			if (version === suppressedTreeVersion) {
				suppressedTreeVersion = -1;
				return;
			}
			refreshGitSoon();
		},
		{ defer: true },
	);
	// A commit made in a terminal is told of as `gitChanged`; where git's files cannot be watched, coming back to the
	// window asks again. Peer browser-tab Git mutations arrive immediately via `gitChanged` (C3-3).
	onSettled(() => {
		const focused = () => snapshot(state).workspace && refreshGitSoon();
		const offPeerGit = on("gitChanged", (payload) => {
			void handlePeerGitChanged(payload);
		});
		window.addEventListener("focus", focused);
		return () => {
			offPeerGit();
			suppressedTreeVersion = -1;
			clearTimeout(timer);
			window.removeEventListener("focus", focused);
		};
	});
}

/**
 * Whether an entry of the list is no file but a folder with a git repository of its own, as the backend marks it
 * (src/bun/git.ts, `status`): git here does not look into it, and lists it as one new name. It is shown as what
 * it is, and is not let go from here: as one new file, "Move to trash" took the whole folder and its history.
 */
export const isOwnRepository = (file: GitFile): boolean => file.repository === true;

/** What is said of such a folder where a file's step was asked of it. */
const ownRepositoryNote = (file: GitFile, asked: string) =>
	`${baseName(file.path)} is a folder with a git repository of its own: git here does not look inside it. ${asked} Open that folder to work with what is in it.`;

export const branchText = () => {
	const activeRepo = repoForPath(activePath());
	if (activeRepo?.status) return branchLabel(activeRepo.status);
	if (status()) return branchLabel(status()!);
	const firstWithRepo = repos()?.find((r) => r.status);
	return firstWithRepo?.status ? branchLabel(firstWithRepo.status) : "";
};
export const changedCount = () => {
	const list = repos();
	if (list && list.length > 0) {
		return list.reduce((sum, r) => sum + (r.status?.files.length ?? 0), 0);
	}
	return status()?.files.length ?? 0;
};

const failed = (what: string) => (e: any) => notify(`${what}: ${String(e?.message ?? e)}`, "error");

const isFileOrRepoReadOnly = (path: string): boolean => {
	const repo = repoForPath(path);
	return Boolean(isPathReadOnly(path) || repo?.readOnly || repo?.folderRoots?.some((fr) => isPathReadOnly(fr)));
};

/** Puts files in the staging area. False where git did not take them, which is said. */
export async function stage(files: GitFile[]): Promise<boolean> {
	if (!files.length) return true;
	if (files.some((f) => isFileOrRepoReadOnly(f.path))) {
		notify("Cannot stage files in a read-only workspace folder.", "error");
		return false;
	}
	const startId = gitWorkspaceIdentity();
	return backend.gitStage(files.map((file) => file.path)).then(
		async () => {
			if (!startId || gitWorkspaceIdentity() !== startId) return false;
			await refreshGit();
			if (gitWorkspaceIdentity() !== startId) return false;
			// git stages what is on disk: edits that are only in the editor are not in it, and that is said.
			const curDirty = snapshot(state).dirty;
			const unsaved = files.filter((file) => curDirty[canonical(file.path)]);
			if (unsaved.length) notify(`${unsaved.length === 1 ? `${baseName(unsaved[0]!.path)} has` : `${unsaved.length} of these files have`} unsaved changes: what is staged is what is saved.`);
			return true;
		},
		(e) => {
			if (startId && gitWorkspaceIdentity() === startId) failed("Not staged")(e);
			return false;
		},
	);
}

/** Paths to pass to `gitUnstage`, including rename origins (`file.from`) so staged renames unstage cleanly. */
export function unstagePaths(files: readonly GitFile[], root?: string | null): string[] {
	const paths: string[] = [];
	const seen = new Set<string>();
	const add = (p: string) => {
		if (!p || seen.has(p)) return;
		seen.add(p);
		paths.push(p);
	};
	for (const file of files) {
		add(file.path);
		if (file.from && (!root || isInside(root, file.from))) add(file.from);
	}
	return paths;
}

export async function unstage(files: GitFile[], repoRoot?: string): Promise<void> {
	if (files.some((f) => isFileOrRepoReadOnly(f.path))) {
		notify("Cannot unstage files in a read-only workspace folder.", "error");
		return;
	}
	const startId = gitWorkspaceIdentity();
	const paths = unstagePaths(files, repoRoot ?? snapshot(state).workspace?.root);
	if (!paths.length) return;
	await backend.gitUnstage(paths).then(
		async () => {
			if (!startId || gitWorkspaceIdentity() !== startId) return;
			await refreshGit();
		},
		(e) => {
			if (!startId || gitWorkspaceIdentity() !== startId) return;
			failed("Not unstaged")(e);
		},
	);
}

/** What git says of the repository at `repoRoot`, or of the first folder's. */
export function repoStatusFor(repoRoot?: string): GitStatus | null {
	const hit = repoAt(repoRoot);
	return (hit ? hit.status : status()) ?? null;
}

/** The repository of a folder that is open, the project's own where none is said. */
export function repoAt(repoRoot?: string) {
	const key = canonical(repoRoot ?? snapshot(state).workspace?.root ?? "");
	return repos()?.find((r) => canonical(r.root) === key || Boolean(r.folderRoots?.some((fr) => canonical(fr) === key)));
}

/**
 * Asks about files whose changes are not saved, since a commit takes what is on disk: said of nothing, the last edit
 * was not in the commit that was made for it. With something staged only the staged ones count, and what is saved of
 * them is staged as well. Says whether to go on.
 */
export async function savedForCommit(repoRoot?: string): Promise<boolean> {
	const startId = gitWorkspaceIdentity();
	// What was changed after the merge had staged it is asked about, also where that was a moment ago.
	if (repoStatusFor(repoRoot)?.merging !== undefined) await refreshGit();
	if (gitWorkspaceIdentity() !== startId) return false;
	const now = repoStatusFor(repoRoot);
	if (!now) return true;
	const roots = repoRootsFor(repoRoot);
	const inConflict = now.files.filter((file) => file.unstaged === "conflict");
	const settled = inConflict.filter((file) => {
		const open = documents.get(canonical(file.path));
		return open && file.twoTexts ? !hasConflictMarks(open.model.getValue()) : file.settled;
	});
	// With a conflict left there is no commit, whatever is saved: that is said, and nothing asked before it.
	if (settled.length < inConflict.length) return true;
	// One that has none of git's marks left in the editor is part of the merge like a staged one.
	const staged = new Set([...stagedOf(now), ...settled].map((file) => canonical(file.path)));
	const { dirty } = snapshot(state);
	const unsaved = [...documents.keys()].filter((p) => dirty[p] && !isUntitled(p) && roots.some((r) => isInside(r, p)) && (!staged.size || staged.has(canonical(p))));
	if (!unsaved.length) return true;
	const SAVE = "Save and commit";
	const WITHOUT = "Commit what is saved";
	const answer = await choose(`${namesSaid(unsaved)} ${unsaved.length === 1 ? "has" : "have"} changes that are not saved.`, [SAVE, WITHOUT]);
	if (!startId || gitWorkspaceIdentity() !== startId) return false;
	if (answer !== SAVE) return answer === WITHOUT;
	for (const path of unsaved) if (!(await save(path)) || gitWorkspaceIdentity() !== startId) return false;
	try {
		if (staged.size) await backend.gitStage(unsaved);
	} catch (e) {
		failed("Not staged")(e);
		return false;
	}
	await refreshGit();
	return gitWorkspaceIdentity() === startId;
}

/** What git has of a file that is in conflict and holds no marks to settle it by; undefined for any other. */
export const conflictWithoutMarks = (path: string): GitFile | undefined => repoForPath(path)?.status?.files.find((file) => file.unstaged === "conflict" && !file.twoTexts && !isOwnRepository(file) && canonical(file.path) === canonical(path));

/** Whether git has the file as one in conflict that is not staged yet. */
export const isInConflict = (path: string): boolean => Boolean(repoForPath(path)?.status?.files.some((file) => file.unstaged === "conflict" && canonical(file.path) === canonical(path)));

/**
 * Opens a file in conflict where the first of git's marks is, ready to be settled. One that git put no marks in (a
 * spreadsheet, a file one side removed) has nothing in it that says so. The page of one that is no text says it and
 * offers both sides (FileView); of any other the question is which side it is to be.
 */
export async function openConflict(path: string): Promise<void> {
	const file = repoForPath(path)?.status?.files.find((each) => each.unstaged === "conflict" && canonical(each.path) === canonical(path));
	if (file && !file.twoTexts && !isOwnRepository(file)) {
		const startId = gitWorkspaceIdentity();
		const inFolder = await backend.read(path).catch(() => null);
		if (gitWorkspaceIdentity() !== startId) return;
		return inFolder?.binary ? void (await openFile(path, { keep: true })) : chooseSide(file);
	}
	const open = documents.get(canonical(path));
	const text = open && !open.binary && !open.model.isDisposed() ? open.model.getValue() : await backend.read(path).then((file) => (file.binary ? "" : file.text), () => "");
	const line = text.split(/\r?\n/).findIndex((each) => /^<{7}(?: |$)/.test(each)) + 1;
	await openFile(path, { keep: true, ...(line ? { reveal: { line } } : {}) });
}

/** Asks which side a file is to be, where git could not put the two together. */
async function chooseSide(file: GitFile): Promise<void> {
	const startId = gitWorkspaceIdentity();
	const OPEN = "Open the file";
	const picked = await quickPick<string>({
		title: baseName(file.path),
		placeholder: conflictSaid(file),
		items: [
			{ label: GIT_ACTIONS.acceptCurrent, value: GIT_ACTIONS.acceptCurrent, description: file.gone === "here" || file.gone === "both" ? "Leave it removed" : "Keep the file as it is here", icon: "check" as const },
			{ label: GIT_ACTIONS.acceptIncoming, value: GIT_ACTIONS.acceptIncoming, description: file.gone === "there" ? "Remove it here too" : "Take the file as it comes in", icon: "git-merge" as const },
			// What the other side changed in it is what decides whether it may stay removed.
			...(file.gone === "there" ? [] : [{ label: GIT_ACTIONS.incomingChanges, value: GIT_ACTIONS.incomingChanges, description: "Nothing is settled by that", icon: "diff" as const }]),
			...(file.gone === "here" ? [] : [{ label: GIT_ACTIONS.currentChanges, value: GIT_ACTIONS.currentChanges, description: "Nothing is settled by that", icon: "diff" as const }]),
			{ label: OPEN, value: OPEN, description: "Settle it by hand, then stage it", icon: "go-to-file" as const },
		].slice(0, file.gone === "both" ? 1 : undefined),
	});
	if (!picked || gitWorkspaceIdentity() !== startId) return;
	if (picked === OPEN) return void (await openFile(file.path, { keep: true }));
	if (picked === GIT_ACTIONS.incomingChanges || picked === GIT_ACTIONS.currentChanges) return showSide(file, picked === GIT_ACTIONS.currentChanges ? "current" : "incoming");
	await takeSide(file, picked === GIT_ACTIONS.acceptCurrent ? "current" : "incoming");
}

/** What one side of a conflict changed in the text git compares both with, to be read beside the marks. Nothing here changes the file. */
export async function showSide(file: GitFile, side: "current" | "incoming"): Promise<void> {
	const startId = gitWorkspaceIdentity();
	const name = baseName(file.path);
	const [before, after] = await Promise.all([backend.gitBase(file.path, "before"), backend.gitBase(file.path, side === "current" ? "here" : "there")]).catch(() => [null, null] as const);
	if (gitWorkspaceIdentity() !== startId) return;
	if (after === null) return notify(`${name} is not text in git, or not in conflict any more: there is nothing of it to compare.`);
	await openReview({
		title: `${name}: ${side} changes`,
		path: file.path,
		original: before ?? "",
		proposed: after,
		language: languageFor(file.path),
		compare: { left: before === null ? "Not there under this name" : "What both sides began with", right: side === "current" ? "Current" : "Incoming" },
		opensFile: true,
		replaceable: true,
		onAccept: () => {},
	});
}

/** Settles a file with one side of it, whole, and goes on to the next one in conflict. */
export async function takeSide(file: GitFile, side: "current" | "incoming"): Promise<void> {
	const startId = gitWorkspaceIdentity();
	const isStale = () => !startId || gitWorkspaceIdentity() !== startId;
	if (isFileOrRepoReadOnly(file.path)) return notify("Cannot settle a conflict in a read-only workspace folder.", "error");
	if (documents.get(canonical(file.path)) && snapshot(state).dirty[canonical(file.path)]) {
		const TAKE = "Take it";
		if ((await choose(`${baseName(file.path)} has changes that are not saved. They go when one side is taken whole.`, [TAKE], { danger: TAKE })) !== TAKE || isStale()) return;
	}
	// A workbook put together by hand is neither side, and only a text has its copy in the local history.
	const [sides, now] = await Promise.all([backend.gitSides(file.path), backend.read(file.path)]).catch(() => [null, null] as const);
	if (isStale()) return;
	if (sides?.folder === "neither" && now?.binary) {
		const REPLACE = "Replace it";
		if ((await choose(`${baseName(file.path)} is in the folder as neither side has it, perhaps put together by hand. That is replaced, and no copy of it is kept.`, [REPLACE], { danger: REPLACE })) !== REPLACE || isStale()) return;
	}
	try {
		await changingOnDisk(file.path, () => backend.gitTakeSide(file.path, side));
	} catch (e) {
		return failed(`${baseName(file.path)} is not settled`)(e);
	}
	if (isStale()) return;
	await seenAgain(file.path, true, isStale);
	if (isStale()) return;
	const removed = file.gone === "both" || file.gone === (side === "current" ? "here" : "there");
	mention(`${baseName(file.path)} is ${removed ? "removed" : side === "current" ? "kept as it was here" : "taken as it came in"}, and staged.`);
	await openFirstConflict(repoForPath(file.path)?.root);
}

/** Takes a side in every place of a file that is in conflict. The rest stays as git put it together, and nothing is saved. */
export async function takeEverywhere(path: string, side: Side): Promise<void> {
	const startId = gitWorkspaceIdentity();
	if (isFileOrRepoReadOnly(path)) return notify("Cannot settle a conflict in a read-only workspace folder.", "error");
	await openConflict(path);
	if (gitWorkspaceIdentity() !== startId) return;
	const { takeAll, afterLastConflict } = await import("./editor/conflictMarks");
	const model = documents.get(canonical(path))?.model;
	if (!model || model.isDisposed()) return;
	const took = takeAll(model, side);
	if (hasConflictMarks(model.getValue())) return notify(`${took ? `What is left in ${baseName(path)}` : baseName(path)} is to be settled by hand.`);
	if (took) await afterLastConflict(canonical(path));
}

/** The next file with something to settle, if there is one: first those that are settled in their text. */
export async function openFirstConflict(repoRoot?: string): Promise<void> {
	const left = repoStatusFor(repoRoot)?.files.filter((each) => each.unstaged === "conflict" && !each.settled) ?? [];
	const file = left.find((each) => each.twoTexts) ?? left[0];
	if (file) await openConflict(file.path);
}

/** Saves a file in which nothing is left to settle, stages it, and opens the next one that has something. */
export async function stageSettled(path: string): Promise<void> {
	const startId = gitWorkspaceIdentity();
	// An undo since then may have brought a conflict back.
	if (hasConflictMarks(documents.get(canonical(path))?.model.getValue() ?? "")) return openConflict(path);
	if (snapshot(state).dirty[canonical(path)] && !(await save(canonical(path)))) return;
	if (gitWorkspaceIdentity() !== startId) return;
	await stage([{ path, staged: null, unstaged: "conflict", settled: true }]);
	if (gitWorkspaceIdentity() !== startId) return;
	const repo = repoForPath(path);
	const status = repoStatusFor(repo?.root);
	if (!repo || status?.files.some((each) => each.unstaged === "conflict" && !each.settled)) return openFirstConflict(repo?.root);
	// It was the last one: the commit is next, and its message stands there already.
	if (status?.merging === undefined || status.files.some((each) => each.unstaged === "conflict")) return;
	(await import("./panels/registry")).showPanel("git");
	(await import("./panels/Git")).typeMessageFor(repo.root);
}

/** Commits what is staged. True when it was made. */
export async function commit(message: string, repoRoot?: string, amend?: string): Promise<boolean> {
	const startId = gitWorkspaceIdentity();
	const primaryRoot = snapshot(state).workspace?.root ?? "";
	const targetRoot = repoRoot ?? primaryRoot;
	const targetCanon = targetRoot ? canonical(targetRoot) : "";
	const targetRepo = targetCanon
		? repos()?.find((r) => canonical(r.root) === targetCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === targetCanon)))
		: undefined;
	if (targetRepo?.readOnly || (targetRoot && isPathReadOnly(targetRoot)) || targetRepo?.folderRoots?.some((fr) => isPathReadOnly(fr))) {
		notify("Cannot commit in a read-only workspace folder.", "error");
		return false;
	}
	try {
		const said = await (amend ? backend.gitAmend(message, amend, repoRoot) : backend.gitCommit(message, repoRoot));
		if (!startId || gitWorkspaceIdentity() !== startId) return false;
		log(`git commit${amend ? " --amend" : ""}: ${said}`, "git", "info");
		mention(`${amend ? "Changed the last commit" : "Committed"}: ${said}`);
		await refreshGit();
		return true;
	} catch (e: any) {
		if (!startId || gitWorkspaceIdentity() !== startId) return false;
		// git's own words: a check its repository runs may have refused the commit, and says why.
		const msg = String(e?.message ?? e);
		log(`git commit failed: ${msg}`, "git", "error");
		notify(`${amend ? "The last commit is as it was" : "Not committed"}. git said: ${msg}`, "error");
		await refreshGit();
		return false;
	}
}

/** One step over the network, with the panel saying so meanwhile and what git said kept in Output. Null when the workspace went away. */
export async function remoteStep(step: RemoteStep, repoRoot?: string, options?: RemoteOptions): Promise<GitRemoteResult | null> {
	const epoch = resetEpoch;
	// A folder that came to the project meanwhile takes nothing from the answer: only another project does.
	const isStale = () => epoch !== resetEpoch;
	const key = canonical(repoRoot ?? snapshot(state).workspace?.root ?? "");
	setRemoteSteps((all) => ({ ...all, [key]: step }));
	try {
		const res = await backend.gitRemote(step, options, repoRoot).catch((e: any): GitRemoteResult => ({ ok: false, message: String(e?.message ?? e) }));
		if (isStale()) return null;
		log(`git ${step}: ${res.message}${res.said ? `\n${res.said}` : ""}`, "git", res.ok || res.stop ? "info" : "error");
		// Also one that stopped halfway has changed files.
		if (step === "pull") {
			await reconcileOpenTabsForRepo(repoRoot);
			if (isStale()) return null;
			bumpTreeWithoutDoubleGitPoll();
		}
		await refreshGit();
		return isStale() ? null : res;
	} finally {
		// In another project nothing is under way, or another step is.
		if (!isStale())
			setRemoteSteps((all) => {
				const next = { ...all };
				delete next[key];
				return next;
			});
	}
}

/** Lets a file's unstaged changes go, after asking. An open copy of it follows what is then on disk. */
export async function discard(file: GitFile): Promise<void> {
	// Not asked, and not done: the backend refuses it too (`Git.follows`).
	if (isOwnRepository(file)) return notify(ownRepositoryNote(file, `It is not discarded or moved to ${OS.theBin} from here.`));
	if (isFileOrRepoReadOnly(file.path)) {
		notify("Cannot discard changes in a read-only workspace folder.", "error");
		return;
	}
	const root = snapshot(state).workspace?.root;
	const startId = gitWorkspaceIdentity();
	const isStale = () => !startId || snapshot(state).workspace?.root !== root || gitWorkspaceIdentity() !== startId;
	const canon = canonical(file.path);
	const name = baseName(file.path);
	const untracked = file.unstaged === "untracked";
	if (untracked && !canTrashInHost()) {
		notify(`Moving untracked files to ${OS.theBin} is only available in the desktop app.`, "error");
		return;
	}
	const open = documents.get(canon);
	const unsaved = Boolean(open && snapshot(state).dirty[canon]);
	const DISCARD = untracked ? OS.moveToBin : "Discard changes";
	const what = untracked
		? `${name} is new, and git has nothing of it to go back to. Move it to ${OS.theBin}?`
		: `Discard the changes to ${name} that are not staged? The file goes back to what git has of it${unsaved ? ", and the unsaved changes in the editor go with them" : ""}. Where it is text, the file as it is now on disk is kept in its local history.`;
	if ((await choose(what, [DISCARD], { danger: DISCARD })) !== DISCARD) return;
	if (isStale()) return;
	if (isFileOrRepoReadOnly(file.path)) {
		notify("Cannot discard changes in a read-only workspace folder.", "error");
		return;
	}
	try {
		// The file changes under the editor's copy on purpose: no "changed on disk" is raised while it does.
		await changingOnDisk(file.path, () => backend.gitDiscard(file.path));
	} catch (e) {
		return failed("Not discarded")(e);
	}
	if (isStale()) return;
	await seenAgain(file.path, !untracked, isStale);
}

/** Shows a file as git has just left it: read again where it is open, or gone. `there`: whether it is, when that cannot be asked. */
async function seenAgain(path: string, there: boolean, isStale: () => boolean): Promise<void> {
	const canon = canonical(path);
	const onDisk = await backend.sizes([path]).then(
		(sizes) => (sizes ? path in sizes : there),
		() => there,
	);
	if (isStale()) return;
	if (!onDisk) {
		fileRemoved(path);
	} else if (documents.get(canon)) {
		// Reload cleanly from disk (unsaved changes included) without closing the open tab.
		await revert(canon);
	} else {
		await fileChangedOnDisk(path, { treeAfter: true });
	}
	if (isStale()) return;
	historyChanged.fire(canon);
	setState((s) => {
		s.treeVersion += 1;
		suppressedTreeVersion = s.treeVersion;
	});
	await refreshGit();
}

/**
 * Discards unstaged changes across multiple files (after one explicit confirmation).
 * Leaves conflicted files and folders holding their own git repositories untouched.
 */
export async function discardMany(files: readonly GitFile[], scopeLabel?: string): Promise<void> {
	const baseEligible = files.filter((f) => f.unstaged && f.unstaged !== "conflict" && !isOwnRepository(f));
	if (!baseEligible.length) return;
	const canTrash = canTrashInHost();
	const skippedUntracked = canTrash ? [] : baseEligible.filter((f) => f.unstaged === "untracked");
	const eligible = canTrash ? baseEligible : baseEligible.filter((f) => f.unstaged !== "untracked");
	if (!eligible.length) {
		if (skippedUntracked.length) {
			notify(`Moving untracked files to ${OS.theBin} is only available in the desktop app.`, "error");
		}
		return;
	}
	if (eligible.some((f) => isFileOrRepoReadOnly(f.path))) {
		notify("Cannot discard changes in a read-only workspace folder.", "error");
		return;
	}
	if (eligible.length === 1 && !skippedUntracked.length) return discard(eligible[0]!);
	const startId = gitWorkspaceIdentity();
	const isStale = () => !startId || gitWorkspaceIdentity() !== startId;
	const untracked = eligible.filter((f) => f.unstaged === "untracked");
	const tracked = eligible.filter((f) => f.unstaged !== "untracked");
	const curDirty = snapshot(state).dirty;
	const unsavedTracked = tracked.filter((f) => {
		const c = canonical(f.path);
		return Boolean(documents.get(c) && curDirty[c]);
	});
	const parts: string[] = [];
	if (tracked.length) {
		parts.push(`restore ${tracked.length} modified ${tracked.length === 1 ? "file" : "files"} (each text file is kept in local history first)`);
	}
	if (untracked.length) {
		parts.push(`move ${untracked.length} untracked ${untracked.length === 1 ? "file" : "files"} to ${OS.theBin}`);
	}
	const where = scopeLabel ? ` in ${scopeLabel}` : "";
	const unsavedNote = unsavedTracked.length
		? ` Unsaved editor changes in ${unsavedTracked.slice(0, 3).map((f) => baseName(f.path)).join(", ")}${unsavedTracked.length > 3 ? ` and ${unsavedTracked.length - 3} more` : ""} will also be lost.`
		: "";
	const browserNote = skippedUntracked.length
		? ` ${skippedUntracked.length} untracked ${skippedUntracked.length === 1 ? "file is" : "files are"} skipped because moving to ${OS.bin} is only available in the desktop app.`
		: "";
	const DISCARD_ALL = `Discard ${eligible.length} ${eligible.length === 1 ? "file" : "files"}`;
	const what = `Discard unstaged changes${where}? This will ${parts.join(" and ")}.${unsavedNote}${browserNote}`;
	if ((await choose(what, [DISCARD_ALL], { danger: DISCARD_ALL })) !== DISCARD_ALL) return;
	if (isStale()) return;
	if (eligible.some((f) => isFileOrRepoReadOnly(f.path))) {
		notify("Cannot discard changes in a read-only workspace folder.", "error");
		return;
	}
	const failedNames: string[] = [];
	let done = 0;
	for (const file of eligible) {
		if (isStale()) return;
		if (isFileOrRepoReadOnly(file.path)) {
			failedNames.push(`${baseName(file.path)}: read-only workspace folder`);
			continue;
		}
		const canon = canonical(file.path);
		const isUntracked = file.unstaged === "untracked";
		try {
			await changingOnDisk(file.path, () => backend.gitDiscard(file.path));
		} catch (e: any) {
			failedNames.push(`${baseName(file.path)}: ${String(e?.message ?? e)}`);
			continue;
		}
		if (isStale()) return;
		const onDisk = await backend.sizes([file.path]).then(
			(sizes) => (sizes ? file.path in sizes : !isUntracked),
			() => !isUntracked,
		);
		if (isStale()) return;
		if (!onDisk) fileRemoved(file.path);
		else if (documents.get(canon)) await revert(canon);
		else await fileChangedOnDisk(file.path, { treeAfter: true });
		if (isStale()) return;
		historyChanged.fire(canon);
		done++;
	}
	if (isStale()) return;
	if (done > 0) {
		setState((s) => {
			s.treeVersion += 1;
			suppressedTreeVersion = s.treeVersion;
		});
	}
	await refreshGit();
	if (failedNames.length) notify(`Some files were not discarded: ${failedNames.slice(0, 3).join("; ")}`, "error");
}

/** Folder roots belonging to the repository targeted by `repoRoot` (handles shared-repo multi-root workspaces). */
export function repoRootsFor(repoRoot?: string): string[] {
	const list = repos() ?? [];
	const target = repoRoot || snapshot(state).workspace?.root;
	if (!target) return [];
	const targetCanon = canonical(target);
	const hit = list.find(
		(r) => canonical(r.root) === targetCanon || Boolean(r.folderRoots?.some((fr) => canonical(fr) === targetCanon)),
	);
	if (hit?.folderRoots?.length) return hit.folderRoots;
	return [hit?.root ?? target];
}

/**
 * Reconciles open editor buffers belonging to `repoRoot` immediately after a disk-mutating Git command
 * (`checkout`, `stash push/pop/apply`) so clean tabs reload/close without relying solely on OS `fs.watch`,
 * while dirty tabs are flagged if changed on disk (ADR 0009). The caller gives the tree its new version afterwards, once.
 */
export async function reconcileOpenTabsForRepo(repoRoot?: string): Promise<void> {
	const startId = gitWorkspaceIdentity();
	const isStale = () => !startId || gitWorkspaceIdentity() !== startId;
	const roots = repoRootsFor(repoRoot);
	if (!roots.length) return;
	const openPaths = [...documents.keys()].filter((p) => roots.some((r) => isInside(r, p)));
	if (!openPaths.length) return;
	const existing = await backend.sizes(openPaths).catch(() => null);
	if (isStale()) return;
	for (const p of openPaths) {
		if (isStale()) return;
		if (existing && !(p in existing)) {
			fileRemoved(p);
		} else {
			await fileChangedOnDisk(p, { treeAfter: true });
		}
	}
}

/** Bumps `state.treeVersion` while suppressing the duplicate 400 ms `refreshGitSoon()` effect when the caller calls `refreshGit()` directly. */
export function bumpTreeWithoutDoubleGitPoll(): void {
	setState((s) => {
		s.treeVersion += 1;
		suppressedTreeVersion = s.treeVersion;
	});
}

let showingChange = 0;

/** Shows a change: the file as git has it beside the file as it is. `staged` is the change that is staged for the next commit. */
export async function showChange(file: GitFile, staged: boolean): Promise<void> {
	const startWs = snapshot(state).workspace;
	const root = startWs?.root;
	const wsKey = workspaceKey(startWs);
	const startId = gitWorkspaceIdentity();
	const req = ++showingChange;
	const stale = () => {
		if (req !== showingChange) return true;
		const liveWs = snapshot(state).workspace;
		if (!liveWs || liveWs.root !== root || workspaceKey(liveWs) !== wsKey || gitWorkspaceIdentity() !== startId) return true;
		return !isInsideWorkspace(file.path, liveWs);
	};
	const kind = staged ? file.staged : file.unstaged;
	// A folder or tracked submodule has no file text to compare: explain rather than failing with "not text in git".
	if (!staged && isOwnRepository(file)) return notify(ownRepositoryNote(file, "There is no change of it to show here."));
	if (staged && isOwnRepository(file)) return notify(ownRepositoryNote(file, "There is no change of it to show here."));
	// Git has nothing of it to compare, so the file itself opens, for a look and ready to be edited, as in VS Code (ADR 0032).
	if (kind === "untracked") return void (await openFile(file.path, { preview: true, quiet: true }));
	try {
		// A file in conflict has three texts in git, not one: it opens where both sides stand in it, to be settled there.
		if (kind === "conflict") return await openConflict(file.path);
		const shown = await textsOf(file, staged);
		if (stale()) return;
		if (typeof shown === "string") return notify(shown);
		await openReview({
			...shown,
			path: file.path,
			language: languageFor(file.path),
			effect: "The file and what git has of it. Nothing here changes the file.",
			follow: () => comparedNow(file, staged),
			...(kind === "modified" || kind === "renamed" || (staged && kind === "added")
				? { parts: { unstage: staged, take: (changes, texts) => takeParts(file.path, staged, changes, texts) } }
				: {}),
			onAccept: () => {},
		});
	} catch (e) {
		if (stale()) return;
		failed(`${baseName(file.path)} could not be compared`)(e);
	}
}

/** The two texts of a change with what they are called, or why there are none to show. */
async function textsOf(file: GitFile, staged: boolean): Promise<Compared | string> {
	const name = baseName(file.path);
	const kind = staged ? file.staged : file.unstaged;
	// Staged: the last commit against what is staged. Not staged: what is staged against the folder.
	const was = kind === "added" ? "" : await backend.gitBase(file.from && staged ? file.from : file.path, staged ? "head" : "index");
	const staging = staged && file.staged !== "deleted" ? await backend.gitBase(file.path, "index") : "";
	// git has it, and not as text: bytes are not shown side by side.
	if (was === null || staging === null) return `${name} is not text in git: there is nothing of it to compare.`;
	let after = "";
	if (staged) after = staging;
	else if (file.unstaged !== "deleted") {
		const open = documents.get(canonical(file.path));
		if (open?.binary) return `${name} is not text: there is nothing of it to compare.`;
		const usableOpen = open && !open.model.isDisposed() ? open : null;
		const read = usableOpen ? null : await backend.read(file.path);
		if (read?.binary) return `${name} is not text: there is nothing of it to compare.`;
		after = usableOpen ? usableOpen.model.getValue() : read!.text;
	}
	return {
		title: `${name}: ${kind ? changeWord(kind) : "changed"}${staged ? ", staged" : ""}`,
		original: was,
		proposed: after,
		compare: staged ? { left: "The last commit", right: "Staged for the next commit" } : { left: file.staged ? "As it is staged" : "The last commit", right: "As it is now" },
		opensFile: file.unstaged !== "deleted" && !(staged && file.staged === "deleted"),
	};
}

/** What a change that is shown has become: what is left of it, or that nothing is. Null where that cannot be told. */
async function comparedNow(was: GitFile, staged: boolean): Promise<Compared | null> {
	const name = baseName(was.path);
	const file = listedNow(was.path);
	const kind = staged ? file?.staged : file?.unstaged;
	if (kind === "conflict" || kind === "untracked") return null;
	if (file && kind) {
		const shown = await textsOf(file, staged);
		if (typeof shown === "string") return null;
		return sameLines(shown.original, shown.proposed) && kind === "modified" ? { ...shown, same: "No line of it differs: what git lists is in its line ends, its encoding or its permissions." } : shown;
	}
	// A repository that did not answer lists nothing, and has not said that nothing differs.
	const repo = repoAmong(answered, was.path);
	if (!repo?.status || repo.error) return null;
	// Nothing of it is listed any more: the text it now has, on both sides.
	const text = (await backend.gitBase(was.path, "index").catch(() => null)) ?? "";
	return {
		title: `${name}: ${staged ? "nothing staged" : "no change"}`,
		original: text,
		proposed: text,
		compare: staged ? { left: "The last commit", right: "Staged for the next commit" } : { left: file?.staged ? "As it is staged" : "The last commit", right: "As it is now" },
		opensFile: Boolean(text) && file?.staged !== "deleted",
		same: staged ? `Nothing of ${name} is staged any more.` : `Nothing differs any more: ${name} is as ${file?.staged ? "it is staged" : "the last commit has it"}.`,
	};
}

/** Puts chosen lines of a file into the next commit, or takes them out of it. True when it was done. */
async function takeParts(path: string, unstage: boolean, changes: PartChange[], texts: { original: string; proposed: string }): Promise<boolean> {
	const what = unstage ? "Not unstaged" : "Not staged";
	if (isFileOrRepoReadOnly(path)) return notify(`${what}: the folder is open read-only.`, "error"), false;
	const startId = gitWorkspaceIdentity();
	// git takes what is on disk: lines that are only in the editor would be in the next commit and in no file.
	if (!unstage && snapshot(state).dirty[canonical(path)]) {
		notify(`${baseName(path)} has unsaved changes. Save it, then choose what to stage.`, "info", { label: "Save", run: () => void save(canonical(path)) });
		return false;
	}
	const from = unstage ? listedNow(path)?.from : undefined;
	try {
		await backend.gitStageParts(path, { ...texts, changes, ...(unstage ? { unstage } : {}), ...(from ? { from } : {}) });
	} catch (e: any) {
		if (gitWorkspaceIdentity() !== startId) return false;
		notify(`${what}. ${String(e?.message ?? e)}`, "error");
		await refreshGit();
		return false;
	}
	if (gitWorkspaceIdentity() !== startId) return false;
	await refreshGit();
	return true;
}

/**
 * Stages what is chosen: in a comparison that is in front the change the cursor is in or the lines selected, and in the
 * editor the same of the file, against what is staged of it. Taking out again is asked of a staged change that is shown.
 */
export async function stageSelection(unstage: boolean, at: { first: number; last: number; empty: boolean } | null): Promise<void> {
	const step = partStep();
	if (step && step.unstage === unstage) return step.take();
	if (unstage || currentReviewSync()) return notify(unstage ? "Open a staged change in Source control first, and choose the lines there." : "Open a change that is not staged first, or the file.");
	const path = activePath();
	const open = path ? documents.get(canonical(path)) : undefined;
	if (!path || !open || open.binary) return notify("Open a file git follows, and put the cursor in a change or select its lines.");
	if (!at) return notify(`Open the change of ${baseName(path)} in Source control, and choose the lines there.`);
	const original = await backend.gitBase(path, "index").catch(() => null);
	if (original === null) return notify(`Git has no text of ${baseName(path)} yet: stage the file whole.`);
	const proposed = open.model.getValue();
	const changes = partsBetween(original, proposed);
	if (!changes) return notify(`Too much of ${baseName(path)} has changed to tell its lines apart: stage it whole.`);
	const chosen = at.empty ? [changeAt(changes, at.first)].filter((each) => each !== undefined) : chosenOf(changes, { first: at.first, last: at.last, side: "after" });
	if (!chosen.length) return notify(changes.length ? "The cursor is in no change. Put it in one, or select the lines." : `Nothing of ${baseName(path)} is left to stage.`);
	if (await takeParts(path, false, chosen, { original, proposed })) mention(`Staged ${at.empty ? "the change" : "the selected lines"} of ${baseName(path)}.`);
}
