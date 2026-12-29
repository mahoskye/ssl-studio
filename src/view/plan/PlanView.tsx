// Modern interactive flow chart view for a plan (`design/<name>.plan.json`,
// ADR 0005). Every visual action — hover '+' ports, drag-to-connect wires,
// insert-on-edge, shape drop from Palette, right-click menus, inline edits,
// and stage renames — produces one undoable text edit on the plan's Monaco
// model (ADR 0002). Assistant (Refine, Questions, Spec, Build, Tests) lives
// cleanly in the Palette panel's Assistant tab so the chart stays unobstructed.
import { elk } from "../elk";
import { createEffect, createMemo, createSignal, createUniqueId, flush, For, onCleanup, onSettled, Show, snapshot, untrack } from "solid-js";
import { CODE_FILE } from "../../shared/callPath";
import { DRAG_TYPE, dragEffect } from "../../shared/editorDocHelpers";
import { baseName, dirName, isInside, joinPath, relativeTo } from "../../shared/paths";
import { isCatalog, registryTitle, ticketKey, toneOf } from "../../shared/projectDocs";
import type { DocFile } from "../../shared/protocol";
import { backend, fileExists } from "../backend";
import { chosenAt } from "../chosenAt";
import { sayNotPutIn } from "../notPutIn";
import { ask, choose, quickPick, type QuickPickOption } from "../dialogs";
import { editors } from "../editor/EditorGroup";
import { monaco } from "../editor/monaco";
import { cycleRegionColor, regionColor } from "../editor/regions";
import { canvasMeasure, centredOn, clamp, clearLabels, clearOf, fitView, legibleScale, mapArea, nearest, outOfSight, recall, remember, reveal, roundedPath, wheelZoom, zoomAt, type Measure, type Point, type Rect } from "../graph/canvas";
import { Finder } from "../graph/Finder";
import { Minimap, type MapBox } from "../graph/Minimap";
import { pictureName, savePicture } from "../graph/picture";
import { Icon } from "../Icon";
import { ICON } from "../icons";
import { displayKeyForPlatform, isMacPlatform } from "../keys";
import { diagnostics } from "../lsp/session";
import { Menu, type MenuItem } from "../Menu";
import { showPanel } from "../panels/registry";
import { chooseFromMenu, type RowMenuEntry } from "../panels/RowMenu";
import { docs, isMarkdown } from "../project";
import { activePath, applyText, canonical, documents, folderForPath, historyChanged, holdsPendingEdit, isPathReadOnly, isPrimaryReadOnly, mention, notify, openedForALook, openFile, planMode, readOnlyFolderForPath, revealSignal, setFolderReadOnly, setPlanMode, setState, state, takeReveal, workspaceKey, workspaceResetEpoch } from "../state";
import { typedBox } from "../typedBox";
import { PlanTextView } from "./PlanTextView";
import {
	alignPlanNodes,
	batchOffsetPlanNodes,
	buildDriftAgentDraft,
	buildPlanAgentDraft,
	buildStageAgentDraft,
	buildStepAgentDraft,
	buildTestsAgentDraft,
	copySteps,
	hasCopiedSteps,
	marqueeMoved,
	marqueeNodeIds,
	pasteSteps,
	planHashMatches,
	planTargetsOf,
	planToMermaid,
	previewPlan,
	syncPlanMermaidInMarkdown,
	toggleSelection,
	type AlignAction,
	type NodeRect,
} from "./assist";
import { placesByTab, whileShown } from "../editor/places";
import { shouldPreserveExternalFocusOnMount } from "../shellEffects";
import { nodeStatuses } from "./build";
import { hasScopedSpecUnits, startBuild, startScopedBuild } from "./buildRun";
import { builtOf, chartChanges, pathsForNode, pathSummary, planPaths, shortPhrase, unitsOfNode } from "./built";
import {
	alongLine,
	barOfLast,
	applyRouteOffsets,
	besideLine,
	canAutoLayout,
	chartGraph,
	clampFloatBarLeft,
	CODE_INDICATOR_WORDS,
	codeIndicator,
	compactRoutes,
	crossings,
	cycleEdge,
	describeEdge,
	describeNode,
	edgeHandles,
	floatBarHalfWidth,
	leastHiding,
	topOfBar,
	edgeMidpoint,
	endsDrawnIn,
	FAR_LETTERS,
	NAMES_OVER, namesBeside, wordsFromAfar,
	fitRegionBounds,
	labelPoint,
	LINE,
	MARK_WORDS,
	nodeUnder,
	offsetFor,
	standsOff,
	placeEdgeLabel,
	planKeysForPlatform,
	rerouteMovedEdge,
	routeLength,
	routeOf,
	sizeNode,
	statusMark,
	turnedForStages,
	type ChartGraph,
	type CodeIndicator,
	type EdgeHandle,
	type LabelObstacle,
	type LayoutDirection,
	type Mark,
	type NodeState,
	type Sized,
} from "./chart";
import { recheckPlan } from "./check";
import { driftFor, movedScriptOf, openProcedure, openReference, openScript, resolveLinkedDocPath, resolvePlanScriptPath, resolveReference, workspaceResetTick } from "./drift";
import {
	addAfter,
	begun,
	addBranch,
	addCall,
	addEnd,
	addNodeDoc,
	addPlanTest,
	asksForWord,
	canEnd,
	checkPlan,
	connect,
	duplicateNode,
	insertOnEdge,
	isPlanPath,
	edgeAtLine,
	meetsAgain,
	nodeAtLine,
	nodeDocsOf,
	nodePlace,
	parsePlan,
	PROCEDURE_DRAG,
	toEnd,
	removeEdge,
	removeNode,
	removePlanTest,
	renameGroup,
	resetPlanLayout,
	reverseEdge,
	setDecision,
	setEdgeLabel,
	setEdgeRoute,
	setGroup,
	setGroupOffset,
	setKind,
	setNodeOffset,
	setText,
	SHAPE_DRAG,
	updatePlanTest,
	type Edit,
	type NodeKind,
	type Plan,
	type PlanGroup,
	type PlanNode,
	type PlanOffset,
	type RouteOffsets,
} from "./model";
import { codeName, pickCode, shortProcedureName } from "./codePick";
import { builderRequests, registerPlanBridge, requestPlanPaletteTab, type ScheduledBuildScope } from "./planBridge";
import "./planCanvas.css";
import { assistOf, createSpecState, planAgentHandoffOptions, planText, specPath, specState } from "./run";
import { updateAffectedTests, writeTests } from "./testScript";
import { pickTicketKey, ticketNamed } from "../ticketPick";

type Way = { from: string; to: string };
type Box = { id: string; x: number; y: number; width: number; height: number; /** How far it was drawn in. */ drawn?: Point; node?: PlanNode; lines: string[]; group?: string; memberCount?: number; pillWidth?: number };
type Line = {
	id: string;
	from: string;
	to: string;
	label?: string;
	shown: string;
	labelWidth: number;
	basePoints: Point[];
	points: Point[];
	route?: RouteOffsets;
	at: Point;
	mid: Point;
	missing: boolean;
	pending: boolean;
	removing: boolean;
	back: boolean;
};
type Layout = { boxes: Box[]; lines: Line[]; width: number; height: number };

type WireDrag = {
	fromId: string;
	startClient: Point;
	startCanvas: Point;
	curCanvas: Point;
	dragged: boolean;
	kind: "primary" | "branch";
};

type RouteDrag = {
	from: string;
	to: string;
	key: string;
	axis: "h" | "v";
	startClient: Point;
	startDelta: number;
	curDelta: number;
	moved: boolean;
};

type NodeDrag = {
	kind: "node" | "group";
	id: string;
	startClient: Point;
	startOffset: Point;
	curOffset: Point;
	moved: boolean;
	guideX?: number;
	guideY?: number;
	multiIds?: string[];
	delta?: Point;
};

/** Registered step-finder focus callbacks per editor group so Ctrl+F focuses whichever Plan Chart or Text view is active. */
const planFinders = new Map<number, () => void>();
/** Said when a wire or a shape is dropped on a node the assistant only suggests: there is nothing in the plan to connect to yet. */
const SUGGESTED_ONLY = "A suggested step is not in the plan yet: accept it in the Assistant first.";

/** Focuses the active Plan view's step Finder (works in both Chart and Text modes; returns false in Source or non-plan views). */
export function focusActivePlanFinder(): boolean {
	if (state.centerView !== "editors") return false;
	const group = state.activeGroup;
	const path = state.groups[group]?.active;
	if (!path || !isPlanPath(path) || planMode(path, group) === "source") return false;
	const fn = planFinders.get(group);
	if (!fn) return false;
	fn();
	return true;
}


const chosenSteps = chosenAt<{ lead: string | null; ids: string[]; edge: { from: string; to: string } | null }>();
const NODE_FONT_PX = 13;
const LABEL_FONT_PX = 12;
/** The plus that adds a step: the radius of what is seen, and of what takes a press. */
const PORT_SEEN = 9.5;
const PORT_HIT = 14;
const FIT_FLOOR = legibleScale(NODE_FONT_PX);
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2.5;
const FAR_UNDER = 0.56;
const FAR_NAME_PX = 11;
/** From here on a step has room for some of its words in the overview. Under it they stand beside the step. */
const FAR_WORDS_FROM = 0.36;
/** Under this a stage's name has no room over its steps: it is written across them, and only the steps in no stage have one. */
const FAR_STAGES_ONLY = 0.27;
const DIRECTION_KEY = "plan.direction";

const shortly = (text: string, most = 30) =>
	text.length <= most ? text : `${text.slice(0, text.lastIndexOf(" ", most) > 10 ? text.lastIndexOf(" ", most) : most).replace(/[,;:.]$/, "")}…`;
const measureName = canvasMeasure(`600 ${FAR_NAME_PX}px system-ui, sans-serif`, FAR_NAME_PX);

function probeMeasure(probe: () => SVGTextElement | undefined, fallback: Measure): Measure {
	const seen = new Map<string, number>();
	return (text) => {
		if (!text) return 0;
		const known = seen.get(text);
		if (known !== undefined) return known;
		let width = 0;
		try {
			const el = probe();
			if (el?.isConnected) {
				el.textContent = text;
				width = el.getComputedTextLength();
			}
		} catch {
			width = 0;
		}
		if (!(width > 0)) return fallback(text);
		seen.set(text, width);
		return width;
	};
}

type ChartGraphWithGroups = ChartGraph & { groupElkIds?: ReadonlyMap<string, string> };

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const finitePoint = (pt: Point): Point => ({ x: Number.isFinite(pt.x) ? pt.x : 0, y: Number.isFinite(pt.y) ? pt.y : 0 });
const safeOffset = (offset: PlanOffset | undefined, dir: LayoutDirection): Point => finitePoint(offsetFor(offset, dir));
const isGroupBox = (b: Box): boolean => !b.node && b.group !== undefined;
/** Where the name of a stage is drawn on its box. */
const stageName = (b: Box) => ({ x: b.x + 10, y: b.y + 8, width: b.pillWidth ?? 82, height: 22 });

export type ElkBoxResolution =
	| { kind: "node"; id: string; node: PlanNode }
	| { kind: "group"; id: string; group: PlanGroup };

/** Resolves an ELK node back to its plan group (via `groupElkIds` first to avoid node/group ID collisions) or plan node. */
export function resolveElkBoxKind(
	elkId: string,
	nodes: readonly PlanNode[],
	groups: readonly PlanGroup[],
	groupElkIds?: ReadonlyMap<string, string>,
): ElkBoxResolution | null {
	const mappedGroupId = groupElkIds?.get(elkId);
	if (mappedGroupId !== undefined) {
		const group = groups.find((g) => g.id === mappedGroupId);
		return group ? { kind: "group", id: group.id, group } : null;
	}
	const node = nodes.find((p) => p.id === elkId);
	if (node) return { kind: "node", id: node.id, node };
	const group = groups.find((g) => g.id === elkId);
	if (group) return { kind: "group", id: group.id, group };
	return null;
}

/** Default text label for newly inserted or dropped flowchart shapes. */
export function defaultNodeLabel(kind: NodeKind, ref?: string): string {
	if (kind === "decision") return "Decision?";
	if (kind === "call") return ref || "Call procedure";
	if (kind === "end") return "End";
	if (kind === "start") return "Start";
	return "New step";
}

/** Removes deleted node IDs from a multi-selection set, returning the original Set when nothing changed. */
export function pruneSelectedIds(prev: ReadonlySet<string>, validIds: ReadonlySet<string>): Set<string> {
	if (!prev.size) return prev as Set<string>;
	let changed = false;
	for (const id of prev) {
		if (!validIds.has(id)) {
			changed = true;
			break;
		}
	}
	return changed ? new Set([...prev].filter((id) => validIds.has(id))) : (prev as Set<string>);
}

/** Keeps multi-selection synced when cursor selection changes externally (Undo, split Source edit, etc.). */
export function syncSelectedIds(prev: ReadonlySet<string>, sel: string | null): Set<string> {
	if (!sel) return prev.size ? new Set<string>() : (prev as Set<string>);
	return prev.has(sel) ? (prev as Set<string>) : new Set([sel]);
}

async function layoutPlan(plan: Plan, measure: { node: Measure; label: Measure; stage: Measure }, direction: LayoutDirection): Promise<Layout> {
	const sized = new Map<string, Sized>();
	for (const n of plan.nodes) if (!sized.has(n.id)) sized.set(n.id, sizeNode(n.kind, n.text, measure.node));
	const first = await layoutWith(chartGraph(plan, sized, "EAST", "NORTH", direction), sized, measure, direction);
	let best = first;
	for (const loopTip of first.sided ? (["EAST", "WEST"] as const) : (["EAST"] as const))
		for (const returnsAt of first.returning ? (["NORTH", "WEST"] as const) : (["NORTH"] as const)) {
			if (loopTip === "EAST" && returnsAt === "NORTH") continue;
			const next = await layoutWith(chartGraph(plan, sized, loopTip, returnsAt, direction), sized, measure, direction);
			if (next.crossings < best.crossings || (next.crossings === best.crossings && next.length < best.length)) best = next;
		}
	return best.layout;
}

async function layoutWith(
	{ graph, nodes, edges, groups, reversed, sided, returning, groupElkIds }: ChartGraphWithGroups,
	sized: ReadonlyMap<string, Sized>,
	measure: { node: Measure; label: Measure; stage: Measure },
	direction: LayoutDirection,
): Promise<{ layout: Layout; crossings: number; length: number; sided: boolean; returning: boolean }> {
	const result: any = await elk.layout(graph as any);
	const boxes: Box[] = [];
	const walk = (n: any, ox: number, oy: number) => {
		const x = ox + (n.x ?? 0);
		const y = oy + (n.y ?? 0);
		if (n !== result) {
			const resolved = resolveElkBoxKind(String(n.id), nodes, groups, groupElkIds);
			if (resolved?.kind === "group") {
				const groupObj = resolved.group;
				const memberCount = nodes.filter((m) => m.group === groupObj.id).length;
				const pillWidth = Math.max(
					84,
					22 + Math.ceil(measure.stage(groupObj.name || "(unnamed)")) + 14 + String(memberCount).length * 7 + 10,
				);
				boxes.push({
					id: groupObj.id,
					x,
					y,
					width: n.width,
					height: n.height,
					node: undefined,
					lines: [],
					group: groupObj.name,
					memberCount,
					pillWidth,
				});
			} else if (resolved?.kind === "node") {
				const node = resolved.node;
				boxes.push({
					id: node.id,
					x,
					y,
					width: n.width,
					height: n.height,
					node,
					lines: sized.get(node.id)?.lines ?? [],
				});
			}
		}
		for (const c of n.children ?? []) walk(c, x, y);
	};
	walk(result, 0, 0);
	const diamond = (id: string) => boxes.find((b) => b.id === id && b.node?.kind === "decision");
	const placedLabels: { x: number; y: number; width: number; height: number }[] = [];
	const rawEdges: { e: any; index: number; edge: Plan["edges"][number]; points: Point[] }[] = (result.edges ?? []).map((e: any) => {
		const index = Number(String(e.id).slice(1));
		const edge = edges[index]!;
		const section = e.sections?.[0];
		const points = routeOf(
			section ? [section.startPoint, ...(section.bendPoints ?? []), section.endPoint] : [],
			reversed.has(index),
			diamond(edge.from),
			diamond(edge.to),
		);
		return { e, index, edge, points };
	});
	const stageOf = new Map(nodes.map((n) => [n.id, n.group]));
	const cameFrom = new Map(edges.map((e) => [e.to, e.from]));
	const drawn = endsDrawnIn(
		boxes,
		rawEdges.map((r) => ({ from: r.edge.from, to: r.edge.to, points: r.points })),
		// Out of its stage it does not come: the frame is drawn round where it stood.
		(id) => boxes.some((b) => b.id === id && b.node?.kind === "end") && stageOf.get(cameFrom.get(id) ?? "") === stageOf.get(id),
		direction,
	);
	const moved = drawn.boxes.some((b, i) => b.x !== boxes[i]!.x || b.y !== boxes[i]!.y);
	boxes.splice(0, boxes.length, ...drawn.boxes.map((b, i) => (b.x === boxes[i]!.x && b.y === boxes[i]!.y ? b : { ...b, drawn: { x: b.x - boxes[i]!.x, y: b.y - boxes[i]!.y } })));
	const obstacles = labelObstaclesOf(boxes);
	const compacted = compactRoutes(
		rawEdges.map((r, i) => ({ to: r.edge.to, points: drawn.routes[i]! })),
		boxes,
	);
	const lines: Line[] = rawEdges.map(({ e, index, edge }, ri) => {
		const basePoints = compacted[ri]!;
		const rawLabel = textOf(edge.label);
		const missing = Boolean(diamond(edge.from)) && !rawLabel.trim();
		const shown = rawLabel.trim() || (missing ? "label?" : "");
		const labelWidth = shown ? Math.ceil(measure.label(shown)) + 16 : 0;
		const at = shown ? placeEdgeLabel(basePoints, labelWidth, obstacles, placedLabels) : labelPoint(basePoints, 0);
		if (shown) placedLabels.push({ x: at.x - labelWidth / 2, y: at.y - 10.5, width: labelWidth, height: 21 });
		const mid = placeMidpoint(basePoints, shown ? at : null, labelWidth);
		return {
			id: e.id,
			from: edge.from,
			to: edge.to,
			label: rawLabel || undefined,
			shown,
			labelWidth,
			basePoints,
			points: basePoints,
			at,
			mid,
			missing,
			pending: Boolean(edge.pending),
			removing: Boolean(edge.removing),
			back: reversed.has(index),
		};
	});
	const nodeBoxes = boxes.filter((b) => b.node);
	const nodeGroup = new Map(nodeBoxes.map((b) => [b.id, b.node?.group]));
	const fittedBoxes = boxes.map((b) => {
		if (!isGroupBox(b)) return b;
		const members = nodeBoxes.filter((m) => m.node?.group === b.id);
		const contained = lines
			.filter((l) => nodeGroup.get(l.from) === b.id && nodeGroup.get(l.to) === b.id)
			.map((l) => ({
				points: l.points,
				labelBox: l.shown && l.labelWidth > 0 ? { x: l.at.x - l.labelWidth / 2, y: l.at.y - 10.5, width: l.labelWidth, height: 21 } : undefined,
			}));
		const next = fitRegionBounds(members, contained, { minWidth: (b.pillWidth ?? 90) + 20, floor: b });
		return next ? { ...b, ...next } : b;
	});
	// What ELK left free round the chart is still free when the ends have come in, and no more than that.
	const reach = (from: "x" | "y", size: "width" | "height") =>
		(moved ? 12 : 0) + Math.max(0, ...fittedBoxes.map((b) => b[from] + b[size]), ...(moved ? lines.flatMap((l) => [...l.basePoints.map((p) => p[from]), l.at[from] + (from === "x" ? l.labelWidth / 2 : 11)]) : [result[size] as number]));
	const [maxX, maxY] = [reach("x", "width"), reach("y", "height")];
	return { layout: { boxes: fittedBoxes, lines, width: maxX, height: maxY }, crossings: crossings(lines.map((l) => l.basePoints)), length: routeLength(lines.map((l) => l.basePoints)), sided, returning };
}

function labelObstaclesOf(boxes: readonly Box[]): LabelObstacle[] {
	const out: LabelObstacle[] = [];
	for (const b of boxes) {
		if (b.node) {
			out.push({ x: b.x, y: b.y, width: b.width, height: b.height, shape: b.node.kind === "decision" ? "diamond" : "rect" });
		} else if (isGroupBox(b)) {
			// Stage header pill + top border band so branch labels stay cleanly above stage titles.
			out.push({ x: b.x + 6, y: b.y - 2, width: (b.pillWidth ?? Math.min(b.width - 12, 160)) + 8, height: 34, shape: "rect" });
		}
	}
	return out;
}

function placeMidpoint(points: readonly Point[], labelAt: Point | null, labelWidth: number): Point {
	let mid = edgeMidpoint(points);
	if (labelAt && Math.hypot(mid.x - labelAt.x, mid.y - labelAt.y) < Math.max(30, labelWidth / 2 + 12)) {
		let bestPt = mid;
		let bestDist = -1;
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1]!;
			const b = points[i]!;
			const segMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const dist = Math.hypot(segMid.x - labelAt.x, segMid.y - labelAt.y);
			if (dist > bestDist) {
				bestDist = dist;
				bestPt = segMid;
			}
		}
		mid = bestDist >= 22 ? bestPt : { x: labelAt.x + labelWidth / 2 + 16, y: labelAt.y };
	}
	return mid;
}

const pathOf = (points: Point[]) => roundedPath(points, 12);

/** Smooth cubic Bezier path for live wire-dragging preview. */
function bezierWire(a: Point, b: Point, dir: LayoutDirection): string {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	if (dir === "RIGHT") {
		const c = Math.max(36, Math.abs(dx) * 0.45);
		return `M${a.x},${a.y} C${a.x + c},${a.y} ${b.x - c},${b.y} ${b.x},${b.y}`;
	}
	const c = Math.max(36, Math.abs(dy) * 0.45);
	return `M${a.x},${a.y} C${a.x},${a.y + c} ${b.x},${b.y - c} ${b.x},${b.y}`;
}

/** Distance from point P to line segment AB (used for drag-over-edge hit testing). */
function distToSegment(p: Point, a: Point, b: Point): number {
	const vx = b.x - a.x;
	const vy = b.y - a.y;
	const lenSq = vx * vx + vy * vy;
	if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq));
	return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

const MARK_PATHS: Record<Mark, string> = {
	passed: "M-3.4,0.2 L-1,2.6 L3.4,-2.4",
	stuck: "M0,-3.6 L0,0.8 M0,3.5 L0,3.6",
	running: "M-3.2,0 L-3.2,0.1 M0,0 L0,0.1 M3.2,0 L3.2,0.1",
	changed: "M0,-3.4 L3.4,2.6 L-3.4,2.6 Z",
	skipped: "M-1.8,-2.8 L-1.8,2.8 M1.8,-2.8 L1.8,2.8",
	gone: "M-2.8,-2.8 L2.8,2.8 M2.8,-2.8 L-2.8,2.8",
};

