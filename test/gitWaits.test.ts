// Git while others are at it too: who waits for its answer has one that is new enough and does not wait without an end, a
// file is only said to be removed by a step that removed it, and a commit is of the words and the files that were there
// when it was asked for.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { becomes, begin, file, type Place, undrawn } from "./gitActionsTable";
import { allDelivered } from "./late";
import { dialogs, documents, files, first, pushed, setState, state, textOf, until } from "./viewWithFakeServer";

const git = await import("../src/view/git");
const commands = await import("../src/view/commands");
const { GitPanel, gitPanelStateForTest } = await import("../src/view/panels/Git");
const { setChanges } = await import("../src/view/agent/editorTools");
const { setAgent } = await import("../src/view/agent/store");

// Git, the disk and a whole window: longer on a busy machine.
setDefaultTimeout(30_000);

const says = () => [...snapshot(state).messages.map(({ text }) => text), ...(snapshot(state).mentioned ? [snapshot(state).mentioned] : [])].map((text) => text.replace(/^ours: /, ""));
/** All that is asked is answered, but for what is held back. */
const settled = async () => {
	for (let times = 0; times < 3; times++) (flush(), await allDelivered());
	flush();
};
/** What is held back until the end of a test is given then: the next one's question would wait for it. */
let letGo: (() => void)[] = [];
afterEach(async () => {
	for (const each of letGo.splice(0)) each();
	await settled();
});
/** The answers of a method held back: each is given by hand, in turn. */
function held(...methods: string[]) {
	const inner = first.answers;
	const waiting: { method: string; go: (as?: () => unknown) => void }[] = [];
	letGo.push(() => ((first.answers = inner), waiting.forEach((each) => each.go())));
	first.answers = (method, args) => (methods.includes(method) ? new Promise((done) => waiting.push({ method, go: (as = () => inner(method, args)) => done(as()) })) : inner(method, args));
	return waiting;
}

test("[REQ-18] who waits for git's list has one that was asked for after their own step, and waits for one more at the most, however often others ask", async () => {
	await begin({ files: [] }, "beside", true);
	const asked = held("gitStatus");
	/** What git says at the time it is asked, not when it answers. */
	const answer = async (at: number, branch: string) => (asked[at]!.go(() => ({ branch, files: [] })), await settled());
	const came: string[] = [];
	const waits = (who: string) => void git.refreshGit().then(() => came.push(`${who}: ${git.repoStatusFor("/ours")?.branch}`));
	waits("first");
	await settled();
	// Two steps are done while that question is under way, and another program writes files without an end.
	waits("second");
	waits("third");
	await settled();
	expect(asked.length).toBe(1);
	await answer(0, "one");
	expect(came).toEqual(["first: one"]);
	expect(asked.length).toBe(2);
	waits("the other program");
	await settled();
	await answer(1, "two");
	expect(came).toEqual(["first: one", "second: two", "third: two"]);
	expect(asked.length).toBe(3);
	await answer(2, "three");
	expect([came.at(-1), asked.length]).toEqual(["the other program: three", 3]);
});

test("[REQ-18] who waits while the folders change has the answer for those that are there then, and none where another project is opened", async () => {
	for (const change of ["comes", "goes", "left"] as const) {
		await begin({}, "beside");
		const asked = held("gitRepos", "gitStatus");
		let there = 0;
		// One who waits for the question that is under way, and one for the next.
		const waiting = [1, 2].map(() => git.refreshGit().then(() => there++));
		await settled();
		await becomes(change);
		await settled();
		// The answer for the folders as they were counts for nobody: what stands there is what git said before, or nothing where the first folder is another one.
		asked.shift()!.go();
		await settled();
		expect([change, there > 0, git.gitRepos()?.length ?? 0]).toEqual([change, change === "left", { comes: 2, goes: 0, left: 0 }[change]]);
		letGo.pop()!();
		await Promise.all(waiting);
		await until(() => git.gitRepos()?.map(({ root }) => root).join() === { comes: "/ours,/rain,/more", goes: "/rain", left: "/other" }[change]);
	}
});

test("[REQ-18] who waits while the folders change is not left waiting where nobody else asks for the new ones", async () => {
	await begin({}, "beside");
	undrawn();
	const told = toldOf("gitRepos");
	held("gitRepos");
	const waiting = git.refreshGit();
	await settled();
	setState((s) => void (s.workspace!.folders = [...s.workspace!.folders!, { path: "/more", name: "more" }]));
	letGo.pop()!();
	await waiting;
	// The answer that was held back, and the one for the folders as they are.
	expect(told.length).toBe(2);
	expect(git.repoStatusFor("/ours")?.branch).toBe("main");
});

