// Shared Debugger & Data Source Runner protocol types, URL security validation,
// parameter coercion, and SQL placeholder helpers (ADR 0055).
// Strictly clean-room and SSL-parser-free (ADR 0003).

export type DebugBackendKind = "starlims-http" | "local-sql" | "dap-stdio";
export type DebugServerAuthMode = "none" | "bearer" | "basic" | "header";
export type DebugTargetKind = "script" | "datasource" | "sql";
export type DebugParamType = "string" | "number" | "boolean" | "date" | "null" | "json";
export type DebugSessionPhase = "idle" | "launching" | "running" | "paused" | "replaying" | "stopped" | "failed";

export const DEBUG_BACKENDS: readonly DebugBackendKind[] = ["starlims-http", "local-sql", "dap-stdio"];
export const DEBUG_AUTH_MODES: readonly DebugServerAuthMode[] = ["none", "bearer", "basic", "header"];

export type DebugParamInput = {
	name: string;
	type: DebugParamType;
	value: string;
};

export type DebugBreakpoint = {
	id: string;
	path: string;
	line: number;
	enabled: boolean;
	condition?: string;
	hitCondition?: string;
	logMessage?: string;
	verified?: boolean;
	message?: string;
};

export type DebugStackFrame = {
	id: number;
	name: string;
	path?: string;
	line: number;
	column?: number;
	presentationHint?: "normal" | "label" | "subtle";
};

export type DebugScope = {
	name: string;
	variablesReference: number;
	expensive?: boolean;
};

export type DebugVariable = {
	name: string;
	value: string;
	type?: string;
	variablesReference: number;
	namedVariables?: number;
	indexedVariables?: number;
};

export type DebugOutputEntry = {
	id?: number;
	category: "console" | "stdout" | "stderr" | "important" | "telemetry";
	text: string;
	path?: string;
	line?: number;
	timestamp?: number;
};

export type DebugSqlEvent = {
	id: number;
	sql: string;
	params?: Record<string, unknown> | unknown[];
	elapsedMs?: number;
	rowCount?: number;
	error?: string;
	timestamp?: number;
};

export type DebugDataSourceResult = {
	columns: string[];
	rows: unknown[][];
	/** Marks cells that were SQL NULL prior to `:NULLASBLANK` rendering. */
	nullCells?: boolean[][];
	rowCount: number;
	truncated?: boolean;
	elapsedMs?: number;
	returnValue?: unknown;
	nullAsBlank?: boolean;
};

export type DebugTableDiff = {
	table: string;
	columns: string[];
	inserted: unknown[][];
	deleted: unknown[][];
	/** Total inserted rows when `inserted` is capped for transport. */
	insertedTotal?: number;
	/** Total deleted rows when `deleted` is capped for transport. */
	deletedTotal?: number;
	beforeCount: number;
	afterCount: number;
};

export type DebugDbDiff = {
	changed: boolean;
	tables: DebugTableDiff[];
	/** The tables of which only the first rows were compared, and how many. */
	partly?: { tables: string[]; rows: number };
};

export type DebugTraceFrame = {
	step: number;
	script: string;
	path?: string;
	procedure?: string;
	line: number;
	locals?: Record<string, unknown>;
	publics?: Record<string, unknown>;
	me?: Record<string, unknown>;
	session?: Record<string, unknown>;
};

export type DebugLaunchRequest = {
	backend: DebugBackendKind;
	targetKind: DebugTargetKind;
	path: string;
	procedure?: string;
	/** Optional unsaved editor text for local-sql or opted-in dev bridge execution. */
	source?: string;
	/** Optional 0-based line where SQL body starts (from `sqlBodyStart` / LSP lexical tokens, ADR 0038); `null` = confirmed SSL `.ds`. */
	sqlStartLine?: number | null;
	parameters: DebugParamInput[];
	fixtures?: string[];
	stopOnEntry?: boolean;
	rollback?: boolean;
	traceMode?: boolean;
	/** Runtime-only credential (bearer/header token, or "user:pass" for basic auth); never persisted. */
	authSecret?: string;
	/** Explicit confirmation that a remote starlims-http server is non-production. */
	confirmNonProduction?: boolean;
	timeoutMs?: number;
	maxRows?: number;
};

