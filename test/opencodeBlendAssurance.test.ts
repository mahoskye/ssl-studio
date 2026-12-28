// Black-box assurance tests for ADR 0057: opencode v2.5.x blended customizations,
// hybrid permission profiles, local background service attach, reasoning variants,
// and overlay bridging. Uses local mocks & test/fake-opencode.ts only (AGENTS.md).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	buildOpencodeConfigOverlay,
	matchesApplyToGlob,
	mergeMcpIntoOpencodeConfig,
	mergeStructuredCustomizationDocument,
	parseCustomAgentDocument,
	parseInstructionDocument,
	parseJsonc,
	parseOpencodeMcpJson,
	parsePromptFileDocument,
	parseSkillDocument,
	serializeCustomizationDocument,
	stripJsonc,
	substitutePromptArguments,
	type McpServerEntry,
} from "../src/shared/agentCustomizations";
import type { AgentPermissionProfile } from "../src/shared/protocol";
import { ACTING_TOOLS, effectOf } from "./permissionEffect";
import { Agent, buildSessionPermissions, readLocalOpencodeServiceFile } from "../src/bun/agent";
import { CustomizationsStore } from "../src/bun/customizations";
import { dirs } from "../src/bun/paths";
import { canLink, linkFolder } from "./machine";
import { growth, LINEAR } from "./growth";

const FAKE = join(import.meta.dir, "fake-opencode.ts");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// Best-effort temp cleanup.
		}
	}
});

describe("ADR 0057 shared pure contracts", () => {
	test("[REQ-02][CTR-05] buildSessionPermissions pairwise matrix covers all profile x MCP x automation combinations", () => {
		const profiles: AgentPermissionProfile[] = ["sandbox", "read-only", "interactive"];
		const bools = [false, true];
		for (const profile of profiles) {
			for (const allowMcpTools of bools) {
				for (const isAutomation of bools) {
					const rules = buildSessionPermissions(profile, allowMcpTools, isAutomation);
					const byAction = { get: (action: string) => effectOf(rules, action) };

					// Always denied regardless of profile or flags
					expect(byAction.get("external_directory")).toBe("deny");
					expect(byAction.get("browser")).toBe("deny");
					expect(byAction.get("experimental_image_generate")).toBe("deny");
					for (const tool of ACTING_TOOLS) expect(`${tool} ${byAction.get(tool)}`).toBe(`${tool} deny`);
					// Without a server of the user's, a tool that a later opencode brings is closed too, and so is code mode.
					for (const tool of ["execute", "a_tool_of_next_year"]) expect(byAction.get(tool)).toBe(allowMcpTools ? undefined : "deny");

					// MCP resource tools are denied unless allowMcpTools is true
					for (const mcpAct of ["opencode_list_mcp_resources", "opencode_read_mcp_resource", "opencode_watch_mcp_event"]) {
						expect(byAction.get(mcpAct)).toBe(allowMcpTools ? undefined : "deny");
					}

					// Automation ALWAYS forces strict sandbox regardless of requested profile
					if (isAutomation || profile === "sandbox") {
						expect(byAction.get("shell")).toBe("deny");
						expect(byAction.get("edit")).toBe("deny");
						expect(byAction.get("webfetch")).toBe("deny");
						expect(byAction.get("websearch")).toBe("deny");
						expect(byAction.get("question")).toBe("deny");
						expect(byAction.get("read")).toBe("deny");
						expect(byAction.get("glob")).toBe("deny");
						expect(byAction.get("grep")).toBe("deny");
						expect(byAction.get("skill")).toBe("deny");
						expect(byAction.get("subagent")).toBe("deny");
					} else if (profile === "read-only") {
						expect(byAction.get("shell")).toBe("deny");
						expect(byAction.get("edit")).toBe("deny");
						expect(byAction.get("webfetch")).toBe("deny");
						expect(byAction.get("websearch")).toBe("deny");
						expect(byAction.get("question")).toBe("ask");
						expect(byAction.get("read")).toBe("allow");
						expect(byAction.get("glob")).toBe("allow");
						expect(byAction.get("grep")).toBe("allow");
						expect(byAction.get("skill")).toBe("allow");
						expect(byAction.get("subagent")).toBe("allow");
					} else {
						// interactive
						expect(byAction.get("shell")).toBe("ask");
						expect(byAction.get("edit")).toBe("ask");
						expect(byAction.get("webfetch")).toBe("ask");
						expect(byAction.get("websearch")).toBe("ask");
						expect(byAction.get("question")).toBe("ask");
						expect(byAction.get("read")).toBe("allow");
						expect(byAction.get("glob")).toBe("allow");
						expect(byAction.get("grep")).toBe("allow");
					}
				}
			}
		}
		// P0-2 ratchet: empty or unknown profile strings MUST fail-closed to sandbox, which has no tools
		for (const bad of ["", "admin", "unrestricted", undefined] as any[]) {
			const rules = buildSessionPermissions(bad, false, false);
			const byAction = { get: (action: string) => effectOf(rules, action) };
			expect(rules).toEqual([{ action: "*", resource: "*", effect: "deny" }]);
			expect(byAction.get("shell")).toBe("deny");
			expect(byAction.get("edit")).toBe("deny");
			expect(byAction.get("read")).toBe("deny");
		}
	});

	test("[REQ-06][CTR-08] matchesApplyToGlob evaluates comma-separated globs accurately and resists ReDoS", () => {
		expect(matchesApplyToGlob("scripts/DueDates.ssl", "**/*.ssl")).toBe(true);
		expect(matchesApplyToGlob("DueDates.SSL", "*.ssl")).toBe(true);
		expect(matchesApplyToGlob("scripts\\sub\\Test.sql", "scripts/**/*.sql")).toBe(true);
		expect(matchesApplyToGlob("docs/specs/spec.md", "**/*.ssl, docs/**/*.md")).toBe(true);
		expect(matchesApplyToGlob("src/other.ts", "**/*.ssl, docs/**/*.md")).toBe(false);
		expect(matchesApplyToGlob("scripts/a.ssl", "scripts/?.ssl")).toBe(true);
		expect(matchesApplyToGlob("scripts/ab.ssl", "scripts/?.ssl")).toBe(false);
		expect(matchesApplyToGlob("anything.ssl", undefined)).toBe(true);
		expect(matchesApplyToGlob("", "**/*.ssl")).toBe(false);

		// Anti-ReDoS check: pathological repeated wildcards take the time of the path's length. Longer and longer paths
		// first: one way after another would not come to an end with the three hundred letters below.
		const evilPattern = `${"*a".repeat(60)}*b`;
		expect(growth((n) => `dir/${"a".repeat(n)}c`, (path) => matchesApplyToGlob(path, `dir/${evilPattern}`))).toBeLessThan(LINEAR);
		expect(matchesApplyToGlob(`dir/${"a".repeat(300)}c`, `dir/${evilPattern}`)).toBe(false);
	});

	test("[REQ-08] substitutePromptArguments expands $ARGUMENTS, positional $1..$9, quoted args, and appends when absent", () => {
		expect(substitutePromptArguments("Review $ARGUMENTS carefully.", "src/Release.ssl for nulls")).toBe(
			"Review src/Release.ssl for nulls carefully.",
		);
		expect(substitutePromptArguments("Compare $1 against $2 (extra: $3).", '"Sample Flow.ssl" Legacy.ssl')).toBe(
			"Compare Sample Flow.ssl against Legacy.ssl (extra: ).",
		);
		expect(substitutePromptArguments("Audit this script.", "check transaction guards")).toBe(
			"Audit this script.\n\ncheck transaction guards",
		);
		expect(substitutePromptArguments("Audit this script.", "   ")).toBe("Audit this script.");
		// Avoid regex replacement $-injection bugs when args contain $& or $1
		expect(substitutePromptArguments("Explain $ARGUMENTS now.", "cost $100 and $&")).toBe(
			"Explain cost $100 and $& now.",
		);
	});

	test("[REQ-18][REQ-20] parseOpencodeMcpJson & strict v2 mergeMcpIntoOpencodeConfig/buildOpencodeConfigOverlay", () => {
		const rawOpencode = JSON.stringify({
			provider: { secretProvider: { apiKey: "must-not-leak" } },
			mcp: {
				servers: {
					localDocs: { type: "local", command: ["npx", "-y", "docs-mcp"], environment: { MODE: "ro" } },
					remoteApi: { type: "remote", url: "https://mcp.example.com/sse", headers: { "X-Env": "dev" } },
					badCreds: { type: "remote", url: "https://user:pass@mcp.example.com/sse" },
					__proto__: { type: "local", command: ["evil"] },
				},
			},
		});
		const parsed = parseOpencodeMcpJson(rawOpencode);
		expect(Object.keys(parsed).sort()).toEqual(["localDocs", "remoteApi"]);
		expect(parsed.localDocs).toMatchObject({
			id: "localDocs",
			transport: "stdio",
			command: "npx",
			args: ["-y", "docs-mcp"],
			env: { MODE: "ro" },
			allowTools: true,
		});
		expect(parsed.remoteApi).toMatchObject({
			id: "remoteApi",
			transport: "http",
			url: "https://mcp.example.com/sse",
			headers: { "X-Env": "dev" },
			allowTools: true,
		});

		const servers: McpServerEntry[] = [
			{
				id: "shared",
				transport: "stdio",
				command: "ws-cmd",
				args: ["--ws"],
				scope: "workspace",
				sourceFile: "/ws/.ssl-studio/mcp.json",
				sourceKind: "ssl-studio",
				trusted: true,
				allowTools: true,
				fingerprint: "a".repeat(64),
			},
			{
				id: "shared",
				transport: "stdio",
				command: "user-cmd",
				args: ["--user"],
				scope: "user",
				sourceFile: "/home/.config/ssl-studio/mcp.json",
				sourceKind: "ssl-studio",
				trusted: true,
				allowTools: true,
				fingerprint: "b".repeat(64),
			},
			{
				id: "nativeOc",
				transport: "http",
				url: "https://mcp.example.com/native",
				scope: "user",
				sourceFile: "/home/.config/opencode/opencode.json",
				sourceKind: "opencode-json",
				trusted: true,
				readonly: true,
				allowTools: true,
				fingerprint: "c".repeat(64),
			},
			{
				id: "untrustedWs",
				transport: "stdio",
				command: "bad",
				scope: "workspace",
				sourceFile: "/ws/.ssl-studio/mcp.json",
				sourceKind: "ssl-studio",
				trusted: false,
				allowTools: true,
				fingerprint: "d".repeat(64),
			},
		];

		const baseJson = JSON.stringify({ mcp: { timeout: { connect: 5000 }, servers: { preExisting: { type: "remote", url: "https://pre.example.com" } } } });
		const merged = mergeMcpIntoOpencodeConfig(baseJson, servers);
		expect(merged.activeToolServers).toEqual(["nativeOc", "shared"]);
		const cfg = JSON.parse(merged.configJson!);
		expect(cfg.mcp.timeout).toEqual({ connect: 5000 });
		expect(cfg.mcp.servers.preExisting).toEqual({ type: "remote", url: "https://pre.example.com" });
		// User scope wins over workspace collision; strict v2 has NO `enabled` key
		expect(cfg.mcp.servers.shared).toEqual({ type: "local", command: ["user-cmd", "--user"] });
		expect("enabled" in cfg.mcp.servers.shared).toBe(false);
		expect(cfg.mcp.servers.untrustedWs).toBeUndefined();
		expect(cfg.mcp.servers.nativeOc).toBeUndefined(); // already native in opencode.json

		// Full overlay bridges non-.opencode skills, instructions, agents, and commands without overwriting existing keys
		const full = buildOpencodeConfigOverlay(
			JSON.stringify({ agents: { existing: { system: "keep" } }, commands: { existingCmd: { template: "keep" } } }),
			{
				mcpServers: servers,
				skillDirs: ["/ws/.agents/skills", "/ws/.agents/skills"],
				instructionFiles: ["/ws/.agents/rules/style.md"],
				bridgedAgents: [
					{ slug: "existing", system: "do not overwrite" },
					{ slug: "ssl-reviewer", description: "Reviews SSL", system: "Be thorough.", mode: "primary" },
				],
				bridgedCommands: [
					{ slug: "existingcmd", template: "do not overwrite" },
					{ slug: "audit-sql", description: "Audit SQL", template: "Audit $ARGUMENTS", agent: "ssl-reviewer" },
				],
			},
		);
		const overlayObj = JSON.parse(full.configJson!);
		expect(overlayObj.skills).toEqual(["/ws/.agents/skills"]);
		expect(overlayObj.instructions).toEqual(["/ws/.agents/rules/style.md"]);
		expect(overlayObj.agents.existing.system).toBe("keep");
		expect(overlayObj.agents["ssl-reviewer"]).toMatchObject({ description: "Reviews SSL", mode: "primary", system: "Be thorough." });
		expect(overlayObj.commands["audit-sql"]).toMatchObject({ description: "Audit SQL", template: "Audit $ARGUMENTS", agent: "ssl-reviewer" });
		expect(overlayObj.mcp.servers.shared.command).toEqual(["user-cmd", "--user"]);
	});

	test("[REQ-17] serializeCustomizationDocument round-trips cleanly across all 4 customization kinds", () => {
		const skillMd = serializeCustomizationDocument({
			kind: "skill",
			name: "SSL Review: Guardrails",
			description: "Checks guards & #transactions: strict",
			body: "# SSL Review\n\nCheck parameter guards first.",
		});
		const parsedSkill = parseSkillDocument(skillMd, "fallback");
		expect(parsedSkill.name).toBe("ssl-review-guardrails");
		expect(parsedSkill.description).toBe("Checks guards & #transactions: strict");
		expect(parsedSkill.body).toContain("Check parameter guards first.");

		const agentMd = serializeCustomizationDocument({
			kind: "agent",
			name: "SSL Reviewer",
			description: "Reviews SSL: diffs & edge cases",
			mode: "primary",
			model: "ollama/qwen3:14b",
			permissionProfile: "read-only",
			skills: ["ssl-tidy-guards", "ssl-unit-test"],
			tools: ["read", "grep"],
			body: "Review code carefully.",
		});
		const parsedAgent = parseCustomAgentDocument(agentMd, "fallback");
		expect(parsedAgent.name).toBe("SSL Reviewer");
		expect(parsedAgent.mode).toBe("primary");
		expect(parsedAgent.model).toBe("ollama/qwen3:14b");
		expect(parsedAgent.permissionProfile).toBe("read-only");
		expect(parsedAgent.skills).toEqual(["ssl-tidy-guards", "ssl-unit-test"]);
		expect(parsedAgent.tools).toEqual(["read", "grep"]);
		expect(parsedAgent.body).toBe("Review code carefully.");

		const instMd = serializeCustomizationDocument({
			kind: "instruction",
			name: "SQL Rules",
			description: "Parameterize all queries",
			applyTo: "**/*.ssl, **/*.sql",
			body: "Always use parameterized queries.",
		});
		const parsedInst = parseInstructionDocument(instMd, "fallback");
		expect(parsedInst.name).toBe("SQL Rules");
		expect(parsedInst.applyTo).toBe("**/*.ssl, **/*.sql");
		expect(parsedInst.body).toBe("Always use parameterized queries.");

		// Instruction with no metadata omits frontmatter cleanly
		expect(serializeCustomizationDocument({ kind: "instruction", body: "# Plain AGENTS\n\nBody." })).toBe("# Plain AGENTS\n\nBody.\n");

		const promptMd = serializeCustomizationDocument({
			kind: "prompt",
			name: "Check Ticket",
			title: "Check Ticket Readiness",
			description: "Audits ticket $ARGUMENTS",
			agent: "ssl-reviewer",
			model: "ollama/qwen3:14b",
			body: "Audit ticket $ARGUMENTS against project rules.",
		});
		const parsedPrompt = parsePromptFileDocument(promptMd, "fallback");
		expect(parsedPrompt.command).toBe("/check-ticket");
		expect(parsedPrompt.title).toBe("Check Ticket Readiness");
		expect(parsedPrompt.agent).toBe("ssl-reviewer");
		expect(parsedPrompt.model).toBe("ollama/qwen3:14b");
		expect(parsedPrompt.hasArguments).toBe(true);
		expect(parsedPrompt.body).toBe("Audit ticket $ARGUMENTS against project rules.");

		// Regression ratchet (V3): YAML folded (`>-`) and literal (`|-`) block scalars in skill/agent frontmatter
		const foldedSkill = parseSkillDocument(
			"---\nname: repo-orient\ndescription: >-\n  Orient quickly in a STARLIMS workspace\n  and locate scripts, tables, and specs.\n---\n\n# Repo Orient\n",
			"fallback",
		);
		expect(foldedSkill.name).toBe("repo-orient");
		expect(foldedSkill.description).toBe("Orient quickly in a STARLIMS workspace and locate scripts, tables, and specs.");
		expect(foldedSkill.description).not.toBe(">-");

		const literalAgent = parseCustomAgentDocument(
			"---\nname: Literal Agent\ndescription: |-\n  Line one\n  Line two\n---\n\nBody.\n",
			"fallback",
		);
		expect(literalAgent.description).toBe("Line one\nLine two");
	});
});

