// Side panels and where they dock. Each panel has a home side; the user can
// move any of them to the other side, and the choice is saved with the
// workspace's layout.
import { createSignal, snapshot } from "solid-js";
import { hasOutline } from "../../shared/outline";
import { recall, remember } from "../graph/canvas";
import { ICON } from "../icons";
import { keyboardIsGreyed } from "../keyboardHome";
import { dockedView } from "../layout";
import { isPlanPath } from "../plan/model";
import { activeDoc, activePath, focusEditor, onWorkspaceFullReset, planMode, setState, state, workspaceKey, type PanelId } from "../state";
import { formatOutlineActive, observeOutlineState, outlineKey, parseOutlineActive, planPaletteKey, type OutlineMemory, type SideSnapshot } from "./outlineState";

/** True when the active editor tab is a Plan file shown as its visual chart. */
export const isPlanChartActive = (): boolean => {
	if (state.centerView !== "editors") return false;
	const path = activePath();
	if (!path || !isPlanPath(path) || planMode(path) === "source") return false;
	const doc = activeDoc();
	return Boolean(doc && !doc.binary);
};

/**
 * Whether the palette comes by itself for the chart in front. Not for one that is only looked at, as after one click
 * in a list: the palette took the place of the list that was clicked in, the Explorer's files or what a search found.
 */
export const paletteOpensHere = (): boolean => {
	const group = state.groups[state.activeGroup];
	return isPlanChartActive() && !(group?.active && group.preview === group.active);
};

/**
 * Whether the palette stays away though a chart came to the front. It does where Source control is shown: the chart was
 * opened from its list, or a conflict in it was settled and it is a chart again, and what comes next is the commit.
 */
export const paletteWaits = (open: boolean, view: PanelId): boolean => open && view === "git";

/** Whether somebody turned a panel away: its side was open with it, and is not now. To go from another panel to a third says nothing of it. */
export const panelTurnedAway = (id: PanelId, before: readonly [open: boolean, view: PanelId] | undefined, now: readonly [open: boolean, view: PanelId]): boolean => Boolean(before?.[0] && before[1] === id) && !(now[0] && now[1] === id);

export type Side = "left" | "right";
export const PANELS: { id: PanelId; icon: string; title: string; home: Side; when?: () => boolean; needs?: string }[] = [
	// Every icon is a named Codicon from ICON (checked against Monaco's codiconsLibrary.js).
	{ id: "explorer", icon: ICON.files, title: "Explorer", home: "left" },
	{ id: "docs", icon: ICON.library, title: "Docs: README, AGENTS and the project's documents", home: "left" },
	{
		id: "objects",
		icon: ICON["list-tree"],
		title: "Document outline: headings, regions and procedures of the open file",
		home: "right",
		needs: "open a script or a document first",
		when: () => {
			void state.kindVersion;
			if (state.centerView !== "editors") return false;
			const path = activePath();
			if (!path || isPlanPath(path)) return false;
			const doc = activeDoc();
			if (!doc || doc.binary) return false;
			return doc.model.getLanguageId() === "ssl" || hasOutline(doc.model.getLanguageId());
		},
	},
	{
		id: "palette",
		icon: ICON["symbol-color"],
		title: "Palette: templates, callouts, plan shapes, or call graph controls",
		home: "left",
		needs: "open a script, a document, a plan or the call graph first",
		when: () => {
			void state.kindVersion;
			if (state.centerView === "graph") return true;
			if (state.centerView !== "editors") return false;
			const path = activePath();
			if (!path) return false;
			const doc = activeDoc();
			if (!doc || doc.binary) return false;
			const lang = doc.model.getLanguageId();
			return (isPlanPath(path) && planMode(path) !== "source") || lang === "ssl" || lang === "markdown";
		},
	},
	{ id: "reference", icon: ICON.book, title: "Reference: built-in functions, classes and keywords", home: "left" },
	{ id: "search", icon: ICON.search, title: "Search", home: "left" },
	{ id: "git", icon: ICON["source-control"], title: "Source control: what has changed, and the next commit", home: "left" },
	{ id: "debug", icon: ICON["debug-alt"], title: "Run and Debug: scripts, data sources, breakpoints and variables", home: "left" },
	{ id: "history", icon: ICON.history, title: "History: local snapshots and Git commits", home: "left" },
	{ id: "agent", icon: ICON.sparkle, title: "Agent", home: "right" },
	{ id: "health", icon: ICON.pulse, title: "Health: the open script against the house style", home: "left" },
];

