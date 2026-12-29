// What a key press is called, which presses may be shortcuts, and how a
// shortcut is moved from one command to another. No DOM and no app state:
// the keymap in commands.ts and the recorder in Settings.tsx both use it.

/** The fields of a KeyboardEvent this needs; a plain object does for a test. */
export type KeyPress = {
	key: string;
	code?: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
	getModifierState?: (key: string) => boolean;
};

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "NumLock", "ScrollLock", "Fn", "Dead", "Process", "Unidentified"]);
/** An accent that has a key of its own is no accent with Ctrl: the key is then the one that is in its place, as Ctrl+` is. */
const isAccentWithCtrl = (e: KeyPress) => e.key === "Dead" && Boolean(e.ctrlKey || e.metaKey) && !e.altKey;
const ACCENT_PLACES: Record<string, string> = { Backquote: "`", Quote: "'" };
/** A key that is only ever held with another: on its own it is not a shortcut. */
export const isModifierKey = (e: KeyPress) => MODIFIER_KEYS.has(e.key) && !isAccentWithCtrl(e);

const modifiers = (e: KeyPress) => `${e.ctrlKey || e.metaKey ? "ctrl+" : ""}${e.altKey ? "alt+" : ""}${e.shiftKey ? "shift+" : ""}`;

/**
 * The names a press goes by ("ctrl+shift+p"), the preferred one first.
 * A digit key is named by its digit, whatever Shift or the layout makes of
 * it: Ctrl+Shift+0 is "ctrl+shift+0", not "ctrl+shift+)". Not under AltGr,
 * where the key is typing a character.
 */
export function keyNames(e: KeyPress): string[] {
	const raw = modifiers(e) + (e.key === " " ? "space" : ((isAccentWithCtrl(e) && ACCENT_PLACES[e.code ?? ""]) || e.key.toLowerCase()));
	const digit = /^Digit(\d)$/.exec(e.code ?? "")?.[1];
	const typing = e.getModifierState?.("AltGraph") || (e.ctrlKey && e.altKey);
	return digit && e.key !== digit && !typing ? [modifiers(e) + digit, raw] : [raw];
}

/**
 * Platform-aware key names for command matching:
 * - On non-Mac: identical to `keyNames(e)`.
 * - On Mac:
 *   - `Cmd+...` (`metaKey && !ctrlKey`) emits `"cmd+..."` first (so Mac-specific bindings
 *     like `"cmd+-"` coexist cleanly with `"ctrl+-"`) followed by cross-platform `"ctrl+..."` aliases.
 *   - Bare physical `Ctrl+<letter>` (`ctrlKey && !metaKey && !altKey && !shiftKey && /^[a-z]$/i`)
 *     emits `[]` so native macOS Cocoa/Emacs cursor keys (`Ctrl+A/E/K/P/N/B/F/D/H/O/T/W`)
 *     are never hijacked by `Cmd`-intended shortcuts. A letter in `MAC_PHYSICAL_CTRL_KEYS` is the other way round:
 *     Ctrl+G is the window's, and Cmd+G and Shift+Cmd+G go by no second name, so that the editor finds with them.
 *   - Ctrl and Cmd held together emit `[]` (`editorKeyOfBoth` names them): no command of the window has such a key, and read as `Ctrl` alone
 *     Ctrl+Cmd+G ("select all occurrences" in the editor) opened "Go to line", which took what was typed next.
 *   - Other physical `Ctrl+...` chords (`Ctrl+-`, `Ctrl+Shift+-`, `Ctrl+Tab`, `Ctrl+PageUp`)
 *     emit `keyNames(e)` (`"ctrl+..."`).
 */
export function keyNamesForPlatform(e: KeyPress, mac: boolean): string[] {
	if (!mac) return keyNames(e);
	if (e.metaKey && !e.ctrlKey) {
		const base = keyNames(e);
		const cmd = base.map((name) => name.replace(/^ctrl\+/, "cmd+"));
		return [...cmd, ...base.filter((name) => !(MAC_PHYSICAL_CTRL_KEYS.has(name) && /\+[a-z]$/.test(name)))];
	}
	if (e.ctrlKey && !e.metaKey && MAC_PHYSICAL_CTRL_KEYS.has(keyNames(e)[0]!)) return keyNames(e);
	if (e.ctrlKey && (e.metaKey || (!e.altKey && !e.shiftKey && /^[a-z]$/i.test(e.key)))) return [];
	return keyNames(e);
}

/**
 * The name of a press with both Ctrl and Cmd held on a Mac: "cmd+ctrl+g". Only the code editor has such keys, some of them
 * from the start, and takes one that a person records.
 */
