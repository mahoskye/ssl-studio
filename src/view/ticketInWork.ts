// The ticket that is at work, for every place that names one: the box of a commit, "Ticket commits", what goes along with
// a question to the agent, the message of a stash. How it is told is in ticketsInWork (src/shared/workContext.ts); here is
// only what the window knows of it. A command that works on the document in front asks for `ticketAtHand` instead
// (projectDocs.ts).
import { snapshot } from "solid-js";
import { isInside } from "../shared/paths";
import { ticketsInWork, type TicketBy, type TicketInWork, type WorkAtHand } from "../shared/workContext";
import { gitStatus } from "./git";
import { docs } from "./project";
import { ticketOfOpen } from "./projectDocs";
import { activePath, state } from "./state";

type Status = WorkAtHand["status"];
/** The answer for what git said once, what else it goes by, and the open file where that was asked for. */
type Told = { by: readonly unknown[]; open?: readonly [path: string | null, says: string]; at: TicketInWork[] };
const told = new WeakMap<object, Told>();
const NO_STATUS = {};
const alike = (a: readonly unknown[], b: readonly unknown[]) => a.every((one, at) => one === b[at]);

/**
 * With many changed files the rule reads every document for each of them, and several places ask for the ticket, some at
 * each key that is typed: it is worked out once, until something that it goes by is another.
 */
function toldOnce({ docs, root, status, chosen }: Omit<WorkAtHand, "open" | "openSays">, path: () => string | null): TicketInWork[] {
	const by = [docs, root, chosen];
	const opened = () => [path(), ticketOfOpen(path())] as const;
	const had = told.get(status ?? NO_STATUS);
	if (had && alike(had.by, by) && (!had.open || alike(had.open, opened()))) return had.at;
	let open: Told["open"];
	const now = () => (open ??= opened());
	const at = ticketsInWork({ docs, root, status, chosen, open: () => now()[0], openSays: () => now()[1] });
	told.set(status ?? NO_STATUS, { by, open, at });
	return at;
}

/** The tickets the work can be for, the one that is meant first. `status` is that of the project's own repository. */
export const ticketsAtWork = (status: Status = gitStatus()): TicketInWork[] =>
	toldOnce({ docs: docs(), root: state.workspace?.root, status, chosen: state.settings.activeTicket?.trim() }, activePath);

/** The same from what the window is about to show: a folder, a tab or a setting changed just now counts already. */
export function ticketsAtWorkNow(): TicketInWork[] {
	const now = snapshot(state);
	const root = now.workspace?.root;
	const status = gitStatus();
	/** Those of this folder: the list itself where that is all of them. */
	const here = <T extends { path: string }>(all: T[]) => {
		const inside = root ? all.filter((each) => isInside(root, each.path)) : all;
		return inside.length === all.length ? all : inside;
	};
	const files = here(status?.files ?? []);
	return toldOnce({ docs: here(docs()), root, status: status && files !== status.files ? { ...status, files } : status, chosen: now.settings.activeTicket?.trim() }, () => now.groups[now.activeGroup]?.active ?? null);
}

/** The active ticket, where it is another one than this. */
export const activeBeside = ({ key }: TicketInWork): string => {
	const active = state.settings.activeTicket?.trim() ?? "";
	return active.toLowerCase() === key.toLowerCase() ? "" : active;
};

const WHY: Record<TicketBy, string> = {
	changes: "The changed files are for it",
	chosen: "It is the active ticket",
	branch: "The branch is named after it",
	scripts: "It names what has changed",
	open: "The open file is for it",
	progress: "It is the only one in progress",
};
/** Why it is this one, for a tooltip; and which one is the active ticket, where that is another. */
export const whyThisTicket = (ticket: TicketInWork): string => `${WHY[ticket.by]}${activeBeside(ticket) ? `. The active ticket is ${activeBeside(ticket)}` : ""}`;
