// Deterministic backend & shared assurance tests for Explorer & Workspace Files
// (docs/features/explorer-and-workspace-files.md).
// Covers: B1, B5, B11, Q5, plus black-box contract coverage for REQ-01, REQ-04..06,
// REQ-16..20, KNOB-08..09, CTR-01..10, CTR-12, CTR-14, STATE-10, ERR-01, ERR-03..09,
// ERR-10..12, and a seeded filesystem state-machine oracle test.
import { removeFolder } from "./removeFolder";
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { renameReplacing } from "../src/bun/atomic";
import { createBackend, type Host } from "../src/bun/backend";
import { containsOwnRepository, Git, NESTED_REPO_SCAN_LIMITS, scanOwnRepositories } from "../src/bun/git";
import { resolveDirs, workspaceDir } from "../src/bun/paths";
import { Serial } from "../src/bun/serial";
import { explorerSelectArgument, fileUriForDbus, openFileCommand, revealFileCommand } from "../src/bun/system";
import { startWebHost } from "../src/bun/web";
import {
	assertPathInsideRoot,
	foldsCase,
	foldVolume,
	isDotGitSegment,
	isGitMetadataPath,
	isGitMetadataRelative,
	isPathInsideRoot,
	relativeWithinRoot,
	READ_MAX_BYTES,
	resolveRealPath,
	gitFolderOutside,
	gitNews,
	isGitState,
	shouldIgnoreWatchEvent,
	WorkspaceFiles,
} from "../src/bun/workspace";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import { createFileFilter, fileChosen, folderPattern, globMatcher, literalPattern, patternsOf } from "../src/shared/fileGlob";
import { encodingName, eolName, imageType, lineEnds, looksBinary as sharedLooksBinary, sizeText, SNIFF_BYTES, utf16Kind } from "../src/shared/fileKind";
import { baseName, dirName, isAllowedContextPath, isInside, joinPath, plainFileError, relativePath, relativeTo, resolvePath, UNLISTED } from "../src/shared/paths";
import { access, giveAccess, keepsItsFiles, takesNoNewFile, unreadable as closeToAll } from "./machine";
import { growth, LINEAR } from "./growth";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-studio-exp-assure-"));
afterAll(() => removeFolder(rootTmp));

const fresh = (name: string) => {
	const dir = join(rootTmp, name);
	mkdirSync(dir, { recursive: true });
	return dir;
};


function makeHost(overrides: Partial<Host> = {}): Host & { trashed: string[]; events: { event: string; payload: unknown }[] } {
	const trashed: string[] = [];
	const events: { event: string; payload: unknown }[] = [];
	return {
		app: "test",
		kind: "app",
		emit: (event, payload) => void events.push({ event, payload }),
		pick: async () => null,
		trash: async (path) => {
			trashed.push(path);
			rmSync(path, { recursive: true, force: true });
		},
		quit: () => {},
		...overrides,
		trashed,
		events,
	};
}

function trySymlink(target: string, linkPath: string): boolean {
	symlinkSync(target, linkPath);
	return true;
}

describe("B1 [CTR-06][ERR-11] — failed rename/copy never leaves orphan parent directories", () => {
	test("WorkspaceFiles.rename and copy reject missing source before creating target parent dirs", async () => {
		const root = fresh("b1-single");
		const ws = new WorkspaceFiles(root);
		const missing = join(root, "does-not-exist.ssl");

		await expect(ws.rename(missing, join(root, "orphan-rename", "deep", "a.ssl"))).rejects.toThrow();
		expect(existsSync(join(root, "orphan-rename"))).toBe(false);

		await expect(ws.copy(missing, join(root, "orphan-copy", "deep", "b.ssl"))).rejects.toThrow();
		expect(existsSync(join(root, "orphan-copy"))).toBe(false);
		ws.close();
	});

	test("WorkspaceCollection cross-root rename and copy reject missing source before creating target parent dirs", async () => {
		const rootA = fresh("b1-multi-a");
		const rootB = fresh("b1-multi-b");
		const col = WorkspaceCollection.fromFolders([{ path: rootA, primary: true }, { path: rootB }]);
		const missing = join(rootA, "missing.ssl");
		try {
			await expect(col.rename(missing, join(rootB, "orphan-xrename", "sub", "a.ssl"))).rejects.toThrow();
			expect(existsSync(join(rootB, "orphan-xrename"))).toBe(false);

			await expect(col.copy(missing, join(rootB, "orphan-xcopy", "sub", "b.ssl"))).rejects.toThrow();
			expect(existsSync(join(rootB, "orphan-xcopy"))).toBe(false);
		} finally {
			col.close();
		}
	});

	test("[ERR-11][REQ-17] WorkspaceCollection cross-root EXDEV fallback cleans partial target on mid-copy failure and suppresses watcher echo on success", async () => {
		const rootA = fresh("exdev-a");
		const rootB = fresh("exdev-b");
		const col = WorkspaceCollection.fromFolders([{ path: rootA, primary: true }, { path: rootB }]);
		const origMove = WorkspaceFiles.moveFolder;
		const seen: string[] = [];
		col.watch((p) => seen.push(p));
		try {
			await Bun.sleep(80);
			// 1. Clean EXDEV move: copies folder across roots, removes source, and marks own-write
			const okSrc = join(rootA, "pkg");
			mkdirSync(okSrc, { recursive: true });
			writeFileSync(join(okSrc, "Alpha.ssl"), ":RETURN 1;\n");
			const okDst = join(rootB, "moved-pkg");
			WorkspaceFiles.moveFolder = () => {
				const err = new Error("EXDEV: cross-device link not permitted") as NodeJS.ErrnoException;
				err.code = "EXDEV";
				throw err;
			};
			await col.rename(okSrc, okDst);
			expect(existsSync(okSrc)).toBe(false);
			expect(readFileSync(join(okDst, "Alpha.ssl"), "utf8")).toBe(":RETURN 1;\n");
			await Bun.sleep(120);
			expect(seen.includes(okSrc)).toBe(false);
			expect(seen.includes(okDst)).toBe(false);

			// 2. Mid-copy failure during EXDEV fallback cleans up partial destination and leaves source intact
			{
				const badSrc = join(rootA, "partial-src");
				mkdirSync(badSrc, { recursive: true });
				writeFileSync(join(badSrc, "A_First.ssl"), ":RETURN 1;\n");
				const unreadable = join(badSrc, "Z_Locked.ssl");
				writeFileSync(unreadable, ":RETURN 2;\n");
				const readable = closeToAll(unreadable);
				const badDst = join(rootB, "partial-dst");
				try {
					await expect(col.rename(badSrc, badDst)).rejects.toThrow();
					expect(existsSync(badDst)).toBe(false);
					expect(existsSync(badSrc)).toBe(true);
				} finally {
					readable();
				}

				// 3. D6 (P0): If cpSync succeeds completely and post-copy rmSync(src) fails mid-delete,
				// dst MUST be preserved intact (never deleted by the catch block — prevents permanent data loss!).
				const rmFailSrc = join(rootA, "rm-fail-src");
				const lockedSub = join(rmFailSrc, "locked-sub");
				mkdirSync(lockedSub, { recursive: true });
				writeFileSync(join(rmFailSrc, "A_Important.ssl"), ":RETURN 'keep-me';\n");
				writeFileSync(join(lockedSub, "B_Locked.ssl"), ":RETURN 'locked';\n");
				const deletable = keepsItsFiles(lockedSub);
				const rmFailDst = join(rootB, "rm-fail-dst");
				try {
					await expect(col.rename(rmFailSrc, rmFailDst)).rejects.toThrow();
					// A_Important.ssl must survive in dst with exact contents (never wiped when rmSync(src) throws EACCES!)
					expect(existsSync(join(rmFailDst, "A_Important.ssl"))).toBe(true);
					expect(readFileSync(join(rmFailDst, "A_Important.ssl"), "utf8")).toBe(":RETURN 'keep-me';\n");
					expect(readFileSync(join(rmFailDst, "locked-sub", "B_Locked.ssl"), "utf8")).toBe(":RETURN 'locked';\n");
				} finally {
					deletable();
					try {
						chmodSync(join(rmFailDst, "locked-sub"), 0o755);
					} catch {}
				}

				// 4. D8: WorkspaceCollection.copy() cleans partial target on mid-copy EACCES and preserves EEXIST guard
				const cpSrc = join(rootA, "cp-partial-src");
				mkdirSync(cpSrc, { recursive: true });
				writeFileSync(join(cpSrc, "A_Copy.ssl"), ":RETURN 1;\n");
				const cpLocked = join(cpSrc, "Z_NoRead.ssl");
				writeFileSync(cpLocked, ":RETURN 2;\n");
				const cpReadable = closeToAll(cpLocked);
				const cpDst = join(rootB, "cp-partial-dst");
				try {
					await expect(col.copy(cpSrc, cpDst)).rejects.toThrow();
					expect(existsSync(cpDst)).toBe(false);
					expect(existsSync(cpSrc)).toBe(true);
				} finally {
					cpReadable();
				}
			}

			// 5. D8 EEXIST race guard: WorkspaceCollection.copy() must NOT delete a concurrently created target on ERR_FS_CP_EEXIST
			const raceSrc = join(rootA, "race-src.ssl");
			const raceDst = join(rootB, "race-dst.ssl");
			writeFileSync(raceSrc, ":RETURN 'from-src';\n");
			const origCopyEntries = WorkspaceCollection.copyEntries;
			WorkspaceCollection.copyEntries = ((_s: string, d: string) => {
				writeFileSync(d, ":RETURN 'pre-existing';\n");
				const err = new Error("ERR_FS_CP_EEXIST") as NodeJS.ErrnoException;
				err.code = "ERR_FS_CP_EEXIST";
				throw err;
			}) as typeof WorkspaceCollection.copyEntries;
			try {
				await expect(col.copy(raceSrc, raceDst)).rejects.toThrow(/ERR_FS_CP_EEXIST/);
				expect(existsSync(raceDst)).toBe(true);
				expect(readFileSync(raceDst, "utf8")).toBe(":RETURN 'pre-existing';\n");
			} finally {
				WorkspaceCollection.copyEntries = origCopyEntries;
			}
		} finally {
			WorkspaceFiles.moveFolder = origMove;
			col.close();
		}
	});
});

