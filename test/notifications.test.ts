// The set-up of viewWithFakeServer.ts has to be in place before the state module is loaded.
import "./viewWithFakeServer";
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { flush, snapshot } from "solid-js";

const { clearNotices, dismiss, holdNotices, notify, setState, showNotices, state } = await import("../src/view/state");

const shown = () => (flush(), snapshot(state).messages.map((m) => m.text));
const kept = () => (flush(), snapshot(state).notices.map((m) => m.text));

describe("Notifications, as VS Code has them (ADR 0075)", () => {
	beforeEach(() => {
		jest.useFakeTimers();
		clearNotices();
		holdNotices(false);
	});
	afterEach(() => {
		holdNotices(false);
		clearNotices();
		setState((s) => {
			s.noticesOpen = false;
		});
		flush();
		jest.useRealTimers();
	});

	test("[REQ-16] a notice leaves the screen after ten seconds and is kept in the list, an error too", () => {
		notify("Saved.");
		notify("It failed.", "error");
		jest.advanceTimersByTime(9_000);
		expect(shown()).toEqual(["Saved.", "It failed."]);
		jest.advanceTimersByTime(1_500);
		expect(shown()).toEqual([]);
		expect(kept()).toEqual(["Saved.", "It failed."]);
	});

	test("[REQ-16] nothing leaves while the pointer is on the notices", () => {
		notify("Saved.");
		holdNotices(true);
		jest.advanceTimersByTime(30_000);
		expect(shown()).toEqual(["Saved."]);
		holdNotices(false);
		jest.advanceTimersByTime(6_000);
		expect(shown()).toEqual([]);
	});

	test("[REQ-16] an error with something to do about it stays, and so does what is still so", () => {
		notify("It failed.", "error", { label: "Try again", run: () => {} });
		notify("The server is down.", "info", undefined, () => "The server is down.");
		jest.advanceTimersByTime(60_000);
		expect(shown()).toEqual(["It failed.", "The server is down."]);
	});

	test("[REQ-16] the X clears a notice from the list too; the same words are kept once", () => {
		notify("Saved.");
		notify("Saved.");
		expect(kept()).toEqual(["Saved."]);
		dismiss(snapshot(state).notices[0]!.id);
		expect(kept()).toEqual([]);
		expect(shown()).toEqual([]);
	});

	test("[REQ-16] opening the list takes the notices off the screen, and none in it is new after that", () => {
		notify("Saved.");
		const id = (flush(), snapshot(state).notices[0]!.id);
		expect(id).toBeGreaterThan(state.noticesSeen);
		showNotices(true);
		expect(shown()).toEqual([]);
		expect(kept()).toEqual(["Saved."]);
		expect(id).toBeLessThanOrEqual(state.noticesSeen);
	});
});
