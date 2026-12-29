// Stages that lead into each other in a loop stand in the order of the plan's `groups`, and a chart that somebody has
// arranged by hand on another layout keeps that one (ADR 0123).
import { describe, expect, test } from "bun:test";
import { elk } from "../src/view/elk";
import { againstStages, arrangedOn, canAutoLayout, chartGraph, goesByStages, sizeNode, turnedForStages, type LayoutDirection } from "../src/view/plan/chart";
import { parsePlan, printPlan, removeEdge, removeNode, resetPlanLayout, setNodeOffset, type Plan } from "../src/view/plan/model";

const way = ([from, to, label]: string[]) => ({ from: from!, to: to!, ...(label ? { label } : {}) });

/** "The echo" is only come to from "Line by line", and leads back into it by three ways. */
const soundings: Plan = {
	version: 1,
	title: "Read the soundings",
	groups: [{ id: "g1", name: "Line by line" }, { id: "g2", name: "The echo" }],
	nodes: [
		{ id: "s", kind: "start", text: "Start" },
		{ id: "a", kind: "decision", text: "Has it an echo?", group: "g1" },
		{ id: "b", kind: "step", text: "Take the depth", group: "g1" },
		{ id: "c", kind: "step", text: "Take the tide off", group: "g1" },
		{ id: "d", kind: "step", text: "Write the sounding", group: "g1" },
		{ id: "x", kind: "decision", text: "Is the echo clear?", group: "g2" },
		{ id: "y", kind: "decision", text: "Is it over the last?", group: "g2" },
		{ id: "z", kind: "end", text: "Done" },
	],
	edges: [["s", "a"], ["a", "b", "no"], ["a", "x", "yes"], ["b", "c"], ["c", "d"], ["x", "y", "yes"], ["x", "b", "no"], ["y", "c", "yes"], ["y", "d", "no"], ["d", "z"]].map(way),
};
const named = (plan: Plan, turned: Iterable<number>) => [...turned].map((i) => `${plan.edges[i]!.from}>${plan.edges[i]!.to}`).sort();

/** The boxes of the chart in the order they stand in, down the page or along it. */
async function drawnInOrder(plan: Plan, direction: LayoutDirection) {
	const sizes = new Map(plan.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, (text) => text.length * 7)]));
	const drawn: { children?: { id: string; x?: number; y?: number }[] } = await elk.layout(chartGraph(plan, sizes, "EAST", "NORTH", direction).graph);
	const at = (box: { x?: number; y?: number }) => (direction === "DOWN" ? box.y! : box.x!);
	return drawn.children!.toSorted((a, b) => at(a) - at(b)).map((box) => box.id);
}

describe("the order of the stages", () => {
	test("Stages that lead into each other in a loop are drawn in the order of the list", async () => {
		for (const direction of ["DOWN", "RIGHT"] as const) expect((await drawnInOrder(soundings, direction)).filter((id) => id !== "z")).toEqual(["s", "g1", "g2"]);
		const other = { ...soundings, groups: soundings.groups.toReversed() };
		expect((await drawnInOrder(other, "DOWN")).filter((id) => id.startsWith("g"))).toEqual(["g2", "g1"]);
	});

	test("Two ways into a stage are laid out along the page too", async () => {
		// ELK ends with an error where it pulls the rows of this one together.
		const twoWaysIn: Plan = {
			version: 1,
			title: "Two ways in",
			groups: [{ id: "g", name: "Sounding" }],
			nodes: [{ id: "a", kind: "decision", text: "Is the well open?" }, { id: "b", kind: "step", text: "Read the tide" }, { id: "c", kind: "step", text: "Read the station rain", group: "g" }],
			edges: [way(["a", "c", "yes"]), way(["b", "c"])],
		};
		expect((await drawnInOrder(twoWaysIn, "RIGHT")).at(-1)).toBe("g");
	});

	test("Only the ways that run against the list are turned, and none where the stages close no loop", () => {
		expect(named(soundings, againstStages(soundings.nodes, soundings.edges, soundings.groups))).toEqual(["x>b", "y>c", "y>d"]);
		const oneWay = { ...soundings, edges: soundings.edges.filter((e) => e.from !== "x" && e.from !== "y") };
		expect(againstStages(oneWay.nodes, oneWay.edges, oneWay.groups.toReversed()).size).toBe(0);
	});

	test("A step in no stage that is part of the loop stands behind the stage that leads to it", () => {
		const between: Plan = {
			...soundings,
			nodes: [...soundings.nodes, { id: "l", kind: "step", text: "Listen again" }],
			edges: [...soundings.edges.filter((e) => !(e.from === "a" && e.to === "x")), way(["a", "l", "yes"]), way(["l", "x"])],
		};
		expect(named(between, againstStages(between.nodes, between.edges, between.groups))).toEqual(["x>b", "y>c", "y>d"]);
	});

	test("A step between the stages stands where the fewest of its ways run back", () => {
		const turned = (...ways: string[]) => {
			const plan: Plan = { ...soundings, nodes: [...soundings.nodes, { id: "l", kind: "step", text: "Listen again" }], edges: [...soundings.edges, ...ways.map((name) => way(name.split(">")))] };
			return named(plan, againstStages(plan.nodes, plan.edges, plan.groups)).filter((name) => name.includes("l"));
		};
		// It comes from the first stage and leads back into it: behind that stage, and not before it.
		expect(turned("a>l", "l>c")).toEqual(["l>c"]);
		// Both stages lead to it, and it leads back to the first: behind both.
		expect(turned("a>l", "x>l", "l>c")).toEqual(["l>c"]);
		// Both lead to it, and it leads into the second: before that one.
		expect(turned("a>l", "x>l", "l>y")).toEqual(["x>l"]);
	});

	test("A loop inside a stage keeps its direction where the stages are turned as well", async () => {
		// From the last step of "Line by line" to its first, for the next line.
		const again = { ...soundings, edges: [...soundings.edges, way(["d", "a"])] };
		const sizes = new Map(again.nodes.map((n) => [n.id, sizeNode(n.kind, n.text, (text) => text.length * 7)]));
		const drawn: { children: { id: string; children?: { id: string; y: number }[] }[] } = await elk.layout(chartGraph(again, sizes, "EAST", "NORTH", "DOWN").graph);
		const steps = drawn.children.find((box) => box.id === "g1")!.children!;
		expect(steps.toSorted((a, b) => a.y - b.y).map((step) => step.id)).toEqual(["a", "b", "c", "d"]);
	});
});

