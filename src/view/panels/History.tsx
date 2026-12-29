// File history: VS Code-aligned unified chronological Timeline combining SQLite
// local snapshots and per-file Git commits, with checkpoints/pinning, ADR 0050
// header funnel filtering, storage stats, and an interactive Time-Travel Scrubber
// for live Step-diff and vs-Current playback inside ReviewView (ADR 0052).
import { createEffect, createMemo, createSignal, For, onCleanup, Show, snapshot, untrack } from "solid-js";
import { baseName, isInside } from "../../shared/paths";
import type { GitCommit, HistoryStats, Snapshot } from "../../shared/protocol";
import { createAsyncQuery } from "../asyncQuery";
import { backend } from "../backend";
import { ask, choose } from "../dialogs";
import { closeReview, currentReviewSync, openComparison, openReview, review, type ComparisonInput, type Review } from "../editor/Review";
import { gitStatus, gitVersion, refreshGit, repoForPath } from "../git";
import { Icon } from "../Icon";
import { Menu, type MenuItem } from "../Menu";
import { activeDoc, activePath, applyText, canonical, documents, folderForPath, historyChanged, isInsideWorkspace, isPathReadOnly, notify, onWorkspaceFullReset, relativeInWorkspace, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";
import {
	createHistoryReviewTracker,
	filterHistoryTimeline,
	filterLabel,
	formatByteSize,
	formatLineDelta,
	formatRelativeTime,
	formatStorageSummary,
	formatWorkspaceStorageSummary,
	groupTimelineByDay,
	mergeHistoryTimeline,
	orderRevisionsChronologically,
	reconcileBaseRev,
	resolveHistoryChangedEffect,
	resolveRowActivation,
	resolveScrubberIndex,
	scrubberChronological,
	scrubberHeaderText,
	snapshotSeq,
	sourceSubtitle,
	sourceTitle,
	type ScrubMode,
	type TimelineFilter,
	type TimelineItem,
} from "./historyTimeline";
import { chooseFromMenu, type RowMenuEntry } from "./RowMenu";
import { ReadOnlyLine, Row, Rows, type Point } from "./Rows";

/** A row with the file it was loaded for: what the row does, it does to that file. A commit's has the folder by which its repository is named as well. */
type Loaded<T> = T & { forPath: string; root?: string };

const commitsOf = async (path: string, root?: string): Promise<Loaded<GitCommit>[]> => (await backend.gitLog(path, 50, root)).map((commit) => ({ ...commit, forPath: path, root }));

type HistoryRev =
	| { kind: "snapshot"; id: string; time: number; seq: number; label: string; key: string; forPath: string }
	| { kind: "commit"; sha: string; shortSha: string; time: number; seq: number; subject: string; repoPath: string; label: string; key: string; forPath: string; root?: string };

/** Whether what was loaded for one file may be shown, or acted on, while `activePath` is the file on screen. */
export function stillFor(loadedPath: string | null | undefined, activePath: string | null | undefined): boolean {
	return Boolean(loadedPath) && loadedPath === activePath;
}

/**
 * The rows to show for the file on screen: the ones loaded for it, and none while the last ones loaded are still
 * another file's. Those stayed on screen until the new file's had been read, and a click on one read the other
 * file's commit and offered it as this file's text to restore.
 */
export function rowsFor<T>(loaded: { path: string; rows: T[] } | undefined, activePath: string | null | undefined): T[] {
	return loaded && stillFor(loaded.path, activePath) ? loaded.rows : [];
}

export type HistoryController = {
	snapshots: () => Loaded<Snapshot>[];
	gitCommits: () => Loaded<GitCommit>[];
	allTimeline: () => TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>[];
	visibleTimeline: () => TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>[];
	chronological: () => TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>[];
	filter: () => TimelineFilter;
	setFilter: (next: TimelineFilter) => void;
	scrubMode: () => ScrubMode;
	scrubKey: () => string | null;
	scrubberIndex: () => number;
	hasActiveScrub: () => boolean;
	baseRev: () => HistoryRev | null;
	setBaseRev: (rev: HistoryRev | null) => void;
	isWorkspaceFile: () => boolean;
	isReadOnlyFile: () => boolean;
	canClearWorkspaceHistory: () => boolean;
	activeCaption: () => string;
	historyError: () => string;
	activeStats: () => HistoryStats | null;
	filterMenuItems: () => MenuItem[];
	moreMenuItems: () => MenuItem[];
	attachSlider: (el: HTMLInputElement | undefined) => void;
	snapToRev: (snap: Loaded<Snapshot>) => HistoryRev;
	commitToRev: (commit: Loaded<GitCommit>) => HistoryRev;
	showSnapshot: (snap: Loaded<Snapshot>) => Promise<void>;
	showCommitVsCurrent: (commit: Loaded<GitCommit>) => Promise<void>;
	showCommitDiff: (commit: Loaded<GitCommit>) => Promise<void>;
	showRow: (item: TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>) => Promise<void>;
	compareTwoRevs: (a: HistoryRev, b: HistoryRev) => Promise<void>;
	compareBaseWithCurrent: () => Promise<void>;
	scheduleScrub: (index: number, immediate?: boolean) => void;
	switchScrubMode: (nextMode: ScrubMode) => void;
	exitScrub: () => void;
	saveCheckpoint: () => Promise<void>;
	editSnapshotLabel: (snap: Loaded<Snapshot>) => Promise<void>;
	togglePinSnapshot: (snap: Loaded<Snapshot>) => Promise<void>;
	deleteSnapshot: (snap: Loaded<Snapshot>) => Promise<void>;
	clearFileHistory: (keepPinned: boolean) => Promise<void>;
	clearWorkspaceHistory: () => Promise<void>;
	openSnapshotMenu: (snap: Loaded<Snapshot>, at: Point) => Promise<void>;
	openCommitMenu: (commit: Loaded<GitCommit>, at: Point) => Promise<void>;
	refreshAll: () => void;
};

export function History(props?: { onControllerForTest?: (ctrl: HistoryController) => void }) {
	const [version, setVersion] = createSignal(0);
	const [statsVersion, setStatsVersion] = createSignal(0);
	const [wsResetNonce, setWsResetNonce] = createSignal(0);
	const [baseRev, setBaseRev] = createSignal<HistoryRev | null>(null);
	const [filter, setFilter] = createSignal<TimelineFilter>("all");
	const [scrubMode, setScrubMode] = createSignal<ScrubMode>("step");
	/** The mode that was pressed. What a click on a row shows follows it, and only until then the kind of the row. */
	const [chosenMode, setChosenMode] = createSignal<ScrubMode | null>(null);
	/** Key of the revision currently displayed by the Time-Travel Scrubber, or "current" when comparing latest -> Current, or null when idle. */
	const [scrubKey, setScrubKey] = createSignal<string | null>(null);
	const [scrubBusy, setScrubBusy] = createSignal(false);

	let listEl: HTMLDivElement | undefined;
	let sliderEl: HTMLInputElement | undefined;
	let scrubTimer: ReturnType<typeof setTimeout> | null = null;
	let scrubSeq = 0;
	let revCacheGen = 0;
	let disposed = false;
	const reviewTracker = createHistoryReviewTracker<Review>();
	const revCache = new Map<string, string>();

	const clearRevCache = (prefix?: string) => {
		revCacheGen++;
		if (!prefix) {
			revCache.clear();
			return;
		}
		for (const k of [...revCache.keys()]) {
			if (k.startsWith(prefix)) revCache.delete(k);
		}
	};

	const clearScrubTimer = () => {
		if (scrubTimer !== null) {
			clearTimeout(scrubTimer);
			scrubTimer = null;
		}
	};

	const closeOwnHistoryReview = () => {
		reviewTracker.closeOwnIfActive(currentReviewSync, closeReview);
	};

	const currentWsKey = () => workspaceKey(snapshot(state).workspace);
	const currentFolderSig = (ws = snapshot(state).workspace) =>
		workspaceFolders(ws)
			.map((f) => `${f.path}:${Boolean(f.readOnly)}`)
			.join("|");
	const isReadOnlyNow = (p: string) => isPathReadOnly(p, snapshot(state).workspace);
	const canClearWsNow = () => workspaceFolders(snapshot(state).workspace).some((f) => !isPathReadOnly(f.path, snapshot(state).workspace));

	onCleanup(() => {
		disposed = true;
		scrubSeq++;
		clearScrubTimer();
		clearRevCache();
	});

	onCleanup(
		onWorkspaceFullReset(() => {
			if (disposed) return;
			clearScrubTimer();
			scrubSeq++;
			clearRevCache();
			setFilter("all");
			setBaseRev(null);
			setScrubKey(null);
			setScrubBusy(false);
			setWsResetNonce((n) => n + 1);
			closeOwnHistoryReview();
		}),
	);

	onCleanup(
		historyChanged.listen((path) => {
			if (disposed) return;
			const active = untrack(activePath);
			const effect = resolveHistoryChangedEffect(path ? canonical(path) : "", active ? canonical(active) : active);
			if (effect === "workspace-reset") {
				clearScrubTimer();
				scrubSeq++;
				clearRevCache();
				setBaseRev(null);
				setScrubKey(null);
				setScrubBusy(false);
				closeOwnHistoryReview();
				setVersion((v) => v + 1);
				setStatsVersion((v) => v + 1);
				return;
			}
			if (effect === "active-refresh") {
				clearRevCache(`${path}\0`);
				if (active && active !== path) clearRevCache(`${active}\0`);
				setVersion((v) => v + 1);
				setStatsVersion((v) => v + 1);
				return;
			}
			setStatsVersion((v) => v + 1);
		}),
	);

	const currentPath = createMemo(() => activePath());
	const workspaceScopeKey = createMemo(
		() =>
			`${workspaceResetEpoch()}\0${wsResetNonce()}\0${workspaceKey() ?? ""}\0${workspaceFolders()
				.map((f) => `${f.path}:${Boolean(f.readOnly)}`)
				.join("\0")}`,
	);
	const inWorkspace = (path: string | null | undefined, root: string, ws = snapshot(state).workspace) =>
		Boolean(
			path &&
				((!path.startsWith("untitled:") && Boolean(root && isInside(root, path))) ||
					(!path.startsWith("untitled:") && isInsideWorkspace(path, ws))),
		);
	const isWorkspaceFile = createMemo(() => inWorkspace(currentPath(), state.workspace?.root ?? "", state.workspace));
	const isReadOnlyFile = createMemo(() => {
		const p = currentPath();
		return Boolean(p && !p.startsWith("untitled:") && isPathReadOnly(p));
	});
	const canClearWorkspaceHistory = createMemo(() => workspaceFolders().some((f) => !isPathReadOnly(f.path)));

	createEffect(
		() => currentPath(),
		() => {
			clearScrubTimer();
			scrubSeq++;
			closeOwnHistoryReview();
			setBaseRev(null);
			setScrubKey(null);
			setScrubBusy(false);
			clearRevCache();
		},
	);

	// Clear active scrubber highlight whenever History's own review is closed or replaced by another panel (B1).
	createEffect(
		() => review(),
		(open) => {
			if (reviewTracker.syncExternalReview(open)) {
				setScrubKey(null);
			}
		},
	);

	const [history] = createAsyncQuery(
		() => [activePath(), version(), isWorkspaceFile(), workspaceScopeKey()] as const,
		([path, , inWs, scopeKey]):
			| Promise<{ path: string; scopeKey: string; rows: Loaded<Snapshot>[]; error: string }>
			| { path: string; scopeKey: string; rows: Loaded<Snapshot>[]; error: string } =>
			inWs && path
				? backend.history(path).then(
						(list) => ({ path, scopeKey, rows: list.map((snap): Loaded<Snapshot> => ({ ...snap, forPath: path })), error: "" }),
						(e) => ({ path, scopeKey, rows: [] as Loaded<Snapshot>[], error: String(e?.message ?? e) }),
					)
				: { path: path ?? "", scopeKey, rows: [] as Loaded<Snapshot>[], error: "" },
	);

	const [commits] = createAsyncQuery(
		() => {
			const p = activePath();
			const inRepo = Boolean(p ? repoForPath(p)?.status ?? gitStatus() : gitStatus());
			return [p, gitVersion(), inRepo, isWorkspaceFile(), workspaceScopeKey()] as const;
		},
		([path, , inRepo, inWs, scopeKey]):
			| Promise<{ path: string; scopeKey: string; rows: Loaded<GitCommit>[] }>
			| { path: string; scopeKey: string; rows: Loaded<GitCommit>[] } =>
			inRepo && inWs && path
				? commitsOf(path, folderForPath(path)?.path).then(
						(rows) => ({ path, scopeKey, rows }),
						() => ({ path, scopeKey, rows: [] as Loaded<GitCommit>[] }),
					)
				: { path: path ?? "", scopeKey, rows: [] as Loaded<GitCommit>[] },
	);

	const [stats] = createAsyncQuery(
		() => [activePath(), version(), statsVersion(), state.workspace?.root ?? "", isWorkspaceFile(), workspaceScopeKey()] as const,
		([path, , , root, inWs, scopeKey]):
			| Promise<{ path: string; scopeKey: string; data: HistoryStats | null }>
			| { path: string; scopeKey: string; data: HistoryStats | null } =>
			root
				? backend
						.historyStats(inWs && path ? path : undefined)
						.then(
							(data) => ({ path: path ?? "", scopeKey, data }),
							() => ({ path: path ?? "", scopeKey, data: null }),
						)
				: { path: path ?? "", scopeKey, data: null },
	);

	// What is loaded is shown only while it belongs to the active file AND active workspace scope/epoch (C3-D6).
	const snapshots = () => {
		const loaded = history();
		return loaded?.scopeKey === workspaceScopeKey() ? rowsFor(loaded, activePath()) : [];
	};
	const gitCommits = () => {
		const loaded = commits();
		return loaded?.scopeKey === workspaceScopeKey() ? rowsFor(loaded, activePath()) : [];
	};
	const historyError = () => {
		const loaded = history();
		return loaded?.scopeKey === workspaceScopeKey() && stillFor(loaded.path, activePath()) ? loaded.error : "";
	};
	const activeStats = () => {
		const loaded = stats();
		return loaded && loaded.scopeKey === workspaceScopeKey() && loaded.path === (activePath() ?? "") ? loaded.data : null;
	};
	const reading = () =>
		history.loading ||
		commits.loading ||
		history()?.path !== (activePath() ?? "") ||
		history()?.scopeKey !== workspaceScopeKey() ||
		commits()?.path !== (activePath() ?? "") ||
		commits()?.scopeKey !== workspaceScopeKey();

	const allTimeline = createMemo(() => mergeHistoryTimeline(snapshots(), gitCommits()));
	const visibleTimeline = createMemo(() => filterHistoryTimeline(allTimeline(), filter()));
	const dayGroups = createMemo(() => groupTimelineByDay(visibleTimeline()));
	/** Oldest -> newest list used by the Time-Travel Scrubber. */
	const chronological = createMemo(() => scrubberChronological(visibleTimeline()));

	/** Current numeric slider value (`0..N-1` = revision index, `N` = Current) + whether scrubKey is visible (B3). */
	const scrubberState = createMemo(() => resolveScrubberIndex(chronological(), scrubKey()));
	const scrubberIndex = () => scrubberState().index;
	const hasActiveScrub = () => scrubKey() === "current" || (scrubKey() !== null && scrubberState().found);

	const syncSliderDom = (index = untrack(scrubberIndex)) => {
		if (sliderEl) sliderEl.value = String(index);
	};

	// Reset stale scrub state if a filter change or deletion hides the currently scrubbed revision (B3),
	// and keep the native range input DOM thumb aligned with scrubberIndex() (D4, C2-D2).
	createEffect(
		() => [scrubKey(), scrubberState().found, chronological().length, scrubberIndex()] as const,
		([key, found, , idx]) => {
			if (key !== null && key !== "current" && !found) {
				setScrubKey(null);
			}
			syncSliderDom(idx);
		},
	);

	const activeScrubItem = createMemo(() => {
		const list = chronological();
		const { index, found } = scrubberState();
		return found && index >= 0 && index < list.length ? list[index]! : null;
	});

	/** The file a row acts on: the one it was loaded for. A row of another file's history does nothing but say so. */
	const fileOf = (row: { forPath: string }): string | null => {
		if (stillFor(row.forPath, activePath())) return row.forPath;
		// The one that is open can have the same name, in another folder: then each is named with its place.
		const alike = baseName(row.forPath) === baseName(activePath() ?? "");
		notify(`That entry is from the history of ${alike ? relativeInWorkspace(row.forPath) : baseName(row.forPath)}, which is not the file that is open now.`);
		return null;
	};

	const when = (time: number) => new Date(time).toLocaleString();
	const shortDay = (time: number) => new Date(time).toLocaleDateString();
	const shortTime = (time: number) => {
		const d = new Date(time);
		if (Number.isNaN(d.getTime())) return "";
		const now = new Date();
		const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
		const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
		return sameDay ? hm : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${hm}`;
	};
	const size = (bytes: number) => formatByteSize(bytes);

	const snapToRev = (snap: Loaded<Snapshot>): HistoryRev => ({
		kind: "snapshot",
		id: snap.id,
		time: snap.time,
		seq: snapshotSeq(snap.id),
		label: snap.label?.trim() ? `${snap.label.trim()} (${shortTime(snap.time)})` : `${sourceTitle(snap)} ${shortTime(snap.time)}`,
		key: `snap:${snap.id}`,
		forPath: snap.forPath,
	});

	const commitToRev = (commit: Loaded<GitCommit>): HistoryRev => {
		const idx = gitCommits().findIndex((c) => c.sha === commit.sha);
		return {
			kind: "commit",
			sha: commit.sha,
			shortSha: commit.shortSha,
			time: commit.time,
			seq: idx >= 0 ? -(idx + 1) : -1,
			subject: commit.subject,
			repoPath: commit.path,
			label: commit.shortSha,
			key: `git:${commit.sha}`,
			forPath: commit.forPath,
			root: commit.root,
		};
	};

	const itemToRev = (item: TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>): HistoryRev =>
		item.kind === "snapshot" ? snapToRev(item.snap) : commitToRev(item.commit);

	// Reconcile Compare Base against refreshed timeline (clears deleted peer snapshots & updates labels; C3-D7).
	createEffect(
		() => [baseRev(), allTimeline(), reading()] as const,
		([base, all, isLoading]) => {
			if (!base || isLoading) return;
			const next = reconcileBaseRev(base, all, isLoading, (item) => itemToRev(item).label);
			if (next !== base) setBaseRev(next);
		},
	);

	const loadRevText = async (path: string, rev: HistoryRev): Promise<string | null> => {
		const cacheKey = `${path}\0${rev.key}`;
		if (revCache.has(cacheKey)) return revCache.get(cacheKey)!;
		const startGen = revCacheGen;
		const startEpoch = workspaceResetEpoch();
		const text = rev.kind === "snapshot" ? await backend.snapshot(path, rev.id) : await backend.gitShow(path, rev.sha, rev.repoPath, rev.root);
		if (
			text !== null &&
			!disposed &&
			revCacheGen === startGen &&
			workspaceResetEpoch() === startEpoch &&
			untrack(activePath) === path
		) {
			if (revCache.size > 60) {
				const oldestKey = revCache.keys().next().value;
				if (oldestKey !== undefined) revCache.delete(oldestKey);
			}
			revCache.set(cacheKey, text);
		}
		return text;
	};

	const scrollRowIntoView = (key: string) => {
		if (!listEl) return;
		const target = listEl.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
		target?.scrollIntoView({ block: "nearest" });
	};

	const openOwn = async (open: () => Promise<boolean>): Promise<boolean> => {
		const opened = await reviewTracker.open(open, currentReviewSync);
		// Not opened, and what was in front may have given way to another panel's meanwhile.
		if (!opened && !disposed && reviewTracker.syncExternalReview(currentReviewSync())) setScrubKey(null);
		return opened;
	};
	const openHistoryComparison = (input: ComparisonInput): Promise<boolean> => openOwn(() => openComparison(input));

	const openRestoreReview = (opts: {
		title: string;
		path: string;
		effect: string;
		original: string;
		proposed: string;
		leftLabel: string;
		acceptLabel: string;
		language: string;
		doc: NonNullable<ReturnType<typeof activeDoc>>;
		docVersion: number;
		restoredMessage: string;
	}): Promise<boolean> => {
		const { path, doc, docVersion } = opts;
		const openEpoch = workspaceResetEpoch();
		const nextReview: Review = {
			title: opts.title,
			path,
			effect: opts.effect,
			original: opts.original,
			proposed: opts.proposed,
			sides: { left: opts.leftLabel, right: "Current" },
			acceptSide: "original",
			replaceable: true,
			language: opts.language,
			acceptLabel: opts.acceptLabel,
			rejectLabel: "Close",
			onAccept: async (restored) => {
				if (workspaceResetEpoch() !== openEpoch || doc.model.isDisposed() || documents.get(path) !== doc || doc.binary) {
					throw new Error(`${baseName(path)} is no longer open as text.`);
				}
				if (doc.model.getVersionId() !== docVersion) {
					throw new Error(`${baseName(path)} changed while the review was open. Reopen the revision to review against the latest text.`);
				}
				const beforeRestore = doc.model.getValue();
				if (!applyText(path, restored)) {
					throw new Error(`Could not restore ${baseName(path)} because the editor buffer is no longer available.`);
				}
				if (beforeRestore !== restored && !isPathReadOnly(path)) {
					await backend.historyKeep(path, beforeRestore, "restore").catch(() => {});
					if (workspaceResetEpoch() !== openEpoch) return;
					historyChanged.fire(path);
				}
				if (workspaceResetEpoch() !== openEpoch) return;
				reviewTracker.clearIfOwned(nextReview);
				if (!disposed) setScrubKey(null);
				notify(opts.restoredMessage);
			},
			onReject: () => {
				if (reviewTracker.clearIfOwned(nextReview) && !disposed) {
					setScrubKey(null);
				}
			},
		};
		return openOwn(() => openReview(nextReview));
	};

	/** Compares an older local snapshot (left) against the current editor buffer (right), with one-click Restore. */
	const showSnapshot = async (snap: Loaded<Snapshot>) => {
		const path = fileOf(snap);
		if (!path || disposed) return;
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) return notify("Open the file again to see its snapshots.", "error");
		if (doc.binary) return notify(`${baseName(path)} is not text: there is nothing of it to compare.`);
		const docVersion = doc.model.getVersionId();
		const currentText = doc.model.getValue();
		const rev = snapToRev(snap);
		try {
			const text = await loadRevText(path, rev);
			if (text === null) return;
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || doc.binary) return;
			if (doc.model.getVersionId() !== docVersion) {
				notify(`${baseName(path)} changed while loading the snapshot. Try again.`);
				return;
			}
			const opened = await openRestoreReview({
				title: `${rev.label} vs Current`,
				path,
				effect: "Left is the older snapshot; right is your current buffer. Restoring puts the snapshot into the editor as one undoable edit; nothing is saved until you save.",
				original: text,
				proposed: currentText,
				leftLabel: rev.label,
				acceptLabel: "Restore this snapshot",
				language: doc.model.getLanguageId(),
				doc,
				docVersion,
				restoredMessage: "Snapshot restored into the editor. Save to keep it; undo to go back.",
			});
			if (!opened || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			setScrubMode("current");
			setScrubKey(rev.key);
		} catch (e: any) {
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			notify(`The snapshot of ${when(snap.time)} could not be opened: ${String(e?.message ?? e)}`, "error");
		}
	};

	/** Compares an older Git commit (left) against the current editor buffer (right), with one-click Restore. */
	const showCommitVsCurrent = async (commit: Loaded<GitCommit>) => {
		const path = fileOf(commit);
		if (!path || disposed) return;
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) return notify("Open the file again to inspect its Git history.", "error");
		if (doc.binary) return notify(`${baseName(path)} is not text: there is nothing of it to compare.`);
		const docVersion = doc.model.getVersionId();
		const currentText = doc.model.getValue();
		const rev = commitToRev(commit);
		try {
			const historical = await loadRevText(path, rev);
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || doc.binary) return;
			if (doc.model.getVersionId() !== docVersion) {
				notify(`${baseName(path)} changed while loading commit ${commit.shortSha}. Try again.`);
				return;
			}
			if (historical === null) {
				notify(`Could not read ${baseName(path)} at commit ${commit.shortSha}.`, "error");
				return;
			}
			const opened = await openRestoreReview({
				title: `${commit.shortSha}: ${commit.subject} (${shortDay(commit.time)})`,
				path,
				effect: `Left is commit ${commit.shortSha}; right is your current buffer. Restoring puts ${commit.shortSha} into the editor as one undoable edit; nothing is saved until you save.`,
				original: historical,
				proposed: currentText,
				leftLabel: commit.shortSha,
				acceptLabel: `Restore ${commit.shortSha}`,
				language: doc.model.getLanguageId(),
				doc,
				docVersion,
				restoredMessage: `Restored ${baseName(path)} from ${commit.shortSha} into the editor. Save to keep it; undo to go back.`,
			});
			if (!opened || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			setScrubMode("current");
			setScrubKey(rev.key);
		} catch (e: any) {
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			notify(`Could not load commit ${commit.shortSha}: ${String(e?.message ?? e)}`, "error");
		}
	};

	/** Opens what a single Git commit changed (`sha~1` on left vs `sha` on right). */
	const showCommitDiff = async (commit: Loaded<GitCommit>) => {
		const path = fileOf(commit);
		if (!path || disposed) return;
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) return notify("Open the file again to inspect its Git history.", "error");
		if (doc.binary) return notify(`${baseName(path)} is not text: there is nothing of it to compare.`);
		try {
			const { before, after } = await backend.gitCommitFile(path, commit.sha, commit.path, undefined, commit.root);
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || documents.get(path) !== doc || doc.binary) return;
			if (before === null && after === null) {
				notify(`Could not read text diff for ${baseName(path)} at commit ${commit.shortSha}.`, "error");
				return;
			}
			const opened = await openHistoryComparison({
				title: `${commit.shortSha}: ${commit.subject}`,
				path,
				before: before ?? "",
				after: after ?? "",
				beforeLabel: before === null ? "(not in parent)" : `${commit.shortSha}~1`,
				afterLabel: after === null ? "(deleted)" : commit.shortSha,
				language: doc.model.getLanguageId(),
				effect: `Changes introduced by commit ${commit.shortSha} (${shortDay(commit.time)}). Nothing here changes the file.`,
			});
			if (!opened || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			setScrubMode("step");
			setScrubKey(`git:${commit.sha}`);
		} catch (e: any) {
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			notify(`Could not load diff for commit ${commit.shortSha}: ${String(e?.message ?? e)}`, "error");
		}
	};

	/** Compares any two selected snapshots or Git commits chronologically (older on left, newer on right). */
	const compareTwoRevs = async (a: HistoryRev, b: HistoryRev) => {
		const path = fileOf(a);
		if (!path) return;
		if (b.forPath !== path) return notify("Choose a revision of the same file to compare with.");
		if (disposed) return;
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) return notify("Open the file again to compare revisions.", "error");
		if (doc.binary) return notify(`${baseName(path)} is not text: there is nothing of it to compare.`);
		if (a.key === b.key) return notify("Choose a different revision to compare with.");
		const [older, newer] = orderRevisionsChronologically(a, b);
		try {
			const [before, after] = await Promise.all([loadRevText(path, older), loadRevText(path, newer)]);
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || documents.get(path) !== doc || doc.binary) return;
			if (before === null || after === null) {
				notify(`Could not read both revisions (${older.label} and ${newer.label}) as text.`, "error");
				return;
			}
			const opened = await openHistoryComparison({
				title: `${older.label} vs ${newer.label}`,
				path,
				before,
				after,
				beforeLabel: older.label,
				afterLabel: newer.label,
				language: doc.model.getLanguageId(),
				effect: `Comparing ${older.label} (older) with ${newer.label} (newer). Nothing here changes the file.`,
			});
			if (!opened || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			setBaseRev(null);
		} catch (e: any) {
			if (disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return;
			notify(`Could not compare ${older.label} and ${newer.label}: ${String(e?.message ?? e)}`, "error");
		}
	};

	/** Renders the requested scrubber index (0..N-1 = revision, N = Current) inside ReviewView. */
	const renderScrubAt = async (index: number, mode = scrubMode()): Promise<boolean> => {
		if (disposed) return false;
		const path = currentPath();
		const list = chronological();
		if (!path || !list.length) return false;
		const clamped = Math.max(0, Math.min(list.length, index));
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) {
			notify("Open the file again to scrub its history.", "error");
			return false;
		}
		if (doc.binary) {
			notify(`${baseName(path)} is not text: there is nothing of it to scrub.`);
			return false;
		}

		const seq = ++scrubSeq;
		const startEpoch = workspaceResetEpoch();

		// Rightmost position (`Current`)
		if (clamped >= list.length) {
			if (mode === "current") {
				closeOwnHistoryReview();
				// "Newer" is greyed out only once the comparison is gone. Both at once, the script had the keyboard, and the
				// next press of the blank was typed into it.
				await Promise.resolve();
				if (disposed || seq !== scrubSeq) return false;
				setScrubKey(null);
				return true;
			}
			// Step mode at `Current`: diff latest revision -> Current buffer.
			const latestItem = list[list.length - 1]!;
			const latestRev = itemToRev(latestItem);
			setScrubBusy(true);
			try {
				const before = await loadRevText(path, latestRev);
				if (disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || doc.binary) return false;
				if (before === null) return false;
				const opened = await openHistoryComparison({
					title: `Time travel: ${latestRev.label} → Current`,
					path,
					before,
					after: doc.model.getValue(),
					beforeLabel: latestRev.label,
					afterLabel: "Current",
					language: doc.model.getLanguageId(),
					effect: `Step ${list.length + 1} of ${list.length + 1}: changes since ${latestRev.label}. Nothing here changes the file.`,
				});
				if (!opened || disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return false;
				setScrubKey("current");
				return true;
			} catch (e: any) {
				if (!disposed && seq === scrubSeq && workspaceResetEpoch() === startEpoch && activePath() === path) notify(`Could not load revision: ${String(e?.message ?? e)}`, "error");
				return false;
			} finally {
				if (!disposed && seq === scrubSeq) setScrubBusy(false);
			}
		}

		const targetItem = list[clamped]!;
		const targetRev = itemToRev(targetItem);
		setScrubBusy(true);

		const docVersion = doc.model.getVersionId();
		const currentText = doc.model.getValue();

		try {
			if (mode === "current") {
				const historical = await loadRevText(path, targetRev);
				if (disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || doc.binary) return false;
				if (historical === null) {
					notify(`Could not read ${baseName(path)} at ${targetRev.label}.`, "error");
					return false;
				}
				if (doc.model.getVersionId() !== docVersion) {
					notify(`${baseName(path)} changed while loading ${targetRev.label}. Try again.`);
					return false;
				}
				const isCommit = targetItem.kind === "commit";
				const opened = await openRestoreReview({
					title: `Time travel (${clamped + 1}/${list.length}): ${targetRev.label} vs Current`,
					path,
					effect: `Left is ${targetRev.label} (${when(targetRev.time)}); right is your current buffer. Restoring puts this revision into the editor as one undoable edit.`,
					original: historical,
					proposed: currentText,
					leftLabel: targetRev.label,
					acceptLabel: isCommit ? `Restore ${targetItem.commit.shortSha}` : "Restore this snapshot",
					language: doc.model.getLanguageId(),
					doc,
					docVersion,
					restoredMessage: isCommit
						? `Restored ${baseName(path)} from ${targetItem.commit.shortSha} into the editor. Save to keep it; undo to go back.`
						: "Snapshot restored into the editor. Save to keep it; undo to go back.",
				});
				if (!opened || disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return false;
				setScrubKey(targetRev.key);
				scrollRowIntoView(targetRev.key);
				return true;
			}

			// Step mode: diff immediate predecessor -> targetRev (or initial -> targetRev at index 0).
			const prevItem = clamped > 0 ? list[clamped - 1]! : null;
			const prevRev = prevItem ? itemToRev(prevItem) : null;
			const [before, after] = await Promise.all([
				prevRev ? loadRevText(path, prevRev) : Promise.resolve(""),
				loadRevText(path, targetRev),
			]);
			if (disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || doc.binary) return false;
			if (before === null || after === null) {
				notify(`Could not read ${targetRev.label} as text.`, "error");
				return false;
			}
			const opened = await openHistoryComparison({
				title: prevRev ? `Time travel (${clamped + 1}/${list.length}): ${prevRev.label} → ${targetRev.label}` : `Time travel (1/${list.length}): ${targetRev.label}`,
				path,
				before,
				after,
				beforeLabel: prevRev ? prevRev.label : "(earliest captured)",
				afterLabel: targetRev.label,
				language: doc.model.getLanguageId(),
				effect: prevRev
					? `Step ${clamped + 1} of ${list.length}: changes from ${prevRev.label} to ${targetRev.label} (${when(targetRev.time)}).`
					: `Step 1 of ${list.length}: earliest revision in this timeline (${when(targetRev.time)}).`,
			});
			if (!opened || disposed || seq !== scrubSeq || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed()) return false;
			setScrubKey(targetRev.key);
			scrollRowIntoView(targetRev.key);
			return true;
		} catch (e: any) {
			if (!disposed && seq === scrubSeq && workspaceResetEpoch() === startEpoch && activePath() === path) notify(`Could not load revision: ${String(e?.message ?? e)}`, "error");
			return false;
		} finally {
			if (!disposed && seq === scrubSeq) setScrubBusy(false);
		}
	};

	const scheduleScrub = (index: number, immediate = false) => {
		clearScrubTimer();
		if (disposed) return;
		const path = currentPath();
		const list = chronological();
		if (!path || !list.length) {
			syncSliderDom();
			return;
		}
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) {
			syncSliderDom();
			return notify("Open the file again to scrub its history.", "error");
		}
		if (doc.binary) {
			syncSliderDom();
			return notify(`${baseName(path)} is not text: there is nothing of it to scrub.`);
		}
		const clamped = Math.max(0, Math.min(list.length, index));
		const applyScrub = () => {
			if (disposed) return;
			const seqBefore = scrubSeq;
			void renderScrubAt(clamped).then((ok) => {
				if (!ok && !disposed && scrubTimer === null && scrubSeq <= seqBefore + 1) syncSliderDom();
			});
		};
		if (immediate) {
			applyScrub();
			return;
		}
		scrubTimer = setTimeout(() => {
			scrubTimer = null;
			applyScrub();
		}, 45);
	};

	/**
	 * What a click on a row shows, as in VS Code: a commit what it changed, a snapshot how it differs from the file now
	 * (which is how it is got back). With "Step" or "vs Current" pressed, both show that.
	 */
	const showRow = (item: TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>): Promise<void> => {
		const mode = chosenMode();
		if (item.kind === "commit") return mode === "current" ? showCommitVsCurrent(item.commit) : showCommitDiff(item.commit);
		if (mode !== "step") return showSnapshot(item.snap);
		const at = chronological().findIndex((each) => itemToRev(each).key === snapToRev(item.snap).key);
		return at < 0 ? showSnapshot(item.snap) : renderScrubAt(at, "step").then(() => undefined);
	};

	const switchScrubMode = (nextMode: ScrubMode) => {
		if (disposed) return;
		setChosenMode(nextMode);
		if (disposed || scrubMode() === nextMode) return;
		if (!hasActiveScrub()) {
			setScrubMode(nextMode);
			return;
		}
		void renderScrubAt(scrubberIndex(), nextMode).then((ok) => {
			if (ok && !disposed) setScrubMode(nextMode);
		});
	};

	const exitScrub = () => {
		clearScrubTimer();
		scrubSeq++;
		setScrubKey(null);
		setScrubBusy(false);
		closeOwnHistoryReview();
	};

	const compareBaseWithCurrent = async () => {
		const base = baseRev();
		if (!base) return;
		const prevRev = currentReviewSync();
		const clearIfOpened = () => {
			const nowRev = currentReviewSync();
			if (!disposed && Boolean(nowRev) && nowRev !== prevRev && baseRev()?.key === base.key) {
				setBaseRev(null);
			}
		};
		if (base.kind === "snapshot") {
			const snap = snapshots().find((s) => s.id === base.id);
			if (snap) {
				await showSnapshot(snap);
				clearIfOpened();
			}
		} else {
			const commit = gitCommits().find((c) => c.sha === base.sha);
			if (commit) {
				await showCommitVsCurrent(commit);
				clearIfOpened();
			}
		}
	};

	const saveCheckpoint = async () => {
		const path = currentPath();
		const root = snapshot(state).workspace?.root ?? "";
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		if (!inWorkspace(path, root) || !path) return;
		if (isReadOnlyNow(path)) return notify("Cannot save checkpoints for files in a read-only workspace folder.", "error");
		const doc = activeDoc();
		if (!doc || doc.model.isDisposed()) return notify("Open the file again to save a checkpoint.", "error");
		if (doc.binary) return notify(`${baseName(path)} is not text: checkpoints only apply to text files.`);
		const label = await ask(`Save pinned checkpoint for ${baseName(path)} (optional label)`, "");
		if (label === null || disposed) return;
		if (workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return void notify("Workspace changed — checkpoint cancelled.");
		if (isReadOnlyNow(path)) return void notify("Cannot save checkpoints for files in a read-only workspace folder.", "error");
		if (activePath() !== path || doc.model.isDisposed() || doc.binary) return;
		try {
			const saved = await backend.historyCheckpoint(path, doc.model.getValue(), label.trim() || undefined);
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			if (!saved) return notify(`Could not save a checkpoint for ${baseName(path)}.`, "error");
			clearRevCache(`${path}\0`);
			historyChanged.fire(path);
			if (activePath() === path) setVersion((v) => v + 1);
			notify(saved.label ? `Saved checkpoint "${saved.label}".` : `Saved pinned checkpoint for ${baseName(path)}.`);
		} catch (e: any) {
			if (!disposed) notify(`Could not save checkpoint: ${String(e?.message ?? e)}`, "error");
		}
	};

	const editSnapshotLabel = async (snap: Loaded<Snapshot>) => {
		const path = fileOf(snap);
		if (!path) return;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		if (isReadOnlyNow(path)) return notify("Cannot modify snapshot labels in a read-only workspace folder.", "error");
		const next = await ask(`Label for snapshot (${shortTime(snap.time)})`, snap.label ?? "");
		if (next === null || disposed) return;
		if (workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return void notify("Workspace changed — label update cancelled.");
		if (isReadOnlyNow(path)) return void notify("Cannot modify snapshot labels in a read-only workspace folder.", "error");
		try {
			const ok = await backend.historyLabel(path, snap.id, next.trim() || null, snap.pinned ?? (next.trim() ? true : undefined));
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			if (ok) {
				historyChanged.fire(path);
				if (activePath() === path) setVersion((v) => v + 1);
			}
		} catch (e: any) {
			if (!disposed) notify(`Could not update snapshot label: ${String(e?.message ?? e)}`, "error");
		}
	};

	const togglePinSnapshot = async (snap: Loaded<Snapshot>) => {
		const path = fileOf(snap);
		if (!path) return;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		if (isReadOnlyNow(path)) return notify("Cannot pin or unpin snapshots in a read-only workspace folder.", "error");
		const nextPinned = !snap.pinned;
		try {
			const ok = await backend.historyLabel(path, snap.id, snap.label ?? null, nextPinned);
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			if (ok) {
				historyChanged.fire(path);
				if (activePath() === path) setVersion((v) => v + 1);
				notify(nextPinned ? "Snapshot pinned (protected from automatic cleanup)." : "Snapshot unpinned.");
			}
		} catch (e: any) {
			if (!disposed) notify(`Could not update pin state: ${String(e?.message ?? e)}`, "error");
		}
	};

	const deleteSnapshot = async (snap: Loaded<Snapshot>) => {
		const path = fileOf(snap);
		if (!path) return;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		if (isReadOnlyNow(path)) return notify("Cannot delete snapshots in a read-only workspace folder.", "error");
		const picked = await choose(`Delete snapshot "${sourceTitle(snap)}" (${when(snap.time)})? This cannot be undone.`, ["Delete snapshot"], { danger: "Delete snapshot" });
		if (picked !== "Delete snapshot" || disposed) return;
		if (workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return void notify("Workspace changed — snapshot deletion cancelled.");
		if (isReadOnlyNow(path)) return void notify("Cannot delete snapshots in a read-only workspace folder.", "error");
		try {
			const ok = await backend.historyDelete(path, snap.id);
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			if (ok) {
				revCacheGen++;
				revCache.delete(`${path}\0snap:${snap.id}`);
				if (activePath() === path) {
					if (baseRev()?.key === `snap:${snap.id}`) setBaseRev(null);
					if (scrubKey() === `snap:${snap.id}`) exitScrub();
					setVersion((v) => v + 1);
				}
				historyChanged.fire(path);
				notify("Snapshot deleted.");
			}
		} catch (e: any) {
			if (!disposed) notify(`Could not delete snapshot: ${String(e?.message ?? e)}`, "error");
		}
	};

	const clearFileHistory = async (keepPinned: boolean) => {
		const path = currentPath();
		const root = snapshot(state).workspace?.root ?? "";
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		if (!inWorkspace(path, root) || !path) return;
		if (isReadOnlyNow(path)) return notify("Cannot clear history for files in a read-only workspace folder.", "error");
		const prompt = keepPinned
			? `Clear unpinned local snapshots for ${baseName(path)}? Pinned checkpoints will be kept.`
			: `Clear ALL local snapshots (including pinned checkpoints) for ${baseName(path)}? This cannot be undone.`;
		const button = keepPinned ? "Clear unpinned" : "Clear all";
		const picked = await choose(prompt, [button], { danger: button });
		if (picked !== button || disposed) return;
		if (workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return void notify("Workspace changed — file history clear cancelled.");
		if (isReadOnlyNow(path)) return void notify("Cannot clear history for files in a read-only workspace folder.", "error");
		try {
			const count = await backend.historyClear(path, keepPinned);
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			clearRevCache(`${path}\0`);
			if (activePath() === path) {
				setBaseRev(null);
				exitScrub();
				setVersion((v) => v + 1);
			}
			historyChanged.fire(path);
			notify(count ? `Removed ${count} local ${count === 1 ? "snapshot" : "snapshots"} for ${baseName(path)}.` : "No snapshots to remove.");
		} catch (e: any) {
			if (!disposed) notify(`Could not clear history: ${String(e?.message ?? e)}`, "error");
		}
	};

	const clearWorkspaceHistory = async () => {
		const startEpoch = workspaceResetEpoch();
		const startWsKey = currentWsKey();
		const startFolderSig = currentFolderSig();
		if (!canClearWsNow()) return notify("All workspace folders are read-only.", "error");
		const picked = await choose(
			"Clear unpinned local snapshots across writable workspace folders? Pinned checkpoints will be kept.",
			["Clear workspace history"],
			{ danger: "Clear workspace history" },
		);
		if (picked !== "Clear workspace history" || disposed) return;
		if (workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey || currentFolderSig() !== startFolderSig) {
			return void notify("Workspace changed — local history clear cancelled.");
		}
		if (!canClearWsNow()) return void notify("All workspace folders are read-only.", "error");
		try {
			const count = await backend.historyClear(undefined, true);
			if (disposed || workspaceResetEpoch() !== startEpoch || currentWsKey() !== startWsKey) return;
			historyChanged.fire("");
			notify(count ? `Removed ${count} unpinned local ${count === 1 ? "snapshot" : "snapshots"} from workspace history.` : "No unpinned snapshots to remove.");
		} catch (e: any) {
			if (!disposed) notify(`Could not clear workspace history: ${String(e?.message ?? e)}`, "error");
		}
	};

	const refreshAll = () => {
		clearRevCache();
		setVersion((v) => v + 1);
		void refreshGit();
	};

	const openSnapshotMenu = async (snap: Loaded<Snapshot>, at: Point) => {
		const path = fileOf(snap);
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!path || !doc || doc.model.isDisposed()) return;
		const rev = snapToRev(snap);
		const base = baseRev();
		const timeline = allTimeline();
		const idx = timeline.findIndex((item) => item.key === rev.key);
		const olderItem = idx >= 0 && idx + 1 < timeline.length ? timeline[idx + 1]! : null;

		const CMP_CURRENT = "Compare with current";
		const CMP_PREV = olderItem ? "Compare with previous revision" : "";
		const CMP_BASE = base && base.key !== rev.key ? `Compare with ${base.label}` : "";
		const EDIT_LABEL = snap.label ? "Edit label…" : "Add label…";
		const TOGGLE_PIN = snap.pinned ? "Unpin checkpoint" : "Pin checkpoint";
		const SET_BASE = base?.key === rev.key ? "Clear compare base" : "Compare with… (select as base)";
		const DELETE = "Delete snapshot…";
		const readOnly = isPathReadOnly(path);
		const entries: RowMenuEntry[] = readOnly
			? [
					CMP_CURRENT,
					...(CMP_PREV ? [CMP_PREV] : []),
					...(CMP_BASE ? [CMP_BASE] : []),
					"separator",
					SET_BASE,
				]
			: [
					CMP_CURRENT,
					...(CMP_PREV ? [CMP_PREV] : []),
					...(CMP_BASE ? [CMP_BASE] : []),
					"separator",
					EDIT_LABEL,
					TOGGLE_PIN,
					SET_BASE,
					"separator",
					DELETE,
				];
		const picked = await chooseFromMenu(rev.label, entries, at);
		if (!picked || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || documents.get(path) !== doc) return;
		if (picked === CMP_CURRENT) void showSnapshot(snap);
		else if (CMP_PREV && picked === CMP_PREV && olderItem) void compareTwoRevs(itemToRev(olderItem), rev);
		else if (CMP_BASE && picked === CMP_BASE && base) void compareTwoRevs(base, rev);
		else if (picked === EDIT_LABEL) void editSnapshotLabel(snap);
		else if (picked === TOGGLE_PIN) void togglePinSnapshot(snap);
		else if (picked === SET_BASE) setBaseRev(base?.key === rev.key ? null : rev);
		else if (picked === DELETE) void deleteSnapshot(snap);
	};

	const openCommitMenu = async (commit: Loaded<GitCommit>, at: Point) => {
		const path = fileOf(commit);
		const startEpoch = workspaceResetEpoch();
		const doc = activeDoc();
		if (!path || !doc || doc.model.isDisposed()) return;
		const rev = commitToRev(commit);
		const base = baseRev();
		const COMMIT_DIFF = `View commit diff (${commit.shortSha}~1..${commit.shortSha})`;
		const CMP_CURRENT = "Compare with current";
		const CMP_BASE = base && base.key !== rev.key ? `Compare with ${base.label}` : "";
		const SET_BASE = base?.key === rev.key ? "Clear compare base" : "Compare with… (select as base)";
		const entries: RowMenuEntry[] = [
			COMMIT_DIFF,
			CMP_CURRENT,
			...(CMP_BASE ? [CMP_BASE] : []),
			"separator",
			SET_BASE,
		];
		const picked = await chooseFromMenu(`${commit.shortSha}: ${commit.subject}`, entries, at);
		if (!picked || disposed || workspaceResetEpoch() !== startEpoch || activePath() !== path || doc.model.isDisposed() || documents.get(path) !== doc) return;
		if (picked === COMMIT_DIFF) void showCommitDiff(commit);
		else if (picked === CMP_CURRENT) void showCommitVsCurrent(commit);
		else if (CMP_BASE && picked === CMP_BASE && base) void compareTwoRevs(base, rev);
		else if (picked === SET_BASE) setBaseRev(base?.key === rev.key ? null : rev);
	};

	const filterMenuItems = (): MenuItem[] => {
		const all = allTimeline();
		const localCount = snapshots().length;
		const gitCount = gitCommits().length;
		const pinnedCount = snapshots().filter((s) => s.pinned).length;
		const countSource = (src: NonNullable<Snapshot["source"]>) => snapshots().filter((s) => (s.source ?? "save") === src).length;
		const items: MenuItem[] = [
			{ label: `All entries (${all.length})`, checked: filter() === "all", run: () => setFilter("all") },
			{ label: `Local snapshots (${localCount})`, checked: filter() === "local", run: () => setFilter("local") },
			{ label: `Git commits (${gitCount})`, checked: filter() === "git", run: () => setFilter("git") },
			{ label: `Pinned checkpoints (${pinnedCount})`, checked: filter() === "pinned", run: () => setFilter("pinned") },
			"separator",
			{ label: `File Saved (${countSource("save")})`, checked: filter() === "save", run: () => setFilter("save") },
			{ label: `Before Discard (${countSource("discard")})`, checked: filter() === "discard", run: () => setFilter("discard") },
			{ label: `Before Replace (${countSource("replace")})`, checked: filter() === "replace", run: () => setFilter("replace") },
			{ label: `Before Import (${countSource("import")})`, checked: filter() === "import", run: () => setFilter("import") },
			{ label: `Before Restore (${countSource("restore")})`, checked: filter() === "restore", run: () => setFilter("restore") },
			{ label: `Manual Checkpoints (${countSource("manual")})`, checked: filter() === "manual", run: () => setFilter("manual") },
		];
		if (filter() !== "all") {
			items.push("separator", { label: "Clear Filter", run: () => setFilter("all") });
		}
		return items;
	};

	const moreMenuItems = (): MenuItem[] => {
		const st = activeStats();
		const hasFile = isWorkspaceFile();
		const ro = isReadOnlyFile();
		const hasSnaps = snapshots().length > 0;
		const hasWorkspaceSnaps = (st?.workspaceSnapshots ?? 0) > 0;
		return [
			{ label: formatStorageSummary(st), disabled: true, run: () => {} },
			{ label: formatWorkspaceStorageSummary(st), disabled: true, run: () => {} },
			"separator",
			{ label: "Save Checkpoint…", disabled: !hasFile || ro, run: () => void saveCheckpoint() },
			{ label: "Clear Unpinned File History…", disabled: !hasFile || !hasSnaps || ro, run: () => void clearFileHistory(true) },
			{ label: "Clear All File History…", disabled: !hasFile || !hasSnaps || ro, run: () => void clearFileHistory(false) },
			"separator",
			{ label: "Clear Unpinned Workspace History…", disabled: !hasWorkspaceSnaps || !canClearWorkspaceHistory(), run: () => void clearWorkspaceHistory() },
		];
	};

	const activeCaption = createMemo(() => {
		const list = chronological();
		const key = scrubKey();
		if (!list.length) return "";
		if (!key) {
			return `At Current · ${list.length} ${list.length === 1 ? "revision" : "revisions"}`;
		}
		if (key === "current") {
			return `Latest → Current`;
		}
		const item = activeScrubItem();
		if (!item) return `At Current`;
		const title = item.kind === "snapshot" ? sourceTitle(item.snap) : item.commit.subject || item.commit.shortSha;
		return `${title} · ${formatRelativeTime(item.time)}`;
	});

	props?.onControllerForTest?.({
		snapshots,
		gitCommits,
		allTimeline,
		visibleTimeline,
		chronological,
		filter,
		setFilter,
		scrubMode,
		scrubKey,
		scrubberIndex,
		hasActiveScrub,
		baseRev,
		setBaseRev,
		isWorkspaceFile,
		isReadOnlyFile,
		canClearWorkspaceHistory,
		activeCaption,
		historyError,
		activeStats,
		filterMenuItems,
		moreMenuItems,
		attachSlider: (el) => {
			sliderEl = el;
		},
		snapToRev,
		commitToRev,
		showSnapshot,
		showCommitVsCurrent,
		showCommitDiff,
		showRow,
		compareTwoRevs,
		compareBaseWithCurrent,
		scheduleScrub,
		switchScrubMode,
		exitScrub,
		saveCheckpoint,
		editSnapshotLabel,
		togglePinSnapshot,
		deleteSnapshot,
		clearFileHistory,
		clearWorkspaceHistory,
		refreshAll,
		openSnapshotMenu,
		openCommitMenu,
	});

	return (
		<div class="panel-body history-panel" data-panel="history">
			<div class="panel-title">
				<span>Timeline</span>
				<div class="history-title-actions">
					<button
						type="button"
						title={isReadOnlyFile() ? "Read-only folder (checkpoints disabled)" : "Save Pinned Checkpoint…"}
						aria-label="Save Pinned Checkpoint"
						disabled={!isWorkspaceFile() || isReadOnlyFile()}
						onClick={() => void saveCheckpoint()}
					>
						<Icon name="bookmark" />
					</button>
					<Menu
						floating
						class={filter() !== "all" ? "docs-filter-menu on" : "docs-filter-menu"}
						label={filter() !== "all" ? `Filter timeline: ${filterLabel(filter())}` : "Filter timeline"}
						title={filter() !== "all" ? `Filter: ${filterLabel(filter())}` : "Filter Timeline"}
						items={filterMenuItems}
					>
						<Icon name={filter() !== "all" ? "filter-filled" : "filter"} />
					</Menu>
					<button
						type="button"
						title="Refresh Timeline"
						aria-label="Refresh Timeline"
						onClick={refreshAll}
					>
						<Icon name="refresh" />
					</button>
					<Menu floating label="More Timeline Actions" title="More Actions…" items={moreMenuItems}>
						<Icon name="ellipsis" />
					</Menu>
				</div>
			</div>

			<Show when={filter() !== "all"}>
				<div class="history-filter-chips">
					<button
						type="button"
						class="docs-tag-active"
						title="Clear timeline filter"
						onClick={() => setFilter("all")}
					>
						<span>{filterLabel(filter())}</span>
						<Icon name="close" />
					</button>
				</div>
			</Show>

			<Show when={isReadOnlyFile()}>
				<ReadOnlyLine what="folder" off="Changes can be compared and played back. Restoring, checkpoints and deleting are off." />
			</Show>

			<Show when={activePath()} fallback={<p class="hint">No file open. Open a file to inspect its local snapshots, Git commits, and time-travel scrubber.</p>}>
				{(openPath) => (
					<>
						<Show when={baseRev()}>
							{(base) => (
								<div class="history-base-banner" role="status">
									<Icon name="diff" />
									<span class="history-base-text">
										Base: <strong>{base().label}</strong> — pick another revision
									</span>
									<button type="button" class="link" onClick={compareBaseWithCurrent}>
										vs Current
									</button>
									<button type="button" class="link" onClick={() => setBaseRev(null)}>
										Cancel
									</button>
								</div>
							)}
						</Show>

						<Show when={historyError()}>
							<p class="hint warn" role="alert">
								The snapshots of {baseName(openPath())} could not be read: {historyError()}
							</p>
						</Show>

						<Show when={chronological().length > 0}>
							<div class="history-scrubber" role="region" aria-label={`Time-travel scrubber for ${baseName(openPath())}`}>
								<div class="history-scrubber-head">
									<span class="history-scrubber-title">
										<Icon name="history" />
										<span>{scrubberHeaderText(scrubKey(), scrubberIndex(), chronological().length)}</span>
									</span>
									<div class="history-mode-toggle" role="group" aria-label="Time-travel diff mode">
										<button
											type="button"
											class={scrubMode() === "step" ? "on" : undefined}
											aria-pressed={scrubMode() === "step" ? "true" : "false"}
											title="Show incremental changes at each revision (previous → revision)"
											onClick={() => switchScrubMode("step")}
										>
											Step
										</button>
										<button
											type="button"
											class={scrubMode() === "current" ? "on" : undefined}
											aria-pressed={scrubMode() === "current" ? "true" : "false"}
											title="Compare scrubbed revision against your current buffer with one-click Restore"
											onClick={() => switchScrubMode("current")}
										>
											vs Current
										</button>
									</div>
								</div>
								<div class="history-scrubber-track">
									<button
										type="button"
										class="history-step-btn"
										data-steps=""
										title="Step backward to older revision"
										aria-label="Older revision"
										disabled={scrubberIndex() <= 0}
										onClick={() => scheduleScrub(scrubberIndex() - 1, true)}
									>
										<Icon name="chevron-left" />
									</button>
									<input
										ref={sliderEl}
										type="range"
										class="history-slider"
										min={0}
										max={chronological().length}
										step={1}
										value={scrubberIndex()}
										aria-label="Scrub through file revisions from oldest to current"
										aria-valuetext={activeCaption()}
										onInput={(e) => scheduleScrub(Number(e.currentTarget.value), false)}
									/>
									<button
										type="button"
										class="history-step-btn"
										data-steps=""
										title="Step forward to newer revision"
										aria-label="Newer revision"
										disabled={scrubberIndex() >= chronological().length}
										onClick={() => scheduleScrub(scrubberIndex() + 1, true)}
									>
										<Icon name="chevron-right" />
									</button>
								</div>
								<div class="history-scrubber-foot">
									<span class="history-scrubber-caption" title={activeCaption()}>
										{scrubBusy() ? "Loading revision…" : activeCaption()}
									</span>
									<Show when={hasActiveScrub()}>
										<button type="button" class="link history-scrub-exit" onClick={exitScrub}>
											Exit
										</button>
									</Show>
								</div>
							</div>
						</Show>

						<Show
							when={visibleTimeline().length > 0}
							fallback={
								<p class="hint">
									{reading()
										? "Reading timeline…"
										: allTimeline().length > 0
											? `No entries match "${filterLabel(filter())}".`
											: `No local snapshots or Git commits for ${baseName(openPath())} yet.`}
								</p>
							}
						>
							<div class="history-list-wrap" ref={listEl}>
								<Rows role="listbox" label={`History of ${baseName(openPath())}`}>
									<For each={dayGroups()}>
										{(group) => (
											<div class="history-day-group" role="group" aria-label={group.label}>
												<div class="history-day-head" aria-hidden="true">
													<span class="history-day-label">{group.label}</span>
													<span class="history-day-count">{group.items.length}</span>
												</div>
												<For each={group.items}>
													{(item) => {
														if (item.kind === "snapshot") {
															const snap = item.snap;
															const rev = () => snapToRev(snap);
															const isBase = () => baseRev()?.key === rev().key;
															const otherBase = () => {
																const b = baseRev();
																return b && !isBase() ? b : null;
															};
															const isScrubbing = () => scrubKey() === rev().key;
															const delta = () => formatLineDelta(snap.added, snap.removed);
															const sub = () => sourceSubtitle(snap);
															const isSafety = () =>
																snap.source === "discard" ||
																snap.source === "replace" ||
																snap.source === "import" ||
																snap.source === "restore";
															return (
																<Row
																	class={`tree-row history-row${isScrubbing() ? " scrubbing" : ""}${snap.pinned ? " pinned" : ""}${otherBase() ? " comparing-other" : ""}`}
																	key={rev().key}
																	selected={isBase() || isScrubbing()}
																	title={`${sourceTitle(snap)}${sub() ? ` (${sub()})` : ""}\n${when(snap.time)} · ${size(snap.size)}\n${
																		(() => {
																			const b = baseRev();
																			if (!b) return `${chosenMode() === "step" ? "Click for what changed here" : "Click to compare with the file now, and to restore it"}; right-click for label, pin, compare, or delete.`;
																			return isBase()
																				? "Click or press Enter to clear compare base."
																				: `Click or press Enter to compare with ${b.label}.`;
																		})()
																	}`}
																	onActivate={() => {
																		const b = baseRev();
																		const action = resolveRowActivation(b, rev().key);
																		if (action === "clear-base") setBaseRev(null);
																		else if (action === "compare-base" && b) void compareTwoRevs(b, rev());
																		else void showRow({ kind: "snapshot", snap } as TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>);
																	}}
																	onMenu={(at) => void openSnapshotMenu(snap, at)}
																>
																	<span class="history-rail" aria-hidden="true">
																		<Show
																			when={snap.pinned}
																			fallback={
																				<span
																					class={`snap-dot${isSafety() ? " safety" : ""}${snap.source === "manual" ? " manual" : ""}`}
																				/>
																			}
																		>
																			<Icon name="pinned" class="history-pin-icon" />
																		</Show>
																	</span>
																	<span class="history-main">
																		<span class="label">{sourceTitle(snap)}</span>
																		<Show when={sub()}>
																			<span class="history-sub">{sub()}</span>
																		</Show>
																		<Show when={isBase()}>
																			<span class="history-base-pill">Base</span>
																		</Show>
																	</span>
																	<span class="history-meta">
																		<Show when={delta()}>
																			{(d) => (
																				<span class="history-delta">
																					<Show when={d().addedText}>
																						<span class="add">{d().addedText}</span>
																					</Show>
																					<Show when={d().removedText}>
																						<span class="del">{d().removedText}</span>
																					</Show>
																				</span>
																			)}
																		</Show>
																		<span class="history-time">{formatRelativeTime(snap.time)}</span>
																	</span>
																	<span
																		class="history-row-acts"
																		onClick={(e) => e.stopPropagation()}
																	>
																		<Show
																			when={otherBase()}
																			fallback={
																				<>
																					<Show when={!isReadOnlyFile()}>
																						<button
																							type="button"
																							tabindex={-1}
																							title={snap.pinned ? "Unpin checkpoint" : "Pin checkpoint"}
																							aria-label={snap.pinned ? `Unpin ${rev().label}` : `Pin ${rev().label}`}
																							onClick={() => void togglePinSnapshot(snap)}
																						>
																							<Icon name={snap.pinned ? "pinned" : "pin"} />
																						</button>
																					</Show>
																					<button
																						type="button"
																						tabindex={-1}
																						title={isBase() ? "Clear compare base" : "Compare with… (select as base)"}
																						aria-label={isBase() ? "Clear compare base" : `Select ${rev().label} as compare base`}
																						onClick={() => setBaseRev(isBase() ? null : rev())}
																					>
																						<Icon name={isBase() ? "close" : "diff"} />
																					</button>
																					<Show when={!isReadOnlyFile()}>
																						<button
																							type="button"
																							tabindex={-1}
																							title="Delete snapshot…"
																							aria-label={`Delete ${rev().label}`}
																							onClick={() => void deleteSnapshot(snap)}
																						>
																							<Icon name="trash" />
																						</button>
																					</Show>
																				</>
																			}
																		>
																			{(activeBase) => (
																				<button
																					type="button"
																					class="link history-compare-btn"
																					tabindex={-1}
																					title={`Compare ${activeBase().label} with ${rev().label}`}
																					onClick={() => void compareTwoRevs(activeBase(), rev())}
																				>
																					Compare
																				</button>
																			)}
																		</Show>
																	</span>
																</Row>
															);
														}

														const commit = item.commit;
														const rev = () => commitToRev(commit);
														const isBase = () => baseRev()?.key === rev().key;
														const otherBase = () => {
															const b = baseRev();
															return b && !isBase() ? b : null;
														};
														const isScrubbing = () => scrubKey() === rev().key;
														return (
															<Row
																class={`tree-row history-row history-commit${isScrubbing() ? " scrubbing" : ""}${otherBase() ? " comparing-other" : ""}`}
																key={rev().key}
																selected={isBase() || isScrubbing()}
																title={`${commit.shortSha} · ${commit.subject}\n${commit.author ? `${commit.author} · ` : ""}${when(commit.time)}\n${
																	(() => {
																		const b = baseRev();
																		if (!b) return `${chosenMode() === "current" ? "Click to compare with the file now" : `Click for what ${commit.shortSha} changed`}; right-click to compare or to restore.`;
																		return isBase()
																			? "Click or press Enter to clear compare base."
																			: `Click or press Enter to compare with ${b.label}.`;
																	})()
																}`}
																onActivate={() => {
																	const b = baseRev();
																	const action = resolveRowActivation(b, rev().key);
																	if (action === "clear-base") setBaseRev(null);
																	else if (action === "compare-base" && b) void compareTwoRevs(b, rev());
																	else void showRow({ kind: "commit", commit } as TimelineItem<Loaded<Snapshot>, Loaded<GitCommit>>);
																}}
																onMenu={(at) => void openCommitMenu(commit, at)}
															>
																<span class="history-rail" aria-hidden="true">
																	<Icon name="git-commit" class="history-commit-icon" />
																</span>
																<span class="history-main">
																	<span class="label">{commit.subject || commit.shortSha}</span>
																	<span class="history-sha">{commit.shortSha}</span>
																	<Show when={isBase()}>
																		<span class="history-base-pill">Base</span>
																	</Show>
																</span>
																<span class="history-meta">
																	<span class="history-time">{formatRelativeTime(commit.time)}</span>
																</span>
																<span
																	class="history-row-acts"
																	onClick={(e) => e.stopPropagation()}
																>
																	<Show
																		when={otherBase()}
																		fallback={
																			<>
																				<button
																					type="button"
																					tabindex={-1}
																					title={`Compare ${commit.shortSha} with the file now, and restore it`}
																					aria-label={`Compare ${commit.shortSha} with the file now`}
																					onClick={() => void showCommitVsCurrent(commit)}
																				>
																					<Icon name="split-horizontal" />
																				</button>
																				<button
																					type="button"
																					tabindex={-1}
																					title={isBase() ? "Clear compare base" : "Compare with… (select as base)"}
																					aria-label={isBase() ? "Clear compare base" : `Select ${commit.shortSha} as compare base`}
																					onClick={() => setBaseRev(isBase() ? null : rev())}
																				>
																					<Icon name={isBase() ? "close" : "diff"} />
																				</button>
																			</>
																		}
																	>
																		{(activeBase) => (
																			<button
																				type="button"
																				class="link history-compare-btn"
																				tabindex={-1}
																				title={`Compare ${activeBase().label} with ${commit.shortSha}`}
																				onClick={() => void compareTwoRevs(activeBase(), rev())}
																			>
																				Compare
																			</button>
																		)}
																	</Show>
																</span>
															</Row>
														);
													}}
												</For>
											</div>
										)}
									</For>
								</Rows>
							</div>
						</Show>
					</>
				)}
			</Show>
		</div>
	);
}
