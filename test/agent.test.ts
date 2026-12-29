import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, failureText } from "../src/bun/agent";

const fake = ["bun", join(import.meta.dir, "fake-opencode.ts")];
const root = mkdtempSync(join(tmpdir(), "ssl-studio-agent-"));
let agent: Agent | undefined;
afterEach(() => agent?.dispose());

function make(env: Record<string, string> = {}) {
	const events: { type: string; data: any }[] = [];
	Object.assign(process.env, env);
	agent = new Agent((type, data) => events.push({ type, data }), () => root, fake);
	return { agent, events };
}

test("asks on a fresh session without tools and with a local model", async () => {
	const { agent, events } = make({ FAKE_REPLY: "```ssl\n:RETURN 1;\n```", FAKE_VERSION: "2.2.5" });
	const reply = await agent.ask({ text: "tidy this", skills: ["ssl-tidy-context"], keep: true });
	expect(reply.outcome).toBe("succeeded");
	expect(reply.text).toBe("```ssl\n:RETURN 1;\n```");
	expect(reply.tokens).toEqual({ input: 100, output: 20, cached: 0 });
	expect(events.filter((e) => e.type === "session.text.delta").map((e) => e.data.delta).join("")).toBe(reply.text);

	const base = (agent as any).base as string;
	const sessions = await fetch(`${base}/test/sessions`, { headers: { Authorization: (agent as any).auth } }).then((r) => r.json());
	expect(sessions[0].model).toEqual({ providerID: "ollama", id: "qwen3:14b" });
	expect(sessions[0].location).toEqual({ directory: root });
	// No tools: what the turn needs is in its prompt, and a skill sent along is not the skill tool.
	expect(sessions[0].permissions).toEqual([{ action: "*", resource: "*", effect: "deny" }]);
	expect(sessions[0].prompts[0].skills).toEqual([{ id: "ssl-tidy-context" }]);
});

test("lists local models first and never defaults to a paid one", async () => {
	const { agent } = make({ FAKE_VERSION: "2.2.5" });
	const models = await agent.models();
	expect(models[0]).toMatchObject({ providerID: "ollama", local: true });
	expect(models.find((m) => m.providerID === "openrouter")!.local).toBe(false);
});

test("accepts any opencode version without version gating (2.5, 2.6.7, 3.0, pre-release, dev)", async () => {
	for (const ver of ["2.5.1", "2.6.7", "3.0.0", "2.7.0-beta.1", "dev"]) {
		const { agent } = make({ FAKE_VERSION: ver });
		expect(await agent.call("start", [])).toMatchObject({ state: "ready", version: ver });
		agent.dispose();
	}
});

test("waits for staged model providers to finish loading before returning models", async () => {
	const { agent } = make({ FAKE_VERSION: "2.6.7", FAKE_MODELS_AFTER_MS: "500" });
	try {
		const models = await agent.models();
		expect(models.some((m) => m.providerID === "openrouter")).toBe(true);
		expect(models.some((m) => m.providerID === "ollama" && m.local)).toBe(true);
	} finally {
		delete process.env.FAKE_MODELS_AFTER_MS;
	}
});

test("a turn that reaches for an unguarded helper is interrupted", async () => {
	const { agent, events } = make({ FAKE_VERSION: "2.2.5", FAKE_MODE: "escape" });
	const reply = await agent.ask({ text: "make a worktree", keep: true });
	process.env.FAKE_MODE = "";
	expect(reply.outcome).toBe("interrupted");
	expect(reply.error).toMatch(/worktree_create/);
	expect(events.find((e) => e.type === "guard")?.data.tool).toBe("worktree_create");
	const base = (agent as any).base as string;
	const sessions = await fetch(`${base}/test/sessions`, { headers: { Authorization: (agent as any).auth } }).then((r) => r.json());
	expect(sessions[0].interrupted).toBe(true);
});

test("waits for a new server's skills, which arrive in stages", async () => {
	const { agent } = make({ FAKE_SKILLS_AFTER_MS: "1000", FAKE_REPLY: "ok", FAKE_VERSION: "2.2.5" });
	try {
		// Asked at once: nothing yet, then only the built-ins, then all.
		const reply = await agent.ask({ text: "tidy this", skills: ["ssl-tidy-guards"] });
		expect(reply.outcome).toBe("succeeded");
	} finally {
		delete process.env.FAKE_SKILLS_AFTER_MS;
	}
});

test("the full list is the one that has stopped growing", async () => {
	const { agent } = make({ FAKE_SKILLS_AFTER_MS: "1000", FAKE_VERSION: "2.2.5" });
	try {
		expect((await agent.skills()).map((s) => s.id)).toContain("ssl-tidy-context");
	} finally {
		delete process.env.FAKE_SKILLS_AFTER_MS;
	}
});

