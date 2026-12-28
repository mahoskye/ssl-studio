// What the conversation shows of a turn, kept free of the DOM: what the agent wrote and changed stands in it, what it
// looked at and thought is folded into one line each (ADR 0082).
import type { Entry } from "./store";

/** What a step of the agent was. A step that changed something is always seen; the others fold. */
export type StepKind = "read" | "check" | "search" | "reference" | "tool" | "change";
const KINDS: readonly StepKind[] = ["read", "check", "search", "reference", "tool", "change"];

/** Which step a note of the conversation is. Kept in the note's `meta`, so a conversation opened again folds as it did. */
export const stepOf = (entry: Pick<Entry, "role" | "meta">): StepKind | undefined => (entry.role === "note" ? KINDS.find((kind) => entry.meta === `step:${kind}`) : undefined);

/** What the note of how a turn ended has for `meta`, when it did not end with an answer. */
export const TURN_ENDED = "end";

export type FeedRow =
	| { id: string; kind: "entry"; entry: Entry }
	/** `live`: the agent is still at it, and the last of them is what it does now. */
	| { id: string; kind: "looked"; steps: Entry[]; live: boolean }
	| { id: string; kind: "thought"; thoughts: string[]; live: boolean }
	/** More files than can be taken in at a glance. They stand by name in the list over the question box as well. */
	| { id: string; kind: "changed"; steps: Entry[] };

/** How many files of one stretch have a line each. More of them would bury the answer they belong to. */
const MOST_CHANGED = 3;

const written = (entry: Entry) => entry.role === "agent" && Boolean(entry.text.trim() || (!entry.streaming && !entry.reasoning?.trim()));
/** The longest word on the way: over 38 conversations of five working days the longest of them had 225 characters. */
const MOST_ON_THE_WAY = 300;
/**
 * What says no more than what comes next ("Let me read more files"). It stands only until that step is taken: six of them
 * looked like six answers. What is longer, or has a list, a table or code, is something found out, and stands.
 */
