// Reactive Solid 2.0 store for the Pluggable Debugger & Data Source Runner (ADR 0055).
// Runtime credentials (bearer/header/basic tokens) live strictly in memory here, bound to
// `(normalizedUrl, authMode)`, and are NEVER written to settings, workspace files, or SQLite.
import { createEffect, createSignal, createStore, snapshot } from "solid-js";
import {
	isDebugBackendCompatible,
	isLoopbackDebugHost,
	resolveAutoDebugBackend,
	validateDebugServerUrl,
	type DebugBackendKind,
	type DebugBreakpoint,
	type DebugDataSourceResult,
	type DebugDbDiff,
	type DebugEvent,
	type DebugHealthResult,
	type DebugLaunchRequest,
	type DebugOutputEntry,
	type DebugParamInput,
	type DebugPersistedState,
	type DebugScope,
	type DebugServerAuthMode,
	type DebugSessionPhase,
	type DebugSessionState,
	type DebugSqlEvent,
	type DebugTargetKind,
	type DebugVariable,
} from "../../shared/debugProtocol";
import { isSqlLanguage } from "../../shared/format";
import { isDataSourceName } from "../../shared/lexicalTokens";
import { byName } from "../../shared/nameOrder";
import { baseName, dirName, isInside, resolvePath } from "../../shared/paths";
import type { Workspace } from "../../shared/protocol";
import { backend, on } from "../backend";
import { ask, choose } from "../dialogs";
import { activePath, canonical, documents, isInsideWorkspace, isUntitled, notify, openFile, pathChanges, save, setState, state, workspaceFolders, workspaceResetEpoch } from "../state";

export type DebugConsoleTab = "console" | "result" | "sql" | "diff";

export type WatchValue = {
	value: string;
	type?: string;
	error?: boolean;
};

export type DebugConsoleEntry = DebugOutputEntry & { id: number };

export type DebugUiState = {
	session: DebugSessionState;
	activeFrameId: number | null;
	scopes: DebugScope[];
	variables: Record<number, DebugVariable[]>;
	expandedRefs: Record<number, boolean>;
	breakpoints: DebugBreakpoint[];
	watches: string[];
	watchResults: Record<string, WatchValue>;
	consoleEntries: DebugConsoleEntry[];
	sqlEvents: DebugSqlEvent[];
	result: DebugDataSourceResult | null;
	dbDiff: DebugDbDiff | null;
	consoleTab: DebugConsoleTab;
	recentParams: Record<string, DebugParamInput[]>;
	/** `null` = auto-discover all workspace SQL fixtures; `[]` = explicitly none; non-empty = explicit selection. */
	selectedFixtures: string[] | null;
	/** Explicit backend override for the current workspace (`null` = auto-detect). */
	backendChoice: DebugBackendKind | null;
	/** User-pinned runnable target path (`null` = follow active editor). */
	pinnedTarget: string | null;
	/** Active selected procedure name for the current script target. */
	selectedProcedure: string;
	/** Canonical file path that `selectedProcedure` belongs to (prevents stale procedure across scripts). */
	selectedProcedurePath: string | null;
	/** Canonical path where user explicitly chose `(Top-level script)` (survives DebugPanel unmount/remount). */
	selectedProcedureTopLevelPath: string | null;
	rollback: boolean;
	traceMode: boolean;
	stopOnEntry: boolean;
	health: DebugHealthResult | null;
	checkingHealth: boolean;
	/** Incremented whenever workspace persisted state finishes hydrating. */
	hydrationVersion: number;
	/** Incremented on every full workspace switch/close/same-Primary reset so panel local edit caches clear cleanly (C3-D5). */
	workspaceResetVersion: number;
};

function idleSession(): DebugSessionState {
	return {
		sessionId: null,
		phase: "idle",
		backend: null,
		targetPath: null,
		targetKind: null,
		frames: [],
	};
}

const MAX_CONSOLE_ENTRIES = 500;
const MAX_SQL_EVENTS = 500;
const RUNNABLE_EXT_RE = /\.(?:ssl|srvscr|ds|sql)(?:\.txt)?$/i;
const CREDENTIAL_ERROR_RE = /\bHTTP (?:401|403)\b|invalid HTTP header characters|disallowed line breaks or null bytes|requires a runtime token/i;

let nextConsoleId = 1;
let nextBpId = 1;
let nextBpReqSeq = 1;
let activeWorkspaceCanon: string | null = null;
let activeWorkspaceRaw: string | null = null;
let activeWorkspaceId: string | null = null;
let hydrateSeq = 0;
let wsEpochCounter = 0;
let hydratingWorkspace = false;
let hydratePendingPersist = false;
let bpEpoch = 0;
let inspectSeq = 0;
let launchSeq = 0;
let healthSeq = 0;
let debugStateSeq = 0;
let revealSeq = 0;
let lastRevealTarget: { path: string; line: number; wsEpoch: number } | null = null;
let bpMutatedDuringHydrate = false;
let bpClearedAllDuringHydrate = false;
const bpRemovedDuringHydrate = new Set<string>();
let watchesMutatedDuringHydrate = false;
const watchesRemovedDuringHydrate = new Set<string>();
let paramsMutatedDuringHydrate = false;
let fixturesMutatedDuringHydrate = false;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let inFlightPersist: Promise<void> = Promise.resolve();
let lastBpSyncPromise: Promise<void> = Promise.resolve();
let debugMarksFlusher: (() => void) | null = null;
const bpFileSeq = new Map<string, number>();
const bpPendingCount = new Map<string, number>();
/** Caches LSP/Monaco-verified language IDs for `.ds` paths so closing a pinned SQL `.ds` tab keeps `"local-sql"` auto-detection. */
const knownDataSourceLang = new Map<string, string>();
/** Caches LSP-detected SQL start line (`doc.sqlBodyLine`) across tab close for pinned SQL `.ds` files. */
const knownDataSourceSqlStartLine = new Map<string, number>();
/** Caches last ready LSP document symbols per workspace path across DebugPanel unmount/remount, tab close, and rename/delete. */
const cachedDebugSymbolsByPath = new Map<string, readonly unknown[]>();

/** Run and Debug, while it is open: waits until it knows which procedure of a script is run. False when that is no longer wanted. */
let procedureKnown: (() => Promise<boolean>) | null = null;
export function registerProcedureKnown(fn: () => Promise<boolean>): () => void {
	procedureKnown = fn;
	return () => {
		if (procedureKnown === fn) procedureKnown = null;
	};
}

export function registerDebugMarksFlusher(fn: () => void) {
	debugMarksFlusher = fn;
}

export function getCachedDebugSymbols<T = unknown>(canonPath: string): T[] | undefined {
	const cached = cachedDebugSymbolsByPath.get(canonPath);
	return cached ? ([...cached] as T[]) : undefined;
}

export function setCachedDebugSymbols(canonPath: string, list: readonly unknown[]) {
	cachedDebugSymbolsByPath.set(canonPath, [...list]);
}

// Track expected session to filter out trailing events from a dying prior session during relaunch.
let awaitingNewSession = false;
let acceptedSessionId: string | null = null;
const [launchPending, setLaunchPending] = createSignal(false);

function createBpId(): string {
	return `bp_${Date.now().toString(36)}_${nextBpId++}`;
}

export function isDebugLaunchPending(): boolean {
	return launchPending();
}

/** Monotonic epoch bumped on every full debug workspace reset/close or rollback (guards async modals & pickers; C3-D2). */
export function debugWorkspaceEpoch(): number {
	return wsEpochCounter;
}

// Runtime-only credential bound to the exact normalized URL + auth mode (never persisted!).
type BoundSecret = { secret: string; normalizedUrl: string; authMode: string };
let boundAuthSecret: BoundSecret | null = null;
let authSecretSeq = 0;
const confirmedNonProdUrls = new Set<string>();
const [secretVersion, setSecretVersion] = createSignal(0);

export const [debug, setDebug] = createStore<DebugUiState>({
	session: idleSession(),
	activeFrameId: null,
	scopes: [],
	variables: {},
	expandedRefs: {},
	breakpoints: [],
	watches: [],
	watchResults: {},
	consoleEntries: [],
	sqlEvents: [],
	result: null,
	dbDiff: null,
	consoleTab: "console",
	recentParams: {},
	selectedFixtures: null,
	backendChoice: null,
	pinnedTarget: null,
	selectedProcedure: "",
	selectedProcedurePath: null,
	selectedProcedureTopLevelPath: null,
	rollback: true,
	traceMode: true,
	stopOnEntry: false,
	health: null,
	checkingHealth: false,
	hydrationVersion: 0,
	workspaceResetVersion: 0,
});

function currentBridgeTarget(): { normalizedUrl: string; authMode: DebugServerAuthMode } | null {
	const rawUrl = snapshot(state).settings.debugServerUrl?.trim() ?? "";
	if (!rawUrl) return null;
	const authMode = snapshot(state).settings.debugServerAuthMode ?? "none";
	try {
		return { normalizedUrl: validateDebugServerUrl(rawUrl), authMode };
	} catch {
		return null;
	}
}

function currentBridgeKey(): { normalizedUrl: string; authMode: string } | null {
	const target = currentBridgeTarget();
	if (!target || target.authMode === "none") return null;
	return target;
}

function getBoundSessionSecret(normalizedUrl: string, authMode: string): string {
	if (!boundAuthSecret) return "";
	if (boundAuthSecret.normalizedUrl !== normalizedUrl || boundAuthSecret.authMode !== authMode) {
		boundAuthSecret = null;
		setSecretVersion((n) => n + 1);
		return "";
	}
	return boundAuthSecret.secret;
}

export function hasSessionAuthSecret(): boolean {
	void secretVersion();
	// Track URL & authMode reactively so JSON/external settings changes immediately update credential badges.
	void state.settings.debugServerUrl;
	void state.settings.debugServerAuthMode;
	const key = currentBridgeKey();
	if (!key || !boundAuthSecret) return false;
	return boundAuthSecret.normalizedUrl === key.normalizedUrl && boundAuthSecret.authMode === key.authMode && Boolean(boundAuthSecret.secret);
}

export function setSessionAuthSecret(secret: string, normalizedUrl?: string, authMode?: string) {
	const clean = secret.trim();
	if (!clean) {
		clearSessionAuthSecret();
		return;
	}
	const key = normalizedUrl && authMode ? { normalizedUrl, authMode } : currentBridgeKey();
	if (!key) {
		boundAuthSecret = null;
	} else {
		boundAuthSecret = { secret: clean, normalizedUrl: key.normalizedUrl, authMode: key.authMode };
	}
	authSecretSeq++;
	setSecretVersion((n) => n + 1);
}

export function clearSessionAuthSecret() {
	boundAuthSecret = null;
	confirmedNonProdUrls.clear();
	authSecretSeq++;
	setSecretVersion((n) => n + 1);
}

/** Clears cached credentials ONLY when they still match the failing `(normalizedUrl, authMode, expectedSecret)` (C3-D1, P2-D1). */
function clearBoundSessionSecretFor(normalizedUrl: string, authMode: string, expectedSecret?: string) {
	if (!boundAuthSecret) return;
	if (
		boundAuthSecret.normalizedUrl === normalizedUrl &&
		boundAuthSecret.authMode === authMode &&
		(expectedSecret === undefined || boundAuthSecret.secret === expectedSecret)
	) {
		boundAuthSecret = null;
		setSecretVersion((n) => n + 1);
	}
}