describe("a chart that was arranged by hand", () => {
	const moved = setNodeOffset(soundings, "b", { x: 40, y: 0 });
	/** The plan as the file has it after a change. */
	const then = (before: Plan, change: (plan: Plan) => Plan) => parsePlan(printPlan(arrangedOn(before, change(before)))).plan!;

	test("A chart that was arranged on the layout without the order keeps it", () => {
		expect(goesByStages(moved)).toBe(false);
		expect(goesByStages(setNodeOffset(soundings, "b", { x: 40, y: 0, dir: "RIGHT" }))).toBe(false);
		expect(turnedForStages(moved).size).toBe(0);
		// Also after the next change to it, and nothing is said of it: there is but one arranged chart without the word.
		const further = setNodeOffset(moved, "c", { x: 0, y: 24 });
		expect(arrangedOn(moved, further)).toBe(further);
	});

	test("The last step that is put back moves alone, and only Auto-layout brings the order into an old chart", () => {
		const back = then(moved, (plan) => setNodeOffset(plan, "b", null));
		expect(turnedForStages(back).size).toBe(0);
		expect(canAutoLayout(back, "DOWN")).toBe(true);
		// So it is where the step that was moved is deleted, and where one is moved again.
		expect(turnedForStages(then(moved, (plan) => removeNode(plan, "b").plan)).size).toBe(0);
		const again = then(back, (plan) => setNodeOffset(plan, "c", { x: 0, y: 24 }));
		expect(turnedForStages(again).size).toBe(0);
		expect("stagesInOrder" in again).toBe(false);
		for (const old of [moved, back, again]) {
			const laidOut = then(old, resetPlanLayout);
			expect(turnedForStages(laidOut).size).toBe(3);
			expect(printPlan(laidOut)).toBe(printPlan(soundings));
			expect(canAutoLayout(laidOut, "DOWN")).toBe(false);
		}
	});

	test("The first step that is moved in an ordered chart does not take the order from it", () => {
		const written = then(soundings, () => moved);
		expect(written.stagesInOrder).toBe(true);
		expect(turnedForStages(written).size).toBe(3);
		const further = then(written, (plan) => setNodeOffset(plan, "c", { x: 0, y: 24 }));
		expect(turnedForStages(further).size).toBe(3);
		// Put back, one after the other, it says no more than it did at first.
		const back = then(then(further, (plan) => setNodeOffset(plan, "c", null)), (plan) => setNodeOffset(plan, "b", null));
		expect(printPlan(back)).toBe(printPlan(soundings));
		expect(printPlan(then(further, resetPlanLayout))).toBe(printPlan(soundings));
	});

	test("Nothing is said in a plan whose stages close no loop", () => {
		const oneWay = ["x>b", "y>c", "y>d"].reduce((plan, name) => removeEdge(plan, ...(name.split(">") as [string, string])), soundings);
		const arranged = then(oneWay, (plan) => setNodeOffset(plan, "b", { x: 40, y: 0 }));
		expect("stagesInOrder" in arranged).toBe(false);
		expect("stagesInOrder" in then(arranged, (plan) => setNodeOffset(plan, "b", null))).toBe(false);
		// The loop that is closed later is the first in it: the order is the one to go by.
		expect(then(arranged, (plan) => ({ ...plan, edges: soundings.edges })).stagesInOrder).toBe(true);
	});
});
