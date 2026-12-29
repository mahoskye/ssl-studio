// A ticket as it stands in a list to pick from.
import { relativeTo } from "./paths";
import { toneOf } from "./projectDocs";
import type { DocFile } from "./protocol";

/** Its title without the key, which stands beside it: "Mark dry gauges" of `# WL-8: Mark dry gauges`. */
export function titleOfTicket({ title = "", ticket = "" }: Pick<DocFile, "title" | "ticket">): string {
	const rest = title.slice(ticket.length);
	return title.toLowerCase().startsWith(ticket.toLowerCase()) && !/^[\p{L}\d]/u.test(rest) ? rest.replace(/^[\s:—–-]+/, "") : title;
}

/** A ticket as a row of the list: its key and title, its status, its file. It is found by any of the three. */
export function ticketRow(doc: DocFile, root: string | undefined, current = "") {
	const key = doc.ticket!;
	const title = titleOfTicket(doc);
	return {
		value: key,
		label: title ? `${key} — ${title}` : key,
		icon: "tag" as const,
		badge: doc.status ? { text: doc.status, tone: toneOf(doc.status) } : undefined,
		detail: relativeTo(root, doc.path).replace(/\\/g, "/"),
		checked: current.toLowerCase() === key.toLowerCase(),
		keywords: [key, doc.title ?? "", doc.status ?? ""].filter(Boolean).join(" "),
	};
}
