// Words on their way into Markdown, for the readers that turn a ticket's
// description into it: what in them is the address of a page, which is
// written as an address and not as words.
import { codeLineStart, parseFenceOpen, withoutItemMark } from "./codeTokens";

/** An address in running text: from its scheme to the next space or angle bracket. */
export const ADDRESS = /https?:\/\/[^\s<>]+/g;

/**
 * An address as it stands in a sentence, apart from the marks the sentence
 * put after it: "see http://x.test/a." names "http://x.test/a". A closing
 * bracket belongs to the address only when the address opened one.
 */
export function addressAndRest(found: string): [address: string, rest: string] {
	let end = found.length;
	while (end > 0) {
		const ch = found[end - 1]!;
		const opened = ch === ")" && found.slice(0, end - 1).split("(").length > found.slice(0, end - 1).split(")").length;
		if (/[.,;:!?'"\]]/.test(ch) || (ch === ")" && !opened)) end--;
		else break;
	}
	return [found.slice(0, end), found.slice(end)];
}

/**
 * Text with each address in it written as an address ("<http://…>"), where
 * no mark in it can be taken for Markdown's, and everything else passed
 * through `words`.
 */
export function withAddresses(text: string, words: (plain: string) => string): string {
	let out = "";
	let at = 0;
	for (const found of text.matchAll(ADDRESS)) {
		const [address, rest] = addressAndRest(found[0]);
		out += `${words(text.slice(at, found.index))}<${address}>${words(rest)}`;
		at = found.index + found[0].length;
	}
	return out + words(text.slice(at));
}

/** The start of a list's item: what leads it (a quote's marks, its indent), its sign, the space after, and a task's box. */
const ITEM = /^((?:[ \t]*>)*[ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/;
/** A rule drawn across the page reads like an item whose words are more of its sign: "- - -", "* * *". */
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** A list's number, written as another of its numbers is: after "01" comes "02". */
export const numberAs = (like: string, number: number): string => String(number).padStart(like.startsWith("0") ? like.length : 0, "0");

/**
 * What Enter does on a line of a list, with the cursor `cursor` characters
 * into it, as a notebook does it:
 *
 * - after an item's words, the next line starts the next item: the same
 *   sign, the next number, a task's box empty (`start` is what the new line
 *   begins with);
 * - on an item with no words, the list ends: the line is cut back to its
 *   first `keep` characters, which is what a quote it is in needs.
 *
 * Null where Enter is only Enter: not an item, or the cursor still in its sign.
 */
export function listEnter(line: string, cursor: number): { start: string } | { keep: number } | null {
	// Code that begins after an item's mark: its next line is one of code, and no item.
	if (cursor === line.length && withoutItemMark(line) !== line && parseFenceOpen(line)) return { start: codeLineStart(line) };
	const found = ITEM.exec(line);
	if (!found || RULE.test(line)) return null;
	const [whole, lead = "", sign = "", gap = "", box = ""] = found;
	if (cursor < whole.length) return null;
	if (!line.slice(whole.length).trim()) return { keep: /^(?:[ \t]*>[ \t]?)*/.exec(lead)![0].length };
	const number = /^(\d+)([.)])$/.exec(sign);
	const next = number ? `${numberAs(number[1]!, Number(number[1]) + 1)}${number[2]}` : sign;
	return { start: `${lead}${next}${gap}${box ? `[ ]${box.slice(3)}` : ""}` };
}

/**
 * Where in the Markdown `source` the place `at` of the text stands that it is drawn as (`shown`). Marks and the targets of
 * links are not drawn, so the word at that place is looked for: the third "the" is the third one in both. Null when the
 * source has no such word, as with a formula. A cell (`inline`) has no lists and no blocks of code.
 */
export function placeInSource(source: string, shown: string, at: number, inline = false): number | null {
	const words = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];
	const drawn = words(shown);
	const last = drawn.findLast((word) => word.index <= at);
	const word = last ?? drawn[0];
	if (!word) return null;
	const nth = drawn.filter((each) => each.index <= word.index && each[0] === word[0]).length;
	const blank = (hidden: string) => hidden.replace(/[^\n]/g, " ");
	const LIST_MARK_OR_CODE = /^([ \t]*(`{3,}|~{3,}))(.*)(\n[^]*?(?:\n[ \t]*\2|$(?![^])))|^[ \t]*(?:\d+[.)]|[-*+])[ \t]+(?:\[[ x]\])?/gim;
	const lines = inline ? source : source.replace(LIST_MARK_OR_CODE, (all, open?: string, _marks?: string, info?: string, code?: string) => (open === undefined ? blank(all) : blank(open + info) + code));
	const plain = lines.replace(HIDDEN, (all) => (all.startsWith("`") ? all : blank(all)));
	const there = words(plain).filter((each) => each[0] === word[0])[nth - 1];
	if (!there) return null;
	if (!last) return there.index;
	// Behind the word, as far as what follows is the same in both.
	let along = Math.min(at - word.index, word[0].length);
	while (along < at - word.index && shown[word.index + along] === source[there.index + along]) along++;
	return there.index + along;
}

/** What of a line is not drawn, and code between two marks, which is drawn word for word. */
const HIDDEN = /(`+)(?!`)[^\n]*?[^`]\1(?!`)|<!--[^]*?-->|<\/?[a-z][\w-]*(?:\s[^>\n]*)?\/?>|&(?:#\d+|#x[\da-f]+|[a-z]\w*);|!\[[^\]\n]*\](?:\([^)\n]*\))?|\[![\w-]+\][+-]?|\]\([^)\n]*\)|\[\[[^\]|\n]*\|/gi;

/** How far into a line its own words begin: behind the marks of a quote, a list, a task or a heading. */
export const behindMarks = (line: string): number =>
	/^(?:[ \t]*>[ \t]?)*(?:[ \t]+(?=\S))?(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?(?:#{1,6}[ \t]+)?/.exec(line)![0].length;

/** Where the place `at` of the text `was` is in `now` when the word it is in, or right behind, is there once in both. */
export function placeInWord(was: string, now: string, at: number): number | null {
	const word = `${/[\p{L}\p{N}_]*$/u.exec(was.slice(0, at))![0]}${/^[\p{L}\p{N}_]*/u.exec(was.slice(at))![0]}`;
	if (word.length < 2) return null;
	// The word itself, and not the end of a longer one.
	const [there, here] = [was, now].map((text) => [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_])${word}(?![\\p{L}\\p{N}_])`, "gu"))]);
	return there!.length === 1 && here!.length === 1 ? here![0]!.index + at - there![0]!.index : null;
}

/** Where the place `at` of the text `was` is in `now`, by what both begin and end with. In what was changed, in the word it was in where that is there once, or else its end. */
export function placeAfterEdit(was: string, now: string, at: number): number {
	const least = Math.min(was.length, now.length);
	let [start, end] = [0, 0];
	while (start < least && was[start] === now[start]) start++;
	while (end < least - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
	if (at <= start) return at;
	if (end && at >= was.length - end) return at + now.length - was.length;
	const behind = now.length - end;
	return placeInWord(was, now, at) ?? behind + /^[\p{L}\p{N}_]*/u.exec(now.slice(behind))![0].length;
}