export type DebugHealthResult = {
	ok: boolean;
	backend: DebugBackendKind;
	bridgeVersion?: string;
	environment?: string;
	production?: boolean;
	message?: string;
	capabilities?: {
		runScript?: boolean;
		runDataSource?: boolean;
		traceReplay?: boolean;
		rollback?: boolean;
		interactive?: boolean;
	};
};

export type DebugPersistedState = {
	breakpoints: DebugBreakpoint[];
	watches: string[];
	/** Recent non-secret parameter drafts keyed by canonical target ("path::proc"). */
	recentParams: Record<string, DebugParamInput[]>;
	/** `null` = auto-discover all workspace SQL fixtures; `[]` = explicitly none; non-empty = explicit selection. */
	selectedFixtures: string[] | null;
};

export type DebugAdapterCapabilities = {
	supportsStepBack?: boolean;
	supportsConditionalBreakpoints?: boolean;
	supportsHitConditionalBreakpoints?: boolean;
	supportsLogPoints?: boolean;
	supportsEvaluateForHovers?: boolean;
	supportsConfigurationDoneRequest?: boolean;
};

export type DebugSessionState = {
	sessionId: string | null;
	phase: DebugSessionPhase;
	backend: DebugBackendKind | null;
	targetPath: string | null;
	targetKind: DebugTargetKind | null;
	procedure?: string;
	threadId?: number;
	stoppedReason?: string;
	stoppedText?: string;
	frames: DebugStackFrame[];
	/** Capabilities advertised by the active DAP adapter during `initialize`. */
	capabilities?: DebugAdapterCapabilities;
	/** 0-based cursor into captured traceFrames when `phase === "replaying"`. */
	replayIndex?: number;
	replayCount?: number;
	elapsedMs?: number;
	returnValue?: unknown;
	error?: string;
};

export type DebugEvaluateResult = {
	result: string;
	type?: string;
	variablesReference: number;
};

