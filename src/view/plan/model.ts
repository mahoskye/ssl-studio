// A plan: a process or script designed as a flow chart, in plain words, kept
// as `design/<name>.plan.json` (ADR 0005). The chart is a view of this text;
// every chart edit is a text edit, so one undo history serves both. No SSL is
// read or written here (ADR 0003).
import { jsonProblem } from "../../shared/jsonCheck";
import { keepJson } from "../../shared/jsonKeep";

export type NodeKind = "start" | "end" | "step" | "decision" | "call";
export type PlanOffset = { x: number; y: number; dir?: "DOWN" | "RIGHT" };
export type PlanNode = { id: string; kind: NodeKind; text: string; ref?: string; group?: string; notes?: string; docs?: string[]; offset?: PlanOffset; [key: string]: unknown };
export type RouteOffsets = Record<string, number>;
export type PlanEdge = { from: string; to: string; label?: string; route?: RouteOffsets; [key: string]: unknown };
export type PlanGroup = { id: string; name: string; offset?: PlanOffset; [key: string]: unknown };
export type PlanTestRunResult = "passed" | "failed" | "blocked";
export type PlanTestLastRun = {
	at: string;
	result: PlanTestRunResult;
	note?: string;
	planHash?: string;
};
/** A plain-English business test case written by an analyst or developer on a step or across the plan. */
export type PlanTestCase = {
	id: string;
	title: string;
	node?: string;
	/** Optional 1-based flowchart journey number this test case covers. */
	journey?: number;
	given?: string;
	expect?: string;
	/** Additional details, sample data, edge cases, or verification notes. */
	notes?: string;
	/** Optional manual STARLIMS verification run record (ADR 0057). */
	lastRun?: PlanTestLastRun;
	[key: string]: unknown;
};
export type PlanTestInput = {
	title: string;
	node?: string;
	journey?: number;
	given?: string;
	expect?: string;
	notes?: string;
	lastRun?: PlanTestLastRun;
};
export type PlanTestPatch = {
	title?: string;
	node?: string;
	journey?: number | null;
	given?: string;
	expect?: string;
	notes?: string;
	lastRun?: PlanTestLastRun | null;
};
/** Fields this version does not know are kept as they are. */
export type Plan = { version: number; title: string; groups: PlanGroup[]; nodes: PlanNode[]; edges: PlanEdge[]; tests?: PlanTestCase[]; [key: string]: unknown };

const KINDS = new Set<string>(["start", "end", "step", "decision", "call"]);
const TEST_RUN_RESULTS = new Set<string>(["passed", "failed", "blocked"]);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isSerializable = (value: unknown): boolean => value !== undefined && typeof value !== "function" && typeof value !== "symbol";
const optString = (value: unknown): string | undefined =>
	typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;

function sanitizeTestLastRun(value: unknown): PlanTestLastRun | undefined {
	if (!isObject(value)) return undefined;
	const result = typeof value.result === "string" ? value.result.trim().toLowerCase() : "";
	if (!TEST_RUN_RESULTS.has(result)) return undefined;
	const at = typeof value.at === "string" && value.at.trim() ? value.at.trim().slice(0, 64) : "";
	if (!at) return undefined;
	const note = typeof value.note === "string" && value.note.trim() ? value.note.trim().slice(0, 400) : undefined;
	const planHash = typeof value.planHash === "string" && value.planHash.trim() ? value.planHash.trim().slice(0, 64) : undefined;
	return {
		at,
		result: result as PlanTestRunResult,
		...(note ? { note } : {}),
		...(planHash ? { planHash } : {}),
	};
}

function validOffset(value: unknown): PlanOffset | undefined {
	if (!isObject(value)) return undefined;
	if (typeof value.x !== "number" || !Number.isFinite(value.x) || typeof value.y !== "number" || !Number.isFinite(value.y)) return undefined;
	const { x, y, dir, ...rest } = value;
	return dir === "RIGHT" || dir === "DOWN" ? ({ ...rest, x, y, dir } as PlanOffset) : ({ ...rest, x, y } as PlanOffset);
}

function validRoute(value: unknown): RouteOffsets | undefined {
	if (!isObject(value)) return undefined;
	const cleaned: RouteOffsets = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v === "number" && Number.isFinite(v)) cleaned[k] = v;
	}
	return Object.keys(cleaned).length ? cleaned : undefined;
}

function sanitizeNode(n: Record<string, unknown>): PlanNode {
	const out: Record<string, unknown> = { ...n };
	if ("ref" in out) {
		const s = optString(out.ref);
		if (s !== undefined) out.ref = s;
		else delete out.ref;
	}
	if ("notes" in out) {
		const s = optString(out.notes);
		if (s !== undefined) out.notes = s;
		else delete out.notes;
	}
	if ("group" in out) {
		const s = optString(out.group);
		if (s !== undefined) out.group = s;
		else delete out.group;
	}
	if ("docs" in out && !Array.isArray(out.docs)) delete out.docs;
	if ("offset" in out) {
		const off = validOffset(out.offset);
		if (off) out.offset = off;
		else delete out.offset;
	}
	return out as PlanNode;
}

function sanitizeEdge(e: Record<string, unknown>): PlanEdge {
	const out: Record<string, unknown> = { ...e };
	if ("label" in out) {
		const s = optString(out.label);
		if (s !== undefined) out.label = s;
		else delete out.label;
	}
	if ("route" in out) {
		const r = validRoute(out.route);
		if (r) out.route = r;
		else delete out.route;
	}
	return out as PlanEdge;
}

function sanitizeGroup(g: Record<string, unknown>): PlanGroup {
	const out: Record<string, unknown> = { ...g };
	if ("offset" in out) {
		const off = validOffset(out.offset);
		if (off) out.offset = off;
		else delete out.offset;
	}
	return out as PlanGroup;
}

/** Dragged from the Objects panel to make a call node. */
export const PROCEDURE_DRAG = "application/x-ssl-procedure";
/** Dragged from the Palette panel to drop a shape onto a node, edge, or canvas. */
export const SHAPE_DRAG = "application/x-ssl-plan-shape";

export const isPlanPath = (path: string | null | undefined) => Boolean(path && /\.plan\.json$/i.test(path));

export function newPlan(title: string): Plan {
	return {
		version: 1,
		title,
		groups: [],
		nodes: [
			{ id: "n1", kind: "start", text: "Start" },
			{ id: "n2", kind: "end", text: "End" },
		],
		edges: [{ from: "n1", to: "n2" }],
	};
}

