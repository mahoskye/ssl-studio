// What the view asks and shows of branches, conflicts, files that move and changes of the agent that are taken back,
// against a backend that is a function here.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot, untrack } from "solid-js";
import { stashName } from "../src/shared/gitStatus";
import { DEFAULT_SETTINGS, type GitBranchesResult } from "../src/shared/protocol";
import { connectTestRpc, dialogs, disconnectTestRpc, documents, files, first, openFile, resetAll, setState, state, textOf, until } from "./viewWithFakeServer";
import { allAnswered } from "./late";

const { gitCheckoutAtForRepo, gitCreateBranchForRepo, gitCreateBranchFromForRepo, gitFilesSinceCommand, gitMergeBranchForRepo, gitStashFiles, gitStashForRepo, gitSwitchBranchForRepo, runCommand } = await import("../src/view/commands");
const { gitRepos, openConflict, refreshGit, showSide } = await import("../src/view/git");
const { docs, useProject, wrapsLines } = await import("../src/view/project");
const { closeReview, currentReviewSync, openReview } = await import("../src/view/editor/Review");
const { explorerMove, explorerPrompts } = await import("../src/view/panels/Explorer");
const { changes, runEditorTool, setChanges, takenBackIn, undoChanges } = await import("../src/view/agent/editorTools");
const { composeQuestion } = await import("../src/view/agent/logic");
const { agent, setAgent } = await import("../src/view/agent/store");
const { openFolder, pathChanges } = await import("../src/view/state");
const { GO_ON, lastAsked } = await import("../src/view/agent/feed");
const { editorKeyLeft } = await import("../src/view/keys");

const calls: { method: string; args: unknown[] }[] = [];
const called = (method: string) => calls.filter((call) => call.method === method).map((call) => call.args);
const said = () => snapshot(state).notices.map((notice) => notice.text);
let branches: GitBranchesResult;

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	closeReview();
	calls.length = 0;
	branches = { current: "main", branches: [{ name: "main", current: true }, { name: "feature/a", current: false }], remote: [], further: [] } as any;
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		s.notices = [];
	});
	flush();
	first.answers = (method, args) => {
		calls.push({ method, args });
		if (method === "gitBranches") return branches;
		if (method === "gitHeadSha") return "b".repeat(40);
		if (method === "docs") return [];
		if (method === "gitCheckout") return { ok: true, message: `Switched to ${args[0]}` };
		return undefined;
	};
});

