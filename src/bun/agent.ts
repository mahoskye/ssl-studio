// The opencode adapter (ADR 0004): a private `opencode serve --stdio` the IDE
// starts, or a server it attaches to, driven through its HTTP API and SSE.
// The rest of the IDE sees only `call(method, args)` and "agent" events.
//
// Every session sets its model and starts with deny rules (shell, web,
// outside the workspace, questions). Prompts carry the code; replies come
// back as text the UI turns into reviewed edits (ADR 0002). The service
// password is generated here, held in memory and never logged or stored.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type {
	AgentModel,
	AgentPermissionProfile,
	AgentReply,
	AgentRuntimeAgentInfo,
	AgentRuntimeCommandInfo,
	AgentServerMode,
	AgentStatus,
	OpencodeServiceStatus,
} from "../shared/protocol";
import {
	buildOpencodeConfigOverlay,
	validateAgentServerUrl,
	type OpencodeOverlayInput,
} from "../shared/agentCustomizations";
import { extractReplyParts, type AgentAskInput, type AgentRuntime, type AgentRuntimeConfig, type AgentSkillInfo } from "./agentRuntime";
import { EditorToolServer } from "./editorTools";
import { EDITOR_SERVER, READING_EDITOR_TOOLS, type EditorAnswer } from "../shared/editorTools";
import { opencodeCommand, verbatim } from "./tools";
import { isLocalModelRef, LOCAL_PROVIDERS, parseModelRef } from "../shared/agentModels";
import { createRedactedLineStream } from "../shared/outputChannels";
import { redactSecrets } from "../shared/redact";

/** The tools a turn may use without a question when the user opened the workspace to it: read-only and interactive. */
const READING_TOOLS = ["read", "glob", "grep", "subagent", "skill"];

/**
 * What a session may do starts from nothing: every tool is denied, and a profile allows what it needs by name.
 *
 * It was a list of tools to deny until opencode 2.6.7, which had `automation_create`, `generate_image`,
 * `generate_video` and `opencode_session_create` that no list here knew: tools that act or may bill, open to a turn
 * the app calls sandboxed. With code mode's own search left as well, a model that needed nothing looked for the
 * project in an empty catalogue 53 times and never answered. With everything denied a turn is what its prompt says
 * it is (ADR 0004), and opencode's part of the prompt is 935 tokens instead of 3,320. A skill attached to a prompt
 * still arrives: that is not the `skill` tool.
 */
const NOTHING: OpencodePermissionRule = { action: "*", resource: "*", effect: "deny" };

/**
 * What is denied by name when the user has opened tool servers to the agent. Their tools go by names only opencode
 * knows and are called through code mode, so nothing can be denied wholesale there. A rule for a tool a server does
 * not have denies nothing.
 */
const DENY_BESIDE_SERVERS = [
	"shell", "webfetch", "websearch", "external_directory", "question", "edit", "browser", ...READING_TOOLS,
	"experimental_image_generate", "generate_image", "generate_video", "classify",
	"automation_create", "automation_delete", "automation_list", "automation_pause", "automation_resume", "automation_update",
	"opencode_session_create", "opencode_session_interrupt", "opencode_session_move", "opencode_session_prompt", "opencode_session_rename",
	"opencode_worktree_create", "opencode_worktree_list", "opencode_worktree_remove", "opencode_models",
];
const INTERACTIVE_ASK_ACTIONS = ["edit", "shell", "webfetch", "websearch", "question"] as const;
/** opencode's own tools for files, which the app's take the place of. */
const FILE_TOOLS = new Set<string>(["read", "glob", "grep", "edit"]);
const MAX_SERVICE_STATE_BYTES = 64 * 1024;

export type OpencodePermissionRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

/**
 * Computes the opencode session permission ruleset for the requested execution profile (ADR 0004, ADR 0057). opencode
 * goes by the last rule that matches.
 * - Automation turns and `"sandbox"` (default) have no tools.
 * - `"read-only"` allows workspace read/search/skill/subagent tools and asks on `question`.
 * - `"interactive"` allows the same and requires explicit user approval (`ask`) for `edit`, `shell`, `webfetch`, `websearch`, and `question`.
 * - With tool servers opted into, their tools stay open and everything else the profile does not allow is denied by name.
 * - `editorTools`: the turn works on the text in the editors with the app's own tools (ADR 0076). opencode's own for files
 *   go by what is on disk, and are then left out. A profile that only reads is given no tool that changes anything.
 */
export function buildSessionPermissions(
	profile: AgentPermissionProfile = "sandbox",
	allowMcpTools = false,
	isAutomation = false,
	editorTools = false,
): OpencodePermissionRule[] {
	const rule = (effect: OpencodePermissionRule["effect"]) => (action: string): OpencodePermissionRule => ({ action, resource: "*", effect });
	const rules = allowMcpTools ? [...DENY_BESIDE_SERVERS, `${EDITOR_SERVER}_*`].map(rule("deny")) : [NOTHING];
	// Fail-closed: only explicit "read-only" or "interactive" on non-automation turns unlock extra tools;
	// empty strings, unknown strings, and automation turns ALWAYS stay in the sandbox.
	if (isAutomation) return rules;
	if (editorTools) rules.push(...(profile === "read-only" ? READING_EDITOR_TOOLS.map((name) => `${EDITOR_SERVER}_${name}`) : [`${EDITOR_SERVER}_*`]).map(rule("allow")));
	if (profile !== "read-only" && profile !== "interactive") return rules;
	const beside = <T extends string>(actions: readonly T[]) => actions.filter((action) => !editorTools || !FILE_TOOLS.has(action));
	return [...rules, ...beside(profile === "read-only" ? ["question"] : INTERACTIVE_ASK_ACTIONS).map(rule("ask")), ...beside(READING_TOOLS).map(rule("allow"))];
}

/** Resolves the default opencode local background service state path (`$XDG_STATE_HOME/opencode/service.json`). */
export function defaultOpencodeServiceStatePath(home = homedir()): string {
	const xdgState = process.env.XDG_STATE_HOME?.trim();
	const stateBase = xdgState || join(home, ".local", "state");
	return join(stateBase, "opencode", "service.json");
}

