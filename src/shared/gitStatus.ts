// What git says has changed, read from its own machine-readable answer
// (`git status --porcelain=v2 --branch --show-stash -z`): the branch, and each file that
// differs, with what is staged for the next commit and what is not. No
// process and no file system: git's text in, a list out.
import { byName } from "./nameOrder";
import { OS } from "./osWords";
import type { RowMenuEntry } from "./contextMenu";

/** How a file differs. "conflict" is a merge git could not finish for it. */
export type Change = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflict";

export type GitFile = {
	/** From the repository's top folder, with forward slashes, as git names it. */
	path: string;
	/** What of it is staged: in the next commit as things stand. */
	staged: Change | null;
	/** What of it is not staged: in the folder, and not yet in the next commit. */
	unstaged: Change | null;
	/** The name it had, for a file that was renamed. */
	from?: string;
	/** Set for an entry that is no file: a folder with a git repository of its own (src/bun/git.ts, `status`). */
	repository?: true;
	/** For a file in conflict: both sides have a text of it, and git put the two together with its marks between them. */
	twoTexts?: true;
	/** For a file in conflict that one side changed: the side that has removed it. */
	gone?: "here" | "there" | "both";
	/** For a file in conflict: none of those marks is left in it. It only has to be staged. */
	settled?: true;
	/** For a list of changes (CHANGES.md): the tickets that its new lines begin with, of what is staged and of what is not. */
	begins?: { staged: string[]; unstaged: string[] };
	/** The folder of the project in whose repository's list it stands: each step on it is that repository's (src/view/git.ts). */
	root?: string;
};

export type GitStatus = {
	/** The branch's name; for a commit checked out by itself, the start of its id. */
	branch: string;
	/** A commit is checked out by itself, not a branch. */
	detached: boolean;
	/** The repository has no commit yet. */
	initial: boolean;
	/** The id of the last commit, when there is one. */
	head?: string;
	/** The branch this one follows, when it follows one. */
	upstream?: string;
	/** Commits here that the followed branch does not have, and the other way round. */
	ahead: number;
	behind: number;
	/** How many remotes there are; said only for a branch that follows none, which could be published. */
	remotes?: number;
	/** How many stashes the repository has, whichever branch or worktree they were made on; left out where it has none. */
	stashes?: number;
	files: GitFile[];
	/** What the last commits are about, by their first lines, the newest first. */
	last?: string[];
	/** Files staged above the workspace's folder, which are not listed here: a commit takes them too. */
	stagedOutside?: number;
	/** A merge is under way, or the step below: what git would write of it in the commit. */
	merging?: string;
	/** What is under way is no merge, but one commit that is brought over, or one that is taken back. */
	step?: GitStep;
	/** How many commits git still has to go through after this one, of several that a terminal began with. */
	toCome?: number;
	/** The one before is committed: nothing is half done, and git waits to be told to go on with those to come. */
	between?: true;
};

/** The steps besides a merge that git leaves half done when the two sides changed the same lines. */
export type GitStep = "cherry-pick" | "revert";

/**
 * Whether a text still has a mark git leaves where two sides changed the same lines. One of them is enough: with the
 * first taken out by hand and the last forgotten, the file was called settled, and staged with it.
 */
export const hasConflictMarks = (text: string) => /^(?:<{7}|>{7}|\|{7}) \S/m.test(text) || (/^<{7}\r?$/m.test(text) && /^>{7}\r?$/m.test(text));

const LETTERS: Record<string, Change> = { M: "modified", T: "modified", A: "added", D: "deleted", R: "renamed", C: "added", U: "conflict" };
const change = (letter: string): Change | null => LETTERS[letter] ?? null;

/** The two letters of a conflict in which both sides have a text of the file: changed by both, or new in both. */
const BOTH_HAVE_IT = new Set(["UU", "AA"]);
/** The states of one that only one side still has: by git's two letters, ours first. */
const GONE: Record<string, GitFile["gone"]> = { DU: "here", UA: "here", UD: "there", AU: "there", DD: "both" };

