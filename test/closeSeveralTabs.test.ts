// Several tabs closed at once (the others, those to the right, all of a group, all there are) with text in them that is
// not saved: what is asked, when anything is closed, and what is on the disk afterwards.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, dialogs, dirty, disconnectTestRpc, files, first, openFile, resetAll, setState, state, textOf, typeInto } from "./viewWithFakeServer";

const { closeAllTabs, closeOtherTabs, closeTabsToRight, documents, holdsPendingEdit, newUntitled } = await import("../src/view/state");

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);

const at = (name: string) => `/ws/docs/${name}.txt`;
const names = ["wells", "gauges", "rain", "snow", "rivers"];
let asked: string[] = [];
/** The answer to the question about each file; none is a question that was left. */
let answers: Record<string, "Save" | "Discard changes"> = {};
const opened = async () => {
	resetAll();
	asked = [];
	answers = {};
	dialogs.choose = (prompt) => (asked.push(prompt), answers[prompt.split(/\.txt| has/)[0]!] ?? null);
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] as any }));
	for (const name of names) {
		files.disk.set(at(name), { text: "read\n", mtime: 1 });
		await openFile(at(name), { keep: true });
	}
	// Two halves: "gauges" is in both of them, and "wells" is pinned.
	setState((s) => {
		s.groups = [
			{ ...s.groups[0]!, tabs: ["wells", "gauges", "rain", "snow"].map(at), active: at("gauges"), pinned: [at("wells")] },
			{ ...s.groups[0]!, tabs: ["gauges", "rivers"].map(at), active: at("rivers"), pinned: [] },
		];
		s.activeGroup = 0;
	});
	for (const name of ["wells", "gauges", "snow", "rivers"]) typeInto(at(name), "typed, ");
	flush();
};
beforeEach(opened);
const tabs = () => snapshot(state).groups.map((group) => group.tabs.map((path) => path.split("/").at(-1)!.split(".")[0]!));
const unsaved = (name: string) => `${name}.txt has unsaved changes.`;

test("nothing is closed and nothing is saved until every question about the tabs that go is answered", async () => {
	const were = [["wells", "gauges", "rain", "snow"], ["gauges", "rivers"]];
	// The last question is left each time, and the one before it said to save.
	const leaving = async (close: () => Promise<void>, ...of: string[]) => {
		asked = [];
		answers = Object.fromEntries(of.slice(0, -1).map((name) => [name, "Save"]));
		await close();
		flush();
		expect(asked).toEqual(of.map(unsaved));
		expect(tabs()).toEqual(were);
		expect(files.written).toEqual([]);
		for (const name of ["wells", "gauges", "snow", "rivers"]) expect([dirty(at(name)), textOf(at(name))]).toEqual([true, "typed, read\n"]);
	};
	// "gauges" stays open in the other half: it is asked about only where both of its tabs go.
	await leaving(() => closeOtherTabs(at("rain"), 0), "snow");
	await leaving(() => closeTabsToRight(at("wells"), 0), "snow");
	await leaving(() => closeAllTabs(0), "snow");
	await leaving(() => closeAllTabs(), "gauges", "rivers", "snow");
});

test("a table cell that is still being typed in is asked about with the rest, before anything is closed", async () => {
	// "Rain" has nothing unsaved but that.
	const put = holdsPendingEdit(() => {
		if (textOf(at("rain")) === "read\n") typeInto(at("rain"), "in a cell, ");
	});
	answers = { snow: "Discard changes" };
	await closeAllTabs(0);
	put();
	flush();
	expect(asked).toEqual([unsaved("rain")]);
	expect(tabs()).toEqual([["wells", "gauges", "rain", "snow"], ["gauges", "rivers"]]);
	expect(textOf(at("rain"))).toBe("in a cell, read\n");
});

test("the tabs that go are those of the tab and the half that were pointed at, and from a key those of the half in front", async () => {
	const [left, right] = [["wells", "gauges", "rain", "snow"], ["gauges", "rivers"]];
	const cases: [close: () => Promise<void>, inFront: [half: number, name: string], left: string[], right: string[]][] = [
		[() => closeOtherTabs(at("rain"), 0), [1, "rivers"], ["wells", "rain"], right],
		[() => closeTabsToRight(at("gauges"), 0), [0, "snow"], ["wells", "gauges"], right],
		[() => closeTabsToRight(at("gauges"), 1), [0, "rain"], left, ["gauges"]],
		[() => closeAllTabs(0), [1, "gauges"], ["wells"], right],
		[() => closeOtherTabs(), [1, "rivers"], left, ["rivers"]],
		[() => closeTabsToRight(), [1, "gauges"], left, ["gauges"]],
		[() => closeTabsToRight(), [0, "gauges"], ["wells", "gauges"], right],
	];
	for (const [close, [half, name], ...expected] of cases) {
		await opened();
		answers = { snow: "Discard changes", rivers: "Discard changes" };
		setState((s) => void ((s.activeGroup = half), (s.groups[half]!.active = at(name))));
		flush();
		await close();
		flush();
		expect(tabs()).toEqual(expected);
	}
});

test("a new text that gets its name and its file as the tabs close is closed under that name", async () => {
	const untitled = newUntitled();
	typeInto(untitled, "Creek\n");
	flush();
	answers = { [untitled.slice("untitled:".length)]: "Save", snow: "Discard changes" };
	dialogs.ask = () => at("creek");
	await closeAllTabs(0);
	flush();
	expect(asked).toHaveLength(2);
	expect(files.disk.get(at("creek"))!.text).toBe("Creek\n");
	expect(tabs()).toEqual([["wells"], ["gauges", "rivers"]]);
	expect([...documents.keys()].sort()).toEqual([at("gauges"), at("rivers"), at("wells")]);
});

test("once all is answered each file is saved or given up as was said, and all the tabs go but the pinned", async () => {
	answers = { gauges: "Save", rivers: "Discard changes", snow: "Save" };
	await closeAllTabs();
	flush();
	expect(asked).toHaveLength(3);
	expect(tabs()).toEqual([["wells"]]);
	expect(files.written.map(({ path, text }) => [path, text])).toEqual([[at("gauges"), "typed, read\n"], [at("snow"), "typed, read\n"]]);
	expect([...documents.keys()]).toEqual([at("wells")]);
});

test("a file that cannot be saved keeps every tab open", async () => {
	const { answers: served } = first;
	first.answers = (method, args) => {
		if (method === "write" && args[0] === at("snow")) throw new Error("the disk is full");
		return served(method, args);
	};
	answers = { gauges: "Discard changes", rivers: "Save", snow: "Save" };
	await closeAllTabs();
	flush();
	first.answers = served;
	expect(tabs()).toEqual([["wells", "gauges", "rain", "snow"], ["gauges", "rivers"]]);
	expect([dirty(at("gauges")), textOf(at("gauges"))]).toEqual([true, "typed, read\n"]);
	expect(dirty(at("snow"))).toBe(true);
	expect(state.messages.map((m) => m.text).join()).toContain("the disk is full");
});
