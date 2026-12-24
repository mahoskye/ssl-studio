// How much goes with a question, by the size of the model it goes to (ADR 0073).
// Every limit on what the agent is sent was set for a local model with 4K tokens
// of context, and was the same for one with 512K: a ticket, a procedure and a
// skill were cut at 3,000 characters or so, and what was left out was guessed at.
// opencode says how much a model holds, so the limits follow it. The code names a
// limit as it is for a small model, and `room` makes it larger where there is room.

/** All that goes along with one question, in characters, to a small model or one whose size is not known. */
export const SMALL_CONTEXT_CHARS = 18_000;
/**
 * The most, however much the model holds. What a model has to read before its first word is what the user waits
 * for: a 35B model on a workstation read about 2,500 tokens a second (measured 2026-12-24), so this is some 20
 * seconds for the first question. Later ones in a conversation send only what changed.
 */
export const LARGE_CONTEXT_CHARS = 160_000;

/** The part of a model's context that goes to what is sent along: the rest is for the conversation, the thinking and the answer. */
const SHARE = 1 / 8;
/** Characters to a token, on the low side: SSL and tables take more tokens than prose. */
const CHARS_PER_TOKEN = 3;

export type ContextBudget = {
	/** All that goes along with one question, in characters. */
	total: number;
	/** How many times larger than for a small model each part may be; 1 for a small one. */
	scale: number;
};

export const SMALL_BUDGET: ContextBudget = Object.freeze({ total: SMALL_CONTEXT_CHARS, scale: 1 });

/** The budget for a model that holds `contextTokens`; not known, or not a sensible number, is taken as small. */
export function contextBudget(contextTokens: number | undefined): ContextBudget {
	if (!contextTokens || !Number.isFinite(contextTokens) || contextTokens <= 0) return SMALL_BUDGET;
	const total = Math.min(LARGE_CONTEXT_CHARS, Math.floor(contextTokens * SHARE * CHARS_PER_TOKEN));
	return total <= SMALL_CONTEXT_CHARS ? SMALL_BUDGET : { total, scale: total / SMALL_CONTEXT_CHARS };
}

/** A limit written for a small model, as it is for this one. */
export const room = (chars: number, budget: ContextBudget = SMALL_BUDGET): number => Math.floor(chars * budget.scale);

/** A context size in the words a model picker uses: "512K", "1M". */
export function contextSaid(contextTokens: number | undefined): string {
	if (!contextTokens || !Number.isFinite(contextTokens) || contextTokens <= 0) return "";
	if (contextTokens >= 1_000_000) return `${Number((contextTokens / (contextTokens % 1_048_576 === 0 ? 1_048_576 : 1_000_000)).toFixed(1))}M`;
	return `${Math.round(contextTokens / (contextTokens % 1024 === 0 ? 1024 : 1000))}K`;
}