/** Whether a panel is relevant to the current document/view context (shown in the rail). */
export const isPanelAvailable = (id: PanelId): boolean => {
	const panel = PANELS.find((p) => p.id === id);
	return panel?.when ? panel.when() : true;
};

/** The panels of a side of the bar, whatever is open: a button that came and went moved those below it under the hand. */
export const railPanels = (side: Side) => PANELS.filter((p) => sideOf(p.id) === side);

const sideOfFrom = (src: typeof state, id: PanelId): Side => src.settings.layout.dock?.[id] ?? PANELS.find((p) => p.id === id)!.home;
export const sideOf = (id: PanelId): Side => sideOfFrom(state, id);
const viewKey = (side: Side) => (side === "left" ? "leftView" : "rightView");
export const isOpen = (id: PanelId) => state.settings.layout[sideOf(id)] && state[viewKey(sideOf(id))] === id;

/** The side whose panel was asked for last: in a window with room for one side panel, that one is shown. */
const [lastShown, setLastShown] = createSignal<Side>("left");
/** A side that is open but has no room in the window as it is (set by the app's layout). */
const [crowded, setCrowded] = createSignal<{ left: boolean; right: boolean }>({ left: false, right: false }, { equals: (a, b) => a.left === b.left && a.right === b.right });
/** True when the window cannot fit both left and right panels beside the editor (narrow layout). */
const [narrowPanels, setNarrowPanels] = createSignal(false);
/** True when both panels would leave a document less than `READ_MIN`: nothing opens by itself then. */
const [tight, setTight] = createSignal(false);
export { setTight };
/** How often the layout was put back: each time, the panels that open by themselves are looked at anew (App.tsx). */
const [layoutResets, setLayoutResets] = createSignal(0);
export { layoutResets };
export const layoutWasReset = () => setLayoutResets((n) => n + 1);
/** A right-docked panel temporarily hosted inside the left island slot during narrow layout (ADR 0027). */
const [narrowHosted, setNarrowHosted] = createSignal<PanelId | null>(null);
export { lastShown, narrowHosted, narrowPanels, setCrowded, setNarrowHosted, setNarrowPanels };
/** Whether a side is open but has no room: said of each side by itself, since in a narrow window it can be both. */
export const crowdedOut = (side: Side) => crowded()[side];
/** Open, and on screen: a panel the window has no room for is neither pressed nor closed by its button. */
export const isShown = (id: PanelId) => {
	const hosted = narrowHosted();
	if (narrowPanels() && hosted) return hosted === id && state.settings.layout.left && !crowdedOut("left");
	return isOpen(id) && !crowdedOut(sideOf(id));
};

const activeWorkspaceMemoryKey = () => {
	const ws = snapshot(state).workspace;
	return workspaceKey(ws) || ws?.root;
};

/** Remembered active/inactive preference for Document outline ("objects"), defaulting to active. */
let outlineMemory: OutlineMemory = { active: true, before: null };
/** Whether the user opened it: beside a document it opens by itself (its Info is there), beside code only when asked for. */
let outlineAsked = false;
/**
 * Whether the Document outline opens by itself for what is in front. Code opens alone (ADR 0067): its outline is in
 * the Explorer already, and the panel took a third of the window to show it again. In a window with no room to read
 * a document between two panels, so does a document.
 */
export const outlineOpensHere = (): boolean => isPanelAvailable("objects") && ((!tight() && activeDoc()?.model.getLanguageId() === "markdown") || outlineAsked);
export const getOutlineMemory = () => outlineMemory;
export const setOutlineMemory = (next: OutlineMemory) => (outlineMemory = next);
export function loadOutlineMemory(root: string | undefined) {
	const stored = root ? recall(outlineKey(root)) : null;
	outlineMemory = { active: parseOutlineActive(stored), before: null };
	outlineAsked = stored === "on";
}
export function recordOutlineActive(active: boolean, before?: SideSnapshot | null) {
	outlineMemory = active ? { active: true, before: before !== undefined ? before : outlineMemory.before } : observeOutlineState(false, outlineMemory);
	outlineAsked = active;
	const key = activeWorkspaceMemoryKey();
	if (key) remember(outlineKey(key), formatOutlineActive(outlineMemory.active));
}
export function resetOutlineActive() {
	outlineMemory = { active: true, before: null };
	outlineAsked = false;
	const key = activeWorkspaceMemoryKey();
	if (key) remember(outlineKey(key), "");
}

