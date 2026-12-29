// The line at the top of a page, for a document that is shown another way: drawn, or as its source. A line has another
// height there, and a table, a picture or a callout is one block of many lines, so what is handed on is the line and how
// much of it is above the edge.
import type { BlockInfo, EditorView } from "@codemirror/view";
import type { Page } from "./bringInto";
import { linesDrawnAsOne } from "./cmFlow";
import type { monaco } from "./monaco";

/** The line, the part of it that is above the edge, and, where the page shows what stands above a drawn text, how far it is scrolled. */
export type PageTop = { topLine: number; into?: number; above?: number };

/** A line of which less than this is in sight is not the one at the top. */
const SLIVER = 4;

/** How far down in the drawn text each line of a block begins. A drawn block says it of its lines; one that does not has them all alike. */
function linesIn(view: EditorView, block: BlockInfo) {
	const { doc } = view.state;
	const first = doc.lineAt(block.from).number;
	// Text is one line, and in the reading view those that flow on from it. What is folded away has the first of its lines in sight.
	const text = !Array.isArray(block.type) && !block.widget;
	const many = text ? linesDrawnAsOne(view.state, first) : doc.lineAt(block.to).number - first + 1;
	const top = (nth: number): number => {
		if (nth <= 0) return block.top;
		if (nth >= many) return block.bottom;
		const drawn = view.coordsAtPos(doc.line(first + nth).from, 1);
		const at = drawn ? drawn.top - view.documentTop : block.top;
		// A line that flows on may begin where the one above it does.
		if (text && drawn) return Math.max(block.top, Math.min(at, block.bottom));
		return at > block.top + 1 ? Math.min(at, block.bottom) : block.top + (block.height * nth) / many;
	};
	/** The last line that begins above a height. */
	const above = (height: number) => {
		let [low, high] = [0, many - 1];
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (top(middle) <= height) low = middle;
			else high = middle - 1;
		}
		return low;
	};
	/** The first of the lines that begin where this one does, and where the next one begins. */
	const of = (nth: number) => {
		const at = top(nth);
		return { nth: nth && at > block.top ? above(at - 0.5) + 1 : 0, at, next: top(above(at + 0.5) + 1) };
	};
	return { first, many, top, above, of };
}

/** How far down in the drawn text a line begins: one that flows on from the line above begins somewhere in its paragraph. */
export function topOfLine(view: EditorView, line: number): number {
	const { doc } = view.state;
	const block = view.lineBlockAt(doc.line(Math.max(1, Math.min(line, doc.lines))).from);
	const lines = linesIn(view, block);
	return Array.isArray(block.type) || block.widget ? block.top : lines.top(Math.min(line - lines.first, lines.many - 1));
}

/**
 * Has the editor measure what is drawn now. It passes over what changes its height just after it was drawn, such as a
 * picture that comes at once, and it follows a scroll only once the browser has told it that it is in sight, which is
 * after the page was put where it was left.
 */
function measured(view: EditorView) {
	view.requestMeasure();
	view.lineBlockAtHeight(0);
}

/** What is at the top of the page in a document that is drawn. */
export function topOfText(page: HTMLElement, view: EditorView): PageTop {
	measured(view);
	const edge = page.getBoundingClientRect().top - view.documentTop;
	if (edge < 0) return { topLine: 1, above: page.scrollTop };
	const lines = linesIn(view, view.lineBlockAtHeight(edge + SLIVER));
	const { nth, at, next } = lines.of(lines.above(edge + SLIVER));
	return { topLine: lines.first + nth, into: next > at ? Math.max(0, edge - at) / (next - at) : 0 };
}

/** How far the page has to be scrolled to have that at its top. As far as it is known: what is not drawn yet has a guessed height. */
export function scrollToText(page: HTMLElement, view: EditorView, { topLine, into = 0, above }: PageTop): number {
	if (above !== undefined) return above;
	const { doc } = view.state;
	// Where the page was scrolled to is drawn first.
	measured(view);
	const line = Math.max(1, Math.min(topLine, doc.lines));
	const lines = linesIn(view, view.lineBlockAt(doc.line(line).from));
	const { at, next } = lines.of(Math.min(line - lines.first, lines.many - 1));
	return page.scrollTop + view.documentTop - page.getBoundingClientRect().top + at + (line - lines.first < lines.many ? into * (next - at) : 0);
}

type Source = Pick<monaco.editor.ICodeEditor, "getScrollTop" | "getVisibleRanges" | "getTopForLineNumber" | "getBottomForLineNumber">;
const lineInSource = (editor: Source, line: number) => {
	const at = editor.getTopForLineNumber(line);
	return { at, height: editor.getBottomForLineNumber(line) - at };
};

/** The same in the source. Nothing where none of it is in sight. */
export function topOfSource(editor: Source): PageTop | undefined {
	const [whole] = editor.getVisibleRanges();
	if (!whole) return undefined;
	const edge = editor.getScrollTop();
	let line = whole.startLineNumber;
	// The editor names only the lines that are whole in sight. The one above them can have most of itself there, and with every
	// look at the drawn page the source stood that much lower.
	if (line > 1) {
		const { at, height } = lineInSource(editor, line - 1);
		// What is folded away stands where the line does that it is folded into.
		if (at + height > edge + SLIVER) while (line > 1 && editor.getTopForLineNumber(line - 1) === at) line--;
	}
	const { at, height } = lineInSource(editor, line);
	return { topLine: line, into: Math.max(0, edge - at) / height };
}

export function scrollToSource(editor: Source & { getModel(): { getLineCount(): number } | null }, { topLine, into = 0 }: PageTop): number {
	const { at, height } = lineInSource(editor, Math.max(1, Math.min(topLine, editor.getModel()?.getLineCount() ?? 1)));
	return at + Math.min(1, into) * height;
}

/** A page that is to have a line at its top, and to show the cursor where it was in sight before: then the cursor counts, in the middle. */
export function withInSight(top: number, height: number, cursor: { top: number; bottom: number } | null | undefined): number {
	return !cursor || (cursor.top >= top && cursor.bottom <= top + height) ? top : (cursor.top + cursor.bottom - height) / 2;
}

/** The source's own page, as one that scrolls: the editor moves its text itself. */
export function pageOfSource(editor: monaco.editor.ICodeEditor, shown: () => boolean): Page {
	const box = editor.getContainerDomNode();
	return {
		get scrollTop() {
			return editor.getScrollTop();
		},
		set scrollTop(top) {
			editor.setScrollTop(top);
		},
		get scrollHeight() {
			return editor.getScrollHeight();
		},
		get clientHeight() {
			return editor.getLayoutInfo().height;
		},
		get isConnected() {
			return shown();
		},
		scrollTo: ({ top }) => editor.setScrollTop(top),
		// The editor keeps the wheel for itself.
		addEventListener: (type, told) => box.addEventListener(type, told, { passive: true, capture: true }),
		removeEventListener: (type, told) => box.removeEventListener(type, told, { capture: true }),
	};
}
