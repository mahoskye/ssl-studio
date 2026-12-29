// The keyboard after what had it is gone, greyed out or out of sight (ADR 0121): "Stop", "Push", the last row of a list, a
// notice, a dialog. The browser has it on nothing then, and what is pressed next reaches nothing. It is brought back at
// once, to what stands there now, or to where it was before it went into the part of the window that is gone.
//
// A part names its place for the keyboard itself, with `data-keyboard-home`: empty on what takes it, or a selector for
// something in the same part of the window. What goes away with its own press can say so too.
import { ICON } from "./icons";

const CAN_TAKE = 'button, input, textarea, select, a[href], summary, [tabindex="0"], [data-row][tabindex], [data-keyboard-home=""]';
/** What is gone into and left as a whole. A notice is one by itself, and in the list of notices the list is. */
const SURFACE = '[role=menu], [role=dialog], [role=alertdialog], form, .toasts:not(.notice-list) > *, [data-panel], section.bottom, .sidebar, .rightbar, .tabs-row, .editor-sheet, .statusbar, nav.activity, .menubar, [data-surface]';
/** The middle of the window, drawn anew with each thing that comes to the front there. */
const MIDDLE = ".editor-sheet";
/** Pressed in passing, and no place to work in: a notice, and the bars of the window, which open things. */
const PASSING = ".toasts, .statusbar, nav.activity, .menubar";
/** What takes a filter away and goes with it. */
const FILTER_CROSS = ".docs-tag-active, [data-clears-filter]";
/** One of a pair that goes through something in steps: at its end this one is greyed out, and the other leads back. */
const STEPS = "[data-steps]";
/** A script, a document or the terminal: Enter and the blank are typed there. */
const SCRIPT = ".native-edit-context, .inputarea, .cm-content, .xterm-helper-textarea";
/** A box to write in: the blank is typed there, and Enter does what the box is for. */
const BOX = "textarea, input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=range]), [contenteditable=true]";
/** A box in which Enter begins a new line. One in which it sends what is written says so to the browser as well. */
const LINES = "textarea:not([enterkeyhint=send])";
/** Enter only opens what stands there: a row of a list, or the cell of a table. In the palette it is written into the document. */
const OPENS = "[data-row]:not(.palette-item), td";
/** Whoever has seen for so long what has the keyboard, in ms, means that. A slip and what was on its way come sooner. */
const SEEN_LONG = 1000;
/** The graphics of what throws something away. The words are other ones each time, and these are the same. */
const THROWS = [ICON.close, ICON.trash, ICON.discard, ICON["clear-all"]];

/** Where the keyboard was, with all that is around it and what each of that stood among. */
type Place = {
	element: HTMLElement;
	around: { part: HTMLElement; at: number; all: Element[] }[];
	surface: HTMLElement;
	/** Which row of a list it was in, by the row's key. */
	row?: string;
	/** The keyboard was not lost here but left, by a press beside everything or by Tab at the end of the page: that is so as long as this is there. */
	left?: HTMLElement;
};

/** What had the keyboard last. */
let last: Place | null = null;
/** Where the keyboard was before it went into a part of the window. */
let from = new WeakMap<Element, Place>();
/** A button that is greyed out, and what has the keyboard for it as long as that lasts. */
let greyed: { was: Place; now: Element | null } | null = null;
/** What the keyboard was brought back to, as long as nobody went on from there. */
let broughtTo: Element | null = null;
/** What Enter or the blank pressed last, or what the keyboard was on when it went away, as long as nothing else was done since. `there`: what one could go to by then. */
let meant: { place: Place; key?: string; there: Set<Element>; isAtWork: () => boolean } | null = null;
/** Since when the keyboard is where it is. */
let since = 0;

/** Whether the last thing done was done with the mouse. */
let byMouse = false;

/** Gives the keyboard to the editor in front, or to what the window shows in its place. */
let toEditor: () => void = () => {};
/** Asked at a press: gives what says whether something is still to be answered that was asked for since. */
let askedSince: () => () => boolean = () => () => false;

const onNothing = () => !document.activeElement || document.activeElement === document.body;
const drawn = (element: Element) => element.isConnected && element.getClientRects().length > 0;
const seen = (element: Element) => !element.matches(":disabled, [aria-hidden=true] *, [inert] *") && drawn(element);
const surfaceOf = (element: HTMLElement): HTMLElement => element.closest<HTMLElement>(SURFACE) ?? document.body;