export function editorKeyOfBoth(e: KeyPress, mac: boolean): string | undefined {
	if (!mac || !e.ctrlKey || !e.metaKey) return;
	return keyNames({ key: e.key, code: e.code, ctrlKey: true, metaKey: false, altKey: e.altKey, shiftKey: e.shiftKey })[0]!.replace(/^ctrl\+/, "cmd+ctrl+");
}

/**
 * On a Mac, Option and a letter type another character (Option+C is "ç"), and the press is named by it: a key
 * written by its letter ("alt+c") would never be the press. These are the names the press has by the letter on
 * the key, for the lists whose keys are written that way; none where the press is named by its letter already.
 */
export function keyNamesByLetter(e: KeyPress, mac: boolean): string[] {
	if (!mac || !e.altKey) return [];
	const letter = /^Key([A-Z])$/.exec(e.code ?? "")?.[1]?.toLowerCase();
	if (!letter || e.key.toLowerCase() === letter) return [];
	return keyNamesForPlatform({ key: letter, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey }, mac);
}

/**
 * The name a press is saved by in a list whose keys are written once for every system, with "ctrl" where a Mac
 * holds Cmd (Markdown's keys): the press's first name, and on a Mac its name by Ctrl and by the letter on the key,
 * so that the key recorded is the key the list would have named.
 */
export function sharedKeyName(e: KeyPress, mac: boolean): string | undefined {
	const names = keyNamesForPlatform(e, mac);
	if (!mac) return names[0];
	const all = [...keyNamesByLetter(e, mac), ...names];
	return all.find((name) => name.startsWith("ctrl+")) ?? all[0];
}

type Parsed = { cmd: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string };
function parse(name: string): Parsed {
	const out: Parsed = { cmd: false, ctrl: false, alt: false, shift: false, key: name };
	for (const mod of ["cmd", "ctrl", "alt", "shift"] as const) {
		if (out.key.startsWith(mod + "+") && out.key.length > mod.length + 1) {
			out[mod] = true;
			out.key = out.key.slice(mod.length + 1);
		}
	}
	return out;
}

const KEY_LABELS: Record<string, string> = Object.assign(Object.create(null), {
	pagedown: "PageDown",
	pageup: "PageUp",
	arrowup: "Up",
	arrowdown: "Down",
	arrowleft: "Left",
	arrowright: "Right",
	escape: "Esc",
	space: "Space",
});

/** "ctrl+shift+p" as it is shown: "Ctrl+Shift+P". */
export function displayKey(name: string): string {
	const p = parse(name);
	const key = Object.hasOwn(KEY_LABELS, p.key) ? KEY_LABELS[p.key]! : p.key.charAt(0).toUpperCase() + p.key.slice(1);
	return `${p.cmd ? "Cmd+" : ""}${p.ctrl ? "Ctrl+" : ""}${p.alt ? "Alt+" : ""}${p.shift ? "Shift+" : ""}${key}`;
}

/** True when running on macOS/iOS, evaluated dynamically so platform changes in tests take effect immediately. */
export const isMacPlatform = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

export const isWindowsPlatform = (): boolean => typeof navigator !== "undefined" && /^Win/.test(navigator.platform ?? "");

/**
 * Cross-platform shell chords that stay on the physical `Ctrl` key on macOS
 * (Go Back/Forward, MRU/tab cycling, integrated Terminal toggle, and the two whose
 * letter with `Cmd` finds the next match and the one before, ADR 0133) rather than
 * translating to `Cmd` in shortcut hints (C3-Q1 Option A).
 */
export const MAC_PHYSICAL_CTRL_KEYS: ReadonlySet<string> = new Set([
	"ctrl+-",
	"ctrl+shift+-",
	"ctrl+shift+_",
	"ctrl+tab",
	"ctrl+shift+tab",
	"ctrl+pageup",
	"ctrl+pagedown",
	"ctrl+shift+pageup",
	"ctrl+shift+pagedown",
	"ctrl+`",
	"ctrl+shift+`",
	"ctrl+shift+~",
	"ctrl+g",
	"ctrl+shift+g",
]);

/**
 * Formats a stored key spec for display on the active platform (`C3-Q1` Option A):
 * on macOS, cross-platform `"ctrl+..."` bindings (dispatched via `Cmd`) render as `"Cmd+..."`,
 * while physical-Ctrl chords (`MAC_PHYSICAL_CTRL_KEYS`) remain `"Ctrl+..."`.
 */
export function displayKeyForPlatform(name: string, mac: boolean): string {
	if (!mac) return displayKey(name);
	const lower = name.toLowerCase();
	if (lower.startsWith("ctrl+") && !MAC_PHYSICAL_CTRL_KEYS.has(lower)) {
		return displayKey(`cmd+${lower.slice(5)}`);
	}
	return displayKey(name);
}

/**
 * Every default shell shortcut: the one place a command's keys are written down.
 * A command may have more than one (a key that differs between layouts).
 */