describe("branches", () => {
	test("A branch that only a remote has is offered, and going to it says which remote", async () => {
		branches.remote = [{ remote: "origin", name: "feature/b", lastSubject: "A-2 Second" }] as any;
		const offered: string[] = [];
		dialogs.quickPick = ({ items }) => (offered.push(...items.map((item) => item.label)), items.find((item) => item.label === "origin/feature/b")!.value);
		await gitSwitchBranchForRepo("/ws");
		expect(offered).toContain("feature/a");
		expect(called("gitCheckout")).toEqual([["feature/b", "/ws", "origin", false]]);
	});

	test("[REQ-34] a command that comes before git has said which repositories there are waits for it, and asks which of two is meant", async () => {
		setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: ["/ws", "/wells"].map((path) => ({ path, name: path.slice(1), primary: path === "/ws" })) }));
		flush();
		const before = first.answers;
		let answer = (_: unknown) => {};
		first.answers = (method, args) => (method === "gitRepos" ? new Promise((done) => (answer = done)) : before(method, args));
		const lists: string[] = [];
		dialogs.quickPick = ({ title }) => (lists.push(title!), null);
		const merge = gitMergeBranchForRepo();
		await allAnswered();
		expect(lists).toEqual([]);
		answer(["/ws", "/wells"].map((root) => ({ root, name: root.slice(1), folderRoots: [root], readOnly: false, status: { branch: "main", files: [] } })));
		await merge;
		expect(lists).toEqual(["Select repository — Merge Branch"]);
	});

	test("In a repository without a commit the branch of the same name on the remote can be gone to", async () => {
		branches = { current: "main", branches: [], remote: [{ remote: "origin", name: "main", lastSubject: "A-1 First" }], further: [] } as any;
		dialogs.quickPick = ({ items }) => items.find((item) => item.label === "origin/main")!.value;
		await gitSwitchBranchForRepo("/ws");
		expect(called("gitCheckout")).toEqual([["main", "/ws", "origin", false]]);
	});

	test("[REQ-34] a tag is checked out from the list of branches, and commits that are on no branch are asked about before", async () => {
		let made = true;
		const before = first.answers;
		first.answers = (method, args) => {
			if (method === "gitCheckoutAt") return calls.push({ method, args }), { ok: true, message: "Switched to v2.4.0, commit 7c05035, on no branch." };
			if (method === "gitCreateBranch") return calls.push({ method, args }), { ok: made, message: "Made." };
			if (method === "gitTags") return [{ name: "v2.4.0", time: 1, sha: "7c05035" }];
			if (method === "gitRecentLog") return [{ sha: "a".repeat(40), shortSha: "aaaaaaa", subject: "Now", time: 2 }, { sha: "3292043970".padEnd(40, "0"), shortSha: "3292043", subject: "Before", time: 1 }];
			return before(method, args);
		};
		const picks: ((items: any[]) => any)[] = [];
		dialogs.quickPick = ({ items }) => picks.shift()!(items);
		const named = (label: string) => (items: any[]) => items.find((item) => item.label === label)!.value;
		picks.push(named("Switch to a tag or commit…"), named("v2.4.0"));
		await gitSwitchBranchForRepo("/ws");
		expect(called("gitCheckoutAt")).toEqual([["refs/tags/v2.4.0", "/ws", false]]);
		// A commit is found by as much of its id as somebody has, and the one that the folder is at is not offered.
		picks.push((items) => (expect(items.some((item) => item.label === "Now")).toBe(false), items.find((item) => item.keywords?.includes("3292043970"))!.value));
		await gitCheckoutAtForRepo("/ws");
		expect(called("gitCheckoutAt")[1]).toEqual(["3292043970".padEnd(40, "0"), "/ws", false]);

		// Two commits are on no branch: to stay, to make a branch for them, or to leave them.
		branches = { ...branches, current: "bbbbbbb", alone: 2 };
		const asked: [string, readonly string[]][] = [];
		const answers = [null, "Create branch…", "Leave them"];
		dialogs.choose = (question, options) => (asked.push([question, options!]), answers.shift() ?? null);
		dialogs.ask = () => "kept";
		const away = [() => gitSwitchBranchForRepo("/ws"), () => gitCheckoutAtForRepo("/ws", { ref: "refs/tags/v2.4.0", name: "v2.4.0" })];
		for (const go of away) {
			answers.splice(0, 3, null, "Create branch…", "Leave them");
			calls.length = 0;
			const gone = () => called("gitCheckout").length + called("gitCheckoutAt").length;
			// Stayed; with a branch for them the way goes on to where one wanted to go, and not without one that git refused.
			for (const [name, times] of [[undefined, 0], ["kept", 1], [undefined, 2]] as const) {
				picks.push(named("feature/a"));
				await go();
				expect([gone(), called("gitCreateBranch").at(-1)?.[0]]).toEqual([times, times ? "kept" : name]);
			}
			made = false;
			answers.push("Create branch…");
			picks.push(named("feature/a"));
			await go();
			made = true;
			expect(gone()).toBe(2);
			picks.length = 0;
		}
		expect(new Set(asked.map(([question]) => question))).toEqual(new Set(["2 commits made here are on no branch. Once you leave them, they are listed nowhere."]));
		// A branch that begins elsewhere leaves them too; one that begins here takes them along.
		answers.splice(0, 3, null);
		calls.length = 0;
		await gitCreateBranchForRepo("/ws", { ref: "refs/tags/v2.4.0", name: "v2.4.0" });
		expect(called("gitCreateBranch")).toEqual([]);
		await gitCreateBranchForRepo("/ws");
		expect(called("gitCreateBranch").length).toBe(1);
		// Chosen in the graph, the commit one stands on is here as well: one question, which is for the name.
		calls.length = 0;
		asked.length = 0;
		await gitCreateBranchForRepo("/ws", { ref: "b".repeat(40), name: "bbbbbbb" });
		expect([asked, called("gitCreateBranch").map(([name, , ref]) => [name, ref])]).toEqual([[], [["kept", undefined]]]);
	});

	test("[REQ-34], [REQ-08] what no branch is called goes along to the name of a new one, and a commit's number to the list of commits, where one of another branch is found too", async () => {
		const [last, before, far] = [["Now", "a"], ["Before", "3"], ["WL-9 The tide in metres", "7c05"]].map(([subject, sha]) => ({ subject, sha: sha!.padEnd(40, "0"), shortSha: sha!.padEnd(7, "0"), time: 1 }));
		const was = first.answers;
		first.answers = (method, args) => {
			if (method === "gitRecentLog") return [last, before];
			if (method === "gitTags") return [{ name: "R2026.11", sha: "7c05000", time: 1 }];
			if (method === "gitFilesSince") return calls.push({ method, args }), { files: [], commits: 0 };
			if (method === "gitCommitAt") return calls.push({ method, args }), far!.sha.startsWith(String(args[0])) ? far : null;
			if (method === "gitCheckoutAt" || method === "gitCreateBranch") return calls.push({ method, args }), { ok: true, message: "Done." };
			return was(method, args);
		};
		const lists: any[] = [];
		const typing = (words: string, label: string) => (dialogs.quickPick = (options: any) => {
			lists.push(options);
			const line = options.items.find((item: any) => item.label === label);
			if (!line) return null;
			line.further(words);
			return line.value;
		});
		const asked: (string | undefined)[] = [];
		dialogs.ask = (_, value) => (asked.push(value), value ?? null);
		typing("tide gauges 2", "Create new branch…");
		await gitSwitchBranchForRepo("/ws");
		expect([asked, called("gitCreateBranch")]).toEqual([["tide-gauges-2"], [["tide-gauges-2", "/ws", undefined]]]);

		typing("7c05000", "Switch to a tag or commit…");
		await gitSwitchBranchForRepo("/ws");
		const places = lists.at(-1);
		expect([places.title.replace(/^ws — /, ""), places.value, places.items.map((item: any) => item.label)]).toEqual(["Switch to a tag or commit", "7c05000", ["R2026.11", "feature/a", "Before"]]);
		const [found] = await places.find("7c05000");
		expect([found.label, found.value, found.keywords]).toEqual(["WL-9 The tide in metres", { ref: far!.sha, name: "7c05000" }, far!.sha]);
		// Words are no number, and one that there is not is not in the list.
		expect([await places.find("tides"), await places.find("beef123"), called("gitCommitAt").map(([id]) => id)]).toEqual([[], [], ["7c05000", "beef123"]]);
		const meant = lists.at(-2).items.find((item: any) => item.label === "Switch to a tag or commit…").meant;
		expect(["7c05000", "7C05000AB", "7c05", "tides", "2026-04"].map(meant)).toEqual([true, true, false, false, false]);
		// A tag is meant by its name, and by the beginning of it. The next release has none yet, and gets a branch.
		expect(["R2026.11", "r2026.1", "R2026.12", "2026.11"].map(meant)).toEqual([true, true, false, false]);

		// Wherever a place in the history is asked for, such a commit is found, and is the one that is taken.
		calls.length = 0;
		dialogs.quickPick = async (options: any) => (await options.find(far!.sha.slice(0, 9)))[0].value;
		dialogs.ask = () => "tides";
		await gitFilesSinceCommand("/ws");
		await gitCreateBranchFromForRepo("/ws");
		expect([called("gitFilesSince").map(([ref]) => ref), called("gitCreateBranch")]).toEqual([[far!.sha], [["tides", "/ws", far!.sha]]]);
	});

	test("[REQ-09], [REQ-13] the message of a stash begins with the ticket that is offered for a commit of the same changes", async () => {
		const was = first.answers;
		const list = (key: string, of = "/ws") => ({ path: `${of}/CHANGES.md`, staged: null, unstaged: "modified", begins: { staged: [], unstaged: [key] } });
		const script = (path: string, unstaged = "modified") => ({ path, staged: null, unstaged });
		const status = (...files: object[]) => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files });
		const own = status(list("GN-4"), script("/ws/src/Tide.ssl"));
		first.answers = (method, args) => {
			if (method === "gitStatus") return own;
			if (method === "gitRepos") return [{ root: "/ws", name: "ws", folderRoots: ["/ws"], status: own }, { root: "/tides", name: "tides", folderRoots: ["/tides"], status: status(script("/tides/Ebb.ssl"), script("/tides/Flood.ssl", "untracked")) }];
			return method === "gitStash" ? { ok: true, message: "", entries: [] } : was(method, args);
		};
		const asked: (string | undefined)[] = [];
		dialogs.ask = (_, value) => (asked.push(value), null);
		dialogs.quickPick = () => "push";
		/** What the box begins with, for what is asked. */
		const begins = async (stash: () => Promise<void>) => {
			await stash();
			return asked.splice(0);
		};
		setState((s) => { s.settings.activeTicket = "GN-2"; });
		await refreshGit();
		flush();
		expect(await begins(() => gitStashFiles(["/ws/CHANGES.md"], "/ws"))).toEqual(["GN-4: "]);
		expect(await begins(() => gitStashForRepo("/ws"))).toEqual(["GN-4: WIP"]);
		// What is put aside is often just what does not belong to the commit: the files that stay say nothing of it.
		expect(await begins(() => gitStashFiles(["/ws/src/Tide.ssl"], "/ws"))).toEqual(["GN-2: "]);

		// The tickets are the project's: in another repository none is offered for a commit either.
		setState((s) => { s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/tides", name: "tides" }] } as any; });
		await refreshGit();
		flush();
		expect(await begins(() => gitStashFiles(["/tides/Ebb.ssl"], "/tides"))).toEqual([""]);
		expect(await begins(() => gitStashForRepo("/tides"))).toEqual([""]);
		expect(await begins(() => gitStashForRepo("/ws"))).toEqual(["GN-4: WIP"]);
	});

	test("[REQ-09], [REQ-13] new files that stay where they are do not name the stash of the others", async () => {
		const was = first.answers;
		const files = [{ path: "/ws/docs/tickets/GN-4/levels.csv", staged: null, unstaged: "untracked" }, { path: "/ws/src/Tide.ssl", staged: null, unstaged: "modified" }];
		first.answers = (method, args) => {
			if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files };
			if (method === "docs") return [{ path: "/ws/docs/tickets/GN-4/GN-4.md", name: "GN-4.md", group: "tickets", exists: true, ticket: "GN-4", ticketFolder: "/ws/docs/tickets/GN-4" }];
			return method === "gitStash" ? { ok: true, message: "", entries: [] } : was(method, args);
		};
		const stop = createRoot((end) => (useProject(), end));
		try {
			setState((s) => { s.settings.activeTicket = "GN-2"; });
			await refreshGit();
			await until(() => docs().length === 1);
			const asked: (string | undefined)[] = [];
			dialogs.ask = (_, value) => (asked.push(value), null);
			for (const kind of ["push", "push-all"]) {
				dialogs.quickPick = () => kind;
				await gitStashForRepo("/ws");
			}
			expect(asked).toEqual(["GN-2: WIP", "GN-4: WIP"]);
		} finally {
			stop();
		}
	});

	test("[REQ-09] the latest stash is popped with one command, and only a repository that has one is meant", async () => {
		const before = first.answers;
		const status = (more: object) => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [], ...more });
		let stashed = ["/wells"];
		const repo = (root: string) => ({ root, name: root.slice(1), folderRoots: [root], status: status(stashed.includes(root) ? { stashes: 1 } : {}) });
		first.answers = (method, args) => {
			if (method === "gitRepos") return [repo("/ws"), repo("/wells")];
			if (method === "gitStatus") return status({});
			if (method !== "gitStash") return before(method, args);
			calls.push({ method, args });
			return { ok: true, message: "Back.", entries: stashed.length ? [{ ref: "stash@{0}", message: "On main: rain", id: "b".repeat(40) }] : [] };
		};
		setState((s) => void s.workspace!.folders!.push({ path: "/wells", name: "wells", primary: false }));
		flush();
		const lists: string[] = [];
		const rows: string[] = [];
		dialogs.quickPick = ({ title, items }: any) => (lists.push(title!), rows.push(...items.map((each: any) => each.detail ?? each.label)), null);
		/** The window has heard of these stashes. A look at git that another one overtakes brings nothing. */
		const heard = async () => (await refreshGit(), await until(() => (flush(), gitRepos()?.filter((each) => each.status?.stashes).map((each) => each.root).join() === stashed.join())));
		const popped = () => called("gitStash").filter(([what]) => what === "pop").length;
		await heard();
		runCommand("git-stash-pop");
		await until(() => popped() > 0);
		expect([lists, called("gitStash").filter(([what]) => what === "pop")]).toEqual([[], [["pop", "stash@{0}", "/wells", { id: "b".repeat(40) }]]]);
		// Of two that have one it is asked which.
		stashed = ["/ws", "/wells"];
		await heard();
		runCommand("git-stash-pop");
		await until(() => lists.length > 0);
		expect(lists).toEqual(["Select repository — Pop Latest Stash"]);
		// With none there is nothing to choose a repository for.
		stashed = [];
		await heard();
		runCommand("git-stash-pop");
		await until(() => said().at(-1) === "Nothing is stashed.");
		expect([lists.length, said().at(-1)]).toEqual([1, "Nothing is stashed."]);
		// Text that is not saved yet can be put aside: whether to save it is asked on the way.
		calls.length = rows.length = 0;
		files.disk.set("/wells/src/Dip.ssl", { text: ":RETURN 1;", mtime: 1 });
		await openFile("/wells/src/Dip.ssl", { keep: true });
		setState((s) => void (s.dirty["/wells/src/Dip.ssl"] = true));
		flush();
		runCommand("git-stash");
		await until(() => rows.length > 0);
		expect([said().filter((text) => text.includes("Nothing has changed")), called("gitStash").map(([, , root]) => root)]).toEqual([[], ["/wells"]]);
		expect(rows).toEqual(["Not saved yet: Dip.ssl"]);
		documents.delete("/wells/src/Dip.ssl");
		setState((s) => void (s.dirty = {}));
		lists.length = 1;
		// Something was put aside in a terminal, and the window has not heard of it: git is asked before that is said.
		stashed = ["/ws"];
		calls.length = 0;
		runCommand("git-stash-pop");
		await until(() => popped() > 0);
		expect([lists.length, called("gitStash").filter(([what]) => what === "pop").map(([, , root]) => root)]).toEqual([1, ["/ws"]]);
	});

	test("A merge that git did not commit is shown as what it is, and the files are read again", async () => {
		const before = first.answers;
		first.answers = (method, args) => (method === "gitMerge" ? (calls.push({ method, args }), { ok: false, staged: true, message: "feature/a is merged and staged, but git did not commit it." }) : before(method, args));
		dialogs.quickPick = ({ items }) => items.find((item) => item.label === "feature/a")!.value;
		await gitMergeBranchForRepo("/ws");
		flush();
		expect(said()).toContain("feature/a is merged and staged, but git did not commit it.");
		expect(calls.slice(calls.findIndex((call) => call.method === "gitMerge")).map((call) => call.method)).toContain("gitStatus");
	});

	test("Where a merge could just move the branch on it is asked how, and nothing is merged on a no", async () => {
		const how: unknown[] = [];
		const before = first.answers;
		first.answers = (method, args) => (method === "gitMerge" ? (how.push(args[2] ?? null), args[2] ? { ok: true, message: "Merged." } : { ok: false, forward: true, message: "" }) : before(method, args));
		dialogs.quickPick = ({ items }) => items.find((item) => item.label === "feature/a")!.value;
		const asked: (string[] | undefined)[] = [];
		dialogs.choose = (_, options) => (asked.push(options), null);
		await gitMergeBranchForRepo("/ws");
		expect(how).toEqual([null]);
		dialogs.choose = (_, options) => options![0]!;
		await gitMergeBranchForRepo("/ws");
		expect(how).toEqual([null, null, "commit"]);
		// What is new on main is only taken in.
		branches = { ...branches, current: "feature/a", branches: [{ name: "main", current: false }, { name: "feature/a", current: true }] } as any;
		dialogs.quickPick = ({ items }) => items.find((item) => item.label === "main")!.value;
		await gitMergeBranchForRepo("/ws");
		expect(how.at(-1)).toBe("forward");
		expect(asked).toEqual([["With a merge commit", "Move main on to it"]]);
	});

	test("What the other branch changed in a file in conflict is shown beside what both began with", async () => {
		const texts: Record<string, string | null> = { before: "one\ntwo\n", here: "", there: "one\n2\n" };
		const before = first.answers;
		first.answers = (method, args) => (method === "gitBase" ? texts[String(args[1])] : before(method, args));
		const file = { path: "/ws/a.md", staged: null, unstaged: "conflict", twoTexts: true } as const;
		await showSide(file, "incoming");
		flush();
		expect(currentReviewSync()).toMatchObject({ title: "a.md: incoming changes", original: "one\ntwo\n", proposed: "one\n2\n", path: "/ws/a.md" });
		closeReview();
		texts.here = null;
		const none = first.answers;
		first.answers = (method, args) => (method === "gitBase" && args[1] === "here" ? Promise.reject(new Error("not text")) : none(method, args));
		await showSide(file, "current");
		expect(currentReviewSync()).toBeNull();
		expect(said().at(-1)).toContain("nothing of it to compare");
	});
});

