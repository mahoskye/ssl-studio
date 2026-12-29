// A repository in a folder that is marked read-only (ADR 0117), as Source control draws it beside one that is open: what
// is offered there and what is not, and what a press on it asks and does. Drawn without a page: `__sslCaptureJsx` gives
// the elements as they are made.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot, untrack } from "solid-js";
import { connectTestRpc, dialogs, dirty, disconnectTestRpc, files, first, openFile, resetAll, setState, state, textOf, typeInto, until } from "./viewWithFakeServer";
import { allAnswered } from "./late";

const { gitAbortMergeForRepo, gitCheckoutAtForRepo, gitCherryPickForRepo, gitCreateBranchForRepo, gitCreateTagForRepo, gitDeleteTagForRepo, gitMergeBranchForRepo, gitPushTagForRepo, gitRemoteForRepo, gitRevertForRepo, gitStashChoose, gitStashFiles, gitStashForRepo, gitSwitchBranchForRepo } = await import("../src/view/commands");
const { refreshGit, remoteStep, remoteStepOf, repoStatusFor } = await import("../src/view/git");
const { GitPanel, gitPanelStateForTest } = await import("../src/view/panels/Git");
const { RowMenu } = await import("../src/view/panels/RowMenu");

const status = (more: object = {}) => ({ branch: "main", detached: false, initial: false, ahead: 0, behind: 0, upstream: "origin/main", remotes: 1, files: [], ...more });
const repo = (name: string, readOnly: boolean, more: object = {}) => ({ root: `/${name}`, name, readOnly, folderRoots: [`/${name}`], status: status(more) });
const commit = (sha: string, subject: string) => ({ sha: sha.repeat(40), shortSha: sha.repeat(7), time: 1, author: "T", subject, files: [], refs: [], parents: [] });
let repos: ReturnType<typeof repo>[] = [];
let branches: object;
let alone: number | undefined;
/** What git was asked to do, each with all that it was told. */
const done: unknown[][] = [];
/** The questions, each with its answers to choose from. */
const asked: [string, string[]][] = [];
let answers: Record<string, string> = {};
let dispose = () => {};

const g = globalThis as any;
const hadElement = g.HTMLElement;
beforeAll(async () => ((g.HTMLElement ??= class {}), await connectTestRpc()));
afterAll(async () => ((g.HTMLElement = hadElement), await disconnectTestRpc()));
beforeEach(() => {
	resetAll();
	done.length = asked.length = 0;
	answers = {};
	alone = undefined;
	branches = { current: "main", branches: [{ name: "main", current: true }, { name: "side", current: false }], remote: [], further: [] };
	first.answers = (method, args) => {
		if (method === "gitRepos") return repos;
		if (method === "gitStatus") return repos[0]!.status;
		if (method === "gitBranches") return { ...branches, ...(alone ? { alone } : {}) };
		if (method === "gitRecentLog") return [commit("b", "Second gauge"), commit("a", "First gauge")];
		if (method === "gitHeadSha") return "b".repeat(40);
		if (/^git(Remote|Checkout|CheckoutAt)$/.test(method)) return done.push([method, ...args]), { ok: true, message: "Done." };
		return /^(docs|files|gitTags|gitTicketLog|unsavedKept)$/.test(method) ? [] : undefined;
	};
	dialogs.choose = (question, options = []) => (asked.push([question, options]), options.find((option) => answers[option]) ?? null);
});
afterEach(() => {
	dispose();
	dispose = () => {};
	gitPanelStateForTest().seedForTest({}, [], null);
	delete g.__sslCaptureJsx;
});

