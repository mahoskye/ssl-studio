// Where a file is saved, and which folder is opened, is browsed for (ADR 0092): what the backend says of the disk,
// what the dialog makes of what is typed and clicked, and what it will not do.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createRoot, flush } from "solid-js";
import { createBackend, type Host } from "../src/bun/backend";
import { browse, isHiddenName, pathAsTyped, places } from "../src/bun/places";
import { nameTrouble, splitTyped, wayFrom, withAnyEnding, withEnding } from "../src/shared/browsePath";
import { DialogQueue, type PathBrowserOptions, type PathBrowserRequest } from "../src/view/dialogQueue";
import { connectTestRpc, dialogs, dirty, disconnectTestRpc, documents, files, first, openChanged, PROCEDURE, resetAll, save, setState, state, textOf, typeInto, until } from "./viewWithFakeServer";

const { createPathBrowserState } = await import("../src/view/PathBrowser");
const { newUntitled } = await import("../src/view/state");
const { exportPlace } = await import("../src/view/exportPlace");

const base = realpathSync(mkdtempSync(join(tmpdir(), "ssl-browse-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const project = join(base, "lab");
const beside = join(base, "Handed over");
beforeAll(() => {
	for (const dir of [join(project, "docs", "notes"), join(project, "src"), join(project, ".git"), beside]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(project, "docs", "Plan.md"), "# Plan\n");
	writeFileSync(join(project, "docs", "list 10.csv"), "a\n");
	writeFileSync(join(project, "docs", "list 9.csv"), "a\n");
	writeFileSync(join(project, ".hidden"), "");
});

describe("what is typed", () => {
	test("a name, a way from here, and a whole path are told apart", () => {
		expect(splitTyped("Minutes.md")).toEqual({ path: false, whole: false, home: false });
		expect(splitTyped("docs/Minutes.md")).toEqual({ path: true, whole: false, home: false });
		expect(splitTyped("..")).toEqual({ path: true, whole: false, home: false });
		expect(splitTyped("~/Documents")).toEqual({ path: true, whole: true, home: true });
		expect(splitTyped("C:\\lims")).toEqual({ path: true, whole: true, home: false });
		expect(splitTyped("\\\\server\\share")).toEqual({ path: true, whole: true, home: false });
	});

	test("a way leads from the folder shown, and a rooted one from its drive", () => {
		expect(wayFrom("/ws/docs", "notes/a.md")).toBe("/ws/docs/notes/a.md");
		expect(wayFrom("/ws/docs", "../a.md")).toBe("/ws/a.md");
		expect(wayFrom("/ws/docs", "/tmp/a.md")).toBe("/tmp/a.md");
		expect(wayFrom("C:\\ws\\docs", "\\out\\a.md")).toBe("C:\\out\\a.md");
		expect(wayFrom("C:\\ws", "\\\\server\\share\\a.md")).toBe("\\\\server\\share\\a.md");
		expect(wayFrom("/ws", '"/tmp/with blank/a.md"')).toBe("/tmp/with blank/a.md");
	});

	test("a name gets the ending its kind of file has, and keeps one it may have", () => {
		expect(withEnding("changed", [".csv", ".tsv"])).toBe("changed.csv");
		expect(withEnding("changed.TSV", [".csv", ".tsv"])).toBe("changed.TSV");
		expect(withEnding("release 5.1", [".docx"])).toBe("release 5.1.docx");
		expect(withAnyEnding("Notes", ".md")).toBe("Notes.md");
		expect(withAnyEnding("Notes.txt", ".md")).toBe("Notes.txt");
		expect(withAnyEnding(".gitignore", ".md")).toBe(".gitignore.md");
	});

	test("a name no system takes, or Windows does not, is said to be one", () => {
		expect(nameTrouble("Minutes 2026.md")).toBe("");
		for (const name of ["a:b.md", "what?.md", "ends.", "AUX.csv", ".git"]) expect(nameTrouble(name)).not.toBe("");
	});
});

describe("what the disk holds", () => {
	test("folders come first, then files, numbers in their order, and what the system hides is marked", async () => {
		const found = await browse(join(project, "docs"));
		expect(found.there).toBe(true);
		expect(found.entries.map((entry) => entry.name)).toEqual(["notes", "list 9.csv", "list 10.csv", "Plan.md"]);
		const top = await browse(project);
		expect(top.entries.filter((entry) => entry.hidden).map((entry) => entry.name)).toEqual([".git", ".hidden"]);
		expect(isHiddenName("System Volume Information", "win32")).toBe(true);
		expect(isHiddenName("System Volume Information", "linux")).toBe(false);
	});

	test("a file is named with the folder it is in, and a folder that is not there is no error", async () => {
		expect(await browse(join(project, "docs", "Plan.md"))).toMatchObject({ path: join(project, "docs"), file: "Plan.md", there: true });
		expect(await browse(join(project, "exports"))).toEqual({ path: join(project, "exports"), there: false, entries: [], more: 0 });
		await expect(browse("docs")).rejects.toThrow("not a whole path");
	});

	test("a path is taken as a person writes one, and their own folders are there to begin from", async () => {
		expect(pathAsTyped("~/x", base)).toBe(join(base, "x"));
		expect(pathAsTyped(`"${project}"`, base)).toBe(project);
		const home = join(base, "home");
		mkdirSync(join(home, "Documents"), { recursive: true });
		const found = await places(home, process.platform, {});
		expect(found.slice(0, 2)).toEqual([{ name: "Home", path: home }, { name: "Documents", path: join(home, "Documents") }]);
		expect(found.some((place) => place.name === "Downloads")).toBe(false);
	});

	test("a link to a folder is a folder", async () => {
		// Windows makes a junction of it, which needs no leave.
		symlinkSync(beside, join(project, "src", "out"), "junction");
		expect((await browse(join(project, "src"))).entries).toEqual([expect.objectContaining({ name: "out", kind: "dir" })]);
		rmSync(join(project, "src", "out"));
	});
});

const host = (extra: Partial<Host> = {}): Host => ({ app: "test", kind: "app", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {}, ...extra }) as Host;
async function on(extra: Partial<Host>, work: (api: ReturnType<typeof createBackend>["api"]) => Promise<void>) {
	const backend = createBackend(host(extra), project);
	await backend.ready;
	try {
		await work(backend.api);
	} finally {
		backend.dispose();
	}
}

describe("what may be written outside the open folders", () => {
	test("in the app an export goes where it is said, whole, and over the one before", async () => {
		await on({}, async (api) => {
			const path = join(beside, "list.csv");
			await api.writeOutside(path, "one\n");
			await api.writeOutside(path, "two\n");
			expect(readFileSync(path, "utf8")).toBe("two\n");
			expect((await browse(beside)).entries.map((entry) => entry.name)).toEqual(["list.csv"]);
			const word = await api.exportDocx({ path: join(beside, "Plan.docx"), title: "Plan", markdown: "# Plan\n\nText.\n" });
			expect(word.path).toBe(join(beside, "Plan.docx"));
			expect(readFileSync(word.path).subarray(0, 2).toString()).toBe("PK");
		});
	});

	test("nothing is written into an open folder that way, nor into Git's own", async () => {
		await on({}, async (api) => {
			await expect(api.writeOutside(join(project, "docs", "x.csv"), "x")).rejects.toThrow("inside an open folder");
			await expect(api.writeOutside(join(beside, ".git", "config"), "x")).rejects.toThrow(".git");
			await expect(api.writeOutside("x.csv", "x")).rejects.toThrow("not a whole path");
			expect(existsSync(join(beside, ".git"))).toBe(false);
		});
	});

	test("a browser tab writes nowhere but in the open folders", async () => {
		await on({ kind: "browser", restrictPaths: true }, async (api) => {
			await expect(api.writeOutside(join(beside, "tab.csv"), "x")).rejects.toThrow("outside the workspace");
			await expect(api.browseNewFolder(join(beside, "tab"))).rejects.toThrow("outside the workspace");
			await expect(api.exportDocx({ path: join(beside, "tab.docx"), title: "t", markdown: "t" })).rejects.toThrow("outside the workspace");
			await api.browseNewFolder(join(project, "docs", "made"));
			expect(existsSync(join(project, "docs", "made"))).toBe(true);
			rmSync(join(project, "docs", "made"), { recursive: true });
			expect(existsSync(join(beside, "tab.csv"))).toBe(false);
		});
	});

	test("only what was exported there is opened from the notice", async () => {
		await on({}, async (api) => {
			writeFileSync(join(beside, "other.csv"), "x");
			await expect(api.openExternal(join(beside, "other.csv"))).rejects.toThrow();
			rmSync(join(beside, "other.csv"));
		});
	});
});

describe("the questions", () => {
	test("no question of the app asks for a path to be typed", () => {
		const view = join(import.meta.dir, "../src/view");
		const asking = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(view)].flatMap((file) => [...readFileSync(join(view, file), "utf8").matchAll(/\bask\(\s*([`"'][^`"']*)/g)].map((found) => `${file}: ${found[1]!.replace(/\$\{[^}]*\}/g, "")}`));
		expect(asking.length).toBeGreaterThan(10);
		expect(asking.filter((question) => /\bpath\b|\bwhere to\b|\b(?:folder|file) to\b/i.test(question))).toEqual([]);
	});
});

describe("the dialog", () => {
	beforeAll(connectTestRpc);
	afterAll(disconnectTestRpc);
	let end = () => {};
	beforeEach(() => {
		end();
		resetAll();
		first.answers = (method, args) =>
			method === "browse" ? browse(args[0] as string | undefined, base) : method === "browsePlaces" ? [{ name: "Home", path: base }] : method === "browseNewFolder" ? (mkdirSync(args[0] as string), null) : undefined;
	});
	afterAll(() => end());

	const within = [{ name: "lab", path: project }];
	/** The dialog as it opens, and what it came to. */
	async function open(options: Partial<PathBrowserOptions>) {
		let request: PathBrowserRequest | null = null;
		const queue = DialogQueue.unified((overlay) => (request = overlay as PathBrowserRequest | null));
		const picked: unknown[] = [];
		void queue.browsePath({ title: "Save it", mode: "save", dir: project, ...options }).then((answer) => picked.push(answer));
		const req = request!;
		const pb = createRoot((dispose) => {
			end = dispose;
			return createPathBrowserState(req, (answer) => queue.finishOverlay(req, answer));
		});
		const settled = async () => {
			for (let i = 0; i < 4; i++) await until(() => (flush(), !pb.busy())), await new Promise((done) => setTimeout(done, 5));
			flush();
		};
		void pb.start();
		await settled();
		const enter = async (text: string) => {
			pb.type(text);
			flush();
			await pb.accept();
			await settled();
		};
		return { pb, picked, settled, enter, names: () => pb.rows().map((row) => row.name) };
	}

	test("a file is saved under the name typed, in the folder that was gone into", async () => {
		const { pb, picked, settled, enter, names } = await open({ within, name: "Untitled-1.md", ending: ".md" });
		expect(names()).toEqual(["docs", "src"]);
		expect(pb.crumbs().map((crumb) => crumb.label)).toEqual(["lab"]);
		pb.activate(pb.rows()[0]);
		await settled();
		expect(names()).toEqual(["..", "notes", "list 9.csv", "list 10.csv", "Plan.md"]);
		expect(pb.crumbs().map((crumb) => crumb.label)).toEqual(["lab", "docs"]);
		expect(pb.typed()).toBe("Untitled-1.md");
		await enter("Minutes");
		expect(picked).toEqual([{ path: join(project, "docs", "Minutes.md"), replacing: false }]);
	});

	test("a file that is there is replaced only once that is said yes to, and a no keeps the dialog", async () => {
		const { pb, picked, settled, enter } = await open({ within, dir: join(project, "docs"), name: "x.md" });
		await enter("Plan.md");
		expect(picked).toEqual([]);
		expect(pb.taken()).toBe(join(project, "docs", "Plan.md"));
		// Enter again is no yes.
		await pb.accept();
		await settled();
		expect(picked).toEqual([]);
		pb.type("Plan 2.md");
		flush();
		expect(pb.taken()).toBe(null);
		await enter("Plan.md");
		await pb.accept(true);
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "Plan.md"), replacing: true }]);
	});

	test("one that must be new is refused there, and one that is only opened is taken", async () => {
		const list = await open({ within, dir: join(project, "docs"), endings: [".csv"], existing: "refuse" });
		await list.enter("list 9");
		expect(list.picked).toEqual([]);
		expect(list.pb.problem()).toBe("list 9.csv is here already. Give it another name.");
		const note = await open({ within, dir: join(project, "docs"), endings: [".md"], existing: "take" });
		await note.enter("Plan");
		expect(note.picked).toEqual([{ path: join(project, "docs", "Plan.md"), replacing: true }]);
	});

	test("what belongs in the project is not saved outside it, by a click, a way typed or a link up", async () => {
		const { pb, picked, enter, names } = await open({ within, name: "a.md" });
		expect(names()).not.toContain("..");
		for (const way of ["../a.md", join(beside, "a.md"), "~/a.md", ".."]) {
			await enter(way);
			expect(pb.problem()).toContain("outside lab");
			expect(pb.dir()).toBe(project);
		}
		expect(picked).toEqual([]);
	});

	test("a folder typed is gone into, a file in one is asked about there, and a slip makes no folder", async () => {
		const { pb, picked, settled, enter } = await open({ within, name: "a.md" });
		await enter("docs/notes");
		expect(pb.dir()).toBe(join(project, "docs", "notes"));
		expect(pb.typed()).toBe("a.md");
		await enter("../Plan.md");
		expect(pb.dir()).toBe(join(project, "docs"));
		expect(pb.taken()).toBe(join(project, "docs", "Plan.md"));
		await enter("ntoes/a.md");
		expect(picked).toEqual([]);
		expect(pb.quiet()).toBe("This folder is not there yet. It is made when you save.");
		await pb.accept();
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "ntoes", "a.md"), replacing: false }]);
	});

	test("a folder is made here and gone into", async () => {
		const { pb, settled } = await open({ within, dir: join(project, "docs"), name: "a.md" });
		pb.setMaking("notes");
		flush();
		first.answers = (method, args) => (method === "browse" ? browse(args[0] as string, base) : method === "browseNewFolder" ? Promise.reject(new Error("already exists: docs/notes")) : undefined);
		await pb.makeFolder();
		flush();
		expect(pb.problem()).toBe("notes is here already.");
		first.answers = (method, args) => (method === "browse" ? browse(args[0] as string, base) : method === "browseNewFolder" ? (mkdirSync(args[0] as string), true) : undefined);
		pb.setMaking("2026");
		flush();
		await pb.makeFolder();
		await settled();
		expect(pb.dir()).toBe(join(project, "docs", "2026"));
		expect(pb.typed()).toBe("a.md");
		rmSync(join(project, "docs", "2026"), { recursive: true });
	});

	test("why it cannot go here is said here", async () => {
		const { pb, picked, enter } = await open({ within, dir: join(project, "docs"), problem: (path) => (path.includes(`${sep}docs${sep}`) ? "This folder is read-only." : "") });
		await enter("a.md");
		expect(pb.problem()).toBe("This folder is read-only.");
		await enter("");
		expect(pb.problem()).toBe("Give the file a name.");
		expect(picked).toEqual([]);
	});

	test("a folder is opened from anywhere on the disk: looked up by letters, or its path typed", async () => {
		const looked = await open({ mode: "folder", dir: base });
		expect(looked.pb.crumbs().at(-1)?.label).toBe(base.split(sep).at(-1)!);
		looked.pb.type("LA");
		flush();
		expect(looked.names()).toEqual(["lab"]);
		expect(looked.pb.selected()).toBe(0);
		looked.pb.activate(looked.pb.rows()[0]);
		await looked.settled();
		expect(looked.names()).toEqual(["..", "docs", "src"]);
		expect(looked.pb.buttonSaid()).toBe("Open lab");
		await looked.pb.accept();
		expect(looked.picked).toEqual([{ path: project, replacing: false }]);
		// One that is chosen for something else is not "opened".
		expect((await open({ mode: "folder", dir: project, verb: "Use" })).pb.buttonSaid()).toBe("Use lab");
		const typed = await open({ mode: "folder", dir: base });
		await typed.enter("~/lab/docs");
		expect(typed.picked).toEqual([{ path: join(project, "docs"), replacing: false }]);
	});

	test("a file is chosen among those of its kind, and why a folder shows none is said", async () => {
		const { pb, picked, names, settled } = await open({ mode: "file", dir: project, types: [".csv"], kindOfFile: "exports" });
		pb.activate(pb.rows().find((row) => row.name === "docs"));
		await settled();
		expect(names()).toEqual(["..", "notes", "list 9.csv", "list 10.csv"]);
		pb.activate(pb.rows().find((row) => row.name === "list 10.csv"));
		expect(picked).toEqual([]);
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "list 10.csv"), replacing: false }]);
		mkdirSync(join(project, "only"));
		writeFileSync(join(project, "only", "a.txt"), "");
		const none = await open({ mode: "file", dir: join(project, "only"), types: [".csv"], kindOfFile: "exports" });
		expect(none.pb.quiet()).toBe("No exports in here, and 1 other file.");
		rmSync(join(project, "only"), { recursive: true });
	});

	test("the first save of a new file begins in the project, and the next where the last went", async () => {
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		});
		flush();
		const asked: string[] = [];
		const begin = async (answer: string) => {
			dialogs.ask = (_title, value) => (asked.push(value ?? ""), answer);
			const path = newUntitled(0, "markdown");
			documents.get(path)!.model.setValue("# One\n");
			return save(path);
		};
		expect(await begin("docs/minutes/One")).toBe(true);
		expect(files.written.at(-1)?.path).toBe("/ws/docs/minutes/One.md");
		await begin("Two");
		expect(asked[0]).toMatch(/^\/ws\/Untitled-\d+\.md$/);
		expect(asked[1]).toMatch(/^\/ws\/docs\/minutes\/Untitled-\d+\.md$/);
	});

	test("an open file is saved under another name with what was typed, and the one it came from stays as it was saved", async () => {
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		});
		flush();
		await openChanged("/ws/src/Demo.ssl");
		const now = textOf("/ws/src/Demo.ssl");
		let offered = "";
		dialogs.ask = (_title, value) => ((offered = value ?? ""), "/ws/src/Copy");
		expect(await save("/ws/src/Demo.ssl", { as: true })).toBe(true);
		flush();
		expect(offered).toBe("/ws/src/Demo.ssl");
		expect(files.written).toEqual([{ path: "/ws/src/Copy.ssl", text: now }]);
		expect(files.disk.get("/ws/src/Demo.ssl")?.text).toBe(PROCEDURE);
		expect(state.groups[0]!.tabs).toEqual(["/ws/src/Copy.ssl"]);
		expect(state.groups[0]!.active).toBe("/ws/src/Copy.ssl");
		expect(textOf("/ws/src/Copy.ssl")).toBe(now);
		expect(dirty("/ws/src/Copy.ssl")).toBeFalsy();
		// Its own name again is a plain save, and closing the dialog is nothing at all.
		typeInto("/ws/src/Copy.ssl", "nMore := 2;\n");
		flush();
		dialogs.ask = () => null;
		expect(await save("/ws/src/Copy.ssl", { as: true })).toBe(false);
		expect(dirty("/ws/src/Copy.ssl")).toBe(true);
		dialogs.ask = () => "/ws/src/Copy.ssl";
		expect(await save("/ws/src/Copy.ssl", { as: true })).toBe(true);
		expect(files.written.at(-1)?.text).toStartWith("nMore := 2;\n");
	});

	test("an export goes anywhere in the app, and in a tab only in the open folders", async () => {
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		});
		flush();
		dialogs.ask = () => "/home/lab/Desktop/Packet";
		expect(await exportPlace("Save it", "/ws", "docs/exports/Packet.docx", { anywhere: true, endings: [".docx"] })).toEqual({ dest: "/home/lab/Desktop/Packet.docx", away: true, replacing: false });
		// The next one is mostly for the same person.
		let offered = "";
		dialogs.ask = (_title, value) => ((offered = value ?? ""), "/ws/docs/exports/B.docx");
		expect(await exportPlace("Save it", "/ws", "docs/exports/B.docx", { anywhere: true, endings: [".docx"] })).toMatchObject({ dest: "/ws/docs/exports/B.docx", away: false });
		expect(offered).toBe("/home/lab/Desktop/B.docx");
		await exportPlace("Save it", "/ws", "docs/exports/C.docx", { anywhere: false });
		expect(offered).toBe("/ws/docs/exports/C.docx");
		expect(state.workspace?.root).toBe("/ws");
	});
});
