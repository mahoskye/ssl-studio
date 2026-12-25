import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../src/bun/git";
import { branchLabel, commitProblem, SETTLED_NOT_STAGED } from "../src/shared/gitStatus";

/** A repository with one commit: two scripts and a folder beside them. */
async function repository(run: (at: { root: string; git: Git; sh: (...args: string[]) => string; put: (name: string, text: string) => void; read: (name: string) => string }) => Promise<void>) {
	const root = mkdtempSync(join(tmpdir(), "ssl-merge-"));
	const sh = (...args: string[]) => {
		const ran = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-C", root, ...args]);
		return `${ran.stdout}${ran.stderr}`;
	};
	const put = (name: string, text: string) => {
		mkdirSync(join(root, name, ".."), { recursive: true });
		writeFileSync(join(root, name), text);
	};
	const read = (name: string) => readFileSync(join(root, name), "utf8");
	sh("init", "-q", "-b", "main");
	for (const [key, value] of [["user.name", "T"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]] as const) sh("config", key, value);
	put("src/Due.ssl", ":RETURN 1;\n");
	put("src/Sheet.ssl", ":RETURN 1;\n");
	put("docs/a.md", "a\n");
	sh("add", "-A");
	sh("commit", "-q", "-m", "one");
	const git = new Git(root);
	try {
		await run({ root, git, sh, put, read });
	} finally {
		git.dispose();
		rmSync(root, { recursive: true, force: true });
	}
}

describe("branches are made and merged here", () => {
	test("[REQ-25] a new branch takes along what is not committed, and a name that is there or cannot be one is refused", async () => {
		await repository(async ({ git, put, read }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			expect(await git.createBranch("pipettes")).toEqual({ ok: true, message: "Made the branch pipettes and switched to it." });
			expect((await git.status())!.branch).toBe("pipettes");
			expect(read("src/Due.ssl")).toBe(":RETURN 2;\n");
			expect((await git.createBranch("main")).message).toBe("There is a branch main already.");
			expect((await git.createBranch("--force")).ok).toBe(false);
		});
	});

	test("[REQ-25] a merge that both sides take part in leaves its files to settle, and is committed with git's own words", async () => {
		await repository(async ({ git, sh, put, root }) => {
			await git.createBranch("pipettes");
			put("src/Due.ssl", ":RETURN 2;\n");
			put("src/Sheet.ssl", ":RETURN 2;\n");
			sh("commit", "-qam", "two");
			await git.checkout("main");
			expect((await git.merge("no-such")).ok).toBe(false);
			put("src/Due.ssl", ":RETURN 3;\n");
			put("src/Sheet.ssl", ":RETURN 3;\n");
			// What is not committed yet stands in the way: said, and nothing touched.
			expect((await git.merge("pipettes")).message).toContain("Commit or stash them first");
			sh("commit", "-qam", "three");

			expect(await git.merge("pipettes")).toMatchObject({ ok: false, conflict: true });
			let status = (await git.status())!;
			expect(status.merging).toContain("Merge branch 'pipettes'");
			expect(branchLabel(status)).toContain("merging");
			expect(status.files.every((file) => file.unstaged === "conflict" && !file.settled)).toBe(true);
			expect(commitProblem(status, "x")).toBe("Due.ssl and Sheet.ssl are in conflict: settle them first");

			// One is settled in its text: only the other is still in conflict, and then neither.
			put("src/Due.ssl", ":RETURN 23;\n");
			status = (await git.status())!;
			expect(commitProblem(status, "x")).toBe("Sheet.ssl is in conflict: settle it first");
			put("src/Sheet.ssl", ":RETURN 23;\n");
			status = (await git.status())!;
			expect(commitProblem(status, "x")).toBe(SETTLED_NOT_STAGED);

			await git.stage([join(root, "src/Due.ssl"), join(root, "src/Sheet.ssl")]);
			await git.commit(status.merging!);
			expect(sh("rev-list", "--parents", "-n1", "HEAD").trim().split(" ")).toHaveLength(3);
			expect((await git.status())!.merging).toBeUndefined();
			expect((await git.merge("pipettes")).message).toBe("main has all of pipettes already.");
			expect((await git.abortMerge()).ok).toBe(false);
		});
	});

	test("[REQ-25] a file removed on one side is not called settled for having no marks, and a merge can be given up", async () => {
		await repository(async ({ git, sh, put, read }) => {
			await git.createBranch("gone");
			sh("rm", "-q", "src/Due.ssl");
			sh("commit", "-qm", "removed");
			await git.checkout("main");
			put("src/Due.ssl", ":RETURN 3;\n");
			sh("commit", "-qam", "changed");
			expect((await git.merge("gone")).conflict).toBe(true);
			expect((await git.status())!.files.find((file) => file.unstaged === "conflict")!.settled).toBeUndefined();
			expect((await git.abortMerge()).ok).toBe(true);
			expect((await git.status())!.merging).toBeUndefined();
			expect(read("src/Due.ssl")).toBe(":RETURN 3;\n");
		});
	});
});

describe("a stash takes what is meant", () => {
	test("[REQ-09] the chosen files go, a new one with them, and the others stay as they are", async () => {
		await repository(async ({ root, git, put, read }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			put("docs/a.md", "b\n");
			put("src/New.ssl", ":RETURN 9;\n");
			// From the workspace's folder below the repository's top as well: what lies above is not touched.
			const below = new Git(join(root, "src"));
			try {
				expect(await below.stash("push", "half done", undefined, { paths: [join(root, "src/Due.ssl"), join(root, "src/New.ssl")], untracked: true })).toEqual({ ok: true, message: "Stashed the changes of 2 files: half done." });
			} finally {
				below.dispose();
			}
			expect(read("src/Due.ssl")).toBe(":RETURN 1;\n");
			expect(existsSync(join(root, "src/New.ssl"))).toBe(false);
			expect(read("docs/a.md")).toBe("b\n");
			expect(await git.stash("pop")).toEqual({ ok: true, message: 'The stash "half done" is back in the files.' });
			expect(read("src/Due.ssl")).toBe(":RETURN 2;\n");
			expect(read("src/New.ssl")).toBe(":RETURN 9;\n");
			expect(await git.stash("pop")).toEqual({ ok: false, message: "Nothing is stashed." });
		});
	});

	test("[REQ-09] a stash that meets other changes says what became of it", async () => {
		await repository(async ({ git, sh, put }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			await git.stash("push", "mine");
			put("src/Due.ssl", ":RETURN 3;\n");
			expect((await git.stash("pop")).message).toBe('The stash "mine" was not put back: it changes files that have changes here not committed yet. Commit or stash them first.');
			sh("commit", "-qam", "three");
			expect((await git.stash("pop")).message).toBe('The stash "mine" is back, and in some files it met other changes: settle those. The stash is kept until you drop it.');
		});
	});
});