/** The order of changed files, as VS Code lists them: by path, folder by folder, the files of a folder before the folders in it. */
export function byPath(one: string, other: string): number {
	const [a, b] = [one.split(/[\\/]/), other.split(/[\\/]/)];
	for (let at = 0; ; at++) {
		const [endsA, endsB] = [at === a.length - 1, at === b.length - 1];
		if (endsA !== endsB) return endsA ? -1 : 1;
		const order = byName(a[at]!, b[at]!);
		if (order || endsA) return order;
	}
}

/**
 * git's answer as a status, its files by path: git lists the new ones after all the others. Lines it does not know are
 * passed over: a newer git may say more. Whether git's marks are left in a file in conflict is for who can read it.
 */
export function parseStatus(text: string): GitStatus {
	const status: GitStatus = { branch: "", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
	let oid = "";
	const entries = text.split("\0");
	for (let at = 0; at < entries.length; at++) {
		const entry = entries[at]!;
		if (entry.startsWith("# branch.oid ")) {
			oid = entry.slice(13);
			status.initial = oid === "(initial)";
			if (!status.initial) status.head = oid;
		} else if (entry.startsWith("# branch.head ")) {
			status.branch = entry.slice(14);
			status.detached = status.branch === "(detached)";
		} else if (entry.startsWith("# branch.upstream ")) status.upstream = entry.slice(18);
		else if (entry.startsWith("# branch.ab ")) {
			const found = /\+(\d+) -(\d+)/.exec(entry);
			status.ahead = Number(found?.[1] ?? 0);
			status.behind = Number(found?.[2] ?? 0);
		} else if (entry.startsWith("# stash ")) status.stashes = Number(entry.slice(8));
		else if (entry.startsWith("1 ")) {
			// 1 XY sub mH mI mW hH hI path: the path is the rest, spaces and all.
			const parts = entry.split(" ");
			const submodule = parts[2]?.startsWith("S");
			status.files.push({
				path: parts.slice(8).join(" "),
				staged: change(parts[1]![0]!),
				unstaged: change(parts[1]![1]!),
				...(submodule ? { repository: true as const } : {}),
			});
		} else if (entry.startsWith("2 ")) {
			// 2 XY sub mH mI mW hH hI Xscore path, and the name it had as the entry after.
			const parts = entry.split(" ");
			const submodule = parts[2]?.startsWith("S");
			status.files.push({
				path: parts.slice(9).join(" "),
				staged: change(parts[1]![0]!),
				unstaged: change(parts[1]![1]!),
				from: entries[++at],
				...(submodule ? { repository: true as const } : {}),
			});
		} else if (entry.startsWith("u ")) {
			const parts = entry.split(" ");
			const submodule = parts[2]?.startsWith("S");
			status.files.push({
				path: parts.slice(10).join(" "),
				staged: null,
				unstaged: "conflict",
				...(BOTH_HAVE_IT.has(parts[1]!) ? { twoTexts: true as const } : {}),
				...(GONE[parts[1]!] ? { gone: GONE[parts[1]!] } : {}),
				...(submodule ? { repository: true as const } : {}),
			});
		} else if (entry.startsWith("? ")) status.files.push({ path: entry.slice(2), staged: null, unstaged: "untracked" });
	}
	if (status.detached) status.branch = oid.slice(0, 7);
	status.files.sort((a, b) => byPath(a.path, b.path));
	return status;
}

/** The files with something staged, and those with something not staged. A file may be in both. */
export const stagedOf = (status: GitStatus) => status.files.filter((file) => file.staged);
export const unstagedOf = (status: GitStatus) => status.files.filter((file) => file.unstaged);

/** A file in which a project keeps what it changed, a line for each: CHANGES.md, CHANGELOG, release-notes.txt. */
export const isListOfChanges = (path: string) => /(?:^|[\\/])(?:changes|change[-_ ]?log|history|news|release[-_ ]?notes)(?:\.(?:md|markdown|txt|rst))?$/i.test(path);

/**
 * The tickets that new lines begin with, in the order of the lines, from git's difference of a list of changes. Before
 * the key may stand what makes a list, a heading or a table, and a date. A line that is only worded anew is not new:
 * its key began one of the lines that are gone.
 */
export function newKeys(diff: string): string[] {
	const keyOf = (line: string) => /^[^\p{L}]*([A-Za-z][A-Za-z0-9_]*-\d+)(?![\w-]|\.\d)/u.exec(line.slice(1))?.[1];
	const [came, gone] = [new Set<string>(), new Set<string>()];
	// What stands before the first "@@" are git's own lines about the file.
	for (const line of diff.replace(/^[\s\S]*?^(?=@@)/m, "").split("\n")) {
		const key = /^[+-]/.test(line) ? keyOf(line) : undefined;
		if (key) (line[0] === "+" ? came : gone).add(key);
	}
	return [...came].filter((key) => !gone.has(key)).slice(0, 20);
}

/** One letter for a change, as git and every editor write it. */
export const changeLetter = (kind: Change) => ({ added: "A", modified: "M", deleted: "D", renamed: "R", untracked: "U", conflict: "!" })[kind];
/** The change in a word, for a tooltip and for what reads the screen aloud. */
export const changeWord = (kind: Change) => ({ added: "new", modified: "changed", deleted: "removed", renamed: "renamed", untracked: "new, not yet followed by git", conflict: "in conflict" })[kind];
/** A file that was in conflict and has none of git's marks left. It is git's to say so only when it is staged. */
export const SETTLED = "no conflict left, to be staged";

/**
 * What the message box is given for what is under way. git's words for a commit that is taken back begin with "Revert";
 * where that commit began with the key of a ticket (`known` are the project's), this one does too.
 */
export function stepMessage(status: Pick<GitStatus, "merging" | "step"> | null | undefined, known: readonly string[] = []): string | undefined {
	const said = status?.merging;
	const parts = said === undefined || status?.step !== "revert" ? null : /^Revert "([A-Za-z][A-Za-z0-9_]*)(-\d+)(\W*\s)(\S.*")/.exec(said);
	if (!parts || !known.some((key) => key.trim().toLowerCase().replace(/-\d+$/, "") === parts[1]!.toLowerCase())) return said;
	return `${parts[1]}${parts[2]}${parts[3]}Revert "${parts[4]}${said!.slice(parts[0].length)}`;
}

