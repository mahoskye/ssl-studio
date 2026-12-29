// Pure helpers for the VS Code-aligned Source Control panel:
// compacted folder trees for staged/unstaged changes, commit subject-line
// length validation, ref decoration parsing, and relative timestamps.
import type { RowMenuEntry } from "../../shared/contextMenu";
import { GIT_ACTIONS, type GitFile } from "../../shared/gitStatus";
import { draftCommitMessage, type StagedChangeLike } from "../../shared/markdownDiff";
import { byName } from "../../shared/nameOrder";
import { baseName, dirName, isInside, relativeTo, resolvePath } from "../../shared/paths";

export type GitTreeFile = {
	file: GitFile;
	relPath: string;
};

export type GitTreeNode =
	| {
			kind: "folder";
			/** Stable fold key (`<section>:dir:<relDir>`). */
			key: string;
			/** Compacted folder display label (e.g. `src/DueDates`). */
			name: string;
			/** Workspace-relative POSIX folder path (e.g. `src/DueDates`). */
			relDir: string;
			/** Total changed files inside this folder subtree. */
			count: number;
			/** All GitFile entries inside this folder subtree (for folder-level Stage/Unstage/Discard). */
			files: GitFile[];
			children: GitTreeNode[];
	  }
	| {
			kind: "file";
			key: string;
			name: string;
			file: GitFile;
			relPath: string;
	  };

type DirBuild = {
	name: string;
	relDir: string;
	dirs: Map<string, DirBuild>;
	files: GitTreeFile[];
};

const normRel = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");

/**
 * Organizes Git file entries into a compacted VS Code-style folder tree:
 * single-child folder chains collapse (`src/DueDates`), folders sort before files,
 * and each folder carries its descendant `GitFile[]` for folder-level actions.
 */
export function buildGitFileTree(entries: readonly GitTreeFile[], section: string): GitTreeNode[] {
	const root: DirBuild = { name: "", relDir: "", dirs: new Map(), files: [] };
	for (const entry of entries) {
		const parts = normRel(entry.relPath).split("/").filter(Boolean);
		if (parts.length <= 1) {
			root.files.push(entry);
			continue;
		}
		let cur = root;
		let acc = "";
		for (let i = 0; i < parts.length - 1; i++) {
			const seg = parts[i]!;
			acc = acc ? `${acc}/${seg}` : seg;
			let child = cur.dirs.get(seg);
			if (!child) {
				child = { name: seg, relDir: acc, dirs: new Map(), files: [] };
				cur.dirs.set(seg, child);
			}
			cur = child;
		}
		cur.files.push(entry);
	}

	const finalizeDir = (dir: DirBuild): Extract<GitTreeNode, { kind: "folder" }> => {
		let cur = dir;
		let label = dir.name;
		while (cur.files.length === 0 && cur.dirs.size === 1) {
			const only = [...cur.dirs.values()][0]!;
			label = `${label}/${only.name}`;
			cur = only;
		}
		const folderChildren = [...cur.dirs.values()]
			.sort((a, b) => byName(a.name, b.name))
			.map(finalizeDir);
		const fileChildren: Extract<GitTreeNode, { kind: "file" }>[] = [...cur.files]
			.sort((a, b) => {
				const na = normRel(a.relPath).split("/").pop() ?? a.relPath;
				const nb = normRel(b.relPath).split("/").pop() ?? b.relPath;
				return byName(na, nb);
			})
			.map((entry) => ({
				kind: "file",
				key: `${section}:file:${entry.file.path}`,
				name: normRel(entry.relPath).split("/").pop() ?? entry.relPath,
				file: entry.file,
				relPath: entry.relPath,
			}));
		const children: GitTreeNode[] = [...folderChildren, ...fileChildren];
		const files = [...folderChildren.flatMap((c) => c.files), ...fileChildren.map((c) => c.file)];
		return {
			kind: "folder",
			key: `${section}:dir:${cur.relDir}`,
			name: label,
			relDir: cur.relDir,
			count: files.length,
			files,
			children,
		};
	};

	const topFolders = [...root.dirs.values()]
		.sort((a, b) => byName(a.name, b.name))
		.map(finalizeDir);
	const topFiles: Extract<GitTreeNode, { kind: "file" }>[] = [...root.files]
		.sort((a, b) => {
			const na = normRel(a.relPath).split("/").pop() ?? a.relPath;
			const nb = normRel(b.relPath).split("/").pop() ?? b.relPath;
			return byName(na, nb);
		})
		.map((entry) => ({
			kind: "file",
			key: `${section}:file:${entry.file.path}`,
			name: normRel(entry.relPath).split("/").pop() ?? entry.relPath,
			file: entry.file,
			relPath: entry.relPath,
		}));
	return [...topFolders, ...topFiles];
}

