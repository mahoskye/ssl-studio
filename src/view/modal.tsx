// One wrapper for every modal: the dialogs, the quick pick, Settings and the
// style profile. It names the dialog, takes the keyboard when it opens and
// gives it back when it closes, keeps Tab inside, closes on Escape or a click
// on the overlay, and makes the rest of the app inert meanwhile.
// First, so that a key that waits is seen by no other listener.
import "./typedAhead";
import { createSignal, onSettled } from "solid-js";
import { dynamic, Portal, type JSX } from "@solidjs/web";
import { bringKeyboardTo, keyboardPlace } from "./keyboardHome";
import { rowMenuOpen } from "./panels/RowMenu";

type Open = {
	overlay: () => HTMLElement | undefined;
	dialog: () => HTMLElement | undefined;
	/** A list to pick from: "all commands" and "go to file" take its place, as in VS Code. */
	list: () => boolean;
	close: () => void;
	key: (e: KeyboardEvent) => boolean | void;
};

/** The open modals, the one on top last. */
const stack: Open[] = [];
const [depth, setDepth] = createSignal(0);

/** True while a modal is open. The keymap stands down: only the modal's own keys work. */
export const modalOpen = () => depth() > 0;

/** Active MenuBar dropdowns and floating `<Menu>` popups, tracked by owner token so global shortcuts stand down while any menu is open (`C3-5`, `C3-9`). */
const openMenuTokens = new Set<symbol>();
const [openMenuCount, setOpenMenuCount] = createSignal(0);
export function setMenuPopupOpen(token: symbol, isOpen: boolean) {
	if (isOpen) {
		if (!openMenuTokens.has(token)) {
			openMenuTokens.add(token);
			setOpenMenuCount(openMenuTokens.size);
		}
	} else if (openMenuTokens.delete(token)) {
		setOpenMenuCount(openMenuTokens.size);
	}
}
/** True while a `RowMenu`, `MenuBar` dropdown, or floating `<Menu>` popup is open. */
export const anyMenuOpen = () => {
	void openMenuCount();
	return rowMenuOpen() || openMenuTokens.size > 0;
};

let focusFallback: () => void = () => {};
/** Where the keyboard goes on close when what had it before is gone: the active editor. */
export const setFocusFallback = (focus: () => void) => (focusFallback = focus);

let lentBy: (has: HTMLElement) => HTMLElement | null = (has) => has;
/** The menu bar only borrows the keyboard: a dialog opened from it gives it back to what the bar had it from. */
export const setKeyboardLender = (find: typeof lentBy) => (lentBy = find);

let paletteFor: (e: KeyboardEvent) => (() => void) | null = () => null;
/** Which of the app's own lists at the top of the window (all commands, go to file) a key opens. */
export const setPaletteKeys = (find: typeof paletteFor) => (paletteFor = find);

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
const focusable = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);

/** Tab and Shift+Tab go round inside the dialog, never out to the page behind. */
function keepInside(e: KeyboardEvent, dialog: HTMLElement) {
	const items = focusable(dialog);
	const first = items[0];
	const last = items[items.length - 1];
	const active = document.activeElement;
	if (!first || !last) {
		e.preventDefault();
		dialog.focus();
	} else if (!dialog.contains(active) || (e.shiftKey && (active === first || active === dialog))) {
		e.preventDefault();
		(e.shiftKey ? last : first).focus();
	} else if (!e.shiftKey && active === last) {
		e.preventDefault();
		first.focus();
	}
}

/** Keys yielded to an open RowMenu above a modal (including ArrowLeft/ArrowRight for submenu navigation). */
export const ROW_MENU_MODAL_KEYS: readonly string[] = ["Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Enter", "Tab"];

