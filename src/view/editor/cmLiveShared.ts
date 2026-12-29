// Shared CodeMirror 6 facets, effects, inline HTML renderer, widget focus helper,
// and inline-formatting helpers used across cmLivePlugin.ts, cmLiveTable.ts,
// cmLiveCallout.ts, cmKeymap.ts, and MarkdownLiveEditor.tsx.
import { keptDrawnField, roomMade } from "./cmBoxState";
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import { Annotation, Facet, StateEffect, StateField, type EditorState, type Text, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import DOMPurify from "dompurify";
import { linkWritten } from "../../shared/docLinks";
import { linesWithoutTasks } from "../../shared/markdownBlocks";
import { insertLinkEdit, toggleCheckboxLines, type UndoChange } from "../../shared/markdownEdit";
import { toggleMarks } from "../../shared/markdownMarks";
import { cursorsAfter, textChanges } from "../../shared/textChanges";
import type { TableCellRange } from "../../shared/markdownTables";
import { placeInSource } from "../../shared/markdownText";
import { docByName } from "../../shared/namedLinks";
import { dirName, relativePath } from "../../shared/paths";
import type { DocFile } from "../../shared/protocol";
import { docs } from "../project";
import { canonical, state as appState } from "../state";
import { documentMarkdown, finishMarkdown, type NameResolver, type TicketRef } from "./markdownHtml";

export type HoverTarget =
	| { kind: "href"; href: string; anchor: HTMLElement }
	| { kind: "wiki"; inner: string; anchor: HTMLElement }
	| { kind: "ticket"; key: string; anchor: HTMLElement }
	| { kind: "file"; path: string; line?: number; ticket?: string; anchor: HTMLElement };

export type ImageLightboxInfo = {
	src: string;
	alt: string;
	filePath?: string;
};

export type MermaidLightboxInfo = {
	svg: string;
	code: string;
};

export type LiveCallbacks = {
	filePath: () => string;
	onFollowLink: (href: string) => void;
	onFollowWiki: (inner: string) => void;
	onFollowTicket: (key: string) => void;
	onTagClick: (tag: string) => void;
	onHoverLink: (target: HoverTarget) => void;
	onHoverLeave: () => void;
	onCopyCode: (code: string) => void;
	onCopyCodeForDesigner?: (code: string) => Promise<void>;
	onOpenCodeScratch?: (code: string, lang: string) => Promise<void>;
	onSaveCodeSnippet?: (code: string, lang: string) => Promise<void>;
	onFormatCode?: (openLine: number) => Promise<"changed" | "unchanged" | "error">;
	onToggleCheckbox: (bracketPos: number) => void;
	onOpenImageLightbox: (info: ImageLightboxInfo) => void;
	onOpenMermaidLightbox?: (info: MermaidLightboxInfo) => void;
	onResizeImage: (from: number, to: number, width: number | null) => void;
	isYamlEditorOpen?: () => boolean;
};

export const liveCallbacksFacet = Facet.define<LiveCallbacks, LiveCallbacks | null>({
	combine: (values) => values[0] ?? null,
});

/** Optional fallback undo/redo backed by Monaco's model so Undo persists across Live <-> Read <-> Source switches. */
export type HistoryFallback = { undo(): boolean; redo(): boolean };

export const historyFallbackFacet = Facet.define<HistoryFallback, HistoryFallback | null>({
	combine: (values) => values[0] ?? null,
});

/** True when the unified CM6 view is in Read mode (never reveals raw Markdown syntax). */
export const readOnlyModeFacet = Facet.define<boolean, boolean>({
	combine: (values) => values.some(Boolean),
});

/** Effect dispatched whenever workspace `docs()` or broken-link status changes. */
export const refreshLiveEffect = StateEffect.define<number>();
/** Effect explicitly dropping a single table, callout, mermaid, or details block into raw Markdown mode. */
export const setRawEditBlockEffect = StateEffect.define<{ from: number; to: number } | null>();

/**
 * Tracks a block range `[from, to]` that the user explicitly opted to edit as raw Markdown
 * (via the `Raw` button on a Table or Callout). Automatically clears once the selection leaves it.
 */
export const rawEditBlockField = StateField.define<{ from: number; to: number } | null>({
	create: () => null,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(setRawEditBlockEffect)) return e.value;
		if (!value) return null;
		const mapped = {
			from: tr.changes.mapPos(value.from, -1),
			to: tr.changes.mapPos(value.to, 1),
		};
		if (tr.selection) {
			const touches = tr.state.selection.ranges.some((r) => r.from <= mapped.to && r.to >= mapped.from);
			if (!touches) return null;
		}
		return mapped;
	},
});

/** What the keyboard was on in a drawn table or callout: the box, all it held and what was chosen in it, or cells marked. */
export type BoxHeld =
	| { on: "cell"; row: number; col: number; value: string; from: number; to: number }
	| { on: "cells"; range: TableCellRange | null }
	| { on: "title" | "body"; value: string; from: number; to: number };

/** What a drawn table and a callout both tell of the box in use. */
type BoxOwner = {
	/** Where it begins in the document. */
	__liveFrom?: () => number;
	/** Where in the document the words stand that are chosen in it, or its caret when none are. */
	__liveChosen?: () => { from: number; to: number } | null;
	/** Where a place in its text stands on the page, counted from where it begins. */
	__livePlace?: (at: number) => DOMRect | null;
	/** What it holds, for `held` to open it again just as it was. */
	__liveHeld?: () => BoxHeld | null;
};

export type TableWidgetHost = HTMLDivElement & BoxOwner & {
	__liveTableFocus?: (pos: number, opts?: { select?: boolean; to?: number; held?: BoxHeld | null }) => boolean;
	/** Marks all its cells. False when they were marked already. */
	__liveMarkAll?: () => boolean;
	/** Copies the cells that are marked. False when none is. */
	__liveCopy?: () => boolean;
	/** Copies the cells that are marked and empties them. False when none is, or nothing may be written. */
	__liveCut?: () => boolean;
	/** Pastes onto them, from the first one on. */
	__livePaste?: () => boolean;
	/** Does what a command for tables does, at the open cell or the marked ones. False when that changed nothing. */
	__liveTable?: (step: string, on?: TableCellRange) => boolean;
};

/** What of the state decides whether a table or a callout is drawn, beside the document, the selection and the search. */
export const blocksShownSig = (state: EditorState): string => {
	const raw = state.field(rawEditBlockField, false);
	return `${raw ? `${raw.from}-${raw.to}` : ""}:${state.field(keptDrawnField, false)?.join() ?? ""}`;
};

/** Stable fingerprint of active CM6 search state so block, inline, and code-highlight plugins stay synced. */
export function searchStateSig(state: EditorState): string {
	try {
		if (!searchPanelOpen(state)) return "";
		const q = getSearchQuery(state);
		return `1:${q.caseSensitive ? 1 : 0}:${q.regexp ? 1 : 0}:${q.wholeWord ? 1 : 0}:${q.search}`;
	} catch {
		return "";
	}
}

export type CalloutWidgetHost = HTMLDivElement & BoxOwner & {
	__liveCalloutFocus?: (pos: number, opts?: { suppressEnter?: boolean; to?: number; held?: BoxHeld | null }) => boolean;
};

/**
 * Where a place in a drawn table or callout stands on the page, for CodeMirror to go to. It took the whole block for one
 * place: a step of undo in a long one showed its end, and what was written in was out of sight. Before it, at its first
 * place, the block is one unless it is written in.
 */
export function placeInCard(dom: HTMLElement, at: number, length: number): DOMRect | null {
	if (!dom.contains(document.activeElement)) {
		if (at <= 0) return null;
		// Right behind it the cursor of the text stands under it, where what is written next will be.
		const all = dom.getBoundingClientRect();
		if (at >= length) return new DOMRect(all.left, all.bottom + 4, 0, 20);
	}
	return (dom as BoxOwner & HTMLElement).__livePlace?.(at) ?? null;
}