/** Collects every folder key in a Git file tree (for Collapse All / Expand All). */
export function collectGitTreeFolderKeys(nodes: readonly GitTreeNode[]): string[] {
	const out: string[] = [];
	const walk = (list: readonly GitTreeNode[]) => {
		for (const node of list) {
			if (node.kind === "folder") {
				out.push(node.key);
				walk(node.children);
			}
		}
	};
	walk(nodes);
	return out;
}

export type CommitSubjectMetrics = {
	length: number;
	level: "ok" | "warn" | "over";
	/** Remaining characters before the 50-char recommended subject limit (negative when past 50). */
	remaining50: number;
};

/** Measures the commit subject (first line) against VS Code's 50/72-character guidelines. */
export function commitSubjectMetrics(message: string): CommitSubjectMetrics {
	const firstLine = message.split(/\r?\n/, 1)[0] ?? "";
	const length = firstLine.length;
	const level = length > 72 ? "over" : length > 50 ? "warn" : "ok";
	return { length, level, remaining50: 50 - length };
}

export type GitRefBadge = {
	label: string;
	kind: "head" | "branch" | "remote" | "tag";
};

/** The labels of a commit, from git's whole names of its branches and tags (`--decorate=full`): `origin/x` can be a branch here. */
export function parseGitDecorations(raw: string): GitRefBadge[] {
	const clean = raw.trim();
	if (!clean) return [];
	const out: GitRefBadge[] = [];
	for (const part of clean.split(",")) {
		const token = part.trim();
		if (!token) continue;
		if (token.startsWith("HEAD -> ")) {
			const target = token.slice("HEAD -> ".length).trim().replace(/^refs\/heads\//, "");
			out.push({ label: target, kind: "head" });
		} else if (token === "HEAD") {
			out.push({ label: "HEAD", kind: "head" });
		} else if (token.startsWith("tag: ")) {
			const tag = token.slice("tag: ".length).trim().replace(/^refs\/tags\//, "");
			out.push({ label: tag, kind: "tag" });
		} else if (/^refs\/remotes\/.+\/HEAD$/.test(token)) {
			// Which branch of the remote counts as its main one. That branch has its own label.
			continue;
		} else if (token.startsWith("refs/remotes/")) {
			out.push({ label: token.slice("refs/remotes/".length), kind: "remote" });
		} else if (token.startsWith("refs/heads/")) {
			out.push({ label: token.slice("refs/heads/".length), kind: "branch" });
		}
	}
	return out;
}

/**
 * The labels of a commit as the graph shows them. A branch that is at the same commit on its remote is one label and
 * not two: a release has its branch, its tag and both of their remotes at one commit, and no room for all the names.
 */
export function graphLabels(badges: readonly GitRefBadge[]): (GitRefBadge & { on?: string[] })[] {
	const own = new Set(badges.filter((b) => b.kind === "head" || b.kind === "branch").map((b) => b.label));
	const nameThere = (label: string) => label.replace(/^[^/]*\//, "");
	const remotes = badges.filter((b) => b.kind === "remote");
	return badges
		.filter((b) => b.kind !== "remote" || !own.has(nameThere(b.label)))
		.map((b) => {
			const on = b.kind === "head" || b.kind === "branch" ? remotes.filter((r) => nameThere(r.label) === b.label).map((r) => r.label) : [];
			return on.length ? { ...b, on } : b;
		});
}

/** Formats a commit timestamp into a compact VS Code Graph relative age (`just now`, `5m`, `2h`, `3d`, `Nov 12`). */
export function formatRelativeCommitTime(ms: number, now = Date.now()): string {
	if (!Number.isFinite(ms) || ms <= 0) return "";
	const diffSec = Math.floor((now - ms) / 1000);
	// A few seconds ahead is another machine's clock. A date that lies ahead is said as a date.
	if (diffSec >= -60 && diffSec < 60) return "now";
	const mins = Math.floor(diffSec / 60);
	if (diffSec > 0 && mins < 60) return `${mins}m`;
	const hrs = Math.floor(mins / 60);
	if (diffSec > 0 && hrs < 24) return `${hrs}h`;
	const days = Math.floor(hrs / 24);
	if (diffSec > 0 && days < 7) return `${days}d`;
	const d = new Date(ms);
	if (Number.isNaN(d.getTime())) return "";
	const sameYear = d.getFullYear() === new Date(now).getFullYear();
	return sameYear
		? d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
		: d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/**
 * Computes a clean display relative path for `filePath` inside a single-root or shared-repo multi-root workspace (B10).
 * When `filePath` belongs to a sibling folder sharing the same `.git` (`folderRoots` / `repoTop`), resolves relative
 * to the matching folder (prefixed with its folder basename) or `repoTop` instead of collapsing to a bare filename.
 */
export function relPathInRepo(
	filePath: string,
	repoRoot?: string | null,
	repoTop?: string | null,
	folderRoots?: readonly string[],
): string {
	const cleanRoot = repoRoot || "";
	if (cleanRoot && isInside(cleanRoot, filePath)) {
		const rel = relativeTo(cleanRoot, filePath);
		if (rel !== filePath) return rel;
	}
	if (folderRoots?.length) {
		let bestRoot = "";
		for (const fr of folderRoots) {
			if (isInside(fr, filePath) && fr.length > bestRoot.length) bestRoot = fr;
		}
		if (bestRoot) {
			const rel = relativeTo(bestRoot, filePath);
			if (rel !== filePath) return `${baseName(bestRoot)}/${rel}`;
		}
	}
	if (repoTop && isInside(repoTop, filePath)) {
		const rel = relativeTo(repoTop, filePath);
		if (rel !== filePath) return rel;
	}
	if (cleanRoot) {
		const rel = relativeTo(cleanRoot, filePath);
		if (rel !== filePath) return rel;
	}
	return baseName(filePath);
}

/** Computes the parent directory trail for a flat-list Git row (empty for root-level files, sibling-aware for shared repos). */
export function folderTrailInRepo(
	filePath: string,
	repoRoot?: string | null,
	repoTop?: string | null,
	folderRoots?: readonly string[],
): string {
	const rel = relPathInRepo(filePath, repoRoot, repoTop, folderRoots);
	const dir = dirName(rel.replace(/\\/g, "/"));
	if (!dir || dir === "." || dir === rel) return "";
	return dir;
}

/**
 * Prunes per-repository commit drafts on workspace updates (B3):
 * keeps drafts for folders that remain open across live multi-root add/remove edits, and clears all when no folder
 * overlaps (closing or switching to a different workspace).
 */
export function pruneRepoDrafts(
	drafts: Record<string, string>,
	activeCanonicalRoots: readonly string[],
): Record<string, string> {
	if (!activeCanonicalRoots.length) return {};
	const keep = new Set(activeCanonicalRoots);
	const next: Record<string, string> = {};
	for (const [k, v] of Object.entries(drafts)) {
		if (keep.has(k) && v) next[k] = v;
	}
	return next;
}

/** Context menu entries for a Tree View folder row (ADR 0010 keyboard accessibility for folder-level stage/unstage/discard). */
export function folderRowMenuEntries(opts: {
	staged: boolean;
	isMerge: boolean;
	discardableCount: number;
	readOnly: boolean;
}): RowMenuEntry[] {
	if (opts.readOnly || opts.isMerge) return [];
	const out: RowMenuEntry[] = [opts.staged ? GIT_ACTIONS.unstage : GIT_ACTIONS.stage];
	if (!opts.staged && opts.discardableCount > 0) {
		out.push("separator", { label: GIT_ACTIONS.discard, value: GIT_ACTIONS.discard, danger: true });
	}
	return out;
}

/** Parses persisted `git.viewMode` storage value (`list` default, `tree` opt-in; KNOB-01). */
export function parseStoredViewMode(raw: string | null | undefined): "list" | "tree" {
	return raw === "tree" ? "tree" : "list";
}

/** Parses persisted `git.graphOpen` storage value (`true` default, `false` collapsed; KNOB-02). */
export function parseStoredGraphOpen(raw: string | null | undefined): boolean {
	return raw !== "false";
}

/** The least the Graph is dragged to: its heading and two commits. */
export const GRAPH_MIN_H = 96;
/** What stays for the branch, the message box and some changes above it, however far it is dragged. */
const ABOVE_GRAPH = 260;

/** The Graph's height as it was kept; null when it was never dragged. */
export function graphHeightFrom(raw: string | null | undefined): number | null {
	const height = raw?.trim() ? Number(raw) : Number.NaN;
	return Number.isFinite(height) ? Math.max(GRAPH_MIN_H, height) : null;
}

/** Its height once its upper border is dragged `down` pixels, in a panel that is `room` high. */
export const nextGraphHeight = (now: number, down: number, room: number): number => Math.round(Math.max(GRAPH_MIN_H, Math.min(Math.max(GRAPH_MIN_H, room - ABOVE_GRAPH), now - down)));

/** Whose commits "Ticket commits" lists: those of the ticket at work, of the active one where that is another, or of the open file's. */
export type TicketScope = "active" | "chosen" | "file";
/** Which of them it is where the one that was asked for is not there; null where there is none. */
export function shownTicketScope(asked: TicketScope, atWork: string, chosen: string, file: string): TicketScope | null {
	if (asked === "chosen" && chosen) return "chosen";
	if (file && (asked === "file" || !atWork)) return "file";
	return atWork ? "active" : null;
}

/** Resolves the ticket key queried by Ticket commits for `active` vs `file` scope (KNOB-07). */
export function resolveTicketCommitKey(scope: "active" | "file", activeTicket: string, fileTicket: string): string {
	return scope === "file" ? fileTicket || activeTicket : activeTicket || fileTicket;
}

/** Whether the Source Control overflow menu may offer "Initialize Repository" for the focused folder (ERR-01, REQ-07, REQ-19). */
export function canOfferGitInit(opts: { multiRepo: boolean; gitFailure: string; repoError?: string }): boolean {
	return opts.multiRepo ? !opts.repoError : !opts.gitFailure;
}

/**
 * Drafts a commit message for a single-root or shared-repo multi-root repository without leaking parent
 * absolute filesystem segments for sibling folders sharing the same `.git` (Cycle 2 D8).
 */
export function buildRepoCommitDraft(opts: {
	staged: readonly StagedChangeLike[];
	repo?: { root: string; repoTop?: string | null; folderRoots?: readonly string[] } | null;
	fallbackRoot?: string;
	ticketKey?: string;
	ticketTitle?: string;
}): string {
	const repo = opts.repo;
	return draftCommitMessage({
		staged: repo
			? opts.staged.map((f) => ({
					path: relPathInRepo(f.path, repo.root, repo.repoTop, repo.folderRoots),
					staged: f.staged,
				}))
			: opts.staged,
		root: repo ? undefined : opts.fallbackRoot,
		ticketKey: opts.ticketKey,
		ticketTitle: opts.ticketTitle,
	});
}

/**
 * Resolves a Graph or Ticket commit file entry against the repository top-level and all open workspace folders
 * so sibling folders sharing the same `.git` remain openable and display clean paths (Cycle 2 D8).
 */
export function resolveCommitFileTarget(
	file: { path: string; repoPath?: string; inWorkspace?: boolean },
	repo: { root: string; repoTop?: string | null; folderRoots?: readonly string[] } | null | undefined,
	workspaceRoot?: string | null,
	workspaceFolderRoots?: readonly string[],
): { fullPath: string | null; repoPath: string | undefined; inWorkspace: boolean; gitTarget: string; displayPath: string } | null {
	const root = repo?.root || workspaceRoot || "";
	if (!root) return null;
	const outsideFlag = file.inWorkspace === false;
	const repoPath = file.repoPath || (outsideFlag ? file.path : undefined);
	const allowedRoots = workspaceFolderRoots?.length
		? workspaceFolderRoots
		: repo?.folderRoots?.length
			? repo.folderRoots
			: [root];

	let fullPath: string | null = null;
	if (!outsideFlag) {
		const candidate = resolvePath(root, file.path);
		if (isInside(root, candidate)) fullPath = candidate;
	} else if (repo?.repoTop && repoPath) {
		const candidate = resolvePath(repo.repoTop, repoPath);
		if (isInside(repo.repoTop, candidate) && allowedRoots.some((r) => isInside(r, candidate))) {
			fullPath = candidate;
		}
	}
	const inWorkspace = fullPath !== null;
	return {
		fullPath,
		repoPath,
		inWorkspace,
		gitTarget: fullPath ?? root,
		displayPath: fullPath ?? repoPath ?? file.path,
	};
}
