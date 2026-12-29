// Importing tickets again (ADR 0066): what differs is named, comments come once and without who wrote them.
import { describe, expect, test } from "bun:test";
import { parseCsv } from "../src/shared/csv";
import { ticketTemplate } from "../src/shared/projectDocs";
import { criteriaOf, ticketsFromJson, ticketsFromTable, type ImportedTicket } from "../src/shared/ticketImport";
import { changedHere, changedSince, mergedTicket, signsAfter, signsOf, withComments } from "../src/shared/ticketMerge";

const ticket = (more: Partial<ImportedTicket> = {}): ImportedTicket => ({ key: "RGT-1", title: "Check lots", status: "To Do", related: [], description: "What to check.", ...more });
const file = (of: ImportedTicket) => withComments(ticketTemplate(of), of.comments ?? []);

describe("comments of a ticket", () => {
	test("a table's comments are read with their time and without who wrote them", () => {
		const [read] = ticketsFromTable(
			parseCsv('Issue key,Summary,Comment,Comment,Comment\nRGT-1,Check lots,"12/02/2026 10:02;lab.lead;What about water; and salt?","21/Dec/26 4:12 PM;dev.one;h2. Yes\n\n*Done*.",just words of someone\n'),
		).tickets;
		expect(read!.comments).toEqual([
			{ when: "12/02/2026 10:02", text: "What about water; and salt?" },
			{ when: "2026-12-21 16:12", text: expect.stringContaining("**Done**") as any },
			// Nobody can tell who said it: it comes in as it stands.
			{ text: "just words of someone" },
		]);
		expect(JSON.stringify(read)).not.toMatch(/lab\.lead|dev\.one/);
	});

	test("who wrote a comment comes in where that is asked for, and a comment is the same one with the name and without", () => {
		const csv = 'Issue key,Summary,Comment\nRGT-1,Check lots,"12/02/2026 10:02;lab.lead;What about water?"\n';
		const [bare] = ticketsFromTable(parseCsv(csv)).tickets;
		const [named] = ticketsFromTable(parseCsv(csv), { names: true }).tickets;
		expect(named!.comments).toEqual([{ when: "12/02/2026 10:02", who: "lab.lead", text: "What about water?" }]);
		expect(file(named!)).toContain("**12/02/2026 10:02, lab.lead**\n\nWhat about water?");
		expect(file(bare!)).not.toContain("lab.lead");
		// The setting turned on or off between two exports: nothing comes in twice, and nothing differs.
		for (const [here, export_] of [[bare, named], [named, bare], [named, named]] as const) expect(mergedTicket(file(here!), export_!).changes).toEqual([]);
		const json = { key: "RGT-1", fields: { summary: "Check lots", comment: { comments: [{ author: { displayName: "Lab *Lead*" }, created: "2026-12-02T10:02:33.000+0100", body: "Yes." }] } } };
		expect(ticketsFromJson(json, { names: true }).tickets[0]!.comments![0]!.who).toBe("Lab Lead");
		expect(ticketsFromJson(json).tickets[0]!.comments![0]!.who).toBeUndefined();
	});

	test("an API's comments are read as text or as a tree of nodes, without who wrote them", () => {
		const author = { displayName: "Someone Known", emailAddress: "someone@example.test" };
		const [read] = ticketsFromJson({
			key: "RGT-1",
			fields: {
				summary: "Check lots",
				comment: {
					comments: [
						{ author, updateAuthor: author, created: "2026-12-02T10:02:33.000+0100", body: "As *text*." },
						{ author, created: "2026-12-03T08:00:00.000+0100", body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "As nodes." }] }] } },
					],
				},
			},
		}).tickets;
		expect(read!.comments).toEqual([
			{ when: "2026-12-02 10:02", text: "As **text**." },
			{ when: "2026-12-03 08:00", text: "As nodes." },
		]);
		expect(JSON.stringify(read)).not.toContain("omeone");
		// A list service that says only how many there are gives none.
		expect(ticketsFromJson([{ number: 4, title: "T", comments: 3 }]).tickets[0]!.comments).toBeUndefined();
		expect(ticketsFromJson([{ number: 4, title: "T", comments: [{ author: { login: "x" }, body: "Hi", createdAt: "2026-12-03T08:00:00Z" }] }]).tickets[0]!.comments).toEqual([{ when: "2026-12-03 08:00", text: "Hi" }]);
	});
});