const AS_IN_THE_BOX = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;
/** Where the line of a place in a box of several lines stands on the page. No browser tells: the text is set once more. */
export function lineInBox(box: HTMLTextAreaElement, at: number): DOMRect {
	const [own, all] = [getComputedStyle(box), box.getBoundingClientRect()];
	const [copy, mark] = [document.createElement("div"), document.createElement("span")];
	for (const name of AS_IN_THE_BOX) copy.style[name] = own[name];
	Object.assign(copy.style, { position: "absolute", top: "0", left: "0", visibility: "hidden", boxSizing: "border-box", width: `${box.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word" });
	copy.append(box.value.slice(0, at));
	mark.textContent = "|";
	copy.append(mark);
	document.body.append(copy);
	const [top, height] = [mark.offsetTop, mark.offsetHeight];
	copy.remove();
	return new DOMRect(all.left, all.top + box.clientTop + top - box.scrollTop, all.width, height);
}

type OnThePage = { top: number; bottom: number };
/** Whether a place is in sight on a page that scrolls. */
export function inSight(page: Element, place: OnThePage): boolean {
	const { top, bottom, height } = page.getBoundingClientRect();
	return height > 0 && place.top >= top && place.bottom <= bottom;
}
/** Scrolls the page until a place that is out of sight is in its middle. */
export function intoSight(page: Element, place: OnThePage | null | undefined) {
	if (!place || inSight(page, place)) return;
	const { top, bottom } = page.getBoundingClientRect();
	page.scrollTop += (place.top + place.bottom - top - bottom) / 2;
}

/**
 * Brings the box that is written in into sight: the whole block where the page holds it, and else the line of the place.
 * Of one that is higher than the page its nearest edge was shown: words that were found were not to be seen, and those
 * that were went elsewhere on the page.
 */
export function showBox(card: BoxOwner & HTMLElement, at: number) {
	const page = card.closest(".cm-md-host");
	if (page && isHigher(card, page)) intoSight(page, card.__livePlace?.(at));
	else card.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function isHigher(block: Element, page: Element): boolean {
	const { height } = page.getBoundingClientRect();
	return height > 0 && block.getBoundingClientRect().height > height;
}

/**
 * Gives a box the keyboard, with its caret where it is. Left to itself the browser goes to where the caret was before,
 * which in a new box is behind its last word: a click into a long callout showed the callout's end. `y` is where the
 * line was pressed on: drawn, the lines are higher than they are written, and it stays under the pointer.
 */
export function focusBox(box: HTMLTextAreaElement, y: number | null = null) {
	const page = box.closest(".cm-md-host");
	box.focus({ preventScroll: true });
	if (!page || (y === null && !isHigher(box, page))) return box.scrollIntoView({ block: "nearest", inline: "nearest" });
	const line = lineInBox(box, box.selectionStart);
	const off = y === null ? 0 : (line.top + line.bottom) / 2 - y;
	if (Math.abs(off) > line.height) page.scrollTop += off;
	else intoSight(page, line);
}

/** The row that a line is drawn as, in a table: for the editor the whole table is one block. Null for its names, and outside of one. */
export function tableRowAt(view: Pick<EditorView, "state" | "contentDOM" | "lineBlockAt" | "posAtDOM">, line: number): HTMLElement | null {
	const { doc } = view.state;
	if (line > doc.lines) return null;
	const block = view.lineBlockAt(doc.line(line).from);
	const under = line - doc.lineAt(block.from).number;
	// Its second line is the one of dashes.
	if (under < 2) return null;
	const table = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-md-table-card")].find((each) => {
		const at = view.posAtDOM(each);
		return at >= block.from && at <= block.to;
	});
	return table?.querySelector(`[data-row="${under - 1}"]`)?.closest("tr") ?? null;
}

/**
 * If document offset `pos` falls inside a rendered interactive Table or Callout widget in `view`,
 * opens and focuses that exact table cell or callout title/body editor in place. With `to`, what stands from `pos`
 * to there is chosen in it, or the caret is at `pos` when the box does not hold all of it. With `held`, the box is
 * opened just as it was then, also with what the document does not keep: an empty line at a callout's end.
 */
export function focusLiveWidgetAt(view: EditorView, pos: number, opts?: { select?: boolean; suppressEnter?: boolean; to?: number; held?: BoxHeld | null }): boolean {
	if (view.state.facet(readOnlyModeFacet)) return false;
	const tables = view.dom.querySelectorAll<TableWidgetHost>(".cm-md-table-card");
	for (const el of tables) {
		if (el.__liveTableFocus?.(pos, opts)) return true;
	}
	const callouts = view.dom.querySelectorAll<CalloutWidgetHost>(".cm-md-callout");
	for (const el of callouts) {
		if (el.__liveCalloutFocus?.(pos, opts)) return true;
	}
	return false;
}

/**
 * The place in the Markdown of a cell or of a callout's text that a click on what it is drawn as is for: the box opened
 * with its cursor at the end, and a word in the middle took a second click. Null when it is on nothing that is written.
 */
export function placeClicked(drawn: HTMLElement, e: MouseEvent, source: string, inline = false): number | null {
	const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
	if (!caret || !drawn.contains(caret.startContainer)) return null;
	const walk = document.createTreeWalker(drawn, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
	let [shown, at]: [string, number | null] = ["", null];
	for (let node = walk.nextNode(); node; node = walk.nextNode()) {
		// The last word of a line and the first one of the next are not one.
		if (node instanceof Element) shown += /^(?:STRONG|EM|A|CODE|DEL|MARK|SPAN|SUB|SUP|U|KBD)$/.test(node.tagName) ? "" : "\n";
		else if (!node.parentElement?.closest("button, svg")) {
			if (node === caret.startContainer) at = shown.length + caret.startOffset;
			shown += node.nodeValue ?? "";
		}
	}
	return at === null ? null : placeInSource(source, shown, at, inline);
}

/** The box that a press opened, and the place in it which that press was for. */
let pressed: { box: HTMLTextAreaElement; at: number } | null = null;
export function openedByPress(box: HTMLTextAreaElement | null, at: number | null, press: MouseEvent) {
	pressed = box && at !== null ? { box, at } : null;
	if (!box || at === null) return;
	const under = (e: MouseEvent) => {
		const place = document.caretPositionFromPoint?.(e.clientX, e.clientY);
		return place?.offsetNode === box ? place.offset : null;
	};
	// Drawn along, the press chooses the words from there on, as in the text. The box may have other words under the
	// pointer than were drawn, so what counts is how far it went: a hand that is not quite still chooses nothing.
	const along = (e: MouseEvent) => {
		const [from, now] = [under(press), under(e)];
		if (!(e.buttons & 1) || from === null || now === null) return;
		const to = Math.max(0, Math.min(box.value.length, at + now - from));
		box.setSelectionRange(Math.min(at, to), Math.max(at, to), to < at ? "backward" : "forward");
	};
	document.addEventListener("mousemove", along);
	document.addEventListener("mouseup", () => document.removeEventListener("mousemove", along), { once: true, capture: true });
}

/**
 * The second press of a double-click, on a box that the first one opened: it chooses the word that was pressed, and a
 * third press the line. The marks came in with the box, so another word stands under the pointer by then.
 */
export function pressedAgain(box: HTMLTextAreaElement, e: MouseEvent) {
	e.stopPropagation();
	if (e.detail < 2) pressed = null;
	if (pressed?.box !== box) return;
	const [{ value }, { at }] = [box, pressed];
	const word = [...value.matchAll(e.detail === 2 ? /[\p{L}\p{N}_]+/gu : /[^\n]+/g)].find(({ index, 0: { length } }) => at >= index && at <= index + length);
	if (!word) return;
	e.preventDefault();
	box.setSelectionRange(word.index, word.index + word[0].length);
}

/** Said when the text under an open box is not the one it was opened for, so that nothing is written over another one. */
export const NOT_WRITTEN = "What was typed last is not in the document: the text there was changed at the same moment. Click it again.";

/**
 * Gives an open box the text it has after a change that was not made in it. Its cursor goes to where the text's cursor
 * is, as an undo puts it; it was at the end of the box after every change. What is chosen stays so while others write.
 */
export function boxSays(box: HTMLTextAreaElement | HTMLInputElement, says: string, cursor: number | null, outside: boolean) {
	const [chosen] = cursorsAfter([{ anchor: box.selectionStart ?? 0, head: box.selectionEnd ?? 0 }], textChanges(box.value, says), box.value);
	box.value = says;
	if (cursor === null || (outside && chosen!.anchor !== chosen!.head)) box.setSelectionRange(chosen!.anchor, chosen!.head);
	else box.setSelectionRange(cursor, cursor);
}

/** Menus and dialogs borrow the keyboard: what had it has it again as they close. */
const BORROWS = "[role=menubar], [role=menu], [role=dialog]";
/** True when the keyboard goes to one of those: what it leaves is not done with. */
export const onlyBorrowed = (next: EventTarget | null): boolean => next instanceof HTMLElement && Boolean(next.closest(BORROWS));
/**
 * Runs `gone` once the keyboard has left a drawn table or callout for good. The box stays open under a menu or a dialog:
 * put away, it could not have the keyboard back, and what was typed next stood where the cursor of the text was.
 */
export function onceGone(root: HTMLElement, gone: () => void) {
	requestAnimationFrame(() => {
		const has = document.activeElement;
		if (has && root.contains(has)) return;
		if (has?.closest(BORROWS)) document.addEventListener("focusin", () => onceGone(root, gone), { once: true });
		else gone();
	});
}

/** Says of a change that it was typed or deleted in the box of a table's cell or of a callout, and where in it. */
export const typedInBox = Annotation.define<UndoChange>();

/**
 * Watches a box for letters typed and deleted, which undo takes back several at a time. What comes back is asked as the
 * box is written into the document, and tells what was done in it since it was last written: a blank at a cell's end is
 * written with the letter after it. Null when it was something else, as a paste.
 */
export function watchTyping(box: HTMLTextAreaElement | HTMLInputElement): (e: Event) => UndoChange | null {
	let written = box.value;
	let seen = box.value;
	// The longest wait for a letter since it was last written. A blank at a cell's end is not written, and the time ran on.
	let [last, waited] = [0, 0];
	// What was put into it by the app itself is no typing.
	box.addEventListener("beforeinput", () => {
		if (box.value !== seen) written = seen = box.value;
	});
	box.addEventListener("input", () => {
		const now = performance.now();
		[seen, waited, last] = [box.value, Math.max(waited, now - last), now];
	}, true);
	return (e) => {
		const [before, wait] = [written, waited];
		const { value } = box;
		written = seen = value;
		waited = 0;
		const type = (e as InputEvent).inputType ?? "";
		const kind = type === "insertText" || type === "insertCompositionText" ? "type" : type === "deleteContentBackward" ? "del" : null;
		const at = box.selectionEnd ?? value.length;
		const to = before.length - (value.length - at);
		if (!kind || to < 0) return null;
		let from = 0;
		while (from < Math.min(at, to) && before[from] === value[from]) from++;
		return { kind, box, from, to, at, waited: wait, composing: type === "insertCompositionText" };
	};
}

/** What a transaction does, as undo has to know it. */
export function undoChangeOf(tr: Transaction): UndoChange {
	const boxed = tr.annotation(typedInBox);
	const changed: UndoChange[] = [];
	let typed: Text | null = null;
	const kind = tr.isUserEvent("input.type") ? "type" : tr.isUserEvent("delete.backward") ? "del" : "other";
	// The first letter beside a table has empty lines around it. The next one goes on behind it, not behind them.
	const { main } = tr.startState.selection;
	if (kind === "type" && tr.annotation(roomMade)) return { kind, from: main.from, to: main.to, at: tr.newSelection.main.head };
	let same = true;
	tr.changes.iterChanges((from, to, _from, at, inserted) => {
		same &&= !changed.length || inserted.eq(typed!);
		typed = inserted;
		changed.push({ kind, from, to, at, composing: tr.isUserEvent("input.type.compose") });
	});
	// Several cursors write and delete the same. Changes that are not alike are something else.
	if (!changed.length || !same || (boxed && changed.length > 1)) return { kind: "other", from: -1, to: -1, at: -1 };
	return boxed ?? { ...changed.at(-1)!, ...(changed.length > 1 && { cursors: changed.length }) };
}

/**
 * Applies standard Markdown inline formatting shortcuts (`Ctrl+B`, `Ctrl+I`, `Ctrl+K`,
 * `Ctrl+L`, `Ctrl+Shift+X`, `Ctrl+Alt+H`) directly inside a table cell or
 * callout body `<textarea>`, firing an `input` event so changes commit immediately.
 */
export function applyMarkdownFormatToTextarea(el: HTMLTextAreaElement, actionId: string): boolean {
	const val = el.value;
	const start = el.selectionStart ?? 0;
	const end = el.selectionEnd ?? start;
	const markers: Record<string, string> = {
		"md-bold": "**",
		"md-italic": "*",
		"md-strike": "~~",
		"md-code": "`",
		"md-highlight": "==",
	};

	if (actionId in markers) {
		const { edits, chosen } = toggleMarks(val, [{ from: start, to: end }], markers[actionId]!);
		for (const { from, to, insert } of edits.toReversed()) el.setRangeText(insert, from, to);
		el.setSelectionRange(chosen[0]!.from, chosen[0]!.to);
		if (edits.length) el.dispatchEvent(new Event("input", { bubbles: true }));
		return true;
	}
	if (actionId === "md-link") {
		const res = insertLinkEdit(val, start, end);
		el.setRangeText(res.insert, res.changeFrom, res.changeTo, "select");
		el.setSelectionRange(res.selFrom, res.selTo);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		return true;
	}
	if (actionId === "md-checkbox" && el.classList.contains("cm-callout-body-input")) {
		const lineStart = start === 0 ? 0 : val.lastIndexOf("\n", start - 1) + 1;
		const lineEndRaw = val.indexOf("\n", end);
		const lineEnd = lineEndRaw < 0 ? val.length : lineEndRaw;
		const chunk = val.slice(lineStart, lineEnd);
		const without = linesWithoutTasks(val);
		const first = val.slice(0, lineStart).split("\n").length;
		const nextChunk = toggleCheckboxLines(chunk.split("\n"), (at) => without(first + at)).join("\n");
		const delta = nextChunk.length - chunk.length;
		el.setRangeText(nextChunk, lineStart, lineEnd, "end");
		if (start === end) el.setSelectionRange(Math.max(lineStart, start + delta), Math.max(lineStart, start + delta));
		el.dispatchEvent(new Event("input", { bubbles: true }));
		return true;
	}
	return false;
}

/**
 * Tags a document's own HTML may not bring into the window when its Markdown is rendered in a callout, a table
 * cell, a `<details>` block, an embedded note or a hover card. DOMPurify's defaults stop script and let these
 * through: a `<style>` in a callout restyled the whole app (a document outlined the status bar in red), and a
 * `<form>` with its button stood in a table cell. Kept out: what styles or re-points the window, what takes
 * input or sends it, what loads another document, what opens over the page or links from an image, and drawings
 * (`<svg>`, `<math>`), which bring links and styles of their own. A picture is an `<img>`, which stays. An
 * `<input>` is not listed because a task list's checkbox is one: renderedKeepsElement decides it.
 */
const RENDERED_FORBID_TAGS = [
	"style", "link", "meta", "base",
	"form", "button", "select", "option", "optgroup", "datalist", "textarea",
	"script", "iframe", "frame", "frameset", "object", "embed",
	"dialog", "area", "map", "canvas", "marquee", "blink", "template", "slot",
	"noscript", "noembed", "noframes", "xmp", "plaintext",
	"animate", "set", "animatetransform", "animatemotion", "animatecolor", "discard", "mpath",
	"feimage", "cursor", "color-profile", "font-face-uri",
	"svg", "math",
];

/**
 * Attributes that send, fetch outside CSS (like legacy HTML `background="..."` on tables), or open something over
 * the page, on the elements that are left; and `autoplay`, with which a `<video>` or an `<audio>` that names an
 * address began to play it as soon as the document was read. Its `controls` stay: what the document shows can still
 * be started by the reader.
 */
const RENDERED_FORBID_ATTR = [
	"action", "formaction", "ping", "usemap", "ismap",
	"background", "srcset", "imagesrcset", "dynsrc", "lowsrc", "srcdoc",
	"popover", "popovertarget", "popovertargetaction", "command", "commandfor", "autoplay",
];

export const RENDERED_PURIFY_CONFIG = { FORBID_TAGS: RENDERED_FORBID_TAGS, FORBID_ATTR: RENDERED_FORBID_ATTR };

/**
 * A piece of a `style` attribute as the browser reads the names in it: line ends made one, each escape replaced by
 * the character it stands for (`u\72l(`, `\75 rl(` and `\URL(` are all `url(`), and lower case. A CR after an
 * escape's digits is the one space the escape takes with it, as it is after the browser has made line ends one.
 * Comments are intentionally NOT stripped here so unclosed or quote-wrapped `/*` tokens can never hide a trailing fetcher.
 */
export function cssRead(text: string): string {
	return text
		.replace(/\r\n?|\f/g, "\n")
		.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|([\s\S]))/g, (_all, hex: string | undefined, char: string | undefined) => {
			if (hex === undefined) return char ?? "";
			const code = Number.parseInt(hex, 16);
			return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
		})
		.toLowerCase();
}

