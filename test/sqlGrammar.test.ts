// The colours of SQL, asked of Monaco's own tokenizer.
import { expect, test } from "bun:test";
import { compile } from "monaco-editor/editor/standalone/common/monarch/monarchCompile";
import { MonarchTokenizer } from "monaco-editor/editor/standalone/common/monarch/monarchLexer";
import { SQL_GRAMMAR } from "../src/view/editor/sqlGrammar";

const settings = { getValue: () => 20_000, onDidChangeConfiguration: () => ({ dispose() {} }) };
const tokenizer = new (MonarchTokenizer as any)({}, {}, "sql", compile("sql", SQL_GRAMMAR), settings);

/** For each line whether it is drawn as a comment: from its first letter to its last, in part, or not at all. */
function comments(text: string): ("whole" | "part" | "none")[] {
	let state = tokenizer.getInitialState();
	return text.split("\n").map((line) => {
		const { tokens, endState } = tokenizer.tokenize(line, true, state);
		state = endState;
		const drawn = tokens.map((token: { type: string }) => token.type).filter((type: string) => type && !type.startsWith("white"));
		return drawn.length && drawn.every((type: string) => type.startsWith("comment")) ? "whole" : drawn.some((type: string) => type.startsWith("comment")) ? "part" : "none";
	});
}

test("a data source's header comment ends where its directives begin, not at the end of the file", () => {
	expect(comments("/* The readings of a station, the newest first;\n:PARAMETERS sStationNo := \"\";\nSELECT READING_ID\nFROM GN_READINGS")).toEqual(["whole", "none", "none", "none"]);
	// Of several lines, with a line between, and set in.
	expect(comments("/* The readings\n   of a station; by day;\n\n  :DSN := DATABASE;\nSELECT 1")).toEqual(["whole", "whole", "none", "none", "none"]);
});

test("a comment of SQL's own ends at its mark, whatever is in it", () => {
	expect(comments("/* Before:\nSELECT 1;\nSELECT 2;\n*/\nSELECT 3")).toEqual(["whole", "whole", "whole", "whole", "none"]);
	expect(comments("/* one; two */ SELECT 1;\nSELECT :id; /* the :id;\n   of a gauge */\nSELECT 2")).toEqual(["part", "part", "whole", "none"]);
	expect(comments("-- :PARAMETERS;\nSELECT ';' -- a; b;\n:x")).toEqual(["whole", "part", "none"]);
});
