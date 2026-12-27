// Reactive bridge between the active Call Graph view and the context-coupled
// Palette panel so Graph controls, scope filters, folding actions, and legend
// items live cleanly in Palette while Call Graph is active.
import { createSignal } from "solid-js";
import type { FilterMode } from "./model";

export type GraphLegendEntry = {
	shape: "box" | "line";
	cls: string;
	words: string;
};

export type GraphTargetEntry = {
	id: string;
	label: string;
	meta: string;
};

export type ActiveGraphBridge = {
	mode: () => "graph" | "list";
	setMode: (next: "graph" | "list") => void;
	filterMode: () => FilterMode;
	focusId?: () => string | undefined;
	setFilterMode: (next: Exclude<FilterMode, "around">) => void;
	folding: () => boolean;
	allFolded: () => boolean;
	anyFolded: () => boolean;
	foldAll: (all: boolean) => void;
	gathered: () => boolean;
	toggleGathered: () => void;
	unresolved: () => boolean;
	unresolvedCount: () => number;
	toggleUnresolved: () => void;
	fit: () => void;
	refresh: () => void;
	scriptsStale?: () => boolean;
	tally: () => string;
	legend: () => GraphLegendEntry[];
	targets: () => GraphTargetEntry[];
	/** Narrows the graph to what is around a node; with nothing, shows all of it. */
	focusTarget: (id: string | null) => void;
};

const [activeGraphBridge, setActiveGraphBridge] = createSignal<ActiveGraphBridge | null>(null);
export { activeGraphBridge };

/** The node the graph is narrowed to, whether or not it is on screen: a place to go back to is a graph and what it showed. */
const [graphFocusId, setGraphFocusId] = createSignal<string | null>(null);
export { graphFocusId, setGraphFocusId };

/** Whether the graph still has a node: one that was renamed or taken out is no place to go back to. Yes while no graph is loaded. */
let hasNode: (id: string) => boolean = () => true;
export const graphHas = (id: string) => hasNode(id);
export const setGraphHas = (has: ((id: string) => boolean) | null) => void (hasNode = has ?? (() => true));

export function registerGraphBridge(bridge: ActiveGraphBridge): () => void {
	setActiveGraphBridge(bridge);
	return () => {
		setActiveGraphBridge((cur) => (cur === bridge ? null : cur));
	};
}
