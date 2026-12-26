// The files that changed since a tag, a branch or a commit, with the tickets the commits that touched them name: what a
// turnover asks for (ADR 0087). Git says what changed; here it is put together. Nothing is guessed: a commit that names
// no ticket is said to name none.
import { csvRow } from "./csv";
import type { TicketGitCommit } from "./protocol";

/** What git answers: the difference between the two, and the commits between them with their whole messages. */
export type FilesSince = {
	files: { path: string; change: "added" | "changed" | "deleted" }[];
	/** Of these, the ones that differ in nothing but how their lines end: CR LF, or blanks at the end. */
	endsOnly: string[];
	commits: TicketGitCommit[];
	/** How many commits the other side has that are not here. What they changed is not in the list. */
	notHere: number;
};

export type FileSince = { path: string; change: FilesSince["files"][number]["change"]; tickets: string[]; unnamed: string[]; endsOnly: boolean };

/** Words of the same form that are names of standards, and never a ticket unless the project has tickets of that name. */
const STANDARDS = new Set(["AES", "CP", "CVE", "ECMA", "IEC", "ISO", "MD", "RFC", "RSA", "SHA", "TLS", "UTF", "WCAG"]);
const prefixOf = (key: string) => key.slice(0, key.indexOf("-"));

/**
 * The tickets a commit's message names, each once, in their order there. `known` are the keys of the project's own: where
 * the message names one of that kind, a word of the same form (a freezer, a device) is no ticket.
 */
export function ticketsNamed(message: string, known: readonly string[] = []): string[] {
	const own = new Set(known.map((key) => prefixOf(key.toUpperCase())));
	const found = [...message.matchAll(/(?<![\w-])[A-Z][A-Z0-9_]{1,19}-\d+(?![\w-]|\.\d)/g)].map(([key]) => key);
	const ours = [...new Set(found)].filter((key) => own.has(prefixOf(key)));
	return ours.length ? ours : [...new Set(found)].filter((key) => !STANDARDS.has(prefixOf(key)));
}

const inOrder = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** The commits that were taken back since, with the ones that did it, as git writes it in their messages. */
function takenBack(commits: readonly TicketGitCommit[]): Set<string> {
	const out = new Set<string>();
	// The newest first: what reverts a commit counts for nothing when it was reverted itself.
	for (const commit of commits) {
		if (out.has(commit.sha)) continue;
		const of = /^This reverts commit ([0-9a-f]{40})\b/m.exec(commit.subject)?.[1];
		if (of && commits.some((each) => each.sha === of)) out.add(commit.sha).add(of);
	}
	return out;
}

/**
 * Each file with the tickets of the commits that touched it, and the subjects of those that name none. A commit that was
 * reverted since is left out with the revert, unless a file has no other: something of it is left then.
 */
export function filesWithTickets(since: FilesSince, known: readonly string[] = []): FileSince[] {
	const touched = new Map<string, { tickets: Set<string>; unnamed: string[] }>();
	const gone = takenBack(since.commits);
	const stays = new Set(since.commits.filter((commit) => !gone.has(commit.sha)).flatMap((commit) => commit.files.map((file) => file.path)));
	for (const commit of since.commits) {
		const tickets = ticketsNamed(commit.subject, known);
		for (const { path, inWorkspace } of commit.files) {
			if (inWorkspace === false || (gone.has(commit.sha) && stays.has(path))) continue;
			const of = touched.get(path) ?? { tickets: new Set(), unnamed: [] };
			touched.set(path, of);
			for (const ticket of tickets) of.tickets.add(ticket);
			if (!tickets.length) of.unnamed.push(`${commit.shortSha} ${commit.subject.split(/\r?\n/)[0]!.trim()}`);
		}
	}
	const ends = new Set(since.endsOnly);
	return since.files
		.map(({ path, change }) => ({ path, change, tickets: [...(touched.get(path)?.tickets ?? [])].sort(inOrder), unnamed: touched.get(path)?.unnamed ?? [], endsOnly: ends.has(path) }))
		.sort((a, b) => inOrder(a.path, b.path));
}

const noteOf = (file: FileSince) =>
	[file.endsOnly ? "Only the line ends or blanks at line ends differ" : "", file.unnamed.length ? `No ticket named in ${file.unnamed.join("; ")}` : ""].filter(Boolean).join(". ");

/** The list as a table. The fourth column is there only when a file has something to be said of it. */
export function filesCsv(files: readonly FileSince[]): string {
	const noted = files.some((file) => noteOf(file));
	const rows = files.map((file) => [file.path, file.change.toUpperCase(), file.tickets.join(" "), ...(noted ? [noteOf(file)] : [])]);
	return `${[["File", "Change", "Tickets", ...(noted ? ["Note"] : [])], ...rows].map((row) => csvRow(row, ",")).join("\n")}\n`;
}