/** These repositories are open, the first of them as the project's own. */
const open = async (...these: typeof repos) => {
	// What the test before began, or this one of other repositories, has come to its end.
	await allAnswered();
	repos = these;
	setState((s) => void ((s.workspace = { root: these[0]!.root, name: "two", folders: these.map((r, i) => ({ path: r.root, name: r.name, primary: !i, readOnly: r.readOnly })) } as any), (s.notices = [])));
	flush();
	await refreshGit();
	flush();
};
const MADE_HERE = ["RepoChangesSection", "RemoteDue", "IconButton"];
/** All elements of a type in what is drawn, with those in the parts that the panel is put together from. */
const all = (node: any, is: (node: any) => boolean): any[] => {
	if (Array.isArray(node)) return node.flatMap((one) => all(one, is));
	const props = node?.props;
	if (!props) return [];
	const own = is(node) ? [node] : [];
	if ("when" in props) return props.when ? all(typeof props.children === "function" ? props.children(props.keyed ? props.when : () => props.when) : props.children, is) : all(props.fallback, is);
	if ("each" in props) return (props.each ?? []).flatMap((item: any, at: number) => all(props.children(props.keyed ? () => item : item, () => at), is));
	if (MADE_HERE.includes(node.type?.name)) return [...own, ...all(node.type(props), is)];
	return [...own, ...(typeof props.children === "function" ? [] : all(props.children, is))];
};
const words = (node: any): string => all(node, () => true).length || Array.isArray(node) ? [node].flat().map((one: any) => (one?.props ? ("when" in one.props && !one.props.when ? "" : words(one.props.children)) : words(one))).join("") : typeof node === "string" || typeof node === "number" ? String(node) : "";
const isA = (type: string, named = "") => (node: any) => node.type === type && (!named || [node.props["aria-label"], [node.props.class].flat().find((part: unknown) => typeof part === "string")].includes(named));
/** Draws it as it is now, looks at that, and does something with it before it is put away. */
const drawn = <T>(what: () => unknown, look: (page: unknown) => T, act: (found: T) => void = () => {}): T => {
	g.__sslCaptureJsx = true;
	let end = () => {};
	try {
		const found = createRoot((dispose) => ((end = dispose), untrack(() => look(what()))));
		act(found);
		return found;
	} finally {
		end();
		delete g.__sslCaptureJsx;
	}
};
/** Of each repository in the panel: its name, what stands on its branch, the button beside it, and whether it has one to stash. */
const heads = () =>
	drawn(GitPanel, (page) =>
		all(page, isA("section")).filter((section) => section.props["aria-label"].endsWith(" repository")).map((section) => {
			const name = section.props["aria-label"].replace(" repository", "");
			const [branch] = all(section, isA("button", "git-repo-branch-pill"));
			const [due] = all(section, isA("button", "git-remote-btn"));
			return [name, words(branch), due ? words(due) : null, all(section, isA("button", `Git stash in ${name}`)).length === 1];
		}),
	);
/** Presses the button of that name in the panel: in that repository's own part of it, or anywhere. */
const press = (named: string, at?: string) =>
	drawn(GitPanel, (page) => all(at ? all(page, isA("section", `${at} repository`)) : page, isA("button", named)), ([button]) => {
		expect([named, Boolean(button), Boolean(button?.props.disabled)]).toEqual([named, true, false]);
		button.props.onClick({ currentTarget: {}, stopPropagation() {} });
	});
/** Works in a repository of the panel, as a press anywhere in its part does. */
const workIn = (name: string) => {
	drawn(GitPanel, (page) => all(page, isA("section", `${name} repository`)), ([part]) => part.props.onMouseDown());
	flush();
};
/** The panel stays there, with that repository worked in. */
const show = (name: string) => {
	workIn(name);
	dispose();
	createRoot((end) => ((dispose = end), GitPanel()));
	flush();
};
const pull = (name: string) => `“${name}” is marked read-only. Pull what is new from its remote? The folder stays locked, and nothing of yours is written to it.`;
const goTo = (name: string, place: string) => `“${name}” is marked read-only. Switch it to ${place}? The folder stays locked, and nothing of yours is written to it.`;

