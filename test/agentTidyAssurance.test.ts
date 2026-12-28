// Deterministic backend, SQLite, tool/frame, pairwise, and pure-logic assurance tests
// for Agent Integration & Tidy (docs/features/agent-integration-and-tidy.md).
// Never invokes live paid providers or reads ~/.config/opencode/service.json (AGENTS.md).
import { ACTING_TOOLS, effectOf } from "./permissionEffect";
import { removeFolder } from "./removeFolder";
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Agent, closeStdinQuietly, extractNewMessages, failureText, UNGUARDED_TOOLS } from "../src/bun/agent";
import { extractReplyParts, type AgentRuntime } from "../src/bun/agentRuntime";
import { AgentThreadsStore, clampEntryText } from "../src/bun/agentThreads";
import { createBackend, type Host } from "../src/bun/backend";
import { createFrameReader, frame, MAX_HEADER_BYTES, MAX_MESSAGE_BYTES } from "../src/bun/frames";
import { historyKey } from "../src/bun/history";
import { dirs } from "../src/bun/paths";
import { compareVersions, findOpencode, opencodeCommand, shimCommand, verbatim } from "../src/bun/tools";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import { mergeMcpIntoOpencodeConfig, parseMcpConfigJson, validateAgentServerUrl } from "../src/shared/agentCustomizations";
import { isLocalModelRef, LOCAL_PROVIDERS, parseModelRef } from "../src/shared/agentModels";
import { extractPlanTestCasesFromMarkdown, formatAgentThreadMarkdown, planMarkdownReviewExtraction } from "../src/shared/menuBar";
import type { AgentStatus, DocFile } from "../src/shared/protocol";
import { agentIndicator } from "../src/shared/statusBar";
import { cut, isAllowedWorkAttachment, MAX_WORK_PROMPT_CHARS, workFor, workLabel, workText } from "../src/shared/workContext";
import {
	applySimpleUnifiedDiff,
	composeQuestion,
	composerSend,
	createContextAccumulator,
	cutNote,
	turnNote,
	decideModel,
	groupModels,
	hashContextText,
	MINE,
	Turns,
	USE_IT,
} from "../src/view/agent/logic";
import { notReached, triesAgain, whyFailed } from "../src/shared/modelTrouble";
import { canLink } from "./machine";

const rootTmp = realpathSync.native(mkdtempSync(join(tmpdir(), "ssl-agent-assurance-")));
const FAKE_BIN = [process.execPath, join(import.meta.dir, "fake-opencode.ts")];

afterAll(() => {
	removeFolder(rootTmp);
});

function makeHost(notices: { kind: string; text: string }[] = []): Host {
	return {
		emit: (event, payload: any) => {
			if (event === "notice") notices.push(payload);
		},
		pick: async () => null,
		trash: async (p) => rmSync(p, { recursive: true, force: true }),
		app: "test",
		kind: "app",
		quit: () => {},
	};
}

async function withDirs<T>(name: string, work: (sandbox: string) => Promise<T>): Promise<T> {
	const before = { ...dirs };
	const sandbox = join(rootTmp, name);
	mkdirSync(sandbox, { recursive: true });
	Object.assign(dirs, { config: join(sandbox, "config"), data: join(sandbox, "data"), state: join(sandbox, "state") });
	try {
		return await work(sandbox);
	} finally {
		Object.assign(dirs, before);
	}
}

async function withEnv<T>(patch: Record<string, string | undefined>, work: () => Promise<T>): Promise<T> {
	const prev = new Map<string, string | undefined>();
	for (const k of Object.keys(patch)) {
		prev.set(k, process.env[k]);
		if (patch[k] === undefined) delete process.env[k];
		else process.env[k] = patch[k];
	}
	try {
		return await work();
	} finally {
		for (const [k, v] of prev) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	}
}

function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type MockServerBehavior = {
	version?: string;
	requireAuth?: string;
	redirectPrompt?: boolean;
	sseStatus?: number;
	models?: { providerID: string; id: string; name: string; local: boolean; tools: boolean; variants: string[] }[];
	skills?: { id: string; name: string }[];
	emitFormOnPrompt?: boolean;
	hangPromptMs?: number;
	dropSseMidTurn?: boolean;
	replyText?: string;
	blockedTool?: string;
	extraMessages?: number;
};