/** The plan of a text, or why there is none, with the place in the text that the reason names. */
export function parsePlan(text: string): { plan: Plan; error?: undefined; at?: undefined } | { plan?: undefined; error: string; at?: { line: number; column: number } } {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (e: any) {
		// The words of the engine differ from one system to the next, and not all of them say where.
		const found = jsonProblem(text);
		if (!found) return { error: `Not valid JSON: ${e?.message ?? e}` };
		const before = text.slice(0, found.offset).split("\n");
		const at = { line: before.length, column: before.at(-1)!.length + 1 };
		return { error: `Not valid JSON: line ${at.line}, column ${at.column}: ${found.message}`, at };
	}
	if (!isObject(raw)) return { error: "A plan is one JSON object." };
	if (raw.version !== 1) return { error: `This plan is version ${JSON.stringify(raw.version)}; SSL Studio reads version 1.` };
	const rawGroups = raw.groups ?? [];
	if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || !Array.isArray(rawGroups)) return { error: '"nodes" and "edges" must be lists.' };
	const nodes: PlanNode[] = [];
	for (const n of raw.nodes) {
		if (!isObject(n) || typeof n.id !== "string" || typeof n.text !== "string") return { error: 'Each node needs an "id" and a "text".' };
		if (!KINDS.has(String(n.kind))) {
			const line = scanPlanJson(text).nodes.find((entry) => entry.id === n.id)?.idLine;
			return { error: `Node ${n.id} has an unknown kind: ${JSON.stringify(n.kind)}.`, ...(line ? { at: { line, column: 1 } } : {}) };
		}
		nodes.push(sanitizeNode(n));
	}
	const edges: PlanEdge[] = [];
	for (const e of raw.edges) {
		if (!isObject(e) || typeof e.from !== "string" || typeof e.to !== "string") return { error: 'Each edge needs a "from" and a "to".' };
		edges.push(sanitizeEdge(e));
	}
	const groups: PlanGroup[] = [];
	for (const g of rawGroups) {
		if (!isObject(g) || typeof g.id !== "string" || typeof g.name !== "string") return { error: 'Each group needs an "id" and a "name".' };
		groups.push(sanitizeGroup(g));
	}
	const out: Record<string, unknown> = {
		...raw,
		title: typeof raw.title === "string" ? raw.title : "",
		groups,
		nodes,
		edges,
	};
	if ("tests" in out) {
		if (Array.isArray(out.tests)) {
			out.tests = out.tests.filter(isObject).map((t) => {
				if (!("lastRun" in t)) return t;
				const clean = sanitizeTestLastRun(t.lastRun);
				const { lastRun: _old, ...rest } = t;
				return clean ? { ...rest, lastRun: clean } : rest;
			});
		} else delete out.tests;
	}
	if ("decisions" in out) {
		if (Array.isArray(out.decisions)) out.decisions = out.decisions.filter(isObject);
		else delete out.decisions;
	}
	if (isObject(out.built) && Array.isArray(out.built.units)) {
		out.built = { ...out.built, units: out.built.units.filter(isObject) };
	}
	return { plan: out as Plan };
}

const row = (value: Record<string, unknown>, first: string[]) => {
	const keys = [
		...first.filter((k) => isSerializable(value[k])),
		...Object.keys(value).filter((k) => !first.includes(k) && isSerializable(value[k])),
	];
	return `{ ${keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(value[k])}`).join(", ")} }`;
};
const rows = (name: string, list: Record<string, unknown>[], first: string[]) =>
	list.length ? `  ${JSON.stringify(name)}: [\n${list.map((item) => `    ${row(item, first)}`).join(",\n")}\n  ]` : `  ${JSON.stringify(name)}: []`;

/** The record of a build, as `built.ts` has it: a unit a line, a node a line. */
function printBuilt(built: Record<string, unknown>) {
	const inner = Object.entries(built)
		.filter(([, v]) => isSerializable(v))
		.map(([k, v]) => {
			if (k === "units" && Array.isArray(v)) {
				const valid = v.filter(isObject);
				return valid.length
					? `    "units": [\n${valid.map((u) => `      ${row(u, ["name", "script", "parameters", "nodes", "calls"])}`).join(",\n")}\n    ]`
					: `    "units": []`;
			}
			return `    ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replace(/\n/g, "\n    ")}`;
		});
	return inner.length ? `  "built": {\n${inner.join(",\n")}\n  }` : `  "built": {}`;
}

/**
 * One node or edge a line, in a stable order, so a change shows as a small diff. `was` is the text the plan has
 * now: what the change leaves alone keeps its text there, also in a file that another program has spaced.
 */
export function printPlan(plan: Plan, was?: string): string {
	const printed = inRows(plan);
	return was === undefined ? printed : keepJson(was.replace(/\r\n/g, "\n"), printed);
}

function inRows(plan: Plan): string {
	const { version, title, goal, ticket, targets, groups, nodes, edges, tests, built, ...rest } = plan;
	const head = { version, title, goal, ticket, targets };
	const cleanTests = Array.isArray(tests) ? tests.filter(isObject) : [];
	const restLines = Object.entries(rest)
		.filter(([, v]) => isSerializable(v))
		.map(([k, v]) => JSON.stringify({ [k]: v }, null, 2).split("\n").slice(1, -1).join("\n"))
		.filter((line) => line.length > 0);
	const lines = [
		...Object.entries(head)
			.filter(([, v]) => isSerializable(v))
			.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`),
		rows("groups", groups, ["id", "name", "offset"]),
		rows("nodes", nodes, ["id", "kind", "text", "ref", "group", "notes", "docs", "offset"]),
		rows("edges", edges, ["from", "to", "label", "route"]),
		...(cleanTests.length ? [rows("tests", cleanTests, ["id", "title", "node", "journey", "given", "expect", "notes", "lastRun"])] : []),
		...restLines,
		...(isObject(built) ? [printBuilt(built)] : isSerializable(built) ? [`  "built": ${JSON.stringify(built)}`] : []),
	];
	return `{\n${lines.join(",\n")}\n}\n`;
}

// --- edits: each returns a new plan, and the node to select --------------------

export type Edit = { plan: Plan; select?: string };

export const nextNodeId = (plan: Plan) => nextId(plan);

function nextId(plan: Plan, prefix = "n") {
	const pattern = new RegExp(`^${prefix}(\\d+)$`);
	// Also those that code, a build and tests still go by: a new step with the number of one that is gone had that one's code.
	const built = isObject(plan.built) ? plan.built : {};
	const named = [...(Array.isArray(built.units) ? built.units : []).flatMap((u: any) => (Array.isArray(u?.nodes) ? u.nodes : [])), ...(isObject(built.nodes) ? Object.keys(built.nodes) : []), ...planTestsOf(plan).map((t) => t.node)];
	const used = [...plan.nodes.map((x) => x.id), ...plan.groups.map((x) => x.id), ...named].map((id) => pattern.exec(String(id))?.[1]).filter(Boolean).map(Number);
	return `${prefix}${Math.max(0, ...used) + 1}`;
}