describe("a repository in a locked folder", () => {
	test("[REQ-22] has a button to pull and none to push or to publish, and its branch says what no button does", async () => {
		const gone = { ahead: 1, behind: 3 };
		const these = [repo("ours", false, { ahead: 2 }), repo("base", true, { behind: 3 }), repo("both", true, gone), repo("old", true, { ahead: 2 }), repo("fresh", true, { upstream: undefined })];
		await open(...these);
		expect(heads()).toEqual([["ours", "main", "Push 2", true], ["base", "main", "Pull 3", false], ["both", "main ↑1 ↓3", "Pull 3", false], ["old", "main ↑2", null, false], ["fresh", "main", null, false]]);
		// It asks each time, of that repository, and does nothing on a no.
		press("git-remote-btn", "both");
		await until(() => asked.length === 1);
		answers = { Pull: "yes" };
		press("git-remote-btn", "both");
		await until(() => done.length > 0);
		expect([asked, done]).toEqual([[[pull("both"), ["Pull"]], [pull("both"), ["Pull"]]], [["gitRemote", "pull", { locked: true }, "/both"]]]);
		// By itself in the window it is the same.
		const alone: unknown[] = [];
		for (const one of these) {
			await open(one);
			alone.push(drawn(GitPanel, (page) => all(page, isA("button", "git-remote-btn")).map(words)));
		}
		expect(alone).toEqual([["Push 2"], ["Pull 3"], ["Pull 3"], [], []]);
	});

	test("[REQ-12] has in its menu what takes in and what looks, and nothing that writes", async () => {
		await open(repo("ours", false), repo("base", true, { behind: 3 }));
		const menu = () => drawn(GitPanel, (page) => all(page, (node) => node.props.label === "More Source Control actions")[0].props.items() as any[]).filter((item) => typeof item === "object");
		const looks = ["Review Branch…", "Show Line Commit & Ticket (Blame)", "Files Changed Since…", "Show Repositories", "View as Tree", "Show Graph"];
		const on = () => menu().filter((item) => !item.disabled).map((item) => item.label);
		workIn("base");
		expect(on()).toEqual(["Fetch", "Pull", "Switch Branch…", ...looks]);
		// Each is for this repository, and none asks which one is meant.
		answers = { Pull: "yes", Switch: "yes" };
		const lists: unknown[] = [];
		dialogs.quickPick = ({ title }) => (lists.push(title), "side");
		for (const label of ["Fetch", "Pull", "Switch Branch…"]) {
			const before = done.length;
			menu().find((item) => item.label === label).run();
			await until(() => done.length > before);
		}
		expect(done).toEqual([["gitRemote", "fetch", {}, "/base"], ["gitRemote", "pull", { locked: true }, "/base"], ["gitCheckout", "side", "/base", null, true]]);
		expect([asked, lists]).toEqual([[[pull("base"), ["Pull"]], [goTo("base", "side"), ["Switch"]]], ["base — Switch Git branch (current: main)"]]);
		workIn("ours");
		expect(on()).toEqual(expect.arrayContaining(["Fetch", "Pull", "Push", "Switch Branch…", "Create Branch…", "Merge Branch…", "Create Tag…", "Stash…", ...looks]));
	});

	test("[REQ-21] is asked for what is new at the head of its graph, without a question, where it follows a branch", async () => {
		await open(repo("ours", false), repo("base", true), repo("fresh", true, { upstream: undefined }));
		const fetches = () => drawn(GitPanel, (page) => all(page, isA("button", "Fetch")).map((button) => button.props.title));
		workIn("fresh");
		expect(fetches()).toEqual([]);
		workIn("base");
		expect(fetches()).toEqual(["Fetch: ask origin/main what is new, without changing any file"]);
		const answers = first.answers;
		let answer = () => {};
		// The remote takes its time. Another press on the button is no other question; for another repository it is one.
		first.answers = (method, args) => (method === "gitRemote" ? (done.push([method, ...args]), args[2] === "/base" ? new Promise((then) => (answer = () => then({ ok: true, message: "Done." }))) : { ok: true, message: "Done." }) : answers(method, args));
		press("Fetch");
		await until(() => (flush(), done.length > 0));
		press("Fetch");
		workIn("ours");
		press("Fetch");
		await until(() => (flush(), snapshot(state).mentioned === "ours: Done."));
		expect([asked, done]).toEqual([[], [["gitRemote", "fetch", {}, "/base"], ["gitRemote", "fetch", {}, "/ours"]]]);
		// Once it has answered it can be asked again.
		answer();
		workIn("base");
		await until(() => (flush(), snapshot(state).mentioned === "base: Done."));
		press("Fetch");
		await until(() => done.length === 3);
		expect(done[2]).toEqual(["gitRemote", "fetch", {}, "/base"]);
		answer();
	});

	test("[REQ-12] that was locked with something unsaved in it asks about that text before a pull or a switch, offers no saving, and leaves it", async () => {
		await open(repo("ours", false), repo("base", false, { behind: 1 }));
		const lib = "/base/Lib.ssl";
		files.disk.set(lib, { text: ":RETURN 1;\n", mtime: 1 });
		await openFile(lib, { keep: true });
		typeInto(lib, "/* Mine;\n");
		flush();
		setState((s) => void (s.workspace!.folders![1]!.readOnly = true));
		flush();
		const [GO, SAVE] = ["Continue without saving", "Save all & continue"];
		const place = { ref: "refs/tags/v1", name: "v1" };
		const steps = [
			{ go: () => gitRemoteForRepo("pull", "/base"), first: [pull("base"), ["Pull"]], what: "pulling", does: ["gitRemote", "pull", { locked: true }, "/base"] },
			{ go: () => gitCheckoutAtForRepo("/base", place), first: [goTo("base", "v1"), ["Switch"]], what: "switching to v1", does: ["gitCheckoutAt", place.ref, "/base", true] },
		];
		for (const { go, first: before, what, does } of steps) {
			asked.length = done.length = 0;
			answers = { Pull: "yes", Switch: "yes" };
			await go();
			expect([asked, done]).toEqual([[before, [`Lib.ssl has unsaved changes before ${what}. They cannot be saved in a read-only folder, and stay in the editor.`, [GO]]], []]);
			answers[GO] = "yes";
			await go();
			expect(done).toEqual([does]);
			expect([textOf(lib), dirty(lib), files.written]).toEqual(["/* Mine;\n:RETURN 1;\n", true, []]);
		}
		// Of two in one repository, one in a locked folder and one beside it, what can be saved is.
		const beside = "/base/src/Rain.ssl";
		files.disk.set(beside, { text: ":RETURN 2;\n", mtime: 1 });
		setState((s) => {
			s.workspace!.folders![1]!.path = "/base/lib";
			s.workspace!.folders!.push({ path: "/base", name: "base", primary: false, readOnly: false } as any);
		});
		flush();
		const locked = "/base/lib/Snow.ssl";
		files.disk.set(locked, { text: ":RETURN 3;\n", mtime: 1 });
		setState((s) => void (s.workspace!.folders![1]!.readOnly = false));
		for (const path of [beside, locked]) await openFile(path, { keep: true }), typeInto(path, "/* Mine;\n");
		setState((s) => void (s.workspace!.folders![1]!.readOnly = true));
		flush();
		asked.length = done.length = 0;
		answers = { Pull: "yes", [SAVE]: "yes" };
		await gitRemoteForRepo("pull", "/base");
		expect([asked.at(-1), done.length]).toEqual([["Lib.ssl, Rain.ssl, Snow.ssl have unsaved changes before pulling. Save first?", [SAVE, GO]], 1]);
		expect([files.written.map(({ path }) => path), dirty(locked)]).toEqual([[lib, beside], true]);
	});

	test("[REQ-22] that was locked a moment ago, itself or a folder in it, is not offered to push to, and is marked where one to fetch is asked for", async () => {
		// Git has told of them before that. Of the last one two folders are open, and one of them is locked.
		const wells = { ...repo("wells", false, { ahead: 1 }), folderRoots: ["/wells/docs", "/wells/src"] };
		await open(repo("ours", false, { ahead: 1 }), repo("base", false, { ahead: 1 }), repo("rain", false, { ahead: 1 }), wells);
		setState((s) => {
			const [, base, , inWells] = s.workspace!.folders!;
			base!.readOnly = inWells!.readOnly = true;
			inWells!.path = "/wells/src";
			s.workspace!.folders!.push({ path: "/wells/docs", name: "docs", primary: false, readOnly: false } as any);
		});
		flush();
		const lists: unknown[] = [];
		dialogs.quickPick = ({ items }) => (lists.push(items.map((item) => [item.label, item.detail])), null);
		await gitRemoteForRepo("push");
		await gitRemoteForRepo("fetch");
		expect(lists).toEqual([[["ours", "/ours"], ["rain", "/rain"]], [["ours", "/ours"], ["base", "Read-only folder"], ["rain", "/rain"], ["wells", "Read-only folder"]]]);
		expect(done).toEqual([]);
	});

	test("[REQ-12] is set to an older commit from the graph once that is said, and offers to make nothing at one", async () => {
		await open(repo("ours", false), repo("base", true));
		/** What the menu of a commit has, and one of it pressed. */
		const menuOf = async (sha: string, take?: string) => {
			await until(() => (flush(), gitPanelStateForTest().mounted()!.graph().commits.includes(sha)));
			gitPanelStateForTest().mounted()!.commitMenu(sha);
			flush();
			return drawn(RowMenu, (page) => all(page, isA("button", "menu-item")), (items) => take && items.find((item) => words(item) === take).props.onClick()).map(words);
		};
		const [GO, SINCE, COPY] = ["Switch to This Commit", "Files Changed Since…", ["Copy Commit ID", "Copy Commit Message"]];
		const MAKES = ["Create Tag…", "Create Branch…", "Revert Commit…"];
		setState((s) => void (s.mentioned = ""));
		show("ours");
		expect([await menuOf("aaaaaaa"), await menuOf("bbbbbbb")]).toEqual([[GO, ...MAKES, SINCE, ...COPY], [...MAKES, ...COPY]]);
		show("base");
		// The last commit is the one that the folder is at.
		expect([await menuOf("aaaaaaa"), await menuOf("bbbbbbb")]).toEqual([[GO, SINCE, ...COPY], COPY]);
		await menuOf("aaaaaaa", GO);
		await until(() => asked.length === 1);
		answers = { Switch: "yes" };
		await menuOf("aaaaaaa", GO);
		await until(() => (flush(), snapshot(state).mentioned === "base: Done."));
		expect(asked).toEqual([[goTo("base", "aaaaaaa"), ["Switch"]], [goTo("base", "aaaaaaa"), ["Switch"]]]);
		expect(done).toEqual([["gitCheckoutAt", "a".repeat(40), "/base", true]]);
	});

	test("[REQ-34] is not offered a branch for commits that are on none: it can only leave them, or stay", async () => {
		await open(repo("ours", false), repo("base", true));
		const v1 = { ref: "refs/tags/v1", name: "v1" };
		const ways: [(root: string) => Promise<unknown>, unknown[]][] = [[(root) => gitCheckoutAtForRepo(root, v1), ["gitCheckoutAt", v1.ref, "/base", true]], [(root) => gitSwitchBranchForRepo(root), ["gitCheckout", "side", "/base", null, true]]];
		dialogs.quickPick = () => "side";
		answers = { Switch: "yes" };
		for (const [many, leave, said] of [[1, "Leave it", "One commit made here is on no branch. Once you leave it, it is listed nowhere."], [2, "Leave them", "2 commits made here are on no branch. Once you leave them, they are listed nowhere."]] as const) {
			alone = many;
			for (const [go, goes] of ways) {
				asked.length = done.length = 0;
				await go("/base");
				expect([asked.at(-1), done.length]).toEqual([[said, [leave]], 0]);
				asked.length = 0;
				await go("/ours");
				expect([asked, done.length]).toEqual([[[said, ["Create branch…", leave]]], 0]);
				answers[leave] = "yes";
				await go("/base");
				expect(done).toEqual([goes]);
				delete answers[leave];
			}
		}
	});

	test("[REQ-22] that was locked while it was asked which one to push is not pushed, and that is said", async () => {
		await open(repo("ours", false, { ahead: 1 }), repo("wells", false, { ahead: 1 }));
		const lists: string[][] = [];
		let locks = true;
		dialogs.quickPick = ({ items }) => {
			lists.push(items.map((item) => item.label));
			if (locks) setState((s) => void (s.workspace!.folders![1]!.readOnly = true));
			flush();
			return "/wells";
		};
		await gitRemoteForRepo("push");
		flush();
		expect([lists, done]).toEqual([[["ours", "wells"]], []]);
		expect(snapshot(state).notices.map((notice) => [notice.text, notice.kind])).toEqual([["Cannot push in a read-only workspace folder.", "error"]]);
		// Not locked it goes, and only that one.
		locks = false;
		await open(repo("ours", false, { ahead: 1 }), repo("wells", false, { ahead: 1 }));
		await gitRemoteForRepo("push");
		expect(done).toEqual([["gitRemote", "push", {}, "/wells"]]);
	});
});