/** Remembered active/inactive preference for Plan Palette ("palette" when viewing a plan chart), defaulting to active. */
let planPaletteMemory: OutlineMemory = { active: true, before: null };
export const getPlanPaletteMemory = () => planPaletteMemory;
export const setPlanPaletteMemory = (next: OutlineMemory) => (planPaletteMemory = next);
export function loadPlanPaletteMemory(root: string | undefined) {
	planPaletteMemory = { active: parseOutlineActive(root ? recall(planPaletteKey(root)) : null), before: null };
}
export function recordPlanPaletteActive(active: boolean, before?: SideSnapshot | null) {
	planPaletteMemory = active ? { active: true, before: before !== undefined ? before : planPaletteMemory.before } : observeOutlineState(false, planPaletteMemory);
	const key = activeWorkspaceMemoryKey();
	if (key) remember(planPaletteKey(key), formatOutlineActive(planPaletteMemory.active));
}
export function resetPlanPaletteActive() {
	recordPlanPaletteActive(true, null);
}

onWorkspaceFullReset(() => {
	// Reset synchronously before state.workspace switches to the next workspace so stale `before` snapshots
	// or old-workspace "off" preferences never bleed across same-Primary reloads or multi-root switches (C3-10).
	outlineMemory = { active: true, before: null };
	outlineAsked = false;
	planPaletteMemory = { active: true, before: null };
});

/** Whether a panel is shown beside the one that the keyboard is in, and does not take its place. */
export const hasRoomBeside = (id: PanelId, keyboardIn?: PanelId): boolean =>
	keyboardIn === id || (narrowPanels() ? keyboardIn === undefined && sideOf(id) === "left" : keyboardIn === undefined || sideOf(keyboardIn) !== sideOf(id));

/** `quiet` leaves the keyboard where it is. */
export function showPanel(id: PanelId, quiet = false) {
	const cur = snapshot(state);
	const side = sideOfFrom(cur, id);
	// In narrow layout, right-docked panels open cleanly inside the left island slot without mutating dock settings.
	if (side === "right" && narrowPanels()) {
		if (id === "objects" && isPanelAvailable("objects")) recordOutlineActive(true);
		else if (narrowHosted() === "objects" && isPanelAvailable("objects")) recordOutlineActive(false, null);
		if (id === "palette" && isPlanChartActive()) recordPlanPaletteActive(true);
		else if (narrowHosted() === "palette" && isPlanChartActive()) recordPlanPaletteActive(false, null);
		setNarrowHosted(id);
		setLastShown("left");
		setState((s) => {
			s.rightView = id;
			s.settings.layout.left = true;
		});
		if (!quiet) handOver(id);
		return;
	}
	setNarrowHosted(null);
	setLastShown(side);
	setState((s) => {
		s[viewKey(side)] = id;
		s.settings.layout[side] = true;
	});
	// Asking for a panel that is already showing still takes the keyboard to it.
	if (!quiet) handOver(id);
}

/**
 * Takes the keyboard to a panel once it is drawn. Its box can have the keyboard before that, as that of Search has, and
 * somebody has typed in it by then: with its words chosen now, they would go with the next key.
 */
function handOver(id: PanelId) {
	const box = () => document.querySelector<HTMLInputElement>(`[data-panel="${id}"] [data-autofocus]`);
	const before = box()?.value;
	setTimeout(() => {
		const now = box();
		if (!now || now !== document.activeElement || now.value === before) focusPanel(id);
	}, 0);
}

/**
 * Moves the keyboard into a panel: to the control it marks with
 * `data-autofocus` (a search or filter box), else to its list, else to its
 * first text box. Never to a button or a select, where a stray key would act.
 */
