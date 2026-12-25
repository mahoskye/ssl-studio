// What a model is told, and how much of it (ADR 0073).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sslFunctions, strictFindings } from "../src/bun/tools";
import { SMALL_BUDGET, contextBudget, contextSaid, room } from "../src/shared/contextBudget";
import { callFrom, runDataSource, scriptCallName } from "../src/shared/callPath";
import { STARTER_PACK_ITEMS, fallbackSkillPrompt } from "../src/shared/sslStarterPack";
import { buildTidyPrompt, changedLines, editsIn, followsEnd, scriptsSaid, newFilesIn, procedureOutline } from "../src/view/agent/logic";
import { askedOf, assumedIn, builtInLine, formatSurvey, inPlannedScripts, openQuestions, parseQuestions, planHash, printAssumed, refinePrompt, specPrompt, stillToRead, withAnswers, withoutAssumed } from "../src/view/plan/assist";
import { judgeUnit, reviewPrompt, unitPrompt, type BuildUnit } from "../src/view/plan/build";
import { workFor, workText } from "../src/shared/workContext";
import type { DocFile } from "../src/shared/protocol";
import type { Plan } from "../src/view/plan/model";

const plan: Plan = {
	version: 1,
	title: "Lots",
	targets: ["src/Lots/Expiry.ssl"],
	nodes: [
		{ id: "n1", kind: "start", text: "Start" },
		{ id: "n2", kind: "step", text: "Count the days left", offset: { x: 40, y: 8 } },
	],
	edges: [{ from: "n1", to: "n2", route: { n1: 12 } }],
	groups: [],
};
const unit: BuildUnit = { name: "DaysLeft", script: "src/Lots/Expiry.ssl", parameters: ["aLot"], takes: { aLot: "{sLotId, dExpires}" }, returns: "{nDays, sReason}", nodes: ["n2"], calls: [], status: "pending", attempts: 0 };

describe("how much goes with a question", () => {
	test("a small model, or one whose size is not known, keeps the limits as they were", () => {
		for (const size of [undefined, 0, Number.NaN, -1, 4096, 32_768]) expect(contextBudget(size)).toBe(SMALL_BUDGET);
		expect(room(3500, SMALL_BUDGET)).toBe(3500);
	});

	test("a larger model is sent more, up to what can be read while someone waits", () => {
		const middle = contextBudget(131_072);
		const large = contextBudget(524_288);
		expect(middle.total).toBeGreaterThan(SMALL_BUDGET.total);
		expect(large.total).toBeGreaterThan(middle.total);
		expect(contextBudget(1_048_576).total).toBe(large.total);
		expect(room(3500, large)).toBeGreaterThan(30_000);
	});

	test("a size is said as model pickers say it", () => {
		expect([131_072, 524_288, 1_048_576, 1_000_000, undefined].map(contextSaid)).toEqual(["128K", "512K", "1M", "1M", ""]);
	});
});

describe("the name a script is called by", () => {
	test("the folder under the code folder is its category", () => {
		expect(scriptCallName("src/Lots/Expiry.ssl", "src")).toBe("Lots.Expiry");
		expect(scriptCallName("src\\Lots\\Expiry.srvscr", "src")).toBe("Lots.Expiry");
		expect(scriptCallName("Lots/Expiry.ssl", ".")).toBe("Lots.Expiry");
		expect(scriptCallName("src/Expiry.ssl", "src")).toBe("Expiry");
	});

	test("a procedure, a method and a data source are each called in their own way", () => {
		expect(callFrom("src/Lots/Expiry.ssl", "DaysLeft", "procedure", "src")).toBe('ExecFunction("Lots.Expiry.DaysLeft", {...})');
		expect(callFrom("src/Lots/Lot.ssl", "DaysLeft", "method", "src")).toBe('CreateUdObject("Lots.Lot", {...}):DaysLeft(...)');
		expect(runDataSource("src/Lots/Open.ds", "src")).toBe('RunDS("Lots.Open")');
	});
});