function typingElsewhere() {
	if (typeof document === "undefined" || typeof HTMLElement === "undefined") return false;
	const el = document.activeElement;
	return el instanceof HTMLElement && !el.closest(".monaco-editor") && el.matches("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}

const MULTI_ALIGN_BUTTONS: readonly { action: AlignAction; full: string; short: string; title: string; label: string; min: number }[] = [
	{ action: "left", full: "Align L", short: "L", title: "Align selected nodes to left edge", label: "Align left", min: 2 },
	{ action: "center", full: "Center", short: "C", title: "Align selected nodes to horizontal center", label: "Align center", min: 2 },
	{ action: "top", full: "Top", short: "T", title: "Align selected nodes to top edge", label: "Align top", min: 2 },
	{ action: "distribute-h", full: "Dist H", short: "H", title: "Distribute selected nodes horizontally", label: "Distribute horizontally", min: 3 },
	{ action: "distribute-v", full: "Dist V", short: "V", title: "Distribute selected nodes vertically", label: "Distribute vertically", min: 3 },
];

/** Computes a workspace-relative SVG filename for `savePicture()` without a leading slash for root-level or secondary-folder plans. */
export function planPictureSuggestedPath(root: string | undefined, planPath: string, title?: string): string {
	const fileName = pictureName(title || "plan");
	if (!root || !isInside(root, planPath)) return fileName;
	const relDir = relativeTo(root, dirName(planPath)).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	return relDir && relDir !== "." ? joinPath(relDir, fileName) : fileName;
}

/** The part of a chart one was looking at, or that it was fitted to the window, and the steps that were chosen. */
type ChartPlace = { view: { x: number; y: number; scale: number }; fitted: "legible" | "whole" | null; chosen: Set<string> };
const chartPlaces = placesByTab<ChartPlace>();

export function PlanView(props: { path: string; group: number; mode?: "text" | "chart" }) {
	let unmounted = false;
	onCleanup(() => {
		unmounted = true;
	});
	const isTextMode = () => props.mode === "text";
	const doc = () => documents.get(props.path);
	const [text, setTextSignal] = createSignal(() => doc()?.model.getValue() ?? "");
	const parsed = createMemo(() => parsePlan(text()));
	const plan = () => parsed().plan;
	const [baseLayout, setBaseLayout] = createSignal<Layout | null>(null);
	const left = untrack(() => chartPlaces.of(props.path, props.group));
	const [view, setView] = createSignal(left && !left.fitted ? left.view : { x: 20, y: 20, scale: 1 });
	const [direction, setDirectionSignal] = createSignal<LayoutDirection>(recall(DIRECTION_KEY) === "RIGHT" ? "RIGHT" : "DOWN");
	const [edge, setEdge] = createSignal<{ from: string; to: string } | null>(null);
	const [selectedIds, setSelectedIds] = createSignal<Set<string>>(new Set(left?.chosen));
	const [marquee, setMarquee] = createSignal<{ start: Point; cur: Point } | null>(null);
	const [linking, setLinking] = createSignal<string | null>(null);
	const [walked, setWalked] = createSignal<string[] | null>(null);
	const [activePathIndex, setActivePathIndexSignal] = createSignal<number | null>(null);
	const builder = builderRequests();
	let focusFinder: (() => void) | undefined;
	createEffect(
		() => props.group,
		(g) => {
			const trigger = () => focusFinder?.();
			planFinders.set(g, trigger);
			return () => {
				if (planFinders.get(g) === trigger) planFinders.delete(g);
			};
		},
	);
	const [pointed, setPointed] = createSignal<string | null>(null);
	const [peeked, setPeeked] = createSignal<{ id: string; pinned: boolean } | null>(null);
	let peekTimer: ReturnType<typeof setTimeout> | undefined;
	onCleanup(() => peekTimer && clearTimeout(peekTimer));
	const [keysOpen, setKeysOpen] = createSignal(false);
	const [compact, setCompact] = createSignal(false);
	const [tight, setTight] = createSignal(false);
	const [ultraTight, setUltraTight] = createSignal(false);
	const [canvasSize, setCanvasSize] = createSignal<{ width: number; height: number }>({ width: 0, height: 0 });
	const [panning, setPanning] = createSignal(false);
	/** What the box is open on. `then`: the way out that asks for its word next. `typed`: the letter that opened the box. */
	const [editing, setEditing] = createSignal<{ node: string; then?: Way } | (Way & { typed?: string }) | null>(null);
	// Direct authoring drag states: live node/stage dragging, rubber-band wire dragging, segment route dragging, and Palette drop targets.
	const [nodeDrag, setNodeDrag] = createSignal<NodeDrag | null>(null);
	const [wireDrag, setWireDrag] = createSignal<WireDrag | null>(null);
	const [routeDrag, setRouteDrag] = createSignal<RouteDrag | null>(null);
	const [dropNodeId, setDropNodeId] = createSignal<string | null>(null);
	const [dropEdgeKey, setDropEdgeKey] = createSignal<string | null>(null);

	const gridId = createUniqueId();
	const arrowPrefix = createUniqueId();
	const arrowId = (kind: string) => `${arrowPrefix}-arrow-${kind}`;
	const keysId = createUniqueId();

	const allPaths = createMemo(() => {
		const p = plan();
		return p ? planPaths(p) : { paths: [], truncated: false };
	});
	const setActivePathIndex = (index: number | null) => {
		const count = allPaths().paths.length;
		if (index === null || !count || index < 0 || index >= count) {
			setActivePathIndexSignal(null);
			setWalked(null);
			return;
		}
		setActivePathIndexSignal(index);
		setWalked(allPaths().paths[index]!.steps.map((s) => s.id));
	};
	const stepActivePath = (by: 1 | -1) => {
		const count = allPaths().paths.length;
		if (!count) return;
		const cur = activePathIndex();
		const next = cur === null ? (by > 0 ? 0 : count - 1) : (cur + by + count) % count;
		setActivePathIndex(next);
	};
	createEffect(
		() => [activePathIndex(), allPaths().paths] as const,
		([idx, list]) => {
			if (idx === null) return;
			if (!list[idx]) {
				setActivePathIndexSignal(null);
				setWalked(null);
			} else {
				setWalked(list[idx]!.steps.map((s) => s.id));
			}
		},
	);
	const activePathInfo = createMemo(() => {
		const idx = activePathIndex();
		const list = allPaths().paths;
		const p = plan();
		if (idx === null || !list[idx]) return null;
		return { index: idx, total: list.length, summary: pathSummary(list[idx]!, list, p) };
	});

	const onPath = createMemo(() => {
		const path = walked();
		return path ? { nodes: new Set(path), ways: new Set(path.slice(1).map((to, i) => `${path[i]}>${to}`)) } : null;
	});

	const setDirection = (next: LayoutDirection) => {
		if (next === direction()) return;
		setDirectionSignal(next);
		remember(DIRECTION_KEY, next);
		fitted = fittedWhole = false;
	};
	const toggleDirection = () => setDirection(direction() === "DOWN" ? "RIGHT" : "DOWN");

	let canvas!: HTMLDivElement;
	/** The zoom buttons, which lie over the chart's lower left corner. */
	let controls: HTMLDivElement | undefined;
	let nodeProbe: SVGTextElement | undefined;
	let labelProbe: SVGTextElement | undefined;
	let stageProbe: SVGTextElement | undefined;
	// One that was fitted is fitted again: the window may have another size.
	let fitted = Boolean(left && !left.fitted);
	let fittedView: { x: number; y: number; scale: number } | null = null;
	let fittedWhole = left?.fitted === "whole";
	const keepPlace = () =>
		untrack(() => fitted && chartPlaces.keep(props.path, props.group, { view: view(), fitted: view() !== fittedView ? null : fittedWhole ? "whole" : "legible", chosen: new Set(selectedIds()) }));
	onCleanup(whileShown(() => props.path, () => props.group, keepPlace));
	onCleanup(keepPlace);
	/** How many suggested steps were in the chart when it was last laid out. */
	let seen: number | null = null;

	const measure = {
		node: probeMeasure(() => nodeProbe, canvasMeasure(`${NODE_FONT_PX}px system-ui, sans-serif`, NODE_FONT_PX)),
		label: probeMeasure(() => labelProbe, canvasMeasure(`${LABEL_FONT_PX}px system-ui, sans-serif`, LABEL_FONT_PX)),
		stage: probeMeasure(() => stageProbe, canvasMeasure(`600 12px system-ui, sans-serif`, 12)),
	};

	/** Converts viewport client coordinates into SVG canvas coordinates. */
	const clientToCanvas = (clientX: number, clientY: number): Point => {
		const rect = canvas.getBoundingClientRect();
		const v = view();
		return { x: (clientX - rect.left - v.x) / v.scale, y: (clientY - rect.top - v.y) / v.scale };
	};

	const hitNodeAt = (pt: Point, excludeId?: string) => nodeUnder(layout()?.boxes ?? [], pt, excludeId);
	/** The node a drag may land on at a point: one that is in the plan. A suggested node is not lit as a target. */
	const dropNodeAt = (pt: Point, excludeId?: string): string | null => {
		const over = hitNodeAt(pt, excludeId);
		return over && !over.suggested ? over.id : null;
	};

	const hitEdgeAt = (pt: Point): Line | null => {
		const l = layout();
		if (!l) return null;
		let best: Line | null = null;
		let bestDist = 18;
		for (const line of l.lines) {
			for (let i = 1; i < line.points.length; i++) {
				const d = distToSegment(pt, line.points[i - 1]!, line.points[i]!);
				if (d < bestDist) {
					bestDist = d;
					best = line;
				}
			}
		}
		return best;
	};

	let canvasWatchCleanup: (() => void) | undefined;
	let canvasElCleanup: (() => void) | undefined;
	onCleanup(() => {
		canvasWatchCleanup?.();
		canvasWatchCleanup = undefined;
		canvasElCleanup?.();
		canvasElCleanup = undefined;
	});
	const watchCanvas = (el: HTMLDivElement) => {
		canvasWatchCleanup?.();
		canvasWatchCleanup = undefined;
		if (typeof ResizeObserver === "undefined") return;
		let frame = 0;
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			const width = rect?.width ?? 0;
			const height = rect?.height ?? 0;
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const rw = Math.round(width);
				const rh = Math.round(height);
				setCanvasSize((prev) => (prev.width === rw && prev.height === rh ? prev : { width: rw, height: rh }));
				setCompact(width > 0 && width < 540);
				setTight(width > 0 && width < 390);
				setUltraTight(width > 0 && width < 300);
				if (!untrack(isTextMode) && width >= 10 && height >= 10) {
					if (!fitted && untrack(layout)) {
						if (fitAgain()) fitted = true;
					} else if (untrack(view) === fittedView) {
						queueMicrotask(() => void fitAgain());
					}
				}
			});
		});
		observer.observe(el);
		canvasWatchCleanup = () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
		};
	};
	const bindCanvas = (el: HTMLDivElement) => {
		canvas = el;
		canvasElCleanup?.();
		canvasElCleanup = undefined;
		el.addEventListener?.("click", () => {
			clicked = true;
			setTimeout(() => (clicked = false));
		}, true);
		if (!fitted && !untrack(isTextMode) && untrack(layout) && fitAgain()) fitted = true;
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			const w = rect?.width ?? 0;
			const h = rect?.height ?? 0;
			if (!fitted && w >= 10 && h >= 10 && !untrack(isTextMode) && untrack(layout)) {
				if (fitAgain()) fitted = true;
			}
		});
		observer.observe(el);
		canvasElCleanup = () => observer.disconnect();
	};

	const refocus = () => queueMicrotask(() => !editing() && !isTextMode() && canvas?.focus());
	const after = (e: MouseEvent) => {
		if (e.detail > 0) refocus();
	};

	onSettled(() => {
		const model = doc()?.model;
		if (!model) return;
		const sub = model.onDidChangeContent(() => setTextSignal(model.getValue()));
		recheckPlan(model.uri.toString());
		goToPlace();
		const stopReveal = revealSignal.listen((path) => path === props.path && goToPlace());
		const look = openedForALook(props.path);
		const keepExternalFocus = shouldPreserveExternalFocusOnMount(canvas?.closest(".group") ?? canvas, document.activeElement, document.body);
		if (!look && !keepExternalFocus) {
			queueMicrotask(() => {
				if (unmounted || typeof document === "undefined") return;
				if (shouldPreserveExternalFocusOnMount(canvas?.closest(".group") ?? canvas, document.activeElement, document.body)) return;
				if (!typingElsewhere() && !document.querySelector(".overlay")) canvas?.focus();
			});
		}
		return () => {
			stopReveal();
			sub.dispose();
		};
	});

	// Re-run ELK only when chart topology, text, labels, groups, suggestions, or direction change — NOT on manual drag offsets.
	const layoutInput = createMemo(
		() => {
			const p = plan();
			if (!p) return { key: "", plan: null as Plan | null, suggestions: [] as ReturnType<typeof assistOf>["suggestions"], dir: "DOWN" as LayoutDirection };
			const suggestions = assistOf(props.path).suggestions;
			const dir = direction();
			const preview = previewPlan(p, suggestions);
			const key = JSON.stringify({
				dir,
				g: preview.groups.map((g) => [g.id, g.name]),
				n: preview.nodes.map((n) => [n.id, n.kind, n.text, n.group ?? "", Boolean(n.pending)]),
				e: preview.edges.map((e) => [e.from, e.to, textOf(e.label), Boolean(e.pending), Boolean(e.removing)]),
				t: [...turnedForStages(preview)],
			});
			return { key, plan: p, suggestions, dir };
		},
		{ equals: (a, b) => a.key === b.key },
	);

	let layoutRun = 0;
	onCleanup(() => ++layoutRun);
	/** The arrow keys that were pressed before the chart was laid out for the first time: they are taken once it is. */
	const early: KeyboardEvent[] = [];
	createEffect(
		() => layoutInput(),
		({ key, plan: p, suggestions, dir }) => {
			if (!key || !p) {
				early.length = 0;
				++layoutRun;
				return;
			}
			const run = ++layoutRun;
			void (async () => {
				try {
					const next = await layoutPlan(previewPlan(p, suggestions), measure, dir);
					if (run !== layoutRun) return;
					setBaseLayout(next);
					flush();
					if (!fitted) {
						if (fitAgain()) fitted = true;
					} else if (seen !== null && suggestions.length !== seen) fit();
					seen = suggestions.length;
					// The keyboard goes into a box, and back, once a key is done.
					for (const key of early.splice(0)) (pressAgain(key), await Promise.resolve());
				} catch (e: any) {
					if (run !== layoutRun) return;
					early.length = 0;
					notify(`Could not lay out the chart: ${e?.message ?? e}`, "error");
				}
			})();
			return () => {
				++layoutRun;
			};
		},
	);

	// Pure synchronous 60fps layout projection: overlays saved + live node/stage/wire offsets onto ELK's base layout.
	const layout = createMemo<Layout | null>(() => {
		const base = baseLayout();
		if (!base) return null;
		const p = plan();
		const dir = direction();
		const drag = nodeDrag();
		const rDrag = routeDrag();
		const suggestions = assistOf(props.path).suggestions;
		const livePlan = p ? previewPlan(p, suggestions) : null;
		const nodeMap = new Map((livePlan?.nodes ?? []).map((n) => [n.id, n]));
		const groupMap = new Map((livePlan?.groups ?? []).map((g) => [g.id, g]));
		const edgeMap = new Map((livePlan?.edges ?? []).map((e) => [`${e.from}>${e.to}`, e]));

		const groupDeltaOf = (gid: string | undefined): Point => {
			if (!gid) return { x: 0, y: 0 };
			if (drag?.kind === "group" && drag.id === gid && drag.moved) return finitePoint(drag.curOffset);
			return safeOffset(groupMap.get(gid)?.offset, dir);
		};
		const drawnBy = new Map(base.boxes.map((b) => [b.id, b.drawn]));
		/** From where the layout shows it, which for an end that was drawn in is not where ELK put it. */
		const nodeOwnDeltaOf = (nid: string): Point => {
			const drawn = drawnBy.get(nid);
			const { x, y } = finitePoint(standsOff(nodeMap.get(nid)?.offset, dir, drawn));
			const shown = (p: Point) => finitePoint({ x: p.x - (drawn?.x ?? 0), y: p.y - (drawn?.y ?? 0) });
			if (drag?.kind === "node" && drag.moved) {
				if (drag.id === nid) return shown(drag.curOffset);
				if (drag.multiIds?.includes(nid) && drag.delta) return shown({ x: x + drag.delta.x, y: y + drag.delta.y });
			}
			return shown({ x, y });
		};

		const nodeBoxes = new Map<string, Box>();
		const nodeDeltas = new Map<string, Point>();
		const shiftedNodes: Box[] = [];
		for (const b of base.boxes) {
			if (!b.node) continue;
			const fresh = nodeMap.get(b.id) ?? b.node;
			const gd = groupDeltaOf(fresh.group);
			const nd = nodeOwnDeltaOf(b.id);
			const delta = finitePoint({ x: gd.x + nd.x, y: gd.y + nd.y });
			const shifted: Box = { ...b, node: fresh, x: b.x + delta.x, y: b.y + delta.y };
			nodeBoxes.set(b.id, shifted);
			nodeDeltas.set(b.id, delta);
			shiftedNodes.push(shifted);
		}

		const nodeGroup = new Map(shiftedNodes.map((b) => [b.id, b.node?.group]));
		const routed = base.lines.map((line) => {
			const key = `${line.from}>${line.to}`;
			const fromBox = nodeBoxes.get(line.from);
			const toBox = nodeBoxes.get(line.to);
			const fromDelta = nodeDeltas.get(line.from) ?? { x: 0, y: 0 };
			const toDelta = nodeDeltas.get(line.to) ?? { x: 0, y: 0 };
			const routedBase =
				fromBox && toBox && fromBox.node && toBox.node
					? rerouteMovedEdge(line.basePoints, fromBox, toBox, fromDelta, toDelta, fromBox.node.kind, toBox.node.kind, dir, line.back)
					: line.basePoints;
			const savedRoute = edgeMap.get(key)?.route;
			const draggingThis = rDrag && rDrag.from === line.from && rDrag.to === line.to ? rDrag : null;
			const effectiveRoute = draggingThis ? { ...(savedRoute ?? {}), [draggingThis.key]: draggingThis.curDelta } : savedRoute;
			const points = applyRouteOffsets(routedBase, effectiveRoute);
			const hasCustomRoute = Boolean(draggingThis) || Boolean(effectiveRoute && Object.keys(effectiveRoute).length > 0);
			const moved = fromDelta.x !== 0 || fromDelta.y !== 0 || toDelta.x !== 0 || toDelta.y !== 0 || hasCustomRoute;
			return { key, line, routedBase, savedRoute, points, hasCustomRoute, moved };
		});

		// Stage containers always enclose all member nodes, contained lines (both endpoints inside), and their labels with REGION_PADDING.
		const fitGroups = (labelByKey?: Map<string, Rect>): Box[] => {
			const out: Box[] = [];
			for (const g of base.boxes) {
				if (!isGroupBox(g)) continue;
				const members = shiftedNodes.filter((n) => n.node?.group === g.id);
				const gd = groupDeltaOf(g.id);
				const anyMemberMoved = members.some((m) => {
					const nd = nodeOwnDeltaOf(m.id);
					return nd.x !== 0 || nd.y !== 0;
				});
				const contained = routed.filter((r) => nodeGroup.get(r.line.from) === g.id && nodeGroup.get(r.line.to) === g.id);
				const anyContainedRouteCustom = contained.some((r) => r.hasCustomRoute);
				const floor = !anyMemberMoved && !anyContainedRouteCustom ? { x: g.x + gd.x, y: g.y + gd.y, width: g.width, height: g.height } : undefined;
				const next = fitRegionBounds(
					members,
					contained.map((r) => ({ points: r.points, labelBox: labelByKey?.get(r.key) })),
					{ minWidth: (g.pillWidth ?? 90) + 20, floor },
				);
				out.push(next ? { ...g, ...next } : { ...g, x: g.x + gd.x, y: g.y + gd.y });
			}
			return out;
		};

		const prelimGroups = fitGroups();
		const obstacles = labelObstaclesOf([...prelimGroups, ...shiftedNodes]);
		const placedLabels: Rect[] = [];
		const labelByKey = new Map<string, Rect>();
		const lines: Line[] = routed.map(({ key, line, routedBase, savedRoute, points, moved }) => {
			const at = moved ? (line.shown ? placeEdgeLabel(points, line.labelWidth, obstacles, placedLabels) : labelPoint(points, 0)) : line.at;
			if (line.shown && line.labelWidth > 0) {
				const rect: Rect = { x: at.x - line.labelWidth / 2, y: at.y - 10.5, width: line.labelWidth, height: 21 };
				placedLabels.push(rect);
				labelByKey.set(key, rect);
			}
			const mid = moved ? placeMidpoint(points, line.shown ? at : null, line.labelWidth) : line.mid;
			return { ...line, basePoints: routedBase, points, route: savedRoute, at, mid };
		});

		const shiftedGroups = fitGroups(labelByKey);
		const boxes = [...shiftedGroups, ...shiftedNodes];
		const maxX = boxes.reduce((m, b) => Math.max(m, b.x + b.width), base.width);
		const maxY = boxes.reduce((m, b) => Math.max(m, b.y + b.height), base.height);
		return { boxes, lines, width: Math.max(base.width, maxX + 20), height: Math.max(base.height, maxY + 20) };
	});

	// Stable string keys from ELK's base layout so live 60fps dragging updates SVG attributes in place without remounting DOM nodes (which would swallow clicks/dblclicks).
	const nodeIds = createMemo(() => (baseLayout()?.boxes.filter((b) => b.node).map((b) => b.id) ?? []));
	const groupIds = createMemo(() => (baseLayout()?.boxes.filter(isGroupBox).map((b) => b.id) ?? []));
	const edgeKeys = createMemo(() => (baseLayout()?.lines.map((l) => `${l.from}>${l.to}`) ?? []));
	const labeledEdgeKeys = createMemo(() => (baseLayout()?.lines.filter((l) => l.shown).map((l) => `${l.from}>${l.to}`) ?? []));
	const nodeBoxById = createMemo(() => new Map((layout()?.boxes ?? []).filter((b) => b.node).map((b) => [b.id, b])));
	const groupBoxById = createMemo(() => new Map((layout()?.boxes ?? []).filter(isGroupBox).map((b) => [b.id, b])));
	const lineByKey = createMemo(() => new Map((layout()?.lines ?? []).map((l) => [`${l.from}>${l.to}`, l])));

	const selected = createMemo(() => {
		const p = plan();
		if (!p || state.groups[state.activeGroup]?.active !== props.path) return null;
		return nodeAtLine(text(), p, state.cursor.line, state.cursor.column);
	});
	// Prune multi-selection whenever nodes are removed (e.g. Undo or split Source edit).
	const validNodeIds = createMemo(() => new Set((plan()?.nodes ?? []).map((n) => n.id)));
	createEffect(
		() => validNodeIds(),
		(valid) => {
			setSelectedIds((prev) => pruneSelectedIds(prev, valid));
		},
	);
	// Sync/clear multi-selection whenever cursor selection changes externally (Undo, split Source edit, etc.).
	createEffect(
		() => selected(),
		(sel) => {
			setSelectedIds((prev) => syncSelectedIds(prev, sel));
		},
	);
	const selectedNode = () => plan()?.nodes.find((n) => n.id === selected());
	/** How often something was chosen here, and the step that was chosen when that was last looked at. */
	let choices = 0;
	let was: { id: string | null; choices: number } = { id: null, choices };
	// With a chosen step that somebody else takes out, nothing is chosen. The cursor stays on its line, which is a
	// neighbour's then, and Delete took that one.
	createEffect(
		() => [selected(), validNodeIds()] as const,
		([id, valid]) => {
			const lost = was.id !== null && !valid.has(was.id) && was.choices === choices;
			was = { id, choices };
			if (lost && id && untrack(() => state.activeGroup) === props.group) select(null);
		},
	);
	/** To a place of the text, or to its beginning, where nothing is chosen. */
	const moveCursor = (to: { line: number; column: number } | null) => {
		const { line, column } = to ?? { line: 1, column: 1 };
		choices++;
		editors[props.group]?.setSelection(new monaco.Range(line, column, line, column));
		setState((s) => {
			s.activeGroup = props.group;
			s.cursor = { line, column };
		});
	};
	/** Where the cursor stands for a step of the plan. */
	const placeOf = (id: string | null | undefined) => (plan() ? nodePlace(text(), plan()!, id) : null);
	const select = (id: string | null | undefined, keepMulti = false, latest?: { text: string; plan: Plan }) => {
		setEdge(null);
		if (!keepMulti) setSelectedIds(id ? new Set([id]) : new Set<string>());
		moveCursor(latest ? nodePlace(latest.text, latest.plan, id) : placeOf(id));
	};
	const activeSelectedIds = (): Set<string> => {
		const multi = selectedIds();
		if (multi.size > 0) return multi;
		const one = selected();
		return one ? new Set([one]) : new Set();
	};
	const toggleSelectNode = (id: string) => {
		setEdge(null);
		const { ids: next, lead } = toggleSelection(activeSelectedIds(), id);
		setSelectedIds(next);
		moveCursor(placeOf(lead));
	};
	const nodeRects = (): NodeRect[] =>
		(layout()?.boxes ?? [])
			.filter((b) => Boolean(b.node))
			.map((b) => ({ id: b.id, x: b.x, y: b.y, width: b.width, height: b.height }));
	const zoomToSelection = () => {
		const l = layout();
		if (!l || !canvas) return;
		const ids = activeSelectedIds();
		const picked = l.boxes.filter((b) => b.node && ids.has(b.id));
		if (!picked.length) return fit();
		const box = canvas.getBoundingClientRect();
		if (box.width < 10 || box.height < 10) return;
		const minX = Math.min(...picked.map((b) => b.x));
		const minY = Math.min(...picked.map((b) => b.y));
		const maxX = Math.max(...picked.map((b) => b.x + b.width));
		const maxY = Math.max(...picked.map((b) => b.y + b.height));
		const pad = 44;
		const w = Math.max(40, maxX - minX + pad * 2);
		const h = Math.max(40, maxY - minY + pad * 2);
		const scale = clamp(Math.min((box.width - 40) / w, (box.height - 40) / h), MIN_ZOOM, Math.min(MAX_ZOOM, 1.35));
		const cx = (minX + maxX) / 2;
		const cy = (minY + maxY) / 2;
		setView({ scale, x: box.width / 2 - cx * scale, y: box.height / 2 - cy * scale });
	};

	/** Fits as much of the chart as stays legible; returns true if canvas had real dimensions. */
	const fit = (): boolean => {
		const [l, sel] = untrack(() => [layout(), selected()] as const);
		if (!l || !canvas) return false;
		const box = canvas.getBoundingClientRect();
		if (box.width < 10 || box.height < 10) return false;
		const here = l.boxes.find((b) => b.node && b.id === sel) ?? l.boxes.find((b) => b.node?.kind === "start");
		fittedView = fitView(l, box, { floor: FIT_FLOOR, anchor: here && { x: here.x + here.width / 2, y: here.y + here.height / 2 } });
		fittedWhole = false;
		setView(fittedView);
		return true;
	};
	const fitOrWhole = () => {
		const l = layout();
		const box = canvas?.getBoundingClientRect();
		if (l && box && view() === fittedView && !fittedWhole && outOfSight(l, view(), box)) whole();
		else fit();
	};
	const whole = (): boolean => {
		const l = untrack(layout);
		if (!l || !canvas) return false;
		const box = canvas.getBoundingClientRect();
		if (box.width < 10 || box.height < 10) return false;
		const all = fitView(l, box, { floor: MIN_ZOOM });
		// The names over a chart that goes across have their place above it.
		const under = box.height - all.y - l.height * all.scale;
		const over = untrack(direction) === "RIGHT" && all.scale < FAR_WORDS_FROM ? Math.max(0, Math.min(NAMES_OVER, under - all.y)) : 0;
		fittedView = over ? { ...all, y: all.y + over } : all;
		fittedWhole = true;
		setView(fittedView);
		return true;
	};
	const fitAgain = () => (fittedWhole ? whole() : fit());

	// Fit the chart when switching from Text mode to Chart mode if initial layout completed while unmounted.
	createEffect(
		() => [isTextMode(), layout()] as const,
		([inText, l]) => {
			if (inText || !l || fitted) return;
			if (fitAgain()) {
				fitted = true;
				return;
			}
			const frame = requestAnimationFrame(() => {
				if (!untrack(isTextMode) && !fitted && untrack(layout) && fitAgain()) fitted = true;
			});
			return () => cancelAnimationFrame(frame);
		},
	);

	const far = () => view().scale < FAR_UNDER;
	const farScale = createMemo(() => (far() ? view().scale : 0));
	const farNames = createMemo(() => {
		const scale = farScale();
		const l = layout();
		if (!scale || !l) return [];
		const size = FAR_NAME_PX / scale;
		return clearLabels(
			l.boxes
				.filter((b) => scale < FAR_STAGES_ONLY && isGroupBox(b))
				.map((b) => {
					const words = b.group || "(unnamed)";
					const width = measureName(words) / scale;
					const x = Math.max(0, Math.min(b.x + b.width / 2 - width / 2, l.width - width));
					const y = Math.max(0, Math.min(b.y + b.height / 2 - size * 0.6, l.height - size * 1.2));
					return { item: words, x, y, width, height: size * 1.2, weight: b.width * b.height };
				}),
			size * 0.3,
		).map((name) => ({ ...name, size }));
	});
	/** What the steps, the ways and the stages say in the overview, each in its own place. The whole of it is one look away. */
	const farWords = createMemo(() => {
		const scale = farScale();
		const l = layout();
		if (!scale || !l) return [];
		const wide = (t: string) => (measureName(t) / FAR_NAME_PX) * FAR_LETTERS;
		const size = FAR_LETTERS / scale;
		const said: { x: number; y: number; size: number; lines: string[]; of: "step" | "way" | "stage"; at?: "start" | "end" }[] = [];
		const margin = Math.max(0, ((canvas?.getBoundingClientRect().width ?? 0) / scale - l.width) / 2 - 8 / scale);
		const stages = l.boxes.filter(isGroupBox);
		const across = scale < FAR_STAGES_ONLY && stages.length > 0;
		const heading = (b: Box) => ({ x: b.x + 12, y: b.y + 19 });
		const boxes = across ? l.boxes.filter((b) => b.node && !b.node.group) : l.boxes;
		// A step's name keeps off the stage's name, and where that goes across the steps, off the whole of the stage.
		const kept = stages.map((b): Point[] => (across ? [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }, { x: b.x, y: b.y }] : [heading(b), { x: heading(b).x + Math.min(b.width - 24, wide(b.group ?? "") / scale), y: heading(b).y }]));
		const beside = new Map(scale < FAR_WORDS_FROM ? namesBeside(boxes.filter((b) => b.node).map((b) => ({ ...b, text: b.node!.text })), [...l.lines.map((line) => line.points), ...kept], { width: l.width, margin, down: direction() === "DOWN" }, scale, wide).map((name) => [name.id, name] as const) : []);
		for (const b of boxes) {
			if (isGroupBox(b)) {
				const lines = wordsFromAfar("step", b.group || "(unnamed)", { width: b.width - 16, height: 43 }, scale, wide);
				if (lines) said.push({ ...heading(b), size, lines, of: "stage", at: "start" });
				continue;
			}
			const name = beside.get(b.id);
			if (name) {
				said.push({ x: name.x, y: name.y, size, lines: name.lines, of: "step", at: name.side === "left" ? "end" : name.side === "right" ? "start" : undefined });
				continue;
			}
			const lines = wordsFromAfar(b.node!.kind, b.node!.text, b, scale, wide);
			if (lines) said.push({ x: b.x + b.width / 2, y: b.y + b.height / 2, size, lines, of: "step" });
		}
		const ways = l.lines.filter((line) => line.shown && scale >= FAR_WORDS_FROM).map((line) => {
			const text = shortly(line.shown, 12);
			const width = wide(text) / scale;
			return { item: { text, at: line.at }, x: line.at.x - width / 2, y: line.at.y - size * 0.6, width, height: size * 1.2, weight: 0 };
		});
		const clear = (way: Rect) => l.boxes.every((b) => isGroupBox(b) || b.x > way.x + way.width || b.x + b.width < way.x || b.y > way.y + way.height || b.y + b.height < way.y);
		for (const way of clearLabels(ways.filter(clear))) said.push({ ...way.item.at, size, lines: [way.item.text], of: "way" });
		return said;
	});
	const comeIn = (at: Point) => {
		const l = layout();
		if (!l || !canvas) return false;
		const holds = (b: Box) => at.x >= b.x && at.x <= b.x + b.width && at.y >= b.y && at.y <= b.y + b.height;
		const to = l.boxes.find((b) => isGroupBox(b) && holds(b)) ?? l.boxes.find((b) => b.node && holds(b));
		if (!to) return false;
		const box = canvas.getBoundingClientRect();
		const scale = Math.max(FIT_FLOOR, Math.min(1, (box.width - 80) / to.width, (box.height - 80) / to.height));
		setView({ scale, x: box.width / 2 - (to.x + to.width / 2) * scale, y: box.height / 2 - (to.y + to.height / 2) * scale });
		return true;
	};
	const zoomBy = (factor: number, at?: Point) => {
		if (!canvas) return;
		const box = canvas.getBoundingClientRect();
		setView((v) => zoomAt(v, at ?? { x: box.width / 2, y: box.height / 2 }, factor, MIN_ZOOM, MAX_ZOOM));
	};

	/** The view moved as little as it takes to have a part of the chart in sight, and clear of the map and the zoom buttons that lie over it. */
	const inSight = (v: { x: number; y: number; scale: number }, l: Layout, part: Rect, size: DOMRect) => {
		const shown = reveal(v, part, size);
		const clear = outOfSight(l, shown, size) ? clearOf(shown, part, mapArea(l, size)) : shown;
		const buttons = controls?.getBoundingClientRect();
		return buttons ? clearOf(clear, part, { x: buttons.left - size.left, y: buttons.top - size.top, width: buttons.width, height: buttons.height }) : clear;
	};
	/** Has a step, or an arrow's words, in sight. */
	const bringIntoSight = (l: Layout, id: string | null | undefined, chosen: { from: string; to: string } | null) => {
		if (!canvas) return;
		const size = canvas.getBoundingClientRect();
		if (size.width < 10 || size.height < 10) return;
		const line = chosen && l.lines.find((x) => x.from === chosen.from && x.to === chosen.to);
		const box = line ? { x: line.at.x - 30, y: line.at.y - 12, width: 60, height: 24 } : l.boxes.find((b) => b.node && b.id === id);
		if (!box) return;
		setView((v) => inSight(v, l, box, size));
	};
	/** What was chosen when one left the chart is where it was then, in sight or not. */
	let asLeft = Boolean(left && !left.fitted);
	/**
	 * Set while a click is dealt with. What is clicked is in sight, and stays under the pointer: the second click of a
	 * double-click fell on the empty chart, where it made a new step.
	 */
	let clicked = false;
	createEffect(
		() => [selected(), edge(), layout()] as const,
		([id, chosen, l]) => {
			if (!l || !canvas || untrack(nodeDrag)?.moved) return;
			if (asLeft) return void (asLeft = false);
			if (clicked) return;
			bringIntoSight(l, id, chosen);
		},
	);
	// A step that is opened for writing is in sight as a whole.
	createEffect(
		() => editing(),
		(target) => {
			const l = untrack(layout);
			if (target && l) bringIntoSight(l, "node" in target ? target.node : null, "node" in target ? null : target);
		},
	);

	const goTo = (id: string) => {
		setPeeked(null);
		select(id);
		if (isTextMode()) {
			if (peekTimer) clearTimeout(peekTimer);
			setPeeked({ id, pinned: true });
			peekTimer = setTimeout(() => {
				setPeeked((cur) => (cur?.id === id && cur.pinned ? null : cur));
				peekTimer = undefined;
			}, 1200);
			return;
		}
		const box = layout()?.boxes.find((b) => b.node && b.id === id);
		if (box && canvas) setView((v) => centredOn(v, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, canvas.getBoundingClientRect()));
		refocus();
	};

	/** Goes to the place in the file that was asked for, as by a search result: the step or the arrow it is in. */
	const goToPlace = () => {
		if (state.activeGroup !== props.group) return;
		const place = takeReveal(props.path);
		if (!place) return;
		const id = untrack(() => (plan() ? nodeAtLine(text(), plan()!, place.line, place.column) : null));
		asLeft = false;
		moveCursor({ line: place.line, column: place.column ?? 1 });
		setSelectedIds(id ? new Set([id]) : new Set<string>());
		setEdge(id ? null : edgeAtLine(untrack(text), place.line, place.column));
		if (id && untrack(isTextMode)) peekNode(id, { pan: true });
		if (!place.preserveFocus) refocus();
	};

	/** Switch from Text view to Chart view centered on a step (or the current selection). */
	const showOnChart = (id?: string) => {
		setPlanMode(props.path, "chart", props.group);
		if (id) {
			select(id);
			requestAnimationFrame(() => {
				const box = layout()?.boxes.find((b) => b.node && b.id === id);
				if (box && canvas) setView((v) => centredOn(v, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, canvas.getBoundingClientRect()));
				refocus();
			});
		}
	};

	/** Switch from Chart/Palette straight into the spacious Text view with the interactive Test Builder open. */
	const openTextTestBuilder = (opts?: { nodeId?: string; journeyIndex?: number; testId?: string }) => {
		setPlanMode(props.path, "text", props.group);
		builder.ask(opts);
	};

	/** Spotlight a node on the canvas (or Text outline) without changing selection or disturbing the Palette inspector. */
	const peekNode = (id: string | null, opts?: { pan?: boolean }) => {
		if (!id) {
			setPeeked((cur) => (cur?.pinned ? cur : null));
			return;
		}
		if (opts?.pan) {
			if (peekTimer) clearTimeout(peekTimer);
			setPeeked({ id, pinned: true });
			if (!isTextMode()) {
				const l = layout();
				const box = l?.boxes.find((b) => b.node && b.id === id);
				if (l && box && canvas) {
					const size = canvas.getBoundingClientRect();
					setView((v) => inSight(v, l, box, size));
				}
			}
			peekTimer = setTimeout(() => {
				setPeeked((cur) => (cur?.id === id && cur.pinned ? null : cur));
				peekTimer = undefined;
			}, 2200);
		} else {
			if (peekTimer) {
				clearTimeout(peekTimer);
				peekTimer = undefined;
			}
			setPeeked({ id, pinned: false });
		}
	};

	const issues = createMemo(() => {
		const map = new Map<string, string[]>();
		const p = plan();
		const uri = doc()?.model.uri.toString();
		if (!p || !uri) return map;
		for (const d of (diagnostics[uri] ?? []).filter((x) => x.severity <= 2)) {
			const id = nodeAtLine(text(), p, d.line);
			if (id) map.set(id, [...(map.get(id) ?? []), d.message]);
		}
		return map;
	});
	const errorNodes = createMemo(() => {
		const set = new Set<string>();
		const p = plan();
		const uri = doc()?.model.uri.toString();
		if (!p || !uri) return set;
		for (const d of (diagnostics[uri] ?? []).filter((x) => x.severity === 1)) {
			const id = nodeAtLine(text(), p, d.line);
			if (id) set.add(id);
		}
		return set;
	});
	const currentRun = () => {
		const run = assistOf(props.path).run;
		const p = plan();
		return run && p && planHashMatches(run.planHash, p) ? run : null;
	};
	const unitStatuses = createMemo(() => nodeStatuses(currentRun()));
	const changedOnly = createMemo(() => {
		const p = plan();
		const c = p ? chartChanges(p, assistOf(props.path).run) : null;
		return new Set(c ? c.changed : []);
	});
	const planUri = () => doc()?.model.uri.toString();
	const gone = createMemo(() => {
		const names = new Set(driftFor(planUri()).items.filter((d) => d.kind === "gone").map((d) => d.unit));
		const p = plan();
		return new Set(p ? (builtOf(p)?.units ?? []).filter((u) => names.has(u.name)).flatMap((u) => u.nodes) : []);
	});
	const driftNodes = createMemo(() => {
		const items = driftFor(planUri()).items.filter((d) => d.kind !== "gone" && d.severity === "warning");
		const ids = new Set<string>();
		const names = new Set<string>();
		for (const d of items) {
			if (d.node) ids.add(d.node);
			names.add(d.unit);
		}
		const p = plan();
		if (p) for (const u of builtOf(p)?.units ?? []) if (names.has(u.name)) for (const nid of u.nodes) ids.add(nid);
		return ids;
	});
	const linksOf = (id: string | null | undefined) => {
		const p = plan();
		return id && p ? unitsOfNode(p, id) : [];
	};
	const openCode = (id: string | null | undefined) => {
		const unit = linksOf(id)[0];
		if (unit) return void openProcedure(planUri(), unit);
		const ref = id ? textOf(plan()?.nodes.find((n) => n.id === id)?.ref).trim() : "";
		if (ref) return void openReference(ref);
		if (id) notify("No code is linked to this step yet.");
	};
	const docKindTag = (d: DocFile): string => {
		if (d.group === "knowledge") {
			if (d.kind === "decisions") return "ADR";
			if (d.kind === "questions") return "Question";
			if (d.kind === "reference") return "Ref";
			if (d.kind === "snippets") return "Snippet";
			return "Note";
		}
		if (d.group === "specs") return "Spec";
		if (d.group === "schema") return "Schema";
		if (d.group === "tickets") return "Ticket";
		if (d.group === "registries") return "Registry";
		return "Doc";
	};
	const docDisplayName = (d: DocFile): string => {
		if (d.group === "registries") return registryTitle(d.name);
		if (d.group === "tickets" && d.ticket) {
			return d.title && !d.title.toLowerCase().startsWith(d.ticket.toLowerCase()) ? `${d.ticket}: ${d.title}` : d.title || d.ticket;
		}
		return d.title || d.heading || baseName(d.path);
	};
	const resolveLinkedDoc = (ref: string): DocFile | null => {
		const clean = ref.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
		if (!clean) return null;
		const root = state.workspace?.root;
		const all = docs().filter((d) => d.exists && !isCatalog(d));
		return (
			all.find((d) => relativeTo(root, d.path).replace(/\\/g, "/").toLowerCase() === clean) ??
			all.find((d) => d.name.replace(/\\/g, "/").toLowerCase() === clean) ??
			all.find((d) => d.path.replace(/\\/g, "/").toLowerCase().endsWith(`/${clean}`)) ??
			all.find((d) => d.group === "tickets" && d.ticket?.toLowerCase() === clean) ??
			null
		);
	};
	const linkedDocsOfNode = (node: PlanNode) =>
		nodeDocsOf(node).map((ref) => {
			const doc = resolveLinkedDoc(ref);
			const label = doc ? docDisplayName(doc) : baseName(ref) || ref;
			const kind = doc ? docKindTag(doc) : "";
			return { ref, doc, label, kind };
		});
	const openLinkedDoc = (item: { ref: string; doc: DocFile | null }) => {
		if (item.doc) return void openFile(item.doc.path);
		const root = state.workspace?.root;
		if (root) {
			const full = resolveLinkedDocPath(root, item.ref);
			if (!full) {
				notify(`Linked document "${item.ref}" is outside this workspace.`, "error");
				return;
			}
			const startWs = workspaceKey();
			const startEpoch = untrack(workspaceResetEpoch);
			void backend.read(full).then(
				() => {
					if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
					void openFile(full);
				},
				() => {
					if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
					notify(`Linked document "${item.ref}" was not found in this workspace.`);
				},
			);
			return;
		}
		notify(`Linked document "${item.ref}" was not found.`);
	};
	const openLinkedDocsMenu = async (e: MouseEvent, node: PlanNode) => {
		e.stopPropagation();
		const linked = linkedDocsOfNode(node);
		if (!linked.length) return;
		if (linked.length === 1) return openLinkedDoc(linked[0]!);
		const items: RowMenuEntry[] = linked.map((d, i) => ({
			label: d.kind ? `${d.kind}: ${d.label}` : d.label,
			value: `doc:${i}`,
		}));
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const picked = await chooseFromMenu(`Linked docs for ${node.text.trim() || node.id}`, items, { x: e.clientX, y: e.clientY });
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (picked?.startsWith("doc:")) {
			const hit = linked[Number(picked.slice(4))];
			if (hit) openLinkedDoc(hit);
		}
	};
	const isReadOnly = () => isPathReadOnly(props.path);
	const isStepDocDirReadOnly = (kind: "questions" | "decisions" | "specs") => {
		const root = state.workspace?.root;
		if (!root || isPrimaryReadOnly()) return true;
		const docsParts = (state.project?.docs ?? "docs").split(/[\\/]/).filter((part) => part && part !== ".");
		const dir = kind === "specs" ? joinPath(root, ...docsParts, "specs") : joinPath(root, ...docsParts, "knowledge", kind);
		return isPathReadOnly(dir);
	};
	const planSpecState = createSpecState(() => props.path, text);
	createEffect(
		() => workspaceResetTick(),
		() => {
			cancelActiveDrag?.();
			setEditing(null);
			setLinking(null);
			setPeeked(null);
		},
		{ defer: true },
	);
	const buildPlanDisabled = () => {
		if (planSpecState() !== "current") return false;
		const root = state.workspace?.root;
		if (isReadOnly() || isPrimaryReadOnly()) return true;
		if (root && isPathReadOnly(joinPath(root, ".ssl-studio", "plans"))) return true;
		const p = plan();
		if (root && p) {
			const scripts = new Set<string>([...planTargetsOf(p), ...(builtOf(p)?.units.map((u) => u.script) ?? [])]);
			for (const s of scripts) {
				const full = resolvePlanScriptPath(root, s);
				if (full && isPathReadOnly(full)) return true;
			}
		}
		return false;
	};
	const writeTestsDisabled = () => {
		const p = plan();
		const b = p ? builtOf(p) : null;
		const units = b?.units;
		if (!units?.length) return false;
		if (isReadOnly() || isPrimaryReadOnly()) return true;
		const root = state.workspace?.root;
		if (!root) return false;
		const candidates = [b?.tests?.script, units[0]?.script].filter((s): s is string => typeof s === "string" && Boolean(s.trim()));
		for (const script of candidates) {
			const full = resolvePlanScriptPath(root, script);
			if (full && isPathReadOnly(full)) return true;
		}
		return false;
	};
	const notifyReadOnly = () => {
		const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
		notify(`“${folder?.name ?? baseName(props.path)}” is marked read-only. Unlock the folder to edit this plan.`, "error");
	};
	const beginInlineEdit = (target: NonNullable<ReturnType<typeof editing>>) => {
		if (isReadOnly()) {
			notifyReadOnly();
			return;
		}
		setEditing(target);
	};
	const savePlanPicture = () => {
		const suggested = planPictureSuggestedPath(state.workspace?.root, props.path, plan()?.title);
		void savePicture(canvas?.querySelector<SVGSVGElement>("svg.graph-canvas") ?? undefined, layout(), suggested);
	};
	const copyMermaid = async () => {
		const p = plan();
		if (!p) return;
		const fenced = `\`\`\`mermaid\n${planToMermaid(p, direction())}\n\`\`\``;
		const copied = (await backend.clipboard(fenced).catch(() => false)) || (await navigator.clipboard?.writeText(fenced).then(() => true, () => false));
		notify(copied ? "Copied chart as Mermaid." : "Could not reach the clipboard.", copied ? "info" : "error");
	};
	const syncMermaidToDoc = async () => {
		const p = plan();
		if (!p) return;
		if (isPrimaryReadOnly()) {
			notify("The Primary workspace folder is read-only. Unlock it to sync Mermaid into a document.", "error");
			return;
		}
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const staleWs = () => unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch;
		const mermaid = planToMermaid(p, direction());
		const allDocs = docs().filter((d) => d.exists && !isCatalog(d));
		const items: QuickPickOption<string>[] = [];
		const seen = new Set<string>();
		const pushCand = (path: string, label: string, opts: { icon: "tag" | "file"; description?: string; status?: string }) => {
			const canon = canonical(path);
			if (seen.has(canon)) return;
			seen.add(canon);
			const rel = relativeTo(state.workspace?.root, path).replace(/\\/g, "/");
			items.push({
				value: path,
				label,
				icon: opts.icon,
				badge: opts.status ? { text: opts.status, tone: toneOf(opts.status) } : undefined,
				detail: rel,
				description: opts.description,
			});
		};
		const pairedSpec = specPath(props.path);
		if (pairedSpec !== props.path) {
			const pairedDoc = allDocs.find((d) => canonical(d.path) === canonical(pairedSpec));
			const pairedExists =
				documents.has(canonical(pairedSpec)) ||
				Boolean(pairedDoc) ||
				(await fileExists(pairedSpec));
			if (staleWs()) return;
			if (pairedExists) {
				pushCand(pairedSpec, `Plan doc: ${pairedDoc ? docDisplayName(pairedDoc) : baseName(pairedSpec)}`, {
					icon: "file",
					status: pairedDoc?.status,
					description: "Companion plan doc (.plan.md) for this plan",
				});
			}
		}
		const ticketVal = typeof p.ticket === "string" ? p.ticket.trim() : "";
		if (ticketVal) {
			const td = allDocs.find((d) => d.group === "tickets" && d.ticket?.toLowerCase() === ticketVal.toLowerCase());
			if (td) pushCand(td.path, docDisplayName(td), { icon: "tag", status: td.status, description: "Linked ticket for this plan" });
			for (const sp of allDocs.filter((d) => d.group === "specs" && d.tickets?.some((k) => k.toLowerCase() === ticketVal.toLowerCase()))) {
				pushCand(sp.path, `Spec: ${docDisplayName(sp)}`, { icon: "file", status: sp.status, description: `Spec for ${ticketVal}` });
			}
		}
		for (const d of allDocs.filter((f) => f.group === "specs" || f.group === "tickets")) {
			const isTicket = d.group === "tickets";
			pushCand(d.path, isTicket ? docDisplayName(d) : `Spec: ${docDisplayName(d)}`, {
				icon: isTicket ? "tag" : "file",
				status: d.status,
			});
		}
		if (!items.length) {
			notify("No specs or tickets were found in this workspace to sync Mermaid into.");
			return;
		}
		const pickedPath = await quickPick<string>({
			title: "Sync Mermaid flowchart into spec or ticket",
			placeholder: "Filter specs and tickets…",
			items,
		});
		if (!pickedPath || staleWs()) return;
		const target = { path: pickedPath };
		if (isPathReadOnly(target.path)) {
			const folder = readOnlyFolderForPath(target.path) ?? folderForPath(target.path);
			notify(`“${folder?.name ?? baseName(target.path)}” is marked read-only. Unlock the folder to sync Mermaid into it.`, "error");
			return;
		}
		const canon = canonical(target.path);
		const openDoc = documents.get(canon);
		if (openDoc && (openDoc.binary || openDoc.model.isDisposed())) {
			notify(`Could not update ${baseName(target.path)}: the document is unavailable or binary.`, "error");
			return;
		}
		let before: string;
		try {
			before = openDoc ? openDoc.model.getValue() : (await backend.read(target.path)).text;
		} catch (e: any) {
			if (staleWs()) return;
			notify(`Could not read ${baseName(target.path)}: ${e?.message ?? e}`, "error");
			return;
		}
		if (staleWs()) return;
		const planLabel = baseName(props.path);
		const next = syncPlanMermaidInMarkdown(before, mermaid, planLabel);
		if (next === before) {
			notify(`${baseName(target.path)} already has the latest Mermaid flowchart.`);
			await openFile(target.path);
			return;
		}
		const latestOpen = documents.get(canon);
		if (latestOpen) {
			if (latestOpen.binary || latestOpen.model.isDisposed()) {
				notify(`Could not update ${baseName(target.path)}: the document is unavailable or binary.`, "error");
				return;
			}
			if (!applyText(canon, next)) return;
		} else {
			if (isPathReadOnly(target.path)) {
				const folder = readOnlyFolderForPath(target.path) ?? folderForPath(target.path);
				notify(`“${folder?.name ?? baseName(target.path)}” is marked read-only. Unlock the folder to sync Mermaid into it.`, "error");
				return;
			}
			try {
				await backend.historyKeep(target.path).catch(() => {});
				if (staleWs()) return;
				if (isPathReadOnly(target.path)) {
					const folder = readOnlyFolderForPath(target.path) ?? folderForPath(target.path);
					notify(`“${folder?.name ?? baseName(target.path)}” is marked read-only. Unlock the folder to sync Mermaid into it.`, "error");
					return;
				}
				await backend.write(target.path, next, true);
				if (staleWs()) return;
				historyChanged.fire(canon);
				setState((s) => {
					s.treeVersion += 1;
				});
			} catch (e: any) {
				if (staleWs()) return;
				notify(`Could not update ${baseName(target.path)}: ${e?.message ?? e}`, "error");
				return;
			}
		}
		notify(`Synced Mermaid flowchart into ${baseName(target.path)}.`);
		await openFile(target.path);
	};
	// What the chart itself shows is counted as it stands. The check of the whole project comes a moment later, and a step
	// that leads nowhere is not to be called clean until then.
	const ownFindings = createMemo(() => {
		const p = plan();
		return p ? checkPlan(p).length : 0;
	});
	const findingCount = () => Math.max(diagnostics[doc()?.model.uri.toString() ?? ""]?.length ?? 0, ownFindings());
	const stateOf = (n: PlanNode): NodeState => ({
		unit: unitStatuses().get(n.id),
		changed: changedOnly().has(n.id),
		gone: gone().has(n.id),
		suggested: Boolean(n.pending),
		built: linksOf(n.id).length > 0,
		findings: issues().get(n.id)?.length,
		hasError: errorNodes().has(n.id),
		hasDrift: driftNodes().has(n.id),
	});
	const codeStateOf = (id: string): CodeIndicator => {
		const node = plan()?.nodes.find((n) => n.id === id);
		return node ? codeIndicator(stateOf(node)) : "grey";
	};
	const actionableNodes = createMemo(() => (plan()?.nodes ?? []).filter((n) => n.kind !== "start" && n.kind !== "end" && !n.pending));
	const codeStatusCounts = createMemo<Record<CodeIndicator, number>>(() => {
		const counts: Record<CodeIndicator, number> = { grey: 0, blue: 0, green: 0, yellow: 0, red: 0 };
		for (const n of actionableNodes()) counts[codeIndicator(stateOf(n))]++;
		return counts;
	});
	const nodesByCodeState = (kind: CodeIndicator): PlanNode[] => actionableNodes().filter((n) => codeIndicator(stateOf(n)) === kind);
	const openAssistant = () => {
		showPanel("palette");
		requestPlanPaletteTab("assistant");
	};
	const openAgentWithPrompt = async (draft: string, curPlan: Plan, extraScripts?: readonly string[]) => {
		const startRoot = snapshot(state).workspace?.root ?? "";
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const opts = await planAgentHandoffOptions(props.path, curPlan, extraScripts);
		if (unmounted || !opts || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		const { openAgentWithDraft } = await import("../agent/Agent");
		if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		openAgentWithDraft(draft, opts);
	};
	const runPlanBuild = async () => {
		const startRoot = snapshot(state).workspace?.root ?? "";
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const p = plan();
		if (!p) return;
		const st = await specState(props.path);
		if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (st === "current") {
			void startBuild(props.path);
			return;
		}
		const planRel = relativeTo(startRoot, props.path).replace(/\\/g, "/");
		await openAgentWithPrompt(buildPlanAgentDraft(p, { planLabel: planRel, driftItems: driftFor(planUri() ?? "").items }), p);
	};
	const runBuildStep = async (nodeId: string) => {
		const startRoot = snapshot(state).workspace?.root ?? "";
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const p = plan();
		const node = p?.nodes.find((n) => n.id === nodeId);
		if (!p || !node) return;
		const scope = { kind: "node" as const, nodeId: node.id, label: node.text.trim() || node.id };
		if (!buildPlanDisabled() && (await hasScopedSpecUnits(props.path, scope))) {
			if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
			void startScopedBuild(props.path, scope);
			return;
		}
		if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		const planRel = relativeTo(startRoot, props.path).replace(/\\/g, "/");
		const stepUnits = linksOf(node.id);
		const drift = driftFor(planUri() ?? "");
		await openAgentWithPrompt(
			buildStepAgentDraft(p, node.id, {
				planLabel: planRel,
				codeUnits: stepUnits,
				driftItems: drift.items,
			}),
			p,
			stepUnits.map((u) => movedScriptOf(drift.moved, u.name) ?? u.script),
		);
	};
	const runBuildStage = async (groupIdOrName: string) => {
		const startRoot = snapshot(state).workspace?.root ?? "";
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const p = plan();
		const group = p?.groups.find((g) => g.id === groupIdOrName || g.name === groupIdOrName);
		if (!p || !group) return;
		const scope = { kind: "stage" as const, groupId: group.id, label: group.name };
		if (!buildPlanDisabled() && (await hasScopedSpecUnits(props.path, scope))) {
			if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
			void startScopedBuild(props.path, scope);
			return;
		}
		if (unmounted || (snapshot(state).workspace?.root ?? "") !== startRoot || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		const planRel = relativeTo(startRoot, props.path).replace(/\\/g, "/");
		await openAgentWithPrompt(
			buildStageAgentDraft(p, group.id, {
				planLabel: planRel,
				driftItems: driftFor(planUri() ?? "").items,
			}),
			p,
		);
	};
	const runFixDrift = async () => {
		const p = plan();
		if (!p) return;
		const drift = driftFor(planUri() ?? "");
		if (!drift.items.length) {
			notify("No drift between chart and code right now.");
			return;
		}
		const planRel = relativeTo(state.workspace?.root, props.path).replace(/\\/g, "/");
		await openAgentWithPrompt(buildDriftAgentDraft(p, drift.items, { planLabel: planRel }), p);
	};
	const runWriteTests = async (nodeId?: string) => {
		const p = plan();
		if (!p) return;
		const built = builtOf(p);
		if (!nodeId && (built?.units.length ?? 0) > 0) {
			void writeTests(props.path);
			return;
		}
		if (nodeId && (built?.units.length ?? 0) > 0 && built?.tests?.script?.trim() && !writeTestsDisabled()) {
			void updateAffectedTests(props.path, [nodeId]);
			return;
		}
		const planRel = relativeTo(state.workspace?.root, props.path).replace(/\\/g, "/");
		await openAgentWithPrompt(buildTestsAgentDraft(p, { planLabel: planRel, ...(nodeId ? { nodeId } : {}) }), p);
	};
	const triggerScheduledBuild = (scope: ScheduledBuildScope) => {
		if (scope.kind === "node") {
			if (scope.id) void runBuildStep(scope.id);
			else void runPlanBuild();
		} else if (scope.kind === "stage") {
			void runBuildStage(scope.id || scope.label);
		} else if (scope.kind === "tests") {
			void runWriteTests(scope.id || undefined);
		} else {
			void runPlanBuild();
		}
	};
	const showStepInGraph = async (node: PlanNode) => {
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		let scriptRel = "";
		let procName: string | undefined;
		const firstUnit = linksOf(node.id)[0];
		const nodeRef = textOf(node.ref).trim();
		if (firstUnit?.script) {
			scriptRel = firstUnit.script;
			procName = firstUnit.name;
		} else if (nodeRef) {
			const resolved = await resolveReference(nodeRef);
			if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
			if (resolved) {
				scriptRel = resolved.script;
				procName = resolved.name;
			}
		}
		if (!scriptRel) {
			notify(`No code reference or built unit was found for "${node.text.trim() || node.id}".`);
			return;
		}
		const fullPath = state.workspace?.root ? resolvePlanScriptPath(state.workspace.root, scriptRel) : null;
		if (!fullPath) {
			notify(`Script "${scriptRel}" is outside this workspace or not allowed.`, "error");
			return;
		}
		const { openGraphFocusedOn } = await import("../graph/GraphView");
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		openGraphFocusedOn(fullPath, procName);
	};
	const createDocForStep = async (kind: "questions" | "decisions" | "specs", node: PlanNode) => {
		if (isReadOnly()) {
			notifyReadOnly();
			return;
		}
		if (isStepDocDirReadOnly(kind)) {
			notify("The target document folder is marked read-only. Unlock it to create a linked document.", "error");
			return;
		}
		const p = plan();
		if (!p) return;
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const { newSpec, promoteToKnowledge } = await import("../projectDocs");
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		const planRel = relativeTo(state.workspace?.root, props.path).replace(/\\/g, "/");
		const stepLabel = node.text.trim() || node.id;
		const nodeNotes = textOf(node.notes).trim();
		const body = [`Linked from plan step "${stepLabel}" in \`${planRel}\`.`, nodeNotes ? `\n${nodeNotes}` : ""].filter(Boolean).join("\n");
		let createdPath: string | null = null;
		if (kind === "specs") {
			const before = activePath();
			await newSpec();
			const after = activePath();
			if (after && after !== before && isMarkdown(after)) createdPath = after;
		} else {
			createdPath = await promoteToKnowledge(kind, {
				title: stepLabel,
				body,
				ticket: typeof p.ticket === "string" ? p.ticket.trim() : undefined,
				sourcePlan: planRel,
			});
		}
		if (!createdPath || unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch || isReadOnly()) return;
		const rel = relativeTo(state.workspace?.root, createdPath).replace(/\\/g, "/");
		const latest = plan();
		if (!latest || !apply(addNodeDoc(latest, node.id, rel))) return;
		notify(`Linked ${baseName(createdPath)} to "${stepLabel}".`);
	};
	const runAlign = (action: AlignAction) => {
		const p = plan();
		const ids = activeSelectedIds();
		if (!p || ids.size < 2) return;
		const next = alignPlanNodes(p, ids, nodeRects(), action, direction());
		if (next !== p) {
			apply(next);
			refocus();
		}
	};
	/** Says whether there was something to copy. */
	const copySelection = (done = "Copied") => {
		const p = plan();
		const ids = activeSelectedIds();
		if (!p || !ids.size) return false;
		const clip = copySteps(p, ids, props.path);
		if (!clip) {
			notify("Select one or more steps to copy.");
			return false;
		}
		mention(`${done} ${clip.nodes.length} ${clip.nodes.length === 1 ? "step" : "steps"}.`);
		return true;
	};
	const cutSelection = () => {
		if (isReadOnly()) return notifyReadOnly();
		if (edge()) return notify("An arrow cannot be cut. Press Delete to remove it, or choose the step.");
		if (copySelection("Cut")) remove();
	};
	/** Every node that is in the plan. A suggested one is taken or left in the Assistant. */
	const selectAll = () => {
		const p = plan();
		const ids = (p?.nodes ?? []).filter((n) => !n.pending).map((n) => n.id);
		if (!p || !ids.length) return;
		setEdge(null);
		if (!selected()) moveCursor(placeOf(ids[0]));
		setSelectedIds(new Set(ids));
	};
	const pasteSelection = () => {
		if (unmounted) return;
		if (isPathReadOnly(props.path)) {
			notify("This folder is read-only. Unlock the folder to edit this plan.");
			return;
		}
		const p = plan();
		if (!p) return;
		const res = pasteSteps(p, props.path, direction());
		if (!res?.pastedIds.length) return;
		const printed = planText(props.path, res.plan);
		editBegins();
		if (!applyText(props.path, printed)) return;
		setSelectedIds(new Set(res.pastedIds));
		if (res.pastedIds[0]) moveCursor(nodePlace(printed, res.plan, res.pastedIds[0]));
		editEnds(res.pastedIds[0] ?? null, res.pastedIds, null);
		refocus();
	};
	const highlightNodeTestPath = (nodeId: string) => {
		const p = plan();
		if (!p) return;
		const found = pathsForNode(p, nodeId, allPaths());
		const first = found.matches[0];
		if (!first) return notify("No test path from Start reaches this step yet.");
		setActivePathIndex(first.pathIndex);
	};
	const announcement = createMemo(() => {
		const p = plan();
		if (!p) return "";
		const chosen = edge();
		if (chosen && p.edges.some((e) => e.from === chosen.from && e.to === chosen.to)) return describeEdge(p, chosen);
		const node = selectedNode();
		return node ? describeNode(node, stateOf(node)) : "";
	});

	// --- Plan Mutations (each is one undoable text edit on doc.model) ---------

	/** `selectId`: the step to choose then, where it is another. `way`: the arrow that is chosen after it. */
	const apply = (next: Plan, selectId?: string | null, way: { from: string; to: string } | null = selectId === undefined ? edge() : null) => {
		if (unmounted) return false;
		if (isReadOnly()) {
			notifyReadOnly();
			return false;
		}
		const lead = selected();
		const multi = selectedIds();
		const printed = planText(props.path, next);
		editBegins(lead);
		if (!applyText(props.path, printed)) return false;
		if (selectId !== undefined) {
			select(selectId, false, { text: printed, plan: next });
			setEdge(way);
			editEnds(selectId, selectId ? [selectId] : [], way);
			return true;
		}
		setEdge(way);
		// The selection is the node on the text cursor's line, and the cursor does not hold its line through an edit
		// of several lines: after an auto-layout or a nudge of several nodes it sat on another node's line, so
		// another node was selected and a selection of several fell back to that one. The cursor goes back to the
		// node it was on, by id, and a selection of several stands.
		const place = nodePlace(printed, next, lead);
		editEnds(lead, multi.size > 1 ? multi : lead ? [lead] : [], way);
		if (!place) return true;
		moveCursor(place);
		if (multi.size > 1) setSelectedIds(multi);
		return true;
	};
	const applyEdit = (result: Edit | null, edit = false) => {
		if (!result) return;
		if (isReadOnly()) {
			notifyReadOnly();
			return;
		}
		const before = plan();
		apply(result.plan, result.select ?? null);
		if (!edit || !result.select) return;
		// A new way out of a question asks for its word once the step it leads to has its own.
		const way = result.plan.edges.find((e) => e.to === result.select);
		beginInlineEdit({ node: result.select, ...(way && isNewAnswer(before, result.plan, way) ? { then: { from: way.from, to: way.to } } : {}) });
	};
	/** Whether a question has one way out more, and this is it. It asks for its word, also where it was given "yes" or "no". */
	const isNewAnswer = (before: Plan | undefined, now: Plan, way: Way) => {
		const ways = (p: Plan | undefined) => p?.edges.filter((e) => e.from === way.from).length ?? 0;
		return now.nodes.find((n) => n.id === way.from)?.kind === "decision" && ways(now) > ways(before);
	};

	const addNextFrom = (id?: string | null, kind: NodeKind = "step", label?: string, ref?: string) => {
		const now = plan();
		if (!now) return;
		const first = begun(now);
		const p = first?.plan ?? now;
		const at = first?.start ?? id ?? selected() ?? p.nodes.find((n) => n.kind === "start")?.id;
		if (!at) return notify("Select a node to add after it.");
		const defaultText = label ?? defaultNodeLabel(kind, ref);
		const added = kind === "end" ? addEnd(p, at, defaultText) : addAfter(p, at, kind, defaultText, ref);
		if (added) applyEdit(added, true);
		else notify(p.nodes.find((n) => n.id === at)?.kind === "end" ? "The process ends there already." : "Select the step that the process ends after.");
	};
	const addNext = () => addNextFrom(selected(), "step");
	const addDecisionNode = () => addNextFrom(selected(), "decision", "Decision?");
	const addBranchFrom = (id?: string | null) => {
		const p = plan();
		const at = id ?? selected() ?? edge()?.from;
		if (!p || !at) return notify("Select a step or decision to branch from.");
		const node = p.nodes.find((n) => n.id === at);
		const prepared = node?.kind === "call" ? setKind(p, at, "step") : p;
		const result = addBranch(prepared, at);
		if (!result) return notify("Only a step or a decision can branch.");
		applyEdit(result, true);
	};
	const insertBetween = (from: string, to: string, kind: NodeKind = "step", label?: string, ref?: string) => {
		const p = plan();
		if (!p) return;
		const defaultText = label ?? defaultNodeLabel(kind, ref);
		const res = insertOnEdge(p, from, to, kind, defaultText, ref);
		if (res) {
			setEdge(null);
			applyEdit(res, true);
		}
	};
	const toggleDecision = (id?: string) => {
		const p = plan();
		const target = id ? p?.nodes.find((n) => n.id === id) : selectedNode();
		if (!p || !target) return;
		if (target.kind === "decision") apply(setDecision(p, target.id, false), target.id);
		else if (target.kind === "step" || target.kind === "call") apply(setKind(p, target.id, "decision"), target.id);
	};
	const changeKind = (id: string, kind: NodeKind) => {
		const p = plan();
		if (p) apply(kind === "end" ? toEnd(p, id) : setKind(p, id, kind), id);
	};
	const duplicateById = (id?: string | null) => {
		const p = plan();
		const target = id ?? selected();
		if (!p || !target) return;
		const res = duplicateNode(p, target);
		if (res) applyEdit(res, false);
		else notify("Start and End nodes cannot be duplicated.");
	};
	const addStageGroupAsk = async (id?: string | null) => {
		if (isReadOnly()) return notifyReadOnly();
		const p = plan();
		const at = id ?? selected();
		if (!p || !at) return notify("Select a step to place into a stage group.");
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		// Several that are chosen go into the stage together, when it was asked for on one of them.
		const several = selectedIds().size > 1 && selectedIds().has(at) ? new Set(selectedIds()) : null;
		const name = (await ask(several ? `Stage for these ${several.size} steps (e.g. Validation, Approval)` : "Stage group name (e.g. Validation, Approval)"))?.trim();
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch || isReadOnly()) return;
		const latest = plan();
		if (!latest) return;
		if (name && several) apply(setGroup(latest, several, name));
		else if (name && latest.nodes.some((n) => n.id === at)) apply(setGroup(latest, at, name), at);
		refocus();
	};
	const renameStageAsk = async (groupId: string) => {
		if (isReadOnly()) return notifyReadOnly();
		const p = plan();
		const g = p?.groups.find((x) => x.id === groupId);
		if (!p || !g) return;
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const next = await ask("Rename stage (leave empty to ungroup)", g.name);
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch || isReadOnly()) return;
		const latest = plan();
		if (!latest) return;
		const curGroup = latest.groups.find((x) => x.id === groupId);
		if (next !== null && curGroup && next.trim() !== curGroup.name) apply(renameGroup(latest, groupId, next));
		refocus();
	};
	const remove = () => {
		const p = plan();
		const e = edge();
		if (!p) return;
		if (e) {
			return void apply(removeEdge(p, e.from, e.to), undefined, null);
		}
		const multi = selectedIds();
		if (multi.size > 1) {
			let cur = p;
			let lastSel: string | null = null;
			for (const id of multi) {
				const res = removeNode(cur, id);
				if (res) {
					cur = res.plan;
					lastSel = res.select ?? null;
				}
			}
			if (cur !== p) apply(cur, lastSel);
			return;
		}
		const at = selected();
		if (at) applyEdit(removeNode(p, at));
	};
	const reverseSelectedEdge = (target?: { from: string; to: string }) => {
		const p = plan();
		const e = target ?? edge();
		if (!p || !e) return;
		apply(reverseEdge(p, e.from, e.to), undefined, { from: e.to, to: e.from });
	};
	const resetEdgeRoute = (target?: { from: string; to: string }, onlyKey?: string) => {
		const p = plan();
		const e = target ?? edge();
		if (!p || !e) return;
		if (onlyKey) {
			const cur = p.edges.find((x) => x.from === e.from && x.to === e.to)?.route;
			if (!cur || cur[onlyKey] === undefined) return;
			const next = { ...cur };
			delete next[onlyKey];
			if (!apply(setEdgeRoute(p, e.from, e.to, next))) return;
		} else {
			if (!apply(setEdgeRoute(p, e.from, e.to, null))) return;
		}
		setEdge({ from: e.from, to: e.to });
	};
	const nudgeEdgeRoute = (axis: "h" | "v", delta: number) => {
		const p = plan();
		const e = edge();
		const l = layout();
		if (!p || !e || !l) return;
		const line = l.lines.find((x) => x.from === e.from && x.to === e.to);
		if (!line) return;
		const handles = edgeHandles(line.basePoints, line.points, line.route, line.shown ? [line.at, line.mid] : [line.mid]);
		const target = handles.find((h) => h.axis === axis);
		if (!target) return;
		const next = { ...(line.route ?? {}), [target.key]: (line.route?.[target.key] ?? 0) + delta };
		if (!apply(setEdgeRoute(p, e.from, e.to, next))) return;
		setEdge({ from: e.from, to: e.to });
	};
	const resetNodePos = (id?: string | null) => {
		const p = plan();
		const target = id ?? selected();
		if (!p || !target) return;
		apply(setNodeOffset(p, target, null), target);
	};
	const resetGroupPos = (groupId: string) => {
		const p = plan();
		if (!p) return;
		let next = setGroupOffset(p, groupId, null);
		for (const n of p.nodes) if (n.group === groupId && n.offset) next = setNodeOffset(next, n.id, null);
		apply(next);
	};
	const resetAllLayout = () => {
		const p = plan();
		if (!p) return;
		apply(resetPlanLayout(p));
		refocus();
	};
	/** How far the layout drew an end in to its question. */
	const drawnOf = (id: string) => baseLayout()?.boxes.find((b) => b.id === id)?.drawn;
	const nudgeNode = (dx: number, dy: number) => {
		const p = plan();
		const target = selectedNode();
		if (!p || !target) return;
		const dir = direction();
		const cur = finitePoint(standsOff(target.offset, dir, drawnOf(target.id)));
		const nextOffset: PlanOffset = { x: cur.x + dx, y: cur.y + dy, ...(dir === "RIGHT" ? { dir: "RIGHT" } : {}) };
		apply(setNodeOffset(p, target.id, nextOffset), target.id);
	};
	const addCallAsk = async (afterId?: string | null, e?: MouseEvent) => {
		if (isReadOnly()) return notifyReadOnly();
		const p = plan();
		if (!p) return;
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const button = !e || e.detail > 0 ? null : (e.currentTarget as HTMLElement);
		const code = await pickCode("What the new step calls");
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch || isReadOnly()) return;
		const latest = plan();
		if (!latest) return;
		if (code) applyEdit(addCall(latest, code.ref, afterId ?? selected() ?? undefined, code.text));
		if (button?.isConnected) button.focus();
		else refocus();
	};
	/** Links a step that is there to code that is there: picked from the project, in place of the link it has. */
	const linkCodeAsk = async (id?: string | null) => {
		if (isReadOnly()) return notifyReadOnly();
		const node = nodeFor(id ?? undefined);
		if (!node || node.kind === "start" || node.kind === "end") return notify("Select the step that the code belongs to.");
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const code = await pickCode(`Code behind "${textOf(node.text).trim() || node.id}"`, textOf(node.ref).trim());
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch || isReadOnly()) return;
		if (code) setNodeField("ref", code.ref, node.id);
		refocus();
	};
	const beginLink = (fromId?: string | null) => {
		if (isReadOnly()) return notifyReadOnly();
		const at = fromId ?? selected();
		if (at) setLinking(at);
		else notify("Select the node the connection starts from.");
	};
	const linkTo = (id: string | null | undefined) => {
		if (isReadOnly()) {
			setLinking(null);
			return notifyReadOnly();
		}
		const from = linking();
		const p = plan();
		if (!from || !p || !id) return;
		setLinking(null);
		if (from === id) return notify("A node cannot lead to itself.");
		leadOn(from, id);
	};
	/** Leads a step on to another. A way out of a question asks for its word at once. */
	const leadOn = (from: string, to: string) => {
		const p = plan();
		if (!p) return;
		const next = connect(p, from, to);
		if (apply(next, from, { from, to }) && (isNewAnswer(p, next, { from, to }) || asksForWord(next, { from, to }))) beginInlineEdit({ from, to });
	};
	/** Where an open step can lead on to, as its question's other ways tell it: offered, and never taken by itself. */
	const offered = (id: string | null | undefined) => {
		const p = plan();
		const to = p && id && !isReadOnly() ? meetsAgain(p, id) : null;
		return (to && p?.nodes.find((n) => n.id === to)) || null;
	};
	/** Where Enter leads the step that is being connected: to the one that was chosen meanwhile, or else to the one that is offered. */
	const enterLeadsTo = createMemo(() => {
		const [from, at] = [linking(), selected()];
		if (!from) return null;
		return at && at !== from ? (plan()?.nodes.find((n) => n.id === at) ?? null) : offered(from);
	});
	const offeredToChosen = createMemo(() => offered(selected()));
	const [pointedOffer, setPointedOffer] = createSignal<string | null>(null);
	/** The step that would be led on to, lit in the chart: while a step is being connected, and while the button that offers one is pointed at. */
	const litOffer = createMemo(() => (linking() ? enterLeadsTo()?.id : offeredToChosen()?.id === pointedOffer() ? pointedOffer() : null) ?? null);
	const linkingWords = () => {
		const to = enterLeadsTo();
		return to ? `Enter leads on to “${shortPhrase(textOf(to.text), 28)}”, or click another step` : "Click the step it leads to, or arrows and Enter";
	};
	const nextEdge = (step: 1 | -1) => {
		const p = plan();
		const at = selected();
		if (!p || !at) return notify("Select a node to choose one of its ways out.");
		const next = cycleEdge(p.edges, at, edge(), step);
		if (next) setEdge(next);
		else notify("Nothing leads on from this node.");
	};
	const editSelection = () => {
		const chosen = edge();
		if (chosen) beginInlineEdit(chosen);
		else if (selected()) beginInlineEdit({ node: selected()! });
	};
	const undo = (action: "undo" | "redo") => {
		if (unmounted) return;
		if (isReadOnly()) return notifyReadOnly();
		const model = doc()?.model;
		if (!model || model.isDisposed()) return;
		const at = chosenSteps.step(model, () => (action === "undo" ? model.undo() : model.redo()));
		const now = at && parsePlan(model.getValue()).plan;
		if (!at || !now) return;
		select(at.lead, true, { text: model.getValue(), plan: now });
		setSelectedIds(new Set(at.ids));
		// An arrow that was deleted is not there for a redo to choose.
		if (now.edges.some((e) => e.from === at.edge?.from && e.to === at.edge.to)) setEdge(at.edge);
	};
	/** What an edit is made on, and what is chosen after it: undo and redo come back to them. */
	const editBegins = (lead = selected()) => chosenSteps.before(doc()?.model, { lead, ids: [...activeSelectedIds()], edge: edge() });
	const editEnds = (lead: string | null, ids: Iterable<string>, way: { from: string; to: string } | null) => chosenSteps.after(doc()?.model, { lead, ids: [...ids], edge: way });

	/** An arrow key has to know where the chosen step is drawn, and one that was just made or brought back is not drawn yet. */
	const isDrawnYet = () => {
		const boxes = layout()?.boxes;
		return boxes !== undefined && (!plan()?.nodes.some((n) => n.id === selected()) || boxes.some((b) => b.id === selected()));
	};
	/** Whether a key is for the chart, and not for the window around it. */
	const isOfChart = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey ? !e.altKey && "cxavzy".includes(e.key.toLowerCase()) : !e.altKey && (e.key.length === 1 || /^(Arrow.+|Enter|F2|Delete|Backspace|Escape)$/.test(e.key)));
	/** A key that had to wait does what it would have done, in the chart or in the box that a key before it opened. */
	const pressAgain = (e: KeyboardEvent) => {
		const on = document.activeElement;
		if (on && !canvas?.contains(on)) return;
		if (!editing()) onKey(e);
		else if (on instanceof HTMLInputElement && on.dispatchEvent(new KeyboardEvent("keydown", e)) && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
			on.setRangeText(e.key, on.selectionStart ?? 0, on.selectionEnd ?? 0, "end");
			on.dispatchEvent(new InputEvent("input", { bubbles: true, data: e.key, inputType: "insertText" }));
		}
		flush();
	};
	const step = (dx: number, dy: number) => {
		const nodes = layout()?.boxes.filter((b) => b.node) ?? [];
		const here = nodes.find((b) => b.id === selected());
		if (!here) return select(nodes[0]?.id);
		const best = nearest(nodes, here, dx, dy);
		if (best) select(best.id);
	};

	const onKey = (e: KeyboardEvent) => {
		if (e.isComposing || e.keyCode === 229) return;
		if (editing() || e.target !== canvas) return;
		if (early.length ? isOfChart(e) : e.key.startsWith("Arrow") && isOfChart(e) && !isDrawnYet()) {
			e.preventDefault();
			early.push(e);
			return;
		}
		const mod = e.ctrlKey || e.metaKey;
		const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
		if (mod && !e.shiftKey && !e.altKey && key === "f") {
			e.preventDefault();
			e.stopPropagation();
			focusFinder?.();
			return;
		}
		if (mod && !e.shiftKey && !e.altKey && key === "c") {
			e.preventDefault();
			copySelection();
			return;
		}
		if (mod && !e.shiftKey && !e.altKey && key === "x") {
			e.preventDefault();
			return cutSelection();
		}
		if (mod && !e.shiftKey && !e.altKey && key === "a") {
			e.preventDefault();
			return selectAll();
		}
		if (mod && !e.shiftKey && !e.altKey && key === "v") {
			e.preventDefault();
			pasteSelection();
			return;
		}
		if (mod && !e.altKey && key === "z") {
			e.preventDefault();
			return undo(e.shiftKey ? "redo" : "undo");
		}
		if (mod && !e.shiftKey && !e.altKey && key === "y") {
			e.preventDefault();
			return undo("redo");
		}
		if (mod || e.altKey) return;
		if (e.shiftKey && (e.key === "@" || e.key === "2" || e.code === "Digit2")) {
			e.preventDefault();
			zoomToSelection();
			return;
		}
		if (e.shiftKey && (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight")) {
			if (edge()) {
				e.preventDefault();
				const stepPx = 12;
				if (key === "ArrowUp") nudgeEdgeRoute("h", -stepPx);
				else if (key === "ArrowDown") nudgeEdgeRoute("h", stepPx);
				else if (key === "ArrowLeft") nudgeEdgeRoute("v", -stepPx);
				else nudgeEdgeRoute("v", stepPx);
				return;
			}
			if (selectedIds().size > 1) {
				const p = plan();
				if (p) {
					e.preventDefault();
					const stepPx = 12;
					const dx = key === "ArrowLeft" ? -stepPx : key === "ArrowRight" ? stepPx : 0;
					const dy = key === "ArrowUp" ? -stepPx : key === "ArrowDown" ? stepPx : 0;
					apply(batchOffsetPlanNodes(p, selectedIds(), dx, dy, direction(), drawnOf));
					return;
				}
			}
			if (selected()) {
				e.preventDefault();
				const stepPx = 12;
				if (key === "ArrowUp") nudgeNode(0, -stepPx);
				else if (key === "ArrowDown") nudgeNode(0, stepPx);
				else if (key === "ArrowLeft") nudgeNode(-stepPx, 0);
				else nudgeNode(stepPx, 0);
				return;
			}
		}
		const chosenWay = edge();
		const read = plan();
		// The arrow that is chosen asks for its word: any letter begins it, and none is a key of the chart's. E is one of them,
		// so from there the arrow keys go on to the question's next way out.
		if (chosenWay && read && !linking() && !isReadOnly() && asksForWord(read, chosenWay)) {
			if (/^\p{L}$/u.test(e.key)) {
				e.preventDefault();
				return beginInlineEdit({ ...chosenWay, typed: e.key });
			}
			const next = key.startsWith("Arrow") && cycleEdge(read.edges, chosenWay.from, chosenWay, key === "ArrowDown" || key === "ArrowRight" ? 1 : -1);
			if (next && next.to !== chosenWay.to) {
				e.preventDefault();
				return void setEdge(next);
			}
		}
		const actions: Record<string, () => void> = {
			Enter: () => {
				const way = edge();
				if (linking()) linkTo(enterLeadsTo()?.id ?? selected());
				else if (e.shiftKey) addNextFrom(selected(), "end");
				else if (way) insertBetween(way.from, way.to);
				else addNext();
			},
			b: () => addBranchFrom(selected()),
			F2: editSelection,
			Delete: remove,
			Backspace: remove,
			d: () => toggleDecision(),
			c: () => beginLink(),
			e: () => nextEdge(e.shiftKey ? -1 : 1),
			r: () => (edge() ? resetEdgeRoute() : selected() ? resetNodePos() : undefined),
			g: () => openCode(selected()),
			"+": () => zoomBy(1.2),
			"=": () => zoomBy(1.2),
			"-": () => zoomBy(1 / 1.2),
			"0": fitOrWhole,
			"?": () => setKeysOpen((open) => !open),
			Escape: () => {
				if (cancelActiveDrag) {
					cancelActiveDrag();
					return;
				}
				if (marquee()) setMarquee(null);
				else if (keysOpen()) setKeysOpen(false);
				else if (linking()) setLinking(null);
				else if (wireDrag()) setWireDrag(null);
				else if (routeDrag()) setRouteDrag(null);
				else if (nodeDrag()) setNodeDrag(null);
				else if (edge()) setEdge(null);
				else select(null);
			},
			ArrowUp: () => step(0, -1),
			ArrowDown: () => step(0, 1),
			ArrowLeft: () => step(-1, 0),
			ArrowRight: () => step(1, 0),
		};
		const action = actions[key];
		if (action) {
			e.preventDefault();
			action();
		}
	};

	const clickNode = (id: string, shiftKey = false) => {
		if (linking()) linkTo(id);
		else if (shiftKey) toggleSelectNode(id);
		else select(id);
		refocus();
	};

	// --- Direct Port Click / Rubber-Band Wire / Node / Stage Dragging --------
	// All drags stay local until the pointer crosses a small movement threshold so
	// plain clicks and double-clicks never trigger reactive drag churn, and every
	// active drag cleans up reliably on mouseup, buttons===0, window blur, Esc, or unmount.

	let cancelActiveDrag: (() => void) | null = null;
	onCleanup(() => cancelActiveDrag?.());
	createEffect(
		() => isReadOnly(),
		(ro) => {
			if (!ro) return;
			setEditing(null);
			setLinking(null);
			cancelActiveDrag?.();
		},
	);

	const startPortDrag = (e: MouseEvent, fromId: string, startCanvas: Point, kind: "primary" | "branch") => {
		if (e.button !== 0) return;
		if (isReadOnly()) {
			e.preventDefault();
			e.stopPropagation();
			notifyReadOnly();
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		// The second press of a double click: the first has added its step.
		if (e.detail > 1) return;
		cancelActiveDrag?.();
		let cur: WireDrag = {
			fromId,
			startClient: { x: e.clientX, y: e.clientY },
			startCanvas,
			curCanvas: startCanvas,
			dragged: false,
			kind,
		};

		const cleanup = () => {
			window.removeEventListener("mousemove", onMove, true);
			window.removeEventListener("mouseup", onUp, true);
			window.removeEventListener("blur", onCancel);
			if (cancelActiveDrag === onCancel) cancelActiveDrag = null;
		};
		const onCancel = () => {
			cleanup();
			setWireDrag(null);
			setDropNodeId(null);
		};
		const onMove = (ev: MouseEvent) => {
			if (ev.buttons === 0) return onUp(ev);
			const moved = cur.dragged || Math.hypot(ev.clientX - cur.startClient.x, ev.clientY - cur.startClient.y) > 5;
			if (!moved) return;
			const pt = clientToCanvas(ev.clientX, ev.clientY);
			cur = { ...cur, curCanvas: pt, dragged: true };
			setWireDrag(cur);
			setDropNodeId(dropNodeAt(pt, cur.fromId));
		};
		const onUp = (ev: MouseEvent) => {
			cleanup();
			setWireDrag(null);
			setDropNodeId(null);
			if (cur.dragged) {
				const target = hitNodeAt(clientToCanvas(ev.clientX, ev.clientY), cur.fromId);
				const p = plan();
				// A suggested node takes no wire: it is not in the plan, and the edge was written to an id that no node
				// has. Accepting it here, as part of the drop, would take a proposal into the plan that was never read;
				// it is accepted in the Assistant, like every other, and the drop says so.
				if (target?.suggested) notify(SUGGESTED_ONLY);
				else if (target && p) leadOn(cur.fromId, target.id);
			} else {
				// Clean single click on '+' port -> quick-add next step or branch!
				if (cur.kind === "branch") addBranchFrom(cur.fromId);
				else addNextFrom(cur.fromId, "step");
			}
			refocus();
		};
		cancelActiveDrag = onCancel;
		window.addEventListener("mousemove", onMove, true);
		window.addEventListener("mouseup", onUp, true);
		window.addEventListener("blur", onCancel);
	};

	const startRouteDrag = (e: MouseEvent, line: Line, handle: EdgeHandle) => {
		if (e.button !== 0) return;
		if (isReadOnly()) {
			e.preventDefault();
			e.stopPropagation();
			notifyReadOnly();
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		cancelActiveDrag?.();
		const curEdge = edge();
		if (!curEdge || curEdge.from !== line.from || curEdge.to !== line.to) {
			select(null);
			setEdge({ from: line.from, to: line.to });
		}
		const startDelta = line.route?.[handle.key] ?? 0;
		let cur: RouteDrag = {
			from: line.from,
			to: line.to,
			key: handle.key,
			axis: handle.axis,
			startClient: { x: e.clientX, y: e.clientY },
			startDelta,
			curDelta: startDelta,
			moved: false,
		};

		const cleanup = () => {
			window.removeEventListener("mousemove", onMove, true);
			window.removeEventListener("mouseup", onUp, true);
			window.removeEventListener("blur", onCancel);
			if (cancelActiveDrag === onCancel) cancelActiveDrag = null;
		};
		const onCancel = () => {
			cleanup();
			setRouteDrag(null);
		};
		const onMove = (ev: MouseEvent) => {
			if (ev.buttons === 0) return onUp();
			const scale = view().scale || 1;
			const rawShift = cur.axis === "h" ? (ev.clientY - cur.startClient.y) / scale : (ev.clientX - cur.startClient.x) / scale;
			const moved = cur.moved || Math.abs(rawShift) > 2;
			if (!moved) return;
			const rawNext = cur.startDelta + rawShift;
			const snapped = ev.altKey ? Math.round(rawNext) : Math.round(rawNext / 4) * 4;
			const curDelta = Math.abs(snapped) <= 3 ? 0 : snapped;
			cur = { ...cur, curDelta, moved: true };
			setRouteDrag(cur);
		};
		const onUp = () => {
			cleanup();
			setRouteDrag(null);
			if (!cur.moved) return refocus();
			const p = plan();
			if (!p) return;
			const existing = p.edges.find((x) => x.from === cur.from && x.to === cur.to)?.route ?? {};
			const next: RouteOffsets = { ...existing, [cur.key]: cur.curDelta };
			apply(setEdgeRoute(p, cur.from, cur.to, next));
			setEdge({ from: cur.from, to: cur.to });
			refocus();
		};
		cancelActiveDrag = onCancel;
		window.addEventListener("mousemove", onMove, true);
		window.addEventListener("mouseup", onUp, true);
		window.addEventListener("blur", onCancel);
	};

	let justDraggedNodeAt = 0;

	const startNodeDrag = (e: MouseEvent, n: PlanNode) => {
		if (e.button !== 0 || e.shiftKey || n.pending || linking() || isReadOnly()) return;
		e.stopPropagation();
		cancelActiveDrag?.();
		const dir = direction();
		const home = drawnOf(n.id) ?? { x: 0, y: 0 };
		const startOffset = finitePoint(standsOff(n.offset, dir, home));
		const multiSet = selectedIds();
		const isBatch = multiSet.size > 1 && multiSet.has(n.id);
		const multiIds = isBatch ? [...multiSet] : undefined;
		const excludedIds = new Set(multiIds ?? [n.id]);
		const curLayout = layout();
		const thisBox = curLayout?.boxes.find((b) => b.id === n.id && b.node);
		const otherCenters = (curLayout?.boxes ?? [])
			.filter((b) => b.node && !excludedIds.has(b.id))
			.map((b) => ({ cx: b.x + b.width / 2, cy: b.y + b.height / 2 }));
		const baseCenter = thisBox ? { cx: thisBox.x + thisBox.width / 2 - startOffset.x, cy: thisBox.y + thisBox.height / 2 - startOffset.y } : null;

		let cur: NodeDrag = {
			kind: "node",
			id: n.id,
			startClient: { x: e.clientX, y: e.clientY },
			startOffset,
			curOffset: startOffset,
			moved: false,
			multiIds,
			delta: { x: 0, y: 0 },
		};

		const cleanup = () => {
			window.removeEventListener("mousemove", onMove, true);
			window.removeEventListener("mouseup", onUp, true);
			window.removeEventListener("blur", onCancel);
			if (cancelActiveDrag === onCancel) cancelActiveDrag = null;
		};
		const onCancel = () => {
			cleanup();
			setNodeDrag(null);
		};
		const onMove = (ev: MouseEvent) => {
			if (ev.buttons === 0) return onUp();
			const scale = view().scale || 1;
			const dx = (ev.clientX - cur.startClient.x) / scale;
			const dy = (ev.clientY - cur.startClient.y) / scale;
			const moved = cur.moved || Math.hypot(ev.clientX - cur.startClient.x, ev.clientY - cur.startClient.y) > 4;
			if (!moved) return;
			let ox = cur.startOffset.x + dx;
			let oy = cur.startOffset.y + dy;
			let guideX: number | undefined;
			let guideY: number | undefined;
			if (!ev.altKey) {
				ox = Math.round(ox / 12) * 12;
				oy = Math.round(oy / 12) * 12;
				if (baseCenter) {
					const candCx = baseCenter.cx + ox;
					const candCy = baseCenter.cy + oy;
					for (const o of otherCenters) {
						if (guideX === undefined && Math.abs(candCx - o.cx) <= 6) {
							ox = Math.round(o.cx - baseCenter.cx);
							guideX = o.cx;
						}
						if (guideY === undefined && Math.abs(candCy - o.cy) <= 6) {
							oy = Math.round(o.cy - baseCenter.cy);
							guideY = o.cy;
						}
					}
				}
				if (Math.abs(ox - home.x) <= 4) ox = home.x;
				if (Math.abs(oy - home.y) <= 4) oy = home.y;
			} else {
				ox = Math.round(ox);
				oy = Math.round(oy);
			}
			cur = {
				...cur,
				curOffset: { x: ox, y: oy },
				delta: { x: ox - cur.startOffset.x, y: oy - cur.startOffset.y },
				moved: true,
				guideX,
				guideY,
			};
			setNodeDrag(cur);
		};
		const onUp = () => {
			cleanup();
			setNodeDrag(null);
			if (!cur.moved) return;
			justDraggedNodeAt = performance.now();
			const p = plan();
			if (!p) return;
			if (cur.multiIds && cur.multiIds.length > 1 && cur.delta) {
				apply(batchOffsetPlanNodes(p, new Set(cur.multiIds), cur.delta.x, cur.delta.y, dir, drawnOf));
			} else {
				const nextOffset: PlanOffset = { x: cur.curOffset.x, y: cur.curOffset.y, ...(dir === "RIGHT" ? { dir: "RIGHT" } : {}) };
				apply(setNodeOffset(p, cur.id, nextOffset.x === home.x && nextOffset.y === home.y ? null : nextOffset), cur.id);
			}
			refocus();
		};
		cancelActiveDrag = onCancel;
		window.addEventListener("mousemove", onMove, true);
		window.addEventListener("mouseup", onUp, true);
		window.addEventListener("blur", onCancel);
	};

	const startGroupDrag = (e: MouseEvent, groupId: string) => {
		if (e.button !== 0 || linking() || isReadOnly()) return;
		e.stopPropagation();
		cancelActiveDrag?.();
		const p = plan();
		const group = p?.groups.find((g) => g.id === groupId);
		if (!group) return;
		const dir = direction();
		const startOffset = safeOffset(group.offset, dir);
		let cur: NodeDrag = { kind: "group", id: groupId, startClient: { x: e.clientX, y: e.clientY }, startOffset, curOffset: startOffset, moved: false };

		const cleanup = () => {
			window.removeEventListener("mousemove", onMove, true);
			window.removeEventListener("mouseup", onUp, true);
			window.removeEventListener("blur", onCancel);
			if (cancelActiveDrag === onCancel) cancelActiveDrag = null;
		};
		const onCancel = () => {
			cleanup();
			setNodeDrag(null);
		};
		const onMove = (ev: MouseEvent) => {
			if (ev.buttons === 0) return onUp();
			const scale = view().scale || 1;
			const dx = (ev.clientX - cur.startClient.x) / scale;
			const dy = (ev.clientY - cur.startClient.y) / scale;
			const moved = cur.moved || Math.hypot(ev.clientX - cur.startClient.x, ev.clientY - cur.startClient.y) > 4;
			if (!moved) return;
			let ox = cur.startOffset.x + dx;
			let oy = cur.startOffset.y + dy;
			if (!ev.altKey) {
				ox = Math.round(ox / 12) * 12;
				oy = Math.round(oy / 12) * 12;
				if (Math.abs(ox) <= 4) ox = 0;
				if (Math.abs(oy) <= 4) oy = 0;
			} else {
				ox = Math.round(ox);
				oy = Math.round(oy);
			}
			cur = { ...cur, curOffset: { x: ox, y: oy }, moved: true };
			setNodeDrag(cur);
		};
		const onUp = () => {
			cleanup();
			setNodeDrag(null);
			if (!cur.moved) return;
			const latest = plan();
			if (!latest) return;
			const nextOffset: PlanOffset = { x: cur.curOffset.x, y: cur.curOffset.y, ...(dir === "RIGHT" ? { dir: "RIGHT" } : {}) };
			apply(setGroupOffset(latest, cur.id, nextOffset));
			refocus();
		};
		cancelActiveDrag = onCancel;
		window.addEventListener("mousemove", onMove, true);
		window.addEventListener("mouseup", onUp, true);
		window.addEventListener("blur", onCancel);
	};

	// --- Right-Click Context Menus -------------------------------------------

	const alignSubmenu = (count = selectedIds().size): RowMenuEntry[] => {
		const ro = isReadOnly();
		return count >= 2
			? [
					{
						label: `Align & Distribute (${count} selected)`,
						children: [
							{ label: "Align Left", value: "align:left", disabled: ro },
							{ label: "Align Center", value: "align:center", disabled: ro },
							{ label: "Align Top", value: "align:top", disabled: ro },
							"separator",
							{ label: "Distribute Horizontally", value: "align:distribute-h", disabled: ro },
							{ label: "Distribute Vertically", value: "align:distribute-v", disabled: ro },
							"separator",
							{ label: "Zoom to Selection", value: "align:zoom", keys: "Shift+2" },
						],
					},
				]
			: [];
	};

	const handleAlignChoice = (picked: string): boolean => {
		if (picked === "align:left") return (runAlign("left"), true);
		if (picked === "align:center") return (runAlign("center"), true);
		if (picked === "align:top") return (runAlign("top"), true);
		if (picked === "align:distribute-h") return (runAlign("distribute-h"), true);
		if (picked === "align:distribute-v") return (runAlign("distribute-v"), true);
		if (picked === "align:zoom") return (zoomToSelection(), true);
		return false;
	};

	const nodeContextMenu = async (e: MouseEvent, n: PlanNode) => {
		e.preventDefault();
		e.stopPropagation();
		const keepMulti = selectedIds().size > 1 && selectedIds().has(n.id);
		const effectiveCount = keepMulti ? selectedIds().size : 1;
		select(n.id, keepMulti);
		const EDIT = "Edit label";
		const ADD_STEP = "Add step after";
		const ADD_BRANCH = "Add branch";
		const ADD_END = "Add end after";
		const CONNECT = "Connect to another…";
		const TO_STEP = "Convert to Step";
		const TO_DECISION = "Convert to Decision";
		const TO_END = "Convert to End";
		const STAGE = "Set stage group…";
		const DUP = "Duplicate";
		const COPY = "Copy selection";
		const CUT = "Cut selection";
		const RESET_POS = "Reset position";
		const CODE = "Inspect code";
		const LINK_CODE = textOf(n.ref).trim() ? "Link to other code…" : "Link to code…";
		const UNLINK_CODE = "Remove link to code";
		const CALL_GRAPH = "Show in Call Graph";
		const TESTS = "Highlight test path";
		const BUILD = linksOf(n.id).length > 0 ? "Rebuild this step with Agent" : "Build this step with Agent";
		const FIX_DRIFT = "Fix drift with Agent";
		const WRITE_TESTS = "Write tests";
		const NEW_QUESTION = "New question for this step…";
		const NEW_DECISION = "New decision for this step…";
		const NEW_SPEC = "New spec for this step…";
		const DEL = keepMulti ? `Delete ${effectiveCount} selected` : "Delete";
		const canBranch = n.kind === "step" || n.kind === "call" || n.kind === "decision";
		const meets = offered(n.id);
		const LEAD_ON = `Lead on to “${shortPhrase(textOf(meets?.text), 28)}”`;
		const canDup = n.kind !== "start" && n.kind !== "end";
		const hasCode = linksOf(n.id).length > 0 || Boolean(textOf(n.ref).trim());
		const hasDrift = driftNodes().has(n.id) || driftFor(planUri() ?? "").items.length > 0;
		const off = safeOffset(n.offset, direction());
		const hasOffset = off.x !== 0 || off.y !== 0;
		const ro = isReadOnly();
		const alignGroup = alignSubmenu(effectiveCount);
		const flowGroup: RowMenuEntry[] = [
			...(n.kind !== "end" ? [{ label: ADD_STEP, value: ADD_STEP, keys: "Enter", disabled: ro }, { label: ADD_END, value: ADD_END, keys: "Shift+Enter", disabled: ro }] : []),
			...(canBranch ? [{ label: ADD_BRANCH, value: ADD_BRANCH, keys: "B", disabled: ro }] : []),
			...(meets ? [{ label: LEAD_ON, value: LEAD_ON }] : []),
			...(n.kind !== "end" ? [{ label: CONNECT, value: CONNECT, keys: "C", disabled: ro }] : []),
		];
		const transformGroup: RowMenuEntry[] = [
			// The one end of a process stays its end.
			...(n.kind === "decision" || (n.kind === "end" && plan()!.nodes.some((other) => other.kind === "end" && other.id !== n.id)) ? [{ label: TO_STEP, value: TO_STEP, disabled: ro }] : []),
			...(n.kind !== "decision" && canDup ? [{ label: TO_DECISION, value: TO_DECISION, disabled: ro }] : []),
			...(canEnd(plan()!, n.id) ? [{ label: TO_END, value: TO_END, disabled: ro }] : []),
			{ label: STAGE, value: STAGE, disabled: ro },
			...(canDup ? [{ label: DUP, value: DUP, disabled: ro }, { label: CUT, value: CUT, keys: displayKeyForPlatform("ctrl+x", isMacPlatform()), disabled: ro }, { label: COPY, value: COPY, keys: displayKeyForPlatform("ctrl+c", isMacPlatform()) }] : []),
			...alignGroup,
			...(hasOffset ? [{ label: RESET_POS, value: RESET_POS, keys: "R", disabled: ro }] : []),
		];
		const codeGroup: RowMenuEntry[] = [
			...(hasCode ? [{ label: CODE, value: CODE, keys: "G" }, CALL_GRAPH] : []),
			...(canDup ? [{ label: LINK_CODE, value: LINK_CODE, disabled: ro }] : []),
			...(canDup && textOf(n.ref).trim() ? [{ label: UNLINK_CODE, value: UNLINK_CODE, disabled: ro }] : []),
			TESTS,
			...(canDup ? [BUILD] : []),
			...(hasDrift ? [FIX_DRIFT] : []),
			WRITE_TESTS,
		];
		const linked = linkedDocsOfNode(n);
		const docGroup: RowMenuEntry[] = [
			...(linked.length === 1
				? [{ label: `Open linked doc: ${linked[0]!.label}`, value: "doc:0" }]
				: linked.length > 1
					? [
							{
								label: `Linked docs (${linked.length})`,
								children: linked.map((d, i) => ({
									label: d.kind ? `${d.kind}: ${d.label}` : d.label,
									value: `doc:${i}`,
								})),
							},
						]
					: []),
			{ label: NEW_QUESTION, value: NEW_QUESTION, disabled: ro || isStepDocDirReadOnly("questions") },
			{ label: NEW_DECISION, value: NEW_DECISION, disabled: ro || isStepDocDirReadOnly("decisions") },
			{ label: NEW_SPEC, value: NEW_SPEC, disabled: ro || isStepDocDirReadOnly("specs") },
		];
		const items: RowMenuEntry[] = [
			{ label: EDIT, value: EDIT, keys: "F2", disabled: ro },
			"separator",
			...flowGroup,
			"separator",
			...transformGroup,
			"separator",
			...codeGroup,
			"separator",
			...docGroup,
			"separator",
			{ label: DEL, value: DEL, keys: "Del", danger: true, disabled: ro },
		];
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const picked = await chooseFromMenu(`Actions for ${n.text || n.kind}`, items, { x: e.clientX, y: e.clientY });
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (!picked) return refocus();
		if (handleAlignChoice(picked)) return;
		if (picked === EDIT) beginInlineEdit({ node: n.id });
		else if (picked === ADD_STEP) addNextFrom(n.id, "step");
		else if (picked === ADD_BRANCH) addBranchFrom(n.id);
		else if (picked === ADD_END) addNextFrom(n.id, "end");
		else if (picked === LEAD_ON && meets) leadOn(n.id, meets.id);
		else if (picked === CONNECT) beginLink(n.id);
		else if (picked === TO_STEP) changeKind(n.id, "step");
		else if (picked === TO_DECISION) changeKind(n.id, "decision");
		else if (picked === TO_END) changeKind(n.id, "end");
		else if (picked === STAGE) void addStageGroupAsk(n.id);
		else if (picked === DUP) duplicateById(n.id);
		else if (picked === COPY) copySelection();
		else if (picked === CUT) cutSelection();
		else if (picked === RESET_POS) resetNodePos(n.id);
		else if (picked === CODE) openCode(n.id);
		else if (picked === CALL_GRAPH) void showStepInGraph(n);
		else if (picked === LINK_CODE) void linkCodeAsk(n.id);
		else if (picked === UNLINK_CODE) setNodeField("ref", "", n.id);
		else if (picked === TESTS) highlightNodeTestPath(n.id);
		else if (picked === BUILD) void runBuildStep(n.id);
		else if (picked === FIX_DRIFT) void runFixDrift();
		else if (picked === WRITE_TESTS) void runWriteTests(n.id);
		else if (picked === NEW_QUESTION) void createDocForStep("questions", n);
		else if (picked === NEW_DECISION) void createDocForStep("decisions", n);
		else if (picked === NEW_SPEC) void createDocForStep("specs", n);
		else if (picked === DEL) remove();
		else if (picked.startsWith("doc:")) {
			const hit = linked[Number(picked.slice(4))];
			if (hit) openLinkedDoc(hit);
		}
	};

	const edgeContextMenu = async (e: MouseEvent, line: Line) => {
		e.preventDefault();
		e.stopPropagation();
		setEdge({ from: line.from, to: line.to });
		const LABEL = "Edit label";
		const INSERT = "Insert step on wire";
		const REVERSE = "Reverse direction";
		const RESET = "Reset wire route";
		const DEL = "Delete connection";
		const ro = isReadOnly();
		const hasCustomRoute = Boolean(line.route && Object.keys(line.route).length > 0);
		const items: RowMenuEntry[] = [
			{ label: LABEL, value: LABEL, keys: "F2", disabled: ro },
			"separator",
			{ label: INSERT, value: INSERT, disabled: ro },
			{ label: REVERSE, value: REVERSE, disabled: ro },
			...(hasCustomRoute ? [{ label: RESET, value: RESET, keys: "R", disabled: ro }] : []),
			"separator",
			{ label: DEL, value: DEL, keys: "Del", danger: true, disabled: ro },
		];
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const picked = await chooseFromMenu("Actions for connection", items, { x: e.clientX, y: e.clientY });
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (!picked) return refocus();
		if (picked === LABEL) beginInlineEdit({ from: line.from, to: line.to });
		else if (picked === INSERT) insertBetween(line.from, line.to);
		else if (picked === REVERSE) reverseSelectedEdge({ from: line.from, to: line.to });
		else if (picked === RESET) resetEdgeRoute({ from: line.from, to: line.to });
		else if (picked === DEL) remove();
	};

	const groupContextMenu = async (e: MouseEvent, groupId: string, groupName: string) => {
		e.preventDefault();
		e.stopPropagation();
		const RENAME = "Rename stage…";
		const COLOR = "Next stage colour";
		const RESET_STAGE = "Reset stage position";
		const BUILD_STAGE = "Build this stage with Agent";
		const p = plan();
		const dir = direction();
		const gOff = safeOffset(p?.groups.find((g) => g.id === groupId)?.offset, dir);
		const ro = isReadOnly();
		const movedStage = gOff.x !== 0 || gOff.y !== 0 || Boolean(p?.nodes.some((n) => n.group === groupId && (safeOffset(n.offset, dir).x !== 0 || safeOffset(n.offset, dir).y !== 0)));
		const items: RowMenuEntry[] = [
			{ label: RENAME, value: RENAME, disabled: ro },
			COLOR,
			...(movedStage ? [{ label: RESET_STAGE, value: RESET_STAGE, disabled: ro }] : []),
			"separator",
			BUILD_STAGE,
		];
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const picked = await chooseFromMenu(`Stage ${groupName}`, items, { x: e.clientX, y: e.clientY });
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (picked === RENAME) void renameStageAsk(groupId);
		else if (picked === COLOR) cycleRegionColor(groupName, 1);
		else if (picked === RESET_STAGE) resetGroupPos(groupId);
		else if (picked === BUILD_STAGE) void runBuildStage(groupId);
	};

	const canvasContextMenu = async (e: MouseEvent) => {
		e.preventDefault();
		const ADD_STEP = "Add step";
		const ADD_DECISION = "Add decision";
		const PASTE = "Paste steps";
		const BUILD_PLAN = "Build plan";
		const FIX_DRIFT = "Fix drift with Agent";
		const WRITE_TESTS = "Write tests";
		const WALK_TESTS = activePathIndex() === null ? "Walk test paths on chart" : "Hide highlighted test path";
		const OPEN_TICKET = "Open ticket";
		const OPEN_SPEC = "Open plan doc";
		const FLIP = direction() === "DOWN" ? "Switch to Horizontal layout" : "Switch to Vertical layout";
		const AUTO = "Auto-layout (reset manual positions)";
		const FIT = "Fit chart to view";
		const COPY_MERMAID = "Copy chart as Mermaid";
		const SYNC_MERMAID = "Sync Mermaid into spec / ticket…";
		const SAVE = "Save picture…";
		const p = plan();
		const manual = Boolean(p && canAutoLayout(p, direction()));
		const hasDrift = driftFor(planUri() ?? "").items.length > 0;
		const alignGroup = alignSubmenu();
		const ticketVal = typeof p?.ticket === "string" ? p.ticket.trim() : "";
		const ticketDoc = ticketNamed(ticketVal);
		const SET_TICKET = ticketVal ? "Change ticket…" : "Choose a ticket…";
		const startWs = workspaceKey();
		const startEpoch = untrack(workspaceResetEpoch);
		const specFile = specPath(props.path);
		const hasSpec =
			specFile !== props.path &&
			(documents.has(canonical(specFile)) ||
				docs().some((d) => d.exists && canonical(d.path) === canonical(specFile)) ||
				(await fileExists(specFile)));
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		const docItems: RowMenuEntry[] = [
			...(ticketDoc ? [OPEN_TICKET] : []),
			{ label: SET_TICKET, value: SET_TICKET, disabled: isReadOnly() },
			...(hasSpec ? [OPEN_SPEC] : []),
		];
		const ro = isReadOnly();
		const primaryRo = isPrimaryReadOnly();
		const items: RowMenuEntry[] = [
			{ label: ADD_STEP, value: ADD_STEP, disabled: ro },
			{ label: ADD_DECISION, value: ADD_DECISION, disabled: ro },
			...(hasCopiedSteps() ? [{ label: PASTE, value: PASTE, keys: displayKeyForPlatform("ctrl+v", isMacPlatform()), disabled: ro }] : []),
			...alignGroup,
			"separator",
			{ label: BUILD_PLAN, value: BUILD_PLAN, disabled: buildPlanDisabled() },
			...(hasDrift ? [FIX_DRIFT] : []),
			{ label: WRITE_TESTS, value: WRITE_TESTS, disabled: writeTestsDisabled() },
			WALK_TESTS,
			...(docItems.length ? (["separator", ...docItems] as RowMenuEntry[]) : []),
			"separator",
			FLIP,
			...(manual ? [{ label: AUTO, value: AUTO, disabled: ro }] : []),
			{ label: FIT, value: FIT, keys: "0" },
			"separator",
			{
				label: "Export / Sync",
				children: [
					{ label: COPY_MERMAID, value: COPY_MERMAID },
					{ label: SYNC_MERMAID, value: SYNC_MERMAID, disabled: primaryRo },
					"separator",
					{ label: SAVE, value: SAVE, disabled: primaryRo },
				],
			},
		];
		const picked = await chooseFromMenu("Flowchart actions", items, { x: e.clientX, y: e.clientY });
		if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (!picked) return;
		if (handleAlignChoice(picked)) return;
		if (picked === ADD_STEP) addNext();
		else if (picked === ADD_DECISION) addDecisionNode();
		else if (picked === PASTE) pasteSelection();
		else if (picked === BUILD_PLAN) void runPlanBuild();
		else if (picked === FIX_DRIFT) void runFixDrift();
		else if (picked === WRITE_TESTS) void runWriteTests();
		else if (picked === WALK_TESTS) setActivePathIndex(activePathIndex() === null ? 0 : null);
		else if (picked === OPEN_TICKET && ticketDoc) void openFile(ticketDoc.path);
		else if (picked === SET_TICKET) void chooseTicket();
		else if (picked === OPEN_SPEC && hasSpec) void openFile(specFile);
		else if (picked === FLIP) toggleDirection();
		else if (picked === AUTO) resetAllLayout();
		else if (picked === FIT) fitOrWhole();
		else if (picked === COPY_MERMAID) void copyMermaid();
		else if (picked === SYNC_MERMAID) void syncMermaidToDoc();
		else if (picked === SAVE) savePlanPicture();
	};

	// --- Inline Text Editor Overlay ------------------------------------------

	const editBox = () => {
		const target = editing();
		const l = layout();
		const v = view();
		if (!target || !l) return null;
		const room = canvasSize();
		/** What is typed is seen: the box stays in the picture, also where its arrow leaves it. */
		const inSight = (left: number, top: number, width: number) => ({
			left: room.width ? Math.max(4, Math.min(left, room.width - width - 4)) : left,
			top: room.height ? Math.max(4, Math.min(top, room.height - 34)) : top,
			width,
		});
		if ("node" in target) {
			const b = l.boxes.find((x) => x.node && x.id === target.node);
			return b ? inSight(b.x * v.scale + v.x, (b.y + b.height / 2 - 15) * v.scale + v.y, Math.max(170, b.width * v.scale)) : null;
		}
		const line = l.lines.find((x) => x.from === target.from && x.to === target.to);
		return line ? inSight(line.at.x * v.scale + v.x - 60, line.at.y * v.scale + v.y - 15, 120) : null;
	};
	const editValue = () => {
		const target = editing();
		const p = plan();
		if (!target || !p) return "";
		if ("node" in target) return p.nodes.find((n) => n.id === target.node)?.text ?? "";
		return textOf(p.edges.find((e) => e.from === target.from && e.to === target.to)?.label);
	};
	const stands = (p: Plan, target: NonNullable<ReturnType<typeof editing>>) => ("node" in target ? p.nodes.some((n) => n.id === target.node) : p.edges.some((e) => e.from === target.from && e.to === target.to));
	const commitEdit = (value: string, opened: string, back = true) => {
		const target = editing();
		const p = plan();
		setEditing(null);
		if (back) refocus();
		// Nothing typed: the words may have been changed meanwhile, by the agent say, and those stay.
		if (!target || value === opened) return;
		if (!p || !stands(p, target)) return sayNotPutIn(`The ${"node" in target ? "step" : "way out"} you were editing is not in the chart any more.`, value);
		if ("node" in target) {
			if (value.trim() && value !== p.nodes.find((n) => n.id === target.node)?.text) apply(setText(p, target.node, value.trim()));
		} else if (value !== textOf(p.edges.find((e) => e.from === target.from && e.to === target.to)?.label)) {
			apply(setEdgeLabel(p, target.from, target.to, value.trim()));
		}
	};

	// --- Floating Contextual Action Bar Coordinates --------------------------

	const floatBarPos = createMemo(() => {
		if (editing() || linking() || far() || panning() || marquee() || wireDrag() || routeDrag() || nodeDrag()?.moved) return null;
		const l = layout();
		if (!l || !canvas) return null;
		const sz = canvasSize();
		const rect = canvas.getBoundingClientRect();
		const width = sz.width > 0 ? sz.width : rect.width;
		const height = sz.height > 0 ? sz.height : rect.height;
		if (width < 160) return null;
		const v = view();
		const onScreen = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x * v.scale + v.x, y: r.y * v.scale + v.y, width: r.width * v.scale, height: r.height * v.scale });
		/** Over the middle of what is chosen, and clear of it and of the names of the stages it is in. */
		const placeFor = (boxes: readonly Box[], half: number) => {
			const [x, y] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))];
			const chosen = onScreen({ x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y });
			const names = l.boxes.filter((b) => isGroupBox(b) && boxes.some((own) => own.node!.group === b.id)).map((b) => onScreen(stageName(b)));
			const left = clampFloatBarLeft(chosen.x + chosen.width / 2, width, half);
			return { left, top: topOfBar(chosen, names, left, half, height) };
		};
		const words = l.lines.filter((x) => x.shown && x.labelWidth > 0).map((x) => ({ x: x.at.x - x.labelWidth / 2, y: x.at.y - 10.5, width: x.labelWidth, height: 21 }));
		const isCompact = compact() || tight();
		const multi = selectedIds();
		if (multi.size >= 2) {
			const boxes = l.boxes.filter((x) => x.node && multi.has(x.id));
			if (boxes.length >= 2) return { kind: "multi" as const, count: boxes.length, ...placeFor(boxes, floatBarHalfWidth("multi", isCompact)) };
		}
		const chosenEdge = edge();
		if (chosenEdge) {
			const line = l.lines.find((x) => x.from === chosenEdge.from && x.to === chosenEdge.to);
			if (!line) return null;
			const half = floatBarHalfWidth("edge", isCompact);
			const at = { x: line.at.x * v.scale + v.x, y: line.at.y * v.scale + v.y };
			// The steps, and what the arrows say: the words of the other way out are what a name is chosen by.
			// And the other arrows: over one of those the bar reads as that one's, and the wrong way is changed.
			const others = l.lines.filter((x) => x !== line).flatMap((x) => alongLine(x.points, 8 / v.scale));
			const shown = [...l.boxes.filter((b) => b.node), ...words, ...others].map(onScreen);
			const beside = half + 24 + (line.shown ? (line.labelWidth / 2) * v.scale : 0);
			// Over the arrow and under it, then beside it, each a little further off: the nearest that hides nothing.
			const places = [0, 48, 96]
				.flatMap((off) => [[at.x, at.y - 46 - off], [at.x, at.y + 20 + off], [at.x + beside + off, at.y - 18], [at.x - beside - off, at.y - 18]] as const)
				.filter(([, top]) => top >= 10 && top <= height - 46)
				.map(([x, top]) => ({ left: clampFloatBarLeft(x, width, half), top }));
			const { left, top } = leastHiding(places, half, shown) ?? { left: clampFloatBarLeft(at.x, width, half), top: Math.max(10, Math.min(height - 46, at.y - 46)) };
			return { kind: "edge" as const, edge: line, left, top };
		}
		const selId = selected();
		if (!selId) return null;
		const b = l.boxes.find((x) => x.id === selId && x.node);
		if (!b?.node) return null;
		const to = offeredToChosen();
		const half = floatBarHalfWidth(to ? "open" : "node", isCompact);
		if (l.lines.some((x) => x.from === selId)) return { kind: "node" as const, node: b.node, to, ...placeFor([b], half) };
		// Nothing comes after it, so there is room under it. Over it the bar lay on the question that it is a new way out of.
		const { left, top } = barOfLast(onScreen(b), [...l.boxes.filter((x) => x.node), ...l.boxes.filter(isGroupBox).map(stageName), ...words].map(onScreen), { width, height }, half);
		return { kind: "node" as const, node: b.node, to, left, top };
	});

	// --- Plan & Node Field Mutators (shared with Palette via planBridge) -----

	// A Palette field hands its text over when it is taken away, a moment after the fact (`pendingField` in
	// planBridge.ts), and this view may be gone by then, with the tab changed or the plan switched to Source. What
	// it reads is then the plan it last saw, and its group shows another file: an edit would put old text back and
	// move the cursor in the wrong document. So the fields' edits are refused once the view is gone (`unmounted`).
	const setPlanField = (field: "title" | "goal" | "ticket", value: string) => {
		if (unmounted) return;
		const p = plan();
		if (!p) return;
		const { [field]: _old, ...rest } = p;
		apply((value.trim() || field === "title" ? { ...rest, [field]: value.trim() } : rest) as Plan);
	};
	/** Which ticket the plan is for, chosen from those of the project. */
	const chooseTicket = async () => {
		if (isReadOnly()) return notifyReadOnly();
		const [startWs, startEpoch] = [workspaceKey(), untrack(workspaceResetEpoch)];
		const now = ticketKey(textOf(plan()?.ticket));
		const key = await pickTicketKey("The ticket of this plan", now);
		if (key === null || unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
		if (key !== now) setPlanField("ticket", key);
	};
	const setTargets = (value: string) => {
		// As the plan's other fields: the Target scripts field can hand its text over a moment after it is taken away.
		if (unmounted) return;
		const p = plan();
		if (!p) return;
		const { targets: _old, ...rest } = p;
		const list = value
			.split(",")
			.map((t) => t.trim())
			.filter(Boolean);
		apply((list.length ? { ...rest, targets: list } : rest) as Plan);
	};
	/**
	 * The node a Palette field's text is for: the one it names, or the selected one. A field names its node because
	 * the selection may have moved on by the time its text arrives (a click on a port, Shift+click, a key): going by
	 * the selection then, the text typed for one node was written to another, or dropped.
	 */
	const nodeFor = (id?: string) => (id === undefined ? selectedNode() : plan()?.nodes.find((n) => n.id === id));
	const setNodeField = (field: "notes" | "ref", value: string, id?: string) => {
		if (unmounted) return;
		const p = plan();
		const node = nodeFor(id);
		if (!p || !node) return;
		const nodes = p.nodes.map((n) => {
			if (n.id !== node.id) return n;
			const { [field]: _old, ...rest } = n;
			return (value.trim() ? { ...rest, [field]: value.trim() } : rest) as PlanNode;
		});
		apply({ ...p, nodes });
	};
	const groupName = () => plan()?.groups.find((g) => g.id === selectedNode()?.group)?.name ?? "";

	// Expose reactive plan state, editing actions, and Assistant callbacks to the Palette panel.
	const bridgeKey = createMemo(() => {
		const active =
			state.activeGroup === props.group &&
			state.groups[props.group]?.active === props.path &&
			planMode(props.path, props.group) !== "source";
		return active && Boolean(plan()) ? props.path : null;
	});
	createEffect(
		() => bridgeKey(),
		(activePathKey) => {
			if (!activePathKey) return;
			return registerPlanBridge({
				path: activePathKey,
				planUri,
				plan,
				text,
				selectedId: selected,
				selectedNode,
				selectedCount: () => selectedIds().size,
				selectedLinks: () => linksOf(selected()),
				builtUnits: () => {
					const cur = plan();
					return cur ? (builtOf(cur)?.units ?? []) : [];
				},
				groupName,
				linking: () => Boolean(linking()),
				readOnly: isReadOnly,
				buildPlanDisabled,
				writeTestsDisabled,
				layoutDir: direction,
				stages: () => {
					const cur = plan();
					if (!cur) return [];
					return cur.groups.map((g) => {
						const members = cur.nodes.filter((n) => n.group === g.id);
						return { id: g.id, name: g.name, count: members.length, firstNodeId: members[0]?.id };
					});
				},
				codeStateOf,
				codeStatusCounts,
				nodesByCodeState,
				allPaths,
				activePathIndex,
				setActivePathIndex,
				stepActivePath,
				triggerScheduledBuild,
				openAssistant,
				setPlanField: (field, value) => setPlanField(field, field === "ticket" ? ticketKey(value) : value),
				chooseTicket,
				setTargets,
				addTestCase: (input) => {
					const p = plan();
					if (p) apply(addPlanTest(p, input));
				},
				updateTestCase: (id, patch) => {
					const p = plan();
					if (p) apply(updatePlanTest(p, id, patch));
				},
				removeTestCase: (id) => {
					const p = plan();
					if (p) apply(removePlanTest(p, id));
				},
				setNodeText: (value, id) => {
					if (unmounted) return;
					const p = plan();
					const node = nodeFor(id);
					if (p && node && value.trim() && value.trim() !== node.text) apply(setText(p, node.id, value.trim()));
				},
				setNodeKind: (kind) => {
					const node = selectedNode();
					if (!node) return;
					if (kind === "step" && node.kind === "call") return;
					changeKind(node.id, kind);
				},
				setNodeField,
				setNodeGroup: (name, id) => {
					if (unmounted) return;
					const p = plan();
					const node = nodeFor(id);
					if (p && node) apply(setGroup(p, node.id, name));
				},
				renameStage: (groupId) => void renameStageAsk(groupId),
				openCodeUnit: (unit) => void openProcedure(planUri(), unit),
				openReference: (ref) => void openReference(ref),
				openScript: (script, line) => void openScript(script, line),
				selectNode: (id) => goTo(id),
				clearSelection: () => (select(null), refocus()),
				setWalkedPath: (nodes) => setWalked(nodes),
				addStep: () => (addNext(), refocus()),
				addDecision: () => (addDecisionNode(), refocus()),
				addEnd: () => (addNextFrom(selected(), "end"), refocus()),
				addBranch: () => (addBranchFrom(selected()), refocus()),
				addCall: () => void addCallAsk(),
				linkCode: (id) => void linkCodeAsk(id),
				addStageGroup: () => void addStageGroupAsk(),
				toggleConnect: () => (linking() ? setLinking(null) : beginLink(), refocus()),
				toggleLayoutDir: toggleDirection,
				jumpToNode: goTo,
				peekNode,
				openTextTestBuilder,
			});
		},
	);

	const healthMenu = (): MenuItem[] => {
		const count = findingCount();
		const counts = codeStatusCounts();
		const unbuilt = counts.grey + counts.yellow + counts.red;
		const hasDrift = driftFor(planUri() ?? "").items.length > 0;
		return [
			{
				label: count ? `Show ${count} ${count === 1 ? "finding" : "findings"} in Problems` : "Open Problems panel",
				run: () =>
					setState((s) => {
						s.bottomView = "problems";
						s.settings.layout.bottom = true;
					}),
			},
			{
				label: "Compare chart and code",
				run: () => {
					const uri = planUri();
					if (uri) recheckPlan(uri);
					notify("Comparing chart against workspace code.");
				},
			},
			"separator",
			{
				label: unbuilt > 0 ? `Build plan (${unbuilt} pending)` : "Build plan",
				run: () => void runPlanBuild(),
				disabled: buildPlanDisabled(),
				why: "Unlock this read-only folder to build from the approved plan doc",
			},
			...(hasDrift
				? [
						{
							label: "Fix drift with Agent",
							run: () => void runFixDrift(),
						},
					]
				: []),
			{
				label: "Write tests",
				run: () => void runWriteTests(),
				disabled: writeTestsDisabled(),
				why: "Unlock this read-only folder to generate a test script",
			},
			{
				label: "Open Assistant tab",
				run: openAssistant,
			},
		];
	};

	const exportMenu = (): MenuItem[] => {
		const primaryRo = isPrimaryReadOnly();
		return [
			{
				label: "Copy chart as Mermaid",
				run: () => void copyMermaid(),
				disabled: !plan(),
				why: "The plan is not loaded yet",
			},
			{
				label: "Sync Mermaid into spec / ticket…",
				run: () => void syncMermaidToDoc(),
				disabled: !plan() || primaryRo,
				why: primaryRo ? "Unlock the Primary folder to sync Mermaid into a document" : "The plan is not loaded yet",
			},
			"separator",
			{
				label: "Save picture…",
				run: savePlanPicture,
				disabled: isTextMode() || !layout() || primaryRo,
				why: primaryRo
					? "Unlock the Primary folder to save an SVG picture"
					: isTextMode()
						? "Switch to Chart view to save an SVG picture"
						: "The chart is not drawn yet",
			},
		];
	};

	const more = (): MenuItem[] => {
		const p = plan();
		const manual = Boolean(p && canAutoLayout(p, direction()));
		const pathCount = allPaths().paths.length;
		const ticketVal = typeof p?.ticket === "string" ? p.ticket.trim() : "";
		const ticketDoc = ticketNamed(ticketVal);
		const specFile = specPath(props.path);
		const hasSpec =
			specFile !== props.path &&
			(documents.has(canonical(specFile)) || docs().some((d) => d.exists && canonical(d.path) === canonical(specFile)));
		const ro = isReadOnly();
		const primaryRo = isPrimaryReadOnly();
		const hasDrift = driftFor(planUri() ?? "").items.length > 0;
		return [
			{
				label: "Build plan",
				run: () => void runPlanBuild(),
				disabled: buildPlanDisabled(),
				why: "Unlock this read-only folder to build from the approved plan doc",
			},
			...(hasDrift ? [{ label: "Fix drift with Agent", run: () => void runFixDrift() }] : []),
			{
				label: "Write tests",
				run: () => void runWriteTests(),
				disabled: writeTestsDisabled(),
				why: "Unlock this read-only folder to generate a test script",
			},
			{ label: "Open Assistant tab", run: openAssistant },
			...(ticketDoc ? [{ label: "Open ticket", run: () => void openFile(ticketDoc.path) }] : []),
			{ label: ticketVal ? "Change ticket…" : "Choose a ticket…", run: () => void chooseTicket(), disabled: ro, why: "Unlock this read-only folder to change the plan's ticket" },
			...(hasSpec ? [{ label: "Open plan doc", run: () => void openFile(specFile) }] : []),
			{
				label: activePathIndex() === null ? `Walk test paths (${pathCount})` : "Hide highlighted test path",
				disabled: pathCount === 0,
				why: "No path leads from Start through this chart yet",
				run: () => setActivePathIndex(activePathIndex() === null ? 0 : null),
			},
			"separator",
			{ label: direction() === "DOWN" ? "Switch to Horizontal layout" : "Switch to Vertical layout", run: toggleDirection },
			...(manual ? [{ label: "Auto-layout (reset manual positions)", disabled: ro, why: "Unlock this read-only folder to reset layout positions", run: resetAllLayout }] : []),
			{ label: keysOpen() ? "Hide keyboard shortcuts" : "Keyboard shortcuts & legend", keys: "?", run: () => setKeysOpen((open) => !open) },
			"separator",
			{
				label: "Copy chart as Mermaid",
				run: () => void copyMermaid(),
				disabled: !p,
				why: "The plan is not loaded yet",
			},
			{
				label: "Sync Mermaid into spec / ticket…",
				run: () => void syncMermaidToDoc(),
				disabled: !p || primaryRo,
				why: primaryRo ? "Unlock the Primary folder to sync Mermaid into a document" : "The plan is not loaded yet",
			},
			{
				label: "Save picture…",
				run: savePlanPicture,
				disabled: isTextMode() || !layout() || primaryRo,
				why: primaryRo
					? "Unlock the Primary folder to save an SVG picture"
					: isTextMode()
						? "Switch to Chart view to save an SVG picture"
						: "The chart is not drawn yet",
			},
		];
	};

	let dragging: { x: number; y: number; moved: boolean } | null = null;
	let panned = 0;

	const gridStep = () => Math.max(12, 24 * view().scale);

	const startMarqueeDrag = (e: MouseEvent) => {
		e.preventDefault();
		cancelActiveDrag?.();
		const start = clientToCanvas(e.clientX, e.clientY);
		const pressed = { x: e.clientX, y: e.clientY };
		let moved = false;
		let box = { start, cur: start };
		setMarquee(box);
		const cleanup = () => {
			window.removeEventListener("mousemove", onMove, true);
			window.removeEventListener("mouseup", onUp, true);
			window.removeEventListener("blur", onCancel);
			if (cancelActiveDrag === onCancel) cancelActiveDrag = null;
		};
		const onCancel = () => {
			cleanup();
			setMarquee(null);
		};
		const onMove = (ev: MouseEvent) => {
			if (ev.buttons === 0) return onUp();
			moved = moved || marqueeMoved(pressed, { x: ev.clientX, y: ev.clientY });
			const curPt = clientToCanvas(ev.clientX, ev.clientY);
			box = { start, cur: curPt };
			setMarquee(box);
		};
		const onUp = () => {
			cleanup();
			setMarquee(null);
			// A Shift+click on a node comes through here too, since Shift+press begins a marquee wherever it lands. One
			// of no size selected the node under the pointer, and the click that followed took it out again: Shift+click
			// left nothing selected. A press that never moved is left to the click.
			if (!moved) {
				panned = 0;
				return;
			}
			panned = 10;
			// A marquee that began on a node and ended on it is followed by that node's click: it is not a Shift+click.
			justDraggedNodeAt = performance.now();
			const hits = marqueeNodeIds(nodeRects(), {
				x: box.start.x,
				y: box.start.y,
				width: box.cur.x - box.start.x,
				height: box.cur.y - box.start.y,
			});
			setEdge(null);
			setSelectedIds(new Set(hits));
			moveCursor(placeOf(hits[0]));
			refocus();
		};
		cancelActiveDrag = onCancel;
		window.addEventListener("mousemove", onMove, true);
		window.addEventListener("mouseup", onUp, true);
		window.addEventListener("blur", onCancel);
	};

	return (
		<div
			class={["plan", { compact: compact(), tight: tight() }]}
			onKeyDown={(e) => {
				if (e.isComposing || e.keyCode === 229) return;
				if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
					e.preventDefault();
					e.stopPropagation();
					focusFinder?.();
				} else if (e.key === "Escape" && !e.defaultPrevented && keysOpen()) {
					// The button that opened the legend has the keyboard then, not the chart.
					e.preventDefault();
					setKeysOpen(false);
					refocus();
				}
			}}
		>
			<Show
				when={plan()}
				fallback={
					<div class="plan-error">
						<p>This plan's text cannot be read as a chart.</p>
						<p class="hint">{parsed().error}</p>
						<button
							onClick={() => {
								const at = parsed().at;
								setPlanMode(props.path, "source", props.group);
								// What is typed next mends it: the keyboard goes to the text, and to the place that the message names.
								void openFile(props.path, { group: props.group, ...(at ? { reveal: at } : {}) });
							}}
						>
							Fix it in the source
						</button>
					</div>
				}
			>
				{(curPlan) => (
				<>
				{/* Slim, calm top bar: title, step finder, layout direction switch (chart), health pill, overflow menu. */}
				<div class={["plan-topbar", { compact: compact(), tight: tight(), ultratight: ultraTight(), linking: Boolean(linking()) && !isTextMode() }]}>
					<Show
						when={!isTextMode() && linking()}
						fallback={
							<span class="plan-topbar-title" title={curPlan().title || "Plan"}>
								{curPlan().title || "Plan"}
							</span>
						}
					>
						{/* What to do next stands here: over the chart it would lie on the steps that are to be clicked. */}
						<span class="plan-linking" role="status" title={linkingWords()}>
							{linkingWords()}
						</span>
						<button type="button" class="plan-linking-stop" title="Stop connecting (Esc)" onClick={() => (setLinking(null), refocus())}>
							Cancel
						</button>
					</Show>
					<Finder
						choices={curPlan().nodes.map((n) => ({
							id: n.id,
							name: n.text.trim() || "(no words yet)",
							where: curPlan().groups.find((g) => g.id === n.group)?.name ?? (n.kind === "call" ? "step" : n.kind),
						}))}
						label="Find a step by its words and select it"
						title={`Type part of a step's words to jump right to it (${displayKeyForPlatform("ctrl+f", isMacPlatform())})`}
						placeholder="Find a step…"
						none={(typed) => `No step has “${typed}” in its words.`}
						onChoose={goTo}
						onRef={(fn) => (focusFinder = fn)}
						onEscape={() => refocus()}
					/>
					<span class="spacer" />
					<Show when={isReadOnly()}>
						<button
							type="button"
							class="plan-readonly-pill"
							title={`“${(readOnlyFolderForPath(props.path) ?? folderForPath(props.path))?.name ?? "This folder"}” is marked read-only. Click to unlock.`}
							aria-label="Read-only folder. Click to unlock."
							onClick={() => {
								const folder = readOnlyFolderForPath(props.path) ?? folderForPath(props.path);
								if (!folder) return;
								const startWs = workspaceKey();
								const startEpoch = untrack(workspaceResetEpoch);
								void choose(`Unlock “${folder.name}” so files inside it can be edited?`, ["Make Writable"]).then((ans) => {
									if (unmounted || workspaceKey() !== startWs || untrack(workspaceResetEpoch) !== startEpoch) return;
									if (ans === "Make Writable") void setFolderReadOnly(folder.path, false);
								});
							}}
						>
							<Icon name="lock" />
							<span class="plan-readonly-text">Read-only</span>
						</button>
					</Show>
					<Show when={!isTextMode() && !isReadOnly() && canAutoLayout(curPlan(), direction())}>
						<button
							type="button"
							class="plan-reset-pill"
							title="Reset all manually moved nodes, stages, and wires back to automatic layout"
							onClick={(e) => (resetAllLayout(), after(e))}
						>
							<Icon name="layout" />
							<span class="plan-reset-text">Auto-layout</span>
						</button>
					</Show>
					<Show when={!isTextMode()}>
						<div class="plan-dir-switch" role="group" aria-label="Flowchart layout direction">
							<button
								type="button"
								class={{ on: direction() === "DOWN" }}
								aria-pressed={direction() === "DOWN" ? "true" : "false"}
								title="Top-to-bottom vertical layout"
								onClick={(e) => (setDirection("DOWN"), after(e))}
							>
								<Icon name="arrow-down" />
								<span class="plan-dir-label">Vertical</span>
							</button>
							<button
								type="button"
								class={{ on: direction() === "RIGHT" }}
								aria-pressed={direction() === "RIGHT" ? "true" : "false"}
								title="Left-to-right horizontal layout"
								onClick={(e) => (setDirection("RIGHT"), after(e))}
							>
								<Icon name="arrow-right" />
								<span class="plan-dir-label">Horizontal</span>
							</button>
						</div>
					</Show>
					<Menu
						label="Export or sync chart"
						title="Copy chart as Mermaid, sync into a spec or ticket, or save SVG picture"
						class="plan-status-menu plan-export-menu"
						items={exportMenu}
					>
						<Icon name="copy" />
						<span class="plan-status-text">Export</span>
					</Menu>
					<Menu
						label={findingCount() ? `${findingCount()} chart findings and build actions` : "Chart is clean — health and build actions"}
						title={findingCount() ? `${findingCount()} ${findingCount() === 1 ? "finding" : "findings"} — check health or trigger build` : "Clean — check health or trigger a new build"}
						class={`plan-status-menu ${findingCount() ? "warn" : "ok"}`}
						items={healthMenu}
					>
						<Icon name={findingCount() ? "warning" : "check"} />
						<span class="plan-status-text">{findingCount() ? `${findingCount()} ${findingCount() === 1 ? "finding" : "findings"}` : "Clean"}</span>
					</Menu>
					<Menu label="More for the chart" title="More: layout, keys, Mermaid export, save picture" class="graph-more" items={more}>
						<Icon name="ellipsis" />
					</Menu>
				</div>

				<div class="plan-stage" ref={watchCanvas}>
					<Show
						when={!isTextMode()}
						fallback={
							<PlanTextView
								plan={curPlan()}
								selectedId={selected()}
								peekedId={peeked()?.id ?? null}
								readOnly={isReadOnly()}
								allPaths={allPaths()}
								activePathIndex={activePathIndex()}
								onPathNodes={onPath()?.nodes ?? null}
								codeStateOf={codeStateOf}
								troubleOf={(id) => issues().get(id)}
								builderRequest={builder.pending()}
								onBuilderRequestTaken={builder.taken}
								onSelectNode={(id) => select(id)}
								onPeekNode={peekNode}
								onShowOnChart={showOnChart}
								onStepPath={stepActivePath}
								onClearPath={() => setActivePathIndex(null)}
								onHighlightPath={setActivePathIndex}
								onAddTestCase={(input) => {
									const p = plan();
									if (p) apply(addPlanTest(p, input));
								}}
								onUpdateTestCase={(id, patch) => {
									const p = plan();
									if (p) apply(updatePlanTest(p, id, patch));
								}}
								onRemoveTestCase={(id) => {
									const p = plan();
									if (p) apply(removePlanTest(p, id));
								}}
								onChooseTicket={chooseTicket}
								onFind={() => focusFinder?.()}
								onUndo={() => undo("undo")}
								onRedo={() => undo("redo")}
							/>
						}
					>
					<div
						class={[
							"plan-canvas",
							{
								linking: Boolean(linking()),
								wiring: Boolean(wireDrag()?.dragged),
								panning: panning() || Boolean(nodeDrag()?.moved),
								pathing: Boolean(onPath()),
								far: far(),
							},
						]}
						ref={bindCanvas}
						tabindex={0}
						role="application"
						aria-label="Plan chart. Hover any node or edge to add steps or drag connections; arrow keys navigate."
						aria-describedby={keysOpen() ? keysId : undefined}
						onKeyDown={onKey}
						onContextMenu={(e) => void canvasContextMenu(e)}
						onWheel={(e) => {
							e.preventDefault();
							// By as much as the wheel turned, and not at all for a movement sideways (wheelZoom): every
							// event used to zoom by a tenth, so a trackpad ran through the whole range at a touch.
							const factor = wheelZoom(e);
							if (factor === 1) return;
							const box = canvas.getBoundingClientRect();
							zoomBy(factor, { x: e.clientX - box.left, y: e.clientY - box.top });
						}}
						onMouseDown={(e) => {
							if (e.button !== 0) return;
							if (e.target instanceof Element && e.target.closest(".plan-edit, .plan-keys, .plan-float-bar, .plan-float-controls, .plan-port, .plan-seg-handle, .plan-group-header, .plan-doc-badge")) return;
							if (e.shiftKey) {
								startMarqueeDrag(e);
								return;
							}
							dragging = { x: e.clientX, y: e.clientY, moved: false };
							panned = 0;
						}}
						onMouseMove={(e) => {
							if (!dragging) return;
							if (e.buttons === 0) {
								dragging = null;
								setPanning(false);
								return;
							}
							const dx = e.clientX - dragging.x;
							const dy = e.clientY - dragging.y;
							if (Math.abs(dx) + Math.abs(dy) > 2) {
								dragging.moved = true;
								setPanning(true);
							}
							panned += Math.abs(dx) + Math.abs(dy);
							setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
							dragging = { ...dragging, x: e.clientX, y: e.clientY };
						}}
						onMouseUp={() => {
							dragging = null;
							setPanning(false);
						}}
						onMouseLeave={() => {
							dragging = null;
							setPanning(false);
						}}
						onDragOver={(e) => {
							if (isReadOnly()) return;
							const types = e.dataTransfer?.types;
							const file = types?.includes(DRAG_TYPE["explorer-row"]);
							if (!file && !types?.includes(PROCEDURE_DRAG) && !types?.includes(SHAPE_DRAG)) return;
							e.preventDefault();
							if (file && e.dataTransfer) e.dataTransfer.dropEffect = dragEffect("explorer-row", "chart") as DataTransfer["dropEffect"];
							const pt = clientToCanvas(e.clientX, e.clientY);
							const hitN = hitNodeAt(pt);
							if (hitN) {
								// A suggested node is not lit as a target; the drop on it is refused below.
								setDropNodeId(hitN.suggested ? null : hitN.id);
								setDropEdgeKey(null);
							} else {
								const hitE = hitEdgeAt(pt);
								setDropNodeId(null);
								setDropEdgeKey(hitE ? `${hitE.from}>${hitE.to}` : null);
							}
						}}
						onDragLeave={(e) => {
							if (!canvas.contains(e.relatedTarget as Node | null)) {
								setDropNodeId(null);
								setDropEdgeKey(null);
							}
						}}
						onDrop={(e) => {
							const file = e.dataTransfer?.getData(DRAG_TYPE["explorer-row"]) ?? "";
							const procName = e.dataTransfer?.getData(PROCEDURE_DRAG) || (CODE_FILE.test(file) ? codeName(file) : "");
							const shapeKind = e.dataTransfer?.getData(SHAPE_DRAG);
							const p = plan();
							const targetNode = dropNodeId();
							const targetEdge = dropEdgeKey();
							setDropNodeId(null);
							setDropEdgeKey(null);
							if (!p || (!procName && !shapeKind && !file)) return;
							e.preventDefault();
							const words = CODE_FILE.test(file) ? procName : shortProcedureName(procName);
							// A query in a file of its own is what somebody expects to be a data source. SSL cannot call it.
							if (!procName && !shapeKind) return notify(/\.sql$/i.test(file) ? `Only a script or a data source can be a step of a chart. A data source is a .ds file, also one written in SQL, and ${baseName(file)} is not.` : `Only a script or a data source can be a step of a chart, and ${baseName(file)} is neither.`);
							if (isReadOnly()) {
								notifyReadOnly();
								return refocus();
							}
							// The plan has no node to add after when the drop is on a suggested one: a step changed nothing and
							// took the selection away, a branch said that only a step can branch, a call was added on its own.
							if (hitNodeAt(clientToCanvas(e.clientX, e.clientY))?.suggested) {
								notify(SUGGESTED_ONLY);
								return refocus();
							}
							if (procName) {
								if (targetEdge) {
									const [from, to] = targetEdge.split(">");
									if (from && to) insertBetween(from, to, "call", words, procName);
								} else {
									applyEdit(addCall(p, procName, targetNode ?? selected() ?? undefined, words));
								}
								return refocus();
							}
							if (shapeKind === "branch") {
								addBranchFrom(targetNode ?? selected());
								return refocus();
							}
							if (shapeKind === "call") {
								void addCallAsk(targetNode ?? selected());
								return;
							}
							const kind: NodeKind = shapeKind === "decision" ? "decision" : shapeKind === "end" ? "end" : "step";
							if (targetEdge) {
								const [from, to] = targetEdge.split(">");
								if (from && to) insertBetween(from, to, kind);
							} else {
								addNextFrom(targetNode ?? selected(), kind);
							}
							refocus();
						}}
					>
						<svg
							class="graph-canvas"
							ref={(el) =>
								el.addEventListener(
									"click",
									(e) => {
										if (!far() || panned > 3 || linking()) return;
										const box = el.getBoundingClientRect();
										const v = view();
										if (comeIn({ x: (e.clientX - box.left - v.x) / v.scale, y: (e.clientY - box.top - v.y) / v.scale })) e.stopPropagation();
									},
									true,
								)
							}
							onClick={(e) => {
								if (panned > 4) return;
								if (e.target === e.currentTarget || (e.target instanceof Element && e.target.classList.contains("plan-grid-bg"))) {
									if (!linking()) {
										select(null);
										setEdge(null);
									}
									refocus();
								}
							}}
						>
							<defs>
								<pattern id={gridId} width={gridStep()} height={gridStep()} x={view().x} y={view().y} patternUnits="userSpaceOnUse">
									<circle class="plan-grid-dot" cx={1.5} cy={1.5} r={Math.max(0.85, Math.min(1.35, 1.15 * Math.sqrt(view().scale)))} />
								</pattern>
								<For each={["plain", "back", "near", "on"]}>
									{(kind) => (
										<marker
											id={arrowId(kind)}
											viewBox="0 0 10 10"
											refX="8.5"
											refY="5"
											markerWidth="9"
											markerHeight="9"
											markerUnits="userSpaceOnUse"
											orient="auto-start-reverse"
										>
											<path d="M0,1.2 L9.2,5 L0,8.8 L2.1,5 z" class={`arrow plan-${kind}`} />
										</marker>
									)}
								</For>
							</defs>

							{/* Interactive scaled dot-grid background. */}
							<Show when={view().scale >= 0.32}>
								<rect class="plan-grid-bg" width="100%" height="100%" fill={`url(#${gridId})`} />
							</Show>

							<g class="plan-probe" aria-hidden="true">
								<text class="plan-probe-node" ref={nodeProbe} />
								<text class="plan-probe-label" ref={labelProbe} />
								<text class="plan-group-name" ref={stageProbe} />
							</g>

							<Show when={layout()}>
								<g transform={`translate(${view().x},${view().y}) scale(${view().scale})`}>
									{/* Stage group container frames (rendered behind edges). */}
									<For each={groupIds()}>
										{(gid) => {
											const b = () => groupBoxById().get(gid);
											const col = () => regionColor(b()?.group ?? "");
											return (
												<Show when={b()}>
													{(box) => (
														<g class="g-region plan-group" onContextMenu={(e) => box().group !== undefined && void groupContextMenu(e, gid, box().group!)}>
															<rect
																class="plan-group-box"
																x={box().x}
																y={box().y}
																width={box().width}
																height={box().height}
																rx="12"
																style={{
																	stroke: `color-mix(in srgb, ${col()} 48%, transparent)`,
																	fill: `color-mix(in srgb, ${col()} 6.5%, transparent)`,
																}}
															/>
														</g>
													)}
												</Show>
											);
										}}
									</For>

									{/* Edges with hover '+' insert-on-wire port and right-click menu. */}
									<For each={edgeKeys()}>
										{(ek) => {
											const line = () => lineByKey().get(ek);
											const on = () => {
												const l = line();
												return Boolean(l && edge()?.from === l.from && edge()?.to === l.to);
											};
											const near = () => {
												const l = line();
												// While one way out is chosen, the step's others are not drawn as strong as it, though the pointer
												// that clicked the step is on it still.
												const [way, over] = [edge(), pointed()];
												const at = !way ? (over ?? selected()) : over === way.from || over === way.to ? null : over;
												return Boolean(l && at !== null && (l.from === at || l.to === at));
											};
											const isDrop = () => dropEdgeKey() === ek;
											const plus = createMemo(() => {
												const l = line();
												return l ? besideLine(l.points, l.mid, [...nodeBoxById().values()]) : { x: 0, y: 0, apart: true };
											});
											const activeDrag = () => {
												const l = line();
												const d = routeDrag();
												return l && d && d.from === l.from && d.to === l.to ? d : null;
											};
											const choose = (e: MouseEvent) => {
												const l = line();
												if (!l) return;
												e.stopPropagation();
												select(null);
												setEdge({ from: l.from, to: l.to });
												refocus();
											};
											return (
												<Show when={line()}>
													{(ln) => (
														<g
															class={[
																"plan-edge",
																{
																	on: on(),
																	near: near(),
																	back: Boolean(ln().back),
																	pending: Boolean(ln().pending),
																	removing: Boolean(ln().removing),
																	dragging: Boolean(activeDrag()),
																	"drop-target": isDrop(),
																	"on-path": Boolean(onPath()?.ways.has(ek)),
																},
															]}
															role="img"
															aria-label={plan() ? describeEdge(plan()!, ln()) : undefined}
															onContextMenu={(e) => void edgeContextMenu(e, ln())}
														>
															<path d={pathOf(ln().points)} class="plan-edge-hit" onClick={choose} />
															<path
																d={pathOf(ln().points)}
																class="g-edge"
																marker-end={`url(#${arrowId(on() || onPath()?.ways.has(ek) ? "on" : near() ? "near" : ln().back ? "back" : "plain")})`}
															/>
															{/* The '+' beside the arrow puts a step in it. */}
															<Show when={!far() && !isReadOnly() && !ln().pending && !ln().removing && !activeDrag()}>
																<g
																	class={["plan-port", { apart: plus().apart }]}
																	transform={`translate(${plus().x},${plus().y})`}
																	onMouseDown={(e) => e.stopPropagation()}
																	onClick={(e) => {
																		e.stopPropagation();
																		const l = line();
																		if (l && !(e.detail > 1)) insertBetween(l.from, l.to);
																	}}
																>
																	<title>Insert a step on this connection</title>
																	<circle class="plan-port-hit" r={PORT_HIT} />
																	<circle class="plan-port-bg" r={PORT_SEEN} />
																	<path class="plan-port-plus" d="M-4,0 L4,0 M0,-4 L0,4" />
																</g>
															</Show>
														</g>
													)}
												</Show>
											);
										}}
									</For>

									{/* Edge labels in their own layer above ALL lines so no sibling wire can paint over a label pill. */}
									<g class="plan-labels">
										<For each={labeledEdgeKeys()}>
											{(ek) => {
												const line = () => lineByKey().get(ek);
												const on = () => {
													const l = line();
													return Boolean(l && edge()?.from === l.from && edge()?.to === l.to);
												};
												const lowerLabel = () => (line()?.shown ?? "").trim().toLowerCase();
												const choose = (e: MouseEvent) => {
													const l = line();
													if (!l) return;
													e.stopPropagation();
													select(null);
													setEdge({ from: l.from, to: l.to });
													const p = plan();
													if (p && !isReadOnly() && !linking() && asksForWord(p, l)) return beginInlineEdit({ from: l.from, to: l.to });
													refocus();
												};
												return (
													<Show when={(() => { const l = line(); return l?.shown ? l : null; })()}>
														{(ln) => (
															<g
																class={[
																	"plan-label",
																	{
																		on: on(),
																		missing: Boolean(ln().missing),
																		yes: lowerLabel() === "yes" || lowerLabel() === "true",
																		no: lowerLabel() === "no" || lowerLabel() === "false",
																		"on-path": Boolean(onPath()?.ways.has(ek)),
																	},
																]}
																onMouseDown={(e) => e.stopPropagation()}
																onClick={choose}
																onDblClick={(e) => {
																	e.stopPropagation();
																	const l = line();
																	if (l) beginInlineEdit({ from: l.from, to: l.to });
																}}
																onContextMenu={(e) => void edgeContextMenu(e, ln())}
															>
																<rect x={ln().at.x - ln().labelWidth / 2} y={ln().at.y - 10.5} width={ln().labelWidth} height="21" rx="10.5" />
																<text x={ln().at.x} y={ln().at.y + 4} text-anchor="middle">
																	{ln().shown}
																</text>
															</g>
														)}
													</Show>
												);
											}}
										</For>
									</g>

									{/* Stage header pills rendered cleanly inside top padding, layered above edges so arrows never slice through titles. */}
									<For each={groupIds()}>
										{(gid) => {
											const b = () => groupBoxById().get(gid);
											const col = () => regionColor(b()?.group ?? "");
											const pill = () => stageName(b() ?? { id: gid, x: 0, y: 0, width: 0, height: 0, lines: [] });
											const pillW = () => pill().width;
											const pillY = () => pill().y;
											const pillCy = () => pillY() + 11;
											return (
												<Show when={(() => { const cur = b(); return cur && cur.group !== undefined ? cur : null; })()}>
													{(box) => (
														<g
															class={["plan-group-header", { dragging: nodeDrag()?.kind === "group" && nodeDrag()?.id === gid && Boolean(nodeDrag()?.moved) }]}
															onMouseDown={(e) => startGroupDrag(e, gid)}
															onContextMenu={(e) => box().group !== undefined && void groupContextMenu(e, gid, box().group!)}
															onDblClick={(e) => {
																e.stopPropagation();
																void renameStageAsk(gid);
															}}
														>
															<title>{`Stage "${box().group || "(unnamed)"}" (${box().memberCount ?? 0} steps). Drag to move stage; double-click to rename; click swatch to cycle colour.`}</title>
															<rect
																class="plan-group-pill"
																x={box().x + 10}
																y={pillY()}
																width={pillW()}
																height={22}
																rx={11}
																style={{ stroke: `color-mix(in srgb, ${col()} 52%, transparent)` }}
															/>
															<circle
																class="plan-group-swatch"
																cx={box().x + 22}
																cy={pillCy()}
																r={4.5}
																style={{ fill: col() }}
																onMouseDown={(e) => e.stopPropagation()}
																onClick={(e) => {
																	e.stopPropagation();
																	if (box().group !== undefined) cycleRegionColor(box().group!, e.shiftKey ? -1 : 1);
																}}
															/>
															<text class="plan-group-name" x={box().x + 32} y={pillCy() + 4}>
																{box().group || "(unnamed)"}
															</text>
															<Show when={box().memberCount !== undefined}>
																<text class="plan-group-count" x={box().x + 10 + pillW() - 10} y={pillCy() + 3.5} text-anchor="end">
																	{box().memberCount}
																</text>
															</Show>
														</g>
													)}
												</Show>
											);
										}}
									</For>

									{/* Node shapes with icons, notes badge, built mark, hover '+' quick-add & drag-wire ports. */}
									<For each={nodeIds()}>
										{(nid) => {
											const b = () => nodeBoxById().get(nid);
											const n = () => b()?.node;
											const cx = () => {
												const cur = b();
												return cur ? cur.x + cur.width / 2 : 0;
											};
											const cy = () => {
												const cur = b();
												return cur ? cur.y + cur.height / 2 : 0;
											};
											const textX = () => {
												const kind = n()?.kind;
												return kind === "start" || kind === "end" ? cx() + 6 : cx();
											};
											const hasBuilt = () => linksOf(nid).length > 0;
											const hasNotes = () => Boolean(textOf(n()?.notes).trim());
											const linkedDocs = () => (n() ? linkedDocsOfNode(n()!) : []);
											const docBadgePos = () => {
												const cur = b();
												const count = linkedDocs().length;
												if (!cur || !count) return { x: 0, y: 0, w: 0 };
												const w = 22 + (String(count).length - 1) * 5.5;
												if (n()?.kind === "decision") {
													return {
														x: cur.x + cur.width - cur.width / 4 - w / 2 - (trouble() ? 14 : 0),
														y: cur.y + cur.height / 4 - 8,
														w,
													};
												}
												return {
													x: cur.x + cur.width - w - (trouble() ? 16 : 6),
													y: cur.y - 7.5,
													w,
												};
											};
											const codeState = () => (n() ? codeIndicator(stateOf(n()!)) : "grey");
											const showCodeDot = () => {
												const kind = n()?.kind;
												if (!kind) return false;
												if (kind === "start" || kind === "end") return hasBuilt() || codeState() !== "grey";
												return true;
											};
											const builtPos = () => {
												const cur = b();
												if (!cur) return { x: 0, y: 0 };
												if (n()?.kind === "decision") {
													const rowY = cur.y + cur.height - 18;
													const dx = hasNotes() ? 10 : 0;
													return { x: cx() - dx - 3, y: rowY - 3 };
												}
												const inset = n()?.kind === "start" || n()?.kind === "end" ? 16 : 8;
												return { x: cur.x + inset, y: cur.y + cur.height - 11.5 };
											};
											const notePos = () => {
												const cur = b();
												if (!cur) return { x: 0, y: 0, anchor: "start" as const };
												if (n()?.kind === "decision") {
													const rowY = cur.y + cur.height - 18;
													const dx = showCodeDot() ? 10 : 0;
													return { x: cx() + dx, y: rowY + 4, anchor: "middle" as const };
												}
												const inset = n()?.kind === "start" || n()?.kind === "end" ? 22 : 17;
												return { x: cur.x + cur.width - inset, y: cur.y + cur.height - 6, anchor: "start" as const };
											};
											const trouble = () => issues().get(nid);
											const mark = () => (n() ? statusMark(stateOf(n()!)) : null);
											const isSel = () => selected() === nid || selectedIds().has(nid);
											const corner = () => {
												const cur = b();
												return cur && n()?.kind === "decision" ? { x: cur.width / 4, y: cur.height / 4 } : { x: 4, y: 4 };
											};
											const primaryPort = () => {
												const cur = b();
												if (!cur) return { x: 0, y: 0 };
												return direction() === "RIGHT" ? { x: cur.x + cur.width, y: cy() } : { x: cx(), y: cur.y + cur.height };
											};
											const branchPort = () => {
												const cur = b();
												if (!cur) return { x: 0, y: 0 };
												return direction() === "RIGHT" ? { x: cx(), y: cur.y + cur.height } : { x: cur.x + cur.width, y: cy() };
											};
											// More room to press than the plus that is seen, but outward only: it reached into the lower
											// third of the step's words, and a double click there, meant for them, added steps.
											const portHit = (kind: "primary" | "branch") => {
												const out = PORT_HIT - PORT_SEEN;
												return (kind === "primary") === (direction() === "RIGHT") ? { r: PORT_HIT, cx: out, cy: 0 } : { r: PORT_HIT, cx: 0, cy: out };
											};
											const canBranch = () => n()?.kind === "step" || n()?.kind === "call" || n()?.kind === "decision";
											const visualKind = () => (n()?.kind === "call" ? "step" : (n()?.kind ?? "step"));
											const shapeRx = () => {
												const cur = b();
												const kind = n()?.kind;
												return cur && (kind === "start" || kind === "end") ? Math.min(cur.height / 2, 26) : 8;
											};
											return (
												<Show when={(() => { const cur = b(); const node = cur?.node; return cur && node ? { box: cur, node } : null; })()}>
													{(entry) => {
														const box = () => entry().box;
														const node = () => entry().node;
														return (
															<g
																class={[
																	`plan-node ${visualKind()} unit-${unitStatuses().get(nid) ?? "none"}`,
																	{
																		"on-path": Boolean(onPath()?.nodes.has(nid)),
																		selected: isSel(),
																		peeked: peeked()?.id === nid && !isSel(),
																		dragging:
																			nodeDrag()?.kind === "node" &&
																			Boolean(nodeDrag()?.moved) &&
																			(nodeDrag()?.id === nid || Boolean(nodeDrag()?.multiIds?.includes(nid))),
																		origin: linking() === nid || wireDrag()?.fromId === nid,
																		"drop-target": dropNodeId() === nid || litOffer() === nid,
																		trouble: Boolean(trouble()),
																		pending: Boolean(node().pending),
																		changed: changedOnly().has(nid),
																		gone: gone().has(nid),
																	},
																]}
																role="img"
																aria-label={describeNode(node(), stateOf(node()))}
																onMouseDown={(e) => startNodeDrag(e, node())}
																onMouseEnter={() => setPointed(nid)}
																onMouseLeave={() => setPointed(null)}
																onClick={(e) => {
																	e.stopPropagation();
																	const curNode = n();
																	if (!curNode || performance.now() - justDraggedNodeAt < 120) return;
																	// A suggested node does nothing when clicked. Clicked as the end of a connection, it says why not.
																	if (curNode.pending) return void (linking() && notify(SUGGESTED_ONLY));
																	if (e.ctrlKey || e.metaKey) openCode(nid);
																	else clickNode(nid, e.shiftKey);
																}}
																onDblClick={(e) => (e.stopPropagation(), !n()?.pending && beginInlineEdit({ node: nid }))}
																onContextMenu={(e) => !node().pending && void nodeContextMenu(e, node())}
															>
																<title>
																	{[
																		node().text,
																		textOf(node().notes).trim(),
																		linkedDocs().length ? `Linked docs: ${linkedDocs().map((d) => d.label).join(", ")}` : "",
																		showCodeDot() ? `Code status: ${CODE_INDICATOR_WORDS[codeState()].label} — ${CODE_INDICATOR_WORDS[codeState()].detail}` : "",
																		mark() ? MARK_WORDS[mark()!] : "",
																		changedOnly().has(nid) && mark() !== "changed" ? MARK_WORDS.changed : "",
																		...(trouble() ?? []),
																		linksOf(nid).length > 0 || textOf(node().ref).trim() ? `Code linked — expand Implementation in Palette or ${isMacPlatform() ? "Cmd" : "Ctrl"}+click to inspect.` : "",
																	]
																		.filter(Boolean)
																		.join("\n")}
																</title>
																{/* Soft selection halo */}
																<Show when={isSel()}>
																	<Show
																		when={node().kind === "decision"}
																		fallback={<rect class="node-halo" x={box().x - 1} y={box().y - 1} width={box().width + 2} height={box().height + 2} rx={shapeRx() + 1} />}
																	>
																		<polygon class="node-halo" points={`${cx()},${box().y - 2} ${box().x + box().width + 2},${cy()} ${cx()},${box().y + box().height + 2} ${box().x - 2},${cy()}`} />
																	</Show>
																</Show>
																{/* Non-intrusive peek spotlight halo (keeps current selection locked) */}
																<Show when={peeked()?.id === nid && !isSel()}>
																	<Show
																		when={node().kind === "decision"}
																		fallback={<rect class="node-peek-halo" x={box().x - 4} y={box().y - 4} width={box().width + 8} height={box().height + 8} rx={shapeRx() + 3} />}
																	>
																		<polygon class="node-peek-halo" points={`${cx()},${box().y - 5} ${box().x + box().width + 5},${cy()} ${cx()},${box().y + box().height + 5} ${box().x - 5},${cy()}`} />
																	</Show>
																</Show>
																{/* Main shape */}
																<Show
																	when={node().kind === "decision"}
																	fallback={<rect class="node-shape" x={box().x} y={box().y} width={box().width} height={box().height} rx={shapeRx()} />}
																>
																	<polygon class="node-shape" points={`${cx()},${box().y} ${box().x + box().width},${cy()} ${cx()},${box().y + box().height} ${box().x},${cy()}`} />
																</Show>
																{/* Start/End subtle left kind icon (clear of shifted text) */}
																<Show when={node().kind === "start" || node().kind === "end"}>
																	<text class="node-kind-icon" x={box().x + 12} y={cy() + 4.5}>
																		{node().kind === "start" ? ICON.play : ICON["pass-filled"]}
																	</text>
																</Show>
																{/* Node label lines */}
																<For each={box().lines}>
																	{(words, i) => (
																		<text class="node-text" x={textX()} y={cy() + (i() - (box().lines.length - 1) / 2) * LINE + 4} text-anchor="middle">
																			{words}
																		</text>
																	)}
																</For>
																{/* Five-state code indicator dot (stoplight + grey + blue, consistent across steps and decisions) */}
																<Show when={showCodeDot()}>
																	<rect
																		class={`plan-code-dot ${codeState()}${hasBuilt() ? " plan-built" : ""}`}
																		x={builtPos().x}
																		y={builtPos().y}
																		width="6"
																		height="6"
																		rx="2"
																	/>
																</Show>
																{/* Notes indicator icon when node carries analyst notes (consistent across steps and decisions) */}
																<Show when={hasNotes()}>
																	<text class="node-note-icon" x={notePos().x} y={notePos().y} text-anchor={notePos().anchor}>
																		{ICON.note}
																	</text>
																</Show>
																{/* Linked workspace documents badge pill */}
																<Show when={!far() && linkedDocs().length > 0}>
																	<g
																		class="plan-doc-badge"
																		style={{ cursor: "pointer" }}
																		onMouseDown={(e) => e.stopPropagation()}
																		onClick={(e) => void openLinkedDocsMenu(e, node())}
																	>
																		<title>{`Linked docs (${linkedDocs().length}): ${linkedDocs().map((d) => d.label).join(", ")}. Click to open.`}</title>
																		<rect
																			x={docBadgePos().x}
																			y={docBadgePos().y}
																			width={docBadgePos().w}
																			height="15"
																			rx="7.5"
																			style={{
																				fill: "var(--side-bg)",
																				stroke: "color-mix(in srgb, var(--accent) 55%, var(--border))",
																				"stroke-width": "1",
																			}}
																		/>
																		<text
																			x={docBadgePos().x + 5.5}
																			y={docBadgePos().y + 10.8}
																			style={{ font: "normal 9.5px/1 codicon", fill: "var(--accent)", "pointer-events": "none" }}
																		>
																			{ICON.file}
																		</text>
																		<text
																			x={docBadgePos().x + docBadgePos().w - 5}
																			y={docBadgePos().y + 10.8}
																			text-anchor="end"
																			style={{ font: "600 9.5px var(--ui-font)", fill: "var(--accent)", "pointer-events": "none" }}
																		>
																			{linkedDocs().length}
																		</text>
																	</g>
																</Show>
																{/* Build / drift status badge */}
																<Show when={mark()} keyed>
																	{(kind) => (
																		<g class={`plan-mark ${kind}`} transform={`translate(${box().x + corner().x},${box().y + corner().y})`}>
																			<circle r="7.5" />
																			<path d={MARK_PATHS[kind]} />
																		</g>
																	)}
																</Show>
																{/* Finding warning dot */}
																<Show when={trouble()}>
																	<circle class="plan-dot" cx={box().x + box().width - corner().x} cy={box().y + corner().y} r="5" />
																</Show>

																{/* Hover '+' Quick-Add & Wire-Drag Ports */}
																<Show when={!far() && !isReadOnly() && !node().pending && node().kind !== "end"}>
																	<g
																		class="plan-port"
																		transform={`translate(${primaryPort().x},${primaryPort().y})`}
																		onMouseDown={(e) => startPortDrag(e, nid, primaryPort(), "primary")}
																		onClick={(e) => e.stopPropagation()}
																		onDblClick={(e) => e.stopPropagation()}
																	>
																		<title>Click to add the next step; drag to another node to connect</title>
																		<circle class="plan-port-hit" {...portHit("primary")} />
																		<circle class="plan-port-bg" r={PORT_SEEN} />
																		<path class="plan-port-plus" d="M-4,0 L4,0 M0,-4 L0,4" />
																	</g>
																</Show>
																<Show when={!far() && !isReadOnly() && !node().pending && canBranch()}>
																	<g
																		class="plan-port"
																		transform={`translate(${branchPort().x},${branchPort().y})`}
																		onMouseDown={(e) => startPortDrag(e, nid, branchPort(), "branch")}
																		onClick={(e) => e.stopPropagation()}
																		onDblClick={(e) => e.stopPropagation()}
																	>
																		<title>Click to add a branch; drag to another node to connect</title>
																		<circle class="plan-port-hit" {...portHit("branch")} />
																		<circle class="plan-port-bg" r={PORT_SEEN} />
																		<path class="plan-port-plus" d="M-4,0 L4,0 M0,-4 L0,4" />
																	</g>
																</Show>
															</g>
														);
													}}
												</Show>
											);
										}}
									</For>

									{/* Magnetic center alignment guides shown while dragging a node */}
									<Show when={(() => { const d = nodeDrag(); return d?.moved && (d.guideX !== undefined || d.guideY !== undefined) ? d : null; })()}>
										{(d) => (
											<g class="plan-snap-guides" aria-hidden="true">
												<Show when={d().guideX !== undefined ? { v: d().guideX! } : null}>
													{(gx) => <line class="plan-snap-guide" x1={gx().v} y1={-400} x2={gx().v} y2={(layout()?.height ?? 2000) + 400} />}
												</Show>
												<Show when={d().guideY !== undefined ? { v: d().guideY! } : null}>
													{(gy) => <line class="plan-snap-guide" x1={-400} y1={gy().v} x2={(layout()?.width ?? 2000) + 400} y2={gy().v} />}
												</Show>
											</g>
										)}
									</Show>

									{/* Live Shift+Drag marquee box selection */}
									<Show when={marquee()}>
										{(m) => (
											<rect
												class="plan-marquee"
												x={Math.min(m().start.x, m().cur.x)}
												y={Math.min(m().start.y, m().cur.y)}
												width={Math.abs(m().cur.x - m().start.x)}
												height={Math.abs(m().cur.y - m().start.y)}
												rx="4"
												style={{
													fill: "color-mix(in srgb, var(--accent) 12%, transparent)",
													stroke: "var(--accent)",
													"stroke-width": `${1.5 / (view().scale || 1)}`,
													"stroke-dasharray": `${5 / (view().scale || 1)} ${3 / (view().scale || 1)}`,
													"pointer-events": "none",
												}}
											/>
										)}
									</Show>

									{/* Live rubber-band connector wire while dragging from any port */}
									<Show when={(() => { const w = wireDrag(); return w?.dragged ? w : null; })()}>
										{(w) => (
											<path
												class="plan-wire-preview"
												d={bezierWire(w().startCanvas, w().curCanvas, direction())}
												marker-end={`url(#${arrowId("on")})`}
											/>
										)}
									</Show>

									{/* Draggable orthogonal segment handles for the selected edge, layered above all wires and nodes so shared rails never occlude handles. */}
									<Show when={!far() && !isReadOnly() && edge()}>
										{(() => {
											const activeLine = () => {
												const e = edge();
												return e ? layout()?.lines.find((x) => x.from === e.from && x.to === e.to && !x.pending && !x.removing) : undefined;
											};
											const activeHandles = () => {
												const line = activeLine();
												if (!line) return [];
												const d = routeDrag();
												const draggingThis = d && d.from === line.from && d.to === line.to ? d : null;
												const r = draggingThis ? { ...(line.route ?? {}), [draggingThis.key]: draggingThis.curDelta } : line.route;
												return edgeHandles(line.basePoints, line.points, r, line.shown ? [line.at, line.mid] : [line.mid], line.shown ? line.at : undefined).map((h) => ({ line, h, active: draggingThis?.key === h.key }));
											};
											return (
												<g class="plan-edge-handles">
													<For each={activeHandles()} keyed={(item) => item.h.key}>
														{(item) => (
															<g
																class={[`plan-seg-handle ${item().h.axis}`, { active: item().active }]}
																transform={`translate(${item().h.x},${item().h.y})`}
																onMouseDown={(e) => startRouteDrag(e, item().line, item().h)}
																onClick={(e) => e.stopPropagation()}
																onDblClick={(e) => {
																	e.stopPropagation();
																	resetEdgeRoute({ from: item().line.from, to: item().line.to }, item().h.key);
																}}
															>
																<title>{item().h.axis === "h" ? "Drag up or down to move this wire segment (double-click to reset)" : "Drag left or right to move this wire segment (double-click to reset)"}</title>
																<circle class="plan-seg-hit" r="14" />
																<Show
																	when={item().h.axis === "h"}
																	fallback={
																		<>
																			<rect class="plan-seg-pill" x="-4.5" y="-11" width="9" height="22" rx="4.5" />
																			<line class="plan-seg-grip" x1="-1.5" y1="-5" x2="-1.5" y2="5" />
																			<line class="plan-seg-grip" x1="1.5" y1="-5" x2="1.5" y2="5" />
																		</>
																	}
																>
																	<rect class="plan-seg-pill" x="-11" y="-4.5" width="22" height="9" rx="4.5" />
																	<line class="plan-seg-grip" x1="-5" y1="-1.5" x2="5" y2="-1.5" />
																	<line class="plan-seg-grip" x1="-5" y1="1.5" x2="5" y2="1.5" />
																</Show>
															</g>
														)}
													</For>
												</g>
											);
										})()}
									</Show>

									{/* Zoomed-out overview stage labels */}
									<Show when={far()}>
										<g class="g-far" aria-hidden="true">
											<For each={farNames()}>
												{(name) => (
													<text
														x={name.x + name.width / 2}
														y={name.y + name.size * 0.95}
														text-anchor="middle"
														style={{ "font-size": `${name.size}px`, "stroke-width": `${name.size * 0.28}px` }}
													>
														{name.item}
													</text>
												)}
											</For>
											<For each={farWords()}>
												{(said) => (
													<text class={said.of} x={said.x} y={said.y} text-anchor={said.at ?? "middle"} style={{ "font-size": `${said.size}px`, "stroke-width": `${said.of === "way" ? said.size * 0.4 : 0}px` }}>
														<For each={said.lines}>
															{(line, i) => (
																<tspan x={said.x} y={said.y + (i() - (said.lines.length - 1) / 2) * said.size * 1.2 + said.size * 0.35}>
																	{line}
																</tspan>
															)}
														</For>
													</text>
												)}
											</For>
										</g>
									</Show>
								</g>
							</Show>
						</svg>

						{/* Floating contextual action toolbar above the selected node, multi-selection, or edge. */}
						<Show when={floatBarPos()}>
							{(bar) => {
								const multiBar = () => {
									const b = bar();
									return b.kind === "multi" ? b : null;
								};
								const nodeBar = () => {
									const b = bar();
									return b.kind === "node" ? b : null;
								};
								const edgeBar = () => {
									const b = bar();
									return b.kind === "edge" ? b : null;
								};
								return (
									<div
										class="plan-float-bar"
										style={{ left: `${bar().left}px`, top: `${bar().top}px` }}
										onMouseDown={(e) => e.stopPropagation()}
										onClick={(e) => e.stopPropagation()}
									>
										<Show when={multiBar()}>
											{(mb) => (
												<>
													<For each={MULTI_ALIGN_BUTTONS.filter((btn) => mb().count >= btn.min)} keyed={(btn) => btn.action}>
														{(btn) => (
															<button type="button" disabled={isReadOnly()} title={btn().title} aria-label={btn().label} onClick={() => (runAlign(btn().action), refocus())}>
																<span>{compact() || tight() ? btn().short : btn().full}</span>
															</button>
														)}
													</For>
													<span class="plan-float-sep" />
													<button type="button" title="Zoom to Selection (Shift+2)" onClick={() => (zoomToSelection(), refocus())}>
														<Icon name="zoom-in" />
													</button>
													<button type="button" title={`Copy selected steps (${displayKeyForPlatform("ctrl+c", isMacPlatform())})`} onClick={() => (copySelection(), refocus())}>
														<Icon name="copy" />
													</button>
													<button type="button" class="danger" disabled={isReadOnly()} title={`Delete ${mb().count} selected steps (Del)`} onClick={() => (remove(), refocus())}>
														<Icon name="trash" />
													</button>
												</>
											)}
										</Show>
										<Show when={nodeBar()}>
											{(nb) => {
												const node = () => nb().node;
												const canBranch = () => node().kind === "step" || node().kind === "call" || node().kind === "decision";
												const canDup = () => node().kind !== "start" && node().kind !== "end";
												const hasCode = () => linksOf(node().id).length > 0 || Boolean(textOf(node().ref).trim());
												return (
													<>
														<Show when={node().kind !== "end"}>
															<button type="button" disabled={isReadOnly()} title="Add next step (Enter)" onClick={() => { const n = node(); addNextFrom(n.id, "step"), refocus(); }}>
																<Icon name="add" />
																<span>Step</span>
															</button>
														</Show>
														<Show when={canBranch()}>
															<button type="button" disabled={isReadOnly()} title="Add branch (B)" onClick={() => { const n = node(); addBranchFrom(n.id), refocus(); }}>
																<Icon name="git-branch" />
																<span>Branch</span>
															</button>
															<button
																type="button"
																disabled={isReadOnly()}
																class={{ on: node().kind === "decision" }}
																aria-label={node().kind === "decision" ? "Convert to Step" : "Convert to Decision"}
																title="Toggle Step / Decision (D)"
																onClick={() => { const n = node(); toggleDecision(n.id), refocus(); }}
															>
																<Icon name={node().kind === "decision" ? "symbol-field" : "question"} />
																<span>{node().kind === "decision" ? "To Step" : "Decision"}</span>
															</button>
														</Show>
														<Show when={nb().to}>
															{(to) => (
																<button
																	type="button"
																	class="plan-lead-on"
																	aria-label={`Lead on to “${textOf(to().text)}”`}
																	title={`Lead on to “${textOf(to().text)}”, where the paths meet again (C, Enter)`}
																	onMouseEnter={() => setPointedOffer(to().id)}
																	onMouseLeave={() => setPointedOffer(null)}
																	onFocus={() => setPointedOffer(to().id)}
																	onBlur={() => setPointedOffer(null)}
																	onClick={() => { const [from, next] = [node().id, to().id]; setPointedOffer(null), leadOn(from, next), refocus(); }}
																>
																	<Icon name="arrow-right" />
																	<span>{shortPhrase(textOf(to().text), 18)}</span>
																</button>
															)}
														</Show>
														<Show when={node().kind !== "end"}>
															<button type="button" disabled={isReadOnly()} title="Connect to another node (C)" onClick={() => { const n = node(); beginLink(n.id), refocus(); }}>
																<Icon name="symbol-event" />
															</button>
														</Show>
														<Show when={canDup()}>
															<button type="button" disabled={isReadOnly()} title="Duplicate step" onClick={() => { const n = node(); duplicateById(n.id), refocus(); }}>
																<Icon name="layers" />
															</button>
														</Show>
														<Show when={safeOffset(node().offset, direction()).x !== 0 || safeOffset(node().offset, direction()).y !== 0}>
															<button type="button" disabled={isReadOnly()} title="Reset node position (R)" onClick={() => { const n = node(); resetNodePos(n.id), refocus(); }}>
																<Icon name="discard" />
																<span>Reset</span>
															</button>
														</Show>
														<Show when={hasCode()}>
															<button type="button" title="Inspect linked code (G)" onClick={() => openCode(node().id)}>
																<Icon name="go-to-file" />
															</button>
														</Show>
														<span class="plan-float-sep" />
														<button type="button" class="danger" disabled={isReadOnly()} title="Delete step (Del)" onClick={() => (remove(), refocus())}>
															<Icon name="trash" />
														</button>
													</>
												);
											}}
										</Show>
										<Show when={edgeBar()}>
											{(ebAcc) => (
												<>
													<button type="button" disabled={isReadOnly()} title="Edit connection label (F2)" onClick={() => { const eb = ebAcc(); beginInlineEdit({ from: eb.edge.from, to: eb.edge.to }); }}>
														<Icon name="note" />
														<span>Label</span>
													</button>
													<button type="button" disabled={isReadOnly()} title="Insert a step on this wire" onClick={() => { const eb = ebAcc(); insertBetween(eb.edge.from, eb.edge.to); }}>
														<Icon name="add" />
														<span>Insert step</span>
													</button>
													<button type="button" disabled={isReadOnly()} title="Reverse connection direction" onClick={() => { const eb = ebAcc(); reverseSelectedEdge({ from: eb.edge.from, to: eb.edge.to }), refocus(); }}>
														<Icon name="refresh" />
													</button>
													<Show when={ebAcc().edge.route && Object.keys(ebAcc().edge.route!).length > 0}>
														<button type="button" disabled={isReadOnly()} title={`Reset manual wire route${plan() && asksForWord(plan()!, ebAcc().edge) ? "" : " (R)"}`} onClick={() => { const eb = ebAcc(); resetEdgeRoute({ from: eb.edge.from, to: eb.edge.to }), refocus(); }}>
															<Icon name="discard" />
															<span>Reset</span>
														</button>
													</Show>
													<span class="plan-float-sep" />
													<button type="button" class="danger" disabled={isReadOnly()} title="Delete connection (Del)" onClick={() => (remove(), refocus())}>
														<Icon name="trash" />
													</button>
												</>
											)}
										</Show>
									</div>
								);
							}}
						</Show>

						{/* Floating bottom-left zoom, fit, and keyboard shortcuts pill. */}
						<div ref={(el) => (controls = el)} class="plan-float-controls" role="group" aria-label="Canvas controls" onMouseDown={(e) => e.stopPropagation()}>
							<button type="button" title="Zoom out (−)" aria-label="Zoom out" onClick={(e) => (zoomBy(1 / 1.2), after(e))}>
								<Icon name="remove" />
							</button>
							<button
								type="button"
								title="Reset zoom to 100%"
								aria-label={`Zoom ${Math.round(view().scale * 100)}%. Reset to 100%`}
								onClick={(e) => (zoomBy(1 / view().scale), after(e))}
							>
								{Math.round(view().scale * 100)}%
							</button>
							<button type="button" title="Zoom in (+)" aria-label="Zoom in" onClick={(e) => (zoomBy(1.2), after(e))}>
								<Icon name="add" />
							</button>
							<span class="plan-float-sep" />
							<button type="button" title="Fit legible chart; click again for full overview (0)" onClick={(e) => (fitOrWhole(), after(e))}>
								Fit
							</button>
							<button
								type="button"
								class={{ on: keysOpen() }}
								aria-pressed={keysOpen() ? "true" : "false"}
								title="Keyboard shortcuts & shape legend (?)"
								aria-label="Keyboard shortcuts and legend"
								onClick={(e) => (setKeysOpen((open) => !open), after(e))}
							>
								<Icon name="info" />
							</button>
						</div>

						<Show when={layout()}>
							<Minimap
								content={layout() ?? { width: 0, height: 0 }}
								boxes={(layout()?.boxes ?? []).map(
									(b): MapBox => ({
										x: b.x,
										y: b.y,
										width: b.width,
										height: b.height,
										kind: isGroupBox(b) ? "frame" : b.node?.id === selected() ? "mark" : "node",
									}),
								)}
								view={view()}
								host={() => canvas}
								onMove={setView}
							/>
						</Show>

						<Show when={editing()} keyed>
							{(target) => {
								const initial = untrack(editValue);
								const box = createMemo(() => editBox());
								const hasBox = createMemo(() => Boolean(box()));
								let inputEl: HTMLInputElement | undefined;
								let settled = false;
								// A step is found again by its number, so an edit of the agent's elsewhere in the chart leaves the box open.
								const typed = typedBox(holdsPendingEdit, { of: () => untrack(() => props.path) });
								onCleanup(typed.release);
								const take = (value: string, back?: boolean) => {
									settled = true;
									typed.done();
									commitEdit(value, initial, back);
								};
								// The agent, or an undo, has taken the step away. The rest of a word that is being typed is no key of the chart's.
								createEffect(
									() => {
										const p = plan();
										return !p || stands(p, target);
									},
									(there) => void (there || queueMicrotask(() => settled || take(inputEl?.value ?? initial, false))),
								);
								const letter = "typed" in target ? target.typed : undefined;
								// It has the keyboard before the chart is drawn anew with its step: what is typed at once is in it.
								const takeKeyboard = () => {
									if (!inputEl?.isConnected || document.activeElement === inputEl) return;
									inputEl.focus({ preventScroll: !untrack(hasBox) });
									if (letter === undefined) inputEl.select();
									else inputEl.setSelectionRange(letter.length, letter.length);
								};
								createEffect(
									() => hasBox(),
									() => void queueMicrotask(takeKeyboard),
								);
								return (
									<input
										class="plan-edit"
										aria-label={"node" in target ? "The node's words" : "The label of this way out"}
										defaultValue={initial}
										style={
											box()
												? { left: `${box()!.left}px`, top: `${box()!.top}px`, width: `${box()!.width}px` }
												: { left: "0px", top: "0px", width: "120px", opacity: "0", "pointer-events": "none" }
										}
										ref={(el) => {
											inputEl = el;
											typed.show(el, initial, take);
											if (letter !== undefined) el.value = letter;
										}}
										onMouseDown={(e) => e.stopPropagation()}
										onClick={(e) => e.stopPropagation()}
										onKeyDown={(e) => {
											e.stopPropagation();
											if (e.isComposing || e.keyCode === 229) return;
											if (e.key === "Enter") {
												take(e.currentTarget.value);
												if ("node" in target && target.then) beginInlineEdit(target.then);
											}
											if (e.key === "Escape") {
												settled = true;
												typed.done();
												setEditing(null);
												refocus();
											}
										}}
										onBlur={(e) => {
											if (!settled && editing() === target) take(e.currentTarget.value, false);
										}}
									/>
								);
							}}
						</Show>

						<Show when={!linking() && activePathInfo()}>
							{(info) => (
								<div class="plan-path-bar" role="status" aria-label="Highlighted test journey">
									<Icon name="beaker" class="plan-path-bar-icon" />
									<span class="plan-path-bar-num">
										Journey #{info().index + 1} of {info().total}
									</span>
									<span class="plan-path-bar-summary" title={info().summary}>
										{info().summary}
									</span>
									<span class="plan-float-sep" aria-hidden="true" />
									<button type="button" title="Previous test path" aria-label="Previous test path" onClick={() => stepActivePath(-1)}>
										<Icon name="chevron-left" />
									</button>
									<button type="button" title="Next test path" aria-label="Next test path" onClick={() => stepActivePath(1)}>
										<Icon name="chevron-right" />
									</button>
									<button type="button" title="Clear test path highlight" aria-label="Clear test path highlight" onClick={() => setActivePathIndex(null)}>
										<Icon name="close" />
									</button>
								</div>
							)}
						</Show>

						<Show when={keysOpen()}>
							<div class="plan-keys" id={keysId} role="group" aria-label="The chart's keys">
								<dl>
									<For each={planKeysForPlatform()}>
										{([keys, what]) => (
											<>
												<dt>{keys}</dt>
												<dd>{what}</dd>
											</>
										)}
									</For>
								</dl>
								<p class="hint">Hover any node or wire for quick '+' add and drag-to-connect ports; plan details and Assistant live in Palette.</p>
								<h4>Shapes and lines</h4>
								<ul class="plan-shapes">
									<li>
										<svg viewBox="0 0 34 18" aria-hidden="true">
											<g class="plan-node start">
												<rect class="node-shape" x="1" y="2" width="32" height="14" rx="7" />
											</g>
										</svg>
										Where it starts, and where it ends
									</li>
									<li>
										<svg viewBox="0 0 34 18" aria-hidden="true">
											<g class="plan-node step">
												<rect class="node-shape" x="1" y="2" width="32" height="14" rx="4" />
											</g>
										</svg>
										A process step
									</li>
									<li>
										<svg viewBox="0 0 34 18" aria-hidden="true">
											<g class="plan-node decision">
												<polygon class="node-shape" points="17,1 33,9 17,17 1,9" />
											</g>
										</svg>
										A decision: each way out has a label
									</li>
									<li>
										<svg viewBox="0 0 34 18" aria-hidden="true">
											<g class="plan-edge back">
												<path class="g-edge" d="M2,9 L32,9" />
											</g>
										</svg>
										A loop returning to an earlier step
									</li>
									<li>
										<svg viewBox="0 0 34 18" aria-hidden="true">
											<rect class="plan-code-dot grey" x="2" y="6" width="5.5" height="5.5" rx="1.8" />
											<rect class="plan-code-dot blue" x="8.5" y="6" width="5.5" height="5.5" rx="1.8" />
											<rect class="plan-code-dot green" x="15" y="6" width="5.5" height="5.5" rx="1.8" />
											<rect class="plan-code-dot yellow" x="21.5" y="6" width="5.5" height="5.5" rx="1.8" />
											<rect class="plan-code-dot red" x="28" y="6" width="5.5" height="5.5" rx="1.8" />
										</svg>
										Code status: grey not built, blue building, green built, yellow changed, red error
									</li>
								</ul>
							</div>
						</Show>
					</div>
					</Show>
				</div>
				<p class="plan-live" role="status" aria-live="polite">
					{announcement()}
				</p>
				</>
				)}
			</Show>
		</div>
	);
}
