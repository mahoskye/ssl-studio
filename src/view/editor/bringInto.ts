/** What is asked of the box that scrolls. */
export type Page = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight" | "isConnected"> & {
	scrollTo(to: { top: number; behavior: ScrollBehavior }): void;
	addEventListener(type: string, told: () => void, options?: AddEventListenerOptions): void;
	removeEventListener(type: string, told: () => void): void;
};

/** What a person does who wants to be somewhere else. */
const LEAVES = ["wheel", "pointerdown", "touchmove"];
const LONGEST_MS = 2000;
const PIXELS = 3;

/** No page goes further than its end. */
const within = (page: Pick<Page, "scrollHeight" | "clientHeight">, top: number) => Math.max(0, Math.min(top, page.scrollHeight - page.clientHeight));
/** Whether a page is where it was brought to, and nobody has gone elsewhere since. */
export const stillAt = (page: Page, top: number) => Math.abs(page.scrollTop - within(page, top)) < PIXELS;

/**
 * Scrolls a page to a place that `topOf` tells, and asks it again until it stays the same: how high the parts are that
 * were not drawn yet is only guessed, and going there draws them. What is near is glided to; far away it is there at
 * once. `arrived` is told when it is there, and not when the person has gone elsewhere on the way. Without `glide` it
 * is there before it is seen, as when a document is shown another way, and stays there while the rest of it is drawn.
 */
export function bringInto(page: Page, topOf: () => number, arrived: () => void, glide = true) {
	const until = performance.now() + LONGEST_MS;
	// Somebody writes on at once in what is shown another way.
	const LEAVING = glide ? LEAVES : [...LEAVES, "keydown"];
	let at = Number.NaN;
	let steady = 0;
	let over = false;
	const stop = () => {
		over = true;
		for (const way of LEAVING) page.removeEventListener(way, stop);
	};
	for (const way of LEAVING) page.addEventListener(way, stop, { passive: true });
	const go = (more = 10) => {
		if (over) return;
		if (!page.isConnected || performance.now() > until) return stop();
		// A box that is opened there brings the page to itself, and what is drawn above moves it along.
		if (!glide && Math.abs(page.scrollTop - at) >= PIXELS) at = Number.NaN;
		const top = within(page, topOf());
		if (!(Math.abs(top - at) <= 1)) {
			at = top;
			steady = 0;
			if (glide) page.scrollTo({ top, behavior: Math.abs(top - page.scrollTop) > 2 * page.clientHeight ? "instant" : "smooth" });
			else {
				page.scrollTop = top;
				// What is drawn there now says better where it is, and nobody is to see the way.
				if (more > 0) return go(more - 1);
			}
		} else if (Math.abs(page.scrollTop - at) < PIXELS && ++steady === 3) {
			arrived();
			// Shown another way it is held there: code gets its colours and a picture its height a moment later.
			if (glide) return stop();
		}
		requestAnimationFrame(() => go());
	};
	go();
	return { stop };
}
