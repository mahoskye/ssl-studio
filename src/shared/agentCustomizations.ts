// Shared types, frontmatter parsers, templates, and MCP trust helpers for
// VS Code-aligned Agent Customizations (Instructions, Skills, Custom Agents,
// Prompt Files, and MCP Servers — ADR 0053).
import { frontMatter, quoteYamlText } from "./frontMatter";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Validates and normalizes an opencode server URL:
 * - rejects credentials (`user:pass@`), query strings, fragments, and non-HTTP(S) schemes;
 * - permits `http:` only on loopback (`127.0.0.1`, `localhost`, `[::1]`) and requires `https:` remotely;
 * - when `requireLoopback` is true (child stdout `firstUrl`), rejects non-loopback hosts.
 */
export function validateAgentServerUrl(rawUrl: string, requireLoopback = false): string {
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
		throw new Error(`Invalid agent server URL: ${trimmed.slice(0, 120)}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Unsupported agent server URL protocol: ${url.protocol}`);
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
		throw new Error(`Agent server URL must use a loopback address (127.0.0.1, localhost, or [::1]); got ${url.hostname}.`);
	}
	if (!isLoopback && url.protocol !== "https:") {
		throw new Error("Remote agent server URL must use https: (http: is only permitted on loopback).");
	}
	const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
	return `${url.origin}${path}`;
}

export type CustomizationScope = "workspace" | "user";
export type CustomizationKind = "instruction" | "skill" | "agent" | "prompt";

export type InstructionItem = {
	id: string;
	name: string;
	path: string;
	relPath: string;
	scope: CustomizationScope;
	kind: "agents-md" | "rule" | "copilot-instructions";
	applyTo?: string;
	description?: string;
	lines: number;
	size: number;
};

export type SkillItem = {
	id: string;
	name: string;
	description: string;
	path: string;
	dirPath: string;
	relPath: string;
	scope: CustomizationScope;
	source: "agents" | "ssl-studio" | "github";
	hasScripts: boolean;
	hasReferences: boolean;
};

export type CustomAgentItem = {
	id: string;
	name: string;
	description: string;
	path: string;
	relPath: string;
	scope: CustomizationScope;
	source: "agents" | "ssl-studio" | "github";
	model?: string;
	skills: string[];
	tools: string[];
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
	source: "knowledge" | "agents" | "ssl-studio" | "github";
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
	trusted: boolean;
	trustReason?: string;
	fingerprint: string;
};

export type AgentCustomizationsSnapshot = {
	instructions: InstructionItem[];
	skills: SkillItem[];
	agents: CustomAgentItem[];
	prompts: PromptFileItem[];
	mcpServers: McpServerEntry[];
	paths: {
		userDir: string;
		userMcp: string;
		workspaceDir?: string;
		workspaceMcp?: string;
	};
};

