// Per-workspace SQLite persistence for Agent conversation threads (ADR 0052).
// Follows .agents/skills/ssl-studio-storage/SKILL.md: lazy init, mandatory 5 PRAGMAs,
// schema versioning, SHA-256 content-addressed gzipped blobs, bounded retention
// exempting pinned threads, Serial write serialization, and explicit close().
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentThreadEntryRecord, AgentThreadRecord, AgentThreadSummary } from "../shared/protocol";
import { historyKey, isCorruptSqliteError } from "./history";
import { dirs } from "./paths";
import { Serial } from "./serial";
import { fileKey } from "./workspace";

export const DEFAULT_MAX_AGENT_THREADS = 100;
export const DEFAULT_MAX_AGENT_ENTRIES_PER_THREAD = 500;
export const DEFAULT_AGENT_THREAD_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
export const DEFAULT_AGENT_THREAD_BUDGET_BYTES = 64 * 1024 * 1024;
/** Timestamps below Sep 2001 are synthetic unit-test clocks and are never age-pruned. */
const REAL_EPOCH_FLOOR = 1_000_000_000_000;
const GZIP_MIN_BYTES = 128;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;

const threadSerial = new Serial();
const sha256Hex = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");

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

function decodeBlob(encoding: string, data: Uint8Array): string {
	if (encoding === "gzip") {
		try {
			return Buffer.from(Bun.gunzipSync(data as Uint8Array<ArrayBuffer>)).toString("utf8");
		} catch {
			return "(corrupted compressed entry)";
		}
	}
	return Buffer.from(data).toString("utf8");
}

function sanitizeThreadTurnMeta(raw: unknown): AgentThreadEntryRecord["turn"] | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	const out: NonNullable<AgentThreadEntryRecord["turn"]> = {};
	if (Object.hasOwn(obj, "ticket") && typeof obj.ticket === "string" && obj.ticket.trim()) {
		out.ticket = obj.ticket.trim().slice(0, 128);
	}
	if (Object.hasOwn(obj, "codePath") && typeof obj.codePath === "string" && obj.codePath.trim()) {
		out.codePath = obj.codePath.trim().slice(0, 4096);
	}
	if (Object.hasOwn(obj, "codePart") && typeof obj.codePart === "string" && obj.codePart.trim()) {
		out.codePart = obj.codePart.trim().slice(0, 512);
	}
	if (Object.hasOwn(obj, "isCatalogPrompt") && typeof obj.isCatalogPrompt === "boolean") {
		out.isCatalogPrompt = obj.isCatalogPrompt;
	}
	return Object.keys(out).length ? out : undefined;
}

export function clampEntryText(text: string, maxBytes = MAX_ENTRY_BYTES): string {
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	const suffix = "\n… (truncated)";
	const suffixBytes = Buffer.byteLength(suffix, "utf8");
	const budget = Math.max(0, maxBytes - suffixBytes);
	let lo = 0;
	let hi = text.length;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (Buffer.byteLength(text.slice(0, mid), "utf8") <= budget) lo = mid;
		else hi = mid - 1;
	}
	if (lo > 0) {
		const code = text.charCodeAt(lo - 1);
		if (code >= 0xd800 && code <= 0xdbff) lo--;
	}
	return text.slice(0, lo) + suffix;
}

export type AgentThreadsOptions = {
	maxThreads?: number;
	maxEntriesPerThread?: number;
	maxAgeMs?: number;
	workspaceBudgetBytes?: number;
	/** Optional workspace identity path (e.g. `.ssl-workspace` file) so saved workspaces keep threads across Primary switches. */
	workspaceId?: string;
	/** Called once when a corrupt SQLite threads database is quarantined and reset (B9). */
	onQuarantine?: (quarantinePath: string, reason: string) => void;
};

type ThreadRow = {
	id: string;
	title: string;
	ticket: string | null;
	model: string | null;
	persona_id: string | null;
	pinned: number;
	created_at: number;
	updated_at: number;
	entry_count: number;
};

type EntryJoinRow = {
	seq: number;
	role: string;
	encoding: string;
	data: Uint8Array;
	meta: string | null;
	turn_json: string | null;
	tokens_in: number | null;
	tokens_out: number | null;
	cost: number | null;
	created_at: number | null;
};