describe("what a prompt says, and in which order", () => {
	test("the survey gives the tables, the data sources, and how a thing is called", () => {
		const said = formatSurvey({
			calls: [{ ref: "DaysLeft", code: ":PROCEDURE DaysLeft;", call: 'ExecFunction("Lots.Expiry.DaysLeft", {...})' }],
			targets: [],
			symbols: [{ name: "IsOpen", file: "src/Lots/Lot.ssl", call: 'ExecFunction("Lots.Lot.IsOpen", {...})', code: ":PROCEDURE IsOpen;" }],
			hits: [],
			callGraph: [],
			sources: [{ file: "src/Lots/Open.ds", call: 'RunDS("Lots.Open")', text: "SELECT LOT_ID" }],
			tables: [{ name: "LOTS", text: "LOT_ID varchar" }],
			otherTables: ["SITES"],
		});
		for (const part of ['ExecFunction("Lots.Expiry.DaysLeft", {...})', 'ExecFunction("Lots.Lot.IsOpen", {...})', 'RunDS("Lots.Open")', "LOT_ID varchar", "SITES", ":PROCEDURE IsOpen;"]) expect(said).toContain(part);
	});

	test("a built-in is given in the language server's words, and an unknown one is left out", () => {
		const hover = "```ssl\nALen(aTarget)\n```\n*Built-in SSL function*\n\n**Returns:** `number` — Number of elements.\n";
		expect(builtInLine(hover)).toBe("ALen(aTarget) returns `number` — Number of elements.");
		expect(builtInLine("")).toBeNull();
	});

	test("two units of one build share the start of their prompt, and each ends with its own task and shape", () => {
		const other = { ...unit, name: "IsOpen", takes: undefined, parameters: ["sLot"], returns: ".T. or .F." };
		const [a, b] = [unit, other].map((u) => unitPrompt(plan, "THE SPEC", u, [], "THE SURVEY", "PATTERNS", "", "", { builtIns: "- ALen(aTarget)", work: "TICKET LOT-1" }));
		const same = [...a!].findIndex((c, i) => c !== b![i]);
		for (const part of ["THE SPEC", "THE SURVEY", "PATTERNS", "- ALen(aTarget)", "TICKET LOT-1"]) {
			expect(a).toContain(part);
			expect(a!.indexOf(part)).toBeLessThan(same);
		}
		expect(a!.slice(a!.indexOf("YOUR TASK:"))).toContain(" *   aLot - {sLotId, dExpires}\n * Returns: {nDays, sReason}\n;\n:PROCEDURE DaysLeft;");
	});

	test("the step that verifies a tidy is shown what was changed, and nothing else to judge", () => {
		const changes = changedLines("a;\nb;\nc;\nd;", "a;\nc;\nd;\ne;");
		expect(changes).toBe("@@ line 2 @@\n  a;\n- b;\n  c;\n@@ line 4 @@\n  d;\n+ e;");
		expect(changedLines("a;\r\nb;", "a;\nb;")).toBe("");
		const prompt = buildTidyPrompt({ step: { skill: "s", title: "s", kind: "report" }, index: 5, fileRel: "a.ssl", noteRel: "a.md", text: "THE FILE", note: "THE NOTE", changes });
		expect(prompt).toContain("- b;");
		expect(prompt).toContain("The diff is all that was changed");
		expect(prompt).toContain("Result: holds (or: needs correction)");
	});

	test("a reply's new files are told from its changes to the open script, and a path that leaves the folder is not one", () => {
		const block = (code: string) => `\`\`\`ssl\n${code}\n\`\`\``;
		const { files, rest } = newFilesIn(`Two things.\n\n**New file:** \`src/A/B.ssl\`\n\n${block("x := 1;")}\n\nAnd here:\n${block("y := 2;")}\nNew file: .\\src\\C.ssl\r\n${block("z := 3;")}`);
		expect(files).toEqual([{ path: "src/A/B.ssl", code: "x := 1;" }, { path: "src/C.ssl", code: "z := 3;" }]);
		expect(rest).toContain("y := 2;");
		expect(rest).not.toContain("x := 1;");
		for (const path of ["../B.ssl", "/etc/B.ssl", "C:\\B.ssl", ".ssl-studio/B.ssl", "a/../../B.ssl", "the script"]) expect(newFilesIn(`New file: ${path}\n${block("x := 1;")}`).files).toEqual([]);
	});

	test("a tidy step's edits are made where their lines stand, or none is made", () => {
		const edit = (search: string, put: string) => `<<<<<<< SEARCH\n${search}\n=======\n${put ? `${put}\n` : ""}>>>>>>> REPLACE\n`;
		const text = "a := 1;\r\nb := 2;\r\n\r\nc := 3;\r\nb := 2;\r\nd := 4;";
		// One replaced, one removed, whether or not a fence is around them, with the line ends of the file.
		expect(editsIn(text, `So:\n\`\`\`ssl\n${edit("a := 1;  ", "a := 9;")}\n${edit("c := 3;\nb := 2;", "")}\`\`\``)).toBe("a := 9;\r\nb := 2;\r\n\r\nd := 4;");
		expect(editsIn(text, edit("c := 3;", "c := 3;\nc := 5;"))).toBe(text.replace("c := 3;", "c := 3;\r\nc := 5;"));
		// Copied without its margin: still that line, and what stays of it keeps the margin.
		expect(editsIn("p;\n\t\tq := 1;\n\tr;", edit("q := 1;\n\tr;", "q := 1;"))).toBe("p;\n\t\tq := 1;");
		// Two places, no place, the same lines twice, an edit without its end: half of a step is not the step.
		expect(editsIn(text, edit("b := 2;", "b := 0;"))).toBeNull();
		expect(editsIn(text, edit("a := 1;", "a := 9;") + edit("z := 1;", ""))).toBeNull();
		expect(editsIn(text, edit("a := 1;\nb := 2;", "a := 9;") + edit("a := 1;", ""))).toBeNull();
		expect(editsIn(text, "<<<<<<< SEARCH\na := 1;\n=======\n")).toBeNull();
		expect(editsIn(text, "UNCHANGED")).toBeUndefined();
		// Faults put right each by itself: the edits that have a place are made, in every place that reads the same.
		expect(editsIn(text, edit("b := 2;", "b := 0;") + edit("z := 1;", "") + edit("a := 1;\nb := 2;", ""), true)).toBe(text.replaceAll("b := 2;", "b := 0;"));
		const asked = (places: boolean) => buildTidyPrompt({ step: { skill: "s", title: "s", kind: "code" }, index: 1, fileRel: "a.ssl", noteRel: "a.md", text, note: null, places });
		expect(asked(true)).toContain("<<<<<<< SEARCH");
		expect(asked(false)).toContain("Reply with the whole file");
	});

	test("a tidy step is told where each procedure stands and where it is called, so it counts no lines", () => {
		const said = procedureOutline(
			[{ name: "GetLimits", startLine: 116, endLine: 132 }, { name: "Unused", startLine: 140, endLine: 150 }],
			[{ target: "getlimits", line: 216 }, { target: "GetLimits", line: 34 }, { target: "Other", line: 5 }],
		);
		expect(said).toContain("- GetLimits: lines 117-133, called in this file at lines 34, 216");
		expect(said).toContain("- Unused: lines 141-151, not called in this file");
		expect(procedureOutline([], [])).toBe("");
		expect(procedureOutline([], [], [{ message: "Variable 'x' is declared but never used", line: 3 }])).toContain("Variable 'x' is declared but never used (line 3)");
		const prompt = buildTidyPrompt({ step: { skill: "s", title: "s", kind: "note" }, index: 0, fileRel: "a.ssl", noteRel: "a.md", text: "THE FILE", note: null, outline: said });
		expect(prompt.indexOf("THE FILE")).toBeLessThan(prompt.indexOf(said));
		expect(prompt.indexOf(said)).toBeLessThan(prompt.indexOf("YOUR TASK"));
	});

	test("the steps of a tidy share the file, which is read once, and end with the step", () => {
		const step = (index: number, skill: string) => buildTidyPrompt({ step: { skill, title: skill, kind: "code" }, index, fileRel: "a.ssl", noteRel: "a.md", text: "THE FILE", note: `note ${index}`, workContext: "THE WORK" });
		const [a, b] = [step(1, "ssl-tidy-guards"), step(2, "ssl-tidy-structure")];
		const same = [...a!].findIndex((c, i) => c !== b![i]);
		expect(a!.indexOf("THE FILE")).toBeLessThan(same);
		expect(a!.indexOf("THE WORK")).toBeLessThan(same);
		expect(a!.lastIndexOf("Run step 2 of 6")).toBeGreaterThan(a!.indexOf("note 1"));
	});

	test("planning is asked last, without where the shapes stand on the canvas", () => {
		for (const text of [refinePrompt(plan, "SURVEY", "THE TICKET"), specPrompt(plan, "SURVEY", { codeLines: 400 }, "THE TICKET")]) {
			expect(text.indexOf("YOUR TASK:")).toBeGreaterThan(text.indexOf("THE TICKET"));
			expect(text).toContain("Count the days left");
			expect(text).not.toContain('"offset"');
			expect(text).not.toContain('"route"');
		}
	});

	test("what it asks to read and already has is not read again, which would cost a turn", () => {
		const told = "TICKET LOT-1: Count\nRELATED TICKETS:\n- LOT-2: Later\nIsOpen in a.ssl:\n:PROCEDURE IsOpen;\n:ENDPROC;\n:PROCEDURE Cut;\n(cut here)\n:PROCEDURE Next;\n:ENDPROC;\nFILE src/a.ssl:\ncode";
		const asked = [{ file: "docs/tickets/LOT-1/LOT-1.md" }, { file: "docs/tickets/LOT-2/LOT-2.md" }, { file: "src/a.ssl" }, { procedure: "Lots.Lot.IsOpen" }, { procedure: "Cut" }, { element: "ALen" }, { element: "LOTS table" }];
		expect(stillToRead(asked, told)).toEqual([{ file: "docs/tickets/LOT-2/LOT-2.md" }, { procedure: "Cut" }, { element: "ALen" }]);
	});

	test("the second opinion is given the ticket and what the project had", () => {
		const text = reviewPrompt(plan, "SPEC", [{ path: "a.ssl", text: "CODE" }], undefined, "THE TABLES: LOTS", "TICKET LOT-1", ["DaysLeft"]);
		expect(text).toContain("THE TABLES: LOTS");
		expect(text).toContain("TICKET LOT-1");
		// It is told what could not be built: else its first point is that.
		expect(text).toContain("known to be missing: DaysLeft.");
	});

	test("a finding quotes its line: the unit's author has not seen the script its number counts in", () => {
		const problems = judgeUnit({
			unit,
			code: ":PROCEDURE DaysLeft;\n:PARAMETERS aLot;\n:ENDPROC;",
			text: "/* the banner;\n:PROCEDURE DaysLeft;\n:PARAMETERS aLot;\nx = 1;\n:ENDPROC;",
			before: [],
			after: [{ line: 4, severity: 1, code: "some_rule", message: "wrong" }],
			existing: [],
			symbols: [{ name: "DaysLeft", parameters: ["aLot"] }],
			edges: [],
			planned: [],
			mustCall: [],
			size: { bytes: 10, codeLines: 3 },
			limits: { bytes: 50_000, codeLines: 400 },
		});
		expect(problems.join("\n")).toContain("In the line `x = 1;`");
	});

	test("the planning skill is there when opencode has none, without the part on file tools", () => {
		expect(fallbackSkillPrompt("ssl-plan")).toContain("Survey before you build");
		expect(fallbackSkillPrompt("ssl-tidy-verify")).not.toContain("Execution mode");
	});
});

