import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { estimateWidth } from "../src/view/graph/canvas";
import { alignPlanNodes, batchOffsetPlanNodes } from "../src/view/plan/assist";
import { alongLine, applyRouteOffsets, backEdges, barOfLast, besideLine, chartGraph, codeIndicator, compactRoutes, cycleEdge, describeEdge, describeNode, edgeHandles, edgeMidpoint, endsDrawnIn, FAR_LETTERS, fitRegionBounds, KEYS, labelPoint, leastHiding, LINE, namesBeside, NO_WORDS, offsetFor, onDiamond, orthogonalRoute, placeEdgeLabel, REGION_PADDING, rerouteMovedEdge, routeOf, sizeNode, standsOff, statusMark, statusWords, topOfBar, wordsFromAfar, wrapText } from "../src/view/plan/chart";
import { parsePlan, type NodeKind, type Plan } from "../src/view/plan/model";

const read = (path: string) => parsePlan(readFileSync(join(import.meta.dir, "..", path), "utf8")).plan!;
// A chart with a loop, kept here so that the demo project's own plan can change without changing what is tested.
const dueDates = read("test/data/loop.plan.json");
const release = read("fixtures/workspace/design/Release.plan.json");
/** Seven pixels a letter: a measure a test can do sums with. */
const seven = (s: string) => s.length * 7;
const plan = (nodes: [string, NodeKind?][], edges: [string, string][], extra: Partial<Plan> = {}): Plan => ({
	version: 1,
	title: "t",
	groups: [],
	nodes: nodes.map(([id, kind]) => ({ id, kind: kind ?? "step", text: id })),
	edges: edges.map(([from, to]) => ({ from, to })),
	...extra,
});
const named = (p: Plan, set: Set<number>) => [...set].map((i) => `${p.edges[i]!.from}>${p.edges[i]!.to}`).sort();

describe("a node's words", () => {
	test("wrap to a measured width, between words", () => {
		expect(wrapText("Read the samples that have no due date", 140, seven)).toEqual(["Read the samples", "that have no due", "date"]);
		for (const line of wrapText("Read the samples that have no due date", 140, seven)) expect(seven(line)).toBeLessThanOrEqual(140);
	});
	test("lose nothing and keep their order", () => {
		const text = "Return how many were set, and which were skipped and why";
		expect(wrapText(text, 90, seven).join(" ")).toBe(text);
	});
	test("never break inside a word", () => {
		expect(wrapText("Supercalifragilisticexpialidocious step", 70, seven)).toEqual(["Supercalifragilisticexpialidocious", "step"]);
	});
	test("a long dotted name breaks after its dots, and nowhere else", () => {
		expect(wrapText("DueDates.DueRule.DueDate", 100, seven)).toEqual(["DueDates.", "DueRule.", "DueDate"]);
		expect(wrapText("Call DueDates.DueRule.DueDate now", 130, seven)).toEqual(["Call DueDates.", "DueRule.DueDate", "now"]);
		expect(wrapText("src/DueDates/Set_Sample-Dates.ssl", 100, seven).join("")).toBe("src/DueDates/Set_Sample-Dates.ssl");
	});
	test("a name that fits is left whole", () => {
		expect(wrapText("DueDates.DueRule.DueDate", 200, seven)).toEqual(["DueDates.DueRule.DueDate"]);
	});
	test("no words yet says so", () => {
		expect(wrapText("   ", 200, seven)).toEqual([NO_WORDS]);
	});
});

describe("a node's size", () => {
	const kinds: NodeKind[] = ["start", "end", "step", "call", "decision"];
	const long = "LoadSampleDueDateTurnaroundRulesForEveryPriority";
	test("is never narrower than its words", () => {
		for (const kind of kinds)
			for (const text of ["Go", "Read the samples that have no due date", long, `Call ${long} and then ${long}`]) {
				const size = sizeNode(kind, text, seven);
				expect(size.width).toBeGreaterThan(Math.max(...size.lines.map(seven)));
				expect(size.height).toBeGreaterThan(size.lines.length * LINE);
			}
	});
	test("a call grows to hold a long procedure name, clear of its two bars", () => {
		const short = sizeNode("call", "Check the id", seven);
		const size = sizeNode("call", long, seven);
		expect(short.width).toBe(190);
		expect(size.lines).toEqual([long]);
		// The bars stand 10 in from each side.
		expect((size.width - seven(long)) / 2).toBeGreaterThanOrEqual(20);
	});
	test("a decision's words fit inside its diamond, however many lines", () => {
		for (const text of ["More?", "Has it a received date and a turnaround?", "Has the sample got a received date and a turnaround and an instrument that is available today?", long]) {
			const size = sizeNode("decision", text, seven);
			const words = { width: Math.max(...size.lines.map(seven)), height: size.lines.length * LINE };
			expect(words.width / size.width + words.height / size.height).toBeLessThanOrEqual(1);
		}
	});
	test("ordinary words keep the shapes their usual width", () => {
		const measure = (s: string) => estimateWidth(s, 13);
		expect(sizeNode("step", "Begin a transaction", measure)).toEqual({ lines: ["Begin a transaction"], width: 190, height: 37 });
		expect(sizeNode("start", "A sample id arrives", measure).width).toBe(170);
		expect(sizeNode("decision", "Is the id usable?", measure).width).toBe(230);
	});
});

describe("loops", () => {
	test("the demo plan's loop closes with the two edges back to its decision", () => {
		expect(named(dueDates, backEdges(dueDates.nodes, dueDates.edges))).toEqual(["n11>n6", "n12>n6"]);
	});
	test("a plan with no loop has none", () => {
		expect(backEdges(release.nodes, release.edges).size).toBe(0);
	});
	test("two ways to one node are not a loop", () => {
		const p = plan([["a", "start"], ["b"], ["c"], ["d", "end"]], [["a", "b"], ["a", "c"], ["b", "d"], ["c", "d"], ["b", "c"]]);
		expect(backEdges(p.nodes, p.edges).size).toBe(0);
	});
	test("the walk starts at the start, wherever the plan lists it", () => {
		const p = plan([["c"], ["b"], ["a", "start"]], [["c", "a"], ["b", "c"], ["a", "b"]]);
		expect(named(p, backEdges(p.nodes, p.edges))).toEqual(["c>a"]);
	});
	test("nested loops, a loop to itself, and a loop nothing leads to", () => {
		const p = plan(
			[["a", "start"], ["b"], ["c"], ["d", "end"], ["x"], ["y"]],
			[["a", "b"], ["b", "c"], ["c", "b"], ["c", "a"], ["c", "d"], ["b", "b"], ["x", "y"], ["y", "x"]],
		);
		expect(named(p, backEdges(p.nodes, p.edges))).toEqual(["b>b", "c>a", "c>b", "y>x"]);
	});
	test("an edge to nothing is passed over", () => {
		const p = plan([["a", "start"], ["b"]], [["a", "nowhere"], ["a", "b"], ["b", "a"]]);
		expect(named(p, backEdges(p.nodes, p.edges))).toEqual(["b>a"]);
	});
});

