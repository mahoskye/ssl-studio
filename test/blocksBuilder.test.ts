import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { contrast, pickAccentFg, TEXT } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import {
	baseIndentOf,
	canRelocateSpan,
	chooseCardPlacement,
	dedentForDisplay,
	extractScriptCalls,
	indentForDrop,
	insertionAt,
	insertionLineFor,
	linesToDelete,
	newProcedureAt,
	parseBannerSummary,
	parseClassSummary,
	parseDocBlockSummary,
	parseParamDefaults,
	parseVisibilityAnnotation,
	pathTo,
	relocateCard,
	resolveRelocateTarget,
	summarizeEntryNodes,
	treeFromSyntax,
	type Node,
	type Span,
	type SyntaxNodeIn,
} from "../src/view/blocks/model";
import darkClassic from "../src/view/themes/studio-dark.json";
import lightClassic from "../src/view/themes/studio-light.json";

const repoRead = (rel: string) => readFileSync(resolve(import.meta.dirname, "..", rel), "utf8").replace(/\r\n/g, "\n");
const span = (start: number, end: number, endCharacter = 200) => ({
	start: { line: start - 1, character: 0 },
	end: { line: end - 1, character: endCharacter },
});

function mixSrgb(fgHex: string, fgPct: number, bgHex: string): string {
	const p = (hex: string) => [
		parseInt(hex.slice(1, 3), 16),
		parseInt(hex.slice(3, 5), 16),
		parseInt(hex.slice(5, 7), 16),
	] as const;
	const [r1, g1, b1] = p(fgHex);
	const [r2, g2, b2] = p(bgHex);
	const a = fgPct / 100;
	const ch = (x: number, y: number) => Math.round(x * a + y * (1 - a)).toString(16).padStart(2, "0");
	return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

// A realistic SSL script written for this test: banner, region, documented procedure, nested :IF, and closer lines.
const SAMPLE_LINES = [
	"/* File banner;",
	"",
	"/* region Helpers;",
	"",
	"/* Doc for Check;",
	"/*@private;",
	":PROCEDURE Check;",
	"\t:PARAMETERS nVal;",
	"",
	"\t:IF nVal > 0;",
	"\t\tnVal := nVal + 1;",
	"\t:ENDIF;",
	"\t:RETURN nVal;",
	":ENDPROC;",
	"",
	":PROCEDURE EmptyProc;",
	":ENDPROC;",
	"",
	"/* endregion;",
];

const SAMPLE_SYNTAX: SyntaxNodeIn[] = [
	{ kind: "banner", range: span(1, 1) },
	{
		kind: "region",
		name: "Helpers",
		range: span(3, 19),
		closerRange: span(19, 19),
		children: [
			{ kind: "docBlock", range: span(5, 5) },
			{ kind: "comment", range: span(6, 6) },
			{
				kind: "procedure",
				name: "Check",
				range: span(7, 14),
				closerRange: span(14, 14),
				children: [
					{ kind: "statement", keyword: "PARAMETERS", range: span(8, 8) },
					{
						kind: "if",
						keyword: "IF",
						range: span(10, 12),
						headerRange: span(10, 10, 15),
						closerRange: span(12, 12),
						children: [{ kind: "statement", range: span(11, 11) }],
					},
					{ kind: "statement", keyword: "RETURN", range: span(13, 13) },
				],
			},
			{
				kind: "procedure",
				name: "EmptyProc",
				range: span(16, 17),
				closerRange: span(17, 17),
				children: [],
			},
		],
	},
];

const sampleTree = () => treeFromSyntax(SAMPLE_LINES, SAMPLE_SYNTAX, () => []);
const findNode = (root: Node, pred: (n: Node) => boolean): Node => {
	const walk = (n: Node): Node | undefined => (pred(n) ? n : n.children.map(walk).find(Boolean));
	const hit = walk(root);
	if (!hit) throw new Error("Node not found in sample tree");
	return hit;
};

describe("Blocks builder — indentForDrop", () => {
	const ifTpl = ":IF condition;\n\t\n:ENDIF;\n";

	test("indents dropped template to match target statement depth inside procedures and nested control flow", () => {
		const root = sampleTree();
		// Drop onto line 11 (`\t\tnVal := nVal + 1;`) inside :IF inside :PROCEDURE Check.
		expect(indentForDrop(SAMPLE_LINES, 11, ifTpl, root)).toBe("\t\t:IF condition;\n\n\t\t:ENDIF;\n");
		// Drop onto line 13 (`\t:RETURN nVal;`) inside :PROCEDURE Check.
		expect(indentForDrop(SAMPLE_LINES, 13, ifTpl, root)).toBe("\t:IF condition;\n\n\t:ENDIF;\n");
		// Drop onto line 3 (`/* region Helpers;`) at column 0.
		expect(indentForDrop(SAMPLE_LINES, 3, ifTpl, root)).toBe(":IF condition;\n\t\n:ENDIF;\n");
	});

	test("indents to container body depth when dropping onto a closer line (:ENDPROC;, :ENDIF;, /* endregion;)", () => {
		const root = sampleTree();
		// Line 12 is `:ENDIF;` -> body lines inside :IF are indented `\t\t`.
		expect(indentForDrop(SAMPLE_LINES, 12, "x := 1;", root)).toBe("\t\tx := 1;");
		// Line 14 is `:ENDPROC;` of Check -> body lines are indented `\t`.
		expect(indentForDrop(SAMPLE_LINES, 14, ifTpl, root)).toBe("\t:IF condition;\n\n\t:ENDIF;\n");
		// Line 17 is `:ENDPROC;` of EmptyProc (no body lines yet) -> parent indent + indentUnit.
		expect(indentForDrop(SAMPLE_LINES, 17, "x := 1;", root, "\t")).toBe("\tx := 1;");
		expect(indentForDrop(SAMPLE_LINES, 17, "x := 1;", root, "    ")).toBe("    x := 1;");
		// Line 19 is `/* endregion;` -> procedures inside region sit at column 0.
		expect(indentForDrop(SAMPLE_LINES, 19, ":PROCEDURE NewOne;\n:ENDPROC;", root)).toBe(":PROCEDURE NewOne;\n:ENDPROC;");
	});

	test("indents to surrounding sibling depth on blank lines and column 0 when appending past EOF", () => {
		const root = sampleTree();
		// Line 9 is blank inside :PROCEDURE Check -> sibling statements are at `\t`.
		expect(indentForDrop(SAMPLE_LINES, 9, "nCount := 0;", root)).toBe("\tnCount := 0;");
		// Line 15 is blank inside Helpers region -> sibling procedures are at column 0.
		expect(indentForDrop(SAMPLE_LINES, 15, ":PROCEDURE Next;\n:ENDPROC;", root)).toBe(":PROCEDURE Next;\n:ENDPROC;");
		// Line 20 is past end of file -> top-level (column 0).
		expect(indentForDrop(SAMPLE_LINES, 20, ":PROCEDURE Tail;\n:ENDPROC;", root)).toBe(":PROCEDURE Tail;\n:ENDPROC;");
	});

	test("dedents uniformly pre-indented snippets before re-indenting to target depth", () => {
		const root = sampleTree();
		const indentedSnippet = "\t\t:IF bOk;\n\t\t\tnX := 1;\n\t\t:ENDIF;";
		// Dropping into column-1-tab level inside Check -> cleanly normalized to 1 tab (not 3 tabs!).
		expect(indentForDrop(SAMPLE_LINES, 13, indentedSnippet, root)).toBe("\t:IF bOk;\n\t\tnX := 1;\n\t:ENDIF;");
		// Dropping at top level (EOF) -> cleanly normalized to column 0.
		expect(indentForDrop(SAMPLE_LINES, 20, indentedSnippet, root)).toBe(":IF bOk;\n\tnX := 1;\n:ENDIF;");
	});
});

describe("Blocks builder — insertionLineFor (Palette click-to-insert)", () => {
	test("inserts below statements, above closers, inside expanded regions, and never splits a procedure card", () => {
		const root = sampleTree();
		const lineCount = SAMPLE_LINES.length;

		// Statement inside :IF (line 11) -> inserts at line 12 (right below it, above :ENDIF;).
		const stmt = findNode(root, (n) => n.kind === "text" && n.start === 11);
		expect(insertionLineFor(root, stmt, lineCount)).toBe(12);

		// Closer `:ENDPROC;` (line 14) -> inserts at line 14 (above `:ENDPROC;`, at end of procedure body).
		const endProc = findNode(root, (n) => n.closer === true && n.start === 14);
		expect(insertionLineFor(root, endProc, lineCount)).toBe(14);

		// Procedure `Check` (lines 7..14, card 5..14) -> inserts after whole card (line 15).
		const proc = findNode(root, (n) => n.kind === "procedure" && n.name === "Check");
		expect(insertionLineFor(root, proc, lineCount)).toBe(15);

		// Doc block (line 5) or annotation (line 6) attached to `Check` -> inserts after whole card (line 15), never splitting card!
		const docBlock = findNode(root, (n) => n.kind === "comment" && n.start === 5);
		const ann = findNode(root, (n) => n.kind === "comment" && n.start === 6);
		expect(insertionLineFor(root, docBlock, lineCount)).toBe(15);
		expect(insertionLineFor(root, ann, lineCount)).toBe(15);

		// Expanded region `Helpers` (lines 3..19, closer at 19) -> inserts inside region above `/* endregion;` (line 19).
		const region = findNode(root, (n) => n.kind === "region" && n.name === "Helpers");
		expect(insertionLineFor(root, region, lineCount, () => false)).toBe(19);
		// Collapsed region -> inserts after region (line 20) so inserted block is immediately visible.
		expect(insertionLineFor(root, region, lineCount, () => true)).toBe(20);

		// File banner (line 1) -> inserts below banner (line 2).
		const banner = findNode(root, (n) => n.kind === "comment" && n.start === 1);
		expect(insertionLineFor(root, banner, lineCount)).toBe(2);

		// Nothing selected -> appends after EOF (lineCount + 1).
		expect(insertionLineFor(root, null, lineCount)).toBe(lineCount + 1);
		// Empty file -> line 1.
		expect(insertionLineFor(root, null, 0)).toBe(1);
	});
});

describe("Blocks builder: what is added and what is taken out", () => {
	const WELL = ":PROCEDURE Well;\n:ENDPROC;\n";
	/** The lines with a text put in above one of them, as the view does it. */
	const put = (lines: string[], { line, text }: { line: number; text: string }) => {
		const { start, edit } = insertionAt(lines, line, text);
		const { startLineNumber: at, startColumn: column } = edit.range;
		const now = [...lines.slice(0, at - 1), `${lines[at - 1]!.slice(0, column - 1)}${edit.text}${lines[at - 1]!.slice(column - 1)}`, ...lines.slice(at)].join("\n").split("\n");
		return { now, start };
	};

	test("a new procedure stands behind the whole of what holds the chosen line, an empty line from what is beside it", () => {
		const lines = ["/* Rain of a day;", "nRain := 0;", "", "nRain += 1;", "/* region Wells;", "/* How deep;", ":PROCEDURE Depth;", "\t:IF .T.;", "\t\t:RETURN 1;", "\t:ENDIF;", ":ENDPROC;", ":PROCEDURE Level;", ":ENDPROC;", "/* endregion;", "nRain := 9;"];
		const root = treeFromSyntax(lines, [
			{ kind: "banner", range: span(1, 1) },
			{ kind: "statement", range: span(2, 2) },
			{ kind: "statement", range: span(4, 4) },
			{ kind: "region", name: "Wells", range: span(5, 14), closerRange: span(14, 14), children: [
				{ kind: "docBlock", range: span(6, 6) },
				{ kind: "procedure", name: "Depth", range: span(7, 11), closerRange: span(11, 11), children: [
					{ kind: "if", keyword: "IF", range: span(8, 10), headerRange: span(8, 8, 9), closerRange: span(10, 10), children: [{ kind: "statement", keyword: "RETURN", range: span(9, 9) }] },
				] },
				{ kind: "procedure", name: "Level", range: span(12, 13), closerRange: span(13, 13), children: [] },
			] },
			{ kind: "statement", range: span(15, 15) },
		], () => []);
		/** The lines before and after the new procedure, with the empty ones, when what stands on `line` is chosen. */
		const around = (line: number, whole = false) => {
			const chosen = whole ? pathTo(root, line)[0]! : pathTo(root, line).at(-1)!;
			const { now } = put(lines, newProcedureAt(root, chosen, lines, WELL));
			expect(now.filter((l) => l.trim() && !WELL.includes(l))).toEqual(lines.filter((l) => l.trim() && !WELL.includes(l)));
			const at = now.indexOf(":PROCEDURE Well;");
			return [now.slice(at - 2, at), now.slice(at + 2, at + 4)];
		};
		const behindDepth = [[":ENDPROC;", ""], ["", ":PROCEDURE Level;"]];
		for (const line of [6, 7, 8, 9, 10, 11]) expect([line, around(line)]).toEqual([line, behindDepth]);
		for (const line of [12, 13, 14]) expect([line, around(line)]).toEqual([line, [[":ENDPROC;", ""], ["/* endregion;", "nRain := 9;"]]]);
		expect(around(5, true)).toEqual([[":ENDPROC;", ""], ["/* endregion;", "nRain := 9;"]]);
		for (const line of [1, 2, 4]) expect([line, around(line)]).toEqual([line, [["nRain += 1;", ""], ["", "/* region Wells;"]]]);
		expect(around(15)).toEqual([["nRain := 9;", ""], []]);
		const { now } = put(lines, newProcedureAt(root, null, lines, WELL));
		expect(now.slice(-4)).toEqual(["nRain := 9;", "", ":PROCEDURE Well;", ":ENDPROC;"]);
	});

	test("a region with statements and no procedure is a part of the main code, and a new procedure stands behind all of that", () => {
		const lines = ["nDepth := 1;", "/* region Setup;", "nMelt := 2;", "/* endregion;", "nDepth += nMelt;", "/* region Later;", "", "/* endregion;", ":PROCEDURE Melt;", ":ENDPROC;", "nDepth := 3;", "/* region Rivers;", "/* region Upper;", ":PROCEDURE Level;", ":ENDPROC;", "/* endregion;", "/* endregion;"];
		const region = (name: string, from: number, to: number, children: Parameters<typeof treeFromSyntax>[1]) => ({ kind: "region", name, range: span(from, to), closerRange: span(to, to), children });
		const root = treeFromSyntax(lines, [
			{ kind: "statement", range: span(1, 1) },
			region("Setup", 2, 4, [{ kind: "statement", range: span(3, 3) }]),
			{ kind: "statement", range: span(5, 5) },
			region("Later", 6, 8, []),
			{ kind: "procedure", name: "Melt", range: span(9, 10), closerRange: span(10, 10), children: [] },
			{ kind: "statement", range: span(11, 11) },
			region("Rivers", 12, 17, [region("Upper", 13, 16, [{ kind: "procedure", name: "Level", range: span(14, 15), closerRange: span(15, 15), children: [] }])]),
		], () => []);
		/** The line that a new procedure stands behind when the region or the statement on `line` is chosen. */
		const behind = (line: number) => {
			const { now, start } = put(lines, newProcedureAt(root, pathTo(root, line).find((n) => n.start === line)!, lines, WELL));
			const at = now.findIndex((l, i) => i >= start - 1 && l === ":PROCEDURE Well;");
			expect(now.toSpliced(at, 2).filter(Boolean)).toEqual(lines.filter(Boolean));
			expect([now[at - 1], now[at + 2] || ""]).toEqual(["", ""]);
			return lines.indexOf(now.slice(0, at).findLast(Boolean)!) + 1;
		};
		// The main code goes on behind the region Setup. The one that is empty is there for something to be put in.
		expect([1, 2, 3, 5].map(behind)).toEqual([5, 5, 5, 5]);
		expect([6, 9, 11].map(behind)).toEqual([6, 10, 11]);
		expect([12, 13, 14].map((line) => newProcedureAt(root, pathTo(root, line).find((n) => n.start === line)!, lines, WELL).line)).toEqual([17, 16, 16]);
	});

	test("the end of a file stays as it was when something is put in there, is taken out, or is moved there", () => {
		const script = [":PROCEDURE Rain;", ":ENDPROC;", "", ":PROCEDURE Snow;", ":ENDPROC;"];
		for (const end of [[], [""], ["", "", ""]]) {
			const lines = [...script, ...end];
			const { now, start } = put(lines, newProcedureAt(null, null, lines, WELL));
			expect(now).toEqual([...script, "", ":PROCEDURE Well;", ":ENDPROC;", ...end]);
			expect(now[start]).toBe(":PROCEDURE Well;");
			expect(linesToDelete(lines, { start: 4, end: 5 })).toEqual({ start: 3, end: 5 });
			expect(linesToDelete([...lines, ...lines], { start: 4, end: 5 })).toEqual({ start: 4, end: 5 });
		}
		for (const end of [[], [""]]) {
			const lines = [...script, ...end];
			expect(put(lines, { line: lines.length + 1, text: "nRain := 1;" }).now).toEqual([...script, "nRain := 1;", ...end]);
			const moved = relocateCard(lines, { start: 1, end: 2 }, lines.length + 1)!;
			expect([...lines.slice(0, moved.start - 1), ...moved.lines, ...lines.slice(moved.end)]).toEqual([":PROCEDURE Snow;", ":ENDPROC;", "", ":PROCEDURE Rain;", ":ENDPROC;", ...end]);
		}
		expect(put([""], newProcedureAt(null, null, [""], WELL)).now).toEqual([":PROCEDURE Well;", ":ENDPROC;", ""]);
	});
});

describe("Script & Procedure Card Workbench — metadata, dedenting, call graph & card relocation", () => {
	test("parseBannerSummary parses Designer file banners, SSL Data Source banners, and freeform headers", () => {
		const designer = [
			"/********************************************************************************",
			"Description.. : Sets the due date of every sample that has none yet.",
			"Parameters... : -",
			"Returns...... : Success: {.T., aSummary}",
			"                Failure: {.F., {sCode, sMessage}}",
			"Author....... :",
			"Date......... : 2026-11-17",
			"********************************************************************************",
			"_______________________________________________________________________________",
			"Modification. : DEMO-101 — Helpers are private.",
			"                Writing moved to SaveDueDates.",
			"Author....... :",
			"Date......... : 2026-11-18",
			"_______________________________________________________________________________",
			"********************************************************************************/;",
		].join("\n");
		const parsed = parseBannerSummary(designer);
		expect(parsed.structured).toBe(true);
		expect(parsed.description).toBe("Sets the due date of every sample that has none yet.");
		expect(parsed.parameters).toBeUndefined();
		expect(parsed.returns).toBe("Success: {.T., aSummary} Failure: {.F., {sCode, sMessage}}");
		expect(parsed.date).toBe("2026-11-17");
		expect(parsed.modifications).toEqual([
			{ summary: "DEMO-101 — Helpers are private. Writing moved to SaveDueDates.", author: undefined, date: "2026-11-18" },
		]);

		const ds = [
			"/* =============================================================================;",
			"/* DATA SOURCE: SamplesDueSoon (SSL);",
			"/* PURPOSE:     The samples due soonest first;",
			"/* PARAMS:      nDays - days ahead;",
			"/* RETURNS:     rows {SAMPLE_ID};",
			"/* MODIFIED:    2026-11-18 - added dFrom;",
			"/* =============================================================================;",
		].join("\n");
		const dsParsed = parseBannerSummary(ds);
		expect(dsParsed.structured).toBe(true);
		expect(dsParsed.title).toBe("SamplesDueSoon (SSL)");
		expect(dsParsed.description).toBe("The samples due soonest first");
		expect(dsParsed.parameters).toBe("nDays - days ahead");
		expect(dsParsed.returns).toBe("rows {SAMPLE_ID}");
		expect(dsParsed.modifications).toHaveLength(1);

		const plain = parseBannerSummary("/* Quick helper for demo tests;");
		expect(plain.structured).toBe(false);
		expect(plain.description).toBe("Quick helper for demo tests");
	});

	test("parseDocBlockSummary and parseVisibilityAnnotation extract procedure summary, params, returns, and visibility", () => {
		const doc = [
			"/*",
			" * Procedure: ApplyDueDates",
			" * Description: Works out the due date of each waiting sample,",
			" *   then saves them all.",
			" * Parameters:",
			" *   aHolidays - array of dates",
			" *   aOutages  - instrument outages",
			" * Returns: {nSet, nSkipped, aSkipped}",
			";",
		].join("\n");
		const info = parseDocBlockSummary(doc);
		expect(info.structured).toBe(true);
		expect(info.description).toBe("Works out the due date of each waiting sample, then saves them all.");
		expect(info.params).toEqual([
			{ name: "aHolidays", description: "array of dates" },
			{ name: "aOutages", description: "instrument outages" },
		]);
		expect(info.returns).toBe("{nSet, nSkipped, aSkipped}");

		expect(parseVisibilityAnnotation("/*@private;")).toBe("private");
		expect(parseVisibilityAnnotation("/* @visibility protected;")).toBe("protected");
		expect(parseVisibilityAnnotation("/* @public;")).toBe("public");
		expect(parseVisibilityAnnotation("/* ordinary note;")).toBeNull();
	});

	test("parseClassSummary reads class name, parent class, and declared fields from LSP-grouped classHead", () => {
		const lines = [":CLASS RushDueRule;", ":INHERIT DueDates.DueRule;", ":DECLARE nPriority, sLabel;"];
		const syntax: SyntaxNodeIn[] = [
			{ kind: "statement", keyword: "CLASS", range: span(1, 1, 19) },
			{ kind: "statement", keyword: "INHERIT", range: span(2, 2, 26) },
			{ kind: "statement", keyword: "DECLARE", range: span(3, 3, 27) },
		];
		const root = treeFromSyntax(lines, syntax);
		const classNode = root.children.find((c) => c.classHead)!;
		expect(parseClassSummary(lines, classNode)).toEqual({
			name: "RushDueRule",
			inherits: "DueDates.DueRule",
			fields: ["nPriority", "sLabel"],
		});
	});

	test("baseIndentOf and dedentForDisplay strip enclosing procedure indent without breaking nested relative indentation", () => {
		const root = sampleTree();
		const check = findNode(root, (n) => n.kind === "procedure" && n.name === "Check");
		const base = baseIndentOf(SAMPLE_LINES, { start: check.start + 1, end: check.end - 1 });
		expect(base).toBe("\t");
		expect(dedentForDisplay("\t:IF nVal > 0;\n\t\tnVal := nVal + 1;\n\t:ENDIF;", base)).toBe(":IF nVal > 0;\n\tnVal := nVal + 1;\n:ENDIF;");
	});

	test("relocateCard moves a procedure card across regions cleanly, deduplicating blank lines and mapping raw spans", () => {
		const script = [
			"/* region First;",
			"",
			"/* Doc A;",
			":PROCEDURE A;",
			"\t:RETURN 1;",
			":ENDPROC;",
			"",
			"/* Doc B;",
			":PROCEDURE B;",
			"\t:RETURN 2;",
			":ENDPROC;",
			"",
			"/* endregion;",
			"",
			"/* region Second;",
			"",
			"/* Doc C;",
			":PROCEDURE C;",
			"\t:RETURN 3;",
			":ENDPROC;",
			"",
			"/* endregion;",
		];
		// Move Card B (lines 8..11) into Second right above `/* endregion;` (line 22).
		const down = relocateCard(script, { start: 8, end: 11 }, 22)!;
		expect(down).not.toBeNull();
		const afterDown = [...script.slice(0, down.start - 1), ...down.lines, ...script.slice(down.end)];
		expect(afterDown.indexOf(":PROCEDURE B;")).toBeGreaterThan(afterDown.indexOf(":PROCEDURE C;"));
		expect(afterDown.indexOf(":PROCEDURE B;")).toBeLessThan(afterDown.lastIndexOf("/* endregion;"));
		// No double blank lines left behind in First.
		expect(afterDown.join("\n")).not.toContain("\n\n\n");
		// Raw span inside moved card B maps to its exact post-move line.
		expect(down.mapSpan({ start: 10, end: 10 })).toEqual({ start: down.newStart + 2, end: down.newStart + 2 });

		// Move Card C (lines 17..20) UP into First right above Card A (line 3).
		const up = relocateCard(script, { start: 17, end: 20 }, 3)!;
		expect(up).not.toBeNull();
		const afterUp = [...script.slice(0, up.start - 1), ...up.lines, ...script.slice(up.end)];
		expect(afterUp.indexOf(":PROCEDURE C;")).toBeGreaterThan(afterUp.indexOf("/* region First;"));
		expect(afterUp.indexOf(":PROCEDURE C;")).toBeLessThan(afterUp.indexOf(":PROCEDURE A;"));
		expect(afterUp.join("\n")).not.toContain("\n\n\n");

		// No-op when dropped on itself.
		expect(relocateCard(script, { start: 8, end: 11 }, 8)).toBeNull();
		expect(relocateCard(script, { start: 8, end: 11 }, 12)).toBeNull();
	});

	test("canRelocateSpan allows reordering regions across siblings and interleaved statements while blocking nesting and banner overrides", () => {
		const lines = [
			"/* File banner;",
			"",
			"/* region Loading;",
			":PROCEDURE LoadA;",
			"\t:RETURN 1;",
			":ENDPROC;",
			"/* endregion;",
			"",
			'UsrMes("between");',
			"",
			"/* region Due dates;",
			":PROCEDURE ApplyB;",
			"\t:RETURN 2;",
			":ENDPROC;",
			"/* endregion;",
		];
		const syntax: SyntaxNodeIn[] = [
			{ kind: "banner", range: span(1, 1) },
			{
				kind: "region",
				name: "Loading",
				range: span(3, 7),
				closerRange: span(7, 7),
				children: [
					{
						kind: "procedure",
						name: "LoadA",
						range: span(4, 6),
						closerRange: span(6, 6),
						children: [{ kind: "statement", keyword: "RETURN", range: span(5, 5) }],
					},
				],
			},
			{ kind: "statement", range: span(9, 9) },
			{
				kind: "region",
				name: "Due dates",
				range: span(11, 15),
				closerRange: span(15, 15),
				children: [
					{
						kind: "procedure",
						name: "ApplyB",
						range: span(12, 14),
						closerRange: span(14, 14),
						children: [{ kind: "statement", keyword: "RETURN", range: span(13, 13) }],
					},
				],
			},
		];
		const root = treeFromSyntax(lines, syntax);
		const loading: Span = { start: 3, end: 7 };
		const dueDates: Span = { start: 11, end: 15 };
		const applyB: Span = { start: 12, end: 14 };

		// Dragging Due dates region:
		expect(canRelocateSpan(root, dueDates, "region", 3)).toBe(true); // above Loading
		expect(canRelocateSpan(root, dueDates, "region", 9)).toBe(true); // above interleaved UsrMes
		expect(canRelocateSpan(root, dueDates, "region", 4)).toBe(false); // inside Loading (before LoadA)
		expect(canRelocateSpan(root, dueDates, "region", 7)).toBe(false); // inside Loading (before endregion)
		expect(canRelocateSpan(root, dueDates, "region", 1)).toBe(false); // above line-1 file banner
		expect(canRelocateSpan(root, dueDates, "region", 11)).toBe(false); // onto itself

		// Dragging Loading region:
		expect(canRelocateSpan(root, loading, "region", 9)).toBe(true); // above UsrMes? wait: line 9 is after blank line 8
		expect(canRelocateSpan(root, loading, "region", 11)).toBe(true); // above Due dates (below UsrMes)
		expect(canRelocateSpan(root, loading, "region", 16)).toBe(true); // at EOF (below Due dates)
		expect(canRelocateSpan(root, loading, "region", 12)).toBe(false); // inside Due dates
		expect(canRelocateSpan(root, loading, "region", 15)).toBe(false); // inside Due dates endregion

		// Dragging procedure ApplyB:
		expect(canRelocateSpan(root, applyB, "procedure", 4)).toBe(true); // inside Loading above LoadA
		expect(canRelocateSpan(root, applyB, "procedure", 7)).toBe(true); // inside Loading at lane end
		expect(canRelocateSpan(root, applyB, "procedure", 9)).toBe(true); // at top level above UsrMes
		expect(canRelocateSpan(root, applyB, "procedure", 5)).toBe(false); // inside LoadA's body!
		expect(canRelocateSpan(root, applyB, "procedure", 1)).toBe(false); // above line-1 file banner

		// Relocating Due dates region above Loading moves the whole region cleanly past UsrMes without triple blank lines.
		const moved = relocateCard(lines, dueDates, 3)!;
		expect(moved).not.toBeNull();
		const after = [...lines.slice(0, moved.start - 1), ...moved.lines, ...lines.slice(moved.end)];
		expect(after.indexOf("/* region Due dates;")).toBeLessThan(after.indexOf("/* region Loading;"));
		expect(after.indexOf("/* region Loading;")).toBeLessThan(after.indexOf('UsrMes("between");'));
		// Blank-only gap adjacency is a no-op (dropping ApplyA directly onto the next card when only a blank line separates them).
		const twoProcs = [
			"/* region Due dates;",
			":PROCEDURE ApplyA;",
			"\t:RETURN 1;",
			":ENDPROC;",
			"",
			":PROCEDURE PlanB;",
			"\t:RETURN 2;",
			":ENDPROC;",
			"/* endregion;",
		];
		const twoSyntax: SyntaxNodeIn[] = [
			{
				kind: "region",
				name: "Due dates",
				range: span(1, 9),
				closerRange: span(9, 9),
				children: [
					{ kind: "procedure", name: "ApplyA", range: span(2, 4), closerRange: span(4, 4), children: [{ kind: "statement", keyword: "RETURN", range: span(3, 3) }] },
					{ kind: "procedure", name: "PlanB", range: span(6, 8), closerRange: span(8, 8), children: [{ kind: "statement", keyword: "RETURN", range: span(7, 7) }] },
				],
			},
		];
		const twoRoot = treeFromSyntax(twoProcs, twoSyntax);
		expect(canRelocateSpan(twoRoot, { start: 2, end: 4 }, "procedure", 6, twoProcs)).toBe(false);
		expect(relocateCard(twoProcs, { start: 2, end: 4 }, 6)).toBeNull();
		// Moving PlanB above ApplyA IS a real move!
		expect(canRelocateSpan(twoRoot, { start: 6, end: 8 }, "procedure", 2, twoProcs)).toBe(true);
		expect(relocateCard(twoProcs, { start: 6, end: 8 }, 2)).not.toBeNull();

		// resolveRelocateTarget snaps a dragged region over any child inside a sibling region to that sibling's top seam (never nesting!).
		expect(resolveRelocateTarget(root, dueDates, "region", 4, lines)).toBe(3); // hovering LoadA inside Loading -> above Loading
		expect(resolveRelocateTarget(root, dueDates, "region", 7, lines)).toBe(3); // hovering Loading endregion -> above Loading
		expect(resolveRelocateTarget(root, dueDates, "region", 12, lines)).toBeNull(); // hovering own child inside Due dates -> null
		expect(resolveRelocateTarget(root, loading, "region", 12, lines)).toBe(11); // hovering ApplyB inside Due dates (with UsrMes between) -> above Due dates

		// Dragging a procedure over an expanded sibling procedure's body snaps cleanly above that sibling's card (including its doc block).
		expect(resolveRelocateTarget(twoRoot, { start: 6, end: 8 }, "procedure", 3, twoProcs)).toBe(2);
		expect(resolveRelocateTarget(twoRoot, { start: 2, end: 4 }, "procedure", 7, twoProcs)).toBeNull(); // no-op gap

		// Control-flow blocks (:IF/:ENDIF) never accept procedures or regions dropped inside them; hovering inside snaps to the block's first line.
		const ifLines = [
			"/* region Loading;",
			":PROCEDURE LoadA;",
			"\t:RETURN 1;",
			":ENDPROC;",
			"/* endregion;",
			"",
			":IF 1=2;",
			'\tUsrMes("yeah");',
			":ENDIF;",
			"",
			"/* region Due dates;",
			":PROCEDURE ApplyB;",
			"\t:RETURN 2;",
			":ENDPROC;",
			"/* endregion;",
		];
		const ifSyntax: SyntaxNodeIn[] = [
			{
				kind: "region",
				name: "Loading",
				range: span(1, 5),
				closerRange: span(5, 5),
				children: [{ kind: "procedure", name: "LoadA", range: span(2, 4), closerRange: span(4, 4), children: [{ kind: "statement", keyword: "RETURN", range: span(3, 3) }] }],
			},
			{
				kind: "if",
				range: span(7, 9),
				closerRange: span(9, 9),
				children: [{ kind: "branch", keyword: "IF", range: span(7, 8), children: [{ kind: "statement", range: span(8, 8) }] }],
			},
			{
				kind: "region",
				name: "Due dates",
				range: span(11, 15),
				closerRange: span(15, 15),
				children: [{ kind: "procedure", name: "ApplyB", range: span(12, 14), closerRange: span(14, 14), children: [{ kind: "statement", keyword: "RETURN", range: span(13, 13) }] }],
			},
		];
		const ifRoot = treeFromSyntax(ifLines, ifSyntax);
		expect(canRelocateSpan(ifRoot, { start: 11, end: 15 }, "region", 8, ifLines)).toBe(false);
		expect(canRelocateSpan(ifRoot, { start: 12, end: 14 }, "procedure", 8, ifLines)).toBe(false);
		expect(resolveRelocateTarget(ifRoot, { start: 11, end: 15 }, "region", 8, ifLines)).toBe(7);
		expect(resolveRelocateTarget(ifRoot, { start: 12, end: 14 }, "procedure", 8, ifLines)).toBe(7);

		// chooseCardPlacement unifies move-above and move-below across both procedures and regions:
		// 1) Adjacent procedures: dragging ApplyA onto PlanB (top OR bottom half) lands below PlanB inside the region;
		//    dragging PlanB onto ApplyA (top OR bottom half) lands above ApplyA.
		expect(chooseCardPlacement(twoRoot, { start: 2, end: 4 }, "procedure", { start: 6, end: 8 }, false, twoProcs)).toEqual({ targetLine: 9, edge: "below" });
		expect(chooseCardPlacement(twoRoot, { start: 2, end: 4 }, "procedure", { start: 6, end: 8 }, true, twoProcs)).toEqual({ targetLine: 9, edge: "below" });
		expect(chooseCardPlacement(twoRoot, { start: 6, end: 8 }, "procedure", { start: 2, end: 4 }, false, twoProcs)).toEqual({ targetLine: 2, edge: "above" });
		expect(chooseCardPlacement(twoRoot, { start: 6, end: 8 }, "procedure", { start: 2, end: 4 }, true, twoProcs)).toEqual({ targetLine: 2, edge: "above" });
		// Applying the "below PlanB" relocation keeps ApplyA inside Due dates, right below PlanB.
		const movedBelow = relocateCard(twoProcs, { start: 2, end: 4 }, 9)!;
		expect(movedBelow).not.toBeNull();
		const afterBelow = [...twoProcs.slice(0, movedBelow.start - 1), ...movedBelow.lines, ...twoProcs.slice(movedBelow.end)];
		expect(afterBelow.indexOf(":PROCEDURE PlanB;")).toBeLessThan(afterBelow.indexOf(":PROCEDURE ApplyA;"));
		expect(afterBelow.indexOf(":PROCEDURE ApplyA;")).toBeLessThan(afterBelow.indexOf("/* endregion;"));

		// 2) Regions with interleaved code: top half of Due dates lands above Due dates, bottom half lands below Due dates.
		expect(chooseCardPlacement(ifRoot, { start: 1, end: 5 }, "region", { start: 11, end: 15 }, false, ifLines)).toEqual({ targetLine: 11, edge: "above" });
		expect(chooseCardPlacement(ifRoot, { start: 1, end: 5 }, "region", { start: 11, end: 15 }, true, ifLines)).toEqual({ targetLine: 16, edge: "below" });
		expect(chooseCardPlacement(ifRoot, { start: 11, end: 15 }, "region", { start: 1, end: 5 }, false, ifLines)).toEqual({ targetLine: 1, edge: "above" });
		expect(chooseCardPlacement(ifRoot, { start: 11, end: 15 }, "region", { start: 1, end: 5 }, true, ifLines)).toEqual({ targetLine: 6, edge: "below" });
		// Self-hover always returns null.
		expect(chooseCardPlacement(ifRoot, { start: 11, end: 15 }, "region", { start: 11, end: 15 }, true, ifLines)).toBeNull();
		// Line-1 file banner cannot accept above, so even top-half falls back cleanly to below banner.
		expect(chooseCardPlacement(root, dueDates, "region", { start: 1, end: 1 }, false, lines)).toEqual({ targetLine: 2, edge: "below" });

		// Multi-line comment blocks can never be split by dropping a card inside them.
		const multiCommentLines = ["/* line 1", " * line 2", " * line 3;", "", ":PROCEDURE A;", "\t:RETURN 1;", ":ENDPROC;"];
		const multiCommentRoot = treeFromSyntax(multiCommentLines, [
			{ kind: "comment", range: span(1, 3) },
			{ kind: "procedure", name: "A", range: span(5, 7), closerRange: span(7, 7), children: [{ kind: "statement", keyword: "RETURN", range: span(6, 6) }] },
		]);
		expect(canRelocateSpan(multiCommentRoot, { start: 5, end: 7 }, "procedure", 2, multiCommentLines)).toBe(false);
		expect(canRelocateSpan(multiCommentRoot, { start: 5, end: 7 }, "procedure", 3, multiCommentLines)).toBe(false);
	});

	test("extractScriptCalls separates includes from outgoing calls and tracks callers for procedures and main script body", () => {
		const selfUri = "file:///ws/src/SetSampleDueDates.ssl";
		const dsUri = "file:///ws/src/Holidays.ds";
		const incUri = "file:///ws/src/DueDateConstants.ssl";
		const saveUri = "file:///ws/src/SaveDueDates.ssl";
		const callerUri = "file:///ws/src/NightlyJob.ssl";
		const calls = extractScriptCalls(
			{
				nodes: [
					{ id: "s1", kind: "script", name: "SetSampleDueDates", location: { uri: selfUri, range: span(1, 1) } },
					{ id: "inc1", kind: "script", name: "DueDateConstants", location: { uri: incUri, range: span(1, 1) } },
					{ id: "p1", kind: "procedure", name: "LoadHolidays", container: selfUri, location: { uri: selfUri, range: span(47, 49) } },
					{ id: "p2", kind: "procedure", name: "ApplyDueDates", container: selfUri, location: { uri: selfUri, range: span(74, 119) } },
					{ id: "ds1", kind: "dataSource", name: "DueDates.Holidays", location: { uri: dsUri, range: span(1, 1) } },
					{ id: "ext1", kind: "procedure", name: "Save", container: saveUri, location: { uri: saveUri, range: span(20, 40) } },
					{ id: "job1", kind: "procedure", name: "RunBatch", container: callerUri, location: { uri: callerUri, range: span(10, 30) } },
				],
				edges: [
					{ from: "s1", to: "inc1", kind: "Include", target: "DueDates.DueDateConstants", location: { uri: selfUri, range: span(19, 19) } },
					{ from: "s1", to: "p1", kind: "DoProc", location: { uri: selfUri, range: span(25, 25) } },
					{ from: "s1", to: "p2", kind: "DoProc", location: { uri: selfUri, range: span(27, 27) } },
					{ from: "p1", to: "ds1", kind: "RunDS", target: "DueDates.Holidays", location: { uri: selfUri, range: span(48, 48) } },
					{ from: "p2", to: "ext1", kind: "ExecFunction", location: { uri: selfUri, range: span(108, 108) } },
					{ from: "p2", to: "ext1", kind: "ExecFunction", location: { uri: selfUri, range: span(112, 112) } },
					{ from: "job1", to: "s1", kind: "ExecFunction", location: { uri: callerUri, range: span(15, 15) } },
				],
			},
			"/ws/src/SetSampleDueDates.ssl",
			(uri) => uri.replace(/^file:\/\//, ""),
		);

		// `:INCLUDE` stays in `includes`, never duplicated inside `outgoing` calls.
		expect(calls.get("")?.includes.map((c) => `${c.label}->${c.targetPath}`)).toEqual(["DueDates.DueDateConstants->/ws/src/DueDateConstants.ssl"]);
		expect(calls.get("")?.outgoing.map((c) => `${c.kind}:${c.label}`)).toEqual(["local:LoadHolidays", "local:ApplyDueDates"]);
		// Script's main body receives incoming callers too.
		expect(calls.get("")?.callers).toEqual([{ name: "NightlyJob.RunBatch", path: "/ws/src/NightlyJob.ssl", line: 15, local: false }]);
		expect(calls.get("loadholidays")?.outgoing.map((c) => `${c.kind}:${c.label}`)).toEqual(["datasource:DueDates.Holidays"]);
		// Local calls from the top-level main body are labeled `<Script> (main)`, never synthetic "Script entry".
		expect(calls.get("loadholidays")?.callers).toEqual([{ name: "SetSampleDueDates (main)", path: "/ws/src/SetSampleDueDates.ssl", line: 25, local: true }]);
		// Repeated ExecFunction calls to the same target are deduplicated cleanly.
		expect(calls.get("applyduedates")?.outgoing.map((c) => `${c.kind}:${c.label}`)).toEqual(["external:SaveDueDates.Save"]);
	});

	test("parseParamDefaults reads :PARAMETERS inline defaults and :DEFAULT statements without parsing SSL", () => {
		const inlineLines = [":PARAMETERS nDays := 3, dFrom := NIL;"];
		const inlineTree = treeFromSyntax(inlineLines, [{ kind: "statement", keyword: "PARAMETERS", range: span(1, 1, 37) }]);
		expect(parseParamDefaults(inlineLines, inlineTree.children)).toEqual({
			params: ["nDays", "dFrom"],
			defaults: { ndays: "3", dfrom: "NIL" },
		});

		const defLines = [":PARAMETERS dDate, bCountSaturday;", ":DEFAULT bCountSaturday, .F.;"];
		const defTree = treeFromSyntax(defLines, [
			{ kind: "statement", keyword: "PARAMETERS", range: span(1, 1, 34) },
			{ kind: "statement", keyword: "DEFAULT", range: span(2, 2, 29) },
		]);
		expect(parseParamDefaults(defLines, defTree.children)).toEqual({
			params: ["dDate", "bCountSaturday"],
			defaults: { bcountsaturday: ".F." },
		});
	});

	test("summarizeEntryNodes distinguishes executable main body, include-only library directives, and standalone comments", () => {
		const mainLines = [":PARAMETERS aPlanned;", ":DEFAULT aPlanned, {};", ":INCLUDE DueDates.Constants;", ":DECLARE aRows, nCount;", "aRows := {};"];
		const mainTree = treeFromSyntax(mainLines, [
			{ kind: "statement", keyword: "PARAMETERS", range: span(1, 1, 21) },
			{ kind: "statement", keyword: "DEFAULT", range: span(2, 2, 22) },
			{ kind: "statement", keyword: "INCLUDE", range: span(3, 3, 28) },
			{ kind: "statement", keyword: "DECLARE", range: span(4, 4, 23) },
			{ kind: "statement", range: span(5, 5, 12) },
		]);
		const mainSummary = summarizeEntryNodes(mainLines, mainTree.children)!;
		expect(mainSummary.kind).toBe("main");
		expect(mainSummary.directivesOnly).toBe(false);
		expect(mainSummary.params).toEqual(["aPlanned"]);
		expect(mainSummary.defaults).toEqual({ aplanned: "{}" });
		expect(mainSummary.includes).toEqual(["DueDates.Constants"]);
		expect(mainSummary.locals).toEqual(["aRows", "nCount"]);
		expect(mainSummary.start).toBe(1);
		expect(mainSummary.end).toBe(5);

		// Procedure library with only `:INCLUDE` (e.g. DueRules.ssl / WorkCalendar.ssl): never a synthetic main entry card.
		const incLines = [":INCLUDE DueDates.DueDateConstants;"];
		const incTree = treeFromSyntax(incLines, [{ kind: "statement", keyword: "INCLUDE", range: span(1, 1, 35) }]);
		const incSummary = summarizeEntryNodes(incLines, incTree.children)!;
		expect(incSummary.kind).toBe("includes");
		expect(incSummary.directivesOnly).toBe(true);
		expect(incSummary.includes).toEqual(["DueDates.DueDateConstants"]);

		// Standalone top-level comment without executable code or includes: never a synthetic main entry card.
		const cmtLines = ["/* Section note;"];
		const cmtTree = treeFromSyntax(cmtLines, [{ kind: "comment", range: span(1, 1, 16) }]);
		const cmtSummary = summarizeEntryNodes(cmtLines, cmtTree.children)!;
		expect(cmtSummary.kind).toBe("comments");
		expect(cmtSummary.directivesOnly).toBe(false);
	});
});

describe("Blocks builder — 27-theme WCAG AA contrast and UI hygiene invariants", () => {
	test("Blocks badges, warning/error pills, ticket pills, workbench chips, raw badge, and drop labels meet WCAG AA (>= 4.5:1) across all 27 themes", () => {
		const allThemes = [
			...allOklchThemes().map((t) => ({ name: t.name, s: t.studio })),
			...(
				[
					["Classic Dark", darkClassic],
					["Classic Light", lightClassic],
				] as const
			).map(([name, t]) => ({
				name,
				s: {
					bg: t.colors["editor.background"]!,
					sideBg: t.colors["sideBar.background"]!,
					fg: t.colors["editor.foreground"]!,
					muted: t.colors["descriptionForeground"]!,
					strongFg: t.colors["tab.activeForeground"]!,
					accent: t.colors["focusBorder"]!,
					warning: t.colors["editorWarning.foreground"]!,
					error: t.colors["editorError.foreground"]!,
				},
			})),
		];
		expect(allThemes.length).toBe(27);

		for (const { name, s } of allThemes) {
			expect(contrast(s.strongFg, mixSrgb(s.accent, 12, s.sideBg)), `${name} block-badge / ticket-pill / wb-main-pill`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.warning, 14, s.sideBg)), `${name} block-badge.warn`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.error, 14, s.sideBg)), `${name} block-badge.err / b-raw-tag`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, mixSrgb(s.error, 8, s.bg)), `${name} b-raw code`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 10, s.bg)), `${name} b-drop-end label`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, mixSrgb(s.accent, 10, s.sideBg)), `${name} wb-caller-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, s.bg), `${name} wb-call-chip.kind-unresolved / wb-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.strongFg, s.bg), `${name} wb-vis-pill / wb-call-chip`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.sideBg), `${name} wb-doc-source on card`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.muted, s.bg), `${name} wb-param-def`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(s.fg, s.sideBg), `${name} wb-prose on card / wb-includes-bar`).toBeGreaterThanOrEqual(TEXT);
			expect(contrast(pickAccentFg(s.accent), s.accent), `${name} wb-drop-badge`).toBeGreaterThanOrEqual(TEXT);
		}
	});

	test("BlocksView and Palette follow UI standards (Codicons, zero inline badge styles, overlay .block-tools, draggable cards & snippets, ADR 0050 filter)", () => {
		const blocksSrc = repoRead("src/view/blocks/BlocksView.tsx");
		const paletteSrc = repoRead("src/view/panels/Palette.tsx");
		const css = repoRead("src/view/style.css");

		// No raw Unicode ƒ icon in BlocksView; uses Codicon symbol-method & gripper.
		expect(blocksSrc).not.toContain(">ƒ<");
		expect(blocksSrc).toContain('<Icon name="symbol-method" class="proc-icon" />');
		expect(blocksSrc).toContain('<Icon name="gripper" />');
		// No inline style helper for badges or ticket pills.
		expect(blocksSrc).not.toContain("badgeStyle");
		// BlocksView registers bridge, renders workbench cards, cross-region drag, ADR 0050 filter, Raw tag & Menu overflow.
		expect(blocksSrc).toContain("registerBlocksView(group, handle)");
		expect(blocksSrc).toContain("b-drop-end");
		expect(blocksSrc).toContain("b-raw-tag");
		expect(blocksSrc).toContain("wb-drag-grip");
		expect(blocksSrc).toContain("wb-code-frame");
		expect(blocksSrc).toContain("wb-doc-callout");
		expect(blocksSrc).toContain("wb-doc-source");
		// Doc prose sits flush-left BEFORE the quiet right-aligned provenance link (never inset by a leading pill).
		expect(blocksSrc.indexOf('<p class="wb-prose">')).toBeLessThan(blocksSrc.indexOf('class="wb-doc-source"'));
		// Jumping to Text places a collapsed caret (nothing selected) and records Blocks mode on navigation history.
		expect(blocksSrc).toContain("editor?.setPosition({ lineNumber: line, column: 1 });");
		expect(blocksSrc).toContain("leaveBlocksForNav");
		expect(blocksSrc).toContain("scrollTopByPath");
		expect(blocksSrc).toContain("wb-includes-bar");
		expect(blocksSrc).toContain("wb-main-body");
		expect(blocksSrc).toContain("wb-main-cont");
		expect(blocksSrc).toContain("wb-drop-slot");
		expect(blocksSrc).toContain("wb-card-drop-surface");
		expect(blocksSrc).toContain("chooseCardPlacement");
		expect(blocksSrc).toContain("if (!e.defaultPrevented)");
		expect(blocksSrc).toContain("payload.path !== props.path");
		expect(blocksSrc).toContain("restoredScrollForPath");
		expect(blocksSrc).toContain("nested-region");
		expect(blocksSrc).toContain("resolveRelocateTarget");
		expect(blocksSrc).toContain("onRegionDragStart");
		expect(blocksSrc).not.toContain("Script entry");
		expect(blocksSrc).not.toContain("No doc block description");
		expect(blocksSrc).toContain("openWorkbenchFilter");
		expect(blocksSrc).toContain('<Menu floating label="More block actions"');
		// Palette wires activeBlocksView and draggable kept snippets.
		expect(paletteSrc).toContain("activeBlocksView()");
		expect(paletteSrc).toContain("application/x-ssl-studio-snippet");
		// CSS uses container query on .blocks, flex: none on scroll children (prevents flex collapse), and display:none overlay .block-tools.
		expect(css).toContain("container-name: blocks;");
		expect(css).toContain(".blocks-scroll > * { flex: none; }");
		expect(css).toContain(".wb-drop-badge { flex: 0 1 auto; min-width: 0; max-width: calc(100% - 30px); overflow: hidden; text-overflow: ellipsis;");
		expect(css).toContain(".block-tools { display: none;");
		expect(css).toContain(".block-head:has(.block-tools [aria-expanded=\"true\"]) .block-tools");
		expect(css).not.toContain(".block-head:has([aria-expanded=\"true\"]) .block-tools");
	});
});
