// What is looked for in the reading view. A line that is only wrapped in the file goes on there where the one above it ends
// (cmFlow.ts), so a blank that was typed is found at such an end as well. CodeMirror looks for a pattern then, and the
// find bar has what was typed.
import { getSearchQuery, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { readOnlyModeFacet } from "./cmFlow";

/** What was typed, by the query that is made of it. One that somebody typed is its own. */
const typed = new WeakMap<SearchQuery, SearchQuery>();
/** A query as the find bar has it. */
export const asTyped = (query: SearchQuery): SearchQuery => typed.get(query) ?? query;
/** Says that somebody typed it, with the switches that they pressed. */
export const wasTyped = (query: SearchQuery): SearchQuery => (typed.set(query, query), query);

/** The end of a line, with the marks of the quotes that the next one is in. */
const LINE_END = /[^\S\n]*\n[^\S\n]*(?:>[^\S\n]*)*/g;
/** A blank, or such an end. */
const BLANK = "(?:[^\\S\\n]|[^\\S\\n]*\\n[^\\S\\n]*(?:>[^\\S\\n]*)*)";
const LETTER = "[\\p{L}\\p{M}\\p{N}_]";

/** The query that finds this where it is read. A pattern that somebody typed is their own, and so is one word. */
function overLines(query: SearchQuery): SearchQuery {
	const { search, wholeWord } = query;
	if (query.regexp || !/\s/.test(search)) return query;
	const pattern = search.split(/\s/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(BLANK);
	const isLetter = (at: number) => wholeWord && new RegExp(LETTER, "u").test([...search].at(at)!);
	// A pattern for whole words is written out: the search ended at the first match that was none.
	const made = new SearchQuery({ search: `${isLetter(0) ? `(?<!${LETTER})` : ""}${pattern}${isLetter(-1) ? `(?!${LETTER})` : ""}`, replace: query.replace, caseSensitive: query.caseSensitive, literal: true, regexp: true });
	typed.set(made, query);
	return made;
}

/** What is chosen is looked for as the page shows it, on one line, and with the switches that were pressed and not those of the pattern. */
function chosen(state: EditorState, query: SearchQuery): SearchQuery {
	const last = typed.get(getSearchQuery(state));
	const { caseSensitive, regexp, wholeWord } = last ?? query;
	return new SearchQuery({ search: state.facet(readOnlyModeFacet) ? query.search.replace(LINE_END, " ") : query.search, replace: query.replace, caseSensitive, regexp, wholeWord, literal: true });
}

/** Makes of each query the one that fits the view, wherever it comes from: the bar, or CodeMirror with what is chosen. */
export const findsOverLines: Extension = EditorState.transactionExtender.of((tr) => {
	const asked = tr.effects.findLast((effect) => effect.is(setSearchQuery))?.value as SearchQuery | undefined;
	if (!asked) return null;
	const query = typed.has(asked) ? asTyped(asked) : chosen(tr.startState, asked);
	const wanted = tr.startState.facet(readOnlyModeFacet) ? overLines(query) : query;
	return wanted.eq(asked) ? null : { effects: setSearchQuery.of(wanted) };
});

/** Looks for the same again, once the Live view has become the reading view or the other way round. */
export function lookAnew(view: EditorView) {
	const query = asTyped(getSearchQuery(view.state));
	if (query.search) view.dispatch({ effects: setSearchQuery.of(wasTyped(query)) });
}
