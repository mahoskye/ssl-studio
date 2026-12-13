// Local history: snapshots of workspace files kept outside the workspace in a
// per-workspace SQLite database with gzipped content-addressed deduplication
// (ADR 0052; ARCHITECTURE, "Settings and state"). Legacy `.txt` buckets from
// earlier versions remain readable transparently.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type { HistoryStats, Snapshot, SnapshotSource } from "../shared/protocol";
import { dirs } from "./paths";
import { Serial } from "./serial";
import { relativeWithinRoot, resolveRealPath } from "./workspace";

const DEFAULT_KEEP = 100;
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
/** Hard decompression / read ceiling for any single stored snapshot blob (defeats gzip bombs; C3-D3). */
export const MAX_DECODE_BYTES = 32 * 1024 * 1024;
/** As many copies larger than `MAX_SNAPSHOT_BYTES` as are kept of one file (`keep`): each is as large as the file was. */
const DEFAULT_KEEP_LARGE = 5;
/** Default retention window for unpinned snapshots (90 days). */
export const DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
/** Default compressed blob budget per workspace (128 MB). */
export const DEFAULT_WORKSPACE_BUDGET_BYTES = 128 * 1024 * 1024;
/** Timestamps below this (Sep 2001) are synthetic test clocks and are never age-pruned. */
const REAL_EPOCH_FLOOR = 1_000_000_000_000;
/** Minimum UTF-8 byte length before gzip compression is attempted. */
const GZIP_MIN_BYTES = 128;
/** Maximum text length for automatic line-delta computation on save. */
const MAX_DELTA_CHARS = 512 * 1024;

const SNAPSHOT_FILE = /^(\d+)-(\d+)\.txt$/;
const SNAPSHOT_ID = /^(\d+)-(\d+)$/;
const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

const hash16 = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 16);
const sha256Hex = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");
const historySerial = new Serial();

export type HistoryOptions = {
	keep?: number;
	keepLarge?: number;
	maxAgeMs?: number;
	workspaceBudgetBytes?: number;
	/** Called once when a corrupt SQLite history database is quarantined and reset (Q1). */
	onQuarantine?: (quarantinePath: string, reason: string) => void;
};

/** True when a bun:sqlite error indicates file corruption or non-database bytes (Q1). */
export function isCorruptSqliteError(err: unknown): boolean {
	const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
	const code = String((err as any)?.code ?? "").toUpperCase();
	return (
		code === "SQLITE_CORRUPT" ||
		code === "SQLITE_NOTADB" ||
		msg.includes("database disk image is malformed") ||
		msg.includes("file is not a database") ||
		msg.includes("not a database")
	);
}

function realOrResolved(p: string): string {
	const abs = resolve(p);
	try {
		return resolveRealPath(abs);
	} catch {
		return abs;
	}
}

/**
 * Strips `prefixRel` from `relPath` by segment-wise comparison so Unicode length-changing
 * case folds (e.g. Turkish `İ` U+0130 -> `i\u0307`) never shift character offsets (`C3-D2`).
 * Returns the trailing relative path (non-empty) when `relPath` is strictly beneath `prefixRel`, else `null`.
 */
function stripRelativePrefix(relPath: string, prefixRel: string, caseInsensitive = CASE_INSENSITIVE): string | null {
	const pSegs = prefixRel.replace(/\\/g, "/").split("/").filter(Boolean);
	if (pSegs.length === 0) return null;
	const rSegs = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
	if (rSegs.length <= pSegs.length) return null;
	for (let i = 0; i < pSegs.length; i++) {
		const a = caseInsensitive ? rSegs[i]!.toLowerCase() : rSegs[i]!;
		const b = caseInsensitive ? pSegs[i]!.toLowerCase() : pSegs[i]!;
		if (a !== b) return null;
	}
	return rSegs.slice(pSegs.length).join("/");
}

/** True when `relPath` equals or is nested beneath `prefixRel` using segment-wise comparison (`C3-D5`). */
function isUnderRelativePrefix(relPath: string, prefixRel: string, caseInsensitive = CASE_INSENSITIVE): boolean {
	const pSegs = prefixRel.replace(/\\/g, "/").split("/").filter(Boolean);
	if (pSegs.length === 0) return false;
	const rSegs = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
	if (rSegs.length < pSegs.length) return false;
	for (let i = 0; i < pSegs.length; i++) {
		const a = caseInsensitive ? rSegs[i]!.toLowerCase() : rSegs[i]!;
		const b = caseInsensitive ? pSegs[i]!.toLowerCase() : pSegs[i]!;
		if (a !== b) return false;
	}
	return true;
}

export function historyKey(root: string, path: string, caseInsensitive = CASE_INSENSITIVE): { rootKey: string; relKey: string; rel: string } {
	const normRoot = resolve(root).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
	const normPath = resolve(path).replace(/\\/g, "/");
	const rootCmp = caseInsensitive ? normRoot.toLowerCase() : normRoot;
	const pathCmp = caseInsensitive ? normPath.toLowerCase() : normPath;
	const insideRel = relativeWithinRoot(normRoot, normPath, caseInsensitive);
	const rel = insideRel !== null ? insideRel : relative(rootCmp, pathCmp).replace(/\\/g, "/");
	const relForHash = caseInsensitive ? rel.toLowerCase() : rel;
	return { rootKey: hash16(rootCmp), relKey: hash16(relForHash), rel };
}

/**
 * What the person is told when a file was saved and its snapshot could not be written: what is not kept, where
 * and why in the system's own words, and that the save itself worked. A save does not fail for it, so without
 * these words nobody knew, and a discard went on promising a copy in local history that was not made.
 */
export function historyNotKept(folder: string, saved: string, reason: string): string {
	return `Local history is not being kept: a copy of ${saved} could not be written to ${folder} (${reason}). The file itself was saved. Until that folder can be written there are no earlier versions to go back to, also not of a file that is discarded. This is said once, not at every save.`;
}

/**
 * What the person is told when a step that cannot be taken back (a discard, a replace) is refused because the copy
 * of the file for local history could not be made: the step was offered with the words that the file as it was is
 * kept there, and without the copy there is no way back from it.
 */
export function copyNotKept(name: string, reason: string): string {
	return `no copy of ${name} could be kept in local history (${reason}): the file is left as it is`;
}