/** Reads local opencode background service coordinates at runtime only (password stays strictly in memory). */
export function readLocalOpencodeServiceFile(statePath = defaultOpencodeServiceStatePath()): {
	url: string;
	password: string;
	version?: string;
	pid?: number;
} | null {
	try {
		if (!existsSync(statePath)) return null;
		const st = statSync(statePath);
		if (!st.isFile() || st.size > MAX_SERVICE_STATE_BYTES) return null;
		const parsed = JSON.parse(readFileSync(statePath, "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const rawUrl = typeof parsed.url === "string" ? parsed.url.trim() : "";
		const password = typeof parsed.password === "string" ? parsed.password : "";
		if (!rawUrl) return null;
		const url = validateAgentServerUrl(rawUrl, true, password ? [password] : undefined);
		const version = typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : undefined;
		const pid = typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : undefined;
		return { url, password, ...(version ? { version } : {}), ...(pid !== undefined ? { pid } : {}) };
	} catch {
		return null;
	}
}
/** Providers that run on the user's own machines. Anything else may bill. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const TURN_TIMEOUT_MS = 15 * 60_000;
const API_TIMEOUT_MS = 60_000;
const PROMPT_TIMEOUT_MS = 5 * 60_000;
const FIRST_URL_TIMEOUT_MS = 30_000;
const SSE_READY_TIMEOUT_MS = 5_000;
const STDERR_TAIL_BYTES = 8 * 1024;
const MAX_SSE_BUFFER_CHARS = 8 * 1024 * 1024;
const MAX_API_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_API_INFO_BYTES = 64 * 1024;
const MAX_API_ERROR_BYTES = 64 * 1024;
const MAX_SEEN_MESSAGES = 10_000;
const SKILLS_WAIT_MS = 5_000;
const SKILLS_STEADY_MS = 2_000;
/**
 * Code-mode helpers that opencode 2.2.5 runs without any permission check, so
 * no rule can deny them (they do not call the permission service, which is
 * also where config policies apply). The adapter interrupts a turn whose code
 * names one, before or while it runs: best effort, not a sandbox.
 */
export const UNGUARDED_TOOLS = ["worktree_create", "session_move"];
const UNGUARDED = new RegExp(`\\b(${UNGUARDED_TOOLS.join("|")})\\b`);

export type AgentOptions = AgentRuntimeConfig;

type Waiter = {
	resolve: (outcome: AgentReply["outcome"]) => void;
	blocked?: string;
	tools: number;
	toolLimit?: number;
	overLimit?: boolean;
	/** Why the turn failed, when opencode says so on the event and not on a message. */
	failure?: string;
	/** The session's messages as they were before the turn's prompt was sent: what is new after them is the turn's. */
	before?: { seen: ReadonlySet<string>; count: number };
	/** Aborts an in-flight POST /prompt immediately on turn timeout or workspace switch. */
	abort?: AbortController;
};

/**
 * Validates an opencode server URL before sending credentials or requests.
 * Rejects userinfo, query strings, and fragments; requires `http:`/`https:` on loopback
 * (`127.0.0.1`, `localhost`, `[::1]`) or `https:` for remote hosts. When `requireLoopback`
 * is true (used for child stdout `firstUrl`), non-loopback hosts are always rejected.
 */
// Canonical opencode server URL validator shared with tools.ts and Settings UI.
export { validateAgentServerUrl };

// Which models are local is the view's to know too: the rule is in src/shared/agentModels.ts.
export { isLocalModelRef, parseModelRef };

/**
 * The reason on a failed turn's event, in words. opencode puts it in different
 * places for different failures (a model that is not there, a provider that
 * does not answer); only short text is taken, never a whole object, which may
 * hold a provider's settings.
 */
export function failureText(data: any, extraSecrets?: readonly string[]): string | undefined {
	for (const value of [data?.error?.message, data?.error?.data?.message, data?.error?.name, data?.error, data?.message, data?.reason]) {
		if (typeof value !== "string" || !value.trim()) continue;
		const text = redactSecrets(value.trim().replace(/:$/, ""), extraSecrets).slice(0, 400);
		const errType = typeof data?.error?.type === "string" ? data.error.type : "";
		const hint = errType && Object.hasOwn(HINTS, errType) ? HINTS[errType] : undefined;
		return hint ? `${text}. ${hint}`.slice(0, 400) : text;
	}
	return undefined;
}

const NO_REASON = "opencode gave no reason. The model may not be installed, or its provider may not be reachable: choose another model.";

/** What to do about a failure opencode names by type, where its own words do not say. */
const HINTS: Record<string, string> = Object.assign(Object.create(null), {
	"provider.no-route": "opencode cannot reach this model's provider: check the provider's entry in opencode's configuration (its package and address), or choose another model.",
});

function basicAuth(password: string): string {
	return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`;
}

async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return;
	await new Promise<void>((resolve) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		timer.unref?.();
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function readBoundedResponseText(
	response: Response,
	maxBytes: number,
	truncateOnLimit: boolean,
	label: string,
): Promise<string> {
	const rawLen = response.headers.get("content-length");
	if (!truncateOnLimit && rawLen) {
		const declared = Number(rawLen);
		if (Number.isFinite(declared) && declared > maxBytes) {
			void response.body?.cancel().catch(() => {});
			throw new Error(`${label} response exceeded ${Math.round(maxBytes / 1024)} KiB limit.`);
		}
	}
	if (!response.body) return "";
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let total = 0;
	let out = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			if (total + value.byteLength > maxBytes) {
				if (truncateOnLimit) {
					const remaining = maxBytes - total;
					if (remaining > 0) out += decoder.decode(value.subarray(0, remaining), { stream: true });
					void reader.cancel().catch(() => {});
					break;
				}
				void reader.cancel().catch(() => {});
				throw new Error(`${label} response exceeded ${Math.round(maxBytes / 1024)} KiB limit.`);
			}
			total += value.byteLength;
			out += decoder.decode(value, { stream: true });
		}
		out += decoder.decode();
		return out;
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// Already released or cancelled.
		}
	}
}

function isProcAlive(proc: Subprocess<"pipe", "pipe", "pipe"> | undefined): boolean {
	return Boolean(proc && proc.exitCode === null && proc.signalCode === null && !proc.killed);
}

function isWindowsCmdShim(command: readonly string[]): boolean {
	return process.platform === "win32" && Boolean(command[0] && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(command[0]));
}

/** Safely closes a subprocess stdin pipe, absorbing both sync throws and async EPIPE/BrokenPipe rejections (C2-06). */
export function closeStdinQuietly(stdin: { end(): unknown } | undefined) {
	if (!stdin) return;
	try {
		const res = stdin.end();
		if (res && typeof (res as PromiseLike<unknown>).then === "function") {
			void Promise.resolve(res).catch(() => {});
		}
	} catch {
		// Already closed.
	}
}

function killProcessTree(proc: Subprocess<"pipe", "pipe", "pipe"> | undefined, command: readonly string[], force = false) {
	if (!proc) return;
	closeStdinQuietly(proc.stdin);
	if (!isProcAlive(proc)) return;
	// On Windows, `proc.kill()` immediately TerminateProcesses `cmd.exe` without touching its grandchild server;
	// invoke `taskkill /T /F` directly on cmd shims so the entire process tree is terminated cleanly.
	if (isWindowsCmdShim(command) && proc.pid) {
		try {
			Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdout: "ignore", stderr: "ignore" });
			return;
		} catch {
			// Fall through to direct kill.
		}
	}
	try {
		proc.kill(force && process.platform !== "win32" ? "SIGKILL" : undefined);
	} catch {
		// Already exited.
	}
}

function killQuietly(proc: Subprocess<"pipe", "pipe", "pipe"> | undefined, command: readonly string[] = []) {
	killProcessTree(proc, command, false);
}

/** Continuously drains child stderr into a bounded PEM-suppressed, redacted tail buffer and optional Output callback so the pipe never fills and deadlocks opencode. */
export function drainStderr(
	proc: Pick<Subprocess<"pipe", "pipe", "pipe">, "stderr">,
	onLine?: (line: string) => void,
	getSecrets?: () => readonly string[],
): { tail: () => string; done: Promise<void> } {
	const decoder = new TextDecoder();
	const stream = createRedactedLineStream({
		onLine,
		getSecrets,
		maxTailChars: STDERR_TAIL_BYTES,
	});
	const done = (async () => {
		try {
			for await (const chunk of proc.stderr) {
				stream.push(decoder.decode(chunk, { stream: true }));
			}
			const tail = decoder.decode();
			if (tail) stream.push(tail);
			stream.flush();
		} catch {
			// Stream closed or process killed.
		}
	})();
	return { tail: () => stream.tail(), done };
}

/**
 * Extracts newly added messages from a post-turn `/message?limit=...&order=desc` response in chronological order,
 * avoiding the 200-message cliff on long sessions while remaining compatible with servers that omit message IDs.
 */
export function extractNewMessages(
	afterMessages: any[],
	seenIds: ReadonlySet<string>,
	beforeCount: number,
	requestedOrder: "desc" | "asc" = "desc",
): any[] {
	if (!afterMessages.length) return [];
	const detectDesc = (list: any[]): boolean => {
		const t0 = Number(list[0]?.created ?? list[0]?.createdAt ?? list[0]?.time);
		const tLast = Number(list.at(-1)?.created ?? list.at(-1)?.createdAt ?? list.at(-1)?.time);
		if (Number.isFinite(t0) && Number.isFinite(tLast) && t0 !== tLast) return t0 > tLast;
		if (list[0]?.type === "idle" && list.at(-1)?.type !== "idle") return true;
		if (list.at(-1)?.type === "idle" && list[0]?.type !== "idle") return false;
		if (list[0]?.type === "assistant" && list.at(-1)?.type === "user") return true;
		if (list[0]?.type === "user" && list.at(-1)?.type === "assistant") return false;
		return requestedOrder === "desc";
	};
	const delta = Math.max(0, afterMessages.length - beforeCount);
	const hasIds = afterMessages.some((m) => typeof m?.id === "string" && m.id.length > 0);
	if (!hasIds) {
		const isDesc = detectDesc(afterMessages);
		if (isDesc) {
			return (beforeCount > 0 && afterMessages.length >= beforeCount ? afterMessages.slice(0, delta) : afterMessages).slice().reverse();
		}
		return afterMessages.length >= beforeCount ? afterMessages.slice(beforeCount) : afterMessages;
	}

	let isDesc: boolean | null = null;
	const firstSeenIdx = afterMessages.findIndex((m) => typeof m?.id === "string" && seenIds.has(m.id));
	let lastSeenIdx = -1;
	for (let i = afterMessages.length - 1; i >= 0; i--) {
		const m = afterMessages[i];
		if (typeof m?.id === "string" && seenIds.has(m.id)) {
			lastSeenIdx = i;
			break;
		}
	}
	const firstUnseenIdx = afterMessages.findIndex((m) => typeof m?.id === "string" && m.id.length > 0 && !seenIds.has(m.id));
	let lastUnseenIdx = -1;
	for (let i = afterMessages.length - 1; i >= 0; i--) {
		const m = afterMessages[i];
		if (typeof m?.id === "string" && m.id.length > 0 && !seenIds.has(m.id)) {
			lastUnseenIdx = i;
			break;
		}
	}
	if (firstSeenIdx >= 0 && firstUnseenIdx >= 0) {
		isDesc = firstUnseenIdx < firstSeenIdx;
	} else if (firstSeenIdx >= 0) {
		const hasBeforeSeen = firstSeenIdx > 0;
		const hasAfterSeen = lastSeenIdx < afterMessages.length - 1;
		if (hasBeforeSeen && !hasAfterSeen) isDesc = true;
		else if (!hasBeforeSeen && hasAfterSeen) isDesc = false;
		else isDesc = detectDesc(afterMessages);
	}
	// Preserve unseen ID'd messages AND ID-less messages (e.g. an ID-less `idle` summary or reply) that strictly
	// belong to this turn: anchored to the OLDEST unseen ID'd message when one exists (surviving limit-cap truncation
	// without leaking prior-turn ID-less summaries on limit widening), falling back to `delta` only when no unseen ID'd message exists.
	const unseen = afterMessages.filter((m, idx) => {
		if (typeof m?.id === "string" && m.id.length > 0) return !seenIds.has(m.id);
		if (firstSeenIdx < 0) return true;
		if (isDesc === true) {
			if (idx >= firstSeenIdx) return false;
			if (lastUnseenIdx >= 0) return idx < lastUnseenIdx;
			return beforeCount <= 0 || idx < delta;
		}
		if (idx <= lastSeenIdx) return false;
		if (firstUnseenIdx >= 0) return idx > firstUnseenIdx;
		return beforeCount <= 0 || idx >= afterMessages.length - delta;
	});
	if (unseen.length <= 1) return unseen;
	if (isDesc === null) isDesc = detectDesc(unseen);
	return isDesc ? [...unseen].reverse() : unseen;
}

export class Agent implements AgentRuntime {
	private proc?: Subprocess<"pipe", "pipe", "pipe">;
	private dyingProcs = new Set<Subprocess<"pipe", "pipe", "pipe">>();
	private base = "";
	private auth = "";
	private serverMode: AgentServerMode = "private";
	private status: AgentStatus = { state: "off" };
	private starting?: Promise<void>;
	private startEpoch = 0;
	private workspaceEpoch = 0;
	private skillsWarm = false;
	private modelsWarm = false;
	private modelsUpdatedTimer?: ReturnType<typeof setTimeout>;
	private sessions = new Set<string>();
	private interactiveSessions = new Set<string>();
	private pendingPermissions = new Map<string, Map<string, string>>();
	private pendingForms = new Map<string, Set<string>>();
	private sessionModels = new Map<string, string>();
	private seenMessages = new Map<string, Set<string>>();
	private activeSessions = new Map<string, symbol>();
	private waiters = new Map<string, Waiter>();
	private events?: AbortController;
	private reqAbort?: AbortController;
	private options: AgentOptions = {};
	private activeSecrets: string[] = [];
	private disposed = false;
	/** The sessions whose turn may use the editor's tools and is out now. */
	private readonly editorSessions = new Set<string>();
	private readonly editor = new EditorToolServer((call) => {
		// The call does not say which session it is of. With one turn out there is only one it can be.
		const [sessionID, another] = this.editorSessions;
		if (sessionID && !another) return this.emit("editor.call", { ...call, sessionID });
		this.editor.answer(call.id, { text: another ? "Two questions are out in two windows, so the app cannot tell which of them this is for. Say so, and that it is to be asked again." : "No question is out.", failed: true });
	});
	/** The opencode and the folder that have been given the editor's tools, and whether it took them. */
	private editorGiven = { to: "", taken: false };

	constructor(
		readonly emit: (type: string, data: unknown) => void,
		readonly root: () => string | null,
		/** For tests: the opencode command. */
		private command = [...opencodeCommand(), "serve", "--stdio", "--port", "0"],
		private onOutput?: (line: string) => void,
	) {}

	private computeOverlay(opts: AgentOptions) {
		const overlay: OpencodeOverlayInput = {
			...(opts.opencodeOverlay ?? {}),
			mcpServers: opts.mcpServers ?? opts.opencodeOverlay?.mcpServers ?? [],
		};
		return buildOpencodeConfigOverlay(opts.serverConfig, overlay);
	}

	private locationQuery(): string {
		const root = this.root();
		return root ? `?location[directory]=${encodeURIComponent(root)}` : "";
	}

	private clearPendingApprovals(sessionID: string, notifyServer = true): void {
		const perms = this.pendingPermissions.get(sessionID);
		this.pendingPermissions.delete(sessionID);
		const forms = this.pendingForms.get(sessionID);
		this.pendingForms.delete(sessionID);
		if (!notifyServer || !this.base) return;
		const encSession = encodeURIComponent(sessionID);
		if (perms) {
			for (const reqID of perms.keys()) {
				void this.api("POST", `/api/session/${encSession}/permission/${encodeURIComponent(reqID)}/reply`, { decision: "reject" }).catch(() => {});
			}
		}
		if (forms) {
			for (const formID of forms) {
				void this.api("DELETE", `/api/session/${encSession}/form/${encodeURIComponent(formID)}`).catch(() => {});
			}
		}
	}

	configure(options: AgentOptions) {
		if (this.disposed) return;
		const prevMerged = this.computeOverlay(this.options);
		const nextMerged = this.computeOverlay(options);
		const transportChanged =
			options.serverUrl !== this.options.serverUrl ||
			Boolean(options.useBackgroundService) !== Boolean(this.options.useBackgroundService);
		const overlayChanged =
			prevMerged.configJson !== nextMerged.configJson ||
			prevMerged.activeToolServers.join("\0") !== nextMerged.activeToolServers.join("\0") ||
			Boolean(this.options.opencodeOverlay?.disableProjectConfig) !== Boolean(options.opencodeOverlay?.disableProjectConfig);
		const usesPrivateEnv = this.serverMode === "private";
		this.options = options;
		if ((transportChanged || (usesPrivateEnv && overlayChanged)) && this.status.state !== "off") {
			this.stop();
		}
	}

	async workspaceChanged(restartPrivateServer = false) {
		if (this.disposed) return;
		this.workspaceEpoch++;
		// Resolve, abort in-flight POST /prompt requests, and clear all pending waiters BEFORE clearing sessions.
		for (const waiter of this.waiters.values()) {
			waiter.abort?.abort();
			waiter.resolve("interrupted");
		}
		this.waiters.clear();
		this.activeSessions.clear();
		this.editorSessions.clear();
		const ids = [...this.sessions];
		this.sessions.clear();
		this.interactiveSessions.clear();
		this.sessionModels.clear();
		this.seenMessages.clear();
		for (const id of ids) {
			this.clearPendingApprovals(id, true);
			void this.api("DELETE", `/api/session/${encodeURIComponent(id)}`).catch(() => {});
		}
		// When switching to a different folder, clear workspace-scoped overlay and stop a private opencode child
		// so the old workspace's cwd and MCP servers never leak into the newly opened workspace.
		if (restartPrivateServer) {
			this.options.mcpServers = undefined;
			this.options.opencodeOverlay = undefined;
			this.skillsWarm = false;
			this.modelsWarm = false;
			if (!this.options.serverUrl && !this.options.useBackgroundService && this.status.state !== "off") {
				this.stop();
			}
		}
	}

	private setStatus(status: AgentStatus) {
		this.status = status;
		if (!this.disposed) this.emit("status", status);
	}

	async call(method: string, args: unknown[]): Promise<unknown> {
		if (this.disposed && method !== "status" && method !== "stop" && method !== "closeSession" && method !== "serviceStatus") {
			throw new Error("agent is disposed");
		}
		switch (method) {
			case "status":
				return this.status;
			case "serviceStatus":
				return this.serviceStatus();
			case "start":
				await this.ensure();
				return this.status;
			case "stop":
				this.stop();
				return this.status;
			case "reload":
				return this.reload();
			case "models":
				return this.models();
			case "agents":
				return this.agents();
			case "commands":
				return this.commands();
			case "mcpStatus":
				return this.mcpStatus();
			case "editorTools":
				return this.giveEditorTools();
			case "editorAnswer": {
				const answer = args[0] as (EditorAnswer & { id?: unknown }) | undefined;
				if (typeof answer?.id === "string" && typeof answer.text === "string") this.editor.answer(answer.id, { text: answer.text, ...(answer.failed ? { failed: true } : {}) });
				return null;
			}
			case "skills": {
				const wanted = Array.isArray(args[0]) ? args[0].filter((x): x is string => typeof x === "string") : [];
				return this.skills(wanted);
			}
			case "ask": {
				const input = args[0] as AskInput | undefined;
				if (!input || typeof input !== "object" || typeof input.text !== "string") {
					throw new Error("invalid agent ask payload");
				}
				return this.ask(input);
			}
			case "interrupt": {
				const sessionID = args[0];
				if (typeof sessionID !== "string" || !this.sessions.has(sessionID)) {
					throw new Error("unknown agent session");
				}
				this.clearPendingApprovals(sessionID, true);
				return this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`);
			}
			case "replyPermission": {
				const payload = args[0] as { sessionID?: string; requestID?: string; decision?: string; message?: string } | undefined;
				const sessionID = typeof payload?.sessionID === "string" ? payload.sessionID : "";
				const requestID = typeof payload?.requestID === "string" ? payload.requestID : "";
				const rawDecision = typeof payload?.decision === "string" ? payload.decision : "";
				if (!sessionID || !this.sessions.has(sessionID) || !this.interactiveSessions.has(sessionID) || !requestID) {
					throw new Error("unknown or non-interactive agent permission request");
				}
				const pending = this.pendingPermissions.get(sessionID);
				if (!pending || !pending.has(requestID)) {
					throw new Error("unknown or already-resolved agent permission request");
				}
				if (rawDecision !== "once" && rawDecision !== "always" && rawDecision !== "reject") {
					throw new Error("invalid permission decision");
				}
				const action = (pending.get(requestID) ?? "").trim().toLowerCase();
				// Never permit "always" for shell commands (ADR 0004 / ADR 0057 / opencode-api.md).
				const decision = action === "shell" && rawDecision === "always" ? "once" : rawDecision;
				pending.delete(requestID);
				const message = typeof payload?.message === "string" && payload.message.trim() ? payload.message.trim().slice(0, 500) : undefined;
				await this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`, {
					decision,
					...(message ? { message } : {}),
				});
				return { ok: true, decision };
			}
			case "replyForm": {
				const payload = args[0] as { sessionID?: string; formID?: string; answer?: Record<string, unknown> } | undefined;
				const sessionID = typeof payload?.sessionID === "string" ? payload.sessionID : "";
				const formID = typeof payload?.formID === "string" ? payload.formID : "";
				if (
					!sessionID ||
					!this.sessions.has(sessionID) ||
					!this.interactiveSessions.has(sessionID) ||
					!formID ||
					!this.pendingForms.get(sessionID)?.has(formID) ||
					!payload?.answer ||
					typeof payload.answer !== "object" ||
					Array.isArray(payload.answer)
				) {
					throw new Error("invalid or non-interactive agent form reply");
				}
				this.pendingForms.get(sessionID)?.delete(formID);
				await this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}/reply`, {
					answer: payload.answer,
				});
				return { ok: true };
			}
			case "cancelForm": {
				const payload = args[0] as { sessionID?: string; formID?: string } | undefined;
				const sessionID = typeof payload?.sessionID === "string" ? payload.sessionID : "";
				const formID = typeof payload?.formID === "string" ? payload.formID : "";
				if (!sessionID || !this.sessions.has(sessionID) || !formID) return false;
				this.pendingForms.get(sessionID)?.delete(formID);
				await this.api("DELETE", `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}`).catch(() => {});
				return true;
			}
			case "closeSession": {
				const sessionID = args[0];
				if (typeof sessionID !== "string" || !this.sessions.has(sessionID)) return false;
				this.closeSession(sessionID);
				return true;
			}
			default:
				throw new Error(`unknown agent call: ${method}`);
		}
	}

	closeSession(sessionID: string): void {
		this.clearPendingApprovals(sessionID, true);
		const waiter = this.waiters.get(sessionID);
		if (waiter) {
			waiter.abort?.abort();
			waiter.resolve("interrupted");
			this.waiters.delete(sessionID);
		}
		this.activeSessions.delete(sessionID);
		this.sessions.delete(sessionID);
		this.interactiveSessions.delete(sessionID);
		this.sessionModels.delete(sessionID);
		this.seenMessages.delete(sessionID);
		if (this.base) {
			void this.api("DELETE", `/api/session/${encodeURIComponent(sessionID)}`).catch(() => {});
		}
	}

	private async ensure() {
		if (this.disposed) throw new Error("agent is disposed");
		if (this.status.state === "ready") return;
		if (this.status.state === "failed" && !this.starting) this.stop();
		const starting = (this.starting ??= this.start().finally(() => {
			if (this.starting === starting) this.starting = undefined;
		}));
		await starting;
		if (this.disposed) throw new Error("agent is disposed");
		const after: AgentStatus = this.status;
		if (after.state !== "ready") {
			throw new Error(after.message || "opencode is not ready.");
		}
	}

	private async start() {
		if (this.disposed) throw new Error("agent is disposed");
		const epoch = ++this.startEpoch;
		const stale = () => this.disposed || epoch !== this.startEpoch;
		const reqAbort = new AbortController();
		this.reqAbort = reqAbort;
		this.setStatus({ state: "starting" });
		let spawned: Subprocess<"pipe", "pipe", "pipe"> | undefined;
		const runSecrets: string[] = [];
		try {
			if (this.options.serverUrl) {
				const serverPassword = process.env.OPENCODE_SERVER_PASSWORD ?? "";
				if (serverPassword) runSecrets.push(serverPassword);
				const validatedUrl = validateAgentServerUrl(this.options.serverUrl, false, runSecrets);
				const host = new URL(validatedUrl).hostname.toLowerCase();
				if (!LOOPBACK_HOSTS.has(host) && !serverPassword.trim()) {
					throw new Error("Remote agent server requires OPENCODE_SERVER_PASSWORD to be set in the environment.");
				}
				this.serverMode = "remote";
				this.base = validatedUrl;
				this.auth = basicAuth(serverPassword);
				this.activeSecrets = [...runSecrets];
			} else if (this.options.useBackgroundService) {
				const svc = readLocalOpencodeServiceFile(this.options.serviceStatePath);
				if (!svc) {
					throw new Error(
						"Local opencode background service is not running (service.json not found or invalid). Run `opencode service start`, or disable 'Attach to local opencode background service' in Settings to use a private server.",
					);
				}
				if (svc.password) runSecrets.push(svc.password);
				this.serverMode = "service";
				this.base = svc.url;
				this.auth = basicAuth(svc.password);
				this.activeSecrets = [...runSecrets];
			} else {
				this.serverMode = "private";
				const password = randomBytes(24).toString("base64url");
				runSecrets.push(password);
				this.activeSecrets = [...runSecrets];
				const env: Record<string, string> = {};
				for (const [k, v] of Object.entries(process.env)) {
					const upper = k.toUpperCase();
					if (
						v !== undefined &&
						upper !== "OPENCODE_SERVER_PASSWORD" &&
						upper !== "OPENCODE_CONFIG_CONTENT" &&
						upper !== "OPENCODE_PASSWORD" &&
						upper !== "OPENCODE_DISABLE_PROJECT_CONFIG"
					) {
						env[k] = v;
					}
				}
				env.OPENCODE_PASSWORD = password;
				const merged = this.computeOverlay(this.options);
				if (merged.configJson) env.OPENCODE_CONFIG_CONTENT = merged.configJson;
				if (this.options.opencodeOverlay?.disableProjectConfig) {
					env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
				}
				// The npm shim under a path with a space is a line written out for cmd.exe: Windows is given it as written.
				const proc = Bun.spawn(this.command, { env, stdin: "pipe", stdout: "pipe", stderr: "pipe", cwd: this.root() ?? undefined, windowsVerbatimArguments: verbatim(this.command) });
				spawned = proc;
				if (stale()) {
					killQuietly(proc, this.command);
					throw new Error("opencode start cancelled.");
				}
				this.proc = proc;
				const stderr = drainStderr(proc, this.onOutput, () => runSecrets);
				const nextBase = await firstUrl(proc, this.options.startupTimeoutMs ?? FIRST_URL_TIMEOUT_MS, reqAbort.signal, stderr, this.command, () => runSecrets);
				if (stale()) {
					killQuietly(proc, this.command);
					throw new Error("opencode start cancelled.");
				}
				this.base = nextBase;
				this.auth = basicAuth(password);
				proc.exited.then(() => {
					if (this.proc === proc && epoch === this.startEpoch) {
						this.proc = undefined;
						this.events?.abort();
						this.events = undefined;
						this.reqAbort?.abort();
						this.reqAbort = undefined;
						for (const waiter of this.waiters.values()) {
							waiter.abort?.abort();
							waiter.failure = "opencode stopped unexpectedly before the turn ended.";
							waiter.resolve("failed");
						}
						this.waiters.clear();
						this.sessions.clear();
						this.interactiveSessions.clear();
						this.pendingPermissions.clear();
						this.pendingForms.clear();
						this.sessionModels.clear();
						this.seenMessages.clear();
						this.setStatus({ state: "failed", message: "opencode stopped." });
					}
				});
			}
			const info = await this.api("GET", "/api/info");
			if (stale()) {
				killQuietly(spawned, this.command);
				throw new Error("opencode start cancelled.");
			}
			const rawVersion = info?.data?.version ?? info?.version;
			const version = typeof rawVersion === "string" && rawVersion.trim() ? rawVersion.trim() : undefined;
			// Await initial SSE headers acceptance (with clean timer cleanup) before reporting ready.
			let sseTimer: ReturnType<typeof setTimeout> | undefined;
			let sseResult: { ok: boolean; nonRetryable?: boolean; error?: string } = { ok: false };
			try {
				sseResult = await Promise.race([
					this.subscribe(0, epoch),
					new Promise<{ ok: boolean }>((resolve) => {
						sseTimer = setTimeout(() => resolve({ ok: false }), SSE_READY_TIMEOUT_MS);
						sseTimer.unref?.();
					}),
				]);
			} finally {
				if (sseTimer !== undefined) clearTimeout(sseTimer);
			}
			if (stale()) {
				killQuietly(spawned, this.command);
				throw new Error("opencode start cancelled.");
			}
			if (!sseResult.ok && sseResult.nonRetryable) {
				throw new Error(sseResult.error || "opencode event stream was rejected.");
			}
			if (this.status.state === "starting") {
				this.setStatus({ state: "ready", version, serverMode: this.serverMode });
			}
		} catch (e: any) {
			const failMessage = redactSecrets(String(e?.message ?? e), runSecrets.length ? runSecrets : this.activeSecrets);
			if (stale()) {
				if (spawned && this.proc !== spawned) killQuietly(spawned, this.command);
				throw new Error(failMessage);
			}
			this.teardown(false);
			this.setStatus({ state: "failed", message: failMessage });
			throw new Error(failMessage);
		}
	}

	private teardown(emitOff: boolean, clearFailed = false) {
		this.takeEditorToolsBack();
		this.startEpoch++;
		this.workspaceEpoch++;
		this.starting = undefined;
		this.skillsWarm = false;
		this.modelsWarm = false;
		if (this.modelsUpdatedTimer !== undefined) {
			clearTimeout(this.modelsUpdatedTimer);
			this.modelsUpdatedTimer = undefined;
		}
		this.base = "";
		this.auth = "";
		this.activeSecrets = [];
		this.events?.abort();
		this.events = undefined;
		this.reqAbort?.abort();
		this.reqAbort = undefined;
		for (const waiter of this.waiters.values()) {
			waiter.abort?.abort();
			waiter.resolve("interrupted");
		}
		this.waiters.clear();
		this.activeSessions.clear();
		this.editorSessions.clear();
		this.sessions.clear();
		this.interactiveSessions.clear();
		this.pendingPermissions.clear();
		this.pendingForms.clear();
		this.sessionModels.clear();
		this.seenMessages.clear();
		if (this.proc) {
			// Closing stdin stops a `serve --stdio` server; escalate cleanly if it ignores stdin close.
			const proc = this.proc;
			this.proc = undefined;
			this.dyingProcs.add(proc);
			closeStdinQuietly(proc.stdin);
			let forceTimer: ReturnType<typeof setTimeout> | undefined;
			const timer = setTimeout(() => {
				killProcessTree(proc, this.command, false);
				forceTimer = setTimeout(() => killProcessTree(proc, this.command, true), 500);
				forceTimer.unref?.();
			}, 3000);
			timer.unref?.();
			void proc.exited.finally(() => {
				clearTimeout(timer);
				if (forceTimer !== undefined) clearTimeout(forceTimer);
				this.dyingProcs.delete(proc);
			});
		}
		if (emitOff && (clearFailed || this.status.state !== "failed")) this.setStatus({ state: "off" });
	}

	stop() {
		this.teardown(true, true);
	}

	dispose() {
		this.disposed = true;
		this.editor.stop();
		const procs: Subprocess<"pipe", "pipe", "pipe">[] = [...this.dyingProcs];
		if (this.proc) {
			procs.push(this.proc);
			this.proc = undefined;
		}
		this.teardown(false);
		this.status = { state: "off" };
		for (const proc of procs) {
			killProcessTree(proc, this.command, true);
			this.dyingProcs.delete(proc);
		}
	}

	private async api(
		method: string,
		path: string,
		body?: unknown,
		timeoutMs = this.options.apiTimeoutMs ?? API_TIMEOUT_MS,
		extraSignal?: AbortSignal,
	): Promise<any> {
		if (this.disposed) throw new Error("agent is disposed");
		if (!this.base) throw new Error("opencode is not running.");
		const controller = new AbortController();
		const parentSignal = this.reqAbort?.signal;
		let timedOut = false;
		const onAbort = () => controller.abort();
		if (parentSignal) {
			if (parentSignal.aborted) controller.abort();
			else parentSignal.addEventListener("abort", onAbort, { once: true });
		}
		if (extraSignal) {
			if (extraSignal.aborted) controller.abort();
			else extraSignal.addEventListener("abort", onAbort, { once: true });
		}
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);
		const cleanPath = path.split("?")[0]!;
		const reqSecrets = [...this.activeSecrets];
		try {
			const response = await fetch(this.base + path, {
				method,
				headers: { Authorization: this.auth, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
				body: body !== undefined ? JSON.stringify(body) : undefined,
				redirect: "error",
				signal: controller.signal,
			});
			const maxBytes = !response.ok
				? MAX_API_ERROR_BYTES
				: cleanPath === "/api/info"
					? MAX_API_INFO_BYTES
					: MAX_API_RESPONSE_BYTES;
			const text = await readBoundedResponseText(response, maxBytes, !response.ok, `opencode ${method} ${cleanPath}`);
			if (!response.ok) {
				const safeBody = redactSecrets(text, reqSecrets).slice(0, 300);
				throw new Error(redactSecrets(`opencode ${method} ${cleanPath}: ${response.status} ${safeBody}`, reqSecrets));
			}
			return text ? JSON.parse(text) : null;
		} catch (e: any) {
			if (timedOut) {
				throw new Error(`opencode ${method} ${cleanPath} timed out after ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}.`);
			}
			throw new Error(redactSecrets(String(e?.message ?? e), reqSecrets));
		} finally {
			clearTimeout(timer);
			if (parentSignal) parentSignal.removeEventListener("abort", onAbort);
			if (extraSignal) extraSignal.removeEventListener("abort", onAbort);
		}
	}

	/**
	 * One SSE connection; events for the IDE's own sessions go to the UI. The
	 * stream does not replay (M0), so a reconnect cannot recover a turn in
	 * flight: those turns fail, and the stream comes back for the next ones.
	 * Resolves once response headers are accepted (or cleanly falls back on error).
	 */
	private subscribe(attempt = 0, epoch = this.startEpoch): Promise<{ ok: boolean; nonRetryable?: boolean; error?: string }> {
		const controller = new AbortController();
		this.events = controller;
		let resolveReady!: (res: { ok: boolean; nonRetryable?: boolean; error?: string }) => void;
		const ready = new Promise<{ ok: boolean; nonRetryable?: boolean; error?: string }>((r) => (resolveReady = r));
		let nonRetryable = false;

		(async () => {
			try {
				const response = await fetch(`${this.base}/api/event`, {
					headers: { Authorization: this.auth },
					redirect: "manual",
					signal: controller.signal,
				});
				if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
					nonRetryable = true;
					void response.body?.cancel().catch(() => {});
					throw new Error(`opencode GET /api/event: redirect ${response.status || 302} refused`);
				}
				if (!response.ok || !response.body) {
					if (response.status === 401 || response.status === 403) nonRetryable = true;
					void response.body?.cancel().catch(() => {});
					throw new Error(`opencode GET /api/event: ${response.status}`);
				}
				resolveReady({ ok: true });
				const connectedAt = Date.now();
				void this.catchUp(epoch);

				const decoder = new TextDecoder();
				let buffer = "";
				const processBlock = (block: string) => {
					const dataLines: string[] = [];
					for (const line of block.split(/\r?\n/)) {
						if (/^data:/.test(line)) {
							// WHATWG SSE strips at most one leading ASCII space after `data:`, preserving tabs.
							dataLines.push(line.replace(/^data: ?/, ""));
						}
					}
					if (!dataLines.length) return;
					const payload = dataLines.join("\n");
					try {
						const parsed = JSON.parse(payload);
						if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
							// Only reset reconnect attempts after a meaningful session event or sustained stream lifetime (not immediate server.connected drop loops).
							if (parsed.type !== "server.connected" || Date.now() - connectedAt >= 2_000) {
								attempt = 0;
							}
							this.dispatch(parsed);
						}
					} catch {
						// Ignore malformed SSE frame or dispatch failure without dropping the stream.
					}
				};
				const drainFrames = (flush = false) => {
					for (;;) {
						const match = /\r?\n\r?\n/.exec(buffer);
						if (!match) break;
						const block = buffer.slice(0, match.index);
						buffer = buffer.slice(match.index + match[0].length);
						processBlock(block);
					}
					if (flush && buffer.trim()) {
						const tail = buffer;
						buffer = "";
						processBlock(tail);
					}
				};

				for await (const chunk of response.body) {
					buffer += decoder.decode(chunk, { stream: true });
					if (buffer.length > MAX_SSE_BUFFER_CHARS) {
						nonRetryable = true;
						throw new Error("opencode event stream buffer exceeded limit.");
					}
					drainFrames(false);
				}
				buffer += decoder.decode();
				drainFrames(true);
			} catch (err: any) {
				// Aborted, HTTP error, redirect, or dropped; resolved cleanly below.
				resolveReady({ ok: false, nonRetryable, error: String(err?.message ?? err) });
			}

			if (!controller.signal.aborted && epoch === this.startEpoch) {
				for (const waiter of this.waiters.values()) {
					waiter.failure = "Lost opencode's event stream before the turn ended.";
					waiter.abort?.abort();
					waiter.resolve("failed");
				}
				this.waiters.clear();
				const alive = Boolean(this.options.serverUrl) || Boolean(this.options.useBackgroundService) || isProcAlive(this.proc);
				if (!nonRetryable && alive && attempt < 3) {
					const delay = this.options.reconnectDelayMs ?? 1000;
					const timer = setTimeout(() => {
						if (this.events === controller && epoch === this.startEpoch) {
							void this.subscribe(attempt + 1, epoch);
						}
					}, delay);
					controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
				} else if (!(nonRetryable && attempt === 0 && this.status.state === "starting")) {
					this.setStatus({ state: "failed", message: "Lost opencode's event stream." });
				}
			}
		})();

		return ready;
	}

	/**
	 * What the turns that are waiting missed while there was no stream. The stream does not replay: a turn that
	 * was asked for while it was down, and ended before it was back, waited for an event that had been sent to
	 * no one, until its own time ran out (fifteen minutes). With the stream up again the server is asked: a
	 * session's messages end with an `idle` message, which has the outcome, once its turn is over. A turn that is
	 * still running has none, and its end comes over the stream.
	 */
	private async catchUp(epoch: number) {
		for (const [sessionID, waiter] of [...this.waiters]) {
			// Nothing was sent for it yet, so nothing can have ended.
			if (!waiter.before) continue;
			try {
				const messages = ((await this.api("GET", `/api/session/${encodeURIComponent(sessionID)}/message?limit=50&order=desc`))?.data ?? []) as any[];
				if (epoch !== this.startEpoch || this.waiters.get(sessionID) !== waiter) continue;
				const idle = extractNewMessages(messages, waiter.before.seen, waiter.before.count)
					.reverse()
					.find((m) => m?.type === "idle");
				const outcome = /^(succeeded|failed|interrupted)$/.exec(String(idle?.outcome))?.[1] as AgentReply["outcome"] | undefined;
				if (!outcome) {
					if (!this.interactiveSessions.has(sessionID)) {
						// Cancel any pending form that arrived while the SSE stream was down so non-interactive turns never hang.
						const forms = ((await this.api("GET", `/api/session/${encodeURIComponent(sessionID)}/form`).catch(() => null))?.data ?? []) as any[];
						if (Array.isArray(forms)) {
							for (const f of forms) {
								if (typeof f?.id === "string" && f.id) {
									void this.api("DELETE", `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(f.id)}`).catch(() => {});
								}
							}
						}
					}
					continue;
				}
				if (outcome === "failed") waiter.failure = failureText(idle, this.activeSecrets);
				waiter.resolve(outcome);
				this.waiters.delete(sessionID);
			} catch {
				// The server did not answer: the turn goes on waiting, and a stream that drops again fails it.
			}
		}
	}

	private dispatch(event: { type: string; data?: any }) {
		if (event.type === "model.updated" || event.type === "provider.updated") {
			this.modelsWarm = false;
			if (this.modelsUpdatedTimer === undefined) {
				const epoch = this.startEpoch;
				this.modelsUpdatedTimer = setTimeout(() => {
					this.modelsUpdatedTimer = undefined;
					if (!this.disposed && this.startEpoch === epoch && this.status.state === "ready") {
						this.emit("models.updated", {});
					}
				}, 200);
				this.modelsUpdatedTimer.unref?.();
			}
			return;
		}
		const sessionID = event.data?.sessionID ?? event.data?.form?.sessionID ?? event.data?.request?.sessionID;
		if (typeof sessionID !== "string" || !sessionID || !this.sessions.has(sessionID)) return;
		const isInteractive = this.interactiveSessions.has(sessionID);

		if (event.type === "permission.asked") {
			const req = event.data?.request ?? event.data;
			const reqID = typeof req?.id === "string" ? req.id : "";
			const action = typeof req?.action === "string" ? req.action : "unknown";
			const resources = Array.isArray(req?.resources) ? req.resources.filter((r: unknown): r is string => typeof r === "string") : [];
			const message = typeof req?.message === "string" ? req.message : undefined;
			if (!reqID) return;
			if (!isInteractive) {
				void this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(reqID)}/reply`, { decision: "reject" }).catch(() => {});
				return;
			}
			let map = this.pendingPermissions.get(sessionID);
			if (!map) {
				map = new Map();
				this.pendingPermissions.set(sessionID, map);
			}
			const isShellAction = action.trim().toLowerCase() === "shell";
			map.set(reqID, action);
			this.emit("permission.asked", {
				id: reqID,
				sessionID,
				action,
				resources,
				...(message ? { message } : {}),
				allowAlways: !isShellAction,
			});
			return;
		}
		if (event.type === "permission.replied") {
			const reqID = typeof event.data?.requestID === "string" ? event.data.requestID : typeof event.data?.id === "string" ? event.data.id : "";
			if (reqID) this.pendingPermissions.get(sessionID)?.delete(reqID);
		}
		if (event.type === "form.created") {
			const form = event.data?.form;
			const formID = typeof form?.id === "string" ? form.id : "";
			if (!formID) return;
			if (!isInteractive) {
				void this.api("DELETE", `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}`).catch(() => {});
				return;
			}
			let set = this.pendingForms.get(sessionID);
			if (!set) {
				set = new Set();
				this.pendingForms.set(sessionID, set);
			}
			set.add(formID);
			const fields = Array.isArray(form?.fields)
				? form.fields.map((f: any) => ({
						key: String(f?.key ?? ""),
						title: String(f?.title ?? f?.key ?? "Field"),
						...(typeof f?.description === "string" ? { description: f.description } : {}),
						type: String(f?.type ?? "string"),
						...(Array.isArray(f?.options)
							? {
									options: f.options.map((o: any) =>
										typeof o === "string"
											? { value: o, label: o }
											: {
													value: String(o?.value ?? o?.label ?? ""),
													label: String(o?.label ?? o?.value ?? ""),
													...(typeof o?.description === "string" ? { description: o.description } : {}),
												},
									),
								}
							: {}),
						...(typeof f?.required === "boolean" ? { required: f.required } : {}),
					}))
				: [];
			this.emit("form.created", {
				id: formID,
				sessionID,
				title: typeof form?.title === "string" && form.title.trim() ? form.title.trim() : "Agent Question",
				fields,
			});
			return;
		}
		if (event.type === "form.replied" || event.type === "form.cancelled") {
			const formID = typeof event.data?.formID === "string" ? event.data.formID : typeof event.data?.id === "string" ? event.data.id : "";
			if (formID) this.pendingForms.get(sessionID)?.delete(formID);
		}

		// Why it tries again is a provider's text, and is kept as short and as clean as the reason of a failure.
		this.emit(event.type, event.type === "session.retry.scheduled" ? { sessionID, attempt: event.data?.attempt, error: failureText(event.data, this.activeSecrets) ?? "" } : event.data);
		this.guard(sessionID, event);
		const end = /^session\.execution\.(succeeded|failed|interrupted)$/.exec(event.type);
		if (end) {
			this.clearPendingApprovals(sessionID, false);
			const waiting = this.waiters.get(sessionID);
			if (waiting && end[1] === "failed") waiting.failure = failureText(event.data, this.activeSecrets);
			waiting?.resolve(end[1] as AgentReply["outcome"]);
			this.waiters.delete(sessionID);
		}
	}

	/** Stops a turn that reaches for a tool no permission rule can deny (UNGUARDED_TOOLS). */
	private guard(sessionID: string, event: { type: string; data?: any }) {
		let hit: string | undefined;
		if (event.type === "session.tool.called") {
			const directNames = [event.data?.tool, event.data?.toolName, event.data?.name, event.data?.call?.tool, event.data?.call?.name]
				.filter((v): v is string => typeof v === "string" && v.length > 0);
			hit = directNames.map((n) => UNGUARDED.exec(n)?.[1]).find(Boolean)
				?? UNGUARDED.exec(JSON.stringify(event.data?.input ?? ""))?.[1];
		}
		if (event.type === "session.tool.progress") {
			const directNames = [event.data?.tool, event.data?.toolName, event.data?.name]
				.filter((v): v is string => typeof v === "string" && v.length > 0);
			hit = directNames.map((n) => UNGUARDED.exec(n)?.[1]).find(Boolean);
			const toolCalls = event.data?.metadata?.toolCalls;
			if (!hit && Array.isArray(toolCalls)) {
				hit = toolCalls
					.map((c: any) => UNGUARDED.exec(String(c?.tool ?? c?.toolName ?? c?.name ?? ""))?.[1])
					.find(Boolean);
			}
		}
		if (event.type === "session.moved") hit = "session_move";
		const waiter = this.waiters.get(sessionID);
		// A model with nothing useful to call can still loop on it, at the turn's expense.
		if (!hit && event.type === "session.tool.called" && waiter?.toolLimit !== undefined && ++waiter.tools > waiter.toolLimit && !waiter.overLimit) {
			waiter.overLimit = true;
			void this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`).catch(() => {});
		}
		if (!hit) return;
		if (waiter && !waiter.blocked) waiter.blocked = hit;
		this.emit("guard", { sessionID, tool: hit });
		void this.api("POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`).catch(() => {});
	}

	async serviceStatus(): Promise<OpencodeServiceStatus> {
		const svc = readLocalOpencodeServiceFile(this.options.serviceStatePath);
		if (!svc) return { available: false };
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 2_000);
		timer.unref?.();
		try {
			const res = await fetch(`${svc.url}/api/info`, {
				headers: { Authorization: basicAuth(svc.password) },
				redirect: "error",
				signal: controller.signal,
			});
			if (!res.ok) return { available: false };
			const text = await readBoundedResponseText(res, MAX_API_INFO_BYTES, false, "opencode service /api/info");
			const parsed = text ? JSON.parse(text) : null;
			const version = String(parsed?.data?.version ?? parsed?.version ?? svc.version ?? "").trim() || undefined;
			return {
				available: true,
				url: svc.url,
				...(version ? { version } : {}),
				...(svc.pid !== undefined ? { pid: svc.pid } : {}),
			};
		} catch {
			return { available: false };
		} finally {
			clearTimeout(timer);
		}
	}

	async reload(): Promise<boolean> {
		if (this.disposed || this.status.state !== "ready" || !this.base) return false;
		this.skillsWarm = false;
		this.modelsWarm = false;
		try {
			await this.api("POST", "/api/location/reload");
			return true;
		} catch {
			return false;
		}
	}

	async agents(): Promise<AgentRuntimeAgentInfo[]> {
		await this.ensure();
		const sEpoch = this.startEpoch;
		const abortSignal = this.reqAbort?.signal;
		const path = `/api/agent${this.locationQuery()}`;
		const fetchOnce = async (): Promise<any[]> => {
			if (this.disposed || this.startEpoch !== sEpoch || abortSignal?.aborted) return [];
			return ((await this.api("GET", path, undefined, undefined, abortSignal))?.data ?? []) as any[];
		};
		let list = await fetchOnce();
		if (list.length === 0) {
			const deadline = Date.now() + 2_500;
			while (list.length === 0 && Date.now() < deadline && !this.disposed && this.startEpoch === sEpoch && !abortSignal?.aborted) {
				await abortableSleep(150, abortSignal);
				list = await fetchOnce();
			}
		}
		return list
			.map((a): AgentRuntimeAgentInfo => {
				const id = String(a?.id ?? "").trim();
				const rawMode = String(a?.mode ?? "primary").toLowerCase();
				const mode = rawMode === "subagent" || rawMode === "all" ? rawMode : "primary";
				const model =
					a?.model && typeof a.model === "object" && a.model.providerID && a.model.id
						? `${String(a.model.providerID)}/${String(a.model.id)}`
						: undefined;
				return {
					id,
					name: String(a?.name ?? id).trim() || id,
					...(typeof a?.description === "string" && a.description.trim() ? { description: a.description.trim() } : {}),
					mode,
					hidden: Boolean(a?.hidden),
					...(model ? { model } : {}),
				};
			})
			.filter((a) => Boolean(a.id))
			.sort((a, b) => Number(a.hidden) - Number(b.hidden) || a.name.localeCompare(b.name));
	}

	async commands(): Promise<AgentRuntimeCommandInfo[]> {
		await this.ensure();
		const path = `/api/command${this.locationQuery()}`;
		const list = ((await this.api("GET", path, undefined, undefined, this.reqAbort?.signal))?.data ?? []) as any[];
		return list
			.map((c): AgentRuntimeCommandInfo => ({
				name: String(c?.name ?? "").trim(),
				...(typeof c?.description === "string" && c.description.trim() ? { description: c.description.trim() } : {}),
			}))
			.filter((c) => Boolean(c.name))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Gives opencode the editor's tools for the open folder. False where it will not have them: the chat then goes by what a reply says. */
	private async giveEditorTools(): Promise<boolean> {
		await this.ensure();
		const to = `${this.startEpoch}|${this.base}|${this.root() ?? ""}`;
		// One that refused, or runs on another computer and cannot reach them, is not asked again at each question.
		if (this.editorGiven.to === to) return this.editorGiven.taken;
		let taken = false;
		try {
			await this.api("PUT", `/api/experimental/mcp/${EDITOR_SERVER}${this.locationQuery()}`, { config: this.editor.config() });
			for (let wait = 50; !taken && wait < 2_000; wait *= 2) {
				const servers = (await this.api("GET", `/api/mcp${this.locationQuery()}`))?.data as { name?: string; status?: { status?: string } }[] | undefined;
				taken = Array.isArray(servers) && servers.some((server) => server?.name === EDITOR_SERVER && server.status?.status === "connected");
				if (!taken) await new Promise((resolve) => setTimeout(resolve, wait));
			}
		} catch {
			// Said by who asked.
		}
		this.editorGiven = { to, taken };
		return taken;
	}

	/** An opencode that others use too is not left with tools that nobody answers. One of the app's own ends with it. */
	private takeEditorToolsBack() {
		if (this.editorGiven.taken && this.serverMode !== "private" && this.base) {
			void fetch(`${this.base}/api/experimental/mcp/${EDITOR_SERVER}${this.locationQuery()}`, { method: "DELETE", headers: { Authorization: this.auth }, redirect: "error", signal: AbortSignal.timeout(2_000) }).catch(() => {});
		}
		this.editorGiven = { to: "", taken: false };
	}

	async mcpStatus(): Promise<Record<string, unknown>> {
		if (this.disposed || this.status.state !== "ready" || !this.base) return {};
		try {
			const res = await this.api("GET", `/api/mcp${this.locationQuery()}`);
			const data = res?.data ?? res;
			return data && typeof data === "object" && !Array.isArray(data) ? data : {};
		} catch {
			return {};
		}
	}

	async models(): Promise<AgentModel[]> {
		await this.ensure();
		const sEpoch = this.startEpoch;
		const abortSignal = this.reqAbort?.signal;
		const path = `/api/model${this.locationQuery()}`;
		const wantedRef = parseModelRef(this.options.model)?.normalized;
		const hasWanted = (raw: any[]) =>
			!wantedRef ||
			raw.some((m) => {
				const p = String(m?.providerID ?? "").trim().toLowerCase();
				const id = String(m?.modelID ?? m?.id ?? "").trim().toLowerCase();
				return Boolean(p && id && `${p}/${id}` === wantedRef);
			});
		const providerSig = (raw: any[]) =>
			[...new Set(raw.map((m) => String(m?.providerID ?? "").trim().toLowerCase()).filter(Boolean))].sort().join(",");
		let list = ((await this.api("GET", path, undefined, undefined, abortSignal))?.data ?? []) as any[];
		// opencode v2.5+ loads built-in cloud providers first, then custom/local providers (~0.5-1.5s later).
		// When cold-starting (empty first response) or waiting for a configured model, wait for the provider set to settle.
		if (list.length === 0 || (!this.modelsWarm && !hasWanted(list))) {
			const deadline = Date.now() + 2_500;
			let lastSig = providerSig(list);
			let steadySince = Date.now();
			while (Date.now() < deadline && !this.disposed && this.startEpoch === sEpoch && !abortSignal?.aborted) {
				await abortableSleep(150, abortSignal);
				list = ((await this.api("GET", path, undefined, undefined, abortSignal))?.data ?? []) as any[];
				const sig = providerSig(list);
				if (sig !== lastSig) {
					lastSig = sig;
					steadySince = Date.now();
				}
				if (list.length > 0 && hasWanted(list) && Date.now() - steadySince >= 400) break;
			}
		}
		if (list.length > 0) this.modelsWarm = true;
		// Models the user says run on their own machines, whatever the provider (case-insensitive, trimmed).
		const own = new Set(
			(this.options.ownModels ?? [])
				.map((ref) => parseModelRef(ref)?.normalized)
				.filter((ref): ref is string => Boolean(ref)),
		);
		return list
			.map((m) => {
				const providerID = String(m?.providerID ?? "").trim();
				const id = String(m?.modelID ?? m?.id ?? "").trim();
				const normalized = providerID && id ? `${providerID.toLowerCase()}/${id.toLowerCase()}` : "";
				const context = Number(m?.limit?.context);
				return {
					providerID,
					id,
					name: String(m?.name ?? m?.modelID ?? m?.id ?? "").trim() || id,
					local: LOCAL_PROVIDERS.has(providerID.toLowerCase()) || (Boolean(normalized) && own.has(normalized)),
					tools: Boolean(m?.capabilities?.tools),
					variants: Array.isArray(m?.variants) ? m.variants.map((v: any) => String(v?.id ?? "")).filter(Boolean) : [],
					...(Number.isFinite(context) && context > 0 ? { context } : {}),
				};
			})
			.filter((m) => Boolean(m.providerID && m.id))
			.sort((a, b) => Number(b.local) - Number(a.local) || a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name));
	}

	/**
	 * A server that has just started fills its skill list in stages (on 2.2.5+:
	 * none, then the built-ins, then all, within about 1.5 s), so the list
	 * counts once it stops growing, or holds the skills asked for.
	 */
	async skills(wanted: string[] = []): Promise<AgentSkillInfo[]> {
		await this.ensure();
		const sEpoch = this.startEpoch;
		const abortSignal = this.reqAbort?.signal;
		const path = `/api/skill${this.locationQuery()}`;
		const ensureActive = () => {
			if (this.disposed) throw new Error("agent is disposed");
			if (this.startEpoch !== sEpoch || abortSignal?.aborted) throw new Error("opencode stopped while loading skills.");
		};
		const mapSkill = (s: any): AgentSkillInfo => ({
			id: String(s?.id ?? ""),
			name: String(s?.name ?? s?.id ?? ""),
			...(typeof s?.description === "string" ? { description: s.description } : {}),
			...(typeof s?.path === "string" && s.path.trim() ? { path: s.path.trim() } : {}),
		});
		ensureActive();
		if (this.skillsWarm && wanted.length === 0) {
			const list = ((await this.api("GET", path, undefined, undefined, abortSignal))?.data ?? []) as any[];
			return list.map(mapSkill).filter((s) => Boolean(s.id));
		}
		const end = Date.now() + SKILLS_WAIT_MS;
		let last = -1;
		let steadySince = Date.now();
		for (;;) {
			ensureActive();
			const list = ((await this.api("GET", path, undefined, undefined, abortSignal))?.data ?? []) as any[];
			ensureActive();
			if (list.length !== last) {
				last = list.length;
				steadySince = Date.now();
			}
			const found = wanted.length > 0 && wanted.every((id) => list.some((s) => s.id === id));
			// A list that has stopped growing will not get what it lacks (also settle empty lists after SKILLS_STEADY_MS).
			const settled = Date.now() - steadySince >= SKILLS_STEADY_MS;
			if (found || settled || Date.now() >= end) {
				if (settled || found) this.skillsWarm = true;
				return list.map(mapSkill).filter((s) => Boolean(s.id));
			}
			await abortableSleep(100, abortSignal);
		}
	}

	/** Verifies that `modelRef` is either local or explicitly confirmed under current billing settings. */
	private async verifyModelAllowed(modelRef: string): Promise<{ providerID: string; id: string }> {
		const parsed = parseModelRef(modelRef);
		if (!parsed) {
			throw new Error(`Invalid agent model "${modelRef}". Expected "provider/model".`);
		}
		const confirmed = new Set(
			(this.options.confirmedModels ?? [])
				.map((ref) => parseModelRef(ref)?.normalized)
				.filter((ref): ref is string => Boolean(ref)),
		);
		const isLocal = isLocalModelRef(modelRef, this.options.ownModels);
		const isConfirmed = this.options.allowPaidModel === true || confirmed.has(parsed.normalized);
		const catalog = await this.models().catch(() => null);
		const matched = catalog?.find((m) => `${m.providerID.toLowerCase()}/${m.id.toLowerCase()}` === parsed.normalized);
		if (!isLocal && !matched?.local && !isConfirmed) {
			throw new Error(`Model "${parsed.providerID}/${parsed.id}" is not a local model and has not been confirmed. Choose it in the Agent panel (or add it to agentOwnModels) first.`);
		}
		return matched ? { providerID: matched.providerID, id: matched.id } : { providerID: parsed.providerID, id: parsed.id };
	}

	/** The model for new sessions: the chosen one (verified local or user-confirmed), else the first local one. Never an unconfirmed paid model. */
	private async model(): Promise<{ providerID: string; id: string }> {
		if (this.options.model?.trim()) {
			return this.verifyModelAllowed(this.options.model);
		}
		const catalog = await this.models();
		const local = catalog.find((m) => m.local && m.tools) ?? catalog.find((m) => m.local);
		if (!local) throw new Error("No local model found. Choose a model in the Agent panel (a paid provider asks first).");
		return { providerID: local.providerID, id: local.id };
	}

	/**
	 * The reasoning level to ask for, or nothing where the model does not have it. The level is one setting for every
	 * model, and opencode fails a turn that names a level its model lacks with "no route", which reads as a provider that
	 * cannot be reached. A model the catalog does not list is asked as the setting says.
	 */
	private async levelFor(model: { providerID: string; id: string }, level: string): Promise<string> {
		if (!level) return "";
		const listed = (await this.models().catch(() => [])).find((m) => m.providerID === model.providerID && m.id === model.id);
		return !listed || listed.variants.includes(level) ? level : "";
	}

	/** A fresh session, one prompt, the whole reply. */
	async ask(input: AskInput): Promise<AgentReply> {
		await this.ensure();
		const sEpoch = this.startEpoch;
		const wsEpoch = this.workspaceEpoch;
		const root = this.root();
		if (!root) throw new Error("Open a folder first.");
		let sessionID = input.sessionID && this.sessions.has(input.sessionID) ? input.sessionID : "";
		// Automation turns MUST NEVER reuse an interactive session (P0 fail-closed isolation).
		if (input.automation && sessionID && this.interactiveSessions.has(sessionID)) {
			throw new Error("Automation turns cannot reuse an interactive agent session.");
		}
		const createdNow = !sessionID;
		const turnLock = Symbol("turn");
		let lockedSessionID: string | null = null;
		if (sessionID) {
			if (this.activeSessions.has(sessionID) || this.waiters.has(sessionID)) {
				throw new Error("A request is already in progress on this session.");
			}
			this.activeSessions.set(sessionID, turnLock);
			// At each question and not only the first: a follow-up was told "No question is out" at every file it touched.
			if (input.editorTools && !input.automation) this.editorSessions.add(sessionID);
			lockedSessionID = sessionID;
		}
		const ensureTurnStillValid = (stage: string) => {
			if (this.startEpoch !== sEpoch || this.status.state !== "ready") {
				throw new Error(this.status.message || `opencode stopped before ${stage}.`);
			}
			if (this.workspaceEpoch !== wsEpoch) {
				throw new Error(`Workspace changed before ${stage}.`);
			}
			if (sessionID && (!this.sessions.has(sessionID) || this.activeSessions.get(sessionID) !== turnLock)) {
				throw new Error("Session was closed before the request could start.");
			}
		};
		try {
			// A step without its skill would still answer, from nothing but the model's guesses.
			if (input.skills?.length) {
				const known = new Set((await this.skills(input.skills)).map((s) => s.id));
				ensureTurnStillValid("the agent request could start");
				const missing = input.skills.filter((id) => !known.has(id));
				if (missing.length) throw new Error(`opencode does not have the skill ${missing.join(", ")}. Install the style guide's skills on this machine (ssl-style-guide).`);
			}
			if (sessionID) {
				// Re-verify kept session's model against current billing/confirmation settings before sending a turn.
				const keptModel = this.sessionModels.get(sessionID);
				if (keptModel) {
					await this.verifyModelAllowed(keptModel);
					ensureTurnStillValid("the request could start");
				}
			}
			if (!sessionID) {
				const baseModel = await this.model();
				ensureTurnStillValid("the agent session could be created");
				const requestedVariant = await this.levelFor(baseModel, (input.variant ?? this.options.reasoningVariant ?? "").trim());
				ensureTurnStillValid("the agent session could be created");
				const model = requestedVariant ? { ...baseModel, variant: requestedVariant } : baseModel;
				const modelKey = `${baseModel.providerID}/${baseModel.id}`;
				const mergedOverlay = this.computeOverlay(this.options);
				const allowMcpTools = mergedOverlay.activeToolServers.length > 0;
				const profile: AgentPermissionProfile =
					!input.automation && (input.permissionProfile === "read-only" || input.permissionProfile === "interactive")
						? input.permissionProfile
						: "sandbox";
				const permissions = buildSessionPermissions(profile, allowMcpTools, Boolean(input.automation), Boolean(input.editorTools));
				const chosenAgent = typeof input.agent === "string" && input.agent.trim() ? input.agent.trim() : undefined;
				const created = await this.api("POST", "/api/session", {
					title: input.title ?? "SSL Studio",
					location: { directory: root },
					model,
					...(chosenAgent ? { agent: chosenAgent } : {}),
					permissions,
				});
				const createdID = created?.data?.id;
				if (typeof createdID !== "string" || !createdID.trim()) {
					throw new Error("opencode returned an invalid session ID.");
				}
				if (this.workspaceEpoch !== wsEpoch || this.startEpoch !== sEpoch || this.status.state !== "ready") {
					if (this.startEpoch === sEpoch) {
						void this.api("DELETE", `/api/session/${encodeURIComponent(createdID)}`).catch(() => {});
					}
					if (this.startEpoch !== sEpoch || this.status.state !== "ready") {
						throw new Error(this.status.message || "opencode stopped while creating the agent session.");
					}
					throw new Error("Workspace changed while creating the agent session.");
				}
				sessionID = createdID;
				if (this.activeSessions.has(sessionID) || this.waiters.has(sessionID)) {
					throw new Error("A request is already in progress on this session.");
				}
				this.activeSessions.set(sessionID, turnLock);
				if (input.editorTools && !input.automation) this.editorSessions.add(sessionID);
				lockedSessionID = sessionID;
				this.sessions.add(sessionID);
				if (!input.automation && (profile === "read-only" || profile === "interactive")) {
					this.interactiveSessions.add(sessionID);
				}
				this.sessionModels.set(sessionID, modelKey);
				this.setStatus({ ...this.status, model: modelKey });
				this.emit("session", { sessionID, title: input.title, model, ...(chosenAgent ? { agent: chosenAgent } : {}), profile });
			}
			if (this.waiters.has(sessionID)) {
				throw new Error("A request is already in progress on this session.");
			}

			const encSession = encodeURIComponent(sessionID);
			const turnAbort = new AbortController();
			let resolveDone!: (outcome: AgentReply["outcome"]) => void;
			let settled = false;
			const waiter: Waiter = {
				resolve: (outcome) => {
					if (settled) return;
					settled = true;
					resolveDone(outcome);
				},
				tools: 0,
				toolLimit: input.toolLimit,
				abort: turnAbort,
			};
			const done = new Promise<AgentReply["outcome"]>((resolve) => {
				resolveDone = resolve;
			});
			this.waiters.set(sessionID, waiter);

			let turnTimer: ReturnType<typeof setTimeout> | undefined;
			let returnedReply = false;
			try {
				let beforeMessages: any[] = [];
				try {
					beforeMessages = ((await this.api("GET", `/api/session/${encSession}/message?limit=50&order=desc`, undefined, undefined, turnAbort.signal))?.data ?? []) as any[];
				} catch (err) {
					if (!settled) throw err;
				}
				const turnTimeout =
					typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
						? input.timeoutMs
						: TURN_TIMEOUT_MS;
				let seenIds = this.seenMessages.get(sessionID);
				let beforeCount = 0;
				if (!settled) {
					if (!seenIds) {
						seenIds = new Set<string>();
						this.seenMessages.set(sessionID, seenIds);
					}
					for (const m of beforeMessages) {
						if (typeof m?.id === "string" && m.id) seenIds.add(m.id);
					}
					beforeCount = beforeMessages.length;
					// A copy: the session's own set grows with the turn's messages once it is over.
					waiter.before = { seen: new Set(seenIds), count: beforeCount };

					turnTimer = setTimeout(() => {
						turnAbort.abort();
						waiter.resolve("timeout");
					}, turnTimeout);

					try {
						const cmdName = !input.automation && input.command?.name?.trim() ? input.command.name.trim().replace(/^\/+/, "") : "";
						if (cmdName) {
							await this.api(
								"POST",
								`/api/session/${encSession}/command`,
								{ name: cmdName, text: input.command?.args ?? "" },
								Math.min(Math.max(PROMPT_TIMEOUT_MS, turnTimeout), turnTimeout + 5_000),
								turnAbort.signal,
							);
						} else {
							await this.api(
								"POST",
								`/api/session/${encSession}/prompt`,
								{ text: input.text, ...(input.skills?.length ? { skills: input.skills.map((id) => ({ id })) } : {}) },
								Math.min(Math.max(PROMPT_TIMEOUT_MS, turnTimeout), turnTimeout + 5_000),
								turnAbort.signal,
							);
						}
					} catch (err) {
						if (!settled) throw err;
					}
				}

				const promptSent = waiter.before !== undefined;
				const outcome = await done;
				clearTimeout(turnTimer);
				turnTimer = undefined;

				if (promptSent && outcome === "timeout") {
					await this.api("POST", `/api/session/${encSession}/interrupt`).catch(() => {});
				}

				const fetchAfterMessages = async (): Promise<any[]> => {
					const first = ((await this.api("GET", `/api/session/${encSession}/message?limit=50&order=desc`))?.data ?? []) as any[];
					// If a busy turn produced >=50 brand-new messages (none previously seen), widen once so earlier messages aren't dropped.
					if (first.length >= 50 && seenIds && seenIds.size > 0 && !first.some((m) => typeof m?.id === "string" && seenIds!.has(m.id))) {
						const wider = ((await this.api("GET", `/api/session/${encSession}/message?limit=200&order=desc`).catch(() => null))?.data ?? null) as any[] | null;
						if (Array.isArray(wider) && wider.length > first.length) return wider;
					}
					return first;
				};

				let afterMessages: any[] = [];
				if (promptSent) {
					if (outcome === "interrupted" || outcome === "failed" || outcome === "timeout") {
						if (this.workspaceEpoch === wsEpoch && this.startEpoch === sEpoch && this.sessions.has(sessionID)) {
							try {
								afterMessages = await fetchAfterMessages();
							} catch {
								// Server may have stopped or dropped the connection; never mask the real outcome/failure.
								afterMessages = [];
							}
						}
					} else {
						afterMessages = await fetchAfterMessages();
					}
				}

				const newMessages = promptSent && seenIds ? extractNewMessages(afterMessages, seenIds, beforeCount) : [];
				if (seenIds) {
					for (const m of newMessages) {
						if (typeof m?.id === "string" && m.id) {
							seenIds.add(m.id);
							if (seenIds.size > MAX_SEEN_MESSAGES) {
								const oldest = seenIds.values().next().value;
								if (oldest !== undefined) seenIds.delete(oldest);
							}
						}
					}
				}

				const assistant = newMessages.filter((m) => m?.type === "assistant");
				const parts = extractReplyParts(assistant);
				const text = assistant
					.flatMap((m) => (Array.isArray(m.content) ? m.content : []).filter((p: any) => p?.type === "text" && typeof p.text === "string").map((p: any) => p.text))
					.join("\n");
				const reasoning = parts
					.filter((p): p is { type: "reasoning"; text: string } => p.type === "reasoning" && p.text.length > 0)
					.map((p) => p.text)
					.join("\n");
				const tokens = assistant.reduce(
					(t, m) => ({ input: t.input + (m.tokens?.input ?? 0), output: t.output + (m.tokens?.output ?? 0), cached: t.cached + (m.tokens?.cache?.read ?? 0) + (m.tokens?.cache?.write ?? 0) }),
					{ input: 0, output: 0, cached: 0 },
				);
				const cost = assistant.reduce((c, m) => c + (m.cost ?? 0), 0);
				const assistantErrorRaw = assistant
					.map((m) => m.error)
					.find((err) => err !== undefined && err !== null && err !== false && (typeof err !== "string" || err.trim().length > 0));
				const assistantError = assistantErrorRaw !== undefined ? (failureText({ error: assistantErrorRaw }, this.activeSecrets) ?? waiter.failure ?? NO_REASON) : undefined;
				const error = waiter.blocked
					? `Stopped: the agent tried ${waiter.blocked}, which opencode runs without a permission check.`
					: waiter.overLimit
						? `Stopped: the agent kept calling tools (more than ${waiter.toolLimit}), which can only waste the turn here.`
						: outcome === "timeout"
							? `The agent turn timed out after ${turnTimeout >= 1000 ? `${Math.round(turnTimeout / 1000)} s` : `${turnTimeout} ms`}.`
							: (assistantError ??
								// A turn can fail before the model says anything: the model is not there, or its provider does not answer.
								(outcome === "failed" ? (waiter.failure ?? NO_REASON) : undefined));

				returnedReply = true;
				return {
					sessionID,
					text: waiter.blocked ? "" : text,
					...(!waiter.blocked && reasoning ? { reasoning } : {}),
					outcome: waiter.blocked || waiter.overLimit ? "interrupted" : outcome,
					tokens,
					cost,
					error,
					...(waiter.blocked ? { blocked: waiter.blocked } : {}),
					...(!waiter.blocked && parts.length ? { parts } : {}),
				};
			} finally {
				clearTimeout(turnTimer);
				if (this.waiters.get(sessionID) === waiter) {
					this.waiters.delete(sessionID);
				}
				// Clean up non-kept sessions AND any freshly created `keep: true` session that threw before returning its ID to the caller.
				if ((!input.keep || (createdNow && !returnedReply)) && this.workspaceEpoch === wsEpoch && this.sessions.has(sessionID)) {
					this.clearPendingApprovals(sessionID, true);
					this.sessions.delete(sessionID);
					this.interactiveSessions.delete(sessionID);
					this.sessionModels.delete(sessionID);
					this.seenMessages.delete(sessionID);
					if (this.startEpoch === sEpoch) {
						void this.api("DELETE", `/api/session/${encSession}`).catch(() => {});
					}
				}
			}
		} finally {
			if (lockedSessionID && this.activeSessions.get(lockedSessionID) === turnLock) {
				this.activeSessions.delete(lockedSessionID);
				this.editorSessions.delete(lockedSessionID);
			}
		}
	}
}

