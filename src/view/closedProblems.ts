// What the language server finds in the files that are not open (ADR 0138): a call to a procedure that is gone often stands
// in one. It is asked while Problems is shown, and again once a file, a tab or the style has changed and been still a moment.
import { createEffect, createSignal } from "solid-js";
import { closedDiagnostics, lspReadyEpoch, styleEpoch, type ClosedFile } from "./lsp/session";
import { onWorkspaceFullReset, state, workspaceKey } from "./state";

const [closedFiles, setClosedFiles] = createSignal<readonly ClosedFile[]>([]);
/** What was found at the last whole look. One that is still under way changes nothing here. */
export { closedFiles };

/** The number of the last look: an earlier one asks for no more parts, and says nothing any more. */
let asked = 0;
const forget = () => {
	asked++;
	setClosedFiles([]);
};
onWorkspaceFullReset(forget);

/** Looks at every closed file, a part at a time. False where a newer look took its place, or the server gave no answer. */
export async function refreshClosedProblems(again = 1000): Promise<boolean> {
	const mine = ++asked;
	const found = await closedDiagnostics(() => mine === asked, again).catch(() => null);
	if (!found || mine !== asked) return false;
	setClosedFiles(found);
	return true;
}

/** For Problems, for as long as it is shown. */
export function useClosedProblems(still = 800) {
	createEffect(
		() => [state.lsp.state === "running" && lspReadyEpoch(), state.treeVersion, styleEpoch(), workspaceKey(state.workspace), state.groups.map((group) => group.tabs.join("\n")).join("\n\n")] as const,
		([ready]) => {
			// Nothing is known of them while the server is away: Problems says that it is.
			if (!ready) return forget();
			const timer = setTimeout(() => void refreshClosedProblems(), still);
			return () => {
				clearTimeout(timer);
				asked++;
			};
		},
	);
}
