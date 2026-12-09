// Per-workspace SQLite persistence for non-secret Debugger state (ADR 0052 & ADR 0055):
// breakpoints, watch expressions, recent parameter drafts, and selected SQL fixtures.
// Credentials and auth tokens are NEVER stored here.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { DebugBreakpoint, DebugParamInput, DebugPersistedState } from "../shared/debugProtocol";
import { collapsePath } from "../shared/paths";
import { sameWorkspaceId } from "../shared/workspaceFile";
import { historyKey } from "./history";
import { dirs } from "./paths";
import { Serial } from "./serial";
import { fileKey, isPathInsideRoot } from "./workspace";

const SCHEMA_VERSION = "1";
const MAX_BREAKPOINTS = 500;
const MAX_WATCHES = 100;
const MAX_RECENT_PARAM_TARGETS = 60;
const MAX_FIXTURES = 100;
const MAX_TEXT_LEN = 4096;
const STATE_KEY = "workspace_debug_state";

const debugStoreSerial = new Serial();

export function emptyDebugPersistedState(): DebugPersistedState {
	return {
		breakpoints: [],
		watches: [],
		recentParams: {},
		selectedFixtures: null,
	};
}

function capString(val: unknown, maxLen = MAX_TEXT_LEN): string {
	if (typeof val !== "string") return "";
	return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function normalizeRoots(roots?: string | readonly string[]): string[] {
	if (!roots) return [];
	return typeof roots === "string" ? [roots] : [...roots];
}

function isInsideAnyDebugRoot(roots: readonly string[], candidate: string): boolean {
	if (!roots.length) return true;
	return roots.some((r) => isPathInsideRoot(r, candidate, true));
}

function sanitizeBreakpoints(raw: unknown, roots?: string | readonly string[]): DebugBreakpoint[] {
	if (!Array.isArray(raw)) return [];
	const rootList = normalizeRoots(roots);
	const out: DebugBreakpoint[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const bp = item as Record<string, unknown>;
		const rawPath = capString(bp.path).trim();
		const line = typeof bp.line === "number" && Number.isInteger(bp.line) && bp.line >= 1 ? bp.line : 0;
		if (!rawPath || !line) continue;
		let path = rawPath;
		if (rootList.length) {
			if (!isAbsolute(rawPath)) continue;
			path = resolve(rawPath);
			if (!isInsideAnyDebugRoot(rootList, path)) continue;
		}
		const key = `${fileKey(path)}\0${line}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const cond = capString(bp.condition).trim();
		const hitCond = capString(bp.hitCondition).trim();
		const logMsg = capString(bp.logMessage).trim();
		const id = capString(bp.id, 512).trim();
		out.push({
			id: id || `bp_${path}_${line}`,
			path,
			line,
			enabled: bp.enabled !== false,
			...(cond ? { condition: cond } : {}),
			...(hitCond ? { hitCondition: hitCond } : {}),
			...(logMsg ? { logMessage: logMsg } : {}),
		});
		if (out.length >= MAX_BREAKPOINTS) break;
	}
	return out;
}

function sanitizeWatches(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const trimmed = capString(item).trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
		if (out.length >= MAX_WATCHES) break;
	}
	return out;
}

const VALID_PARAM_TYPES = new Set(["string", "number", "boolean", "date", "null", "json"]);

function isForeignAbsolutePath(p: string): boolean {
	return /^[a-zA-Z]:/.test(p) || p.startsWith("\\\\") || p.startsWith("//") || p.startsWith("\\");
}

function sanitizeRecentParams(raw: unknown, roots?: string | readonly string[]): Record<string, DebugParamInput[]> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const rootList = normalizeRoots(roots);
	const entries: [string, DebugParamInput[]][] = [];
	for (const [target, list] of Object.entries(raw as Record<string, unknown>)) {
		const safeTarget = capString(target, 1024);
		if (!safeTarget || safeTarget === "__proto__" || safeTarget === "constructor" || safeTarget === "prototype") continue;
		if (!Array.isArray(list)) continue;
		if (rootList.length) {
			const sep = safeTarget.indexOf("::");
			const rawPath = (sep >= 0 ? safeTarget.slice(0, sep) : safeTarget).trim();
			if (!rawPath) continue;
			if (isAbsolute(rawPath)) {
				if (!isInsideAnyDebugRoot(rootList, resolve(rawPath))) continue;
			} else {
				if (isForeignAbsolutePath(rawPath)) continue;
				const collapsed = collapsePath(rawPath.replace(/\\/g, "/"));
				if (!collapsed || collapsed === ".." || collapsed.startsWith("../") || collapsed.startsWith("/")) continue;
				if (!isInsideAnyDebugRoot(rootList, resolve(rootList[0]!, collapsed))) continue;
			}
		}
		const params: DebugParamInput[] = [];
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			const p = item as Record<string, unknown>;
			const name = capString(p.name, 256).trim();
			if (!name) continue;
			const type = typeof p.type === "string" && VALID_PARAM_TYPES.has(p.type) ? (p.type as DebugParamInput["type"]) : "string";
			const value = typeof p.value === "string" ? capString(p.value) : capString(String(p.value ?? ""));
			params.push({ name, type, value });
			if (params.length >= 64) break;
		}
		entries.push([safeTarget, params]);
	}
	// Retain the most recently updated targets (tail) rather than silently dropping the 61st+ target.
	const kept = entries.length > MAX_RECENT_PARAM_TARGETS ? entries.slice(-MAX_RECENT_PARAM_TARGETS) : entries;
	const out: Record<string, DebugParamInput[]> = {};
	for (const [k, v] of kept) out[k] = v;
	return out;
}

function sanitizeFixtures(raw: unknown, roots?: string | readonly string[]): string[] | null {
	if (raw === null || raw === undefined) return null;
	if (!Array.isArray(raw)) return null;
	const rootList = normalizeRoots(roots);
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const rawPath = capString(item).trim();
		if (!rawPath) continue;
		let trimmed = rawPath;
		if (rootList.length) {
			if (!isAbsolute(rawPath)) continue;
			trimmed = resolve(rawPath);
			if (!isInsideAnyDebugRoot(rootList, trimmed)) continue;
		}
		const k = fileKey(trimmed);
		if (seen.has(k)) continue;
		seen.add(k);
		out.push(trimmed);
		if (out.length >= MAX_FIXTURES) break;
	}
	return out;
}

export function sanitizePersistedDebugState(raw: unknown, roots?: string | readonly string[]): DebugPersistedState {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyDebugPersistedState();
	const obj = raw as Record<string, unknown>;
	return {
		breakpoints: sanitizeBreakpoints(obj.breakpoints, roots),
		watches: sanitizeWatches(obj.watches),
		recentParams: sanitizeRecentParams(obj.recentParams, roots),
		selectedFixtures: sanitizeFixtures(obj.selectedFixtures, roots),
	};
}

function matchRelativeTail(candidate: string, base: string): string | null {
	const candNorm = fileKey(candidate).replace(/\\/g, "/").replace(/\/+$/, "");
	const baseNorm = fileKey(base).replace(/\\/g, "/").replace(/\/+$/, "");
	if (candNorm === baseNorm) return "";
	if (!candNorm.startsWith(`${baseNorm}/`)) return null;
	const directRel = relative(resolve(base), resolve(candidate));
	if (directRel && !directRel.startsWith("..") && !isAbsolute(directRel)) return directRel;
	return candNorm.slice(baseNorm.length + 1);
}

function remapTargetPath(candidate: string, fromPath: string, toPath: string): string | null {
	const tail = matchRelativeTail(candidate, fromPath);
	if (tail === null) return null;
	return tail === "" ? resolve(toPath) : join(resolve(toPath), tail);
}

function isCorruptSqliteError(err: unknown): boolean {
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

function isWinOrUncWorkspaceId(rawId: string): boolean {
	return /^[a-zA-Z]:[\\/]/.test(rawId) || rawId.startsWith("\\\\") || (rawId.startsWith("//") && rawId[2] !== "/");
}

function normalizeWorkspaceIdForStore(rawId: string): { id: string; key: string } {
	// On POSIX, avoid calling path.resolve() on synthetic/Windows drive or UNC paths
	// (e.g. C:\Work\App.ssl-workspace, \\server\share\ws, //server/share/a/../ws) and collapse `.`/`..` cleanly (C3-D6).
	if (process.platform !== "win32" && isWinOrUncWorkspaceId(rawId)) {
		const collapsed = collapsePath(rawId);
		return { id: collapsed, key: collapsed };
	}
	const resolved = resolve(rawId);
	return { id: resolved, key: fileKey(resolved) };
}

export class DebugStateStore {
	readonly root: string;
	readonly workspaceId: string;
	private readonly rootFileKey: string;
	private readonly workspaceIdFileKey: string;
	private readonly getRoots: () => readonly string[];
	private dbPath: string;
	private db: Database | null = null;
	private dbIdentity: { dev: number; ino: number } | null = null;
	private closed = false;

	constructor(workspaceRoot: string, opts?: { workspaceId?: string; getRoots?: () => readonly string[] }) {
		const normRoot = normalizeWorkspaceIdForStore(workspaceRoot);
		this.root = normRoot.id;
		this.rootFileKey = normRoot.key;
		if (opts?.workspaceId) {
			const norm = normalizeWorkspaceIdForStore(opts.workspaceId);
			this.workspaceId = norm.id;
			this.workspaceIdFileKey = norm.key;
		} else {
			this.workspaceId = this.root;
			this.workspaceIdFileKey = this.rootFileKey;
		}
		this.getRoots = opts?.getRoots ?? (() => [this.root]);
		const isForeignRootOnPosix = process.platform !== "win32" && isWinOrUncWorkspaceId(workspaceRoot);
		const key =
			this.workspaceIdFileKey === this.rootFileKey && !isForeignRootOnPosix
				? historyKey(this.root, this.root).rootKey
				: createHash("sha256").update(this.workspaceIdFileKey).digest("hex").slice(0, 16);
		const normalizedPath = join(dirs.data, "debug", `${key}.sqlite`);
		// Preserve backwards compatibility if an existing DB was written under the pre-normalization workspaceId hash.
		if (!existsSync(normalizedPath) && opts?.workspaceId && this.workspaceIdFileKey !== this.rootFileKey) {
			const legacyKey = createHash("sha256").update(opts.workspaceId).digest("hex").slice(0, 16);
			const legacyPath = join(dirs.data, "debug", `${legacyKey}.sqlite`);
			if (legacyPath !== normalizedPath && existsSync(legacyPath)) {
				this.dbPath = legacyPath;
				return;
			}
		}
		this.dbPath = normalizedPath;
	}

	private assertRoot(expectedRoot?: string): boolean {
		if (this.closed) return false;
		if (!expectedRoot) return true;
		if (sameWorkspaceId(expectedRoot, this.workspaceId)) return true;
		const expectedKey = normalizeWorkspaceIdForStore(expectedRoot).key;
		return expectedKey === this.workspaceIdFileKey;
	}

	private closeHandle() {
		if (!this.db) return;
		try {
			this.db.close();
		} catch {
			// Ignore close error on already-closed handle.
		}
		this.db = null;
		this.dbIdentity = null;
	}

	private quarantineCorruptDb() {
		this.closeHandle();
		const stamp = Date.now();
		for (const suffix of ["", "-wal", "-shm"]) {
			const target = `${this.dbPath}${suffix}`;
			if (!existsSync(target)) continue;
			try {
				if (suffix === "") renameSync(target, `${target}.corrupt-${stamp}`);
				else unlinkSync(target);
			} catch {
				try {
					unlinkSync(target);
				} catch {
					// Best-effort recovery.
				}
			}
		}
	}

	private openDb(create: boolean): Database | null {
		if (this.closed) return null;
		if (this.db) {
			try {
				const st = statSync(this.dbPath);
				if (this.dbIdentity && (st.dev !== this.dbIdentity.dev || st.ino !== this.dbIdentity.ino)) {
					this.closeHandle();
				}
			} catch {
				this.closeHandle();
			}
		}
		if (this.db) return this.db;
		if (!create && !existsSync(this.dbPath)) return null;
		mkdirSync(join(dirs.data, "debug"), { recursive: true });
		const db = new Database(this.dbPath, { create: true });
		try {
			// Mandatory PRAGMA order (ssl-studio-storage skill & ADR 0052).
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
				CREATE TABLE IF NOT EXISTS debug_state (
					key TEXT PRIMARY KEY,
					json TEXT NOT NULL,
					updated_at INTEGER NOT NULL
				);
			`);
			db.query("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
		} catch (err) {
			try {
				db.close();
			} catch {
				// Ignore secondary close error.
			}
			throw err;
		}
		try {
			const st = statSync(this.dbPath);
			this.dbIdentity = { dev: st.dev, ino: st.ino };
		} catch {
			this.dbIdentity = null;
		}
		this.db = db;
		return db;
	}

	async load(expectedRoot?: string): Promise<DebugPersistedState> {
		if (!this.assertRoot(expectedRoot)) return emptyDebugPersistedState();
		return debugStoreSerial.run(this.dbPath, async () => {
			if (!this.assertRoot(expectedRoot)) return emptyDebugPersistedState();
			try {
				const db = this.openDb(false);
				if (!db) return emptyDebugPersistedState();
				const row = db.query("SELECT json FROM debug_state WHERE key = ?").get(STATE_KEY) as { json?: string } | null;
				if (!row?.json) return emptyDebugPersistedState();
				return sanitizePersistedDebugState(JSON.parse(row.json), this.getRoots());
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb();
				}
				return emptyDebugPersistedState();
			}
		});
	}

	async save(next: DebugPersistedState, expectedRoot?: string): Promise<void> {
		if (!this.assertRoot(expectedRoot)) return;
		const clean = sanitizePersistedDebugState(next, this.getRoots());
		await debugStoreSerial.run(this.dbPath, async () => {
			if (!this.assertRoot(expectedRoot)) return;
			const writeOnce = () => {
				const db = this.openDb(true);
				if (!db) return;
				const payload = JSON.stringify(clean);
				const now = Date.now();
				db.transaction(() => {
					db.query("INSERT INTO debug_state (key, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at").run(
						STATE_KEY,
						payload,
						now,
					);
				})();
				db.exec("PRAGMA incremental_vacuum(64);");
			};
			try {
				writeOnce();
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb();
					writeOnce();
					return;
				}
				throw err;
			}
		});
	}

	/** Lazily prunes persisted breakpoints/fixtures/params outside current workspace roots on disk without creating a DB if none exists. */
	async pruneToCurrentRoots(): Promise<void> {
		if (this.closed) return;
		await this.transformPersistedOnDisk((cur) => sanitizePersistedDebugState(cur, this.getRoots()));
	}

	/** Lazily remaps persisted breakpoints, recent params, and selected fixtures after a file or folder rename. */
	async remapPath(fromPath: string, toPath: string): Promise<void> {
		if (this.closed) return;
		await this.transformPersistedOnDisk((cur) => {
			let changed = false;
			const nextBps = cur.breakpoints.map((bp) => {
				const moved = remapTargetPath(bp.path, fromPath, toPath);
				if (!moved) return bp;
				changed = true;
				return { ...bp, path: moved };
			});
			const nextRecent: Record<string, DebugParamInput[]> = {};
			for (const [k, v] of Object.entries(cur.recentParams)) {
				const sep = k.indexOf("::");
				const rawPath = sep >= 0 ? k.slice(0, sep) : k;
				const suffix = sep >= 0 ? k.slice(sep) : "";
				const moved = isAbsolute(rawPath) ? remapTargetPath(rawPath, fromPath, toPath) : null;
				if (moved) {
					changed = true;
					nextRecent[`${moved}${suffix}`] = v;
				} else {
					nextRecent[k] = v;
				}
			}
			let nextFixtures = cur.selectedFixtures;
			if (cur.selectedFixtures !== null) {
				nextFixtures = cur.selectedFixtures.map((f) => {
					const moved = remapTargetPath(f, fromPath, toPath);
					if (!moved) return f;
					changed = true;
					return moved;
				});
			}
			if (!changed) return cur;
			return sanitizePersistedDebugState(
				{ ...cur, breakpoints: nextBps, recentParams: nextRecent, selectedFixtures: nextFixtures },
				this.getRoots(),
			);
		});
	}

	/** Lazily removes persisted breakpoints, recent params, and selected fixtures under a trashed/deleted file or folder. */
	async removePath(targetPath: string): Promise<void> {
		if (this.closed) return;
		await this.transformPersistedOnDisk((cur) => {
			let changed = false;
			const nextBps = cur.breakpoints.filter((bp) => {
				if (matchRelativeTail(bp.path, targetPath) !== null) {
					changed = true;
					return false;
				}
				return true;
			});
			const nextRecent: Record<string, DebugParamInput[]> = {};
			for (const [k, v] of Object.entries(cur.recentParams)) {
				const sep = k.indexOf("::");
				const rawPath = sep >= 0 ? k.slice(0, sep) : k;
				if (isAbsolute(rawPath) && matchRelativeTail(rawPath, targetPath) !== null) {
					changed = true;
					continue;
				}
				nextRecent[k] = v;
			}
			let nextFixtures = cur.selectedFixtures;
			if (cur.selectedFixtures !== null) {
				const kept = cur.selectedFixtures.filter((f) => {
					if (matchRelativeTail(f, targetPath) !== null) {
						changed = true;
						return false;
					}
					return true;
				});
				nextFixtures = kept;
			}
			if (!changed) return cur;
			return sanitizePersistedDebugState(
				{ ...cur, breakpoints: nextBps, recentParams: nextRecent, selectedFixtures: nextFixtures },
				this.getRoots(),
			);
		});
	}

	private async transformPersistedOnDisk(fn: (cur: DebugPersistedState) => DebugPersistedState): Promise<void> {
		if (this.closed) return;
		await debugStoreSerial.run(this.dbPath, async () => {
			if (this.closed) return;
			try {
				const db = this.openDb(false);
				if (!db) return;
				const row = db.query("SELECT json FROM debug_state WHERE key = ?").get(STATE_KEY) as { json?: string } | null;
				if (!row?.json) return;
				const parsed = sanitizePersistedDebugState(JSON.parse(row.json), this.getRoots());
				const next = fn(parsed);
				const nextJson = JSON.stringify(next);
				if (nextJson === row.json) return;
				const now = Date.now();
				db.transaction(() => {
					db.query("INSERT INTO debug_state (key, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at").run(
						STATE_KEY,
						nextJson,
						now,
					);
				})();
				db.exec("PRAGMA incremental_vacuum(64);");
			} catch (err) {
				if (isCorruptSqliteError(err)) {
					this.quarantineCorruptDb();
				}
			}
		});
	}

	close() {
		this.closed = true;
		this.closeHandle();
	}
}