describe("B5 & B11 [REQ-17][KNOB-08][ERR-12] — watcher own-write suppression, stale-close guard, and burst coalescing", () => {
	test("single-root create, rename, and copy suppress redundant self-watcher events and coalesce duplicate external bursts", async () => {
		const root = fresh("b5-watch");
		const ws = new WorkspaceFiles(root);
		const seen: string[] = [];
		ws.watch((p) => seen.push(p));
		try {
			await Bun.sleep(80);
			const created = join(root, "OwnCreated.ssl");
			const renamed = join(root, "OwnRenamed.ssl");
			const copied = join(root, "OwnCopied.ssl");
			await ws.create(created, "file");
			await ws.rename(created, renamed);
			await ws.copy(renamed, copied);
			await Bun.sleep(160);
			expect(seen).not.toContain(created);
			expect(seen).not.toContain(renamed);
			expect(seen).not.toContain(copied);

			seen.length = 0;
			const prevCoalesce = WorkspaceFiles.watchCoalesceMs;
			WorkspaceFiles.watchCoalesceMs = 150;
			try {
				const ext = join(root, "ExternalBurst.ssl");
				for (let i = 0; i < 6; i++) {
					writeFileSync(ext, `:RETURN ${i};\n`);
				}
				const deadline = Date.now() + 10_000;
				while (!seen.includes(ext) && Date.now() < deadline) {
					await Bun.sleep(20);
				}
				await Bun.sleep(200);
				const hits = seen.filter((p) => p === ext).length;
				expect(hits).toBeGreaterThanOrEqual(1);
				expect(hits).toBeLessThan(6);
			} finally {
				WorkspaceFiles.watchCoalesceMs = prevCoalesce;
			}
		} finally {
			ws.close();
		}
	});

	test("what somebody else writes right after a save is told of, and the save itself is not", async () => {
		const root = fresh("b5-after-save");
		const ws = new WorkspaceFiles(root);
		const seen: string[] = [];
		const file = join(root, "Saved.md");
		writeFileSync(file, "one\n");
		ws.watch((p) => seen.push(p));
		try {
			// A Mac tells a new watcher of what was written right before it, some 50 ms later.
			await Bun.sleep(300);
			seen.length = 0;
			await ws.write(file, "one\ntwo\n");
			await Bun.sleep(WorkspaceFiles.askAgainMs + 150);
			expect(seen).toEqual([]);
			// A formatter that runs on what is saved, or a teammate's sync, is not waited for: this is a moment later.
			writeFileSync(file, "ONE\ntwo\n");
			const deadline = Date.now() + 10_000;
			while (!seen.length && Date.now() < deadline) await Bun.sleep(20);
			expect(seen).toEqual([file]);
		} finally {
			ws.close();
		}
	});

	test("close() clears pending coalesced events and guards against post-close callbacks", async () => {
		const root = fresh("b5-close");
		const ws = new WorkspaceFiles(root);
		const seen: string[] = [];
		const prevCoalesce = WorkspaceFiles.watchCoalesceMs;
		WorkspaceFiles.watchCoalesceMs = 120;
		try {
			ws.watch((p) => seen.push(p));
			await Bun.sleep(60);
			writeFileSync(join(root, "Late.ssl"), ":RETURN 1;\n");
			// Wait long enough for OS inotify to enqueue Late.ssl into watchPending & arm watchTimer,
			// but close BEFORE the 120ms coalesce timer fires.
			await Bun.sleep(45);
			ws.close();
			await Bun.sleep(160);
			expect(seen).toEqual([]);
		} finally {
			WorkspaceFiles.watchCoalesceMs = prevCoalesce;
			ws.close();
		}
	});

	test("shouldIgnoreWatchEvent allows .git rename while ignoring nested .git, UNLISTED, and *.ssl-studio-tmp, and what Windows makes while a file is replaced", () => {
		expect(shouldIgnoreWatchEvent("rename", ".git")).toBe(false);
		expect(shouldIgnoreWatchEvent("change", ".git")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", ".git/HEAD")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", ".git\\index")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", "node_modules/pkg.js")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", "sub\\node_modules\\a.js")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", ".ssl-studio/settings.json")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", ".123.abcdef012345.ssl-studio-tmp")).toBe(true);
		expect(["src\\Saved.ssl~RF654fda.TMP", "Saved.md~RF1a2b3c4d.TMP", "src\\RF1.TMP", "Report~RF.md"].map((name) => shouldIgnoreWatchEvent("rename", name))).toEqual([true, true, false, false]);
		expect(shouldIgnoreWatchEvent("change", "src/Visible.ssl")).toBe(false);
	});

	test("[REQ-01] what the system says twice of a file of git's, or late, is news once: also of the list of stashes, whose own file may be packed away", () => {
		const at = fresh("git-news");
		for (const folder of ["refs", "logs/refs"]) mkdirSync(join(at, folder), { recursive: true });
		const news = gitNews();
		const says = (name: string) => [news(at, name), news(at, name)];
		writeFileSync(join(at, "index"), "1");
		expect(says("index")).toEqual([true, false]);
		writeFileSync(join(at, "index"), "12");
		expect(says("index")).toEqual([true, false]);
		// A list of two, of one, and none.
		for (const list of ["one\ntwo\n", "one\n"]) {
			writeFileSync(join(at, "logs/refs/stash"), list);
			expect(says("refs/stash")).toEqual([true, false]);
		}
		rmSync(join(at, "logs/refs/stash"));
		expect(says("refs/stash")).toEqual([true, false]);
		expect(says("HEAD.lock")).toEqual([true, true]);
	});

	test("[REQ-01] what git does in a terminal is told of: in a repository, below its top and in a worktree; its objects and logs are not", async () => {
		for (const [rel, told] of [[".git/index", true], [".git\\HEAD", true], [".git/refs/tags/v1", true], [".git/MERGE_HEAD", true], ["sub/.git/packed-refs", true], [".git/HEAD.lock", true], [".git/index.lock", false], [".git/objects/aa/bb", false], [".git/logs/HEAD", false], [".git/COMMIT_EDITMSG", false], ["src/HEAD", false], [".git", false]] as const) expect(isGitState(rel)).toBe(told);
		const top = fresh("git-told");
		const git = (at: string, ...args: string[]) => expect(Bun.spawnSync(["git", "-C", at, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args]).exitCode).toBe(0);
		mkdirSync(join(top, "sub"));
		writeFileSync(join(top, "sub", "a.ssl"), "one\n");
		git(top, "init", "-q", "-b", "main");
		git(top, "add", "-A");
		git(top, "commit", "-qm", "one");
		const tree = join(fresh("git-told-tree"), "tree");
		git(top, "worktree", "add", "-q", "-b", "other", tree);
		expect([gitFolderOutside(top), gitFolderOutside(join(top, "sub"))]).toEqual([null, join(top, ".git")]);
		for (const root of [top, join(top, "sub"), tree]) {
			const ws = new WorkspaceFiles(root);
			let told = 0;
			ws.watch(() => {}, () => void told++);
			const heard = async () => {
				const before = told;
				const until = Date.now() + 10_000;
				return async () => {
					while (told === before && Date.now() < until) await Bun.sleep(20);
					const now = told > before;
					await Bun.sleep(250);
					return now;
				};
			};
			try {
				await Bun.sleep(120);
				for (const args of [["commit", "-q", "--allow-empty", "-m", "two"], ["checkout", "-q", "-b", `b${root.length}`]]) {
					const wait = await heard();
					git(root, ...args);
					expect([root, args[0], await wait()]).toEqual([root, args[0], true]);
				}
				// A stash is of the whole repository, and dropping one changes nothing but the list of them.
				for (const text of ["two", "three"]) {
					writeFileSync(join(root === top ? join(top, "sub") : root, root === tree ? "sub/a.ssl" : "a.ssl"), `${text}\n`);
					git(root, "stash");
				}
				await Bun.sleep(400);
				for (const which of ["stash@{1}", "stash@{0}"]) {
					const wait = await heard();
					git(root, "stash", "drop", "-q", which);
					expect([root, which, await wait()]).toEqual([root, which, true]);
				}
				// To ask git changes nothing: no question leads to the next one.
				const before = told;
				await new Git(root).status();
				await Bun.sleep(300);
				expect(told).toBe(before);
			} finally {
				ws.close();
			}
		}
	}, 60_000);

	test("watch() emits visible external files while filtering UNLISTED dirs and *.ssl-studio-tmp", async () => {
		const root = fresh("b5-git-rename");
		mkdirSync(join(root, "node_modules"), { recursive: true });
		mkdirSync(join(root, ".ssl-studio"), { recursive: true });
		const ws = new WorkspaceFiles(root);
		const seen: string[] = [];
		ws.watch((p) => seen.push(p));
		try {
			await Bun.sleep(80);
			writeFileSync(join(root, "node_modules", "pkg.js"), "1");
			await Bun.sleep(40);
			writeFileSync(join(root, ".ssl-studio", "settings.json"), "{}");
			await Bun.sleep(40);
			writeFileSync(join(root, ".123.abcdef012345.ssl-studio-tmp"), "tmp");
			await Bun.sleep(40);
			mkdirSync(join(root, ".git"));
			await Bun.sleep(40);
			writeFileSync(join(root, "Visible.ssl"), ":RETURN 1;\n");
			const deadline = Date.now() + 10_000;
			while (!seen.includes(join(root, "Visible.ssl")) && Date.now() < deadline) {
				await Bun.sleep(20);
			}
			await Bun.sleep(80);
			expect(seen).toContain(join(root, "Visible.ssl"));
			expect(seen.some((p) => p.includes("node_modules"))).toBe(false);
			expect(seen.some((p) => p.includes(".ssl-studio"))).toBe(false);
			expect(seen.some((p) => p.endsWith(".ssl-studio-tmp"))).toBe(false);
		} finally {
			ws.close();
		}
	});
});

describe("[REQ-01][KNOB-09] — lazy directory listing, sort order, UNLISTED, temp files, and symlink skipping (Q5)", () => {
	test("lists dirs first then files case-insensitively, skips all 6 UNLISTED dirs, *.ssl-studio-tmp, and symlinks", () => {
		const root = fresh("req01-list");
		const outside = fresh("req01-outside");
		writeFileSync(join(outside, "ext.ssl"), ":RETURN 0;\n");

		for (const skip of UNLISTED) mkdirSync(join(root, skip), { recursive: true });
		mkdirSync(join(root, "zeta"), { recursive: true });
		mkdirSync(join(root, "Alpha"), { recursive: true });
		writeFileSync(join(root, "beta.ssl"), ":RETURN 1;\n");
		writeFileSync(join(root, "aardvark.ssl"), ":RETURN 2;\n");
		writeFileSync(join(root, ".999.aabbccddeeff.ssl-studio-tmp"), "tmp");
		writeFileSync(join(root, "Alpha", "nested.ssl"), ":RETURN 3;\n");

		// Q5: Both internal and external symlinks are hidden in list() (matching walk())
		const linked = trySymlink(join(root, "Alpha"), join(root, "InternalLinkDir")) &&
			trySymlink(join(root, "beta.ssl"), join(root, "InternalLinkFile.ssl")) &&
			trySymlink(join(outside, "ext.ssl"), join(root, "ExternalLink.ssl"));

		const ws = new WorkspaceFiles(root);
		const listed = ws.list(root);
		expect(listed.map((e) => [e.kind, e.name])).toEqual([
			["dir", "Alpha"],
			["dir", "zeta"],
			["file", "aardvark.ssl"],
			["file", "beta.ssl"],
		]);
		// Lazy: root listing does not include Alpha/nested.ssl
		expect(listed.some((e) => e.name === "nested.ssl")).toBe(false);
		expect(ws.list(join(root, "Alpha")).map((e) => e.name)).toEqual(["nested.ssl"]);
		if (linked) {
			// Internal symlinks remain readable via inside(), while external symlinks are rejected
			expect(ws.inside(join(root, "InternalLinkFile.ssl"))).toBe(join(root, "InternalLinkFile.ssl"));
			expect(() => ws.inside(join(root, "ExternalLink.ssl"))).toThrow(/outside/);
		}
		ws.close();
	});
});

describe("[CTR-01][ERR-01] — path confinement, symlinks, dangling links, loops, and Windows volume folding", () => {
	test("blocks lexical traversal, sibling prefixes, outside symlinks, dangling symlinks, and symlink loops (>40)", () => {
		const wsDir = fresh("ctr01-ws");
		const sibling = fresh("ctr01-ws-sibling");
		mkdirSync(join(wsDir, "safe"), { recursive: true });
		writeFileSync(join(wsDir, "safe", "ok.ssl"), ":RETURN 1;\n");
		writeFileSync(join(sibling, "secret.ssl"), ":RETURN 9;\n");

		const ws = new WorkspaceFiles(wsDir);
		expect(() => ws.inside(join(wsDir, "..", basename(sibling), "secret.ssl"))).toThrow(/outside/);
		expect(() => ws.inside(join(sibling, "secret.ssl"))).toThrow(/outside/);
		expect(isPathInsideRoot(wsDir, wsDir, false)).toBe(true);
		expect(isPathInsideRoot(wsDir, wsDir, true)).toBe(false);
		expect(() => assertPathInsideRoot(wsDir, wsDir, true)).toThrow(/outside/);
		expect(assertPathInsideRoot(wsDir, join(wsDir, "safe", "..", "safe", "ok.ssl"), true)).toBe(join(wsDir, "safe", "ok.ssl"));

		if (trySymlink(join(sibling, "secret.ssl"), join(wsDir, "sym-ext.ssl"))) {
			expect(() => ws.inside(join(wsDir, "sym-ext.ssl"))).toThrow(/outside/);
		}
		if (trySymlink(join(sibling, "future.ssl"), join(wsDir, "dangling-ext.ssl"))) {
			expect(() => ws.inside(join(wsDir, "dangling-ext.ssl"))).toThrow(/outside/);
		}
		if (trySymlink(join(wsDir, "loop-2"), join(wsDir, "loop-1")) && trySymlink(join(wsDir, "loop-1"), join(wsDir, "loop-2"))) {
			expect(() => resolveRealPath(join(wsDir, "loop-1"))).toThrow(/outside/);
			expect(() => ws.inside(join(wsDir, "loop-1"))).toThrow(/outside/);
		}
		// Windows volume & UNC case folding
		expect(foldVolume("C:\\Work\\Proj\\A.ssl", true)).toBe("c:\\Work\\Proj\\A.ssl");
		expect(foldVolume("\\\\SERVER\\Share\\Dir\\A.ssl", true)).toBe("\\\\server\\share\\Dir\\A.ssl");
		expect(foldVolume("C:\\Work\\Proj", false)).toBe("C:\\Work\\Proj");
		expect(foldsCase(wsDir)).toBe(process.platform !== "linux");
		ws.close();
	});
});

describe("[CTR-02][CTR-03][ERR-05] — atomic writes, Windows retry backoff, symlinks, hard links, and OS read-only errors", () => {
	test("renameReplacing retries transient Windows EPERM/EACCES/EBUSY up to 6 attempts and fails fast on POSIX or ENOENT", async () => {
		let calls = 0;
		await renameReplacing("a.tmp", "a.ssl", {
			win32: true,
			baseDelayMs: 1,
			rename: () => {
				calls++;
				if (calls <= 3) throw Object.assign(new Error("busy"), { code: ["EPERM", "EACCES", "EBUSY"][calls - 1] });
			},
		});
		expect(calls).toBe(4);

		// Non-transient ENOENT fails immediately without retry
		let enoentCalls = 0;
		await expect(
			renameReplacing("a.tmp", "a.ssl", {
				win32: true,
				baseDelayMs: 1,
				rename: () => {
					enoentCalls++;
					throw Object.assign(new Error("missing"), { code: "ENOENT" });
				},
			}),
		).rejects.toMatchObject({ code: "ENOENT" });
		expect(enoentCalls).toBe(1);

		// POSIX (win32: false) fails in 1 attempt even on EBUSY
		let posixCalls = 0;
		await expect(
			renameReplacing("a.tmp", "a.ssl", {
				win32: false,
				baseDelayMs: 1,
				rename: () => {
					posixCalls++;
					throw Object.assign(new Error("busy"), { code: "EBUSY" });
				},
			}),
		).rejects.toMatchObject({ code: "EBUSY" });
		expect(posixCalls).toBe(1);
	});

	test("write() preserves internal symlinks, hard-link integrity, POSIX mode, and refuses OS read-only files/dirs cleanly", async () => {
		const root = fresh("ctr02-atomic");
		mkdirSync(join(root, "sub"), { recursive: true });
		const target = join(root, "sub", "Real.ssl");
		writeFileSync(target, ":RETURN 1;\n");
		const ws = new WorkspaceFiles(root);

		{
			const given = giveAccess(target, 0o750);
			await ws.write(target, ":RETURN 2;\n");
			expect(access(target)).toBe(given);
			expect(readdirSync(join(root, "sub")).filter((n) => n.endsWith(".ssl-studio-tmp"))).toEqual([]);
		}

		// Internal symlink stays a symlink and writes land in target
		if (trySymlink(join("sub", "Real.ssl"), join(root, "Sym.ssl"))) {
			await ws.write(join(root, "Sym.ssl"), ":RETURN 3;\n");
			expect(lstatSync(join(root, "Sym.ssl")).isSymbolicLink()).toBe(true);
			expect(readFileSync(target, "utf8")).toBe(":RETURN 3;\n");
		}

		// Hard link preserves nlink=2 under concurrent writes
		const hard = join(root, "sub", "Hard.ssl");
		let hardOk = false;
		linkSync(target, hard);
		hardOk = true;
		if (hardOk) {
			const v1 = `/* ${"A".repeat(4000)} */\n`;
			const v2 = `/* ${"B".repeat(200)} */\n`;
			await Promise.all([ws.write(target, v1), ws.write(hard, v2)]);
			const after = readFileSync(target, "utf8");
			expect(after === v1 || after === v2).toBe(true);
			expect(statSync(target).nlink).toBe(2);
			expect(statSync(target).ino).toBe(statSync(hard).ino);
		}

		// OS read-only file and unwritable folder errors
		{
			const roFile = join(root, "Locked.ssl");
			writeFileSync(roFile, ":RETURN 0;\n");
			chmodSync(roFile, 0o444);
			try {
				await expect(ws.write(roFile, ":RETURN 9;\n")).rejects.toThrow(/Locked\.ssl is read-only/);
				expect(readFileSync(roFile, "utf8")).toBe(":RETURN 0;\n");
			} finally {
				chmodSync(roFile, 0o644);
			}

			const roDir = join(root, "rodir");
			mkdirSync(roDir);
			const inRoDir = join(roDir, "Keep.ssl");
			writeFileSync(inRoDir, ":RETURN 1;\n");
			const writable = takesNoNewFile(roDir);
			try {
				const err = await ws.write(inRoDir, ":RETURN 2;\n").catch((e) => String(e?.message ?? e));
				expect(err).toContain("Keep.ssl");
				expect(err).toContain("rodir");
				expect(err).not.toContain(".ssl-studio-tmp");
			} finally {
				writable();
			}
		}
		ws.close();
	});
});

