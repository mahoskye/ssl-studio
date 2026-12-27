// What a stand-in for the code editor's model does with edits: what the model does.
type Edit = { range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string };

/**
 * A text with the edits of one call. Every one of them is placed in the text as it was before the call, so they go in
 * from the last to the first. A place behind a line's end is its end, and what is put in gets the line ends of the text.
 */
export function withEdits(text: string, edits: readonly Edit[], eol = text.includes("\r\n") ? "\r\n" : "\n"): string {
	const lines = [...text.matchAll(/([^\r\n]*)(?:\r\n|\n|$)/g)].map((line) => ({ from: line.index, to: line.index + line[1]!.length }));
	const at = (line: number, column: number) => (lines[line - 1] ? Math.min(lines[line - 1]!.from + column - 1, lines[line - 1]!.to) : text.length);
	const placed = edits.map(({ range, text: words }) => ({ from: at(range.startLineNumber, range.startColumn), to: at(range.endLineNumber, range.endColumn), words: words.replace(/\r\n?|\n/g, eol) }));
	return placed.sort((a, b) => b.from - a.from).reduce((now, { from, to, words }) => now.slice(0, from) + words + now.slice(to), text);
}