export class AgentThreadsStore {
	readonly workspaceId: string;
	private normalizedRoot: string;
	private rootKey: string;
	private dbPath: string;
	private db: Database | null = null;
	private dbIdentity: { dev: number; ino: number } | null = null;
	private closed = false;
	private maxThreads: number;
	private maxEntriesPerThread: number;
	private maxAgeMs: number;
	private workspaceBudgetBytes: number;
	private onQuarantine?: (quarantinePath: string, reason: string) => void;

	constructor(
		root: string,
		readonly base = join(dirs.data, "agent"),
		options?: AgentThreadsOptions,
	) {
		this.normalizedRoot = resolve(root);
		this.workspaceId = options?.workspaceId ? resolve(options.workspaceId) : this.normalizedRoot;
		this.rootKey =
			this.workspaceId === this.normalizedRoot
				? historyKey(this.normalizedRoot, this.normalizedRoot).rootKey
				: createHash("sha256").update(fileKey(this.workspaceId)).digest("hex").slice(0, 16);
		this.dbPath = join(this.base, `${this.rootKey}.sqlite`);
		this.maxThreads = Math.max(1, options?.maxThreads ?? DEFAULT_MAX_AGENT_THREADS);
		this.maxEntriesPerThread = Math.max(1, options?.maxEntriesPerThread ?? DEFAULT_MAX_AGENT_ENTRIES_PER_THREAD);
		this.maxAgeMs = options?.maxAgeMs ?? DEFAULT_AGENT_THREAD_MAX_AGE_MS;
		this.workspaceBudgetBytes = options?.workspaceBudgetBytes ?? DEFAULT_AGENT_THREAD_BUDGET_BYTES;
		this.onQuarantine = options?.onQuarantine;
	}

	private closeHandle(): void {
		if (!this.db) return;
		try {
			this.db.close();
		} catch {
			// Ignore shutdown close errors.
		}
		this.db = null;
		this.dbIdentity = null;
	}

