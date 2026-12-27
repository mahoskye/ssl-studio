// A command for the open text works on the text in front. Behind the call graph or a page nobody would see what it does.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { ON_THE_TEXT } from "../src/shared/menuBar";
import { connectTestRpc, disconnectTestRpc, files, resetAll, setState, state, textOf } from "./viewWithFakeServer";

const { openFile } = await import("../src/view/state");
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
