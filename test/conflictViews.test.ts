// The view of a file in conflict: text for as long as there is something to settle, and what is typed meanwhile (ADR 0110).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, files, first, openFile, resetAll, setState, sleep, state, typeInto, until } from "./viewWithFakeServer";

const { editorMode, focusRequest, holdsPendingEdit, openToSide, setEditorMode, setTableTextMode, tableTextMode } = await import("../src/view/state");
const { refreshGit } = await import("../src/view/git");
const { goAlong, noteCursor, resetNavigationTrail } = await import("../src/view/navigation");

const STATIONS = "/ws/stations.csv";
const LEVELS = "/ws/Levels.ssl";
const MARKED = "name,depth\n<<<<<<< HEAD\nupper,4\n=======\nupper,5\n>>>>>>> rain\n";

let listed: object[] = [];
const conflict = (path: string, settled = false) => ({ path, staged: null, unstaged: "conflict", twoTexts: true, ...(settled ? { settled } : {}) });
const git = async (...files: object[]) => {
	listed = files;
	await refreshGit();
	flush();
	await Bun.sleep(1);
	flush();
};
const open = async (path: string, text: string) => {
	files.disk.set(path, { text, mtime: 1 });
	await openFile(path, { keep: true });
	flush();
};
const typed = (path: string, more: string) => (typeInto(path, more), flush());
/** The file is written as it is: nothing of it is unsaved. */
const saved = (path: string) => (setState((s) => void delete s.dirty[path]), flush());

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(async () => {
	resetAll();
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
	flush();
	first.answers = (method: string) => (method === "gitStatus" ? { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, merging: "Merge", files: listed } : method === "docs" ? [] : undefined);
	await git();
});

describe("a file in conflict", () => {
	test("[REQ-26] has its view back once it is settled and saved, and not while somebody types on", async () => {
		await open(STATIONS, "name,depth\nupper,4\n");
		setTableTextMode(STATIONS, false, 0);
		flush();
		await git(conflict(STATIONS));
		expect(tableTextMode(STATIONS, 0)).toBe(true);
		typed(STATIONS, "lower,7\n");
		await git(conflict(STATIONS, true));
		expect(tableTextMode(STATIONS, 0)).toBe(true);
		saved(STATIONS);
		await git(conflict(STATIONS, true));
		expect(tableTextMode(STATIONS, 0)).toBe(false);
	});

	test("[REQ-26] stays text while its open text has git's marks, though the merge was given up elsewhere", async () => {
		await open(STATIONS, MARKED);
		setTableTextMode(STATIONS, false, 0);
		flush();
		await git(conflict(STATIONS));
		await git();
		expect(tableTextMode(STATIONS, 0)).toBe(true);
	});

	test("[REQ-26] is not turned to its text while somebody is at a box in its view, and turns when that is left", async () => {
		await open(LEVELS, ":RETURN 1;\n");
		setEditorMode(0, "blocks");
		flush();
		let [handed, words] = [0, true];
		const release = holdsPendingEdit(() => void handed++, () => words, { of: () => LEVELS });
		await git(conflict(LEVELS));
		await git(conflict(LEVELS));
		await sleep(150);
		flush();
		expect([handed, editorMode(LEVELS, 0)]).toEqual([0, "blocks"]);
		words = false;
		await until(() => (flush(), editorMode(LEVELS, 0) === "text"));
		release();
		await git();
		setEditorMode(0, "text");
	});

	test("[REQ-26] takes the keyboard along when its view turns to text, and only from there", async () => {
		await open(LEVELS, ":RETURN 1;\n");
		setEditorMode(0, "blocks");
		flush();
		await Bun.sleep(1);
		let asked = 0;
		const listening = focusRequest.listen(() => void asked++);
		const has = document.activeElement;
		try {
			(document as any).activeElement = { closest: () => null };
			await git(conflict(LEVELS));
			expect([editorMode(LEVELS, 0), asked]).toEqual(["text", 0]);
			await git();
			(document as any).activeElement = { closest: (where: string) => where === ".editor-sheet" };
			await git(conflict(LEVELS));
			expect([editorMode(LEVELS, 0), asked]).toEqual(["text", 1]);
		} finally {
			listening();
			(document as any).activeElement = has;
			await git();
			setEditorMode(0, "text");
		}
	});

	test("[REQ-26] turned to another view in one half of the window stays text in the other", async () => {
		await open(LEVELS, ":RETURN 1;\n");
		setEditorMode(0, "blocks");
		flush();
		await openToSide(LEVELS);
		flush();
		const halves = () => (flush(), [0, 1].map((group) => editorMode(LEVELS, group)));
		await git(conflict(LEVELS));
		expect(halves()).toEqual(["text", "text"]);
		setEditorMode(1, "blocks");
		expect(halves()).toEqual(["text", "blocks"]);
		setEditorMode(1, "text");
		expect(halves()).toEqual(["text", "text"]);
	});

	test("[REQ-26] that is gone back to leaves its half in Blocks for the others", async () => {
		const RAIN = "/ws/Rain.ssl";
		resetNavigationTrail();
		await open(LEVELS, ":RETURN 1;\n".repeat(60));
		setEditorMode(0, "blocks");
		flush();
		await git(conflict(LEVELS));
		noteCursor({ path: LEVELS, line: 3, column: 1 } as any);
		await open(RAIN, ":RETURN 2;\n");
		noteCursor({ path: RAIN, line: 1, column: 1 } as any);
		await goAlong(-1);
		await Bun.sleep(20);
		flush();
		expect([snapshot(state).groups[0]!.active, editorMode(LEVELS, 0), editorMode(RAIN, 0)]).toEqual([LEVELS, "text", "blocks"]);
		await git();
		expect(editorMode(LEVELS, 0)).toBe("blocks");
	});
});