test("[REQ-21] a repository that is not in the project has no list, also before git was asked again, and never the first folder's", async () => {
	for (const place of ["beside", "within"] as Place[]) {
		await begin({ files: [file(place === "beside" ? "/ours/Depth.ssl" : "/rain/ours/Depth.ssl", "modified", null)] }, place);
		const ours = place === "beside" ? "/ours" : "/rain/ours";
		expect(git.repoStatusFor(ours)?.files.map((each) => each.path)).toEqual([`${ours}/Depth.ssl`]);
		const asked = held("gitRepos", "gitStatus");
		void becomes("goes");
		flush();
		expect([git.repoStatusFor(ours), git.repoStatusFor("/elsewhere"), git.openRepos().filter(({ root }) => root === ours)]).toEqual([null, null, []]);
		for (let at = 0; at < 6; at++) (asked[at]?.go(), await settled());
		expect([git.repoStatusFor(ours), git.repoStatusFor()?.files.length! > 0]).toEqual([null, true]);
	}
});

test("[REQ-21] what another window did with git is not gone on with in the project that is opened meanwhile", async () => {
	await begin({ open: ":RETURN 1;\n" }, "beside");
	const asked = held("sizes");
	const over = git.handlePeerGitChanged({ diskChanged: true, repoRoot: "/ours" });
	await until(() => asked.length > 0);
	await becomes("left");
	await settled();
	const [version, since] = [snapshot(state).treeVersion, [] as string[]];
	const inner = first.answers;
	first.answers = (method, args) => (since.push(method), inner(method, args));
	asked[0]!.go();
	await over;
	await settled();
	expect([snapshot(state).treeVersion, since.filter((method) => /^git/.test(method))]).toEqual([version, []]);
});

/** Steps that change files, with what each does to an open file that has text nobody saved. */
const pull = () => commands.gitRemoteForRepo("pull", "/ours");
const WAS = (how: string) => `Depth.ssl was ${how}. Its unsaved edits are still open: save to put the file back.`;
const DONE = { ok: true, message: "Done.", conflict: false };
test("[REQ-21] a file is said to be removed by git only where the step at hand has removed it", async () => {
	const DEPTH = "/ours/Depth.ssl";
	const [byGit, byAnother] = [WAS("removed by git"), WAS("deleted or moved on disk")];
	const gone = () => (files.disk.delete(DEPTH), DONE);
	const nothing = { gitRemote: () => DONE };
	const saidGone = async () => (gone(), pushed("fileChanged", { path: DEPTH }), await until(() => says().includes(byAnother)), setState((s) => void ((s.messages = []), (s.mentioned = ""))));
	/** What git did is done, and then the disk does not answer any more. */
	const silent = (asked = 0) => ({ gitRemote: () => DONE, sizes: (paths: string[]) => (asked++ ? Promise.reject(new Error("the disk does not answer")) : Object.fromEntries(paths.map((path) => [path, 1]))) });
	for (const [name, scene] of Object.entries<{ before?: () => unknown; git: Record<string, (...args: any[]) => unknown>; run?: () => unknown; said: string[]; marked?: boolean }>({
		"git removes it": { git: { gitRemote: gone }, said: [byGit, "Done."] },
		"it was deleted before": { before: gone, git: nothing, said: [byAnother, "Done."] },
		"it was said already that it is gone": { before: saidGone, git: nothing, said: ["Done."] },
		"it was said by then, and another window did something": { before: saidGone, git: {}, run: () => git.handlePeerGitChanged({ diskChanged: true, repoRoot: "/ours" }), said: [] },
		"nobody can say what is on the disk": { git: { gitRemote: () => DONE, sizes: () => Promise.reject(new Error("the disk does not answer")) }, said: ["Done."], marked: false },
		"nobody can say it any more after the step": { git: silent(), said: ["Done."], marked: false },
		"it is left out of a stash, and gone": { before: gone, git: {}, run: () => commands.gitStashChoose({ ref: "stash@{0}", message: "WL-7" }, "/ours", false), said: [byAnother, "Done."] },
		"another window did it": { git: {}, run: () => (gone(), git.handlePeerGitChanged({ diskChanged: true, repoRoot: "/ours" })), said: [byAnother] },
		"a discard, and it is gone after it": { git: { gitDiscard: gone }, run: () => git.discard(file(DEPTH, null, "modified") as any), said: [byAnother] },
		"one side is taken that has none": { git: { gitTakeSide: gone }, run: () => git.takeSide(file(DEPTH, null, "conflict", { gone: "there" }) as any, "incoming"), said: [byGit, "Depth.ssl is removed, and staged."] },
		"a discard of a new file": { git: { gitDiscard: gone }, run: () => git.discard(file(DEPTH, null, "untracked") as any), said: [WAS("moved to BIN")] },
	})) {
		await begin({ open: ":RETURN 1;\n", typed: true, git: scene.git }, "beside");
		dialogs.choose = (_question, options = []) => options.find((one) => /without/i.test(one)) ?? options[0];
		dialogs.quickPick = ({ items }) => items.find(({ label }) => /^Apply/.test(label))?.value;
		await scene.before?.();
		await (scene.run ?? pull)();
		await settled();
		const marked = scene.marked ?? true;
		if (marked) await until(() => snapshot(state).conflicts[DEPTH] === "gone");
		flush();
		const plain = says().map((text) => text.replace(/moved to the [a-z ]*(trash|bin)/i, "moved to BIN"));
		expect([name, plain.sort(), snapshot(state).conflicts[DEPTH] === "gone", textOf(DEPTH)]).toEqual([name, [...scene.said].sort(), marked, ":DECLARE nDepth;\n:RETURN 1;\n"]);
	}
});

