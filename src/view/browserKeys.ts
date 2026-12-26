// The keys that are the browser's, which the desktop app has no use for.
//
// The page of the desktop app is shown by the system's browser part, and on Windows that part brings a browser's
// keys: F5 loaded the whole app again, F12 opened developer tools over it and Ctrl+J a list of downloads. They reach
// the page first, and are the browser's only when the page leaves them.

type Press = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** Keys the browser part acts on by itself, by name: "ctrl+shift+i". Keys that edit text are not among them. */
const BROWSER_KEYS = new Set([
	"f3", "shift+f3", "f5", "ctrl+f5", "shift+f5", "f6", "shift+f6", "f7", "f11", "f12",
	"ctrl+d", "ctrl+e", "ctrl+f", "ctrl+g", "ctrl+shift+g", "ctrl+h", "ctrl+j", "ctrl+k", "ctrl+l", "ctrl+m", "ctrl+n", "ctrl+o", "ctrl+p", "ctrl+r", "ctrl+s", "ctrl+t", "ctrl+u", "ctrl+w",
	"ctrl+shift+b", "ctrl+shift+c", "ctrl+shift+i", "ctrl+shift+j", "ctrl+shift+k", "ctrl+shift+m", "ctrl+shift+n", "ctrl+shift+o", "ctrl+shift+p", "ctrl+shift+r", "ctrl+shift+s", "ctrl+shift+t", "ctrl+shift+u", "ctrl+shift+y",
	"ctrl+=", "ctrl++", "ctrl+shift+=", "ctrl+shift++", "ctrl+-", "ctrl+shift+-", "ctrl+shift+_", "ctrl+0",
	"alt+arrowleft", "alt+arrowright", "alt+home",
	"browserback", "browserforward", "browserrefresh", "browsersearch", "browserhome", "browserfavorites",
]);

export const isBrowserKey = (e: Press): boolean => !e.metaKey && BROWSER_KEYS.has(`${e.ctrlKey ? "ctrl+" : ""}${e.altKey ? "alt+" : ""}${e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`);

/** Leaves the browser part nothing of its own to do on those keys, and on Ctrl and the wheel. */
export function keepBrowserKeysOut(on: Window): () => void {
	const last = (e: KeyboardEvent) => {
		if (isBrowserKey(e)) e.preventDefault();
	};
	// A part of the app that keeps a key to itself keeps it from the browser too: such a press never comes to `last`.
	const first = (e: KeyboardEvent) => {
		if (!isBrowserKey(e)) return;
		for (const stop of ["stopPropagation", "stopImmediatePropagation"] as const) {
			const real = e[stop].bind(e);
			e[stop] = () => {
				e.preventDefault();
				real();
			};
		}
	};
	// The size of the text is a setting here (Ctrl+= and Ctrl+-). The browser's own zoom had no way back.
	const wheel = (e: WheelEvent) => {
		if (e.ctrlKey) e.preventDefault();
	};
	on.addEventListener("keydown", first, true);
	on.addEventListener("keydown", last);
	on.addEventListener("wheel", wheel, { passive: false });
	return () => {
		on.removeEventListener("keydown", first, true);
		on.removeEventListener("keydown", last);
		on.removeEventListener("wheel", wheel);
	};
}

/**
 * Alt pressed and let go by itself goes to the menu bar, as in VS Code on Windows, and a second time comes back.
 *
 * Left alone it is Windows' own key for the window's system menu. That menu has nothing to show here and waits for a
 * key all the same: the window stood still, and the next key typed was lost.
 */
export function altForTheMenuBar(on: Window, toMenuBar: () => void): () => void {
	let alone = false;
	const down = (e: KeyboardEvent) => {
		alone = e.key === "Alt" && !e.ctrlKey && !e.shiftKey && !e.metaKey && (alone || !e.repeat);
		if (e.key === "Alt") e.preventDefault();
	};
	const up = (e: KeyboardEvent) => {
		if (e.key !== "Alt") return;
		e.preventDefault();
		if (alone) toMenuBar();
		alone = false;
	};
	// Alt with a click (another cursor), and Alt+Tab, which takes the window away while Alt is down.
	const other = () => {
		alone = false;
	};
	on.addEventListener("keydown", down, true);
	on.addEventListener("keyup", up, true);
	on.addEventListener("mousedown", other, true);
	on.addEventListener("blur", other);
	return () => {
		on.removeEventListener("keydown", down, true);
		on.removeEventListener("keyup", up, true);
		on.removeEventListener("mousedown", other, true);
		on.removeEventListener("blur", other);
	};
}

/** What Ctrl+A chooses the text of when the keyboard is in it: a field, an editor, or something that is there to be read. */
const HAS_TEXT = "input, textarea, select, [contenteditable=''], [contenteditable='true'], .monaco-editor, .xterm";

/**
 * Ctrl+A with the keyboard on a button or on nothing. The browser part then marks every word of the window, menus and
 * status bar and all. A list or an editor that has the key for itself has had it before this.
 */
export function noSelectingTheWindow(on: Window): () => void {
	const press = (e: KeyboardEvent) => {
		if (e.defaultPrevented || e.key.toLowerCase() !== "a" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
		const at = e.target as Element | null;
		if (at?.closest?.(HAS_TEXT)) return;
		e.preventDefault();
		// A part that is there to be read and has the keyboard (a log, a rendered document) is chosen by itself.
		const read = at?.closest?.("[role='log'], [role='document'], pre[tabindex]");
		if (read) on.getSelection()?.selectAllChildren(read);
	};
	on.addEventListener("keydown", press);
	return () => on.removeEventListener("keydown", press);
}