test("[REQ-12] with several repositories open each command of git says which one its answer is of, and with one it does not", async () => {
	const before = first.answers;
	let ok = true;
	first.answers = (method, args) => {
		if (method === "gitTags") return [{ name: "v1", time: 1, sha: "aaaaaaa" }];
		if (method === "gitRemotes") return ["origin"];
		if (method === "gitCommitsToPick") return [commit("a", "First gauge")];
		if (method === "gitStash" && args[0] === "list") return { ok: true, entries: [entry] };
		if (/^git(CreateTag|DeleteTag|PushTag|CherryPick|Revert|CreateBranch|Merge|MergeAbort|Stash|Remote|Checkout|CheckoutAt)$/.test(method)) return done.push([method]), { ok, message: "Done." };
		return before(method, args);
	};
	const entry = { ref: "stash@{0}", message: "On main: Snow", id: "c".repeat(40), time: 1 } as any;
	/** Takes the row of that name in a list, and with none said its first. */
	const pick = (row?: string) => (dialogs.quickPick = ({ items }) => items.find((item) => !row || item.label === row)!.value);
	dialogs.ask = () => "Snow";
	dialogs.choose = (_question, options = []) => options[0] ?? null;
	const steps: [string, (root: string) => Promise<unknown>, string?][] = [
		["gitCreateTag", (root) => gitCreateTagForRepo(root)],
		["gitDeleteTag", (root) => gitDeleteTagForRepo(root)],
		["gitPushTag", (root) => gitPushTagForRepo(root)],
		["gitCherryPick", (root) => gitCherryPickForRepo(root)],
		["gitRevert", (root) => gitRevertForRepo(root)],
		["gitCreateBranch", (root) => gitCreateBranchForRepo(root)],
		["gitCheckout", (root) => gitSwitchBranchForRepo(root), "side"],
		["gitCheckoutAt", (root) => gitCheckoutAtForRepo(root)],
		["gitMerge", (root) => gitMergeBranchForRepo(root)],
		["gitMergeAbort", (root) => gitAbortMergeForRepo(root)],
		["gitStash", (root) => gitStashFiles([`${root}/Snow.ssl`], root)],
		["gitStash", (root) => gitStashForRepo(root), "Stash changes…"],
		["gitStash", (root) => gitStashChoose(entry, root, false), "Pop"],
		["gitStash", (root) => gitStashChoose(entry, root, false), "Drop…"],
		["gitRemote", (root) => gitRemoteForRepo("fetch", root)],
	];
	const changed = { files: [{ path: "/rain/Snow.ssl", rel: "Snow.ssl", staged: null, unstaged: "modified" }] };
	for (const [others, says] of [[[], "Done."], [[repo("ours", false)], "rain: Done."]] as const) {
		await open(...others, repo("rain", false, changed));
		for (const good of [true, false]) {
			ok = good;
			for (const [method, step, row] of steps) {
				done.length = 0;
				setState((s) => void ((s.notices = []), (s.mentioned = "")));
				flush();
				pick(row);
				await step("/rain");
				flush();
				const { mentioned, notices } = snapshot(state);
				expect([method, row, good, done[0]?.[0], [...notices.map((one) => one.text), mentioned].filter(Boolean)]).toEqual([method, row, good, method, [says]]);
			}
		}
	}
});