/**
 * Strips real CSS `/* ... *\/` comments while respecting quoted strings (`"..."` / `'...'`).
 * Any unclosed `/*` outside quotes is flagged via `unclosed: true` and its tail is preserved (never silently deleted).
 */
function stripCssCommentsQuoteAware(text: string): { text: string; unclosed: boolean } {
	let out = "";
	let quote = "";
	let unclosed = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote) {
			out += ch;
			if (ch === "\\" && i + 1 < text.length) {
				out += text[++i]!;
			} else if (ch === quote || ch === "\n") {
				quote = "";
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			out += ch;
			continue;
		}
		if (ch === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			if (end < 0) {
				unclosed = true;
				out += text.slice(i);
				break;
			}
			i = end + 1;
			continue;
		}
		out += ch;
	}
	return { text: out, unclosed };
}

const LOCAL_SVG_FRAGMENT_RE = /^#[a-z0-9_.:-]+$/i;

function decodedCssHasExternalFetch(read: string, allowLocalFragmentUrl: boolean): boolean {
	if (read.includes("image-set(") || read.includes("image(") || read.includes("src(") || read.includes("@import")) {
		return true;
	}
	let pos = 0;
	while (pos < read.length) {
		const idx = read.indexOf("url(", pos);
		if (idx < 0) return false;
		if (!allowLocalFragmentUrl) return true;
		let j = idx + 4;
		let quote = "";
		let closed = -1;
		while (j < read.length) {
			const ch = read[j]!;
			if (quote) {
				if (ch === "\\" && j + 1 < read.length) {
					j += 2;
					continue;
				}
				if (ch === quote) quote = "";
			} else if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === ")") {
				closed = j;
				break;
			}
			j++;
		}
		if (closed < 0) return true;
		let arg = read.slice(idx + 4, closed).trim();
		if (arg.length >= 2 && ((arg[0] === '"' && arg.at(-1) === '"') || (arg[0] === "'" && arg.at(-1) === "'"))) {
			arg = arg.slice(1, -1).trim();
		}
		if (!LOCAL_SVG_FRAGMENT_RE.test(arg)) return true;
		pos = closed + 1;
	}
	return false;
}

