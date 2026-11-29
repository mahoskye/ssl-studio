// Pluggable backend runtime contract for SSL Studio's Agent layer (ADR 0004).
// Decouples backend policy, workspace lifecycle, and RPC handlers from any single
// transport (starting with OpencodeRuntime in src/bun/agent.ts; ready for direct
// provider, ACP, or debugger-integrated runtimes).
import type { McpServerEntry } from "../shared/agentCustomizations";
import type { AgentModel, AgentReply, AgentReplyPart } from "../shared/protocol";

export type AgentAskInput = {
	text: string;
	title?: string;
	skills?: string[];
	keep?: boolean;
	sessionID?: string;
	timeoutMs?: number;
	toolLimit?: number;
};

export type AgentRuntimeConfig = {
	serverConfig?: string;
	serverUrl?: string;
	model?: string;
	ownModels?: string[];
	confirmedModels?: string[];
	allowPaidModel?: boolean;
	mcpServers?: McpServerEntry[];
	startupTimeoutMs?: number;
	apiTimeoutMs?: number;
	reconnectDelayMs?: number;
};

export type AgentSkillInfo = {
	id: string;
	name: string;
	description?: string;
};

export interface AgentRuntime {
	configure(options: AgentRuntimeConfig): void;
	workspaceChanged(restartPrivateServer?: boolean): Promise<void>;
	call(method: string, args: unknown[]): Promise<unknown>;
	models(): Promise<AgentModel[]>;
	skills(wanted?: string[]): Promise<AgentSkillInfo[]>;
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
