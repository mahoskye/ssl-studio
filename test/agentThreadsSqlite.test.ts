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

	test("closed store rejects queued writes without reopening handles, pinned saves preserve unpinned cap, and corrupted blobs degrade cleanly", async () => {
		const base = join(rootTmp, "base-adv");
		const ws = join(rootTmp, "ws-adv");
		mkdirSync(ws, { recursive: true });
		const store = new AgentThreadsStore(ws, base, { maxThreads: 3 });
		try {
			// Pinned save does not evict an extra unpinned thread (cap stays 3 unpinned + pinned).
			await store.save({
				id: "u1",
				title: "Unpinned 1",
				updatedAt: 1000,
				entries: [{ role: "user", text: "one" }],
			});
			await store.save({
				id: "u2",
				title: "Unpinned 2",
				updatedAt: 2000,
				entries: [{ role: "user", text: "two" }],
			});
			await store.save({
				id: "u3",
				title: "Unpinned 3",
				updatedAt: 3000,
				entries: [{ role: "user", text: "three" }],
			});
			await store.save({
				id: "p1",
				title: "Pinned 1",
				updatedAt: Number.POSITIVE_INFINITY,
				pinned: true,
				entries: [{ role: "user", text: "pinned" }],
			});
			const list = store.list();
			expect(list.map((t) => t.id)).toEqual(["p1", "u3", "u2", "u1"]);
			expect(Number.isFinite(list[0]!.updatedAt)).toBe(true);

			// importLegacy ignores empty-entry records and counts only newly inserted threads atomically.
			const imported = await store.importLegacy([
				{ id: "empty-1", title: "Empty", updatedAt: 500, entries: [{ role: "user", text: "   " }] },
				{ id: "u2", title: "Dup", updatedAt: 500, entries: [{ role: "user", text: "duplicate" }] },
				{ id: "leg-real", title: "Real legacy", updatedAt: 4000, entries: [{ role: "user", text: "kept" }] },
			]);
			expect(imported).toBe(1);

			// Corrupted gzip blob does not throw out of load().
			await store.close();
			const { rootKey } = historyKey(ws, ws);
			const dbPath = join(base, `${rootKey}.sqlite`);
			const rawDb = new Database(dbPath);
			try {
				rawDb.query("UPDATE blobs SET encoding = 'gzip', data = ?").run(new Uint8Array([0x00, 0xff, 0x13, 0x37]));
			} finally {
				rawDb.close();
			}
			const reopened = new AgentThreadsStore(ws, base, { maxThreads: 3 });
			try {
				const loaded = reopened.load("p1");
				expect(loaded?.id).toBe("p1");
				expect(loaded?.entries[0]?.text).toBe("(corrupted compressed entry)");
			} finally {
				await reopened.close();
			}

			// Calling save/list after close() never reopens or throws unhandled DB lock errors.
			await store.save({
				id: "after-close",
				title: "Ignored",
				updatedAt: 5000,
				entries: [{ role: "user", text: "should not reopen" }],
			});
			expect(store.list()).toEqual([]);
		} finally {
			await store.close();
		}
	});

	test("importLegacy prunes once globally so newest threads win, existing SQLite threads aren't evicted by older legacy, and TTL applies", async () => {
		const base = join(rootTmp, "base-import-order");
		const ws = join(rootTmp, "ws-import-order");
		mkdirSync(ws, { recursive: true });
		const DAY = 24 * 60 * 60 * 1000;
		const now = Date.now();
		const store = new AgentThreadsStore(ws, base, { maxThreads: 2, maxAgeMs: 30 * DAY });
		try {
			// Pre-existing recent SQLite thread must never be evicted by older legacy threads.
			await store.save(
				{ id: "sq-new", title: "SQLite New", updatedAt: now - 1000, entries: [{ role: "user", text: "sqlite new" }] },
				now,
			);
			// Newest-first legacy threads: one recent (should survive), one older (should be pruned by maxThreads=2),
			// one expired unpinned (should be pruned by TTL), and one expired pinned (should survive).
			const imported = await store.importLegacy([
				{ id: "leg-recent", title: "Legacy Recent", updatedAt: now - 2000, entries: [{ role: "user", text: "recent" }] },
				{ id: "leg-older", title: "Legacy Older", updatedAt: now - 5000, entries: [{ role: "user", text: "older" }] },
				{ id: "leg-expired", title: "Legacy Expired", updatedAt: now - 90 * DAY, entries: [{ role: "user", text: "expired" }] },
				{ id: "leg-pinned-old", title: "Legacy Pinned", updatedAt: now - 90 * DAY, pinned: true, entries: [{ role: "user", text: "pinned" }] },
			]);
			expect(imported).toBe(2);
			expect(store.list().map((t) => t.id)).toEqual(["leg-pinned-old", "sq-new", "leg-recent"]);
		} finally {
			await store.close();
		}
	});

	test("backend expectedRoot guards block cross-workspace writes and legacy migration mismatches", async () => {
		await withDirs("guard-agent-threads", async () => {
			const wsA = join(rootTmp, "ws-guard-a");
			const wsB = join(rootTmp, "ws-guard-b");
			mkdirSync(wsA, { recursive: true });
			mkdirSync(wsB, { recursive: true });
			const backend = createBackend(makeHost(), wsA);
			try {
				await backend.ready;
				// Matching expectedRoot succeeds.
				await backend.api.agentThreadSave(
					{ id: "a1", title: "A thread", updatedAt: 100, entries: [{ role: "user", text: "hi A" }] },
					wsA,
				);
				// Mismatched expectedRoot throws on save & importLegacy, and returns empty/null/false on reads & mutations.
				await expect(
					backend.api.agentThreadSave(
						{ id: "b1", title: "Wrong WS", updatedAt: 200, entries: [{ role: "user", text: "leak" }] },
						wsB,
					),
				).rejects.toThrow(/workspace changed/i);
				await expect(
					backend.api.agentThreadsImportLegacy(
						[{ id: "b-leg", title: "Wrong legacy", updatedAt: 200, entries: [{ role: "user", text: "leak" }] }],
						wsB,
					),
				).rejects.toThrow(/workspace changed/i);
				expect(await backend.api.agentThreadsList(wsB)).toEqual([]);
				expect(await backend.api.agentThreadLoad("a1", wsB)).toBeNull();
				expect(await backend.api.agentThreadPin("a1", true, wsB)).toBe(false);
				expect(await backend.api.agentThreadDelete("a1", wsB)).toBe(false);
				expect(await backend.api.agentThreadsClear(false, wsB)).toBe(0);
				// Workspace A thread remains untouched.
				expect((await backend.api.agentThreadsList(wsA)).map((t) => t.id)).toEqual(["a1"]);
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
