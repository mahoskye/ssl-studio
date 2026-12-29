// Fetch, pull and push with the machine's own git, and the last commit while no remote has it (ADR 0022). Run
// against real repositories: a bare one stands in for the remote, and a second clone for somebody else.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../src/bun/git";
import { branchBeside, canFetch, fetchSaid, inTheWay, lastCommitProblem, remoteDue, remoteTrouble, withoutSecrets } from "../src/shared/gitRemote";
import { removeFolder } from "./removeFolder";

const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-git-remote-")));
const config = join(tmp, "config");
writeFileSync(config, "[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n");
const who: Record<string, string> = {
	GIT_AUTHOR_NAME: "Remote Tester",
	GIT_AUTHOR_EMAIL: "remote@example.test",
	GIT_COMMITTER_NAME: "Remote Tester",
	GIT_COMMITTER_EMAIL: "remote@example.test",
	GIT_CONFIG_GLOBAL: config,
	GIT_CONFIG_NOSYSTEM: "1",
};
const before = Object.fromEntries(Object.keys(who).map((key) => [key, process.env[key]]));
beforeAll(() => void Object.assign(process.env, who));
afterAll(() => {
	for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : (process.env[key] = value);
	removeFolder(tmp);
});

const at = (folder: string) => (...args: string[]) => {
	const ran = Bun.spawnSync(["git", "-C", folder, ...args], { env: { ...process.env, ...who } });
	if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
	return ran.stdout.toString().trim();
};
let made = 0;
/** A remote with one commit on main, a clone of it to work in, and a clone somebody else has. */
function project() {
	const root = join(tmp, `p${++made}`);
	mkdirSync(root, { recursive: true });
	const [remote, mine, theirs] = [join(root, "remote.git"), join(root, "mine"), join(root, "theirs")];
	at(root)("init", "-q", "--bare", remote);
	at(root)("clone", "-q", remote, theirs);
	const add = (folder: string, name: string, text: string, message = `Add ${name}`) => {
		writeFileSync(join(folder, name), text);
		at(folder)("add", name);
		at(folder)("commit", "-q", "-m", message);
	};
	add(theirs, "A.ssl", "one\n");
	at(theirs)("push", "-q", "origin", "HEAD:main");
	at(root)("clone", "-q", remote, mine);
	return { remote, mine, theirs, add, git: new Git(mine), theirCommit: (name: string, text: string) => (add(theirs, name, text), at(theirs)("push", "-q", "origin", "HEAD:main")) };
}

