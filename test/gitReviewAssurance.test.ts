// Spec-derived deterministic backend, shared-helper, security-contract,
// pairwise knob matrix, and seeded state-machine assurance tests for
// Source Control & Review (docs/features/source-control-and-review.md).
import { removeFolder } from "./removeFolder";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBackend, type Host } from "../src/bun/backend";
import { containsOwnRepository, Git, gitEnv, isSafeRepoPath, isSafeStashRef, NESTED_REPO_SCAN_LIMITS, scanOwnRepositories } from "../src/bun/git";
import { startWebHost } from "../src/bun/web";
import {
	GIT_ACTIONS,
	branchLabel,
	standsOn,
	commitProblem,
	countDiskLines,
	parseStatus,
	rowActions,
	rowMenuEntries,
	stagedOf,
	unstagedOf,
} from "../src/shared/gitStatus";
import { alignLines, LINE_CAME, lineChanges } from "../src/shared/lineDiff";
import { diffMarkdownBlocks, draftCommitMessage, formatTicketChangelog } from "../src/shared/markdownDiff";
import { detectBranchTicketMismatch, initialReviewLayout, reviewLayoutKey } from "../src/shared/menuBar";
import {
	buildGitFileTree,
	commitSubjectMetrics,
	formatRelativeCommitTime,
	GRAPH_MIN_H,
	graphHeightFrom,
	nextGraphHeight,
	parseGitDecorations,
	parseStoredGraphOpen,
	parseStoredViewMode,
	resolveTicketCommitKey,
} from "../src/view/panels/gitTree";
import { diffCsvTables, filterDiffRows, reviewFlow } from "../src/view/editor/reviewFlow";
import { linkFolder, unreadable, windows } from "./machine";

const rootTmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-git-assurance-")));
const gitCfgDir = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-git-assurance-cfg-")));
const emptyGitConfig = join(gitCfgDir, "config");
writeFileSync(emptyGitConfig, "");
const gitIdentity: Record<string, string> = {
	GIT_AUTHOR_NAME: "Assurance Tester",
	GIT_AUTHOR_EMAIL: "assurance@example.test",
	GIT_COMMITTER_NAME: "Assurance Tester",
	GIT_COMMITTER_EMAIL: "assurance@example.test",
	GIT_CONFIG_GLOBAL: emptyGitConfig,
	GIT_CONFIG_NOSYSTEM: "1",
};
const hasGit = Bun.spawnSync(["git", "--version"]).exitCode === 0;
const savedGitEnv = Object.fromEntries(Object.keys(gitIdentity).map((k) => [k, process.env[k]]));

beforeAll(() => void Object.assign(process.env, gitIdentity));
afterAll(() => {
	for (const [k, v] of Object.entries(savedGitEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	removeFolder(rootTmp);
	removeFolder(gitCfgDir);
});

function makeHost(opts: { kind?: "app" | "browser"; trash?: (path: string) => Promise<void> } = {}): Host {
	return {
		app: "test",
		kind: opts.kind ?? "app",
		emit: () => {},
		pick: async () => null,
		trash: opts.trash ?? (async (p) => rmSync(p, { recursive: true, force: true })),
		quit: () => {},
	};
}

function initRepo(name: string): { root: string; runGit: (...args: string[]) => string } {
	const root = join(rootTmp, name);
	mkdirSync(root, { recursive: true });
	const runGit = (...args: string[]) => {
		const res = Bun.spawnSync(["git", "-C", root, ...args], { env: { ...process.env, ...gitIdentity } });
		if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
		return res.stdout.toString();
	};
	runGit("init", "-q");
	runGit("symbolic-ref", "HEAD", "refs/heads/main");
	runGit("config", "core.autocrlf", "false");
	runGit("config", "commit.gpgsign", "false");
	return { root, runGit };
}

function createPrng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 0x100000000;
	};
}

const readRepo = (rel: string) => readFileSync(resolve(import.meta.dir, "..", rel), "utf8").replace(/\r\n/g, "\n");

// =============================================================================
// 1. Phase 2 Red->Green Backend & Shared Regressions
// =============================================================================
/** Has every git this process starts go through a wait: before its work, or in the place of it. Gives what undoes it. */
function slowGit(ms: number, which: (command: string[]) => boolean, instead = false): () => void {
	const start = Bun.spawn;
	const wait = `await Bun.sleep(${ms}); ${instead ? "" : 'process.exit(await Bun.spawn(process.argv.slice(1), { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited);'}`;
	const slow = spyOn(Bun, "spawn").mockImplementation(((command: string[], options: any) => start(command[0] === "git" && which(command) ? [process.execPath, "-e", wait, "--", ...command] : command, options)) as any);
	return () => slow.mockRestore();
}

