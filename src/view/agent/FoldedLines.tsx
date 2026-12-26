// The folded lines of the conversation: what the agent thought and what it looked at, each opened when it is wanted
// (feed.ts says what goes into them, ADR 0082).
import { createSignal, For, Show } from "solid-js";
import { Icon } from "../Icon";
import { changedSaid, lookedSaid } from "./feed";
import type { Entry } from "./store";
import { Waited } from "./Waited";

export function LookedLine(props: { steps: Entry[]; live: boolean }) {
	const [open, setOpen] = createSignal(false);
	// While the agent is at it the line says what it does now, and afterwards what it came to.
	const said = () => (props.live ? props.steps.at(-1)!.text : lookedSaid(props.steps));
	return (
		<Show when={props.steps.length > 1} fallback={<p class="agent-fold agent-fold-one"><Icon name="search" /><span class="agent-fold-said" title={said()}>{said()}</span></p>}>
			<details class="agent-fold" onToggle={(e) => setOpen(e.currentTarget.open)}>
				<summary>
					<Icon name={open() ? "chevron-down" : "chevron-right"} />
					<span class="agent-fold-said" title={said()}>{said()}</span>
					<Show when={props.live}><span class="agent-fold-count">{props.steps.length} steps</span></Show>
				</summary>
				<Show when={open()}>
					<ul class="agent-fold-steps">
						<For each={props.steps}>{(step) => <li>{step.text}</li>}</For>
					</ul>
				</Show>
			</details>
		</Show>
	);
}

export function ThoughtLine(props: { thoughts: string[]; live: boolean }) {
	const [open, setOpen] = createSignal(false);
	return (
		<details class="agent-fold" onToggle={(e) => setOpen(e.currentTarget.open)}>
			<summary>
				<Icon name={open() ? "chevron-down" : "chevron-right"} />
				<span class="agent-fold-said">{props.live ? "Thinking…" : "Thoughts"}</span>
				<Show when={props.live}><Waited /></Show>
			</summary>
			<Show when={open()}>
				<div class="agent-fold-thoughts">
					<For each={props.thoughts} keyed={false}>{(thought) => <p>{thought()}</p>}</For>
				</div>
			</Show>
		</details>
	);
}

/** Many files changed in one stretch. What each came to is a click away, and each opens from the list over the question box. */
export function ChangedLine(props: { steps: Entry[] }) {
	const [open, setOpen] = createSignal(false);
	const sum = () => changedSaid(props.steps);
	return (
		<details class="agent-fold agent-fold-changed" onToggle={(e) => setOpen(e.currentTarget.open)}>
			<summary>
				<Icon name={open() ? "chevron-down" : "chevron-right"} />
				<span class="agent-fold-said">{sum().said}</span>
				<span class="agent-change-counts" aria-label={`${sum().added} lines added, ${sum().removed} removed`}>
					<span class="added">+{sum().added}</span> <span class="removed">−{sum().removed}</span>
				</span>
			</summary>
			<Show when={open()}>
				<ul class="agent-fold-steps">
					<For each={props.steps}>{(step) => <li>{step.text}</li>}</For>
				</ul>
			</Show>
		</details>
	);
}
