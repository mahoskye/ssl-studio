// The server opencode takes the editor's tools from: MCP over HTTP, on this machine only and with a password of its own.
// It carries nothing out. What is asked goes to the window, which has the text of the open files (ADR 0076).
import { randomUUID } from "node:crypto";
import { EDITOR_TOOLS, type EditorAnswer, type EditorCall } from "../shared/editorTools";

/** Longer than a check of a large script takes. A window that is gone answers nothing. */
const ANSWER_MS = 60_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export class EditorToolServer {
	private server?: ReturnType<typeof Bun.serve>;
	private readonly password = randomUUID();
	private readonly waiting = new Map<string, (answer: EditorAnswer) => void>();

	constructor(private readonly ask: (call: EditorCall) => void, private readonly answerMs = ANSWER_MS) {}

	/** What opencode is told of it. `codemode: false`: the model is given the tools themselves, not a program to call them from. */
	config() {
		this.server ??= Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: MAX_BODY_BYTES, fetch: (req) => this.take(req) });
		return { type: "remote", url: `http://127.0.0.1:${this.server.port}/mcp`, headers: { Authorization: `Bearer ${this.password}` }, oauth: false, codemode: false };
	}

	answer(id: string, answer: EditorAnswer) {
		this.waiting.get(id)?.(answer);
	}

	stop() {
		for (const done of [...this.waiting.values()]) done({ text: "The app has stopped.", failed: true });
		void this.server?.stop(true);
		this.server = undefined;
	}

	private async take(req: Request): Promise<Response> {
		if (req.headers.get("authorization") !== `Bearer ${this.password}`) return new Response(null, { status: 401 });
		if (req.method !== "POST") return new Response(null, { status: 405 });
		const message = (await req.json().catch(() => null)) as { id?: string | number; method?: string; params?: any } | null;
		if (!message || typeof message.method !== "string") return new Response(null, { status: 400 });
		// A notice, which wants no answer.
		if (message.id === undefined) return new Response(null, { status: 202 });
		const reply = (body: object) => Response.json({ jsonrpc: "2.0", id: message.id, ...body });
		if (message.method === "initialize") {
			return reply({ result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "SSL Studio", version: "1" } } });
		}
		if (message.method === "ping") return reply({ result: {} });
		if (message.method === "tools/list") return reply({ result: { tools: EDITOR_TOOLS } });
		if (message.method !== "tools/call") return reply({ error: { code: -32601, message: "Method not found" } });
		const known = EDITOR_TOOLS.find((tool) => tool.name === message.params?.name);
		if (!known) return reply({ error: { code: -32602, message: "No such tool" } });
		const args = message.params.arguments;
		const { text, failed } = await this.carryOut({ id: randomUUID(), name: known.name, args: args && typeof args === "object" ? args : {} });
		return reply({ result: { content: [{ type: "text", text }], ...(failed ? { isError: true } : {}) } });
	}

	private carryOut(call: EditorCall): Promise<EditorAnswer> {
		return new Promise((resolve) => {
			const done = (answer: EditorAnswer) => {
				clearTimeout(timer);
				this.waiting.delete(call.id);
				resolve(answer);
			};
			const timer = setTimeout(() => done({ text: "The editor did not answer.", failed: true }), this.answerMs);
			this.waiting.set(call.id, done);
			this.ask(call);
		});
	}
}
