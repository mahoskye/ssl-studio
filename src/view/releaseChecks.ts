// What the releases that are not out yet need looked at (ADR 0065), kept for Health: a notice of it would be gone in a
// few seconds, and this is so until somebody has seen to it. It asks Git about each ticket and the language server about
// every call: soon after a change while Health shows the project, and otherwise once the documents have been still a while.
import { createEffect, createSignal, snapshot, untrack } from "solid-js";
import type { DocCheck } from "../shared/docChecks";
import { gitStatus } from "./git";
import { docs } from "./project";
import { onWorkspaceFullReset, state, workspaceKey } from "./state";

const [ofReleases, setOfReleases] = createSignal<readonly DocCheck[]>([]);
/**
 * Calls to scripts that are not here (ADR 0093). Health asks for them. The shell does while there are some, and of a
 * project of up to `LOOKED_AT_UNASKED` scripts after each change of commit too: what a pull brought calls the names of
 * before, and only the night run told. The answer for 3,000 scripts is 47 MB, for 200 it is 1.4.
 */
const [ofCalls, setOfCalls] = createSignal<readonly DocCheck[]>([]);
export const LOOKED_AT_UNASKED = 600;
export const releaseChecks = () => [...ofCalls(), ...ofReleases()];

/** The number of the last look: an earlier one that comes back later says nothing any more. */
let asked = 0;
onWorkspaceFullReset(() => {
	asked++;
	setOfReleases([]);
	setOfCalls([]);
});

/** Looks again; what comes back for a folder that is no longer open is let go. False where not all of it could be known yet. */
export async function refreshReleaseChecks(withCalls: boolean | { upTo: number } = false): Promise<boolean> {
	const mine = ++asked;
	const { openReleaseChecks } = await import("./projectDocs");
	const found: Awaited<ReturnType<typeof openReleaseChecks>> = await openReleaseChecks(withCalls).catch(() => ({ checks: [], known: true }));
	if (mine === asked) {
		setOfReleases(found.checks);
		if (found.lost) setOfCalls(found.lost);
	}
	return found.known;
}

/** How many are looking for what Health shows: the shell leaves it to them. */
let looking = 0;

function look(still: number, again: number, withCalls: () => boolean | { upTo: number }, skip = () => false, done = (_known: boolean) => {}) {
	let gone = false;
	let timer: ReturnType<typeof setTimeout>;
	const next = async () => {
		const known = skip() || (await refreshReleaseChecks(withCalls()));
		if (gone) return;
		// The language server may still be reading the files, and nothing tells when it is done.
		if (!known && snapshot(state).lsp.state === "running") timer = setTimeout(next, again);
		else done(known);
	};
	timer = setTimeout(next, still);
	return () => {
		gone = true;
		clearTimeout(timer);
	};
}

/** For Health: while `shown`, looks again when the documents, the files or the language server have changed, and have been still a moment. */
export function useReleaseChecks(shown: () => boolean, still = 800, again = 5000) {
	createEffect(
		() => (shown() ? ([docs(), state.treeVersion, state.lsp.state, workspaceKey(state.workspace)] as const) : null),
		(now) => {
			if (!now) return;
			looking++;
			const stop = look(still, again, () => true);
			return () => (looking--, stop());
		},
	);
}

/**
 * For the shell, whose icon counts them: when the documents, the commit or the language server have changed, and seldom.
 * A call that was mended goes from the count with the file's save.
 */
export function useReleaseChecksCount(still = 4000, again = 15000) {
	/** What was looked at last, whether that look is still under way, and the folder and commit whose calls it had. */
	let last: readonly unknown[] = [];
	let underWay = false;
	let callsOf = "";
	createEffect(
		// Not what it finds: that started the next look, and that one the next, every few seconds for as long as there was a call.
		() => [[docs(), state.lsp.state, workspaceKey(state.workspace), gitStatus()?.head] as const, state.treeVersion] as const,
		([now]) => {
			const some = untrack(ofCalls).length > 0;
			// A file was saved: of interest only to the calls that are being counted.
			if (!some && !underWay && now.every((one, at) => one === last[at])) return;
			last = now;
			underWay = true;
			const of = `${now[2]} ${now[3] ?? ""}`;
			return look(still, again, () => untrack(ofCalls).length > 0 || (of !== callsOf && { upTo: LOOKED_AT_UNASKED }), () => looking > 0, (known) => {
				underWay = false;
				if (known) callsOf = of;
			});
		},
	);
}