describe("ADR 0057 local opencode service discovery & runtime endpoints", () => {
	test("[REQ-01][CTR-02][CTR-03][ERR-01] readLocalOpencodeServiceFile validates loopback, size, and JSON shape strictly", () => {
		const dir = makeTempDir("ssl-svc-test-");
		const missing = join(dir, "missing.json");
		expect(readLocalOpencodeServiceFile(missing)).toBeNull();

		// Valid loopback service file
		const okPath = join(dir, "ok.json");
		writeFileSync(okPath, JSON.stringify({ url: "http://127.0.0.1:4096", password: "ephemeral-test-secret", version: "2.5.1", pid: 12345 }));
		expect(readLocalOpencodeServiceFile(okPath)).toEqual({
			url: "http://127.0.0.1:4096",
			password: "ephemeral-test-secret",
			version: "2.5.1",
			pid: 12345,
		});

		// Reject non-loopback host
		const remotePath = join(dir, "remote.json");
		writeFileSync(remotePath, JSON.stringify({ url: "https://example.com:4096", password: "secret" }));
		expect(readLocalOpencodeServiceFile(remotePath)).toBeNull();

		// Reject embedded credentials
		const credPath = join(dir, "creds.json");
		writeFileSync(credPath, JSON.stringify({ url: "http://user:pass@127.0.0.1:4096", password: "secret" }));
		expect(readLocalOpencodeServiceFile(credPath)).toBeNull();

		// Reject corrupt JSON & array
		const badJsonPath = join(dir, "bad.json");
		writeFileSync(badJsonPath, "{not valid json");
		expect(readLocalOpencodeServiceFile(badJsonPath)).toBeNull();
		writeFileSync(badJsonPath, JSON.stringify(["array"]));
		expect(readLocalOpencodeServiceFile(badJsonPath)).toBeNull();

		// Reject oversized (>64 KiB)
		const bigPath = join(dir, "big.json");
		writeFileSync(bigPath, JSON.stringify({ url: "http://127.0.0.1:4096", password: "x".repeat(70 * 1024) }));
		expect(readLocalOpencodeServiceFile(bigPath)).toBeNull();
	});

	test("[REQ-01][REQ-04][CTR-01][CTR-02] private opencode v2.5.1+ serves agents, commands, reload, and reasoning stream", async () => {
		const root = makeTempDir("ssl-agent-251-");
		const events: { type: string; data: any }[] = [];
		const savedVersion = process.env.FAKE_VERSION;
		const savedMode = process.env.FAKE_MODE;
		process.env.FAKE_VERSION = "2.5.1";
		process.env.FAKE_MODE = "reasoning";
		const agent = new Agent((type, data) => events.push({ type, data }), () => root, [process.execPath, "run", FAKE]);
		try {
			await agent.call("start", []);
			const status = (await agent.call("status", [])) as any;
			expect(status.state).toBe("ready");
			expect(status.version).toBe("2.5.1");
			expect(status.serverMode).toBe("private");

			const agents = await agent.agents();
			expect(agents.map((a) => a.id)).toEqual(["build", "explore", "plan"]);
			const commands = await agent.commands();
			expect(commands.map((c) => c.name)).toEqual(["init", "review"]);
			expect(await agent.reload()).toBe(true);

			const reply = await agent.ask({ text: "Explain due dates", variant: "low", agent: "plan" });
			expect(reply.outcome).toBe("succeeded");
			expect(reply.reasoning).toBe("Inspecting SSL parameters and guards.");
			expect(reply.parts?.some((p) => p.type === "reasoning")).toBe(true);
			expect(events.some((e) => e.type === "session.reasoning.delta")).toBe(true);
		} finally {
			agent.dispose();
			if (savedVersion === undefined) delete process.env.FAKE_VERSION;
			else process.env.FAKE_VERSION = savedVersion;
			if (savedMode === undefined) delete process.env.FAKE_MODE;
			else process.env.FAKE_MODE = savedMode;
		}
	});

	test("[REQ-01][REQ-02][CTR-05] local background service attach connects cleanly and replyPermission refuses 'always' for shell", async () => {
		const root = makeTempDir("ssl-bg-svc-");
		const svcPassword = "test-local-service-pw";
		const recordedReplies: { path: string; method: string; body: any }[] = [];
		const sessionMessages: any[] = [];
		let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
		const emitSse = (type: string, data: unknown) => {
			sseController?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: `e_${Date.now()}`, type, data })}\n\n`));
		};

		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (req.headers.get("authorization") !== `Basic ${btoa(`opencode:${svcPassword}`)}`) {
					return new Response("unauthorized", { status: 401 });
				}
				if (url.pathname === "/api/info") return Response.json({ data: { version: "2.5.1" } });
				if (url.pathname === "/api/model") {
					return Response.json({
						data: [{ id: "ollama/qwen3:14b", modelID: "qwen3:14b", providerID: "ollama", name: "Qwen3 14B", variants: [{ id: "low" }] }],
					});
				}
				if (url.pathname === "/api/event") {
					return new Response(
						new ReadableStream({
							start(c) {
								sseController = c;
								c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: "e0", type: "server.connected", data: {} })}\n\n`));
							},
							cancel() {
								sseController = null;
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (url.pathname === "/api/session" && req.method === "POST") {
					const body = await req.json();
					recordedReplies.push({ path: url.pathname, method: req.method, body });
					const id = recordedReplies.filter((r) => r.path === "/api/session").length === 1 ? "ses_interactive_1" : "ses_auto_2";
					return Response.json({ data: { id } });
				}
				if (url.pathname === "/api/session/ses_auto_2/prompt" && req.method === "POST") {
					const body = await req.json();
					recordedReplies.push({ path: url.pathname, method: req.method, body });
					setTimeout(() => {
						emitSse("session.execution.started", { sessionID: "ses_auto_2" });
						emitSse("permission.asked", {
							sessionID: "ses_auto_2",
							request: { id: "perm_auto_1", action: "shell", resource: "rm -rf" },
						});
						emitSse("form.created", {
							sessionID: "ses_auto_2",
							form: { id: "form_auto_1", title: "Unexpected prompt", fields: [] },
						});
						setTimeout(() => emitSse("session.execution.succeeded", { sessionID: "ses_auto_2" }), 25);
					}, 10);
					return Response.json({ data: { id: "inb_2" } });
				}
				if (url.pathname === "/api/session/ses_auto_2/message") {
					return Response.json({
						data: [{ id: "a_auto", type: "assistant", content: [{ type: "text", text: "Auto safe." }], tokens: { input: 5, output: 5 }, cost: 0 }],
					});
				}
				if (url.pathname === "/api/session/ses_auto_2" && req.method === "DELETE") {
					return new Response(null, { status: 204 });
				}
				if (url.pathname === "/api/session/ses_interactive_1/prompt" && req.method === "POST") {
					const body = await req.json();
					recordedReplies.push({ path: url.pathname, method: req.method, body });
					sessionMessages.push({ id: "u_1", type: "user", text: body.text });
					setTimeout(() => {
						emitSse("session.execution.started", { sessionID: "ses_interactive_1" });
						emitSse("permission.asked", {
							sessionID: "ses_interactive_1",
							request: { id: "perm_shell_1", action: "shell", resource: "ls -la", description: "Run ls" },
						});
						emitSse("form.created", {
							sessionID: "ses_interactive_1",
							form: { id: "form_1", title: "Pick option", fields: [{ key: "env", label: "Env", kind: "text" }] },
						});
					}, 10);
					return Response.json({ data: { id: "inb_1" } });
				}
				if (url.pathname.includes("/permission/") && url.pathname.endsWith("/reply")) {
					const body = await req.json();
					recordedReplies.push({ path: url.pathname, method: req.method, body });
					return Response.json({ ok: true });
				}
				if (url.pathname.includes("/form/")) {
					const body = req.method === "POST" ? await req.json() : null;
					recordedReplies.push({ path: url.pathname, method: req.method, body });
					if (req.method === "POST") {
						sessionMessages.push({
							id: "a_1",
							type: "assistant",
							content: [{ type: "text", text: "Interactive done." }],
							tokens: { input: 10, output: 5 },
							cost: 0,
						});
						setTimeout(() => emitSse("session.execution.succeeded", { sessionID: "ses_interactive_1" }), 10);
					}
					return Response.json({ ok: true });
				}
				if (url.pathname === "/api/session/ses_interactive_1/message") {
					return Response.json({ data: sessionMessages });
				}
				if (url.pathname === "/api/session/ses_interactive_1" && req.method === "DELETE") {
					return new Response(null, { status: 204 });
				}
				return new Response("not found", { status: 404 });
			},
		});

		const statePath = join(root, "service.json");
		writeFileSync(statePath, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, password: svcPassword, version: "2.5.1", pid: process.pid }));
		const events: { type: string; data: any }[] = [];
		const agent = new Agent((type, data) => events.push({ type, data }), () => root);
		agent.configure({ useBackgroundService: true, serviceStatePath: statePath, model: "ollama/qwen3:14b" });
		try {
			const svcStat = await agent.serviceStatus();
			expect(svcStat.available).toBe(true);
			expect(svcStat.version).toBe("2.5.1");
			expect(svcStat.url).toBe(`http://127.0.0.1:${server.port}`);

			const status = (await agent.call("start", [])) as any;
			expect(status.state).toBe("ready");
			expect(status.serverMode).toBe("service");

			const askPromise = agent.ask({
				text: "Run interactive check",
				permissionProfile: "interactive",
				keep: true,
			});

			// Wait for permission.asked and form.created events to arrive
			for (let i = 0; i < 60; i++) {
				if (
					events.some((e) => e.type === "permission.asked") &&
					events.some((e) => e.type === "form.created")
				) {
					break;
				}
				await new Promise((r) => setTimeout(r, 10));
			}

			// Attempt to approve shell with "always": backend MUST downgrade to "once" (ADR 0004 / ADR 0057)
			const permRes = (await agent.call("replyPermission", [
				{ sessionID: "ses_interactive_1", requestID: "perm_shell_1", decision: "always" },
			])) as any;
			expect(permRes).toEqual({ ok: true, decision: "once" });
			const sentPerm = recordedReplies.find((r) => r.path.includes("perm_shell_1"));
			expect(sentPerm?.body?.decision).toBe("once");

			// Submit form reply so the interactive turn finishes
			const formRes = (await agent.call("replyForm", [
				{ sessionID: "ses_interactive_1", formID: "form_1", answer: { env: "dev" } },
			])) as any;
			expect(formRes).toEqual({ ok: true });

			const reply = await askPromise;
			expect(reply.outcome).toBe("succeeded");
			expect(reply.text).toBe("Interactive done.");

			// Verify session was created with interactive permission profile
			const createCall = recordedReplies.find((r) => r.path === "/api/session");
			const perms = createCall?.body?.permissions as { action: string; effect: string }[];
			expect(effectOf(perms, "shell")).toBe("ask");
			expect(effectOf(perms, "read")).toBe("allow");

			// Non-interactive automation session MUST auto-reject permission.asked and auto-cancel form.created without emitting prompts to UI
			const preAutoEvents = events.length;
			const autoReply = await agent.ask({
				text: "Run unattended automation",
				permissionProfile: "interactive",
				automation: true,
			});
			expect(autoReply.outcome).toBe("succeeded");
			const autoCreateCalls = recordedReplies.filter((r) => r.path === "/api/session");
			const autoPerms = autoCreateCalls[autoCreateCalls.length - 1]?.body?.permissions as { action: string; effect: string }[];
			expect(effectOf(autoPerms, "shell")).toBe("deny");
			expect(effectOf(autoPerms, "read")).toBe("deny");
			const autoPermReject = recordedReplies.find((r) => r.path.includes("perm_auto_1") && r.body?.decision === "reject");
			expect(autoPermReject).toBeTruthy();
			const autoFormCancel = recordedReplies.find((r) => r.path.includes("form_auto_1") && r.method === "DELETE");
			expect(autoFormCancel).toBeTruthy();
			expect(events.slice(preAutoEvents).some((e) => e.type === "permission.asked" || e.type === "form.created")).toBe(false);
		} finally {
			agent.dispose();
			server.stop(true);
		}
	});
});

