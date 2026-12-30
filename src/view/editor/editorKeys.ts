// The code editor's keys as the user has changed them (shared/editorKeymap.ts, ADR 0039).
//
// The keys the editor comes with are read from the editor itself, once, after Sublime Text's have been put in
// (monaco.ts, `setEditorKeys`) and before any change of the user's. A change is then a rule in the editor's own
// list of keys: the old command taken off the key, the new one put on it. The editor goes on deciding what a
// press does, so a key of two presses, a command that needs a writable file and the keys shown in the command
// list (F1) all follow without being worked out here. Sublime Text's keys are not the editor's own, and a rule
// does not take them off: they are put in again without the ones that changed (`applyEditorKeys`).
import { snapshot } from "solid-js";
import {
	editorHasKey,
	editorKeyCode,
	editorKeyName,
	editorKeyRules,
	editorOverrides,
	isEditorCommand,
	LIVE_KEYS_AS_THEY_CAME,
	liveEditorKeys,
	MARKDOWN_KEYS,
	markdownOverrides,
	pressesOf,
	pressShown,
	type EditorChord,
	type EditorKeys,
} from "../../shared/editorKeymap";
import { bindable, displayKey, displayKeyForPlatform, effectiveKeys, isMacPlatform, keysOf, MAC_PHYSICAL_CTRL_KEYS } from "../keys";
import { state } from "../state";
import { monaco, setEditorKeys } from "./monaco";

/** One entry of the editor's list of keys, as far as it is read here. */
type KeyItem = { command: string | null; when?: { serialize(): string } | null; resolvedKeybinding?: { getChords(): EditorChord[] } | null };
/** The editor has no public way to ask for its keys: this is the service the menu bar reads a key's label from. */
type KeyService = { getKeybindings(): readonly KeyItem[] };

/** The keys the editor came with for the listed commands, and where each command's own key works. */
let base: { keys: Record<string, string>; when: Record<string, string> } | null = null;

/**
 * Reads the keys the editor comes with. To be called once at start, after `setEditorKeys` and before
 * `applyEditorKeys`: read later, the list would hold the user's changes too, and they would be taken for keys the
 * editor came with.
 *
 * The list is an editor's to give, so where none is open yet one is made for the reading, with no file in it and
 * not on the screen, and thrown away. False where the editor would not say: the editor's keys are then as they
 * came, and Settings does not list them.
 */
export function readEditorKeys(): boolean {
	if (base) return true;
	let made: monaco.editor.IStandaloneCodeEditor | undefined;
	try {
		const open = monaco.editor.getEditors()[0];
		if (!open) made = monaco.editor.create(document.createElement("div"), { model: null });
		const service = ((open ?? made) as unknown as { _standaloneKeybindingService?: KeyService | null })._standaloneKeybindingService;
		const items = service?.getKeybindings();
		if (!items?.length) return false;
		const keys: Record<string, string> = {};
		const when: Record<string, string> = {};
		for (const item of items) {
			const command = item.command;
			if (!command || !isEditorCommand(command)) continue;
			const name = editorKeyName(item.resolvedKeybinding?.getChords() ?? [], isMacPlatform());
			// A key that could not be a shortcut (Enter in the find box, for "find next") is not one to list or change.
			if (!name || !bindable(pressesOf(name)[0]!).ok) continue;
			keys[name] = command;
			when[command] ??= item.when?.serialize() ?? "";
		}
		base = { keys, when };
		return true;
	} catch {
		return false;
	} finally {
		made?.dispose();
	}
}

/** The keys the editor came with, by key. Null until they have been read. */
export const baseEditorKeys = (): EditorKeys | null => base?.keys ?? null;

/** The user's changes to the editor's keys, as far as they mean something. */
export const editorKeyChanges = () => editorOverrides(state.settings.editorKeys);

/** The editor's keys with the user's changes. Null until the editor's own have been read. */
export const editorKeysNow = (): EditorKeys | null => (base ? effectiveKeys(base.keys, editorKeyChanges()) : null);