function splitLines(text: string): string[] {
	if (!text) return [];
	const normalized = text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
	const lines = normalized.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/** Fast added/removed line counts between two file texts (exact LCS for normal diffs, O(N) multiset fallback for huge rewrites). */
export function computeLineDelta(before: string, after: string): { added: number; removed: number } {
	if (before === after) return { added: 0, removed: 0 };
	const a = splitLines(before);
	const b = splitLines(after);
	let start = 0;
	const minLen = Math.min(a.length, b.length);
	while (start < minLen && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	const midA = endA - start;
	const midB = endB - start;
	if (midA === 0) return { added: midB, removed: 0 };
	if (midB === 0) return { added: 0, removed: midA };

	if (midA * midB <= 250_000) {
		let prev = new Int32Array(midB + 1);
		let curr = new Int32Array(midB + 1);
		for (let i = 0; i < midA; i++) {
			const lineA = a[start + i];
			for (let j = 0; j < midB; j++) {
				if (lineA === b[start + j]) {
					curr[j + 1] = prev[j]! + 1;
				} else {
					const up = prev[j + 1]!;
					const left = curr[j]!;
					curr[j + 1] = up >= left ? up : left;
				}
			}
			const swap = prev;
			prev = curr;
			curr = swap;
			curr.fill(0);
		}
		const lcs = prev[midB]!;
		return { added: midB - lcs, removed: midA - lcs };
	}

	const counts = new Map<string, number>();
	for (let i = start; i < endA; i++) {
		const line = a[i]!;
		counts.set(line, (counts.get(line) ?? 0) + 1);
	}
	let common = 0;
	for (let j = start; j < endB; j++) {
		const line = b[j]!;
		const n = counts.get(line) ?? 0;
		if (n > 0) {
			common++;
			if (n === 1) counts.delete(line);
			else counts.set(line, n - 1);
		}
	}
	return { added: midB - common, removed: midA - common };
}

function encodeBlob(text: string): { sha256: string; rawBytes: number; storedBytes: number; encoding: "gzip" | "raw"; data: Uint8Array } {
	const raw = Buffer.from(text, "utf8");
	const sha256 = sha256Hex(raw);
	if (raw.byteLength >= GZIP_MIN_BYTES) {
		const gz = Bun.gzipSync(raw, { level: 6 });
		if (gz.byteLength < raw.byteLength) {
			return { sha256, rawBytes: raw.byteLength, storedBytes: gz.byteLength, encoding: "gzip", data: gz };
		}
	}
	return { sha256, rawBytes: raw.byteLength, storedBytes: raw.byteLength, encoding: "raw", data: raw };
}

function decodeBlob(encoding: string, data: Uint8Array, maxBytes = MAX_DECODE_BYTES): string {
	const ceiling = Math.max(1, maxBytes);
	if (encoding === "gzip") {
		try {
			const inflated = gunzipSync(data, { maxOutputLength: ceiling });
			return Buffer.from(inflated).toString("utf8");
		} catch (err: any) {
			if (err?.code === "ERR_BUFFER_TOO_LARGE" || err?.code === "ERR_OUT_OF_RANGE") {
				throw new Error("Corrupt or oversized compressed snapshot data");
			}
			throw new Error("Corrupt compressed snapshot data");
		}
	}
	if (encoding === "raw") {
		if (data.byteLength > ceiling) {
			throw new Error("Corrupt or oversized snapshot data");
		}
		return Buffer.from(data).toString("utf8");
	}
	throw new Error("Corrupt compressed snapshot data");
}

/** Reads a legacy `.txt` snapshot while enforcing the same `MAX_DECODE_BYTES` ceiling as SQLite blobs (`C3-P2-D4`). */
async function readLegacyText(filePath: string, maxBytes = MAX_DECODE_BYTES): Promise<string> {
	const st = statSync(filePath);
	if (st.size > maxBytes) {
		throw new Error("Corrupt or oversized snapshot data");
	}
	return Bun.file(filePath).text();
}

function validSource(value: unknown): SnapshotSource {
	switch (value) {
		case "save":
		case "discard":
		case "replace":
		case "import":
		case "restore":
		case "manual":
			return value;
		default:
			return "save";
	}
}

type SnapshotRow = {
	id: string;
	time: number;
	seq: number;
	size: number;
	sha256: string;
	source: string;
	label: string | null;
	pinned: number;
	added_lines: number | null;
	removed_lines: number | null;
};

function rowToSnapshot(row: SnapshotRow): Snapshot {
	const snap: Snapshot = {
		id: row.id,
		time: row.time,
		size: row.size,
		source: validSource(row.source),
	};
	if (row.label) snap.label = row.label;
	if (row.pinned) snap.pinned = true;
	if (typeof row.added_lines === "number") snap.added = row.added_lines;
	if (typeof row.removed_lines === "number") snap.removed = row.removed_lines;
	return snap;
}

function fileSizeOrZero(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
}

export class History {
	private lexicalRoot: string;
	private normalizedRoot: string;
	readonly rootKey: string;
	readonly dbPath: string;
	private aliasRootKey: string | null;
	private aliasDbPath: string | null;
	private activeDbPath: string;
	private db: Database | null = null;
	private dbIdentity: { dev: number; ino: number } | null = null;
	private closed = false;
	private keepLimit: number;
	private keepLargeLimit: number;
	private maxAgeMs: number;
	private workspaceBudgetBytes: number;
	private onQuarantine?: (quarantinePath: string, reason: string) => void;

	constructor(
		root: string,
		/** The folder the snapshots of every workspace are kept in. */
		readonly base = join(dirs.data, "history"),
		options?: HistoryOptions,
	) {
		this.lexicalRoot = resolve(root);
		this.normalizedRoot = realOrResolved(this.lexicalRoot);
		this.rootKey = historyKey(this.normalizedRoot, this.normalizedRoot).rootKey;
		this.dbPath = join(this.base, `${this.rootKey}.sqlite`);
		const lexKey = historyKey(this.lexicalRoot, this.lexicalRoot).rootKey;
		this.aliasRootKey = lexKey !== this.rootKey ? lexKey : null;
		this.aliasDbPath = this.aliasRootKey ? join(this.base, `${this.aliasRootKey}.sqlite`) : null;
		this.activeDbPath = this.dbPath;
		this.keepLimit = Math.max(1, options?.keep ?? DEFAULT_KEEP);
		this.keepLargeLimit = Math.max(1, options?.keepLarge ?? DEFAULT_KEEP_LARGE);
		this.maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
		this.workspaceBudgetBytes = options?.workspaceBudgetBytes ?? DEFAULT_WORKSPACE_BUDGET_BYTES;
		this.onQuarantine = options?.onQuarantine;
	}

	private bucket(path: string) {
		const abs = resolve(path);
		const normReal = this.normalizedRoot.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
		const normLex = this.lexicalRoot.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
		const normAbs = abs.replace(/\\/g, "/");
		let keyed: { rootKey: string; relKey: string; rel: string };
		if (relativeWithinRoot(normReal, normAbs, CASE_INSENSITIVE) !== null) {
			keyed = historyKey(this.normalizedRoot, abs);
		} else {
			const lexRel = relativeWithinRoot(normLex, normAbs, CASE_INSENSITIVE);
			if (lexRel !== null) {
				keyed = historyKey(this.normalizedRoot, lexRel ? join(this.normalizedRoot, lexRel) : this.normalizedRoot);
			} else {
				const realTarget = realOrResolved(abs);
				if (relativeWithinRoot(normReal, realTarget.replace(/\\/g, "/"), CASE_INSENSITIVE) !== null) {
					keyed = historyKey(this.normalizedRoot, realTarget);
				} else {
					keyed = historyKey(this.normalizedRoot, abs);
				}
			}
		}
		const legacyDir = join(this.base, keyed.rootKey, keyed.relKey);
		const legacyDirs = this.aliasRootKey ? [legacyDir, join(this.base, this.aliasRootKey, keyed.relKey)] : [legacyDir];
		return {
			rootKey: keyed.rootKey,
			relKey: keyed.relKey,
			rel: keyed.rel,
			legacyDir,
			legacyDirs,
		};
	}

	private legacyRoots(): string[] {
		const primary = join(this.base, this.rootKey);
		return this.aliasRootKey ? [primary, join(this.base, this.aliasRootKey)] : [primary];
	}

	private listLegacyDirs(dirsToScan: readonly string[]): Array<Snapshot & { seq: number; filePath: string }> {
		const byId = new Map<string, Snapshot & { seq: number; filePath: string }>();
		for (const dir of dirsToScan) {
			for (const item of this.listLegacy(dir)) {
				if (!byId.has(item.id)) {
					byId.set(item.id, { ...item, filePath: join(dir, `${item.id}.txt`) });
				}
			}
		}
		return [...byId.values()];
	}

	/** Closes the active SQLite fd without permanently retiring this History instance. */
	private closeHandle(): void {
		if (!this.db) return;
		try {
			this.db.close();
		} catch {
			// Ignore close errors during shutdown or handle reset.
		}
		this.db = null;
		this.dbIdentity = null;
	}

	/** Moves a corrupted SQLite DB aside to `.corrupt-<ts>`, clears WAL/SHM sidecars, and notifies once (Q1). */
	private quarantineCorruptDb(reason: string, targetPath = this.activeDbPath): string {
		this.closeHandle();
		const stamp = Date.now();
		let quarantinePath = `${targetPath}.corrupt-${stamp}`;
		let n = 1;
		while (existsSync(quarantinePath)) {
			quarantinePath = `${targetPath}.corrupt-${stamp}-${n++}`;
		}
		if (existsSync(targetPath)) {
			try {
				renameSync(targetPath, quarantinePath);
			} catch {
				try {
					rmSync(targetPath, { force: true });
				} catch {
					// Best-effort recovery.
				}
			}
		}
		for (const suffix of ["-wal", "-shm"]) {
			try {
				rmSync(`${targetPath}${suffix}`, { force: true });
			} catch {
				// Best-effort sidecar cleanup.
			}
		}
		try {
			this.onQuarantine?.(quarantinePath, reason);
		} catch {
			// Never let a notice callback abort DB recovery.
		}
		return quarantinePath;
	}

	/**
	 * Seamlessly adopts a pre-upgrade symlink-alias DB (`<aliasRootKey>.sqlite`) onto the canonical
	 * realpath DB (`<rootKey>.sqlite`) before the first mutation (`C3-D11`, `C3-P2-D1`).
	 * Uses SQLite `VACUUM INTO` into a temp file + atomic rename so uncheckpointed `-wal` frames
	 * are preserved even while another reader holds a WAL lock (`busy === 1`), and only unlinks
	 * the alias files when a final `wal_checkpoint(TRUNCATE)` completes cleanly with `busy === 0`.
	 */
	private adoptAliasDbIfNeeded(): void {
		if (this.closed || !this.aliasDbPath || existsSync(this.dbPath) || !existsSync(this.aliasDbPath)) return;
		if (this.db && this.activeDbPath === this.aliasDbPath) this.closeHandle();
		mkdirSync(this.base, { recursive: true });
		const tempPath = `${this.dbPath}.adopt-${process.pid}-${Date.now()}.tmp`;
		let cleanCheckpoint = false;
		try {
			const tmp = new Database(this.aliasDbPath);
			try {
				tmp.exec("PRAGMA busy_timeout = 5000;");
				const escaped = tempPath.replace(/'/g, "''");
				tmp.exec(`VACUUM INTO '${escaped}'`);
				try {
					// Avoid 5s stall when another reader holds WAL lock during optional cleanup; VACUUM INTO already preserved all frames.
					tmp.exec("PRAGMA busy_timeout = 0;");
					const ckpt = tmp
						.query<{ busy: number; log: number; checkpointed: number }, []>("PRAGMA wal_checkpoint(TRUNCATE);")
						.get();
					cleanCheckpoint = Boolean(ckpt && ckpt.busy === 0 && ckpt.checkpointed === ckpt.log);
				} catch {
					cleanCheckpoint = false;
				}
			} finally {
				tmp.close();
			}
			if (this.closed) {
				rmSync(tempPath, { force: true });
				return;
			}
			try {
				renameSync(tempPath, this.dbPath);
			} catch {
				copyFileSync(tempPath, this.dbPath);
				rmSync(tempPath, { force: true });
			}
		} catch (err) {
			rmSync(tempPath, { force: true });
			if (isCorruptSqliteError(err)) {
				this.quarantineCorruptDb(String((err as any)?.message ?? err), this.aliasDbPath);
				return;
			}
			throw err;
		}
		if (cleanCheckpoint) {
			for (const suffix of ["", "-wal", "-shm"]) {
				try {
					rmSync(`${this.aliasDbPath}${suffix}`, { force: true });
				} catch {
					// Best-effort cleanup of fully checkpointed alias files.
				}
			}
		}
		this.activeDbPath = this.dbPath;
	}

	private openReadonlyAliasDb(path: string): Database | null {
		const openCheck = (readonlyMode: boolean): Database | null => {
			const db = readonlyMode ? new Database(path, { readonly: true }) : new Database(path, { create: false });
			try {
				db.exec("PRAGMA busy_timeout = 5000;");
				if (!readonlyMode) db.exec("PRAGMA query_only = ON;");
				const hasSchema =
					db
						.query<{ c: number }, []>(
							"SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('snapshots', 'blobs')",
						)
						.get()?.c === 2;
				if (!hasSchema) {
					db.close();
					return null;
				}
				try {
					const st = statSync(path);
					this.dbIdentity = { dev: st.dev, ino: st.ino };
				} catch {
					this.dbIdentity = null;
				}
				this.activeDbPath = path;
				this.db = db;
				return db;
			} catch (err) {
				try {
					db.close();
				} catch {
					// Best-effort close on failed readonly open.
				}
				throw err;
			}
		};
		try {
			return openCheck(true);
		} catch (err) {
			// On macOS, opening a cleanly-closed WAL-mode SQLite DB in strict readonly mode without an
			// existing -shm sidecar throws SQLITE_CANTOPEN (errno 14). Retry with create:false + query_only=ON
			// so SQLite can map -shm for reading without ever creating or mutating any database content.
			const code = String((err as any)?.code ?? "").toUpperCase();
			if (code === "SQLITE_CANTOPEN" || (err as any)?.errno === 14) {
				return openCheck(false);
			}
			throw err;
		}
	}

	private openAndInitDb(): Database {
		mkdirSync(this.base, { recursive: true });
		const db = new Database(this.dbPath, { create: true });
		try {
			db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
			db.exec("PRAGMA journal_mode = WAL;");
			db.exec("PRAGMA synchronous = NORMAL;");
			db.exec("PRAGMA busy_timeout = 5000;");
			db.exec("PRAGMA foreign_keys = ON;");
			db.exec(`
				CREATE TABLE IF NOT EXISTS meta (
					key TEXT PRIMARY KEY,
					value TEXT NOT NULL
				);
				CREATE TABLE IF NOT EXISTS blobs (
					sha256 TEXT PRIMARY KEY,
					raw_bytes INTEGER NOT NULL,
					stored_bytes INTEGER NOT NULL,
					encoding TEXT NOT NULL,
					data BLOB NOT NULL
				);
				CREATE TABLE IF NOT EXISTS snapshots (
					id TEXT NOT NULL,
					rel_key TEXT NOT NULL,
					rel_path TEXT NOT NULL,
					time INTEGER NOT NULL,
					seq INTEGER NOT NULL,
					size INTEGER NOT NULL,
					sha256 TEXT NOT NULL REFERENCES blobs(sha256),
					source TEXT NOT NULL DEFAULT 'save',
					label TEXT,
					pinned INTEGER NOT NULL DEFAULT 0,
					added_lines INTEGER,
					removed_lines INTEGER,
					PRIMARY KEY (rel_key, id)
				);
				CREATE INDEX IF NOT EXISTS idx_snapshots_file_order ON snapshots (rel_key, time DESC, seq DESC);
				CREATE INDEX IF NOT EXISTS idx_snapshots_time ON snapshots (time ASC);
				CREATE INDEX IF NOT EXISTS idx_snapshots_sha256 ON snapshots (sha256);
			`);
			db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')").run();
			db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('root', ?)").run(this.normalizedRoot);
			try {
				const st = statSync(this.dbPath);
				this.dbIdentity = { dev: st.dev, ino: st.ino };
			} catch {
				this.dbIdentity = null;
			}
			this.activeDbPath = this.dbPath;
			this.db = db;
			return db;
		} catch (err) {
			try {
				db.close();
			} catch {
				// Best-effort close on failed initialization.
			}
			throw err;
		}
	}

	private ensureDb(create: boolean, forMutation = create): Database | null {
		if (this.closed) return null;
		if (forMutation) this.adoptAliasDbIfNeeded();
		if (this.closed) return null;
		const useReadonlyAlias = !forMutation && !existsSync(this.dbPath) && Boolean(this.aliasDbPath && existsSync(this.aliasDbPath));
		const targetPath = useReadonlyAlias ? this.aliasDbPath! : this.dbPath;
		if (this.db) {
			try {
				const st = statSync(targetPath);
				if (
					this.activeDbPath === targetPath &&
					st.isFile() &&
					(!this.dbIdentity || (st.dev === this.dbIdentity.dev && st.ino === this.dbIdentity.ino))
				) {
					return this.db;
				}
			} catch {
				// DB file or parent directory was deleted or replaced while open; close stale fd and reopen below.
			}
			this.closeHandle();
		}
		if (!create && !existsSync(targetPath)) return null;
		try {
			return useReadonlyAlias ? this.openReadonlyAliasDb(targetPath) : this.openAndInitDb();
		} catch (err) {
			if (isCorruptSqliteError(err)) {
				this.quarantineCorruptDb(String((err as any)?.message ?? err), targetPath);
				if (create && !this.closed) return this.openAndInitDb();
				return null;
			}
			throw err;
		}
	}

	/** Closes the underlying SQLite connection and blocks post-close queued writes from reopening handles (B7). */
	close(): void {
		this.closed = true;
		this.closeHandle();
	}

	private listLegacy(legacyDir: string): Array<Snapshot & { seq: number }> {
		if (!existsSync(legacyDir)) return [];
		let names: string[];
		try {
			names = readdirSync(legacyDir);
		} catch (e: any) {
			if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return [];
			throw e;
		}
		const entries: Array<Snapshot & { seq: number }> = [];
		for (const f of names) {
			const m = SNAPSHOT_FILE.exec(f);
			if (!m) continue;
			const time = Number(m[1]);
			const seq = Number(m[2]);
			if (!Number.isSafeInteger(time) || !Number.isSafeInteger(seq)) continue;
			try {
				const size = statSync(join(legacyDir, f)).size;
				entries.push({ id: `${m[1]}-${m[2]}`, time, size, source: "save", seq });
			} catch (e: any) {
				if (e?.code === "ENOENT") continue;
				throw e;
			}
		}
		return entries;
	}

	list(path: string): Snapshot[] {
		if (this.closed) return [];
		const { relKey, legacyDirs } = this.bucket(path);
		const byId = new Map<string, Snapshot & { seq: number }>();

		for (const item of this.listLegacyDirs(legacyDirs)) {
			const { filePath: _filePath, ...snap } = item;
			byId.set(item.id, snap);
		}

		const db = this.ensureDb(false);
		if (db) {
			try {
				const rows = db
					.query<SnapshotRow, [string]>(
						"SELECT id, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines FROM snapshots WHERE rel_key = ? ORDER BY time DESC, seq DESC",
					)
					.all(relKey);
				for (const row of rows) {
					byId.set(row.id, { ...rowToSnapshot(row), seq: row.seq });
				}
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
				} else {
					throw err;
				}
			}
		}
		if (this.closed) return [];

		const merged = [...byId.values()];
		merged.sort((a, b) => b.time - a.time || b.seq - a.seq);
		return merged.map(({ seq: _seq, ...snap }) => snap);
	}

	async read(path: string, id: string): Promise<string> {
		if (typeof id !== "string" || !SNAPSHOT_ID.test(id)) throw new Error("bad snapshot id");
		if (this.closed) throw new Error("history store closed");
		const { relKey, legacyDirs } = this.bucket(path);
		const db = this.ensureDb(false);
		if (db) {
			try {
				const row = db
					.query<{ encoding: string; data: Uint8Array }, [string, string]>(
						"SELECT b.encoding, b.data FROM snapshots s JOIN blobs b ON b.sha256 = s.sha256 WHERE s.rel_key = ? AND s.id = ?",
					)
					.get(relKey, id);
				if (row) return decodeBlob(row.encoding, row.data);
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
				} else {
					throw err;
				}
			}
		}
		if (this.closed) throw new Error("history store closed");
		for (const dir of legacyDirs) {
			const candidate = join(dir, `${id}.txt`);
			if (existsSync(candidate)) {
				return readLegacyText(candidate);
			}
		}
		return readLegacyText(join(legacyDirs[0]!, `${id}.txt`));
	}

	/**
	 * Saves `text` unless it equals the newest snapshot or exceeds the byte cap. Says whether a snapshot was
	 * written: one passed over wrote nothing, and so does not show that the folder can be written.
	 */
	async record(path: string, text: string, now = Date.now(), source: SnapshotSource = "save"): Promise<boolean> {
		if (typeof text !== "string") throw new Error("snapshot text must be a string");
		if (this.closed) return false;
		if (Buffer.byteLength(text, "utf8") > MAX_SNAPSHOT_BYTES) return false;
		const res = await this.snapshot(path, text, now, { source: validSource(source), throwOnClosed: false });
		return res.written;
	}

	/**
	 * Keeps `text` whatever its size: the copy of a file as it is, made before a step that cannot be taken back (a
	 * discard, a replace across files). Done when the text is in local history, written now or there already as the
	 * newest snapshot; throws when it could not be written. The byte cap is for saves, each of which leaves the
	 * file itself behind: a discard and a replace said that the file as it was is kept, and for a text over the cap
	 * (`record`) nothing was, with nothing said. Such a step is rare, and its copy is the only way back from it.
	 */
	async keep(path: string, text: string, now = Date.now(), source: SnapshotSource = "replace"): Promise<void> {
		if (typeof text !== "string") throw new Error("snapshot text must be a string");
		if (this.closed) throw new Error("history store closed");
		await this.snapshot(path, text, now, { source: validSource(source), throwOnClosed: true });
	}

	/**
	 * Creates a pinned manual checkpoint for `path`, or promotes the newest snapshot if its text matches `text`.
	 */
	async checkpoint(path: string, text: string, label?: string, now = Date.now()): Promise<Snapshot> {
		if (typeof text !== "string") throw new Error("snapshot text must be a string");
		if (this.closed) throw new Error("history store closed");
		const cleanLabel = typeof label === "string" && label.trim() ? label.trim().slice(0, 120) : undefined;
		const res = await this.snapshot(path, text, now, {
			source: "manual",
			label: cleanLabel,
			pinned: true,
			promoteDuplicate: true,
			throwOnClosed: true,
		});
		return res.snapshot;
	}

	/** Updates a snapshot's label and/or pinned state (migrating a legacy `.txt` snapshot into SQLite if needed). */
	async setLabel(path: string, id: string, label: string | null, pinned?: boolean): Promise<boolean> {
		if (typeof id !== "string" || !SNAPSHOT_ID.test(id)) throw new Error("bad snapshot id");
		if (this.closed) return false;
		const { relKey, rel, legacyDirs } = this.bucket(path);
		const cleanLabel = typeof label === "string" && label.trim() ? label.trim().slice(0, 120) : null;
		const cleanPinned = typeof pinned === "boolean" ? pinned : undefined;
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) return false;
			const db = this.ensureDb(false, true);
			if (db) {
				try {
					const existing = db
						.query<{ pinned: number }, [string, string]>("SELECT pinned FROM snapshots WHERE rel_key = ? AND id = ?")
						.get(relKey, id);
					if (existing) {
						const nextPinned = cleanPinned === undefined ? existing.pinned : cleanPinned ? 1 : 0;
						db.query("UPDATE snapshots SET label = ?, pinned = ? WHERE rel_key = ? AND id = ?").run(cleanLabel, nextPinned, relKey, id);
						return true;
					}
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
					} else {
						throw err;
					}
				}
			}
			if (this.closed) return false;
			// Transparent migration if user labels/pins a legacy `.txt` snapshot (checking both canonical and alias legacy roots).
			const legacyFile = legacyDirs.map((dir) => join(dir, `${id}.txt`)).find((candidate) => existsSync(candidate));
			if (!legacyFile) return false;
			const m = SNAPSHOT_ID.exec(id)!;
			const time = Number(m[1]);
			const seq = Number(m[2]);
			const text = await readLegacyText(legacyFile);
			if (this.closed) return false;
			const blob = encodeBlob(text);
			const migrateLegacy = () => {
				const targetDb = this.ensureDb(true);
				if (!targetDb) return false;
				const tx = targetDb.transaction(() => {
					targetDb
						.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)")
						.run(blob.sha256, blob.rawBytes, blob.storedBytes, blob.encoding, blob.data);
					targetDb
						.query(
							"INSERT OR REPLACE INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, 'save', ?, ?, NULL, NULL)",
						)
						.run(id, relKey, rel, time, seq, blob.rawBytes, blob.sha256, cleanLabel, cleanPinned ? 1 : 0);
				});
				tx();
				return true;
			};
			try {
				if (!migrateLegacy()) return false;
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					if (!migrateLegacy()) return false;
				} else {
					throw err;
				}
			}
			for (const dir of legacyDirs) rmSync(join(dir, `${id}.txt`), { force: true });
			return true;
		});
	}

	/** Deletes a single snapshot (from SQLite and/or legacy `.txt`) and collects any orphaned blob. */
	async remove(path: string, id: string): Promise<boolean> {
		if (typeof id !== "string" || !SNAPSHOT_ID.test(id)) throw new Error("bad snapshot id");
		if (this.closed) return false;
		const { relKey, legacyDirs } = this.bucket(path);
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) return false;
			let removed = false;
			const db = this.ensureDb(false, true);
			if (db) {
				try {
					let changed = 0;
					const tx = db.transaction(() => {
						const res = db.query("DELETE FROM snapshots WHERE rel_key = ? AND id = ?").run(relKey, id);
						changed = res.changes;
						if (changed > 0) this.gcBlobs(db);
					});
					tx();
					if (changed > 0) {
						removed = true;
						this.vacuumIncremental(db);
					}
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
					} else {
						throw err;
					}
				}
			}
			if (this.closed) return removed;
			for (const dir of legacyDirs) {
				const legacyFile = join(dir, `${id}.txt`);
				if (existsSync(legacyFile)) {
					rmSync(legacyFile, { force: true });
					removed = true;
				}
			}
			return removed;
		});
	}

	/** Clears history for a single file (preserving pinned snapshots by default). Returns count removed. */
	async clearFile(path: string, keepPinned = true): Promise<number> {
		if (this.closed) return 0;
		const { relKey, legacyDirs } = this.bucket(path);
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) return 0;
			let removed = 0;
			const db = this.ensureDb(false, true);
			if (db) {
				try {
					let changed = 0;
					const tx = db.transaction(() => {
						const res = keepPinned
							? db.query("DELETE FROM snapshots WHERE rel_key = ? AND pinned = 0").run(relKey)
							: db.query("DELETE FROM snapshots WHERE rel_key = ?").run(relKey);
						changed = res.changes;
						if (changed > 0) this.gcBlobs(db);
					});
					tx();
					removed += changed;
					if (changed > 0) this.vacuumIncremental(db);
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
					} else {
						throw err;
					}
				}
			}
			if (this.closed) return removed;
			const seenLegacy = new Set<string>();
			for (const dir of legacyDirs) {
				for (const legacy of this.listLegacy(dir)) {
					rmSync(join(dir, `${legacy.id}.txt`), { force: true });
					if (!seenLegacy.has(legacy.id)) {
						seenLegacy.add(legacy.id);
						removed++;
					}
				}
			}
			return removed;
		});
	}

	/**
	 * Clears local history across the workspace (preserving pinned snapshots by default, and skipping
	 * any snapshots belonging to nested read-only subpath prefixes in `excludedPrefixes` or matched by
	 * `isPathExcluded`, failing closed for internal symlinks and unmarked legacy `.txt` buckets; `C3-D5`, `C3-P2-D3`).
	 * Returns count removed.
	 */
	async clearWorkspace(
		keepPinned = true,
		excludedPrefixes: readonly string[] = [],
		isPathExcluded?: (relPath: string) => boolean,
	): Promise<number> {
		if (this.closed) return 0;
		const exclusions = excludedPrefixes.map((p) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
		const hasExclusions = exclusions.length > 0 || Boolean(isPathExcluded);
		const normRootSlash = this.normalizedRoot.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
		const isExcluded = (relPath: string): boolean => {
			if (!hasExclusions) return false;
			if (exclusions.some((prefix) => isUnderRelativePrefix(relPath, prefix, CASE_INSENSITIVE))) return true;
			if (isPathExcluded?.(relPath)) return true;
			// Resolve internal symlinks so a symlink targeting a nested RO folder is also excluded fail-closed (C3-P2-D3).
			const realTarget = realOrResolved(join(this.normalizedRoot, relPath));
			const realRel = relativeWithinRoot(normRootSlash, realTarget.replace(/\\/g, "/"), CASE_INSENSITIVE);
			if (realRel && exclusions.some((prefix) => isUnderRelativePrefix(realRel, prefix, CASE_INSENSITIVE))) return true;
			if (realRel && realRel !== relPath && isPathExcluded?.(realRel)) return true;
			return false;
		};
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) return 0;
			let removed = 0;
			const db = this.ensureDb(false, true);
			if (db) {
				try {
					let changed = 0;
					const tx = db.transaction(() => {
						if (!hasExclusions) {
							const res = keepPinned
								? db.query("DELETE FROM snapshots WHERE pinned = 0").run()
								: db.query("DELETE FROM snapshots").run();
							changed = res.changes;
						} else {
							const distinctFiles = db
								.query<{ rel_key: string; rel_path: string }, []>("SELECT DISTINCT rel_key, rel_path FROM snapshots")
								.all();
							for (const file of distinctFiles) {
								if (isExcluded(file.rel_path)) continue;
								const res = keepPinned
									? db.query("DELETE FROM snapshots WHERE rel_key = ? AND pinned = 0").run(file.rel_key)
									: db.query("DELETE FROM snapshots WHERE rel_key = ?").run(file.rel_key);
								changed += res.changes;
							}
						}
						if (changed > 0) this.gcBlobs(db);
					});
					tx();
					removed += changed;
					if (changed > 0) this.vacuumIncremental(db);
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
					} else {
						throw err;
					}
				}
			}
			if (this.closed) return removed;
			const seenLegacy = new Set<string>();
			for (const legacyRoot of this.legacyRoots()) {
				if (!existsSync(legacyRoot)) continue;
				try {
					if (!hasExclusions) {
						for (const bucketName of readdirSync(legacyRoot)) {
							for (const item of this.listLegacy(join(legacyRoot, bucketName))) {
								const k = `${bucketName}\0${item.id}`;
								if (!seenLegacy.has(k)) {
									seenLegacy.add(k);
									removed++;
								}
							}
						}
						rmSync(legacyRoot, { recursive: true, force: true });
					} else {
						for (const bucketName of readdirSync(legacyRoot)) {
							const bucketDir = join(legacyRoot, bucketName);
							const pathMarker = join(bucketDir, "PATH");
							// Fail closed when nested RO exclusions are active: unmarked legacy buckets cannot be proven writable (C3-P2-D3).
							if (!existsSync(pathMarker)) continue;
							try {
								const storedRel = readFileSync(pathMarker, "utf8").trim().replace(/\\/g, "/");
								if (!storedRel || isExcluded(storedRel)) continue;
							} catch {
								continue;
							}
							const items = this.listLegacy(bucketDir);
							for (const legacy of items) {
								rmSync(join(bucketDir, `${legacy.id}.txt`), { force: true });
								const k = `${bucketName}\0${legacy.id}`;
								if (!seenLegacy.has(k)) {
									seenLegacy.add(k);
									removed++;
								}
							}
						}
					}
				} catch {
					// Best-effort cleanup of legacy directory.
				}
			}
			return removed;
		});
	}

	/** Follows a file or directory rename so local history stays attached to the moved path. */
	async rename(oldPath: string, newPath: string): Promise<number> {
		if (this.closed) return 0;
		const prev = this.bucket(oldPath);
		const next = this.bucket(newPath);
		if (prev.relKey === next.relKey && prev.rel === next.rel) return 0;
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) return 0;
			let moved = 0;
			let deletedAny = false;
			const db = this.ensureDb(false, true);
			if (db) {
				try {
					const tx = db.transaction(() => {
						const moveRelKey = (fromKey: string, toKey: string, toRel: string) => {
							if (fromKey === toKey) {
								const res = db.query("UPDATE snapshots SET rel_path = ? WHERE rel_key = ?").run(toRel, fromKey);
								moved += res.changes;
								return;
							}
							const rows = db
								.query<SnapshotRow, [string]>(
									"SELECT id, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines FROM snapshots WHERE rel_key = ?",
								)
								.all(fromKey);
							for (const row of rows) {
								const res = db
									.query(
										"INSERT OR IGNORE INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
									)
									.run(
										row.id,
										toKey,
										toRel,
										row.time,
										row.seq,
										row.size,
										row.sha256,
										row.source,
										row.label,
										row.pinned,
										row.added_lines,
										row.removed_lines,
									);
								moved += res.changes;
							}
							const delRes = db.query("DELETE FROM snapshots WHERE rel_key = ?").run(fromKey);
							if (delRes.changes > 0) deletedAny = true;
						};

						// 1. Exact file rename
						moveRelKey(prev.relKey, next.relKey, next.rel);

						// 2. Folder rename (segment-wise prefix match safe under Unicode case folds; C3-D2)
						if (prev.rel) {
							const distinctFiles = db
								.query<{ rel_key: string; rel_path: string }, []>("SELECT DISTINCT rel_key, rel_path FROM snapshots")
								.all();
							for (const entry of distinctFiles) {
								const suffix = stripRelativePrefix(entry.rel_path, prev.rel, CASE_INSENSITIVE);
								if (suffix === null) continue;
								const updatedRel = next.rel ? `${next.rel}/${suffix}` : suffix;
								const updatedKey = historyKey(this.normalizedRoot, join(this.normalizedRoot, updatedRel)).relKey;
								moveRelKey(entry.rel_key, updatedKey, updatedRel);
							}
						}
						if (moved > 0 || deletedAny) this.gcBlobs(db);
					});
					tx();
					if (deletedAny) this.vacuumIncremental(db);
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
					} else {
						throw err;
					}
				}
			}
			if (this.closed) return moved;
			// Best-effort move/merge of ALL legacy file buckets (canonical + pre-upgrade alias roots) without clobbering existing destination snapshots (C3-P3-D1).
			for (const prevDir of prev.legacyDirs) {
				if (prevDir === next.legacyDir) {
					try {
						const marker = join(next.legacyDir, "PATH");
						if (existsSync(marker)) writeFileSync(marker, next.rel);
					} catch {
						// Best-effort PATH marker update on case-only rename.
					}
					continue;
				}
				if (!existsSync(prevDir)) continue;
				try {
					if (!existsSync(next.legacyDir)) {
						const count = this.listLegacy(prevDir).length;
						mkdirSync(dirname(next.legacyDir), { recursive: true });
						renameSync(prevDir, next.legacyDir);
						moved += count;
						const marker = join(next.legacyDir, "PATH");
						if (existsSync(marker)) writeFileSync(marker, next.rel);
					} else {
						for (const item of this.listLegacy(prevDir)) {
							const srcFile = join(prevDir, `${item.id}.txt`);
							const dstFile = join(next.legacyDir, `${item.id}.txt`);
							if (!existsSync(dstFile)) {
								renameSync(srcFile, dstFile);
								moved++;
							} else {
								rmSync(srcFile, { force: true });
							}
						}
						rmSync(prevDir, { recursive: true, force: true });
					}
				} catch {
					// Ignore cross-device or missing legacy folder errors.
				}
			}
			return moved;
		});
	}

	/**
	 * Migrates full snapshot history (blobs, labels, pins, deltas, sources — exact files, moved folder
	 * subtrees, and legacy `.txt` entries) from this workspace folder's SQLite store to `target` on a
	 * cross-root rename (Q3). Acquires per-DB serial locks in canonical path order to avoid deadlocks.
	 */
	async migrateTo(target: History, oldPath: string, newPath: string): Promise<number> {
		if (target === this || this.dbPath === target.dbPath) return this.rename(oldPath, newPath);
		if (this.closed || target.closed) return 0;
		const prev = this.bucket(oldPath);
		const next = target.bucket(newPath);
		const [firstLock, secondLock] = this.dbPath <= target.dbPath ? [this.dbPath, target.dbPath] : [target.dbPath, this.dbPath];

		return historySerial.run(firstLock, () =>
			historySerial.run(secondLock, async () => {
				if (this.closed || target.closed) return 0;

				type MigratedEntry = {
					fromRelKey: string;
					toRelKey: string;
					toRelPath: string;
					rows: Array<
						SnapshotRow & {
							raw_bytes: number;
							stored_bytes: number;
							encoding: string;
							data: Uint8Array;
						}
					>;
				};
				type LegacyMigrated = {
					filePath: string;
					id: string;
					time: number;
					seq: number;
					toRelKey: string;
					toRelPath: string;
					blob: ReturnType<typeof encodeBlob>;
				};

				const entries: MigratedEntry[] = [];
				const sqlIdsByKey = new Map<string, Set<string>>();
				const srcDb = this.ensureDb(false, true);
				if (srcDb) {
					try {
						const targets: Array<{ fromKey: string; toKey: string; toRel: string }> = [
							{ fromKey: prev.relKey, toKey: next.relKey, toRel: next.rel },
						];
						if (prev.rel) {
							const distinctFiles = srcDb
								.query<{ rel_key: string; rel_path: string }, []>("SELECT DISTINCT rel_key, rel_path FROM snapshots")
								.all();
							for (const file of distinctFiles) {
								const suffix = stripRelativePrefix(file.rel_path, prev.rel, CASE_INSENSITIVE);
								if (suffix === null) continue;
								const updatedRel = next.rel ? `${next.rel}/${suffix}` : suffix;
								const updatedKey = historyKey(target.normalizedRoot, join(target.normalizedRoot, updatedRel)).relKey;
								targets.push({ fromKey: file.rel_key, toKey: updatedKey, toRel: updatedRel });
							}
						}
						for (const item of targets) {
							const rows = srcDb
								.query<
									SnapshotRow & {
										raw_bytes: number;
										stored_bytes: number;
										encoding: string;
										data: Uint8Array;
									},
									[string]
								>(
									`SELECT s.id, s.time, s.seq, s.size, s.sha256, s.source, s.label, s.pinned, s.added_lines, s.removed_lines,
									        b.raw_bytes, b.stored_bytes, b.encoding, b.data
									 FROM snapshots s JOIN blobs b ON b.sha256 = s.sha256
									 WHERE s.rel_key = ?`,
								)
								.all(item.fromKey);
							if (rows.length > 0) {
								entries.push({ fromRelKey: item.fromKey, toRelKey: item.toKey, toRelPath: item.toRel, rows });
								sqlIdsByKey.set(item.fromKey, new Set(rows.map((r) => r.id)));
							}
						}
					} catch (err) {
						if (isCorruptSqliteError(err)) {
							this.quarantineCorruptDb(String((err as any)?.message ?? err));
						} else {
							throw err;
						}
					}
				}
				if (this.closed || target.closed) return 0;

				// Also migrate legacy `.txt` snapshots (exact file and nested folder buckets whose PATH matches).
				const legacyToMove: LegacyMigrated[] = [];
				const seenLegacyIds = new Map<string, Set<string>>();
				const collectLegacyBucket = async (dir: string, fromKey: string, toRelKey: string, toRelPath: string) => {
					const existingIds = sqlIdsByKey.get(fromKey);
					let seen = seenLegacyIds.get(fromKey);
					if (!seen) {
						seen = new Set();
						seenLegacyIds.set(fromKey, seen);
					}
					for (const snap of this.listLegacy(dir)) {
						if (existingIds?.has(snap.id) || seen.has(snap.id)) continue;
						seen.add(snap.id);
						const filePath = join(dir, `${snap.id}.txt`);
						try {
							const text = await readLegacyText(filePath);
							legacyToMove.push({
								filePath,
								id: snap.id,
								time: snap.time,
								seq: snap.seq,
								toRelKey,
								toRelPath,
								blob: encodeBlob(text),
							});
						} catch {
							// Skip vanished or oversized legacy file.
						}
					}
				};
				for (const dir of prev.legacyDirs) {
					await collectLegacyBucket(dir, prev.relKey, next.relKey, next.rel);
				}
				if (prev.rel) {
					for (const legacyRoot of this.legacyRoots()) {
						if (!existsSync(legacyRoot)) continue;
						try {
							for (const bucketName of readdirSync(legacyRoot)) {
								if (bucketName === prev.relKey) continue;
								const bucketDir = join(legacyRoot, bucketName);
								const pathMarker = join(bucketDir, "PATH");
								if (!existsSync(pathMarker)) continue;
								let storedRel = "";
								try {
									storedRel = readFileSync(pathMarker, "utf8").trim().replace(/\\/g, "/");
								} catch {
									continue;
								}
								const suffix = stripRelativePrefix(storedRel, prev.rel, CASE_INSENSITIVE);
								if (suffix === null) continue;
								const updatedRel = next.rel ? `${next.rel}/${suffix}` : suffix;
								const updatedKey = historyKey(target.normalizedRoot, join(target.normalizedRoot, updatedRel)).relKey;
								await collectLegacyBucket(bucketDir, bucketName, updatedKey, updatedRel);
							}
						} catch {
							// Best-effort legacy folder scan.
						}
					}
				}

				if (this.closed || target.closed) return 0;
				if (entries.length === 0 && legacyToMove.length === 0) return 0;

				// 1. Write into destination DB first so source data is never lost if destination fails or closes (D5).
				const writeDest = (): { committed: boolean; inserted: number } => {
					if (this.closed || target.closed) return { committed: false, inserted: 0 };
					const dstDb = target.ensureDb(true);
					if (!dstDb) return { committed: false, inserted: 0 };
					let inserted = 0;
					let skippedCollision = false;
					const tx = dstDb.transaction(() => {
						for (const entry of entries) {
							for (const row of entry.rows) {
								dstDb
									.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)")
									.run(row.sha256, row.raw_bytes, row.stored_bytes, row.encoding, row.data);
								const res = dstDb
									.query(
										"INSERT OR IGNORE INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
									)
									.run(
										row.id,
										entry.toRelKey,
										entry.toRelPath,
										row.time,
										row.seq,
										row.size,
										row.sha256,
										validSource(row.source),
										row.label,
										row.pinned,
										row.added_lines,
										row.removed_lines,
									);
								inserted += res.changes;
								if (res.changes === 0) skippedCollision = true;
							}
						}
						for (const item of legacyToMove) {
							dstDb
								.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)")
								.run(item.blob.sha256, item.blob.rawBytes, item.blob.storedBytes, item.blob.encoding, item.blob.data);
							const res = dstDb
								.query(
									"INSERT OR IGNORE INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, 'save', NULL, 0, NULL, NULL)",
								)
								.run(item.id, item.toRelKey, item.toRelPath, item.time, item.seq, item.blob.rawBytes, item.blob.sha256);
							inserted += res.changes;
							if (res.changes === 0) skippedCollision = true;
						}
						if (skippedCollision) target.gcBlobs(dstDb);
					});
					tx();
					return { committed: true, inserted };
				};

				let destResult: { committed: boolean; inserted: number } = { committed: false, inserted: 0 };
				try {
					destResult = writeDest();
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						target.quarantineCorruptDb(String((err as any)?.message ?? err));
						destResult = writeDest();
					} else {
						throw err;
					}
				}
				if (!destResult.committed) return 0;

				// 2. Clean source SQLite rows and orphan blobs ONLY after destination commit succeeds.
				if (entries.length > 0) {
					const activeSrc = this.ensureDb(false, true);
					if (activeSrc) {
						try {
							const tx = activeSrc.transaction(() => {
								for (const entry of entries) {
									activeSrc.query("DELETE FROM snapshots WHERE rel_key = ?").run(entry.fromRelKey);
								}
								this.gcBlobs(activeSrc);
							});
							tx();
							this.vacuumIncremental(activeSrc);
						} catch (err) {
							if (isCorruptSqliteError(err)) {
								this.quarantineCorruptDb(String((err as any)?.message ?? err));
							}
						}
					}
				}
				for (const item of legacyToMove) {
					rmSync(item.filePath, { force: true });
				}
				return destResult.inserted;
			}),
		);
	}

	/** Storage footprint statistics for one file (optional) and the whole workspace. */
	stats(path?: string): HistoryStats {
		const out: HistoryStats = {
			fileSnapshots: 0,
			fileRawBytes: 0,
			fileStoredBytes: 0,
			workspaceFiles: 0,
			workspaceSnapshots: 0,
			workspaceRawBytes: 0,
			workspaceStoredBytes: 0,
			dbBytes: 0,
		};
		if (this.closed) return out;

		const targetRelKey = path ? this.bucket(path).relKey : null;
		const sqlRelKeys = new Set<string>();
		const sqlIdsByRel = new Map<string, Set<string>>();

		const db = this.ensureDb(false);
		const measuredPath = db ? this.activeDbPath : this.dbPath;
		out.dbBytes = fileSizeOrZero(measuredPath) + fileSizeOrZero(`${measuredPath}-wal`);
		if (db) {
			try {
				const wsSnap = db
					.query<{ files: number; snaps: number; raw: number }, []>(
						"SELECT COUNT(DISTINCT rel_key) AS files, COUNT(*) AS snaps, COALESCE(SUM(size), 0) AS raw FROM snapshots",
					)
					.get();
				const wsBlob = db
					.query<{ stored: number }, []>("SELECT COALESCE(SUM(stored_bytes), 0) AS stored FROM blobs")
					.get();

				const tmpRelKeys = new Set<string>();
				const tmpIdsByRel = new Map<string, Set<string>>();
				const allPairs = db.query<{ rel_key: string; id: string }, []>("SELECT rel_key, id FROM snapshots").all();
				for (const pair of allPairs) {
					tmpRelKeys.add(pair.rel_key);
					let ids = tmpIdsByRel.get(pair.rel_key);
					if (!ids) {
						ids = new Set();
						tmpIdsByRel.set(pair.rel_key, ids);
					}
					ids.add(pair.id);
				}

				let fileSnaps = 0;
				let fileRaw = 0;
				let fileStored = 0;
				if (targetRelKey) {
					const fileSnap = db
						.query<{ snaps: number; raw: number }, [string]>(
							"SELECT COUNT(*) AS snaps, COALESCE(SUM(size), 0) AS raw FROM snapshots WHERE rel_key = ?",
						)
						.get(targetRelKey);
					const fileBlob = db
						.query<{ stored: number }, [string]>(
							"SELECT COALESCE(SUM(b.stored_bytes), 0) AS stored FROM blobs b WHERE b.sha256 IN (SELECT DISTINCT sha256 FROM snapshots WHERE rel_key = ?)",
						)
						.get(targetRelKey);
					fileSnaps = fileSnap?.snaps ?? 0;
					fileRaw = fileSnap?.raw ?? 0;
					fileStored = fileBlob?.stored ?? 0;
				}

				// Commit SQLite aggregates only after all queries succeed (D3: prevents partial counts leaking on mid-query corruption).
				out.workspaceFiles = wsSnap?.files ?? 0;
				out.workspaceSnapshots = wsSnap?.snaps ?? 0;
				out.workspaceRawBytes = wsSnap?.raw ?? 0;
				out.workspaceStoredBytes = wsBlob?.stored ?? 0;
				out.fileSnapshots = fileSnaps;
				out.fileRawBytes = fileRaw;
				out.fileStoredBytes = fileStored;
				for (const key of tmpRelKeys) sqlRelKeys.add(key);
				for (const [key, ids] of tmpIdsByRel) sqlIdsByRel.set(key, ids);
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					out.dbBytes = 0;
				} else {
					throw err;
				}
			}
		}
		if (this.closed) {
			out.dbBytes = 0;
			return out;
		}

		// Include all unmigrated legacy `.txt` buckets across canonical and alias legacy roots (B5, C3-P2-D1).
		const seenLegacyIdsByRel = new Map<string, Set<string>>();
		const countedLegacyFiles = new Set<string>();
		for (const legacyRoot of this.legacyRoots()) {
			if (!existsSync(legacyRoot)) continue;
			let bucketNames: string[] = [];
			try {
				bucketNames = readdirSync(legacyRoot);
			} catch {
				bucketNames = [];
			}
			for (const bucketName of bucketNames) {
				const legacy = this.listLegacy(join(legacyRoot, bucketName));
				if (!legacy.length) continue;
				const existingIds = sqlIdsByRel.get(bucketName);
				let seenIds = seenLegacyIdsByRel.get(bucketName);
				if (!seenIds) {
					seenIds = new Set();
					seenLegacyIdsByRel.set(bucketName, seenIds);
				}
				let unmigratedCount = 0;
				for (const item of legacy) {
					if (existingIds?.has(item.id) || seenIds.has(item.id)) continue;
					seenIds.add(item.id);
					unmigratedCount++;
					out.workspaceSnapshots++;
					out.workspaceRawBytes += item.size;
					out.workspaceStoredBytes += item.size;
					if (targetRelKey && bucketName === targetRelKey) {
						out.fileSnapshots++;
						out.fileRawBytes += item.size;
						out.fileStoredBytes += item.size;
					}
				}
				if (unmigratedCount > 0 && !sqlRelKeys.has(bucketName) && !countedLegacyFiles.has(bucketName)) {
					countedLegacyFiles.add(bucketName);
					out.workspaceFiles++;
				}
			}
		}

		return out;
	}

	private gcBlobs(db: Database): void {
		db.exec("DELETE FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM snapshots)");
	}

	private vacuumIncremental(db: Database): void {
		try {
			db.exec("PRAGMA incremental_vacuum(64);");
		} catch {
			// Best-effort page reclamation.
		}
	}

	/** Writes `text` as the newest snapshot, unless it is that already. Says whether it wrote one. */
	private async snapshot(
		path: string,
		text: string,
		now: number,
		opts: { source: SnapshotSource; label?: string; pinned?: boolean; promoteDuplicate?: boolean; throwOnClosed?: boolean },
	): Promise<{ written: boolean; snapshot: Snapshot }> {
		const { relKey, rel, legacyDirs } = this.bucket(path);
		const safeSource = validSource(opts.source);
		return historySerial.run(this.dbPath, async () => {
			if (this.closed) {
				if (opts.throwOnClosed) throw new Error("history store closed");
				return {
					written: false,
					snapshot: { id: `${now}-0`, time: now, size: Buffer.byteLength(text, "utf8"), source: safeSource },
				};
			}

			const runOnce = async (): Promise<{ written: boolean; snapshot: Snapshot }> => {
				const db = this.ensureDb(true);
				if (!db) {
					if (opts.throwOnClosed) throw new Error("history store closed");
					return {
						written: false,
						snapshot: { id: `${now}-0`, time: now, size: Buffer.byteLength(text, "utf8"), source: safeSource },
					};
				}
				const blob = encodeBlob(text);

				// Inspect newest snapshot (checking both SQLite and legacy `.txt` files across canonical/alias roots).
				const latestSql = db
					.query<SnapshotRow, [string]>(
						"SELECT id, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines FROM snapshots WHERE rel_key = ? ORDER BY time DESC, seq DESC LIMIT 1",
					)
					.get(relKey);
				const legacyList = this.listLegacyDirs(legacyDirs).sort((a, b) => b.time - a.time || b.seq - a.seq);
				const latestLegacy = legacyList[0] ?? null;

				const legacyIsNewer =
					latestLegacy !== null &&
					(!latestSql || latestLegacy.time > latestSql.time || (latestLegacy.time === latestSql.time && latestLegacy.seq > latestSql.seq));

				let prevText: string | null = null;
				if (!legacyIsNewer && latestSql) {
					if (latestSql.sha256 === blob.sha256) {
						if (opts.promoteDuplicate) {
							const nextLabel = opts.label !== undefined ? opts.label : latestSql.label;
							const nextPinned = opts.pinned ? 1 : latestSql.pinned;
							db.query("UPDATE snapshots SET label = ?, pinned = ? WHERE rel_key = ? AND id = ?").run(
								nextLabel,
								nextPinned,
								relKey,
								latestSql.id,
							);
							const updated: SnapshotRow = { ...latestSql, label: nextLabel, pinned: nextPinned };
							return { written: false, snapshot: rowToSnapshot(updated) };
						}
						return { written: false, snapshot: rowToSnapshot(latestSql) };
					}
					if (text.length <= MAX_DELTA_CHARS && latestSql.size <= MAX_DELTA_CHARS) {
						const prevBlob = db
							.query<{ encoding: string; data: Uint8Array }, [string]>("SELECT encoding, data FROM blobs WHERE sha256 = ?")
							.get(latestSql.sha256);
						if (prevBlob) {
							try {
								prevText = decodeBlob(prevBlob.encoding, prevBlob.data, MAX_DELTA_CHARS);
							} catch {
								prevText = null;
							}
						}
					}
				} else if (latestLegacy) {
					const legacyFile = latestLegacy.filePath;
					let legacyText: string | null = null;
					try {
						legacyText = await readLegacyText(legacyFile, MAX_DECODE_BYTES);
					} catch {
						// Legacy snapshot removed concurrently or oversized; continue recording.
						legacyText = null;
					}
					// Re-verify store wasn't closed or rotated while awaiting legacy file I/O (D6).
					if (this.closed || this.db !== db) {
						if (opts.throwOnClosed) throw new Error("history store closed");
						return {
							written: false,
							snapshot: { id: `${now}-0`, time: now, size: blob.rawBytes, source: safeSource },
						};
					}
					if (legacyText !== null) {
						if (legacyText === text) {
							if (!opts.promoteDuplicate) {
								const { seq: _seq, filePath: _filePath, ...snap } = latestLegacy;
								return { written: false, snapshot: snap };
							}
							// B6: Promote identical newest legacy `.txt` snapshot in-place into SQLite without duplicating.
							const nextLabel = opts.label ?? null;
							const nextPinned = opts.pinned ? 1 : 0;
							const migrateTx = db.transaction(() => {
								db.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)").run(
									blob.sha256,
									blob.rawBytes,
									blob.storedBytes,
									blob.encoding,
									blob.data,
								);
								db.query(
									"INSERT OR REPLACE INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, 'save', ?, ?, NULL, NULL)",
								).run(latestLegacy.id, relKey, rel, latestLegacy.time, latestLegacy.seq, blob.rawBytes, blob.sha256, nextLabel, nextPinned);
							});
							migrateTx();
							for (const dir of legacyDirs) rmSync(join(dir, `${latestLegacy.id}.txt`), { force: true });
							const promoted: SnapshotRow = {
								id: latestLegacy.id,
								time: latestLegacy.time,
								seq: latestLegacy.seq,
								size: blob.rawBytes,
								sha256: blob.sha256,
								source: "save",
								label: nextLabel,
								pinned: nextPinned,
								added_lines: null,
								removed_lines: null,
							};
							return { written: false, snapshot: rowToSnapshot(promoted) };
						}
						if (text.length <= MAX_DELTA_CHARS && legacyText.length <= MAX_DELTA_CHARS) {
							prevText = legacyText;
						}
					}
				}

				// Compute line delta against immediate predecessor when within fast bounds.
				const delta = prevText !== null ? computeLineDelta(prevText, text) : null;

				// Compute next sequence number for `now` across both SQLite and legacy `.txt`.
				const sqlMax = db
					.query<{ maxSeq: number | null }, [string, number]>(
						"SELECT MAX(seq) AS maxSeq FROM snapshots WHERE rel_key = ? AND time = ?",
					)
					.get(relKey, now)?.maxSeq;
				const legacySameMs = legacyList.filter((s) => s.time === now).map((s) => s.seq);
				const nextSeq = Math.max(-1, sqlMax ?? -1, ...legacySameMs) + 1;
				const id = `${now}-${nextSeq}`;
				const pinnedInt = opts.pinned ? 1 : 0;
				const labelVal = opts.label ?? null;

				let prunedAny = false;
				const tx = db.transaction(() => {
					db.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)").run(
						blob.sha256,
						blob.rawBytes,
						blob.storedBytes,
						blob.encoding,
						blob.data,
					);
					db.query(
						"INSERT INTO snapshots (id, rel_key, rel_path, time, seq, size, sha256, source, label, pinned, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
					).run(
						id,
						relKey,
						rel,
						now,
						nextSeq,
						blob.rawBytes,
						blob.sha256,
						safeSource,
						labelVal,
						pinnedInt,
						delta ? delta.added : null,
						delta ? delta.removed : null,
					);

					// 1. Per-file normal cap (<= MAX_SNAPSHOT_BYTES, unpinned only).
					const excessNormal = db
						.query<{ id: string }, [string, number, number]>(
							"SELECT id FROM snapshots WHERE rel_key = ? AND pinned = 0 AND size <= ? ORDER BY time DESC, seq DESC LIMIT -1 OFFSET ?",
						)
						.all(relKey, MAX_SNAPSHOT_BYTES, this.keepLimit);
					for (const row of excessNormal) {
						db.query("DELETE FROM snapshots WHERE rel_key = ? AND id = ?").run(relKey, row.id);
						prunedAny = true;
					}

					// 2. Per-file oversized cap (> MAX_SNAPSHOT_BYTES, unpinned only).
					const excessLarge = db
						.query<{ id: string }, [string, number, number]>(
							"SELECT id FROM snapshots WHERE rel_key = ? AND pinned = 0 AND size > ? ORDER BY time DESC, seq DESC LIMIT -1 OFFSET ?",
						)
						.all(relKey, MAX_SNAPSHOT_BYTES, this.keepLargeLimit);
					for (const row of excessLarge) {
						db.query("DELETE FROM snapshots WHERE rel_key = ? AND id = ?").run(relKey, row.id);
						prunedAny = true;
					}

					// 3. Age / TTL pruning (only for real epoch timestamps; never evicts pinned snapshots).
					if (now >= REAL_EPOCH_FLOOR && this.maxAgeMs > 0) {
						const cutoff = now - this.maxAgeMs;
						const aged = db
							.query("DELETE FROM snapshots WHERE pinned = 0 AND time >= ? AND time < ? AND NOT (rel_key = ? AND id = ?)")
							.run(REAL_EPOCH_FLOOR, cutoff, relKey, id);
						if (aged.changes > 0) prunedAny = true;
					}

					if (prunedAny) this.gcBlobs(db);

					// 4. Workspace compressed-blob budget pruning (evict oldest unpinned snapshots until under budget).
					if (this.workspaceBudgetBytes > 0) {
						let totalStored =
							db.query<{ total: number }, []>("SELECT COALESCE(SUM(stored_bytes), 0) AS total FROM blobs").get()?.total ?? 0;
						let guard = 0;
						while (totalStored > this.workspaceBudgetBytes && guard < 10_000) {
							guard++;
							const victim = db
								.query<{ rel_key: string; id: string }, [string, string]>(
									"SELECT rel_key, id FROM snapshots WHERE pinned = 0 AND NOT (rel_key = ? AND id = ?) ORDER BY time ASC, seq ASC LIMIT 1",
								)
								.get(relKey, id);
							if (!victim) break;
							db.query("DELETE FROM snapshots WHERE rel_key = ? AND id = ?").run(victim.rel_key, victim.id);
							this.gcBlobs(db);
							prunedAny = true;
							totalStored =
								db.query<{ total: number }, []>("SELECT COALESCE(SUM(stored_bytes), 0) AS total FROM blobs").get()?.total ?? 0;
						}
					}
				});
				tx();

				if (prunedAny) this.vacuumIncremental(db);

				const created: Snapshot = {
					id,
					time: now,
					size: blob.rawBytes,
					source: safeSource,
					...(labelVal ? { label: labelVal } : {}),
					...(pinnedInt ? { pinned: true } : {}),
					...(delta ? { added: delta.added, removed: delta.removed } : {}),
				};
				return { written: true, snapshot: created };
			};

			try {
				return await runOnce();
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					return await runOnce();
				}
				throw err;
			}
		});
	}
}