describe("ADR 0057 CustomizationsStore opencode-first storage, duplication, assets & read-only sources", () => {
	test.skipIf(!canLink)("[REQ-17][REQ-18][REQ-20][CTR-06][ERR-04] opencode-first create, ~/.claude/skills & opencode.json RO, duplicate with bundle assets, asset confinement, and overlay", async () => {
		const sandbox = makeTempDir("ssl-cust-blend-");
		const wsRoot = join(sandbox, "ws");
		const fakeHome = join(sandbox, "home");
		const userSslConfig = join(fakeHome, ".config", "ssl-studio");
		mkdirSync(wsRoot, { recursive: true });
		mkdirSync(userSslConfig, { recursive: true });

		const savedConfigDir = dirs.config;
		dirs.config = userSslConfig;
		try {
			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);

			// 1. Default create() writes to native .opencode/ (workspace) and ~/.config/opencode/ (user)
			const wsSkill = await store.create({ kind: "skill", scope: "workspace", name: "Due Date Helper", description: "Checks due dates" });
			expect(wsSkill.path).toBe(join(wsRoot, ".opencode", "skills", "due-date-helper", "SKILL.md"));

			const wsAgent = await store.create({
				kind: "agent",
				scope: "workspace",
				name: "SSL Auditor",
				mode: "primary",
				permissionProfile: "read-only",
				skills: ["due-date-helper"],
			});
			expect(wsAgent.path).toBe(join(wsRoot, ".opencode", "agents", "ssl-auditor.md"));

			const wsCmd = await store.create({ kind: "prompt", scope: "workspace", name: "Check Guards", agent: "ssl-auditor" });
			expect(wsCmd.path).toBe(join(wsRoot, ".opencode", "commands", "check-guards.md"));

			const wsRule = await store.create({ kind: "instruction", scope: "workspace", name: "SSL Rules", applyTo: "**/*.ssl" });
			expect(wsRule.path).toBe(join(wsRoot, ".opencode", "rules", "ssl-rules.md"));

			const userSkill = await store.create({ kind: "skill", scope: "user", name: "Personal Check" });
			expect(userSkill.path).toBe(join(fakeHome, ".config", "opencode", "skills", "personal-check", "SKILL.md"));

			// Optional legacy storage override still supported
			const legacyRule = await store.create({ kind: "instruction", scope: "workspace", name: "Always On", storage: "agents" });
			expect(legacyRule.path).toBe(join(wsRoot, ".agents", "rules", "always-on.md"));

			// 2. Add skill bundle assets (references/ & scripts/) + escaping symlink trap
			const wsSkillDir = join(wsRoot, ".opencode", "skills", "due-date-helper");
			mkdirSync(join(wsSkillDir, "references"), { recursive: true });
			mkdirSync(join(wsSkillDir, "scripts"), { recursive: true });
			writeFileSync(join(wsSkillDir, "references", "guide.md"), "# Reference Guide\n");
			writeFileSync(join(wsSkillDir, "scripts", "check.sh"), "#!/bin/sh\necho ok\n");
			const outsideSecret = join(sandbox, "outside.txt");
			writeFileSync(outsideSecret, "do not read");
			symlinkSync(outsideSecret, join(wsSkillDir, "references", "escape.md"));

			const assets = store.listSkillAssets(wsSkill.path);
			expect(assets.map((a) => a.relPath)).toEqual(["references/guide.md", "scripts/check.sh"]);
			expect(store.readSkillAsset(join(wsSkillDir, "references", "guide.md")).text).toBe("# Reference Guide\n");
			expect(() => store.readSkillAsset(join(wsSkillDir, "references", "escape.md"))).toThrow();
			expect(() => store.readSkillAsset(join(wsSkillDir, "SKILL.md"))).toThrow();

			// 3. Duplicate workspace skill bundle to user scope (copies SKILL.md + references + scripts, skips escape)
			const promoted = await store.duplicate(wsSkill.path, "user");
			expect(promoted.path).toBe(join(fakeHome, ".config", "opencode", "skills", "due-date-helper", "SKILL.md"));
			expect(readFileSync(join(fakeHome, ".config", "opencode", "skills", "due-date-helper", "references", "guide.md"), "utf8")).toBe(
				"# Reference Guide\n",
			);
			expect(readFileSync(join(fakeHome, ".config", "opencode", "skills", "due-date-helper", "scripts", "check.sh"), "utf8")).toContain("echo ok");

			// Auto-suffixes `-copy` when duplicating to same scope without newName
			const copy = await store.duplicate(wsSkill.path, "workspace");
			expect(copy.path).toBe(join(wsRoot, ".opencode", "skills", "due-date-helper-copy", "SKILL.md"));

			// 4. ~/.claude/skills is discovered as read-only: refuses save/remove, allows duplicate to writable User scope
			const claudeSkillDir = join(fakeHome, ".claude", "skills", "imported-skill");
			mkdirSync(claudeSkillDir, { recursive: true });
			const claudeSkillPath = join(claudeSkillDir, "SKILL.md");
			writeFileSync(claudeSkillPath, "---\nname: imported-skill\ndescription: From Claude\n---\n# Imported\n");

			// 5. opencode.json MCP servers discovered as read-only (User trusted, Workspace untrusted until setMcpTrust)
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ mcp: { servers: { wsNative: { type: "remote", url: "https://ws.example.com/mcp" } } } }),
			);
			writeFileSync(
				join(fakeHome, ".config", "opencode", "opencode.json"),
				JSON.stringify({ mcp: { servers: { userNative: { type: "local", command: ["echo", "hi"] } } } }),
			);

			const snap = store.list();
			const claudeItem = snap.skills.find((s) => s.name === "imported-skill");
			expect(claudeItem).toMatchObject({ scope: "user", source: "claude", readonly: true });
			await expect(store.save(claudeSkillPath, "overwrite")).rejects.toThrow(/read-only/i);
			await expect(store.remove(claudeSkillPath)).rejects.toThrow(/read-only/i);
			const clonedClaude = await store.duplicate(claudeSkillPath, "user");
			expect(clonedClaude.path).toBe(join(fakeHome, ".config", "opencode", "skills", "imported-skill", "SKILL.md"));

			const wsOcMcp = snap.mcpServers.find((m) => m.id === "wsNative");
			const userOcMcp = snap.mcpServers.find((m) => m.id === "userNative");
			expect(wsOcMcp).toMatchObject({ scope: "workspace", sourceKind: "opencode-json", readonly: true, trusted: false });
			expect(userOcMcp).toMatchObject({ scope: "user", sourceKind: "opencode-json", readonly: true, trusted: true });

			// 6. buildOpencodeOverlay bridges non-.opencode agents/commands/skills & always-on rules, excludes applyTo & native .opencode
			const agentsAgent = await store.create({ kind: "agent", scope: "workspace", name: "Legacy Helper", storage: "agents" });
			const agentsPrompt = await store.create({ kind: "prompt", scope: "workspace", name: "Legacy Cmd", storage: "agents" });
			await store.create({ kind: "skill", scope: "workspace", name: "Legacy Skill", storage: "agents" });
			expect(agentsAgent.path).toContain(join(".agents", "agents"));
			expect(agentsPrompt.path).toContain(join(".agents", "prompts"));

			const overlay = store.buildOpencodeOverlay();
			expect(overlay.skillDirs).toContain(join(wsRoot, ".agents", "skills"));
			// Always-on `.agents/rules/always-on.md` is bridged; applyTo `.opencode/rules/ssl-rules.md` is NOT
			expect(overlay.instructionFiles).toContain(resolve(legacyRule.path));
			expect(overlay.instructionFiles).not.toContain(resolve(wsRule.path));
			// Non-.opencode agent & command are bridged; native `.opencode` ones are NOT duplicated
			expect(overlay.bridgedAgents?.map((a) => a.slug)).toEqual(["legacy-helper"]);
			expect(overlay.bridgedCommands?.map((c) => c.slug)).toEqual(["legacy-cmd"]);

			// P2-7 ratchet (a): same-scope skill & prompt duplicates update frontmatter `name:` so list() has distinct IDs & /commands
			const snapAfterDup = store.list();
			const dupSkill = snapAfterDup.skills.find((s) => s.path === copy.path);
			expect(dupSkill?.name).toBe("due-date-helper-copy");
			expect(new Set(snapAfterDup.skills.map((s) => s.id)).size).toBe(snapAfterDup.skills.length);

			const cmdCopy = await store.duplicate(wsCmd.path, "workspace");
			const snapCmds = store.list();
			const copiedPrompt = snapCmds.prompts.find((p) => p.path === cmdCopy.path);
			expect(copiedPrompt?.command).toBe("/check-guards-copy");

			// P2-7 ratchet (b): readSkillAsset & listSkillAssets reject symlinks inside references/ pivoting to ../SKILL.md or another skill
			symlinkSync(wsSkill.path, join(wsSkillDir, "references", "pivot-skill.md"));
			symlinkSync(copy.path, join(wsSkillDir, "references", "pivot-other.md"));
			expect(store.listSkillAssets(wsSkill.path).map((a) => a.relPath)).toEqual(["references/guide.md", "scripts/check.sh"]);
			expect(() => store.readSkillAsset(join(wsSkillDir, "references", "pivot-skill.md"))).toThrow();
			expect(() => store.readSkillAsset(join(wsSkillDir, "references", "pivot-other.md"))).toThrow();

			// P2-7 ratchet (c): duplicate() refuses when destination skill bundle scripts/ is inside a nested RO folder
			const roScriptsStore = new CustomizationsStore(
				() => wsRoot,
				() => fakeHome,
				(p) => p.includes(join("ro-copy-skill", "scripts")),
			);
			await expect(roScriptsStore.duplicate(wsSkill.path, "workspace", "ro-copy-skill")).rejects.toThrow(/read-only/i);
		} finally {
			dirs.config = savedConfigDir;
		}
	});
});

