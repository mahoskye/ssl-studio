// What the app does where the system does not tell it of every change on the disk: Linux with no file watch left, a drive
// that takes none. It says so once, looks for the changes each time the window is come back to, and is watched whole again
// as soon as the system has room.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { createBackend } from "../src/bun/backend";
import { WorkspaceFiles } from "../src/bun/workspace";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { allAnswered } from "./late";
import { connectTestRpc, disconnectTestRpc, first, pushed, resetAll, setState, state, until } from "./viewWithFakeServer";

const { useUnwatched } = await import("../src/view/unwatched");
const { handleRemoteWorkspaceChange } = await import("../src/view/state");

// Git, the disk and a whole window: longer on a busy machine.
setDefaultTimeout(30_000);

const watchWith = WorkspaceFiles.watchWith;
const { changedSince } = WorkspaceFiles.prototype;
const full = (path = "/x") => Object.assign(new Error(`ENOSPC: no space left on device, watch '${path}'`), { code: "ENOSPC", path });
/** The system as it is without a watch for the folders that `refused` names: an error for the first of them comes when the whole folder is asked for, and each asked for by itself is refused. Without `says` that error does not come. */
const system = { asked: [] as string[], told: undefined as undefined | ((event: string, name: string) => void), watchers: [] as EventEmitter[] };
const without = (refused: string[], says = true, none = full) => {
	WorkspaceFiles.watchWith = ((path: string, options: unknown, heard: typeof system.told) => {
		const watcher = Object.assign(new EventEmitter(), { close() {} });
		if (typeof options === "function") {
			if (refused.some((each) => path === join(dir, each))) throw none(path);
			return watcher;
		}
		system.asked.push(basename(path));
		if (refused.includes("")) throw none(path);
		system.watchers.push(watcher);
		system.told = heard;
		if (refused.length && says) setTimeout(() => watcher.emit("error", full(join(path, refused[0]!))));
		return watcher;
	}) as never;
};
const WHY = "no file watch is left. How many one user may have is set by fs.inotify.max_user_watches.";
let dir = "";
let dispose = () => {};
let comesBack: () => void = () => {};
const { addEventListener, removeEventListener } = (globalThis as any).window;

beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	system.asked = [];
	system.watchers = [];
	dir = realpathSync.native(mkdtempSync(join(tmpdir(), "unwatched-")));
	(globalThis as any).window.addEventListener = (event: string, heard: () => void) => void (event === "focus" && (comesBack = heard));
	(globalThis as any).window.removeEventListener = (event: string) => void (event === "focus" && (comesBack = () => {}));
});
afterEach(() => {
	dispose();
	dispose = () => {};
	WorkspaceFiles.watchWith = watchWith;
	WorkspaceFiles.prototype.changedSince = changedSince;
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

/** The project `dir` opened by the app's own side, and what a look at it tells of. */
const open = async (more: string[] = []) => {
	const made = backendOf();
	const project = await made.api.openFolder(dir);
	for (const folder of more) await made.api.addWorkspaceFolder(folder);
	const look = async () => {
		const from = made.of("fileChanged").length;
		await made.api.watchAgain();
		return made.of("fileChanged").slice(from).map(({ path }) => path.slice(dir.length + 1)).sort();
	};
	return { ...made, project, look, says: () => made.of("unwatched") };
};

test("[REQ-17] a folder that the system does not watch whole is named with the reason, whether it refuses at once or after a part of it, and what is open then says it too", async () => {
	mkdirSync(join(dir, "wells"));
	for (const refused of ["", "wells"]) {
		without([refused]);
		const { api, project, says, dispose: end } = await open();
		try {
			await until(() => says().length > 0);
			expect([refused, says()]).toEqual([refused, [{ folders: [{ folder: dir, why: WHY }] }]]);
			// A page that connects only now asks for the project, and has the reason with it.
			expect([(await api.workspace())?.unwatched, refused || project?.unwatched]).toEqual([[{ folder: dir, why: WHY }], refused || [{ folder: dir, why: WHY }]]);
		} finally {
			await end();
		}
	}
});

test("[REQ-17] nothing is said where only folders are not watched of which nothing is told anyway: git's own store and what is installed", async () => {
	for (const each of ["wells", ".git/objects/ab", ".git/refs/heads", "node_modules/chart"]) mkdirSync(join(dir, each), { recursive: true });
	for (const [refused, said] of [[[".git/objects/ab"], 0], [["node_modules/chart", ".git/objects/ab"], 0], [[".git/objects/ab", ".git/refs/heads"], 0], [[".git"], 1], [[".git/objects/ab", "wells"], 1]] as const) {
		without([...refused]);
		const { says, look, dispose: end } = await open();
		try {
			await new Promise((next) => setTimeout(next, 5));
			await look();
			await new Promise((next) => setTimeout(next, 5));
			expect([refused, says().length > 0]).toEqual([refused, said > 0]);
		} finally {
			await end();
		}
	}
});

test("[REQ-17] coming back tells of each file that another program changed, made or deleted since the last look, and only once", async () => {
	mkdirSync(join(dir, "wells"));
	for (const name of ["Depth", "Rain", "Snow", "wells/Level"]) writeFileSync(join(dir, `${name}.ssl`), ":RETURN 1;\n");
	without(["wells"]);
	const { look, says, dispose: end } = await open();
	try {
		await until(() => says().length > 0);
		expect(await look()).toEqual([]);
		writeFileSync(join(dir, "wells/Level.ssl"), ":RETURN 1; /* metres;\n");
		// As long as it was: only its date says so.
		writeFileSync(join(dir, "Depth.ssl"), ":RETURN 2;\n");
		utimesSync(join(dir, "Depth.ssl"), 9, 9);
		writeFileSync(join(dir, "wells/Gauge.ssl"), ":RETURN 2;\n");
		rmSync(join(dir, "Rain.ssl"));
		// Two presses on the window are one look.
		const [one, other] = await Promise.all([look(), look()]);
		expect([one, other]).toEqual([["Depth.ssl", "Rain.ssl", "wells/Gauge.ssl", "wells/Level.ssl"].map((path) => join(path)), one]);
		expect(await look()).toEqual([]);
	} finally {
		await end();
	}
});

test("[REQ-17] watched whole again, it is said once and not looked at any more; while it is not, that is not said", async () => {
	without(["wells"]);
	mkdirSync(join(dir, "wells"));
	const { look, says, of, dispose: end } = await open();
	try {
		await until(() => says().length > 0);
		// Of the part that it has no watch for the system says nothing before the look is done.
		without(["wells"], false);
		await look();
		expect(says().every(({ folders }) => folders.length === 1)).toBe(true);
		WorkspaceFiles.watchWith = watchWith;
		await look();
		expect(says().at(-1)).toEqual({ folders: [] });
		// A Mac tells a new watcher late: it is written until it is heard of.
		const path = join(dir, "Depth.ssl");
		let n = 0;
		await until(() => (writeFileSync(path, `:RETURN ${n++};\n`), of("fileChanged").some((each) => each.path === path)));
		const told = says().length;
		without([]);
		system.asked = [];
		await look();
		expect([says().length, system.asked]).toEqual([told, []]);
	} finally {
		await end();
	}
});

test("[REQ-17] only the folder that is not watched whole is asked for again, and what a watcher says that was replaced counts for nothing", async () => {
	const other = realpathSync.native(mkdtempSync(join(tmpdir(), "stations-")));
	mkdirSync(join(dir, "wells"));
	try {
		without([]);
		const { look, says, api, dispose: end } = await open([other]);
		try {
			const first = system.watchers.findLast((_, i) => system.asked[i] === basename(dir))!;
			without(["wells"]);
			first.emit("error", full());
			await until(() => says().length > 0);
			system.asked = [];
			await look();
			expect(system.asked).toEqual([basename(dir)]);
			without([]);
			await look();
			expect(says().at(-1)).toEqual({ folders: [] });
			const told = says().length;
			first.emit("error", Object.assign(new Error("EIO: i/o error, watch"), { code: "EIO" }));
			expect([says().length, (await api.workspace())?.unwatched]).toEqual([told, undefined]);
		} finally {
			await end();
		}
	} finally {
		rmSync(other, { recursive: true, force: true });
	}
});

test("[REQ-17] of a folder that is gone it is not said that its changes come late: that it is gone is told once, and so is one that is put in its place, with all that is in it", async () => {
	mkdirSync(join(dir, "project"));
	const [root, away] = [join(dir, "project"), join(dir, "away")];
	writeFileSync(join(root, "Depth.ssl"), ":RETURN 1;\n");
	without([]);
	const made = backendOf();
	try {
		await made.api.openFolder(root);
		renameSync(root, away);
		system.watchers.at(-1)!.emit("error", Object.assign(new Error("EPERM: operation not permitted, watch"), { code: "EPERM" }));
		await made.api.watchAgain();
		await made.api.watchAgain();
		expect([made.of("unwatched"), made.of("fileChanged")]).toEqual([[], [{ path: root }]]);
		for (const names of [["Snow.ssl"], []]) {
			rmSync(root, { recursive: true, force: true });
			// Between the two there is none, or the system gives the new one the number of the old.
			await made.api.watchAgain();
			const told = made.of("fileChanged").length;
			mkdirSync(root);
			for (const name of names) writeFileSync(join(root, name), ":RETURN 1;\n");
			system.asked = [];
			for (let times = 0; times < 2; times++) await made.api.watchAgain();
			expect([names, system.asked, made.of("fileChanged").slice(told), made.of("unwatched")]).toEqual([names, ["project"], [root, ...names.map((name) => join(root, name))].map((path) => ({ path })), []]);
		}
	} finally {
		await made.dispose();
	}
});

test("[REQ-17] a folder is not taken for watched again where the system has no watcher left for a part of it, and says nothing of that itself", async () => {
	mkdirSync(join(dir, "wells"));
	without([""]);
	const { look, says, dispose: end } = await open();
	try {
		without(["wells"], false, () => Object.assign(new Error("EMFILE: too many open files, watch"), { code: "EMFILE" }) as never);
		await look();
		expect(says().map(({ folders }) => folders.map(({ folder }: { folder: string }) => folder))).toEqual([[dir], [dir]]);
		expect(says()[1].folders[0].why).toBe(process.platform === "linux" ? "no file watcher is left. How many one user may have is set by fs.inotify.max_user_instances." : "EMFILE: too many open files.");
	} finally {
		await end();
	}
});

test("[REQ-17] a folder of the project that lies in another one is watched and looked at with that one, and not a second time", async () => {
	mkdirSync(join(dir, "wells"));
	writeFileSync(join(dir, "wells/Level.ssl"), ":RETURN 1;\n");
	without([""]);
	const { look, dispose: end } = await open([join(dir, "wells")]);
	try {
		system.asked = [];
		await look();
		writeFileSync(join(dir, "wells/Level.ssl"), ":RETURN 1; /* metres;\n");
		expect([await look(), system.asked]).toEqual([[join("wells/Level.ssl")], [basename(dir), basename(dir)]]);
	} finally {
		await end();
	}
});

test("[REQ-17] while a folder is looked at it may be taken out of the project, or another one opened: nothing more is told of it, and nothing said for the other", async () => {
	const other = realpathSync.native(mkdtempSync(join(tmpdir(), "stations-")));
	const drive = () => Object.assign(new Error("ENOSYS: function not implemented, watch"), { code: "ENOSYS" }) as never;
	let going = () => {};
	try {
		for (const meanwhile of ["taken out", "another project"] as const) {
			WorkspaceFiles.prototype.changedSince = changedSince;
			without([""], true, drive);
			const { api, of, says, dispose: end } = await open([other]);
			try {
				await api.watchAgain();
				writeFileSync(join(other, `Rain${meanwhile.length}.ssl`), ":RETURN 1;\n");
				const [told, said] = [of("fileChanged").length, says().length];
				// Its files are read as they are, and then the project changes before that is told of.
				WorkspaceFiles.prototype.changedSince = async function () {
					const found = await changedSince.call(this);
					if (this.root === other) await new Promise<void>((done) => (going = done));
					return found;
				};
				if (meanwhile === "another project") without([]);
				const before = going;
				const over = api.watchAgain();
				await until(() => going !== before);
				if (meanwhile === "another project") without([""], true, drive);
				await (meanwhile === "taken out" ? api.removeWorkspaceFolder(other) : api.openFolder(other));
				going();
				await over;
				expect([meanwhile, of("fileChanged").slice(told)]).toEqual([meanwhile, []]);
				// That all is watched again is not said where the other project is not.
				if (meanwhile === "another project") expect([says().slice(said).filter(({ folders }) => !folders.length), (await api.workspace())?.unwatched?.length]).toEqual([[], 1]);
			} finally {
				await end();
			}
		}
	} finally {
		rmSync(other, { recursive: true, force: true });
	}
});

/** What the page asks for when a project comes to it. */
const settings = (method: string) => (method === "settings" ? { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) } : undefined);
const inView = (root: string) => ({ root, id: root, name: basename(root), folders: [{ path: root, name: basename(root), primary: true }] }) as any;
const notices = () => snapshot(state).messages.map((each) => each.text);
const output = () => snapshot(state).outputEntries.map((each) => each.text);
const NOTICE = (name: string) => `What other programs change in “${name}” may show late: the system does not watch all of it. It is looked for each time you come back to this window. Output says why.`;

test("[REQ-17] that changes may come late is said once for each project, with the reason in Output at once, once for each folder", async () => {
	const line = (folder: string) => `Not every change in ${folder} is told of by the system: ${WHY}`;
	first.answers = settings;
	// As the project comes with a page that connects after it was opened.
	setState((s) => void (s.workspace = { ...inView("/wells"), unwatched: [{ folder: "/wells", why: WHY }] }));
	createRoot((end) => ((dispose = end), useUnwatched()));
	flush();
	expect([notices(), output().filter((text) => /^Not/.test(text))]).toEqual([[NOTICE("wells")], [line("/wells")]]);
	for (const folders of [["/wells"], [], ["/wells", "/wells/more"], ["/wells"]]) {
		pushed("unwatched", { folders: folders.map((folder) => ({ folder, why: WHY })) });
		flush();
	}
	expect([notices(), output().filter((text) => /^Not/.test(text))]).toEqual([[NOTICE("wells")], [line("/wells"), line("/wells/more")]]);
	await handleRemoteWorkspaceChange({ ...inView("/stations"), unwatched: [{ folder: "/stations", why: WHY }] }, "reset");
	flush();
	expect(notices()).toContain(NOTICE("stations"));
});

test("[REQ-17] coming back to the window asks for a look and has the Explorer read its folders again, but not those of a project opened meanwhile", async () => {
	setState((s) => void (s.workspace = inView("/wells")));
	createRoot((end) => ((dispose = end), useUnwatched()));
	flush();
	let [asked, answer] = [0, () => {}];
	first.answers = (method) => (method === "watchAgain" ? (asked++, new Promise<null>((done) => (answer = () => done(null)))) : settings(method));
	const back = async (meanwhile?: () => Promise<unknown>) => {
		const [version, before] = [snapshot(state).treeVersion, asked];
		comesBack();
		await until(() => asked > before);
		await meanwhile?.();
		flush();
		const now = snapshot(state).treeVersion;
		answer();
		await allAnswered();
		flush();
		return [now - version, snapshot(state).treeVersion - now];
	};
	// Watched whole, the folder may have been replaced: it is asked, and nothing is read again.
	expect(await back()).toEqual([0, 0]);
	pushed("unwatched", { folders: [{ folder: "/wells", why: WHY }] });
	flush();
	expect(await back()).toEqual([0, 1]);
	expect((await back(() => handleRemoteWorkspaceChange(inView("/stations"), "reset")))[1]).toBe(0);
});
