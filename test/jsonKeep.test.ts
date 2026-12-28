import { describe, expect, test } from "bun:test";
import { keepJson } from "../src/shared/jsonKeep";
import { addAfter, parsePlan, printPlan, removeNode, setEdgeLabel, setText, type Plan } from "../src/view/plan/model";

const PLAN: Plan = {
	version: 1,
	title: "Level readings",
	goal: "Take in a day of readings",
	ticket: "GW-12",
	targets: ["Level.Intake", "Level.Check"],
	groups: [{ id: "g1", name: "Intake" }],
	nodes: [
		{ id: "n1", kind: "start", text: "File arrives", group: "g1" },
		{ id: "n2", kind: "decision", text: "Station known?", group: "g1", offset: { x: 12, y: 0 } },
		{ id: "n3", kind: "step", text: "Store the level", ref: "Level.Intake", docs: ["docs/a.md"] },
		{ id: "n4", kind: "end", text: "Done" },
	],
	edges: [
		{ from: "n1", to: "n2" },
		{ from: "n2", to: "n3", label: "yes" },
		{ from: "n2", to: "n4", label: "no" },
		{ from: "n3", to: "n4" },
	],
} as Plan;

/** As other programs write it: a row a line without the inner space, each value on its line, no space at all, tabs. */
const python = (v: unknown): string => (Array.isArray(v) ? `[${v.map(python).join(", ")}]` : v && typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `"${k}": ${python(x)}`).join(", ")}}` : JSON.stringify(v));
const HAND = `{\n  "version": 1,\n  "title": "Level readings",\n  "goal": "Take in a day of readings",\n  "ticket": "GW-12",\n  "targets": ["Level.Intake", "Level.Check"],\n  "groups": [\n    ${PLAN.groups.map(python).join(",\n    ")}\n  ],\n  "nodes": [\n    ${PLAN.nodes.map(python).join(",\n    ")}\n  ],\n  "edges": [\n    ${PLAN.edges.map(python).join(",\n    ")}\n  ]\n}\n`;
const SHAPES: Record<string, string> = {
	"rows without the inner space": HAND,
	"each value on its line": `${JSON.stringify(PLAN, null, 2)}\n`,
	"with tabs": JSON.stringify(PLAN, null, "\t"),
	"on one line": JSON.stringify(PLAN),
	"on one line with spaces": python(PLAN),
};
const linesChanged = (a: string, b: string) => {
	const left = b.split("\n");
	return a.split("\n").filter((line) => {
		const i = left.indexOf(line);
		if (i >= 0) left.splice(i, 1);
		return i < 0;
	}).length;
};

describe("a chart's text keeps the spacing it has", () => {
	test("new words for one step change that step's line alone, whoever wrote the file", () => {
		const next = setText(PLAN, "n3", "Store the level in cm");
		for (const [shape, text] of Object.entries(SHAPES)) {
			const out = printPlan(next, text);
			expect([shape, parsePlan(out).plan]).toEqual([shape, next]);
			expect([shape, linesChanged(text, out)]).toEqual([shape, 1]);
			expect([shape, out.replace("Store the level in cm", "Store the level")]).toEqual([shape, text]);
		}
		// Also a step that is spaced as no other is.
		const odd = HAND.replace(`{"id": "n3", "kind": "step", `, `{"id":"n3",   "kind" :"step",\n        `);
		expect(odd).not.toBe(HAND);
		expect(printPlan(next, odd)).toBe(odd.replace("Store the level", "Store the level in cm"));
	});

	test("a new step is written as its neighbours are, and no other step's line changes", () => {
		const added = addAfter(PLAN, "n3", "step", "Tell the office").plan;
		const out = printPlan(added, HAND);
		expect(parsePlan(out).plan).toEqual(added);
		expect(out).toContain(`\n    {"id": "n5", "kind": "step", "text": "Tell the office"`);
		// The way out of n3 leads elsewhere now, and the row before the new last one gets its comma.
		expect(linesChanged(HAND, out)).toBeLessThanOrEqual(3);
		const each = SHAPES["each value on its line"]!;
		const wide = printPlan(added, each);
		expect(parsePlan(wide).plan).toEqual(added);
		expect(wide).toContain(`\n    {\n      "id": "n5",\n      "kind": "step",\n      "text": "Tell the office"`);
		expect(linesChanged(each, wide)).toBeLessThanOrEqual(3);
	});

	test("a step taken away takes its own lines, and a property that goes leaves the others", () => {
		const less = removeNode(PLAN, "n3").plan;
		const out = printPlan(less, HAND);
		expect(parsePlan(out).plan).toEqual(less);
		expect(out).toContain(`{"id": "n2", "kind": "decision", "text": "Station known?", "group": "g1", "offset": {"x": 12, "y": 0}}`);
		const plain = { ...PLAN, nodes: PLAN.nodes.map(({ offset: _gone, ...n }) => n) } as Plan;
		expect(printPlan(plain, HAND)).toBe(HAND.replace(`, "offset": {"x": 12, "y": 0}`, ""));
		const labelled = setEdgeLabel(PLAN, "n3", "n4", "then");
		expect(printPlan(labelled, HAND)).toBe(HAND.replace(`{"from": "n3", "to": "n4"}`, `{"from": "n3", "to": "n4", "label": "then"}`));
	});

	test("the app's own spacing comes out as it always did, after any run of changes", () => {
		let seed = 7;
		const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		let plan = PLAN;
		let text = printPlan(plan);
		for (let i = 0; i < 400; i++) {
			const node = plan.nodes[pick(plan.nodes.length)]!;
			const edge = plan.edges[pick(plan.edges.length)];
			const what = pick(6);
			if (what === 0) plan = setText(plan, node.id, `Step ${i}, "said" {so}, [then]`);
			else if (what === 1 && node.kind !== "end") plan = addAfter(plan, node.id, "step", `New ${i}`).plan;
			else if (what === 2 && plan.nodes.length > 5 && node.kind !== "start" && node.kind !== "end") plan = removeNode(plan, node.id).plan;
			else if (what === 3 && edge) plan = setEdgeLabel(plan, edge.from, edge.to, pick(2) ? `way ${i}` : "");
			else if (what === 4) plan = { ...plan, nodes: plan.nodes.map((n) => (n === node ? ({ ...n, ...(pick(2) ? { offset: { x: i, y: -i } } : { docs: ["a.md", `b${i}.md`] }) } as typeof n) : n)) };
			else plan = { ...plan, targets: pick(2) ? [`T${i}.A`] : [`T${i}.A`, "B.C"], ...(pick(2) ? { ticket: `GW-${i}` } : {}) } as Plan;
			text = printPlan(plan, text);
			expect(text).toBe(printPlan(plan));
		}
	});

	test("what cannot be kept is written whole, and never says something else", () => {
		const printed = printPlan(PLAN);
		expect(keepJson("not json", printed)).toBe(printed);
		expect(keepJson("", printed)).toBe(printed);
		expect(keepJson(`{"version": 1, "version": 1}`, printed)).toBe(printed);
		expect(keepJson("[]", printed)).toBe(printed);
		expect(JSON.parse(keepJson(`{ }`, printed))).toEqual(JSON.parse(printed));
		// A line's end of Windows and a file without its last line break stay as they are for the rest.
		const out = keepJson(HAND.trimEnd(), printPlan(setText(PLAN, "n4", "Ready")));
		expect(out).toBe(HAND.trimEnd().replace(`"text": "Done"`, `"text": "Ready"`));
	});
});
