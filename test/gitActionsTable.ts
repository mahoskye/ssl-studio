// Everything that is done with git, each from the press to its last word, with the project changing under it at every
// place where it waits: a folder comes to it, the repository is taken out of it, or another project is opened. Beside each
// stands what it comes to: what git is told, and what is said (gitActions.test.ts asks for it).
// The rules are kept in few places: `workIn` and `tellGit` in src/view/git.ts, `gitCommandAt` and `doneByGit` in
// commands.ts, `resolveRepoTarget` and `byRepository` in the backend. What is new and tells git something gets a row here.
import { afterAll, afterEach, beforeAll } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { connectTestRpc, dialogs, disconnectTestRpc, documents, files, first, openFile, resetAll, setState, state, textOf, typeInto } from "./viewWithFakeServer";
import { whenDelivered } from "./late";

const commands = await import("../src/view/commands");
const git = await import("../src/view/git");
const { GitPanel, gitPanelStateForTest, startAmend, undoLastCommit } = await import("../src/view/panels/Git");
const { closeReview, currentReviewSync } = await import("../src/view/editor/Review");
const { handleRemoteWorkspaceChange } = await import("../src/view/state");

const g = globalThis as any;
const [hadElement, hadQuery] = [g.HTMLElement, g.document.querySelectorAll];
beforeAll(async () => ((g.HTMLElement ??= class {}), (g.document.querySelectorAll ??= () => []), await connectTestRpc()));
afterAll(async () => ((g.HTMLElement = hadElement), (g.document.querySelectorAll = hadQuery), await disconnectTestRpc()));
let dispose = () => {};
afterEach(() => (dispose(), (dispose = () => {})));

/** Where the repository lies that all of it is done in: by itself, or in the folder of another one that is open too. */
export type Place = "beside" | "within";
const at: Record<Place, string> = { beside: "/ours", within: "/rain/ours" };
let ours = at.within;
/** The folder in it that the files lie in, where that folder comes to the project with a repository of its own. */
let folder = "";

type File = { path: string; staged: string | null; unstaged: string | null; [more: string]: unknown };
type Repo = { root: string; name: string; status: Record<string, any> & { files: File[] } };
export const file = (path: string, staged: string | null, unstaged: string | null, more: object = {}): File => ({ path, staged, unstaged, ...more });
const MARKS = "<<<<<<< HEAD\n:RETURN 1;\n=======\n:RETURN 2;\n>>>>>>> side\n";
const sha = (letter: string) => letter.repeat(40);
const commit = (letter: string, subject: string) => ({ sha: sha(letter), shortSha: letter.repeat(7), time: 1, author: "T", subject, files: [], refs: [], parents: [] });
const STASH = { ref: "stash@{0}", message: "On main: WL-7 gauge", id: sha("c") };

/** What the app has asked and has no answer to. */
let open = 0;
const counted = (answers: typeof first.answers): typeof first.answers => async (method, args) => {
	open++;
	try {
		return await answers(method, args);
	} finally {
		open--;
	}
};
/** The next turn of the loop, without a clock: on Windows a timer takes fifteen milliseconds, and here are thousands of turns. */
const turn = () => new Promise<void>((next) => setImmediate(() => whenDelivered(next)));
/** Until all is answered, and what was asked next for that. */
async function quiet() {
	for (let turns = 0, most = 0; turns < 5 && most < 5000; turns = open ? 0 : turns + 1, most++) await turn();
	flush();
}

/** The project as the backend has it: its folders, each a repository. */
let project: Repo[] = [];
const repo = (root: string, files: File[] = [], more: object = {}): Repo => ({ root, name: root.split("/").at(-1)!, status: { branch: "main", detached: false, initial: false, ahead: 1, behind: 1, upstream: "origin/main", remotes: 1, stashes: 1, files: files.map((each) => ({ ...each })), ...more } });
const workspace = (of: Repo[]) => ({ root: of[0]!.root, name: of[0]!.name, folders: of.map((each, at) => ({ path: each.root, name: each.name, primary: !at, readOnly: false })) }) as any;
const known = (each: Repo) => ({ ...each, folderRoots: [each.root], readOnly: false });

type Answers = Record<string, (...args: any[]) => unknown>;
/**
 * What git answers. As the backend does, it refuses a repository that is not in the project, and a file of it, also where
 * it lies in a folder that is open. A file is the repository's that is named with it, else the innermost folder's.
 */
