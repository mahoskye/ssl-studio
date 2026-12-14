// A box that finds one of many by name, for the call graph's procedures and a
// plan's steps: type part of a name, and the ones that match are listed under
// the box. The arrow keys move through them and Enter, or a click, chooses.
// Until it is asked for (its button, or Ctrl+F) it is a search button, not a
// box: a text box always in the bar was clutter there (ADR 0050). It folds
// away again when the keyboard leaves it.
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onFlush, Show } from "solid-js";
import { Portal } from "@solidjs/web";
import { Icon } from "../Icon";
import { matching, type Choice } from "./model";

/**
 * Computes the horizontal CSS `left` offset (relative to `.graph-find-box`) needed to keep
 * `.graph-find-list` clamped inside `[margin, viewportWidth - margin]` (ADR 0032).
 */
export function clampFinderListOffset(anchorLeft: number, listWidth: number, viewportWidth: number, margin = 8): number {
	if (!Number.isFinite(anchorLeft) || !Number.isFinite(listWidth) || !Number.isFinite(viewportWidth) || viewportWidth <= 0 || listWidth <= 0) {
		return 0;
	}
	const maxLeft = Math.max(margin, viewportWidth - listWidth - margin);
	const clampedLeft = Math.max(margin, Math.min(anchorLeft, maxLeft));
	return Math.round((clampedLeft - anchorLeft) * 100) / 100;
}

/**
 * Computes fixed viewport coordinates for `.graph-find-list` so it floats above clipping
 * `.center` / sidebar containers and clamps inside viewport bounds (ADR 0032).
 */
export function placeFinderList(
	anchor: { left: number; top: number; bottom: number },
	listSize: { width: number; height: number },
	viewport: { width: number; height: number },
	margin = 8,
): { left: number; top: number; maxHeight: number } {
	const offset = clampFinderListOffset(anchor.left, listSize.width, viewport.width, margin);
	const left = Math.round((anchor.left + offset) * 100) / 100;
	const gap = 4;
	const availBelow = viewport.height - anchor.bottom - gap - margin;
	const availAbove = anchor.top - gap - margin;
	const naturalH = Number.isFinite(listSize.height) && listSize.height > 0 ? listSize.height : 0;
	if (naturalH > availBelow && availAbove > availBelow) {
		const maxHeight = Math.max(120, Math.floor(availAbove));
		const usedH = Math.min(naturalH, maxHeight);
		return { left, top: Math.max(margin, Math.round((anchor.top - gap - usedH) * 100) / 100), maxHeight };
	}
	const maxHeight = Math.max(120, Math.floor(availBelow));
	return { left, top: Math.round((anchor.bottom + gap) * 100) / 100, maxHeight };
}

/**
 * Measures and positions `.graph-find-list` as a viewport-fixed popup while preserving
 * `scrollTop` and re-clamping horizontal `left` if applying `maxHeight`/`overflowY: auto`
 * introduces a vertical scrollbar that widens the list (`P4-1`).
 */
export function positionFinderElement(
	boxEl: Pick<Element, "getBoundingClientRect">,
	listEl: {
		style: Record<string, string>;
		scrollTop: number;
		offsetWidth: number;
		scrollHeight: number;
		getBoundingClientRect: () => { width: number; height: number };
	},
	viewport: { width: number; height: number },
	margin = 8,
): void {
	const prevScrollTop = listEl.scrollTop;
	listEl.style.position = "fixed";
	listEl.style.left = "0px";
	listEl.style.top = "0px";
	listEl.style.maxHeight = "";
	const boxRect = boxEl.getBoundingClientRect();
	const listRect = listEl.getBoundingClientRect();
	const width = Math.max(listRect.width, listEl.offsetWidth || 0);
	const height = Math.max(listRect.height, listEl.scrollHeight || 0);
	const placed = placeFinderList(
		{ left: boxRect.left, top: boxRect.top, bottom: boxRect.bottom },
		{ width, height },
		viewport,
		margin,
	);
	listEl.style.maxHeight = `${placed.maxHeight}px`;
	listEl.style.overflowY = "auto";
	const finalWidth = Math.max(listEl.getBoundingClientRect().width, listEl.offsetWidth || 0);
	const finalLeft =
		finalWidth > width
			? Math.round((boxRect.left + clampFinderListOffset(boxRect.left, finalWidth, viewport.width, margin)) * 100) / 100
			: placed.left;
	listEl.style.left = `${finalLeft}px`;
	listEl.style.top = `${placed.top}px`;
	if (prevScrollTop > 0) listEl.scrollTop = prevScrollTop;
}

/**
 * Attaches viewport resize, external capture-phase scroll (ignoring scrolls originating inside
 * the dropdown itself so `scrollTop` is never reset — `P3-1`), and `ResizeObserver` tracking
 * on the anchor and enclosing toolbar/center containers (so sidebar toggles like `Ctrl+B`
 * reposition the portaled list immediately — `P3-2`).
 */
