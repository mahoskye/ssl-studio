import { describe, expect, test } from "bun:test";
import { printSpec, type SpecUnit } from "../src/view/plan/assist";
import { blocksInPlace, longAsScript, linesInPlace, assembleScript, proceduresInPlace, judgeUnit, namedByOpinion, newRun, sendBackWith, nextUnit, nodeStatuses, opinionIn, overBudget, patternsFrom, placeholderIn, questionIn, readSpecFile, requiredCalls, retryPrompt, reviewPrompt, scriptOf, unbuiltNodes, unitPrompt, type BuildUnit, type Judged } from "../src/view/plan/build";
import type { Plan } from "../src/view/plan/model";

const plan = (): Plan => ({
	version: 1,
	title: "Release a sample",
	targets: ["Sample/Release.ssl"],
	groups: [{ id: "g1", name: "Validation" }],
	nodes: [
		{ id: "n1", kind: "start", text: "A sample id arrives" },
		{ id: "n2", kind: "call", text: "Check the id", ref: "IsUsableId", group: "g1" },
		{ id: "n3", kind: "step", text: "Mark released", notes: "Inside a transaction." },
		{ id: "n4", kind: "step", text: "Tell the lab" },
		{ id: "n5", kind: "end", text: "Return" },
	],
	edges: [],
	decisions: [{ question: "Which table?", answer: "SAMPLES" }],
});
const units = (): SpecUnit[] => [
	{ name: "Mark", script: "Sample/Release.ssl", parameters: ["sId"], nodes: ["n3"], calls: [] },
	{ name: "Notify", script: "Sample/Release.ssl", parameters: ["sId"], nodes: ["n4"], calls: [] },
	{ name: "Release", script: "Sample/Release.ssl", parameters: ["sId"], nodes: ["n1", "n2", "n5"], calls: ["Mark", "Notify", "IsUsableId", "Len"] },
];
const map = () => [{ node: "n1", becomes: "parameters" }];

const judged = (over: Partial<Judged> = {}): Judged => ({
	unit: { name: "Release", parameters: ["sId"], calls: [] },
	code: ":PROCEDURE Release;\n:PARAMETERS sId;\n:ENDPROC;",
	before: [],
	after: [],
	existing: [],
	symbols: [{ name: "Release", parameters: ["sId"] }],
	edges: [],
	planned: [],
	mustCall: [],
	size: { bytes: 100, codeLines: 3 },
	limits: { bytes: 51200, codeLines: 400 },
	...over,
});