test("[REQ-12] the repository that was chosen in the panel stands first where one is asked for, whichever file is in front", async () => {
	await open(repo("ours", false), repo("rain", false), repo("wells", false));
	files.disk.set("/rain/Sums.ssl", { text: ":RETURN 1;\n", mtime: 1 });
	const offered = async () => {
		let labels: string[] = [];
		dialogs.quickPick = ({ items }) => ((labels = items.map((item) => item.label)), null);
		await gitRemoteForRepo("fetch");
		return labels;
	};
	expect(await offered()).toEqual(["ours", "rain", "wells"]);
	await openFile("/rain/Sums.ssl", { keep: true });
	flush();
	expect(await offered()).toEqual(["rain", "ours", "wells"]);
	workIn("wells");
	expect(await offered()).toEqual(["wells", "ours", "rain"]);
	// One that is not open any more is not the one that is meant.
	await open(repo("ours", false), repo("rain", false));
	expect(await offered()).toEqual(["rain", "ours"]);
	expect(done).toEqual([]);
});

// The button of a repository says "Pulling…" and takes no press until git has answered. A folder that came to the project
// meanwhile makes another project of it, and the answer was then put away with nobody told: the button said "Pulling…"
// until the project was opened again.
test("[REQ-21] a pull that is under way when a folder comes to the project is over when git has answered", async () => {
	const ours = repo("ours", false, { behind: 3 });
	await open(ours);
	const inner = first.answers;
	let answer: (() => void) | undefined;
	first.answers = (method, args) => (method === "gitRemote" ? new Promise((done) => (answer = () => done({ ok: true, message: "Done." }))) : inner(method, args));
	const button = () => drawn(GitPanel, (page) => all(page, isA("button", "git-remote-btn")).map(words));
	const pulled = remoteStep("pull", "/ours");
	flush();
	expect(button()).toEqual(["Pulling…"]);
	await until(() => Boolean(answer));
	setState((s) => void (s.workspace = { ...s.workspace!, folders: [...s.workspace!.folders!, { path: "/more", name: "more", primary: false, readOnly: false }] } as any));
	flush();
	answer!();
	await pulled;
	flush();
	expect(remoteStepOf("/ours")).toBeUndefined();
	expect(button()).toEqual(["Pull 3"]);
});