test("Before it is said whether a removed file stays removed, what the other side changed in it can be seen", async () => {
	const file = { path: "/ws/a.md", staged: null, unstaged: "conflict", gone: "here" };
	const before = first.answers;
	first.answers = (method, args) => {
		if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, merging: "Merge branch 'b'", files: [file] };
		if (method === "gitBase") return args[1] === "before" ? "one\n" : "two\n";
		if (method === "read") return { text: "two\n", encoding: "utf-8", binary: false, size: 4, mtime: 1 };
		return before(method, args);
	};
	await refreshGit();
	flush();
	const offered: string[][] = [];
	dialogs.quickPick = ({ items }) => (offered.push(items.map((item) => item.label)), items.find((item) => item.label === "Show incoming changes")?.value);
	await openConflict("/ws/a.md");
	flush();
	expect(offered).toEqual([["Accept current", "Accept incoming", "Show incoming changes", "Open the file"]]);
	expect(currentReviewSync()).toMatchObject({ title: "a.md: incoming changes", original: "one\n", proposed: "two\n" });
	expect(called("gitTakeSide")).toEqual([]);
});

test("Before a stash is dropped it is said what is lost with it, and not that its changes are nowhere else", async () => {
	const before = first.answers;
	first.answers = (method, args) => (method === "gitStash" && args[0] === "list" ? { ok: true, message: "", entries: [{ ref: "stash@{0}", message: "On main: words", id: "a".repeat(40) }] } : before(method, args));
	const steps = ["list", "stash@{0}", "drop"];
	const questions: string[] = [];
	dialogs.quickPick = () => steps.shift() ?? null;
	dialogs.choose = (question) => (questions.push(question), null);
	await gitStashForRepo("/ws");
	expect(questions).toEqual(['Drop the stash "words"? A change that is only in it goes with it.']);
});

