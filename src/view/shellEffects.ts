// Shell-level reactive effects & center-surface focus fallback extracted from App.tsx
// so both App.tsx and isolated Solid 2.0.3 tests execute the exact same production logic
// without pulling in all 30 workspace panel modules.
import { createEffect, createMemo, onCleanup, snapshot, untrack } from "solid-js";
import { review } from "./editor/Review";
import { isPlanPath } from "./plan/model";
import { isMarkdown, isTable } from "./project";
import { activePath, isTabsReady, markdownMode, onWorkspaceFullReset, planMode, rememberLocalLayout, setState, state, tableTextMode, workspaceKey } from "./state";

type ModeKey = "code" | "plan" | "graph" | "doc" | "table" | "review" | "welcome" | "settings" | "customizations";

const DEFAULT_BOTTOM_BY_MODE: Record<ModeKey, boolean> = {
	code: true,
	plan: false,
	graph: false,
	doc: false,
	table: false,
	review: false,
	welcome: false,
	settings: false,
	customizations: false,
};

/** What opens from a file, and not the graph, the settings or a review. */
const FILE_MODES: ReadonlySet<ModeKey> = new Set<ModeKey>(["code", "doc", "plan", "table"]);

/**
 * Per-mode bottom panel memory (ADR 0027): default open in Code, hidden in
 * Graph/Plan/Docs/Table/Review/Welcome/Settings/Customizations. Tracks the
 * workspace identity key (`workspaceKey() || state.workspace?.root`) uniformly
 * so both single-root and multi-root `.ssl-workspace` sessions auto-hide and
 * restore bottom visibility cleanly (D-01).
 * The terminal is not of a mode: with it in the panel, a file that is opened leaves the panel as the user had it (ADR 0137).
 */
export function useBottomByMode(workspaceRoot: () => string | undefined) {
	const activeMode = createMemo<ModeKey>(() => {
		if (state.centerView === "graph") return "graph";
		if (state.centerView === "welcome") return "welcome";
		if (state.centerView === "settings") return "settings";
		if (state.centerView === "customizations") return "customizations";
		if (review()) return "review";
		const path = activePath();
		if (path) {
			if (isPlanPath(path) && planMode(path) !== "source") return "plan";
			if (isMarkdown(path) && markdownMode(path) !== "source") return "doc";
			if (isTable(path) && !tableTextMode(path)) return "table";
		}
		return "code";
	});
	const bottomByMode: Record<ModeKey, boolean> = { ...DEFAULT_BOTTOM_BY_MODE };
	/** Whether the user last opened the panel on the terminal or put it away from there. */
	let terminalOpen: boolean | undefined;
	const inTerminal = () => state.bottomView === "terminal";
	/** What is on the screen when a workspace comes is how the user left it. */
	const takeAsItIs = () => {
		const open = state.settings.layout.bottom;
		bottomByMode[activeMode()] = open;
		terminalOpen = (open && inTerminal()) || undefined;
	};
	let syncingBottomMode = 0;
	let bottomModeRoot: string | undefined;
	onCleanup(
		onWorkspaceFullReset(() => {
			Object.assign(bottomByMode, DEFAULT_BOTTOM_BY_MODE);
			terminalOpen = undefined;
			untrack(() => {
				bottomModeRoot = workspaceRoot();
			});
		}),
	);
	createEffect(
		() => workspaceRoot(),
		(root) => {
			bottomModeRoot = root;
			Object.assign(bottomByMode, DEFAULT_BOTTOM_BY_MODE);
			terminalOpen = undefined;
			if (root) untrack(takeAsItIs);
		},
	);
	const rootReadyKey = createMemo(
		() => [workspaceRoot(), isTabsReady()] as const,
		{ equals: (a, b) => a[0] === b[0] && a[1] === b[1] },
	);
	createEffect(
		() => rootReadyKey(),
		([root, ready]) => {
			if (root && ready) {
				bottomModeRoot = root;
				untrack(takeAsItIs);
			}
		},
	);
	createEffect(
		() => activeMode(),
		(mode, prev) => {
			const want = untrack(() => {
				const curRoot = workspaceRoot();
				if (!curRoot) return null;
				if (!isTabsReady() && !state.info?.selftest) return null;
				if (prev === undefined || curRoot !== bottomModeRoot) {
					bottomByMode[mode] = state.settings.layout.bottom;
					return null;
				}
				const target = (inTerminal() && FILE_MODES.has(mode) ? terminalOpen : undefined) ?? bottomByMode[mode];
				return state.settings.layout.bottom !== target ? target : null;
			});
			if (want !== null) {
				syncingBottomMode++;
				setState((s) => {
					s.settings.layout.bottom = want;
				});
				queueMicrotask(() => {
					syncingBottomMode = Math.max(0, syncingBottomMode - 1);
				});
			}
		},
	);
	const bottomOpen = createMemo(() => [state.settings.layout.bottom, state.bottomView] as const, { equals: (a, b) => a[0] === b[0] && a[1] === b[1] });
	createEffect(
		() => bottomOpen(),
		([open, view]) => {
			if (syncingBottomMode > 0) return;
			untrack(() => {
				if (!state.workspace) return;
				bottomByMode[activeMode()] = open;
				if (view === "terminal") terminalOpen = open;
			});
		},
	);
}

