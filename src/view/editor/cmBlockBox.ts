// The room around a block the live editor draws (a table, a picture, a diagram, a callout), kept inside what the
// editor measures (ADR 0064). CodeMirror takes the height of a block from its element, and an element's margins are
// not part of that: each block set the text below it lower than the editor thought it was, the differences added up,
// and a click under a few tables put the cursor lines further down.
import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, WidgetType, type DecorationSet, type EditorView } from "@codemirror/view";

export const BLOCK_BOX = "cm-md-block";

/** A drawn block in an element that ends where its margins end. */
export class BlockBox extends WidgetType {
	constructor(readonly inner: WidgetType) {
		super();
	}
	private same(other: BlockBox) {
		return other.inner.constructor === this.inner.constructor;
	}
	eq(other: BlockBox): boolean {
		return this.inner === other.inner || (this.same(other) && this.inner.eq(other.inner));
	}
	toDOM(view: EditorView): HTMLElement {
		const box = document.createElement("div");
		box.className = BLOCK_BOX;
		// Here and not in the stylesheet: the measuring depends on it.
		box.style.display = "flow-root";
		box.appendChild(this.inner.toDOM(view));
		return box;
	}
	updateDOM(dom: HTMLElement, view: EditorView, from: this): boolean {
		return this.same(from) && this.inner.updateDOM(dom.firstElementChild as HTMLElement, view, from.inner);
	}
	get estimatedHeight(): number {
		return this.inner.estimatedHeight;
	}
	coordsAt(dom: HTMLElement, pos: number, side: number) {
		return this.inner.coordsAt(dom.firstElementChild as HTMLElement, pos, side);
	}
	ignoreEvent(event: Event): boolean {
		return this.inner.ignoreEvent(event);
	}
	destroy(dom: HTMLElement): void {
		this.inner.destroy(dom.firstElementChild as HTMLElement);
	}
}

const boxes = new WeakMap<Decoration, Decoration>();

function boxed(deco: Decoration, point: boolean): Decoration {
	const { widget, block } = deco.spec as { widget?: WidgetType; block?: boolean };
	if (!widget || !block) return deco;
	let box = boxes.get(deco);
	if (!box) boxes.set(deco, (box = (point ? Decoration.widget : Decoration.replace)({ ...deco.spec, widget: new BlockBox(widget) })));
	return box;
}

/** The same decorations, each block in its box. */
export function inBoxes(set: DecorationSet): DecorationSet {
	const out = new RangeSetBuilder<Decoration>();
	for (const at = set.iter(); at.value; at.next()) out.add(at.from, at.to, boxed(at.value, at.from === at.to));
	return out.finish();
}
