import type { EditorAnswer, EditorCall } from "../../shared/editorTools";

/**
 * When a turn has gone round in circles, by what it has asked for since its last change, and before its first. Set by the
 * 24 turns of three working days (ADR 0088): no stretch that led to another change had the same call more than three times,
 * and the longest had 63 looks; the nine that never came to an end had 30 to 309.
 */
const MOST = { changed: { same: 4, again: 5, looks: 80 }, before: { same: 5, again: 12, looks: Infinity } };
/**
 * After so many looks without a change it is told that nothing is changed yet, and again after as many more. No limit: of
 * 67 turns those that came to a change had up to 136 looks before the first, and one read 115 rows of test data in four
 * minutes and never began (ADR 0088).
 */
const LOOKED_LONG = 40;
/** How often it is told to answer before its turn is ended. */
const MOST_REFUSED = 3;

const TOLD_BEFORE = "You asked this before and nothing has changed since. If what was asked for is done, end now: say in a sentence or two what you made. If it is not, make the next change.";
const notBegun = (looks: number) => `You have looked up ${looks} things in this turn and changed nothing. If a change was asked for and you can make one, make the first now with what you know, and look up the rest when you need it. If you were only asked to read, answer as soon as you can.`;
const times = (n: number) => (n === 3 ? "three times" : `${n} times`);
const ANSWER_NOW = "Nothing more is looked up in this turn: you have been asking for what you were told already. Do not call a tool. Answer the user now, in one to four sentences: what you changed, what is still open, and what you could not check.";

/**
 * Listens to what a turn is told, and says so when it asks for the same again. A small model that is done does not always
 * stop: one searched the finished project for another 309 calls, each with the whole conversation (ADR 0082, ADR 0088).
 * The second time it gets the answer once more, with a word on it. After that it gets no answer: the same text again is
 * what keeps it asking. Then nothing is looked up any more until it answers or makes a change, and when it does neither
 * its turn is ended. A change starts the count anew, since what was read and checked before is of another text.
 */
export function listener(end: (why: string) => void) {
	const said = new Map<string, { text: string; times: number }>();
	let changed = false;
	let looks = 0;
	let toldAt = 0;
	let again = 0;
	let refused = 0;
	return {
		/** What a call is answered with instead of being carried out, once the turn has gone round in circles. */
		refusal({ name }: Pick<EditorCall, "name">): EditorAnswer | null {
			if (!refused || name === "edit" || name === "create") return null;
			if (refused++ >= MOST_REFUSED) end("It went round in circles: it asked again and again for what it had been told.");
			return { text: ANSWER_NOW, failed: true };
		},
		hear({ name, args }: Pick<EditorCall, "name" | "args">, answer: EditorAnswer): EditorAnswer {
			if ((name === "edit" || name === "create") && !answer.failed) {
				said.clear();
				changed = true;
				looks = again = refused = 0;
				return answer;
			}
			// Asked again it is no going round in circles, and "if it is done, say what you made" had it say that it was.
			if (answer.later) return answer;
			const call = JSON.stringify([name, args]);
			looks++;
			const before = said.get(call);
			const count = before?.text === answer.text ? before.times + 1 : 1;
			said.set(call, { text: answer.text, times: count });
			if (count > 1) again++;
			const most = changed ? MOST.changed : MOST.before;
			if (count >= most.same || again >= most.again || looks >= most.looks) {
				refused = 1;
				return { text: ANSWER_NOW, failed: true };
			}
			if (count === 1) {
				if (changed || looks - toldAt < LOOKED_LONG) return answer;
				toldAt = looks;
				return { ...answer, text: `${answer.text}\n\n(${notBegun(looks)})` };
			}
			if (count === 2) return { ...answer, text: `${answer.text}\n\n(${TOLD_BEFORE})` };
			return { text: `You have asked this ${times(count)}, and the answer stands above. ${TOLD_BEFORE}`, failed: true };
		},
	};
}
