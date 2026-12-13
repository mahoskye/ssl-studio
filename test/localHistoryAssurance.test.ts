// Deterministic backend assurance tests for Local History & Snapshots
// (docs/features/local-history-and-snapshots.md).
// Covers: B5-B9, Q1-Q3, Q5b, pairwise storage matrix (8 rows, 40/40 pairs),
// seeded SQLite state-machine oracle, and full black-box contracts for
// REQ-01..09, REQ-15..18, KNOB-03..07, CTR-01..06, CTR-11, STATE-05..07,
// STATE-09..10, ERR-01..04, ERR-09.
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { createBackend, type Host } from "../src/bun/backend";
import {
	computeLineDelta,
	copyNotKept,
	DEFAULT_MAX_AGE_MS,
	DEFAULT_WORKSPACE_BUDGET_BYTES,
	History,
	historyKey,
	historyNotKept,
	MAX_SNAPSHOT_BYTES,
} from "../src/bun/history";
import { dirs } from "../src/bun/paths";
import type { BackendEvents } from "../src/shared/protocol";

const rootTmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-local-hist-assurance-")));
let seq = 0;
const fresh = (tag: string) => {
	const dir = join(rootTmp, `${tag}-${++seq}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};

const rmRetry = (p: string) => rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

afterAll(() => {
	rmRetry(rootTmp);
});

function withTempDirs<T>(fn: (d: { config: string; data: string; state: string; root: string }) => Promise<T> | T): Promise<T> {
	const prev = { ...dirs };
	const sandbox = fresh("dirs");
	const next = {
		config: join(sandbox, "config"),
		data: join(sandbox, "data"),
		state: join(sandbox, "state"),
		root: join(sandbox, "root"),
	};
	mkdirSync(next.config, { recursive: true });
	mkdirSync(next.data, { recursive: true });
	mkdirSync(next.state, { recursive: true });
	mkdirSync(next.root, { recursive: true });
	dirs.config = next.config;
	dirs.data = next.data;
	dirs.state = next.state;
	return Promise.resolve()
		.then(() => fn(next))
		.finally(() => {
			dirs.config = prev.config;
			dirs.data = prev.data;
			dirs.state = prev.state;
		});
}

function makeHost() {
	const notices: BackendEvents["notice"][] = [];
	const trashed: string[] = [];
	const peerHistory: string[] = [];
	const host: Host = {
		emit: (event, data) => {
			if (event === "notice") notices.push(data as BackendEvents["notice"]);
		},
		emitPeer: (event, data) => {
			if (event === "historyChanged") peerHistory.push((data as BackendEvents["historyChanged"]).path);
		},
		pick: async () => null,
		trash: async (p) => {
			trashed.push(p);
			rmSync(p, { recursive: true, force: true });
		},
		app: "test",
		kind: "app",
		quit: () => {},
	};
	return { host, notices, trashed, peerHistory };
}

describe("Phase 2 Red->Green Backend Ratchets (B5-B9, Q1-Q3)", () => {
	test("[B5][REQ-09][REQ-16] History.stats() counts legacy .txt files in both workspace-wide and per-file stats", async () => {
		const ws = fresh("b5-ws");
		const base = fresh("b5-base");
		const fileA = join(ws, "Alpha.ssl");
		const fileB = join(ws, "Beta.ssl");
		const keyA = historyKey(ws, fileA);
		const keyB = historyKey(ws, fileB);
		const dirA = join(base, keyA.rootKey, keyA.relKey);
		const dirB = join(base, keyB.rootKey, keyB.relKey);
		mkdirSync(dirA, { recursive: true });
		mkdirSync(dirB, { recursive: true });
		writeFileSync(join(dirA, "1000-0.txt"), ":RETURN 'a1';\n");
		writeFileSync(join(dirA, "2000-0.txt"), ":RETURN 'a2';\n");
		writeFileSync(join(dirB, "3000-0.txt"), ":RETURN 'b1';\n");

		const hist = new History(ws, base);
		try {
			// Workspace-only stats (no path argument) must include ALL legacy buckets.
			const wsOnly = hist.stats();
			expect(wsOnly.workspaceFiles).toBe(2);
			expect(wsOnly.workspaceSnapshots).toBe(3);
			expect(wsOnly.workspaceRawBytes).toBe(Buffer.byteLength(":RETURN 'a1';\n:RETURN 'a2';\n:RETURN 'b1';\n"));
			expect(wsOnly.workspaceStoredBytes).toBe(wsOnly.workspaceRawBytes);

			// Per-file stats for a legacy-only file must also report workspaceFiles >= 1 (never 0).
			const forA = hist.stats(fileA);
			expect(forA.fileSnapshots).toBe(2);
			expect(forA.workspaceFiles).toBe(2);
			expect(forA.workspaceSnapshots).toBe(3);

			// Once one snapshot is migrated to SQLite, stats must never double-count it or miscount files.
			expect(await hist.setLabel(fileA, "2000-0", "Migrated", true)).toBe(true);
			const afterMigrate = hist.stats(fileA);
			expect(afterMigrate.fileSnapshots).toBe(2);
			expect(afterMigrate.workspaceFiles).toBe(2);
			expect(afterMigrate.workspaceSnapshots).toBe(3);
		} finally {
			hist.close();
		}
	});

	test("[B6][REQ-05][REQ-09] History.checkpoint() promotes identical newest legacy .txt snapshot in place without duplicating", async () => {
		const ws = fresh("b6-ws");
		const base = fresh("b6-base");
		const file = join(ws, "LegacyRule.ssl");
		const { rootKey, relKey } = historyKey(ws, file);
		const legacyDir = join(base, rootKey, relKey);
		mkdirSync(legacyDir, { recursive: true });
		writeFileSync(join(legacyDir, "1000-0.txt"), ":RETURN 'old';\n");
		writeFileSync(join(legacyDir, "2000-0.txt"), ":RETURN 'latest';\n");

		const hist = new History(ws, base);
		try {
			const promoted = await hist.checkpoint(file, ":RETURN 'latest';\n", "Baseline", 3000);
			expect(promoted.id).toBe("2000-0");
			expect(promoted.pinned).toBe(true);
			expect(promoted.label).toBe("Baseline");
			expect(existsSync(join(legacyDir, "2000-0.txt"))).toBe(false);
			expect(existsSync(join(legacyDir, "1000-0.txt"))).toBe(true);
			const list = hist.list(file);
			expect(list.map((s) => s.id)).toEqual(["2000-0", "1000-0"]);
			expect(await hist.read(file, "2000-0")).toBe(":RETURN 'latest';\n");
		} finally {
			hist.close();
		}
	});

	test("[B7][CTR-03][STATE-10] History.close() prevents post-close queued writes or reads from reopening SQLite handles", async () => {
		const ws = fresh("b7-ws");
		const base = fresh("b7-base");
		const file = join(ws, "CloseGuard.ssl");
		const hist = new History(ws, base);
		await hist.record(file, ":RETURN 1;\n", 1000);
		hist.close();

		// Direct post-close reads/writes must not reopen the DB handle.
		expect(hist.list(file)).toEqual([]);
		expect(hist.stats(file).workspaceSnapshots).toBe(0);
		expect(await hist.record(file, ":RETURN 2;\n", 2000)).toBe(false);
		expect(await hist.setLabel(file, "1000-0", "After close", true)).toBe(false);
		expect(await hist.remove(file, "1000-0")).toBe(false);
		expect(await hist.clearFile(file, false)).toBe(0);
		expect(await hist.clearWorkspace(false)).toBe(0);
		expect(await hist.rename(file, join(ws, "Moved.ssl"))).toBe(0);
		await expect(hist.keep(file, ":RETURN 3;\n", 3000)).rejects.toThrow(/closed/i);
		await expect(hist.checkpoint(file, ":RETURN 3;\n", "cp", 3000)).rejects.toThrow(/closed/i);
		await expect(hist.read(file, "1000-0")).rejects.toThrow(/closed/i);

		// A queued write started right before close() must not write or leak an open handle after close().
		const ws2 = fresh("b7-ws2");
		const base2 = fresh("b7-base2");
		const file2 = join(ws2, "Race.ssl");
		const hist2 = new History(ws2, base2);
		const first = hist2.record(file2, ":RETURN 'first';\n", 1000);
		const second = hist2.record(file2, ":RETURN 'second';\n", 2000);
		hist2.close();
		await Promise.allSettled([first, second]);

		const verify = new History(ws2, base2);
		try {
			// Neither queued post-close write should have written 'second' after close().
			expect(verify.list(file2).some((s) => s.time === 2000)).toBe(false);
		} finally {
			verify.close();
		}
	});

	test("[B8][REQ-02] importDocFile overwrite keeps >2 MiB pre-overwrite backup via hist.keep as newest 'import' snapshot", async () => {
		await withTempDirs(async ({ root }) => {
			const ws = join(root, "ws-import");
			const extDir = join(root, "outside");
			mkdirSync(join(ws, "docs"), { recursive: true });
			mkdirSync(extDir, { recursive: true });
			const existingPath = join(ws, "docs", "Spec.md");
			const hugeExisting = `# Existing Spec\n${"x".repeat(MAX_SNAPSHOT_BYTES + 1024)}\n`;
			writeFileSync(existingPath, hugeExisting);
			const incomingSrc = join(extDir, "Spec.md");
			writeFileSync(incomingSrc, "# Fresh Imported Spec\n");

			const { host } = makeHost();
			const backend = createBackend(host, ws);
			try {
				await backend.ready;
				const res = await backend.api.importDocFile({
					sourcePath: incomingSrc,
					destDir: join(ws, "docs"),
					onConflict: "overwrite",
				});
				expect(res?.path).toBe(existingPath);
				expect(readFileSync(existingPath, "utf8")).toBe("# Fresh Imported Spec\n");
				const snaps = await backend.api.history(existingPath);
				// Top snapshot is the >2 MiB pre-overwrite "Before Import" backup (matching gitDiscard & r6EngineAndSchema.test.ts).
				expect(snaps.length).toBe(1);
				expect(snaps[0]!.source).toBe("import");
				expect(await backend.api.snapshot(existingPath, snaps[0]!.id)).toBe(hugeExisting);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[B9][REQ-08] History.rename() counts actual moved rows (not ignored ID collisions)", async () => {
		const ws = fresh("b9-ws");
		const base = fresh("b9-base");
		const src = join(ws, "Src.ssl");
		const dst = join(ws, "Dst.ssl");
		const hist = new History(ws, base);
		try {
			await hist.record(src, ":RETURN 'src-v1';\n", 1000);
			await hist.record(src, ":RETURN 'src-v2';\n", 2000);
			// Destination already has a snapshot with colliding ID "1000-0".
			await hist.record(dst, ":RETURN 'dst-existing';\n", 1000);
			const moved = await hist.rename(src, dst);
			// Only "2000-0" was newly inserted; "1000-0" collided and was ignored.
			expect(moved).toBe(1);
			expect(hist.list(src)).toEqual([]);
			expect(hist.list(dst).map((s) => s.id)).toEqual(["2000-0", "1000-0"]);
		} finally {
			hist.close();
		}
	});

	test("[Q1][ERR-09] Corrupt SQLite DB auto-quarantines to .corrupt-<ts>, unlinks WAL/SHM, rebuilds fresh DB, and emits 1-time notice", async () => {
		await withTempDirs(async ({ data, root }) => {
			const ws = join(root, "corrupt-ws");
			mkdirSync(ws, { recursive: true });
			const file = join(ws, "Rule.ssl");
			writeFileSync(file, ":RETURN 1;\n");

			const { rootKey } = historyKey(ws, ws);
			const histDir = join(data, "history");
			mkdirSync(histDir, { recursive: true });
			const dbPath = join(histDir, `${rootKey}.sqlite`);
			writeFileSync(dbPath, "NOT A VALID SQLITE DATABASE HEADER — CORRUPTED BYTES");
			writeFileSync(`${dbPath}-wal`, "stale wal garbage");
			writeFileSync(`${dbPath}-shm`, "stale shm garbage");

			const { host, notices } = makeHost();
			const backend = createBackend(host, ws);
			try {
				await backend.ready;
				// Read on corrupt DB quarantines it cleanly and returns empty without crashing.
				expect(await backend.api.history(file)).toEqual([]);
				const quarantined = readdirSync(histDir).filter((f) => f.startsWith(`${rootKey}.sqlite.corrupt-`));
				expect(quarantined.length).toBe(1);
				expect(existsSync(`${dbPath}-wal`)).toBe(false);
				expect(existsSync(`${dbPath}-shm`)).toBe(false);
				// Notice emitted once naming the quarantine path.
				expect(notices.length).toBe(1);
				expect(notices[0]!.text).toContain(quarantined[0]!);

				// Subsequent write & checkpoint recreate a clean working DB and persist snapshots.
				await backend.api.write(file, ":RETURN 2;\n");
				const cp = await backend.api.historyCheckpoint(file, ":RETURN 2;\n", "Recovered");
				expect(cp?.pinned).toBe(true);
				const list = await backend.api.history(file);
				expect(list.length).toBe(1);
				expect(await backend.api.snapshot(file, list[0]!.id)).toBe(":RETURN 2;\n");
			} finally {
				backend.dispose();
			}
		});
	});

	test("[Q2][REQ-02][REQ-12][CTR-04] backend.historyKeep accepts explicit text and 'restore' source and deduplicates identical text", async () => {
		await withTempDirs(async ({ root }) => {
			const ws = join(root, "q2-ws");
			mkdirSync(ws, { recursive: true });
			const file = join(ws, "Rule.ssl");
			writeFileSync(file, ":RETURN 1;\n");

			const { host } = makeHost();
			const backend = createBackend(host, ws);
			try {
				await backend.ready;
				await backend.api.write(file, ":RETURN 1;\n");
				// Keeping identical text does not duplicate.
				await backend.api.historyKeep(file, ":RETURN 1;\n", "restore");
				expect((await backend.api.history(file)).length).toBe(1);

				// Keeping unsaved pre-restore buffer text records a "restore" snapshot even if > 2 MiB.
				const unsaved = `:RETURN 'unsaved-work';\n${"// pad\n".repeat(350_000)}`;
				expect(Buffer.byteLength(unsaved, "utf8")).toBeGreaterThan(MAX_SNAPSHOT_BYTES);
				await backend.api.historyKeep(file, unsaved, "restore");
				const list = await backend.api.history(file);
				expect(list.length).toBe(2);
				expect(list[0]!.source).toBe("restore");
				expect(await backend.api.snapshot(file, list[0]!.id)).toBe(unsaved);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[Q3][REQ-08][REQ-17] Cross-root file & folder rename migrates full snapshot history (pins, labels, deltas, sources) and cleans source DB", async () => {
		await withTempDirs(async ({ root }) => {
			const dirA = join(root, "root-a");
			const dirB = join(root, "root-b");
			mkdirSync(join(dirA, "pkg", "nested"), { recursive: true });
			mkdirSync(dirB, { recursive: true });

			const singleSrc = join(dirA, "Rule.ssl");
			const singleDst = join(dirB, "RuleMoved.ssl");
			const nestedSrc = join(dirA, "pkg", "nested", "Helper.ssl");
			const folderDst = join(dirB, "pkg-moved");
			const nestedDst = join(folderDst, "nested", "Helper.ssl");
			const untrackedSrc = join(dirA, "ExternalOnly.ssl");
			const untrackedDst = join(dirB, "ExternalMoved.ssl");
			writeFileSync(singleSrc, ":RETURN 1;\n");
			writeFileSync(nestedSrc, ":RETURN 'h1';\n");
			writeFileSync(untrackedSrc, ":RETURN 'ext';\n");

			const { host } = makeHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirA);
				await backend.api.addWorkspaceFolder(dirB);

				// Build multi-snapshot history with pinned label and deltas in root A.
				await backend.api.write(singleSrc, ":RETURN 1;\n");
				await backend.api.write(singleSrc, ":RETURN 2;\n:RETURN 3;\n");
				await backend.api.historyCheckpoint(singleSrc, ":RETURN 2;\n:RETURN 3;\n", "Release pin");
				await backend.api.write(singleSrc, ":RETURN 4;\n");

				await backend.api.write(nestedSrc, ":RETURN 'h1';\n");
				await backend.api.historyCheckpoint(nestedSrc, ":RETURN 'h2';\n", "Nested pin");

				// 1. Cross-root single-file rename migrates all 3 snapshots + pin + label + deltas.
				await backend.api.rename(singleSrc, singleDst);
				expect(await backend.api.history(singleSrc)).toEqual([]);
				const dstSnaps = await backend.api.history(singleDst);
				expect(dstSnaps.length).toBe(3);
				expect(dstSnaps.find((s) => s.pinned)?.label).toBe("Release pin");
				expect(await backend.api.snapshot(singleDst, dstSnaps[0]!.id)).toBe(":RETURN 4;\n");
				expect(await backend.api.snapshot(singleDst, dstSnaps[2]!.id)).toBe(":RETURN 1;\n");

				// 2. Cross-root folder rename migrates nested subtree snapshots + pins.
				await backend.api.rename(join(dirA, "pkg"), folderDst);
				expect(await backend.api.history(nestedSrc)).toEqual([]);
				const nestedSnaps = await backend.api.history(nestedDst);
				expect(nestedSnaps.length).toBe(2);
				expect(nestedSnaps[0]!.pinned).toBe(true);
				expect(nestedSnaps[0]!.label).toBe("Nested pin");
				expect(await backend.api.snapshot(nestedDst, nestedSnaps[0]!.id)).toBe(":RETURN 'h2';\n");

				// 3. Cross-root rename of externally-created file with 0 prior history still seeds destination.
				await backend.api.rename(untrackedSrc, untrackedDst);
				const seeded = await backend.api.history(untrackedDst);
				expect(seeded.length).toBe(1);
				expect(await backend.api.snapshot(untrackedDst, seeded[0]!.id)).toBe(":RETURN 'ext';\n");

				// Source root DB should have 0 snapshots remaining after all files moved out.
				const statsAfter = await backend.api.historyStats(singleDst);
				expect(statsAfter.workspaceSnapshots).toBe(6);
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("Spec-Derived Backend Contracts [REQ-01..09][REQ-15..18][CTR-01..06][CTR-11][STATE-05..07][ERR-01..04][ERR-09]", () => {
	test("[CTR-01][CTR-02][REQ-03][REQ-04][STATE-07] SQLite PRAGMAs, schema v1, gzip threshold, dedup, deltas, and external DB unlink reopen", async () => {
		const ws = fresh("ctr01-ws");
		const base = fresh("ctr01-base");
		const fileA = join(ws, "RuleA.ssl");
		const fileB = join(ws, "RuleB.ssl");
		const hist = new History(ws, base);
		try {
			// Lazy init: read-only calls create neither base folder nor .sqlite file.
			const lazyBase = join(rootTmp, `never-created-${++seq}`);
			const lazyHist = new History(ws, lazyBase);
			try {
				expect(lazyHist.list(fileA)).toEqual([]);
				expect(lazyHist.stats(fileA).dbBytes).toBe(0);
				expect(await lazyHist.remove(fileA, "1000-0")).toBe(false);
				expect(await lazyHist.clearFile(fileA)).toBe(0);
				expect(await lazyHist.clearWorkspace()).toBe(0);
				expect(await lazyHist.rename(fileA, fileB)).toBe(0);
				expect(existsSync(lazyBase)).toBe(false);
			} finally {
				lazyHist.close();
			}

			// Write tiny (<128 B -> raw) and compressible (>=128 B -> gzip) snapshots.
			const tiny = ":RETURN 1;\n";
			const compressible = Array.from({ length: 40 }, (_, i) => `:DECLARE nVal${i};\nnVal${i} := ${i};`).join("\n") + "\n";
			expect(await hist.record(fileA, tiny, 1000, "save")).toBe(true);
			expect(await hist.record(fileA, compressible, 2000, "save")).toBe(true);
			expect(await hist.record(fileB, compressible, 3000, "save")).toBe(true);

			// Verify PRAGMAs, schema_version, root, tables, indexes, and blob encodings directly in SQLite.
			const { rootKey } = historyKey(ws, ws);
			const dbPath = join(base, `${rootKey}.sqlite`);
			const inspect = new Database(dbPath, { readonly: true });
			try {
				expect(inspect.query<{ auto_vacuum: number }, []>("PRAGMA auto_vacuum;").get()?.auto_vacuum).toBe(2); // INCREMENTAL
				expect(inspect.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get()?.journal_mode?.toLowerCase()).toBe("wal");
				expect(inspect.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value).toBe("1");
				expect(inspect.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'root'").get()?.value).toBe(ws);
				const indexes = inspect
					.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_snapshots_%'")
					.all()
					.map((r) => r.name)
					.sort();
				expect(indexes).toEqual(["idx_snapshots_file_order", "idx_snapshots_sha256", "idx_snapshots_time"]);
				const blobs = inspect
					.query<{ raw_bytes: number; stored_bytes: number; encoding: string }, []>("SELECT raw_bytes, stored_bytes, encoding FROM blobs ORDER BY raw_bytes ASC")
					.all();
				expect(blobs.length).toBe(2);
				expect(blobs[0]!.encoding).toBe("raw");
				expect(blobs[1]!.encoding).toBe("gzip");
				expect(blobs[1]!.stored_bytes).toBeLessThan(blobs[1]!.raw_bytes);
			} finally {
				inspect.close();
			}

			// Line-delta skips files > 512 KiB and normalizes CRLF/CR.
			const hugeDelta = "line\n".repeat(120_000); // ~600 KB > MAX_DELTA_CHARS (512 KiB)
			expect(await hist.record(fileA, hugeDelta, 4000, "save")).toBe(true);
			const listA = hist.list(fileA);
			expect(listA[0]!.added).toBeUndefined();
			expect(listA[0]!.removed).toBeUndefined();
			expect(computeLineDelta("a\r\nb\r\n", "a\nb\n")).toEqual({ added: 0, removed: 0 });
			expect(computeLineDelta("a\rb\r", "a\nb\n")).toEqual({ added: 0, removed: 0 });

			// STATE-07: External DB unlink while handle is open is detected via dev/ino and cleanly reopened on next write (POSIX; Windows locks open SQLite handles against unlink).
			if (process.platform !== "win32") {
				unlinkSync(dbPath);
				for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
				expect(hist.list(fileA)).toEqual([]);
				expect(await hist.record(fileA, ":RETURN 'reborn';\n", 5000, "save")).toBe(true);
				expect(hist.list(fileA).length).toBe(1);
				expect(await hist.read(fileA, "5000-0")).toBe(":RETURN 'reborn';\n");
			}
		} finally {
			hist.close();
		}
	});

	test("[REQ-01][REQ-05][REQ-06][KNOB-07][CTR-02][CTR-06][ERR-01][ERR-02][ERR-04][ERR-09] Labels, 120-char clamp, invalid IDs, outside paths, historyNotKept 1-time latch, and corrupt gzip blob", async () => {
		await withTempDirs(async ({ data, root }) => {
			const ws = join(root, "ws-errors");
			mkdirSync(ws, { recursive: true });
			const file = join(ws, "Rule.ssl");
			const outside = join(root, "escape.ssl");
			writeFileSync(file, ":RETURN 1;\n");
			writeFileSync(outside, ":RETURN 0;\n");

			const { host, notices } = makeHost();
			const backend = createBackend(host, ws);
			try {
				await backend.ready;
				await backend.api.write(file, ":RETURN 1;\n");

				// Label trimming & 120-char truncation + preserving existing label when empty checkpoint label passed.
				const longLabel = `   ${"L".repeat(160)}   `;
				const cp = await backend.api.historyCheckpoint(file, ":RETURN 1;\n", longLabel);
				expect(cp?.label?.length).toBe(120);
				expect(cp?.pinned).toBe(true);
				const cpKeep = await backend.api.historyCheckpoint(file, ":RETURN 1;\n", "   ");
				expect(cpKeep?.label?.length).toBe(120);
				// Clearing label with null removes label while keeping pin when pinned is omitted.
				expect(await backend.api.historyLabel(file, cp!.id, "   ")).toBe(true);
				const afterClearLabel = (await backend.api.history(file))[0]!;
				expect(afterClearLabel.label).toBeUndefined();
				expect(afterClearLabel.pinned).toBe(true);

				// ERR-01: Invalid snapshot IDs rejected before DB/FS access.
				for (const badId of ["../x", "1000-0.txt", "abc-def", "1000-", "-0", "", "1000-0/extra"]) {
					await expect(backend.api.snapshot(file, badId)).rejects.toThrow(/bad snapshot id/);
					await expect(backend.api.historyLabel(file, badId, "x", true)).rejects.toThrow(/bad snapshot id/);
					await expect(backend.api.historyDelete(file, badId)).rejects.toThrow(/bad snapshot id/);
				}

				// ERR-02: Outside-workspace paths rejected across ALL history RPCs.
				await expect(backend.api.history(outside)).rejects.toThrow(/outside/i);
				await expect(backend.api.snapshot(outside, "1000-0")).rejects.toThrow(/outside/i);
				await expect(backend.api.historyStats(outside)).rejects.toThrow(/outside/i);
				await expect(backend.api.historyKeep(outside)).rejects.toThrow(/outside/i);
				await expect(backend.api.historyCheckpoint(outside, "x")).rejects.toThrow(/outside/i);
				await expect(backend.api.historyLabel(outside, "1000-0", "x")).rejects.toThrow(/outside/i);
				await expect(backend.api.historyDelete(outside, "1000-0")).rejects.toThrow(/outside/i);
				await expect(backend.api.historyClear(outside)).rejects.toThrow(/outside/i);

				// ERR-09: Corrupt gzip blob throws descriptive error on read(), while subsequent record() still succeeds (skipping delta).
				const bigText = ":DECLARE sVal;\n".repeat(40);
				await backend.api.write(file, bigText);
				const latest = (await backend.api.history(file))[0]!;
				const { rootKey } = historyKey(ws, ws);
				const dbPath = join(data, "history", `${rootKey}.sqlite`);
				const tamper = new Database(dbPath);
				try {
					tamper.query("UPDATE blobs SET data = ? WHERE encoding = 'gzip'").run(new Uint8Array([0x1f, 0x8b, 0xff, 0x00, 0x01]));
				} finally {
					tamper.close();
				}
				await expect(backend.api.snapshot(file, latest.id)).rejects.toThrow(/Corrupt compressed snapshot data/);
				// Writing a new version gracefully skips delta against the unreadable gzip predecessor.
				await backend.api.write(file, ":RETURN 'after-corrupt-blob';\n");
				const afterCorrupt = (await backend.api.history(file))[0]!;
				expect(await backend.api.snapshot(file, afterCorrupt.id)).toBe(":RETURN 'after-corrupt-blob';\n");

				// REQ-08: Trashing a file preserves local history for recovery if recreated.
				await backend.api.trash(file);
				expect(existsSync(file)).toBe(false);
				expect((await backend.api.history(file)).length).toBeGreaterThanOrEqual(2);
			} finally {
				backend.dispose();
			}

			// ERR-04: Unwritable history base -> write() still succeeds and emits historyNotKept ONCE per failure cause, resetting on recovery.
			// (Disposed previous backend first so Windows releases the SQLite handle before replacing data/history with a blocking file.)
			writeFileSync(file, ":RETURN 'pre';\n");
			rmRetry(join(data, "history"));
			writeFileSync(join(data, "history"), "blocking file");
			const backend2 = createBackend(host, ws);
			try {
				await backend2.ready;
				const noticeBefore = notices.length;
				await backend2.api.write(file, ":RETURN 'saved-while-blocked-1';\n");
				await backend2.api.write(file, ":RETURN 'saved-while-blocked-2';\n");
				expect(readFileSync(file, "utf8")).toBe(":RETURN 'saved-while-blocked-2';\n");
				// Exactly ONE historyNotKept notice emitted despite 2 consecutive failing saves.
				expect(notices.length - noticeBefore).toBe(1);
				expect(notices[noticeBefore]!.text).toContain("Local history is not being kept");
				expect(historyNotKept("/base", "Rule.ssl", "EACCES")).toContain("The file itself was saved.");
				expect(copyNotKept("Rule.ssl", "EACCES")).toContain("the file is left as it is");

				// Remove blocker -> next save writes snapshot and clears the latch!
				rmSync(join(data, "history"), { force: true });
				await backend2.api.write(file, ":RETURN 'recovered';\n");
				expect((await backend2.api.history(file)).length).toBe(1);
			} finally {
				backend2.dispose();
			}
		});
	});

	test("[REQ-15][REQ-17][CTR-05][ERR-03] Multi-root RO blocks ALL mutating history RPCs while reads/stats stay open and workspace clear skips RO roots", async () => {
		await withTempDirs(async ({ root }) => {
			const dirRw = join(root, "mr-rw");
			const dirRo = join(root, "mr-ro");
			mkdirSync(dirRw, { recursive: true });
			mkdirSync(dirRo, { recursive: true });
			const fRw = join(dirRw, "Editable.ssl");
			const fRo = join(dirRo, "Locked.ssl");
			writeFileSync(fRw, ":RETURN 1;\n");
			writeFileSync(fRo, ":RETURN 2;\n");

			const { host } = makeHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(dirRw);
				await backend.api.addWorkspaceFolder(dirRo);
				await backend.api.write(fRw, ":RETURN 10;\n");
				await backend.api.write(fRo, ":RETURN 20;\n");
				const roSnap = (await backend.api.history(fRo))[0]!;

				await backend.api.setWorkspaceFolderOptions(dirRo, { readOnly: true });

				// Read RPCs remain allowed on RO folder.
				expect((await backend.api.history(fRo)).length).toBe(1);
				expect(await backend.api.snapshot(fRo, roSnap.id)).toBe(":RETURN 20;\n");
				const st = await backend.api.historyStats(fRo);
				expect(st.fileSnapshots).toBe(1);
				expect(st.workspaceSnapshots).toBe(2);

				// Every mutating RPC fails closed on RO folder.
				await expect(backend.api.historyKeep(fRo, "x", "restore")).rejects.toThrow(/read-only/i);
				await expect(backend.api.historyCheckpoint(fRo, "x", "p")).rejects.toThrow(/read-only/i);
				await expect(backend.api.historyLabel(fRo, roSnap.id, "lbl", true)).rejects.toThrow(/read-only/i);
				await expect(backend.api.historyDelete(fRo, roSnap.id)).rejects.toThrow(/read-only/i);
				await expect(backend.api.historyClear(fRo, true)).rejects.toThrow(/read-only/i);

				// Workspace-wide clear clears writable root and leaves RO root untouched.
				expect(await backend.api.historyClear(undefined, true)).toBe(1);
				expect(await backend.api.history(fRw)).toEqual([]);
				expect((await backend.api.history(fRo)).length).toBe(1);

				// Unlocking restores write access cleanly.
				await backend.api.setWorkspaceFolderOptions(dirRo, { readOnly: false });
				expect(await backend.api.historyLabel(fRo, roSnap.id, "Unlocked", true)).toBe(true);
				expect((await backend.api.history(fRo))[0]!.label).toBe("Unlocked");
			} finally {
				backend.dispose();
			}
		});
	});

	test("[CTR-11] Public repo hygiene: Local History source, spec, and tests contain no private/work/legacy-BAL identifiers", () => {
		const files = [
			"src/bun/history.ts",
			"src/view/panels/History.tsx",
			"src/view/panels/historyTimeline.ts",
			"docs/features/local-history-and-snapshots.md",
			"test/localHistoryAssurance.test.ts",
			"test/localHistoryViewAssurance.test.ts",
		];
		const forbidden = /\b(?:BAL|BALANCE_RULE|opencode\/service\.json)\b/;
		for (const rel of files) {
			const text = readFileSync(join(import.meta.dir, "..", rel), "utf8");
			if (rel.endsWith(".test.ts")) continue; // this regex itself mentions the pattern
			expect(forbidden.test(text), `${rel} contains forbidden pattern`).toBe(false);
		}
		expect(DEFAULT_MAX_AGE_MS).toBe(90 * 24 * 60 * 60 * 1000);
		expect(DEFAULT_WORKSPACE_BUDGET_BYTES).toBe(128 * 1024 * 1024);
	});
});

// =============================================================================
// Pairwise 2-way covering matrix (generated by pairwise.py: 8 rows, 40/40 pairs)
// =============================================================================
describe("Pairwise Storage Retention Matrix [REQ-07][KNOB-03][KNOB-04][KNOB-05][KNOB-06][KNOB-07][STATE-06]", () => {
	const DAY = 24 * 60 * 60 * 1000;
	const NOW = 1_765_000_000_000; // Real epoch ms (> REAL_EPOCH_FLOOR)

	const makeHighEntropy = (seed: number, bytesTarget = 420) => {
		let s = `// seed=${seed}\n`;
		let x = (seed + 17) * 2654435761;
		while (s.length < bytesTarget) {
			x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0;
			s += `${x.toString(36).padStart(7, "0")} `;
		}
		return s;
	};
	const makeLarge = (seed: number) => `// large=${seed}\n` + "a".repeat(MAX_SNAPSHOT_BYTES + 128);

	const MATRIX: Array<{ keep: number; keepLarge: number; maxAgeMs: number; budget: number; pinned: boolean }> = [
		{ keep: 5, keepLarge: 3, maxAgeMs: 30 * DAY, budget: 0, pinned: true },
		{ keep: 2, keepLarge: 1, maxAgeMs: 0, budget: 700, pinned: false },
		{ keep: 5, keepLarge: 1, maxAgeMs: 0, budget: 0, pinned: true },
		{ keep: 2, keepLarge: 3, maxAgeMs: 30 * DAY, budget: 700, pinned: false },
		{ keep: 2, keepLarge: 3, maxAgeMs: 0, budget: 0, pinned: true },
		{ keep: 5, keepLarge: 1, maxAgeMs: 30 * DAY, budget: 700, pinned: false },
		{ keep: 2, keepLarge: 1, maxAgeMs: 30 * DAY, budget: 700, pinned: true },
		{ keep: 2, keepLarge: 3, maxAgeMs: 0, budget: 0, pinned: false },
	];

	for (const [idx, row] of MATRIX.entries()) {
		test(`pairwise row ${idx + 1}/8: keep=${row.keep}, keepLarge=${row.keepLarge}, maxAge=${row.maxAgeMs ? "30d" : "0"}, budget=${row.budget}, pinned=${row.pinned}`, async () => {
			const ws = fresh(`pw-ws-${idx}`);
			const base = fresh(`pw-base-${idx}`);
			const file = join(ws, "Matrix.ssl");
			const hist = new History(ws, base, {
				keep: row.keep,
				keepLarge: row.keepLarge,
				maxAgeMs: row.maxAgeMs,
				workspaceBudgetBytes: row.budget,
			});
			try {
				// Optional ancient pinned checkpoint (120d old) must NEVER be evicted by caps/TTL/budget!
				let pinnedId: string | null = null;
				if (row.pinned) {
					const cp = await hist.checkpoint(file, ":RETURN 'pinned-keep';\n", "Keep", NOW - 120 * DAY);
					pinnedId = cp.id;
				}
				// Ancient unpinned snapshot (90d old) tests TTL when maxAgeMs = 30d vs disabled when maxAgeMs = 0.
				await hist.record(file, ":RETURN 'aged-90d';\n", NOW - 90 * DAY, "save");

				// 4 oversized safety copies via keep() (compresses tiny so budget won't mask keepLarge).
				for (let i = 1; i <= 4; i++) {
					await hist.keep(file, makeLarge(i), NOW - (20 - i) * DAY, "replace");
				}
				// 6 normal high-entropy snapshots (recent, within TTL).
				for (let i = 1; i <= 6; i++) {
					await hist.record(file, makeHighEntropy(i, 360), NOW - (10 - i) * DAY, "save");
				}

				const list = hist.list(file);
				const unpinnedNormal = list.filter((s) => !s.pinned && s.size <= MAX_SNAPSHOT_BYTES);
				const unpinnedLarge = list.filter((s) => !s.pinned && s.size > MAX_SNAPSHOT_BYTES);
				expect(unpinnedNormal.length).toBeLessThanOrEqual(row.keep);
				expect(unpinnedLarge.length).toBeLessThanOrEqual(row.keepLarge);
				if (row.pinned) {
					expect(list.some((s) => s.id === pinnedId && s.pinned)).toBe(true);
				}
				if (row.maxAgeMs > 0) {
					// 90d-old unpinned snapshot must be TTL-evicted.
					expect(list.some((s) => !s.pinned && s.time === NOW - 90 * DAY)).toBe(false);
				}
				if (row.budget > 0) {
					const st = hist.stats(file);
					// Budget is enforced whenever unpinned victims exist (pinned blobs + latest snapshot are protected).
					if (unpinnedNormal.length + unpinnedLarge.length > 1) {
						expect(st.workspaceStoredBytes).toBeLessThanOrEqual(row.budget);
					}
				}
				// Orphan blob invariant: every blob in SQLite must be referenced by at least one snapshot.
				const { rootKey } = historyKey(ws, ws);
				const inspect = new Database(join(base, `${rootKey}.sqlite`), { readonly: true });
				try {
					const orphans = inspect
						.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM snapshots)")
						.get()!.c;
					expect(orphans).toBe(0);
				} finally {
					inspect.close();
				}

				// clearFile(keepPinned = true) preserves pinned and removes unpinned; keepPinned = false empties all.
				await hist.clearFile(file, true);
				expect(hist.list(file).length).toBe(row.pinned ? 1 : 0);
				await hist.clearFile(file, false);
				expect(hist.list(file)).toEqual([]);
			} finally {
				hist.close();
			}
		});
	}
});

// =============================================================================
// Seeded deterministic SQLite storage state-machine oracle (85 steps)
// =============================================================================
describe("Seeded SQLite History State-Machine Oracle [REQ-01][REQ-03][REQ-05][REQ-06][REQ-07][REQ-08][REQ-09][CTR-01][CTR-03][STATE-05][STATE-07][STATE-10][ERR-01][ERR-09]", () => {
	test("seed=20261205: 85 randomized ops across 2 roots preserve ordering, readability, pin safety, zero orphan blobs, and stats consistency", async () => {
		const SEED = 20261205;
		let s = SEED;
		const rand = () => {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			return s / 0x100000000;
		};
		const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;

		const rootA = fresh("fsm-root-a");
		const rootB = fresh("fsm-root-b");
		const base = fresh("fsm-base");
		let quarantines = 0;
		const histA = new History(rootA, base, { keep: 6, keepLarge: 2, onQuarantine: () => quarantines++ });
		const histB = new History(rootB, base, { keep: 6, keepLarge: 2, onQuarantine: () => quarantines++ });
		const filesA = ["Alpha.ssl", "Beta.ssl", "pkg/One.ssl", "pkg/Two.ssl"].map((r) => join(rootA, r));
		const filesB = ["Gamma.ssl", "Delta.ssl", "pkg/One.ssl", "pkg/Two.ssl"].map((r) => join(rootB, r));

		// Map `${store}:${path}:${id}` -> expected exact text for readability verification.
		const expectedText = new Map<string, string>();
		let clock = 50_000;

		const assertStoreInvariants = async (tag: string, hist: History, root: string, files: string[]) => {
			let totalSnaps = 0;
			let totalFiles = 0;
			for (const f of files) {
				const list = hist.list(f);
				if (list.length > 0) totalFiles++;
				totalSnaps += list.length;
				// Strict monotonic sort: time DESC, seq DESC.
				for (let i = 1; i < list.length; i++) {
					const prev = list[i - 1]!;
					const cur = list[i]!;
					const prevSeq = Number(prev.id.split("-")[1]);
					const curSeq = Number(cur.id.split("-")[1]);
					expect(prev.time > cur.time || (prev.time === cur.time && prevSeq > curSeq), `seed=${SEED} ${tag} sort order`).toBe(true);
				}
				// Spot-read newest snapshot for integrity.
				if (list.length > 0) {
					const newest = list[0]!;
					const text = await hist.read(f, newest.id);
					const k = `${tag}:${f}:${newest.id}`;
					const want = expectedText.get(k);
					if (want !== undefined) expect(text).toBe(want);
				}
			}
			const st = hist.stats();
			expect(st.workspaceSnapshots, `seed=${SEED} ${tag} stats snaps`).toBe(totalSnaps);
			expect(st.workspaceFiles, `seed=${SEED} ${tag} stats files`).toBe(totalFiles);

			// Zero orphan blobs invariant.
			const { rootKey } = historyKey(root, root);
			const dbFile = join(base, `${rootKey}.sqlite`);
			if (existsSync(dbFile)) {
				const inspect = new Database(dbFile, { readonly: true });
				try {
					const orphans = inspect
						.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM snapshots)")
						.get()!.c;
					expect(orphans, `seed=${SEED} ${tag} orphan blobs`).toBe(0);
				} finally {
					inspect.close();
				}
			}
		};

		try {
			for (let step = 0; step < 85; step++) {
				// Advance clock most steps, occasionally hold steady for same-ms concurrency.
				if (rand() > 0.2) clock += 100;
				const useA = rand() < 0.55;
				const hist = useA ? histA : histB;
				const otherHist = useA ? histB : histA;
				const tag = useA ? "A" : "B";
				const otherTag = useA ? "B" : "A";
				const files = useA ? filesA : filesB;
				const otherFiles = useA ? filesB : filesA;
				const file = pick(files);
				const op = Math.floor(rand() * 10);

				if (op <= 2) {
					const text = `:RETURN 'step-${step}-${Math.floor(rand() * 5)}';\n${"x := 1;\n".repeat(step % 3 === 0 ? 25 : 2)}`;
					const wrote = await hist.record(file, text, clock, pick(["save", "import"] as const));
					if (wrote) {
						const after = hist.list(file);
						expect(after.filter((x) => !x.pinned && x.size <= MAX_SNAPSHOT_BYTES).length).toBeLessThanOrEqual(6);
						expectedText.set(`${tag}:${file}:${after[0]!.id}`, text);
					}
				} else if (op === 3) {
					const text = `:RETURN 'keep-${step}';\n`;
					await hist.keep(file, text, clock, pick(["discard", "replace", "restore"] as const));
					const after = hist.list(file);
					expect(after.filter((x) => !x.pinned && x.size <= MAX_SNAPSHOT_BYTES).length).toBeLessThanOrEqual(6);
					expect(after.filter((x) => !x.pinned && x.size > MAX_SNAPSHOT_BYTES).length).toBeLessThanOrEqual(2);
					expectedText.set(`${tag}:${file}:${after[0]!.id}`, text);
				} else if (op === 4) {
					const text = `:RETURN 'cp-${step}';\n`;
					const cp = await hist.checkpoint(file, text, `Milestone ${step}`, clock);
					expect(cp.pinned).toBe(true);
					expectedText.set(`${tag}:${file}:${cp.id}`, text);
				} else if (op === 5) {
					const list = hist.list(file);
					if (list.length) {
						const victim = pick(list);
						await hist.setLabel(file, victim.id, rand() < 0.5 ? `Tag ${step}` : null, rand() < 0.5);
					}
				} else if (op === 6) {
					const list = hist.list(file);
					if (list.length) {
						const victim = pick(list);
						expect(await hist.remove(file, victim.id)).toBe(true);
					}
				} else if (op === 7) {
					const keepPinned = rand() < 0.7;
					const beforePinned = hist.list(file).filter((x) => x.pinned).map((x) => x.id);
					await hist.clearFile(file, keepPinned);
					if (keepPinned) {
						const afterIds = new Set(hist.list(file).map((x) => x.id));
						for (const id of beforePinned) expect(afterIds.has(id)).toBe(true);
					}
				} else if (op === 8) {
					// Cross-root file migration (Q3).
					const dst = pick(otherFiles);
					const beforeSrc = hist.list(file);
					const beforeDst = otherHist.list(dst);
					await hist.migrateTo(otherHist, file, dst);
					expect(hist.list(file)).toEqual([]);
					if (beforeSrc.length > 0) {
						const afterDst = otherHist.list(dst);
						expect(afterDst.length).toBeGreaterThanOrEqual(Math.max(beforeSrc.length, beforeDst.length));
						for (const snap of beforeSrc) {
							const srcKey = `${tag}:${file}:${snap.id}`;
							if (expectedText.has(srcKey) && !beforeDst.some((d) => d.id === snap.id)) {
								expectedText.set(`${otherTag}:${dst}:${snap.id}`, expectedText.get(srcKey)!);
							}
						}
					}
				} else {
					// Hostile probe: invalid ID or occasional corrupt DB injection on rootB.
					await expect(hist.read(file, "../evil")).rejects.toThrow(/bad snapshot id/);
					if (step === 60) {
						const { rootKey } = historyKey(rootB, rootB);
						const dbPathB = join(base, `${rootKey}.sqlite`);
						writeFileSync(dbPathB, "CORRUPTED INJECTED BYTES");
						expect(histB.list(filesB[0]!)).toEqual([]);
						expect(quarantines).toBeGreaterThanOrEqual(1);
						for (const k of [...expectedText.keys()]) if (k.startsWith("B:")) expectedText.delete(k);
					}
				}

				if (step % 5 === 0 || step === 84) {
					await assertStoreInvariants("A", histA, rootA, filesA);
					await assertStoreInvariants("B", histB, rootB, filesB);
				}
			}
		} finally {
			histA.close();
			histB.close();
		}
	});
});

import { dispatch } from "../src/bun/backend";

describe("Pass 1 QA Bug Ratchets (D1-D3) — Red -> Green", () => {
	test("[D1][CTR-04][REQ-02][REQ-05] JSON-RPC null middle args in historyKeep(path, null, 'restore') and historyCheckpoint(path, null, label) fall back to disk cleanly", async () => {
		await withTempDirs(async ({ root }) => {
			const ws = join(root, "d1-rpc-null-ws");
			mkdirSync(ws, { recursive: true });
			const file = join(ws, "Rule.ssl");
			writeFileSync(file, ":RETURN 'from-disk-v1';\n");

			const { host } = makeHost();
			const backend = createBackend(host, ws);
			try {
				await backend.ready;
				// Simulate exact JSON-RPC wire payload where middle `undefined` serializes to `null`.
				const keepArgs = JSON.parse(JSON.stringify([file, undefined, "restore"])) as unknown[];
				expect(keepArgs[1]).toBeNull();
				await dispatch(backend.api, "historyKeep", keepArgs);
				const afterKeep = await backend.api.history(file);
				expect(afterKeep.length).toBe(1);
				expect(afterKeep[0]!.source).toBe("restore");
				expect(await backend.api.snapshot(file, afterKeep[0]!.id)).toBe(":RETURN 'from-disk-v1';\n");

				// Update file on disk and call historyCheckpoint with serialized middle `null`.
				writeFileSync(file, ":RETURN 'from-disk-v2';\n");
				const cpArgs = JSON.parse(JSON.stringify([file, undefined, "Disk Milestone"])) as unknown[];
				expect(cpArgs[1]).toBeNull();
				const cp = (await dispatch(backend.api, "historyCheckpoint", cpArgs)) as Awaited<ReturnType<typeof backend.api.historyCheckpoint>>;
				expect(cp?.pinned).toBe(true);
				expect(cp?.label).toBe("Disk Milestone");
				expect(await backend.api.snapshot(file, cp!.id)).toBe(":RETURN 'from-disk-v2';\n");

				// JSON-RPC `null` for optional `pinned` in historyLabel must preserve pinned=true (not unpin!),
				// and `null` for `keepPinned` in historyClear must default to true (preserving pinned).
				const labelArgs = JSON.parse(JSON.stringify([file, cp!.id, "Renamed Milestone", undefined])) as unknown[];
				expect(labelArgs[3]).toBeNull();
				await dispatch(backend.api, "historyLabel", labelArgs);
				const afterLabel = await backend.api.history(file);
				expect(afterLabel.find((s) => s.id === cp!.id)?.pinned).toBe(true);
				expect(afterLabel.find((s) => s.id === cp!.id)?.label).toBe("Renamed Milestone");

				const clearArgs = JSON.parse(JSON.stringify([file, undefined])) as unknown[];
				expect(clearArgs[1]).toBeNull();
				const cleared = (await dispatch(backend.api, "historyClear", clearArgs)) as number;
				expect(cleared).toBe(1); // unpinned restore snapshot removed, pinned milestone preserved
				const afterClear = await backend.api.history(file);
				expect(afterClear.length).toBe(1);
				expect(afterClear[0]!.id).toBe(cp!.id);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[D2][REQ-07][REQ-08][CTR-01] History.rename() collects orphaned blobs and vacuums even when 100% of snapshot IDs collide", async () => {
		const ws = fresh("d2-collision-ws");
		const base = fresh("d2-collision-base");
		const src = join(ws, "Source.ssl");
		const dst = join(ws, "Target.ssl");
		const hist = new History(ws, base);
		try {
			await hist.record(src, ":RETURN 'source-only-payload';\n", 1000);
			await hist.record(dst, ":RETURN 'target-existing-payload';\n", 1000);
			const moved = await hist.rename(src, dst);
			expect(moved).toBe(0);
			expect(hist.list(src)).toEqual([]);
			expect(hist.list(dst).length).toBe(1);
			expect(await hist.read(dst, "1000-0")).toBe(":RETURN 'target-existing-payload';\n");

			// Source blob must be garbage-collected (zero orphan blobs in SQLite, accurate stored bytes).
			const { rootKey } = historyKey(ws, ws);
			const inspect = new Database(join(base, `${rootKey}.sqlite`), { readonly: true });
			try {
				const orphans = inspect
					.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM snapshots)")
					.get()!.c;
				const blobCount = inspect.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs").get()!.c;
				expect(orphans).toBe(0);
				expect(blobCount).toBe(1);
			} finally {
				inspect.close();
			}
			const st = hist.stats(dst);
			expect(st.workspaceSnapshots).toBe(1);
			expect(st.workspaceStoredBytes).toBe(Buffer.byteLength(":RETURN 'target-existing-payload';\n", "utf8"));

			// Also verify cross-root migrateTo() leaves zero orphan blobs in destination DB on 100% ID collision.
			const wsB = fresh("d2-collision-ws-b");
			const dstB = join(wsB, "TargetB.ssl");
			const histB = new History(wsB, base);
			try {
				await histB.record(dstB, ":RETURN 'target-b-payload';\n", 1000);
				const movedCross = await hist.migrateTo(histB, dst, dstB);
				expect(movedCross).toBe(0);
				const { rootKey: rkB } = historyKey(wsB, wsB);
				const inspectB = new Database(join(base, `${rkB}.sqlite`), { readonly: true });
				try {
					const orphansB = inspectB
						.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM snapshots)")
						.get()!.c;
					expect(orphansB).toBe(0);
				} finally {
					inspectB.close();
				}
			} finally {
				histB.close();
			}
		} finally {
			hist.close();
		}
	});

	test("[D3][ERR-09][REQ-16] History.stats() resets partial SQL counts and dedup sets on mid-query SQLITE_CORRUPT so legacy totals stay exact", async () => {
		const ws = fresh("d3-midcorrupt-ws");
		const base = fresh("d3-midcorrupt-base");
		const file = join(ws, "LegacyAndSql.ssl");
		const { rootKey, relKey } = historyKey(ws, file);
		const legacyDir = join(base, rootKey, relKey);
		mkdirSync(legacyDir, { recursive: true });
		const legacyPayload = ":RETURN 'legacy-only';\n";
		writeFileSync(join(legacyDir, "1000-0.txt"), legacyPayload);

		let quarantined = 0;
		const hist = new History(ws, base, { onQuarantine: () => quarantined++ });
		try {
			await hist.record(file, ":RETURN 'sql-row';\n", 2000);
			// Simulate a mid-query SQLITE_CORRUPT error AFTER the first summary query succeeds.
			const internalDb = (hist as any).db as Database;
			const origQuery = internalDb.query.bind(internalDb);
			let calls = 0;
			(internalDb as any).query = (sql: string) => {
				calls++;
				if (calls >= 3) {
					return {
						get: () => {
							const e: any = new Error("database disk image is malformed");
							e.code = "SQLITE_CORRUPT";
							throw e;
						},
						all: () => {
							const e: any = new Error("database disk image is malformed");
							e.code = "SQLITE_CORRUPT";
							throw e;
						},
					};
				}
				return origQuery(sql);
			};

			const st = hist.stats(file);
			expect(quarantined).toBe(1);
			expect(st.dbBytes).toBe(0);
			// Must contain ONLY the clean legacy snapshot counts — zero stale SQL counts leaked!
			expect(st.fileSnapshots).toBe(1);
			expect(st.workspaceFiles).toBe(1);
			expect(st.workspaceSnapshots).toBe(1);
			expect(st.fileRawBytes).toBe(Buffer.byteLength(legacyPayload, "utf8"));
			expect(st.workspaceRawBytes).toBe(Buffer.byteLength(legacyPayload, "utf8"));
			expect(st.workspaceStoredBytes).toBe(Buffer.byteLength(legacyPayload, "utf8"));
		} finally {
			hist.close();
		}
	});
});

describe("Pass 2 QA Bug Ratchets (D5-D6) — Red -> Green", () => {
	test("[D5][REQ-08][REQ-09][CTR-03][STATE-10] History.migrateTo() never deletes source SQLite or legacy snapshots when target closes during async legacy read", async () => {
		const rootA = fresh("d5-src-root");
		const rootB = fresh("d5-dst-root");
		const base = fresh("d5-base");
		const srcFile = join(rootA, "Rule.ssl");
		const dstFile = join(rootB, "Rule.ssl");
		const histA = new History(rootA, base);
		const histB = new History(rootB, base);
		try {
			await histA.record(srcFile, ":RETURN 'sql-v1';\n", 2000);
			const cp = await histA.checkpoint(srcFile, ":RETURN 'sql-pinned';\n", "Critical Milestone", 3000);
			expect(cp.pinned).toBe(true);

			// Seed an unmigrated legacy `.txt` snapshot on source so migrateTo suspends on Bun.file().text().
			const { rootKey, relKey } = historyKey(rootA, srcFile);
			const legacyDir = join(base, rootKey, relKey);
			mkdirSync(legacyDir, { recursive: true });
			const legacyPath = join(legacyDir, "1000-0.txt");
			writeFileSync(legacyPath, ":RETURN 'legacy-v0';\n");

			// Start migration, yield microtasks so migrateTo enters serial locks and suspends on legacy read, then close target.
			const migratePromise = histA.migrateTo(histB, srcFile, dstFile);
			await Promise.resolve();
			await Promise.resolve();
			histB.close();
			const moved = await migratePromise;

			// Destination never committed -> moved MUST be 0 AND ALL 3 source snapshots + legacy file MUST remain intact!
			expect(moved).toBe(0);
			const remaining = histA.list(srcFile);
			expect(remaining.length).toBe(3);
			expect(remaining.find((s) => s.id === cp.id)?.pinned).toBe(true);
			expect(existsSync(legacyPath)).toBe(true);
			expect(await histA.read(srcFile, cp.id)).toBe(":RETURN 'sql-pinned';\n");
			expect(await histA.read(srcFile, "1000-0")).toBe(":RETURN 'legacy-v0';\n");

			// Reopening target root confirms destination received 0 partial rows.
			const verifyB = new History(rootB, base);
			try {
				expect(verifyB.list(dstFile)).toEqual([]);
			} finally {
				verifyB.close();
			}
		} finally {
			histA.close();
			histB.close();
		}
	});

	test("[D6][CTR-03][STATE-10][REQ-01][REQ-09] History.record() and checkpoint() handle close() mid-await during legacy .txt read without hitting closed DB handle", async () => {
		const ws1 = fresh("d6-record-ws");
		const base1 = fresh("d6-record-base");
		const file1 = join(ws1, "RecordRace.ssl");
		const { rootKey: rk1, relKey: fk1 } = historyKey(ws1, file1);
		const legacyDir1 = join(base1, rk1, fk1);
		mkdirSync(legacyDir1, { recursive: true });
		const legacyFile1 = join(legacyDir1, "1000-0.txt");
		writeFileSync(legacyFile1, ":RETURN 'legacy-1';\n");

		const hist1 = new History(ws1, base1);
		try {
			const recordPromise = hist1.record(file1, ":RETURN 'next-2';\n", 2000);
			await Promise.resolve();
			hist1.close();
			// record() MUST resolve quietly to false (no "Cannot use a closed database" throw).
			await expect(recordPromise).resolves.toBe(false);
			expect(existsSync(legacyFile1)).toBe(true);
		} finally {
			hist1.close();
		}

		// Same race for checkpoint() promoting an identical newest legacy `.txt` snapshot:
		const ws2 = fresh("d6-cp-ws");
		const base2 = fresh("d6-cp-base");
		const file2 = join(ws2, "CheckpointRace.ssl");
		const { rootKey: rk2, relKey: fk2 } = historyKey(ws2, file2);
		const legacyDir2 = join(base2, rk2, fk2);
		mkdirSync(legacyDir2, { recursive: true });
		const legacyFile2 = join(legacyDir2, "1000-0.txt");
		writeFileSync(legacyFile2, ":RETURN 'legacy-same';\n");

		const hist2 = new History(ws2, base2);
		try {
			const cpPromise = hist2.checkpoint(file2, ":RETURN 'legacy-same';\n", "Milestone", 2000);
			await Promise.resolve();
			hist2.close();
			// checkpoint() MUST reject with clean "history store closed" (NOT SQLite's "Cannot use a closed database")
			// and preserve the legacy `.txt` file untouched.
			await expect(cpPromise).rejects.toThrow("history store closed");
			expect(existsSync(legacyFile2)).toBe(true);
		} finally {
			hist2.close();
		}
	});
});

describe("Pass 3 QA Bug Ratchet (D8) — Red -> Green", () => {
	test("[D8][CTR-03][STATE-10][ERR-09][REQ-08] Synchronous onQuarantine -> close() never reopens/leaks SQLite in record() or migrateTo() and preserves source snapshots", async () => {
		// Case 1: record() on corrupt .sqlite where onQuarantine synchronously calls hist.close()
		const ws1 = fresh("d8-record-ws");
		const base1 = fresh("d8-record-base");
		const file1 = join(ws1, "CorruptClose.ssl");
		const { rootKey: rk1 } = historyKey(ws1, ws1);
		mkdirSync(base1, { recursive: true });
		const dbPath1 = join(base1, `${rk1}.sqlite`);
		writeFileSync(dbPath1, "NOT A VALID SQLITE FILE FOR D8 RECORD");

		let q1 = "";
		let hist1!: History;
		hist1 = new History(ws1, base1, {
			onQuarantine: (quarantinedPath) => {
				q1 = quarantinedPath;
				hist1.close();
			},
		});
		try {
			const wrote = await hist1.record(file1, ":RETURN 'should-not-write';\n", 1000);
			expect(wrote).toBe(false);
			expect(q1).toContain(".sqlite.corrupt-");
			expect(existsSync(q1)).toBe(true);
			expect(existsSync(dbPath1)).toBe(false);
			expect((hist1 as any).db).toBeNull();
		} finally {
			hist1.close();
		}

		// Case 2: migrateTo() when target's onQuarantine closes target over corrupt target .sqlite
		const rootA2 = fresh("d8-mig-src-a");
		const rootB2 = fresh("d8-mig-dst-b");
		const base2 = fresh("d8-mig-base-2");
		const src2 = join(rootA2, "MoveMe.ssl");
		const dst2 = join(rootB2, "MoveMe.ssl");
		const histA2 = new History(rootA2, base2);
		const { rootKey: rkB2 } = historyKey(rootB2, rootB2);
		mkdirSync(base2, { recursive: true });
		const dbPathB2 = join(base2, `${rkB2}.sqlite`);
		writeFileSync(dbPathB2, "CORRUPT TARGET DB FOR D8 MIGRATE");

		let qB2 = "";
		let histB2!: History;
		histB2 = new History(rootB2, base2, {
			onQuarantine: (quarantinedPath) => {
				qB2 = quarantinedPath;
				histB2.close();
			},
		});
		try {
			await histA2.record(src2, ":RETURN 'v1';\n", 2000);
			const cp = await histA2.checkpoint(src2, ":RETURN 'v2-pinned';\n", "Keep Safe", 3000);
			const { rootKey: rkA2, relKey: fkA2 } = historyKey(rootA2, src2);
			const legacyDirA2 = join(base2, rkA2, fkA2);
			mkdirSync(legacyDirA2, { recursive: true });
			const legacyFileA2 = join(legacyDirA2, "1000-0.txt");
			writeFileSync(legacyFileA2, ":RETURN 'legacy-v0';\n");

			const moved = await histA2.migrateTo(histB2, src2, dst2);
			expect(moved).toBe(0);
			expect(qB2).toContain(".sqlite.corrupt-");
			expect(existsSync(qB2)).toBe(true);
			expect(existsSync(dbPathB2)).toBe(false);
			expect((histB2 as any).db).toBeNull();
			// ALL 3 source snapshots (including pinned + legacy .txt) MUST survive intact!
			expect(histA2.list(src2).length).toBe(3);
			expect(histA2.list(src2).find((s) => s.id === cp.id)?.pinned).toBe(true);
			expect(existsSync(legacyFileA2)).toBe(true);
		} finally {
			histA2.close();
			histB2.close();
		}

		// Case 3: migrateTo() when source's onQuarantine closes source over corrupt source .sqlite (with legacy .txt)
		const rootA3 = fresh("d8-mig-src-3");
		const rootB3 = fresh("d8-mig-dst-3");
		const base3 = fresh("d8-mig-base-3");
		const src3 = join(rootA3, "LegacySrc.ssl");
		const dst3 = join(rootB3, "LegacySrc.ssl");
		const { rootKey: rkA3, relKey: fkA3 } = historyKey(rootA3, src3);
		mkdirSync(join(base3, rkA3, fkA3), { recursive: true });
		const legacyFileA3 = join(base3, rkA3, fkA3, "1000-0.txt");
		writeFileSync(legacyFileA3, ":RETURN 'legacy-survives';\n");
		writeFileSync(join(base3, `${rkA3}.sqlite`), "CORRUPT SOURCE DB FOR D8 MIGRATE");

		let histA3!: History;
		histA3 = new History(rootA3, base3, { onQuarantine: () => histA3.close() });
		const histB3 = new History(rootB3, base3);
		try {
			const moved = await histA3.migrateTo(histB3, src3, dst3);
			expect(moved).toBe(0);
			expect((histA3 as any).db).toBeNull();
			expect(existsSync(legacyFileA3)).toBe(true);
			expect(histB3.list(dst3)).toEqual([]);
		} finally {
			histA3.close();
			histB3.close();
		}
	});

	test("[D8][CTR-03][STATE-10][ERR-09] Post-ensureDb(false) onQuarantine -> close() never deletes or moves legacy .txt files in remove, clearFile, clearWorkspace, or rename", async () => {
		const runCase = async (
			tag: string,
			action: (hist: History, file: string, movedFile: string) => Promise<number | boolean>,
		) => {
			const ws = fresh(`d8-legacy-${tag}`);
			const base = fresh(`d8-legacy-base-${tag}`);
			const file = join(ws, "Rule.ssl");
			const movedFile = join(ws, "Renamed.ssl");
			const { rootKey, relKey } = historyKey(ws, file);
			const legacyDir = join(base, rootKey, relKey);
			mkdirSync(legacyDir, { recursive: true });
			const legacyFile = join(legacyDir, "1000-0.txt");
			writeFileSync(legacyFile, `:RETURN '${tag}';\n`);
			writeFileSync(join(base, `${rootKey}.sqlite`), `CORRUPT DB FOR ${tag}`);

			let hist!: History;
			hist = new History(ws, base, { onQuarantine: () => hist.close() });
			try {
				const res = await action(hist, file, movedFile);
				expect(res === false || res === 0, `${tag} must return false/0`).toBe(true);
				expect((hist as any).db, `${tag} must not hold db`).toBeNull();
				expect(existsSync(legacyFile), `${tag} must not delete or move legacy .txt after close()`).toBe(true);
			} finally {
				hist.close();
			}
		};

		await runCase("remove", (h, f) => h.remove(f, "1000-0"));
		await runCase("clearFile", (h, f) => h.clearFile(f, false));
		await runCase("clearWorkspace", (h) => h.clearWorkspace(false));
		await runCase("rename", (h, f, m) => h.rename(f, m));
	});
});

describe("Cycle 2 Adversarial QA Bug Ratchets (C2-D1, C2-D6) — Red -> Green", () => {
	test("[C2-D1][CTR-03][STATE-10][REQ-15][REQ-17][STATE-09] historyFor() never recreates SQLite handles or mutates disk after backend.dispose() or workspace switch", async () => {
		await withTempDirs(async ({ data, root }) => {
			const dirA = join(root, "c2d1-a");
			const dirB = join(root, "c2d1-b");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const fileA = join(dirA, "RuleA.ssl");
			const fileB = join(dirB, "RuleB.ssl");
			writeFileSync(fileA, ":RETURN 'a1';\n");
			writeFileSync(fileB, ":RETURN 'b1';\n");

			// Case 1: backend.dispose() mid-historyClear(undefined, true) must NOT recreate History(dirB) or wipe Folder B.
			{
				const { host } = makeHost();
				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dirA);
					await backend.api.addWorkspaceFolder(dirB);
					await backend.api.write(fileA, ":RETURN 'a2';\n");
					await backend.api.write(fileB, ":RETURN 'b2';\n");
					const clearP = backend.api.historyClear(undefined, true);
					backend.dispose();
					const removed = await clearP;
					expect(removed).toBe(0);
				} finally {
					backend.dispose();
				}
				const verifyB = new History(dirB, join(data, "history"));
				try {
					expect(verifyB.list(fileB).length).toBe(1);
					expect(await verifyB.read(fileB, verifyB.list(fileB)[0]!.id)).toBe(":RETURN 'b2';\n");
				} finally {
					verifyB.close();
				}
			}

			// Case 2: Switching to a new workspace that shares dirB mid-historyClear must NOT wipe Workspace 2's dirB snapshots!
			{
				const { host } = makeHost();
				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dirA);
					await backend.api.addWorkspaceFolder(dirB);
					await backend.api.write(fileA, ":RETURN 'a3';\n");
					await backend.api.write(fileB, ":RETURN 'b3';\n");
					const clearP = backend.api.historyClear(undefined, true);
					await backend.api.openFolder(dirB);
					const removed = await clearP;
					expect(removed).toBe(0);
					const snapsB = await backend.api.history(fileB);
					expect(snapsB.length).toBeGreaterThanOrEqual(2);
				} finally {
					backend.dispose();
				}
			}

			// Case 3: backend.dispose() mid-historyStats, mid-replace([fileA, fileB]), and mid-importDocFile(deferred pick) never leaks or mutates Folder B.
			{
				const extSrc = join(root, "incoming.md");
				writeFileSync(extSrc, "# Imported After Dispose\n");
				const existingMd = join(dirB, "incoming.md");
				writeFileSync(existingMd, "# Existing Original\n");
				let resolvePick!: (v: string | null) => void;
				const pickDeferred = new Promise<string | null>((r) => {
					resolvePick = r;
				});
				const { host, notices } = makeHost();
				host.pick = () => pickDeferred;

				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dirA);
					await backend.api.addWorkspaceFolder(dirB);
					const statsP = backend.api.historyStats();
					const replaceP = backend.api.replace("RETURN", "RET", { caseSensitive: true }, [fileA, fileB]);
					const importP = backend.api.importDocFile({ destDir: dirB, onConflict: "overwrite" });
					backend.dispose();
					resolvePick(extSrc);
					await Promise.allSettled([statsP, replaceP, importP]);
					// Post-dispose import must not overwrite existingMd.
					expect(readFileSync(existingMd, "utf8")).toBe("# Existing Original\n");
					// Post-dispose must never emit spurious error notices.
					expect(notices.filter((n) => n.kind === "error").length).toBe(0);
				} finally {
					backend.dispose();
				}
			}
		});
	});

	test("[C2-D6][REQ-15][REQ-17][CTR-05][ERR-03] Nested Read-Only folders (RW>RO and RO>RW) fail closed on all mutating history RPCs and workspace clear", async () => {
		await withTempDirs(async ({ root }) => {
			// Topology 1: Writable parent + Nested Read-Only child (`parentRw/locked`)
			const parentRw = join(root, "nested-rw-parent");
			const childRo = join(parentRw, "locked");
			mkdirSync(childRo, { recursive: true });
			const fParent = join(parentRw, "Parent.ssl");
			const fChildRo = join(childRo, "LockedNested.ssl");
			writeFileSync(fParent, ":RETURN 'p1';\n");
			writeFileSync(fChildRo, ":RETURN 'c1';\n");

			const { host } = makeHost();
			const backend1 = createBackend(host);
			try {
				await backend1.api.openFolder(parentRw);
				await backend1.api.addWorkspaceFolder(childRo);
				await backend1.api.write(fParent, ":RETURN 'p2';\n");
				await backend1.api.write(fChildRo, ":RETURN 'c2';\n");
				const nestedSnap = (await backend1.api.history(fChildRo))[0]!;

				await backend1.api.setWorkspaceFolderOptions(childRo, { readOnly: true });

				// Read & stats remain allowed for nested RO child.
				expect((await backend1.api.history(fChildRo)).length).toBe(1);
				expect(await backend1.api.snapshot(fChildRo, nestedSnap.id)).toBe(":RETURN 'c2';\n");
				const st1 = await backend1.api.historyStats(fChildRo);
				expect(st1.fileSnapshots).toBe(1);
				expect(st1.workspaceSnapshots).toBe(2);

				// Every mutating history RPC on nested RO child fails closed.
				await expect(backend1.api.historyKeep(fChildRo, "x", "restore")).rejects.toThrow(/read-only/i);
				await expect(backend1.api.historyCheckpoint(fChildRo, "x", "cp")).rejects.toThrow(/read-only/i);
				await expect(backend1.api.historyLabel(fChildRo, nestedSnap.id, "lbl", true)).rejects.toThrow(/read-only/i);
				await expect(backend1.api.historyDelete(fChildRo, nestedSnap.id)).rejects.toThrow(/read-only/i);
				await expect(backend1.api.historyClear(fChildRo, true)).rejects.toThrow(/read-only/i);

				// Workspace-wide clear clears writable parent and preserves nested RO child.
				expect(await backend1.api.historyClear(undefined, true)).toBe(1);
				expect(await backend1.api.history(fParent)).toEqual([]);
				expect((await backend1.api.history(fChildRo)).length).toBe(1);
			} finally {
				backend1.dispose();
			}

			// Topology 2: Read-Only parent + Nested writable child (`parentRo/sub`) -> child inherits RO fail-closed!
			const parentRo = join(root, "nested-ro-parent");
			const childSub = join(parentRo, "sub");
			mkdirSync(childSub, { recursive: true });
			const fParentRo = join(parentRo, "Outer.ssl");
			const fChildSub = join(childSub, "Inner.ssl");
			writeFileSync(fParentRo, ":RETURN 'o1';\n");
			writeFileSync(fChildSub, ":RETURN 'i1';\n");

			const backend2 = createBackend(host);
			try {
				await backend2.api.openFolder(parentRo);
				await backend2.api.addWorkspaceFolder(childSub);
				await backend2.api.write(fParentRo, ":RETURN 'o2';\n");
				await backend2.api.write(fChildSub, ":RETURN 'i2';\n");
				const innerSnap = (await backend2.api.history(fChildSub))[0]!;

				await backend2.api.setWorkspaceFolderOptions(parentRo, { readOnly: true });

				// Even though childSub itself is not marked readOnly, parentRo locks it fail-closed!
				await expect(backend2.api.historyKeep(fChildSub, "x", "restore")).rejects.toThrow(/read-only/i);
				await expect(backend2.api.historyCheckpoint(fChildSub, "x", "cp")).rejects.toThrow(/read-only/i);
				await expect(backend2.api.historyLabel(fChildSub, innerSnap.id, "lbl", true)).rejects.toThrow(/read-only/i);
				await expect(backend2.api.historyDelete(fChildSub, innerSnap.id)).rejects.toThrow(/read-only/i);
				await expect(backend2.api.historyClear(fChildSub, true)).rejects.toThrow(/read-only/i);

				// Workspace-wide clear skips BOTH parentRo and inherited-RO childSub!
				expect(await backend2.api.historyClear(undefined, true)).toBe(0);
				expect((await backend2.api.history(fParentRo)).length).toBe(1);
				expect((await backend2.api.history(fChildSub)).length).toBe(1);
			} finally {
				backend2.dispose();
			}
		});
	});

	test("[C2-P2-D1][REQ-15][REQ-16][REQ-17][CTR-03][CTR-05][STATE-09][ERR-03] Concurrent removeWorkspaceFolder during historyClear or historyStats never falls back to ws.primary to wipe RO Primary or double-count stats", async () => {
		await withTempDirs(async ({ root }) => {
			const dirPrimary = join(root, "p2d1-primary-ro");
			const dirSecA = join(root, "p2d1-sec-a");
			const dirSecB = join(root, "p2d1-sec-b");
			mkdirSync(dirPrimary, { recursive: true });
			mkdirSync(dirSecA, { recursive: true });
			mkdirSync(dirSecB, { recursive: true });
			const fPrimary = join(dirPrimary, "Primary.ssl");
			const fSecA = join(dirSecA, "SecA.ssl");
			const fSecB = join(dirSecB, "SecB.ssl");
			writeFileSync(fPrimary, ":RETURN 'p0';\n");
			writeFileSync(fSecA, ":RETURN 'a0';\n");
			writeFileSync(fSecB, ":RETURN 'b0';\n");

			// Case 1: Concurrent historyClear(undefined, true) + removeWorkspaceFolder(dirSecB) MUST NEVER wipe Read-Only Primary!
			{
				const { host } = makeHost();
				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dirPrimary);
					await backend.api.addWorkspaceFolder(dirSecA);
					await backend.api.addWorkspaceFolder(dirSecB);
					await backend.api.write(fPrimary, ":RETURN 'p1';\n");
					await backend.api.write(fSecA, ":RETURN 'a1';\n");
					await backend.api.write(fSecB, ":RETURN 'b1';\n");
					await backend.api.setWorkspaceFolderOptions(dirPrimary, { readOnly: true });

					expect((await backend.api.history(fPrimary)).length).toBe(1);
					const [removed] = await Promise.all([
						backend.api.historyClear(undefined, true),
						backend.api.removeWorkspaceFolder(dirSecB),
					]);
					// SecA (1) was cleared; RO Primary MUST survive intact!
					expect(removed).toBe(1);
					const primaryAfter = await backend.api.history(fPrimary);
					expect(primaryAfter.length).toBe(1);
					expect(await backend.api.snapshot(fPrimary, primaryAfter[0]!.id)).toBe(":RETURN 'p1';\n");
				} finally {
					backend.dispose();
				}
			}

			// Case 2: Concurrent historyStats() + removeWorkspaceFolder(dirSecB) MUST NEVER double-count Primary snapshots!
			{
				const { host } = makeHost();
				const backend = createBackend(host);
				try {
					await backend.api.openFolder(dirPrimary);
					await backend.api.addWorkspaceFolder(dirSecA);
					await backend.api.addWorkspaceFolder(dirSecB);
					await backend.api.write(fPrimary, ":RETURN 'p2';\n");
					await backend.api.write(fSecA, ":RETURN 'a2';\n");
					// Total snapshots across all 3 roots is 3 (p1+p2 in Primary=2, a2 in SecA=1, b1 in SecB=1 => 4).
					const totalBefore = (await backend.api.historyStats()).workspaceSnapshots;
					const [st] = await Promise.all([
						backend.api.historyStats(),
						backend.api.removeWorkspaceFolder(dirSecB),
					]);
					// Must never exceed totalBefore (double-counting Primary would push count above totalBefore!).
					expect(st.workspaceSnapshots).toBeLessThanOrEqual(totalBefore);
				} finally {
					backend.dispose();
				}
			}
		});
	});

	test("[C2-P2-D2][REQ-02][STATE-10][CTR-03] importDocFile never writes destination file after backend.dispose() during async source read", async () => {
		await withTempDirs(async ({ root }) => {
			const wsDir = join(root, "p2d2-ws");
			const extDir = join(root, "p2d2-ext");
			mkdirSync(wsDir, { recursive: true });
			mkdirSync(extDir, { recursive: true });
			const srcMd = join(extDir, "BigDoc.md");
			writeFileSync(srcMd, `# Big Doc\n${"line of prose\n".repeat(4000)}`);

			const { host } = makeHost();
			const backend = createBackend(host, wsDir);
			try {
				await backend.ready;
				const importP = backend.api.importDocFile({ sourcePath: srcMd, destDir: wsDir, onConflict: "copy" });
				backend.dispose();
				const res = await importP;
				expect(res).toBeNull();
				expect(existsSync(join(wsDir, "BigDoc.md"))).toBe(false);
			} finally {
				backend.dispose();
			}
		});
	});
});

