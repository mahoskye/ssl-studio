// Where a file is saved, and which folder is opened, is browsed for (ADR 0092): what the backend says of the disk,
// what the dialog makes of what is typed and clicked, and what it will not do.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, lstatSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createRoot, flush } from "solid-js";
import { createBackend, type Host } from "../src/bun/backend";
import { browse, isHiddenName, pathAsTyped, places } from "../src/bun/places";
import { nameTrouble, splitTyped, typedSoFar, wayFrom, withAnyEnding, withEnding } from "../src/shared/browsePath";
import { DialogQueue, type PathBrowserOptions, type PathBrowserRequest } from "../src/view/dialogQueue";
import { answered, connectTestRpc, dialogs, dirty, disconnectTestRpc, documents, files, first, openChanged, PROCEDURE, resetAll, save, setState, state, textOf, typeInto, until } from "./viewWithFakeServer";

const { createPathBrowserState } = await import("../src/view/PathBrowser");
const { newUntitled, openFile } = await import("../src/view/state");
const { exportPlace } = await import("../src/view/exportPlace");
const { canExportDocx, saveExportFile } = await import("../src/view/projectDocs");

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

	test("a way that is still being typed is the folders so far, and the beginning of a name", () => {
		expect(typedSoFar("docs/rec")).toEqual({ folders: "docs/", name: "rec" });
		expect(typedSoFar("docs/")).toEqual({ folders: "docs/", name: "" });
		expect(typedSoFar("..")).toEqual({ folders: "..", name: "" });
		expect(typedSoFar("../..")).toEqual({ folders: "../..", name: "" });
		expect(typedSoFar("C:\\ws\\Pl")).toEqual({ folders: "C:\\ws\\", name: "Pl" });
		expect(typedSoFar("rec")).toEqual({ folders: "", name: "rec" });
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
		// Office's own file beside a document that is open in it.
		expect(["win32", "linux"].map((system) => isHiddenName("~$uge rounds.docx", system as NodeJS.Platform))).toEqual([true, true]);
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

	test("a folder and a file are named in the capitals they have, however they were typed", async () => {
		const shouted = await browse(join(project, "DOCS"));
		const file = await browse(join(project, "docs", "PLAN.MD"));
		// Where the system tells capitals apart it is another folder, and not there.
		expect(shouted.path).toBe(shouted.there ? join(project, "docs") : join(project, "DOCS"));
		expect(file.there ? file.file : "Plan.md").toBe("Plan.md");
		expect(shouted.there).toBe(existsSync(join(project, "DOCS")));
		// Behind a link too, which keeps the name it was asked for by, and what is not there yet is in a folder that is.
		symlinkSync(project, join(base, "Way"), "junction");
		const there = shouted.there ? "docs" : "DOCS";
		expect((await browse(join(base, "Way", "DOCS"))).path).toBe(join(base, "Way", there));
		expect((await browse(join(project, "DOCS", "New"))).path).toBe(join(project, there, "New"));
		mkdirSync(join(base, "far", "WAY"), { recursive: true });
		symlinkSync(join(base, "far", "WAY"), join(base, "far", "x"), "junction");
		expect((await browse(join(base, "far", "x"))).path).toBe(join(base, "far", "x"));
		rmSync(join(base, "Way"));
		rmSync(join(base, "far"), { recursive: true });
	});

	test("a person without a desktop folder of their own has no second Home", async () => {
		const home = join(base, "plain");
		mkdirSync(join(home, ".config"), { recursive: true });
		writeFileSync(join(home, ".config", "user-dirs.dirs"), 'XDG_DESKTOP_DIR="$HOME/"\nXDG_DOCUMENTS_DIR="$HOME/Papers"\n');
		mkdirSync(join(home, "Papers"));
		expect((await places(home, "linux", {})).map((place) => place.name)).toEqual(["Home", "Papers", "Computer"]);
		rmSync(home, { recursive: true });
	});

	test("a link to a folder is a folder", async () => {
		// Windows makes a junction of it, which needs no leave.
		symlinkSync(beside, join(project, "src", "out"), "junction");
		expect((await browse(join(project, "src"))).entries).toEqual([expect.objectContaining({ name: "out", kind: "dir" })]);
		rmSync(join(project, "src", "out"));
	});
});

