// The errors the language server finds in code the agent wrote, put right by the agent: it is given what was found
// and answers with edits, so a turn takes seconds where writing the script again takes a minute.
import { backend } from "../backend";
import { analyzeStrictly, UNKNOWN_CALL } from "../lsp/strict";
import { baseName } from "../../shared/paths";
import { createPaidTurnGuard } from "../plan/run";
import { log, notify, workspaceResetEpoch } from "../state";
import { editsIn, mendPrompt } from "./logic";
import { ask, checkedTurnLevel, inOneJob } from "./store";

/** One turn puts most right; a second takes what the first left, or brought in. */
const ROUNDS = 2;

/** The findings to put right, with a comment that runs on first: what is said of the lines below it follows from it. */
async function errorsIn(text: string, path: string, before: string) {
	const found = await analyzeStrictly(text, baseName(path), before);
	if (found.timedOut) return null;
	const first = (code?: string) => Number(Boolean(code?.startsWith("comment_")));
	return found.diagnostics.filter((d) => d.severity === 1).toSorted((a, b) => first(b.code) - first(a.code) || a.line - b.line);
}

/**
 * `text` with its errors put right, or as far as the agent came; null when nothing came of it, which is said.
 * `before` is what the text was changed from. `wanted` turns false when nobody waits for it any more.
 */
export const mend = (text: string, path: string, before: string, wanted: () => boolean): Promise<string | null> => inOneJob(() => mending(text, path, before, wanted));

async function mending(text: string, path: string, before: string, wanted: () => boolean): Promise<string | null> {
	const epoch = workspaceResetEpoch();
	const active = () => wanted() && workspaceResetEpoch() === epoch;
	const mayAsk = createPaidTurnGuard("Fix with Agent", ROUNDS, active);
	let now = text;
	let errors = await errorsIn(now, path, before);
	if (!active()) return null;
	if (!errors) return notify("The SSL language server did not answer, so there was nothing to send to the agent. Choose Fix with Agent to try again.", "error"), null;
	if (!errors.length) return notify(`The SSL language server finds no errors in ${baseName(path)} any more, so nothing was sent to the agent.`), null;
	for (let round = 0; round < ROUNDS && errors?.length; round++) {
		// Declined for a model that costs money: nothing was tried, so nothing failed.
		if (!(await mayAsk(ROUNDS - round))) return now === text ? null : now;
		if (!active()) return null;
		const functions = errors.some((d) => d.code === UNKNOWN_CALL) ? await backend.sslFunctions().catch(() => null) : null;
		const reply = await ask(mendPrompt(now, errors, functions), { title: `Fix the errors: ${baseName(path)}`, show: `Fix ${errors.length} ${errors.length === 1 ? "error" : "errors"} in ${baseName(path)}`, skills: [], variant: checkedTurnLevel(), channel: "automation" });
		if (!active()) return null;
		if (reply?.outcome !== "succeeded") {
			if (reply) notify(`The agent stopped before it was done (${reply.error ?? reply.outcome}). ${now === text ? "The proposed code was not changed." : "What it had fixed by then is in the proposed code."}`, "error");
			return now === text ? null : now;
		}
		const next = editsIn(now, reply.text, true);
		// The same words asked twice do not get the same answer: the second round is for this too.
		if (!next || next === now) {
			log(`Fix with Agent: the reply ${next === undefined ? "had no edits" : "changed nothing"}.`, "agent", "info");
			continue;
		}
		const left = await errorsIn(next, path, before);
		// Edits that leave more errors than there were are not an improvement to show.
		if (!left || left.length > errors.length) {
			log(`Fix with Agent: the edits were left out, with ${left ? `${left.length} errors after them and ${errors.length} before` : "no answer from the language server about them"}.`, "agent", "info");
			continue;
		}
		[now, errors] = [next, left];
	}
	if (!active()) return null;
	if (now === text) {
		notify(`The agent's fixes did not remove the SSL errors in ${baseName(path)}, so the proposed code was not changed. Choose Fix with Agent to try again, or correct the proposed code yourself.`, "error");
		return null;
	}
	if (errors?.length) notify(`The agent fixed some of the SSL errors in ${baseName(path)}, and ${errors.length} ${errors.length === 1 ? "is" : "are"} left. Choose Fix with Agent to try again, or correct the proposed code yourself.`);
	return now;
}
