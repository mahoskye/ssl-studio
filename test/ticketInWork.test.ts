import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Git } from "../src/bun/git";
import { isListOfChanges, newKeys, type GitFile } from "../src/shared/gitStatus";
import type { DocFile } from "../src/shared/protocol";
import { ticketsInWork, type WorkAtHand } from "../src/shared/workContext";
import { growth, LINEAR } from "./growth";

// Which ticket is at work, by what has changed, what was chosen and what is in progress (ADR 0126). A project of river
// gauges: RG-1 is closed, RG-2 is the only one in progress, RG-3 to RG-6 wait.
const root = "/gauges";
const ticket = (key: string, status: string, more: Partial<DocFile> = {}): DocFile => ({ path: `${root}/docs/tickets/${key}.md`, name: `${key}.md`, group: "tickets", exists: true, ticket: key, status, ...more });
const docs: DocFile[] = [
	ticket("RG-1", "Done", { codeRefs: ["src/Stage.ssl"] }),
	ticket("RG-2", "In Progress", { codeRefs: ["src/Stage.ssl"] }),
	ticket("RG-3", "To Do", { codeRefs: ["src/Stage.ssl", "src/Flood.ssl", "src/Crest.ssl", "src/Weir.ssl", "src/Sluice.ssl"], ticketFolder: `${root}/docs/tickets/RG-3` }),
	ticket("RG-4", "To Do", { parent: "RG-9" }),
	ticket("RG-5", "To Do"),
	ticket("RG-6", "To Do"),
	ticket("RG-9", "In Progress", { codeRefs: ["src/Epic.ssl"] }),
	{ path: `${root}/plans/flood.plan.json`, name: "flood.plan.json", group: "plans", exists: true, tickets: ["RG-3"] },
];
const work = (more: Partial<Omit<WorkAtHand, "open" | "openSays">> & { open?: string; openSays?: string; files?: (Partial<GitFile> & { path: string })[]; branch?: string; last?: string[]; merging?: string }) => {
	const { files = [], branch = "main", last, merging, open = null, openSays = "", ...rest } = more;
	const all = files.map((file) => ({ staged: null, unstaged: "modified" as const, ...file, path: `${root}/${file.path}` }));
	return ticketsInWork({ docs: docs.filter((doc) => doc.ticket !== "RG-9"), root, status: { branch, files: all, ...(last ? { last } : {}), ...(merging === undefined ? {} : { merging }) }, open: () => open, openSays: () => openSays, ...rest }).map(({ key, by }) => `${key} ${by}`);
};
const CHANGES = (...keys: string[]) => ({ path: "CHANGES.md", begins: { staged: [], unstaged: keys } });

