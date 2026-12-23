import { afterEach, expect, test } from "bun:test";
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

test("asks on a fresh session with deny rules and a local model", async () => {
	const { agent, events } = make({ FAKE_REPLY: "```ssl\n:RETURN 1;\n```", FAKE_VERSION: "2.2.5" });
	const reply = await agent.ask({ text: "tidy this", skills: ["ssl-tidy-context"], keep: true });
	expect(reply.outcome).toBe("succeeded");
	expect(reply.text).toBe("```ssl\n:RETURN 1;\n```");
	expect(reply.tokens).toEqual({ input: 100, output: 20 });
	expect(events.filter((e) => e.type === "session.text.delta").map((e) => e.data.delta).join("")).toBe(reply.text);

	const base = (agent as any).base as string;
	const sessions = await fetch(`${base}/test/sessions`, { headers: { Authorization: (agent as any).auth } }).then((r) => r.json());
	expect(sessions[0].model).toEqual({ providerID: "ollama", id: "qwen3:14b" });
	expect(sessions[0].location).toEqual({ directory: root });
	expect(sessions[0].permissions.map((p: any) => `${p.action}:${p.effect}`)).toEqual([
		"shell:deny",
		"webfetch:deny",
		"websearch:deny",
		"external_directory:deny",
		"question:deny",
		"edit:deny",
		// For opencode 2.3: its image tool (a connected provider's image model), its MCP resource tools, and the browser.
		"browser:deny",
		"experimental_image_generate:deny",
		"opencode_list_mcp_resources:deny",
		"opencode_read_mcp_resource:deny",
		"opencode_watch_mcp_event:deny",
		// And the tools 2.3 gives a model of its own: with them denied it is in code mode, as on 2.2.5.
		"read:deny",
		"glob:deny",
		"grep:deny",
		"subagent:deny",
		"skill:deny",
	]);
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

test("a failure's reason is short text, never the event's whole object", () => {
	expect(failureText({ error: { message: "model not found" } })).toBe("model not found");
	expect(failureText({ error: "connection refused" })).toBe("connection refused");
	expect(failureText({ error: { options: { headers: { secret: "x" } } } })).toBeUndefined();
	expect(failureText({ error: { message: "x".repeat(900) } })).toHaveLength(400);
	expect(failureText({})).toBeUndefined();
});
