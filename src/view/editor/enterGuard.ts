// Guards code and prose editors against a stray newline after Enter in another
// control (Monaco's F2 rename box, QuickPick, or a dialog) moves focus back to
// the editor before the browser's trailing `beforeinput` / `keypress` arrives.
//
// In Chromium with EditContext enabled (Monaco 0.58's default), NativeEditContext
// inserts `\n` on `beforeinput` (`insertParagraph` / `insertLineBreak`) directly
// on `.native-edit-context` without checking `defaultPrevented`. When Enter in
// `.rename-input` or QuickPick shifts focus to the editor synchronously (or in
// a microtask), the trailing `beforeinput` splits the line under the cursor.

/** Window after an outside Enter during which a stray editor newline is dropped. */
export const STRAY_ENTER_WINDOW_MS = 160;

type ElementLike = {
	closest?: (selector: string) => unknown;
	matches?: (selector: string) => boolean;
	parentElement?: ElementLike | null;
};

function targetElement(target: EventTarget | null): ElementLike | null {
	if (!target || typeof target !== "object") return null;
	const node = target as ElementLike;
	if (typeof node.closest === "function") return node;
	const parent = node.parentElement;
	return parent && typeof parent.closest === "function" ? parent : null;
}

/**
 * True when `target` is a Monaco or CodeMirror text-input surface that accepts
 * typed newlines — never Monaco's rename box, find widget, or an embedded cell.
 */
export function isEditorInputTarget(target: EventTarget | null): boolean {
	const el = targetElement(target);
	if (!el || typeof el.closest !== "function") return false;
	if (el.closest(".rename-box, .rename-input, .find-widget, .cm-panels, .cm-md-table-wrap, .cm-callout-widget")) return false;
	if (el.closest(".native-edit-context")) return true;
	if (el.closest(".monaco-editor") && typeof el.matches === "function" && el.matches("textarea.inputarea, textarea.ime-text-area")) return true;
	if (el.closest(".cm-content")) return true;
	return false;
}

/** True when a `beforeinput` event would insert a newline or paragraph break. */
export function isLineBreakBeforeInput(e: Pick<InputEvent, "inputType" | "data">): boolean {
	return e.inputType === "insertLineBreak" || e.inputType === "insertParagraph" || e.data === "\n" || e.data === "\r";
}

/**
 * Installs capture-phase listeners on `root` (normally `window`) that drop a
 * trailing `beforeinput` / `keypress` newline targeting an editor text surface
 * right after `keydown(Enter)` fired outside any editor text surface.
 *
 * A genuine `keydown(Enter)` directly on an editor text surface disarms the
 * guard immediately so fast typing right after a rename or jump is never lost.
 */
export function installEditorEnterGuard(
	root: Pick<EventTarget, "addEventListener" | "removeEventListener">,
	now: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
): () => void {
	let suppressUntil = 0;

	const onKeyDown = (event: Event) => {
		const e = event as KeyboardEvent;
		if (e.isComposing || e.keyCode === 229) return;
		if (e.key !== "Enter") return;
		if (isEditorInputTarget(e.target)) {
			suppressUntil = 0;
		} else {
			suppressUntil = now() + STRAY_ENTER_WINDOW_MS;
		}
	};

	const onBeforeInput = (event: Event) => {
		if (now() >= suppressUntil) return;
		const e = event as InputEvent;
		if (!isLineBreakBeforeInput(e)) return;
		if (!isEditorInputTarget(e.target)) return;
		e.preventDefault();
		e.stopImmediatePropagation?.();
	};

	const onKeyPress = (event: Event) => {
		if (now() >= suppressUntil) return;
		const e = event as KeyboardEvent;
		if (e.key !== "Enter") return;
		if (!isEditorInputTarget(e.target)) return;
		e.preventDefault();
		e.stopImmediatePropagation?.();
	};

	root.addEventListener("keydown", onKeyDown, true);
	root.addEventListener("beforeinput", onBeforeInput, true);
	root.addEventListener("keypress", onKeyPress, true);
	return () => {
		root.removeEventListener("keydown", onKeyDown, true);
		root.removeEventListener("beforeinput", onBeforeInput, true);
		root.removeEventListener("keypress", onKeyPress, true);
	};
}
