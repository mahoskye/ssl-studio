// The tickets of the project as a list to pick from: the ticket of a plan, and the one that the call graph is lit for.
import { expect, test } from "bun:test";
import type { DocFile } from "../src/shared/protocol";
import { ticketRow, titleOfTicket } from "../src/shared/ticketRow";

const doc = (ticket: string, title: string, status?: string) => ({ path: `/wells/docs/tickets/${ticket}.md`, name: `${ticket}.md`, group: "tickets", exists: true, ticket, title, ...(status ? { status } : {}) }) as unknown as DocFile;

test("a ticket is listed by its key and what it is about, with its status, and is found by each of them", () => {
	const row = ticketRow(doc("WL-8", "WL-8: Mark dry gauges", "Done"), "/wells", "wl-8");
	expect(row).toMatchObject({ value: "WL-8", label: "WL-8 — Mark dry gauges", detail: "docs/tickets/WL-8.md", checked: true, badge: { text: "Done" } });
	for (const word of ["WL-8", "dry", "Done"]) expect(row.keywords).toContain(word);
	expect(ticketRow(doc("WL-9", "Read the tide gauge twice"), "/wells", "WL-8")).toMatchObject({ label: "WL-9 — Read the tide gauge twice", checked: false, badge: undefined });
});

test("the title of a ticket is said without the key that stands beside it", () => {
	expect(titleOfTicket(doc("WL-8", "WL-8 – Mark dry gauges"))).toBe("Mark dry gauges");
	expect(titleOfTicket(doc("WL-8", "wl-8"))).toBe("");
	// The key of another ticket is part of the title.
	expect(titleOfTicket(doc("WL-8", "WL-80 comes first"))).toBe("WL-80 comes first");
});