test("[REQ-09] A repository with stashes has one row that says how many, and opens to them, each with what can be done with it", async () => {
	const { GitPanel, StashRows } = await import("../src/view/panels/Git");
	const before = first.answers;
	let entries = [{ ref: "stash@{0}", message: "On main: rain", id: "b".repeat(40) }, { ref: "stash@{1}", message: "WIP on main: 1a2b3c4 Gauges", id: "a".repeat(40) }];
	const status = () => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [], ...(entries.length ? { stashes: entries.length } : {}) });
	first.answers = (method, args) => {
		if (method === "gitStatus") return calls.push({ method, args }), status();
		if (method === "gitRepos") return [{ root: "/ws", name: "ws", folderRoots: ["/ws"], status: status() }, { root: "/wells", name: "wells", folderRoots: ["/wells"], status: { ...status(), stashes: undefined } }];
		if (method !== "gitStash") return before(method, args);
		calls.push({ method, args });
		if (args[0] === "drop") entries = entries.filter((entry) => entry.id !== (args[3] as any).id);
		return { ok: true, message: "Done.", entries };
	};
	const g = globalThis as any;
	const drawn: any[] = [];
	/** What of a component is on the page: its rows, and where the row of the stashes stands. */
	const walk = (node: any): void => {
		if (Array.isArray(node)) return node.forEach(walk);
		const props = node?.props;
		if (!props) return;
		if (node.type === StashRows || String(props.class).startsWith("tree-row")) drawn.push(node.type === StashRows ? { stashes: props } : props);
		if ("when" in props) return void (props.when && walk(typeof props.children === "function" ? props.children(() => props.when) : props.children));
		if ("each" in props) return (props.each ?? []).forEach((item: any) => walk(props.children(props.keyed ? () => item : item, () => 0)));
		if (node.type?.name === "RepoChangesSection") return walk(node.type(props));
		walk(props.children);
	};
	const settle = async () => {
		for (let i = 0; i < 3; i++) {
			await allAnswered();
			flush();
		}
	};
	let dispose = () => {};
	const draw = async (what: () => unknown) => {
		dispose();
		// Drawn once for what it asks, and again for what it then shows.
		createRoot((d) => ((dispose = d), what()));
		await settle();
		drawn.length = 0;
		untrack(() => createRoot(() => walk(what())));
		return drawn;
	};
	const listAsked = () => called("gitStash").filter(([what]) => what === "list").length;
	g.__sslCaptureJsx = true;
	try {
		// In the panel it stands where nothing has changed either, once, and with no stash there is nothing in its place.
		const inPanel = async () => {
			await refreshGit();
			flush();
			return (await draw(() => GitPanel())).flatMap((each) => (each.stashes ? [[each.stashes.root, each.stashes.count]] : []));
		};
		expect(await inPanel()).toEqual([["/ws", 2]]);
		setState((s) => void s.workspace!.folders!.push({ path: "/wells", name: "wells", primary: false }));
		flush();
		expect(await inPanel()).toEqual([["/ws", 2]]);
		setState((s) => void s.workspace!.folders!.pop());
		flush();

		const rows = () => draw(() => StashRows({ root: "/ws", count: entries.length, readOnly: false }));
		const [head, ...none] = await rows();
		expect([head.label, none.length, head.expanded, listAsked()]).toEqual(["2 stashes", 0, false, 0]);
		head.onToggle();
		flush();
		const open = await rows();
		expect(open.map((row) => row.label)).toEqual(["2 stashes", "rain", stashName("WIP on main: 1a2b3c4 Gauges")]);
		expect(listAsked()).toBeGreaterThan(0);

		// Enter asks as the command does, and what is chosen is done to that stash, by its commit as well as its place.
		dialogs.quickPick = () => "drop";
		dialogs.choose = (_, options) => options![0]!;
		const seen = called("gitStatus").length;
		open[2].onActivate();
		await settle();
		expect(called("gitStash").filter(([what]) => what === "drop")).toEqual([["drop", "stash@{1}", "/ws", { id: "a".repeat(40) }]]);
		expect(called("gitStatus").length).toBeGreaterThan(seen);
		const left = await rows();
		expect(left.map((row) => row.label)).toEqual(["1 stash", "rain"]);

		// The menu key has the same in a menu at the row.
		const { rowMenuOpen } = await import("../src/view/panels/RowMenu");
		left[1].onMenu({ x: 1, y: 1 });
		await settle();
		expect(rowMenuOpen()).toBe(true);
	} finally {
		delete g.__sslCaptureJsx;
		dispose();
		resetAll();
	}
});

