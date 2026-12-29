// What is typed in a box of a view, and in no document yet, when somebody else changes a file: the agent, or another
// program on the disk (`boxLeft`, state.ts; ADR 0110).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, files, first, openFile, resetAll, setState, state, typeInto, until } from "./viewWithFakeServer";

const { boxLeft, boxOpen, commitPendingEdits, documents, fileChangedOnDisk, holdsPendingEdit } = await import("../src/view/state");
const { runEditorTool, waits } = await import("../src/view/agent/editorTools");
const { sayNotPutIn } = await import("../src/view/notPutIn");

const LEVELS = "/ws/Levels.ssl";
const RAIN = "/ws/Rain.ssl";
const open = async (path: string, text: string) => {
	files.disk.set(path, { text, mtime: 1 });
	await openFile(path, { keep: true });
	flush();
};
/** A box for `path` that somebody is at, and how often its words were asked for. Without a `path` it says none. */
const box = (path: string | undefined, take: () => void = () => {}) => {
	const its = { open: true, asked: 0 };
	const release = holdsPendingEdit(() => { if (its.open) its.asked++, leave(), take(); }, () => its.open, path ? { of: () => path } : {});
	/** Left without a word: Escape. */
	const leave = () => void (its.open = false);
	return Object.assign(its, { release, leave });
};
const text = (path: string) => documents.get(path)!.model.getValue();
const marked = (path: string) => [Boolean(snapshot(state).dirty[path]), Boolean(snapshot(state).conflicts[path])];

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
	flush();
	first.answers = () => undefined;
});

describe("what is typed in a box while somebody else changes a file", () => {
	test("stays in its box, and the file is read when that is left", async () => {
		await open(LEVELS, "nLevel := 1;\n");
		const line = box(LEVELS);
		files.disk.set(LEVELS, { text: "nLevel := 7;\n", mtime: 2 });
		await fileChangedOnDisk(LEVELS);
		await fileChangedOnDisk(LEVELS);
		// The later of two changes counts, also when the first is read last.
		files.disk.set(LEVELS, { text: "nLevel := 8;\n", mtime: 3 });
		await Bun.sleep(150);
		flush();
		expect([line.asked, line.open, text(LEVELS), marked(LEVELS)]).toEqual([0, true, "nLevel := 1;\n", [false, false]]);
		line.leave();
		await until(() => text(LEVELS) === "nLevel := 8;\n");
		expect(marked(LEVELS)).toEqual([false, false]);
		line.release();
	});

	test("is an unsaved change like any other once its box is left, and the file is not read over it", async () => {
		await open(LEVELS, "nLevel := 1;\n");
		const line = box(LEVELS, () => typeInto(LEVELS, "nLevel := 2;\n"));
		files.disk.set(LEVELS, { text: "nLevel := 7;\n", mtime: 2 });
		await fileChangedOnDisk(LEVELS);
		commitPendingEdits();
		await until(() => marked(LEVELS)[1]!);
		expect([text(LEVELS), marked(LEVELS)]).toEqual(["nLevel := 2;\nnLevel := 1;\n", [true, true]]);
		// With other edits unsaved there is nothing to wait for: the file is marked at once, and the box stays.
		line.open = true;
		setState((s) => void delete s.conflicts[LEVELS]);
		flush();
		await fileChangedOnDisk(LEVELS);
		flush();
		expect([line.open, marked(LEVELS)]).toEqual([true, [true, true]]);
		line.release();
	});

	test("holds up its own file and no other, and one that names none the file in front", async () => {
		await open(RAIN, "nRain := 1;\n");
		await open(LEVELS, "nLevel := 1;\n");
		const line = box(RAIN);
		expect([LEVELS, RAIN].map(boxOpen)).toEqual([false, true]);
		line.release();
		const notes = box(undefined);
		expect([LEVELS, RAIN].map(boxOpen)).toEqual([true, false]);
		expect(await boxLeft(RAIN)).toBe(true);
		expect(await boxLeft(LEVELS, () => false)).toBe(false);
		notes.release();
		expect(await boxLeft(LEVELS, () => false)).toBe(true);
	});

	test("holds up the agent's edit, which goes in when the box is left and is refused when that takes too long", async () => {
		await open(LEVELS, "nLevel := 1;\n");
		(documents.get(LEVELS)!.model as any).deltaDecorations = () => [];
		const line = box(LEVELS, () => typeInto(LEVELS, "nGauge := 4;\n"));
		const edit = (wanted = () => true, came?: number) => runEditorTool({ name: "edit", args: { path: "Levels.ssl", old_text: "nLevel := 1;", new_text: "nLevel := 3;" } }, wanted, came);
		const { typing } = waits;
		waits.typing = 120;
		try {
			const refused = { failed: true, later: true, text: expect.stringMatching(/^NOT CHANGED: the person is typing in Levels.ssl.*tell the person that Levels.ssl is not changed yet/) };
			expect(await edit()).toEqual(refused);
			// One that has waited behind another call has had its time, and is not kept waiting for as long again.
			waits.typing = 5000;
			expect(await edit(() => true, performance.now() - 5000)).toEqual(refused);
			// The turn is stopped: whoever comes next does not wait behind it. It is answered before one that has a second left.
			waits.typing = 60_000;
			const waiting = edit(() => true, performance.now() - 59_000).then(() => "the one with a second left");
			expect(await Promise.race([waiting, edit(() => false).then(({ text }) => text)])).toBe("The user stopped this.");
			await waiting;
			expect([line.open, text(LEVELS)]).toEqual([true, "nLevel := 1;\n"]);
			waits.typing = 5000;
			const made = edit();
			await Bun.sleep(150);
			expect([line.open, text(LEVELS)]).toEqual([true, "nLevel := 1;\n"]);
			commitPendingEdits();
			expect((await made).failed).toBeFalsy();
			expect(text(LEVELS)).toBe("nGauge := 4;\nnLevel := 3;\n");
		} finally {
			waits.typing = typing;
			line.release();
		}
	});

	test("is handed back to copy where it can go nowhere", () => {
		sayNotPutIn("The step you were editing is not in the chart any more.", "Read the\ndepth");
		flush();
		const said = snapshot(state).messages.at(-1)!;
		expect(said.text).toBe("The step you were editing is not in the chart any more. What you typed is not in it: “Read the depth”");
		expect(said.action?.label).toBe("Copy it");
	});
});