/**
 * True when a CSS fragment contains any external resource fetcher (`url()`, `src()`, `image-set()`, `image()`, `@import`).
 * Checks both raw escape-decoded text (so `'/*'` inside strings or unclosed comments can never hide a trailing fetch)
 * and quote-aware comment-stripped text (so comments between tokens can never smuggle a fetch either).
 */
export function cssHasExternalFetch(text: string, allowLocalFragmentUrl = false): boolean {
	if (decodedCssHasExternalFetch(cssRead(text), allowLocalFragmentUrl)) return true;
	const { text: stripped } = stripCssCommentsQuoteAware(text);
	if (stripped !== text && decodedCssHasExternalFetch(cssRead(stripped), allowLocalFragmentUrl)) return true;
	return false;
}

/** SVG/CSS presentation attributes whose values can trigger external fetches via `url(...)` / `image-set(...)`. */
export const SVG_URL_PRESENTATION_ATTRS = new Set([
	"fill",
	"stroke",
	"filter",
	"clip-path",
	"mask",
	"marker",
	"marker-start",
	"marker-mid",
	"marker-end",
	"cursor",
	"shape-outside",
	"list-style",
	"list-style-image",
	"border-image",
	"background",
	"background-image",
]);

/** Matches any SVG presentation attribute that can embed an external `url(...)` reference. */
export const SVG_URL_PRESENTATION_ATTR_RE =
	/\s+(fill|stroke|filter|clip-path|mask|marker|marker-start|marker-mid|marker-end|cursor|shape-outside|list-style|list-style-image|border-image|background|background-image)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/gi;

/** True when an SVG presentation attribute contains a disallowed external `url(...)` or CSS fetcher. */
export function svgAttrHasExternalFetch(attrName: string, attrValue: string): boolean {
	if (!SVG_URL_PRESENTATION_ATTRS.has(attrName.toLowerCase())) return false;
	return cssHasExternalFetch(attrValue, true);
}

/** The declarations of a `style` attribute: cut at each `;` that is not in a string, in brackets or in a comment. */
function styleDeclarations(style: string): string[] {
	const out: string[] = [];
	let start = 0;
	let depth = 0;
	let quote = "";
	for (let i = 0; i < style.length; i++) {
		const ch = style[i]!;
		if (ch === "\\") i++;
		else if (quote) {
			if (ch === quote || ch === "\n") quote = "";
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "/" && style[i + 1] === "*") {
			const end = style.indexOf("*/", i + 2);
			i = end < 0 ? style.length : end + 1;
		} else if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
		else if (ch === ";" && depth === 0) {
			out.push(style.slice(start, i));
			start = i + 1;
		}
	}
	out.push(style.slice(start));
	return out;
}

/**
 * A `style` attribute without the declarations that would load from an address. A rendered document kept its
 * `style` whole, and `style="background:url(https://…)"` asked that address for a picture when the document was
 * read: what a document shows is its own, and what it fetches says who read it and when. The whole declaration
 * goes, not the function alone, so nothing half-written is left for the browser to make sense of; the others stay
 * as they were written, and a `style` with nothing to take out is returned untouched.
 *
 * What is safe does not rest on where the cuts fall: a piece is kept only if no fetching function is spelt in it,
 * and a function's name cannot run across a `;`. A cut in the wrong place can only take a harmless declaration
 * out with its neighbour.
 */
export function styleWithoutFetches(style: string): string {
	const all = styleDeclarations(style);
	const kept = all.filter((declaration) => !cssHasExternalFetch(declaration, false));
	return kept.length === all.length ? style : kept.join(";");
}

/**
 * SVG-safe variant of `styleWithoutFetches`: preserves pure local SVG fragment references (`url(#arrowhead)`)
 * while removing all external/data `url(...)`, `src(...)`, `image-set(...)`, `image(...)`, and `@import` fetches.
 */
export function styleWithoutExternalFetches(style: string): string {
	const all = styleDeclarations(style);
	const kept = all.filter((declaration) => !cssHasExternalFetch(declaration, true));
	return kept.length === all.length ? style : kept.join(";");
}

/**
 * Sanitizes a `<style>` stylesheet (e.g. inside Mermaid SVG output) so `@import`, `image-set()`, `image()`,
 * `src()`, and any `url(...)` other than local SVG fragment references (`url(#id)`) are stripped, even when
 * obfuscated with CSS hex/character escapes or comments. Fail-closed: if any external fetcher survives, returns "".
 */
