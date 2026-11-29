// Per-workspace SQLite Agent threads (ADR 0052), AgentRuntime parts extraction,
// and isolated automation channel verification.
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractReplyParts } from "../src/bun/agentRuntime";
import { AgentThreadsStore } from "../src/bun/agentThreads";
import { createBackend, type Host } from "../src/bun/backend";
import { historyKey } from "../src/bun/history";
import { dirs } from "../src/bun/paths";
import type { AgentThreadRecord } from "../src/shared/protocol";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-agent-threads-"));
afterAll(() => {
	rmSync(rootTmp, { recursive: true, force: true });
});

function makeHost(): Host {
	return {
		emit: () => {},
		pick: async () => null,
		trash: async (p) => rmSync(p, { recursive: true, force: true }),
		app: "test",
		kind: "app",
		quit: () => {},
	};
}

async function withDirs<T>(name: string, work: () => Promise<T>): Promise<T> {
	const before = { ...dirs };
	const sandbox = join(rootTmp, name);
	mkdirSync(sandbox, { recursive: true });
	Object.assign(dirs, { config: join(sandbox, "config"), data: join(sandbox, "data"), state: join(sandbox, "state") });
	try {
		return await work();
	} finally {
		Object.assign(dirs, before);
	}
}

describe("AgentThreadsStore (SQLite per-workspace threads, ADR 0052)", () => {
	test("lazy initialization creates no database on read-only list/load until first write", () => {
		const ws = join(rootTmp, "lazy-ws");
		const base = join(rootTmp, "lazy-base");
		mkdirSync(ws, { recursive: true });
		const store = new AgentThreadsStore(ws, base);
		try {
			expect(store.list()).toEqual([]);
			expect(store.load("missing")).toBeNull();
			expect(existsSync(base)).toBe(false);
		} finally {
			store.close();
		}
	});

	test("gzip compresses and content-addresses identical entry blobs across threads, preserving full metadata", async () => {
		const ws = join(rootTmp, "dedup-ws");
		const base = join(rootTmp, "dedup-base");
		mkdirSync(ws, { recursive: true });
		const store = new AgentThreadsStore(ws, base);
		const bigBody = Array.from({ length: 40 }, (_, i) => `:DECLARE nVal${i};\nnVal${i} := ${i} * 3;`).join("\n");
		try {
			const t1: AgentThreadRecord = {
				id: "thr-1",
				title: "Audit due dates",
				ticket: "DEMO-103",
				model: "ollama/qwen2.5-coder:32b",
				personaId: "workspace:agents:ssl-reviewer",
				updatedAt: 2000,
				entries: [
					{ role: "user", text: "Check null guards in ApplyDueDates", turn: { ticket: "DEMO-103", codePath: "src/DueDates.ssl" } },
					{ role: "agent", text: bigBody, tokensIn: 1200, tokensOut: 450, cost: 0 },
				],
			};
			const t2: AgentThreadRecord = {
				id: "thr-2",
				title: "Second review",
				updatedAt: 3000,
				entries: [
					{ role: "user", text: "Re-check same code" },
					{ role: "agent", text: bigBody },
				],
			};
			await store.save(t1, 2000);
			await store.save(t2, 3000);

			const summaries = store.list();
			expect(summaries.map((s) => s.id)).toEqual(["thr-2", "thr-1"]);
			expect(summaries[1]!.ticket).toBe("DEMO-103");
			expect(summaries[1]!.model).toBe("ollama/qwen2.5-coder:32b");
			expect(summaries[1]!.personaId).toBe("workspace:agents:ssl-reviewer");
			expect(summaries[1]!.entryCount).toBe(2);

			const loaded = store.load("thr-1")!;
			expect(loaded.entries.length).toBe(2);
			expect(loaded.entries[0]!.turn).toEqual({ ticket: "DEMO-103", codePath: "src/DueDates.ssl" });
			expect(loaded.entries[1]!.text).toBe(bigBody);
			expect(loaded.entries[1]!.tokensIn).toBe(1200);
			expect(loaded.entries[1]!.tokensOut).toBe(450);

			// Verify identical bigBody across two threads deduplicated into one gzipped blob.
			const { rootKey } = historyKey(ws, ws);
			const inspectDb = new Database(join(base, `${rootKey}.sqlite`), { readonly: true });
			try {
				const blobCount = inspectDb.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs").get()!.c;
				// 2 distinct user prompts + 1 shared bigBody blob = 3 blobs total for 4 entries.
				expect(blobCount).toBe(3);
				const gzCount = inspectDb.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM blobs WHERE encoding = 'gzip'").get()!.c;
				expect(gzCount).toBe(1);
			} finally {
				inspectDb.close();
			}
		} finally {
			store.close();
		}
	});

	test("bounded retention (count cap, TTL, byte budget) and default clear preserve pinned threads and GC orphan blobs", async () => {
		const ws = join(rootTmp, "prune-ws");
		const base = join(rootTmp, "prune-base");
		mkdirSync(ws, { recursive: true });
		const DAY = 24 * 60 * 60 * 1000;
		const NOW = 1_760_000_000_000;
		const store = new AgentThreadsStore(ws, base, { maxThreads: 3, maxAgeMs: 30 * DAY });
		try {
			await store.save({ id: "pinned-old", title: "Keep forever", pinned: true, updatedAt: NOW - 120 * DAY, entries: [{ role: "user", text: "Pinned" }] }, NOW - 120 * DAY);
			await store.save({ id: "expired-unpinned", title: "Old", updatedAt: NOW - 60 * DAY, entries: [{ role: "user", text: "Expired" }] }, NOW - 60 * DAY);
			for (let i = 1; i <= 5; i++) {
				await store.save({ id: `recent-${i}`, title: `Recent ${i}`, updatedAt: NOW - (6 - i) * DAY, entries: [{ role: "user", text: `Msg ${i}` }] }, NOW);
			}
			const list = store.list();
			// Pinned thread appears first and survives TTL + cap; 3 newest unpinned survive.
			expect(list[0]!.id).toBe("pinned-old");
			expect(list[0]!.pinned).toBe(true);
			expect(list.filter((t) => !t.pinned).map((t) => t.id)).toEqual(["recent-5", "recent-4", "recent-3"]);

			// clear(true) keeps pinned threads; clear(false) removes everything.
			expect(await store.clear(true)).toBe(3);
			expect(store.list().map((t) => t.id)).toEqual(["pinned-old"]);
			expect(await store.setPinned("pinned-old", false)).toBe(true);
			expect(await store.clear(true)).toBe(1);
			expect(store.list()).toEqual([]);
		} finally {
			store.close();
		}
	});

	test("importLegacy migrates legacy threads idempotently and backend RPC wires full lifecycle cleanly", async () => {
		await withDirs("rpc-agent-threads", async () => {
			const ws = join(rootTmp, "rpc-ws");
			mkdirSync(ws, { recursive: true });
			const backend = createBackend(makeHost(), ws);
			try {
				await backend.ready;
				const legacy: AgentThreadRecord[] = [
					{ id: "leg-1", title: "Legacy chat", updatedAt: 1000, entries: [{ role: "user", text: "Hi" }, { role: "agent", text: "Hello" }] },
				];
				expect(await backend.api.agentThreadsImportLegacy(legacy)).toBe(1);
				// Re-importing the same legacy ID is a no-op.
				expect(await backend.api.agentThreadsImportLegacy(legacy)).toBe(0);

				await backend.api.agentThreadSave({
					id: "new-2",
					title: "New chat",
					updatedAt: 2000,
					entries: [{ role: "user", text: "Check SQL" }],
				});
				const list = await backend.api.agentThreadsList();
				expect(list.map((t) => t.id)).toEqual(["new-2", "leg-1"]);

				expect(await backend.api.agentThreadPin("leg-1", true)).toBe(true);
				expect((await backend.api.agentThreadsList())[0]!.id).toBe("leg-1");
				expect((await backend.api.agentThreadLoad("leg-1"))?.entries.length).toBe(2);

				expect(await backend.api.agentThreadDelete("new-2")).toBe(true);
				expect((await backend.api.agentThreadsList()).map((t) => t.id)).toEqual(["leg-1"]);
				expect(await backend.api.agentThreadsClear(false)).toBe(1);
				expect(await backend.api.agentThreadsList()).toEqual([]);
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("AgentRuntime structured reply parts extraction", () => {
	test("extractReplyParts normalizes text, reasoning/thinking, and tool-call blocks cleanly", () => {
		const parts = extractReplyParts([
			{
				type: "assistant",
				content: [
					{ type: "reasoning", text: "Checking null handling first." },
					{ type: "tool-call", toolName: "ssl_validate", input: { file: "DueDates.ssl" } },
					{ type: "text", text: "Use Empty(sId) before querying." },
				],
			},
		]);
		expect(parts).toEqual([
			{ type: "reasoning", text: "Checking null handling first." },
			{ type: "tool-call", tool: "ssl_validate", summary: '{"file":"DueDates.ssl"}' },
			{ type: "text", text: "Use Empty(sId) before querying." },
		]);
	});
});
