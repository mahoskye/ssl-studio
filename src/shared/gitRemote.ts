// Fetch, pull and push, and the last commit while it is still only here (ADR 0022): what each can come to, and
// what git's own words mean for whoever has to do something about them. No process: text in, words out.
import { branchLabel, branchName, namesSaid, type GitStatus } from "./gitStatus";

export type RemoteStep = "fetch" | "pull" | "push";

/**
 * Why a step stopped where the app can go on from: `publish` (the branch has no branch of its own on a remote),
 * `choose` (several remotes, and none is the obvious one), `diverged` (both sides went on, and git is not told how
 * to bring them together), `behind` (the remote has commits this branch does not), `conflict` (files to settle).
 */
export type RemoteStop = "publish" | "choose" | "diverged" | "behind" | "conflict";

export type GitRemoteResult = {
	ok: boolean;
	message: string;
	stop?: RemoteStop;
	remotes?: string[];
	/** The remote that has a branch of this name already: it is not a new one that a push makes there. */
	there?: string;
	/** There was nothing to bring or to send, which nothing in the window shows. */
	idle?: true;
	/** Something came that is not of the branch checked out, which nothing in the window shows either. */
	unseen?: true;
	/** git's own words, for Output. */
	said?: string;
};

/** What a push or a pull may be told, once the user has been asked. */
export type RemoteOptions = {
	/** Push: make the branch on the remote, and follow it from now on. */
	publish?: boolean;
	/** Push: which remote to make it on. */
	remote?: string;
	/** Pull: bring the two sides together with a merge. */
	merge?: boolean;
	/** Pull: the folder is marked read-only, and it was said that it may take in what is new. It goes on to that, and nothing is merged (ADR 0117). */
	locked?: boolean;
};

export type LastCommit = {
	sha: string;
	message: string;
	/** How many commits it comes after: none for the first, two or more for a merge. */
	parents: number;
	/** The branch on a remote that has it already; it is then no longer only this machine's to change. */
	onRemote?: string;
};

export const commits = (n: number) => `${n} ${n === 1 ? "commit" : "commits"}`;

/** The branches of the remotes and the tags as this machine has them, by git's whole names, the newest first: where each is at. */
export type RefsSeen = ReadonlyMap<string, { at: string; /** For the name of a remote's main branch: that branch. */ points?: string }>;

/** What a fetch brought besides the commits of the branch that is followed, as people name it. The main branch of a remote is named first. */
export function cameIn(before: RefsSeen, after: RefsSeen, followed = ""): { branches: string[]; goneOn: string[]; tags: string[] } {
	const mains = new Set([...after.values()].flatMap(({ points }) => points ?? []));
	const own = [...after].filter(([ref, { points }]) => !points && ref !== followed);
	const fresh = own.filter(([ref]) => !before.has(ref)).map(([ref]) => ref);
	const goneOn = own.flatMap(([ref, { at }]) => (ref.startsWith("refs/remotes/") && before.has(ref) && before.get(ref)!.at !== at ? [ref] : []));
	const named = (refs: string[], where: string) => refs.filter((ref) => ref.startsWith(where)).map((ref) => ref.slice(where.length));
	return {
		branches: named(fresh, "refs/remotes/"),
		goneOn: named([...goneOn.filter((ref) => mains.has(ref)), ...goneOn.filter((ref) => !mains.has(ref))], "refs/remotes/"),
		tags: named(fresh, "refs/tags/"),
	};
}

/** As many names as a sentence has room for; of more it says how many. */
const NAMED = 3;
const someOf = (names: readonly string[]) => {
	const [said, more] = [names.slice(0, NAMED), names.length - NAMED];
	const last = more > 0 ? `${more} more` : said.length > 1 ? said.pop()! : "";
	return `${said.join(", ")}${last ? ` and ${last}` : ""}`;
};

/** What a fetch came to, in a sentence: what waits for the branch that is checked out, then what came for others. */
export function fetchSaid(waiting: number, { branches, goneOn, tags }: ReturnType<typeof cameIn>): string {
	const parts = [
		...(waiting ? [`${commits(waiting)} to pull`] : []),
		...(branches.length ? [`new ${branches.length === 1 ? "branch" : "branches"} ${someOf(branches)}`] : []),
		...(goneOn.length ? [`new commits on ${someOf(goneOn)}`] : []),
		...(tags.length ? [`new ${tags.length === 1 ? "tag" : "tags"} ${someOf(tags)}`] : []),
	];
	const said = parts.join("; ") || "nothing new";
	return `Fetched. ${said[0]!.toUpperCase()}${said.slice(1)}.`;
}

/** An address without the name and password someone may have written into it. */
export const withoutSecrets = (said: string) => said.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1");