export function sanitizeSvgStylesheet(css: string): string {
	if (!css.trim()) return "";
	const { text: stripped, unclosed } = stripCssCommentsQuoteAware(css);
	let malformed = unclosed;

	const sanitizeBlock = (src: string): string => {
		let out = "";
		let i = 0;
		let segStart = 0;

		const flushDecls = (chunk: string): string => {
			if (!chunk.trim()) return chunk;
			const decls = styleDeclarations(chunk);
			const kept = decls.filter((d) => !d.includes("<") && !cssHasExternalFetch(d, true));
			return kept.join(";");
		};

		while (i < src.length) {
			const ch = src[i]!;
			if (ch === '"' || ch === "'") {
				const q = ch;
				i++;
				let closed = false;
				while (i < src.length) {
					if (src[i] === "\\" && i + 1 < src.length) {
						i += 2;
						continue;
					}
					if (src[i] === q) {
						i++;
						closed = true;
						break;
					}
					i++;
				}
				if (!closed) malformed = true;
				continue;
			}
			if (ch === "}") {
				malformed = true;
				return "";
			}
			if (ch === "@") {
				// Inspect escaped at-rule name (`@import`, `@\69mport`, etc.)
				let j = i + 1;
				while (j < src.length && !/[\s;{(]/.test(src[j]!)) {
					if (src[j] === "\\" && j + 1 < src.length) j += 2;
					else j++;
				}
				const atName = cssRead(src.slice(i, j));
				if (atName === "@import") {
					out += flushDecls(src.slice(segStart, i));
					// Skip through terminating `;` (respecting quotes & parens) or end of block.
					let k = j;
					let depth = 0;
					let q = "";
					while (k < src.length) {
						const c = src[k]!;
						if (q) {
							if (c === "\\" && k + 1 < src.length) {
								k += 2;
								continue;
							}
							if (c === q) q = "";
						} else if (c === '"' || c === "'") {
							q = c;
						} else if (c === "(" || c === "[") {
							depth++;
						} else if (c === ")" || c === "]") {
							depth = Math.max(0, depth - 1);
						} else if (c === ";" && depth === 0) {
							k++;
							break;
						} else if ((c === "\n" || c === "}") && depth === 0) {
							break;
						}
						k++;
					}
					i = k;
					segStart = i;
					continue;
				}
			}
			if (ch === "{") {
				const header = src.slice(segStart, i);
				let depth = 1;
				let j = i + 1;
				let q = "";
				let hasNestedBrace = false;
				while (j < src.length && depth > 0) {
					const c = src[j]!;
					if (q) {
						if (c === "\\" && j + 1 < src.length) {
							j += 2;
							continue;
						}
						if (c === q) q = "";
					} else if (c === '"' || c === "'") {
						q = c;
					} else if (c === "{") {
						hasNestedBrace = true;
						depth++;
					} else if (c === "}") {
						depth--;
						if (depth === 0) break;
					}
					j++;
				}
				if (depth !== 0) {
					malformed = true;
					return "";
				}
				const body = src.slice(i + 1, j);
				const safeHeader = header.includes("<") || cssHasExternalFetch(header, true) ? "" : header;
				const safeBody = hasNestedBrace ? sanitizeBlock(body) : flushDecls(body);
				if (safeHeader) {
					out += `${safeHeader}{${safeBody}}`;
				}
				i = j < src.length ? j + 1 : src.length;
				segStart = i;
				continue;
			}
			i++;
		}
		if (segStart < src.length) {
			out += flushDecls(src.slice(segStart));
		}
		return out;
	};

	const cleaned = sanitizeBlock(stripped);
	// Fail-closed verification: drop malformed/unbalanced stylesheets, any `<` (which breaks out of HTML5 foreign-content `<svg><style>`),
	// or any surviving external CSS fetcher (MD-C3-P11-1).
	if (malformed || cleaned.includes("<") || cssHasExternalFetch(cleaned, true)) return "";
	return cleaned;
}

/**
 * What the sanitiser is told of one attribute of an element that stays (its `uponSanitizeAttribute` hook, which
 * gives the name in lower case): a `style` is kept less what would load from an address, and one left with
 * nothing in it goes. No other attribute is touched.
 */
export function renderedKeepsStyle(data: { attrName: string; attrValue: string; keepAttr: boolean }): void {
	if (data.attrName !== "style") return;
	const kept = styleWithoutFetches(data.attrValue);
	if (kept === data.attrValue) return;
	if (kept.trim()) data.attrValue = kept;
	else data.keepAttr = false;
}

/**
 * Whether an element the lists above let through stays. The one `<input>` rendered Markdown needs is the
 * checkbox of a task list (`- [ ] item`), which a callout finds and ties to its line of the document. Any other
 * is a field to type in, and the document has no use for what is typed.
 */
export function renderedKeepsElement(tag: string, type: string | null | undefined): boolean {
	return tag.toLowerCase() !== "input" || (type ?? "").trim().toLowerCase() === "checkbox";
}

const SVG_FORBID_TAGS = [
	"script",
	"style",
	"foreignObject",
	"foreignobject",
	"iframe",
	"object",
	"embed",
	"link",
	"meta",
	"base",
	"animate",
	"set",
	"animateTransform",
	"animatetransform",
	"animateMotion",
	"animatemotion",
	"animateColor",
	"animatecolor",
	"discard",
	"mpath",
	"feImage",
	"feimage",
	"cursor",
	"color-profile",
	"font-face-uri",
	"noscript",
	"noembed",
	"noframes",
	"xmp",
	"plaintext",
];
const SVG_FORBID_ATTR = [
	"ping",
	"action",
	"formaction",
	"background",
	"poster",
	"srcset",
	"imagesrcset",
	"dynsrc",
	"lowsrc",
	"srcdoc",
	"usemap",
	"ismap",
	"popover",
	"popovertarget",
	"popovertargetaction",
	"command",
	"commandfor",
];
let svgPurifier: typeof DOMPurify | undefined;

function getSvgPurifier(): typeof DOMPurify {
	if (!svgPurifier) {
		svgPurifier = typeof window === "undefined" ? DOMPurify : DOMPurify(window);
		if (svgPurifier !== DOMPurify && svgPurifier.isSupported) {
			svgPurifier.addHook("uponSanitizeAttribute", (_node, data) => {
				const name = data.attrName.toLowerCase();
				if (name === "style") {
					const kept = styleWithoutExternalFetches(data.attrValue);
					if (kept.trim()) data.attrValue = kept;
					else data.keepAttr = false;
					return;
				}
				if (svgAttrHasExternalFetch(name, data.attrValue)) {
					data.keepAttr = false;
					return;
				}
				if (name === "href" || name === "xlink:href" || name === "src") {
					if (!LOCAL_SVG_FRAGMENT_RE.test(data.attrValue.trim())) {
						data.keepAttr = false;
					}
				}
			});
		}
	}
	return svgPurifier;
}

export type HtmlTagAttr = {
	name: string;
	value: string;
	hasValue: boolean;
	quote: '"' | "'" | "";
};

export type HtmlMarkupStreamOptions = {
	/** Lower-case tag names to strip completely (including inner content for non-void tags). */
	forbidTags: ReadonlySet<string>;
	/** Optional CSS sanitizer for `<style>` rawtext content; if omitted, `<style>` is dropped completely. */
	sanitizeStyleCss?: (css: string) => string;
	/** Per-attribute filter called on every kept opening tag. */
	filterAttr: (tag: string, attr: HtmlTagAttr) => { keep: boolean; value?: string };
};

const HTML5_ASCII_ENTITIES: Record<string, string> = {
	tab: "\t",
	newline: "\n",
	excl: "!",
	quot: '"',
	num: "#",
	dollar: "$",
	percnt: "%",
	amp: "&",
	apos: "'",
	lpar: "(",
	rpar: ")",
	ast: "*",
	midast: "*",
	plus: "+",
	comma: ",",
	period: ".",
	sol: "/",
	colon: ":",
	semi: ";",
	lt: "<",
	equals: "=",
	gt: ">",
	quest: "?",
	commat: "@",
	lsqb: "[",
	lbrack: "[",
	bsol: "\\",
	rsqb: "]",
	rbrack: "]",
	hat: "^",
	lowbar: "_",
	underbar: "_",
	grave: "`",
	diacriticalgrave: "`",
	lcub: "{",
	lbrace: "{",
	verbar: "|",
	vert: "|",
	verticalline: "|",
	rcub: "}",
	rbrace: "}",
};

const HTML_VOID_TAGS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"mglyph",
	"param",
	"source",
	"track",
	"wbr",
]);

