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

test("a header comment of one line ends at its stop, also where the SQL follows it at once", () => {
	expect(comments("/* The readings of a gauge;\nSELECT READING_ID\nFROM GN_READINGS")).toEqual(["whole", "none", "none"]);
	expect(comments("/* The readings of a gauge;  \n\n  \n\t(SELECT READING_ID\nFROM GN_READINGS)")).toEqual(["whole", "none", "none", "none", "none"]);
	expect(comments(":PARAMETERS sNo;\n/* The lowest a day;\nwith LOW as (SELECT 1 X)\nSELECT X FROM LOW")).toEqual(["none", "whole", "none", "none"]);
	// One header above another, and one that is followed by a comment of SQL's own.
	expect(comments("/* Readings;\n/* of a gauge;\n:PARAMETERS sNo;\nSELECT 1")).toEqual(["whole", "whole", "none", "none"]);
	expect(comments("/* Readings;\n-- the newest first\nSELECT 1")).toEqual(["whole", "whole", "none"]);
});

test("a comment that is closed is not ended by the script or the SQL that it quotes", () => {
	expect(comments("/* Used as\n   nLevel := 1;\n   :RETURN nLevel; the gauge's level\n*/\nSELECT 1")).toEqual(["whole", "whole", "whole", "whole", "none"]);
	expect(comments("/* nLevel := 1;\n:RETURN nLevel;\n*/\nSELECT 1")).toEqual(["whole", "whole", "whole", "none"]);
	// SQL that is put out of use, from its first line on.
	expect(comments("/* SELECT 1;\nSELECT 2;\n*/\nSELECT 3")).toEqual(["whole", "whole", "whole", "none"]);
	// What follows the first line is a sentence.
	expect(comments("/* Readings of a day;\n   with the newest first;\n   see below. */\nSELECT 3")).toEqual(["whole", "whole", "whole", "none"]);
	expect(comments("/* Two gauges;\n   selected by hand;\n   the rest is measured. */\nSELECT 3")).toEqual(["whole", "whole", "whole", "none"]);
});
