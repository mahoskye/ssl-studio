// The keyboard after a button that goes away with its work: "Stop", "Push", the last row of a list. The browser then
// has it on nothing, and what is pressed next does nothing, or something else than is meant.

const CAN_TAKE = 'button, input, textarea, select, a[href], [tabindex="0"]';
/** Pressed in passing, and no place to work in: a notice, the list of them, and the bell that opens it. */
const NOTICE = ".toasts, .status-bell";
/** What takes a filter away and goes with it: the label of one that is on, or what says so. */
const FILTER_CROSS = ".docs-tag-active, [data-clears-filter]";
const CLEARS_FILTER = /^\s*Clear (?:filters?|search)\s*$/;
/** Pairs that go through something in steps: at its end the button that led there is greyed out, and the other leads back. */
const STEPS = ".history-step-btn, .title-nav-btn, .tabs-scroll-btn, .debug-grid-pager > button, .settings-stepper > [aria-label]";

/** What had the keyboard, and all that is around it, each with the place that what holds the element has among its parts. */
let last: { element: HTMLElement; around: { part: HTMLElement; at: number }[] } | null = null;
/** What had it last that is no notice. */
let worked: HTMLElement | null = null;

const onNothing = () => !document.activeElement || document.activeElement === document.body;
const drawn = (element: HTMLElement) => element.isConnected && element.getClientRects().length > 0;
const seen = (element: HTMLElement) => !element.matches(":disabled, [aria-hidden=true] *") && drawn(element);

/** What had the keyboard last is remembered with where it stands: once it is gone, nothing leads there from it. */
export function rememberKeyboard(element: EventTarget | null) {
	if (!(element instanceof HTMLElement) || element === document.body) return;
	const around: { part: HTMLElement; at: number }[] = [];
	for (let inner = element, part = inner.parentElement; part && inner !== document.body; inner = part, part = inner.parentElement) around.push({ part, at: [...part.children].indexOf(inner) });
	last = { element, around };
}

const inNotice = () => last !== null && (last.element.matches(NOTICE) || last.around.some(({ part }) => part.matches(NOTICE)));

/** Whether what had the keyboard is gone. A click beside everything is no loss: it leaves its element there, and in use. */
export const keyboardIsLost = () => onNothing() && last !== null && !seen(last.element);

/** Whether what had it is still there, and only greyed out: while it works, or because there is nothing more for it to do. */
export const keyboardIsGreyed = () => onNothing() && last !== null && last.element.matches(":disabled") && drawn(last.element);

/** The same, for something that stood in `place`: a view with keys of its own takes the keyboard back itself, for shortcuts too. */
export const keyboardIsLostIn = (place: Element) => keyboardIsLost() && last!.around.some(({ part }) => part === place);

const takes = (element: Element): HTMLElement[] => [...(element.matches(CAN_TAKE) ? [element as HTMLElement] : []), ...element.querySelectorAll<HTMLElement>(CAN_TAKE)].filter((each) => each.tabIndex >= 0 && seen(each));

/** Gives the keyboard to what stands next to the place it was lost at: behind it, or before it where nothing is or `back` is asked for. */
export function bringKeyboardBack(back = false): boolean {
	if (!keyboardIsLost()) return false;
	for (const { part, at } of last!.around) {
		if (!part.isConnected) continue;
		const parts = [...part.children];
		const behind = () => parts.slice(at).flatMap((each) => takes(each).slice(0, 1))[0];
		// A row that stands before it is gone to as such, and not to the last button in it.
		const before = () => parts.slice(0, at).reverse().flatMap((each) => { const found = takes(each); return found[0] === each ? [found[0]] : found.slice(-1); })[0];
		const next = back ? (before() ?? behind()) : (behind() ?? before());
		if (!next) continue;
		next.focus({ preventScroll: true });
		return true;
	}
	return false;
}

/**
 * After a notice the keyboard is where it was before, at once: what is typed next is for that. Called when a notice was
 * pressed, or is gone. `elsewhere` gives it to the editor, where that place is gone too.
 */
export function leaveNotice(elsewhere: () => void) {
	if (!inNotice() || !(onNothing() || document.activeElement === last!.element)) return;
	if (worked && seen(worked)) worked.focus({ preventScroll: true });
	if (inNotice()) elsewhere();
}

/** After the cross of a filter: into the box that filters the same list, where one is in sight, or else into the list. */
function goToFiltered() {
	for (const { part } of last!.around) {
		if (!part.isConnected) continue;
		for (const place of ["input[type=search], input[data-autofocus], .cust-search, .wb-filter-input", '[data-row][tabindex="0"]', "[data-row]", "[data-rows], .output, .table-view"]) {
			const next = [...part.querySelectorAll<HTMLElement>(place)].find(seen);
			next?.focus({ preventScroll: true });
			if (!next || document.activeElement !== next) continue;
			if (next instanceof HTMLInputElement) next.select();
			return;
		}
		// Another panel's box is not the one.
		if (part.matches("[data-panel], aside, .bottom, .group")) return;
	}
}

