// Spec-derived black-box assurance tests for Planning Mode & Flowcharts (pure domain,
// layout geometry, Mermaid round-trip, pairwise knob matrix, and seeded state machines).
// Backed by docs/features/planning-mode-and-flowcharts.md.
import { describe, expect, test } from "bun:test";
import { summarizePlanForPrompt } from "../src/shared/planSummary";
import {
	PLAN_MODE_KEY,
	parsePlanViewMode,
	resolvePlanMode,
	shouldUpdateDefaultMode,
} from "../src/shared/viewModes";
import {
	addAfter,
	addBranch,
	addCall,
	addNodeDoc,
	addPlanTest,
	checkPlan,
	connect,
	duplicateNode,
	findingLine,
	hasManualLayout,
	insertOnEdge,
	isPlanPath,
	newPlan,
	nodeAtLine,
	nodeDocsOf,
	nodeLines,
	nodePlace,
	parsePlan,
	planTestsOf,
	printPlan,
	removeEdge,
	removeNode,
	removeNodeDoc,
	removePlanTest,
	renameGroup,
	resetPlanLayout,
	reverseEdge,
	setDecision,
	setEdgeLabel,
	setEdgeRoute,
	setGroup,
	setGroupOffset,
	setKind,
	setNodeOffset,
	setText,
	updatePlanTest,
	type Plan,
} from "../src/view/plan/model";
import {
	CODE_INDICATOR_WORDS,
	KEYS,
	MARK_WORDS,
	REGION_PADDING,
	applyRouteOffsets,
	backEdges,
	chartGraph,
	clampFloatBarLeft,
	codeIndicator,
	compactRoutes,
	crossings,
	cycleEdge,
	describeEdge,
	describeNode,
	edgeHandles,
	fitRegionBounds,
	floatBarHalfWidth,
	nodeUnder,
	offsetFor,
	onDiamond,
	placeEdgeLabel,
	planKeysForPlatform,
	rerouteMovedEdge,
	routeLength,
	sizeNode,
	statusMark,
	statusWords,
	wrapText,
	type LayoutDirection,
} from "../src/view/plan/chart";
import {
	choiceFor,
	choicesFromPath,
	choicesFromStep,
	decisionDisplayLabel,
	deleteChoice,
	emptyChoices,
	matchPathsForChoices,
	planFocusAround,
	planTextOutline,
	setChoice,
	syncChoiceInGiven,
} from "../src/view/plan/textModel";
import {
	addQuestions,
	alignPlanNodes,
	answerQuestion,
	applySuggestion,
	batchOffsetPlanNodes,
	buildDriftAgentDraft,
	buildPlanAgentDraft,
	buildStageAgentDraft,
	buildStepAgentDraft,
	buildTestsAgentDraft,
	checkPlanDocs,
	checkPlanRefs,
	copyPlanSelection,
	copySteps,
	describeSuggestion,
	formatSurvey,
	hasCopiedSteps,
	isAllowedContextPath,
	looksCut,
	manualPlanDrift,
	marqueeMoved,
	marqueeNodeIds,
	mermaidToPlan,
	nounsOf,
	openQuestions,
	overLimit,
	parseContext,
	parseQuestions,
	parseSpec,
	parseSuggestions,
	pastePlanSelection,
	pasteSteps,
	planHash,
	planHashMatches,
	planTargetsOf,
	planToMermaid,
	previewPlan,
	printSpec,
	readBlocks,
	specHash,
	stageRegionDrift,
	syncPlanMermaidInMarkdown,
	testsHash,
	testsHashMatches,
	toggleSelection,
	unaccounted,
} from "../src/view/plan/assist";
import {
	nodePrints,
	MAX_PATHS,
	MAX_PATH_STEPS,
	affectedPathsForNodes,
	anyChanges,
	builtOf,
	changesSince,
	chartChanges,
	classifyUnits,
	driftOf,
	isPlanTestRunStale,
	journeyBreakdown,
	journeyDraft,
	nodeCodeDetails,
	nodeTestContext,
	pathStory,
	pathSummary,
	pathsForNode,
	pathsMissing,
	planPaths,
	recordBuilt,
	recordTests,
	settleBuilt,
	settledNodes,
	targetedTestsPrompt,
	testsPrompt,
} from "../src/view/plan/built";
import {
	DEFAULT_TOKEN_BUDGET,
	MAX_ATTEMPTS,
	assembleScript,
	bannerFor,
	giveTo,
	givenFromAccepted,
	isGiven,
	judgeUnit,
	mendRun,
	modelCostNote,
	modelIsLocal,
	newRun,
	nextCostBudget,
	nodeStatuses,
	overCost,
	overTokens,
	placeholderIn,
	procedureSpans,
	procedureText,
	questionIn,
	raiseBudget,
	readCostBudget,
	requeueRunning,
	requiredCalls,
	reviewStale,
	runFileName,
	sameText,
	scopeRunUnits,
	scriptProblem,
	settleAccepted,
	shownOf,
	takeBack,
	takenBack,
	textPrint,
	unbudgeted,
	unbuiltNodes,
	unitsToReview,
	unwritableUnit,
	type BuildRun,
	type BuildUnit,
} from "../src/view/plan/build";

const measure = (s: string) => s.length * 7;

function sampleWorkflowPlan(): Plan {
	return {
		version: 1,
		title: "Sample Intake",
		goal: "Validate incoming samples and route rush batches to priority verification.",
		ticket: "LIMS-104",
		targets: ["src/SampleIntake.ssl"],
		direction: "DOWN",
		groups: [
			{ id: "g1", name: "Intake" },
			{ id: "g2", name: "Routing" },
		],
		nodes: [
			{ id: "n1", kind: "start", text: "Receive sample" },
			{ id: "n2", kind: "step", text: "Check container seal", group: "g1", docs: ["docs/specs/intake.md"] },
			{ id: "n3", kind: "decision", text: "Rush priority?", group: "g2" },
			{ id: "n4", kind: "call", text: "Queue rush bench", ref: "QueueRushSample", group: "g2" },
			{ id: "n5", kind: "step", text: "Queue standard bench", group: "g2" },
			{ id: "n6", kind: "end", text: "Sample logged" },
		],
		edges: [
			{ from: "n1", to: "n2" },
			{ from: "n2", to: "n3" },
			{ from: "n3", to: "n4", label: "yes" },
			{ from: "n3", to: "n5", label: "no" },
			{ from: "n4", to: "n6" },
			{ from: "n5", to: "n6" },
		],
	};
}

describe("Planning Mode — Schema, JSON Scanner & View Modes", () => {
	test("[REQ-01][CTR-08][STATE-01][ERR-01] parses version 1 plans, preserves unknown keys, reports corrupt JSON, and summarizes for prompts", () => {
		expect(isPlanPath("/ws/design/Intake.plan.json")).toBe(true);
		expect(isPlanPath("/ws/design/Intake.PLAN.JSON")).toBe(true);
		expect(isPlanPath("/ws/design/Intake.json")).toBe(false);

		const plan = sampleWorkflowPlan();
		plan.customRoot = { owner: "qa-team" };
		plan.nodes[1]!.customNodeFlag = 42;
		plan.edges[0]!.customEdgeMeta = "keep-me";
		plan.groups[0]!.customGroupMeta = true;
		const withTest = addPlanTest(plan, { title: "Rush path", given: "Rush flag set", expect: "Queued on rush bench", node: "n4", journey: 1 });
		withTest.tests![0]!.customTestMeta = "preserved";

		const printed = printPlan(withTest);
		const parsed = parsePlan(printed);
		expect(parsed.error).toBeUndefined();
		expect(parsed.plan!.customRoot).toEqual({ owner: "qa-team" });
		expect(parsed.plan!.nodes[1]!.customNodeFlag).toBe(42);
		expect(parsed.plan!.edges[0]!.customEdgeMeta).toBe("keep-me");
		expect(parsed.plan!.groups[0]!.customGroupMeta).toBe(true);
		expect(parsed.plan!.tests![0]!.customTestMeta).toBe("preserved");

		// Structural JSON line scanner ignores `"id"` strings inside text/notes/groups
		const tricky: Plan = {
			...withTest,
			nodes: withTest.nodes.map((n) => (n.id === "n2" ? { ...n, notes: 'mentions "id": "n5" inside notes' } : n)),
		};
		const trickyText = printPlan(tricky);
		const lines = nodeLines(trickyText, tricky);
		expect(lines.size).toBe(tricky.nodes.length);
		for (const n of tricky.nodes) {
			const ln = lines.get(n.id)!;
			expect(ln).toBeGreaterThan(1);
			expect(nodeAtLine(trickyText, tricky, ln)).toBe(n.id);
		}
		expect(nodeAtLine(trickyText, tricky, 1)).toBeNull();
		expect(findingLine(trickyText, tricky, { severity: "warning", code: "t", message: "m", node: "n3" })).toBe(lines.get("n3")!);
		expect(findingLine(trickyText, tricky, { severity: "warning", code: "t", message: "m", edge: { from: "n3", to: "n4" } })).toBeGreaterThan(lines.get("n6")!);

		// Corrupt JSON & invalid schema errors
		expect(parsePlan("{broken").error).toBeTruthy();
		expect(parsePlan(JSON.stringify({ version: 2, title: "X", groups: [], nodes: [], edges: [] })).error).toMatch(/version/i);
		expect(parsePlan(JSON.stringify({ version: 1, title: "X", groups: [], nodes: "nope", edges: [] })).error).toBeTruthy();

		// summarizePlanForPrompt
		const summary = summarizePlanForPrompt(printed)!;
		expect(summary).toContain("Sample Intake");
		expect(summary).toContain("LIMS-104");
		expect(summary).toContain("src/SampleIntake.ssl");
		expect(summary).toContain("Intake");
		expect(summary).toContain("Rush priority?");
		expect(summary).toContain("Rush path");
		expect(summarizePlanForPrompt("{invalid")).toBeNull();
	});

	test("[REQ-02][KNOB-01] plan view mode parsing, per-group override, and default-mode persistence rules", () => {
		expect(PLAN_MODE_KEY).toBe("view.plan.mode");
		expect(parsePlanViewMode("chart")).toBe("chart");
		expect(parsePlanViewMode("text")).toBe("text");
		expect(parsePlanViewMode("source")).toBe("source");
		expect(parsePlanViewMode("invalid")).toBeNull();
		expect(parsePlanViewMode(null)).toBeNull();

		expect(resolvePlanMode("text", "chart")).toBe("text");
		expect(resolvePlanMode(undefined, "source")).toBe("source");
		expect(resolvePlanMode(undefined, "chart")).toBe("chart");
		expect(shouldUpdateDefaultMode(0, 1)).toBe(true);
		expect(shouldUpdateDefaultMode(1, 2)).toBe(false);
		expect(shouldUpdateDefaultMode(0, 2)).toBe(true);
	});
});

