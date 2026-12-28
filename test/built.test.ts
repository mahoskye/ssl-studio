import { describe, expect, test } from "bun:test";
import { planHash, testsHash, unaccounted, specPrompt, type SpecUnit } from "../src/view/plan/assist";
import { assembleScript, newRun, nextUnit, nodeStatuses, procedureBodySpan, procedureSpans, procedureText, reviewPrompt, scriptEntrySpan, unbuiltNodes, unitPrompt, type BuildRun, type BuildUnit, type Edge } from "../src/view/plan/build";
import { anyChanges, builtOf, changesSince, changeText, chartChanges, classifyUnits, driftFindings, driftOf, journeyBreakdown, journeyDraft, journeyOptionLabel, nodeCodeDetails, nodePrint, nodePrints, nodeTestContext, pathLine, pathsForNode, pathsMissing, planPaths, recordBuilt, recordTests, revisionText, settleBuilt, settledNodes, targetedTestsPrompt, testsPrompt, unitsOfNode, type Reading } from "../src/view/plan/built";
import { checkPlan, parsePlan, printPlan, setText, type Plan } from "../src/view/plan/model";

const plan = (): Plan => ({
	version: 1,
	title: "Release a sample",
	targets: ["Sample/Release.ssl"],
	groups: [],
	nodes: [
		{ id: "n1", kind: "start", text: "A sample id arrives" },
		{ id: "n2", kind: "call", text: "Check the id", ref: "Regions.IsUsableId" },
		{ id: "n3", kind: "decision", text: "Usable?" },
		{ id: "n4", kind: "step", text: "Mark released" },
		{ id: "n5", kind: "step", text: "Tell the lab" },
		{ id: "n6", kind: "end", text: "Return" },
	],
	edges: [
		{ from: "n1", to: "n2" },
		{ from: "n2", to: "n3" },
		{ from: "n3", to: "n4", label: "yes" },
		{ from: "n3", to: "n6", label: "no" },
		{ from: "n4", to: "n5" },
		{ from: "n5", to: "n6" },
	],
});
const specUnits = (): SpecUnit[] => [
	{ name: "Mark", script: "Sample/Release.ssl", parameters: ["sId"], nodes: ["n4"], calls: [] },
	{ name: "Notify", script: "Sample/Other.ssl", parameters: ["sId"], nodes: ["n5"], calls: [] },
	{ name: "Release", script: "Sample/Release.ssl", parameters: ["sId"], nodes: ["n1", "n2", "n3", "n6"], calls: ["Mark", "Notify", "Regions.IsUsableId", "Len"] },
];
const asUnits = (list = specUnits()): BuildUnit[] => list.map((u) => ({ ...u, status: "passed", attempts: 1, code: `:PROCEDURE ${u.name};\n:ENDPROC;` }));
const built = () => recordBuilt(plan(), asUnits(), specUnits());
const runOf = (p: Plan, units = specUnits(), map: { node: string; becomes: string }[] = []): BuildRun => newRun({ hash: planHash(p), model: "m", prints: nodePrints(p) }, units, map);