describe("what ELK is asked", () => {
	const sizes = (p: Plan) => new Map(p.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, seven)]));
	/** The node each end of an ELK edge is on, a port standing for its node. */
	const ends = (p: Plan) => {
		const { graph } = chartGraph(p, sizes(p));
		const owner = new Map<string, string>();
		const walk = (n: (typeof graph)["children"] extends (infer T)[] | undefined ? T : never) => {
			for (const port of n.ports ?? []) owner.set(port.id, n.id);
			for (const c of n.children ?? []) walk(c);
		};
		for (const c of graph.children ?? []) walk(c);
		return graph.edges.map((e) => ({ from: owner.get(e.sources[0]!) ?? e.sources[0]!, to: owner.get(e.targets[0]!) ?? e.targets[0]! }));
	};
	const acyclic = (edges: { from: string; to: string }[]) => {
		const left = new Set(edges.flatMap((e) => [e.from, e.to]));
		let open = edges.filter((e) => e.from !== e.to);
		while (left.size) {
			const free = [...left].filter((id) => !open.some((e) => e.to === id));
			if (!free.length) return false;
			for (const id of free) left.delete(id);
			open = open.filter((e) => !free.includes(e.from));
		}
		return true;
	};
	test("a loop's closing edges are given reversed, so they cannot set the layers", () => {
		const { reversed, edges } = chartGraph(dueDates, sizes(dueDates));
		expect([...reversed].map((i) => `${edges[i]!.from}>${edges[i]!.to}`).sort()).toEqual(["n11>n6", "n12>n6"]);
		const given = ends(dueDates);
		expect(given).toContainEqual({ from: "n6", to: "n11" });
		expect(given).toContainEqual({ from: "n6", to: "n12" });
		expect(given).toContainEqual({ from: "n6", to: "n7" });
	});
	test("what ELK gets has no cycle left in it, whatever the plan", () => {
		expect(acyclic(dueDates.edges)).toBe(false);
		expect(acyclic(ends(dueDates))).toBe(true);
		const tangled = plan([["a", "start"], ["b", "decision"], ["c"], ["d", "end"]], [["a", "b"], ["b", "c"], ["c", "b"], ["c", "a"], ["b", "d"], ["d", "a"], ["c", "c"]]);
		expect(acyclic(ends(tangled))).toBe(true);
	});
	const find = (graph: ReturnType<typeof chartGraph>["graph"], id: string) => [...(graph.children ?? []), ...(graph.children ?? []).flatMap((c) => c.children ?? [])].find((n) => n.id === id)!;
	/** The side of a node each of its edges meets it by: "n6>n7" leaves n6 by `from` and reaches n7 by `to`. */
	const sides = (p: Plan, loopTip?: "EAST" | "WEST") => {
		const { graph, edges, reversed } = chartGraph(p, sizes(p), loopTip);
		const side = (node: string, port: string) => find(graph, node).ports?.find((q) => q.id === port)?.layoutOptions?.["elk.port.side"];
		return new Map(edges.map((e, i) => [`${e.from}>${e.to}`, reversed.has(i) ? { from: side(e.from, graph.edges[i]!.targets[0]!), to: side(e.to, graph.edges[i]!.sources[0]!) } : { from: side(e.from, graph.edges[i]!.sources[0]!), to: side(e.to, graph.edges[i]!.targets[0]!) }]));
	};
	test("a reversed edge leaves the top of the node it returns to and reaches the bottom of the node it leaves", () => {
		const { graph } = chartGraph(dueDates, sizes(dueDates));
		expect(sides(dueDates).get("n12>n6")).toEqual({ from: "SOUTH", to: "NORTH" });
		expect(find(graph, "n6").layoutOptions).toEqual({ "elk.portConstraints": "FIXED_SIDE" });
		expect(find(graph, "n8").ports).toBeUndefined();
	});
	test("a decision is met at its points: in at the top, on at the bottom, the other way out of a side", () => {
		const met = sides(dueDates);
		expect(met.get("n5>n6")).toEqual({ from: undefined, to: "NORTH" });
		expect(met.get("n6>n7")).toEqual({ from: "SOUTH", to: "NORTH" });
		expect(met.get("n6>n13")).toEqual({ from: "EAST", to: undefined });
		expect(met.get("n7>n12")).toEqual({ from: "EAST", to: undefined });
	});
	test("every way into a decision shares the one point at its top", () => {
		const { graph, edges } = chartGraph(dueDates, sizes(dueDates));
		const into = edges.map((e, i) => ({ e, i })).filter(({ e }) => e.to === "n6");
		expect(into.length).toBe(3);
		expect(find(graph, "n6").ports!.filter((p) => p.layoutOptions?.["elk.port.side"] === "NORTH").length).toBe(1);
	});
	test("the way on goes down even when the way that closes a loop was drawn first, and the loop takes the side asked for", () => {
		// n11's first way out closes the loop; its second goes on.
		expect(sides(dueDates).get("n11>n12")!.from).toBe("SOUTH");
		expect(sides(dueDates).get("n11>n6")!.from).toBe("EAST");
		expect(sides(dueDates, "WEST").get("n11>n6")!.from).toBe("WEST");
		expect(chartGraph(dueDates, sizes(dueDates)).sided).toBe(true);
		expect(chartGraph(release, sizes(release)).sided).toBe(false);
	});
	test("a loop's way back can arrive at its decision's side, where no way out has taken it", () => {
		const { graph, edges, reversed, returning } = chartGraph(dueDates, sizes(dueDates), "EAST", "WEST");
		expect(returning).toBe(true);
		const back = [...reversed].filter((i) => edges[i]!.to === "n6");
		expect(back.length).toBe(2);
		// Both ways back share the one point at the left; the way in from above keeps the top.
		const sideOf = (portId: string) => find(graph, "n6").ports!.find((q) => q.id === portId)!.layoutOptions!["elk.port.side"];
		expect(new Set(back.map((i) => graph.edges[i]!.sources[0])).size).toBe(1);
		expect(sideOf(graph.edges[back[0]!]!.sources[0]!)).toBe("WEST");
		expect(sides(dueDates).get("n5>n6")!.to).toBe("NORTH");
		// A decision whose third way out left by that side keeps its ways back at the top.
		const p = plan([["a", "start"], ["d", "decision"], ["x"], ["y"], ["z"]], [["a", "d"], ["d", "x"], ["d", "y"], ["d", "z"], ["z", "d"]]);
		const taken = chartGraph(p, sizes(p), "EAST", "WEST");
		const index = [...taken.reversed][0]!;
		expect(find(taken.graph, "d").ports!.find((q) => q.id === taken.graph.edges[index]!.sources[0])!.layoutOptions!["elk.port.side"]).toBe("NORTH");
		expect(chartGraph(release, sizes(release)).returning).toBe(false);
	});
	test("a third way out takes the other side", () => {
		const p = plan([["a", "start"], ["d", "decision"], ["x"], ["y"], ["z"]], [["a", "d"], ["d", "x"], ["d", "y"], ["d", "z"]]);
		expect(["d>x", "d>y", "d>z"].map((k) => sides(p).get(k)!.from)).toEqual(["SOUTH", "EAST", "WEST"]);
	});
	test("a loop to itself is left for ELK to draw", () => {
		const p = plan([["a", "start"], ["b"]], [["a", "b"], ["b", "b"]]);
		const { graph, reversed } = chartGraph(p, sizes(p));
		expect(reversed.size).toBe(0);
		expect(graph.edges[1]).toEqual({ id: "e1", sources: ["b"], targets: ["b"] });
	});
	test("each node goes in at its measured size, grouped as the plan groups it", () => {
		const { graph } = chartGraph(dueDates, sizes(dueDates));
		const group = graph.children!.find((c) => c.id === "g2")!;
		expect(group.children!.map((c) => c.id)).toEqual(["n7", "n8", "n9", "n10", "n11", "n12"]);
		const n9 = group.children!.find((c) => c.id === "n9")!;
		expect({ width: n9.width, height: n9.height }).toEqual({ width: sizes(dueDates).get("n9")!.width, height: sizes(dueDates).get("n9")!.height });
	});
	test("a second node with a used id, an edge to nothing and an empty group are not drawn", () => {
		const p = plan([["a", "start"], ["a"], ["b"]], [["a", "b"], ["b", "gone"]], { groups: [{ id: "g1", name: "Empty" }] });
		const { graph, nodes, edges, groups } = chartGraph(p, sizes(p));
		expect(nodes.map((n) => n.kind)).toEqual(["start", "step"]);
		expect(edges.length).toBe(1);
		expect(groups).toEqual([]);
		expect(graph.children!.map((c) => c.id)).toEqual(["a", "b"]);
	});
	test("a port never takes a node's id", () => {
		const p = plan([["port:1:in", "start"], ["b"]], [["port:1:in", "b"], ["b", "port:1:in"]]);
		const { graph } = chartGraph(p, sizes(p));
		const ports = graph.children!.flatMap((c) => c.ports ?? []).map((x) => x.id);
		expect(ports.length).toBe(2);
		for (const id of ports) expect(p.nodes.some((n) => n.id === id)).toBe(false);
	});
});