describe("a plan doc that assumed something (ADR 0073)", () => {
	const asked = parseQuestions('[{"question":"Which **table**?","node":"n2","answers":["LOTS","SITES"],"assumed":"LOTS,\\n as the ticket says"},{"question":"Who is told?"}]');

	test("an assumption is written into the doc, and read back as the user left it", () => {
		const doc = `# Spec\n\n${printAssumed(asked)}\n\n## Units\n- **Not one** of them`;
		expect(assumedIn(doc)).toEqual([{ question: "Which table?", answer: "LOTS, as the ticket says" }]);
		expect(assumedIn(doc.replace("LOTS, as the ticket says", "SITES"))).toEqual([{ question: "Which table?", answer: "SITES" }]);
		expect(assumedIn(doc.replace(/\n/g, "\r\n"))).toHaveLength(1);
		expect(assumedIn("# Spec\n- **A** b")).toEqual([]);
		// A revision is asked for without the old ones: beside the new ones they were read back as answers to this plan.
		expect(withoutAssumed(`# Spec\r\n\r\nIntro\r\n\r\n${printAssumed([{ question: "Which table?", assumed: "LOTS" }])}\n\n## Units\n\nU1`)).toBe("# Spec\n\nIntro\n\n## Units\n\nU1");
		expect(printAssumed([{ question: "Who is told?" }])).toBe("");
	});

	test("in the plan it is a first answer to choose, or an answer once the doc is approved", () => {
		expect(askedOf(asked)[0]).toEqual({ question: "Which **table**?", node: "n2", suggested: ["LOTS, as the ticket says", "LOTS", "SITES"] });
		const answeredPlan = withAnswers(plan, [{ question: "Which table?", node: "n2", answer: "LOTS" }]);
		expect(openQuestions(answeredPlan)).toEqual([]);
		expect(answeredPlan.decisions).toEqual([{ question: "Which table?", node: "n2", answer: "LOTS" }]);
		expect(planHash(answeredPlan)).not.toBe(planHash(plan));
	});

	test("a unit is written in the script the plan names, not in a second one beside the code folder", () => {
		const scripts = (script: string | undefined, code = "src") => inPlannedScripts([{ name: "U", script }], plan, code)[0]!.script;
		expect(scripts("Lots/Expiry.ssl")).toBe("src/Lots/Expiry.ssl");
		expect(scripts("./src\\Lots\\expiry.ssl")).toBe("src/Lots/Expiry.ssl");
		expect(scripts("Lots/Other.ssl")).toBe("src/Lots/Other.ssl");
		expect(scripts("src/Lots/Other.ssl")).toBe("src/Lots/Other.ssl");
		expect(scripts("Lots/Other.ssl", "")).toBe("Lots/Other.ssl");
		expect(scripts(undefined)).toBeUndefined();
	});
});