// Such an answer was put away: a pull that git refused said nothing, and after one that went well the open files stood
// there as they were before it.
test("[REQ-21] what git answers is said, and what it brought is shown, also when a folder came to the project meanwhile", async () => {
	const [ours, path] = [repo("ours", false, { behind: 3 }), "/ours/Depth.ssl"];
	const inner = first.answers;
	for (const res of [{ ok: false, message: "The remote cannot be reached." }, { ok: true, message: "Three commits came." }]) {
		first.answers = inner;
		files.disk.set(path, { text: ":RETURN 1;\n", mtime: 1 });
		await open(ours);
		await openFile(path, { keep: true });
		let answer: (() => void) | undefined;
		first.answers = (method, args) => (method === "gitRemote" ? new Promise((then) => (answer = () => then(res))) : method === "sizes" ? { [path]: 11 } : inner(method, args));
		const pulled = gitRemoteForRepo("pull", "/ours");
		await until(() => Boolean(answer));
		setState((s) => void (s.workspace = { ...s.workspace!, folders: [...s.workspace!.folders!, { path: "/more", name: "more", primary: false, readOnly: false }] } as any));
		flush();
		files.disk.set(path, { text: ":RETURN 2;\n", mtime: 2 });
		repos = [repo("ours", false)];
		answer!();
		await pulled;
		flush();
		const { messages, mentioned } = snapshot(state);
		expect([res.ok ? mentioned : messages.at(-1)?.text, textOf(path), repoStatusFor("/ours")?.behind]).toEqual([res.message, ":RETURN 2;\n", 0]);
	}
});

