// Find and replace in a document: the bar a table has, in place of CodeMirror's own, with how many matches there are
// and which one this is. The finding itself, its marks and its keys are CodeMirror's.
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorSelection, StateEffect, type EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView, runScopeHandlers, type Panel, type ViewUpdate } from "@codemirror/view";
import { displayKey } from "../keys";
import { ICON } from "../icons";
import { asTyped, wasTyped } from "./cmFindOverLines";
import { fromOutside, openBox, searchBegunField, searchBegunHere } from "./cmBoxState";
import "./findBar.css";

/** Whether a press on the find bar is one on something of it: not on a button that can do nothing now, nor beside them. */
export const isForTheBar = (target: EventTarget | null): boolean =>
	target instanceof Element && target.closest<HTMLButtonElement>("textarea, button")?.disabled === false;

/** Opens the bar's second half: what to put in place of a match. */
const showReplace = StateEffect.define<null>();

/** More than these are not counted: "999+". */
const MOST_COUNTED = 999;

/** Which match the selection is, from 1 (0 when it is on none), and how many there are. */
export function matchCount(state: EditorState, query: SearchQuery): { at: number; of: number; more: boolean } {
	if (!query.search || !query.valid) return { at: 0, of: 0, more: false };
	const { from, to } = state.selection.main;
	const cursor = query.getCursor(state);
	let at = 0;
	let of = 0;
	for (let next = cursor.next(); !next.done; next = cursor.next()) {
		if (of === MOST_COUNTED) return { at, of, more: true };
		of += 1;
		if (next.value.from === from && next.value.to === to) at = of;
	}
	return { at, of, more: false };
}

function button(className: string, title: string, run: () => void, face: { icon?: keyof typeof ICON; text?: string }): HTMLButtonElement {
	const el = document.createElement("button");
	el.type = "button";
	el.className = className;
	el.title = title;
	el.setAttribute("aria-label", title.replace(/ \([^)]*\)$/, ""));
	if (face.icon) {
		const glyph = document.createElement("span");
		glyph.className = "codicon-glyph";
		glyph.setAttribute("aria-hidden", "true");
		glyph.textContent = ICON[face.icon];
		el.append(glyph);
	} else el.textContent = face.text ?? "";
	el.addEventListener("click", run);
	return el;
}

/** One line high, and as high as what is pasted into it, up to four: a box of one line joined two lines, and found neither. */
const fit = (el: HTMLTextAreaElement) => (el.rows = Math.min(4, el.value.split("\n").length));

function field(name: string, placeholder: string): HTMLTextAreaElement {
	const el = document.createElement("textarea");
	el.rows = 1;
	el.name = name;
	el.className = "table-find-input";
	el.placeholder = placeholder;
	el.setAttribute("aria-label", name === "search" ? "Find" : "Replace with");
	el.autocomplete = "off";
	el.spellcheck = false;
	return el;
}

