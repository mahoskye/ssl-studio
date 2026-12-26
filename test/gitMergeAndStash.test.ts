import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../src/bun/git";
import { branchLabel, commitProblem, conflictSaid, GIT_ACTIONS, rowMenuEntries, SETTLED_NOT_STAGED } from "../src/shared/gitStatus";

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

describe("nothing of somebody's work goes with a merge or a stash", () => {
	/** main and pipettes both changed `name`; the merge has stopped at it. */
	const stopped = async (at: { git: Git; sh: (...args: string[]) => string; put: (name: string, text: string) => void }, name = "src/Due.ssl", texts: [string, string, string] = [":RETURN 1;\n", ":RETURN 2;\n", ":RETURN 3;\n"]) => {
		at.put(name, texts[0]);
		at.sh("add", "-A");
		at.sh("commit", "-qm", "base", "--allow-empty");
		await at.git.createBranch("pipettes");
		at.put(name, texts[1]);
		at.sh("commit", "-qam", "theirs");
		await at.git.checkout("main");
		at.put(name, texts[2]);
		at.sh("commit", "-qam", "ours");
	};

	test("[REQ-25] a change from before the merge outlives it, also when it was staged with what was settled", async () => {
		await repository(async (at) => {
			await stopped(at);
			at.put("docs/a.md", "mine\n");
			expect((await at.git.merge("pipettes")).conflict).toBe(true);
			expect(at.read("src/Due.ssl")).toContain(">>>>>>> pipettes\n");
			at.put("src/Due.ssl", ":RETURN 4;\n");
			at.sh("add", "-A");
			expect(await at.git.abortMerge()).toEqual({ ok: true, message: "The merge was given up: its files are as they were before it. What you changed in a.md is still there." });
			expect(at.read("docs/a.md")).toBe("mine\n");
			expect(at.read("src/Due.ssl")).toBe(":RETURN 3;\n");
			expect(await at.git.abortMerge()).toEqual({ ok: false, message: "No merge is under way." });
		});
	});

	test("[REQ-25] a file renamed here and changed there is the merge's, and goes back with it", async () => {
		await repository(async (at) => {
			const long = Array.from({ length: 20 }, (_, i) => `n${i} := ${i};`).join("\n");
			await stopped(at);
			at.put("src/Long.ssl", `${long}\n`);
			at.sh("add", "-A");
			at.sh("commit", "-qm", "long");
			at.sh("branch", "-q", "other");
			at.sh("mv", "src/Long.ssl", "src/Longer.ssl");
			at.sh("commit", "-qam", "renamed");
			at.sh("switch", "-q", "other");
			at.put("src/Long.ssl", `${long}\nn20 := 20;\n`);
			at.put("src/Due.ssl", ":RETURN 9;\n");
			at.sh("commit", "-qam", "longer");
			at.sh("switch", "-q", "main");
			at.put("src/Due.ssl", ":RETURN 8;\n");
			at.sh("commit", "-qam", "eight");
			expect((await at.git.merge("other")).conflict).toBe(true);
			expect(at.read("src/Longer.ssl")).toContain("n20");
			expect((await at.git.abortMerge()).message).toBe("The merge was given up: its files are as they were before it.");
			expect(at.read("src/Longer.ssl")).not.toContain("n20");
			expect((await at.git.status())!.files).toEqual([]);
		});
	});

	test("[REQ-26] a file git put no marks in is not called settled: a script in UTF-16, one that is said to be no text", async () => {
		const wide = (text: string) => `\ufeff${text}`;
		await repository(async (at) => {
			const put = (name: string, text: string) => (name.endsWith("Wide.ssl") ? writeFileSync(join(at.root, name), Buffer.from(wide(text), "utf16le")) : at.put(name, text));
			await stopped({ ...at, put }, "src/Wide.ssl");
			await at.git.merge("pipettes");
			const [file] = (await at.git.status())!.files;
			expect([file!.unstaged, file!.settled, file!.twoTexts]).toEqual(["conflict", undefined, undefined]);
			expect(commitProblem(await at.git.status(), "x")).toBe("Wide.ssl: git could not bring the two sides together. Make it as it is to be, and stage it");
		});
		await repository(async (at) => {
			at.put(".gitattributes", "*.csv binary\n");
			await stopped(at, "registry/points.csv", ["a\n", "b\n", "c\n"]);
			await at.git.merge("pipettes");
			expect((await at.git.status())!.files.map((file) => [file.settled, file.twoTexts])).toEqual([[undefined, undefined]]);
		});
	});

	test("[REQ-26] a file git put no marks in is settled with one side of it, and is removed where that side has removed it", async () => {
		await repository(async (at) => {
			const [bytes, gone, changed] = ["docs/scan.bin", "src/Due.ssl", "src/Sheet.ssl"].map((name) => join(at.root, name)) as [string, string, string];
			await stopped(at, "docs/scan.bin", ["\0base", "\0theirs", "\0ours"]);
			// Due.ssl is removed here and changed there, Sheet.ssl the other way round.
			at.sh("rm", "-q", "src/Due.ssl");
			at.put("src/Sheet.ssl", ":RETURN 5;\n");
			at.sh("commit", "-qam", "ours too");
			at.sh("switch", "-q", "pipettes");
			at.sh("rm", "-q", "src/Sheet.ssl");
			at.put("src/Due.ssl", ":RETURN 7;\n");
			at.sh("commit", "-qam", "theirs too");
			at.sh("switch", "-q", "main");
			// Not "both changed the same lines": one of them removed a file here, and one is no text.
			expect(await at.git.merge("pipettes")).toEqual({ ok: false, conflict: true, message: "pipettes is merged into main, and 3 files are in conflict. Settle them, then commit." });
			const files = (await at.git.status())!.files;
			expect(files.map((file) => conflictSaid(file))).toEqual([
				"Changed on both sides, and git cannot put the two together.",
				"Removed here, and changed in what is merged.",
				"Changed here, and removed in what is merged.",
			]);
			const offered = (file: (typeof files)[number]) => rowMenuEntries(file, false).includes(GIT_ACTIONS.acceptIncoming);
			expect(files.map(offered)).toEqual([true, true, true]);
			expect(offered({ ...files[0]!, twoTexts: true })).toBe(false);
			// Whose the one in the folder is, for a page that cannot show it by marks.
			expect(await at.git.sides(bytes)).toEqual({ current: 5, incoming: 7, folder: "current" });
			expect(await at.git.sides(gone)).toEqual({ current: null, incoming: 11, folder: "incoming" });
			at.put("docs/scan.bin", "\0a third");
			expect((await at.git.sides(bytes))!.folder).toBe("neither");
			await at.git.takeSide(bytes, "incoming");
			expect(await at.git.sides(bytes)).toBeNull();
			await at.git.takeSide(gone, "incoming");
			await at.git.takeSide(changed, "incoming");
			expect(at.read("docs/scan.bin")).toBe("\0theirs");
			expect(at.read("src/Due.ssl")).toBe(":RETURN 7;\n");
			expect(existsSync(changed)).toBe(false);
			const now = (await at.git.status())!;
			expect(now.files.filter((file) => file.unstaged)).toEqual([]);
			expect(commitProblem(now, now.merging!)).toBe("");
			await expect(at.git.takeSide(bytes, "current")).rejects.toThrow("not in conflict any more");
			// The other way round.
			await at.git.abortMerge();
			await at.git.merge("pipettes");
			for (const path of [bytes, gone, changed]) await at.git.takeSide(path, "current");
			expect([at.read("docs/scan.bin"), existsSync(gone), at.read("src/Sheet.ssl")]).toEqual(["\0ours", false, ":RETURN 5;\n"]);
		});
	});

	test("[REQ-26] settled for what is here already, a merge changes no file and is committed all the same", async () => {
		await repository(async (at) => {
			await stopped(at);
			await at.git.merge("pipettes");
			at.put("src/Due.ssl", ":RETURN 3;\n");
			await at.git.stage([join(at.root, "src/Due.ssl")]);
			const status = (await at.git.status())!;
			expect(status.files).toEqual([]);
			expect(commitProblem(status, status.merging!)).toBe("");
			await at.git.commit(status.merging!);
			expect(at.sh("log", "-1", "--format=%s %p").trim()).toMatch(/^Merge branch 'pipettes' \w+ \w+$/);
		});
	});

	test("[REQ-25] a branch is merged and not the tag that is called the same", async () => {
		await repository(async (at) => {
			at.sh("tag", "rel");
			await at.git.createBranch("rel");
			at.put("src/Due.ssl", ":RETURN 2;\n");
			at.sh("commit", "-qam", "two");
			at.sh("switch", "-q", "main");
			// Its name is the branch's own in the list too, where git's short form is "heads/rel".
			expect((await at.git.branches())!.branches.map((each) => each.name).sort()).toEqual(["main", "rel"]);
			expect(await at.git.merge("rel")).toEqual({ ok: true, message: "Merged rel into main: 1 commit." });
			at.sh("tag", "main");
			expect((await at.git.branches())!.current).toBe("main");
			expect((await at.git.push()).message).not.toContain("heads/");
			expect(at.read("src/Due.ssl")).toBe(":RETURN 2;\n");
		});
	});

	test("[REQ-26] a conflict above the folder that is open is told of", async () => {
		await repository(async (at) => {
			await stopped(at, "docs/a.md", ["a\n", "b\n", "c\n"]);
			const below = new Git(join(at.root, "src"));
			try {
				expect((await below.merge("pipettes")).message).toContain("a.md is above the folder that is open");
			} finally {
				below.dispose();
			}
		});
	});

	test("[REQ-09] a stash of chosen files leaves what is staged of the others alone, half staged files too", async () => {
		await repository(async (at) => {
			at.put("docs/a.md", "staged\n");
			at.put("docs/new.md", "new\n");
			at.sh("add", "-A");
			at.put("docs/a.md", "staged, and more\n");
			at.sh("rm", "-q", "--cached", "src/Sheet.ssl");
			at.put("src/Due.ssl", ":RETURN 2;\n");
			const before = at.sh("diff", "--cached");
			expect(await at.git.stash("push", undefined, undefined, { paths: [join(at.root, "src/Due.ssl")], untracked: true })).toEqual({ ok: true, message: "Stashed the changes of 1 file." });
			expect(at.sh("diff", "--cached")).toBe(before);
			expect(at.read("docs/a.md")).toBe("staged, and more\n");
			expect(at.sh("stash", "show", "--name-only", "--include-untracked").trim()).toBe("src/Due.ssl");
		});
	});

	test("[REQ-09] a renamed file is stashed as the one it is, and comes back", async () => {
		await repository(async (at) => {
			const long = Array.from({ length: 20 }, (_, i) => `n${i} := ${i};`).join("\n");
			at.put("src/Long.ssl", long);
			at.sh("add", "-A");
			at.sh("commit", "-qm", "long");
			at.sh("mv", "src/Long.ssl", "src/Longer.ssl");
			at.put("src/Longer.ssl", `${long}\nmore;`);
			at.put("docs/a.md", "staged\n");
			at.sh("add", "docs/a.md");
			expect((await at.git.stash("push", "renamed", undefined, { paths: [join(at.root, "src/Longer.ssl")], untracked: true })).message).toBe("Stashed the changes of 1 file: renamed.");
			expect([existsSync(join(at.root, "src/Long.ssl")), existsSync(join(at.root, "src/Longer.ssl"))]).toEqual([true, false]);
			expect((await at.git.stash("pop")).ok).toBe(true);
			expect([existsSync(join(at.root, "src/Long.ssl")), at.read("src/Longer.ssl")]).toEqual([false, `${long}\nmore;`]);
		});
	});
});
