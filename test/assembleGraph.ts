// Builds a small call graph for a test from scripts, their procedures and the places one calls another. The app's
// own graph comes whole from the server (`fromCallGraph`).
import { procId, scriptOf, type Graph, type GraphEdge, type GraphNode, type ScriptIn } from "../src/view/graph/model";

export type CallIn = { callee: string; path: string; line: number };

/** Joins call sites to the procedures that contain them. A site outside any procedure counts as its script's top level. */
export function assemble(scripts: ScriptIn[], calls: CallIn[]): Graph {
	const nodes: GraphNode[] = scripts.flatMap((s) => s.procedures.map((p) => ({ id: procId(s.path, p.name), name: p.name, path: s.path, region: p.region, line: p.startLine })));
	const byPath = new Map(scripts.map((s) => [s.path, s]));
	const edges = new Map<string, GraphEdge>();
	const topLevel = new Set<string>();
	for (const call of calls) {
		const script = byPath.get(call.path);
		const caller = script?.procedures.find((p) => p.startLine <= call.line && call.line <= p.endLine);
		const from = caller ? procId(call.path, caller.name) : `${call.path}#`;
		if (!caller) topLevel.add(call.path);
		if (from === call.callee) continue; // recursion, or the declaration itself
		const key = `${from}→${call.callee}`;
		const edge = edges.get(key) ?? { from, to: call.callee, crossScript: scriptOf(call.callee) !== call.path, sites: [] };
		edge.sites.push({ path: call.path, line: call.line });
		edges.set(key, edge);
	}
	const extra = [...topLevel].filter((path) => !byPath.has(path)).sort((a, b) => a.localeCompare(b));
	const allScripts = extra.length ? [...scripts, ...extra.map((path): ScriptIn => ({ path, bytes: 0, procedures: [] }))] : scripts;
	return { scripts: allScripts, nodes, edges: [...edges.values()], topLevel: [...topLevel] };
}