export const SHELL_KEYS: Record<string, string> = {
	"ctrl+o": "open-folder",
	"ctrl+shift+n": "new-window",
	"ctrl+p": "quick-open",
	"ctrl+shift+o": "quick-outline",
	"ctrl+t": "symbols",
	// Sublime Text's keys for the same two (ADR 0034), beside VS Code's. Ctrl+T stays the workspace's symbols and
	// is not "transpose": it is used from the editor far more often than two letters are swapped.
	"ctrl+r": "quick-outline",
	"ctrl+shift+r": "symbols",
	"ctrl+shift+p": "command-palette",
	"ctrl+n": "new-untitled",
	"ctrl+s": "save",
	"ctrl+shift+s": "save-as",
	"ctrl+alt+s": "save-all",
	"ctrl+w": "close",
	// What VS Code has on Windows for the same, and for the formatter below.
	"ctrl+f4": "close",
	"ctrl+shift+t": "reopen-tab",
	"ctrl+tab": "recent-tab",
	"ctrl+shift+tab": "recent-tab-back",
	"alt+arrowleft": "go-back",
	"alt+arrowright": "go-forward",
	// Sublime Text's "jump back" and "jump forward". With Shift the key is named by what it types on some layouts.
	"alt+-": "go-back",
	"alt+shift+-": "go-forward",
	"alt+shift+_": "go-forward",
	"alt+z": "word-wrap",
	"alt+shift+c": "copy-path",
	"ctrl+pagedown": "next-tab",
	"ctrl+pageup": "previous-tab",
	"ctrl+shift+pagedown": "move-tab-right",
	"ctrl+shift+pageup": "move-tab-left",
	"ctrl+\\": "split",
	// Where the backslash needs AltGr, Ctrl with it arrives as Ctrl+Alt.
	"ctrl+alt+\\": "split",
	"ctrl+1": "focus-editor",
	"ctrl+0": "focus-side-panel",
	"ctrl+shift+f": "search",
	"ctrl+shift+e": "explorer",
	"ctrl+shift+d": "docs",
	"ctrl+alt+g": "git",
	"ctrl+alt+k": "switch-active-ticket",
	"ctrl+alt+o": "open-active-ticket-side",
	"alt+shift+d": "open-schema-at-cursor",
	"ctrl+alt+enter": "open-link",
	"ctrl+e": "toggle-markdown-mode",
	"ctrl+alt+t": "md-insert-template",
	"ctrl+alt+n": "md-new-from-template",
	"ctrl+b": "toggle-sidebar",
	"ctrl+alt+b": "toggle-right-panel",
	"ctrl+j": "toggle-panel",
	"ctrl+`": "terminal",
	"ctrl+shift+`": "terminal-new",
	"ctrl+shift+~": "terminal-new",
	"ctrl+shift+m": "problems",
	"ctrl+shift+f5": "debug-run",
	"alt+f5": "next-change",
	"alt+shift+f5": "previous-change",
	"ctrl+f9": "debug-toggle-breakpoint",
	"ctrl+,": "settings",
	// As in VS Code, both: "Ask the agent…" had the first until ADR 0064, and has what opens the chat there.
	"ctrl+shift+h": "replace-in-files",
	"ctrl+alt+i": "agent-ask",
	"ctrl+shift+b": "blocks",
	"ctrl+shift+g": "graph",
	"ctrl+shift+c": "copy-designer",
	"ctrl+shift+i": "format",
	"alt+shift+f": "format",
	"ctrl+=": "zoom-in",
	// The plus key itself, where it needs no Shift, US Shift+= (`+`), and the number pad's.
	"ctrl++": "zoom-in",
	"ctrl+shift++": "zoom-in",
	"ctrl+-": "zoom-out",
	"ctrl+shift+0": "zoom-reset",
	f1: "command-palette",
	f4: "search-next-match",
	"shift+f4": "search-prev-match",
	"ctrl+g": "go-to-line",
	f10: "menu-bar",
};

/**
 * On a Mac, Alt with an arrow moves the cursor by a word, in the editor and in every box, and Alt with the hyphen
 * types a dash, as it does a letter of its own with F: those keys stay the text's. Ctrl+F4 is Windows' key.
 */
const NOT_ON_A_MAC = new Set(["alt+arrowleft", "alt+arrowright", "alt+-", "alt+shift+-", "alt+shift+_", "alt+shift+f", "ctrl+f4"]);
/** macOS VS Code defaults for Go Back / Go Forward while keeping Cmd+- reachable as Zoom Out (ADR 0032). */
const MAC_DEFAULT_KEYS: Record<string, string> = {
	"ctrl+-": "go-back",
	"ctrl+shift+-": "go-forward",
	"ctrl+shift+_": "go-forward",
	"cmd+-": "zoom-out",
};