function answersOf(method: string, args: any[], more: Answers): unknown {
	const [DEPTH, NEW] = [`${ours}${folder}/Depth.ssl`, `${ours}${folder}/Snow.ssl`];
	const paths = args.flatMap((each) => (each?.paths ? each.paths : each)).filter((each) => typeof each === "string" && each.startsWith("/")) as string[];
	const within = (path: string) => project.filter((each) => path === each.root || path.startsWith(`${each.root}/`)).sort((a, b) => b.root.length - a.root.length)[0];
	const base = (path: string) => path.split("/").at(-1)!;
	const named = paths.find((path) => !/\.ssl$/.test(path));
	const holder = (path: string) => (named ? project.find((each) => each.root === named && path.startsWith(`${named}/`)) : within(path));
	if (/^git/.test(method))
		for (const path of paths) {
			if (!/\.ssl$/.test(path)) {
				if (!project.some((each) => each.root === path)) throw new Error(`“${base(path)}” is not in this project any more. Nothing was done.`);
			} else if (!holder(path)) throw new Error(`outside the workspace: ${path}`);
			else if (CHANGES.test(method) && path.startsWith(`${ours}/`) && !holder(path)!.root.startsWith(ours)) throw new Error(`“${base(path)}” is in “ours”, a repository of its own that is not open in this project. Nothing was done.`);
		}
	const { status } = (named ? project.find((each) => each.root === named) : paths.length ? within(paths[0]!) : project[0]) ?? project[0]!;
	const each = (of: string[], become: (file: File) => File | null) => (status.files = status.files.flatMap((file) => (of.includes(file.path) ? (become(file) ?? []) : file)));
	if (method in more) return more[method]!(...args);
	const done = { ok: true, message: "Done.", conflict: false };
	const says: Record<string, () => unknown> = {
		gitRepos: () => structuredClone(project.map(known)),
		gitStatus: () => structuredClone(project[0]!.status),
		sizes: () => Object.fromEntries((args[0] as string[]).filter((path) => within(path) && files.disk.has(path)).map((path) => [path, 1])),
		gitStage: () => void each(args[0], (file) => ({ ...file, staged: file.staged ?? (file.unstaged === "untracked" ? "added" : "modified"), unstaged: null })),
		gitUnstage: () => void each(args[0], (file) => ({ ...file, staged: null, unstaged: "modified" })),
		gitStageParts: () => void each([args[0]], (file) => ({ ...file, staged: "modified" })),
		gitDiscard: () => (each([args[0]], () => null), void (args[0] === NEW ? files.disk.delete(args[0]) : files.disk.set(args[0], { text: ":RETURN 0;\n", mtime: 9 }))),
		gitTakeSide: () => (each([args[0]], (file) => ({ ...file, staged: "modified", unstaged: null })), void files.disk.set(args[0], { text: ":RETURN 2;\n", mtime: 9 })),
		gitCommit: () => (delete status.merging, (status.files = status.files.filter((file) => file.unstaged)), "WL-7 gauge (ccccccc)"),
		gitAmend: () => ((status.files = []), "WL-7 gauge (ddddddd)"),
		gitUndoCommit: () => (status.files.push(file(DEPTH, "modified", null)), "Last gauge"),
		gitLastCommit: () => ({ sha: sha("b"), message: "Last gauge", parents: 1 }),
		// What a pull brings is another text of one file, and another file is gone.
		gitRemote: () => (args[0] === "pull" && (files.disk.set(DEPTH, { text: ":RETURN 5;\n", mtime: 9 }), files.disk.delete(NEW)), done),
		gitBranches: () => ({ current: "main", branches: [{ name: "main", current: true }, { name: "side", current: false }], remote: [], further: [] }),
		gitOwnChanges: () => ({ branch: "side", base: "main", since: sha("a"), sha: sha("b"), commits: 2, files: [] }),
		gitRecentLog: () => [commit("b", "Last gauge"), commit("a", "First gauge")],
		gitHeadSha: () => sha("b"),
		gitTags: () => [{ name: "v4.2", time: 1 }],
		gitRemotes: () => ["origin"],
		gitCommitsToPick: () => [commit("e", "Side gauge")],
		gitStash: () => ({ ...done, ...(args[0] === "list" ? { entries: [STASH] } : {}) }),
		gitFilesSince: () => ({ files: [{ path: "Depth.ssl", change: "changed" }], endsOnly: [], commits: [{ ...commit("b", "WL-7 Last gauge"), files: [{ path: "Depth.ssl", change: "changed" }] }], notHere: 0 }),
		gitSides: () => ({ folder: "here" }),
		gitBase: () => ":RETURN 0;\n",
	};
	if (method in says) return says[method]!() ?? null;
	if (/^git/.test(method)) return done;
	if (method === "settings") return { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
	return /^(docs|files|unsavedKept)$/.test(method) ? [] : undefined;
}

/** What git is told, and what is said: a notice, after "!" one of an error, or after "~" the quiet line at the bottom. */
export type End = { git: string[]; says: string[] };
export type Action = {
	end: End;
	files?: File[];
	status?: object;
	run: () => unknown;
	/** What is chosen where it asks: words of a button or a row. Else the first that is offered, and of the repositories ours. */
	choose?: RegExp;
	/** What git answers here in place of what it always does. */
	git?: Answers;
	/** Text of the file on the disk, opened, and what is typed on top of it and not saved. */
	open?: string;
	onDisk?: string;
	typed?: boolean;
	message?: string;
	/** Where the panel's own button is pressed. Then the project changes also while git is asked what has changed. */
	panel?: true;
};
const panel = () => gitPanelStateForTest().mounted()!;
const make = { panel: true, message: "WL-7 gauge", run: () => panel().make(ours) } as const;
const AT = { ref: "refs/tags/v4.2", name: "v4.2" };
const actions = (): Record<string, Action> => {
	const DEPTH = `${ours}${folder}/Depth.ssl`;
	// As they stand in the list: each says in whose.
	const row = (path: string, staged: string | null, unstaged: string | null, more: object = {}) => file(path, staged, unstaged, { ...more, root: ours });
	const [CHANGED, STAGED, NEW] = [row(DEPTH, null, "modified"), row(DEPTH, "modified", null), row(`${ours}${folder}/Snow.ssl`, null, "untracked")];
	const [BOTH, SETTLED] = [row(DEPTH, null, "conflict"), row(DEPTH, null, "conflict", { twoTexts: true, settled: true })];
	return {
		stage: { files: [CHANGED], run: () => git.stage([CHANGED] as any), end: { git: ["gitStage Depth.ssl ours"], says: [] } },
		"stage what is not saved": { files: [CHANGED], open: ":RETURN 1;\n", typed: true, run: () => git.stage([CHANGED] as any), end: { git: ["gitStage Depth.ssl ours"], says: ["Depth.ssl has unsaved changes: what is staged is what is saved."] } },
		"stage what git refuses": { files: [CHANGED], git: { gitStage: () => Promise.reject(new Error("the index is locked")) }, run: () => git.stage([CHANGED] as any), end: { git: ["gitStage Depth.ssl ours"], says: ["! Not staged: the index is locked"] } },
		"stage all": { files: [CHANGED, NEW], panel: true, run: () => panel().stageAll(), end: { git: ["gitStage Depth.ssl Snow.ssl ours"], says: [] } },
		unstage: { files: [STAGED], run: () => git.unstage([STAGED] as any, ours), end: { git: ["gitUnstage Depth.ssl ours"], says: [] } },
		"stage lines": { files: [CHANGED], open: ":RETURN 1;\n", run: () => git.stageSelection(false, { first: 1, last: 1, empty: true }), end: { git: ["gitStageParts Depth.ssl ours"], says: ["~Staged the change of Depth.ssl."] } },
		"take one side": { files: [BOTH], open: ":RETURN 1;\n", run: () => git.takeSide(BOTH as any, "incoming"), end: { git: ["gitTakeSide Depth.ssl incoming ours"], says: ["~Depth.ssl is taken as it came in, and staged."] } },
		"take one side over unsaved text": { files: [BOTH], open: ":RETURN 1;\n", typed: true, run: () => git.takeSide(BOTH as any, "current"), end: { git: ["gitTakeSide Depth.ssl current ours"], says: ["~Depth.ssl is kept as it was here, and staged."] } },
		"open a conflict without marks": { files: [BOTH], run: () => git.openConflict(DEPTH), end: { git: ["gitTakeSide Depth.ssl current ours"], says: ["~Depth.ssl is kept as it was here, and staged."] } },
		"look at one side": { files: [BOTH], run: () => git.showSide(BOTH as any, "incoming"), end: { git: [], says: [] } },
		"take one side everywhere": { files: [{ ...SETTLED, settled: false }], onDisk: MARKS, run: () => git.takeEverywhere(DEPTH, "current"), end: { git: [], says: ["No conflict is left in Depth.ssl."] } },
		"stage what is settled": { files: [SETTLED], open: ":RETURN 1;\n", typed: true, status: { merging: "Merge side" }, run: () => git.stageSettled(DEPTH), end: { git: ["write Depth.ssl", "gitStage Depth.ssl ours"], says: [] } },
		discard: { files: [CHANGED], open: ":RETURN 1;\n", typed: true, run: () => git.discard(CHANGED as any), end: { git: ["gitDiscard Depth.ssl ours"], says: [] } },
		"discard a new file": { files: [NEW], run: () => git.discard(NEW as any), end: { git: ["gitDiscard Snow.ssl ours"], says: [] } },
		"discard that git refuses": { files: [CHANGED], git: { gitDiscard: () => Promise.reject(new Error("the index is locked")) }, run: () => git.discard(CHANGED as any), end: { git: ["gitDiscard Depth.ssl ours"], says: ["! Not discarded: the index is locked"] } },
		"discard all where git refuses one": { files: [CHANGED, NEW], git: { gitDiscard: (path) => (path === DEPTH ? Promise.reject(new Error("the index is locked")) : void files.disk.delete(path)) }, run: () => git.discardMany([CHANGED, NEW] as any), end: { git: ["gitDiscard Depth.ssl ours", "gitDiscard Snow.ssl ours"], says: ["! Some files were not discarded: Depth.ssl: the index is locked"] } },
		"discard all": { files: [CHANGED, NEW], open: ":RETURN 1;\n", run: () => git.discardMany([CHANGED, NEW] as any), end: { git: ["gitDiscard Depth.ssl ours", "gitDiscard Snow.ssl ours"], says: [] } },
		"show a change": { files: [CHANGED], run: () => git.showChange(CHANGED as any, false), end: { git: [], says: [] } },
		"show a staged change": { files: [STAGED], run: () => git.showChange(STAGED as any, true), end: { git: [], says: [] } },
		commit: { files: [STAGED], ...make, end: { git: ["gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit with nothing staged": { files: [CHANGED], ...make, end: { git: ["gitStage Depth.ssl ours", "gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit with a file not saved": { files: [STAGED], open: ":RETURN 1;\n", typed: true, ...make, end: { git: ["write Depth.ssl", "gitStage Depth.ssl ours", "gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit without what is not saved": { files: [STAGED], open: ":RETURN 1;\n", typed: true, choose: /what is saved/, ...make, end: { git: ["gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit a merge that was settled": { files: [SETTLED], status: { merging: "Merge side" }, ...make, end: { git: ["gitStage Depth.ssl ours", "gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit a merge with a file changed since": { files: [file(DEPTH, "modified", "modified")], status: { merging: "Merge side" }, ...make, end: { git: ["gitStage Depth.ssl ours", "gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit a merge without that change": { files: [file(DEPTH, "modified", "modified")], status: { merging: "Merge side" }, choose: /without/, ...make, end: { git: ["gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"commit that git refuses": { files: [STAGED], git: { gitCommit: () => Promise.reject(new Error("the hook wants a ticket")) }, ...make, end: { git: ["gitCommit WL-7 gauge ours"], says: ["! Not committed. git said: the hook wants a ticket"] } },
		"turn to the last commit": { files: [STAGED], run: () => startAmend(ours), end: { git: [], says: [] } },
		"change the last commit": { files: [STAGED], panel: true, run: async () => (await startAmend(ours), flush(), gitPanelStateForTest().amending()[ours] && (await make.run())), end: { git: ["gitAmend Last gauge bbbbbbb ours"], says: ["~Changed the last commit: WL-7 gauge (ddddddd)"] } },
		"undo the last commit": { run: () => undoLastCommit(ours), end: { git: ["gitUndoCommit bbbbbbb ours"], says: ["~Undid “Last gauge”. Its changes are staged again."] } },
		"make a repository": { panel: true, run: () => panel().initRepoFor(ours, false), end: { git: ["gitInit ours"], says: ["~Done."] } },
		fetch: { run: () => commands.gitRemoteForRepo("fetch", ours), end: { git: ["gitRemote fetch ours"], says: ["~Done."] } },
		pull: { open: ":RETURN 1;\n", run: () => commands.gitRemoteForRepo("pull", ours), end: { git: ["gitRemote pull ours"], says: ["~Done."] } },
		"pull under unsaved text": { open: ":RETURN 1;\n", typed: true, choose: /without saving/, run: () => commands.gitRemoteForRepo("pull", ours), end: { git: ["gitRemote pull ours"], says: ["! Depth.ssl changed on disk while you have unsaved edits. Saving will ask which to keep.", "~Done."] } },
		push: { run: () => commands.gitRemoteForRepo("push", ours), end: { git: ["gitRemote push ours"], says: ["~Done."] } },
		"push a branch that no remote has": { git: { gitRemote: (_step, options) => (options.publish ? { ok: true, message: "Done." } : { ok: false, message: "No remote has main", stop: "publish" }) }, run: () => commands.gitRemoteForRepo("push", ours), end: { git: ["gitRemote push ours", `gitRemote push {"publish":true} ours`], says: ["~Done."] } },
		"push that wants a pull first": { git: { gitRemote: (step) => (step === "pull" ? { ok: true, message: "Pulled." } : { ok: false, message: "origin has more", stop: "behind" }) }, run: () => commands.gitRemoteForRepo("push", ours), end: { git: ["gitRemote push ours", "gitRemote pull ours"], says: ["~Pulled."] } },
		"create a tag": { run: () => commands.gitCreateTagForRepo(ours), end: { git: ["gitCreateTag WL-7-gauge ours WL-7 gauge"], says: ["Done."] } },
		"delete a tag": { run: () => commands.gitDeleteTagForRepo(ours), end: { git: ["gitDeleteTag v4.2 ours"], says: ["Done."] } },
		"push a tag": { run: () => commands.gitPushTagForRepo(ours), end: { git: ["gitPushTag v4.2 ours"], says: ["Done."] } },
		"push a tag to one of two remotes": { git: { gitPushTag: (_tag, remote) => (remote ? { ok: true, message: "Done." } : { ok: false, message: "", stop: "choose", remotes: ["origin", "spare"] }) }, run: () => commands.gitPushTagForRepo(ours, "v4.2"), end: { git: ["gitPushTag v4.2 ours", "gitPushTag v4.2 origin ours"], says: ["Done."] } },
		"cherry-pick": { run: () => commands.gitCherryPickForRepo(ours), end: { git: ["gitCherryPick eeeeeee ours"], says: ["Done."] } },
		"cherry-pick into a conflict": { git: { gitCherryPick: () => ({ ok: false, message: "Depth.ssl is in conflict.", conflict: true }) }, run: () => commands.gitCherryPickForRepo(ours), end: { git: ["gitCherryPick eeeeeee ours"], says: ["Depth.ssl is in conflict."] } },
		revert: { open: ":RETURN 1;\n", typed: true, run: () => commands.gitRevertForRepo(ours), end: { git: ["write Depth.ssl", "gitRevert bbbbbbb ours"], says: ["Done."] } },
		"create a branch": { run: () => commands.gitCreateBranchForRepo(ours), end: { git: ["gitCreateBranch WL-7-gauge ours"], says: ["~Done."] } },
		"create a branch from a place": { run: () => commands.gitCreateBranchFromForRepo(ours), end: { git: ["gitCreateBranch WL-7-gauge ours refs/tags/v4.2"], says: ["~Done."] } },
		"switch to a place": { run: () => commands.gitCheckoutAtForRepo(ours, AT), end: { git: ["gitCheckoutAt refs/tags/v4.2 ours false"], says: ["~Done."] } },
		"switch the branch": { open: ":RETURN 1;\n", typed: true, choose: /^side$|Save/, run: () => commands.gitSwitchBranchForRepo(ours), end: { git: ["write Depth.ssl", "gitCheckout side ours false"], says: ["~Done."] } },
		merge: { run: () => commands.gitMergeBranchForRepo(ours), end: { git: ["gitMerge side ours"], says: ["Done."] } },
		"merge that git refuses": { git: { gitMerge: () => Promise.reject(new Error("side is not there")) }, run: () => commands.gitMergeBranchForRepo(ours), end: { git: ["gitMerge side ours"], says: ["! side is not there"] } },
		"merge what only goes on": { git: { gitMerge: (_ref, _root, how) => (how ? { ok: true, message: "Done.", conflict: false } : { ok: false, message: "", conflict: false, forward: true }) }, run: () => commands.gitMergeBranchForRepo(ours), end: { git: ["gitMerge side ours", "gitMerge side ours commit"], says: ["Done."] } },
		"give up a merge": { files: [BOTH], status: { merging: "Merge side" }, run: () => commands.gitAbortMergeForRepo(ours), end: { git: ["gitMergeAbort ours"], says: ["Done."] } },
		"list the files changed": { run: () => commands.gitFilesSinceCommand(ours, AT), end: { git: ["create changed-since-v4.2.csv", "write changed-since-v4.2.csv"], says: ["1 file changed since v4.2, in 1 commit."] } },
		"review a branch": { run: () => commands.gitReviewBranchForRepo(ours), end: { git: [], says: [] } },
		"stash files": { files: [CHANGED], run: () => commands.gitStashFiles([DEPTH], ours), end: { git: [`gitStash push WL-7 gauge ours {"paths":["Depth.ssl"],"untracked":true}`], says: ["~Done."] } },
		stash: { files: [CHANGED], run: () => commands.gitStashForRepo(ours), end: { git: [`gitStash push WL-7 gauge ours {"untracked":false}`], says: ["~Done."] } },
		"stash with new files": { files: [CHANGED, NEW], choose: /new files/, run: () => commands.gitStashForRepo(ours), end: { git: [`gitStash push WL-7 gauge ours {"untracked":true}`], says: ["~Done."] } },
		"pop the last stash": { choose: /^Pop/, run: () => commands.gitStashForRepo(ours), end: { git: [`gitStash pop stash@{0} ours {"id":"ccccccc"}`], says: ["~Done."] } },
		"apply a stash": { choose: /^Apply/, run: () => commands.gitStashChoose(STASH as any, ours, false), end: { git: [`gitStash apply stash@{0} ours {"id":"ccccccc"}`], says: ["~Done."] } },
		"drop a stash": { choose: /^Drop/, run: () => commands.gitStashChoose(STASH as any, ours, false), end: { git: [`gitStash drop stash@{0} ours {"id":"ccccccc"}`], says: ["Done."] } },
		"stage all, asked where": { files: [CHANGED, NEW], panel: true, run: () => commands.gitPanelCommand("stage-all"), end: { git: ["gitStage Depth.ssl Snow.ssl ours"], says: [] } },
		"unstage all, asked where": { files: [STAGED], panel: true, run: () => commands.gitPanelCommand("unstage-all"), end: { git: ["gitUnstage Depth.ssl ours"], says: [] } },
		"commit, asked where": { files: [STAGED], panel: true, message: "WL-7 gauge", run: () => commands.gitPanelCommand("commit"), end: { git: ["gitCommit WL-7 gauge ours"], says: ["~Committed: WL-7 gauge (ccccccc)"] } },
		"turn to the last commit, asked where": { files: [STAGED], panel: true, run: () => commands.gitLastCommitCommand("amend"), end: { git: [], says: [] } },
		"undo the last commit, asked where": { run: () => commands.gitLastCommitCommand("undo"), end: { git: ["gitUndoCommit bbbbbbb ours"], says: ["~Undid “Last gauge”. Its changes are staged again."] } },
		"push, asked where": { run: () => commands.gitRemoteForRepo("push"), end: { git: ["gitRemote push ours"], says: ["~Done."] } },
		"stash, asked where": { files: [CHANGED], run: () => commands.gitStashForRepo(), end: { git: [`gitStash push WL-7 gauge ours {"untracked":false}`], says: ["~Done."] } },
		"switch the branch, asked where": { choose: /^side$/, run: () => commands.gitSwitchBranchForRepo(), end: { git: ["gitCheckout side ours false"], says: ["~Done."] } },
		"create a tag, asked where": { run: () => commands.gitCreateTagForRepo(), end: { git: ["gitCreateTag WL-7-gauge ours WL-7 gauge"], says: ["Done."] } },
	};
};

/** What changes a repository or a file, and is not only asked. */
const CHANGES = /^(write|create|git(Stage|StageParts|Unstage|Commit|Amend|UndoCommit|Discard|TakeSide|Remote|Checkout|CheckoutAt|CreateBranch|Merge|MergeAbort|CherryPick|Revert|CreateTag|DeleteTag|PushTag|Stash|Init))$/;
/** A folder that comes to the project, with a repository of its own. */
const MORE = () => repo("/more", [file("/more/Gauge.ssl", "modified", null)]);
/** The same of the folder that our files lie in: both repositories follow them, and in this one each has a change too. */
const WITHIN = () => repo(`${ours}${folder}`, [file(`${ours}${folder}/Depth.ssl`, null, "modified"), file(`${ours}${folder}/Snow.ssl`, null, "modified")]);

/** The project changes, as another window of the app says it: the repository goes, a folder comes, or another project is opened. */
export function becomes(change: Change): Promise<void> {
	project = change === "comes" ? [...project, folder ? WITHIN() : MORE()] : change === "goes" ? project.filter((each) => each.root !== ours) : [repo("/other")];
	return handleRemoteWorkspaceChange(workspace(project), change === "left" ? "reset" : "mutation");
}

/** A call as it is written down in the table: paths from the repository on, the commits by their first letters, and of a text that is written or staged only the file. */
const brief = (method: string, args: any[]) =>
	[method, .../^(write|create|gitStageParts)$/.test(method) ? args.filter((each, at) => !at || (method === "gitStageParts" && typeof each === "string")) : args.flat()]
		.filter((each) => each !== undefined && each !== null && !(typeof each === "object" && !Object.keys(each).length))
		.map((each) => (typeof each === "string" ? each : JSON.stringify(each)))
		.join(" ")
		.replaceAll(`${ours}${folder}/`, "")
		.replaceAll(`${ours}/`, "")
		.replaceAll(ours, "ours")
		.replace(/\b([a-e])\1{39}\b/g, (whole) => whole.slice(0, 7));

/** A folder comes to the project, the repository is taken out of it, or another project is opened. */
export type Change = "comes" | "goes" | "left";
/**
 * `listed`: whether git has said what the folders are now by the time the answer is heard, or only says it after. `ofFiles`:
 * the folder that comes is the one that our files lie in.
 */
export type Round = { change: Change; place: Place; listed: "before" | "after"; ofFiles?: true };
export const rounds = (change: Change, ...places: Place[]): Round[] => places.flatMap((place) => (["before", "after"] as const).map((listed) => ({ change, place, listed })));
/** The app with the project open: our repository, by itself or in the folder of another one, and what an action has to begin with. */
export async function begin(action: Omit<Action, "run" | "end">, place: Place, alone = false) {
	ours = at[place];
	dispose();
	closeReview();
	resetAll();
	gitPanelStateForTest().seedForTest({}, [], null);
	const [DEPTH, NEW] = [`${ours}${folder}/Depth.ssl`, `${ours}${folder}/Snow.ssl`];
	const around = repo("/rain", [file("/rain/Sums.ssl", "modified", null), file("/rain/Dry.ssl", null, "modified"), file("/rain/Frost.ssl", null, "conflict"), ...(place === "within" ? [file(ours, null, "untracked", { repository: true })] : [])]);
	const mine = repo(ours, action.files, action.status);
	project = place === "within" ? [around, mine] : alone ? [mine] : [mine, around];
	files.disk.set(DEPTH, { text: action.open ?? action.onDisk ?? ":RETURN 1;\n", mtime: 1 });
	files.disk.set(NEW, { text: ":RETURN 3;\n", mtime: 1 });
	open = 0;
	first.answers = counted((method, args) => answersOf(method, args, action.git ?? {}));
	setState((s) => void ((s.workspace = workspace(project)), (s.info = { host: "app" } as any), (s.messages = []), (s.mentioned = ""), (s.outputEntries = [])));
	flush();
	createRoot((end) => ((dispose = end), git.useGit(), action.panel && GitPanel()));
	flush();
	await quiet();
	if (action.open) {
		await openFile(DEPTH, { keep: true });
		flush();
		if (action.typed) (typeInto(DEPTH, ":DECLARE nDepth;\n"), flush());
	}
	if (action.panel) gitPanelStateForTest().seedForTest({ [ours]: action.message ?? "", "/rain": "Not this one", "/more": "Nor this" }, [], ours);
	flush();
	await quiet();
	return { DEPTH, NEW };
}

/** The window as it is before it is drawn: nobody asks git again by themselves. */
export const undrawn = () => dispose();

/** Does one of them, with the project changed right before the answer it waits for at `wait`, and gives what came of it. */
export async function doing(action: Action, { change, place, listed }: Round, wait = Infinity) {
	const { DEPTH } = await begin(action, place, change === "comes");
	let waits = 0;
	let changed = false;
	/** What git was told to do and what was asked, in turn; and the same after the project changed. */
	const told: string[] = [];
	const asked: string[] = [];
	const since: string[] = [];
	/** What git was asked or told of a file without the name of our repository. */
	const unnamed: string[] = [];
	/** How much of the two was before that. */
	let [toldBefore, askedBefore] = [Infinity, Infinity];
	/** What was said before the project changed. */
	let before: string[] = [];
	let shownBefore = false;
	// With several repositories it is said of which. That is one difference that there should be.
	const plain = (text: string) => text.replace(/^(~|! )?ours(?::| —) /, "$1").replaceAll(ours, "ours");
	const words = () => [...snapshot(state).messages.filter(({ text }) => !/in another tab/.test(text)).map(({ kind, text }) => (kind === "error" ? `! ${text}` : text)), ...(snapshot(state).mentioned ? [`~${snapshot(state).mentioned}`] : [])].map(plain);
	const note = (list: string[], what: string) => (list.push(plain(what)), void (changed && since.push(plain(what))));
	const lists = action.panel || change === "left";
	let [listing, held, askedAgain, changing] = [0, undefined as Promise<void> | undefined, () => {}, undefined as Promise<unknown> | undefined];
	const waited = async <T,>(answer: T | Promise<T>): Promise<T> => {
		// Git has done it, or somebody has answered, and then the project changes before that is heard.
		await Promise.resolve(answer).catch(() => {});
		if (++waits !== wait) return answer;
		// What was on its way already is of before.
		await turn();
		changed = true;
		[toldBefore, askedBefore] = [told.length, asked.length];
		before = words();
		shownBefore = currentReviewSync() !== null;
		setState((s) => void ((s.messages = []), (s.mentioned = "")));
		let free = () => {};
		held = new Promise((done) => (free = done));
		const asksAgain = new Promise<void>((done) => (askedAgain = done));
		changing = becomes(change);
		await Promise.race([changing, asksAgain]);
		flush();
		if (listed === "after") void turn().then(free);
		else {
			free();
			for (let turns = 0; turns < 3; turns = listing ? 0 : turns + 1) await turn();
			flush();
		}
		return answer;
	};
	const inner = first.answers;
	let going = true;
	first.answers = counted((method, args) => {
		if (!going || !/^git|^(read|write|create|sizes)$/.test(method)) return inner(method, args);
		const named = args.flatMap((each) => (typeof each === "string" && each.startsWith("/") ? [each] : []));
		if (/^git/.test(method) && !named.includes(ours) && (named.length || Array.isArray(args[0]))) unnamed.push(brief(method, args));
		if (CHANGES.test(method) && !(method === "gitStash" && args[0] === "list")) note(told, brief(method, args));
		const list = /^git(Repos|Status)$/.test(method);
		if (held && list) askedAgain();
		if (list) listing++;
		const says = (held && list ? held : Promise.resolve()).then(() => inner(method, args)).finally(() => void (list && listing--));
		return (list && !lists) || (action.panel && /^git(OwnChanges|RecentLog|TicketLog)$/.test(method)) ? says : waited(says);
	});
	const pick = <T,>(what: string, of: T[], words: (one: T) => string) => {
		note(asked, what);
		const which = /^Select repository/.test(what) ? /^ours$/ : action.choose;
		// One that asks without an end has an end here.
		return asked.length > 20 ? null : waited(of.find((one) => which?.test(words(one))) ?? of[0] ?? null);
	};
	dialogs.choose = (question, options = []) => pick(question, options, (one) => one);
	dialogs.quickPick = ({ title, items }) => Promise.resolve(pick(title ?? "", items, (one) => one.label)).then((one) => one?.value);
	dialogs.ask = (question, initial) => pick(question, [/save/i.test(question) ? (initial ?? null) : "WL-7 gauge"], String);
	await action.run();
	await changing;
	flush();
	await quiet();
	flush();
	going = false;
	const now = snapshot(state);
	const after = words();
	return {
		waits, changed, told, asked, since, unnamed, after, toldSince: told.slice(toldBefore), askedSince: asked.slice(askedBefore),
		said: [...before, ...after],
		opened: !shownBefore && currentReviewSync() !== null,
		conflicts: now.conflicts,
		/** What stands in the app when it is over. */
		stands: { text: documents.has(DEPTH) ? textOf(DEPTH) : null, conflicts: now.conflicts, dirty: Object.keys(now.dirty).filter((path) => now.dirty[path]), shown: currentReviewSync()?.title ?? null, draft: gitPanelStateForTest().drafts()[ours] ?? "", files: git.repoStatusFor(ours)?.files.map((each) => [each.path, each.staged, each.unstaged]) },
	};
}
export type Run = Awaited<ReturnType<typeof doing>>;

/** Each of them in the table, with where the repository lies. */
export const inTurn = (place: Place, only?: string): [string, Action][] => ((ours = at[place]), Object.entries(actions()).filter(([name]) => !only || name === only));

/** Each of them, with the project changed at each place where it waits, one after another; and which of them do not come to what they should. */
export async function wrong(round: Round, look: (now: Run, end: End, undisturbed: Run) => [is: unknown, should: unknown]): Promise<unknown[]> {
	const found: unknown[] = [];
	folder = round.ofFiles ? "/gauges" : "";
	for (const [name, action] of inTurn(round.place)) {
		const undisturbed = await doing(action, round);
		if (!undisturbed.waits) found.push(`${name}: it waits for nothing`);
		const [is, should] = [{ git: undisturbed.told, says: undisturbed.said }, action.end];
		if (!Bun.deepEquals(is, should)) found.push([`${name}, undisturbed`, is, should]);
		for (let wait = 1; wait <= undisturbed.waits; wait++) {
			const now = await doing(action, round, wait);
			const [is, should] = look(now, action.end, undisturbed);
			if (!now.changed || !Bun.deepEquals(is, should)) found.push([`${name}, at ${wait} of ${undisturbed.waits}`, is, should]);
		}
	}
	return found;
}