function placeOf(element: HTMLElement): Place {
	const around: Place["around"] = [];
	for (let inner = element, part = inner.parentElement; part && inner !== document.body; inner = part, part = inner.parentElement) {
		const all = [...part.children];
		around.push({ part, at: all.indexOf(inner), all });
	}
	return { element, around, surface: surfaceOf(element), row: element.closest<HTMLElement>("[data-row]")?.dataset.row };
}

/** Whether a place is, or was, in such a part of the window: what is gone from the page is asked too. */
const isIn = ({ element, around }: Place, selector: string) => element.matches(selector) || around.some(({ part }) => part.matches(selector));

/** Whether one came to `place` from that part of the window, over however many others. */
function cameFrom(place: Place | undefined, surface: Element): boolean {
	for (let at = place; at; at = from.get(at.surface)) if (at.surface === surface) return true;
	return false;
}

/** What had the keyboard last is remembered with where it stands: once it is gone, nothing leads there from it. */
export function rememberKeyboard(element: EventTarget | null) {
	if (!(element instanceof HTMLElement) || element === document.body) return;
	const place = placeOf(element);
	// Back from a menu or a dialog, a part is not newly gone into.
	if (last && last.surface !== place.surface && !cameFrom(last, place.surface)) from.set(place.surface, last);
	last = place;
}

/** Whether the keyboard is on nothing and nobody left it so: what had it is gone or greyed out, or the app took it away and gave it to nothing. */
export const keyboardIsLost = () => onNothing() && last !== null && !(last.left && drawn(last.left));

/** Nobody asked to be there: it is no button that throws something away, and no list in which a letter chooses. */
function isSafe(element: HTMLElement): boolean {
	if (element.matches("select")) return false;
	return !element.matches("button, a[href]") || !(element.matches(".danger") || THROWS.some((graphic) => element.textContent?.includes(graphic)));
}
const takes = (element: Element): HTMLElement[] =>
	[...(element.matches(CAN_TAKE) ? [element as HTMLElement] : []), ...element.querySelectorAll<HTMLElement>(CAN_TAKE)].filter((each) => (each.tabIndex >= 0 || each.matches('[data-row], [data-keyboard-home=""]')) && seen(each));

/** Gives it the keyboard, with nothing scrolled. After a press of the mouse it has no frame: Chromium sees that by itself, and other browsers are told. Says whether it took it. */
function give(element: HTMLElement | null | undefined): boolean {
	if (!element || !seen(element)) return false;
	element.focus({ preventScroll: true, ...(byMouse && { focusVisible: false }) });
	return document.activeElement === element;
}

/** What a screen reader says of it, as far as it is needed to know it again. */
const named = (element: Element) => element.getAttribute("aria-label") ?? element.textContent;
/** Whether it is the same thing, drawn anew: a row by its key, all else by its name. */
const isAlike = (one: HTMLElement, other: HTMLElement) =>
	one.dataset.row === undefined ? one.tagName === other.tagName && one.getAttribute("role") === other.getAttribute("role") && named(one) === named(other) : one.dataset.row === other.dataset.row;

/** Where that is in the part now: behind what stood before it, whatever came or went above that. `isKnown`: something is left to tell it by. */
function placeIn({ part, at, all }: Place["around"][number]): { now: number; isKnown: boolean } {
	const parts = [...part.children];
	const isThere = (each: Element) => each.parentElement === part;
	const before = all.slice(0, at).findLast(isThere);
	if (before) return { now: parts.indexOf(before) + 1, isKnown: true };
	const behind = all.slice(at + 1).find(isThere);
	return behind ? { now: Math.min(at, parts.indexOf(behind)), isKnown: true } : { now: at, isKnown: false };
}

/** The same thing where it stood, drawn anew with its card. */
function inItsPlace({ element, around, row }: Place): HTMLElement | undefined {
	const level = around.findIndex(({ part }) => part.isConnected);
	if (level < 0) return undefined;
	const { part, all } = around[level]!;
	const same = row === undefined ? undefined : [...part.querySelectorAll<HTMLElement>("[data-row]")].find((each) => each.dataset.row === row);
	if (same) return same;
	const { now: at, isKnown } = placeIn(around[level]!);
	let now: Element | undefined = part.children[at];
	// It stood there before, or all was drawn anew and there is one less: it is another one.
	if (!now || (isKnown ? all.includes(now) : part.children.length !== all.length)) return undefined;
	for (let inner = level - 1; now && inner >= 0; inner--) now = now.children[around[inner]!.at];
	return now && now !== element && isAlike(now as HTMLElement, element) && isSafe(now as HTMLElement) ? (now as HTMLElement) : undefined;
}

