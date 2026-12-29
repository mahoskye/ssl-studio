import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addAfter, addBranch, addCall, addEnd, addPlanTest, canEnd, checkPlan, checkRefs, connect, duplicateNode, edgeAtLine, findingLine, hasManualLayout, insertOnEdge, isPlanPath, newPlan, nodeAtLine, nodeLines, nodePlace, parsePlan, planTestsOf, printPlan, removeEdge, removeNode, removePlanTest, renameGroup, resetPlanLayout, reverseEdge, setDecision, setEdgeLabel, setEdgeRoute, setGroup, setGroupOffset, setKind, setNodeOffset, setText, updatePlanTest, type Plan, toEnd } from "../src/view/plan/model";
import { copySteps, pasteSteps } from "../src/view/plan/assist";

const sample = readFileSync(join(import.meta.dir, "../fixtures/workspace/design/Release.plan.json"), "utf8");
const parsed = (text: string) => parsePlan(text).plan!;
const codes = (plan: Plan) => checkPlan(plan).map((f) => f.code);
const flow = (plan: Plan) => plan.edges.map((e) => `${e.from}>${e.to}${e.label ? `:${e.label}` : ""}`);

describe("reading and printing a plan", () => {
	test("a new step has a number that no code and no test of a step that is gone still goes by", () => {
		const step = addAfter(newPlan("Levels"), "n1", "step", "Read the gauge");
		const built = { ...step.plan, built: { units: [{ name: "ReadGauge", nodes: [step.select] }] }, tests: [{ id: "t1", title: "At noon", node: "n7" }] } as unknown as Plan;
		const without = removeNode(built, step.select!)!.plan;
		expect(addAfter({ ...without, tests: undefined } as unknown as Plan, "n1").select).toBe("n4");
		expect(addAfter({ ...without, tests: built.tests } as Plan, "n1").select).toBe("n8");
		// Starts and ends are of no unit: a build keeps them by their numbers alone.
		expect(addAfter({ ...without, built: { units: [], nodes: { n1: "a", n3: "b", n9: "c" } }, tests: undefined } as unknown as Plan, "n1").select).toBe("n10");
	});
	test("a step that is cut and put back has its tests and its stage as they were, and a copy takes neither along", () => {
		const step = addAfter(newPlan("Levels"), "n1", "step", "Read the gauge");
		const staged = setGroup(step.plan, step.select!, "At the river");
		const plan = { ...staged, groups: staged.groups.map((g) => ({ ...g, offset: { x: 40, y: 10 } })), tests: [{ id: "t1", title: "At noon", node: step.select }, { id: "t2", title: "By night" }] } as Plan;
		copySteps(plan, new Set([step.select!]), "/ws/levels.plan.json");
		const cut = removeNode(plan, step.select!)!.plan;
		expect([cut.groups, planTestsOf(cut).map((t) => t.node)]).toEqual([[], [undefined, undefined]]);
		const back = pasteSteps(cut, "/ws/levels.plan.json")!;
		expect(back.pastedIds).toEqual([step.select!]);
		expect([back.plan.groups, planTestsOf(back.plan)]).toEqual([plan.groups, planTestsOf(plan)]);
		// A test that is another step's by now stays with that one.
		const given = { ...cut, tests: planTestsOf(cut).map((t) => (t.id === "t1" ? { ...t, node: "n1" } : t)) } as Plan;
		expect(planTestsOf(pasteSteps(given, "/ws/levels.plan.json")!.plan).map((t) => t.node)).toEqual(["n1", undefined]);
		const beside = pasteSteps(plan, "/ws/levels.plan.json")!;
		expect(beside.pastedIds).not.toEqual([step.select!]);
		expect([beside.plan.groups, planTestsOf(beside.plan)]).toEqual([plan.groups, planTestsOf(plan)]);
	});
	test("names a plan by its file", () => {
		expect(isPlanPath("design/Release.plan.json")).toBe(true);
		expect(isPlanPath("settings.json")).toBe(false);
		expect(isPlanPath(null)).toBe(false);
	});
	test("the sample round-trips byte for byte", () => {
		// A Windows checkout may give the file CRLF; a plan prints LF, and the editor applies its own.
		expect(printPlan(parsed(sample))).toBe(sample.replace(/\r\n/g, "\n"));
	});
	test("keeps fields it does not know", () => {
		const plan = parsed(JSON.stringify({ version: 1, title: "t", nodes: [{ id: "n1", kind: "step", text: "x", future: 1 }], edges: [], decisions: [{ q: "why" }] }));
		const again = parsed(printPlan(plan));
		expect(again.decisions).toEqual([{ q: "why" }]);
		expect(again.nodes[0]!.future).toBe(1);
	});
	test("one node or edge a line, so a change is a small diff", () => {
		const before = printPlan(newPlan("t")).split("\n");
		const after = printPlan(setText(newPlan("t"), "n1", "Begin")).split("\n");
		expect(after.length).toBe(before.length);
		expect(before.filter((line, i) => line !== after[i]).length).toBe(1);
	});
	test("says what is wrong instead of failing", () => {
		expect(parsePlan("{ nope").error).toContain("Not valid JSON");
		expect(parsePlan('{"version":2,"nodes":[],"edges":[]}').error).toContain("version 2");
		expect(parsePlan('{"version":1,"nodes":{},"edges":[]}').error).toContain("lists");
		expect(parsePlan('{"version":1,"nodes":[{"id":"a","kind":"odd","text":"x"}],"edges":[]}').error).toContain("unknown kind");
		expect(parsePlan('{"version":1,"nodes":[],"edges":[{"from":"a"}]}').error).toContain('"to"');
	});
	test("the reason and the place it gives are the same, as an editor counts lines and columns", () => {
		const lines = ["{", '  "version": 1,', '  "nodes": [', '    { "id": "n1", "kind": "start", "text": "Dépth; \\"W-02\\"" }', '    { "id": "n2", "kind": "end", "text": "End" }', "  ],", '  "edges": []', "}"];
		for (const eol of ["\n", "\r\n"]) {
			const text = lines.join(eol);
			expect(parsePlan(text)).toEqual({ error: "Not valid JSON: line 5, column 5: A comma or ] is expected here.", at: { line: 5, column: 5 } });
			const odd = text.replace('" }', '" },').replace('"end"', '"stop"');
			expect(parsePlan(odd)).toEqual({ error: 'Node n2 has an unknown kind: "stop".', at: { line: 5, column: 1 } });
			expect(parsePlan(odd.replace('"stop"', '"end"')).error).toBeUndefined();
		}
		// Nothing is written yet, or no place is named: there is none to go to.
		expect([parsePlan("").at, parsePlan('{"version":2,"nodes":[],"edges":[]}').at]).toEqual([undefined, undefined]);
	});
});