test("The lines of a document are wrapped, whatever is set for code", () => {
	expect(["a.md", "a.markdown", "a.ssl", "a.csv", null].map((path) => wrapsLines(path, false))).toEqual([true, true, false, false, false]);
	expect(wrapsLines("a.ssl", true)).toBe(true);
});

test("Whether lines are wrapped is asked of what is in front: a comparison of a script over a document can be", async () => {
	const { commands } = await import("../src/view/commands");
	const wrap = commands.find((command) => command.id === "word-wrap")!;
	for (const name of ["a.md", "a.ssl"]) files.disk.set(`/ws/${name}`, { text: "one\n", mtime: 1 });
	await openFile("/ws/a.md", { keep: true });
	flush();
	await wrap.run();
	expect(said()).toEqual(["The lines of a document are always wrapped."]);
	const before = first.answers;
	first.answers = (method, args) => before(method, args) ?? (method === "settings" ? { effective: DEFAULT_SETTINGS, user: {}, workspace: {} } : method === "saveSettings" ? DEFAULT_SETTINGS : undefined);
	await openReview({ title: "a.ssl", path: "/ws/a.ssl", original: "one\n", proposed: "two\n" } as any);
	flush();
	await wrap.run();
	await until(() => called("saveSettings").length > 0);
	await allAnswered();
	expect(called("saveSettings").length).toBe(1);
	expect(said().filter((words) => words.includes("always wrapped")).length).toBe(1);
});

