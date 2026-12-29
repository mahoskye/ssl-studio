// What passes between a plan and the agent (planning mode stages 2 and 3):
// prompts, and the reply blocks that come back. Pure, so it can be tested with
// no model. Replies use marker lines rather than fences, since a spec holds
// fences of its own, and parsing is lenient, because models close markers the
// wrong way (docs/spikes/planning-mode.md).
import { CODE_FILE, isNamed, scriptCallName } from "../../shared/callPath";
import { room, type ContextBudget } from "../../shared/contextBudget";
import { scanFencedBlocks } from "../../shared/markdownFences";
import { baseName, isAllowedContextPath, relativeTo } from "../../shared/paths";
import type { DocFile } from "../../shared/protocol";
import { fromBefore } from "../../shared/registryTickets";
import { tablesSaid } from "../../shared/schemaIndex";
import { codeMatchesRef } from "../../shared/workContext";
import type { Edge } from "./build";
import type { Drift, Reading } from "./built";
import { offsetFor, standsOff, type LayoutDirection } from "./chart";
import { codeOf, nextNodeId, nodeDocsOf, nodeLines, parsePlan, planTestsOf, setNodeOffset, type Finding, type NodeKind, type Plan, type PlanEdge, type PlanGroup, type PlanNode, type PlanOffset } from "./model";

// --- reply blocks ----------------------------------------------------------------

const MARKER = /^\s*(<<<|>>>)\s*([A-Z]+)\s*$/;

/** Every `<<<NAME` block in a reply. A block ends at its closer, at the next opener, or at the end. */
export function readBlocks(text: string): Record<string, string> {
	const blocks: Record<string, string> = {};
	let name: string | null = null;
	let lines: string[] = [];
	const close = () => {
		if (name !== null) blocks[name] = lines.join("\n").trim();
		name = null;
		lines = [];
	};
	for (const line of text.split(/\r?\n/)) {
		const m = MARKER.exec(line);
		if (!m) {
			if (name !== null) lines.push(line);
			continue;
		}
		const [, mark, label] = m;
		if (name !== null && label === name) close();
		else if (mark === "<<<") {
			close();
			name = label!;
		} else close();
	}
	close();
	return blocks;
}