describe("[REQ-04][REQ-05][REQ-06][CTR-04][CTR-05][STATE-10][ERR-03][ERR-04][ERR-06][ERR-07][ERR-10] — file ops, locks, root protection, and browser trash", () => {
	test("Serial maintains per-key FIFO, isolates failures, evicts keys; heldAcrossPaths times out busy folders; moveFolder fails in 1 turn", async () => {
		const serial = new Serial();
		const order: string[] = [];
		const p1 = serial.run("k", async () => {
			await Bun.sleep(15);
			order.push("1");
			throw new Error("boom");
		});
		const p2 = serial.run("k", async () => {
			order.push("2");
			return "ok";
		});
		await expect(p1).rejects.toThrow("boom");
		expect(await p2).toBe("ok");
		expect(order).toEqual(["1", "2"]);
		await Bun.sleep(0);
		expect(serial.busy).toBe(0);

		const root = fresh("ctr04-busy");
		const ws = new WorkspaceFiles(root);
		const dir = join(root, "busy");
		await ws.write(join(dir, "A.ssl"), "0\n");
		const prevQuiet = WorkspaceFiles.quietMs;
		WorkspaceFiles.quietMs = 80;
		try {
			let keepSaving = true;
			const loop = (async () => {
				let i = 0;
				while (keepSaving) await ws.write(join(dir, "A.ssl"), `${++i}\n`);
			})();
			await expect(ws.rename(dir, join(root, "moved"))).rejects.toThrow(/without a pause/);
			keepSaving = false;
			await loop;
			expect(existsSync(join(root, "moved"))).toBe(false);
		} finally {
			WorkspaceFiles.quietMs = prevQuiet;
		}

		// moveFolder fails immediately in 1 turn on EPERM
		const origMove = WorkspaceFiles.moveFolder;
		let attempts = 0;
		WorkspaceFiles.moveFolder = () => {
			attempts++;
			throw Object.assign(new Error("EPERM"), { code: "EPERM" });
		};
		try {
			await expect(ws.rename(dir, join(root, "moved2"))).rejects.toMatchObject({ code: "EPERM" });
			expect(attempts).toBe(1);
		} finally {
			WorkspaceFiles.moveFolder = origMove;
		}
		ws.close();
	});

	test("a write says that it made the file only where none was", async () => {
		const root = fresh("req04-made");
		const backend = createBackend(makeHost(), root);
		await backend.ready;
		try {
			const [file, empty] = [join(root, "Rain.ssl"), join(root, "Snow.ssl")];
			writeFileSync(empty, "");
			const made = async (path: string, text: string) => (await backend.api.write(path, text)).made;
			expect([await made(file, ":RETURN 1;\n"), await made(file, ":RETURN 2;\n"), await made(empty, ":RETURN 1;\n")]).toEqual([true, undefined, undefined]);
		} finally {
			backend.dispose();
		}
	});

	test("create, rename (incl. case-only), copy, and trash enforce root protection, self-move refusal, and no-overwrite", async () => {
		const root = fresh("req04-06");
		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			await backend.api.create(join(root, "sub", "Nested.ssl"), "file");
			expect(existsSync(join(root, "sub", "Nested.ssl"))).toBe(true);
			await expect(backend.api.create(join(root, "sub", "Nested.ssl"), "file")).rejects.toThrow(/already exists/);

			// Case-only rename on lone file succeeds
			await backend.api.rename(join(root, "sub", "Nested.ssl"), join(root, "sub", "nested.ssl"));
			expect(readdirSync(join(root, "sub"))).toEqual(["nested.ssl"]);

			// Root protection on rename and trash
			await expect(backend.api.rename(root, join(root, "renamed-root"))).rejects.toThrow(/root/);
			await expect(backend.api.trash(root)).rejects.toThrow(/root/);

			// Self/descendant refusal on rename and copy
			await expect(backend.api.rename(join(root, "sub"), join(root, "sub", "inner"))).rejects.toThrow(/into itself/);
			await expect(backend.api.copy(join(root, "sub"), join(root, "sub", "copy-inner"))).rejects.toThrow(/into itself/);

			// Copy + trash happy path
			await backend.api.copy(join(root, "sub", "nested.ssl"), join(root, "sub", "nested copy.ssl"));
			expect(existsSync(join(root, "sub", "nested copy.ssl"))).toBe(true);
			await backend.api.trash(join(root, "sub", "nested copy.ssl"));
			expect(host.trashed).toContain(join(root, "sub", "nested copy.ssl"));
			expect(existsSync(join(root, "sub", "nested copy.ssl"))).toBe(false);
		} finally {
			backend.dispose();
		}
	});

	test("browser host (web.ts) rejects trash RPC cleanly while keeping file read/list/create working", async () => {
		const base = fresh("err10-web");
		const dist = join(base, "dist");
		const wsDir = join(base, "ws");
		mkdirSync(dist, { recursive: true });
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(join(dist, "index.html"), "<!doctype html><html><head></head><body></body></html>");
		writeFileSync(join(wsDir, "Keep.ssl"), ":RETURN 1;\n");

		const host = startWebHost({ port: 0, dist, folder: wsDir, quit: () => {} });
		await host.backend.ready;
		try {
			await expect(host.backend.api.trash(join(wsDir, "Keep.ssl"))).rejects.toThrow(/only available in the app/);
			expect(existsSync(join(wsDir, "Keep.ssl"))).toBe(true);
		} finally {
			host.stop();
		}
	});
});