const outOf = (plan: Plan, id: string) => plan.edges.filter((e) => e.from === id);
const into = (plan: Plan, id: string) => plan.edges.filter((e) => e.to === id);
const nodeOf = (plan: Plan, id: string) => plan.nodes.find((n) => n.id === id);

/**
 * The code a step is linked to, by the name it keeps, or "". A step and a decision have it as a `call` has ("Link to
 * code…" leaves the kind as it is), so what asks for a step's code asks here and not for the kind.
 */
export const codeOf = (node: Pick<PlanNode, "kind" | "ref">): string => (node.kind !== "start" && node.kind !== "end" && typeof node.ref === "string" ? node.ref.trim() : "");

/**
 * The label for a decision's next way out: one none of its ways out has. The number was the count of labels in
 * use plus one, which is taken as soon as a way out has been removed (yes, no, option 4: the next was "option 4"
 * again), and two branches of one decision then read the same on the chart and in the test paths.
 */
function nextLabel(plan: Plan, id: string) {
	const used = new Set(outOf(plan, id).map((e) => (typeof e.label === "string" ? e.label.trim().toLowerCase() : undefined)));
	if (!used.has("yes")) return "yes";
	if (!used.has("no")) return "no";
	let n = used.size + 1;
	while (used.has(`option ${n}`)) n++;
	return `option ${n}`;
}

/** Whether a way out of a question still asks for its word: it has none, or only the number that `nextLabel` gave it. */
export function asksForWord(plan: Plan, way: { from: string; to: string }): boolean {
	const edge = plan.edges.find((e) => e.from === way.from && e.to === way.to);
	return Boolean(edge) && nodeOf(plan, way.from)?.kind === "decision" && /^(option \d+)?$/.test(typeof edge!.label === "string" ? edge!.label.trim() : "");
}

function make(plan: Plan, kind: NodeKind, text: string, near?: PlanNode, ref?: string): PlanNode {
	return { id: nextId(plan), kind, text, ...(ref ? { ref } : {}), ...(near?.group ? { group: near.group } : {}) };
}

/** A plan with no nodes begins again as a new one does, at its start: what comes first can be added after it. */
export function begun(plan: Plan): { plan: Plan; start: string } | null {
	if (plan.nodes.length) return null;
	const start = make(plan, "start", "Start");
	return { plan: { ...plan, nodes: [start] }, start: start.id };
}

/** The next step: takes over the selected node's way out, or comes before an end. */
export function addAfter(plan: Plan, id: string, kind: NodeKind = "step", text?: string, ref?: string): Edit {
	const at = nodeOf(plan, id);
	if (!at) return { plan };
	if (at.kind === "decision") return addBranch(plan, id, kind, text, ref) ?? { plan };
	const label = text ?? (kind === "end" ? "End" : "New step");
	const node = make(plan, kind, label, at, ref);
	const edges =
		kind === "end"
			? at.kind === "end"
				? plan.edges
				: [...plan.edges, { from: id, to: node.id }]
			: at.kind === "end"
				? [...plan.edges.map((e) => (e.to === id ? { ...e, to: node.id } : e)), { from: node.id, to: id }]
				: [...plan.edges.map((e) => (e.from === id ? { ...e, from: node.id } : e)), { from: id, to: node.id }];
	return { plan: { ...plan, nodes: [...plan.nodes, node], edges }, select: node.id };
}

const goesToEnd = (plan: Plan, e: PlanEdge) => nodeOf(plan, e.to)?.kind === "end";

/**
 * An end of its own behind this step. Its way to an end that others lead to as well goes to the new one instead; any other
 * step the process goes on from becomes a decision, as with any branch. Behind an end there is no other, nor beside the
 * first step.
 */
export function addEnd(plan: Plan, id: string, text = "End"): Edit | null {
	const at = nodeOf(plan, id);
	if (!at || at.kind === "end") return null;
	const outs = outOf(plan, id);
	const last = outs.find((e) => goesToEnd(plan, e) && into(plan, e.to).length > 1);
	if (at.kind === "start" && outs.length) return null;
	if (at.kind === "decision" || outs.some((e) => e !== last)) return addBranch(at.kind === "call" ? setKind(plan, id, "step") : plan, id, "end", text);
	const node = make(plan, "end", text, at);
	const edges = last ? plan.edges.map((e) => (e === last ? { from: id, to: node.id, ...(e.label ? { label: e.label } : {}) } : e)) : [...plan.edges, { from: id, to: node.id }];
	return { plan: { ...plan, nodes: [...plan.nodes, node], edges }, select: node.id };
}

/** Whether a step can become an end as it stands: the process does not go on from it. */
export const canEnd = (plan: Plan, id: string) => {
	const at = nodeOf(plan, id);
	return (at?.kind === "step" || at?.kind === "call") && outOf(plan, id).every((e) => goesToEnd(plan, e));
};

/** The step as an end. Its way to another end goes, and that end with it where nothing else leads there. */
export const toEnd = (plan: Plan, id: string): Plan => {
	if (!canEnd(plan, id)) return plan;
	const left = outOf(plan, id).filter((e) => into(plan, e.to).every((each) => each.from === id)).map((e) => e.to);
	const { plan: rest } = left.reduce((now, end) => removeNode(now.plan, end), { plan: setKind(plan, id, "end") });
	return { ...rest, edges: rest.edges.filter((e) => e.from !== id) };
};

/**
 * Another way out. A step becomes a decision. The step of the new way stays open: where the process goes on from there is
 * not known, and an end taken for it would say something wrong in a chart with several. The check names it until it goes
 * on (`plan-dead-end`), and `meetsAgain` has a place to offer.
 */
export function addBranch(plan: Plan, id: string, kind: NodeKind = "step", text?: string, ref?: string): Edit | null {
	const at = nodeOf(plan, id);
	if (!at || (at.kind !== "step" && at.kind !== "decision")) return null;
	const label = text ?? (kind === "end" ? "End" : "New step");
	const node = make(plan, kind, label, at, ref);
	// What already leaves it is its first branch: also when it was made a decision first, and has said nothing of its way yet.
	const outs = outOf(plan, id);
	const first = at.kind === "step" || !outs.some((e) => e.label) ? outs.find((e) => !e.label) : undefined;
	const edges = plan.edges.map((e) => (e === first ? { ...e, label: "yes" } : e));
	const nodes = plan.nodes.map((n) => (n.id === id ? { ...n, kind: "decision" as const } : n));
	const after = { ...plan, nodes, edges };
	return { plan: { ...after, nodes: [...nodes, node], edges: [...edges, { from: id, to: node.id, label: nextLabel(after, id) }] }, select: node.id };
}

