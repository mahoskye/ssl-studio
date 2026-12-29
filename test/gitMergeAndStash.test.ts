import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../src/bun/git";
import { commitLanes } from "../src/shared/commitLanes";
import { branchLabel, stepMessage, commitAsks, commitProblem, conflictSaid, GIT_ACTIONS, NOTHING_STAGED, rowMenuEntries, SETTLED_NOT_STAGED, stashName } from "../src/shared/gitStatus";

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
			expect((await git.merge("pipettes", undefined, "commit")).message).toBe("pipettes was not merged. src/Due.ssl and src/Sheet.ssl have changes that are not committed. Commit or stash them first.");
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
			expect((await git.stash("pop")).message).toBe('The stash "mine" was not put back. src/Due.ssl has changes that are not committed. Commit or stash them first.');
			sh("commit", "-qam", "three");
			expect((await git.stash("pop")).message).toBe('The stash "mine" is back, and in some files it met other changes: settle those. The stash is kept until you drop it.');
		});
	});
});

describe("what is in git's way is said as it is", () => {
	test("[REQ-09] a stash that changed files are in the way of says that its new files are back, and is back whole the next time", async () => {
		await repository(async ({ root, git, sh, put, read }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			for (const name of ["Rain", "Snow"]) put(`docs/${name} notes.md`, `${name}\r\n`);
			await git.stash("push", "wells", undefined, { untracked: true });
			put("src/Due.ssl", ":RETURN 3;\n");
			const refused = 'Of the stash "wells" only Rain notes.md and Snow notes.md are back. src/Due.ssl has changes that are not committed. Commit or stash them first.';
			expect(await git.stash("pop")).toEqual({ ok: false, message: refused });
			expect([read("src/Due.ssl"), read("docs/Rain notes.md"), read("docs/Snow notes.md")]).toEqual([":RETURN 3;\n", "Rain\r\n", "Snow\r\n"]);
			// One of them written anew meanwhile is not the stash's.
			put("docs/Snow notes.md", "mine\n");
			expect((await git.stash("pop")).message).toBe('Of the stash "wells" only Rain notes.md is back. src/Due.ssl has changes that are not committed. Commit or stash them first.');
			sh("checkout", "-q", "--", "src/Due.ssl");
			expect((await git.stash("pop")).message).toBe('The stash "wells" is back, but not Snow notes.md: a file of that name is here already. The stash is kept, with what it has of it.');
			sh("checkout", "-q", "--", "src/Due.ssl");
			put("docs/Snow notes.md", "Snow\r\n");
			expect(await git.stash("apply")).toEqual({ ok: true, message: 'The stash "wells" is back in the files, and kept in the list too.' });
			const listed = async () => ((await git.stash("list")).entries ?? []).map(({ message }) => stashName(message));
			expect([read("src/Due.ssl"), await listed()]).toEqual([":RETURN 2;\n", ["wells"]]);
			// A pop of it takes it off the list, and not the one that somebody made since.
			sh("checkout", "-q", "--", "src/Due.ssl");
			put("docs/a.md", "b\n");
			await git.stash("push", "later");
			expect(await git.stash("pop", "stash@{1}")).toEqual({ ok: true, message: 'The stash "wells" is back in the files.' });
			expect([read("src/Due.ssl"), await listed()]).toEqual([":RETURN 2;\n", ["later"]]);
			// A folder in the place of the first of them keeps nobody from seeing that the other is back.
			sh("stash", "drop");
			sh("checkout", "-q", "--", "src/Due.ssl");
			put("src/Due.ssl", ":RETURN 2;\n");
			await git.stash("push", "wells", undefined, { untracked: true });
			put("src/Due.ssl", ":RETURN 4;\n");
			await git.stash("pop");
			rmSync(join(root, "docs/Rain notes.md"));
			mkdirSync(join(root, "docs/Rain notes.md"));
			expect((await git.stash("pop")).message).toStartWith('Of the stash "wells" only Snow notes.md is back.');
			sh("checkout", "-q", "--", "src/Due.ssl");
			// Without new files there is nothing of it here.
			sh("stash", "drop");
			sh("clean", "-fdq");
			put("src/Due.ssl", ":RETURN 2;\n");
			await git.stash("push", "no new ones");
			put("src/Due.ssl", ":RETURN 3;\n");
			expect((await git.stash("pop")).message).toStartWith('The stash "no new ones" was not put back.');
		});
	});

	test("[REQ-09] which of a stash's new files are back is told by git: from a folder below the top, of the second stash, with links and other line ends", async () => {
		await repository(async ({ root, git, sh, put, read }) => {
			// As on Windows: git changes the line ends of what it takes in.
			sh("config", "core.autocrlf", "true");
			const linked = process.platform !== "win32";
			put("src/Due.ssl", ":RETURN 2;\n");
			put("src/new.md", "from the stash\r\n");
			put("src/sub/rain.md", "rain\r\n");
			put("docs/pits.md", "pits\r\n");
			if (linked) {
				symlinkSync("new.md", join(root, "src/link.md"));
				put("src/two\nlines.md", "a\n");
			}
			await git.stash("push", "wells", undefined, { untracked: true });
			put("docs/later.md", "later\n");
			await git.stash("push", "later", undefined, { untracked: true });
			// At the top one of the same name with another text, and one that has the stash's text under another name.
			put("new.md", "another\n");
			const below = new Git(join(root, "src"));
			try {
				put("src/Due.ssl", ":RETURN 3;\n");
				const names = linked ? "pits.md, link.md and 3 more files" : "pits.md, new.md and 1 more file";
				expect((await below.stash("pop", "stash@{1}")).message).toBe(`Of the stash "wells" only ${names} are back. src/Due.ssl has changes that are not committed. Commit or stash them first.`);
				// One that cannot be read is not known to be back, and says nothing about the others.
				if (linked && process.getuid?.() !== 0) {
					chmodSync(join(root, "src/new.md"), 0o000);
					try {
						expect((await below.stash("pop", "stash@{1}")).message).toContain("link.md");
					} finally {
						chmodSync(join(root, "src/new.md"), 0o644);
					}
				}
				sh("checkout", "-q", "--", "src/Due.ssl");
				expect(await below.stash("pop", "stash@{1}")).toEqual({ ok: true, message: 'The stash "wells" is back in the files.' });
				expect([read("src/new.md"), read("new.md"), (await git.stash("list")).entries?.map(({ message }) => stashName(message))]).toEqual(["from the stash\r\n", "another\n", ["later"]]);
			} finally {
				below.dispose();
			}
		});
	});

	test("[REQ-09] a file in the place of a stash's folder, or the other way round, is told, and the stash is kept", async () => {
		await repository(async ({ root, git, sh, put }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			put("wells/rain.md", "rain\n");
			put("snow.md", "snow\n");
			await git.stash("push", "wells", undefined, { untracked: true });
			put("wells", "a list of them\n");
			mkdirSync(join(root, "snow.md"));
			put("snow.md/a.md", "a\n");
			put("src/Due.ssl", ":RETURN 3;\n");
			expect((await git.stash("pop")).message).toBe('The stash "wells" was not put back. src/Due.ssl has changes that are not committed. Commit or stash them first.');
			sh("checkout", "-q", "--", "src/Due.ssl");
			expect(await git.stash("pop")).toEqual({ ok: false, message: 'The stash "wells" is back, but not snow.md and rain.md: something else is in the way. The stash is kept, with what it has of them.' });
			expect((await git.stash("list")).entries?.length).toBe(1);
		});
	});

	test("[REQ-09] with a changed and a new file of the stash in the way, it is not said to be back", async () => {
		await repository(async ({ git, put, read }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			put("docs/new.md", "new\n");
			await git.stash("push", "wells", undefined, { untracked: true });
			put("src/Due.ssl", ":RETURN 3;\n");
			put("docs/new.md", "mine\n");
			expect((await git.stash("pop")).message).toBe('The stash "wells" was not put back. src/Due.ssl has changes that are not committed. Commit or stash them first.');
			expect([read("src/Due.ssl"), read("docs/new.md")]).toEqual([":RETURN 3;\n", "mine\n"]);
		});
	});

	test("[REQ-25] a file in the way of a folder with hundreds of files is named, and no other", async () => {
		await repository(async ({ git, sh, put }) => {
			sh("switch", "-qc", "side");
			for (let i = 0; i < 700; i++) put(`Wells/${i}.ssl`, "1\n");
			sh("add", "-A");
			sh("commit", "-qm", "wells");
			sh("switch", "-q", "main");
			put("Wells", "a list of them\n");
			expect((await git.checkout("side")).message).toBe("Could not switch. Wells is here already and not in git. Move it away, then switch again.");
			expect((await git.merge("side", undefined, "commit")).message).toBe("side was not merged. Wells is here already and not in git. Move it away first.");
		});
	});

	test("[REQ-25] in a folder with no commit yet, a merge names the file in its way", async () => {
		await repository(async ({ root, git, sh, put, read }) => {
			sh("switch", "-q", "--orphan", "fresh");
			put("src/Due.ssl", "mine\n");
			expect(await git.merge("main")).toEqual({ ok: false, message: "main was not merged. src/Due.ssl is here already and not in git. Move it away first." });
			expect(read("src/Due.ssl")).toBe("mine\n");
			rmSync(join(root, "src/Due.ssl"));
			expect((await git.merge("main")).ok).toBe(true);
			expect(read("src/Due.ssl")).toBe(":RETURN 1;\n");
		});
	});

	test("[REQ-30] a new branch that a changed file stops is said not to be made", async () => {
		await repository(async ({ root, git, sh, put }) => {
			sh("tag", "v1");
			put("src/Due.ssl", ":RETURN 2;\n");
			sh("commit", "-qam", "two");
			put("src/Due.ssl", ":RETURN 3;\n");
			expect(await git.createBranch("gauges", undefined, "refs/tags/v1")).toEqual({ ok: false, message: "The branch gauges was not made. src/Due.ssl has changes that are not committed. Commit or stash them first." });
			expect(sh("branch", "--list", "gauges")).toBe("");
			// Stopped by something else, it says that in git's words.
			sh("checkout", "-q", "--", "src/Due.ssl");
			writeFileSync(join(root, ".git/index.lock"), "");
			expect((await git.createBranch("gauges", undefined, "refs/tags/v1")).message).toContain("index.lock");
			rmSync(join(root, ".git/index.lock"));
		});
	});

	test("[REQ-25], [REQ-31], [REQ-32] a file above the open folder that stops a step is said to be there", async () => {
		await repository(async ({ root, git, sh, put }) => {
			await git.createBranch("side");
			put("docs/a.md", "b\n");
			sh("commit", "-qam", "theirs");
			const theirs = sh("rev-parse", "HEAD").trim();
			sh("switch", "-q", "main");
			const other = "docs/a.md has changes that are not committed. Commit or stash them";
			const above = "a.md is above the folder that is open: open the whole repository for it.";
			const below = new Git(join(root, "src"));
			try {
				put("docs/a.md", "mine\n");
				expect((await below.merge("side", undefined, "commit")).message).toBe(`side was not merged. ${other} first. ${above}`);
				expect((await below.checkout("side")).message).toBe(`Could not switch. ${other}, then switch again. ${above}`);
				expect((await below.checkoutAt(theirs)).message).toBe(`Could not switch. ${other}, then switch again. ${above}`);
				sh("remote", "add", "origin", root);
				sh("update-ref", "refs/remotes/origin/far", theirs);
				expect((await below.checkout("far", undefined, "origin")).message).toBe(`Could not switch. ${other}, then switch again. ${above}`);
				expect((await git.checkout("far", undefined, "origin", true)).message).toBe("Could not switch. docs/a.md has changes that are not committed. Unlock the folder first, commit or stash them, then switch again.");
				expect((await below.createBranch("next", undefined, theirs)).message).toBe(`The branch next was not made. ${other} first. ${above}`);
				expect((await below.cherryPick(theirs)).message).toEndWith(`"theirs" was not brought over. ${other} first. ${above}`);
				await git.stash("push", "mine");
				put("docs/a.md", "mine again\n");
				expect((await below.stash("pop")).message).toBe(`The stash "mine" was not put back. ${other} first. ${above}`);
				sh("checkout", "-q", "--", "docs/a.md");
				sh("switch", "-q", "side");
				put("docs/a.md", "mine\n");
				expect((await below.revert(theirs)).message).toEndWith(`"theirs" was not reverted. ${other} first. ${above}`);
			} finally {
				below.dispose();
			}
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
			expect(await at.git.merge("pipettes")).toEqual({ ok: false, conflict: true, message: "The merge of pipettes into main is not finished: 3 files are in conflict. Settle them, then commit." });
			const files = (await at.git.status())!.files;
			expect(files.map((file) => conflictSaid(file))).toEqual([
				"Changed on both sides, and git cannot put the two together.",
				"Removed here, and changed in what comes in.",
				"Changed here, and removed in what comes in.",
			]);
			const offered = (file: (typeof files)[number]) => rowMenuEntries(file, false).includes(GIT_ACTIONS.acceptIncoming);
			expect(files.map(offered)).toEqual([true, true, true]);
			expect(offered({ ...files[0]!, twoTexts: true })).toBe(false);
			// A text has its places, and a side is taken in each of them until none is left.
			const all = (settled?: true) => rowMenuEntries({ ...files[0]!, twoTexts: true, ...(settled ? { settled } : {}) }, false).filter((each) => /^Accept all /.test(String(each)));
			expect(all()).toEqual([GIT_ACTIONS.acceptAllCurrent, GIT_ACTIONS.acceptAllIncoming, GIT_ACTIONS.acceptAllBoth]);
			expect(all(true)).toEqual([]);
			// What each side made of the text both began with. The one that removed it changed nothing in it.
			const shows = (file: (typeof files)[number]) => rowMenuEntries(file, false).filter((each) => each === GIT_ACTIONS.currentChanges || each === GIT_ACTIONS.incomingChanges);
			expect(files.map(shows)).toEqual([[GIT_ACTIONS.incomingChanges, GIT_ACTIONS.currentChanges], [GIT_ACTIONS.incomingChanges], [GIT_ACTIONS.currentChanges]]);
			const texts = (path: string) => Promise.all((["before", "here", "there"] as const).map((which) => at.git.base(path, which)));
			expect(await texts(gone)).toEqual([":RETURN 1;\n", null, ":RETURN 7;\n"]);
			expect(await texts(changed)).toEqual([":RETURN 1;\n", ":RETURN 5;\n", null]);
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

	test("[REQ-25] where the branch has nothing of its own, whether a merge commit is made is asked, unless git's setting says it", async () => {
		await repository(async ({ git, sh, put }) => {
			const parents = () => sh("rev-list", "--parents", "-n1", "HEAD").trim().split(" ").length - 1;
			await git.createBranch("pipettes");
			put("src/Due.ssl", ":RETURN 2;\n");
			sh("commit", "-qam", "two");
			await git.checkout("main");
			const before = sh("rev-parse", "HEAD");
			expect(await git.merge("pipettes")).toEqual({ ok: false, forward: true, message: "main has nothing that pipettes does not have." });
			expect(sh("rev-parse", "HEAD")).toBe(before);

			expect(await git.merge("pipettes", undefined, "commit")).toEqual({ ok: true, message: "Merged pipettes into main: 1 commit." });
			expect(parents()).toBe(2);
			expect(sh("log", "-1", "--format=%s").trim()).toBe("Merge branch 'pipettes'");

			sh("reset", "-q", "--hard", before.trim());
			expect((await git.merge("pipettes", undefined, "forward")).message).toBe("main was moved on to pipettes: 1 commit, and no merge commit.");
			expect(parents()).toBe(1);

			// The team has settled it: nothing is asked.
			sh("reset", "-q", "--hard", before.trim());
			sh("config", "merge.ff", "false");
			expect(await git.merge("pipettes")).toEqual({ ok: true, message: "Merged pipettes into main: 1 commit." });
			expect(parents()).toBe(2);
			// Or for this branch alone.
			sh("reset", "-q", "--hard", before.trim());
			sh("config", "--unset", "merge.ff");
			sh("config", "branch.main.mergeOptions", "--no-ff");
			expect(await git.merge("pipettes")).toEqual({ ok: true, message: "Merged pipettes into main: 1 commit." });
			expect(parents()).toBe(2);
		});
	});

	test("[REQ-25] a merge that git does not commit is said to be here, and one that is under way is no other's failure", async () => {
		await repository(async ({ git, sh, put, root }) => {
			await git.createBranch("pipettes");
			put("src/Due.ssl", ":RETURN 2;\n");
			sh("commit", "-qam", "two");
			await git.checkout("main");
			mkdirSync(join(root, ".git", "hooks"), { recursive: true });
			writeFileSync(join(root, ".git", "hooks", "commit-msg"), "#!/bin/sh\necho 'no ticket in it' >&2\nexit 1\n", { mode: 0o755 });
			const refused = await git.merge("pipettes", undefined, "commit");
			expect(refused).toMatchObject({ ok: false, staged: true });
			expect(refused.message).toStartWith("pipettes is merged and staged, but git did not commit it. Commit it, or give the merge up. git said: ");
			expect(refused.message).toContain("no ticket in it");
			expect((await git.status())!.files).toEqual([{ path: join(root, "src/Due.ssl"), staged: "modified", unstaged: null }]);
			expect((await git.merge("pipettes")).message).toBe("A merge is under way. Commit it or give it up first.");
		});
	});

	test("[REQ-04] a commit is chosen from the newest, with those of this branch among them however many a merge brought", async () => {
		await repository(async ({ git, sh, put, root }) => {
			let minute = 0;
			const commit = (message: string) => {
				const at = `2026-01-01T10:${String(minute++).padStart(2, "0")}:00Z`;
				put("docs/a.md", `${message}\n`);
				Bun.spawnSync(["git", "-C", root, "commit", "-qam", message], { env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
			};
			sh("commit", "-q", "--amend", "--no-edit", "--date=2026-01-01T09:00:00Z");
			commit("mine 1");
			sh("switch", "-q", "-c", "many");
			for (let n = 1; n <= 6; n++) commit(`theirs ${n}`);
			sh("switch", "-q", "main");
			sh("merge", "-q", "--no-ff", "--no-edit", "many");
			const subjects = async (toChoose: boolean) => (await git.recentLog(4, toChoose)).map((commit) => commit.subject);
			// The graph draws the lines, and has the branch's commits first.
			expect(await subjects(false)).toEqual(["Merge branch 'many'", "theirs 6", "theirs 5", "theirs 4"]);
			expect(await subjects(true)).toEqual(expect.arrayContaining(["Merge branch 'many'", "theirs 6", "mine 1"]));
			expect((await subjects(true))[0]).toBe("Merge branch 'many'");
			// A person's own settings add nothing to it, and take nothing away.
			sh("config", "log.showSignature", "true");
			sh("config", "diff.relative", "true");
			expect((await subjects(false))[0]).toBe("Merge branch 'many'");
		});
	});

	test("[REQ-08] a branch that only a remote has is listed, and going to it makes it here", async () => {
		await repository(async ({ git, sh, root }) => {
			const there = mkdtempSync(join(tmpdir(), "ssl-there-"));
			try {
				sh("clone", "-q", "--bare", root, there);
				Bun.spawnSync(["git", "-C", there, "branch", "team/labels", "main"]);
				// A remote's name can have a slash in it too, and be the beginning of another one's.
				sh("remote", "add", "lab", there);
				// A newer git refuses to add that one, and reads it where it is there from before.
				sh("config", "remote.lab/two.url", there);
				sh("config", "remote.lab/two.fetch", "+refs/heads/*:refs/remotes/lab/two/*");
				sh("fetch", "-q", "--all");
				sh("remote", "set-head", "lab", "main");
				const found = (await git.branches())!;
				expect(found.branches.map((each) => each.name)).toEqual(["main"]);
				expect(found.remote.map((each) => `${each.remote} ${each.name}`).sort()).toEqual(["lab team/labels", "lab/two team/labels"]);
				expect((await git.checkout("team/labels")).message).toBe('Local branch "team/labels" was not found.');
				expect((await git.checkout("team/labels", undefined, "nowhere")).message).toBe("There is no remote nowhere here.");
				expect((await git.checkout("team/other", undefined, "lab")).message).toBe("lab has no branch team/other any more, as last fetched.");

				expect(await git.checkout("team/labels", undefined, "lab")).toEqual({ ok: true, message: "Switched to team/labels, made here from lab/team/labels." });
				const after = (await git.branches())!;
				expect(after.current).toBe("team/labels");
				expect(after.branches[0]!.upstream).toBe("lab/team/labels");
				expect(after.remote).toEqual([]);
				await git.checkout("main");
				expect((await git.checkout("team/labels", undefined, "lab")).message).toBe("There is a branch team/labels already.");
			} finally {
				rmSync(there, { recursive: true, force: true });
			}
		});
	});

	test("[REQ-25], [REQ-12] a branch that a remote has is merged, looked at and begun at from here, as it was last fetched", async () => {
		await repository(async ({ git, sh, put, root }) => {
			const there = mkdtempSync(join(tmpdir(), "ssl-there-"));
			try {
				sh("clone", "-q", "--bare", root, there);
				sh("remote", "add", "origin", there);
				sh("switch", "-qc", "labels");
				put("src/Due.ssl", ":RETURN 2;\n");
				sh("commit", "-qam", "two");
				sh("push", "-q", "-u", "origin", "labels");
				put("docs/a.md", "b\n");
				sh("commit", "-qam", "three");
				sh("push", "-q", "origin", "labels", "labels:PLR-760");
				sh("reset", "-q", "--hard", "HEAD~1");
				sh("switch", "-q", "main");
				// The one of here is a commit behind, and the other is not here at all.
				const found = (await git.branches())!;
				expect(found.branches.map((each) => each.name)).toEqual(["main", "labels"]);
				expect(found.further).toEqual([{ name: "origin/labels", of: "labels", behind: 1 }]);
				expect(found.remote.map((each) => each.name)).toEqual(["PLR-760"]);

				const of = async (ref: string) => {
					const own = await git.ownChanges(ref);
					return own && [own.branch, own.base, own.commits, own.files.map((file) => file.path).sort().join(" ")];
				};
				expect(await of("labels")).toEqual(["labels", "main", 1, "src/Due.ssl"]);
				expect(await of("refs/remotes/origin/labels")).toEqual(["origin/labels", "main", 2, "docs/a.md src/Due.ssl"]);
				expect(await of("refs/remotes/origin/gone")).toBeNull();
				expect(await git.ownChanges("main").catch((e) => e.message)).toBe("main is the main branch, and no remote has it: there is nothing to hold it against.");
				expect((await git.commitsToPick("refs/remotes/origin/PLR-760")).map((each) => each.subject)).toEqual(["three", "two"]);

				expect((await git.merge("refs/remotes/origin/gone")).message).toBe("There is no branch origin/gone here.");
				// A branch of here that is called as the remote's one is not merged in its place.
				sh("branch", "origin/PLR-760", "main");
				expect((await git.merge("refs/remotes/origin/PLR-760", undefined, "commit")).message).toBe("Merged origin/PLR-760 into main: 2 commits.");
				expect(sh("log", "-1", "--format=%s").trim()).toBe("Merge remote-tracking branch 'origin/PLR-760'");
				// Nothing of its own any more: said of the branch it is held against.
				expect(await of("refs/remotes/origin/labels")).toEqual(["origin/labels", "main", 0, ""]);

				// Pushed without being tied to the remote's, which has gone on: it is there to be looked at all the same.
				sh("branch", "loose", "refs/remotes/origin/labels~1");
				sh("push", "-q", "origin", "refs/remotes/origin/labels:refs/heads/loose");
				sh("branch", "level", "main");
				sh("push", "-q", "origin", "level");
				const now = (await git.branches())!;
				expect(now.further).toEqual([{ name: "origin/labels", of: "labels", behind: 1 }, { name: "origin/loose", of: "loose", behind: 1 }]);
				expect(now.remote.map((each) => each.name)).toEqual(["PLR-760"]);

				expect((await git.createBranch("again", undefined, "refs/remotes/origin/labels")).ok).toBe(true);
				expect(sh("log", "-1", "--format=%s").trim()).toBe("three");
			} finally {
				rmSync(there, { recursive: true, force: true });
			}
		});
	});

	test("[REQ-12] a branch is held against the one that is checked out where none is known as the main one, and what cannot be told is said", async () => {
		await repository(async ({ git, sh, put }) => {
			sh("branch", "-m", "main", "develop");
			sh("switch", "-qc", "labels");
			put("src/Due.ssl", ":RETURN 2;\n");
			sh("commit", "-qam", "two");
			// Of the branch itself nothing is shown unasked: there is none it is known to have left.
			expect(await git.ownChanges()).toBeNull();
			sh("switch", "-q", "develop");
			expect(await git.ownChanges("labels")).toMatchObject({ branch: "labels", base: "develop", commits: 1 });
			expect(await git.ownChanges("develop").catch((e) => e.message)).toBe("No branch here is known as the main one, so there is nothing to hold develop against.");
			sh("switch", "-q", "--orphan", "papers");
			put("b.md", "b\n");
			sh("add", "-A");
			sh("commit", "-qm", "of its own");
			sh("switch", "-q", "develop");
			expect(await git.ownChanges("papers").catch((e) => e.message)).toBe("papers and develop have no commit in common, so there is nothing to compare.");
		});
		// Nothing is committed here yet, and only the remote has something.
		await repository(async ({ git, sh }) => {
			sh("update-ref", "refs/remotes/origin/main", "HEAD");
			sh("switch", "-q", "--orphan", "fresh");
			sh("branch", "-D", "main");
			expect(await git.ownChanges("refs/remotes/origin/main").catch((e) => e.message)).toBe("Nothing is committed here yet, so there is nothing to hold origin/main against.");
		});
	});

	test("[REQ-12] where the remote says that the main branch is called otherwise, the one of that name here counts as well", async () => {
		await repository(async ({ git, sh, put }) => {
			sh("branch", "-m", "main", "develop");
			sh("update-ref", "refs/remotes/origin/develop", "HEAD");
			sh("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
			const commit = (path: string) => (put(path, "x\n"), sh("add", "-A"), sh("commit", "-qm", path));
			commit("one.md"), commit("two.md");
			// Of develop itself: what its remote does not have.
			sh("config", "branch.develop.remote", "origin"), sh("config", "branch.develop.merge", "refs/heads/develop");
			sh("config", "remote.origin.url", "."), sh("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
			expect(await git.ownChanges()).toMatchObject({ branch: "develop", base: "origin/develop", commits: 2 });
			sh("switch", "-qc", "feature");
			commit("three.md");
			sh("switch", "-q", "develop");
			const found = (await git.ownChanges("feature"))!;
			expect([found.base, found.commits, found.files.map((file) => file.path)]).toEqual(["develop", 1, ["three.md"]]);
			sh("merge", "-q", "--ff-only", "feature");
			expect(await git.ownChanges("feature")).toMatchObject({ base: "develop", commits: 0 });
			// It need not follow the remote's for that.
			sh("config", "--unset", "branch.develop.merge");
			expect(await git.ownChanges()).toMatchObject({ branch: "develop", base: "origin/develop", commits: 3 });
			sh("switch", "-q", "feature");
			expect(await git.ownChanges("develop")).toMatchObject({ branch: "develop", base: "origin/develop", commits: 3 });
		});
	});

	test("[REQ-23] a pull of a branch that follows none says what the remote has by its name", async () => {
		await repository(async ({ git, sh }) => {
			sh("switch", "-qc", "pear");
			sh("config", "remote.origin.url", ".");
			expect((await git.pull()).message).toBe("The branch pear follows no branch on a remote, so there is nothing to pull.");
			// One with nothing new is not named: "Merge Branch…" does not have it either.
			sh("update-ref", "refs/remotes/origin/pear", "HEAD");
			expect((await git.pull()).message).toBe("The branch pear follows no branch on a remote, so there is nothing to pull.");
			sh("commit", "-q", "--allow-empty", "-m", "two");
			sh("update-ref", "refs/remotes/origin/pear", "HEAD");
			sh("reset", "-q", "--hard", "HEAD~1");
			expect((await git.pull()).message).toBe("The branch pear follows no branch on a remote, so there is nothing to pull. “Merge Branch…” brings in what origin/pear has.");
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
			expect(await at.git.merge("rel", undefined, "forward")).toEqual({ ok: true, message: "main was moved on to rel: 1 commit, and no merge commit." });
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

	test("[REQ-09] with the new files, all of them are put aside and come back: at the repository's top and from a folder below it", async () => {
		await repository(async ({ root, git, put, read }) => {
			const below = new Git(join(root, "src"));
			try {
				for (const [at, name] of [[git, "all"], [below, "src only"]] as const) {
					put("src/Due.ssl", ":RETURN 2;\n");
					put("src/New.ssl", ":RETURN 9;\n");
					expect(await at.stash("push", name, undefined, { untracked: true })).toEqual({ ok: true, message: `Stashed the changes of 2 files: ${name}.` });
					expect([existsSync(join(root, "src/New.ssl")), read("src/Due.ssl")]).toEqual([false, ":RETURN 1;\n"]);
					expect((await at.stash("pop")).ok).toBe(true);
					expect([read("src/New.ssl"), read("src/Due.ssl")]).toEqual([":RETURN 9;\n", ":RETURN 2;\n"]);
				}
			} finally {
				below.dispose();
			}
		});
	});

	test("[REQ-09] one stash is dropped, the one that was shown and no other, and can be had back", async () => {
		await repository(async ({ git, put, read }) => {
			for (const name of ["first", "second"]) {
				put("src/Due.ssl", `:RETURN "${name}";\n`);
				await git.stash("push", name);
			}
			const names = async () => (await git.stash("list")).entries!.map((entry) => stashName(entry.message));
			const [second, first] = (await git.stash("list")).entries!;
			expect(await names()).toEqual(["second", "first"]);
			// Somebody has stashed something since the list was shown: the same name is another one now.
			put("src/Due.ssl", ":RETURN 3;\n");
			await git.stash("push", "third");
			expect(await git.stash("drop", second!.ref, undefined, { id: second!.id })).toEqual({ ok: false, message: "The list of stashes has changed since it was shown. Nothing was dropped." });
			// Nor one from the middle: it is left where it is, and not taken out and put back on top.
			expect(await git.stash("drop", first!.ref, undefined, { id: first!.id })).toEqual({ ok: false, message: "The list of stashes has changed since it was shown. Nothing was dropped." });
			expect(await names()).toEqual(["third", "second", "first"]);
			expect(await git.stash("drop", "stash@{1}", undefined, { id: second!.id })).toEqual({ ok: true, message: 'Dropped the stash "second".' });
			expect(await names()).toEqual(["third", "first"]);
			expect(await git.stash("store", second!.message, undefined, { id: second!.id })).toEqual({ ok: true, message: 'The stash "second" is in the list again.' });
			expect(await names()).toEqual(["second", "third", "first"]);
			expect((await git.stash("pop")).ok).toBe(true);
			expect(read("src/Due.ssl")).toBe(':RETURN "second";\n');
			for (const id of [undefined, "", "--all", first!.id!.slice(0, 12)]) expect((await git.stash("drop", "stash@{0}", undefined, { id })).message).toStartWith("Invalid stash reference");
			expect(await names()).toEqual(["third", "first"]);
		});
	});

	test("[REQ-09] the status counts the stashes of the repository, the same below its top and in a worktree of it, and one that has moved is not put back", async () => {
		await repository(async ({ root, git, sh, put, read }) => {
			const wells = mkdtempSync(join(tmpdir(), "ssl-wells-"));
			sh("worktree", "add", "-q", "-b", "wells", join(wells, "wells"));
			const all = [git, new Git(join(root, "src")), new Git(join(wells, "wells"))];
			const counts = () => Promise.all(all.map(async (each) => (await each.status())!.stashes));
			try {
				expect(await counts()).toEqual([undefined, undefined, undefined]);
				for (const name of ["gauges", "snow"]) {
					put("src/Due.ssl", `:RETURN "${name}";\n`);
					await git.stash("push", name);
				}
				expect(await counts()).toEqual([2, 2, 2]);
				const [snow] = (await git.stash("list")).entries!;
				// Stashed in a terminal since the row was drawn: its place is another one's now.
				put("src/Due.ssl", ":RETURN 3;\n");
				sh("stash", "push", "-q", "-m", "rain");
				for (const how of ["apply", "pop"] as const) expect(await git.stash(how, snow!.ref, undefined, { id: snow!.id })).toEqual({ ok: false, message: "The list of stashes has changed since it was shown. Nothing was put back." });
				expect(read("src/Due.ssl")).toBe(":RETURN 1;\n");
				expect((await git.stash("pop", "stash@{1}", undefined, { id: snow!.id })).message).toBe('The stash "snow" is back in the files.');
				expect(await counts()).toEqual([2, 2, 2]);
			} finally {
				for (const each of all.slice(1)) each.dispose();
				rmSync(wells, { recursive: true, force: true });
			}
		});
	});

	test("[REQ-09] a stash made while another one is being dropped is not the one that goes", async () => {
		await repository(async ({ git, put }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			await git.stash("push", "old one");
			const [old] = (await git.stash("list")).entries!;
			put("src/Due.ssl", ":RETURN 3;\n");
			// Asked together, as from two windows: git takes them in turns, and the drop is of a place in the list.
			const [dropped] = await Promise.all([git.stash("drop", old!.ref, undefined, { id: old!.id }), git.stash("push", "precious")]);
			const left = (await git.stash("list")).entries!.map((entry) => stashName(entry.message));
			expect(left.filter((name) => name === "precious")).toHaveLength(1);
			expect(left.includes("old one")).toBe(!dropped.ok);
			expect((await git.stash("pop")).message).toContain('The stash "precious" is back');
		});
	});

	test("[REQ-09] a stash whose new file is here again says which one it kept", async () => {
		await repository(async ({ git, put, read }) => {
			put("src/Due.ssl", ":RETURN 2;\n");
			for (const name of ["a", "b"]) put(`docs/new ${name}.md`, `${name}\n`);
			await git.stash("push", "mine", undefined, { untracked: true });
			put("docs/new a.md", "another\n");
			expect(await git.stash("pop")).toEqual({ ok: false, message: 'The stash "mine" is back, but not new a.md: a file of that name is here already. The stash is kept, with what it has of it.' });
			expect([read("src/Due.ssl"), read("docs/new a.md"), read("docs/new b.md")]).toEqual([":RETURN 2;\n", "another\n", "b\n"]);
			expect((await git.stash("list")).entries).toHaveLength(1);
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

describe("one commit is brought over, and a release has its tag", () => {
	/** A bug mended on `maint` in one commit, after another commit there; `main` has gone on by itself. */
	const mended = async (at: { git: Git; sh: (...args: string[]) => string; put: (name: string, text: string) => void }, mainSays = ":RETURN 1;\n") => {
		await at.git.createBranch("maint");
		at.put("docs/b.md", "only for 5.1\n");
		at.sh("add", "-A");
		at.sh("commit", "-qm", "DEMO-1 A note for 5.1");
		at.put("src/Due.ssl", ":RETURN 2;\n");
		at.sh("commit", "-qam", "DEMO-2 The due day is right", "--author", "Ann <ann@example.com>");
		await at.git.checkout("main");
		at.put("src/Due.ssl", mainSays);
		at.put("docs/a.md", "main\n");
		at.sh("commit", "-qam", "main goes on");
	};

	test("[REQ-31] a commit of another branch is brought over with its message and who made it, and is offered last from then on", async () => {
		await repository(async (at) => {
			await mended(at);
			const there = await at.git.commitsToPick("maint");
			expect(there.map((commit) => commit.subject)).toEqual(["DEMO-2 The due day is right", "DEMO-1 A note for 5.1"]);
			const done = await at.git.cherryPick(there[0]!.sha);
			expect(done).toEqual({ ok: true, message: `Brought ${there[0]!.shortSha} "DEMO-2 The due day is right" over to main.` });
			expect(at.read("src/Due.ssl")).toBe(":RETURN 2;\n");
			expect(existsSync(join(at.root, "docs/b.md"))).toBe(false);
			expect(at.sh("log", "-1", "--format=%an|%s").trim()).toBe("Ann|DEMO-2 The due day is right");
			// By what it changes, not by its id, which is another one here.
			const left = await at.git.commitsToPick("maint");
			expect(left.map((commit) => [commit.subject, commit.brought])).toEqual([["DEMO-1 A note for 5.1", undefined], ["DEMO-2 The due day is right", true]]);
			// Asked for all the same, it leaves nothing half done.
			expect((await at.git.cherryPick(there[0]!.sha)).message).toBe(`main has what ${there[0]!.shortSha} "DEMO-2 The due day is right" changes already.`);
			expect((await at.git.status())!.merging).toBeUndefined();
			expect((await at.git.cherryPick("--abort")).ok).toBe(false);
		});
	});

	test("[REQ-31] a commit that a remote has says where it is from once it is brought over, one after the other and after a conflict, and one that is only here does not", async () => {
		await repository(async (at) => {
			const words = ["DEMO-2 The gauge at the weir is read", "DEMO-3 The tide is in metres\n\n# Chart datum\nNot the mean level.\n\nReviewed-by: Kim <kim@example.test>", "DEMO-4 The well has a cap\n\n- iron\n- locked", "DEMO-5 Not shown to anybody yet"];
			await at.git.createBranch("maint");
			const shas = words.map((said, n) => {
				at.put(n === 2 ? "src/Due.ssl" : `src/New${n}.ssl`, `:RETURN ${n + 20};\n`);
				at.sh("add", "-A");
				at.sh("commit", "-qm", said, "--author", "Ann <ann@example.com>", "--date", `2025-03-0${n + 1}T10:00:00Z`);
				return at.sh("rev-parse", "HEAD").trim();
			});
			at.sh("remote", "add", "origin", at.root);
			at.sh("update-ref", "refs/remotes/origin/maint", shas[2]!);
			await at.git.checkout("main");
			at.put("src/Due.ssl", ":RETURN 3;\n");
			at.sh("commit", "-qam", "main goes on");
			/** The last commit whole: who made it, on which day, and its words. */
			const last = () => at.sh("log", "-1", "--format=%an %as%n%B").trimEnd();
			const from = (n: number) => `(cherry picked from commit ${shas[n]})`;

			expect((await at.git.cherryPick(shas[0]!)).ok).toBe(true);
			expect(last()).toBe(`Ann 2025-03-01\n${words[0]}\n\n${from(0)}`);
			// Behind a line of the same kind there is no blank one between them. A short number is written whole.
			expect((await at.git.cherryPick(shas[1]!.slice(0, 9))).ok).toBe(true);
			expect(last()).toBe(`Ann 2025-03-02\n${words[1]}\n${from(1)}`);

			// It stands in the box while the conflict is settled, and is in the commit once.
			expect((await at.git.cherryPick(shas[2]!)).conflict).toBe(true);
			const said = (await at.git.status())!.merging!;
			expect(said).toBe(`${words[2]}\n\n${from(2)}`);
			at.put("src/Due.ssl", ":RETURN 22;\n");
			at.sh("add", "-A");
			await at.git.commit(said);
			expect(last()).toBe(`Ann 2025-03-03\n${said}`);

			expect((await at.git.cherryPick(shas[3]!)).ok).toBe(true);
			expect(last()).toBe(`Ann 2025-03-04\n${words[3]}`);
		});
	});

	test("[REQ-34] a commit is found by its number or the beginning of it on whichever branch it is, and nothing else is taken for one", async () => {
		await repository(async (at) => {
			await mended(at);
			const far = at.sh("rev-parse", "maint").trim();
			at.sh("branch", "beef12", "main");
			expect((await at.git.commitAt(far))!.subject).toBe("DEMO-2 The due day is right");
			expect((await at.git.commitAt(far.slice(0, 8).toUpperCase()))!.sha).toBe(far);
			expect(await Promise.all([far.slice(0, 3), "beef12", "maint", "--all", "0".repeat(40), ""].map((id) => at.git.commitAt(id)))).toEqual([null, null, null, null, null, null]);
		});
	});

	test("[REQ-32] a commit is taken back into the staged changes, beside what is changed elsewhere, and is committed or given up", async () => {
		await repository(async (at) => {
			at.put("src/Due.ssl", ":RETURN 1;\n");
			at.put("docs/a.md", "a\n");
			at.sh("add", "-A");
			at.sh("commit", "-qm", "DEMO-1 The first");
			at.put("src/Due.ssl", ":RETURN 2;\n");
			at.sh("commit", "-qam", "DEMO-2 The due day is right");
			const sha = at.sh("rev-parse", "HEAD").trim();
			at.put("docs/a.md", "goes on\n");
			at.sh("commit", "-qam", "DEMO-3 It goes on");
			const count = () => at.sh("rev-list", "--count", "HEAD").trim();
			const before = count();

			at.put("docs/a.md", "beside\n");
			at.sh("add", "-A");
			expect((await at.git.revert(sha)).message).toContain("there are staged changes, which would go into the same commit");
			at.sh("restore", "--staged", "docs/a.md");

			const done = await at.git.revert(sha);
			expect([done.ok, done.message]).toEqual([true, `What ${sha.slice(0, 7)} "DEMO-2 The due day is right" did is taken back and staged. Look at it, then commit.`]);
			// Nothing is committed yet, and what was changed beside it is not among it.
			expect(count()).toBe(before);
			expect([at.read("src/Due.ssl"), at.read("docs/a.md")]).toEqual([":RETURN 1;\n", "beside\n"]);
			expect(at.sh("diff", "--cached", "--name-only").trim()).toBe("src/Due.ssl");
			let status = (await at.git.status())!;
			expect([status.step, branchLabel(status)]).toEqual(["revert", "main, reverting"]);
			expect(stepMessage(status, ["DEMO-9"])).toBe(`DEMO-2 Revert "The due day is right"\n\nThis reverts commit ${sha}.`);
			expect(stepMessage(status, ["OTHER-1"])).toStartWith('Revert "DEMO-2 The due day is right"');
			expect((await at.git.revert(sha)).message).toBe("A revert is under way. Commit it or give it up first.");

			expect((await at.git.abortMerge()).ok).toBe(true);
			expect([at.read("src/Due.ssl"), at.read("docs/a.md")]).toEqual([":RETURN 2;\n", "beside\n"]);

			await at.git.revert(sha);
			status = (await at.git.status())!;
			await at.git.commit(stepMessage(status, ["DEMO-9"])!);
			expect(at.sh("log", "-1", "--format=%s").trim()).toBe('DEMO-2 Revert "The due day is right"');
			expect((await at.git.status())!.step).toBeUndefined();
			// It is gone already: nothing is left half done.
			expect((await at.git.revert(sha)).message).toBe(`Nothing of what ${sha.slice(0, 7)} "DEMO-2 The due day is right" did is here any more.`);
			expect([(await at.git.status())!.step, at.read("docs/a.md")]).toEqual([undefined, "beside\n"]);
			expect((await at.git.revert("--abort")).ok).toBe(false);
		});
	});

	test("[REQ-31] one that was taken back since can be brought over again, and a branch that is gone is not one with nothing to bring", async () => {
		await repository(async (at) => {
			await mended(at);
			const [mend] = await at.git.commitsToPick("maint");
			await at.git.cherryPick(mend!.sha);
			await at.git.revert(at.sh("rev-parse", "HEAD").trim());
			await at.git.commit("DEMO-2 Not yet");
			expect(at.read("src/Due.ssl")).toBe(":RETURN 1;\n");
			const again = (await at.git.commitsToPick("maint")).find((commit) => commit.brought)!;
			expect((await at.git.cherryPick(again.sha)).ok).toBe(true);
			expect(at.read("src/Due.ssl")).toBe(":RETURN 2;\n");
			at.sh("branch", "-D", "maint");
			await expect(at.git.commitsToPick("maint")).rejects.toThrow("There is no branch maint here.");
		});
	});

	test("[REQ-26], [REQ-32] a revert is given up also after its files were changed again, and what was staged beside it is staged again when git refuses", async () => {
		await repository(async (at) => {
			await mended(at, ":RETURN 3;\n");
			const sha = at.sh("rev-parse", "HEAD").trim();
			await at.git.revert(sha);
			at.put("src/Due.ssl", ":RETURN 77;\n");
			at.put("src/Sheet.ssl", ":RETURN 8;\n");
			at.sh("add", "src/Sheet.ssl");
			at.put("src/Sheet.ssl", ":RETURN 9;\n");
			const staged = () => at.sh("diff", "--cached");
			const was = staged();
			// Something git trips over: the lock of another git, there from the moment its files are looked at.
			const refused = await at.git.abortMerge(() => writeFileSync(join(at.root, ".git", "index.lock"), ""));
			expect(refused.message).toContain("could not be given up");
			rmSync(join(at.root, ".git", "index.lock"));
			expect(staged()).toBe(was);
			expect((await at.git.abortMerge()).message).toBe("The revert was given up: its files are as they were before it. What you changed in Sheet.ssl is still there.");
			expect([at.read("src/Due.ssl"), at.read("docs/a.md"), at.read("src/Sheet.ssl")]).toEqual([":RETURN 3;\n", "main\n", ":RETURN 9;\n"]);
			expect((await at.git.status())!.step).toBeUndefined();
		});
	});

	test("[REQ-26] a revert of a merge that a terminal began is not said to be given up", async () => {
		await repository(async (at) => {
			await mended(at);
			at.sh("merge", "-q", "--no-edit", "maint");
			at.sh("revert", "--no-commit", "-m", "1", "HEAD");
			const was = at.sh("status", "--porcelain");
			const said = await at.git.abortMerge();
			expect(said).toEqual({ ok: false, message: "This revert is of a merge, and was begun in a terminal. Commit it, or give it up there: git revert --abort" });
			expect([at.sh("status", "--porcelain"), (await at.git.status())!.step]).toEqual([was, "revert"]);
		});
	});

	test("[REQ-26], [REQ-31] of several commits a terminal brings over, those that are made stay when the rest is given up, and those to come are told", async () => {
		const three = async (at: Parameters<Parameters<typeof repository>[0]>[0]) => {
			await at.git.createBranch("maint");
			for (const [file, text, message] of [["docs/b.md", "b\n", "A"], ["src/Due.ssl", ":RETURN 2;\n", "#42 B"], ["docs/c.md", "c\n", "C"]] as const) {
				at.put(file, text);
				at.sh("add", "-A");
				at.sh("commit", "-qm", `${message}\n\n# of it\nThe body`);
			}
			await at.git.checkout("main");
			at.put("src/Due.ssl", ":RETURN 3;\n");
			at.sh("commit", "-qam", "main goes on");
			at.sh("cherry-pick", "main..maint");
		};
		await repository(async (at) => {
			await three(at);
			const status = (await at.git.status())!;
			// A line that begins with "#" is the message's own, and git's list of conflicts is not.
			expect([status.step, status.toCome, status.between, status.merging]).toEqual(["cherry-pick", 1, undefined, "#42 B\n\n# of it\nThe body"]);
			expect((await at.git.abortMerge()).message).toBe("The cherry-pick was given up: its files are as they were before it. The commit still to come is left out, and those before stay.");
			expect(at.sh("log", "-2", "--format=%s").trim()).toBe("A\nmain goes on");
			expect([at.read("src/Due.ssl"), (await at.git.status())!.step, at.sh("status")]).toEqual([":RETURN 3;\n", undefined, expect.not.stringContaining("cherry-pick")]);
		});
		await repository(async (at) => {
			await three(at);
			at.put("src/Due.ssl", ":RETURN 5;\n");
			at.sh("add", "-A");
			await at.git.commit((await at.git.status())!.merging!);
			expect(await at.git.messageOf(at.sh("rev-parse", "HEAD").trim())).toBe("#42 B\n\n# of it\nThe body");
			let status = (await at.git.status())!;
			expect([status.step, status.toCome, status.between]).toEqual(["cherry-pick", 1, true]);
			expect(commitProblem(status, "x")).toBe("One more commit is to come, as begun in a terminal. Run git cherry-pick --continue there, or choose Abort Cherry-Pick in the menu of Source control");
			// What is changed by then is a commit like any other.
			at.put("docs/a.md", "beside\n");
			status = (await at.git.status())!;
			expect(commitProblem(status, "x")).toBe(NOTHING_STAGED);
			expect((await at.git.abortMerge()).message).toBe("The cherry-pick was given up. The commit still to come is left out, and those before stay.");
			expect([at.read("docs/a.md"), at.sh("log", "-1", "--format=%s").trim(), (await at.git.status())!.step]).toEqual(["beside\n", "#42 B", undefined]);
		});
		await repository(async (at) => {
			await three(at);
			at.put("src/Due.ssl", ":RETURN 5;\n");
			at.sh("add", "-A");
			await at.git.commit("B");
			at.sh("cherry-pick", "--continue");
			expect([at.sh("log", "-1", "--format=%s").trim(), (await at.git.status())!.step]).toEqual(["C", undefined]);
		});
	});

	test("[REQ-31] a commit that git could not make is said to be staged, and one of which nothing is left takes no other file along", async () => {
		await repository(async (at) => {
			await mended(at);
			const [mend] = await at.git.commitsToPick("maint");
			at.put(".git/hooks/prepare-commit-msg", "#!/bin/sh\nexit 1\n");
			chmodSync(join(at.root, ".git/hooks/prepare-commit-msg"), 0o755);
			const stop = await at.git.cherryPick(mend!.sha);
			expect([stop.ok, stop.staged, stop.conflict]).toEqual([false, true, undefined]);
			expect(stop.message).toContain("is here and staged, but git did not commit it");
			expect((await at.git.status())!.step).toBe("cherry-pick");
		});
		await repository(async (at) => {
			await mended(at, ":RETURN 3;\n");
			const [mend] = await at.git.commitsToPick("maint");
			at.put("docs/a.md", "beside\n");
			await at.git.cherryPick(mend!.sha);
			at.sh("checkout", "--ours", "--", "src/Due.ssl");
			at.sh("add", "src/Due.ssl");
			const status = (await at.git.status())!;
			const problem = commitProblem(status, status.merging!);
			expect(problem).toBe("Nothing of it is staged. Stage what belongs to it, or choose Abort Cherry-Pick in the menu of Source control to go on without it");
			expect(commitAsks(status, status.merging!, problem)).toBe("");
		});
	});

	test("[REQ-31], [REQ-32] a conflict above the open folder is said to be there", async () => {
		await repository(async (at) => {
			await mended(at, ":RETURN 3;\n");
			const below = new Git(join(at.root, "docs"));
			try {
				const [mend] = await below.commitsToPick("maint");
				expect((await below.cherryPick(mend!.sha)).message).toEndWith("Due.ssl is above the folder that is open: open the whole repository for it.");
			} finally {
				below.dispose();
			}
		});
	});

	test("[REQ-32], [REQ-26] a commit whose lines were changed since stops at a conflict, and a merge is not reverted", async () => {
		await repository(async (at) => {
			await mended(at, ":RETURN 3;\n");
			at.put("src/Due.ssl", ":RETURN 4;\n");
			at.sh("commit", "-qam", "DEMO-4 Four");
			const before = at.sh("rev-parse", "HEAD~1").trim();
			at.put("src/Due.ssl", ":RETURN 5;\n");
			const barred = await at.git.revert(before);
			expect([barred.ok, barred.conflict, barred.message.slice(barred.message.indexOf(" was not"))]).toEqual([false, undefined, " was not reverted. src/Due.ssl has changes that are not committed. Commit or stash them first."]);
			at.sh("checkout", "--", "src/Due.ssl");
			const stop = await at.git.revert(before);
			expect([stop.ok, stop.conflict]).toEqual([false, true]);
			expect(stop.message).toContain("Due.ssl is in conflict. Settle it, then commit.");
			expect((await at.git.status())!.step).toBe("revert");
			await at.git.abortMerge();
			expect(at.read("src/Due.ssl")).toBe(":RETURN 4;\n");
			at.sh("merge", "-q", "-s", "ours", "--no-edit", "maint");
			expect((await at.git.revert(at.sh("rev-parse", "HEAD").trim())).message).toContain("is a merge. Revert its commits one by one.");
		});
	});

	test("[REQ-31], [REQ-26] a commit brought over that stops at a conflict has its message ready, is committed or given up, and what is changed beside it stays", async () => {
		await repository(async (at) => {
			await mended(at, ":RETURN 3;\n");
			const [mend] = await at.git.commitsToPick("maint");
			at.put("src/Due.ssl", ":RETURN 4;\n");
			expect((await at.git.cherryPick(mend!.sha)).message).toBe(`${mend!.shortSha} "DEMO-2 The due day is right" was not brought over. src/Due.ssl has changes that are not committed. Commit or stash them first.`);
			at.sh("add", "src/Due.ssl");
			expect((await at.git.cherryPick(mend!.sha)).message).toBe(`${mend!.shortSha} "DEMO-2 The due day is right" was not brought over. There are changes here that are not committed. Commit or stash them first.`);
			at.sh("reset", "-q");
			at.sh("checkout", "--", "src/Due.ssl");

			const stop = await at.git.cherryPick(mend!.sha);
			expect(stop.conflict).toBe(true);
			expect(stop.message).toContain("Due.ssl is in conflict. Settle it, then commit.");
			let status = (await at.git.status())!;
			expect([status.merging, status.step]).toEqual(["DEMO-2 The due day is right", "cherry-pick"]);
			expect(branchLabel(status)).toBe("main, cherry-picking");
			expect((await at.git.cherryPick(mend!.sha)).message).toBe("A cherry-pick is under way. Commit it or give it up first.");

			at.put("docs/a.md", "beside\n");
			at.sh("add", "docs/a.md");
			expect((await at.git.abortMerge()).message).toBe("The cherry-pick was given up: its files are as they were before it. What you changed in a.md is still there.");
			expect([at.read("src/Due.ssl"), at.read("docs/a.md")]).toEqual([":RETURN 3;\n", "beside\n"]);
			expect((await at.git.status())!.step).toBeUndefined();
			at.sh("checkout", "--", "docs/a.md");

			await at.git.cherryPick(mend!.sha);
			// Settled for what was here: there is no commit in it, unlike in a merge.
			at.put("src/Due.ssl", ":RETURN 3;\n");
			at.sh("add", "-A");
			status = (await at.git.status())!;
			expect(commitProblem(status, status.merging!)).toContain("Nothing of it is left to commit here. To go on without it, choose Abort Cherry-Pick");
			at.put("src/Due.ssl", ":RETURN 2;\n");
			at.sh("add", "-A");
			status = (await at.git.status())!;
			expect(commitProblem(status, status.merging!)).toBe("");
			await at.git.commit(status.merging!);
			expect(at.sh("log", "-1", "--format=%an|%s").trim()).toBe("Ann|DEMO-2 The due day is right");
			expect((await at.git.status())!.merging).toBeUndefined();
		});
	});

	test("[REQ-30] a tag names a commit once, goes to the remote when asked, and a branch begins at it", async () => {
		await repository(async (at) => {
			await mended(at);
			const [mend] = await at.git.commitsToPick("maint");
			expect(await at.git.createTag("release-5.1.1", mend!.sha)).toEqual({ ok: true, message: `Tagged ${mend!.shortSha} "DEMO-2 The due day is right" as release-5.1.1.` });
			expect((await at.git.createTag("release-5.1.1")).message).toBe("There is a tag release-5.1.1 already.");
			expect((await at.git.createTag("-d")).ok).toBe(false);
			expect((await at.git.createTag("two words")).ok).toBe(false);
			expect((await at.git.createTag("last")).message).toContain('"main goes on"');
			expect(at.sh("rev-parse", "release-5.1.1").trim()).toBe(mend!.sha);

			expect((await at.git.pushTag("last")).message).toContain("no remote yet");
			const remote = mkdtempSync(join(tmpdir(), "ssl-remote-"));
			try {
				Bun.spawnSync(["git", "init", "-q", "--bare", remote]);
				at.sh("remote", "add", "origin", remote);
				expect((await at.git.pushTag("last")).message).toBe("Pushed the tag last to origin.");
				expect(at.sh("ls-remote", "--tags", "origin")).toContain("refs/tags/last");
				expect(at.sh("ls-remote", "--tags", "origin")).not.toContain("release");
				expect((await at.git.pushTag("last")).message).toBe("origin has the tag last already.");
				expect((await at.git.deleteTag("last")).message).toStartWith("Removed the tag last, which was at ");
				await at.git.createTag("last", mend!.sha);
				expect((await at.git.pushTag("last")).message).toBe("origin has a tag last already, at another commit. It was left as it is.");
			} finally {
				rmSync(remote, { recursive: true, force: true });
			}

			expect((await at.git.createBranch("maint-5.1.1", undefined, "refs/tags/release-5.1.1")).message).toBe("Made the branch maint-5.1.1 and switched to it.");
			expect(at.sh("rev-parse", "HEAD").trim()).toBe(mend!.sha);
			expect((await at.git.createBranch("other", undefined, "--orphan")).ok).toBe(false);
		});
	});

	test("[REQ-30] a tag with words says who made it and why, word for word, and one without is only a name", async () => {
		await repository(async (at) => {
			at.put("a.ssl", ":RETURN 1;\n");
			at.sh("add", "-A");
			at.sh("commit", "-qm", "one");
			expect((await at.git.createTag("v1", undefined, undefined, "  ")).ok).toBe(true);
			expect((await at.git.createTag("v2", undefined, undefined, "The first release\n\n#12 is in it\n")).ok).toBe(true);
			expect(["v1", "v2"].map((tag) => at.sh("cat-file", "-t", tag).trim())).toEqual(["commit", "tag"]);
			expect(at.sh("cat-file", "-p", "v2").split("\n\n").slice(1).join("\n\n").trim()).toBe("The first release\n\n#12 is in it");
			// Both are listed at the commit, which is in the history; the tag with words has an id of its own, which is not.
			const head = at.sh("rev-parse", "--short", "HEAD").trim();
			expect((await at.git.tags()).map(({ name, sha }) => [name, sha]).sort()).toEqual([["v1", head], ["v2", head]]);
		});
	});

	test("[REQ-04] the graph has the commits a merge brought too, each before its parents, and the merge has their files", async () => {
		await repository(async ({ git, sh, put }) => {
			await git.createBranch("labels");
			for (const n of [2, 3]) {
				put("src/Due.ssl", `:RETURN ${n};\n`);
				sh("commit", "-qam", `label ${n}`);
			}
			await git.checkout("main");
			put("docs/a.md", "b\n");
			sh("commit", "-qam", "words");
			await git.merge("labels");
			const log = await git.recentLog(10);
			expect(log.map((each) => each.subject)).toEqual(["Merge branch 'labels'", "label 3", "label 2", "words", "one"]);
			expect(log[0]!.files.map((each) => each.path)).toEqual(["src/Due.ssl"]);
			expect(log[0]!.parents).toEqual([log[3]!.sha, log[1]!.sha]);
			const rows = commitLanes(log);
			expect(rows.map((row) => [row.at, row.lanes])).toEqual([[0, 2], [1, 2], [1, 2], [0, 2], [0, 2]]);
		});
	});

	test("[REQ-04] what a branch brings is told as one change against the main one, and on that one against its remote", async () => {
		await repository(async ({ git, sh, put, root }) => {
			// Without a remote the main branch has nothing to be compared with.
			expect(await git.ownChanges()).toBeNull();
			const left = sh("rev-parse", "HEAD").trim();
			await git.createBranch("labels");
			put("src/Due.ssl", ":RETURN 2;\n");
			put("src/Label.ssl", ":RETURN 5;\n");
			sh("add", "-A");
			sh("commit", "-qm", "two");
			// One commit is the first row of the graph already.
			expect(await git.ownChanges()).toBeNull();
			put("src/Due.ssl", ":RETURN 3;\n");
			sh("mv", "src/Sheet.ssl", "src/Paper.ssl");
			sh("commit", "-qam", "three");
			sh("switch", "-q", "main");
			put("docs/a.md", "b\n");
			sh("commit", "-qam", "words");
			sh("switch", "-q", "labels");
			const own = (await git.ownChanges())!;
			expect(own).toMatchObject({ branch: "labels", base: "main", since: left, commits: 2 });
			expect(own.files.map((file) => `${file.status[0]} ${file.path}`).sort()).toEqual(["A src/Label.ssl", "M src/Due.ssl", "R src/Paper.ssl"]);
			// A file of it from before the first commit to after the last one, under its old name too.
			expect(await git.commitFile(join(root, "src/Due.ssl"), own.sha, "src/Due.ssl", own.since)).toEqual({ before: ":RETURN 1;\n", after: ":RETURN 3;\n" });
			expect(await git.commitFile(join(root, "src/Paper.ssl"), own.sha, "src/Paper.ssl", own.since)).toEqual({ before: ":RETURN 1;\n", after: ":RETURN 1;\n" });
			expect(await git.commitFile(join(root, "src/Label.ssl"), own.sha, "src/Label.ssl", own.since)).toEqual({ before: null, after: ":RETURN 5;\n" });

			const there = mkdtempSync(join(tmpdir(), "ssl-there-"));
			try {
				sh("clone", "-q", "--bare", root, there);
				sh("remote", "add", "origin", there);
				sh("fetch", "-q", "origin");
				sh("switch", "-q", "main");
				sh("branch", "-q", "--set-upstream-to=origin/main");
				expect(await git.ownChanges()).toBeNull();
				sh("merge", "-q", "--no-ff", "--no-edit", "labels");
				expect(await git.ownChanges()).toMatchObject({ branch: "main", base: "origin/main", commits: 3 });
				// A branch that begins at a newer origin/main did not make what is new there.
				sh("push", "-q", "origin", "main");
				sh("switch", "-q", "--no-track", "-c", "next", "origin/main");
				sh("branch", "-qf", "main", left);
				put("docs/a.md", "c\n");
				sh("commit", "-qam", "four");
				put("docs/a.md", "d\n");
				sh("commit", "-qam", "five");
				expect(await git.ownChanges()).toMatchObject({ branch: "next", base: "origin/main", commits: 2 });
				sh("switch", "-q", "--detach");
				expect(await git.ownChanges()).toBeNull();
			} finally {
				rmSync(there, { recursive: true, force: true });
			}
		});
	});

	test("[REQ-04] the graph gives as many commits as are asked for", async () => {
		await repository(async (at) => {
			// All in one run of git: a run for each takes Windows half a minute.
			const commits = Array.from({ length: 130 }, (_, n) => `commit refs/heads/main\ncommitter T <t@example.com> ${1_800_000_000 + n} +0000\ndata ${`n${n}`.length}\nn${n}\n${n ? "" : "from refs/heads/main^0\n"}\n`);
			expect(Bun.spawnSync(["git", "-C", at.root, "fast-import", "--quiet"], { stdin: Buffer.from(commits.join("")) }).exitCode).toBe(0);
			expect(at.sh("rev-list", "--count", "HEAD").trim()).toBe("131");
			expect((await at.git.recentLog(26)).length).toBe(26);
			expect((await at.git.recentLog(126)).length).toBe(126);
		});
	});
});
