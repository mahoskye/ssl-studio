// Importing tickets again (ADR 0066): what differs is named, comments come once and without who wrote them.
import { describe, expect, test } from "bun:test";
import { parseCsv } from "../src/shared/csv";
import { ticketTemplate } from "../src/shared/projectDocs";
import { ticketsFromJson, ticketsFromTable, type ImportedTicket } from "../src/shared/ticketImport";
import { mergedTicket, withComments } from "../src/shared/ticketMerge";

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
		]);
		expect(JSON.stringify(read)).not.toMatch(/lab\.lead|dev\.one|just words/);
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

	test("a cell with a number and semicolons is not a comment with a day: half of its words are not taken for one", () => {
		const [read] = ticketsFromTable(parseCsv('Issue key,Summary,Comment\nRGT-1,Check lots,"Use 5 mL; then stir; then wait"\n')).tickets;
		expect(read!.comments ?? []).toEqual([]);
		for (const day of ["21/Dec/26 4:12 PM", "2026-12-21 16:12", "12/21/2026", "21.12.2026 16:12", "Dec 21, 2026 4:12 PM"])
			expect(ticketsFromTable(parseCsv(`Issue key,Summary,Comment\nRGT-1,Check lots,"${day};x;Yes"\n`)).tickets[0]!.comments?.map((c) => c.text)).toEqual(["Yes"]);
	});

	test("a new state, a new description and a new comment are each named, and what was written here stays", () => {
		const was = file(first).replace("## Notes\n", "## Notes\n\nMy own note.\n").replace("- [ ] What must be", "- [x] What must be");
		const merge = mergedTicket(was, ticket({ status: "In Progress", description: "What to check.\n\n### Also\n\nThe water.", comments: [...first.comments!, { when: "2026-12-02 10:00", text: "Second." }] }));
		expect(merge.changes).toEqual(["status: To Do → In Progress", "description", "1 comment"]);
		expect(merge.fieldsOnly).toBe(false);
		expect(merge.text).toContain("## What is asked\n\nWhat to check.\n\n### Also\n\nThe water.\n\n## What done looks like\n\n- [x] What must be");
		expect(merge.text).toContain("My own note.");
		expect(merge.text.endsWith("## Comments in the ticket system\n\n**2026-12-01 09:00**\n\nFirst.\n\n**2026-12-02 10:00**\n\nSecond.\n")).toBe(true);
	});

	test("a comment worded anew here is not added again; two of one minute are two, in whatever order they come", () => {
		expect(mergedTicket(file(first).replace("First.", "In short: no."), first).changes).toEqual([]);
		const twice = { ...first, comments: [...first.comments!, { when: "2026-12-01 09:00", text: "And one more." }] };
		expect(mergedTicket(file(first), twice).changes).toEqual(["1 comment"]);
		expect(mergedTicket(file(twice), twice).changes).toEqual([]);
		const newestFirst = mergedTicket(file(first), { ...twice, comments: [...twice.comments].reverse() });
		expect(newestFirst.changes).toEqual(["1 comment"]);
		expect(newestFirst.text).toContain("And one more.");
	});

	test("a short comment is new although its words stand elsewhere in the ticket, or in another comment", () => {
		const long = { when: "2026-12-01 09:00", text: "Yes, that is done.\n\nPing me.\n\n**2 more**\n\n### Then\n\nYes" };
		const was = file(ticket({ comments: [long], description: "Is it done? Yes." }));
		const more = ["Yes", "done", "Ping me."].map((text, at) => ({ when: `2026-12-02 10:0${at}`, text }));
		const all = ticket({ comments: [long, ...more], description: "Is it done? Yes." });
		const merge = mergedTicket(was, all);
		expect(merge.changes).toEqual(["3 comments"]);
		expect(merge.text.endsWith("**2026-12-02 10:00**\n\nYes\n\n**2026-12-02 10:01**\n\ndone\n\n**2026-12-02 10:02**\n\nPing me.\n")).toBe(true);
		expect(mergedTicket(merge.text, all).changes).toEqual([]);
		expect(mergedTicket(merge.text.replace(/\n/g, "\r\n"), all).changes).toEqual([]);
	});

	test("comments without a time are known by all of their words", () => {
		const two = ticket({ comments: [{ text: "One.\n\nTwo." }, { text: "Yes" }, { text: "Yes" }] });
		expect(mergedTicket(file(two), two).changes).toEqual([]);
		expect(mergedTicket(file(two), ticket({ comments: [...two.comments!, { text: "One." }, { text: "Yes" }] })).changes).toEqual(["2 comments"]);
	});

	test("a state set here is a difference like any other, said whole", () => {
		const merge = mergedTicket(file(first).replace("status: To Do", "status: done"), first);
		expect(merge.changes).toEqual(["status: done → To Do"]);
		expect(merge.fieldsOnly).toBe(true);
	});

	test("a file laid out another way keeps its words, and its line endings", () => {
		const own = "---\r\nticket: RGT-1\r\ntitle: Check lots\r\nstatus: To Do\r\n---\r\n\r\n# Mine\r\n\r\nAll mine.\r\n";
		const merge = mergedTicket(own, first);
		expect(merge.changes).toEqual(["1 comment"]);
		expect(merge.text.startsWith(own.trimEnd())).toBe(true);
		expect(/[^\r]\n/.test(merge.text)).toBe(false);
	});
});