/** Whether something is what stood in that place, and not only like it. */
const isSame = (now: HTMLElement, was: Place) => isAlike(now, was.element) && now === inItsPlace(was);

/** The places that something names for the keyboard, in a part of the window. */
function homesOf({ dataset }: HTMLElement, surface: HTMLElement, itself?: HTMLElement): HTMLElement[] {
	if (dataset.keyboardHome === undefined) return [];
	return dataset.keyboardHome ? [...surface.querySelectorAll<HTMLElement>(dataset.keyboardHome)].filter(seen) : itself ? [itself] : [];
}

/**
 * To what stands next to a place in the same part of the window: at it or behind it, or before it where nothing is or
 * `back` is asked for. From a row that is to another row of its list, and to a heading only where none is left.
 * `inList`: to nothing but such a row.
 */
function goNear(place: Place, back = false, inList = false): boolean {
	if (give(inItsPlace(place))) return true;
	const { element, surface } = place;
	const around = place.around.slice(0, place.around.findIndex(({ part }) => part === surface) + 1 || undefined);
	if ([element, ...around.map(({ part }) => part)].some((each) => homesOf(each, surface, each).some(give))) return true;
	const placesIn = (part: HTMLElement, isRow: boolean) => [...homesOf(part, part), ...takes(part)].filter((each) => isSafe(each) && (!isRow || each.dataset.row !== undefined));
	return around.some((each) => {
		const { part } = each;
		const parts = [...(part.isConnected ? part.children : [])] as HTMLElement[];
		const at = placeIn(each).now;
		const behind = (isRow: boolean) => parts.slice(at).flatMap((each) => placesIn(each, isRow).slice(0, 1))[0];
		// A row or a heading that stands before it is gone to as such, and not to the last button in it. Shift+Tab goes back to that.
		const before = (isRow: boolean) => parts.slice(0, at).reverse().flatMap((each) => placesIn(each, isRow).slice(...(back && !each.matches(CAN_TAKE) ? [-1] : [0, 1])))[0];
		const next = (isRow: boolean) => give(back ? (before(isRow) ?? behind(isRow)) : (behind(isRow) ?? before(isRow)));
		return ((inList || place.row !== undefined) && next(true)) || (!inList && next(false));
	});
}

/** To where the keyboard was before it went into a part of the window. What was pressed in passing is passed over. */
function goBackFrom(surface: Element): boolean {
	const place = from.get(surface);
	return Boolean(place) && (isIn(place!, PASSING) ? goBackFrom(place!.surface) : goBackTo(place!));
}
/**
 * To a place that one comes back to. Where it is gone with what was done meanwhile, its neighbours are nothing one was at, but for
 * the other rows of its list. In the middle of the window one was at the file, and it is what is in front there now.
 */
const goBackTo = (place: Place): boolean =>
	give(place.element) || (drawn(place.surface) && goNear(place, false, true)) || (place.surface.matches(MIDDLE) && !drawn(place.surface) ? (toEditor(), true) : goBackFrom(place.surface));

/** After the cross of a filter: into the box that filters the same list, where one is in sight, or else into the list. */
function goToFiltered(): boolean {
	for (const { part } of last!.around) {
		if (!part.isConnected) continue;
		for (const kind of ["input[type=search], input[data-autofocus], .cust-search, .wb-filter-input", '[data-row][tabindex="0"]', "[data-row]", "[data-rows], .output, .table-view"]) {
			const next = [...part.querySelectorAll<HTMLElement>(kind)].find(seen);
			if (!give(next)) continue;
			if (next instanceof HTMLInputElement) next.select();
			return true;
		}
		// Another panel's box is not the one.
		if (part.matches("[data-panel], aside, .bottom, .group")) return false;
	}
	return false;
}

/** The other button of a pair, such as "Older" and "Newer". What only stands beside a button may do anything. */
const pairOf = (button: HTMLElement) => (button.matches(STEPS) ? ([...button.parentElement!.children] as HTMLElement[]).find((each) => each !== button && each.matches(STEPS)) : undefined);

/** The parts of the window that are there, and the boxes in them: a box that is opened in its row is as new as a dialog. */
const placesThere = () => new Set<Element>([...document.querySelectorAll(`${SURFACE}, ${BOX}`), document.body]);

/** From a place where the keyboard was until now. */
const goFrom = (place: Place, back = false) => give(place.element) || (drawn(place.surface) && goNear(place, back)) || goBackFrom(place.surface);