/** What a key does while a modal is open. The one on top sees it first. */
export function modalKey(e: KeyboardEvent) {
	if (e.isComposing || e.keyCode === 229) return;
	const top = stack[stack.length - 1];
	if (!top) return;
	// A menu opened over the dialog (a right-click in one of its boxes) has the keys while it is open: Escape shuts
	// the menu, not the dialog under it.
	// Only the keys the menu uses. Tab is one of them: it shuts the menu and moves nothing, in a dialog as elsewhere.
	if (rowMenuOpen() && ((e.target instanceof Element && e.target.closest(".row-menu")) || ROW_MENU_MODAL_KEYS.includes(e.key))) return;
	if (top.key(e)) return;
	// What is typed next was typed into the list that is open, and Enter took what that found.
	const palette = top.list() ? paletteFor(e) : null;
	if (palette) {
		e.preventDefault();
		e.stopImmediatePropagation();
		top.close();
		palette();
		return;
	}
	if (e.key === "Escape") {
		e.preventDefault();
		e.stopImmediatePropagation();
		top.close();
	} else if (e.key === "Tab") {
		const dialog = top.dialog();
		if (dialog) keepInside(e, dialog);
	} else if (e.key === "Enter") {
		// A click on a dialog's own padding leaves the focus on the dialog, where
		// Enter would do nothing. It still means the dialog's default button.
		const dialog = top.dialog();
		const on = e.target as HTMLElement | null;
		if (dialog instanceof HTMLFormElement && on && dialog.contains(on) && !on.closest("button, input, textarea, select, a[href], [contenteditable], [role=option]")) {
			e.preventDefault();
			dialog.requestSubmit();
		}
	}
}

// One listener for all modals, ahead of the keymap's (commands.ts) and of
// anything in the page.
if (typeof window !== "undefined") window.addEventListener("keydown", modalKey, true);

const KEEP_INTERACTIVE_SELECTOR = ".row-menu-host, .row-menu-shade, .toasts";

function isRowMenuPortalWrapper(el: HTMLElement): boolean {
	for (const child of el.children) {
		if (child instanceof HTMLElement && child.classList.contains("row-menu-host")) return true;
	}
	return false;
}

function isolateNode(el: HTMLElement, activeOverlay: HTMLElement, made: HTMLElement[]) {
	if (el === activeOverlay || el.contains(activeOverlay)) return;
	if (el.matches(KEEP_INTERACTIVE_SELECTOR) || isRowMenuPortalWrapper(el)) return;
	if (el.querySelector(KEEP_INTERACTIVE_SELECTOR)) {
		for (const child of el.children) {
			if (child instanceof HTMLElement) isolateNode(child, activeOverlay, made);
		}
		return;
	}
	if (!el.inert) {
		el.inert = true;
		made.push(el);
	}
}

/**
 * Makes everything outside `overlay` inert up to `document.body`, skipping
 * `.row-menu-host`, `.row-menu-shade`, and `.toasts` so context menus inside
 * dialogs and toast notifications remain interactive. Returns the elements made inert.
 */
export function isolateOutsideOverlay(overlay: HTMLElement): HTMLElement[] {
	const made: HTMLElement[] = [];
	if (typeof document === "undefined" || !document.body) return made;
	for (let node: HTMLElement | null = overlay; node && node !== document.body; node = node.parentElement) {
		for (const sibling of node.parentElement?.children ?? []) {
			if (sibling !== node && sibling instanceof HTMLElement) {
				isolateNode(sibling, overlay, made);
			}
		}
	}
	return made;
}

let isolated: HTMLElement[] = [];

function syncIsolation() {
	for (const el of isolated) el.inert = false;
	isolated = [];
	const topOverlay = stack[stack.length - 1]?.overlay();
	if (!topOverlay || !topOverlay.isConnected) return;
	isolated = isolateOutsideOverlay(topOverlay);
}