/** True when a path is a standalone `.sql` or `.sql.txt` file. */
export function isSqlPath(path: string | null): boolean {
	return Boolean(path && /\.sql(?:\.txt)?$/i.test(path));
}

/** True when a path points to a debuggable / runnable SSL, Data Source, or SQL file inside the workspace. */
export function isRunnablePath(path: string | null): boolean {
	if (!path || isUntitled(path)) return false;
	return RUNNABLE_EXT_RE.test(path);
}

/** True when an open file can hold Monaco gutter breakpoints (SSL or SQL / SQL-mode `.ds`). */
export function isDebuggableFile(path: string | null): boolean {
	if (!path || isUntitled(path)) return false;
	const canon = canonical(path);
	const doc = documents.get(canon);
	if (doc) {
		if (doc.binary) return false;
		const lang = doc.model.getLanguageId();
		return lang === "ssl" || isSqlLanguage(lang);
	}
	return RUNNABLE_EXT_RE.test(path);
}

/** Non-reactive check used by global keydown handler (ADR 0034). */
export function isDebugSessionActive(): boolean {
	const phase = snapshot(debug).session.phase;
	return phase === "launching" || phase === "running" || phase === "paused" || phase === "replaying";
}

/** Non-reactive check for whether stepping keys (`F5`/`F10`/`F11`/`Shift+F11`) apply right now. */
export function isDebugSteppingActive(): boolean {
	const phase = snapshot(debug).session.phase;
	return phase === "paused" || phase === "replaying";
}

/** Reactive check for UI components. */
export function isDebugActiveReactive(): boolean {
	const phase = debug.session.phase;
	return phase === "launching" || phase === "running" || phase === "paused" || phase === "replaying";
}

/** The failed run whose end somebody has seen. */
const [seenRun, setSeenRun] = createSignal<string | null>(null);
/** The failed run nobody has seen the end of yet. */
const unseenRun = () => (debug.session.phase === "failed" && debug.session.sessionId !== seenRun() ? debug.session.sessionId : null);

/**
 * What the status bar says of a run: its state all the time it is under way or stopped at a breakpoint, and that it
 * failed until somebody has seen it. The panel and the console keep what was said.
 */
export const debugToShow = (): DebugSessionPhase | null => (isDebugActiveReactive() || unseenRun() ? debug.session.phase : null);

/**
 * The end of a failed run is seen when somebody goes on working: with the first key or click after it. One within
 * `after` milliseconds was on its way already. The status bar calls this once.
 */
export function watchForSeenRuns(after = 1500) {
	createEffect(unseenRun, (run) => {
		if (!run) return;
		const since = performance.now();
		// Not before the click is through: it can be on the entry that goes away.
		const goesOn = () => void (performance.now() - since >= after && setTimeout(() => setSeenRun(run)));
		window.addEventListener("keydown", goesOn, true);
		window.addEventListener("click", goesOn, true);
		return () => {
			window.removeEventListener("keydown", goesOn, true);
			window.removeEventListener("click", goesOn, true);
		};
	});
}

/** True when `path` is a `.sql` file or an LSP/Monaco-identified SQL-mode `.ds` Data Source (cached across tab close). */
export function isSqlDataSourcePath(path: string | null): boolean {
	// Track kindVersion reactively so async SQL-vs-SSL `.ds` detection updates callers immediately!
	void state.kindVersion;
	if (!path) return false;
	if (isSqlPath(path)) return true;
	if (!isDataSourceName(path)) return false;
	const canon = canonical(path);
	const doc = documents.get(canon);
	if (doc && !doc.binary && !doc.model.isDisposed()) {
		const lang = doc.model.getLanguageId();
		knownDataSourceLang.set(canon, lang);
		if (typeof doc.sqlBodyLine === "number") knownDataSourceSqlStartLine.set(canon, doc.sqlBodyLine);
		else if (doc.sqlBodyChecked) knownDataSourceSqlStartLine.delete(canon);
		return isSqlLanguage(lang);
	}
	const cached = knownDataSourceLang.get(canon);
	return cached ? isSqlLanguage(cached) : false;
}

/** Returns the last known 0-based SQL body start line for a `.ds` file (surviving tab close for pinned files). */
export function cachedDataSourceSqlStartLine(path: string | null): number | undefined {
	if (!path || !isDataSourceName(path)) return undefined;
	const canon = canonical(path);
	const doc = documents.get(canon);
	if (doc && !doc.binary && !doc.model.isDisposed()) {
		if (typeof doc.sqlBodyLine === "number") {
			knownDataSourceSqlStartLine.set(canon, doc.sqlBodyLine);
			return doc.sqlBodyLine;
		}
		if (doc.sqlBodyChecked) return undefined;
	}
	return knownDataSourceSqlStartLine.get(canon);
}

/** True when `backendKind` can execute `targetPath` without immediate type mismatch rejection. */
export function isBackendCompatibleWithTarget(backendKind: DebugBackendKind, targetPath?: string | null): boolean {
	if (!targetPath) return true;
	return isDebugBackendCompatible(backendKind, {
		isSqlTarget: isSqlDataSourcePath(targetPath),
		isStandaloneSql: isSqlPath(targetPath) && !isDataSourceName(targetPath),
	});
}

/** Auto-detected backend for `targetPath` (ignoring any manual `debug.backendChoice` override). */
export function autoDebugBackend(targetPath?: string | null): DebugBackendKind {
	// Track kindVersion reactively so async SQL-vs-SSL `.ds` detection updates the chosen backend!
	void state.kindVersion;
	return resolveAutoDebugBackend({
		target: targetPath
			? {
					isSqlTarget: isSqlDataSourcePath(targetPath),
					isStandaloneSql: isSqlPath(targetPath) && !isDataSourceName(targetPath),
				}
			: null,
		defaultBackend: state.settings.debugDefaultBackend,
		serverUrl: state.settings.debugServerUrl,
		adapterCommand: state.settings.debugAdapterCommand,
	});
}

/** Chooses the active backend based on user selection, settings, and target file type. */
export function effectiveDebugBackend(targetPath?: string | null): DebugBackendKind {
	return debug.backendChoice ?? autoDebugBackend(targetPath);
}

/** Reactive active paused/replaying execution location for editor highlighting. */
export function activeExecutionFrame() {
	const sess = debug.session;
	if (sess.phase !== "paused" && sess.phase !== "replaying") return null;
	if (!sess.frames.length) return null;
	const chosen = debug.activeFrameId !== null ? sess.frames.find((f) => f.id === debug.activeFrameId) : null;
	return chosen ?? sess.frames[0] ?? null;
}

function appendConsoleEntry(entry: DebugOutputEntry) {
	setDebug((s) => {
		const next = [...s.consoleEntries, { ...entry, id: nextConsoleId++ }];
		s.consoleEntries = next.length > MAX_CONSOLE_ENTRIES ? next.slice(next.length - MAX_CONSOLE_ENTRIES) : next;
	});
}

function persistWorkspaceDebugState(sync = false): Promise<void> {
	clearTimeout(persistTimer);
	persistTimer = undefined;
	const expectedId = activeWorkspaceId ?? activeWorkspaceRaw;
	if (!expectedId) return inFlightPersist;
	// Never overwrite persisted SQLite slices while workspace hydration is still in flight; flush right after merge.
	if (hydratingWorkspace) {
		hydratePendingPersist = true;
		return inFlightPersist;
	}
	const cur = snapshot(debug);
	const payload: DebugPersistedState = {
		breakpoints: cur.breakpoints.map(({ verified: _v, message: _m, ...bp }) => ({ ...bp })),
		watches: [...cur.watches],
		recentParams: structuredClone(cur.recentParams),
		selectedFixtures: cur.selectedFixtures === null ? null : [...cur.selectedFixtures],
	};
	if (typeof backend.debugPersistedSave === "function") {
		if (sync) {
			// Synchronous dispatch for `beforeunload` so the RPC frame goes out before browser teardown.
			const p = Promise.resolve(backend.debugPersistedSave(payload, expectedId))
				.then(() => undefined)
				.catch(() => undefined);
			inFlightPersist = p;
			return p;
		}
		const p = inFlightPersist
			.then(() => Promise.resolve(backend.debugPersistedSave(payload, expectedId)))
			.then(() => undefined)
			.catch(() => undefined);
		inFlightPersist = p;
		return p;
	}
	return inFlightPersist;
}

function schedulePersistWorkspaceDebugState() {
	if (hydratingWorkspace) {
		hydratePendingPersist = true;
		return;
	}
	clearTimeout(persistTimer);
	persistTimer = setTimeout(() => {
		void persistWorkspaceDebugState();
	}, 250);
}

/** Flushes any pending debounced OR already-in-flight debug persistence before folder switch or page unload. */
export function flushDebugPersistedState(sync = false): Promise<void> {
	if (persistTimer && !hydratingWorkspace) return persistWorkspaceDebugState(sync);
	return inFlightPersist;
}

/** The schema folders of all open folders, where the files lie that a local run takes its tables from (C2-D4 / C2-D1). */
export function workspaceFixtureDirs(ws: Workspace | null | undefined, schemaDir = "schema"): string[] {
	if (!ws) return [];
	const folders = workspaceFolders(ws);
	const primaryKey = canonical(ws.root);
	const dirs: string[] = [];
	const seen = new Set<string>();
	for (const f of folders) {
		const isPrimary = Boolean(f.primary) || canonical(f.path) === primaryKey;
		const schemaDirs = isPrimary || schemaDir === "schema" ? [schemaDir] : [schemaDir, "schema"];
		for (const sd of schemaDirs) {
			const full = resolvePath(f.path, sd);
			const key = canonical(full);
			if (!seen.has(key)) {
				seen.add(key);
				dirs.push(full);
			}
		}
	}
	return dirs;
}

/** By name, the files that make tables before those that fill them. A run goes by what is in them. */
const byFixtureName = (a: string, b: string) => {
	const fills = (path: string) => Number(/seed|fixture|data/i.test(baseName(path)));
	return fills(a) - fills(b) || baseName(a).localeCompare(baseName(b)) || a.localeCompare(b);
};

/** The most files listed: as many as a run looks at. */
const MAX_FIXTURES = 2000;

/** The `.sql` files a local run takes its tables from: those of every open folder's schema folder, and of the folders in it. */
export async function discoverLiveWorkspaceFixtures(ws: Workspace | null | undefined, schemaDir = "schema"): Promise<string[]> {
	const found = new Map<string, string>();
	const walked = new Set<string>();
	let dirs = workspaceFixtureDirs(ws, schemaDir);
	// Not deeper than anybody keeps files: a link to a folder above it would lead round for ever.
	for (let depth = 0; depth < 12 && dirs.length && found.size < MAX_FIXTURES; depth++) {
		for (const dir of dirs) walked.add(canonical(dir));
		const entries = (await Promise.all(dirs.map((dir) => backend.list(dir).catch(() => [])))).flat();
		for (const e of entries) if (e.kind === "file" && /\.sql$/i.test(e.name) && !found.has(canonical(e.path))) found.set(canonical(e.path), e.path);
		dirs = entries.filter((e) => e.kind === "dir" && !e.name.startsWith(".") && e.name !== "node_modules" && !walked.has(canonical(e.path))).map((e) => e.path);
	}
	return [...found.values()].sort(byFixtureName);
}

/**
 * The files of these that a run may be given: a local run all of them, a debug adapter those that lie in a folder
 * `database`, as its protocol promises (ADR 0113). The panel lists these, and no others are sent.
 */
