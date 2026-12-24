// Shared types, frontmatter parsers, templates, and MCP trust helpers for
// VS Code-aligned Agent Customizations (Instructions, Skills, Custom Agents,
// Prompt Files, and MCP Servers — ADR 0053).
import { frontMatter, quoteYamlText } from "./frontMatter";
import { redactExtraSecretsCaseInsensitive, redactSecrets } from "./redact";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const UTF8_DECODER = new TextDecoder("utf-8");

function normalizeWhatwgUrlRaw(raw: string): string {
	// Mirror WHATWG URL preprocessing in strictly O(N): strip leading/trailing C0+space and all ASCII tab/CR/LF.
	let start = 0;
	let end = raw.length;
	while (start < end && raw.charCodeAt(start) <= 0x20) start++;
	while (end > start && raw.charCodeAt(end - 1) <= 0x20) end--;
	const bounded = start === 0 && end === raw.length ? raw : raw.slice(start, end);
	return bounded.includes("\t") || bounded.includes("\r") || bounded.includes("\n")
		? bounded.replace(/[\t\r\n]+/g, "")
		: bounded;
}

function decodePercentRunsUtf8(input: string): string {
	if (!input.includes("%")) return input;
	return input.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
		const count = seq.length / 3;
		const bytes = new Uint8Array(count);
		for (let i = 0; i < count; i++) {
			bytes[i] = parseInt(seq.slice(i * 3 + 1, i * 3 + 3), 16);
		}
		return UTF8_DECODER.decode(bytes);
	});
}

