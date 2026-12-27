// A document gets a text that was written elsewhere: by another program, the agent, or git.
import type * as monaco from "monaco-editor";
import { cursorsAfter, textChanges } from "../../shared/textChanges";

/** The places in a text by line and column, and by their number. */
function placesIn(text: string) {
	const begins = [0];
	for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", end + 1)) begins.push(end + 1);
	return {
		numberOf: (line: number, column: number) => begins[line - 1]! + column - 1,
		placeOf: (at: number) => {
			let [line, after] = [0, begins.length];
			while (after - line > 1) {
				const middle = (line + after) >> 1;
				if (begins[middle]! <= at) line = middle;
				else after = middle;
			}
			return { line: line + 1, column: at - begins[line]! + 1 };
		},
	};
}

/** The text that is being written anew, while it is, and the line that a line of it is afterwards. */
let writing: { model: monaco.editor.ITextModel; lineAfter: (line: number) => number } | null = null;
/**
 * Where the lines of this text go that somebody else is writing at this moment, or null when nobody is: a change tells
 * nobody whose it is. An empty line that came from another program had the line at the cursor indented, as Enter does.
 */
export const writtenElsewhere = (model: monaco.editor.ITextModel): ((line: number) => number) | null => (writing?.model === model ? writing.lineAfter : null);

/**
 * Gives a document the text that somebody else wrote for it, as the edits it differs by, in a step of undo of its own: one
 * Ctrl+Z took back what was typed last and all that another program had written since. In the editors that show it the
 * cursors stay with the words they stand in, as in the document editor. As one text put in for the other, a line written
 * above moved them into other words, and what was typed next went there.
 */
export function writeAnew(model: monaco.editor.ITextModel, text: string, editors: readonly monaco.editor.ICodeEditor[]) {
	const [was, now] = [model.getValue(), text].map((each) => each.replace(/\r\n?/g, "\n")) as [string, string];
	const changes = textChanges(was, now);
	if (!changes.length) return;
	const [before, after] = [placesIn(was), placesIn(now)];
	const showing = editors.filter((editor) => editor.getModel() === model);
	const chosen = showing.map((editor) =>
		(editor.getSelections() ?? []).map((each) => ({
			anchor: before.numberOf(each.selectionStartLineNumber, each.selectionStartColumn),
			head: before.numberOf(each.positionLineNumber, each.positionColumn),
		})),
	);
	const edits = changes.map(({ start, endPrev, insert }) => {
		const [from, to] = [before.placeOf(start), before.placeOf(endPrev)];
		return { range: { startLineNumber: from.line, startColumn: from.column, endLineNumber: to.line, endColumn: to.column }, text: insert };
	});
	const lineAfter = (line: number) => {
		const at = before.numberOf(line, 1);
		const words = /^[ \t]*/.exec(was.slice(at).split("\n", 1)[0]!)![0].length;
		return after.placeOf(cursorsAfter([{ anchor: at + words, head: at + words }], changes, was)[0]!.head).line;
	};
	model.pushStackElement();
	writing = { model, lineAfter };
	try {
		model.pushEditOperations([], edits, () => null);
	} finally {
		writing = null;
	}
	model.pushStackElement();
	for (const [i, editor] of showing.entries()) {
		const selections = cursorsAfter(chosen[i]!, changes, was).map(({ anchor, head }) => {
			const [from, to] = [after.placeOf(anchor), after.placeOf(head)];
			return { selectionStartLineNumber: from.line, selectionStartColumn: from.column, positionLineNumber: to.line, positionColumn: to.column };
		});
		if (selections.length) editor.setSelections(selections);
	}
}