export const fixturesFor = (backend: DebugBackendKind, files: readonly string[]): string[] =>
	backend === "dap-stdio" ? files.filter((file) => baseName(dirName(file)).toLowerCase() === "database") : [...files];

/** Filters an explicit fixture selection against live `.sql` files across all open roots, ordered DDL-before-seed. */
export async function resolveLiveWorkspaceFixtures(selectedFixtures: readonly string[]): Promise<string[]> {
	if (selectedFixtures.length === 0) return [];
	const ws = snapshot(state).workspace;
	const schemaDir = snapshot(state).project?.schema || "schema";
	if (!ws) return [];
	try {
		const live = await discoverLiveWorkspaceFixtures(ws, schemaDir);
		const liveCanon = new Set(live.map((p) => canonical(p)));
		const seen = new Set<string>();
		return selectedFixtures
			.filter((f) => {
				const k = canonical(f);
				if (!liveCanon.has(k) || seen.has(k)) return false;
				seen.add(k);
				return true;
			})
			.sort(byFixtureName);
	} catch {
		return [];
	}
}

async function sendBreakpointsForPath(path: string, list: DebugBreakpoint[]): Promise<void> {
	if (typeof backend.debugSetBreakpoints !== "function") return;
	const myBpEpoch = bpEpoch;
	const canonPath = canonical(path);
	const seq = nextBpReqSeq++;
	bpFileSeq.set(canonPath, seq);
	bpPendingCount.set(canonPath, (bpPendingCount.get(canonPath) ?? 0) + 1);
	const reqPromise = Promise.resolve(backend.debugSetBreakpoints(path, list));
	const settled = reqPromise.then(
		() => undefined,
		() => undefined,
	);
	lastBpSyncPromise = Promise.all([lastBpSyncPromise, settled]).then(() => undefined);
	try {
		const verified = await reqPromise;
		if (myBpEpoch === bpEpoch && bpFileSeq.get(canonPath) === seq && Array.isArray(verified)) {
			setDebug((s) => {
				const others = s.breakpoints.filter((b) => canonical(b.path) !== canonPath);
				s.breakpoints = [...others, ...verified].sort((a, b) => byName(a.path, b.path) || a.line - b.line);
			});
		}
	} catch (e: any) {
		if (myBpEpoch === bpEpoch && bpFileSeq.get(canonPath) === seq) {
			notify(`Could not update breakpoints: ${String(e?.message ?? e)}`, "error");
		}
	} finally {
		if (myBpEpoch === bpEpoch) {
			const rem = (bpPendingCount.get(canonPath) ?? 1) - 1;
			if (rem <= 0) bpPendingCount.delete(canonPath);
			else bpPendingCount.set(canonPath, rem);
		}
	}
}

function pushBreakpointsToBackend(bps: DebugBreakpoint[]) {
	if (typeof backend.debugSetBreakpoints !== "function") return;
	const byPath = new Map<string, DebugBreakpoint[]>();
	for (const bp of bps) {
		const key = canonical(bp.path);
		const list = byPath.get(key) ?? [];
		list.push(bp);
		byPath.set(key, list);
	}
	for (const list of byPath.values()) {
		if (!list.length) continue;
		void sendBreakpointsForPath(list[0]!.path, list);
	}
}

function startWorkspaceHydration(seq: number, canonRoot: string, rawRoot: string) {
	if (typeof backend.debugPersistedLoad !== "function") {
		hydratingWorkspace = false;
		hydratePendingPersist = false;
		return;
	}
	hydratingWorkspace = true;
	const expectedId = activeWorkspaceId ?? rawRoot;
	void Promise.resolve(backend.debugPersistedLoad(expectedId)).then(
		(persisted) => {
			if (seq !== hydrateSeq || activeWorkspaceCanon !== canonRoot) return;
			hydratingWorkspace = false;
			const shouldPersistMerged =
				hydratePendingPersist ||
				bpMutatedDuringHydrate ||
				watchesMutatedDuringHydrate ||
				paramsMutatedDuringHydrate ||
				fixturesMutatedDuringHydrate;
			hydratePendingPersist = false;
			if (!persisted) {
				bpClearedAllDuringHydrate = false;
				bpRemovedDuringHydrate.clear();
				watchesRemovedDuringHydrate.clear();
				if (shouldPersistMerged) void persistWorkspaceDebugState();
				return;
			}
			const rawBps = Array.isArray(persisted.breakpoints) ? persisted.breakpoints : [];
			const rawWatches = Array.isArray(persisted.watches) ? persisted.watches : [];
			const rawParams = persisted.recentParams && typeof persisted.recentParams === "object" ? persisted.recentParams : {};
			const insideWs = (p: string) => {
				const curWs = snapshot(state).workspace;
				return curWs ? isInsideWorkspace(p, curWs) : isInside(rawRoot, p);
			};
			const safeParams: Record<string, DebugParamInput[]> = {};
			for (const [k, v] of Object.entries(rawParams)) {
				if (!Array.isArray(v)) continue;
				const sep = k.indexOf("::");
				const rawPath = sep >= 0 ? k.slice(0, sep) : k;
				const suffix = sep >= 0 ? k.slice(sep) : "";
				if (rawPath && !insideWs(rawPath)) continue;
				const normKey = rawPath ? `${canonical(rawPath)}${suffix}` : k;
				safeParams[normKey] = v;
			}
			const rawFixtures =
				persisted.selectedFixtures === null || persisted.selectedFixtures === undefined
					? null
					: Array.isArray(persisted.selectedFixtures)
						? persisted.selectedFixtures.filter((f) => insideWs(f))
						: null;
			// Ensure hydrated breakpoints have unique IDs.
			const seenIds = new Set<string>();
			const safeBps = rawBps
				.filter((b) => insideWs(b.path))
				.map((b) => {
					const id = b.id && !seenIds.has(b.id) ? b.id : createBpId();
					seenIds.add(id);
					return id === b.id ? b : { ...b, id };
				});
			setDebug((s) => {
				if (bpMutatedDuringHydrate) {
					// Preserve breakpoints added/removed/cleared while hydration was in flight.
					const merged = [...s.breakpoints];
					if (!bpClearedAllDuringHydrate) {
						const seen = new Set(merged.map((b) => `${canonical(b.path)}\0${b.line}`));
						for (const bp of safeBps) {
							const k = `${canonical(bp.path)}\0${bp.line}`;
							if (!seen.has(k) && !bpRemovedDuringHydrate.has(k)) {
								seen.add(k);
								merged.push(bp);
							}
						}
					}
					s.breakpoints = merged.sort((a, b) => byName(a.path, b.path) || a.line - b.line);
				} else {
					s.breakpoints = safeBps;
				}
				if (watchesMutatedDuringHydrate) {
					const mergedWatches = [...s.watches];
					for (const w of rawWatches) {
						if (!mergedWatches.includes(w) && !watchesRemovedDuringHydrate.has(w)) mergedWatches.push(w);
					}
					s.watches = mergedWatches;
				} else {
					s.watches = rawWatches;
				}
				s.recentParams = paramsMutatedDuringHydrate ? { ...safeParams, ...s.recentParams } : safeParams;
				if (!fixturesMutatedDuringHydrate) {
					s.selectedFixtures = rawFixtures;
				}
				s.hydrationVersion += 1;
			});
			bpClearedAllDuringHydrate = false;
			bpRemovedDuringHydrate.clear();
			watchesRemovedDuringHydrate.clear();
			const hydratedBps = snapshot(debug).breakpoints;
			if (hydratedBps.length > 0 && !isDebugSessionActive()) {
				// Avoid overwriting live DAP adapter-snapped breakpoints when a second/reloaded browser tab hydrates (C3-D7).
				if (typeof backend.debugState === "function") {
					void Promise.resolve(backend.debugState())
						.then((liveState) => {
							if (seq !== hydrateSeq || activeWorkspaceCanon !== canonRoot) return;
							const isLive =
								liveState &&
								(liveState.phase === "launching" ||
									liveState.phase === "running" ||
									liveState.phase === "paused" ||
									liveState.phase === "replaying") &&
								(!liveState.targetPath || insideWs(liveState.targetPath));
							if (!isLive && !isDebugSessionActive()) {
								pushBreakpointsToBackend(snapshot(debug).breakpoints);
							}
						})
						.catch(() => {
							if (seq === hydrateSeq && activeWorkspaceCanon === canonRoot && !isDebugSessionActive()) {
								pushBreakpointsToBackend(snapshot(debug).breakpoints);
							}
						});
				} else {
					pushBreakpointsToBackend(hydratedBps);
				}
			}
			if (shouldPersistMerged) void persistWorkspaceDebugState();
		},
		() => {
			if (seq !== hydrateSeq || activeWorkspaceCanon !== canonRoot) return;
			hydratingWorkspace = false;
			bpClearedAllDuringHydrate = false;
			bpRemovedDuringHydrate.clear();
			watchesRemovedDuringHydrate.clear();
			if (hydratePendingPersist) {
				hydratePendingPersist = false;
				void persistWorkspaceDebugState();
			}
		},
	);
}

export function syncDebugWorkspace(canonRoot: string | null, rawRoot?: string | null, force: boolean | "rollback" = false, workspaceId?: string | null) {
	ensurePathChangeHooks();
	const nextId = workspaceId ?? rawRoot ?? null;
	if (canonRoot === activeWorkspaceCanon && !force) {
		// Keep Primary root and workspace identity synchronized on live Primary switches (same workspace.id).
		if (rawRoot) activeWorkspaceRaw = rawRoot;
		if (nextId) activeWorkspaceId = nextId;
		return;
	}
	if (canonRoot === activeWorkspaceCanon && force === "rollback") {
		// Failed folder-switch rollback: backend DebugManager wiped breakpoints via workspaceChanged();
		// clear active session, prune against current workspace, and re-push valid breakpoints.
		wsEpochCounter++;
		bpEpoch++;
		bpFileSeq.clear();
		bpPendingCount.clear();
		inspectSeq++;
		launchSeq++;
		healthSeq++;
		debugStateSeq++;
		revealSeq++;
		lastRevealTarget = null;
		setLaunchPending(false);
		awaitingNewSession = false;
		acceptedSessionId = null;
		setDebug((s) => {
			s.session = idleSession();
			s.activeFrameId = null;
			s.scopes = [];
			s.variables = {};
			s.expandedRefs = {};
			s.watchResults = {};
			s.checkingHealth = false;
		});
		if (canonRoot && rawRoot) {
			activeWorkspaceRaw = rawRoot;
			activeWorkspaceId = nextId ?? rawRoot;
			pruneDebugStateForWorkspace(snapshot(state).workspace, false);
			if (hydratingWorkspace) {
				const seq = ++hydrateSeq;
				startWorkspaceHydration(seq, canonRoot, rawRoot);
			} else {
				pushBreakpointsToBackend(snapshot(debug).breakpoints);
			}
		}
		return;
	}
	// Workspace switch OR same-key full reset (`force === true`, e.g. untitled [A, B] -> [A] / [A, C] or A -> A):
	// wipe all transient & stale-root debug state and re-hydrate cleanly against the new workspace folders (C3-1).
	activeWorkspaceCanon = canonRoot;
	activeWorkspaceRaw = rawRoot ?? null;
	activeWorkspaceId = nextId;
	wsEpochCounter++;
	const seq = ++hydrateSeq;
	hydratingWorkspace = false;
	hydratePendingPersist = false;
	bpEpoch++;
	inspectSeq++;
	launchSeq++;
	healthSeq++;
	debugStateSeq++;
	revealSeq++;
	lastRevealTarget = null;
	setLaunchPending(false);
	clearTimeout(persistTimer);
	persistTimer = undefined;
	awaitingNewSession = false;
	acceptedSessionId = null;
	bpMutatedDuringHydrate = false;
	bpClearedAllDuringHydrate = false;
	bpRemovedDuringHydrate.clear();
	watchesMutatedDuringHydrate = false;
	watchesRemovedDuringHydrate.clear();
	paramsMutatedDuringHydrate = false;
	fixturesMutatedDuringHydrate = false;
	bpFileSeq.clear();
	bpPendingCount.clear();
	knownDataSourceLang.clear();
	knownDataSourceSqlStartLine.clear();
	cachedDebugSymbolsByPath.clear();
	confirmedNonProdUrls.clear();
	setDebug((s) => {
		s.session = idleSession();
		s.activeFrameId = null;
		s.scopes = [];
		s.variables = {};
		s.expandedRefs = {};
		s.breakpoints = [];
		s.watches = [];
		s.watchResults = {};
		s.consoleEntries = [];
		s.sqlEvents = [];
		s.result = null;
		s.dbDiff = null;
		s.recentParams = {};
		s.selectedFixtures = null;
		s.backendChoice = null;
		s.pinnedTarget = null;
		s.selectedProcedure = "";
		s.selectedProcedurePath = null;
		s.selectedProcedureTopLevelPath = null;
		s.health = null;
		s.checkingHealth = false;
		s.workspaceResetVersion += 1;
	});
	if (!canonRoot || !rawRoot) return;
	startWorkspaceHydration(seq, canonRoot, rawRoot);
}