/** The other button of a pair, such as "Older" and "Newer". What only stands beside a button may do anything. */
const pairOf = (button: HTMLElement) => (button.matches(STEPS) ? ([...button.parentElement!.children] as HTMLElement[]).find((each) => each !== button && each.matches(STEPS)) : undefined);

/** Whether the mouse's button is down, and what is done once the click is over. */
let held = false;
const due: (() => void)[] = [];
const doDue = () => due.splice(0).forEach((run) => run());

/** Runs it at once, or after the click that is being made: what goes away under a press moves what was pressed. */
export function afterPress(run: () => void) {
	if (held) due.push(run);
	else run();
}

/** From now on a key that is pressed while the keyboard is on nothing goes to where it was. Returns what ends it. */
export function keepKeyboard(): () => void {
	// The last step back greys "Older" out, and a save its button until it is done. The browser says nothing of it, and
	// has the keyboard on nothing. A button that is done working has it again, unless something was done meanwhile.
	const greying = new MutationObserver(() => {
		const button = last?.element;
		if (button instanceof HTMLButtonElement) (button.disabled ? pairOf(button) : button)?.focus({ preventScroll: true });
	});
	const remember = (e: FocusEvent) => {
		rememberKeyboard(e.target);
		if (last && !inNotice()) worked = last.element;
		greying.disconnect();
		if (e.target instanceof HTMLButtonElement) greying.observe(e.target, { attributes: true, attributeFilter: ["disabled"] });
	};
	/** The button that the key which is down was pressed on. */
	let pressed: HTMLButtonElement | null = null;
	const press = (e: KeyboardEvent) => {
		const presses = ["Enter", " "].includes(e.key);
		// Held down, it goes on for that button and for nothing else: where the button gave the keyboard to the script, each
		// repeat was a new line there, and the other one of two was pressed.
		if (e.repeat && presses && pressed && document.activeElement !== pressed) return void (e.preventDefault(), e.stopPropagation());
		pressed = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
		// A shortcut is for the app, or for words that are selected: to give the keyboard away would let go of them.
		if (e.ctrlKey || e.metaKey || e.altKey || /^(?:Control|Shift|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)) return;
		// Let go of where the page could not hear it, such as in a menu of the system.
		if (held) release();
		// Once too often, for a button that is grey by now: it presses no other one, now or with the press after it.
		if (presses && keyboardIsGreyed()) return e.preventDefault();
		// Enter and the blank were for the button that is gone, not for what stands there now. Tab was to go to that.
		if (bringKeyboardBack(e.key === "Tab" && e.shiftKey) && (presses || e.key === "Tab")) e.preventDefault();
	};
	/** The person has gone elsewhere since, if only to select a few words. */
	const point = () => {
		if (keyboardIsLost()) last = null;
		held = true;
	};
	const release = () => {
		held = false;
		setTimeout(doDue);
	};
	const click = (e: MouseEvent) => {
		const button = e.target instanceof Element ? e.target.closest("button") : null;
		if (!button || !(button.matches(FILTER_CROSS) || CLEARS_FILTER.test(button.getAttribute("aria-label") ?? button.textContent))) return;
		// Before an empty box is put away: with the keyboard in it, it stays.
		due.unshift(() => keyboardIsLost() && goToFiltered());
		setTimeout(doDue);
	};
	// Left by a press beside everything, it is not lost: a table's cell closes its box then, and the next letter put the
	// keyboard on a button of the table. What the click does comes after the press.
	const leave = (e: FocusEvent) => void (held && !e.relatedTarget && (last = null));
	document.addEventListener("focusin", remember);
	document.addEventListener("focusout", leave);
	document.addEventListener("keydown", press, true);
	document.addEventListener("pointerdown", point, true);
	document.addEventListener("pointerup", release, true);
	document.addEventListener("pointercancel", release, true);
	document.addEventListener("click", click, true);
	return () => {
		greying.disconnect();
		held = false;
		due.length = 0;
		document.removeEventListener("focusin", remember);
		document.removeEventListener("focusout", leave);
		document.removeEventListener("keydown", press, true);
		document.removeEventListener("pointerdown", point, true);
		document.removeEventListener("pointerup", release, true);
		document.removeEventListener("pointercancel", release, true);
		document.removeEventListener("click", click, true);
	};
}