const onTheWay = (text: string) => text.trim().length <= MOST_ON_THE_WAY && !/^\s*(?:[-*+>#|]|\d+[.)]\s|```|~~~)/m.test(text);
/**
 * Which entries a step of the same turn comes after. The last words of a turn that is over are none of them: an answer
 * that was checked once more after it was given would be gone from the conversation.
 */
function beforeAStep(entries: readonly Entry[], busy: boolean): Set<Entry> {
	const found = new Set<Entry>();
	let goesOn = false;
	let more = busy;
	for (const entry of entries.toReversed()) {
		if (stepOf(entry)) goesOn = true;
		else if (entry.role !== "agent") {
			goesOn = false;
			if (entry.role === "user") more = false;
		} else if (written(entry)) {
			if (goesOn && more) found.add(entry);
			more = true;
		}
	}
	return found;
}
/** Whether an entry belongs to the stretch of work it stands in. What was asked, answered or went wrong ends one. */
export const isWork = (entry: Entry) => Boolean(stepOf(entry)) || (entry.role === "agent" && !written(entry));

/**
 * The rows of the conversation. Between two things that were written, what the agent did is one stretch: a line for its
 * thoughts, a line for what it looked at, and the files it changed, whatever order they came in. An agent that changes
 * and checks by turns would otherwise still fill the panel. What it says on the way to its next step is a thought.
 */
export function feedOf(entries: readonly Entry[], busy: boolean): FeedRow[] {
	const rows: FeedRow[] = [];
	let thoughts: string[] = [];
	let looked: Entry[] = [];
	let changed: Entry[] = [];
	let first = 0;
	let thinking = false;
	let looking = false;
	const goesOn = beforeAStep(entries, busy);
	const close = (last: boolean) => {
		if (thoughts.length) rows.push({ id: `thought:${first}`, kind: "thought", thoughts, live: thinking });
		if (looked.length) rows.push({ id: `looked:${looked[0]!.id}`, kind: "looked", steps: looked, live: busy && last && looking });
		if (changed.length > MOST_CHANGED) rows.push({ id: `changed:${changed[0]!.id}`, kind: "changed", steps: changed });
		else for (const entry of changed) rows.push({ id: `entry:${entry.id}`, kind: "entry", entry });
		[thoughts, looked, changed, first, thinking, looking] = [[], [], [], 0, false, false];
	};
	for (const entry of entries) {
		const thought = entry.role === "agent" ? entry.reasoning?.trim() : "";
		const inPassing = goesOn.has(entry) && written(entry) && onTheWay(entry.text);
		if (thought || inPassing) {
			first ||= entry.id;
			if (thought) thoughts.push(thought);
			if (inPassing) thoughts.push(entry.text.trim());
			thinking = Boolean(entry.streaming) && !entry.text.trim();
		}
		const step = stepOf(entry);
		looking = Boolean(step) && step !== "change";
		if (step === "change") changed.push(entry);
		else if (step) looked.push(entry);
		else if (!inPassing && !isWork(entry)) {
			close(false);
			rows.push({ id: `entry:${entry.id}`, kind: "entry", entry });
		}
	}
	close(true);
	return rows;
}

/** Where the bracket closes that opens at `at`, or -1. What went along has brackets of its own: "GN-108 (updated)". */
function closesAt(text: string, at: number): number {
	let depth = 0;
	for (let i = at; i < text.length; i++) {
		if (text[i] === "(") depth++;
		else if (text[i] === ")" && --depth === 0) return i;
	}
	return -1;
}

/** A question as it was typed, and what went with it, which the conversation keeps in brackets behind it. */
export function questionParts(text: string): { asked: string; withIt: string } {
	let asked = text.trimEnd();
	const went: string[] = [];
	while (asked.endsWith(")")) {
		// The bracket that ends the text: of those with two blanks in front, the last one that closes there.
		let at = asked.lastIndexOf("  (");
		while (at >= 0 && closesAt(asked, at + 2) !== asked.length - 1) at = at > 0 ? asked.lastIndexOf("  (", at - 1) : -1;
		if (at < 0) break;
		went.unshift(asked.slice(at + 3, -1));
		asked = asked.slice(0, at).trimEnd();
	}
	if (!went.length) return { asked: text, withIt: "" };
	const withIt = went.join("; ");
	return { asked, withIt: withIt.charAt(0).toUpperCase() + withIt.slice(1) };
}

/** What a turn that was broken off is asked to go on with: the conversation has the rest. */
export const GO_ON = "Go on where you stopped, and finish it.";

/**
 * The words of the last question of a conversation, without what went with it: a command, too, as it was typed. To go
 * on is none: asked in a new session, there is nothing to go on with.
 */
export function lastAsked(entries: readonly Pick<Entry, "role" | "text">[]): string {
	const asked = entries.flatMap((entry) => (entry.role === "user" ? [questionParts(entry.text).asked.trim()] : []));
	return asked.findLast((text) => text !== GO_ON) ?? "";
}

/** Whether the agent has done or said anything of the last question, also after it was told to go on with that. */
export function hasBegun(entries: readonly Pick<Entry, "role" | "text" | "meta">[]): boolean {
	const asked = entries.findLastIndex((entry) => entry.role === "user" && questionParts(entry.text).asked.trim() !== GO_ON);
	return entries.slice(asked + 1).some((entry) => entry.role === "agent" || entry.meta?.startsWith("step"));
}

/** What to ask to have a question done after all that got no whole answer: to go on, or, where there is nothing to go on with, the same again. */
export const askedNext = (entries: readonly Pick<Entry, "role" | "text" | "meta">[], inSession: boolean): string => (inSession && hasBegun(entries) ? GO_ON : lastAsked(entries));

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** What a run of steps comes to: "Read 3 files, checked 1 file, searched twice". One step says itself. */
export function lookedSaid(steps: readonly Pick<Entry, "role" | "meta" | "text">[]): string {
	if (steps.length === 1) return steps[0]!.text;
	const of = (kind: StepKind) => steps.filter((step) => stepOf(step) === kind).map((step) => step.text);
	// A file read in three parts is one file.
	const different = (texts: string[]) => new Set(texts.map((text) => text.replace(/, lines \d+-\d+$/, ""))).size;
	const [read, checked, sought, reference, tools] = [of("read"), of("check"), of("search"), of("reference"), of("tool")];
	const said = [
		read.length ? `read ${files(different(read))}` : "",
		checked.length ? `checked ${files(different(checked))}` : "",
		sought.length ? `searched ${times(sought.length)}` : "",
		reference.length ? `looked in the reference ${times(reference.length)}` : "",
		tools.length ? `ran ${tools.length} ${tools.length === 1 ? "tool" : "tools"}` : "",
	]
		.filter(Boolean)
		.join(", ");
	return said.charAt(0).toUpperCase() + said.slice(1);
}

/** How the line of a file ends that the agent changed and put back as it was. */
export const CHANGED_BACK = " and changed it back";

/** What a run of changes comes to: "Changed 11 files, created 3", and the lines that came and went. */
export function changedSaid(steps: readonly Pick<Entry, "text">[]): { said: string; added: number; removed: number } {
	const created = steps.filter((step) => step.text.startsWith("Created ")).length;
	// As the list over the question box counts them: a file that is as it was before is none of them.
	const back = steps.filter((step) => step.text.endsWith(CHANGED_BACK)).length;
	const changed = steps.length - created - back;
	if (back === steps.length) return { said: `Changed ${files(back)} and changed ${back === 1 ? "it" : "them"} back`, added: 0, removed: 0 };
	const sum = (count: RegExp) => steps.reduce((all, step) => all + Number(count.exec(step.text)?.[1] ?? 0), 0);
	return { said: changed && created ? `Changed ${files(changed)}, created ${created}` : `${changed ? "Changed" : "Created"} ${files(changed + created)}`, added: sum(/ \+(\d+)/), removed: sum(/ −(\d+)/) };
}
