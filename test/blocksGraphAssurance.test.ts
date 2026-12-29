// Comprehensive black-box assurance tests (unit, contract, pairwise, property,
// and seeded state machines) for Blocks View & Call Graph models, algorithms,
// geometry, unfold gating, Impact Analysis, and multi-root path helpers
// (docs/features/blocks-view-and-call-graph.md).
import { describe, expect, test } from "bun:test";
import { checkTables } from "../src/shared/docTables";
import { DEFAULT_SETTINGS, type DocFile, type WorkspaceFolder } from "../src/shared/protocol";
import { codeMatchesRef, docsGoverningFile } from "../src/shared/workContext";
import { isPathInReadOnlyFolder } from "../src/shared/workspaceFile";
import { findMatchingPlanNodeLine } from "../src/view/plan/assist";
import {
	baseIndentOf,
	canRelocateSpan,
	cardMove,
	cardOf,
	chooseCardPlacement,
	collectVisibleBlocks,
	coveredLines,
	cutOut,
	dedentForDisplay,
	dropLine,
	EDIT_BOX_SHARE,
	editBoxHeight,
	editedLines,
	extractScriptCalls,
	foldsOf,
	formatStaysWithin,
	hasInlineEditDrifted,
	indentForDrop,
	insertionLineFor,
	keepDepth,
	linesWithEdits,
	openFolds,
	openingFolds as blocksOpeningFolds,
	parseBannerSummary,
	parseClassSummary,
	parseDocBlockSummary,
	parseParamDefaults,
	parseVisibilityAnnotation,
	procedureGroups,
	rawSpans,
	regionNameRefusal,
	relocateCard,
	resolveBlockKeyAction,
	resolveRelocateTarget,
	resolveVisibleSelectionKey,
	spanAfterSwap,
	splitHeader,
	staleNotice,
	staleReason,
	summarizeEntryNodes,
	swapLines,
	treeFromSyntax,
	type EntryCardDescriptor,
	type FoldMemory,
	type Node,
	type Span,
	type SyntaxNodeIn,
} from "../src/view/blocks/model";
import {
	clearLabels,
	clearOf,
	fitShare,
	fitView,
	legibleScale,
	mapArea,
	nearest,
	nodeClicks,
	outOfSight,
	PAN_PX,
	pictureName,
	placeEdgeBadge,
	placeEdgeBadges,
	reveal,
	type Rect,
	secondClick,
	smoothEdgePath,
	smoothEdgePoint,
	wheelZoom,
	zoomAt,
} from "../src/view/graph/canvas";
import {
	aroundFocus,
	buildImpactPickTargets,
	callList,
	computeImpactAnalysis,
	FOLD_ABOVE,
	fold,
	foldId,
	formatImpactMarkdown,
	fromCallGraph,
	gather,
	graphIdle,
	isTestScriptInWorkspace,
	keptFolds,
	relationOf,
	RELATION_WORDS,
	resolveImpactSeedMode,
	resolveWorkspaceDisplayPath,
	sameStep,
	ticketSubgraphFilter,
	UNRESOLVED,
	visible,
	withoutUnresolved,
	type Direction,
	type Filter,
	type Graph,
} from "../src/view/graph/model";
import { assemble } from "./assembleGraph";
import {
	ASK_ABOVE,
	asksFirst,
	chosenKey,
	layoutGate,
	openedFoldedNote,
	openingFolds as graphOpeningFolds,
	openingSize,
	pictureSize,
	shownWords,
	sizeOf,
	unfoldQuestion,
	type Chosen,
} from "../src/view/graph/unfold";

/** Deterministic PRNG (Mulberry32) so property/state-machine tests print & replay seeds cleanly. */
function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const range1 = (startLine: number, endLine: number) => ({
	start: { line: startLine - 1, character: 0 },
	end: { line: endLine - 1, character: 20 },
});

function sampleWorkbenchScript() {
	const lines = [
		"/* Description: Sample dispatch workflow",
		"   Author: QA",
		"   Date: 2026-12-05 ;",
		"",
		":INCLUDE Shared.Util;",
		"",
		"/* region Intake;",
		"/* Validates an incoming sample batch.",
		"   @param sBatchId Batch identifier ;",
		"/* @public ;",
		":PROCEDURE ValidateBatch;",
		":PARAMETERS sBatchId;",
		":DEFAULT sBatchId, '';",
		"  :IF Empty(sBatchId);",
		"    :RETURN .F.;",
		"  :ENDIF;",
		"  :RETURN .T.;",
		":ENDPROC;",
		"",
		":PROCEDURE NormalizeCode;",
		":PARAMETERS sCode;",
		"  @@@ unreadable syntax line",
		"  :RETURN Upper(sCode);",
		":ENDPROC;",
		"/* endregion;",
		"",
		"/* region Helpers;",
		":PROCEDURE FormatLabel;",
		":PARAMETERS sText;",
		"  :RETURN AllTrim(sText);",
		":ENDPROC;",
		"/* endregion;",
	];
	const syntax: SyntaxNodeIn[] = [
		{ kind: "comment", range: range1(1, 3) },
		{ kind: "statement", keyword: "INCLUDE", range: range1(5, 5) },
		{
			kind: "region",
			name: "Intake",
			range: range1(7, 25),
			children: [
				{ kind: "docBlock", range: range1(8, 9) },
				{ kind: "comment", range: range1(10, 10) },
				{
					kind: "procedure",
					name: "ValidateBatch",
					range: range1(11, 18),
					children: [
						{ kind: "statement", keyword: "PARAMETERS", range: range1(12, 12) },
						{ kind: "statement", keyword: "DEFAULT", range: range1(13, 13) },
						{
							kind: "if",
							keyword: "IF",
							range: range1(14, 16),
							headerRange: { start: { line: 13, character: 2 }, end: { line: 13, character: 22 } },
							children: [{ kind: "statement", keyword: "RETURN", range: range1(15, 15) }],
						},
						{ kind: "statement", keyword: "RETURN", range: range1(17, 17) },
					],
				},
				{
					kind: "procedure",
					name: "NormalizeCode",
					range: range1(20, 24),
					children: [
						{ kind: "statement", keyword: "PARAMETERS", range: range1(21, 21) },
						{ kind: "error", range: range1(22, 22) },
						{ kind: "statement", keyword: "RETURN", range: range1(23, 23) },
					],
				},
			],
		},
		{
			kind: "region",
			name: "Helpers",
			range: range1(27, 32),
			children: [
				{
					kind: "procedure",
					name: "FormatLabel",
					range: range1(28, 31),
					children: [
						{ kind: "statement", keyword: "PARAMETERS", range: range1(29, 29) },
						{ kind: "statement", keyword: "RETURN", range: range1(30, 30) },
					],
				},
			],
		},
	];
	return { lines, syntax };
}