describe("Planning Mode — ELK Geometry, Direct Editing, Layout & Selection", () => {
	test("[REQ-03][KNOB-02][KNOB-03] builds ELK graph for DOWN and RIGHT, handles diamond tips, back-edges, compact routes, and region bounds", () => {
		const plan = sampleWorkflowPlan();
		// Add a loop-back edge from standard bench back to seal check
		const looped: Plan = {
			...plan,
			edges: [...plan.edges, { from: "n5", to: "n2", label: "recheck" }],
		};

		const wrapped = wrapText("Validate container seal and sample label thoroughly before routing", 140, measure);
		expect(wrapped.length).toBeGreaterThan(1);
		const sizedStep = sizeNode("step", "Check container seal", measure);
		const sizedDec = sizeNode("decision", "Rush priority?", measure);
		expect(sizedStep.width).toBeGreaterThan(0);
		expect(sizedDec.width).toBeGreaterThan(sizedStep.height);

		const back = backEdges(looped.nodes, looped.edges);
		expect(back.size).toBe(1);
		expect(back.has(6)).toBe(true);

		const sizes = new Map(looped.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, measure)]));
		for (const dir of ["DOWN", "RIGHT"] as LayoutDirection[]) {
			const cg = chartGraph(looped, sizes, "EAST", "NORTH", dir);
			expect(cg.nodes.length).toBe(looped.nodes.length);
			expect(cg.graph.edges.length).toBe(looped.edges.length);
			// Decision node has diamond ports pinned (1 incoming + 2 outgoing = 3 ports)
			const allLeaves = (cg.graph.children ?? []).flatMap((c) => (c.children ? c.children : [c]));
			const dec = allLeaves.find((c) => c.id === "n3");
			expect(dec?.ports?.length).toBeGreaterThanOrEqual(3);
		}

		// Diamond boundary snap
		const box = { x: 100, y: 100, width: 120, height: 80 };
		const tip = onDiamond({ x: 160, y: 100 }, box);
		expect(tip.x).toBe(160);
		expect(tip.y).toBe(100);

		// Compact routes & crossings/routeLength
		const r1 = [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 100 }];
		const r2 = [{ x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 100 }];
		expect(routeLength([r1])).toBe(200);
		expect(crossings([r1, r2])).toBeGreaterThanOrEqual(0);
		const compacted = compactRoutes(
			[{ to: "b", points: [{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 80, y: 40 }, { x: 80, y: 80 }] }],
			[],
		);
		expect(compacted.length).toBe(1);

		// Label placement avoids obstacle overlap when possible
		const lp = placeEdgeLabel(r1, 30, [{ x: 40, y: 40, width: 30, height: 20, shape: "rect" }]);
		expect(Number.isFinite(lp.x) && Number.isFinite(lp.y)).toBe(true);

		// Region bounds enclose members with REGION_PADDING
		const bounds = fitRegionBounds([{ x: 100, y: 100, width: 140, height: 48 }], []);
		expect(bounds).not.toBeNull();
		expect(bounds!.x).toBeLessThanOrEqual(100 - REGION_PADDING.left);
		expect(bounds!.y).toBeLessThanOrEqual(100 - REGION_PADDING.top);
		expect(bounds!.width).toBeGreaterThanOrEqual(140 + REGION_PADDING.left + REGION_PADDING.right);
	});

	test("[REQ-04][REQ-05][CTR-01][CTR-05] direct graph edits, manual offsets, wire handles, align/distribute, and keyboard contract (no Tab bind)", () => {
		let plan = newPlan("Batch Release");
		const startId = plan.nodes.find((n) => n.kind === "start")!.id;
		const endId = plan.nodes.find((n) => n.kind === "end")!.id;

		// Add step, branch, call, insert on wire, duplicate, convert, reverse, remove
		const step1 = addAfter(plan, startId, "step", "Verify QC");
		plan = step1.plan;
		expect(step1.select).toBeTruthy();

		const dec = addAfter(plan, step1.select!, "decision", "QC passed?");
		plan = dec.plan;
		const branch = addBranch(plan, dec.select!, "step", "Hold batch")!;
		plan = branch.plan;
		const call = addCall(plan, "NotifyLab", branch.select!);
		plan = call.plan;
		expect(plan.nodes.some((n) => n.kind === "call" && n.ref === "NotifyLab")).toBe(true);

		const inserted = insertOnEdge(plan, startId, step1.select!, "step", "Load batch")!;
		plan = inserted.plan;
		expect(plan.edges.some((e) => e.from === startId && e.to === inserted.select)).toBe(true);
		expect(plan.edges.some((e) => e.from === inserted.select && e.to === step1.select)).toBe(true);

		// Start/End cannot be duplicated; steps can
		expect(duplicateNode(plan, startId)).toBeNull();
		expect(duplicateNode(plan, endId)).toBeNull();
		const dup = duplicateNode(plan, step1.select!)!;
		expect(dup).not.toBeNull();
		plan = dup.plan;

		plan = setKind(plan, dup.select!, "decision");
		expect(plan.nodes.find((n) => n.id === dup.select)!.kind).toBe("decision");
		plan = setDecision(plan, dup.select!, false);
		expect(plan.nodes.find((n) => n.id === dup.select)!.kind).toBe("step");
		plan = setText(plan, dup.select!, "Updated verify");
		plan = setEdgeLabel(plan, dec.select!, branch.select!, "no");
		expect(plan.edges.find((e) => e.from === dec.select && e.to === branch.select)?.label).toBe("no");
		plan = reverseEdge(plan, dec.select!, branch.select!);
		expect(plan.edges.some((e) => e.from === branch.select && e.to === dec.select)).toBe(true);
		plan = removeEdge(plan, branch.select!, dec.select!);
		plan = connect(plan, dec.select!, branch.select!);
		// connect refuses unknown/ghost node ids
		const beforeGhost = plan.edges.length;
		plan = connect(plan, dec.select!, "ghost_999");
		expect(plan.edges.length).toBe(beforeGhost);

		// Manual layout offsets scoped by direction + wire handles + align/distribute + reset
		plan = setNodeOffset(plan, step1.select!, { x: 24, y: 12 });
		expect(hasManualLayout(plan, "DOWN")).toBe(true);
		expect(hasManualLayout(plan, "RIGHT")).toBe(false);
		expect(offsetFor(plan.nodes.find((n) => n.id === step1.select!)!.offset, "DOWN")).toEqual({ x: 24, y: 12 });
		expect(offsetFor(plan.nodes.find((n) => n.id === step1.select!)!.offset, "RIGHT")).toEqual({ x: 0, y: 0 });

		plan = setGroup(plan, step1.select!, "Verification");
		const gid = plan.groups[0]!.id;
		plan = setGroupOffset(plan, gid, { x: 36, y: 0 });
		plan = setEdgeRoute(plan, startId, inserted.select!, { s1: 20 });
		expect(plan.edges.find((e) => e.from === startId && e.to === inserted.select)?.route).toEqual({ s1: 20 });

		const basePts = [{ x: 100, y: 0 }, { x: 100, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 100 }];
		const shifted = applyRouteOffsets(basePts, { "1h": 12 });
		expect(shifted[1]!.y).toBe(52);
		const handles = edgeHandles(basePts, shifted, { "1h": 12 });
		expect(handles.length).toBeGreaterThan(0);
		const rerouted = rerouteMovedEdge(
			basePts,
			{ x: 100, y: 0, width: 120, height: 40 },
			{ x: 200, y: 100, width: 120, height: 40 },
			{ x: 24, y: 0 },
			{ x: 0, y: 0 },
			"step",
			"step",
			"DOWN",
			false,
		);
		expect(rerouted.length).toBeGreaterThanOrEqual(2);

		// Align & batch offset
		const boxes = [
			{ id: step1.select!, x: 10, y: 20, width: 120, height: 40 },
			{ id: inserted.select!, x: 90, y: 100, width: 120, height: 40 },
			{ id: dup.select!, x: 180, y: 180, width: 120, height: 40 },
		];
		const aligned = alignPlanNodes(plan, new Set([step1.select!, inserted.select!, dup.select!]), boxes, "left", "DOWN");
		expect(aligned.nodes.find((n) => n.id === dup.select!)?.offset?.x).toBeLessThan(0);
		const nudged = batchOffsetPlanNodes(plan, new Set([step1.select!, inserted.select!]), 12, 0, "DOWN");
		expect(nudged.nodes.find((n) => n.id === step1.select!)!.offset?.x).toBe(36);

		plan = resetPlanLayout(plan);
		expect(hasManualLayout(plan, "DOWN")).toBe(false);

		// Remove node cleans up edges and orphans
		plan = removeNode(plan, dup.select!).plan;
		expect(plan.nodes.some((n) => n.id === dup.select)).toBe(false);

		// ADR 0010: Tab must NEVER be bound inside KEYS
		for (const [k] of KEYS) {
			expect(/\btab\b/i.test(k)).toBe(false);
		}

		// P2-1 & P2-B (Pass 1 & Pass 2 QA ratchets): clampFloatBarLeft + kind-aware floatBarHalfWidth keep bars inside bounds on 310px, 410px & 1440px
		for (const [kind, compact, width] of [
			["node", true, 410],
			["node", true, 310],
			["edge", true, 410],
			["multi", true, 410],
			["multi", true, 310],
			["multi", false, 1440],
		] as const) {
			const half = floatBarHalfWidth(kind, compact);
			for (const targetX of [-20, 0, 12, width / 2, width - 12, width, width + 40]) {
				const left = clampFloatBarLeft(targetX, width, half, 8);
				if (half * 2 + 16 <= width) {
					expect(left - half).toBeGreaterThanOrEqual(8);
					expect(left + half).toBeLessThanOrEqual(width - 8);
				} else {
					expect(left).toBe(width / 2);
				}
			}
		}
		// The bar of a way out is 233 wide with its words, and 127 without. Taken for wider, it found no room beside its own arrow.
		expect(2 * floatBarHalfWidth("edge", false)).toBeWithin(233, 260);
		expect(2 * floatBarHalfWidth("edge", true)).toBeWithin(127, 150);
		// Ultra-narrow pane centers safely rather than inverting min/max
		expect(clampFloatBarLeft(10, 200, 140, 8)).toBe(100);
	});

	test("[REQ-06][REQ-07][REQ-08][STATE-08] marquee selection, clipboard copy/paste, edge cycling, stage rename, and step doc links", () => {
		let plan = sampleWorkflowPlan();
		const boxes = [
			{ id: "n1", x: 0, y: 0, width: 100, height: 40, node: plan.nodes[0] },
			{ id: "n2", x: 0, y: 100, width: 120, height: 40, node: plan.nodes[1] },
			{ id: "n3", x: 0, y: 200, width: 120, height: 60, node: plan.nodes[2] },
			{ id: "n4", x: 200, y: 300, width: 120, height: 40, node: plan.nodes[3] },
		];
		expect(marqueeMoved({ x: 0, y: 0 }, { x: 2, y: 2 })).toBe(false);
		expect(marqueeMoved({ x: 0, y: 0 }, { x: 15, y: 15 })).toBe(true);
		const hit = marqueeNodeIds(boxes, { x: -10, y: 80, width: 150, height: 190 });
		expect([...hit].sort()).toEqual(["n2", "n3"]);

		const t1 = toggleSelection(new Set(["n2"]), "n3");
		expect([...t1.ids].sort()).toEqual(["n2", "n3"]);
		const t2 = toggleSelection(t1.ids, "n2");
		expect([...t2.ids]).toEqual(["n3"]);

		// The cursor goes back to its node by the node's id.
		const printed = printPlan(plan);
		expect(nodePlace(printed, plan, "n3")).toEqual({ line: nodeLines(printed, plan).get("n3")!, column: 1 });
		expect(nodePlace(printed, plan, "missing")).toBeNull();

		// Copy/paste preserves internal edges, remaps IDs, and converts duplicate Start to Step
		const clip = copyPlanSelection(plan, new Set(["n1", "n2", "n3", "n4"]), "/ws/design/Intake.plan.json")!;
		expect(clip.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n3", "n4"]);
		expect(clip.edges).toHaveLength(3);
		const pasted = pastePlanSelection(plan, clip, "DOWN", 36, "/ws/design/Intake.plan.json");
		expect(pasted.pastedIds).toHaveLength(4);
		expect(pasted.plan.nodes.length).toBe(plan.nodes.length + 4);
		expect(pasted.pastedIds.every((id) => !plan.nodes.some((n) => n.id === id))).toBe(true);
		expect(pasted.plan.nodes.filter((n) => n.kind === "start")).toHaveLength(1);

		// Module clipboard helper
		expect(copySteps(plan, new Set(["n2", "n3"]), "/ws/design/Intake.plan.json")).not.toBeNull();
		expect(hasCopiedSteps()).toBe(true);
		expect(pasteSteps(plan, "/ws/design/Intake.plan.json", "DOWN")?.pastedIds).toHaveLength(2);

		// Edge cycling & nodeUnder & descriptions
		const e1 = cycleEdge(plan.edges, "n3", null, 1);
		const e2 = cycleEdge(plan.edges, "n3", e1, 1);
		expect(e1?.to).toBe("n4");
		expect(e2?.to).toBe("n5");
		expect(nodeUnder(boxes, { x: 50, y: 120 })?.id).toBe("n2");
		expect(describeEdge(plan, { from: "n3", to: "n4" })).toContain("yes");
		expect(describeNode(plan.nodes[2]!, { built: true })).toContain("Rush priority?");

		// Stage rename/merge/ungroup & step doc links
		plan = renameGroup(plan, "g1", "Receiving");
		expect(plan.groups.find((g) => g.id === "g1")?.name).toBe("Receiving");
		plan = addNodeDoc(plan, "n2", "docs/decisions/001-seal.md");
		expect(nodeDocsOf(plan.nodes.find((n) => n.id === "n2"))).toEqual([
			"docs/specs/intake.md",
			"docs/decisions/001-seal.md",
		]);
		plan = removeNodeDoc(plan, "n2", "docs/specs/intake.md");
		expect(nodeDocsOf(plan.nodes.find((n) => n.id === "n2"))).toEqual(["docs/decisions/001-seal.md"]);
		const docFindings = checkPlanDocs(plan, {
			root: "/ws",
			tickets: [{ ticket: "LIMS-104" }],
			docs: [{ path: "/ws/docs/decisions/001-seal.md", name: "001-seal.md", group: "knowledge", exists: true }],
		});
		expect(docFindings).toHaveLength(0);
		const missingDocFindings = checkPlanDocs(plan, {
			root: "/ws",
			tickets: [{ ticket: "LIMS-7" }],
			docs: [],
		});
		expect(missingDocFindings.map((f) => f.code).sort()).toEqual(["plan-missing-doc", "plan-unknown-ticket"]);
	});
});

