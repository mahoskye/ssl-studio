// Obsidian+ in-place Live Callout Card Widget for CodeMirror 6 (ADR 0002 & ADR 0028).
// - In Live mode: stays rendered as a styled callout card while editing!
//   * Click the icon/type badge to switch callout type (`Important`, `Note`, `Tip`, `Warning`, ...)
//   * Click the title to rename inline (`Enter` or `ArrowDown` jumps to body)
//   * Click the body to edit clean unprefixed Markdown (no manual `> ` prefixes needed!)
//   * Smart list & task continuation inside the callout body (`Enter` continues `- ` / `- [ ] `)
//   * Toggle collapsible (`+` / `-`) or drop to `Raw` Markdown with one click
// - Uses CM6 `WidgetType.updateDOM` so typing never flickers or loses focus.
// - In Read mode: renders cleanly read-only with interactive checkboxes, fold toggle, links & selection.
import { appMade } from "./appMade";
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { fenced } from "../../shared/catalog";
import { scanQuotePrefix } from "../../shared/codeTokens";
import { htmlToMarkdown, looksLikeRichHtml, tsvToMarkdownTable } from "../../shared/htmlToMarkdown";
import {
	blockquoteEnter,
	CALLOUT_PRESETS,
	CALLOUT_SPECS,
	calloutPlaces,
	indentLines,
	lineChange,
	pasteUrlOverSelection,
	serializeCalloutBlock,
	type ParsedCallout,
	type UndoChange,
} from "../../shared/markdownEdit";
import { numbersBelow } from "../../shared/markdownEnter";
import { listEnter } from "../../shared/markdownText";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { canonical, documents, notify, onWorkspaceFullReset, state as appState, workspaceResetEpoch } from "../state";
import { byTheBox, keepDrawn } from "./cmBoxState";
import { boxesFollowed, goesOnIn, placeUnder, type BoxWidget } from "./cmFollowBoxes";
import { createTextareaCompleter, type TextareaCompleter } from "./cmCompletion";
import { extractImageFiles } from "./pastedPicture";
import {
	followRenderedAnchor,
	historyFallbackFacet,
	hoverTargetForAnchor,
	liveCallbacksFacet,
	onceGone,
	onlyBorrowed,
	NOT_WRITTEN,
	boxSays,
	focusBox,
	lineInBox,
	openedByPress,
	placeClicked,
	placeInCard,
	showBox,
	pressedAgain,
	renderInlineHtml,
	setRawEditBlockEffect,
	type CalloutWidgetHost,
	typedInBox,
	watchTyping,
} from "./cmLiveShared";
import { hydrateImagesInElement, saveImageAttachment } from "./imageResolve";
import { colourCode } from "./markdownCode";
import { hydrateMathInElement } from "./markdownHtml";
import { keptByPath } from "./places";

const TASK_AFTER_QUOTE_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?:[ \t]|$)/;

/**
 * Linearly finds the 0-based column offset of `[` in a task list item (including inside
 * deeply nested blockquotes), or -1 if `line` is not a task checkbox line.
 * Strips leading blockquote markers linearly via `scanQuotePrefix` to prevent ReDoS.
 */
export function findCalloutTaskBracketOffset(line: string): number {
	const { offset } = scanQuotePrefix(line);
	const m = TASK_AFTER_QUOTE_RE.exec(line.slice(offset));
	if (!m) return -1;
	return offset + m[1]!.length + m[2]!.length + m[3]!.length;
}

/** Serializes a callout block while preserving an optional leading indent/container prefix on every line. */
export function serializePrefixedCalloutBlock(
	type: string,
	title: string,
	fold: "+" | "-" | null,
	bodyText: string,
	keepEmptyBodyLine = false,
	linePrefix = "",
): string {
	const serialized = serializeCalloutBlock(type, title, fold, bodyText, keepEmptyBodyLine);
	if (!linePrefix) return serialized;
	return serialized
		.split("\n")
		.map((ln) => `${linePrefix}${ln}`)
		.join("\n");
}

/** What a callout card reads from its block and writes back to it. */
export type CalloutValues = { type: string; title: string; fold: "+" | "-" | null; body: string };

/**
 * The text a callout card writes over its block, or null when it writes nothing.
 *
 * The card writes what was changed in it, never what it merely shows (AGENTS.md: text is the source of truth).
 * A block written back is spelt the card's way: `[!NOTE]` becomes `[!note]`, a title that is the type's own name
 * is left out, `>text` becomes `> text`, a last empty `>` line goes. The card used to write on every blur, so a
 * click into a callout and out again, or a reveal that put the caret in one, rewrote the block and marked the
 * file changed with nothing typed. So while `next` is what was read from the block (`shown`), the block stays
 * as it is written.
 *
 * The one write without a change is to the card's own text. While the body is typed in, its last empty line is
 * kept (`keepEmptyBodyLine`), and leaving the card takes that line away again. `typed` is the block as the card
 * last wrote it that way, and only a block that still reads so is tidied: one that was undone back to how it was
 * written is not the card's to tidy.
 */
export function calloutCommitText(
	shown: CalloutValues,
	next: CalloutValues,
	existing: string,
	keepEmptyBodyLine: boolean,
	linePrefix: string,
	typed: string | null,
): string | null {
	const same = next.type === shown.type && next.title === shown.title && next.fold === shown.fold && next.body === shown.body;
	if (same && (keepEmptyBodyLine || existing !== typed)) return null;
	const serialized = serializePrefixedCalloutBlock(next.type, next.title, next.fold, next.body, keepEmptyBodyLine, linePrefix);
	return serialized === existing ? null : serialized;
}

/** Remembered callout fold toggles so collapsing/expanding persists across Live <-> Read switches. */
const CALLOUT_FOLD_STATE_MAX = 200;
const calloutFoldState = keptByPath(new Map<string, boolean>());
onWorkspaceFullReset(() => {
	calloutFoldState.clear();
});

function setCalloutFold(key: string, folded: boolean) {
	calloutFoldState.delete(key);
	calloutFoldState.set(key, folded);
	while (calloutFoldState.size > CALLOUT_FOLD_STATE_MAX) {
		const oldest = calloutFoldState.keys().next().value;
		if (oldest === undefined) break;
		calloutFoldState.delete(oldest);
	}
}

