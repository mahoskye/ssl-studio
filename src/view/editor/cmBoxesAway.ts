// The box of a table's cell or of a callout, while its block is taken out of the page. CodeMirror draws what is in sight,
// and draws a block afresh when it stands elsewhere; it knows nothing of a box in it that is being written in.
import type { EditorState, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, type DecorationSet, type ViewUpdate, type WidgetType } from "@codemirror/view";
import { whereBlocksWent } from "../../shared/blocksWent";
import { BlockBox } from "./cmBlockBox";
import { fromOutside } from "./cmBoxState";
import { focusLiveWidgetAt, onceGone, type CalloutWidgetHost, type TableWidgetHost } from "./cmLiveShared";
import { CARDS } from "./liveBridge";

/** A drawn table or callout. */
export interface BoxWidget extends WidgetType {
	readonly from: number;
	readonly to: number;
	/** Where the same one stood before the last change; `null` for a new one, and `undefined` where nothing changed yet. */
	cameFrom: number | null | undefined;
}
type Kind = WidgetType["constructor"];
type Card = TableWidgetHost | CalloutWidgetHost;
/** Where a block stands after a change, `null` when it is gone or shown as text, and the place in the text it left. */
type Went = { to: number | null; leftAt: number };

const innerOf = (widget: WidgetType | undefined) => (widget instanceof BlockBox ? widget.inner : widget);
const isBox = (widget: WidgetType | undefined): widget is BoxWidget => Boolean(widget && "cameFrom" in widget);

function boxesIn(set: DecorationSet): BoxWidget[] {
	const found: BoxWidget[] = [];
	for (const at = set.iter(); at.value; at.next()) if (isBox(at.value.spec.widget)) found.push(at.value.spec.widget);
	return found;
}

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
		for (const each of free.values()) each.cameFrom = null;
		const pair = (was: BoxWidget, now: BoxWidget) => {
			now.cameFrom = was.from;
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
			).forEach((to, i) => to !== null && pair(changed[i]!, rest[to]!));
		byKind.set(kind, went);
	}
	wentTo.set(tr.state, byKind);
}

/** Whether what was drawn for the block at `from` is drawn on for `now`: they are the same one. */
export const goesOnIn = (now: BoxWidget, from: number): boolean => now.cameFrom === undefined || now.cameFrom === from;

/** Gives the keyboard back to what has it now, with what is chosen there: an element that is moved loses both. */
function keyboardBack(card: Card): (() => void) | null {
	const has = document.activeElement;
	if (!(has instanceof HTMLElement) || !card.contains(has)) return null;
	const box = has instanceof HTMLTextAreaElement || has instanceof HTMLInputElement ? has : null;
	const chosen = [box?.selectionStart ?? 0, box?.selectionEnd ?? 0] as const;
	return () => {
		if (!has.isConnected) return;
		has.focus({ preventScroll: true });
		box?.setSelectionRange(...chosen);
	};
}
const onNothing = () => !document.activeElement || document.activeElement === document.body;

/**
 * Keeps the box that is written in as the page is scrolled away from it: its table or callout stays with the keyboard,
 * out of sight, and is drawn again as the page comes back. A letter brings the page back to it. When the block itself is
 * gone from the document, the cursor goes to where it stood.
 */
