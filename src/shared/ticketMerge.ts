// What an export would change in a ticket that is here already (ADR 0066): worked out whole and named field by field,
// for a person to take or leave. Nothing is written here.
import { marked } from "marked";
import { addToFrontMatterList, bodyOffset, frontMatter, many, one, withFrontMatter } from "./frontMatter";
import { closedFences } from "./catalog";
import { PROMPTS, toneOf } from "./projectDocs";
import { criteriaOf, type ImportedTicket, type TicketComment, type TicketPart } from "./ticketImport";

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
	/** The ticket is finished once this is taken, and so many of its criteria are not ticked: a word on it, else "". */
	leftOpen: string;
};

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
/**
 * A text with no blanks beside the bars of a table's rows: "|a|b|" and "| a | b |" are the same row, and a table may be
 * set out in columns here. Its rule has no words, however long it is drawn. A bar in code or behind a backslash ends no
 * cell, and the blanks within one are its words.
 */
function withBareBars(text: string): string {
	if (!/^[ \t>]*\|/m.test(text)) return text;
	const inCode = closedFences(text);
	let at = 0;
	return text
		.split("\n")
		.map((line) => {
			const start = at;
			at += line.length + 1;
			if (!/^[ \t]*(?:>[ \t]*)*\|.*\|\s*$/.test(line) || inCode.some(([a, b]) => start >= a && start < b)) return line;
			if (/^[ \t>]*\|(?:[ \t]*:?-+:?[ \t]*\|)+\s*$/.test(line)) return "";
			return line.replace(/(?<!`)(`+)(?!`).*?[^`]\1(?!`)|\\.|[ \t]*\|[ \t]*|[ \t]{2,}/g, (found) => (found.trim() === "|" ? "|" : found.replace(/[ \t]{2,}/g, (blanks) => "\uE000".repeat(blanks.length))));
		})
		.join("\n");
}
/** The words of a description. The number of a list's item is not one: it was "1." for every item once. */
const asWords = (text: string) => squeezed(withBareBars(text).replace(/^([ \t]*)\d+\. /gm, (_, indent: string) => `${indent}1. `));
const ASKED = /^## What is asked[ \t]*$/;
const DONE = /^## What done looks like[ \t]*$/;
/** The template's own line, which nobody asked for. */
const UNASKED = /^What must be true when this is done:/;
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
	for (const part of withBareBars(text.slice(held.from, held.to)).split(/\r?\n[ \t]*\r?\n/)) {
		const lines = part.trim().split(/\r?\n/);
		const bold = /^\*\*(.+)\*\*$/.exec(lines[0]!.trim())?.[1];
		// The time alone: who wrote it stands after it where names came in, and says nothing of which comment it is.
		const timed = bold && [...times].find((time) => time && (bold === time || bold.startsWith(`${time}, `)));
		const when = timed || (bold && /^\d[^*]*$/.test(bold) ? bold : undefined);
		if (when) there.push({ when, parts: [] });
		const words = squeezed(lines.slice(when ? 1 : 0).join("\n"));
		if (words) there.at(-1)!.parts.push(words);
	}
	const words = (comment: TicketComment) => squeezed(withBareBars(comment.text));
	// One that is nothing but dashes between bars has no words to be found by.
	const fresh = new Set(comments.filter(words));
	const take = (comment: TicketComment, at: number, lines = Infinity) => {
		if (at < 0) return;
		// What stands under its last word may be a comment that has no time: that one is looked for below.
		const [each] = there.splice(at, 1);
		if (lines < each!.parts.length) there.push({ when: "", parts: each!.parts.slice(lines) });
		fresh.delete(comment);
	};
	/** How many of the paragraphs, from the first, are the comment whole. */
	const whole = (comment: TicketComment, parts: readonly string[]) => parts.findIndex((_, to) => parts.slice(0, to + 1).join(" ") === words(comment)) + 1;
	const timeless = comments.some((comment) => !comment.when);
	const timed = comments.filter((comment) => comment.when);
	for (const comment of timed) take(comment, there.findIndex((each) => each.when === comment.when && each.parts.join(" ") === words(comment)));
	if (timeless)
		for (const comment of timed) {
			const at = fresh.has(comment) ? there.findIndex((each) => each.when === comment.when && whole(comment, each.parts) > 0) : -1;
			if (at >= 0) take(comment, at, whole(comment, there[at]!.parts));
		}
	for (const comment of timed) if (fresh.has(comment)) take(comment, there.findIndex((each) => each.when === comment.when), timeless ? 0 : Infinity);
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

type Item = { from: number; to: number; raw: string; words: string };
/** The items of a text that can be ticked, each with what is set in under it. Nested ones are part of theirs. */
function tickable(text: string): Item[] {
	const inCode = closedFences(text);
	const found: Item[] = [];
	let open = false;
	let at = 0;
	for (const line of text.split("\n")) {
		const [start, end] = [at, Math.min(at + line.length + 1, text.length)];
		at += line.length + 1;
		const code = inCode.some(([a, b]) => start >= a && start < b);
		if (!code && /^[-*+] \[[ xX]\] /.test(line)) {
			found.push({ from: start, to: end, raw: "", words: "" });
			open = true;
		} else if (open && line.trim()) {
			if (code || /^\s/.test(line)) found[found.length - 1]!.to = end;
			else open = false;
		}
	}
	for (const item of found) {
		item.raw = text.slice(item.from, item.to).trimEnd();
		item.words = squeezed(item.raw.slice(6));
	}
	return found;
}

/** How much of two texts is the same words, from 0 to 1. A text of some length that the other one has nearly whole is that one, added to. */
function likeness(a: string, b: string): number {
	const [one, other] = [a, b].map((text) => new Set(text.toLowerCase().split(/[\s.,;:]+/).filter(Boolean))) as [Set<string>, Set<string>];
	const shared = [...one].filter((word) => other.has(word)).length;
	const shorter = Math.min(one.size, other.size);
	return Math.max((2 * shared) / (one.size + other.size || 1), shorter > 5 ? shared / shorter - 0.2 : 0);
}

/**
 * The ticket with the criteria of the export that it does not have, word for word, under its own heading. One that says
 * nearly the same as an item the export no longer has takes that one's place, and is open again: what was done was
 * something else. Any other comes after the one it follows in the export. Nothing else goes: an item that only the ticket
 * has may be the developer's own.
 */
function withCriteria(text: string, asked: string): { text: string; changed: number; added: number } {
	const place = asked && section(text, DONE);
	if (!place) return { text, changed: 0, added: 0 };
	const [wanted, all] = [tickable(asked), tickable(text)];
	const mine = all.filter((item) => item.from >= place.from && item.from < place.to);
	const known = new Set(wanted.map((item) => item.words));
	const free = new Set(mine.filter((item) => !known.has(item.words)));
	const blank = [...free].find((item) => UNASKED.test(item.words));
	if (blank) free.delete(blank);
	const instead = new Map<Item, string>();
	const after = new Map<Item | undefined, string[]>();
	let last: Item | undefined;
	for (const item of wanted) {
		const there = mine.find((each) => each.words === item.words);
		if (there) last = there;
		if (all.some((each) => each.words === item.words)) continue;
		const [nearest] = [...free].map((each) => ({ each, like: likeness(each.words, item.words) })).sort((a, b) => b.like - a.like);
		if (nearest && nearest.like > 0.6) {
			free.delete(nearest.each);
			instead.set((last = nearest.each), item.raw);
		} else after.set(last, [...(after.get(last) ?? []), item.raw]);
	}
	const added = [...after.values()].flat().length;
	if (!added && !instead.size) return { text, changed: 0, added: 0 };
	const first = after.get(undefined)?.join("\n");
	const lines = (item: Item, own: string) => [item === mine[0] ? first : "", own, ...(after.get(item) ?? [])].filter(Boolean).join("\n");
	let now = text;
	for (const item of mine.toReversed()) {
		const own = item === blank && added ? "" : (instead.get(item) ?? item.raw);
		now = `${now.slice(0, item.from)}${lines(item, own)}${now.slice(item.from + item.raw.length)}`;
	}
	if (!mine.length) {
		const rest = text.slice(place.to);
		now = `${text.slice(0, place.to).trimEnd()}\n\n${first}\n${rest ? `\n${rest}` : ""}`;
	}
	return { text: now, changed: instead.size, added };
}

/** What a finished ticket has open under what done looks like, in a few words; "" where it is not finished or has nothing open. */
function leftOpen(text: string): string {
	const status = one(frontMatter(text).values.status);
	const place = toneOf(status) === "done" ? section(text, DONE) : null;
	const open = place ? tickable(text.slice(place.from, place.to)).filter((item) => item.raw.startsWith("[ ]", 2) && !UNASKED.test(item.words)).length : 0;
	return open ? `${status}, with ${open === 1 ? "1 criterion" : `${open} criteria`} open` : "";
}

/** The state of a finished ticket that is asked for something else than it was when it was finished; "" where it is not finished. */
function askedAnew(text: string): string {
	const status = one(frontMatter(text).values.status);
	return toneOf(status) === "done" ? `${status}, and what it asks has changed` : "";
}

/** The ticket with what is asked under a heading of its own, before the first one of its level. */
function withAsked(text: string, said: string): string {
	const first = section(text, /^## /);
	const at = first ? text.lastIndexOf("\n", first.from - 2) + 1 : text.length;
	const rest = text.slice(at);
	return `${text.slice(0, at).trimEnd()}\n\n## What is asked\n\n${said}\n${rest ? `\n${rest}` : ""}`;
}

/** `changedThere`: what the ticket holds is what the export has changed since it was last taken in (`changedSince`). */
export function mergedTicket(was: string, ticket: ImportedTicket, changedThere = false): TicketMerge {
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
	for (const field of ["status", "title", "type", "release", "priority", "due", "parent", "source"] as const) {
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
	// Under its own heading only: a ticket that was laid out another way keeps its words. That others are asked for now is
	// told all the same, and they come in beside those.
	const said = ticket.description.trim();
	const asked = said ? section(now, ASKED) : null;
	const isBeside = Boolean(said) && !asked && changedThere && !asWords(now).includes(asWords(said));
	if (isBeside) {
		now = withAsked(now, said);
		changes.push('description, under a new "What is asked"');
		fieldsOnly = false;
	}
	if (asked && asWords(now.slice(asked.from, asked.to)) !== asWords(said)) {
		const blank = now.slice(asked.from, asked.to).includes(PROMPTS.ticket);
		const rest = now.slice(asked.to);
		now = `${now.slice(0, asked.from).trimEnd()}\n\n${blank ? now.slice(asked.from, asked.to).trim().replace(PROMPTS.ticket, () => said) : said}\n${rest ? `\n${rest}` : ""}`;
		changes.push("description");
		fieldsOnly = false;
	}
	const done = withCriteria(now, criteriaOf(ticket));
	for (const [count, what] of [[done.changed, "changed"], [done.added, "new"]] as const) {
		if (!count) continue;
		now = done.text;
		changes.push(`${count === 1 ? "1 criterion" : `${count} criteria`} ${what}`);
		fieldsOnly = false;
	}
	const comments = newComments(now, ticket.comments ?? []);
	if (comments.length) {
		now = withComments(now, comments);
		changes.push(comments.length === 1 ? "1 new comment" : `${comments.length} new comments`);
		fieldsOnly = false;
	}
	// In the line endings the file has.
	if (now !== was && was.includes("\r\n") && !/(?:^|[^\r])\n/.test(was)) now = now.replace(/\r?\n/g, "\r\n");
	// Said where this brings it about: a state that finishes the ticket, or a criterion that is new or changed.
	const tells = changes.some((change) => /^status: | criteri(?:on|a) (?:new|changed)$/.test(change));
	// Finished here before: one that comes in finished, with other words for what was asked, was finished by them.
	const anew = (isBeside || changes.includes("description")) && askedAnew(was) ? askedAnew(now) : "";
	return { text: now, changes, fieldsOnly, unset, unclosed, leftOpen: (tells ? leftOpen(now) : "") || anew };
}

/** A short sign of a text: another text has another, and what it said cannot be read from it. */
export function signOf(text: string): string {
	let [a, b] = [0x811c9dc5, 0x1505];
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193);
		b = (Math.imul(b, 33) ^ code) | 0;
	}
	return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

const PARTS = ["title", "status", "type", "release", "priority", "due", "tags", "source", "parent", "related", "blocks", "blockedBy", "description", "acceptanceCriteria", "comments"] as const;

/**
 * The signs of what an export said of a ticket, part by part, to be kept until the next one is read.
 * `before`: the sign of the whole ticket as it was here before the export was taken into it. `asked`: that of the
 * description's words alone, which its section in the ticket is held against.
 */
export type TicketSigns = Partial<Record<(typeof PARTS)[number] | "before" | "asked", string>>;
export const signsOf = (ticket: ImportedTicket): TicketSigns => ({
	...Object.fromEntries(PARTS.map((part) => [part, signOf(JSON.stringify(ticket[part] ?? null))])),
	...(ticket.description.trim() ? { asked: signOf(asWords(ticket.description)) } : {}),
});

/**
 * What is known of a ticket once this export was taken in. `unsaid`: the parts that it has no column for. Of them it says
 * nothing, and what an earlier one said stays known.
 */
export const signsAfter = (last: TicketSigns | undefined, ticket: ImportedTicket, unsaid: readonly TicketPart[] = []): TicketSigns => {
	const now = signsOf(ticket);
	const asked = now.asked ?? last?.asked;
	return { ...now, ...Object.fromEntries(unsaid.map((part) => [part, last?.[part] ?? now[part]])), ...(asked ? { asked } : {}) };
};

/** The ticket with those of its parts alone that say what they said when it was last taken in, or with the others. */
function partsOf(ticket: ImportedTicket, last: TicketSigns, which: "same" | "changed"): ImportedTicket {
	const now = signsOf(ticket);
	const left: ImportedTicket = { key: ticket.key, title: "", related: [], description: "" };
	for (const part of PARTS) if ((last[part] === now[part]) === (which === "same") && ticket[part] !== undefined) Object.assign(left, { [part]: ticket[part] });
	return left;
}

/**
 * What of a ticket has changed in the other system since it was last taken in: the parts that say what they said then
 * are left out. A ticket worked on here differs from every later export, and there is nothing in that to settle: taken
 * for a change there, it set finished work back to "To Do".
 */
export const changedSince = (ticket: ImportedTicket, last: TicketSigns | undefined): ImportedTicket => (last ? partsOf(ticket, last, "changed") : ticket);

/**
 * What has changed in a ticket on this side since it was last taken in, in a few words: "status Done", "2 of 3 ticked".
 * Notes and links that only this side has are no part of an export and are not named. Of a ticket of which no import is
 * remembered nobody can tell which side changed it, and nothing is said.
 */
export function changedHere(was: string, ticket: ImportedTicket, last: TicketSigns | undefined): string[] {
	if (!last) return [];
	const { values } = frontMatter(was);
	const said = mergedTicket(was, partsOf(ticket, last, "same")).changes.map((change) => {
		const field = /^([a-z-]+): /.exec(change)?.[1];
		if (field) return /^(?:status|type|release|priority|due)$/.test(field) ? `${field} ${one(values[field]) || "none"}` : field;
		return change.replace(/^.*criteri(?:on|a) \w+$/, "criteria").replace(/^.*new comments?$/, "comments");
	});
	const text = was.replace(/\r\n/g, "\n");
	const asked = section(text, ASKED);
	// Changed on both sides. Taking the export's puts its words in the place of these.
	if (asked && last.asked && last.description !== signsOf(ticket).description && signOf(asWords(text.slice(asked.from, asked.to))) !== last.asked) said.push("description");
	const place = section(text, DONE);
	const items = place ? tickable(text.slice(place.from, place.to)).filter((item) => !UNASKED.test(item.words)) : [];
	// They come in open, whatever the export says of them.
	const ticked = items.filter((item) => !item.raw.startsWith("[ ]", 2)).length;
	if (ticked) said.push(`${ticked} of ${items.length} ticked`);
	return [...new Set(said)];
}