// So were a commit, a stash and a tag that was sent: the commit was there, its words still stood in the box, the files
// still in the list, and nobody was told.
const cameMeanwhile = () => {
	setState((s) => void (s.workspace = { ...s.workspace!, folders: [...s.workspace!.folders!, { path: "/more", name: "more", primary: false, readOnly: false }] } as any));
	flush();
};
/** Git takes a while over `slow`, and says `res` once `over()` is called. */
const slowly = (slow: string, res: () => unknown) => {
	const inner = first.answers;
	let answer: (() => void) | undefined;
	first.answers = (method, args) => (method === slow && args[0] !== "list" ? new Promise((then) => (answer = () => then(new Promise((done) => done(res()))))) : inner(method, args));
	return { asked: () => until(() => Boolean(answer)), over: () => answer!() };
};
const lastSaid = () => (({ messages, mentioned }) => ({ notice: messages.at(-1)?.text, mentioned }))(snapshot(state));

test("[REQ-21] a commit that is under way when a folder comes to the project is told of, its files leave the list, and its words the box", async () => {
	const staged = { path: "/ours/Depth.ssl", staged: "modified", unstaged: null };
	// One repository has the panel to itself; of two, each has a box of its own.
	for (const beside of [[], [repo("wells", false)]]) {
		await open(repo("ours", false, { files: [staged] }), ...beside);
		dispose();
		createRoot((end) => ((dispose = end), GitPanel()));
		const panel = gitPanelStateForTest();
		panel.seedForTest({ "/ours": "WL-7 Second gauge" }, [], null);
		flush();
		const git = slowly("gitCommit", () => "WL-7 Second gauge (bbbbbbb)");
		if (beside.length) drawn(GitPanel, (page) => all(all(page, isA("section", "ours repository")), isA("textarea")), ([box]) => box.props.onKeyDown({ key: "Enter", ctrlKey: true, preventDefault() {} }));
		else void panel.mounted()!.make();
		await git.asked();
		cameMeanwhile();
		repos = [repo("ours", false, { ahead: 1 }), ...beside];
		git.over();
		await until(() => !repoStatusFor("/ours")!.files.length);
		await allAnswered();
		flush();
		expect([lastSaid().mentioned, panel.drafts()["/ours"] ?? ""]).toEqual(["Committed: WL-7 Second gauge (bbbbbbb)", ""]);
	}
});

