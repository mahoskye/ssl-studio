// Where code is in a Markdown document, asked of the parser the document editor draws it with (ADR 0135).
import { bodyOffset } from "./frontMatter";
import { reader } from "./markdownBlocks";

/**
 * The parser without what it says about the words of a line, which is most of its time. HTML is words here: the app
 * draws the Markdown in a `<details>` itself, and code in one is code, with an empty line before it or without.
 */
const withoutWords = () => reader.configure({ remove: ["Escape", "Entity", "InlineCode", "HTMLTag", "Emphasis", "HardBreak", "Link", "Image", "Strikethrough", "Autolink", "HTMLBlock"] });
/** Made when it is first asked: this file and the one it has the parser from can each be the first that is loaded. */
let blocksOnly: ReturnType<typeof withoutWords> | undefined;

/** A block of code between fences. Lines are counted from 0. */
export type CodeBlock = {
	/** From the start of the line it opens on, with the marks of a quote or an item before it, to the end of its last line. */
	from: number;
	to: number;
	first: number;
	last: number;
	/** Whether a line of its own ends it. Without one it goes on to the end of the item or quote it stands in, or of the text. */
	closed: boolean;
	/** Whether it stands in an item of a list or in a quote, and ends with that at the latest. */
	within: boolean;
	/** The marks that open it. */
	mark: string;
	/** The language named after them, in small letters, without what else is written right behind it: `js{1,3}` is `js`. */
	lang: string;
	/** Its lines without what stands before them for the item or the quote. */
	code: string[];
};

let last: { text: string; blocks: CodeBlock[] } | undefined;

/** The blocks of code between fences in a document, in their order. What its properties hold is none. */
export function codeBlocks(text: string): readonly CodeBlock[] {
	// One text is asked about many times in a row: for each of its lines, or by each step of an export.
	if (last?.text === text) return last.blocks;
	const blocks: CodeBlock[] = [];
	if (/`{3}|~{3}/.test(text)) {
		const begins = bodyOffset(text);
		const lineStart = (at: number) => text.lastIndexOf("\n", at - 1) + 1;
		const lineEnd = (at: number) => {
			const end = text.indexOf("\n", at);
			return end < 0 ? text.length : end;
		};
		let [counted, line] = [0, 0];
		const lineOf = (at: number) => {
			for (let next = text.indexOf("\n", counted); next >= 0 && next < at; next = text.indexOf("\n", counted)) [counted, line] = [next + 1, line + 1];
			return line;
		};
		blocksOnly ??= withoutWords();
		blocksOnly.parse(text.slice(begins)).iterate({
			enter: ({ name, node, from: at, to: end }) => {
				if (name !== "FencedCode") return;
				const marks = node.getChildren("CodeMark");
				const from = lineStart(begins + at);
				const to = lineEnd(begins + end);
				const first = lineOf(from);
				const closed = marks.length > 1;
				let [last, next] = [first, text.indexOf("\n", from)];
				for (; next >= 0 && next < to; next = text.indexOf("\n", next + 1)) last++;
				const code = Array.from({ length: last - first - (closed ? 1 : 0) }, () => "");
				for (const part of node.getChildren("CodeText")) {
					// A part is the words of one line, or of several that lie next to each other, or only the end of a line.
					let row = lineOf(begins + part.from) - first - 1;
					for (const words of text.slice(begins + part.from, begins + part.to).split("\n")) {
						if (row >= 0 && row < code.length) code[row] += words.replace(/\r$/, "");
						row++;
					}
				}
				const info = node.getChild("CodeInfo");
				blocks.push({
					from,
					to,
					first,
					last,
					closed,
					within: node.parent?.name !== "Document",
					mark: text.slice(begins + marks[0]!.from, begins + marks[0]!.to),
					lang: info ? text.slice(begins + info.from, begins + info.to).trim().split(/\s+/)[0]!.toLowerCase().replace(/[^\w+#.-].*$/, "") : "",
					code,
				});
				return false;
			},
		});
	}
	last = { text, blocks };
	return blocks;
}

/** The block that a text leaves open, and all that is written after it would be in. One in an item or a quote ends with that. */
export const openCode = (text: string): CodeBlock | undefined => codeBlocks(text).find(({ closed, within }) => !closed && !within);

/** Whether a line of a document, counted from 0, is one of a block of code, the lines that open and end it included. */
export function codeLines(text: string): (line: number) => boolean {
	const lines = new Set<number>();
	for (const { first, last } of codeBlocks(text)) for (let line = first; line <= last; line++) lines.add(line);
	return (line) => lines.has(line);
}

/**
 * A document in lines for what writes it out line by line, with its blocks of code by the line each opens on. Code that
 * begins on the line of a list's item is given the next line: the item is one line then, and the code is another.
 */
export function linesAndCode(text: string): { lines: string[]; code: ReadonlyMap<number, CodeBlock> } {
	const lines = text.split("\n");
	for (const { first, mark } of [...codeBlocks(text)].reverse()) {
		const line = lines[first]!;
		const before = line.slice(0, line.indexOf(mark));
		// In a quote it stays: a quote is read again without its marks.
		if (before.trim() && !before.includes(">")) lines.splice(first, 1, before, before.replace(/\S/g, " ") + line.slice(before.length));
	}
	return { lines, code: new Map(codeBlocks(lines.join("\n")).map((block) => [block.first, block])) };
}
