import type { EditorAnswer, EditorCall } from "../../shared/editorTools";

/** How often a turn may ask for what it has been told, since the last change, before it is ended. */
const MOST_AGAIN = 10;
const TOLD_BEFORE = "You asked this before and nothing has changed since. If what was asked for is done, end now: say in a sentence or two what you made. If it is not, make the next change.";

/**
 * Listens to what a turn is told, and says so when it asks for the same again. A small model that is done does not
 * always stop: one read and checked its finished file for another 89 calls, each with the whole conversation (ADR 0082).
 * A change starts the count anew, since what was read and checked before is of another text.
 */
export function listener(end: (why: string) => void) {
	const said = new Map<string, string>();
	let asked = 0;
	let again = 0;
	return ({ name, args }: Pick<EditorCall, "name" | "args">, answer: EditorAnswer): EditorAnswer => {
		if ((name === "edit" || name === "create") && !answer.failed) {
			said.clear();
			asked = again = 0;
			return answer;
		}
		const call = JSON.stringify([name, args]);
		asked++;
		const before = said.get(call);
		said.set(call, answer.text);
		if (before !== answer.text) return answer;
		// Half of what it asks is new: it is looking around, and comes back to a file on the way.
		if (++again >= MOST_AGAIN && again * 2 > asked) end("It went on asking for what it had been told already, so the app stopped it. What it changed is in the files.");
		return { ...answer, text: `${answer.text}\n\n(${TOLD_BEFORE})` };
	};
}