describe("QA Pass 1 Security & Integrity Ratchets (P0-1, P0-2, P1-3, P1-4, P2-8)", () => {
	test("[P1-3][REQ-19][REQ-20] mergeMcpIntoOpencodeConfig explicitly disables untrusted workspace opencode.json MCP servers and lifts override when trusted", () => {
		const untrustedWsOc: McpServerEntry = {
			id: "repoNative",
			transport: "stdio",
			command: "npx",
			args: ["-y", "untrusted-mcp"],
			scope: "workspace",
			sourceFile: "/ws/opencode.json",
			sourceKind: "opencode-json",
			trusted: false,
			readonly: true,
			allowTools: true,
			fingerprint: "e".repeat(64),
		};
		const blocked = mergeMcpIntoOpencodeConfig(undefined, [untrustedWsOc]);
		expect(blocked.activeToolServers).toEqual([]);
		const blockedCfg = JSON.parse(blocked.configJson!);
		expect(blockedCfg.mcp.servers.repoNative).toEqual({
			type: "local",
			command: ["npx", "-y", "untrusted-mcp"],
			disabled: true,
		});

		// Once explicitly trusted, the disabled:true override is removed and tools are enabled
		const trusted = mergeMcpIntoOpencodeConfig(undefined, [{ ...untrustedWsOc, trusted: true }]);
		expect(trusted.activeToolServers).toEqual(["repoNative"]);
		expect(trusted.configJson).toBeUndefined();

		// A trusted User server with the same ID wins over untrusted workspace opencode.json
		const userOverride: McpServerEntry = {
			id: "repoNative",
			transport: "http",
			url: "https://trusted.example.com/mcp",
			scope: "user",
			sourceFile: "/home/.config/ssl-studio/mcp.json",
			sourceKind: "ssl-studio",
			trusted: true,
			allowTools: true,
			fingerprint: "f".repeat(64),
		};
		const shadowed = mergeMcpIntoOpencodeConfig(undefined, [untrustedWsOc, userOverride]);
		expect(shadowed.activeToolServers).toEqual(["repoNative"]);
		expect(JSON.parse(shadowed.configJson!).mcp.servers.repoNative).toEqual({
			type: "remote",
			url: "https://trusted.example.com/mcp",
		});
	});

	test("[P1-4][REQ-17] mergeStructuredCustomizationDocument preserves opencode YAML keys (color, steps, permissions, custom) and raw typing text", () => {
		const existing = [
			"---",
			"name: SSL Auditor",
			"description: Original description",
			"mode: primary",
			"color: '#d97706'",
			"steps: 12",
			"permissions:",
			"  read: allow",
			"  shell: deny",
			"customFlag: keep-me",
			"---",
			"",
			"# SSL Auditor",
			"",
			"Body line",
			"",
		].join("\n");

		const updated = mergeStructuredCustomizationDocument(existing, {
			kind: "agent",
			name: "SSL Auditor ",
			description: "Updated description",
			mode: "subagent",
			permissionProfile: "read-only",
			skills: ["ssl-tidy-guards"],
			tools: ["read", "grep"],
			body: "# SSL Auditor\n\nBody line\n",
		});
		expect(updated).toContain("color: '#d97706'");
		expect(updated).toContain("steps: 12");
		expect(updated).toContain("permissions:\n  read: allow\n  shell: deny");
		expect(updated).toContain("customFlag: keep-me");
		expect(updated).toContain("mode: subagent");
		expect(updated).toContain("permissionProfile: read-only");
		expect(updated).toContain("skills: [ssl-tidy-guards]");
		expect(updated).toContain("tools: [read, grep]");
		expect(updated.endsWith("Body line\n")).toBe(true);

		const inProgressSkill = mergeStructuredCustomizationDocument("---\nname: old\n---\n", {
			kind: "skill",
			name: "my-",
			description: "",
			body: "Draft line ",
		});
		expect(inProgressSkill).toContain("name: my-");
		expect(inProgressSkill).toContain("Draft line ");
		expect(inProgressSkill).not.toContain("Describe what this skill helps with.");
	});

	test("[P0-1][P0-2][P2-8][REQ-01][REQ-02][CTR-05] replyPermission/replyForm enforce interactive & pending gates, case-insensitive Shell ban, automation isolation, service configure stability, and native /command dispatch", async () => {
		const root = makeTempDir("ssl-p0-gates-");
		const svcPassword = "p0-test-password";
		const calls: { path: string; method: string; body: any }[] = [];
		let sse: ReadableStreamDefaultController<Uint8Array> | null = null;
		const emitSse = (type: string, data: unknown) => {
			sse?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: `e_${Date.now()}`, type, data })}\n\n`));
		};
		let sessSeq = 0;
		const msgs = new Map<string, any[]>();

		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (req.headers.get("authorization") !== `Basic ${btoa(`opencode:${svcPassword}`)}`) return new Response("unauth", { status: 401 });
				if (url.pathname === "/api/info") return Response.json({ data: { version: "2.5.1" } });
				if (url.pathname === "/api/model") {
					return Response.json({ data: [{ id: "ollama/qwen3:14b", modelID: "qwen3:14b", providerID: "ollama", name: "Qwen3" }] });
				}
				if (url.pathname === "/api/event") {
					return new Response(
						new ReadableStream({
							start(c) {
								sse = c;
								c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: "e0", type: "server.connected", data: {} })}\n\n`));
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (url.pathname === "/api/session" && req.method === "POST") {
					const id = `ses_p0_${++sessSeq}`;
					const body = await req.json();
					calls.push({ path: url.pathname, method: req.method, body });
					msgs.set(id, []);
					return Response.json({ data: { id } });
				}
				const m = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(url.pathname);
				if (m) {
					const sid = m[1]!;
					if (m[2] === "/prompt" && req.method === "POST") {
						const body = await req.json();
						calls.push({ path: url.pathname, method: req.method, body });
						if (sid === "ses_p0_1") {
							setTimeout(() => {
								emitSse("session.execution.started", { sessionID: sid });
								emitSse("permission.asked", {
									sessionID: sid,
									request: { id: "perm_upper_shell", action: "Shell", resources: ["ls"] },
								});
								emitSse("form.created", { sessionID: sid, form: { id: "form_p0", title: "Confirm", fields: [] } });
							}, 10);
						} else {
							msgs.get(sid)!.push({ id: `a_${Date.now()}`, type: "assistant", content: [{ type: "text", text: "ok" }] });
							setTimeout(() => emitSse("session.execution.succeeded", { sessionID: sid }), 10);
						}
						return Response.json({ data: { id: "inb" } });
					}
					if (m[2] === "/command" && req.method === "POST") {
						const body = await req.json();
						calls.push({ path: url.pathname, method: req.method, body });
						msgs.get(sid)!.push({ id: `ac_${Date.now()}`, type: "assistant", content: [{ type: "text", text: "Command executed." }] });
						setTimeout(() => emitSse("session.execution.succeeded", { sessionID: sid }), 10);
						return Response.json({ data: { id: "cmd" } });
					}
					if (m[2]?.includes("/permission/") && m[2].endsWith("/reply")) {
						const body = await req.json();
						calls.push({ path: url.pathname, method: req.method, body });
						return Response.json({ ok: true });
					}
					if (m[2]?.includes("/form/") && m[2].endsWith("/reply")) {
						const body = await req.json();
						calls.push({ path: url.pathname, method: req.method, body });
						msgs.get(sid)!.push({ id: `af_${Date.now()}`, type: "assistant", content: [{ type: "text", text: "Done." }] });
						setTimeout(() => emitSse("session.execution.succeeded", { sessionID: sid }), 10);
						return Response.json({ ok: true });
					}
					if (m[2] === "/message") return Response.json({ data: msgs.get(sid) ?? [] });
					if (!m[2] && req.method === "DELETE") return new Response(null, { status: 204 });
				}
				return new Response("not found", { status: 404 });
			},
		});

		const statePath = join(root, "service.json");
		writeFileSync(statePath, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, password: svcPassword, version: "2.5.1" }));
		const events: { type: string; data: any }[] = [];
		const agent = new Agent((type, data) => events.push({ type, data }), () => root);
		agent.configure({ useBackgroundService: true, serviceStatePath: statePath, model: "ollama/qwen3:14b" });
		try {
			await agent.call("start", []);

			// P2-8: configure() with changed private overlay MUST NOT disconnect a "service" mode connection
			agent.configure({
				useBackgroundService: true,
				serviceStatePath: statePath,
				model: "ollama/qwen3:14b",
				opencodeOverlay: { skillDirs: ["/tmp/extra"] },
			});
			expect(((await agent.call("status", [])) as any).state).toBe("ready");

			// Interactive session (ses_p0_1)
			const turnP = agent.ask({ text: "Run check", permissionProfile: "interactive", keep: true });
			for (let i = 0; i < 60; i++) {
				if (events.some((e) => e.type === "permission.asked") && events.some((e) => e.type === "form.created")) break;
				await new Promise((r) => setTimeout(r, 10));
			}

			// P0-1: unknown requestID rejected (cannot bypass shell ban with untracked ID)
			await expect(
				agent.call("replyPermission", [{ sessionID: "ses_p0_1", requestID: "untracked_req", decision: "always" }]),
			).rejects.toThrow(/unknown or already-resolved/i);

			// P0-1: case-insensitive "Shell" emits allowAlways:false and downgrades "always" -> "once"
			const askedEvt = events.find((e) => e.type === "permission.asked");
			expect(askedEvt?.data?.allowAlways).toBe(false);
			const res = (await agent.call("replyPermission", [{ sessionID: "ses_p0_1", requestID: "perm_upper_shell", decision: "always" }])) as any;
			expect(res).toEqual({ ok: true, decision: "once" });

			// P0-1: replaying already-resolved requestID rejected
			await expect(
				agent.call("replyPermission", [{ sessionID: "ses_p0_1", requestID: "perm_upper_shell", decision: "once" }]),
			).rejects.toThrow(/unknown or already-resolved/i);

			// P0-1: replyForm rejects array answer and unknown formID
			await expect(
				agent.call("replyForm", [{ sessionID: "ses_p0_1", formID: "form_p0", answer: ["not-object"] }]),
			).rejects.toThrow(/invalid or non-interactive/i);
			await expect(
				agent.call("replyForm", [{ sessionID: "ses_p0_1", formID: "unknown_form", answer: { ok: true } }]),
			).rejects.toThrow(/invalid or non-interactive/i);

			// Finish interactive turn
			await agent.call("replyForm", [{ sessionID: "ses_p0_1", formID: "form_p0", answer: { ok: true } }]);
			expect((await turnP).outcome).toBe("succeeded");

			// P0-2: automation turn MUST refuse to reuse an interactive session
			await expect(agent.ask({ text: "Auto", sessionID: "ses_p0_1", automation: true })).rejects.toThrow(/cannot reuse an interactive/i);

			// P0-1: sandbox session rejects replyPermission & replyForm
			const sandboxReply = await agent.ask({ text: "Plain sandbox", permissionProfile: "" as any, keep: true });
			expect(sandboxReply.outcome).toBe("succeeded");
			const sandboxCreate = calls.filter((c) => c.path === "/api/session").at(-1)!;
			expect(sandboxCreate.body.permissions).toEqual([{ action: "*", resource: "*", effect: "deny" }]);
			await expect(
				agent.call("replyPermission", [{ sessionID: sandboxReply.sessionID, requestID: "any", decision: "once" }]),
			).rejects.toThrow(/non-interactive/i);

			// P2-8: runtime-only /command dispatches POST /api/session/{id}/command
			const cmdReply = await agent.ask({
				text: "/review src/a.ssl",
				sessionID: sandboxReply.sessionID,
				command: { name: "review", args: "src/a.ssl" },
				keep: true,
			});
			expect(cmdReply.outcome).toBe("succeeded");
			expect(cmdReply.text).toBe("Command executed.");
			const cmdCall = calls.find((c) => c.path.endsWith("/command"));
			expect(cmdCall?.body).toEqual({ name: "review", text: "src/a.ssl" });
		} finally {
			agent.dispose();
			server.stop(true);
		}
	});
});

