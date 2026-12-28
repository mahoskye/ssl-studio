// Somebody types in a document that takes no letters: it says why, and a press goes to where it can be written in.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { answered, connectTestRpc, disconnectTestRpc, files, resetAll, setState, state, until } from "./viewWithFakeServer";

const { MarkdownLiveEditor } = await import("../src/view/editor/MarkdownLiveEditor");
const { Modal } = await import("../src/view/modal");
const { closeTab, focusRequest, markdownMode, openFile, setMarkdownMode } = await import("../src/view/state");

const g = globalThis as any;
/** The window's own ears, and what has the keyboard. The document is drawn without a page (`__sslCaptureJsx`). */
let ears = new EventTarget();
const [listen, unlisten, had] = [g.window.addEventListener, g.window.removeEventListener, g.document.activeElement];
/** What a page has and there is none here: nothing is painted, and no element is there. */
const NO_PAGE = { HTMLElement: class {}, HTMLInputElement: class {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
const were = Object.fromEntries(Object.keys(NO_PAGE).map((name) => [name, g[name]]));
let dispose: (() => void)[] = [];

beforeAll(async () => (Object.assign(g, NO_PAGE), await connectTestRpc()));
afterAll(async () => (Object.assign(g, were), await disconnectTestRpc()));
beforeEach(() => {
	resetAll();
	ears = new EventTarget();
	g.window.addEventListener = ears.addEventListener.bind(ears);
	g.window.removeEventListener = ears.removeEventListener.bind(ears);
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/base", name: "base", readOnly: true }] as any }));
	for (const path of ["/ws/CHANGES.md", "/ws/notes.md", "/base/README.md"]) files.disk.set(path, { text: "# Words\n", mtime: 1 });
	flush();
});
afterEach(() => {
	putAway();
	Object.assign(g.window, { addEventListener: listen, removeEventListener: unlisten });
	g.document.activeElement = had;
});
const putAway = () => {
	for (const end of dispose.splice(0)) end();
	flush();
};
const drawn = <T>(what: () => T): T => {
	g.__sslCaptureJsx = true;
	try {
		return createRoot((end) => (dispose.push(end), what()));
	} finally {
		delete g.__sslCaptureJsx;
	}
};
/** The document as the editor's group shows it, with the keyboard in it: on a link, say. */
const show = (path: string, mode: "live" | "read", group = 0) => {
	const link = { closest: () => null };
	(drawn(() => MarkdownLiveEditor({ path, group, mode })) as any).props.ref({ contains: (el: unknown) => el === link });
	flush();
	g.document.activeElement = link;
};
const press = (...keys: string[]) => {
	for (const key of keys) ears.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 0 }));
};
const said = () => (flush(), snapshot(state).messages.map((one) => [one.text, one.action?.label]));
const READING = ["CHANGES.md is shown for reading, so nothing was written.", "Write in it"];

test("a document that is open to be read says that nothing was written, once, and is turned to writing where that is asked for", async () => {
	for (const [livePreview, mode] of [[true, "live"], [false, "source"]] as const) {
		setState((s) => void ((s.settings.livePreview = livePreview), (s.messages = [])));
		await openFile("/ws/CHANGES.md");
		setMarkdownMode("/ws/CHANGES.md", "read");
		show("/ws/CHANGES.md", "read");
		press("ArrowDown", " ");
		expect(said()).toEqual([]);
		press(..."gauge");
		expect(said()).toEqual([READING]);
		expect(markdownMode("/ws/CHANGES.md")).toBe("read");
		putAway();
		// Another document came to the front meanwhile: it is the one that was named that is gone to.
		await openFile("/ws/notes.md");
		// The keyboard is given to it once it can be written in: before that there is no cursor to give it to.
		let given = "";
		const stop = focusRequest.listen((to: string) => void (given = `${to}, ${(flush(), markdownMode("/ws/CHANGES.md"))}`));
		snapshot(state).messages[0]!.action!.run();
		await until(() => (flush(), given === `editor, ${mode}`));
		stop();
		expect(state.groups[state.activeGroup]!.active).toBe("/ws/CHANGES.md");
	}
});

test("a document in a locked folder says that, whichever way it is shown", async () => {
	for (const mode of ["read", "live"] as const) {
		setState((s) => void (s.messages = []));
		await openFile("/base/README.md");
		setMarkdownMode("/base/README.md", mode);
		show("/base/README.md", mode);
		press("g");
		expect(said()).toEqual([["“base” is marked read-only. Unlock the folder to edit this document.", undefined]]);
		putAway();
	}
});

test("nothing is said of a document that can be written in, of one beside the one in front, or while a dialog is open", async () => {
	await openFile("/ws/CHANGES.md");
	show("/ws/CHANGES.md", "live");
	press("g");
	expect(said()).toEqual([]);
	putAway();
	show("/ws/CHANGES.md", "read", 1);
	press("g");
	expect(said()).toEqual([]);
	putAway();
	show("/ws/CHANGES.md", "read");
	drawn(() => Modal({ class: "dialog", label: "Stations", onClose: () => {}, children: null as any }));
	flush();
	press("g");
	expect(said()).toEqual([]);
	// The dialog is put away, and the keyboard is in the document again.
	dispose.pop()!();
	flush();
	press("g");
	expect(said()).toEqual([READING]);
});

test("nothing is said to a key that something else has taken, nor while another view stands where the documents are", async () => {
	await openFile("/ws/CHANGES.md");
	setMarkdownMode("/ws/CHANGES.md", "read");
	// Something of the app that listened before the document came, and something that listens since, ahead of what it presses.
	const taken: string[] = [];
	const takes = (name: string, key: string) => (e: Event) => void ((e as KeyboardEvent).key === key && (taken.push(name), e.preventDefault()));
	ears.addEventListener("keydown", takes("before", "7"));
	show("/ws/CHANGES.md", "read");
	ears.addEventListener("keydown", takes("since", "8"), true);
	press("7", "8");
	expect([taken, said()]).toEqual([["before", "since"], []]);
	for (const centerView of ["graph", "settings"] as const) {
		setState((s) => void (s.centerView = centerView));
		flush();
		press("9");
		expect(said()).toEqual([]);
	}
	setState((s) => void (s.centerView = "editors"));
	flush();
	press("9");
	expect(said()).toEqual([READING]);
});

test("a document that is not there any more is not turned to writing, and the keyboard is left where it is", async () => {
	const given: string[] = [];
	await openFile("/ws/CHANGES.md");
	setMarkdownMode("/ws/CHANGES.md", "read");
	show("/ws/CHANGES.md", "read");
	press("g");
	expect(said()).toEqual([READING]);
	const { action } = snapshot(state).messages[0]!;
	putAway();
	await openFile("/ws/notes.md");
	setMarkdownMode("/ws/notes.md", "read");
	await closeTab("/ws/CHANGES.md");
	files.disk.delete("/ws/CHANGES.md");
	flush();
	const stop = focusRequest.listen((to: string) => void given.push(to));
	action!.run();
	await until(() => said().length === 2);
	await answered();
	flush();
	stop();
	expect([state.groups[0]!.tabs, state.groups[0]!.active, given]).toEqual([["/ws/notes.md"], "/ws/notes.md", []]);
	expect([markdownMode("/ws/notes.md"), said()]).toEqual(["read", [READING, ["/ws/CHANGES.md is not there", undefined]]]);
});