describe("fetch and pull", () => {
	test("[REQ-21] a fetch says what is waiting and leaves the folder alone; a pull brings it in", async () => {
		const p = project();
		// Nothing in the window shows that it was asked: `idle` has it said.
		expect(await p.git.fetch()).toMatchObject({ message: "Fetched. Nothing new.", idle: true });
		p.theirCommit("B.ssl", "two\n");
		const fetched = await p.git.fetch();
		expect(fetched).toMatchObject({ ok: true, message: "Fetched. 1 commit to pull." });
		expect(fetched.idle).toBeUndefined();
		expect((await p.git.status())!.behind).toBe(1);
		expect(() => readFileSync(join(p.mine, "B.ssl"))).toThrow();
		expect(await p.git.pull()).toMatchObject({ ok: true, message: "Pulled 1 commit from origin/main." });
		expect(readFileSync(join(p.mine, "B.ssl"), "utf8")).toBe("two\n");
		expect(await p.git.pull()).toMatchObject({ message: "Nothing to pull: origin/main has nothing new.", idle: true });
	}, 30_000);

	test("[REQ-21] in the clone of a repository that was empty, the first commits are pulled, and a file in their way is named", async () => {
		const p = project();
		const [bare, fresh] = [join(p.mine, "..", "empty.git"), join(p.mine, "..", "fresh")];
		at(p.mine)("init", "-q", "--bare", bare);
		at(p.mine)("clone", "-q", bare, fresh);
		const git = new Git(fresh);
		expect(await git.pull()).toMatchObject({ ok: false, message: "origin has no branch main, as last fetched." });
		at(p.theirs)("push", "-q", bare, "HEAD:main");
		writeFileSync(join(fresh, "A.ssl"), "mine\n");
		expect(await git.pull()).toMatchObject({ ok: false, message: "Could not pull. A.ssl is here already and not in git. Move it away, then pull again." });
		expect(readFileSync(join(fresh, "A.ssl"), "utf8")).toBe("mine\n");
		rmSync(join(fresh, "A.ssl"));
		expect(await git.pull()).toMatchObject({ ok: true, message: "Pulled 1 commit from origin/main." });
		expect(readFileSync(join(fresh, "A.ssl"), "utf8")).toBe("one\n");
		expect(await git.pull()).toMatchObject({ message: "Nothing to pull: origin/main has nothing new.", idle: true });
	}, 30_000);

	test("[REQ-21], [ERR-11] in the clone of a repository that was empty, a fetch says what is to be pulled, and a staged file is not to be committed first", async () => {
		const p = project();
		const [bare, fresh] = [join(p.mine, "..", "empty.git"), join(p.mine, "..", "fresh")];
		at(p.mine)("init", "-q", "--bare", bare);
		at(p.mine)("clone", "-q", bare, fresh);
		const git = new Git(fresh);
		const due = async () => remoteDue((await git.status())!);
		expect([(await git.fetch()).message, await due()]).toEqual(["Fetched. Nothing new.", ""]);
		p.theirCommit("B.ssl", "two\n");
		at(p.theirs)("push", "-q", bare, "HEAD:main");
		const fetched = await git.fetch();
		expect([fetched.message, fetched.idle, await due()]).toEqual(["Fetched. 2 commits to pull.", undefined, "pull"]);
		// With a commit of one's own the two would have no history in common, and with none nothing can be stashed.
		writeFileSync(join(fresh, "A.ssl"), "mine\n");
		at(fresh)("add", "A.ssl");
		expect(await git.pull()).toMatchObject({ ok: false, message: "Could not pull. A.ssl has changes that are not committed. Unstage it and move it away, then pull again." });
		expect((await git.merge("refs/remotes/origin/main")).message).toBe("origin/main was not merged. A.ssl has changes that are not committed. Unstage it and move it away first.");
		at(fresh)("rm", "-q", "--cached", "A.ssl");
		rmSync(join(fresh, "A.ssl"));
		expect([(await git.pull()).message, await due()]).toEqual(["Pulled 2 commits from origin/main.", ""]);
	}, 30_000);

	test("[REQ-21], [ERR-11] a rebase that was left lying before has nothing to do with a pull that is refused", async () => {
		const p = project();
		const mine = at(p.mine);
		mine("switch", "-q", "-c", "gauges");
		p.add(p.mine, "C.ssl", "three\n");
		// It stops after the first commit; then the other branch is gone to, which git allows.
		expect(() => mine("rebase", "-q", "--exec", "exit 1", "HEAD~1")).toThrow();
		mine("checkout", "-q", "main");
		p.theirCommit("A.ssl", "theirs\n");
		writeFileSync(join(p.mine, "A.ssl"), "mine\n");
		// "To go back" would end the old rebase, and what is not committed here with it.
		expect((await p.git.pull()).message).toBe("Could not pull. A.ssl has changes that are not committed. Commit or stash them, then pull again.");
	}, 30_000);

	test("[REQ-21], [ERR-11] a pull whose merge is made and not committed says so, and shows no password", async () => {
		const p = project();
		p.add(p.mine, "C.ssl", "three\n");
		p.theirCommit("B.ssl", "two\n");
		mkdirSync(join(p.mine, ".git", "hooks"), { recursive: true });
		writeFileSync(join(p.mine, ".git", "hooks", "pre-merge-commit"), "#!/bin/sh\necho 'not signed in to https://sam:hunter2@git.example.test/a.git' >&2\nexit 1\n", { mode: 0o755 });
		const { ok, message, said } = await p.git.pull({ merge: true });
		expect([ok, message.split("Git said: ")[0]]).toEqual([false, "What origin/main has is merged and staged, but git did not commit it. Commit it, or give the merge up. "]);
		expect(`${message}${said}`).toContain("https://git.example.test/a.git");
		expect(`${message}${said}`).not.toContain("hunter2");
		expect((await p.git.status())!).toMatchObject({ merging: expect.stringContaining("Merge"), files: [{ staged: "added" }] });
	}, 30_000);

	test("[REQ-21], [REQ-25] a change that git put aside for a pull or a merge, and that met others when it came back, is told", async () => {
		for (const how of ["pull", "merge"] as const) {
			const p = project();
			at(p.mine)("config", how === "pull" ? "rebase.autoStash" : "merge.autoStash", "true");
			if (how === "pull") at(p.mine)("config", "pull.rebase", "true"), p.add(p.mine, "C.ssl", "three\n");
			p.theirCommit("A.ssl", "theirs\n");
			at(p.mine)("fetch", "-q");
			writeFileSync(join(p.mine, "A.ssl"), "mine\n");
			const met = "What was not committed here met other changes: settle those. All of it is kept as a stash, too.";
			if (how === "pull") expect(await p.git.pull()).toMatchObject({ ok: false, stop: "conflict", message: `Pulled 1 commit from origin/main. ${met}` });
			else expect(await p.git.merge("refs/remotes/origin/main", undefined, "forward")).toEqual({ ok: false, conflict: true, message: `Merged origin/main into main. ${met}` });
			expect([(await p.git.status())!.files.map((f) => f.unstaged), (await p.git.stash("list")).entries?.length]).toEqual([["conflict"], 1]);
		}
	}, 30_000);

	test("[REQ-21], [ERR-11] a pull that git leaves in the middle of a rebase says how to go on, and not to pull again", async () => {
		const p = project();
		const mine = at(p.mine);
		mine("config", "pull.rebase", "true");
		// Committed by mistake, then taken out of git and ignored: it is in the way of the first of the two.
		p.add(p.mine, "local.cfg", "x\n");
		mine("rm", "-q", "--cached", "local.cfg");
		p.add(p.mine, ".gitignore", "local.cfg\n");
		p.theirCommit("B.ssl", "two\n");
		const said = "The pull stopped halfway. local.cfg is here already and not in git. Move it away, then run git rebase --continue in the terminal, or git rebase --abort to go back.";
		expect((await p.git.pull()).message).toBe(said);
		mine("rebase", "--abort");
		// From a folder below it the same, and that the file is not in this one.
		mkdirSync(join(p.mine, "wells"));
		const below = new Git(join(p.mine, "wells"));
		expect((await below.pull()).message).toBe(`${said} local.cfg is above the folder that is open: open the whole repository for it.`);
		mine("rebase", "--abort");
		mine("config", "pull.rebase", "false");
		writeFileSync(join(p.mine, "B.ssl"), "mine\n");
		expect((await below.pull()).message).toBe("Could not pull. B.ssl is here already and not in git. Move it away, then pull again. B.ssl is above the folder that is open: open the whole repository for it.");
		rmSync(join(p.mine, "B.ssl"));
		mine("config", "pull.rebase", "true");
		// Stopped by something that is no file: git's own words, and the same two ways on.
		rmSync(join(p.mine, "local.cfg"));
		mine("config", "rebase.instructionFormat", "%s");
		mine("config", "commit.gpgSign", "true");
		mine("config", "gpg.program", "there-is-no-such-program");
		// The subject of a commit is not git's word on it.
		mine("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "Rain data would be overwritten by an import");
		const { ok, message } = await p.git.pull();
		expect([ok, message.split(". ").slice(0, 2).join(". ")]).toEqual([false, "The pull stopped halfway. To go on, run git rebase --continue in the terminal, or git rebase --abort to go back"]);
		mine("rebase", "--abort");
		mine("config", "commit.gpgSign", "false");
		// The older way of a rebase does not take the step again that was stopped, so the way on is another.
		writeFileSync(join(p.mine, "local.cfg"), "x\n");
		mine("config", "rebase.backend", "apply");
		expect((await p.git.pull()).message).toBe("The pull stopped halfway. Run git rebase --abort in the terminal to go back. local.cfg is here already and not in git. Move it away, then pull again.");
		mine("rebase", "--abort");
		rmSync(join(p.mine, "local.cfg"));
		// Refused before it began, it can be pulled again.
		writeFileSync(join(p.mine, "A.ssl"), "changed\n");
		expect((await p.git.pull()).message).toBe("Could not pull. There are changes here that are not committed. Commit or stash them, then pull again.");
	}, 30_000);

	test("[REQ-21] a fetch says what came for other branches than the one checked out: new ones by name, and that main has gone on", async () => {
		const p = project();
		at(p.mine)("switch", "-q", "-c", "GN-90-gauges");
		at(p.mine)("push", "-q", "-u", "origin", "GN-90-gauges");
		p.theirCommit("B.ssl", "two\n");
		p.theirCommit("C.ssl", "three\n");
		at(p.theirs)("push", "-q", "origin", "HEAD:GN-97-snow");
		const fetched = await p.git.fetch();
		expect(fetched).toMatchObject({ ok: true, message: "Fetched. New branch origin/GN-97-snow; new commits on origin/main.", unseen: true });
		expect(fetched.idle).toBeUndefined();
		expect(await p.git.fetch()).toMatchObject({ message: "Fetched. Nothing new.", idle: true });

		// What waits for this branch is said first, and the branch itself is not named a second time.
		at(p.theirs)("push", "-q", "origin", "HEAD:GN-90-gauges");
		at(p.theirs)("tag", "v2.1");
		at(p.theirs)("push", "-q", "origin", "v2.1");
		expect((await p.git.fetch()).message).toBe("Fetched. 2 commits to pull; new tag v2.1.");
		expect(fetchSaid(0, { branches: ["o/a", "o/b", "o/c", "o/d", "o/e"], goneOn: ["o/main", "o/f"], tags: [] })).toBe("Fetched. New branches o/a, o/b, o/c and 2 more; new commits on o/main and o/f.");
	}, 30_000);

	test("[REQ-21] where both sides went on, a pull changes nothing until it is told to merge", async () => {
		const p = project();
		p.theirCommit("B.ssl", "two\n");
		p.add(p.mine, "C.ssl", "three\n");
		const head = at(p.mine)("rev-parse", "HEAD");
		expect(await p.git.pull()).toMatchObject({ ok: false, stop: "diverged", message: "origin/main has 1 commit you don't have, and you have 1 commit it doesn't have." });
		expect(at(p.mine)("rev-parse", "HEAD")).toBe(head);
		expect(await p.git.pull({ merge: true })).toMatchObject({ ok: true });
		expect(at(p.mine)("rev-list", "--count", "--merges", "HEAD")).toBe("1");
	}, 30_000);

	test("[REQ-21] a pull does as the user's own pull.rebase says", async () => {
		const p = project();
		at(p.mine)("config", "pull.rebase", "true");
		p.theirCommit("B.ssl", "two\n");
		p.add(p.mine, "C.ssl", "three\n");
		expect(await p.git.pull()).toMatchObject({ ok: true });
		expect(at(p.mine)("rev-list", "--count", "--merges", "HEAD")).toBe("0");
		expect((await p.git.status())!).toMatchObject({ ahead: 1, behind: 0 });
	}, 30_000);

	test("[REQ-21] a pull that meets a conflict says so, and one that would overwrite work is not made", async () => {
		const p = project();
		p.theirCommit("A.ssl", "theirs\n");
		writeFileSync(join(p.mine, "A.ssl"), "not committed\n");
		const kept = await p.git.pull();
		expect(kept).toMatchObject({ ok: false });
		expect(kept.message).toContain("Commit or stash them, then pull again");
		expect(readFileSync(join(p.mine, "A.ssl"), "utf8")).toBe("not committed\n");
		at(p.mine)("commit", "-q", "-am", "Mine");
		const stopped = await p.git.pull({ merge: true });
		expect(stopped).toMatchObject({ ok: false, stop: "conflict" });
		expect(stopped.message).toContain("stage them and commit");
		expect((await p.git.status())!.files.map((f) => f.unstaged)).toEqual(["conflict"]);
	}, 30_000);
});

describe("push", () => {
	test("[REQ-22] a push sends this branch and no other, and is never forced", async () => {
		const p = project();
		at(p.mine)("config", "push.default", "matching");
		at(p.mine)("branch", "other");
		at(p.mine)("push", "-q", "origin", "other");
		at(p.mine)("checkout", "-q", "other");
		p.add(p.mine, "O.ssl", "other\n");
		at(p.mine)("checkout", "-q", "main");
		p.add(p.mine, "C.ssl", "three\n");
		expect(await p.git.push()).toMatchObject({ ok: true, message: "Pushed 1 commit to origin/main." });
		expect(at(p.remote)("rev-list", "--count", "main")).toBe("2");
		expect(at(p.remote)("rev-list", "--count", "other")).toBe("1");
		expect(await p.git.push()).toMatchObject({ message: "Nothing to push: origin/main has everything.", idle: true });
		at(p.theirs)("pull", "-q", "--ff-only", "origin", "main");
		p.theirCommit("B.ssl", "two\n");
		p.add(p.mine, "D.ssl", "four\n");
		const theirs = at(p.remote)("rev-parse", "main");
		expect(await p.git.push()).toMatchObject({ ok: false, stop: "behind", message: "origin/main has commits you don't have yet." });
		expect(at(p.remote)("rev-parse", "main")).toBe(theirs);
	}, 30_000);

	test("[REQ-22] a branch no remote has is only published when that is asked for, and followed from then on", async () => {
		const p = project();
		at(p.mine)("checkout", "-q", "-b", "LIMS-1");
		p.add(p.mine, "C.ssl", "three\n");
		expect((await p.git.status())!.remotes).toBe(1);
		expect(await p.git.push()).toMatchObject({ ok: false, stop: "publish", message: "The branch LIMS-1 is not on a remote yet." });
		expect(at(p.remote)("branch", "--list", "LIMS-1")).toBe("");
		expect(await p.git.push({ publish: true })).toMatchObject({ ok: true, message: "Pushed LIMS-1 to origin. It follows origin/LIMS-1 from now on." });
		expect((await p.git.status())!.upstream).toBe("origin/LIMS-1");
	}, 30_000);

	test("[REQ-22] a branch that a remote has already is not called a new one, and is followed also when its commits have to be pulled first", async () => {
		const p = project();
		at(p.mine)("checkout", "-q", "-b", "pear");
		p.add(p.mine, "C.ssl", "three\n");
		at(p.mine)("push", "-q", "origin", "pear");
		at(p.mine)("reset", "-q", "--hard", "HEAD~1");
		p.add(p.mine, "D.ssl", "four\n");
		expect(await p.git.push()).toMatchObject({ ok: false, stop: "publish", there: "origin", message: "The branch pear does not follow origin/pear, which is there already." });
		expect(await p.git.push({ publish: true })).toMatchObject({ ok: false, stop: "behind", message: "origin/pear has commits you don't have yet." });
		// It is what the question after that offers.
		expect(await p.git.pull({ merge: true })).toMatchObject({ ok: true, message: "Pulled 1 commit from origin/pear." });
		expect(await p.git.push()).toMatchObject({ ok: true, message: "Pushed 2 commits to origin/pear." });
	}, 30_000);

	test("[REQ-22] a clone of a single branch does not begin to follow one that it never fetches", async () => {
		const p = project();
		at(p.mine)("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
		at(p.theirs)("checkout", "-q", "-b", "pear");
		p.add(p.theirs, "C.ssl", "three\n");
		at(p.theirs)("push", "-q", "origin", "pear");
		at(p.mine)("checkout", "-q", "-b", "pear", "--track", "origin/main");
		p.add(p.mine, "D.ssl", "four\n");
		const alone = "origin has a branch pear with commits you don't have, and this folder is set up to fetch other branches only.";
		const pushed = await p.git.push({ publish: true });
		expect([pushed.ok, pushed.stop, pushed.message]).toEqual([false, undefined, alone]);
		expect((await p.git.status())!.upstream).toBe("origin/main");
		at(p.mine)("branch", "--unset-upstream");
		expect((await p.git.push({ publish: true })).message).toBe(alone);
		expect((await p.git.pull()).message).toBe("The branch pear follows no branch on a remote, so there is nothing to pull.");
	}, 30_000);

	test("[REQ-22] a branch made from origin/main is not pushed onto main", async () => {
		const p = project();
		at(p.mine)("checkout", "-q", "-b", "LIMS-2", "--track", "origin/main");
		p.add(p.mine, "C.ssl", "three\n");
		const main = at(p.remote)("rev-parse", "main");
		expect(await p.git.push()).toMatchObject({ ok: false, stop: "publish", message: "The branch LIMS-2 follows origin/main, not a branch of its own name." });
		expect(await p.git.push({ publish: true })).toMatchObject({ ok: true });
		expect(at(p.remote)("rev-parse", "main")).toBe(main);
		expect(at(p.remote)("rev-list", "--count", "LIMS-2")).toBe("2");
	}, 30_000);

	test("[REQ-22] with several remotes it asks which, and takes only one it knows", async () => {
		const p = project();
		at(p.mine)("remote", "add", "backup", p.remote);
		at(p.mine)("checkout", "-q", "-b", "LIMS-3");
		expect(await p.git.push({ publish: true })).toMatchObject({ stop: "choose", remotes: ["backup", "origin"] });
		expect(await p.git.push({ publish: true, remote: "--mirror" })).toMatchObject({ ok: false, message: "There is no remote named --mirror." });
		expect(await p.git.push({ publish: true, remote: "backup" })).toMatchObject({ ok: true });
	}, 30_000);

	test("[REQ-21][REQ-22] with no remote, or no branch, it says what is missing", async () => {
		const p = project();
		at(p.mine)("checkout", "-q", "--detach");
		expect((await p.git.push()).message).toContain("not a branch");
		expect((await p.git.pull()).message).toContain("not a branch");
		at(p.mine)("checkout", "-q", "main");
		at(p.mine)("remote", "remove", "origin");
		expect((await p.git.push()).message).toContain("has no remote yet");
	}, 30_000);

	test("[REQ-21][CTR-05] a slow remote does not hold up the status", async () => {
		const p = project();
		at(p.mine)("config", "remote.origin.uploadpack", "sleep 3; git-upload-pack");
		let done = false;
		const fetching = p.git.fetch().then((said) => ((done = true), said));
		await Bun.sleep(300);
		expect((await p.git.status())!.branch).toBe("main");
		expect(done).toBe(false);
		expect((await p.git.push()).message).toBe("Git is still busy with the remote.");
		expect((await fetching).ok).toBe(true);
	}, 30_000);
});

describe("the last commit", () => {
	test("[REQ-23] a commit no remote has can be made again, with what is staged now", async () => {
		const p = project();
		p.add(p.mine, "C.ssl", "three\n", "Add C\n\nWith a reason.");
		const last = (await p.git.lastCommit())!;
		expect(last).toMatchObject({ message: "Add C\n\nWith a reason.", parents: 1 });
		expect(last.onRemote).toBeUndefined();
		writeFileSync(join(p.mine, "D.ssl"), "four\n");
		await p.git.stage([join(p.mine, "D.ssl")]);
		await p.git.amend("Add C and D", last.sha);
		expect(at(p.mine)("log", "--format=%s")).toBe("Add C and D\nAdd A.ssl");
		expect(at(p.mine)("show", "--format=", "--name-only", "HEAD").split("\n")).toEqual(["C.ssl", "D.ssl"]);
		await expect(p.git.amend("Again", last.sha)).rejects.toThrow("Another commit has been made since");
	}, 30_000);

	test("[REQ-24] an undone commit leaves everything it held staged, also the first one", async () => {
		const p = project();
		p.add(p.mine, "C.ssl", "three\n", "Add C\n\nWith a reason.");
		expect(await p.git.undoCommit((await p.git.lastCommit())!.sha)).toBe("Add C\n\nWith a reason.");
		expect((await p.git.status())!.files.map((f) => f.staged)).toEqual(["added"]);
		expect(readFileSync(join(p.mine, "C.ssl"), "utf8")).toBe("three\n");
		const alone = join(tmp, "alone");
		mkdirSync(alone);
		at(alone)("init", "-q");
		p.add(alone, "A.ssl", "one\n");
		const git = new Git(alone);
		await git.undoCommit((await git.lastCommit())!.sha);
		expect(await git.lastCommit()).toBeNull();
		expect((await git.status())!.files.map((f) => f.staged)).toEqual(["added"]);
	}, 30_000);

	test("[REQ-23][REQ-24] a commit a remote has is left alone, whichever branch has it", async () => {
		const p = project();
		p.add(p.mine, "C.ssl", "three\n");
		at(p.mine)("push", "-q", "origin", "HEAD:refs/heads/shared");
		const last = (await p.git.lastCommit())!;
		expect(last.onRemote).toBe("origin/shared");
		await expect(p.git.amend("Other words", last.sha)).rejects.toThrow("already on origin/shared");
		await expect(p.git.undoCommit(last.sha)).rejects.toThrow("already on origin/shared");
		expect(at(p.mine)("rev-parse", "HEAD")).toBe(last.sha);
	}, 30_000);

	test("[REQ-23][REQ-24] a commit is left alone where git cannot say whether a remote has it, as when it ran out of time", async () => {
		const p = project();
		p.add(p.mine, "C.ssl", "three\n");
		const last = (await p.git.lastCommit())!;
		const real = (p.git as any).run.bind(p.git);
		for (const err of ["git took too long", ""]) {
			(p.git as any).run = (args: string[], ...more: unknown[]) => (args.includes("--contains") ? { code: 1, out: new Uint8Array(), err } : real(args, ...more));
			for (const step of [() => p.git.amend("Other words", last.sha), () => p.git.undoCommit(last.sha)]) await expect(step()).rejects.toThrow(err || "git could not say whether the last commit is on a remote");
		}
		expect(at(p.mine)("rev-parse", "HEAD")).toBe(last.sha);
	}, 30_000);

	test("[REQ-24] the oldest commit of a shallow clone is not taken for the first", async () => {
		const p = project();
		p.theirCommit("B.ssl", "two\n");
		const shallow = join(tmp, "shallow");
		at(tmp)("clone", "-q", "--depth", "1", `file://${p.remote.replaceAll("\\", "/").replace(/^([A-Za-z]:)/, "/$1")}`, shallow);
		at(shallow)("remote", "remove", "origin");
		const git = new Git(shallow);
		const last = (await git.lastCommit())!;
		expect(last.parents).toBe(0);
		await expect(git.undoCommit(last.sha)).rejects.toThrow("does not hold the commit before");
	}, 30_000);
});

describe("in words", () => {
	test("[ERR-11] git's own words become what to do, and no password is shown", () => {
		expect(remoteTrouble("push", "fatal: could not read Username for 'https://git.example.test': terminal prompts disabled")).toBe("Could not push. Git is not signed in to git.example.test on this machine. Run git push once in the terminal, sign in there, then try again.");
		expect(remoteTrouble("fetch", "git@git.example.test: Permission denied (publickey).")).toContain("not signed in to the remote");
		expect(remoteTrouble("pull", "fatal: unable to access 'https://git.example.test/a.git/': Could not resolve host: git.example.test")).toBe("Could not pull. git.example.test did not answer. Check the network or VPN, then try again.");
		expect(remoteTrouble("push", "remote: pre-receive hook declined")).toBe("Could not push. Git said: remote: pre-receive hook declined");
		expect(withoutSecrets("To https://sam:hunter2@git.example.test/a.git")).toBe("To https://git.example.test/a.git");
	});

	test("[ERR-11] what stands in git's way is named with its folder and once, a folder as a folder, and of a list that git cut off no number is said", () => {
		const said = (what: string, names: string[], end = "Aborting") => `error: ${what}\n${names.map((name) => `\t${name}\n`).join("")}${end}`;
		const [changed, unknown, folders] = ["Your local changes to the following files would be overwritten by checkout:", "The following untracked working tree files would be overwritten by checkout:", "Updating the following directories would lose untracked files in them:"];
		const words = (text: string) => inTheWay("Not done.", text, " first");
		expect(words(said(changed, ["README.md", "docs/README.md", "docs/README.md"]))).toBe("Not done. README.md and docs/README.md have changes that are not committed. Commit or stash them first.");
		expect(words(said(unknown, ["library", "library", "library"]))).toBe("Not done. library is here already and not in git. Move it away first.");
		expect(words(said(folders, ["Wells"]))).toBe("Not done. Wells is a folder with files that are not in git. Move them away first.");
		expect(words(said(folders, ["Wells", "Snow"]))).toBe("Not done. Wells and Snow are folders with files that are not in git. Move them away first.");
		// Git on Windows ends its lines in its own way.
		expect(inTheWay("Could not switch.", `${said(changed, ["Rain.ssl"], "Please commit your changes.")}\n${said(folders, ["Wells"])}`.replaceAll("\n", "\r\n"), ", then switch again", { locked: true })).toBe("Could not switch. Rain.ssl has changes that are not committed, and Wells is a folder with files that are not in git. Unlock the folder first, commit or stash the changes, move away what is not in git, then switch again.");
		const many = Array.from({ length: 57 }, (_, n) => `docs/a-page-of-the-handbook-with-a-name-that-is-rather-long-${n + 10}.md`);
		expect(words(said(changed, many.slice(0, 55)))).toBe(`Not done. ${many[0]}, ${many[1]} and 53 more files have changes that are not committed. Commit or stash them first.`);
		for (const [what, tail] of [[changed, "have changes that are not committed. Commit or stash them first."], [unknown, "are here already and not in git. Move them away first."]] as const) expect(words(said(what, many))).toBe(`Not done. ${many[0]}, ${many[1]} and many more files ${tail}`);
		// It is bytes that git counts: 78 names of 45 letters are not cut, and with four umlauts in each of them they are.
		const pages = (folder: string) => Array.from({ length: 78 }, (_, n) => `${folder}/page ${n + 10} of the gauges.md`);
		expect(words(said(changed, pages("Uberlaufe uber Hohen")))).toContain(" and 76 more files have");
		expect(words(said(changed, pages("Überläufe über Höhen")))).toContain(" and many more files have");
		// A file that git no longer follows here, and that the other branch has not.
		expect(words(said("The following untracked working tree files would be removed by checkout:", ["Rain.ssl"]))).toBe("Not done. Rain.ssl is here already and not in git. Move it away first.");
		// Where nothing is committed yet it names the first one alone, in the line itself.
		expect(words("error: Untracked working tree file 'Wells/Rain gauges.ssl' would be overwritten by merge.\nfatal: read-tree failed")).toBe("Not done. Wells/Rain gauges.ssl is here already and not in git. Move it away first.");
		expect(words("error: Entry 'Rain.ssl' not uptodate. Cannot merge.")).toBe("Not done. Rain.ssl has changes that are not committed. Commit or stash them first.");
		// It stopped for something else, and that is said in its own words.
		expect(words("fatal: Not possible to fast-forward, aborting.")).toBe("");
		expect(words("Rebasing (1/2)\rerror: could not sign\nCould not apply 1a2b3c4... Your local changes would be overwritten by merge")).toBe("");
		expect(words(`Rebasing (1/2)\r${said(unknown, ["local.cfg"])}`)).toBe("Not done. local.cfg is here already and not in git. Move it away first.");
	});

	test("[ERR-11] of a name that git says for each file under it, and cuts at the end, nothing is made up", () => {
		const cut = (names: string[]) => `error: The following untracked working tree files would be overwritten by checkout:\n${names.map((name) => `\t${name}\n`).join("")}`.trimEnd();
		const words = (names: string[], prefix = "") => inTheWay("Not done.", cut(names), " first", { prefix });
		const often = (name: string, times = 700) => Array<string>(times).fill(name);
		expect(words([...often("Wells"), "We"])).toBe("Not done. Wells is here already and not in git. Move it away first.");
		expect(words([...often("Wells"), ...often("Rain gauges"), "Rain g"])).toBe("Not done. Wells, Rain gauges and many more files are here already and not in git. Move them away first.");
		// The last of a list that was cut could be half a name, also where it is the second of two.
		expect(words([...often("Wells"), "Snow"])).not.toContain("Snow");
	});

	test("[ERR-11] of files above the folder that is open it is said that they are there, for neither the panel nor a stash has them", () => {
		const said = "error: Your local changes to the following files would be overwritten by merge:\n\tsnow/b.ssl\n\twells/a.ssl\nAborting";
		expect(inTheWay("Not done.", said, " first", { prefix: "wells/" })).toBe("Not done. snow/b.ssl and wells/a.ssl have changes that are not committed. Commit or stash them first. b.ssl is above the folder that is open: open the whole repository for it.");
		expect(remoteTrouble("pull", said, { prefix: "gauges/" })).toEndWith("then pull again. b.ssl and a.ssl are above the folder that is open: open the whole repository for them.");
		expect(inTheWay("Not done.", said, " first")).not.toContain("above");
		// One in another folder whose path ends in that of the open one is not in it, and the open folder is not above itself.
		expect(inTheWay("Not done.", said.replaceAll("snow/", "old/wells/"), " first", { prefix: "wells/" })).toEndWith(" b.ssl is above the folder that is open: open the whole repository for it.");
		for (const folder of ["wells", "wells/deep"]) expect(inTheWay("Not done.", `error: Updating the following directories would lose untracked files in them:\n\t${folder}\n`, " first", { prefix: "wells/deep/" })).toBe(`Not done. ${folder} is a folder with files that are not in git. Move them away first.`);
	});

	test("[REQ-22] the step that is due: publish, pull before push, or none", () => {
		const status = { initial: false, detached: false, upstream: "origin/main", ahead: 0, behind: 0 };
		expect(remoteDue(status)).toBe("");
		expect(remoteDue({ ...status, ahead: 2 })).toBe("push");
		expect(remoteDue({ ...status, ahead: 2, behind: 1 })).toBe("pull");
		// What is being merged has been pulled already.
		expect(remoteDue({ ...status, ahead: 2, behind: 1, merging: "Merge" })).toBe("");
		// To ask is offered with nothing due as well: a colleague may have pushed since.
		expect([status, { ...status, behind: 2 }, { ...status, upstream: undefined }, null].map((one) => canFetch(one))).toEqual([true, true, false, false]);
		expect(remoteDue({ ...status, upstream: undefined, remotes: 1 })).toBe("publish");
		// Nothing is committed yet: what others have can come, and there is nothing to send.
		expect([{ behind: 2 }, {}, { upstream: undefined, remotes: 1 }].map((more) => remoteDue({ ...status, ...more, initial: true }))).toEqual(["pull", "", ""]);
		// The button has one way: with both due the branch has both, and otherwise it need not say what the button does.
		const beside = (more: object) => branchBeside({ branch: "main", files: [], ...status, ...more } as any);
		expect([beside({ ahead: 2 }), beside({ behind: 1 }), beside({ ahead: 2, behind: 1 }), beside({})]).toEqual(["main", "main", "main ↑2 ↓1", "main"]);
		// A locked folder has no button for what is not pushed, so the branch goes on saying it.
		expect([{}, { ahead: 2 }, { behind: 1 }, { ahead: 2, behind: 1 }, { upstream: undefined, remotes: 1 }].map((more) => remoteDue({ ...status, ...more }, true))).toEqual(["", "", "pull", "pull", ""]);
		const locked = (more: object) => branchBeside({ branch: "main", files: [], ...status, ...more } as any, true);
		expect([locked({ ahead: 2 }), locked({ behind: 1 }), locked({ ahead: 2, behind: 1 })]).toEqual(["main ↑2", "main", "main ↑2 ↓1"]);
		expect(remoteDue({ ...status, upstream: undefined, remotes: 0 })).toBe("");
		expect(lastCommitProblem({ sha: "a", message: "", parents: 2 }, "undo")).toContain("a merge");
		expect(lastCommitProblem({ sha: "a", message: "", parents: 2 }, "amend")).toBe("");
	});
});