describe("the judge, on what went wrong in the spike", () => {
	test("a clean unit passes", () => {
		expect(judgeUnit(judged())).toEqual([]);
	});
	test("no code is a failure, not zero findings", () => {
		expect(judgeUnit(judged({ code: null }))[0]).toContain("no ```ssl block");
		expect(judgeUnit(judged({ code: "  " }))[0]).toContain("no ```ssl block");
	});
	test("a comment in place of a step fails", () => {
		for (const line of ["/* Placeholder for notification logic;", "/* Publish the notification (implement actual logic here) ;", "/* TODO: send it;", "/* Placeholder: Replace with actual database update logic */"]) {
			expect(judgeUnit(judged({ code: `:PROCEDURE Release;\n:PARAMETERS sId;\n${line}\n:ENDPROC;` })).join()).toContain("placeholder");
		}
	});
	test("words that only look alike do not", () => {
		expect(placeholderIn("sStubborn := 1;\n/* Mark the sample released;")).toBeNull();
		expect(placeholderIn("nTodo := 1;")).toBeNull();
		// What a small model really wrote in place of reading a column.
		expect(placeholderIn("/* For now, using a dummy to ensure structure;")).toContain("dummy");
		expect(placeholderIn("/* The priority would come from the sample table;")).toContain("would come from");
		expect(placeholderIn("nDummyRows := 1;\n/* The date came from the order;")).toBeNull();
	});
	test("a call to something that exists nowhere fails", () => {
		const edges = [{ from: "Release", target: "UpdateSampleStatus", resolved: false }];
		expect(judgeUnit(judged({ edges }))[0]).toContain("UpdateSampleStatus, which does not exist");
	});
	test("a call to a later unit of this run is allowed", () => {
		const edges = [{ from: "Release", target: "Notify", resolved: false }];
		expect(judgeUnit(judged({ edges, planned: ["Notify"] }))).toEqual([]);
	});
	test("a resolved call passes, and another procedure's calls are not this one's", () => {
		expect(judgeUnit(judged({ edges: [{ from: "Release", target: "Sample.Orders.Count", resolved: true }] }))).toEqual([]);
		expect(judgeUnit(judged({ edges: [{ from: "Other", target: "Gone", resolved: false }] }))).toEqual([]);
	});
	test("a call the spec promises must be there, written whole or not", () => {
		expect(judgeUnit(judged({ mustCall: ["IsUsableId"] }))[0]).toContain("says it calls IsUsableId");
		const edges = [{ from: "Release", target: "Regions.IsUsableId", resolved: true }];
		expect(judgeUnit(judged({ mustCall: ["IsUsableId"], edges }))).toEqual([]);
		// The spec may have the script of it wrong: no code could do what that says, so its own name is enough here.
		expect(judgeUnit(judged({ mustCall: ["Region.IsUsableId"], edges }))).toEqual([]);
		// So is that of its script, where the step is linked to a whole script. The category alone is not.
		const inScript = [{ from: "Release", target: "Rain.Regions.IsUsableId", resolved: true }];
		for (const name of ["Regions", "regions", "Rain.Regions", "src/Rain/Regions.ssl"]) expect([name, judgeUnit(judged({ mustCall: [name], edges: inScript }))]).toEqual([name, []]);
		for (const name of ["Rain", "Region", "Usable"]) expect(judgeUnit(judged({ mustCall: [name], edges: inScript }))).toEqual([`The plan doc says it calls ${name}, and it does not.`]);
	});
	test("only new findings count, by kind", () => {
		const old = { code: "a", severity: 2, message: "old", line: 1 };
		expect(judgeUnit(judged({ before: [old], after: [old] }))).toEqual([]);
		const problems = judgeUnit(judged({ before: [old], after: [old, { code: "b", severity: 1, message: "new", line: 9 }] }));
		expect(problems.length).toBe(1);
		expect(problems[0]).toContain("Line 9: b: new");
	});
	test("info-level findings do not stop it", () => {
		expect(judgeUnit(judged({ after: [{ code: "c", severity: 3, message: "style", line: 1 }, { code: "d", severity: 4, message: "hint", line: 1 }] }))).toEqual([]);
	});
	test("a signature that differs from the spec fails", () => {
		expect(judgeUnit(judged({ symbols: [{ name: "Release", parameters: ["sId", "nStatus"] }] }))[0]).toContain("should take (sId), not (sId, nStatus)");
		expect(judgeUnit(judged({ symbols: [{ name: "release", parameters: ["SID"] }] }))).toEqual([]);
		expect(judgeUnit(judged({ symbols: [] }))[0]).toContain("does not define");
	});
	test("rewriting what is already in the script fails", () => {
		expect(judgeUnit(judged({ existing: [{ name: "release", parameters: [] }] }))[0]).toContain("already exists");
	});
	test("going over either size limit fails", () => {
		expect(judgeUnit(judged({ size: { bytes: 60000, codeLines: 3 } }))[0]).toContain("59 KB");
		expect(judgeUnit(judged({ size: { bytes: 100, codeLines: 401 } }))[0]).toContain("401 code lines");
	});
});

describe("a run", () => {
	const make = () => newRun({ hash: "h", model: "ollama/x", prints: {} }, units(), map());
	test("starts with every unit pending, within a token budget", () => {
		const run = make();
		expect(run.units.map((u) => u.status)).toEqual(["pending", "pending", "pending"]);
		expect(run.budget.tokens).toBeGreaterThan(0);
		expect(overBudget(run)).toBe(false);
	});
	test("goes in order", () => {
		const run = make();
		expect(nextUnit(run)!.name).toBe("Mark");
		run.units[0]!.status = "passed";
		expect(nextUnit(run)!.name).toBe("Notify");
	});
	test("carries on past a stuck unit, skipping what waits on it", () => {
		const run = make();
		run.units[0]!.status = "stuck";
		expect(nextUnit(run)!.name).toBe("Notify");
		run.units[1]!.status = "passed";
		expect(nextUnit(run)).toBeNull();
		expect(run.units[2]!.status).toBe("skipped");
		expect(run.units[2]!.problems![0]).toContain("Mark");
	});
	test("ends", () => {
		const run = make();
		for (const u of run.units) u.status = "passed";
		expect(nextUnit(run)).toBeNull();
	});
	test("stops at its budget, tokens or cost", () => {
		const run = newRun({ hash: "h", model: "paid", prints: {} }, units(), map(), { cost: 1, tokens: 100 });
		run.tokens = 100;
		expect(overBudget(run)).toBe(true);
		run.tokens = 0;
		run.cost = 1;
		expect(overBudget(run)).toBe(true);
		run.cost = 0.5;
		expect(overBudget(run)).toBe(false);
	});
	test("survives being saved and read back", () => {
		const run = make();
		run.units[0]!.code = "x";
		expect(JSON.parse(JSON.stringify(run))).toEqual(run);
	});
});