function pathInActiveWorkspace(path: string, fallbackRoot?: string | null): boolean {
	const ws = snapshot(state).workspace;
	if (ws) return isInsideWorkspace(path, ws);
	return Boolean(fallbackRoot && isInside(fallbackRoot, path));
}

/**
 * Updates the active workspace key/root in-place on live workspace mutations (`saveWorkspaceAs`,
 * untitled Primary switch/removal) WITHOUT wiping live UI breakpoints/watches/params/fixtures,
 * then persists the live state to the new `workspaceId` SQLite store and re-syncs breakpoints.
 */
export async function migrateDebugWorkspaceKey(
	canonRoot: string | null,
	rawRoot?: string | null,
	workspaceId?: string | null,
): Promise<void> {
	const nextId = workspaceId ?? rawRoot ?? null;
	activeWorkspaceCanon = canonRoot;
	activeWorkspaceRaw = rawRoot ?? null;
	activeWorkspaceId = nextId;
	if (!canonRoot || !rawRoot) {
		hydrateSeq++;
		hydratingWorkspace = false;
		hydratePendingPersist = false;
		return;
	}
	if (hydratingWorkspace) {
		// Re-hydrate against the newly migrated workspaceId (already migrated by backend syncLiveMutation)
		// so the invalidated prior load cannot strand `hydratingWorkspace === true` permanently.
		const seq = ++hydrateSeq;
		startWorkspaceHydration(seq, canonRoot, rawRoot);
		return;
	}
	await persistWorkspaceDebugState(false);
	const bps = snapshot(debug).breakpoints;
	if (bps.length) pushBreakpointsToBackend(bps);
}

/** Prunes breakpoints, pinned targets, selected fixtures, active removed-root session, and procedure caches belonging to removed workspace folders. */
export function pruneDebugStateForWorkspace(ws: Workspace | null, persist = true): void {
	if (!ws) return;
	const inWs = (p: string) => isInsideWorkspace(p, ws);
	for (const k of [...knownDataSourceLang.keys()]) {
		if (!inWs(k)) knownDataSourceLang.delete(k);
	}
	for (const k of [...knownDataSourceSqlStartLine.keys()]) {
		if (!inWs(k)) knownDataSourceSqlStartLine.delete(k);
	}
	for (const k of [...cachedDebugSymbolsByPath.keys()]) {
		if (!inWs(k)) cachedDebugSymbolsByPath.delete(k);
	}
	const cur = snapshot(debug);
	let changed = false;
	const sessionOutside = Boolean(cur.session.targetPath && !inWs(cur.session.targetPath));
	if (sessionOutside) {
		changed = true;
		acceptedSessionId = null;
		inspectSeq++;
		revealSeq++;
		lastRevealTarget = null;
	}
	const nextBps = cur.breakpoints.filter((bp) => {
		if (!inWs(bp.path)) {
			changed = true;
			return false;
		}
		return true;
	});
	if (nextBps.length !== cur.breakpoints.length) {
		// Invalidate any in-flight setBreakpoints responses and clear pending counters so surviving files are never silenced.
		bpEpoch++;
		bpFileSeq.clear();
		bpPendingCount.clear();
	}
	let nextFixtures = cur.selectedFixtures;
	if (cur.selectedFixtures !== null) {
		const filtered = cur.selectedFixtures.filter((f) => inWs(f));
		if (filtered.length !== cur.selectedFixtures.length) {
			changed = true;
			nextFixtures = filtered;
		}
	}
	let nextRecentParams = cur.recentParams;
	const recentEntries = Object.entries(cur.recentParams);
	if (recentEntries.length > 0) {
		const keptRecent: Record<string, DebugParamInput[]> = {};
		let recentChanged = false;
		for (const [k, v] of recentEntries) {
			const sep = k.indexOf("::");
			const rawPath = sep >= 0 ? k.slice(0, sep) : k;
			if (rawPath && !inWs(rawPath)) {
				recentChanged = true;
				changed = true;
				continue;
			}
			keptRecent[k] = v;
		}
		if (recentChanged) nextRecentParams = keptRecent;
	}
	let nextPinned = cur.pinnedTarget;
	if (cur.pinnedTarget && !inWs(cur.pinnedTarget)) {
		changed = true;
		nextPinned = null;
	}
	let nextProc = cur.selectedProcedure;
	let nextProcPath = cur.selectedProcedurePath;
	if (cur.selectedProcedurePath && !inWs(cur.selectedProcedurePath)) {
		changed = true;
		nextProc = "";
		nextProcPath = null;
	}
	let nextTopLevel = cur.selectedProcedureTopLevelPath;
	if (cur.selectedProcedureTopLevelPath && !inWs(cur.selectedProcedureTopLevelPath)) {
		changed = true;
		nextTopLevel = null;
	}
	if (!changed) return;
	setDebug((s) => {
		if (sessionOutside) {
			s.session = idleSession();
			s.activeFrameId = null;
			s.scopes = [];
			s.variables = {};
			s.expandedRefs = {};
			s.watchResults = {};
		}
		s.breakpoints = nextBps;
		s.recentParams = nextRecentParams;
		s.selectedFixtures = nextFixtures;
		s.pinnedTarget = nextPinned;
		s.selectedProcedure = nextProc;
		s.selectedProcedurePath = nextProcPath;
		s.selectedProcedureTopLevelPath = nextTopLevel;
	});
	if (persist) void persistWorkspaceDebugState();
}

/** Reconciles local UI session & inspection state to a backend snapshot (or resets to idle if outside workspace/null). */
function reconcileSessionSnapshot(next: DebugSessionState | null | undefined) {
	const inWorkspace = Boolean(next && activeWorkspaceRaw && (!next.targetPath || pathInActiveWorkspace(next.targetPath, activeWorkspaceRaw)));
	if (inWorkspace && next) {
		acceptedSessionId = next.sessionId;
		const clearInspection = next.phase !== "paused" && next.phase !== "replaying";
		if (clearInspection) {
			inspectSeq++;
			revealSeq++;
			lastRevealTarget = null;
		}
		setDebug((s) => {
			s.session = next;
			if (clearInspection) {
				s.activeFrameId = null;
				s.scopes = [];
				s.variables = {};
				s.expandedRefs = {};
			}
		});
		if ((next.phase === "paused" || next.phase === "replaying") && next.frames.length > 0) {
			const top = next.frames[0]!;
			void revealFrameLocation(top.path, top.line);
			void inspectFrame(top.id);
		}
		return;
	}
	acceptedSessionId = null;
	inspectSeq++;
	revealSeq++;
	lastRevealTarget = null;
	setDebug((s) => {
		s.session = idleSession();
		s.activeFrameId = null;
		s.scopes = [];
		s.variables = {};
		s.expandedRefs = {};
		s.watchResults = {};
	});
}

/** Adopts any live backend debug session matching the active workspace on view startup / reload / tab attach. */
export async function hydrateActiveDebugSession(): Promise<void> {
	if (typeof backend.debugState !== "function") return;
	const wsRoot = activeWorkspaceRaw;
	const wsEpoch = hydrateSeq;
	const startStateSeq = debugStateSeq;
	if (!wsRoot) return;
	try {
		const st = await backend.debugState();
		if (!st || wsEpoch !== hydrateSeq || activeWorkspaceRaw !== wsRoot || debugStateSeq !== startStateSeq) return;
		const isLive = st.phase === "launching" || st.phase === "running" || st.phase === "paused" || st.phase === "replaying";
		if (!isLive) return;
		if (st.targetPath && !pathInActiveWorkspace(st.targetPath, wsRoot)) return;
		if (awaitingNewSession || (acceptedSessionId && st.sessionId && acceptedSessionId !== st.sessionId)) return;
		reconcileSessionSnapshot(st);
	} catch {
		// Backend unavailable or disposed.
	}
}

