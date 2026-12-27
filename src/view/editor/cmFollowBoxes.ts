// Which drawn table or callout is which after a change, and where the keyboard goes when the one it was in is gone.
// The box that is written in and the text's cursor are one place: the cursor goes along with the box (`boxKeys`).
// CodeMirror draws what is in sight and what holds the cursor, so the box stays in the page however far one scrolls,
// and what asks for the cursor (Source view, the outline, a citation) is told the place that is written in.
import { foldedRanges, syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { Annotation, EditorSelection, EditorState, type Line, type Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, type DecorationSet, type ViewUpdate, type WidgetType } from "@codemirror/view";
import { whereBlocksWent } from "../../shared/blocksWent";
import { parseCalloutHeader } from "../../shared/markdownEdit";
import { behindMarks } from "../../shared/markdownText";
import { BlockBox } from "./cmBlockBox";
import { fromOutside, inTheTextField, keepDrawn } from "./cmBoxState";
import { CARDS } from "./liveBridge";
import { focusLiveWidgetAt, readOnlyModeFacet, setRawEditBlockEffect, type CalloutWidgetHost, type TableWidgetHost } from "./cmLiveShared";

/** A drawn table or callout. */
export interface BoxWidget extends WidgetType {
	readonly from: number;
	readonly to: number;
	/** Where the same one stood before the last change; `null` for a new one, and `undefined` where nothing changed yet. */
	cameFrom: number | null | undefined;
	/** Whether the last change of the document was made elsewhere: by the agent, in another pane, on the disk. */
	outside: boolean;
	/** Its element, and how high it was when it was last in the page: -1 before that. */
	card: Card | null;
	height: number;
}
type Kind = WidgetType["constructor"];
type Card = TableWidgetHost | CalloutWidgetHost;
/** Where a block stands after a change, `null` when it is gone or shown as text, and the place in the text it left. */
type Went = { to: number | null; leftAt: number };

/** Says that the cursor was moved to where the open box stands in the text. */
export const alongWithTheBox = Annotation.define<boolean>();

const innerOf = (widget: WidgetType | undefined) => (widget instanceof BlockBox ? widget.inner : widget);
const isBox = (widget: WidgetType | undefined): widget is BoxWidget => Boolean(widget && "cameFrom" in widget);

function boxesIn(set: DecorationSet): BoxWidget[] {
	const found: BoxWidget[] = [];
	for (const at = set.iter(); at.value; at.next()) if (isBox(at.value.spec.widget)) found.push(at.value.spec.widget);
	return found;
}

/**
 * How high a block is with the room around it. Each letter written in one makes it a new one for CodeMirror, which
 * takes a block it knows nothing of for one line: the page jumped, and a long callout counted as out of sight.
 */
const heightOf = ({ card, from, height }: BoxWidget) => (card?.isConnected && card.__liveFrom?.() === from ? (card.parentElement?.offsetHeight ?? height) : height);

/** For each state of a document, where the blocks of the one before it went, by their kind and the place they had. */
const wentTo = new WeakMap<EditorState, Map<Kind, Map<number, Went>>>();

/**
 * Finds out where the drawn tables and callouts went with a change. Without it the first one of a kind on the page was
 * given the element of the first one before: a table that the agent put in above took the box that was written in, and
 * the next letters with it.
 */
export function followBoxes(before: DecorationSet, after: DecorationSet, tr: Transaction): void {
	const [all, news] = [boxesIn(before), boxesIn(after)];
	const byKind = new Map<Kind, Map<number, Went>>();
	for (const kind of new Set([...all, ...news].map((each) => each.constructor))) {
		const free = new Map(news.filter((each) => each.constructor === kind).map((each) => [each.from, each]));
		const went = new Map<number, Went>();
		for (const each of free.values()) [each.cameFrom, each.outside] = [null, Boolean(tr.annotation(fromOutside))];
		const pair = (was: BoxWidget, now: BoxWidget) => {
			[now.cameFrom, now.height, now.card] = [was.from, heightOf(was), was.card];
			went.get(was.from)!.to = now.from;
			free.delete(now.from);
		};
		const changed: BoxWidget[] = [];
		for (const was of all.filter((each) => each.constructor === kind)) {
			const leftAt = tr.changes.mapPos(was.from, 1);
			went.set(was.from, { to: null, leftAt });
			const same = tr.changes.touchesRange(was.from, was.to) ? undefined : free.get(leftAt);
			if (same) pair(was, same);
			else changed.push(was);
		}
		const rest = [...free.values()];
		if (changed.length && rest.length)
			whereBlocksWent(
				changed.map((each) => tr.startState.sliceDoc(each.from, each.to)),
				rest.map((each) => tr.newDoc.sliceString(each.from, each.to)),
				(was, now) => rest[now]!.from >= tr.changes.mapPos(changed[was]!.from, -1) && rest[now]!.from <= tr.changes.mapPos(changed[was]!.from, 1),
			).forEach((to, i) => to !== null && pair(changed[i]!, rest[to]!));
		byKind.set(kind, went);
	}
	wentTo.set(tr.state, byKind);
}

/** Whether what was drawn for the block at `from` is drawn on for `now`: they are the same one. */
export const goesOnIn = (now: BoxWidget, from: number): boolean => now.cameFrom === undefined || now.cameFrom === from;

const onNothing = () => !document.activeElement || document.activeElement === document.body;

/** Where the drawn table or callout stands that `fits`, of those at this place. */
function boxAt(state: EditorState, at: number, fits: (from: number, to: number) => boolean): { from: number; to: number } | null {
	let found: { from: number; to: number } | null = null;
	for (const set of state.facet(EditorView.decorations))
		if (typeof set !== "function") set.between(at, at, (from, to, { spec }) => void (!found && isBox(innerOf(spec.widget)) && fits(from, to) && (found = { from, to })));
	return found;
}
/** Whether a table or a callout is drawn that the place is in, or at the beginning or the end of. */
const inABox = (state: EditorState, at: number, where: "in" | "begin" | "end" = "in"): boolean =>
	Boolean(boxAt(state, at, (from, to) => at <= to && (where === "in" ? from < at : at === (where === "begin" ? from : to))));

/** The drawn table or callout that the line at this place is part of. */
export const boxOver = (state: EditorState, at: number) => boxAt(state, at, (from, to) => from <= at && at <= to);

/** Where one goes on writing in a line that a table or a callout is left for: behind its marks, but not into another block. */
export const writesFrom = (state: EditorState, line: Line): number => (inABox(state, line.from, "begin") ? line.from : line.from + behindMarks(line.text));

/**
 * What is written or pasted into the empty line right under a drawn table or callout comes one line further down. For
 * Markdown it was one more row there, or more of the callout: with the first letter the table was plain text again.
 * One who goes on with it by hand, with a bar or a quote's mark, does so.
 */
export const apartFromTheBox = EditorState.transactionFilter.of((tr) => {
	// Words that are being composed stay where they are: the place would be taken from under the keyboard's own window.
	if (!tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.type.compose")) return tr;
	let [changes, at, first] = [0, 0, ""];
	tr.changes.iterChanges((from, to, _from, _to, now) => {
		changes++;
		[at, first] = [from, from === to ? now.line(1).text.trim() : ""];
	});
	const { doc } = tr.startState;
	const line = doc.lineAt(at);
	if (changes !== 1 || !first || line.number === 1 || !/^[\s>]*$/.test(line.text) || !inABox(tr.startState, line.from - 1, "end")) return tr;
	if (first.startsWith(">") || (first.includes("|") && doc.line(line.number - 1).text.includes("|"))) return tr;
	return [tr, { changes: { from: line.from, insert: `${line.text.trimEnd()}\n` }, sequential: true }];
});

/**
 * What is chosen in the text takes a drawn table or callout whole, or not at all. From a cell, which has the cursor with
 * it, Shift and a click into the text took half of the table; and Shift+Right went into it letter by letter. Neither was
 * to be seen, and Delete took it. What a search finds is chosen as it was found, and so is what a command chooses: the
 * last word of a callout ends where the callout does.
 */
export const boxesWhole = EditorState.transactionFilter.of((tr) => {
	if (!tr.selection || tr.docChanged || !tr.isUserEvent("select") || tr.isUserEvent("select.search")) return tr;
	const { main } = tr.startState.selection;
	const inside = (at: number) => boxAt(tr.startState, at, (from, to) => from < at && at < to);
	let whole = true;
	const ranges = tr.selection.ranges.map((range) => {
		const { anchor, head } = range;
		const [begun, ends] = range.empty ? [null, null] : [inside(anchor), inside(head)];
		if ((!begun && !ends) || (begun && ends && begun.from === ends.from)) return range;
		whole = false;
		const on = anchor < head;
		// The end that moves comes out on the other side, also on its way back.
		const back = ends && main.anchor === anchor && (on ? main.head >= ends.to : main.head <= ends.from);
		const past = ends && (on === back ? ends.from : ends.to);
		return EditorSelection.range(begun ? (on ? begun.from : begun.to) : anchor, past ?? head);
	});
	return whole ? tr : [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex) }];
});