describe("the chart during a run", () => {
	test("a node shows the worst of its units", () => {
		const run = newRun({ hash: "h", model: "m", prints: {} }, [...units(), { name: "Extra", nodes: ["n3"] }], map());
		run.units[0]!.status = "passed";
		run.units[3]!.status = "stuck";
		const statuses = nodeStatuses(run);
		expect(statuses.get("n3")).toBe("stuck");
		expect(statuses.get("n1")).toBe("pending");
		expect(nodeStatuses(null).size).toBe(0);
	});
	test("no success while a node has nothing to show", () => {
		const run = newRun({ hash: "h", model: "m", prints: {} }, units(), map());
		for (const u of run.units) u.status = "passed";
		expect(unbuiltNodes(plan(), run)).toEqual([]);
		run.units[1]!.status = "stuck";
		expect(unbuiltNodes(plan(), run)).toEqual(["Tell the lab"]);
	});
	test("a node the map explains, with no unit, counts as said", () => {
		const p = { ...plan(), nodes: [{ id: "n1", kind: "start" as const, text: "s" }, { id: "n9", kind: "step" as const, text: "Forgotten" }] };
		expect(unbuiltNodes(p, newRun({ hash: "h", model: "m", prints: {} }, [], map()))).toEqual(["Forgotten"]);
	});
});

describe("what must show as a call", () => {
	test("units and chart calls, not built-ins or nonsense", () => {
		expect(requiredCalls(units()[2]!, plan(), units())).toEqual(["Mark", "Notify", "IsUsableId"]);
		expect(requiredCalls({ name: "x", calls: [{ proc: "Mark" }] as any }, plan(), units())).toEqual([]);
		expect(requiredCalls({ name: "x" }, plan(), units())).toEqual([]);
	});

	test("the code behind a step or a decision, and a call to a procedure of the script that is meant is one", () => {
		const nodes = [{ id: "n1", kind: "start", text: "A day", ref: "Rain.Days.Start" }, { id: "n2", kind: "step", text: "Add up the rain", ref: "Rain.Days.DaySum" }, { id: "n3", kind: "decision", text: "Above the mark?", ref: "Rain.Levels.IsAbove" }];
		const linked = { ...plan(), nodes } as Plan;
		const mustCall = requiredCalls({ name: "Report", calls: ["Len", "Rain.Days.Start", "Rain.Days.DaySum", "Rain.Levels.IsAbove"] }, linked, []);
		expect(mustCall).toEqual(["Rain.Days.DaySum", "Rain.Levels.IsAbove"]);
		const calls = (...targets: string[]) => judgeUnit(judged({ mustCall, edges: targets.map((target) => ({ from: "Release", target, resolved: true })) }));
		expect(calls("Rain.Days.DaySum.Of", "Rain.Levels.IsAbove")).toEqual([]);
		expect(calls("Rain.Days.DayList", "Rain.Levels.IsAbove")).toEqual(["The plan doc says it calls Rain.Days.DaySum, and it does not."]);
	});
});