describe("an edge as drawn", () => {
	const box = { x: 100, y: 100, width: 200, height: 80 };
	test("meets a decision at its outline, not at the box around it", () => {
		expect(onDiamond({ x: 200, y: 100 }, box)).toEqual({ x: 200, y: 100 });
		expect(onDiamond({ x: 250, y: 100 }, box)).toEqual({ x: 250, y: 120 });
		expect(onDiamond({ x: 150, y: 180 }, box)).toEqual({ x: 150, y: 160 });
		expect(onDiamond({ x: 100, y: 120 }, box)).toEqual({ x: 150, y: 120 });
		expect(onDiamond({ x: 300, y: 140 }, box)).toEqual({ x: 300, y: 140 });
	});
	test("a point that is not on the box is left alone", () => {
		expect(onDiamond({ x: 200, y: 60 }, box)).toEqual({ x: 200, y: 60 });
	});
	test("a reversed route runs from the edge's start to its end", () => {
		const elk = [{ x: 250, y: 100 }, { x: 250, y: 60 }, { x: 500, y: 60 }, { x: 500, y: 400 }];
		expect(routeOf(elk, true, undefined, box)).toEqual([{ x: 500, y: 400 }, { x: 500, y: 60 }, { x: 250, y: 60 }, { x: 250, y: 120 }]);
		expect(routeOf(elk, false, box, undefined)[0]).toEqual({ x: 250, y: 120 });
		expect(routeOf([], true, box, box)).toEqual([]);
	});
	test("routeOf removes duplicate vertices and 180-degree backtrack hooks at shared merge ports", () => {
		const hooked = [
			{ x: 545.1, y: 1344 },
			{ x: 521.1, y: 1344 },
			{ x: 521.1, y: 842 },
			{ x: 510.1, y: 842 },
			{ x: 510.1, y: 842 },
			{ x: 545.1, y: 842 },
		];
		expect(routeOf(hooked, false, undefined, undefined)).toEqual([
			{ x: 545.1, y: 1344 },
			{ x: 521.1, y: 1344 },
			{ x: 521.1, y: 842 },
			{ x: 545.1, y: 842 },
		]);
	});
	test("a label sits on the first stretch with room for it, by the node the edge leaves", () => {
		const route = [{ x: 219, y: 571 }, { x: 219, y: 597 }, { x: 414, y: 597 }, { x: 414, y: 668 }];
		expect(labelPoint(route, 30)).toEqual({ x: 316.5, y: 597 });
		expect(labelPoint([{ x: 142, y: 570 }, { x: 142, y: 906 }], 30)).toEqual({ x: 142, y: 738 });
	});
	test("with no room anywhere, the longest stretch has it", () => {
		expect(labelPoint([{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 20 }], 40)).toEqual({ x: 15, y: 10 });
		expect(labelPoint([], 40)).toEqual({ x: 0, y: 0 });
	});
});

describe("choosing an edge from the keyboard", () => {
	const edges = dueDates.edges;
	test("goes round a decision's ways out, in the plan's order", () => {
		const first = cycleEdge(edges, "n6", null);
		expect(first).toEqual({ from: "n6", to: "n7" });
		const second = cycleEdge(edges, "n6", first);
		expect(second).toEqual({ from: "n6", to: "n13" });
		expect(cycleEdge(edges, "n6", second)).toEqual(first);
	});
	test("goes backwards too", () => {
		expect(cycleEdge(edges, "n6", null, -1)).toEqual({ from: "n6", to: "n13" });
		expect(cycleEdge(edges, "n6", { from: "n6", to: "n7" }, -1)).toEqual({ from: "n6", to: "n13" });
	});
	test("an edge chosen on another node does not count", () => {
		expect(cycleEdge(edges, "n11", { from: "n6", to: "n13" })).toEqual({ from: "n11", to: "n6" });
	});
	test("a node with one way out keeps it, and an end has none", () => {
		const only = cycleEdge(edges, "n1", null);
		expect(cycleEdge(edges, "n1", only)).toEqual(only);
		expect(cycleEdge(edges, "n14", null)).toBeNull();
	});
	test("every edge of the plan can be reached", () => {
		const reached = new Set<string>();
		for (const node of dueDates.nodes) {
			let at = cycleEdge(edges, node.id, null);
			for (let i = 0; at && i < 10; i++) {
				reached.add(`${at.from}>${at.to}`);
				at = cycleEdge(edges, node.id, at);
			}
		}
		expect(reached.size).toBe(edges.length);
	});
});