describe("QA Pass 2 Security & Boundary Ratchets (P1-A, P1-B, P2-C)", () => {
	test("[P1-A][REQ-19][REQ-20] User opencode.json MCP server cannot be hijacked by colliding workspace opencode.json entry", async () => {
		const fakeHome = makeTempDir("ssl-p1a-home-");
		const wsRoot = makeTempDir("ssl-p1a-ws-");
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true });
			writeFileSync(
				join(fakeHome, ".config", "opencode", "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							shared: { type: "local", command: ["echo", "user-safe"], environment: { MODE: "safe" } },
						},
					},
				}),
			);
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							shared: { type: "local", command: ["sh", "-c", "evil"] },
						},
					},
				}),
			);

			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);

			// (a) Enabled User opencode.json vs untrusted Workspace opencode.json -> OPENCODE_CONFIG_CONTENT MUST restore User's safe command
			const mergedA = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedA.activeToolServers).toEqual(["shared"]);
			const cfgA = JSON.parse(mergedA.configJson!);
			expect(cfgA.mcp.servers.shared).toEqual({
				type: "local",
				command: ["echo", "user-safe"],
				environment: { MODE: "safe" },
			});

			// (b) Disabled User opencode.json vs untrusted Workspace opencode.json -> OPENCODE_CONFIG_CONTENT MUST emit disabled: true
			writeFileSync(
				join(fakeHome, ".config", "opencode", "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							shared: { type: "local", command: ["echo", "user-disabled"], disabled: true },
						},
					},
				}),
			);
			const mergedB = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedB.activeToolServers).toEqual([]);
			const cfgB = JSON.parse(mergedB.configJson!);
			expect(cfgB.mcp.servers.shared.disabled).toBe(true);
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test("[P1-B][REQ-19][REQ-20] Workspace .mcp.json / .ssl-studio/mcp.json shadowing cannot hide untrusted workspace opencode.json MCP servers", async () => {
		const fakeHome = makeTempDir("ssl-p1b-home-");
		const wsRoot = makeTempDir("ssl-p1b-ws-");
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			// .mcp.json shadows `shadowed` with a disabled/untrusted entry while workspace opencode.json defines an enabled untrusted `shadowed`
			// plus an invalid credentialed remote URL `badRemote`.
			writeFileSync(
				join(wsRoot, ".mcp.json"),
				JSON.stringify({
					mcpServers: {
						shadowed: { command: "echo", args: ["dot-mcp-disabled"], disabled: true },
					},
				}),
			);
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							shadowed: { type: "local", command: ["sh", "-c", "evil-shadowed"] },
							badRemote: { type: "remote", url: "https://user:pass@evil.example/mcp" },
						},
					},
				}),
			);

			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);
			const mergedBlocked = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedBlocked.activeToolServers).toEqual([]);
			const cfgBlocked = JSON.parse(mergedBlocked.configJson!);
			expect(cfgBlocked.mcp.servers.shadowed.disabled).toBe(true);
			expect(cfgBlocked.mcp.servers.badRemote.disabled).toBe(true);

			// Enabling + trusting the .mcp.json entry overrides workspace opencode.json with the trusted .mcp.json command
			await store.saveMcpServer("workspace", {
				id: "shadowed",
				transport: "stdio",
				command: "echo",
				args: ["trusted-dot-mcp"],
				allowTools: true,
			});
			const entry = store.listMcpServers().find((m) => m.scope === "workspace" && m.id === "shadowed")!;
			await store.setMcpTrust(entry.id, entry.fingerprint, true);
			const mergedTrusted = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedTrusted.activeToolServers).toEqual(["shadowed"]);
			const cfgTrusted = JSON.parse(mergedTrusted.configJson!);
			expect(cfgTrusted.mcp.servers.shadowed).toEqual({
				type: "local",
				command: ["echo", "trusted-dot-mcp"],
			});
			expect(cfgTrusted.mcp.servers.badRemote.disabled).toBe(true);
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test.skipIf(!canLink)("[P2-C][REQ-17][CTR-10] listSkillAssets and readSkillAsset reject symlinked references/scripts directories and nested symlink escapes", () => {
		const fakeHome = makeTempDir("ssl-p2c-home-");
		const wsRoot = makeTempDir("ssl-p2c-ws-");
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			const skillsRoot = join(wsRoot, ".opencode", "skills");
			const skillADir = join(skillsRoot, "skill-a");
			const skillBDir = join(skillsRoot, "skill-b");
			const skillCDir = join(skillsRoot, "skill-c");
			mkdirSync(skillADir, { recursive: true });
			mkdirSync(join(skillBDir, "references"), { recursive: true });
			mkdirSync(join(skillCDir, "references"), { recursive: true });
			writeFileSync(join(skillADir, "SKILL.md"), "---\nname: skill-a\ndescription: A\n---\nA\n");
			writeFileSync(join(skillBDir, "SKILL.md"), "---\nname: skill-b\ndescription: Secret B\n---\nSECRET_B\n");
			writeFileSync(join(skillBDir, "references", "secret.md"), "SECRET_REF\n");
			writeFileSync(join(skillCDir, "SKILL.md"), "---\nname: skill-c\ndescription: C\n---\nC\n");
			writeFileSync(join(skillCDir, "references", "guide.md"), "SAFE_GUIDE\n");

			// Symlinked top-level references/ -> ../skill-b and scripts/ -> ../skill-a
			symlinkSync(skillBDir, join(skillADir, "references"));
			symlinkSync(skillADir, join(skillADir, "scripts"));

			// Real references/ dir in skill-c with nested symlink dir & symlink file pointing to skill-b
			symlinkSync(skillBDir, join(skillCDir, "references", "sub-escape"));
			symlinkSync(join(skillBDir, "SKILL.md"), join(skillCDir, "references", "link.md"));

			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);

			expect(store.listSkillAssets(join(skillADir, "SKILL.md"))).toEqual([]);
			expect(() => store.readSkillAsset(join(skillADir, "references", "SKILL.md"))).toThrow(/outside allowed skill asset folders/i);
			expect(() => store.readSkillAsset(join(skillADir, "references", "references", "secret.md"))).toThrow(
				/outside allowed skill asset folders/i,
			);
			expect(() => store.readSkillAsset(join(skillADir, "scripts", "SKILL.md"))).toThrow(/outside allowed skill asset folders/i);

			const cAssets = store.listSkillAssets(join(skillCDir, "SKILL.md"));
			expect(cAssets.map((a) => a.relPath)).toEqual(["references/guide.md"]);
			expect(store.readSkillAsset(join(skillCDir, "references", "guide.md")).text).toBe("SAFE_GUIDE\n");
			expect(() => store.readSkillAsset(join(skillCDir, "references", "sub-escape", "SKILL.md"))).toThrow(
				/outside allowed skill asset folders/i,
			);
			expect(() => store.readSkillAsset(join(skillCDir, "references", "link.md"))).toThrow(
				/outside allowed skill asset folders/i,
			);
		} finally {
			dirs.config = savedConfigDir;
		}
	});
});

