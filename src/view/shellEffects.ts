// Shell-level reactive effects & center-surface focus fallback extracted from App.tsx
// so both App.tsx and isolated Solid 2.0.3 tests execute the exact same production logic
// without pulling in all 30 workspace panel modules.
import { createEffect, createMemo, onCleanup, snapshot, untrack } from "solid-js";
import { backend } from "./backend";
import { review } from "./editor/Review";
import { isPlanPath } from "./plan/model";
import { isMarkdown, isTable } from "./project";
import { activePath, isTabsReady, isWorkspaceSettingsReadOnly, keepForFolder, markdownMode, notify, onWorkspaceFullReset, planMode, rememberLocalLayout, setState, state, tableTextMode, workspaceKey, workspaceResetEpoch } from "./state";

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

/**
 * Per-mode bottom panel memory (ADR 0027): default open in Code, hidden in
 * Graph/Plan/Docs/Table/Review/Welcome/Settings/Customizations. Tracks the
 * workspace identity key (`workspaceKey() || state.workspace?.root`) uniformly
 * so both single-root and multi-root `.ssl-workspace` sessions auto-hide and
 * restore bottom visibility cleanly (D-01).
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
	let syncingBottomMode = 0;
	let bottomModeRoot: string | undefined;
	onCleanup(
		onWorkspaceFullReset(() => {
			Object.assign(bottomByMode, DEFAULT_BOTTOM_BY_MODE);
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
			if (root) untrack(() => { bottomByMode[activeMode()] = state.settings.layout.bottom; });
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
				untrack(() => { bottomByMode[activeMode()] = state.settings.layout.bottom; });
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
				const target = bottomByMode[mode];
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
	const bottomOpen = createMemo(() => state.settings.layout.bottom);
	createEffect(
		() => bottomOpen(),
		(open) => {
			if (syncingBottomMode > 0) return;
			untrack(() => {
				if (state.workspace) bottomByMode[activeMode()] = open;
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
		selectors.push(`.graph-persist-host input:not([disabled])`, `.graph-persist-host button:not([disabled])`, `.graph-persist-host [tabindex]:not([tabindex="-1"])`);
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
 * Debounced workspace layout persistence with read-only localStorage fallback
 * and mid-debounce RO re-check (`C2-D7`). Lives in `shellEffects.ts` so both
 * `App.tsx` and isolated view assurance tests execute the exact same hook
 * without pulling in every panel module (`P3-1`).
 */
export function useLayoutPersistence(isTemporaryNarrowLeft: () => boolean, delayMs = 600) {
	/** The workspace whose layout was last refused a save, which has been said: said again for another workspace. */
	let layoutRefused: string | null = null;
	let lastKey: string | null = null;
	let wasReady = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			layoutRefused = null;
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
			if (previous === undefined) {
				lastKey = wsKey;
				wasReady = ready;
				return;
			}
			if (wsKey !== lastKey) {
				lastKey = wsKey;
				wasReady = ready;
				return;
			}
			if (!ready) {
				wasReady = false;
				return;
			}
			if (!wasReady) {
				wasReady = true;
				return;
			}
			const snap = snapshot(state);
			const ws = snap.workspace;
			// The self-test opens the fixture itself, not a copy: it leaves no trace in it.
			if (!wsKey || !ws || snap.info?.selftest) return;
			// When workspace settings are read-only, silently fall back to local layout persistence
			// so panel toggles and resizes never pop an error toast.
			if (isWorkspaceSettingsReadOnly(ws)) {
				rememberLocalLayout(wsKey, JSON.parse(layout));
				layoutRefused = null;
				return;
			}
			const targetRoot = ws.root;
			const targetKey = wsKey;
			const targetEpoch = workspaceResetEpoch();
			// A moment after the layout stops changing, and only into the folder it is the layout of: when another
			// folder is opened first, it is written before the backend leaves this one, or not at all (keepForFolder).
			return keepForFolder(targetRoot, () => {
				// Re-check workspace key, reset epoch, and read-only state when the debounced timer fires (C2-D7, C3-2):
				// switching same-Primary [A] -> team.ssl-workspace drops the write; locking falls back locally without firing a doomed RPC.
				const liveWs = snapshot(state).workspace;
				if (!liveWs || liveWs.root !== targetRoot || workspaceKey(liveWs) !== targetKey || workspaceResetEpoch() !== targetEpoch) return;
				const liveKey = workspaceKey(liveWs);
				if (isWorkspaceSettingsReadOnly(liveWs)) {
					if (liveKey) rememberLocalLayout(liveKey, JSON.parse(layout));
					layoutRefused = null;
					return;
				}
				return backend.saveSettings("workspace", { layout: JSON.parse(layout) }).then(
					() => (layoutRefused = null),
					(e) => {
						// The folder's settings file cannot be written (it does not read as settings, say). Said once
						// for a workspace, not at every move of a panel; said again after a save has gone through.
						const afterWs = snapshot(state).workspace;
						if (!afterWs || afterWs.root !== targetRoot || workspaceKey(afterWs) !== targetKey || workspaceResetEpoch() !== targetEpoch) return;
						if (isWorkspaceSettingsReadOnly(afterWs)) {
							const afterKey = workspaceKey(afterWs);
							if (afterKey) rememberLocalLayout(afterKey, JSON.parse(layout));
							layoutRefused = null;
							return;
						}
						if (layoutRefused !== targetKey) notify(`The window's layout is not being kept for this folder: ${String(e?.message ?? e)}`, "error");
						layoutRefused = targetKey;
					},
				);
			}, delayMs);
		},
	);
}
