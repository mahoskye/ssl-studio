import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode } from "../src/bun/encoding";
import { Git } from "../src/bun/git";
import { changeAt, chosenOf, fitTexts, partChange, partsBetween, sameLines, turned, withChanges } from "../src/shared/stageParts";

const changesOf = (before: string, after: string) => partsBetween(before, after)!;

describe("the text git holds, with a part of the changes in it", () => {
	const before = "one\ntwo\nthree\nfour\nfive\n";
	const after = "one\nTWO\nthree\nfour\nfour and a half\nfive\nsix\n";

	test("[REQ-27] all of the changes make the other text, none of them leave it, and one is made by itself", () => {
		const changes = changesOf(before, after);
		expect(changes).toHaveLength(3);
		expect(withChanges(before, after, changes)).toBe(after);
		expect(withChanges(before, after, [])).toBe(before);
		expect(withChanges(before, after, [changes[1]!])).toBe("one\ntwo\nthree\nfour\nfour and a half\nfive\n");
		// Taken out of what is staged, the others stay.
		expect(withChanges(after, before, turned([changes[0]!]))).toBe("one\ntwo\nthree\nfour\nfour and a half\nfive\nsix\n");
	});

	test("[REQ-27] line ends stay as git has them, and a last line without one is neither given one nor joined to the next", () => {
		const windows = after.replaceAll("\n", "\r\n");
		const changes = changesOf(before, windows);
		expect(withChanges(before, windows, [changes[0]!])).toBe("one\nTWO\nthree\nfour\nfive\n");
		expect(withChanges(before.replaceAll("\n", "\r\n"), after, [changes[2]!])).toBe("one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n");
		for (const [a, b] of [["a\nb", "a\nb\nc"], ["a\nb\n", "a\nb"], ["a\nb", "a\nb\n"], ["a", ""], ["", "a\nb\n"], ["a\r\nb\nc", "a\r\nB\nc\r\nd"], ["a\nb", "a"]] as const) {
			const all = changesOf(a, b);
			expect(withChanges(a, b, all)).toBe(b);
			expect(sameLines(withChanges(b, a, turned(all)), a)).toBe(true);
		}
	});

	test("[REQ-27] the lines chosen say which part: a line of a changed block, the whole of one that is only gone", () => {
		const changes = changesOf("a\nb\nc\nd\ne\n", "a\nB\nC\nD\ne\n");
		expect(changes).toEqual([{ from: 2, fromEnd: 5, to: 2, toEnd: 5 }]);
		expect(withChanges("a\nb\nc\nd\ne\n", "a\nB\nC\nD\ne\n", chosenOf(changes, { first: 3, last: 3, side: "after" }))).toBe("a\nb\nC\nd\ne\n");
		const gone = changesOf("a\nb\nc\nd\n", "a\nd\n");
		expect(changeAt(gone, 1)).toEqual(gone[0]);
		expect(changeAt(gone, 3)).toBeUndefined();
		// In the side that still has them, the lines that are gone are chosen one by one.
		expect(withChanges("a\nb\nc\nd\n", "a\nd\n", chosenOf(gone, { first: 2, last: 2, side: "before" }))).toBe("a\nc\nd\n");
		expect(chosenOf(changesOf(before, after), { first: 3, last: 4, side: "after" })).toEqual([]);
		expect(partChange({ originalStartLineNumber: 2, originalEndLineNumber: 3, modifiedStartLineNumber: 1, modifiedEndLineNumber: 0 })).toEqual({ from: 2, fromEnd: 4, to: 2, toEnd: 2 });
	});

	test("[REQ-27] the changes of a text before do not fit the one after it", () => {
		const changes = changesOf(before, after);
		expect(fitTexts(changes, before, after)).toBe(true);
		// One that was staged is none any more, also where the rest still stands in the same lines.
		expect(fitTexts(changes, withChanges(before, after, [changes[0]!]), after)).toBe(false);
		expect(fitTexts([{ from: 2, fromEnd: 3, to: 2, toEnd: 3 }], "a\nb\n", "a\nB\n")).toBe(true);
		expect(fitTexts([{ from: 1, fromEnd: 2, to: 1, toEnd: 2 }, { from: 2, fromEnd: 3, to: 2, toEnd: 3 }], "A\nb\n", "A\nB\n")).toBe(false);
		expect(fitTexts(changes, withChanges(before, after, [changes[1]!]), after)).toBe(false);
		expect(fitTexts([], before, after)).toBe(false);
	});

	test("[REQ-27] line numbers that are not in the text are refused, not guessed at", () => {
		expect(() => withChanges("a\n", "b\n", [{ from: 5, fromEnd: 6, to: 1, toEnd: 2 }])).toThrow("not in the file as it is");
	});
});

/** A repository with one commit of one file. */
async function repository(first: string | Uint8Array, run: (at: { git: Git; path: string; sh: (...args: string[]) => string; put: (text: string | Uint8Array) => void; held: (from?: string) => string }) => Promise<void>, settings: Record<string, string> = {}) {
	const root = mkdtempSync(join(tmpdir(), "ssl-parts-"));
	const path = join(root, "Tests.ssl");
	const sh = (...args: string[]) => {
		const ran = Bun.spawnSync(["git", "-C", root, ...args]);
		return Buffer.from(ran.stdout).toString("latin1");
	};
	const put = (text: string | Uint8Array) => writeFileSync(path, text);
	sh("init", "-q", "-b", "main");
	for (const [key, value] of Object.entries({ "user.name": "T", "user.email": "t@example.com", "core.autocrlf": "false", ...settings })) sh("config", key, value);
	put(first);
	sh("add", "-A");
	sh("commit", "-qm", "one");
	const git = new Git(root);
	try {
		await run({ git, path, sh, put, held: (from = "") => sh("cat-file", "blob", `${from}:Tests.ssl`) });
	} finally {
		git.dispose();
		rmSync(root, { recursive: true, force: true });
	}
}