export function defaultKeysForPlatform(mac: boolean): Record<string, string> {
	return mac ? { ...Object.fromEntries(Object.entries(SHELL_KEYS).filter(([key]) => !NOT_ON_A_MAC.has(key))), ...MAC_DEFAULT_KEYS } : SHELL_KEYS;
}

/** Formats a shell command's active shortcuts for display using platform-aware labels (cycle-free for leaf view components). */
export function shellKeysLabel(id: string, overrides: Record<string, string> | undefined, mac = isMacPlatform()): string {
	const map = effectiveKeys(defaultKeysForPlatform(mac), overrides ?? {});
	return keysOf(id, map)
		.map((k) => displayKeyForPlatform(k, mac))
		.join(", ");
}

/** The keys text is edited with: a shortcut on one of them would take it away everywhere. */
const EDITING_KEYS = new Set(["ctrl+c", "ctrl+x", "ctrl+v", "ctrl+z", "ctrl+shift+z", "ctrl+y", "ctrl+a"]);

/**
 * A key the text editor names for one of its commands, unless the app has that key for something else: "Refactor…" was
 * listed with Ctrl+Shift+R, which goes to a symbol of the workspace. Its "UpArrow" is this app's "Up".
 */
export function editorKeyLeft(label: string | null | undefined, map: Record<string, string>, mac = isMacPlatform()): string {
	const shown = (label ?? "").replace(/(Up|Down|Left|Right)Arrow/g, "$1");
	// On a Mac the two write the signs of one key in different orders.
	const signs = (text: string) => (mac ? [...text.toLowerCase()].sort().join("") : text.toLowerCase());
	return shown && Object.keys(map).some((key) => signs(displayKeyForPlatform(key, mac)) === signs(shown)) ? "" : shown;
}

/**
 * Whether a key may be a shortcut. It needs Cmd, Ctrl or Alt, or to be a function
 * key: a bare or shifted key would swallow that letter wherever it is typed.
 */
export function bindable(name: string): { ok: true } | { ok: false; why: string } {
	const lower = name.toLowerCase();
	const p = parse(lower);
	if (/^f([1-9]|1\d|2[0-4])$/.test(p.key)) return { ok: true };
	if (!p.cmd && !p.ctrl && !p.alt) return { ok: false, why: `${displayKey(name)} cannot be a shortcut: it needs Ctrl or Alt, or a function key.` };
	if (EDITING_KEYS.has(lower.replace(/^cmd\+/, "ctrl+"))) return { ok: false, why: `${displayKey(name)} cannot be a shortcut: text is edited with it.` };
	return { ok: true };
}

/** The defaults with the user's overrides applied; an override of "" unbinds a default. */
export function effectiveKeys(defaults: Record<string, string>, overrides: Record<string, string> = {}): Record<string, string> {
	const map: Record<string, string> = Object.create(null);
	for (const [key, id] of Object.entries(defaults)) {
		if (id) map[key] = id;
	}
	for (const [key, id] of Object.entries(overrides)) {
		const lower = key.toLowerCase();
		if (id) map[lower] = id;
		else delete map[lower];
	}
	return map;
}

/** Every key that runs a command, in the keymap's order. */
export const keysOf = (id: string, map: Record<string, string>): string[] =>
	Object.entries(map)
		.filter(([, command]) => command === id)
		.map(([key]) => key);

/** The command a key runs now, other than `id` itself: what a rebind would take the key from. */
export function conflict(key: string, id: string, map: Record<string, string>): string | undefined {
	const lower = key.toLowerCase();
	const owner = Object.hasOwn(map, lower) ? map[lower] : undefined;
	return owner && owner !== id ? owner : undefined;
}

function normalized(overrides: Record<string, string>) {
	return Object.fromEntries(Object.entries(overrides).map(([key, id]) => [key.toLowerCase(), id]));
}

function release(next: Record<string, string>, defaults: Record<string, string>, key: string) {
	if (Object.hasOwn(defaults, key) && defaults[key]) next[key] = "";
	else delete next[key];
}

/** New overrides in which `id` has no shortcut at all. */
export function unbind(defaults: Record<string, string>, overrides: Record<string, string>, id: string): Record<string, string> {
	const next = normalized(overrides);
	for (const key of keysOf(id, effectiveKeys(defaults, next))) release(next, defaults, key);
	return next;
}

/**
 * New overrides in which `key` runs `id` and nothing else does: the
 * command's old keys are let go, and the key is taken from whatever had it.
 */
export function rebind(defaults: Record<string, string>, overrides: Record<string, string>, id: string, key: string): Record<string, string> {
	key = key.toLowerCase();
	const next = unbind(defaults, overrides, id);
	if (Object.hasOwn(defaults, key) && defaults[key] === id) delete next[key];
	else next[key] = id;
	return next;
}
