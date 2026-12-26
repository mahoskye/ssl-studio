// What the releases that are not out yet need looked at (ADR 0065), kept for Health: a notice of it would be gone in a
// few seconds, and this is so until somebody has seen to it. It asks Git about each ticket and the language server about
// every call: soon after a change while Health shows the project, and otherwise once the documents have been still a while.
import { createEffect, createSignal, snapshot, untrack } from "solid-js";
import type { DocCheck } from "../shared/docChecks";
import { docs } from "./project";
import { onWorkspaceFullReset, state, workspaceKey } from "./state";

const [ofReleases, setOfReleases] = createSignal<readonly DocCheck[]>([]);
/** Calls to scripts that are not here (ADR 0093). Health asks for them, as a large project has many thousand calls, and the shell only while there are some. */
const [ofCalls, setOfCalls] = createSignal<readonly DocCheck[]>([]);
export const releaseChecks = () => [...ofCalls(), ...ofReleases()];

/** The number of the last look: an earlier one that comes back later says nothing any more. */
let asked = 0;
onWorkspaceFullReset(() => {
	asked++;
	setOfReleases([]);
	setOfCalls([]);
});

/** Looks again; what comes back for a folder that is no longer open is let go. False where not all of it could be known yet. */
export async function refreshReleaseChecks(withCalls = false): Promise<boolean> {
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

function look(still: number, again: number, withCalls: () => boolean, skip = () => false) {
	let gone = false;
	let timer: ReturnType<typeof setTimeout>;
	const next = async () => {
		const known = skip() || (await refreshReleaseChecks(withCalls()));
		// The language server may still be reading the files, and nothing tells when it is done.
		if (!known && !gone && snapshot(state).lsp.state === "running") timer = setTimeout(next, again);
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

/** For the shell, whose icon counts them: when the documents or the language server have changed, and seldom. A call that was mended goes from the count with the file's save. */
export function useReleaseChecksCount(still = 4000, again = 15000) {
	createEffect(
		() => [docs(), state.lsp.state, workspaceKey(state.workspace), ofCalls().length ? state.treeVersion : 0] as const,
		() => look(still, again, () => untrack(ofCalls).length > 0, () => looking > 0),
	);
}