/** Where a repository stands, for what is read aloud or shown on pointing: with a commit checked out it stands on no branch. */
export const standsOn = (status: GitStatus | null | undefined, named = status ? branchLabel(status) : ""): string => (status?.detached ? `On no branch, at ${named}` : `Branch ${named || "none"}`);

/** The branch without what is due to its remote, for where a button beside it says that. */
export const branchName = (status: GitStatus): string => branchLabel({ ...status, ahead: 0, behind: 0 });

/** The branch as the status bar says it: its name, and how far it is from the branch it follows. */
export function branchLabel(status: GitStatus): string {
	const far = [status.ahead ? `↑${status.ahead}` : "", status.behind ? `↓${status.behind}` : ""].filter(Boolean).join(" ");
	return `${status.branch || "no branch"}${far ? ` ${far}` : ""}${stepUnderWay(status)}`;
}

/** What of git's is begun and not finished, as it goes behind the branch's name. */
export const stepUnderWay = (status: GitStatus | null | undefined): string =>
	!status || status.merging === undefined ? "" : `, ${{ merge: "merging", "cherry-pick": "cherry-picking", revert: "reverting" }[status.step ?? "merge"]}`;

/** What a button of a chosen file works on: with it, all the others that are chosen. */
export const chosenSaid = (name: string, many: number): string => (many > 1 ? `${many} files` : name);

export const NOTHING_STAGED = "Nothing is staged: stage the changes to commit";

/** Files that were in conflict, with no mark left in them: git waits for them to be staged. */
export const SETTLED_NOT_STAGED = "What was in conflict is settled, and not staged yet";

/** Names for a sentence: "A.ssl", "A.ssl and B.ssl", "A.ssl, B.ssl and 3 more files". */
export const namesSaid = (paths: readonly string[]): string => listSaid(paths.map((path) => path.replace(/\\/g, "/").split("/").at(-1)!));