/** JSON from a block, with any CommonMark fence a model put round it (safe when JSON strings contain backticks). Null when it does not parse. */
function jsonOf(block: string | undefined): unknown {
	if (!block) return null;
	const fenced = scanFencedBlocks(block);
	const candidates = [
		...fenced.filter((b) => b.lang === "json" || b.lang === "jsonc" || b.lang === "").map((b) => b.code),
		...fenced.filter((b) => b.lang !== "json" && b.lang !== "jsonc" && b.lang !== "").map((b) => b.code),
		block,
	];
	for (const candidate of candidates) {
		try {
			return JSON.parse(candidate.trim());
		} catch {
			// Try next candidate block or raw text.
		}
	}
	return null;
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const listOf = (v: unknown): Record<string, any>[] => (Array.isArray(v) ? v.filter(isObject) : []);

// --- questions, kept in the plan so that no later prompt asks again ---------------

/** `assumed` is what a plan doc was written with, where the agent did not wait for the answer. It is never kept in the plan. */
export type Decision = { question: string; node?: string; answer?: string; suggested?: string[]; assumed?: string };

export const decisionsOf = (plan: Plan): Decision[] =>
	Array.isArray(plan.decisions)
		? plan.decisions.filter((d): d is Decision => isObject(d) && typeof d.question === "string")
		: [];
export const openQuestions = (plan: Plan) =>
	decisionsOf(plan).filter((d) => typeof d.answer !== "string" || !d.answer.trim());

const sameQuestion = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function parseQuestions(block: string | undefined): Decision[] {
	return listOf(jsonOf(block))
		.filter((q) => typeof q.question === "string" && q.question.trim())
		.map((q) => ({
			question: q.question.trim(),
			...(typeof q.node === "string" ? { node: q.node } : {}),
			...(Array.isArray(q.answers) && q.answers.length ? { suggested: q.answers.map(String) } : {}),
			...(typeof q.assumed === "string" && q.assumed.trim() ? { assumed: q.assumed.replace(/\s+/g, " ").trim() } : {}),
		}));
}

/** Questions as the plan keeps them: what was assumed becomes the first answer offered. */
export const askedOf = (questions: Decision[]): Decision[] =>
	questions.map(({ assumed, ...q }) => (assumed ? { ...q, suggested: [...new Set([assumed, ...(q.suggested ?? [])])] } : q));

const ASSUMED = "## Assumed until you say otherwise";

/** The part of a plan doc that says what it assumed: one question to a line, with what was taken. */
export function printAssumed(questions: Decision[]): string {
	const lines = questions.filter((q) => q.assumed).map((q) => `- **${q.question.replace(/\s+/g, " ").replace(/\*\*/g, "")}** ${q.assumed}`);
	return lines.length ? [ASSUMED, "", ...lines].join("\n") : "";
}

/** A plan doc without that part. A doc written anew is given the old one to keep, and what was assumed then has been answered since. */
export const withoutAssumed = (doc: string): string => doc.replace(/\r\n/g, "\n").split(/\n(?=## )/).filter((part) => !part.startsWith(ASSUMED)).join("\n").trim();

/** The assumptions as they stand in a plan doc you approved, your own edits to them too: they are your answers from then on. */
export function assumedIn(doc: string): { question: string; answer: string }[] {
	const part = doc.replace(/\r\n/g, "\n").split(`${ASSUMED}\n`)[1]?.split(/\n## /)[0] ?? "";
	return [...part.matchAll(/^- \*\*(.+?)\*\* +(\S.*)$/gm)].map((m) => ({ question: m[1]!, answer: m[2]!.trim() }));
}

export function addQuestions(plan: Plan, questions: Decision[]): Plan {
	const decisions = [...decisionsOf(plan)];
	for (const q of questions) if (!decisions.some((d) => sameQuestion(d.question, q.question))) decisions.push(q);
	return decisions.length ? { ...plan, decisions } : plan;
}

/** The plan with these questions in it as answered. */
export const withAnswers = (plan: Plan, answers: { question: string; node?: string; answer: string }[]): Plan =>
	answers.reduce((p, a) => answerQuestion(addQuestions(p, [{ question: a.question, ...(a.node ? { node: a.node } : {}) }]), a.question, a.answer), plan);

export function answerQuestion(plan: Plan, question: string, answer: string): Plan {
	return {
		...plan,
		decisions: decisionsOf(plan).map((d) => {
			if (!sameQuestion(d.question, question)) return d;
			const { suggested: _used, ...rest } = d;
			return { ...rest, answer: answer.trim() };
		}),
	};
}

// --- chart suggestions, to accept or decline one by one ---------------------------

export type Suggestion =
	| { type: "node"; key: string; temp: string; node: Pick<PlanNode, "kind" | "text"> & Partial<PlanNode>; why?: string }
	| { type: "edge"; key: string; from: string; to: string; label?: string; why?: string }
	| { type: "remove-edge"; key: string; from: string; to: string; why?: string }
	| { type: "change"; key: string; id: string; text?: string; notes?: string; kind?: NodeKind; why?: string };

const KINDS = new Set<string>(["step", "decision", "call", "end"]);

/** What the agent proposes, kept only where it makes sense against this plan. */
export function parseSuggestions(block: string | undefined, plan: Plan): Suggestion[] {
	const raw = jsonOf(block);
	if (!isObject(raw)) return [];
	const known = new Set(plan.nodes.map((n) => n.id));
	const out: Suggestion[] = [];
	const temps = new Map<string, string>();
	listOf(raw.nodes).forEach((n, i) => {
		if (!KINDS.has(n.kind) || typeof n.text !== "string" || !n.text.trim()) return;
		// The agent's ids are its own: they stand for new nodes until accepted.
		const given = typeof n.id === "string" && n.id && !known.has(n.id) ? n.id : `new${i + 1}`;
		const temp = `new:${given}`;
		temps.set(given, temp);
		out.push({ type: "node", key: temp, temp, node: { kind: n.kind, text: n.text.trim(), ...(typeof n.ref === "string" ? { ref: n.ref } : {}), ...(typeof n.notes === "string" ? { notes: n.notes } : {}) }, why: n.why });
	});
	const end = (id: unknown) => (typeof id !== "string" ? null : temps.get(id) ?? (known.has(id) ? id : null));
	for (const e of listOf(raw.edges)) {
		const [from, to] = [end(e.from), end(e.to)];
		if (from && to && from !== to && !plan.edges.some((x) => x.from === from && x.to === to)) out.push({ type: "edge", key: `edge:${from}>${to}`, from, to, ...(typeof e.label === "string" && e.label ? { label: e.label } : {}), why: e.why });
	}
	for (const e of listOf(raw.remove)) {
		if (plan.edges.some((x) => x.from === e.from && x.to === e.to)) out.push({ type: "remove-edge", key: `remove:${e.from}>${e.to}`, from: e.from, to: e.to, why: e.why });
	}
	for (const c of listOf(raw.changes)) {
		if (!known.has(c.id)) continue;
		const kind = KINDS.has(c.kind) ? (c.kind as NodeKind) : undefined;
		if (typeof c.text !== "string" && typeof c.notes !== "string" && !kind) continue;
		out.push({ type: "change", key: `change:${c.id}`, id: c.id, ...(typeof c.text === "string" ? { text: c.text.trim() } : {}), ...(typeof c.notes === "string" ? { notes: c.notes.trim() } : {}), ...(kind ? { kind } : {}), why: c.why });
	}
	return out;
}

/** Accepts one suggestion. Null when an edge's new node has not been accepted yet. */
export function applySuggestion(plan: Plan, s: Suggestion, ids: Map<string, string>): Plan | null {
	const real = (id: string) => ids.get(id) ?? (id.startsWith("new:") ? null : id);
	switch (s.type) {
		case "node": {
			const id = nextNodeId(plan);
			ids.set(s.temp, id);
			return { ...plan, nodes: [...plan.nodes, { ...s.node, id } as PlanNode] };
		}
		case "edge": {
			const [from, to] = [real(s.from), real(s.to)];
			if (!from || !to || from === to) return null;
			if (!plan.nodes.some((n) => n.id === from) || !plan.nodes.some((n) => n.id === to)) return null;
			if (plan.edges.some((e) => e.from === from && e.to === to)) return plan;
			return { ...plan, edges: [...plan.edges, { from, to, ...(s.label ? { label: s.label } : {}) }] };
		}
		case "remove-edge":
			return { ...plan, edges: plan.edges.filter((e) => e.from !== s.from || e.to !== s.to) };
		case "change":
			return {
				...plan,
				nodes: plan.nodes.map((n) => {
					if (n.id !== s.id) return n;
					return { ...n, ...(s.text ? { text: s.text } : {}), ...(s.notes ? { notes: s.notes } : {}), ...(s.kind ? { kind: s.kind } : {}) };
				}),
			};
	}
}

/** The plan with what is still only proposed, for the chart to draw differently. */
export function previewPlan(plan: Plan, pending: Suggestion[]): Plan {
	const nodes: PlanNode[] = [...plan.nodes];
	const edges: PlanEdge[] = plan.edges.map((e) => (pending.some((s) => s.type === "remove-edge" && s.from === e.from && s.to === e.to) ? { ...e, removing: true } : e));
	for (const s of pending) if (s.type === "node") nodes.push({ ...s.node, id: s.temp, pending: true } as PlanNode);
	for (const s of pending) if (s.type === "edge") edges.push({ from: s.from, to: s.to, ...(s.label ? { label: s.label } : {}), pending: true });
	return { ...plan, nodes, edges };
}

export function describeSuggestion(s: Suggestion, plan: Plan, pending: Suggestion[]): string {
	const name = (id: string) => {
		const node = plan.nodes.find((n) => n.id === id);
		if (node) return `"${node.text}"`;
		const proposed = pending.find((p) => p.type === "node" && p.temp === id);
		return proposed?.type === "node" ? `"${proposed.node.text}"` : id;
	};
	switch (s.type) {
		case "node":
			return `Add ${s.node.kind === "decision" ? "a decision" : s.node.kind === "call" ? "a call" : s.node.kind === "end" ? "an end" : "a step"}: "${s.node.text}"`;
		case "edge":
			return `Connect ${name(s.from)} to ${name(s.to)}${s.label ? ` (${s.label})` : ""}`;
		case "remove-edge":
			return `Disconnect ${name(s.from)} from ${name(s.to)}`;
		case "change":
			return `Change ${name(s.id)}${s.text ? ` to "${s.text}"` : ""}${s.kind ? `, as a ${s.kind}` : ""}${s.notes ? `, noting: ${s.notes}` : ""}`;
	}
}

// --- what the agent asks to read -----------------------------------------------------

export type ContextRequest = { file?: string; procedure?: string; element?: string };

export function parseContext(block: string | undefined): ContextRequest[] {
	return listOf(jsonOf(block))
		.map((c) => ({ ...(typeof c.file === "string" ? { file: c.file } : {}), ...(typeof c.procedure === "string" ? { procedure: c.procedure } : {}), ...(typeof c.element === "string" ? { element: c.element } : {}) }))
		.filter((c) => c.file || c.procedure || c.element)
		.slice(0, 6);
}

/**
 * What it asks to read and was not already told: a ticket or a procedure that stands whole in the prompt, or a name
 * that is no built-in's. Reading those again costs a turn, and the turn that asked is thrown away for it.
 */
export function stillToRead(requests: ContextRequest[], told: string): ContextRequest[] {
	const lit = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return requests.filter((r) => {
		if (r.file) {
			const ticket = /([A-Za-z][A-Za-z0-9]*-\d+)\.md$/.exec(r.file)?.[1];
			return !told.includes(`\nFILE ${r.file}:`) && !(ticket && new RegExp(`^(TICKET|PARENT EPIC) ${lit(ticket)}:`, "im").test(told));
		}
		if (r.procedure) {
			const name = r.procedure.trim().split(".").at(-1) ?? "";
			// Whole: up to its own end, with no other procedure begun before it.
			return !new RegExp(`:PROCEDURE\\s+${lit(name)}\\s*;(?:(?!:PROCEDURE\\b)[\\s\\S])*?:ENDPROC\\b`, "i").test(told);
		}
		return /^[A-Za-z_]\w*$/.test(r.element?.trim() ?? "");
	});
}

export { isAllowedContextPath };

// --- the spec ---------------------------------------------------------------------------

/** `takes` is what each place of an array parameter holds, and `returns` what the caller receives, exactly: units are written one at a time, and two of them agree on a shape only by reading it here. */
export type SpecUnit = { name: string; script?: string; parameters?: string[]; takes?: Record<string, string>; returns?: string; nodes?: string[]; calls?: string[]; lines?: number };
export type NodeMap = { node: string; becomes: string };

export function parseSpec(text: string) {
	const blocks = readBlocks(text);
	const units = (listOf(jsonOf(blocks.UNITS)).filter((u) => typeof u.name === "string" && u.name.trim()) as SpecUnit[]).map((u) =>
		// `nMinutes?` says a parameter may be left out. It is no name, and code that is right would be sent back for it.
		Array.isArray(u.parameters) ? { ...u, parameters: u.parameters.map((p) => String(p).trim().replace(/\?$/, "")) } : u,
	);
	const map = listOf(jsonOf(blocks.MAP)).filter((m) => typeof m.node === "string") as NodeMap[];
	return { spec: blocks.SPEC ?? "", units, map, questions: parseQuestions(blocks.QUESTIONS) };
}

/**
 * Each unit in the script the plan names. A model writes `DueDates/DueRules.ssl` for a target the plan calls
 * `src/DueDates/DueRules.ssl`, and the build then made a second script outside the code folder.
 */
export function inPlannedScripts(units: SpecUnit[], plan: Plan, codeFolder = ""): SpecUnit[] {
	const same = (s: string) => s.replace(/\\/g, "/").replace(/^\.?\//, "");
	const targets = planTargetsOf(plan);
	const code = same(codeFolder).replace(/\/$/, "");
	return units.map((u) => {
		if (typeof u.script !== "string" || !u.script.trim()) return u;
		const script = same(u.script.trim());
		const low = script.toLowerCase();
		const target = targets.find((t) => same(t).toLowerCase() === low) ?? targets.find((t) => same(t).toLowerCase().endsWith(`/${low}`));
		if (target) return { ...u, script: target };
		return code && code !== "." && !low.startsWith(`${code.toLowerCase()}/`) ? { ...u, script: `${code}/${script}` } : { ...u, script };
	});
}

/** Nodes the spec does not say what happens to. A chart's start and end still need saying; what is built and untouched does not. */
export function unaccounted(plan: Plan, units: SpecUnit[], map: NodeMap[], settled: string[] = []): PlanNode[] {
	const said = new Set([...map.map((m) => m.node), ...units.flatMap((u) => u.nodes ?? []), ...settled]);
	return plan.nodes.filter((n) => !said.has(n.id));
}

/** Scripts the spec expects to go over the code-line limit (program decision 0006). */
export function overLimit(plan: Plan, units: SpecUnit[], limit: number): { script: string; lines: number }[] {
	if (!Number.isFinite(limit) || limit <= 0) return [];
	const fallback = planTargetsOf(plan)[0] ?? "the script";
	const totals = new Map<string, number>();
	for (const u of units) {
		if (typeof u.lines !== "number" || !Number.isFinite(u.lines)) continue;
		const script = u.script?.trim() || fallback;
		totals.set(script, (totals.get(script) ?? 0) + u.lines);
	}
	return [...totals].filter(([, lines]) => lines > limit).map(([script, lines]) => ({ script, lines }));
}

/** What the plan says, in the order it says it: each node's words and each way on, and nothing of where they are drawn. */
const meaningOf = (plan: Plan) => [
	plan.title,
	plan.goal,
	plan.nodes.map((n) => [n.id, n.kind, n.text, n.ref ?? "", n.notes ?? ""]),
	plan.edges.map((e) => [e.from, e.to, e.label ?? ""]),
	decisionsOf(plan).map((d) => [d.question, d.answer]),
];

/**
 * The plan as the spec was written from: words and structure, not who answered what when, and not where a node
 * or a wire is drawn: dragging a node must not make the plan doc, the build and the test script out of date. Of
 * a node it takes what `nodePrint` in `built.ts` takes: its kind, words, target and notes. Documents linked to a
 * node are left out there too.
 */
export function planHash(plan: Plan): string {
	return hashText(JSON.stringify(meaningOf(plan)));
}

/** Whether a hash kept in a plan doc, a build run or a recorded test script is of this plan as it now stands. */
export function planHashMatches(stored: string | null | undefined, plan: Plan): boolean {
	return Boolean(stored) && stored === planHash(plan);
}

/**
 * What a test script was written from: the plan, and the business test cases written on it, which the agent is
 * given beside the chart's paths (`testsPrompt`). The cases are not part of `planHash`: a new test case does not
 * make the plan doc or the build out of date, only the script that was written without it.
 */
export function testsHash(plan: Plan): string {
	const cases = planTestsOf(plan).map((t) => [t.id, t.title, t.node ?? "", t.journey ?? 0, t.given ?? "", t.expect ?? "", t.notes ?? ""]);
	return hashText(JSON.stringify([meaningOf(plan), cases]));
}

/** Whether a recorded test script is of this plan and its test cases. */
export function testsHashMatches(stored: string | null | undefined, plan: Plan): boolean {
	return Boolean(stored) && stored === testsHash(plan);
}

export function hashText(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
	return hash.toString(16);
}

/** The spec's file: the words you reviewed, then what later stages read, then which plan it came from. */
export function printSpec(spec: string, units: SpecUnit[], map: NodeMap[], hash: string): string {
	return [spec.trim(), "", "## Units", "", "```json", JSON.stringify(units, null, 2), "```", "", "## What each node becomes", "", "```json", JSON.stringify(map, null, 2), "```", "", `<!-- plan ${hash} -->`, ""].join("\n");
}

export const specHash = (text: string) => /<!-- plan ([0-9a-f]+) -->/.exec(text)?.[1] ?? null;

/** A model's context limit cuts a prompt with no error. Its token count gives it away. */
export function looksCut(promptChars: number, inputTokens: number): boolean {
	if (!inputTokens) return false;
	const limits = [2048, 4096, 8192, 16384, 32768];
	return inputTokens * 6 < promptChars || limits.includes(inputTokens);
}

// --- the survey: what the chart's words may already name ------------------------------

const COMMON = new Set("about above after again also and any are been before being but can could does each else for from has have into its may more must not only other out over should some such than that the their them then there these they this those through under until upon was were what when where which while will with without would your yes no arrives return returns check checks mark marks tell".split(" "));

/** Distinct words in the chart worth searching the workspace for, longest first. */
export function nounsOf(plan: Plan, limit = 8): string[] {
	const words = new Map<string, number>();
	const text = [plan.title, typeof plan.goal === "string" ? plan.goal : "", ...plan.nodes.map((n) => n.text)].join(" ");
	for (const raw of text.split(/[^A-Za-z0-9_]+/)) {
		const word = raw.toLowerCase();
		if (word.length >= 4 && !COMMON.has(word)) words.set(word, (words.get(word) ?? 0) + 1);
	}
	return [...words].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, limit).map(([w]) => w);
}

export type Survey = {
	calls: { ref: string; code: string; call?: string }[];
	targets: { path: string; outline: string | null }[];
	/** `call` is how another script calls it, as it is written: a name and a file left the model to guess, and it guessed `DoProc`. */
	symbols: { name: string; file: string; call?: string; code?: string }[];
	hits: { word: string; file: string; line: number; text: string }[];
	callGraph: string[];
	/** Data sources, whole: how each is run, and what it returns. */
	sources?: { file: string; call: string; text: string }[];
	/** The project's own descriptions of its tables: without them a model guesses at column names, and the guess compiles. */
	tables?: { name: string; text: string }[];
	/** Tables the project describes that did not fit, or that nothing in the chart names. */
	otherTables?: string[];
};

export const MAX_SURVEY_CHARS = 6000;

export function formatSurvey(s: Survey, budget?: ContextBudget): string {
	const most = room(MAX_SURVEY_CHARS, budget);
	const parts: string[] = [];
	if (s.targets.length) parts.push("TARGET SCRIPTS:", ...s.targets.map((t) => (t.outline === null ? `${t.path}: does not exist yet` : `${t.path} holds:\n${t.outline}`)));
	if (s.calls.length) parts.push("WHAT THE CHART CALLS:", ...s.calls.map((c) => `${c.ref}${c.call ? `, called from another script as ${c.call}` : ""}:\n${c.code}`));
	parts.push(...tablesSaid(s));
	if (s.sources?.length) parts.push("DATA SOURCES. Run one rather than write its SQL again:", ...s.sources.map((d) => `${d.call} runs ${d.file}:\n${d.text}`));
	if (s.callGraph.length) parts.push("THEIR CALLERS AND CALLEES:", ...s.callGraph);
	if (s.symbols.length) parts.push("PROCEDURES WHOSE NAMES MATCH THE CHART'S WORDS:", ...s.symbols.map((p) => `${p.name} in ${p.file}${p.call ? `, called from another script as ${p.call}` : ""}${p.code ? `:\n${p.code}` : ""}`));
	if (s.hits.length) parts.push("WHERE THE CHART'S WORDS APPEAR:", ...s.hits.map((h) => `${h.file}:${h.line}: ${h.text}`));
	const text = parts.join("\n") || "Nothing in the workspace matched.";
	return text.length > most ? `${text.slice(0, most)}\n(cut here; ask for more with a CONTEXT block)` : text;
}

/** The built-ins most procedures need. Only their names: what each takes and returns is asked of the language server. */
export const USUAL_BUILT_INS = ["LSelect1", "LSearch", "SQLExecute", "RunSQL", "LimsRecordsAffected", "RunDS", "DoProc", "ExecFunction", "CreateUdObject", "BeginLimsTransaction", "EndLimsTransaction", "RaiseError", "GetLastSSLError", "ClearLastSSLError", "ErrorMes", "LimsTypeEx", "Empty", "ALen", "AAdd", "Today", "Now", "DateAdd", "DateDiff", "DateFromNumbers", "CToD", "LimsString"];

/** One line for a built-in, from the server's words on it: how it is called, and what comes back. Null for a name the server does not know. */
export function builtInLine(said: string): string | null {
	const call = /```ssl\r?\n([\s\S]*?)```/.exec(said)?.[1]?.trim().split(/\r?\n/).at(-1)?.trim();
	if (!call) return null;
	const returns = /\*\*Returns:\*\*\s*([^\n]+)/.exec(said)?.[1]?.trim() ?? "";
	return returns ? `${call} returns ${returns.length > 260 ? `${returns.slice(0, 260).replace(/\s+\S*$/, "")} …` : returns}` : call;
}

// --- prompts ---------------------------------------------------------------------------

const NO_TOOLS = "You are inside SSL Studio. You cannot read, search or write files: everything you need is below, and SSL Studio applies what you return after the user reviews it.";

const answered = (plan: Plan) => {
	const list = decisionsOf(plan).filter((d) => typeof d.answer === "string" && d.answer.trim());
	return list.length ? ["", "THE USER HAS ALREADY DECIDED (do not ask these again):", ...list.map((d) => `- ${d.question} ${d.answer}`)] : [];
};
const planFor = (plan: Plan) => {
	const { decisions: _kept, built: _built, ...rest } = plan;
	// Where the shapes stand on the canvas, and when a test was last run, say nothing of the process.
	return JSON.stringify(rest, (key, value) => (key === "offset" || key === "route" || key === "lastRun" ? undefined : value), 1);
};

export function refinePrompt(plan: Plan, survey: string, extra?: string): string {
	return [
		"PLAN STAGE: refine",
		NO_TOOLS,
		"The user designed a process as a flow chart, in plain words. Do not write code or a spec yet. Find what the chart leaves undecided: missing branches and failure paths, what happens to data, facts about this site that you cannot know. Check it against what already exists, so nothing is built twice.",
		"Reply using only these marker lines, each on its own line, leaving out any block you do not need:",
		"<<<QUESTIONS",
		'a JSON list of what only the user can decide: {"question":"...","node":"n3","answers":["likely answer","another"]}. Ask only what changes the design. Do not guess at this site\'s database or systems: ask. What the plan, the ticket or the tables below already settle is not a question: a column the ticket calls by another name than the table does goes by the table\'s name.',
		">>>QUESTIONS",
		"<<<CHART",
		'JSON with what to change in the chart: {"nodes":[{"id":"a","kind":"step|decision|call|end","text":"plain words","why":"..."}],"edges":[{"from":"n3","to":"a","label":"no","why":"..."}],"remove":[{"from":"n3","to":"n6"}],"changes":[{"id":"n4","text":"...","notes":"...","why":"..."}]}. Edges may name your new ids. To put a node between n3 and n6, remove the edge from n3 to n6 and add one into the new node and one out of it. A decision has an edge out for each answer; a step has one. Plain words, no code.',
		">>>CHART",
		"<<<CONTEXT",
		'a JSON list of what you need to read first: {"file":"Sample/Orders.ssl"}, {"procedure":"Name"} or {"element":"BuiltInName"}. If you ask for context, leave the other blocks out.',
		">>>CONTEXT",
		"",
		"THE PLAN:",
		planFor(plan),
		...answered(plan),
		"",
		"WHAT ALREADY EXISTS, from the language server:",
		survey,
		...(extra ? ["", extra] : []),
		"",
		"YOUR TASK: say what this plan leaves undecided, and what in it disagrees with the ticket or with what already exists (a name, a limit, a unit). Hold each number and each condition against every other place that states it: \"more than 30\" and \"30 or more\" differ at 30. Reply with the marker lines given above, and nothing outside them.",
	].join("\n");
}

export function specPrompt(plan: Plan, survey: string, limits: { codeLines: number }, extra?: string): string {
	return [
		"PLAN STAGE: spec",
		NO_TOOLS,
		"Write the implementation spec a developer would work from, for the flow chart below. Do not write SSL code in it: say what is needed in words, and name no built-in you are not sure exists.",
		`Rules: each script stays under ${limits.codeLines} code lines; split into small scripts rather than exceed it. Reuse what already exists rather than rewriting it. A group in the chart becomes a comment region. Every node of the chart must be accounted for.`,
		"Reply using exactly these marker lines, each on its own line:",
		"<<<SPEC",
		"markdown, some 60 lines, with these sections and no others: Prior art (what already exists, and what you reuse); Procedures (for each: what it does, step by step, and the rule for each decision and each boundary; what it takes and returns stands in UNITS and is not said twice); Data and transactions (the tables and columns by their own names; which built-in function reads or writes them is left to the build, which has the signatures); Error paths (which procedure raises, and which one catches); Test plan (one line for each path through the decisions). Say each thing once.",
		">>>SPEC",
		"<<<UNITS",
		'a JSON list of what to write, a procedure for each job, some 40 lines each at most, callees first and the entry that calls them last: {"name":"...","script":"its path, written as the plan\'s targets write it","parameters":["..."],"takes":{"aSample":"{sId, dReceived}"},"returns":"{bDone, sReason}: .F. and why when it was not released. Raises on a database error","nodes":["n4"],"calls":["..."],"lines":30}. Each unit is written on its own, by someone who sees only this: takes says what each place of an array parameter holds, returns is the exact shape its callers read and what is raised, and a value never means one thing in one case and another in the next; braces mean an array, so a single value is written without them, ".T. when it was closed". A database error is raised to the caller, and never returned as .F. or as a message. Before you reply, follow each writing unit back: every column it writes must reach it as a parameter, from a unit that returns it. lines is your estimate of its code lines.',
		">>>UNITS",
		"<<<MAP",
		'a JSON list saying what becomes of EVERY node, the start and end too: {"node":"n1","becomes":"the parameters of ReleaseSample"}.',
		">>>MAP",
		"<<<QUESTIONS",
		'a JSON list of what only the user can settle, three at most, the ones that change the design first. Leave out what the chart, the ticket, a decision above or the existing code already says, and what a developer would settle alone: {"question":"...","node":"n3","answers":["likely answer","another"],"assumed":"what the spec takes until the user says otherwise"}. Write the spec as you assumed: the user sees each assumption and may change it. Leave "assumed" out only where a wrong one would do harm; the spec then waits for the answer. [] if none, which is usual.',
		">>>QUESTIONS",
		"",
		"THE PLAN:",
		planFor(plan),
		...answered(plan),
		"",
		"WHAT ALREADY EXISTS, from the language server:",
		survey,
		...(extra ? ["", extra] : []),
		"",
		"YOUR TASK: write the spec of this plan. Split the work: reading, deciding and writing are units of their own, none above 40 lines, and the entry only calls them. Reply with the SPEC, UNITS, MAP and QUESTIONS blocks given above, and nothing outside them.",
	].join("\n");
}

// --- plan-to-Mermaid export & surgical Markdown sync (Wave 4.2) ------------------

const MERMAID_RESERVED = new Set([
	"end",
	"subgraph",
	"class",
	"style",
	"click",
	"call",
	"graph",
	"flowchart",
	"direction",
	"linkstyle",
	"classdef",
]);

function makeMermaidIdMapper(prefix: string, taken: Set<string>) {
	const mapped = new Map<string, string>();
	return (raw: string): string => {
		const hit = mapped.get(raw);
		if (hit) return hit;
		let clean = raw.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+|_+$/g, "");
		if (!clean || /^\d/.test(clean) || MERMAID_RESERVED.has(clean.toLowerCase())) {
			clean = `${prefix}_${clean || "x"}`;
		}
		let candidate = clean;
		let suffix = 2;
		while (taken.has(candidate.toLowerCase())) {
			candidate = `${clean}_${suffix++}`;
		}
		taken.add(candidate.toLowerCase());
		mapped.set(raw, candidate);
		return candidate;
	};
}

/** Escapes node/subgraph text cleanly for Mermaid double-quoted labels (including `%` to block `%%{...}%%` directive injection). */
function escapeMermaidLabel(raw: string): string {
	const text = raw.trim();
	if (!text) return "(untitled)";
	return text
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.replace(/\t+/g, " ")
		.replace(/&/g, "&amp;")
		.replace(/\\/g, "#92;")
		.replace(/%/g, "#37;")
		.replace(/\|/g, "#124;")
		.replace(/`{3,}/g, (m) => "#96;".repeat(m.length))
		.replace(/"/g, "#quot;")
		.replace(/'/g, "#39;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\n/g, "<br/>");
}

/** Formats an edge label for Mermaid `-->|...|`, quoting/escaping when punctuation is present (including `%` and `'`). */
function formatMermaidEdgeLabel(raw: string): string {
	const clean = raw.trim().replace(/\r?\n/g, " ").replace(/\s+/g, " ");
	if (!clean) return "";
	if (!/[|"'<>\[\]{}();%\\&]/.test(clean) && !/`{3,}/.test(clean)) return clean;
	const escaped = clean
		.replace(/&/g, "&amp;")
		.replace(/\\/g, "#92;")
		.replace(/%/g, "#37;")
		.replace(/"/g, "#quot;")
		.replace(/'/g, "#39;")
		.replace(/\|/g, "#124;")
		.replace(/`{3,}/g, (m) => "#96;".repeat(m.length))
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
	return `"${escaped}"`;
}

function mermaidNodeDecl(id: string, node: PlanNode): string {
	const label = escapeMermaidLabel(node.text || node.id);
	switch (node.kind) {
		case "start":
		case "end":
			return `${id}(["${label}"])`;
		case "decision":
			return `${id}{"${label}"}`;
		case "call":
			return `${id}[["${label}"]]`;
		default:
			return `${id}["${label}"]`;
	}
}

/**
 * Deterministic Plan-to-Mermaid flowchart generator (`flowchart TD` or `flowchart LR`):
 * emits stage subgraphs for `plan.groups`, shape-accurate nodes (stadium for start/end,
 * diamond `{}` for decisions, subroutine `[[]]` for calls, rectangle `[]` for steps),
 * properly escaped labels, and labeled edges (`-->|label|`).
 */
export function planToMermaid(plan: Plan, direction: "DOWN" | "RIGHT" = "DOWN"): string {
	const lines: string[] = [`flowchart ${direction === "RIGHT" ? "LR" : "TD"}`];
	const taken = new Set<string>();
	const nodeId = makeMermaidIdMapper("node", taken);
	const groupId = makeMermaidIdMapper("stage", taken);
	const validGroupIds = new Set(plan.groups.map((g) => g.id));
	const knownNodeIds = new Set(plan.nodes.map((n) => n.id));

	// Pre-assign deterministic node IDs in plan order.
	for (const n of plan.nodes) nodeId(n.id);

	const ungrouped = plan.nodes.filter((n) => !n.group || !validGroupIds.has(n.group));
	const startUngrouped = ungrouped.filter((n) => n.kind === "start");
	const middleUngrouped = ungrouped.filter((n) => n.kind !== "start" && n.kind !== "end");
	const endUngrouped = ungrouped.filter((n) => n.kind === "end");

	for (const n of startUngrouped) {
		lines.push(`  ${mermaidNodeDecl(nodeId(n.id), n)}`);
	}

	for (const g of plan.groups) {
		const members = plan.nodes.filter((n) => n.group === g.id);
		if (!members.length) continue;
		const gid = groupId(g.id);
		lines.push(`  subgraph ${gid}["${escapeMermaidLabel(g.name || g.id)}"]`);
		for (const n of members) {
			lines.push(`    ${mermaidNodeDecl(nodeId(n.id), n)}`);
		}
		lines.push("  end");
	}

	for (const n of middleUngrouped) {
		lines.push(`  ${mermaidNodeDecl(nodeId(n.id), n)}`);
	}
	for (const n of endUngrouped) {
		lines.push(`  ${mermaidNodeDecl(nodeId(n.id), n)}`);
	}

	for (const e of plan.edges) {
		if (!knownNodeIds.has(e.from) || !knownNodeIds.has(e.to)) continue;
		const from = nodeId(e.from);
		const to = nodeId(e.to);
		const label = typeof e.label === "string" && e.label ? formatMermaidEdgeLabel(e.label) : "";
		lines.push(label ? `  ${from} -->|${label}| ${to}` : `  ${from} --> ${to}`);
	}

	return lines.join("\n");
}

const PLAN_MERMAID_START = "<!-- plan-mermaid:start -->";
const PLAN_MERMAID_END = "<!-- plan-mermaid:end -->";
const PLAN_MERMAID_RE = /(<!--\s*plan-mermaid:start(?:\s+[^>]*)?\s*-->)[\s\S]*?(<!--\s*plan-mermaid:end\s*-->)/;

const PLAN_MERMAID_MARKER_STRIP_RE = /<!--\s*plan-mermaid:(?:start(?:\s+[^>]*)?|end)\s*-->/gi;

function stripPlanMermaidMarkers(text: string): string {
	let prev = text;
	for (;;) {
		const next = prev.replace(PLAN_MERMAID_MARKER_STRIP_RE, "");
		if (next === prev) return next;
		prev = next;
	}
}

/**
 * Surgically updates the Mermaid chart between `<!-- plan-mermaid:start -->` and
 * `<!-- plan-mermaid:end -->` markers in a Markdown spec or ticket (ADR 0002),
 * preserving surrounding prose and CRLF/LF line endings. Appends a `## Flow`
 * section with markers cleanly when none is present yet.
 */
export function syncPlanMermaidInMarkdown(markdown: string, mermaidBlock: string, planName?: string): string {
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	const raw = stripPlanMermaidMarkers(mermaidBlock.trim()).replace(/\r?\n/g, eol);
	const alreadyFenced = /^(`{3,})[^\r\n]*\r?\n[\s\S]*\r?\n\1$/.test(raw);
	let fenced: string;
	if (alreadyFenced) {
		fenced = raw;
	} else {
		let maxTicks = 0;
		for (const m of raw.matchAll(/`+/g)) if (m[0].length > maxTicks) maxTicks = m[0].length;
		const fence = "`".repeat(Math.max(3, maxTicks + 1));
		fenced = `${fence}mermaid${eol}${raw}${eol}${fence}`;
	}

	if (PLAN_MERMAID_RE.test(markdown)) {
		return markdown.replace(PLAN_MERMAID_RE, (_match, open: string, close: string) => `${open}${eol}${fenced}${eol}${close}`);
	}

	const safePlanName = planName
		?.replace(/[\r\n\x00-\x1f\x7f]+/g, " ")
		.replace(/[<>]/g, "")
		.replace(/`/g, "'")
		.trim();
	const heading = safePlanName
		? `## Flow${eol}${eol}_Synced from \`${safePlanName}\`._`
		: "## Flow";
	const section = `${heading}${eol}${eol}${PLAN_MERMAID_START}${eol}${fenced}${eol}${PLAN_MERMAID_END}${eol}`;
	if (!markdown.trim()) return section;
	const sep = markdown.endsWith(`${eol}${eol}`) ? "" : markdown.endsWith(eol) ? eol : `${eol}${eol}`;
	return `${markdown}${sep}${section}`;
}

// --- pure plan validation & lightweight drift helpers (Wave 1.5) -----------------

const normSlash = (p: string) => p.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "").toLowerCase();
const stripCodeExt = (p: string) => p.replace(CODE_FILE, "");
const refLastPart = (ref: string) => stripCodeExt(ref.trim()).split(/[./\\]/).filter(Boolean).at(-1) ?? ref.trim();

/** Extracts normalized non-empty target script paths from `plan.targets`. */
export function planTargetsOf(plan: Plan): string[] {
	if (!Array.isArray(plan.targets)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of plan.targets) {
		const raw = typeof item === "string" ? item : isObject(item) && typeof item.script === "string" ? item.script : "";
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

/** The whole name of a procedure, `Rain.Days.DaySum.Of`, or of a script, from the file it stands in. */
export const nameIn = (script: string, procedure = "") => [scriptCallName(script), procedure].filter(Boolean).join(".");

/**
 * Whether what is called is what a step is linked to: the same name, or a procedure of the script or the class that is
 * linked. Two whole names have to be the same; where one of them has no category or no script, only the rest can be
 * compared. One word alone is a procedure: the script `GaugeLoad` has others besides the one with its name.
 */
export const isCallTo = (called: string, ref: string): boolean => {
	const [to, code] = [called, ref].map((name) => `.${scriptCallName(name)}`.toLowerCase()) as [string, string];
	return to.endsWith(code) || code.endsWith(to) || (/[.\\/]/.test(ref) && to.slice(0, to.lastIndexOf(".")).endsWith(code));
};

/**
 * What a script calls, by whole names. The code has `DoProc("Of")` and `oGauge:Read`, and other scripts have an `Of` or a
 * `Read` too: the server says where each call goes. It looks for a class and a data source by the last name alone, so
 * these have the words that are written, and so has what it did not find.
 */
export const callsIn = <E extends Edge>(edges: readonly E[]): (E & { called: string })[] =>
	edges.map((e) => ({ ...e, called: e.to?.procedure ? nameIn(e.to.script, e.to.procedure) : e.target.slice(e.target.lastIndexOf(":") + 1) }));

export type WorkspaceSymbolHit = { name: string; kind?: number; containerName?: string; path: string };

/**
 * Pure verification of a plan node's `ref` (unqualified procedure, qualified `Script.Proc`
 * or `Category.Script.Proc`, or script/data-source `.ssl`/`.srvscr`/`.ds` path/name)
 * against workspace symbols and files. Rejects mismatched script qualifiers (e.g.
 * `WrongScript.Helper`) while accepting valid `.ds` and script references.
 */
export function refMatchesWorkspace(
	ref: string,
	symbols: readonly WorkspaceSymbolHit[],
	workspaceFiles: readonly string[],
	root?: string | null,
): boolean {
	const raw = ref.trim();
	if (!raw) return false;
	const relOf = (p: string) => normSlash(relativeTo(root, p));
	const codeFiles = workspaceFiles.filter((f) => CODE_FILE.test(f));

	// Explicit path or file extension (e.g. `src/DueDates/Holidays.ds`, `Orders/Helper.ssl`).
	if (raw.includes("/") || raw.includes("\\") || CODE_FILE.test(raw)) {
		const clean = normSlash(raw);
		return codeFiles.some((f) => {
			const rel = relOf(f);
			const full = normSlash(f);
			return rel === clean || full === clean || rel.endsWith(`/${clean}`) || full.endsWith(`/${clean}`) || codeMatchesRef(f, raw, root);
		});
	}

	const parts = raw.split(".").filter(Boolean);
	if (!parts.length) return false;
	const last = parts.at(-1)!.toLowerCase();
	const script = parts.slice(0, -1).join(".");

	// 1. Match workspace symbols (verifying script/category qualifiers when qualified).
	for (const sym of symbols) {
		const symRel = relOf(sym.path);
		if (symRel.startsWith(".ssl-studio/") || symRel.includes("/.ssl-studio/")) continue;
		if (sym.name.toLowerCase() !== last) continue;
		if (!script || isNamed(symRel, script)) return true;
		if (sym.containerName && `.${sym.containerName.trim().replace(/[\\/]/g, ".")}`.toLowerCase().endsWith(`.${script.toLowerCase()}`)) return true;
	}

	// 2. Match script or data source files (e.g. `DueDates.Holidays` -> `src/DueDates/Holidays.ds` or `Orders.GetOpen.ds`).
	for (const f of codeFiles) {
		const fRel = relOf(f);
		if (fRel.startsWith(".ssl-studio/") || fRel.includes("/.ssl-studio/")) continue;
		if (isNamed(fRel, raw)) return true;
	}

	return false;
}

/** Validates `n.ref` on ALL actionable node kinds (`step`, `decision`, `call`). */
export function checkPlanRefs(plan: Plan, known: (ref: string) => boolean): Finding[] {
	return plan.nodes
		.filter((n) => codeOf(n) && !known(codeOf(n)))
		.map((n) => ({
			severity: "warning" as const,
			code: "plan-unresolved-ref",
			message: `Nothing in the workspace is called ${codeOf(n)}.`,
			node: n.id,
		}));
}

export type PlanDocCheckOptions = {
	tickets?: readonly { ticket?: string }[];
	specText?: string | null;
	docs?: readonly Pick<DocFile, "path" | "name" | "group" | "exists" | "ticket">[];
	workspaceFiles?: readonly string[];
	root?: string | null;
};

/** Pure doc/spec/target consistency checks for a plan (ticket, companion spec, `node.docs`, and `plan.targets`). */
export function checkPlanDocs(plan: Plan, options: PlanDocCheckOptions): Finding[] {
	const out: Finding[] = [];
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const tickets = (options.tickets ?? []).filter((t) => Boolean(t.ticket?.trim()));
	// One from before those that are kept here was not mislaid: the project began to keep them later.
	if (ticket && tickets.length > 0 && !tickets.some((t) => t.ticket!.trim().toLowerCase() === ticket.toLowerCase()) && !fromBefore(ticket, tickets.map((t) => t.ticket!))) {
		out.push({
			severity: "warning",
			code: "plan-unknown-ticket",
			message: `Ticket ${ticket} was not found in the project's tickets.`,
			field: "ticket",
		});
	}
	const recorded = options.specText ? specHash(options.specText) : null;
	if (recorded !== null && !planHashMatches(recorded, plan)) {
		out.push({
			severity: "warning",
			code: "plan-stale-spec",
			message: "The companion plan doc is out of sync with the current plan. Write the plan doc again before building.",
		});
	}

	// Validate per-node `docs` links against workspace docs & files.
	if (options.docs !== undefined || options.workspaceFiles !== undefined) {
		const existingDocs = (options.docs ?? []).filter((d) => d.exists);
		const wsFiles = options.workspaceFiles ?? [];
		const docExists = (ref: string): boolean => {
			const clean = normSlash(ref);
			if (!clean) return true;
			const inDocs = existingDocs.some((d) => {
				const rel = normSlash(relativeTo(options.root, d.path));
				const full = normSlash(d.path);
				const name = normSlash(d.name);
				return (
					rel === clean ||
					full === clean ||
					full.endsWith(`/${clean}`) ||
					name === clean ||
					(d.group === "tickets" && d.ticket?.trim().toLowerCase() === clean)
				);
			});
			if (inDocs) return true;
			return wsFiles.some((f) => {
				const rel = normSlash(relativeTo(options.root, f));
				const full = normSlash(f);
				return rel === clean || full === clean || full.endsWith(`/${clean}`);
			});
		};
		for (const n of plan.nodes) {
			for (const ref of nodeDocsOf(n)) {
				if (!docExists(ref)) {
					out.push({
						severity: "warning",
						code: "plan-missing-doc",
						message: `Linked document "${ref}" on "${n.text.trim() || n.id}" was not found in the workspace.`,
						node: n.id,
					});
				}
			}
		}
	}

	// Validate `plan.targets` against workspace files.
	if (options.workspaceFiles !== undefined) {
		const wsFiles = options.workspaceFiles;
		for (const target of planTargetsOf(plan)) {
			const clean = normSlash(target);
			const exists = wsFiles.some((f) => {
				const rel = normSlash(relativeTo(options.root, f));
				const full = normSlash(f);
				return rel === clean || full === clean || full.endsWith(`/${clean}`) || codeMatchesRef(f, target, options.root);
			});
			if (!exists) {
				out.push({
					severity: "warning",
					code: "plan-missing-target",
					message: `Target script "${target}" was not found in the workspace.`,
					field: "targets",
				});
			}
		}
	}

	return out;
}

/**
 * Checks plan stage `groups` against SSL `/* region <Stage>;` markers returned by `starlims-lsp`
 * (Namespace DocumentSymbols, ADR 0003). Flags stages absent from all checked target SSL files.
 */
export function stageRegionDrift(plan: Plan, targetRegions: ReadonlySet<string>, targetScripts: readonly string[]): Drift[] {
	if (!targetScripts.length || !plan.groups.length) return [];
	const known = new Set([...targetRegions].map((r) => r.trim().toLowerCase()));
	const out: Drift[] = [];
	for (const g of plan.groups) {
		const members = plan.nodes.filter((n) => n.group === g.id);
		if (!members.length) continue;
		const wanted = g.name.trim().toLowerCase();
		if (!wanted || known.has(wanted)) continue;
		out.push({
			kind: "orphan",
			unit: g.name,
			node: members[0]!.id,
			severity: "info",
			message: `Stage "${g.name}" has no matching /* region ${g.name}; marker in ${targetScripts.join(", ")}.`,
		});
	}
	return out;
}

/**
 * Lightweight ref/target and stage-region drift check for manually authored plans
 * whose `built.units` is empty. Uses only language-server readings & regions (ADR 0003).
 */
export function manualPlanDrift(
	plan: Plan,
	readings: ReadonlyMap<string, Reading | null>,
	targetRegions?: ReadonlySet<string>,
	checkedTargets: readonly string[] = [],
): Drift[] {
	const out: Drift[] = [];
	if (targetRegions !== undefined && checkedTargets.length > 0) {
		out.push(...stageRegionDrift(plan, targetRegions, checkedTargets));
	}

	const validReadings = [...readings.entries()].filter((entry): entry is [string, Reading] => entry[1] !== null);
	if (!validReadings.length) return out;

	/** The scripts, the procedures in them, and what they call. A name of the same last part in another script is another one. */
	const there = validReadings.flatMap(([script, reading]) => [nameIn(script), ...reading.procedures.map((p) => nameIn(script, p.name)), ...callsIn(reading.edges).map((e) => e.called)]);

	const labelTargets = checkedTargets.length ? checkedTargets.join(", ") : validReadings.map(([p]) => p).join(", ");
	const unitLabel = checkedTargets[0] ?? validReadings[0]![0];
	for (const n of plan.nodes) {
		const ref = codeOf(n);
		if (!ref || there.some((name) => isCallTo(name, ref))) continue;
		out.push({
			kind: "missing-call",
			unit: unitLabel,
			node: n.id,
			severity: "warning",
			message: `The chart's "${n.text.trim() || n.id}" references ${ref}, which is neither defined nor called in ${labelTargets}.`,
		});
	}

	return out;
}

// --- Mermaid-to-Plan import (Wave 4.4) -------------------------------------------

type MermaidShape = "bare" | "rect" | "round" | "diamond" | "circle" | "stadium" | "subroutine";

const MERMAID_OPENERS: readonly { open: string; close: string; shape: MermaidShape }[] = [
	{ open: "(((", close: ")))", shape: "circle" },
	{ open: "((", close: "))", shape: "circle" },
	{ open: "([", close: "])", shape: "stadium" },
	{ open: "[[", close: "]]", shape: "subroutine" },
	{ open: "{{", close: "}}", shape: "diamond" },
	{ open: "[(", close: ")]", shape: "rect" },
	{ open: "[/", close: "/]", shape: "rect" },
	{ open: "[\\", close: "\\]", shape: "rect" },
	{ open: "[/", close: "\\]", shape: "rect" },
	{ open: "[\\", close: "/]", shape: "rect" },
	{ open: "[", close: "]", shape: "rect" },
	{ open: "{", close: "}", shape: "diamond" },
	{ open: "(", close: ")", shape: "round" },
];

function isEscapedAt(s: string, index: number): boolean {
	let slashes = 0;
	for (let k = index - 1; k >= 0 && s[k] === "\\"; k--) slashes++;
	return (slashes & 1) === 1;
}

function unescapeMermaidLabel(raw: string): string {
	let s = raw.trim();
	if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
		s = s.slice(1, -1);
	}
	return s
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/\\([\\"])/g, "$1")
		.replace(/#quot;/gi, '"')
		.replace(/&quot;/gi, '"')
		.replace(/(?:&#|(?<!&amp;)#)124;/gi, "|")
		.replace(/(?:&#|(?<!&amp;)#)96;/gi, "`")
		.replace(/(?:&#|(?<!&amp;)#)92;/gi, "\\")
		.replace(/(?:&#|(?<!&amp;)#)37;/gi, "%")
		.replace(/(?:&#|(?<!&amp;)#)39;/gi, "'")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&amp;/gi, "&")
		.trim();
}

function stripMermaidComment(line: string): string {
	let inQuote = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (ch === '"' && !isEscapedAt(line, i)) {
			inQuote = !inQuote;
			continue;
		}
		if (!inQuote && ch === "%" && line[i + 1] === "%") {
			return line.slice(0, i);
		}
	}
	return line;
}

/**
 * Where the closing bracket of a shape stands whose words begin at `from`; -1 where there is none. A bracket among the
 * words has its own. So the words of a shape that was left open do not run on into the next step, up to the bracket there.
 */
function closingBracket(src: string, from: number, open: string, close: string): number {
	let within = 0;
	for (let at = from; at < src.length; at++) {
		if (!within && src.startsWith(close, at)) return at;
		if ("[({".includes(src[at]!) && open.includes(src[at]!)) within++;
		else if (within && "])}".includes(src[at]!) && close.includes(src[at]!)) within--;
	}
	return -1;
}

/** The shape that opens at `at`, with its words; null where none does, or where it is not closed on this line. */
function readMermaidShape(src: string, at: number): { shape: MermaidShape; text: string; next: number } | null {
	for (const spec of MERMAID_OPENERS) {
		if (!src.startsWith(spec.open, at)) continue;
		const bodyStart = at + spec.open.length;
		let j = bodyStart;
		if (src[j] === '"') {
			j++;
			while (j < src.length) {
				if (src[j] === '"' && !isEscapedAt(src, j)) {
					j++;
					break;
				}
				j++;
			}
			while (j < src.length && /\s/.test(src[j]!)) j++;
			if (src.startsWith(spec.close, j)) return { shape: spec.shape, text: unescapeMermaidLabel(src.slice(bodyStart, j)), next: j + spec.close.length };
		}
		const closeAt = closingBracket(src, bodyStart, spec.open, spec.close);
		if (closeAt >= 0) return { shape: spec.shape, text: unescapeMermaidLabel(src.slice(bodyStart, closeAt)), next: closeAt + spec.close.length };
	}
	return null;
}

/** The bar that closes the label whose first bar stands at `at`; -1 where there is none. */
function closingBar(src: string, at: number): number {
	let inQuote = false;
	for (let k = at + 1; k < src.length; k++) {
		if (src[k] === '"' && !isEscapedAt(src, k)) inQuote = !inQuote;
		else if (!inQuote && src[k] === "|") return k;
	}
	return -1;
}

function splitMermaidStatements(line: string): string[] {
	const out: string[] = [];
	let inQuote = false;
	let start = 0;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (ch === '"' && !isEscapedAt(line, i)) {
			inQuote = !inQuote;
			continue;
		}
		if (inQuote) continue;
		// A semicolon among the words of a shape or of an arrow is one of them, and ends nothing.
		const wordsEnd = ((/[-=]/.test(ch) ? readMermaidArrow(line, i) : readMermaidShape(line, i))?.next ?? 0) - 1;
		if (wordsEnd > i) {
			i = wordsEnd;
			continue;
		}
		if (ch !== ";") continue;
		// Do not split on HTML/Mermaid entities like `&lt;`, `&gt;`, `#quot;`, `#124;`, `#96;`, `#92;`, `&#39;`.
		const before = line.slice(start, i);
		if (/(?:&[A-Za-z0-9#]+|#[A-Za-z0-9]+)$/.test(before)) continue;
		const piece = before.trim();
		if (piece) out.push(piece);
		start = i + 1;
	}
	const tail = line.slice(start).trim();
	if (tail) out.push(tail);
	return out;
}

/** What a flowchart says of its looks, or of a click on it: a plan has no such thing. A step may still be called "style", as in `style[Choose one]`. */
const MERMAID_SKIP_LINE = /^(?:(?:classDef|class|style|linkStyle|click|direction)\s+[^\s<=.~&-]|acc(?:Title|Descr)\s*[:{])/i;

type ParsedMermaidAtom = { id: string; shape?: MermaidShape; text?: string };

/** Reads one Mermaid node reference (`id` + optional shape/label + optional `:::class`) starting at `pos`. */
function readMermaidAtom(src: string, start: number): { atom: ParsedMermaidAtom; next: number } | null {
	let i = start;
	while (i < src.length && /\s/.test(src[i]!)) i++;
	if (i >= src.length || !/[A-Za-z0-9_]/.test(src[i]!)) return null;
	let idEnd = i + 1;
	while (idEnd < src.length) {
		const ch = src[idEnd]!;
		if (ch === "-") {
			const nextCh = src[idEnd + 1];
			if (nextCh === "-" || nextCh === "." || nextCh === ">") break;
			idEnd++;
			continue;
		}
		if (ch === ".") {
			const nextCh = src[idEnd + 1];
			if (nextCh === "." || nextCh === "-") break;
			idEnd++;
			continue;
		}
		if (/[A-Za-z0-9_]/.test(ch)) {
			idEnd++;
			continue;
		}
		break;
	}
	const id = src.slice(i, idEnd);
	if (MERMAID_RESERVED.has(id.toLowerCase()) && idEnd < src.length && /\s/.test(src[idEnd]!)) {
		return null;
	}
	i = idEnd;

	const drawn = readMermaidShape(src, i);
	if (drawn) i = drawn.next;

	// Skip optional `:::className` class shorthand.
	const clsMatch = /^:::[A-Za-z0-9_-]+/.exec(src.slice(i));
	if (clsMatch) i += clsMatch[0].length;

	return { atom: { id, shape: drawn?.shape, text: drawn?.text }, next: i };
}

function readMermaidNodeGroup(src: string, start: number): { atoms: ParsedMermaidAtom[]; next: number } | null {
	const first = readMermaidAtom(src, start);
	if (!first) return null;
	const atoms = [first.atom];
	let i = first.next;
	while (true) {
		let j = i;
		while (j < src.length && /\s/.test(src[j]!)) j++;
		if (src[j] !== "&") break;
		const more = readMermaidAtom(src, j + 1);
		if (!more) break;
		atoms.push(more.atom);
		i = more.next;
	}
	return { atoms, next: i };
}

/** Reads a Mermaid edge operator (`-->`, `-->|label|`, `-- label -->`, `-.->`, `==>`, `---`) at `start`. */
function readMermaidArrow(src: string, start: number): { label?: string; next: number } | null {
	let i = start;
	while (i < src.length && /\s/.test(src[i]!)) i++;
	const rest = src.slice(i);

	// 1. The words between the two halves of an arrow: `-- text -->`, `-. text .->`, `== text ==>`. One such sign alone is
	// one of the words, as in "re-read", "3.5 m" and "depth > 5".
	const inlinePatterns = [
		/^--(?!\s*>)\s+((?:[^-\n]|-(?![->]))+?)\s+--+>/,
		/^--(?!\s*>)\s+((?:[^-\n]|-(?![->]))+?)\s+---/,
		/^-\.\s+((?:[^.\n]|\.(?!-))+?)\s+\.-+>/,
		/^==(?!\s*>)\s+((?:[^=\n]|=(?![=>]))+?)\s+==+>/,
	];
	for (const re of inlinePatterns) {
		const m = re.exec(rest);
		if (m) {
			return { label: unescapeMermaidLabel(m[1]!), next: i + m[0].length };
		}
	}

	// 2. Standard arrows optionally followed by `|label|`
	const arrowRe = /^(?:<)?(?:--+>|---+|-\.+->|-\.+-|==+>|===+|--+[ox]|[ox]--+[ox]?)/;
	const am = arrowRe.exec(rest);
	if (!am) return null;
	i += am[0].length;
	let j = i;
	while (j < src.length && /\s/.test(src[j]!)) j++;
	const close = src[j] === "|" ? closingBar(src, j) : -1;
	if (close >= 0) {
		const label = unescapeMermaidLabel(src.slice(j + 1, close));
		return { ...(label ? { label } : {}), next: close + 1 };
	}
	return { next: i };
}

/** A line of a flowchart that the plan has not, or not whole: its number in the text it was read from, and what it says. */
export type UnreadLine = { line: number; text: string };

/** The end of the notice of an import: which lines were not understood. Of many, the first few. */
export function unreadLinesSaid(unread: readonly UnreadLine[]): string {
	if (!unread.length) return "";
	if (unread.length === 1) return ` Line ${unread[0]!.line} was not understood.`;
	const shown = unread.slice(0, unread.length > 6 ? 5 : 6).map((each) => String(each.line));
	const last = unread.length > shown.length ? `${unread.length - shown.length} more` : shown.pop()!;
	return ` Lines ${shown.join(", ")} and ${last} were not understood.`;
}

export const mermaidToPlan = (mermaidSource: string, title?: string): Plan | null => readMermaid(mermaidSource, title)?.plan ?? null;

/**
 * Pure parser converting a Mermaid `flowchart TD|LR|TB|RL` or `graph` diagram
 * (with optional `subgraph` stages, shapes `[step]`, `{decision}`, `((start/end))`,
 * `([call])` / `(["start/end"])`, `[[call]]`, and labeled edges `A -->|label| B`)
 * into a valid SSL Studio `Plan`. Returns `null` for non-flowchart or empty input.
 * What it could not take over is not left out in silence: `unread` has those lines. `begins` is the line that says what
 * it is: a fence and front matter may stand above it.
 *
 * A plan has arrows between steps alone. One to a subgraph goes to the step that the subgraph begins with, one from it
 * comes from the step it ends with: those that no arrow within it leads to, or from. Where there is none or more than one
 * the chart does not say which is meant, and the line is among those not understood.
 */
export function readMermaid(mermaidSource: string, title?: string): { plan: Plan; begins: string; unread: UnreadLine[] } | null {
	if (typeof mermaidSource !== "string" || !mermaidSource.trim()) return null;
	// Unwrap outer Markdown ```mermaid (or longer ````mermaid) fence when pasted with fences.
	const fenceRe = /(?:^|\n)[ \t]*(`{3,})(?:mermaid)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1(?=[ \t]*(?:\r?\n|$))/i;
	const fenced = fenceRe.exec(mermaidSource);
	const body = (fenced ? fenced[2]! : mermaidSource).replace(/\r\n?/g, "\n");
	/** How many lines stand before it: the fence, and what is above that. */
	const above = fenced ? mermaidSource.slice(0, mermaidSource.indexOf("\n", fenced.index + fenced[0].indexOf("`")) + 1).split("\n").length - 1 : 0;

	const bodyLines = body.split("\n");
	const rawLines = bodyLines.map((l) => stripMermaidComment(l).trim());
	let headerIdx = rawLines.findIndex((l) => l.length > 0);
	// Front matter says how the chart looks, and what it is called.
	if (rawLines[headerIdx] === "---") {
		const ends = rawLines.indexOf("---", headerIdx + 1);
		headerIdx = ends < 0 ? -1 : rawLines.findIndex((l, li) => li > ends && l.length > 0);
	}
	const header = /^(?:flowchart|graph)(?:\s+(?:TD|TB|LR|RL|BT))?\s*(?:;|$)/i.exec(rawLines[headerIdx] ?? "");
	if (!header) return null;
	// The first steps may stand on the same line.
	rawLines[headerIdx] = rawLines[headerIdx]!.slice(header[0].length).trim();

	type DraftNode = { id: string; text: string; shape: MermaidShape; group?: string; explicitGroup: boolean; hasLabel: boolean };
	const nodeMap = new Map<string, DraftNode>();
	const nodeOrder: string[] = [];
	const groups: PlanGroup[] = [];
	const groupById = new Map<string, PlanGroup>();
	const autoGroupIds = new Set<string>();
	let nextAutoGroup = 1;
	const groupStack: string[] = [];
	/** The subgraphs by the names that arrows have for them, and those that a subgraph stands in. */
	const stages = new Map<string, PlanGroup>();
	const outerOf = new Map<string, string | undefined>();
	let edges: PlanEdge[] = [];
	const edgeLabels = new Map<string, string>();
	const lineOf = new Map<PlanEdge, number>();
	/** The lines that were not understood, by their place in the chart. */
	const unread = new Set<number>();

	const ensureNode = (atom: ParsedMermaidAtom, currentGroup: string | undefined, explicit: boolean) => {
		let entry = nodeMap.get(atom.id);
		if (!entry) {
			entry = {
				id: atom.id,
				text: atom.text || atom.id,
				shape: atom.shape ?? "bare",
				...(currentGroup ? { group: currentGroup } : {}),
				explicitGroup: Boolean(currentGroup) && explicit,
				hasLabel: atom.text !== undefined,
			};
			nodeMap.set(atom.id, entry);
			nodeOrder.push(atom.id);
		} else {
			if (atom.shape && (entry.shape === "bare" || !entry.hasLabel)) {
				entry.shape = atom.shape;
			}
			if (atom.text !== undefined && (!entry.hasLabel || entry.text === entry.id)) {
				entry.text = atom.text || atom.id;
				entry.hasLabel = true;
			}
			if (currentGroup) {
				if (!entry.group) {
					entry.group = currentGroup;
					entry.explicitGroup = explicit;
				} else if (explicit && !entry.explicitGroup) {
					entry.group = currentGroup;
					entry.explicitGroup = true;
				} else if (explicit && entry.group === currentGroup) {
					entry.explicitGroup = true;
				}
			}
		}
		return entry;
	};

	const parseSubgraph = (stmt: string): PlanGroup => {
		const rest = stmt.replace(/^subgraph\s+/i, "").trim();
		// Form 1: `subgraph id["Label"]` or `subgraph id[Label]`
		const idBracket = /^([A-Za-z0-9_-]+)\s*\[([\s\S]+)\]$/.exec(rest);
		if (idBracket) {
			const id = idBracket[1]!;
			const name = unescapeMermaidLabel(idBracket[2]!) || id;
			const existing = groupById.get(id);
			if (existing) return existing;
			const g: PlanGroup = { id, name };
			groupById.set(id, g);
			groups.push(g);
			return g;
		}
		// Form 2: `subgraph "Label"` or `subgraph Plain Label`
		const label = unescapeMermaidLabel(rest) || `Stage ${groups.length + 1}`;
		while (groupById.has(`g${nextAutoGroup}`) || nodeMap.has(`g${nextAutoGroup}`)) nextAutoGroup++;
		const id = `g${nextAutoGroup++}`;
		autoGroupIds.add(id);
		const g: PlanGroup = { id, name: label };
		groupById.set(id, g);
		groups.push(g);
		return g;
	};

	/** Takes over what a statement of a line says; false when it says more than was taken over. */
	const take = (stmt: string, li: number): boolean => {
		if (MERMAID_SKIP_LINE.test(stmt)) return true;
		if (/^end$/i.test(stmt)) {
			groupStack.pop();
			return true;
		}
		if (/^subgraph\b/i.test(stmt)) {
			const stage = parseSubgraph(stmt);
			// With no name of its own it goes by its title, if that is one word.
			const called = /^subgraph\s+([\w-]+)\s*(?:\[|$)/i.exec(stmt)?.[1] ?? stage.name;
			if (!/\s/.test(called) && !stages.has(called)) stages.set(called, stage);
			if (!outerOf.has(stage.id)) outerOf.set(stage.id, groupStack.at(-1));
			groupStack.push(stage.id);
			return true;
		}

		const currentGroup = groupStack.at(-1);
		const firstGroup = readMermaidNodeGroup(stmt, 0);
		if (!firstGroup) return false;
		const hasArrow = readMermaidArrow(stmt, firstGroup.next) !== null;
		for (const a of firstGroup.atoms) ensureNode(a, currentGroup, !hasArrow || a.shape !== undefined);

		let whole = true;
		let prevAtoms = firstGroup.atoms;
		let pos = firstGroup.next;
		while (pos < stmt.length) {
			const arrow = readMermaidArrow(stmt, pos);
			if (!arrow) break;
			const nextGroup = readMermaidNodeGroup(stmt, arrow.next);
			if (!nextGroup) break;
			for (const a of nextGroup.atoms) ensureNode(a, currentGroup, a.shape !== undefined);
			for (const srcAtom of prevAtoms) {
				for (const dstAtom of nextGroup.atoms) {
					const key = `${srcAtom.id}>${dstAtom.id}`;
					// A plan has one arrow from a step to another, and none to itself.
					if (srcAtom.id === dstAtom.id || edgeLabels.has(key)) {
						if (edgeLabels.get(key) !== (arrow.label ?? "")) whole = false;
						continue;
					}
					edgeLabels.set(key, arrow.label ?? "");
					const edge: PlanEdge = { from: srcAtom.id, to: dstAtom.id, ...(arrow.label ? { label: arrow.label } : {}) };
					lineOf.set(edge, li);
					edges.push(edge);
				}
			}
			prevAtoms = nextGroup.atoms;
			pos = nextGroup.next;
		}
		return whole && !stmt.slice(pos).trim();
	};

	for (let li = headerIdx; li < rawLines.length; li++) {
		// A description for a screen reader may have lines of its own.
		if (/^accDescr\s*\{/i.test(rawLines[li]!)) {
			while (li < rawLines.length - 1 && !rawLines[li]!.includes("}")) li++;
		} else if (!splitMermaidStatements(rawLines[li]!).map((stmt) => take(stmt, li)).every(Boolean)) unread.add(li);
	}

	// What goes by the name of a subgraph and has no shape of its own is no step, but that subgraph. The inner ones come first:
	// what an arrow to one of them leads to is within the outer one as well.
	const outerCount = (id: string | undefined): number => (id === undefined ? 0 : 1 + outerCount(outerOf.get(id)));
	const isIn = (id: string | undefined, stage: string): boolean => id !== undefined && (id === stage || isIn(outerOf.get(id), stage));
	const named = [...stages].filter(([name]) => nodeMap.get(name)?.shape === "bare").sort(([, a], [, b]) => outerCount(b.id) - outerCount(a.id));
	for (const [name] of named) nodeMap.delete(name), nodeOrder.splice(nodeOrder.indexOf(name), 1);
	for (const [name, stage] of named) {
		const steps = nodeOrder.filter((id) => isIn(nodeMap.get(id)!.group, stage.id));
		const within = edges.filter((edge) => steps.includes(edge.from) && steps.includes(edge.to));
		const only = (end: "from" | "to") => {
			const [step, ...others] = steps.filter((id) => !within.some((edge) => edge[end] === id));
			return others.length ? undefined : step;
		};
		const [first, last] = [only("to"), only("from")];
		edges = edges.flatMap((edge) => {
			if (edge.from !== name && edge.to !== name) return [edge];
			const [from, to] = [edge.from === name ? last : edge.from, edge.to === name ? first : edge.to];
			const key = `${from}>${to}`;
			if (from === undefined || to === undefined || from === to || (edgeLabels.get(key) ?? edge.label ?? "") !== (edge.label ?? "")) return unread.add(lineOf.get(edge)!), [];
			if (edgeLabels.has(key)) return [];
			edgeLabels.set(key, edge.label ?? "");
			const moved = { ...edge, from, to };
			lineOf.set(moved, lineOf.get(edge)!);
			return [moved];
		});
	}

	if (!nodeOrder.length) return null;

	// Deterministically disambiguate any auto-generated group IDs that collide with nodes declared later.
	for (const g of groups) {
		if (!autoGroupIds.has(g.id) || !nodeMap.has(g.id)) continue;
		const oldId = g.id;
		while (groupById.has(`g${nextAutoGroup}`) || nodeMap.has(`g${nextAutoGroup}`)) nextAutoGroup++;
		const freshId = `g${nextAutoGroup++}`;
		groupById.delete(oldId);
		g.id = freshId;
		groupById.set(freshId, g);
		for (const d of nodeMap.values()) {
			if (d.group === oldId) d.group = freshId;
		}
	}

	const inDeg = new Map<string, number>();
	const outDeg = new Map<string, number>();
	for (const id of nodeOrder) {
		inDeg.set(id, 0);
		outDeg.set(id, 0);
	}
	for (const e of edges) {
		outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
		inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
	}

	const hasNaturalStart = nodeOrder.some((id) => {
		const shape = nodeMap.get(id)!.shape;
		return (shape === "circle" || shape === "stadium") && (inDeg.get(id) ?? 0) === 0 && (outDeg.get(id) ?? 0) > 0;
	});
	const looksLikeCallRef = (text: string) => /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(text.trim());

	let assignedStart = false;
	const nodes: PlanNode[] = nodeOrder.map((id) => {
		const d = nodeMap.get(id)!;
		const ins = inDeg.get(id) ?? 0;
		const outs = outDeg.get(id) ?? 0;
		let kind: NodeKind;
		switch (d.shape) {
			case "diamond":
				kind = "decision";
				break;
			case "subroutine":
				kind = "call";
				break;
			case "circle":
				if (ins === 0 && outs > 0) kind = "start";
				else if (outs === 0 && ins > 0) kind = "end";
				else if (/^(end|done|finish|return|stop|exit)\b/i.test(d.text)) kind = "end";
				else if (!assignedStart) kind = "start";
				else kind = "end";
				break;
			case "stadium":
				if (ins === 0 && outs > 0) kind = "start";
				else if (outs === 0 && ins > 0) kind = "end";
				else if (/^(start|begin|receive|entry)\b/i.test(d.text)) kind = "start";
				else if (/^(end|done|finish|return|stop|exit)\b/i.test(d.text)) kind = "end";
				else if (ins > 0 && outs > 0) {
					kind = !assignedStart && !hasNaturalStart && !looksLikeCallRef(d.text) ? "start" : "call";
				} else if (!assignedStart) kind = "start";
				else kind = "end";
				break;
			default:
				kind = "step";
				break;
		}
		if (kind === "start") assignedStart = true;
		const ref = kind === "call" ? d.text.split("\n")[0]!.trim() || d.id : undefined;
		return {
			id: d.id,
			kind,
			text: d.text,
			...(ref ? { ref } : {}),
			...(d.group ? { group: d.group } : {}),
		};
	});

	const usedGroups = new Set(nodes.map((n) => n.group).filter(Boolean));
	const keptGroups = groups.filter((g) => usedGroups.has(g.id));

	const plan: Plan = {
		version: 1,
		title: title?.trim() || "Imported Flowchart",
		groups: keptGroups,
		nodes,
		edges,
	};
	return { plan, begins: bodyLines[headerIdx]!.trim(), unread: [...unread].sort((a, b) => a - b).map((li) => ({ line: above + li + 1, text: bodyLines[li]!.trim() })) };
}

// --- pure Plan multi-select, align, distribute & copy/paste helpers (Wave 4.4) ---

export type NodeRect = { id: string; x: number; y: number; width: number; height: number; drawn?: { x: number; y: number } };
export type AlignAction = "left" | "center" | "top" | "distribute-h" | "distribute-v";
export type PlanClipboard = {
	nodes: PlanNode[];
	edges: PlanEdge[];
	/** Optional source plan identity (path/URI) to prevent cross-plan group-ID collisions. */
	sourcePlanPath?: string;
	/** The stages of what was copied, as they were: found again by their names in another plan. */
	groups?: PlanGroup[];
	/** The tests of each step, by their ids. A step that is taken out leaves its tests behind without it. */
	tests?: Record<string, string[]>;
};

/** Returns IDs of all nodes whose bounding box intersects the selection marquee rectangle. */
export function marqueeNodeIds(
	boxes: readonly NodeRect[],
	rect: { x: number; y: number; width: number; height: number },
): string[] {
	const x1 = rect.width >= 0 ? rect.x : rect.x + rect.width;
	const y1 = rect.height >= 0 ? rect.y : rect.y + rect.height;
	const x2 = x1 + Math.abs(rect.width);
	const y2 = y1 + Math.abs(rect.height);
	return boxes
		.filter((b) => b.x + b.width >= x1 && b.x <= x2 && b.y + b.height >= y1 && b.y <= y2)
		.map((b) => b.id);
}

/**
 * Whether a press that began a marquee was dragged at all, in screen pixels. A Shift+click begins a marquee too,
 * and one that never moved is the click's to handle: a marquee of no size selects the node under the pointer, and
 * the click that followed then took that node out again, so Shift+click left nothing selected.
 */
export function marqueeMoved(start: { x: number; y: number }, end: { x: number; y: number }): boolean {
	return Math.hypot(end.x - start.x, end.y - start.y) > 4;
}

/**
 * Shift+click on a node: it joins what is selected, or leaves it if it was there, and nothing else changes.
 * `lead` is the node the text cursor goes to: the one added, or one that is left.
 */
export function toggleSelection(current: ReadonlySet<string>, id: string): { ids: Set<string>; lead: string | null } {
	const ids = new Set(current);
	if (ids.has(id)) ids.delete(id);
	else ids.add(id);
	return { ids, lead: ids.has(id) ? id : ([...ids][0] ?? null) };
}

/**
 * The line to put the text cursor back on after an edit made from the chart, so that the selection stays where
 * it was. The chart's selection is the node on the cursor's line, and the cursor does not hold its line through an
 * edit of several lines (an auto-layout, a nudge of several nodes): the editor leaves it at one end of what was
 * replaced, on another node's line. Null when nothing was selected, or the node is no longer in the plan.
 */
export function lineToKeep(text: string, plan: Plan, lead: string | null | undefined): number | null {
	return lead ? (nodeLines(text, plan).get(lead) ?? null) : null;
}

/** Applies one delta `(dx, dy)` to every node in `ids`, producing a single clean Plan update. */
export function batchOffsetPlanNodes(
	plan: Plan,
	ids: ReadonlySet<string>,
	dx: number,
	dy: number,
	dir: LayoutDirection = "DOWN",
	drawn?: (id: string) => { x: number; y: number } | undefined,
): Plan {
	if (!ids.size || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) return plan;
	let next = plan;
	for (const node of plan.nodes) {
		if (!ids.has(node.id)) continue;
		const cur = standsOff(node.offset, dir, drawn?.(node.id));
		const offset: PlanOffset = {
			x: Math.round(cur.x + dx),
			y: Math.round(cur.y + dy),
			...(dir === "RIGHT" ? { dir: "RIGHT" } : {}),
		};
		next = setNodeOffset(next, node.id, offset);
	}
	return next;
}

/** Aligns or evenly distributes selected nodes by adjusting their sparse `offset` fields (ADR 0002). */
export function alignPlanNodes(
	plan: Plan,
	selectedIds: ReadonlySet<string>,
	boxes: readonly NodeRect[],
	action: AlignAction,
	dir: LayoutDirection = "DOWN",
): Plan {
	const picked = boxes.filter((b) => selectedIds.has(b.id));
	if (picked.length < 2) return plan;
	const deltas = new Map<string, { dx: number; dy: number }>();

	if (action === "left") {
		const targetX = Math.min(...picked.map((b) => b.x));
		for (const b of picked) deltas.set(b.id, { dx: targetX - b.x, dy: 0 });
	} else if (action === "center") {
		const minX = Math.min(...picked.map((b) => b.x));
		const maxX = Math.max(...picked.map((b) => b.x + b.width));
		const targetCx = (minX + maxX) / 2;
		for (const b of picked) deltas.set(b.id, { dx: targetCx - (b.x + b.width / 2), dy: 0 });
	} else if (action === "top") {
		const targetY = Math.min(...picked.map((b) => b.y));
		for (const b of picked) deltas.set(b.id, { dx: 0, dy: targetY - b.y });
	} else if (action === "distribute-h") {
		if (picked.length < 3) return plan;
		const sorted = [...picked].sort((a, b) => a.x + a.width / 2 - (b.x + b.width / 2));
		const first = sorted[0]!;
		const last = sorted.at(-1)!;
		const middleWidth = sorted.slice(1, -1).reduce((sum, b) => sum + b.width, 0);
		const freeSpace = last.x - (first.x + first.width) - middleWidth;
		if (freeSpace >= 0) {
			const gap = freeSpace / (sorted.length - 1);
			let cursor = first.x + first.width + gap;
			for (let i = 1; i < sorted.length - 1; i++) {
				const b = sorted[i]!;
				deltas.set(b.id, { dx: cursor - b.x, dy: 0 });
				cursor += b.width + gap;
			}
		} else {
			const startCx = first.x + first.width / 2;
			const step = (last.x + last.width / 2 - startCx) / (sorted.length - 1);
			for (let i = 1; i < sorted.length - 1; i++) {
				const b = sorted[i]!;
				deltas.set(b.id, { dx: startCx + step * i - (b.x + b.width / 2), dy: 0 });
			}
		}
	} else if (action === "distribute-v") {
		if (picked.length < 3) return plan;
		const sorted = [...picked].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2));
		const first = sorted[0]!;
		const last = sorted.at(-1)!;
		const middleHeight = sorted.slice(1, -1).reduce((sum, b) => sum + b.height, 0);
		const freeSpace = last.y - (first.y + first.height) - middleHeight;
		if (freeSpace >= 0) {
			const gap = freeSpace / (sorted.length - 1);
			let cursor = first.y + first.height + gap;
			for (let i = 1; i < sorted.length - 1; i++) {
				const b = sorted[i]!;
				deltas.set(b.id, { dx: 0, dy: cursor - b.y });
				cursor += b.height + gap;
			}
		} else {
			const startCy = first.y + first.height / 2;
			const step = (last.y + last.height / 2 - startCy) / (sorted.length - 1);
			for (let i = 1; i < sorted.length - 1; i++) {
				const b = sorted[i]!;
				deltas.set(b.id, { dx: 0, dy: startCy + step * i - (b.y + b.height / 2) });
			}
		}
	}

	let next = plan;
	for (const [id, d] of deltas) {
		if (Math.abs(d.dx) < 0.5 && Math.abs(d.dy) < 0.5) continue;
		const node = plan.nodes.find((n) => n.id === id);
		if (!node) continue;
		const cur = standsOff(node.offset, dir, boxes.find((b) => b.id === id)?.drawn);
		const offset: PlanOffset = {
			x: Math.round(cur.x + d.dx),
			y: Math.round(cur.y + d.dy),
			...(dir === "RIGHT" ? { dir: "RIGHT" } : {}),
		};
		next = setNodeOffset(next, id, offset);
	}
	return next;
}

/** Captures the selected nodes and their internal edges into an immutable clipboard payload. */
export function copyPlanSelection(plan: Plan, ids: ReadonlySet<string>, sourcePlanPath?: string): PlanClipboard | null {
	const nodes = plan.nodes.filter((n) => ids.has(n.id) && !n.pending);
	if (!nodes.length) return null;
	const keptIds = new Set(nodes.map((n) => n.id));
	const edges = plan.edges.filter((e) => keptIds.has(e.from) && keptIds.has(e.to) && !e.pending && !e.removing);
	const groups = plan.groups.filter((g) => nodes.some((n) => n.group === g.id));
	const tests: Record<string, string[]> = Object.create(null);
	for (const { id, node } of planTestsOf(plan)) if (typeof node === "string" && keptIds.has(node)) (tests[node] ??= []).push(id);
	return {
		nodes: nodes.map((n) => ({ ...n, ...(n.docs ? { docs: [...n.docs] } : {}), ...(n.offset ? { offset: { ...n.offset } } : {}) })),
		edges: edges.map((e) => {
			const { route: _oldRoute, pending: _p, removing: _r, ...restEdge } = e;
			return { ...restEdge, from: e.from, to: e.to, ...(typeof e.label === "string" && e.label ? { label: e.label } : {}) };
		}),
		...(sourcePlanPath ? { sourcePlanPath } : {}),
		...(groups.length ? { groups: groups.map((g) => ({ ...g })) } : {}),
		...(Object.keys(tests).length ? { tests } : {}),
	};
}

/**
 * Pastes copied nodes and internal edges with fresh IDs. Back into the plan they were copied from, each keeps its
 * stage and stands a little off where its original was nudged to.
 *
 * Its stage, that is, while the plan still has it: the stage with the id and the name it was copied under. A
 * stage's id is free again once the stage has lost its last step, and the next stage made takes it. Going by the
 * id alone, a step copied from "Validation" and pasted after that had happened landed in whichever stage held
 * the id by then. When the stage is not there any more, the step goes where one from another plan would.
 *
 * Into another plan, nothing of the first plan's layout comes along. A stage's id means something only in its
 * own plan, so a step joins the stage of the same name where the other plan has one, and stands outside every
 * stage otherwise: the stage itself is not copied, as a frame is not on a whiteboard when only what is in it
 * was. Its offset is left behind as well, since that is a distance from where the first plan's layout had put
 * it: the steps are laid out as any new loose step is, and the chart selects them and pans to the first.
 */
export function pastePlanSelection(
	plan: Plan,
	clip: PlanClipboard,
	dir: LayoutDirection = "DOWN",
	shift = 36,
	targetPlanPath?: string,
): { plan: Plan; pastedIds: string[] } {
	if (!clip.nodes.length) return { plan, pastedIds: [] };
	const idMap = new Map<string, string>();
	const stageNames = new Map(plan.groups.map((g) => [g.id, g.name]));
	const groupByName = new Map(plan.groups.map((g) => [g.name.trim().toLowerCase(), g.id]));
	const samePlan = !clip.sourcePlanPath || !targetPlanPath || clip.sourcePlanPath === targetPlanPath;
	let alreadyHasStart = plan.nodes.some((n) => n.kind === "start");
	let working: Plan = { ...plan, nodes: [...plan.nodes], edges: [...plan.edges] };
	const pastedIds: string[] = [];
	// Beside the originals, where any of them is still there to be covered.
	const beside = clip.nodes.some((src) => plan.nodes.some((n) => n.id === src.id)) ? shift : 0;

	for (const src of clip.nodes) {
		// What was cut is put back as what it was: its code, its tests and its documents go by its number.
		const freshId = samePlan && ![...working.nodes, ...working.groups].some((each) => each.id === src.id) ? src.id : nextNodeId(working);
		idMap.set(src.id, freshId);
		pastedIds.push(freshId);
		const curOff = offsetFor(src.offset, dir);
		const nextOffset: PlanOffset | null = samePlan && (curOff.x + beside || curOff.y + beside)
			? {
					x: Math.round(curOff.x + beside),
					y: Math.round(curOff.y + beside),
					...(dir === "RIGHT" ? { dir: "RIGHT" } : {}),
				}
			: null;
		const docs = nodeDocsOf(src);
		const kind: NodeKind = src.kind === "start" && alreadyHasStart ? "step" : src.kind;
		if (kind === "start") alreadyHasStart = true;

		let resolvedGroup: string | undefined;
		if (typeof src.group === "string" && src.group) {
			const copied = clip.groups?.find((g) => g.id === src.group);
			const copiedName = copied?.name;
			if (samePlan && copiedName !== undefined && stageNames.get(src.group) === copiedName) {
				resolvedGroup = src.group;
			} else if (copiedName) {
				resolvedGroup = groupByName.get(copiedName.trim().toLowerCase());
				// The stage went with the last step that was cut out of it, and comes back with the first.
				if (!resolvedGroup && freshId === src.id && !working.groups.some((g) => g.id === src.group)) {
					working = { ...working, groups: [...working.groups, { ...copied! }] };
					stageNames.set(src.group, copiedName);
					resolvedGroup = src.group;
				}
			}
		}

		const {
			id: _id,
			kind: _kind,
			text: _text,
			ref: _ref,
			group: _group,
			notes: _notes,
			docs: _docs,
			offset: _offset,
			pending: _pending,
			...srcRest
		} = src;
		const clone: PlanNode = {
			...srcRest,
			id: freshId,
			kind,
			text: src.text,
			...(typeof src.ref === "string" && src.ref ? { ref: src.ref } : {}),
			...(resolvedGroup ? { group: resolvedGroup } : {}),
			...(typeof src.notes === "string" && src.notes ? { notes: src.notes } : {}),
			...(docs.length ? { docs } : {}),
			...(nextOffset ? { offset: nextOffset } : {}),
		};
		working = { ...working, nodes: [...working.nodes, clone] };
		// Its tests, too, where they are of no other step by now.
		const its = freshId === src.id ? clip.tests?.[src.id] : undefined;
		if (its && Array.isArray(working.tests)) working = { ...working, tests: working.tests.map((t) => (isObject(t) && t.node === undefined && its.includes(t.id as string) ? { ...t, node: freshId } : t)) as Plan["tests"] };
	}

	const newEdges: PlanEdge[] = [];
	for (const e of clip.edges) {
		const from = idMap.get(e.from);
		const to = idMap.get(e.to);
		if (!from || !to) continue;
		const { from: _f, to: _t, label: _l, route: _r, pending: _p, removing: _rm, ...edgeRest } = e;
		newEdges.push({ ...edgeRest, from, to, ...(typeof e.label === "string" && e.label ? { label: e.label } : {}) });
	}
	return { plan: { ...working, edges: [...working.edges, ...newEdges] }, pastedIds };
}

/** What was copied on a chart last, for a paste on any chart. */
let copiedSteps: PlanClipboard | null = null;

/**
 * Copy on a chart: the steps, with the plan they are copied from. The plan is asked for here, where it cannot be
 * left out. The chart used to call `copyPlanSelection` and `pastePlanSelection` itself, without it, so a paste
 * into another plan was taken for a paste back into the same one, and a step went into whichever stage there
 * happened to have the id its own stage had in the plan it came from. Null when there is nothing to copy; what
 * was copied before then stays.
 */
export function copySteps(plan: Plan, ids: ReadonlySet<string>, planPath: string): PlanClipboard | null {
	const clip = copyPlanSelection(plan, ids, planPath);
	if (clip) copiedSteps = clip;
	return clip;
}

export const hasCopiedSteps = (): boolean => copiedSteps !== null;

/** Paste on a chart: what was copied last, into this plan. Null when nothing has been copied. */
export function pasteSteps(plan: Plan, planPath: string, dir: LayoutDirection = "DOWN"): { plan: Plan; pastedIds: string[] } | null {
	return copiedSteps ? pastePlanSelection(plan, copiedSteps, dir, 36, planPath) : null;
}

// --- Plan node lookup for Call Graph -> Plan jumps (Wave 4.4) --------------------

/**
 * Locates the 1-based JSON line number of the first node in `planText` whose
 * `ref` or `built.units` matches `scriptPath` and optional `procName`.
 */
export function findMatchingPlanNodeLine(
	planText: string,
	scriptPath: string,
	procName?: string,
	root?: string | null,
	displayPath?: string | null,
): number | null {
	const { plan } = parsePlan(planText);
	if (!plan) return null;
	const lines = nodeLines(planText, plan);
	const procLower = procName?.trim().toLowerCase() ?? "";
	const scriptStem = stripCodeExt(baseName(scriptPath)).toLowerCase();

	const rawBuilt = isObject(plan.built) && Array.isArray(plan.built.units) ? (plan.built.units as Record<string, any>[]) : [];

	const firstNodeLine = (ids: unknown): number | null => {
		if (!Array.isArray(ids)) return null;
		for (const id of ids) {
			if (typeof id === "string") {
				const ln = lines.get(id);
				if (ln) return ln;
			}
		}
		return null;
	};

	const refMatchesProc = (ref: string): boolean => {
		const trimmed = ref.trim();
		if (!trimmed || !procLower) return false;
		const tail = refLastPart(trimmed).toLowerCase();
		if (tail !== procLower && trimmed.toLowerCase() !== procLower) return false;
		const parts = trimmed.split(".").filter(Boolean);
		if (parts.length <= 1) return true;
		const scriptPart = parts.slice(0, -1).join(".");
		return codeMatchesRef(scriptPath, scriptPart, root, displayPath) || parts.slice(0, -1).some((p) => p.toLowerCase() === scriptStem);
	};

	const refMatchesScript = (ref: string): boolean => {
		const trimmed = ref.trim();
		if (!trimmed) return false;
		if (codeMatchesRef(scriptPath, trimmed, root, displayPath)) return true;
		const parts = trimmed.split(".").filter(Boolean);
		if (parts.some((p) => p.toLowerCase() === scriptStem)) return true;
		return false;
	};

	// 1. Exact built unit matching procedure (+ script when specified)
	if (procLower) {
		for (const u of rawBuilt) {
			if (typeof u?.name !== "string" || u.name.toLowerCase() !== procLower) continue;
			if (typeof u.script === "string" && u.script && !codeMatchesRef(scriptPath, u.script, root, displayPath)) continue;
			const ln = firstNodeLine(u.nodes);
			if (ln) return ln;
		}
		// 2. Node ref matching procedure
		for (const n of plan.nodes) {
			if (n.ref && refMatchesProc(n.ref)) {
				const ln = lines.get(n.id);
				if (ln) return ln;
			}
		}
	}

	// 3. Any built unit on this script
	for (const u of rawBuilt) {
		if (typeof u?.script === "string" && u.script && codeMatchesRef(scriptPath, u.script, root, displayPath)) {
			const ln = firstNodeLine(u.nodes);
			if (ln) return ln;
		}
	}

	// 4. Any node ref targeting this script
	for (const n of plan.nodes) {
		if (n.ref && refMatchesScript(n.ref)) {
			const ln = lines.get(n.id);
			if (ln) return ln;
		}
	}

	return null;
}

// --- Scoped Agent brief builders (Wave 1.8) --------------------------------------

/** Builds a clean, scoped Agent prompt to implement or rebuild one flowchart step. */
export function buildStepAgentDraft(
	plan: Plan,
	nodeId: string,
	opts?: {
		planLabel?: string;
		codeUnits?: readonly { name: string; script: string }[];
		driftItems?: readonly Drift[];
	},
): string {
	const node = plan.nodes.find((n) => n.id === nodeId);
	if (!node) return "";
	const groupName = node.group ? plan.groups.find((g) => g.id === node.group)?.name : undefined;
	const byId = new Map(plan.nodes.map((n) => [n.id, n]));
	const incoming = plan.edges
		.filter((e) => e.to === nodeId)
		.map((e) => {
			const from = byId.get(e.from);
			const label = e.label ? ` [${e.label}]` : "";
			return `- ${from?.text.trim() || e.from}${label} -> this step`;
		});
	const outgoing = plan.edges
		.filter((e) => e.from === nodeId)
		.map((e) => {
			const to = byId.get(e.to);
			const label = e.label ? ` [${e.label}]` : "";
			return `- this step${label} -> ${to?.text.trim() || e.to}`;
		});
	const linkedDocs = nodeDocsOf(node);
	const targets = planTargetsOf(plan);
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const relevantDrift = (opts?.driftItems ?? []).filter(
		(d) => d.node === nodeId || (opts?.codeUnits ?? []).some((u) => u.name.toLowerCase() === d.unit.toLowerCase()),
	);

	const parts: string[] = [
		`${opts?.codeUnits?.length ? "Update / rebuild" : "Implement"} the STARLIMS SSL code for step "${node.text.trim() || node.id}" (${node.kind}) in plan "${plan.title || opts?.planLabel || "Plan"}".`,
	];
	if (ticket) parts.push(`Ticket: ${ticket}`);
	if (groupName) parts.push(`Stage: ${groupName}`);
	if (node.ref?.trim()) parts.push(`Referenced procedure / script: ${node.ref.trim()}`);
	if (targets.length) parts.push(`Target scripts: ${targets.join(", ")}`);
	if (opts?.codeUnits?.length) {
		parts.push(`Linked built units: ${opts.codeUnits.map((u) => `${u.name} (${u.script})`).join(", ")}`);
	}
	if (node.notes?.trim()) parts.push("", "Step notes:", node.notes.trim());
	if (linkedDocs.length) parts.push("", "Linked docs:", ...linkedDocs.map((d) => `- ${d}`));
	if (incoming.length || outgoing.length) {
		parts.push("", "Flowchart neighbors:", ...incoming, ...outgoing);
	}
	if (relevantDrift.length) {
		parts.push("", "Current drift findings:", ...relevantDrift.map((d) => `- [${d.severity}] ${d.message}`));
	}
	return parts.join("\n");
}

/** Builds a clean, scoped Agent prompt to implement or rebuild one flowchart stage. */
export function buildStageAgentDraft(
	plan: Plan,
	groupId: string,
	opts?: { planLabel?: string; driftItems?: readonly Drift[] },
): string {
	const group = plan.groups.find((g) => g.id === groupId);
	if (!group) return "";
	const members = plan.nodes.filter((n) => n.group === groupId);
	const targets = planTargetsOf(plan);
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const memberIds = new Set(members.map((m) => m.id));
	const stageDrift = (opts?.driftItems ?? []).filter((d) => (d.node && memberIds.has(d.node)) || d.unit.toLowerCase() === group.name.toLowerCase());

	const parts: string[] = [
		`Implement or update the STARLIMS SSL code for stage "${group.name}" in plan "${plan.title || opts?.planLabel || "Plan"}".`,
	];
	if (ticket) parts.push(`Ticket: ${ticket}`);
	if (targets.length) parts.push(`Target scripts: ${targets.join(", ")}`);
	if (members.length) {
		parts.push(
			"",
			"Steps in this stage:",
			...members.map((m) => {
				const extra = [m.ref ? `ref: ${m.ref}` : "", m.notes ? m.notes : ""].filter(Boolean).join(" — ");
				return `- [${m.kind}] ${m.text.trim() || m.id}${extra ? ` (${extra})` : ""}`;
			}),
		);
	}
	const docs = [...new Set(members.flatMap((m) => nodeDocsOf(m)))];
	if (docs.length) parts.push("", "Linked docs:", ...docs.map((d) => `- ${d}`));
	if (stageDrift.length) parts.push("", "Drift findings:", ...stageDrift.map((d) => `- [${d.severity}] ${d.message}`));
	return parts.join("\n");
}

/** Builds a clean, scoped Agent prompt to reconcile drift between a plan chart and its SSL code. */
export function buildDriftAgentDraft(
	plan: Plan,
	driftItems: readonly Drift[],
	opts?: { planLabel?: string },
): string {
	const targets = planTargetsOf(plan);
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const parts: string[] = [
		`Reconcile the drift between plan "${plan.title || opts?.planLabel || "Plan"}" and its STARLIMS SSL implementation.`,
	];
	if (ticket) parts.push(`Ticket: ${ticket}`);
	if (targets.length) parts.push(`Target scripts: ${targets.join(", ")}`);
	if (driftItems.length) {
		parts.push(
			"",
			"Detected differences:",
			...driftItems.map((d) => `- [${d.severity}] (${d.unit}) ${d.message}`),
		);
	}
	parts.push("", "Check whether the code or the flowchart is right for each item, then propose the minimal edits to bring them back in sync.");
	return parts.join("\n");
}

/** Builds a clean, scoped Agent prompt to implement a plan directly when no approved companion spec exists yet. */
export function buildPlanAgentDraft(
	plan: Plan,
	opts?: { planLabel?: string; driftItems?: readonly Drift[] },
): string {
	const targets = planTargetsOf(plan);
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const parts: string[] = [
		`Implement or update the STARLIMS SSL code for plan "${plan.title || opts?.planLabel || "Plan"}".`,
	];
	if (ticket) parts.push(`Ticket: ${ticket}`);
	if (typeof plan.goal === "string" && plan.goal.trim()) parts.push(`Goal: ${plan.goal.trim()}`);
	if (targets.length) parts.push(`Target scripts: ${targets.join(", ")}`);
	parts.push("", "Flowchart:", "```mermaid", planToMermaid(plan), "```");
	const docs = [...new Set(plan.nodes.flatMap((n) => nodeDocsOf(n)))];
	if (docs.length) parts.push("", "Linked docs:", ...docs.map((d) => `- ${d}`));
	if (opts?.driftItems?.length) {
		parts.push("", "Current drift findings:", ...opts.driftItems.map((d) => `- [${d.severity}] ${d.message}`));
	}
	return parts.join("\n");
}

/** Builds a clean, scoped Agent prompt to draft STARLIMS SSL unit tests from a plan's flowchart and business test cases. */
export function buildTestsAgentDraft(
	plan: Plan,
	opts?: { planLabel?: string; nodeId?: string },
): string {
	const targets = planTargetsOf(plan);
	const ticket = typeof plan.ticket === "string" ? plan.ticket.trim() : "";
	const focusNode = opts?.nodeId ? plan.nodes.find((n) => n.id === opts.nodeId) : undefined;
	const tests = planTestsOf(plan).filter((t) => !focusNode || !t.node || t.node === focusNode.id);
	const parts: string[] = [
		focusNode
			? `Write STARLIMS SSL unit tests covering step "${focusNode.text.trim() || focusNode.id}" in plan "${plan.title || opts?.planLabel || "Plan"}".`
			: `Write a STARLIMS SSL unit test script covering all paths and business test cases in plan "${plan.title || opts?.planLabel || "Plan"}".`,
	];
	if (ticket) parts.push(`Ticket: ${ticket}`);
	if (targets.length) parts.push(`Target scripts: ${targets.join(", ")}`);
	if (tests.length) {
		parts.push(
			"",
			"Business test cases:",
			...tests.map((t) =>
				`- **${t.title}**${t.given ? ` | Given: ${t.given}` : ""}${t.expect ? ` | Expect: ${t.expect}` : ""}`,
			),
		);
	}
	parts.push("", "Flowchart:", "```mermaid", planToMermaid(plan), "```");
	return parts.join("\n");
}
