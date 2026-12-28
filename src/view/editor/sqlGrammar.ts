// Monaco's colours for SQL, with one thing more. A data source of SQL may open with a comment and a few directives in
// STARLIMS's way: the comment ends at a `;`, and nothing closes it with `*/`. SQL's own rule waited for that to the end
// of the file, and the whole data source was drawn as a comment (ADR 0038 says why the file has one mode).
import type * as monaco from "monaco-editor/editor/editor.api";
import { language as sql } from "monaco-editor/languages/definitions/sql/sql";

/** A comment is over at `*` and `/`, and also where a line that ends in `;` is followed by one that begins with a directive. */
export const SQL_GRAMMAR: monaco.languages.IMonarchLanguage = {
	...sql,
	tokenizer: {
		...sql.tokenizer,
		comment: [
			[/[^*/;]+/, "comment"],
			[/\*\//, { token: "comment.quote", next: "@pop" }],
			[/;\s*$/, { token: "comment", switchTo: "@commentAfterStop" }],
			[/./, "comment"],
		],
		commentAfterStop: [
			[/^\s*:(?=[A-Za-z])/, { token: "delimiter", next: "@pop" }],
			[/\*\//, { token: "comment.quote", next: "@pop" }],
			[/(?=.)/, { token: "comment", switchTo: "@comment" }],
		],
	},
};