describe("what an export would change in a ticket that is here", () => {
	const first = ticket({ comments: [{ when: "2026-12-01 09:00", text: "First." }] });

	test("importing the same export again changes nothing", () => {
		const merge = mergedTicket(file(first), first);
		expect(merge.changes).toEqual([]);
		expect(merge.text).toBe(file(first));
	});

	test("a list whose items are only numbered another way is not another description", () => {
		const was = file(ticket({ description: "1. a\n1. b\n   1. under b" }));
		expect(mergedTicket(was, ticket({ description: "1. a\n2. b\n   1. under b" }))).toMatchObject({ text: was, changes: [] });
		expect(mergedTicket(was, ticket({ description: "1. a\n2. c\n   1. under b" })).changes).toEqual(["description"]);
	});

	describe("a table of a ticket that came in before its rows had blanks", () => {
		const read = (row: string, more = "") => ticketsFromTable(parseCsv(`Issue key,Summary,Status,Description,Comment\nGN-1,Sort the scripts,To Do,"||Station||Reach||\n${row}\n\nThen go on.","${more}"\n`)).tickets[0]!;
		/** The file as it was written then. */
		const before = (of: ImportedTicket) => file(of).replace("| Slate Bend | upper |", "|Slate Bend|upper|").replace("| 3 | cm |", "|3|cm|");

		test("is no difference to a later export, in the description or in a comment", () => {
			const now = read("|Slate Bend|upper|", "The staff:\n\n||Mark||Unit||\n|3|cm|");
			expect(before(now)).toContain("|Slate Bend|upper|\n\nThen go on.");
			expect(before(now)).toContain("|3|cm|");
			expect(mergedTicket(before(now), now)).toMatchObject({ text: before(now), changes: [] });
			// Nor is one without a heading row, which had no rule under its first row then.
			const bare = ticketsFromTable(parseCsv(`Issue key,Summary,Status,Description\nGN-1,Sort the scripts,To Do,"|Slate Bend|upper|\n|Mill|lower|"\n`)).tickets[0]!;
			const was = file(bare).replace("| Slate Bend | upper |\n| --- | --- |\n| Mill | lower |", "|Slate Bend|upper|\n|Mill|lower|");
			expect(was).toContain("|Slate Bend|upper|\n|Mill|lower|");
			expect(mergedTicket(was, bare)).toMatchObject({ text: was, changes: [] });
			// Nor is a table that was set out in columns here.
			expect(mergedTicket(file(now).replace("| Slate Bend | upper |", "| Slate Bend | upper   |"), now).changes).toEqual([]);
			expect(mergedTicket(file(now).replace("| --- | --- |", "|------------|-------|").replace("| Slate Bend | upper |", "|Slate Bend  |upper  |"), now).changes).toEqual([]);
		});

		test("is one where a cell says something else, a blank in it included", () => {
			const was = before(read("|Slate Bend|upper|"));
			for (const row of ["|Slate Bend|lower|", "|SlateBend|upper|", "|Slate  Bend|upper|", "|Slate Bend||upper|", "|Slate|Bend upper|"]) expect({ row, changes: mergedTicket(was, read(row)).changes }).toEqual({ row, changes: ["description"] });
		});

		test("is one where a bar is in code or behind a backslash, and a blank beside it goes", () => {
			for (const [here, there] of [
				["| `a | b` | c |", "| `a|b` | c |"],
				["| a \\| b | c |", "| a\\|b | c |"],
				["```\n| a | b |\n```", "```\n|a|b|\n```"],
				["a | b", "a|b"],
			] as const)
				expect({ here, changes: mergedTicket(file(ticket({ description: here })), ticket({ description: there })).changes }).toEqual({ here, changes: ["description"] });
		});
	});

	test("a day it is due is named once, and again when it is moved", () => {
		const was = file(first);
		const dated = { ...first, due: "2026-12-21" };
		// Taken in before the day was read: the first export after that names it.
		const { due: _, ...older } = signsOf(first);
		const merge = mergedTicket(was, changedSince(dated, older));
		expect(merge.changes).toEqual(["due: none \u2192 2026-12-21"]);
		expect(merge.fieldsOnly).toBe(true);
		expect(merge.text).toContain("\ndue: 2026-12-21\n");
		expect(mergedTicket(merge.text, changedSince(dated, signsOf(dated))).changes).toEqual([]);
		expect(mergedTicket(merge.text, changedSince({ ...dated, due: "2027-01-15" }, signsOf(dated))).changes).toEqual(["due: 2026-12-21 \u2192 2027-01-15"]);
	});

	test("a description that leaves a code fence open, or has a # line in its HTML, takes nothing of what was written below it", () => {
		for (const description of ["Do this:\n\n```\n:RETURN 1;", "<div>\n# of lots\n## twice\n</div>\n\nThe rest.", "<!-- never closed\n\nThe rest."]) {
			const [read] = ticketsFromJson([{ number: 1, title: "Check lots", body: description }]).tickets;
			const was = file(read!).replace("## Notes\n", "## Notes\n\nMy own note.\n");
			expect(was).toContain("My own note.");
			expect(mergedTicket(was, read!).changes).toEqual([]);
			const merge = mergedTicket(was, { ...read!, description: "Something else." });
			expect(merge.changes).toEqual(["description"]);
			expect(merge.text).toContain("## What is asked\n\nSomething else.\n\n## What done looks like");
			expect(merge.text).toContain("My own note.");
		}
	});

	test("a cell with a number and semicolons is a comment without a day: all of its words come in, not half of them", () => {
		// A column that only counts them has none.
		expect(ticketsFromTable(parseCsv("Number,Title,State,Comments\n12,Pad numbers,open,3\n13,Sort,open,0\n")).tickets.map((t) => t.comments ?? [])).toEqual([[], []]);
		const [read] = ticketsFromTable(parseCsv('Issue key,Summary,Comment\nRGT-1,Check lots,"Use 5 mL; then stir; then wait"\n')).tickets;
		expect(read!.comments).toEqual([{ text: "Use 5 mL; then stir; then wait" }]);
		for (const day of ["21/Dec/26 4:12 PM", "2026-12-21 16:12", "12/21/2026", "21.12.2026 16:12", "Dec 21, 2026 4:12 PM"])
			expect(ticketsFromTable(parseCsv(`Issue key,Summary,Comment\nRGT-1,Check lots,"${day};x;Yes"\n`)).tickets[0]!.comments?.map((c) => c.text)).toEqual(["Yes"]);
	});

	test("a new state, a new description and a new comment are each named, and what was written here stays", () => {
		const was = file(first).replace("## Notes\n", "## Notes\n\nMy own note.\n").replace("- [ ] What must be", "- [x] What must be");
		const merge = mergedTicket(was, ticket({ status: "In Progress", description: "What to check.\n\n### Also\n\nThe water.", comments: [...first.comments!, { when: "2026-12-02 10:00", text: "Second." }] }));
		expect(merge.changes).toEqual(["status: To Do → In Progress", "description", "1 new comment"]);
		expect(merge.fieldsOnly).toBe(false);
		expect(merge.text).toContain("## What is asked\n\nWhat to check.\n\n### Also\n\nThe water.\n\n## What done looks like\n\n- [x] What must be");
		expect(merge.text).toContain("My own note.");
		expect(merge.text.endsWith("## Comments in the ticket system\n\n**2026-12-01 09:00**\n\nFirst.\n\n**2026-12-02 10:00**\n\nSecond.\n")).toBe(true);
	});

	test("a comment worded anew here is not added again; two of one minute are two, in whatever order they come", () => {
		expect(mergedTicket(file(first).replace("First.", "In short: no."), first).changes).toEqual([]);
		const twice = { ...first, comments: [...first.comments!, { when: "2026-12-01 09:00", text: "And one more." }] };
		expect(mergedTicket(file(first), twice).changes).toEqual(["1 new comment"]);
		expect(mergedTicket(file(twice), twice).changes).toEqual([]);
		const newestFirst = mergedTicket(file(first), { ...twice, comments: [...twice.comments].reverse() });
		expect(newestFirst.changes).toEqual(["1 new comment"]);
		expect(newestFirst.text).toContain("And one more.");
	});

	test("a short comment is new although its words stand elsewhere in the ticket, or in another comment", () => {
		const long = { when: "2026-12-01 09:00", text: "Yes, that is done.\n\nPing me.\n\n**2 more**\n\n### Then\n\nYes" };
		const was = file(ticket({ comments: [long], description: "Is it done? Yes." }));
		const more = ["Yes", "done", "Ping me."].map((text, at) => ({ when: `2026-12-02 10:0${at}`, text }));
		const all = ticket({ comments: [long, ...more], description: "Is it done? Yes." });
		const merge = mergedTicket(was, all);
		expect(merge.changes).toEqual(["3 new comments"]);
		expect(merge.text.endsWith("**2026-12-02 10:00**\n\nYes\n\n**2026-12-02 10:01**\n\ndone\n\n**2026-12-02 10:02**\n\nPing me.\n")).toBe(true);
		expect(mergedTicket(merge.text, all).changes).toEqual([]);
		expect(mergedTicket(merge.text.replace(/\n/g, "\r\n"), all).changes).toEqual([]);
	});

	test("comments without a time are known by all of their words", () => {
		const two = ticket({ comments: [{ text: "One.\n\nTwo." }, { text: "Yes" }, { text: "Yes" }] });
		expect(mergedTicket(file(two), two).changes).toEqual([]);
		expect(mergedTicket(file(two), ticket({ comments: [...two.comments!, { text: "One." }, { text: "Yes" }] })).changes).toEqual(["2 new comments"]);
	});

	test("a comment without a time that came in under one that has it is not new the next time, whatever was changed above it", () => {
		const both = ticket({ comments: [{ when: "2026-12-01 09:00", text: "First." }, { text: "Ask the lab.\n\nThen go on." }] });
		expect(mergedTicket(file(both), both).changes).toEqual([]);
		expect(mergedTicket(file(both).replace("First.", "In short: no."), both).changes).toEqual([]);
		expect(mergedTicket(file(first), both).changes).toEqual(["1 new comment"]);
	});

	test("an export without a column of comments takes none away", () => {
		const read = (csv: string) => ticketsFromTable(parseCsv(csv)).tickets[0]!;
		const was = file(read('Issue key,Summary,Status,Comment\nRGT-1,Check lots,To Do,"Ask the lab first."\n')).replace("## Notes\n", "## Notes\n\nMy own note.\n");
		expect(was).toContain("## Comments in the ticket system\n\nAsk the lab first.");
		const merge = mergedTicket(was, read("Issue key,Summary,Status\nRGT-1,Check lots,Done\n"));
		expect(merge.changes).toEqual(["status: To Do → Done"]);
		expect(merge.text).toContain("Ask the lab first.");
		// One more comment than the last time is the only thing that is new, and what was written here stays.
		const last = read('Issue key,Summary,Status,Comment\nRGT-1,Check lots,To Do,"Ask the lab first."\n');
		const next = read('Issue key,Summary,Status,Comment,Comment\nRGT-1,Check lots,To Do,"Ask the lab first.","They said yes."\n');
		const more = mergedTicket(was, changedSince(next, signsOf(last)));
		expect(more.changes).toEqual(["1 new comment"]);
		expect(more.text).toContain("My own note.");
		expect(more.text.endsWith("Ask the lab first.\n\nThey said yes.\n")).toBe(true);
	});

	test("a state set here is a difference like any other, said whole", () => {
		const merge = mergedTicket(file(first).replace("status: To Do", "status: done"), first);
		expect(merge.changes).toEqual(["status: done → To Do"]);
		expect(merge.fieldsOnly).toBe(true);
	});

	test("a file laid out another way keeps its words, and its line endings", () => {
		const own = "---\r\nticket: RGT-1\r\ntitle: Check lots\r\nstatus: To Do\r\n---\r\n\r\n# Mine\r\n\r\nAll mine.\r\n";
		const merge = mergedTicket(own, first);
		expect(merge.changes).toEqual(["1 new comment"]);
		expect(merge.text.startsWith(own.trimEnd())).toBe(true);
		expect(/[^\r]\n/.test(merge.text)).toBe(false);
	});
});