/**
 * Decodes numeric (`&#...;`, `&#x...;`, `&#X...;`, with optional `;`), legacy case-insensitive semicolon-less
 * (`&quot`, `&amp`, `&lt`, `&gt`), and ALL WHATWG HTML5 ASCII punctuation/whitespace named entities
 * (`&lpar;`, `&rpar;`, `&bsol;`, `&colon;`, `&commat;`, etc.) for security attribute checks (MD-C3-P9-4 / MD-C3-P10-3 / MD-C3-P11-2).
 */
export function decodeBasicHtmlEntities(raw: string): string {
	if (!raw.includes("&")) return raw;
	return raw.replace(
		/&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z]+);|(quot|amp|lt|gt)(?![a-zA-Z0-9]))/gi,
		(m, hx?: string, dec?: string, named?: string, legacy?: string) => {
			if (hx !== undefined || dec !== undefined) {
				const cp = Number.parseInt(hx ?? dec!, hx !== undefined ? 16 : 10);
				return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
			}
			const key = (named ?? legacy ?? "").toLowerCase();
			return Object.hasOwn(HTML5_ASCII_ENTITIES, key) ? HTML5_ASCII_ENTITIES[key]! : m;
		},
	);
}

/** Finds the exact WHATWG HTML5 §13.2.5.45-50 comment end (`<!-->`, `<!--->`, `-->`, `--!>`, or EOF) (MD-C3-P11-2). */
function findHtmlCommentEnd(markup: string, start: number): number {
	const len = markup.length;
	const body = start + 4;
	if (body >= len) return len;
	if (markup[body] === ">") return body + 1;
	if (markup[body] === "-" && markup[body + 1] === ">") return body + 2;
	for (let k = body; k < len; k++) {
		if (markup[k] === "-" && markup[k + 1] === "-") {
			if (markup[k + 2] === ">") return k + 3;
			if (markup[k + 2] === "!" && markup[k + 3] === ">") return k + 4;
		}
	}
	return len;
}

/** Finds the HTML5 rawtext end tag `</tag` followed by whitespace, `/`, `>`, or EOF (handles `</style foo>` & unclosed EOF). */
function findRawTextClose(markup: string, start: number, tagLower: string): { rawEnd: number; afterClose: number } {
	const len = markup.length;
	const needleLen = tagLower.length;
	let k = start;
	while (k < len) {
		const lt = markup.indexOf("</", k);
		if (lt < 0) return { rawEnd: len, afterClose: len };
		const candidate = markup.slice(lt + 2, lt + 2 + needleLen).toLowerCase();
		const after = markup[lt + 2 + needleLen];
		if (candidate === tagLower && (after === undefined || after === ">" || after === "/" || /[\s]/.test(after))) {
			const gt = markup.indexOf(">", lt + 2 + needleLen);
			return { rawEnd: lt, afterClose: gt < 0 ? len : gt + 1 };
		}
		k = lt + 2;
	}
	return { rawEnd: len, afterClose: len };
}

/**
 * Single-pass HTML5 element, rawtext (`<style>`/`<script>`), and opening-tag attribute sanitizer (MD-C3-P9-4 / MD-C3-P10-3):
 * - Eliminates regex tag pre-passes completely so unquoted apostrophes (`<style title=a'b>`, `<dialog title=a'b open>`,
 *   `<script title=a'b>`), `/` attribute separators (`<table/background=...>`), quote-adjacent attrs (`id="x"background=...`),
 *   unquoted `style=...`, `</style foo>`, and unclosed rawtext `<style>`/`<script>` to EOF are all handled by one exact HTML5 scanner.
 * - Preserves text nodes, HTML comments, and unmodified allowed tags byte-for-byte verbatim.
 */
export function sanitizeHtmlMarkupStream(markup: string, options: HtmlMarkupStreamOptions): string {
	const len = markup.length;
	let out = "";
	let i = 0;
	const skipTagStack: string[] = [];

	const emitTag = (rawTag: string, tagLower: string, rawSlice: string, attrs: HtmlTagAttr[], selfClosing: boolean, closed: boolean): string => {
		const origSelfClosing = rawSlice.endsWith("/>");
		if (attrs.length === 0 && selfClosing === origSelfClosing) return rawSlice;
		let changed = selfClosing !== origSelfClosing;
		const keptAttrs: HtmlTagAttr[] = [];
		for (const attr of attrs) {
			const res = options.filterAttr(tagLower, attr);
			if (!res.keep) {
				changed = true;
				continue;
			}
			if (res.value !== undefined && res.value !== attr.value) {
				changed = true;
				keptAttrs.push({ ...attr, value: res.value, hasValue: true });
			} else {
				keptAttrs.push(attr);
			}
		}
		if (!changed) return rawSlice;
		let rebuilt = `<${rawTag}`;
		for (const attr of keptAttrs) {
			if (!attr.hasValue) {
				rebuilt += ` ${attr.name}`;
			} else {
				rebuilt += ` ${attr.name}="${attr.value.replace(/"/g, "&quot;")}"`;
			}
		}
		rebuilt += selfClosing ? "/>" : closed ? ">" : "";
		return rebuilt;
	};

	while (i < len) {
		if (markup[i] !== "<") {
			const nextLt = markup.indexOf("<", i + 1);
			const end = nextLt < 0 ? len : nextLt;
			if (skipTagStack.length === 0) out += markup.slice(i, end);
			i = end;
			continue;
		}
		// HTML5 comments (including abrupt `<!-->`, `<!--->`, and bang-closed `--!>`, MD-C3-P11-2)
		if (markup.startsWith("<!--", i)) {
			const after = findHtmlCommentEnd(markup, i);
			if (skipTagStack.length === 0) out += markup.slice(i, after);
			i = after;
			continue;
		}
		// Bogus HTML5 comments (`<!...>` other than `<!--`) & XML processing instructions (`<?...>`) — drop cleanly.
		if (markup[i + 1] === "!" || markup[i + 1] === "?") {
			const gt = markup.indexOf(">", i + 2);
			i = gt < 0 ? len : gt + 1;
			continue;
		}
		// Closing tag `</tag...>`
		if (markup[i + 1] === "/") {
			let j = i + 2;
			while (j < len && /[A-Za-z0-9:_-]/.test(markup[j]!)) j++;
			const closeTag = markup.slice(i + 2, j).toLowerCase();
			const gt = markup.indexOf(">", j);
			const after = gt < 0 ? len : gt + 1;
			if (skipTagStack.length > 0) {
				for (let k = skipTagStack.length - 1; k >= 0; k--) {
					if (skipTagStack[k] === closeTag) {
						skipTagStack.length = k;
						break;
					}
				}
			} else if (!options.forbidTags.has(closeTag) && closeTag !== "script" && closeTag !== "style") {
				out += markup.slice(i, after);
			}
			i = after;
			continue;
		}
		// Opening tag must begin with `<[A-Za-z]`
		const first = markup[i + 1];
		if (!first || !/[A-Za-z]/.test(first)) {
			if (skipTagStack.length === 0) out += "<";
			i++;
			continue;
		}
		let j = i + 2;
		while (j < len && /[A-Za-z0-9:_-]/.test(markup[j]!)) j++;
		const rawTag = markup.slice(i + 1, j);
		const afterName = markup[j];
		if (afterName !== undefined && afterName !== ">" && afterName !== "/" && !/[\s]/.test(afterName)) {
			if (skipTagStack.length === 0) out += "<";
			i++;
			continue;
		}

		const attrs: HtmlTagAttr[] = [];
		let selfClosing = false;
		let closed = false;
		while (j < len) {
			const c = markup[j]!;
			if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
				j++;
				continue;
			}
			if (c === "/") {
				if (markup[j + 1] === ">") {
					selfClosing = true;
					closed = true;
					j += 2;
					break;
				}
				// HTML5 treats stray `/` inside an opening tag as an attribute separator (`<table/background=...>`).
				j++;
				continue;
			}
			if (c === ">") {
				closed = true;
				j++;
				break;
			}
			const nameStart = j;
			while (j < len && !/[\s=/>]/.test(markup[j]!)) j++;
			const attrName = markup.slice(nameStart, j);
			if (!attrName) {
				j++;
				continue;
			}
			let k = j;
			while (k < len && /[\s]/.test(markup[k]!)) k++;
			if (markup[k] === "=") {
				k++;
				while (k < len && /[\s]/.test(markup[k]!)) k++;
				let value = "";
				let quote: '"' | "'" | "" = "";
				if (markup[k] === '"' || markup[k] === "'") {
					quote = markup[k] as '"' | "'";
					k++;
					const valStart = k;
					while (k < len && markup[k] !== quote) k++;
					value = markup.slice(valStart, k);
					if (k < len && markup[k] === quote) k++;
				} else {
					const valStart = k;
					while (k < len && !/[\s>]/.test(markup[k]!)) {
						if (markup[k] === "/" && markup[k + 1] === ">") break;
						k++;
					}
					value = markup.slice(valStart, k);
				}
				attrs.push({ name: attrName, value, hasValue: true, quote });
				j = k;
			} else {
				attrs.push({ name: attrName, value: "", hasValue: false, quote: "" });
				j = k;
			}
		}

		const tagLower = rawTag.toLowerCase();

		// Legacy rawtext / plaintext HTML containers (`<plaintext>`, `<xmp>`, `<noembed>`, `<noframes>`, `<noscript>`):
		// drop completely to EOF (for `<plaintext>`) or to HTML5 `</tag[\s/>]` when forbidden (MD-C3-P12-1).
		if (options.forbidTags.has(tagLower) && tagLower === "plaintext") {
			i = len;
			break;
		}
		if (
			options.forbidTags.has(tagLower) &&
			(tagLower === "xmp" || tagLower === "noembed" || tagLower === "noframes" || tagLower === "noscript")
		) {
			if (selfClosing) {
				i = j;
				continue;
			}
			const { afterClose } = findRawTextClose(markup, j, tagLower);
			i = afterClose;
			continue;
		}

		// Rawtext elements (`<style>` and `<script>`):
		// - For self-closing `<style/>`: if a `</style>` follows with NO `<` in between (`<style/>body{...}</style>`),
		//   drop through `</style>`; otherwise drop ONLY `<style/>` and continue scanning following markup as HTML/SVG
		//   so `<svg><style/><foreignObject><img...>` is ALWAYS sanitized (MD-C3-P11-2).
		// - For non-self-closing `<style>`/`<script>`, scan to HTML5 `</tag[\s/>]` or EOF; reject any `<` inside `<style>`.
		if (tagLower === "script" || tagLower === "style") {
			const { rawEnd, afterClose } = findRawTextClose(markup, j, tagLower);
			if (tagLower === "style" && selfClosing) {
				i = rawEnd < len && !markup.slice(j, rawEnd).includes("<") ? afterClose : j;
				continue;
			}
			if (tagLower === "script" && selfClosing && rawEnd === len) {
				i = j;
				continue;
			}
			if (skipTagStack.length === 0 && tagLower === "style" && options.sanitizeStyleCss && !options.forbidTags.has("style")) {
				const cleanCss = options.sanitizeStyleCss(markup.slice(j, rawEnd));
				if (cleanCss.trim() && !cleanCss.includes("<")) {
					const cleanOpen = emitTag(rawTag, "style", markup.slice(i, j), attrs, false, true);
					out += `${cleanOpen}${cleanCss}</style>`;
				}
			}
			i = afterClose;
			continue;
		}

		// Forbidden elements (void or paired)
		if (options.forbidTags.has(tagLower)) {
			if (!selfClosing && !HTML_VOID_TAGS.has(tagLower)) {
				skipTagStack.push(tagLower);
			}
			i = j;
			continue;
		}

		// Allowed element: emit only when outside any skipped forbidden container
		if (skipTagStack.length === 0) {
			out += emitTag(rawTag, tagLower, markup.slice(i, j), attrs, selfClosing, closed);
		}
		i = j;
	}
	return out;
}

