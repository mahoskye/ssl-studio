// Persistent Tucked Folio tab strip for workspace-level center views (Call Graph,
// Diff Review, Projects switcher) so open document tabs stay one click away
// inside the same framed Folio Bento island (ADR 0027).
import { shownPath } from "../../shared/osWords";
import { createEffect, createMemo, createSignal, For, onFlush, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { submenuOrInline, type RowMenuEntry } from "../../shared/contextMenu";
import { createMiddleCloseTracker } from "../../shared/middleClickGuard";
import { joinPath } from "../../shared/paths";
import { othersOf, rightOf } from "../../shared/tabOrder";
import { FileMark } from "../FileMark";
import { Icon, type IconName } from "../Icon";
import { afterPress } from "../keyboardHome";
import { shellKeysLabel } from "../keys";
import { chooseFromMenu } from "../panels/RowMenu";
import { canonical, closeTab, displayName, focusEditor, isInsideWorkspace, isPathReadOnly, isUntitled, keepTab, newUntitled, notify, setState, state, togglePin, workspaceResetEpoch } from "../state";
import { closeComparison, closeReplaceableReview, review } from "./Review";
import { tabLabels, tabSaid } from "./tabs";

/** Computes the next tab index for roving-tabindex navigation inside a horizontal `role="tablist"`. */
export function nextTabStripIndex(count: number, current: number, key: string): number | null {
	if (count <= 0) return null;
	const clamped = Math.max(0, Math.min(current, count - 1));
	if (key === "ArrowRight") return (clamped + 1) % count;
	if (key === "ArrowLeft") return (clamped - 1 + count) % count;
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	return null;
}

/** Resolves an active non-compare, non-replaceable review target path against the workspace root without mangling UNC or leading-backslash paths (`C3-12`, `C3-D8`). */
export function reviewedTargetPathFor(
	activeReview: { compare?: unknown; replaceable?: unknown; path?: string | null } | null | undefined,
	root: string | undefined,
): string | null {
	if (!activeReview || activeReview.compare || activeReview.replaceable || !activeReview.path) return null;
	const raw = activeReview.path;
	if (raw.startsWith("untitled:")) return raw;
	if (root && !isInsideWorkspace(raw) && !/^[\\/]/.test(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) {
		return canonical(joinPath(root, ...raw.split(/[\\/]/)));
	}
	return canonical(raw);
}

/** Attaches a `ResizeObserver` to a horizontal tab strip that keeps `.tab.active` scrolled into view (`D-08`). */
export function attachTabStripResizeObserver(el: HTMLElement | undefined, onResize: () => void): ResizeObserver | null {
	if (!el || typeof ResizeObserver === "undefined") return null;
	const ro = new ResizeObserver(() => {
		el.querySelector<HTMLElement>(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
		onResize();
	});
	ro.observe(el);
	return ro;
}

/**
 * What gives the tabs of a group their place and their width: their names, in their order, and the marks beside a name (a lock,
 * a conflict, a pin, and the dot of a pinned one that is unsaved). The dot of the others stands in the cross's place.
 */
export const tabsDrawn = (group: { tabs: string[]; pinned?: string[] }, labels: Map<string, string>): string =>
	group.tabs.map((path) => [labels.get(path), isPathReadOnly(path), Boolean(state.conflicts[path]), group.pinned?.includes(path) ? `pinned ${Boolean(state.dirty[path])}` : ""].join("\t")).join("\0");

/** Keeps the tab in front in sight when what is in the strip changes: another tab beside it, a longer name, or a mark on one. */
export function useFrontTabInSight(what: () => string, front: () => HTMLElement | null | undefined, after: () => void): void {
	// Once more only when that is something else: a workspace that is read anew takes nobody back who has scrolled the strip.
	const drawn = createMemo(what);
	createEffect(drawn, () => {
		// Once the tabs are drawn.
		queueMicrotask(() => {
			front()?.scrollIntoView({ block: "nearest", inline: "nearest" });
			after();
		});
	});
}

/** Close-tab entry in `CenterTabStrip` context menus reflecting active `close` keybindings and platform (`C3-13`). */
export function centerTabCloseMenuEntry(overrides = state.settings.keys): { label: string; value: string; keys?: string } {
	const keys = shellKeysLabel("close", overrides);
	return { label: "Close", value: "Close", ...(keys ? { keys } : {}) };
}

export function CenterTabStrip(props: {
	title: string;
	tooltip?: string;
	icon: IconName;
	chromeSurface?: boolean;
	/** Whether text was typed in this view that is not saved. */
	dirty?: boolean;
	onClose: () => void;
	children: JSX.Element;
}) {
	const group = () => state.groups[state.activeGroup] ?? state.groups[0] ?? { tabs: [], active: null };
	const labels = createMemo(() => tabLabels(group().tabs, state.workspace));

	let tabsHost: HTMLDivElement | undefined;
	const middleClose = createMiddleCloseTracker();
	const [canScrollLeft, setCanScrollLeft] = createSignal(false);
	const [canScrollRight, setCanScrollRight] = createSignal(false);
	const [focusedTab, setFocusedTab] = createSignal<string>("__virtual__");
	const tabKeys = createMemo(() => [...group().tabs, "__virtual__"]);
	const activeFocusKey = createMemo(() => (tabKeys().includes(focusedTab()) ? focusedTab() : "__virtual__"));
	const handleTabListKeyDown = (e: KeyboardEvent, currentKey: string) => {
		const keys = tabKeys();
		const idx = keys.indexOf(currentKey);
		const next = nextTabStripIndex(keys.length, idx >= 0 ? idx : keys.length - 1, e.key);
		if (next === null) return false;
		e.preventDefault();
		const targetKey = keys[next]!;
		setFocusedTab(targetKey);
		const el = tabsHost?.querySelectorAll<HTMLElement>('[role="tab"]')[next];
		el?.focus();
		el?.scrollIntoView({ block: "nearest", inline: "nearest" });
		return true;
	};
	const updateTabOverflow = () => {
		const el = tabsHost;
		if (!el) return (setCanScrollLeft(false), setCanScrollRight(false));
		setCanScrollLeft(el.scrollLeft > 2);
		setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
	};
	const scrollTabsBy = (delta: number) => {
		if (!tabsHost) return;
		tabsHost.scrollBy({ left: delta, behavior: "smooth" });
		setTimeout(updateTabOverflow, 180);
	};
	onSettled(() => {
		const el = tabsHost;
		const ro = attachTabStripResizeObserver(el, updateTabOverflow);
		if (el) {
			el.scrollLeft = el.scrollWidth;
			updateTabOverflow();
		}
		return () => {
			ro?.disconnect();
			if (el && tabsHost === el) tabsHost = undefined;
			middleClose.dispose();
		};
	});
	useFrontTabInSight(() => [tabsDrawn(group(), labels()), props.title].join("\0"), () => tabsHost?.querySelector<HTMLElement>(".tab.active"), updateTabOverflow);

	const reviewedTargetPath = (): string | null => reviewedTargetPathFor(review(), state.workspace?.root);

	const isBlockedByReview = (path: string): boolean => {
		const target = reviewedTargetPath();
		return Boolean(target && canonical(path) === target);
	};

	const tryCloseTab = async (path: string, groupIdx: number) => {
		if (isBlockedByReview(path)) {
			notify("Accept or reject the open review before closing this file.");
			return false;
		}
		const activeReview = review();
		if (activeReview?.replaceable && activeReview.path) {
			const replaceableTarget = reviewedTargetPathFor({ path: activeReview.path }, state.workspace?.root);
			if (replaceableTarget && canonical(path) === replaceableTarget) {
				closeReplaceableReview();
			}
		}
		return closeTab(path, groupIdx);
	};

	const tryCloseTabs = async (paths: readonly string[], groupIdx: number) => {
		const startEpoch = workspaceResetEpoch();
		for (const p of paths) {
			if (workspaceResetEpoch() !== startEpoch) return;
			if (!(await tryCloseTab(p, groupIdx))) return;
			if (workspaceResetEpoch() !== startEpoch) return;
		}
	};

	const activateFile = (path: string) => {
		const activeReview = review();
		if (activeReview && !activeReview.compare && !activeReview.replaceable) {
			notify("Accept or reject the open review before switching to another file.");
			return;
		}
		closeComparison();
		closeReplaceableReview();
		setState((s) => {
			s.centerView = "editors";
			const g = s.groups[s.activeGroup];
			if (g) g.active = path;
		});
		// On into the file, as with any tab. The mouse is still down on this row, which is gone by then.
		onFlush(() => afterPress(focusEditor));
	};

	const openTabMenu = async (path: string, at: { x: number; y: number }) => {
		const gIdx = state.activeGroup;
		const g = group();
		const isPinned = Boolean(g.pinned?.includes(path));
		const CLOSE = "Close";
		const OTHERS = "Close others";
		const RIGHT = "Close to the right";
		const ALL = "Close all";
		const PIN = isPinned ? "Unpin" : "Pin";
		const KEEP = "Keep open";
		const PATH = "Copy path";
		const RELATIVE = "Copy path in the project";
		const NAME = "Copy file name";
		const SHOW = "Show in the Explorer";
		const untitled = isUntitled(path);
		const inFolder = !untitled && Boolean(state.workspace && isInsideWorkspace(path));
		const bulkClose: RowMenuEntry[] = [
			...(othersOf(g.tabs, g.pinned ?? [], path).length ? [OTHERS] : []),
			...(rightOf(g.tabs, g.pinned ?? [], path).length ? [RIGHT] : []),
			ALL,
		];
		const items: RowMenuEntry[] = [
			...(isPinned ? [] : [centerTabCloseMenuEntry(state.settings.keys)]),
			...submenuOrInline("Close tabs", bulkClose),
			"separator",
			...(g.preview === path ? [KEEP] : []),
			PIN,
			"separator",
			...submenuOrInline("Copy path", [...(untitled ? [] : [PATH]), ...(inFolder ? [RELATIVE] : []), NAME]),
			...(inFolder ? [SHOW] : []),
		];
		const startEpoch = workspaceResetEpoch();
		const picked = await chooseFromMenu(`Actions for the tab ${displayName(path)}`, items, at);
		if (!picked || workspaceResetEpoch() !== startEpoch) return;
		const latestGroup = state.groups[gIdx];
		if (picked === CLOSE) await tryCloseTab(path, gIdx);
		else if (picked === KEEP) keepTab(path, gIdx);
		else if (picked === OTHERS) await tryCloseTabs(othersOf(latestGroup?.tabs ?? [], latestGroup?.pinned ?? [], path), gIdx);
		else if (picked === RIGHT) await tryCloseTabs(rightOf(latestGroup?.tabs ?? [], latestGroup?.pinned ?? [], path), gIdx);
		else if (picked === ALL) await tryCloseTabs(othersOf(latestGroup?.tabs ?? [], latestGroup?.pinned ?? [], null), gIdx);
		else if (picked === PIN) togglePin(path, gIdx);
		else if (picked === PATH || picked === RELATIVE || picked === NAME) {
			await (await import("../commands")).copyPath(picked === PATH ? "whole" : picked === NAME ? "name" : "relative", path);
		} else if (picked === SHOW) (await import("../panels/Explorer")).showInExplorer(path);
	};

	return (
		<section
			class={["group active virtual-group", { "first-tab-active": group().tabs.length === 0, "chrome-surface": Boolean(props.chromeSurface) }]}
		>
			<div class="tabs-row">
				<Show when={canScrollLeft() || canScrollRight()}>
					<button
						class="tabs-scroll-btn"
						data-steps=""
						disabled={!canScrollLeft()}
						title="Scroll tabs left"
						aria-label="Scroll tabs left"
						onClick={() => scrollTabsBy(-180)}
					>
						<Icon name="chevron-left" />
					</button>
				</Show>
				<div class={["tabs-scroll-wrap", { "can-left": canScrollLeft(), "can-right": canScrollRight() }]}>
					<div
						ref={(el) => (tabsHost = el)}
						class="tabs"
						role="tablist"
						aria-label="Open files"
						onScroll={updateTabOverflow}
						onWheel={(e) => {
							if (!tabsHost || tabsHost.scrollWidth <= tabsHost.clientWidth) return;
							if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
								e.preventDefault();
								tabsHost.scrollLeft += e.deltaY;
								updateTabOverflow();
							}
						}}
						onDblClick={(e) => {
							if (e.target === e.currentTarget) {
								const activeReview = review();
								if (activeReview && !activeReview.compare && !activeReview.replaceable) return;
								closeComparison();
								closeReplaceableReview();
								void newUntitled(state.activeGroup);
							}
						}}
					>
						<For each={group().tabs}>
							{(path) => (
								<div
									class={[
										"tab",
										{
											dirty: Boolean(state.dirty[path]),
											conflict: Boolean(state.conflicts[path]),
											pinned: Boolean(group().pinned?.includes(path)),
											preview: group().preview === path,
											"read-only": isPathReadOnly(path),
										},
									]}
									role="tab"
									aria-selected="false"
									tabindex={activeFocusKey() === path ? 0 : -1}
									title={shownPath(path)}
									aria-label={tabSaid(labels().get(path) ?? displayName(path), { readOnly: isPathReadOnly(path), preview: group().preview === path, pinned: group().pinned?.includes(path), conflict: state.conflicts[path], dirty: state.dirty[path] })}
									onFocus={() => setFocusedTab(path)}
									onKeyDown={(e) => {
										if (handleTabListKeyDown(e, path)) return;
										if (e.key === "Enter" || e.key === " ") {
											if (e.target instanceof Element && e.target.closest("button")) return;
											e.preventDefault();
											activateFile(path);
										} else if (e.key === "Escape") {
											e.preventDefault();
											props.onClose();
										}
									}}
									onMouseDown={(e) => {
										if (e.button === 1) {
											e.preventDefault();
											e.stopPropagation();
											middleClose.press(path);
										} else if (e.button === 0) {
											middleClose.cancel();
											activateFile(path);
										} else {
											middleClose.cancel();
										}
									}}
									onMouseLeave={() => middleClose.cancel(path)}
									onMouseUp={(e) => {
										if (e.button !== 1) return;
										e.preventDefault();
										e.stopPropagation();
										middleClose.release(path, () => void tryCloseTab(path, state.activeGroup));
									}}
									onAuxClick={(e) => {
										if (e.button !== 1) return;
										e.preventDefault();
										e.stopPropagation();
										middleClose.auxClick(path, () => void tryCloseTab(path, state.activeGroup));
									}}
									onContextMenu={(e) => {
										e.preventDefault();
										void openTabMenu(path, { x: e.clientX, y: e.clientY });
									}}
								>
									<FileMark name={displayName(path)} />
									<span class="name">{labels().get(path) ?? displayName(path)}</span>
									<Show when={isPathReadOnly(path)}>
										<Icon name="lock" class="tab-lock" />
									</Show>
									<Show when={state.conflicts[path]}>
										<span class="conflict-mark" aria-label={state.conflicts[path] === "gone" ? "no longer on disk" : "changed on disk"}>
											!
										</span>
									</Show>
									<Show when={group().pinned?.includes(path) && state.dirty[path]}>
										<span class="pinned-dot" aria-hidden="true">
											<span class="dot" />
										</span>
									</Show>
									<Show when={group().pinned?.includes(path)}>
										<button
											class="pin"
											tabindex={-1}
											title="Pinned. Unpin"
											aria-label={`Unpin ${displayName(path)}${state.dirty[path] ? " (unsaved changes)" : ""}`}
											onMouseDown={(e) => e.button !== 1 && e.stopPropagation()}
											onClick={() => togglePin(path, state.activeGroup)}
										>
											<span class="pin-mark" aria-hidden="true" />
										</button>
									</Show>
									<button
										class="close"
										tabindex={-1}
										title="Close"
										aria-label={`Close ${displayName(path)}`}
										onMouseDown={(e) => e.button !== 1 && e.stopPropagation()}
										onClick={() => void tryCloseTab(path, state.activeGroup)}
									>
										<span class="dot" aria-hidden="true" />
										<Icon name="close" class="x" />
									</button>
								</div>
							)}
						</For>
						<div
							class={["tab active virtual-tab", { dirty: Boolean(props.dirty) }]}
							role="tab"
							aria-selected="true"
							aria-label={tabSaid(props.title, { dirty: props.dirty })}
							tabindex={activeFocusKey() === "__virtual__" ? 0 : -1}
							title={props.tooltip ?? props.title}
							onFocus={() => setFocusedTab("__virtual__")}
							onMouseDown={(e) => {
								if (e.button === 1) {
									e.preventDefault();
									e.stopPropagation();
									middleClose.press("__virtual__");
								}
							}}
							onMouseLeave={() => middleClose.cancel("__virtual__")}
							onMouseUp={(e) => {
								if (e.button !== 1) return;
								e.preventDefault();
								e.stopPropagation();
								middleClose.release("__virtual__", () => props.onClose());
							}}
							onAuxClick={(e) => {
								if (e.button !== 1) return;
								e.preventDefault();
								e.stopPropagation();
								middleClose.auxClick("__virtual__", () => props.onClose());
							}}
							onKeyDown={(e) => {
								if (handleTabListKeyDown(e, "__virtual__")) return;
								if (e.key === "Escape") {
									e.preventDefault();
									props.onClose();
								}
							}}
							onContextMenu={(e) => {
								e.preventDefault();
								const CLOSE_VIEW = `Close ${props.title}`;
								void chooseFromMenu(`Actions for ${props.title}`, [{ label: CLOSE_VIEW, value: CLOSE_VIEW, keys: "Esc" }], { x: e.clientX, y: e.clientY }).then((picked) => {
									if (picked === CLOSE_VIEW) props.onClose();
								});
							}}
						>
							<Icon name={props.icon} class="virtual-tab-icon" />
							<span class="name">{props.title}</span>
							<button
								class="close"
								tabindex={-1}
								title={`Close ${props.title}`}
								aria-label={`Close ${props.title}`}
								onMouseDown={(e) => e.button !== 1 && e.stopPropagation()}
								onClick={() => props.onClose()}
							>
								<span class="dot" aria-hidden="true" />
								<Icon name="close" class="x" />
							</button>
						</div>
					</div>
				</div>
				<Show when={canScrollLeft() || canScrollRight()}>
					<button
						class="tabs-scroll-btn"
						data-steps=""
						disabled={!canScrollRight()}
						title="Scroll tabs right"
						aria-label="Scroll tabs right"
						onClick={() => scrollTabsBy(180)}
					>
						<Icon name="chevron-right" />
					</button>
				</Show>
			</div>
			<div class="editor-sheet">{props.children}</div>
		</section>
	);
}