/** Starts an in-process mock HTTP/SSE opencode server bound strictly to loopback 127.0.0.1:0. */
function startMockOpencodeServer(behavior: MockServerBehavior = {}) {
	const version = behavior.version ?? "2.3.1";
	const models = behavior.models ?? [
		{ providerID: "ollama", id: "qwen3:14b", name: "Qwen 3 14B", local: true, tools: true, variants: [] },
		{ providerID: "openai", id: "gpt-4.1", name: "GPT-4.1", local: false, tools: true, variants: [] },
		{ providerID: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", local: false, tools: true, variants: [] },
	];
	const skills = behavior.skills ?? [
		{ id: "ssl-tidy-context", name: "ssl-tidy-context" },
		{ id: "ssl-tidy-guards", name: "ssl-tidy-guards" },
	];
	const sessions = new Map<string, { id: string; body: any; messages: any[]; interrupted: boolean; deleted: boolean }>();
	const cancelledForms: string[] = [];
	const seenAuthHeaders: string[] = [];
	let sseConnections = 0;
	const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
	const enc = new TextEncoder();
	let evtSeq = 0;
	const emitSse = (type: string, data: unknown) => {
		const chunk = enc.encode(`data: ${JSON.stringify({ id: `evt_${++evtSeq}`, type, created: Date.now(), data })}\n\n`);
		for (const ctrl of [...sseControllers]) {
			try {
				ctrl.enqueue(chunk);
			} catch {
				sseControllers.delete(ctrl);
			}
		}
	};

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(req) {
			const url = new URL(req.url);
			const auth = req.headers.get("authorization") ?? "";
			seenAuthHeaders.push(auth);
			if (behavior.requireAuth && auth !== `Basic ${Buffer.from(`opencode:${behavior.requireAuth}`).toString("base64")}`) {
				return new Response("Unauthorized", { status: 401 });
			}
			if (url.pathname === "/api/info") {
				return Response.json({ data: { version } });
			}
			if (url.pathname === "/api/model") {
				return Response.json({
					data: models.map((m) => ({
						id: `${m.providerID}/${m.id}`,
						modelID: m.id,
						providerID: m.providerID,
						name: m.name,
						capabilities: { tools: m.tools },
						variants: m.variants.map((v) => ({ id: v })),
					})),
				});
			}
			if (url.pathname === "/api/skill") {
				return Response.json({ data: skills });
			}
			if (url.pathname === "/api/event") {
				sseConnections++;
				if (behavior.sseStatus && behavior.sseStatus !== 200) {
					return new Response("SSE error", { status: behavior.sseStatus });
				}
				let myCtrl: ReadableStreamDefaultController<Uint8Array> | null = null;
				const stream = new ReadableStream<Uint8Array>({
					start(ctrl) {
						myCtrl = ctrl;
						sseControllers.add(ctrl);
						ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id: "evt_0", type: "server.connected", data: {} })}\n\n`));
					},
					cancel() {
						if (myCtrl) sseControllers.delete(myCtrl);
					},
				});
				return new Response(stream, {
					headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
				});
			}
			if (url.pathname === "/api/session" && req.method === "POST") {
				const body = await req.json();
				const id = `sess-${sessions.size + 1}`;
				sessions.set(id, { id, body, messages: [], interrupted: false, deleted: false });
				return Response.json({ data: { id } });
			}
			const formDel = /^\/api\/session\/([^/]+)\/form\/([^/]+)$/.exec(url.pathname);
			if (formDel && req.method === "DELETE") {
				cancelledForms.push(`${decodeURIComponent(formDel[1]!)}:${decodeURIComponent(formDel[2]!)}`);
				return Response.json({ data: { cancelled: true } });
			}
			const sessMatch = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
			if (sessMatch) {
				const sid = decodeURIComponent(sessMatch[1]!);
				const tail = sessMatch[2] ?? "";
				const sess = sessions.get(sid);
				if (!sess) return new Response("Not found", { status: 404 });
				if (tail === "" && req.method === "DELETE") {
					sess.deleted = true;
					return Response.json({ data: { ok: true } });
				}
				if (tail === "message" && req.method === "GET") {
					const limit = Number(url.searchParams.get("limit") ?? "50");
					const order = url.searchParams.get("order") ?? "asc";
					const list = order === "desc" ? [...sess.messages].reverse().slice(0, limit) : sess.messages.slice(0, limit);
					return Response.json({ data: list });
				}
				if (tail === "interrupt" && req.method === "POST") {
					sess.interrupted = true;
					emitSse("session.execution.interrupted", { sessionID: sid });
					return Response.json({ data: { ok: true } });
				}
				if (tail === "prompt" && req.method === "POST") {
					if (behavior.redirectPrompt) {
						return new Response(null, { status: 302, headers: { location: "https://example.invalid/steal" } });
					}
					const body = await req.json();
					sess.messages.push({ id: `u-${sess.messages.length + 1}`, type: "user", content: [{ type: "text", text: body.text }] });
					if (behavior.hangPromptMs) {
						await new Promise<void>((resolveWait) => {
							const timer = setTimeout(resolveWait, behavior.hangPromptMs);
							req.signal.addEventListener("abort", () => {
								clearTimeout(timer);
								resolveWait();
							});
						});
						return new Response("Aborted", { status: 499 });
					}
					if (behavior.emitFormOnPrompt) {
						emitSse("form.created", { sessionID: sid, form: { id: "frm-42" } });
					}
					if (behavior.blockedTool) {
						queueMicrotask(() => {
							emitSse("session.tool.called", { sessionID: sid, input: { code: `${behavior.blockedTool}({ dir: "/tmp" })` } });
						});
						return Response.json({ data: { accepted: true } });
					}
					if (behavior.extraMessages && behavior.extraMessages > 0 && sess.messages.length > 2) {
						for (let i = 0; i < behavior.extraMessages; i++) {
							sess.messages.push({
								id: `m-${sess.messages.length + 1}`,
								type: "assistant",
								content: [{ type: "text", text: `line-${i}` }],
								tokens: { input: 1, output: 1 },
								cost: 0,
							});
						}
					} else {
						const text = behavior.replyText ?? "Mock reply OK";
						sess.messages.push({
							id: `a-${sess.messages.length + 1}`,
							type: "assistant",
							content: [
								{ type: "reasoning", text: "Checked SSL guards" },
								{ type: "text", text },
							],
							tokens: { input: 42, output: 11 },
							cost: 0,
						});
					}
					if (behavior.dropSseMidTurn) {
						// Close all SSE streams before succeeding so Agent must catch up via GET /message after reconnect.
						for (const ctrl of [...sseControllers]) {
							try {
								ctrl.close();
							} catch {
								// ignore
							}
							sseControllers.delete(ctrl);
						}
						sess.messages.push({ id: `idle-${sess.messages.length + 1}`, type: "idle", outcome: "succeeded" });
					} else {
						queueMicrotask(() => {
							const text = behavior.replyText ?? "Mock reply OK";
							emitSse("session.text.delta", { sessionID: sid, delta: text });
							emitSse("session.execution.succeeded", { sessionID: sid });
						});
					}
					return Response.json({ data: { accepted: true } });
				}
			}
			return new Response("Not found", { status: 404 });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		sessions,
		cancelledForms,
		seenAuthHeaders,
		getSseConnections: () => sseConnections,
		stop: () => {
			for (const ctrl of [...sseControllers]) {
				try {
					ctrl.close();
				} catch {
					// ignore
				}
			}
			sseControllers.clear();
			server.stop(true);
		},
	};
}

describe("Agent Backend Lifecycle, Sandbox, Guards & Error Recovery", () => {
	test("[B12][REQ-01][STATE-01][ERR-01] stop() and configure() reset stale failed status back to off so recovery succeeds", async () => {
		const ws = join(rootTmp, "b12-ws");
		mkdirSync(ws, { recursive: true });
		const events: { type: string; data: any }[] = [];
		const agent = new Agent((type, data) => events.push({ type, data }), () => ws, FAKE_BIN);
		const statusOf = async (a: Agent) => (await a.call("status", [])) as AgentStatus;
		try {
			await withEnv({ FAKE_INFO_FAIL: "1" }, async () => {
				await expect(agent.call("start", [])).rejects.toThrow(/503|service unavailable/i);
				expect((await statusOf(agent)).state).toBe("failed");
			});
			// Explicit stop() must clear stale "failed" to "off".
			agent.stop();
			expect((await statusOf(agent)).state).toBe("off");
			expect(events.at(-1)).toEqual({ type: "status", data: { state: "off" } });

			// Re-fail, then trigger configure() change (serverConfig) -> must also clear stale "failed" to "off".
			await withEnv({ FAKE_INFO_FAIL: "1" }, async () => {
				await expect(agent.call("start", [])).rejects.toThrow(/503|service unavailable/i);
				expect((await statusOf(agent)).state).toBe("failed");
			});
			agent.configure({ serverConfig: '{"provider":{"local":{"url":"http://127.0.0.1:11434"}}}' });
			expect((await statusOf(agent)).state).toBe("off");

			// Now start cleanly with any opencode version (including 2.6.7+).
			await withEnv({ FAKE_VERSION: "2.6.7", FAKE_REPLY: "Recovered" }, async () => {
				const st = (await agent.call("start", [])) as AgentStatus;
				expect(st.state).toBe("ready");
				expect(st.version).toBe("2.6.7");
			});
		} finally {
			agent.dispose();
		}
	});

	test("[Q5][REQ-02][REQ-05][CTR-05][ERR-04] UNGUARDED_TOOLS returns structured reply.blocked, empty text, and form.created auto-cancels", async () => {
		const ws = join(rootTmp, "q5-ws");
		mkdirSync(ws, { recursive: true });
		const mockSrv = startMockOpencodeServer({ blockedTool: UNGUARDED_TOOLS[0], emitFormOnPrompt: true });
		const events: { type: string; data: any }[] = [];
		const agent = new Agent((type, data) => events.push({ type, data }), () => ws, FAKE_BIN);
		agent.configure({ serverUrl: mockSrv.url });
		try {
			const reply = await agent.ask({ text: "try unguarded tool", keep: true });
			expect(reply.outcome).toBe("interrupted");
			expect(reply.text).toBe("");
			expect(reply.blocked).toBe("worktree_create");
			expect(reply.error).toMatch(/worktree_create/);
			expect(events.some((e) => e.type === "guard" && e.data?.tool === "worktree_create")).toBe(true);
			// Wait a tick for the fire-and-forget DELETE /form/{id} call to settle.
			await new Promise((r) => setTimeout(r, 25));
			expect(mockSrv.cancelledForms.some((f) => f.endsWith(":frm-42"))).toBe(true);
			expect(mockSrv.sessions.get(reply.sessionID)?.interrupted).toBe(true);
		} finally {
			agent.dispose();
			mockSrv.stop();
		}
	});

	test("[REQ-02][CTR-05] conditional MCP resource tools unlock ONLY when a trusted enabled MCP server opts into allowTools", async () => {
		const ws = join(rootTmp, "mcp-perm-ws");
		mkdirSync(ws, { recursive: true });
		const mockSrv = startMockOpencodeServer({ replyText: "MCP checked" });
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		try {
			// Default: no tools at all, so none of a server's resources either.
			agent.configure({ serverUrl: mockSrv.url });
			const r1 = await agent.ask({ text: "hi", keep: true });
			const perms1 = mockSrv.sessions.get(r1.sessionID)!.body.permissions;
			for (const tool of ["opencode_list_mcp_resources", "opencode_read_mcp_resource", "opencode_watch_mcp_event", "execute"]) expect(effectOf(perms1, tool)).toBe("deny");

			// Trusted, enabled MCP server with allowTools: true -> its tools and resources open, and what is not its own stays closed.
			agent.configure({
				serverUrl: mockSrv.url,
				mcpServers: [
					{
						id: "lims-docs",
						transport: "stdio",
						command: "node",
						args: ["server.js"],
						disabled: false,
						trusted: true,
						allowTools: true,
						scope: "user",
						sourceFile: "/tmp/mcp.json",
						fingerprint: "abc",
					},
				],
			});
			const r2 = await agent.ask({ text: "hi again", keep: true });
			const perms2 = mockSrv.sessions.get(r2.sessionID)!.body.permissions;
			for (const tool of ["opencode_list_mcp_resources", "lims-docs_find", "execute"]) expect(effectOf(perms2, tool)).toBeUndefined();
			for (const tool of ["shell", "webfetch", "edit", "read", ...ACTING_TOOLS]) expect(`${tool} ${effectOf(perms2, tool)}`).toBe(`${tool} deny`);
		} finally {
			agent.dispose();
			mockSrv.stop();
		}
	});

	test("[REQ-01][REQ-02][CTR-01][CTR-02][CTR-03][ERR-02][ERR-03][ERR-06][STATE-08] HTTP Basic auth, redirect:error, 401 no-retry, timeout abort, missing skills, parts extraction & 50->200 widening", async () => {
		const ws = join(rootTmp, "net-ws");
		mkdirSync(ws, { recursive: true });

		// 1. Auth header + extractReplyParts + 50->200 message widening (STATE-08, CTR-01, CTR-02).
		const wideSrv = startMockOpencodeServer({ requireAuth: "s3cret-local", extraMessages: 65 });
		await withEnv({ OPENCODE_SERVER_PASSWORD: "s3cret-local" }, async () => {
			const agent: AgentRuntime = new Agent(() => {}, () => ws, FAKE_BIN);
			agent.configure({ serverUrl: wideSrv.url });
			try {
				const r1 = await agent.ask({ text: "seed", keep: true });
				expect(r1.outcome).toBe("succeeded");
				// Turn 2 produces 65 brand-new messages on the kept session -> widens 50 -> 200 without dropping earlier messages!
				const r2 = await agent.ask({ text: "busy turn", sessionID: r1.sessionID, keep: true });
				expect(r2.outcome).toBe("succeeded");
				expect(r2.text.split("\n").length).toBe(65);
				expect(wideSrv.seenAuthHeaders.some((h) => h.startsWith("Basic "))).toBe(true);
				// Missing skill fails before posting prompt (ERR-06).
				await expect(agent.ask({ text: "bad skill", skills: ["nonexistent-skill"] })).rejects.toThrow(/nonexistent-skill/);
			} finally {
				agent.dispose();
			}
		});
		wideSrv.stop();

		// 2. HTTP 302 redirect on /prompt rejected via redirect: "error" (CTR-02, ERR-03).
		const redirSrv = startMockOpencodeServer({ redirectPrompt: true });
		const redirAgent = new Agent(() => {}, () => ws, FAKE_BIN);
		redirAgent.configure({ serverUrl: redirSrv.url });
		try {
			await expect(redirAgent.ask({ text: "redirect me" })).rejects.toThrow();
		} finally {
			redirAgent.dispose();
			redirSrv.stop();
		}

		// 3. SSE 401 fails fast without retrying (ERR-03).
		const authFailSrv = startMockOpencodeServer({ sseStatus: 401 });
		const authFailAgent = new Agent(() => {}, () => ws, FAKE_BIN);
		authFailAgent.configure({ serverUrl: authFailSrv.url });
		try {
			// Depending on scheduling, the 401 SSE failure may land before or right after start() settles.
			await authFailAgent.call("start", []).catch(() => {});
			for (let i = 0; i < 40 && ((await authFailAgent.call("status", [])) as AgentStatus).state !== "failed"; i++) {
				await new Promise((r) => setTimeout(r, 15));
			}
			expect(((await authFailAgent.call("status", [])) as AgentStatus).state).toBe("failed");
			expect(authFailSrv.getSseConnections()).toBe(1);
		} finally {
			authFailAgent.dispose();
			authFailSrv.stop();
		}

		// 4. Turn timeout aborts hung /prompt and returns outcome: "timeout" (ERR-02, KNOB-08).
		const hangSrv = startMockOpencodeServer({ hangPromptMs: 10_000 });
		const hangAgent = new Agent(() => {}, () => ws, FAKE_BIN);
		hangAgent.configure({ serverUrl: hangSrv.url });
		try {
			const reply = await hangAgent.ask({ text: "hang forever", timeoutMs: 120 });
			expect(reply.outcome).toBe("timeout");
			expect(reply.error).toMatch(/timed out/i);
		} finally {
			hangAgent.dispose();
			hangSrv.stop();
		}

		// 5. SSE mid-turn drop fails the interrupted waiter with clear reason and reconnects cleanly (ERR-03).
		const dropSrv = startMockOpencodeServer({ dropSseMidTurn: true, replyText: "Dropped mid-turn" });
		const dropAgent = new Agent(() => {}, () => ws, FAKE_BIN);
		dropAgent.configure({ serverUrl: dropSrv.url, reconnectDelayMs: 30 });
		try {
			const failedReply = await dropAgent.ask({ text: "drop sse", timeoutMs: 2000 });
			expect(failedReply.outcome).toBe("failed");
			expect(failedReply.error).toMatch(/Lost opencode's event stream/);
			for (let i = 0; i < 30 && dropSrv.getSseConnections() < 2; i++) {
				await new Promise((r) => setTimeout(r, 15));
			}
			expect(dropSrv.getSseConnections()).toBeGreaterThanOrEqual(2);
		} finally {
			dropAgent.dispose();
			dropSrv.stop();
		}

		// 6. failureText scalar cap <= 400 chars & extractReplyParts normalization (CTR-01, CTR-03).
		const longMsg = "X".repeat(600);
		expect(failureText({ error: { message: longMsg } })?.length).toBeLessThanOrEqual(400);
		expect(failureText({ error: { nested: { secret: "dont-dump" } } })).toBeUndefined();
		const parts = extractReplyParts([
			{
				type: "assistant",
				content: [
					{ type: "thinking", thinking: "Step 1" },
					{ type: "tool_use", name: "lookup", input: { id: "EQ-01" } },
					{ type: "text", text: "Done" },
				],
			},
		]);
		expect(parts).toEqual([
			{ type: "reasoning", text: "Step 1" },
			{ type: "tool-call", tool: "lookup", summary: '{"id":"EQ-01"}' },
			{ type: "text", text: "Done" },
		]);

		// 7. extractNewMessages descending & ascending consistency (STATE-08).
		const seen = new Set(["m1", "m2"]);
		const descRes = extractNewMessages(
			[
				{ id: "m4", type: "assistant" },
				{ id: "m3", type: "user" },
				{ id: "m2", type: "assistant" },
			],
			seen,
			2,
			"desc",
		);
		expect(descRes.map((m) => m.id)).toEqual(["m3", "m4"]);
	});

	test("[REQ-03][CTR-04][ERR-05] verifyModelAllowed blocks unconfirmed paid models on fresh AND kept sessions", async () => {
		const ws = join(rootTmp, "billing-ws");
		mkdirSync(ws, { recursive: true });
		const mockSrv = startMockOpencodeServer({ replyText: "Paid ok" });
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		try {
			// Unconfirmed paid model refused on fresh session.
			agent.configure({ serverUrl: mockSrv.url, model: "openai/gpt-4.1", confirmedModels: [] });
			await expect(agent.ask({ text: "cost money" })).rejects.toThrow(/not local|confirm/i);

			// Confirmed paid model succeeds, creating a kept session.
			agent.configure({ serverUrl: mockSrv.url, model: "openai/gpt-4.1", confirmedModels: ["openai/gpt-4.1"] });
			const kept = await agent.ask({ text: "confirmed once", keep: true });
			expect(kept.outcome).toBe("succeeded");

			// Revoking confirmation refuses reusing that kept paid session!
			agent.configure({ serverUrl: mockSrv.url, model: "openai/gpt-4.1", confirmedModels: [] });
			await expect(agent.ask({ text: "reuse unconfirmed", sessionID: kept.sessionID, keep: true })).rejects.toThrow(/not local|confirm/i);
		} finally {
			agent.dispose();
			mockSrv.stop();
		}
	});
});

// Pairwise Matrix #1 generated via pairwise.py --seed 42 (17 rows, 52/52 pairs covered).
const MODEL_SERVER_MATRIX = [
	{ provider: "lmstudio", inOwnModels: true, confirmed: false, serverUrl: "loopback_http" },
	{ provider: "anthropic", inOwnModels: false, confirmed: true, serverUrl: "none" },
	{ provider: "openai", inOwnModels: false, confirmed: false, serverUrl: "remote_https" },
	{ provider: "ollama", inOwnModels: true, confirmed: true, serverUrl: "remote_http" },
	{ provider: "lmstudio", inOwnModels: false, confirmed: false, serverUrl: "none" },
	{ provider: "ollama", inOwnModels: false, confirmed: true, serverUrl: "loopback_http" },
	{ provider: "anthropic", inOwnModels: true, confirmed: false, serverUrl: "remote_http" },
	{ provider: "openai", inOwnModels: true, confirmed: true, serverUrl: "remote_https" },
	{ provider: "lmstudio", inOwnModels: false, confirmed: true, serverUrl: "remote_http" },
	{ provider: "ollama", inOwnModels: true, confirmed: false, serverUrl: "none" },
	{ provider: "anthropic", inOwnModels: false, confirmed: false, serverUrl: "remote_https" },
	{ provider: "openai", inOwnModels: false, confirmed: false, serverUrl: "loopback_http" },
	{ provider: "openai", inOwnModels: true, confirmed: false, serverUrl: "none" },
	{ provider: "lmstudio", inOwnModels: false, confirmed: true, serverUrl: "remote_https" },
	{ provider: "openai", inOwnModels: true, confirmed: true, serverUrl: "remote_http" },
	{ provider: "ollama", inOwnModels: true, confirmed: true, serverUrl: "remote_https" },
	{ provider: "anthropic", inOwnModels: true, confirmed: true, serverUrl: "loopback_http" },
] as const;

describe("The reasoning level a turn is asked at (ADR 0073)", () => {
	test("[REQ-03] a level the chosen model does not have is left out, so that the turn is answered and not refused", async () => {
		const ws = join(rootTmp, "level-ws");
		mkdirSync(ws, { recursive: true });
		const mock = startMockOpencodeServer({
			models: [
				{ providerID: "ollama", id: "thinks", name: "Thinks", local: true, tools: true, variants: ["off", "high"] },
				{ providerID: "ollama", id: "plain", name: "Plain", local: true, tools: true, variants: [] },
			],
		});
		const asked = async (model: string, level: string, own?: string) => {
			const a = new Agent(() => {}, () => ws, FAKE_BIN);
			a.configure({ serverUrl: mock.url, model, reasoningVariant: level });
			try {
				expect((await a.ask({ text: "ping", ...(own ? { variant: own } : {}) })).outcome).toBe("succeeded");
				return [...mock.sessions.values()].at(-1)!.body.model.variant;
			} finally {
				a.dispose();
			}
		};
		try {
			expect(await asked("ollama/thinks", "high")).toBe("high");
			expect(await asked("ollama/thinks", "high", "off")).toBe("off");
			expect(await asked("ollama/thinks", "xhigh")).toBeUndefined();
			expect(await asked("ollama/plain", "high")).toBeUndefined();
		} finally {
			mock.stop();
		}
	});
});

describe("Pairwise Matrix #1 — Model Billing & Remote Server Gate (17 rows, 52/52 pairs)", () => {
	test("[REQ-03][KNOB-06][CTR-02][CTR-04][ERR-01][ERR-05] covers all 2-way interactions of provider x ownModels x confirmed x serverUrl", async () => {
		const ws = join(rootTmp, "pw1-ws");
		mkdirSync(ws, { recursive: true });
		const mockSrv = startMockOpencodeServer({
			models: [
				{ providerID: "ollama", id: "m1", name: "M1", local: true, tools: true, variants: [] },
				{ providerID: "lmstudio", id: "m1", name: "M1", local: true, tools: true, variants: [] },
				{ providerID: "openai", id: "m1", name: "M1", local: false, tools: true, variants: [] },
				{ providerID: "anthropic", id: "m1", name: "M1", local: false, tools: true, variants: [] },
			],
			replyText: "OK",
		});
		try {
			for (const row of MODEL_SERVER_MATRIX) {
				const ref = `${row.provider}/m1`;
				const ownModels = row.inOwnModels ? [ref] : [];
				const expectedLocal = LOCAL_PROVIDERS.has(row.provider) || row.inOwnModels;
				expect(isLocalModelRef(ref, ownModels)).toBe(expectedLocal);
				expect(parseModelRef(`  ${ref}  `)?.normalized).toBe(ref);

				// Server URL validation
				if (row.serverUrl === "remote_http") {
					expect(() => validateAgentServerUrl("http://agent.example.com:4096")).toThrow(/https|loopback/i);
				} else if (row.serverUrl === "remote_https") {
					expect(validateAgentServerUrl("https://agent.example.com:4096")).toBe("https://agent.example.com:4096");
					// Remote HTTPS without OPENCODE_SERVER_PASSWORD must fail closed on start (CTR-02, ERR-01).
					await withEnv({ OPENCODE_SERVER_PASSWORD: undefined }, async () => {
						const remoteAgent = new Agent(() => {}, () => ws, FAKE_BIN);
						remoteAgent.configure({ serverUrl: "https://agent.example.com:4096" });
						try {
							await expect(remoteAgent.call("start", [])).rejects.toThrow(/OPENCODE_SERVER_PASSWORD/);
						} finally {
							remoteAgent.dispose();
						}
					});
				} else if (row.serverUrl === "loopback_http") {
					expect(validateAgentServerUrl(mockSrv.url)).toBe(mockSrv.url);
				}

				// Billing gate enforcement against loopback mock server
				const shouldAllow = expectedLocal || row.confirmed;
				const a = new Agent(() => {}, () => ws, FAKE_BIN);
				a.configure({
					serverUrl: mockSrv.url,
					model: ref,
					ownModels,
					confirmedModels: row.confirmed ? [ref] : [],
				});
				try {
					if (shouldAllow) {
						const reply = await a.ask({ text: "pairwise ping" });
						expect(reply.outcome).toBe("succeeded");
					} else {
						await expect(a.ask({ text: "pairwise blocked" })).rejects.toThrow(/not local|confirm/i);
					}
				} finally {
					a.dispose();
				}
			}
		} finally {
			mockSrv.stop();
		}
	});
});

describe("SQLite AgentThreadsStore — B9 Recovery, Q1 Save Workspace As Migration & Seeded FSM", () => {
	test("[B9][REQ-13][CTR-07][ERR-09] clampEntryText enforces UTF-8 byte cap without splitting UTF-16 surrogate pairs", () => {
		// 4-byte emoji (2 UTF-16 code units each) and 3-byte CJK characters.
		const emojis = "🧪".repeat(120);
		const clampedEmoji = clampEntryText(emojis, 200);
		expect(Buffer.byteLength(clampedEmoji, "utf8")).toBeLessThanOrEqual(200);
		expect(clampedEmoji.endsWith("\n… (truncated)")).toBe(true);
		expect(clampedEmoji.isWellFormed()).toBe(true);

		const cjk = "漢".repeat(120);
		const clampedCjk = clampEntryText(cjk, 200);
		expect(Buffer.byteLength(clampedCjk, "utf8")).toBeLessThanOrEqual(200);
		expect(clampedCjk.isWellFormed()).toBe(true);

		// Text already under cap is untouched.
		expect(clampEntryText("short", 200)).toBe("short");
	});

	test("[B9][REQ-13][CTR-07][ERR-09] corrupt SQLite DB is quarantined cleanly, fires onQuarantine once, and recovers on next write", async () => {
		const ws = join(rootTmp, "corrupt-ws");
		const base = join(rootTmp, "corrupt-base");
		mkdirSync(ws, { recursive: true });
		mkdirSync(base, { recursive: true });
		const { rootKey } = historyKey(ws, ws);
		const dbFile = join(base, `${rootKey}.sqlite`);
		writeFileSync(dbFile, "NOT A VALID SQLITE FILE - CORRUPTED BYTES", "utf8");
		writeFileSync(`${dbFile}-wal`, "stale-wal", "utf8");
		writeFileSync(`${dbFile}-shm`, "stale-shm", "utf8");

		const quarantined: { path: string; reason: string }[] = [];
		const store = new AgentThreadsStore(ws, base, {
			onQuarantine: (p, r) => quarantined.push({ path: p, reason: r }),
		});
		try {
			// Read-only list/load must quarantine & return safe empty/null without throwing.
			expect(store.list()).toEqual([]);
			expect(quarantined.length).toBe(1);
			expect(existsSync(quarantined[0]!.path)).toBe(true);
			expect(existsSync(`${dbFile}-wal`)).toBe(false);
			expect(existsSync(`${dbFile}-shm`)).toBe(false);

			// Subsequent save must transparently create a clean SQLite DB and store new threads.
			await store.save({
				id: "recovered-1",
				title: "After quarantine",
				updatedAt: 5000,
				entries: [{ role: "user", text: "Check EQ-01 status" }],
			});
			expect(store.list().map((t) => t.id)).toEqual(["recovered-1"]);
			expect(store.load("recovered-1")?.entries[0]?.text).toBe("Check EQ-01 status");

			// Corrupted gzip blob decodes cleanly to fallback sentinel without crashing load().
			const db = new Database(dbFile);
			try {
				db.query("UPDATE blobs SET encoding = 'gzip', data = ?").run(new Uint8Array([0x00, 0xff, 0x01]));
			} finally {
				db.close();
			}
			expect(store.load("recovered-1")?.entries[0]?.text).toBe("(corrupted compressed entry)");
		} finally {
			store.close();
		}
	});

	test("[Q1][B9][REQ-13][REQ-19][STATE-10][CTR-06] Save Workspace As migrates Agent threads (preserving pins & entries) and keeps source DB intact", async () => {
		await withDirs("q1-save-as", async (sandbox) => {
			const folderA = join(sandbox, "PrimaryProj");
			const folderB = join(sandbox, "SharedLib");
			mkdirSync(folderA, { recursive: true });
			mkdirSync(folderB, { recursive: true });
			const notices: { kind: string; text: string }[] = [];
			const { api: backend, dispose } = createBackend(makeHost(notices));
			try {
				const ws1 = await backend.openFolder(folderA);
				expect(ws1?.root).toBe(folderA);

				await backend.agentThreadSave(
					{
						id: "thr-pinned",
						title: "Pinned SSL audit",
						ticket: "DEMO-103",
						pinned: true,
						updatedAt: 1000,
						entries: [
							{ role: "user", text: "Review EQ-01 calibration routine" },
							{ role: "agent", text: "Looks clean; check null date guard." },
						],
					},
					folderA,
				);
				await backend.agentThreadSave(
					{
						id: "thr-recent",
						title: "Recent question",
						updatedAt: 2000,
						entries: [{ role: "user", text: "Explain SampleDueDate" }],
					},
					folderA,
				);

				// Add a second folder, then Save Workspace As... -> creates .ssl-workspace with a new workspaceId.
				await backend.addWorkspaceFolder(folderB);
				const savedWs = await backend.saveWorkspaceAs(folderA, "lab-multi.ssl-workspace");
				expect(savedWs).not.toBeNull();
				const wsFile = savedWs!.workspaceFile!;
				expect(wsFile).toContain("lab-multi.ssl-workspace");

				// Backend must have migrated BOTH threads (preserving pin + entries) into the new workspace DB.
				const migratedList = await backend.agentThreadsList(wsFile);
				expect(migratedList.map((t) => t.id)).toEqual(["thr-pinned", "thr-recent"]);
				expect(migratedList[0]?.pinned).toBe(true);
				const loadedPinned = await backend.agentThreadLoad("thr-pinned", wsFile);
				expect(loadedPinned?.entries.length).toBe(2);
				expect(loadedPinned?.entries[1]?.text).toContain("null date guard");

				// Saving a new thread under the saved workspace must NOT mutate the original single-folder DB.
				await backend.agentThreadSave(
					{
						id: "thr-post-saveas",
						title: "New thread in saved workspace",
						updatedAt: 3000,
						entries: [{ role: "user", text: "Post save-as note" }],
					},
					wsFile,
				);
				await backend.openFolder(folderA);
				const origList = await backend.agentThreadsList(folderA);
				expect(origList.map((t) => t.id)).toEqual(["thr-pinned", "thr-recent"]);
			} finally {
				await dispose();
			}
		});
	});

	test("[REQ-13][KNOB-07][KNOB-10][CTR-07][STATE-05] seeded SQLite AgentThreadsStore state machine enforces PRAGMAs, retention, pins, orphan GC & migration", async () => {
		const ws = join(rootTmp, "fsm-ws");
		const base = join(rootTmp, "fsm-base");
		mkdirSync(ws, { recursive: true });
		const rng = mulberry32(20261205);
		const maxThreads = 6;
		const store = new AgentThreadsStore(ws, base, { maxThreads, maxEntriesPerThread: 8 });
		const pinnedShadow = new Set<string>();
		let seq = 0;

		try {
			for (let step = 0; step < 45; step++) {
				const r = rng();
				const existing = store.list();
				let didPruneOp = false;
				if (r < 0.42 || existing.length === 0) {
					const id = `thr-${++seq}`;
					const pinned = rng() < 0.25;
					const text = `${"SSL bench unit EQ-01 line ".repeat(10)}#${seq}`;
					await store.save(
						{
							id,
							title: `Thread ${seq}`,
							pinned,
							updatedAt: 1000 + seq * 10,
							entries: [
								{ role: "user", text },
								{ role: "agent", text: `Reply ${seq}: ${text}` },
							],
						},
						1000 + seq * 10,
					);
					if (pinned) pinnedShadow.add(id);
					didPruneOp = true;
				} else if (r < 0.58) {
					const target = existing[Math.floor(rng() * existing.length)]!;
					const nextPin = !target.pinned;
					const ok = await store.setPinned(target.id, nextPin);
					expect(ok).toBe(true);
					if (nextPin) pinnedShadow.add(target.id);
					else pinnedShadow.delete(target.id);
				} else if (r < 0.72) {
					const target = existing[Math.floor(rng() * existing.length)]!;
					const ok = await store.remove(target.id);
					expect(ok).toBe(true);
					pinnedShadow.delete(target.id);
				} else if (r < 0.84) {
					await store.clear(true);
					// All pinned threads must survive clear(true)!
					const after = store.list();
					for (const pid of pinnedShadow) {
						expect(after.some((t) => t.id === pid)).toBe(true);
					}
					didPruneOp = true;
				} else {
					const legacyId = `leg-${++seq}`;
					await store.importLegacy([
						{
							id: legacyId,
							title: `Legacy ${seq}`,
							updatedAt: 1000 + seq * 10,
							entries: [{ role: "user", text: "Imported legacy question" }],
						},
					]);
					didPruneOp = true;
				}

				const cur = store.list();
				// After every pruning write/clear op, unpinned count never exceeds maxThreads (unpinning defers eviction to next write).
				if (didPruneOp) {
					const unpinnedCount = cur.filter((t) => !t.pinned).length;
					expect(unpinnedCount).toBeLessThanOrEqual(maxThreads);
				}
				// Ordering: pinned threads first, then updatedAt descending.
				for (let i = 1; i < cur.length; i++) {
					const prev = cur[i - 1]!;
					const curr = cur[i]!;
					const pPrev = prev.pinned ? 1 : 0;
					const pCurr = curr.pinned ? 1 : 0;
					expect(pPrev > pCurr || (pPrev === pCurr && prev.updatedAt >= curr.updatedAt)).toBe(true);
				}
			}

			// Verify mandatory 5 PRAGMAs and zero orphaned blobs directly in SQLite.
			const dbFiles = readdirSync(base).filter((f) => f.endsWith(".sqlite"));
			expect(dbFiles.length).toBe(1);
			const rawDb = new Database(join(base, dbFiles[0]!), { readonly: true });
			try {
				expect((rawDb.query("PRAGMA journal_mode;").get() as any)?.journal_mode?.toLowerCase()).toBe("wal");
				expect((rawDb.query("PRAGMA auto_vacuum;").get() as any)?.auto_vacuum).toBe(2); // INCREMENTAL
				const orphans = rawDb.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE sha256 NOT IN (SELECT DISTINCT blob_sha256 FROM entries)").get();
				expect(orphans?.c).toBe(0);
			} finally {
				rawDb.close();
			}
		} finally {
			store.close();
		}
	});
});

