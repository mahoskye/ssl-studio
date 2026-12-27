// An open file that goes on under another path: a new file that is saved the first time, a rename, "Save as". Its text model
// and its views are made anew, and all that one had in the old ones has to be there: the place, the keyboard, and Undo.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush } from "solid-js";
import { realModels } from "./realEditor";
import { connectTestRpc, dialogs, dirty, disconnectTestRpc, documents, fakeModels, files, making, PROCEDURE, resetAll, save, setState, textOf } from "./viewWithFakeServer";

const { fileRenamed, focusRequest, moveTab, newUntitled, openFile } = await import("../src/view/state");
const { forgetPlaces, keptByPath, placesByTab, whileShown } = await import("../src/view/editor/places");

const [demo, fake] = ["/ws/src/Demo.ssl", making.model];
beforeAll(async () => {
	const make = await realModels();
	making.model = (text, language, uri) => {
		const [model, key] = [make(text, language, uri), uri.toString()];
		fakeModels.set(key, model);
		model.onWillDispose(() => fakeModels.get(key) === model && fakeModels.delete(key));
		return model;
	};
	await connectTestRpc();
});
afterAll(async () => {
	making.model = fake;
	await disconnectTestRpc();
});
beforeEach(() => {
	resetAll();
	forgetPlaces();
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
	});
	flush();
});
afterEach(() => resetAll());

/** Types at the end of the text: a step of its own. */
const type = (path: string, text: string) => {
	const model = documents.get(path)!.model as any;
	const { endLineNumber, endColumn } = model.getFullModelRange();
	model.pushStackElement();
	model.pushEditOperations([], [{ range: { startLineNumber: endLineNumber, startColumn: endColumn, endLineNumber, endColumn }, text }], () => null);
	model.pushStackElement();
	flush();
};
const open = async () => {
	if (!files.disk.has(demo)) files.disk.set(demo, { text: PROCEDURE, mtime: 1 });
	await openFile(demo, { keep: true });
	flush();
};
const undo = (path: string) => ((documents.get(path)!.model as any).undo(), flush(), textOf(path));
const redo = (path: string) => ((documents.get(path)!.model as any).redo(), flush(), textOf(path));