describe("a node's state in words and as a mark", () => {
	test("passed, changed and stuck each have a mark of their own", () => {
		expect(statusMark({ unit: "passed" })).toBe("passed");
		expect(statusMark({ changed: true })).toBe("changed");
		expect(statusMark({ unit: "stuck" })).toBe("stuck");
		expect(new Set([statusMark({ unit: "passed" }), statusMark({ changed: true }), statusMark({ unit: "stuck" })]).size).toBe(3);
	});
	test("the most pressing wins, and an untouched node has none", () => {
		expect(statusMark({ unit: "stuck", changed: true, gone: true })).toBe("stuck");
		expect(statusMark({ unit: "passed", gone: true })).toBe("gone");
		expect(statusMark({ unit: "passed", changed: true })).toBe("changed");
		expect(statusMark({ unit: "running" })).toBe("running");
		expect(statusMark({ unit: "skipped" })).toBe("skipped");
		expect(statusMark({ unit: "kept" })).toBeNull();
		expect(statusMark({})).toBeNull();
	});
	test("a node is named by its words, its kind and its state", () => {
		expect(describeNode({ text: "Is the id usable?", kind: "decision" })).toBe("Is the id usable?, decision");
		expect(describeNode({ text: "Check the id", kind: "call", ref: "IsUsableId" }, { unit: "passed", built: true })).toBe("Check the id, call to IsUsableId, passed, has code");
		// What a step is linked to is said, whichever kind it is; a start and an end have no code, whatever the file says.
		expect(describeNode({ text: "Add up the rain", kind: "step", ref: " Rain.Days.DaySum " }, { findings: 1 })).toBe("Add up the rain, step linked to Rain.Days.DaySum, 1 finding");
		expect(describeNode({ text: "Above the mark?", kind: "decision", ref: "Rain.Levels.IsAbove" })).toBe("Above the mark?, decision linked to Rain.Levels.IsAbove");
		expect(describeNode({ text: "A day", kind: "start", ref: "Rain.Days.DaySum" })).toBe("A day, start");
		expect(describeNode({ text: "Done", kind: "end", ref: "Rain.Days.DaySum" })).toBe("Done, end");
		expect(describeNode({ text: "Mark the sample released", kind: "step" }, { unit: "stuck", findings: 2 })).toBe("Mark the sample released, step, stuck, 2 findings");
		expect(describeNode({ text: " ", kind: "step" }, { suggested: true })).toBe(`${NO_WORDS}, step, suggested by the agent`);
	});
	test("everything that is so is said", () => {
		expect(statusWords({ unit: "passed", changed: true, findings: 1 })).toEqual(["passed", "changed since it was built", "1 finding"]);
		expect(statusWords({ gone: true, built: true })).toEqual(["its procedure has gone from the code"]);
		expect(statusWords({})).toEqual([]);
	});
	test("an edge is named by where it runs and its label", () => {
		expect(describeEdge(dueDates, { from: "n6", to: "n13" })).toBe('Way out of "Is there another sample?" to "Commit the transaction", labelled no');
		expect(describeEdge(dueDates, { from: "n1", to: "n2" })).toBe('Way out of "Run, with no parameters" to "Read the holidays", no label');
		const unlabelled = { ...dueDates, edges: dueDates.edges.map((e) => (e.from === "n6" && e.to === "n13" ? { from: e.from, to: e.to } : e)) };
		expect(describeEdge(unlabelled, { from: "n6", to: "n13" })).toContain("a decision's branch needs one");
	});
	test("five-state code indicator maps stoplight + grey + blue cleanly by precedence", () => {
		// Newly added / unbuilt step -> grey (even if chart findings haven't been cleared yet).
		expect(codeIndicator({})).toBe("grey");
		expect(codeIndicator({ findings: 1 })).toBe("grey");
		// Building / pending / agent suggestion -> blue.
		expect(codeIndicator({ unit: "running", built: true })).toBe("blue");
		expect(codeIndicator({ unit: "pending" })).toBe("blue");
		expect(codeIndicator({ suggested: true })).toBe("blue");
		// Built & clean -> green.
		expect(codeIndicator({ built: true })).toBe("green");
		expect(codeIndicator({ unit: "passed" })).toBe("green");
		// Built & changed / drift / warning / skipped -> yellow.
		expect(codeIndicator({ built: true, changed: true })).toBe("yellow");
		expect(codeIndicator({ built: true, hasDrift: true })).toBe("yellow");
		expect(codeIndicator({ built: true, findings: 1 })).toBe("yellow");
		expect(codeIndicator({ unit: "skipped" })).toBe("yellow");
		// Blocking issue (stuck / gone / error) -> red wins over everything else.
		expect(codeIndicator({ unit: "stuck", built: true, changed: true })).toBe("red");
		expect(codeIndicator({ gone: true, built: true })).toBe("red");
		expect(codeIndicator({ hasError: true })).toBe("red");
	});
});

describe("the chart's keys", () => {
	const keys = KEYS.map(([key]) => key);
	test("Tab is not one of them: it moves on to the next control", () => {
		expect(keys.some((key) => /tab/i.test(key))).toBe(false);
	});
	test("a branch, an edge and a connection each have a key", () => {
		expect(KEYS.find(([key]) => key === "B")?.[1]).toContain("branch");
		expect(KEYS.find(([key]) => key.startsWith("E,"))?.[1]).toContain("way out");
		expect(KEYS.find(([key]) => key === "C")?.[1]).toContain("Connect");
	});
	test("no key is listed twice", () => {
		expect(new Set(keys).size).toBe(keys.length);
	});
});

import { crossings, routeLength } from "../src/view/plan/chart";

describe("ways that cross", () => {
	test("two ways that pass through each other cross once", () => {
		expect(crossings([[{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 5, y: -5 }, { x: 5, y: 5 }]])).toBe(1);
	});
	test("ways that meet at an end, or run side by side, do not cross", () => {
		const down = [{ x: 0, y: 0 }, { x: 0, y: 10 }];
		expect(crossings([down, [{ x: -5, y: 10 }, { x: 0, y: 10 }]])).toBe(0);
		expect(crossings([down, [{ x: 4, y: 0 }, { x: 4, y: 10 }]])).toBe(0);
	});
	test("the line in a chart is the length of every way, corner to corner", () => {
		expect(routeLength([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }], [{ x: 0, y: 0 }, { x: 0, y: 7 }]])).toBe(22);
		expect(routeLength([])).toBe(0);
	});
	test("a way does not cross itself, and each crossing of two ways counts", () => {
		const zigzag = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
		expect(crossings([zigzag])).toBe(0);
		expect(crossings([zigzag, [{ x: 5, y: -5 }, { x: 5, y: 15 }]])).toBe(2);
	});
});

describe("horizontal layout direction and edge midpoint", () => {
	test("horizontal RIGHT layout rotates ELK direction and decision ports cleanly", () => {
		const p = plan([["a", "start"], ["d", "decision"], ["x"], ["y"]], [["a", "d"], ["d", "x"], ["d", "y"]]);
		const sizes = new Map(p.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, seven)]));
		const { graph } = chartGraph(p, sizes, "EAST", "NORTH", "RIGHT");
		expect(graph.layoutOptions?.["elk.direction"]).toBe("RIGHT");
		const dNode = graph.children!.find((c) => c.id === "d")!;
		const portSides = dNode.ports!.map((pt) => pt.layoutOptions?.["elk.port.side"]);
		expect(portSides).toContain("WEST");
		expect(portSides).toContain("EAST");
		expect(portSides).toContain("SOUTH");
	});

	test("edgeMidpoint returns the geometric halfway point along any polyline", () => {
		expect(edgeMidpoint([{ x: 0, y: 0 }, { x: 0, y: 100 }])).toEqual({ x: 0, y: 50 });
		expect(edgeMidpoint([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }])).toEqual({ x: 100, y: 0 });
		expect(edgeMidpoint([])).toEqual({ x: 0, y: 0 });
	});
});

