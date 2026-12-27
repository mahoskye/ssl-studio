// What Enter does at a place in a Markdown document. The Source view and the live one ask here, so that a line goes on
// in the same way in both.

import { fenced } from "./catalog";
import { withoutItemMark } from "./codeTokens";
import { codeLineInQuote, findMarkdownCodeFences } from "./fencedFormat";
import { blockquoteEnter, type TextEditResult } from "./markdownEdit";
import { listEnter } from "./markdownText";

/** The edit for Enter at `at`. `null` where it is no more than the end of a line. */
export function markdownEnter(text: string, at: number, eol = "\n"): TextEditResult | null {
	const from = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
	const lineAt = (start: number) => text.slice(start, text.indexOf("\n", start) < 0 ? undefined : text.indexOf("\n", start)).replace(/\r$/, "");
	const line = lineAt(from);
	const col = at - from;
	const number = text.slice(0, from).split("\n").length;
	const put = (changeFrom: number, changeTo: number, insert: string, cursor = changeFrom + insert.length): TextEditResult => ({ changeFrom, changeTo, insert, selFrom: cursor, selTo: cursor });
	// An opening fence that nothing closes yet: Enter opens a line inside it and puts the closing fence under that,
	// as Obsidian does. Left open, every line after it in the document read as code until a fence came. Not where a
	// line of text follows the fence: that is a block being put round lines already written.
	const following = text.indexOf("\n", at) < 0 ? "" : lineAt(text.indexOf("\n", at) + 1);
	if (col === line.length && !following.replace(/^[\s>]*/, "")) {
		const open = findMarkdownCodeFences(text).find((fence) => fence.openLine === number);
		const fence = open && open.closeLine === null ? /^[\s>]*(`{3,}|~{3,})/.exec(withoutItemMark(line))?.[1] : undefined;
		if (open && fence) {
			const inside = `${eol}${open.linePrefix}`;
			return put(at, at, `${inside}${inside}${fence}`, at + inside.length);
		}
	}
	// Code has no lists and no quotes. The line that opens it is not inside it.
	if (fenced(text).some(([start, end]) => from > start && at <= end)) return null;
	// The same in a quote, where the next line begins as the code's lines do: with the quote's mark, and under its item.
	const inCode = codeLineInQuote(text, number);
	if (inCode !== null) {
		// Before the code itself, the line is parted where the code begins: the quote's mark is no part of what goes down.
		const begins = line.startsWith(inCode) ? inCode.length : Math.min(inCode.length, /^[ \t>]*/.exec(line)![0].length);
		const place = from + Math.max(begins, col);
		return put(place, place, `${eol}${inCode}${/^[ \t]*/.exec(line.slice(begins, Math.max(begins, col)))![0]}`);
	}
	// The next item of a list, or the next line of a quote. An empty one ends it.
	const next = listEnter(line, col) ?? blockquoteEnter(line, col);
	if (!next) return null;
	if ("keep" in next) return put(from + next.keep, from + line.length, "");
	return put(at, at + /^[ \t]*/.exec(line.slice(col))![0].length, `${eol}${next.start}`);
}

/** The same for each of several cursors. `null` where Enter is no more than the end of a line for any of them. */
export function markdownEnters(text: string, ats: readonly number[], eol = "\n"): ((at: number) => TextEditResult) | null {
	const edits = new Map(ats.map((at) => [at, markdownEnter(text, at, eol)]));
	if ([...edits.values()].every((edit) => !edit)) return null;
	return (at) => {
		const insert = `${eol}${/^[ \t]*/.exec(text.slice(at && text.lastIndexOf("\n", at - 1) + 1, at))![0]}`;
		return edits.get(at) ?? { changeFrom: at, changeTo: at, insert, selFrom: at + insert.length, selTo: at + insert.length };
	};
}

/**
 * What goes once the marks that close a block of code are typed by hand, with those right below that Enter had put there:
 * the ones below. Left, they opened a block over all the rest of the document. `at` is behind the mark that was typed
 * last. `null` where the marks below are for something else.
 */
export function closingMarksBelow(text: string, at: number): { from: number; to: number } | null {
	const from = text.lastIndexOf("\n", at - 1) + 1;
	const end = text.indexOf("\n", at);
	const marks = /(`{3,}|~{3,})$/.exec(text.slice(from, at))?.[1];
	if (!marks || end < 0 || text.slice(at, end).trim()) return null;
	const below = text.indexOf("\n", end + 1) < 0 ? text.length : text.indexOf("\n", end + 1);
	if (text.slice(end + 1, below).replace(/^[\s>]*/, "").trimEnd() !== marks) return null;
	const number = text.slice(0, from).split("\n").length;
	const fences = findMarkdownCodeFences(text);
	// Those typed end a block, and with that those below begin one that nothing ends.
	if (!fences.some((fence) => fence.closeLine === number) || !fences.some((fence) => fence.openLine === number + 1 && fence.closeLine === null)) return null;
	return { from: at, to: text[below - 1] === "\r" ? below - 1 : below };
}