export function focusPanel(id: PanelId) {
	if (!isShown(id)) return;
	const host = document.querySelector<HTMLElement>(`[data-panel="${id}"]`) ?? document.querySelector<HTMLElement>(sideOf(id) === "left" ? ".sidebar" : ".rightbar");
	const list = host?.querySelector<HTMLElement>("[data-rows]");
	const target =
		host?.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)") ??
		list?.querySelector<HTMLElement>('[data-row][tabindex="0"]') ??
		list?.querySelector<HTMLElement>("[data-row]") ??
		list ??
		host?.querySelector<HTMLElement>("textarea, input:not([type=checkbox]):not([type=radio])");
	if (!target) return;
	target.focus();
	if (target instanceof HTMLInputElement) target.select();
}

/** The panel a side shows, or would show: null when no available panel is docked on it. */
export const panelOn = (side: Side): PanelId | null =>
	dockedView(
		state[viewKey(side)],
		PANELS.filter((panel) => sideOf(panel.id) === side && isPanelAvailable(panel.id)).map((panel) => panel.id),
	);

/** Something was put away: a keyboard that was in it goes to the editor. Not that of a button which is there still, and only greyed out. */
export const toEditor = () => queueMicrotask(() => (!document.activeElement || document.activeElement === document.body) && !keyboardIsGreyed() && focusEditor());

/** Puts the bottom panel away, by its cross, by its key or by the menu. */
export function hideBottom() {
	setState((s) => {
		s.settings.layout.bottom = false;
	});
	toEditor();
}

/**
 * Shows or hides a side as a part of the window. The keyboard stays where it is, unless it was in the side that
 * went: then it goes to the editor. A side that is open but has no room is brought back, not shut.
 */
export function toggleSide(side: Side) {
	const cur = snapshot(state);
	if (side === "right" && narrowPanels()) {
		if (narrowHosted() && cur.settings.layout.left && !crowdedOut("left")) {
			setNarrowHosted(null);
			setState((s) => {
				s.settings.layout.left = false;
			});
			toEditor();
			return;
		}
		const target = panelOn("right");
		if (target) showPanel(target);
		return;
	}
	if (side === "left" && narrowPanels() && narrowHosted() && cur.settings.layout.left && !crowdedOut("left")) {
		setNarrowHosted(null);
		toEditor();
		return;
	}
	if (cur.settings.layout[side] && !crowdedOut(side)) {
		setState((s) => {
			s.settings.layout[side] = false;
		});
		toEditor();
		return;
	}
	setLastShown(side);
	setState((s) => {
		s.settings.layout[side] = true;
	});
}

export function togglePanel(id: PanelId) {
	const cur = snapshot(state);
	const side = sideOfFrom(cur, id);
	const hosted = narrowHosted();
	const shown =
		narrowPanels() && hosted
			? hosted === id && cur.settings.layout.left && !crowdedOut("left")
			: cur.settings.layout[side] && cur[viewKey(side)] === id && !crowdedOut(side);
	if (shown) {
		if (narrowPanels() && hosted === id) {
			if (id === "objects" && isPanelAvailable("objects")) recordOutlineActive(false, null);
			if (id === "palette" && isPlanChartActive()) recordPlanPaletteActive(false, null);
			setNarrowHosted(null);
			setState((s) => {
				s.settings.layout.left = false;
			});
		} else {
			setState((s) => {
				s.settings.layout[side] = false;
			});
		}
	} else {
		showPanel(id);
	}
}

export function movePanel(id: PanelId) {
	if (narrowHosted() === id) setNarrowHosted(null);
	const cur = snapshot(state);
	const from = sideOfFrom(cur, id);
	const to: Side = from === "left" ? "right" : "left";
	const wasShown = cur[viewKey(from)] === id;
	const next = wasShown ? PANELS.find((p) => p.id !== id && sideOfFrom(cur, p.id) === from && isPanelAvailable(p.id)) : undefined;
	setState((s) => {
		s.settings.layout.dock = { ...(s.settings.layout.dock ?? {}), [id]: to };
		// The side it left shows another of its panels, or closes.
		if (wasShown) {
			if (next) s[viewKey(from)] = next.id;
			else s.settings.layout[from] = false;
		}
	});
	showPanel(id);
}