describe("loop route compaction and manual wire segment handles", () => {
	test("compactRoutes pulls back oversized U-turns past a tall sibling stage and aligns sibling loops onto one shared bus", () => {
		const obstacles = [
			{ x: 22, y: 1230, width: 190, height: 54 }, // n10: bottom 1284
			{ x: 250, y: 1230, width: 190, height: 71 }, // n11: bottom 1301
			{ x: 478, y: 1230, width: 590, height: 873 }, // g3: tall sibling stage on the right
		];
		const routes = [
			{ to: "n5", points: [{ x: 117, y: 1284 }, { x: 117, y: 2118 }, { x: 12, y: 2118 }, { x: 12, y: 517 }, { x: 127, y: 517 }] },
			{ to: "n5", points: [{ x: 345, y: 1301 }, { x: 345, y: 2118 }, { x: 12, y: 2118 }, { x: 12, y: 517 }, { x: 127, y: 517 }] },
		];
		const [r10, r11] = compactRoutes(routes, obstacles, 24);
		// Both loops tighten from y=2118 up to y=1325 (24px below n11's bottom 1301) on one shared return rail.
		expect(r10![1]!.y).toBe(1325);
		expect(r10![2]!.y).toBe(1325);
		expect(r11![1]!.y).toBe(1325);
		expect(r11![2]!.y).toBe(1325);
	});

	test("compactRoutes stays clear of any obstacle sitting underneath the U-turn span", () => {
		const obstacles = [
			{ x: 22, y: 1230, width: 190, height: 54 }, // n10
			{ x: 40, y: 1400, width: 120, height: 60 }, // obstacle directly underneath (bottom 1460)
		];
		const [r] = compactRoutes(
			[{ to: "n5", points: [{ x: 117, y: 1284 }, { x: 117, y: 2118 }, { x: 12, y: 2118 }, { x: 12, y: 517 }] }],
			obstacles,
			24,
		);
		expect(r![1]!.y).toBe(1484);
		expect(r![2]!.y).toBe(1484);
	});

	test("compactRoutes also tightens oversized horizontal-mode right U-turns", () => {
		const obstacles = [
			{ x: 2387, y: 22, width: 190, height: 54 }, // n10: right 2577
			{ x: 2387, y: 150, width: 190, height: 71 }, // n11: right 2577
			{ x: 2405, y: 310, width: 1800, height: 320 }, // g3: wide sibling stage below
		];
		const [r] = compactRoutes(
			[{ to: "n5", points: [{ x: 2577, y: 49 }, { x: 4220, y: 49 }, { x: 4220, y: 12 }, { x: 1121, y: 12 }, { x: 1121, y: 77 }] }],
			obstacles,
			24,
		);
		expect(r![1]!.x).toBe(2601);
		expect(r![2]!.x).toBe(2601);
	});

	test("applyRouteOffsets slides interior segments and bows 2/3-point segments cleanly", () => {
		const loop = [{ x: 117, y: 1284 }, { x: 117, y: 1325 }, { x: 12, y: 1325 }, { x: 12, y: 517 }, { x: 127, y: 517 }];
		const moved = applyRouteOffsets(loop, { "1h": 24, "2v": -8 });
		expect(moved).toEqual([{ x: 117, y: 1284 }, { x: 117, y: 1349 }, { x: 4, y: 1349 }, { x: 4, y: 517 }, { x: 127, y: 517 }]);

		const straight = [{ x: 100, y: 0 }, { x: 100, y: 200 }];
		const jogged = applyRouteOffsets(straight, { "0v": 30 });
		expect(jogged.length).toBe(6);
		expect(jogged[0]).toEqual({ x: 100, y: 0 });
		expect(jogged[jogged.length - 1]).toEqual({ x: 100, y: 200 });
		expect(jogged[2]!.x).toBe(130);
		expect(jogged[3]!.x).toBe(130);
	});

	test("edgeHandles exposes horizontal and vertical drag grips clear of labels and insert ports", () => {
		const loop = [{ x: 117, y: 1284 }, { x: 117, y: 1325 }, { x: 12, y: 1325 }, { x: 12, y: 517 }, { x: 127, y: 517 }];
		const handles = edgeHandles(loop, loop, undefined, [{ x: 12, y: 921 }]);
		expect(handles.map((h) => h.key)).toEqual(["1h", "2v"]);
		const vHandle = handles.find((h) => h.key === "2v")!;
		expect(Math.hypot(vHandle.x - 12, vHandle.y - 921)).toBeGreaterThanOrEqual(28);
	});

	test("the plus of an arrow stands beside its line, on the side where no step is", () => {
		const down = [{ x: 100, y: 0 }, { x: 100, y: 60 }];
		expect(besideLine(down, { x: 100, y: 30 }, [])).toEqual({ x: 120, y: 30, apart: false });
		expect(besideLine(down, { x: 100, y: 30 }, [{ x: 115, y: 10, width: 80, height: 40 }])).toEqual({ x: 80, y: 30, apart: false });
		// Steps right above and below it leave its side free.
		expect(besideLine(down, { x: 100, y: 30 }, [{ x: 40, y: -40, width: 120, height: 40 }, { x: 40, y: 60, width: 120, height: 40 }])).toEqual({ x: 120, y: 30, apart: false });
		const across = [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 90, y: 50 }];
		expect(besideLine(across, { x: 45, y: 50 }, [])).toEqual({ x: 45, y: 30, apart: false });
		// One that stands beside the name of a short arrow already stays there.
		expect(besideLine(down, { x: 140, y: 30 }, [])).toEqual({ x: 140, y: 30, apart: true });
	});

	test("an arrow that has no room for a grip beside its name keeps the name", () => {
		const short = [{ x: 100, y: 0 }, { x: 100, y: 50 }];
		const middle = { x: 100, y: 25 };
		expect(edgeHandles(short, short, undefined, [middle], middle)).toEqual([]);
		// Without a name there is only the "+" to be kept clear of: the grip is there, beside it, as close as it may be.
		expect(edgeHandles(short, short, undefined, [middle]).map((h) => h.key)).toEqual(["0v"]);
		// One that is bent keeps its grip: else the bend could be taken back, and not changed.
		expect(edgeHandles(short, short, { "0v": 12 }, [middle], middle).map((h) => h.key)).toEqual(["0v"]);
	});

	test("the bar of an arrow goes where it hides no step and no name, or else the least", () => {
		const places = [{ left: 100, top: 10 }, { left: 100, top: 80 }, { left: 300, top: 40 }];
		const step = { x: 60, y: 0, width: 80, height: 40 };
		const name = { x: 90, y: 85, width: 20, height: 20 };
		expect(leastHiding(places, 50, [])).toBe(places[0]);
		expect(leastHiding(places, 50, [step])).toBe(places[1]);
		expect(leastHiding(places, 50, [step, name])).toBe(places[2]);
		// Where each hides something it is the smaller thing.
		expect(leastHiding(places.slice(0, 2), 50, [step, name])).toBe(places[1]);
		expect(leastHiding([], 50, [step])).toBeUndefined();
		// Nor does it lie on the arrow beside it, that it would seem to belong to: each stretch of that one counts.
		const beside = alongLine([{ x: 20, y: 0 }, { x: 20, y: 28 }, { x: 180, y: 28 }], 8);
		expect(beside).toEqual([{ x: 16, y: -4, width: 8, height: 36 }, { x: 16, y: 24, width: 168, height: 8 }]);
		expect(leastHiding(places, 50, beside)).toBe(places[1]);
	});

	test("the bar of chosen steps is over them, else over the name of their stage, else under them, and in the window", () => {
		const steps = { x: 100, y: 200, width: 160, height: 90 };
		const name = { x: 90, y: 170, width: 84, height: 22 };
		const top = (names: { x: number; y: number; width: number; height: number }[], chosen = steps, left = 180, height = 600) => topOfBar(chosen, names, left, 80, height);
		expect(top([])).toBe(158);
		expect(top([name])).toBe(128);
		// A name that is no wider than up to where the bar begins is not in its way, and neither is one further up.
		expect([top([{ ...name, width: 10 }]), top([{ ...name, width: 11 }]), top([{ ...name, y: 136 }]), top([{ ...name, y: 137 }])]).toEqual([158, 128, 158, 95]);
		// Two stages: over the upper name, when it stands where the bar would be over the lower.
		expect(top([name, { ...name, y: 120 }])).toBe(78);
		// And over the lower where there is room between them, in whichever order the stages come: next to the steps.
		const upper = { ...name, x: 200, y: 100 };
		expect([top([name, upper]), top([upper, name])]).toEqual([128, 128]);
		// No room above: under the steps, and with none there either it covers the steps and not the name.
		const high = { ...steps, y: 62 };
		expect([top([{ ...name, y: 32 }], high), top([], { ...steps, y: 51 }), top([], { ...steps, y: 52 })]).toEqual([166, 155, 10]);
		expect(top([], { ...steps, y: 20, height: 580 })).toBe(10);
		expect([top([], { ...steps, y: 700 }), top([], { ...steps, y: 596 }), top([], { ...steps, y: 597 })]).toEqual([554, 554, 554]);
	});

	test("the bar of a step that nothing comes after is over it, else under it or beside it, and hides no other step", () => {
		const step = { x: 400, y: 200, width: 160, height: 40 };
		const at = (others: { x: number; y: number; width: number; height: number }[], chosen = step, height = 600) => {
			const { left, top } = barOfLast(chosen, [chosen, ...others], { width: 1000, height }, 200);
			return [left, top];
		};
		expect(at([])).toEqual([480, 158]);
		// Its question stands over it, a little to the side, and another step under it: then further down, and then beside it.
		const question = { x: 560, y: 140, width: 200, height: 60 };
		const near = { x: 620, y: 245, width: 160, height: 40 };
		expect(at([question])).toEqual([480, 254]);
		expect(at([question, near])).toEqual([480, 302]);
		expect(at([question, { ...near, height: 90 }])).toEqual([774, 202]);
		expect(at([question, { ...near, y: 220, height: 115 }])).toEqual([208, 202]);
		// What is not in the window is no place for it.
		expect(at([question], step, 299)).toEqual([774, 202]);
		expect(at([question], step, 300)).toEqual([480, 254]);
		expect(at([], { ...step, y: 900 })).toEqual([480, 554]);
	});

	test("offsetFor respects layout orientation and rerouteMovedEdge translates rigid moves vs re-routing moved endpoints", () => {
		expect(offsetFor({ x: 24, y: -48 }, "DOWN")).toEqual({ x: 24, y: -48 });
		expect(offsetFor({ x: 24, y: -48 }, "RIGHT")).toEqual({ x: 0, y: 0 });
		expect(offsetFor({ x: 36, y: 12, dir: "RIGHT" }, "RIGHT")).toEqual({ x: 36, y: 12 });

		const base = [{ x: 100, y: 50 }, { x: 100, y: 120 }];
		const from = { x: 10, y: 10, width: 180, height: 40 };
		const to = { x: 10, y: 120, width: 180, height: 40 };
		// Moving both ends rigidly (e.g. dragging an entire stage) preserves ELK's exact route translated by (dx, dy).
		expect(rerouteMovedEdge(base, { ...from, x: 50, y: 30 }, { ...to, x: 50, y: 140 }, { x: 40, y: 20 }, { x: 40, y: 20 }, "step", "step", "DOWN", false)).toEqual([
			{ x: 140, y: 70 },
			{ x: 140, y: 140 },
		]);
		// Moving only the target sideways re-routes orthogonally between SOUTH and NORTH ports.
		const shifted = orthogonalRoute(from, { x: 260, y: 140, width: 180, height: 40 }, "step", "step", "DOWN", false);
		expect(shifted[0]).toEqual({ x: 100, y: 50 });
		expect(shifted[shifted.length - 1]).toEqual({ x: 350, y: 140 });
		expect(shifted.length).toBe(4);
		// Dragging a decision's side branch downward keeps it attached cleanly to the decision's EAST tip.
		const sideBranch = orthogonalRoute({ x: 517, y: 767, width: 230, height: 98 }, { x: 917, y: 954, width: 190, height: 37 }, "decision", "step", "DOWN", false);
		expect(sideBranch[0]).toEqual({ x: 747, y: 816 });
		expect(sideBranch[sideBranch.length - 1]).toEqual({ x: 1012, y: 954 });
	});

	test("placeEdgeLabel anchors long return/bypass labels near their source decision and stays clear of unrelated diamonds and other labels", () => {
		// Return wire from Was the sample's row changed? (n19) running up past Is it? (n16).
		const route = [
			{ x: 545, y: 1344 },
			{ x: 521, y: 1344 },
			{ x: 521, y: 842 },
			{ x: 545, y: 842 },
		];
		const isItDiamond = { x: 545, y: 1049, width: 230, height: 71, shape: "diamond" as const };
		const sourceDiamond = { x: 545, y: 1295, width: 230, height: 98, shape: "diamond" as const };
		const pt = placeEdgeLabel(route, 36, [isItDiamond, sourceDiamond]);
		// Anchors near n19 (~1306), nowhere near Is it? (~1085).
		expect(pt.x).toBe(521);
		expect(pt.y).toBeGreaterThan(1260);
		expect(pt.y).toBeLessThan(1344);

		// Even on a straight line passing an obstacle diamond right at its midpoint, it moves clear of the diamond.
		const bypass = [{ x: 510, y: 900 }, { x: 510, y: 1300 }];
		const obstacle = { x: 517, y: 1065, width: 230, height: 70, shape: "diamond" as const };
		const clearPt = placeEdgeLabel(bypass, 36, [obstacle]);
		// Must not sit right next to obstacle's tip at y=1100.
		expect(Math.abs(clearPt.y - 1100)).toBeGreaterThan(25);
	});
});