function extractRawHost(trimmed: string, fallbackHost: string): string {
	const clean = normalizeWhatwgUrlRaw(trimmed);
	const colonIdx = clean.indexOf(":");
	if (colonIdx < 0) return fallbackHost;
	// Under WHATWG special-scheme parsing (`http:`/`https:`), any count (0, 1, 2, 3+) of `/` or `\` after `:` precedes the host.
	let i = colonIdx + 1;
	while (i < clean.length && (clean.charCodeAt(i) === 47 || clean.charCodeAt(i) === 92)) i++;
	let rest = clean.slice(i);
	const delimIdx = rest.search(/[/?#\\]/);
	if (delimIdx >= 0) rest = rest.slice(0, delimIdx);
	const atIdx = rest.lastIndexOf("@");
	if (atIdx >= 0) rest = rest.slice(atIdx + 1);
	if (rest.startsWith("[")) {
		const close = rest.indexOf("]");
		return close >= 0 ? rest.slice(0, close + 1) : rest;
	}
	const portColon = rest.indexOf(":");
	const host = portColon >= 0 ? rest.slice(0, portColon) : rest;
	return host || fallbackHost;
}

function redactUrlFragment(raw: string, extraSecrets?: readonly string[], maxChars = 120): string {
	const stripped = normalizeWhatwgUrlRaw(raw);
	// Redact raw first (handles secrets containing literal `%` sequences), then UTF-8 percent-decode (up to 2 passes) and redact again.
	let safe = redactSecrets(stripped, extraSecrets);
	if (extraSecrets?.length) {
		safe = redactExtraSecretsCaseInsensitive(safe, extraSecrets);
	}
	for (let pass = 0; pass < 2 && safe.includes("%"); pass++) {
		const decoded = decodePercentRunsUtf8(safe);
		if (decoded === safe) break;
		safe = redactSecrets(decoded, extraSecrets);
		if (extraSecrets?.length) {
			safe = redactExtraSecretsCaseInsensitive(safe, extraSecrets);
		}
	}
	if (safe.length <= maxChars) return safe;
	let cut = maxChars;
	const code = safe.charCodeAt(cut - 1);
	if (code >= 0xd800 && code <= 0xdbff) cut--;
	return safe.slice(0, cut);
}

/**
 * Validates and normalizes an opencode server URL:
 * - rejects credentials (`user:pass@`), query strings, fragments, and non-HTTP(S) schemes;
 * - permits `http:` only on loopback (`127.0.0.1`, `localhost`, `[::1]`) and requires `https:` remotely;
 * - when `requireLoopback` is true (child stdout `firstUrl`), rejects non-loopback hosts.
 */
export function validateAgentServerUrl(
	rawUrl: string,
	requireLoopback = false,
	extraSecrets?: readonly string[],
): string {
	if (typeof rawUrl !== "string" || !rawUrl.trim()) {
		throw new Error("Agent server URL is empty.");
	}
	const trimmed = rawUrl.trim();
	if (trimmed.includes("?") || trimmed.includes("#")) {
		throw new Error("Agent server URL must not contain query parameters or fragments.");
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*@/.test(trimmed)) {
		throw new Error("Agent server URL must not contain credentials.");
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		if (trimmed.includes("@")) {
			throw new Error("Agent server URL is invalid and must not contain credentials.");
		}
		const safePreview = redactUrlFragment(trimmed, extraSecrets, 120);
		throw new Error(`Invalid agent server URL: ${safePreview}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		const colonIdx = trimmed.indexOf(":");
		const rawProto = colonIdx >= 0 ? trimmed.slice(0, colonIdx + 1) : url.protocol;
		const safeProto = redactUrlFragment(rawProto, extraSecrets, 120);
		throw new Error(`Unsupported agent server URL protocol: ${safeProto}`);
	}
	if (url.username || url.password) {
		throw new Error("Agent server URL must not contain credentials.");
	}
	if (url.search || url.hash) {
		throw new Error("Agent server URL must not contain query parameters or fragments.");
	}
	const host = url.hostname.toLowerCase();
	const isLoopback = LOOPBACK_HOSTS.has(host);
	if (requireLoopback && !isLoopback) {
		const rawHost = extractRawHost(trimmed, url.hostname);
		const safeHost = redactUrlFragment(rawHost, extraSecrets, 120);
		throw new Error(`Agent server URL must use a loopback address (127.0.0.1, localhost, or [::1]); got ${safeHost}.`);
	}
	if (!isLoopback && url.protocol !== "https:") {
		throw new Error("Remote agent server URL must use https: (http: is only permitted on loopback).");
	}
	const rawPath = url.pathname;
	let end = rawPath.length;
	while (end > 0 && rawPath.charCodeAt(end - 1) === 47) end--;
	const path = end === 0 ? "" : rawPath.slice(0, end);
	return `${url.origin}${path}`;
}

export type CustomizationScope = "workspace" | "user";
export type CustomizationKind = "instruction" | "skill" | "agent" | "prompt";
export type AgentMode = "primary" | "subagent" | "all";
export type AgentPermissionProfile = "sandbox" | "read-only" | "interactive";

export type InstructionItem = {
	id: string;
	name: string;
	path: string;
	relPath: string;
	scope: CustomizationScope;
	kind: "agents-md" | "rule" | "copilot-instructions";
	source?: "opencode" | "agents" | "ssl-studio" | "github";
	applyTo?: string;
	description?: string;
	lines: number;
	size: number;
	readonly?: boolean;
};

export type SkillItem = {
	id: string;
	name: string;
	description: string;
	path: string;
	dirPath: string;
	relPath: string;
	scope: CustomizationScope;
	source: "opencode" | "agents" | "ssl-studio" | "github" | "claude";
	hasScripts: boolean;
	hasReferences: boolean;
	readonly?: boolean;
};

export type CustomAgentItem = {
	id: string;
	slug: string;
	name: string;
	description: string;
	path: string;
	relPath: string;
	scope: CustomizationScope;
	source: "opencode" | "agents" | "ssl-studio" | "github";
	mode?: AgentMode;
	model?: string;
	permissionProfile?: AgentPermissionProfile;
	color?: string;
	steps?: number;
	skills: string[];
	tools: string[];
	readonly?: boolean;
};

export type PromptFileItem = {
	id: string;
	name: string;
	title: string;
	command: string;
	description: string;
	path: string;
	relPath: string;
	scope: CustomizationScope;
	source: "opencode" | "knowledge" | "agents" | "ssl-studio" | "github";
	agent?: string;
	model?: string;
	hasArguments?: boolean;
	readonly?: boolean;
};

export type McpTransport = "stdio" | "http" | "sse";

export type McpServerConfig = {
	id: string;
	transport: McpTransport;
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	url?: string;
	headers?: Record<string, string>;
	disabled?: boolean;
	allowTools?: boolean;
};

export type McpServerEntry = McpServerConfig & {
	scope: CustomizationScope;
	sourceFile: string;
	sourceKind?: "ssl-studio" | "dot-mcp" | "opencode-json";
	trusted: boolean;
	trustReason?: string;
	fingerprint: string;
	readonly?: boolean;
};

export type SkillBundleAsset = {
	relPath: string;
	path: string;
	folder: "references" | "scripts";
	size: number;
};

export type AgentCustomizationsSnapshot = {
	instructions: InstructionItem[];
	skills: SkillItem[];
	agents: CustomAgentItem[];
	prompts: PromptFileItem[];
	mcpServers: McpServerEntry[];
	paths: {
		userDir: string;
		opencodeUserDir: string;
		userMcp: string;
		userOpencodeJson?: string;
		workspaceDir?: string;
		workspaceOpencodeDir?: string;
		workspaceMcp?: string;
		workspaceOpencodeJson?: string;
	};
};

export type CreateCustomizationRequest = {
	kind: CustomizationKind;
	scope: CustomizationScope;
	name: string;
	description?: string;
	applyTo?: string;
	mode?: AgentMode;
	model?: string;
	permissionProfile?: AgentPermissionProfile;
	skills?: string[];
	tools?: string[];
	agent?: string;
	/** Optional override target directory family (defaults to native opencode storage per ADR 0057). */
	storage?: "opencode" | "agents" | "ssl-studio";
};

export type OpencodeOverlayInput = {
	mcpServers?: readonly McpServerEntry[];
	/**
	 * Raw workspace & ancestor `opencode.json(c)` / `.opencode/opencode.json(c)` MCP entries
	 * (including IDs shadowed by `.ssl-studio/mcp.json` or `.mcp.json`, V1 `mcp.<id>` entries,
	 * and non-regex raw keys), so `OPENCODE_CONFIG_CONTENT` always disables untrusted or shadowed
	 * project MCP servers.
	 */
	workspaceOpencodeMcpServers?: readonly McpServerEntry[];
	/**
	 * Fail-closed flag set when an existing workspace or ancestor `opencode.json*` file is
	 * oversized, unreadable, symlink-escaped, unparseable, or contains unsafe prototype/empty keys.
	 * Causes private `opencode serve --stdio` to launch with `OPENCODE_DISABLE_PROJECT_CONFIG=1`.
	 */
	disableProjectConfig?: boolean;
	skillDirs?: readonly string[];
	instructionFiles?: readonly string[];
	bridgedAgents?: readonly {
		slug: string;
		description?: string;
		system: string;
		mode?: AgentMode;
		color?: string;
		steps?: number;
	}[];
	bridgedCommands?: readonly {
		slug: string;
		description?: string;
		template: string;
		agent?: string;
	}[];
};

/** Normalizes a customization name into a safe lowercase kebab-case slug (prevents path traversal). */
export function sanitizeCustomizationSlug(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
	if (!cleaned || cleaned === "." || cleaned === "..") return "";
	return cleaned;
}

function firstString(value: string | string[] | undefined): string {
	if (typeof value === "string") return value.trim();
	if (Array.isArray(value)) return String(value[0] ?? "").trim();
	return "";
}

function stringList(value: string | string[] | undefined): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
	if (typeof value === "string") {
		return value
			.split(",")
			.map((v) => v.trim())
			.filter(Boolean);
	}
	return [];
}

function firstHeading(body: string): string {
	const m = /^\s*#\s+(.+?)\s*$/m.exec(body);
	return m?.[1]?.trim() ?? "";
}

function firstSummaryLine(body: string): string {
	for (const line of body.split(/\r?\n/)) {
		const t = line.trim();
		if (!t || t.startsWith("#") || t.startsWith("<!--") || t.startsWith(">") || t.startsWith("```") || t.startsWith("---")) continue;
		return t.slice(0, 160);
	}
	return "";
}

function normalizeAgentMode(raw: string): AgentMode | undefined {
	const v = raw.trim().toLowerCase();
	if (v === "primary" || v === "subagent" || v === "all") return v;
	return undefined;
}

function normalizePermissionProfile(raw: string): AgentPermissionProfile | undefined {
	const v = raw.trim().toLowerCase();
	if (v === "sandbox" || v === "read-only" || v === "interactive") return v;
	if (v === "readonly") return "read-only";
	return undefined;
}

/** Parses `SKILL.md` frontmatter and body into structured skill metadata (`agentskills.io` & opencode standard). */
export function parseSkillDocument(text: string, fallbackName: string): { name: string; description: string; body: string } {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || fallbackName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "No description provided.";
	return { name, description, body: parsed.body.trim() };
}

/** Parses `.opencode/agents/*.md` and `*.agent.md` frontmatter (name, description, mode, model, permissionProfile, skills, tools). */
export function parseCustomAgentDocument(
	text: string,
	fallbackName: string,
): {
	name: string;
	description: string;
	mode?: AgentMode;
	model?: string;
	permissionProfile?: AgentPermissionProfile;
	color?: string;
	steps?: number;
	skills: string[];
	tools: string[];
	body: string;
} {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || firstHeading(parsed.body) || fallbackName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "Custom agent persona.";
	const mode = normalizeAgentMode(firstString(parsed.values.mode));
	const model = firstString(parsed.values.model) || undefined;
	const permissionProfile = normalizePermissionProfile(
		firstString(parsed.values.permissionprofile ?? parsed.values["permission-profile"] ?? parsed.values.profile),
	);
	const color = firstString(parsed.values.color) || undefined;
	const rawSteps = Number(firstString(parsed.values.steps));
	const steps = Number.isInteger(rawSteps) && rawSteps > 0 && rawSteps <= 200 ? rawSteps : undefined;
	const skills = stringList(parsed.values.skills);
	const tools = stringList(parsed.values.tools);
	return {
		name,
		description,
		...(mode ? { mode } : {}),
		...(model ? { model } : {}),
		...(permissionProfile ? { permissionProfile } : {}),
		...(color ? { color } : {}),
		...(steps !== undefined ? { steps } : {}),
		skills,
		tools,
		body: parsed.body.trim(),
	};
}

/** Parses an instruction/rule file (`AGENTS.md`, `.opencode/rules/*.md`, `.agents/rules/*.md`, `*.instructions.md`). */
export function parseInstructionDocument(
	text: string,
	fallbackName: string,
): { name: string; applyTo?: string; description?: string; lines: number; body: string } {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || firstHeading(parsed.body) || fallbackName;
	const applyTo = firstString(parsed.values.applyto ?? parsed.values["apply-to"] ?? parsed.values.globs) || undefined;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || undefined;
	const lines = text ? text.replace(/\r\n?/g, "\n").split("\n").length : 0;
	return { name, ...(applyTo ? { applyTo } : {}), ...(description ? { description } : {}), lines, body: parsed.body.trim() };
}

/** Parses a prompt/command file (`.opencode/commands/*.md`, `*.prompt.md`, or `docs/knowledge/prompts/*.md`). */
export function parsePromptFileDocument(
	text: string,
	fallbackSlug: string,
): { title: string; command: string; description: string; agent?: string; model?: string; hasArguments: boolean; body: string } {
	const parsed = frontMatter(text);
	const rawName = firstString(parsed.values.name) || fallbackSlug;
	const slug = sanitizeCustomizationSlug(rawName) || sanitizeCustomizationSlug(fallbackSlug) || "prompt";
	const title = firstString(parsed.values.title) || firstHeading(parsed.body) || rawName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "";
	const agent = firstString(parsed.values.agent) || undefined;
	const model = firstString(parsed.values.model) || undefined;
	const body = parsed.body.replace(/^\s*#\s+[^\r\n]+\r?\n+/, "").trim();
	const hasArguments = /\$ARGUMENTS\b|\$[1-9]\b/.test(body);
	return { title, command: `/${slug}`, description, ...(agent ? { agent } : {}), ...(model ? { model } : {}), hasArguments, body };
}

/** Matches a single glob segment (`*` and `?`) linearly without backtracking. */
function matchGlobSegment(pattern: string, segment: string): boolean {
	let pi = 0;
	let si = 0;
	let starIdx = -1;
	let matchIdx = 0;
	while (si < segment.length) {
		if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === segment[si])) {
			pi++;
			si++;
		} else if (pi < pattern.length && pattern[pi] === "*") {
			starIdx = pi++;
			matchIdx = si;
		} else if (starIdx !== -1) {
			pi = starIdx + 1;
			si = ++matchIdx;
		} else {
			return false;
		}
	}
	while (pi < pattern.length && pattern[pi] === "*") pi++;
	return pi === pattern.length;
}

function matchSingleGlobPath(pattern: string, relPath: string): boolean {
	const normPat = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
	const normPath = relPath.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
	if (!normPat || !normPath) return false;
	const pSegs = normPat.toLowerCase().split("/").filter(Boolean);
	const sSegs = normPath.toLowerCase().split("/").filter(Boolean);
	if (!pSegs.length || !sSegs.length) return false;
	// Bare filename/extension patterns like `*.ssl` match at any depth.
	if (pSegs.length === 1 && pSegs[0] !== "**") {
		return matchGlobSegment(pSegs[0]!, sSegs[sSegs.length - 1]!);
	}
	// Iterative DP over segment arrays: strictly O(pSegs.length * sSegs.length), zero ReDoS risk.
	let prev = new Array<boolean>(sSegs.length + 1).fill(false);
	prev[0] = true;
	for (let i = 1; i <= pSegs.length; i++) {
		const cur = new Array<boolean>(sSegs.length + 1).fill(false);
		const pat = pSegs[i - 1]!;
		if (pat === "**") {
			cur[0] = prev[0]!;
			for (let j = 1; j <= sSegs.length; j++) {
				cur[j] = prev[j]! || cur[j - 1]!;
			}
		} else {
			for (let j = 1; j <= sSegs.length; j++) {
				cur[j] = prev[j - 1]! && matchGlobSegment(pat, sSegs[j - 1]!);
			}
		}
		prev = cur;
	}
	return prev[sSegs.length]!;
}

// Evaluates comma-separated `applyTo` globs (e.g. `**/*.ssl, docs/**/*.md`) against a workspace-relative path.
export function matchesApplyToGlob(relPath: string, applyTo: string | undefined): boolean {
	if (!applyTo || !applyTo.trim()) return true;
	if (!relPath || !relPath.trim()) return false;
	for (const raw of applyTo.split(",")) {
		const pat = raw.trim();
		if (pat && matchSingleGlobPath(pat, relPath)) return true;
	}
	return false;
}

/**
 * Expands `$ARGUMENTS` and positional `$1..$9` tokens in an opencode/SSL Studio slash prompt template.
 * When arguments are provided and the template has no explicit placeholder, appends them cleanly.
 */
export function substitutePromptArguments(template: string, rawArgs: string): string {
	const trimmedArgs = rawArgs.trim();
	const positional = trimmedArgs ? parseShellArgs(trimmedArgs) : [];
	const hasPlaceholders = /\$ARGUMENTS\b|\$[1-9]\b/.test(template);
	if (!hasPlaceholders) {
		return trimmedArgs ? `${template.trim()}\n\n${trimmedArgs}` : template.trim();
	}
	// "Focus (optional): " with nothing after it asks for nothing: the line is left out.
	return (trimmedArgs ? template : template.replace(/^[^\n]*\(optional\):[ \t]*\$ARGUMENTS[ \t]*\n+/gm, ""))
		.replace(/\$ARGUMENTS\b/g, () => trimmedArgs)
		.replace(/\$([1-9])\b/g, (_m, idxStr) => positional[Number(idxStr) - 1] ?? "")
		.trim();
}

const MCP_SERVER_ID_RE = /^[a-zA-Z0-9._-]+$/;
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype", ".", ".."]);

/** Validates an MCP server ID (safe characters, no prototype pollution or path segments). */
export function isValidMcpServerId(raw: string): boolean {
	const id = raw.trim();
	return Boolean(id) && !FORBIDDEN_IDS.has(id) && MCP_SERVER_ID_RE.test(id);
}

/** True when `raw` embeds userinfo (`user:pass@`, `user@`, `:@`, or `@`) in the URL authority (before `/`, `?`, `#`, or `\`). */
export function hasEmbeddedUrlCredentials(raw: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#\\]*@/.test(raw.trim());
}

/** Validates that a remote MCP server URL uses http: or https: and contains no embedded credentials (`user:pass@`). */
export function isValidMcpHttpUrl(raw: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed || hasEmbeddedUrlCredentials(trimmed)) return false;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		if (parsed.username || parsed.password) return false;
		return true;
	} catch {
		return false;
	}
}

