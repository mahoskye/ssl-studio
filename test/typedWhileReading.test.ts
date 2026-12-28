// Somebody types in a document that takes no letters: it says why, and a press goes to where it can be written in.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, files, resetAll, setState, state, until } from "./viewWithFakeServer";

const { sayWhyNotWritten } = await import("../src/view/editor/MarkdownLiveEditor");
const { focusRequest, markdownMode, openFile, setMarkdownMode } = await import("../src/view/state");

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/base", name: "base", readOnly: true }] as any }));
	for (const path of ["/ws/CHANGES.md", "/ws/notes.md", "/base/README.md"]) files.disk.set(path, { text: "# Words\n", mtime: 1 });
	flush();
});
const said = () => (flush(), snapshot(state).messages.map((one) => [one.text, one.action?.label]));

test("a document that is open to be read says that nothing was written, once, and is turned to writing where that is asked for", async () => {
	for (const [livePreview, mode] of [[true, "live"], [false, "source"]] as const) {
		setState((s) => void ((s.settings.livePreview = livePreview), (s.messages = [])));
		await openFile("/ws/CHANGES.md");
		setMarkdownMode("/ws/CHANGES.md", "read");
		flush();
		for (let letters = 0; letters < 4; letters++) sayWhyNotWritten("/ws/CHANGES.md");
		expect(said()).toEqual([["CHANGES.md is shown for reading, so nothing was written.", "Write in it"]]);
		expect(markdownMode("/ws/CHANGES.md")).toBe("read");
		// Another document came to the front meanwhile: it is the one that was named that is gone to.
		await openFile("/ws/notes.md");
		let given = "";
		const stop = focusRequest.listen((to: string) => void (given = to));
		snapshot(state).messages[0]!.action!.run();
		await until(() => (flush(), given === "editor" && markdownMode("/ws/CHANGES.md") === mode));
		stop();
		expect(state.groups[state.activeGroup]!.active).toBe("/ws/CHANGES.md");
	}
});

test("a document in a locked folder says that, whichever way it is shown", async () => {
	for (const mode of ["read", "live"] as const) {
		setState((s) => void (s.messages = []));
		await openFile("/base/README.md");
		setMarkdownMode("/base/README.md", mode);
		sayWhyNotWritten("/base/README.md");
		expect(said()).toEqual([["“base” is marked read-only. Unlock the folder to edit this document.", undefined]]);
	}
});