/** The editor's number for a key named as the shell names it, or null where it has none. */
function keybindingOf(name: string): number | null {
	const { KeyMod: M, KeyCode: K } = monaco;
	const numbers = pressesOf(name).map((press) => {
		const key = editorKeyCode(press);
		const code = key ? (K as unknown as Record<string, number | undefined>)[key.code] : undefined;
		if (!key || code === undefined) return null;
		// Off a Mac "ctrl" is the one such key. On a Mac "cmd" is Cmd and "ctrl" the Ctrl key itself.
		const mac = isMacPlatform();
		const first = mac ? (key.cmd ? M.CtrlCmd : 0) | (key.ctrl ? M.WinCtrl : 0) : key.ctrl || key.cmd ? M.CtrlCmd : 0;
		return first | (key.alt ? M.Alt : 0) | (key.shift ? M.Shift : 0) | code;
	});
	if (numbers.some((n) => n === null) || numbers.length < 1 || numbers.length > 2) return null;
	return numbers.length === 2 ? M.chord(numbers[0]!, numbers[1]!) : numbers[0]!;
}

let appliedChanges = "{}";

/**
 * Makes the editor's keys what the settings say: at start, and whenever the setting changes.
 *
 * A key the editor came with itself is taken from its command by a rule. One of Sublime Text's, put in by
 * `setEditorKeys`, is not: the editor passes such a rule over. So those keys are put in again without the ones
 * the user changed, and the user's rules with them, as one set that the next change takes out whole. A change
 * undone in Settings is so undone in the editor.
 */
export function applyEditorKeys() {
	if (!base) return;
	const changes = editorOverrides(snapshot(state).settings.editorKeys);
	const written = JSON.stringify(changes);
	if (written === appliedChanges) return;
	/** What the user has on each key they changed, by the editor's number for the key: "" for a key let go. */
	const changed = new Map<number, string>();
	for (const [key, command] of Object.entries(changes)) {
		const keybinding = keybindingOf(key);
		if (keybinding !== null) changed.set(keybinding, command);
	}
	const rules = editorKeyRules(base.keys, base.when, changes).flatMap((rule) => {
		const keybinding = keybindingOf(rule.key);
		return keybinding === null ? [] : [{ keybinding, command: rule.command, when: rule.when || undefined }];
	});
	setEditorKeys((keybinding, command) => changed.has(keybinding) && changed.get(keybinding) !== command, rules);
	appliedChanges = written;
}

/** What the shell has on a key, as `editorHasKey` asks it: its command there, and whether the user put it there. */
export type ShellKeys = { map: Readonly<Record<string, string>>; chosen: Readonly<Record<string, string>> };

/** Cross-platform `"ctrl+..."` shell/Markdown key corresponding to a macOS `"cmd+..."` key (C3-4, C3-P2-1). */
export function macShellAlias(name: string, mac = isMacPlatform()): string | null {
	const lower = name.toLowerCase();
	if (!mac || !lower.startsWith("cmd+")) return null;
	const ctrl = `ctrl+${lower.slice(4)}`;
	return MAC_PHYSICAL_CTRL_KEYS.has(ctrl) ? null : ctrl;
}

/**
 * Normalizes a captured Global shell shortcut on macOS so cross-platform `Cmd+...` presses
 * (outside `MAC_PHYSICAL_CTRL_KEYS`, e.g. `Cmd+B` -> `ctrl+b`) map onto the canonical `"ctrl+..."`
 * binding slot instead of creating duplicate `Cmd+B` rows alongside `"ctrl+b"` (C3-P2-1).
 * Physical-Ctrl chords and explicit `cmd+-` remain untouched.
 */
export function normalizeGlobalKeyForPlatform(key: string, mac = isMacPlatform()): string {
	return macShellAlias(key, mac) ?? key.toLowerCase();
}

const shellOn = (name: string, shell: ShellKeys, mac: boolean) => {
	const lower = name.toLowerCase();
	const alias = macShellAlias(lower, mac);
	return {
		shell: shell.map[lower] ?? (alias ? shell.map[alias] : undefined),
		shellChosen: Object.entries(shell.chosen).some(([key, id]) => {
			if (!id) return false;
			const k = key.toLowerCase();
			return k === lower || (alias !== null && k === alias);
		}),
	};
};

/** Resolves the shell command bound to `name` on the active platform (matching `"ctrl+..."` aliases for `"cmd+..."` on macOS, C3-4). */
export const shellCommandOn = (name: string, shell: ShellKeys, mac = isMacPlatform()): string | undefined => shellOn(name, shell, mac).shell;