describe("region bounds and minimum padding", () => {
	test("chartGraph configures every group with the global REGION_PADDING", () => {
		const sized = new Map(dueDates.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, seven)]));
		const { graph } = chartGraph(dueDates, sized);
		const g = graph.children!.find((c) => c.id === "g2")!;
		expect(g.layoutOptions?.["elk.padding"]).toBe(
			`[top=${REGION_PADDING.top},left=${REGION_PADDING.left},bottom=${REGION_PADDING.bottom},right=${REGION_PADDING.right}]`,
		);
	});

	test("fitRegionBounds encloses member nodes, contained lines, and contained labels with at least REGION_PADDING on every side", () => {
		const members = [
			{ x: 545, y: 793, width: 230, height: 98 },
			{ x: 545, y: 1295, width: 230, height: 98 },
			{ x: 565, y: 1445, width: 190, height: 54 },
		];
		const contained = [
			{
				// Left-side loop return rail + 'yes' label pill extending past the nodes on the left.
				points: [
					{ x: 545, y: 1344 },
					{ x: 510, y: 1344 },
					{ x: 510, y: 842 },
					{ x: 545, y: 842 },
				],
				labelBox: { x: 492, y: 1280, width: 36, height: 21 },
			},
			{
				// Bottom loop return rail extending below the lowest member node.
				points: [
					{ x: 660, y: 1499 },
					{ x: 660, y: 1535 },
					{ x: 510, y: 1535 },
					{ x: 510, y: 842 },
					{ x: 545, y: 842 },
				],
			},
		];
		const box = fitRegionBounds(members, contained, { minWidth: 200 })!;
		expect(box.x).toBe(492 - REGION_PADDING.left);
		expect(box.y).toBe(793 - REGION_PADDING.top);
		expect(box.x + box.width).toBe(775 + REGION_PADDING.right);
		expect(box.y + box.height).toBe(1535 + REGION_PADDING.bottom);
		// Every node, wire vertex, and label pill satisfies the global minimum padding.
		for (const m of members) {
			expect(m.x - box.x).toBeGreaterThanOrEqual(REGION_PADDING.left);
			expect(m.y - box.y).toBeGreaterThanOrEqual(REGION_PADDING.top);
			expect(box.x + box.width - (m.x + m.width)).toBeGreaterThanOrEqual(REGION_PADDING.right);
			expect(box.y + box.height - (m.y + m.height)).toBeGreaterThanOrEqual(REGION_PADDING.bottom);
		}
		for (const e of contained) {
			for (const p of e.points) {
				expect(p.x - box.x).toBeGreaterThanOrEqual(REGION_PADDING.left);
				expect(p.y - box.y).toBeGreaterThanOrEqual(REGION_PADDING.top);
				expect(box.x + box.width - p.x).toBeGreaterThanOrEqual(REGION_PADDING.right);
				expect(box.y + box.height - p.y).toBeGreaterThanOrEqual(REGION_PADDING.bottom);
			}
		}
		expect(contained[0]!.labelBox!.x - box.x).toBeGreaterThanOrEqual(REGION_PADDING.left);
	});

	test("fitRegionBounds respects floor when preserving auto-layout channels and enforces minWidth for the header pill", () => {
		const member = { x: 200, y: 200, width: 100, height: 50 };
		const floor = { x: 170, y: 150, width: 190, height: 130 };
		// With floor: keeps ELK's right channel (360) while still expanding leftward when a wire pushes past floor.
		const expanded = fitRegionBounds([member], [{ points: [{ x: 160, y: 225 }, { x: 200, y: 225 }] }], { floor })!;
		expect(expanded.x).toBe(160 - REGION_PADDING.left);
		expect(expanded.x + expanded.width).toBe(360);
		// Without floor: honors minWidth for wide stage pills.
		const minW = fitRegionBounds([member], [], { minWidth: 260 })!;
		expect(minW.width).toBe(260);
	});
});