/** Brings a keyboard that is on nothing back. */
function bringBack(back = false) {
	if (!keyboardIsLost()) return;
	const was = last!;
	const isGrey = was.element.matches(":disabled") && drawn(was.element);
	const other = isGrey && give(pairOf(was.element));
	if (!other && was.element.matches(FILTER_CROSS) && goToFiltered()) return;
	if (!other && !goFrom(was, back)) toEditor();
	const now = onNothing() ? null : document.activeElement;
	broughtTo = now;
	// It went by itself: a key that was on its way to it is not for what has the keyboard now. After the mouse none was.
	if (!byMouse) meant ??= { place: was, there: placesThere(), isAtWork: () => false };
	// The other one of a pair goes on with the same thing, and keeps the keyboard.
	greyed = isGrey && !other ? { was, now } : null;
}

/** A button that worked has the keyboard again once it is done. When it goes away after all, what stands there then has it. */
function lookAtGreyed() {
	if (!greyed) return;
	const { was } = greyed;
	if (was.element.isConnected && was.element.matches(":disabled")) return;
	greyed = null;
	if (!give(was.element)) goFrom(was);
	broughtTo = document.activeElement;
}

/** A place that the keyboard can be brought back to later: for a dialog, which takes it from there. */
export const keyboardPlace = (element: HTMLElement) => placeOf(element);
/** Brings the keyboard back to it, or to where it was before that. Says whether there is anything. */
export const bringKeyboardTo = (place: Place) => goBackTo(place);

/**
 * A part of the window is put away by its own button: the keyboard is where it was before, at once. What is done next
 * may take it somewhere else, or open a dialog that gives it back.
 */
export function leavePart(selector: string) {
	if (last && isIn(last, selector) && !goBackFrom(last.surface)) toEditor();
}

/** Whether the mouse's button is down, and what is done once the click is over. */
let held = false;
/** The button of the mouse went down, or Tab, and nothing has the keyboard for it yet: what loses it now is left by the press. */
let leaving: "surface" | "element" | null = null;
const due: (() => void)[] = [];
const doDue = () => due.splice(0).forEach((run) => run());

/** Runs it at once, or after the click that is being made: what goes away under a press moves what was pressed. */
export function afterPress(run: () => void) {
	if (held) due.push(run);
	else run();
}

let looks = false;
/** Looks for the keyboard once what is done now is done: whoever puts it somewhere on purpose goes first. */
function lookSoon() {
	if (looks) return;
	looks = true;
	// Before what waits for the end of the click: an empty box that has the keyboard is not put away.
	due.unshift(() => {
		looks = false;
		bringBack();
	});
	if (!held) setTimeout(doDue);
}

/**
 * From now on the keyboard is brought back whenever it is on nothing. `editor` gives it to the editor in front, `asked`
 * tells the work that a press began from all other work. Returns what ends it.
 */