/** Resolves the Markdown command bound to `name` on the active platform (matching `"ctrl+..."` Markdown keys for `"cmd+..."` on macOS, C3-P2-1). */
export function markdownCommandOn(name: string, mdKeys: Readonly<Record<string, string>>, mac = isMacPlatform()): string | undefined {
	const lower = name.toLowerCase();
	const alias = macShellAlias(lower, mac);
	return mdKeys[lower] ?? (alias ? mdKeys[alias] : undefined);
}

/** Resets the cached base editor keymap for platform-switching unit tests. */
export function resetEditorKeysForTest(): void {
	base = null;
	appliedChanges = "{}";
}

/**
 * Whether a press in the code editor's text is the editor's to take, rather than the shell's. Undefined where the
 * editor's keys could not be read: the shell then does as it did before they could be changed.
 */
export function editorTakesKey(pressed: readonly string[], shell: ShellKeys): boolean | undefined {
	const now = editorKeysNow();
	if (!now) return undefined;
	const chosen = editorKeyChanges();
	// On a Mac a press with Cmd goes by a second name too, with "ctrl" for the shell's shared keys: not the editor's.
	const mac = isMacPlatform();
	return (mac ? pressed.slice(0, 1) : pressed).some((name) => editorHasKey(name, { now, chosen, ...shellOn(name, shell, mac), mac }));
}

/**
 * The keys that run one of the editor's commands while code is edited, in the editor's own order. A key the shell
 * has there (the user gave it to a shell command) is left out: pressed in the editor it does not run this.
 */
export function editorKeysOf(id: string, shell: ShellKeys): string[] {
	const now = editorKeysNow();
	if (!now) return [];
	const chosen = editorKeyChanges();
	const mac = isMacPlatform();
	return keysOf(id, now).filter((name) => editorHasKey(name, { now, chosen, ...shellOn(name, shell, mac), mac }));
}

/** One of the editor's keys as it is shown: "Ctrl+J", and "Ctrl+K Ctrl+U" for a key of two presses. */
export const displayEditorKey = (name: string) => pressesOf(name).map((press) => displayKey(pressShown(press))).join(" ");

// --- The Markdown Live editor, and Markdown's own keys (ADR 0041) ------------------------------------------------

/**
 * The Live editor's keys for the commands it shares with the code editor: the code editor's keys of one press, as
 * they are now. Where those could not be read it has the keys it had before, by Cmd on a Mac as they were (the
 * two for a bracket and "go to line" apart, which are on the Ctrl key there too).
 */
export function liveKeysNow(): Record<string, string> {
	const now = editorKeysNow();
	if (now) return liveEditorKeys(now);
	const came = Object.entries(LIVE_KEYS_AS_THEY_CAME);
	return Object.fromEntries(isMacPlatform() ? came.map(([key, command]) => [/^ctrl\+(shift\+)?m$/.test(key) || MAC_PHYSICAL_CTRL_KEYS.has(key) ? key : key.replace(/^ctrl\+/, "cmd+"), command]) : came);
}

/**
 * Whether a press in the Live editor's text is that editor's to take, rather than the shell's: by the rule for
 * the code editor (`editorHasKey`), over the keys the Live editor has.
 */
export function liveTakesKey(pressed: readonly string[], shell: ShellKeys): boolean {
	const now = liveKeysNow();
	const chosen = editorKeysNow() ? editorKeyChanges() : {};
	const mac = isMacPlatform();
	return (mac ? pressed.slice(0, 1) : pressed).some((name) => editorHasKey(name, { now, chosen, ...shellOn(name, shell, mac), mac }));
}

/** The user's changes to Markdown's keys, as far as they mean something. */
export const markdownKeyChanges = () => markdownOverrides(state.settings.markdownKeys, (key) => bindable(key).ok);

/** Markdown's keys with the user's changes: the key's name to the command on it. */
export const markdownKeysNow = (): Record<string, string> => effectiveKeys(MARKDOWN_KEYS, markdownKeyChanges());

/** Display label for a Markdown formatting command (respecting `settings.markdownKeys` overrides and platform). */
export const markdownKeysLabel = (id: string): string | undefined => {
	const mac = isMacPlatform();
	const label = keysOf(id, markdownKeysNow())
		.map((k) => displayKeyForPlatform(k, mac))
		.join(", ");
	return label || undefined;
};
