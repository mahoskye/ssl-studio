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
				/** How far along its line something stands, a tab to the next fourth place. */
				const columnOf = (at: number) => [...text.slice(lineStart(at), at)].reduce((column, sign) => (sign === "\t" ? column + 4 - (column % 4) : column + 1), 0);
				let textAt = -1;
				for (const part of node.getChildren("CodeText")) {
					// That of an empty line, or of the end of a line alone, says nothing of where the lines begin.
					if (/[^\r\n]/.test(text[begins + part.from] ?? "\n")) textAt = Math.max(textAt, columnOf(begins + part.from));
					// A part is the words of one line, or of several that lie next to each other, or only the end of a line.
					let row = lineOf(begins + part.from) - first - 1;
					for (const words of text.slice(begins + part.from, begins + part.to).split("\n")) {
						if (row >= 0 && row < code.length) code[row] += words.replace(/\r$/, "");
						row++;
					}
				}
				// Marks that are set in further than what they stand in take that much from before each line as well.
				const further = textAt < 0 ? 0 : Math.min(3, columnOf(begins + marks[0]!.from) - textAt);
				if (further > 0) for (const [row, words] of code.entries()) code[row] = words.replace(new RegExp(`^ {1,${further}}`), "");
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

/** A document, or what stands in a quote of it, in lines, with its blocks of code by the line each opens on here. */
export type WrittenLines = { lines: string[]; code: ReadonlyMap<number, LineBlock> };
export type LineBlock = Omit<CodeBlock, "from" | "to">;

/** The sign of a quote as what writes a document out line by line knows it. Set in further than this it is none there. */
const QUOTE = /^[ \t]{0,3}>[ \t]?/;

/**
 * Lines with what begins on an item's own line given the next one: code, or the quote that code begins in. The lines are
 * not read again. As a text of its own an item that begins with nothing ends at the first empty line, and code with one
 * in it was cut there.
 */
function onItsOwnLine(lines: readonly string[], blocks: Iterable<LineBlock>): WrittenLines {
	const out: string[] = [];
	const code = new Map<number, LineBlock>();
	let next = 0;
	const upTo = (end: number) => {
		while (next < end) out.push(lines[next++]!);
	};
	for (const block of blocks) {
		const line = lines[block.first]!;
		const item = /^[^>]*/.exec(line.slice(0, line.indexOf(block.mark)))![0];
		upTo(block.first);
		if (item.trim()) out.push(item);
		const first = out.length;
		out.push(item.replace(/\S/g, " ") + line.slice(item.length));
		next++;
		upTo(block.last + 1);
		code.set(first, { ...block, first, last: out.length - 1 });
	}
	upTo(lines.length);
	return { lines: out, code };
}

/** A document for what writes it out line by line. Code in a quote has its place too: ask `quoteAt` for a line before the code. */
export const linesAndCode = (text: string): WrittenLines => onItsOwnLine(text.split("\n"), codeBlocks(text));

/** The quote that begins at a line, without its signs, and the line after it. Null where none begins. */
export function quoteAt({ lines, code }: WrittenLines, at: number): (WrittenLines & { next: number }) | null {
	const inside: string[] = [];
	const blocks: LineBlock[] = [];
	let i = at;
	while (i < lines.length && QUOTE.test(lines[i]!)) {
		const block = code.get(i);
		const last = block?.last ?? i;
		if (block) blocks.push({ ...block, first: i - at, last: last - at });
		for (; i <= last; i++) inside.push(lines[i]!.replace(/^[ \t]*>[ \t]?/, ""));
	}
	return i > at ? { ...onItsOwnLine(inside, blocks), next: i } : null;
}

/** The same without the lines before one of them. */
export const linesFrom = ({ lines, code }: WrittenLines, from: number): WrittenLines => ({
	lines: lines.slice(from),
	code: new Map([...code].filter(([line]) => line >= from).map(([line, block]) => [line - from, { ...block, first: line - from, last: block.last - from }])),
});
