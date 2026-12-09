// Resizable SplitView sash (pointer drag, keyboard step, double-click/Home reset)
// and shared snap-hide / snap-maximize drag state controller (`C3-10`, `C3-P2-1`).
// Unmounting or resetting the workspace mid-drag cancels cleanly without committing
// `onDragEnd`, while invoking `onDragCancel` so transient snap previews never stick.
import { createSignal, onCleanup } from "solid-js";
import { dragBottomPanel, dragHorizontalPanel } from "./layout";
import { onWorkspaceFullReset, workspaceResetEpoch } from "./state";

/**
 * Reactive controller for `<Splitter>` pointer drag lifecycle (`C3-10`, `C3-P2-1`).
 * Normal `mouseup`/`blur` invokes `onDragEnd`; unmount or `onWorkspaceFullReset`
 * tears down listeners & body styles and invokes `onDragCancel` (never `onDragEnd`).
 */
export function createSplitterDragController(props: {
	axis: "x" | "y";
	onDragStart?: () => void;
	onDragDelta: (totalDelta: number) => void;
	onDragEnd?: () => void;
	onDragCancel?: () => void;
}) {
	const [dragging, setDragging] = createSignal(false);
	let cancelDrag: (() => void) | null = null;
	onCleanup(() => cancelDrag?.());
	onCleanup(onWorkspaceFullReset(() => cancelDrag?.()));
	const beginDrag = (origin: number) => {
		cancelDrag?.();
		const prevCursor = document.body.style.cursor;
		const prevSelect = document.body.style.userSelect;
		document.body.style.cursor = props.axis === "x" ? "col-resize" : "row-resize";
		document.body.style.userSelect = "none";
		setDragging(true);
		props.onDragStart?.();
		const move = (e: MouseEvent) => {
			const now = props.axis === "x" ? e.clientX : e.clientY;
			props.onDragDelta(now - origin);
		};
		const teardown = (cancelled: boolean) => {
			window.removeEventListener("mousemove", move);
			window.removeEventListener("mouseup", finish);
			window.removeEventListener("blur", finish);
			document.body.style.cursor = prevCursor;
			document.body.style.userSelect = prevSelect;
			setDragging(false);
			cancelDrag = null;
			if (cancelled) props.onDragCancel?.();
		};
		const finish = () => {
			teardown(false);
			props.onDragEnd?.();
		};
		const cancel = () => teardown(true);
		cancelDrag = cancel;
		window.addEventListener("mousemove", move);
		window.addEventListener("mouseup", finish);
		window.addEventListener("blur", finish);
		return { finish, cancel };
	};
	return { dragging, beginDrag, cancel: () => cancelDrag?.() };
}

/**
 * Shared VS Code sash snap-hide / snap-maximize controller used by `App.tsx`
 * and verified directly in behavioral Solid 2.0.3 tests (`C3-P2-1`).
 */