describe("editing the chart", () => {
	test("the next step takes over the way out", () => {
		const { plan, select } = addAfter(newPlan("t"), "n1");
		expect(select).toBe("n3");
		expect(flow(plan)).toEqual(["n3>n2", "n1>n3"]);
		expect(codes(plan)).toEqual([]);
	});
	test("adding after an end comes before it", () => {
		const { plan } = addAfter(newPlan("t"), "n2");
		expect(flow(plan)).toEqual(["n1>n3", "n3>n2"]);
	});
	test("a branch makes a step a decision, labels both ways, and runs to the end", () => {
		const step = addAfter(newPlan("t"), "n1").plan;
		const { plan, select } = addBranch(step, "n3")!;
		expect(plan.nodes.find((n) => n.id === "n3")!.kind).toBe("decision");
		expect(flow(plan)).toEqual(["n3>n2:yes", "n1>n3", "n3>n4:no", "n4>n2"]);
		expect(select).toBe("n4");
		expect(codes(plan)).toEqual([]);
	});
	test("more branches get their own labels, and adding after a decision branches", () => {
		const step = addAfter(newPlan("t"), "n1").plan;
		// Made a decision first, and then given its other way: the same as the other way round.
		const asked = addBranch(setKind(step, "n3", "decision"), "n3")!.plan;
		expect(asked.edges).toEqual(addBranch(step, "n3")!.plan.edges);
		// A way that has been named keeps its name, and the one beside it that has none is left to be named.
		const named = { ...setKind(step, "n3", "decision"), edges: [{ from: "n1", to: "n3" }, { from: "n3", to: "n2", label: "above" }, { from: "n3", to: "n2" }] };
		expect(addBranch(named, "n3")!.plan.edges.filter((e) => e.from === "n3").map((e) => e.label)).toEqual(["above", undefined, "yes"]);
		const two = addBranch(step, "n3")!.plan;
		const three = addAfter(two, "n3").plan;
		expect(three.edges.filter((e) => e.from === "n3").map((e) => e.label)).toEqual(["yes", "no", "option 3"]);
	});
	test("a process gets an end for each of its outcomes", () => {
		// The new branch runs to the end that is there, and this one ends by itself.
		const step = addAfter(newPlan("t"), "n1").plan;
		const branched = addBranch(step, "n3")!.plan;
		const own = addEnd(branched, "n4", "Refused")!;
		expect(flow(own.plan)).toEqual(["n3>n2:yes", "n1>n3", "n3>n4:no", "n4>n5"]);
		expect(own.plan.nodes.at(-1)).toEqual({ id: own.select!, kind: "end", text: "Refused" });
		expect(codes(own.plan)).toEqual([]);
		// Where the process goes on, or that end has no other way in, it is one more way out.
		expect(flow(addEnd(step, "n3")!.plan)).toEqual(["n3>n2:yes", "n1>n3", "n3>n4:no"]);
		expect(flow(addEnd(own.plan, "n3")!.plan)).toEqual(["n3>n2:yes", "n1>n3", "n3>n4:no", "n4>n5", "n3>n6:option 3"]);
		expect(codes(addEnd(step, "n3")!.plan)).toEqual([]);
		expect(addEnd(step, "n1")).toBeNull();
		expect(addEnd(step, "n2")).toBeNull();
		// Put on a way, that way ends there, and keeps its words.
		const cut = insertOnEdge(branched, "n3", "n4", "end", "Refused")!.plan;
		expect(flow(cut)).toEqual(["n3>n2:yes", "n1>n3", "n3>n5:no", "n4>n2"]);
	});
	test("a step that nothing comes after can become an end, and no other", () => {
		const branched = addBranch(addAfter(newPlan("t"), "n1").plan, "n3")!.plan;
		expect(["n1", "n2", "n3", "n4"].filter((id) => canEnd(branched, id))).toEqual(["n4"]);
		const ended = toEnd(branched, "n4");
		expect(flow(ended)).toEqual(["n3>n2:yes", "n1>n3", "n3>n4:no"]);
		expect(ended.nodes.find((n) => n.id === "n4")!.kind).toBe("end");
		expect(codes(ended)).toEqual([]);
		expect(toEnd(branched, "n3")).toBe(branched);
		// One that the process goes on from stays a step.
		const two = addAfter(addAfter(newPlan("t"), "n1").plan, "n3").plan;
		expect(["n3", "n4"].filter((id) => canEnd(two, id))).toEqual(["n4"]);
		// The end behind it goes where nothing else leads there: it stood on its own then, and nobody could come to it.
		const last = toEnd(two, "n4");
		expect([flow(last), last.nodes.map((n) => `${n.id} ${n.kind}`), codes(last)]).toEqual([["n1>n3", "n3>n4"], ["n1 start", "n3 step", "n4 end"], []]);
	});
	test("a start, an end or a call cannot branch", () => {
		const plan = addCall(newPlan("t"), "Helper", "n1").plan;
		expect(addBranch(plan, "n1")).toBeNull();
		expect(addBranch(plan, "n2")).toBeNull();
		expect(addBranch(plan, "n3")).toBeNull();
	});
	test("a call keeps what it calls, in the flow or on its own", () => {
		const after = addCall(newPlan("t"), "Helper", "n1").plan;
		expect(after.nodes.at(-1)).toEqual({ id: "n3", kind: "call", text: "Helper", ref: "Helper" });
		expect(flow(after)).toEqual(["n3>n2", "n1>n3"]);
		const alone = addCall(newPlan("t"), "Helper").plan;
		expect(alone.edges).toEqual(newPlan("t").edges);
		expect(codes(alone)).toContain("plan-unreachable");
	});
	test("removing a node joins one way in to one way out", () => {
		const { plan, select } = removeNode(addAfter(newPlan("t"), "n1").plan, "n3");
		expect(flow(plan)).toEqual(["n1>n2"]);
		expect(select).toBe("n1");
	});
	test("removing a decision leaves its branches for you to reconnect", () => {
		const two = addBranch(addAfter(newPlan("t"), "n1").plan, "n3")!.plan;
		const { plan } = removeNode(two, "n3");
		expect(flow(plan)).toEqual(["n4>n2"]);
		expect(codes(plan)).toEqual(["plan-dead-end", "plan-unreachable", "plan-unreachable"]);
	});
	test("connecting labels a decision's new branch, and refuses repeats and loops to itself", () => {
		const two = addBranch(addAfter(newPlan("t"), "n1").plan, "n3")!.plan;
		const linked = connect(two, "n3", "n1");
		expect(linked.edges.at(-1)).toEqual({ from: "n3", to: "n1", label: "option 3" });
		expect(connect(linked, "n3", "n1")).toBe(linked);
		expect(connect(linked, "n3", "n3")).toBe(linked);
	});
	test("an edge can be relabelled, unlabelled and removed", () => {
		const two = addBranch(addAfter(newPlan("t"), "n1").plan, "n3")!.plan;
		expect(setEdgeLabel(two, "n3", "n4", "maybe").edges.find((e) => e.to === "n4")!.label).toBe("maybe");
		expect(setEdgeLabel(two, "n3", "n4", "").edges.find((e) => e.to === "n4")!.label).toBeUndefined();
		expect(flow(removeEdge(two, "n3", "n4"))).not.toContain("n3>n4:no");
	});
	test("a step can turn into a decision and back; other kinds stay", () => {
		const plan = addAfter(newPlan("t"), "n1").plan;
		expect(setDecision(plan, "n3", true).nodes.find((n) => n.id === "n3")!.kind).toBe("decision");
		expect(setDecision(setDecision(plan, "n3", true), "n3", false).nodes.find((n) => n.id === "n3")!.kind).toBe("step");
		expect(setDecision(plan, "n1", true).nodes.find((n) => n.id === "n1")!.kind).toBe("start");
	});
	test("groups are made by name, shared, and go when empty", () => {
		let plan = addAfter(newPlan("t"), "n1").plan;
		plan = setGroup(plan, "n3", "Validation");
		expect(plan.groups).toEqual([{ id: "g1", name: "Validation" }]);
		plan = setGroup(plan, "n1", "validation");
		expect(plan.groups.length).toBe(1);
		expect(plan.nodes.find((n) => n.id === "n1")!.group).toBe("g1");
		plan = setGroup(setGroup(plan, "n3", ""), "n1", "");
		expect(plan.groups).toEqual([]);
	});
	test("new nodes join the group of the node they follow", () => {
		const plan = setGroup(addAfter(newPlan("t"), "n1").plan, "n3", "Validation");
		expect(addAfter(plan, "n3").plan.nodes.at(-1)!.group).toBe("g1");
	});
	test("ids are never reused while the plan holds a higher one", () => {
		const plan = removeNode(addAfter(addAfter(newPlan("t"), "n1").plan, "n3").plan, "n3").plan;
		expect(addAfter(plan, "n1").select).toBe("n5");
	});
});

