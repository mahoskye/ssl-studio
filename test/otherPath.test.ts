// An open file that goes on under another path: a new file that is saved the first time, a rename, "Save as". Its text model
// and its views are made anew, and all that one had in the old ones has to be there: the place, the keyboard, and Undo.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush } from "solid-js";
import { realModels } from "./realEditor";
import { connectTestRpc, dialogs, dirty, disconnectTestRpc, documents, fakeModels, files, making, PROCEDURE, resetAll, save, setState, textOf } from "./viewWithFakeServer";

const { closeTab, fileRenamed, focusRequest, moveTab, newUntitled, openFile, rememberedPlace, rememberPlace, restoreTabs, takePlaceInHalf } = await import("../src/view/state");
const { forgetPlaces, keptByPath, keptByTab, placesByTab, whileShown } = await import("../src/view/editor/places");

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
		const { _undoRedoService: steps, uri: first } = documents.get(demo)!.model as any;
		dialogs.ask = () => "/ws/src/Copy.ssl";
		expect(await save(demo, { as: true, format: false })).toBe(true);
		flush();
		// Nothing is left for the editor to give the first file back when it is opened again.
		expect(steps.getElements(first).past).toEqual([]);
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

	test("a script beside nothing that shows it says so, so that its place of the last time counts", async () => {
		const shelf = placesByTab<string>();
		const itself = whileShown(() => demo, () => 0, () => shelf.keep(demo, 0, "at its top"));
		expect(shelf.of(demo, 0)).toBeUndefined();
		itself();
	});

	test("where one was goes along to another kind of view, by its line and column: a new file saved as a document, a document made a text", async () => {
		const [documentAt, half] = [placesByTab<string>(4), keptByTab(new Map<string, string>())];
		const place = { line: 2, column: 5, top: 1 };
		await restoreTabs();
		const path = newUntitled(0, "ssl");
		type(path, "# Title\nsome words");
		rememberPlace(path, place);
		// Of an earlier file of that name.
		documentAt.keep("/ws/docs/New.md", 0, "stale");
		half.set("0:/ws/docs/New.md", "stale");
		dialogs.ask = () => "/ws/docs/New.md";
		expect(await save(path)).toBe(true);
		flush();
		expect([rememberedPlace("/ws/docs/New.md"), documentAt.of("/ws/docs/New.md", 0), half.size]).toEqual([place, undefined, 0]);
		// The next new file has the same name, and begins at its top.
		expect([newUntitled(0, "ssl"), rememberedPlace(path)]).toEqual([path, undefined]);

		documentAt.keep("/ws/docs/New.md", 0, "line 9");
		rememberPlace("/ws/docs/New.md", { ...place, line: 1 });
		fileRenamed("/ws/docs/New.md", "/ws/docs/Same.md");
		flush();
		expect(documentAt.of("/ws/docs/Same.md", 0)).toBe("line 9");
		fileRenamed("/ws/docs/Same.md", "/ws/docs/New.txt");
		flush();
		expect([documentAt.of("/ws/docs/New.txt", 0), rememberedPlace("/ws/docs/New.txt")]).toEqual([undefined, { ...place, line: 1 }]);
	});

	test("a script that both halves show is in each where it was left after a restart, and where the half is that stays when one is closed", async () => {
		const line = (n: number) => ({ line: n, column: 1, top: n });
		const root = (to: string) => (setState((s) => void (s.workspace = { root: to, name: "ws", folders: [{ path: to, name: "ws", primary: true }] })), flush());
		/** What was written is read again. */
		const restart = async () => {
			await Bun.sleep(550);
			root("/other");
			rememberedPlace(demo);
			root("/ws");
		};
		await restoreTabs();
		await open();
		setState((s) => void s.groups.push({ tabs: [demo], active: demo }));
		flush();
		let [left, right] = [line(153), line(3)];
		const views = [whileShown(() => demo, () => 0, () => {}, () => left), whileShown(() => demo, () => 1, () => {}, () => right)];
		try {
			// Only the second one moves.
			rememberPlace(demo, (right = line(41)));
			await restart();
			expect([rememberedPlace(demo), takePlaceInHalf(demo, 0), takePlaceInHalf(demo, 1)]).toEqual([line(41), line(153), line(41)]);
			// It counts for the first view there, and not for one that is made later.
			expect(takePlaceInHalf(demo, 1)).toBeUndefined();
			// Under another name before the second half was looked at: its place goes along.
			rememberPlace(demo, right);
			await restart();
			fileRenamed(demo, "/ws/src/Other.ssl");
			flush();
			expect([takePlaceInHalf(demo, 0), takePlaceInHalf("/ws/src/Other.ssl", 0), takePlaceInHalf("/ws/src/Other.ssl", 1)]).toEqual([undefined, line(153), line(41)]);
			fileRenamed("/ws/src/Other.ssl", demo);
			flush();
			// The half that moved last is closed.
			await restart();
			views.pop()!();
			await closeTab(demo, 1);
			flush();
			expect(takePlaceInHalf(demo, 1)).toBeUndefined();
			await restart();
			expect([rememberedPlace(demo), takePlaceInHalf(demo, 0)]).toEqual([line(153), undefined]);
		} finally {
			for (const gone of views) gone();
			localStorage.removeItem("ssl-studio.places:/ws");
		}
	});

	test("Undo stops at the text that was saved before it goes on back", async () => {
		await open();
		/** Letters typed without a pause are one step. */
		const letters = (words: string, path = demo) => {
			const model = documents.get(path)!.model as any;
			const { endLineNumber, endColumn } = model.getFullModelRange();
			for (const [i, text] of [...words].entries()) model.pushEditOperations([], [{ range: { startLineNumber: endLineNumber, startColumn: endColumn + i, endLineNumber, endColumn: endColumn + i }, text }], () => null);
			flush();
		};
		const first = textOf(demo);
		letters("/*one");
		await save(demo);
		letters("two");
		expect(undo(demo)).toBe(`${first}/*one`);
		expect(dirty(demo)).toBeFalsy();
		expect(undo(demo)).toBe(first);
		// "Save as" and a first save make a text of their own, and stop as well.
		letters("/*one");
		dialogs.ask = () => "/ws/src/Copy.ssl";
		expect(await save(demo, { as: true, format: false })).toBe(true);
		flush();
		letters("two", "/ws/src/Copy.ssl");
		expect(undo("/ws/src/Copy.ssl")).toBe(`${first}/*one`);
		const path = newUntitled(0, "ssl");
		letters("/*one", path);
		dialogs.ask = () => "/ws/src/First.ssl";
		expect(await save(path)).toBe(true);
		flush();
		const saved = textOf("/ws/src/First.ssl");
		letters("two", "/ws/src/First.ssl");
		expect([undo("/ws/src/First.ssl"), saved]).toEqual([saved, "/*one"]);
	});

	test("a file that comes to be at the first path is a new one, though the old view kept its place there as it went", async () => {
		const [documentAt, half, folds] = [placesByTab<string>(4), keptByTab(new Map<string, string>()), keptByPath(new Map<string, string>())];
		const note = "/ws/docs/Note.md";
		files.disk.set(note, { text: "# Note\n", mtime: 1 });
		await restoreTabs();
		for (const [go, stays] of [
			[async () => fileRenamed(note, "/ws/docs/Other.md"), false],
			[async () => ((dialogs.ask = () => "/ws/docs/Copy.md"), expect(await save(note, { as: true, format: false })).toBe(true)), true],
		] as const) {
			await openFile(note, { keep: true });
			flush();
			// The views go while the tab gets its new file.
			const gone = focusRequest.listen(() => {
				documentAt.keep(note, 0, "line 9");
				half.set(`0:${note}`, "line 9");
				folds.set(`${note}:3:note`, "folded");
				rememberPlace(note, { line: 9, column: 1, top: 1 });
			});
			const page = globalThis.document as any;
			const had = [page.activeElement, page.body];
			page.body ??= {};
			page.activeElement = page.body;
			try {
				await go();
				flush();
			} finally {
				gone();
				[page.activeElement, page.body] = had;
			}
			expect([documentAt.of(note, 0), folds.has(`${note}:3:note`), Boolean(rememberedPlace(note))]).toEqual(stays ? ["line 9", true, true] : [undefined, false, false]);
			expect(half.size).toBe(0);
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
		// Beside a group that shows it, another one begins where that one is by now, and not at the top where it is itself.
		let at = "further down";
		const beside = whileShown(() => demo, () => 0, () => shelf.keep(demo, 0, at));
		const itself = whileShown(() => demo, () => 6, () => shelf.keep(demo, 6, "at its top"));
		expect(shelf.of(demo, 6)).toBe("further down");
		itself();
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