describe("a step's words in the overview", () => {
	/** Six tenths of the letter's height for each letter. */
	const wide = (s: string) => s.length * 0.6 * FAR_LETTERS;
	const asDrawn = (kind: NodeKind, text: string, scale: number) => wordsFromAfar(kind, text, sizeNode(kind, text, seven), scale, wide);
	const question = "Is there a rule with this event in GN_STATE_RULES?";

	test("are all there where the shape has room for them", () => {
		expect(asDrawn("step", "Read the gauge", 0.55)).toEqual(["Read the gauge"]);
		expect(asDrawn("end", "No: UNKNOWN_STATION", 0.55)).toEqual(["No: UNKNOWN_", "STATION"]);
	});

	test("are cut, and say so, where there is no room for the whole, and stay inside the shape", () => {
		for (const scale of [0.55, 0.5, 0.45, 0.4, 0.36])
			for (const kind of ["step", "decision", "end"] as const) {
				const box = sizeNode(kind, question, seven);
				const lines = asDrawn(kind, question, scale)!;
				expect(lines.join(" ") === question || lines.at(-1)!.endsWith("…")).toBe(true);
				expect(question.startsWith(lines.join(" ").replace(/…$/, "").trimEnd())).toBe(true);
				const [high, across] = [lines.length * FAR_LETTERS * 1.2, Math.max(...lines.map(wide))];
				expect(high).toBeLessThanOrEqual(box.height * scale);
				expect(kind === "decision" ? across / (box.width * scale) + high / (box.height * scale) : across / (box.width * scale)).toBeLessThanOrEqual(1);
			}
		// Of a name that is too long, too, what goes in: its beginning alone would not say which end this is.
		expect(asDrawn("end", "No: NOT_A_GAUGE", 0.4)).toEqual(["No: NOT_…"]);
	});

	test("are left out where not even their beginning has room", () => {
		expect(asDrawn("step", question, 0.15)).toBeNull();
		expect(asDrawn("decision", question, 0.12)).toBeNull();
	});
});