/**
 * A table or a callout that holds one of several cursors is shown as text. With all but one of them given up it stays so
 * until the cursor leaves it, as with its "Raw" button: drawn at once, it had the cursor in it out of sight.
 */
export const staysAsText = EditorState.transactionExtender.of((tr) => {
	const { startState, changes } = tr;
	if (startState.selection.ranges.length < 2 || tr.newSelection.ranges.length > 1 || startState.facet(readOnlyModeFacet) || tr.annotation(alongWithTheBox)) return null;
	const at = changes.invertedDesc.mapPos(tr.newSelection.main.head);
	if (boxOver(startState, at)) return null;
	let block: { from: number; to: number } | null = null;
	for (let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(startState).resolveInner(at, -1); node; node = node.parent)
		if (node.name === "Table" || (node.name === "Blockquote" && parseCalloutHeader(startState.doc.lineAt(node.from).text))) block = { from: node.from, to: node.to };
	return block && { effects: setRawEditBlockEffect.of({ from: changes.mapPos(block.from, -1), to: changes.mapPos(block.to, 1) }) };
});

function folded(state: EditorState, at: number): boolean {
	let found = false;
	foldedRanges(state).between(at, at, () => void (found = true));
	return found;
}

/**
 * Sees to it that the keyboard has a place when the table or the callout it was in is taken out of the page, and that
 * it goes into the box, not behind it, where the cursor is in one.
 */
