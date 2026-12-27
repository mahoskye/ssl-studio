// Which drawn table or callout is which after a change, and where the keyboard goes when the one it was in is gone.
// The box that is written in and the text's cursor are one place: the cursor goes along with the box (`boxKeys`).
// CodeMirror draws what is in sight and what holds the cursor, so the box stays in the page however far one scrolls,
// and what asks for the cursor (Source view, the outline, a citation) is told the place that is written in.
import { foldedRanges, syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { Annotation, type ChangeSet, EditorSelection, EditorState, Transaction, type Line, type Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type DecorationSet, type ViewUpdate, type WidgetType } from "@codemirror/view";
import { whereBlocksWent } from "../../shared/blocksWent";
import { parseCalloutHeader } from "../../shared/markdownEdit";
import { behindMarks } from "../../shared/markdownText";
import { BlockBox } from "./cmBlockBox";
import { blockGone, blockGoneField, byTheBox, byUndo, chosenAgain, fromOutside, inTheBoxField, keepDrawn, openBox, roomMade } from "./cmBoxState";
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
 * Whether what was changed of a block lies within it. The one that stands there is the same then, however little it says:
 * there is nothing to guess about what was written here. Of what others wrote it is asked last: two blocks that changed
 * places are each changed within. What was put in right before one or behind it may be a block of its own.
 */
function staysItself(tr: Transaction, { from, to }: BoxWidget): boolean {
	const outside = tr.annotation(fromOutside);
	let within = true;
	tr.changes.iterChanges((start, end) => {
		if (end < from || start > to) return;
		within &&= start >= from && end <= to && !(start === end && (outside || !tr.annotation(byTheBox)) && (start === from || start === to));
	});
	return within;
}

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
		const there = ({ from }: BoxWidget) => free.get(tr.changes.mapPos(from, 1)) ?? free.get(tr.changes.mapPos(from, -1));
		const changed: BoxWidget[] = [];
		for (const was of all.filter((each) => each.constructor === kind)) {
			const leftAt = tr.changes.mapPos(was.from, 1);
			went.set(was.from, { to: null, leftAt });
			const same = !tr.changes.touchesRange(was.from, was.to) || (!tr.annotation(fromOutside) && staysItself(tr, was)) ? there(was) : undefined;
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
		for (const was of changed) {
			const same = went.get(was.from)!.to === null && staysItself(tr, was) ? there(was) : undefined;
			if (same) pair(was, same);
		}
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

/** The drawn table or callout that begins or ends at this place. */
const boxBeside = (state: EditorState, at: number) => boxAt(state, at, (from, to) => at === from || at === to);

/** The drawn table or callout that the text's own cursor stands right before or right behind. */
export function besideTheCursor(state: EditorState): { from: number; to: number } | null {
	const { main, ranges } = state.selection;
	return ranges.length === 1 && main.empty && !state.field(inTheBoxField, false) ? boxBeside(state, main.head) : null;
}

/** Where one goes on writing in a line that a table or a callout is left for: behind its marks, but not into another block. */
const writesFrom = (state: EditorState, line: Line): number => (inABox(state, line.from, "begin") ? line.from : line.from + behindMarks(line.text));

/**
 * Where the cursor goes from a table or a callout to the text under it: into the next line. At the end of the document,
 * and before the marks that open a block of code, it stays right behind the block: what is written there is a paragraph
 * of its own (`apartFromTheBox`).
 */
export function placeUnder(state: EditorState, to: number): number {
	const { number } = state.doc.lineAt(Math.min(to, state.doc.length));
	const next = number < state.doc.lines ? state.doc.line(number + 1) : null;
	return !next || /^[\s>]*(?:`{3,}|~{3,})/.test(next.text) ? Math.min(to, state.doc.length) : writesFrom(state, next);
}

/**
 * What is needed before and after words at this place so that they are a paragraph of their own: beside a drawn table or
 * callout, in the empty line right under one, and where one was taken away with the keyboard in it. For Markdown they
 * were one more row there, or more of the callout, or they went on with the paragraph next to them.
 */
function roomAt(state: EditorState, at: number): { from: number; before: string; after: string; under: { from: number; to: number } | null } | null {
	const { doc } = state;
	const line = doc.lineAt(at);
	const bare = (n: number) => n < 1 || n > doc.lines || /^[\s>]*$/.test(doc.line(n).text);
	const box = boxBeside(state, at);
	if (box) {
		// The marks of the quotes it is in, without a callout's own.
		const first = doc.lineAt(box.from).text;
		const marks = (/^([\s>]*?)>[ \t]?\[!/.exec(first) ?? /^([\s>]*)/.exec(first)!)[1]!;
		const blank = marks.trimEnd();
		if (at === box.to) return { from: at, before: `\n${blank}\n${marks}`, after: bare(line.number + 1) ? "" : `\n${blank}`, under: null };
		return { from: at, before: `${bare(line.number - 1) ? "" : `${blank}\n`}${marks}`, after: `\n${blank}\n`, under: null };
	}
	const under = line.number > 1 && bare(line.number) ? boxAt(state, line.from - 1, (_from, to) => to === line.from - 1) : null;
	if (under) {
		const blank = line.text.trimEnd();
		return { from: line.from, before: `${blank}\n`, after: bare(line.number + 1) ? "" : `\n${blank}`, under };
	}
	if (state.field(blockGoneField, false) !== at) return null;
	return {
		from: at,
		before: at > line.from ? "\n\n" : bare(line.number - 1) ? "" : "\n",
		after: at < line.to ? "\n\n" : bare(line.number + 1) ? "" : "\n",
		under: null,
	};
}

/** What puts words of their own into the text: by hand, and by the commands that insert something. */
const PUTS_IN = /^(?:input(?:\.(?:type|paste|drop|complete|format|table|footnote|callout|image))?|move\.drop)$/;
/** Those that only the text itself has, whatever the box had last. */
const FROM_THE_TEXT = /\.(?:type|paste|drop|complete)$/;

/** That room, without the lines that the words bring along. */
const unless = (room: string, words: string) => (/^\n[ \t>]*\n/.test(words) ? "" : words.startsWith("\n") ? room.slice(0, Math.max(0, room.lastIndexOf("\n"))) : room);

/**
 * Gives the words that are written, pasted, dropped or put in by a command beside a drawn table or callout the room they
 * need. One who goes on with it by hand, with a bar or a quote's mark, does so, and sees it as text until the cursor
 * leaves it. Words that are being composed have their room before they begin (`roomToCompose`): taken from under the
 * keyboard's own window, the place would be lost.
 */
export const apartFromTheBox = EditorState.transactionFilter.of((tr) => {
	const event = tr.annotation(Transaction.userEvent) ?? "";
	const { startState: state, changes } = tr;
	// The browser puts its cursor back to where that was before there was room, and has lost the word it began there.
	// Chosen, the first letter is what the next one is written over.
	if (event === "input.type.compose.start" && !tr.selection && state.selection.ranges.length === 1) {
		const { from, to } = state.selection.main;
		return [tr, { selection: EditorSelection.range(changes.mapPos(from, -1), changes.mapPos(to, 1)), sequential: true }];
	}
	if (!tr.docChanged || !PUTS_IN.test(event) || tr.annotation(byTheBox) || (state.field(inTheBoxField, false) && !FROM_THE_TEXT.test(event))) return tr;
	const room: { from: number; insert: string }[] = [];
	let byHand: { from: number; to: number } | null = null;
	changes.iterChanges((from, to, start, end, now) => {
		const words = now.toString();
		// Beside a block a blank is the first of the words.
		const some = words.trim() || (words && !words.includes("\n") && boxBeside(state, from));
		const need = from === to && some ? roomAt(state, from) : null;
		if (!need) return;
		const { number, text } = state.doc.lineAt(from);
		if (need.under && tr.isUserEvent("input.type") && (/^\s*>/.test(words) || (/^\s*\|/.test(words) && state.doc.line(number - 1).text.includes("|")))) {
			byHand = { from: changes.mapPos(need.under.from, -1), to: end };
			return;
		}
		const before = need.under ? need.before : unless(need.before, words);
		if (before) room.push({ from: changes.mapPos(need.from, -1), insert: before });
		if (need.under && text.endsWith(">")) room.push({ from: start, insert: " " });
		const after = words.endsWith("\n") ? need.after.slice(1) : need.after;
		if (after) room.push({ from: end, insert: after });
	});
	if (byHand) return [tr, { effects: setRawEditBlockEffect.of(byHand), sequential: true }];
	return room.length ? [tr, { changes: room, sequential: true, annotations: roomMade.of(true) }] : tr;
});

/** Writes what was typed right beside a drawn block. False anywhere else, where the browser does. */
function writtenBeside(view: EditorView, words: string | null): boolean {
	const { state } = view;
	const { main } = state.selection;
	if (!words || state.readOnly || !view.hasFocus || !main.empty || !boxBeside(state, main.head)) return false;
	view.dispatch(state.replaceSelection(words), { userEvent: "input.type", scrollIntoView: true });
	return true;
}

/**
 * Writing beside a drawn block. The browser has no place for a letter there, and put it into the line above: it goes to
 * where the cursor is. In a document that is one block and nothing else it does not even ask to write it, so the key is
 * what counts. And the room for a word that is composed, with an input method or a dead key, is made as it begins.
 */
export const writesBeside = EditorView.domEventHandlers({
	keypress: (e, view) => {
		const command = (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState("AltGraph");
		return !command && [...e.key].length === 1 && writtenBeside(view, e.key);
	},
	beforeinput: (e, view) => e.inputType === "insertText" && !e.isComposing && writtenBeside(view, e.data),
	keydown: (e, view) => {
		const composes = e.isComposing || e.keyCode === 229 || (e.key === "Dead" && !e.ctrlKey);
		// A dead key alone writes nothing, and tells of no word that ended: Escape after it left the room.
		if (!composes && [...e.key].length > 1 && !/^(?:Shift|AltGraph|CapsLock)$/.test(e.key)) takeRoomBack(view);
		const box = besideTheCursor(view.state);
		if (box?.from === 0 && box.to === view.state.doc.length && composes) makeRoom(view);
		return false;
	},
	compositionstart: (_e, view) => makeRoom(view),
	// Once the editor has seen what is left of the word.
	compositionend: (_e, view) => void setTimeout(() => takeRoomBack(view)),
});

/** What takes back the room that was made last for a word to be composed, and the text with nothing in it yet. */
const roomMadeLast = new WeakMap<EditorView, { doc: Text; back: ChangeSet; cursor: number; at: number }>();
/** The word was given up: the empty lines that were for it go again. They stayed in the file, and nobody had written them. */
function takeRoomBack(view: EditorView) {
	const room = roomMadeLast.get(view);
	roomMadeLast.delete(view);
	if (!room || !view.state.doc.eq(room.doc)) return;
	// One who has clicked elsewhere since stays there.
	const { main } = view.state.selection;
	view.dispatch({ changes: room.back, ...(main.empty && main.head === room.at ? { selection: EditorSelection.cursor(room.cursor) } : {}), userEvent: "input.room.back" });
}

/** Room for a word that is about to be composed, where that needs some. */
function makeRoom(view: EditorView): false {
	const { main, ranges } = view.state.selection;
	const need = ranges.length === 1 && main.empty && !view.state.readOnly ? roomAt(view.state, main.head) : null;
	if (need) {
		const blank = need.under && view.state.doc.lineAt(main.head).text.endsWith(">") ? " " : "";
		const { doc } = view.state;
		const changes = view.state.changes(need.from === main.head ? { from: main.head, insert: need.before + need.after } : [{ from: need.from, insert: need.before }, { from: main.head, insert: blank + need.after }]);
		const at = main.head + need.before.length + blank.length;
		view.dispatch({ changes, selection: EditorSelection.cursor(at), userEvent: "input.room" });
		roomMadeLast.set(view, { doc: view.state.doc, back: changes.invert(doc), cursor: main.head, at });
	}
	return false;
}

/** Whether a drawn table or callout is what it was after a change, on lines of its own, and no line has come to stand right under it. */
function leftAlone({ startState: { doc }, newDoc, changes }: Transaction, { from, to }: { from: number; to: number }): boolean {
	const [start, end] = [changes.mapPos(from, 1), changes.mapPos(to, -1)];
	if (start > end || newDoc.sliceString(start, end) !== doc.sliceString(from, to)) return false;
	const [first, last] = [newDoc.lineAt(start), newDoc.lineAt(end)];
	const bare = (text: typeof doc, n: number) => n > text.lines || /^[\s>]*$/.test(text.line(n).text);
	return (first.from === start || doc.lineAt(from).from !== from) && last.to === end && (bare(newDoc, last.number + 1) || !bare(doc, doc.lineAt(to).number + 1));
}

/**
 * What deletes, moves or changes a line goes into the drawn table or callout beside the cursor, and does nothing to it:
 * it took the last letter of it, or made its last row something else, out of sight. Any change but one that has a place
 * of its own in the document is held to that, so that a command that is new cannot be forgotten here.
 */
export const boxNotNibbled = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged || tr.annotation(byTheBox) || !["delete", "input", "move"].some((event) => tr.isUserEvent(event)) || ["replace", "checkbox", "fix"].some((event) => tr.isUserEvent(`input.${event}`))) return tr;
	const box = besideTheCursor(tr.startState);
	return box && !leftAlone(tr, box) ? { effects: openBox.of(tr.startState.selection.main.head) } : tr;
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
		/** Whether what is chosen was found: it stays chosen where it is, also in what no box holds. */
		private found = false;
		/** Whether what is being drawn was undone or done again. */
		undone = false;
		/** What was chosen in a box before what was undone, to be chosen there again. */
		private again: { from: number; to: number } | null = null;
		/** The box that had the keyboard before the page was drawn. */
		private had: HTMLElement | null = null;
		/** Whether anything was chosen when that was last shown. */
		private shown = false;

		constructor(readonly view: EditorView) {
			view.contentDOM.addEventListener("focus", this.intoTheBox);
			view.dom.addEventListener("mousedown", this.below, true);
		}

		/** A click on the empty page under the table or the callout that ends the document goes there, not above it. */
		private below = (e: MouseEvent) => {
			const { view } = this;
			const { length } = view.state.doc;
			const last = e.button === 0 && !e.shiftKey && !view.state.facet(readOnlyModeFacet) ? boxAt(view.state, length, (_from, to) => to === length) : null;
			const card = last && [...view.dom.querySelectorAll<Card>(CARDS)].find((each) => each.__liveFrom?.() === last.from);
			if (!card || e.clientY <= card.getBoundingClientRect().bottom || (e.target instanceof Element && e.target.closest(".cm-panels"))) return;
			e.preventDefault();
			e.stopPropagation();
			view.focus();
			view.dispatch({ selection: EditorSelection.cursor(length), userEvent: "select.pointer" });
		};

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
		 * What was written in is there no more. What is typed next stands where it stood, in a paragraph of its own: not in
		 * the first line of a table or a callout that begins there, nor in the heading above. After an undo the keyboard is
		 * at what that changed by then.
		 */
		gone(at: number) {
			queueMicrotask(() => {
				const { view } = this;
				if (!view.dom.isConnected) return;
				const place = Math.min(at, view.state.doc.length);
				view.dispatch({ selection: EditorSelection.cursor(place), effects: blockGone.of(place) });
				if (onNothing()) view.focus();
			});
		}

		/**
		 * An undo changed the block that is written in: the keyboard goes to what it changed, into another cell too, and the
		 * one beside it where the cell itself was taken away again.
		 */
		goBack({ from, to }: { from: number; to: number }) {
			const { view } = this;
			if (!this.undone) return;
			// As the undo left it: the box that has the keyboard still puts it to its own place next.
			const [{ main }, { again }] = [view.state.selection, this];
			queueMicrotask(() => {
				if (!view.dom.isConnected || !(onNothing() || (view.dom.contains(document.activeElement) && from <= main.head && main.head <= to + 1))) return;
				// Of an empty row that is there again, the first cell.
				const head = Math.max(from, Math.min(main.head, to));
				const { from: begin, to: end, text } = view.state.doc.lineAt(head);
				const at = head === end && /^[\s>]*\|[\s|]*$/.test(text) ? begin + text.indexOf("|") + 1 : head;
				if (!focusLiveWidgetAt(view, again?.from ?? at, { to: again?.to ?? at })) view.focus();
			});
		}

		update({ state, startState, transactions, docChanged, selectionSet, changes }: ViewUpdate) {
			this.went = state === startState ? null : (wentTo.get(state) ?? null);
			this.showChosen(state);
			this.undone = transactions.some((tr) => tr.docChanged && (tr.annotation(byUndo) || tr.isUserEvent("undo") || tr.isUserEvent("redo")));
			this.again = null;
			for (const tr of transactions)
				for (const effect of tr.effects)
					if (effect.is(chosenAgain)) this.again = effect.value;
					else if (effect.is(openBox)) queueMicrotask(() => this.view.hasFocus && focusLiveWidgetAt(this.view, effect.value));
			// Also where the text had the keyboard already, as when one undoes there what was written in a cell.
			if (selectionSet) this.found = transactions.some((tr) => tr.isUserEvent("select.search"));
			if (docChanged || selectionSet) this.intoTheBox();
			const active = document.activeElement;
			this.had = docChanged && active instanceof HTMLElement && this.view.dom.contains(active) && active.closest(CARDS) ? active : null;
			if (this.undone) this.toWhatWasUndone(startState, state, changes);
		}

		/**
		 * The keyboard goes to what was undone, also from a cell or a callout that this was not in: the next letters went in
		 * there. What was undone at the very end of a block, and not in the text beside it, is in the block.
		 */
		private toWhatWasUndone(before: EditorState, now: EditorState, changes: ChangeSet) {
			const { view } = this;
			const { main, ranges } = now.selection;
			const { head } = main;
			const box = boxOver(now, head);
			let within = Boolean(box && box.from < head && head < box.to);
			if (box && !within)
				changes.iterChangedRanges((from, to, start, end) => {
					const was = boxAt(before, from, (first, last) => first <= from && to <= last);
					within ||= (start < box.to && end > box.from) || Boolean(was && from < was.to && to > was.from);
				});
			// The block that has the keyboard may be out of sight, and not drawn any more, where the page goes there too.
			const card = document.activeElement?.closest<Card>(CARDS);
			const from = card && view.dom.contains(card) ? card.__liveFrom?.() : undefined;
			const { again } = this;
			queueMicrotask(() => {
				if (!view.dom.isConnected) return;
				const into = () => within && focusLiveWidgetAt(view, again?.from ?? head, { to: again?.to ?? head });
				if (view.hasFocus) return void into();
				if (from === undefined || !(onNothing() || view.dom.contains(document.activeElement))) return;
				// In the block that has the keyboard, `goBack` sees to it.
				if ((within && changes.mapPos(from, 1) === box!.from) || into()) return;
				view.focus();
				view.dispatch({ selection: ranges.length > 1 ? now.selection : main, scrollIntoView: true, annotations: alongWithTheBox.of(true) });
			});
		}

		/** Those that were only now drawn. */
		docViewUpdate() {
			// A block that was moved past another one is taken out of the page and put in again: that takes the keyboard from it.
			if (this.had?.isConnected && onNothing()) this.had.focus({ preventScroll: true });
			this.had = null;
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
		private intoTheBox = () => {
			const { view, again } = this;
			queueMicrotask(() => {
				const { state } = view;
				const { from, to, head } = state.selection.main;
				if (this.found || !view.hasFocus || state.facet(readOnlyModeFacet) || state.selection.ranges.length > 1 || searchPanelOpen(state) || folded(state, from)) return;
				const box = boxAt(state, head, (start, end) => start < head && head < end);
				if (box && from >= box.from && to <= box.to) focusLiveWidgetAt(view, again?.from ?? from, { to: again?.to ?? to });
			});
		};

		destroy() {
			this.view.contentDOM.removeEventListener("focus", this.intoTheBox);
			this.view.dom.removeEventListener("mousedown", this.below, true);
		}
	},
);
