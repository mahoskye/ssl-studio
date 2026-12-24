// Pluggable backend runtime contract for SSL Studio's Agent layer (ADR 0004).
// Decouples backend policy, workspace lifecycle, and RPC handlers from any single
// transport (starting with OpencodeRuntime in src/bun/agent.ts; ready for direct
// provider, ACP, or debugger-integrated runtimes).
import type { AgentPermissionProfile, McpServerEntry, OpencodeOverlayInput } from "../shared/agentCustomizations";
import type {
	AgentModel,
	AgentReply,
	AgentReplyPart,
	AgentRuntimeAgentInfo,
	AgentRuntimeCommandInfo,
	OpencodeServiceStatus,
} from "../shared/protocol";

export type AgentAskInput = {
	text: string;
	title?: string;
	skills?: string[];
	/** Optional opencode native agent ID (e.g. "plan", "build", or a custom agent slug). */
	agent?: string;
	/** Optional opencode runtime slash command (`POST /api/session/{id}/command`) when invoking an opencode-only command. */
	command?: { name: string; args?: string };
	/** Optional reasoning variant ID supported by the active model. */
	variant?: string;
	/** Opt-in execution profile ("sandbox" default, "read-only", or "interactive"; automation turns always stay non-interactive). */
	permissionProfile?: AgentPermissionProfile;
	/** When true, marks this turn as unattended automation (never pauses on permissions or forms). */
	automation?: boolean;
	/** The turn may use the app's own tools on the text in the editors (`editorTools` was asked for first, and said yes). */
	editorTools?: boolean;
	keep?: boolean;
	sessionID?: string;
	timeoutMs?: number;
	toolLimit?: number;
};

export type AgentRuntimeConfig = {
	serverConfig?: string;
	serverUrl?: string;
	useBackgroundService?: boolean;
	model?: string;
	reasoningVariant?: string;
	ownModels?: string[];
	confirmedModels?: string[];
	allowPaidModel?: boolean;
	mcpServers?: readonly McpServerEntry[];
	opencodeOverlay?: OpencodeOverlayInput;
	/** Optional override path for local opencode service discovery file (used by tests). */
	serviceStatePath?: string;
	startupTimeoutMs?: number;
	apiTimeoutMs?: number;
	reconnectDelayMs?: number;
};

export type AgentSkillInfo = {
	id: string;
	name: string;
	description?: string;
	path?: string;
};

export interface AgentRuntime {
	configure(options: AgentRuntimeConfig): void;
	workspaceChanged(restartPrivateServer?: boolean): Promise<void>;
	call(method: string, args: unknown[]): Promise<unknown>;
	models(): Promise<AgentModel[]>;
	skills(wanted?: string[]): Promise<AgentSkillInfo[]>;
	agents(): Promise<AgentRuntimeAgentInfo[]>;
	commands(): Promise<AgentRuntimeCommandInfo[]>;
	reload(): Promise<boolean>;
	serviceStatus(): Promise<OpencodeServiceStatus>;
	ask(input: AgentAskInput): Promise<AgentReply>;
	closeSession(sessionID: string): void;
	stop(): void;
	dispose(): void;
}

/** Extracts normalized structured parts (text, reasoning, tool-call) from raw assistant messages. */
export function extractReplyParts(assistantMessages: readonly any[]): AgentReplyPart[] {
	const parts: AgentReplyPart[] = [];
	for (const msg of assistantMessages) {
		const content = Array.isArray(msg?.content) ? msg.content : [];
		for (const p of content) {
			if (!p || typeof p !== "object") continue;
			if (p.type === "text" && typeof p.text === "string" && p.text.length > 0) {
				parts.push({ type: "text", text: p.text });
			} else if ((p.type === "reasoning" || p.type === "thinking") && typeof (p.text ?? p.thinking) === "string") {
				const text = String(p.text ?? p.thinking);
				if (text.length > 0) parts.push({ type: "reasoning", text });
			} else if (p.type === "tool-call" || p.type === "tool_use") {
				const tool = String(p.toolName ?? p.name ?? p.tool ?? "tool");
				const rawInput = p.input ?? p.args;
				const summary =
					typeof rawInput === "string"
						? rawInput.slice(0, 200)
						: rawInput !== undefined
							? JSON.stringify(rawInput).slice(0, 200)
							: undefined;
				parts.push({ type: "tool-call", tool, ...(summary ? { summary } : {}) });
			}
		}
	}
	return parts;
}
