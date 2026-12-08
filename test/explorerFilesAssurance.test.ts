// Deterministic backend & shared assurance tests for Explorer & Workspace Files
// (docs/features/explorer-and-workspace-files.md).
// Covers: B1, B5, B11, Q5, plus black-box contract coverage for REQ-01, REQ-04..06,
// REQ-16..20, KNOB-08..09, CTR-01..10, CTR-12, CTR-14, STATE-10, ERR-01, ERR-03..09,
// ERR-10..12, and a seeded filesystem state-machine oracle test.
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
import { resolveDirs, workspaceDir } from "../src/bun/paths";
import { Serial } from "../src/bun/serial";
import { explorerSelectArgument, fileUriForDbus, openFileCommand, revealFileCommand } from "../src/bun/system";
import { startWebHost } from "../src/bun/web";
import {
	assertPathInsideRoot,
	foldsCase,
	foldVolume,
	isPathInsideRoot,
	READ_MAX_BYTES,
	resolveRealPath,
	shouldIgnoreWatchEvent,
	WorkspaceFiles,
} from "../src/bun/workspace";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import { createFileFilter, fileChosen, folderPattern, globMatcher, literalPattern, patternsOf } from "../src/shared/fileGlob";
import { encodingName, eolName, imageType, lineEnds, looksBinary as sharedLooksBinary, sizeText, SNIFF_BYTES, utf16Kind } from "../src/shared/fileKind";
import { baseName, dirName, isAllowedContextPath, isInside, joinPath, plainFileError, relativePath, relativeTo, resolvePath, UNLISTED } from "../src/shared/paths";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-studio-exp-assure-"));
afterAll(() => rmSync(rootTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const fresh = (name: string) => {
	const dir = join(rootTmp, name);
	mkdirSync(dir, { recursive: true });
	return dir;
};

const posix = process.platform !== "win32";
const isRootUser = posix && process.getuid?.() === 0;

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
	try {
		symlinkSync(target, linkPath);
		return true;
	} catch {
		return false;
	}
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
			if (posix && !isRootUser) {
				const badSrc = join(rootA, "partial-src");
				mkdirSync(badSrc, { recursive: true });
				writeFileSync(join(badSrc, "A_First.ssl"), ":RETURN 1;\n");
				const unreadable = join(badSrc, "Z_Locked.ssl");
				writeFileSync(unreadable, ":RETURN 2;\n");
				chmodSync(unreadable, 0o000);
				const badDst = join(rootB, "partial-dst");
				try {
					await expect(col.rename(badSrc, badDst)).rejects.toThrow();
					expect(existsSync(badDst)).toBe(false);
					expect(existsSync(badSrc)).toBe(true);
				} finally {
					chmodSync(unreadable, 0o644);
				}

				// 3. D6 (P0): If cpSync succeeds completely and post-copy rmSync(src) fails mid-delete,
				// dst MUST be preserved intact (never deleted by the catch block — prevents permanent data loss!).
				const rmFailSrc = join(rootA, "rm-fail-src");
				const lockedSub = join(rmFailSrc, "locked-sub");
				mkdirSync(lockedSub, { recursive: true });
				writeFileSync(join(rmFailSrc, "A_Important.ssl"), ":RETURN 'keep-me';\n");
				writeFileSync(join(lockedSub, "B_Locked.ssl"), ":RETURN 'locked';\n");
				chmodSync(lockedSub, 0o555);
				const rmFailDst = join(rootB, "rm-fail-dst");
				try {
					await expect(col.rename(rmFailSrc, rmFailDst)).rejects.toThrow();
					// A_Important.ssl must survive in dst with exact contents (never wiped when rmSync(src) throws EACCES!)
					expect(existsSync(join(rmFailDst, "A_Important.ssl"))).toBe(true);
					expect(readFileSync(join(rmFailDst, "A_Important.ssl"), "utf8")).toBe(":RETURN 'keep-me';\n");
					expect(readFileSync(join(rmFailDst, "locked-sub", "B_Locked.ssl"), "utf8")).toBe(":RETURN 'locked';\n");
				} finally {
					chmodSync(lockedSub, 0o755);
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
				chmodSync(cpLocked, 0o000);
				const cpDst = join(rootB, "cp-partial-dst");
				try {
					await expect(col.copy(cpSrc, cpDst)).rejects.toThrow();
					expect(existsSync(cpDst)).toBe(false);
					expect(existsSync(cpSrc)).toBe(true);
				} finally {
					chmodSync(cpLocked, 0o644);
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
				const deadline = Date.now() + 1200;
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

	test("shouldIgnoreWatchEvent allows .git rename while ignoring nested .git, UNLISTED, and *.ssl-studio-tmp", () => {
		expect(shouldIgnoreWatchEvent("rename", ".git")).toBe(false);
		expect(shouldIgnoreWatchEvent("change", ".git")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", ".git/HEAD")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", ".git\\index")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", "node_modules/pkg.js")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", "sub\\node_modules\\a.js")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", ".ssl-studio/settings.json")).toBe(true);
		expect(shouldIgnoreWatchEvent("rename", ".123.abcdef012345.ssl-studio-tmp")).toBe(true);
		expect(shouldIgnoreWatchEvent("change", "src/Visible.ssl")).toBe(false);
	});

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
			const deadline = Date.now() + 800;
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
		if (posix && process.platform === "linux") {
			expect(foldsCase(wsDir)).toBe(false);
		}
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

		if (posix) {
			chmodSync(target, 0o750);
			await ws.write(target, ":RETURN 2;\n");
			expect(statSync(target).mode & 0o777).toBe(0o750);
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
		try {
			linkSync(target, hard);
			hardOk = true;
		} catch {}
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
		if (posix && !isRootUser) {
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
			chmodSync(roDir, 0o555);
			try {
				const err = await ws.write(inRoDir, ":RETURN 2;\n").catch((e) => String(e?.message ?? e));
				expect(err).toContain("Keep.ssl");
				expect(err).toContain("rodir");
				expect(err).not.toContain(".ssl-studio-tmp");
			} finally {
				chmodSync(roDir, 0o755);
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

		// Pathological repeated wildcards execute fast without exponential backtracking
		const t0 = performance.now();
		const evil = globMatcher("****/**/**/**/**/**/a*b*c.ssl");
		expect(evil("x/y/z/".repeat(25) + "nope.txt")).toBe(false);
		expect(evil("x/y/a1b2c.ssl")).toBe(true);
		expect(performance.now() - t0).toBeLessThan(150);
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
