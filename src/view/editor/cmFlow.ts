// The reading view draws a paragraph as its reader sees it everywhere else (the app's own exports, GitHub, the preview
// of VS Code): a line that was only wrapped in the file goes on where the one above it ends. A line that is ended on
// purpose, with two blanks or a backslash, stays ended. In the Live view the lines are as they are written.
import { syntaxTree } from "@codemirror/language";
import { countColumn, Facet, type EditorState, type Line, type Range } from "@codemirror/state";
import { Decoration, WidgetType, type DecorationSet } from "@codemirror/view";
import { parseCalloutHeader } from "../../shared/markdownEdit";

/** True when the unified CM6 view is in Read mode (never reveals raw Markdown syntax). */
export const readOnlyModeFacet = Facet.define<boolean, boolean>({
	combine: (values) => values.some(Boolean),
});

/** The end of a line in a paragraph, with what the next one is set in by, and whether a blank is seen there. */
export type SoftBreak = { from: number; to: number; blank: boolean };

/** What a line of a paragraph is set in by: the marks of the quotes it is in, and blanks. */
const SET_IN = /^[ \t]*(?:>[ \t]*)*/;
/** Lines that begin something of their own, although Markdown's grammar has them in the paragraph above. */
const OF_ITS_OWN = /^(?:\[\^[^\]\s]+\]:|\$\$)/;
/** What an item of a numbered list begins with. Below a point it begins a list, whatever its number, and Markdown's grammar here takes it for one only with a 1. */
const NUMBERED = /^\d{1,9}[.)](?:[ \t]|$)/;
/** Lines that end where they end. */
const ENDED = /(?:<br\s*\/?>|\$\$)$/i;

/**
 * The line ends of a document that are not seen when it is read. `apart`: whether something of its own is drawn for one
 * of the two lines, such as a picture or a formula. `after`: where the document's text begins, behind its properties.
 */
export function softBreaks(state: EditorState, apart: (above: Line, below: Line) => boolean, after = -1): SoftBreak[] {
	const { doc } = state;
	const paragraphs: [from: number, to: number, isInItem: boolean][] = [];
	const columnOf = (line: Line, at: number) => countColumn(line.text, 4, at - line.from);
	const hard = new Set<number>();
	/** What is not drawn and may run over a line: no blank is seen in it. */
	const hidden: [number, number][] = [];
	syntaxTree(state).iterate({
		enter({ name, from, to, node }) {
			if (to <= after) return false;
			if (name === "Paragraph" || name === "Task") paragraphs.push([from, to, node.parent?.name === "ListItem"]);
			else if (name === "HardBreak") hard.add(doc.lineAt(from).number);
			else if (name === "Comment") hidden.push([from, to]);
			else if (name === "Link" || name === "Image") {
				const marks = node.getChildren("LinkMark");
				if (marks[1]) hidden.push([marks[1].from, to]);
			}
			return;
		},
	});
	const found: SoftBreak[] = [];
	// The line ends come in their order as well: what is hidden before one of them is past for all that follow.
	hidden.sort(([a], [b]) => a - b);
	let next = 0;
	const isHidden = (end: number, start: number) => {
		while (next < hidden.length && hidden[next]![1] <= start) next++;
		return next < hidden.length && hidden[next]![0] < end;
	};
	for (const [from, to, isInItem] of paragraphs) {
		const last = doc.lineAt(to).number;
		let above = doc.lineAt(from);
		if (parseCalloutHeader(above.text)) continue;
		const column = columnOf(above, from);
		for (; above.number < last; above = doc.line(above.number + 1)) {
			const below = doc.line(above.number + 1);
			const words = below.text.slice(SET_IN.exec(below.text)![0].length);
			const said = above.text.trimEnd();
			if (hard.has(above.number) || ENDED.test(said) || OF_ITS_OWN.test(words) || apart(above, below)) continue;
			const [end, start] = [above.from + said.length, below.to - words.length];
			if (isInItem && NUMBERED.test(words) && columnOf(below, start) < column) continue;
			found.push({ from: end, to: start, blank: !isHidden(end, start) });
		}
	}
	return found;
}

/** A blank between two words, which is gone where the drawn line ends at it. */
class BlankWidget extends WidgetType {
	override eq() {
		return true;
	}
	toDOM() {
		const blank = document.createElement("span");
		blank.className = "cm-md-soft-break";
		blank.textContent = " ";
		return blank;
	}
	override ignoreEvent() {
		return false;
	}
}

const [BLANK, NOTHING] = [Decoration.replace({ widget: new BlankWidget() }), Decoration.replace({})];

/** The same, drawn. */
export const flowed = (breaks: readonly SoftBreak[]): DecorationSet => Decoration.set(breaks.map(({ from, to, blank }) => (blank ? BLANK : NOTHING).range(from, to)), true);

const CHOSEN = Decoration.mark({ class: "cm-md-soft-break-chosen", inclusive: true });
/** Those of them that are chosen, with the words on both sides. */
export function flowChosen({ selection }: EditorState, breaks: DecorationSet): DecorationSet {
	const found: Range<Decoration>[] = [];
	for (const { from, to } of selection.ranges) if (from < to) breaks.between(from, to, (a, b) => void (a >= from && b <= to && found.push(CHOSEN.range(a, b))));
	return Decoration.set(found, true);
}

/** What is drawn so in an editor: nothing but in the reading view. */
export const flowFacet = Facet.define<DecorationSet, DecorationSet>({ combine: (sets) => sets[0] ?? Decoration.none });

/** Whether a line goes on from the one above it. */
export function goesOnAbove(state: EditorState, line: Line): boolean {
	let found = false;
	if (line.number > 1) state.facet(flowFacet).between(line.from - 1, line.from, (from, to) => void (found ||= from < line.from && to >= line.from));
	return found;
}

/** How many lines of the file, from this one on, are drawn as one. */
export function linesDrawnAsOne(state: EditorState, first: number): number {
	let next = first + 1;
	while (next <= state.doc.lines && goesOnAbove(state, state.doc.line(next))) next++;
	return next - first;
}