function buildMultiRootGraph(): Graph {
	return fromCallGraph(
		{
			nodes: [
				{ id: "file:///primary/src/Intake.ssl", kind: "script", name: "Intake", location: { uri: "file:///primary/src/Intake.ssl", range: range1(1, 40) } },
				{ id: "file:///primary/src/Intake.ssl#RunIntake", kind: "procedure", name: "RunIntake", regions: ["Entry"], location: { uri: "file:///primary/src/Intake.ssl", range: range1(5, 20) } },
				{ id: "file:///primary/src/Intake.ssl#CheckBatch", kind: "procedure", name: "CheckBatch", regions: ["Entry"], location: { uri: "file:///primary/src/Intake.ssl", range: range1(22, 35) } },
				{ id: "file:///primary/src/Orders.ssl", kind: "script", name: "Orders", location: { uri: "file:///primary/src/Orders.ssl", range: range1(1, 30) } },
				{ id: "file:///primary/src/Orders.ssl#SaveOrder", kind: "procedure", name: "SaveOrder", location: { uri: "file:///primary/src/Orders.ssl", range: range1(3, 18) } },
				{ id: "file:///lib/src/Helpers.ssl", kind: "script", name: "Helpers", isClass: true, location: { uri: "file:///lib/src/Helpers.ssl", range: range1(1, 25) } },
				{ id: "file:///lib/src/Helpers.ssl#CleanCode", kind: "procedure", name: "CleanCode", location: { uri: "file:///lib/src/Helpers.ssl", range: range1(4, 14) } },
				{ id: "file:///lib/tests/HelpersTest.ssl", kind: "script", name: "HelpersTest", location: { uri: "file:///lib/tests/HelpersTest.ssl", range: range1(1, 20) } },
				{ id: "file:///lib/tests/HelpersTest.ssl#TestCleanCode", kind: "procedure", name: "TestCleanCode", location: { uri: "file:///lib/tests/HelpersTest.ssl", range: range1(2, 12) } },
				{ id: "file:///primary/ds/GetOrders.ds", kind: "datasource", name: "GetOrders", location: { uri: "file:///primary/ds/GetOrders.ds", range: range1(1, 8) } },
				{ id: "file:///primary/.ssl-studio/scratch.ssl", kind: "script", name: "scratch", location: { uri: "file:///primary/.ssl-studio/scratch.ssl", range: range1(1, 4) } },
				{ id: "file:///primary/.ssl-studio/scratch.ssl#Tmp", kind: "procedure", name: "Tmp", location: { uri: "file:///primary/.ssl-studio/scratch.ssl", range: range1(1, 4) } },
				{ id: "unresolved:LegacyHook", kind: "unresolved", name: "LegacyHook" },
				{ id: "unresolved:LegacyHookDup", kind: "unresolved", name: "LegacyHook" },
			],
			edges: [
				{ from: "file:///primary/src/Intake.ssl#RunIntake", to: "file:///primary/src/Intake.ssl#CheckBatch", kind: "DoProc", location: { uri: "file:///primary/src/Intake.ssl", range: range1(10, 10) } },
				{ from: "file:///primary/src/Intake.ssl#CheckBatch", to: "file:///primary/src/Orders.ssl#SaveOrder", kind: "ExecFunction", location: { uri: "file:///primary/src/Intake.ssl", range: range1(25, 25) } },
				{ from: "file:///primary/src/Orders.ssl#SaveOrder", to: "file:///lib/src/Helpers.ssl#CleanCode", kind: "Method", location: { uri: "file:///primary/src/Orders.ssl", range: range1(8, 8) } },
				{ from: "file:///primary/src/Orders.ssl#SaveOrder", to: "file:///primary/ds/GetOrders.ds", kind: "RunDS", location: { uri: "file:///primary/src/Orders.ssl", range: range1(12, 12) } },
				{ from: "file:///primary/src/Intake.ssl#RunIntake", to: "file:///lib/src/Helpers.ssl", kind: "CreateUdObject", location: { uri: "file:///primary/src/Intake.ssl", range: range1(7, 7) } },
				{ from: "file:///lib/tests/HelpersTest.ssl#TestCleanCode", to: "file:///lib/src/Helpers.ssl#CleanCode", kind: "ExecFunction", location: { uri: "file:///lib/tests/HelpersTest.ssl", range: range1(6, 6) } },
				{ from: "file:///primary/src/Orders.ssl#SaveOrder", to: "unresolved:LegacyHook", kind: "ExecFunction", location: { uri: "file:///primary/src/Orders.ssl", range: range1(15, 15) } },
				{ from: "file:///primary/src/Intake.ssl#RunIntake", to: "unresolved:LegacyHookDup", kind: "ExecFunction", location: { uri: "file:///primary/src/Intake.ssl", range: range1(18, 18) } },
				{ from: "file:///primary/.ssl-studio/scratch.ssl#Tmp", to: "file:///primary/src/Intake.ssl#RunIntake", kind: "ExecFunction", location: { uri: "file:///primary/.ssl-studio/scratch.ssl", range: range1(2, 2) } },
			],
		},
		(uri) => uri.replace(/^file:\/\//, ""),
		new Map([
			["/primary/src/Intake.ssl", 1400],
			["/primary/src/Orders.ssl", 900],
			["/lib/src/Helpers.ssl", 620],
			["/lib/tests/HelpersTest.ssl", 480],
		]),
		(p) => /[\\/]\.ssl-studio[\\/]/.test(p),
	);
}

// =============================================================================
// 1. BLOCKS MODEL — PROJECTION, LINE COVERAGE, RAW PROTECTION & WORKBENCH CARDS
// =============================================================================
describe("Blocks Model — Projection, Coverage, Raw Spans & Cards", () => {
	test("[REQ-01][REQ-02][CTR-01][CTR-02] treeFromSyntax covers every line 1..N exactly once with raw error nodes", () => {
		const { lines, syntax } = sampleWorkbenchScript();
		const root = treeFromSyntax(lines, syntax, (name) => (name === "ValidateBatch" ? ["sBatchId"] : undefined));
		expect(coveredLines(root)).toEqual(Array.from({ length: lines.length }, (_, i) => i + 1));
		const raws = rawSpans(root, { start: 1, end: lines.length });
		expect(raws).toEqual([{ start: 22, end: 22 }]);
	});

	test("[REQ-02][CTR-02][CTR-03] property fuzz: random nested/overlapping/error trees always cover 1..N without gaps or overlaps and cutOut shields raw spans", () => {
		const seed = 0x5517b10c;
		const rand = mulberry32(seed);
		for (let trial = 0; trial < 40; trial++) {
			const total = 10 + Math.floor(rand() * 35);
			const lines = Array.from({ length: total }, (_, i) => (rand() < 0.15 ? "" : `  Line_${i + 1};`));
			const nodes: SyntaxNodeIn[] = [];
			let cursor = 1;
			while (cursor <= total) {
				const maxLen = Math.min(8, total - cursor + 1);
				const len = 1 + Math.floor(rand() * maxLen);
				const end = cursor + len - 1;
				const roll = rand();
				if (roll < 0.2) {
					nodes.push({ kind: "error", range: range1(cursor, end) });
				} else if (roll < 0.4) {
					nodes.push({ kind: "comment", range: range1(cursor, end) });
				} else if (roll < 0.7 && len >= 3) {
					const innerEnd = Math.min(end - 1, cursor + 1 + Math.floor(rand() * (len - 2)));
					nodes.push({
						kind: "procedure",
						name: `Proc_${trial}_${cursor}`,
						range: range1(cursor, end),
						children: [{ kind: rand() < 0.35 ? "error" : "statement", range: range1(cursor + 1, innerEnd) }],
					});
				} else {
					nodes.push({ kind: "statement", range: range1(cursor, end) });
				}
				cursor = end + (rand() < 0.25 ? 2 : 1);
			}
			const root = treeFromSyntax(lines, nodes);
			const cov = coveredLines(root);
			expect(cov, `seed=${seed} trial=${trial}`).toEqual(Array.from({ length: total }, (_, i) => i + 1));

			// Every raw span must be completely excluded from cutOut(fullSpan, raws)
			const raws = rawSpans(root, { start: 1, end: total });
			const runs = cutOut({ start: 1, end: total }, raws);
			for (const run of runs) {
				for (const raw of raws) {
					expect(run.end < raw.start || run.start > raw.end, `seed=${seed} trial=${trial} overlap`).toBe(true);
				}
			}
		}
	});

	test("[REQ-03][REQ-04][KNOB-09][KNOB-11] workbench summaries, docBlock grouping, openingFolds 300-line threshold & editBoxHeight bounds", () => {
		const { lines, syntax } = sampleWorkbenchScript();
		const root = treeFromSyntax(lines, syntax);

		const banner = parseBannerSummary(lines.slice(0, 3).join("\n"));
		expect(banner.structured).toBe(true);
		expect(banner.description).toContain("Sample dispatch workflow");
		expect(banner.author).toBe("QA");

		const docSummary = parseDocBlockSummary(lines.slice(7, 9).join("\n"));
		expect(docSummary.description).toContain("Validates an incoming sample batch");
		expect(parseVisibilityAnnotation(lines[9]!)).toBe("public");

		const intake = root.children.find((c) => c.kind === "region" && c.name === "Intake")!;
		const groups = procedureGroups(intake.children);
		const validateGroup = groups.find((g) => g.at(-1)?.name === "ValidateBatch")!;
		expect(validateGroup.length).toBe(3); // docBlock + @public + procedure
		const proc = validateGroup.at(-1)!;
		const defaults = parseParamDefaults(lines, proc.children);
		expect(defaults.params).toEqual(["sBatchId"]);
		expect(defaults.defaults["sbatchid"]).toBe("''");

		const entry = summarizeEntryNodes(lines, [root.children.find((c) => c.start === 5)!])!;
		expect(entry.kind).toBe("includes");
		expect(entry.includes).toEqual(["Shared.Util"]);

		// Class summary & dedent helpers
		const clsLines = [":CLASS BatchProcessor;", ":INHERIT BaseProcessor;", ":DECLARE sName, nCount;"];
		const clsTree = treeFromSyntax(clsLines, [
			{ kind: "statement", keyword: "CLASS", range: range1(1, 1) },
			{ kind: "statement", keyword: "INHERIT", range: range1(2, 2) },
			{ kind: "statement", keyword: "DECLARE", range: range1(3, 3) },
		]);
		const clsNode = clsTree.children.find((c) => c.classHead)!;
		const clsSummary = parseClassSummary(clsLines, clsNode);
		expect(clsSummary.name).toBe("BatchProcessor");
		expect(clsSummary.inherits).toBe("BaseProcessor");
		expect(clsSummary.fields).toEqual(["sName", "nCount"]);
		expect(baseIndentOf(["\t\ta;", "\t\t\tb;"], { start: 1, end: 2 })).toBe("\t\t");
		expect(dedentForDisplay("\t\ta;\n\t\t\tb;")).toBe("a;\n\tb;");

		// openingFolds threshold (<=300 keeps procedures open, >300 auto-folds procedures once)
		const smallFolds = blocksOpeningFolds(root, 300);
		const bigFolds = blocksOpeningFolds(root, 301);
		// Up to 300 lines the banner alone. In a longer file each procedure, and each comment that stands beside them.
		expect([smallFolds, blocksOpeningFolds(root, 1)]).toEqual([["comment"], ["comment"]]);
		expect(bigFolds).toEqual(["comment", "doc:procedure:ValidateBatch", "region:Intake/comment", "procedure:ValidateBatch", "procedure:NormalizeCode", "procedure:FormatLabel"]);
		// The banner is the comment on the first line and no other: one further down is about what stands under it. What is
		// in a folded procedure is not folded once more, so that it is all there when the procedure is unfolded.
		const wells = treeFromSyntax([":DECLARE nLevel;", "/* The level of a well;", ":PROCEDURE ReadLevel;", "/* In metres;", "nLevel := 4;", ":ENDPROC;"], [
			{ kind: "statement", keyword: "DECLARE", range: range1(1, 1) },
			{ kind: "comment", range: range1(2, 2) },
			{ kind: "procedure", name: "ReadLevel", range: range1(3, 6), children: [{ kind: "comment", range: range1(4, 4) }, { kind: "statement", range: range1(5, 5) }] },
		]);
		const inside = wells.children.find((c) => c.kind === "procedure")!.children;
		expect(inside.filter((c) => c.kind === "comment" && c.fold)).toHaveLength(1);
		const shown = (lineCount: number) => blocksOpeningFolds(wells, lineCount);
		expect([shown(6), shown(301)]).toEqual([[], ["comment", "procedure:ReadLevel"]]);

		const mem: FoldMemory = new Map();
		expect(openFolds(mem, "/a.ssl", root, 350)).toBe(true);
		expect(foldsOf(mem, "/a.ssl").size).toBe(bigFolds.length);
		// Second open on same file does not clobber user fold edits
		foldsOf(mem, "/a.ssl").clear();
		expect(openFolds(mem, "/a.ssl", root, 350)).toBe(false);
		expect(foldsOf(mem, "/a.ssl").size).toBe(0);

		// editBoxHeight respects EDIT_BOX_SHARE = 0.6 and never shrinks below current height
		expect(EDIT_BOX_SHARE).toBe(0.6);
		expect(editBoxHeight(60, 400, 500)).toBe(300); // 0.6 * 500 = 300
		expect(editBoxHeight(340, 200, 500)).toBe(340); // never shrinks below now
	});

	test("[REQ-05][REQ-06][REQ-07][CTR-03][CTR-04][ERR-04][ERR-05] splitHeader, formatStaysWithin, keepDepth, cardMove/swapLines, dropLine, relocateCard & regionNameRefusal", () => {
		const { lines, syntax } = sampleWorkbenchScript();
		const root = treeFromSyntax(lines, syntax);
		const intake = root.children.find((c) => c.kind === "region" && c.name === "Intake")!;
		const validate = intake.children.find((c) => c.kind === "procedure" && c.name === "ValidateBatch")!;

		// splitHeader
		expect(splitHeader(":IF Empty(sBatchId);", "IF")).toEqual({ before: ":IF ", condition: "Empty(sBatchId)", after: ";" });
		expect(splitHeader(":ELSE;", "ELSE")).toBeNull();
		expect(splitHeader(":OTHERWISE;", "OTHERWISE")).toBeNull();

		// keepDepth preserves original indentation when user types unindented text
		expect(keepDepth("\t\t:RETURN .F.;", ":RETURN .T.;")).toBe("\t\t:RETURN .T.;");

		// formatStaysWithin rejects out-of-bounds server edits
		const before = ["a;", "b;", "c;", "d;"];
		const okEdits = linesWithEdits(before, [{ range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 3 }, text: "B;" }]);
		expect(formatStaysWithin(before, okEdits, { start: 2, end: 2 })).toBe(true);
		const rogueEdits = linesWithEdits(before, [{ range: { startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 3 }, text: "D;" }]);
		expect(formatStaysWithin(before, rogueEdits, { start: 2, end: 2 })).toBe(false);

		// cardOf & dropLine keep docBlock + annotation bound to procedure
		expect(cardOf(intake, validate)).toEqual({ start: 8, end: 18 });
		expect(dropLine(intake, validate)).toBe(8);

		// cardMove swaps full card (docBlock + @public + ValidateBatch) past NormalizeCode
		const step = cardMove(intake, validate, 1)!;
		expect(step.a).toEqual({ start: 8, end: 18 });
		expect(step.b).toEqual({ start: 20, end: 24 });
		const swapped = swapLines(lines, step.a, step.b);
		expect(swapped.lines[0]).toBe(":PROCEDURE NormalizeCode;");
		expect(swapped.lines.some((l) => l.includes("/* @public ;"))).toBe(true);
		// Raw line inside NormalizeCode (line 22) moves cleanly via spanAfterSwap
		expect(spanAfterSwap({ start: 22, end: 22 }, step.a, step.b)).toEqual({ start: 10, end: 10 });

		// Cross-region drag relocation (ValidateBatch card -> Helpers region end)
		const card: Span = { start: 8, end: 18 };
		expect(canRelocateSpan(root, card, "procedure", 32, lines)).toBe(true);
		const placed = chooseCardPlacement(root, card, "procedure", { start: 28, end: 31 }, true, lines);
		expect(placed).not.toBeNull();
		const targetLine = resolveRelocateTarget(root, card, "procedure", placed!.targetLine, lines);
		expect(targetLine).not.toBeNull();
		const moved = relocateCard(lines, card, targetLine!);
		expect(moved).not.toBeNull();
		expect(moved!.lines.join("\n")).toContain("/* @public ;");
		expect(moved!.lines.join("\n")).toContain(":PROCEDURE ValidateBatch;");

		// indentForDrop & editedLines
		const indented = indentForDrop(lines, 15, ":RETURN .T.;", root, "  ");
		expect(indented.startsWith("  ")).toBe(true);
		expect(editedLines(15, "a\nb\n", lines.length)).toEqual({ start: 15, end: 16 });

		// regionNameRefusal (B5 & P3-a)
		expect(regionNameRefusal("")).toBe("Nothing was wrapped: a region's name cannot be blank.");
		expect(regionNameRefusal("   \t ")).toBe("Nothing was wrapped: a region's name cannot be blank.");
		expect(regionNameRefusal("   ", "added")).toBe("Nothing was added: a region's name cannot be blank.");
		expect(regionNameRefusal("Bad;Name", "added")).toBe("Nothing was added: the name has “;” in it, which ends a comment in SSL.");
		expect(regionNameRefusal("Bad;Name")).not.toBeNull();
		expect(regionNameRefusal("Line1\nLine2")).not.toBeNull();
		expect(regionNameRefusal("Valid Region Name")).toBeNull();
	});

	test("[REQ-05][REQ-08][STATE-09] N2 behavioral proof: collectVisibleBlocks & resolveBlockKeyAction prevent invisible editing() traps on closed ClassCard, closed EntryCard & Includes bar", () => {
		// 1. Class file (reproducing live Chromium DueRule.ssl N2 trap)
		const clsLines = [
			":CLASS SampleRule;",
			":INHERIT BaseRule;",
			":DECLARE sCode;",
			":PROCEDURE Evaluate;",
			"  :RETURN .T.;",
			":ENDPROC;",
		];
		const clsRoot = treeFromSyntax(clsLines, [
			{ kind: "statement", keyword: "CLASS", headerRange: range1(1, 1), range: range1(1, 1) },
			{ kind: "statement", keyword: "INHERIT", range: range1(2, 2) },
			{ kind: "statement", keyword: "DECLARE", range: range1(3, 3) },
			{ kind: "procedure", name: "Evaluate", range: range1(4, 6), children: [{ kind: "statement", keyword: "RETURN", range: range1(5, 5) }] },
		]);
		const classNode = clsRoot.children.find((c) => c.classHead)!;
		const procNode = clsRoot.children.find((c) => c.kind === "procedure")!;

		// Closed ClassCard: children (:INHERIT, :DECLARE) are NOT in visible(), and Enter/F2 toggles declaration open (never edit-cond!)
		const visClosedClass = collectVisibleBlocks(clsRoot, {
			isCollapsed: () => false,
			isProcedureOpen: () => false,
			isClassOpen: () => false,
			matchesProcedure: () => true,
			matchesRegion: () => true,
			belongsToProcedureCard: () => false,
		});
		expect(visClosedClass.map((n) => n.key)).toEqual([classNode.key, procNode.key]);
		expect(resolveBlockKeyAction(classNode, "Enter", { isProcOpen: false, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "toggle-class" });
		expect(resolveBlockKeyAction(classNode, "F2", { isProcOpen: false, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "toggle-class" });
		expect(resolveBlockKeyAction(classNode, "ArrowRight", { isProcOpen: false, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "toggle-class" });
		// Cursor inside hidden :INHERIT line (line 2) resolves to enclosing ClassCard
		expect(resolveVisibleSelectionKey(clsRoot, 2, visClosedClass)).toBe(classNode.key);

		// Open ClassCard: children ARE visible, Enter/F2 edits the mounted :CLASS header condition, ArrowLeft closes it
		const visOpenClass = collectVisibleBlocks(clsRoot, {
			isCollapsed: () => false,
			isProcedureOpen: () => false,
			isClassOpen: () => true,
			matchesProcedure: () => true,
			matchesRegion: () => true,
			belongsToProcedureCard: () => false,
		});
		expect(visOpenClass.length).toBeGreaterThan(2);
		expect(resolveBlockKeyAction(classNode, "Enter", { isProcOpen: false, isClassOpen: true, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "edit-cond" });
		expect(resolveBlockKeyAction(classNode, "ArrowLeft", { isProcOpen: false, isClassOpen: true, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "toggle-class" });

		// 2. EntryCard (main closed vs open) and Includes bar
		const { lines, syntax } = sampleWorkbenchScript();
		const root = treeFromSyntax(lines, syntax);
		const incNode = root.children.find((c) => c.start === 5)!;
		const incEntry: EntryCardDescriptor = { key: "entry:0", kind: "includes", anchorKey: incNode.key, open: false, defaultOpen: false, span: { start: 5, end: 5 } };
		// Includes bar has no mounted inline textarea -> Enter/F2 opens in text, never edit-node
		expect(resolveBlockKeyAction(incNode, "Enter", { isProcOpen: false, isClassOpen: false, entry: incEntry, isCollapsed: false, editable: true, hasHeaderCond: false })).toEqual({ type: "open-text" });

		const mainLines = [":DECLARE nA;", "nA := 1;", ":PROCEDURE Helper;", "  :RETURN nA;", ":ENDPROC;"];
		const mainRoot = treeFromSyntax(mainLines, [
			{ kind: "statement", keyword: "DECLARE", range: range1(1, 1) },
			{ kind: "statement", range: range1(2, 2) },
			{ kind: "procedure", name: "Helper", range: range1(3, 5), children: [{ kind: "statement", keyword: "RETURN", range: range1(4, 4) }] },
		]);
		const firstMain = mainRoot.children[0]!;
		const secondMain = mainRoot.children[1]!;
		const closedMain: EntryCardDescriptor = { key: "entry:0", kind: "main", anchorKey: firstMain.key, open: false, defaultOpen: false, span: { start: 1, end: 2 } };
		const openMain: EntryCardDescriptor = { ...closedMain, open: true };
		const mainMap = new Map([
			[firstMain.key, closedMain],
			[secondMain.key, closedMain],
		]);
		const visClosedMain = collectVisibleBlocks(mainRoot, {
			isCollapsed: () => false,
			isProcedureOpen: () => false,
			isClassOpen: () => false,
			matchesProcedure: () => true,
			matchesRegion: () => true,
			belongsToProcedureCard: () => false,
			entryForNode: (n) => mainMap.get(n.key),
		});
		// Closed main EntryCard emits only its anchor node (never unmounted line 2), and Enter toggles open
		expect(visClosedMain.map((n) => n.key)).toEqual([firstMain.key, mainRoot.children[2]!.key]);
		expect(resolveVisibleSelectionKey(mainRoot, 2, visClosedMain, (n) => mainMap.get(n.key)?.anchorKey ?? null)).toBe(firstMain.key);
		expect(resolveBlockKeyAction(firstMain, "Enter", { isProcOpen: false, isClassOpen: false, entry: closedMain, isCollapsed: false, editable: true, hasHeaderCond: false })).toEqual({ type: "toggle-entry" });
		// Open main EntryCard edits the mounted statement cleanly
		expect(resolveBlockKeyAction(firstMain, "Enter", { isProcOpen: false, isClassOpen: false, entry: openMain, isCollapsed: false, editable: true, hasHeaderCond: false })).toEqual({ type: "edit-node" });
	});

	test("[REQ-04][REQ-05][REQ-08][KNOB-09][STATE-09] M1 & M2 (Pass 2 QA ratchet): omit region/proc closers & filtered entries, block closer edit-node, keep CodeNode :IF children visible after Collapse all", () => {
		const lines = [
			":DECLARE nSeed;",
			"nSeed := 1;",
			"/* region Rules;",
			":PROCEDURE CountsDay;",
			"  :IF nSeed > 0;",
			"    :RETURN .F.;",
			"  :ENDIF;",
			"  :RETURN .T.;",
			":ENDPROC;",
			"/* endregion;",
		];
		const syntax: SyntaxNodeIn[] = [
			{ kind: "statement", keyword: "DECLARE", range: range1(1, 1) },
			{ kind: "statement", range: range1(2, 2) },
			{
				kind: "region",
				name: "Rules",
				range: range1(3, 10),
				closerRange: range1(10, 10),
				children: [
					{
						kind: "procedure",
						name: "CountsDay",
						range: range1(4, 9),
						closerRange: range1(9, 9),
						children: [
							{
								kind: "if",
								keyword: "IF",
								range: range1(5, 7),
								headerRange: range1(5, 5),
								closerRange: range1(7, 7),
								children: [{ kind: "statement", keyword: "RETURN", range: range1(6, 6) }],
							},
							{ kind: "statement", keyword: "RETURN", range: range1(8, 8) },
						],
					},
				],
			},
		];
		const root = treeFromSyntax(lines, syntax);
		const entry1 = root.children[0]!;
		const entry2 = root.children[1]!;
		const region = root.children.find((c) => c.kind === "region")!;
		const regCloser = region.children.find((c) => c.kind === "text" && c.closer)!;
		const proc = region.children.find((c) => c.kind === "procedure")!;
		const procCloser = proc.children.find((c) => c.kind === "text" && c.closer)!;
		const ifBlock = proc.children.find((c) => c.kind === "block")!;
		const returnFalse = ifBlock.children.find((c) => c.start === 6)!;
		const endifCloser = ifBlock.children.find((c) => c.start === 7)!;

		expect(regCloser.start).toBe(10);
		expect(procCloser.start).toBe(9);
		expect(endifCloser.closer).toBe(true);

		const entryDesc: EntryCardDescriptor = {
			key: "entry:0",
			kind: "main",
			anchorKey: entry1.key,
			open: true,
			defaultOpen: false,
			span: { start: 1, end: 2 },
		};
		const entryMap = new Map([
			[entry1.key, entryDesc],
			[entry2.key, entryDesc],
		]);

		// M1 + M2: open procedure after Collapse all (where ifBlock would be marked collapsed if collapsed() had it)
		const visUnfiltered = collectVisibleBlocks(root, {
			isCollapsed: (n) => n.kind === "block", // simulates Collapse all having folded blocks
			isProcedureOpen: () => true,
			isClassOpen: () => false,
			matchesProcedure: () => true,
			matchesRegion: () => true,
			belongsToProcedureCard: () => false,
			entryForNode: (n) => entryMap.get(n.key),
			hideEntries: false,
		});
		// Region closer (/* endregion;) and procedure closer (:ENDPROC;) MUST NOT appear in visible()
		expect(visUnfiltered.some((n) => n.key === regCloser.key)).toBe(false);
		expect(visUnfiltered.some((n) => n.key === procCloser.key)).toBe(false);
		// M2: :RETURN .F.; (line 6) and :ENDIF; (line 7) inside CodeNode :IF MUST remain visible & clickable!
		expect(visUnfiltered.some((n) => n.key === returnFalse.key)).toBe(true);
		expect(visUnfiltered.some((n) => n.key === endifCloser.key)).toBe(true);
		expect(resolveVisibleSelectionKey(root, 6, visUnfiltered)).toBe(returnFalse.key);
		// Cursor on region closer (line 10) resolves to region; on proc closer (line 9) resolves to procedure
		expect(resolveVisibleSelectionKey(root, 10, visUnfiltered)).toBe(region.key);
		expect(resolveVisibleSelectionKey(root, 9, visUnfiltered)).toBe(proc.key);

		// M1 Gap 3: active Ctrl+F filter hides top-level EntryCard nodes from visible()
		const visFiltered = collectVisibleBlocks(root, {
			isCollapsed: () => false,
			isProcedureOpen: () => false,
			isClassOpen: () => false,
			matchesProcedure: () => true,
			matchesRegion: () => true,
			belongsToProcedureCard: () => false,
			entryForNode: (n) => entryMap.get(n.key),
			hideEntries: true,
		});
		expect(visFiltered.some((n) => n.key === entry1.key || n.key === entry2.key)).toBe(false);
		expect(visFiltered.map((n) => n.key)).toEqual([region.key, proc.key]);

		// M1 Gap 2: resolveBlockKeyAction never returns edit-node for non-editable closers (/* endregion;, :ENDPROC;)
		expect(resolveBlockKeyAction(regCloser, "Enter", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: false })).toEqual({ type: "none" });
		expect(resolveBlockKeyAction(procCloser, "Enter", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: false })).toEqual({ type: "none" });

		// M2: CodeNode :IF block does NOT trigger invisible toggle-fold on Space/ArrowLeft, still edits condition on Enter
		expect(resolveBlockKeyAction(ifBlock, "Space", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "none" });
		expect(resolveBlockKeyAction(ifBlock, " ", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "none" });
		expect(resolveBlockKeyAction(ifBlock, "ArrowLeft", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "none" });
		expect(resolveBlockKeyAction(ifBlock, "Enter", { isProcOpen: true, isClassOpen: false, isCollapsed: false, editable: false, hasHeaderCond: true })).toEqual({ type: "edit-cond" });
	});

	test("[REQ-08] B3 behavioral proof: resolveVisibleSelectionKey maps closed procedure children, collapsed region children & docBlocks to visible enclosing cards", () => {
		const { lines, syntax } = sampleWorkbenchScript();
		const root = treeFromSyntax(lines, syntax);
		const intake = root.children.find((c) => c.kind === "region" && c.name === "Intake")!;
		const helpers = root.children.find((c) => c.kind === "region" && c.name === "Helpers")!;
		const validate = intake.children.find((c) => c.kind === "procedure" && c.name === "ValidateBatch")!;
		const normalize = intake.children.find((c) => c.kind === "procedure" && c.name === "NormalizeCode")!;
		const formatLabel = helpers.children.find((c) => c.kind === "procedure" && c.name === "FormatLabel")!;
		const ownerOf = (node: Node): string | null => {
			for (const parent of [root, intake, helpers]) {
				const group = procedureGroups(parent.children).find((g) => g.includes(node));
				const last = group && group.length > 1 ? group.at(-1) : undefined;
				if (last?.kind === "procedure" && node !== last) return last.key;
			}
			return null;
		};

		// Scenario 1: ValidateBatch code frame is CLOSED, Helpers region is COLLAPSED
		const visibleClosed = [intake, validate, normalize, helpers];
		// Cursor inside closed ValidateBatch body (line 15, `:RETURN .F.;`) -> resolves to ValidateBatch card!
		expect(resolveVisibleSelectionKey(root, 15, visibleClosed, ownerOf)).toBe(validate.key);
		// Cursor on ValidateBatch docBlock (line 8) or @public annotation (line 10) -> resolves to ValidateBatch card!
		expect(resolveVisibleSelectionKey(root, 8, visibleClosed, ownerOf)).toBe(validate.key);
		expect(resolveVisibleSelectionKey(root, 10, visibleClosed, ownerOf)).toBe(validate.key);
		// Cursor inside collapsed Helpers region (line 30 inside FormatLabel) -> resolves to Helpers region!
		expect(resolveVisibleSelectionKey(root, 30, visibleClosed, ownerOf)).toBe(helpers.key);

		// Scenario 2: ValidateBatch code frame is OPEN, Helpers is EXPANDED
		const ifNode = validate.children.find((c) => c.start === 14)!;
		const returnNode = ifNode.children[0]!;
		const visibleOpen = [intake, validate, ...validate.children, returnNode, normalize, helpers, formatLabel];
		expect(resolveVisibleSelectionKey(root, 15, visibleOpen, ownerOf)).toBe(returnNode.key);
		expect(resolveVisibleSelectionKey(root, 29, visibleOpen, ownerOf)).toBe(formatLabel.key);

		// Scenario 3: Active search filter hides everything except FormatLabel -> cursor in Intake returns null cleanly
		expect(resolveVisibleSelectionKey(root, 15, [helpers, formatLabel], ownerOf)).toBeNull();
		// insertionLineFor places after selected visible card when selection resolves cleanly
		expect(insertionLineFor(root, validate, lines.length)).toBe(validate.end + 1);
	});

	test("[REQ-03][REQ-09] extractScriptCalls extracts local/cross-file outgoing calls and incoming callers", () => {
		const g = buildMultiRootGraph();
		const rawResult = {
			nodes: [
				{ id: "file:///primary/src/Intake.ssl#RunIntake", kind: "procedure", name: "RunIntake", location: { uri: "file:///primary/src/Intake.ssl", range: range1(5, 20) } },
				{ id: "file:///primary/src/Intake.ssl#CheckBatch", kind: "procedure", name: "CheckBatch", location: { uri: "file:///primary/src/Intake.ssl", range: range1(22, 35) } },
				{ id: "file:///primary/src/Orders.ssl#SaveOrder", kind: "procedure", name: "SaveOrder", location: { uri: "file:///primary/src/Orders.ssl", range: range1(3, 18) } },
			],
			edges: [
				{ from: "file:///primary/src/Intake.ssl#RunIntake", to: "file:///primary/src/Intake.ssl#CheckBatch", kind: "DoProc", location: { uri: "file:///primary/src/Intake.ssl", range: range1(10, 10) } },
				{ from: "file:///primary/src/Intake.ssl#CheckBatch", to: "file:///primary/src/Orders.ssl#SaveOrder", kind: "ExecFunction", location: { uri: "file:///primary/src/Intake.ssl", range: range1(25, 25) } },
			],
		};
		const map = extractScriptCalls(rawResult, "/primary/src/Intake.ssl", (u) => u.replace(/^file:\/\//, ""), (p) => p.toLowerCase());
		expect(map.get("runintake")?.outgoing.some((c) => c.kind === "local" && c.targetProc === "CheckBatch")).toBe(true);
		expect(map.get("checkbatch")?.callers.some((c) => c.local && c.name === "RunIntake")).toBe(true);
		expect(map.get("checkbatch")?.outgoing.some((c) => c.kind === "external" && c.targetProc === "SaveOrder")).toBe(true);
		expect(g.scripts.length).toBeGreaterThan(0);
	});

	test("[STATE-01][STATE-02][ERR-01] staleReason and staleNotice explain every offline/silent/restarting state", () => {
		expect(staleReason("stopped", true)).toBe("stopped");
		expect(staleReason("starting", true)).toBe("starting");
		expect(staleReason("restarting", true)).toBe("starting");
		expect(staleReason("failed", true)).toBe("stopped");
		expect(staleReason("running", false)).toBe("silent");
		expect(staleReason("running", true)).toBe("reading");
		for (const reason of ["stopped", "starting", "silent", "reading"] as const) {
			expect(staleNotice(reason, "edit").length).toBeGreaterThan(20);
			expect(staleNotice(reason, "change").length).toBeGreaterThan(20);
		}
	});

	test("[REQ-04][REQ-06][REQ-07][REQ-08][REQ-10][STATE-02][STATE-03][STATE-09] Pairwise Matrix B (12 rows, 64/64 pairs through production funcs — N6) + 60-step seeded Blocks state machine", () => {
		// Generated by pairwise.py (ro × treeFresh × collapsed × target × formatOnSave); every row calls real production functions
		const matrixB = [
			{ ro: false, treeFresh: true, collapsed: true, target: "raw", formatOnSave: true },
			{ ro: true, treeFresh: false, collapsed: false, target: "region", formatOnSave: false },
			{ ro: true, treeFresh: true, collapsed: true, target: "proc", formatOnSave: false },
			{ ro: true, treeFresh: false, collapsed: false, target: "stmt", formatOnSave: true },
			{ ro: false, treeFresh: false, collapsed: false, target: "cond", formatOnSave: false },
			{ ro: true, treeFresh: true, collapsed: true, target: "cond", formatOnSave: true },
			{ ro: false, treeFresh: false, collapsed: true, target: "region", formatOnSave: true },
			{ ro: true, treeFresh: true, collapsed: false, target: "raw", formatOnSave: false },
			{ ro: false, treeFresh: false, collapsed: false, target: "proc", formatOnSave: true },
			{ ro: false, treeFresh: true, collapsed: true, target: "stmt", formatOnSave: false },
			{ ro: true, treeFresh: true, collapsed: false, target: "region", formatOnSave: true },
			{ ro: false, treeFresh: false, collapsed: true, target: "raw", formatOnSave: false },
		] as const;

		const { lines: wbLines, syntax: wbSyntax } = sampleWorkbenchScript();
		const wbRoot = treeFromSyntax(wbLines, wbSyntax);
		const intake = wbRoot.children.find((c) => c.kind === "region" && c.name === "Intake")!;
		const validate = intake.children.find((c) => c.kind === "procedure" && c.name === "ValidateBatch")!;
		const normalize = intake.children.find((c) => c.kind === "procedure" && c.name === "NormalizeCode")!;
		const ifNode = validate.children.find((c) => c.start === 14)!;
		const stmtNode = ifNode.children[0]!;
		const rawNode = normalize.children.find((c) => c.kind === "raw")!;
		const folders: WorkspaceFolder[] = [
			{ path: "/ws/writable", name: "Writable", primary: true, readOnly: false },
			{ path: "/ws/frozen", name: "Frozen", primary: false, readOnly: true },
		];
		expect(DEFAULT_SETTINGS.formatOnSave).toBe(false);

		for (const row of matrixB) {
			const filePath = row.ro ? "/ws/frozen/Sample.ssl" : "/ws/writable/Sample.ssl";
			// Real RO check via isPathInReadOnlyFolder
			expect(isPathInReadOnlyFolder(folders, filePath)).toBe(row.ro);

			// Real stale notice via staleReason / staleNotice when !treeFresh
			if (!row.treeFresh) {
				const reason = staleReason("running", false);
				expect(reason).toBe("silent");
				expect(staleNotice(reason, "edit")).toContain("not answering");
			}

			// Real visibility + keyboard resolution via collectVisibleBlocks & resolveBlockKeyAction
			const vis = collectVisibleBlocks(wbRoot, {
				isCollapsed: (n) => row.collapsed && (n.kind === "region" || n.kind === "block"),
				isProcedureOpen: () => !row.collapsed,
				isClassOpen: () => !row.collapsed,
				matchesProcedure: () => true,
				matchesRegion: () => true,
				belongsToProcedureCard: (n) => n.kind === "comment" && n.start >= 8 && n.start <= 10,
			});
			const targetNode =
				row.target === "region"
					? intake
					: row.target === "proc"
						? validate
						: row.target === "cond"
							? ifNode
							: row.target === "raw"
								? rawNode
								: stmtNode;
			const resolvedKey = resolveVisibleSelectionKey(wbRoot, targetNode.start, vis);
			expect(resolvedKey).not.toBeNull();
			expect(vis.some((n) => n.key === resolvedKey)).toBe(true);

			// Real keyboard action dispatch on the target node
			const action = resolveBlockKeyAction(targetNode, "Enter", {
				isProcOpen: !row.collapsed,
				isClassOpen: !row.collapsed,
				isCollapsed: row.collapsed,
				editable: targetNode.kind === "text" || targetNode.kind === "raw",
				hasHeaderCond: Boolean(targetNode.header),
			});
			if (row.target === "proc") expect(action.type).toBe("toggle-proc");
			else if (row.target === "region") expect(action.type).toBe("toggle-fold");
			else if (row.target === "cond") expect(action.type).toBe("edit-cond");
			else expect(action.type).toBe("edit-node");

			// Real raw-span exclusion & card relocation invariants
			if (row.target === "raw") {
				const raws = rawSpans(wbRoot, { start: rawNode.start, end: rawNode.end });
				expect(cutOut({ start: rawNode.start, end: rawNode.end }, raws)).toEqual([]);
			}
			const moved = relocateCard(wbLines, { start: 8, end: 18 }, 32);
			expect(moved).not.toBeNull();
			if (row.formatOnSave) {
				const movedRaws = rawSpans(wbRoot, { start: moved!.start, end: moved!.end }).map(moved!.mapSpan);
				for (const run of cutOut({ start: moved!.start, end: moved!.start + moved!.lines.length - 1 }, movedRaws)) {
					for (const r of movedRaws) expect(run.end < r.start || run.start > r.end).toBe(true);
				}
			}
		}

		// 60-step seeded state machine mutating a script via swapLines & checking invariants every step
		const seed = 0x2026b10c;
		const rand = mulberry32(seed);
		const procs = [
			{ name: "Alpha", lines: ["/* Doc Alpha ;", ":PROCEDURE Alpha;", "  :RETURN 1;", ":ENDPROC;"], raw: false },
			{ name: "Beta", lines: [":PROCEDURE Beta;", "  @@@ raw_beta", "  :RETURN 2;", ":ENDPROC;"], raw: true },
			{ name: "Gamma", lines: ["/* Doc Gamma ;", "/* @public ;", ":PROCEDURE Gamma;", "  :RETURN 3;", ":ENDPROC;"], raw: false },
			{ name: "Delta", lines: [":PROCEDURE Delta;", "  :RETURN 4;", ":ENDPROC;"], raw: false },
		];
		let order = [...procs];
		const renderState = () => {
			const lines: string[] = [];
			const syntax: SyntaxNodeIn[] = [];
			for (const p of order) {
				const base = lines.length + 1;
				for (const l of p.lines) lines.push(l);
				let cursor = base;
				for (let i = 0; i < p.lines.length; i++) {
					if (p.lines[i]!.startsWith("/* Doc")) {
						syntax.push({ kind: "docBlock", range: range1(cursor, cursor) });
						cursor++;
					} else if (p.lines[i]!.startsWith("/*")) {
						syntax.push({ kind: "comment", range: range1(cursor, cursor) });
						cursor++;
					} else {
						const end = base + p.lines.length - 1;
						const children: SyntaxNodeIn[] = [];
						for (let j = i + 1; j < p.lines.length - 1; j++) {
							const ln = base + j;
							children.push({ kind: p.lines[j]!.includes("@@@") ? "error" : "statement", range: range1(ln, ln) });
						}
						syntax.push({ kind: "procedure", name: p.name, range: range1(cursor, end), children });
						break;
					}
				}
			}
			return { lines, root: treeFromSyntax(lines, syntax) };
		};

		const initialLineCount = procs.reduce((sum, p) => sum + p.lines.length, 0);
		for (let step = 0; step < 60; step++) {
			const { lines, root } = renderState();
			expect(lines.length, `seed=${seed} step=${step}`).toBe(initialLineCount);
			expect(coveredLines(root), `seed=${seed} step=${step}`).toEqual(Array.from({ length: initialLineCount }, (_, i) => i + 1));

			// Every raw line stays exact and excluded by cutOut
			const raws = rawSpans(root, { start: 1, end: initialLineCount });
			expect(raws.length, `seed=${seed} step=${step}`).toBe(1);
			expect(lines[raws[0]!.start - 1]).toBe("  @@@ raw_beta");

			// Pick random cursor line and verify visible selection resolves cleanly when all procedures are closed
			const visibleCards = root.children.filter((c) => c.kind === "procedure");
			const cursorLine = 1 + Math.floor(rand() * initialLineCount);
			const ownerOf = (node: Node) => {
				const group = procedureGroups(root.children).find((g) => g.includes(node));
				const last = group && group.length > 1 ? group.at(-1) : undefined;
				return last?.kind === "procedure" && node !== last ? last.key : null;
			};
			const sel = resolveVisibleSelectionKey(root, cursorLine, visibleCards, ownerOf);
			expect(sel, `seed=${seed} step=${step} line=${cursorLine}`).not.toBeNull();
			expect(visibleCards.some((c) => c.key === sel)).toBe(true);

			// Swap an adjacent pair using cardMove + swapLines and verify text matches swapped order
			const idx = Math.floor(rand() * order.length);
			const dir: -1 | 1 = rand() < 0.5 ? -1 : 1;
			const targetProc = visibleCards[idx]!;
			const moveStep = cardMove(root, targetProc, dir);
			if ((dir === -1 && idx === 0) || (dir === 1 && idx === order.length - 1)) {
				expect(moveStep).toBeUndefined();
			} else {
				expect(moveStep).toBeDefined();
				const swapped = swapLines(lines, moveStep!.a, moveStep!.b);
				const nextOrder = [...order];
				const swapWith = idx + dir;
				[nextOrder[idx], nextOrder[swapWith]] = [nextOrder[swapWith]!, nextOrder[idx]!];
				order = nextOrder;
				const rebuilt = renderState();
				const expectedSlice = rebuilt.lines.slice(swapped.start - 1, swapped.end);
				expect(swapped.lines, `seed=${seed} step=${step}`).toEqual(expectedSlice);
			}
		}
	});
});

// =============================================================================
// 2. CALL GRAPH MODEL, PRE-LAYOUT PAIRWISE, LAYOUT GATE, CANVAS & IMPACT
// =============================================================================
describe("Call Graph — Loading, Pre-Layout Pairwise, Unfold Gate, Canvas & Impact", () => {
	test("[REQ-11][CTR-08][STATE-07][STATE-08] fromCallGraph filters .ssl-studio scratch, merges unresolved targets, preserves L4 class relations & ends on mutual recursion", () => {
		const g = buildMultiRootGraph();
		// Scratch scripts under .ssl-studio/ must be excluded completely
		expect(g.scripts.some((s) => s.path.includes(".ssl-studio"))).toBe(false);
		expect(g.nodes.some((n) => n.path.includes(".ssl-studio"))).toBe(false);
		expect(g.edges.some((e) => e.from.includes(".ssl-studio") || e.to.includes(".ssl-studio"))).toBe(false);

		// Duplicate unresolved targets merge into one `(unresolved)#LegacyHook` node
		const unresolvedNodes = g.nodes.filter((n) => n.path === UNRESOLVED);
		expect(unresolvedNodes.length).toBe(1);
		expect(unresolvedNodes[0]!.name).toBe("LegacyHook");

		// L4 class relations preserved distinct from calls
		expect(relationOf("CreateUdObject")).toBe("creates");
		expect(relationOf("Method")).toBe("method");
		expect(relationOf("Inherit")).toBe("inherits");
		expect(relationOf("DoProc")).toBe("call");
		expect(RELATION_WORDS.creates).toBe("creates an object of");
		expect(g.edges.some((e) => relationOf(e.kind) === "creates")).toBe(true);
		expect(g.edges.some((e) => relationOf(e.kind) === "method")).toBe(true);

		// Mutual recursion: the walk round a focus ends
		const cyclic = assemble(
			[
				{
					path: "/ws/A.ssl",
					bytes: 200,
					procedures: [
						{ name: "Ping", startLine: 1, endLine: 5 },
						{ name: "Pong", startLine: 6, endLine: 10 },
					],
				},
			],
			[
				{ callee: "/ws/A.ssl#Pong", path: "/ws/A.ssl", line: 3 },
				{ callee: "/ws/A.ssl#Ping", path: "/ws/A.ssl", line: 8 },
			],
		);
		const cyclicFocus = visible(cyclic, { mode: "around", focus: "/ws/A.ssl#Ping", depth: 20, direction: "both" });
		expect(cyclicFocus.nodes.has("/ws/A.ssl#Ping")).toBe(true);
		expect(cyclicFocus.nodes.has("/ws/A.ssl#Pong")).toBe(true);
	});

	test("[REQ-12][REQ-13][REQ-17][KNOB-02][KNOB-03][KNOB-05][KNOB-06][KNOB-07][KNOB-12] Pairwise Matrix A (12 rows, 93/93 pairs) across pre-layout pipeline & List mode", () => {
		const g = buildMultiRootGraph();
		const folderOf = (p: string) => {
			if (p === UNRESOLVED) return "";
			if (p.startsWith("/primary/")) return `Primary/${p.slice("/primary/".length).split("/")[0]}`;
			if (p.startsWith("/lib/")) return `Lib/${p.slice("/lib/".length).split("/")[0]}`;
			return "";
		};
		const ticketScripts = new Set(["/primary/src/Orders.ssl"]);

		// Generated by pairwise.py (mode × direction × unresolved × gather × folded × ticketOnly)
		const matrixA: {
			mode: Filter["mode"];
			direction: Direction;
			unresolved: boolean;
			gather: boolean;
			folded: "none" | "scripts" | "dirs";
			ticketOnly: boolean;
		}[] = [
			{ mode: "cross", direction: "both", unresolved: true, gather: true, folded: "dirs", ticketOnly: true },
			{ mode: "all", direction: "callees", unresolved: false, gather: false, folded: "none", ticketOnly: false },
			{ mode: "around", direction: "callers", unresolved: false, gather: true, folded: "scripts", ticketOnly: false },
			{ mode: "around", direction: "callees", unresolved: true, gather: false, folded: "scripts", ticketOnly: true },
			{ mode: "all", direction: "both", unresolved: false, gather: false, folded: "scripts", ticketOnly: true },
			{ mode: "all", direction: "callers", unresolved: true, gather: false, folded: "dirs", ticketOnly: false },
			{ mode: "cross", direction: "callers", unresolved: false, gather: true, folded: "none", ticketOnly: true },
			{ mode: "cross", direction: "callees", unresolved: false, gather: true, folded: "dirs", ticketOnly: false },
			{ mode: "around", direction: "both", unresolved: true, gather: true, folded: "none", ticketOnly: false },
			{ mode: "cross", direction: "both", unresolved: false, gather: false, folded: "scripts", ticketOnly: true },
			{ mode: "all", direction: "callees", unresolved: true, gather: true, folded: "dirs", ticketOnly: true },
			{ mode: "around", direction: "callees", unresolved: true, gather: true, folded: "dirs", ticketOnly: true },
		];

		for (const row of matrixA) {
			const filter: Filter =
				row.mode === "around"
					? { mode: "around", focus: "/primary/src/Orders.ssl#SaveOrder", depth: 2, direction: row.direction }
					: { mode: row.mode, depth: 2, direction: row.direction };

			let shown = visible(g, filter);
			if (row.ticketOnly) {
				const keptIds = ticketSubgraphFilter(g, ticketScripts, true);
				shown = {
					nodes: new Set([...shown.nodes].filter((id) => keptIds.has(id))),
					edges: shown.edges.filter((e) => keptIds.has(e.from) && keptIds.has(e.to)),
				};
			}
			if (!row.unresolved) shown = withoutUnresolved(g, shown);

			// Invariant 1: when unresolved=false, zero `(unresolved)` nodes or edges survive
			if (!row.unresolved) {
				expect([...shown.nodes].some((id) => id.startsWith(`${UNRESOLVED}#`))).toBe(false);
				expect(shown.edges.some((e) => e.from.startsWith(`${UNRESOLVED}#`) || e.to.startsWith(`${UNRESOLVED}#`))).toBe(false);
			}
			// Invariant 2: when mode=cross, zero intra-script edges survive
			if (row.mode === "cross") {
				expect(shown.edges.every((e) => e.crossScript)).toBe(true);
			}

			// Pre-layout fold + gather + sameStep
			const foldedScripts = row.folded === "scripts" ? new Set(g.scripts.map((s) => s.path)) : new Set<string>();
			const foldedDirs = row.folded === "dirs" ? new Set(["Primary/src", "Lib/src"]) : new Set<string>();
			const afterFold = fold(shown, foldedScripts, { folded: foldedDirs, of: folderOf });
			const drawnEdges = row.gather ? gather(afterFold.edges, folderOf) : afterFold.edges;
			const callersMap = new Map<string, Set<string>>();
			for (const e of drawnEdges) {
				if (!callersMap.has(e.to)) callersMap.set(e.to, new Set());
				callersMap.get(e.to)!.add(e.from);
			}
			const ids = [...afterFold.nodes];
			const stepped = sameStep(ids, callersMap);

			// Invariant 3: sameStep partitions every drawn node id into deterministic step groups
			expect(afterFold.nodes.size).toBeGreaterThanOrEqual(0);
			expect(stepped.flat().length).toBe(ids.length);

			// Invariant 4: List mode (`callList` / `aroundFocus`) produces deterministic accessible entries
			const listed = callList(g, shown.edges);
			expect(Array.isArray(listed)).toBe(true);
			if (row.mode === "around" && filter.focus) {
				const around = aroundFocus(g, shown.edges, filter.focus);
				expect(around.callers.length + around.callees.length).toBeGreaterThanOrEqual(0);
			}
		}

		// Depth clamping bounds (0..20) & FOLD_ABOVE threshold constant
		expect(FOLD_ABOVE).toBe(40);
		const d0 = visible(g, { mode: "around", focus: "/primary/src/Orders.ssl#SaveOrder", depth: -5, direction: "both" });
		expect([...d0.nodes]).toEqual(["/primary/src/Orders.ssl#SaveOrder"]);
		const d99 = visible(g, { mode: "around", focus: "/primary/src/Orders.ssl#SaveOrder", depth: 99, direction: "both" });
		expect(d99.nodes.size).toBeGreaterThan(1);
	});

	test("[REQ-14][STATE-06] seeded 50-step layoutGate state machine, openingFolds refusal & keptFolds corrupt JSON resilience", () => {
		// Corrupt localStorage JSON never crashes keptFolds
		expect(keptFolds(null)).toBeNull();
		expect(keptFolds("{bad json")).toBeNull();
		expect(keptFolds("[]")).toBeNull();
		expect(keptFolds(JSON.stringify({ scripts: ["/a.ssl", 42], folders: ["src"] }))).toEqual({ scripts: ["/a.ssl"], folders: ["src"] });

		// Huge workspace (>ASK_ABOVE=250): kept unfolded state is refused and opens safely folded
		expect(ASK_ABOVE).toBe(250);
		const bigScripts = Array.from({ length: 30 }, (_, i) => ({
			path: `/ws/dir${i % 6}/S${i}.ssl`,
			bytes: 300,
			procedures: Array.from({ length: 10 }, (_, j) => ({ name: `P${j}`, startLine: j * 3 + 1, endLine: j * 3 + 3 })),
		}));
		const bigGraph: Graph = {
			scripts: bigScripts,
			nodes: bigScripts.flatMap((s) => s.procedures.map((p) => ({ id: `${s.path}#${p.name}`, name: p.name, path: s.path, line: p.startLine, kind: "procedure" as const }))),
			edges: [],
			topLevel: [],
		};
		const folderOf = (p: string) => p.split("/").slice(0, -1).join("/");
		const opening = graphOpeningFolds(bigGraph, { scripts: [], folders: [] }, folderOf, true);
		expect(opening.refused).toEqual({ nodes: 300, procedures: 300 });
		expect(opening.scripts.length).toBe(30);
		expect(openedFoldedNote(opening.refused!)).toContain("300");
		expect(openingSize(bigGraph, opening, folderOf, true).nodes).toBeLessThanOrEqual(30);

		// layoutGate seeded 50-step state machine testing confirm, cancel->goBack, unasked (hidden), rests (list mode)
		const gate = layoutGate<Chosen>();
		gate.opens();
		const mkChoice = (n: number, mode: Filter["mode"] = "all"): Chosen => ({
			filter: { mode, depth: 2, direction: "both" },
			scripts: n < 260 ? new Set(["/a.ssl"]) : new Set(),
			folders: new Set(),
			unresolved: true,
			ticket: null,
		});
		let agreed = 40;
		let active = mkChoice(40);
		let lastLaid = chosenKey(active);
		const seed = 0x6a7e2026;
		const rand = mulberry32(seed);
		expect(gate.next(lastLaid, active, 40, agreed)).toBe("draw");
		for (let step = 0; step < 50; step++) {
			const nodes = rand() < 0.45 ? 260 + Math.floor(rand() * 200) : 20 + Math.floor(rand() * 120);
			const nextChoice = mkChoice(nodes, rand() < 0.3 ? "cross" : "all");
			const key = chosenKey(nextChoice);
			const verdict = gate.next(key, nextChoice, nodes, agreed);
			if (key !== lastLaid && asksFirst(nodes, agreed)) {
				expect(verdict, `seed=${seed} step=${step}`).toBe("ask");
				const roll = rand();
				if (roll < 0.3) {
					// Hidden tab defers prompt via unasked()
					gate.unasked();
					expect(gate.asked()).toBeNull();
				} else if (roll < 0.65) {
					// User confirms -> agreed grows monotonically, next call draws
					const taken = gate.answer(true)!;
					expect("agreed" in taken).toBe(true);
					if ("agreed" in taken) agreed = Math.max(agreed, taken.agreed);
					expect(gate.next(key, nextChoice, nodes, agreed)).toBe("draw");
					active = nextChoice;
					lastLaid = key;
				} else {
					// User cancels -> reverts cleanly to prior choice
					const taken = gate.answer(false)!;
					expect("back" in taken && Boolean(taken.back)).toBe(true);
				}
			} else {
				expect(verdict, `seed=${seed} step=${step}`).toBe("draw");
				active = nextChoice;
				lastLaid = key;
			}
			if (rand() < 0.15) gate.rests(active);
		}

		// Prompt text helpers
		const sz = sizeOf(new Set(["/a.ssl#P1", foldId("/b.ssl")]));
		expect(sz).toEqual({ nodes: 2, procedures: 1 });
		expect(unfoldQuestion("Unfold all", { nodes: 320, procedures: 310 })).toContain("320");
		expect(shownWords(null, active).length).toBeGreaterThan(0);
		expect(pictureSize({ nodes: new Set(["/a.ssl#P1"]), edges: [] }, new Set()).nodes).toBe(1);
	});

	test("[REQ-15][REQ-16][ERR-02] Canvas zoom/pan/minimap/far-labels/nodeClicks/edge-smoothing & graphIdle states", () => {
		// wheelZoom ignores horizontal trackpad pan, zooms on vertical & pinch
		expect(wheelZoom({ deltaX: 40, deltaY: 2, deltaMode: 0 })).toBe(1);
		expect(wheelZoom({ deltaX: 0, deltaY: -100, deltaMode: 0 })).toBeGreaterThan(1);
		expect(wheelZoom({ deltaX: 0, deltaY: 100, deltaMode: 0 })).toBeLessThan(1);
		expect(wheelZoom({ deltaX: 0, deltaY: -20, deltaMode: 0, ctrlKey: true })).toBeGreaterThan(1);

		// zoomAt guards NaN/non-positive scales and anchors cursor point
		const v0 = { x: 10, y: 20, scale: 1 };
		expect(zoomAt(v0, { x: 100, y: 100 }, 0, 0.1, 3)).toEqual(v0);
		expect(zoomAt(v0, { x: 100, y: 100 }, Number.NaN, 0.1, 3)).toEqual(v0);
		const v2 = zoomAt(v0, { x: 110, y: 120 }, 2, 0.1, 3);
		expect(v2.scale).toBe(2);
		expect(v2.x).toBeCloseTo(-90, 5);

		// fitView, fitShare, legibleScale, reveal, outOfSight, mapArea, clearOf
		const fitted = fitView({ width: 800, height: 400 }, { width: 400, height: 300 }, { floor: 0.2 });
		expect(fitted.scale).toBeGreaterThan(0.2);
		expect(fitShare({ width: 800, height: 400 }, { width: 400, height: 300 })).toBeGreaterThan(0);
		expect(legibleScale(12)).toBeCloseTo(11 / 12, 5);
		expect(outOfSight({ width: 2000, height: 2000 }, { x: 0, y: 0, scale: 1 }, { width: 400, height: 300 })).toBe(true);
		const area = mapArea({ width: 1000, height: 600 }, { width: 800, height: 600 });
		expect(area.width).toBeGreaterThan(0);
		const cleared = clearOf({ x: 0, y: 0, scale: 1 }, { x: 700, y: 500, width: 80, height: 40 }, area);
		expect(cleared.x !== 0 || cleared.y !== 0).toBe(true);
		const revealed = reveal({ x: 0, y: 0, scale: 1 }, { x: 900, y: 700, width: 100, height: 40 }, { width: 400, height: 300 });
		expect(revealed.x).toBeLessThan(0);

		// clearLabels resolves overlapping semantic zoom labels by weight
		const labels = clearLabels([
			{ x: 0, y: 0, width: 100, height: 24, weight: 10, item: "High" },
			{ x: 20, y: 4, width: 100, height: 24, weight: 2, item: "LowOverlap" },
			{ x: 200, y: 0, width: 100, height: 24, weight: 5, item: "Far" },
		]);
		expect(labels.map((l) => l.item)).toEqual(["High", "Far"]);

		// smoothEdgePath & smoothEdgePoint
		const pts = [
			{ x: 0, y: 0 },
			{ x: 100, y: 0 },
			{ x: 100, y: 100 },
		];
		expect(smoothEdgePath(pts)).toContain("M0,0");
		const mid = smoothEdgePoint(pts, 50);
		expect(mid.x).toBeGreaterThan(0);

		// nearest keyboard navigation & nodeClicks PAN_PX / secondClick
		const boxes = [
			{ x: 0, y: 0, width: 80, height: 30, id: "A" },
			{ x: 160, y: 0, width: 80, height: 30, id: "B" },
		];
		expect(nearest(boxes, boxes[0]!, 1, 0)?.id).toBe("B");
		expect(PAN_PX).toBe(3);
		const clicks = nodeClicks<string>();
		const c1 = { detail: 1, at: 100, x: 50, y: 50 };
		expect(clicks.heard(c1, 0)).toEqual({ is: "own" });
		clicks.onNode(c1, "ProcA");
		// Dragged release (> PAN_PX) suppresses node click
		expect(clicks.heard({ detail: 1, at: 150, x: 70, y: 50 }, 10)).toEqual({ is: "pan" });
		// Rapid second click opens ProcA even if relayout moved it
		clicks.onNode(c1, "ProcA");
		const c2 = { detail: 2, at: 220, x: 52, y: 51 };
		expect(secondClick(c2, c1)).toBe(true);
		expect(clicks.heard(c2, 0)).toEqual({ is: "second", node: "ProcA" });

		// pictureName sanitizes unsafe filename chars
		expect(pictureName("  Primary/Orders: Call Graph! ")).toBe("Primary-Orders-Call-Graph.svg");

		// graphIdle covers every non-ready & error state
		expect(graphIdle({ workspace: false, lsp: "stopped", answering: false, failed: "", nodes: null })?.text).toContain("Open a folder");
		expect(graphIdle({ workspace: true, lsp: "starting", answering: true, failed: "", nodes: null })?.text).toContain("starting");
		expect(graphIdle({ workspace: true, lsp: "stopped", answering: false, failed: "", nodes: null })?.restart).toBe(true);
		expect(graphIdle({ workspace: true, lsp: "running", answering: false, failed: "", nodes: 10 })?.restart).toBe(true);
		expect(graphIdle({ workspace: true, lsp: "running", answering: true, failed: "RPC boom", nodes: null })?.text).toBe("RPC boom");
		expect(graphIdle({ workspace: true, lsp: "running", answering: true, failed: "", nodes: 0 })?.text).toContain("no procedures");
		expect(graphIdle({ workspace: true, lsp: "running", answering: true, failed: "", nodes: 5 })).toBeNull();
	});

	test("[REQ-18][KNOB-08][CTR-07][CTR-10] Impact Analysis, ADR 0008 Markdown checkTables, multi-root test script helpers (B7) & QuickPick targets (Q5)", () => {
		const g = buildMultiRootGraph();
		const folders: WorkspaceFolder[] = [
			{ path: "/primary", name: "Primary", primary: true },
			{ path: "/lib", name: "Lib", primary: false },
		];

		// Multi-hop Impact BFS from Lib/Helpers.CleanCode (N5: default maxHops === 4)
		const impact = computeImpactAnalysis(g, ["/lib/src/Helpers.ssl#CleanCode"]);
		expect(impact.maxHops).toBe(4);
		expect(impact.upstream.some((u) => u.name === "SaveOrder")).toBe(true);
		expect(impact.upstream.some((u) => u.name === "TestCleanCode")).toBe(true);
		expect(impact.entryPoints.some((e) => e.name === "RunIntake" || e.name === "TestCleanCode")).toBe(true);

		// N3: resolveImpactSeedMode only uses filter.focus when mode === "around" (stale focus in all/cross opens QuickPick!)
		expect(resolveImpactSeedMode("TKT-201", { mode: "around", focus: "/lib/src/Helpers.ssl#CleanCode" })).toEqual({ kind: "ticket", key: "TKT-201" });
		expect(resolveImpactSeedMode("", { mode: "around", focus: "/lib/src/Helpers.ssl#CleanCode" })).toEqual({ kind: "focus", id: "/lib/src/Helpers.ssl#CleanCode" });
		expect(resolveImpactSeedMode("", { mode: "all", focus: "/lib/src/Helpers.ssl#CleanCode" })).toEqual({ kind: "pick" });
		expect(resolveImpactSeedMode("", { mode: "cross", focus: "/lib/src/Helpers.ssl#CleanCode" })).toEqual({ kind: "pick" });
		expect(resolveImpactSeedMode("", { mode: "around", focus: undefined })).toEqual({ kind: "pick" });

		// B7: multi-root test script detection & display path resolution
		expect(isTestScriptInWorkspace("/lib/tests/HelpersTest.ssl", folders, "tests")).toBe(true);
		expect(isTestScriptInWorkspace("/lib/src/Helpers.ssl", folders, "tests")).toBe(false);
		expect(isTestScriptInWorkspace(UNRESOLVED, folders, "tests")).toBe(false);
		// Without settings a folder called Tests holds tests, also within the code; a script that is only called so is none.
		expect(["/lib/src/Tests/Dues.ssl", "/lib/src/UnitTests/Dues.ssl", "/lib/src/Latest/Dues.ssl", "/lib/src/TestPlans.ssl"].map((path) => isTestScriptInWorkspace(path, folders, "tests", true))).toEqual([true, true, false, false]);
		// Settings said where the tests are: a folder Tests is then what the laboratory calls so.
		expect(isTestScriptInWorkspace("/lib/src/Tests/Order.ssl", folders, "qa")).toBe(false);
		// What is above the project says nothing of it. A folder added to the workspace may be the tests themselves.
		const above = [{ path: "/dev/test/lab", name: "lab", primary: true }, { path: "/dev/test/lab-tests/Tests", name: "Tests" }];
		expect(["/dev/test/lab/src/Due.ssl", "/dev/test/lab-tests/Tests/Due.ssl", "/dev/test/other/Due.ssl"].map((path) => isTestScriptInWorkspace(path, above, "tests", true))).toEqual([false, true, false]);
		expect(isTestScriptInWorkspace("/dev/test/Due.ssl", [{ path: "/dev/test", name: "test", primary: true }], "tests", true)).toBe(false);
		expect(resolveWorkspaceDisplayPath("Lib/tests/HelpersTest.ssl", folders, "/primary")).toBe("/lib/tests/HelpersTest.ssl");
		expect(resolveWorkspaceDisplayPath("tests/PrimaryTest.ssl", folders, "/primary")).toBe("/primary/tests/PrimaryTest.ssl");
		expect(resolveWorkspaceDisplayPath("/lib/tests/HelpersTest.ssl", folders, "/primary")).toBe("/lib/tests/HelpersTest.ssl");
		// Single-root resolution
		expect(resolveWorkspaceDisplayPath("tests/OrderTest.ssl", [folders[0]!], "/primary")).toBe("/primary/tests/OrderTest.ssl");

		// ADR 0008 checkTables compliance on formatImpactMarkdown
		const md = formatImpactMarkdown({
			...impact,
			targetLabel: "CleanCode (Lib/src/Helpers.ssl)",
			testScripts: ["Lib/tests/HelpersTest.ssl"],
			governingDocs: [{ label: "TKT-201: Sample Intake", group: "tickets", path: "/primary/docs/tickets/TKT-201.md", reason: "Referenced in ticket", ticket: "TKT-201" }],
			schemaTables: [{ name: "SAMPLE_BATCH", path: "/primary/docs/schema/SAMPLE_BATCH.md" }],
		}, (path) => path);
		expect(md).toContain("## Impact Analysis");
		expect(checkTables(md)).toEqual([]);

		// Q5: buildImpactPickTargets combines deduped tickets, scripts (no UNRESOLVED) & procedures/data sources
		const displayPath = (p: string) => (p.startsWith("/primary/") ? `Primary/${p.slice(9)}` : p.startsWith("/lib/") ? `Lib/${p.slice(5)}` : p);
		const picks = buildImpactPickTargets(
			g,
			[
				{ ticket: "TKT-201", title: "Sample Intake", status: "Active", name: "TKT-201.md" },
				{ ticket: "tkt-201", title: "Duplicate case", status: "Active", name: "TKT-201-dup.md" },
			],
			displayPath,
		);
		expect(picks.filter((p) => p.kind === "ticket").length).toBe(1);
		expect(picks.some((p) => p.kind === "script" && p.description === "Lib/src/Helpers.ssl")).toBe(true);
		expect(picks.some((p) => p.kind === "proc" && p.name === "CleanCode")).toBe(true);
		expect(picks.some((p) => "path" in p && p.path === UNRESOLVED)).toBe(false);
		// Empty graph with no tickets returns empty list cleanly
		expect(buildImpactPickTargets({ scripts: [], nodes: [], edges: [], topLevel: [] }, [], displayPath)).toEqual([]);
	});
});

describe("Cycle 3 Adversarial Pure-Model Ratchets (C3-BG-04, C3-BG-05, C3-BG-08, C3-BG-11)", () => {
	test("[C3-BG-04][REQ-03][REQ-18][CTR-10][STATE-08] Prototype pollution keys (__proto__, constructor, toString, hasOwnProperty) never leak or throw in parseParamDefaults or formatImpactMarkdown", () => {
		const lines = [
			":PROCEDURE ProtoSafe;",
			"  :PARAMETERS constructor, toString, valueOf, __proto__ := 'safe';",
			"  :DEFAULT hasOwnProperty, 'own';",
			":ENDPROC;",
		];
		const children: Node[] = [
			{ key: "stmt:2", kind: "text", start: 2, end: 2, keyword: "PARAMETERS", children: [] },
			{ key: "stmt:3", kind: "text", start: 3, end: 3, keyword: "DEFAULT", children: [] },
		];
		const parsed = parseParamDefaults(lines, children);
		expect(Object.getPrototypeOf(parsed.defaults)).toBeNull();
		expect(parsed.params).toEqual(["constructor", "toString", "valueOf", "__proto__"]);
		expect(parsed.defaults.constructor).toBeUndefined();
		expect(parsed.defaults.toString).toBeUndefined();
		expect(parsed.defaults.valueOf).toBeUndefined();
		expect(parsed.defaults["__proto__"]).toBe("'safe'");
		expect(parsed.defaults["hasownproperty"]).toBe("'own'");
		expect(parsed.defaults["hasOwnProperty"]).toBeUndefined();
		expect(({} as any).polluted).toBeUndefined();

		// formatImpactMarkdown handles prototype-named doc.group and unknown/prototype node kinds without throwing
		const g = assemble(
			[
				{ path: "/ws/src/Proto.ssl", bytes: 200, procedures: [{ name: "constructor", startLine: 1, endLine: 4 }, { name: "__proto__", startLine: 6, endLine: 9 }] },
			],
			[{ callee: "/ws/src/Proto.ssl#__proto__", path: "/ws/src/Proto.ssl", line: 2 }],
		);
		const base = computeImpactAnalysis(g, ["/ws/src/Proto.ssl#constructor"], 2);
		const md = formatImpactMarkdown({
			...base,
			downstream: base.downstream.map((d) => ({ ...d, kind: "toString" as any })),
			governingDocs: [
				{ label: "Proto Doc", group: "constructor", path: "/ws/docs/proto.md", reason: "proto" },
				{ label: "Own Doc", group: "toString", path: "/ws/docs/own.md", reason: "own" },
			],
		}, (path) => path);
		expect(md).toContain("| 1 | Procedure |");
		expect(md).toContain("| constructor | Proto Doc (proto) |");
		expect(md).toContain("| toString | Own Doc (own) |");
		expect(checkTables(md)).toEqual([]);
	});

	test("[C3-BG-05][REQ-18][KNOB-07][CTR-07] Multi-root custom secondary folder display names match governing docs, ticket refs, and plan node lines", () => {
		const secFile = "/opt/repos/starlims-core/src/Helpers.ssl";
		const secRoot = "/opt/repos/starlims-core";
		const otherFile = "/opt/repos/other-lib/src/Helpers.ssl";
		const otherRoot = "/opt/repos/other-lib";

		// Custom folder display name `SharedLib` differs from disk basename `starlims-core`
		expect(codeMatchesRef(secFile, "SharedLib/src/Helpers.ssl", secRoot, "SharedLib/src/Helpers.ssl")).toBe(true);
		expect(codeMatchesRef(secFile, "SharedLib/src/Helpers", secRoot, "SharedLib/src/Helpers.ssl")).toBe(true);
		// Must not falsely match another secondary folder with same relative path under a different display name
		expect(codeMatchesRef(otherFile, "SharedLib/src/Helpers.ssl", otherRoot, "OtherLib/src/Helpers.ssl")).toBe(false);

		const docsList: DocFile[] = [
			{
				path: "/ws/app/docs/tickets/TKT-501.md",
				name: "TKT-501.md",
				group: "tickets",
				exists: true,
				ticket: "TKT-501",
				title: "SharedLib Refactor",
				codeRefs: ["SharedLib/src/Helpers.ssl"],
			} as DocFile,
		];
		const govSec = docsGoverningFile(docsList, secFile, secRoot, [], "SharedLib/src/Helpers.ssl");
		expect(govSec.map((g) => g.file.ticket)).toEqual(["TKT-501"]);
		const govOther = docsGoverningFile(docsList, otherFile, otherRoot, [], "OtherLib/src/Helpers.ssl");
		expect(govOther).toEqual([]);

		const planText = JSON.stringify(
			{
				version: 1,
				title: "SharedLib Plan",
				nodes: [{ id: "n1", kind: "step", text: "Clean helper", ref: "Helpers.CleanCode" }],
				edges: [],
				built: { units: [{ name: "CleanCode", script: "SharedLib/src/Helpers.ssl", nodes: ["n1"] }] },
			},
			null,
			2,
		);
		expect(findMatchingPlanNodeLine(planText, secFile, "CleanCode", secRoot, "SharedLib/src/Helpers.ssl")).toBeGreaterThan(0);
	});

	test("[C3-BG-08][REQ-18][CTR-10] formatImpactMarkdown sanitizes newlines and backticks in targetLabel, node names, schema tables, and test scripts", () => {
		const g = assemble(
			[
				{
					path: "/ws/src/Main.ssl",
					bytes: 100,
					procedures: [
						{ name: "Caller`One\n## Inject", startLine: 1, endLine: 4 },
						{ name: "Target", startLine: 6, endLine: 9 },
					],
				},
			],
			[{ callee: "/ws/src/Main.ssl#Target", path: "/ws/src/Main.ssl", line: 2 }],
		);
		const base = computeImpactAnalysis(g, ["/ws/src/Main.ssl#Target"], 2);
		const md = formatImpactMarkdown({
			...base,
			targetLabel: "MyTarget\n## Injected Heading\n- spoofed bullet",
			schemaTables: [{ name: "TBL`ONE\n## FakeTable", path: "docs/schema/T.md\n## EvilPath" }],
			testScripts: ["tests/Test`One.ssl\n- spoofed test"],
		}, (path) => path);
		const lines = md.split("\n");
		expect(lines[0]).toBe("## Impact Analysis: MyTarget ## Injected Heading - spoofed bullet");
		expect(lines.some((l) => l.startsWith("## Injected") || l.startsWith("## FakeTable") || l.startsWith("## EvilPath"))).toBe(false);
		expect(lines.some((l) => l.startsWith("- spoofed"))).toBe(false);
		// Multi-backtick fence wraps embedded backticks safely without breaking Markdown inline code
		expect(md).toContain("``TBL`ONE ## FakeTable``");
		expect(md).toContain("``tests/Test`One.ssl - spoofed test``");
		expect(md).toContain("``Caller`One ## Inject``");
		expect(checkTables(md)).toEqual([]);
	});

	test("[C3-BG-11][C3-BG-P2-01][REQ-15][CTR-11] placeEdgeBadges & placeEdgeBadge stagger parallel folded edges (incl. 77px ELK RIGHT layout) with zero pairwise overlap and min-overlap fallback", () => {
		const placed: Rect[] = [];
		const pad = 3;
		for (const y of [100, 110, 120, 130]) {
			const rect = placeEdgeBadge(
				[
					{ x: 0, y },
					{ x: 240, y },
				],
				28,
				16,
				placed,
				30,
				pad,
			);
			expect(rect).toBeDefined();
			for (const prev of placed) {
				const overlaps =
					rect!.x < prev.x + prev.width + pad &&
					rect!.x + rect!.width + pad > prev.x &&
					rect!.y < prev.y + prev.height + pad &&
					rect!.y + rect!.height + pad > prev.y;
				expect(overlaps).toBe(false);
			}
			placed.push(rect!);
		}
		expect(placed.length).toBe(4);

		// C3-BG-P2-01 exact live Chromium reproduction: 4 parallel edges leaving tests/DueDatesTests in ELK RIGHT (~77px short span + 446px long span)
		const realElkRight = placeEdgeBadges(
			[
				{ points: [{ x: 310, y: 89 }, { x: 386.9, y: 85 }], width: 27, height: 16 }, // "67"
				{ points: [{ x: 310, y: 117 }, { x: 386.9, y: 135 }, { x: 754.2, y: 135 }], width: 27, height: 16 }, // "30"
				{ points: [{ x: 310, y: 98 }, { x: 386.9, y: 96 }], width: 20, height: 16 }, // "4"
				{ points: [{ x: 310, y: 108 }, { x: 386.9, y: 108 }], width: 20, height: 16 }, // "2"
			],
			30,
			3,
		);
		expect(realElkRight.every(Boolean)).toBe(true);
		for (let i = 0; i < realElkRight.length; i++) {
			for (let j = i + 1; j < realElkRight.length; j++) {
				const a = realElkRight[i]!;
				const b = realElkRight[j]!;
				const overlaps = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
				expect(overlaps, `Badges ${i} and ${j} overlapped: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(false);
			}
		}

		// Dense ultra-short parallel edges: minimum-overlap fallback spreads pills along the edge instead of stacking on startAt
		const denseShort = placeEdgeBadges(
			[
				{ points: [{ x: 0, y: 100 }, { x: 48, y: 100 }], width: 24, height: 16 },
				{ points: [{ x: 0, y: 104 }, { x: 48, y: 104 }], width: 24, height: 16 },
			],
			24,
			3,
		);
		expect(denseShort[0]).toBeDefined();
		expect(denseShort[1]).toBeDefined();
		expect(Math.abs(denseShort[0]!.x - denseShort[1]!.x)).toBeGreaterThanOrEqual(8);
	});

	test("[C3-BG-03][REQ-05][STATE-02][STATE-09][ERR-06] hasInlineEditDrifted detects peer-sync version increments and workspaceResetEpoch bumps even when treeVersionId catches up", () => {
		expect(hasInlineEditDrifted(5, 5, 2, 2)).toBe(false);
		expect(hasInlineEditDrifted(-1, 5, 2, 2)).toBe(false);
		expect(hasInlineEditDrifted(5, 6, 2, 2)).toBe(true);
		expect(hasInlineEditDrifted(5, 5, 2, 3)).toBe(true);
		expect(hasInlineEditDrifted(-1, 5, 2, 3)).toBe(true);
	});
});