// Lazily register rename/delete hooks after module init to avoid circular-import TDZ with state.ts.
let pathHooksInstalled = false;
function ensurePathChangeHooks() {
	if (pathHooksInstalled) return;
	if (!pathChanges?.renamed || !pathChanges?.gone) return;
	pathHooksInstalled = true;

	pathChanges.renamed.add((rename) => {
		// Lines that moved a moment ago are told by the path the file still has.
		debugMarksFlusher?.();
		for (const [oldCanon, lang] of [...knownDataSourceLang.entries()]) {
			const renamed = rename(oldCanon);
			if (renamed !== oldCanon) {
				knownDataSourceLang.delete(oldCanon);
				knownDataSourceLang.set(canonical(renamed), lang);
			}
		}
		for (const [oldCanon, startLine] of [...knownDataSourceSqlStartLine.entries()]) {
			const renamed = rename(oldCanon);
			if (renamed !== oldCanon) {
				knownDataSourceSqlStartLine.delete(oldCanon);
				knownDataSourceSqlStartLine.set(canonical(renamed), startLine);
			}
		}
		for (const [oldCanon, syms] of [...cachedDebugSymbolsByPath.entries()]) {
			const renamed = rename(oldCanon);
			if (renamed !== oldCanon) {
				cachedDebugSymbolsByPath.delete(oldCanon);
				cachedDebugSymbolsByPath.set(canonical(renamed), syms);
			}
		}
		const cur = snapshot(debug);
		const touchedOld = new Set<string>();
		const touchedNew = new Set<string>();
		let changed = false;

		const nextBps: DebugBreakpoint[] = [];
		const seenBp = new Set<string>();
		for (const bp of cur.breakpoints) {
			const oldCanon = canonical(bp.path);
			const renamed = rename(oldCanon);
			const pathChanged = renamed !== oldCanon;
			if (pathChanged) {
				changed = true;
				touchedOld.add(bp.path);
				touchedNew.add(renamed);
			}
			const targetPath = pathChanged ? renamed : bp.path;
			const k = `${canonical(targetPath)}\0${bp.line}`;
			if (seenBp.has(k)) continue;
			seenBp.add(k);
			nextBps.push(pathChanged ? { ...bp, path: targetPath } : bp);
		}

		const nextRecent: Record<string, DebugParamInput[]> = {};
		for (const [k, v] of Object.entries(cur.recentParams)) {
			const sep = k.indexOf("::");
			const rawPath = sep >= 0 ? k.slice(0, sep) : k;
			const procSuffix = sep >= 0 ? k.slice(sep) : "";
			const renamed = rename(canonical(rawPath));
			const nextKey = `${canonical(renamed)}${procSuffix}`;
			if (nextKey !== k) changed = true;
			nextRecent[nextKey] = v;
		}

		let nextFixtures = cur.selectedFixtures;
		if (cur.selectedFixtures !== null) {
			nextFixtures = cur.selectedFixtures.map((f) => {
				const c = canonical(f);
				const r = rename(c);
				if (r !== c) {
					changed = true;
					return r;
				}
				return f;
			});
		}

		let nextPinned = cur.pinnedTarget;
		if (cur.pinnedTarget) {
			const c = canonical(cur.pinnedTarget);
			const r = rename(c);
			if (r !== c) {
				changed = true;
				nextPinned = isRunnablePath(r) ? r : null;
			}
		}

		let nextSelectedProc = cur.selectedProcedure;
		let nextSelectedProcPath = cur.selectedProcedurePath;
		if (cur.selectedProcedurePath) {
			const c = canonical(cur.selectedProcedurePath);
			const r = rename(c);
			if (r !== c) {
				changed = true;
				if (isRunnablePath(r)) {
					nextSelectedProcPath = canonical(r);
				} else {
					nextSelectedProc = "";
					nextSelectedProcPath = null;
				}
			}
		}

		let nextTopLevelPath = cur.selectedProcedureTopLevelPath;
		if (cur.selectedProcedureTopLevelPath) {
			const c = canonical(cur.selectedProcedureTopLevelPath);
			const r = rename(c);
			if (r !== c) {
				changed = true;
				nextTopLevelPath = isRunnablePath(r) ? canonical(r) : null;
			}
		}

		if (!changed) return;
		setDebug((s) => {
			s.breakpoints = nextBps.sort((a, b) => byName(a.path, b.path) || a.line - b.line);
			s.recentParams = nextRecent;
			s.selectedFixtures = nextFixtures;
			s.pinnedTarget = nextPinned;
			s.selectedProcedure = nextSelectedProc;
			s.selectedProcedurePath = nextSelectedProcPath;
			s.selectedProcedureTopLevelPath = nextTopLevelPath;
		});
		persistWorkspaceDebugState();
		if (typeof backend.debugSetBreakpoints === "function") {
			// Skip clearing oldPath when a case-only rename collides on canonical() (macOS/Windows),
			// serialize clears before sets, guard workspace switches (`bpEpoch`) and concurrent edits
			// on `newPath`, and chain into `lastBpSyncPromise` so launches wait for rename sync (C3-D6, P2-D2).
			const myBpEpoch = bpEpoch;
			const touchedNewCanon = new Set([...touchedNew].map((p) => canonical(p)));
			const oldToClear = [...touchedOld].filter((p) => !touchedNewCanon.has(canonical(p)));
			const newTargets = [...touchedNew].map((newPath) => {
				const canonNew = canonical(newPath);
				return { newPath, canonNew, startSeq: bpFileSeq.get(canonNew) ?? 0 };
			});
			const renameSyncPromise = (async () => {
				for (const oldPath of oldToClear) {
					if (myBpEpoch !== bpEpoch) return;
					await sendBreakpointsForPath(oldPath, []);
				}
				for (const { newPath, canonNew, startSeq } of newTargets) {
					if (myBpEpoch !== bpEpoch) return;
					if ((bpFileSeq.get(canonNew) ?? 0) !== startSeq) continue;
					const liveList = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonNew);
					await sendBreakpointsForPath(newPath, liveList);
				}
			})();
			lastBpSyncPromise = Promise.all([lastBpSyncPromise, renameSyncPromise.catch(() => undefined)]).then(() => undefined);
		}
	});

	pathChanges.gone.add((gone) => {
		for (const k of [...knownDataSourceLang.keys()]) {
			if (gone(k)) knownDataSourceLang.delete(k);
		}
		for (const k of [...knownDataSourceSqlStartLine.keys()]) {
			if (gone(k)) knownDataSourceSqlStartLine.delete(k);
		}
		for (const k of [...cachedDebugSymbolsByPath.keys()]) {
			if (gone(k)) cachedDebugSymbolsByPath.delete(k);
		}
		const cur = snapshot(debug);
		const removedPaths = new Set<string>();
		let changed = false;

		const nextBps = cur.breakpoints.filter((bp) => {
			if (gone(canonical(bp.path))) {
				changed = true;
				removedPaths.add(bp.path);
				return false;
			}
			return true;
		});

		const nextRecent: Record<string, DebugParamInput[]> = {};
		for (const [k, v] of Object.entries(cur.recentParams)) {
			const sep = k.indexOf("::");
			const rawPath = sep >= 0 ? k.slice(0, sep) : k;
			if (gone(canonical(rawPath))) {
				changed = true;
				continue;
			}
			nextRecent[k] = v;
		}

		let nextFixtures = cur.selectedFixtures;
		if (cur.selectedFixtures !== null) {
			const filtered = cur.selectedFixtures.filter((f) => !gone(canonical(f)));
			if (filtered.length !== cur.selectedFixtures.length) {
				changed = true;
				nextFixtures = filtered;
			}
		}

		let nextPinned = cur.pinnedTarget;
		if (cur.pinnedTarget && gone(canonical(cur.pinnedTarget))) {
			changed = true;
			nextPinned = null;
		}

		let nextSelectedProc = cur.selectedProcedure;
		let nextSelectedProcPath = cur.selectedProcedurePath;
		if (cur.selectedProcedurePath && gone(canonical(cur.selectedProcedurePath))) {
			changed = true;
			nextSelectedProc = "";
			nextSelectedProcPath = null;
		}

		let nextTopLevelPath = cur.selectedProcedureTopLevelPath;
		if (cur.selectedProcedureTopLevelPath && gone(canonical(cur.selectedProcedureTopLevelPath))) {
			changed = true;
			nextTopLevelPath = null;
		}

		if (!changed) return;
		setDebug((s) => {
			s.breakpoints = nextBps;
			s.recentParams = nextRecent;
			s.selectedFixtures = nextFixtures;
			s.pinnedTarget = nextPinned;
			s.selectedProcedure = nextSelectedProc;
			s.selectedProcedurePath = nextSelectedProcPath;
			s.selectedProcedureTopLevelPath = nextTopLevelPath;
		});
		persistWorkspaceDebugState();
		if (typeof backend.debugSetBreakpoints === "function") {
			for (const p of removedPaths) {
				void sendBreakpointsForPath(p, []);
			}
		}
	});
}

async function inspectFrame(frameId: number) {
	const seq = ++inspectSeq;
	const sid = snapshot(debug).session.sessionId;
	setDebug((s) => {
		s.activeFrameId = frameId;
		s.scopes = [];
		s.variables = {};
		s.expandedRefs = {};
	});
	try {
		const scopes = await backend.debugScopes(frameId);
		if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
		const vars: Record<number, DebugVariable[]> = {};
		const expanded: Record<number, boolean> = {};
		for (const sc of scopes) {
			if (sc.variablesReference > 0 && !sc.expensive) {
				const list = await backend.debugVariables(sc.variablesReference).catch(() => []);
				if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
				vars[sc.variablesReference] = list;
				expanded[sc.variablesReference] = true;
			}
		}
		if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
		setDebug((s) => {
			s.scopes = scopes;
			s.variables = vars;
			s.expandedRefs = expanded;
		});
		await refreshWatches(frameId, seq);
	} catch {
		// Session may have resumed or stopped.
	}
}

export async function refreshWatches(frameId?: number, expectedSeq?: number) {
	const cur = snapshot(debug);
	const fid = frameId ?? cur.activeFrameId ?? cur.session.frames[0]?.id;
	if (fid === undefined || (cur.session.phase !== "paused" && cur.session.phase !== "replaying")) return;
	const seq = expectedSeq ?? inspectSeq;
	const sid = cur.session.sessionId;
	const watches = [...cur.watches];
	if (!watches.length) return;
	const results: Record<string, WatchValue> = {};
	for (const expr of watches) {
		try {
			const res = await backend.debugEvaluate(expr, fid, "watch");
			if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
			results[expr] = { value: res.result, type: res.type, error: res.type === "error" };
		} catch (e: any) {
			if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
			results[expr] = { value: String(e?.message ?? e), error: true };
		}
	}
	if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
	setDebug((s) => {
		const activeSet = new Set(s.watches);
		const merged: Record<string, WatchValue> = { ...s.watchResults };
		for (const [k, v] of Object.entries(results)) {
			if (activeSet.has(k)) merged[k] = v;
		}
		s.watchResults = merged;
	});
}

async function revealFrameLocation(path?: string, line?: number) {
	if (!path || !line) return;
	const root = snapshot(state).workspace?.root;
	if (!root || !pathInActiveWorkspace(path, root)) return;
	const wsEpoch = hydrateSeq;
	const mySeq = ++revealSeq;
	lastRevealTarget = { path, line, wsEpoch };
	// Preserve keyboard focus in the Run & Debug panel (Trace Replay slider, toolbar, Call Stack).
	await openFile(path, { reveal: { line, column: 1, preserveFocus: true } });
	// If an earlier async file read resolved after a newer frame jump (including same-file jumps),
	// restore the newer frame location while still stepping.
	if (mySeq !== revealSeq && lastRevealTarget && lastRevealTarget.wsEpoch === hydrateSeq && isDebugSteppingActive()) {
		const latest = lastRevealTarget;
		const latestRoot = snapshot(state).workspace?.root;
		if (
			latestRoot &&
			pathInActiveWorkspace(latest.path, latestRoot) &&
			(canonical(activePath() ?? "") !== canonical(latest.path) || canonical(path) !== canonical(latest.path) || line !== latest.line)
		) {
			await openFile(latest.path, { reveal: { line: latest.line, column: 1, preserveFocus: true } });
		}
	}
}

/** The page of the Debug Console that a run begins on: the grid for what can give rows, the console for a script. */
const firstTab = (kind: DebugTargetKind | null): DebugConsoleTab => (kind === "datasource" || kind === "sql" ? "result" : "console");