	/** Moves a corrupted SQLite DB aside to `.corrupt-<ts>`, clears WAL/SHM sidecars, and notifies once (B9). */
	private quarantineCorruptDb(reason: string): string {
		this.closeHandle();
		const stamp = Date.now();
		let quarantinePath = `${this.dbPath}.corrupt-${stamp}`;
		let n = 1;
		while (existsSync(quarantinePath)) {
			quarantinePath = `${this.dbPath}.corrupt-${stamp}-${n++}`;
		}
		if (existsSync(this.dbPath)) {
			try {
				renameSync(this.dbPath, quarantinePath);
			} catch {
				try {
					rmSync(this.dbPath, { force: true });
				} catch {
					// Best-effort recovery.
				}
			}
		}
		for (const suffix of ["-wal", "-shm"]) {
			try {
				rmSync(`${this.dbPath}${suffix}`, { force: true });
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
				CREATE TABLE IF NOT EXISTS threads (
					id TEXT PRIMARY KEY,
					title TEXT NOT NULL,
					ticket TEXT,
					model TEXT,
					persona_id TEXT,
					pinned INTEGER NOT NULL DEFAULT 0,
					created_at INTEGER NOT NULL,
					updated_at INTEGER NOT NULL
				);
				CREATE TABLE IF NOT EXISTS entries (
					thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
					seq INTEGER NOT NULL,
					role TEXT NOT NULL,
					blob_sha256 TEXT NOT NULL REFERENCES blobs(sha256),
					meta TEXT,
					turn_json TEXT,
					tokens_in INTEGER,
					tokens_out INTEGER,
					cost REAL,
					created_at INTEGER,
					PRIMARY KEY (thread_id, seq)
				);
				CREATE INDEX IF NOT EXISTS idx_threads_order ON threads (pinned DESC, updated_at DESC);
				CREATE INDEX IF NOT EXISTS idx_entries_blob ON entries (blob_sha256);
			`);
			db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')").run();
			db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('root', ?)").run(this.normalizedRoot);
			try {
				const st = statSync(this.dbPath);
				this.dbIdentity = { dev: st.dev, ino: st.ino };
			} catch {
				this.dbIdentity = null;
			}
			this.db = db;
			return db;
		} catch (err) {
			try {
				db.close();
			} catch {
				// Best-effort close on failed init.
			}
			throw err;
		}
	}

	private ensureDb(create: boolean): Database | null {
		if (this.closed) return null;
		if (this.db) {
			try {
				const st = statSync(this.dbPath);
				if (st.isFile() && (!this.dbIdentity || (st.dev === this.dbIdentity.dev && st.ino === this.dbIdentity.ino))) {
					return this.db;
				}
			} catch {
				// DB file deleted/replaced externally; close stale handle and reopen below.
			}
			this.closeHandle();
		}
		if (!create && !existsSync(this.dbPath)) return null;
		try {
			return this.openAndInitDb();
		} catch (err) {
			if (isCorruptSqliteError(err)) {
				this.quarantineCorruptDb(String((err as any)?.message ?? err));
				if (create && !this.closed) return this.openAndInitDb();
				return null;
			}
			throw err;
		}
	}

	/** Permanently closes the underlying SQLite connection so queued writes cannot reopen leaked handles (Windows EBUSY safety). */
	close(): void {
		this.closed = true;
		this.closeHandle();
	}

	private gcBlobs(db: Database): void {
		db.exec("DELETE FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT blob_sha256 FROM entries)");
	}

	private vacuumIncremental(db: Database): void {
		try {
			db.exec("PRAGMA incremental_vacuum(64);");
		} catch {
			// Best-effort page reclamation.
		}
	}

	/** Lists thread summaries (pinned first, then newest updated_at) without creating a DB if none exists. */
	list(): AgentThreadSummary[] {
		const db = this.ensureDb(false);
		if (!db) return [];
		try {
			const rows = db
				.query<ThreadRow, []>(
					`SELECT t.id, t.title, t.ticket, t.model, t.persona_id, t.pinned, t.created_at, t.updated_at,
					        (SELECT COUNT(*) FROM entries e WHERE e.thread_id = t.id) AS entry_count
					 FROM threads t
					 ORDER BY t.pinned DESC, t.updated_at DESC`,
				)
				.all();
			return rows.map((r) => ({
				id: r.id,
				title: r.title,
				updatedAt: r.updated_at,
				createdAt: r.created_at,
				entryCount: r.entry_count,
				...(r.ticket ? { ticket: r.ticket } : {}),
				...(r.model ? { model: r.model } : {}),
				...(r.persona_id ? { personaId: r.persona_id } : {}),
				...(r.pinned ? { pinned: true } : {}),
			}));
		} catch (err) {
			if (isCorruptSqliteError(err)) {
				this.quarantineCorruptDb(String((err as any)?.message ?? err));
				return [];
			}
			throw err;
		}
	}

	/** Loads a full thread record including all entries (returns null if not found or DB does not exist). */
	load(id: string): AgentThreadRecord | null {
		if (!id || !id.trim()) return null;
		const db = this.ensureDb(false);
		if (!db) return null;
		try {
			const row = db
				.query<Omit<ThreadRow, "entry_count">, [string]>(
					"SELECT id, title, ticket, model, persona_id, pinned, created_at, updated_at FROM threads WHERE id = ?",
				)
				.get(id.trim());
			if (!row) return null;
			const entryRows = db
				.query<EntryJoinRow, [string]>(
					`SELECT e.seq, e.role, b.encoding, b.data, e.meta, e.turn_json, e.tokens_in, e.tokens_out, e.cost, e.created_at
					 FROM entries e
					 JOIN blobs b ON b.sha256 = e.blob_sha256
					 WHERE e.thread_id = ?
					 ORDER BY e.seq ASC`,
				)
				.all(row.id);
			const entries: AgentThreadEntryRecord[] = [];
			for (const er of entryRows) {
				if (er.role !== "user" && er.role !== "agent" && er.role !== "note") continue;
				let turn: AgentThreadEntryRecord["turn"];
				if (er.turn_json) {
					try {
						turn = sanitizeThreadTurnMeta(JSON.parse(er.turn_json));
					} catch {
						// Ignore malformed turn metadata.
					}
				}
				entries.push({
					role: er.role,
					text: decodeBlob(er.encoding, er.data),
					...(er.meta ? { meta: er.meta } : {}),
					...(turn ? { turn } : {}),
					...(typeof er.tokens_in === "number" ? { tokensIn: er.tokens_in } : {}),
					...(typeof er.tokens_out === "number" ? { tokensOut: er.tokens_out } : {}),
					...(typeof er.cost === "number" ? { cost: er.cost } : {}),
					...(typeof er.created_at === "number" ? { createdAt: er.created_at } : {}),
				});
			}
			return {
				id: row.id,
				title: row.title,
				updatedAt: row.updated_at,
				createdAt: row.created_at,
				...(row.ticket ? { ticket: row.ticket } : {}),
				...(row.model ? { model: row.model } : {}),
				...(row.persona_id ? { personaId: row.persona_id } : {}),
				...(row.pinned ? { pinned: true } : {}),
				entries,
			};
		} catch (err) {
			if (isCorruptSqliteError(err)) {
				this.quarantineCorruptDb(String((err as any)?.message ?? err));
				return null;
			}
			throw err;
		}
	}

	private prune(db: Database, keepThreadId: string, now: number, keepIsPinned = false): boolean {
		let pruned = false;

		// 1. Unpinned thread count cap (do not deduct a slot when the kept thread is pinned).
		const unpinnedOffset = keepIsPinned ? this.maxThreads : Math.max(0, this.maxThreads - 1);
		const excess = db
			.query<{ id: string }, [string, number]>(
				"SELECT id FROM threads WHERE pinned = 0 AND id != ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?",
			)
			.all(keepThreadId, unpinnedOffset);
		for (const row of excess) {
			db.query("DELETE FROM threads WHERE id = ?").run(row.id);
			pruned = true;
		}

		// 2. Age / TTL pruning (only for real epoch timestamps; never evicts pinned threads).
		if (Number.isFinite(now) && now >= REAL_EPOCH_FLOOR && this.maxAgeMs > 0) {
			const cutoff = now - this.maxAgeMs;
			const aged = db
				.query("DELETE FROM threads WHERE pinned = 0 AND id != ? AND updated_at >= ? AND updated_at < ?")
				.run(keepThreadId, REAL_EPOCH_FLOOR, cutoff);
			if (aged.changes > 0) pruned = true;
		}

		if (pruned) this.gcBlobs(db);

		// 3. Workspace compressed-blob budget pruning (evict oldest unpinned threads until under budget).
		if (this.workspaceBudgetBytes > 0) {
			let totalStored =
				db.query<{ total: number }, []>("SELECT COALESCE(SUM(stored_bytes), 0) AS total FROM blobs").get()?.total ?? 0;
			let guard = 0;
			while (totalStored > this.workspaceBudgetBytes && guard < 10_000) {
				guard++;
				const victim = db
					.query<{ id: string }, [string]>(
						"SELECT id FROM threads WHERE pinned = 0 AND id != ? ORDER BY updated_at ASC LIMIT 1",
					)
					.get(keepThreadId);
				if (!victim) break;
				db.query("DELETE FROM threads WHERE id = ?").run(victim.id);
				this.gcBlobs(db);
				pruned = true;
				totalStored =
					db.query<{ total: number }, []>("SELECT COALESCE(SUM(stored_bytes), 0) AS total FROM blobs").get()?.total ?? 0;
			}
		}

		return pruned;
	}

	private upsertThreadInTx(
		db: Database,
		thread: AgentThreadRecord,
		cleanEntries: readonly AgentThreadEntryRecord[],
		now: number,
		runPrune = true,
	): boolean {
		const id = thread.id.trim();
		const title = (typeof thread.title === "string" && thread.title.trim() ? thread.title.trim() : "Agent conversation").slice(0, 160);
		const safeNow = Number.isFinite(now) ? now : Date.now();
		const updatedAt = typeof thread.updatedAt === "number" && Number.isFinite(thread.updatedAt) ? thread.updatedAt : safeNow;
		const existing = db.query<{ created_at: number; pinned: number }, [string]>("SELECT created_at, pinned FROM threads WHERE id = ?").get(id);
		const createdAt = existing?.created_at ?? (typeof thread.createdAt === "number" && Number.isFinite(thread.createdAt) ? thread.createdAt : updatedAt);
		const pinned = thread.pinned !== undefined ? (thread.pinned ? 1 : 0) : (existing?.pinned ?? 0);

		db.query(
			`INSERT INTO threads (id, title, ticket, model, persona_id, pinned, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   title = excluded.title,
			   ticket = excluded.ticket,
			   model = excluded.model,
			   persona_id = excluded.persona_id,
			   pinned = excluded.pinned,
			   updated_at = excluded.updated_at`,
		).run(
			id,
			title,
			thread.ticket?.trim() || null,
			thread.model?.trim() || null,
			thread.personaId?.trim() || null,
			pinned,
			createdAt,
			updatedAt,
		);
		db.query("DELETE FROM entries WHERE thread_id = ?").run(id);
		for (let seq = 0; seq < cleanEntries.length; seq++) {
			const e = cleanEntries[seq]!;
			const blob = encodeBlob(clampEntryText(e.text));
			db.query("INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)").run(
				blob.sha256,
				blob.rawBytes,
				blob.storedBytes,
				blob.encoding,
				blob.data,
			);
			const safeTurn = sanitizeThreadTurnMeta(e.turn);
			db.query(
				`INSERT INTO entries (thread_id, seq, role, blob_sha256, meta, turn_json, tokens_in, tokens_out, cost, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				seq,
				e.role,
				blob.sha256,
				e.meta ?? null,
				safeTurn ? JSON.stringify(safeTurn) : null,
				typeof e.tokensIn === "number" ? e.tokensIn : null,
				typeof e.tokensOut === "number" ? e.tokensOut : null,
				typeof e.cost === "number" ? e.cost : null,
				typeof e.createdAt === "number" ? e.createdAt : null,
			);
		}
		if (!runPrune) return false;
		this.gcBlobs(db);
		return this.prune(db, id, safeNow, pinned === 1);
	}

	/** Upserts a thread and its entries atomically, enforcing bounds and reclaiming orphaned blobs. */
	async save(thread: AgentThreadRecord, now?: number): Promise<void> {
		if (this.closed) return;
		const id = typeof thread.id === "string" ? thread.id.trim() : "";
		if (!id) throw new Error("Agent thread ID is required.");
		const rawEntries = Array.isArray(thread.entries) ? thread.entries : [];
		const cleanEntries = rawEntries
			.filter((e) => e && (e.role === "user" || e.role === "agent" || e.role === "note") && typeof e.text === "string" && e.text.trim().length > 0)
			.slice(-this.maxEntriesPerThread);
		if (!cleanEntries.length) return;
		const effectiveNow =
			typeof now === "number" && Number.isFinite(now)
				? now
				: typeof thread.updatedAt === "number" && Number.isFinite(thread.updatedAt)
					? thread.updatedAt
					: Date.now();

		await threadSerial.run(this.dbPath, async () => {
			if (this.closed) return;
			const runSave = () => {
				const db = this.ensureDb(true);
				if (!db) return;
				let pruned = false;
				const tx = db.transaction(() => {
					pruned = this.upsertThreadInTx(db, thread, cleanEntries, effectiveNow);
				});
				tx();
				if (pruned) this.vacuumIncremental(db);
			};
			try {
				runSave();
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					if (!this.closed) runSave();
					return;
				}
				throw err;
			}
		});
	}

	/** Atomically imports legacy `localStorage` threads that are not already present in SQLite. Returns count actually imported. */
	async importLegacy(threads: readonly AgentThreadRecord[]): Promise<number> {
		if (this.closed || !Array.isArray(threads) || !threads.length) return 0;
		const valid: { thread: AgentThreadRecord; entries: AgentThreadEntryRecord[] }[] = [];
		const seenIds = new Set<string>();
		for (const t of threads) {
			if (!t || typeof t.id !== "string") continue;
			const id = t.id.trim();
			if (!id || seenIds.has(id)) continue;
			const entries = (Array.isArray(t.entries) ? t.entries : [])
				.filter((e: AgentThreadEntryRecord) => e && (e.role === "user" || e.role === "agent" || e.role === "note") && typeof e.text === "string" && e.text.trim().length > 0)
				.slice(-this.maxEntriesPerThread);
			if (!entries.length) continue;
			seenIds.add(id);
			valid.push({ thread: t, entries });
		}
		if (!valid.length) return 0;

		return threadSerial.run(this.dbPath, async () => {
			if (this.closed) return 0;
			const runImport = (): number => {
				const db = this.ensureDb(true);
				if (!db) return 0;
				let imported = 0;
				let pruned = false;
				const tx = db.transaction(() => {
					const insertedIds: string[] = [];
					const nowMs = Date.now();
					for (const item of valid) {
						const id = item.thread.id.trim();
						const exists = db.query<{ id: string }, [string]>("SELECT id FROM threads WHERE id = ?").get(id);
						if (exists) continue;
						const effUpdated =
							typeof item.thread.updatedAt === "number" && Number.isFinite(item.thread.updatedAt)
								? item.thread.updatedAt
								: nowMs;
						this.upsertThreadInTx(db, item.thread, item.entries, effUpdated, false);
						insertedIds.push(id);
					}
					if (insertedIds.length > 0) {
						// Run one global prune pass at current time so newest threads win, TTL applies uniformly,
						// and older legacy threads never evict newer existing SQLite threads.
						this.gcBlobs(db);
						pruned = this.prune(db, "", nowMs, true);
						for (const id of insertedIds) {
							if (db.query<{ id: string }, [string]>("SELECT id FROM threads WHERE id = ?").get(id)) {
								imported++;
							}
						}
					}
				});
				tx();
				if (pruned) this.vacuumIncremental(db);
				return imported;
			};
			try {
				return runImport();
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					return this.closed ? 0 : runImport();
				}
				throw err;
			}
		});
	}