export type CreateCustomizationRequest = {
	kind: CustomizationKind;
	scope: CustomizationScope;
	name: string;
	description?: string;
	applyTo?: string;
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

/** Parses `SKILL.md` frontmatter and body into structured skill metadata (`agentskills.io` standard). */
export function parseSkillDocument(text: string, fallbackName: string): { name: string; description: string; body: string } {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || fallbackName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "No description provided.";
	return { name, description, body: parsed.body.trim() };
}

/** Parses `*.agent.md` frontmatter (name, description, preferred model, attached skills, tools). */
export function parseCustomAgentDocument(
	text: string,
	fallbackName: string,
): { name: string; description: string; model?: string; skills: string[]; tools: string[]; body: string } {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || firstHeading(parsed.body) || fallbackName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "Custom agent persona.";
	const model = firstString(parsed.values.model) || undefined;
	const skills = stringList(parsed.values.skills);
	const tools = stringList(parsed.values.tools);
	return { name, description, ...(model ? { model } : {}), skills, tools, body: parsed.body.trim() };
}

/** Parses an instruction/rule file (`AGENTS.md`, `.agents/rules/*.md`, `*.instructions.md`). */
export function parseInstructionDocument(
	text: string,
	fallbackName: string,
): { name: string; applyTo?: string; description?: string; lines: number } {
	const parsed = frontMatter(text);
	const name = firstString(parsed.values.name) || firstHeading(parsed.body) || fallbackName;
	const applyTo = firstString(parsed.values.applyto ?? parsed.values["apply-to"] ?? parsed.values.globs) || undefined;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || undefined;
	const lines = text ? text.replace(/\r\n?/g, "\n").split("\n").length : 0;
	return { name, ...(applyTo ? { applyTo } : {}), ...(description ? { description } : {}), lines };
}

/** Parses a prompt file (`*.prompt.md` or `docs/knowledge/prompts/*.md`) into title, slash command, and body. */
export function parsePromptFileDocument(
	text: string,
	fallbackSlug: string,
): { title: string; command: string; description: string; body: string } {
	const parsed = frontMatter(text);
	const rawName = firstString(parsed.values.name) || fallbackSlug;
	const slug = sanitizeCustomizationSlug(rawName) || sanitizeCustomizationSlug(fallbackSlug) || "prompt";
	const title = firstString(parsed.values.title) || firstHeading(parsed.body) || rawName;
	const description = firstString(parsed.values.description) || firstSummaryLine(parsed.body) || "";
	const body = parsed.body.replace(/^\s*#\s+[^\r\n]+\r?\n+/, "").trim();
	return { title, command: `/${slug}`, description, body };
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

	const out: Record<string, McpServerConfig> = {};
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
		const env =
			rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
				? Object.fromEntries(Object.entries(rec.env).filter(([, v]) => typeof v === "string") as [string, string][])
				: undefined;
		const headers =
			rec.headers && typeof rec.headers === "object" && !Array.isArray(rec.headers)
				? Object.fromEntries(Object.entries(rec.headers).filter(([, v]) => typeof v === "string") as [string, string][])
				: undefined;
		out[id] = {
			id,
			transport,
			...(transport === "stdio" && command ? { command } : {}),
			...(transport === "stdio" && args?.length ? { args } : {}),
			...(transport === "stdio" && env && Object.keys(env).length ? { env } : {}),
			...(transport !== "stdio" && url ? { url } : {}),
			...(transport !== "stdio" && headers && Object.keys(headers).length ? { headers } : {}),
			...(rec.disabled === true ? { disabled: true } : {}),
			...(rec.allowTools === true ? { allowTools: true } : {}),
		};
	}
	return out;
}

/** Merges trusted, enabled, tool-allowed MCP servers into an `OPENCODE_CONFIG_CONTENT` JSON string without mutating global opencode config. */
export function mergeMcpIntoOpencodeConfig(
	baseConfigJson: string | undefined,
	servers: readonly McpServerEntry[],
): { configJson: string | undefined; activeToolServers: string[] } {
	// Only servers that are trusted, enabled, and explicitly opted into `allowTools` are registered with opencode,
	// because opencode has no per-server tool deny rule. User servers always take precedence over workspace IDs.
	const active = servers
		.filter((s) => s.trusted && !s.disabled && s.allowTools === true && isValidMcpServerId(s.id))
		.sort((a, b) => (a.scope === b.scope ? a.id.localeCompare(b.id) : a.scope === "workspace" ? -1 : 1));
	if (!active.length) {
		return { configJson: baseConfigJson, activeToolServers: [] };
	}
	let base: Record<string, unknown> = {};
	if (baseConfigJson?.trim()) {
		try {
			const parsed = JSON.parse(baseConfigJson);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				base = { ...(parsed as Record<string, unknown>) };
			}
		} catch {
			// Preserve raw baseConfigJson untouched if it isn't valid JSON.
			return { configJson: baseConfigJson, activeToolServers: [] };
		}
	}
	const existingMcp =
		base.mcp && typeof base.mcp === "object" && !Array.isArray(base.mcp)
			? { ...(base.mcp as Record<string, unknown>) }
			: {};
	const activeSet = new Set<string>();
	for (const server of active) {
		if (server.transport === "stdio" && server.command) {
			existingMcp[server.id] = {
				type: "local",
				command: [server.command, ...(server.args ?? [])],
				...(server.env && Object.keys(server.env).length ? { environment: server.env } : {}),
				enabled: true,
			};
			activeSet.add(server.id);
		} else if ((server.transport === "http" || server.transport === "sse") && server.url && isValidMcpHttpUrl(server.url)) {
			existingMcp[server.id] = {
				type: "remote",
				url: server.url,
				...(server.headers && Object.keys(server.headers).length ? { headers: server.headers } : {}),
				enabled: true,
			};
			activeSet.add(server.id);
		}
	}
	const activeToolServers = [...activeSet].sort((a, b) => a.localeCompare(b));
	if (!Object.keys(existingMcp).length) {
		return { configJson: baseConfigJson, activeToolServers };
	}
	base.mcp = existingMcp;
	return { configJson: JSON.stringify(base), activeToolServers };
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
				"skills: []",
				"tools: []",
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
				"---",
				"",
				`# ${title}`,
				"",
				"Review the active script and summarize:",
				"1. Input validation and error handling gaps",
				"2. Potential SQL or null-handling risks",
				"3. Concrete improvements matching house style",
				"",
			].join("\n");
	}
}
