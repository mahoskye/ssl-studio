// Between opencode and the model: a relay on this machine that lets through one model and nothing else, adds the
// credentials of the user's own connection, and keeps what was asked and answered. The app, its terminal and the agent
// never hold a key, and no paid model can be reached by a wrong click.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseJsonc } from "../../src/shared/jsonc";

export type Connection = { provider: string; model: string; name: string; baseURL: string; headers: Record<string, string>; entry: Record<string, unknown> };

/** The user's own connection for "provider/model", read when it is needed and written nowhere. */
export function connectionFor(ref: string, file = join(homedir(), ".config", "opencode", "opencode.json")): Connection {
	const slash = ref.indexOf("/");
	const provider = ref.slice(0, slash);
	const model = ref.slice(slash + 1);
	const found = (parseJsonc(readFileSync(file, "utf8")) as any).provider?.[provider];
	const entry = found?.models?.[model];
	if (!entry) throw new Error(`opencode's configuration has no model ${ref}.`);
	const { baseURL, apiKey, headers } = found.options ?? {};
	if (!baseURL) throw new Error(`The connection ${provider} has no address.`);
	return { provider, model, name: found.name ?? provider, baseURL: String(baseURL).replace(/\/+$/, ""), headers: { ...headers, ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) }, entry };
}

/** opencode's configuration for the day: the one model, by way of the relay. */
export const opencodeConfig = (c: Connection, port: number) => ({
	$schema: "https://opencode.ai/config.json",
	enabled_providers: [c.provider],
	provider: { [c.provider]: { npm: "@ai-sdk/openai-compatible", name: c.name, options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "none-needed" }, models: { [c.model]: c.entry } } },
});

export type ModelTurn = { at: number; ms: number; firstMs: number; status: number; promptChars: number; tools: string[]; called: string[]; textChars: number; thoughtChars: number; tokensIn?: number; tokensOut?: number; file: string };

/** Puts the pieces of a streamed answer together: its text, its reasoning, the tools it called, and what it cost. */
export function readStream(body: string) {
	const out = { text: "", thought: "", calls: [] as { name: string; args: string }[], tokensIn: undefined as number | undefined, tokensOut: undefined as number | undefined };
	const take = (part: any, whole: any) => {
		if (typeof part?.content === "string") out.text += part.content;
		const thought = part?.reasoning_content ?? part?.reasoning;
		if (typeof thought === "string") out.thought += thought;
		for (const call of part?.tool_calls ?? []) {
			const at = call.index ?? out.calls.length;
			const kept = (out.calls[at] ??= { name: "", args: "" });
			if (call.function?.name) kept.name += call.function.name;
			if (call.function?.arguments) kept.args += call.function.arguments;
		}
		if (whole.usage) {
			out.tokensIn = whole.usage.prompt_tokens;
			out.tokensOut = whole.usage.completion_tokens;
		}
	};
	for (const line of body.startsWith("{") ? [body] : body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())) {
		if (!line || line === "[DONE]") continue;
		try {
			const whole = JSON.parse(line);
			take(whole.choices?.[0]?.delta ?? whole.choices?.[0]?.message, whole);
		} catch {
			// A piece that was cut off.
		}
	}
	return out;
}

export function startRelay(c: Connection, keepIn: string, on: (turn: ModelTurn) => void) {
	mkdirSync(keepIn, { recursive: true });
	let count = 0;
	return Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 0,
		async fetch(req) {
			const path = new URL(req.url).pathname.replace(/^\/v1/, "");
			if (path === "/models") return Response.json({ object: "list", data: [{ id: c.model, object: "model" }] });
			if (path !== "/chat/completions" || req.method !== "POST") return new Response("Not part of this day.", { status: 404 });
			const asked = (await req.json()) as any;
			if (asked.model !== c.model) return Response.json({ error: { message: `This day uses ${c.model} and no other model.` } }, { status: 403 });
			const at = Date.now();
			const file = join(keepIn, `${String(++count).padStart(3, "0")}.json`);
			let answer: Response;
			try {
				answer = await fetch(`${c.baseURL}/chat/completions`, { method: "POST", headers: { ...c.headers, "content-type": "application/json", "user-agent": "opencode" }, body: JSON.stringify(asked), signal: req.signal });
			} catch (e) {
				on({ at, ms: Date.now() - at, firstMs: 0, status: 0, promptChars: JSON.stringify(asked.messages ?? []).length, tools: [], called: [], textChars: 0, thoughtChars: 0, file });
				return Response.json({ error: { message: `The model could not be reached: ${(e as Error).name}` } }, { status: 502 });
			}
			const [through, kept] = answer.body ? answer.body.tee() : [null, null];
			void (async () => {
				let first = 0;
				let body = "";
				const decoder = new TextDecoder();
				try {
					for await (const piece of kept as unknown as AsyncIterable<Uint8Array>) {
						first ||= Date.now() - at;
						body += decoder.decode(piece, { stream: true });
					}
				} catch {
					body += "\n";
				}
				const said = readStream(body);
				const called = said.calls.filter(Boolean);
				writeFileSync(file, JSON.stringify({ asked, answer: { status: answer.status, text: said.text, thought: said.thought, calls: called, ...(answer.ok ? {} : { body: body.slice(0, 2000) }) } }, null, 1));
				on({ at, ms: Date.now() - at, firstMs: first, status: answer.status, promptChars: JSON.stringify(asked.messages ?? []).length, tools: (asked.tools ?? []).map((t: any) => t.function?.name), called: called.map((x) => x.name), textChars: said.text.length, thoughtChars: said.thought.length, tokensIn: said.tokensIn, tokensOut: said.tokensOut, file });
			})();
			return new Response(through, { status: answer.status, headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
		},
	});
}