export function Modal(props: {
	/** The dialog's own classes: "dialog", "dialog settings", "quickpick". */
	class: string;
	/** Near the top of the window, as the quick pick is, not centred. */
	top?: boolean;
	/**
	 * Asked of the person: a question or a pick. It is drawn over the notices, and only its shade under them, so no
	 * notice covers it and a notice beside it is still read and dismissed. A sheet the person works in (Settings, the
	 * style profile) is not asked: it stays under the notices, since one raised from it must not be lost behind it.
	 */
	asked?: boolean;
	/** The id of the visible title; or `label` when there is none. */
	labelledBy?: string;
	label?: string;
	/** Escape, or a click on the overlay. */
	onClose: () => void;
	/** Makes the dialog a form: Enter in an input submits it. */
	onSubmit?: (e: SubmitEvent) => void;
	/** A key the modal wants before Escape and Tab get their usual meaning; true says it was handled. */
	onKey?: (e: KeyboardEvent) => boolean | void;
	children: JSX.Element;
}) {
	let previous: HTMLElement | null = null;
	let place: ReturnType<typeof keyboardPlace> | null = null;
	let overlay: HTMLDivElement | undefined;
	let dialog: HTMLElement | undefined;
	const entry: Open = { overlay: () => overlay, dialog: () => dialog, list: () => Boolean(props.top && props.asked), close: () => props.onClose(), key: (e) => props.onKey?.(e) };

	onSettled(() => {
		// Capture what had the keyboard after any outgoing modal's cleanup has restored focus, right before this modal takes it.
		previous = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? lentBy(document.activeElement) : null;
		place = previous && previous !== document.body ? keyboardPlace(previous) : null;
		stack.push(entry);
		setDepth(stack.length);
		syncIsolation();
		// The element marked `data-autofocus`, else the first control, else the dialog itself.
		const target = dialog?.querySelector<HTMLElement>("[data-autofocus]") ?? (dialog && focusable(dialog)[0]) ?? dialog;
		target?.focus();
		if (target instanceof HTMLInputElement && target.dataset.autofocus === "select") target.select();
		return () => {
			const at = stack.indexOf(entry);
			const wasTop = at === stack.length - 1;
			const containedFocus = Boolean(overlay && typeof document !== "undefined" && overlay.contains(document.activeElement));
			if (at >= 0) stack.splice(at, 1);
			setDepth(stack.length);
			syncIsolation();
			if (!wasTop && !containedFocus) return;
			// Back to what had the keyboard, without a scroll: a document that is longer than its window went to its top. When that was document.body, is gone, or cannot take it, the underlying modal or center fallback (I-02 / P2-2).
			if (previous && previous !== document.body && previous.isConnected && !previous.closest("[inert]")) previous.focus({ preventScroll: true });
			if (!previous || previous === document.body || (typeof document !== "undefined" && document.activeElement !== previous)) {
				const nextTop = stack[stack.length - 1]?.dialog();
				if (nextTop && nextTop.isConnected) nextTop.focus();
				else if (!place || !bringKeyboardTo(place)) focusFallback();
			}
		};
	});

	const DialogTag = dynamic(() => (props.onSubmit ? "form" : "div") as "div");

	const renderDialog = () => (
		<DialogTag
			ref={(el: HTMLElement) => {
				dialog = el;
			}}
			class={props.class}
			role="dialog"
			aria-modal="true"
			aria-labelledby={props.labelledBy}
			aria-label={props.labelledBy ? undefined : props.label}
			tabindex="-1"
			onSubmit={(e: SubmitEvent) => props.onSubmit?.(e)}
		>
			{props.children}
		</DialogTag>
	);

	// What is asked comes in two layers with the notices between them: the shade, which takes the click that closes,
	// and over the notices the place the dialog stands in, which lets a click through to whatever is beside the dialog.
	// The two share a wrapper that is given no position and no layer of its own, so each takes its own place among the
	// app's layers; it is the wrapper that the rest of the app is made inert around.
	const renderOverlay = () =>
		props.asked ? (
			<div class="overlay-asked" ref={overlay}>
				<div
					class="overlay-shade"
					onMouseDown={(e) => {
						e.preventDefault();
						props.onClose();
					}}
				/>
				<div class={["overlay", "asked", { top: props.top }]}>{renderDialog()}</div>
			</div>
		) : (
			<div
				class={["overlay", { top: props.top }]}
				ref={overlay}
				onMouseDown={(e) => {
					if (e.target === e.currentTarget) {
						e.preventDefault();
						props.onClose();
					}
				}}
			>
				{renderDialog()}
			</div>
		);

	return typeof document !== "undefined" && document.body ? <Portal mount={document.body}>{renderOverlay()}</Portal> : renderOverlay();
}