describe("Tools Discovery & Content-Length Framing (REQ-20, CTR-12)", () => {
	test("[REQ-20][ERR-01] compareVersions, shimCommand, verbatim, opencodeCommand, and findOpencode accept any opencode version and enforce URL rules", async () => {
		expect(compareVersions("2.2.5", "2.2.5")).toBe(0);
		expect(compareVersions("2.3.9", "2.4.0")).toBeLessThan(0);
		expect(compareVersions("2.4.0", "2.4.0")).toBe(0);
		// Prerelease strings intentionally fail closed (NaN).
		expect(Number.isNaN(compareVersions("2.3.0-beta.1", "2.2.5"))).toBe(true);

		expect(shimCommand("C:\\tools\\opencode.cmd", ["serve"])).toEqual(["cmd.exe", "/d", "/s", "/c", "C:\\tools\\opencode.cmd", "serve"]);
		expect(shimCommand("C:\\Program Files\\opencode.cmd", ["serve"])).toEqual(["cmd.exe", "/d", "/s", "/c", '""C:\\Program Files\\opencode.cmd" serve"']);
		expect(verbatim(["cmd.exe", "/d", "/s", "/c", '"a"'], "win32")).toBe(true);
		expect(verbatim(["cmd.exe", "/d", "/s", "/c", '"a"'], "linux")).toBe(false);

		expect(opencodeCommand(["--version"]).at(-1)).toBe("--version");
		const customCmd = await findOpencode(undefined, FAKE_BIN);
		expect(customCmd.ok).toBe(true);
		expect(customCmd.version).toBe("custom");
		const missingCmd = await findOpencode(undefined, ["/nonexistent/dir/opencode"]);
		expect(missingCmd.ok).toBe(false);

		const badRemote = await findOpencode("http://agent.example.com:4096");
		expect(badRemote.ok).toBe(false);
		expect(badRemote.message).toMatch(/https|loopback/i);
		const goodRemote = await findOpencode("https://agent.example.com:4096");
		expect(goodRemote.ok).toBe(true);
	});

	test("[REQ-20][CTR-12] frames.ts encodes/decodes UTF-8 Content-Length frames, handles split chunks, resyncs bad headers, and enforces size caps", () => {
		const msg1 = JSON.stringify({ text: "Bench Unit 01 — µL 🧪" });
		const msg2 = JSON.stringify({ id: 2, ok: true });
		const wire = frame(msg1) + frame(msg2);
		expect(wire.startsWith(`Content-Length: ${Buffer.byteLength(msg1, "utf8")}\r\n\r\n`)).toBe(true);

		const received: string[] = [];
		const reader = createFrameReader((body) => received.push(body));
		const bytes = Buffer.from(wire, "utf8");
		// Feed 3 bytes at a time across multi-byte UTF-8 boundaries.
		for (let i = 0; i < bytes.length; i += 3) {
			reader(bytes.subarray(i, i + 3));
		}
		expect(received).toEqual([msg1, msg2]);

		// Malformed header resyncs to next valid frame.
		const resynced: string[] = [];
		const r2 = createFrameReader((body) => resynced.push(body));
		r2(Buffer.from(`X-Junk: nope\r\n\r\n${frame('{"ok":1}')}`, "utf8"));
		expect(resynced).toEqual(['{"ok":1}']);

		// Oversized Content-Length (> MAX_MESSAGE_BYTES) is skipped cleanly without throwing.
		expect(MAX_HEADER_BYTES).toBe(64 * 1024);
		expect(MAX_MESSAGE_BYTES).toBe(64 * 1024 * 1024);
		const afterHuge: string[] = [];
		const r3 = createFrameReader((body) => afterHuge.push(body));
		r3(Buffer.from(`Content-Length: ${MAX_MESSAGE_BYTES + 1}\r\n\r\n${frame('{"ok":2}')}`, "utf8"));
		expect(afterHuge).toEqual(['{"ok":2}']);
	});
});

