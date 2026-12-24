// What an export would change in a ticket that is here already (ADR 0066): worked out whole and named field by field,
// for a person to take or leave. Nothing is written here.
import { marked } from "marked";
import { addToFrontMatterList, bodyOffset, frontMatter, many, one, withFrontMatter } from "./frontMatter";
import { closedFences } from "./catalog";
import { PROMPTS } from "./projectDocs";
import type { ImportedTicket, TicketComment } from "./ticketImport";

export type TicketMerge = {
	text: string;
	/** What differs, each in a few words: "status: To Do → Done", "description", "2 comments". */
	changes: string[];
	/** Every change is said whole by `changes`: a value of a field, and nothing of the text. */
	fieldsOnly: boolean;
	/** Fields the file lays out over several lines, which are left as they are. */
	unset: string[];
	/** The file's front matter opens and is never closed: it takes no value. */
	unclosed: boolean;
};

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
/** The words of a description. The number of a list's item is not one: it was "1." for every item once. */
const asWords = (text: string) => squeezed(text.replace(/^([ \t]*)\d+\. /gm, (_, indent: string) => `${indent}1. `));
const ASKED = /^## What is asked[ \t]*$/;
export const COMMENTS = "## Comments in the ticket system";

/** The lines of a document that stand in a block of HTML, where "# x" is no heading. One that is never closed is not a block. */
function taggedLines(text: string): Set<number> {
	const found = new Set<number>();
	if (!/^ {0,3}</m.test(text)) return found;
	try {
		let line = 0;
		marked.lexer(text.replace(/\r\n/g, "\n")).forEach((token, at, tokens) => {
			const lines = token.raw.split("\n").length - 1;
			if (token.type === "html" && at < tokens.length - 1) for (let n = 0; n <= lines; n++) if (n < lines || !token.raw.endsWith("\n")) found.add(line + n);
			line += lines;
		});
	} catch {
		return new Set();
	}
	return found;
}

