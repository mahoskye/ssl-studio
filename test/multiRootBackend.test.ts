import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BackendEvents } from "../src/shared/protocol";
import { partsBetween } from "../src/shared/stageParts";
import { parseWorkspaceFile, serializeWorkspaceFile } from "../src/shared/workspaceFile";
import { createBackend, type Host } from "../src/bun/backend";
import { markdownToDocx } from "../src/bun/docx";
import { dirs } from "../src/bun/paths";

const tempDirs: string[] = [];
const origDirs = { config: dirs.config, data: dirs.data, state: dirs.state };

function rmDirWithRetry(dir: string) {
	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			rmSync(dir, { recursive: true, force: true });
			return;
		} catch {
			if (attempt === 4) return;
			Bun.sleepSync(20);
		}
	}
}

beforeEach(() => {
	const xdg = makeTempDir("ssl-studio-multiroot-xdg-");
	const config = join(xdg, "config");
	const data = join(xdg, "data");
	const state = join(xdg, "state");
	mkdirSync(config, { recursive: true });
	mkdirSync(data, { recursive: true });
	mkdirSync(state, { recursive: true });
	dirs.config = config;
	dirs.data = data;
	dirs.state = state;
});

function makeTempDir(prefix = "ssl-studio-multiroot-"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	tempDirs.push(dir);
	return dir;
}

function makeTestHost(opts: {
	restrictPaths?: boolean;
	kind?: "app" | "browser";
	onEvent?: <K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]) => void;
	onNewWindow?: (target?: string) => boolean;
} = {}): { host: Host; events: { event: keyof BackendEvents; payload: unknown }[]; trashed: string[] } {
	const events: { event: keyof BackendEvents; payload: unknown }[] = [];
	const trashed: string[] = [];
	const host: Host = {
		app: "0.1.0-test",
		kind: opts.kind ?? "app",
		restrictPaths: opts.restrictPaths,
		emit: (event, payload) => {
			events.push({ event, payload });
			opts.onEvent?.(event, payload);
		},
		pick: async () => null,
		trash: async (path) => {
			trashed.push(path);
			rmSync(path, { recursive: true, force: true });
		},
		newWindow: opts.onNewWindow,
		quit: () => {},
	};
	return { host, events, trashed };
}

