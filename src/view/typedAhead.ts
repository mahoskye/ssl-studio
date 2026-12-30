// Keys that are pressed before what they are meant for has the keyboard (ADR 0130): the new name right after F2, the first
// letters of a branch while git is still asked for the branches, what is typed after Enter in "Go to file". They wait, and
// are then pressed in their order where they belong. They never wait without an end.
import { flush } from "solid-js";

/** A list or a question at the top of the window. */
const ASKED = "[role=dialog], [role=dialog] *";
/** Any box, but for those that a script or the terminal takes its letters with. */
const BOX = `input, textarea:not(.inputarea, .ime-text-area, .xterm-helper-textarea), ${ASKED}`;
/** So long, in ms, keys wait at the most for something that does not come. */
const LONGEST = 5000;
/** What a command that opens something gives the keyboard to: a box of any kind, or the terminal. */
const OPENED = `${BOX}, .xterm-helper-textarea`;
/** So long after its work is done a command may still open its box: it is only drawn then. */
const DRAWN_BY = 500;
/** Whoever stops typing for so long has seen that it was in vain. Until then the rest of a word is not written somewhere else than its beginning. */
const PAUSE = 1000;
const EDITS = /^(?:Backspace|Delete|Home|End|Arrow(?:Left|Right|Up|Down))$/;

/** What keys wait for. `box`: what they are for, where only that will do. */
type Wait = { box?: string; late?: ReturnType<typeof setTimeout>; /** What had the keyboard when it began: that it has it again, once a list is closed, is nothing that was opened. */ from: Element | null };
/** A key, or all that was pasted. */
type Held = KeyboardEvent | DataTransfer;

const waits = new Set<Wait>();
/** Work that keys wait for, or waited for until it opened its first list. The last one begun is the last. */
const working = new Set<Wait>();
let held: Held[] = [];
/** Whether the keys are being pressed again just now. What is typed meanwhile comes after them. */
let giving = false;
/** Keys were let go of: since when, and when the last one came. The rest of what is being typed goes with them. */
let losing: { since: number; last: number } | null = null;
/** Whether a shortcut went by since: a box that opens now is that one's. */
let turned = false;
/** Whether the last key is one that waits: Windows can send what it writes after all, where an accent came before it. */
let lastWaits = false;
/** The key that is pressed again. */
let again: Event | null = null;

let writeInScript: (at: Element, text: string) => boolean = () => false;
let sayLost: (why: "late" | "paste") => void = () => {};
/** `write` types into the script that has the keyboard, and says whether there is one. `lost` tells the person that the keys, or what was pasted, were let go of. */
export function setTypedAhead(write: typeof writeInScript, lost: typeof sayLost) {
	[writeInScript, sayLost] = [write, lost];
}

/** Forgets the keys, and holds back no more. What was pasted never goes without a word. */
function letGo(why?: "late") {
	for (const wait of waits) clearTimeout(wait.late);
	waits.clear();
	const was = held;
	held = [];
	const isPasted = was.some((each) => each instanceof DataTransfer);
	if (was.length && (why || isPasted)) sayLost(why ?? "paste");
	return was.length > 0;
}

function begin(wait: Wait) {
	if (!waits.size && !giving) turned = false;
	waits.add(wait);
	wait.late = setTimeout(() => stopWaiting(wait, false, "late"), LONGEST);
}

function stopWaiting(wait: Wait, isThere: boolean, why?: "late") {
	clearTimeout(wait.late);
	if (!waits.delete(wait) || waits.size) return;
	if (isThere) void give();
	else if (letGo(why)) losing = { since: performance.now(), last: performance.now() };
}

/**
 * Keys pressed from now on wait until `work` is done, and are for what has the keyboard then. With `box` they are for that
 * box alone, and given to it as soon as it has the keyboard. Where the work gives `false`, or ends without the box, there
 * is nothing they could be for: they are let go of, and not written into the script that one was in.
 */