const FOCUSABLE_VISIBLE_PARTS = [
	"input:not([disabled])",
	"textarea:not([disabled])",
	"select:not([disabled])",
	"button:not([disabled])",
	"a[href]",
	'[tabindex]:not([tabindex="-1"])',
] as const;

const scopedFocusables = (scope: string) => FOCUSABLE_VISIBLE_PARTS.map((part) => `${scope} ${part}`).join(", ");

function pickVisibleFocusable(root: ParentNode, selector: string): HTMLElement | null {
	for (const el of root.querySelectorAll<HTMLElement>(selector)) {
		if ((el as HTMLButtonElement).disabled) continue;
		if (el.closest?.("[inert]")) continue;
		if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) continue;
		return el;
	}
	return null;
}

/**
 * True when an editor group is freshly mounting (e.g. after ReviewView closes) while keyboard focus
 * is already anchored on a connected external surface (such as `.tree-row.git-row` in Source Control)
 * so remounting the underlying editor never steals focus away from the sidebar (Q5, D3-B).
 */
export function shouldPreserveExternalFocusOnMount(
	section: { contains?: (node: any) => boolean } | null | undefined,
	active: { isConnected?: boolean } | null | undefined,
	body: unknown,
): boolean {
	if (!active || active === body || active.isConnected === false) return false;
	if (section?.contains?.(active)) return false;
	return true;
}

/**
 * Moves keyboard focus into the active non-editor center surface (Settings,
 * Customizations, Call Graph, Welcome, Review, or empty Start view), falling
 * back to the active center tab `[role="tab"][tabindex="0"]` when no inner
 * focusable exists so modals/menus never drop focus to `document.body` (I-02).
 */
export function focusCenterSurface(
	center: ParentNode | null | undefined,
	centerView: string,
	hasWorkspace: boolean,
	hasReview = false,
): boolean {
	if (!center) return false;
	const selectors: string[] = [];
	if (!hasWorkspace || centerView === "welcome") {
		selectors.push(".welcome button.primary:not([disabled])", ".welcome button:not([disabled])", ".welcome a[href]", '.welcome [tabindex]:not([tabindex="-1"])');
	} else if (centerView === "settings") {
		selectors.push(".settings-search:not([disabled])", scopedFocusables(".virtual-group .editor-sheet"));
	} else if (centerView === "customizations") {
		selectors.push(".cust-search:not([disabled])", scopedFocusables(".virtual-group .editor-sheet"));
	} else if (centerView === "graph") {
		// The box its arrows walk from first. Before it is drawn there is none: what gets the keyboard gives it up then.
		selectors.push('.graph-persist-host [role="button"][tabindex="0"]', `.graph-persist-host input:not([disabled])`, `.graph-persist-host button:not([disabled])`, `.graph-persist-host [tabindex]:not([tabindex="-1"])`);
	} else if (hasReview) {
		selectors.push(scopedFocusables(".diff"), scopedFocusables(".editors"));
	} else {
		selectors.push(".start button:not([disabled])", ".start a[href]", '.start [tabindex]:not([tabindex="-1"])', ".start[tabindex]");
	}
	selectors.push('.editors [role="tab"][tabindex="0"]', scopedFocusables(".editors"));
	for (const sel of selectors) {
		const target = pickVisibleFocusable(center, sel);
		if (target) {
			target.focus();
			return true;
		}
	}
	return false;
}

/**
 * Keeps where the panels stand, for the open project and on this computer (`rememberLocalLayout`). What is drawn first
 * after a project was opened is what was kept, so it is not written again.
 */
export function useLayoutPersistence(isTemporaryNarrowLeft: () => boolean) {
	let lastKey: string | null = null;
	let wasReady = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			wasReady = false;
		}),
	);
	const persistedKey = createMemo(
		() => {
			const current = state.settings.layout;
			const persisted = isTemporaryNarrowLeft() ? { ...current, left: false } : current;
			return [workspaceKey(state.workspace), isTabsReady(), JSON.stringify(persisted)] as const;
		},
		{ equals: (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] },
	);
	createEffect(
		() => persistedKey(),
		([wsKey, ready, layout], previous) => {
			// Until the project's tabs are back the panels are on their way to where they were.
			if (previous === undefined || wsKey !== lastKey || !ready || !wasReady) {
				lastKey = wsKey;
				wasReady = ready;
				return;
			}
			// The self-test opens the fixture itself, not a copy: it leaves no trace of it.
			if (!wsKey || snapshot(state).info?.selftest) return;
			rememberLocalLayout(wsKey, JSON.parse(layout));
		},
	);
}