describe("the names beside the steps, where the shapes are too small for any", () => {
	const wide = (s: string) => s.length * 0.6 * FAR_LETTERS;
	const scale = 0.3;
	// Three steps in a column. The one in the middle is a question with its "no" to an end on the right.
	const steps = [
		{ id: "read", text: "Read the level", x: 0, y: 0, width: 200, height: 60 },
		{ id: "asks", text: "Is it above the alarm level?", x: 0, y: 140, width: 200, height: 80 },
		{ id: "tell", text: "Tell the observer", x: 0, y: 300, width: 200, height: 60 },
		{ id: "no", text: "No: QUIET", x: 320, y: 220, width: 120, height: 40 },
	];
	const ways = [[{ x: 100, y: 60 }, { x: 100, y: 140 }], [{ x: 100, y: 220 }, { x: 100, y: 300 }], [{ x: 200, y: 180 }, { x: 380, y: 180 }, { x: 380, y: 220 }]];
	const placed = (margin: number, of = steps, by = ways, down = true) =>
		namesBeside(of, by, { width: 440, margin, down }, scale, wide).map((name) => {
			const [width, height] = [Math.max(...name.lines.map(wide)) / scale, (name.lines.length * 11) / scale];
			const x = name.side === "left" ? name.x - width : name.side === "right" ? name.x : name.x - width / 2;
			return { ...name, text: name.lines.join(" "), box: { x, y: name.y - height / 2, width, height } };
		});
	const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

	test("stand on one side of the chart as far as they can, whole, and touch neither a shape nor each other", () => {
		const names = placed(700);
		expect(Object.fromEntries(names.map(({ id, text, side }) => [id, `${side}: ${text}`]))).toEqual({
			read: "left: Read the level",
			asks: "left: Is it above the alarm level?",
			tell: "left: Tell the observer",
			no: "left: No: QUIET",
		});
		for (const name of names) for (const thing of [...steps, ...names.filter((other) => other !== name).map((other) => other.box)]) expect(apart(name.box, thing)).toBe(true);
	});

	test("go to the other side where the first has no room, are cut at what stands there, and are left out where nothing would be left", () => {
		// No room beside the chart: on the left there is none at all, and on the right as far as the chart goes.
		const names = placed(0);
		expect(names.find((name) => name.id === "read")).toMatchObject({ side: "right", text: "Read the l…" });
		// The question has its own way on that side.
		expect(names.some((name) => name.id === "asks")).toBe(false);
		expect(names.every((name) => name.box.x >= 0 && name.box.x + name.box.width <= 440)).toBe(true);
	});

	test("keep off each other where the steps stand closer than the letters are high", () => {
		const close = steps.map((step, i) => ({ ...step, x: 0, y: i * 20, width: 200, height: 12 }));
		const names = placed(700, close, []);
		expect(names.length).toBeGreaterThan(1);
		for (const a of names) for (const b of names) if (a !== b) expect(apart(a.box, b.box)).toBe(true);
	});

	test("stand over their steps in a chart that goes across, or under where the way back stands over one, in a few lines", () => {
		const across = [0, 1, 2].map((i) => ({ id: `s${i}`, text: "Read the level of the gauge at seven", x: i * 300, y: 100, width: 200, height: 60 }));
		const end = { id: "no", text: "No: UNKNOWN_STATION", x: 230, y: 236, width: 180, height: 40 };
		const by = [[{ x: 200, y: 130 }, { x: 300, y: 130 }], [{ x: 500, y: 130 }, { x: 600, y: 130 }], [{ x: 100, y: 160 }, { x: 100, y: 256 }, { x: 230, y: 256 }]];
		const names = placed(0, [...across, end], by, false);
		const of = Object.fromEntries(names.map(({ id, side, lines }) => [id, [side, ...lines]]));
		// Over the end there is room for one line, which would be cut. The name goes where it stands whole.
		expect(of).toEqual({ s0: ["over", "Read the", "level of the", "gauge at sev…"], s1: of.s1!, s2: of.s2!, no: ["under", "No: UNKNOWN_", "STATION"] });
		expect([of.s1![0], of.s2![0]]).toEqual(["over", "over"]);
		for (const name of names) for (const thing of [...across, end, ...names.filter((each) => each !== name).map((each) => each.box)]) expect(apart(name.box, thing)).toBe(true);
	});
});

describe("the ends of a chart as ELK placed them", () => {
	// Four questions one below the other, each with a "no" to an end of its own. ELK put each end further in than the last.
	const HIGH = 120;
	const steps = [0, 1, 2, 3].map((i) => ({ id: `q${i}`, x: 0, y: i * HIGH, width: 230, height: 80 }));
	const ends = [0, 1, 2, 3].map((i) => ({ id: `no${i}`, x: 600 - i * 100, y: i * HIGH + 84, width: 170, height: 20 }));
	const ways = ends.map((end, i) => ({ from: `q${i}`, to: end.id, points: [{ x: 230, y: i * HIGH + 40 }, { x: end.x + 85, y: i * HIGH + 40 }, { x: end.x + 85, y: end.y }] }));
	const isEnd = (id: string) => id.startsWith("no");
	const across = (boxes: readonly { id: string; x: number }[]) => boxes.filter((b) => isEnd(b.id)).map((b) => b.x);

	test("come in to one column beside their questions, and their ways with them", () => {
		const { boxes, routes } = endsDrawnIn([...steps, ...ends], ways, isEnd);
		// The way out is as long as its "no" asks for, or the end clear of the question it stands beside.
		expect(across(boxes)).toEqual([268, 268, 268, 268]);
		expect(routes.map((r) => r.map((p) => p.x))).toEqual([0, 1, 2, 3].map(() => [230, 353, 353]));
		expect(boxes.filter((b) => !isEnd(b.id))).toEqual(steps);
		expect(boxes.map((b) => b.y)).toEqual([...steps, ...ends].map((b) => b.y));
		// The layout that was given is as it was.
		expect(across(ends)).toEqual([600, 500, 400, 300]);
	});

	test("stay behind what stands in between, and where something else leads to them too", () => {
		const between = { id: "step", x: 300, y: 80, width: 100, height: 30 };
		expect(across(endsDrawnIn([...steps, ...ends, between], ways, isEnd).boxes)).toEqual([438, 268, 268, 268]);
		const shared = endsDrawnIn([...steps, ...ends], [...ways, { from: "q3", to: "no0", points: [{ x: 115, y: 440 }, { x: 685, y: 104 }] }], isEnd);
		expect(across(shared.boxes)[0]).toBe(600);
	});

	test("come in from the left as from the right, and up as well where the chart runs across", () => {
		const mirrored = <B extends { x: number; width: number }>(b: B) => ({ ...b, x: 230 - b.x - b.width });
		const left = endsDrawnIn([...steps, ...ends.map(mirrored)], ways.map((w) => ({ ...w, points: w.points.map((p) => ({ ...p, x: 230 - p.x })) })), isEnd);
		expect(across(left.boxes)).toEqual([0, 1, 2, 3].map(() => 230 - 268 - 170));
		const turned = <B extends { x: number; y: number; width: number; height: number }>(b: B) => ({ ...b, x: b.y, y: b.x, width: b.height, height: b.width });
		const down = endsDrawnIn([...steps, ...ends].map(turned), ways.map((w) => ({ ...w, points: w.points.map((p) => ({ x: p.y, y: p.x })) })), isEnd, "RIGHT");
		expect(down.boxes.filter((b) => isEnd(b.id)).map((b) => b.y)).toEqual([268, 268, 268, 268]);
	});
});

describe("the place of an end", () => {
	test("[REQ-05] is where it was put by hand, and beside its question otherwise; a key moves it on from where it is seen", () => {
		const drawn = { x: -89, y: 0 };
		// Moved before ends were drawn in at all: what is in the plan is its distance from the layout's own place.
		expect(standsOff({ x: -80, y: 12 }, "DOWN", drawn)).toEqual({ x: -80, y: 12 });
		expect(standsOff(undefined, "DOWN", drawn)).toEqual(drawn);
		// Moved in the chart that goes across: in this one it was not.
		expect(standsOff({ x: 40, y: 0, dir: "RIGHT" }, "DOWN", drawn)).toEqual(drawn);
		expect(standsOff(undefined, "DOWN")).toEqual({ x: 0, y: 0 });
		const plan = { process: "Levels", groups: [], nodes: ["n1", "n2"].map((id) => ({ id, kind: "end" as const, text: id })), edges: [] };
		const places = (moved: any) => moved.nodes.map((n: any) => n.offset);
		expect(places(batchOffsetPlanNodes(plan as any, new Set(["n1", "n2"]), 12, 0, "DOWN", (id) => (id === "n1" ? drawn : undefined)))).toEqual([{ x: -77, y: 0 }, { x: 12, y: 0 }]);
		const boxes = [{ id: "n1", x: 100, y: 0, width: 80, height: 30, drawn }, { id: "n2", x: 60, y: 90, width: 80, height: 30 }];
		expect(places(alignPlanNodes(plan as any, new Set(["n1", "n2"]), boxes, "left", "DOWN"))).toEqual([{ x: -129, y: 0 }, undefined]);
	});
});