on("debug", (event: DebugEvent) => {
	switch (event.type) {
		case "state": {
			if (!activeWorkspaceRaw) return;
			const next = event.state;
			if (next.targetPath && !pathInActiveWorkspace(next.targetPath, activeWorkspaceRaw)) return;
			if (awaitingNewSession) {
				if (next.phase === "launching") {
					awaitingNewSession = false;
					acceptedSessionId = next.sessionId;
				} else {
					// Ignore trailing idle/stopped events emitted while stopping the prior session.
					return;
				}
			} else if (acceptedSessionId && next.sessionId && next.sessionId !== acceptedSessionId && next.phase !== "launching") {
				return;
			} else if (next.phase === "launching") {
				acceptedSessionId = next.sessionId;
			} else if (next.phase === "idle") {
				acceptedSessionId = null;
			}
			debugStateSeq++;
			const prev = snapshot(debug).session;
			const isNewSessionLaunch = next.phase === "launching" && Boolean(next.sessionId) && next.sessionId !== prev.sessionId;
			const clearInspection = next.phase !== "paused" && next.phase !== "replaying";
			if (clearInspection) {
				inspectSeq++;
				revealSeq++;
				lastRevealTarget = null;
			}
			setDebug((s) => {
				s.session = next;
				if (isNewSessionLaunch) {
					s.consoleEntries = [];
					s.sqlEvents = [];
					s.result = null;
					s.dbDiff = null;
					s.watchResults = {};
				}
				// What a run gave is in front when it is over: why it failed, or what it changed where it gave no rows. Whoever
				// has gone to another page than the one it began on stays there, but for a failure.
				if (next.phase === "failed" && prev.phase !== "failed") s.consoleTab = "console";
				else if (prev.phase === "running" && (next.phase === "stopped" || next.phase === "replaying") && s.dbDiff?.changed && !s.result?.columns.length && s.consoleTab === firstTab(next.targetKind)) s.consoleTab = "diff";
				if (clearInspection) {
					s.activeFrameId = null;
					s.scopes = [];
					s.variables = {};
					s.expandedRefs = {};
				}
			});
			if ((next.phase === "paused" || next.phase === "replaying") && next.frames.length > 0) {
				const top = next.frames[0]!;
				const changedStop =
					prev.sessionId !== next.sessionId ||
					prev.phase !== next.phase ||
					prev.replayIndex !== next.replayIndex ||
					prev.frames[0]?.id !== top.id ||
					prev.frames[0]?.line !== top.line ||
					prev.frames[0]?.path !== top.path;
				if (changedStop) {
					void revealFrameLocation(top.path, top.line);
					void inspectFrame(top.id);
				}
			}
			break;
		}
		case "output":
			if (!activeWorkspaceRaw || awaitingNewSession) return;
			appendConsoleEntry(event.entry);
			break;
		case "sql":
			if (!activeWorkspaceRaw || awaitingNewSession) return;
			setDebug((s) => {
				const next = [...s.sqlEvents, event.event];
				s.sqlEvents = next.length > MAX_SQL_EVENTS ? next.slice(next.length - MAX_SQL_EVENTS) : next;
			});
			break;
		case "result":
			if (!activeWorkspaceRaw || awaitingNewSession) return;
			setDebug((s) => {
				s.result = event.result;
				if (event.result.columns.length > 0) s.consoleTab = "result";
			});
			break;
		case "dbDiff":
			if (!activeWorkspaceRaw || awaitingNewSession) return;
			setDebug((s) => {
				s.dbDiff = event.diff;
			});
			break;
		case "breakpoints": {
			if (!activeWorkspaceRaw || !pathInActiveWorkspace(event.path, activeWorkspaceRaw)) return;
			const canonPath = canonical(event.path);
			// Ignore pushed backend breakpoint echoes while local mutations for this file are in flight.
			if ((bpPendingCount.get(canonPath) ?? 0) > 0) return;
			setDebug((s) => {
				const others = s.breakpoints.filter((b) => canonical(b.path) !== canonPath);
				s.breakpoints = [...others, ...event.breakpoints].sort((a, b) => byName(a.path, b.path) || a.line - b.line);
			});
			break;
		}
	}
});

async function applyBreakpointsForFile(path: string, nextForFile: DebugBreakpoint[]) {
	const root = snapshot(state).workspace?.root;
	if (!root || !pathInActiveWorkspace(path, root)) return;
	const canonPath = canonical(path);
	bpMutatedDuringHydrate = true;
	setDebug((s) => {
		const others = s.breakpoints.filter((b) => canonical(b.path) !== canonPath);
		s.breakpoints = [...others, ...nextForFile].sort((a, b) => byName(a.path, b.path) || a.line - b.line);
	});
	persistWorkspaceDebugState();
	await sendBreakpointsForPath(path, nextForFile);
}

export async function toggleBreakpoint(path: string, line: number) {
	if (!path || line < 1 || !isDebuggableFile(path)) return;
	const canonPath = canonical(path);
	const current = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
	const exists = current.find((b) => b.line === line);
	if (hydratingWorkspace) {
		const bpKey = `${canonPath}\0${line}`;
		if (exists) bpRemovedDuringHydrate.add(bpKey);
		else bpRemovedDuringHydrate.delete(bpKey);
	}
	const next = exists
		? current.filter((b) => b.line !== line)
		: [...current, { id: createBpId(), path, line, enabled: true }].sort((a, b) => a.line - b.line);
	await applyBreakpointsForFile(path, next);
}

export async function setBreakpointEnabled(bp: DebugBreakpoint, enabled: boolean) {
	const canonPath = canonical(bp.path);
	const current = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
	const next = current.map((b) => (b.id === bp.id ? { ...b, enabled } : b));
	await applyBreakpointsForFile(bp.path, next);
}

export async function editBreakpointDetails(path: string, line: number, kind: "condition" | "logMessage") {
	if (!isDebuggableFile(path)) return;
	const wsEpoch = hydrateSeq;
	const startResetEpoch = workspaceResetEpoch();
	const startDbgEpoch = wsEpochCounter;
	const canonPath = canonical(path);
	const before = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
	const initialBp = before.find((b) => b.line === line);
	const title = kind === "condition" ? `Breakpoint condition on line ${line}` : `Logpoint message on line ${line}`;
	const initial = kind === "condition" ? (initialBp?.condition ?? "") : (initialBp?.logMessage ?? "");
	const answer = await ask(title, initial);
	if (answer === null || wsEpoch !== hydrateSeq || workspaceResetEpoch() !== startResetEpoch || wsEpochCounter !== startDbgEpoch) return;
	const curWs = snapshot(state).workspace;
	if (!curWs || !isInsideWorkspace(path, curWs)) return;
	// Re-snapshot breakpoints after the async prompt so concurrent DAP verifications or line edits aren't overwritten.
	const current = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
	const existing = (initialBp ? current.find((b) => b.id === initialBp.id) : undefined) ?? current.find((b) => b.line === line);
	const trimmed = answer.trim();
	const updated: DebugBreakpoint = existing
		? {
				...existing,
				...(kind === "condition" ? { condition: trimmed || undefined } : { logMessage: trimmed || undefined }),
			}
		: {
				id: createBpId(),
				path,
				line,
				enabled: true,
				...(kind === "condition" ? { condition: trimmed || undefined } : { logMessage: trimmed || undefined }),
			};
	if (hydratingWorkspace) {
		bpRemovedDuringHydrate.delete(`${canonPath}\0${updated.line}`);
	}
	const next = existing
		? current.map((b) => (b.id === existing.id ? updated : b))
		: [...current, updated].sort((a, b) => a.line - b.line);
	await applyBreakpointsForFile(path, next);
}

export async function removeBreakpoint(bp: DebugBreakpoint) {
	const canonPath = canonical(bp.path);
	if (hydratingWorkspace) bpRemovedDuringHydrate.add(`${canonPath}\0${bp.line}`);
	const current = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
	const next = current.filter((b) => b.id !== bp.id);
	await applyBreakpointsForFile(bp.path, next);
}

/**
 * Syncs breakpoint line numbers after Monaco text edits shift or delete lines inside `path`. `back` are those that Undo
 * brought back with their lines.
 */
export async function syncBreakpointLinesForFile(
	path: string,
	lineMapById: ReadonlyMap<string, number>,
	maxLine: number,
	removedIds?: ReadonlySet<string>,
	back: readonly DebugBreakpoint[] = [],
) {
	const canonPath = canonical(path);
	const current = [...snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath), ...back];
	if (!current.length) return;
	let changed = back.length > 0;
	const seenLines = new Set<number>();
	const next: DebugBreakpoint[] = [];
	for (const bp of current) {
		if (removedIds?.has(bp.id)) {
			changed = true;
			continue;
		}
		const tracked = lineMapById.get(bp.id);
		const candidate = tracked !== undefined ? tracked : bp.line;
		if (candidate < 1 || candidate > maxLine) {
			changed = true;
			continue;
		}
		if (seenLines.has(candidate)) {
			changed = true;
			continue;
		}
		seenLines.add(candidate);
		if (candidate !== bp.line) {
			changed = true;
			next.push({ ...bp, line: candidate });
		} else {
			next.push(bp);
		}
	}
	if (!changed) return;
	next.sort((a, b) => a.line - b.line);
	await applyBreakpointsForFile(path, next);
}

export async function clearAllBreakpoints() {
	const cur = snapshot(debug).breakpoints;
	if (!cur.length) return;
	const paths = [...new Set(cur.map((b) => b.path))];
	bpMutatedDuringHydrate = true;
	if (hydratingWorkspace) {
		bpClearedAllDuringHydrate = true;
		bpRemovedDuringHydrate.clear();
	}
	setDebug((s) => {
		s.breakpoints = [];
	});
	persistWorkspaceDebugState();
	await Promise.all(paths.map((p) => sendBreakpointsForPath(p, [])));
}

/** Prompts to clear all breakpoints in the active workspace, aborting if the workspace switches, resets, or closes while open (C3-D2). */
export async function confirmClearAllBreakpoints(): Promise<boolean> {
	const startWs = snapshot(state).workspace;
	if (!startWs) {
		notify("Open a folder first.");
		return false;
	}
	const count = snapshot(debug).breakpoints.length;
	if (!count) {
		notify("No breakpoints set.");
		return false;
	}
	const startResetEpoch = workspaceResetEpoch();
	const startDbgEpoch = wsEpochCounter;
	const startKey = startWs.id ?? startWs.root;
	const CLEAR = "Remove All";
	const label = count === 1 ? "Remove the 1 breakpoint in this workspace?" : `Remove all ${count} breakpoints in this workspace?`;
	if ((await choose(label, [CLEAR], { danger: CLEAR })) !== CLEAR) return false;
	const curWs = snapshot(state).workspace;
	if (!curWs || workspaceResetEpoch() !== startResetEpoch || wsEpochCounter !== startDbgEpoch || (curWs.id ?? curWs.root) !== startKey) {
		return false;
	}
	await clearAllBreakpoints();
	return true;
}

/** Prompts to add a watch expression, aborting if the workspace switches, resets, or closes while open (C3-D2). */
export async function promptAddWatch(): Promise<boolean> {
	const startWs = snapshot(state).workspace;
	if (!startWs) return false;
	const startResetEpoch = workspaceResetEpoch();
	const startDbgEpoch = wsEpochCounter;
	const startKey = startWs.id ?? startWs.root;
	const expr = await ask("Add Watch expression", "");
	if (!expr || !expr.trim()) return false;
	const curWs = snapshot(state).workspace;
	if (!curWs || workspaceResetEpoch() !== startResetEpoch || wsEpochCounter !== startDbgEpoch || (curWs.id ?? curWs.root) !== startKey) {
		return false;
	}
	addWatch(expr);
	return true;
}

export function addWatch(rawExpr: string) {
	const expr = rawExpr.trim();
	if (!expr) return;
	if (snapshot(debug).watches.includes(expr)) return;
	watchesMutatedDuringHydrate = true;
	if (hydratingWorkspace) watchesRemovedDuringHydrate.delete(expr);
	setDebug((s) => {
		s.watches = [...s.watches, expr];
	});
	void persistWorkspaceDebugState();
	void refreshWatches();
}

