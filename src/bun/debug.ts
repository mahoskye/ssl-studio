// Pluggable Debugger & Data Source Runner host (ADR 0055):
// - `starlims-http`: primary live STARLIMS Dev Server bridge (HTTPS JSON + trace-replay stepping)
// - `local-sql`: built-in zero-setup SQL `.ds` / `.sql` fixture runner (in-memory bun:sqlite)
// - `dap-stdio`: pluggable external clean-room DAP adapter over stdio (`Content-Length` framing)
//
// Strictly public and SSL-parser-free (ADR 0003). Never persists credentials.
import type { Subprocess } from "bun";
import { randomUUID } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
	coerceDebugParamValue,
	deriveStarlimsTargetName,
	formatDebugValue,
	isLoopbackDebugHost,
	validateDebugServerUrl,
	type DebugAdapterCapabilities,
	type DebugBackendKind,
	type DebugBreakpoint,
	type DebugDbDiff,
	type DebugEvaluateResult,
	type DebugEvent,
	type DebugHealthResult,
	type DebugLaunchRequest,
	type DebugOutputEntry,
	type DebugScope,
	type DebugServerAuthMode,
	type DebugSessionState,
	type DebugStackFrame,
	type DebugTraceFrame,
	type DebugVariable,
} from "../shared/debugProtocol";
import { isDataSourceName } from "../shared/lexicalTokens";
import { createFrameReader, frame } from "./frames";
import {
	discoverWorkspaceSqlFixtures,
	LocalSqlExecutionError,
	runLocalSqlDataSourceAsync,
} from "./localSqlRunner";
import { fileKey, isPathInsideRoot } from "./workspace";

const DAP_REQUEST_TIMEOUT_MS = 30_000;
const HTTP_HEALTH_TIMEOUT_MS = 10_000;
const HTTP_RUN_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_HEALTH_BODY_BYTES = 256 * 1024;
const MAX_RUN_BODY_BYTES = 16 * 1024 * 1024;
const MAX_LOCAL_SQL_TARGET_BYTES = 4 * 1024 * 1024;
const ALLOWED_OUTPUT_CATEGORIES = new Set<DebugOutputEntry["category"]>(["console", "stdout", "stderr", "important", "telemetry"]);