const SVG_FORBID_TAG_SET = new Set(SVG_FORBID_TAGS.map((t) => t.toLowerCase()));
const SVG_FORBID_ATTR_SET = new Set(SVG_FORBID_ATTR);

function stripUnsafeSvgMarkup(svg: string): string {
	return sanitizeHtmlMarkupStream(svg, {
		forbidTags: SVG_FORBID_TAG_SET,
		filterAttr: (_tag, attr) => {
			const name = attr.name.toLowerCase();
			const localAttr = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
			if (name.startsWith("on") || SVG_FORBID_ATTR_SET.has(localAttr)) return { keep: false };
			const decoded = decodeBasicHtmlEntities(attr.value);
			if (name === "style") {
				const kept = styleWithoutExternalFetches(decoded).trim();
				return kept ? { keep: true, value: kept } : { keep: false };
			}
			if (svgAttrHasExternalFetch(localAttr, decoded)) return { keep: false };
			if (localAttr === "href" || localAttr === "src") {
				return LOCAL_SVG_FRAGMENT_RE.test(decoded.trim()) ? { keep: true } : { keep: false };
			}
			return { keep: true };
		},
	}).trim();
}

/** True when an `<svg ...>...</svg>` root contains at least one remaining child element (rejects script-only empty shells). */
function svgHasDrawableContent(svg: string): boolean {
	const withoutComments = svg.replace(/<!--[\s\S]*?-->/g, "");
	const openMatch = /<svg\b[^>]*>/i.exec(withoutComments);
	if (!openMatch || openMatch[0].endsWith("/>")) return false;
	const closeIdx = withoutComments.search(/<\/svg\s*>/i);
	if (closeIdx < 0 || closeIdx <= openMatch.index + openMatch[0].length) return false;
	const inner = withoutComments.slice(openMatch.index + openMatch[0].length, closeIdx).trim();
	return /<[a-z]/i.test(inner);
}

/**
 * Sanitizes local, inline `data:image/svg+xml`, or pasted SVG markup (MD-C3-D5 / MD-C3-P2-3 / CTR-02 / ERR-06):
 * uses a dedicated `DOMPurify(window)` instance when a real DOM is available, followed by a strict defense-in-depth
 * pass forbidding `<script>`, `<style>`, `<foreignObject>`, external presentation-attribute `url(...)`, and external
 * `href`/`xlink:href`/`src` while preserving pure local SVG fragment refs (`#id`). Returns `""` when empty, missing
 * an `<svg>` root, or reduced to an empty `<svg></svg>` shell (e.g. script-only SVGs).
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
	if (!rawSvg || !rawSvg.trim()) return "";
	const purifier = getSvgPurifier();
	const purified = purifier.isSupported
		? purifier.sanitize(rawSvg, {
				USE_PROFILES: { svg: true, svgFilters: true },
				ADD_TAGS: ["use"],
				FORBID_TAGS: SVG_FORBID_TAGS,
				FORBID_ATTR: SVG_FORBID_ATTR,
			})
		: rawSvg;
	const trimmed = stripUnsafeSvgMarkup(purified);
	if (!trimmed || !svgHasDrawableContent(trimmed)) return "";
	return trimmed;
}

/** Decodes a `data:image/svg+xml` URL payload (base64 or URI-encoded). */
export function decodeSvgDataUrl(dataUrl: string): string | null {
	const comma = dataUrl.indexOf(",");
	if (comma < 0) return null;
	const header = dataUrl.slice(0, comma).toLowerCase();
	const payload = dataUrl.slice(comma + 1);
	try {
		if (header.includes(";base64")) {
			return atob(payload.replace(/\s+/g, ""));
		}
		return decodeURIComponent(payload);
	} catch {
		return null;
	}
}

/** Sanitizes inline `data:image/svg+xml` `src` attributes inside rendered Markdown callouts/tables/embeds. */
export function renderedKeepsSvgDataSrc(data: { attrName: string; attrValue: string; keepAttr: boolean }): void {
	if (data.attrName !== "src") return;
	const trimmed = data.attrValue.trim();
	if (!/^data:image\/svg\+xml\b/i.test(trimmed)) return;
	const decoded = decodeSvgDataUrl(trimmed);
	const clean = decoded ? sanitizeSvgMarkup(decoded) : "";
	if (clean) data.attrValue = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
	else data.keepAttr = false;
}