export function removeWatch(expr: string) {
	watchesMutatedDuringHydrate = true;
	if (hydratingWorkspace) watchesRemovedDuringHydrate.add(expr);
	setDebug((s) => {
		s.watches = s.watches.filter((w) => w !== expr);
		const next = { ...s.watchResults };
		delete next[expr];
		s.watchResults = next;
	});
	void persistWorkspaceDebugState();
}

export function saveRecentParams(targetKey: string, params: DebugParamInput[], immediate = false) {
	if (!targetKey) return;
	paramsMutatedDuringHydrate = true;
	setDebug((s) => {
		// Delete before re-inserting so recently updated targets stay at the tail for LRU retention in DebugStateStore.
		const next = { ...s.recentParams };
		delete next[targetKey];
		next[targetKey] = params.map((p) => ({ ...p }));
		s.recentParams = next;
	});
	if (immediate) void persistWorkspaceDebugState();
	else schedulePersistWorkspaceDebugState();
}

export function setSelectedFixtures(fixtures: string[] | null) {
	fixturesMutatedDuringHydrate = true;
	setDebug((s) => {
		s.selectedFixtures = fixtures === null ? null : [...fixtures];
	});
	void persistWorkspaceDebugState();
}

export function dismissDebugError() {
	const cur = snapshot(debug).session;
	if (cur.phase === "failed") {
		acceptedSessionId = null;
		setDebug((s) => {
			s.session = idleSession();
		});
	}
}

async function ensureBridgeAuthAndConfirmation(
	backendKind: DebugBackendKind,
	isStale: () => boolean,
): Promise<{ ok: boolean; confirmNonProd: boolean; authSecret?: string; bridgeTarget?: { normalizedUrl: string; authMode: DebugServerAuthMode } }> {
	if (backendKind !== "starlims-http") return { ok: true, confirmNonProd: false };
	const rawUrl = snapshot(state).settings.debugServerUrl?.trim() ?? "";
	if (!rawUrl) {
		notify("Running needs a STARLIMS Dev bridge, and none is set.", "error", { label: "Set it", run: () => void import("../commands").then((m) => m.openSettings("debug")) }, () =>
			state.settings.debugServerUrl?.trim() ? null : "Running needs a STARLIMS Dev bridge, and none is set.",
		);
		return { ok: false, confirmNonProd: false };
	}
	let normalizedUrl: string;
	try {
		normalizedUrl = validateDebugServerUrl(rawUrl);
	} catch (e: any) {
		notify(String(e?.message ?? e), "error");
		return { ok: false, confirmNonProd: false };
	}

	const parsed = new URL(normalizedUrl);
	let confirmNonProd = isLoopbackDebugHost(parsed.hostname) || confirmedNonProdUrls.has(normalizedUrl);
	if (!confirmNonProd) {
		const CONFIRM = "Confirm Dev Server";
		const picked = await choose(
			`Connect and execute against remote STARLIMS bridge ${parsed.origin}? Confirm this is a non-production Dev/Test server (never Production).`,
			[CONFIRM],
			{ danger: CONFIRM },
		);
		if (isStale() || picked !== CONFIRM) return { ok: false, confirmNonProd: false };
		// Re-verify debugServerUrl did not change while the confirmation modal was open (C3-D1).
		const afterConfirm = currentBridgeTarget();
		if (!afterConfirm || afterConfirm.normalizedUrl !== normalizedUrl) {
			notify("STARLIMS Dev bridge settings changed while waiting for confirmation. Please retry.", "error");
			return { ok: false, confirmNonProd: false };
		}
		confirmedNonProdUrls.add(normalizedUrl);
		confirmNonProd = true;
	}

	const authMode = snapshot(state).settings.debugServerAuthMode ?? "none";
	let secret = getBoundSessionSecret(normalizedUrl, authMode);
	if (authMode !== "none" && !secret) {
		const prompt =
			authMode === "basic"
				? "STARLIMS Dev bridge credentials (username:password, kept in memory only)"
				: authMode === "header"
					? "STARLIMS Dev bridge X-SSL-Studio-Token (kept in memory only)"
					: "STARLIMS Dev bridge Bearer token (kept in memory only)";
		const entered = await ask(prompt, "", { secret: true });
		if (isStale() || entered === null || !entered.trim()) return { ok: false, confirmNonProd };
		// Re-verify (url, authMode) did not change while the credential modal was open so secrets never leak cross-URL (C3-D1).
		const afterAsk = currentBridgeTarget();
		if (!afterAsk || afterAsk.normalizedUrl !== normalizedUrl || afterAsk.authMode !== authMode) {
			notify("STARLIMS Dev bridge settings changed while entering credentials. Please retry.", "error");
			return { ok: false, confirmNonProd: false };
		}
		secret = entered.trim();
		setSessionAuthSecret(secret, normalizedUrl, authMode);
	}
	return {
		ok: true,
		confirmNonProd,
		authSecret: authMode !== "none" ? secret : undefined,
		bridgeTarget: { normalizedUrl, authMode },
	};
}

export async function testDebugHealth(backendKind: DebugBackendKind): Promise<DebugHealthResult | null> {
	if (snapshot(debug).checkingHealth) return null;
	const myHealthSeq = ++healthSeq;
	const wsEpoch = hydrateSeq;
	let attemptedTarget: { normalizedUrl: string; authMode: DebugServerAuthMode } | null = null;
	let authSecret: string | undefined;
	let secretSeqBeforeHealth = authSecretSeq;
	setDebug((s) => {
		s.checkingHealth = true;
	});
	try {
		if (backendKind === "starlims-http") {
			const rawUrl = snapshot(state).settings.debugServerUrl?.trim() ?? "";
			const authMode = snapshot(state).settings.debugServerAuthMode ?? "none";
			if (rawUrl) {
				let normalizedUrl: string;
				try {
					normalizedUrl = validateDebugServerUrl(rawUrl);
				} catch (e: any) {
					const failed: DebugHealthResult = { ok: false, backend: backendKind, message: String(e?.message ?? e) };
					if (myHealthSeq === healthSeq && wsEpoch === hydrateSeq) {
						setDebug((s) => {
							s.health = failed;
						});
						notify(failed.message!, "error");
					}
					return failed;
				}
				attemptedTarget = { normalizedUrl, authMode };
				if (authMode !== "none") {
					authSecret = getBoundSessionSecret(normalizedUrl, authMode);
					if (!authSecret) {
						const entered = await ask(
							authMode === "basic" ? "STARLIMS bridge username:password (session only)" : "STARLIMS bridge token (session only)",
							"",
							{ secret: true },
						);
						if (myHealthSeq !== healthSeq || wsEpoch !== hydrateSeq) return null;
						if (entered === null || !entered.trim()) return null;
						// Abort without caching or sending if debugServerUrl/authMode changed while prompt was open (C3-D1).
						const afterAsk = currentBridgeTarget();
						if (!afterAsk || afterAsk.normalizedUrl !== normalizedUrl || afterAsk.authMode !== authMode) {
							notify("STARLIMS Dev bridge settings changed while entering credentials. Please retry.", "error");
							return null;
						}
						authSecret = entered.trim();
						setSessionAuthSecret(authSecret, normalizedUrl, authMode);
					}
				}
			}
		}
		secretSeqBeforeHealth = authSecretSeq;
		const res = await backend.debugHealth(backendKind, backendKind === "starlims-http" ? authSecret : undefined);
		if (myHealthSeq !== healthSeq || wsEpoch !== hydrateSeq) return null;
		const secretReplacedWhileInFlight = backendKind === "starlims-http" && authSecretSeq !== secretSeqBeforeHealth;
		if (!res.ok && backendKind === "starlims-http" && res.message && CREDENTIAL_ERROR_RE.test(res.message)) {
			// Clear only credentials still matching the exact failing `(url, authMode, secret)` (C3-D1, P2-D1).
			if (attemptedTarget) clearBoundSessionSecretFor(attemptedTarget.normalizedUrl, attemptedTarget.authMode, authSecret);
		}
		if (secretReplacedWhileInFlight) return null;
		if (backendKind === "starlims-http" && attemptedTarget) {
			const liveTarget = currentBridgeTarget();
			if (!liveTarget || liveTarget.normalizedUrl !== attemptedTarget.normalizedUrl || liveTarget.authMode !== attemptedTarget.authMode) {
				return null;
			}
		}
		setDebug((s) => {
			s.health = res;
		});
		notify(res.message || (res.ok ? "Debug backend is ready." : "Debug backend check failed."), res.ok ? "info" : "error");
		return res;
	} catch (e: any) {
		if (myHealthSeq !== healthSeq || wsEpoch !== hydrateSeq) return null;
		const msg = String(e?.message ?? e);
		const secretReplacedWhileInFlight = backendKind === "starlims-http" && authSecretSeq !== secretSeqBeforeHealth;
		if (backendKind === "starlims-http" && CREDENTIAL_ERROR_RE.test(msg)) {
			if (attemptedTarget) clearBoundSessionSecretFor(attemptedTarget.normalizedUrl, attemptedTarget.authMode, authSecret);
		}
		if (secretReplacedWhileInFlight) return null;
		if (backendKind === "starlims-http" && attemptedTarget) {
			const liveTarget = currentBridgeTarget();
			if (!liveTarget || liveTarget.normalizedUrl !== attemptedTarget.normalizedUrl || liveTarget.authMode !== attemptedTarget.authMode) {
				return null;
			}
		}
		const failed: DebugHealthResult = { ok: false, backend: backendKind, message: msg };
		setDebug((s) => {
			s.health = failed;
		});
		notify(msg, "error");
		return failed;
	} finally {
		if (myHealthSeq === healthSeq) {
			setDebug((s) => {
				s.checkingHealth = false;
			});
		}
	}
}