test("[REQ-21] a commit that git refuses says why, a stash and a tag what became of them, also when a folder came meanwhile", async () => {
	const path = "/ours/Depth.ssl";
	const changed = { path, staged: null, unstaged: "modified" };
	const { commit: commitNow } = await import("../src/view/git");
	const begin = async () => {
		files.disk.set(path, { text: ":RETURN 1;\n", mtime: 1 });
		await open(repo("ours", false, { files: [changed] }));
	};
	const inner = first.answers;
	const during = async (slow: string, res: () => unknown, step: () => Promise<unknown>) => {
		first.answers = inner;
		await begin();
		const git = slowly(slow, res);
		const over = step();
		await git.asked();
		cameMeanwhile();
		git.over();
		await over;
		flush();
		return lastSaid();
	};
	expect((await during("gitCommit", () => Promise.reject(new Error("the hook wants a ticket")), () => commitNow("Second gauge", "/ours"))).notice).toBe("Not committed. git said: the hook wants a ticket");
	dialogs.ask = () => "Second gauge";
	expect((await during("gitStash", () => ({ ok: true, message: "Stashed “Second gauge”." }), () => gitStashFiles([path], "/ours"))).mentioned).toBe("Stashed “Second gauge”.");
	expect((await during("gitPushTag", () => ({ ok: true, message: "wells-4.2.0 is on origin now." }), () => gitPushTagForRepo("/ours", "wells-4.2.0"))).notice).toBe("wells-4.2.0 is on origin now.");
});
