// What the app does where the system does not tell it of every change on the disk: Linux with no file watch left, a drive
// that takes none. It says so once, looks for the changes each time the window is come back to, and is watched whole again
// as soon as the system has room.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { createBackend } from "../src/bun/backend";
import { WorkspaceFiles } from "../src/bun/workspace";
import { connectTestRpc, disconnectTestRpc, documents, files, first, openFile, pushed, resetAll, setState, state, textOf, until } from "./viewWithFakeServer";

const { useUnwatched } = await import("../src/view/unwatched");
const { closeTab } = await import("../src/view/state");

const watchWith = WorkspaceFiles.watchWith;
const full = () => Object.assign(new Error("ENOSPC: no space left on device, watch '/x'"), { code: "ENOSPC" });
let dir = "";
let dispose = () => {};
let comesBack: () => void = () => {};
const { addEventListener, removeEventListener } = (globalThis as any).window;

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	dir = realpathSync.native(mkdtempSync(join(tmpdir(), "unwatched-")));
	(globalThis as any).window.addEventListener = (event: string, heard: () => void) => void (event === "focus" && (comesBack = heard));
	(globalThis as any).window.removeEventListener = (event: string) => void (event === "focus" && (comesBack = () => {}));
});
afterEach(() => {
	dispose();
	dispose = () => {};
	WorkspaceFiles.watchWith = watchWith;
	first.answers = () => undefined;
	Object.assign((globalThis as any).window, { addEventListener, removeEventListener });
	rmSync(dir, { recursive: true, force: true });
});

/** The app's own side of it, with what it says to the window. */
const backendOf = () => {
	const said: [string, any][] = [];
	const made = createBackend({ emit: (event, payload) => void said.push([event, payload]), pick: async () => null, trash: async () => {}, app: "test", kind: "app", quit: () => {} });
	return { ...made, said, of: (event: string) => said.filter(([name]) => name === event).map(([, payload]) => payload) };
};

test("[REQ-17] a folder that the system does not watch whole is named, whether it refuses at once or after a part of it, and Output has the reason", async () => {
	for (const at of ["once", "later"]) {
		WorkspaceFiles.watchWith = (() => {
			if (at === "once") throw full();
			const part = Object.assign(new EventEmitter(), { close() {} });
			setTimeout(() => part.emit("error", full()));
			return part;
		}) as never;
		const { api, dispose: end, of } = backendOf();
		try {
			const opened = await api.openFolder(dir);
			await until(() => of("unwatched").length > 0);
			expect([at, of("unwatched")]).toEqual([at, [{ folders: [dir] }]]);
			if (at === "once") expect(opened?.unwatched).toEqual([dir]);
			expect(of("output").some(({ level, text }) => level === "warn" && text.includes(dir) && text.includes("ENOSPC"))).toBe(true);
		} finally {
			await end();
		}
	}
});

test("[REQ-17] asked again when the system has room, the folder is watched whole, and what changes in it is told of", async () => {
	WorkspaceFiles.watchWith = (() => {
		throw full();
	}) as never;
	const { api, dispose: end, of } = backendOf();
	try {
		await api.openFolder(dir);
		await api.watchAgain();
		// Still none: that is not said to be mended.
		expect(of("unwatched").at(-1)).toEqual({ folders: [dir] });
		WorkspaceFiles.watchWith = watchWith;
		await api.watchAgain();
		expect(of("unwatched").at(-1)).toEqual({ folders: [] });
		// A Mac tells a new watcher late: it is written until it is heard of.
		const path = join(dir, "Depth.ssl");
		let n = 0;
		await until(() => (writeFileSync(path, `:RETURN ${n++};\n`), of("fileChanged").some((each) => each.path === path)));
		// Watched whole, it is not begun anew with each press on the window.
		const told = of("unwatched").length;
		await api.watchAgain();
		expect(of("unwatched").length).toBe(told);
	} finally {
		await end();
	}
});

const opened = async () => {
	const [kept, typed, gone] = ["/ws/Kept.ssl", "/ws/Typed.ssl", "/ws/Gone.ssl"];
	for (const path of [kept, typed, gone]) files.disk.set(path, { text: ":RETURN 1;\n", mtime: 1 });
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
	for (const path of [kept, typed, gone]) await openFile(path, { keep: true });
	createRoot((end) => ((dispose = end), useUnwatched()));
	flush();
	return { kept, typed, gone };
};
const notices = () => snapshot(state).messages.map((each) => each.text);

test("[REQ-17] that changes may come late is said once for a project, and no more when it goes for another folder of it too", async () => {
	await opened();
	expect(notices()).toEqual([]);
	for (const folders of [["/ws"], [], ["/ws", "/ws/more"]]) {
		pushed("unwatched", { folders });
		flush();
	}
	expect(notices()).toEqual(["What other programs change in “ws” may show late: the system does not watch all of it. It is looked for each time you come back to this window. Output says why."]);
	expect(snapshot(state).workspace?.unwatched).toEqual(["/ws", "/ws/more"]);
});

test("[REQ-17] coming back to the window shows what other programs changed there, keeps what was typed, and asks the system again", async () => {
	const { kept, typed, gone } = await opened();
	let asked = 0;
	first.answers = (method) => (method === "watchAgain" ? (asked++, null) : undefined);
	const changeOutside = () => {
		files.disk.set(kept, { text: ":RETURN 2;\n", mtime: 2 });
		files.disk.set(typed, { text: ":RETURN 2;\n", mtime: 2 });
		files.disk.delete(gone);
	};
	(documents.get(typed)!.model as any).setValue(":RETURN 3;\n");
	flush();
	// Where the system tells of all, nothing is read again for it.
	comesBack();
	await until(() => true);
	expect(asked).toBe(0);
	pushed("unwatched", { folders: ["/ws"] });
	flush();
	changeOutside();
	const version = snapshot(state).treeVersion;
	comesBack();
	await until(() => snapshot(state).treeVersion > version);
	flush();
	const { conflicts, treeVersion } = snapshot(state);
	expect([asked, textOf(kept), textOf(typed), conflicts[typed], conflicts[gone], treeVersion]).toEqual([1, ":RETURN 2;\n", ":RETURN 3;\n", true, "gone", version + 1]);
	for (const path of [kept, typed, gone]) await closeTab(path, undefined, { discard: true });
});
