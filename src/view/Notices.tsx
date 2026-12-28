// What the app has to say, as VS Code says it (ADR 0075): at the window's lower right corner over the status bar, the
// newest on top and three at most. What has left the screen is behind the bell at the end of the status bar.
import { createEffect, For, Show, snapshot } from "solid-js";
import { Icon } from "./Icon";
import { keyboardIsLost, leaveNotice } from "./keyboardHome";
import { clearNotices, dismiss, focusEditor, holdNotices, showNotices, state, tuckAway, type Message } from "./state";

const MAX_SHOWN = 3;

function Notice(props: { notice: Message }) {
	const act = (run: () => void) => {
		dismiss(props.notice.id);
		// What it leads to comes into sight, and not under the list.
		if (state.noticesOpen) showNotices(false);
		// First of all: what is done now may take the keyboard somewhere, or open a dialog that gives it back.
		leaveNotice(focusEditor);
		run();
	};
	return (
		<div class={["toast", props.notice.kind]}>
			<Icon name={props.notice.kind === "error" ? "error" : "info"} class="toast-kind" />
			<span class="visually-hidden">{props.notice.kind === "error" ? "Error: " : "Info: "}</span>
			<span class="toast-text">{props.notice.now?.() ?? props.notice.text}</span>
			<button type="button" class="toast-close" title="Clear notification" aria-label="Clear this notification" onClick={() => dismiss(props.notice.id)}>
				<Icon name="close" />
			</button>
			<Show when={props.notice.action}>
				{(action) => (
					<div class="toast-actions">
						<button type="button" class="primary toast-action" onClick={() => act(action().run)}>{action().label}</button>
					</div>
				)}
			</Show>
		</div>
	);
}

export function Notices() {
	const shown = () => state.messages.slice(-MAX_SHOWN).toReversed();
	// From wherever the keyboard is, as in VS Code, once nothing there had a use for the key: a list of completions, a
	// menu and a dialog close first.
	createEffect(
		() => (state.noticesOpen ? "list" : state.messages.length > 0),
		(on) => {
			if (!on) return;
			const key = (e: KeyboardEvent) => {
				if (e.key !== "Escape" || e.defaultPrevented) return;
				e.preventDefault();
				if (on === "list") showNotices(false);
				else tuckAway(snapshot(state).messages.map((m) => m.id));
			};
			window.addEventListener("keydown", key);
			return () => window.removeEventListener("keydown", key);
		},
	);
	// A notice that goes while it has the keyboard, by its cross, by a key or in time, gives it back too. In the list that
	// is open it stays in the list, for the notice that comes after.
	createEffect(
		() => [state.noticesOpen, state.messages] as const,
		([open]) => void (!open && keyboardIsLost() && leaveNotice(focusEditor)),
	);
	return (
		<>
			{/* Not drawn while the list is open: the same notices are in it. An error is read out at once, the rest when there is a pause. */}
			<div
				class="toasts"
				hidden={state.noticesOpen}
				onPointerEnter={() => holdNotices(true)}
				onPointerLeave={() => holdNotices(false)}
			>
				<For each={shown()}>
					{(m) => (
						<div role={m.kind === "error" ? "alert" : "status"}>
							<Notice notice={m} />
						</div>
					)}
				</For>
			</div>
			{/* Made anew each time: the same words again are read out again. */}
			<div class="visually-hidden" role="status">
				<Show when={state.mentions} keyed>
					<span>{state.mentioned}</span>
				</Show>
			</div>
			<Show when={state.noticesOpen}>
				<NoticeList />
			</Show>
		</>
	);
}

/** Puts the list away, and the keyboard goes back to where it was before the bell was pressed, as in VS Code. */
const closeList = () => {
	showNotices(false);
	leaveNotice(focusEditor);
};

function NoticeList() {
	return (
		<section
			class="toasts notice-list"
			role="dialog"
			aria-label="Notifications"
			tabindex={-1}
			ref={(el) => queueMicrotask(() => el.focus())}
			onKeyDown={(e) => {
				if (e.key !== "Escape") return;
				e.preventDefault();
				e.stopPropagation();
				closeList();
			}}
		>
			<header class="notice-list-hdr">
				<span>{state.notices.length ? "Notifications" : "No new notifications"}</span>
				<button type="button" class="toast-close" title="Clear all notifications" aria-label="Clear all notifications" disabled={!state.notices.length} onClick={() => (clearNotices(), closeList())}>
					<Icon name="clear-all" />
				</button>
				<button type="button" class="toast-close" title="Hide notifications (Esc)" aria-label="Hide notifications" onClick={closeList}>
					<Icon name="chevron-down" />
				</button>
			</header>
			<div class="notice-list-rows">
				<For each={state.notices.toReversed()}>{(m) => <Notice notice={m} />}</For>
			</div>
		</section>
	);
}

/** The bell at the end of the status bar: with a dot when something was said that nobody has looked at since. */
export function NoticeBell() {
	const unread = () => state.notices.filter((n) => n.id > state.noticesSeen && !state.messages.some((m) => m.id === n.id)).length;
	const says = () => (unread() ? `${unread()} new ${unread() === 1 ? "notification" : "notifications"}` : state.notices.length ? "Notifications" : "No notifications");
	return (
		<button type="button" class="item status-bell" title={says()} aria-label={says()} aria-expanded={state.noticesOpen ? "true" : "false"} onClick={() => (state.noticesOpen ? closeList() : showNotices(true))}>
			<Icon name={unread() ? "bell-dot" : "bell"} />
		</button>
	);
}