describe("what done looks like, in a ticket that is here", () => {
	const list = (...items: string[]) => items.map((item) => `* ${item}`).join("\n");
	const RUN = "When the run is in RUNS already it returns RUN_EXISTS and nothing changes";
	const asked = (...items: string[]) => ticket({ acceptanceCriteria: list(...items) });
	const here = (of: ImportedTicket) => file(of).replace(/^- \[ \] What must be true.*$/m, () => criteriaOf(of));

	test("a ticket that is finished and gets a criterion says that it has something open", () => {
		const was = here(asked("One row for each reading")).replaceAll("- [ ]", "- [x]").replace("status: To Do", "status: Done");
		const merge = mergedTicket(was, { ...asked("One row for each reading", "The lot is written with it"), status: "Done" });
		expect(merge.leftOpen).toBe("Done, with 1 criterion open");
		// Not where it goes on, and not where only its title is new.
		expect(mergedTicket(was, { ...asked("One row for each reading", "The lot is written with it"), status: "In Progress" }).leftOpen).toBe("");
		expect(mergedTicket(was.replace("- [x]", "- [ ]"), { ...asked("One row for each reading"), status: "Done", title: "Check the lots" }).leftOpen).toBe("");
		// Finished there, with nothing ticked here.
		expect(mergedTicket(here(asked("a", "b")), { ...asked("a", "b"), status: "Closed" }).leftOpen).toBe("Closed, with 2 criteria open");
	});

	test("a ticket that is finished here says so when what it asks has other words now, and one that was not does not", () => {
		const done = here(asked("a")).replaceAll("- [ ]", "- [x]").replace("status: To Do", "status: Done");
		const other = { ...asked("a"), description: "From 07:50 on, not 07:30." };
		const merge = mergedTicket(done, { ...other, status: "Done" });
		expect([merge.changes, merge.leftOpen]).toEqual([["description"], "Done, and what it asks has changed"]);
		// It is taken up again there, or was finished there meanwhile, with its last words: nothing is left to say.
		expect(mergedTicket(done, { ...other, status: "Reopened" }).leftOpen).toBe("");
		expect(mergedTicket(done.replace("status: Done", "status: In Progress"), { ...other, status: "Done" }).leftOpen).toBe("");
		// A new criterion says more than that.
		expect(mergedTicket(done, { ...other, ...{ acceptanceCriteria: list("a", "b") }, status: "Done" }).leftOpen).toBe("Done, with 1 criterion open");
	});

	test("a criterion that was changed in the ticket system is named, and stands in the place of the old one, open", () => {
		const was = here(asked("One row for each reading", RUN, "Nothing is written when it fails")).replaceAll("- [ ]", "- [x]");
		const merge = mergedTicket(was, asked("One row for each reading", `${RUN}, unless its STATUS is REJECTED`, "Nothing is written when it fails"));
		expect(merge.changes).toEqual(["1 criterion changed"]);
		// The list of tickets does not say it whole, so it is looked at before it is taken.
		expect(merge.fieldsOnly).toBe(false);
		expect(merge.text).toBe(was.replace(`- [x] ${RUN}`, `- [ ] ${RUN}, unless its STATUS is REJECTED`));
		// An exception longer than the rule it is added to: still the same rule.
		const long = `${RUN}, unless its STATUS is REJECTED: then its results and rejects are replaced by those of the new file, and it is IMPORTED again`;
		expect(mergedTicket(was, asked("One row for each reading", long, "Nothing is written when it fails")).changes).toEqual(["1 criterion changed"]);
		// What was taken away counts as well: here the exception.
		expect(mergedTicket(merge.text, asked("One row for each reading", RUN, "Nothing is written when it fails")).changes).toEqual(["1 criterion changed"]);
	});

	test("a new criterion comes after the one it follows in the export, and what was added here stays", () => {
		const was = here(asked("The label is printed", "The lot is stored")).replace("- [ ] The lot is stored", "- [ ] My own: ask the bench\n- [x] The lot is stored");
		const merge = mergedTicket(was, asked("The label is printed", "A second copy goes to the archive", "The lot is stored"));
		expect(merge.changes).toEqual(["1 criterion new"]);
		expect(merge.text).toBe(was.replace("- [ ] The label is printed\n", "- [ ] The label is printed\n- [ ] A second copy goes to the archive\n"));
		expect(mergedTicket(merge.text, asked("The label is printed", "A second copy goes to the archive", "The lot is stored")).changes).toEqual([]);
	});

	test("criteria that come with a ticket which is opened again are added open, beside those that are ticked", () => {
		const first = "It refuses a good dip.\n\n### Done when\n- This dip is taken\n- The same codes as today";
		const was = here(ticket({ description: first })).replaceAll("- [ ]", "- [x]");
		const merge = mergedTicket(was, ticket({ description: `${first}\n\n### New on 22 December, and also done when\n- It is compared with the one before it in time` }));
		expect(merge.changes).toContain("1 criterion new");
		expect(merge.text).toContain("- [x] The same codes as today\n- [ ] It is compared with the one before it in time");
	});

	test("a ticket that came in without criteria gets them, also over the template's own line", () => {
		const now = asked("The label is printed", "The lot is stored");
		for (const was of [file(ticket()), file(ticket()).replace(/^- \[ \] What must be true.*\n\n/m, "")]) {
			const merge = mergedTicket(was, now);
			expect(merge.changes).toEqual(["2 criteria new"]);
			expect(merge.text).toContain("## What done looks like\n\n- [ ] The label is printed\n- [ ] The lot is stored\n\n## ");
		}
	});

	test("the same export twice differs in nothing, however its criteria are laid out", () => {
		for (const criteria of [
			list("One", "Two"),
			"Given a lot:\n\n1. It is found\n   and shown\n2. It is stored\n   - in the archive\n   - on the shelf\n\nh3. Later\n* It is thrown away",
			"The label is printed.\nThe lot is stored.",
			list("The call is\n  ```\n  Receive(sJson)\n\n  ```", "Yes", "Yes"),
		]) {
			const of = ticket({ acceptanceCriteria: criteria });
			for (const was of [here(of), here(of).replace(/\n/g, "\r\n"), here(of).replaceAll("- [ ]", "- [X]")]) expect(mergedTicket(was, of).changes).toEqual([]);
		}
		const inText = ticket({ description: "Do it.\n\n### Acceptance criteria\n\n- It is there" });
		expect(mergedTicket(here(inText), inText).changes).toEqual([]);
	});

	test("a ticket without the heading keeps its words, and one that moved within the ticket is no difference", () => {
		const own = "---\nticket: RGT-1\ntitle: Check lots\nstatus: To Do\n---\n\n# Mine\n\nAll mine.\n";
		expect(mergedTicket(own, asked("The label is printed")).changes).toEqual([]);
		const moved = here(asked("The label is printed", "The lot is stored")).replace("- [ ] The lot is stored\n", "").trimEnd();
		expect(mergedTicket(`${moved}\n\n## Later\n\n- [ ] The lot is stored\n`, asked("The label is printed", "The lot is stored")).changes).toEqual([]);
	});
});