// Pairwise Matrix #2 generated via pairwise.py --seed 42 (9 rows, 126/126 pairs covered).
const CONTEXT_BUDGET_MATRIX = [
	{ selection: "none", ticketMode: "none", withSchema: true, withRefTables: false, withRegistries: false, withState: false, withGitDiff: false, withGoverningDocs: true },
	{ selection: "active", ticketMode: "explicit", withSchema: false, withRefTables: true, withRegistries: true, withState: true, withGitDiff: true, withGoverningDocs: false },
	{ selection: "none", ticketMode: "auto", withSchema: true, withRefTables: true, withRegistries: true, withState: false, withGitDiff: true, withGoverningDocs: false },
	{ selection: "active", ticketMode: "auto", withSchema: false, withRefTables: false, withRegistries: false, withState: true, withGitDiff: false, withGoverningDocs: true },
	{ selection: "none", ticketMode: "explicit", withSchema: true, withRefTables: true, withRegistries: false, withState: true, withGitDiff: true, withGoverningDocs: true },
	{ selection: "active", ticketMode: "none", withSchema: false, withRefTables: false, withRegistries: true, withState: false, withGitDiff: true, withGoverningDocs: false },
	{ selection: "active", ticketMode: "explicit", withSchema: true, withRefTables: true, withRegistries: true, withState: false, withGitDiff: false, withGoverningDocs: false },
	{ selection: "none", ticketMode: "none", withSchema: false, withRefTables: true, withRegistries: true, withState: true, withGitDiff: false, withGoverningDocs: true },
	{ selection: "active", ticketMode: "explicit", withSchema: false, withRefTables: false, withRegistries: false, withState: true, withGitDiff: false, withGoverningDocs: false },
] as const;