let renderedSanitizer: typeof DOMPurify | undefined;

/** A sanitiser of the rendered documents' own: the rule above is a hook, and a hook on the shared one would run for every other caller of it. */
function sanitizer(): typeof DOMPurify {
	if (!renderedSanitizer) {
		renderedSanitizer = typeof window === "undefined" ? DOMPurify : DOMPurify(window);
		if (renderedSanitizer !== DOMPurify && renderedSanitizer.isSupported) {
			renderedSanitizer.addHook("uponSanitizeElement", (node, data) => {
				const type = (node as Partial<Element>).getAttribute?.("type");
				if (!renderedKeepsElement(data.tagName, type)) node.parentNode?.removeChild(node);
			});
			renderedSanitizer.addHook("uponSanitizeAttribute", (_node, data) => renderedKeepsStyle(data));
			renderedSanitizer.addHook("uponSanitizeAttribute", (_node, data) => renderedKeepsSvgDataSrc(data));
		}
	}
	return renderedSanitizer;
}

/** The HTML of a document's rendered Markdown, with what may not stand in the window taken out. */
export function sanitizeRendered(html: string): string {
	return sanitizer().sanitize(html, RENDERED_PURIFY_CONFIG);
}

/**
 * The address of the link a click on `target` would follow: that of the nearest anchor it stands in, HTML or SVG
 * (a Mermaid flowchart's `click A href "…"` draws an `<a xlink:href>`), or of the area of an image map. As
 * written, and "" for a link that names none; null when the target stands in no link below `within`.
 */
export function clickedLink(target: unknown, within?: unknown): string | null {
	const from = target as Node | null;
	let el: Element | null = !from ? null : from.nodeType === 1 ? (from as Element) : (from.parentElement ?? null);
	for (; el && el !== within; el = el.parentElement) {
		if (el.localName === "a" || el.localName === "area") return el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
		if (el.namespaceURI === "http://www.w3.org/1998/Math/MathML") {
			const mathHref = el.getAttribute("href") ?? el.getAttribute("xlink:href");
			if (mathHref !== null) return mathHref;
		}
	}
	return null;
}

/**
 * Keeps a click in rendered Markdown from taking the window somewhere else. The handlers of the callout, table,
 * `<details>` and embed cards each stop an `a[href]`; an SVG anchor, an image map's area, a link in a diagram and
 * a form's submit went past them, and the window left the app for the address. So, before any of them (in the
 * capture phase), the click on a link, the middle click that would open it in a new window, and every submit
 * lose what the browser would do. A link no card took for itself then reaches `follow` as the click bubbles up,
 * to be opened the way the editor opens its links; with Alt held it is left alone, as the cards leave theirs.
 * Returns what takes the guard off again.
 */
export function guardRenderedLinks(root: HTMLElement, follow?: (href: string) => void): () => void {
	const cancel = (e: Event) => {
		if (e.type === "submit" || clickedLink(e.target, root) !== null) e.preventDefault();
	};
	const open = (e: MouseEvent) => {
		const href = clickedLink(e.target, root);
		if (href && !e.altKey) follow?.(href);
	};
	root.addEventListener("click", cancel, true);
	root.addEventListener("auxclick", cancel, true);
	root.addEventListener("submit", cancel, true);
	root.addEventListener("click", open);
	return () => {
		root.removeEventListener("click", cancel, true);
		root.removeEventListener("auxclick", cancel, true);
		root.removeEventListener("submit", cancel, true);
		root.removeEventListener("click", open);
	};
}

/** How far, in pixels, a pressed pointer may tremble and still be a click. */
const PRESS_TREMBLE = 4;

/**
 * What a move of the pointer makes of a press on the diagram viewer's drawing, `dx` and `dy` from where it went
 * down: still a "press" (a click, if it is let go here), a "pan" once it has gone further than a hand trembles,
 * or "released" when the button is no longer down. The viewer took hold of the pointer the moment it went down,
 * and in Chromium the click of a pointer that is held is given to the holder: a click on a node's link reached
 * the stage and never the link. So the pointer is held only from "pan" on, and until then the viewer hears of a
 * move only while the pointer is over it: one let go outside comes back with no button down, and is not a drag.
 */
export function pressBecomes(dx: number, dy: number, buttons: number): "press" | "pan" | "released" {
	if (!(buttons & 1)) return "released";
	return Math.abs(dx) + Math.abs(dy) > PRESS_TREMBLE ? "pan" : "press";
}

const docsSigCache = new WeakMap<readonly DocFile[], string>();

/**
 * O(1)-cached fingerprint of the project `docs()` index for CM6 block widget `eq()` checks (QA-8 / CTR-06).
 * Changes whenever `docs()` finishes async loading or any doc/ticket is created, deleted, renamed, retitled,
 * or changes status, while returning the exact same string on every keystroke when `docs()` hasn't changed.
 */
export function docsLinkSignature(list: readonly DocFile[]): string {
	const cached = docsSigCache.get(list);
	if (cached !== undefined) return cached;
	let out = `${list.length}`;
	for (const d of list) {
		if (!d.exists) continue;
		out += `\0${d.path}|${d.ticket ?? ""}|${d.title ?? ""}|${d.status ?? ""}`;
	}
	docsSigCache.set(list, out);
	return out;
}

/** Routes a rendered widget anchor click through ticket/wikilink/relative-link callbacks (multi-root safe, CTR-13). */
export function followRenderedAnchor(anchor: HTMLAnchorElement, cb: LiveCallbacks | null | undefined): void {
	if (!cb) return;
	if (anchor.dataset.mdTicket) {
		cb.onFollowTicket(anchor.dataset.mdTicket);
		return;
	}
	if (anchor.dataset.mdWiki) {
		cb.onFollowWiki(anchor.dataset.mdWiki);
		return;
	}
	cb.onFollowLink(anchor.getAttribute("href") ?? "");
}

/** Builds the appropriate HoverTarget for a rendered widget anchor (multi-root safe, CTR-13). */
export function hoverTargetForAnchor(anchor: HTMLAnchorElement): HoverTarget {
	if (anchor.dataset.mdTicket) return { kind: "ticket", key: anchor.dataset.mdTicket, anchor };
	if (anchor.dataset.mdWiki) return { kind: "wiki", inner: anchor.dataset.mdWiki, anchor };
	return { kind: "href", href: anchor.getAttribute("href") ?? "", anchor };
}

/** Builds `finishMarkdown` options and sanitizes nested HTML for Table cells and Callout bodies. */
export function renderInlineHtml(markdown: string, filePath: string, inlineOnly = false, breaks = false): string {
	const root = appState.workspace?.root;
	const all = docs();
	const here = canonical(filePath);
	const tickets: TicketRef[] = all
		.filter((d) => d.group === "tickets" && d.exists && d.ticket && canonical(d.path) !== here)
		.map((d) => {
			const title = d.title ?? "";
			const named = title.toLowerCase().startsWith(d.ticket!.toLowerCase()) ? title : [d.ticket, title].filter(Boolean).join(": ");
			return { key: d.ticket!, href: linkWritten(relativePath(dirName(here), d.path)), about: `${named}${d.status ? ` (${d.status})` : ""}` };
		});
	const named: NameResolver = (name) => {
		const found = docByName(name, all, root);
		if (!found) return null;
		const title = found.title ?? "";
		return {
			href: linkWritten(relativePath(dirName(here), found.path)),
			about: [found.ticket && !title.toLowerCase().startsWith(found.ticket.toLowerCase()) ? found.ticket : "", title || found.name].filter(Boolean).join(": "),
		};
	};
	const parsed = inlineOnly
		? (documentMarkdown.parseInline(markdown, { async: false, gfm: true, breaks }) as string)
		: (documentMarkdown.parse(markdown, { async: false, gfm: true, breaks }) as string);
	const raw = sanitizeRendered(parsed);
	return finishMarkdown(raw, { tickets, named });
}