export async function keysWaitFor<T>(work: () => T | Promise<T>, box?: string): Promise<T> {
	const wait: Wait = { box, from: document.activeElement };
	working.add(wait);
	begin(wait);
	let isThere = false;
	try {
		const done = await work();
		isThere = !box && done !== false;
		return done;
	} finally {
		working.delete(wait);
		stopWaiting(wait, isThere);
	}
}

/** Between two lists of the same work: what is typed after a choice in the first is for the second. Nothing for work that no key waited for. */
export function keysWaitOn() {
	const wait = [...working].findLast(({ box }) => box);
	if (wait && !waits.has(wait)) begin(wait);
}

/**
 * The same for a command that opens a box, a list or the terminal, whichever it is. The box may be drawn only after the work
 * is done. Work that gives `true` has opened nothing after all, and the keys are for what has the keyboard.
 */
export const keysWaitForOpened = (work: () => unknown) =>
	keysWaitFor(async () => {
		if ((await work()) === true) return void giveAway();
		await new Promise((done) => setTimeout(done, DRAWN_BY));
	}, OPENED);

/** What was opened needs no keys after all: they are for what has the keyboard now. */
function giveAway() {
	for (const wait of waits) clearTimeout(wait.late);
	waits.clear();
	void give();
}

/** The same for work that ends by opening a list or a question. */
export const keysWaitForList = <T>(work: () => Promise<T>) => keysWaitFor(work, ASKED);

const next = () => new Promise((done) => setTimeout(done));

async function give() {
	if (giving) return;
	giving = true;
	try {
		// What the box does as it opens, such as choosing the old name, comes first.
		await next();
		while (held.length && !waits.size) {
			press(held.shift()!);
			flush();
			await next();
		}
	} finally {
		giving = false;
	}
}

const focused = () => document.activeElement ?? document.body;

function write(text: string) {
	const at = focused();
	if (!at.matches(BOX) && writeInScript(at, text)) return;
	document.execCommand("insertText", false, text);
}

/** Pastes it as the key for it does, where the keyboard is: the editor, the table or the document has its own way with it, and with a picture. */
function paste(data: DataTransfer) {
	const made = (again = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
	if (focused().dispatchEvent(made)) document.execCommand("insertText", false, data.getData("text/plain"));
}

/** Presses it where the keyboard is. A key that the page makes does by itself nothing that a browser does for one: that is done here. */
function press(key: Held) {
	if (key instanceof DataTransfer) return paste(key);
	const { code, ctrlKey, altKey, shiftKey, metaKey, keyCode } = key;
	const isLetter = [...key.key].length === 1;
	const send = (type: string, number: number) => {
		const made = (again = new KeyboardEvent(type, { key: key.key, code, ctrlKey, altKey, shiftKey, metaKey, keyCode: number, which: number, charCode: type === "keypress" ? number : 0, bubbles: true, cancelable: true, composed: true, modifierAltGraph: key.getModifierState("AltGraph") }));
		return focused().dispatchEvent(made);
	};
	if (!send("keydown", keyCode)) return;
	const at = focused() as HTMLElement;
	if (isLetter && (ctrlKey || metaKey) && !key.getModifierState("AltGraph")) {
		if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) at.select();
		return;
	}
	if (/^(?:Enter| )$/.test(key.key) && at.matches("button, a[href], summary, input[type=checkbox], input[type=radio]")) return at.click();
	if (isLetter) {
		if (send("keypress", key.key.codePointAt(0)!)) write(key.key);
	} else if (key.key === "Enter") {
		if (at instanceof HTMLInputElement) at.form?.requestSubmit();
		else write("\n");
	} else if (EDITS.test(key.key)) {
		const by = metaKey ? "lineboundary" : ctrlKey || altKey ? "word" : "character";
		const way = /^(?:Backspace|Home|ArrowLeft|ArrowUp)$/.test(key.key) ? "backward" : "forward";
		const deletes = /^(?:Backspace|Delete)$/.test(key.key);
		const chosen = getSelection();
		if (!deletes) chosen?.modify(shiftKey ? "extend" : "move", way, /^(?:Home|End|ArrowUp|ArrowDown)$/.test(key.key) ? "lineboundary" : by);
		else {
			const nothingChosen = !(at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) || at.selectionStart === at.selectionEnd;
			if (by !== "character" && nothingChosen) chosen?.modify("extend", way, by);
			document.execCommand(by === "character" && way === "forward" ? "forwardDelete" : "delete");
		}
	}
}