/**
 * Where an open step can lead on to: the place where the paths meet again, as the other ways out of its question tell it.
 * That is the first step that all of them go through on their way to an end and at which another path arrives too, or the
 * only end they come to. A step that some paths go past is none: a report that every bad line comes to says nothing of
 * the good one. An end that a way goes straight to, of several in the chart, is the outcome of that way and no place to
 * meet.
 */
export function meetsAgain(plan: Plan, id: string): string | null {
	const at = nodeOf(plan, id);
	if (!at || (at.kind !== "step" && at.kind !== "call") || outOf(plan, id).length) return null;
	// Up from the step to the nearest place that other ways leave as well.
	const own = new Set([id]);
	const leaves = (from: string) => outOf(plan, from).map((e) => e.to).filter((to) => !own.has(to) && to !== from);
	for (const step of own) if (step === id || !leaves(step).length) for (const { from } of into(plan, step)) own.add(from);
	const question = [...own].find((step) => leaves(step).length);
	if (!question) return null;
	/** What is come to from these without the question, and without `past`: the nearest first. */
	const ahead = (starts: string[], past?: string) => {
		const all = new Set(starts.filter((step) => step !== past));
		for (const step of all) for (const { to } of outOf(plan, step)) if (to !== question && to !== past) all.add(to);
		return all;
	};
	const others = leaves(question);
	const reached = others.map((way) => ahead([way]));
	if (reached.some((way) => way.has(id))) return null;
	const isEnd = (to: string) => nodeOf(plan, to)?.kind === "end";
	const outcome = (to: string) => isEnd(to) && others.includes(to) && plan.nodes.filter((n) => n.kind === "end").length > 1;
	const meets = (to: string) => {
		if (outcome(to) || !reached.every((way) => way.has(to)) || [...ahead(others, to)].some(isEnd)) return false;
		// A loop that comes back to where it began is no other path.
		const beyond = ahead([to]);
		return isEnd(to) || into(plan, to).filter((e) => !beyond.has(e.from)).length > 1;
	};
	return [...reached[0]!].find((to) => nodeOf(plan, to) && meets(to)) ?? null;
}

/** A step that calls `ref`. `text` is what stands on it, the name itself where it is left out. */
export function addCall(plan: Plan, ref: string, after?: string, text = ref): Edit {
	if (after && nodeOf(plan, after)) return addAfter(plan, after, "call", text, ref);
	const node = make(plan, "call", text, undefined, ref);
	return { plan: { ...plan, nodes: [...plan.nodes, node] }, select: node.id };
}

/** Removes a node. One way in and one way out are joined, so the flow stays whole. */
export function removeNode(plan: Plan, id: string): Edit {
	const ins = into(plan, id).filter((e) => e.from !== id);
	const outs = outOf(plan, id).filter((e) => e.to !== id);
	const edges = plan.edges.filter((e) => e.from !== id && e.to !== id);
	if (
		ins.length === 1 &&
		outs.length === 1 &&
		ins[0]!.from !== outs[0]!.to &&
		!edges.some((e) => e.from === ins[0]!.from && e.to === outs[0]!.to)
	) {
		const { route: _oldRoute, ...restIn } = ins[0]!;
		edges.push({ ...restIn, to: outs[0]!.to } as PlanEdge);
	}
	// Keep any business test cases attached to the removed node as plan-level tests (ADR 0009: nothing lost silently).
	// Every other entry stays as it was read (`testEntries`).
	const existingTests = testEntries(plan);
	const nextTests = existingTests.length
		? existingTests.map((t) => {
				if (!isTestCase(t) || t.node !== id) return t;
				const { node: _dropped, ...rest } = t;
				return rest as PlanTestCase;
			})
		: undefined;
	return {
		plan: pruneGroups({ ...plan, nodes: plan.nodes.filter((n) => n.id !== id), edges, ...(nextTests ? { tests: nextTests } : {}) }),
		select: ins[0]?.from ?? outs[0]?.to,
	};
}

const isTestCase = (t: unknown): t is PlanTestCase => isObject(t) && typeof t.id === "string" && typeof t.title === "string";

/** Valid plain-English business test cases saved in this plan. */
export function planTestsOf(plan: Plan): PlanTestCase[] {
	if (!Array.isArray(plan.tests)) return [];
	return plan.tests.filter(isTestCase);
}

/**
 * Everything under "tests" as it was read: the cases, and the entries this version cannot make sense of (one with
 * no id it can use, or no title). Adding, editing or removing a case used to write back the cases alone, so the
 * first edit of any one of them took every other entry out of the plan's text. An edit changes the case it is of,
 * and leaves the rest of the list as it was read, as it does every other field this version does not know.
 */
const testEntries = (plan: Plan): PlanTestCase[] => (Array.isArray(plan.tests) ? plan.tests : []);

/** An id no entry has, one this version cannot read included: a case must not come to share its id with one. */
function nextTestId(tests: readonly unknown[]): string {
	const used = tests.map((t) => (isObject(t) && typeof t.id === "string" ? /^t(\d+)$/.exec(t.id)?.[1] : undefined)).filter(Boolean).map(Number);
	return `t${Math.max(0, ...used) + 1}`;
}

export function addPlanTest(plan: Plan, input: PlanTestInput): Plan {
	const title = input.title.trim();
	if (!title) return plan;
	const current = testEntries(plan);
	const journey = typeof input.journey === "number" && Number.isInteger(input.journey) && input.journey > 0 ? input.journey : undefined;
	const lastRun = sanitizeTestLastRun(input.lastRun);
	const entry: PlanTestCase = {
		id: nextTestId(current),
		title,
		...(input.node?.trim() ? { node: input.node.trim() } : {}),
		...(journey !== undefined ? { journey } : {}),
		...(input.given?.trim() ? { given: input.given.trim() } : {}),
		...(input.expect?.trim() ? { expect: input.expect.trim() } : {}),
		...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
		...(lastRun ? { lastRun } : {}),
	};
	return { ...plan, tests: [...current, entry] };
}