type CalloutController = {
	view: EditorView;
	parsed: ParsedCallout;
	bodyMarkdown: string;
	from: number;
	to: number;
	/** Its text in the document, as it was drawn from. */
	raw: string;
	/** Whether what it shows now was changed elsewhere, and not by an undo. */
	outside: boolean;
	startLine: number;
	endLine: number;
	filePath: string;
	readMode: boolean;
	linePrefix: string;
	editingBody: boolean;
	pickerOpen: boolean;
	folded: boolean;
	selfDispatching: boolean;
	suppressEnterUntil: number;
	root: CalloutDomElement;
	headEl: HTMLDivElement;
	typeBtn: HTMLButtonElement;
	iconEl: HTMLSpanElement;
	titleSpan: HTMLSpanElement;
	titleInput: HTMLInputElement;
	actionsEl: HTMLDivElement;
	foldableBtn: HTMLButtonElement;
	rawBtn: HTMLButtonElement;
	foldBtn: HTMLButtonElement;
	pickerEl: HTMLDivElement;
	bodyEl: HTMLDivElement;
	bodyTextarea: HTMLTextAreaElement | null;
	bodyCompleter: TextareaCompleter | null;
	disposeOutsideClick: () => void;
	syncAll: () => void;
	openBodyEditor: (target?: boolean | { cursorOffset?: number; y?: number }) => void;
	closeBodyEditor: (commit?: boolean) => void;
};

type CalloutDomElement = CalloutWidgetHost & { __calloutCtrl?: CalloutController };

function fitTextarea(el: HTMLTextAreaElement) {
	el.style.height = "auto";
	el.style.height = `${Math.max(26, el.scrollHeight)}px`;
}

function caretOnFirstLine(el: HTMLTextAreaElement): boolean {
	return !el.value.slice(0, el.selectionStart).includes("\n");
}

/** Whether a line of it takes more than one row: an arrow then has rows to go through that the text does not show. */
function wraps(el: HTMLTextAreaElement): boolean {
	const style = getComputedStyle(el);
	const row = parseFloat(style.lineHeight);
	if (!(row > 0)) return true;
	const height = el.scrollHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
	return Math.round(height / row) > el.value.split("\n").length;
}

/** Nothing of the text is under the cursor's row. In text that wraps it is so at the end only: Down goes there first. */
function caretOnLastRow(el: HTMLTextAreaElement): boolean {
	const rest = el.value.slice(el.selectionEnd);
	return !rest || (!rest.includes("\n") && !wraps(el));
}

function runHistory(view: EditorView, dir: "undo" | "redo") {
	if (view.state.readOnly) return;
	const fallback = view.state.facet(historyFallbackFacet);
	if (fallback) {
		if (dir === "undo") fallback.undo();
		else fallback.redo();
		return;
	}
	if (dir === "undo") {
		if (undoDepth(view.state) > 0) undo(view);
	} else {
		if (redoDepth(view.state) > 0) redo(view);
	}
}

export class CalloutWidget extends WidgetType implements BoxWidget {
	cameFrom: number | null | undefined = undefined;
	outside = false;
	card: CalloutDomElement | null = null;
	height = -1;

	constructor(
		private readonly parsed: ParsedCallout,
		private readonly bodyMarkdown: string,
		readonly from: number,
		readonly to: number,
		private readonly startLine: number,
		private readonly endLine: number,
		private readonly filePath: string,
		private readonly readMode: boolean,
		private readonly themeVer: number = 0,
		private readonly linePrefix: string = "",
		private readonly docsSig: string = "",
	) {
		super();
	}

	eq(other: CalloutWidget) {
		return (
			other.parsed.spec.type === this.parsed.spec.type &&
			other.parsed.title === this.parsed.title &&
			other.parsed.fold === this.parsed.fold &&
			other.bodyMarkdown === this.bodyMarkdown &&
			other.from === this.from &&
			other.to === this.to &&
			other.startLine === this.startLine &&
			other.endLine === this.endLine &&
			other.filePath === this.filePath &&
			other.readMode === this.readMode &&
			other.themeVer === this.themeVer &&
			other.linePrefix === this.linePrefix &&
			other.docsSig === this.docsSig
		);
	}

	get estimatedHeight() {
		return this.height;
	}

	coordsAt(dom: HTMLElement, pos: number) {
		return placeInCard(dom, pos, this.to - this.from);
	}

	updateDOM(dom: HTMLElement, view: EditorView): boolean {
		const el = dom as CalloutDomElement;
		const ctrl = el.__calloutCtrl;
		if (!ctrl || !goesOnIn(this, ctrl.from)) return false;
		this.card = el;

		const before = ctrl.raw;
		ctrl.view = view;
		ctrl.parsed = this.parsed;
		ctrl.bodyMarkdown = this.bodyMarkdown;
		ctrl.from = this.from;
		ctrl.to = this.to;
		ctrl.raw = view.state.sliceDoc(this.from, this.to);
		ctrl.outside = this.outside;
		ctrl.startLine = this.startLine;
		ctrl.endLine = this.endLine;
		ctrl.filePath = this.filePath;
		ctrl.readMode = this.readMode;
		ctrl.linePrefix = this.linePrefix;

		if (this.readMode) {
			ctrl.pickerOpen = false;
			ctrl.disposeOutsideClick();
			ctrl.typeBtn.setAttribute("aria-expanded", "false");
			if (ctrl.editingBody) ctrl.closeBodyEditor(false);
		}

		ctrl.syncAll();
		if (before !== ctrl.raw && el.contains(document.activeElement)) view.plugin(boxesFollowed)?.goBack(this);
		return true;
	}