describe("a file under another path", () => {
	test("what was typed in a new file can be undone after its first save, and that leaves something to save", async () => {
		const path = newUntitled(0, "ssl");
		type(path, "one;\n");
		type(path, "two;\n");
		dialogs.ask = () => "/ws/src/New.ssl";
		expect(await save(path)).toBe(true);
		flush();
		const saved = "/ws/src/New.ssl";
		expect([textOf(saved), dirty(saved), documents.has(path)]).toEqual(["one;\ntwo;\n", false, false]);
		expect([undo(saved), dirty(saved)]).toEqual(["one;\n", true]);
		expect([redo(saved), dirty(saved)]).toEqual(["one;\ntwo;\n", false]);
		type(saved, "three;\n");
		expect([undo(saved), undo(saved), undo(saved), undo(saved)]).toEqual(["one;\ntwo;\n", "one;\n", "", ""]);
	});

	test("a file that is renamed with something to save has nothing to save once that is undone", async () => {
		await open();
		type(demo, "/* mine;\n");
		expect(dirty(demo)).toBe(true);
		fileRenamed(demo, "/ws/src/Other.ssl");
		flush();
		expect([textOf("/ws/src/Other.ssl"), dirty("/ws/src/Other.ssl")]).toEqual([`${PROCEDURE}/* mine;\n`, true]);
		expect([undo("/ws/src/Other.ssl"), dirty("/ws/src/Other.ssl")]).toEqual([PROCEDURE, false]);
		// Saved, and renamed back: the number of the saved text is still its own.
		type("/ws/src/Other.ssl", "/* again;\n");
		expect(await save("/ws/src/Other.ssl", { format: false })).toBe(true);
		fileRenamed("/ws/src/Other.ssl", demo);
		flush();
		expect(dirty(demo)).toBeFalsy();
		expect([undo(demo), dirty(demo), redo(demo), dirty(demo)]).toEqual([PROCEDURE, true, `${PROCEDURE}/* again;\n`, false]);
	});

	test("after Save as or a rename both have it right: the new file its steps, and what is at the first path none of them", async () => {
		await open();
		type(demo, "/* mine;\n");
		fileRenamed(demo, "/ws/src/Other.ssl");
		flush();
		// Another file has that name by now.
		await open();
		expect([undo(demo), textOf("/ws/src/Other.ssl")]).toEqual([PROCEDURE, `${PROCEDURE}/* mine;\n`]);
		expect(undo("/ws/src/Other.ssl")).toBe(PROCEDURE);

		type(demo, "/* mine;\n");
		dialogs.ask = () => "/ws/src/Copy.ssl";
		expect(await save(demo, { as: true, format: false })).toBe(true);
		flush();
		await open();
		expect([undo(demo), textOf("/ws/src/Copy.ssl"), Boolean(dirty(demo))]).toEqual([PROCEDURE, `${PROCEDURE}/* mine;\n`, false]);
		expect([undo("/ws/src/Copy.ssl"), dirty("/ws/src/Copy.ssl"), files.disk.get(demo)?.text]).toEqual([PROCEDURE, true, PROCEDURE]);
	});

	test("where one was is there, in each group and in all that a view keeps by the path, and the keyboard with it", async () => {
		const shelf = placesByTab<string>();
		const folds = keptByPath(new Map([[demo, "whole"], [`${demo}:12:note`, "a callout"], [`${demo}.bak`, "of another file"]]));
		let at = "line 1";
		let focused = 0;
		const stop = focusRequest.listen(() => void focused++);
		const page = globalThis.document as any;
		const had = [page.activeElement, page.body];
		page.body ??= {};
		try {
			for (const [go, to] of [
				[async () => fileRenamed(demo, "/ws/src/Other.ssl"), "/ws/src/Other.ssl"],
				[async () => fileRenamed("/ws/src", "/ws/scripts"), "/ws/scripts/Demo.ssl"],
				[async () => ((dialogs.ask = () => "/ws/src/Copy.ssl"), expect(await save(demo, { as: true, format: false })).toBe(true)), "/ws/src/Copy.ssl"],
			] as const) {
				resetAll();
				setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] }));
				flush();
				forgetPlaces();
				await open();
				at = "line 1";
				shelf.keep(demo, 1, "the other half");
				const gone = whileShown(() => demo, () => 0, () => shelf.keep(demo, 0, at));
				at = "line 60";
				page.activeElement = page.body;
				focused = 0;
				await go();
				flush();
				gone();
				expect([to, shelf.of(to, 0), shelf.of(to, 1), shelf.of(to, 7), shelf.of(demo, 0)]).toEqual([to, "line 60", "the other half", "line 60", undefined]);
				expect(focused).toBe(1);
				expect([folds.size, folds.get(`${demo}.bak`), folds.get(to), folds.get(`${to}:12:note`)]).toEqual([3, "of another file", "whole", "a callout"]);
				for (const [key, kept] of [...folds]) if (key !== `${demo}.bak`) (folds.delete(key), folds.set(demo + key.slice(to.length), kept));
			}
		} finally {
			stop();
			[page.activeElement, page.body] = had;
		}
	});

	test("the place in a tab goes along to another group, and a file that is closed opens at its top", async () => {
		const [shelf, outlives] = [placesByTab<string>(), placesByTab<string>(4)];
		await open();
		setState((s) => void s.groups.push({ tabs: ["/ws/b.ssl"], active: "/ws/b.ssl" }));
		flush();
		// The other group's view is made after the tab has left the first one, which shows another file by then.
		let front: string | null = demo;
		const gone = whileShown(() => front, () => 0, () => shelf.keep(demo, 0, "group 0"));
		moveTab(demo, 0, 1, null);
		flush();
		front = null;
		expect(shelf.of(demo, 1)).toBe("group 0");
		gone();
		for (const path of ["/ws/a.md", "/ws/b.md", "/ws/c.md"]) outlives.keep(path, 0, path);
		// Beside a group that shows it, another one begins where that one is by now.
		let at = "further down";
		const beside = whileShown(() => demo, () => 0, () => shelf.keep(demo, 0, at));
		expect(shelf.of(demo, 6)).toBe("further down");
		beside();
		at = "elsewhere";
		expect(shelf.of(demo, 6)).toBe("further down");
		forgetPlaces(demo, 0);
		expect(shelf.of(demo, 5)).toBe("further down");
		forgetPlaces(demo);
		forgetPlaces("/ws/c.md");
		expect([shelf.of(demo, 0), outlives.of("/ws/c.md"), outlives.of("/ws/b.md"), outlives.of("/ws/a.md")]).toEqual([undefined, "/ws/c.md", "/ws/b.md", undefined]);
	});
});
