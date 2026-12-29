// What Enter does at a place in a Markdown document. The Source view and the live one ask here, so that a line goes on
// in the same way in both.

import { fenced } from "./catalog";
import { withoutItemMark } from "./codeTokens";
import { codeLineInQuote, findMarkdownCodeFences } from "./fencedFormat";
import { type CodeBlock, codeBlocks } from "./markdownCode";
import { blockquoteEnter, type TextChange, type TextEditResult } from "./markdownEdit";
import { listEnter, numberAs } from "./markdownText";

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
	const inQuote = (block: CodeBlock) => text.slice(block.from, text.indexOf(block.mark, block.from)).includes(">");
	if (codeBlocks(text).some((block) => from > block.from && at <= block.to && !inQuote(block))) return null;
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

/** An item of a numbered list: what leads it, its number and sign, and the blanks after. */
const NUMBERED = /^((?:[ \t]*>)*[ \t]*)(\d{1,9})([.)])(?=[ \t]|$)([ \t]*)/;

/**
 * The numbers of the items below those that Enter begins or ends in a numbered list, as far as they go on one by one: as
 * in Obsidian. The live view draws them as they are written, and a step in the middle made it 1, 2, 2. A list whose
 * items all have the same number keeps them. What stands under an item goes in with a longer number: under "10." three
 * blanks are not enough. `ats` are the cursors, and `more` is how many items came in above each.
 */
export function numbersBelow(text: string, ats: readonly number[]): { changes: TextChange[]; more: Map<number, number> } {
	const [changes, more]: [TextChange[], Map<number, number>] = [[], new Map()];
	const fences = fenced(text);
	let at = 0;
	const lines = text.split("\n").map((line) => {
		const from = at;
		at += line.length + 1;
		return { from, line: line.replace(/\r$/, ""), inCode: fences.some(([start, end]) => from > start && from <= end) };
	});
	/** The cursors that begin an item at a line, or end the one with no words that stands there. */
	const here = (i: number) =>
		ats.flatMap((at) => {
			const { from, line } = lines[i]!;
			const next = at >= from && at <= from + line.length ? listEnter(line, at - from) : null;
			return next && ("keep" in next || NUMBERED.test(next.start)) ? [{ at, ends: "keep" in next }] : [];
		});
	const seen = new Set<number>();
	for (let first = 0; first < lines.length; first++) {
		const item = !seen.has(first) && !lines[first]!.inCode ? NUMBERED.exec(lines[first]!.line) : null;
		if (!item || !here(first).length) continue;
		const [, lead = "", , sign] = item;
		let [shift, before, blank, under, wider] = [0, Number(item[2]) - 1, false, 0, 0];
		/** Whether what stands under the item goes in: all of it does, or nothing. */
		let inward: boolean | null = null;
		for (let i = first; i < lines.length; i++) {
			const { from, line, inCode } = lines[i]!;
			if (/^[\s>]*$/.test(line)) {
				blank ||= !inCode;
				continue;
			}
			const next = inCode ? null : NUMBERED.exec(line);
			if (next?.[1] !== lead) {
				// What stands under an item is part of it, and so is a line right behind its words.
				const rest = line.startsWith(lead) ? line.slice(lead.length) : null;
				const blanks = /^ */.exec(rest ?? "")![0].length;
				if (blanks >= under) inward ??= blanks < under + wider;
				if (blanks >= under && inward) changes.push({ from: from + lead.length, to: from + lead.length, insert: " ".repeat(wider) });
				if (inCode || (rest !== null && (/^[ \t]/.test(rest) || (!blank && !/^(?:[-*+#>|]|\d+[.)]|`{3}|~{3})/.test(rest))))) continue;
				break;
			}
			const number = Number(next[2]);
			if (next[3] !== sign || number !== before + 1) break;
			const now = numberAs(next[2]!, number + shift);
			seen.add(i);
			if (shift) changes.push({ from: from + lead.length, to: from + lead.length + next[2]!.length, insert: now });
			for (const { at, ends } of here(i)) more.set(at, shift), (shift += ends ? -1 : 1);
			// What stands under the item is under the one that comes in behind it, then.
			[before, blank, under, wider, inward] = [number, false, next[0].length - lead.length, numberAs(next[2]!, number + shift).length - next[2]!.length, null];
		}
	}
	return { changes, more };
}

/**
 * The same for each cursor, and the numbers that change below them. `null` where Enter is no more than the end of a line
 * for any of them.
 */
export function markdownEnters(text: string, ats: readonly number[], eol = "\n"): { edit: (at: number) => TextEditResult; also: TextChange[] } | null {
	const edits = new Map(ats.map((at) => [at, markdownEnter(text, at, eol)]));
	if ([...edits.values()].every((edit) => !edit)) return null;
	const { changes, more } = numbersBelow(text, ats);
	for (const [at, shift] of more) {
		const [edit, item] = [edits.get(at), NUMBERED.exec(edits.get(at)?.insert.slice(eol.length) ?? "")];
		if (!edit || !item || !shift) continue;
		const number = numberAs(item[2]!, Number(item[2]) + shift);
		const longer = number.length - item[2]!.length;
		edits.set(at, { ...edit, insert: `${eol}${item[1]}${number}${edit.insert.slice(eol.length + item[1]!.length + item[2]!.length)}`, selFrom: edit.selFrom + longer, selTo: edit.selTo + longer });
	}
	const edit = (at: number) => {
		const insert = `${eol}${/^[ \t]*/.exec(text.slice(at && text.lastIndexOf("\n", at - 1) + 1, at))![0]}`;
		return edits.get(at) ?? { changeFrom: at, changeTo: at, insert, selFrom: at + insert.length, selTo: at + insert.length };
	};
	return { edit, also: changes };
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
