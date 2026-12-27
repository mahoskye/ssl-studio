// Which lines of a Markdown document are words, asked of the parser the document editor draws it with.
import { GFM, parser, type LeafBlock, type LeafBlockParser, type BlockContext, type MarkdownConfig } from "@lezer/markdown";
import { bodyOffset } from "./frontMatter";

type LeafParser = (cx: BlockContext, leaf: LeafBlock) => LeafBlockParser | null;
/** How the parser tells where a link is defined. It gives that to nobody, and its next version may name it otherwise: then nothing is a definition here. */
const { blockNames, leafBlockParsers } = parser as unknown as { blockNames: string[]; leafBlockParsers: (LeafParser | undefined)[] };
const linkDefined = leafBlockParsers[blockNames.indexOf("LinkReference")];
/**
 * `[^1]: word` is a footnote and its word is one, whatever number of them there are. The parser takes a single one for the
 * address of a link, in which nothing can be bold.
 */
export const FOOTNOTES: MarkdownConfig = { parseBlock: [{ name: "LinkReference", leaf: (cx, leaf) => (leaf.content.startsWith("[^") ? null : (linkDefined?.(cx, leaf) ?? null)) }] };

/** The parser that a document is drawn with. */
export const reader = parser.configure([GFM, FOOTNOTES]);
/** What is no words, whatever it stands in: a quote, a callout, the items of a list. */
const NO_WORDS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "LinkReference", "HorizontalRule", "Table"]);
/** The marks before a line's own words: of quotes and of a list's items. */
const MARKS = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*/;
/** The definition of a link right under words, which a Markdown reader takes for more words. */
const LINK_DEFINED = /^\[[^\]]+\]:[ \t]*(?:<[^<>]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/;

/**
 * The lines of a document, counted from 1, that are no words to make a task of: its properties, its code, the rows of
 * its tables, the first line of a callout, formulas, comments, and where a link or a footnote is defined. With
 * everything chosen, the `---` and `ticket:` of a ticket became tasks, and it was a ticket no more. The rules for code
 * and quotes were written out here by hand once, and each case mended left out another: code in an item in an item.
 */
export function linesWithoutTasks(text: string): (line: number) => boolean {
	const begins = bodyOffset(text);
	const lines = text.split("\n");
	const starts = [0];
	for (const line of lines) starts.push(starts[starts.length - 1]! + line.length + 1);
	/** The place among `lines` of the one that holds a place of the text. */
	const lineAt = (pos: number) => {
		let [low, high] = [0, lines.length - 1];
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (starts[middle]! <= pos) low = middle;
			else high = middle - 1;
		}
		return low;
	};
	const left = new Set<number>();
	/** The lines that have all their words in a stretch of the text, and the empty ones between them. */
	const leaveWithin = (from: number, to: number) => {
		for (let i = lineAt(from); i <= lineAt(to); i++) {
			const words = starts[i]! + MARKS.exec(lines[i]!)![0].length;
			if (words >= from && words < to && starts[i]! + lines[i]!.trimEnd().length <= to) left.add(i);
		}
	};
	leaveWithin(0, begins);
	let body = text.slice(begins);
	let tree = reader.parse(body);
	// A comment that nobody ends would take the rest of the document with it. It is shown as words, and read as such.
	const open = tree.topNode.getChildren("CommentBlock").at(-1);
	if (open && !body.slice(open.from, open.to).includes("-->")) {
		body = `${body.slice(0, open.from)}text${body.slice(open.from + 4)}`;
		tree = reader.parse(body);
	}
	const quotes = (i: number) => MARKS.exec(lines[i]!)![0].split(">").length - 1;
	tree.iterate({
		enter: ({ name, from, to }) => {
			if (name === "Comment") leaveWithin(begins + from, begins + to);
			if (!NO_WORDS.has(name)) return;
			const first = lineAt(begins + from);
			for (let i = first; i <= lineAt(begins + to); i++) {
				// A line without a bar right under a table, or the one after its quote, is taken for one more row. The app
				// draws the table without it: it is words.
				if (name === "Table" && (!lines[i]!.includes("|") || quotes(i) !== quotes(first))) break;
				left.add(i);
			}
			return false;
		},
	});
	const words = lines.map((line) => line.replace(MARKS, "").trim());
	for (let i = 0; i < lines.length; i++) {
		if (left.has(i)) continue;
		const own = words[i]!;
		if (own.startsWith("|") || /^\$\$[^$]+\$\$$/.test(own) || LINK_DEFINED.test(own) || /^\[\^[^\]]+\]:/.test(own) || (quotes(i) > 0 && /^\[![\w-]+\]/.test(own))) left.add(i);
		else if (own === "$$") {
			const end = words.indexOf("$$", i + 1);
			for (let at = i; at <= Math.max(i, end); at++) left.add(at);
		}
	}
	return (line) => left.has(line - 1);
}
