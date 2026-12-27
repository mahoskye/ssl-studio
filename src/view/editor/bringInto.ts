/** What is asked of the box that scrolls. */
type Page = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight" | "isConnected"> & {
	scrollTo(to: { top: number; behavior: ScrollBehavior }): void;
	addEventListener(type: string, told: () => void, options?: AddEventListenerOptions): void;
	removeEventListener(type: string, told: () => void): void;
};

/** What a person does who wants to be somewhere else. */
const LEAVING = ["wheel", "pointerdown", "touchmove"];
const LONGEST_MS = 2000;
const PIXELS = 3;

/**
 * Scrolls a page to a place that `topOf` tells, and asks it again until it stays the same: how high the parts are that
 * were not drawn yet is only guessed, and going there draws them. What is near is glided to; far away it is there at
 * once. `arrived` is told when it is there, and not when the person has gone elsewhere on the way.
 */
export function bringInto(page: Page, topOf: () => number, arrived: () => void) {
	const until = performance.now() + LONGEST_MS;
	let at = Number.NaN;
	let steady = 0;
	let over = false;
	const stop = () => {
		over = true;
		for (const way of LEAVING) page.removeEventListener(way, stop);
	};
	for (const way of LEAVING) page.addEventListener(way, stop, { passive: true });
	const go = () => {
		if (over) return;
		if (!page.isConnected || performance.now() > until) return stop();
		const top = Math.max(0, Math.min(topOf(), page.scrollHeight - page.clientHeight));
		if (!(Math.abs(top - at) <= 1)) {
			at = top;
			steady = 0;
			page.scrollTo({ top, behavior: Math.abs(top - page.scrollTop) > 2 * page.clientHeight ? "instant" : "smooth" });
		} else if (Math.abs(page.scrollTop - at) < PIXELS && ++steady === 3) {
			stop();
			return arrived();
		}
		requestAnimationFrame(go);
	};
	go();
	return {
		stop,
		/** Whether it is on its way there, or there and nobody has moved since. */
		stays: () => !over || Math.abs(page.scrollTop - at) < PIXELS,
	};
}