describe("the script a run proposes", () => {
	const built = (over: Partial<BuildUnit>): BuildUnit => ({ name: "U", status: "passed", attempts: 1, code: ":PROCEDURE U;", ...over });
	test("a new one gets the banner, then the units", () => {
		expect(assembleScript(null, "/* banner;\n", [built({})], plan())).toBe("/* banner;\n\n:PROCEDURE U;\n");
	});
	test("an existing one keeps its text, with the units after it", () => {
		expect(assembleScript(":PROCEDURE Old;\n:ENDPROC;\n\n", "/* banner;", [built({})], plan())).toBe(":PROCEDURE Old;\n:ENDPROC;\n\n:PROCEDURE U;\n");
	});
	test("a chart group becomes a region round its units", () => {
		const text = assembleScript(null, "", [built({ name: "A", code: "A;", nodes: ["n2"] }), built({ name: "B", code: "B;", nodes: ["n2"] }), built({ name: "C", code: "C;", nodes: ["n3"] })], plan());
		expect(text).toBe("/* region Validation;\n\nA;\n\nB;\n\n/* endregion;\n\nC;\n");
	});
	test("only what has code goes in", () => {
		expect(assembleScript(null, "", [built({ code: undefined, status: "stuck" }), built({ code: "ok;" })], plan())).toBe("ok;\n");
	});
	test("a unit names its script, or the plan does", () => {
		expect(scriptOf({ name: "x", script: "a.ssl" }, plan())).toBe("a.ssl");
		expect(scriptOf({ name: "x" }, plan())).toBe("Sample/Release.ssl");
		expect(scriptOf({ name: "x" }, { ...plan(), targets: undefined })).toBe("Releaseasample.ssl");
	});
});

describe("an approved spec's file", () => {
	test("gives back its units and map", () => {
		const text = printSpec("# Spec\n```ssl\nx\n```", units(), map(), "abc");
		const read = readSpecFile(text);
		expect(read.units.map((u) => u.name)).toEqual(["Mark", "Notify", "Release"]);
		expect(read.map).toEqual(map());
	});
	test("a hand-edited one that no longer parses gives nothing, not an error", () => {
		expect(readSpecFile("## Units\n```json\n[oops\n```")).toEqual({ units: [], map: [] });
		expect(readSpecFile("no sections")).toEqual({ units: [], map: [] });
	});
});

describe("prompts", () => {
	const unit: BuildUnit = { ...units()[1]!, status: "pending", attempts: 0 };
	test("a unit's carries its steps, notes, what you decided, and what exists", () => {
		const text = unitPrompt(plan(), "THE SPEC TEXT", { ...unit, nodes: ["n3"] }, [{ ...units()[0]!, status: "passed", attempts: 1 }], "CALLABLE");
		for (const part of ["YOUR TASK: build Notify", "Mark released (Inside a transaction.)", "Which table? SAMPLES", "THE SPEC TEXT", "Mark(sId)", "CALLABLE", "no placeholder"]) expect(text).toContain(part);
	});
	test("carries your answer and your reason when there are some", () => {
		const text = unitPrompt(plan(), "s", { ...unit, question: "How?", answer: "By email", feedback: "Too long" }, [], "c");
		for (const part of ["YOU ASKED: How?", "THE USER SAID: By email", "REJECTED THE LAST VERSION: Too long"]) expect(text).toContain(part);
	});
	test("a retry shows the attempt and what is wrong", () => {
		const text = retryPrompt("BASE", "bad code", ["Line 1: x"]);
		for (const part of ["BASE", "bad code", "- Line 1: x"]) expect(text).toContain(part);
		expect(retryPrompt("BASE", null, ["no code"])).not.toContain("YOUR LAST ATTEMPT");
	});
	test("a second opinion gets everything, and is told not to ask for a file", () => {
		const text = reviewPrompt(plan(), "SPEC", [{ path: "a.ssl", text: "CODE" }]);
		for (const part of ["Do not ask for a file", "Tell the lab", "SPEC", "a.ssl", "CODE"]) expect(text).toContain(part);
	});
});

describe("worked examples for the agent", () => {
	test("come from the house's templates, with their placeholders filled in", () => {
		const text = patternsFrom([
			{ label: "RunSQL", group: "Data", body: () => 'RunSQL("${1:UPDATE T SET A = 1}");\n$0' },
			{ label: "Banner", group: "File", body: () => "not this" },
		]);
		expect(text).toContain('RunSQL("UPDATE T SET A = 1");');
		expect(text).not.toContain("$");
		expect(text).not.toContain("Banner");
	});
	test("reach the prompt, with the rule that SQL goes through them", () => {
		const unit: BuildUnit = { name: "U", status: "pending", attempts: 0 };
		expect(unitPrompt(plan(), "s", unit, [], "c", "EXAMPLES")).toContain("EXAMPLES");
		expect(unitPrompt(plan(), "s", unit, [], "c", "EXAMPLES")).toContain("never as a bare statement");
		expect(unitPrompt(plan(), "s", unit, [], "c")).not.toContain("HOW SSL DOES");
	});
	test("the prompt forbids tools, and writing files", () => {
		const text = unitPrompt(plan(), "s", { name: "U", status: "pending", attempts: 0 }, [], "c");
		expect(text).toContain("Do not call any tool");
	});
});