export function updatePlanTest(plan: Plan, id: string, patch: PlanTestPatch): Plan {
	const current = testEntries(plan);
	if (!current.some((t) => isTestCase(t) && t.id === id)) return plan;
	const next = current.map((t) => {
		if (!isTestCase(t) || t.id !== id) return t;
		const title = patch.title !== undefined ? patch.title.trim() || t.title : t.title;
		const node = patch.node !== undefined ? patch.node.trim() : t.node;
		const journey =
			patch.journey === null
				? undefined
				: patch.journey !== undefined
					? Number.isInteger(patch.journey) && patch.journey > 0
						? patch.journey
						: undefined
					: t.journey;
		const given = patch.given !== undefined ? patch.given.trim() : t.given;
		const expect = patch.expect !== undefined ? patch.expect.trim() : t.expect;
		const notes = patch.notes !== undefined ? patch.notes.trim() : t.notes;
		const lastRun =
			patch.lastRun === null
				? undefined
				: patch.lastRun !== undefined
					? sanitizeTestLastRun(patch.lastRun)
					: sanitizeTestLastRun(t.lastRun);
		const { node: _n, journey: _j, given: _g, expect: _e, notes: _no, lastRun: _lr, ...rest } = t;
		return {
			...rest,
			title,
			...(node ? { node } : {}),
			...(journey !== undefined ? { journey } : {}),
			...(given ? { given } : {}),
			...(expect ? { expect } : {}),
			...(notes ? { notes } : {}),
			...(lastRun ? { lastRun } : {}),
		} as PlanTestCase;
	});
	return { ...plan, tests: next };
}

export function removePlanTest(plan: Plan, id: string): Plan {
	const current = testEntries(plan);
	const next = current.filter((t) => !isTestCase(t) || t.id !== id);
	if (next.length === current.length) return plan;
	if (!next.length) {
		const { tests: _empty, ...rest } = plan;
		return rest as Plan;
	}
	return { ...plan, tests: next };
}

export const setText = (plan: Plan, id: string, text: string): Plan => ({ ...plan, nodes: plan.nodes.map((n) => (n.id === id ? { ...n, text } : n)) });

export function setDecision(plan: Plan, id: string, on: boolean): Plan {
	return { ...plan, nodes: plan.nodes.map((n) => (n.id === id && (n.kind === "step" || n.kind === "decision") ? { ...n, kind: on ? "decision" : "step" } : n)) };
}

/** Converts a node to any flowchart kind, keeping or clearing `ref` as appropriate. */
export function setKind(plan: Plan, id: string, kind: NodeKind, ref?: string): Plan {
	return {
		...plan,
		nodes: plan.nodes.map((n) => {
			if (n.id !== id) return n;
			const { ref: prevRef, ...rest } = n;
			if (kind === "call") {
				const nextRef = ref?.trim() || (typeof prevRef === "string" ? prevRef.trim() : "") || n.text.trim();
				return { ...rest, kind, ...(nextRef ? { ref: nextRef } : {}) } as PlanNode;
			}
			return { ...rest, kind } as PlanNode;
		}),
	};
}

/** Inserts a new node cleanly onto an existing edge `from -> to`, preserving any branch label on the incoming wire. */
export function insertOnEdge(plan: Plan, from: string, to: string, kind: NodeKind = "step", text = "New step", ref?: string): Edit | null {
	const index = plan.edges.findIndex((e) => e.from === from && e.to === to);
	if (index < 0) return null;
	const existing = plan.edges[index]!;
	const fromNode = nodeOf(plan, from);
	const toNode = nodeOf(plan, to);
	const sharedGroup = fromNode?.group && fromNode.group === toNode?.group ? fromNode : fromNode?.group ? fromNode : toNode;
	const node = make(plan, kind, text, sharedGroup, ref);
	const { label, route: _oldRoute, ...restEdge } = existing;
	const first: PlanEdge = { ...restEdge, from, to: node.id, ...(label ? { label } : {}) };
	// This way ends here: what it led to keeps its other ways in.
	if (kind === "end") return { plan: { ...plan, nodes: [...plan.nodes, node], edges: plan.edges.map((e, i) => (i === index ? first : e)) }, select: node.id };
	const second: PlanEdge = { from: node.id, to };
	const edges = [...plan.edges.slice(0, index), first, second, ...plan.edges.slice(index + 1)];
	return { plan: { ...plan, nodes: [...plan.nodes, node], edges }, select: node.id };
}

/** Duplicates a node right after itself (preserving kind, text, ref, group, notes, docs, and custom fields). */
export function duplicateNode(plan: Plan, id: string): Edit | null {
	const src = nodeOf(plan, id);
	if (!src || src.kind === "start" || src.kind === "end") return null;
	const added = addAfter(plan, id, src.kind, src.text, typeof src.ref === "string" ? src.ref : undefined);
	if (!added.select) return null;
	const docs = nodeDocsOf(src);
	const { id: _id, offset: _offset, docs: _docs, notes: _notes, pending: _pending, ...srcRest } = src;
	const nextNodes = added.plan.nodes.map((n) =>
		n.id === added.select
			? {
					...srcRest,
					...n,
					...(typeof src.notes === "string" && src.notes ? { notes: src.notes } : {}),
					...(docs.length ? { docs } : {}),
				}
			: n,
	);
	return { plan: { ...added.plan, nodes: nextNodes }, select: added.select };
}