/** The same for names that are said as they are. Where the list is known to go on, its end is left open. */
export function listSaid(names: readonly string[], goesOn = false): string {
	if (goesOn) return `${names.slice(0, 2).join(", ")} and many more files`;
	if (names.length <= 2) return names.join(" and ");
	return `${names[0]}, ${names[1]} and ${names.length - 2} more ${names.length === 3 ? "file" : "files"}`;
}

/** Why a commit cannot be made now; "" when it can. */
export function commitProblem(status: GitStatus | null, message: string): string {
	if (!status) return "This folder is not in a git repository";
	const conflicts = status.files.filter((file) => file.unstaged === "conflict");
	const open = conflicts.filter((file) => !file.settled);
	// Two spreadsheets, or a file one side removed: git puts no marks in, and leaves one of them where it was.
	if (open.length && open.every((file) => !file.twoTexts)) return `${namesSaid(open.map((file) => file.path))}: git could not bring the two sides together. Make ${open.length === 1 ? "it" : "them"} as ${open.length === 1 ? "it is" : "they are"} to be, and stage ${open.length === 1 ? "it" : "them"}`;
	if (open.length) return `${namesSaid(open.map((file) => file.path))} ${open.length === 1 ? "is" : "are"} in conflict: settle ${open.length === 1 ? "it" : "them"} first`;
	if (conflicts.length) return SETTLED_NOT_STAGED;
	// A merge settled for what was here already changes no file, and is committed all the same. A commit brought over is not.
	const abort = `Abort ${status.step === "revert" ? "Revert" : "Cherry-Pick"}`;
	if (status.between && !status.files.length && !status.stagedOutside) return `${status.toCome === 1 ? "One more commit is" : `${status.toCome} more commits are`} to come, as begun in a terminal. Run git ${status.step} --continue there, or choose ${abort} in the menu of Source control`;
	// What is changed beside it is no part of it: committed now, it would go under the message and the name of the other commit.
	if (status.step && !status.between && !stagedOf(status).length && !status.stagedOutside && status.files.length) return `Nothing of it is staged. Stage what belongs to it, or choose ${abort} in the menu of Source control to go on without it`;
	if (status.step && !status.files.length && !status.stagedOutside) return `Nothing of it is left to commit here. To go on without it, choose ${abort} in the menu of Source control`;
	if (!stagedOf(status).length && !status.stagedOutside && (status.merging === undefined || status.step)) return NOTHING_STAGED;
	if (!message.trim()) return "Say what the commit does first";
	return "";
}

/**
 * What the commit button asks first where only the staging is missing; "" where the commit can be made, or cannot at
 * all. It is not shown as dead then: it does something.
 */
export function commitAsks(status: GitStatus | null | undefined, message: string, problem: string): string {
	if (!status || !message.trim()) return "";
	if (problem === SETTLED_NOT_STAGED) return `${problem}: asks whether to stage it and commit`;
	const files = unstagedOf(status).filter((file) => !file.repository);
	return problem === NOTHING_STAGED && files.length ? `Nothing is staged: asks whether to commit ${files.length === 1 ? "the changed file" : `all ${files.length} changed files`}` : "";
}

/** Why the last commit cannot be made again as things stand; "" when it can. Unlike a commit, new words alone are enough. */
export function amendProblem(status: GitStatus | null, message: string, was: string): string {
	const problem = commitProblem(status, message);
	if (!status || problem !== NOTHING_STAGED) return problem;
	if (!message.trim()) return "Say what the commit does first";
	return message.trim() === was.trim() ? "Nothing to change yet: stage something, or change the message" : "";
}

/** What became of a file in conflict that has no marks of git in it, in a sentence. */
export const conflictSaid = (file: GitFile): string =>
	file.gone === "both" ? "No side has it under this name any more." : file.gone === "here" ? "Removed here, and changed in what comes in." : file.gone === "there" ? "Changed here, and removed in what comes in." : "Changed on both sides, and git cannot put the two together.";

