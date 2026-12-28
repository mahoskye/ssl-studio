// Where a line ends, and where it begins, in a drawn document. The marks of a link or of bold words are drawn only
// around the cursor, so the last letter one sees is not the end of the line: what follows it, `](page.md)` say, is
// there and takes no room. End went to the last letter seen, and what was typed then, a line break too, went into
// the link.
import { cursorLineBoundaryBackward, cursorLineBoundaryForward, cursorLineBoundaryLeft, cursorLineBoundaryRight } from "@codemirror/commands";
import { EditorSelection, type Extension, type SelectionRange } from "@codemirror/state";
import { Direction, EditorView, type Command, type KeyBinding } from "@codemirror/view";
import { isStill } from "./cmDoubleClick";

type Seen = Pick<EditorView, "state" | "moveToLineBoundary" | "lineBlockAt">;

/** What a line stands in or is: quote, list, task, heading. Home stays behind it, where the line's words begin. */
const LEAD = /^\s*(?:>\s?)*(?:(?:[-*+]|\d+[.)])\s+(?:\[[^\]]\]\s+)?)?(?:#{1,6}\s+)?/;

/**
 * All that stands between the two places are marks that are not drawn. Where they are on the screen does not tell: code
 * has a margin of its own, and beside a heading there is a button.
 */
function hiddenBetween(view: Pick<EditorView, "state">, from: number, to: number): boolean {
	const hidden: { from: number; to: number }[] = [];
	for (const each of view.state.facet(EditorView.decorations))
		(typeof each === "function" ? each(view as EditorView) : each).between(from, to, (start, end, { point, spec }) => {
			// Something else is drawn in the place of what has a widget: a picture, a formula.
			if (point && end > start && !spec.widget) hidden.push({ from: start, to: end });
		});
	let at = from;
	for (const each of hidden.sort((a, b) => a.from - b.from)) if (each.from <= at) at = Math.max(at, each.to);
	return at >= to;
}

/** The end of the line that a place stands at the end of, as far as one sees; null where something is drawn after it. */
function endFrom(view: Seen, at: number): number | null {
	const line = view.state.doc.lineAt(at);
	return at < line.to && hiddenBetween(view, at, line.to) ? line.to : null;
}

/** Where Home and End go: as CodeMirror has it, and over marks that are not drawn. */
export function lineBoundary(view: Seen, start: SelectionRange, forward: boolean): SelectionRange {
	const block = view.lineBlockAt(start.head);
	let moved = view.moveToLineBoundary(start, forward);
	if (moved.head === start.head && moved.head !== (forward ? block.to : block.from)) moved = view.moveToLineBoundary(start, forward, false);
	if (forward) {
		const end = endFrom(view, moved.head);
		return end === null ? moved : EditorSelection.cursor(end, -1);
	}
	const line = view.state.doc.lineAt(moved.head);
	const words = line.from + LEAD.exec(line.text)![0].length;
	if (moved.head > words && hiddenBetween(view, words, moved.head)) return EditorSelection.cursor(words, 1);
	if (moved.head === line.from && line.length) {
		const indent = /^\s*/.exec(line.text)![0].length;
		if (indent && start.head !== line.from + indent) return EditorSelection.cursor(line.from + indent);
	}
	return moved;
}

const go = (extend: boolean, towards: (view: EditorView, at: number) => boolean): Command => (view) => {
	const selection = EditorSelection.create(
		view.state.selection.ranges.map((range) => {
			const to = lineBoundary(view, range, towards(view, range.head));
			return extend ? EditorSelection.range(range.anchor, to.head, to.goalColumn, to.bidiLevel ?? undefined, to.assoc) : to;
		}),
		view.state.selection.mainIndex,
	);
	if (selection.eq(view.state.selection, true)) return false;
	view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
	return true;
};

const toTheRight = (view: EditorView, at: number) => view.textDirectionAt(at) === Direction.LTR;
const TOWARDS = new Map<unknown, (view: EditorView, at: number) => boolean>([
	[cursorLineBoundaryForward, () => true],
	[cursorLineBoundaryBackward, () => false],
	[cursorLineBoundaryRight, toTheRight],
	[cursorLineBoundaryLeft, (view, at) => !toTheRight(view, at)],
]);

/** CodeMirror's keys for a line's two ends, with these in their place; any other key as it is. */
export function overHiddenMarks(binding: KeyBinding): KeyBinding {
	const towards = TOWARDS.get(binding.run);
	return towards ? { ...binding, run: go(false, towards), shift: go(true, towards) } : binding;
}

/**
 * A place to the right of a line's words is its end too, and not before the marks that are not drawn: of a click, and at
 * both ends of what is marked with Shift or by dragging. Left out, the rest of a link stayed in the line that was cut.
 * Several cursors and the words and lines of a second press are the editor's own.
 */
export const clickBesideGoesToTheEnd = (): Extension =>
	EditorView.mouseSelectionStyle.of((view, press) => {
		if (press.button !== 0 || press.detail !== 1 || press.altKey || press.ctrlKey || press.metaKey) return null;
		// Where the words of a line ended when the pointer first was beside them: with the cursor there its marks are
		// drawn, and under a pointer that moves on by a pixel is a part of them.
		const seen = new Map<number, { right: number; top: number }>();
		const placeOf = ({ clientX: x, clientY: y }: MouseEvent) => {
			const { pos, assoc } = view.posAndSideAtCoords({ x, y }, false);
			const line = view.state.doc.lineAt(pos);
			const words = seen.get(line.from) ?? (endFrom(view, pos) === null ? null : view.coordsAtPos(pos, -1));
			if (!words || x <= words.right || y < words.top) return { pos, assoc, beside: false };
			seen.set(line.from, words);
			return { pos: line.to, assoc: -1 as const, beside: true };
		};
		let start = placeOf(press);
		let before = view.state.selection;
		return {
			update({ docChanged, changes }) {
				if (!docChanged) return;
				seen.clear();
				start = { ...start, pos: changes.mapPos(start.pos) };
				before = before.map(changes);
			},
			get(event, extend) {
				// Pressed beside the words, or where they have moved from under it since, a hand that only trembles marks nothing.
				const { pos, assoc } = isStill(event, press) && (start.beside || placeOf(press).pos !== start.pos) ? start : placeOf(event);
				if (extend) return before.replaceRange(before.main.extend(pos, pos, assoc));
				return EditorSelection.create([start.pos === pos ? EditorSelection.cursor(pos, assoc) : EditorSelection.range(start.pos, pos, undefined, undefined, assoc)]);
			},
		};
	});