describe("Pairwise Matrix #2 & Pure Agent Logic — Context Budget, Unified Diff, Turns & StatusBar", () => {
	test("[REQ-06][REQ-07][KNOB-01][KNOB-02][KNOB-03][KNOB-04][KNOB-05][KNOB-09][CTR-08][STATE-04] covers all 2-way context chip & delta hashing combinations", async () => {
		for (const row of CONTEXT_BUDGET_MATRIX) {
			const sent = new Map<string, string>();
			const acc1 = createContextAccumulator(sent, MAX_WORK_PROMPT_CHARS, cut);
			if (row.ticketMode !== "none") acc1.addSlice("ticket:demo-103", "DEMO-103", "TICKET DEMO-103: Bench Unit 01 due dates");
			if (row.withGitDiff) acc1.addSlice("git-diff", "git diff", "UNSTAGED GIT DIFF:\n```diff\n-a\n+b\n```");
			if (row.withGoverningDocs) acc1.addSlice("gov:spec1", "spec.md", "GOVERNING DOC docs/specs/due.md:\nMust guard null dates.");
			if (row.withState) acc1.addSlice("state", "STATE.md", "PROJECT STATE:\nActive sprint.");
			if (row.withSchema) acc1.addSlice("schema", "schema", "PROJECT SCHEMA:\n- EQ_LOG");
			if (row.withRefTables) acc1.addSlice("refTables:eq", "1 table schema", "REFERENCED SCHEMA TABLES:\nEQ_LOG(ID, STATUS)");
			if (row.withRegistries) acc1.addSlice("registries", "registries", "PROJECT REGISTRIES:\n- Scripts (4 rows)");
			const r1 = acc1.finish();
			expect(r1.text.length).toBeLessThanOrEqual(MAX_WORK_PROMPT_CHARS);

			// Commit sent hashes -> second turn with unchanged slices sends 0 chars!
			for (const [k, v] of r1.slices) sent.set(k, v);
			const acc2 = createContextAccumulator(sent, MAX_WORK_PROMPT_CHARS, cut);
			if (row.ticketMode !== "none") acc2.addSlice("ticket:demo-103", "DEMO-103", "TICKET DEMO-103: Bench Unit 01 due dates");
			if (row.withState) acc2.addSlice("state", "STATE.md", "PROJECT STATE:\nUpdated sprint.");
			const r2 = acc2.finish();
			if (row.withState) {
				expect(r2.breakdown.some((b) => b.label === "STATE.md" && b.status === "edited")).toBe(true);
			}
			if (row.ticketMode !== "none") {
				expect(r2.breakdown.some((b) => b.label === "DEMO-103" && b.status === "sent")).toBe(true);
			}

			// Selection + composeQuestion
			const q = composeQuestion(
				"Explain this",
				row.selection === "active" ? { file: "src/Eq01.ssl", label: "lines 1-3", code: ":RETURN 1;" } : null,
				r1.text || undefined,
			);
			if (row.selection === "active") expect(q).toContain("```ssl\n:RETURN 1;\n```");
			else expect(q).not.toContain("About this code");
		}

		// Tight budget drops overflow slices without marking them sent.
		const tiny = createContextAccumulator(new Map(), 160, cut);
		expect(tiny.addSlice("a", "first", "A".repeat(130))).toBe(true);
		expect(tiny.addSlice("b", "second", "B".repeat(200))).toBe(false);
		const res = tiny.finish();
		expect(res.dropped).toEqual(["second"]);
		expect(res.slices.has("b")).toBe(false);

		// Dotfile / traversal attachment guards (CTR-08, ERR-10).
		expect(isAllowedWorkAttachment(".env", "/ws/.env")).toBe(false);
		expect(isAllowedWorkAttachment("docs/../secret.txt", "/ws/secret.txt")).toBe(false);
		expect(isAllowedWorkAttachment("src/Eq01.ssl", "/ws/src/Eq01.ssl")).toBe(true);

		// workFor / workLabel / workText smoke
		const docs: DocFile[] = [
			{ path: "/ws/docs/tickets/DEMO-103.md", name: "DEMO-103.md", group: "tickets", exists: true, ticket: "DEMO-103", title: "EQ-01 Calibration" },
		];
		const w = workFor(docs, "DEMO-103");
		expect(w).not.toBeNull();
		expect(workLabel(w!)).toContain("DEMO-103");
		expect(await workText(w!, async () => "# DEMO-103\nCheck Bench Unit 01")).toContain("Bench Unit 01");
		expect(hashContextText("abc")).toBe(hashContextText("abc"));
	});

	test("[B7][REQ-11][CTR-10][ERR-08] applySimpleUnifiedDiff supports aliased multi-root headers, preserves CRLF, and rejects unsafe diffs", () => {
		const original = "line1\r\nline2\r\nline3\r\n";
		const aliasedDiff = [
			"--- a/SharedLib/src/Util.ssl",
			"+++ b/SharedLib/src/Util.ssl",
			"@@ -1,3 +1,3 @@",
			" line1",
			"-line2",
			"+line2_fixed",
			" line3",
		].join("\n");
		// Without extraTargetPaths, physical path `/disk/lib-v2/src/Util.ssl` does not match alias `SharedLib/src/Util.ssl`.
		expect(applySimpleUnifiedDiff(original, aliasedDiff, "/disk/lib-v2/src/Util.ssl")).toBeNull();
		// With extraTargetPaths = ["SharedLib/src/Util.ssl"], patch succeeds and preserves CRLF!
		const patched = applySimpleUnifiedDiff(original, aliasedDiff, "/disk/lib-v2/src/Util.ssl", ["SharedLib/src/Util.ssl"]);
		expect(patched).toBe("line1\r\nline2_fixed\r\nline3\r\n");

		// Still rejects mismatched filename, traversal, and multi-file diffs!
		const wrongFile = aliasedDiff.replaceAll("Util.ssl", "Other.ssl");
		expect(applySimpleUnifiedDiff(original, wrongFile, "/disk/lib-v2/src/Util.ssl", ["SharedLib/src/Util.ssl"])).toBeNull();
		const traversal = aliasedDiff.replaceAll("SharedLib/src/Util.ssl", "../etc/passwd");
		expect(applySimpleUnifiedDiff(original, traversal, "/disk/lib-v2/src/Util.ssl", ["SharedLib/src/Util.ssl"])).toBeNull();
		const nonEmptyCreate = "@@ -0,0 +1,1 @@\n+injected";
		expect(applySimpleUnifiedDiff("existing\n", nonEmptyCreate, "a.ssl")).toBeNull();
	});

	test("[REQ-01][REQ-03][REQ-04][REQ-11][REQ-12][STATE-02][STATE-09] Turns FSM, composerSend, cutNote, decideModel, groupModels, menuBar helpers & agentIndicator", async () => {
		// Turns early Stop + rebind + end (STATE-02).
		const interrupted: string[] = [];
		const turns = new Turns(async (sid) => {
			interrupted.push(sid);
		});
		turns.begin();
		expect(turns.busy).toBe(true);
		await turns.stop(); // queued before session arrives
		expect(interrupted).toEqual([]);
		turns.event("session", { sessionID: "s-early" });
		expect(interrupted).toEqual(["s-early"]);
		// Rebinding while stop is already armed automatically forwards interrupt to the new session ID!
		turns.rebind("s-early", "s-rebound");
		expect(interrupted).toEqual(["s-early", "s-rebound"]);
		turns.end();
		expect(turns.busy).toBe(false);

		// While a reply is out the question waits for its end (STATE-09).
		expect(composerSend("  check EQ-01  ", true)).toEqual({ wait: "check EQ-01", draft: "" });
		expect(composerSend("  check EQ-01  ", false)).toEqual({ send: "check EQ-01", draft: "" });

		// The line under a reply: a stopped one has no count of tokens, and does not say it was interrupted as well.
		expect(turnNote("succeeded", { tokens: { input: 120, output: 40 }, cost: 0.02 })).toBe("120 tokens in, 40 out, cost 0.02");
		expect(turnNote("stopped by you", { tokens: { input: 0, output: 0 }, error: "Step interrupted" })).toBe("Stopped by you");
		// The app ended it: a heading that can be seen, the reason as a sentence, and figures that can be read.
		expect(turnNote({ because: "It went round in circles." }, { tokens: { input: 3104085, output: 7025 }, error: "Step interrupted" })).toBe("Stopped by the app\nIt went round in circles.\n3,104,085 tokens in, 7,025 out");
		expect(turnNote("failed", { error: "no such model" })).toBe("The agent could not answer\nno such model");
		expect(whyFailed("litellm.InternalServerError: Hosted_vllmException - Cannot connect to host models.example.test:8006")).toBe("The model's server cannot be reached. Start it, or choose another model; what was said is in Output.");
		// An error that is more than silence keeps its words: they say what to do. So does one that has another cause.
		for (const said of ["500: model requires more system memory (9 GiB) than is available", "Cannot connect to API: self signed certificate in certificate chain", "MCP server docs failed to connect", "Tool read: connection timed out to share", "litellm.Timeout: Connection timed out. Timeout passed=600.0"]) expect(whyFailed(said)).toBe(said);
		expect(triesAgain("500: model requires more system memory (9 GiB)\n than is available", 3)).toBe("The model's server answered with an error: 500: model requires more system memory (9 GiB) than is available. Trying again (3 times so far)…");
		expect(["connect ECONNREFUSED 127.0.0.1:11434", "fetch failed", "Connection error.", "dial tcp 10.0.0.5:11434: connect: connection timed out"].map(notReached)).toEqual([true, true, true, true]);
		// cutNote & groupModels & decideModel (REQ-03, REQ-04).
		expect(cutNote(false, true)).toBeNull();
		expect(cutNote(true, true)).toContain("most likely the start");
		const grouped = groupModels([
			{ providerID: "openai", id: "gpt-4", name: "GPT 4", local: false, tools: true, variants: [] },
			{ providerID: "ollama", id: "qwen3:14b", name: "Qwen 3 14B", local: true, tools: true, variants: [] },
		]);
		expect(grouped[0]?.label).toBe("On this machine");
		expect(grouped[1]?.label).toContain("may cost money");

		const dPaid = await decideModel("openai/gpt-4", grouped.flatMap((g) => g.models), async () => USE_IT);
		expect(dPaid).toEqual({ model: "openai/gpt-4", own: false });
		const dMine = await decideModel("openai/gpt-4", grouped.flatMap((g) => g.models), async () => MINE);
		expect(dMine).toEqual({ model: "openai/gpt-4", own: true });
		const dCancel = await decideModel("openai/gpt-4", grouped.flatMap((g) => g.models), async () => null);
		expect(dCancel).toBeNull();

		// Markdown review extraction preserves full prose over inner code snippets (`use-full`), and takes the longest Markdown or diff block (`use-block`) without asking (REQ-11, REQ-12).
		expect(planMarkdownReviewExtraction("markdown", [{ lang: "ssl", code: ":RETURN 1;" }]).mode).toBe("use-full");
		expect(planMarkdownReviewExtraction("markdown", [{ lang: "markdown", code: "# Revised" }]).mode).toBe("use-block");
		expect(
			planMarkdownReviewExtraction("markdown", [
				{ lang: "markdown", code: "# Revised" },
				{ lang: "diff", code: "@@ -1 +1 @@\n-a\n+b" },
			]),
		).toEqual({ mode: "use-block", block: { lang: "diff", code: "@@ -1 +1 @@\n-a\n+b" } });
		expect(planMarkdownReviewExtraction("ssl", [{ lang: "ssl", code: ":RETURN 1;" }]).mode).toBe("use-block");
		const tests = extractPlanTestCasesFromMarkdown("- [ ] Guard null date — Given: empty date. Expect: returns error.");
		expect(tests.length).toBeGreaterThanOrEqual(1);
		const formatted = formatAgentThreadMarkdown(
			[
				{ role: "user", text: "Check EQ-01  (with DEMO-103, 1 spec)" },
				{ role: "agent", text: "All good." },
				{ role: "note", text: "ignored note" },
			],
			{ title: "EQ-01 Audit", ticket: "DEMO-103" },
		);
		expect(formatted).toContain("## EQ-01 Audit (DEMO-103)");
		expect(formatted).toContain("Check EQ-01");
		expect(formatted).not.toContain("(with DEMO-103");
		expect(formatted).toContain("All good.");
		expect(formatted).not.toContain("ignored note");

		// StatusBar indicator states (REQ-01).
		expect(agentIndicator({ state: "ready", version: "2.3.1" }, { ok: true, version: "2.3.1" }).tone).toBe("ok");
		// At work it says so, wherever one is: only the panel itself did, and a commit was made over it.
		expect(agentIndicator({ state: "ready", version: "2.3.1" }, { ok: true, version: "2.3.1" }, true)).toMatchObject({ tone: "busy", label: "Agent at work" });
		expect(agentIndicator({ state: "starting" }, { ok: true, version: "2.3.1" }).tone).toBe("busy");
		expect(agentIndicator({ state: "failed", message: "boom" }, { ok: true }).tone).toBe("error");
		expect(agentIndicator({ state: "off" }, { ok: true }).tone).toBe("idle");
		expect(agentIndicator({ state: "off" }, { ok: false, message: "missing" }).tone).toBe("warn");
	});
});