/** What can be done to a changed file from its row, by name. */
export const GIT_ACTIONS = {
	show: "Show the change",
	open: "Open the file",
	stage: "Stage",
	acceptCurrent: "Accept current",
	acceptIncoming: "Accept incoming",
	acceptAllCurrent: "Accept all current",
	acceptAllIncoming: "Accept all incoming",
	acceptAllBoth: "Accept all both",
	// As with "Accept current" and "Accept incoming": in a revert or a rebase the other side is no other branch.
	currentChanges: "Show current changes",
	incomingChanges: "Show incoming changes",
	unstage: "Unstage",
	stash: "Stash…",
	discard: "Discard changes…",
	trash: `${OS.moveToBin}…`,
	copyPath: "Copy path",
	copyRelative: "Copy path in the project",
	copyName: "Copy name",
	showInExplorer: "Show in the Explorer",
} as const;

/**
 * What a row's menu offers. A removed file has nothing to open. Only what is not staged can be let go, and a
 * file in conflict is not let go from here; a file git does not follow has nothing to go back to, so it goes to
 * the trash.
 */
export function rowActions(file: GitFile, staged: boolean, canTrash = true): string[] {
	const kind = staged ? file.staged : file.unstaged;
	const letGo = staged || kind === "conflict" ? [] : kind === "untracked" ? (canTrash ? [GIT_ACTIONS.trash] : []) : [GIT_ACTIONS.discard];
	return [GIT_ACTIONS.show, ...(kind === "deleted" ? [] : [GIT_ACTIONS.open]), staged ? GIT_ACTIONS.unstage : GIT_ACTIONS.stage, ...letGo];
}

/** Sectioned context-menu entries for a Git row: inspect, index, path/reveal, and isolated destructive discard. */
export function rowMenuEntries(file: GitFile, staged: boolean, inWorkspace = true, canTrash = true): RowMenuEntry[] {
	const kind = staged ? file.staged : file.unstaged;
	const deleted = kind === "deleted";
	const ownRepo = file.repository === true;
	const letGo = staged || kind === "conflict" || ownRepo ? null : kind === "untracked" ? (canTrash ? GIT_ACTIONS.trash : null) : GIT_ACTIONS.discard;
	return [
		...(ownRepo ? [] : [GIT_ACTIONS.show]),
		...(deleted || ownRepo || file.gone === "both" ? [] : [GIT_ACTIONS.open]),
		...(ownRepo ? [] : (["separator"] as RowMenuEntry[])),
		staged ? GIT_ACTIONS.unstage : GIT_ACTIONS.stage,
		// Where git put its marks in, a side is taken in each place, and what git put together stays. Elsewhere it is taken whole.
		...(!staged && kind === "conflict" && !ownRepo ? (file.twoTexts ? (file.settled ? [] : [GIT_ACTIONS.acceptAllCurrent, GIT_ACTIONS.acceptAllIncoming, GIT_ACTIONS.acceptAllBoth]) : file.gone === "both" ? [GIT_ACTIONS.acceptCurrent] : [GIT_ACTIONS.acceptCurrent, GIT_ACTIONS.acceptIncoming]) : []),
		// Where one side moved a text away, the marks hold all of it, and not the two lines that the other one changed.
		// A side that removed the file changed nothing in it.
		...(!staged && kind === "conflict" && !ownRepo && file.gone !== "both" ? (["separator", ...(file.gone === "there" ? [] : [GIT_ACTIONS.incomingChanges]), ...(file.gone === "here" ? [] : [GIT_ACTIONS.currentChanges])] as RowMenuEntry[]) : []),
		...(staged || kind === "conflict" || ownRepo ? [] : [GIT_ACTIONS.stash]),
		"separator",
		{
			label: "Copy path",
			children: [
				GIT_ACTIONS.copyPath,
				...(inWorkspace ? [GIT_ACTIONS.copyRelative] : []),
				GIT_ACTIONS.copyName,
			],
		},
		...(deleted || !inWorkspace ? [] : [GIT_ACTIONS.showInExplorer]),
		...(letGo ? (["separator", { label: letGo, value: letGo, danger: true }] as RowMenuEntry[]) : []),
	];
}

/** Counts lines in a saved file matching `git blame`'s 1-based line indexing (ignoring one final trailing newline). */
export function countDiskLines(text: string): number {
	if (!text) return 0;
	return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

/** A stash as the person named it: git puts "On main: " before the words, and names one without words after the last commit. */
export const stashName = (said: string) => said.replace(/^(?:On|WIP on) [^:]+: /, "");
