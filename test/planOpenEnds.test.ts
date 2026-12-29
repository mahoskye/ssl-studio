// A new way out of a question ends open until it is led on, and asks for its word until it has one (ADR 0123).
import { describe, expect, test } from "bun:test";
import { addBranch, addEnd, asksForWord, checkPlan, connect, meetsAgain, setEdgeLabel, type NodeKind, type Plan } from "../src/view/plan/model";

const KINDS: Record<string, NodeKind> = { "?": "decision", "(": "start", ")": "end", "!": "call" };
/** `(s q? w done)` are the steps, by the sign that their shape has here, and `s>q q>w` the ways between them. */
function plan(steps: string, ways: string): Plan {
	return {
		version: 1,
		title: "Gauges",
		groups: [],
		nodes: steps.split(" ").map((step) => {
			const id = step.replace(/[?()!]/g, "");
			return { id, kind: KINDS[step.replace(id, "")] ?? "step", text: id };
		}),
		edges: ways.split(" ").map((way) => {
			const [from, to, label] = way.split(/[>:]/);
			return { from: from!, to: to!, ...(label ? { label } : {}) };
		}),
	};
}
const open = (p: Plan) => checkPlan(p).filter((f) => f.code === "plan-dead-end").map((f) => f.node);

/** Two ends: the first one is for a gauge that nobody knows. */
const gauges = plan("(s known? unknown) read dry? take write done)", "s>known known>unknown:no known>read:yes read>dry dry>take:no take>write write>done");

describe("a new way out of a question", () => {
	test("A new branch leads to no end by itself, and is found open until it goes on", () => {
		const { plan: after, select } = addBranch(gauges, "dry")!;
		expect(after.edges.filter((e) => e.from === select)).toEqual([]);
		expect(after.edges.filter((e) => e.to === "unknown")).toHaveLength(1);
		expect(open(after)).toEqual([select!]);
		expect(open(connect(after, select!, "write"))).toEqual([]);
		// An end that is asked for is one.
		expect(open(addEnd(gauges, "dry")!.plan)).toEqual([]);
	});

	test("An open step is offered the place where the question's other ways meet again", () => {
		// Drawn beside the way that is there, which only ends: at its end, which no way goes straight to.
		const { plan: after, select } = addBranch(gauges, "dry")!;
		expect(meetsAgain(after, select!)).toBe("done");
		// Two ways that come together already show the place, also to a step further on.
		const joined = plan("(s dry? take mark write done) lost) new more", "s>dry dry>take dry>mark take>write mark>write write>done dry>new new>more");
		expect(meetsAgain(joined, "more")).toBe("write");
		expect(meetsAgain(joined, "new")).toBeNull();
		// Also to one that calls a script.
		expect(meetsAgain(plan("(s dry? take mark write done) new!", "s>dry dry>take dry>mark take>write mark>write write>done dry>new"), "new")).toBe("write");
		// A way that goes back to the head of a loop is met there.
		expect(meetsAgain(plan("(s more? read clear? note done) new", "s>more more>read read>clear clear>note note>more more>done clear>new"), "new")).toBe("more");
	});

	test("A step that some paths go past on their way to an end is not offered", () => {
		// Every bad line comes to `report`, and a good one never does: it is written.
		const lines = plan("(s known? date? dry? write written) report refused) new", "s>known known>report:no known>date:yes date>report:no date>dry:yes dry>write:no dry>report:yes write>written report>refused known>new");
		expect(meetsAgain(lines, "new")).toBeNull();
		// Where the good line is reported too, all of them meet there.
		expect(meetsAgain({ ...lines, edges: lines.edges.map((e) => (e.to === "written" ? { ...e, to: "report" } : e)) }, "new")).toBe("report");
		// A loop inside the other way that comes round to its own head is no second path.
		expect(meetsAgain(plan("(s dry? read clear? wait done) new", "s>dry dry>read read>clear clear>wait:no wait>clear clear>done:yes dry>new"), "new")).toBe("done");
	});

	test("Nothing is offered where the other ways do not tell", () => {
		// All ways come to the open step itself: the place they meet at lies behind it, and not before it.
		expect(meetsAgain(plan("(s dry? read thin? walk wait mark new", "s>dry dry>mark dry>read read>thin thin>mark thin>walk walk>wait wait>mark mark>new"), "new")).toBeNull();
		// The other way ends straight away, in an outcome of its own.
		expect(meetsAgain(plan("(s known? unknown) dry? done) new", "s>dry dry>unknown dry>new known>done"), "new")).toBeNull();
		// No question before it, and a step that is not open.
		expect(meetsAgain(plan("(s read done)", "s>read"), "read")).toBeNull();
		expect(meetsAgain(gauges, "take")).toBeNull();
		// The only end of the chart is where all ways end.
		expect(meetsAgain(plan("(s dry? done) new", "s>dry dry>done dry>new"), "new")).toBe("done");
	});
});

describe("the word of a way out", () => {
	test("A way out of a question asks for its word while it has none or only a number", () => {
		const asks = (label: string) => asksForWord(setEdgeLabel(gauges, "dry", "take", label), { from: "dry", to: "take" });
		expect(["", "option 3", "option 12"].map(asks)).toEqual([true, true, true]);
		expect(["no", "option 3 of the list", "options"].map(asks)).toEqual([false, false, false]);
		expect(asksForWord(gauges, { from: "take", to: "write" })).toBe(false);
		expect(asksForWord(gauges, { from: "dry", to: "nowhere" })).toBe(false);
		// The third way out is given a number, and asks.
		const third = addBranch(addBranch(gauges, "dry")!.plan, "dry")!;
		expect(asksForWord(third.plan, { from: "dry", to: third.select! })).toBe(true);
	});
});