describe("a question in place of an answer", () => {
	test("is found", () => {
		expect(questionIn('<<<QUESTIONS\n[{"question":"Which table?"}]\n>>>QUESTIONS')).toBe("Which table?");
		expect(questionIn('<<<QUESTIONS\n```json\n[{"question":"Which?"}]\n```\n>>>QUESTIONS')).toBe("Which?");
	});
	test("an empty list or none is no question", () => {
		expect(questionIn("<<<QUESTIONS\n[]\n>>>QUESTIONS")).toBeNull();
		expect(questionIn("```ssl\ncode\n```")).toBeNull();
		expect(questionIn("<<<QUESTIONS\nnot json\n>>>QUESTIONS")).toBeNull();
	});
});

describe("a procedure that comes back from the agent alone", () => {
	const at = (start: number, end: number) => ({ start: { line: start }, end: { line: end } });
	const script = "/* Banner;\n\n/* What A does;\n:PROCEDURE A;\n:ENDPROC;\n\n:PROCEDURE B;\n:ENDPROC;\n";
	const tree = [
		{ kind: "banner", range: at(0, 0) },
		{ kind: "docBlock", range: at(2, 2) },
		{ kind: "procedure", name: "A", range: at(3, 4) },
		{ kind: "procedure", name: "B", range: at(6, 7) },
	];

	test("is put where it stands in the script, with all around it as it was", () => {
		const piece = ":PROCEDURE a;\n:RETURN 1;\n:ENDPROC;\n";
		const placed = proceduresInPlace(script, tree, piece, [{ kind: "procedure", name: "a", range: at(0, 2) }]);
		expect(placed).toBe("/* Banner;\n\n/* What A does;\n:PROCEDURE a;\n:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE B;\n:ENDPROC;\n");
		const documented = proceduresInPlace(script, tree, `/* New words;\n${piece}`, [{ kind: "docBlock", range: at(0, 0) }, { kind: "procedure", name: "a", range: at(1, 3) }]);
		expect(documented).toContain("\n/* New words;\n:PROCEDURE a;");
		expect(documented).not.toContain("What A does");
	});

	test("and the banner of the file stays when the reply begins with a comment of its own", () => {
		const start = "/* Banner;\n\n:PROCEDURE A;\n:ENDPROC;\n";
		const piece = "/* What A does;\n:PROCEDURE A;\n:RETURN 1;\n:ENDPROC;\n";
		const placed = proceduresInPlace(start, [{ kind: "banner", range: at(0, 0) }, { kind: "procedure", name: "A", range: at(2, 3) }], piece, [{ kind: "docBlock", range: at(0, 0) }, { kind: "procedure", name: "A", range: at(1, 3) }]);
		expect(placed).toBe(`/* Banner;\n\n${piece}`);
	});

	test("and is not placed when it is the whole script, a new procedure, or more than procedures", () => {
		expect(proceduresInPlace(script, tree, script, tree)).toBeNull();
		// The only procedure of a script that has code of its own before it is not the script.
		const entry = "x := DoProc('A');\n\n:PROCEDURE A;\n:RETURN 1;\n:ENDPROC;\n";
		const alone = ":PROCEDURE A;\n:RETURN 2;\n:ENDPROC;";
		expect(proceduresInPlace(entry, [{ kind: "assignment", range: at(0, 0) }, { kind: "procedure", name: "A", range: at(2, 4) }], alone, [{ kind: "procedure", name: "A", range: at(0, 2) }])).toBe(entry.replace("RETURN 1", "RETURN 2"));
		expect(proceduresInPlace(script, tree, ":PROCEDURE C;\n:ENDPROC;", [{ kind: "procedure", name: "C", range: at(0, 1) }])).toBeNull();
		expect(proceduresInPlace(script, tree, ":DECLARE x;\n:PROCEDURE A;\n:ENDPROC;", [{ kind: "statement", range: at(0, 0) }, { kind: "procedure", name: "A", range: at(1, 2) }])).toBeNull();
	});
});

