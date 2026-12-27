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

/**
 * Gives a document the text that somebody else wrote for it, as the edits it differs by. In the editors that show it the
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
	model.pushEditOperations([], edits, () => null);
	for (const [i, editor] of showing.entries()) {
		const selections = cursorsAfter(chosen[i]!, changes, was).map(({ anchor, head }) => {
			const [from, to] = [after.placeOf(anchor), after.placeOf(head)];
			return { selectionStartLineNumber: from.line, selectionStartColumn: from.column, positionLineNumber: to.line, positionColumn: to.column };
		});
		if (selections.length) editor.setSelections(selections);
	}
}