function runGit(cwd: string, args: string[]) {
	const res = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test Dev",
			GIT_AUTHOR_EMAIL: "test@example.com",
			GIT_COMMITTER_NAME: "Test Dev",
			GIT_COMMITTER_EMAIL: "test@example.com",
		},
	});
	if (res.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${Buffer.from(res.stderr).toString("utf8")}`);
	}
}

function initTestRepo(cwd: string) {
	runGit(cwd, ["init"]);
	runGit(cwd, ["config", "user.name", "Test Dev"]);
	runGit(cwd, ["config", "user.email", "test@example.com"]);
	runGit(cwd, ["config", "core.autocrlf", "false"]);
}

afterEach(() => {
	dirs.config = origDirs.config;
	dirs.data = origDirs.data;
	dirs.state = origDirs.state;
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		rmDirWithRetry(dir);
	}
});

describe("ADR 0056: .ssl-workspace / .code-workspace JSONC format", () => {
	test("parses JSONC comments, trailing commas, relative paths, and preserves unknown VS Code fields on round-trip", () => {
		const base = makeTempDir();
		const wsFile = join(base, "team.code-workspace");
		const raw = `{
			// Team workspace with comments and trailing commas
			"folders": [
				{ "path": "./app", "name": "Primary App", "primary": true, "customKey": 42, },
				{ "path": "../shared-ref", "name": "Shared Ref", "readOnly": true },
			],
			"settings": {
				"fontSize": 15,
				"wordWrap": true,
				/* Security: user-only settings must be stripped by backend, kept/parsed cleanly */
				"lspPath": "/evil/lsp",
			},
			"extensions": { "recommendations": ["example.ext"] },
			"launch": { "version": "0.2.0", "configurations": [] },
		}`;

		const parsed = parseWorkspaceFile(raw, wsFile);
		expect(parsed.folders).toHaveLength(2);
		expect(parsed.folders[0]!.resolvedPath).toBe(resolve(base, "app"));
		expect(parsed.folders[0]!.primary).toBe(true);
		expect(parsed.folders[0]!.readOnly).toBe(false);
		expect(parsed.folders[0]!.extras).toEqual({ customKey: 42 });
		expect(parsed.folders[1]!.resolvedPath).toBe(resolve(base, "../shared-ref"));
		expect(parsed.folders[1]!.readOnly).toBe(true);
		expect(parsed.extras).toEqual({
			extensions: { recommendations: ["example.ext"] },
			launch: { version: "0.2.0", configurations: [] },
		});

		const folderExtrasByKey = new Map<string, Record<string, unknown>>([
			[resolve(base, "app"), parsed.folders[0]!.extras],
		]);
		const serialized = serializeWorkspaceFile(
			wsFile,
			[
				{ path: resolve(base, "app"), name: "Primary App", primary: true },
				{ path: resolve(base, "../shared-ref"), name: "Shared Ref", readOnly: true },
			],
			{ fontSize: 15, wordWrap: true },
			{ extras: parsed.extras, folderExtrasByKey },
		);
		const reparsed = parseWorkspaceFile(serialized, wsFile);
		expect(reparsed.extras).toEqual(parsed.extras);
		expect(reparsed.folders[0]!.extras).toEqual({ customKey: 42 });
		expect(reparsed.folders[1]!.readOnly).toBe(true);
		expect(reparsed.settings.fontSize).toBe(15);

		// Windows backslash / mixed-case keys in folderExtrasByKey & rawPathsByKey must also match cleanly.
		const winSerialized = serializeWorkspaceFile(
			"C:\\Work\\team.code-workspace",
			[{ path: "C:\\Work\\App", name: "App", primary: true }],
			{},
			{
				folderExtrasByKey: new Map([["C:\\WORK\\APP", { customWin: true }]]),
				rawPathsByKey: new Map([["C:\\WORK\\APP", "./App"]]),
			},
		);
		const winReparsed = parseWorkspaceFile(winSerialized, "C:\\Work\\team.code-workspace");
		expect(winReparsed.folders[0]!.extras).toEqual({ customWin: true });
		expect(winReparsed.folders[0]!.rawPath).toBe("./App");
	});

	test("defaults index 0 to Primary when a .code-workspace omits primary/readOnly flags", () => {
		const base = makeTempDir();
		const wsFile = join(base, "plain.code-workspace");
		const parsed = parseWorkspaceFile(
			JSON.stringify({ folders: [{ path: "one" }, { path: "two" }] }),
			wsFile,
		);
		expect(parsed.folders[0]!.primary).toBe(true);
		expect(parsed.folders[0]!.readOnly).toBe(false);
		expect(parsed.folders[1]!.primary).toBe(false);
		expect(parsed.folders[1]!.readOnly).toBe(false);
	});
});

describe("ADR 0056: Multi-root workspace lifecycle, read-only guards, and nested/symlink security", () => {
	test("opens .ssl-workspace, skips missing folders with notice, supports add/remove/reorder/options/saveWorkspaceAs/close/newWindow", async () => {
		const base = makeTempDir();
		const dirA = join(base, "app");
		const dirB = join(base, "ref");
		const dirC = join(base, "extra");
		mkdirSync(dirA);
		mkdirSync(dirB);
		mkdirSync(dirC);
		writeFileSync(join(dirA, "a.ssl"), ":PROCEDURE Main;\n:ENDPROC;\n");
		writeFileSync(join(dirB, "b.ssl"), ":PROCEDURE Helper;\n:ENDPROC;\n");
		const wsFile = join(base, "work.ssl-workspace");
		writeFileSync(
			wsFile,
			JSON.stringify({
				folders: [
					{ path: "./app", name: "App", primary: true },
					{ path: "./ref", name: "Reference", readOnly: true },
					{ path: "./does-not-exist", name: "Ghost" },
				],
				settings: { wordWrap: true },
			}),
		);

		let newWinTarget: string | undefined;
		const { host, events } = makeTestHost({
			onNewWindow: (t) => {
				newWinTarget = t;
				return true;
			},
		});
		const backend = createBackend(host);
		try {
			const opened = await backend.api.openWorkspace(wsFile);
			expect(opened).not.toBeNull();
			expect(opened!.folders?.length).toBe(2);
			expect(opened!.folders![0]!.primary).toBe(true);
			expect(opened!.folders![1]!.readOnly).toBe(true);
			expect(events.some((e) => e.event === "notice" && String((e.payload as any).text).includes("does-not-exist"))).toBe(true);

			// Add folder C
			const added = await backend.api.addWorkspaceFolder(dirC, { name: "Extra" });
			expect(added!.folders?.map((f) => f.name)).toEqual(["App", "Reference", "Extra"]);

			// Reorder folders
			const reordered = await backend.api.reorderWorkspaceFolders([dirC, dirA, dirB]);
			expect(reordered.folders?.map((f) => f.name)).toEqual(["Extra", "App", "Reference"]);

			// Switch Primary to Extra
			const promoted = await backend.api.setWorkspaceFolderOptions(dirC, { primary: true });
			expect(promoted.root).toBe(dirC);
			expect(promoted.folders?.find((f) => f.path === dirC)?.primary).toBe(true);
			expect(promoted.folders?.find((f) => f.path === dirA)?.primary).toBeUndefined();

			// Remove Reference
			const removed = await backend.api.removeWorkspaceFolder(dirB);
			expect(removed.folders?.length).toBe(2);

			// Remove App -> leaves only Extra, then trying to remove sole folder must throw
			await backend.api.removeWorkspaceFolder(dirA);
			await expect(backend.api.removeWorkspaceFolder(dirC)).rejects.toThrow(/only folder/i);

			// Save Workspace As into a new file
			// A folder that is not there yet is made, as the dialog says it is.
			expect(await backend.api.saveWorkspaceAs(join(base, "handed", "over"), "first")).not.toBeNull();
			expect(existsSync(join(base, "handed", "over", "first.ssl-workspace"))).toBe(true);
			const saved = await backend.api.saveWorkspaceAs(base, "renamed");
			expect(saved?.workspaceFile).toBe(join(base, "renamed.ssl-workspace"));
			expect(existsSync(join(base, "renamed.ssl-workspace"))).toBe(true);

			// New window callback
			expect(await backend.api.newWindow(dirA)).toBe(true);
			expect(newWinTarget).toBe(dirA);

			// Close workspace
			await backend.api.closeWorkspace();
			expect(await backend.api.workspace()).toBeNull();
			expect(events.some((e) => e.event === "workspaceChanged" && (e.payload as any).workspace === null)).toBe(true);
		} finally {
			backend.dispose();
		}
	});

	test("enforces fail-closed read-only guards across every backend mutation surface, including nested roots, symlinks, and read-only Primary", async () => {
		const base = makeTempDir();
		const parentDir = join(base, "parent");
		const nestedRo = join(parentDir, "vendor-ro");
		const siblingRo = join(base, "ref-ro");
		mkdirSync(nestedRo, { recursive: true });
		mkdirSync(siblingRo, { recursive: true });

		const writableFile = join(parentDir, "edit.ssl");
		const nestedRoFile = join(nestedRo, "locked.ssl");
		const siblingRoFile = join(siblingRo, "lib.ssl");
		writeFileSync(writableFile, "hello TARGET\n");
		writeFileSync(nestedRoFile, "nested TARGET\n");
		writeFileSync(siblingRoFile, "ref TARGET\n");

		// Symlinks inside writable parent: one pointing into sibling read-only folder, one into nested read-only subfolder!
		const escapeLink = join(parentDir, "sneaky-link.ssl");
		const nestedLink = join(parentDir, "nested-link.ssl");
		{
			symlinkSync(siblingRoFile, escapeLink);
			symlinkSync(nestedRoFile, nestedLink);
		}

		const { host } = makeTestHost();
		const backend = createBackend(host);
		try {
			await backend.api.openFolder(parentDir);
			await backend.api.addWorkspaceFolder(nestedRo, { readOnly: true, name: "Vendor RO" });
			await backend.api.addWorkspaceFolder(siblingRo, { readOnly: true, name: "Ref RO" });

			// 1. Direct writes into read-only folders blocked
			await expect(backend.api.write(siblingRoFile, "hacked")).rejects.toThrow(/read-only/i);
			await expect(backend.api.create(join(siblingRo, "new.ssl"), "file")).rejects.toThrow(/read-only/i);
			await expect(backend.api.rename(siblingRoFile, join(parentDir, "stolen.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.rename(writableFile, join(siblingRo, "moved-in.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.trash(siblingRoFile)).rejects.toThrow(/read-only/i);
			await expect(backend.api.writeImage(join(siblingRo, "img.png"), Buffer.from([137, 80, 78, 71]).toString("base64"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.historyCheckpoint(siblingRoFile, "snap")).rejects.toThrow(/read-only/i);
			await expect(backend.api.historyClear(siblingRoFile)).rejects.toThrow(/read-only/i);

			// 2. Nested read-only subfolder blocked even via parent path; trashing parent root blocked by holdsRoot
			await expect(backend.api.write(nestedRoFile, "bypass")).rejects.toThrow(/read-only/i);
			await expect(backend.api.trash(parentDir)).rejects.toThrow(/workspace root/i);
			await expect(backend.api.trash(nestedRo)).rejects.toThrow(/read-only|workspace root/i);

			// 3. Symlinks from writable folder into read-only folders are blocked (both sibling escape and nested realpath!)
			{
				await expect(backend.api.write(escapeLink, "symlink-bypass")).rejects.toThrow(/outside the workspace|read-only/i);
				await expect(backend.api.write(nestedLink, "nested-symlink-bypass")).rejects.toThrow(/read-only/i);
			}

			// 4. Copy FROM read-only TO writable SUCCEEDS; copy INTO read-only BLOCKED
			const copiedDest = join(parentDir, "copied-from-ro.ssl");
			await backend.api.copy(siblingRoFile, copiedDest);
			expect(readFileSync(copiedDest, "utf8")).toBe("ref TARGET\n");
			await expect(backend.api.copy(writableFile, join(siblingRo, "copied-into-ro.ssl"))).rejects.toThrow(/read-only/i);

			// 5. Replace across writable + read-only: writable succeeds, read-only returns per-file error and stays untouched
			const replaceResults = await backend.api.replace("TARGET", "UPDATED", { caseSensitive: true }, [writableFile, siblingRoFile]);
			const okHit = replaceResults.find((r) => r.path === writableFile);
			const errHit = replaceResults.find((r) => r.path === siblingRoFile);
			expect(okHit?.count).toBe(1);
			expect(errHit?.count).toBe(0);
			expect(errHit?.error).toMatch(/read-only/i);
			expect(readFileSync(writableFile, "utf8")).toBe("hello UPDATED\n");
			expect(readFileSync(siblingRoFile, "utf8")).toBe("ref TARGET\n");

			// 6. Export/Import into read-only blocked (destDir always; attachmentsDir when the .docx embeds images, while image-free imports skip RO attachmentsDir per C2-D6)
			await expect(
				backend.api.exportDocx({ path: join(siblingRo, "out.docx"), title: "T", markdown: "# Hi" }),
			).rejects.toThrow(/read-only/i);
			const sampleDocx = Buffer.from(markdownToDocx({ title: "Sample", markdown: "# Hello" })).toString("base64");
			await expect(
				backend.api.importDocxBytes({ fileName: "sample.docx", base64: sampleDocx, destDir: siblingRo }),
			).rejects.toThrow(/read-only/i);
			const imgSrcDir = join(base, "docx-img-src");
			mkdirSync(imgSrcDir, { recursive: true });
			writeFileSync(
				join(imgSrcDir, "dot.png"),
				Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
			);
			const sampleImgDocx = Buffer.from(
				markdownToDocx({ title: "SampleImg", markdown: "# Hello\n\n![dot](dot.png)\n", baseDir: imgSrcDir, workspaceRoot: imgSrcDir }),
			).toString("base64");
			await expect(
				backend.api.importDocxBytes({
					fileName: "sample-img.docx",
					base64: sampleImgDocx,
					destDir: parentDir,
					attachmentsDir: siblingRo,
				}),
			).rejects.toThrow(/read-only/i);
			expect(existsSync(join(parentDir, "sample-img.md"))).toBe(false);

			// 7. Folder settings save on read-only folder blocked
			await expect(backend.api.saveSettings("folder", { fontSize: 18 }, siblingRo)).rejects.toThrow(/read-only/i);
			await expect(backend.api.saveSettingsFile("folder", '{"fontSize":18}', siblingRo)).rejects.toThrow(/read-only/i);

			// 8. Lock Primary folder itself -> setupProject, setupUndo, workspace settings, and workspace customizations ALL blocked!
			await backend.api.setWorkspaceFolderOptions(parentDir, { readOnly: true });
			await expect(backend.api.setupProject()).rejects.toThrow(/read-only/i);
			await expect(backend.api.setupUndo()).rejects.toThrow(/read-only/i);
			await expect(backend.api.saveSettings("workspace", { fontSize: 16 })).rejects.toThrow(/read-only/i);
			await expect(backend.api.customizationCreate({ kind: "skill", scope: "workspace", name: "test-skill" })).rejects.toThrow(/read-only/i);
			await expect(
				backend.api.mcpSave("workspace", { id: "demo", transport: "http", url: "https://example.com/mcp" }),
			).rejects.toThrow(/read-only/i);

			// Unlocking Primary restores writability immediately
			await backend.api.setWorkspaceFolderOptions(parentDir, { readOnly: false });
			await backend.api.write(writableFile, "unlocked!\n");
			expect(readFileSync(writableFile, "utf8")).toBe("unlocked!\n");
		} finally {
			backend.dispose();
		}
	});

	test("persists readOnly lock when toggling readOnly on the folder holding the .ssl-workspace file", async () => {
		const base = makeTempDir();
		const dirA = join(base, "project");
		mkdirSync(dirA);
		const { host } = makeTestHost();
		const backend = createBackend(host);
		try {
			await backend.api.openFolder(dirA);
			const saved = await backend.api.saveWorkspaceAs(dirA, "project.ssl-workspace");
			const wsPath = saved!.workspaceFile!;
			expect(existsSync(wsPath)).toBe(true);

			await backend.api.setWorkspaceFolderOptions(dirA, { readOnly: true });
			const onDisk = parseWorkspaceFile(readFileSync(wsPath, "utf8"), wsPath);
			expect(onDisk.folders[0]!.readOnly).toBe(true);

			await backend.api.setWorkspaceFolderOptions(dirA, { readOnly: false });
			const unlocked = parseWorkspaceFile(readFileSync(wsPath, "utf8"), wsPath);
			expect(unlocked.folders[0]!.readOnly).toBe(false);
		} finally {
			backend.dispose();
		}
	});
});

describe("ADR 0056: Multi-repo Git routing & shared-repo read-only locks", () => {
	/** A project folder with a repository, and in it a folder with one of its own: both have a file staged and one that is only changed. */
	const oneInAnother = (inner: "followed too" | "new here" | "left out") => {
		const wells = makeTempDir();
		const gauges = join(wells, "gauges");
		mkdirSync(gauges);
		for (const at of [gauges, wells]) {
			// A folder with a `.git` that has a commit is one entry to the one around it, unless its files were followed there before.
			if (at === wells && inner === "followed too") renameSync(join(gauges, ".git"), join(gauges, "git"));
			initTestRepo(at);
			if (at === wells) writeFileSync(join(wells, ".gitignore"), inner === "followed too" ? "gauges/git\n" : inner === "left out" ? "gauges\n" : "");
			for (const text of ["1", "2"]) {
				for (const name of ["Level.ssl", "Rain.ssl"]) writeFileSync(join(at, name), `:RETURN ${text};\n`);
				runGit(at, ["add", "Level.ssl", "Rain.ssl", ...(at === wells ? [".gitignore"] : []), ...(at === wells && inner === "followed too" ? ["gauges/Level.ssl", "gauges/Rain.ssl"] : [])]);
				runGit(at, ["commit", "-m", `Level ${text}`]);
			}
			if (at === wells && inner === "followed too") renameSync(join(gauges, "git"), join(gauges, ".git"));
			writeFileSync(join(at, "Level.ssl"), ":RETURN 3;\n");
			runGit(at, ["add", "Level.ssl"]);
			writeFileSync(join(at, "Rain.ssl"), ":RETURN 3;\n");
		}
		if (inner === "followed too") for (const name of ["Level.ssl", "Rain.ssl"]) writeFileSync(join(gauges, name), ":RETURN 4;\n");
		const git = (at: string, words: string) => Bun.spawnSync(["git", ...words.split(" ")], { cwd: at }).stdout.toString().trim();
		const says = () => [wells, gauges].map((at) => ["log --all --format=%s", "status --porcelain", "diff", "diff --cached", "stash list", "branch", "tag"].map((words) => git(at, words)));
		return { wells, gauges, says, last: git(wells, "rev-parse HEAD") };
	};
	const LINES = { original: ":RETURN 2;\n", proposed: ":RETURN 3;\n", changes: partsBetween(":RETURN 2;\n", ":RETURN 3;\n")! };

	test("[REQ-21] no step of git's is done in the repository around the one that was meant, by its name or by a file of it", async () => {
		for (const inner of ["new here", "left out"] as const) {
			const { wells, gauges, says, last } = oneInAnother(inner);
			const { host, trashed } = makeTestHost();
			const { api, dispose } = createBackend(host);
			const [staged, changed] = [join(gauges, "Level.ssl"), join(gauges, "Rain.ssl")];
			try {
				await api.openFolder(wells);
				await api.addWorkspaceFolder(gauges);
				await api.removeWorkspaceFolder(gauges);
				const before = says();
				const named = {
					commit: () => api.gitCommit("Deeper", gauges),
					amend: () => api.gitAmend("Deeper", last, gauges),
					undo: () => api.gitUndoCommit(last, gauges),
					stash: () => api.gitStash("push", "Deeper", gauges),
					branch: () => api.gitCreateBranch("deeper", gauges),
					tag: () => api.gitCreateTag("v1", undefined, gauges),
					pull: () => api.gitRemote("pull", {}, gauges),
				};
				const ofFiles = {
					discard: () => api.gitDiscard(changed),
					"discard and stage": () => api.gitDiscard(staged),
					stage: () => api.gitStage([changed]),
					"stage beside one of its own": () => api.gitStage([join(wells, "Rain.ssl"), changed]),
					"stage lines": () => api.gitStageParts(changed, LINES),
					unstage: () => api.gitUnstage([staged]),
					"unstage lines": () => api.gitStageParts(staged, { ...LINES, unstage: true }),
					"take a side": () => api.gitTakeSide(changed, "incoming"),
					"stash files": () => api.gitStash("push", "Deeper", wells, { paths: [changed], untracked: true }),
				};
				const refused = async (step: () => Promise<unknown>) => (async () => step())().then((said) => `done: ${JSON.stringify(said)}`, (e) => String(e.message));
				for (const [name, step] of Object.entries(named)) expect([inner, name, await refused(step)]).toEqual([inner, name, "“gauges” is not in this project any more. Nothing was done."]);
				for (const [name, step] of Object.entries(ofFiles)) expect([inner, name, (await refused(step)).replace(/^“(Rain|Level)\.ssl”/, "It")]).toEqual([inner, name, "It is in “gauges”, a repository of its own that is not open in this project. Nothing was done."]);
				expect(says()).toEqual(before);
				expect(trashed).toEqual([]);
			} finally {
				await dispose();
			}
		}
	}, 30_000);

	test("[REQ-21] files that the repository around has followed before their folder got one of its own are staged and discarded there as before", async () => {
		const { wells, gauges, says } = oneInAnother("followed too");
		const { host, trashed } = makeTestHost();
		const { api, dispose } = createBackend(host);
		const own = () => says()[0]![1];
		try {
			await api.openFolder(wells);
			writeFileSync(join(gauges, "Snow.ssl"), ":RETURN 1;\n");
			await api.gitStage(["Level.ssl", "Rain.ssl", "Snow.ssl"].map((name) => join(gauges, name)));
			expect(own()).toBe("M  Level.ssl\n M Rain.ssl\nM  gauges/Level.ssl\nM  gauges/Rain.ssl\nA  gauges/Snow.ssl");
			await api.gitUnstage([join(gauges, "Rain.ssl"), join(gauges, "Snow.ssl")]);
			await api.gitDiscard(join(gauges, "Rain.ssl"));
			expect(own()).toBe("M  Level.ssl\n M Rain.ssl\nM  gauges/Level.ssl\n?? gauges/Snow.ssl");
			expect(trashed).toEqual([]);
			// The folder open by itself, it is its own repository's file again.
			await api.addWorkspaceFolder(gauges);
			await api.gitStage([join(gauges, "Snow.ssl")]);
			expect([own(), says()[1]![1]]).toEqual(["M  Level.ssl\n M Rain.ssl\nM  gauges/Level.ssl\n?? gauges/Snow.ssl", "MM Level.ssl\n M Rain.ssl\nA  Snow.ssl"]);
		} finally {
			await dispose();
		}
	}, 30_000);

	test("[REQ-21] that the files of a folder with a repository of its own are left out of the next commit is unstaged in the repository around it, whichever way it came about, and in a submodule nothing is", async () => {
		const at = (wells: string, name: string) => join(wells, "gauges", name);
		for (const [how, leaves] of Object.entries({
			"deleted, and staged here": async (wells: string, api: { gitStage(paths: string[], root: string): Promise<unknown> }) => {
				for (const name of ["Level.ssl", "Rain.ssl"]) rmSync(at(wells, name));
				await api.gitStage([at(wells, "Level.ssl"), at(wells, "Rain.ssl")], wells);
			},
			"taken out by git": async (wells: string) => runGit(wells, ["rm", "-q", "-r", "--cached", "gauges"]),
			"taken out, and the folder put in as one entry": async (wells: string) => (runGit(wells, ["rm", "-q", "-r", "--cached", "gauges"]), runGit(wells, ["add", "gauges"])),
			"moved out of it": async (wells: string) => (runGit(wells, ["rm", "-q", "--cached", "gauges/Level.ssl"]), runGit(wells, ["mv", "gauges/Rain.ssl", "Snow.ssl"])),
		}))
			for (const both of [false, true]) {
				const { wells, gauges, says } = oneInAnother("followed too");
				const { host } = makeTestHost();
				const { api, dispose } = createBackend(host);
				const listed = (words: string) => Bun.spawnSync(["git", ...words.split(" "), "--", "gauges"], { cwd: wells }).stdout.toString();
				try {
					await api.openFolder(wells);
					if (both) await api.addWorkspaceFolder(gauges);
					const [before, last] = [says()[1]!.slice(-3), listed("ls-tree -r HEAD")];
					await leaves(wells, api);
					expect([how, listed("ls-files"), last.split("\n").length]).toEqual([how, how.endsWith("one entry") ? "gauges\n" : "", 3]);
					await api.gitUnstage(["Level.ssl", "Rain.ssl"].map((name) => at(wells, name)), wells);
					expect([how, both, listed("diff --cached --name-status --no-renames")]).toEqual([how, both, ""]);
					expect([says()[1]!.slice(-3), listed("ls-tree -r HEAD")]).toEqual([before, last]);
				} finally {
					await dispose();
				}
			}

		// The last commit has only one entry for a submodule, and so nothing of its files.
		const { wells, says } = oneInAnother("new here");
		runGit(wells, ["add", "gauges"]);
		runGit(wells, ["commit", "-q", "-m", "Submodule", "--", "gauges"]);
		runGit(wells, ["rm", "-q", "--cached", "gauges"]);
		const { host } = makeTestHost();
		const { api, dispose } = createBackend(host);
		try {
			await api.openFolder(wells);
			const before = says();
			await expect(api.gitUnstage([at(wells, "Level.ssl")])).rejects.toThrow("“Level.ssl” is in “gauges”, a repository of its own that is not open in this project. Nothing was done.");
			expect(says()).toEqual(before);
		} finally {
			await dispose();
		}
	}, 60_000);

	test("[REQ-21] of a file that two open repositories follow, whatever is done or read is done in the one that is named, and without a name in the innermost", async () => {
		for (const [named, at] of [["wells", 0], ["gauges", 1], ["", 1]] as const) {
			const both = oneInAnother("followed too");
			const { host, trashed } = makeTestHost();
			const { api, dispose } = createBackend(host);
			const [level, rain, depth] = ["Level.ssl", "Rain.ssl", "Depth.ssl"].map((name) => join(both.gauges, name)) as [string, string, string];
			const root = named ? both[named] : undefined;
			const here = both[at ? "gauges" : "wells"];
			const git = (words: string) => Bun.spawnSync(["git", ...words.split(" ")], { cwd: here }).stdout.toString().split("\n").flatMap((line) => (at ? line || [] : /^gauges\/(.*)$/.exec(line)?.[1] ?? []));
			try {
				// Each has a text of its own of one file, and one of them alone has had another one before.
				writeFileSync(depth, at ? ":RETURN 7;\n" : ":RETURN 8;\n");
				runGit(here, ["add", depth]);
				runGit(here, ["commit", "-m", `Depth of ${named || "gauges"}`, "--", depth]);
				writeFileSync(depth, ":RETURN 9;\n");
				if (at) runGit(here, ["reset", "-q", "--", level]);
				await api.openFolder(both.wells);
				await api.addWorkspaceFolder(both.gauges);
				const mine = at ? 1 : 0;
				const others = () => both.says()[1 - mine];
				const before = others();
				const done: Record<string, unknown> = {};
				const [last] = await api.gitLog(depth, 5, root);
				done.log = last!.subject;
				// What the page leaves out before another argument comes as null.
				const none = null as unknown as undefined;
				done.show = [await api.gitShow(depth, last!.sha, none, root), await api.gitCommitFile(depth, last!.sha, none, none, root)];
				done.base = [await api.gitBase(depth, "head", root), await api.gitBase(depth, "index", root)];
				await api.gitStage([level, rain], root);
				done.stage = git("diff --cached --name-only");
				await api.gitUnstage([rain], root);
				done.unstage = git("diff --cached --name-only");
				const original = (await api.gitBase(rain, "index", root))!;
				await api.gitStageParts(rain, { original, proposed: ":RETURN 4;\n", changes: partsBetween(original, ":RETURN 4;\n")! }, root);
				done.lines = git("diff --cached --name-only");
				await api.gitDiscard(depth, root);
				done.discard = [readFileSync(depth, "utf8"), git("diff --name-only")];
				done.blame = (await api.gitBlameLine(depth, 1, root))!.summary;
				const [text, subject] = [at ? ":RETURN 7;\n" : ":RETURN 8;\n", `Depth of ${named || "gauges"}`];
				expect([named, done]).toEqual([
					named,
					{
						log: subject,
						show: [text, { before: null, after: text }],
						base: [text, text],
						stage: ["Level.ssl", "Rain.ssl"],
						unstage: ["Level.ssl"],
						lines: ["Level.ssl", "Rain.ssl"],
						discard: [text, []],
						blame: subject,
					},
				]);
				// The other one has another file than before in its folder, and nothing else.
				const kept = (said?: string[]) => said!.filter((_, i) => i !== 1 && i !== 2);
				expect([named, kept(others())]).toEqual([named, kept(before)]);
				expect(trashed).toEqual([]);
			} finally {
				await dispose();
			}
		}
	}, 60_000);

	test("[REQ-21] of a file in conflict that two open repositories follow, both sides are those of the one that is named", async () => {
		const { wells, gauges } = oneInAnother("followed too");
		const rain = join(gauges, "Rain.ssl");
		// Each has a merge of its own, with texts of other lengths.
		for (const [at, name, texts] of [[wells, "gauges/Rain.ssl", ["", "\n"]], [gauges, "Rain.ssl", ["\n\n\n", "\n\n\n\n"]]] as const) {
			runGit(at, ["reset", "-q", "--hard"]);
			runGit(at, ["branch", "side"]);
			for (const [branch, more] of [["side", texts[1]], ["-", texts[0]]] as const) {
				runGit(at, ["checkout", "-q", "-f", branch]);
				writeFileSync(rain, `:RETURN 5${more.length};\n${more}`);
				runGit(at, ["add", name]);
				runGit(at, ["commit", "-q", "-m", `Rain ${branch}`, "--", name]);
			}
			Bun.spawnSync(["git", "merge", "-q", "side"], { cwd: at });
		}
		writeFileSync(rain, ":RETURN 50;\n");
		const { host } = makeTestHost();
		const { api, dispose } = createBackend(host);
		try {
			await api.openFolder(wells);
			await api.addWorkspaceFolder(gauges);
			const outer = { current: 12, incoming: 13, folder: "current" };
			const inner = { current: 15, incoming: 16, folder: "neither" };
			expect([await api.gitSides(rain, wells), await api.gitSides(rain, gauges), await api.gitSides(rain)] as unknown[]).toEqual([outer, inner, inner]);
		} finally {
			await dispose();
		}
	}, 30_000);

	test("[REQ-21] a file is not done with in a repository that is named and does not have it, whether the one that has it is open or not, and not where the one that is named is not open", async () => {
		const { wells, gauges, says } = oneInAnother("new here");
		const { host, trashed } = makeTestHost();
		const { api, dispose } = createBackend(host);
		const rain = join(gauges, "Rain.ssl");
		const refused = (step: Promise<unknown>) => step.then((said) => `done: ${JSON.stringify(said)}`, (e) => String(e.message));
		const all = async (root: string) => [...new Set([await refused(api.gitStage([rain], root)), await refused(api.gitUnstage([rain], root)), await refused(api.gitStageParts(rain, LINES, root)), await refused(api.gitDiscard(rain, root)), await refused(api.gitTakeSide(rain, "incoming", root))])];
		try {
			await api.openFolder(wells);
			await api.addWorkspaceFolder(gauges);
			const before = says();
			expect(await all(wells)).toEqual(["“Rain.ssl” is in “gauges”, a repository of its own. Nothing was done."]);
			expect((await refused(api.gitStage([join(wells, "Rain.ssl")], gauges))).startsWith("outside the workspace")).toBe(true);
			await api.removeWorkspaceFolder(gauges);
			expect(await all(wells)).toEqual(["“Rain.ssl” is in “gauges”, a repository of its own that is not open in this project. Nothing was done."]);
			expect(await all(gauges)).toEqual(["“gauges” is not in this project any more. Nothing was done."]);
			expect([says(), trashed]).toEqual([before, []]);
		} finally {
			await dispose();
		}
	}, 30_000);

	test("[REQ-21] a repository that several folders of the project lie in has the files of all of them, and the old name of one that came into them from beside them", async () => {
		const wells = makeTempDir();
		const [deep, flat, old] = [join(wells, "deep"), join(wells, "flat"), join(wells, "old")];
		for (const each of [deep, flat, old]) mkdirSync(each);
		initTestRepo(wells);
		for (const each of [deep, flat, old]) writeFileSync(join(each, "Level.ssl"), `:RETURN "${each.length} ${each === old}";\n`);
		runGit(wells, ["add", "."]);
		runGit(wells, ["commit", "-m", "Levels"]);
		writeFileSync(join(flat, "Level.ssl"), ":RETURN 2;\n");
		renameSync(join(old, "Level.ssl"), join(deep, "Rain.ssl"));
		runGit(wells, ["add", "old", "deep"]);
		const { host } = makeTestHost();
		const { api, dispose } = createBackend(host);
		const staged = () => Bun.spawnSync(["git", "diff", "--cached", "--name-status", "--no-renames"], { cwd: wells }).stdout.toString().trim().split("\n");
		try {
			await api.openFolder(deep);
			await api.addWorkspaceFolder(flat);
			await api.gitStage([join(flat, "Level.ssl")], deep);
			expect(staged()).toEqual(["A\tdeep/Rain.ssl", "M\tflat/Level.ssl", "D\told/Level.ssl"]);
			await api.gitUnstage([join(deep, "Rain.ssl"), join(old, "Level.ssl")], deep);
			expect(staged()).toEqual(["M\tflat/Level.ssl"]);
		} finally {
			await dispose();
		}
	}, 30_000);

	test("[REQ-21] a file that lies deep in a repository that is not open is not that of the one around it, nor is one of a submodule; a “.git” that is no repository is passed by", async () => {
		const wells = makeTempDir();
		const [station, submodule, plain] = [join(wells, "station"), join(wells, "submodule"), join(wells, "plain")];
		for (const each of [wells, station, submodule]) {
			mkdirSync(join(each, "deep/down"), { recursive: true });
			initTestRepo(each);
			writeFileSync(join(each, "deep/down/Level.ssl"), ":RETURN 1;\n");
			runGit(each, ["add", "deep"]);
			runGit(each, ["commit", "-m", "Level"]);
			writeFileSync(join(each, "deep/down/Rain.ssl"), ":RETURN 1;\n");
		}
		// As `git submodule add` lists it: one entry, with the commit that it is at.
		const at = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: submodule }).stdout.toString().trim();
		runGit(wells, ["update-index", "--add", "--cacheinfo", `160000,${at},submodule`]);
		runGit(wells, ["commit", "-m", "Submodule"]);
		mkdirSync(join(plain, ".git"), { recursive: true });
		writeFileSync(join(plain, "Snow.ssl"), ":RETURN 1;\n");
		const { host, trashed } = makeTestHost();
		const { api, dispose } = createBackend(host);
		const refused = (step: Promise<unknown>) => step.then(() => "done", (e) => String(e.message));
		try {
			await api.openFolder(wells);
			for (const inner of [station, submodule]) {
				const file = join(inner, "deep/down/Rain.ssl");
				const why = `“Rain.ssl” is in “${inner === station ? "station" : "submodule"}”, a repository of its own that is not open in this project. Nothing was done.`;
				expect([await refused(api.gitStage([file])), await refused(api.gitDiscard(file)), await refused(api.gitStage([file], wells)), existsSync(file), trashed]).toEqual([why, why, why, true, []]);
			}
			await api.gitStage([join(plain, "Snow.ssl")]);
			expect(Bun.spawnSync(["git", "diff", "--cached", "--name-only"], { cwd: wells }).stdout.toString().trim()).toBe("plain/Snow.ssl");
		} finally {
			await dispose();
		}
	}, 30_000);

	test("routes independent repos separately and locks shared repo when any participating folder is read-only", async () => {
		const base = makeTempDir();
		const repo1 = join(base, "repo1");
		const repo2 = join(base, "repo2");
		mkdirSync(repo1);
		mkdirSync(repo2);
		initTestRepo(repo1);
		writeFileSync(join(repo1, "a.ssl"), "v1\n");
		runGit(repo1, ["add", "."]);
		runGit(repo1, ["commit", "-m", "init repo1"]);

		initTestRepo(repo2);
		writeFileSync(join(repo2, "b.ssl"), "v1\n");
		runGit(repo2, ["add", "."]);
		runGit(repo2, ["commit", "-m", "init repo2"]);

		// Modify files in both repos
		writeFileSync(join(repo1, "a.ssl"), "v2\n");
		writeFileSync(join(repo2, "b.ssl"), "v2\n");

		const { host } = makeTestHost();
		const backend = createBackend(host);
		try {
			await backend.api.openFolder(repo1);
			await backend.api.addWorkspaceFolder(repo2, { readOnly: true, name: "Repo2 RO" });

			const repos = await backend.api.gitRepos();
			expect(repos).toHaveLength(2);
			expect(repos[0]!.readOnly).toBe(false);
			expect(repos[0]!.status?.files.some((f) => f.path === join(repo1, "a.ssl"))).toBe(true);
			expect(repos[1]!.readOnly).toBe(true);
			expect(repos[1]!.status?.files.some((f) => f.path === join(repo2, "b.ssl"))).toBe(true);

			// Read-only repo allows inspection, blocks mutations
			expect((await backend.api.gitLog(join(repo2, "b.ssl"))).length).toBe(1);
			expect((await backend.api.gitStash("list", undefined, repo2)).ok).toBe(true);
			expect((await backend.api.gitStash("push", "wip", repo2)).ok).toBe(false);
			expect((await backend.api.gitCheckout("main", repo2)).ok).toBe(false);
			await expect(backend.api.gitStage([join(repo2, "b.ssl")])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitCommit("nope", repo2)).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitDiscard(join(repo2, "b.ssl"))).rejects.toThrow(/read-only/i);

			// Writable repo1 still stages & commits cleanly
			await backend.api.gitStage([join(repo1, "a.ssl")]);
			const committed = await backend.api.gitCommit("update repo1", repo1);
			expect(committed.length).toBeGreaterThan(0);

			// Shared repo test: mono/subA (writable) + mono/subB (read-only) share mono/.git
			const mono = join(base, "mono");
			const subA = join(mono, "subA");
			const subB = join(mono, "subB");
			mkdirSync(subA, { recursive: true });
			mkdirSync(subB, { recursive: true });
			initTestRepo(mono);
			writeFileSync(join(subA, "x.ssl"), "1\n");
			writeFileSync(join(subB, "y.ssl"), "1\n");
			runGit(mono, ["add", "."]);
			runGit(mono, ["commit", "-m", "mono init"]);
			writeFileSync(join(subA, "x.ssl"), "2\n");

			await backend.api.openFolder(subA);
			await backend.api.addWorkspaceFolder(subB, { readOnly: true, name: "SubB RO" });

			const sharedRepos = await backend.api.gitRepos();
			expect(sharedRepos).toHaveLength(1);
			expect(sharedRepos[0]!.readOnly).toBe(true);
			expect(sharedRepos[0]!.folderRoots).toEqual([subA, subB]);

			// Repo-wide and staging mutations on subA are blocked because subB in the same repo is read-only
			expect((await backend.api.gitStash("push", "wip", subA)).ok).toBe(false);
			expect((await backend.api.gitCheckout("HEAD", subA)).ok).toBe(false);
			await expect(backend.api.gitStage([join(subA, "x.ssl")])).rejects.toThrow(/read-only/i);
			await expect(backend.api.gitCommit("blocked", subA)).rejects.toThrow(/read-only/i);
		} finally {
			backend.dispose();
		}
	});
});

describe("ADR 0056: 3-tier Settings, Multi-root Search, Per-folder History, Unsaved & Debug", () => {
	test("merges User < Workspace (.ssl-workspace) < Folder (.ssl-studio/settings.json) and strips USER_ONLY_SETTINGS", async () => {
		const base = makeTempDir();
		const dirA = join(base, "alpha");
		const dirB = join(base, "beta");
		mkdirSync(join(dirA, ".ssl-studio"), { recursive: true });
		mkdirSync(join(dirB, ".ssl-studio"), { recursive: true });
		writeFileSync(
			join(dirB, ".ssl-studio", "settings.json"),
			JSON.stringify({ fontSize: 19, lspPath: "/blocked/folder/lsp" }),
		);
		const wsFile = join(base, "tiered.ssl-workspace");
		writeFileSync(
			wsFile,
			JSON.stringify({
				folders: [
					{ path: "./alpha", primary: true },
					{ path: "./beta" },
				],
				settings: {
					fontSize: 16,
					wordWrap: true,
					lspPath: "/blocked/ws/lsp",
				},
			}),
		);

		const { host } = makeTestHost();
		const backend = createBackend(host);
		try {
			await backend.api.openWorkspace(wsFile);
			const wsLoaded = await backend.api.settings();
			expect(wsLoaded.workspace.fontSize).toBe(16);
			expect((wsLoaded.workspace as any).lspPath).toBeUndefined();
			expect(wsLoaded.effective.fontSize).toBe(16);
			expect(wsLoaded.effective.wordWrap).toBe(true);

			// Querying with folderRoot = dirB overlays folder layer (fontSize: 19 > workspace 16)
			const betaLoaded = await backend.api.settings(dirB);
			expect(betaLoaded.folder?.fontSize).toBe(19);
			expect((betaLoaded.folder as any)?.lspPath).toBeUndefined();
			expect(betaLoaded.effective.fontSize).toBe(19);
			expect(betaLoaded.effective.wordWrap).toBe(true);

			// Saving workspace settings writes into .ssl-workspace while preserving folders & stripping USER_ONLY_SETTINGS
			await backend.api.saveSettings("workspace", { minimap: false, lspPath: "/evil" });
			const savedRaw = parseWorkspaceFile(readFileSync(wsFile, "utf8"), wsFile);
			expect(savedRaw.folders).toHaveLength(2);
			expect(savedRaw.settings.minimap).toBe(false);
			expect((savedRaw.settings as any).lspPath).toBeUndefined();
		} finally {
			backend.dispose();
		}
	});

	test("searches across all roots deduplicated, keeps per-folder history, unsaved buffers, and multi-root debug breakpoints", async () => {
		const base = makeTempDir();
		const dirA = join(base, "one");
		const dirB = join(base, "two");
		mkdirSync(dirA);
		mkdirSync(dirB);
		const fileA = join(dirA, "first.ssl");
		const fileB = join(dirB, "second.ssl");
		writeFileSync(fileA, "FIND_ME in one\n");
		writeFileSync(fileB, "FIND_ME in two\n");

		const { host } = makeTestHost();
		const backend = createBackend(host);
		try {
			await backend.api.openFolder(dirA);
			await backend.api.addWorkspaceFolder(dirB);

			// Multi-root search hits both folders
			const scan = await backend.api.searchScan("FIND_ME", { caseSensitive: true });
			expect(scan.hits.map((h) => h.path).sort()).toEqual([fileA, fileB].sort());

			// Cross-folder copy & rename + per-folder history
			await backend.api.write(fileA, "FIND_ME v2\n");
			await backend.api.write(fileB, "FIND_ME v2\n");
			expect((await backend.api.history(fileA)).length).toBeGreaterThanOrEqual(1);
			expect((await backend.api.history(fileB)).length).toBeGreaterThanOrEqual(1);
			const stats = await backend.api.historyStats(fileB);
			expect(stats.fileSnapshots).toBeGreaterThanOrEqual(1);
			expect(stats.workspaceFiles).toBeGreaterThanOrEqual(2);

			// Unsaved kept buffers across Primary + Secondary + untitled
			const ws = (await backend.api.workspace())!;
			await backend.api.unsavedKeep(
				ws.id!,
				[
					{ path: fileA, text: "dirty A", saved: { text: "FIND_ME v2\n", mtime: 1 } },
					{ path: fileB, text: "dirty B", saved: { text: "FIND_ME v2\n", mtime: 1 } },
					{ path: "untitled:Scratch-1.ssl", text: "draft" },
				],
				[],
			);
			const kept = await backend.api.unsavedKept();
			expect(kept.map((k) => k.path).sort()).toEqual([fileA, fileB, "untitled:Scratch-1.ssl"].sort());

			// Breakpoints & debug persisted state work on Secondary (even read-only!) folder
			await backend.api.setWorkspaceFolderOptions(dirB, { readOnly: true });
			const bps = await backend.api.debugSetBreakpoints(fileB, [{ id: "bp1", path: fileB, line: 1, enabled: true }]);
			expect(bps).toHaveLength(1);
			await backend.api.debugPersistedSave({ breakpoints: bps, watches: ["nId"], recentParams: {}, selectedFixtures: null }, ws.id);
			const loadedDbg = await backend.api.debugPersistedLoad(ws.id);
			expect(loadedDbg.breakpoints).toHaveLength(1);
			expect(loadedDbg.breakpoints[0]!.path).toBe(fileB);
		} finally {
			backend.dispose();
		}
	});
});

describe("the folders that were added to a folder come back with it (ADR 0093)", () => {
	const folder = (root: string, name: string) => {
		const path = join(root, name);
		mkdirSync(path);
		return path;
	};
	/** One run of the program: what it opened with, what is done in it, and what it said. */
	const run = async (target: string, act: (api: ReturnType<typeof createBackend>["api"]) => Promise<unknown> = async () => {}) => {
		const { host, events } = makeTestHost();
		const backend = createBackend(host);
		try {
			const ws = await backend.api.openFolder(target);
			await act(backend.api);
			return {
				folders: ws?.folders?.map((each) => `${each.name}${each.primary ? " (first)" : ""}${each.readOnly ? " (read-only)" : ""}`) ?? [],
				said: events.filter((each) => each.event === "notice").map((each) => (each.payload as { text: string }).text),
				recent: await backend.api.recent(),
			};
		} finally {
			backend.dispose();
		}
	};

	test("[STATE-02] added, locked and taken away again: each start opens what was open last", async () => {
		const root = makeTempDir();
		const [app, shared, forms] = [folder(root, "app"), folder(root, "shared"), folder(root, "forms")];
		expect((await run(app)).folders).toEqual(["app (first)"]);
		await run(app, async (api) => {
			await api.addWorkspaceFolder(shared);
			await api.addWorkspaceFolder(forms, { readOnly: true });
		});
		const again = await run(app);
		expect(again.folders).toEqual(["app (first)", "shared", "forms (read-only)"]);
		expect(again.recent).toEqual([app]);
		expect(again.said).toEqual([]);
		// The other folder by itself is that folder by itself.
		expect((await run(shared)).folders).toEqual(["shared (first)"]);
		// Another is the first: it brings the others along, and the one before is open alone.
		const turned = await run(app, (api) => api.setWorkspaceFolderOptions(shared, { primary: true }));
		expect(turned.recent[0]).toBe(shared);
		expect((await run(shared)).folders).toEqual(["app", "shared (first)", "forms (read-only)"]);
		expect((await run(app)).folders).toEqual(["app (first)"]);
		await run(shared, async (api) => {
			await api.removeWorkspaceFolder(app);
			await api.removeWorkspaceFolder(forms);
		});
		expect((await run(shared)).folders).toEqual(["shared (first)"]);
	});

	test("[STATE-02] a folder by itself that was locked or given a name is so when it is opened again, until that is taken back", async () => {
		const root = makeTempDir();
		const [app, shared] = [folder(root, "app"), folder(root, "shared")];
		const opened = async (path: string) => (await run(path)).folders;
		await run(app, (api) => api.setWorkspaceFolderOptions(app, { readOnly: true }));
		const again = await run(app, async (api) => {
			await expect(api.write(join(app, "a.ssl"), "x")).rejects.toThrow(/read-only/i);
		});
		expect([again.folders, again.recent, again.said]).toEqual([["app (first) (read-only)"], [app], []]);
		// It keeps the lock when another folder is the first one, when that one is taken away, and beside a workspace file.
		await run(app, async (api) => {
			await api.addWorkspaceFolder(shared);
			await api.setWorkspaceFolderOptions(shared, { primary: true });
		});
		expect([await opened(app), await opened(shared)]).toEqual([["app (first) (read-only)"], ["app (read-only)", "shared (first)"]]);
		await run(app, (api) => api.saveWorkspaceAs(shared, "one.ssl-workspace"));
		expect(await opened(app)).toEqual(["app (first) (read-only)"]);
		// Unlocked in that file, it is unlocked there; by itself it is what it was.
		await run(join(shared, "one.ssl-workspace"), (api) => api.setWorkspaceFolderOptions(app, { readOnly: false }));
		expect([await opened(join(shared, "one.ssl-workspace")), await opened(app)]).toEqual([["app (first)"], ["app (first) (read-only)"]]);
		await run(app, (api) => api.setWorkspaceFolderOptions(app, { readOnly: false, name: "Plate room" }));
		expect(await opened(app)).toEqual(["Plate room (first)"]);
		await run(app, (api) => api.setWorkspaceFolderOptions(app, { name: "app" }));
		expect(await opened(app)).toEqual(["app (first)"]);
		expect(readFileSync(join(dirs.state, "folders.json"), "utf8")).not.toContain(JSON.stringify(app).slice(1, -1) + '",\n    "folders"');
	});

	test("[STATE-02] one that is gone is said once; one that another window has stays there, and comes back later", async () => {
		const root = makeTempDir();
		const [app, shared, forms] = [folder(root, "app"), folder(root, "shared"), folder(root, "forms")];
		await run(app, async (api) => {
			await api.addWorkspaceFolder(shared);
			await api.addWorkspaceFolder(forms);
		});
		rmSync(forms, { recursive: true });
		await run(shared, async () => {
			const beside = await run(app, (api) => api.addWorkspaceFolder(folder(root, "docs")));
			expect(beside.folders).toEqual(["app (first)"]);
			expect(beside.said).toEqual(["Skipped missing workspace folder: forms.", "shared is open in another window and left out here."]);
		});
		const later = await run(app);
		expect(later.folders).toEqual(["app (first)", "docs", "shared"]);
		expect(later.said).toEqual([]);
	});

	test("[STATE-02] one that cannot be reached is not forgotten, nor is one that another window has when the others are saved as a file", async () => {
		const root = makeTempDir();
		const [app, shared, docs] = [folder(root, "app"), folder(root, "shared"), folder(root, "docs")];
		await run(app, (api) => api.addWorkspaceFolder(shared));
		// Kept from a drive that is not there today, or in a folder that cannot be looked into.
		const windows = process.platform === "win32";
		const far = windows ? "Q:\\" : folder(root, "far");
		const away = join(far, "forms");
		if (!windows) mkdirSync(away);
		const file = join(dirs.state, "folders.json");
		const sets = JSON.parse(readFileSync(file, "utf8"));
		sets[0].folders.push({ path: away, name: "forms", primary: false, readOnly: false });
		writeFileSync(file, JSON.stringify(sets));
		if (!windows) chmodSync(far, 0);
		try {
			const today = await run(app, (api) => api.addWorkspaceFolder(docs));
			expect(today.folders).toEqual(["app (first)", "shared"]);
			expect(today.said).toEqual(["Skipped missing workspace folder: forms."]);
		} finally {
			if (!windows) chmodSync(far, 0o755);
		}
		expect((JSON.parse(readFileSync(file, "utf8")) as { folders: { name: string }[] }[])[0]!.folders.map((each) => each.name)).toEqual(["app", "shared", "docs", "forms"]);
		await run(shared, () => run(app, (api) => api.saveWorkspaceAs(app, "less.ssl-workspace")));
		expect((await run(app)).folders.slice(0, 2)).toEqual(["app (first)", "shared"]);
	});

	test("[STATE-03] a workspace file saved under another name says nothing of its first folder by itself", async () => {
		const root = makeTempDir();
		const [app, shared, docs] = [folder(root, "app"), folder(root, "shared"), folder(root, "docs")];
		await run(app, async (api) => {
			await api.addWorkspaceFolder(docs);
			await api.saveWorkspaceAs(app, "one.ssl-workspace");
		});
		await run(app, (api) => api.addWorkspaceFolder(shared));
		await run(join(app, "one.ssl-workspace"), (api) => api.saveWorkspaceAs(app, "two.ssl-workspace"));
		expect((await run(app)).folders).toEqual(["app (first)", "shared"]);
	});

	test("[STATE-03] saved as a workspace file, the file has them and the folder is open alone", async () => {
		const root = makeTempDir();
		const [app, shared] = [folder(root, "app"), folder(root, "shared")];
		await run(app, async (api) => {
			await api.addWorkspaceFolder(shared);
			await api.saveWorkspaceAs(app, "both.ssl-workspace");
		});
		expect((await run(app)).folders).toEqual(["app (first)"]);
		expect((await run(join(app, "both.ssl-workspace"))).folders).toEqual(["app (first)", "shared"]);
	});
});