/** A section of a document: from the line after its heading to the next heading of its level, or the end. */
function section(text: string, heading: RegExp): { from: number; to: number } | null {
	const inCode = closedFences(text);
	let at = bodyOffset(text);
	let from = -1;
	const inTags = taggedLines(text.slice(at));
	for (const [n, line] of text.slice(at).split("\n").entries()) {
		const start = at;
		at += line.length + 1;
		if (inCode.some(([a, b]) => start >= a && start < b) || inTags.has(n)) continue;
		if (from >= 0 && /^#{1,2} /.test(line)) return { from, to: start };
		if (from < 0 && heading.test(line.trimEnd())) from = Math.min(at, text.length);
	}
	return from < 0 ? null : { from, to: text.length };
}

const written = (comment: TicketComment) => {
	// A name alone would not be taken for a comment's head when the file is read again.
	const head = comment.when && [comment.when, comment.who].filter(Boolean).join(", ");
	return `${head ? `**${head}**\n\n` : ""}${comment.text.trim()}`;
};

/**
 * The comments of the export that the ticket does not have yet, looked for under their heading only. A comment is there
 * when all of its words stand there as one, at its time; then when another one of its time does, whose words were changed
 * here. A word like "Yes" that stands anywhere else says nothing.
 */
function newComments(text: string, comments: readonly TicketComment[]): TicketComment[] {
	const held = section(text, new RegExp(`^${COMMENTS}$`));
	if (!held) return [...comments];
	// What stands under each time, and before the first; its paragraphs, for a comment that has no time.
	const times = new Set(comments.map((comment) => comment.when));
	const there: { when: string; parts: string[] }[] = [{ when: "", parts: [] }];
	for (const part of text.slice(held.from, held.to).split(/\r?\n[ \t]*\r?\n/)) {
		const lines = part.trim().split(/\r?\n/);
		const bold = /^\*\*(.+)\*\*$/.exec(lines[0]!.trim())?.[1];
		// The time alone: who wrote it stands after it where names came in, and says nothing of which comment it is.
		const timed = bold && [...times].find((time) => time && (bold === time || bold.startsWith(`${time}, `)));
		const when = timed || (bold && /^\d[^*]*$/.test(bold) ? bold : undefined);
		if (when) there.push({ when, parts: [] });
		const words = squeezed(lines.slice(when ? 1 : 0).join("\n"));
		if (words) there.at(-1)!.parts.push(words);
	}
	const fresh = new Set(comments);
	const words = (comment: TicketComment) => squeezed(comment.text);
	const take = (comment: TicketComment, at: number) => {
		if (at < 0) return;
		there.splice(at, 1);
		fresh.delete(comment);
	};
	const timed = comments.filter((comment) => comment.when);
	for (const comment of timed) take(comment, there.findIndex((each) => each.when === comment.when && each.parts.join(" ") === words(comment)));
	for (const comment of timed) if (fresh.has(comment)) take(comment, there.findIndex((each) => each.when === comment.when));
	for (const comment of comments) {
		if (comment.when) continue;
		for (const { parts } of there) {
			const from = parts.findIndex((_, at) => parts.some((_, to) => to >= at && parts.slice(at, to + 1).join(" ") === words(comment)));
			if (from < 0) continue;
			let to = from + 1;
			while (parts.slice(from, to).join(" ") !== words(comment)) to++;
			parts.splice(from, to - from);
			fresh.delete(comment);
			break;
		}
	}
	return comments.filter((comment) => fresh.has(comment));
}

/** The ticket with these comments under the ones it has, at its end. */
export function withComments(text: string, comments: readonly TicketComment[]): string {
	if (!comments.length) return text;
	const added = comments.map(written).join("\n\n");
	const held = section(text, new RegExp(`^${COMMENTS}$`));
	if (!held) return `${text.trimEnd()}\n\n${COMMENTS}\n\n${added}\n`;
	const rest = text.slice(held.to);
	return `${text.slice(0, held.to).trimEnd()}\n\n${added}\n${rest ? `\n${rest}` : ""}`;
}

export function mergedTicket(was: string, ticket: ImportedTicket): TicketMerge {
	const { values } = frontMatter(was);
	const changes: string[] = [];
	const unset: string[] = [];
	let unclosed = false;
	let fieldsOnly = true;
	let now = was;
	const kept = (field: string, next: string | null, change: string) => {
		if (next === null) {
			if (frontMatter(now).lines) unset.push(field);
			else unclosed = true;
		} else if (next !== now) {
			now = next;
			changes.push(change);
		}
	};
	for (const field of ["status", "title", "type", "release", "priority", "parent", "source"] as const) {
		const value = ticket[field];
		const old = one(values[field]);
		if (!value || old.toLowerCase() === value.toLowerCase()) continue;
		kept(field, withFrontMatter(now, field, value), `${field}: ${old || "none"} → ${value}`);
	}
	// The heading goes with the title while it is still "# KEY: the old title". A function, so that no "$" is read in it.
	const oldTitle = one(values.title);
	if (oldTitle && ticket.title && oldTitle.toLowerCase() !== ticket.title.toLowerCase()) {
		const quoted = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		now = now.replace(new RegExp(`^(#\\s+${quoted(ticket.key)}:\\s+)${quoted(oldTitle)}\\s*$`, "m"), (_, prefix: string) => `${prefix}${ticket.title}`);
	}
	for (const [field, keys] of [
		["tags", ticket.tags],
		["related", ticket.related],
		["blocks", ticket.blocks],
		["blocked-by", ticket.blockedBy],
	] as const) {
		const have = new Set(many(values[field]).map((key) => key.toLowerCase()));
		for (const key of keys ?? []) if (!have.has(key.toLowerCase())) kept(field, addToFrontMatterList(now, field, key), `${field}: + ${key}`);
	}
	// Under its own heading only: a ticket that was laid out another way keeps its words.
	const said = ticket.description.trim();
	const asked = said ? section(now, ASKED) : null;
	if (asked && asWords(now.slice(asked.from, asked.to)) !== asWords(said)) {
		const blank = now.slice(asked.from, asked.to).includes(PROMPTS.ticket);
		const rest = now.slice(asked.to);
		now = `${now.slice(0, asked.from).trimEnd()}\n\n${blank ? now.slice(asked.from, asked.to).trim().replace(PROMPTS.ticket, () => said) : said}\n${rest ? `\n${rest}` : ""}`;
		changes.push("description");
		fieldsOnly = false;
	}
	const comments = newComments(now, ticket.comments ?? []);
	if (comments.length) {
		now = withComments(now, comments);
		changes.push(comments.length === 1 ? "1 comment" : `${comments.length} comments`);
		fieldsOnly = false;
	}
	// In the line endings the file has.
	if (now !== was && was.includes("\r\n") && !/(?:^|[^\r])\n/.test(was)) now = now.replace(/\r?\n/g, "\r\n");
	return { text: now, changes, fieldsOnly, unset, unclosed };
}