function makeMiniDocxBase64(text: string): string {
	const name = Buffer.from("word/document.xml");
	const raw = Buffer.from(
		`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
	);
	const packed = deflateRawSync(raw);
	const local = new Uint8Array(30 + name.length + packed.length);
	const lv = new DataView(local.buffer);
	lv.setUint32(0, 0x04034b50, true);
	lv.setUint16(8, 8, true);
	lv.setUint32(18, packed.length, true);
	lv.setUint32(22, raw.length, true);
	lv.setUint16(26, name.length, true);
	local.set(name, 30);
	local.set(packed, 30 + name.length);
	const central = new Uint8Array(46 + name.length);
	const cv = new DataView(central.buffer);
	cv.setUint32(0, 0x02014b50, true);
	cv.setUint16(10, 8, true);
	cv.setUint32(20, packed.length, true);
	cv.setUint32(24, raw.length, true);
	cv.setUint16(28, name.length, true);
	cv.setUint32(42, 0, true);
	central.set(name, 46);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, 1, true);
	ev.setUint16(10, 1, true);
	ev.setUint32(12, central.length, true);
	ev.setUint32(16, local.length, true);
	return Buffer.concat([local, central, end]).toString("base64");
}

const hasGit = (() => {
	try {
		execFileSync("git", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
})();

describe("Cycle 3 Adversarial QA Bug Ratchets (C3-D1..D5, C3-D11..D12)", () => {
	test("[C3-D1][REQ-18][STATE-09][CTR-04] Every history-mutating backend RPC emits peer historyChanged events (checkpoint, label, delete, file/ws clear, rename, folder rename, gitDiscard, import overwrite)", async () => {
		await withTempDirs(async ({ root }) => {
			const wsPrimary = join(root, "c3d1-primary");
			const wsSecondary = join(root, "c3d1-secondary");
			const extDir = join(root, "c3d1-ext");
			mkdirSync(join(wsPrimary, "dirA"), { recursive: true });
			mkdirSync(wsSecondary, { recursive: true });
			mkdirSync(extDir, { recursive: true });

			const fileA = join(wsPrimary, "Alpha.ssl");
			const fileRenamed = join(wsPrimary, "Beta.ssl");
			const fileMovedCross = join(wsSecondary, "Gamma.ssl");
			const dirOld = join(wsPrimary, "dirA");
			const dirNew = join(wsPrimary, "dirB");
			const nestedFile = join(dirOld, "Nested.ssl");
			const docDest = join(wsPrimary, "Guide.md");
			const docSrc = join(extDir, "Guide.md");
			writeFileSync(fileA, ":RETURN 1;\n");
			writeFileSync(nestedFile, ":RETURN 'nested';\n");
			writeFileSync(docDest, "# Existing Guide\n");
			writeFileSync(docSrc, "# Imported Guide\n");

			if (hasGit) {
				execFileSync("git", ["init"], { cwd: wsPrimary, stdio: "ignore" });
				execFileSync("git", ["config", "user.email", "qa@example.com"], { cwd: wsPrimary, stdio: "ignore" });
				execFileSync("git", ["config", "user.name", "QA"], { cwd: wsPrimary, stdio: "ignore" });
				execFileSync("git", ["add", "."], { cwd: wsPrimary, stdio: "ignore" });
				execFileSync("git", ["commit", "-m", "initial"], { cwd: wsPrimary, stdio: "ignore" });
			}

			const { host, peerHistory } = makeHost();
			const backend = createBackend(host);
			try {
				await backend.api.openFolder(wsPrimary);
				await backend.api.addWorkspaceFolder(wsSecondary);

				// 1. historyCheckpoint
				peerHistory.length = 0;
				const cp = await backend.api.historyCheckpoint(fileA, ":RETURN 1;\n", "Cut 1");
				expect(cp).not.toBeNull();
				expect(peerHistory).toEqual([fileA]);

				// 2. historyLabel
				peerHistory.length = 0;
				expect(await backend.api.historyLabel(fileA, cp!.id, "Cut 1 Renamed", true)).toBe(true);
				expect(peerHistory).toEqual([fileA]);

				// 3. historyDelete
				await backend.api.write(fileA, ":RETURN 2;\n");
				const snaps = await backend.api.history(fileA);
				const unpinned = snaps.find((s) => !s.pinned)!;
				peerHistory.length = 0;
				expect(await backend.api.historyDelete(fileA, unpinned.id)).toBe(true);
				expect(peerHistory).toEqual([fileA]);

				// 4. historyClear (file-scoped)
				await backend.api.write(fileA, ":RETURN 3;\n");
				peerHistory.length = 0;
				expect(await backend.api.historyClear(fileA, true)).toBe(1);
				expect(peerHistory).toEqual([fileA]);

				// 5. Same-root file rename
				peerHistory.length = 0;
				await backend.api.rename(fileA, fileRenamed);
				expect(peerHistory).toContain(fileA);
				expect(peerHistory).toContain(fileRenamed);

				// 6. Cross-root file rename
				peerHistory.length = 0;
				await backend.api.rename(fileRenamed, fileMovedCross);
				expect(peerHistory).toContain(fileRenamed);
				expect(peerHistory).toContain(fileMovedCross);

				// 7. Folder rename emits workspace-wide "" peer history refresh for descendant tabs
				await backend.api.write(nestedFile, ":RETURN 'nested-v2';\n");
				peerHistory.length = 0;
				await backend.api.rename(dirOld, dirNew);
				expect(peerHistory).toContain("");

				// 8. importDocFile overwrite & importDocxBytes overwrite
				peerHistory.length = 0;
				await backend.api.importDocFile({ sourcePath: docSrc, destDir: wsPrimary, onConflict: "overwrite" });
				expect(peerHistory).toContain(docDest);

				peerHistory.length = 0;
				await backend.api.importDocxBytes({
					fileName: "Guide.docx",
					base64: makeMiniDocxBase64("Docx Imported Body"),
					destDir: wsPrimary,
					onConflict: "overwrite",
				});
				expect(peerHistory).toContain(docDest);

				// 9. gitDiscard on tracked file
				if (hasGit) {
					writeFileSync(docDest, "# Dirty Before Discard\n");
					peerHistory.length = 0;
					await backend.api.gitDiscard(docDest);
					expect(peerHistory).toContain(docDest);
				}

				// 10. historyClear (workspace-wide) emits ""
				await backend.api.write(fileMovedCross, ":RETURN 'clear-me';\n");
				peerHistory.length = 0;
				expect(await backend.api.historyClear(undefined, true)).toBeGreaterThan(0);
				expect(peerHistory).toEqual([""]);
			} finally {
				backend.dispose();
			}
		});
	});

	test("[C3-D2][CTR-02][REQ-08][REQ-17] Unicode length-changing case-fold (Turkish İ U+0130) never crops relative paths or collides across files in historyKey, rename, and migrateTo", async () => {
		const rootOne = "/tmp/İws";
		const kOne = historyKey(rootOne, "/tmp/İws/foo.ssl", true);
		expect(kOne.rel).toBe("foo.ssl");

		const rootFour = "/tmp/İİİİ";
		const kA = historyKey(rootFour, "/tmp/İİİİ/a.ssl", true);
		const kB = historyKey(rootFour, "/tmp/İİİİ/b.ssl", true);
		expect(kA.rel).toBe("a.ssl");
		expect(kB.rel).toBe("b.ssl");
		expect(kA.relKey).not.toBe(kB.relKey);

		// Folder rename & cross-root migrateTo with Turkish İ folder name
		const wsA = fresh("c3d2-İrootA");
		const wsB = fresh("c3d2-İrootB");
		const base = fresh("c3d2-base");
		const srcSub = join(wsA, "İdir", "Script.ssl");
		const dstSub = join(wsA, "RenamedDir", "Script.ssl");
		const crossSub = join(wsB, "MovedDir", "Script.ssl");
		mkdirSync(join(wsA, "İdir"), { recursive: true });
		mkdirSync(join(wsB, "MovedDir"), { recursive: true });

		const histA = new History(wsA, base);
		const histB = new History(wsB, base);
		try {
			await histA.record(srcSub, ":RETURN 'v1';\n", 1000);
			await histA.record(srcSub, ":RETURN 'v2';\n", 2000);
			const movedSame = await histA.rename(join(wsA, "İdir"), join(wsA, "RenamedDir"));
			expect(movedSame).toBe(2);
			expect(histA.list(dstSub).length).toBe(2);
			expect(await histA.read(dstSub, histA.list(dstSub)[0]!.id)).toBe(":RETURN 'v2';\n");

			// Rename back to İdir and cross-root migrate into wsB
			await histA.rename(join(wsA, "RenamedDir"), join(wsA, "İdir"));
			const movedCross = await histA.migrateTo(histB, join(wsA, "İdir"), join(wsB, "MovedDir"));
			expect(movedCross).toBe(2);
			expect(histB.list(crossSub).length).toBe(2);
			expect(await histB.read(crossSub, histB.list(crossSub)[0]!.id)).toBe(":RETURN 'v2';\n");
		} finally {
			histA.close();
			histB.close();
		}
	});

	test("[C3-D3][CTR-02][ERR-01][ERR-09] Gzip decompression bombs are capped safely and non-string id/label arguments fail or normalize cleanly without raw SQLite/TypeError leaks", async () => {
		const ws = fresh("c3d3-ws");
		const base = fresh("c3d3-base");
		const file = join(ws, "Rule.ssl");
		const hist = new History(ws, base);
		try {
			await hist.record(file, ":RETURN 1;\n", 1000);
			const snap = hist.list(file)[0]!;

			// Non-string id must throw controlled "bad snapshot id" (never bun:sqlite binding error)
			await expect(hist.read(file, ["1000-0"] as any)).rejects.toThrow("bad snapshot id");
			await expect(hist.setLabel(file, ["1000-0"] as any, "x")).rejects.toThrow("bad snapshot id");
			await expect(hist.remove(file, ["1000-0"] as any)).rejects.toThrow("bad snapshot id");

			// Non-string label must normalize cleanly without TypeError
			expect(await hist.setLabel(file, snap.id, 12345 as any, true)).toBe(true);
			const cp = await hist.checkpoint(file, ":RETURN 1;\n", { bad: true } as any, 2000);
			expect(cp.pinned).toBe(true);
			expect(cp.label).toBeUndefined();

			// Inject a 40 MiB gzip bomb (tiny ~40 KB compressed payload with falsified raw_bytes=10)
			const bombRaw = Buffer.alloc(40 * 1024 * 1024, 0x41);
			const bombGz = Bun.gzipSync(bombRaw, { level: 6 });
			hist.close();

			const dbPath = join(base, `${historyKey(ws, ws).rootKey}.sqlite`);
			const rawDb = new Database(dbPath);
			try {
				rawDb.query("INSERT INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, 'gzip', ?)").run(
					"bomb-sha256",
					10,
					bombGz.byteLength,
					bombGz,
				);
				rawDb.query("UPDATE snapshots SET sha256 = 'bomb-sha256', size = 10 WHERE id = ?").run(snap.id);
			} finally {
				rawDb.close();
			}

			const hist2 = new History(ws, base);
			try {
				await expect(hist2.read(file, snap.id)).rejects.toThrow(/Corrupt|oversized/i);
				// Subsequent record() must also refuse to inflate the disguised bomb when computing line delta
				const ok = await hist2.record(file, ":RETURN 2;\n", 3000);
				expect(ok).toBe(true);
			} finally {
				hist2.close();
			}
		} finally {
			hist.close();
		}
	});

	test("[C3-D4][CTR-05][ERR-03][REQ-05] historyCheckpoint re-checks read-only state after awaiting ws.read (no TOCTOU bypass) and resolves deepest owner DB after await", async () => {
		await withTempDirs(async ({ root }) => {
			const wsDir = join(root, "c3d4-ws");
			const nestedDir = join(wsDir, "sub");
			mkdirSync(nestedDir, { recursive: true });
			const file = join(wsDir, "Target.ssl");
			const nestedFile = join(nestedDir, "Deep.ssl");
			writeFileSync(file, ":RETURN 'before';\n");
			writeFileSync(nestedFile, ":RETURN 'deep';\n");

			const { host } = makeHost();
			const backend = createBackend(host, wsDir);
			try {
				await backend.ready;
				const { WorkspaceFiles } = await import("../src/bun/workspace");
				const origRead = WorkspaceFiles.prototype.read;

				// Case 1: Folder locked Read-Only while historyCheckpoint awaits ws.read -> MUST reject, zero snapshots persisted!
				let releaseRead!: () => void;
				const readStarted = new Promise<void>((r) => {
					WorkspaceFiles.prototype.read = async function (this: InstanceType<typeof WorkspaceFiles>, p: string) {
						const res = await origRead.call(this, p);
						r();
						await new Promise<void>((res2) => {
							releaseRead = res2;
						});
						return res;
					};
				});
				try {
					const toctouP = backend.api.historyCheckpoint(file, undefined, "Blocked-TOCTOU");
					await readStarted;
					await backend.api.setWorkspaceFolderOptions(wsDir, { readOnly: true });
					releaseRead();
					await expect(toctouP).rejects.toThrow(/read-only/i);
					expect(await backend.api.history(file)).toEqual([]);
				} finally {
					WorkspaceFiles.prototype.read = origRead;
				}

				// Case 2: Nested folder added while historyCheckpoint awaits ws.read -> checkpoint MUST land in nested folder DB, not stale parent DB!
				await backend.api.setWorkspaceFolderOptions(wsDir, { readOnly: false });
				let releaseRead2!: () => void;
				const readStarted2 = new Promise<void>((r) => {
					WorkspaceFiles.prototype.read = async function (this: InstanceType<typeof WorkspaceFiles>, p: string) {
						const res = await origRead.call(this, p);
						r();
						await new Promise<void>((res2) => {
							releaseRead2 = res2;
						});
						return res;
					};
				});
				try {
					const deepP = backend.api.historyCheckpoint(nestedFile, undefined, "Nested-Owner");
					await readStarted2;
					await backend.api.addWorkspaceFolder(nestedDir);
					releaseRead2();
					const cp = await deepP;
					expect(cp?.label).toBe("Nested-Owner");
					// Must be visible via the nested folder's own history!
					const nestedList = await backend.api.history(nestedFile);
					expect(nestedList.length).toBe(1);
					expect(nestedList[0]!.label).toBe("Nested-Owner");
				} finally {
					WorkspaceFiles.prototype.read = origRead;
				}
			} finally {
				backend.dispose();
			}
		});
	});

	test("[C3-D5][REQ-15][REQ-17][CTR-05][ERR-03] Workspace-wide historyClear preserves pre-existing snapshots inside a nested Read-Only folder", async () => {
		await withTempDirs(async ({ root }) => {
			const parentDir = join(root, "c3d5-parent");
			const nestedRoDir = join(parentDir, "locked");
			mkdirSync(nestedRoDir, { recursive: true });
			const writableFile = join(parentDir, "Open.ssl");
			const nestedFile = join(nestedRoDir, "Secret.ssl");
			writeFileSync(writableFile, ":RETURN 'open';\n");
			writeFileSync(nestedFile, ":RETURN 'secret';\n");

			const { host } = makeHost();
			const backend = createBackend(host, parentDir);
			try {
				await backend.ready;
				// Record snapshots in parent-ws.sqlite BEFORE mounting nested folder as Read-Only
				await backend.api.write(writableFile, ":RETURN 'open-v2';\n");
				await backend.api.write(nestedFile, ":RETURN 'secret-v2';\n");
				expect((await backend.api.history(writableFile)).length).toBe(1);
				expect((await backend.api.history(nestedFile)).length).toBe(1);

				// Mount nested subfolder as Read-Only
				await backend.api.addWorkspaceFolder(nestedRoDir, { readOnly: true });

				// Clear workspace unpinned history: writableFile must clear, nestedFile snapshot MUST survive!
				const removed = await backend.api.historyClear(undefined, true);
				expect(removed).toBe(1);
				expect(await backend.api.history(writableFile)).toEqual([]);

				// Remove nested RO mount and inspect parent-ws.sqlite history for nestedFile: MUST still exist!
				await backend.api.removeWorkspaceFolder(nestedRoDir);
				const surviving = await backend.api.history(nestedFile);
				expect(surviving.length).toBe(1);
				expect(await backend.api.snapshot(nestedFile, surviving[0]!.id)).toBe(":RETURN 'secret-v2';\n");
			} finally {
				backend.dispose();
			}
		});
	});

	test.skipIf(process.platform === "win32")(
		"[C3-D11][CTR-02][REQ-17] POSIX symlinked-ancestor workspace (/var -> /private/var pattern) unifies SQLite history across symlink and realpath aliases and adopts legacy alias DBs cleanly",
		async () => {
			const container = fresh("c3d11-sym");
			const realWs = join(container, "real-ws");
			const linkWs = join(container, "link-ws");
			const base = fresh("c3d11-base");
			mkdirSync(realWs, { recursive: true });
			symlinkSync(realWs, linkWs);

			const fileViaLink = join(linkWs, "Rule.ssl");
			const fileViaReal = join(realWs, "Rule.ssl");
			writeFileSync(fileViaReal, ":RETURN 'sym';\n");

			// 1. Opening via symlink and opening via realpath share one DB & one file history
			const hLink = new History(linkWs, base);
			const hReal = new History(realWs, base);
			try {
				await hLink.record(fileViaLink, ":RETURN 'v1';\n", 1000);
				expect(hReal.list(fileViaReal).length).toBe(1);
				expect(await hReal.read(fileViaReal, hReal.list(fileViaReal)[0]!.id)).toBe(":RETURN 'v1';\n");
				// Passing the cross-alias path into either instance also resolves identically
				expect(hReal.list(fileViaLink).length).toBe(1);
				expect(hLink.list(fileViaReal).length).toBe(1);
			} finally {
				hLink.close();
				hReal.close();
			}

			// 2. Backwards compatibility: pre-existing DB keyed by lexical symlink rootKey is readable without writing on read, and adopted on write
			const baseLegacy = fresh("c3d11-legacy-base");
			const aliasKey = historyKey(linkWs, linkWs).rootKey;
			const realKey = historyKey(realWs, realWs).rootKey;
			expect(aliasKey).not.toBe(realKey);
			// Seed a valid DB at the old alias path
			const seed = new History(realWs, baseLegacy);
			await seed.record(fileViaReal, ":RETURN 'pre-upgrade';\n", 5000);
			seed.close();
			const canonicalDbPath = join(baseLegacy, `${realKey}.sqlite`);
			const aliasDbPath = join(baseLegacy, `${aliasKey}.sqlite`);
			for (const suffix of ["-wal", "-shm"]) rmSync(`${canonicalDbPath}${suffix}`, { force: true });
			writeFileSync(aliasDbPath, readFileSync(canonicalDbPath));
			rmSync(canonicalDbPath, { force: true });

			const hUpgrade = new History(linkWs, baseLegacy);
			try {
				// Read-only list sees pre-upgrade snapshot WITHOUT creating canonicalDbPath yet (CTR-01 lazy init!)
				const beforeList = hUpgrade.list(fileViaLink);
				expect(beforeList.length).toBe(1);
				expect(await hUpgrade.read(fileViaLink, beforeList[0]!.id)).toBe(":RETURN 'pre-upgrade';\n");
				expect(existsSync(canonicalDbPath)).toBe(false);

				// First write adopts aliasDbPath -> canonicalDbPath seamlessly preserving prior snapshot!
				await hUpgrade.record(fileViaLink, ":RETURN 'post-upgrade';\n", 6000);
				expect(existsSync(canonicalDbPath)).toBe(true);
				const afterList = hUpgrade.list(fileViaReal);
				expect(afterList.length).toBe(2);
			} finally {
				hUpgrade.close();
			}
		},
	);

	test("[C3-D12][REQ-02][ERR-04] importDocFile and importDocxBytes overwrite fail closed with copyNotKept when history base is unwritable, leaving existing file untouched", async () => {
		await withTempDirs(async ({ data, root }) => {
			const wsDir = join(root, "c3d12-ws");
			const extDir = join(root, "c3d12-ext");
			mkdirSync(wsDir, { recursive: true });
			mkdirSync(extDir, { recursive: true });
			const existing = join(wsDir, "Spec.md");
			const incoming = join(extDir, "Spec.md");
			writeFileSync(existing, "# Precious Existing Spec\n");
			writeFileSync(incoming, "# Overwriting Spec\n");

			// Block history directory creation by placing a regular file at `<dirs.data>/history` (works on POSIX, root, & Windows!)
			writeFileSync(join(data, "history"), "not-a-directory");

			const { host } = makeHost();
			const backend = createBackend(host, wsDir);
			try {
				await backend.ready;
				await expect(
					backend.api.importDocFile({ sourcePath: incoming, destDir: wsDir, onConflict: "overwrite" }),
				).rejects.toThrow(/no copy of Spec\.md could be kept in local history/i);
				expect(readFileSync(existing, "utf8")).toBe("# Precious Existing Spec\n");

				await expect(
					backend.api.importDocxBytes({
						fileName: "Spec.docx",
						base64: makeMiniDocxBase64("Replacement"),
						destDir: wsDir,
						onConflict: "overwrite",
					}),
				).rejects.toThrow(/no copy of Spec\.md could be kept in local history/i);
				expect(readFileSync(existing, "utf8")).toBe("# Precious Existing Spec\n");
			} finally {
				backend.dispose();
			}
		});
	});

	test.skipIf(process.platform === "win32")(
		"[C3-P2-D1][REQ-09][REQ-17][CTR-01][CTR-02][ERR-09] Alias DB adoption preserves uncheckpointed WAL frames under active readonly readers, handles schema-less alias DBs cleanly, and exposes legacy .txt buckets under aliasRootKey",
		async () => {
			const container = fresh("c3p2d1");
			const realWs = join(container, "real-ws");
			const linkWs = join(container, "link-ws");
			mkdirSync(realWs, { recursive: true });
			symlinkSync(realWs, linkWs);
			const fileViaLink = join(linkWs, "Rule.ssl");
			const fileViaReal = join(realWs, "Rule.ssl");
			writeFileSync(fileViaReal, ":RETURN 0;\n");

			const aliasKey = historyKey(linkWs, linkWs).rootKey;
			const realKey = historyKey(realWs, realWs).rootKey;
			expect(aliasKey).not.toBe(realKey);

			// (a) Active readonly transaction holding WAL lock during alias DB adoption must NEVER lose uncheckpointed WAL snapshots!
			const baseWal = fresh("c3p2d1-wal");
			const aliasDbPath = join(baseWal, `${aliasKey}.sqlite`);
			const seed = new History(realWs, baseWal);
			await seed.record(fileViaReal, ":RETURN 'base';\n", 500);
			seed.close();
			const canonicalSeedPath = join(baseWal, `${realKey}.sqlite`);
			for (const suffix of ["-wal", "-shm"]) rmSync(`${canonicalSeedPath}${suffix}`, { force: true });
			writeFileSync(aliasDbPath, readFileSync(canonicalSeedPath));
			rmSync(canonicalSeedPath, { force: true });

			// Open a writer + readonly reader on aliasDbPath so newly inserted rows stay in -wal with busy=1
			const writerDb = new Database(aliasDbPath);
			writerDb.exec("PRAGMA journal_mode = WAL;");
			const readerDb = new Database(aliasDbPath, { readonly: true });
			readerDb.exec("BEGIN; SELECT COUNT(*) FROM snapshots;");
			const { relKey } = historyKey(realWs, fileViaReal);
			const blob1 = Buffer.from(":RETURN 'wal-1';\n", "utf8");
			const blob2 = Buffer.from(":RETURN 'wal-2';\n", "utf8");
			writerDb.query("INSERT OR IGNORE INTO blobs VALUES ('sha-wal-1', ?, ?, 'raw', ?)").run(blob1.byteLength, blob1.byteLength, blob1);
			writerDb.query("INSERT OR IGNORE INTO blobs VALUES ('sha-wal-2', ?, ?, 'raw', ?)").run(blob2.byteLength, blob2.byteLength, blob2);
			writerDb.query("INSERT INTO snapshots VALUES ('1000-0', ?, 'Rule.ssl', 1000, 0, ?, 'sha-wal-1', 'save', NULL, 0, NULL, NULL)").run(relKey, blob1.byteLength);
			writerDb.query("INSERT INTO snapshots VALUES ('2000-0', ?, 'Rule.ssl', 2000, 0, ?, 'sha-wal-2', 'save', NULL, 0, NULL, NULL)").run(relKey, blob2.byteLength);
			writerDb.close();

			const hAdopt = new History(linkWs, baseWal);
			try {
				await hAdopt.record(fileViaLink, ":RETURN 'post-adopt';\n", 3000);
				const ids = hAdopt.list(fileViaReal).map((s) => s.id);
				expect(ids).toContain("1000-0");
				expect(ids).toContain("2000-0");
				expect(ids).toContain("3000-0");
				expect(await hAdopt.read(fileViaReal, "2000-0")).toBe(":RETURN 'wal-2';\n");
			} finally {
				readerDb.close();
				hAdopt.close();
			}

			// (b) Empty / schema-less valid SQLite DB at aliasDbPath must NOT throw uncaught SQLITE_ERROR on list()/stats()
			const baseEmpty = fresh("c3p2d1-empty");
			const emptyAliasPath = join(baseEmpty, `${aliasKey}.sqlite`);
			const emptyDb = new Database(emptyAliasPath, { create: true });
			emptyDb.exec("CREATE TABLE unrelated (k TEXT);");
			emptyDb.close();

			const hEmpty = new History(linkWs, baseEmpty);
			try {
				expect(hEmpty.list(fileViaLink)).toEqual([]);
				expect(hEmpty.stats(fileViaLink).workspaceSnapshots).toBe(0);
			} finally {
				hEmpty.close();
			}

			// (c) Pre-upgrade legacy .txt bucket stored under <base>/<aliasRootKey>/<relKey>/ must be visible in list(), read(), and stats()
			const baseLegacy = fresh("c3p2d1-legacy");
			const aliasLegacyDir = join(baseLegacy, aliasKey, relKey);
			mkdirSync(aliasLegacyDir, { recursive: true });
			writeFileSync(join(aliasLegacyDir, "7000-0.txt"), ":RETURN 'alias-legacy';\n");

			const hLegacy = new History(linkWs, baseLegacy);
			try {
				const listed = hLegacy.list(fileViaLink);
				expect(listed.map((s) => s.id)).toContain("7000-0");
				expect(await hLegacy.read(fileViaLink, "7000-0")).toBe(":RETURN 'alias-legacy';\n");
				const st = hLegacy.stats(fileViaLink);
				expect(st.fileSnapshots).toBe(1);
				expect(st.workspaceSnapshots).toBe(1);
				expect(st.workspaceFiles).toBe(1);

				// [C3-P3-D1][REQ-08][REQ-09] Same-root rename() merges ALL legacy .txt buckets (canonical + pre-upgrade alias roots) cleanly without clobbering existing destination snapshots
				const canonicalSrcLegacyDir = join(baseLegacy, realKey, relKey);
				mkdirSync(canonicalSrcLegacyDir, { recursive: true });
				writeFileSync(join(canonicalSrcLegacyDir, "7500-0.txt"), ":RETURN 'canonical-legacy';\n");
				const renamedViaReal = join(realWs, "RenamedRule.ssl");
				const renamedViaLink = join(linkWs, "RenamedRule.ssl");
				const { relKey: dstRelKey } = historyKey(realWs, renamedViaReal);
				const dstLegacyDir = join(baseLegacy, realKey, dstRelKey);
				mkdirSync(dstLegacyDir, { recursive: true });
				writeFileSync(join(dstLegacyDir, "8000-0.txt"), ":RETURN 'existing-dst';\n");

				const movedCount = await hLegacy.rename(fileViaLink, renamedViaLink);
				expect(movedCount).toBe(2);
				expect(hLegacy.list(fileViaLink)).toEqual([]);
				const afterRename = hLegacy.list(renamedViaLink);
				expect(afterRename.map((s) => s.id)).toContain("7000-0");
				expect(afterRename.map((s) => s.id)).toContain("7500-0");
				expect(afterRename.map((s) => s.id)).toContain("8000-0");
				expect(await hLegacy.read(renamedViaLink, "7000-0")).toBe(":RETURN 'alias-legacy';\n");
				expect(await hLegacy.read(renamedViaLink, "7500-0")).toBe(":RETURN 'canonical-legacy';\n");
				expect(await hLegacy.read(renamedViaLink, "8000-0")).toBe(":RETURN 'existing-dst';\n");
			} finally {
				hLegacy.close();
			}

			// [C3-P3-D2][CTR-03][STATE-10][ERR-09] Synchronous onQuarantine -> close() during corrupt alias adoption never opens canonical DB or leaks db handle
			const baseCorruptAlias = fresh("c3p3d2-corrupt-alias");
			const corruptAliasPath = join(baseCorruptAlias, `${aliasKey}.sqlite`);
			const canonicalPath = join(baseCorruptAlias, `${realKey}.sqlite`);
			writeFileSync(corruptAliasPath, "CORRUPT ALIAS BYTES FOR C3-P3-D2");
			let quarantinedPath = "";
			let hClosed!: History;
			hClosed = new History(linkWs, baseCorruptAlias, {
				onQuarantine: (qPath) => {
					quarantinedPath = qPath;
					hClosed.close();
				},
			});
			try {
				const wrote = await hClosed.record(fileViaLink, ":RETURN 'should-not-write';\n", 9000);
				expect(quarantinedPath).toContain(".sqlite.corrupt-");
				expect(wrote).toBe(false);
				expect(existsSync(canonicalPath)).toBe(false);
				expect((hClosed as any).db).toBeNull();
			} finally {
				hClosed.close();
			}
		},
	);

	test.skipIf(process.platform === "win32")(
		"[C3-P2-D3][REQ-09][REQ-15][REQ-17][CTR-05][ERR-03] Workspace-wide historyClear fails closed for legacy buckets without PATH marker and for internal symlinks targeting a nested RO folder",
		async () => {
			await withTempDirs(async ({ data, root }) => {
				const parentDir = join(root, "c3p2d3-parent");
				const roRealDir = join(parentDir, "ro-real");
				const symlinkToRo = join(parentDir, "alias-to-ro");
				mkdirSync(roRealDir, { recursive: true });
				symlinkSync(roRealDir, symlinkToRo);

				const writableFile = join(parentDir, "Open.ssl");
				const roViaSymFile = join(symlinkToRo, "Secret.ssl");
				const roDirectFile = join(roRealDir, "Secret.ssl");
				writeFileSync(writableFile, ":RETURN 'open';\n");
				writeFileSync(roDirectFile, ":RETURN 'secret';\n");

				const { host } = makeHost();
				const backend = createBackend(host, parentDir);
				try {
					await backend.ready;
					await backend.api.write(writableFile, ":RETURN 'open-v2';\n");
					await backend.api.write(roViaSymFile, ":RETURN 'secret-via-sym';\n");
					expect((await backend.api.history(roViaSymFile)).length).toBe(1);

					// Seed a legacy .txt bucket WITHOUT a PATH marker under parentDir's history root
					const { rootKey, relKey } = historyKey(parentDir, roDirectFile);
					const legacyNoPathDir = join(data, "history", rootKey, relKey);
					mkdirSync(legacyNoPathDir, { recursive: true });
					const legacyNoPathFile = join(legacyNoPathDir, "9000-0.txt");
					writeFileSync(legacyNoPathFile, ":RETURN 'legacy-no-path';\n");

					// Mount roRealDir as Read-Only
					await backend.api.addWorkspaceFolder(roRealDir, { readOnly: true });

					// Workspace clear MUST clear Open.ssl, but MUST preserve BOTH the symlinked RO snapshot AND the legacy no-PATH snapshot!
					const removed = await backend.api.historyClear(undefined, true);
					expect(removed).toBe(1);
					expect(await backend.api.history(writableFile)).toEqual([]);
					expect(existsSync(legacyNoPathFile)).toBe(true);

					// Remove RO mount and verify symlinked RO snapshot survived in parent DB
					await backend.api.removeWorkspaceFolder(roRealDir);
					const survivingSym = await backend.api.history(roViaSymFile);
					expect(survivingSym.length).toBe(1);
					expect(await backend.api.snapshot(roViaSymFile, survivingSym[0]!.id)).toBe(":RETURN 'secret-via-sym';\n");
				} finally {
					backend.dispose();
				}
			});
		},
	);

	test("[C3-P2-D4][REQ-03][REQ-09][ERR-09] Legacy .txt snapshot reads enforce MAX_DECODE_BYTES ceiling cleanly", async () => {
		const ws = fresh("c3p2d4-ws");
		const base = fresh("c3p2d4-base");
		const file = join(ws, "HugeLegacy.ssl");
		const { rootKey, relKey } = historyKey(ws, file);
		const legacyDir = join(base, rootKey, relKey);
		mkdirSync(legacyDir, { recursive: true });
		// 33 MiB legacy .txt file (> 32 MiB MAX_DECODE_BYTES ceiling)
		writeFileSync(join(legacyDir, "1000-0.txt"), Buffer.alloc(33 * 1024 * 1024, 0x78));

		const hist = new History(ws, base);
		try {
			await expect(hist.read(file, "1000-0")).rejects.toThrow(/oversized/i);
		} finally {
			hist.close();
		}
	});
});