/**
 * Where git stopped because it would write over what is here: which files those are, and what to do about them. "" where it
 * stopped for something else. Git names them, each after a tab, under a line that says whether it knows them; before a
 * rebase it names none. A locked folder takes no commit, no stash and no moving of files, so it is unlocked before (ADR 0117).
 */
function inTheWay(step: RemoteStep | "switch", said: string, locked: boolean): string {
	if (!/would be overwritten by (merge|checkout)|cannot pull with rebase/i.test(said)) return "";
	const [changed, unknown]: [string[], string[]] = [[], []];
	let under = changed;
	for (const line of said.split(/\r?\n/)) {
		if (line.startsWith("\t")) under.push(line.slice(1));
		else under = /untracked/i.test(line) ? unknown : changed;
	}
	const [has, is] = [changed.length === 1 ? "has" : "have", unknown.length === 1 ? "is" : "are"];
	const facts = [...(changed.length ? [`${namesSaid(changed)} ${has} changes that are not committed`] : []), ...(unknown.length ? [`${namesSaid(unknown)} ${is} here already and not in git`] : [])];
	const settle = !unknown.length ? "commit or stash them" : changed.length ? `commit or stash the changes, move ${namesSaid(unknown)} away` : `move ${unknown.length === 1 ? "it" : "them"} away`;
	const todo = `${locked ? "unlock the folder first, " : ""}${settle}, then ${step} again.`;
	return `Could not ${step}. ${facts.join(", and ") || "It would change files you have uncommitted changes in"}. ${todo[0]!.toUpperCase()}${todo.slice(1)}`;
}

/** Why a locked folder was not switched. Git's own words say to commit or to stash, and the lock refuses both. */
export const lockedSwitchTrouble = (said: string): string => inTheWay("switch", said, true) || said;

/** What to do about a step that failed, in plain words, with git's own where they are not known here. */
export function remoteTrouble(step: RemoteStep, said: string, locked = false): string {
	const clean = withoutSecrets(said).trim();
	const host = /(?:for|access) '?[a-z+]+:\/\/([^/'\s]+)/i.exec(clean)?.[1] ?? /(?:connect to host|resolve hostname|resolve host:?) ([^\s:]+)/i.exec(clean)?.[1];
	const there = host ? ` ${host}` : " the remote";
	const lead = `Could not ${step}.`;
	if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(|Invalid username or/i.test(clean))
		return `${lead} Git is not signed in to${there} on this machine. Run git ${step} once in the terminal, sign in there, then try again.`;
	if (/Host key verification failed/i.test(clean)) return `${lead} This machine has not met${there} before. Run git ${step} once in the terminal to confirm its key, then try again.`;
	if (/Could not resolve host|Could not resolve hostname|Failed to connect|Connection (refused|timed out|reset)|Network is unreachable|unable to access .*timed out/i.test(clean))
		return `${lead}${there === " the remote" ? " The remote" : ` ${host}`} did not answer. Check the network or VPN, then try again.`;
	if (/timed out after/i.test(clean)) return `${lead} Git gave no answer in time. It may be waiting for a sign-in: try git ${step} in the terminal.`;
	return inTheWay(step, clean, locked) || `${lead} Git said: ${clean || "nothing"}`;
}

/** Why the last commit cannot be changed or undone from here; "" when it can. */
export function lastCommitProblem(last: LastCommit | null, step: "amend" | "undo"): string {
	if (!last) return "There is no commit yet";
	if (last.onRemote) return `The last commit is already on ${last.onRemote}, where others may have it. Make another commit instead`;
	if (step === "undo" && last.parents > 1) return "The last commit is a merge, which cannot be undone from here";
	return "";
}

/**
 * What the branch bar offers beside the branch: one step, the one that is due. "" when there is none. A locked folder
 * takes in what others have made, and sends nothing (ADR 0117).
 */
export function remoteDue(status: { initial: boolean; detached: boolean; upstream?: string; ahead: number; behind: number; remotes?: number; merging?: string }, locked = false): "" | "publish" | "pull" | "push" {
	// What was pulled counts as behind until the merge is committed, and a second pull would be refused.
	if (status.initial || status.detached || status.merging !== undefined) return "";
	if (status.upstream && status.behind) return "pull";
	if (locked) return "";
	return !status.upstream ? (status.remotes ? "publish" : "") : status.ahead ? "push" : "";
}

/** The branch beside a button that says what is due does not say it again. With both ways due the button has one of them. */
export const branchBeside = (status: GitStatus, locked = false): string => (remoteDue(status, locked) && !(status.ahead && status.behind) ? branchName(status) : branchLabel(status));

/** Whether there is a colleague's work to ask for: also when nothing is due, which is when nobody knows of it. To ask changes no file, so a locked folder has it as well (ADR 0117). */
export const canFetch = (status: { upstream?: string } | null | undefined) => Boolean(status?.upstream);
