// What the app does where the system does not tell it of every change on the disk: Linux with no file watch left, a drive
// that takes none. It says so once, looks for the changes each time the window is come back to, and is watched whole again
// as soon as the system has room.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EventEmitter } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRoot, flush, snapshot } from "solid-js";
import { createBackend } from "../src/bun/backend";
import { WorkspaceFiles } from "../src/bun/workspace";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { allAnswered } from "./late";
import { linkFolder } from "./machine";
import { connectTestRpc, disconnectTestRpc, files, first, handshake, lsp, openFile, PROCEDURE, pushed, resetAll, serverRuns, session, setState, SILENT, sleep, state, textOf, until } from "./viewWithFakeServer";

const { useUnwatched } = await import("../src/view/unwatched");
const { loadImageUrl } = await import("../src/view/editor/imageResolve");
const { handleRemoteWorkspaceChange, scriptsChanged } = await import("../src/view/state");

// Git, the disk and a whole window: longer on a busy machine.
setDefaultTimeout(30_000);

const { watchWith, watchCoalesceMs } = WorkspaceFiles;
const { changedSince } = WorkspaceFiles.prototype;
const full = (path = "/x") => Object.assign(new Error(`ENOSPC: no space left on device, watch '${path}'`), { code: "ENOSPC", path });
/** The system as it is without a watch for the folders that `refused` names: an error for the first of them comes when the whole folder is asked for, and each asked for by itself is refused. Without `says` that error does not come. */
const system = { asked: [] as string[], told: undefined as undefined | ((event: string, name: string) => void), watchers: [] as EventEmitter[] };
const without = (refused: string[], says = true, none = full) => {
	WorkspaceFiles.watchWith = ((path: string, options: unknown, heard: typeof system.told) => {
		// As the system's own, it says that it is closed, a moment later.
		const watcher = Object.assign(new EventEmitter(), { close: () => queueMicrotask(() => watcher.emit("close")) });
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
	Object.assign(WorkspaceFiles, { watchWith, watchCoalesceMs });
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

/** What is told of folders that are replaced, by their names, and how often the language server is started anew for them. */
const replacedIn = (made: ReturnType<typeof backendOf>) => {
	let [from, starts] = [0, 0];
	made.api.lspRestart = async () => void starts++;
	return () => {
		const all = made.of("folderReplaced");
		const now = [all.slice(from).map(({ path }) => basename(path)), starts];
		[from, starts] = [all.length, 0];
		return now;
	};
};

test("[REQ-17] of a folder that is gone it is not said that its changes come late: that it is gone is told once, and so is that there is one again, and of none that is in it by itself", async () => {
	mkdirSync(join(dir, "project"));
	const [root, away] = [join(dir, "project"), join(dir, "away")];
	writeFileSync(join(root, "Depth.ssl"), ":RETURN 1;\n");
	without([]);
	const made = backendOf();
	const told = replacedIn(made);
	try {
		await made.api.openFolder(root);
		await made.api.watchAgain();
		expect(told()).toEqual([[], 0]);
		renameSync(root, away);
		system.watchers.at(-1)!.emit("error", Object.assign(new Error("EPERM: operation not permitted, watch"), { code: "EPERM" }));
		await made.api.watchAgain();
		await made.api.watchAgain();
		expect([told(), made.of("unwatched")]).toEqual([[["project"], 1], []]);
		for (const names of [["Snow.ssl"], []]) {
			rmSync(root, { recursive: true, force: true });
			// Between the two there is none, or the system gives the new one the number of the old.
			await made.api.watchAgain();
			told();
			mkdirSync(root);
			for (const name of names) writeFileSync(join(root, name), ":RETURN 1;\n");
			system.asked = [];
			for (let times = 0; times < 2; times++) await made.api.watchAgain();
			expect([names, system.asked, told(), made.of("fileChanged"), made.of("unwatched")]).toEqual([names, ["project"], [["project"], 1], [], []]);
		}
	} finally {
		await made.dispose();
	}
});

test("[REQ-17] a folder that was away while a file of it was read is told of when it is there again, though it is the same one: what was read then counts as gone, and nothing else says that it is not", async () => {
	const [root, away] = [join(dir, "project"), join(dir, "away")];
	mkdirSync(join(root, "wells"), { recursive: true });
	for (const name of ["Dry.ssl", "wells/Level.ssl"]) writeFileSync(join(root, name), ":RETURN 1;\n");
	without([]);
	const made = backendOf();
	const told = replacedIn(made);
	const reads = (name: string) => made.api.read(join(root, name)).then(() => "read", () => "not read");
	const look = async () => (await made.api.watchAgain(), told());
	try {
		await made.api.openFolder(root);
		told();
		// A file that is not there says nothing of the folder.
		expect([await reads("Snow.ssl"), await look()]).toEqual(["not read", [[], 0]]);
		renameSync(root, away);
		renameSync(away, root);
		expect([await reads("Dry.ssl"), await look()]).toEqual(["read", [[], 0]]);
		renameSync(root, away);
		expect(await reads("wells/Level.ssl")).toBe("not read");
		renameSync(away, root);
		expect([await look(), await look()]).toEqual([[["project"], 1], [[], 0]]);
		// Looked at while it is away as well, it is told of twice, and not at each look.
		renameSync(root, away);
		expect([await reads("Dry.ssl"), await look(), await reads("Dry.ssl"), await look()]).toEqual(["not read", [["project"], 1], "not read", [[], 0]]);
		renameSync(away, root);
		expect([await look(), await look()]).toEqual([[["project"], 1], [[], 0]]);
	} finally {
		await made.dispose();
	}
});

test("[REQ-17] a folder that was put in the place of another one is not taken for watched whole where the system has no watch left for a part of it, and says nothing of that itself", async () => {
	const root = join(dir, "project");
	mkdirSync(root);
	without([]);
	const made = backendOf();
	try {
		await made.api.openFolder(root);
		renameSync(root, join(dir, "away"));
		mkdirSync(join(root, "wells"), { recursive: true });
		without(["project/wells"], false);
		await made.api.watchAgain();
		expect(made.of("unwatched")).toEqual([{ folders: [{ folder: root, why: WHY }] }]);
	} finally {
		await made.dispose();
	}
});

test("[REQ-17] a watch that ended by itself was for another folder than the one that stands there, whatever number the system gives that one; one that the app ends was not", async () => {
	const other = realpathSync.native(mkdtempSync(join(tmpdir(), "stations-")));
	try {
		for (const ends of ["close", "error"]) {
			without([]);
			const made = await open();
			const told = replacedIn(made);
			try {
				// With a folder more all are asked for anew, and the language server starts with it.
				mkdirSync(join(other, ends));
				await made.api.addWorkspaceFolder(join(other, ends));
				await allAnswered();
				expect([ends, told()]).toEqual([ends, [[], 1]]);
				await made.api.watchAgain();
				expect([ends, told()]).toEqual([ends, [[], 0]]);
				const watcher = system.watchers.findLast((_, at) => system.asked[at] === basename(dir))!;
				if (ends === "close") watcher.emit("close");
				else {
					// The folder is there again by the time of the next look, with its number.
					const away = `${dir}-away`;
					renameSync(dir, away);
					watcher.emit("error", Object.assign(new Error("EPERM: operation not permitted, watch"), { code: "EPERM" }));
					renameSync(away, dir);
				}
				await made.api.watchAgain();
				await made.api.watchAgain();
				expect([ends, told(), made.of("unwatched")]).toEqual([ends, [[basename(dir)], 1], []]);
			} finally {
				await made.dispose();
			}
		}
	} finally {
		rmSync(other, { recursive: true, force: true });
	}
});

test("[REQ-17] of the folders of the project that lie in a folder of it each is told of that is another one since, together and at once, and none for a new date, a file in it, or another folder", async () => {
	for (const each of ["wells/deep", "wells-old", "notes"]) mkdirSync(join(dir, each), { recursive: true });
	// Told of at once, and not a moment later with what else is told of by then.
	WorkspaceFiles.watchCoalesceMs = 0;
	const swapped = (path: string) => (renameSync(join(dir, path), join(dir, `was-${system.asked.length}-${basename(path)}`)), mkdirSync(join(dir, path), { recursive: true }));
	without([]);
	const made = await open([join(dir, "wells"), join(dir, "wells/deep"), join(dir, "wells-old")]);
	const told = replacedIn(made);
	/** The system names the folder, or what is in it, as something that changed. */
	const says = (path: string) => (system.told!("rename", join(path)), told());
	const last = () => made.of("fileChanged").at(-1)?.path;
	try {
		utimesSync(join(dir, "wells"), 9, 9);
		expect([says("wells"), last()]).toEqual([[[], 0], join(dir, "wells")]);
		writeFileSync(join(dir, "wells/Level.ssl"), ":RETURN 1;\n");
		expect(says("wells/Level.ssl")).toEqual([[], 0]);
		swapped("notes");
		expect([says("notes"), last()]).toEqual([[[], 0], join(dir, "notes")]);

		swapped("wells/deep");
		expect(says("wells/deep")).toEqual([["deep"], 1]);
		expect(says("wells/deep")).toEqual([[], 0]);
		// The folder within is another one with the one that it lies in.
		swapped("wells");
		mkdirSync(join(dir, "wells/deep"));
		expect(says("wells")).toEqual([["wells", "deep"], 1]);
		expect(says("wells/deep")).toEqual([[], 0]);
		// Not told of by the system, it is found on coming back.
		swapped("wells-old");
		await made.api.watchAgain();
		expect(told()).toEqual([["wells-old"], 1]);
		await made.api.watchAgain();
		expect(told()).toEqual([[], 0]);
	} finally {
		await made.dispose();
	}
});

test("[REQ-17] a project folder within another one that is opened by a link is told of at once as well when it is another one since", async () => {
	mkdirSync(join(dir, "wells/gauges"), { recursive: true });
	const link = `${dir}-link`;
	symlinkSync(join(dir, "wells"), link, "junction");
	WorkspaceFiles.watchCoalesceMs = 0;
	without([]);
	const made = backendOf();
	const told = replacedIn(made);
	try {
		await made.api.openFolder(link);
		await made.api.addWorkspaceFolder(join(link, "gauges"));
		told();
		renameSync(join(dir, "wells/gauges"), join(dir, "was"));
		mkdirSync(join(dir, "wells/gauges"));
		system.told!("rename", "gauges");
		expect(told()).toEqual([["gauges"], 1]);
	} finally {
		await made.dispose();
		rmSync(link, { force: true });
	}
});

/** Two projects, each a repository with the same script in it, and the link that is opened and leads to the first. */
const linked = async () => {
	const at = (name: string) => join(dir, name);
	const git = (name: string, ...args: string[]) => expect([name, args, Bun.spawnSync(["git", "-C", at(name), "-c", "user.name=T", "-c", "user.email=t@example.com", ...args]).exitCode]).toEqual([name, args, 0]);
	for (const name of ["spring", "autumn"]) {
		mkdirSync(at(name));
		writeFileSync(join(at(name), "Level.ssl"), `:RETURN "${name}";\n`);
		git(name, "init", "-q", "-b", name);
		git(name, "add", "-A");
		git(name, "commit", "-qm", name);
	}
	const turn = (to: string, link = "project") => (rmSync(at(link), { force: true }), linkFolder(at(to), at(link)));
	turn("spring");
	without([]);
	const made = backendOf();
	const told = replacedIn(made);
	const read = (path: string) => made.api.read(at(path)).then(({ text }) => text, (e) => String(e.message).replaceAll(dir, "").replaceAll("\\", "/"));
	return { ...made, at, turn, told, read };
};

test("[REQ-17] a project folder that is a link is read, written and asked git of where the link leads once another program has turned it, and nothing outside of that is", async () => {
	const { api, dispose, at, turn, told, read } = await linked();
	const seen = async () => [await read("project/Level.ssl"), (await api.gitStatus())?.branch, (await api.history(at("project/Level.ssl"))).length];
	try {
		mkdirSync(at("elsewhere"));
		writeFileSync(at("elsewhere/Secret.ssl"), ":RETURN 0;\n");
		for (const name of ["spring", "autumn"]) linkFolder(at("elsewhere"), at(`${name}/out`));
		await api.openFolder(at("project"));
		await api.write(at("project/Level.ssl"), ':RETURN "spring, mended";\n');
		expect(await seen()).toEqual([':RETURN "spring, mended";\n', "spring", 1]);

		turn("autumn");
		await api.watchAgain();
		expect(told()).toEqual([["project"], 1]);
		expect(await seen()).toEqual([':RETURN "autumn";\n', "autumn", 0]);
		await api.write(at("project/Level.ssl"), ':RETURN "autumn, mended";\n');
		expect([readFileSync(at("autumn/Level.ssl"), "utf8"), readFileSync(at("spring/Level.ssl"), "utf8")]).toEqual([':RETURN "autumn, mended";\n', ':RETURN "spring, mended";\n']);
		// What lies outside is refused as before: by a link in it that leads out, by a way up, and the folder it led to.
		for (const path of ["project/out/Secret.ssl", "elsewhere/Secret.ssl", "spring/Level.ssl"]) expect(await read(path)).toBe(`outside the workspace: /${path}`);
		await expect(api.write(at("project/out/New.ssl"), "")).rejects.toThrow("outside the workspace");
		await api.watchAgain();
		expect(told()).toEqual([[], 0]);

		// The way back, with the history that was kept there. In between there is no folder at all.
		rmSync(at("project"), { force: true });
		await api.watchAgain();
		turn("spring");
		await api.watchAgain();
		expect(await seen()).toEqual([':RETURN "spring, mended";\n', "spring", 1]);
		// The folder is moved, and the link is made to lead there: the same folder at another place.
		renameSync(at("spring"), at("summer"));
		turn("summer");
		await api.watchAgain();
		expect(await read("project/Level.ssl")).toBe(':RETURN "spring, mended";\n');
	} finally {
		await dispose();
	}
});

test("[REQ-17] a project folder that was none when it was opened is not followed when a link stands in its place, nor is a link beside it", async () => {
	const { api, dispose, at, told, read } = await linked();
	try {
		mkdirSync(at("spring/gauges"));
		writeFileSync(at("autumn/Secret.ssl"), ":RETURN 0;\n");
		await api.openFolder(at("spring"));
		await api.addWorkspaceFolder(at("spring/gauges"));
		told();
		rmSync(at("spring/gauges"), { recursive: true });
		linkFolder(at("autumn"), at("spring/gauges"));
		for (let times = 0; times < 2; times++) await api.watchAgain();
		expect(told()).toEqual([["gauges"], 1]);
		expect(await read("spring/gauges/Secret.ssl")).toBe("outside the workspace: /spring/gauges/Secret.ssl");
		expect(await read("spring/Level.ssl")).toBe(':RETURN "spring";\n');
	} finally {
		await dispose();
	}
});

/** Ways in which a link stands since where a folder stood, on the way that the project's own link leads: how it is opened, and what another program does. */
const LED_OUT: [string, (at: (name: string) => string, link: (to: string, name: string) => void) => () => void][] = [
	["the folder that the link leads to", (at, link) => (link("spring", "project"), () => (renameSync(at("spring"), at("was")), link("autumn", "spring")))],
	["a folder in the middle of the way", (at, link) => (mkdirSync(at("water/deep"), { recursive: true }), cpSync(at("spring"), at("water/deep/spring"), { recursive: true }), link("water/deep/spring", "project"), () => (mkdirSync(at("other")), renameSync(at("autumn"), at("other/spring")), renameSync(at("water/deep"), at("was")), link("other", "water/deep")))],
	["the folder at the end of two links", (at, link) => (link("spring", "second"), link("second", "project"), () => (renameSync(at("spring"), at("was")), link("autumn", "spring")))],
	["a folder that another link leads to", (at, link) => (link("spring", "project"), () => (mkdirSync(at("water")), link("autumn", "water/in"), rmSync(at("project"), { force: true }), link("water/in", "project")))],
	["a folder on the way to where the link leads now", (at, link) => (link("spring", "project"), () => (mkdirSync(at("water")), cpSync(at("autumn"), at("water/spring"), { recursive: true }), link("water", "through"), rmSync(at("project"), { force: true }), link("through/spring", "project")))],
	["the folder, in other capitals", (at, link) => (link("spring", "project"), () => (renameSync(at("spring"), at("was")), link("autumn", "SPRING"), rmSync(at("project"), { force: true }), link("SPRING", "project")))],
	["the folder that holds the project's", (at, link) => (mkdirSync(at("water")), renameSync(at("spring"), at("water/project")), link("water", "held"), () => (mkdirSync(at("other")), renameSync(at("autumn"), at("other/project")), renameSync(at("water"), at("was")), link("other", "water")))],
];

test("[REQ-17] a link that stands since where a real folder was does not lead out of the project, wherever on the way it stands", async () => {
	for (const [what, opened] of LED_OUT) {
		const { api, dispose, at, read } = await linked();
		rmSync(at("project"), { force: true });
		const then = opened(at, (to, name) => linkFolder(at(to), at(name)));
		const project = existsSync(at("held")) ? "held/project" : "project";
		try {
			await api.openFolder(at(project));
			expect(await read(`${project}/Level.ssl`)).toBe(':RETURN "spring";\n');
			expect((await api.gitStatus())?.branch).toBe("spring");
			then();
			// It does lead there, or nothing is asked here. A commit would have something to take.
			expect(readFileSync(at(`${project}/Level.ssl`), "utf8")).toBe(':RETURN "autumn";\n');
			writeFileSync(at(`${project}/Put.ssl`), "");
			const git = (...args: string[]) => Bun.spawnSync(["git", "-C", at(project), "-c", "user.name=T", "-c", "user.email=t@example.com", ...args]).stdout.toString().trim();
			git("add", "Put.ssl");
			for (let times = 0; times < 2; times++) {
				await api.watchAgain();
				expect([what, await read(`${project}/Level.ssl`)]).toEqual([what, `outside the workspace: /${project}/Level.ssl`]);
				await expect(api.write(at(`${project}/Level.ssl`), "")).rejects.toThrow("outside the workspace");
				await expect(api.create(at(`${project}/New.ssl`), "file")).rejects.toThrow("outside the workspace");
				expect(await api.gitCommit("Led out").then(() => "made", () => "refused")).toBe("refused");
				expect((await api.gitStatus().catch(() => null))?.branch).not.toBe("autumn");
			}
			expect([readFileSync(at(`${project}/Level.ssl`), "utf8"), existsSync(at(`${project}/New.ssl`)), git("log", "--format=%s")]).toEqual([':RETURN "autumn";\n', false, "autumn"]);
		} finally {
			await dispose();
		}
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir);
	}
});

test("[REQ-17] each of the links that a project folder was opened by may be turned, also one that another one leads through", async () => {
	const { api, dispose, at, turn, read } = await linked();
	try {
		turn("spring", "second");
		turn("second");
		await api.openFolder(at("project"));
		for (const name of ["autumn", "spring"]) {
			turn(name, "second");
			await api.watchAgain();
			expect(await read("project/Level.ssl")).toBe(`:RETURN "${name}";\n`);
			expect((await api.gitStatus())?.branch).toBe(name);
		}
		// By the first alone, and back to both.
		turn("autumn");
		await api.watchAgain();
		expect(await read("project/Level.ssl")).toBe(':RETURN "autumn";\n');
		turn("second");
		await api.watchAgain();
		expect(await read("project/Level.ssl")).toBe(':RETURN "spring";\n');
	} finally {
		await dispose();
	}
});

test("[REQ-17] a link that is turned to a folder that another window has open is said to be open there", async () => {
	const { api, dispose, of, at, turn } = await linked();
	const other = backendOf();
	try {
		await other.api.openFolder(at("autumn"));
		await api.openFolder(at("project"));
		expect(of("notice")).toEqual([]);
		turn("autumn");
		await api.watchAgain();
		await until(() => of("notice").length > 0);
		expect(of("notice")[0].text).toStartWith("project is open in another window");
	} finally {
		await dispose();
		await other.dispose();
	}
});

test("[REQ-17] a link that is turned to a folder in which nothing is to be written is not written through, and what it enclosed before is watched by itself", async () => {
	const { api, dispose, at, turn, told, read } = await linked();
	try {
		mkdirSync(at("spring/gauges"));
		await api.openFolder(at("project"));
		await api.addWorkspaceFolder(at("spring/gauges"));
		await api.addWorkspaceFolder(at("autumn"), { readOnly: true });
		await api.write(at("project/Level.ssl"), ":RETURN 1;\n");
		told();
		turn("autumn");
		system.asked = [];
		await api.watchAgain();
		expect(told()).toEqual([["project"], 1]);
		expect(system.asked).toContain("gauges");
		await expect(api.write(at("project/Level.ssl"), ":RETURN 2;\n")).rejects.toThrow("read-only");
		expect(await read("project/Level.ssl")).toBe(':RETURN "autumn";\n');
	} finally {
		await dispose();
	}
});

test("[REQ-17] a folder that is another one since is told of also where a folder comes to the project, or goes, before the window is come back to", async () => {
	const other = realpathSync.native(mkdtempSync(join(tmpdir(), "stations-")));
	mkdirSync(join(dir, "wells"));
	without([]);
	const made = backendOf();
	const told = replacedIn(made);
	const swapped = (n: number) => (renameSync(join(dir, "wells"), join(dir, `was-${n}`)), mkdirSync(join(dir, "wells")));
	try {
		await made.api.openFolder(join(dir, "wells"));
		told();
		swapped(1);
		await made.api.addWorkspaceFolder(other);
		expect(told()[0]).toEqual(["wells"]);
		swapped(2);
		await made.api.removeWorkspaceFolder(other);
		expect(told()[0]).toEqual(["wells"]);
		await made.api.watchAgain();
		expect(told()).toEqual([[], 0]);
	} finally {
		await made.dispose();
		rmSync(other, { recursive: true, force: true });
	}
});

test("[REQ-17] of a folder that is not watched whole and is another one since, the files are not told of one by one as well, and those of the one around it are", async () => {
	mkdirSync(join(dir, "wells"));
	without([""]);
	const made = await open([join(dir, "wells")]);
	const told = replacedIn(made);
	try {
		await made.look();
		renameSync(join(dir, "wells"), `${dir}-away`);
		mkdirSync(join(dir, "wells"));
		for (const name of ["wells/Level.ssl", "Depth.ssl"]) writeFileSync(join(dir, name), ":RETURN 1;\n");
		// The one around it is looked through, and it with that one.
		const through: string[] = [];
		WorkspaceFiles.prototype.changedSince = function () {
			return through.push(basename(this.root)), changedSince.call(this);
		};
		expect([await made.look(), told(), through]).toEqual([["Depth.ssl"], [["wells"], 1], [basename(dir)]]);
		expect([await made.look(), told()]).toEqual([[], [[], 0]]);
	} finally {
		await made.dispose();
		rmSync(`${dir}-away`, { recursive: true, force: true });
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

/** What the language server hears of files, without what it is asked. */
const heard = () => lsp.sent.splice(0).flatMap(({ id, method, params }) => (id !== undefined || !/didChangeWatchedFiles|didSave/.test(method!) ? [] : method === "textDocument/didSave" ? [`saved ${params.textDocument.uri}`] : params.changes.map((each: any) => `${["", "made", "changed", "gone"][each.type]} ${each.uri}`)));

test("[REQ-17] of the file of an open script that changed on the disk, or is there again, the language server hears as of one that was saved, or it does not read it; of any other only what became of it", async () => {
	setState((s) => void (s.workspace = inView("/wells")));
	first.answers = settings;
	await serverRuns((request) => (request.method === "initialize" ? handshake : SILENT));
	await session.waitReady();
	for (const name of ["Depth", "Level"]) files.disk.set(`/wells/${name}.ssl`, { text: PROCEDURE, mtime: 1 });
	await openFile("/wells/Depth.ssl", { keep: true });
	await until(() => lsp.sent.some(({ method }) => method === "textDocument/didOpen"));
	heard();
	const after = async (name: string) => (pushed("fileChanged", { path: `/wells/${name}.ssl` }), await allAnswered(), heard());
	files.disk.set("/wells/Depth.ssl", { text: `${PROCEDURE}\n`, mtime: 2 });
	expect([await after("Depth"), await after("Level")]).toEqual([["changed file:///wells/Depth.ssl", "saved file:///wells/Depth.ssl"], ["changed file:///wells/Level.ssl"]]);
	for (const name of ["Depth", "Level"]) files.disk.delete(`/wells/${name}.ssl`);
	expect([await after("Depth"), await after("Level")]).toEqual([["gone file:///wells/Depth.ssl"], ["gone file:///wells/Level.ssl"]]);
});

test("[REQ-17] of a folder that came, went or is another one it is told what it is now, also where the system names only the folder, as Windows does", async () => {
	for (const each of ["wells/deep", "notes"]) mkdirSync(join(dir, each), { recursive: true });
	writeFileSync(join(dir, "wells/deep/Level.ssl"), ":RETURN 1;\n");
	writeFileSync(join(dir, "notes/Read.md"), "# Read\n");
	without([]);
	const { api, of, dispose: end } = await open();
	/** What is said of these, each as the system names it, told in one breath. */
	const says = async (...events: [event: string, path: string][]) => {
		const from = of("fileChanged").length;
		for (const [event, path] of [...events, ["change", "Last.md"]] as const) system.told!(event, join(path));
		await until(() => of("fileChanged").at(-1)?.path === join(dir, "Last.md") && of("fileChanged").length > from);
		return of("fileChanged").slice(from, -1).map(({ path, folder }) => [path.slice(dir.length + 1).replaceAll("\\", "/"), folder]);
	};
	const [scripts, none, gone] = [{ here: true, scripts: true }, { here: true, scripts: false }, { here: false, scripts: false }];
	try {
		expect(await says(["rename", "wells"], ["rename", "wells/deep"], ["rename", "wells/deep/Level.ssl"])).toEqual([["wells", scripts], ["wells/deep", undefined], ["wells/deep/Level.ssl", undefined]]);
		// Windows says that a folder changed for each file that is made in it.
		expect(await says(["change", "wells"], ["rename", "notes"], ["rename", "notes/Read.md"], ["rename", "wells-old"])).toEqual([["wells", undefined], ["notes", none], ["notes/Read.md", undefined], ["wells-old", gone]]);
		// The language server would follow a link, and read what lies outside.
		linkFolder(join(dir, "wells"), join(dir, "link"));
		expect(await says(["rename", "link"])).toEqual([["link", gone]]);
		// What the app itself has moved it knows.
		await api.rename(join(dir, "wells"), join(dir, "gauges"));
		expect(await says(["rename", "wells"], ["rename", "gauges"], ["rename", "gauges/deep"])).toEqual([["gauges/deep", undefined]]);
	} finally {
		await end();
	}
});

test("[REQ-17] the language server forgets what was in a folder within the project that is another one since, and reads what is there and the open scripts in it, and the call graph is told", async () => {
	setState((s) => void (s.workspace = inView("/wells")));
	first.answers = settings;
	await serverRuns((request) => (request.method === "initialize" ? handshake : SILENT));
	await session.waitReady();
	files.disk.set("/wells/deep/Depth.ssl", { text: PROCEDURE, mtime: 1 });
	await openFile("/wells/deep/Depth.ssl", { keep: true });
	await until(() => lsp.sent.some(({ method }) => method === "textDocument/didOpen"));
	heard();
	const graph: unknown[] = [];
	const stop = scriptsChanged.listen(({ path, folder }) => graph.push([path, folder]));
	const after = async (path: string, folder?: { here: boolean; scripts: boolean }) => (pushed("fileChanged", { path, folder }), await allAnswered(), heard());
	const [here, gone] = [{ here: true, scripts: true }, { here: false, scripts: false }];
	try {
		expect(await after("/wells/deep", here)).toEqual(["gone file:///wells/deep", "made file:///wells/deep", "changed file:///wells/deep/Depth.ssl", "saved file:///wells/deep/Depth.ssl"]);
		expect(await after("/wells/old", gone)).toEqual(["gone file:///wells/old"]);
		expect(await after("/wells/notes")).toEqual([]);
		expect(graph).toEqual([["/wells/deep", here], ["/wells/deep/Depth.ssl", undefined], ["/wells/old", gone]]);
	} finally {
		stop();
	}
});

test("[REQ-17] a folder of the project that is another one since is read again by all who had read what is in it: its tabs, the call graph, the project's settings and what it is", async () => {
	const project = inView("/wells");
	project.folders.push({ path: "/stations", name: "stations", primary: false });
	setState((s) => void (s.workspace = project));
	const asked: string[] = [];
	first.answers = (method) => (asked.push(method), settings(method));
	await serverRuns((request) => (request.method === "initialize" ? handshake : SILENT));
	await session.waitReady();
	for (const path of ["/stations/Rain.ssl", "/wells/Depth.ssl", "/wells/notes.md"]) {
		files.disk.set(path, { text: "1\n", mtime: 1 });
		await openFile(path, { keep: true });
		files.disk.set(path, { text: "2\n", mtime: 2 });
	}
	await allAnswered();
	const graph: string[] = [];
	const stop = scriptsChanged.listen(({ path }) => graph.push(path));
	try {
		asked.length = 0;
		pushed("folderReplaced", { path: "/wells" });
		await until(() => ["/wells/Depth.ssl", "/wells/notes.md"].every((path) => textOf(path) === "2\n"));
		await allAnswered();
		// The graph has all scripts of the folder to read again, also those that no tab has.
		expect(graph).toContain("/wells");
		expect([textOf("/stations/Rain.ssl"), ["settings", "project"].filter((method) => asked.includes(method))]).toEqual(["1\n", ["settings", "project"]]);
	} finally {
		stop();
	}
});

test("[REQ-17] a plan is checked again once the language server knows the folder that was put in the place of a project folder", async () => {
	setState((s) => void (s.workspace = inView("/wells")));
	const asked: string[] = [];
	first.answers = (method, args) => (asked.push(method === "read" ? String(args[0]) : method), method === "files" ? [] : settings(method));
	const starts = async () => (await serverRuns((request) => (request.method === "initialize" ? handshake : SILENT)), await session.waitReady());
	await starts();
	files.disk.set("/wells/Wells.plan.json", { text: JSON.stringify({ version: 1, title: "Wells", nodes: [], edges: [] }), mtime: 1 });
	await openFile("/wells/Wells.plan.json", { keep: true });
	// It is checked as it opens, and once more when the server should have read all.
	while (asked.filter((method) => method === "files").length < 2) await sleep(10);
	pushed("folderReplaced", { path: "/wells" });
	await allAnswered();
	session.reset();
	lsp.sent = [];
	asked.length = 0;
	await starts();
	// With what its paper says now: the one that was read is of the folder that was there.
	await until(() => asked.includes("files") && asked.includes("/wells/Wells.plan.md"));
});

test("[REQ-17] a picture of a folder that is another one since is read again, and not shown as it was", async () => {
	setState((s) => void (s.workspace = inView("/wells")));
	flush();
	let shown = "MQ==";
	first.answers = (method) => (method === "image" ? { type: "image/png", base64: shown } : method === "files" ? ["/wells/Level.png"] : settings(method));
	const picture = async () => (await loadImageUrl("Level.png", "/wells/notes.md"))?.url;
	expect(await picture()).toBe("data:image/png;base64,MQ==");
	shown = "Mg==";
	expect(await picture()).toBe("data:image/png;base64,MQ==");
	pushed("folderReplaced", { path: "/wells" });
	expect(await picture()).toBe("data:image/png;base64,Mg==");
	await allAnswered();
});