describe("an export after the first", () => {
	const first = ticket({ priority: "High", tags: ["lots"], acceptanceCriteria: "* It is checked" });
	/** The ticket as it was taken in (its text alone: the template has no priority), and worked on here since: finished, and told more exactly. */
	const worked = file(first).replace("status: To Do", "status: Done").replace("What to check.", "What to check, and when.");
	test("that says the same as before changes nothing in a ticket that was worked on here", () => {
		expect(mergedTicket(worked, first).text).not.toBe(worked);
		expect(mergedTicket(worked, changedSince(first, signsOf(first))).text).toBe(worked);
	});
	test("brings what was changed there since, and only that", () => {
		const merge = mergedTicket(worked, changedSince({ ...first, priority: "Low" }, signsOf(first)));
		expect(merge.changes).toEqual(["priority: none → Low"]);
		expect(merge.text).toContain("status: Done");
		expect(merge.text).toContain("What to check, and when.");
	});
	test("of a ticket nothing is known of is held against it whole", () => {
		expect(changedSince(first, undefined)).toBe(first);
	});
	test("leaves no word of a ticket in what is kept of it", () => {
		expect(JSON.stringify(signsOf(first))).not.toMatch(/Check|lots|High|To Do/);
	});
	test("a part that an export does not hold keeps what an earlier one said of it", () => {
		const { status: _, ...short } = { ...first, title: "Check the lots", description: "", acceptanceCriteria: undefined };
		const known = signsAfter(signsOf(first), short, ["status", "description", "acceptanceCriteria"]);
		expect(changedSince(first, known)).toEqual({ key: "RGT-1", title: "Check lots", related: [], description: "" });
		expect(mergedTicket(worked, changedSince({ ...first, title: "Check the lots" }, known)).changes).toEqual([]);
		expect(changedSince(first, signsAfter(undefined, short, ["description"])).description).toBe("What to check.");
		// One that is there and empty says that there is none now: set again as it was, it is something new.
		expect(changedSince(first, signsAfter(signsOf(first), short, ["description"])).status).toBe(first.status);
	});
	test("what an export has no column or field for is told of it, and what is only empty is not", () => {
		const table = ticketsFromTable(parseCsv("Issue key,Summary,Due date,Labels,Description\nWL-1,Well 1,,dry,\nWL-2,Well 2,,,\n"));
		expect(table.unsaid?.toSorted()).toEqual(["acceptanceCriteria", "blockedBy", "blocks", "comments", "parent", "priority", "related", "release", "source", "status", "type"]);
		const json = ticketsFromJson([{ key: "WL-1", fields: { summary: "Well 1", status: { name: "Open" }, duedate: null, labels: [], issuelinks: [], comment: { comments: [] } } }, { key: "WL-2", fields: { summary: "Well 2", description: "Dip it.", parent: { key: "WL-1" } } }]);
		expect(json.unsaid?.toSorted()).toEqual(["acceptanceCriteria", "priority", "release", "source", "type"]);
	});
	test("what was changed here since is named beside what the export changed, and only where an import is remembered", () => {
		const asked = ticket();
		const last = signsOf(asked);
		const now = { ...asked, description: "What to check at noon." };
		const here = file(asked).replace("status: To Do", "status: Done").replace("What to check.", "What to check, and when.");
		expect(changedHere(file(asked), asked, last)).toEqual([]);
		expect(changedHere(here, asked, last)).toEqual(["status Done", "description"]);
		expect(mergedTicket(here, changedSince(now, last)).changes).toEqual(["description"]);
		expect(changedHere(here, now, last)).toEqual(["status Done", "description"]);
		// The text is as it came in: only the export has another one.
		expect(changedHere(file(asked).replace("status: To Do", "status: Done").replaceAll("\n", "\r\n"), now, last)).toEqual(["status Done"]);
		expect(changedHere(here, now, undefined)).toEqual([]);
		// A field that both sides changed is said with both of its values where the difference is named.
		const both = { ...asked, status: "In Review" };
		expect(mergedTicket(here, changedSince(both, last)).changes).toEqual(["status: Done → In Review"]);
		expect(changedHere(here, both, last)).toEqual(["description"]);
	});
	test("a description that was changed there and has no heading here is told, and comes in under one of its own", () => {
		const asked = ticket();
		const laid = file(asked).replace("## What is asked", "## The task");
		const now = { ...asked, description: "What to check at noon." };
		const merge = mergedTicket(laid, changedSince(now, signsOf(asked)), true);
		expect(merge.changes).toEqual(['description, under a new "What is asked"']);
		expect(merge.fieldsOnly).toBe(false);
		expect(merge.text).toBe(laid.replace("## The task", "## What is asked\n\nWhat to check at noon.\n\n## The task"));
		// Once it is there it is one as any other, and so it is where its words stand under another heading.
		expect(mergedTicket(merge.text, changedSince({ ...asked, description: "Nothing." }, signsOf(now)), true).changes).toEqual(["description"]);
		expect(mergedTicket(laid.replace("What to check.", "What to check at noon."), changedSince(now, signsOf(asked)), true).changes).toEqual([]);
		// Of one that no import is remembered of, nobody knows that it was changed there: its words are left as they are.
		expect(mergedTicket(laid, now).changes).toEqual([]);
		// A ticket that has no heading at all, and one in the line endings of Windows.
		const bare = "---\r\nticket: RGT-1\r\ntitle: Check lots\r\nstatus: To Do\r\n---\r\n\r\nMy own words.\r\n";
		expect(mergedTicket(bare, changedSince(now, signsOf(asked)), true).text).toBe(`${bare}\r\n## What is asked\r\n\r\nWhat to check at noon.\r\n`);
	});
	test("criteria that are ticked are something changed here: they come in open", () => {
		const two = ticket({ acceptanceCriteria: "* One reading\n* Two readings" });
		const here = (mark: string) => ticketTemplate(two).replace(/- \[ \] What must[^\n]*/, `- [${mark}] One reading\n- [ ] Two readings`);
		expect(changedHere(here(" "), two, signsOf(two))).toEqual([]);
		expect(changedHere(here("x"), two, signsOf(two))).toEqual(["1 of 2 ticked"]);
	});
});