describe("the ticket at work", () => {
	test("[REQ-13] is the one that a new line in the list of changes begins with, whatever is in progress and whatever else has changed", () => {
		expect(work({ files: [CHANGES("RG-4"), { path: "src/Stage.ssl" }, { path: "plans/flood.plan.json" }] })).toEqual(["RG-4 changes"]);
		// Written as the project writes it; what only looks like a key is none.
		expect(work({ files: [CHANGES("rg-4", "UTF-8")] })).toEqual(["RG-4 changes"]);
		expect(work({ files: [CHANGES("UTF-8")] })).toEqual(["RG-2 progress"]);
		// It is closed in this very commit.
		expect(work({ files: [CHANGES("RG-1")] })).toEqual(["RG-1 changes"]);
		// The list for a release names all of them, and none of them is the one at work.
		expect(work({ files: [CHANGES("RG-3", "RG-4", "RG-5", "RG-6")] })).toEqual(["RG-2 progress"]);
	});

	test("[REQ-13] is the one of a changed plan, of a changed ticket or of a file in a ticket's folder, before the scripts, which every ticket names that they were ever changed for", () => {
		expect(work({ files: [{ path: "plans/flood.plan.json" }, { path: "src/Stage.ssl" }] })[0]).toBe("RG-3 changes");
		expect(work({ files: [{ path: "docs/tickets/RG-4.md" }] })).toEqual(["RG-4 changes"]);
		expect(work({ files: [{ path: "docs/tickets/RG-3/levels.csv", unstaged: "untracked" }] })).toEqual(["RG-3 changes"]);
		expect(work({ files: [{ path: "src/Flood.ssl" }] })).toEqual(["RG-3 scripts"]);
		// One that is only written down now is what was noticed on the way.
		expect(work({ files: [{ path: "docs/tickets/RG-5.md", unstaged: "untracked" }, { path: "src/Flood.ssl" }], chosen: "RG-3" })[0]).toBe("RG-3 chosen");
		// Four tickets changed at once tell nothing.
		expect(work({ files: ["RG-3", "RG-4", "RG-5", "RG-6"].map((key) => ({ path: `docs/tickets/${key}.md` })) })).toEqual(["RG-2 progress"]);
		// An epic changes with what is in it.
		expect(work({ docs, files: [{ path: "docs/tickets/RG-9.md" }, { path: "docs/tickets/RG-4.md" }] })).toEqual(["RG-4 changes", "RG-9 changes"]);
	});

	test("[REQ-13] a document counts for more than two scripts and for less than four, and scripts alone do not go before what was chosen", () => {
		const scripts = ["Flood", "Crest", "Weir", "Sluice"].map((name) => ({ path: `src/${name}.ssl` }));
		const well = { path: "docs/tickets/RG-4.md" };
		expect(work({ files: [...scripts.slice(0, 2), well], chosen: "RG-5" })).toEqual(["RG-4 changes", "RG-3 changes", "RG-5 chosen"]);
		// The document tells of another ticket than most of the files: neither is sure.
		expect(work({ files: [...scripts, well], chosen: "RG-5" })).toEqual(["RG-5 chosen", "RG-3 scripts", "RG-4 scripts"]);
		// One that is only written down now, and is in progress, was written down to be worked on.
		expect(work({ files: [{ path: "docs/tickets/RG-2.md", unstaged: "untracked" }], chosen: "RG-5" })).toEqual(["RG-2 changes", "RG-5 chosen"]);
	});

	test("[REQ-13] three tickets are offered at most, and the active one beside as many as the files tell of", () => {
		const three = [CHANGES("RG-3", "RG-4", "RG-5")];
		expect(work({ files: three, branch: "rg-6-ice" })).toEqual(["RG-3 changes", "RG-4 changes", "RG-5 changes"]);
		expect(work({ files: three, chosen: "RG-6" })).toEqual(["RG-3 changes", "RG-4 changes", "RG-5 changes", "RG-6 chosen"]);
		expect(work({ files: ["RG-3", "RG-4", "RG-5"].map((key) => ({ path: `docs/tickets/${key}.md` })), chosen: "rg-6" })).toEqual(["RG-3 changes", "RG-4 changes", "RG-5 changes", "rg-6 chosen"]);
	});

	test("[REQ-13] is told with no more work for each file where many have changed", () => {
		const changed = (count: number) => ({ docs, root, chosen: "RG-5", status: { branch: "main", files: Array.from({ length: count }, (_, at) => ({ path: `${root}/src/Gauge${at}.ssl`, staged: null, unstaged: "modified" as const })) } });
		expect(growth(changed, ticketsInWork, 4)).toBeLessThan(LINEAR);
	});

	test("[REQ-13] what was chosen by hand stays beside the one that the files tell of, and goes before all that is only guessed", () => {
		expect(work({ files: [CHANGES("RG-4")], chosen: "RG-5" })).toEqual(["RG-4 changes", "RG-5 chosen"]);
		expect(work({ files: [CHANGES("RG-4", "RG-5")], chosen: "RG-5" })).toEqual(["RG-5 changes", "RG-4 changes"]);
		expect(work({ files: [{ path: "src/Flood.ssl" }], chosen: "RG-5", branch: "RG-6-ice" })).toEqual(["RG-5 chosen", "RG-3 scripts"]);
		expect(work({ chosen: "RG-5", open: `${root}/docs/tickets/RG-4.md` })).toEqual(["RG-5 chosen"]);
	});

	test("[REQ-13] else it is the branch's, the open file's or the only one in progress", () => {
		expect(work({ branch: "feature/rg-6-ice" })).toEqual(["RG-6 branch"]);
		expect(work({ branch: "feature/rg-6-ice", files: [CHANGES("RG-4")] })).toEqual(["RG-4 changes", "RG-6 branch"]);
		expect(work({ open: `${root}/docs/tickets/RG-4.md` })).toEqual(["RG-4 open"]);
		expect(work({ openSays: "RG-5" })).toEqual(["RG-5 open"]);
		// The text in the editor is for a ticket that is closed.
		expect(work({ openSays: "RG-1" })).toEqual(["RG-2 progress"]);
		expect(work({})).toEqual(["RG-2 progress"]);
		expect(ticketsInWork({ docs, root, status: null })).toEqual([]);
	});

	test("[REQ-13] a closed one is not guessed, unless the last commits were for it, and what is staged goes before what is not", () => {
		expect(work({ files: [{ path: "src/Stage.ssl" }] })).toEqual(["RG-2 scripts", "RG-3 scripts"]);
		expect(work({ files: [{ path: "src/Stage.ssl" }], last: ["RG-1: Rounded at last"] })).toContain("RG-1 scripts");
		expect(work({ files: [{ path: "docs/tickets/RG-4.md" }, { path: "docs/tickets/RG-5.md", staged: "modified", unstaged: null }] })).toEqual(["RG-5 changes"]);
		// The files of a merge are the other branch's, whether git has words for it or not.
		for (const merging of ["Merge branch 'ice'", ""]) expect(work({ files: [CHANGES("RG-4")], merging })).toEqual(["RG-2 progress"]);
	});
});

