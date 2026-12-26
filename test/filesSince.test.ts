// The files that changed since a tag, a branch or a commit, with their tickets (ADR 0087): what git answers, in a
// repository made here, and what is made of it.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Git } from "../src/bun/git";
import { filesCsv, filesWithTickets, ticketsNamed } from "../src/shared/filesSince";
import { removeFolder } from "./removeFolder";

type At = { root: string; git: Git; sh(...args: string[]): string; put(path: string, text: string): void; commit(message: string): void };

async function repository(run: (at: At) => Promise<void>, below = "") {
	const top = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-studio-since-")));
	const root = join(top, below);
	mkdirSync(root, { recursive: true });
	const sh = (...args: string[]) => {
		const ran = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd: top });
		if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr.toString()}${ran.stdout.toString()}`);
		return ran.stdout.toString();
	};
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(top, path)), { recursive: true });
		writeFileSync(join(top, path), text);
	};
	sh("init", "-q", "-b", "main");
	const git = new Git(root);
	try {
		await run({ root: top, git, sh, put, commit: (message) => void (sh("add", "-A"), sh("commit", "-q", "-m", message)) });
	} finally {
		await git.dispose();
		await removeFolder(top);
	}
}

describe("the tickets a commit names", () => {
	test("[REQ-29] in its whole message, each once, and a standard's name is none unless the project has such tickets", () => {
		expect(ticketsNamed("MET-104: Round as the balance does\n\nAlso closes MET-9, and MET-104 again.")).toEqual(["MET-104", "MET-9"]);
		expect(ticketsNamed("Save as UTF-8 and check SHA-256, ISO-17025")).toEqual([]);
		expect(ticketsNamed("ISO-12: Say the range", ["ISO-3"])).toEqual(["ISO-12"]);
		expect(ticketsNamed("LAB_QC-12 fix")).toEqual(["LAB_QC-12"]);
		expect(ticketsNamed("MET-9 Scale KERN-06 is given up", ["MET-1"])).toEqual(["MET-9"]);
		expect(ticketsNamed("KERN-06 is given up", ["MET-1"])).toEqual(["KERN-06"]);
		expect(ticketsNamed("met-104 x-MET-105 MET-1-2 V-1.2 tidy")).toEqual([]);
	});
});

describe("the files changed since a tag", () => {
	test("[REQ-29] names each with its change and its tickets, a renamed one as gone and new, and those that differ in line ends alone", async () => {
		await repository(async (at) => {
			at.put("src/Due.ssl", ":RETURN 1;\n");
			at.put("src/Old.ssl", ":RETURN 2;\n:RETURN 3;\n");
			at.put("src/Ends.ssl", ":RETURN 4;\n");
			at.put("src/Back.ssl", ":RETURN 5;\n");
			at.commit("MET-1: All of it");
			at.sh("tag", "v4.2");
			// A branch of the same name is not what was asked for.
			at.sh("branch", "v4.3");
			expect(await at.git.filesSince("refs/tags/v4.2")).toEqual({ files: [], endsOnly: [], commits: [], notHere: 0 });
			at.put("src/Due.ssl", ":RETURN 9;\n");
			at.commit("Round the day\n\nFor MET-10 and MET-2.");
			at.sh("mv", "src/Old.ssl", "src/New, too.ssl");
			at.commit("MET-3: A better name");
			at.put("src/Ends.ssl", ":RETURN 4;  \r\n");
			at.put("src/Due.ssl", ":RETURN 10;\n");
			at.put("src/Back.ssl", ":RETURN 6;\n");
			at.commit("Tidy");
			at.put("src/Back.ssl", ":RETURN 5;\n");
			at.commit("MET-4: Take it back");
			const since = await at.git.filesSince("refs/tags/v4.2");
			expect(since.commits).toHaveLength(4);
			const files = filesWithTickets(since);
			// What was changed and put back is as it was: it is not in the turnover.
			expect(files.map((file) => [file.path, file.change, file.tickets.join(" "), file.unnamed.length, file.endsOnly])).toEqual([
				["src/Due.ssl", "changed", "MET-2 MET-10", 1, false],
				["src/Ends.ssl", "changed", "", 1, true],
				["src/New, too.ssl", "added", "MET-3", 0, false],
				["src/Old.ssl", "deleted", "MET-3", 0, false],
			]);
			const tidy = since.commits.find((commit) => commit.subject.startsWith("Tidy"))!.shortSha;
			expect(filesCsv(files)).toBe(
				[
					"File,Change,Tickets,Note",
					`src/Due.ssl,CHANGED,MET-2 MET-10,No ticket named in ${tidy} Tidy`,
					`src/Ends.ssl,CHANGED,,Only the line ends or blanks at line ends differ. No ticket named in ${tidy} Tidy`,
					'"src/New, too.ssl",ADDED,MET-3,',
					"src/Old.ssl,DELETED,MET-3,",
					"",
				].join("\n"),
			);
			expect(filesCsv(files.slice(2))).toBe('File,Change,Tickets\n"src/New, too.ssl",ADDED,MET-3\nsrc/Old.ssl,DELETED,MET-3\n');
		});
	});

	test("[REQ-29] a merge counts for what it settled itself, and what the other side did alone is not undone here", async () => {
		await repository(async (at) => {
			at.put("Due.ssl", ":RETURN 1;\n");
			at.commit("start");
			at.sh("switch", "-q", "-c", "pipettes");
			at.put("Due.ssl", ":RETURN 2;\n");
			at.put("Tip.ssl", ":RETURN 1;\n");
			at.commit("MET-7: Tips");
			at.sh("switch", "-q", "main");
			at.sh("tag", "v1");
			at.put("Due.ssl", ":RETURN 3;\n");
			at.commit("MET-8: Due");
			try {
				at.sh("merge", "-q", "pipettes");
			} catch {}
			at.put("Due.ssl", ":RETURN 23;\n");
			at.commit("MET-9: Bring the pipettes in");
			const files = filesWithTickets(await at.git.filesSince("v1"));
			expect(files.map((file) => [file.path, file.change, file.tickets])).toEqual([
				["Due.ssl", "changed", ["MET-7", "MET-8", "MET-9"]],
				["Tip.ssl", "added", ["MET-7"]],
			]);
			// Compared with a branch that went on: only what changed here.
			at.sh("switch", "-q", "pipettes");
			at.put("There.ssl", ":RETURN 1;\n");
			at.commit("MET-11: Over there");
			at.sh("switch", "-q", "main");
			const branch = await at.git.filesSince("refs/heads/pipettes");
			expect([branch.files, branch.notHere]).toEqual([[{ path: "Due.ssl", change: "changed" }], 1]);
			await expect(at.git.filesSince("v99")).rejects.toThrow("git knows no tag, branch or commit v99 here.");
			await expect(at.git.filesSince("--output=x")).rejects.toThrow("git knows no");
		});
	});

	test("[REQ-29] against a release that was mended by itself: a file that is as it is there is left out, and so is a ticket that was taken back", async () => {
		await repository(async (at) => {
			for (const name of ["Due", "Long", "Back"]) at.put(`${name}.ssl`, ":RETURN 1;\n");
			at.commit("start");
			at.sh("switch", "-q", "-c", "maint");
			at.put("Long.ssl", ":RETURN 12;\n");
			at.commit("MET-5: Long boxes");
			at.sh("tag", "v5.1.1");
			at.sh("switch", "-q", "main");
			at.put("Due.ssl", ":RETURN 2;\n");
			at.commit("MET-6: Due");
			at.sh("cherry-pick", "v5.1.1");
			let since = await at.git.filesSince("refs/tags/v5.1.1");
			// The bug was mended on both sides: the file is what the release has, and the commit is here.
			expect([since.files, since.notHere]).toEqual([[{ path: "Due.ssl", change: "changed" }], 0]);

			at.put("Due.ssl", ":RETURN 2;\n:RETURN 3;\n");
			at.put("Back.ssl", ":RETURN 9;\n");
			at.commit("MET-7: Withdrawn later");
			at.sh("revert", "--no-edit", "HEAD");
			since = await at.git.filesSince("refs/tags/v5.1.1");
			expect(filesWithTickets(since).map((file) => [file.path, file.tickets])).toEqual([["Due.ssl", ["MET-6"]]]);
			// Taken back again, it is there after all.
			at.sh("revert", "--no-edit", "HEAD");
			since = await at.git.filesSince("refs/tags/v5.1.1");
			expect(filesWithTickets(since).map((file) => [file.path, file.tickets])).toEqual([["Back.ssl", ["MET-7"]], ["Due.ssl", ["MET-6", "MET-7"]]]);
		});
	});

	test("[REQ-29] a ticket whose change was not taken back whole stays with the files that still have some of it", async () => {
		await repository(async (at) => {
			for (const name of ["Due", "Long", "Two"]) at.put(`${name}.ssl`, "a\na\n\n\n\n\n");
			at.commit("start");
			for (const name of ["Due", "Long", "Two"]) at.put(`${name}.ssl`, "b\nb\n\n\n\n\n");
			at.commit("MET-1: All three");
			for (const name of ["Due", "Long", "Two"]) at.put(`${name}.ssl`, "b\nb\n\n\n\n\nc\n");
			at.commit("MET-2: One line more");
			// Of the revert one file is left as it is, and one is taken back by half.
			at.sh("revert", "--no-commit", "HEAD~1");
			at.sh("checkout", "HEAD", "--", "Long.ssl");
			at.put("Two.ssl", "a\nb\n\n\n\n\nc\n");
			at.put("Due.ssl", "a\na\n\n\n\n\nc\n");
			at.sh("add", "-A");
			at.sh("commit", "-q", "--no-edit");
			const since = await at.git.filesSince("HEAD~3");
			expect(since.undone?.map((each) => each.paths)).toEqual([["Due.ssl"]]);
			expect(filesWithTickets(since).map((file) => [file.path, file.tickets])).toEqual([["Due.ssl", ["MET-2"]], ["Long.ssl", ["MET-1", "MET-2"]], ["Two.ssl", ["MET-1", "MET-2"]]]);
		});
	});

	test("[REQ-29] in a folder below the repository's top it lists that folder's files alone, by their names there", async () => {
		await repository(async (at) => {
			at.put("app/Due.ssl", ":RETURN 1;\n");
			at.commit("start");
			at.put("app/Due.ssl", ":RETURN 2;\n");
			at.put("other/Notes.txt", "x\n");
			at.commit("MET-1: Both");
			const files = filesWithTickets(await at.git.filesSince("HEAD~1"));
			expect(files.map((file) => [file.path, file.tickets])).toEqual([["Due.ssl", ["MET-1"]]]);
		}, "app");
	});
});