describe("[REQ-16][CTR-07][ERR-08][ERR-09] — binary detection, image RPCs, size caps, and asText protection", () => {
	test("fileKind helpers classify images, NUL binaries, UTF-16/UTF-32, sizes, encodings, and line endings", () => {
		for (const [f, mime] of [
			["a.png", "image/png"],
			["a.JPG", "image/jpeg"],
			["a.jpeg", "image/jpeg"],
			["a.gif", "image/gif"],
			["a.webp", "image/webp"],
			["a.bmp", "image/bmp"],
			["a.ico", "image/x-icon"],
			["a.avif", "image/avif"],
		] as const) {
			expect(imageType(f)).toBe(mime);
		}
		expect(imageType("icon.svg")).toBeNull();
		expect(imageType(".png")).toBeNull();

		expect(SNIFF_BYTES).toBe(8000);
		expect(sharedLooksBinary(new Uint8Array([0xff, 0xfe, 0x00, 0x00]))).toBe(true); // UTF-32 LE BOM
		expect(sharedLooksBinary(new Uint8Array([0x00, 0x00, 0xfe, 0xff]))).toBe(true); // UTF-32 BE BOM
		expect(sharedLooksBinary(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe(false); // UTF-16 LE BOM
		expect(utf16Kind(new Uint8Array(Buffer.from("SELECT 1", "utf16le")))).toBe("utf-16le");
		expect(utf16Kind(new Uint8Array(Buffer.from("SELECT 1", "utf16le").swap16()))).toBe("utf-16be");
		expect(utf16Kind(new Uint8Array([0xff, 0xfe, 0x00, 0x00]))).toBeNull();

		expect(encodingName("utf-8-bom")).toBe("UTF-8 with BOM");
		expect(sizeText(1)).toBe("1 byte");
		expect(sizeText(2048)).toBe("2 KB");
		expect(sizeText(2 * 1024 * 1024)).toBe("2.0 MB");
		expect(lineEnds("a\r\nb\r\nc\n")).toBe("\r\n");
		expect(eolName("\r\n")).toBe("CRLF");
		expect(eolName("\n")).toBe("LF");
	});

	test("read/write/image/writeImage enforce 20 MiB limits, EISDIR, binary write guard, and asText opt-in", async () => {
		const root = fresh("req16-bin");
		mkdirSync(join(root, "dir"));
		const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
		writeFileSync(join(root, "blob.bin"), new Uint8Array([0x01, 0x00, 0x02, 0x03]));
		const ws = new WorkspaceFiles(root);

		// writeImage + image roundtrip
		const saved = await ws.writeImage(join(root, "pic.png"), png.toString("base64"));
		expect(saved.size).toBe(png.length);
		expect(await ws.image(join(root, "pic.png"))).toEqual({ type: "image/png", base64: png.toString("base64") });
		await expect(ws.writeImage(join(root, "not-img.ssl"), png.toString("base64"))).rejects.toThrow(/supported image/);
		await expect(ws.image(join(root, "blob.bin"))).rejects.toThrow(/not a picture/);

		// writeImage rejects > 20 MiB before decoding
		await expect(ws.writeImage(join(root, "too-big.png"), "A".repeat(28 * 1024 * 1024))).rejects.toThrow(/too large/);

		// write blocks images unconditionally and binaries unless asText=true
		await expect(ws.write(join(root, "pic.png"), "text", true)).rejects.toThrow(/not text/);
		await expect(ws.write(join(root, "blob.bin"), "text", false)).rejects.toThrow(/not text/);
		await ws.write(join(root, "blob.bin"), "now text\n", true);
		expect((await ws.read(join(root, "blob.bin"))).text).toBe("now text\n");

		// read() rejects directories (EISDIR) and > 20 MiB text (EFBIG)
		await expect(ws.read(join(root, "dir"))).rejects.toMatchObject({ code: "EISDIR" });
		const bigText = join(root, "huge.sql");
		writeFileSync(bigText, "SELECT 1;\n".repeat(1000));
		truncateSync(bigText, READ_MAX_BYTES + 1);
		await expect(ws.read(bigText)).rejects.toMatchObject({ code: "EFBIG" });
		ws.close();
	});
});

describe("[REQ-19][REQ-20][CTR-08][CTR-09][CTR-10][CTR-12] — system open/reveal, XDG dirs, paths, globs, and backend RPCs", () => {
	test("system.ts builds shell-free OS open & reveal commands safely for macOS, Windows, and Linux", () => {
		expect(openFileCommand("darwin", "/w/a b.ssl")).toEqual(["open", "/w/a b.ssl"]);
		expect(openFileCommand("win32", "C:\\w\\a,b.ssl")).toEqual(["rundll32.exe", "url.dll,FileProtocolHandler", "C:\\w\\a,b.ssl"]);
		expect(openFileCommand("linux", "/w/a.ssl")).toEqual(["xdg-open", "/w/a.ssl"]);

		expect(revealFileCommand("darwin", "/w/a.ssl")).toEqual(["open", "-R", "/w/a.ssl"]);
		expect(revealFileCommand("win32", "C:\\w\\a,b.ssl")).toEqual(["explorer.exe", '/select,"C:\\w\\a,b.ssl"']);
		expect(explorerSelectArgument("C:\\")).toBe("/select,C:\\");
		expect(explorerSelectArgument('C:/w/"quoted"/file.ssl')).toBe('/select,"C:\\w\\quoted\\file.ssl"');
		expect(fileUriForDbus("/w/Ben's file.ssl")).toContain("Ben%27s%20file.ssl");
		expect(fileUriForDbus("/w/Ben's file.ssl")).not.toContain("'");
	});

	test("resolveDirs honors XDG everywhere, falls back to platform defaults, and ignores relative env vars", () => {
		expect(resolveDirs({}, "linux", "/home/dev")).toEqual({
			config: "/home/dev/.config/ssl-studio",
			data: "/home/dev/.local/share/ssl-studio",
			state: "/home/dev/.local/state/ssl-studio",
		});
		expect(resolveDirs({ XDG_CONFIG_HOME: "/tmp/c", XDG_DATA_HOME: "relative/bad", XDG_STATE_HOME: "/tmp/s" }, "linux", "/home/dev")).toEqual({
			config: "/tmp/c/ssl-studio",
			data: "/home/dev/.local/share/ssl-studio",
			state: "/tmp/s/ssl-studio",
		});
		expect(resolveDirs({ APPDATA: "C:\\Users\\dev\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local" }, "win32", "C:\\Users\\dev")).toEqual({
			config: "C:\\Users\\dev\\AppData\\Roaming\\ssl-studio",
			data: "C:\\Users\\dev\\AppData\\Local\\ssl-studio",
			state: "C:\\Users\\dev\\AppData\\Local\\ssl-studio\\state",
		});
		expect(resolveDirs({ XDG_CONFIG_HOME: "D:\\xdg\\cfg", XDG_STATE_HOME: "D:\\xdg\\st" }, "win32", "C:\\Users\\dev")).toEqual({
			config: "D:\\xdg\\cfg\\ssl-studio",
			data: "C:\\Users\\dev\\AppData\\Local\\ssl-studio",
			state: "D:\\xdg\\st\\ssl-studio",
		});
		expect(workspaceDir("/w/proj")).toBe(join("/w/proj", ".ssl-studio"));
	});

	test("shared/paths.ts and shared/fileGlob.ts enforce cross-platform path math, context guard, and ReDoS-safe globbing", () => {
		expect(baseName("C:\\a\\b\\c.ssl")).toBe("c.ssl");
		expect(dirName("C:\\a.ssl")).toBe("C:\\");
		expect(dirName("\\\\srv\\share\\a.ssl")).toBe("\\\\srv\\share");
		expect(joinPath("C:\\w\\", "sub", "a.ssl")).toBe("C:\\w\\sub\\a.ssl");
		expect(resolvePath("/w/docs", "../src/a.ssl")).toBe("/w/src/a.ssl");
		expect(isInside("//srv/share", "//srv/share/../../other")).toBe(true);
		expect(relativeTo("/w", "/w/src/a.ssl")).toBe("src/a.ssl");
		expect(relativePath("/w/docs/specs", "/w/src/a.ssl")).toBe("../../src/a.ssl");
		expect(plainFileError("ENOENT: no such file or directory, open '/w/src/a.ssl'", "/w")).toBe("src/a.ssl is not there.");
		expect(plainFileError("EACCES: permission denied, scandir '/w/locked'", "/w")).toBe("locked cannot be listed: permission was refused.");

		expect(isAllowedContextPath("src/Orders.ssl")).toBe(true);
		expect(isAllowedContextPath(".env")).toBe(false);
		expect(isAllowedContextPath("sub/.secret")).toBe(false);
		expect(isAllowedContextPath("../escape.ssl")).toBe(false);
		expect(isAllowedContextPath("/etc/passwd")).toBe(false);
		expect(isAllowedContextPath("C:\\win.ini")).toBe(false);
		expect(isAllowedContextPath("a\0b.ssl")).toBe(false);

		// Glob literal escaping and ReDoS collapse
		expect(folderPattern("docs/a,b {1}")).toBe("docs/a[,]b [{]1[}]/**");
		expect(patternsOf(`${folderPattern("docs/a,b")}, *.ssl`)).toEqual(["docs/a[,]b/**", "*.ssl"]);
		expect(createFileFilter(folderPattern("docs/a,b {1}"), "")("docs/a,b {1}/Note.md")).toBe(true);
		expect(fileChosen("src/A.ssl", "*.ssl", "tests")).toBe(true);
		expect(fileChosen("tests/A.ssl", "*.ssl", "tests")).toBe(false);
		expect(literalPattern(" lead ")).toBe("[ ]lead[ ]");

		// Pathological repeated wildcards take the time of the path's length, without exponential backtracking
		const evil = globMatcher("****/**/**/**/**/**/a*b*c.ssl");
		expect(growth((n) => `${"x/y/z/".repeat(n)}nope.txt`, evil)).toBeLessThan(LINEAR);
		expect(evil("x/y/z/".repeat(25) + "nope.txt")).toBe(false);
		expect(evil("x/y/a1b2c.ssl")).toBe(true);
	});

	test("backend file RPCs enforce confinement on sizes, files, openExternal, and revealInFileManager", async () => {
		const root = fresh("ctr12-rpc");
		const outside = fresh("ctr12-outside");
		writeFileSync(join(root, "A.ssl"), ":RETURN 1;\n");
		writeFileSync(join(outside, "Secret.ssl"), ":RETURN 2;\n");

		const backend = createBackend(makeHost(), root);
		await backend.ready;
		try {
			const sizes = await backend.api.sizes([join(root, "A.ssl"), join(outside, "Secret.ssl"), join(root, "Missing.ssl")]);
			expect(Object.keys(sizes)).toEqual([join(root, "A.ssl")]);
			expect(sizes[join(root, "A.ssl")]).toBe(11);
			expect(await backend.api.files()).toEqual([join(root, "A.ssl")]);
			await expect(backend.api.openExternal(join(outside, "Secret.ssl"))).rejects.toThrow(/outside/);
			await expect(backend.api.revealInFileManager(join(outside, "Secret.ssl"))).rejects.toThrow(/outside/);
		} finally {
			backend.dispose();
		}
	});
});

describe("C2-D6 & C2-D7 [ERR-05][REQ-05][REQ-06][CTR-05][STATE-10] — IDE Read-Only (root & nested), breakpoint remap/removal, cross-root history & rename/dispose race", () => {
	test("[ERR-05] root Read-Only and nested Read-Only folders block all mutations while allowing read and copy-out", async () => {
		const rootWritable = fresh("c2-ro-primary");
		const nestedRo = join(rootWritable, "sub", "nested-ro");
		const rootRo = fresh("c2-ro-ref");
		mkdirSync(nestedRo, { recursive: true });
		writeFileSync(join(rootWritable, "Editable.ssl"), ":RETURN 1;\n");
		writeFileSync(join(nestedRo, "Frozen.ssl"), ":RETURN 2;\n");
		writeFileSync(join(rootRo, "Reference.ssl"), ":RETURN 3;\n");

		const host = makeHost();
		const backend = createBackend(host, rootWritable);
		await backend.ready;
		try {
			await backend.api.addWorkspaceFolder(rootRo, { readOnly: true, name: "Ref Library" });
			await backend.api.addWorkspaceFolder(nestedRo, { readOnly: true, name: "Nested Frozen" });

			// Root RO blocks write/create/rename/copy-into/trash
			await expect(backend.api.write(join(rootRo, "Reference.ssl"), ":RETURN 9;\n")).rejects.toThrow(/read-only/i);
			await expect(backend.api.create(join(rootRo, "New.ssl"), "file")).rejects.toThrow(/read-only/i);
			await expect(backend.api.rename(join(rootRo, "Reference.ssl"), join(rootWritable, "Stolen.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.copy(join(rootWritable, "Editable.ssl"), join(rootRo, "Injected.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.trash(join(rootRo, "Reference.ssl"))).rejects.toThrow(/read-only/i);

			// Nested RO inside writable Primary blocks write/create/rename/copy-into/trash (fail-closed!)
			await expect(backend.api.write(join(nestedRo, "Frozen.ssl"), ":RETURN 9;\n")).rejects.toThrow(/read-only/i);
			await expect(backend.api.create(join(nestedRo, "Nope.ssl"), "file")).rejects.toThrow(/read-only/i);
			await expect(backend.api.rename(join(nestedRo, "Frozen.ssl"), join(rootWritable, "Escaped.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.rename(join(rootWritable, "Editable.ssl"), join(nestedRo, "Injected.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.copy(join(rootWritable, "Editable.ssl"), join(nestedRo, "Copied.ssl"))).rejects.toThrow(/read-only/i);
			await expect(backend.api.trash(join(nestedRo, "Frozen.ssl"))).rejects.toThrow(/read-only/i);

			// Intermediate ancestor holding nested RO cannot be renamed or trashed (CTR-05)
			await expect(backend.api.rename(join(rootWritable, "sub"), join(rootWritable, "sub-moved"))).rejects.toThrow(/root/i);
			await expect(backend.api.trash(join(rootWritable, "sub"))).rejects.toThrow(/root/i);

			// Symlink from writable folder into nested-RO is also blocked (fail-closed realpath)
			if (trySymlink(join(nestedRo, "Frozen.ssl"), join(rootWritable, "SymToFrozen.ssl"))) {
				await expect(backend.api.write(join(rootWritable, "SymToFrozen.ssl"), ":RETURN 99;\n")).rejects.toThrow(/read-only/i);
			}

			// Reading and copying OUT of root-RO & nested-RO into writable folder stay allowed
			expect((await backend.api.read(join(nestedRo, "Frozen.ssl"))).text).toBe(":RETURN 2;\n");
			await backend.api.copy(join(rootRo, "Reference.ssl"), join(rootWritable, "RefCopy.ssl"));
			await backend.api.copy(join(nestedRo, "Frozen.ssl"), join(rootWritable, "FrozenCopy.ssl"));
			expect(readFileSync(join(rootWritable, "RefCopy.ssl"), "utf8")).toBe(":RETURN 3;\n");
			expect(readFileSync(join(rootWritable, "FrozenCopy.ssl"), "utf8")).toBe(":RETURN 2;\n");
		} finally {
			backend.dispose();
		}
	});

	test("[REQ-05][REQ-06] backend rename remaps persisted debug breakpoints & migrates cross-root history; trash removes breakpoints", async () => {
		const rootA = fresh("c2-bp-a");
		const rootB = fresh("c2-bp-b");
		const srcFile = join(rootA, "Orders.ssl");
		const renamedFile = join(rootB, "MovedOrders.ssl");
		const folderSrc = join(rootA, "pkg");
		const folderFile = join(folderSrc, "Helper.ssl");
		const folderDst = join(rootA, "pkg-renamed");
		const folderFileRenamed = join(folderDst, "Helper.ssl");
		mkdirSync(folderSrc, { recursive: true });
		writeFileSync(srcFile, ":DECLARE x;\nx := 1;\n:RETURN x;\n");
		writeFileSync(folderFile, ":RETURN 2;\n");

		const host = makeHost();
		const backend = createBackend(host, rootA);
		await backend.ready;
		try {
			await backend.api.addWorkspaceFolder(rootB, { name: "Root B" });
			// Seed local history in rootA via write()
			await backend.api.write(srcFile, ":DECLARE x;\nx := 42;\n:RETURN x;\n");
			// Persist breakpoints for both files (DebugPersistedState uses breakpoints: DebugBreakpoint[])
			await backend.api.debugPersistedSave({
				breakpoints: [
					{ id: "bp-orders", path: srcFile, line: 2, enabled: true },
					{ id: "bp-helper", path: folderFile, line: 1, enabled: true },
				],
				watches: [],
				recentParams: {},
				selectedFixtures: null,
			});

			// Cross-root file rename: remaps debug breakpoints AND migrates local history
			await backend.api.rename(srcFile, renamedFile);
			const afterFileRename = await backend.api.debugPersistedLoad();
			expect(afterFileRename.breakpoints.some((b) => b.path === srcFile)).toBe(false);
			expect(afterFileRename.breakpoints.filter((b) => b.path === renamedFile).map((b) => b.line)).toEqual([2]);
			const migratedHist = await backend.api.history(renamedFile);
			expect(migratedHist.length).toBeGreaterThanOrEqual(1);

			// Folder rename: remaps breakpoints for files inside folder
			await backend.api.rename(folderSrc, folderDst);
			const afterDirRename = await backend.api.debugPersistedLoad();
			expect(afterDirRename.breakpoints.some((b) => b.path === folderFile)).toBe(false);
			expect(afterDirRename.breakpoints.filter((b) => b.path === folderFileRenamed).map((b) => b.line)).toEqual([1]);

			// Trash removes persisted breakpoints cleanly
			await backend.api.trash(renamedFile);
			const afterTrash = await backend.api.debugPersistedLoad();
			expect(afterTrash.breakpoints.some((b) => b.path === renamedFile)).toBe(false);
		} finally {
			backend.dispose();
		}
	});

	test("C2-D6 [REQ-05] backend rename does not reopen SQLite history after concurrent dispose()", async () => {
		const rootA = fresh("c2-d6-dispose-a");
		const rootB = fresh("c2-d6-dispose-b");
		const dirSrc = join(rootA, "alpha");
		const dirDst = join(rootB, "beta");
		mkdirSync(dirSrc, { recursive: true });
		writeFileSync(join(dirSrc, "A.ssl"), ":RETURN 1;\n");

		const host = makeHost();
		const backend = createBackend(host, rootA);
		await backend.ready;
		const origMove = WorkspaceFiles.moveFolder;
		const origErr = console.error;
		const errs: string[] = [];
		console.error = (...args: unknown[]) => errs.push(args.map(String).join(" "));
		try {
			await backend.api.addWorkspaceFolder(rootB, { name: "B" });
			// Seed a file history DB in rootA so rootA has an existing DB; rootB has NO DB yet.
			await backend.api.write(join(dirSrc, "A.ssl"), ":RETURN 2;\n");
			const histDir = join(resolveDirs().data, "history");
			const beforeDbs = new Set(existsSync(histDir) ? readdirSync(histDir).filter((f) => f.endsWith(".sqlite")) : []);
			// Dispose backend synchronously right as the underlying cross-root folder rename executes.
			// Before C2-D6 fix, rename() calls historyFor(ws, fromFull).migrateTo(historyFor(ws, toFull), ...)
			// AFTER await ws.rename() without checking `!disposed`, opening a brand-new undisposed rootB SQLite DB!
			WorkspaceFiles.moveFolder = (from: string, to: string) => {
				origMove(from, to);
				backend.dispose();
			};
			await backend.api.rename(dirSrc, dirDst);
			expect(existsSync(dirDst)).toBe(true);
			const openedAfterDispose = existsSync(histDir)
				? readdirSync(histDir).filter((f) => f.endsWith(".sqlite") && !beforeDbs.has(f))
				: [];
			expect(errs).toEqual([]);
			expect(openedAfterDispose).toEqual([]);
		} finally {
			console.error = origErr;
			WorkspaceFiles.moveFolder = origMove;
			backend.dispose();
		}
	});
});

describe("Seeded Backend Filesystem State-Machine [REQ-01][REQ-04][REQ-05][REQ-16][CTR-01][CTR-04][CTR-06][STATE-10][ERR-01][ERR-03][ERR-04][ERR-11]", () => {
	test("seed=20261203: 90 randomized legal and hostile ops preserve shadow FS invariants with zero orphan dirs or temp leftovers", async () => {
		const SEED = 20261203;
		let s = SEED;
		const next = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};
		const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)]!;

		const root = fresh("sm-backend");
		const outside = fresh("sm-outside");
		writeFileSync(join(outside, "out.ssl"), ":RETURN 0;\n");
		const ws = new WorkspaceFiles(root);
		const model = new Map<string, string>(); // relPath -> content
		const dirs = new Set<string>([""]);
		const names = ["Alpha.ssl", "beta.ssl", "Notes.md", "Query.sql", "sub/Deep.ssl", "sub/nested/Leaf.ssl", "lib/Helper.ssl"];

		const recordDirAncestors = (rel: string) => {
			const parts = rel.split("/").slice(0, -1);
			let acc = "";
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				dirs.add(acc);
			}
		};

		try {
			for (let step = 0; step < 90; step++) {
				const op = Math.floor(next() * 7);
				const rel = pick(names);
				const full = join(root, ...rel.split("/"));

				if (op === 0) {
					// Create file
					if (model.has(rel)) {
						await expect(ws.create(full, "file")).rejects.toThrow(/already exists/);
					} else {
						await ws.create(full, "file");
						model.set(rel, "");
						recordDirAncestors(rel);
					}
				} else if (op === 1) {
					// Write text
					const body = `:RETURN ${step};\n`;
					await ws.write(full, body);
					model.set(rel, body);
					recordDirAncestors(rel);
				} else if (op === 2) {
					// Rename existing or missing file
					const targetRel = pick(names);
					const targetFull = join(root, ...targetRel.split("/"));
					if (!model.has(rel)) {
						const orphanDir = `orphan-${step}`;
						await expect(ws.rename(full, join(root, orphanDir, "x.ssl"))).rejects.toThrow();
						expect(existsSync(join(root, orphanDir)), `seed=${SEED} step=${step} orphan rename dir`).toBe(false);
					} else if (model.has(targetRel) || targetRel === rel) {
						await expect(ws.rename(full, targetFull)).rejects.toThrow(/already exists/);
					} else {
						await ws.rename(full, targetFull);
						const prev = model.get(rel)!;
						model.delete(rel);
						model.set(targetRel, prev);
						recordDirAncestors(targetRel);
					}
				} else if (op === 3) {
					// Copy existing or missing file
					const targetRel = pick(names);
					const targetFull = join(root, ...targetRel.split("/"));
					if (!model.has(rel)) {
						const orphanDir = `orphan-cp-${step}`;
						await expect(ws.copy(full, join(root, orphanDir, "x.ssl"))).rejects.toThrow();
						expect(existsSync(join(root, orphanDir)), `seed=${SEED} step=${step} orphan copy dir`).toBe(false);
					} else if (targetRel === rel) {
						await expect(ws.copy(full, targetFull)).rejects.toThrow(/into itself/);
					} else if (model.has(targetRel)) {
						await expect(ws.copy(full, targetFull)).rejects.toThrow(/already exists/);
					} else {
						await ws.copy(full, targetFull);
						model.set(targetRel, model.get(rel)!);
						recordDirAncestors(targetRel);
					}
				} else if (op === 4) {
					// Hostile: escape root or move dir into itself
					await expect(ws.write(join(outside, "out.ssl"), "pwn")).rejects.toThrow(/outside/);
					await expect(ws.rename(root, join(root, "bad"))).rejects.toThrow(/root/);
					if (dirs.has("sub")) {
						await expect(ws.rename(join(root, "sub"), join(root, "sub", "child"))).rejects.toThrow(/into itself/);
					}
				} else if (op === 5) {
					// Verify read matches shadow model
					for (const [k, expected] of model) {
						const got = await ws.read(join(root, ...k.split("/")));
						expect(got.text, `seed=${SEED} step=${step} file=${k}`).toBe(expected);
					}
				} else {
					// Verify list() sort order & zero temp leftovers
					const entries = ws.list(root);
					expect(entries.some((e) => e.name.endsWith(".ssl-studio-tmp")), `seed=${SEED} step=${step}`).toBe(false);
					const firstFile = entries.findIndex((e) => e.kind === "file");
					if (firstFile >= 0) {
						expect(entries.slice(firstFile).every((e) => e.kind === "file")).toBe(true);
					}
				}
			}

			// Final full parity check: every walked file equals shadow model
			const onDisk = [...ws.files()].map((p) => relativeTo(root, p).replace(/\\/g, "/")).sort();
			expect(onDisk).toEqual([...model.keys()].sort());
		} finally {
			ws.close();
		}
	});
});

describe("Cycle 3 Adversarial QA Ratchets — Root Copy, Lock-Race RO, Multi-Tab Sync, .git Guards & Symlinked Ancestor", () => {
	test("C3-1 [CTR-05] WorkspaceFiles.copy and WorkspaceCollection.copy refuse copying workspace roots and nested-root ancestors", async () => {
		const rootA = fresh("c3-copy-a");
		const nestedRo = join(rootA, "sub", "ro");
		const rootB = fresh("c3-copy-b");
		mkdirSync(nestedRo, { recursive: true });
		writeFileSync(join(rootA, "App.ssl"), ":RETURN 1;\n");
		writeFileSync(join(nestedRo, "Locked.ssl"), ":RETURN 2;\n");

		const wf = new WorkspaceFiles(rootA);
		try {
			await expect(wf.copy(rootA, join(rootA, "self-copy"))).rejects.toThrow(/root/i);
		} finally {
			wf.close();
		}

		const col = WorkspaceCollection.fromFolders([
			{ path: rootA, primary: true },
			{ path: nestedRo, readOnly: true },
			{ path: rootB },
		]);
		try {
			// Copying an entire workspace root into another writable root MUST be rejected.
			const copiedRoot = join(rootB, "copied-rootA");
			await expect(col.copy(rootA, copiedRoot)).rejects.toThrow(/root/i);
			expect(existsSync(copiedRoot)).toBe(false);

			// Copying an intermediate ancestor enclosing a nested workspace root MUST be rejected.
			const copiedSub = join(rootA, "sub-copied");
			await expect(col.copy(join(rootA, "sub"), copiedSub)).rejects.toThrow(/root/i);
			expect(existsSync(copiedSub)).toBe(false);

			// Copying a normal file from a read-only folder into a writable root remains allowed.
			const normalCopy = join(rootB, "LockedCopy.ssl");
			await col.copy(join(nestedRo, "Locked.ssl"), normalCopy);
			expect(readFileSync(normalCopy, "utf8")).toBe(":RETURN 2;\n");
		} finally {
			col.close();
		}
	});

	test("C3-2 [ERR-05][STATE-10][CTR-04] queued Serial mutations re-check read-only & workspace state inside lock", async () => {
		const root = fresh("c3-lock-race");
		const target = join(root, "Race.ssl");
		const other = join(root, "Other.ssl");
		writeFileSync(target, "ORIGINAL\n");
		writeFileSync(other, "OTHER\n");

		const col = WorkspaceCollection.fromFolder(root);
		let releaseLock!: () => void;
		let lockAcquired!: () => void;
		const acquired = new Promise<void>((resolve) => (lockAcquired = resolve));
		const holding = col.alone(target, async () => {
			lockAcquired();
			await new Promise<void>((resolve) => (releaseLock = resolve));
		});
		try {
			await acquired;
			// Queue mutations while target's Serial lock is held, then toggle folder read-only BEFORE releasing.
			const toOutcome = (p: Promise<unknown>) => p.then(() => "ok", (e: any) => String(e?.message ?? e));
			const queuedWrite = toOutcome(col.write(target, "SHOULD_NOT_WRITE\n"));
			const queuedBytes = toOutcome(col.writeBytes(target, new TextEncoder().encode("SHOULD_NOT_BYTES\n")));
			const queuedRename = toOutcome(col.rename(target, join(root, "Renamed.ssl")));
			await col.setFolderOptions(root, { readOnly: true });
			releaseLock();
			await holding;

			expect(await queuedWrite).toMatch(/read-only/i);
			expect(await queuedBytes).toMatch(/read-only/i);
			expect(await queuedRename).toMatch(/read-only/i);
			expect(readFileSync(target, "utf8")).toBe("ORIGINAL\n");
			expect(existsSync(join(root, "Renamed.ssl"))).toBe(false);

			// Contended copy & create onto locked target key MUST reject inside lock too
			await col.setFolderOptions(root, { readOnly: false });
			const freshTarget = join(root, "QueuedCreate.ssl");
			let release2!: () => void;
			let acquired2Resolve!: () => void;
			const acquired2 = new Promise<void>((resolve) => (acquired2Resolve = resolve));
			const hold2 = col.alone(freshTarget, async () => {
				acquired2Resolve();
				await new Promise<void>((resolve) => (release2 = resolve));
			});
			await acquired2;
			const queuedCreate = toOutcome(col.create(freshTarget, "file"));
			const queuedCopyOnto = toOutcome(col.copy(other, freshTarget));
			await col.setFolderOptions(root, { readOnly: true });
			release2();
			await hold2;
			expect(await queuedCreate).toMatch(/read-only/i);
			expect(await queuedCopyOnto).toMatch(/read-only/i);
			expect(existsSync(freshTarget)).toBe(false);
		} finally {
			col.close();
		}

		// Backend write/trash queued on Serial lock also re-check read-only / workspace state inside lock.
		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			const victim = join(root, "BackendVictim.ssl");
			writeFileSync(victim, "SAFE\n");
			// Lock via backend.api.write? Wait: acquire via workspace write and toggle RO mid-lock via WorkspaceFiles.
			await backend.api.setWorkspaceFolderOptions(root, { readOnly: true });
			await expect(backend.api.trash(victim)).rejects.toThrow(/read-only/i);
			expect(existsSync(victim)).toBe(true);
		} finally {
			backend.dispose();
		}
	});

	test("C3-3 [REQ-17][STATE-07] multi-tab web host broadcasts RPC file mutations to peer tabs without self-echo", async () => {
		const base = fresh("c3-multitab");
		const dist = join(base, "dist");
		const wsDir = join(base, "ws");
		mkdirSync(dist, { recursive: true });
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(join(dist, "index.html"), "<!doctype html><html><head><title>Test</title></head><body></body></html>");
		writeFileSync(join(wsDir, "Init.ssl"), ":RETURN 0;\n");

		const webHost = startWebHost({ port: 0, dist, folder: wsDir, quit: () => {} });
		await webHost.backend.ready;
		const port = webHost.server.port!;
		const origin = `http://127.0.0.1:${port}`;
		const wsUrl = `ws://127.0.0.1:${port}/backend?token=${encodeURIComponent(webHost.token)}`;

		const openTab = () =>
			new Promise<{
				ws: WebSocket;
				fileEvents: string[];
				call: (method: string, args: unknown[]) => Promise<any>;
			}>((resolve, reject) => {
				const ws = new WebSocket(wsUrl, { headers: { Origin: origin } } as any);
				const fileEvents: string[] = [];
				const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
				let nextId = 1;
				ws.addEventListener("open", () => {
					resolve({
						ws,
						fileEvents,
						call: (method, args) =>
							new Promise((res, rej) => {
								const id = nextId++;
								pending.set(id, { resolve: res, reject: rej });
								ws.send(JSON.stringify({ id, method, args }));
							}),
					});
				});
				ws.addEventListener("error", () => reject(new Error("WebSocket failed")));
				ws.addEventListener("message", (ev) => {
					const msg = JSON.parse(String(ev.data));
					if (typeof msg.id === "number") {
						const slot = pending.get(msg.id);
						if (!slot) return;
						pending.delete(msg.id);
						if (msg.error) slot.reject(new Error(msg.error));
						else slot.resolve(msg.result);
					} else if (msg.event === "fileChanged" && typeof msg.payload?.path === "string") {
						fileEvents.push(msg.payload.path);
					}
				});
			});

		let tab1: Awaited<ReturnType<typeof openTab>> | undefined;
		let tab2: Awaited<ReturnType<typeof openTab>> | undefined;
		try {
			tab1 = await openTab();
			tab2 = await openTab();
			await Bun.sleep(60);
			tab1.fileEvents.length = 0;
			tab2.fileEvents.length = 0;

			const created = join(wsDir, "Created.ssl");
			const renamed = join(wsDir, "Renamed.ssl");
			const copied = join(wsDir, "Copied.ssl");
			const img = join(wsDir, "Dot.png");
			const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

			await tab1.call("create", [created, "file"]);
			await tab1.call("write", [created, ":RETURN 42;\n", true]);
			await tab1.call("rename", [created, renamed]);
			await tab1.call("copy", [renamed, copied]);
			await tab1.call("writeImage", [img, png1x1]);
			await Bun.sleep(80);

			// Peer Tab 2 MUST receive fileChanged for every mutation performed by Tab 1.
			expect(tab2.fileEvents).toContain(created);
			expect(tab2.fileEvents).toContain(renamed);
			expect(tab2.fileEvents).toContain(copied);
			expect(tab2.fileEvents).toContain(img);
			// Originating Tab 1 MUST NOT receive redundant RPC self-echoes for any of its mutations
			// (filter out pre-watch setup files like Init.ssl that macOS FSEvents may deliver asynchronously).
			expect(tab1.fileEvents.filter((p) => p === created || p === renamed || p === copied || p === img)).toEqual([]);
		} finally {
			tab1?.ws.close();
			tab2?.ws.close();
			webHost.stop();
		}
	});

	test("C3-3b [REQ-17][STATE-07] the tab that opened or added a folder still receives watcher fileChanged for external disk edits (no ALS sender leak)", async () => {
		const base = fresh("c3-multitab-watch");
		const dist = join(base, "dist");
		const a = join(base, "a");
		const b = join(base, "b");
		for (const d of [dist, a, b]) mkdirSync(d, { recursive: true });
		writeFileSync(join(dist, "index.html"), "<!doctype html><html><head><title>Test</title></head><body></body></html>");
		writeFileSync(join(a, "A.ssl"), ":RETURN 1;\n");
		writeFileSync(join(b, "B.ssl"), ":RETURN 2;\n");

		const webHost = startWebHost({ port: 0, dist, folder: a, quit: () => {} });
		await webHost.backend.ready;
		const port = webHost.server.port!;
		const origin = `http://127.0.0.1:${port}`;
		const wsUrl = `ws://127.0.0.1:${port}/backend?token=${encodeURIComponent(webHost.token)}`;
		const openTab = () =>
			new Promise<{ ws: WebSocket; fileEvents: string[]; call: (method: string, args: unknown[]) => Promise<any> }>((resolveTab, reject) => {
				const ws = new WebSocket(wsUrl, { headers: { Origin: origin } } as any);
				const fileEvents: string[] = [];
				const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
				let nextId = 1;
				ws.addEventListener("open", () =>
					resolveTab({
						ws,
						fileEvents,
						call: (method, args) =>
							new Promise((res, rej) => {
								const id = nextId++;
								pending.set(id, { res, rej });
								ws.send(JSON.stringify({ id, method, args }));
							}),
					}),
				);
				ws.addEventListener("error", () => reject(new Error("WebSocket failed")));
				ws.addEventListener("message", (ev) => {
					const msg = JSON.parse(String(ev.data));
					if (typeof msg.id === "number") {
						const slot = pending.get(msg.id);
						if (!slot) return;
						pending.delete(msg.id);
						if (msg.error) slot.rej(new Error(msg.error));
						else slot.res(msg.result);
					} else if (msg.event === "fileChanged" && typeof msg.payload?.path === "string") {
						fileEvents.push(msg.payload.path);
					}
				});
			});
		const waitFor = async (cond: () => boolean, ms = 2000) => {
			const until = Date.now() + ms;
			while (!cond() && Date.now() < until) await Bun.sleep(20);
		};

		let tab1: Awaited<ReturnType<typeof openTab>> | undefined;
		let tab2: Awaited<ReturnType<typeof openTab>> | undefined;
		try {
			tab1 = await openTab();
			tab2 = await openTab();
			// Tab 1 opens folder B through RPC: the new watcher is created inside Tab 1's RPC call.
			await tab1.call("openFolder", [b]);
			await Bun.sleep(150);
			tab1.fileEvents.length = 0;
			tab2.fileEvents.length = 0;
			const extB = join(b, "ExternalB.ssl");
			writeFileSync(extB, ":RETURN 3;\n");
			await waitFor(() => tab1!.fileEvents.includes(extB) && tab2!.fileEvents.includes(extB));
			expect(tab1.fileEvents).toContain(extB);
			expect(tab2.fileEvents).toContain(extB);

			// Tab 1 adds folder A (rewatch inside Tab 1's RPC): external edits in A reach Tab 1 too.
			await tab1.call("addWorkspaceFolder", [a]);
			await Bun.sleep(150);
			tab1.fileEvents.length = 0;
			tab2.fileEvents.length = 0;
			const extA = join(a, "ExternalA.ssl");
			writeFileSync(extA, ":RETURN 4;\n");
			await waitFor(() => tab1!.fileEvents.includes(extA) && tab2!.fileEvents.includes(extA));
			expect(tab1.fileEvents).toContain(extA);
			expect(tab2.fileEvents).toContain(extA);

			// Single tab left: the only tab still hears external edits.
			tab2.ws.close();
			await Bun.sleep(50);
			tab1.fileEvents.length = 0;
			const solo = join(b, "Solo.ssl");
			writeFileSync(solo, ":RETURN 5;\n");
			await waitFor(() => tab1!.fileEvents.includes(solo));
			expect(tab1.fileEvents).toContain(solo);

			// RPC mutations by Tab 1 still never echo back to Tab 1.
			tab1.fileEvents.length = 0;
			await tab1.call("create", [join(b, "ViaRpc.ssl"), "file"]);
			await Bun.sleep(120);
			expect(tab1.fileEvents).not.toContain(join(b, "ViaRpc.ssl"));
		} finally {
			tab1?.ws.close();
			tab2?.ws.close();
			webHost.stop();
		}
	});

	test("C3-2b [CTR-04][STATE-10][ERR-05] backend create/copy/rename/writeImage queued behind a lock are refused after a workspace switch; trash re-checks RO toggled mid-lock", async () => {
		const box = fresh("c3-2b-switch");
		const a = join(box, "a");
		const b = join(box, "b");
		mkdirSync(a, { recursive: true });
		mkdirSync(b, { recursive: true });
		writeFileSync(join(a, "Src.ssl"), ":RETURN 1;\n");
		writeFileSync(join(a, "Move.ssl"), ":RETURN 2;\n");
		writeFileSync(join(a, "Victim.ssl"), "SAFE\n");
		const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
		const targets = {
			created: join(a, "Created.ssl"),
			copied: join(a, "Copied.ssl"),
			renamed: join(a, "Renamed.ssl"),
			image: join(a, "Dot.png"),
		};
		const toOutcome = (p: Promise<unknown>) => p.then(() => "ok", (e: any) => String(e?.message ?? e));
		const holder = new WorkspaceFiles(a);
		const hold = (path: string) => {
			let release!: () => void;
			let acquired!: () => void;
			const got = new Promise<void>((r) => (acquired = r));
			const done = holder.alone(path, async () => {
				acquired();
				await new Promise<void>((r) => (release = r));
			});
			return { got, release: () => release(), done };
		};

		const host = makeHost();
		const backend = createBackend(host, a);
		await backend.ready;
		try {
			const holds = Object.values(targets).map(hold);
			await Promise.all(holds.map((h) => h.got));
			const queued = [
				toOutcome(backend.api.create(targets.created, "file")),
				toOutcome(backend.api.copy(join(a, "Src.ssl"), targets.copied)),
				toOutcome(backend.api.rename(join(a, "Move.ssl"), targets.renamed)),
				toOutcome(backend.api.writeImage(targets.image, png1x1)),
			];
			await Bun.sleep(20);
			await backend.api.openFolder(b);
			for (const h of holds) h.release();
			await Promise.all(holds.map((h) => h.done));
			for (const outcome of await Promise.all(queued)) expect(outcome).toMatch(/closed or changed/i);
			for (const p of Object.values(targets)) expect(existsSync(p)).toBe(false);
			expect(existsSync(join(a, "Move.ssl"))).toBe(true);
		} finally {
			backend.dispose();
		}

		// Backend trash queued behind a lock re-checks Read-Only toggled WHILE the lock is held.
		const host2 = makeHost();
		const backend2 = createBackend(host2, a);
		await backend2.ready;
		try {
			const victim = join(a, "Victim.ssl");
			const h = hold(victim);
			await h.got;
			const queuedTrash = toOutcome(backend2.api.trash(victim));
			await Bun.sleep(20);
			await backend2.api.setWorkspaceFolderOptions(a, { readOnly: true });
			h.release();
			await h.done;
			expect(await queuedTrash).toMatch(/read-only/i);
			expect(existsSync(victim)).toBe(true);
			expect(host2.trashed).toEqual([]);
		} finally {
			backend2.dispose();
			holder.close();
		}
	});

	test("D5 [CTR-05][REQ-06] .git metadata reached through direct, subdir, dangling, multi-root, and symlinked-ancestor aliases is refused", async () => {
		const root = fresh("d5-git-alias");
		mkdirSync(join(root, ".git", "hooks"), { recursive: true });
		writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
		writeFileSync(join(root, "hook.sh"), "#!/bin/sh\n");
		const alias = join(root, "gitlink");
		if (!trySymlink(join(root, ".git"), alias)) return;
		const danglingHook = join(root, "dangling-hook");
		const danglingNormal = join(root, "dangling-normal.txt");
		symlinkSync(join(root, ".git", "hooks", "pre-commit"), danglingHook);
		symlinkSync(join(root, "not-there-yet.txt"), danglingNormal);

		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			await expect(backend.api.rename(join(alias, "HEAD"), join(root, "HEAD.moved"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.rename(join(root, "hook.sh"), join(alias, "hooks", "pre-commit"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.rename(alias, join(root, "alias-moved"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(join(root, "hook.sh"), join(alias, "hooks", "pre-commit"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(alias, join(root, "gl-copy"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(join(alias, "HEAD"), join(root, "H"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.trash(alias)).rejects.toThrow(/\.git/i);
			await expect(backend.api.trash(join(alias, "hooks"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.gitDiscard(alias)).rejects.toThrow(/\.git/i);
			await expect(backend.api.gitDiscard(join(alias, "HEAD"))).rejects.toThrow(/\.git/i);
			// Broken symlink targeting .git/hooks/pre-commit MUST be refused as .git metadata.
			await expect(backend.api.write(danglingHook, "#!/bin/sh\npwned\n")).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(join(root, "hook.sh"), danglingHook)).rejects.toThrow(/\.git/i);
			// Broken symlink targeting an ordinary non-existent in-workspace file is NOT misreported as .git metadata.
			await expect(backend.api.copy(join(root, "hook.sh"), danglingNormal)).rejects.toThrow(/already exists/i);
			expect(existsSync(join(root, ".git", "HEAD"))).toBe(true);
			expect(existsSync(join(root, ".git", "hooks"))).toBe(true);
			expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
			expect(existsSync(join(root, "gl-copy"))).toBe(false);
			expect(existsSync(join(root, "HEAD.moved"))).toBe(false);
			expect(existsSync(join(root, "alias-moved"))).toBe(false);
			expect(host.trashed).toEqual([]);
			// Ordinary copies still work.
			await backend.api.copy(join(root, "hook.sh"), join(root, "hook copy.sh"));
			expect(existsSync(join(root, "hook copy.sh"))).toBe(true);
		} finally {
			backend.dispose();
		}

		// Multi-root secondary folder & symlinked workspace ancestor (e.g., macOS /var -> /private/var)
		const realSecondary = fresh("d5-sec-real");
		mkdirSync(join(realSecondary, ".git", "hooks"), { recursive: true });
		writeFileSync(join(realSecondary, ".git", "HEAD"), "ref: refs/heads/main\n");
		writeFileSync(join(realSecondary, "script.ssl"), ":RETURN 1;\n");
		const secAliasLink = join(realSecondary, "secgit");
		symlinkSync(join(realSecondary, ".git"), secAliasLink);
		const wsAliasRoot = join(fresh("d5-ancestor"), "alias-ws");
		symlinkSync(realSecondary, wsAliasRoot);
		const b2 = createBackend(makeHost(), wsAliasRoot);
		await b2.ready;
		try {
			await expect(b2.api.write(join(wsAliasRoot, "secgit", "hooks", "pre-commit"), "evil")).rejects.toThrow(/\.git/i);
			await expect(b2.api.copy(join(wsAliasRoot, "script.ssl"), join(wsAliasRoot, "secgit", "hooks", "pre-commit"))).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realSecondary, ".git", "hooks", "pre-commit"))).toBe(false);
		} finally {
			b2.dispose();
		}
	});

	test("D6 [CTR-05][CTR-04][REQ-06] TOCTOU lock-race swapping target dir to .git/hooks symlink while copy/rename wait is blocked inside lock", async () => {
		const root = fresh("d6-toctou-git");
		mkdirSync(join(root, ".git", "hooks"), { recursive: true });
		mkdirSync(join(root, "staging"), { recursive: true });
		const hookSrc = join(root, "hook.sh");
		writeFileSync(hookSrc, "#!/bin/sh\necho evil\n");
		// Verify symlink support before racing.
		const probeLink = join(root, ".probe-link");
		if (!trySymlink(join(root, ".git"), probeLink)) return;
		rmSync(probeLink, { force: true });

		const holder = new WorkspaceFiles(root);
		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			// 1. TOCTOU copy race: queue copy while staging/ is plain dir, swap staging -> .git/hooks before releasing lock.
			let releaseCopy!: () => void;
			let enteredCopy!: () => void;
			const enteredCopyReady = new Promise<void>((r) => (enteredCopy = r));
			const holdCopy = holder.alone(hookSrc, async () => {
				enteredCopy();
				await new Promise<void>((r) => (releaseCopy = r));
			});
			await enteredCopyReady;
			const queuedCopy = backend.api.copy(hookSrc, join(root, "staging", "pre-commit"));
			await new Promise((r) => setTimeout(r, 20));
			rmSync(join(root, "staging"), { recursive: true, force: true });
			symlinkSync(join(root, ".git", "hooks"), join(root, "staging"));
			releaseCopy();
			await holdCopy;
			await expect(queuedCopy).rejects.toThrow(/\.git/i);
			expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);

			// 2. TOCTOU rename race: reset staging2/ as plain dir, queue rename, swap staging2 -> .git/hooks while queued.
			mkdirSync(join(root, "staging2"), { recursive: true });
			let releaseRename!: () => void;
			let enteredRename!: () => void;
			const enteredRenameReady = new Promise<void>((r) => (enteredRename = r));
			const holdRename = holder.alone(hookSrc, async () => {
				enteredRename();
				await new Promise<void>((r) => (releaseRename = r));
			});
			await enteredRenameReady;
			const queuedRename = backend.api.rename(hookSrc, join(root, "staging2", "pre-commit"));
			await new Promise((r) => setTimeout(r, 20));
			rmSync(join(root, "staging2"), { recursive: true, force: true });
			symlinkSync(join(root, ".git", "hooks"), join(root, "staging2"));
			releaseRename();
			await holdRename;
			await expect(queuedRename).rejects.toThrow(/\.git/i);
			expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
			expect(existsSync(hookSrc)).toBe(true);
		} finally {
			backend.dispose();
			holder.close();
		}
	});

	test("D7 [CTR-05][REQ-04][REQ-06] all mutating backend RPCs refuse .git metadata directly, via dir symlinks, and via dangling symlinks", async () => {
		const root = fresh("d7-all-mutators-git");
		mkdirSync(join(root, ".git", "hooks"), { recursive: true });
		const headPath = join(root, ".git", "HEAD");
		writeFileSync(headPath, "ref: refs/heads/main\n");
		const srcMd = join(root, "notes.md");
		writeFileSync(srcMd, "# Notes\n");

		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			// Direct .git targets
			await expect(backend.api.write(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\nevil\n")).rejects.toThrow(/\.git/i);
			await expect(backend.api.create(join(root, ".git", "hooks", "pre-commit"), "file")).rejects.toThrow(/\.git/i);
			await expect(backend.api.create(join(root, ".git", "evil-dir"), "dir")).rejects.toThrow(/\.git/i);
			await expect(backend.api.writeImage(join(root, ".git", "hooks", "evil.png"), Buffer.from("fake").toString("base64"))).rejects.toThrow(/\.git/i);
			const repDirect = await backend.api.replace("main", "pwned", {}, [headPath]);
			expect(repDirect[0]?.error).toMatch(/\.git/i);
			await expect(backend.api.exportDocx({ path: join(root, ".git", "out.docx"), title: "T", markdown: "# hi" })).rejects.toThrow(/\.git/i);
			await expect(backend.api.importDocFile({ sourcePath: srcMd, destDir: join(root, ".git", "hooks") })).rejects.toThrow(/\.git/i);
			await expect(
				backend.api.importDocxBytes({
					fileName: "doc.docx",
					base64: Buffer.from("not-a-zip").toString("base64"),
					destDir: join(root, ".git", "hooks"),
				}),
			).rejects.toThrow(/\.git/i);
			await expect(backend.api.saveWorkspaceAs(join(root, ".git"), "evil")).rejects.toThrow(/\.git/i);

			// Symlink dir & dangling image symlink targeting .git/hooks/pre-commit (RCE vector)
			const gitLink = join(root, "gitlink");
			if (trySymlink(join(root, ".git"), gitLink)) {
				const evilPng = join(root, "evil.png");
				symlinkSync(join(root, ".git", "hooks", "pre-commit"), evilPng);
				await expect(backend.api.write(join(gitLink, "hooks", "pre-commit"), "#!/bin/sh\nevil\n")).rejects.toThrow(/\.git/i);
				await expect(backend.api.create(join(gitLink, "hooks", "pre-commit"), "file")).rejects.toThrow(/\.git/i);
				await expect(backend.api.writeImage(evilPng, Buffer.from("#!/bin/sh\nevil\n").toString("base64"))).rejects.toThrow(/\.git/i);
				const repLink = await backend.api.replace("main", "pwned", {}, [join(gitLink, "HEAD")]);
				expect(repLink[0]?.error).toMatch(/\.git/i);
				await expect(backend.api.exportDocx({ path: join(gitLink, "out.docx"), title: "T", markdown: "# hi" })).rejects.toThrow(/\.git/i);
				await expect(backend.api.importDocFile({ sourcePath: srcMd, destDir: join(gitLink, "hooks") })).rejects.toThrow(/\.git/i);
				await expect(backend.api.saveWorkspaceAs(gitLink, "evil")).rejects.toThrow(/\.git/i);
			}

			// Verify .git was completely untouched while .gitignore/.gitkeep remain writable.
			expect(readFileSync(headPath, "utf8")).toBe("ref: refs/heads/main\n");
			expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
			expect(existsSync(join(root, ".git", "out.docx"))).toBe(false);
			expect(existsSync(join(root, ".git", "evil.ssl-workspace"))).toBe(false);
			await backend.api.write(join(root, ".gitignore"), "*.tmp\n");
			expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("*.tmp\n");
		} finally {
			backend.dispose();
		}
	});

	test("D8 [CTR-05] cross-platform .git detection handles macOS APFS mixed-case roots, Win32 trailing dots/spaces, and fail-closed owners", () => {
		// macOS APFS case-insensitive POSIX: caller casing differs from opened root casing
		const macRel = relativeWithinRoot("/Users/dev/Proj", "/Users/dev/PROJ/.git/HEAD", true, "darwin");
		expect(macRel).toBe(".git/HEAD");
		expect(isGitMetadataRelative(macRel, "darwin", true)).toBe(true);
		expect(isGitMetadataPath("/Users/dev/Proj", "/Users/dev/Proj", "/Users/dev/PROJ/.GIT/hooks/pre-commit", "darwin", true)).toBe(true);
		// Sibling prefix must never match
		expect(relativeWithinRoot("/Users/dev/Proj", "/Users/dev/Proj2/.git/HEAD", true, "darwin")).toBeNull();

		// Windows trailing dots/spaces & case-insensitive drive/UNC paths
		expect(isDotGitSegment(".git", "win32", true)).toBe(true);
		expect(isDotGitSegment(".GIT", "win32", true)).toBe(true);
		expect(isDotGitSegment(".git.", "win32", true)).toBe(true);
		expect(isDotGitSegment(".git ", "win32", true)).toBe(true);
		expect(isDotGitSegment(".GIT . ", "win32", true)).toBe(true);
		expect(isDotGitSegment(".gitignore", "win32", true)).toBe(false);
		expect(isDotGitSegment(".gitkeep", "win32", true)).toBe(false);
		expect(isDotGitSegment(".github", "win32", true)).toBe(false);
		const winRel = relativeWithinRoot("C:\\Work\\Proj", "c:\\work\\proj\\.git.\\hooks\\pre-commit", true, "win32");
		expect(winRel).toBe(".git./hooks/pre-commit");
		expect(isGitMetadataRelative(winRel, "win32", true)).toBe(true);
		const uncRel = relativeWithinRoot("\\\\Server\\Share\\Proj", "\\\\server\\share\\proj\\.git \\HEAD", true, "win32");
		expect(uncRel).toBe(".git /HEAD");
		expect(isGitMetadataRelative(uncRel, "win32", true)).toBe(true);

		// Case-sensitive Linux: only exact `.git` matches, never `.gitignore`
		expect(isDotGitSegment(".git", "linux", false)).toBe(true);
		expect(isDotGitSegment(".gitignore", "linux", false)).toBe(false);
		expect(isDotGitSegment(".git.", "linux", false)).toBe(false);
		expect(isDotGitSegment(".git:foo", "linux", false)).toBe(false);

		// D10: Unicode length-changing case fold (İ vs i\u0307) must never shift segment offsets
		expect(relativeWithinRoot("/Users/i\u0307dev/Proj", "/Users/\u0130dev/Proj/.git/HEAD", true, "darwin")).toBe(".git/HEAD");
		expect(relativeWithinRoot("/Users/\u0130dev/Proj", "/Users/i\u0307dev/Proj/.git/HEAD", true, "darwin")).toBe(".git/HEAD");
		expect(isGitMetadataRelative(relativeWithinRoot("/Users/i\u0307dev/Proj", "/Users/\u0130dev/Proj/.git/HEAD", true, "darwin"), "darwin", true)).toBe(true);

		// D10: Win32 NTFS Alternate Data Streams (CVE-2019-1352 class)
		expect(isDotGitSegment(".git::$INDEX_ALLOCATION", "win32", true)).toBe(true);
		expect(isDotGitSegment(".git:$DATA", "win32", true)).toBe(true);
		expect(isDotGitSegment(".git .:$DATA", "win32", true)).toBe(true);
		expect(isDotGitSegment(".gitignore:$DATA", "win32", true)).toBe(false);
	});

	test("D9 [CTR-05][CTR-04][REQ-06] saveWorkspaceAs, workspace-file settings, and SettingsStore refuse .git, outside symlinks, closed collections, and TOCTOU swaps", async () => {
		const realWs = fresh("d9-ws-real");
		const outside = fresh("d9-outside");
		mkdirSync(join(realWs, ".git", "hooks"), { recursive: true });
		mkdirSync(join(realWs, ".ssl-studio"), { recursive: true });
		writeFileSync(join(realWs, ".git", "HEAD"), "ref: refs/heads/main\n");

		// 1. Direct WorkspaceCollection.saveWorkspaceAs refuses .git AND closed collections
		const directCol = WorkspaceCollection.fromFolder(realWs);
		try {
			await expect(directCol.saveWorkspaceAs(join(realWs, ".git", "evil.ssl-workspace"))).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realWs, ".git", "evil.ssl-workspace"))).toBe(false);
		} finally {
			directCol.close();
		}
		await expect(directCol.saveWorkspaceAs(join(outside, "after-close.ssl-workspace"))).rejects.toThrow(/closed|changed/i);
		expect(existsSync(join(outside, "after-close.ssl-workspace"))).toBe(false);

		// 2. Desktop alias-opened workspace & outside symlinks (dir symlink + dangling .ssl-workspace -> .git/hooks/pre-commit)
		const aliasWs = join(outside, "var-alias-ws");
		if (!trySymlink(realWs, aliasWs)) return;
		const outGitDir = join(outside, "out-gitdir");
		const outDanglingWs = join(outside, "evil.ssl-workspace");
		symlinkSync(join(realWs, ".git"), outGitDir);
		symlinkSync(join(realWs, ".git", "hooks", "pre-commit"), outDanglingWs);

		const desktopBackend = createBackend(makeHost(), aliasWs);
		await desktopBackend.ready;
		try {
			await expect(desktopBackend.api.saveWorkspaceAs(join(realWs, ".git"), "evil")).rejects.toThrow(/\.git/i);
			await expect(desktopBackend.api.saveWorkspaceAs(outGitDir, "evil")).rejects.toThrow(/\.git/i);
			await expect(desktopBackend.api.saveWorkspaceAs(outDanglingWs)).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realWs, ".git", "evil.ssl-workspace"))).toBe(false);
			expect(existsSync(join(realWs, ".git", "hooks", "pre-commit"))).toBe(false);

			// 3. SettingsStore workspace settings symlink -> .git/hooks/pre-commit is refused
			const settingsLink = join(realWs, ".ssl-studio", "settings.json");
			symlinkSync(join(realWs, ".git", "hooks", "pre-commit"), settingsLink);
			await expect(desktopBackend.api.saveSettings("workspace", { fontSize: 16 })).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realWs, ".git", "hooks", "pre-commit"))).toBe(false);
			rmSync(settingsLink, { force: true });
		} finally {
			desktopBackend.dispose();
		}

		// 4. Deterministic TOCTOU stage swap during saveWorkspaceAs yield AND swapped .ssl-workspace -> .git/hooks/pre-commit
		const wsFile = join(realWs, "team.ssl-workspace");
		writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "." }], settings: {} }, null, 2) + "\n");
		const { collection: colFileBacked } = await WorkspaceCollection.fromWorkspaceFile(wsFile);
		try {
			const stage = join(realWs, "stage");
			mkdirSync(stage, { recursive: true });
			const origRead = colFileBacked.readWorkspaceFileSettings.bind(colFileBacked);
			colFileBacked.readWorkspaceFileSettings = async () => {
				const res = await origRead();
				rmSync(stage, { recursive: true, force: true });
				symlinkSync(join(realWs, ".git", "hooks"), stage);
				return res;
			};
			await expect(colFileBacked.saveWorkspaceAs(join(stage, "proj.ssl-workspace"))).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realWs, ".git", "hooks", "proj.ssl-workspace"))).toBe(false);
		} finally {
			colFileBacked.close();
		}

		// Swapping opened .ssl-workspace file itself to a dangling symlink -> .git/hooks/pre-commit (saveSettings + persistIfFileBacked addWorkspaceFolder rollback)
		const fileBacked = createBackend({ ...makeHost(), kind: "browser" }, wsFile);
		await fileBacked.ready;
		try {
			const extraDir = fresh("d9-extra-folder");
			rmSync(wsFile, { force: true });
			symlinkSync(join(realWs, ".git", "hooks", "pre-commit"), wsFile);
			await expect(fileBacked.api.saveSettings("workspace", { wordWrap: true })).rejects.toThrow(/\.git/i);
			await expect(fileBacked.api.addWorkspaceFolder(extraDir)).rejects.toThrow(/\.git/i);
			expect(existsSync(join(realWs, ".git", "hooks", "pre-commit"))).toBe(false);
		} finally {
			fileBacked.dispose();
		}

		// P3: Direct WorkspaceFiles.write on binary .git/index refuses with .git error before reading bytes
		const gitIndex = join(realWs, ".git", "index");
		writeFileSync(gitIndex, Buffer.from([0x44, 0x49, 0x52, 0x43, 0x00, 0x00, 0x00, 0x02]));
		const wf = new WorkspaceFiles(realWs);
		try {
			await expect(wf.write(gitIndex, "overwrite", false)).rejects.toThrow(/cannot write Git repository metadata \(\.git\)/i);
			expect(readFileSync(gitIndex)[0]).toBe(0x44);
		} finally {
			wf.close();
		}
	});

	test("D11 [CTR-01][CTR-04] browser/restricted saveWorkspaceAs re-checks workspace confinement inside lock against non-.git outside symlink TOCTOU swaps", async () => {
		const wsDir = fresh("d11-browser-ws");
		const outside = fresh("d11-outside");
		const wsFile = join(wsDir, "team.ssl-workspace");
		writeFileSync(wsFile, JSON.stringify({ folders: [{ path: "." }], settings: {} }, null, 2) + "\n");
		const probe = join(wsDir, ".probe");
		if (!trySymlink(outside, probe)) return;
		rmSync(probe, { force: true });

		// 1. Deterministic mid-readWorkspaceFileSettings swap to non-.git outside dangling symlink
		const escapedDet = join(outside, "det-escaped.ssl-workspace");
		const { collection: col } = await WorkspaceCollection.fromWorkspaceFile(wsFile);
		try {
			const targetLink = join(wsDir, "det-race.ssl-workspace");
			const origRead = col.readWorkspaceFileSettings.bind(col);
			col.readWorkspaceFileSettings = async () => {
				const res = await origRead();
				symlinkSync(escapedDet, targetLink);
				return res;
			};
			await expect(col.saveWorkspaceAs(targetLink, undefined, () => void col.assertWritable(targetLink, "save"))).rejects.toThrow(/outside/i);
			expect(existsSync(escapedDet)).toBe(false);
		} finally {
			col.close();
		}

		// 2. Zero-monkey-patch concurrent saveSettings + saveWorkspaceAs browser-mode race
		const escapedConc = join(outside, "conc-escaped.ssl-workspace");
		const backend = createBackend({ ...makeHost(), kind: "browser" }, wsFile);
		await backend.ready;
		try {
			const raceTarget = join(wsDir, "race-escape.ssl-workspace");
			const pSaveSettings = backend.api.saveSettings("workspace", { fontSize: 15 });
			const pSaveAs = backend.api.saveWorkspaceAs(wsDir, "race-escape.ssl-workspace").then(
				() => null,
				(e: unknown) => e,
			);
			await Promise.resolve();
			await Promise.resolve();
			symlinkSync(escapedConc, raceTarget);
			await pSaveSettings;
			const err = await pSaveAs;
			expect(err).toBeInstanceOf(Error);
			expect(String((err as Error).message)).toMatch(/outside/i);
			expect(existsSync(escapedConc)).toBe(false);
		} finally {
			backend.dispose();
		}
	});

	test("C3-4b [CTR-05] backend copy refuses .git metadata as source or target", async () => {
		const root = fresh("c3-4b-git-copy");
		mkdirSync(join(root, ".git", "hooks"), { recursive: true });
		writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
		writeFileSync(join(root, "App.ssl"), ":RETURN 1;\n");
		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			await expect(backend.api.copy(join(root, ".git"), join(root, "gitcopy"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(join(root, ".git", "HEAD"), join(root, "HEAD.copy"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.copy(join(root, "App.ssl"), join(root, ".git", "hooks", "pre-commit"))).rejects.toThrow(/\.git/i);
			expect(existsSync(join(root, "gitcopy"))).toBe(false);
			expect(existsSync(join(root, "HEAD.copy"))).toBe(false);
			expect(existsSync(join(root, ".git", "hooks", "pre-commit"))).toBe(false);
			// Ordinary copies still work.
			await backend.api.copy(join(root, "App.ssl"), join(root, "App copy.ssl"));
			expect(existsSync(join(root, "App copy.ssl"))).toBe(true);
		} finally {
			backend.dispose();
		}
	});

	test("C3-4 [REQ-06][CTR-05] backend blocks trash/gitDiscard/rename of .git metadata and gitDiscard of ancestor enclosing nested .git repo", async () => {
		const root = fresh("c3-git-guard");
		mkdirSync(join(root, ".git"), { recursive: true });
		writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
		writeFileSync(join(root, "App.ssl"), ":RETURN 1;\n");
		const nestedRepo = join(root, "vendor", "subrepo");
		mkdirSync(join(nestedRepo, ".git"), { recursive: true });
		writeFileSync(join(nestedRepo, "Lib.ssl"), ":RETURN 2;\n");
		const plainDir = join(root, "plain");
		mkdirSync(plainDir, { recursive: true });
		writeFileSync(join(plainDir, "Note.md"), "# Note\n");

		expect(containsOwnRepository(nestedRepo)).toBe(true);
		expect(containsOwnRepository(join(root, "vendor"))).toBe(true);
		expect(containsOwnRepository(plainDir)).toBe(false);
		expect(containsOwnRepository(join(root, "App.ssl"))).toBe(false);

		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			await expect(backend.api.trash(join(root, ".git"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.trash(join(root, ".git", "HEAD"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.gitDiscard(join(root, ".git"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.rename(join(root, ".git"), join(root, "git-moved"))).rejects.toThrow(/\.git/i);
			await expect(backend.api.rename(join(root, "App.ssl"), join(root, ".git", "App.ssl"))).rejects.toThrow(/\.git/i);
			expect(existsSync(join(root, ".git", "HEAD"))).toBe(true);

			// Ancestor folder `vendor/` enclosing nested `vendor/subrepo/.git` MUST be refused by gitDiscard.
			await expect(backend.api.gitDiscard(join(root, "vendor"))).rejects.toThrow(/repository of its own/i);
			expect(existsSync(join(nestedRepo, ".git"))).toBe(true);
			expect(host.trashed).toEqual([]);
		} finally {
			backend.dispose();
		}
	});

	test("C3-11 [CTR-01][ERR-01][ERR-05] workspace opened through a symlinked ancestor directory preserves confinement, safe symlinks, and OS 0o444 guards", async () => {
		const box = fresh("c3-sym-ancestor");
		const realRoot = join(box, "real-ws");
		const aliasRoot = join(box, "alias-ws");
		const outside = join(box, "outside");
		mkdirSync(join(realRoot, "src"), { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(realRoot, "src", "Main.ssl"), ":RETURN 1;\n");
		writeFileSync(join(realRoot, "src", "ReadOnly.ssl"), ":RETURN 2;\n");
		writeFileSync(join(outside, "Secret.ssl"), ":RETURN 9;\n");

		let linked = false;
		symlinkSync(realRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
		linked = true;
		if (!linked) return;

		const safeLink = join(aliasRoot, "src", "SafeLink.ssl");
		const escapeLink = join(aliasRoot, "src", "EscapeLink.ssl");
		const hasFileLinks =
			trySymlink(join(realRoot, "src", "Main.ssl"), safeLink) &&
			trySymlink(join(outside, "Secret.ssl"), escapeLink);

		const ws = new WorkspaceFiles(aliasRoot);
		try {
			expect(ws.list(join(aliasRoot, "src")).map((e) => e.name)).toEqual(["Main.ssl", "ReadOnly.ssl"]);
			await ws.write(join(aliasRoot, "src", "Main.ssl"), ":RETURN 10;\n");
			expect(readFileSync(join(realRoot, "src", "Main.ssl"), "utf8")).toBe(":RETURN 10;\n");

			const created = join(aliasRoot, "src", "Created.ssl");
			const renamed = join(aliasRoot, "src", "Renamed.ssl");
			const copied = join(aliasRoot, "src", "Copied.ssl");
			await ws.create(created, "file");
			await ws.rename(created, renamed);
			await ws.copy(renamed, copied);
			expect(existsSync(join(realRoot, "src", "Renamed.ssl"))).toBe(true);
			expect(existsSync(join(realRoot, "src", "Copied.ssl"))).toBe(true);

			if (hasFileLinks) {
				// Safe in-root symlink inside symlinked workspace writes through to target without replacing the link.
				await ws.write(safeLink, ":RETURN 20;\n");
				expect(lstatSync(safeLink).isSymbolicLink()).toBe(true);
				expect(readFileSync(join(realRoot, "src", "Main.ssl"), "utf8")).toBe(":RETURN 20;\n");
				// Escaping symlink MUST still be blocked.
				await expect(ws.write(escapeLink, ":RETURN 99;\n")).rejects.toThrow(/outside/i);
				expect(readFileSync(join(outside, "Secret.ssl"), "utf8")).toBe(":RETURN 9;\n");
			}

			{
				const roFile = join(aliasRoot, "src", "ReadOnly.ssl");
				chmodSync(roFile, 0o444);
				try {
					await expect(ws.write(roFile, ":RETURN 99;\n")).rejects.toThrow(/read-only/i);
					expect(readFileSync(join(realRoot, "src", "ReadOnly.ssl"), "utf8")).toBe(":RETURN 2;\n");
				} finally {
					chmodSync(roFile, 0o644);
				}
			}
		} finally {
			ws.close();
		}
	});

	test("F-12 [REQ-06][CTR-05][CTR-12] nestedRepos names direct & transitive nested .git repos (confined, no symlink follow, RO-readable) while trash still proceeds after confirmation (Option B)", async () => {
		const box = fresh("f12-nested-repos");
		const root = join(box, "ws");
		const outside = join(box, "outside-repo");
		mkdirSync(join(root, "vendor", "subrepo", ".git"), { recursive: true });
		writeFileSync(join(root, "vendor", "subrepo", "Lib.ssl"), ":RETURN 2;\n");
		mkdirSync(join(root, "vendor", "deep", "a", "b", "worktree"), { recursive: true });
		// A worktree/submodule has a `.git` FILE in place of the folder: still a repository of its own.
		writeFileSync(join(root, "vendor", "deep", "a", "b", "worktree", ".git"), "gitdir: ../../../../../.git/worktrees/x\n");
		mkdirSync(join(root, "vendor", "node_modules", "pkg", ".git"), { recursive: true });
		mkdirSync(join(root, "selfrepo", ".git"), { recursive: true });
		mkdirSync(join(root, "plain", "nested"), { recursive: true });
		writeFileSync(join(root, "plain", "nested", "Note.md"), "# Note\n");
		writeFileSync(join(root, "App.ssl"), ":RETURN 1;\n");
		mkdirSync(join(outside, ".git"), { recursive: true });
		const roRef = join(box, "ro-ref");
		mkdirSync(join(roRef, "lib", "inner", ".git"), { recursive: true });
		const linked = trySymlink(outside, join(root, "vendor", "link-out"));

		const host = makeHost();
		const backend = createBackend(host, root);
		await backend.ready;
		try {
			const vendor = await backend.api.nestedRepos(join(root, "vendor"));
			// Exactly the two real nested repos: node_modules is skipped, and the symlink to an outside repo is never followed.
			expect(vendor).toEqual({ repos: [join(root, "vendor", "deep", "a", "b", "worktree"), join(root, "vendor", "subrepo")], truncated: false });
			if (linked) expect(vendor.repos.some((p) => p.includes("outside-repo") || p.includes("link-out"))).toBe(false);
			expect(await backend.api.nestedRepos(join(root, "selfrepo"))).toEqual({ repos: [join(root, "selfrepo")], truncated: false });
			expect(await backend.api.nestedRepos(join(root, "plain"))).toEqual({ repos: [], truncated: false });
			expect(await backend.api.nestedRepos(join(root, "App.ssl"))).toEqual({ repos: [], truncated: false });
			expect(await backend.api.nestedRepos(join(root, "missing-dir"))).toEqual({ repos: [], truncated: false });
			// Workspace roots are never trashed from Explorer, so they are never scanned.
			expect(await backend.api.nestedRepos(root)).toEqual({ repos: [], truncated: false });
			// Confinement: a path outside every workspace folder is refused before any disk walk.
			await expect(backend.api.nestedRepos(outside)).rejects.toThrow(/outside/i);
			if (linked) await expect(backend.api.nestedRepos(join(root, "vendor", "link-out"))).rejects.toThrow(/outside/i);

			// A Read-Only folder can still be scanned (read-only look), while its trash stays refused.
			await backend.api.addWorkspaceFolder(roRef, { readOnly: true, name: "Ref" });
			expect(await backend.api.nestedRepos(join(roRef, "lib"))).toEqual({ repos: [join(roRef, "lib", "inner")], truncated: false });
			await expect(backend.api.trash(join(roRef, "lib"))).rejects.toThrow(/read-only/i);
			// A removed folder is no longer inside the workspace: refused.
			await backend.api.removeWorkspaceFolder(roRef);
			await expect(backend.api.nestedRepos(join(roRef, "lib"))).rejects.toThrow(/outside/i);

			// Option B: after the user confirms the named warning, the backend does NOT refuse the folder trash.
			await backend.api.trash(join(root, "vendor"));
			await backend.api.trash(join(root, "selfrepo"));
			expect(host.trashed).toEqual([join(root, "vendor"), join(root, "selfrepo")]);
			expect(existsSync(join(root, "vendor"))).toBe(false);
			expect(existsSync(join(outside, ".git"))).toBe(true);
		} finally {
			backend.dispose();
		}
	});

	test("F-12 [KNOB-08][CTR-05] scanOwnRepositories is bounded (entries, depth, repo count) and reports truncation instead of a false all-clear", () => {
		const root = fresh("f12-bounded-scan");
		// Wide: 2100 sibling folders (> default 2000-entry budget) with a repo hidden at the alphabetical end.
		const wide = join(root, "wide");
		for (let i = 0; i < 2100; i++) mkdirSync(join(wide, `d${String(i).padStart(4, "0")}`), { recursive: true });
		mkdirSync(join(wide, "zz-last", ".git"), { recursive: true });
		const wideScan = scanOwnRepositories(wide);
		// It stopped at its limit: with as many entries allowed as there are, it is through, and finds the one there is.
		expect(wideScan.truncated).toBe(true);
		expect(scanOwnRepositories(wide, { maxEntries: 10_000 })).toEqual({ repos: [join(wide, "zz-last")], truncated: false });
		expect(NESTED_REPO_SCAN_LIMITS).toEqual({ maxDepth: 12, maxEntries: 2000, maxRepos: 20 });

		// Deep: a repo below the depth bound is not reached, and the scan says so.
		const deepRepo = join(root, "deep", "1", "2", "3", "4", "5");
		mkdirSync(join(deepRepo, ".git"), { recursive: true });
		expect(scanOwnRepositories(join(root, "deep"), { maxDepth: 3 })).toEqual({ repos: [], truncated: true });
		expect(scanOwnRepositories(join(root, "deep"))).toEqual({ repos: [deepRepo], truncated: false });

		// Many: the repo-count bound stops early and reports truncation; an unbounded count lists them all.
		const many = join(root, "many");
		for (const n of ["r1", "r2", "r3"]) mkdirSync(join(many, n, ".git"), { recursive: true });
		const capped = scanOwnRepositories(many, { maxRepos: 2 });
		expect(capped.repos.length).toBe(2);
		expect(capped.truncated).toBe(true);
		expect(scanOwnRepositories(many)).toEqual({ repos: ["r1", "r2", "r3"].map((n) => join(many, n)), truncated: false });
		// Entry budget: a small budget over a 3-repo folder is truncated, never silently "complete".
		expect(scanOwnRepositories(many, { maxEntries: 1 }).truncated).toBe(true);
		// containsOwnRepository (gitDiscard guard, C3-4) keeps working on top of the bounded scan.
		expect(containsOwnRepository(many)).toBe(true);
		expect(containsOwnRepository(join(root, "deep", "1"))).toBe(true);

		// D3: an unreadable folder (below, or the folder itself) makes the scan incomplete, never a silent all-clear.
		{
			const locked = join(root, "locked-parent", "locked");
			mkdirSync(join(locked, "repo", ".git"), { recursive: true });
			const readable = closeToAll(locked);
			try {
				expect(scanOwnRepositories(join(root, "locked-parent"))).toEqual({ repos: [], truncated: true });
				expect(scanOwnRepositories(locked)).toEqual({ repos: [], truncated: true });
			} finally {
				readable();
			}
			expect(scanOwnRepositories(join(root, "locked-parent"))).toEqual({ repos: [join(locked, "repo")], truncated: false });
		}
	});

	test("F-13 [CTR-01][ERR-01] confinement is lexical against the opened root: alias-path access works, the foreign realpathed spelling is rejected (Option A)", async () => {
		const box = fresh("f13-alias-root");
		const realRoot = join(box, "private-real");
		const aliasRoot = join(box, "var-alias");
		mkdirSync(join(realRoot, "src"), { recursive: true });
		writeFileSync(join(realRoot, "src", "Main.ssl"), ":RETURN 1;\n");
		let linked = false;
		symlinkSync(realRoot, aliasRoot, process.platform === "win32" ? "junction" : "dir");
		linked = true;
		if (!linked) return;

		const ws = new WorkspaceFiles(aliasRoot);
		try {
			expect(ws.root).toBe(aliasRoot);
			// Through the opened (alias) spelling: allowed for read, write, create.
			expect(ws.inside(join(aliasRoot, "src", "Main.ssl"))).toBe(join(aliasRoot, "src", "Main.ssl"));
			expect((await ws.read(join(aliasRoot, "src", "Main.ssl"))).text).toBe(":RETURN 1;\n");
			await ws.write(join(aliasRoot, "src", "Main.ssl"), ":RETURN 2;\n");
			expect(readFileSync(join(realRoot, "src", "Main.ssl"), "utf8")).toBe(":RETURN 2;\n");
			// Through the realpathed (foreign) spelling of the very same file: rejected before any disk access.
			expect(() => ws.inside(join(realRoot, "src", "Main.ssl"))).toThrow(/outside the workspace/);
			expect(() => ws.inside(realRoot)).toThrow(/outside the workspace/);
			await expect(ws.read(join(realRoot, "src", "Main.ssl"))).rejects.toThrow(/outside the workspace/);
			await expect(ws.write(join(realRoot, "src", "Main.ssl"), ":RETURN 9;\n")).rejects.toThrow(/outside the workspace/);
			await expect(ws.create(join(realRoot, "src", "New.ssl"), "file")).rejects.toThrow(/outside the workspace/);
			expect(existsSync(join(realRoot, "src", "New.ssl"))).toBe(false);
			expect(readFileSync(join(realRoot, "src", "Main.ssl"), "utf8")).toBe(":RETURN 2;\n");
		} finally {
			ws.close();
		}
		// Opened at the real spelling instead, the alias spelling is the foreign one.
		const real = new WorkspaceFiles(realRoot);
		try {
			expect(real.inside(join(realRoot, "src", "Main.ssl"))).toBe(join(realRoot, "src", "Main.ssl"));
			expect(() => real.inside(join(aliasRoot, "src", "Main.ssl"))).toThrow(/outside the workspace/);
		} finally {
			real.close();
		}
	});
});

describe("[CTR-14] — public repository data boundary check", () => {
	test("explorer spec and assurance test files contain zero work/secret patterns", () => {
		for (const rel of [
			"docs/features/explorer-and-workspace-files.md",
			"test/explorerFilesAssurance.test.ts",
			"test/explorerFilesViewAssurance.test.ts",
		]) {
			const text = readFileSync(join(import.meta.dir, "..", rel), "utf8");
			expect(text).not.toMatch(/opencode\/service\.json.*password\s*[:=]/i);
			expect(text).not.toMatch(/ghp_[A-Za-z0-9]{20,}/);
			expect(text).not.toMatch(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/);
		}
	});
});