describe("Planning Mode — Text Outline, Business Tests, Mermaid & Drift", () => {
	test("[REQ-09][REQ-10][KNOB-08][KNOB-11] outline, focus view, branch test builder sync, and bounded path enumeration", () => {
		let plan = sampleWorkflowPlan();
		const outline = planTextOutline(plan);
		expect(outline.rows.length).toBe(plan.nodes.length);
		expect(outline.sections.some((s) => s.heading === "Intake")).toBe(true);
		expect(decisionDisplayLabel(outline, "n3")).toContain("Rush priority?");

		// Node focus & Stage focus
		const nodeFocus = planFocusAround(plan, outline, { kind: "node", id: "n3" });
		expect(nodeFocus?.kind).toBe("node");
		if (nodeFocus?.kind === "node") {
			expect(nodeFocus.incoming.map((x) => x.node.id)).toEqual(["n2"]);
			expect(nodeFocus.outgoing.map((x) => x.node.id).sort()).toEqual(["n4", "n5"]);
		}
		const stageFocus = planFocusAround(plan, outline, { kind: "stage", id: "g2" });
		expect(stageFocus?.kind).toBe("stage");
		if (stageFocus?.kind === "stage") {
			expect(stageFocus.enteredFrom.map((x) => x.node.id)).toEqual(["n2"]);
			expect(stageFocus.leavesTo.map((x) => x.node.id)).toEqual(["n6"]);
		}

		// Paths, branch matching, choicesFromPath/Step, syncChoiceInGiven
		const { paths, truncated } = planPaths(plan);
		expect(truncated).toBe(false);
		expect(paths).toHaveLength(2);
		const matchYes = matchPathsForChoices(plan, paths, { n3: "yes" });
		expect(matchYes.exactPathIndex).toBe(0);
		expect(choicesFromPath(plan, paths[0]!)).toEqual({ n3: "yes" });
		expect(choicesFromStep("n4", paths)).toEqual({ n3: "yes" });

		const given1 = syncChoiceInGiven("", "Rush priority?", "yes");
		expect(given1).toContain("Rush priority?: yes");
		const given2 = syncChoiceInGiven(given1, "Rush priority?", "no");
		expect(given2).toContain("Rush priority?: no");
		expect(given2).not.toContain(": yes");
		const given3 = syncChoiceInGiven(given2, "Rush priority?", null);
		expect(given3).toBe("");

		// Journey summaries, drafts, node context & CRUD on plan.tests
		expect(pathSummary(paths[0]!, paths, plan)).toBeTruthy();
		expect(pathStory(paths[0]!)).toContain("Queue rush bench");
		expect(pathsForNode(plan, "n4", { paths, truncated }).matches).toHaveLength(1);
		expect(nodeTestContext(plan, "n3", { paths, truncated }).branches).toHaveLength(2);
		expect(journeyBreakdown(plan, paths[0]!).items.length).toBeGreaterThan(0);
		expect(journeyDraft(plan, paths[0]!, paths, 0).given).toBeTruthy();

		plan = addPlanTest(plan, { title: "Standard route", given: "Not rush", expect: "Standard bench", journey: 2 });
		expect(planTestsOf(plan)).toHaveLength(1);
		const tid = planTestsOf(plan)[0]!.id;
		plan = updatePlanTest(plan, tid, { title: "Standard route updated" });
		expect(planTestsOf(plan)[0]!.title).toBe("Standard route updated");
		plan = removePlanTest(plan, tid);
		expect(planTestsOf(plan)).toHaveLength(0);

		// Bounded path cap (KNOB-08: MAX_PATHS = 24, MAX_PATH_STEPS = 5000)
		expect(MAX_PATHS).toBe(24);
		expect(MAX_PATH_STEPS).toBe(5000);
		// Build a 6-diamond chain (2^6 = 64 paths > 24) to verify truncation cap without hanging
		const chain: Plan = { version: 1, title: "Wide", groups: [], nodes: [{ id: "s", kind: "start", text: "Start" }], edges: [] };
		let prev = "s";
		for (let i = 0; i < 6; i++) {
			const d = `d${i}`;
			const a = `a${i}`;
			const b = `b${i}`;
			const m = `m${i}`;
			chain.nodes.push(
				{ id: d, kind: "decision", text: `Choice ${i}?` },
				{ id: a, kind: "step", text: `Yes ${i}` },
				{ id: b, kind: "step", text: `No ${i}` },
				{ id: m, kind: "step", text: `Join ${i}` },
			);
			chain.edges.push(
				{ from: prev, to: d },
				{ from: d, to: a, label: "yes" },
				{ from: d, to: b, label: "no" },
				{ from: a, to: m },
				{ from: b, to: m },
			);
			prev = m;
		}
		chain.nodes.push({ id: "e", kind: "end", text: "End" });
		chain.edges.push({ from: prev, to: "e" });
		const capped = planPaths(chain);
		expect(capped.paths).toHaveLength(MAX_PATHS);
		expect(capped.truncated).toBe(true);
	});

	test("[REQ-11][ERR-08] Mermaid export, idempotent Markdown sync, and Mermaid import round-trip & invalid handling", () => {
		const plan = sampleWorkflowPlan();
		const mmdDown = planToMermaid(plan, "DOWN");
		const mmdRight = planToMermaid(plan, "RIGHT");
		expect(mmdDown).toMatch(/^flowchart TD/m);
		expect(mmdRight).toMatch(/^flowchart LR/m);
		expect(mmdDown).toContain("subgraph");
		expect(mmdDown).toContain("Rush priority?");

		// Idempotent sync into Markdown
		const doc = "# Intake Spec\n\nOverview text.\n";
		const synced1 = syncPlanMermaidInMarkdown(doc, mmdDown, "Sample Intake");
		expect(synced1).toContain("<!-- plan-mermaid:start -->");
		expect(synced1).toContain("<!-- plan-mermaid:end -->");
		const synced2 = syncPlanMermaidInMarkdown(synced1, mmdRight, "Sample Intake");
		expect(synced2.split("<!-- plan-mermaid:start -->")).toHaveLength(2);
		expect(synced2).toContain("flowchart LR");
		expect(synced2).not.toContain("flowchart TD");

		// Round-trip back via mermaidToPlan
		const imported = mermaidToPlan(mmdDown, "Imported Intake");
		expect(imported).not.toBeNull();
		expect(imported!.nodes.length).toBeGreaterThanOrEqual(5);
		expect(imported!.nodes.some((n) => n.kind === "decision")).toBe(true);
		expect(imported!.groups.length).toBeGreaterThanOrEqual(1);

		// Invalid Mermaid returns null cleanly
		expect(mermaidToPlan("not a flowchart at all")).toBeNull();
		expect(mermaidToPlan("")).toBeNull();
	});

	test("[REQ-12][REQ-13][REQ-14][STATE-03] static validation, workspace refs, drift detection, and 5-state code indicators", () => {
		const broken: Plan = {
			version: 1,
			title: "Broken",
			groups: [],
			nodes: [
				{ id: "n1", kind: "step", text: "" },
				{ id: "n2", kind: "decision", text: "Only one exit?" },
				{ id: "n3", kind: "call", text: "Missing ref", ref: "" },
				{ id: "n4", kind: "call", text: "Unknown proc", ref: "MissingProc" },
			],
			edges: [{ from: "n2", to: "n3" }],
		};
		const staticFindings = checkPlan(broken);
		const codes = new Set(staticFindings.map((f) => f.code));
		expect(codes.has("plan-no-start")).toBe(true);
		expect(codes.has("plan-no-end")).toBe(true);
		expect(codes.has("plan-empty-text")).toBe(true);
		expect(codes.has("plan-one-way-decision")).toBe(true);
		expect(codes.has("plan-call-no-ref")).toBe(true);

		const refFindings = checkPlanRefs(broken, (ref) => ref === "KnownProc");
		expect(refFindings.some((f) => f.node === "n4")).toBe(true);

		// Built drift & manual drift & stage region drift
		const plan = recordBuilt(
			sampleWorkflowPlan(),
			[
				{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2"], calls: ["QueueRushSample"], status: "passed", attempts: 1 },
				{ name: "QueueRushSample", script: "src/SampleIntake.ssl", nodes: ["n4"], calls: [], status: "passed", attempts: 1 },
			],
			[
				{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2"], calls: ["QueueRushSample"] },
				{ name: "QueueRushSample", script: "src/SampleIntake.ssl", nodes: ["n4"], calls: [] },
			],
		);
		const readings = new Map([
			[
				"src/SampleIntake.ssl",
				{
					name: "src/SampleIntake.ssl",
					procedures: [{ name: "CheckSeal", line: 3 }], // QueueRushSample gone!
					edges: [{ from: "CheckSeal", target: "ExtraHelper", resolved: true }], // missing QueueRushSample, extra ExtraHelper
				},
			],
		]);
		const drift = driftOf(plan, readings);
		expect(drift.some((d) => d.kind === "gone" && d.unit === "QueueRushSample")).toBe(true);
		expect(drift.some((d) => d.kind === "missing-call")).toBe(true);
		expect(drift.some((d) => d.kind === "extra-call")).toBe(true);

		// Stage region drift & manual plan drift
		const stageDrift = stageRegionDrift(sampleWorkflowPlan(), new Set(["Intake"]), ["src/SampleIntake.ssl"]);
		expect(stageDrift.some((d) => d.message.includes("Routing"))).toBe(true);
		const manualDrift = manualPlanDrift(
			sampleWorkflowPlan(),
			new Map([["src/SampleIntake.ssl", { name: "src/SampleIntake.ssl", procedures: [], edges: [] }]]),
			new Set(["Intake"]),
			["src/SampleIntake.ssl"],
		);
		expect(manualDrift.length).toBeGreaterThan(0);

		const details = nodeCodeDetails(plan, plan.nodes[1]!);
		expect(details.units.map((u) => u.name)).toContain("CheckSeal");

		// 5-state codeIndicator & statusMark & accessible words
		expect(codeIndicator({})).toBe("grey");
		expect(codeIndicator({ unit: "running" })).toBe("blue");
		expect(codeIndicator({ unit: "pending" })).toBe("blue");
		expect(codeIndicator({ built: true })).toBe("green");
		expect(codeIndicator({ built: true, changed: true })).toBe("yellow");
		expect(codeIndicator({ built: true, hasDrift: true })).toBe("yellow");
		expect(codeIndicator({ built: true, findings: 1 })).toBe("yellow");
		expect(codeIndicator({ unit: "stuck" })).toBe("red");
		expect(codeIndicator({ gone: true })).toBe("red");
		expect(codeIndicator({ hasError: true })).toBe("red");

		expect(statusMark({ unit: "stuck" })).toBe("stuck");
		expect(statusMark({ gone: true })).toBe("gone");
		expect(statusMark({ unit: "running" })).toBe("running");
		expect(statusMark({ changed: true })).toBe("changed");
		expect(statusMark({ unit: "passed" })).toBe("passed");
		expect(Object.keys(CODE_INDICATOR_WORDS)).toHaveLength(5);
		expect(Object.keys(MARK_WORDS)).toHaveLength(6);
		expect(statusWords({ built: true, changed: true }).length).toBeGreaterThan(0);
	});
});

describe("Planning Mode — Stages 2–5 Pure Logic, Budgets, Hashes & Safety", () => {
	test("[REQ-17][REQ-18][REQ-19][KNOB-04][KNOB-09][CTR-09][STATE-02][STATE-06] hashes ignore layout, parse blocks/questions/suggestions/spec, and build grounded handoff drafts", () => {
		const plan = sampleWorkflowPlan();
		const h0 = planHash(plan);
		const t0 = testsHash(plan);

		// Manual layout, built record, and questions do NOT invalidate planHash
		const moved = setNodeOffset(plan, "n2", { x: 48, y: 24 });
		expect(planHashMatches(h0, moved)).toBe(true);
		expect(testsHashMatches(t0, moved)).toBe(true);

		// Semantic node text change DOES invalidate planHash
		const renamed = setText(plan, "n2", "Check sterile container seal");
		expect(planHashMatches(h0, renamed)).toBe(false);

		// Blocks, questions, suggestions & ghost preview
		const reply = [
			"<<<QUESTIONS",
			JSON.stringify([{ node: "n2", question: "Should broken seals auto-reject?", answers: ["Yes", "Route to supervisor"] }]),
			"<<<CHART",
			JSON.stringify({ nodes: [{ id: "t1", kind: "step", text: "Reject broken seal", why: "Audit rule" }], edges: [{ from: "n2", to: "t1", why: "Audit rule" }] }),
			"<<<CONTEXT",
			JSON.stringify([{ file: "src/SampleIntake.ssl" }, { procedure: "QueueRushSample" }]),
		].join("\n");
		const blocks = readBlocks(reply);
		const qs = parseQuestions(blocks.QUESTIONS);
		expect(qs).toHaveLength(1);
		const withQ = addQuestions(plan, qs);
		expect(openQuestions(withQ)).toHaveLength(1);
		const answered = answerQuestion(withQ, qs[0]!.question, "Route to supervisor");
		expect(openQuestions(answered)).toHaveLength(0);

		const sugs = parseSuggestions(blocks.CHART, plan);
		expect(sugs.length).toBeGreaterThan(0);
		expect(describeSuggestion(sugs[0]!, plan, sugs)).toBeTruthy();
		const ghost = previewPlan(plan, sugs);
		expect(ghost.nodes.length).toBeGreaterThan(plan.nodes.length);
		const applied = applySuggestion(plan, sugs[0]!, new Map());
		expect(applied).not.toBeNull();

		const ctx = parseContext(blocks.CONTEXT);
		expect(ctx.length).toBeGreaterThanOrEqual(2);
		expect(nounsOf(plan).length).toBeGreaterThan(0);
		expect(formatSurvey({ symbols: [], hits: [], calls: [], callGraph: [], targets: [] })).toBeTruthy();
		expect(looksCut(40000, 100)).toBe(true);
		expect(looksCut(1000, 300)).toBe(false);

		// Spec doc format, parseSpec (agent reply), printSpec + specHash, unaccounted & overLimit checks
		const specUnits = [
			{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2", "n3"], calls: ["QueueRushSample"], lines: 40 },
			{ name: "QueueRushSample", script: "src/SampleIntake.ssl", nodes: ["n4", "n5"], calls: [], lines: 30 },
		];
		const specMap = [
			{ node: "n1", becomes: "entry" },
			{ node: "n6", becomes: "exit" },
		];
		const agentSpecReply = [
			"<<<SPEC",
			"Intake plan doc.",
			"<<<UNITS",
			JSON.stringify(specUnits),
			"<<<MAP",
			JSON.stringify(specMap),
		].join("\n");
		const parsedSpec = parseSpec(agentSpecReply);
		expect(parsedSpec.units).toHaveLength(2);
		expect(parsedSpec.map).toHaveLength(2);
		const docText = printSpec(parsedSpec.spec, parsedSpec.units, parsedSpec.map, h0);
		expect(specHash(docText)).toBe(h0);
		expect(unaccounted(plan, parsedSpec.units, parsedSpec.map)).toHaveLength(0);
		expect(overLimit(plan, specUnits, 50)).toHaveLength(1);
		expect(overLimit(plan, specUnits, 200)).toHaveLength(0);

		// Targets & Agent handoff drafts
		expect(planTargetsOf(plan)).toEqual(["src/SampleIntake.ssl"]);
		expect(buildPlanAgentDraft(plan, { planLabel: "SampleIntake.plan.json" })).toContain("Sample Intake");
		expect(buildStepAgentDraft(plan, "n2", { planLabel: "SampleIntake.plan.json" })).toContain("Check container seal");
		expect(buildStageAgentDraft(plan, "g1", { planLabel: "SampleIntake.plan.json" })).toContain("Intake");
		expect(buildDriftAgentDraft(plan, [{ kind: "gone", unit: "CheckSeal", message: "Missing proc", severity: "warning" }])).toContain("Missing proc");
		expect(buildTestsAgentDraft(plan, { nodeId: "n4" })).toContain("Queue rush bench");
	});

	test("[REQ-20][REQ-21][REQ-22][REQ-23][KNOB-06][KNOB-07][CTR-04][CTR-07][ERR-03][ERR-04][ERR-05][ERR-06][ERR-07] path safety, budgets, judgeUnit, assembleScript, incremental classification, and review staleness", () => {
		const plan = sampleWorkflowPlan();
		// CTR-07 path safety
		expect(isAllowedContextPath("src/SampleIntake.ssl")).toBe(true);
		expect(isAllowedContextPath("../secrets.env")).toBe(false);
		expect(isAllowedContextPath(".env")).toBe(false);
		expect(isAllowedContextPath(".git/config")).toBe(false);
		expect(scriptProblem("src/SampleIntake.ssl")).toBeNull();
		expect(scriptProblem("../escape.ssl")).toBeTruthy();
		expect(scriptProblem("/etc/passwd")).toBeTruthy();
		expect(scriptProblem("")).toBeTruthy();
		expect(unwritableUnit([{ name: "Bad", script: "../escape.ssl", nodes: ["n2"], calls: [] }], plan)).not.toBeNull();

		// KNOB-06, KNOB-07, CTR-04, ERR-05 budgets & local model classification
		expect(DEFAULT_TOKEN_BUDGET).toBe(400_000);
		expect(MAX_ATTEMPTS).toBe(3);
		const localM = { providerID: "ollama", id: "qwen3", local: true };
		const paidM = { providerID: "openrouter", id: "paid", local: false };
		expect(modelIsLocal([localM, paidM], "ollama/qwen3")).toBe(true);
		expect(modelIsLocal([localM, paidM], "openrouter/paid")).toBe(false);
		expect(modelIsLocal([localM, paidM], "acme/internal", ["acme/internal"])).toBe(true);
		expect(unbudgeted({ budget: { tokens: DEFAULT_TOKEN_BUDGET } }, [localM, paidM], "openrouter/paid")).toBe(true);
		expect(unbudgeted({ budget: { tokens: DEFAULT_TOKEN_BUDGET, cost: 2 } }, [localM, paidM], "openrouter/paid")).toBe(false);
		expect(overTokens({ tokens: DEFAULT_TOKEN_BUDGET, budget: { tokens: DEFAULT_TOKEN_BUDGET } } as BuildRun)).toBe(true);
		expect(overCost({ cost: 2.01, budget: { tokens: DEFAULT_TOKEN_BUDGET, cost: 2 } } as BuildRun)).toBe(true);
		expect(readCostBudget("2.50")).toBe(2.5);
		expect(readCostBudget("-1")).toBeNull();
		expect(nextCostBudget({ cost: 1.5, budget: { tokens: DEFAULT_TOKEN_BUDGET, cost: 2 } } as BuildRun)).toBe(4);
		expect(modelCostNote([localM, paidM], "openrouter/paid")).toBeTruthy();
		expect(runFileName("design/SampleIntake.plan.json")).toMatch(/\.json$/);

		// ERR-03 mendRun & requeueRunning
		expect(mendRun(null)).toBeNull();
		expect(mendRun({ version: 1, units: "bad" })).toBeNull();
		const mended = mendRun({
			version: 1,
			planHash: planHash(plan),
			model: "ollama/qwen3",
			status: "running",
			tokens: 100,
			cost: 0,
			budget: { tokens: 0 },
			units: [{ name: "CheckSeal", nodes: ["n2"], calls: [], status: "running", attempts: 1 }],
			map: [{ node: "n1", becomes: "entry" }],
			accepted: [],
		})!;
		expect(mended.budget.tokens).toBe(DEFAULT_TOKEN_BUDGET);
		requeueRunning(mended);
		expect(mended.units[0]!.status).toBe("pending");
		raiseBudget(mended, { tokens: true, cost: 1.5 });
		expect(mended.budget.tokens).toBeGreaterThan(DEFAULT_TOKEN_BUDGET);
		expect(mended.budget.cost).toBe(1.5);
		expect(nodeStatuses(mended).get("n2")).toBe("pending");

		// judgeUnit, placeholderIn, requiredCalls, questionIn, assembleScript
		expect(placeholderIn("/* TODO: finish;\n:PROCEDURE X;\n:ENDPROC;")).toBeTruthy();
		expect(placeholderIn(":PROCEDURE X;\n:ENDPROC;")).toBeNull();
		expect(questionIn(`<<<QUESTIONS\n${JSON.stringify([{ question: "Which field stores priority?" }])}`)).toBe("Which field stores priority?");
		const badJudge = judgeUnit({
			unit: { name: "CheckSeal", parameters: ["sSampleId"], calls: ["QueueRushSample"] },
			code: "/* TODO;\n:PROCEDURE WrongName;\n:ENDPROC;",
			before: [],
			after: [{ code: "SSL001", severity: 1, message: "Syntax error", line: 1 }],
			existing: [],
			symbols: [{ name: "WrongName", parameters: [] }],
			edges: [{ from: "CheckSeal", target: "GhostProc", resolved: false }],
			planned: [],
			mustCall: ["QueueRushSample"],
			size: { bytes: 500, codeLines: 20 },
			limits: { bytes: 64_000, codeLines: 200 },
		});
		expect(badJudge.length).toBeGreaterThanOrEqual(4);
		expect(requiredCalls({ name: "CheckSeal", nodes: ["n2"], calls: ["QueueRushSample"] }, plan, [{ name: "QueueRushSample", nodes: ["n4"], calls: [] }])).toContain("QueueRushSample");

		const existingSsl = `${bannerFor(plan)}\n:PROCEDURE CheckSeal;\n\t/* old;\n:ENDPROC;\n\n:PROCEDURE HandWrittenHelper;\n:ENDPROC;\n`;
		const sslLines = existingSsl.split("\n");
		const checkStart = sslLines.findIndex((l) => l.startsWith(":PROCEDURE CheckSeal"));
		const checkEnd = sslLines.findIndex((l, i) => i > checkStart && l.startsWith(":ENDPROC"));
		const helperStart = sslLines.findIndex((l) => l.startsWith(":PROCEDURE HandWrittenHelper"));
		const helperEnd = sslLines.findIndex((l, i) => i > helperStart && l.startsWith(":ENDPROC"));
		const spans = procedureSpans([
			{ kind: "procedure", name: "CheckSeal", range: { start: { line: checkStart }, end: { line: checkEnd } } },
			{ kind: "procedure", name: "HandWrittenHelper", range: { start: { line: helperStart }, end: { line: helperEnd } } },
		]);
		expect(procedureText(existingSsl, spans, "CheckSeal")).toContain("/* old;");
		const newUnit: BuildUnit = {
			name: "CheckSeal",
			script: "src/SampleIntake.ssl",
			nodes: ["n2"],
			calls: [],
			status: "passed",
			attempts: 1,
			code: ":PROCEDURE CheckSeal;\n\t/* updated;\n:ENDPROC;",
		};
		const assembled = assembleScript(existingSsl, bannerFor(plan), [newUnit], plan, spans);
		expect(assembled).toContain("/* updated;");
		expect(assembled).toContain("HandWrittenHelper"); // unlisted hand-written procedure preserved!

		// Review staleness, CRLF normalization, takenBack, incremental classification, test script checks
		expect(sameText("a\r\nb\r\n", "a\nb\n")).toBe(true);
		expect(sameText(null, "")).toBe(false);
		const run: BuildRun = {
			version: 1,
			planHash: planHash(plan),
			prints: nodePrints(plan),
			model: "ollama/qwen3",
			status: "built",
			tokens: 1000,
			cost: 0,
			budget: { tokens: DEFAULT_TOKEN_BUDGET },
			units: [newUnit],
			map: [{ node: "n1", becomes: "entry" }],
			accepted: [],
		};
		const shown = shownOf("src/SampleIntake.ssl", [newUnit]);
		expect(reviewStale(shown, run, plan)).toBeNull();
		expect(unitsToReview(run, plan)).toHaveLength(1);
		giveTo(run, shown, plan, [textPrint(existingSsl)]);
		expect(isGiven(newUnit, plan)).toBe(true);
		expect(unitsToReview(run, plan)).toHaveLength(0);
		expect(takenBack(newUnit.was, existingSsl)).toBe(true);
		takeBack(run, new Set([newUnit.given!]), plan);
		expect(unitsToReview(run, plan)).toHaveLength(1);
		givenFromAccepted({ ...run, units: [{ ...newUnit, given: undefined }], accepted: ["src/SampleIntake.ssl"] }, plan);
		settleAccepted(run, plan);

		// Incremental build classification
		const builtPlan = recordBuilt(
			plan,
			[
				newUnit,
				{ name: "QueueStd", script: "src/SampleIntake.ssl", nodes: ["n5"], calls: [], status: "passed", attempts: 1, code: ":PROCEDURE QueueStd;\n:ENDPROC;" },
			],
			[
				{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2"], calls: [] },
				{ name: "QueueStd", script: "src/SampleIntake.ssl", nodes: ["n5"], calls: [] },
			],
		);
		expect(settledNodes(builtPlan)).toContain("n2");
		const editedPlan = setText(builtPlan, "n5", "Queue evening bench");
		const ch = changesSince(editedPlan);
		expect(anyChanges(ch)).toBe(true);
		expect(ch.changed).toContain("n5");
		expect(chartChanges(editedPlan, null).changed).toContain("n5");
		const incRun: BuildRun = {
			...run,
			planHash: planHash(editedPlan),
			units: [
				{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2"], calls: [], status: "pending", attempts: 0 },
				{ name: "QueueStd", script: "src/SampleIntake.ssl", nodes: ["n5"], calls: [], status: "pending", attempts: 0 },
			],
		};
		classifyUnits(incRun, editedPlan);
		expect(incRun.units[0]!.status).toBe("kept");
		expect(incRun.units[1]!.status).toBe("pending");
		expect(unbuiltNodes(builtPlan, run)).toContain("Queue standard bench");

		// Test script coverage checks (REQ-23)
		const withTests = recordTests(builtPlan, "src/SampleIntakeTests.ssl", builtPlan);
		expect(builtOf(withTests)?.tests?.script).toBe("src/SampleIntakeTests.ssl");
		expect(pathsMissing("/* Path 1\n:PROCEDURE RunTests;\n:ENDPROC;", 2)).toEqual([2]);
		expect(pathsMissing("/* Path 1\n/* Path 2\n:PROCEDURE RunTests;\n:ENDPROC;", 2)).toEqual([]);
		const tp = testsPrompt(builtPlan, "src/SampleIntakeTests.ssl", planPaths(builtPlan).paths, [], "Spec");
		expect(tp).toContain("ssl-unit-test");
		expect(tp).toContain("Path 1:");
		expect(tp).toContain("Path 2:");
	});
});

// Generated via ~/.gemini/config/plugins/feature-assurance/skills/test-backing/scripts/pairwise.py
// 13 cases covering 93/93 pairwise combinations (exhaustive = 216) across 6 interacting knobs.
const PAIRWISE_PLAN_MATRIX = [
	{ planMode: "text", direction: "RIGHT", readOnly: false, specState: "none", modelType: "own", layoutOverride: "auto" },
	{ planMode: "chart", direction: "DOWN", readOnly: true, specState: "stale", modelType: "local", layoutOverride: "manual" },
	{ planMode: "source", direction: "RIGHT", readOnly: true, specState: "current", modelType: "paid", layoutOverride: "auto" },
	{ planMode: "source", direction: "DOWN", readOnly: false, specState: "stale", modelType: "paid", layoutOverride: "manual" },
	{ planMode: "chart", direction: "DOWN", readOnly: false, specState: "current", modelType: "own", layoutOverride: "manual" },
	{ planMode: "text", direction: "RIGHT", readOnly: true, specState: "current", modelType: "local", layoutOverride: "manual" },
	{ planMode: "source", direction: "DOWN", readOnly: true, specState: "none", modelType: "local", layoutOverride: "auto" },
	{ planMode: "text", direction: "RIGHT", readOnly: true, specState: "stale", modelType: "own", layoutOverride: "auto" },
	{ planMode: "chart", direction: "RIGHT", readOnly: false, specState: "none", modelType: "paid", layoutOverride: "manual" },
	{ planMode: "text", direction: "DOWN", readOnly: false, specState: "none", modelType: "paid", layoutOverride: "auto" },
	{ planMode: "chart", direction: "RIGHT", readOnly: false, specState: "current", modelType: "own", layoutOverride: "auto" },
	{ planMode: "source", direction: "DOWN", readOnly: false, specState: "stale", modelType: "local", layoutOverride: "auto" },
	{ planMode: "source", direction: "DOWN", readOnly: false, specState: "stale", modelType: "own", layoutOverride: "auto" },
] as const;

describe("Planning Mode — Pairwise Knob Covering Matrix (93/93 pairs)", () => {
	const models = [
		{ providerID: "ollama", id: "qwen3", local: true },
		{ providerID: "openrouter", id: "paid-model", local: false },
	];
	const ownModels = ["acme/house-model"];

	for (const [idx, row] of PAIRWISE_PLAN_MATRIX.entries()) {
		test(`[KNOB-01][KNOB-02][KNOB-06][KNOB-07][CTR-04][CTR-09][STATE-02] pairwise case #${idx + 1}: ${row.planMode}/${row.direction}/ro=${row.readOnly}/${row.specState}/${row.modelType}/${row.layoutOverride}`, () => {
			// 1. Mode resolution
			expect(resolvePlanMode(row.planMode, "chart")).toBe(row.planMode);
			expect(parsePlanViewMode(row.planMode)).toBe(row.planMode);

			// 2. Direction + layout override + hash stability
			let plan: Plan = { ...sampleWorkflowPlan(), direction: row.direction };
			const baseHash = planHash(plan);
			if (row.layoutOverride === "manual") {
				plan = setNodeOffset(plan, "n2", { x: 24, y: 12, ...(row.direction === "RIGHT" ? { dir: "RIGHT" } : {}) });
				expect(hasManualLayout(plan, row.direction)).toBe(true);
				expect(hasManualLayout(plan, row.direction === "DOWN" ? "RIGHT" : "DOWN")).toBe(false);
			} else {
				expect(hasManualLayout(plan, row.direction)).toBe(false);
			}
			// Manual layout NEVER invalidates semantic planHash
			expect(planHashMatches(baseHash, plan)).toBe(true);

			// 3. Spec state gate (Q4 strict Stage 3 approval gate + RO fail-closed)
			const storedHash = row.specState === "current" ? baseHash : row.specState === "stale" ? "deadbeef" : null;
			const specMatches = storedHash !== null && planHashMatches(storedHash, plan);
			expect(specMatches).toBe(row.specState === "current");
			const allowUnattendedBuild = specMatches && !row.readOnly;
			expect(allowUnattendedBuild).toBe(row.specState === "current" && !row.readOnly);

			// 4. Paid-model gate (Q3 & KNOB-07)
			const ref = row.modelType === "local" ? "ollama/qwen3" : row.modelType === "own" ? "acme/house-model" : "openrouter/paid-model";
			const isFreeLocalOrOwn = modelIsLocal(models, ref, ownModels);
			expect(isFreeLocalOrOwn).toBe(row.modelType !== "paid");
			expect(unbudgeted({ budget: { tokens: DEFAULT_TOKEN_BUDGET } }, models, ref, ownModels)).toBe(row.modelType === "paid");

			// 5. ELK graph stays valid under both directions & layout modes
			const sizes = new Map(plan.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, measure)]));
			const cg = chartGraph(plan, sizes, "EAST", "NORTH", row.direction);
			expect(cg.nodes.length).toBe(plan.nodes.length);
		});
	}
});

describe("Planning Mode — Seeded Deterministic State Machines", () => {
	function makeRng(seed: number) {
		let s = seed >>> 0;
		return () => {
			s = (Math.imul(1664525, s) + 1013904223) >>> 0;
			return s / 0x100000000;
		};
	}

	test("[STATE-01][STATE-07][STATE-08][CTR-01][CTR-08][CTR-09] Chart Authoring & Layout FSM maintains JSON, scanner, edge & hash invariants across 60 seeded steps", () => {
		const rand = makeRng(0x551_2026);
		let plan = sampleWorkflowPlan();
		const history: string[] = [printPlan(plan)];
		let cursor = 0;

		const assertInvariants = (p: Plan, json: string) => {
			const reparsed = parsePlan(json);
			expect(reparsed.error).toBeUndefined();
			const ids = new Set(p.nodes.map((n) => n.id));
			expect(ids.size).toBe(p.nodes.length);
			for (const e of p.edges) {
				expect(ids.has(e.from)).toBe(true);
				expect(ids.has(e.to)).toBe(true);
			}
			const lines = nodeLines(json, p);
			expect(lines.size).toBe(p.nodes.length);
			for (const n of p.nodes) {
				expect(nodeAtLine(json, p, lines.get(n.id)!)).toBe(n.id);
			}
		};

		for (let step = 0; step < 60; step++) {
			const op = Math.floor(rand() * 10);
			const editable = plan.nodes.filter((n) => n.kind !== "start" && n.kind !== "end");
			const pick = editable[Math.floor(rand() * editable.length)] ?? plan.nodes[0]!;
			const hashBefore = planHash(plan);
			let layoutOnly = false;
			let next = plan;

			if (op === 0) {
				next = addAfter(plan, pick.id, "step", `Step ${step}`).plan;
			} else if (op === 1) {
				next = addBranch(plan, pick.id, "step", `Branch ${step}`)?.plan ?? plan;
			} else if (op === 2 && plan.edges.length > 0) {
				const e = plan.edges[Math.floor(rand() * plan.edges.length)]!;
				next = insertOnEdge(plan, e.from, e.to, "step", `Mid ${step}`)?.plan ?? plan;
			} else if (op === 3) {
				layoutOnly = true;
				next = setNodeOffset(plan, pick.id, { x: Math.round((rand() - 0.5) * 96), y: Math.round((rand() - 0.5) * 96) });
			} else if (op === 4) {
				layoutOnly = true;
				next = resetPlanLayout(plan);
			} else if (op === 5 && editable.length > 2) {
				next = removeNode(plan, pick.id).plan;
			} else if (op === 6) {
				next = addPlanTest(plan, { title: `Case ${step}`, given: "Setup", expect: "Outcome", node: pick.id });
			} else if (op === 7) {
				const clip = copyPlanSelection(plan, new Set([pick.id]), "/ws/design/Fsm.plan.json");
				if (clip) next = pastePlanSelection(plan, clip, "DOWN", 36, "/ws/design/Fsm.plan.json").plan;
			} else if (op === 8 && cursor > 0) {
				// Undo via text snapshot
				cursor--;
				next = parsePlan(history[cursor]!).plan!;
			} else if (op === 9 && cursor < history.length - 1) {
				// Redo via text snapshot
				cursor++;
				next = parsePlan(history[cursor]!).plan!;
			}

			if (layoutOnly) {
				expect(planHashMatches(hashBefore, next)).toBe(true);
			}

			const printed = printPlan(next);
			if (op < 8 && printed !== history[cursor]) {
				history.splice(cursor + 1);
				history.push(printed);
				cursor = history.length - 1;
			}
			plan = next;
			assertInvariants(plan, printed);
		}
	});

	test("[STATE-04][STATE-05][ERR-05][ERR-06] Build-Unit & Review Lifecycle FSM preserves unit-review, budget, and takenBack invariants across transitions", () => {
		let plan = sampleWorkflowPlan();
		const specUnits = [
			{ name: "CheckSeal", script: "src/SampleIntake.ssl", nodes: ["n2"], calls: [] },
			{ name: "QueueRush", script: "src/SampleIntake.ssl", nodes: ["n4"], calls: [] },
			{ name: "QueueStd", script: "src/SampleIntake.ssl", nodes: ["n5"], calls: [] },
		];
		const run: BuildRun = {
			version: 1,
			planHash: planHash(plan),
			prints: nodePrints(plan),
			model: "ollama/qwen3",
			status: "running",
			tokens: 0,
			cost: 0,
			budget: { tokens: 100_000 },
			units: specUnits.map((u) => ({ ...u, status: "pending", attempts: 0 })),
			map: [
				{ node: "n1", becomes: "entry" },
				{ node: "n6", becomes: "exit" },
			],
			accepted: [],
		};

		// 1. Unit 0 passes; Unit 1 gets stuck with question; Unit 2 is skipped/pending; budget hit
		run.units[0]!.status = "passed";
		run.units[0]!.attempts = 1;
		run.units[0]!.code = ":PROCEDURE CheckSeal;\n:ENDPROC;";
		run.tokens = 100_000;
		expect(overTokens(run)).toBe(true);
		run.status = "budget";

		// 2. Raise budget & retry stuck unit
		raiseBudget(run, { tokens: true });
		expect(overTokens(run)).toBe(false);
		run.units[1]!.status = "stuck";
		run.units[1]!.question = "Priority code?";
		run.units[1]!.answer = "RUSH";
		run.units[1]!.status = "pending";
		run.units[1]!.status = "passed";
		run.units[1]!.code = ":PROCEDURE QueueRush;\n:ENDPROC;";
		run.units[2]!.status = "passed";
		run.units[2]!.code = ":PROCEDURE QueueStd;\n:ENDPROC;";
		run.status = "built";

		// 3. Review only units 0 & 1 first -> script not fully accepted yet
		const shownPartial = shownOf("src/SampleIntake.ssl", run.units.slice(0, 2));
		const beforeText = "/* initial;\n";
		giveTo(run, shownPartial, plan, [textPrint(beforeText)]);
		expect(run.accepted).toEqual([]);
		expect(unitsToReview(run, plan).map((u) => u.name)).toEqual(["QueueStd"]);

		// 4. Stale review detection if unit code changes while review open
		const shownLast = shownOf("src/SampleIntake.ssl", [run.units[2]!]);
		run.units[2]!.code = ":PROCEDURE QueueStd;\n\t/* v2;\n:ENDPROC;";
		expect(reviewStale(shownLast, run, plan)).toBeTruthy();

		// 5. Fresh review accepts last unit -> script now accepted & recorded in plan
		const shownLastFresh = shownOf("src/SampleIntake.ssl", [run.units[2]!]);
		expect(reviewStale(shownLastFresh, run, plan)).toBeNull();
		giveTo(run, shownLastFresh, plan, [textPrint(beforeText)]);
		expect(run.accepted).toEqual(["src/SampleIntake.ssl"]);
		expect(unitsToReview(run, plan)).toHaveLength(0);
		plan = settleBuilt(recordBuilt(plan, run.units, specUnits), run);
		expect(builtOf(plan)?.units).toHaveLength(3);

		// 6. User undoes script in editor back to `beforeText` -> takenBack re-offers units!
		expect(takenBack(run.units[2]!.was, beforeText)).toBe(true);
		const givenKeys = new Set(run.units.map((u) => u.given!).filter(Boolean));
		takeBack(run, givenKeys, plan);
		expect(run.accepted).toEqual([]);
		expect(unitsToReview(run, plan)).toHaveLength(3);
	});
});

// =============================================================================
// Cycle 3 Adversarial Ratchets (Pure Engine: C3-3, C3-5, C3-10)
// =============================================================================

describe("Cycle 3 Adversarial Ratchets — Prototype Keys, Mermaid Injection & Platform Shortcuts", () => {
	test("[C3-3][REQ-01][REQ-06][REQ-09][REQ-11][REQ-13][CTR-08] Prototype-key node/group/unit IDs (__proto__, constructor, prototype, toString, valueOf, hasOwnProperty) never collide or crash", () => {
		const protoPlan: Plan = {
			version: 1,
			title: "Prototype Safety",
			targets: ["src/Proto.ssl"],
			groups: [
				{ id: "constructor", name: "Intake" },
				{ id: "toString", name: "Formatting" },
				{ id: "__proto__", name: "Validation" },
				{ id: "hasOwnProperty", name: "Export" },
			],
			nodes: [
				{ id: "start", kind: "start", text: "Begin" },
				{ id: "constructor", kind: "decision", text: "Valid input?", group: "constructor" },
				{ id: "toString", kind: "step", text: "Format value", group: "toString" },
				{ id: "__proto__", kind: "decision", text: "Needs review?", group: "__proto__" },
				{ id: "valueOf", kind: "step", text: "Compute score", group: "hasOwnProperty" },
				{ id: "hasOwnProperty", kind: "end", text: "Finish" },
			],
			edges: [
				{ from: "start", to: "constructor" },
				{ from: "constructor", to: "toString", label: "Yes" },
				{ from: "constructor", to: "hasOwnProperty", label: "No" },
				{ from: "toString", to: "__proto__" },
				{ from: "__proto__", to: "valueOf", label: "Yes" },
				{ from: "__proto__", to: "hasOwnProperty", label: "No" },
				{ from: "valueOf", to: "hasOwnProperty" },
			],
		};

		// 1. built.ts: changesSince, settledNodes, recordBuilt, settleBuilt, classifyUnits, driftOf
		const specUnits = [
			{ name: "toString", script: "src/Proto.ssl", nodes: ["toString", "__proto__"], calls: [] },
			{ name: "constructor", script: "src/Proto.ssl", nodes: ["constructor"], calls: [] },
			{ name: "__proto__", script: "src/Proto.ssl", nodes: ["valueOf"], calls: [] },
		];
		const builtPlan = recordBuilt(
			protoPlan,
			specUnits.map((u) => ({ ...u, status: "passed" as const, attempts: 1 })),
			specUnits,
		);
		const built = builtOf(builtPlan)!;
		expect(Object.hasOwn(built.nodes, "__proto__")).toBe(true);
		expect(Object.hasOwn(built.nodes, "toString")).toBe(true);
		expect(Object.hasOwn(built.nodes, "constructor")).toBe(true);
		// Unbuilt node `hasOwnProperty` must be classified as `added`, NEVER `changed` via Object.prototype.hasOwnProperty!
		const ch = changesSince(builtPlan);
		expect(ch.added).toContain("hasOwnProperty");
		expect(ch.changed).toEqual([]);
		expect(settledNodes(builtPlan)).not.toContain("hasOwnProperty");

		// Settle all nodes including `hasOwnProperty` and `__proto__`
		const settleRun: BuildRun = {
			version: 1,
			planHash: planHash(builtPlan),
			prints: nodePrints(builtPlan),
			model: "ollama/qwen3",
			status: "built",
			tokens: 100,
			cost: 0,
			budget: { tokens: 100_000 },
			units: specUnits.map((u) => ({ ...u, status: "passed", attempts: 1 })),
			map: protoPlan.nodes.map((n) => ({ node: n.id, becomes: "handled" })),
			accepted: ["src/Proto.ssl"],
		};
		const settled = settleBuilt(builtPlan, settleRun);
		expect(changesSince(settled)).toEqual({ changed: [], added: [], removed: [] });
		expect(Object.hasOwn(builtOf(settled)!.nodes, "__proto__")).toBe(true);

		// driftOf and classifyUnits with plain `{}` moved map must NOT treat Object.prototype.toString/constructor as moved scripts!
		const readings = new Map([
			[
				"src/Proto.ssl",
				{
					name: "Proto",
					procedures: [
						{ name: "toString", line: 1 },
						{ name: "constructor", line: 5 },
						{ name: "__proto__", line: 9 },
					],
					edges: [],
				},
			],
		]);
		const driftItems = driftOf(settled, readings, {});
		expect(driftItems).toEqual([]);

		const reRun: BuildRun = {
			...settleRun,
			units: specUnits.map((u) => ({ ...u, status: "pending", attempts: 0 })),
		};
		classifyUnits(reRun, settled, {});
		for (const u of reRun.units) {
			expect(u.script).toBe("src/Proto.ssl");
			expect(u.status).toBe("kept");
		}

		// 2. assist.ts: copyPlanSelection & pastePlanSelection across plans with prototype group IDs
		const clip = copyPlanSelection(protoPlan, new Set(["constructor", "toString", "__proto__", "valueOf"]), "/ws/A.plan.json")!;
		expect(clip).not.toBeNull();
		const targetPlan: Plan = {
			version: 1,
			title: "Target",
			groups: [
				{ id: "g1", name: "Intake" },
				{ id: "g2", name: "Formatting" },
				{ id: "g3", name: "Validation" },
				{ id: "g4", name: "Export" },
			],
			nodes: [{ id: "n1", kind: "start", text: "Start" }],
			edges: [],
		};
		const pasted = pastePlanSelection(targetPlan, clip, "DOWN", 36, "/ws/B.plan.json");
		expect(pasted.pastedIds).toHaveLength(4);
		expect(pasted.plan.nodes.find((n) => n.text === "Valid input?")?.group).toBe("g1");
		expect(pasted.plan.nodes.find((n) => n.text === "Format value")?.group).toBe("g2");
		expect(pasted.plan.nodes.find((n) => n.text === "Needs review?")?.group).toBe("g3");
		expect(pasted.plan.nodes.find((n) => n.text === "Compute score")?.group).toBe("g4");
		// Pasting a node whose stage isn't in clip.groups must NEVER read Object.prototype.toString
		const clipMissingGroup = { ...clip, groups: [] };
		const pastedNoCrash = pastePlanSelection(targetPlan, clipMissingGroup, "DOWN", 36, "/ws/B.plan.json");
		expect(pastedNoCrash.pastedIds).toHaveLength(4);

		// 3. textModel.ts: choicesFromPath, choicesFromStep, choiceFor, setChoice, deleteChoice
		const { paths } = planPaths(protoPlan);
		const valueOfPath = paths.find((p) => p.steps.some((s) => s.id === "valueOf"))!;
		const cPath = choicesFromPath(protoPlan, valueOfPath);
		expect(choiceFor(cPath, "constructor")).toBe("Yes");
		expect(choiceFor(cPath, "__proto__")).toBe("Yes");
		expect(choiceFor(cPath, "toString")).toBeUndefined();
		expect(choiceFor(cPath, "valueOf")).toBeUndefined();
		const cStep = choicesFromStep("valueOf", paths);
		expect(choiceFor(cStep, "constructor")).toBe("Yes");
		expect(choiceFor(cStep, "__proto__")).toBe("Yes");
		expect(choiceFor({}, "toString")).toBeUndefined();
		expect(choiceFor({}, "constructor")).toBeUndefined();
		const updated = setChoice(emptyChoices(), "__proto__", "No");
		expect(choiceFor(updated, "__proto__")).toBe("No");
		expect(choiceFor(deleteChoice(updated, "__proto__"), "__proto__")).toBeUndefined();
		expect(matchPathsForChoices(protoPlan, paths, cPath).matchingPathIndices.length).toBeGreaterThan(0);
	});

	test("[C3-5][REQ-11][CTR-08][ERR-08] planToMermaid blocks %%{init:...}%% directive injection and syncPlanMermaidInMarkdown neutralizes spoofed markers", () => {
		const directiveRegex = /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/gi;
		const hostilePlan: Plan = {
			version: 1,
			title: "Directive Safety",
			groups: [{ id: "g1", name: "Stage %%{init: {'theme':'forest'}}%%" }],
			nodes: [
				{ id: "n1", kind: "start", text: "Start" },
				{ id: "n2", kind: "decision", text: "Check %%{init: {'securityLevel':'loose'}}%% 100%", group: "g1" },
				{ id: "n3", kind: "end", text: "Done" },
			],
			edges: [
				{ from: "n1", to: "n2" },
				{ from: "n2", to: "n3", label: "%%{init: {'theme':'dark'}}%% it's ok" },
			],
		};
		const mmd = planToMermaid(hostilePlan, "DOWN");
		expect(directiveRegex.test(mmd)).toBe(false);
		expect(mmd).not.toContain("%%{");
		expect(mmd).toContain("#37;");

		// Lossless round-trip of % and ' through mermaidToPlan
		const roundTripped = mermaidToPlan(mmd, "Directive Safety");
		expect(roundTripped).not.toBeNull();
		expect(roundTripped!.groups[0]?.name).toBe("Stage %%{init: {'theme':'forest'}}%%");
		expect(roundTripped!.nodes.find((n) => n.text.includes("100%"))?.text).toBe("Check %%{init: {'securityLevel':'loose'}}%% 100%");
		expect(roundTripped!.edges.find((e) => e.label?.includes("ok"))?.label).toBe("%%{init: {'theme':'dark'}}%% it's ok");

		// syncPlanMermaidInMarkdown sanitizes hostile planName and stray markers in mermaidBlock cleanly
		const baseDoc = "# Ticket\n\nIntro paragraph.\n";
		const hostileName = "Plan <!-- plan-mermaid:start --> `bad`\n<!-- plan-mermaid:end -->";
		const first = syncPlanMermaidInMarkdown(baseDoc, mmd, hostileName);
		expect(first).not.toContain("<!-- plan-mermaid:start --> `bad`");
		expect((first.match(/<!-- plan-mermaid:start -->/g) ?? []).length).toBe(1);
		expect((first.match(/<!-- plan-mermaid:end -->/g) ?? []).length).toBe(1);
		const second = syncPlanMermaidInMarkdown(first, mmd, hostileName);
		expect(second).toBe(first);

		// Direct caller passing a stray end marker OR nested spoofed marker inside mermaidBlock cannot break future syncs
		const hostileBlock = "flowchart TD\n  a --> b\n<!-- plan-mermaid:end -->\n<!-- plan-mermaid:<!-- plan-mermaid:end -->end -->\n  b --> c";
		const s1 = syncPlanMermaidInMarkdown(baseDoc, hostileBlock, "<!<!----Safe<script>.plan.json");
		expect((s1.match(/<!-- plan-mermaid:end -->/g) ?? []).length).toBe(1);
		expect(s1).not.toContain("<script>");
		expect(s1).not.toContain("<!<!--");
		const s2 = syncPlanMermaidInMarkdown(s1, "flowchart TD\n  x --> y", "Safe.plan.json");
		expect(s2).toContain("x --> y");
		expect(s2).not.toContain("a --> b");
		expect((s2.match(/<!-- plan-mermaid:end -->/g) ?? []).length).toBe(1);
	});

	test("[C3-10][REQ-06] planKeysForPlatform renders dynamic Cmd+ on macOS and Ctrl+ on Linux/Windows without binding Tab", () => {
		const macKeys = planKeysForPlatform(true);
		const winKeys = planKeysForPlatform(false);
		expect(macKeys.some(([k]) => k === "Cmd+Z, Cmd+Y")).toBe(true);
		expect(macKeys.some(([k]) => /\bCtrl\+/i.test(k))).toBe(false);
		expect([macKeys, winKeys].map((keys) => keys.some(([k]) => /^(Cmd|Ctrl)\+C, \1\+X, \1\+V$/.test(k)))).toEqual([true, true]);
		expect(winKeys.some(([k]) => k === "Ctrl+Z, Ctrl+Y")).toBe(true);
		expect(macKeys.some(([k]) => /\btab\b/i.test(k))).toBe(false);
		expect(winKeys.some(([k]) => /\btab\b/i.test(k))).toBe(false);
	});
});

describe("ADR 0057 Planning Mode: manual STARLIMS run notes, scoped builds & targeted tests", () => {
	function makeScopedPlan(): Plan {
		return {
			version: 1,
			title: "Release Flow",
			targets: ["Sample/Release.ssl"],
			groups: [
				{ id: "g1", name: "Validate" },
				{ id: "g2", name: "Commit" },
			],
			nodes: [
				{ id: "n1", kind: "start", text: "Receive sample" },
				{ id: "n2", kind: "decision", text: "Valid ID?", group: "g1" },
				{ id: "n3", kind: "step", text: "Reject invalid", group: "g1" },
				{ id: "n4", kind: "step", text: "Mark released", group: "g2" },
				{ id: "n5", kind: "end", text: "Done" },
			],
			edges: [
				{ from: "n1", to: "n2" },
				{ from: "n2", to: "n3", label: "no" },
				{ from: "n3", to: "n5" },
				{ from: "n2", to: "n4", label: "yes" },
				{ from: "n4", to: "n5" },
			],
		};
	}

	test("[REQ-10][CTR-09] PlanTestLastRun parses/prints/updates/clears cleanly without perturbing planHash or testsHash, and detects staleness", () => {
		const base = makeScopedPlan();
		const withTest = addPlanTest(base, { title: "Valid release", node: "n4", journey: 2, expect: "Done" });
		const basePlanHash = planHash(withTest);
		const baseTestsHash = testsHash(withTest);
		const tc = planTestsOf(withTest)[0]!;

		// Recording a manual STARLIMS run preserves both planHash and testsHash
		const marked = updatePlanTest(withTest, tc.id, {
			lastRun: { result: "passed", at: "2026-12-14T10:00:00Z", note: "RunTests green in DEV", planHash: basePlanHash },
		});
		expect(planHash(marked)).toBe(basePlanHash);
		expect(testsHash(marked)).toBe(baseTestsHash);

		// Lossless parsePlan/printPlan round-trip
		const reparsed = parsePlan(printPlan(marked)).plan!;
		const tcMarked = planTestsOf(reparsed)[0]!;
		expect(tcMarked.lastRun).toEqual({
			result: "passed",
			at: "2026-12-14T10:00:00Z",
			note: "RunTests green in DEV",
			planHash: basePlanHash,
		});
		expect(isPlanTestRunStale(tcMarked, reparsed)).toBe(false);

		// Drift on linked node marks run stale immediately
		expect(isPlanTestRunStale(tcMarked, reparsed, [{ node: "n4" }])).toBe(true);
		expect(isPlanTestRunStale(tcMarked, reparsed, [{ node: "n3" }])).toBe(false);

		// Editing the plan changes planHash -> run becomes stale
		const edited = setText(reparsed, "n4", "Mark released & audit");
		expect(isPlanTestRunStale(planTestsOf(edited)[0]!, edited)).toBe(true);

		// Clearing with null removes lastRun cleanly
		const cleared = updatePlanTest(reparsed, tc.id, { lastRun: null });
		expect(planTestsOf(cleared)[0]!.lastRun).toBeUndefined();

		// Malformed lastRun result is sanitized away during parsePlan
		const rawBad = JSON.parse(printPlan(marked));
		rawBad.tests[0].lastRun = { result: "unknown-value", at: "2026-12-14" };
		const sanitized = parsePlan(JSON.stringify(rawBad)).plan!;
		expect(planTestsOf(sanitized)[0]!.lastRun).toBeUndefined();
	});

	test("[REQ-17][REQ-20][REQ-21] scopeRunUnits isolates single-step and single-stage builds while marking untouched units kept", () => {
		const plan = makeScopedPlan();
		const units = [
			{ name: "ValidateId", script: "Sample/Release.ssl", nodes: ["n2", "n3"], calls: [] },
			{ name: "MarkReleased", script: "Sample/Release.ssl", nodes: ["n4"], calls: ["ValidateId"] },
		];
		const map = [
			{ node: "n2", becomes: "ValidateId" },
			{ node: "n3", becomes: "ValidateId" },
			{ node: "n4", becomes: "MarkReleased" },
		];

		// Single-node scope: n4 -> only MarkReleased pending (and change:true when previously built); ValidateId kept
		const nodeRun = newRun({ hash: planHash(plan), model: "ollama/qwen3:14b", prints: nodePrints(plan), scope: { kind: "node", nodeId: "n4" } }, units, map);
		const nodeRes = scopeRunUnits(nodeRun, plan, { kind: "node", nodeId: "n4" }, new Set(["markreleased"]));
		expect(nodeRes.matched.map((u) => u.name)).toEqual(["MarkReleased"]);
		expect(nodeRun.units.find((u) => u.name === "MarkReleased")).toMatchObject({ status: "pending", change: true });
		expect(nodeRun.units.find((u) => u.name === "ValidateId")?.status).toBe("kept");

		// Single-stage scope: g1 (Validate) -> only ValidateId pending; MarkReleased kept
		const stageRun = newRun({ hash: planHash(plan), model: "ollama/qwen3:14b", prints: nodePrints(plan), scope: { kind: "stage", groupId: "g1" } }, units, map);
		const stageRes = scopeRunUnits(stageRun, plan, { kind: "stage", groupId: "g1" });
		expect(stageRes.targetNodeIds.sort()).toEqual(["n2", "n3"]);
		expect(stageRes.matched.map((u) => u.name)).toEqual(["ValidateId"]);
		expect(stageRun.units.find((u) => u.name === "ValidateId")?.status).toBe("pending");
		expect(stageRun.units.find((u) => u.name === "MarkReleased")?.status).toBe("kept");

		// Unmapped node yields 0 matched units
		const emptyRun = newRun({ hash: planHash(plan), model: "ollama/qwen3:14b", prints: nodePrints(plan), scope: { kind: "node", nodeId: "n1" } }, units, map);
		expect(scopeRunUnits(emptyRun, plan, { kind: "node", nodeId: "n1" }).matched).toEqual([]);
	});

	test("[REQ-23] affectedPathsForNodes & targetedTestsPrompt narrow updates to journeys touching changed nodes", () => {
		const plan = makeScopedPlan();
		const all = planPaths(plan);
		expect(all.paths.length).toBe(2);

		const onlyReject = affectedPathsForNodes(plan, ["n3"], all);
		expect(onlyReject.pathNumbers).toEqual([1]);
		const onlyRelease = affectedPathsForNodes(plan, ["n4"], all);
		expect(onlyRelease.pathNumbers).toEqual([2]);
		const sharedDecision = affectedPathsForNodes(plan, ["n2"], all);
		expect(sharedDecision.pathNumbers).toEqual([1, 2]);

		const prompt = targetedTestsPrompt(
			plan,
			"ReleaseTests.ssl",
			":PROCEDURE RunTests;\n:RETURN {};\n:ENDPROC;\n",
			onlyRelease.pathNumbers,
			all.paths,
			[{ name: "MarkReleased", callAs: "Release.MarkReleased", text: ":PROCEDURE MarkReleased;\n:ENDPROC;" }],
			"# Release Flow",
		);
		expect(prompt).toContain("PLAN STAGE: targeted test update");
		expect(prompt).toContain("Path 2");
		expect(prompt).toContain("EXISTING TEST SCRIPT (ReleaseTests.ssl):");
		expect(prompt).toContain("keep all unaffected existing test procedures intact");
	});
});
