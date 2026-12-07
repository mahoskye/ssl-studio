// Spec-derived deterministic backend, shared-helper, security-contract,
// pairwise knob matrix, and seeded state-machine assurance tests for
// Source Control & Review (docs/features/source-control-and-review.md).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBackend, type Host } from "../src/bun/backend";
import { Git, gitEnv, isSafeRepoPath, isSafeStashRef } from "../src/bun/git";
import {
	GIT_ACTIONS,
	branchLabel,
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
	parseGitDecorations,
	parseStoredGraphOpen,
	parseStoredViewMode,
	resolveTicketCommitKey,
} from "../src/view/panels/gitTree";
import { diffCsvTables, filterDiffRows, reviewFlow } from "../src/view/editor/reviewFlow";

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
	rmSync(rootTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	rmSync(gitCfgDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
		expect(out.files[0]).toMatchObject({ path: "libs/sub-new", from: "libs/sub-old", staged: "renamed", repository: true });
		expect(out.files[1]).toMatchObject({ path: "libs/sub-conflict", unstaged: "conflict", repository: true });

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

	test.skipIf(!hasGit)("[CTR-01][CTR-02][CTR-05][CTR-11][ERR-07][ERR-10] ADR 0022 local-only contract, path/stash validators, dispose() kills active spawn, public hygiene", async () => {
		// CTR-01: Behavioral gitEnv() + static ADR 0022 check on src/bun/git.ts
		const env = gitEnv({ LC_ALL: "de_DE.UTF-8", LANGUAGE: "de", PATH: "/usr/bin" });
		expect(env.GIT_TERMINAL_PROMPT).toBe("0");
		expect(env.LC_MESSAGES).toBe("C");
		expect(env.LC_ALL).toBeUndefined();
		expect(env.LANGUAGE).toBeUndefined();
		expect(env.LC_CTYPE).toBe("de_DE.UTF-8");
		const gitSrc = readRepo("src/bun/git.ts");
		expect(gitSrc).not.toMatch(/shell\s*:\s*true/);
		for (const forbidden of [/\b(?:run|done)\s*\(\s*\[\s*"push"/, /"pull"/, /"fetch"/, /"clone"/, /"rebase"/, /"cherry-pick"/, /"--amend"/, /"--hard"/]) {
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

	test.skipIf(!hasGit)("[ERR-02][ERR-10][CTR-05] Cycle 2 D7: active Git spawn timeout & dispose() kill child cleanly, unjam FIFO queue, and build Windows taskkill /T /F command", async () => {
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
		writeFileSync(hook, "#!/bin/sh\ntrap '' TERM\nsleep 15\nexit 0\n");
		if (process.platform !== "win32") chmodSync(hook, 0o755);

		// 1. Active spawn killed by timeout, then next queued command (status) succeeds cleanly
		writeFileSync(f, "v1\n");
		runGit("add", "a.ssl");
		const slowGit = new Git(root, 350);
		try {
			const commitPromise = slowGit.commit("Hang on hook");
			const statusPromise = slowGit.status();
			await expect(commitPromise).rejects.toThrow(/timed out/i);
			const st = await statusPromise;
			expect(st).not.toBeNull();
			expect(st!.branch).toBe("main");
		} finally {
			slowGit.dispose();
		}

		// 2. Active spawn killed immediately by dispose(), rejecting follow-up spawns
		const dispGit = new Git(root, 30_000);
		const startedAt = Date.now();
		const activeCommit = dispGit.commit("Kill via dispose");
		// Wait briefly for git + hook process to spawn
		await Bun.sleep(150);
		dispGit.dispose();
		await expect(activeCommit).rejects.toThrow();
		expect(Date.now() - startedAt).toBeLessThan(5_000);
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
		expect(parseGitDecorations("HEAD -> main, tag: v2.0, origin/HEAD -> origin/main, origin/main")).toEqual([
			{ kind: "head", label: "main" },
			{ kind: "tag", label: "v2.0" },
			{ kind: "remote", label: "origin/main" },
		]);
		const now = 1_700_000_000_000;
		expect(formatRelativeCommitTime(now - 30_000, now)).toBe("now");
		expect(formatRelativeCommitTime(now - 5 * 60_000, now)).toBe("5m");
		expect(formatRelativeCommitTime(now - 3 * 3_600_000, now)).toBe("3h");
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
	}, 30_000);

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