describe("the language server's strict check", () => {
	const server = process.env.STARLIMS_LSP || join(import.meta.dir, "..", "vendor", `starlims-lsp${process.platform === "win32" ? ".exe" : ""}`);
	const run = (line: string) => `:PROCEDURE Run;\n:PARAMETERS sLab;\n:DECLARE aRows;\n${line}\n:RETURN {aRows, sLab};\n:ENDPROC;\n`;
	const loop = (last: string) => `:PROCEDURE FirstLate;\n:PARAMETERS aDays;\n:DECLARE i, nFirst;\nnFirst := 0;\n:FOR i := 1 :TO ALen(aDays);\n:IF aDays[i] < 0;\nnFirst := i;\n${last}\n:ENDIF;\n:NEXT;\n:RETURN nFirst;\n:ENDPROC;\n`;

	test("names a variable that nothing declares and a ?marker? with no such name, which the editor's check passes", async () => {
		const found = await strictFindings(server, run('aRows := SQLExecute("SELECT A FROM T WHERE LAB = ?sLabb?", sConn);'));
		expect(found?.map((d) => [d.code, d.line]).sort()).toEqual([["invalid_sql_param", 4], ["undeclared_variable", 4]]);
		expect(await strictFindings(server, run('aRows := SQLExecute("SELECT A FROM T WHERE LAB = ?sLab?");'))).toEqual([]);
		expect(await strictFindings(server, loop(":EXITFOR;"))).toEqual([]);
	});

	test("the server gives the functions there are, with their parameters", async () => {
		const list = (await sslFunctions(server))!.split("; ");
		expect(list).toContain("ALen(aTarget)");
		expect(list.some((f) => f.startsWith("Integer("))).toBe(true);
		expect(list.some((f) => f.startsWith("Int("))).toBe(false);
		expect(list.length).toBeGreaterThan(300);
		expect(await sslFunctions(join(import.meta.dir, "no-such-server"))).toBeNull();
	});

	test("no answer is not a clean one", async () => {
		expect(await strictFindings(join(import.meta.dir, "no-such-server"), loop(":EXITFOR;"))).toBeNull();
	});
});