test("[REQ-21] a file without unsaved text goes from its tab where git removed it, and stays there, marked, where another program did", async () => {
	for (const [name, before, during, stays] of [["git", () => {}, () => files.disk.delete("/ours/Depth.ssl"), false], ["another program", () => files.disk.delete("/ours/Depth.ssl"), () => {}, true]] as const) {
		await begin({ open: ":RETURN 1;\n", git: { gitRemote: () => (during(), DONE) } }, "beside");
		before();
		await pull();
		if (stays) await until(() => snapshot(state).conflicts["/ours/Depth.ssl"] === "gone");
		await settled();
		expect([name, documents.has("/ours/Depth.ssl"), says()]).toEqual([name, stays, ["Done."]]);
	}
});

/** What git, or the disk, is told by these: the files or the message. */
function toldOf(...methods: string[]) {
	const told: string[] = [];
	const inner = first.answers;
	first.answers = (method, args) => (methods.includes(method) && told.push(String(args[0])), inner(method, args));
	return told;
}

const panel = () => gitPanelStateForTest().mounted()!;
const draft = () => gitPanelStateForTest().drafts()["/ours"] ?? "";
/** Typed into the box over what stands there. */
const type = (text: string) => (gitPanelStateForTest().seedForTest({ "/ours": text, "/rain": "Not this one" }, [], "/ours"), flush());

test("[REQ-05] a commit is of the words that stood there when it was asked for, and what is typed meanwhile stays for the next one", async () => {
	for (const [when, methods] of [["while it is asked about", []], ["while it is made", ["gitCommit"]], ["not at all", []]] as const) {
		await begin({ panel: true, message: "WL-7 gauge", files: [file("/ours/Depth.ssl", null, "modified")] }, "beside");
		const told = toldOf("gitCommit");
		const waiting = held(...methods);
		dialogs.choose = (_question, options = []) => (when === "while it is asked about" && type("WL-8 next"), options[0]);
		const over = panel().make("/ours");
		if (methods.length) (await until(() => waiting.length > 0), type("WL-8 next"), waiting[0]!.go());
		await over;
		await settled();
		expect([when, told, draft()]).toEqual([when, ["WL-7 gauge"], when === "not at all" ? "" : "WL-8 next"]);
	}
});

