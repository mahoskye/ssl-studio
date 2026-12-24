import { createSignal, onCleanup, Show, untrack } from "solid-js";
import { agent } from "./store";

/** "12 s", "2 min 5 s": how long a turn has taken. */
export const waitSaid = (seconds: number): string => (seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`);

/** How long the turn has been out. A model that thinks first shows nothing else for minutes, and waiting then looks like hanging. */
export function Waited() {
	const passed = () => Math.max(0, Math.round((Date.now() - (untrack(() => agent.askedAt) || Date.now())) / 1000));
	const [seconds, setSeconds] = createSignal(passed());
	const clock = setInterval(() => setSeconds(passed()), 1000);
	onCleanup(() => clearInterval(clock));
	// Not read out each second: the words beside it are.
	return <Show when={seconds() >= 3}><span class="agent-waited" aria-hidden="true">{waitSaid(seconds())}</span></Show>;
}