export function keepKeyboard(editor: () => void, asked = askedSince): () => void {
	[toEditor, askedSince] = [editor, asked];
	const remember = (e: FocusEvent) => {
		leaving = null;
		since = e.timeStamp;
		rememberKeyboard(e.target);
		if (e.target !== broughtTo) broughtTo = null;
		if (greyed && e.target !== greyed.now) greyed = null;
	};
	// Not every browser says that what had the keyboard was taken out of the page or greyed out: that is seen here.
	const watch = new MutationObserver(() => {
		lookAtGreyed();
		if (keyboardIsLost()) lookSoon();
	});
	watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "inert"] });
	const leave = (e: FocusEvent) => {
		if (e.relatedTarget) return;
		// Left by a press beside everything, it is not lost: a table's cell closes its box then, and the next letter put the
		// keyboard on a button of the table. Where the whole part of the window went under the press, it is. So it is with
		// Tab: at the end of the page it leaves what is there still, and what it closes gives the keyboard back.
		if (leaving && last) last.left = last[leaving];
		lookSoon();
	};

	/** Which key is down, and what it was pressed on. */
	let pressed: { key: string; on: Element | null } | null = null;
	const stop = (e: KeyboardEvent) => (e.preventDefault(), e.stopPropagation());
	/** Whether Enter or the blank, pressed now, was meant for what it pressed before: the keyboard was taken elsewhere since. */
	const isTooMany = (has: HTMLElement, key: string, now: number) => {
		if (!meant || has === meant.place.element || isSame(has, meant.place) || now - since > SEEN_LONG) return false;
		const { place, there } = meant;
		// In a script it is typed. Only where nobody led there, and what was pressed in stands yet, it would be written unseen.
		if (has.matches(SCRIPT)) return has === broughtTo && drawn(place.surface);
		// Words go on in a box with a blank, and it is not Enter pressed twice: it is the space before the next word.
		if (key === " " && meant.key === "Enter" && has.matches(BOX)) return false;
		const goneTo = surfaceOf(has);
		const cameFromIt = has === from.get(place.surface)?.element;
		// The same with a new line in the text that one was writing before the list or the dialog.
		if (key === "Enter" && has.matches(LINES) && cameFromIt && !drawn(place.surface)) return false;
		// Whoever was led to a table or a list, or is back at the row that one came from, goes on there: Enter is meant for it,
		// and one too many has only opened something. A row that took the place of another is nothing that one went to.
		const isNext = has === broughtTo || (!drawn(place.element) && goneTo === place.surface);
		if (key === "Enter" && has.matches(OPENS) && (!isNext || cameFromIt)) return false;
		// Enter in a box goes on in the same part of the window, such as from cell to cell, or from a form to what stands beside
		// it. Where that leads out of it, or the list that the box is in went with it, all is done.
		if (place.element.matches(BOX) && drawn(place.surface) && (goneTo === place.surface || (goneTo !== document.body && goneTo.contains(place.surface)))) return false;
		// What was opened since is what it is for: a dialog, or a box in its row.
		return has === broughtTo || there.has(has.matches(BOX) ? has : goneTo);
	};
	const press = (e: KeyboardEvent) => {
		if (/^(?:Control|Shift|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)) return;
		byMouse = false;
		const isKey = ["Enter", " "].includes(e.key);
		// With Ctrl, Cmd or Alt it is another command, and nobody means by it what Enter alone pressed: Ctrl+Enter commits.
		const presses = isKey && !e.ctrlKey && !e.metaKey && !e.altKey;
		// Held down, it goes on for what it was pressed on and for nothing else: where that gave the keyboard to the script,
		// each repeat was a new line there. What it was pressed on may have kept it to itself, as the list of files does.
		if (e.repeat && isKey) return void ((pressed?.key !== e.key || document.activeElement !== pressed.on) && stop(e));
		// Let go of where the page could not hear it, such as in a menu of the system.
		if (held) release();
		leaving = null;
		// It came before the keyboard could be brought back.
		const late = keyboardIsLost();
		if (late) bringBack(e.key === "Tab" && e.shiftKey);
		const has = (document.activeElement ?? document.body) as HTMLElement;
		if (isKey) pressed = { key: e.key, on: has };
		if (presses) {
			if (late || isTooMany(has, e.key, e.timeStamp)) {
				pressed = null;
				since = e.timeStamp;
				// As long as the button is at its work, each press is one for it.
				if (!(greyed && meant?.isAtWork())) meant = null;
				return stop(e);
			}
			const isTyped = has.matches(SCRIPT) || (e.key === " " && has.matches(BOX));
			meant = has !== document.body && !isTyped ? { place: placeOf(has), key: e.key, there: placesThere(), isAtWork: askedSince() } : null;
			if (meant && last?.element === has) last = meant.place;
			return;
		}
		meant = greyed = null;
		if (e.key !== "Tab") return;
		// It was to go to what has the keyboard by now.
		if (late) stop(e);
		else leaving = "element";
	};
	const letGo = (e: KeyboardEvent) => {
		if (pressed?.key === e.key) pressed = null;
		if (e.key === "Tab") leaving = null;
	};
	/** The person has gone elsewhere since, if only to select a few words. */
	const point = () => {
		if (keyboardIsLost()) last = null;
		meant = greyed = null;
		byMouse = held = true;
		leaving = "surface";
	};
	const release = () => {
		held = false;
		leaving = null;
		setTimeout(doDue);
	};
	const listeners: [string, (e: any) => void, boolean][] = [
		["focusin", remember, false],
		["focusout", leave, false],
		["keydown", press, true],
		["keyup", letGo, true],
		["pointerdown", point, true],
		["pointerup", release, true],
		["pointercancel", release, true],
	];
	for (const [type, run, first] of listeners) document.addEventListener(type, run, first);
	return () => {
		watch.disconnect();
		for (const [type, run, first] of listeners) document.removeEventListener(type, run, first);
		[last, greyed, broughtTo, meant, leaving, byMouse, held, looks] = [null, null, null, null, null, false, false, false];
		from = new WeakMap();
		due.length = 0;
	};
}