export function cmFindPanel(view: EditorView): Panel {
	const dom = document.createElement("div");
	dom.className = "cm-search table-find-bar cm-find-bar";
	dom.setAttribute("role", "search");
	dom.setAttribute("aria-label", "Find in the document");

	const find = field("search", "Find in document…");
	find.setAttribute("main-field", "true");
	const count = document.createElement("span");
	count.className = "table-find-count";
	count.setAttribute("role", "status");
	const replace = field("replace", "Replace with…");

	/** Looks for what the bar has now. Gives the query that finds it in this view, or nothing where it is looked for already. */
	const commit = (): SearchQuery | null => {
		const query = wasTyped(new SearchQuery({
			search: find.value,
			replace: replace.value,
			caseSensitive: caseBtn.ariaPressed === "true",
			wholeWord: wordBtn.ariaPressed === "true",
			regexp: regexBtn.ariaPressed === "true",
			literal: true,
		}));
		if (query.eq(asTyped(getSearchQuery(view.state)))) return null;
		view.dispatch({ effects: setSearchQuery.of(query) });
		return getSearchQuery(view.state);
	};
	/** What was selected where the search was begun, or gone on with by hand, and whether that is in a drawn table or callout. */
	let begun = view.state.selection.main;
	let inBox = view.state.field(searchBegunField, false);
	let looking = false;
	const goTo = (spec: TransactionSpec) => {
		looking = true;
		try {
			view.dispatch(spec);
		} finally {
			looking = false;
		}
	};
	/**
	 * What is typed is looked for at once, from where the search was begun on, and shown: the keyboard stays in the box.
	 * Where it is nowhere the search is back where it was begun. "gone" stood at the "go" found on the way, and with the
	 * bar closed the next word was written over it.
	 */
	const look = () => {
		fit(find);
		const query = commit();
		if (!query) return;
		const { from } = begun;
		const found = !query.search || !query.valid ? undefined : [query.getCursor(view.state, from).next(), query.getCursor(view.state).next()].find((next) => !next.done)?.value;
		if (!found) {
			if (!begun.eq(view.state.selection.main)) goTo({ selection: begun, effects: [EditorView.scrollIntoView(begun, { y: "nearest" }), ...(inBox ? [searchBegunHere.of(null)] : [])], userEvent: "select.search" });
			return;
		}
		// All of it, with some room beside it: a row of a table is one long line, and showed the first two letters.
		const whole = EditorSelection.range(found.to, found.from);
		goTo({ selection: { anchor: found.from, head: found.to }, effects: EditorView.scrollIntoView(whole, { y: "center", xMargin: 40 }), userEvent: "select.search" });
	};
	const toggle = (text: string, title: string) => {
		const el = button("table-find-toggle", title, () => {
			el.ariaPressed = el.ariaPressed === "true" ? "false" : "true";
			look();
		}, { text });
		el.ariaPressed = "false";
		return el;
	};
	const caseBtn = toggle("Aa", "Match case");
	const wordBtn = toggle("ab", "Match whole word");
	const regexBtn = toggle(".*", "Use regular expression");
	const previous = button("icon-btn table-find-icon-btn", "Previous match (Shift+Enter)", () => findPrevious(view), { icon: "arrow-up" });
	const next = button("icon-btn table-find-icon-btn", "Next match (Enter)", () => findNext(view), { icon: "arrow-down" });
	const one = button("table-find-btn", "Replace this match (Enter)", () => (replaceNext(view), toTheText()), { text: "Replace" });
	const all = button("table-find-btn", `Replace all matches (${displayKey("ctrl+enter")})`, () => (replaceAll(view), toTheText()), { text: "Replace all" });
	/**
	 * With no match left these have nothing to do, and the keyboard was on nothing: Ctrl+Z did not take back what was
	 * replaced. It goes to where the last one was, also in a cell: the next letter was a paragraph under the table.
	 */
	const toTheText = () => {
		if (!one.disabled) return;
		view.focus();
		view.dispatch({ effects: openBox.of(view.state.selection.main.head) });
	};
	const close = button("icon-btn table-find-icon-btn table-find-close", "Close (Escape)", () => {
		const writing = document.activeElement?.closest(".cm-md-table-card, .cm-md-callout");
		closeSearchPanel(view);
		if (!writing) view.focus();
	}, { icon: "close" });
	// It takes no keyboard: what was being written in a cell went on over the last match, elsewhere.
	close.addEventListener("mousedown", (e) => e.preventDefault());

	const second = document.createElement("div");
	second.className = "table-find-group cm-find-second";
	second.append(replace, one, all);
	const chevron = button("icon-btn table-find-icon-btn", "Show replace", () => showSecond(Boolean(second.hidden)), { icon: "chevron-right" });
	const showSecond = (shown: boolean) => {
		// A document that is only read has nothing to replace: the same document can be read now and written then.
		chevron.hidden = view.state.readOnly;
		second.hidden = !shown || view.state.readOnly;
		chevron.ariaExpanded = shown ? "true" : "false";
		chevron.title = shown ? "Hide replace" : "Show replace";
		chevron.ariaLabel = chevron.title;
		chevron.firstElementChild!.textContent = ICON[shown ? "chevron-down" : "chevron-right"];
	};
	const first = document.createElement("div");
	first.className = "table-find-group";
	first.append(chevron, find, count, previous, next, caseBtn, wordBtn, regexBtn);
	dom.append(first, close, second);
	showSecond(false);

	const take = (inUse: SearchQuery) => {
		const query = asTyped(inUse);
		if (find.value !== query.search) find.value = query.search;
		if (replace.value !== query.replace) replace.value = query.replace;
		fit(find);
		fit(replace);
		caseBtn.ariaPressed = String(query.caseSensitive);
		wordBtn.ariaPressed = String(query.wholeWord);
		regexBtn.ariaPressed = String(query.regexp);
	};
	const tell = (state: EditorState) => {
		const query = getSearchQuery(state);
		const { at, of, more } = matchCount(state, query);
		const wrong = Boolean(query.search) && !query.valid;
		count.textContent = !query.search ? "" : wrong ? "Invalid regex" : of ? `${at || "?"}/${of}${more ? "+" : ""}` : "0/0";
		count.className = wrong ? "table-find-err" : "table-find-count";
		count.classList.toggle("empty", Boolean(query.search) && !of);
		find.classList.toggle("invalid", wrong);
		find.setAttribute("aria-invalid", String(wrong));
		previous.disabled = next.disabled = one.disabled = all.disabled = !of;
	};
	find.addEventListener("input", look);
	replace.addEventListener("input", () => (fit(replace), void commit()));
	dom.addEventListener("keydown", (e) => {
		if (e.isComposing) return;
		if (runScopeHandlers(view, e, "search-panel")) return e.preventDefault();
		// "Replace" keeps the keyboard while there is more to replace. From a button undo is the text's, as in a table's bar.
		if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key) && e.target !== find && e.target !== replace && runScopeHandlers(view, e, "editor")) return e.preventDefault();
		// Tab goes from the one box to the other, as in VS Code: the buttons between have keys of their own.
		if (e.key === "Tab" && !second.hidden && e.target === (e.shiftKey ? replace : find)) return e.preventDefault(), (e.shiftKey ? find : replace).select();
		// The document is what comes after the bar, and a key typed there would write over the match that is selected in it.
		if (e.key === "Tab" && !e.shiftKey && e.target === [...dom.querySelectorAll<HTMLElement>("textarea, button")].filter((el) => el.offsetParent && !el.matches(":disabled")).at(-1)) return e.preventDefault(), find.select();
		if (e.key !== "Enter") return;
		if (e.target === find) (e.preventDefault(), (e.shiftKey ? findPrevious : findNext)(view));
		else if (e.target === replace) (e.preventDefault(), (e.ctrlKey || e.metaKey ? replaceAll : replaceNext)(view));
	});
	// The second press of a double-click on "Replace", with nothing left to replace, was one on nothing, and took the keyboard there.
	dom.addEventListener("mousedown", (e) => void (isForTheBar(e.target) || e.preventDefault()));
	take(getSearchQuery(view.state));
	tell(view.state);

	return {
		dom,
		top: true,
		mount: () => find.select(),
		update(update: ViewUpdate) {
			let asked = false;
			for (const tr of update.transactions) {
				for (const effect of tr.effects) {
					if (effect.is(setSearchQuery)) (take(effect.value), (asked = true));
					if (effect.is(showReplace)) showSecond(true);
				}
			}
			if (!looking && update.transactions.some((tr) => tr.selection && !tr.annotation(fromOutside))) [begun, inBox] = [update.state.selection.main, update.state.field(searchBegunField, false)];
			else if (update.docChanged) begun = begun.map(update.changes);
			if (update.startState.readOnly !== update.state.readOnly) showSecond(false);
			if (asked || update.docChanged || update.selectionSet) tell(update.state);
		},
	};
}

/** Opens the find bar. With replace, to the replace box only from the find box, as in VS Code and a table: from the text, what is typed next is searched for. */
export function openFind(view: EditorView, replace: boolean): boolean {
	const box = (name: string) => view.dom.querySelector<HTMLTextAreaElement>(`.cm-search textarea[name='${name}']`);
	const toReplace = Boolean(box("search")) && document.activeElement === box("search");
	openSearchPanel(view);
	if (replace && !view.state.readOnly) {
		view.dispatch({ effects: showReplace.of(null) });
		if (toReplace) box("replace")?.select();
	}
	return true;
}