test("The open file is moved into a folder that is browsed for, and stays where it is without an answer", async () => {
	files.disk.set("/ws/docs/a.md", { text: "# A\n", mtime: 1 });
	await openFile("/ws/docs/a.md", { keep: true });
	flush();
	const asked: any[] = [];
	const browse = explorerPrompts.browsePath;
	try {
		explorerPrompts.browsePath = async (options) => (asked.push(options), null);
		await explorerMove();
		expect(asked[0]).toMatchObject({ title: "Move a.md into which folder?", mode: "folder", dir: "/ws/docs" });
		expect(called("rename")).toEqual([]);
		explorerPrompts.browsePath = async () => ({ path: "/ws/docs/papers", replacing: false });
		await explorerMove();
		expect(called("rename")).toEqual([["/ws/docs/a.md", "/ws/docs/papers/a.md"]]);
	} finally {
		explorerPrompts.browsePath = browse;
	}
});

describe("the agent", () => {
	test("What is undone of its changes is said, and told with the next question, once", async () => {
		files.disk.set("/ws/src/One.ssl", { text: "new\n", mtime: 1 });
		await openFile("/ws/src/One.ssl", { keep: true });
		(documents.get("/ws/src/One.ssl")!.model as any).deltaDecorations = () => [];
		setChanges((s) => void (s.list = [{ path: "/ws/src/One.ssl", before: "old\n", after: "new\n", added: 1, removed: 1, by: "ses-1" }]));
		flush();
		await undoChanges();
		flush();
		expect(textOf("/ws/src/One.ssl")).toBe("old\n");
		expect(changes.list).toHaveLength(0);
		expect(said()).toContain("One.ssl is as before the agent.");
		// Another conversation has changed nothing.
		expect(takenBackIn("ses-2").files).toEqual([]);
		expect(takenBackIn(null).files).toEqual([]);
		const { files: takenBack, told } = takenBackIn("ses-1");
		expect(takenBack).toEqual(["src/One.ssl"]);
		// A question that was not sent has told nobody.
		expect(takenBackIn("ses-1").files).toEqual(["src/One.ssl"]);
		pathChanges.renamed.forEach((told) => told((path: string) => path.replace("One.ssl", "Two.ssl")));
		expect(takenBackIn("ses-1").files).toEqual(["src/Two.ssl"]);
		expect(composeQuestion("Try again", null, undefined, { takenBack })).toStartWith("I have undone what you changed in src/One.ssl: there it is as it was before your change.\nTry again");
		told();
		expect(takenBackIn("ses-1").files).toEqual([]);
	});

	test("One change that cannot be undone keeps none of the others from it, and none from being said", async () => {
		const answers = first.answers;
		first.answers = (method, args) => {
			if (method === "trash" && String(args[0]).endsWith("Bad.ssl")) throw new Error("the disk is read-only.");
			return answers(method, args);
		};
		for (const name of ["Bad.ssl", "Good.ssl"]) files.disk.set(`/ws/src/${name}`, { text: "made\n", mtime: 1 });
		setChanges((s) => void (s.list = ["Bad.ssl", "Good.ssl"].map((name) => ({ path: `/ws/src/${name}`, before: null, after: "made\n", added: 1, removed: 0, by: "ses-1" }))));
		flush();
		await undoChanges();
		flush();
		expect(said()).toEqual(expect.arrayContaining([expect.stringContaining("Bad.ssl was not undone: "), "Good.ssl is gone again."]));
		expect(changes.list.map((change) => change.path)).toEqual(["/ws/src/Bad.ssl"]);
		expect(takenBackIn("ses-1").files).toEqual(["src/Good.ssl"]);
		takenBackIn("ses-1").told();
		setChanges((s) => void (s.list = []));
		flush();
	});

	test("A change it has made again since is not told as undone", async () => {
		files.disk.set("/ws/src/One.ssl", { text: "new\n", mtime: 1 });
		await openFile("/ws/src/One.ssl", { keep: true });
		(documents.get("/ws/src/One.ssl")!.model as any).deltaDecorations = () => [];
		setChanges((s) => void (s.list = [{ path: "/ws/src/One.ssl", before: "old\n", after: "new\n", added: 1, removed: 1, by: "ses-1" }]));
		flush();
		await undoChanges();
		expect(takenBackIn("ses-1").files).toEqual(["src/One.ssl"]);
		await runEditorTool({ name: "read", args: { path: "src/One.ssl" } });
		expect((await runEditorTool({ name: "edit", args: { path: "src/One.ssl", old_text: "old", new_text: "newer" } })).failed).toBeFalsy();
		flush();
		expect(textOf("/ws/src/One.ssl")).toBe("newer\n");
		expect(takenBackIn("ses-1").files).toEqual([]);
		setChanges((s) => void (s.list = []));
		flush();
	});

	test("It is said that another folder was opened while it worked, and that it was stopped", async () => {
		const answers = first.answers;
		first.answers = (method, args) => {
			// The backend ends the turn first: the view hears of the new folder when the agent is at rest.
			if (method === "openFolder") setAgent((s) => void (s.busy = false));
			if (method === "openFolder") return { root: args[0], name: "other", folders: [{ path: args[0], name: "other", primary: true }] };
			if (method === "settings") return { effective: structuredClone(DEFAULT_SETTINGS), user: {}, workspace: {}, sources: {}, problems: [] };
			if (method === "project") return null;
			if (method === "lspState") return { state: "stopped" };
			return answers?.(method, args);
		};
		await openFolder("/other");
		flush();
		expect(state.workspace?.root).toBe("/other");
		expect(said().filter((text) => /agent/.test(text))).toEqual([]);
		setAgent((s) => void (s.busy = true));
		flush();
		await openFolder("/ws");
		flush();
		expect(said().filter((text) => /agent/.test(text))).toEqual(["The agent was still at work in the folder you left, and was stopped. Its conversation is there, with “Ask again”."]);
		expect(agent.busy).toBe(false);
		// A build or a tidy has no conversation to go back to.
		setState((s) => void (s.notices = []));
		setAgent((s) => void ((s.busy = true), (s.elsewhere = true)));
		flush();
		await openFolder("/other");
		flush();
		expect(said().filter((text) => /agent/.test(text))).toEqual(["The agent was still at work in the folder you left, and was stopped."]);
		setAgent((s) => void (s.elsewhere = false));
		flush();
	});

	test("“Ask again” takes the last question, without what the app sent along", () => {
		expect(lastAsked([{ role: "user", text: "First" }, { role: "agent", text: "Yes" }, { role: "user", text: "And now?  (with src/One.ssl lines 1-2)" }, { role: "agent", text: "" }])).toBe("And now?");
		// To go on is nothing that can be asked of one that has not begun.
		expect(lastAsked([{ role: "user", text: "First" }, { role: "note", text: "Stopped" }, { role: "user", text: GO_ON }, { role: "note", text: "Stopped" }])).toBe("First");
		expect(lastAsked([])).toBe("");
	});
});

test("A command of the editor is not listed with a key that the app has for something else", () => {
	const map = { "ctrl+shift+r": "workspace-symbols", "alt+up": "line-up" };
	expect(editorKeyLeft("Ctrl+Shift+R", map, false)).toBe("");
	expect(editorKeyLeft("Alt+UpArrow", map, false)).toBe("");
	expect(editorKeyLeft("Ctrl+Shift+DownArrow", map, false)).toBe("Ctrl+Shift+Down");
	expect(editorKeyLeft(null, map, false)).toBe("");
});