/** Normalized, deduplicated list of workspace doc paths/references linked to a node. */
export function nodeDocsOf(node: PlanNode | undefined): string[] {
	if (!node || !Array.isArray(node.docs)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of node.docs) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

/** Sets or clears linked docs on a node (omitting `docs` when empty so diffs stay clean). */
export function setNodeDocs(plan: Plan, id: string, docs: readonly string[]): Plan {
	const seen = new Set<string>();
	const cleaned: string[] = [];
	for (const d of docs) {
		const trimmed = d.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		cleaned.push(trimmed);
	}
	return {
		...plan,
		nodes: plan.nodes.map((n) => {
			if (n.id !== id) return n;
			const { docs: _old, ...rest } = n;
			return (cleaned.length ? { ...rest, docs: cleaned } : rest) as PlanNode;
		}),
	};
}

export function addNodeDoc(plan: Plan, id: string, docRef: string): Plan {
	const node = nodeOf(plan, id);
	if (!node || !docRef.trim()) return plan;
	return setNodeDocs(plan, id, [...nodeDocsOf(node), docRef.trim()]);
}

export function removeNodeDoc(plan: Plan, id: string, docRef: string): Plan {
	const node = nodeOf(plan, id);
	if (!node) return plan;
	const target = docRef.trim().toLowerCase();
	return setNodeDocs(
		plan,
		id,
		nodeDocsOf(node).filter((d) => d.toLowerCase() !== target),
	);
}

/** Reverses an edge `from -> to` into `to -> from` when the opposite edge does not already exist. */
export function reverseEdge(plan: Plan, from: string, to: string): Plan {
	if (plan.edges.some((e) => e.from === to && e.to === from)) return plan;
	return {
		...plan,
		edges: plan.edges.map((e) => {
			if (e.from !== from || e.to !== to) return e;
			const { route: _oldRoute, ...rest } = e;
			return { ...rest, from: to, to: from } as PlanEdge;
		}),
	};
}

/** Renames a stage group in place (merging into an existing group of the same name, or ungrouping if empty). */
export function renameGroup(plan: Plan, groupId: string, nextName: string): Plan {
	const wanted = nextName.trim();
	if (!wanted) {
		const nodes = plan.nodes.map((n) => {
			if (n.group !== groupId) return n;
			const { group: _old, ...rest } = n;
			return rest as PlanNode;
		});
		return pruneGroups({ ...plan, nodes });
	}
	const existing = plan.groups.find((g) => g.id !== groupId && g.name.toLowerCase() === wanted.toLowerCase());
	if (existing) {
		const nodes = plan.nodes.map((n) => (n.group === groupId ? { ...n, group: existing.id } : n));
		return pruneGroups({ ...plan, nodes });
	}
	return { ...plan, groups: plan.groups.map((g) => (g.id === groupId ? { ...g, name: wanted } : g)) };
}

/**
 * A way on from one node to another. Both must be nodes of the plan: the chart also draws what the assistant only
 * suggests, under ids the plan's text does not hold, and a wire dropped on one of those was written as an edge to
 * a node that does not exist (the check then reported it, and accepting the suggestion did not mend it, since the
 * accepted step takes a new id).
 */
export function connect(plan: Plan, from: string, to: string): Plan {
	if (from === to || !nodeOf(plan, from) || !nodeOf(plan, to) || plan.edges.some((e) => e.from === from && e.to === to)) return plan;
	const label = nodeOf(plan, from)?.kind === "decision" ? nextLabel(plan, from) : undefined;
	return { ...plan, edges: [...plan.edges, { from, to, ...(label ? { label } : {}) }] };
}

export const removeEdge = (plan: Plan, from: string, to: string): Plan => ({ ...plan, edges: plan.edges.filter((e) => e.from !== from || e.to !== to) });

export function setEdgeLabel(plan: Plan, from: string, to: string, label: string): Plan {
	return {
		...plan,
		edges: plan.edges.map((e) => {
			if (e.from !== from || e.to !== to) return e;
			const { label: _old, ...rest } = e;
			return (label ? { ...rest, label } : rest) as PlanEdge;
		}),
	};
}

/** Stores or clears sparse manual wire-segment offsets on an edge (omitted when zero/empty so diffs stay minimal). */
export function setEdgeRoute(plan: Plan, from: string, to: string, route: RouteOffsets | null): Plan {
	const cleaned: RouteOffsets = {};
	if (route) {
		for (const [k, v] of Object.entries(route)) {
			if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) >= 2) cleaned[k] = Math.round(v);
		}
	}
	const hasAny = Object.keys(cleaned).length > 0;
	return {
		...plan,
		edges: plan.edges.map((e) => {
			if (e.from !== from || e.to !== to) return e;
			const { route: _old, ...rest } = e;
			return (hasAny ? { ...rest, route: cleaned } : rest) as PlanEdge;
		}),
	};
}