	toDOM(view: EditorView): HTMLElement {
		const root = document.createElement("div") as CalloutDomElement;
		root.className = `cm-md-callout tone-${this.parsed.spec.tone}`;
		root.dataset.calloutType = this.parsed.spec.type;
		root.dataset.editing = "false";

		const headEl = document.createElement("div");
		headEl.className = "cm-md-callout-head";

		const typeBtn = document.createElement("button");
		typeBtn.type = "button";
		typeBtn.className = "cm-callout-type-btn";
		typeBtn.title = "Change callout type";
		typeBtn.setAttribute("aria-label", "Change callout type");
		typeBtn.setAttribute("aria-haspopup", "true");
		typeBtn.setAttribute("aria-expanded", "false");

		const iconEl = document.createElement("span");
		iconEl.className = "cm-md-callout-icon";
		iconEl.setAttribute("aria-hidden", "true");
		typeBtn.appendChild(iconEl);

		const titleSpan = document.createElement("span");
		titleSpan.className = "cm-md-callout-title";

		const titleInput = document.createElement("input");
		titleInput.type = "text";
		titleInput.className = "cm-callout-title-input";
		titleInput.setAttribute("aria-label", "Callout title");
		titleInput.spellcheck = true;

		const actionsEl = document.createElement("div");
		actionsEl.className = "cm-callout-actions";

		const foldableBtn = document.createElement("button");
		foldableBtn.type = "button";
		foldableBtn.className = "cm-callout-action-btn";

		const rawBtn = document.createElement("button");
		rawBtn.type = "button";
		rawBtn.className = "cm-callout-action-btn";
		rawBtn.textContent = "Raw";
		rawBtn.title = "Edit raw Markdown blockquote syntax";

		actionsEl.append(foldableBtn, rawBtn);

		const foldBtn = document.createElement("button");
		foldBtn.type = "button";
		foldBtn.className = "cm-md-callout-fold";

		headEl.append(typeBtn, titleSpan, titleInput, actionsEl, foldBtn);

		const pickerEl = document.createElement("div");
		pickerEl.className = "cm-callout-type-picker";
		pickerEl.hidden = true;
		pickerEl.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setPickerOpen(false);
				typeBtn.focus();
			}
		});

		const bodyEl = document.createElement("div");
		bodyEl.className = "cm-md-callout-body";

		root.append(headEl, pickerEl, bodyEl);

		const foldKey = () => `${ctrl.filePath}:${ctrl.startLine}:${ctrl.parsed.spec.type}:${ctrl.parsed.title}`;

		const ctrl: CalloutController = {
			view,
			parsed: this.parsed,
			bodyMarkdown: this.bodyMarkdown,
			from: this.from,
			to: this.to,
			raw: view.state.sliceDoc(this.from, this.to),
			outside: false,
			startLine: this.startLine,
			endLine: this.endLine,
			filePath: this.filePath,
			readMode: this.readMode,
			linePrefix: this.linePrefix,
			editingBody: false,
			pickerOpen: false,
			folded: calloutFoldState.has(`${this.filePath}:${this.startLine}:${this.parsed.spec.type}:${this.parsed.title}`)
				? calloutFoldState.get(`${this.filePath}:${this.startLine}:${this.parsed.spec.type}:${this.parsed.title}`)!
				: this.parsed.fold === "-",
			selfDispatching: false,
			suppressEnterUntil: 0,
			root,
			headEl,
			typeBtn,
			iconEl,
			titleSpan,
			titleInput,
			actionsEl,
			foldableBtn,
			rawBtn,
			foldBtn,
			pickerEl,
			bodyEl,
			bodyTextarea: null,
			bodyCompleter: null,
			disposeOutsideClick: () => {},
			syncAll: () => {},
			openBodyEditor: () => {},
			closeBodyEditor: () => {},
		};
		root.__calloutCtrl = ctrl;

		let onOutsideClick: ((e: MouseEvent) => void) | null = null;
		let onPickerKeyDown: ((e: KeyboardEvent) => void) | null = null;
		const removeOutsideClick = () => {
			if (onOutsideClick) {
				window.removeEventListener("mousedown", onOutsideClick, true);
				onOutsideClick = null;
			}
			if (onPickerKeyDown) {
				window.removeEventListener("keydown", onPickerKeyDown, true);
				onPickerKeyDown = null;
			}
		};
		ctrl.disposeOutsideClick = removeOutsideClick;
		const setPickerOpen = (open: boolean) => {
			const nextOpen = open && !ctrl.readMode;
			ctrl.pickerOpen = nextOpen;
			typeBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
			removeOutsideClick();
			if (nextOpen) {
				onOutsideClick = (ev: MouseEvent) => {
					if (!root.isConnected || !ctrl.pickerOpen || ctrl.readMode) {
						removeOutsideClick();
						return;
					}
					if (ev.target instanceof Node && !root.contains(ev.target)) {
						setPickerOpen(false);
					}
				};
				onPickerKeyDown = (ev: KeyboardEvent) => {
					if (!root.isConnected || !ctrl.pickerOpen || ctrl.readMode) {
						removeOutsideClick();
						return;
					}
					if (ev.key === "Escape") {
						ev.preventDefault();
						ev.stopPropagation();
						setPickerOpen(false);
						typeBtn.focus();
					}
				};
				window.addEventListener("mousedown", onOutsideClick, true);
				window.addEventListener("keydown", onPickerKeyDown, true);
			}
			renderPicker();
			if (nextOpen && !pickerEl.hidden) {
				const targetPick =
					pickerEl.querySelector<HTMLButtonElement>(".cm-callout-pick.active") ??
					pickerEl.querySelector<HTMLButtonElement>(".cm-callout-pick");
				targetPick?.focus();
			}
		};

		// The block as this card last wrote it with the body's last empty line kept (see calloutCommitText).
		let typedBlock: string | null = null;
		const commitCallout = (patch: { type?: string; title?: string; fold?: "+" | "-" | null; body?: string; keepEmptyBodyLine?: boolean; typed?: () => UndoChange | null }) => {
			const nextType = patch.type ?? ctrl.parsed.spec.type;
			const nextTitle = patch.title ?? (document.activeElement === titleInput ? titleInput.value : ctrl.parsed.title);
			const nextFold = patch.fold !== undefined ? patch.fold : ctrl.parsed.fold;
			const nextBody = patch.body ?? (ctrl.bodyTextarea ? ctrl.bodyTextarea.value : ctrl.bodyMarkdown);
			// A callout of one line gets no second one while only its title is written.
			const keepEmpty = Boolean(nextBody || ctrl.editingBody) && (patch.keepEmptyBodyLine ?? (ctrl.editingBody || document.activeElement === titleInput || ctrl.pickerOpen));
			// Saved as it stands, it is not tidied as it is left: that made the file unsaved again.
			const file = canonical(ctrl.filePath);
			const saved = documents.has(file) && !appState.dirty[file];
			const curFrom = Math.min(ctrl.from, ctrl.view.state.doc.length);
			const curTo = Math.min(ctrl.to, ctrl.view.state.doc.length);
			const existing = ctrl.raw;
			const serialized = calloutCommitText(
				{ type: ctrl.parsed.spec.type, title: ctrl.parsed.title, fold: ctrl.parsed.fold, body: ctrl.bodyMarkdown },
				{ type: nextType, title: nextTitle, fold: nextFold, body: nextBody },
				existing,
				keepEmpty,
				ctrl.linePrefix,
				saved ? null : typedBlock,
			);
			if (serialized === null) return;
			// Its place was that of this text: nothing is written over another.
			if (ctrl.view.state.sliceDoc(curFrom, curTo) !== existing) return void notify(NOT_WRITTEN, "error");
			typedBlock = keepEmpty ? serialized : null;
			const typed = patch.typed?.();
			// Only what is another: written whole, a selection in it was moved to its beginning or its end.
			const change = lineChange(existing, serialized);
			const box = boxInUse();
			const caret = box && calloutPlaces(serialized.split("\n"), ctrl.linePrefix).from(box !== titleInput, box.selectionEnd ?? 0);
			ctrl.selfDispatching = true;
			try {
				ctrl.view.dispatch({
					changes: { from: curFrom + change.from, to: curFrom + change.to, insert: change.insert },
					...(caret !== null && { selection: EditorSelection.cursor(curFrom + Math.min(serialized.length, caret)), effects: keepDrawn.of(curFrom) }),
					userEvent: "input.callout",
					annotations: [byTheBox.of(true), ...(typed ? [typedInBox.of(typed)] : [])],
				});
			} finally {
				ctrl.selfDispatching = false;
			}
		};

		/** To the text below. With `newLine`, a callout that ends the document has a new paragraph begun under it. */
		const exitBelow = (newLine = false) => {
			if (ctrl.editingBody) ctrl.closeBodyEditor(true);
			const at = placeUnder(ctrl.view.state, ctrl.to);
			ctrl.view.focus();
			ctrl.view.dispatch(
				newLine && at === ctrl.to
					? { changes: { from: at, insert: "\n\n" }, selection: EditorSelection.cursor(at + 2), scrollIntoView: true, userEvent: "input" }
					: { selection: EditorSelection.cursor(at), scrollIntoView: true },
			);
		};

		/** The other way: to the end of the line above, or right before a callout that begins the document. */
		const exitAbove = () => {
			if (ctrl.editingBody) ctrl.closeBodyEditor(true);
			const { doc } = ctrl.view.state;
			const first = doc.lineAt(Math.min(ctrl.from, doc.length)).number;
			ctrl.view.focus();
			ctrl.view.dispatch({ selection: EditorSelection.cursor(first > 1 ? doc.line(first - 1).to : ctrl.from), scrollIntoView: true });
		};

		const renderBodyPreview = () => {
			bodyEl.innerHTML = "";
			const trimmed = ctrl.bodyMarkdown.trim();
			if (!trimmed) {
				if (!ctrl.readMode) {
					const placeholder = document.createElement("div");
					placeholder.className = "cm-callout-placeholder";
					placeholder.textContent = "Click to add callout text…";
					bodyEl.appendChild(placeholder);
				}
				return;
			}
			// Its lines are as they are written while they can be edited, and flow together where they are read.
			appMade(bodyEl).innerHTML = renderInlineHtml(ctrl.bodyMarkdown, ctrl.filePath, false, !ctrl.readMode);
			hydrateImagesInElement(bodyEl, ctrl.filePath);
			hydrateMathInElement(bodyEl);
			void colourCode(bodyEl);

			const boxes = [...bodyEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
			if (boxes.length) {
				const cb = ctrl.view.state.facet(liveCallbacksFacet);
				const taskBrackets: number[] = [];
				for (let n = ctrl.startLine + 1; n <= Math.min(ctrl.endLine, ctrl.view.state.doc.lines); n++) {
					const ln = ctrl.view.state.doc.line(n);
					const bracketCol = findCalloutTaskBracketOffset(ln.text);
					if (bracketCol >= 0) {
						taskBrackets.push(ln.from + bracketCol);
					}
				}
				if (taskBrackets.length === boxes.length) {
					boxes.forEach((box, idx) => {
						box.disabled = false;
						box.className = "cm-md-checkbox";
						box.addEventListener("mousedown", (e) => {
							e.preventDefault();
							e.stopPropagation();
						});
						box.addEventListener("click", (e) => {
							e.preventDefault();
							e.stopPropagation();
							cb?.onToggleCheckbox(taskBrackets[idx]!);
						});
					});
				}
			}
		};

		const renderPicker = () => {
			pickerEl.hidden = ctrl.readMode || !ctrl.pickerOpen;
			if (pickerEl.hidden) return;
			pickerEl.innerHTML = "";
			for (const preset of CALLOUT_PRESETS) {
				const spec = CALLOUT_SPECS[preset.type]!;
				const btn = document.createElement("button");
				btn.type = "button";
				btn.className = `cm-callout-pick tone-${spec.tone}`;
				if (ctrl.parsed.spec.type === preset.type) btn.classList.add("active");
				btn.title = preset.about;

				const ic = document.createElement("span");
				ic.className = "cm-md-callout-icon";
				ic.setAttribute("aria-hidden", "true");
				ic.textContent = spec.icon;

				const lbl = document.createElement("span");
				lbl.textContent = preset.label;
				btn.append(ic, lbl);

				btn.addEventListener("mousedown", (e) => {
					e.preventDefault();
					e.stopPropagation();
				});
				btn.addEventListener("click", (e) => {
					e.preventDefault();
					e.stopPropagation();
					const wasDefaultTitle = ctrl.parsed.title.toLowerCase() === ctrl.parsed.spec.label.toLowerCase();
					setPickerOpen(false);
					commitCallout({
						type: preset.type,
						title: wasDefaultTitle ? spec.label : ctrl.parsed.title,
					});
					// The pressed button is gone with the list.
					typeBtn.focus();
				});
				pickerEl.appendChild(btn);
			}
		};

		ctrl.closeBodyEditor = (commit = true) => {
			const val = ctrl.bodyTextarea?.value;
			ctrl.bodyCompleter?.dispose();
			ctrl.bodyCompleter = null;
			ctrl.editingBody = false;
			ctrl.bodyTextarea = null;
			root.dataset.editing = "false";
			if (commit && val !== undefined) {
				commitCallout({ body: val, keepEmptyBodyLine: false });
			}
			renderBodyPreview();
		};

		ctrl.openBodyEditor = (target: boolean | { cursorOffset?: number; y?: number } = true) => {
			if (ctrl.readMode) return;
			if (ctrl.folded) {
				ctrl.folded = false;
				setCalloutFold(foldKey(), false);
				bodyEl.style.display = "";
				root.classList.remove("is-folded");
			}
			const placeCaret = (el: HTMLTextAreaElement) => {
				if (typeof target === "object" && target.cursorOffset !== undefined) {
					const off = Math.max(0, Math.min(el.value.length, target.cursorOffset));
					el.setSelectionRange(off, off);
				} else if (target === true) {
					el.setSelectionRange(el.value.length, el.value.length);
				} else {
					el.setSelectionRange(0, 0);
				}
			};
			if (ctrl.editingBody && ctrl.bodyTextarea?.isConnected) {
				placeCaret(ctrl.bodyTextarea);
				focusBox(ctrl.bodyTextarea);
				return;
			}
			ctrl.bodyCompleter?.dispose();
			ctrl.bodyCompleter = null;
			ctrl.editingBody = true;
			root.dataset.editing = "true";
			bodyEl.innerHTML = "";

			const ta = document.createElement("textarea");
			ta.className = "cm-callout-body-input";
			ta.rows = 1;
			ta.spellcheck = true;
			ta.placeholder = `Write callout text, lists, or - [ ] tasks… (${displayKeyForPlatform("ctrl+enter", isMacPlatform())} or Esc to finish)`;
			ta.value = ctrl.bodyMarkdown;
			const typedInBody = watchTyping(ta);

			const completer = createTextareaCompleter(ta, {
				mode: "markdown",
				filePath: () => ctrl.filePath,
				onApply: () => {
					fitTextarea(ta);
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
				},
			});
			ctrl.bodyCompleter = completer;

			let plainPasteUntil = 0;

			ta.addEventListener("beforeinput", (e) => {
				if (
					performance.now() < ctrl.suppressEnterUntil &&
					(e.inputType === "insertLineBreak" || e.inputType === "insertParagraph" || e.data === "\n" || e.data === "\r")
				) {
					e.preventDefault();
					e.stopPropagation();
				}
			});

			ta.addEventListener("keypress", (e) => {
				if (performance.now() < ctrl.suppressEnterUntil && e.key === "Enter" && !e.shiftKey) {
					e.preventDefault();
					e.stopPropagation();
				}
			});

			ta.addEventListener("input", (e) => {
				fitTextarea(ta);
				commitCallout({ body: ta.value, keepEmptyBodyLine: true, typed: () => typedInBody(e) });
				completer.update();
			});

			const saveAndInsertCalloutImages = async (files: File[]) => {
				const startEpoch = workspaceResetEpoch();
				const snippets: string[] = [];
				for (const file of files) {
					const saved = await saveImageAttachment(file, ctrl.filePath);
					if (workspaceResetEpoch() !== startEpoch) return;
					if (saved) snippets.push(saved.markdown);
				}
				if (!snippets.length || !root.isConnected || !ta.isConnected || ctrl.readMode || workspaceResetEpoch() !== startEpoch) return;
				const insert = snippets.join("\n");
				const curS = ta.selectionStart ?? ta.value.length;
				const curE = ta.selectionEnd ?? curS;
				ta.setRangeText(insert, curS, curE, "end");
				fitTextarea(ta);
				commitCallout({ body: ta.value, keepEmptyBodyLine: true });
				ta.focus();
			};

			ta.addEventListener("paste", (e) => {
				e.stopPropagation();
				const plainOnly = performance.now() < plainPasteUntil;
				plainPasteUntil = 0;
				if (plainOnly) return;

				const plain = e.clipboardData?.getData("text/plain") ?? "";
				const html = e.clipboardData?.getData("text/html") ?? "";
				const s = ta.selectionStart ?? 0;
				const end = ta.selectionEnd ?? s;

				// 0. Pasted screenshot / image file -> save to attachments & insert `![alt](path)`.
				const images = extractImageFiles(e.clipboardData);
				if (images.length && !tsvToMarkdownTable(plain)) {
					e.preventDefault();
					completer.close();
					void saveAndInsertCalloutImages(images);
					return;
				}

				// 1. URL-over-selection paste -> `[selected](url)`.
				if (end > s) {
					const wrapped = pasteUrlOverSelection(ta.value.slice(s, end), plain);
					if (wrapped) {
						e.preventDefault();
						completer.close();
						ta.setRangeText(wrapped, s, end, "end");
						fitTextarea(ta);
						commitCallout({ body: ta.value, keepEmptyBodyLine: true });
						return;
					}
				}

				const insideFence = fenced(ta.value).some(([a, b]) => s >= a && s <= b);
				if (insideFence) return;

				// 2. Multi-row tabular TSV -> GFM table.
				const tsv = tsvToMarkdownTable(plain);
				if (tsv) {
					e.preventDefault();
					completer.close();
					ta.setRangeText(tsv, s, end, "end");
					fitTextarea(ta);
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					return;
				}

				// 3. Rich HTML -> clean Markdown.
				if (html && looksLikeRichHtml(html)) {
					const md = htmlToMarkdown(html);
					if (md && md !== plain.trim()) {
						e.preventDefault();
						completer.close();
						ta.setRangeText(md, s, end, "end");
						fitTextarea(ta);
						commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					}
				}
			});

			ta.addEventListener("dragover", (e) => {
				const dt = e.dataTransfer;
				if (!dt || !Array.from(dt.types).includes("Files")) return;
				e.preventDefault();
				e.stopPropagation();
				dt.dropEffect = "copy";
			});

			ta.addEventListener("drop", (e) => {
				const images = extractImageFiles(e.dataTransfer);
				if (!images.length) return;
				e.preventDefault();
				e.stopPropagation();
				completer.close();
				void saveAndInsertCalloutImages(images);
			});

			ta.addEventListener("mousedown", (e) => pressedAgain(ta, e));

			ta.addEventListener("keydown", (e) => {
				if (e.isComposing || e.keyCode === 229) return;
				if (completer.handleKeyDown(e)) return;
				if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "v") {
					plainPasteUntil = performance.now() + 400;
					e.stopPropagation();
					return;
				}
				if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
					e.preventDefault();
					e.stopPropagation();
					completer.close();
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					runHistory(ctrl.view, e.shiftKey ? "redo" : "undo");
					return;
				}
				if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "y") {
					e.preventDefault();
					e.stopPropagation();
					completer.close();
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					runHistory(ctrl.view, "redo");
					return;
				}
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					completer.close();
					setPickerOpen(false);
					exitBelow();
					return;
				}
				if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
					ctrl.suppressEnterUntil = performance.now() + 80;
					e.preventDefault();
					e.stopPropagation();
					completer.close();
					setPickerOpen(false);
					exitBelow(true);
					return;
				}
				if (e.key === "ArrowUp" && !e.shiftKey && ta.selectionStart === 0 && caretOnFirstLine(ta)) {
					e.preventDefault();
					e.stopPropagation();
					completer.close();
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					titleInput.focus();
					titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
					return;
				}
				// Down on the last line goes on to the text below, as it does in any other paragraph.
				if (e.key === "ArrowDown" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && ta.selectionStart === ta.selectionEnd && caretOnLastRow(ta)) {
					e.stopPropagation();
					e.preventDefault();
					completer.close();
					setPickerOpen(false);
					exitBelow();
					return;
				}
				// The lines go in and out as in the document. The key went on to the page, to the bar between two panes.
				if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
					e.preventDefault();
					e.stopPropagation();
					const moved = indentLines(ta.value, ta.selectionStart, ta.selectionEnd, e.shiftKey ? "outdent" : "indent");
					if (!moved) return;
					ta.value = moved.text;
					ta.setSelectionRange(moved.from, moved.to);
					fitTextarea(ta);
					commitCallout({ body: ta.value, keepEmptyBodyLine: true });
					return;
				}
				// Smart Markdown list, task & nested callout/blockquote continuation inside the callout body!
				if (e.key === "Enter" && !e.shiftKey && ta.selectionStart === ta.selectionEnd) {
					const pos = ta.selectionStart;
					const lineStart = pos === 0 ? 0 : ta.value.lastIndexOf("\n", pos - 1) + 1;
					const lineEndRaw = ta.value.indexOf("\n", pos);
					const lineEnd = lineEndRaw < 0 ? ta.value.length : lineEndRaw;
					const lineText = ta.value.slice(lineStart, lineEnd);
					const col = pos - lineStart;
					const next = listEnter(lineText, col) ?? blockquoteEnter(lineText, col);
					if (next) {
						ctrl.suppressEnterUntil = performance.now() + 80;
						e.preventDefault();
						e.stopPropagation();
						// From the last one up, and before the line itself: the caret and the others stay where they are.
						for (const { from, to, insert } of numbersBelow(ta.value, [pos]).changes.reverse()) ta.setRangeText(insert, from, to, "preserve");
						if ("start" in next) {
							ta.setRangeText(`\n${next.start}`, pos, pos, "end");
						} else {
							ta.setRangeText("", lineStart + next.keep, lineEnd, "end");
						}
						fitTextarea(ta);
						commitCallout({ body: ta.value, keepEmptyBodyLine: true });
						return;
					}
				}
				e.stopPropagation();
			});

			ta.addEventListener("blur", (e) => {
				completer.close();
				const nextEl = e.relatedTarget instanceof Node ? e.relatedTarget : null;
				const stayInCallout = Boolean(nextEl && root.contains(nextEl));
				// Under a menu its last empty line stays: taken away then, it was what Undo in the menu brought back.
				const borrowed = onlyBorrowed(e.relatedTarget);
				commitCallout({ body: ta.value, keepEmptyBodyLine: stayInCallout || borrowed });
				if (stayInCallout) return;
				// Defer preview swap by 1 frame so clicking a line below the callout lands on the exact clicked line first!
				onceGone(root, () => ctrl.bodyTextarea === ta && ctrl.closeBodyEditor(borrowed));
			});

			ctrl.bodyTextarea = ta;
			bodyEl.appendChild(ta);

			const focusNow = () => {
				if (!ta.isConnected || ctrl.bodyTextarea !== ta) return;
				fitTextarea(ta);
				placeCaret(ta);
				focusBox(ta, typeof target === "object" ? target.y : null);
			};
			if (root.isConnected) focusNow();
			else requestAnimationFrame(focusNow);
		};

		ctrl.syncAll = () => {
			root.className = `cm-md-callout tone-${ctrl.parsed.spec.tone}${ctrl.folded ? " is-folded" : ""}${ctrl.readMode ? " is-read" : ""}`;
			root.dataset.calloutType = ctrl.parsed.spec.type;
			iconEl.textContent = ctrl.parsed.spec.icon;
			typeBtn.disabled = ctrl.readMode;
			typeBtn.title = ctrl.readMode ? ctrl.parsed.spec.label : `Type: ${ctrl.parsed.spec.label} — click to change`;
			typeBtn.setAttribute("aria-expanded", !ctrl.readMode && ctrl.pickerOpen ? "true" : "false");

			titleSpan.hidden = !ctrl.readMode;
			if (ctrl.readMode) {
				appMade(titleSpan).innerHTML = renderInlineHtml(ctrl.parsed.title, ctrl.filePath, true);
				hydrateImagesInElement(titleSpan, ctrl.filePath);
				hydrateMathInElement(titleSpan);
				for (const link of titleSpan.querySelectorAll("a")) link.classList.add("cm-md-link");
				for (const code of titleSpan.querySelectorAll("code")) code.classList.add("cm-md-code");
			}

			titleInput.hidden = ctrl.readMode;
			if (!ctrl.selfDispatching && titleInput.value !== ctrl.parsed.title) {
				if (document.activeElement === titleInput) boxSays(titleInput, ctrl.parsed.title, cursorIn(false), ctrl.outside);
				else titleInput.value = ctrl.parsed.title;
			}
			titleInput.placeholder = ctrl.parsed.spec.label;

			actionsEl.hidden = ctrl.readMode;
			foldableBtn.textContent = ctrl.parsed.fold === "+" ? "Fold: open" : ctrl.parsed.fold === "-" ? "Fold: shut" : "Foldable";
			foldableBtn.title = "Cycle collapsible state (always open → collapsible open → collapsible closed)";

			const hasFold = Boolean(ctrl.parsed.fold);
			foldBtn.hidden = !hasFold;
			if (hasFold) {
				foldBtn.textContent = ctrl.folded ? "\ueab6" : "\ueab4";
				foldBtn.setAttribute("aria-label", ctrl.folded ? "Expand callout" : "Collapse callout");
			}

			renderPicker();

			const showBody = !ctrl.folded && (!ctrl.readMode || Boolean(ctrl.bodyMarkdown.trim()));
			bodyEl.style.display = showBody ? "" : "none";

			if (ctrl.editingBody && ctrl.bodyTextarea?.isConnected) {
				if (!ctrl.selfDispatching && ctrl.bodyTextarea.value !== ctrl.bodyMarkdown) {
					boxSays(ctrl.bodyTextarea, ctrl.bodyMarkdown, cursorIn(true), ctrl.outside);
					fitTextarea(ctrl.bodyTextarea);
				}
			} else {
				renderBodyPreview();
			}
		};

		const places = () => {
			const { doc } = ctrl.view.state;
			const lines: string[] = [];
			for (let n = ctrl.startLine; n <= ctrl.endLine && n <= doc.lines; n++) lines.push(doc.line(n).text);
			return calloutPlaces(lines, ctrl.linePrefix);
		};

		/** The place of the text's cursor in the callout's text or its title, or null when it is not in there. */
		const cursorIn = (body: boolean) => {
			const { head } = ctrl.view.state.selection.main;
			const place = head >= ctrl.from && head <= ctrl.to ? places().at(head - ctrl.from) : null;
			return place?.body === body ? place.at : null;
		};

		// Programmatic focus entrypoint (e.g. after inserting a callout from Palette, template, or Enter on header).
		root.__liveCalloutFocus = (pos, opts) => {
			if (ctrl.readMode) return false;
			if (pos < ctrl.from || pos > ctrl.to) return false;
			if (opts?.suppressEnter) ctrl.suppressEnterUntil = performance.now() + 80;
			const held = opts?.held;
			if (held?.on === "title" || held?.on === "body") {
				if (held.on === "body") ctrl.openBodyEditor({ cursorOffset: held.from });
				const box = held.on === "body" ? ctrl.bodyTextarea : titleInput;
				if (!box) return false;
				box.focus({ preventScroll: held.on === "body" });
				box.value = held.value;
				box.setSelectionRange(held.from, held.to);
				if (box === ctrl.bodyTextarea) fitTextarea(box);
				return true;
			}
			const doc = ctrl.view.state.doc;
			const clamped = Math.min(pos, doc.length);
			const line = doc.lineAt(clamped);
			const place = places().at(clamped - ctrl.from);
			// The end of what is to be chosen, when the same box holds it.
			const end = opts?.to === undefined || opts.to > ctrl.to ? place : places().at(opts.to - ctrl.from);
			if (opts?.to !== undefined && !place.body) {
				titleInput.focus();
				titleInput.setSelectionRange(place.at, end.body ? place.at : end.at);
			} else if (line.number === ctrl.startLine && ctrl.endLine === ctrl.startLine) {
				titleInput.focus();
				titleInput.select();
			} else if (line.number === ctrl.startLine) {
				titleInput.focus();
				titleInput.setSelectionRange(titleInput.value.length, titleInput.value.length);
			} else {
				ctrl.openBodyEditor({ cursorOffset: place.at });
				if (opts?.to !== undefined) ctrl.bodyTextarea?.setSelectionRange(place.at, end.at);
			}
			showBox(root, clamped - ctrl.from);
			return true;
		};

		/** The title or the text, whichever has the keyboard. */
		const boxInUse = () => (document.activeElement === titleInput ? titleInput : ctrl.bodyTextarea && document.activeElement === ctrl.bodyTextarea ? ctrl.bodyTextarea : null);

		root.__liveFrom = () => ctrl.from;

		root.__livePlace = (at) => {
			const place = places().at(at);
			if (place.body && ctrl.editingBody && ctrl.bodyTextarea?.isConnected) return lineInBox(ctrl.bodyTextarea, place.at);
			const drawn = bodyEl.getBoundingClientRect();
			// Folded, it has no text to be seen.
			if (!place.body || !drawn.height) return (document.activeElement === titleInput ? titleInput : headEl).getBoundingClientRect();
			// Drawn, it is about as far down as its line is in the text.
			const [line, lines] = [ctrl.bodyMarkdown.slice(0, place.at).split("\n").length - 1, ctrl.bodyMarkdown.split("\n").length];
			return new DOMRect(drawn.left, drawn.top + (drawn.height * line) / lines, drawn.width, drawn.height / lines);
		};

		root.__liveHeld = () => {
			const box = boxInUse();
			return box && { on: box === titleInput ? "title" : "body", value: box.value, from: box.selectionStart ?? 0, to: box.selectionEnd ?? 0 };
		};

		root.__liveChosen = () => {
			const box = boxInUse();
			if (!box) return null;
			const body = box !== titleInput;
			const of = places();
			// A place in an empty line at its end that is not written, or in a text it has not yet, is at the callout's own end.
			const place = (at: number) => Math.min(ctrl.to, ctrl.from + of.from(body, at));
			return { from: place(box.selectionStart ?? 0), to: place(box.selectionEnd ?? 0) };
		};

		// --- Header interactions ---
		typeBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		typeBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (ctrl.readMode) return;
			setPickerOpen(!ctrl.pickerOpen);
		});
		typeBtn.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && ctrl.pickerOpen) {
				e.preventDefault();
				e.stopPropagation();
				setPickerOpen(false);
				typeBtn.focus();
			}
		});

		titleInput.addEventListener("mousedown", (e) => e.stopPropagation());
		const typedInTitle = watchTyping(titleInput);
		titleInput.addEventListener("input", (e) => {
			commitCallout({ title: titleInput.value, keepEmptyBodyLine: true, typed: () => typedInTitle(e) });
		});
		titleInput.addEventListener("keydown", (e) => {
			if (e.isComposing || e.keyCode === 229) return;
			if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "z") {
				e.preventDefault();
				e.stopPropagation();
				commitCallout({ title: titleInput.value });
				runHistory(ctrl.view, e.shiftKey ? "redo" : "undo");
				return;
			}
			if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "y") {
				e.preventDefault();
				e.stopPropagation();
				commitCallout({ title: titleInput.value });
				runHistory(ctrl.view, "redo");
				return;
			}
			if (e.key === "ArrowUp" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				setPickerOpen(false);
				commitCallout({ title: titleInput.value, keepEmptyBodyLine: false });
				exitAbove();
				return;
			}
			if (e.key === "Enter" || e.key === "ArrowDown") {
				if (e.key === "Enter") ctrl.suppressEnterUntil = performance.now() + 80;
				e.preventDefault();
				e.stopPropagation();
				commitCallout({ title: titleInput.value, keepEmptyBodyLine: true });
				ctrl.openBodyEditor(e.key === "Enter");
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				setPickerOpen(false);
				commitCallout({ title: titleInput.value, keepEmptyBodyLine: false });
				exitBelow();
				return;
			}
			e.stopPropagation();
		});
		titleInput.addEventListener("blur", (e) => {
			const nextEl = e.relatedTarget instanceof Node ? e.relatedTarget : null;
			const stayInCallout = Boolean(nextEl && root.contains(nextEl));
			const borrowed = onlyBorrowed(e.relatedTarget);
			commitCallout({ title: titleInput.value, keepEmptyBodyLine: stayInCallout || borrowed || ctrl.editingBody });
			if (borrowed) onceGone(root, () => root.isConnected && commitCallout({ title: titleInput.value, keepEmptyBodyLine: ctrl.editingBody }));
		});

		foldableBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		foldableBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (ctrl.readMode) return;
			const nextFold: "+" | "-" | null = ctrl.parsed.fold === null ? "+" : ctrl.parsed.fold === "+" ? "-" : null;
			ctrl.folded = nextFold === "-";
			setCalloutFold(foldKey(), ctrl.folded);
			commitCallout({ fold: nextFold, keepEmptyBodyLine: ctrl.editingBody });
		});

		rawBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		rawBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (ctrl.readMode) return;
			setPickerOpen(false);
			if (ctrl.editingBody) ctrl.closeBodyEditor(true);
			const fromPos = Math.min(ctrl.from, ctrl.view.state.doc.length);
			const toPos = Math.min(ctrl.to, ctrl.view.state.doc.length);
			ctrl.view.focus();
			ctrl.view.dispatch({
				effects: setRawEditBlockEffect.of({ from: fromPos, to: toPos }),
				selection: EditorSelection.cursor(fromPos),
				scrollIntoView: true,
			});
		});

		foldBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		foldBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			ctrl.folded = !ctrl.folded;
			setCalloutFold(foldKey(), ctrl.folded);
			ctrl.syncAll();
		});

		// --- Body click, drag-drop & hover ---
		bodyEl.addEventListener("dragover", (e) => {
			if (ctrl.readMode) return;
			const dt = e.dataTransfer;
			if (!dt || !Array.from(dt.types).includes("Files")) return;
			e.preventDefault();
			e.stopPropagation();
			dt.dropEffect = "copy";
		});
		bodyEl.addEventListener("drop", (e) => {
			if (ctrl.readMode) return;
			const images = extractImageFiles(e.dataTransfer);
			if (!images.length) return;
			e.preventDefault();
			e.stopPropagation();
			const startEpoch = workspaceResetEpoch();
			const startFile = ctrl.filePath;
			void (async () => {
				const snippets: string[] = [];
				for (const file of images) {
					if (workspaceResetEpoch() !== startEpoch || ctrl.filePath !== startFile || !root.isConnected || ctrl.readMode) return;
					const saved = await saveImageAttachment(file, startFile);
					if (workspaceResetEpoch() !== startEpoch || ctrl.filePath !== startFile || !root.isConnected || ctrl.readMode) return;
					if (saved) snippets.push(saved.markdown);
				}
				if (!snippets.length || !root.isConnected || ctrl.readMode || workspaceResetEpoch() !== startEpoch || ctrl.filePath !== startFile) return;
				const base = ctrl.bodyTextarea ? ctrl.bodyTextarea.value : ctrl.bodyMarkdown;
				const nextBody = base.trim() ? `${base.replace(/\n+$/, "")}\n\n${snippets.join("\n")}` : snippets.join("\n");
				commitCallout({ body: nextBody, keepEmptyBodyLine: ctrl.editingBody });
			})();
		});

		/** The title is a box in Live. In Read it has links, tags and pictures as the text below it has. */
		const onWords = (kind: "mousedown" | "click" | "mouseover" | "mouseout", told: (e: MouseEvent) => void) => {
			for (const words of [titleSpan, bodyEl]) words.addEventListener(kind, told);
		};
		onWords("mousedown", (e) => {
			if (e.button !== 0) return;
			const target = e.target as HTMLElement | null;
			if (target?.closest("input[type='checkbox'], .cm-callout-body-input, summary")) {
				e.stopPropagation();
				return;
			}
			const cb = ctrl.view.state.facet(liveCallbacksFacet);
			const anchor = target?.closest<HTMLAnchorElement>("a[href]");
			const tag = target?.closest<HTMLElement>(".md-tag");
			const img = target?.closest<HTMLImageElement>("img");
			if (anchor && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (tag && !e.altKey) {
				e.preventDefault();
				e.stopPropagation();
				const label = tag.dataset.tag ?? tag.textContent?.trim() ?? "";
				if (label) cb?.onTagClick(label);
				return;
			}
			if (img && !e.altKey && img.src) {
				e.preventDefault();
				e.stopPropagation();
				cb?.onOpenImageLightbox({ src: img.src, alt: img.alt || "" });
				return;
			}
			if (ctrl.readMode) return;
			e.preventDefault();
			e.stopPropagation();
			const place = placeClicked(bodyEl, e, ctrl.bodyMarkdown);
			ctrl.openBodyEditor(place === null ? true : { cursorOffset: place, y: e.clientY });
			openedByPress(ctrl.bodyTextarea, place, e);
		});

		onWords("click", (e) => {
			const anchor = (e.target instanceof Element ? e.target : null)?.closest<HTMLAnchorElement>("a[href]");
			if (!anchor) return;
			e.preventDefault();
			e.stopPropagation();
			if (!e.altKey) {
				followRenderedAnchor(anchor, ctrl.view.state.facet(liveCallbacksFacet));
			}
		});

		onWords("mouseover", (e) => {
			const anchor = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
			if (anchor) ctrl.view.state.facet(liveCallbacksFacet)?.onHoverLink(hoverTargetForAnchor(anchor));
		});
		onWords("mouseout", (e) => {
			const anchor = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
			if (anchor) ctrl.view.state.facet(liveCallbacksFacet)?.onHoverLeave();
		});

		ctrl.syncAll();
		return root;
	}

	destroy(dom: HTMLElement) {
		const ctrl = (dom as CalloutDomElement).__calloutCtrl;
		ctrl?.view.plugin(boxesFollowed)?.leaves(dom as CalloutDomElement, CalloutWidget);
		ctrl?.bodyCompleter?.dispose();
		ctrl?.disposeOutsideClick();
	}

	ignoreEvent() {
		return true;
	}
}