describe("a part of a file's changes is staged", () => {
	const before = "one\ntwo\nthree\nfour\n";
	const after = "ONE\ntwo\nthree\nFOUR\n";

	test("[REQ-27] one change goes into the next commit, the rest and the file in the folder stay, and it is taken out again", async () => {
		await repository(before, async ({ git, path, put, held }) => {
			put(after);
			const changes = changesOf(before, after);
			await git.stageParts(path, { original: before, proposed: after, changes: [changes[1]!] });
			expect(held()).toBe("one\ntwo\nthree\nFOUR\n");
			expect(readFileSync(path, "utf8")).toBe(after);
			expect((await git.status())!.files[0]).toMatchObject({ staged: "modified", unstaged: "modified" });
			await git.commit("the second change");
			expect(held("HEAD")).toBe("one\ntwo\nthree\nFOUR\n");
			await git.stage([path]);
			const staged = changesOf(held("HEAD"), after);
			await git.stageParts(path, { unstage: true, original: held("HEAD"), proposed: after, changes: staged });
			expect(held()).toBe(held("HEAD"));
			expect(readFileSync(path, "utf8")).toBe(after);
		});
	});

	test("[REQ-27] where the file or what is staged is another by now it is refused, and nothing is staged", async () => {
		await repository(before, async ({ git, path, put, held }) => {
			put(`zero\n${after}`);
			const parts = { original: before, proposed: after, changes: changesOf(before, after) };
			await expect(git.stageParts(path, parts)).rejects.toThrow("Tests.ssl has changed since this was shown");
			put(after);
			await expect(git.stageParts(path, { ...parts, original: "x\n" })).rejects.toThrow("has changed since this was shown");
			expect(held()).toBe(before);
			put(new Uint8Array([0, 1, 2, 0]));
			await expect(git.stageParts(path, parts)).rejects.toThrow("is not text");
			rmSync(path);
			await expect(git.stageParts(path, parts)).rejects.toThrow("no longer in the folder");
			expect(held()).toBe(before);
		});
	});

	test("[REQ-27] a file with Windows line ends that git keeps with plain ones is staged with plain ones", async () => {
		await repository(before.replaceAll("\n", "\r\n"), async ({ git, path, put, held }) => {
			expect(held()).toBe(before);
			const now = after.replaceAll("\n", "\r\n");
			put(now);
			await git.stageParts(path, { original: before, proposed: after, changes: [changesOf(before, after)[0]!] });
			expect(held()).toBe("ONE\ntwo\nthree\nfour\n");
			await git.stageParts(path, { original: held(), proposed: now, changes: changesOf(held(), now) });
			expect(held()).toBe(after);
			expect((await git.status())!.files).toEqual([expect.objectContaining({ staged: "modified", unstaged: null })]);
		}, { "core.autocrlf": "true" });
	});

	test("[REQ-27] where git's text has no line end to go by, git is asked which it would write", async () => {
		const now = "a\r\nb\r\nc\r\n";
		for (const [autocrlf, held] of [["true", "a\nb\nc\n"], ["false", now]] as const)
			for (const first of ["a", ""])
				await repository(first, async (at) => {
					at.put(now);
					await at.git.stageParts(at.path, { original: first, proposed: now, changes: changesOf(first, now) });
					expect(at.held()).toBe(held);
				}, { "core.autocrlf": autocrlf });
	});

	test("[REQ-27] letters of the Windows encoding stay what they were, also where git's text had none before", async () => {
		const old = "/* Prufer;\nx\ny\n";
		const now = "/* Prüfer;\nx\nÄ\n";
		await repository(old, async ({ git, path, put, held }) => {
			put(encode(now, "windows-1252"));
			await git.stageParts(path, { original: old, proposed: now, changes: [changesOf(old, now)[0]!] });
			expect(held()).toBe("/* Prüfer;\nx\ny\n");
			// The same text in UTF-8 now: its lines are not put among those of the other encoding.
			put(now);
			await expect(git.stageParts(path, { original: "/* Prüfer;\nx\ny\n", proposed: now, changes: changesOf("/* Prüfer;\nx\ny\n", now) })).rejects.toThrow("another encoding");
		});
	});

	test("[REQ-27] of a new file that is staged a part is taken out, and all of it takes the file out", async () => {
		await repository(before, async ({ git, path, sh }) => {
			const fresh = join(path, "..", "New.ssl");
			writeFileSync(fresh, "a\nb\nc\n");
			await expect(git.stageParts(fresh, { original: "", proposed: "a\nb\nc\n", changes: changesOf("", "a\nb\nc\n") })).rejects.toThrow("stage the file whole");
			await git.stage([fresh]);
			await git.stageParts(fresh, { unstage: true, original: "", proposed: "a\nb\nc\n", changes: [{ from: 2, fromEnd: 2, to: 2, toEnd: 3 }] });
			expect(sh("cat-file", "blob", ":New.ssl")).toBe("a\nc\n");
			await git.stageParts(fresh, { unstage: true, original: "", proposed: "a\nc\n", changes: [{ from: 1, fromEnd: 2, to: 1, toEnd: 4 }] });
			expect((await git.status())!.files).toEqual([expect.objectContaining({ staged: null, unstaged: "untracked" })]);
			expect(readFileSync(fresh, "utf8")).toBe("a\nb\nc\n");
		});
	});
});
