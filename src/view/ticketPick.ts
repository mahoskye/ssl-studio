// The tickets of the project as a list to pick from: what a plan is for, and what the call graph is lit for.
import { isCatalog } from "../shared/projectDocs";
import type { DocFile } from "../shared/protocol";
import { ticketRow } from "../shared/ticketRow";
import { quickPick, type QuickPickOption } from "./dialogs";
import { docs } from "./project";
import { notify, state } from "./state";

/** The tickets that are there, in the order of their keys. */
export const projectTickets = (): DocFile[] =>
	docs()
		.filter((d) => d.exists && !isCatalog(d) && d.group === "tickets" && d.ticket)
		.sort((a, b) => a.ticket!.localeCompare(b.ticket!, undefined, { numeric: true, sensitivity: "base" }));

/** The ticket with that key, if the project has it. */
export const ticketNamed = (key: string): DocFile | null => docs().find((d) => d.group === "tickets" && d.exists && d.ticket?.toLowerCase() === key.trim().toLowerCase()) ?? null;

export const TICKET_FILTER = "Filter tickets by key, title, or status…";

/** Asks which ticket something belongs to, out of those of the project: its key, "" for none, `null` when nothing was chosen. */
export async function pickTicketKey(title: string, current = ""): Promise<string | null> {
	const items: QuickPickOption<string>[] = projectTickets().map((t) => ticketRow(t, state.workspace?.root, current));
	if (!items.length) {
		// A list with "No ticket" alone would take the key off at the first Enter.
		notify(`This project has no tickets in docs/tickets/ yet${current ? `, so ${current} is not there either` : ""}.`);
		return null;
	}
	if (current) items.push({ value: "", label: "No ticket", icon: "close", detail: `${current} is taken off` });
	return quickPick<string>({ title, placeholder: TICKET_FILTER, items });
}