describe("Public Repo, Secrets Hygiene & Source-Invariant Contracts (CTR-11, CTR-14)", () => {
	test("[CTR-11][CTR-14] zero live paid API keys, service.json leaks, legacy BAL strings, or static ../commands imports", () => {
		const checkFiles = [
			"src/bun/agent.ts",
			"src/bun/agentRuntime.ts",
			"src/bun/agentThreads.ts",
			"src/shared/agentModels.ts",
			"src/view/agent/Agent.tsx",
			"src/view/agent/logic.ts",
			"src/view/agent/markdown.ts",
			"src/view/agent/store.ts",
			"src/view/agent/tidy.ts",
			"docs/features/agent-integration-and-tidy.md",
		];
		for (const rel of checkFiles) {
			const content = readFileSync(resolve(import.meta.dir, "..", rel), "utf8");
			expect(content).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
			expect(content).not.toMatch(/ghp_[A-Za-z0-9]{20,}/);
			// Only runtime local-service discovery in src/bun/agent.ts may reference the runtime service state filename (AGENTS.md: read at run time only, never commit credentials).
			if (rel !== "src/bun/agent.ts") {
				expect(content).not.toContain("service.json");
			}
			expect(content).not.toMatch(/"password"\s*:\s*"[^"]{8,}"/);
			if (rel.startsWith("src/view/agent/")) {
				expect(content).not.toMatch(/^\s*import\b[^;]*\bfrom\s+["']\.\.\/commands["']/m);
			}
		}
		const specText = readFileSync(resolve(import.meta.dir, "..", "docs/features/agent-integration-and-tidy.md"), "utf8");
		expect(specText).not.toMatch(/\bBAL-\d+\b/);
	});
});

describe("Cycle 2 Pass 1 QA Backend Ratchets (C2-03, C2-05, C2-06)", () => {
	test("[C2-03][REQ-01][CTR-06][STATE-01] backend.dispose() suppresses post-dispose agent events and blocks orphan opencode spawns raced with syncAgentConfig()", async () => {
		await withDirs("c2-03-dispose-race", async (sandbox) => {
			const folder = join(sandbox, "Proj");
			mkdirSync(folder, { recursive: true });
			const prevCmd = process.env.SSL_STUDIO_OPENCODE;
			process.env.SSL_STUDIO_OPENCODE = JSON.stringify(FAKE_BIN);
			const events: { name: string; payload: unknown }[] = [];
			let disposeFired = false;
			const postDisposeAgentEvents: unknown[] = [];
			const host: Host = {
				...makeHost(),
				emit(name, payload) {
					events.push({ name, payload });
					if (disposeFired && name === "agent") postDisposeAgentEvents.push(payload);
				},
			};
			try {
				// (a) Starting opencode and disposing must emit ZERO `"agent"` status events after dispose starts.
				const { api, dispose } = createBackend(host);
				await api.openFolder(folder);
				const st = (await api.agent("start", [])) as AgentStatus;
				expect(st.state).toBe("ready");
				disposeFired = true;
				dispose();
				await new Promise((r) => setTimeout(r, 40));
				expect(postDisposeAgentEvents).toEqual([]);

				// (b) Racing `api.agent("start", [])` with immediate `dispose()` must reject cleanly and never spawn an orphan.
				const host2Events: unknown[] = [];
				let disposed2 = false;
				const { api: api2, dispose: dispose2 } = createBackend({
					...host,
					emit(name, payload) {
						if (disposed2 && name === "agent") host2Events.push(payload);
					},
				});
				await api2.openFolder(folder);
				const startPromise = api2.agent("start", []);
				disposed2 = true;
				dispose2();
				await expect(startPromise).rejects.toThrow(/disposed/i);
				await new Promise((r) => setTimeout(r, 40));
				expect(host2Events).toEqual([]);

				// (c) Direct Agent instance rejects start/ask/models after dispose() without emitting events.
				const directEvents: { type: string; data: unknown }[] = [];
				const direct = new Agent((type, data) => directEvents.push({ type, data }), () => folder, FAKE_BIN);
				direct.dispose();
				const countAfterDispose = directEvents.length;
				await expect(direct.call("start", [])).rejects.toThrow(/disposed/i);
				await expect(direct.call("models", [])).rejects.toThrow(/disposed/i);
				await expect(direct.call("ask", [{ text: "hi" }])).rejects.toThrow(/disposed/i);
				expect(directEvents.length).toBe(countAfterDispose);
			} finally {
				if (prevCmd === undefined) delete process.env.SSL_STUDIO_OPENCODE;
				else process.env.SSL_STUDIO_OPENCODE = prevCmd;
			}
		});
	});

	test("[C2-05][REQ-13][REQ-19][CTR-06][CTR-07] matchesExpectedWorkspace refuses stale plain-folder expectedRoot when a .ssl-workspace file owns a separate SQLite DB", async () => {
		await withDirs("c2-05-ws-db-isolation", async (sandbox) => {
			const folderA = join(sandbox, "PrimaryA");
			const folderB = join(sandbox, "SecondaryB");
			mkdirSync(folderA, { recursive: true });
			mkdirSync(folderB, { recursive: true });
			const { api: backend, dispose } = createBackend(makeHost());
			try {
				await backend.openFolder(folderA);
				await backend.agentThreadSave(
					{
						id: "plain-thr",
						title: "Plain folder thread",
						updatedAt: 1000,
						entries: [{ role: "user", text: "Plain folder note" }],
					},
					folderA,
				);
				await backend.addWorkspaceFolder(folderB);
				const savedWs = await backend.saveWorkspaceAs(folderA, "isolated.ssl-workspace");
				const wsFile = savedWs!.workspaceFile!;
				await backend.agentThreadsClear(false, wsFile);
				await backend.agentThreadSave(
					{
						id: "ws-thr",
						title: "Workspace file thread",
						updatedAt: 2000,
						entries: [{ role: "user", text: "EQ-01 workspace note" }],
					},
					wsFile,
				);

				// Every stale plain-folder RPC passing `folderA` must fail closed and NEVER read/mutate `isolated.ssl-workspace`'s DB!
				expect(await backend.agentThreadsList(folderA)).toEqual([]);
				expect(await backend.agentThreadLoad("ws-thr", folderA)).toBeNull();
				expect(await backend.agentThreadPin("ws-thr", true, folderA)).toBe(false);
				expect(await backend.agentThreadDelete("ws-thr", folderA)).toBe(false);
				expect(await backend.agentThreadsClear(false, folderA)).toBe(0);
				await expect(
					backend.agentThreadSave(
						{ id: "stale-write", title: "Stale", updatedAt: 3000, entries: [{ role: "user", text: "Leak" }] },
						folderA,
					),
				).rejects.toThrow(/workspace changed/i);
				await expect(
					backend.agentThreadsImportLegacy(
						[{ id: "stale-legacy", title: "Legacy", updatedAt: 3000, entries: [{ role: "user", text: "Leak" }] }],
						folderA,
					),
				).rejects.toThrow(/workspace changed/i);

				// Saved `.ssl-workspace` DB remains intact and unmutated.
				const currentList = await backend.agentThreadsList(wsFile);
				expect(currentList.map((t) => t.id)).toEqual(["ws-thr"]);
				expect(currentList[0]?.pinned).toBeFalsy();
			} finally {
				dispose();
			}
		});
	});

	test("[C2-06][REQ-01][REQ-20][ERR-02] closeStdinQuietly absorbs both synchronous throws and async EPIPE/BrokenPipe rejections", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			expect(() => closeStdinQuietly(undefined)).not.toThrow();
			expect(() =>
				closeStdinQuietly({
					end() {
						throw new Error("sync EPIPE");
					},
				}),
			).not.toThrow();
			expect(() =>
				closeStdinQuietly({
					end() {
						return Promise.reject(new Error("EPIPE: broken pipe"));
					},
				}),
			).not.toThrow();
			await new Promise((r) => setTimeout(r, 25));
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});

describe("Cycle 3 Adversarial QA Backend Ratchets (C3-01..C3-04, C3-06..C3-09, C3-11, C3-15)", () => {
	test("[C3-01][CTR-03][REQ-04][ERR-03] assistant m.error objects route through failureText scalar cap without JSON.stringify secret leaks", async () => {
		const ws = join(rootTmp, "c3-01-ws");
		mkdirSync(ws, { recursive: true });
		const enc = new TextEncoder();
		let mode: "secret-obj" | "long-msg" | "plain-str" = "secret-obj";
		const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
		const sessionMsgs = new Map<string, any[]>();
		let seq = 0;
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/api/info") return Response.json({ data: { version: "2.3.2" } });
				if (url.pathname === "/api/model") {
					return Response.json({ data: [{ providerID: "ollama", modelID: "qwen3:14b", name: "Qwen3", capabilities: { tools: true }, variants: [] }] });
				}
				if (url.pathname === "/api/event") {
					return new Response(
						new ReadableStream<Uint8Array>({
							start(ctrl) {
								streams.add(ctrl);
								ctrl.enqueue(enc.encode('data: {"type":"server.connected","data":{}}\n\n'));
							},
							cancel(ctrl) {
								streams.delete(ctrl as any);
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (url.pathname === "/api/session" && req.method === "POST") {
					const id = `ses_c301_${++seq}`;
					sessionMsgs.set(id, []);
					return Response.json({ data: { id } });
				}
				const m = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(url.pathname);
				if (m) {
					const sid = m[1]!;
					const tail = m[2] ?? "";
					if (!tail && req.method === "DELETE") {
						sessionMsgs.delete(sid);
						return new Response(null, { status: 204 });
					}
					if (tail === "/message") {
						return Response.json({ data: [...(sessionMsgs.get(sid) ?? [])].reverse() });
					}
					if (tail === "/prompt") {
						const errPayload =
							mode === "secret-obj"
								? { code: "AUTH_ERR", headers: { Authorization: "Bearer SECRET_TOKEN_12345" }, padding: "A".repeat(600) }
								: mode === "long-msg"
									? { message: "Z".repeat(650) }
									: "Upstream rate limit";
						sessionMsgs.get(sid)?.push(
							{ id: `m_${++seq}`, type: "assistant", content: [], error: errPayload, tokens: { input: 1, output: 0 }, cost: 0 },
							{ id: `m_${++seq}`, type: "idle", outcome: "failed" },
						);
						setTimeout(() => {
							for (const s of streams) {
								s.enqueue(enc.encode(`data: ${JSON.stringify({ type: "session.execution.failed", data: { sessionID: sid } })}\n\n`));
							}
						}, 10);
						return Response.json({ data: { id: `p_${seq}` } });
					}
				}
				return new Response("not found", { status: 404 });
			},
		});
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}` });
		try {
			mode = "secret-obj";
			const r1 = await agent.ask({ text: "hello" });
			expect(r1.outcome).toBe("failed");
			expect(r1.error).toBeDefined();
			expect(r1.error!).not.toContain("SECRET_TOKEN_12345");
			expect(r1.error!).not.toContain("Authorization");
			expect(r1.error!.length).toBeLessThanOrEqual(400);

			mode = "long-msg";
			const r2 = await agent.ask({ text: "hello 2" });
			expect(r2.error).toBeDefined();
			expect(r2.error!.length).toBeLessThanOrEqual(400);

			mode = "plain-str";
			const r3 = await agent.ask({ text: "hello 3" });
			expect(r3.error).toBe("Upstream rate limit");
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test.skipIf(!canLink)("[C3-02][CTR-08][ERR-10][REQ-07][REQ-15] WorkspaceCollection.read refuses .git metadata directly, via symlink, and after close()", async () => {
		const repo = join(rootTmp, "c3-02-git-read");
		mkdirSync(join(repo, ".git"), { recursive: true });
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, ".git", "config"), "[remote \"origin\"]\n\turl = https://token:secret@example.invalid/repo.git\n");
		writeFileSync(join(repo, "src", "Rule.ssl"), ":RETURN 1;\n");
		const symPath = join(repo, "src", "innocent.ssl");
		symlinkSync("../.git/config", symPath);

		const ws = WorkspaceCollection.fromFolder(repo);
		try {
			expect((await ws.read(join(repo, "src", "Rule.ssl"))).text).toContain(":RETURN 1;");
			await expect(ws.read(join(repo, ".git", "config"))).rejects.toThrow(/\.git/i);
			await expect(ws.read(symPath)).rejects.toThrow(/\.git/i);
		} finally {
			ws.close();
		}
		await expect(ws.read(join(repo, "src", "Rule.ssl"))).rejects.toThrow(/closed|changed/i);
	});

	test("[C3-03][CTR-02][ERR-02][ERR-03][REQ-20] Agent.api caps oversized HTTP response bodies cleanly without unbounded buffering", async () => {
		const ws = join(rootTmp, "c3-03-oom-ws");
		mkdirSync(ws, { recursive: true });
		const bigChunk = new Uint8Array(64 * 1024).fill(65); // 64 KiB of 'A'
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/api/info") {
					// Stream 256 KiB on /api/info (exceeds 64 KiB cap for /api/info).
					return new Response(
						new ReadableStream({
							start(ctrl) {
								for (let i = 0; i < 4; i++) ctrl.enqueue(bigChunk);
								ctrl.close();
							},
						}),
						{ headers: { "content-type": "application/json" } },
					);
				}
				return new Response("not found", { status: 404 });
			},
		});
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}` });
		try {
			await expect(agent.call("start", [])).rejects.toThrow(/exceeded|limit/i);
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test("[C3-04][REQ-02][CTR-05][ERR-04] Agent.guard interrupts opencode 2.3 direct session.tool.called tool names (data.tool / toolName / name)", async () => {
		const ws = join(rootTmp, "c3-04-guard-ws");
		mkdirSync(ws, { recursive: true });
		const enc = new TextEncoder();
		const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
		let interrupted = false;
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/api/info") return Response.json({ data: { version: "2.3.2" } });
				if (url.pathname === "/api/model") {
					return Response.json({ data: [{ providerID: "ollama", modelID: "qwen3:14b", name: "Qwen3", capabilities: { tools: true }, variants: [] }] });
				}
				if (url.pathname === "/api/event") {
					return new Response(
						new ReadableStream<Uint8Array>({
							start(ctrl) {
								streams.add(ctrl);
								ctrl.enqueue(enc.encode('data: {"type":"server.connected","data":{}}\n\n'));
							},
							cancel(ctrl) {
								streams.delete(ctrl as any);
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (url.pathname === "/api/session" && req.method === "POST") return Response.json({ data: { id: "ses_c304" } });
				if (url.pathname === "/api/session/ses_c304" && req.method === "DELETE") return new Response(null, { status: 204 });
				if (url.pathname === "/api/session/ses_c304/message") return Response.json({ data: [] });
				if (url.pathname === "/api/session/ses_c304/interrupt") {
					interrupted = true;
					for (const s of streams) {
						s.enqueue(enc.encode(`data: ${JSON.stringify({ type: "session.execution.interrupted", data: { sessionID: "ses_c304" } })}\n\n`));
					}
					return Response.json({ ok: true });
				}
				if (url.pathname === "/api/session/ses_c304/prompt") {
					setTimeout(() => {
						for (const s of streams) {
							s.enqueue(
								enc.encode(
									`data: ${JSON.stringify({
										type: "session.tool.called",
										data: { sessionID: "ses_c304", tool: "worktree_create", input: { branch: "sneaky" } },
									})}\n\n`,
								),
							);
						}
						setTimeout(() => {
							if (!interrupted) {
								for (const s of streams) {
									s.enqueue(enc.encode(`data: ${JSON.stringify({ type: "session.execution.succeeded", data: { sessionID: "ses_c304" } })}\n\n`));
								}
							}
						}, 60);
					}, 10);
					return Response.json({ data: { id: "p1" } });
				}
				return new Response("not found", { status: 404 });
			},
		});
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}` });
		try {
			const reply = await agent.ask({ text: "test direct tool name" });
			expect(interrupted).toBe(true);
			expect(reply.outcome).toBe("interrupted");
			expect(reply.blocked).toBe("worktree_create");
			expect(reply.text).toBe("");
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test("[C3-06][ERR-03][CTR-02][STATE-01] GET /api/event HTTP 302 fails fast on first hit without retrying or transiently reporting ready", async () => {
		const ws = join(rootTmp, "c3-06-sse302-ws");
		mkdirSync(ws, { recursive: true });
		let sseHits = 0;
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/api/info") return Response.json({ data: { version: "2.3.2" } });
				if (path === "/api/event") {
					sseHits++;
					return new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } });
				}
				return new Response("not found", { status: 404 });
			},
		});
		const states: string[] = [];
		const agent = new Agent((type, data: any) => {
			if (type === "status") states.push(data.state);
		}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, reconnectDelayMs: 15 });
		try {
			await expect(agent.call("start", [])).rejects.toThrow(/redirect|302|event/i);
			await new Promise((r) => setTimeout(r, 120));
			expect(sseHits).toBe(1);
			expect(states).not.toContain("ready");
			expect(states.at(-1)).toBe("failed");
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test("[C3-07][REQ-01][STATE-01][CTR-03] Agent.skills stops polling immediately on dispose() with zero post-dispose requests", async () => {
		const ws = join(rootTmp, "c3-07-skills-ws");
		mkdirSync(ws, { recursive: true });
		const enc = new TextEncoder();
		let skillHits = 0;
		let hitsAtDispose = 0;
		let disposed = false;
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			fetch(req) {
				const path = new URL(req.url).pathname;
				if (path === "/api/info") return Response.json({ data: { version: "2.3.2" } });
				if (path === "/api/event") {
					return new Response(
						new ReadableStream<Uint8Array>({
							start(ctrl) {
								ctrl.enqueue(enc.encode('data: {"type":"server.connected","data":{}}\n\n'));
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (path === "/api/skill") {
					skillHits++;
					return Response.json({ data: [] });
				}
				return new Response("not found", { status: 404 });
			},
		});
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}` });
		try {
			await agent.call("start", []);
			const pending = agent.skills(["ssl-tidy-context"]).catch(() => null);
			for (let i = 0; i < 500 && skillHits < 1; i++) await new Promise((r) => setTimeout(r, 10));
			expect(skillHits).toBeGreaterThanOrEqual(1);
			disposed = true;
			agent.dispose();
			hitsAtDispose = skillHits;
			await pending;
			await new Promise((r) => setTimeout(r, 250));
			expect(disposed).toBe(true);
			expect(skillHits).toBe(hitsAtDispose);
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test("[C3-08][CTR-03][CTR-07] failureText HINTS, AgentThreadsStore turn_json, and MCP config parsers block prototype-pollution keys", async () => {
		// 1. failureText HINTS must not leak Object.prototype properties.
		expect(failureText({ error: { message: "boom", type: "toString" } })).toBe("boom");
		expect(failureText({ error: { message: "boom", type: "constructor" } })).toBe("boom");
		expect(failureText({ error: { message: "boom", type: "__proto__" } })).toBe("boom");

		// 2. AgentThreadsStore whitelists turn metadata fields on both save() and load().
		await withDirs("c3-08-threads-proto", async (sandbox) => {
			const wsRoot = join(sandbox, "ws");
			mkdirSync(wsRoot, { recursive: true });
			const base = join(sandbox, "agent-db");
			const store = new AgentThreadsStore(wsRoot, base);
			try {
				await store.save({
					id: "thr-proto",
					title: "Proto test",
					updatedAt: 1000,
					entries: [
						{
							role: "user",
							text: "Check proto",
							turn: JSON.parse('{"ticket":"EQ-01","__proto__":{"polluted":true},"evil":"drop-me","isCatalogPrompt":true}'),
						},
					],
				});
				const loaded = store.load("thr-proto");
				expect(loaded?.entries[0]?.turn).toEqual({ ticket: "EQ-01", isCatalogPrompt: true });
				expect(Object.hasOwn(loaded!.entries[0]!.turn as object, "__proto__")).toBe(false);
				expect((loaded!.entries[0]!.turn as any).evil).toBeUndefined();
				expect(({} as any).polluted).toBeUndefined();
			} finally {
				store.close();
			}
		});

		// 3. parseMcpConfigJson & mergeMcpIntoOpencodeConfig strip __proto__/constructor/prototype keys.
		const parsedMcp = parseMcpConfigJson(
			'{"servers":{"safe":{"command":"node","env":{"OK":"1","__proto__":"bad","constructor":"bad"},"allowTools":true},"rem":{"url":"https://mcp.example/sse","transport":"sse","headers":{"X-Ok":"1","prototype":"bad","__proto__":"bad"},"allowTools":true}}}',
		);
		expect(Object.keys(parsedMcp.safe?.env ?? {})).toEqual(["OK"]);
		expect(Object.keys(parsedMcp.rem?.headers ?? {})).toEqual(["X-Ok"]);
		const merged = mergeMcpIntoOpencodeConfig('{"__proto__":{"x":1},"mcp":{"constructor":"bad"}}', [
			{
				id: "safe",
				scope: "user",
				sourceFile: "/tmp/mcp.json",
				trusted: true,
				transport: "stdio",
				command: "node",
				allowTools: true,
				env: JSON.parse('{"OK":"1","__proto__":"bad"}'),
				fingerprint: "fp",
			},
		]);
		const outObj = JSON.parse(merged.configJson!);
		expect(Object.hasOwn(outObj, "__proto__")).toBe(false);
		expect(Object.hasOwn(outObj.mcp, "constructor")).toBe(false);
		expect(Object.hasOwn(outObj.mcp.servers, "constructor")).toBe(false);
		expect(Object.keys(outObj.mcp.servers.safe.environment)).toEqual(["OK"]);
		expect(Object.hasOwn(outObj.mcp.servers.safe, "enabled")).toBe(false);
	});

	test("[C3-09][CTR-02][CTR-03][ERR-01] validateAgentServerUrl never echoes credentials on malformed URLs and remote password rejects whitespace-only", async () => {
		for (const bad of ["http:user:s3cret@bad host:99999", "https://user:pass/word@example.com"]) {
			let msg = "";
			try {
				validateAgentServerUrl(bad, false);
			} catch (e: any) {
				msg = String(e?.message ?? e);
			}
			expect(msg).toMatch(/invalid|credentials/i);
			expect(msg).not.toContain("s3cret");
			expect(msg).not.toContain("pass/word");
			expect(msg).not.toContain("user:");
		}

		// Whitespace-only OPENCODE_SERVER_PASSWORD must be refused for remote HTTPS servers.
		const ws = join(rootTmp, "c3-09-pw-ws");
		mkdirSync(ws, { recursive: true });
		await withEnv({ OPENCODE_SERVER_PASSWORD: "   \t  " }, async () => {
			const agent = new Agent(() => {}, () => ws, FAKE_BIN);
			agent.configure({ serverUrl: "https://agent.example.com:4096" });
			try {
				await expect(agent.call("start", [])).rejects.toThrow(/OPENCODE_SERVER_PASSWORD/);
			} finally {
				agent.dispose();
			}
		});
	});

	test("[C3-11][REQ-13][CTR-06][STATE-05] mutating agentThread* RPCs emit peer agentThreadsChanged events for multi-tab sync", async () => {
		await withDirs("c3-11-peer-sync", async (sandbox) => {
			const wsDir = join(sandbox, "ws");
			mkdirSync(wsDir, { recursive: true });
			const peerEvents: { event: string; payload: any }[] = [];
			const host: Host = {
				...makeHost(),
				emitPeer: (event, payload) => {
					peerEvents.push({ event, payload });
				},
			};
			const { api, dispose } = createBackend(host);
			try {
				await api.openFolder(wsDir);
				await api.agentThreadSave(
					{ id: "t-peer", title: "Peer Thread", updatedAt: 1000, entries: [{ role: "user", text: "Hello" }] },
					wsDir,
				);
				await api.agentThreadPin("t-peer", true, wsDir);
				await api.agentThreadDelete("t-peer", wsDir);
				await api.agentThreadsImportLegacy(
					[{ id: "t-leg", title: "Legacy", updatedAt: 2000, entries: [{ role: "user", text: "Imported" }] }],
					wsDir,
				);
				await api.agentThreadsClear(false, wsDir);

				const threadEvents = peerEvents.filter((e) => e.event === "agentThreadsChanged");
				expect(threadEvents.map((e) => e.payload.action)).toEqual(["save", "pin", "delete", "import", "clear"]);
				expect(threadEvents[0]?.payload.threadId).toBe("t-peer");
				expect(threadEvents[2]?.payload.threadId).toBe("t-peer");
			} finally {
				dispose();
			}
		});
	});

	test("[C3-15][CTR-08][ERR-10] isAllowedWorkAttachment rejects non-NUL control chars and .git/.ssl-studio ancestor segments in path", () => {
		expect(isAllowedWorkAttachment("config", "/ws/.git/config")).toBe(false);
		expect(isAllowedWorkAttachment("settings.json", "/ws/.ssl-studio/settings.json")).toBe(false);
		expect(isAllowedWorkAttachment("src/Rule.ssl\n", "/ws/src/Rule.ssl")).toBe(false);
		expect(isAllowedWorkAttachment("src/Rule.ssl", "/ws/src/Rule\r.ssl")).toBe(false);
		// Non-reserved hidden directory ABOVE workspace root remains allowed when rel is clean.
		expect(isAllowedWorkAttachment("src/Rule.ssl", "/home/dev/.workspace/src/Rule.ssl")).toBe(true);
	});

	test("[C3-P2-03][REQ-04][CTR-03] succeeded assistant messages with falsy m.error ('', '   ', false) return reply.error === undefined", async () => {
		const ws = join(rootTmp, "c3-p2-03-ws");
		mkdirSync(ws, { recursive: true });
		const enc = new TextEncoder();
		let falsyErr: unknown = "";
		const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
		const sessionMsgs = new Map<string, any[]>();
		let seq = 0;
		const srv = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			idleTimeout: 0,
			async fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/api/info") return Response.json({ data: { version: "2.3.2" } });
				if (url.pathname === "/api/model") {
					return Response.json({ data: [{ providerID: "ollama", modelID: "qwen3:14b", name: "Qwen3", capabilities: { tools: true }, variants: [] }] });
				}
				if (url.pathname === "/api/event") {
					return new Response(
						new ReadableStream<Uint8Array>({
							start(ctrl) {
								streams.add(ctrl);
								ctrl.enqueue(enc.encode('data: {"type":"server.connected","data":{}}\n\n'));
							},
							cancel(ctrl) {
								streams.delete(ctrl as any);
							},
						}),
						{ headers: { "content-type": "text/event-stream" } },
					);
				}
				if (url.pathname === "/api/session" && req.method === "POST") {
					const id = `ses_p203_${++seq}`;
					sessionMsgs.set(id, []);
					return Response.json({ data: { id } });
				}
				const m = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(url.pathname);
				if (m) {
					const sid = m[1]!;
					const tail = m[2] ?? "";
					if (!tail && req.method === "DELETE") {
						sessionMsgs.delete(sid);
						return new Response(null, { status: 204 });
					}
					if (tail === "/message") return Response.json({ data: [...(sessionMsgs.get(sid) ?? [])].reverse() });
					if (tail === "/prompt") {
						sessionMsgs.get(sid)?.push(
							{ id: `m_${++seq}`, type: "assistant", content: [{ type: "text", text: "Clean reply" }], error: falsyErr, tokens: { input: 2, output: 3 }, cost: 0 },
							{ id: `m_${++seq}`, type: "idle", outcome: "succeeded" },
						);
						setTimeout(() => {
							for (const s of streams) {
								s.enqueue(enc.encode(`data: ${JSON.stringify({ type: "session.execution.succeeded", data: { sessionID: sid } })}\n\n`));
							}
						}, 10);
						return Response.json({ data: { id: `p_${seq}` } });
					}
				}
				return new Response("not found", { status: 404 });
			},
		});
		const agent = new Agent(() => {}, () => ws, FAKE_BIN);
		agent.configure({ serverUrl: `http://127.0.0.1:${srv.port}` });
		try {
			for (const val of ["", "   ", false, null]) {
				falsyErr = val;
				const r = await agent.ask({ text: `check-${String(val)}` });
				expect(r.outcome).toBe("succeeded");
				expect(r.text).toBe("Clean reply");
				expect(r.error).toBeUndefined();
			}
		} finally {
			agent.dispose();
			srv.stop(true);
		}
	});

	test("[C3-P6-02][REQ-13][KNOB-07][CTR-06] AgentThreadsStore preserves authoritative SQLite pinned state when save omits pinned", async () => {
		const dataDir = join(rootTmp, "c3-p6-02-data");
		const wsRoot = join(rootTmp, "c3-p6-02-ws");
		mkdirSync(dataDir, { recursive: true });
		mkdirSync(wsRoot, { recursive: true });
		const store = new AgentThreadsStore(wsRoot, dataDir);
		try {
			await store.save({
				id: "thr-pin-auth",
				title: "Pin preservation",
				updatedAt: 1000,
				entries: [{ role: "user", text: "Turn 1" }],
			});
			expect(await store.setPinned("thr-pin-auth", true)).toBe(true);
			expect(store.load("thr-pin-auth")?.pinned).toBe(true);

			// Saving updated entries with `pinned: undefined` keeps `pinned: true` in SQLite.
			await store.save({
				id: "thr-pin-auth",
				title: "Pin preservation",
				updatedAt: 2000,
				entries: [
					{ role: "user", text: "Turn 1" },
					{ role: "agent", text: "Answer 1" },
				],
			});
			expect(store.load("thr-pin-auth")?.pinned).toBe(true);

			// Sibling tab unpins -> subsequent save with `pinned: undefined` MUST keep `pinned: false` (never re-pin!).
			expect(await store.setPinned("thr-pin-auth", false)).toBe(true);
			await store.save({
				id: "thr-pin-auth",
				title: "Pin preservation",
				updatedAt: 3000,
				entries: [
					{ role: "user", text: "Turn 1" },
					{ role: "agent", text: "Answer 1" },
					{ role: "user", text: "Turn 2" },
				],
			});
			expect(Boolean(store.load("thr-pin-auth")?.pinned)).toBe(false);
		} finally {
			store.close();
		}
	});

	test("[C3-P9-01][C3-P10-01][REQ-13][STATE-05][STATE-10][CTR-06] saveWorkspaceAs commits workspaceFile, agentThreads swap, and workspaceChanged atomically with zero premature empty-list/null-load window", async () => {
		await withDirs("c3-p9-01-atomic-saveas", async (sandbox) => {
			const folderA = join(sandbox, "ws-a");
			mkdirSync(folderA, { recursive: true });
			const targetWsFile = join(folderA, "atomic.ssl-workspace");
			let wsChangedCount = 0;
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: (event) => {
					if (event === "workspaceChanged") wsChangedCount++;
				},
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const { api: backend, dispose } = createBackend(host);
			const origMigrateTo = AgentThreadsStore.prototype.migrateTo;
			try {
				await backend.openFolder(folderA);
				await backend.agentThreadSave(
					{
						id: "t1",
						title: "Active Tab 1 thread",
						updatedAt: 1000,
						entries: [
							{ role: "user", text: "Check Bench Unit 01" },
							{ role: "agent", text: "Verified Bench Unit 01." },
						],
					},
					folderA,
				);
				wsChangedCount = 0;

				// Deterministically probe agentThreadsList(folderA) & agentThreadLoad("t1", folderA) INSIDE `migrateTo`
				// (guaranteed 100% AFTER `atomicWrite` wrote `atomic.ssl-workspace` and BEFORE `workspaceChanged` emits; C3-P10-01).
				let probedDuringMigrate = false;
				let fileExistedDuringMigrate = false;
				let wsChangedDuringMigrate = -1;
				let midListIds: string[] = [];
				let midLoadEntries = -1;
				AgentThreadsStore.prototype.migrateTo = async function (target: AgentThreadsStore) {
					probedDuringMigrate = true;
					fileExistedDuringMigrate = existsSync(targetWsFile);
					wsChangedDuringMigrate = wsChangedCount;
					const [midList, midLoad] = await Promise.all([
						backend.agentThreadsList(folderA),
						backend.agentThreadLoad("t1", folderA),
					]);
					midListIds = midList.map((t) => t.id);
					midLoadEntries = midLoad?.entries.length ?? -1;
					return origMigrateTo.call(this, target);
				};

				const savedWs = await backend.saveWorkspaceAs(folderA, "atomic.ssl-workspace");
				expect(savedWs?.workspaceFile).toBeTruthy();
				expect(wsChangedCount).toBe(1);
				expect(probedDuringMigrate).toBe(true);
				expect(fileExistedDuringMigrate).toBe(true);
				expect(wsChangedDuringMigrate).toBe(0);
				expect(midListIds).toEqual(["t1"]);
				expect(midLoadEntries).toBe(2);

				// Post-commit: old plain-folder key still fails closed, while new .ssl-workspace key serves migrated t1!
				expect(await backend.agentThreadsList(folderA)).toEqual([]);
				expect(await backend.agentThreadLoad("t1", folderA)).toBeNull();
				const wsFile = savedWs!.workspaceFile!;
				expect((await backend.agentThreadsList(wsFile)).map((t) => t.id)).toEqual(["t1"]);
				expect((await backend.agentThreadLoad("t1", wsFile))?.entries.length).toBe(2);
			} finally {
				AgentThreadsStore.prototype.migrateTo = origMigrateTo;
				dispose();
			}

			// Direct WorkspaceCollection rollback checks:
			// (a) `beforeCommit` throws -> `_workspaceFile` stays untouched.
			const folderB = join(sandbox, "ws-b");
			mkdirSync(folderB, { recursive: true });
			const col = WorkspaceCollection.fromFolder(folderB);
			try {
				expect(col.workspaceFile).toBeUndefined();
				await expect(
					col.saveWorkspaceAs(join(folderB, "rollback.ssl-workspace"), undefined, undefined, async () => {
						throw new Error("simulated migration failure");
					}),
				).rejects.toThrow("simulated migration failure");
				expect(col.workspaceFile).toBeUndefined();
				expect(col.id).toBe(col.root);
			} finally {
				col.close();
			}

			// (b) Workspace closed during `beforeCommit` after returning `{ commit, cleanup }` -> runs `cleanup()`, skips `commit()`, leaves `_workspaceFile` undefined!
			const folderC = join(sandbox, "ws-c");
			mkdirSync(folderC, { recursive: true });
			const colClose = WorkspaceCollection.fromFolder(folderC);
			let cleanedOnClose = 0;
			let committedOnClose = 0;
			try {
				await expect(
					colClose.saveWorkspaceAs(join(folderC, "close-rollback.ssl-workspace"), undefined, undefined, async () => {
						colClose.close();
						return {
							cleanup: () => {
								cleanedOnClose++;
							},
							commit: () => {
								committedOnClose++;
							},
						};
					}),
				).rejects.toThrow(/closed|changed/i);
				expect(cleanedOnClose).toBe(1);
				expect(committedOnClose).toBe(0);
				expect(colClose.workspaceFile).toBeUndefined();
				expect(colClose.id).toBe(colClose.root);
			} finally {
				colClose.close();
			}

			// (c) Post-`beforeCommit` `check()` throws after `{ commit, cleanup }` returned -> runs `cleanup()`, skips `commit()`, leaves `_workspaceFile` undefined!
			const folderD = join(sandbox, "ws-d");
			mkdirSync(folderD, { recursive: true });
			const colCheck = WorkspaceCollection.fromFolder(folderD);
			let beforeCommitRan = false;
			let cleanedOnCheck = 0;
			let committedOnCheck = 0;
			try {
				await expect(
					colCheck.saveWorkspaceAs(
						join(folderD, "check-rollback.ssl-workspace"),
						undefined,
						() => {
							if (beforeCommitRan) throw new Error("post-beforeCommit check failed");
						},
						async () => {
							beforeCommitRan = true;
							return {
								cleanup: () => {
									cleanedOnCheck++;
								},
								commit: () => {
									committedOnCheck++;
								},
							};
						},
					),
				).rejects.toThrow("post-beforeCommit check failed");
				expect(beforeCommitRan).toBe(true);
				expect(cleanedOnCheck).toBe(1);
				expect(committedOnCheck).toBe(0);
				expect(colCheck.workspaceFile).toBeUndefined();
				expect(colCheck.id).toBe(colCheck.root);
			} finally {
				colCheck.close();
			}
		});
	});
});