describe("reworking what the second opinion names", () => {
	const passed = (name: string): BuildUnit => ({ name, status: "passed", code: `:PROCEDURE ${name};\n:RETURN 1;\n:ENDPROC;`, attempts: 1 });
	const run = (review?: string) => {
		const r = newRun({ hash: "h", model: "m", prints: {} }, [], []);
		r.units = [passed("OpenJob"), passed("CloseJob"), { ...passed("Open"), status: "stuck" }];
		r.status = "built";
		r.reviewOf = "x";
		if (review) r.review = review;
		return r;
	};

	test("only passed units named whole are sent back, and none that is in its script already", () => {
		expect(namedByOpinion(run("`openjob` stores the day as a number. Open is fine.")).map((u) => u.name)).toEqual(["OpenJob"]);
		expect(namedByOpinion(run("OpenJobs is a table."))).toEqual([]);
		expect(namedByOpinion(run())).toEqual([]);
		expect(namedByOpinion(run("OpenJob, CloseJob"), (u) => u.name === "OpenJob").map((u) => u.name)).toEqual(["CloseJob"]);
	});

	test("a unit sent back takes the opinion and its own code along, and the opinion is asked for again", () => {
		const r = run("CloseJob closes at the wrong time.");
		sendBackWith(r, namedByOpinion(r));
		const [open, close] = r.units;
		expect(open!.status).toBe("passed");
		expect(close).toMatchObject({ status: "pending", opinion: "CloseJob closes at the wrong time." });
		expect(close!.code).toBeUndefined();
		expect(r.status).toBe("stopped");
		expect(r.review).toBeUndefined();
		expect(r.reviewOf).toBeUndefined();
		const text = unitPrompt(plan(), "s", close!, [], "c");
		expect(text).toContain("may be wrong. Put right what concerns CloseJob");
		expect(text).toContain("THE LAST VERSION:\n```ssl\n:PROCEDURE CloseJob;");
	});

	test("a rejected unit is shown the version that was rejected", () => {
		const text = unitPrompt(plan(), "s", { ...passed("CloseJob"), status: "pending", feedback: "Too long", draft: ":PROCEDURE CloseJob;" }, [], "c");
		expect(text).toContain("REJECTED THE LAST VERSION: Too long");
		expect(text).toContain("THE LAST VERSION:\n```ssl\n:PROCEDURE CloseJob;");
	});
});

describe("what is kept of a second opinion", () => {
	test("the faults, without the walk through the chart", () => {
		expect(opinionIn("Read the limits: done.\n<<<FAULTS\n- OpenJob: stores the day as a number.\n>>>FAULTS")).toBe("- OpenJob: stores the day as a number.");
	});
	test("a line that finds the code right is left out, and with none left it says so", () => {
		const reply = "<<<FAULTS\n- OpenJob: passes the day second. This is correct.\n- CloseJob: closes at Now().\n- SaveJob: takes four, but I cannot confirm this is wrong.\n>>>FAULTS";
		expect(opinionIn(reply)).toBe("- CloseJob: closes at Now().");
		expect(opinionIn("<<<FAULTS\n- OpenJob: the order matches, which is correct.\n>>>FAULTS")).toBe("I found nothing wrong.");
	});
	test("a reply without the block is kept whole", () => {
		expect(opinionIn(" OpenJob looks wrong. ")).toBe("OpenJob looks wrong.");
	});
});