/** Whether a key writes or edits, or goes through a list: such a key waits. A shortcut does what it does at once. */
function canWait(e: KeyboardEvent): boolean {
	const isMac = /Mac/.test(navigator.platform);
	const command = e.ctrlKey || e.metaKey;
	if ([...e.key].length === 1) {
		if (e.getModifierState("AltGraph")) return true;
		return command ? !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a" : !e.altKey || isMac;
	}
	if (EDITS.test(e.key)) return !e.altKey || isMac;
	return /^(?:Enter|Tab|PageUp|PageDown)$/.test(e.key) && !command && !e.altKey;
}

/** An input method is at work on it, or it is an accent that waits for its letter: only the browser can go on with that. */
const isComposed = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229 || /^(?:Dead|Process|Unidentified)$/.test(e.key);

function take(e: KeyboardEvent) {
	lastWaits = true;
	e.preventDefault();
	e.stopImmediatePropagation();
}

/** The rest of a word or a command line whose beginning was let go of. */
function goesWithTheRest(e: KeyboardEvent) {
	if (!losing || isComposed(e) || e.key === "Shift") return;
	const now = performance.now();
	if (!canWait(e) || now - losing.last > PAUSE || now - losing.since > LONGEST) return void (losing = null);
	losing.last = now;
	take(e);
}

function onKey(e: KeyboardEvent) {
	if (e === again) return;
	lastWaits = false;
	if (!waits.size && !giving) return goesWithTheRest(e);
	if (isComposed(e) || /^(?:Control|Shift|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)) return;
	if (e.key === "Escape") return void letGo();
	// The key for a paste goes on, and what it pastes is held (`onPaste`).
	if (!canWait(e)) return void (turned ||= !/^(?:[cvx]|insert)$/i.test(e.key));
	take(e);
	// Held down, it goes on for what it was pressed on (ADR 0121).
	if (!(e.repeat && /^(?:Enter| )$/.test(e.key))) held.push(e);
}

function onWritten(e: KeyboardEvent) {
	if (e === again || !lastWaits) return;
	e.preventDefault();
	e.stopImmediatePropagation();
}

function onPaste(e: ClipboardEvent) {
	if (e === again || (!waits.size && !giving) || !e.clipboardData) return;
	// What the event has is there only while it is handled.
	const all = new DataTransfer();
	for (const type of e.clipboardData.types) if (type !== "Files") all.setData(type, e.clipboardData.getData(type));
	for (const file of e.clipboardData.files) all.items.add(file);
	e.preventDefault();
	e.stopImmediatePropagation();
	held.push(all);
}

function onFocus({ target }: FocusEvent) {
	if (!waits.size || !(target instanceof Element)) return;
	if ([...waits].some(({ from }) => from === target)) return;
	const boxes = [...waits].flatMap(({ box }) => box ?? []);
	if (boxes.some((box) => target.matches(box))) {
		for (const wait of waits) clearTimeout(wait.late);
		waits.clear();
		void give();
		// Something else asks, or the person went elsewhere with a shortcut: what was typed is not for that.
	} else if ((boxes.length || turned) && target.matches(BOX)) letGo();
}

if (typeof window !== "undefined") {
	// Before every other listener for keys: modal.tsx has one from its first line on.
	window.addEventListener("keydown", onKey, true);
	window.addEventListener("keypress", onWritten, true);
	window.addEventListener("paste", onPaste, true);
	window.addEventListener("pointerdown", () => void (letGo(), (losing = null)), true);
	window.addEventListener("focusin", onFocus, true);
}