describe("Phase 2 Red->Green backend & shared regressions", () => {
	test("[REQ-03][CTR-04] parseStatus tags tracked submodules (1 XY S...) with repository: true", () => {
		const H = "0000000000000000000000000000000000000000";
		const out = parseStatus(
			[
				"# branch.head main",
				`1 .M S.M. 160000 160000 160000 ${H} ${H} libs/submod`,
				`1 .M N... 100644 100644 100644 ${H} ${H} src/Normal.ssl`,
			].join("\0") + "\0",
		);
		expect(out.files).toEqual([
			{ path: "libs/submod", staged: null, unstaged: "modified", repository: true },
			{ path: "src/Normal.ssl", staged: null, unstaged: "modified" },
		]);
		expect(out.files[0]!.repository).toBe(true);
		expect(out.files[1]!.repository).toBeUndefined();
	});

	test("[REQ-03][CTR-04] Pass 1 QA D5: parseStatus tags renamed (2) and conflicted (u) submodules & rowMenuEntries omits Open/Show for staged submodules", () => {
		const H = "0000000000000000000000000000000000000000";
		const out = parseStatus(
			[
				"# branch.head main",
				`2 R. S... 160000 160000 160000 ${H} ${H} R100 libs/sub-new`,
				"libs/sub-old",
				`u UU S.M. 160000 160000 160000 160000 ${H} ${H} ${H} libs/sub-conflict`,
			].join("\0") + "\0",
		);
		expect(out.files[0]).toMatchObject({ path: "libs/sub-conflict", unstaged: "conflict", repository: true });
		expect(out.files[1]).toMatchObject({ path: "libs/sub-new", from: "libs/sub-old", staged: "renamed", repository: true });

		const stagedSubMenu = rowMenuEntries({ path: "/ws/libs/sub-new", staged: "modified", unstaged: null, repository: true }, true, true, true);
		const serialized = JSON.stringify(stagedSubMenu);
		expect(serialized).toContain(GIT_ACTIONS.unstage);
		expect(serialized).not.toContain(GIT_ACTIONS.open);
		expect(serialized).not.toContain(GIT_ACTIONS.show);
	});

	test.skipIf(!hasGit)("[REQ-02][REQ-19] Pass 1 QA D4: shared-repo multi-root gitRepos recalculates stagedOutside without double-counting sibling folders", async () => {
		const { root, runGit } = initRepo("d4-shared-staged");
		const pkgA = join(root, "pkgA");
		const pkgB = join(root, "pkgB");
		const outside = join(root, "outside");
		mkdirSync(pkgA, { recursive: true });
		mkdirSync(pkgB, { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(pkgA, "a.ssl"), ":RETURN 1;\n");
		writeFileSync(join(pkgB, "b.ssl"), ":RETURN 2;\n");
		writeFileSync(join(outside, "c.ssl"), ":RETURN 3;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "base");

		// Stage 1 file in pkgB only -> stagedOutside across [pkgA, pkgB] must be 0 (not 1!).
		writeFileSync(join(pkgB, "b.ssl"), ":RETURN 20;\n");
		runGit("add", "pkgB/b.ssl");

		const backend = createBackend(makeHost(), [pkgA, pkgB]);
		await backend.ready;
		try {
			const repos1 = await backend.api.gitRepos();
			expect(repos1.length).toBe(1);
			expect(repos1[0]!.status?.files.filter((f) => f.staged).length).toBe(1);
			expect(repos1[0]!.status?.stagedOutside ?? 0).toBe(0);

			// Now also stage 1 file truly outside both workspace folders -> stagedOutside must be 1 (not 2!).
			writeFileSync(join(outside, "c.ssl"), ":RETURN 30;\n");
			runGit("add", "outside/c.ssl");
			const repos2 = await backend.api.gitRepos();
			expect(repos2[0]!.status?.files.filter((f) => f.staged).length).toBe(1);
			expect(repos2[0]!.status?.stagedOutside).toBe(1);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("the files of folders that share a repository are by path, whichever folder was opened first", async () => {
		const { root, runGit } = initRepo("shared-order");
		for (const name of ["rain", "snow"]) mkdirSync(join(root, name));
		writeFileSync(join(root, "rain", "b.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "base");
		writeFileSync(join(root, "rain", "b.ssl"), ":RETURN 2;\n");
		for (const path of ["rain/a.ssl", "snow/c.ssl"]) writeFileSync(join(root, path), "");
		const backend = createBackend(makeHost(), [join(root, "snow"), join(root, "rain")]);
		await backend.ready;
		try {
			const repos = await backend.api.gitRepos();
			expect(repos.map((repo) => repo.status!.files.map((file) => file.path))).toEqual([["rain/a.ssl", "rain/b.ssl", "snow/c.ssl"].map((path) => join(root, path))]);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-06][ERR-08] rowActions and rowMenuEntries omit Move to trash when canTrash is false", () => {
		const untracked = { path: "/ws/new.ssl", staged: null, unstaged: "untracked" as const };
		const tracked = { path: "/ws/a.ssl", staged: null, unstaged: "modified" as const };
		expect(rowActions(untracked, false, false)).not.toContain(GIT_ACTIONS.trash);
		expect(rowActions(tracked, false, false)).toContain(GIT_ACTIONS.discard);
		const menu = rowMenuEntries(untracked, false, true, false);
		expect(JSON.stringify(menu)).not.toContain(GIT_ACTIONS.trash);
		const trackedMenu = rowMenuEntries(tracked, false, true, false);
		expect(JSON.stringify(trackedMenu)).toContain(GIT_ACTIONS.discard);
	});

	test.skipIf(!hasGit)("[REQ-12] recentLog includes changed files for merge commits (-m --first-parent)", async () => {
		const { root, runGit } = initRepo("merge-log");
		writeFileSync(join(root, "base.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Base commit");
		runGit("checkout", "-b", "feature");
		writeFileSync(join(root, "feat.ssl"), ":RETURN 2;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Feature work");
		runGit("checkout", "main");
		writeFileSync(join(root, "main.ssl"), ":RETURN 3;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Main work");
		runGit("merge", "--no-ff", "feature", "-m", "Merge feature into main");

		const git = new Git(root);
		try {
			const log = await git.recentLog(10);
			const mergeCommit = log[0]!;
			expect(mergeCommit.subject).toBe("Merge feature into main");
			expect(mergeCommit.parents.length).toBe(2);
			expect(mergeCommit.files.map((f) => f.path)).toContain("feat.ssl");
		} finally {
			git.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-09][CTR-02][ERR-07] git.stash supports apply/pop by validated stash@{n} ref and rejects flag injection", async () => {
		const { root, runGit } = initRepo("stash-ref");
		const f = join(root, "a.ssl");
		writeFileSync(f, "v0\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		const git = new Git(root);
		try {
			writeFileSync(f, "v1\n");
			expect((await git.stash("push", "first stash")).ok).toBe(true);
			writeFileSync(f, "v2\n");
			expect((await git.stash("push", "second stash")).ok).toBe(true);

			const listed = await git.stash("list");
			expect(listed.entries?.length).toBe(2);

			for (const bad of ["--index", "-q", "HEAD", "stash@{0};rm", "stash@{-1}", "stash@{0} --index", "stash@{}"]) {
				expect(isSafeStashRef(bad)).toBe(false);
				expect((await git.stash("apply", bad)).ok).toBe(false);
				expect((await git.stash("pop", bad)).ok).toBe(false);
			}
			expect(isSafeStashRef("stash@{0}")).toBe(true);
			expect(isSafeStashRef("stash@{42}")).toBe(true);

			// Apply older stash@{1} keeps both stashes in list and restores v1.
			const applied = await git.stash("apply", "stash@{1}");
			expect(applied.ok).toBe(true);
			expect(readFileSync(f, "utf8")).toBe("v1\n");
			expect((await git.stash("list")).entries?.length).toBe(2);

			// Restore clean working tree, then pop stash@{1} drops stash@{1}.
			await git.discard(f);
			const popped = await git.stash("pop", "stash@{1}");
			expect(popped.ok).toBe(true);
			expect(readFileSync(f, "utf8")).toBe("v1\n");
			expect((await git.stash("list")).entries?.length).toBe(1);
		} finally {
			git.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[ERR-02][ERR-07] status throws size-limit error on truncation, ticketLog rejects NUL/ctrl chars, show rejects backslash/drive repoPath", async () => {
		const { root, runGit } = initRepo("b11-guards");
		writeFileSync(join(root, "a.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "DEMO-1: init");
		const head = runGit("rev-parse", "HEAD").trim();

		for (let i = 0; i < 20; i++) writeFileSync(join(root, `extra_file_${String(i).padStart(2, "0")}.ssl`), ":RETURN 1;\n");
		const tiny = new Git(root, 30_000, root.length + 16);
		try {
			await expect(tiny.status()).rejects.toThrow(/size limit/i);
		} finally {
			tiny.dispose();
		}

		const git = new Git(root);
		try {
			expect(await git.ticketLog("DEMO-1\x00--all")).toEqual([]);
			expect(await git.ticketLog("DEMO-1\n--all")).toEqual([]);
			expect(await git.show(join(root, "a.ssl"), head, "..\\secret.ssl")).toBeNull();
			expect(await git.show(join(root, "a.ssl"), head, "dir\\..\\a.ssl")).toBeNull();
			expect(await git.show(join(root, "a.ssl"), head, "\\a.ssl")).toBeNull();
			expect(await git.show(join(root, "a.ssl"), head, "C:a.ssl")).toBeNull();
		} finally {
			git.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[ERR-01] backend gitRepos isolates a failing repo error without dropping healthy repos", async () => {
		const { root: goodRoot, runGit } = initRepo("b7-good");
		writeFileSync(join(goodRoot, "ok.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		const brokenRoot = join(rootTmp, "b7-broken");
		mkdirSync(join(brokenRoot, ".git"), { recursive: true });
		const initBroken = Bun.spawnSync(["git", "-C", brokenRoot, "init", "-q"], { env: { ...process.env, ...gitIdentity } });
		expect(initBroken.exitCode).toBe(0);
		writeFileSync(join(brokenRoot, ".git", "index"), Buffer.from("CORRUPT_INDEX_BYTES"));

		const backend = createBackend(makeHost(), [goodRoot, brokenRoot]);
		await backend.ready;
		try {
			const repos = await backend.api.gitRepos();
			expect(repos.length).toBe(2);
			const good = repos.find((r) => r.root === goodRoot)!;
			const bad = repos.find((r) => r.root === brokenRoot)!;
			expect(good.status).not.toBeNull();
			expect(good.error).toBeUndefined();
			expect(bad.status).toBeNull();
			expect(bad.error).toBeTruthy();
		} finally {
			backend.dispose();
		}
	}, 30_000);
});

// =============================================================================
// 2. Spec-Derived Backend Contracts, Lifecycle States & Security Boundaries
// =============================================================================
describe("Spec-derived backend contracts, lifecycle states & security guards", () => {
	test.skipIf(!hasGit)("[REQ-01][REQ-07][STATE-02][STATE-03][STATE-04][STATE-05] non-repo, init, unborn HEAD, detached HEAD, re-attach & clean state", async () => {
		const dir = join(rootTmp, "lifecycle-states");
		mkdirSync(dir, { recursive: true });
		const git = new Git(dir);
		try {
			// STATE-02: non-repo
			expect(await git.status()).toBeNull();
			expect(await git.headSha()).toBeNull();

			// REQ-07: local init outside repo succeeds; duplicate init refused
			const initOk = await git.init();
			expect(initOk.ok).toBe(true);
			const initDup = await git.init();
			expect(initDup.ok).toBe(false);

			// STATE-03: unborn HEAD (0 commits)
			const unborn = await git.status();
			expect(unborn).not.toBeNull();
			expect(unborn!.initial).toBe(true);
			expect(await git.headSha()).toBeNull();

			// Stage & unstage on unborn HEAD uses rm --cached cleanly
			const f = join(dir, "First.ssl");
			writeFileSync(f, ":RETURN 1;\n");
			await git.stage([f]);
			expect(stagedOf((await git.status())!).length).toBe(1);
			await git.unstage([f]);
			const afterUnstage = (await git.status())!;
			expect(stagedOf(afterUnstage).length).toBe(0);
			expect(unstagedOf(afterUnstage).map((x) => x.unstaged)).toEqual(["untracked"]);

			// Commit first file -> STATE-05 clean repo
			await git.stage([f]);
			const committed = await git.commit("Initial script");
			expect(committed).toBeTruthy();
			const clean = (await git.status())!;
			expect(clean.initial).toBe(false);
			expect(clean.files.length).toBe(0);
			expect(commitProblem(clean, "msg")).toBeTruthy();
			const sha = await git.headSha();
			expect(sha).toMatch(/^[0-9a-f]{40}$/);

			// STATE-04: Detached HEAD shows short OID label, checkout re-attaches
			const curBranch = clean.branch;
			const detach = Bun.spawnSync(["git", "-C", dir, "checkout", "--detach", "HEAD"], { env: { ...process.env, ...gitIdentity } });
			expect(detach.exitCode).toBe(0);
			const det = (await git.status())!;
			expect(det.detached).toBe(true);
			expect(det.branch).toBe(sha!.slice(0, 7));
			expect(branchLabel(det)).toBe(sha!.slice(0, 7));

			const reattach = await git.checkout(curBranch);
			expect(reattach.ok).toBe(true);
			const attached = (await git.status())!;
			expect(attached.detached).toBe(false);
			expect(attached.branch).toBe(curBranch);
		} finally {
			git.dispose();
		}
	}, 30_000);

	test("[REQ-34] a tag and a commit are checked out by themselves, and what is committed there is counted until a branch or a tag has it", async () => {
		const dir = join(rootTmp, "a-place");
		mkdirSync(dir, { recursive: true });
		const git = new Git(dir);
		try {
			expect((await git.init()).ok).toBe(true);
			const f = join(dir, "First.ssl");
			writeFileSync(f, ":RETURN 1;\n");
			await git.stage([f]);
			await git.commit("First");
			const [sha, curBranch] = [await git.headSha(), (await git.branches())!.current];
			expect((await git.createTag("release-1")).ok).toBe(true);
			writeFileSync(f, ":RETURN 2;\n");
			await git.stage([f]);
			await git.commit("Second");
			expect(await git.checkoutAt("refs/tags/release-1")).toEqual({ ok: true, message: `Switched to release-1, commit ${sha!.slice(0, 7)}, on no branch.` });
			expect(readFileSync(f, "utf8")).toBe(":RETURN 1;\n");
			expect((await git.branches())!.alone).toBeUndefined();
			// A commit is no branch, and is not said to be one.
			const there = (await git.status())!;
			expect([standsOn(there), standsOn({ ...there, detached: false, branch: "main", ahead: 2 }), standsOn(null)]).toEqual([`On no branch, at ${sha!.slice(0, 7)}`, "Branch main ↑2", "Branch none"]);
			writeFileSync(f, ":RETURN 3;\n");
			// What is not committed and would be lost is git's to refuse.
			expect((await git.checkoutAt(`refs/heads/${curBranch}`)).ok).toBe(false);
			await git.stage([f]);
			await git.commit("Beside every branch");
			expect((await git.branches())!.alone).toBe(1);
			const beside = (await git.headSha())!;
			expect((await git.createTag("kept")).ok).toBe(true);
			expect((await git.branches())!.alone).toBeUndefined();
			expect(await git.checkoutAt(sha!)).toEqual({ ok: true, message: `Switched to ${sha!.slice(0, 7)}, on no branch.` });
			expect((await git.checkoutAt(beside.slice(0, 10))).ok).toBe(true);
			for (const none of ["refs/tags/none", "0123456789", "--orphan", "release-1", "HEAD~1", "refs/tags/../x"]) expect(await git.checkoutAt(none)).toEqual({ ok: false, message: `There is no ${none.replace("refs/tags/", "")} here.` });
			expect(await git.headSha()).toBe(beside);
			await git.checkout(curBranch);
			expect((await git.branches())!.alone).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-02][REQ-04][KNOB-08][CTR-03][CTR-04][STATE-06][STATE-07] subdir scope, >100 batching, dual staged+unstaged, merge conflicts & discard to index", async () => {
		const { root, runGit } = initRepo("subdir-batch-conflict");
		const sub = join(root, "sub");
		mkdirSync(sub, { recursive: true });
		writeFileSync(join(root, "outside.ssl"), "v0\n");
		writeFileSync(join(sub, "dual.ssl"), "line1\n");
		writeFileSync(join(sub, "conflict.ssl"), "base\n");
		runGit("add", "-A");
		runGit("commit", "-m", "base");

		// Stage a file above sub -> stagedOutside === 1, diff() stays scoped to sub
		writeFileSync(join(root, "outside.ssl"), "v1\n");
		runGit("add", "outside.ssl");

		// Dual staged + unstaged on dual.ssl
		const dual = join(sub, "dual.ssl");
		writeFileSync(dual, "staged-v1\n");
		runGit("add", "sub/dual.ssl");
		writeFileSync(dual, "working-v2\n");

		const git = new Git(sub);
		try {
			const st = (await git.status())!;
			expect(st.stagedOutside).toBe(1);
			expect(st.files.every((f) => f.path.startsWith(sub))).toBe(true);
			const dualEntry = st.files.find((f) => f.path === dual)!;
			expect(dualEntry.staged).toBe("modified");
			expect(dualEntry.unstaged).toBe("modified");
			// diff() defaults to workspace subdir, never leaks outside.ssl
			const stagedDiff = await git.diff({ staged: true });
			expect(stagedDiff).toContain("dual.ssl");
			expect(stagedDiff).not.toContain("outside.ssl");
			// discard restores working tree to staged index ("staged-v1\n"), NOT HEAD ("line1\n")
			await git.discard(dual);
			expect(readFileSync(dual, "utf8")).toBe("staged-v1\n");

			// >100 file batching (KNOB-08: batch size 100)
			const batchFiles: string[] = [];
			for (let i = 0; i < 105; i++) {
				const p = join(sub, `batch_${String(i).padStart(3, "0")}.ssl`);
				writeFileSync(p, `:RETURN ${i};\n`);
				batchFiles.push(p);
			}
			await git.stage(batchFiles);
			const stBatch = (await git.status())!;
			expect(stagedOf(stBatch).length).toBeGreaterThanOrEqual(105);
			await git.unstage(batchFiles);
			const stUnbatch = (await git.status())!;
			expect(stagedOf(stUnbatch).map((f) => f.path)).toEqual([dual]);
			for (const p of batchFiles) rmSync(p, { force: true });

			// STATE-06: real merge conflict
			await git.unstage([dual]);
			await git.discard(dual);
			runGit("reset", "--hard", "HEAD");
			runGit("checkout", "-b", "branch-b");
			writeFileSync(join(sub, "conflict.ssl"), "from-b\n");
			runGit("add", "sub/conflict.ssl");
			runGit("commit", "-m", "branch b");
			runGit("checkout", "main");
			writeFileSync(join(sub, "conflict.ssl"), "from-main\n");
			runGit("add", "sub/conflict.ssl");
			runGit("commit", "-m", "branch main");
			const mergeRes = Bun.spawnSync(["git", "-C", root, "merge", "branch-b"], { env: { ...process.env, ...gitIdentity } });
			expect(mergeRes.exitCode).not.toBe(0);

			const conflictSt = (await git.status())!;
			const cf = conflictSt.files.find((f) => f.path === join(sub, "conflict.ssl"))!;
			expect(cf.unstaged).toBe("conflict");
			expect(commitProblem(conflictSt, "Try commit")).toMatch(/conflict/i);
		} finally {
			git.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-05][REQ-06][CTR-06][ERR-03][ERR-04] pre-commit hook failure surfaces stderr & preserves staged state; discard backs up via History.keep", async () => {
		const { root, runGit } = initRepo("hooks-and-discard");
		const f = join(root, "script.ssl");
		writeFileSync(f, "v0\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		// Install failing pre-commit hook
		const hook = join(root, ".git", "hooks", "pre-commit");
		writeFileSync(hook, "#!/bin/sh\necho 'HOOK_REFUSED_COMMIT' >&2\nexit 1\n");
		if (process.platform !== "win32") chmodSync(hook, 0o755);

		const git = new Git(root);
		try {
			writeFileSync(f, "v1\n");
			await git.stage([f]);
			await expect(git.commit("Should fail hook")).rejects.toThrow(/HOOK_REFUSED_COMMIT/);
			// Staged state preserved after hook refusal
			const st = (await git.status())!;
			expect(stagedOf(st).length).toBe(1);
		} finally {
			git.dispose();
		}

		// Backend discard backs up into local history before restore
		const backend = createBackend(makeHost(), [root]);
		await backend.ready;
		try {
			writeFileSync(f, "v2-unsaved-on-disk\n");
			await backend.api.gitDiscard(f);
			// Restored to staged index ("v1\n")
			expect(readFileSync(f, "utf8")).toBe("v1\n");
			// Local history captured "v2-unsaved-on-disk\n"
			const entries = await backend.api.history(f);
			expect(entries.length).toBeGreaterThanOrEqual(1);
			const snap = await backend.api.snapshot(f, entries[0]!.id);
			expect(snap).toBe("v2-unsaved-on-disk\n");
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-12][ERR-06] a locked folder is moved on to what others have made and to another place, and nothing of one's own is written", async () => {
		const theirs = initRepo("lock-theirs");
		const put = (text: string, subject: string) => (writeFileSync(join(theirs.root, "Lib.ssl"), text), theirs.runGit("add", "-A"), theirs.runGit("commit", "-q", "-m", subject));
		put("one\n", "LIB-1: first");
		theirs.runGit("tag", "v1");
		const ours = initRepo("lock-ours");
		ours.runGit("remote", "add", "origin", theirs.root);
		ours.runGit("fetch", "-q", "origin");
		ours.runGit("checkout", "-q", "-B", "main", "--track", "origin/main");
		put("two\n", "LIB-2: second");
		const here = () => readFileSync(join(ours.root, "Lib.ssl"), "utf8");
		const backend = createBackend(makeHost(), [ours.root]);
		await backend.ready;
		await backend.api.setWorkspaceFolderOptions(ours.root, { readOnly: true });
		try {
			// Asking what there is changes no file.
			expect((await backend.api.gitRemote("fetch", {}, ours.root)).ok).toBe(true);
			expect((await backend.api.gitStatus(ours.root))!.behind).toBe(1);
			// Without a word for it the folder stays as it is, and with it a push still goes nowhere.
			expect((await backend.api.gitRemote("pull", {}, ours.root)).message).toMatch(/read-only/i);
			expect((await backend.api.gitRemote("push", { locked: true }, ours.root)).message).toMatch(/read-only/i);
			expect(here()).toBe("one\n");
			expect((await backend.api.gitRemote("pull", { locked: true }, ours.root)).ok).toBe(true);
			expect(here()).toBe("two\n");
			expect((await backend.api.gitCheckoutAt("refs/tags/v1", ours.root)).message).toMatch(/read-only/i);
			expect((await backend.api.gitCheckoutAt("refs/tags/v1", ours.root, true)).ok).toBe(true);
			expect(here()).toBe("one\n");
			expect((await backend.api.gitCheckout("main", ours.root, undefined, true)).ok).toBe(true);
			expect(here()).toBe("two\n");
			// A commit of one's own from before it was locked: the two are not merged there, and it says what to do.
			ours.runGit("commit", "-q", "--allow-empty", "-m", "OUR-1: ours");
			put("three\n", "LIB-3: third");
			const apart = await backend.api.gitRemote("pull", { locked: true }, ours.root);
			expect(apart.ok).toBe(false);
			expect(apart.message).toContain("unlock the folder first");
			expect([here(), ours.runGit("log", "--format=%s", "-1").trim()]).toEqual(["two\n", "OUR-1: ours"]);
			// The lock is as it was.
			await expect(backend.api.gitCommit("no", ours.root)).rejects.toThrow(/read-only/i);
			await expect(backend.api.write(join(ours.root, "Lib.ssl"), "mine\n")).rejects.toThrow(/read-only/i);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	/** A library that others go on with, and the folder that follows it here: the backend has it open, locked or not. */
	const followed = async (name: string) => {
		const [theirs, ours] = [initRepo(`${name}-theirs`), initRepo(`${name}-ours`)];
		const lib = join(ours.root, "Lib.ssl");
		const put = (text: string, subject: string) => (writeFileSync(join(theirs.root, "Lib.ssl"), text), theirs.runGit("add", "-A"), theirs.runGit("commit", "-q", "-m", subject));
		put("one\n", "LIB-1: first");
		theirs.runGit("tag", "v1");
		put("two\n", "LIB-2: second");
		ours.runGit("remote", "add", "origin", theirs.root);
		ours.runGit("fetch", "-q", "origin");
		ours.runGit("checkout", "-q", "-B", "main", "--track", "origin/main");
		const backend = createBackend(makeHost(), [ours.root]);
		await backend.ready;
		const lock = (readOnly: boolean) => backend.api.setWorkspaceFolderOptions(ours.root, { readOnly });
		await lock(true);
		const at = (repo: typeof ours) => repo.runGit("rev-parse", "HEAD").trim();
		return { theirs, ours, lib, put, backend, lock, at };
	};

	test("[REQ-12] a locked folder that git is set up to merge in at each pull is moved on all the same, with no commit of its own", async () => {
		const { theirs, ours, put, backend, lock, at } = await followed("lock-merges");
		ours.runGit("config", "pull.ff", "false");
		try {
			put("three\n", "LIB-3: third");
			expect(await backend.api.gitRemote("pull", { locked: true }, ours.root)).toMatchObject({ ok: true, message: "Pulled 1 commit from origin/main." });
			expect(at(ours)).toBe(at(theirs));
			// Open for writing, it is as git is set up here.
			await lock(false);
			put("four\n", "LIB-4: fourth");
			expect((await backend.api.gitRemote("pull", {}, ours.root)).ok).toBe(true);
			expect(ours.runGit("rev-list", "--parents", "-1", "HEAD").trim().split(" ").slice(2)).toEqual([at(theirs)]);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-12][ERR-06] changes in the way of a pull or a switch in a locked folder are left there, and it is said to unlock it first", async () => {
		const { theirs, ours, lib, put, backend, lock, at } = await followed("lock-changed");
		const first = theirs.runGit("rev-parse", "v1").trim();
		ours.runGit("branch", "old", first);
		const was = at(ours);
		put("three\n", "LIB-3: third");
		writeFileSync(lib, "two\nmine\n");
		const { api } = backend;
		const steps = (locked: boolean) => [
			() => api.gitRemote("pull", locked ? { locked } : {}, ours.root),
			() => api.gitCheckoutAt("refs/tags/v1", ours.root, locked),
			() => api.gitCheckout("old", ours.root, undefined, locked),
		];
		const said = async (locked: boolean) => {
			const words: string[] = [];
			for (const step of steps(locked)) {
				const { ok, message } = await step();
				expect([ok, readFileSync(lib, "utf8"), at(ours), ours.runGit("branch", "--show-current").trim()]).toEqual([false, "two\nmine\n", was, "main"]);
				words.push(message);
			}
			return words;
		};
		try {
			const [pull, ...switches] = await said(true);
			expect(pull).toBe("Could not pull. Lib.ssl has changes that are not committed. Unlock the folder first, commit or stash them, then pull again.");
			expect(switches).toEqual(Array(2).fill("Could not switch. Lib.ssl has changes that are not committed. Unlock the folder first, commit or stash them, then switch again."));
			// What git says of anything else stays as it is, also where the folder is locked.
			expect((await api.gitCheckout("none", ours.root, undefined, true)).message).toBe('Local branch "none" was not found.');
			await lock(false);
			const [open, ...others] = await said(false);
			expect(open).toBe("Could not pull. Lib.ssl has changes that are not committed. Commit or stash them, then pull again.");
			expect(others).toEqual(Array(2).fill("Could not switch. Lib.ssl has changes that are not committed. Commit or stash them, then switch again."));
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-31][REQ-32] a commit whose subject reads like git's own words does not change what is said of a conflict", async () => {
		const { ours, lib, backend, lock } = await followed("lock-subject");
		const { api } = backend;
		const commit = (text: string, message: string) => (writeFileSync(lib, text), ours.runGit("commit", "-qam", message), ours.runGit("rev-parse", "HEAD").trim());
		try {
			await lock(false);
			ours.runGit("switch", "-qc", "side");
			const subject = "Rain data would be overwritten by an import";
			const theirs = commit("side\n", subject);
			ours.runGit("switch", "-q", "main");
			const mine = commit("mine\n", subject);
			const [picked, undone] = [await api.gitCherryPick(theirs, ours.root), (ours.runGit("cherry-pick", "--abort"), commit("later\n", "Later"), await api.gitRevert(mine, ours.root))];
			expect([picked, undone].map(({ ok, conflict, message }) => [ok, conflict, message.replace(/^(What )?[0-9a-f]{7,} /, "$1")])).toEqual([
				[false, true, `"${subject}" is not yet brought over to main: Lib.ssl is in conflict. Settle it, then commit.`],
				[false, true, `What "${subject}" did is not yet taken back: Lib.ssl is in conflict. Settle it, then commit.`],
			]);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	/** Files as they are in a folder, without a commit. */
	const have = (at: { root: string }, more: Record<string, string>) => {
		for (const [name, text] of Object.entries(more)) mkdirSync(dirname(join(at.root, name)), { recursive: true }), writeFileSync(join(at.root, name), text);
	};

	test("[REQ-12][ERR-06] each file in the way of a pull or a switch is named, one that is not in git yet as that", async () => {
		const { theirs, ours, put, backend, lock } = await followed("lock-named");
		const { api } = backend;
		// The next version has two more scripts, one of them in a folder, and the one after it another two.
		have(theirs, { "Rain.ssl": "one\n", "Wells/Depth.ssl": "one\n" });
		put("three\n", "LIB-3: third");
		theirs.runGit("tag", "v3");
		have(theirs, { "Rain.ssl": "two\n", "Wells/Depth.ssl": "two\n", "Snow Depth.ssl": "one\n", "Ice.ssl": "one\n" });
		put("four\n", "LIB-4: fourth");
		theirs.runGit("tag", "v4");
		ours.runGit("fetch", "-q", "--tags", "origin");
		ours.runGit("merge", "-q", "--ff-only", "v3");
		const switched = async () => (await api.gitCheckoutAt("refs/tags/v4", ours.root, true)).message;
		const pulled = async (locked = true) => (await api.gitRemote("pull", locked ? { locked } : {}, ours.root)).message;
		try {
			const [first, wells] = [{ "Rain.ssl": "mine\n" }, { "Wells/Depth.ssl": "mine\n" }];
			have(ours, { ...first, ...wells });
			expect([await switched(), await pulled()]).toEqual(["switch", "pull"].map((step) => `Could not ${step}. Rain.ssl and Wells/Depth.ssl have changes that are not committed. Unlock the folder first, commit or stash them, then ${step} again.`));
			// One that is new here, beside a changed one, and then by itself.
			have(ours, { "Snow Depth.ssl": "mine\n" });
			ours.runGit("checkout", "-q", "--", "Wells");
			expect([await switched(), await pulled()]).toEqual(["switch", "pull"].map((step) => `Could not ${step}. Rain.ssl has changes that are not committed, and Snow Depth.ssl is here already and not in git. Unlock the folder first, commit or stash the changes, move away what is not in git, then ${step} again.`));
			ours.runGit("checkout", "-q", "--", ".");
			expect([await switched(), await pulled()]).toEqual(["switch", "pull"].map((step) => `Could not ${step}. Snow Depth.ssl is here already and not in git. Unlock the folder first, move it away, then ${step} again.`));
			await lock(false);
			have(ours, { "Ice.ssl": "mine\n" });
			expect(await pulled(false)).toBe("Could not pull. Ice.ssl and Snow Depth.ssl are here already and not in git. Move them away, then pull again.");
			have(ours, first);
			expect(["Rain.ssl", "Snow Depth.ssl", "Lib.ssl"].map((name) => readFileSync(join(ours.root, name), "utf8"))).toEqual(["mine\n", "mine\n", "three\n"]);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-12][ERR-06] a pull that git refuses for any change, without a name, says that there are changes", async () => {
		const { theirs, ours, put, backend, lock } = await followed("any-change");
		const pulled = async () => (await backend.api.gitRemote("pull", {}, ours.root)).message;
		const refused = "Could not pull. There are changes here that are not committed. Commit or stash them, then pull again.";
		await lock(false);
		have(theirs, { "Rain.ssl": "two\n" });
		put("three\n", "LIB-3: third");
		// In git here, and not what the pull brings.
		have(ours, { "Depth.ssl": "one\n" });
		ours.runGit("add", "-A");
		ours.runGit("commit", "-q", "-m", "LIB-4: ours");
		try {
			// Set to put its own commits after theirs, git refuses for any change, and names none.
			ours.runGit("config", "pull.rebase", "true");
			have(ours, { "Depth.ssl": "mine\n" });
			expect(await pulled()).toBe(refused);
			ours.runGit("add", "Depth.ssl");
			expect(await pulled()).toBe(refused);
			// A pull that would make a merge commit stops at anything that is staged.
			ours.runGit("config", "pull.rebase", "false");
			expect(await pulled()).toBe(refused);
			expect([readFileSync(join(ours.root, "Depth.ssl"), "utf8"), existsSync(join(ours.root, "Rain.ssl"))]).toEqual(["mine\n", false]);
			ours.runGit("commit", "-q", "-m", "LIB-5: ours");
			expect(await pulled()).toBe("Pulled 1 commit from origin/main.");
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-12][ERR-06] of more files in the way of a pull than git has room to name, it is not said how many", async () => {
		const { theirs, ours, put, backend, lock } = await followed("many-named");
		await lock(false);
		const pages = Object.fromEntries(Array.from({ length: 150 }, (_, n) => [`Pages/A page of the handbook ${n + 100}.md`, "theirs\n"]));
		have(theirs, pages);
		put("three\n", "LIB-3: pages");
		have(ours, pages);
		try {
			expect((await backend.api.gitRemote("pull", {}, ours.root)).message).toBe("Could not pull. Pages/A page of the handbook 100.md, Pages/A page of the handbook 101.md and many more files are here already and not in git. Move them away, then pull again.");
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-08][REQ-09][REQ-10][REQ-20][CTR-09][ERR-05][ERR-06] branches, blame (valid/past-EOF/untracked), read-only Git APIs, binary refusal & read-only RPC lock", async () => {
		const { root, runGit } = initRepo("apis-and-ro");
		const f = join(root, "calc.ssl");
		const bin = join(root, "blob.bin");
		writeFileSync(f, "line1\nline2\n");
		writeFileSync(bin, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]));
		runGit("add", "-A");
		runGit("commit", "-m", "DEMO-42: initial");
		runGit("tag", "v1.0");
		runGit("branch", "feature/demo");
		writeFileSync(f, "line1\nline2-edited\n");
		runGit("add", "calc.ssl");
		runGit("commit", "-m", "DEMO-42: update line2");
		const untracked = join(root, "untracked.ssl");
		writeFileSync(untracked, "new\n");

		const backend = createBackend(makeHost(), [root]);
		await backend.ready;
		await backend.api.setWorkspaceFolderOptions(root, { readOnly: true });
		try {
			// Read-only RPCs succeed even when folder is read-only
			const head = await backend.api.gitHeadSha(root);
			expect(head).toMatch(/^[0-9a-f]{40}$/);
			const tags = await backend.api.gitTags(root);
			expect(tags.map((t) => t.name)).toContain("v1.0");
			const log = await backend.api.gitLog(f, 5);
			expect(log.length).toBe(2);
			const shown = await backend.api.gitShow(f, log[1]!.sha);
			expect(shown).toBe("line1\nline2\n");
			// ERR-05: invalid SHA & binary file return null cleanly
			expect(await backend.api.gitShow(f, "not-a-sha")).toBeNull();
			expect(await backend.api.gitShow(bin, head!)).toBeNull();
			const range = await backend.api.gitRangeLog(log[1]!.sha, head!, 50, root);
			expect(range.length).toBe(1);
			expect(range[0]!.subject).toBe("DEMO-42: update line2");
			const branches = await backend.api.gitBranches(root);
			expect(branches?.branches.map((b) => b.name)).toContain("feature/demo");
			// REQ-10: blame valid line, past-EOF line -> null, untracked -> null
			const blame2 = await backend.api.gitBlameLine(f, 2);
			expect(blame2?.summary).toBe("DEMO-42: update line2");
			expect(blame2?.ticket).toBe("DEMO-42");
			expect(await backend.api.gitBlameLine(f, 999)).toBeNull();
			expect(await backend.api.gitBlameLine(untracked, 1)).toBeNull();
			// Stash list works on read-only repo
			const stashList = await backend.api.gitStash("list", undefined, root);
			expect(stashList.ok).toBe(true);

			// ERR-06: every mutating Git RPC fails closed on read-only repo
			await expect(backend.api.gitStage([f])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitUnstage([f])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitDiscard(f)).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitCommit("nope", root)).rejects.toThrow(/read-only/i);
			expect((await backend.api.gitCheckoutAt("refs/tags/v1.0", root)).message).toMatch(/read-only/i);
			const roCheckout = await backend.api.gitCheckout("feature/demo", root);
			expect(roCheckout.ok).toBe(false);
			expect(roCheckout.message).toMatch(/read-only/i);
			for (const [action, arg] of [["push", "nope"], ["apply", "stash@{0}"], ["pop", "stash@{0}"]] as const) {
				const res = await backend.api.gitStash(action, arg, root);
				expect(res.ok).toBe(false);
				expect(res.message).toMatch(/read-only/i);
			}
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[CTR-01][CTR-02][CTR-05][CTR-11][ERR-07][ERR-10] ADR 0022 never-forced contract, path/stash validators, dispose() kills active spawn, public hygiene", async () => {
		// CTR-01: Behavioral gitEnv() + static ADR 0022 check on src/bun/git.ts
		const env = gitEnv({ LC_ALL: "de_DE.UTF-8", LANGUAGE: "de", PATH: "/usr/bin" });
		expect(env.GIT_TERMINAL_PROMPT).toBe("0");
		expect(env.LC_MESSAGES).toBe("C");
		expect(env.LC_ALL).toBeUndefined();
		expect(env.LANGUAGE).toBeUndefined();
		expect(env.LC_CTYPE).toBe("de_DE.UTF-8");
		const gitSrc = readRepo("src/bun/git.ts");
		expect(gitSrc).not.toMatch(/shell\s*:\s*true/);
		// A cherry-pick makes a new commit and rewrites none (ADR 0091).
		for (const forbidden of [/"--force/, /"-f"/, /"\+refs/, /"--mirror"/, /"--delete"/, /"clone"/, /"rebase"/, /"--hard"/, /"clean"/]) {
			expect(gitSrc).not.toMatch(forbidden);
		}

		// CTR-02 / ERR-07: isSafeRepoPath allows POSIX literal backslash filenames while rejecting traversal/drive/root/NUL
		expect(isSafeRepoPath("src/a.ssl")).toBe(true);
		expect(isSafeRepoPath("odd\\name.ssl")).toBe(true);
		expect(isSafeRepoPath("")).toBe(false);
		expect(isSafeRepoPath("/etc/passwd")).toBe(false);
		expect(isSafeRepoPath("\\windows\\file")).toBe(false);
		expect(isSafeRepoPath("C:foo.ssl")).toBe(false);
		expect(isSafeRepoPath("C:/foo.ssl")).toBe(false);
		expect(isSafeRepoPath("../escape.ssl")).toBe(false);
		expect(isSafeRepoPath("a\\..\\b.ssl")).toBe(false);
		expect(isSafeRepoPath("a\x00b.ssl")).toBe(false);

		// CTR-05 / ERR-10: dispose() kills active child and rejects new spawns
		const { root } = initRepo("dispose-test");
		const git = new Git(root);
		git.dispose();
		await expect(git.commit("after dispose")).rejects.toThrow(/disposed/i);

		// CTR-11: Public repository hygiene on spec & touched git/review source files
		const checkFiles = [
			"docs/features/source-control-and-review.md",
			"src/bun/git.ts",
			"src/shared/gitStatus.ts",
			"src/view/git.ts",
			"src/view/panels/Git.tsx",
			"src/view/panels/gitTree.ts",
			"src/view/editor/Review.tsx",
			"src/view/editor/reviewFlow.ts",
			"src/view/editor/gitMarks.ts",
		];
		for (const rel of checkFiles) {
			const text = readRepo(rel);
			expect(text).not.toMatch(/\bBAL[-_]\d+\b/);
			expect(text).not.toContain("service.json");
		}
	}, 30_000);

	test.skipIf(!hasGit)("[ERR-06][REQ-19][CTR-03] Cycle 2 D1: shared-repo + nested Read-Only folder locks gitRepos and blocks every mutating Git RPC on all sibling roots", async () => {
		const { root: mono, runGit } = initRepo("c2-d1-shared-nested-ro");
		const pkgA = join(mono, "pkgA");
		const pkgB = join(mono, "pkgB");
		const locked = join(pkgB, "locked");
		mkdirSync(pkgA, { recursive: true });
		mkdirSync(pkgB, { recursive: true });
		writeFileSync(join(pkgA, "a.ssl"), ":RETURN 1;\n");
		writeFileSync(join(pkgB, "b.ssl"), ":RETURN 2;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "initial mono");
		runGit("branch", "feat/other");

		// Give locked its OWN nested .git repository so its repoTop !== mono!
		mkdirSync(locked, { recursive: true });
		const runLocked = (...args: string[]) => {
			const res = Bun.spawnSync(["git", "-C", locked, ...args], { env: { ...process.env, ...gitIdentity } });
			if (res.exitCode !== 0) throw new Error(`git locked ${args.join(" ")}: ${res.stderr.toString()}`);
			return res.stdout.toString();
		};
		runLocked("init", "-q");
		runLocked("symbolic-ref", "HEAD", "refs/heads/main");
		writeFileSync(join(locked, "lock.ssl"), ":RETURN 0;\n");
		runLocked("add", "-A");
		runLocked("commit", "-m", "locked init");

		// Unrelated writable repo in the same workspace must remain writable!
		const { root: otherRepo, runGit: runOther } = initRepo("c2-d1-unrelated-rw");
		writeFileSync(join(otherRepo, "free.ssl"), ":RETURN 9;\n");
		runOther("add", "-A");
		runOther("commit", "-m", "other init");

		// Stage a change in pkgA so commit would succeed if not blocked
		writeFileSync(join(pkgA, "a.ssl"), ":RETURN 10;\n");
		runGit("add", "pkgA/a.ssl");
		writeFileSync(join(pkgB, "b.ssl"), ":RETURN 20;\n");

		const backend = createBackend(makeHost(), [pkgA, pkgB, locked, otherRepo]);
		await backend.ready;
		try {
			await backend.api.setWorkspaceFolderOptions(locked, { readOnly: true });
			const repos = await backend.api.gitRepos();
			const merged = repos.find((r) => r.root === pkgA || r.folderRoots?.includes(pkgA))!;
			const unrelated = repos.find((r) => r.root === otherRepo)!;
			expect(merged).toBeDefined();
			expect(merged.folderRoots).toContain(pkgA);
			expect(merged.folderRoots).toContain(pkgB);
			expect(merged.readOnly).toBe(true);
			expect(unrelated.readOnly).toBe(false);

			// Every mutating Git RPC on BOTH pkgA and pkgB must fail closed with read-only!
			for (const targetRoot of [pkgA, pkgB]) {
				await expect(backend.api.gitCommit("blocked commit", targetRoot)).rejects.toThrow(/read-only/i);
				const checkoutRes = await backend.api.gitCheckout("feat/other", targetRoot);
				expect(checkoutRes.ok).toBe(false);
				expect(checkoutRes.message).toMatch(/read-only/i);
				for (const action of ["push", "apply", "pop"] as const) {
					const stashRes = await backend.api.gitStash(action, action === "push" ? "wip" : "stash@{0}", targetRoot);
					expect(stashRes.ok).toBe(false);
					expect(stashRes.message).toMatch(/read-only/i);
				}
			}
			await expect(backend.api.gitStage([join(pkgA, "a.ssl")])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitStage([join(pkgB, "b.ssl")])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitUnstage([join(pkgA, "a.ssl")])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitDiscard(join(pkgB, "b.ssl"))).rejects.toThrow(/read-only/i);

			// Unrelated writable repo is unaffected and still allows staging + committing.
			writeFileSync(join(otherRepo, "free.ssl"), ":RETURN 99;\n");
			await backend.api.gitStage([join(otherRepo, "free.ssl")]);
			const committed = await backend.api.gitCommit("Unrelated commit", otherRepo);
			expect(committed).toBeTruthy();
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-12][CTR-04] Cycle 2 D6: Git.commitFile follows renames on --no-ff merge commits (-m -M --first-parent) and recentLog detects merge renames", async () => {
		const { root, runGit } = initRepo("c2-d6-merge-rename");
		mkdirSync(join(root, "src"), { recursive: true });
		writeFileSync(join(root, "src", "oldname.ssl"), ":PROCEDURE Calc;\n:RETURN 1;\n:ENDPROC;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Base commit");

		runGit("checkout", "-b", "feat/rename-merge");
		runGit("mv", "src/oldname.ssl", "src/newname.ssl");
		writeFileSync(join(root, "src", "newname.ssl"), ":PROCEDURE Calc;\n:RETURN 2;\n:ENDPROC;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Rename oldname to newname");

		runGit("checkout", "main");
		writeFileSync(join(root, "src", "other.ssl"), ":RETURN 0;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "Main work");
		runGit("merge", "--no-ff", "feat/rename-merge", "-m", "Merge feat/rename-merge");
		const mergeSha = runGit("rev-parse", "HEAD").trim();

		const git = new Git(root);
		try {
			const diff = await git.commitFile(join(root, "src", "newname.ssl"), mergeSha, "src/newname.ssl");
			expect(diff.before).toBe(":PROCEDURE Calc;\n:RETURN 1;\n:ENDPROC;\n");
			expect(diff.after).toBe(":PROCEDURE Calc;\n:RETURN 2;\n:ENDPROC;\n");

			const log = await git.recentLog(5);
			const mergeEntry = log[0]!;
			expect(mergeEntry.sha).toBe(mergeSha);
			const renamedEntry = mergeEntry.files.find((f) => f.path === "src/newname.ssl");
			expect(renamedEntry).toBeDefined();
			expect(renamedEntry!.status.startsWith("R")).toBe(true);
		} finally {
			git.dispose();
		}
	}, 30_000);

	test("[ERR-02][ERR-10][CTR-05] Cycle 2 D7: active Git spawn timeout & dispose() kill child cleanly, unjam FIFO queue, and build Windows taskkill /T /F command", async () => {
		// Verify Windows tree-kill command helper on all OSes
		const gitMod = await import("../src/bun/git");
		const gitTreeKillCommand = (gitMod as any).gitTreeKillCommand as (pid: number | undefined, platform?: string) => string[] | null;
		expect(typeof gitTreeKillCommand).toBe("function");
		expect(gitTreeKillCommand(4242, "win32")).toEqual(["taskkill", "/T", "/F", "/PID", "4242"]);
		expect(gitTreeKillCommand(4242, "linux")).toBeNull();
		expect(gitTreeKillCommand(4242, "darwin")).toBeNull();
		expect(gitTreeKillCommand(undefined, "win32")).toBeNull();

		// Real hanging pre-commit hook: verify timeout kills active spawn and leaves FIFO queue usable
		const { root, runGit } = initRepo("c2-d7-hang-hook");
		const f = join(root, "a.ssl");
		writeFileSync(f, "v0\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		const hook = join(root, ".git", "hooks", "pre-commit");
		// Hook traps SIGTERM on POSIX to verify SIGKILL escalation (and sleeps 15s)
		const [begun, slept] = [join(root, ".git", "begun"), join(root, ".git", "slept")];
		writeFileSync(hook, "#!/bin/sh\ntrap '' TERM\n: > .git/begun\nsleep 15\n: > .git/slept\nexit 0\n");
		if (process.platform !== "win32") chmodSync(hook, 0o755);

		// 1. Active spawn killed by timeout, then next queued command (status) succeeds cleanly
		writeFileSync(f, "v1\n");
		runGit("add", "a.ssl");
		const slowGit = new Git(root, 350);
		try {
			const started = spyOn(Bun, "spawn");
			const commitPromise = slowGit.commit("Hang on hook");
			const statusPromise = slowGit.status();
			await expect(commitPromise).rejects.toThrow(/timed out/i);
			// The commit that hung is not left running, with the lock on the index.
			const hung = started.mock.calls.findIndex(([command]) => (command as unknown as string[]).includes("commit"));
			const { signalCode, exitCode } = started.mock.results[hung]!.value as Bun.Subprocess;
			started.mockRestore();
			expect(signalCode ?? exitCode).not.toBeNull();
			const st = await statusPromise;
			expect(st).not.toBeNull();
			expect(st!.branch).toBe("main");
		} finally {
			slowGit.dispose();
		}

		// 2. Active spawn killed immediately by dispose(), rejecting follow-up spawns
		const dispGit = new Git(root, 30_000);
		rmSync(begun, { force: true });
		const programs = spyOn(Bun, "spawn");
		const activeCommit = dispGit.commit("Kill via dispose");
		// Not before git and its hook run.
		while (!existsSync(begun)) await Bun.sleep(5);
		dispGit.dispose();
		await expect(activeCommit).rejects.toThrow();
		// git itself is not left running, with its lock on the index: it ended while its hook still slept.
		const left = programs.mock.calls.findIndex(([command]) => (command as unknown as string[]).includes("commit"));
		const { exited } = programs.mock.results[left]!.value as Bun.Subprocess;
		programs.mockRestore();
		await exited;
		expect(existsSync(slept)).toBe(false);
		await expect(dispGit.status()).rejects.toThrow(/disposed/i);
	}, 30_000);
});

// =============================================================================
// 3. Pairwise Knob Covering Matrix (pairwise.py, 12 rows, 109/109 pairs)
// =============================================================================
const PAIRWISE_CASES = [
	{ viewMode: "list", graphOpen: "false", codeLayout: "inline", mdLayout: "inline", csvLayout: "inline", onlyChanged: "true", commitScope: "active" },
	{ viewMode: "tree", graphOpen: "true", codeLayout: "split", mdLayout: "split", csvLayout: "table", onlyChanged: "false", commitScope: "file" },
	{ viewMode: "list", graphOpen: "true", codeLayout: "inline", mdLayout: "rendered", csvLayout: "split", onlyChanged: "false", commitScope: "active" },
	{ viewMode: "tree", graphOpen: "false", codeLayout: "split", mdLayout: "rendered", csvLayout: "split", onlyChanged: "true", commitScope: "file" },
	{ viewMode: "list", graphOpen: "true", codeLayout: "split", mdLayout: "split", csvLayout: "inline", onlyChanged: "true", commitScope: "file" },
	{ viewMode: "tree", graphOpen: "false", codeLayout: "inline", mdLayout: "inline", csvLayout: "table", onlyChanged: "false", commitScope: "active" },
	{ viewMode: "list", graphOpen: "false", codeLayout: "split", mdLayout: "split", csvLayout: "split", onlyChanged: "false", commitScope: "active" },
	{ viewMode: "tree", graphOpen: "true", codeLayout: "inline", mdLayout: "inline", csvLayout: "split", onlyChanged: "true", commitScope: "file" },
	{ viewMode: "list", graphOpen: "true", codeLayout: "split", mdLayout: "rendered", csvLayout: "table", onlyChanged: "true", commitScope: "file" },
	{ viewMode: "tree", graphOpen: "false", codeLayout: "split", mdLayout: "rendered", csvLayout: "inline", onlyChanged: "false", commitScope: "active" },
	{ viewMode: "list", graphOpen: "false", codeLayout: "inline", mdLayout: "split", csvLayout: "inline", onlyChanged: "true", commitScope: "file" },
	{ viewMode: "list", graphOpen: "true", codeLayout: "split", mdLayout: "inline", csvLayout: "table", onlyChanged: "false", commitScope: "active" },
] as const;

describe("Pairwise knob covering matrix (pairwise.py, 12 rows, 109/109 pairs)", () => {
	const sampleFiles = [
		{ file: { path: "/ws/src/deep/a.ssl", staged: null, unstaged: "modified" as const }, relPath: "src/deep/a.ssl" },
		{ file: { path: "/ws/src/deep/b.ssl", staged: null, unstaged: "untracked" as const }, relPath: "src/deep/b.ssl" },
		{ file: { path: "/ws/root.ssl", staged: null, unstaged: "deleted" as const }, relPath: "root.ssl" },
	];
	const sampleMdBefore = "# Spec\n\nSame paragraph.\n\nOld text here.\n";
	const sampleMdAfter = "# Spec\n\nSame paragraph.\n\nNew text here.\n";
	const sampleCsvBefore = "id,val\n1,same\n2,old\n";
	const sampleCsvAfter = "id,val\n1,same\n2,new\n3,added\n";

	for (const [idx, row] of PAIRWISE_CASES.entries()) {
		test(`[KNOB-01][KNOB-02][KNOB-03][KNOB-04][KNOB-05][KNOB-06][KNOB-07][REQ-11][REQ-13][REQ-15] pairwise row #${idx + 1} (${row.viewMode}/graph=${row.graphOpen}/${row.codeLayout}/${row.mdLayout}/${row.csvLayout}/only=${row.onlyChanged}/${row.commitScope})`, () => {
			// KNOB-01: real stored viewMode parser + list vs compacted tree
			const mode = parseStoredViewMode(row.viewMode);
			expect(mode).toBe(row.viewMode);
			expect(parseStoredViewMode("invalid")).toBe("list");
			if (mode === "tree") {
				const tree = buildGitFileTree(sampleFiles, "changes");
				expect(tree[0]!.kind).toBe("folder");
				expect(tree[0]!.name).toBe("src/deep");
				expect(tree[1]!.kind).toBe("file");
			}

			// KNOB-02: real stored graphOpen parser (defaults true, false only on "false")
			expect(parseStoredGraphOpen(row.graphOpen)).toBe(row.graphOpen === "true");
			expect(parseStoredGraphOpen(null)).toBe(true);

			// KNOB-03/04/05: per-format Review layout persistence keys & validation + invalid fallback
			expect(reviewLayoutKey("code")).toBe("review.layout");
			expect(reviewLayoutKey("markdown")).toBe("review.layout.markdown");
			expect(reviewLayoutKey("csv")).toBe("review.layout.csv");
			expect(initialReviewLayout("code", row.codeLayout)).toBe(row.codeLayout);
			expect(initialReviewLayout("markdown", row.mdLayout)).toBe(row.mdLayout);
			expect(initialReviewLayout("csv", row.csvLayout)).toBe(row.csvLayout);
			expect(initialReviewLayout("code", "table")).toBe("split");
			expect(initialReviewLayout("markdown", "table")).toBe("rendered");
			expect(initialReviewLayout("csv", "rendered")).toBe("table");

			// KNOB-06: real filterDiffRows production helper across Markdown & CSV diffs
			const only = row.onlyChanged === "true";
			const md = diffMarkdownBlocks(sampleMdBefore, sampleMdAfter);
			const visibleMd = filterDiffRows(md.rows, only);
			expect(visibleMd.length).toBeGreaterThan(0);
			if (only) expect(visibleMd.every((r) => r.kind !== "same")).toBe(true);
			else expect(visibleMd.some((r) => r.kind === "same")).toBe(true);

			const csv = diffCsvTables(sampleCsvBefore, sampleCsvAfter);
			const visibleCsv = filterDiffRows(csv.rows, only);
			expect(csv.stats.added + csv.stats.removed + csv.stats.modified).toBe(2);
			expect(visibleCsv.length).toBe(only ? 2 : 3);

			// KNOB-07: real resolveTicketCommitKey production helper (with single-side fallback)
			expect(resolveTicketCommitKey(row.commitScope, "TKT-10", "TKT-20")).toBe(row.commitScope === "file" ? "TKT-20" : "TKT-10");
			expect(resolveTicketCommitKey(row.commitScope, "TKT-10", "")).toBe("TKT-10");
			expect(resolveTicketCommitKey(row.commitScope, "", "TKT-20")).toBe("TKT-20");

			// D3 helper: countDiskLines matches git blame line count
			expect(countDiskLines("")).toBe(0);
			expect(countDiskLines("a\nb\n")).toBe(2);
			expect(countDiskLines("a\nb\n\n")).toBe(3);
			expect(countDiskLines("a\r\nb\r\n")).toBe(2);
		});
	}

	test("[REQ-11][REQ-12][REQ-13][REQ-17][STATE-10] shared helpers: decorations, relative ages, subject metrics, ticket mismatch, draft message, changelog & lineDiff", () => {
		expect(parseGitDecorations("HEAD -> refs/heads/main, tag: refs/tags/v2.0, refs/remotes/origin/HEAD, refs/remotes/origin/main")).toEqual([
			{ kind: "head", label: "main" },
			{ kind: "tag", label: "v2.0" },
			{ kind: "remote", label: "origin/main" },
		]);
		const now = 1_700_000_000_000;
		expect(formatRelativeCommitTime(now - 30_000, now)).toBe("now");
		expect(formatRelativeCommitTime(now - 5 * 60_000, now)).toBe("5m");
		expect(formatRelativeCommitTime(now - 3 * 3_600_000, now)).toBe("3h");
		// Seconds ahead are another clock; a day ahead is a date, and not "now".
		expect(formatRelativeCommitTime(now + 20_000, now)).toBe("now");
		expect(formatRelativeCommitTime(now + 30 * 86_400_000, now)).toMatch(/\d/);
		expect(formatRelativeCommitTime(now + 5 * 60_000, now)).toBe(formatRelativeCommitTime(now - 9 * 86_400_000, now).replace(/\d+(?=\D*$)/, String(new Date(now + 5 * 60_000).getDate())));
		expect(commitSubjectMetrics("a".repeat(50)).level).toBe("ok");
		expect(commitSubjectMetrics("a".repeat(51)).level).toBe("warn");
		expect(commitSubjectMetrics("a".repeat(73)).level).toBe("over");
		expect(detectBranchTicketMismatch("feat/DEMO-99-work", "DEMO-12")).toEqual({
			branchTicket: "DEMO-99",
			activeTicket: "DEMO-12",
		});
		const draft = draftCommitMessage({
			staged: [{ path: "/ws/src/Calc.ssl", staged: "modified" }],
			ticketKey: "DEMO-12",
			ticketTitle: "Fix tax rounding",
		});
		expect(draft).toContain("DEMO-12:");
		const logMd = formatTicketChangelog(
			"DEMO-12",
			[{ sha: "1234567890abcdef", shortSha: "1234567", author: "Dev", time: now, subject: "DEMO-12: fix", files: [{ status: "M", path: "Calc.ssl" }] }],
			{ title: "Fix tax rounding" },
		);
		expect(logMd).toContain("1234567");
		// STATE-10: lineDiff alignment & lineChanges gutter markers
		const marks = lineChanges(["a", "b", "c"], ["a", "B", "c", "d"]);
		expect(marks.some((m) => m.kind === "modified" && m.line === 2)).toBe(true);
		expect(marks.some((m) => m.kind === "added" && m.line === 4)).toBe(true);
		const ops = alignLines(["x", "y"], ["x", "z", "y"]);
		expect(ops).not.toBeNull();
		expect([...ops!].includes(LINE_CAME)).toBe(true);
	});
});

// =============================================================================
// 4. Deterministic Seeded State Machines (Real Git + ReviewFlow FSM)
// =============================================================================
describe("Deterministic seeded state machines", () => {
	test.skipIf(!hasGit)("[STATE-01][STATE-05][STATE-07][STATE-08][CTR-05] real-Git seeded state machine preserves working/staged/head/stash invariants across 35 steps", async () => {
		const SEED = 20261203;
		const rand = createPrng(SEED);
		const { root, runGit } = initRepo("seeded-git-fsm");
		const files = ["alpha.ssl", "beta.ssl", "gamma.ssl"];
		for (const f of files) writeFileSync(join(root, f), `init-${f}\n`);
		runGit("add", "-A");
		runGit("commit", "-m", "initial commit");
		runGit("branch", "alt-branch");

		const git = new Git(root);
		let stashCount = 0;
		let commits = 1;
		let version = 1;
		const trace: string[] = [];

		try {
			for (let step = 0; step < 35; step++) {
				const r = rand();
				const file = files[Math.floor(rand() * files.length)]!;
				const full = join(root, file);
				try {
					if (r < 0.24) {
						trace.push(`#${step}:write(${file})`);
						writeFileSync(full, `v${++version}-${file}\n`);
					} else if (r < 0.42) {
						trace.push(`#${step}:stage(${file})`);
						await git.stage([full]);
					} else if (r < 0.56) {
						trace.push(`#${step}:unstage(${file})`);
						await git.unstage([full]);
					} else if (r < 0.68) {
						const st = (await git.status())!;
						const staged = stagedOf(st);
						trace.push(`#${step}:commit(staged=${staged.length})`);
						if (staged.length > 0) {
							const out = await git.commit(`Step ${step} commit`);
							expect(out).toBeTruthy();
							commits++;
							const after = (await git.status())!;
							expect(stagedOf(after).length).toBe(0);
							expect((await git.recentLog(50)).length).toBeGreaterThanOrEqual(commits);
						} else {
							// Hostile: committing with nothing staged must reject cleanly without corrupting repo
							await expect(git.commit("Nothing staged")).rejects.toThrow();
						}
					} else if (r < 0.78) {
						trace.push(`#${step}:discard(${file})`);
						await git.discard(full);
					} else if (r < 0.88) {
						const st = (await git.status())!;
						if (st.files.length > 0) {
							trace.push(`#${step}:stash-push`);
							const res = await git.stash("push", `step-${step}`);
							expect(res.ok).toBe(true);
							stashCount++;
						} else if (stashCount > 0) {
							trace.push(`#${step}:stash-pop`);
							const res = await git.stash("pop", "stash@{0}");
							if (res.ok) stashCount--;
						} else {
							trace.push(`#${step}:stash-list-empty`);
							const res = await git.stash("list");
							expect(res.ok).toBe(true);
							expect(res.entries?.length ?? 0).toBe(0);
						}
					} else {
						// Hostile / invalid operations must fail cleanly without jamming the FIFO queue
						trace.push(`#${step}:hostile`);
						expect((await git.stash("apply", "--index")).ok).toBe(false);
						expect((await git.checkout("-b")).ok).toBe(false);
						expect(await git.show(full, "deadbeef", "../bad")).toBeNull();
					}

					// Universal invariants after EVERY step
					const st = (await git.status())!;
					expect(st).not.toBeNull();
					expect(st.detached).toBe(false);
					expect(await git.headSha()).toMatch(/^[0-9a-f]{40}$/);
					const listRes = await git.stash("list");
					expect(listRes.ok).toBe(true);
					expect(listRes.entries?.length ?? 0).toBe(stashCount);
				} catch (err) {
					throw new Error(`Real-Git FSM failed (seed=${SEED}, step=${step}, trace=${trace.slice(-6).join(" -> ")}): ${err}`);
				}
			}
		} finally {
			git.dispose();
		}
		// Some 200 real git processes: 11 seconds on Windows with nothing else to do. The limit is there for one that hangs.
	}, 120_000);

	test("[REQ-16][CTR-08][STATE-09][ERR-09] reviewFlow seeded state machine preserves single-slot, edit-loss guard & accept-failure retention across 45 steps", async () => {
		const SEED = 20261204;
		const rand = createPrng(SEED);
		type MockRev = { id: number; title: string; compare?: boolean; replaceable?: boolean; onReject?: () => void; onAccept?: (t: string) => Promise<void> };
		const slot: { cur: MockRev | null } = { cur: null };
		let proceedReplace = true;
		let proceedLoseEdits = true;
		let prompts = 0;

		const failedMsgs: string[] = [];
		const flow = reviewFlow<any>({
			show: (r) => {
				slot.cur = r;
			},
			current: () => slot.cur,
			choose: async (question, options) => {
				prompts++;
				if (question.includes("Replace")) return proceedReplace ? options[1]! : options[0]!;
				return proceedLoseEdits ? options[1]! : options[0]!;
			},
			fail: (msg) => {
				failedMsgs.push(msg);
			},
		});

		let nextId = 1;
		let rejectCount = 0;
		for (let step = 0; step < 45; step++) {
			const r = rand();
			if (r < 0.3) {
				// Open read-only comparison
				const prevWasCompare = Boolean(slot.cur?.compare);
				const prevPrompts = prompts;
				proceedReplace = rand() < 0.5;
				const id = nextId++;
				const opened = await flow.open({ id, title: `Compare #${id}`, compare: true, replaceable: true, onReject: () => rejectCount++ });
				if (prevWasCompare || prevPrompts === prompts) {
					expect(opened).toBe(true);
					expect(slot.cur?.id).toBe(id);
				} else if (proceedReplace) {
					expect(opened).toBe(true);
					expect(slot.cur?.id).toBe(id);
				} else {
					expect(opened).toBe(false);
				}
			} else if (r < 0.55) {
				// Open actionable review
				proceedReplace = rand() < 0.6;
				const id = nextId++;
				const hadActionable = Boolean(slot.cur && !slot.cur.compare);
				const opened = await flow.open({
					id,
					title: `Actionable #${id}`,
					compare: false,
					onAccept: async () => {},
					onReject: () => rejectCount++,
				});
				if (!hadActionable || proceedReplace) {
					expect(opened).toBe(true);
					expect(slot.cur?.id).toBe(id);
				} else {
					expect(opened).toBe(false);
				}
			} else if (r < 0.72 && slot.cur && !slot.cur.compare) {
				// Accept: sometimes succeeds, sometimes throws (ERR-09 must keep review open!)
				const shouldFail = rand() < 0.5;
				const rev = slot.cur;
				rev.onAccept = shouldFail ? async () => { throw new Error("disk write refused"); } : async () => {};
				const err = await flow.accept(rev, "proposed");
				if (shouldFail) {
					expect(err).toContain("disk write refused");
					expect(slot.cur).toBe(rev);
				} else {
					expect(err).toBeNull();
					expect(slot.cur).toBeNull();
				}
			} else if (r < 0.88 && slot.cur) {
				// Reject (edited or clean) + concurrent double-reject re-entry guard
				const rev = slot.cur;
				const edited = !rev.compare && rand() < 0.5;
				proceedLoseEdits = rand() < 0.5;
				const beforePrompts = prompts;
				await Promise.all([flow.reject(rev, edited), flow.reject(rev, edited)]);
				if (edited) {
					expect(prompts - beforePrompts).toBe(1);
					if (proceedLoseEdits) expect(slot.cur).toBeNull();
					else expect(slot.cur).toBe(rev);
				} else {
					expect(slot.cur).toBeNull();
				}
			} else {
				// Force close (workspace switch)
				const had = Boolean(slot.cur);
				const beforeRej = rejectCount;
				flow.close();
				expect(slot.cur).toBeNull();
				if (had) expect(rejectCount).toBe(beforeRej + 1);
			}
		}
	});
});

// =============================================================================
// 6. Cycle 3 Adversarial QA Ratchets (C3-1, C3-2, C3-3, C3-4, C3-5, C3-9, C3-11)
// =============================================================================
describe("Cycle 3 adversarial QA ratchets (backend, security, peer sync & reviewFlow)", () => {
	test.skipIf(!hasGit)("[REQ-03][REQ-06][CTR-03][CTR-06][ERR-06] C3-1: containsOwnRepository & gitDiscard fail closed when nested-repo scan is truncated (depth, entries, unreadable dir)", async () => {
		const { root, runGit } = initRepo("c3-1-fail-closed");
		writeFileSync(join(root, "base.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		// 1. Deeply nested repo past default maxDepth (12) inside an untracked folder
		let deepDir = join(root, "deep-vendor");
		for (let i = 0; i <= NESTED_REPO_SCAN_LIMITS.maxDepth; i++) {
			deepDir = join(deepDir, `d${i}`);
		}
		mkdirSync(join(deepDir, ".git"), { recursive: true });
		writeFileSync(join(deepDir, "keep.ssl"), ":RETURN 42;\n");

		const deepParent = join(root, "deep-vendor");
		expect(scanOwnRepositories(deepParent).truncated).toBe(true);
		expect(containsOwnRepository(deepParent)).toBe(true);

		// 2. Entry-cap truncation with zero found repos still fails closed
		const wideDir = join(root, "wide-dir");
		mkdirSync(wideDir, { recursive: true });
		for (let i = 0; i < 6; i++) mkdirSync(join(wideDir, `sub-${i}`));
		expect(scanOwnRepositories(wideDir, { maxEntries: 2 })).toEqual({ repos: [], truncated: true });
		expect(containsOwnRepository(wideDir, 12, 2)).toBe(true);

		const trashed: string[] = [];
		const backend = createBackend(
			makeHost({
				trash: async (p) => {
					trashed.push(p);
				},
			}),
			root,
		);
		await backend.ready;
		try {
			await expect(backend.api.gitDiscard(deepParent)).rejects.toThrow(/nested git repositories|repository of its own/i);
			expect(trashed).toEqual([]);
			expect(existsSync(join(deepDir, ".git"))).toBe(true);

			// 3. Unreadable child directory (0o000) & readable non-searchable 0o444 dir holding a `.git` file (C3-P2-3): fail closed
			{
				const unreadableParent = join(root, "locked-vendor");
				const lockedChild = join(unreadableParent, "secret");
				mkdirSync(join(lockedChild, ".git"), { recursive: true });
				const readable = unreadable(lockedChild);
				try {
					// Windows says that a name is there without listing the folder, and so the repository is found.
					const scan = scanOwnRepositories(unreadableParent);
					expect(scan.truncated || scan.repos.includes(lockedChild)).toBe(true);
					expect(containsOwnRepository(unreadableParent)).toBe(true);
					await expect(backend.api.gitDiscard(unreadableParent)).rejects.toThrow(/nested git repositories|repository of its own/i);
					expect(trashed).toEqual([]);
				} finally {
					readable();
				}

				// A folder that can be listed and not gone into: Windows lets everyone go through a folder.
				if (!windows) {
					const parent444 = join(root, "vendor-444");
					const worktree444 = join(parent444, "sub-worktree");
					mkdirSync(worktree444, { recursive: true });
					writeFileSync(join(worktree444, ".git"), "gitdir: ../elsewhere\n");
					chmodSync(worktree444, 0o444);
					try {
						expect(scanOwnRepositories(worktree444).truncated).toBe(true);
						expect(containsOwnRepository(worktree444)).toBe(true);
						expect(scanOwnRepositories(parent444).truncated).toBe(true);
						expect(containsOwnRepository(parent444)).toBe(true);
						await expect(backend.api.gitDiscard(worktree444)).rejects.toThrow(/nested git repositories|repository of its own/i);
						await expect(backend.api.gitDiscard(parent444)).rejects.toThrow(/nested git repositories|repository of its own/i);
						expect(trashed).toEqual([]);
					} finally {
						chmodSync(worktree444, 0o755);
					}
				}
			}
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[ERR-06][CTR-03][CTR-05][CTR-06][REQ-04][REQ-05][REQ-06][REQ-07][REQ-08][REQ-09] C3-2: queued Git mutations and gitDiscard re-verify RO/closed state inside locks & reject root pathspecs", async () => {
		const { root: monoTop, runGit } = initRepo("c3-2-toctou-mono");
		const pkgA = join(monoTop, "pkgA");
		const pkgB = join(monoTop, "pkgB");
		mkdirSync(pkgA, { recursive: true });
		mkdirSync(pkgB, { recursive: true });
		const fileA = join(pkgA, "a.ssl");
		const fileB = join(pkgB, "b.ssl");
		writeFileSync(fileA, "v1\n");
		writeFileSync(fileB, "b1\n");
		runGit("add", "-A");
		runGit("commit", "-m", "initial");
		runGit("branch", "feat/other");

		const plainInitDir = join(rootTmp, "c3-2-init-dir");
		mkdirSync(plainInitDir, { recursive: true });

		const backend = createBackend(makeHost(), [pkgA, pkgB]);
		await backend.ready;
		const capture = <T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; err: Error }> =>
			p.then(
				(value) => ({ ok: true as const, value }),
				(e: any) => ({ ok: false as const, err: e instanceof Error ? e : new Error(String(e)) }),
			);
		try {
			// 1. Root pathspecs are rejected on gitStage and gitUnstage
			await expect(backend.api.gitStage([pkgA])).rejects.toThrow(/cannot stage a workspace root folder/i);
			await expect(backend.api.gitUnstage([pkgA])).rejects.toThrow(/cannot unstage a workspace root folder/i);

			// 2. Direct Git FIFO pre-spawn guard check: guard runs inside `this.last` AFTER earlier git cmd finishes, BEFORE spawning
			const directGit = new Git(pkgA);
			try {
				await directGit.status();
				writeFileSync(fileA, "v1b\n");
				let lockedInsideFifo = false;
				const firstInFifo = directGit.recentLog(25);
				const secondInFifo = capture(
					directGit.stage([fileA], () => {
						if (lockedInsideFifo) throw new Error('"pkgB" is marked read-only. Unlock the folder to stage changes.');
					}),
				);
				// Flip lock while firstInFifo is occupying `this.last` so secondInFifo's guard runs right before spawn!
				lockedInsideFifo = true;
				await firstInFifo;
				const secondRes = await secondInFifo;
				expect(secondRes.ok).toBe(false);
				if (!secondRes.ok) expect(secondRes.err.message).toMatch(/read-only/i);
				expect((await directGit.status())!.files.some((f) => f.staged)).toBe(false);
			} finally {
				directGit.dispose();
			}

			// Warm up repo discovery so `top` is cached
			await backend.api.gitStatus(pkgA);

			// 3. TOCTOU inside ws.alone for gitDiscard: hold ws.alone via write, queue gitDiscard, lock sibling pkgB RO
			writeFileSync(fileA, "v2\n");
			const writeProm = backend.api.write(fileA, "v3-saved\n");
			const discardProm = capture(backend.api.gitDiscard(fileA));
			await backend.api.setWorkspaceFolderOptions(pkgB, { readOnly: true });
			await writeProm;
			const discardRes = await discardProm;
			expect(discardRes.ok).toBe(false);
			if (!discardRes.ok) expect(discardRes.err.message).toMatch(/read-only/i);
			expect(readFileSync(fileA, "utf8")).toBe("v3-saved\n");

			// Unlock pkgB for FIFO-queued Git mutation TOCTOU checks
			await backend.api.setWorkspaceFolderOptions(pkgB, { readOnly: false });

			// 4. TOCTOU inside Git FIFO queue for gitStage, gitUnstage, gitCommit, gitCheckout, gitStash
			const blockerStatus = backend.api.gitRecentLog(25, pkgA);
			const queuedStage = capture(backend.api.gitStage([fileA]));
			const queuedCheckout = capture(backend.api.gitCheckout("feat/other", pkgA));
			const queuedStash = capture(backend.api.gitStash("push", "wip", pkgA));
			const queuedCommit = capture(backend.api.gitCommit("should fail", pkgA));
			// Let pre-checks resolve via cached repository() so mutations actually queue behind `blockerStatus` in Git's FIFO
			await Promise.resolve();
			await Promise.resolve();
			await backend.api.setWorkspaceFolderOptions(pkgB, { readOnly: true });

			await blockerStatus;
			const stageRes = await queuedStage;
			expect(stageRes.ok).toBe(false);
			if (!stageRes.ok) expect(stageRes.err.message).toMatch(/read-only/i);
			const commitRes = await queuedCommit;
			expect(commitRes.ok).toBe(false);
			if (!commitRes.ok) expect(commitRes.err.message).toMatch(/read-only/i);
			const coOut = await queuedCheckout;
			expect(coOut.ok).toBe(true);
			if (coOut.ok) {
				expect(coOut.value.ok).toBe(false);
				expect(coOut.value.message).toMatch(/read-only/i);
			}
			const stOut = await queuedStash;
			expect(stOut.ok).toBe(true);
			if (stOut.ok) {
				expect(stOut.value.ok).toBe(false);
				expect(stOut.value.message).toMatch(/read-only/i);
			}

			// Verify fileA was NOT staged and branch did NOT change
			const stAfter = (await backend.api.gitStatus(pkgA))!;
			expect(stAfter.branch).toBe("main");
			expect(stAfter.files.some((f) => f.staged)).toBe(false);

			// Stage cleanly while writable, then test queued gitUnstage TOCTOU
			await backend.api.setWorkspaceFolderOptions(pkgB, { readOnly: false });
			await backend.api.gitStage([fileA]);
			const blocker2 = backend.api.gitRecentLog(25, pkgA);
			const queuedUnstage = capture(backend.api.gitUnstage([fileA]));
			await Promise.resolve();
			await Promise.resolve();
			await backend.api.setWorkspaceFolderOptions(pkgB, { readOnly: true });
			await blocker2;
			const unstageRes = await queuedUnstage;
			expect(unstageRes.ok).toBe(false);
			if (!unstageRes.ok) expect(unstageRes.err.message).toMatch(/read-only/i);
			expect((await backend.api.gitStatus(pkgA))!.files.some((f) => f.staged === "modified")).toBe(true);

			// 5. gitInit TOCTOU when folder becomes read-only while queued
			await backend.api.addWorkspaceFolder(plainInitDir);
			const blockerInit = backend.api.gitStatus(plainInitDir);
			const queuedInit = capture(backend.api.gitInit(plainInitDir));
			await Promise.resolve();
			await Promise.resolve();
			await backend.api.setWorkspaceFolderOptions(plainInitDir, { readOnly: true });
			await blockerInit;
			const initOut = await queuedInit;
			expect(initOut.ok).toBe(true);
			if (initOut.ok) {
				expect(initOut.value.ok).toBe(false);
				expect(initOut.value.message).toMatch(/read-only/i);
			}
			expect(existsSync(join(plainInitDir, ".git"))).toBe(false);

			// 5b. C3-P2-4: symlinked-subdir sibling outside lexical repo tree added RO live while mutation is queued in FIFO
			{
				await backend.api.removeWorkspaceFolder(pkgB);
				await backend.api.gitUnstage([fileA]);
				const outsideDir = join(rootTmp, "c3-p2-4-outside");
				mkdirSync(outsideDir, { recursive: true });
				const linkPkgB = join(outsideDir, "link-pkgB");
				symlinkSync(pkgB, linkPkgB, "dir");

				const atSpeed = slowGit(80, (command) => command.includes("log"));
				try {
					const blockerLog = backend.api.gitRecentLog(5, pkgA);
					const queuedSymlinkStage = capture(backend.api.gitStage([fileA]));
					await Promise.resolve();
					await Promise.resolve();
					// Add symlinked-subdir sibling RO while `queuedSymlinkStage` is waiting in Git's FIFO (peekTop undefined on new sibling!)
					await backend.api.addWorkspaceFolder(linkPkgB, { readOnly: true });
					await blockerLog;
					const symlinkStageRes = await queuedSymlinkStage;
					expect(symlinkStageRes.ok).toBe(false);
					if (!symlinkStageRes.ok) expect(symlinkStageRes.err.message).toMatch(/read-only/i);
					expect((await backend.api.gitStatus(pkgA))!.files.some((f) => f.staged)).toBe(false);
				} finally {
					atSpeed();
				}
			}

			// 6. Closed workspace rejects all Git RPCs cleanly
			await backend.api.closeWorkspace();
			expect(await backend.api.gitStatus()).toBeNull();
			expect(await backend.api.gitRepos()).toEqual([]);
			expect((await backend.api.gitInit()).ok).toBe(false);
			expect((await backend.api.gitCheckout("main")).ok).toBe(false);
			expect((await backend.api.gitStash("list")).ok).toBe(false);
			await expect(backend.api.gitStage([fileA])).rejects.toThrow(/no workspace open/i);
			await expect(backend.api.gitCommit("x")).rejects.toThrow(/no workspace open/i);
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-01][REQ-04][REQ-05][REQ-06][REQ-08][REQ-09][CTR-09] C3-3: shared web host broadcasts gitChanged peer events to sibling tabs without self-echo", async () => {
		const { root, runGit } = initRepo("c3-3-peer-sync");
		const f = join(root, "app.ssl");
		writeFileSync(f, ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "initial");
		runGit("branch", "feat/peer");

		const distDir = join(rootTmp, "c3-3-dist");
		mkdirSync(distDir, { recursive: true });
		writeFileSync(join(distDir, "index.html"), "<!doctype html><html><head></head><body>ok</body></html>");

		const host = startWebHost({ port: 0, dist: distDir, folder: root, quit: () => {} });
		await host.backend.ready;
		const token = host.token;
		expect(token.length).toBeGreaterThan(0);
		const origin = `http://127.0.0.1:${host.server.port}`;

		const openWs = async () => {
			const wsUrl = `ws://127.0.0.1:${host.server.port}/backend?token=${encodeURIComponent(token)}`;
			const ws = new WebSocket(wsUrl, { headers: { Origin: origin } } as any);
			const events: { event: string; payload: any }[] = [];
			const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
			let nextId = 1;
			await new Promise<void>((res, rej) => {
				ws.addEventListener("open", () => res(), { once: true });
				ws.addEventListener("error", () => rej(new Error("ws open failed")), { once: true });
			});
			ws.addEventListener("message", (ev) => {
				const msg = JSON.parse(String(ev.data));
				if (typeof msg.id === "number") {
					const p = pending.get(msg.id);
					if (!p) return;
					pending.delete(msg.id);
					if ("error" in msg) p.reject(new Error(msg.error));
					else p.resolve(msg.result);
				} else if (msg.event) {
					events.push({ event: msg.event, payload: msg.payload });
				}
			});
			const call = (method: string, ...args: unknown[]) =>
				new Promise<any>((res, rej) => {
					const id = nextId++;
					pending.set(id, { resolve: res, reject: rej });
					ws.send(JSON.stringify({ id, method, args }));
				});
			return { ws, events, call };
		};

		const tab1 = await openWs();
		const tab2 = await openWs();
		try {
			// What one window tells the others. That git's own files changed is told to every window, by whatever ran git.
			const fromPeer = (e: { event: string; payload: any }) => e.event === "gitChanged" && !e.payload?.outside;
			const waitForPeerEvent = async (pred: (e: { event: string; payload: any }) => boolean) => {
				const deadline = Date.now() + 10_000;
				while (Date.now() < deadline) {
					const hit = tab2.events.find(pred);
					if (hit) return hit;
					await Bun.sleep(15);
				}
				throw new Error(`Timed out waiting for peer event; saw: ${JSON.stringify(tab2.events)}`);
			};

			// 1. gitStage from tab1 -> tab2 gets gitChanged, tab1 gets zero self-echo
			writeFileSync(f, ":RETURN 2;\n");
			tab1.events.length = 0;
			tab2.events.length = 0;
			await tab1.call("gitStage", [f]);
			await waitForPeerEvent((e) => fromPeer(e) && !e.payload.diskChanged);
			expect(tab1.events.filter((e) => fromPeer(e))).toEqual([]);

			// 2. gitUnstage from tab1 -> tab2 gets gitChanged
			tab1.events.length = 0;
			tab2.events.length = 0;
			await tab1.call("gitUnstage", [f]);
			await waitForPeerEvent((e) => fromPeer(e) && !e.payload.diskChanged);
			expect(tab1.events.filter((e) => fromPeer(e))).toEqual([]);

			// 3. gitStage + gitCommit from tab1 -> tab2 gets gitChanged
			await tab1.call("gitStage", [f]);
			tab1.events.length = 0;
			tab2.events.length = 0;
			await tab1.call("gitCommit", "peer sync commit", root);
			await waitForPeerEvent((e) => fromPeer(e));
			expect(tab1.events.filter((e) => fromPeer(e))).toEqual([]);

			// 4. gitCheckout from tab1 -> tab2 gets gitChanged with diskChanged: true
			tab1.events.length = 0;
			tab2.events.length = 0;
			const co = await tab1.call("gitCheckout", "feat/peer", root);
			expect(co.ok).toBe(true);
			await waitForPeerEvent((e) => fromPeer(e) && e.payload.diskChanged === true);
			expect(tab1.events.filter((e) => fromPeer(e))).toEqual([]);

			// 5. gitStash push & pop -> tab2 gets gitChanged with diskChanged: true
			writeFileSync(f, ":RETURN 3;\n");
			tab1.events.length = 0;
			tab2.events.length = 0;
			expect((await tab1.call("gitStash", "push", "peer wip", root)).ok).toBe(true);
			await waitForPeerEvent((e) => fromPeer(e) && e.payload.diskChanged === true);
			tab2.events.length = 0;
			expect((await tab1.call("gitStash", "pop", undefined, root)).ok).toBe(true);
			await waitForPeerEvent((e) => fromPeer(e) && e.payload.diskChanged === true);

			// 6. gitDiscard -> tab2 gets gitChanged with diskChanged: true and path
			tab1.events.length = 0;
			tab2.events.length = 0;
			await tab1.call("gitDiscard", f);
			await waitForPeerEvent((e) => fromPeer(e) && e.payload.diskChanged === true && e.payload.path === f);
			expect(tab1.events.filter((e) => fromPeer(e))).toEqual([]);
		} finally {
			tab1.ws.close();
			tab2.ws.close();
			host.stop();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-19][STATE-08][ERR-01] C3-4: removing a Secondary folder during in-flight gitRepos() never emits a ghost disposed-helper error", async () => {
		const { root: repoA, runGit: gitA } = initRepo("c3-4-repoA");
		const { root: repoB, runGit: gitB } = initRepo("c3-4-repoB");
		writeFileSync(join(repoA, "a.ssl"), ":RETURN 1;\n");
		gitA("add", "-A");
		gitA("commit", "-m", "init A");
		writeFileSync(join(repoB, "b.ssl"), ":RETURN 2;\n");
		gitB("add", "-A");
		gitB("commit", "-m", "init B");

		const backend = createBackend(makeHost(), [repoA, repoB]);
		await backend.ready;
		try {
			// Fire gitRepos() and remove repoB concurrently across multiple races
			for (let round = 0; round < 3; round++) {
				if (round > 0) await backend.api.addWorkspaceFolder(repoB);
				const reposProm = backend.api.gitRepos();
				const removeProm = backend.api.removeWorkspaceFolder(repoB);
				const [repos] = await Promise.all([reposProm, removeProm]);
				expect(repos.some((r) => r.root === repoB)).toBe(false);
				expect(repos.some((r) => Boolean(r.error))).toBe(false);
				expect(repos.some((r) => r.root === repoA && r.status !== null)).toBe(true);
			}
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test("[REQ-14][REQ-16][CTR-08][STATE-09] C3-5: reviewFlow.close() cancels in-flight replace prompt and queued opens so stale workspace reviews never resurface", async () => {
		type R = { id: string; title: string; onAccept: () => void; onReject: () => void };
		const slot: { cur: R | null } = { cur: null };
		let resolveChoose!: (v: string | null) => void;
		const rejected: string[] = [];

		const flow = reviewFlow<R>({
			current: () => slot.cur,
			show: (r) => {
				slot.cur = r;
			},
			choose: () =>
				new Promise<string | null>((res) => {
					resolveChoose = res;
				}),
			fail: () => {},
		});

		const makeRev = (id: string): R => ({
			id,
			title: id,
			onAccept: () => {},
			onReject: () => rejected.push(id),
		});

		expect(await flow.open(makeRev("R1"))).toBe(true);
		expect(slot.cur?.id).toBe("R1");

		// Start R2 (pauses on Replace modal) and queue R3 behind it
		const openR2 = flow.open(makeRev("R2"));
		const openR3 = flow.open(makeRev("R3"));
		await Promise.resolve();

		// Workspace switch force-closes review while R2 prompt & R3 queue are pending
		flow.close();
		expect(slot.cur).toBeNull();
		expect(rejected).toEqual(["R1"]);

		// Now stale modal resolves with REPLACE — neither R2 nor R3 may appear!
		resolveChoose("Replace");
		expect(await openR2).toBe(false);
		expect(await openR3).toBe(false);
		expect(slot.cur).toBeNull();

		// A fresh review opened AFTER workspace switch still opens cleanly
		expect(await flow.open(makeRev("R4"))).toBe(true);
		expect(slot.cur?.id).toBe("R4");
	});

	test.skipIf(!hasGit)("[ERR-01][ERR-02][ERR-10][STATE-02] C3-9: Git.repository() propagates dispose, timeout, and missing-git failures instead of caching null", async () => {
		const { root, runGit } = initRepo("c3-9-repo-errors");
		writeFileSync(join(root, "a.ssl"), ":RETURN 1;\n");
		runGit("add", "-A");
		runGit("commit", "-m", "init");

		// 1. Mid-flight dispose during repository() rejects instead of returning null
		const gDispose = new Git(root);
		const pStatus = gDispose.status();
		gDispose.dispose();
		await expect(pStatus).rejects.toThrow(/disposed/i);

		// 2. Deterministic timeout during repository() (C3-P2-2): a git that answers late guarantees rev-parse times out & does NOT cache null
		{
			// Windows takes 60 ms to start git, and any machine longer beside other tests: the second half has to be in time.
			const brief = windows ? 2500 : 600;
			const gTimeout = new Git(root, brief);
			const atSpeed = slowGit(brief * 6, () => true, true);
			try {
				await expect(gTimeout.repository()).rejects.toThrow(/timed out/i);
				expect(gTimeout.peekTop()).toBeUndefined();
			} finally {
				atSpeed();
			}
			// Same Git instance recovers cleanly once normal git is back on PATH (no poisoned null cache)
			try {
				const top = await gTimeout.repository();
				expect(top).not.toBeNull();
				expect(realpathSync.native(top!)).toBe(realpathSync.native(root));
			} finally {
				gTimeout.dispose();
			}
		}

		// 3. Missing git binary (POSIX PATH pointing to empty dir, avoiding _PATH_DEFPATH fallback on empty string) rejects instead of masquerading as non-repo (ERR-01)
		{
			const emptyBin = join(rootTmp, "c3-9-empty-bin");
			mkdirSync(emptyBin, { recursive: true });
			const prevPath = process.env.PATH;
			const gNoGit = new Git(root);
			try {
				process.env.PATH = emptyBin;
				await expect(gNoGit.status()).rejects.toThrow();
				// Must NOT have cached null: once PATH is restored, the same Git instance succeeds!
				expect(gNoGit.peekTop()).toBeUndefined();
			} finally {
				if (prevPath === undefined) delete process.env.PATH;
				else process.env.PATH = prevPath;
			}
			try {
				const st = await gNoGit.status();
				expect(st).not.toBeNull();
				expect(st!.branch).toBe("main");
			} finally {
				gNoGit.dispose();
			}
		}
	}, 30_000);

	test.skipIf(!hasGit)("[CTR-03][REQ-01][REQ-04][REQ-06][ERR-06] C3-11: symlinked-ancestor workspace root (macOS /var -> /private/var pattern) deduplicates shared repo, enforces RO, and runs stage/unstage/discard cleanly", async () => {
		const realContainer = join(rootTmp, "c3-11-real");
		const linkContainer = join(rootTmp, "c3-11-link");
		mkdirSync(realContainer, { recursive: true });
		linkFolder(realContainer, linkContainer);

		const repoReal = join(realContainer, "mono");
		mkdirSync(repoReal, { recursive: true });
		const run = (...args: string[]) => {
			const r = Bun.spawnSync(["git", "-C", repoReal, ...args], { env: { ...process.env, ...gitIdentity } });
			if (r.exitCode !== 0) throw new Error(r.stderr.toString());
		};
		run("init", "-q");
		run("symbolic-ref", "HEAD", "refs/heads/main");
		run("config", "core.autocrlf", "false");
		run("config", "commit.gpgsign", "false");

		const pkgAReal = join(repoReal, "pkgA");
		const pkgBReal = join(repoReal, "pkgB");
		mkdirSync(pkgAReal, { recursive: true });
		mkdirSync(pkgBReal, { recursive: true });
		writeFileSync(join(pkgAReal, "a.ssl"), "v1\n");
		writeFileSync(join(pkgBReal, "b.ssl"), "b1\n");
		run("add", "-A");
		run("commit", "-m", "init");

		const pkgALink = join(linkContainer, "mono", "pkgA");
		const pkgBLink = join(linkContainer, "mono", "pkgB");
		const fileALink = join(pkgALink, "a.ssl");

		const backend = createBackend(makeHost(), [pkgALink, pkgBLink]);
		await backend.ready;
		try {
			await backend.api.setWorkspaceFolderOptions(pkgBLink, { readOnly: true });
			const repos = await backend.api.gitRepos();
			// Both symlinked sibling folders deduplicate into 1 shared repo and inherit RO lock
			expect(repos.length).toBe(1);
			expect(repos[0]!.readOnly).toBe(true);
			expect(repos[0]!.folderRoots?.length).toBe(2);

			// resolveRepoTarget matches the real repoTop as well as symlinked folder root
			expect(await backend.api.gitStatus(repoReal)).not.toBeNull();

			writeFileSync(fileALink, "v2\n");
			await expect(backend.api.gitStage([fileALink])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitDiscard(fileALink)).rejects.toThrow(/read-only/i);

			// Unlocking pkgB allows stage, unstage, and discard cleanly via symlinked paths
			await backend.api.setWorkspaceFolderOptions(pkgBLink, { readOnly: false });
			await backend.api.gitStage([fileALink]);
			expect((await backend.api.gitStatus(pkgALink))!.files.some((f) => f.staged === "modified")).toBe(true);
			await backend.api.gitUnstage([fileALink]);
			await backend.api.gitDiscard(fileALink);
			expect(readFileSync(fileALink, "utf8")).toBe("v1\n");
		} finally {
			backend.dispose();
		}
	}, 30_000);

	test.skipIf(!hasGit)("[REQ-18][REQ-19][ERR-01][ERR-06][STATE-08] C3-P2-1: corrupt .git sibling or live-removed sibling never breaks mutations, repo resolution, or rename unstage on healthy repos", async () => {
		const { root: healthyTop, runGit: gitA } = initRepo("c3-p2-1-healthy");
		const healthySub = join(healthyTop, "app");
		mkdirSync(healthySub, { recursive: true });
		const fileA = join(healthySub, "ok.ssl");
		const outsideOld = join(healthyTop, "old.ssl");
		writeFileSync(fileA, ":RETURN 1;\n");
		writeFileSync(outsideOld, ":RETURN 0;\n");
		gitA("add", "-A");
		gitA("commit", "-m", "initial");
		gitA("branch", "feat/ok");

		// Corrupt sibling with invalid `.git` file (causes `git rev-parse` to exit 128 with "invalid gitfile format")
		const corruptB = join(rootTmp, "c3-p2-1-corrupt");
		mkdirSync(corruptB, { recursive: true });
		writeFileSync(join(corruptB, ".git"), "NOT A VALID GITFILE\n");

		// Unrelated healthy sibling C to test live removal race
		const { root: siblingC, runGit: gitC } = initRepo("c3-p2-1-siblingC");
		writeFileSync(join(siblingC, "c.ssl"), ":RETURN 3;\n");
		gitC("add", "-A");
		gitC("commit", "-m", "init C");

		// Place corruptB FIRST so resolveRepoTarget / resolveGitForPath / findReadOnlyBlockerForRepo all visit it before healthySub!
		const backend = createBackend(makeHost(), [corruptB, healthySub, siblingC]);
		await backend.ready;
		try {
			// 1. gitRepos isolates corruptB's error while reporting healthySub cleanly
			const repos = await backend.api.gitRepos();
			const badEntry = repos.find((r) => r.root === corruptB)!;
			const goodEntry = repos.find((r) => r.root === healthySub)!;
			expect(badEntry.error).toBeTruthy();
			expect(goodEntry.status).not.toBeNull();
			expect(goodEntry.error).toBeUndefined();

			// 2. resolveRepoTarget(healthyTop) succeeds despite corruptB being first
			expect(await backend.api.gitStatus(healthyTop)).not.toBeNull();

			// 3. All mutating RPCs succeed on healthySub despite corruptB failing `repository()`
			writeFileSync(fileA, ":RETURN 2;\n");
			await backend.api.gitStage([fileA]);
			expect((await backend.api.gitStatus(healthySub))!.files.some((f) => f.staged === "modified")).toBe(true);
			await backend.api.gitUnstage([fileA]);
			await backend.api.gitStage([fileA]);
			expect(await backend.api.gitCommit("healthy commit", healthySub)).toContain("healthy commit");

			writeFileSync(fileA, ":RETURN 3;\n");
			expect((await backend.api.gitStash("push", "healthy wip", healthySub)).ok).toBe(true);
			expect((await backend.api.gitStash("pop", undefined, healthySub)).ok).toBe(true);
			await backend.api.gitDiscard(fileA);
			expect(readFileSync(fileA, "utf8")).toBe(":RETURN 2;\n");
			expect((await backend.api.gitCheckout("feat/ok", healthySub)).ok).toBe(true);
			expect((await backend.api.gitCheckout("main", healthySub)).ok).toBe(true);

			// 4. resolveGitForPath cross-subdir staged rename lookup succeeds despite corruptB being first
			const renamedNew = join(healthySub, "moved.ssl");
			gitA("mv", "old.ssl", "app/moved.ssl");
			expect(await backend.api.gitBase(outsideOld, "head")).toBe(":RETURN 0;\n");
			await backend.api.gitUnstage([renamedNew, outsideOld]);

			// 5. Removing unrelated siblingC concurrently while staging on healthySub never fails healthySub
			writeFileSync(fileA, ":RETURN 4;\n");
			const [stageOutcome] = await Promise.all([
				backend.api.gitStage([fileA]),
				backend.api.removeWorkspaceFolder(siblingC),
			]);
			expect(stageOutcome).toBeUndefined();
			expect((await backend.api.gitStatus(healthySub))!.files.some((f) => f.staged === "modified")).toBe(true);
		} finally {
			backend.dispose();
		}
	}, 30_000);
});

describe("the Source Control panel", () => {
	test("[REQ-12] the graph keeps the height it was dragged to, and leaves room for the changes above it", () => {
		expect([graphHeightFrom(null), graphHeightFrom(""), graphHeightFrom("tall")]).toEqual([null, null, null]);
		expect(graphHeightFrom("240")).toBe(240);
		expect(graphHeightFrom("3")).toBe(GRAPH_MIN_H);
		// Its border goes down: it is lower. Up: higher, as far as there is room.
		expect(nextGraphHeight(300, 80, 800)).toBe(220);
		expect(nextGraphHeight(300, -80, 800)).toBe(380);
		expect(nextGraphHeight(300, -900, 800)).toBe(540);
		expect(nextGraphHeight(300, 900, 800)).toBe(GRAPH_MIN_H);
		// In a window with no room for both.
		expect(nextGraphHeight(300, -900, 200)).toBe(GRAPH_MIN_H);
	});

	test("[REQ-11] a row's words are not marked as text when rows are chosen with Shift", () => {
		const css = readFileSync(join(import.meta.dir, "../src/view/style.css"), "utf8");
		expect(css).toMatch(/^\[data-row\] \{ user-select: none; \}$/m);
	});
});