function isPositiveInt(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

function isProductionEnvironmentName(env: string | undefined): boolean {
	if (!env) return false;
	const cleaned = env.replace(/(?:^|[^a-z])non[-_\s]?(?:prod(?:uction)?|prd)\d*(?=$|[^a-z])/gi, " ");
	return /(?:prod(?:uction)?|prd)\d*(?=$|[^a-z])/i.test(cleaned);
}

function isExecutableFile(filePath: string): boolean {
	try {
		if (!statSync(filePath).isFile()) return false;
		if (process.platform !== "win32") accessSync(filePath, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function sanitizeCapabilities(raw: unknown): DebugHealthResult["capabilities"] {
	if (!isPlainObject(raw)) {
		return { runScript: true, runDataSource: true, traceReplay: true, rollback: true };
	}
	const out: NonNullable<DebugHealthResult["capabilities"]> = {};
	for (const k of ["runScript", "runDataSource", "traceReplay", "rollback", "interactive"] as const) {
		if (typeof raw[k] === "boolean") out[k] = raw[k];
	}
	return out;
}

function sanitizeDbDiff(raw: unknown): DebugDbDiff | null {
	if (!isPlainObject(raw) || !Array.isArray(raw.tables)) return null;
	const tables = raw.tables
		.filter((t): t is Record<string, unknown> => isPlainObject(t) && typeof t.table === "string")
		.map((t) => {
			const inserted = Array.isArray(t.inserted) ? t.inserted.filter(Array.isArray) : [];
			const deleted = Array.isArray(t.deleted) ? t.deleted.filter(Array.isArray) : [];
			return {
				table: String(t.table),
				columns: Array.isArray(t.columns) ? t.columns.map(String) : [],
				inserted,
				deleted,
				...(typeof t.insertedTotal === "number" && Number.isFinite(t.insertedTotal) ? { insertedTotal: t.insertedTotal } : {}),
				...(typeof t.deletedTotal === "number" && Number.isFinite(t.deletedTotal) ? { deletedTotal: t.deletedTotal } : {}),
				beforeCount: typeof t.beforeCount === "number" && Number.isFinite(t.beforeCount) ? t.beforeCount : 0,
				afterCount: typeof t.afterCount === "number" && Number.isFinite(t.afterCount) ? t.afterCount : 0,
			};
		});
	const { partly } = raw;
	const inPart = isPlainObject(partly) && Array.isArray(partly.tables) && partly.tables.length && Number.isFinite(partly.rows) ? { partly: { tables: partly.tables.map(String), rows: Number(partly.rows) } } : {};
	return { changed: Boolean(raw.changed), tables, ...inPart };
}

export type DebugManagerConfig = {
	serverUrl?: string;
	serverAuthMode?: DebugServerAuthMode;
	adapterCommand?: string;
	adapterArgs?: string[];
	defaultBackend?: DebugBackendKind;
};

type DapPending = {
	proc: Subprocess<"pipe", "pipe", "pipe">;
	command: string;
	resolve: (body: any) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

type WorkspaceContext = {
	root: string;
	roots?: string[];
	inside: (path: string) => string;
	relativeToOwner?: (path: string) => string;
	ownerRootOf?: (path: string) => string | undefined;
	schemaFolder?: string;
};

function isProcAlive(proc: Subprocess<"pipe", "pipe", "pipe"> | undefined): boolean {
	return Boolean(proc && proc.exitCode === null && proc.signalCode === null && !proc.killed);
}

function killProcessTree(proc: Subprocess<"pipe", "pipe", "pipe"> | undefined, command: string, force = false) {
	if (!proc) return;
	try {
		const res = proc.stdin.end();
		if (res && typeof (res as PromiseLike<unknown>).then === "function") {
			void Promise.resolve(res).catch(() => {});
		}
	} catch {
		// Already closed.
	}
	if (!isProcAlive(proc)) return;
	if (process.platform === "win32" && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(command) && proc.pid) {
		try {
			Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdout: "ignore", stderr: "ignore" });
			return;
		} catch {
			// Fall through.
		}
	}
	try {
		proc.kill(force && process.platform !== "win32" ? "SIGKILL" : undefined);
	} catch {
		// Already exited.
	}
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function buildAuthHeaders(mode: DebugServerAuthMode | undefined, secret: string | undefined): Record<string, string> {
	const m = mode ?? "none";
	if (m === "none") return {};
	const clean = secret?.trim() ?? "";
	if (!clean) {
		throw new Error(`Authentication mode "${m}" requires a runtime token or credentials.`);
	}
	if (/[\r\n\0]/.test(clean)) {
		throw new Error("Authentication credential contains disallowed line breaks or null bytes.");
	}
	if (m === "bearer") {
		if (!/^[A-Za-z0-9._~+/=-]+$/.test(clean)) {
			throw new Error("Bearer token contains invalid HTTP header characters.");
		}
		return { Authorization: `Bearer ${clean}` };
	}
	if (m === "basic") {
		return { Authorization: `Basic ${Buffer.from(clean, "utf8").toString("base64")}` };
	}
	if (m === "header") {
		if (!/^[\x21-\x7e\t ]+$/.test(clean)) {
			throw new Error("Header token contains invalid HTTP header characters.");
		}
		return { "X-SSL-Studio-Token": clean };
	}
	return {};
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type SecretRedactor = (text: string) => string;

function makeSecretRedactor(secret: string | undefined, authMode?: DebugServerAuthMode): SecretRedactor | null {
	if (authMode === "none") return null;
	const clean = secret?.trim();
	if (!clean) return null;
	const b64 = Buffer.from(clean, "utf8").toString("base64");
	const bearerRe = new RegExp(`(Bearer\\s+)${escapeRegExp(clean)}`, "gi");
	const basicRe = new RegExp(`(Basic\\s+)${escapeRegExp(b64)}`, "gi");
	const headerRe = new RegExp(`(X-SSL-Studio-Token\\s*:\\s*)${escapeRegExp(clean)}`, "gi");
	const colonIdx = authMode === undefined || authMode === "basic" ? clean.indexOf(":") : -1;
	const passPart = colonIdx >= 0 ? clean.slice(colonIdx + 1) : "";
	const bareClean = clean.length >= 4 ? clean : "";
	const barePass = passPart.length >= 4 ? passPart : "";
	const bareB64 = b64.length >= 8 ? b64 : "";
	return (text: string) => {
		if (!text) return text;
		let out = text
			.replace(bearerRe, "$1[REDACTED]")
			.replace(basicRe, "$1[REDACTED]")
			.replace(headerRe, "$1[REDACTED]");
		if (bareClean) out = out.split(bareClean).join("[REDACTED]");
		if (barePass) out = out.split(barePass).join("[REDACTED]");
		if (bareB64) out = out.split(bareB64).join("[REDACTED]");
		return out;
	};
}

function redactSecret(text: string, secret: string | undefined, authMode?: DebugServerAuthMode): string {
	const fn = makeSecretRedactor(secret, authMode);
	return fn ? fn(text) : text;
}

function redactSecretValueWith(val: unknown, redactor: SecretRedactor | null, depth = 0): unknown {
	if (!redactor || val === null || val === undefined) return val;
	if (typeof val === "string") return redactor(val);
	if (depth > 32) {
		return typeof val === "object" ? "[REDACTED_DEPTH_LIMIT]" : val;
	}
	if (Array.isArray(val)) return val.map((item) => redactSecretValueWith(item, redactor, depth + 1));
	if (isPlainObject(val)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(val)) {
			Object.defineProperty(out, k, {
				value: redactSecretValueWith(v, redactor, depth + 1),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		return out;
	}
	return val;
}

async function readResponseTextWithCap(res: Response, maxBytes: number): Promise<string> {
	if (!res.body) return "";
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error(`STARLIMS bridge response exceeded the ${Math.round(maxBytes / 1024)} KB size limit.`);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		combined.set(c, offset);
		offset += c.byteLength;
	}
	return new TextDecoder("utf-8").decode(combined);
}

function owningRootFor(ws: WorkspaceContext, targetPath?: string | null): string | undefined {
	if (!targetPath) return undefined;
	const direct = ws.ownerRootOf?.(targetPath);
	if (direct) return direct;
	const roots = ws.roots?.length ? ws.roots : [ws.root];
	let best: string | undefined;
	for (const r of roots) {
		if (!isPathInsideRoot(r, targetPath, true)) continue;
		if (!best || r.length > best.length) best = r;
	}
	return best;
}

function matchPathTail(candidate: string, base: string): string | null {
	const candNorm = fileKey(candidate).replace(/\\/g, "/").replace(/\/+$/, "");
	const baseNorm = fileKey(base).replace(/\\/g, "/").replace(/\/+$/, "");
	if (candNorm === baseNorm) return "";
	if (!candNorm.startsWith(`${baseNorm}/`)) return null;
	const directRel = relative(resolve(base), resolve(candidate));
	if (directRel && !directRel.startsWith("..") && !isAbsolute(directRel)) return directRel;
	return candNorm.slice(baseNorm.length + 1);
}

function isForeignAbsolutePath(p: string): boolean {
	return /^[a-zA-Z]:/.test(p) || p.startsWith("\\\\") || p.startsWith("//") || p.startsWith("\\");
}

export function resolveWorkspacePath(ws: WorkspaceContext, rawPath: unknown, preferredRoot?: string): string | undefined {
	if (typeof rawPath !== "string") return undefined;
	const trimmed = rawPath.trim();
	if (!trimmed) return undefined;
	if (isAbsolute(trimmed)) {
		try {
			return ws.inside(trimmed);
		} catch {
			return undefined;
		}
	}
	if (isForeignAbsolutePath(trimmed)) {
		return undefined;
	}
	const normRel = trimmed.replace(/\\/g, "/");
	const rawRoots = ws.roots?.length ? ws.roots : [ws.root];
	const orderedRoots: string[] = [];
	const seenRoots = new Set<string>();
	for (const r of preferredRoot ? [preferredRoot, ...rawRoots] : rawRoots) {
		const k = fileKey(r);
		if (seenRoots.has(k)) continue;
		seenRoots.add(k);
		orderedRoots.push(r);
	}
	for (const r of orderedRoots) {
		try {
			const candidate = ws.inside(join(r, normRel));
			if (existsSync(candidate)) return candidate;
		} catch {
			// Try next root.
		}
	}
	try {
		return ws.inside(join(preferredRoot ?? ws.root, normRel));
	} catch {
		return undefined;
	}
}

function clampTimeoutMs(raw: unknown, fallback: number): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
	return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(raw)));
}

function clampMaxRows(raw: unknown, fallback = 500): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
	return Math.min(10_000, Math.max(1, Math.trunc(raw)));
}

export function idleDebugState(): DebugSessionState {
	return {
		sessionId: null,
		phase: "idle",
		backend: null,
		targetPath: null,
		targetKind: null,
		frames: [],
	};
}

/** In-memory hierarchical variable store for Trace Replay frames (STARLIMS HTTP bridge or `ssl/traceReplay`). */
class TraceVariableStore {
	private nextRef = 1;
	private containers = new Map<number, Record<string, unknown> | unknown[]>();
	private containerRefs = new WeakMap<object, number>();

	reset() {
		this.nextRef = 1;
		this.containers.clear();
		this.containerRefs = new WeakMap<object, number>();
	}

	register(container: Record<string, unknown> | unknown[]): number {
		const existing = this.containerRefs.get(container);
		if (existing !== undefined) return existing;
		const id = this.nextRef++;
		this.containers.set(id, container);
		this.containerRefs.set(container, id);
		return id;
	}

	variablesOf(ref: number): DebugVariable[] {
		const container = this.containers.get(ref);
		if (!container) return [];
		if (Array.isArray(container)) {
			return container.map((val, idx) => this.toVariable(`[${idx + 1}]`, val));
		}
		return Object.entries(container).map(([k, val]) => this.toVariable(k, val));
	}

	private toVariable(name: string, value: unknown): DebugVariable {
		if (value === null || value === undefined) {
			return { name, value: "NIL", type: "null", variablesReference: 0 };
		}
		if (Array.isArray(value)) {
			const ref = value.length > 0 ? this.register(value) : 0;
			return { name, value: `Array(${value.length})`, type: "array", variablesReference: ref, indexedVariables: value.length };
		}
		if (typeof value === "object") {
			const obj = value as Record<string, unknown>;
			const keys = Object.keys(obj);
			const ref = keys.length > 0 ? this.register(obj) : 0;
			return { name, value: `Object(${keys.length})`, type: "object", variablesReference: ref, namedVariables: keys.length };
		}
		return { name, value: formatDebugValue(value), type: typeof value, variablesReference: 0 };
	}

	evaluateInFrame(frame: DebugTraceFrame, rawExpr: string): DebugEvaluateResult {
		const expr = rawExpr.trim();
		if (!expr) return { result: "", variablesReference: 0 };
		// Safe case-insensitive property/index lookup across Locals -> Me -> Publics -> Session.
		// Supports multi-dimensional SSL array indexing like `aGrid[1, 2]` as well as `oRec:Status`.
		const normalized = expr.replace(/\[([^\]]+)\]/g, (_m, inner: string) =>
			inner
				.split(",")
				.map((part) => `.${part.trim()}`)
				.join(""),
		);
		const tokens = normalized
			.replace(/:/g, ".")
			.split(".")
			.map((t) => t.trim())
			.filter(Boolean);
		if (!tokens.length) return { result: "NIL", type: "null", variablesReference: 0 };

		const lookupCI = (obj: Record<string, unknown> | undefined, key: string): { found: boolean; value: unknown } => {
			if (!obj || !isPlainObject(obj)) return { found: false, value: undefined };
			const low = key.toLowerCase();
			for (const [k, v] of Object.entries(obj)) {
				if (k.toLowerCase() === low) return { found: true, value: v };
			}
			return { found: false, value: undefined };
		};

		let cur: unknown;
		let found = false;
		const head = tokens[0]!;
		if (head.toLowerCase() === "me" && frame.me) {
			cur = frame.me;
			found = true;
		} else {
			for (const scope of [frame.locals, frame.me, frame.publics, frame.session]) {
				const hit = lookupCI(scope, head);
				if (hit.found) {
					cur = hit.value;
					found = true;
					break;
				}
			}
		}
		if (!found) {
			return { result: `<not found in captured frame: ${expr}>`, type: "error", variablesReference: 0 };
		}
		for (let i = 1; i < tokens.length; i++) {
			const seg = tokens[i]!;
			if (cur === null || cur === undefined) {
				cur = null;
				break;
			}
			if (Array.isArray(cur)) {
				if (!/^\d+$/.test(seg)) {
					cur = null;
					break;
				}
				const idx = Number.parseInt(seg, 10);
				// SSL arrays are 1-based; accept 1..len cleanly.
				cur = idx >= 1 && idx <= cur.length ? cur[idx - 1] : null;
			} else if (isPlainObject(cur)) {
				const hit = lookupCI(cur, seg);
				cur = hit.found ? hit.value : null;
			} else {
				cur = null;
				break;
			}
		}
		const v = this.toVariable(expr, cur);
		return { result: v.value, type: v.type, variablesReference: v.variablesReference };
	}
}

export class DebugManager {
	private config: DebugManagerConfig = {};
	private state: DebugSessionState = idleDebugState();
	private disposed = false;
	private sessionEpoch = 0;
	private stopSeq = 0;
	/** Breakpoints keyed by canonical `fileKey(safePath)` for cross-platform case-insensitive matching. */
	private breakpointsByPath = new Map<string, { path: string; list: DebugBreakpoint[] }>();
	private bpSyncSeq = new Map<string, number>();

	// Active DAP stdio state
	private dapProc?: Subprocess<"pipe", "pipe", "pipe">;
	private dapCommand = "";
	private dapInitialized = false;
	private dapCapabilities: DebugAdapterCapabilities = {};
	private dapSeq = 1;
	private dapPending = new Map<number, DapPending>();
	private dapInitializedResolve?: () => void;
	private dapThreadId = 1;
	private dapSqlSeq = 1;
	private dapExitCode?: number;
	private dapExitFallbackTimer?: ReturnType<typeof setTimeout>;
	private dyingProcs = new Map<Subprocess<"pipe", "pipe", "pipe">, string>();

	// Active HTTP / Local SQL abort controller
	private activeAbort?: AbortController;

	// Trace replay state
	private traceFrames: DebugTraceFrame[] = [];
	private traceVars = new TraceVariableStore();
	private traceScopeRefs: DebugScope[] = [];

	constructor(
		private readonly emit: (event: DebugEvent) => void,
		private readonly getWorkspace: () => WorkspaceContext | null,
		private readonly onOutput?: (line: string, level?: "info" | "warn" | "error") => void,
	) {}

	configure(config: DebugManagerConfig) {
		this.config = { ...config };
	}

	currentState(): DebugSessionState {
		return {
			...this.state,
			frames: [...this.state.frames],
			...(this.state.capabilities ? { capabilities: { ...this.state.capabilities } } : {}),
		};
	}

	private setState(next: DebugSessionState) {
		if (this.disposed) return;
		this.state = next;
		this.emit({ type: "state", state: this.currentState() });
	}

	private emitOutput(category: DebugOutputEntry["category"], text: string, path?: string, line?: number) {
		if (this.disposed) return;
		const safeCat: DebugOutputEntry["category"] = ALLOWED_OUTPUT_CATEGORIES.has(category) ? category : "console";
		const entry: DebugOutputEntry = { category: safeCat, text, ...(path ? { path } : {}), ...(line ? { line } : {}), timestamp: Date.now() };
		this.emit({ type: "output", entry });
		const level = safeCat === "stderr" ? "error" : safeCat === "important" ? "warn" : "info";
		this.onOutput?.(text.replace(/\r?\n$/, ""), level);
	}

	private async checkBridgeHealth(
		baseUrl: string,
		authMode: DebugServerAuthMode | undefined,
		authSecret: string | undefined,
		externalSignal?: AbortSignal,
	): Promise<DebugHealthResult> {
		let headers: Record<string, string>;
		try {
			headers = buildAuthHeaders(authMode, authSecret);
		} catch (e: any) {
			return { ok: false, backend: "starlims-http", message: redactSecret(String(e?.message ?? e), authSecret, authMode) };
		}
		const controller = new AbortController();
		const onExternalAbort = () => controller.abort();
		externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
		if (externalSignal?.aborted) controller.abort();
		const timer = setTimeout(() => controller.abort(), HTTP_HEALTH_TIMEOUT_MS);
		try {
			const res = await fetch(`${baseUrl}/health`, {
				method: "GET",
				headers,
				redirect: "error",
				signal: controller.signal,
			});
			const text = await readResponseTextWithCap(res, MAX_HEALTH_BODY_BYTES);
			if (!res.ok) {
				// Redact BEFORE slicing so secrets straddling byte 200 can never leak prefixes (C3-D3).
				const safeText = redactSecret(text, authSecret, authMode).slice(0, 200);
				return {
					ok: false,
					backend: "starlims-http",
					message: redactSecret(`Bridge /health returned HTTP ${res.status}: ${safeText}`, authSecret, authMode),
				};
			}
			if (!text.trim()) {
				return { ok: false, backend: "starlims-http", message: "Bridge /health returned an empty response (expected JSON with ok: true and production: false)." };
			}
			let data: unknown;
			try {
				data = JSON.parse(text);
			} catch {
				return { ok: false, backend: "starlims-http", message: "Bridge /health returned invalid JSON." };
			}
			if (!isPlainObject(data)) {
				return { ok: false, backend: "starlims-http", message: "Bridge /health returned a non-object JSON payload." };
			}
			const envLabel = typeof data.environment === "string" ? data.environment : typeof data.Environment === "string" ? data.Environment : undefined;
			const safeEnvLabel = envLabel !== undefined ? redactSecret(envLabel, authSecret, authMode) : undefined;
			const safeBridgeVersion =
				typeof data.bridgeVersion === "string" ? redactSecret(data.bridgeVersion, authSecret, authMode) : undefined;
			const prodAliases = [data.production, data.Production, data.isProduction, data.IsProduction];
			const anyTruthyProd = prodAliases.some((v) => v === true || v === 1 || (typeof v === "string" && /^(?:true|1|\.t\.|yes)$/i.test(v.trim())));
			if (anyTruthyProd || isProductionEnvironmentName(envLabel)) {
				return {
					ok: false,
					backend: "starlims-http",
					production: true,
					environment: safeEnvLabel ?? "PRODUCTION",
					message: "Refused: this STARLIMS bridge reports a Production environment. Debugging against Production is blocked.",
				};
			}
			// Fail-closed: require explicit `production: false` and explicit `ok: true`.
			if (data.production !== false) {
				return {
					ok: false,
					backend: "starlims-http",
					environment: safeEnvLabel,
					message: 'Refused: bridge /health must explicitly return "production": false before execution is allowed.',
				};
			}
			if (data.ok !== true) {
				return {
					ok: false,
					backend: "starlims-http",
					production: false,
					environment: safeEnvLabel,
					message: redactSecret(
						typeof data.message === "string"
							? data.message
							: typeof data.error === "string"
								? data.error
								: 'Bridge /health did not return "ok": true.',
						authSecret,
						authMode,
					),
				};
			}
			return {
				ok: true,
				backend: "starlims-http",
				bridgeVersion: safeBridgeVersion,
				environment: safeEnvLabel ?? "DEV",
				production: false,
				message: redactSecret(
					typeof data.message === "string" ? data.message : `Connected to ${safeEnvLabel ?? "DEV"} bridge.`,
					authSecret,
					authMode,
				),
				capabilities: sanitizeCapabilities(data.capabilities),
			};
		} catch (e: any) {
			return {
				ok: false,
				backend: "starlims-http",
				message:
					e?.name === "AbortError"
						? externalSignal?.aborted
							? "STARLIMS Dev bridge health check cancelled."
							: "Timed out connecting to STARLIMS Dev bridge (/health)."
						: redactSecret(String(e?.message ?? e), authSecret, authMode),
			};
		} finally {
			clearTimeout(timer);
			externalSignal?.removeEventListener("abort", onExternalAbort);
		}
	}

	/** Tests reachability and capabilities of the chosen backend without launching a run. */
	async health(backend: DebugBackendKind, authSecret?: string): Promise<DebugHealthResult> {
		if (this.disposed) {
			return { ok: false, backend, message: "Debugger backend is disposed." };
		}
		if (backend === "local-sql") {
			const ws = this.getWorkspace();
			const fixtures = ws ? discoverWorkspaceSqlFixtures(ws.roots?.length ? ws.roots : ws.root, ws.schemaFolder, ws.root) : [];
			return {
				ok: true,
				backend,
				environment: "Local SQLite",
				production: false,
				message: fixtures.length
					? `Ready (${fixtures.length} workspace SQL fixture${fixtures.length === 1 ? "" : "s"} found).`
					: "Ready (no .sql files in the schema folder yet; standalone queries still run).",
				capabilities: { runDataSource: true, rollback: true },
			};
		}
		if (backend === "dap-stdio") {
			const cmd = this.config.adapterCommand?.trim();
			if (!cmd) {
				return {
					ok: false,
					backend,
					message: "No offline DAP adapter command is configured in User Settings (debugAdapterCommand).",
				};
			}
			let resolved: string | null = null;
			if (cmd.includes("/") || cmd.includes("\\")) {
				if (existsSync(cmd) && isExecutableFile(cmd)) resolved = cmd;
			} else {
				const found = Bun.which(cmd);
				if (found && isExecutableFile(found)) resolved = found;
			}
			if (!resolved) {
				return {
					ok: false,
					backend,
					message: `Configured DAP adapter executable "${cmd}" was not found on PATH or disk.`,
				};
			}
			return {
				ok: true,
				backend,
				environment: `DAP (${basename(resolved)})`,
				production: false,
				message: `Adapter binary found at ${resolved}.`,
				capabilities: { runScript: true, runDataSource: true, interactive: true },
			};
		}
		// starlims-http
		const rawUrl = this.config.serverUrl?.trim();
		if (!rawUrl) {
			return {
				ok: false,
				backend,
				message: "No STARLIMS Dev bridge URL is configured in User Settings (debugServerUrl).",
			};
		}
		let baseUrl: string;
		try {
			baseUrl = validateDebugServerUrl(rawUrl);
		} catch (e: any) {
			return { ok: false, backend, message: String(e?.message ?? e) };
		}
		return this.checkBridgeHealth(baseUrl, this.config.serverAuthMode, authSecret);
	}

	async setBreakpoints(path: string, breakpoints: DebugBreakpoint[]): Promise<DebugBreakpoint[]> {
		if (this.disposed) throw new Error("Backend is disposed.");
		const ws = this.getWorkspace();
		if (!ws) throw new Error("Open a folder first.");
		const safePath = ws.inside(path);
		const pathKey = fileKey(safePath);
		const syncSeq = (this.bpSyncSeq.get(pathKey) ?? 0) + 1;
		this.bpSyncSeq.set(pathKey, syncSeq);

		const normalized: DebugBreakpoint[] = [];
		const seen = new Set<number>();
		for (const bp of breakpoints) {
			if (!Number.isInteger(bp.line) || bp.line < 1 || seen.has(bp.line)) continue;
			seen.add(bp.line);
			normalized.push({
				id: bp.id || `bp_${safePath}_${bp.line}`,
				path: safePath,
				line: bp.line,
				enabled: bp.enabled !== false,
				...(bp.condition?.trim() ? { condition: bp.condition.trim() } : {}),
				...(bp.hitCondition?.trim() ? { hitCondition: bp.hitCondition.trim() } : {}),
				...(bp.logMessage?.trim() ? { logMessage: bp.logMessage.trim() } : {}),
				verified: this.dapProc ? bp.verified : true,
			});
		}
		if (normalized.length === 0) this.breakpointsByPath.delete(pathKey);
		else this.breakpointsByPath.set(pathKey, { path: safePath, list: normalized });

		// Sync immediately to an initialized running DAP adapter if active.
		const epoch = this.sessionEpoch;
		const activeProc = this.dapProc;
		if (activeProc && this.dapInitialized && isProcAlive(activeProc) && this.state.backend === "dap-stdio") {
			try {
				return await this.syncDapBreakpointsForFile(activeProc, epoch, safePath, normalized, syncSeq);
			} catch (err: any) {
				// Adapter exited or rejected setBreakpoints; ignore if a newer setBreakpoints call superseded this one.
				if (this.bpSyncSeq.get(pathKey) !== syncSeq) {
					return this.breakpointsByPath.get(pathKey)?.list ?? [];
				}
				const errMsg = String(err?.message ?? "Breakpoint rejected by adapter.");
				const unverified = normalized.map((bp) => (bp.enabled ? { ...bp, verified: false, message: errMsg } : bp));
				if (unverified.length === 0) this.breakpointsByPath.delete(pathKey);
				else this.breakpointsByPath.set(pathKey, { path: safePath, list: unverified });
				this.emit({ type: "breakpoints", path: safePath, breakpoints: unverified });
				return unverified;
			}
		}
		this.emit({ type: "breakpoints", path: safePath, breakpoints: normalized });
		return normalized;
	}

	async launch(req: DebugLaunchRequest): Promise<DebugSessionState> {
		if (this.disposed) throw new Error("Backend is disposed.");
		const ws = this.getWorkspace();
		if (!ws) throw new Error("Open a folder first.");
		const safeTarget = ws.inside(req.path);
		// Distinguish explicit `fixtures: []` (run with zero fixtures) from `fixtures: undefined | null` (auto-discover).
		let explicitFixtures: string[] | undefined;
		if (req.fixtures !== undefined && req.fixtures !== null) {
			if (!Array.isArray(req.fixtures)) {
				throw new Error("Debug launch fixtures must be an array of workspace file paths.");
			}
			explicitFixtures = req.fixtures.map((f) => ws.inside(String(f)));
		}

		// Claim our session epoch BEFORE awaiting teardown so any earlier/later concurrent launch
		// immediately observes supersession and never spawns an orphaned subprocess!
		const epoch = ++this.sessionEpoch;
		this.stopSeq++;
		await this.teardownActiveSession();
		if (this.disposed || epoch !== this.sessionEpoch) return this.currentState();

		const sessionId = `dbg_${randomUUID().slice(0, 8)}`;
		this.traceFrames = [];
		this.traceVars.reset();
		this.traceScopeRefs = [];
		this.dapSqlSeq = 1;

		this.setState({
			sessionId,
			phase: "launching",
			backend: req.backend,
			targetPath: safeTarget,
			targetKind: req.targetKind,
			procedure: req.procedure,
			frames: [],
		});

		try {
			if (req.backend === "local-sql") {
				return await this.launchLocalSql(epoch, sessionId, ws, safeTarget, explicitFixtures, req);
			}
			if (req.backend === "starlims-http") {
				return await this.launchStarlimsBridge(epoch, sessionId, ws, safeTarget, req);
			}
			if (req.backend === "dap-stdio") {
				return await this.launchDapStdio(epoch, sessionId, ws, safeTarget, explicitFixtures, req);
			}
			throw new Error(`Unsupported debug backend: ${String(req.backend)}`);
		} catch (e: any) {
			const msg = redactSecret(String(e?.message ?? e), req.authSecret, this.config.serverAuthMode);
			if (!this.disposed && epoch === this.sessionEpoch) {
				this.emitOutput("stderr", msg, safeTarget);
				this.setState({
					...this.state,
					phase: "failed",
					error: msg,
				});
			}
			throw new Error(msg);
		}
	}

	private async launchLocalSql(
		epoch: number,
		sessionId: string,
		ws: WorkspaceContext,
		safeTarget: string,
		explicitFixtures: string[] | undefined,
		req: DebugLaunchRequest,
	): Promise<DebugSessionState> {
		if (req.targetKind === "script" || /\.(?:ssl|srvscr)(?:\.txt)?$/i.test(safeTarget)) {
			throw new Error(
				"Local SQL Fixture runner only supports .sql files and SQL-mode Data Sources (.ds). Configure STARLIMS Dev Bridge or an offline DAP adapter to run SSL scripts.",
			);
		}
		let sqlText: string;
		if (typeof req.source === "string") {
			if (Buffer.byteLength(req.source, "utf8") > MAX_LOCAL_SQL_TARGET_BYTES) {
				throw new Error("Target SQL content exceeds the 4 MB local runner limit.");
			}
			sqlText = req.source;
		} else {
			const st = statSync(safeTarget);
			if (!st.isFile()) throw new Error("Target SQL path is not a regular file.");
			if (st.size > MAX_LOCAL_SQL_TARGET_BYTES) throw new Error("Target SQL file exceeds the 4 MB local runner limit.");
			sqlText = readFileSync(safeTarget, "utf8");
		}
		// A file of the schema folder that is run itself is not loaded before it as well: it would be run twice.
		const fixtures = (explicitFixtures ?? discoverWorkspaceSqlFixtures(ws.roots?.length ? ws.roots : ws.root, ws.schemaFolder, ws.root)).filter(
			(path) => fileKey(path) !== fileKey(safeTarget),
		);
		this.setState({ ...this.state, phase: "running" });
		this.emitOutput(
			"console",
			`Running ${ws.relativeToOwner ? ws.relativeToOwner(safeTarget) : relative(ws.root, safeTarget)} in Local SQLite (${fixtures.length} fixture${fixtures.length === 1 ? "" : "s"}${req.rollback ? ", rollback" : ""})…`,
			safeTarget,
		);

		const controller = new AbortController();
		this.activeAbort = controller;
		const timeoutMs = clampTimeoutMs(req.timeoutMs, 15_000);
		const safeSqlStartLine =
			req.sqlStartLine === null
				? null
				: typeof req.sqlStartLine === "number" && Number.isInteger(req.sqlStartLine) && req.sqlStartLine >= 0
					? req.sqlStartLine
					: undefined;
		let run;
		try {
			run = await runLocalSqlDataSourceAsync(
				{
					sqlText,
					isDataSource: req.targetKind === "datasource" || isDataSourceName(safeTarget),
					sqlStartLine: safeSqlStartLine,
					parameters: req.parameters ?? [],
					fixturePaths: fixtures,
					fixturesChosen: explicitFixtures !== undefined,
					workspaceRoot: ws.root,
					workspaceRoots: ws.roots ?? [ws.root],
					rollback: req.rollback,
					maxRows: clampMaxRows(req.maxRows, 1000),
				},
				timeoutMs,
				controller.signal,
			);
		} catch (err) {
			if (err instanceof LocalSqlExecutionError && !this.disposed && epoch === this.sessionEpoch) {
				if (err.note) this.emitOutput("console", err.note, safeTarget);
				for (const ev of err.sqlEvents) this.emit({ type: "sql", event: ev });
			}
			throw err;
		} finally {
			if (this.activeAbort === controller) this.activeAbort = undefined;
		}
		if (this.disposed || epoch !== this.sessionEpoch) return this.currentState();

		if (run.note) this.emitOutput("console", run.note, safeTarget);
		for (const w of run.warnings) this.emitOutput("important", w, safeTarget);
		for (const ev of run.sqlEvents) this.emit({ type: "sql", event: ev });
		this.emit({ type: "result", result: run.result });
		this.emit({ type: "dbDiff", diff: run.dbDiff });
		this.emitOutput(
			"stdout",
			`Completed in ${run.elapsedMs} ms (${run.result.rowCount} row${run.result.rowCount === 1 ? "" : "s"}${run.dbDiff.changed ? `, ${run.dbDiff.tables.length} table(s) modified` : ""}).`,
			safeTarget,
		);

		this.setState({
			sessionId,
			phase: "stopped",
			backend: "local-sql",
			targetPath: safeTarget,
			targetKind: req.targetKind,
			procedure: req.procedure,
			frames: [],
			elapsedMs: run.elapsedMs,
		});
		return this.currentState();
	}

	private async launchStarlimsBridge(
		epoch: number,
		sessionId: string,
		ws: WorkspaceContext,
		safeTarget: string,
		req: DebugLaunchRequest,
	): Promise<DebugSessionState> {
		if (req.targetKind === "sql" || (/\.sql(?:\.txt)?$/i.test(safeTarget) && !isDataSourceName(safeTarget))) {
			throw new Error(
				"STARLIMS Dev Bridge runs SSL scripts and Data Sources (.ds). Use the built-in Local SQL Fixture backend to execute standalone .sql files.",
			);
		}
		const rawUrl = this.config.serverUrl?.trim();
		if (!rawUrl) throw new Error("Configure STARLIMS Dev bridge URL (debugServerUrl) in User Settings first.");
		const baseUrl = validateDebugServerUrl(rawUrl);
		const authMode = this.config.serverAuthMode;
		const parsedUrl = new URL(baseUrl);
		if (!isLoopbackDebugHost(parsedUrl.hostname) && req.confirmNonProduction !== true) {
			throw new Error("Confirm that this remote STARLIMS bridge is a non-production environment before running.");
		}
		const headers = {
			"content-type": "application/json",
			...buildAuthHeaders(authMode, req.authSecret),
		};

		const controller = new AbortController();
		this.activeAbort = controller;

		try {
			// Always verify /health fails closed against the exact validated baseUrl (and cancels cleanly on stop()).
			const healthRes = await this.checkBridgeHealth(baseUrl, authMode, req.authSecret, controller.signal);
			if (this.disposed || epoch !== this.sessionEpoch) return this.currentState();
			if (!healthRes.ok || healthRes.production) {
				throw new Error(healthRes.message || "STARLIMS Dev bridge health check failed.");
			}

			const relTarget = (ws.relativeToOwner ? ws.relativeToOwner(safeTarget) : relative(ws.root, safeTarget)).replace(/\\/g, "/");
			const starlimsName = deriveStarlimsTargetName(relTarget);
			const isDs = req.targetKind === "datasource" || isDataSourceName(safeTarget);
			const route = isDs ? "/run-datasource" : req.traceMode ? "/trace-script" : "/run-script";
			const coercedParams = (req.parameters ?? []).map((p) => ({
				name: p.name,
				type: p.type,
				value: coerceDebugParamValue(p),
			}));
			const fileBreakpoints = (this.breakpointsByPath.get(fileKey(safeTarget))?.list ?? []).filter((b) => b.enabled).map((b) => b.line);
			const timeoutMs = clampTimeoutMs(req.timeoutMs, HTTP_RUN_TIMEOUT_MS);
			const payload = isDs
				? {
						dataSourceName: starlimsName,
						source: req.source ?? null,
						parameters: coercedParams,
						rollback: req.rollback !== false,
						maxRows: clampMaxRows(req.maxRows, 500),
						timeoutMs,
					}
				: {
						scriptName: starlimsName,
						procedure: req.procedure || null,
						source: req.source ?? null,
						parameters: coercedParams,
						breakpoints: fileBreakpoints,
						rollback: req.rollback !== false,
						timeoutMs,
					};

			this.setState({ ...this.state, phase: "running" });
			this.emitOutput("console", `Executing ${starlimsName}${req.procedure ? `.${req.procedure}` : ""} on ${healthRes.environment ?? "DEV"} bridge (${route})…`, safeTarget);

			const timer = setTimeout(() => controller.abort(), timeoutMs);
			let body: Record<string, any>;
			try {
				const res = await fetch(`${baseUrl}${route}`, {
					method: "POST",
					headers,
					body: JSON.stringify(payload),
					redirect: "error",
					signal: controller.signal,
				});
				const text = await readResponseTextWithCap(res, MAX_RUN_BODY_BYTES);
				if (!res.ok) {
					// Redact BEFORE slicing so secrets straddling byte 300 can never leak prefixes (C3-D3).
					const safeText = redactSecret(text, req.authSecret, authMode).slice(0, 300);
					throw new Error(redactSecret(`Bridge ${route} returned HTTP ${res.status}: ${safeText}`, req.authSecret, authMode));
				}
				if (!text.trim()) {
					throw new Error(`Bridge ${route} returned an empty response body.`);
				}
				const parsed: unknown = JSON.parse(text);
				if (!isPlainObject(parsed)) {
					throw new Error(`Bridge ${route} returned a non-object JSON payload.`);
				}
				body = parsed;
			} catch (e: any) {
				if (e?.name === "AbortError") throw new Error("STARLIMS Dev bridge request timed out or was cancelled.");
				throw new Error(redactSecret(String(e?.message ?? e), req.authSecret, authMode));
			} finally {
				clearTimeout(timer);
			}
			if (this.disposed || epoch !== this.sessionEpoch) return this.currentState();

			const redactor = makeSecretRedactor(req.authSecret, authMode);
			const scrubText = (s: string) => (redactor ? redactor(s) : s);
			if (Array.isArray(body.output)) {
				for (const entry of body.output) {
					if (isPlainObject(entry) && typeof entry.text === "string") {
						const cat = ALLOWED_OUTPUT_CATEGORIES.has(entry.category as any) ? (entry.category as DebugOutputEntry["category"]) : "stdout";
						this.emitOutput(cat, scrubText(entry.text), safeTarget, isPositiveInt(entry.line) ? entry.line : undefined);
					}
				}
			}
			if (Array.isArray(body.sqlEvents)) {
				for (const ev of body.sqlEvents) {
					if (isPlainObject(ev) && typeof ev.sql === "string") {
						this.emit({
							type: "sql",
							event: {
								id: this.dapSqlSeq++,
								sql: scrubText(ev.sql),
								params: isPlainObject(ev.params) || Array.isArray(ev.params) ? (redactSecretValueWith(ev.params, redactor) as any) : undefined,
								elapsedMs: typeof ev.elapsedMs === "number" ? ev.elapsedMs : undefined,
								rowCount: typeof ev.rowCount === "number" ? ev.rowCount : undefined,
								error: typeof ev.error === "string" ? scrubText(ev.error) : undefined,
								timestamp: Date.now(),
							},
						});
					}
				}
			}
			const safeReturnValue = redactSecretValueWith(body.returnValue, redactor);
			if (isPlainObject(body.dataSourceResult)) {
				const ds = body.dataSourceResult;
				const safeRows = (Array.isArray(ds.rows) ? ds.rows.filter(Array.isArray) : []).map((row) =>
					redactor ? (redactSecretValueWith(row, redactor) as unknown[]) : row,
				);
				this.emit({
					type: "result",
					result: {
						columns: Array.isArray(ds.columns) ? ds.columns.map((c) => scrubText(String(c))) : [],
						rows: safeRows,
						nullCells: Array.isArray(ds.nullCells) ? ds.nullCells.filter(Array.isArray) : undefined,
						rowCount: typeof ds.rowCount === "number" && Number.isFinite(ds.rowCount) ? ds.rowCount : safeRows.length,
						truncated: Boolean(ds.truncated),
						elapsedMs: typeof ds.elapsedMs === "number" ? ds.elapsedMs : typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
						returnValue: safeReturnValue,
						nullAsBlank: Boolean(ds.nullAsBlank),
					},
				});
			} else if (safeReturnValue !== undefined) {
				this.emitOutput("stdout", scrubText(`Return value: ${formatDebugValue(safeReturnValue)}`), safeTarget);
			}
			const cleanDiff = sanitizeDbDiff(body.dbDiff);
			if (cleanDiff) {
				// Redact only cell data in inserted/deleted rows; preserve table and column schema identifiers intact.
				const scrubbedDiff: DebugDbDiff = redactor
					? {
							...cleanDiff,
							tables: cleanDiff.tables.map((t) => ({
								...t,
								inserted: redactSecretValueWith(t.inserted, redactor) as unknown[][],
								deleted: redactSecretValueWith(t.deleted, redactor) as unknown[][],
							})),
						}
					: cleanDiff;
				this.emit({ type: "dbDiff", diff: scrubbedDiff });
			}

			if (body.ok !== true || body.error) {
				const rawErr =
					typeof body.error === "string" && body.error.trim()
						? body.error
						: isPlainObject(body.error) && typeof body.error.message === "string" && body.error.message.trim()
							? body.error.message
							: body.ok === false
								? "STARLIMS execution failed."
								: `STARLIMS bridge ${route} did not confirm ok: true.`;
				const errMsg = scrubText(rawErr);
				const errLine = isPositiveInt(body.error?.line) ? body.error.line : undefined;
				this.emitOutput("stderr", errMsg, safeTarget, errLine);
				this.setState({
					sessionId,
					phase: "failed",
					backend: "starlims-http",
					targetPath: safeTarget,
					targetKind: req.targetKind,
					procedure: req.procedure,
					frames: errLine ? [{ id: 1, name: req.procedure || starlimsName, path: safeTarget, line: errLine }] : [],
					elapsedMs: typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
					error: errMsg,
				});
				return this.currentState();
			}

			// Enter Trace Replay mode if the bridge returned valid step-by-step captured trace frames.
			if (Array.isArray(body.traceFrames) && body.traceFrames.length > 0) {
				const entered = this.enterTraceReplay(
					sessionId,
					"starlims-http",
					safeTarget,
					req.targetKind,
					req.procedure,
					body.traceFrames,
					ws,
					typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
					safeReturnValue,
					redactor,
				);
				if (entered) return this.currentState();
			}

			this.setState({
				sessionId,
				phase: "stopped",
				backend: "starlims-http",
				targetPath: safeTarget,
				targetKind: req.targetKind,
				procedure: req.procedure,
				frames: [],
				elapsedMs: typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
				returnValue: safeReturnValue,
			});
			return this.currentState();
		} finally {
			if (this.activeAbort === controller) this.activeAbort = undefined;
		}
	}

	private traceBreakpointsSnapshot(): { pauseKeys: Set<string>; logpoints: Map<string, string[]> } {
		const pauseKeys = new Set<string>();
		const logpoints = new Map<string, string[]>();
		for (const [k, entry] of this.breakpointsByPath) {
			for (const b of entry.list) {
				if (!b.enabled) continue;
				const key = `${k}\0${b.line}`;
				if (b.logMessage?.trim()) {
					const list = logpoints.get(key) ?? [];
					list.push(b.logMessage.trim());
					logpoints.set(key, list);
				} else {
					pauseKeys.add(key);
				}
			}
		}
		return { pauseKeys, logpoints };
	}

	private emitTraceLogpointsForFrame(frame: DebugTraceFrame, logpoints: ReadonlyMap<string, string[]>) {
		if (!frame.path || logpoints.size === 0) return;
		const msgs = logpoints.get(`${fileKey(frame.path)}\0${frame.line}`);
		if (!msgs) return;
		for (const msg of msgs) {
			this.emitOutput("console", `[Logpoint] ${msg}`, frame.path, frame.line);
		}
	}

	private enterTraceReplay(
		sessionId: string,
		backend: DebugBackendKind,
		safeTarget: string,
		targetKind: DebugLaunchRequest["targetKind"],
		procedure: string | undefined,
		rawFrames: any[],
		ws: WorkspaceContext,
		elapsedMs?: number,
		returnValue?: unknown,
		redactor: SecretRedactor | null = null,
	): boolean {
		const scrubScope = (v: unknown): Record<string, unknown> | undefined => {
			if (!isPlainObject(v)) return undefined;
			return (redactor ? redactSecretValueWith(v, redactor) : v) as Record<string, unknown>;
		};
		const preferredRoot = owningRootFor(ws, safeTarget);
		this.traceFrames = rawFrames
			.filter((f) => isPlainObject(f) && typeof f.line === "number" && Number.isInteger(f.line) && f.line >= 1)
			.map((f, idx) => {
				// Resolve verified workspace file paths BEFORE any redaction so short passwords (e.g. `user:pass`) never corrupt paths/script names.
				const resolvedPath = f.path ? resolveWorkspacePath(ws, f.path, preferredRoot) : safeTarget;
				return {
					step: typeof f.step === "number" && Number.isFinite(f.step) ? f.step : idx + 1,
					script: typeof f.script === "string" ? f.script : basename(safeTarget),
					path: resolvedPath,
					procedure: typeof f.procedure === "string" ? f.procedure : procedure,
					line: f.line as number,
					locals: scrubScope(f.locals),
					publics: scrubScope(f.publics),
					me: scrubScope(f.me),
					session: scrubScope(f.session),
				};
			});
		if (!this.traceFrames.length) return false;

		// Jump to the first frame matching an enabled pause breakpoint (normal/conditional) if any, else frame 0.
		// Enabled logpoints emit their message to Debug Console without pausing.
		const { pauseKeys, logpoints } = this.traceBreakpointsSnapshot();
		let startIdx = 0;
		let hitBreakpoint = false;
		if (pauseKeys.size > 0) {
			const hit = this.traceFrames.findIndex((f) => f.path && pauseKeys.has(`${fileKey(f.path)}\0${f.line}`));
			if (hit >= 0) {
				startIdx = hit;
				hitBreakpoint = true;
			}
		}
		for (let i = 0; i <= startIdx; i++) {
			this.emitTraceLogpointsForFrame(this.traceFrames[i]!, logpoints);
		}
		// Invalidate any in-flight DAP `refreshDapStack()` so it cannot overwrite `"replaying"` back to `"paused"`.
		this.stopSeq++;
		this.state = {
			sessionId,
			phase: "replaying",
			backend,
			targetPath: safeTarget,
			targetKind,
			procedure,
			frames: [],
			elapsedMs,
			returnValue,
		};
		this.selectTraceFrame(startIdx, hitBreakpoint ? "breakpoint" : "trace");
		return true;
	}

	private selectTraceFrame(index: number, reason = "step") {
		if (!this.traceFrames.length) return;
		const safeIdx = typeof index === "number" && !Number.isNaN(index) ? Math.trunc(index) : 0;
		const clamped = Math.max(0, Math.min(this.traceFrames.length - 1, safeIdx));
		const frame = this.traceFrames[clamped]!;
		this.traceVars.reset();
		this.traceScopeRefs = [];
		if (frame.locals && Object.keys(frame.locals).length > 0) {
			this.traceScopeRefs.push({ name: "Locals", variablesReference: this.traceVars.register(frame.locals) });
		}
		if (frame.me && Object.keys(frame.me).length > 0) {
			this.traceScopeRefs.push({ name: "Me (Fields)", variablesReference: this.traceVars.register(frame.me) });
		}
		if (frame.publics && Object.keys(frame.publics).length > 0) {
			this.traceScopeRefs.push({ name: "Publics", variablesReference: this.traceVars.register(frame.publics) });
		}
		if (frame.session && Object.keys(frame.session).length > 0) {
			this.traceScopeRefs.push({ name: "Session", variablesReference: this.traceVars.register(frame.session) });
		}
		const stackFrame: DebugStackFrame = {
			id: clamped + 1,
			name: frame.procedure ? `${frame.script}.${frame.procedure}` : frame.script,
			path: frame.path,
			line: frame.line,
		};
		this.setState({
			...this.state,
			phase: "replaying",
			stoppedReason: reason,
			stoppedText: `Trace step ${clamped + 1} of ${this.traceFrames.length}`,
			frames: [stackFrame],
			replayIndex: clamped,
			replayCount: this.traceFrames.length,
		});
	}

	private async launchDapStdio(
		epoch: number,
		sessionId: string,
		ws: WorkspaceContext,
		safeTarget: string,
		explicitFixtures: string[] | undefined,
		req: DebugLaunchRequest,
	): Promise<DebugSessionState> {
		const cmd = this.config.adapterCommand?.trim();
		if (!cmd) throw new Error("Configure an offline DAP adapter command (debugAdapterCommand) in User Settings first.");

		// Coerce & validate all parameters BEFORE spawning the child adapter process!
		const coercedParams = (req.parameters ?? []).map((p) => ({
			name: p.name,
			type: p.type,
			value: coerceDebugParamValue(p),
		}));
		const fixtures =
			explicitFixtures !== undefined
				? explicitFixtures
				: discoverWorkspaceSqlFixtures(ws.roots?.length ? ws.roots : ws.root, ws.schemaFolder, ws.root, { madeForRuns: true });

		const argv = [cmd, ...(this.config.adapterArgs ?? [])];
		this.dapCommand = cmd;
		this.dapInitialized = false;
		this.dapCapabilities = {};
		this.dapThreadId = 1;
		this.dapExitCode = undefined;
		this.clearDapExitFallback();

		let resolveInit!: () => void;
		const initEventPromise = new Promise<void>((r) => {
			resolveInit = r;
		});
		this.dapInitializedResolve = () => {
			resolveInit();
		};

		const proc = Bun.spawn(argv, {
			cwd: ws.root,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		this.dapProc = proc;

		const cleanupSpawned = () => {
			if (this.dapProc === proc) {
				this.clearDapExitFallback();
				this.dapProc = undefined;
				this.dapInitialized = false;
			}
			this.rejectDapPendingFor(proc, new Error("Debug launch aborted."));
			killProcessTree(proc, cmd, true);
		};

		// Drain stderr into Debug Console without deadlocking the pipe.
		void (async () => {
			const decoder = new TextDecoder();
			try {
				for await (const chunk of proc.stderr) {
					if (this.disposed || epoch !== this.sessionEpoch) break;
					const text = decoder.decode(chunk, { stream: true });
					if (text.trim()) this.emitOutput("stderr", text);
				}
			} catch {
				// Stream closed.
			}
		})();

		// Read DAP frames from stdout via shared Content-Length reader.
		// Responses resolve unconditionally (so graceful `disconnect` finishes immediately without stalling);
		// DAP events are gated by `epoch === this.sessionEpoch && !this.disposed`.
		const reader = createFrameReader((body) => {
			try {
				this.handleDapMessage(proc, epoch, ws, body);
			} catch (err: any) {
				if (!this.disposed && epoch === this.sessionEpoch) {
					this.emitOutput("stderr", `DAP message handler error: ${String(err?.message ?? err)}`);
				}
			}
		});
		void (async () => {
			try {
				for await (const chunk of proc.stdout) {
					reader(chunk);
				}
			} catch {
				// Stream closed.
			}
		})();

		void proc.exited.then((code) => {
			this.rejectDapPendingFor(proc, new Error(`Debug adapter exited (code ${code}).`));
			if (this.dapProc === proc) {
				this.clearDapExitFallback();
				this.dapProc = undefined;
				this.dapInitialized = false;
			}
			if (this.disposed || epoch !== this.sessionEpoch) return;
			if (this.state.phase !== "stopped" && this.state.phase !== "failed" && this.state.phase !== "replaying") {
				const targetExit = this.dapExitCode;
				const targetFailed = targetExit !== undefined && targetExit !== 0;
				const adapterFailed = code !== 0;
				const failed = targetFailed || adapterFailed;
				this.setState({
					...this.state,
					phase: failed ? "failed" : "stopped",
					stoppedReason: undefined,
					stoppedText: undefined,
					frames: [],
					...(failed
						? {
								error: targetFailed
									? `Debug target exited with code ${targetExit}.`
									: `Debug adapter exited unexpectedly with code ${code}.`,
							}
						: {}),
				});
			}
		});

		try {
			const initBody = await this.sendDapRequestOn(proc, "initialize", {
				clientID: "ssl-studio",
				clientName: "SSL Studio",
				adapterID: "ssl",
				pathFormat: "path",
				linesStartAt1: true,
				columnsStartAt1: true,
				supportsVariableType: true,
			});
			if (this.disposed || epoch !== this.sessionEpoch) {
				cleanupSpawned();
				return this.currentState();
			}
			const caps: DebugAdapterCapabilities = {
				supportsStepBack: Boolean(initBody?.supportsStepBack),
				supportsConditionalBreakpoints: Boolean(initBody?.supportsConditionalBreakpoints),
				supportsHitConditionalBreakpoints: Boolean(initBody?.supportsHitConditionalBreakpoints),
				supportsLogPoints: Boolean(initBody?.supportsLogPoints),
				supportsEvaluateForHovers: Boolean(initBody?.supportsEvaluateForHovers),
				supportsConfigurationDoneRequest: Boolean(initBody?.supportsConfigurationDoneRequest),
			};
			this.dapCapabilities = caps;
			this.state = { ...this.state, capabilities: { ...caps } };

			const launchPromise = this.sendDapRequestOn(proc, "launch", {
				workspaceRoot: ws.root,
				targetKind: req.targetKind,
				program: safeTarget,
				procedure: req.procedure || undefined,
				source: req.source,
				parameters: coercedParams,
				fixtures,
				stopOnEntry: Boolean(req.stopOnEntry),
				rollback: req.rollback !== false,
			});
			let launchFailed = false;
			let launchError: unknown = null;
			let signalLaunchFailed!: () => void;
			const launchFailedPromise = new Promise<void>((r) => {
				signalLaunchFailed = r;
			});
			void launchPromise.then(
				() => {},
				(err) => {
					launchFailed = true;
					launchError = err;
					signalLaunchFailed();
				},
			);

			// Wait for `initialized` event (standard DAP allows it during initialize or asynchronously after launch succeeds).
			// Race only against launch failure, process exit, or a 1.5s fallback so a fast `launch` success never sends
			// `setBreakpoints`/`configurationDone` prematurely before `initialized`.
			await Promise.race([initEventPromise, launchFailedPromise, proc.exited.catch(() => {}), Bun.sleep(1500)]);
			if (this.disposed || epoch !== this.sessionEpoch) {
				cleanupSpawned();
				return this.currentState();
			}
			if (launchFailed) throw launchError;

			// Converge initial workspace breakpoints per file while `dapInitialized` is still false so concurrent
			// `setBreakpoints()` calls never race with stale pre-loop snapshots or resurrect deleted breakpoints.
			// Race each DAP request against `launchFailedPromise` so an adapter that emitted `initialized` during
			// `initialize` and then rejected `launch` fails fast instead of waiting 30s per request.
			const synced = new Map<string, { path: string; seq: number }>();
			for (let pass = 0; pass < 16; pass++) {
				if (launchFailed) throw launchError;
				if (this.dapProc !== proc || !isProcAlive(proc)) break;
				const toSync: { key: string; path: string }[] = [];
				for (const [k, entry] of this.breakpointsByPath.entries()) {
					const curSeq = this.bpSyncSeq.get(k) ?? 0;
					if (synced.get(k)?.seq !== curSeq) {
						toSync.push({ key: k, path: entry.path });
					}
				}
				for (const [k, prev] of synced.entries()) {
					if (!this.breakpointsByPath.has(k)) {
						toSync.push({ key: k, path: prev.path });
					}
				}
				if (toSync.length === 0) break;
				for (const item of toSync) {
					if (this.disposed || epoch !== this.sessionEpoch) {
						cleanupSpawned();
						return this.currentState();
					}
					if (launchFailed) throw launchError;
					if (this.dapProc !== proc || !isProcAlive(proc)) break;
					const latestEntry = this.breakpointsByPath.get(item.key);
					if (latestEntry) {
						const syncSeq = (this.bpSyncSeq.get(item.key) ?? 0) + 1;
						this.bpSyncSeq.set(item.key, syncSeq);
						synced.set(item.key, { path: latestEntry.path, seq: syncSeq });
						await Promise.race([
							this.syncDapBreakpointsForFile(proc, epoch, latestEntry.path, latestEntry.list, syncSeq).catch(() => {}),
							launchFailedPromise,
						]);
					} else if (synced.has(item.key)) {
						const syncSeq = (this.bpSyncSeq.get(item.key) ?? 0) + 1;
						this.bpSyncSeq.set(item.key, syncSeq);
						synced.delete(item.key);
						await Promise.race([
							this.syncDapBreakpointsForFile(proc, epoch, item.path, [], syncSeq).catch(() => {}),
							launchFailedPromise,
						]);
					}
					if (launchFailed) throw launchError;
				}
			}
			if (this.disposed || epoch !== this.sessionEpoch) {
				cleanupSpawned();
				return this.currentState();
			}
			if (launchFailed) throw launchError;
			if (this.dapProc === proc && isProcAlive(proc)) {
				this.dapInitialized = true;
				await Promise.race([
					this.sendDapRequestOn(proc, "configurationDone", {}).catch(() => {}),
					launchFailedPromise,
				]);
				if (launchFailed) throw launchError;
			}
			await launchPromise;
			if (this.disposed || epoch !== this.sessionEpoch) {
				cleanupSpawned();
				return this.currentState();
			}

			if (this.state.phase === "launching") {
				this.setState({ ...this.state, sessionId, phase: "running" });
			}
			return this.currentState();
		} catch (err) {
			cleanupSpawned();
			throw err;
		}
	}

	private handleDapMessage(proc: Subprocess<"pipe", "pipe", "pipe">, epoch: number, ws: WorkspaceContext, raw: string) {
		let msg: any;
		try {
			msg = JSON.parse(raw);
		} catch {
			return;
		}
		if (!isPlainObject(msg)) return;

		// Always resolve pending request responses (e.g., graceful disconnect during stop()).
		if (msg.type === "response" && typeof msg.request_seq === "number") {
			const pending = this.dapPending.get(msg.request_seq);
			if (!pending || pending.proc !== proc) return;
			this.dapPending.delete(msg.request_seq);
			clearTimeout(pending.timer);
			if (msg.success) pending.resolve(msg.body ?? {});
			else pending.reject(new Error(String(msg.message || `DAP ${pending.command} failed.`)));
			return;
		}

		// Gate all DAP events strictly on active session epoch and live instance.
		if (this.disposed || epoch !== this.sessionEpoch) return;
		if (msg.type !== "event" || typeof msg.event !== "string") return;
		const body: any = isPlainObject(msg.body) ? msg.body : {};

		switch (msg.event) {
			case "initialized":
				this.dapInitializedResolve?.();
				break;
			case "output": {
				const text = typeof body.output === "string" ? body.output : "";
				if (!text) break;
				const cat = ALLOWED_OUTPUT_CATEGORIES.has(body.category) ? body.category : "console";
				const path = resolveWorkspacePath(ws, body.source?.path, owningRootFor(ws, this.state.targetPath));
				this.emitOutput(cat, text, path, isPositiveInt(body.line) ? body.line : undefined);
				break;
			}
			case "stopped": {
				const threadId = typeof body.threadId === "number" ? body.threadId : this.dapThreadId;
				this.dapThreadId = threadId;
				const myStopSeq = ++this.stopSeq;
				void this.refreshDapStack(proc, epoch, myStopSeq, ws, threadId, String(body.reason ?? "pause"), typeof body.text === "string" ? body.text : undefined);
				break;
			}
			case "continued":
				this.stopSeq++;
				this.setState({ ...this.state, phase: "running", stoppedReason: undefined, stoppedText: undefined, frames: [] });
				break;
			case "terminated": {
				this.stopSeq++;
				this.clearDapExitFallback();
				this.finalizeDapExit(proc, this.dapCommand, this.dapExitCode ?? 0);
				break;
			}
			case "exited": {
				const exitCode = typeof body.exitCode === "number" && Number.isFinite(body.exitCode) ? Math.trunc(body.exitCode) : 0;
				this.dapExitCode = exitCode;
				if (this.dapProc === proc) {
					// Per DAP spec, `exited` may precede trailing output/result/traceReplay events and `terminated`.
					// Keep the adapter connected briefly for `terminated`, with a fallback timer if `terminated` is omitted.
					const cmd = this.dapCommand;
					this.clearDapExitFallback();
					this.dapExitFallbackTimer = setTimeout(() => {
						this.dapExitFallbackTimer = undefined;
						if (!this.disposed && epoch === this.sessionEpoch && this.dapProc === proc) {
							this.stopSeq++;
							this.finalizeDapExit(proc, cmd, this.dapExitCode ?? exitCode);
						}
					}, 500);
					this.dapExitFallbackTimer.unref?.();
				} else if (exitCode !== 0 && this.state.phase !== "replaying") {
					// `terminated` arrived first; promote `"stopped"` to `"failed"` on non-zero target exit code.
					this.stopSeq++;
					this.setState({
						...this.state,
						phase: "failed",
						stoppedReason: undefined,
						stoppedText: undefined,
						frames: [],
						error: this.state.error || `Debug target exited with code ${exitCode}.`,
					});
				}
				break;
			}
			case "ssl/dataSourceResult": {
				const safeRows = Array.isArray(body.rows) ? body.rows.filter(Array.isArray) : [];
				this.emit({
					type: "result",
					result: {
						columns: Array.isArray(body.columns) ? body.columns.map(String) : [],
						rows: safeRows,
						nullCells: Array.isArray(body.nullCells) ? body.nullCells.filter(Array.isArray) : undefined,
						rowCount: typeof body.rowCount === "number" && Number.isFinite(body.rowCount) ? body.rowCount : safeRows.length,
						truncated: Boolean(body.truncated),
						elapsedMs: typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
						returnValue: body.returnValue,
						nullAsBlank: Boolean(body.nullAsBlank),
					},
				});
				break;
			}
			case "ssl/sqlEvent":
				if (typeof body.sql === "string") {
					this.emit({
						type: "sql",
						event: {
							id: this.dapSqlSeq++,
							sql: body.sql,
							params: isPlainObject(body.params) || Array.isArray(body.params) ? body.params : undefined,
							elapsedMs: typeof body.elapsedMs === "number" ? body.elapsedMs : undefined,
							rowCount: typeof body.rowCount === "number" ? body.rowCount : undefined,
							error: typeof body.error === "string" ? body.error : undefined,
							timestamp: Date.now(),
						},
					});
				}
				break;
			case "ssl/dbDiff": {
				const cleanDiff = sanitizeDbDiff(body);
				if (cleanDiff) {
					this.emit({ type: "dbDiff", diff: cleanDiff });
				}
				break;
			}
			case "ssl/traceReplay":
				if (Array.isArray(body.traceFrames) && body.traceFrames.length > 0 && this.state.sessionId && this.state.targetPath && this.state.targetKind) {
					this.enterTraceReplay(this.state.sessionId, "dap-stdio", this.state.targetPath, this.state.targetKind, this.state.procedure, body.traceFrames, ws);
				}
				break;
		}
	}

	private async refreshDapStack(
		proc: Subprocess<"pipe", "pipe", "pipe">,
		epoch: number,
		myStopSeq: number,
		ws: WorkspaceContext,
		threadId: number,
		reason: string,
		text?: string,
	) {
		try {
			const res = await this.sendDapRequestOn(proc, "stackTrace", { threadId, startFrame: 0, levels: 50 });
			if (this.disposed || epoch !== this.sessionEpoch || myStopSeq !== this.stopSeq) return;
			const preferredRoot = owningRootFor(ws, this.state.targetPath);
			const frames: DebugStackFrame[] = (Array.isArray(res.stackFrames) ? res.stackFrames : []).map((sf: any) => ({
				id: Number(sf.id ?? 0),
				name: String(sf.name ?? "frame"),
				path: resolveWorkspacePath(ws, sf?.source?.path, preferredRoot),
				line: isPositiveInt(sf.line) ? sf.line : 1,
				column: isPositiveInt(sf.column) ? sf.column : undefined,
				presentationHint: sf.presentationHint,
			}));
			this.setState({
				...this.state,
				phase: "paused",
				threadId,
				stoppedReason: reason,
				stoppedText: text,
				frames,
			});
		} catch (e: any) {
			if (!this.disposed && epoch === this.sessionEpoch && myStopSeq === this.stopSeq) {
				this.emitOutput("stderr", `Could not fetch call stack: ${String(e?.message ?? e)}`);
				// Still transition to `"paused"` if the adapter is alive so Resume/Step controls stay usable.
				if (this.dapProc === proc && isProcAlive(proc)) {
					this.setState({
						...this.state,
						phase: "paused",
						threadId,
						stoppedReason: reason,
						stoppedText: text,
						frames: [],
					});
				}
			}
		}
	}

	private async syncDapBreakpointsForFile(
		proc: Subprocess<"pipe", "pipe", "pipe">,
		epoch: number,
		safePath: string,
		list: DebugBreakpoint[],
		syncSeq: number,
	): Promise<DebugBreakpoint[]> {
		const pathKey = fileKey(safePath);
		const enabled = list.filter((b) => b.enabled);
		const res = await this.sendDapRequestOn(proc, "setBreakpoints", {
			source: { path: safePath, name: basename(safePath) },
			breakpoints: enabled.map((b) => ({
				line: b.line,
				...(b.condition ? { condition: b.condition } : {}),
				...(b.hitCondition ? { hitCondition: b.hitCondition } : {}),
				...(b.logMessage ? { logMessage: b.logMessage } : {}),
			})),
		});
		if (this.disposed || epoch !== this.sessionEpoch || this.bpSyncSeq.get(pathKey) !== syncSeq) {
			return this.breakpointsByPath.get(pathKey)?.list ?? [];
		}
		const returned: any[] = Array.isArray(res.breakpoints) ? res.breakpoints : [];
		let rIdx = 0;
		const updated: DebugBreakpoint[] = list.map((b) => {
			const { message: _oldMsg, ...base } = b;
			if (!b.enabled) return { ...base, verified: undefined };
			const r = returned[rIdx++];
			return {
				...base,
				line: typeof r?.line === "number" && Number.isInteger(r.line) && r.line >= 1 ? r.line : b.line,
				verified: r ? Boolean(r.verified) : true,
				...(typeof r?.message === "string" && r.message ? { message: r.message } : {}),
			};
		});
		// Deduplicate distinct breakpoints that the adapter snapped onto the same executable line (1 BP per line).
		const deduped: DebugBreakpoint[] = [];
		const seenLines = new Set<number>();
		for (const bp of updated) {
			if (seenLines.has(bp.line)) continue;
			seenLines.add(bp.line);
			deduped.push(bp);
		}
		if (deduped.length === 0) this.breakpointsByPath.delete(pathKey);
		else this.breakpointsByPath.set(pathKey, { path: safePath, list: deduped });
		this.emit({ type: "breakpoints", path: safePath, breakpoints: deduped });
		return deduped;
	}

	private sendDapRequestOn(
		proc: Subprocess<"pipe", "pipe", "pipe"> | undefined,
		command: string,
		args: Record<string, unknown>,
		timeoutMs = DAP_REQUEST_TIMEOUT_MS,
	): Promise<any> {
		if (!proc || !isProcAlive(proc)) {
			return Promise.reject(new Error("No active DAP debug session."));
		}
		const seq = this.dapSeq++;
		const payload = JSON.stringify({ seq, type: "request", command, arguments: args });
		return new Promise((resolveReq, rejectReq) => {
			const timer = setTimeout(() => {
				this.dapPending.delete(seq);
				rejectReq(new Error(`DAP request "${command}" timed out after ${Math.round(timeoutMs / 1000)}s.`));
			}, timeoutMs);
			this.dapPending.set(seq, { proc, command, resolve: resolveReq, reject: rejectReq, timer });
			const failWrite = (e: unknown) => {
				if (!this.dapPending.has(seq)) return;
				clearTimeout(timer);
				this.dapPending.delete(seq);
				rejectReq(new Error(`Failed writing DAP "${command}": ${String((e as any)?.message ?? e)}`));
			};
			try {
				const writeRes = proc.stdin.write(frame(payload));
				if (writeRes && typeof (writeRes as PromiseLike<unknown>).then === "function") {
					void Promise.resolve(writeRes).catch(failWrite);
				}
			} catch (e: any) {
				failWrite(e);
			}
		});
	}

	private dapRequest(command: string, args: Record<string, unknown>, timeoutMs = DAP_REQUEST_TIMEOUT_MS): Promise<any> {
		return this.sendDapRequestOn(this.dapProc, command, args, timeoutMs);
	}

	private rejectDapPendingFor(proc: Subprocess<"pipe", "pipe", "pipe">, err: Error) {
		for (const [seq, p] of [...this.dapPending.entries()]) {
			if (p.proc !== proc) continue;
			this.dapPending.delete(seq);
			clearTimeout(p.timer);
			p.reject(err);
		}
	}

	private rejectAllDapPending(err: Error) {
		for (const p of this.dapPending.values()) {
			clearTimeout(p.timer);
			p.reject(err);
		}
		this.dapPending.clear();
	}

	private async runDapMotion(command: "continue" | "next" | "stepIn" | "stepOut" | "stepBack"): Promise<void> {
		if (this.state.phase !== "paused") return;
		const epoch = this.sessionEpoch;
		const prev = this.currentState();
		// Always bump stopSeq so any in-flight `refreshDapStack()` from an earlier `stopped` event cannot overwrite running state.
		this.stopSeq++;
		this.setState({ ...this.state, phase: "running", stoppedReason: undefined, stoppedText: undefined, frames: [] });
		try {
			await this.dapRequest(command, { threadId: this.dapThreadId });
		} catch (e) {
			if (!this.disposed && this.sessionEpoch === epoch && this.currentState().phase === "running") {
				this.setState(prev);
			}
			throw e;
		}
	}

	async continue(): Promise<void> {
		if (this.state.phase === "replaying") {
			const cur = this.state.replayIndex ?? 0;
			const { pauseKeys, logpoints } = this.traceBreakpointsSnapshot();
			for (let i = cur + 1; i < this.traceFrames.length; i++) {
				const f = this.traceFrames[i]!;
				this.emitTraceLogpointsForFrame(f, logpoints);
				if (f.path && pauseKeys.has(`${fileKey(f.path)}\0${f.line}`)) {
					this.selectTraceFrame(i, "breakpoint");
					return;
				}
			}
			this.selectTraceFrame(this.traceFrames.length - 1, "end");
			return;
		}
		if (this.state.backend !== "dap-stdio") return;
		await this.runDapMotion("continue");
	}

	async pause(): Promise<void> {
		if (this.state.backend !== "dap-stdio" || this.state.phase !== "running") return;
		await this.dapRequest("pause", { threadId: this.dapThreadId });
	}

	private stepForwardReplay() {
		const cur = this.state.replayIndex ?? 0;
		const nextIdx = cur + 1;
		if (nextIdx < this.traceFrames.length) {
			const { logpoints } = this.traceBreakpointsSnapshot();
			this.emitTraceLogpointsForFrame(this.traceFrames[nextIdx]!, logpoints);
		}
		this.selectTraceFrame(nextIdx, "step");
	}

	async stepOver(): Promise<void> {
		if (this.state.phase === "replaying") {
			this.stepForwardReplay();
			return;
		}
		if (this.state.backend !== "dap-stdio") return;
		await this.runDapMotion("next");
	}

	async stepInto(): Promise<void> {
		if (this.state.phase === "replaying") {
			this.stepForwardReplay();
			return;
		}
		if (this.state.backend !== "dap-stdio") return;
		await this.runDapMotion("stepIn");
	}

	async stepOut(): Promise<void> {
		if (this.state.phase === "replaying") {
			this.stepForwardReplay();
			return;
		}
		if (this.state.backend !== "dap-stdio") return;
		await this.runDapMotion("stepOut");
	}

	async stepBack(): Promise<void> {
		if (this.state.phase === "replaying") {
			this.selectTraceFrame((this.state.replayIndex ?? 0) - 1, "stepBack");
			return;
		}
		if (this.state.backend === "dap-stdio") {
			if (!this.dapCapabilities.supportsStepBack) return;
			await this.runDapMotion("stepBack");
		}
	}

	async replayJump(stepIndex: number): Promise<void> {
		if (this.state.phase !== "replaying") return;
		this.selectTraceFrame(stepIndex, "jump");
	}

	async scopes(frameId: number): Promise<DebugScope[]> {
		if (this.state.phase === "replaying") {
			return [...this.traceScopeRefs];
		}
		if (this.state.backend !== "dap-stdio" || !this.dapProc) return [];
		const res = await this.dapRequest("scopes", { frameId });
		return (Array.isArray(res.scopes) ? res.scopes : []).map((s: any) => ({
			name: String(s.name ?? "Scope"),
			variablesReference: Number(s.variablesReference ?? 0),
			expensive: Boolean(s.expensive),
		}));
	}

	async variables(variablesReference: number): Promise<DebugVariable[]> {
		if (this.state.phase === "replaying") {
			return this.traceVars.variablesOf(variablesReference);
		}
		if (this.state.backend !== "dap-stdio" || !this.dapProc) return [];
		const res = await this.dapRequest("variables", { variablesReference });
		return (Array.isArray(res.variables) ? res.variables : []).map((v: any) => ({
			name: String(v.name ?? ""),
			value: String(v.value ?? ""),
			type: typeof v.type === "string" ? v.type : undefined,
			variablesReference: Number(v.variablesReference ?? 0),
			namedVariables: typeof v.namedVariables === "number" ? v.namedVariables : undefined,
			indexedVariables: typeof v.indexedVariables === "number" ? v.indexedVariables : undefined,
		}));
	}

	async evaluate(expression: string, frameId?: number, context: "watch" | "repl" | "hover" = "repl"): Promise<DebugEvaluateResult> {
		if (this.state.phase === "replaying") {
			const idx = this.state.replayIndex ?? 0;
			const frame = this.traceFrames[idx];
			if (!frame) return { result: "No active trace frame.", variablesReference: 0 };
			return this.traceVars.evaluateInFrame(frame, expression);
		}
		if (this.state.backend !== "dap-stdio" || !this.dapProc) {
			return { result: "Expression evaluation requires a paused DAP session or active Trace Replay.", variablesReference: 0 };
		}
		const res = await this.dapRequest("evaluate", {
			expression,
			...(typeof frameId === "number" ? { frameId } : {}),
			context,
		});
		return {
			result: String(res.result ?? ""),
			type: typeof res.type === "string" ? res.type : undefined,
			variablesReference: Number(res.variablesReference ?? 0),
		};
	}

	private clearDapExitFallback() {
		if (this.dapExitFallbackTimer) {
			clearTimeout(this.dapExitFallbackTimer);
			this.dapExitFallbackTimer = undefined;
		}
	}

	private finalizeDapExit(proc: Subprocess<"pipe", "pipe", "pipe">, cmd: string, exitCode: number) {
		this.clearDapExitFallback();
		if (this.dapProc === proc) {
			this.dapProc = undefined;
			this.dapInitialized = false;
			this.dyingProcs.set(proc, cmd);
			// Schedule disconnect on microtask so any trailing `exited` frame in the same stdout chunk processes first.
			queueMicrotask(() => void this.disconnectDapProc(proc, cmd));
		}
		if (this.state.phase !== "replaying") {
			if (exitCode !== 0) {
				this.setState({
					...this.state,
					phase: "failed",
					stoppedReason: undefined,
					stoppedText: undefined,
					frames: [],
					error: this.state.error || `Debug target exited with code ${exitCode}.`,
				});
			} else if (this.state.phase !== "stopped" && this.state.phase !== "failed") {
				this.setState({ ...this.state, phase: "stopped", stoppedReason: undefined, stoppedText: undefined, frames: [] });
			}
		}
	}

	private async disconnectDapProc(proc: Subprocess<"pipe", "pipe", "pipe">, cmd: string): Promise<void> {
		if (this.dapProc === proc) {
			this.dapProc = undefined;
			this.dapInitialized = false;
		}
		// Register in dyingProcs BEFORE awaiting disconnect so synchronous dispose() always SIGKILLs it.
		this.dyingProcs.set(proc, cmd);
		if (isProcAlive(proc)) {
			// Race graceful DAP disconnect against process exit so shutdown completes in milliseconds.
			await Promise.race([
				this.sendDapRequestOn(proc, "disconnect", { terminateDebuggee: true }, 1200).catch(() => {}),
				proc.exited.catch(() => {}),
			]);
		}
		this.rejectDapPendingFor(proc, new Error("Debug session stopped."));
		killProcessTree(proc, cmd, false);
		const timer = setTimeout(() => killProcessTree(proc, cmd, true), 1500);
		timer.unref?.();
		void proc.exited.finally(() => {
			clearTimeout(timer);
			this.dyingProcs.delete(proc);
		});
	}

	private async teardownActiveSession(): Promise<void> {
		this.activeAbort?.abort();
		this.activeAbort = undefined;
		this.clearDapExitFallback();
		this.dapExitCode = undefined;
		this.dapCapabilities = {};
		this.dapInitializedResolve?.();
		this.dapInitializedResolve = undefined;
		this.traceFrames = [];
		this.traceVars.reset();
		this.traceScopeRefs = [];

		const proc = this.dapProc;
		const cmd = this.dapCommand;
		this.dapProc = undefined;
		this.dapInitialized = false;

		if (proc) {
			await this.disconnectDapProc(proc, cmd);
		}
	}

	async stop(): Promise<void> {
		const epoch = ++this.sessionEpoch;
		this.stopSeq++;
		await this.teardownActiveSession();
		if (!this.disposed && epoch === this.sessionEpoch && this.state.phase !== "idle") {
			this.setState(idleDebugState());
		}
	}

	/** Removes cached breakpoints (and stops any active session) whose files no longer lie inside any open workspace folder. */
	async pruneBreakpointsOutsideWorkspace(): Promise<void> {
		const ws = this.getWorkspace();
		if (!ws) {
			this.breakpointsByPath.clear();
			this.bpSyncSeq.clear();
			if (this.state.phase !== "idle") await this.stop();
			return;
		}
		const removedPaths: string[] = [];
		for (const [k, entry] of [...this.breakpointsByPath.entries()]) {
			try {
				ws.inside(entry.path);
			} catch {
				removedPaths.push(entry.path);
				this.breakpointsByPath.delete(k);
				this.bpSyncSeq.delete(k);
			}
		}
		// If the active debug session targets a file inside the removed folder, tear it down cleanly.
		if (this.state.phase !== "idle" && this.state.targetPath) {
			let targetInside = true;
			try {
				ws.inside(this.state.targetPath);
			} catch {
				targetInside = false;
			}
			if (!targetInside) {
				await this.stop();
				return;
			}
		}
		// If a live DAP session continues on a remaining folder, clear ghost breakpoints for removed-folder files.
		const activeProc = this.dapProc;
		if (activeProc && this.dapInitialized && isProcAlive(activeProc) && this.state.backend === "dap-stdio" && removedPaths.length > 0) {
			for (const removedPath of removedPaths) {
				await this.sendDapRequestOn(activeProc, "setBreakpoints", {
					source: { path: removedPath, name: basename(removedPath) },
					breakpoints: [],
				}).catch(() => {});
			}
		}
	}

	/** Remaps cached and live DAP breakpoints when a workspace file or directory is renamed (including via Agent or another tab). */
	async remapBreakpointsForPath(fromPath: string, toPath: string): Promise<void> {
		if (this.disposed) return;
		const ws = this.getWorkspace();
		const touchedOld: string[] = [];
		const movedEntries: { newPath: string; list: DebugBreakpoint[] }[] = [];
		for (const [k, entry] of [...this.breakpointsByPath.entries()]) {
			const tail = matchPathTail(entry.path, fromPath);
			if (tail === null) continue;
			const rawNext = tail === "" ? resolve(toPath) : join(resolve(toPath), tail);
			let safeNext = rawNext;
			if (ws) {
				try {
					safeNext = ws.inside(rawNext);
				} catch {
					continue;
				}
			}
			const nextKey = fileKey(safeNext);
			if (nextKey !== k) {
				touchedOld.push(entry.path);
			}
			this.breakpointsByPath.delete(k);
			this.bpSyncSeq.delete(k);
			const existing = this.breakpointsByPath.get(nextKey)?.list ?? [];
			const merged: DebugBreakpoint[] = [];
			const seenLines = new Set<number>();
			for (const bp of [...existing, ...entry.list.map((b) => ({ ...b, path: safeNext }))]) {
				if (seenLines.has(bp.line)) continue;
				seenLines.add(bp.line);
				merged.push(bp);
			}
			merged.sort((a, b) => a.line - b.line);
			this.breakpointsByPath.set(nextKey, { path: safeNext, list: merged });
			movedEntries.push({ newPath: safeNext, list: merged });
		}
		if (touchedOld.length === 0 && movedEntries.length === 0) return;
		const movedKeys = new Set(movedEntries.map((m) => fileKey(m.newPath)));
		const activeProc = this.dapProc;
		const syncDap = Boolean(activeProc && this.dapInitialized && isProcAlive(activeProc) && this.state.backend === "dap-stdio");
		for (const oldPath of touchedOld) {
			if (movedKeys.has(fileKey(oldPath))) continue;
			this.emit({ type: "breakpoints", path: oldPath, breakpoints: [] });
			if (syncDap && activeProc) {
				await this.sendDapRequestOn(activeProc, "setBreakpoints", {
					source: { path: oldPath, name: basename(oldPath) },
					breakpoints: [],
				}).catch(() => {});
			}
		}
		for (const { newPath, list } of movedEntries) {
			if (syncDap && activeProc) {
				const k = fileKey(newPath);
				const seq = (this.bpSyncSeq.get(k) ?? 0) + 1;
				this.bpSyncSeq.set(k, seq);
				await this.syncDapBreakpointsForFile(activeProc, this.sessionEpoch, newPath, list, seq).catch(() => {
					this.emit({ type: "breakpoints", path: newPath, breakpoints: list });
				});
			} else {
				this.emit({ type: "breakpoints", path: newPath, breakpoints: list });
			}
		}
	}

	/** Removes cached and live DAP breakpoints under a trashed/deleted file or directory and notifies connected tabs. */
	async removeBreakpointsForPath(targetPath: string): Promise<void> {
		if (this.disposed) return;
		const removedPaths: string[] = [];
		for (const [k, entry] of [...this.breakpointsByPath.entries()]) {
			if (matchPathTail(entry.path, targetPath) === null) continue;
			removedPaths.push(entry.path);
			this.breakpointsByPath.delete(k);
			this.bpSyncSeq.delete(k);
		}
		if (removedPaths.length === 0) return;
		const activeProc = this.dapProc;
		const syncDap = Boolean(activeProc && this.dapInitialized && isProcAlive(activeProc) && this.state.backend === "dap-stdio");
		for (const oldPath of removedPaths) {
			this.emit({ type: "breakpoints", path: oldPath, breakpoints: [] });
			if (syncDap && activeProc) {
				await this.sendDapRequestOn(activeProc, "setBreakpoints", {
					source: { path: oldPath, name: basename(oldPath) },
					breakpoints: [],
				}).catch(() => {});
			}
		}
	}

	async workspaceChanged(): Promise<void> {
		this.breakpointsByPath.clear();
		this.bpSyncSeq.clear();
		await this.stop();
	}

	dispose() {
		this.disposed = true;
		this.sessionEpoch++;
		this.stopSeq++;
		this.clearDapExitFallback();
		this.dapExitCode = undefined;
		this.dapCapabilities = {};
		this.dapInitializedResolve?.();
		this.dapInitializedResolve = undefined;
		this.activeAbort?.abort();
		this.activeAbort = undefined;
		this.rejectAllDapPending(new Error("Backend disposed."));
		if (this.dapProc) {
			this.dyingProcs.set(this.dapProc, this.dapCommand);
			this.dapProc = undefined;
			this.dapInitialized = false;
		}
		for (const [proc, cmd] of [...this.dyingProcs.entries()]) {
			killProcessTree(proc, cmd, true);
			this.dyingProcs.delete(proc);
		}
		this.breakpointsByPath.clear();
		this.bpSyncSeq.clear();
		this.traceFrames = [];
		this.traceVars.reset();
		this.state = idleDebugState();
	}
}