describe("the check, with no agent", () => {
	const base = (nodes: any[], edges: any[], groups: any[] = []): Plan => ({ version: 1, title: "t", groups, nodes, edges });
	test("a new plan and the sample are clean", () => {
		expect(checkPlan(newPlan("t"))).toEqual([]);
		expect(checkPlan(parsed(sample))).toEqual([]);
	});
	test("finds a missing start and end", () => {
		const list = codes(base([{ id: "a", kind: "step", text: "x" }], []));
		expect(list).toContain("plan-no-start");
		expect(list).toContain("plan-no-end");
	});
	test("finds unreachable nodes and dead ends", () => {
		const plan = base(
			[
				{ id: "s", kind: "start", text: "s" },
				{ id: "a", kind: "step", text: "a" },
				{ id: "b", kind: "step", text: "b" },
				{ id: "e", kind: "end", text: "e" },
			],
			[
				{ from: "s", to: "a" },
				{ from: "b", to: "e" },
			],
		);
		const list = checkPlan(plan);
		expect(list.find((f) => f.code === "plan-dead-end")!.node).toBe("a");
		expect(list.filter((f) => f.code === "plan-unreachable").map((f) => f.node)).toEqual(["b", "e"]);
	});
	test("a loop back is fine", () => {
		const plan = base(
			[
				{ id: "s", kind: "start", text: "s" },
				{ id: "a", kind: "step", text: "a" },
				{ id: "d", kind: "decision", text: "again?" },
				{ id: "e", kind: "end", text: "e" },
			],
			[
				{ from: "s", to: "a" },
				{ from: "a", to: "d" },
				{ from: "d", to: "a", label: "yes" },
				{ from: "d", to: "e", label: "no" },
			],
		);
		expect(checkPlan(plan)).toEqual([]);
	});
	test("finds one-way decisions and unlabelled branches", () => {
		const plan = base(
			[
				{ id: "s", kind: "start", text: "s" },
				{ id: "d", kind: "decision", text: "ok?" },
				{ id: "e", kind: "end", text: "e" },
			],
			[
				{ from: "s", to: "d" },
				{ from: "d", to: "e" },
			],
		);
		expect(codes(plan)).toEqual(["plan-one-way-decision", "plan-unlabelled-branch"]);
	});
	test("finds edges to nothing, duplicate ids, empty words and flows through a start or end", () => {
		const plan = base(
			[
				{ id: "s", kind: "start", text: "s" },
				{ id: "s", kind: "step", text: " " },
				{ id: "e", kind: "end", text: "e" },
			],
			[
				{ from: "s", to: "ghost" },
				{ from: "e", to: "s" },
			],
		);
		const list = codes(plan);
		for (const code of ["plan-duplicate-id", "plan-bad-edge", "plan-empty-text", "plan-end-continues", "plan-start-entered"]) expect(list).toContain(code);
	});
	test("finds calls that name nothing, or something the server does not know", () => {
		const plan = base([{ id: "c", kind: "call", text: "x" }], []);
		expect(codes(plan)).toContain("plan-call-no-ref");
		const named = base([{ id: "c", kind: "call", text: "x", ref: "Gone" }], []);
		expect(checkRefs(named, () => true)).toEqual([]);
		expect(checkRefs(named, () => false)[0]!.code).toBe("plan-unresolved-ref");
	});
});