test("refuses to run a step whose skill is missing, rather than run it without", async () => {
	const { agent } = make({ FAKE_REPLY: "ok", FAKE_VERSION: "2.2.5" });
	await expect(agent.ask({ text: "plan this", skills: ["ssl-no-such-skill"] })).rejects.toThrow("ssl-no-such-skill");
});

test("stops a turn that keeps calling tools, when told to", async () => {
	const { agent } = make({ FAKE_VERSION: "2.2.5", FAKE_MODE: "loop" });
	try {
		const reply = await agent.ask({ text: "write the unit", toolLimit: 2 });
		expect(reply.outcome).toBe("interrupted");
		expect(reply.error).toMatch(/kept calling tools/);
	} finally {
		delete process.env.FAKE_MODE;
	}
});

test("a turn that fails before the model answers says why", async () => {
	const { agent } = make({ FAKE_VERSION: "2.2.5", FAKE_MODE: "noroute" });
	const reply = await agent.ask({ text: "hello" });
	process.env.FAKE_MODE = "";
	expect(reply.outcome).toBe("failed");
	expect(reply.text).toBe("");
	expect(reply.error).toMatch(/^Unsupported package for ollama\/qwen3:14b\. opencode cannot reach this model's provider/);
});

test("a turn that fails without a reason still says what to try", async () => {
	const { agent } = make({ FAKE_VERSION: "2.2.5", FAKE_MODE: "silent" });
	const reply = await agent.ask({ text: "hello" });
	process.env.FAKE_MODE = "";
	expect(reply.outcome).toBe("failed");
	expect(reply.error).toMatch(/opencode gave no reason.*choose another model/);
});

test("while a server is tried again it is told why, without a key and without the event's other parts", async () => {
	const { agent, events } = make({ FAKE_VERSION: "2.2.5", FAKE_MODE: "away" });
	const reply = await agent.ask({ text: "hello" });
	process.env.FAKE_MODE = "";
	const told = events.filter((e) => e.type === "session.retry.scheduled").map((e) => e.data);
	expect(told.map((d) => [Object.keys(d).sort().join(), d.attempt])).toEqual([["attempt,error,sessionID", 1], ["attempt,error,sessionID", 2]]);
	for (const said of [told[0].error, reply.error]) {
		expect(said).toContain("Cannot connect to host");
		expect(said).not.toContain("sk-1234567890");
	}
	expect(reply.outcome).toBe("failed");
});

test("a failure's reason is short text, never the event's whole object", () => {
	expect(failureText({ error: { message: "model not found" } })).toBe("model not found");
	expect(failureText({ error: "connection refused" })).toBe("connection refused");
	expect(failureText({ error: { options: { headers: { secret: "x" } } } })).toBeUndefined();
	expect(failureText({ error: { message: "x".repeat(900) } })).toHaveLength(400);
	expect(failureText({})).toBeUndefined();
});

test("a chat that works in the editors is given the app's tools and none of opencode's own for files", async () => {
	const { agent, events } = make({ FAKE_VERSION: "2.6.7", FAKE_REPLY: "Done." });
	expect(await agent.call("editorTools", [])).toBe(true);
	await agent.ask({ text: "change it", editorTools: true });
	await agent.ask({ text: "look", editorTools: true, permissionProfile: "read-only" });
	await agent.ask({ text: "a tidy step", editorTools: true, automation: true });
	const get = (path: string) => fetch(`${(agent as any).base}${path}`, { headers: { Authorization: (agent as any).auth } }).then((r) => r.json());
	const [chat, reader, tidy] = (await get("/test/sessions")).map((s: any) => s.permissions);
	expect(chat).toEqual([{ action: "*", resource: "*", effect: "deny" }, { action: "editor_*", resource: "*", effect: "allow" }]);
	expect(reader.filter((r: any) => r.effect === "allow").map((r: any) => r.action)).toEqual(["editor_read", "editor_search", "editor_reference", "editor_check", "subagent", "skill"]);
	expect(tidy).toEqual([{ action: "*", resource: "*", effect: "deny" }]);

	// What opencode was told of the server is what lets it in. Nobody else is.
	const { editor } = await get("/test/tool-servers");
	expect(editor).toMatchObject({ type: "remote", codemode: false });
	expect(new URL(editor.url).hostname).toBe("127.0.0.1");
	const call = (body: object, headers = editor.headers) => fetch(editor.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
	expect((await call({ id: 1, method: "tools/list" }, {})).status).toBe(401);
	const listed = await call({ id: 1, method: "tools/list" }).then((r) => r.json());
	expect(listed.result.tools.map((t: any) => t.name)).toEqual(["read", "search", "reference", "edit", "create", "check"]);
	// With no question out there is nobody to carry a call out for.
	const idle = await call({ id: 9, method: "tools/call", params: { name: "read", arguments: {} } }).then((r) => r.json());
	expect(idle.result).toEqual({ content: [{ type: "text", text: "No question is out." }], isError: true });
	const { editorSessions } = agent as unknown as { editorSessions: Set<string> };
	editorSessions.add("one").add("two");
	expect((await call({ id: 9, method: "tools/call", params: { name: "read", arguments: {} } }).then((r) => r.json())).result.isError).toBe(true);
	expect(events.some((e) => e.type === "editor.call")).toBe(false);
	editorSessions.delete("two");
	const answered = call({ id: 2, method: "tools/call", params: { name: "read", arguments: { path: "src/One.ssl" } } }).then((r) => r.json());
	while (!events.some((e) => e.type === "editor.call")) await new Promise((r) => setTimeout(r, 5));
	const asked = events.find((e) => e.type === "editor.call")!.data;
	// Whose it is goes with it: a second browser tab leaves it to the one that asked.
	expect(asked).toMatchObject({ name: "read", args: { path: "src/One.ssl" }, sessionID: "one" });
	await agent.call("editorAnswer", [{ id: asked.id, text: "no such file", failed: true }]);
	expect((await answered).result).toEqual({ content: [{ type: "text", text: "no such file" }], isError: true });
	expect((await call({ id: 3, method: "tools/call", params: { name: "shell" } }).then((r) => r.json())).error).toBeDefined();
});

test("the agent works in the files at every question of a conversation, also after one was stopped", async () => {
	const { agent, events } = make({ FAKE_VERSION: "2.6.7", FAKE_MODE: "wait" });
	try {
		await agent.call("editorTools", []);
		const { editor } = await fetch(`${(agent as any).base}/test/tool-servers`, { headers: { Authorization: (agent as any).auth } }).then((r) => r.json());
		let sessionID: string | undefined;
		for (const text of ["build it", "not like that"]) {
			const turn = agent.ask({ text, editorTools: true, keep: true, ...(sessionID ? { sessionID } : {}) });
			// Until opencode is at work on it: a stop before that is lost on the fake.
			const at = events.length;
			for (let n = 0; n < 400 && !events.slice(at).some((e) => e.type === "session.execution.started"); n++) await new Promise((r) => setTimeout(r, 5));
			const before = events.length;
			const read = fetch(editor.url, { method: "POST", headers: editor.headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { path: "src/One.ssl" } } }) }).then((r) => r.json());
			let call: any;
			for (let n = 0; n < 100 && !call; n++) {
				await new Promise((r) => setTimeout(r, 5));
				call = events.slice(before).find((e) => e.type === "editor.call")?.data;
			}
			if (call) await agent.call("editorAnswer", [{ id: call.id, text: "1\tx := 1;" }]);
			expect((await read).result.content[0].text).toBe("1\tx := 1;");
			sessionID = call.sessionID;
			await agent.call("interrupt", [sessionID]);
			expect((await turn).outcome).toBe("interrupted");
		}
	} finally {
		delete process.env.FAKE_MODE;
	}
});

