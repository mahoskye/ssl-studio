// What the status bar says of a run: all the time it is under way, and of one that failed until somebody has seen it.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import type { DebugSessionState } from "../src/shared/debugProtocol";
import { sleep } from "./viewWithFakeServer";

const store = await import("../src/view/debug/store");
const { StatusBar } = await import("../src/view/StatusBar");

/** The window's listeners, so that a test can press a key and click. */
const heard = new Map<string, Set<() => void>>();
const real = { add: window.addEventListener, remove: window.removeEventListener };
beforeAll(() => {
	window.addEventListener = ((type: string, run: () => void) => void (heard.get(type) ?? heard.set(type, new Set()).get(type)!).add(run)) as any;
	window.removeEventListener = ((type: string, run: () => void) => void heard.get(type)?.delete(run)) as any;
});
afterAll(() => {
	window.addEventListener = real.add;
	window.removeEventListener = real.remove;
});

let stop = () => {};
beforeEach(() => {
	stop = createRoot((dispose) => (store.watchForSeenRuns(20), dispose));
	flush();
});
afterEach(() => {
	stop();
	store.setDebug((s) => { s.session = { ...idle }; });
	flush();
});
const idle: DebugSessionState = { sessionId: null, phase: "idle", backend: null, targetPath: null, targetKind: null, frames: [] };

const says = () => store.debugToShow();
const goes = (sessionId: string, phase: DebugSessionState["phase"], error?: string) => {
	store.setDebug((s) => { s.session = { ...idle, sessionId, phase, error }; });
	flush();
};
const does = async (type: "keydown" | "click") => {
	for (const run of [...(heard.get(type) ?? [])]) run();
	await sleep(5);
	flush();
};

test("a failed run is said until the first key or click after it, and the next one is said again", async () => {
	for (const type of ["keydown", "click"] as const) {
		goes(`run-${type}`, "running");
		expect(says()).toBe("running");
		goes(`run-${type}`, "failed", "no such column: LAKE");
		expect(says()).toBe("failed");
		await sleep(40);
		// Nobody was there: it is still to be seen.
		expect(says()).toBe("failed");
		await does(type);
		expect(says()).toBeNull();
		// The panel goes on saying why.
		expect(snapshot(store.debug).session.error).toBe("no such column: LAKE");
	}
});

test("a key pressed as it fails has not seen it", async () => {
	goes("run-1", "running");
	goes("run-1", "failed");
	await does("keydown");
	expect(says()).toBe("failed");
	await sleep(40);
	await does("keydown");
	expect(says()).toBeNull();
});

test("a run under way or stopped at a breakpoint is said whatever is done meanwhile, and one that ended well is not", async () => {
	for (const phase of ["launching", "running", "paused", "replaying"] as const) {
		goes("run-2", phase);
		await sleep(40);
		await does("keydown");
		await does("click");
		expect(says()).toBe(phase);
	}
	goes("run-2", "stopped");
	expect(says()).toBeNull();
	expect([...heard.values()].flatMap((each) => [...each])).toEqual([]);
});

test("the status bar is what waits for the key", () => {
	stop();
	goes("run-3", "failed");
	expect(heard.get("keydown")?.size ?? 0).toBe(0);
	stop = createRoot((dispose) => (StatusBar(), dispose));
	flush();
	expect(heard.get("keydown")?.size).toBe(1);
});