/** Calls as the server gives them: what the code says, and behind an arrow the file and the procedure that it goes to. */
const callsOf = (from: string, ...calls: string[]): Edge[] =>
	calls.map((call) => {
		const [target, script, procedure] = call.split(/ -> |#/) as [string, string?, string?];
		return { from, target, resolved: true, ...(script ? { to: { script, ...(procedure ? { procedure } : {}) } } : {}) };
	});

describe("recording a build", () => {
	test("links each node to the procedure that carries it", () => {
		const p = built();
		expect(unitsOfNode(p, "n4").map((u) => u.name)).toEqual(["Mark"]);
		expect(unitsOfNode(p, "n2").map((u) => [u.name, u.script])).toEqual([["Release", "Sample/Release.ssl"]]);
		expect(unitsOfNode(p, "nope")).toEqual([]);
	});
	test("keeps calls between units only: a built-in is not the chart's business, and call nodes are read live", () => {
		expect(builtOf(built())!.units.find((u) => u.name === "Release")!.calls).toEqual(["Mark", "Notify"]);
	});
	test("a procedure that calls itself has no call to itself in its record, and one of its name in another script is another one", () => {
		const own = ["Mark", "Release.Mark", "Sample.Release.Mark"];
		const units = specUnits().map((u) => (u.name === "Mark" ? { ...u, calls: [...own, "Notify", "Audit.Marks.Mark"] } : u));
		const [mark] = builtOf(recordBuilt(plan(), asUnits(units), units, undefined, callsOf("Mark", "Mark -> Sample/Release.ssl#Mark")))!.units;
		expect([mark!.calls, mark!.also]).toEqual([["Notify", "Audit.Marks.Mark"], undefined]);
		// The plan doc need not say it.
		expect(builtOf(recordBuilt(plan(), asUnits(), specUnits(), undefined, callsOf("Mark", "Mark -> Sample/Release.ssl#Mark")))!.units[0]).toMatchObject({ name: "Mark", calls: [] });
		expect(builtOf(recordBuilt(plan(), asUnits(), specUnits(), undefined, callsOf("Mark", "Mark -> Sample/Release.ssl#Mark")))!.units[0]).not.toHaveProperty("also");
	});
	test("does not make the spec stale, and survives the plan's text", () => {
		expect(planHash(built())).toBe(planHash(plan()));
		const again = parsePlan(printPlan(built())).plan!;
		expect(builtOf(again)).toEqual(builtOf(built()));
		expect(checkPlan(again).filter((f) => f.severity === "error")).toEqual([]);
	});
	test("prints a unit a line, so a rebuild shows as a small diff", () => {
		const text = printPlan(recordTests(built(), "T.ssl"));
		expect(text).toContain('      { "name": "Mark", "script": "Sample/Release.ssl", "parameters": ["sId"], "nodes": ["n4"], "calls": [] },\n');
		expect(text).toContain('      "n4": "');
		expect(text).toContain('"tests": {');
		expect(printPlan(parsePlan(text).plan!)).toBe(text);
		expect(parsePlan(printPlan({ ...plan(), built: "oops" })).plan!.built).toBe("oops");
	});
	test("one script at a time, and a node goes to whichever unit built it last", () => {
		const first = recordBuilt(plan(), asUnits(specUnits().slice(0, 1)), specUnits());
		expect(builtOf(first)!.units.map((u) => u.name)).toEqual(["Mark"]);
		const moved = recordBuilt(first, asUnits([{ name: "Other", script: "A.ssl", nodes: ["n4"] }]), specUnits());
		expect(unitsOfNode(moved, "n4").map((u) => u.name)).toEqual(["Other"]);
	});
	test("a plan with nothing readable under built has nothing built", () => {
		expect(builtOf(plan())).toBeNull();
		expect(builtOf({ ...plan(), built: "oops" })).toBeNull();
		expect(builtOf({ ...plan(), built: { units: [{ nope: 1 }], nodes: {} } })).toBeNull();
		expect(changesSince(plan())).toEqual({ changed: [], added: [], removed: [] });
	});
	test("settling covers what the spec only described, and forgets removed nodes", () => {
		const p = built();
		const removed = { ...p, nodes: p.nodes.filter((n) => n.id !== "n5"), edges: p.edges.filter((e) => e.from !== "n5" && e.to !== "n5") };
		const settled = settleBuilt(removed, runOf(removed, [], [{ node: "n1", becomes: "parameters" }]));
		expect(builtOf(settled)!.nodes.n5).toBeUndefined();
		expect(builtOf(settled)!.units.find((u) => u.name === "Notify")!.nodes).toEqual([]);
		expect(builtOf(settled)!.nodes.n1).toBe(nodePrint(removed, "n1"));
	});
});

describe("what changed on the chart", () => {
	test("nothing, straight after a build", () => {
		expect(anyChanges(changesSince(built()))).toBe(false);
	});
	test("words, notes and a way out each count; a group or an answer does not", () => {
		const p = built();
		expect(changesSince(setText(p, "n4", "Mark it")).changed).toEqual(["n4"]);
		expect(changesSince({ ...p, nodes: p.nodes.map((n) => (n.id === "n5" ? { ...n, notes: "by email" } : n)) }).changed).toEqual(["n5"]);
		expect(changesSince({ ...p, edges: p.edges.map((e) => (e.from === "n4" ? { ...e, to: "n6" } : e)) }).changed).toEqual(["n4"]);
		expect(changesSince({ ...p, decisions: [{ question: "How?", node: "n5" }] }).changed).toEqual([]);
		expect(changesSince({ ...p, decisions: [{ question: "How?", node: "n5", answer: "Leave it" }] }).changed).toEqual([]);
		expect(changesSince({ ...p, nodes: p.nodes.map((n) => (n.id === "n5" ? { ...n, group: "g1" } : n)) }).changed).toEqual([]);
	});
	test("a new node and a removed one", () => {
		const p = built();
		const c = changesSince({ ...p, nodes: [...p.nodes.filter((n) => n.id !== "n5"), { id: "n7", kind: "step", text: "Log it" }] });
		expect(c.added).toEqual(["n7"]);
		expect(c.removed).toEqual(["n5"]);
	});
	test("a run of this very chart is not a change, while it is still being reviewed", () => {
		const first = recordBuilt(plan(), asUnits(specUnits().slice(0, 1)), specUnits());
		expect(anyChanges(changesSince(first))).toBe(true);
		expect(anyChanges(chartChanges(first, runOf(first)))).toBe(false);
		const later = setText(first, "n4", "Mark it");
		expect(chartChanges(later, runOf(first)).changed).toEqual(["n4"]);
	});
	test("untouched built nodes need not be said again in a spec", () => {
		const p = setText(built(), "n4", "Mark it");
		expect(unaccounted(p, [], [], settledNodes(p)).map((n) => n.id)).toEqual(["n4"]);
		expect(unaccounted(p, [], [{ node: "n4", becomes: "the update" }], settledNodes(p))).toEqual([]);
	});
});

describe("only what changed is rebuilt", () => {
	const statuses = (run: BuildRun) => Object.fromEntries(run.units.map((u) => [u.name, u.change ? "change" : u.status]));
	test("a changed node's unit is an edit, the others are kept, listed in the spec or not", () => {
		const p = setText(built(), "n4", "Mark it, in a transaction");
		const run = runOf(p, [specUnits()[0]!]);
		classifyUnits(run, p);
		expect(statuses(run)).toEqual({ Mark: "change", Notify: "kept", Release: "kept" });
		expect(nextUnit(run)!.name).toBe("Mark");
	});
	test("a unit the agent lists needlessly is kept: SSL Studio decides, not the agent", () => {
		const p = setText(built(), "n4", "Mark it");
		const run = runOf(p);
		classifyUnits(run, p);
		expect(statuses(run)).toEqual({ Mark: "change", Notify: "kept", Release: "kept" });
	});
	test("a new unit is new; a touched unit the spec leaves out is left alone, as the prompt promises", () => {
		const b = built();
		const p: Plan = { ...b, nodes: [...b.nodes, { id: "n7", kind: "step", text: "Log it" }], edges: [...b.edges.filter((e) => e.from !== "n5"), { from: "n5", to: "n7" }, { from: "n7", to: "n6" }] };
		const run = runOf(p, [{ name: "LogIt", script: "Sample/Release.ssl", nodes: ["n7"] }]);
		classifyUnits(run, p);
		expect(statuses(run)).toEqual({ LogIt: "pending", Mark: "kept", Notify: "kept", Release: "kept" });
	});
	test("a new parameter or a new call needs an edit too", () => {
		const b = built();
		for (const unit of [{ ...specUnits()[0]!, parameters: ["sId", "nMore"] }, { ...specUnits()[0]!, calls: ["Notify"] }]) {
			const run = runOf(b, [unit]);
			classifyUnits(run, b);
			expect(statuses(run).Mark).toBe("change");
		}
	});
	test("a procedure that calls the code of another one's step is kept, and changed only for code it did not call", () => {
		const [mean, weekly] = ["Rain.Days.Mean", "Rain.Weeks.Mean"];
		const step = (id: string, text: string, ref?: string) => ({ id, kind: "step" as const, text, ...(ref ? { ref } : {}) });
		const chart: Plan = { ...plan(), nodes: [step("s1", "Add up the rain"), step("s2", "Report the mean", mean)], edges: [{ from: "s1", to: "s2" }] };
		const units = (sums: string[], reports: string[]): SpecUnit[] => [{ name: "SumUp", script: "src/Snow/Report.ssl", nodes: ["s1"], calls: sums }, { name: "Report", script: "src/Snow/Report.ssl", nodes: ["s2"], calls: reports }];
		/** What becomes of both when a third procedure is asked for: `was` and `code` are from the build, `now` is what the new spec says the first one calls. */
		const sorted = (was: string[], code: string[], now: string[], added: SpecUnit[] = []) => {
			const first = units(was, [mean]);
			const done = recordBuilt(chart, asUnits(first), first, undefined, callsOf("SumUp", ...code));
			const next: Plan = { ...done, nodes: [...done.nodes, step("s3", "Send the weekly mean", weekly)] };
			const run = runOf(next, [...units(now, [mean]), { name: "Send", script: "src/Snow/Report.ssl", nodes: ["s3"], calls: [weekly] }, ...added]);
			classifyUnits(run, next);
			return [statuses(run), builtOf(done)!.units.map((u) => u.also)];
		};
		const kept = { SumUp: "kept", Report: "kept", Send: "pending" };
		expect(sorted([mean, "Len"], [], [mean, "Len"])).toEqual([kept, [[mean], undefined]]);
		// It is in the code though the spec did not say so, once as a procedure of the script that is meant.
		expect(sorted([], [mean], [mean])).toEqual([kept, [[mean], undefined]]);
		expect(sorted([mean], [`${mean}.Of -> src/Rain.Days/Mean.ssl#Of`], [mean])).toEqual([kept, [[`${mean}.Of`], undefined]]);
		expect(sorted([], [], [mean])[0]).toEqual({ ...kept, SumUp: "change" });
		expect(sorted([mean], [mean], [mean, weekly])[0]).toEqual({ ...kept, SumUp: "change" });
		// A helper of its own script, and a method of a class, may have the last name of the code that is asked for.
		expect(sorted([], ["Mean -> src/Snow/Report.ssl#Mean"], [mean])).toEqual([{ ...kept, SumUp: "change" }, [["Snow.Report.Mean"], undefined]]);
		expect(sorted([], ["oPillow:Mean -> src/Snow/Pillow.ssl#Mean"], [mean])).toEqual([{ ...kept, SumUp: "change" }, [["Snow.Pillow.Mean"], undefined]]);
		expect(sorted([], ["oDays:Mean -> src/Rain/Days.ssl#Mean"], [mean])).toEqual([kept, [[mean], undefined]]);
		// One word alone is the procedure that is to be built with these.
		expect(sorted([], [mean], ["Mean"], [{ name: "Mean", script: "src/Snow/Report.ssl", nodes: [], calls: [] }])[0]).toEqual({ ...kept, SumUp: "change", Mean: "pending" });
	});
	test("a procedure moved by hand is edited where it is now", () => {
		const p = setText(built(), "n4", "Mark it");
		const run = runOf(p, [specUnits()[0]!]);
		classifyUnits(run, p, { Mark: "Elsewhere.ssl" });
		expect(run.units[0]!.script).toBe("Elsewhere.ssl");
		// What calls it is kept.
		for (const mark of ["Mark", "Elsewhere.Mark"]) {
			const all = runOf(p, specUnits().map((u) => ({ ...u, calls: u.calls!.map((c) => (c === "Mark" ? mark : c)) })));
			classifyUnits(all, p, { Mark: "Elsewhere.ssl" });
			expect([mark, statuses(all)]).toEqual([mark, { Mark: "change", Notify: "kept", Release: "kept" }]);
		}
		const none = runOf(p, []);
		classifyUnits(none, p, { Mark: "Elsewhere.ssl" });
		expect(none.units.map((u) => [u.name, u.script])).toEqual([["Mark", "Elsewhere.ssl"], ["Notify", "Sample/Other.ssl"], ["Release", "Sample/Release.ssl"]]);
	});
	test("kept units count as built for the chart, and first builds are left alone", () => {
		const p = setText(built(), "n4", "Mark it");
		const run = runOf(p, [specUnits()[0]!], [{ node: "n1", becomes: "x" }]);
		classifyUnits(run, p);
		expect(nodeStatuses(run).get("n5")).toBe("kept");
		expect(unbuiltNodes(p, run)).toEqual(["Mark it"]);
	});
	test("a node settled earlier with no unit of its own stays accounted for", () => {
		const first = recordBuilt(plan(), asUnits(specUnits().slice(0, 1)), specUnits());
		const settled = settleBuilt(first, runOf(first, [], plan().nodes.map((n) => ({ node: n.id, becomes: "x" }))));
		const p = setText(settled, "n4", "Mark it");
		const run = runOf(p, [specUnits()[0]!]);
		classifyUnits(run, p);
		run.units[0]!.status = "passed";
		expect(unbuiltNodes(p, run)).toEqual([]);
	});
	test("a first build is left alone", () => {
		const fresh = runOf(plan());
		classifyUnits(fresh, plan());
		expect(fresh.units.map((u) => u.status)).toEqual(["pending", "pending", "pending"]);
	});
});

describe("editing a procedure where it stands", () => {
	// As the server's syntax tree has it: a procedure starts at its keyword, its doc comment is a node before it.
	const text = "/* banner;\n\n/* region V;\n\n/*\n    Mark it.\n;\n:PROCEDURE Mark;\n:RETURN 1;\n:ENDPROC;\n\n/* Keep me;\n\n:PROCEDURE Notify;\n:RETURN 2;\n:ENDPROC;\n/* endregion;\n";
	const r = (a: number, b: number) => ({ range: { start: { line: a, character: 0 }, end: { line: b, character: 9 } } });
	const tree = [
		{ kind: "banner", ...r(0, 0) },
		{ kind: "blankLines", ...r(1, 1) },
		{ kind: "region", name: "V", ...r(2, 16), children: [{ kind: "blankLines", ...r(3, 3) }, { kind: "docBlock", ...r(4, 6) }, { kind: "procedure", name: "Mark", ...r(7, 9) }, { kind: "blankLines", ...r(10, 10) }, { kind: "comment", ...r(11, 11) }, { kind: "blankLines", ...r(12, 12) }, { kind: "procedure", name: "Notify", ...r(13, 15) }] },
	];
	const spans = procedureSpans(tree);
	test("a procedure's span takes the doc comment directly above it, and no comment further off", () => {
		expect(spans).toEqual([{ name: "Mark", startLine: 4, endLine: 9 }, { name: "Notify", startLine: 13, endLine: 15 }]);
		expect(procedureText(text, spans, "mark")).toBe("/*\n    Mark it.\n;\n:PROCEDURE Mark;\n:RETURN 1;\n:ENDPROC;");
		expect(procedureText(text, spans, "Gone")).toBeNull();
	});
	test("only that procedure's lines change", () => {
		const unit: BuildUnit = { name: "Mark", status: "passed", attempts: 1, change: true, code: "/* New;\n:PROCEDURE Mark;\n:RETURN 9;\n:ENDPROC;" };
		const out = assembleScript(text, "", [unit], plan(), spans);
		expect(out).toBe(text.replace("/*\n    Mark it.\n;\n:PROCEDURE Mark;\n:RETURN 1;\n:ENDPROC;", unit.code!));
	});
	test("two edits and a new unit, whichever order they come in", () => {
		const units: BuildUnit[] = [
			{ name: "Notify", status: "passed", attempts: 1, change: true, code: ":PROCEDURE Notify;\n:RETURN 22;\n:ENDPROC;" },
			{ name: "Fresh", status: "passed", attempts: 1, code: ":PROCEDURE Fresh;\n:ENDPROC;" },
			{ name: "Mark", status: "passed", attempts: 1, change: true, code: ":PROCEDURE Mark;\n:RETURN 11;\n:ENDPROC;" },
		];
		const out = assembleScript(text, "", units, plan(), spans);
		expect(out).toContain("/* Keep me;\n\n:PROCEDURE Notify;\n:RETURN 22;");
		expect(out).toContain("/* region V;\n\n:PROCEDURE Mark;\n:RETURN 11;");
		expect(out).not.toContain("Mark it.");
		expect(out.endsWith("/* endregion;\n\n:PROCEDURE Fresh;\n:ENDPROC;\n")).toBe(true);
	});
	test("a procedure taken away by hand is added, not lost", () => {
		const unit: BuildUnit = { name: "Gone", status: "passed", attempts: 1, change: true, code: ":PROCEDURE Gone;\n:ENDPROC;" };
		expect(assembleScript(text, "", [unit], plan(), spans)).toContain(":PROCEDURE Gone;");
	});
	test("kept units are not reprinted, having no code", () => {
		expect(assembleScript(text, "", [{ name: "Mark", status: "kept", attempts: 0 }], plan(), spans)).toBe(text);
	});
	test("a new script still gets its banner", () => {
		expect(assembleScript(null, "/* Banner;", [{ name: "A", status: "passed", attempts: 1, code: ":PROCEDURE A;\n:ENDPROC;" }], plan())).toBe("/* Banner;\n\n:PROCEDURE A;\n:ENDPROC;\n");
	});
});

describe("drift", () => {
	const reading = (over: Partial<Record<string, Reading["edges"]>> = {}): Reading => ({
		name: "Sample.Release",
		procedures: [{ name: "Mark", line: 1 }, { name: "Release", line: 9 }],
		edges: over.edges ?? [
			{ from: "Release", target: "Mark", resolved: true },
			{ from: "Release", target: "Sample.Other.Notify", resolved: true },
			{ from: "Release", target: "Regions.IsUsableId", resolved: true },
		],
	});
	const other: Reading = { name: "Sample.Other", procedures: [{ name: "Notify", line: 1 }], edges: [] };
	const readings = (main = reading()) => new Map<string, Reading | null>([["Sample/Release.ssl", main], ["Sample/Other.ssl", other]]);
	test("nothing to report when the code says what the chart says", () => {
		expect(driftOf(built(), readings())).toEqual([]);
	});
	test("a chart's edge is order, not a call: Mark then Notify does not mean Mark calls Notify", () => {
		expect(driftOf(built(), readings()).some((d) => d.kind === "missing-call")).toBe(false);
	});
	test("a procedure gone is marked on the first node it carried", () => {
		const main = { ...reading(), procedures: [{ name: "Release", line: 9 }] };
		const found = driftOf(built(), readings(main));
		expect(found[0]).toMatchObject({ kind: "gone", unit: "Mark", node: "n4", severity: "warning" });
		expect(found[0]!.message).toBe('The chart\'s "Mark released" was built as Mark in Sample/Release.ssl, and that procedure has gone.');
	});
	test("a script that cannot be read is gone too", () => {
		expect(driftOf(built(), new Map([["Sample/Release.ssl", null], ["Sample/Other.ssl", other]])).map((d) => d.kind)).toEqual(["gone", "gone"]);
	});
	test("a call the code no longer makes, in the chart's words", () => {
		const main = reading({ edges: [{ from: "Release", target: "Mark", resolved: true }, { from: "Release", target: "Regions.IsUsableId", resolved: true }] });
		expect(driftOf(built(), readings(main)).map((d) => d.message)).toEqual(["The chart says Release calls Notify; the code does not."]);
	});
	test("a call node is read from the chart as it is now", () => {
		const main = reading({ edges: [{ from: "Release", target: "Mark", resolved: true }, { from: "Release", target: "Sample.Other.Notify", resolved: true }] });
		const found = driftOf(built(), readings(main));
		expect(found).toMatchObject([{ kind: "missing-call", node: "n2" }]);
		const off = { ...built(), nodes: built().nodes.filter((n) => n.id !== "n2") };
		expect(driftOf(off, readings(main))).toEqual([]);
	});
	test("the code that a step or a decision is linked to is missed where the code calls something else, and found by any name that means it", () => {
		const unit = (name: string, nodes: string[], calls: string[] = []) => ({ name, script: "src/Snow/Melt.ssl", nodes, calls, hash: "x" });
		const steps = [
			{ id: "s1", kind: "step", text: "Add up the rain", ref: "Rain.Days.DaySum" },
			{ id: "s2", kind: "decision", text: "Above the mark?", ref: "Rain.Levels.IsAbove" },
			{ id: "s3", kind: "step", text: "Read the gauge", ref: "Rain.Days.Gauge.Read" },
			// This one is linked to the procedure that carries it, which calls itself nowhere.
			{ id: "s4", kind: "step", text: "Write the melt", ref: "Snow.Melt.Report" },
			{ id: "s5", kind: "step", text: "Read the depth", ref: "Depth.Mean" },
		];
		const differs = (units: unknown[], ...calls: Edge[][]) => {
			const p = { version: 1, title: "The melt of a day", groups: [], edges: [], nodes: [{ id: "s0", kind: "start", text: "A day" }, ...steps], built: { at: "", planHash: "", nodes: {}, units } } as unknown as Plan;
			const reading: Reading = { name: "Snow.Melt", procedures: ["Report", "Sum"].map((name, i) => ({ name, line: 1 + 9 * i })), edges: calls.flat() };
			return driftOf(p, new Map([["src/Snow/Melt.ssl", reading]])).map((d) => [d.kind, d.node, d.message]);
		};
		const all = unit("Report", ["s0", "s1", "s2", "s3", "s4"]);
		const missed = (id: string, ref: string) => ["missing-call", id, `The chart says Report calls ${ref}; the code does not.`];
		expect(differs([all])).toEqual([missed("s1", "Rain.Days.DaySum"), missed("s2", "Rain.Levels.IsAbove"), missed("s3", "Rain.Days.Gauge.Read")]);
		const more = (target: string) => ["extra-call", "s0", `Report also calls ${target}, which the chart does not show.`];
		// A procedure of the script that is linked, a name without its category, and a method on its object.
		const [daySum, isAbove, read] = ["Rain.Days.DaySum.Of -> src/Rain.Days/DaySum.ssl#Of", "levels.isabove -> src/Rain/Levels.ssl#IsAbove", "oGauge:Read -> src/Rain.Days/Gauge.ssl#Read"];
		expect(differs([all], callsOf("Report", daySum, isAbove, read))).toEqual([]);
		expect(differs([unit("Report", ["s5"])], callsOf("Report", "Snow.Depth.Mean -> src/Snow/Depth.ssl#Mean"))).toEqual([]);
		// One of the same last part in another script is another one, also beside the one that is linked, and so is a method of another class.
		expect(differs([all], callsOf("Report", daySum, isAbove, read, "Snow.Levels.IsAbove -> src/Snow/Levels.ssl#IsAbove"))).toEqual([more("Snow.Levels.IsAbove")]);
		expect(differs([all], callsOf("Report", daySum, "Snow.Levels.IsAbove -> src/Snow/Levels.ssl#IsAbove", read))).toEqual([missed("s2", "Rain.Levels.IsAbove"), more("Snow.Levels.IsAbove")]);
		expect(differs([all], callsOf("Report", daySum, isAbove, "oGauge:Read -> src/Snow/Pillow.ssl#Read"))).toEqual([missed("s3", "Rain.Days.Gauge.Read"), more("oGauge:Read")]);
		// Of two procedures that carry a step, one that calls its code is enough. What the plan doc says of the other stays as it was.
		const two = [unit("Report", ["s0", "s1", "s4"], ["Sum"]), unit("Sum", ["s1"])];
		const sum = "Sum -> src/Snow/Melt.ssl#Sum";
		expect(differs(two, callsOf("Report", sum), callsOf("Sum", daySum))).toEqual([]);
		expect(differs(two, callsOf("Sum", daySum))).toEqual([["missing-call", "s0", "The chart says Report calls Sum; the code does not."]]);
		// One that does not carry the step is not enough.
		const one = [unit("Report", ["s0", "s1", "s4"], ["Sum"]), { ...unit("Sum", []), also: ["Rain.Days.DaySum.Of"] }];
		expect(differs(one, callsOf("Report", sum), callsOf("Sum", daySum))).toEqual([missed("s1", "Rain.Days.DaySum"), ["orphan", undefined, "Sum no longer carries any step of the chart. Its code is still there, in src/Snow/Melt.ssl."]]);
	});
	test("where two categories have a data source or a class of one name, the one that the code names is meant", () => {
		const script = "src/Rivers/Report.ssl";
		/** The server looks for both by the last name alone, and gives every one that it finds. */
		const runs = (category: string, ...found: string[]) => found.map((one) => `${category}.DayList -> src/${one}/DayList.ds`);
		const reads = (category: string, ...found: string[]) => found.flatMap((one) => [`${category}.Gauge -> src/${one}/Gauge.ssl`, `oGauge:Read -> src/${one}/Gauge.ssl#Read`]);
		const step = (id: string, ref?: string) => ({ id, kind: "step" as const, text: "A day at the river", ...(ref ? { ref } : {}) });
		/** Two steps of SumUp, and one of Tell. */
		const chart = (...refs: [string?, string?, string?]): Plan => ({ ...plan(), nodes: [0, 1, 2].map((i) => step(`s${i}`, refs[i])), edges: [] });
		const units = (calls: string[] = []): SpecUnit[] => [{ name: "SumUp", script, nodes: ["s0", "s1"], calls }, { name: "Tell", script, nodes: ["s2"], calls: [] }];
		const accepted = (p: Plan, ...code: string[]) => recordBuilt(p, asUnits(units()), units(), undefined, callsOf("SumUp", ...code));
		const said = (p: Plan, ...code: string[]) => driftOf(p, new Map([[script, { name: "Report", procedures: [{ name: "SumUp", line: 1 }, { name: "Tell", line: 9 }], edges: callsOf("SumUp", ...code) }]])).map((d) => d.message);
		const p = chart("Wells.DayList", "Snow.Gauge");
		// The others are added when the chart has been built: neither it nor its code has changed.
		const one = accepted(p, ...runs("Wells", "Wells"), ...reads("Snow", "Snow"));
		expect(builtOf(one)!.units[0]!.also).toEqual(["Wells.DayList", "Snow.Gauge", "Snow.Gauge.Read"]);
		expect(said(one, ...runs("Wells", "Rain", "Wells"), ...reads("Snow", "Rain", "Snow"))).toEqual([]);
		// Then the code takes those.
		const two = accepted(p, ...runs("Wells", "Rain", "Wells"), ...reads("Snow", "Rain", "Snow"));
		expect(said(two, ...runs("Rain", "Rain", "Wells"), ...reads("Rain", "Rain", "Snow"))).toEqual(["The chart says SumUp calls Wells.DayList; the code does not.", "SumUp also calls Rain.Gauge, which the chart does not show."]);
		// A plan doc that asks for the other one asks for something new.
		const done = accepted(chart(undefined, undefined, "Rain.DayList"), ...runs("Wells", "Rain", "Wells"));
		const sorted = (list: string) => {
			const run = runOf(done, units([list]));
			classifyUnits(run, done);
			return run.units.map((u) => [u.name, u.change ? "change" : u.status]);
		};
		expect([sorted("Wells.DayList"), sorted("Rain.DayList")]).toEqual([[["SumUp", "kept"], ["Tell", "kept"]], [["SumUp", "change"], ["Tell", "kept"]]]);
	});
	test("a step's code is its own procedure or its script, also where that has moved, and not one of the same name elsewhere", () => {
		/** What is said of a chart with one step, linked to `ref` and carried by Report, when Report calls these. */
		const said = (ref: string, code: string[], { calls = [], moved = {} }: { calls?: string[]; moved?: Record<string, string> } = {}) => {
			const p = { version: 1, title: "The melt of a day", groups: [], edges: [], nodes: [{ id: "s1", kind: "step", text: "Add up the melt", ref }], built: { nodes: {}, units: [{ name: "Report", script: "src/Snow/Melt.ssl", nodes: ["s1"], calls }] } } as unknown as Plan;
			const reading: Reading = { name: "Melt", procedures: ["Report", "Of"].map((name, i) => ({ name, line: 1 + 9 * i })), edges: callsOf("Report", ...code) };
			return driftOf(p, new Map([[moved.Report ?? "src/Snow/Melt.ssl", reading]]), moved).map((d) => d.message);
		};
		const missed = (ref: string) => `The chart says Report calls ${ref}; the code does not.`;
		// `DoProc("Of")` says that name alone. It is the script's own, or one of a script that is included.
		expect(said("Rain.Days.DaySum.Of", ["Of -> src/Snow/Melt.ssl#Of"])).toEqual([missed("Rain.Days.DaySum.Of"), "Report also calls Of, which the chart does not show."]);
		expect(said("Snow.Melt.Of", ["oF -> src/Snow/Melt.ssl#Of"])).toEqual([]);
		expect(said("Rain.Days.DaySum.Of", ["Of -> src/Rain.Days/DaySum.ssl#Of"])).toEqual([]);
		// The script that Report stands in, under the name it had and the one it has.
		expect([said("Snow.Melt", []), said("Snow.Melt.Report", []), said("Rain.Melt", [])]).toEqual([[], [], [missed("Rain.Melt")]]);
		const moved = { Report: "src/Snow/Course.ssl" };
		const gone = "Report is now in src/Snow/Course.ssl; the chart recorded src/Snow/Melt.ssl.";
		expect([said("Snow.Melt.Report", [], { moved }), said("Snow.Course.Report", [], { moved }), said("Snow.Depth.Report", [], { moved })]).toEqual([[gone], [gone], [gone, missed("Snow.Depth.Report")]]);
		// What the plan doc says is called: once, however it is written there, and also by a procedure of it or on an object.
		expect(said("Rain.Days.DaySum.Of", [], { calls: ["DaySum.Of", "Mean"] })).toEqual([missed("Rain.Days.DaySum.Of"), missed("Mean")]);
		expect(said("Snow.Melt", ["Rain.Days.DaySum.Of -> src/Rain.Days/DaySum.ssl#Of", "oGauge:Read -> src/Rain.Days/Gauge.ssl#Read"], { calls: ["Rain.Days.DaySum", "Read"] })).toEqual([]);
		// It may be one of another script with the name of a procedure that is built.
		expect(said("Snow.Melt", ["Rain.Days.Report -> src/Rain/Days.ssl#Report"], { calls: ["Rain.Days.Report"] })).toEqual([]);
	});
	test("in a script with a procedure of its own name, a call to another procedure of it is no call to that one", () => {
		const script = "src/Rivers/GaugeLoad.ssl";
		/** What is said of Nightly, which the plan doc says calls this, or whose step is linked to it. */
		const said = ({ calls = [], ref }: { calls?: string[]; ref?: string }, ...code: string[]) => {
			const p = { version: 1, title: "The gauges of a night", groups: [], edges: [], nodes: [{ id: "s1", kind: "step", text: "Load the gauges" }, { id: "s2", kind: "step", text: "Every night", ...(ref ? { ref } : {}) }], built: { nodes: {}, units: [{ name: "GaugeLoad", script, nodes: ["s1"], calls: [] }, { name: "Nightly", script, nodes: ["s2"], calls }] } } as unknown as Plan;
			const reading: Reading = { name: "GaugeLoad", procedures: ["GaugeLoad", "Nightly", "DropOld"].map((name, i) => ({ name, line: 1 + 9 * i })), edges: callsOf("Nightly", ...code) };
			return driftOf(p, new Map([[script, reading]])).map((d) => d.message);
		};
		const [load, drop] = [`GaugeLoad -> ${script}#GaugeLoad`, `DropOld -> ${script}#DropOld`];
		const [missed, more] = ["The chart says Nightly calls GaugeLoad; the code does not.", "Nightly also calls DropOld, which the chart does not show."];
		for (const shown of [{ calls: ["GaugeLoad"] }, { ref: "GaugeLoad" }]) expect([said(shown, load), said(shown, load, drop), said(shown, drop)]).toEqual([[], [more], [missed, more]]);
		// The doc may write that name with the category, or have the category wrong: the procedure is built with the others, and is meant.
		for (const name of ["Rivers.GaugeLoad", "Wells.GaugeLoad"]) expect([name, said({ calls: [name] }, load, drop)]).toEqual([name, [more]]);
		// Where a step elsewhere is linked to the script, or the plan doc says no more than its name, any procedure of it will do.
		for (const [ref, name] of [["Rivers.GaugeLoad", "Rivers.GaugeLoad"], ["src/Rivers/GaugeLoad.ssl", "Rivers.GaugeLoad"], ["Rivers.GaugeLoad.Nightly", "Rivers.GaugeLoad"]] as const) {
			const p: Plan = { ...plan(), nodes: [{ id: "s1", kind: "step", text: "Add up the rain", ref }, { id: "s2", kind: "step", text: "Load the gauges" }], edges: [] };
			const all: SpecUnit[] = [{ name: "SumUp", script: "src/Rain/DaySum.ssl", nodes: ["s1"], calls: [name] }, { name: "GaugeLoad", script, nodes: ["s2"], calls: [] }];
			const edges = callsOf("SumUp", `Rivers.GaugeLoad.Nightly -> ${script}#Nightly`);
			const of = (name: string, calls: Edge[]): Reading => ({ name, procedures: [{ name, line: 1 }], edges: calls });
			const readings = new Map([["src/Rain/DaySum.ssl", of("SumUp", edges)], [script, of("GaugeLoad", [])]]);
			expect([ref, driftOf(recordBuilt(p, asUnits(all), all, undefined, edges), readings)]).toEqual([ref, []]);
		}
		// Nothing is to be said of one that calls itself.
		expect(said({ calls: ["GaugeLoad"] }, load, `Nightly -> ${script}#Nightly`)).toEqual([]);
		const units: SpecUnit[] = [{ name: "GaugeLoad", script, nodes: ["n4"], calls: [] }, { name: "Nightly", script, nodes: ["n5"], calls: ["Rivers.GaugeLoad", "Rivers.GaugeLoad.Nightly"] }];
		expect(builtOf(recordBuilt(plan(), asUnits(units), units))!.units.map((u) => u.calls)).toEqual([[], ["Rivers.GaugeLoad"]]);
	});
	test("a call stays the one that was accepted when its script or its category gets another name, or its procedure moves, and one of the same name beside it is new", () => {
		const base = built();
		const release = asUnits().filter((u) => u.name === "Release");
		const [was, now] = ["Sample/Release.ssl", "Sample/ReleaseDay.ssl"];
		const code = (script: string, ...more: string[]) => callsOf("Release", `Mark -> ${script}#Mark`, "Sample.Other.Notify -> Sample/Other.ssl#Notify", "Regions.IsUsableId", ...more);
		const depth = "Snow.Depth.Peak -> src/Snow/Depth.ssl#Peak";
		const accepted = recordBuilt(base, release, specUnits(), undefined, code(was, `Mean -> ${was}#Mean`, depth));
		/** What is said when Release stands in this script, where its record is of `recorded`. */
		const said = (recorded: string, at: string, ...calls: string[]) => {
			const p = { ...accepted, built: { ...builtOf(accepted)!, units: builtOf(accepted)!.units.map((u) => ({ ...u, script: u.script.replace(was, recorded) })) } } as Plan;
			const main: Reading = { ...reading({ edges: code(at, ...calls) }) };
			return driftOf(p, new Map([[at, main], ["Sample/Other.ssl", other]]), recorded === at ? {} : { Mark: at, Release: at }).filter((d) => d.kind !== "moved").map((d) => d.message);
		};
		expect([said(was, was, `Mean -> ${was}#Mean`, depth), said(now, now, `Mean -> ${now}#Mean`, depth), said(was, now, `Mean -> ${now}#Mean`, depth), said(was, now, `Sample.Release.Mean -> ${was}#Mean`, depth)]).toEqual([[], [], [], []]);
		// The script that has the other one becomes Snow.Course, and the category becomes Winter.
		for (const [script, name] of [["src/Snow/Course.ssl", "Snow.Course.Peak"], ["src/Winter/Depth.ssl", "Winter.Depth.Peak"]]) expect([name, said(was, was, `Mean -> ${was}#Mean`, `${name} -> ${script}#Peak`)]).toEqual([name, []]);
		// Both are still called, and a third of the name is no other name of theirs.
		expect(said(was, was, `Mean -> ${was}#Mean`, depth, "Snow.Depth.Mean -> src/Snow/Depth.ssl#Mean", "oGauge:Peak -> src/Rain/Gauge.ssl#Peak")).toEqual(["Release also calls Snow.Depth.Mean, which the chart does not show.", "Release also calls oGauge:Peak, which the chart does not show."]);
		// Nor is one with a name of its own.
		expect(said(was, was, depth, "Snow.Depth.Low -> src/Snow/Depth.ssl#Low")).toEqual(["Release also calls Snow.Depth.Low, which the chart does not show."]);
	});
	test("a call the chart does not show is a note, and only for what resolves", () => {
		const main = reading({ edges: [...reading().edges, { from: "Release", target: "Audit", resolved: true }, { from: "Release", target: "Typo", resolved: false }] });
		expect(driftOf(built(), readings(main))).toMatchObject([{ kind: "extra-call", severity: "info", message: "Release also calls Audit, which the chart does not show." }]);
	});
	test("a call that was in the code when it was accepted is no difference, and one added later is", () => {
		const base = built();
		const units = builtOf(base)!.units.filter((u) => u.name === "Release").map((u) => ({ ...u, status: "passed" })) as unknown as Parameters<typeof recordBuilt>[1];
		const all = builtOf(base)!.units as unknown as Parameters<typeof recordBuilt>[2];
		const made = [...reading().edges, { from: "Release", target: "Audit", resolved: true }];
		const accepted = recordBuilt(base, units, all, undefined, made);
		expect(builtOf(accepted)!.units.find((u) => u.name === "Release")!.also).toEqual(["Regions.IsUsableId", "Audit"]);
		expect(driftOf(accepted, readings(reading({ edges: made })))).toEqual([]);
		// So is one with the name of a procedure that is built with it: the review showed both.
		const both = [...made, ...callsOf("Release", "Rain.Days.Mark -> src/Rain/Days.ssl#Mark")];
		const seen = recordBuilt(base, units, all, undefined, both);
		expect([builtOf(seen)!.units.find((u) => u.name === "Release")!.also, driftOf(seen, readings(reading({ edges: both }))), driftOf(accepted, readings(reading({ edges: both }))).map((d) => d.message)]).toEqual([["Regions.IsUsableId", "Audit", "Rain.Days.Mark"], [], ["Release also calls Rain.Days.Mark, which the chart does not show."]]);
		const later = reading({ edges: [...made, { from: "Release", target: "Later", resolved: true }] });
		expect(driftOf(accepted, readings(later)).map((d) => d.message)).toEqual(["Release also calls Later, which the chart does not show."]);
	});
	test("a test writes the rows it needs, from the columns of the tables, and rolls them back", () => {
		const code = [{ name: "Mark", callAs: "Sample.Release.Mark", text: "CODE" }];
		const p = built();
		const { paths } = planPaths(p);
		const tables = ["THE TABLES", "SAMPLE: ID"];
		for (const text of [testsPrompt(p, "T.ssl", paths, code, "SPEC", "", "", tables), targetedTestsPrompt(p, "T.ssl", "OLD", [1], paths, code, "SPEC", "", "", tables)]) {
			expect(text).toContain("THE TABLES\nSAMPLE: ID");
			expect(text).toContain("EndLimsTransaction(, .F.);");
			expect(text).toContain("Never leave rows to a comment or a precondition");
		}
	});
	test("a procedure moved is a note, and is still compared", () => {
		const moved = new Map<string, Reading | null>([["Sample/Release.ssl", { ...reading(), procedures: [{ name: "Release", line: 1 }] }], ["Sample/Other.ssl", other], ["Elsewhere.ssl", { name: "Elsewhere", procedures: [{ name: "Mark", line: 3 }], edges: [] }]]);
		expect(driftOf(built(), moved, { Mark: "Elsewhere.ssl" })).toMatchObject([{ kind: "moved", severity: "info", message: "Mark is now in Elsewhere.ssl; the chart recorded Sample/Release.ssl." }]);
	});
	test("a procedure with no steps left is said so, and is not removed", () => {
		const p = built();
		const off = { ...p, nodes: p.nodes.filter((n) => n.id !== "n4"), edges: p.edges };
		expect(driftOf(off, readings())).toMatchObject([{ kind: "orphan", unit: "Mark" }]);
	});
	test("becomes findings on the node, as anything else on the chart", () => {
		const main = { ...reading(), procedures: [{ name: "Release", line: 9 }] };
		expect(driftFindings(driftOf(built(), readings(main)))[0]).toMatchObject({ severity: "warning", code: "plan-drift-gone", node: "n4" });
	});
});

describe("prompts for a change", () => {
	test("a spec's says what is built, what changed, and to list only what must change", () => {
		const p = setText(built(), "n4", "Mark it");
		const text = revisionText({ ...p, nodes: [...p.nodes.filter((n) => n.id !== "n5"), { id: "n7", kind: "step", text: "Log it", notes: "Always." }] }, "THE OLD SPEC")!;
		for (const part of ["ALREADY BUILT", "Mark(sId) in Sample/Release.ssl", "n4: Mark it", "n7: Log it (Always.)", "NODES REMOVED: n5", "only the procedures to write or change", "THE OLD SPEC"]) expect(text).toContain(part);
		expect(revisionText(plan(), "x")).toBeUndefined();
	});
	test("the plan shown in a spec's prompt does not carry the record of the build", () => {
		expect(specPrompt(built(), "s", { codeLines: 400 })).not.toContain('"built"');
	});
	test("a unit's shows the code as it stands and what changed for it", () => {
		const p = setText(built(), "n4", "Mark it");
		const unit: BuildUnit = { ...specUnits()[0]!, status: "pending", attempts: 0, change: true };
		const text = unitPrompt(p, "s", unit, [], "c", "", changeText(p, unit, "THE CODE AS IT IS"));
		for (const part of ["Mark ALREADY EXISTS", "THE CODE AS IT IS", "n4: Mark it", "whole of this procedure"]) expect(text).toContain(part);
		expect(text).not.toContain("n5:");
	});
	test("a second opinion on part of a chart is told so", () => {
		const text = reviewPrompt(plan(), "s", [], ["n4"]);
		expect(text).toContain("already built");
		expect(text).toContain("Mark released");
		expect(text).not.toContain("Tell the lab");
	});
});

describe("paths through the chart", () => {
	test("one for each way through a decision", () => {
		const { paths, truncated } = planPaths(plan());
		expect(truncated).toBe(false);
		expect(paths.map((p) => p.steps.map((s) => s.id).join(">"))).toEqual(["n1>n2>n3>n4>n5>n6", "n1>n2>n3>n6"]);
		expect(pathLine(paths[1]!, 1)).toBe("Path 2: A sample id arrives -> Check the id -> Usable? -> (no) Return");
	});
	test("a loop is taken once, and does not go on for ever", () => {
		const p: Plan = { ...plan(), edges: [...plan().edges.filter((e) => e.from !== "n5"), { from: "n5", to: "n3" }] };
		expect(planPaths(p).paths.map((x) => x.steps.map((s) => s.id).join(">"))).toEqual(["n1>n2>n3>n4>n5>n3>n6", "n1>n2>n3>n6"]);
	});
	test("stops at a limit, and says so", () => {
		const nodes: Plan["nodes"] = [{ id: "s", kind: "start", text: "s" }, { id: "e", kind: "end", text: "e" }];
		const edges: Plan["edges"] = [];
		let last = "s";
		for (let i = 0; i < 6; i++) {
			nodes.push({ id: `d${i}`, kind: "decision", text: `d${i}` }, { id: `a${i}`, kind: "step", text: `a${i}` }, { id: `b${i}`, kind: "step", text: `b${i}` });
			edges.push({ from: last, to: `d${i}` }, { from: `d${i}`, to: `a${i}`, label: "a" }, { from: `d${i}`, to: `b${i}`, label: "b" });
			const next = i === 5 ? "e" : `j${i}`;
			if (i < 5) nodes.push({ id: next, kind: "step", text: next });
			edges.push({ from: `a${i}`, to: next }, { from: `b${i}`, to: next });
			last = next;
		}
		const found = planPaths({ ...plan(), nodes, edges }, 24);
		expect(found.paths.length).toBe(24);
		expect(found.truncated).toBe(true);
	});
	test("a chart with no start has no paths", () => {
		expect(planPaths({ ...plan(), nodes: plan().nodes.filter((n) => n.kind !== "start") }).paths).toEqual([]);
	});
	test("a script is asked about every path it does not mention", () => {
		expect(pathsMissing("/* Path 1: x;\n/* path 3: y;", 3)).toEqual([2]);
		expect(pathsMissing("/* Path 10: x;", 1)).toEqual([1]);
	});
	test("the prompt carries the paths, the code and how to call it, and says nothing runs here", () => {
		const text = testsPrompt(plan(), "ReleaseTests.ssl", planPaths(plan()).paths, [{ name: "Mark", callAs: "Sample.Release.Mark", text: "CODE" }], "SPEC");
		for (const part of ["PLAN STAGE: tests", "ReleaseTests.ssl", "ssl-unit-test", "Path 1: A sample id", "CODE", 'ExecFunction("Sample.Release.Mark"', "SPEC", "cannot run anything"]) expect(text).toContain(part);
	});
	test("the tests' file is remembered against the chart it was written from", () => {
		const p = recordTests(built(), "Sample/ReleaseTests.ssl");
		expect(builtOf(p)!.tests).toEqual({ script: "Sample/ReleaseTests.ssl", hash: testsHash(plan()) });
	});
	test("pathsForNode finds paths covering a decision with outgoing branch labels, milestone summaries, and sibling steps", () => {
		const p = plan();
		const res = pathsForNode(p, "n3");
		expect(res.total).toBe(2);
		expect(res.matches.map((m) => ({ index: m.index, branchOut: m.branchOut }))).toEqual([
			{ index: 1, branchOut: "yes" },
			{ index: 2, branchOut: "no" },
		]);
		expect(res.matches[0]!.siblingIds).toEqual(["n2", "n4", "n5", "n6"]);
		expect(res.matches[1]!.siblingIds).toEqual(["n2", "n6"]);
		expect(res.coTestedIds).toEqual(["n2", "n4", "n5", "n6"]);
		// Milestone-based plain-English summaries instead of raw "yes / no" chains.
		expect(res.matches[0]!.summary).toBe("Mark released · Return");
		expect(res.matches[1]!.summary).toBe("Usable? (no) · Return");
		expect(res.matches[0]!.story).toContain("Usable? -> yes: Mark released");
		// A step only on the yes branch matches only Path 1.
		const markRes = pathsForNode(p, "n4");
		expect(markRes.matches.map((m) => m.index)).toEqual([1]);
		expect(markRes.matches[0]!.siblingIds).toContain("n5");
		// Custom business test cases on the plan are included in testsPrompt (including linked journey and notes).
		const withCase: Plan = {
			...p,
			tests: [{ id: "t1", title: "Already released sample", node: "n4", journey: 1, given: "Sample already Released", expect: "Skips duplicate release", notes: "Verify audit row unchanged" }],
		};
		const prompt = testsPrompt(withCase, "ReleaseTests.ssl", planPaths(withCase).paths, [{ name: "Mark", callAs: "Sample.Release.Mark", text: "CODE" }], "SPEC");
		expect(prompt).toContain("Already released sample");
		expect(prompt).toContain("(Path 1)");
		expect(prompt).toContain("Skips duplicate release");
		expect(prompt).toContain("Notes: Verify audit row unchanged");
	});
	test("nodeTestContext extracts invariant prerequisites, governing branches, and reachable outcomes", () => {
		const p = plan();
		// Step behind a decision: requires Usable? = yes, ends at Return.
		const markCtx = nodeTestContext(p, "n4");
		expect(markCtx.requires).toEqual([{ nodeId: "n3", text: "Usable?", label: "yes" }]);
		expect(markCtx.branchDecision).toBeNull();
		expect(markCtx.outcomes).toEqual([{ nodeId: "n6", text: "Return", count: 1, pathIndices: [0] }]);

		// Step immediately before a decision: no prerequisites, next check is Usable? with yes/no counts.
		const checkCtx = nodeTestContext(p, "n2");
		expect(checkCtx.requires).toEqual([]);
		expect(checkCtx.branchDecision).toEqual({ nodeId: "n3", text: "Usable?", isSelf: false });
		expect(checkCtx.branches).toEqual([
			{ label: "yes", targetId: "n4", targetText: "Mark released", count: 1, pathIndices: [0] },
			{ label: "no", targetId: "n6", targetText: "Return", count: 1, pathIndices: [1] },
		]);

		// Decision itself: isSelf true with outgoing branch filters.
		const decCtx = nodeTestContext(p, "n3");
		expect(decCtx.branchDecision).toEqual({ nodeId: "n3", text: "Usable?", isSelf: true });
		expect(decCtx.branches.map((b) => [b.label, b.count])).toEqual([["yes", 1], ["no", 1]]);

		// Loop exit prerequisite: when a loop returns to n3 and exits via no to n6, n6 always requires n3 = no,
		// and a step looping back to n3 (n5 -> n3) does not report the loop header as a fresh "next check".
		const looped: Plan = { ...p, edges: [...p.edges.filter((e) => e.from !== "n5"), { from: "n5", to: "n3" }] };
		const endCtx = nodeTestContext(looped, "n6");
		expect(endCtx.requires).toEqual([{ nodeId: "n3", text: "Usable?", label: "no" }]);
		expect(nodeTestContext(looped, "n5").branchDecision).toBeNull();
	});
	test("journeyBreakdown builds a structured stage-aware timeline and journeyDraft formats readable multi-line Given bullets", () => {
		const p = plan();
		const { paths } = planPaths(p);
		const bd = journeyBreakdown(p, paths[0]!);
		expect(bd.outcome).toBe("Return");
		expect(bd.items).toEqual([
			{ nodeId: "n3", context: "Check the id", question: "Usable?", answer: "yes", targetId: "n4", result: "Mark released" },
		]);

		// Loop path omits the duplicate second-visit loop exit and flags loop gate cleanly.
		const looped: Plan = { ...p, edges: [...p.edges.filter((e) => e.from !== "n5"), { from: "n5", to: "n3" }] };
		const loopPaths = planPaths(looped).paths;
		const loopBd = journeyBreakdown(looped, loopPaths[0]!);
		expect(loopBd.items.length).toBe(1);
		expect(loopBd.items[0]!.isLoopGate).toBe(true);

		// Draft produces multi-line "- ..." Given lines and compact option label.
		const draft = journeyDraft(p, paths[0]!, paths, 0, "n4");
		expect(draft.journey).toBe(1);
		expect(draft.node).toBe("n4");
		expect(draft.given).toBe("- Check the id (Usable?): yes");
		expect(draft.expect).toBe("Return");
		expect(journeyOptionLabel(paths[0]!, paths, p, 0)).toContain("#1");
	});
});

describe("nodeCodeDetails (developer drill-down)", () => {
	test("summarizes implementing functions, scripts, shared step count, and deduplicated calls for steps and decisions", () => {
		const p = built();
		const decision = p.nodes.find((n) => n.id === "n3")!;
		const decisionDetails = nodeCodeDetails(p, decision);
		expect(decisionDetails.units.map((u) => u.name)).toEqual(["Release"]);
		expect(decisionDetails.scripts).toEqual(["Sample/Release.ssl"]);
		expect(decisionDetails.primaryRef).toBeNull();
		expect(decisionDetails.calls).toEqual(["Mark", "Notify"]);
		expect(decisionDetails.sharedCount).toBeGreaterThanOrEqual(1);

		// A step with a linked ref places its own ref first in calls, deduplicated against unit calls.
		const refNode = p.nodes.find((n) => n.id === "n2")!;
		const refDetails = nodeCodeDetails(p, refNode);
		expect(refDetails.units.map((u) => u.name)).toEqual(["Release"]);
		expect(refDetails.primaryRef).toBe("Regions.IsUsableId");
		expect(refDetails.calls[0]).toBe("Regions.IsUsableId");
		expect(refDetails.calls).toContain("Mark");
	});

	test("a step linked to the procedure that carries it, or to its script, calls no other code by that", () => {
		const of = (ref: string, script = "Sample/Release.ssl") => {
			const base = recordBuilt(plan(), asUnits(), specUnits().map((u) => ({ ...u, script })));
			const p = { ...base, built: { ...builtOf(base)!, units: builtOf(base)!.units.map((u) => ({ ...u, script })) } };
			const { primaryRef, calls } = nodeCodeDetails(p, { ...p.nodes.find((n) => n.id === "n4")!, ref });
			return [primaryRef, ...calls];
		};
		for (const ref of ["Mark", "Release.mark", "Sample.Release.Mark", "Sample.Release"]) expect([ref, of(ref)]).toEqual([ref, [null]]);
		for (const ref of ["Audit.Release.Mark", "Release"]) expect([ref, of(ref)]).toEqual([ref, [ref, ref]]);
		// A record that has no script for it still has its name.
		expect([of("Mark", ""), of("Notify", "")]).toEqual([[null], ["Notify", "Notify"]]);
	});

	test("handles unbuilt nodes with or without an explicit linked function ref", () => {
		const p = plan();
		const refOnly = nodeCodeDetails(p, p.nodes.find((n) => n.id === "n2")!);
		expect(refOnly.units).toEqual([]);
		expect(refOnly.primaryRef).toBe("Regions.IsUsableId");
		expect(refOnly.calls).toEqual(["Regions.IsUsableId"]);

		const bareStep = nodeCodeDetails(p, p.nodes.find((n) => n.id === "n4")!);
		expect(bareStep.units).toEqual([]);
		expect(bareStep.primaryRef).toBeNull();
		expect(bareStep.calls).toEqual([]);
		expect(bareStep.sharedCount).toBe(0);
	});

	test("procedureBodySpan returns exact procedure lines without leading docblock, and scriptEntrySpan skips the file banner", () => {
		const nodes = [
			{ kind: "banner", range: { start: { line: 0 }, end: { line: 14 } } },
			{ kind: "blankLines", range: { start: { line: 15 }, end: { line: 15 } } },
			{ kind: "parameters", range: { start: { line: 16 }, end: { line: 16 } } },
			{ kind: "try", range: { start: { line: 30 }, end: { line: 39 } } },
			{ kind: "statement", range: { start: { line: 41 }, end: { line: 41 } } },
			{ kind: "blankLines", range: { start: { line: 42 }, end: { line: 42 } } },
			{ kind: "docBlock", range: { start: { line: 43 }, end: { line: 49 } } },
			{ kind: "comment", range: { start: { line: 50 }, end: { line: 50 } } },
			{ kind: "procedure", name: "WriteDueDates", range: { start: { line: 51 }, end: { line: 96 } } },
			{
				kind: "region",
				name: "Helpers",
				range: { start: { line: 98 }, end: { line: 141 } },
				children: [{ kind: "procedure", name: "SaveDueDate", range: { start: { line: 130 }, end: { line: 141 } } }],
			},
		];
		expect(procedureBodySpan(nodes, "writeduedates")).toEqual({ name: "WriteDueDates", startLine: 51, endLine: 96 });
		expect(procedureBodySpan(nodes, "SaveDueDate")).toEqual({ name: "SaveDueDate", startLine: 130, endLine: 141 });
		expect(procedureBodySpan(nodes, "Missing")).toBeNull();
		expect(scriptEntrySpan(nodes)).toEqual({ startLine: 16, endLine: 41 });
	});
});
