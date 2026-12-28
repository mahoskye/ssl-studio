// A command for the open text works on the text in front. Behind the call graph or a page nobody would see what it does.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { ON_THE_TEXT } from "../src/shared/menuBar";
import { connectTestRpc, disconnectTestRpc, files, resetAll, setState, state, textOf } from "./viewWithFakeServer";

const { markdownMode, openFile, setMarkdownMode } = await import("../src/view/state");
const { runCommand } = await import("../src/view/commands");

const query = "/ws/src/Lots.sql";
beforeAll(() => connectTestRpc());
afterAll(() => disconnectTestRpc());
beforeEach(() => {
	resetAll();
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
	});
	flush();
});
afterEach(() => {
	setState((s) => { s.centerView = "editors"; });
	resetAll();
});

const said = () => snapshot(state).messages.map((m) => m.text);
const run = async (id: string) => {
	setState((s) => { s.messages = []; });
	flush();
	runCommand(id);
	await Bun.sleep(30);
	flush();
	return said();
};

test("a command for the open text says that its file is not in front, and leaves the file alone", async () => {
	const text = "select   LOTNO from LOTS where   ACTIVE='Y'";
	files.disk.set(query, { text, mtime: 1 });
	await openFile(query, { keep: true });
	for (const view of ["graph", "welcome"] as const) {
		setState((s) => { s.centerView = view; });
		for (const id of ["format", "wrap-region", "md-toc"]) expect([view, id, await run(id)]).toEqual([view, id, ["Lots.sql is not in front. Go to it first."]]);
		expect(textOf(query)).toBe(text);
	}
	// In front of nothing it does its work, or says for itself why not.
	setState((s) => { s.centerView = "editors"; });
	expect((await run("format")).join()).not.toContain("in front");
	// Saving is for the file, seen or not, and "Go to line" brings its file to the front.
	expect(["save", "save-as", "go-to-line", "close"].filter((id) => ON_THE_TEXT.has(id))).toEqual([]);
	expect(["format", "format-modified", "copy-designer", "debug-toggle-breakpoint"].filter((id) => !ON_THE_TEXT.has(id))).toEqual([]);
});

test("a command for a document's text says what it needs where there is no text to change", async () => {
	const NEEDS_A_DOCUMENT = "Open a Markdown document first.";
	const FOR_A_TABLE = "That is for a table in a document.";
	const FOR_READING = "The document is shown for reading. Switch it to Live or Source to change it.";
	const [table, paper, code] = ["/ws/registry/settings.csv", "/ws/docs/wells.md", "/ws/src/Depth.ssl"];
	files.disk.set(table, { text: "Key,Value\nDIP,3", mtime: 1 });
	files.disk.set(paper, { text: "| A | B |\n| --- | --- |\n| one | 1 |", mtime: 1 });
	files.disk.set(code, { text: "x := 1;", mtime: 1 });
	const sayings = async (path: string) => {
		await openFile(path, { keep: true });
		return [...(await run("md-table-row-below")), ...(await run("md-bold"))];
	};
	expect(await sayings(table)).toEqual([FOR_A_TABLE, NEEDS_A_DOCUMENT]);
	expect(await sayings(code)).toEqual([FOR_A_TABLE, NEEDS_A_DOCUMENT]);
	await openFile(paper, { keep: true });
	setMarkdownMode(paper, "read");
	flush();
	expect(await sayings(paper)).toEqual([FOR_READING, FOR_READING]);
	expect([table, paper, code].map((path) => textOf(path))).toEqual([table, paper, code].map((path) => files.disk.get(path)!.text));
});

test("a table that is put into a document shown for reading goes into its text, wherever the keyboard was before", async () => {
	const paper = "/ws/docs/wells.md";
	files.disk.set(paper, { text: "| A | B |\n| --- | --- |\n| one | 1 |", mtime: 1 });
	await openFile(paper, { keep: true });
	setMarkdownMode(paper, "read");
	flush();
	const did: string[] = [];
	const live = { path: paper, leaveBox: () => did.push("leaves the cell"), runAction: (id: string) => (did.push(id), true) };
	// The live view is there some time after it was turned to.
	const { registerLiveEditor } = await import("../src/view/editor/liveBridge");
	setTimeout(() => registerLiveEditor(state.activeGroup, live as any), 5);
	try {
		runCommand("md-insert-table");
		await Bun.sleep(80);
		flush();
		expect(markdownMode(paper)).toBe("live");
		expect(did).toEqual(["leaves the cell", "md-table-insert"]);
	} finally {
		registerLiveEditor(state.activeGroup, undefined);
	}
});