const host = (extra: Partial<Host> = {}): Host => ({ app: "test", kind: "app", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {}, ...extra }) as Host;
async function on(extra: Partial<Host>, work: (api: ReturnType<typeof createBackend>["api"]) => Promise<void>, folder = project) {
	const backend = createBackend(host(extra), folder);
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
			// One that has come since the dialog looked is not written over without a yes.
			await expect(api.writeOutside(path, "two\n")).rejects.toThrow("there already");
			expect(readFileSync(path, "utf8")).toBe("one\n");
			await api.writeOutside(path, "two\n", true);
			expect(readFileSync(path, "utf8")).toBe("two\n");
			expect((await browse(beside)).entries.map((entry) => entry.name)).toEqual(["list.csv"]);
			const word = await api.exportDocx({ path: join(beside, "Plan.docx"), title: "Plan", markdown: "# Plan\n\nText.\n" });
			expect(word.path).toBe(join(beside, "Plan.docx"));
			expect(readFileSync(word.path).subarray(0, 2).toString()).toBe("PK");
			await expect(api.exportDocx({ path: word.path, title: "Plan", markdown: "# Plan\n" })).rejects.toThrow("there already");
			await api.exportDocx({ path: word.path, title: "Plan", markdown: "# Plan\n", replace: true });
		});
	});

	test("an export to Word into the project is no different: what has come since is asked about", async () => {
		await on({}, async (api) => {
			const path = join(project, "docs", "Plan.docx");
			await api.exportDocx({ path, title: "Plan", markdown: "# Plan\n", replace: false });
			writeFileSync(path, "mine");
			await expect(api.exportDocx({ path, title: "Plan", markdown: "# Plan\n", replace: false })).rejects.toThrow("Plan.docx is there already, and was left as it is.");
			expect(readFileSync(path, "utf8")).toBe("mine");
			await api.exportDocx({ path, title: "Plan", markdown: "# Plan\n", replace: true });
			expect(readFileSync(path).subarray(0, 2).toString()).toBe("PK");
			rmSync(path);
		});
	});

	test("a folder that takes no new files says so, and names no file that nobody asked for", async () => {
		const shut = join(beside, "shut");
		mkdirSync(shut);
		const windows = process.platform === "win32";
		const leave = (args: string[]) => expect(Bun.spawnSync(["icacls", shut, ...args]).exitCode).toBe(0);
		windows ? leave(["/deny", "*S-1-1-0:(WD,AD)"]) : chmodSync(shut, 0o555);
		try {
			await on({}, async (api) => {
				const said = await api.writeOutside(join(shut, "list.csv"), "one\n").then(() => "", (e) => String(e?.message ?? e));
				expect(said).toBe(`list.csv was not saved: you are not allowed to make files in ${shut}.`);
			});
		} finally {
			windows ? leave(["/remove:d", "*S-1-1-0"]) : chmodSync(shut, 0o755);
			rmSync(shut, { recursive: true });
		}
	});

	test("a link to what is not there yet is followed as well, and one that leads in a circle is told", async () => {
		const [later, soon] = [join(beside, "later"), join(beside, "soon")];
		symlinkSync(later, soon, "junction");
		symlinkSync(join(beside, "b"), join(beside, "a"), "junction");
		symlinkSync(join(beside, "a"), join(beside, "b"), "junction");
		await on({}, async (api) => {
			await api.writeOutside(join(soon, "x.csv"), "x");
			expect(readFileSync(join(later, "x.csv"), "utf8")).toBe("x");
			expect(lstatSync(soon).isSymbolicLink()).toBe(true);
			// Into an open folder it does not lead either, though that has no such place yet.
			symlinkSync(join(project, "docs", "none"), join(beside, "in"), "junction");
			await expect(api.writeOutside(join(beside, "in", "x.csv"), "x")).rejects.toThrow("leads into an open folder");
			await expect(api.writeOutside(join(beside, "a", "x.csv"), "x")).rejects.toThrow("leads in a circle");
		});
		for (const link of [soon, join(beside, "a"), join(beside, "b"), join(beside, "in")]) rmSync(link);
		rmSync(later, { recursive: true });
	});

	test("an open folder is known by its real name as well: one that was opened through a link, or by a short name", async () => {
		const [lab, into] = [join(base, "the lab"), join(beside, "docs of it")];
		symlinkSync(project, lab, "junction");
		symlinkSync(join(project, "docs"), into, "junction");
		await on(
			{},
			async (api) => {
				for (const way of [join(into, "x.csv"), join(project, "docs", "x.csv")]) await expect(api.writeOutside(way, "x")).rejects.toThrow(`leads into an open folder, to ${join(lab, "docs", "x.csv")}. Save it there by that name.`);
				expect(existsSync(join(project, "docs", "x.csv"))).toBe(false);
				await api.writeOutside(join(beside, "x.csv"), "x");
				expect(readFileSync(join(beside, "x.csv"), "utf8")).toBe("x");
			},
			lab,
		);
		for (const path of [lab, into, join(beside, "x.csv")]) rmSync(path);
	});

	test("what is written over there keeps its permissions and its other names, and stays when it is read-only", async () => {
		await on({}, async (api) => {
			const path = join(beside, "kept.csv");
			const other = join(beside, "same.csv");
			writeFileSync(path, "one\n");
			chmodSync(path, 0o600);
			const mode = statSync(path).mode;
			await api.writeOutside(path, "two\n", true);
			expect(statSync(path).mode).toBe(mode);
			linkSync(path, other);
			await api.writeOutside(path, "three\n", true);
			expect(readFileSync(other, "utf8")).toBe("three\n");
			rmSync(other);
			chmodSync(path, 0o444);
			await expect(api.writeOutside(path, "four\n", true)).rejects.toThrow("kept.csv is read-only");
			expect(readFileSync(path, "utf8")).toBe("three\n");
			chmodSync(path, 0o600);
			rmSync(path);
		});
	});

	test("a link is followed before it is written through: not into an open folder, and not into Git's own", async () => {
		mkdirSync(join(beside, "repo", ".git"), { recursive: true });
		symlinkSync(join(project, "docs"), join(beside, "in"), "junction");
		symlinkSync(join(beside, "repo", ".git"), join(beside, "own"), "junction");
		await on({}, async (api) => {
			await expect(api.writeOutside(join(beside, "in", "x.csv"), "x")).rejects.toThrow("leads into an open folder");
			await expect(api.writeOutside(join(beside, "own", "new", "config"), "x")).rejects.toThrow(".git");
			expect(existsSync(join(project, "docs", "x.csv"))).toBe(false);
			expect(existsSync(join(beside, "repo", ".git", "new"))).toBe(false);
			// And the other way: one in the project that leads out of it is told to be one.
			symlinkSync(beside, join(project, "src", "out"), "junction");
			expect((await api.browse(join(project, "src", "out"))).leads).toBe(realpathSync.native(beside));
			expect((await api.browse(join(project, "src"))).leads).toBeUndefined();
			rmSync(join(project, "src", "out"));
		});
		rmSync(join(beside, "in"));
		rmSync(join(beside, "own"));
		rmSync(join(beside, "repo"), { recursive: true });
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
		expect(asking.filter((question) => /\bpath\b|\bwhere to\b|\b(?:folder|file) to\b|\bexport\b|\bfolder may\b|\/\w+\.(?:sql|json|md)\b|\bnew (?:document|plan)\b/i.test(question))).toEqual([]);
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
		const dialog = openAtOnce(options);
		await dialog.settled();
		return dialog;
	}
	function openAtOnce(options: Partial<PathBrowserOptions>) {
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
			// What is typed is looked for on the disk without the dialog saying that it is busy.
			for (let i = 0; i < 4; i++) flush(), await answered(), await until(() => (flush(), !pb.busy())), await new Promise((done) => setTimeout(done, 5));
			flush();
		};
		void pb.start();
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

	test("a way the app writes, from the top of the project, leads there from any folder of it", async () => {
		const save = await open({ within, dir: join(project, "docs", "notes"), name: "a.md" });
		save.pb.type("src/");
		await until(() => (flush(), save.pb.quiet() === "This folder is empty."));
		await save.enter("src/b.md");
		expect(save.picked).toEqual([{ path: join(project, "src", "b.md"), replacing: false }]);
		const folder = await open({ within, mode: "folder", dir: join(project, "docs", "notes") });
		await folder.enter("docs/nowhere");
		expect(folder.pb.problem()).toBe(`${join(project, "docs", "nowhere")} is not there.`);
		await folder.enter("docs/notes");
		expect(folder.picked).toEqual([{ path: join(project, "docs", "notes"), replacing: false }]);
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

	test("a file the listing leaves out, or that has come since, is asked about all the same", async () => {
		const answers = first.answers;
		// As a folder of six thousand files answers: the first of them, and how many more there are.
		first.answers = async (method, args) => {
			const said = await answers(method, args);
			return method === "browse" ? { ...(said as object), entries: [], more: 4 } : said;
		};
		const { pb, picked, settled, enter } = await open({ within, dir: join(project, "docs"), name: "x.md" });
		await enter("Plan.md");
		expect(picked).toEqual([]);
		expect(pb.taken()).toBe(join(project, "docs", "Plan.md"));
		await pb.accept(true);
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "Plan.md"), replacing: true }]);
		// And a file is opened from there by its whole name.
		const file = await open({ mode: "file", dir: join(project, "docs") });
		expect(file.pb.quiet()).toBe("4 more are not listed. Type a whole name to go to one.");
		await file.enter("list 9.csv");
		expect(file.picked).toEqual([{ path: join(project, "docs", "list 9.csv"), replacing: false }]);
	});

	test("what is typed while the disk is slow counts, and the dialog says that it waits", async () => {
		const { pb, picked, settled, enter } = await open({ within, name: "a.md" });
		const answer = slowFor(join(project, "docs", "notes"));
		pb.type("docs/notes/first.md");
		flush();
		const asked = pb.accept();
		await new Promise((done) => setTimeout(done, 650));
		await until(() => (flush(), pb.waiting()));
		pb.type("second.md");
		flush();
		expect([pb.waiting(), pb.busy()]).toEqual([false, false]);
		answer();
		await asked;
		await settled();
		expect(picked).toEqual([]);
		expect([pb.typed(), pb.dir()]).toEqual(["second.md", project]);
		await enter("second.md");
		expect(picked).toEqual([{ path: join(project, "second.md"), replacing: false }]);
	});

	test("a folder is gone into by its name in other capitals where the disk takes it for the same", async () => {
		first.answers = (method, args) => (method === "browse" ? { path: String(args[0]).replace(/docs/i, "Docs"), there: true, entries: /docs/i.test(String(args[0])) ? [] : [{ name: "Docs", path: "C:\\ws\\Docs", kind: "dir" }], more: 0 } : []);
		const { pb, picked, enter } = await open({ dir: "C:\\ws", name: "a.md", ending: ".md" });
		await enter("docs");
		expect(picked).toEqual([]);
		expect([pb.dir(), pb.typed()]).toEqual(["C:\\ws\\Docs", "a.md"]);
	});

	test("Escape leaves the folder being named, or the question, before it leaves the dialog", async () => {
		const { pb, enter } = await open({ within, dir: join(project, "docs"), name: "a.md" });
		pb.setMaking("2027");
		flush();
		expect(pb.stepBack()).toBe(true);
		flush();
		expect(pb.making()).toBe(null);
		await enter("Plan.md");
		expect(pb.stepBack()).toBe(true);
		flush();
		expect([pb.taken(), pb.typed()]).toEqual([null, "Plan.md"]);
		expect(pb.stepBack()).toBe(false);
	});

	test("through a folder that is a link out of the project nothing is saved in it, and an export says where it goes", async () => {
		const answers = first.answers;
		first.answers = async (method, args) => {
			const said = (await answers(method, args)) as { path: string };
			return method === "browse" && String(args[0]).startsWith(join(project, "src")) ? { ...said, leads: beside } : said;
		};
		const own = await open({ within, dir: join(project, "src"), name: "a.md" });
		await own.enter("a.md");
		expect(own.picked).toEqual([]);
		expect(own.pb.problem()).toContain("outside lab");
		const out = await open({ places: within, dir: join(project, "src"), name: "a.csv" });
		await out.enter("a.csv");
		expect(out.picked).toEqual([{ path: join(beside, "a.csv"), replacing: false }]);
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

	test("a path is followed while it is typed: its folder is shown, and Enter takes what its last letters begin", async () => {
		const { pb, picked, names, settled } = await open({ mode: "file", dir: project });
		const type = async (text: string) => (pb.type(text), flush(), await settled());
		await type("docs");
		expect(names()).toEqual(["docs"]);
		await type("docs/");
		expect(pb.crumbs().at(-1)?.label).toBe("docs");
		expect(names()).toEqual(["..", "notes", "list 9.csv", "list 10.csv", "Plan.md"]);
		expect(pb.selected()).toBe(-1);
		await type("docs/l");
		// "Plan.md" has an l in it as well, and does not begin with one.
		expect(names()).toEqual(["list 9.csv", "list 10.csv", "Plan.md"]);
		expect(pb.selected()).toBe(0);
		await type("docs/pl");
		expect(pb.rows()[pb.selected()]?.name).toBe("Plan.md");
		// The arrow keys go on from there, and what is typed next is looked for again.
		await type("docs/l");
		pb.move(1);
		flush();
		expect(pb.rows()[pb.selected()]?.name).toBe("list 10.csv");
		await type("docs/li");
		expect(pb.selected()).toBe(0);
		// Back to the folder it was typed in, and one that is not there is no trouble before Enter.
		await type("doc");
		expect(pb.crumbs().at(-1)?.label).toBe("lab");
		expect(names()).toEqual(["docs"]);
		await type("nowhere/l");
		expect(pb.crumbs().at(-1)?.label).toBe("lab");
		expect(pb.problem()).toBe("");
		await type("docs/notes/../Pl");
		pb.activate(pb.rows()[pb.selected()]);
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "Plan.md"), replacing: false }]);
	});

	test("a path is followed to save there too: the name is what stands behind it", async () => {
		const { pb, picked, names, settled } = await open({ name: "changed.csv", endings: [".csv"], within });
		const type = async (text: string) => (pb.type(text), flush(), await settled());
		await type("docs/new");
		// A new name leaves out nothing that is there.
		expect(names()).toEqual(["..", "notes", "list 9.csv", "list 10.csv", "Plan.md"]);
		// Into a folder of it: the name goes along, and the way there does not.
		pb.activate(pb.rows()[1]);
		await settled();
		expect(pb.crumbs().map((crumb) => crumb.label)).toEqual(["lab", "docs", "notes"]);
		expect(pb.typed()).toBe("new");
		// Over a file that is seen there, from the folder it is in.
		await type("../list");
		pb.activate(pb.rows().find((row) => row.name === "list 9.csv"));
		flush();
		expect(pb.typed()).toBe("list 9.csv");
		expect(pb.crumbs().at(-1)?.label).toBe("docs");
		await type("docs/of/theirs");
		// Out of the open folders nothing is shown, and Enter says why.
		await type(`${beside}/x`);
		expect(pb.crumbs()[0]?.label).toBe("lab");
		await pb.accept();
		await settled();
		expect(pb.problem()).toContain("outside lab");
		expect(picked).toEqual([]);
	});

	/** The disk answers for these folders only once it is let. */
	function slowFor(...slow: string[]) {
		const waiting: (() => void)[] = [];
		const quick = first.answers;
		first.answers = (method, args) => (method === "browse" && slow.includes(String(args[0]).replace(/(.)[\\/]$/, "$1")) ? new Promise((done) => waiting.push(() => done(quick?.(method, args)))) : quick?.(method, args));
		return () => (slow.splice(0), waiting.splice(0).forEach((go) => go()));
	}

	test("a whole way typed is the one that is taken, however slow the disk is and whatever its list leaves out", async () => {
		// Before the first folder is there: the way stays, and is followed from it.
		let go = slowFor(project);
		const { pb, picked, settled } = await openAtOnce({ name: "new.md", within });
		pb.type("docs/notes/b.md");
		flush();
		go();
		await settled();
		expect(pb.typed()).toBe("docs/notes/b.md");
		pb.enter();
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "notes", "b.md"), replacing: false }]);

		// "docs" is on the screen and has a Plan.md, and docs/notes is asked about: that of docs is not what is typed.
		writeFileSync(join(project, "docs", "notes", "Plan.md"), "");
		const file = await open({ mode: "file", within });
		file.pb.type("docs/");
		flush();
		await file.settled();
		go = slowFor(join(project, "docs", "notes"));
		file.pb.type("docs/notes/Plan.md");
		flush();
		file.pb.enter();
		flush();
		expect(file.picked).toEqual([]);
		go();
		await file.settled();
		expect(file.picked).toEqual([{ path: join(project, "docs", "notes", "Plan.md"), replacing: false }]);
		rmSync(join(project, "docs", "notes", "Plan.md"));

		// One that merely has the letters is another file. One that the list leaves out is there all the same.
		const short = await open({ mode: "file", within });
		short.pb.type("docs/lan.md");
		flush();
		await short.settled();
		expect(short.names()).toEqual(["Plan.md"]);
		await short.enter("docs/lan.md");
		expect([short.pb.problem(), short.picked]).toEqual([`${join(project, "docs", "lan.md")} is not there.`, []]);
		const whole = first.answers;
		first.answers = async (method, args) => {
			const found = await whole?.(method, args);
			return method === "browse" && !(found as any).file ? { ...(found as any), entries: (found as any).entries.filter((entry: any) => entry.name !== "list 9.csv"), more: 1 } : found;
		};
		await short.enter("docs/list 9.csv");
		expect(short.picked).toEqual([{ path: join(project, "docs", "list 9.csv"), replacing: false }]);
	});

	test("typed on after Enter, nothing is saved under the name before", async () => {
		const { pb, picked, settled } = await open({ name: "new.md", dir: join(project, "src"), within });
		const go = slowFor(join(project, "src", "docs"), join(project, "docs"));
		pb.type("docs/b.md");
		flush();
		pb.enter();
		flush();
		pb.type("docs/bigger.md");
		flush();
		go();
		await settled();
		expect([pb.typed(), picked]).toEqual(["docs/bigger.md", []]);
		pb.enter();
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "bigger.md"), replacing: false }]);
	});

	test("the button names the folder it takes, and a copied path in quotes or one that begins with an open folder's name leads there", async () => {
		const { pb, picked, settled } = await open({ mode: "folder", verb: "Move into", dir: join(project, "src"), within });
		const type = async (text: string) => (pb.type(text), flush(), await settled());
		expect(pb.buttonSaid()).toBe("Move into src");
		await type("docs/");
		expect(pb.buttonSaid()).toBe("Move into docs");
		await type("docs/no");
		expect(pb.buttonSaid()).toBe("Go to notes");
		await type("docs/none");
		expect(pb.buttonSaid()).toBe("Move into none");
		await pb.accept();
		await settled();
		// Of the folder that is on the screen.
		expect(pb.problem()).toBe(`${join(project, "docs", "none")} is not there.`);
		await type(`"${join(project, "docs", "no")}`);
		expect(pb.quiet()).toBe("");
		await type(`"${join(project, "docs", "notes")}"`);
		expect(pb.buttonSaid()).toBe("Move into notes");
		await pb.accept();
		await settled();
		expect(picked).toEqual([{ path: join(project, "docs", "notes"), replacing: false }]);

		const two = await open({ mode: "folder", verb: "Move into", dir: join(project, "docs"), within: [...within, { name: "api", path: beside }] });
		await two.enter("api/");
		expect(two.picked).toEqual([{ path: beside, replacing: false }]);
	});

	test("a row gone to with the arrow keys is let go of when the list becomes another one", async () => {
		const { pb, settled } = await open({ mode: "file", within });
		const go = slowFor(join(project, "docs"));
		pb.type("docs/");
		flush();
		pb.move(1);
		flush();
		expect(pb.selected()).toBeGreaterThanOrEqual(0);
		go();
		await settled();
		expect([pb.crumbs().at(-1)?.label, pb.selected()]).toEqual(["docs", -1]);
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
		setState((s) => void (s.conflicts["/ws/src/Demo.ssl"] = true));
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
		// What was wrong between the old file and its edits went with them.
		expect(state.conflicts["/ws/src/Demo.ssl"]).toBeUndefined();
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

	test("Save as over a file keeps what was in it, and what differs only in its line ends is saved", async () => {
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		});
		flush();
		// Line ends of Windows, and one of the other kind in a cell.
		files.disk.set("/ws/old.csv", { text: "a,b\r\n1,2\r\n", mtime: 1 });
		files.disk.set("/ws/list.csv", { text: 'id,note\r\n1,"two\nlines"\r\n', mtime: 1 });
		await openFile("/ws/list.csv", { keep: true });
		typeInto("/ws/list.csv", "own ");
		flush();
		const kept: string[] = [];
		first.answers = (method, args) => (method === "sizes" ? { "/ws/old.csv": 10 } : method === "historyKeep" ? (kept.push(`${args[0]}: ${files.disk.get(String(args[0]))?.text}`), true) : undefined);
		dialogs.ask = () => "/ws/old.csv";
		dialogs.choose = () => "Overwrite";
		expect(await save("/ws/list.csv", { as: true })).toBe(true);
		flush();
		expect(kept).toEqual(["/ws/old.csv: a,b\r\n1,2\r\n"]);
		// The state undo comes back to is the one that was saved.
		const doc = documents.get("/ws/old.csv")!;
		expect(doc.savedVersion).toBe(doc.model.getAlternativeVersionId());
	});

	test("a read-only project keeps nobody from exporting: elsewhere in the app, in another open folder in a tab", async () => {
		const folders = (other: boolean) => {
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true, readOnly: true }, { path: "/other", name: "other", readOnly: !other }] };
			});
			flush();
		};
		folders(true);
		expect(canExportDocx()).toBe(true);
		let offered = "";
		dialogs.ask = (_title, value) => ((offered = value ?? ""), null);
		await exportPlace("Save it", "/ws", "docs/exports/A.docx", { anywhere: false });
		expect(offered).toBe("/other/A.docx");
		folders(false);
		expect(canExportDocx()).toBe(false);
		const wrote: unknown[] = [];
		first.answers = (method, args) => (method === "writeOutside" ? (wrote.push(args), true) : undefined);
		dialogs.ask = () => "/home/lab/list.csv";
		expect(await saveExportFile("docs/exports/list.csv", "list.csv", "a\n", "text/csv", { desktop: true })).toBe(true);
		expect(wrote).toEqual([["/home/lab/list.csv", "a\n", false]]);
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