/** `sessionID` continues a kept session; otherwise each ask is a fresh one. */
export type AskInput = AgentAskInput;

/** `serve --stdio` prints `{"url": ...}` as its first line. */
export async function firstUrl(
	proc: Subprocess<"pipe", "pipe", "pipe">,
	timeoutMs = FIRST_URL_TIMEOUT_MS,
	signal?: AbortSignal,
	stderr?: { tail: () => string; done: Promise<void> },
	command: readonly string[] = [],
	getSecrets?: () => readonly string[],
): Promise<string> {
	const stderrDrain = stderr ?? drainStderr(proc, undefined, getSecrets);
	const reader = proc.stdout.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let timedOut = false;
	let aborted = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onAbort: (() => void) | undefined;

	const cancelAndKill = () => {
		void reader.cancel().catch(() => {});
		killQuietly(proc, command);
	};

	const timeoutPromise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			cancelAndKill();
			reject(new Error(`opencode did not start within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}.`));
		}, timeoutMs);
	});

	const abortPromise = signal
		? new Promise<never>((_, reject) => {
				onAbort = () => {
					aborted = true;
					cancelAndKill();
					reject(new Error("opencode start cancelled."));
				};
				if (signal.aborted) onAbort();
				else signal.addEventListener("abort", onAbort, { once: true });
			})
		: null;

	const readLine = (async () => {
		while (!text.includes("\n")) {
			if (text.length > 64 * 1024) {
				cancelAndKill();
				throw new Error("opencode wrote an oversized startup line before becoming ready.");
			}
			const { value, done } = await reader.read();
			if (done) {
				if (timedOut || aborted) return "";
				await Promise.race([stderrDrain.done, Bun.sleep(200)]);
				const tail = stderrDrain.tail().trim();
				throw new Error(`opencode exited before it was ready.${tail ? ` ${tail}` : ""}`.trim());
			}
			text += decoder.decode(value, { stream: true });
		}
		return text.split("\n")[0]!.replace(/\r$/, "");
	})();

	let line: string;
	try {
		line = await Promise.race([readLine, timeoutPromise, ...(abortPromise ? [abortPromise] : [])]);
	} finally {
		clearTimeout(timer);
		if (signal && onAbort) signal.removeEventListener("abort", onAbort);
		readLine.catch(() => {});
	}

	reader.releaseLock();
	// Keep draining stdout so the pipe never fills.
	(async () => {
		try {
			for await (const _ of proc.stdout) {
			}
		} catch {
			// Pipe closed.
		}
	})();

	let parsed: any;
	try {
		parsed = JSON.parse(line);
	} catch {
		killQuietly(proc, command);
		const safeLine = redactSecrets(line, getSecrets?.()).slice(0, 200);
		throw new Error(`opencode returned invalid startup JSON: ${safeLine}`);
	}
	if (typeof parsed?.url !== "string" || !parsed.url.trim()) {
		killQuietly(proc, command);
		throw new Error("opencode did not report a server URL.");
	}
	try {
		return validateAgentServerUrl(parsed.url, true, getSecrets?.());
	} catch (e: any) {
		killQuietly(proc, command);
		throw new Error(redactSecrets(String(e?.message ?? e), getSecrets?.()));
	}
}