export function bindFinderViewportTracking(opts: {
	getBox: () => Element | undefined;
	getList: () => Element | undefined;
	reposition: () => void;
}): () => void {
	if (typeof window === "undefined") return () => {};
	const onResize = () => opts.reposition();
	const onScroll = (e: Event) => {
		const list = opts.getList();
		if (list && (e.target === list || (typeof Node !== "undefined" && e.target instanceof Node && list.contains(e.target)))) return;
		opts.reposition();
	};
	window.addEventListener("resize", onResize);
	window.addEventListener("scroll", onScroll, true);

	let ro: ResizeObserver | undefined;
	const box = opts.getBox();
	if (typeof ResizeObserver !== "undefined" && box) {
		const targets = new Set<Element>();
		for (const el of [
			box,
			box.parentElement,
			box.closest?.(".graph-bar") ?? null,
			box.closest?.(".plan-topbar") ?? null,
			box.closest?.(".center") ?? null,
		]) {
			if (el) targets.add(el);
		}
		if (targets.size > 0) {
			ro = new ResizeObserver(() => opts.reposition());
			for (const el of targets) ro.observe(el);
		}
	}
	return () => {
		window.removeEventListener("resize", onResize);
		window.removeEventListener("scroll", onScroll, true);
		ro?.disconnect();
	};
}

export function Finder(props: {
	choices: readonly Choice[];
	/** What the box is for, read out and shown on hover. */
	label: string;
	title: string;
	placeholder: string;
	/** What to say when nothing matches what was typed. */
	none: (typed: string) => string;
	onChoose: (id: string) => void;
	/** Exposes a focus callback for canvas Ctrl+F shortcuts. */
	onRef?: (focus: (() => void) | undefined) => void;
	/** Called when Escape is pressed on an already-empty box to return focus cleanly. */
	onEscape?: () => void;
}) {
	const listId = createUniqueId();
	const [text, setText] = createSignal("");
	const [at, setAt] = createSignal(0);
	const [open, setOpen] = createSignal(false);
	let boxEl: HTMLSpanElement | undefined;
	let listEl: HTMLUListElement | undefined;
	let inputEl: HTMLInputElement | undefined;
	let focusOnDraw = false;
	const focusBox = (el: HTMLInputElement) => {
		el.focus();
		el.select();
	};
	const show = () => {
		if (inputEl?.isConnected) return focusBox(inputEl);
		focusOnDraw = true;
		setOpen(true);
	};
	props.onRef?.(show);
	onCleanup(() => {
		boxEl = undefined;
		listEl = undefined;
		inputEl = undefined;
		props.onRef?.(undefined);
	});
	const found = createMemo(() => matching(props.choices, text()));
	const here = () => Math.min(at(), found().length - 1);
	const reposition = () => {
		if (!listEl || !boxEl || typeof window === "undefined") return;
		positionFinderElement(boxEl, listEl as any, { width: window.innerWidth, height: window.innerHeight }, 8);
	};
	createEffect(
		() => (text().trim() ? `${found().length}\0${found().map((c) => `${c.name}\t${c.where}`).join("\n")}` : ""),
		(sig) => {
			if (!sig) {
				listEl = undefined;
				return;
			}
			const stopTracking = bindFinderViewportTracking({
				getBox: () => boxEl,
				getList: () => listEl,
				reposition,
			});
			onFlush(() => reposition());
			return stopTracking;
		},
	);
	const choose = (id: string) => {
		setText("");
		props.onChoose(id);
	};
	return (
		<span class="graph-find-box" ref={boxEl}>
			<Show
				when={open()}
				fallback={
					<button
						type="button"
						class="graph-find-open"
						aria-label={props.label}
						title={props.title}
						onClick={show}
					>
						<Icon name="search" />
					</button>
				}
			>
				<input
					ref={(el) => {
						inputEl = el;
						if (!focusOnDraw) return;
						focusOnDraw = false;
						queueMicrotask(() => el.isConnected && focusBox(el));
					}}
					class="graph-find"
					type="search"
					role="combobox"
					aria-label={props.label}
					aria-expanded={found().length > 0 ? "true" : "false"}
					aria-controls={listId}
					aria-autocomplete="list"
					aria-activedescendant={found().length ? `${listId}-${here()}` : undefined}
					title={props.title}
					placeholder={props.placeholder}
					autocomplete="off"
					spellcheck="false"
					value={text()}
					onInput={(e) => (setText(e.currentTarget.value), setAt(0))}
					onBlur={() => (setText(""), setOpen(false))}
					onKeyDown={(e) => {
						if (e.isComposing || e.keyCode === 229) return;
						const list = found();
						if (e.key === "ArrowDown" || e.key === "ArrowUp") {
							e.preventDefault();
							if (list.length) setAt((now) => (Math.min(now, list.length - 1) + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
						} else if (e.key === "Enter") {
							e.preventDefault();
							const pick = list[here()];
							if (pick) choose(pick.id);
						} else if (e.key === "Escape") {
							if (text()) {
								// The first Escape empties the box; it is not the view's Escape yet.
								e.preventDefault();
								e.stopPropagation();
								setText("");
							} else {
								e.preventDefault();
								e.stopPropagation();
								inputEl?.blur();
								props.onEscape?.();
							}
						}
					}}
				/>
			</Show>
			<Show when={text().trim()}>
				<Portal>
					<ul
						class="graph-find-list"
						ref={(el) => {
							listEl = el;
							reposition();
						}}
						id={listId}
						role="listbox"
						aria-label="What matches"
						onMouseDown={(e) => e.preventDefault()}
					>
						<For each={found()} fallback={<li class="none">{props.none(text().trim())}</li>}>
							{(c, i) => (
								// The pointer chooses on its way down, before the box loses the keyboard and the list goes.
								<li id={`${listId}-${i()}`} role="option" aria-selected={i() === here() ? "true" : "false"} class={{ on: i() === here() }} onMouseDown={(e) => (e.preventDefault(), choose(c.id))} onMouseEnter={() => setAt(i())}>
									<span class="label">{c.name}</span>
									<span class="hint">{c.where}</span>
								</li>
							)}
						</For>
					</ul>
				</Portal>
			</Show>
		</span>
	);
}