test("an opencode that will not take the tools says so, and a window that is gone keeps no turn waiting", async () => {
	const { agent } = make({ FAKE_VERSION: "2.6.7", FAKE_NO_TOOL_SERVERS: "1" });
	try {
		const asked = spyOn(globalThis, "fetch");
		const offers = () => asked.mock.calls.filter(([url, init]) => init?.method === "PUT" && String(url).includes("/api/experimental/mcp/")).length;
		try {
			expect(await agent.call("editorTools", [])).toBe(false);
			// Asked once: a question does not wait for it each time.
			for (let n = 0; n < 20; n++) expect(await agent.call("editorTools", [])).toBe(false);
			expect(offers()).toBe(1);
		} finally {
			asked.mockRestore();
		}
	} finally {
		delete process.env.FAKE_NO_TOOL_SERVERS;
	}
	const { EditorToolServer } = await import("../src/bun/editorTools");
	const server = new EditorToolServer(() => {}, 20);
	const { url, headers } = server.config();
	const { result } = await fetch(url, { method: "POST", headers, body: JSON.stringify({ id: 1, method: "tools/call", params: { name: "check", arguments: { path: "a.ssl" } } }) }).then((r) => r.json());
	expect(result).toEqual({ content: [{ type: "text", text: "The editor did not answer." }], isError: true });
	server.stop();
});