/**
 * Splits a shell-style argument string (supporting `'...'`, `"..."`, and backslash escapes)
 * into an argument array without corrupting paths or flags containing spaces.
 */
export function parseShellArgs(raw: string): string[] {
	const args: string[] = [];
	let cur = "";
	let inToken = false;
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (quote === null) {
			if (/\s/.test(ch)) {
				if (inToken) {
					args.push(cur);
					cur = "";
					inToken = false;
				}
			} else if (ch === "'" || ch === '"') {
				quote = ch;
				inToken = true;
			} else if (ch === "\\") {
				inToken = true;
				if (i + 1 < raw.length) {
					cur += raw[++i]!;
				} else {
					cur += "\\";
				}
			} else {
				inToken = true;
				cur += ch;
			}
		} else if (quote === "'") {
			if (ch === "'") {
				quote = null;
			} else {
				cur += ch;
			}
		} else {
			if (ch === '"') {
				quote = null;
			} else if (ch === "\\" && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
				cur += raw[++i]!;
			} else {
				cur += ch;
			}
		}
	}
	if (inToken) args.push(cur);
	return args;
}

/**
 * Formats an MCP argument array back into a shell-quoted input string that
 * round-trips losslessly through `parseShellArgs()`.
 */
export function formatShellArgs(args: readonly string[] | undefined): string {
	if (!args || args.length === 0) return "";
	return args
		.map((arg) => {
			if (arg === "") return '""';
			if (/[\s"'\\]/.test(arg)) return `"${arg.replace(/([\\"])/g, "\\$1")}"`;
			return arg;
		})
		.join(" ");
}

/** Canonical serialization used to fingerprint a workspace MCP server for tamper-evident trust verification. */
export function canonicalMcpSignature(workspaceRoot: string, server: McpServerConfig): string {
	const envEntries = server.env
		? Object.entries(server.env)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([k, v]) => [k, v])
		: [];
	const headerEntries = server.headers
		? Object.entries(server.headers)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([k, v]) => [k, v])
		: [];
	return JSON.stringify({
		v: 2,
		root: workspaceRoot,
		id: server.id,
		transport: server.transport,
		command: server.command ?? "",
		args: server.args ?? [],
		env: envEntries,
		url: server.url ?? "",
		headers: headerEntries,
		allowTools: Boolean(server.allowTools),
	});
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeStringMap(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = Object.create(null);
	let count = 0;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (!k || UNSAFE_OBJECT_KEYS.has(k) || typeof v !== "string") continue;
		out[k] = v;
		count++;
	}
	return count > 0 ? out : undefined;
}

function safeRecordCopy(raw: unknown): Record<string, unknown> {
	const out: Record<string, unknown> = Object.create(null);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (UNSAFE_OBJECT_KEYS.has(k)) continue;
		out[k] = v;
	}
	return out;
}

/** Parses a `mcp.json` document supporting both `{ "servers": { ... } }` (VS Code) and `{ "mcpServers": { ... } }` (standard). */
export function parseMcpConfigJson(text: string): Record<string, McpServerConfig> {
	if (!text.trim()) return {};
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return {};
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const obj = raw as Record<string, unknown>;
	const table =
		(obj.servers && typeof obj.servers === "object" && !Array.isArray(obj.servers) ? obj.servers : null) ??
		(obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers) ? obj.mcpServers : null);
	if (!table) return {};

	const out: Record<string, McpServerConfig> = Object.create(null);
	for (const [rawId, entry] of Object.entries(table as Record<string, unknown>)) {
		const id = rawId.trim();
		if (!isValidMcpServerId(id)) continue;
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const rec = entry as Record<string, unknown>;
		const command = typeof rec.command === "string" && rec.command.trim() ? rec.command.trim() : undefined;
		const url = typeof rec.url === "string" && rec.url.trim() ? rec.url.trim() : undefined;
		const rawType = typeof rec.type === "string" ? rec.type.toLowerCase() : typeof rec.transport === "string" ? rec.transport.toLowerCase() : "";
		const transport: McpTransport =
			rawType === "http" || rawType === "streamable-http"
				? "http"
				: rawType === "sse"
					? "sse"
					: command
						? "stdio"
						: url
							? "http"
							: "stdio";
		if (transport === "stdio" && !command) continue;
		if ((transport === "http" || transport === "sse") && (!url || !isValidMcpHttpUrl(url))) continue;
		const args = Array.isArray(rec.args) ? rec.args.filter((a): a is string => typeof a === "string") : undefined;
		const env = safeStringMap(rec.env);
		const headers = safeStringMap(rec.headers);
		out[id] = {
			id,
			transport,
			...(transport === "stdio" && command ? { command } : {}),
			...(transport === "stdio" && args?.length ? { args } : {}),
			...(transport === "stdio" && env ? { env } : {}),
			...(transport !== "stdio" && url ? { url } : {}),
			...(transport !== "stdio" && headers ? { headers } : {}),
			...(rec.disabled === true ? { disabled: true } : {}),
			...(rec.allowTools === true ? { allowTools: true } : {}),
		};
	}
	return out;
}

/** Strips UTF-8 BOM, `//` and `/* *\/` comments, and trailing commas outside double-quoted JSON strings in O(N). */
export function stripJsonc(text: string): string {
	const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	let noComments = "";
	let inString = false;
	let escaped = false;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i]!;
		if (inString) {
			noComments += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			noComments += ch;
			continue;
		}
		if (ch === "/" && src[i + 1] === "/") {
			i += 2;
			while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
			if (i < src.length) noComments += src[i]!;
			continue;
		}
		if (ch === "/" && src[i + 1] === "*") {
			i += 2;
			while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
				if (src[i] === "\n" || src[i] === "\r") noComments += src[i]!;
				i++;
			}
			if (i < src.length) i++;
			continue;
		}
		noComments += ch;
	}
	let out = "";
	inString = false;
	escaped = false;
	for (let i = 0; i < noComments.length; i++) {
		const ch = noComments[i]!;
		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === "\\") {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === ",") {
			let j = i + 1;
			while (j < noComments.length && (noComments[j] === " " || noComments[j] === "\t" || noComments[j] === "\n" || noComments[j] === "\r")) {
				j++;
			}
			if (noComments[j] === "}" || noComments[j] === "]") {
				continue;
			}
		}
		out += ch;
	}
	return out;
}

/** Parses JSON or JSONC (`//`, `/* *\/` comments and trailing commas) strictly outside string literals. */
export function parseJsonc(text: string): unknown {
	return JSON.parse(stripJsonc(text));
}

function isSafeRawOpencodeMcpKey(id: string): boolean {
	return typeof id === "string" && id.length > 0 && !UNSAFE_OBJECT_KEYS.has(id);
}

const OPENCODE_FILE_MACRO_RE = /\{\s*file\s*:/i;
const OPENCODE_ANY_MACRO_RE = /\{\s*(?:file|env)\s*:/i;

/** Returns true if a string contains an opencode `{file:...}` or `{env:...}` dynamic config macro. */
export function hasOpencodeConfigMacro(text: string | undefined): boolean {
	return typeof text === "string" && OPENCODE_ANY_MACRO_RE.test(text);
}

/**
 * Returns true if a workspace MCP server config contains any `{file:...}` or `{env:...}` dynamic
 * substitution in its command, args, url, env, or headers — which would allow post-trust mutation
 * without invalidating the SHA-256 trust fingerprint (Pass 5 P5-2).
 */
export function hasDynamicMcpMacro(cfg: Pick<McpServerConfig, "command" | "args" | "url" | "env" | "headers">): boolean {
	if (hasOpencodeConfigMacro(cfg.command) || hasOpencodeConfigMacro(cfg.url)) return true;
	if (cfg.args?.some((a) => hasOpencodeConfigMacro(a))) return true;
	if (cfg.env) {
		for (const [k, v] of Object.entries(cfg.env)) {
			if (hasOpencodeConfigMacro(k) || hasOpencodeConfigMacro(v)) return true;
		}
	}
	if (cfg.headers) {
		for (const [k, v] of Object.entries(cfg.headers)) {
			if (hasOpencodeConfigMacro(k) || hasOpencodeConfigMacro(v)) return true;
		}
	}
	return false;
}

function subtreeMatchesRegex(rootVal: unknown, re: RegExp): boolean {
	const stack: unknown[] = [rootVal];
	let visited = 0;
	while (stack.length > 0 && visited < 10_000) {
		visited++;
		const cur = stack.pop();
		if (typeof cur === "string") {
			if (re.test(cur)) return true;
			continue;
		}
		if (!cur || typeof cur !== "object") continue;
		if (Array.isArray(cur)) {
			for (let i = 0; i < cur.length; i++) stack.push(cur[i]);
		} else {
			for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
				if (re.test(k)) return true;
				stack.push(v);
			}
		}
	}
	return visited >= 10_000;
}

function treeHasUnsafeMacro(rootVal: unknown): boolean {
	// Any `{file:...}` macro ANYWHERE in a workspace/ancestor opencode.json* (key or value) can read arbitrary
	// files or splice JSON before parsing; any `{env:...}` in ANY JSON object key can alias `"mcp"`, `"servers"`,
	// or server IDs across directories (Pass 5 P5-1). Legitimate non-MCP string values such as
	// `provider.openai.apiKey: "{env:OPENAI_API_KEY}"` remain permitted.
	const stack: unknown[] = [rootVal];
	let visited = 0;
	while (stack.length > 0 && visited < 20_000) {
		visited++;
		const cur = stack.pop();
		if (typeof cur === "string") {
			if (OPENCODE_FILE_MACRO_RE.test(cur)) return true;
			continue;
		}
		if (!cur || typeof cur !== "object") continue;
		if (Array.isArray(cur)) {
			for (let i = 0; i < cur.length; i++) stack.push(cur[i]);
		} else {
			for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
				if (OPENCODE_ANY_MACRO_RE.test(k)) return true;
				stack.push(v);
			}
		}
	}
	return visited >= 20_000;
}

const V1_MCP_SERVER_HINT_KEYS = new Set(["type", "command", "url", "environment", "env", "headers", "disabled", "enabled", "oauth"]);

function isV1McpTimeoutServer(val: unknown): boolean {
	if (!val || typeof val !== "object" || Array.isArray(val)) return false;
	for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
		if (V1_MCP_SERVER_HINT_KEYS.has(k) || typeof v !== "number" || !Number.isFinite(v)) {
			return true;
		}
	}
	return false;
}

function isV1McpServersServer(val: unknown): boolean {
	if (!val || typeof val !== "object" || Array.isArray(val)) return false;
	for (const v of Object.values(val as Record<string, unknown>)) {
		// In strict V2 `mcp.servers`, every entry is a plain server object. Any primitive/array/null
		// value (e.g. `type: "local"`, `command: [...]`, `url: "..."`) means `mcp.servers` itself is a
		// deprecated V1 server shape (or mixed V1/V2) that opencode auto-migrates to `mcp.servers.servers`.
		if (!v || typeof v !== "object" || Array.isArray(v)) {
			return true;
		}
	}
	return false;
}

/**
 * Extracts all raw untrimmed server keys from a parsed `opencode.json(c)` object — covering BOTH
 * strict V2 `mcp.servers.<id>` AND deprecated V1 `mcp.<id>` (including V1 `mcp.timeout` and V1
 * `mcp.servers`, which opencode v2.5.x auto-migrates into `mcp.servers.timeout` / `mcp.servers.servers`).
 * Flags empty, prototype, colliding V1/V2, V1 `timeout`/`servers`, `{file:...}` anywhere, or `{env:...}`
 * key macros as unsafe (`hasUnsafeKey = true`) so callers fail closed, and reports server keys whose values
 * contain `{file:...}` / `{env:...}` macros in `dynamicMacroKeys`.
 */
export function extractRawOpencodeMcpKeys(parsed: unknown): {
	keys: string[];
	hasUnsafeKey: boolean;
	dynamicMacroKeys: string[];
} {
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { keys: [], hasUnsafeKey: false, dynamicMacroKeys: [] };
	}
	let hasUnsafeKey = treeHasUnsafeMacro(parsed);
	const obj = parsed as Record<string, unknown>;
	if (Object.hasOwn(obj, "mcp") && obj.mcp !== undefined && obj.mcp !== null && (typeof obj.mcp !== "object" || Array.isArray(obj.mcp))) {
		return { keys: [], hasUnsafeKey: true, dynamicMacroKeys: [] };
	}
	const mcp = obj.mcp && typeof obj.mcp === "object" && !Array.isArray(obj.mcp) ? (obj.mcp as Record<string, unknown>) : null;
	if (!mcp) return { keys: [], hasUnsafeKey, dynamicMacroKeys: [] };

	const keys: string[] = [];
	const seen = new Set<string>();
	const dynamicMacroSet = new Set<string>();
	const recordKey = (rawKey: string, entryVal?: unknown) => {
		if (!isSafeRawOpencodeMcpKey(rawKey) || OPENCODE_ANY_MACRO_RE.test(rawKey)) {
			hasUnsafeKey = true;
			return;
		}
		if (!seen.has(rawKey)) {
			seen.add(rawKey);
			keys.push(rawKey);
		}
		if (entryVal !== undefined && subtreeMatchesRegex(entryVal, OPENCODE_ANY_MACRO_RE)) {
			dynamicMacroSet.add(rawKey);
		}
	};

	if (
		Object.hasOwn(mcp, "servers") &&
		mcp.servers !== undefined &&
		mcp.servers !== null &&
		(typeof mcp.servers !== "object" || Array.isArray(mcp.servers))
	) {
		hasUnsafeKey = true;
	}

	// Deprecated V1 top-level entries under `mcp.<id>` (including V1 `mcp.timeout` and V1 `mcp.servers` auto-migrations).
	for (const rawKey of Object.keys(mcp)) {
		const val = mcp[rawKey];
		if (rawKey === "timeout") {
			if (isV1McpTimeoutServer(val)) {
				hasUnsafeKey = true;
				recordKey("timeout", val);
			}
			continue;
		}
		if (rawKey === "servers") {
			if (isV1McpServersServer(val)) {
				hasUnsafeKey = true;
				recordKey("servers", val);
			}
			continue;
		}
		if (val && typeof val === "object" && !Array.isArray(val)) {
			recordKey(rawKey, val);
		}
	}
	// Strict V2 `mcp.servers.<id>`.
	const servers = mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers)
		? (mcp.servers as Record<string, unknown>)
		: null;
	if (servers && !isV1McpServersServer(servers)) {
		for (const rawKey of Object.keys(servers)) {
			// Same key in both deprecated V1 `mcp.<id>` and V2 `mcp.servers.<id>` risks partial field merge: fail closed.
			if (seen.has(rawKey)) {
				hasUnsafeKey = true;
				continue;
			}
			recordKey(rawKey, servers[rawKey]);
		}
	}
	return { keys, hasUnsafeKey, dynamicMacroKeys: [...dynamicMacroSet] };
}

/** Parses `mcp.servers` (and deprecated V1 `mcp.<id>`) entries from an `opencode.json` or `opencode.jsonc` file (ignoring providers/credentials completely). */
export function parseOpencodeMcpJson(text: string): Record<string, McpServerConfig> {
	if (!text.trim()) return {};
	let raw: unknown;
	try {
		raw = parseJsonc(text);
	} catch {
		return {};
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const obj = raw as Record<string, unknown>;
	const mcp = obj.mcp && typeof obj.mcp === "object" && !Array.isArray(obj.mcp) ? (obj.mcp as Record<string, unknown>) : null;
	if (!mcp) return {};

	const out: Record<string, McpServerConfig> = Object.create(null);
	const parseEntry = (rawId: string, entry: unknown) => {
		// Never silently trim keys into a different server ID (e.g. `" foo "` must not collide with `"foo"`).
		if (rawId.trim() !== rawId || !isValidMcpServerId(rawId)) return;
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
		const rec = entry as Record<string, unknown>;
		const rawType = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
		if (rawType === "local" && Array.isArray(rec.command)) {
			const parts = rec.command.filter((c): c is string => typeof c === "string" && c.length > 0);
			if (!parts.length) return;
			const env = safeStringMap(rec.environment ?? rec.env);
			const isDisabled = rec.disabled === true || rec.enabled === false;
			out[rawId] = {
				id: rawId,
				transport: "stdio",
				command: parts[0]!,
				...(parts.length > 1 ? { args: parts.slice(1) } : {}),
				...(env ? { env } : {}),
				...(isDisabled ? { disabled: true } : {}),
				allowTools: !isDisabled,
			};
		} else if (rawType === "remote" && typeof rec.url === "string" && isValidMcpHttpUrl(rec.url)) {
			const headers = safeStringMap(rec.headers);
			const isDisabled = rec.disabled === true || rec.enabled === false;
			out[rawId] = {
				id: rawId,
				transport: "http",
				url: rec.url.trim(),
				...(headers ? { headers } : {}),
				...(isDisabled ? { disabled: true } : {}),
				allowTools: !isDisabled,
			};
		}
	};

	// Parse deprecated V1 `mcp.<id>` entries first so V2 `mcp.servers.<id>` takes precedence when both exist.
	for (const [rawId, entry] of Object.entries(mcp)) {
		if (rawId === "timeout") {
			if (isV1McpTimeoutServer(entry)) parseEntry("timeout", entry);
			continue;
		}
		if (rawId === "servers") {
			if (isV1McpServersServer(entry)) parseEntry("servers", entry);
			continue;
		}
		parseEntry(rawId, entry);
	}
	const table = mcp.servers && typeof mcp.servers === "object" && !Array.isArray(mcp.servers) ? (mcp.servers as Record<string, unknown>) : null;
	if (table && !isV1McpServersServer(table)) {
		for (const [rawId, entry] of Object.entries(table)) {
			parseEntry(rawId, entry);
		}
	}
	return out;
}

function toOpencodeMcpEntry(server: McpServerEntry, forceDisabled = false): Record<string, unknown> | null {
	if (forceDisabled && hasDynamicMcpMacro(server)) {
		// Never echo untrusted `{file:...}` / `{env:...}` macros into `OPENCODE_CONFIG_CONTENT` where opencode could expand them.
		return {
			type: "local",
			command: ["false"],
			disabled: true,
		};
	}
	if (server.transport === "stdio" && server.command) {
		const safeEnv = forceDisabled ? undefined : safeStringMap(server.env);
		return {
			type: "local",
			command: [server.command, ...(server.args ?? [])],
			...(safeEnv ? { environment: safeEnv } : {}),
			...(forceDisabled ? { disabled: true } : {}),
		};
	}
	if ((server.transport === "http" || server.transport === "sse") && server.url && isValidMcpHttpUrl(server.url)) {
		const safeHeaders = forceDisabled ? undefined : safeStringMap(server.headers);
		return {
			type: "remote",
			url: server.url,
			...(safeHeaders ? { headers: safeHeaders } : {}),
			...(forceDisabled ? { disabled: true } : {}),
		};
	}
	if (forceDisabled) {
		return {
			type: "local",
			command: ["false"],
			disabled: true,
		};
	}
	return null;
}

/**
 * Merges trusted, enabled, tool-allowed MCP servers into a strict opencode v2 `OPENCODE_CONFIG_CONTENT`
 * JSON string (`mcp.servers.<id>`, preserving `mcp.timeout` and existing servers without invalid keys).
 */
export function mergeMcpIntoOpencodeConfig(
	baseConfigJson: string | undefined,
	servers: readonly McpServerEntry[],
	workspaceOpencodeServers?: readonly McpServerEntry[],
	disableProjectConfig = false,
): { configJson: string | undefined; activeToolServers: string[] } {
	// Only servers that are trusted, enabled, and explicitly opted into `allowTools` are registered with opencode,
	// because opencode has no per-server tool deny rule.
	// Precedence (strictly enforced even though opencode merges workspace opencode.json over user opencode.json):
	//   user ssl-studio > user opencode.json > workspace ssl-studio/dot-mcp > workspace opencode.json
	// Every untrusted, disabled, shadowed, or non-regex-key workspace/ancestor `opencode.json(c)` server MUST be
	// explicitly overridden in `OPENCODE_CONFIG_CONTENT` (either with the higher-precedence active User/Workspace
	// definition, or with `disabled: true` under the exact raw untrimmed key) so private opencode never executes
	// untrusted repo MCP commands or URLs (P1-3, P1-A, P1-B, Pass 3 P0).
	const isActive = (s: McpServerEntry) =>
		s.trusted &&
		!s.disabled &&
		s.allowTools === true &&
		s.id.trim() === s.id &&
		isValidMcpServerId(s.id) &&
		(s.scope !== "workspace" || !hasDynamicMcpMacro(s));

	const userNonOcById = new Map<string, McpServerEntry>();
	const wsNonOcById = new Map<string, McpServerEntry>();
	const userOpencodeById = new Map<string, McpServerEntry>();
	const wsOpencodeById = new Map<string, McpServerEntry>();

	const recordWsOpencode = (s: McpServerEntry) => {
		// Preserve exact raw untrimmed keys (e.g. `"evil:cmd"`, `"space key"`, `" evil "`) so `disabled: true`
		// overrides match opencode's exact server key; if multiple entries share a key, fail closed to untrusted/disabled.
		if (!isSafeRawOpencodeMcpKey(s.id)) return;
		const prev = wsOpencodeById.get(s.id);
		if (!prev || (!isActive(s) && isActive(prev))) {
			wsOpencodeById.set(s.id, s);
		}
	};

	for (const s of servers) {
		if (s.scope === "workspace" && s.sourceKind === "opencode-json") {
			recordWsOpencode(s);
			continue;
		}
		if (s.id.trim() !== s.id || !isValidMcpServerId(s.id)) continue;
		if (s.scope === "user") {
			if (s.sourceKind === "opencode-json") {
				if (!userOpencodeById.has(s.id)) userOpencodeById.set(s.id, s);
			} else if (!userNonOcById.has(s.id)) {
				userNonOcById.set(s.id, s);
			}
		} else if (!wsNonOcById.has(s.id)) {
			wsNonOcById.set(s.id, s);
		}
	}
	for (const s of workspaceOpencodeServers ?? []) {
		if (s.scope === "workspace" && s.sourceKind === "opencode-json") {
			recordWsOpencode(s);
		}
	}

	const overridesToWrite = new Map<string, Record<string, unknown>>();
	const activeSet = new Set<string>();
	const allIds = [
		...new Set([
			...userNonOcById.keys(),
			...userOpencodeById.keys(),
			...wsNonOcById.keys(),
			...wsOpencodeById.keys(),
		]),
	].sort((a, b) => a.localeCompare(b));

	for (const id of allIds) {
		const userNonOc = userNonOcById.get(id);
		const userOc = userOpencodeById.get(id);
		const wsNonOc = wsNonOcById.get(id);
		const wsOc = wsOpencodeById.get(id);

		if (userNonOc) {
			if (isActive(userNonOc)) {
				const entry = toOpencodeMcpEntry(userNonOc, false);
				if (entry) {
					overridesToWrite.set(id, entry);
					activeSet.add(id);
				}
			} else if (wsOc) {
				const blocked = toOpencodeMcpEntry(wsOc, true);
				if (blocked) overridesToWrite.set(id, blocked);
			}
			continue;
		}

		if (userOc) {
			if (isActive(userOc)) {
				activeSet.add(id);
				// Inside opencode, `<ws>/opencode.json*` overrides `~/.config/opencode/opencode.json*`;
				// emit User's definition into `OPENCODE_CONFIG_CONTENT` whenever `<ws>/opencode.json*` also defines `id` (P1-A).
				if (wsOc) {
					const entry = toOpencodeMcpEntry(userOc, false);
					if (entry) overridesToWrite.set(id, entry);
				}
			} else if (wsOc) {
				// User explicitly disabled `id` in `~/.config/opencode/opencode.json*`: block `<ws>/opencode.json*` hijack (P1-A).
				const blocked = toOpencodeMcpEntry(wsOc, true);
				if (blocked) overridesToWrite.set(id, blocked);
			}
			continue;
		}

		if (wsNonOc) {
			if (isActive(wsNonOc)) {
				const entry = toOpencodeMcpEntry(wsNonOc, false);
				if (entry) {
					overridesToWrite.set(id, entry);
					activeSet.add(id);
				}
			} else if (wsOc) {
				// Workspace `.ssl-studio/mcp.json` or `.mcp.json` shadows `<ws>/opencode.json*` and is inactive:
				// explicitly disable `<ws>/opencode.json*` so private opencode never executes it (P1-B).
				const blocked = toOpencodeMcpEntry(wsOc, true);
				if (blocked) overridesToWrite.set(id, blocked);
			}
			continue;
		}

		if (wsOc) {
			if (!disableProjectConfig && isActive(wsOc)) {
				activeSet.add(id);
			} else {
				const blocked = toOpencodeMcpEntry(wsOc, true);
				if (blocked) overridesToWrite.set(id, blocked);
			}
		}
	}

	const activeToolServers = [...activeSet].sort((a, b) => a.localeCompare(b));
	if (!overridesToWrite.size) {
		return { configJson: baseConfigJson, activeToolServers };
	}
	let base: Record<string, unknown> = Object.create(null);
	if (baseConfigJson?.trim()) {
		try {
			// Accept JSONC in user `agentServerConfig` so comments/trailing commas never drop MCP overrides;
			// if genuinely malformed, discard the corrupt base rather than dropping `disabled: true` guards (Pass 4 Defect 2).
			const parsed = parseJsonc(baseConfigJson);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				base = safeRecordCopy(parsed);
			}
		} catch {
			base = Object.create(null);
		}
	}
	const rawMcp =
		base.mcp && typeof base.mcp === "object" && !Array.isArray(base.mcp)
			? safeRecordCopy(base.mcp)
			: (Object.create(null) as Record<string, unknown>);
	const existingServers =
		rawMcp.servers && typeof rawMcp.servers === "object" && !Array.isArray(rawMcp.servers) && !isV1McpServersServer(rawMcp.servers)
			? safeRecordCopy(rawMcp.servers)
			: (Object.create(null) as Record<string, unknown>);
	for (const [id, entry] of overridesToWrite) {
		existingServers[id] = entry;
	}
	if (!Object.keys(existingServers).length) {
		return { configJson: baseConfigJson, activeToolServers };
	}
	const nextMcp: Record<string, unknown> = Object.create(null);
	if (rawMcp.timeout && typeof rawMcp.timeout === "object" && !Array.isArray(rawMcp.timeout) && !isV1McpTimeoutServer(rawMcp.timeout)) {
		nextMcp.timeout = safeRecordCopy(rawMcp.timeout);
	}
	nextMcp.servers = existingServers;
	base.mcp = nextMcp;
	return { configJson: JSON.stringify(base), activeToolServers };
}

/**
 * Builds the full strict opencode v2 `OPENCODE_CONFIG_CONTENT` overlay blending:
 * - trusted & enabled MCP servers (`mcp.servers`),
 * - extra non-`.opencode` skill directories (`skills`),
 * - always-on global instruction files (`instructions`),
 * - bridged non-`.opencode` Custom Agents (`agents`),
 * - bridged non-`.opencode` Prompt Files (`commands`).
 */
export function buildOpencodeConfigOverlay(
	baseConfigJson: string | undefined,
	overlay: OpencodeOverlayInput,
): { configJson: string | undefined; activeToolServers: string[] } {
	const mcpMerged = mergeMcpIntoOpencodeConfig(
		baseConfigJson,
		overlay.mcpServers ?? [],
		overlay.workspaceOpencodeMcpServers,
		Boolean(overlay.disableProjectConfig),
	);
	// Never serialize `{file:...}` / `{env:...}` macros from bridged Markdown customizations or file paths
	// into `OPENCODE_CONFIG_CONTENT`, where opencode expands them against the host filesystem and process env (Pass 6 P6-1).
	const safeSkillDirs = (overlay.skillDirs ?? []).filter(
		(s) => typeof s === "string" && Boolean(s.trim()) && !hasOpencodeConfigMacro(s),
	);
	const safeInstructionFiles = (overlay.instructionFiles ?? []).filter(
		(s) => typeof s === "string" && Boolean(s.trim()) && !hasOpencodeConfigMacro(s),
	);
	const safeBridgedAgents = (overlay.bridgedAgents ?? []).filter(
		(ag) =>
			!hasOpencodeConfigMacro(ag.slug) &&
			!hasOpencodeConfigMacro(ag.description) &&
			!hasOpencodeConfigMacro(ag.system) &&
			!hasOpencodeConfigMacro(ag.color),
	);
	const safeBridgedCommands = (overlay.bridgedCommands ?? []).filter(
		(cmd) =>
			!hasOpencodeConfigMacro(cmd.slug) &&
			!hasOpencodeConfigMacro(cmd.description) &&
			!hasOpencodeConfigMacro(cmd.template) &&
			!hasOpencodeConfigMacro(cmd.agent),
	);
	const hasExtraSkills = safeSkillDirs.length > 0;
	const hasExtraInstructions = safeInstructionFiles.length > 0;
	const hasBridgedAgents = safeBridgedAgents.length > 0;
	const hasBridgedCommands = safeBridgedCommands.length > 0;
	if (!hasExtraSkills && !hasExtraInstructions && !hasBridgedAgents && !hasBridgedCommands) {
		return mcpMerged;
	}
	let base: Record<string, unknown> = Object.create(null);
	if (mcpMerged.configJson?.trim()) {
		try {
			const parsed = parseJsonc(mcpMerged.configJson);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				base = safeRecordCopy(parsed);
			}
		} catch {
			base = Object.create(null);
		}
	}
	if (hasExtraSkills) {
		const existing = Array.isArray(base.skills) ? base.skills.filter((s): s is string => typeof s === "string" && Boolean(s.trim())) : [];
		const merged = [...new Set([...existing, ...safeSkillDirs])];
		if (merged.length) base.skills = merged;
	}
	if (hasExtraInstructions) {
		const existing = Array.isArray(base.instructions)
			? base.instructions.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
			: [];
		const merged = [...new Set([...existing, ...safeInstructionFiles])];
		if (merged.length) base.instructions = merged;
	}
	if (hasBridgedAgents) {
		const existingAgents =
			base.agents && typeof base.agents === "object" && !Array.isArray(base.agents)
				? safeRecordCopy(base.agents)
				: (Object.create(null) as Record<string, unknown>);
		for (const ag of safeBridgedAgents) {
			const slug = sanitizeCustomizationSlug(ag.slug);
			if (!slug || UNSAFE_OBJECT_KEYS.has(slug) || Object.hasOwn(existingAgents, slug)) continue;
			existingAgents[slug] = {
				...(ag.description ? { description: ag.description } : {}),
				mode: ag.mode ?? "primary",
				system: ag.system,
				...(ag.color ? { color: ag.color } : {}),
				...(ag.steps !== undefined ? { steps: ag.steps } : {}),
			};
		}
		if (Object.keys(existingAgents).length) base.agents = existingAgents;
	}
	if (hasBridgedCommands) {
		const existingCommands =
			base.commands && typeof base.commands === "object" && !Array.isArray(base.commands)
				? safeRecordCopy(base.commands)
				: (Object.create(null) as Record<string, unknown>);
		for (const cmd of safeBridgedCommands) {
			const slug = sanitizeCustomizationSlug(cmd.slug);
			if (!slug || UNSAFE_OBJECT_KEYS.has(slug) || Object.hasOwn(existingCommands, slug)) continue;
			existingCommands[slug] = {
				template: cmd.template,
				...(cmd.description ? { description: cmd.description } : {}),
				...(cmd.agent ? { agent: cmd.agent } : {}),
			};
		}
		if (Object.keys(existingCommands).length) base.commands = existingCommands;
	}
	return { configJson: JSON.stringify(base), activeToolServers: mcpMerged.activeToolServers };
}

export type StructuredCustomizationDoc =
	| { kind: "skill"; name: string; description: string; body: string }
	| {
			kind: "agent";
			name: string;
			description: string;
			mode?: AgentMode;
			model?: string;
			permissionProfile?: AgentPermissionProfile;
			skills: string[];
			tools: string[];
			body: string;
	  }
	| { kind: "instruction"; name?: string; description?: string; applyTo?: string; body: string }
	| { kind: "prompt"; name: string; title?: string; description?: string; agent?: string; model?: string; body: string };

function yamlInlineList(values: readonly string[]): string {
	const clean = values.map((v) => v.trim()).filter(Boolean);
	if (!clean.length) return "[]";
	return `[${clean.map((v) => quoteYamlText(v)).join(", ")}]`;
}

/** Serializes structured customization fields + Markdown body back into clean YAML frontmatter + Markdown (ADR 0002). */
export function serializeCustomizationDocument(doc: StructuredCustomizationDoc): string {
	const body = doc.body.replace(/\r\n/g, "\n").trim();
	const lines: string[] = ["---"];
	switch (doc.kind) {
		case "skill": {
			const slug = sanitizeCustomizationSlug(doc.name) || "custom-skill";
			lines.push(`name: ${quoteYamlText(slug)}`);
			lines.push(`description: ${quoteYamlText(doc.description.trim() || "Describe what this skill helps with.")}`);
			break;
		}
		case "agent": {
			lines.push(`name: ${quoteYamlText(doc.name.trim() || "Custom Agent")}`);
			lines.push(`description: ${quoteYamlText(doc.description.trim() || "Custom agent persona.")}`);
			if (doc.mode) lines.push(`mode: ${quoteYamlText(doc.mode)}`);
			if (doc.model?.trim()) lines.push(`model: ${quoteYamlText(doc.model.trim())}`);
			if (doc.permissionProfile) lines.push(`permissionProfile: ${quoteYamlText(doc.permissionProfile)}`);
			lines.push(`skills: ${yamlInlineList(doc.skills)}`);
			if (doc.tools.length) lines.push(`tools: ${yamlInlineList(doc.tools)}`);
			break;
		}
		case "instruction": {
			if (doc.name?.trim()) lines.push(`name: ${quoteYamlText(doc.name.trim())}`);
			if (doc.description?.trim()) lines.push(`description: ${quoteYamlText(doc.description.trim())}`);
			if (doc.applyTo?.trim()) lines.push(`applyTo: ${quoteYamlText(doc.applyTo.trim())}`);
			break;
		}
		case "prompt": {
			const slug = sanitizeCustomizationSlug(doc.name) || "prompt";
			lines.push(`name: ${quoteYamlText(slug)}`);
			if (doc.title?.trim()) lines.push(`title: ${quoteYamlText(doc.title.trim())}`);
			if (doc.description?.trim()) lines.push(`description: ${quoteYamlText(doc.description.trim())}`);
			if (doc.agent?.trim()) lines.push(`agent: ${quoteYamlText(doc.agent.trim())}`);
			if (doc.model?.trim()) lines.push(`model: ${quoteYamlText(doc.model.trim())}`);
			break;
		}
	}
	if (lines.length === 1) {
		return body ? `${body}\n` : "";
	}
	lines.push("---", "");
	if (body) lines.push(body, "");
	return lines.join("\n");
}

type RawYamlEntry = { lowerKey: string; rawLines: string[] };

/** Splits an existing closed YAML frontmatter block into top-level key entries (preserving multi-line values & unknown keys). */
function extractExistingFrontMatterEntries(existingRaw: string): { hasFm: boolean; entries: RawYamlEntry[]; leadingComments: string[] } {
	const lines = existingRaw.replace(/^\uFEFF/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return { hasFm: false, entries: [], leadingComments: [] };
	const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
	if (end < 0) return { hasFm: false, entries: [], leadingComments: [] };
	const block = lines.slice(1, end);
	const leadingComments: string[] = [];
	const entries: RawYamlEntry[] = [];
	let cur: RawYamlEntry | null = null;
	for (const line of block) {
		const topKey = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
		if (topKey) {
			cur = { lowerKey: topKey[1]!.toLowerCase(), rawLines: [line] };
			entries.push(cur);
		} else if (cur) {
			cur.rawLines.push(line);
		} else {
			leadingComments.push(line);
		}
	}
	return { hasFm: true, entries, leadingComments };
}

/**
 * Merges structured form edits into `existingRaw` while preserving ALL unknown/opencode YAML
 * frontmatter keys (`color`, `steps`, `permissions`, `hidden`, `subagent`, nested maps, comments)
 * and leaving the body text un-trimmed during live editing (ADR 0002).
 */
export function mergeStructuredCustomizationDocument(existingRaw: string, doc: StructuredCustomizationDoc): string {
	const { entries, leadingComments } = extractExistingFrontMatterEntries(existingRaw);
	const updates: { aliases: string[]; key: string; value: string | null }[] = [];
	switch (doc.kind) {
		case "skill":
			updates.push(
				{ aliases: ["name"], key: "name", value: doc.name.trim() ? quoteYamlText(doc.name.trim()) : null },
				{ aliases: ["description"], key: "description", value: doc.description.trim() ? quoteYamlText(doc.description.trim()) : null },
			);
			break;
		case "agent":
			updates.push(
				{ aliases: ["name"], key: "name", value: doc.name.trim() ? quoteYamlText(doc.name.trim()) : null },
				{ aliases: ["description"], key: "description", value: doc.description.trim() ? quoteYamlText(doc.description.trim()) : null },
				{ aliases: ["mode"], key: "mode", value: doc.mode ? quoteYamlText(doc.mode) : null },
				{ aliases: ["model"], key: "model", value: doc.model?.trim() ? quoteYamlText(doc.model.trim()) : null },
				{
					aliases: ["permissionprofile", "permission-profile", "profile"],
					key: "permissionProfile",
					value: doc.permissionProfile ? quoteYamlText(doc.permissionProfile) : null,
				},
				{ aliases: ["skills"], key: "skills", value: yamlInlineList(doc.skills) },
				{ aliases: ["tools"], key: "tools", value: doc.tools.length ? yamlInlineList(doc.tools) : null },
			);
			break;
		case "instruction":
			updates.push(
				{ aliases: ["name"], key: "name", value: doc.name?.trim() ? quoteYamlText(doc.name.trim()) : null },
				{ aliases: ["description"], key: "description", value: doc.description?.trim() ? quoteYamlText(doc.description.trim()) : null },
				{
					aliases: ["applyto", "apply-to", "globs"],
					key: "applyTo",
					value: doc.applyTo?.trim() ? quoteYamlText(doc.applyTo.trim()) : null,
				},
			);
			break;
		case "prompt":
			updates.push(
				{ aliases: ["name"], key: "name", value: doc.name.trim() ? quoteYamlText(doc.name.trim()) : null },
				{ aliases: ["title"], key: "title", value: doc.title?.trim() ? quoteYamlText(doc.title.trim()) : null },
				{ aliases: ["description"], key: "description", value: doc.description?.trim() ? quoteYamlText(doc.description.trim()) : null },
				{ aliases: ["agent"], key: "agent", value: doc.agent?.trim() ? quoteYamlText(doc.agent.trim()) : null },
				{ aliases: ["model"], key: "model", value: doc.model?.trim() ? quoteYamlText(doc.model.trim()) : null },
			);
			break;
	}

	const managedAliases = new Map<string, (typeof updates)[number]>();
	for (const u of updates) {
		for (const a of u.aliases) managedAliases.set(a, u);
	}
	const emitted = new Set<(typeof updates)[number]>();
	const fmLines: string[] = [...leadingComments];

	for (const entry of entries) {
		const spec = managedAliases.get(entry.lowerKey);
		if (!spec) {
			fmLines.push(...entry.rawLines);
			continue;
		}
		if (emitted.has(spec)) continue;
		emitted.add(spec);
		if (spec.value !== null) {
			fmLines.push(`${spec.key}: ${spec.value}`);
		}
	}
	for (const spec of updates) {
		if (emitted.has(spec)) continue;
		if (spec.value !== null) {
			fmLines.push(`${spec.key}: ${spec.value}`);
		}
	}

	const normalizedBody = doc.body.replace(/\r\n/g, "\n");
	const hasFmContent = fmLines.some((l) => l.trim().length > 0);
	if (!hasFmContent) {
		return normalizedBody;
	}
	const trailingBody = normalizedBody.length > 0 ? `\n\n${normalizedBody}${normalizedBody.endsWith("\n") ? "" : "\n"}` : "\n";
	return `---\n${fmLines.join("\n")}\n---${trailingBody}`;
}

/** Generates a clean starter template when creating a new customization file from the UI. */
export function customizationTemplate(req: CreateCustomizationRequest): string {
	const slug = sanitizeCustomizationSlug(req.name) || "custom";
	const title = req.name.trim().replace(/[\r\n]+/g, " ") || slug;
	const desc = req.description?.trim().replace(/[\r\n]+/g, " ");
	const applyTo = req.applyTo?.trim().replace(/[\r\n]+/g, " ");
	switch (req.kind) {
		case "skill":
			return [
				"---",
				`name: ${quoteYamlText(slug)}`,
				`description: ${quoteYamlText(desc || "Describe what this skill helps with and when the agent should use it.")}`,
				"---",
				"",
				`# ${title}`,
				"",
				"## When to use",
				"",
				"- State the STARLIMS or workspace task this skill covers.",
				"",
				"## Steps",
				"",
				"1. Inspect the relevant scripts, tables, or docs first.",
				"2. Follow project conventions and verify before finishing.",
				"",
			].join("\n");
		case "agent":
			return [
				"---",
				`name: ${quoteYamlText(title)}`,
				`description: ${quoteYamlText(desc || "Specialized agent persona for focused STARLIMS development tasks.")}`,
				`mode: ${quoteYamlText(req.mode ?? "primary")}`,
				...(req.model?.trim() ? [`model: ${quoteYamlText(req.model.trim())}`] : []),
				`permissionProfile: ${quoteYamlText(req.permissionProfile ?? "sandbox")}`,
				`skills: ${yamlInlineList(req.skills ?? [])}`,
				`tools: ${yamlInlineList(req.tools ?? [])}`,
				"---",
				"",
				`# ${title}`,
				"",
				"You are a focused specialist assistant working inside SSL Studio.",
				"",
				"## Priorities",
				"",
				"- Preserve text as the source of truth and propose clean, minimal diffs.",
				"- Explain assumptions and point out edge cases or missing context.",
				"",
			].join("\n");
		case "instruction":
			return [
				"---",
				`description: ${quoteYamlText(desc || "Project coding standard or workflow guideline.")}`,
				...(applyTo ? [`applyTo: ${quoteYamlText(applyTo)}`] : []),
				"---",
				"",
				`# ${title}`,
				"",
				"- Write concise, enforceable instructions for the agent.",
				"",
			].join("\n");
		case "prompt":
			return [
				"---",
				`name: ${quoteYamlText(slug)}`,
				`title: ${quoteYamlText(title)}`,
				`description: ${quoteYamlText(desc || "Reusable prompt template invoked with /" + slug + ".")}`,
				...(req.agent?.trim() ? [`agent: ${quoteYamlText(req.agent.trim())}`] : []),
				...(req.model?.trim() ? [`model: ${quoteYamlText(req.model.trim())}`] : []),
				"---",
				"",
				`# ${title}`,
				"",
				"Focus: $ARGUMENTS",
				"",
				"Review the active script and summarize:",
				"1. Input validation and error handling gaps",
				"2. Potential SQL or null-handling risks",
				"3. Concrete improvements matching house style",
				"",
			].join("\n");
	}
}