export async function launchDebug(opts: {
	path: string;
	targetKind: DebugTargetKind;
	backend?: DebugBackendKind;
	procedure?: string;
	source?: string;
	parameters: DebugParamInput[];
	/** `undefined` = auto-discover; `[]` = explicitly none; non-empty = explicit fixtures. */
	fixtures?: string[];
	stopOnEntry?: boolean;
	rollback?: boolean;
	traceMode?: boolean;
}): Promise<boolean> {
	// Prevent double-clicks / duplicate Ctrl+Shift+F5 from queueing duplicate auth modals or colliding launches.
	if (launchPending()) return false;
	const root = snapshot(state).workspace?.root;
	if (!root) {
		notify("Open a folder first.");
		return false;
	}
	if (!pathInActiveWorkspace(opts.path, root)) {
		notify("Target file must be inside the open workspace.", "error");
		return false;
	}
	const myLaunchSeq = ++launchSeq;
	setLaunchPending(true);
	try {
		const chosenBackend = opts.backend ?? effectiveDebugBackend(opts.path);

		// Handle unsaved edits cleanly before launching!
		const canonTarget = canonical(opts.path);
		const openDoc = documents.get(canonTarget);
		const isDirty = Boolean(snapshot(state).dirty[canonTarget]);
		let sourceToSend = opts.source;
		let sqlStartLine: number | null | undefined;
		if (openDoc && !openDoc.binary) {
			if (chosenBackend === "local-sql") {
				sourceToSend = sourceToSend ?? openDoc.model.getValue();
				if (opts.targetKind === "datasource" || isDataSourceName(opts.path)) {
					if (typeof openDoc.sqlBodyLine === "number") {
						sqlStartLine = openDoc.sqlBodyLine;
						knownDataSourceSqlStartLine.set(canonTarget, openDoc.sqlBodyLine);
					} else if (openDoc.sqlBodyChecked && !isSqlLanguage(openDoc.model.getLanguageId())) {
						sqlStartLine = null;
					}
				}
			} else if (chosenBackend === "starlims-http" && isDirty) {
				sourceToSend = sourceToSend ?? openDoc.model.getValue();
			} else if (chosenBackend === "dap-stdio" && isDirty) {
				const saved = await save(canonTarget);
				if (myLaunchSeq !== launchSeq) return false;
				if (!saved) {
					notify("Save your changes before launching the offline DAP adapter.", "error");
					return false;
				}
			}
		} else if (chosenBackend === "local-sql" && (opts.targetKind === "datasource" || isDataSourceName(opts.path))) {
			const cachedLine = knownDataSourceSqlStartLine.get(canonTarget);
			if (typeof cachedLine === "number") sqlStartLine = cachedLine;
		}

		const guard = await ensureBridgeAuthAndConfirmation(chosenBackend, () => myLaunchSeq !== launchSeq);
		if (!guard.ok || myLaunchSeq !== launchSeq) return false;

		// Resolve persisted explicit fixtures only for backends that use local SQLite fixtures (skip for starlims-http),
		// inside the launchPending/launchSeq guard so concurrent Ctrl+Shift+F5, Stop, or folder switches stay serialized.
		const preSnap = snapshot(debug);
		let fixtures: string[] | undefined;
		if (chosenBackend !== "starlims-http") {
			if (opts.fixtures !== undefined) {
				fixtures = [...opts.fixtures];
			} else if (preSnap.selectedFixtures !== null) {
				fixtures = fixturesFor(chosenBackend, await resolveLiveWorkspaceFixtures(preSnap.selectedFixtures));
				if (myLaunchSeq !== launchSeq) return false;
			}
		}

		if (persistTimer) void persistWorkspaceDebugState();
		// Flush any debounced breakpoint line shifts (including shifts caused by formatOnSave during `await save(...)`)
		// and wait for breakpoint RPCs to land on the backend before starting the debug session.
		debugMarksFlusher?.();
		await lastBpSyncPromise;
		if (myLaunchSeq !== launchSeq) return false;

		// Final re-check that bridge (url, authMode) did not change across async fixture/breakpoint awaits (C3-D1).
		if (chosenBackend === "starlims-http" && guard.bridgeTarget) {
			const liveTarget = currentBridgeTarget();
			if (!liveTarget || liveTarget.normalizedUrl !== guard.bridgeTarget.normalizedUrl || liveTarget.authMode !== guard.bridgeTarget.authMode) {
				notify("STARLIMS Dev bridge settings changed before launch. Please retry.", "error");
				return false;
			}
		}

		inspectSeq++;
		debugStateSeq++;
		awaitingNewSession = true;
		acceptedSessionId = null;

		// Clear transient results for the new run and reveal Debug bottom panel cleanly.
		setDebug((s) => {
			s.consoleEntries = [];
			s.sqlEvents = [];
			s.result = null;
			s.dbDiff = null;
			s.watchResults = {};
			s.scopes = [];
			s.variables = {};
			s.expandedRefs = {};
			s.activeFrameId = null;
			s.consoleTab = firstTab(opts.targetKind);
		});
		setState((s) => {
			s.bottomView = "debug";
			s.settings.layout.bottom = true;
		});

		const cur = snapshot(debug);
		const req: DebugLaunchRequest = {
			backend: chosenBackend,
			targetKind: opts.targetKind,
			path: opts.path,
			procedure: opts.procedure || undefined,
			source: sourceToSend,
			...(sqlStartLine !== undefined ? { sqlStartLine } : {}),
			parameters: opts.parameters.map((p) => ({ ...p })),
			fixtures,
			stopOnEntry: opts.stopOnEntry ?? cur.stopOnEntry,
			rollback: opts.rollback ?? cur.rollback,
			traceMode: opts.traceMode ?? cur.traceMode,
			authSecret: chosenBackend === "starlims-http" ? guard.authSecret : undefined,
			confirmNonProduction: guard.confirmNonProd,
		};
		try {
			const finalState = await backend.debugLaunch(req);
			if (
				chosenBackend === "starlims-http" &&
				finalState?.phase === "failed" &&
				finalState.error &&
				CREDENTIAL_ERROR_RE.test(finalState.error) &&
				guard.bridgeTarget
			) {
				clearBoundSessionSecretFor(guard.bridgeTarget.normalizedUrl, guard.bridgeTarget.authMode, guard.authSecret);
			}
			// If another tab or backend stop/launch superseded this request before a `"launching"` event arrived,
			// clear `awaitingNewSession` and reconcile UI session state against the backend's returned snapshot.
			if (myLaunchSeq === launchSeq && awaitingNewSession) {
				awaitingNewSession = false;
				debugStateSeq++;
				reconcileSessionSnapshot(finalState);
			}
			return true;
		} catch (e: any) {
			if (myLaunchSeq !== launchSeq) return false;
			const wasAwaiting = awaitingNewSession;
			awaitingNewSession = false;
			const msg = String(e?.message ?? e);
			if (chosenBackend === "starlims-http" && CREDENTIAL_ERROR_RE.test(msg)) {
				if (guard.bridgeTarget) {
					clearBoundSessionSecretFor(guard.bridgeTarget.normalizedUrl, guard.bridgeTarget.authMode, guard.authSecret);
				}
			}
			notify(msg, "error");
			if (wasAwaiting && typeof backend.debugState === "function") {
				const startStateSeq = debugStateSeq;
				const wsEpoch = hydrateSeq;
				try {
					const st = await backend.debugState();
					if (myLaunchSeq === launchSeq && wsEpoch === hydrateSeq && debugStateSeq === startStateSeq) {
						debugStateSeq++;
						reconcileSessionSnapshot(st);
					}
				} catch {
					if (myLaunchSeq === launchSeq && wsEpoch === hydrateSeq && debugStateSeq === startStateSeq) {
						debugStateSeq++;
						reconcileSessionSnapshot(null);
					}
				}
			}
			return false;
		}
	} finally {
		if (myLaunchSeq === launchSeq) setLaunchPending(false);
	}
}

export async function runActiveFileInDebugger() {
	if (procedureKnown && !(await procedureKnown())) return;
	const target = () => {
		const pinned = snapshot(debug).pinnedTarget;
		return pinned && isInsideWorkspace(pinned) ? pinned : activePath();
	};
	const candidate = target();
	if (!candidate || !isRunnablePath(candidate) || !isDebuggableFile(candidate)) {
		notify("Open an SSL script (.ssl, .srvscr), Data Source (.ds), or SQL file (.sql) first.");
		return;
	}
	const doc = documents.get(canonical(candidate));
	if (doc?.binary) {
		notify("Binary files cannot be run in the debugger.");
		return;
	}
	const lang = doc?.model.getLanguageId() ?? "";
	const isDs = isDataSourceName(candidate);
	const targetKind: DebugTargetKind = isDs ? "datasource" : isSqlLanguage(lang) || isSqlPath(candidate) ? "sql" : "script";
	// With the panel open it has chosen the procedure (`procedureKnown`).
	if (targetKind === "script" && !procedureKnown && (!(await (await import("./procedures")).chooseWithoutPanel(candidate)) || target() !== candidate)) return;
	const cur = snapshot(debug);
	const chosen = effectiveDebugBackend(candidate);
	const canonCandidate = canonical(candidate);
	const proc = targetKind === "script" && cur.selectedProcedurePath === canonCandidate ? cur.selectedProcedure : "";
	const targetKey = `${canonCandidate}::${proc}`;
	const recent = cur.recentParams[targetKey] ?? [];

	await launchDebug({
		path: candidate,
		targetKind,
		backend: chosen,
		procedure: proc || undefined,
		parameters: recent,
	});
}

export async function stopDebug() {
	const myLaunchSeq = ++launchSeq;
	const myStateSeq = ++debugStateSeq;
	const wsEpoch = hydrateSeq;
	setLaunchPending(false);
	inspectSeq++;
	revealSeq++;
	lastRevealTarget = null;
	awaitingNewSession = false;
	acceptedSessionId = null;
	await backend.debugStop().catch(() => {});
	// If backend was already `"idle"` (e.g. stopped by another tab while local tab dropped pushes),
	// `DebugManager.stop()` emits nothing; reset local UI cleanly if no newer state push arrived.
	if (myLaunchSeq === launchSeq && myStateSeq === debugStateSeq && wsEpoch === hydrateSeq && snapshot(debug).session.phase !== "idle") {
		reconcileSessionSnapshot(null);
	}
}
export async function continueDebug() {
	await backend.debugContinue().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function pauseDebug() {
	await backend.debugPause().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function stepOverDebug() {
	await backend.debugStepOver().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function stepIntoDebug() {
	await backend.debugStepInto().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function stepOutDebug() {
	await backend.debugStepOut().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function stepBackDebug() {
	await backend.debugStepBack().catch((e: any) => notify(String(e?.message ?? e), "error"));
}
export async function replayJumpDebug(stepIndex: number) {
	await backend.debugReplayJump(stepIndex).catch((e: any) => notify(String(e?.message ?? e), "error"));
}

export async function selectDebugFrame(frameId: number) {
	const frame = snapshot(debug).session.frames.find((f) => f.id === frameId);
	if (frame) void revealFrameLocation(frame.path, frame.line);
	await inspectFrame(frameId);
}

export async function toggleVariableExpand(variablesReference: number) {
	if (variablesReference <= 0) return;
	const cur = snapshot(debug);
	if (cur.expandedRefs[variablesReference]) {
		setDebug((s) => {
			s.expandedRefs[variablesReference] = false;
		});
		return;
	}
	setDebug((s) => {
		s.expandedRefs[variablesReference] = true;
	});
	if (!cur.variables[variablesReference]) {
		const seq = inspectSeq;
		const sid = cur.session.sessionId;
		try {
			const children = await backend.debugVariables(variablesReference);
			if (seq !== inspectSeq || snapshot(debug).session.sessionId !== sid) return;
			setDebug((s) => {
				s.variables[variablesReference] = children;
			});
		} catch {
			if (seq === inspectSeq && snapshot(debug).session.sessionId === sid) {
				setDebug((s) => {
					s.expandedRefs[variablesReference] = false;
				});
			}
		}
	}
}

export async function evaluateRepl(rawExpr: string) {
	const expr = rawExpr.trim();
	if (!expr) return;
	const wsEpoch = hydrateSeq;
	const cur = snapshot(debug);
	const sid = cur.session.sessionId;
	appendConsoleEntry({ category: "console", text: `> ${expr}`, timestamp: Date.now() });
	try {
		const fid = cur.activeFrameId ?? cur.session.frames[0]?.id;
		const res = await backend.debugEvaluate(expr, fid, "repl");
		if (wsEpoch !== hydrateSeq) return;
		const nowSid = snapshot(debug).session.sessionId;
		if (sid && nowSid !== sid) return;
		appendConsoleEntry({
			category: res.type === "error" ? "stderr" : "stdout",
			text: res.type && res.type !== "error" ? `${res.result}  (${res.type})` : res.result,
			timestamp: Date.now(),
		});
	} catch (e: any) {
		if (wsEpoch !== hydrateSeq) return;
		const nowSid = snapshot(debug).session.sessionId;
		if (sid && nowSid !== sid) return;
		appendConsoleEntry({ category: "stderr", text: String(e?.message ?? e), timestamp: Date.now() });
	}
}

export function clearDebugConsole() {
	setDebug((s) => {
		s.consoleEntries = [];
	});
}