describe("the commands and rules that come with the app", () => {
	const bodies = STARTER_PACK_ITEMS.filter((i) => i.kind === "prompt" || i.kind === "agent" || i.slug === "ssl-studio-review-format" || i.slug === "ssl-review");

	test("give code back in the one form the app puts in place: each changed place once, or a new file whole", () => {
		for (const item of bodies) expect([item.slug, /unified|one complete fenced|ReviewView-ready/i.test(item.content)]).toEqual([item.slug, false]);
		const rule = bodies.find((i) => i.slug === "ssl-studio-review-format")!.content;
		expect(rule).toContain("begins and ends with two unchanged lines");
		expect(rule).toContain("New file: ");
	});

	test("the ones that look for faults say in what form, and to leave out what is right", () => {
		for (const [slug, words] of [["ssl-review", ["FAULTS", "WORTH CHANGING", "First follow it"]], ["ssl-guards", ["VALUES", "NOT GUARDED", "BREAKS"]], ["ssl-sql-check", ["QUERIES", "FAULTS"]]] as const)
			for (const word of words) expect(bodies.find((i) => i.slug === slug && i.kind === "prompt")!.content).toContain(word);
	});
});

describe("the conversation follows its end", () => {
	test("until somebody scrolls up, and not when it only grew before the scroll event came", () => {
		const at = (scrollTop: number, scrollHeight: number) => ({ scrollTop, scrollHeight, clientHeight: 600 });
		let now = followsEnd(at(1000, 1600), { pinned: true, top: 0 });
		expect(now).toEqual({ pinned: true, top: 1000 });
		// A question came in below: 900 more to scroll, and the event is of the scroll before it.
		now = followsEnd(at(1000, 2500), now);
		expect(now.pinned).toBe(true);
		now = followsEnd(at(700, 2500), now);
		expect(now.pinned).toBe(false);
		now = followsEnd(at(900, 2500), now);
		expect(now.pinned).toBe(false);
		expect(followsEnd(at(1900, 2500), now).pinned).toBe(true);
	});
});

