// Monaco's colours for SQL, with one thing more. A data source of SQL may open with a comment and a few directives in
// STARLIMS's way: the comment ends at a `;`, and nothing closes it with `*/`. SQL's own rule waited for that to the end
// of the file, and the whole data source was drawn as a comment (ADR 0038 says why the file has one mode).
import type * as monaco from "monaco-editor/editor/editor.api";
import { language as sql } from "monaco-editor/languages/definitions/sql/sql";

/** The directives that a data source opens with. Any other word after a colon is a line of a script that a comment quotes. */
const DIRECTIVE = /^\s*:(?=(?:PARAMETERS|DEFAULT|DECLARE|INCLUDE|DSN|TABLENAME|NULLASBLANK|INVARIANTDATECOLUMNS)\b)/;
/** How the SQL of a data source begins. "With the newest first" is a sentence. */
const STATEMENT = "\\s*\\(*\\s*(?:(?:SELECT|INSERT|UPDATE|DELETE|MERGE|EXEC|EXECUTE)\\b|WITH(?:\\s+\\w+)?\\s*(?:\\(|AS\\b|$))";

/**
 * A comment is over at `*` and `/`, and also where a line that ends in `;` is followed by one that begins with a directive.
 * One whose first line has its only `;` at the end is taken for a header of STARLIMS's, and is over where SQL or another
 * comment follows it as well. A line is all that is seen here: whether a `*` and `/` comes further down is not known.
 */
export const SQL_GRAMMAR: monaco.languages.IMonarchLanguage = {
	...sql,
	tokenizer: {
		...sql.tokenizer,
		comments: [[new RegExp(`/\\*(?!.*\\*/|${STATEMENT})(?=[^;]*;\\s*$)`), { token: "comment.quote", next: "@header" }], ...sql.tokenizer.comments!],
		header: [
			[/[^;]+/, "comment"],
			[/;\s*$/, { token: "comment", switchTo: "@afterHeader" }],
		],
		afterHeader: [
			[/^\s+$/, "white"],
			[new RegExp(`^(?=${STATEMENT}|\\s*(?:/\\*|--))`), { token: "white", next: "@pop" }],
			[/(?=.)/, { token: "comment", switchTo: "@commentAfterStop" }],
		],
		comment: [
			[/[^*/;]+/, "comment"],
			[/\*\//, { token: "comment.quote", next: "@pop" }],
			[/;\s*$/, { token: "comment", switchTo: "@commentAfterStop" }],
			[/./, "comment"],
		],
		commentAfterStop: [
			[DIRECTIVE, { token: "delimiter", next: "@pop" }],
			[/\*\//, { token: "comment.quote", next: "@pop" }],
			[/(?=.)/, { token: "comment", switchTo: "@comment" }],
		],
	},
};