function cleanOffset(offset: PlanOffset | null): PlanOffset | undefined {
	if (!offset || !Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return undefined;
	const x = Math.round(offset.x);
	const y = Math.round(offset.y);
	if (Math.abs(x) < 2 && Math.abs(y) < 2) return undefined;
	return offset.dir === "RIGHT" ? { x, y, dir: "RIGHT" } : { x, y };
}

/** Stores or clears a sparse manual position offset on a node relative to its auto-layout position. */
export function setNodeOffset(plan: Plan, id: string, offset: PlanOffset | null): Plan {
	const next = cleanOffset(offset);
	return {
		...plan,
		nodes: plan.nodes.map((n) => {
			if (n.id !== id) return n;
			const { offset: _old, ...rest } = n;
			return (next ? { ...rest, offset: next } : rest) as PlanNode;
		}),
	};
}

/** Stores or clears a sparse manual position offset on a stage group (moves all its steps together with a 1-line diff). */
export function setGroupOffset(plan: Plan, groupId: string, offset: PlanOffset | null): Plan {
	const next = cleanOffset(offset);
	return {
		...plan,
		groups: plan.groups.map((g) => {
			if (g.id !== groupId) return g;
			const { offset: _old, ...rest } = g;
			return (next ? { ...rest, offset: next } : rest) as PlanGroup;
		}),
	};
}

/**
 * Clears all manual node/stage offsets and edge wire tweaks so the chart returns cleanly to pure auto-layout, with its
 * stages in their order. What of that is written into the file, `arrangedOn` says.
 */
export function resetPlanLayout(plan: Plan): Plan {
	return {
		...plan,
		stagesInOrder: true,
		groups: plan.groups.map((g) => {
			if (!g.offset) return g;
			const { offset: _old, ...rest } = g;
			return rest as PlanGroup;
		}),
		nodes: plan.nodes.map((n) => {
			if (!n.offset) return n;
			const { offset: _old, ...rest } = n;
			return rest as PlanNode;
		}),
		edges: plan.edges.map((e) => {
			if (!e.route) return e;
			const { route: _old, ...rest } = e;
			return rest as PlanEdge;
		}),
	};
}

/** Whether any node, stage group, or edge carries manual layout tweaks for the active direction. */
export function hasManualLayout(plan: Plan, dir: "DOWN" | "RIGHT" = "DOWN"): boolean {
	const matches = (o?: PlanOffset) =>
		Boolean(o && Number.isFinite(o.x) && Number.isFinite(o.y) && (o.dir ?? "DOWN") === dir && (Math.abs(o.x) >= 2 || Math.abs(o.y) >= 2));
	return (
		plan.nodes.some((n) => matches(n.offset)) ||
		plan.groups.some((g) => matches(g.offset)) ||
		plan.edges.some((e) => Boolean(e.route && Object.keys(e.route).length > 0))
	);
}

const pruneGroups = (plan: Plan): Plan => ({ ...plan, groups: plan.groups.filter((g) => plan.nodes.some((n) => n.group === g.id)) });

/** Puts a node in the named group (a region in the code), or takes it out with an empty name. */
export function setGroup(plan: Plan, id: string | ReadonlySet<string>, name: string): Plan {
	const wanted = name.trim();
	const existing = plan.groups.find((g) => g.name.toLowerCase() === wanted.toLowerCase());
	const group = !wanted ? undefined : (existing ?? { id: nextId(plan, "g"), name: wanted });
	const nodes = plan.nodes.map((n) => {
		if (typeof id === "string" ? n.id !== id : !id.has(n.id)) return n;
		const { group: _old, ...rest } = n;
		return (group ? { ...rest, group: group.id } : rest) as PlanNode;
	});
	return pruneGroups({ ...plan, nodes, groups: group && !existing ? [...plan.groups, group] : plan.groups });
}

// --- the check: no agent, no cost ------------------------------------------------

export type Finding = { severity: "error" | "warning" | "info"; code: string; message: string; node?: string; edge?: { from: string; to: string }; field?: string };

export function checkPlan(plan: Plan): Finding[] {
	const out: Finding[] = [];
	const add = (severity: Finding["severity"], code: string, message: string, at: Pick<Finding, "node" | "edge"> = {}) => out.push({ severity, code, message, ...at });
	const ids = new Set<string>();
	for (const n of plan.nodes) {
		if (ids.has(n.id)) add("error", "plan-duplicate-id", `Two nodes share the id ${n.id}.`, { node: n.id });
		ids.add(n.id);
	}
	const starts = plan.nodes.filter((n) => n.kind === "start");
	if (!starts.length) add("warning", "plan-no-start", "The plan has no start.");
	if (starts.length > 1) add("warning", "plan-many-starts", "The plan has more than one start.", { node: starts[1]!.id });
	if (!plan.nodes.some((n) => n.kind === "end")) add("warning", "plan-no-end", "The plan has no end.");
	for (const e of plan.edges) {
		for (const id of [e.from, e.to]) if (!ids.has(id)) add("error", "plan-bad-edge", `An edge names ${id}, which is not a node.`, { edge: { from: e.from, to: e.to } });
	}
	const reachable = new Set(starts.map((n) => n.id));
	for (const id of reachable) for (const e of outOf(plan, id)) reachable.add(e.to);
	const label = (n: PlanNode) => `"${n.text}"`;
	const groups = new Set(plan.groups.map((g) => g.id));
	for (const n of plan.nodes) {
		const at = { node: n.id };
		const outs = outOf(plan, n.id);
		const text = typeof n.text === "string" ? n.text.trim() : "";
		const ref = typeof n.ref === "string" ? n.ref.trim() : "";
		if (!text) add("warning", "plan-empty-text", `Node ${n.id} says nothing.`, at);
		if (starts.length && !reachable.has(n.id)) add("warning", "plan-unreachable", `Nothing leads to ${label(n)}.`, at);
		if (n.kind !== "end" && !outs.length) add("warning", "plan-dead-end", `${label(n)} leads nowhere.`, at);
		if (n.kind === "end" && outs.length) add("warning", "plan-end-continues", `${label(n)} is an end, but the flow continues from it.`, at);
		if (n.kind === "start" && into(plan, n.id).length) add("warning", "plan-start-entered", `${label(n)} is a start, but the flow comes back to it.`, at);
		if (n.kind === "call" && !ref) add("warning", "plan-call-no-ref", `${label(n)} does not say what it calls.`, at);
		if (n.group && !groups.has(n.group)) add("warning", "plan-unknown-group", `${label(n)} names a group that does not exist.`, at);
		if (n.kind === "decision") {
			if (outs.length < 2) add("warning", "plan-one-way-decision", `The decision ${label(n)} has ${outs.length ? "one way" : "no way"} out.`, at);
			for (const e of outs) {
				const edgeLabel = typeof e.label === "string" ? e.label.trim() : "";
				if (!edgeLabel) add("warning", "plan-unlabelled-branch", `A branch of the decision ${label(n)} has no label.`, { edge: { from: e.from, to: e.to } });
			}
		}
	}
	return out;
}

/** Call nodes whose `ref` the language server does not know, by the caller's test. */
export function checkRefs(plan: Plan, known: (ref: string) => boolean): Finding[] {
	return plan.nodes
		.filter((n) => n.kind === "call" && typeof n.ref === "string" && n.ref.trim() && !known(n.ref))
		.map((n) => ({ severity: "warning" as const, code: "plan-unresolved-ref", message: `Nothing in the workspace is called ${n.ref}.`, node: n.id }));
}

// --- between the chart and its text ------------------------------------------------

/** From its first bracket to behind its last one. What has a line to itself has the whole line, with the blanks before it and the comma after it. */
type ScannedEntry = { startLine: number; column: number; endLine: number; endColumn: number };
type ScannedPlanJson = {
	topFields: Map<string, number>;
	nodes: ({ id: string; idLine: number } & ScannedEntry)[];
	edges: ({ from: string; to: string; line: number } & ScannedEntry)[];
};

type JsonFrame = {
	type: "object" | "array";
	section?: "root" | "nodes-array" | "node-obj" | "edges-array" | "edge-obj";
	expectKey?: boolean;
	pendingKey?: string;
	startLine: number;
	column?: number;
	nodeId?: string;
	nodeIdLine?: number;
	edgeFrom?: string;
	edgeTo?: string;
	edgeFromLine?: number;
};

const LINE_ENDS = /[ \t\r,]*(?:\n|$)/y;
/** Structural JSON scanner tracking brace/bracket depth and line numbers regardless of indentation or field order. */
function scanPlanJson(text: string): ScannedPlanJson {
	const topFields = new Map<string, number>();
	const nodes: ScannedPlanJson["nodes"] = [];
	const edges: ScannedPlanJson["edges"] = [];
	let seenNodesArray = false;
	let seenEdgesArray = false;
	const stack: JsonFrame[] = [];

	let i = 0;
	let line = 1;
	/** Where the line begins that `i` is in. */
	let lineStart = 0;
	const len = text.length;

	const skipWs = () => {
		while (i < len) {
			const c = text.charCodeAt(i);
			if (c === 10) {
				line++;
				lineStart = ++i;
			} else if (c === 32 || c === 9 || c === 13) {
				i++;
			} else break;
		}
	};

	const readString = (): { value: string; line: number } => {
		const start = i;
		const startLine = line;
		i++; // opening quote
		while (i < len) {
			const c = text.charCodeAt(i);
			if (c === 92) {
				// backslash escape
				i++;
				if (i < len) {
					if (text.charCodeAt(i) === 10) line++, (lineStart = i + 1);
					i++;
				}
			} else if (c === 34) {
				i++;
				break;
			} else {
				if (c === 10) line++, (lineStart = i + 1);
				i++;
			}
		}
		const raw = text.slice(start, i);
		try {
			return { value: JSON.parse(raw), line: startLine };
		} catch {
			return { value: raw.slice(1, raw.endsWith('"') ? -1 : undefined), line: startLine };
		}
	};

	while (i < len) {
		skipWs();
		if (i >= len) break;
		const ch = text[i]!;
		const top = stack[stack.length - 1];

		if (ch === '"') {
			const tok = readString();
			if (top?.type === "object") {
				if (top.expectKey) {
					skipWs();
					if (text[i] === ":") {
						i++;
						top.pendingKey = tok.value;
						top.expectKey = false;
						if (top.section === "root" && !topFields.has(tok.value)) topFields.set(tok.value, tok.line);
					}
				} else {
					if (top.section === "node-obj" && top.pendingKey === "id" && top.nodeId === undefined) {
						top.nodeId = tok.value;
						top.nodeIdLine = tok.line;
					} else if (top.section === "edge-obj") {
						if (top.pendingKey === "from" && top.edgeFrom === undefined) {
							top.edgeFrom = tok.value;
							top.edgeFromLine = tok.line;
						} else if (top.pendingKey === "to" && top.edgeTo === undefined) {
							top.edgeTo = tok.value;
						}
					}
					top.pendingKey = undefined;
				}
			}
			continue;
		}

		if (ch === "{") {
			const column = top?.section === "nodes-array" || top?.section === "edges-array" ? (text.slice(lineStart, i).trim() ? i - lineStart + 1 : 1) : undefined;
			i++;
			if (!top) {
				stack.push({ type: "object", section: "root", expectKey: true, startLine: line });
			} else if (top.type === "array" && top.section === "nodes-array") {
				stack.push({ type: "object", section: "node-obj", expectKey: true, startLine: line, column });
			} else if (top.type === "array" && top.section === "edges-array") {
				stack.push({ type: "object", section: "edge-obj", expectKey: true, startLine: line, column });
			} else {
				if (top.type === "object") top.pendingKey = undefined;
				stack.push({ type: "object", expectKey: true, startLine: line });
			}
			continue;
		}

		if (ch === "}") {
			i++;
			const closed = stack.pop();
			LINE_ENDS.lastIndex = i;
			const entry = closed && { startLine: closed.startLine, column: closed.column ?? 1, endLine: line, endColumn: LINE_ENDS.test(text) ? Infinity : i - lineStart + 1 };
			if (closed?.section === "node-obj" && closed.nodeId !== undefined) {
				nodes.push({ id: closed.nodeId, idLine: closed.nodeIdLine!, ...entry! });
			} else if (closed?.section === "edge-obj" && closed.edgeFrom !== undefined && closed.edgeTo !== undefined) {
				edges.push({ from: closed.edgeFrom, to: closed.edgeTo, line: closed.edgeFromLine ?? closed.startLine, ...entry! });
			}
			continue;
		}

		if (ch === "[") {
			i++;
			if (top?.type === "object" && top.section === "root" && top.pendingKey === "nodes" && !seenNodesArray) {
				seenNodesArray = true;
				top.pendingKey = undefined;
				stack.push({ type: "array", section: "nodes-array", startLine: line });
			} else if (top?.type === "object" && top.section === "root" && top.pendingKey === "edges" && !seenEdgesArray) {
				seenEdgesArray = true;
				top.pendingKey = undefined;
				stack.push({ type: "array", section: "edges-array", startLine: line });
			} else {
				if (top?.type === "object") top.pendingKey = undefined;
				stack.push({ type: "array", startLine: line });
			}
			continue;
		}

		if (ch === "]") {
			i++;
			stack.pop();
			continue;
		}

		if (ch === ",") {
			i++;
			if (top?.type === "object") {
				top.expectKey = true;
				top.pendingKey = undefined;
			}
			continue;
		}

		if (ch === ":") {
			i++;
			continue;
		}

		// Primitive token (number, boolean, null)
		while (i < len && !/[\s,:\[\]{}"]/.test(text[i]!)) i++;
		if (top?.type === "object") top.pendingKey = undefined;
	}

	return { topFields, nodes, edges };
}

/** Each node's 1-based line in the plan's text. */
export function nodeLines(text: string, plan: Plan): Map<string, number> {
	const ids = new Set(plan.nodes.map((n) => n.id));
	const result = new Map<string, number>();
	for (const entry of scanPlanJson(text).nodes) {
		if (ids.has(entry.id) && !result.has(entry.id)) result.set(entry.id, entry.idLine);
	}
	return result;
}

/**
 * Where the text cursor stands for a node to be chosen: in its line, and where several nodes share that, at its beginning.
 * Null where none is asked for, or it is not in the plan. After a change made in the chart the cursor is put there again: an
 * edit of several lines leaves it at one of its ends, on another node.
 */
export function nodePlace(text: string, plan: Plan, id: string | null | undefined): { line: number; column: number } | null {
	const entry = plan.nodes.some((node) => node.id === id) && scanPlanJson(text).nodes.find((each) => each.id === id);
	return entry ? { line: entry.idLine, column: entry.idLine > entry.startLine ? 1 : entry.column } : null;
}

/** Of what the lines of a text hold, the one at a place, or the first one in the line. */
const entryAt = <T extends ScannedEntry>(entries: T[], line: number, column?: number): T | undefined =>
	entries.find((each) => line >= each.startLine && line <= each.endLine && (column === undefined || ((line > each.startLine || column >= each.column) && (line < each.endLine || column <= each.endColumn))));

/** The node that holds the text cursor: the chart's selection. */
export function nodeAtLine(text: string, plan: Plan, line: number, column?: number): string | null {
	const ids = new Set(plan.nodes.map((n) => n.id));
	return entryAt(scanPlanJson(text).nodes.filter((each) => ids.has(each.id)), line, column)?.id ?? null;
}

/** The arrow that holds a place of the text. */
export function edgeAtLine(text: string, line: number, column?: number): { from: string; to: string } | null {
	const at = entryAt(scanPlanJson(text).edges, line, column);
	return at ? { from: at.from, to: at.to } : null;
}

/** What of the plan holds each place of its text: asked for many places, the text is read once. */
export function heldAt(text: string, plan: Plan): (line: number, column: number) => { node: PlanNode } | { edge: { from: string; to: string } } | null {
	const { nodes, edges } = scanPlanJson(text);
	const byId = new Map(plan.nodes.map((node) => [node.id, node]));
	return (line, column) => {
		const node = byId.get(entryAt(nodes, line, column)?.id ?? "");
		if (node) return { node };
		const edge = entryAt(edges, line, column);
		return edge ? { edge: { from: edge.from, to: edge.to } } : null;
	};
}

/** Where a finding points in the text. */
export function findingLine(text: string, plan: Plan, finding: Finding): number {
	const scanned = scanPlanJson(text);
	if (finding.node) {
		const ids = new Set(plan.nodes.map((n) => n.id));
		const hit = scanned.nodes.find((entry) => entry.id === finding.node && ids.has(entry.id)) ?? scanned.nodes.find((entry) => entry.id === finding.node);
		return hit?.idLine ?? 1;
	}
	if (finding.edge) {
		const { from, to } = finding.edge;
		const hit = scanned.edges.find((e) => e.from === from && e.to === to);
		if (hit) return hit.line;
	}
	if (finding.field) {
		const hit = scanned.topFields.get(finding.field);
		if (hit) return hit;
	}
	return 1;
}