export const boxesFollowed = ViewPlugin.fromClass(
	class {
		/** Where the blocks went with the change that is being drawn, or null when nothing changes but what is in sight. */
		private went: Map<Kind, Map<number, Went>> | null = null;
		/** Whether anything was chosen when that was last shown. */
		private shown = false;

		constructor(readonly view: EditorView) {
			view.contentDOM.addEventListener("focus", this.intoTheBox);
		}

		/** The card of a block of this kind is about to be taken out of the page. */
		leaves(card: Card, kind: Kind) {
			if (!card.contains(document.activeElement)) return;
			const from = card.__liveFrom!();
			const held = card.__liveHeld?.() ?? null;
			const { to, leftAt } = this.went ? (this.went.get(kind)?.get(from) ?? { to: null, leftAt: from }) : { to: from, leftAt: from };
			// Until then the page is in the middle of being drawn.
			queueMicrotask(() => {
				const { view } = this;
				if (!view.dom.isConnected || card.isConnected || !onNothing()) return;
				if (to === null) return this.gone(leftAt);
				// The fold has the cursor at the end of its heading.
				if (folded(view.state, to)) return view.focus();
				// It was drawn afresh, or stands out of sight now: with the cursor in it, it is drawn.
				view.dispatch({ selection: EditorSelection.cursor(to), effects: keepDrawn.of(to), annotations: alongWithTheBox.of(true) });
				if (!focusLiveWidgetAt(view, to, { held })) this.gone(to);
			});
		}

		/**
		 * What was written in is there no more. What is typed next stands where it stood: above a table or a callout that
		 * begins there, not in its first line.
		 */
		gone(at: number) {
			queueMicrotask(() => {
				const { view } = this;
				if (!view.dom.isConnected) return;
				const line = view.state.doc.lineAt(Math.min(at, view.state.doc.length));
				const above = line.number > 1 && inABox(view.state, line.from, "begin");
				view.dispatch({ selection: EditorSelection.cursor(above ? line.from - 1 : Math.min(at, line.to)) });
				if (onNothing()) view.focus();
			});
		}

		update({ state, startState }: ViewUpdate) {
			this.went = state === startState ? null : (wentTo.get(state) ?? null);
			this.showChosen(state);
		}

		/** Those that were only now drawn. */
		docViewUpdate() {
			this.showChosen(this.view.state);
		}

		/** A table or a callout within what is chosen looks it, as the text does: only the words on its buttons did. */
		private showChosen(state: EditorState) {
			const chosen = state.selection.ranges.filter((range) => !range.empty);
			if (!chosen.length && !this.shown) return;
			this.shown = chosen.length > 0;
			for (const card of this.view.dom.querySelectorAll<Card>(CARDS)) {
				const at = card.__liveFrom?.();
				const box = at === undefined || !chosen.length ? null : boxAt(state, at, (from) => from === at);
				card.dataset.chosen = String(Boolean(box && chosen.some(({ from, to }) => from <= box.from && box.to <= to)));
			}
		}

		/** Opens the box that the cursor is in, when the keyboard comes to the text. The letters went in there out of sight. */
		private intoTheBox = () =>
			queueMicrotask(() => {
				const { view } = this;
				const { state } = view;
				const { from, to } = state.selection.main;
				if (!view.hasFocus || state.facet(readOnlyModeFacet) || searchPanelOpen(state) || state.field(inTheTextField, false) || folded(state, from) || !inABox(state, from)) return;
				focusLiveWidgetAt(view, from, { to });
			});

		destroy() {
			this.view.contentDOM.removeEventListener("focus", this.intoTheBox);
		}
	},
);
