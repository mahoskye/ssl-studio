// Fetch, pull and push, and the last commit while it is still only here (ADR 0022): what each can come to, and
// what git's own words mean for whoever has to do something about them. No process: text in, words out.
import { branchLabel, branchName, type GitStatus } from "./gitStatus";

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

/** An address without the name and password someone may have written into it. */
export const withoutSecrets = (said: string) => said.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1");

/** What to do about a step that failed, in plain words, with git's own where they are not known here. */
export function remoteTrouble(step: RemoteStep, said: string): string {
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
	if (/would be overwritten by (merge|checkout)|cannot pull with rebase|You have unstaged changes|index contains uncommitted changes/i.test(clean))
		return `${lead} It would change files you have uncommitted changes in. Commit or stash them, then pull again.`;
	return `${lead} Git said: ${clean || "nothing"}`;
}

/** Why the last commit cannot be changed or undone from here; "" when it can. */
export function lastCommitProblem(last: LastCommit | null, step: "amend" | "undo"): string {
	if (!last) return "There is no commit yet";
	if (last.onRemote) return `The last commit is already on ${last.onRemote}, where others may have it. Make another commit instead`;
	if (step === "undo" && last.parents > 1) return "The last commit is a merge, which cannot be undone from here";
	return "";
}

/** What the branch bar offers beside the branch: one step, the one that is due. "" when there is none. */
export function remoteDue(status: { initial: boolean; detached: boolean; upstream?: string; ahead: number; behind: number; remotes?: number; merging?: string }): "" | "publish" | "pull" | "push" {
	// What was pulled counts as behind until the merge is committed, and a second pull would be refused.
	if (status.initial || status.detached || status.merging !== undefined) return "";
	if (!status.upstream) return status.remotes ? "publish" : "";
	return status.behind ? "pull" : status.ahead ? "push" : "";
}

/** The branch beside a button that says what is due does not say it again. With both ways due the button has one of them. */
export const branchBeside = (status: GitStatus): string => (remoteDue(status) && !(status.ahead && status.behind) ? branchName(status) : branchLabel(status));

/** Whether there is a colleague's work to ask for: also when nothing is due, which is when nobody knows of it. */
export const canFetch = (status: { upstream?: string } | null | undefined, readOnly: boolean) => Boolean(status?.upstream) && !readOnly;
