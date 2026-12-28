// What is typed in a box of a view, and in no document yet, when somebody else changes a file: the agent, or another
// program on the disk (`settleTyping`, state.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, files, first, openFile, resetAll, setState, state, typeInto } from "./viewWithFakeServer";

const { documents, fileChangedOnDisk, holdsPendingEdit, settleTyping } = await import("../src/view/state");
const { sayNotPutIn } = await import("../src/view/notPutIn");

const LEVELS = "/ws/Levels.ssl";
const RAIN = "/ws/Rain.ssl";
const open = async (path: string, text: string) => {
	files.disk.set(path, { text, mtime: 1 });
	await openFile(path, { keep: true });
	flush();
};
/** A box with words in it for `path`, and what became of them. */
const box = (path: string | undefined, take: () => void = () => {}, stays = false) => {
	const its = { words: true, asked: 0 };
	const release = holdsPendingEdit(() => { if (its.words) its.asked++, (its.words = false), take(); }, () => its.words, path ? { of: () => path, stays } : {});
	return Object.assign(its, { release });
};

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
	flush();
	first.answers = () => undefined;
});

describe("what is typed in a box while somebody else changes a file", () => {
	test("goes in first where it is for a line of that file, and is left alone everywhere else", async () => {
		const [line, elsewhere, step, search] = [box(LEVELS), box(RAIN), box(LEVELS, undefined, true), box(undefined)];
		await settleTyping(LEVELS);
		expect([line, elsewhere, step, search].map((each) => each.asked)).toEqual([1, 0, 0, 0]);
		for (const each of [line, elsewhere, step, search]) each.release();
	});

	test("does not go in in the middle of a word", async () => {
		const line = box(LEVELS);
		let since = 0;
		const settled = settleTyping(LEVELS, () => since);
		await Bun.sleep(150);
		expect(line.asked).toBe(0);
		since = 5000;
		await settled;
		expect(line.asked).toBe(1);
		line.release();
	});

	test("is an unsaved change like any other when the file changes on the disk, and the file is not read over it", async () => {
		await open(LEVELS, "nLevel := 1;\n");
		const line = box(LEVELS, () => typeInto(LEVELS, "nLevel := 2;\n"));
		files.disk.set(LEVELS, { text: "nLevel := 7;\n", mtime: 2 });
		await fileChangedOnDisk(LEVELS);
		flush();
		expect(documents.get(LEVELS)!.model.getValue()).toBe("nLevel := 2;\nnLevel := 1;\n");
		expect([snapshot(state).dirty[LEVELS], snapshot(state).conflicts[LEVELS]]).toEqual([true, true]);
		line.release();
	});

	test("is handed back to copy where it can go nowhere", () => {
		sayNotPutIn("The step you were editing is not in the chart any more.", "Read the\ndepth");
		flush();
		const said = snapshot(state).messages.at(-1)!;
		expect(said.text).toBe("The step you were editing is not in the chart any more. What you typed is not in it: “Read the depth”");
		expect(said.action?.label).toBe("Copy it");
	});
});