describe("between the chart and its text", () => {
	const plan = parsed(sample);
	test("every node has its line", () => {
		const lines = nodeLines(sample, plan);
		const all = sample.split("\n");
		for (const n of plan.nodes) expect(all[lines.get(n.id)! - 1]).toContain(`"id": "${n.id}"`);
	});
	test("a group's id is not taken for a node's", () => {
		expect(nodeLines(sample, plan).has("g1")).toBe(false);
	});
	test("the cursor selects the node on its line, and nothing outside the nodes", () => {
		const lines = nodeLines(sample, plan);
		const line = lines.get("n3")!;
		expect(nodeAtLine(sample, plan, line)).toBe("n3");
		expect(nodeAtLine(sample, plan, 1)).toBeNull();
		const edges = sample.split("\n").findIndex((l) => l.includes('"edges"')) + 1;
		expect(nodeAtLine(sample, plan, edges)).toBeNull();
		expect(nodeAtLine(sample, plan, edges + 1)).toBeNull();
	});
	test("reads a node's line in hand-spread JSON too", () => {
		const spread = JSON.stringify(plan, null, 2);
		const line = nodeLines(spread, plan).get("n2")!;
		expect(spread.split("\n")[line - 1]).toContain('"n2"');
		expect(nodeAtLine(spread, plan, line + 1)).toBe("n2");
	});
	test("in a plan on one line each node and arrow is found by its place in it, and nothing at its beginning", () => {
		const line = JSON.stringify(plan);
		const places = plan.nodes.map(({ id }) => nodePlace(line, plan, id)!);
		expect(places.map((place) => place.line)).toEqual(plan.nodes.map(() => 1));
		expect(places.map((place) => nodeAtLine(line, plan, place.line, place.column))).toEqual(plan.nodes.map(({ id }) => id));
		expect([nodeAtLine(line, plan, 1, 1), nodeAtLine(line, plan, 1, line.length + 1)]).toEqual([null, null]);
		expect(plan.edges.map(({ from, to }) => edgeAtLine(line, 1, line.indexOf(`{"from":"${from}","to":"${to}"`) + 2))).toEqual(plan.edges.map(({ from, to }) => ({ from, to })));
		// Two in one line of several, and one that begins there and ends further down.
		const two = '{ "version": 1, "title": "L", "nodes": [\n{ "id": "a", "kind": "start", "text": "A" }, { "id": "b", "kind": "step",\n"text": "B" }, { "id": "c", "kind": "end", "text": "C" }\n], "edges": [] }';
		const of = parsed(two);
		expect([nodeAtLine(two, of, 2, 1), nodeAtLine(two, of, 2, 3), nodeAtLine(two, of, 2, 50), nodeAtLine(two, of, 3, 5), nodeAtLine(two, of, 3, 20)]).toEqual(["a", "a", "b", "b", "c"]);
		// Alone in its line, it is chosen from anywhere in it.
		const third = nodePlace(sample, plan, "n3")!;
		expect([third.column, nodeAtLine(sample, plan, third.line, 1), nodeAtLine(sample, plan, third.line, 500)]).toEqual([1, "n3", "n3"]);
		// The end of a line as Windows writes it is no more of the line than any other.
		const windows = sample.replaceAll("\n", "\r\n");
		expect([nodeAtLine(windows, plan, third.line, 1), nodeAtLine(windows, plan, third.line, 500)]).toEqual(["n3", "n3"]);
		expect([nodePlace(line, plan, "n99"), nodePlace(line, plan, null)]).toEqual([null, null]);
	});
	test("a finding points at its node or edge", () => {
		expect(findingLine(sample, plan, { severity: "warning", code: "x", message: "", node: "n4" })).toBe(nodeLines(sample, plan).get("n4")!);
		const edge = plan.edges[0]!;
		const line = findingLine(sample, plan, { severity: "warning", code: "x", message: "", edge: { from: edge.from, to: edge.to } });
		expect(sample.split("\n")[line - 1]).toContain(`"from": "${edge.from}"`);
		expect(findingLine(sample, plan, { severity: "warning", code: "x", message: "" })).toBe(1);
	});
});