export type DebugEvent =
	| { type: "state"; state: DebugSessionState }
	| { type: "output"; entry: DebugOutputEntry }
	| { type: "sql"; event: DebugSqlEvent }
	| { type: "result"; result: DebugDataSourceResult }
	| { type: "dbDiff"; diff: DebugDbDiff }
	| { type: "breakpoints"; path: string; breakpoints: DebugBreakpoint[] };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackDebugHost(hostname: string): boolean {
	return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Validates a STARLIMS Debug Bridge server URL (`debugServerUrl`).
 * Requires `http:`/`https:` on loopback (`127.0.0.1`, `localhost`, `[::1]`) or `https:` for remote hosts.
 * Rejects embedded credentials, query strings, and URL fragments. Returns normalized URL without trailing slash.
 */
export function validateDebugServerUrl(raw: string): string {
	if (/[\x00-\x1f\x7f]/.test(raw)) {
		throw new Error("Debug bridge server URL must not contain control characters.");
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Debug bridge server URL cannot be empty.");
	if (trimmed.includes("?") || trimmed.includes("#")) {
		throw new Error("Debug bridge URL must not include query strings or fragments.");
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*@/.test(trimmed)) {
		throw new Error("Debug bridge URL must not include embedded credentials (use runtime authentication instead).");
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`Invalid debug bridge server URL "${trimmed}".`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`Debug bridge URL must use https: (or http: on loopback), got "${parsed.protocol}".`);
	}
	if (parsed.username || parsed.password) {
		throw new Error("Debug bridge URL must not include embedded credentials (use runtime authentication instead).");
	}
	if (parsed.search || parsed.hash) {
		throw new Error("Debug bridge URL must not include query strings or fragments.");
	}
	const loopback = isLoopbackDebugHost(parsed.hostname);
	if (parsed.protocol === "http:" && !loopback) {
		throw new Error(`Remote debug bridge URL "${parsed.origin}" must use https:. Plain http: is allowed only on loopback.`);
	}
	const cleanPath = parsed.pathname.replace(/\/+$/, "");
	return `${parsed.origin}${cleanPath}`;
}

/** Coerces a typed UI parameter entry into its runtime JSON/SQL value. */
export function coerceDebugParamValue(param: DebugParamInput): unknown {
	const raw = param.value ?? "";
	switch (param.type) {
		case "null":
			return null;
		case "boolean": {
			const low = raw.trim().toLowerCase();
			if (low === "true" || low === "1" || low === ".t." || low === "yes") return true;
			if (low === "false" || low === "0" || low === ".f." || low === "no" || low === "") return false;
			throw new Error(`Parameter "${param.name}" expects a boolean (true/false/.T./.F.), got "${raw}".`);
		}
		case "number": {
			const trimmed = raw.trim();
			if (!trimmed) return 0;
			const n = Number(trimmed);
			if (!Number.isFinite(n)) throw new Error(`Parameter "${param.name}" expects a finite number, got "${raw}".`);
			return n;
		}
		case "json": {
			const trimmed = raw.trim();
			if (!trimmed) return null;
			try {
				return JSON.parse(trimmed);
			} catch (e: any) {
				throw new Error(`Parameter "${param.name}" has invalid JSON: ${String(e?.message ?? e)}`);
			}
		}
		case "date":
		case "string":
		default:
			return raw;
	}
}

/**
 * Extracts unique STARLIMS SQL `?paramName?` and T-SQL `@paramName` placeholders (excluding `@@system`
 * variables) in first-appearance order, ignoring SQL string literals (`'...'`), quoted/bracketed/backtick
 * identifiers, and SQL comments (`-- ...`, `/* ... * /`).
 * Operates strictly on SQL text (ADR 0015 / ADR 0038).
 */
export function extractSqlPlaceholders(sql: string): string[] {
	const seen = new Set<string>();
	const names: string[] = [];
	const len = sql.length;
	let i = 0;
	while (i < len) {
		const ch = sql[i]!;
		const next = i + 1 < len ? sql[i + 1]! : "";
		// Line comment --
		if (ch === "-" && next === "-") {
			const nl = sql.indexOf("\n", i + 2);
			i = nl < 0 ? len : nl + 1;
			continue;
		}
		// Block comment /* ... */
		if (ch === "/" && next === "*") {
			const end = sql.indexOf("*/", i + 2);
			i = end < 0 ? len : end + 2;
			continue;
		}
		// Single-quoted SQL string literal (with '' escapes)
		if (ch === "'") {
			i++;
			while (i < len) {
				if (sql[i] === "'") {
					if (i + 1 < len && sql[i + 1] === "'") {
						i += 2;
						continue;
					}
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		// Double-quoted SQL identifier
		if (ch === '"') {
			i++;
			while (i < len) {
				if (sql[i] === '"') {
					if (i + 1 < len && sql[i + 1] === '"') {
						i += 2;
						continue;
					}
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		// Bracketed SQL identifier [...] (with ]] escape)
		if (ch === "[") {
			i++;
			while (i < len) {
				if (sql[i] === "]") {
					if (i + 1 < len && sql[i + 1] === "]") {
						i += 2;
						continue;
					}
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		// Backtick SQL identifier `...` (with `` escape)
		if (ch === "`") {
			i++;
			while (i < len) {
				if (sql[i] === "`") {
					if (i + 1 < len && sql[i + 1] === "`") {
						i += 2;
						continue;
					}
					i++;
					break;
				}
				i++;
			}
			continue;
		}
		// STARLIMS ?paramName? placeholder (not immediately preceded by another ?)
		if (ch === "?" && (i === 0 || sql[i - 1] !== "?")) {
			const re = /\?([A-Za-z_][A-Za-z0-9_]*)\?/y;
			re.lastIndex = i;
			const match = re.exec(sql);
			if (match) {
				const name = match[1]!;
				const key = name.toLowerCase();
				if (!seen.has(key)) {
					seen.add(key);
					names.push(name);
				}
				i += match[0].length;
				continue;
			}
		}
		// T-SQL / SQL Data Source @paramName placeholder (excluding @@system variables and identifier/email suffixes)
		if (ch === "@") {
			if (next === "@") {
				i += 2;
				while (i < len && (sql[i] === "@" || /[A-Za-z0-9_]/.test(sql[i]!))) i++;
				continue;
			}
			if (i === 0 || !/[A-Za-z0-9_.$@]/.test(sql[i - 1]!)) {
				const re = /@([A-Za-z_][A-Za-z0-9_]*)/y;
				re.lastIndex = i;
				const match = re.exec(sql);
				if (match) {
					const name = match[1]!;
					const key = name.toLowerCase();
					if (!seen.has(key)) {
						seen.add(key);
						names.push(name);
					}
					i += match[0].length;
					continue;
				}
			}
		}
		i++;
	}
	return names;
}

/**
 * Derives a STARLIMS dotted target name (`Category.Name`) from a workspace-relative path.
 * Example: `src/DueDates/PlanDueDate.ssl` -> `DueDates.PlanDueDate`,
 * `Data Sources/DueDates/Outages.ds` -> `DueDates.Outages`.
 */
export function deriveStarlimsTargetName(relPath: string): string {
	const clean = relPath
		.replace(/\\/g, "/")
		.replace(/^(?:\.\/|\/)+/, "")
		.replace(/^(?:src|tests|Server Scripts|Data Sources)\//i, "")
		.replace(/\.(?:ds\.sql|ssl|srvscr|ds|sql)(?:\.txt)?$/i, "");
	const parts = clean.split("/").filter(Boolean);
	if (parts.length === 0) return "";
	if (parts.length === 1) return parts[0]!;
	return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
}

/** Formats any runtime value concisely for Variables, Watch, Debug Console, and Result Grid cells. */
export function formatDebugValue(value: unknown, maxLen = 240): string {
	if (value === null || value === undefined) return "NIL";
	if (typeof value === "string") {
		const quoted = JSON.stringify(value);
		return quoted.length > maxLen ? `${quoted.slice(0, maxLen - 1)}…"` : quoted;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (value instanceof Uint8Array) {
		const hex = Array.from(value.subarray(0, 64), (b) => b.toString(16).padStart(2, "0")).join("");
		return value.length > 64 ? `0x${hex}… (${value.length} bytes)` : `0x${hex}`;
	}
	try {
		const json = JSON.stringify(value);
		if (json.length <= maxLen) return json;
		return `${json.slice(0, maxLen - 1)}…`;
	} catch {
		return String(value).slice(0, maxLen);
	}
}

/** Formats a tabular cell value for Result Grid, DB Diff, and CSV export without `[object Object]`. */
export function formatDebugCell(value: unknown, maxLen = 500): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (value instanceof Uint8Array) {
		const hex = Array.from(value.subarray(0, 64), (b) => b.toString(16).padStart(2, "0")).join("");
		return value.length > 64 ? `0x${hex}…` : `0x${hex}`;
	}
	try {
		const json = JSON.stringify(value);
		if (json === undefined) return String(value);
		return json.length > maxLen ? `${json.slice(0, maxLen - 1)}…` : json;
	} catch {
		return String(value);
	}
}

/** True when `backendKind` can execute the given target shape without a type-mismatch rejection. */
export function isDebugBackendCompatible(
	backendKind: DebugBackendKind,
	target: { isSqlTarget: boolean; isStandaloneSql: boolean } | null,
): boolean {
	if (!target) return true;
	if (backendKind === "local-sql") return target.isSqlTarget;
	if (backendKind === "starlims-http") return !target.isStandaloneSql;
	return true;
}

/** Pure Auto backend resolver shared by Debug view and backend assurance tests (KNOB-01). */
export function resolveAutoDebugBackend(opts: {
	target: { isSqlTarget: boolean; isStandaloneSql: boolean } | null;
	defaultBackend?: DebugBackendKind;
	serverUrl?: string;
	adapterCommand?: string;
}): DebugBackendKind {
	if (opts.defaultBackend && isDebugBackendCompatible(opts.defaultBackend, opts.target)) {
		return opts.defaultBackend;
	}
	if (opts.target?.isSqlTarget) return "local-sql";
	if (opts.serverUrl?.trim()) return "starlims-http";
	if (opts.adapterCommand?.trim()) return "dap-stdio";
	return opts.target ? "starlims-http" : "local-sql";
}
