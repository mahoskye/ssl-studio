// The calls a rename leaves behind. The language server does not follow every way a procedure is reached (one that
// comes in with :INCLUDE, a method called through Me), and a rename then changes the procedure and not the call. Its
// call graph has those calls all the same: here they are held against the edits (ADR 0003: nothing is read here).
import { baseName } from "../../shared/paths";
import type { CallGraphIn } from "../graph/model";

/** An edit of a rename: its document, its line from 0, and the columns it replaces. */
export type NameEdit = { uri: string; line: number; start: number; end: number };
export type CallLeft = { uri: string; line: number };

/**
 * The calls that ask for `from` and are not among the `edits`, by the call graph as it was before them. Null when
 * that cannot be said: there is no graph, or the server was still reading the project. `sameForm` writes an address
 * the one way, as the server and the editor each write it their own.
 *
 * None, too, when what is renamed is not a procedure: a variable is nobody else's to call.
 */
export function callsLeft(graph: CallGraphIn | null, from: string, edits: readonly NameEdit[], sameForm: (uri: string) => string): CallLeft[] | null {
	if (!graph || !from || graph.indexing) return null;
	const name = from.toLowerCase();
	const parts = (n: string) => n.toLowerCase().split(/[.:]/);
	const edited = new Map<string, NameEdit[]>();
	for (const edit of edits) {
		const uri = sameForm(edit.uri);
		edited.set(uri, [...(edited.get(uri) ?? []), edit]);
	}
	// What is renamed is the procedure of that name whose own line is edited. One of the same name elsewhere is not.
	const renamed = graph.nodes.filter((n) => {
		if (n.kind === "unresolved" || n.kind === "script" || !n.location || parts(n.name).at(-1) !== name) return false;
		const { uri, range } = n.location;
		return edited.get(sameForm(uri))?.some((edit) => edit.line === range.start.line);
	});
	if (!renamed.length) return [];
	const scripts = new Set(renamed.map((n) => baseName(n.location!.uri).replace(/\.[^.]*$/, "").toLowerCase()));
	const targets = new Set(renamed.map((n) => n.id));
	for (const n of graph.nodes) {
		if (n.kind !== "unresolved") continue;
		// "MaxWalkDays" alone can be it, come in with an :INCLUDE; "Other.MaxWalkDays" names another script's.
		const asked = parts(n.name);
		if (asked.at(-1) === name && (asked.length === 1 || scripts.has(asked.at(-2)!))) targets.add(n.id);
	}
	const left = new Map<string, CallLeft>();
	for (const { to, location } of graph.edges) {
		if (!location || !targets.has(to)) continue;
		const uri = sameForm(location.uri);
		const { start, end } = location.range;
		const reached = edited.get(uri)?.some((edit) => edit.line === start.line && edit.start < (end.line === start.line ? end.character : Infinity) && edit.end > start.character);
		if (!reached) left.set(`${uri}:${start.line}:${start.character}`, { uri, line: start.line });
	}
	return [...left.values()];
}