export const boxesAway = ViewPlugin.fromClass(
	class {
		private away: { card: Card; kind: Kind; holder: HTMLElement } | null = null;
		/** Where the blocks went with the change that is being drawn, or null when nothing changes but what is in sight. */
		private went: Map<Kind, Map<number, Went>> | null = null;

		constructor(readonly view: EditorView) {
			view.dom.addEventListener("keydown", this.press, true);
			view.dom.addEventListener("focusout", this.left);
		}

		/** The card of a block of this kind is about to be taken out of the page. */
		leaves(card: Card, kind: Kind) {
			const back = keyboardBack(card);
			if (!back) return;
			const from = card.__liveFrom!();
			const held = card.__liveHeld?.() ?? null;
			const { to, leftAt } = this.wentFrom(kind, from);
			// Until then the page is in the middle of being drawn.
			queueMicrotask(() => {
				if (!this.view.dom.isConnected || card.isConnected || !onNothing()) return;
				const now = to === null ? null : this.drawnAt(kind, to);
				if (!now) return this.toText(leftAt);
				// It is in sight, and was drawn afresh.
				if ([...this.view.dom.querySelectorAll<Card>(CARDS)].some((each) => each.__liveFrom?.() === now.from)) return void focusLiveWidgetAt(this.view, now.from, { held });
				const holder = document.createElement("div");
				holder.className = "cm-box-away";
				holder.append(card);
				this.view.dom.append(holder);
				this.away = { card, kind, holder };
				if (now.from !== from) now.updateDOM(card, this.view, now);
				back();
			});
		}

		/** The card that is kept, when it is that of the block to be drawn: it goes into the page again. */
		returns(widget: BoxWidget): HTMLElement | null {
			const { away } = this;
			if (!away || away.kind !== widget.constructor || away.card.__liveFrom!() !== widget.from) return null;
			this.away = null;
			const back = keyboardBack(away.card);
			queueMicrotask(() => {
				away.holder.remove();
				if (onNothing()) back?.();
			});
			return away.card;
		}

		update(update: ViewUpdate) {
			this.went = update.state === update.startState ? null : (wentTo.get(update.state) ?? null);
			const { away } = this;
			if (!away || !this.went) return;
			const { to, leftAt } = this.wentFrom(away.kind, away.card.__liveFrom!());
			const now = to === null ? null : this.drawnAt(away.kind, to);
			if (!now) {
				this.away = null;
				queueMicrotask(() => {
					away.holder.remove();
					if (onNothing()) this.toText(leftAt);
				});
				return;
			}
			now.updateDOM(away.card, this.view, now);
			// What is done in it by a shortcut, as a paste, is to be seen. A step of undo brings the page to itself.
			if (update.docChanged && !update.transactions.some((tr) => tr.scrollIntoView || tr.annotation(fromOutside))) queueMicrotask(() => this.comeBack());
		}

		private wentFrom = (kind: Kind, from: number): Went => (this.went ? (this.went.get(kind)?.get(from) ?? { to: null, leftAt: from }) : { to: from, leftAt: from });

		/** Brings the page to the box that is kept: it is drawn there at once, with the keyboard in it. */
		private comeBack() {
			if (!this.away || !this.view.dom.isConnected) return;
			const back = keyboardBack(this.away.card);
			this.view.dispatch({ effects: EditorView.scrollIntoView(this.away.card.__liveFrom!(), { y: "center" }) });
			back?.();
		}

		/** What is typed next stands where the block stood. */
		private toText(at: number) {
			this.view.focus();
			this.view.dispatch({ selection: { anchor: Math.min(at, this.view.state.doc.length) } });
		}

		private drawnAt(kind: Kind, from: number): BoxWidget | null {
			let found: BoxWidget | null = null;
			for (const set of this.view.state.facet(EditorView.decorations)) {
				if (typeof set === "function") continue;
				set.between(from, from, (start, _end, { spec }) => {
					const widget = innerOf(spec.widget);
					if (start === from && isBox(widget) && widget.constructor === kind) found = widget;
				});
			}
			return found;
		}

		private press = (e: KeyboardEvent) => {
			if (!this.away || !(e.target instanceof HTMLElement) || !this.away.card.contains(e.target)) return;
			if (/^(?:Control|Shift|Alt|AltGraph|Meta|CapsLock)$/.test(e.key) || ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() !== "f")) return;
			this.comeBack();
		};

		/** The keyboard has gone elsewhere for good: there is nothing more to keep. */
		private left = (e: FocusEvent) => {
			const { away } = this;
			if (!away || !(e.target instanceof HTMLElement) || !away.card.contains(e.target)) return;
			onceGone(away.card, () => {
				if (this.away !== away) return;
				this.away = null;
				away.holder.remove();
			});
		};

		destroy() {
			this.view.dom.removeEventListener("keydown", this.press, true);
			this.view.dom.removeEventListener("focusout", this.left);
			this.away?.holder.remove();
		}
	},
);