describe("the list of changes", () => {
	test("[REQ-13] is known by its name", () => {
		expect(["CHANGES.md", "docs/CHANGELOG", "a\\release-notes.txt", "HISTORY.rst", "news.md"].map(isListOfChanges)).toEqual([true, true, true, true, true]);
		expect(["Changes.ssl", "exchanges.md", "docs/changes/RG-4.md", "changes.csv"].map(isListOfChanges)).toEqual([false, false, false, false]);
	});

	test("[REQ-13] says a key where a line begins with it, behind what makes a list, a table or a date, and not where it is worded anew", () => {
		const diff = ["diff --git a/CHANGES.md b/CHANGES.md", "--- a/CHANGES.md", "+++ b/RG-99.md", "@@ -3,0 +4,6 @@ # RG-98", "+- RG-4: The stage is read twice\r", "+| 2026-12-28 | RG-5 | Ice |", "+* **RG-6** Snow", "+- See RG-7 for more", "+- RG-1: Rounded", "+## RG-4 again", "+- RG-8.2 is no key", "@@ -9 +15 @@", "-- RG-1: Runded"].join("\n");
		expect(newKeys(diff)).toEqual(["RG-4", "RG-5", "RG-6"]);
		expect(newKeys("")).toEqual([]);
	});
});

describe("what git says of it", () => {
	let folder = "";
	const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder });
	beforeAll(async () => {
		folder = mkdtempSync(join(tmpdir(), "ssl-studio-lists-"));
		await mkdir(join(folder, "docs"), { recursive: true });
		git("init", "-q", "-b", "main");
		await writeFile(join(folder, "docs", "CHANGES.md"), "# Changes\n\n- RG-1: Rounded\n");
		await writeFile(join(folder, "Stage.ssl"), ":RETURN 1;\n");
		git("add", ".");
		git("commit", "-q", "-m", "RG-1: Rounded");
	});
	afterAll(() => rmSync(folder, { recursive: true, force: true }));

	test("[REQ-13] the status has the tickets of new lines, apart for what is staged and what is not, and the last commits' first lines", async () => {
		const of = new Git(folder);
		const list = async () => (await of.status())?.files.find((file) => file.path.endsWith("CHANGES.md"))?.begins;
		expect(await of.status()).toMatchObject({ files: [], last: ["RG-1: Rounded"] });
		await writeFile(join(folder, "docs", "CHANGES.md"), "# Changes\n\n- RG-4: Read twice\n- RG-1: Rounded\n");
		expect(await list()).toEqual({ staged: [], unstaged: ["RG-4"] });
		git("add", ".");
		await writeFile(join(folder, "docs", "CHANGES.md"), "# Changes\r\n\r\n- RG-5: Ice\r\n- RG-4: Read twice\r\n- RG-1: Rounded\r\n");
		expect(await list()).toEqual({ staged: ["RG-4"], unstaged: ["RG-5"] });
		git("commit", "-q", "-m", "RG-4: Read twice");
		expect((await of.status())?.last).toEqual(["RG-4: Read twice", "RG-1: Rounded"]);
		// Another file says nothing by its lines.
		await writeFile(join(folder, "Stage.ssl"), "/* RG-6;\n:RETURN 1;\n");
		expect((await of.status())?.files.find((file) => file.path.endsWith("Stage.ssl"))).not.toHaveProperty("begins");
	});
});
