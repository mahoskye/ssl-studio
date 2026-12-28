// The keyboard after a button that goes away with its work: "Stop", "Push", the last row of a list. The browser then
// has it on nothing, and what is pressed next does nothing, or something else than is meant.

const CAN_TAKE = 'button, input, textarea, select, a[href], [tabindex="0"]';

/** What had the keyboard, and all that is around it, each with the place that what holds the element has among its parts. */
let last: { element: HTMLElement; around: { part: HTMLElement; at: number }[] } | null = null;

const onNothing = () => !document.activeElement || document.activeElement === document.body;
const seen = (element: HTMLElement) => !element.matches(":disabled, [aria-hidden=true] *") && element.getClientRects().length > 0;

/** What had the keyboard last is remembered with where it stands: once it is gone, nothing leads there from it. */
export function rememberKeyboard(element: EventTarget | null) {
	if (!(element instanceof HTMLElement) || element === document.body) return;
	const around: { part: HTMLElement; at: number }[] = [];
	for (let inner = element, part = inner.parentElement; part && inner !== document.body; inner = part, part = inner.parentElement) around.push({ part, at: [...part.children].indexOf(inner) });
	last = { element, around };
}

/** Whether what had the keyboard is gone. A click beside everything is no loss: it leaves its element there, and in use. */
export const keyboardIsLost = () => onNothing() && last !== null && !(last.element.isConnected && seen(last.element));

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

/** From now on a key that is pressed while the keyboard is on nothing goes to where it was. Returns what ends it. */
export function keepKeyboard(): () => void {
	const remember = (e: FocusEvent) => rememberKeyboard(e.target);
	const press = (e: KeyboardEvent) => {
		// A shortcut is for the app, or for words that are selected: to give the keyboard away would let go of them.
		if (e.ctrlKey || e.metaKey || e.altKey || /^(?:Control|Shift|Alt|AltGraph|Meta|CapsLock)$/.test(e.key)) return;
		// Enter and the blank were for the button that is gone, not for what stands there now. Tab was to go to that.
		if (bringKeyboardBack(e.key === "Tab" && e.shiftKey) && ["Enter", " ", "Tab"].includes(e.key)) e.preventDefault();
	};
	/** The person has gone elsewhere since, if only to select a few words. */
	let pointing = false;
	const point = () => {
		if (keyboardIsLost()) last = null;
		pointing = true;
		setTimeout(() => (pointing = false));
	};
	// Left by a press beside everything, it is not lost: a table's cell closes its box then, and the next letter put the
	// keyboard on a button of the table.
	const leave = (e: FocusEvent) => void (pointing && !e.relatedTarget && (last = null));
	document.addEventListener("focusin", remember);
	document.addEventListener("focusout", leave);
	document.addEventListener("keydown", press, true);
	document.addEventListener("pointerdown", point, true);
	return () => {
		document.removeEventListener("focusin", remember);
		document.removeEventListener("focusout", leave);
		document.removeEventListener("keydown", press, true);
		document.removeEventListener("pointerdown", point, true);
	};
}