describe("what a question is told of the project", () => {
	test("the scripts there are, those beside the open one first, as many as fit", () => {
		const paths = ["src/A/One.ssl", "src/B/Two.ssl", "src/B/Three.ds"];
		expect(scriptsSaid(paths, "src/B/Two.ssl", 1000).split("\n").slice(1)).toEqual(["- src/B/Three.ds", "- src/B/Two.ssl", "- src/A/One.ssl"]);
		// In a new project a model searched for scripts to go by, a dozen times over.
		expect(scriptsSaid([], "", 1000)).toContain("NO SCRIPTS YET");
		expect(scriptsSaid(paths, "src/B/Two.ssl", 40)).toEndWith("- src/B/Two.ssl\n- … and 1 more, not listed");
	});

	test("the other tickets of the epic, and what done looks like for each, on a model with room", async () => {
		const ticket = (key: string, more: Partial<DocFile> = {}) => ({ path: `docs/${key}.md`, name: `${key}.md`, exists: true, group: "tickets", ticket: key, title: `Title ${key}`, parent: "LOT-1", ...more }) as DocFile;
		const work = workFor([ticket("LOT-1", { parent: undefined }), ticket("LOT-2"), ticket("LOT-3"), ticket("LOT-4", { tickets: ["LOT-3"] })], "LOT-4")!;
		const read = async (path: string) => `# ${path}\n\n## What done looks like\n\n- [ ] ${path} is done\n`;
		const roomy = await workText(work, read, { budget: contextBudget(512_000) });
		expect(roomy).toContain("RELATED TICKETS:\n- LOT-1: Title LOT-1\n- LOT-3: Title LOT-3\n  - [ ] docs/LOT-3.md is done");
		expect(roomy).toContain("OTHER TICKETS OF THE EPIC:\n- LOT-2: Title LOT-2\n  - [ ] docs/LOT-2.md is done");
		const small = await workText(work, read);
		expect(small).not.toContain("docs/LOT-3.md is done");
		expect(small).not.toContain("OTHER TICKETS");
	});
});