	/**
	 * Copies all threads, entries, and referenced blobs from this store into `target` (preserving pins & metadata,
	 * skipping thread IDs already present in `target`, and leaving this source DB untouched; Q1).
	 */
	async migrateTo(target: AgentThreadsStore): Promise<number> {
		if (this.closed || target.closed || this.dbPath === target.dbPath) return 0;
		const [firstKey, secondKey] = this.dbPath < target.dbPath ? [this.dbPath, target.dbPath] : [target.dbPath, this.dbPath];
		return threadSerial.run(firstKey, () =>
			threadSerial.run(secondKey, async () => {
				if (this.closed || target.closed) return 0;
				let srcThreads: Omit<ThreadRow, "entry_count">[];
				let srcEntriesByThread: Map<
					string,
					{
						seq: number;
						role: string;
						blob_sha256: string;
						raw_bytes: number;
						stored_bytes: number;
						encoding: string;
						data: Uint8Array;
						meta: string | null;
						turn_json: string | null;
						tokens_in: number | null;
						tokens_out: number | null;
						cost: number | null;
						created_at: number | null;
					}[]
				>;
				try {
					const srcDb = this.ensureDb(false);
					if (!srcDb) return 0;
					srcThreads = srcDb
						.query<Omit<ThreadRow, "entry_count">, []>(
							"SELECT id, title, ticket, model, persona_id, pinned, created_at, updated_at FROM threads ORDER BY pinned DESC, updated_at DESC",
						)
						.all();
					if (!srcThreads.length) return 0;
					srcEntriesByThread = new Map();
					const entryStmt = srcDb.query<
						{
							seq: number;
							role: string;
							blob_sha256: string;
							raw_bytes: number;
							stored_bytes: number;
							encoding: string;
							data: Uint8Array;
							meta: string | null;
							turn_json: string | null;
							tokens_in: number | null;
							tokens_out: number | null;
							cost: number | null;
							created_at: number | null;
						},
						[string]
					>(
						`SELECT e.seq, e.role, e.blob_sha256, b.raw_bytes, b.stored_bytes, b.encoding, b.data,
						        e.meta, e.turn_json, e.tokens_in, e.tokens_out, e.cost, e.created_at
						 FROM entries e
						 JOIN blobs b ON b.sha256 = e.blob_sha256
						 WHERE e.thread_id = ?
						 ORDER BY e.seq ASC`,
					);
					for (const t of srcThreads) {
						srcEntriesByThread.set(t.id, entryStmt.all(t.id));
					}
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						this.quarantineCorruptDb(String((err as any)?.message ?? err));
						return 0;
					}
					throw err;
				}

				const runCopy = (): number => {
					const dstDb = target.ensureDb(true);
					if (!dstDb) return 0;
					let copied = 0;
					let pruned = false;
					const tx = dstDb.transaction(() => {
						const insertedIds: string[] = [];
						for (const t of srcThreads) {
							const exists = dstDb.query<{ id: string }, [string]>("SELECT id FROM threads WHERE id = ?").get(t.id);
							if (exists) continue;
							const rows = (srcEntriesByThread.get(t.id) ?? []).slice(-target.maxEntriesPerThread);
							if (!rows.length) continue;
							dstDb
								.query(
									`INSERT INTO threads (id, title, ticket, model, persona_id, pinned, created_at, updated_at)
									 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
								)
								.run(t.id, t.title, t.ticket, t.model, t.persona_id, t.pinned, t.created_at, t.updated_at);
							for (let seq = 0; seq < rows.length; seq++) {
								const er = rows[seq]!;
								dstDb
									.query(
										"INSERT OR IGNORE INTO blobs (sha256, raw_bytes, stored_bytes, encoding, data) VALUES (?, ?, ?, ?, ?)",
									)
									.run(er.blob_sha256, er.raw_bytes, er.stored_bytes, er.encoding, er.data);
								let safeTurnJson: string | null = null;
								if (er.turn_json) {
									try {
										const cleaned = sanitizeThreadTurnMeta(JSON.parse(er.turn_json));
										if (cleaned) safeTurnJson = JSON.stringify(cleaned);
									} catch {
										// Drop malformed turn metadata during migration.
									}
								}
								dstDb
									.query(
										`INSERT INTO entries (thread_id, seq, role, blob_sha256, meta, turn_json, tokens_in, tokens_out, cost, created_at)
										 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
									)
									.run(
										t.id,
										seq,
										er.role,
										er.blob_sha256,
										er.meta,
										safeTurnJson,
										er.tokens_in,
										er.tokens_out,
										er.cost,
										er.created_at,
									);
							}
							insertedIds.push(t.id);
						}
						if (insertedIds.length > 0) {
							target.gcBlobs(dstDb);
							pruned = target.prune(dstDb, "", Date.now(), true);
							for (const id of insertedIds) {
								if (dstDb.query<{ id: string }, [string]>("SELECT id FROM threads WHERE id = ?").get(id)) {
									copied++;
								}
							}
						}
					});
					tx();
					if (pruned) target.vacuumIncremental(dstDb);
					return copied;
				};

				try {
					return runCopy();
				} catch (err) {
					if (isCorruptSqliteError(err)) {
						target.quarantineCorruptDb(String((err as any)?.message ?? err));
						return target.closed ? 0 : runCopy();
					}
					throw err;
				}
			}),
		);
	}

	/** Pins or unpins a saved thread (pinned threads are exempt from automatic pruning and default clear). */
	async setPinned(id: string, pinned: boolean): Promise<boolean> {
		if (this.closed || !id || !id.trim()) return false;
		return threadSerial.run(this.dbPath, async () => {
			if (this.closed) return false;
			const db = this.ensureDb(false);
			if (!db) return false;
			try {
				const res = db.query("UPDATE threads SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id.trim());
				return res.changes > 0;
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					return false;
				}
				throw err;
			}
		});
	}

	/** Deletes a single thread and collects orphaned blobs. */
	async remove(id: string): Promise<boolean> {
		if (this.closed || !id || !id.trim()) return false;
		return threadSerial.run(this.dbPath, async () => {
			if (this.closed) return false;
			const db = this.ensureDb(false);
			if (!db) return false;
			try {
				let changed = 0;
				const tx = db.transaction(() => {
					const res = db.query("DELETE FROM threads WHERE id = ?").run(id.trim());
					changed = res.changes;
					if (changed > 0) this.gcBlobs(db);
				});
				tx();
				if (changed > 0) this.vacuumIncremental(db);
				return changed > 0;
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					return false;
				}
				throw err;
			}
		});
	}

	/** Clears workspace agent threads (preserving pinned threads by default). Returns count of threads removed. */
	async clear(keepPinned = true): Promise<number> {
		if (this.closed) return 0;
		return threadSerial.run(this.dbPath, async () => {
			if (this.closed) return 0;
			const db = this.ensureDb(false);
			if (!db) return 0;
			try {
				let removedThreads = 0;
				const tx = db.transaction(() => {
					removedThreads =
						(keepPinned
							? db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM threads WHERE pinned = 0").get()?.c
							: db.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM threads").get()?.c) ?? 0;
					if (removedThreads > 0) {
						if (keepPinned) db.query("DELETE FROM threads WHERE pinned = 0").run();
						else db.query("DELETE FROM threads").run();
						this.gcBlobs(db);
					}
				});
				tx();
				if (removedThreads > 0) this.vacuumIncremental(db);
				return removedThreads;
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb(String((err as any)?.message ?? err));
					return 0;
				}
				throw err;
			}
		});
	}
}