describe("a reply that shows only the block it changed", () => {
	const script = `:PROCEDURE A;\n    bOut := .F.;\n    :IF nA > 0;\n        x := 1;\n    :ELSE;\n\n        /* back in ;\n        n := n + 1;\n        :IF n > nMost;\n            nMost := n;\n            dStart := NIL;\n        :ENDIF;\n        bOut := .F.;\n    :ENDIF;\n:ENDPROC;\n\n:PROCEDURE B;\n    :IF nB > 0;\n        x := 2;\n    :ELSE;\n        x := 3;\n    :ENDIF;\n:ENDPROC;\n`;
	const piece = `:ELSE;\n\n    /* back in ;\n    n := n + 1;\n    :IF n > nMost;\n        nMost := n;\n    :ENDIF;\n    dStart := NIL;\n    bOut := .F.;\n:ENDIF;\n`;

	test("goes where its first and last lines stand, at their indent", () => {
		const placed = linesInPlace(script, piece)!;
		expect(placed).toBe(script.replace("            dStart := NIL;\n        :ENDIF;\n", "        :ENDIF;\n        dStart := NIL;\n"));
		expect(linesInPlace(script.replaceAll("\n", "\r\n"), piece)).toBe(placed.replaceAll("\n", "\r\n"));
	});

	test("goes nowhere when they stand in two places or none, or when it leaves out most of what is between", () => {
		expect(linesInPlace(script, ":IF nC > 0;\nx := 1;\n:ENDIF;")).toBeNull();
		expect(linesInPlace(script + script, piece)).toBeNull();
		expect(linesInPlace(script, ":PROCEDURE A;\n/* as it was ;\n:ENDPROC;")).toBeNull();
		expect(linesInPlace(script, "n := n + 1;")).toBeNull();
	});

	test("several blocks go each to their own place, and a quote of what is wrong gives way to what comes after it", () => {
		const wrong = ":IF n > nMost;\n    nMost := n;\n    dStart := NIL; /* wrong ;\n:ENDIF;";
		const other = "    :IF nB > 0;\n        x := 20;\n    :ELSE;\n        x := 3;";
		const asIs = "n := n + 1;";
		const said = blocksInPlace(script, [], [wrong, asIs, piece, other, ":IF nZ;\ny := 1;\n:ENDIF;"].map((code) => ({ code, tree: [] })))!;
		expect(said.text).toBe(linesInPlace(script, piece)!.replace("x := 2;", "x := 20;"));
		// The quote of what is wrong has a comment the script has not, so it is named too: nothing goes missing without a word.
		expect(said.left).toBe(2);
		expect(blocksInPlace(script, [], [{ code: asIs, tree: [] }])).toBeNull();
	});

	test("two edits a few lines apart are both made, though each brings the lines between them", () => {
		const lines = ["a := 1;", "b := 2;", "c := 3;", "d := 4;", "e := 5;", "f := 6;", "g := 7;", "h := 8;"];
		const edit = (from: number, to: number, change: number) => ({ code: lines.slice(from, to).map((line, n) => (from + n === change ? line.replace(/\d/, "9") : line)).join("\n"), tree: [] });
		const said = blocksInPlace(lines.join("\n"), [], [edit(0, 5, 2), edit(3, 8, 5)])!;
		expect(said).toEqual({ text: lines.join("\n").replace("3", "9").replace("6", "9"), left: 0 });
		// Lines put in before a line that another edit changes: both, in that order.
		const put = blocksInPlace(lines.join("\n"), [], [{ code: "b := 2;\nnew := 0;\nc := 3;\nd := 4;", tree: [] }, edit(1, 5, 2)])!;
		expect(put.text.split("\n").slice(1, 5)).toContain("c := 9;");
	});

	test("an edit whose lines stand in two places is said to be left out, and a quote is not", () => {
		const twice = "x := 1;\ny := 2;\nz := 3;\nq := 0;\nx := 1;\ny := 2;\nz := 3;\nr := 0;\ns := 1;\nt := 2;";
		const placed = "r := 0;\ns := 5;\nt := 2;";
		expect(blocksInPlace(twice, [], [{ code: placed, tree: [] }, { code: "x := 1;\ny := 7;\nz := 3;", tree: [] }])!.left).toBe(1);
		expect(blocksInPlace(twice, [], [{ code: placed, tree: [] }, { code: "x := 1;\ny := 2;", tree: [] }])!.left).toBe(0);
	});

	test("a few lines are not taken for a whole script that has no procedures", () => {
		const nine = Array.from({ length: 9 }, (_, n) => `v${n} := ${n};`).join("\n");
		expect(longAsScript(nine, ":DECLARE a, b, c;\nv0 := 1;\nv1 := 2;")).toBe(false);
		expect(longAsScript(nine, `/* new;\n${nine}\nv9 := 9;`)).toBe(true);
		expect(longAsScript("x := 1;\ny := 2;\nz := 3;", "x := 1;\nz := 3;")).toBe(true);
	});
});