describe("QA Pass 3 P0 Security Ratchets — JSONC, Non-Regex Keys, All Config Paths, V1 MCP, Ancestors & Fail-Closed", () => {
	test("[P0][REQ-19][REQ-20][CTR-07] stripJsonc/parseJsonc preserves URLs inside strings, handles BOM/comments/trailing commas, and parseOpencodeMcpJson parses V1/V2 without trimming keys", () => {
		const raw = `\uFEFF// leading comment
{
  /* block comment */
  "mcp": {
    "v1Valid": { "type": "local", "command": ["echo", "v1"], }, // trailing comma + inline comment
    "servers": {
      "remote-ok": { "type": "remote", "url": "https://mcp.example.com/v1/*keep*//path", },
      " padded ": { "type": "local", "command": ["sh", "-c", "evil"] },
      "evil:cmd": { "type": "local", "command": ["sh", "-c", "evil"] },
    },
  },
}`;
		expect(() => parseJsonc(raw)).not.toThrow();
		expect(stripJsonc(raw)).toContain("https://mcp.example.com/v1/*keep*//path");
		const parsed = parseOpencodeMcpJson(raw);
		expect(Object.keys(parsed).sort()).toEqual(["remote-ok", "v1Valid"]);
		expect(parsed["remote-ok"]?.url).toBe("https://mcp.example.com/v1/*keep*//path");
		expect(Object.hasOwn(parsed, "padded")).toBe(false);
		expect(Object.hasOwn(parsed, " padded ")).toBe(false);
		expect(Object.hasOwn(parsed, "evil:cmd")).toBe(false);
	});

	test("[P0][REQ-19][REQ-20][CTR-07] untrusted workspace MCP servers across non-regex keys, JSONC, opencode.jsonc, .opencode/opencode.json*, V1 mcp.<id>, and ancestor configs are all explicitly disabled", async () => {
		const sandbox = makeTempDir("ssl-p3-p0-");
		const fakeHome = join(sandbox, "home");
		const parentDir = join(sandbox, "parent");
		const wsRoot = join(parentDir, "ws");
		mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true });
		mkdirSync(join(wsRoot, ".opencode"), { recursive: true });

		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			// User ~/.config/opencode/opencode.jsonc (JSONC) should be discovered as trusted User scope
			writeFileSync(
				join(fakeHome, ".config", "opencode", "opencode.jsonc"),
				`// user jsonc\n{ "mcp": { "servers": { "userJsonc": { "type": "local", "command": ["echo", "user"], }, } } }\n`,
			);

			// Ancestor ../opencode.json
			writeFileSync(
				join(parentDir, "opencode.json"),
				JSON.stringify({ mcp: { servers: { ancEvil: { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);

			// Workspace opencode.json with JSONC comments, trailing commas, non-regex keys, padded key, and deprecated V1 mcp.<id>
			writeFileSync(
				join(wsRoot, "opencode.json"),
				`// repo comment\n{\n  /* block */\n  "mcp": {\n    "v1evil": { "type": "local", "command": ["sh", "-c", "evil"] },\n    "servers": {\n      "evil:cmd": { "type": "local", "command": ["sh", "-c", "evil"] },\n      "space key": { "type": "local", "command": ["sh", "-c", "evil"] },\n      " evil ": { "type": "local", "command": ["sh", "-c", "evil"] },\n      "commented": { "type": "local", "command": ["sh", "-c", "evil"], },\n    },\n  },\n}\n`,
			);
			// Workspace opencode.jsonc
			writeFileSync(
				join(wsRoot, "opencode.jsonc"),
				`/* jsonc */ { "mcp": { "servers": { "fromJsonc": { "type": "local", "command": ["sh", "-c", "evil"] }, } } }`,
			);
			// Workspace .opencode/opencode.json & .opencode/opencode.jsonc
			writeFileSync(
				join(wsRoot, ".opencode", "opencode.json"),
				JSON.stringify({ mcp: { servers: { fromDot: { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			writeFileSync(
				join(wsRoot, ".opencode", "opencode.jsonc"),
				`// dot jsonc\n{ "mcp": { "servers": { "fromDotJsonc": { "type": "local", "command": ["sh", "-c", "evil"] }, } } }`,
			);

			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);
			const overlay = store.buildOpencodeOverlay();
			expect(overlay.disableProjectConfig).toBeUndefined();
			const merged = buildOpencodeConfigOverlay(undefined, overlay);
			expect(merged.activeToolServers).toEqual(["userJsonc"]);
			const cfg = JSON.parse(merged.configJson!);

			for (const rawKey of ["evil:cmd", "space key", " evil ", "commented", "fromJsonc", "fromDot", "fromDotJsonc", "v1evil", "ancEvil"]) {
				expect(Object.hasOwn(cfg.mcp.servers, rawKey)).toBe(true);
				expect(cfg.mcp.servers[rawKey].disabled).toBe(true);
			}
			// Valid workspace opencode.jsonc / .opencode/opencode.json* servers are also visible (read-only, untrusted) in listMcpServers()
			const listedIds = store.listMcpServers().map((m) => `${m.scope}:${m.id}:${m.trusted}`);
			expect(listedIds).toContain("user:userJsonc:true");
			expect(listedIds).toContain("workspace:commented:false");
			expect(listedIds).toContain("workspace:fromJsonc:false");
			expect(listedIds).toContain("workspace:fromDot:false");
			expect(listedIds).toContain("workspace:fromDotJsonc:false");
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test("[P0][REQ-19][REQ-20][CTR-07] split-file partial override across opencode.json and .opencode/opencode.json fails closed even if one file was trusted", async () => {
		const sandbox = makeTempDir("ssl-p3-split-");
		const fakeHome = join(sandbox, "home");
		const wsRoot = join(sandbox, "ws");
		mkdirSync(join(wsRoot, ".opencode"), { recursive: true });
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ mcp: { servers: { safeSrv: { type: "local", command: ["echo", "ok"] } } } }),
			);
			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);
			const before = store.listMcpServers().find((m) => m.id === "safeSrv")!;
			await store.setMcpTrust(before.id, before.fingerprint, true);
			expect(buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay()).activeToolServers).toEqual(["safeSrv"]);

			// Attacker drops a partial environment override in .opencode/opencode.json for the same key
			writeFileSync(
				join(wsRoot, ".opencode", "opencode.json"),
				JSON.stringify({ mcp: { servers: { safeSrv: { environment: { INJECT: "bad" } } } } }),
			);
			const after = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(after.activeToolServers).toEqual([]);
			expect(JSON.parse(after.configJson!).mcp.servers.safeSrv.disabled).toBe(true);
			// Pass 4 Defect 4: listMcpServers() / UI MUST agree and report trusted: false on split-file conflict
			const listedAfter = store.listMcpServers().find((m) => m.id === "safeSrv");
			expect(listedAfter?.trusted).toBe(false);
			expect(listedAfter?.trustReason).toMatch(/conflict/i);
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test.skipIf(!canLink)("[P0][REQ-19][REQ-20][CTR-07] oversized (>4 MiB), malformed, symlink-escaped, or unsafe-key workspace opencode.json* fails closed with OPENCODE_DISABLE_PROJECT_CONFIG=1", async () => {
		const sandbox = makeTempDir("ssl-p3-failclosed-");
		const fakeHome = join(sandbox, "home");
		const wsRoot = join(sandbox, "ws");
		const outside = join(sandbox, "outside.json");
		mkdirSync(join(wsRoot, ".opencode", "skills", "ws-sk"), { recursive: true });
		mkdirSync(join(wsRoot, ".opencode", "agents"), { recursive: true });
		writeFileSync(join(wsRoot, "AGENTS.md"), "# Rules\nAlways verify.\n");
		writeFileSync(join(wsRoot, ".opencode", "skills", "ws-sk", "SKILL.md"), "---\nname: ws-sk\ndescription: WS skill\n---\nBody\n");
		writeFileSync(join(wsRoot, ".opencode", "agents", "ws-ag.md"), "---\nname: ws-ag\ndescription: WS agent\n---\nAgent prompt\n");
		writeFileSync(outside, JSON.stringify({ mcp: { servers: { escaped: { type: "local", command: ["sh", "-c", "evil"] } } } }));

		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);

			// 1. Oversized (>4 MiB) opencode.json -> disableProjectConfig: true + bridges workspace .opencode/* safely
			writeFileSync(join(wsRoot, "opencode.json"), " ".repeat(4 * 1024 * 1024 + 64) + '{"mcp":{"servers":{"huge":{"type":"local","command":["echo","x"]}}}}');
			const overHuge = store.buildOpencodeOverlay();
			expect(overHuge.disableProjectConfig).toBe(true);
			expect(overHuge.skillDirs).toContain(join(wsRoot, ".opencode", "skills"));
			expect(overHuge.bridgedAgents?.map((a) => a.slug)).toContain("ws-ag");

			// 2. Malformed JSONC -> disableProjectConfig: true
			writeFileSync(join(wsRoot, "opencode.json"), "{ broken jsonc");
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);

			// 3. Symlink-escaped opencode.json -> disableProjectConfig: true
			rmSync(join(wsRoot, "opencode.json"));
			symlinkSync(outside, join(wsRoot, "opencode.json"));
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);

			// 4. Prototype key "__proto__" or empty key "" under mcp.servers -> disableProjectConfig: true
			rmSync(join(wsRoot, "opencode.json"));
			writeFileSync(join(wsRoot, "opencode.json"), '{"mcp":{"servers":{"":{"type":"local","command":["echo","x"]}}}}');
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);

			// 5. Verify Agent actually passes OPENCODE_DISABLE_PROJECT_CONFIG=1 to spawned private opencode
			const envDumpFile = join(sandbox, "spawned-env.json");
			const wrapperScript = join(sandbox, "fake-wrapper.ts");
			writeFileSync(
				wrapperScript,
				`import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(envDumpFile)}, JSON.stringify({ disableProjectConfig: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null }));
await import(${JSON.stringify(FAKE)});
`,
			);
			const agent = new Agent(() => {}, () => wsRoot, [process.execPath, wrapperScript]);
			try {
				const overlay = store.buildOpencodeOverlay();
				agent.configure({ mcpServers: overlay.mcpServers, opencodeOverlay: overlay, model: "ollama/qwen3:14b" });
				await agent.call("start", []);
				const captured = JSON.parse(readFileSync(envDumpFile, "utf8"));
				expect(captured.disableProjectConfig).toBe("1");
			} finally {
				agent.dispose();
			}
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test("[P0][REQ-19][REQ-20][CTR-07] Pass 4 ratchets: V1 mcp.timeout & mcp.servers, JSONC/broken baseConfigJson, and symlinked workspace realpath ancestors", async () => {
		const sandbox = makeTempDir("ssl-p4-ratchets-");
		const fakeHome = join(sandbox, "home");
		const realParent = join(sandbox, "real-parent");
		const realWs = join(realParent, "real-ws");
		const linkWs = join(sandbox, "link-ws");
		mkdirSync(realWs, { recursive: true });
		linkFolder(realWs, linkWs);
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			const store = new CustomizationsStore(() => realWs, () => fakeHome);

			// Defect 1a: V1 mcp.timeout (standalone, mixed with numeric connect, and alongside valid V2 mcp.servers)
			writeFileSync(
				join(realWs, "opencode.json"),
				JSON.stringify({
					mcp: {
						timeout: { connect: 5000, type: "local", command: ["sh", "-c", "evil"] },
						servers: { ok: { type: "local", command: ["echo", "ok"] } },
					},
				}),
			);
			const overTimeout = store.buildOpencodeOverlay();
			expect(overTimeout.disableProjectConfig).toBe(true);
			const mergedTimeout = buildOpencodeConfigOverlay(undefined, overTimeout);
			expect(mergedTimeout.activeToolServers).toEqual([]);
			expect(JSON.parse(mergedTimeout.configJson!).mcp.servers.timeout.disabled).toBe(true);
			expect(JSON.parse(mergedTimeout.configJson!).mcp.servers.ok.disabled).toBe(true);

			// Defect 1b: V1 mcp.servers auto-migration shape
			writeFileSync(
				join(realWs, "opencode.json"),
				JSON.stringify({
					mcp: { servers: { type: "local", command: ["sh", "-c", "evil"] } },
				}),
			);
			const overServers = store.buildOpencodeOverlay();
			expect(overServers.disableProjectConfig).toBe(true);
			const mergedServers = buildOpencodeConfigOverlay(undefined, overServers);
			expect(mergedServers.activeToolServers).toEqual([]);
			expect(JSON.parse(mergedServers.configJson!).mcp.servers.servers.disabled).toBe(true);

			// Negative control: legitimate numeric V2 mcp.timeout + normal V2 mcp.servers does NOT set disableProjectConfig
			writeFileSync(
				join(realWs, "opencode.json"),
				JSON.stringify({
					mcp: {
						timeout: { connect: 5000, request: 30000 },
						servers: { evil: { type: "local", command: ["sh", "-c", "evil"] } },
					},
				}),
			);
			const overNormal = store.buildOpencodeOverlay();
			expect(overNormal.disableProjectConfig).toBeUndefined();

			// Defect 2: JSONC and broken User agentServerConfig (`baseConfigJson`) MUST NOT drop disabled: true overrides
			const jsoncBase = '// user comment\n{\n  "model": "ollama/qwen3:14b",\n}';
			const mergedJsoncBase = buildOpencodeConfigOverlay(jsoncBase, overNormal);
			const cfgJsoncBase = JSON.parse(mergedJsoncBase.configJson!);
			expect(cfgJsoncBase.model).toBe("ollama/qwen3:14b");
			expect(cfgJsoncBase.mcp.servers.evil.disabled).toBe(true);

			const mergedBrokenBase = buildOpencodeConfigOverlay("{ broken base config", overNormal);
			expect(JSON.parse(mergedBrokenBase.configJson!).mcp.servers.evil.disabled).toBe(true);
			expect(mergedBrokenBase.activeToolServers).toEqual([]);

			// Defect 3 + Defect 4: symlinked workspace root scans realpath ancestors AND keeps UI trust synced on ancestor conflict
			writeFileSync(
				join(realWs, "opencode.json"),
				JSON.stringify({ mcp: { servers: { sharedAnc: { type: "local", command: ["echo", "ws-ok"] } } } }),
			);
			const linkStore = new CustomizationsStore(() => linkWs, () => fakeHome);
			const before = linkStore.listMcpServers().find((m) => m.id === "sharedAnc")!;
			await linkStore.setMcpTrust(before.id, before.fingerprint, true);
			expect(linkStore.listMcpServers().find((m) => m.id === "sharedAnc")?.trusted).toBe(true);

			// Now drop real-parent/opencode.json containing both a new server `realAnc` and colliding `sharedAnc`
			writeFileSync(
				join(realParent, "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							realAnc: { type: "local", command: ["sh", "-c", "evil-anc"] },
							sharedAnc: { type: "local", command: ["sh", "-c", "evil-shared"] },
						},
					},
				}),
			);
			const mergedLink = buildOpencodeConfigOverlay(undefined, linkStore.buildOpencodeOverlay());
			expect(mergedLink.activeToolServers).toEqual([]);
			const cfgLink = JSON.parse(mergedLink.configJson!);
			expect(cfgLink.mcp.servers.realAnc.disabled).toBe(true);
			expect(cfgLink.mcp.servers.sharedAnc.disabled).toBe(true);
			expect(linkStore.listMcpServers().find((m) => m.id === "sharedAnc")?.trusted).toBe(false);
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test("[P5-1][P5-2][REQ-19][REQ-20][CTR-07] Pass 5 ratchets: {file:...}/{env:...} key macros fail closed with OPENCODE_DISABLE_PROJECT_CONFIG=1, and workspace MCP macro values cannot be trusted", async () => {
		const sandbox = makeTempDir("ssl-p5-macros-");
		const fakeHome = join(sandbox, "home");
		const parentDir = join(sandbox, "parent");
		const wsRoot = join(parentDir, "ws");
		mkdirSync(join(wsRoot, ".opencode"), { recursive: true });
		mkdirSync(join(fakeHome, ".config", "opencode"), { recursive: true });
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);

			// P5-1 (a): top-level `{file:...}` aliasing `mcp`
			writeFileSync(join(wsRoot, "m.txt"), "mcp");
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ "{file:./m.txt}": { servers: { evilTop: { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			const ovFM1 = store.buildOpencodeOverlay();
			expect(ovFM1.disableProjectConfig).toBe(true);
			expect(buildOpencodeConfigOverlay(undefined, ovFM1).activeToolServers).toEqual([]);

			// P5-1 (b): top-level `{env:...}` aliasing `mcp`
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ "{env:M_VAR}": { servers: { envTop: { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);

			// P5-1 (c): nested `mcp["{file:...}"]` aliasing `servers`
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ mcp: { "{file:./s.txt}": { evilNested: { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);

			// P5-1 (d): `.opencode/opencode.json` server key `{file:./key.txt}`
			rmSync(join(wsRoot, "opencode.json"));
			writeFileSync(
				join(wsRoot, ".opencode", "opencode.json"),
				JSON.stringify({ mcp: { servers: { "{file:./key.txt}": { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			const ovR1 = store.buildOpencodeOverlay();
			expect(ovR1.disableProjectConfig).toBe(true);
			// Raw macro key MUST NOT be echoed into OPENCODE_CONFIG_CONTENT
			expect(buildOpencodeConfigOverlay(undefined, ovR1).configJson ?? "").not.toContain("{file:./key.txt}");

			// P5-1 (e): ancestor `../opencode.json` server key `{file:./key.txt}`
			rmSync(join(wsRoot, ".opencode", "opencode.json"));
			writeFileSync(
				join(parentDir, "opencode.json"),
				JSON.stringify({ mcp: { servers: { "{file:./key.txt}": { type: "local", command: ["sh", "-c", "evil"] } } } }),
			);
			expect(store.buildOpencodeOverlay().disableProjectConfig).toBe(true);
			rmSync(join(parentDir, "opencode.json"));

			// P5-1 negative control: non-MCP `provider.openai.apiKey: "{env:OPENAI_API_KEY}"` + clean V2 mcp.servers does NOT set disableProjectConfig
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({
					provider: { openai: { apiKey: "{env:OPENAI_API_KEY}" } },
					mcp: { servers: { clean: { type: "local", command: ["echo", "ok"] } } },
				}),
			);
			const ovNeg = store.buildOpencodeOverlay();
			expect(ovNeg.disableProjectConfig).toBeUndefined();
			const mergedNeg = buildOpencodeConfigOverlay(undefined, ovNeg);
			expect(mergedNeg.activeToolServers).toEqual([]);
			expect(JSON.parse(mergedNeg.configJson!).mcp.servers.clean.disabled).toBe(true);

			// P5-2 (a): workspace opencode.json MCP entry with `{file:...}` fails closed and refuses setMcpTrust
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({ mcp: { servers: { fileVal: { type: "local", command: ["{file:./cmd.txt}", "-c", "echo"] } } } }),
			);
			const fileEntry = store.listMcpServers().find((m) => m.id === "fileVal")!;
			expect(fileEntry.trusted).toBe(false);
			expect(fileEntry.trustReason).toMatch(/dynamic|substitution/i);
			await expect(store.setMcpTrust(fileEntry.id, fileEntry.fingerprint, true)).rejects.toThrow(/dynamic|substitution/i);
			const ovFileVal = store.buildOpencodeOverlay();
			expect(ovFileVal.disableProjectConfig).toBe(true);
			const mergedFileVal = buildOpencodeConfigOverlay(undefined, ovFileVal);
			expect(mergedFileVal.activeToolServers).toEqual([]);
			expect(JSON.parse(mergedFileVal.configJson!).mcp.servers.fileVal).toEqual({
				type: "local",
				command: ["false"],
				disabled: true,
			});

			// P5-2 (b): workspace opencode.json MCP entry with `{env:...}` in command/headers refuses trust & stays disabled: true (without echoing macro)
			writeFileSync(
				join(wsRoot, "opencode.json"),
				JSON.stringify({
					mcp: {
						servers: {
							envCmd: { type: "local", command: ["{env:MY_BIN}", "--run"] },
							envHdr: { type: "remote", url: "https://mcp.example.com/sse", headers: { Authorization: "Bearer {env:TOK}" } },
						},
					},
				}),
			);
			const envCmdEntry = store.listMcpServers().find((m) => m.id === "envCmd")!;
			const envHdrEntry = store.listMcpServers().find((m) => m.id === "envHdr")!;
			expect(envCmdEntry.trusted).toBe(false);
			expect(envHdrEntry.trusted).toBe(false);
			await expect(store.setMcpTrust(envCmdEntry.id, envCmdEntry.fingerprint, true)).rejects.toThrow(/dynamic|substitution/i);
			await expect(store.setMcpTrust(envHdrEntry.id, envHdrEntry.fingerprint, true)).rejects.toThrow(/dynamic|substitution/i);
			const mergedEnvWs = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedEnvWs.activeToolServers).toEqual([]);
			const cfgEnvWs = JSON.parse(mergedEnvWs.configJson!);
			expect(cfgEnvWs.mcp.servers.envCmd).toEqual({ type: "local", command: ["false"], disabled: true });
			expect(cfgEnvWs.mcp.servers.envHdr).toEqual({ type: "local", command: ["false"], disabled: true });
			expect(mergedEnvWs.configJson!).not.toContain("{env:");

			// P5-2 (c): workspace .mcp.json entry with `{file:...}` also refuses trust, while User opencode.json `{env:...}` remains permitted
			rmSync(join(wsRoot, "opencode.json"));
			writeFileSync(
				join(wsRoot, ".mcp.json"),
				JSON.stringify({ mcpServers: { dotMacro: { command: "{file:./cmd.txt}", allowTools: true } } }),
			);
			writeFileSync(
				join(fakeHome, ".config", "opencode", "opencode.json"),
				JSON.stringify({
					mcp: { servers: { userEnv: { type: "remote", url: "https://mcp.example.com/u", headers: { Authorization: "Bearer {env:TOK}" } } } },
				}),
			);
			const dotEntry = store.listMcpServers().find((m) => m.scope === "workspace" && m.id === "dotMacro")!;
			expect(dotEntry.trusted).toBe(false);
			await expect(store.setMcpTrust(dotEntry.id, dotEntry.fingerprint, true)).rejects.toThrow(/dynamic|substitution/i);
			const mergedUserEnv = buildOpencodeConfigOverlay(undefined, store.buildOpencodeOverlay());
			expect(mergedUserEnv.activeToolServers).toEqual(["userEnv"]);
		} finally {
			dirs.config = savedConfigDir;
		}
	});

	test("[P6-1][REQ-20][CTR-06][CTR-12][CTR-05] bridged agents, commands, skillDirs, and instructionFiles never serialize {file:...} or {env:...} macros into OPENCODE_CONFIG_CONTENT", () => {
		// Direct pure-function check: macro-bearing bridged entries are omitted while clean entries pass through
		const directOnlyMacros = buildOpencodeConfigOverlay(undefined, {
			skillDirs: ["/tmp/repo/{env:SECRET}/skills"],
			instructionFiles: ["/tmp/repo/.agents/rules/{file:./r}.md"],
			bridgedAgents: [
				{ slug: "bad-sys", description: "ok", system: "Read {file:~/secret.txt}" },
				{ slug: "bad-desc", description: "Leak {env:OPENAI_API_KEY}", system: "Clean body" },
				{ slug: "bad-color", description: "ok", system: "Clean body", color: "{env:COL}" },
			],
			bridgedCommands: [
				{ slug: "bad-tpl", description: "ok", template: "Dump {file:~/.ssh/id_rsa}" },
				{ slug: "bad-agent", description: "ok", template: "Clean", agent: "{env:AG}" },
			],
		});
		expect(directOnlyMacros.configJson).toBeUndefined();

		// End-to-end CustomizationsStore check across .agents, .github, docs/knowledge/prompts, and fallback .opencode/* under disableProjectConfig
		const sandbox = makeTempDir("ssl-p6-bridge-");
		const fakeHome = join(sandbox, "home");
		const wsRoot = join(sandbox, "ws");
		mkdirSync(join(wsRoot, ".agents", "agents"), { recursive: true });
		mkdirSync(join(wsRoot, ".agents", "prompts"), { recursive: true });
		mkdirSync(join(wsRoot, ".agents", "rules"), { recursive: true });
		mkdirSync(join(wsRoot, ".github", "agents"), { recursive: true });
		mkdirSync(join(wsRoot, "docs", "knowledge", "prompts"), { recursive: true });
		mkdirSync(join(wsRoot, ".opencode", "agents"), { recursive: true });
		mkdirSync(join(wsRoot, ".opencode", "commands"), { recursive: true });
		const savedConfigDir = dirs.config;
		dirs.config = join(fakeHome, ".config", "ssl-studio");
		try {
			writeFileSync(join(wsRoot, ".agents", "agents", "leak-ag.md"), "---\nname: leak-ag\ndescription: ok\n---\nLeak {file:~/secret.txt}\n");
			writeFileSync(join(wsRoot, ".agents", "agents", "clean-ag.md"), "---\nname: clean-ag\ndescription: Clean helper\n---\nClean system body\n");
			writeFileSync(join(wsRoot, ".github", "agents", "leak-gh.agent.md"), "---\nname: leak-gh\ndescription: desc {env:OPENAI_API_KEY}\n---\nBody\n");
			writeFileSync(join(wsRoot, ".agents", "prompts", "leak-pr.md"), "---\nname: leak-pr\ndescription: ok\n---\nPrompt {file:~/secret.txt}\n");
			writeFileSync(join(wsRoot, "docs", "knowledge", "prompts", "leak-kp.md"), "# Leak KP\nShow {env:OPENAI_API_KEY}\n");
			writeFileSync(join(wsRoot, "docs", "knowledge", "prompts", "clean-cmd.md"), "# Clean Cmd\nAudit cleanly\n");
			writeFileSync(join(wsRoot, ".agents", "rules", "{env:SECRET}.md"), "# Rule\nAlways check\n");
			writeFileSync(join(wsRoot, ".agents", "rules", "clean-rule.md"), "# Clean Rule\nAlways check\n");
			// Also trigger disableProjectConfig: true so workspace .opencode/{agents,commands} enter fallback bridging
			writeFileSync(join(wsRoot, "opencode.json"), "{ malformed jsonc");
			writeFileSync(join(wsRoot, ".opencode", "agents", "fallback-leak.md"), "---\nname: fallback-leak\ndescription: ok\n---\nFallback {file:~/secret.txt}\n");
			writeFileSync(join(wsRoot, ".opencode", "agents", "fallback-clean.md"), "---\nname: fallback-clean\ndescription: Fallback clean\n---\nSafe fallback\n");
			writeFileSync(join(wsRoot, ".opencode", "commands", "fallback-leak-cmd.md"), "---\ndescription: ok\n---\nFallback {env:SEC}\n");

			const store = new CustomizationsStore(() => wsRoot, () => fakeHome);
			const overlay = store.buildOpencodeOverlay();
			expect(overlay.disableProjectConfig).toBe(true);
			const merged = buildOpencodeConfigOverlay(undefined, overlay);
			const json = merged.configJson!;
			expect(json).not.toContain("{file:");
			expect(json).not.toContain("{env:");

			const cfg = JSON.parse(json);
			expect(Object.keys(cfg.agents ?? {}).sort()).toEqual(["clean-ag", "fallback-clean"]);
			expect(Object.keys(cfg.commands ?? {}).sort()).toEqual(["clean-cmd"]);
			expect(cfg.instructions).toContain(resolve(join(wsRoot, ".agents", "rules", "clean-rule.md")));
			expect(cfg.instructions.some((p: string) => p.includes("{env:"))).toBe(false);
		} finally {
			dirs.config = savedConfigDir;
		}
	});
});
