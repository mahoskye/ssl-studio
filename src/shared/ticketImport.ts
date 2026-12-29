import type { Table } from "./csv";
import { marked, type Token, type Tokens } from "marked";
import { adfToMarkdown, isAdf } from "./adf";
import { withFenceClosed } from "./catalog";
import { htmlToMarkdown } from "./htmlToMarkdown";
import { ticketKey } from "./projectDocs";
import { allReleases, releaseField } from "./releases";
import { wikiToMarkdown } from "./wikiMarkup";

export { htmlToMarkdown };

// Tickets as a ticket system gives them out: a table exported from it (Jira's
// CSV, a work-item list), or the JSON its API returns. Read here into what a
// ticket file holds (ADR 0012): the key, the title, the state, what kind of
// ticket it is, release/priority/due/tags metadata, the tickets it is tied to, and
// what was asked. People are left out on purpose: who reported a ticket and who
// it is assigned to are not what the work is, and a project's folder is often
// shared more widely than the ticket system.

/** What was said of a ticket, and when, as the export writes it. Not by whom (ADR 0014, 0066). */
/** `who` is there only where names were asked for (the setting `importCommentNames`). */
export type TicketComment = { when?: string; who?: string; text: string };

const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+\S/;
const FENCE = /^\s*(`{3,}|~{3,})/;
/** A line that is its own kind of text, and no criterion: a heading, a row of a table, a quote. */
const OTHER_TEXT = /^\s{0,3}(?:#{1,6}\s|\||>)/;

/** Which lines are of a code sample, its marks with it: the one that opens it, and the rest. */
function fencedLines(lines: readonly string[]): ("" | "opens" | "in")[] {
	let mark = "";
	return lines.map((line) => {
		const fence = FENCE.exec(line)?.[1];
		if (!mark) {
			mark = fence ?? "";
			return fence ? "opens" : "";
		}
		if (fence && fence[0] === mark[0] && fence.length >= mark.length && line.trim() === fence) mark = "";
		return "in";
	});
}

/**
 * Acceptance criteria as a list to tick: each item of a list, or each line where there is no list. Whatever is no
 * criterion stays as it is written, where it is: what a list is introduced with, a heading, code, a table. No word
 * is left out, since a column of criteria is kept nowhere else.
 */
export function asChecklist(text: string): string {
	const lines = text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd().split(/\r?\n/);
	const code = fencedLines(lines);
	const listed = lines.some((line, i) => !code[i] && LIST_ITEM.test(line));
	const out: string[] = [];
	/** How far the list at hand is set in; null outside of one. */
	let base: number | null = null;
	/** Whether the last item is one under another. */
	let under = false;
	let empty = false;
	const push = (line: string, apart: boolean) => {
		if (out.length && (apart || empty)) out.push("");
		out.push(line);
	};
	const width = (space: string) => space.replace(/\t/g, "    ").length;
	lines.forEach((line, i) => {
		// Within a sample every line is kept, the empty ones too.
		if (code[i] === "in") return void out.push(line);
		if (!line.trim()) return void (empty = true);
		const set = width(/^\s*/.exec(line)![0]);
		const item = code[i] ? null : LIST_ITEM.exec(line);
		if (item) {
			const first = base === null;
			base ??= set;
			empty = false;
			under = set > base + 1;
			if (under) push(`${" ".repeat(set - base)}- ${item[2]}`, false);
			else push(`- [ ] ${item[2]}`, first);
		} else if (base !== null && (set > base || (!empty && !code[i] && !OTHER_TEXT.test(line)))) {
			// It goes on with the item above it, right under it or after an empty line and set in.
			push(code[i] ? line : `${" ".repeat(under ? Math.max(2, set - base) : 2)}${line.trim()}`, false);
		} else if (!listed && !code[i] && !OTHER_TEXT.test(line)) {
			// Each line is one, but for the rest of a long one that was broken off.
			const above = out[out.length - 1] ?? "";
			if (!empty && above.length > 60 && /^\s*\p{Ll}/u.test(line)) out[out.length - 1] = `${above} ${line.trim()}`;
			else {
				empty = false;
				push(`- [ ] ${line.trim()}`, Boolean(out.length) && !above.startsWith("- [ ] "));
			}
		} else {
			// Under the ticket's own heading, so no higher than it.
			push(line.replace(/^\s{0,3}#{1,2}(?=\s)/, "###"), base !== null || (!listed && out[out.length - 1]?.startsWith("- [ ] ") === true) || HEADING.test(out[out.length - 1] ?? ""));
			base = null;
		}
		empty = false;
	});
	return out.join("\n");
}

const CRITERIA = "(?:acceptance criteria|definition of done|done when)";
/** A line that is only that, however it is set off. */
const CRITERIA_LINE = new RegExp(`^\\s*(?:#{1,6}\\s+)?[*_]{0,3}${CRITERIA}[*_]{0,3}\\s*:?\\s*[*_]{0,3}\\s*$`, "i");
/** What a heading says, or a line that is bold from end to end. */
const TITLE = /^\s*(?:#{1,6}\s+(.*?)|(?:\*\*|__)((?:(?!\*\*|__).)*)(?:\*\*|__)\s*:?)\s*$/;
/** When they came, and the which it is: "on 22 December 2026", "since Monday", "no. 2", "part 3". */
const MONTH = "(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\\.?";
const WHEN = new RegExp(`\\b(?:(?:on|of|from|since)\\s+)?(?:the\\s+)?(?:\\d{1,2}(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?${MONTH}(?:\\s+\\d{4})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{4}-\\d\\d-\\d\\d|\\d{1,2}[./]\\d{1,2}[./](?:\\d{2,4})?|(?:mon|tues|wednes|thurs|fri|satur|sun)day)`, "gi");
const WHICH = /(?:\b(?:no|nr|number|part|round|version|release|sprint|phase|v)\.?\s*#?|\b)\d+(?:\.\d+)*\b\.?/gi;
/** Words that may follow right after "acceptance criteria" in a title that is only that. */
const MORE = /^(?:new|newly|more|further|additional|additionally|added|extra|also|and|plus|again|other|changed|updated|revised|continued|cont|cont'd|i{1,3}|iv|ac|dod|it|is|the|a|this|these)$/i;
/** What they are for, or where they come from. */
const FOR = /^(?:for|from|by|of|after|since|at|during)(?:\s+|$)(?!.*\b(?:is|are|was|were)\b)/i;
/** Words that say of them that they do not hold, or not yet, or that something else about them follows. */
const NOT_THESE = /\b(?:not|never|no|none|nothing|without|longer|old|outdated|obsolete|former|superseded|rejected|withdrawn|dropped|cancell?ed|removed|deleted|replaced|deprecated|retired|struck|void|invalid|deferred|postponed|later|skipped|ignored?|met|fulfilled|questions?|notes?|comments?|discuss(?:ed|ion)|examples?|template|pending|unclear|parent|another|reference|history)\b/i;
const IN_PLACE_OF = /\b(?:replac(?:es?|ing)|supersed(?:es?|ing)|instead of)\b/i;
/** Words before them with which a title is about them: "Notes on the acceptance criteria", "How to know it is done when". */
const ABOUT = /\b(?:how|why|what|whether|if|previous|earlier)\b|\b(?:on|about|of|to|for|from|with|after|before)\b(?!.*\b(?:is|are)\s*$)/i;

/**
 * True for a title that says they are the criteria, and more: "New on 22 December, and also done when", "Technical
 * acceptance criteria", "Acceptance criteria (must have)", "Acceptance criteria: export". What is set apart from them by
 * a bracket or a colon may be anything but a word that they hold no longer. What follows right after them has to be known,
 * since it may as well go on to something else: "Acceptance criteria review".
 */
function titlesCriteria(said: string): boolean {
	const parts = said.split(new RegExp(`\\b${CRITERIA}\\b`, "i"));
	if (parts.length < 2 || /~~|\?\s*$/.test(said)) return false;
	return parts.every((part, i) =>
		part.replace(WHEN, " ").replace(WHICH, " ").split(/[,;:()[\]/|&–—]|\s-+(?=\s|$)/).every((piece, at, all) => {
			if (NOT_THESE.test(piece) && !IN_PLACE_OF.test(piece)) return false;
			if (i < parts.length - 1 && at === all.length - 1 && ABOUT.test(piece)) return false;
			if (!i || at) return true;
			const words = piece.trim().split(/\s+/);
			while (words.length && (!/[\p{L}\p{N}]/u.test(words[0]!) || MORE.test(words[0]!.replace(/[^\p{L}\p{N}']/gu, "")))) words.shift();
			return !words.length || FOR.test(words.join(" "));
		}),
	);
}

/**
 * What a description lists under "Acceptance criteria", "Definition of done" or "Done when", as a list to tick; nothing where it has no such list. What
 * introduces the list comes with it, and under a heading so do the lists under the headings below that one. A ticket that
 * is opened again has a second list of them under a heading of its own, which is kept with it.
 */
export function acceptanceIn(description: string): string {
	const lines = description.split(/\r?\n/);
	const code = fencedLines(lines);
	const rankOf = (at: number) => (code[at] ? 0 : (HEADING.exec(lines[at] ?? "")?.[1]?.length ?? 0));
	const lists: string[] = [];
	/** "" for a line that only says what is meant, and the words of a title that says more. */
	const headAt = (at: number): string | null => {
		// Set in, it belongs to a point of a list. Only the first of all may be: a whole description can be.
		if (code[at] || (lists.length && /^\s/.test(lines[at]!))) return null;
		if (CRITERIA_LINE.test(lines[at]!)) return "";
		const [, heading, bold] = TITLE.exec(lines[at]!) ?? [];
		const said = (heading ?? bold ?? "").replace(/[*_]{2,3}/g, "").trim();
		return titlesCriteria(said) ? said.replace(/\s*:$/, "") : null;
	};
	for (let head = 0; head < lines.length; head++) {
		const said = headAt(head);
		if (said === null) continue;
		const rank = rankOf(head);
		/** The last line of the last item so far. */
		let last = 0;
		for (let at = head + 1; at < lines.length; at++) {
			const line = lines[at]!;
			if (!code[at] && !line.trim()) continue;
			const heading = rankOf(at);
			if (heading && !(rank && heading > rank)) break;
			const item = !code[at] && LIST_ITEM.test(line);
			const goesOn = last > 0 && (code[at] === "in" || /^\s/.test(line) || (last === at - 1 && !heading));
			if (item || goesOn) last = at;
			// Text after the list ends it, but for what introduces the next one.
			else if (last && !heading && !/:\s*[*_]*\s*$/.test(line)) break;
		}
		if (!last) continue;
		const list = asChecklist(lines.slice(head + 1, last + 1).join("\n"));
		lists.push(lists.length && said ? `### ${said}\n\n${list}` : list);
		head = last;
	}
	return lists.join("\n\n");
}

/** What a ticket of an export lists as done, as a list to tick: its own column of it, or else what its description says. */
export const criteriaOf = (ticket: ImportedTicket): string => (ticket.acceptanceCriteria?.trim() ? asChecklist(ticket.acceptanceCriteria) : acceptanceIn(ticket.description ?? ""));

export type ImportedTicket = {
	key: string;
	title: string;
	status?: string;
	/** What kind of ticket: Bug, Story, Task. */
	type?: string;
	/** Target release, fix version, milestone, sprint, or iteration path. */
	release?: string;
	/** Priority or severity level from the tracker. */
	priority?: string;
	/** The day it is due: "2026-12-21", or as the export writes it where that can be read two ways. */
	due?: string;
	/** Labels, tags, and components carried across as YAML tags. */
	tags?: string[];
	/** A link to the ticket, when the export has one. */
	source?: string;
	/** The ticket it is part of. */
	parent?: string;
	/** The tickets it is tied to, the parent not among them. */
	related: string[];
	/** Directional blocking links when present in the export. */
	blocks?: string[];
	blockedBy?: string[];
	/** What was asked, in the ticket's own words. */
	description: string;
	/** Optional acceptance criteria column (e.g. Azure DevOps), rendered under "What done looks like". */
	acceptanceCriteria?: string;
	/** The oldest first, as far as the export says. */
	comments?: TicketComment[];
};

/** What of a ticket an export may have no column or field for. */
export type TicketPart = Exclude<keyof ImportedTicket, "key" | "title">;

export type Imported = {
	tickets: ImportedTicket[];
	/** What no ticket of the export has a column or a field for: it says nothing of it, while an empty one says that there is none. */
	unsaid?: TicketPart[];
	/** Rows or entries with no key or no title: not tickets. */
	skipped: number;
	/** Entries that are pull requests: a system that lists them among its issues gives them out together. */
	pulls?: number;
	/** Why nothing could be read, when nothing could. */
	problem?: string;
	/** Columns that hold something and are read into nothing, by name; not those that are left out on purpose. */
	unread?: string[];
	/** Comments that came in as they stand, since their cell does not say when and by whom: one may name somebody. */
	asTheyStand?: number;
};

const KEY_LIKE = /^[A-Za-z][A-Za-z0-9_]*-\d+$|^\d+$/;
const clean = (text: string | undefined) => (text ?? "").replace(/\r\n/g, "\n").trim();
/** Validates a ticket `source` URL, rejecting embedded newlines or control characters. */
function cleanSourceUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || /[\r\n\u0000-\u001f\u007f]/.test(trimmed) || !/^https?:\/\//i.test(trimmed)) return undefined;
	return trimmed;
}
const keysIn = (text: string) =>
	text
		.split(/[\s,;|]+/)
		.map((word) => word.trim())
		.filter((word) => KEY_LIKE.test(word))
		.map(ticketKey);
const unique = (keys: string[], not: string[]) => [...new Set(keys)].filter((key) => !not.some((other) => other.toLowerCase() === key.toLowerCase()));

/** A column's name as it is looked up: a ticket system writes a field of its own as "Custom field (Epic Link)". */
const headerName = (header: string) => header.trim().replace(/^custom field \((.*)\)$/i, "$1").trim().toLowerCase();
/** The first column whose name is one of these, in this order of preference; -1 when none is. */
const column = (table: Table, names: string[]) => names.map((name) => table.header.findIndex((cell) => headerName(cell.text) === name)).find((at) => at >= 0) ?? -1;
/**
 * The keys among these that are the same kind of key as the ticket's own. An
 * export gives a parent or a link as a key in one column and as the ticket
 * system's own number in another: for a ticket called DEMO-103, 10002 is not
 * a ticket anyone could find.
 */
const likeOwn = (own: string, keys: string[]) => (/^\d+$/.test(own) ? keys : keys.filter((key) => !/^\d+$/.test(key)));
/** Every column whose name says it ties one ticket to another: a system writes one for each kind of link, and one for each link. */
const linkColumns = (table: Table) => table.header.map((cell, at) => (/issue link|linked issue|related|relates|blocks|blocked|depends|duplicat|sub-?tasks?$/i.test(cell.text) ? at : -1)).filter((at) => at >= 0);

/** Classifies a CSV link column as directional `blocks`, `blockedBy`, or generic `related`. */
function linkColumnKind(header: string): "blocks" | "blockedBy" | "related" {
	const h = header.trim().toLowerCase();
	if (/inward\s+issue\s+link\s*\(\s*blocks\s*\)|\bblocked[\s_-]*by\b|\bdepends\s+on\b/.test(h)) return "blockedBy";
	if (/outward\s+issue\s+link\s*\(\s*blocks\s*\)|^blocks$|\bblocks\b(?!.*\bby\b)/.test(h)) return "blocks";
	return "related";
}

/** Every column whose normalized name matches one of `names` (handles Jira repeated `Labels`, `Fix Version/s`, `Component/s` columns). */
const allColumns = (table: Table, names: readonly string[]) =>
	table.header.map((cell, at) => (names.includes(headerName(cell.text)) ? at : -1)).filter((at) => at >= 0);

/** Extracts a clean release/sprint/milestone string (unwrapping Jira GreenHopper sprint object notation if present). */
function cleanReleaseValue(raw: string): string {
	const s = clean(raw);
	if (!s) return "";
	const gh = /\bname=([^,\]]+)/i.exec(s);
	return (gh ? gh[1]! : s).replace(/\s+/g, " ").trim();
}

/**
 * What a ticket is planned for, of the first kind that says something: every version it is to be fixed in or released
 * with, for it can be two ("6.3.1, 6.5.0"). Of sprints and iterations one: a ticket that moved on names those before too.
 */
function releaseIn([versions = [], releases = [], ...others]: readonly (readonly string[])[]): string | undefined {
	return releaseField(allReleases(versions)) || releaseField(allReleases(releases)) || others.flat().find(Boolean) || undefined;
}

/** Normalizes raw label/tag/component strings into clean deduplicated YAML tag tokens. */
function normalizeImportTags(rawValues: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of rawValues) {
		for (const piece of raw.split(/[,;]+/)) {
			const cleaned = piece.trim().replace(/^#+/, "").replace(/\s+/g, "-").replace(/\/+$/, "");
			if (!cleaned) continue;
			const key = cleaned.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(cleaned);
		}
	}
	return out;
}

const LOOKS_ADO_HTML_RE = /^\s*<(?:div|p|ul|ol|table|span|br|h[1-6]|strong|b|em|i)\b/i;

/**
 * A description as Markdown. One from a system of the Jira kind is in that
 * system's wiki markup, and is turned into Markdown; Azure DevOps HTML cells
 * are converted to Markdown; Markdown bodies (including inline HTML blocks) are preserved.
 * What it leaves open is closed, a code fence or an HTML comment: the rest of the ticket was part of it.
 */
const described = (text: string, wiki: boolean, allowHtml = false) => withoutTags(withTagClosed(withFenceClosed(asMarkdown(text, wiki, allowHtml))));
/** It goes under "What is asked": one that begins with that heading itself had it twice, one under the other. */
const withoutItsHeading = (text: string) => text.replace(/^#{1,6} What is asked[ \t]*:?[ \t]*(?:\n+|$)/i, "");
/** A word behind a `#` in the other system's text ("the last line is #END") is no tag of this project. Code is left as it is. */
function withoutTags(text: string): string {
	let fence = "";
	let list = false;
	let indented = false;
	let blank = true;
	return text
		.split("\n")
		.map((line) => {
			// A fence may stand in a quote or in an item of a list.
			const mark = /^(?:[\s>]|[-*+]\s|\d+[.)]\s)*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];
			if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
				fence = fence ? "" : mark;
				return line;
			}
			if (fence) return line;
			const empty = !line.trim();
			const deep = /^(?: {4}|\t)/.test(line);
			if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line) && !(deep && !list)) list = true;
			else if (!empty && !/^\s/.test(line)) list = false;
			// Four spaces after an empty line are code, but within a list they are the item's text.
			indented = deep && !list && (blank || indented);
			blank = empty;
			return indented ? line : line.replace(NO_TAG_OR_HASH, (all, _code?: string, before?: string) => (before === undefined ? all : `${before}\\#`));
		})
		.join("\n");
}
/** Code within a line, an HTML tag, a link's target and an address, which are left as they are; or a `#` before a word. */
const NO_TAG_OR_HASH = /(?:(`+)(?!`).*?[^`]\1(?!`)|<[^>\n]+>|\]\([^)\n]*\)|https?:\/\/[^\s)>]+)|(^|[\s([{"'.,;:])#(?=[A-Za-z])/g;
/** The kinds of HTML that do not end at a blank line, and so run on until they are closed. */
function withTagClosed(text: string): string {
	if (!/^ {0,3}<(?:!--|pre|script|style|textarea)/im.test(text)) return text;
	try {
		const last = marked.lexer(text).findLast((token) => token.type !== "space");
		const open = last?.type === "html" ? /^ {0,3}<(!--|(?:pre|script|style|textarea)\b)/i.exec(last.raw)?.[1] : undefined;
		const end = open === "!--" ? "-->" : `</${open}>`;
		return open && !last!.raw.toLowerCase().includes(end.toLowerCase()) ? `${text.trimEnd()}\n${end}` : text;
	} catch {
		return text;
	}
}
const asMarkdown = (text: string, wiki: boolean, allowHtml: boolean) => {
	if (!text) return "";
	if (wiki) return wikiToMarkdown(text);
	if (allowHtml && LOOKS_ADO_HTML_RE.test(text) && !/^ {0,3}#{1,6}\s/m.test(text)) return underSections(htmlToMarkdown(text));
	return underSections(text);
};

/**
 * Where what the renderer read ends in the text, starting at `at`: the same
 * characters, a tab in the text standing for the four spaces the renderer
 * makes of it. -1 when the text does not read that way.
 */
function readAs(text: string, at: number, raw: string): number {
	let from = at;
	for (let i = 0; i < raw.length; ) {
		if (text[from] === raw[i]) {
			from++;
			i++;
		} else if (text[from] === "\t" && raw.startsWith("    ", i)) {
			from++;
			i += 4;
		} else return -1;
	}
	return from;
}

/**
 * Markdown that goes under a ticket's own "What is asked": its headings are
 * moved down together, so that the largest of them is the document's third
 * level and the ticket keeps the one title it has.
 *
 * Which lines are headings is the renderer's to say: a line of dashes under
 * a list item, under code or under a tag is not one, and looks just like
 * one. So the headings are those the renderer's own lexer gives, at the top
 * of the document. Only the marks of a heading change; one written with a
 * line under it is written with marks before it, its words as they were.
 */
function underSections(text: string): string {
	if (!/^ {0,3}#|^ {0,3}(=+|-+)[ \t]*$/m.test(text)) return text;
	let tokens: Token[];
	try {
		tokens = marked.lexer(text, { gfm: true });
	} catch {
		return text;
	}
	const heads: { from: number; raw: string; depth: number }[] = [];
	let at = 0;
	for (const token of tokens) {
		// The renderer reads a tab that begins a line as four spaces: what it read is found in the text all the same.
		const end = readAs(text, at, token.raw);
		// It read the text some other way than it is written: nothing is changed.
		if (end < 0) return text;
		if (token.type === "heading") heads.push({ from: at, raw: text.slice(at, end), depth: (token as Tokens.Heading).depth });
		at = end;
	}
	const down = 3 - Math.min(3, ...heads.map((head) => head.depth));
	if (!down) return text;
	for (const head of heads.reverse()) {
		const marks = "#".repeat(Math.min(6, head.depth + down));
		const marked = /^( {0,3})#{1,6}/.exec(head.raw);
		let anew: string;
		if (marked) anew = `${marked[1]}${marks}${head.raw.slice(marked[0].length)}`;
		else {
			// Words over a line of "=" or "-": the words, with the marks before. Over several lines the words have
			// line breaks of their own that marks before them would lose: such a heading is left as it is written.
			const ends = /\n*$/.exec(head.raw)![0];
			const lines = head.raw.slice(0, head.raw.length - ends.length).split("\n");
			if (lines.length !== 2) continue;
			// A "#" that ends the words would be taken for the heading's own closing mark.
			anew = `${marks} ${lines[0]!.trim().replace(/#+$/, (end) => end.replace(/#/g, "\\#"))}${ends}`;
		}
		text = `${text.slice(0, head.from)}${anew}${text.slice(head.from + head.raw.length)}`;
	}
	return text;
}

/**
 * A state as a person writes it: one of a system's own words in capitals
 * ("OPEN", "NOT_PLANNED") is the word. Any other is left as it was written:
 * "QA" and "UAT" are names, not shouting.
 */
const SHOUTED = new Set(["OPEN", "CLOSED", "REOPENED", "MERGED", "COMPLETED", "NOT_PLANNED", "DUPLICATE", "DRAFT"]);
const stated = (status: string) => (SHOUTED.has(status) ? status.toLowerCase().replace(/_/g, " ") : status);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A comment's day and time as "2026-12-21 16:12" where it can only be read one way; otherwise as it was written. */
function commentTime(raw: string): string | undefined {
	const said = clean(raw).replace(/\s+/g, " ");
	const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(said);
	if (iso) return [iso[1], iso[2]].filter(Boolean).join(" ");
	const jira = /^(\d{1,2})\/([a-z]{3})\/(\d{2}|\d{4}) (\d{1,2}):(\d{2})(?: ([ap])m)?$/i.exec(said);
	const month = jira ? MONTHS.indexOf(jira[2]!.toLowerCase()) + 1 : 0;
	if (!jira || !month) return said || undefined;
	const hour = (Number(jira[4]) % (jira[6] ? 12 : 24)) + (jira[6]?.toLowerCase() === "p" ? 12 : 0);
	const two = (n: number | string) => String(n).padStart(2, "0");
	return `${jira[3]!.length === 2 ? `20${jira[3]}` : jira[3]}-${two(month)}-${two(jira[1]!)} ${two(hour)}:${jira[5]}`;
}

/**
 * The day a ticket is due as "2026-12-21" where what the export says can only be that one; otherwise as it was written:
 * "03/04/2026" is a day in March or in April, and "26-12-21" one in 2026 or in 2021.
 */
function dueDay(raw: string): string | undefined {
	const said = clean(raw).replace(/\s+/g, " ");
	const [, day = "", time, zone] = /^(.+?)(?:[T ](\d{1,2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?: ?[ap]m)?(?: ?(Z|[+-]\d{2}:?\d{2}))?)?$/i.exec(said) ?? [];
	// An hour somewhere else may be another day here.
	if (zone && time !== "00:00") return said;
	const [a = "", b = "", c = "", ...more] = day.split(/[-/. ,]+/);
	const read = (year: string, month: string, date: string) => {
		const at = /^\d{1,2}$/.test(month) ? Number(month) : /^[a-z]{3,}$/i.test(month) ? MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1 : 0;
		if (!at || at > 12 || !/^(?:\d{2}|\d{4})$/.test(year) || !/^\d{1,2}$/.test(date)) return "";
		const found = new Date(Date.UTC(Number(year.length === 2 ? `20${year}` : year), at - 1, Number(date)));
		return found.getUTCDate() === Number(date) ? found.toISOString().slice(0, 10) : "";
	};
	const dayFirst = read(c, b, a);
	const readings = /^\d{4}$/.test(a) ? [read(a, b, c)] : /^\D/.test(a) ? [read(c, a, b)] : /^\D/.test(b) || day.includes(".") ? [dayFirst] : [dayFirst, read(c, a, b), ...(day.includes("-") && c.length === 2 ? [read(a, b, c)] : [])];
	const days = [...new Set(readings.filter(Boolean))];
	return (days.length === 1 && !more.length ? days[0] : said) || undefined;
}

/** A day as any export writes it: "21/Dec/26", "2026-12-21", "12/21/26", "21.12.2026", "Dec 21, 2026". */
const DAY = /^\s*(?:\d{1,4}([-/. ])(?:\d{1,2}|\p{L}{3,}\.?)\1\d{1,4}|\p{L}{3,}\.? \d{1,2},? \d{4})\b/u;

/**
 * A comment in a cell of a table: "day and time;who;what". Who is left out unless `names`. A cell that is not of that
 * form comes in whole, as it stands (ADR 0089): what somebody wants of a ticket is not dropped because nobody can tell
 * who said it.
 */
function commentInCell(cell: string, names: boolean): TicketComment | null {
	const found = /^([^;\n]*\d[^;\n]*);([^;\n]*);([\s\S]+)$/.exec(cell);
	// Some systems have under this name how many there are.
	if (/^\s*\d+\s*$/.test(cell)) return null;
	const formed = found && DAY.test(found[1]!);
	const text = described(clean(formed ? found[3] : cell), true);
	return text ? { ...(formed ? { when: commentTime(found[1]!), ...(names ? writtenBy(found[2]) : {}) } : {}), text } : null;
}

/**
 * Columns left out on purpose, of which nothing is said: people (ADR 0014), the system's own numbers and days, and what
 * only counts there. Any other one that holds something and is not read is named after the import.
 */
const LEFT_OUT =
	/^(assignee|assigned to|reporter|creator|created by|changed by|author|watchers?|votes?|owner|team|project( .*)?|area( .*)?|.*\bids?|rank|created|updated|created date|changed date|resolved|closed|last viewed|resolution|resolution date|status category.*|state reason|reason|time spent|work ratio|original estimate|remaining estimate|.*progress.*|.*Σ.*|attachments?|rev|comment count|number|security level|custom field \(\[?chart.*)$/i;

/** A name as it is written beside a comment's time: on one line, and with nothing in it that Markdown reads. */
const writtenBy = (raw: unknown): { who?: string } => {
	const who = clean(flat(raw)).replace(/[*_`[\]<>\\]/g, "").replace(/\s+/g, " ").trim();
	return who ? { who } : {};
};

/** The comments an API gives with an issue: a list, or an object that holds one. */
function commentsInJson(value: unknown, wiki: boolean, names: boolean): TicketComment[] {
	const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { comments?: unknown }).comments : null;
	if (!Array.isArray(list)) return [];
	return list.flatMap((entry) => {
		const comment = (typeof entry === "string" ? { text: entry } : entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
		const text = described(clean(flat(comment.body ?? comment.text)), wiki && typeof comment.body === "string");
		const when = commentTime(String(comment.created ?? comment.createdAt ?? comment.created_at ?? ""));
		const author = comment.author ?? comment.user ?? comment.createdBy;
		const by = author && typeof author === "object" ? ((author as Record<string, unknown>).displayName ?? (author as Record<string, unknown>).name) : author;
		return text ? [{ ...(when ? { when } : {}), ...(names ? writtenBy(by) : {}), text }] : [];
	});
}

/** `names`: the name of who wrote a comment comes in with it (ADR 0066). */
export type ImportOptions = { names?: boolean };

/** Whether a table is what a ticket system gives out, by the names of its columns: its words are that system's own. */
export const isTicketExport = (table: Table): boolean =>
	column(table, ["issue key", "work item id", "issue id"]) >= 0 && column(table, ["summary", "title"]) >= 0 && column(table, ["issue type", "work item type", "status", "state"]) >= 0;

/** The tickets in a table: one for each row that has a key and a title. */
export function ticketsFromTable(table: Table, { names = false }: ImportOptions = {}): Imported {
	const key = column(table, ["issue key", "key", "ticket", "work item id", "id", "number", "issue id"]);
	const title = column(table, ["summary", "title", "subject", "name"]);
	if (key < 0 || title < 0) return { tickets: [], skipped: table.rows.length, problem: `It has no column for a ticket's ${key < 0 ? "key (Issue key, Key, ID)" : "title (Summary, Title)"}.` };
	const status = column(table, ["status", "state"]);
	const type = column(table, ["issue type", "work item type", "type"]);
	const priorityCol = column(table, ["priority", "severity"]);
	const dueCol = column(table, ["due date", "duedate", "due"]);
	// Release precedence: Fix Version/s -> Release / Milestone -> Sprint -> Iteration Path (multiple Jira columns supported).
	const releaseGroups = [
		allColumns(table, ["fix version/s", "fix versions", "fix version"]),
		allColumns(table, ["release"]),
		allColumns(table, ["milestone"]),
		allColumns(table, ["sprint"]),
		allColumns(table, ["iteration path", "iteration"]),
	];
	const tagCols = allColumns(table, ["labels", "label", "tags", "tag", "components", "component", "component/s"]);
	const description = column(table, ["description", "details", "body"]);
	const acceptance = column(table, ["acceptance criteria", "definition of done"]);
	const commentCols = allColumns(table, ["comment", "comments", "last comment", "latest comment"]);
	const source = column(table, ["url", "issue url", "link"]);
	// What a ticket is part of, the nearest first: its parent, then the larger piece of work it belongs to. An export
	// has a column for each, most of them empty in any one row.
	const parents = ["parent key", "parent", "parent id", "parent link", "epic link"].map((name) => column(table, [name])).filter((at) => at >= 0 && at !== key);
	const links = linkColumns(table).filter((at) => !parents.includes(at) && at !== key);
	const blocksCols = links.filter((at) => linkColumnKind(table.header[at]!.text) === "blocks");
	const blockedByCols = links.filter((at) => linkColumnKind(table.header[at]!.text) === "blockedBy");
	const relatedCols = links.filter((at) => linkColumnKind(table.header[at]!.text) === "related");
	// An export of the Jira kind gives a parent by the system's own number ("Parent id") and each ticket's number
	// beside its key ("Issue id"): the parent's key is the key of the row with that number.
	const number = column(table, ["issue id"]);
	const byNumber = new Map(number >= 0 && number !== key ? table.rows.flatMap((cells) => (clean(cells[number]?.text) && clean(cells[key]?.text) ? [[clean(cells[number]!.text), ticketKey(clean(cells[key]!.text))] as const] : [])) : []);
	const keyed = (own: string, keys: string[]) => likeOwn(own, keys.map((found) => (/^\d+$/.test(found) && !/^\d+$/.test(own) ? (byNumber.get(found) ?? found) : found)));
	// Its descriptions are in that system's wiki markup.
	const wiki = column(table, ["issue key"]) >= 0;
	const readIn = new Set([key, title, status, type, priorityCol, dueCol, ...releaseGroups.flat(), ...tagCols, description, acceptance, ...commentCols, source, ...parents, ...links, number]);
	const unread = [
		...new Set(
			table.header.flatMap(({ text }, at) => {
				const name = clean(text).replace(/\s+/g, " ");
				return !name || readIn.has(at) || LEFT_OUT.test(name) || LEFT_OUT.test(headerName(name)) || !table.rows.some((cells) => clean(cells[at]?.text)) ? [] : [name.replace(/^custom field \((.*)\)$/i, "$1")];
			}),
		),
	];
	const columns: Record<TicketPart, readonly number[]> = {
		status: [status],
		type: [type],
		release: releaseGroups.flat(),
		priority: [priorityCol],
		due: [dueCol],
		tags: tagCols,
		source: [source],
		parent: parents,
		related: relatedCols,
		blocks: blocksCols,
		blockedBy: blockedByCols,
		description: [description],
		acceptanceCriteria: [acceptance],
		comments: commentCols,
	};
	let asTheyStand = 0;
	const tickets: ImportedTicket[] = [];
	let skipped = 0;
	for (const cells of table.rows) {
		const at = (index: number) => (index < 0 ? "" : clean(cells[index]?.text));
		const own = ticketKey(at(key));
		if (!own || !at(title)) {
			skipped++;
			continue;
		}
		const above = parents.map((index) => keyed(own, keysIn(at(index)))[0]).find(Boolean);
		const blocks = unique(keyed(own, blocksCols.flatMap((index) => keysIn(at(index)))), [own, above ?? ""]);
		const blockedBy = unique(keyed(own, blockedByCols.flatMap((index) => keysIn(at(index)))), [own, above ?? ""]);
		const related = unique(keyed(own, relatedCols.flatMap((index) => keysIn(at(index)))), [own, above ?? "", ...blocks, ...blockedBy]);
		const ac = described(at(acceptance), wiki, !wiki);
		const release = releaseIn(releaseGroups.map((cols) => cols.map((ci) => cleanReleaseValue(at(ci)))));
		const priority = at(priorityCol).replace(/\s+/g, " ") || undefined;
		const due = dueDay(at(dueCol));
		const tags = normalizeImportTags(tagCols.map((ci) => at(ci)).filter(Boolean));
		const comments = commentCols.flatMap((ci) => commentInCell(at(ci), names) ?? []);
		asTheyStand += comments.filter((comment) => !comment.when).length;
		tickets.push({
			key: own,
			title: at(title).replace(/\s+/g, " "),
			status: stated(at(status)) || undefined,
			type: at(type) || undefined,
			...(release ? { release } : {}),
			...(priority ? { priority } : {}),
			...(due ? { due } : {}),
			...(tags.length ? { tags } : {}),
			source: cleanSourceUrl(at(source)),
			parent: above && above.toLowerCase() !== own.toLowerCase() ? above : undefined,
			related,
			...(blocks.length ? { blocks } : {}),
			...(blockedBy.length ? { blockedBy } : {}),
			description: withoutItsHeading(described(at(description), wiki, !wiki)),
			...(ac ? { acceptanceCriteria: ac } : {}),
			...(comments.length ? { comments } : {}),
		});
	}
	return { tickets, skipped, unsaid: unsaidOf(columns, (at) => at >= 0), ...(unread.length ? { unread } : {}), ...(asTheyStand ? { asTheyStand } : {}) };
}

/** The parts of a ticket that are read from nothing that the export has. */
const unsaidOf = <T>(from: Record<TicketPart, readonly T[]>, isThere: (each: T) => boolean) => (Object.keys(from) as TicketPart[]).filter((part) => !from[part].some(isThere));
/** The fields of an API's issue that each part of a ticket is read from. */
const FIELDS: Record<TicketPart, readonly string[]> = {
	status: ["status", "state", "state_reason", "stateReason"],
	type: ["issuetype", "type"],
	release: ["fixVersions", "fixVersion", "release", "milestone", "sprint", "iterationPath", "System.IterationPath"],
	priority: ["priority", "severity"],
	due: ["duedate", "dueDate", "due_date", "due", "Microsoft.VSTS.Scheduling.DueDate"],
	tags: ["labels", "tags", "components"],
	source: ["html_url", "url", "self"],
	parent: ["parent", "epic", "epicLink"],
	related: ["issuelinks", "subtasks", "sub-tasks", "related"],
	blocks: ["issuelinks"],
	blockedBy: ["issuelinks"],
	description: ["description", "body", "details"],
	acceptanceCriteria: [],
	comments: ["comment", "comments"],
};

/** A description as text: text as it is, a tree of nodes (a rich-text document) written as Markdown. */
const flat = (value: unknown): string => (typeof value === "string" ? value : isAdf(value) ? adfToMarkdown(value) : "");
const named = (value: unknown) => (typeof value === "string" ? value : value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string" ? (value as { name: string }).name : "");
/** A ticket's key from what stands for one: the key itself, a number (a system that numbers its tickets), or an object that holds one. */
const keyOf = (value: unknown): string => {
	if (typeof value === "string") return value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (!value || typeof value !== "object") return "";
	const held = value as { key?: unknown; number?: unknown; id?: unknown };
	return typeof held.key === "string" ? held.key : typeof held.number === "number" ? String(held.number) : typeof held.id === "number" ? String(held.id) : "";
};

/**
 * The page a person opens for an issue: the one named as such ("html_url"),
 * or its "url" when that is a page and not the API's own address for it.
 */
const pageOf = (issue: Record<string, unknown>) => {
	for (const value of [issue.html_url, issue.url]) {
		const url = cleanSourceUrl(value);
		if (url && !/^https?:\/\/api\.|\/rest\/api\/|\/api\/v\d/i.test(url)) return url;
	}
	return undefined;
};
/** A closed issue that says why it was closed without being done is that, not "closed": not planned, a duplicate. */
const closedAs = (fields: Record<string, unknown>) => {
	const why = named(fields.state_reason ?? fields.stateReason).toLowerCase().replace(/_/g, " ");
	return why === "not planned" || why === "duplicate" ? why : "";
};

/** The page a person opens for a ticket, from the address the API gives for it: ".../rest/api/2/issue/10011" is ".../browse/KEY". */
const browseLink = (self: unknown, key: string) => {
	const safeSelf = cleanSourceUrl(self);
	const found = safeSelf ? /^(https?:\/\/.+?)\/rest\/api\/[^/]+\/issue\/[^/]+$/i.exec(safeSelf) : null;
	return found ? cleanSourceUrl(`${found[1]}/browse/${key}`) : undefined;
};

/**
 * The tickets in what a ticket system's API returns: one issue, a list of
 * them, or an object with a list under `issues`. An issue has a `key` and its
 * `fields` (or the fields beside the key).
 */
export function ticketsFromJson(value: unknown, { names = false }: ImportOptions = {}): Imported {
	const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { issues?: unknown }).issues) ? (value as { issues: unknown[] }).issues : value && typeof value === "object" ? [value] : [];
	if (!list.length) return { tickets: [], skipped: 0, problem: "It holds no issues: neither a list, nor an object with a key or a list named issues." };
	const tickets: ImportedTicket[] = [];
	const given = new Set<string>();
	let skipped = 0;
	let pulls = 0;
	for (const entry of list) {
		const issue = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
		// A pull request listed among the issues is a change, not something asked for.
		if (issue.pull_request && typeof issue.pull_request === "object") {
			pulls++;
			continue;
		}
		const fields = (issue.fields && typeof issue.fields === "object" ? issue.fields : issue) as Record<string, unknown>;
		const own = ticketKey(keyOf(issue.key ?? issue.number ?? issue.id ?? ""));
		const title = clean(named(fields.summary ?? fields.title)).replace(/\s+/g, " ");
		if (!own || !title) {
			skipped++;
			continue;
		}
		for (const name of [...Object.keys(issue), ...Object.keys(fields)]) given.add(name);
		// Parent: prefer `fields.parent`, then Jira Server/DC `fields.epic` / `fields.epicLink` / epic custom field string matching the same key prefix.
		const ownPrefix = /^([A-Za-z][A-Za-z0-9_]*)-/.exec(own)?.[1]?.toLowerCase() ?? "";
		let epicFallback = keyOf(fields.epic ?? fields.epicLink);
		if (!epicFallback && ownPrefix) {
			for (const [k, v] of Object.entries(fields)) {
				if (!/^customfield_\d+$/i.test(k) || typeof v !== "string") continue;
				const trimmed = v.trim();
				if (!KEY_LIKE.test(trimmed)) continue;
				const cand = ticketKey(trimmed);
				if (cand && cand.toLowerCase().startsWith(`${ownPrefix}-`) && cand.toLowerCase() !== own.toLowerCase()) {
					epicFallback = cand;
					break;
				}
			}
		}
		const above = likeOwn(own, [ticketKey(keyOf(fields.parent) || epicFallback)].filter(Boolean))[0] ?? "";
		const rawIssueLinks = Array.isArray(fields.issuelinks) ? (fields.issuelinks as Record<string, unknown>[]) : [];
		const blocksRaw: string[] = [];
		const blockedByRaw: string[] = [];
		const links: string[] = [];
		for (const link of rawIssueLinks) {
			const typeObj = (link?.type && typeof link.type === "object" ? link.type : {}) as Record<string, unknown>;
			const outward = keyOf(link?.outwardIssue);
			const inward = keyOf(link?.inwardIssue);
			const outName = String(typeObj.outward ?? typeObj.name ?? "").toLowerCase();
			const inName = String(typeObj.inward ?? typeObj.name ?? "").toLowerCase();
			if (outward) {
				if (/\bblocks\b/.test(outName)) blocksRaw.push(outward);
				else links.push(outward);
			}
			if (inward) {
				if (/\bblocked by\b/.test(inName)) blockedByRaw.push(inward);
				else links.push(inward);
			}
		}
		// Under one name or the other, and as a key or as a link to one.
		const under = [fields.subtasks, fields["sub-tasks"]].flatMap((list) => (Array.isArray(list) ? list : []));
		const subtasks = under.flatMap((task) => [keyOf(task), keyOf((task as Record<string, unknown>)?.outwardIssue)]);
		const related = Array.isArray(fields.related) ? fields.related.map(keyOf) : [];
		const blocks = unique(likeOwn(own, blocksRaw.map(ticketKey)), [own, above]);
		const blockedBy = unique(likeOwn(own, blockedByRaw.map(ticketKey)), [own, above]);

		// Release / Fix Version / Milestone / Sprint / Iteration Path
		const namedOrTitled = (v: unknown): string => {
			if (typeof v === "string") return cleanReleaseValue(v);
			if (v && typeof v === "object") {
				const obj = v as { name?: unknown; title?: unknown };
				if (typeof obj.name === "string" && obj.name.trim()) return cleanReleaseValue(obj.name);
				if (typeof obj.title === "string" && obj.title.trim()) return cleanReleaseValue(obj.title);
			}
			return "";
		};
		const from = (...values: unknown[]) => values.flatMap((v) => (Array.isArray(v) ? v : [v])).map(namedOrTitled);
		const release = releaseIn([
			[...from(fields.fixVersions), ...from(fields.fixVersion)],
			from(fields.release),
			from(fields.milestone),
			from(fields.sprint),
			from(fields.iterationPath ?? fields["System.IterationPath"]),
		]);

		const priority = clean(named(fields.priority ?? fields.severity)) || undefined;
		const due = dueDay(named(fields.duedate ?? fields.dueDate ?? fields.due_date ?? fields.due ?? fields["Microsoft.VSTS.Scheduling.DueDate"]));

		const collectTagStrings = (v: unknown): string[] => {
			if (typeof v === "string") return [v];
			if (Array.isArray(v)) return v.map((item) => named(item)).filter(Boolean);
			return [];
		};
		const tags = normalizeImportTags([
			...collectTagStrings(fields.labels),
			...collectTagStrings(fields.tags),
			...collectTagStrings(fields.components),
		]);

		const comments = commentsInJson(fields.comment ?? fields.comments ?? issue.comments, fields !== issue, names);

		tickets.push({
			key: own,
			title,
			status: closedAs(fields) || stated(named(fields.status ?? fields.state)) || undefined,
			type: named(fields.issuetype ?? fields.type) || undefined,
			...(release ? { release } : {}),
			...(priority ? { priority } : {}),
			...(due ? { due } : {}),
			...(tags.length ? { tags } : {}),
			source: pageOf(issue) ?? browseLink(issue.self, own),
			parent: above && above.toLowerCase() !== own.toLowerCase() ? above : undefined,
			related: unique(likeOwn(own, [...links, ...subtasks, ...related].filter(Boolean).map(ticketKey)), [own, above]),
			...(blocks.length ? { blocks } : {}),
			...(blockedBy.length ? { blockedBy } : {}),
			// An API of the Jira kind gives the fields under "fields", and a description that is text in its wiki markup.
			// What was asked is under one name or another: "description", or an issue's "body".
			description: withoutItsHeading(described(clean(flat(fields.description ?? fields.body ?? fields.details)), typeof fields.description === "string" && fields !== issue)),
			...(comments.length ? { comments } : {}),
		});
	}
	return { tickets, skipped, unsaid: unsaidOf(FIELDS, (name) => given.has(name)), ...(pulls ? { pulls } : {}) };
}

/** What an import came to, in a sentence. */
export function importSummary(counts: { made: number; updated: number; same: number; /** Changed here since they were taken in, and not there. */ own?: number; kept?: number; skipped: number; pulls?: number }): string {
	const n = (count: number, what: string) => (count ? `${count} ${what}` : "");
	const parts = [n(counts.made, "new"), n(counts.updated, "updated"), n(counts.same, "as they were"), n(counts.own ?? 0, "changed only here"), n(counts.kept ?? 0, "kept as yours, where the export differs")].filter(Boolean);
	const total = counts.made + counts.updated + counts.same + (counts.own ?? 0) + (counts.kept ?? 0);
	const pulls = counts.pulls ? ` ${counts.pulls} pull ${counts.pulls === 1 ? "request was" : "requests were"} passed over: a change is not a ticket.` : "";
	if (!total) return `${counts.skipped ? `No tickets: ${counts.skipped} ${counts.skipped === 1 ? "row has" : "rows have"} no key or no title.` : "No tickets there."}${pulls}`;
	return `${total} ${total === 1 ? "ticket" : "tickets"}: ${parts.join(", ")}.${counts.skipped ? ` ${counts.skipped} without a key or a title ${counts.skipped === 1 ? "was" : "were"} passed over.` : ""}${pulls}`;
}

/** What of an export did not come in, or came in as nobody could read it: said once, after the import. */
export function importLeftOver({ unread = [], asTheyStand = 0 }: Pick<Imported, "unread" | "asTheyStand">, names = false): string {
	const more = unread.length - 5;
	const columns = unread.length ? ` Not taken in: ${unread.length === 1 ? "the column" : "the columns"} ${unread.slice(0, more === 1 ? 6 : 5).join(", ")}${more > 1 ? ` and ${more} more` : ""}.` : "";
	const whole = asTheyStand && !names ? ` ${asTheyStand === 1 ? "A comment without a day came in as it stands, and" : `${asTheyStand} comments without a day came in as they stand, and`} may name somebody.` : "";
	return columns + whole;
}