describe("direct canvas authoring primitives", () => {
	test("insertOnEdge splits an edge, preserves its branch label, and inherits shared stage group", () => {
		let p = newPlan("Test");
		p = addAfter(p, "n1", "decision", "Ready?").plan; // n3
		p = setGroup(p, "n3", "Checks");
		p = setGroup(p, "n2", "Checks");
		p = setEdgeLabel(p, "n3", "n2", "yes");
		const inserted = insertOnEdge(p, "n3", "n2", "step", "Log ready")!;
		expect(inserted).not.toBeNull();
		const created = inserted.plan.nodes.find((n) => n.id === inserted.select)!;
		expect(created.text).toBe("Log ready");
		expect(created.group).toBe("g1");
		expect(inserted.plan.edges).toContainEqual({ from: "n3", to: created.id, label: "yes" });
		expect(inserted.plan.edges).toContainEqual({ from: created.id, to: "n2" });
		expect(inserted.plan.edges.some((e) => e.from === "n3" && e.to === "n2")).toBe(false);
	});

	test("setKind converts between step, decision, and call cleanly", () => {
		let p = addAfter(newPlan("Test"), "n1", "step", "LoadRules").plan;
		p = setKind(p, "n3", "call");
		expect(p.nodes.find((n) => n.id === "n3")).toMatchObject({ kind: "call", ref: "LoadRules" });
		p = setKind(p, "n3", "decision");
		expect(p.nodes.find((n) => n.id === "n3")?.kind).toBe("decision");
		expect(p.nodes.find((n) => n.id === "n3")?.ref).toBeUndefined();
	});

	test("duplicateNode copies text, kind, notes, and group right after source", () => {
		let p = addAfter(newPlan("Test"), "n1", "step", "Validate").plan;
		p = setGroup(p, "n3", "Intake");
		p = { ...p, nodes: p.nodes.map((n) => (n.id === "n3" ? { ...n, notes: "Check null" } : n)) };
		const dup = duplicateNode(p, "n3")!;
		expect(dup).not.toBeNull();
		const copy = dup.plan.nodes.find((n) => n.id === dup.select)!;
		expect(copy).toMatchObject({ kind: "step", text: "Validate", group: "g1", notes: "Check null" });
		expect(dup.plan.edges).toContainEqual({ from: "n3", to: copy.id });
		expect(duplicateNode(p, "n1")).toBeNull(); // start cannot be duplicated
	});

	test("reverseEdge flips direction unless opposite edge already exists", () => {
		const p = newPlan("Test");
		const flipped = reverseEdge(p, "n1", "n2");
		expect(flipped.edges).toEqual([{ from: "n2", to: "n1" }]);
		const both = connect(p, "n2", "n1");
		expect(reverseEdge(both, "n1", "n2").edges).toEqual(both.edges);
	});

	test("renameGroup renames in place, merges on collision, and ungroups when blank", () => {
		let p = addAfter(newPlan("Test"), "n1", "step", "A").plan;
		p = addAfter(p, "n3", "step", "B").plan;
		p = setGroup(p, "n3", "Stage 1");
		p = setGroup(p, "n4", "Stage 2");
		p = renameGroup(p, "g1", "Validation");
		expect(p.groups.find((g) => g.id === "g1")?.name).toBe("Validation");
		p = renameGroup(p, "g2", "validation");
		expect(p.groups.length).toBe(1);
		expect(p.nodes.find((n) => n.id === "n4")?.group).toBe("g1");
		p = renameGroup(p, "g1", "  ");
		expect(p.groups).toEqual([]);
		expect(p.nodes.find((n) => n.id === "n3")?.group).toBeUndefined();
	});

	test("setEdgeRoute stores sparse rounded offsets on one line, prunes zeroes, and clears on reset/reverse/split", () => {
		let p = newPlan("Test");
		p = setEdgeRoute(p, "n1", "n2", { "1h": -23.7, "2v": 1 });
		expect(p.edges[0]?.route).toEqual({ "1h": -24 });
		const printed = printPlan(p);
		expect(printed).toContain(`{ "from": "n1", "to": "n2", "route": {"1h":-24} }`);
		expect(parsePlan(printed).plan?.edges[0]?.route).toEqual({ "1h": -24 });

		// Reversing or inserting a step on the wire clears stale route offsets.
		expect(reverseEdge(p, "n1", "n2").edges[0]?.route).toBeUndefined();
		expect(insertOnEdge(p, "n1", "n2")?.plan.edges[0]?.route).toBeUndefined();

		// Resetting removes the route property completely so diffs stay minimal.
		const reset = setEdgeRoute(p, "n1", "n2", null);
		expect(reset.edges[0]?.route).toBeUndefined();
		expect(printPlan(reset)).toContain(`{ "from": "n1", "to": "n2" }`);
	});

	test("setNodeOffset, setGroupOffset, hasManualLayout, and resetPlanLayout store minimal offsets and cleanly restore auto-layout", () => {
		let p = addAfter(newPlan("Test"), "n1", "step", "Work").plan;
		p = setGroup(p, "n3", "Phase 1");
		expect(hasManualLayout(p, "DOWN")).toBe(false);

		p = setNodeOffset(p, "n3", { x: 24.4, y: -35.8 });
		p = setGroupOffset(p, "g1", { x: 0, y: -120 });
		p = setEdgeRoute(p, "n1", "n3", { "0v": 16 });
		expect(hasManualLayout(p, "DOWN")).toBe(true);
		expect(p.nodes.find((n) => n.id === "n3")?.offset).toEqual({ x: 24, y: -36 });
		expect(p.groups.find((g) => g.id === "g1")?.offset).toEqual({ x: 0, y: -120 });
		const printed = printPlan(p);
		expect(printed).toContain(`"offset": {"x":24,"y":-36}`);
		expect(parsePlan(printed).plan?.groups[0]?.offset).toEqual({ x: 0, y: -120 });

		// Small near-zero offsets are stripped automatically.
		expect(setNodeOffset(p, "n3", { x: 1, y: -1 }).nodes.find((n) => n.id === "n3")?.offset).toBeUndefined();

		// resetPlanLayout clears every node, group, and edge offset in one step.
		const clean = resetPlanLayout(p);
		expect(hasManualLayout(clean, "DOWN")).toBe(false);
		expect(clean.nodes.every((n) => n.offset === undefined)).toBe(true);
		expect(clean.groups.every((g) => g.offset === undefined)).toBe(true);
		expect(clean.edges.every((e) => e.route === undefined)).toBe(true);
	});

	test("business test cases can be added, edited, round-tripped, preserved on node delete, and removed", () => {
		let p = parsed(sample);
		p = addPlanTest(p, {
			title: "Rush sample on a holiday",
			node: "n4",
			journey: 2,
			given: "Friday 4pm",
			expect: "Moves to Monday",
			notes: "Sample S-1001, lab calendar holiday Mon",
		});
		expect(planTestsOf(p)).toEqual([
			{
				id: "t1",
				title: "Rush sample on a holiday",
				node: "n4",
				journey: 2,
				given: "Friday 4pm",
				expect: "Moves to Monday",
				notes: "Sample S-1001, lab calendar holiday Mon",
			},
		]);

		// Round-trips cleanly through printPlan / parsePlan.
		const reprinted = printPlan(p);
		expect(reprinted).toContain('"tests": [');
		expect(reprinted).toContain('"journey": 2');
		expect(reprinted).toContain('"notes": "Sample S-1001, lab calendar holiday Mon"');
		expect(planTestsOf(parsed(reprinted))).toEqual(planTestsOf(p));

		// Update fields cleanly, including clearing linked journey via null and updating notes.
		p = updatePlanTest(p, "t1", { expect: "Moves to next working day", journey: null, notes: "Updated sample data" });
		expect(planTestsOf(p)[0]).toEqual({
			id: "t1",
			title: "Rush sample on a holiday",
			node: "n4",
			given: "Friday 4pm",
			expect: "Moves to next working day",
			notes: "Updated sample data",
		});

		// Removing the linked node detaches the node id rather than silently losing the analyst's test case.
		const afterDel = removeNode(p, "n4").plan;
		expect(planTestsOf(afterDel)).toEqual([
			{
				id: "t1",
				title: "Rush sample on a holiday",
				given: "Friday 4pm",
				expect: "Moves to next working day",
				notes: "Updated sample data",
			},
		]);

		// Removing the last test case removes the empty tests key cleanly.
		const cleared = removePlanTest(afterDel, "t1");
		expect(planTestsOf(cleared)).toEqual([]);
		expect(printPlan(cleared)).not.toContain('"tests"');
	});
});