test("[REQ-05] the words of a commit go and it is said as soon as git has made it, and a second press meanwhile asks nothing and makes no other", async () => {
	await begin({ panel: true, message: "WL-7 gauge", open: ":RETURN 1;\n", typed: true, files: [file("/ours/Depth.ssl", "modified", null)] }, "beside");
	const asked: string[] = [];
	dialogs.choose = (question, options = []) => (asked.push(question), options.find((one) => /what is saved/.test(one)) ?? null);
	const told = toldOf("gitCommit");
	const made = held("gitCommit");
	const over = panel().make("/ours");
	await until(() => made.length > 0);
	await panel().make("/ours");
	expect([says(), asked.length]).toEqual([["The commit is being made."], 1]);
	setState((s) => void (s.messages = []));
	const lists = held("gitRepos");
	made[0]!.go();
	await until(() => lists.length > 0);
	flush();
	expect([says(), draft(), told.length]).toEqual([["Committed: WL-7 gauge (ccccccc)"], "", 1]);
	// The list still has the file as staged: it would be committed again.
	type("WL-7 gauge");
	await panel().make("/ours");
	expect(made.length).toBe(1);
	letGo.pop()!();
	await over;
	expect(git.repoStatusFor("/ours")?.files).toEqual([]);
});

test("[REQ-05] of two presses that are both asked about only one makes a commit", async () => {
	await begin({ panel: true, message: "WL-7 gauge", files: [file("/ours/Depth.ssl", null, "modified")] }, "beside");
	const answers: (() => void)[] = [];
	dialogs.choose = (_question, options = []) => new Promise((done) => answers.push(() => done(options[0]!)));
	const told = toldOf("gitStage", "gitCommit");
	const both = [panel().make("/ours"), panel().make("/ours")];
	await until(() => answers.length === 2);
	for (const each of answers) each();
	await Promise.all(both);
	await settled();
	expect([told, says()]).toEqual([["/ours/Depth.ssl", "WL-7 gauge"], ["The commit is being made.", "Committed: WL-7 gauge (ccccccc)"]]);
});

test("[REQ-21] what the palette asks of Source control is not done, and is said, where the repository is taken out of the project before the panel is drawn", async () => {
	for (const place of ["beside", "within"] as Place[])
		for (const step of ["stage-all", "unstage-all", "commit"] as const) {
			const ours = place === "beside" ? "/ours" : "/rain/ours";
			await begin({ files: [file(`${ours}/Depth.ssl`, "modified", null), file(`${ours}/Dry.ssl`, null, "modified")] }, place);
			const told = toldOf("gitStage", "gitUnstage", "gitCommit");
			let chosen = false;
			dialogs.quickPick = ({ items }) => ((chosen = true), items.find(({ label }) => label === "ours")!.value);
			const over = commands.gitPanelCommand(step);
			await until(() => chosen);
			await settled();
			await becomes("goes");
			await settled();
			const end = createRoot((end) => (GitPanel(), end));
			await over;
			end();
			expect([place, step, told, says()]).toEqual([place, step, [], ["Nothing was done: “ours” is not in this project any more."]]);
		}
});

test("[REQ-05] a commit of what the agent is still at work on is not gone on with where its project is left while that is asked", async () => {
	for (const change of ["left", "goes"] as const) {
		await begin({ panel: true, message: "WL-7 gauge", files: [file("/ours/Depth.ssl", null, "modified")] }, "beside");
		setAgent((s) => void (s.busy = true));
		setChanges((s) => void (s.list = [{ path: "/ours/Depth.ssl" } as any]));
		flush();
		const asked: string[] = [];
		let answer = () => {};
		dialogs.choose = (question, options = []) => (asked.push(question), new Promise((done) => (answer = () => done(options[0]!))));
		const told = toldOf("gitStage", "gitCommit");
		const over = panel().make("/ours");
		await until(() => asked.length > 0);
		await becomes(change);
		await settled();
		setState((s) => void (s.messages = []));
		answer();
		await settled();
		const seen = [change, asked, told, says()];
		answer();
		await over;
		setAgent((s) => void (s.busy = false));
		setChanges((s) => void (s.list = []));
		expect(seen).toEqual([change, ["The agent is still at work and may change Depth.ssl again. Commit it as it is?"], [], change === "left" ? [] : ["Not committed: “ours” is not in this project any more."]]);
	}
});

test("[REQ-05] nothing is asked and nothing committed in a folder that is locked", async () => {
	await begin({ panel: true, message: "WL-7 gauge", open: ":RETURN 1;\n", typed: true, files: [file("/ours/Depth.ssl", null, "modified")] }, "beside");
	setState((s) => void (s.workspace!.folders!.find((each) => each.path === "/ours")!.readOnly = true));
	flush();
	await settled();
	const did = toldOf("write", "gitStage", "gitCommit");
	dialogs.choose = (question, options = []) => (did.push(question), options[0]);
	await panel().make("/ours");
	await settled();
	expect([did, says()]).toEqual([[], ["This workspace folder is read-only."]]);
});
