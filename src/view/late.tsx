// Parts of the window that are not in its first page (ADR 0136): read from beside it as soon as the window is drawn, or
// at once where one is asked for before that.
import { createSignal, flush, onCleanup, Show, untrack, type Component } from "solid-js";
import { createComponent } from "@solidjs/web";

export type Piece<M> = {
	/** What is in it, or null as long as it is not here. What draws with it is drawn anew when it comes. */
	now: () => M | null;
	/** Brings it, once. One that could not be read is tried again the next time. */
	load: () => Promise<M>;
};

const pieces: Piece<unknown>[] = [];

export function piece<M extends object>(bring: () => Promise<M>): Piece<M> {
	const [here, setHere] = createSignal<M | null>(null);
	let coming: Promise<M> | null = null;
	const made: Piece<M> = {
		now: here,
		load: () =>
			(coming ??= bring().then(
				(module) => {
					setHere(() => module);
					flush();
					return module;
				},
				(why) => {
					coming = null;
					throw why;
				},
			)),
	};
	pieces.push(made);
	return made;
}

/** Brings everything that is not here yet, one after another, so that a key pressed meanwhile has its turn. */
export async function bringTheRest(notRead: (why: unknown) => void): Promise<void> {
	for (const each of pieces) {
		if (untrack(each.now)) continue;
		await new Promise((done) => setTimeout(done));
		await each.load().catch(notRead);
	}
}

/** How many views are on the page and not here yet. */
let awaited = 0;
/** Who asked for the keyboard for such a view, and where it was then. */
let wanted: { ask: () => void; at: Element | null } | null = null;

/** For whoever gives a view the keyboard and finds nothing to take it: asks again when the view has come, unless the keyboard went elsewhere. */
export function askAgainWhenHere(ask: () => void): void {
	if (awaited) wanted = { ask, at: document.activeElement };
}

function come() {
	const asked = wanted;
	if (!asked) return;
	wanted = null;
	const at = document.activeElement;
	if (at === asked.at || !at || at === document.body) asked.ask();
}

/**
 * A view out of a piece. One that is here is drawn at once, like any other; one that could not be
 * read says so where it would stand. `quiet` is for what stands in no part of its own, and would take the whole window with it.
 */
export function lateView<M extends object, P extends object>(from: Piece<M>, view: (module: M) => Component<P>, quiet = false): Component<P> {
	return (props: P) => {
		const here = untrack(from.now);
		if (here) return createComponent(view(here), props);
		const [failed, setFailed] = createSignal<{ why: unknown } | null>(null);
		let waits = true;
		const done = () => {
			if (waits) awaited--;
			waits = false;
		};
		awaited++;
		onCleanup(done);
		from.load().then(
			() => {
				if (!waits) return;
				done();
				queueMicrotask(come);
			},
			(why) => {
				if (!waits) return;
				done();
				if (!quiet) setFailed({ why });
			},
		);
		const sayFailed = () => {
			const how = failed();
			if (how) throw how.why;
			return null;
		};
		return (
			<Show when={from.now()} keyed fallback={<>{sayFailed()}</>}>
				{(module) => createComponent(view(module), props)}
			</Show>
		);
	};
}
