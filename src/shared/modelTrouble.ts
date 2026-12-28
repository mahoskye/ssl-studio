// What went wrong between the agent and its model, in words for the one who waits. Several programs lie between the
// two, and each wraps the words of the next: "litellm.InternalServerError: InternalServerError: Hosted_vllmException -
// Cannot connect to host …". What the server itself has said is kept in Output.

const NOT_REACHED = /cannot connect|can't connect|unable to connect|could not connect|failed to connect|connection (?:refused|error|reset|aborted|timed out)|\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b|fetch failed|getaddrinfo|socket hang up/i;

/** What could not be reached is not the model there, or it was and something else was in the way: it took longer than somebody would wait. */
const ANOTHER_CAUSE = /certificate|\bCERT_|\bMCP\b|\btools?\b|timeout passed|litellm\.Timeout/i;

/** True where the model's server did not answer at all. Any other error says more in its own words. */
export const notReached = (said: string): boolean => NOT_REACHED.test(said) && !ANOTHER_CAUSE.test(said);

/** Why a turn has failed that the agent's program had taken on, for the person. That this program itself is away is another matter. */
export const whyFailed = (said: string): string => (notReached(said) ? "The model's server cannot be reached. Start it, or choose another model; what was said is in Output." : said);

/** What is said while the agent's program tries again by itself, which it does for minutes. */
export function triesAgain(said: string, attempt: unknown): string {
	const words = said.trim().replace(/\s+/g, " ");
	const why = notReached(words) ? "The model's server cannot be reached." : words ? `The model's server answered with an error: ${words.length > 160 ? `${words.slice(0, 159)}…` : words.replace(/[.…]?$/, ".")}` : "The model's server did not answer.";
	return `${why} Trying again${typeof attempt === "number" && attempt > 1 ? ` (${attempt} times so far)` : ""}…`;
}