export function createSashSnapController(hooks: {
	getHorizontalContext: () => { left: number; right: number; usable: number };
	getBottomContext: () => { savedHeight: number; centerHeight: number; splitterHeight: number; wasMaximized: boolean };
	setWidths: (patch: { leftWidth?: number; rightWidth?: number }) => void;
	setBottomHeight: (height: number) => void;
	commitHideSide: (side: "left" | "right", restoreWidth: number) => void;
	commitHideBottom: (restoreHeight: number) => void;
	commitBottomMaximized: (maximized: boolean, restoreHeight?: number) => void;
}) {
	const [snapHide, setSnapHide] = createSignal<"left" | "right" | "bottom" | null>(null);
	const [snapMaximize, setSnapMaximize] = createSignal<boolean | null>(null);
	let hSnap: { side: "left" | "right"; left: number; right: number; usable: number; epoch: number } | null = null;
	let bSnap: { savedHeight: number; centerHeight: number; splitterHeight: number; wasMaximized: boolean; epoch: number } | null = null;

	const clearAll = () => {
		hSnap = null;
		bSnap = null;
		setSnapHide(null);
		setSnapMaximize(null);
	};
	onCleanup(onWorkspaceFullReset(clearAll));

	const applyHorizontal = (side: "left" | "right", startL: number, startR: number, usable: number, delta: number, allowSnap: boolean) => {
		const res = dragHorizontalPanel(side, startL, startR, usable, delta, allowSnap);
		if (res.collapsed) {
			if ((side === "left" && startR > 0) || (side === "right" && startL > 0)) {
				hooks.setWidths({
					...(side === "left" && startR > 0 ? { rightWidth: startR } : {}),
					...(side === "right" && startL > 0 ? { leftWidth: startL } : {}),
				});
			}
			setSnapHide(side);
			return;
		}
		if (snapHide() === side) setSnapHide(null);
		if (startL > 0 || startR > 0) {
			hooks.setWidths({
				...(startL > 0 ? { leftWidth: res.left } : {}),
				...(startR > 0 ? { rightWidth: res.right } : {}),
			});
		}
	};

	const startHorizontalDrag = (side: "left" | "right") => {
		const ctx = hooks.getHorizontalContext();
		hSnap = { side, ...ctx, epoch: workspaceResetEpoch() };
	};
	const dragHorizontal = (delta: number) => {
		if (!hSnap) return;
		applyHorizontal(hSnap.side, hSnap.left, hSnap.right, hSnap.usable, delta, true);
	};
	const endHorizontalDrag = () => {
		const snap = hSnap;
		hSnap = null;
		if (!snap) return;
		if (snapHide() === snap.side) {
			setSnapHide(null);
			hooks.commitHideSide(snap.side, snap.side === "left" ? snap.left : snap.right);
		}
	};
	const cancelHorizontalDrag = () => {
		const snap = hSnap;
		hSnap = null;
		const wasSnapHidden = snap ? snapHide() === snap.side : false;
		if (snap && wasSnapHidden) setSnapHide(null);
		else if (!snap && (snapHide() === "left" || snapHide() === "right")) setSnapHide(null);
		if (snap && wasSnapHidden && workspaceResetEpoch() === snap.epoch) {
			hooks.setWidths({
				...(snap.side === "left" && snap.left > 0 ? { leftWidth: snap.left } : {}),
				...(snap.side === "right" && snap.right > 0 ? { rightWidth: snap.right } : {}),
			});
		}
	};

	const startBottomDrag = () => {
		bSnap = { ...hooks.getBottomContext(), epoch: workspaceResetEpoch() };
	};
	const dragBottom = (delta: number) => {
		if (!bSnap) return;
		const res = dragBottomPanel(bSnap.savedHeight, bSnap.centerHeight, bSnap.splitterHeight, delta, true, bSnap.wasMaximized);
		if (res.collapsed) {
			setSnapMaximize(false);
			setSnapHide("bottom");
			return;
		}
		if (snapHide() === "bottom") setSnapHide(null);
		if (res.maximized) {
			setSnapMaximize(true);
			return;
		}
		setSnapMaximize(false);
		hooks.setBottomHeight(res.height);
	};
	const endBottomDrag = () => {
		const snap = bSnap;
		const maxNow = snapMaximize();
		bSnap = null;
		setSnapMaximize(null);
		if (!snap) return;
		if (snapHide() === "bottom") {
			setSnapHide(null);
			hooks.commitHideBottom(snap.savedHeight);
			return;
		}
		if (maxNow === true) {
			hooks.commitBottomMaximized(true, snap.savedHeight);
		} else if (maxNow === false) {
			hooks.commitBottomMaximized(false);
		}
	};
	const cancelBottomDrag = () => {
		const snap = bSnap;
		const wasSnapHidden = snapHide() === "bottom";
		bSnap = null;
		setSnapMaximize(null);
		if (wasSnapHidden) setSnapHide(null);
		if (snap && wasSnapHidden && workspaceResetEpoch() === snap.epoch && snap.savedHeight > 0) {
			hooks.setBottomHeight(snap.savedHeight);
		}
	};

	return {
		snapHide,
		snapMaximize,
		applyHorizontal,
		startHorizontalDrag,
		dragHorizontal,
		endHorizontalDrag,
		cancelHorizontalDrag,
		startBottomDrag,
		dragBottom,
		endBottomDrag,
		cancelBottomDrag,
		clearAll,
	};
}

/**
 * The bar between two parts of the window. Dragged with the mouse, or moved
 * with the arrow keys when it has the keyboard; a double-click or Home puts
 * it back where it started.
 */
export function Splitter(props: {
	axis: "x" | "y";
	column?: number;
	extraClass?: string;
	label: string;
	value: number;
	min: number;
	max: number;
	onDragStart?: () => void;
	onDragDelta: (totalDelta: number) => void;
	onDragEnd?: () => void;
	onDragCancel?: () => void;
	onStep: (stepDelta: number) => void;
	onReset: () => void;
}) {
	const drag = createSplitterDragController(props);
	return (
		<div
			class={[
				"splitter",
				props.axis,
				{
					"after-editors": props.column === 5,
					dragging: drag.dragging(),
				},
				props.extraClass,
			]}
			role="separator"
			tabindex={0}
			aria-orientation={props.axis === "x" ? "vertical" : "horizontal"}
			aria-label={props.label}
			aria-valuenow={Math.round(props.value)}
			aria-valuemin={props.min}
			aria-valuemax={props.max}
			title={`${props.label}: drag, or use the arrow keys. Double-click to reset.`}
			style={props.column ? { "grid-column": String(props.column) } : undefined}
			onDblClick={() => props.onReset()}
			onKeyDown={(e) => {
				const step = e.shiftKey ? 64 : 16;
				const map: Record<string, number> = props.axis === "x" ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step };
				const delta = map[e.key];
				if (delta !== undefined) (e.preventDefault(), props.onStep(delta));
				else if (e.key === "Home") (e.preventDefault(), props.onReset());
			}}
			onMouseDown={(start) => {
				if (start.button !== 0) return;
				start.preventDefault();
				drag.beginDrag(props.axis === "x" ? start.clientX : start.clientY);
			}}
		/>
	);
}
