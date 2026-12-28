import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBackend, type Host } from "../src/bun/backend";
import { DebugManager } from "../src/bun/debug";
import { DebugStateStore, sanitizePersistedDebugState } from "../src/bun/debugStore";
import {
	assertSafeLocalSqlStatement,
	bindStarlimsSqlParams,
	discoverWorkspaceSqlFixtures,
	runLocalSqlDataSource,
	runLocalSqlDataSourceAsync,
	splitSqlStatements,
	stripSqlDataSourceDirectives,
} from "../src/bun/localSqlRunner";
import { dirs } from "../src/bun/paths";
import { SettingsStore } from "../src/bun/settings";
import { WorkspaceFiles } from "../src/bun/workspace";
import {
	coerceDebugParamValue,
	deriveStarlimsTargetName,
	extractSqlPlaceholders,
	formatDebugValue,
	validateDebugServerUrl,
	type DebugEvent,
} from "../src/shared/debugProtocol";
import { removeFolder } from "./removeFolder";
import { withoutTimeouts } from "./growth";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-studio-debug-test-"));
const servers: { stop: (close?: boolean) => void }[] = [];
const managers: DebugManager[] = [];

const trackServer = <T extends { stop: (close?: boolean) => void }>(srv: T): T => {
	servers.push(srv);
	return srv;
};
const trackManager = (m: DebugManager): DebugManager => {
	managers.push(m);
	return m;
};

afterEach(() => {
	while (managers.length) managers.pop()!.dispose();
	while (servers.length) servers.pop()!.stop(true);
});

afterAll(() => {
	removeFolder(rootTmp);
});

async function withTempDirs<T>(fn: (d: { config: string; data: string; state: string }) => Promise<T>): Promise<T> {
	const prev = { config: dirs.config, data: dirs.data, state: dirs.state };
	const base = mkdtempSync(join(rootTmp, "xdg-"));
	const next = { config: join(base, "config"), data: join(base, "data"), state: join(base, "state") };
	dirs.config = next.config;
	dirs.data = next.data;
	dirs.state = next.state;
	try {
		return await fn(next);
	} finally {
		dirs.config = prev.config;
		dirs.data = prev.data;
		dirs.state = prev.state;
	}
}

describe("Debug protocol helpers, URL security & SQL placeholder extraction (ADR 0055)", () => {
	test("validateDebugServerUrl enforces loopback/https rules and blocks credentials, queries, and fragments", () => {
		expect(validateDebugServerUrl("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787");
		expect(validateDebugServerUrl("http://localhost:8787/bridge/")).toBe("http://localhost:8787/bridge");
		expect(validateDebugServerUrl("https://dev-lims.example/ssl-bridge/")).toBe("https://dev-lims.example/ssl-bridge");

		expect(() => validateDebugServerUrl("")).toThrow(/empty/i);
		expect(() => validateDebugServerUrl("http://dev-lims.example/bridge")).toThrow(/https:/i);
		expect(() => validateDebugServerUrl("https://user:pass@dev-lims.example/bridge")).toThrow(/credentials/i);
		expect(() => validateDebugServerUrl("https://dev-lims.example/bridge?x=1")).toThrow(/query/i);
		expect(() => validateDebugServerUrl("https://dev-lims.example/bridge#frag")).toThrow(/fragment/i);
		expect(() => validateDebugServerUrl("file:///etc/passwd")).toThrow(/https:/i);
	});

	test("coerceDebugParamValue and formatDebugValue handle all parameter types cleanly", () => {
		expect(coerceDebugParamValue({ name: "a", type: "string", value: "S-1" })).toBe("S-1");
		expect(coerceDebugParamValue({ name: "n", type: "number", value: "42.5" })).toBe(42.5);
		expect(coerceDebugParamValue({ name: "b", type: "boolean", value: ".T." })).toBe(true);
		expect(coerceDebugParamValue({ name: "b2", type: "boolean", value: ".F." })).toBe(false);
		expect(coerceDebugParamValue({ name: "z", type: "null", value: "ignored" })).toBeNull();
		expect(coerceDebugParamValue({ name: "j", type: "json", value: '["A", 2]' })).toEqual(["A", 2]);
		expect(() => coerceDebugParamValue({ name: "bad", type: "number", value: "abc" })).toThrow(/finite number/i);
		expect(() => coerceDebugParamValue({ name: "badj", type: "json", value: "{nope" })).toThrow(/invalid JSON/i);

		expect(formatDebugValue(null)).toBe("NIL");
		expect(formatDebugValue("hello")).toBe('"hello"');
		expect(formatDebugValue({ a: 1 })).toBe('{"a":1}');
	});

	test("extractSqlPlaceholders ignores strings and SQL comments and preserves unique order", () => {
		const sql = `
			-- Ignore ?commentedParam?
			/* Also ignore ?blockParam? */
			SELECT * FROM DEMO_SAMPLES
			WHERE SAMPLE_ID = ?sSampleId?
			  AND NOTE <> '?literalParam?'
			  AND PRIORITY = ?sPriority?
			  OR ALT_ID = ?SSAMPLEID?
		`;
		expect(extractSqlPlaceholders(sql)).toEqual(["sSampleId", "sPriority"]);
	});

	test("deriveStarlimsTargetName maps workspace paths to STARLIMS Category.Name", () => {
		expect(deriveStarlimsTargetName("src/DueDates/PlanDueDate.ssl")).toBe("DueDates.PlanDueDate");
		expect(deriveStarlimsTargetName("Data Sources/DueDates/Outages.ds")).toBe("DueDates.Outages");
		expect(deriveStarlimsTargetName("Server Scripts\\Lab\\Approve.srvscr")).toBe("Lab.Approve");
	});
});

describe("Local SQL Data Source runner (ADR 0038 & ADR 0055)", () => {
	test("runs public examples/due-dates/src/DueDates/Outages.ds against workspace schema/database/*.sql fixtures", () => {
		const demoRoot = resolve(import.meta.dir, "..", "examples", "due-dates");
		const outagesPath = join(demoRoot, "src", "DueDates", "Outages.ds");
		const fixtures = discoverWorkspaceSqlFixtures(demoRoot, "schema");
		expect(fixtures.length).toBeGreaterThanOrEqual(4);
		// Seed file sorts after DDL files so foreign keys succeed cleanly.
		expect(fixtures.at(-1)).toMatch(/demo-seed\.sql$/);

		const sqlText = readFileSync(outagesPath, "utf8");
		const stripped = stripSqlDataSourceDirectives(sqlText);
		expect(stripped.nullAsBlank).toBe(true);
		expect(stripped.sql).toMatch(/^SELECT INSTRUMENT_ID/i);

		const run = runLocalSqlDataSource({
			sqlText,
			isDataSource: true,
			parameters: [],
			fixturePaths: fixtures,
			rollback: true,
		});
		expect(run.result.columns).toEqual(["INSTRUMENT_ID", "FROM_ON", "TO_ON"]);
		expect(run.result.rowCount).toBe(2);
		expect(run.result.rows).toEqual([
			["EQ-01", "2026-11-18", "2026-11-19"],
			["HPLC-02", "2026-12-01", "2026-12-03"],
		]);
		expect(run.sqlEvents).toHaveLength(1);
		expect(run.dbDiff.changed).toBe(false);
	});

	test("binds ?param? safely as SQLite parameters, respects :NULLASBLANK, and computes DB diffs", () => {
		const ws = mkdtempSync(join(rootTmp, "local-sql-"));
		const ddl = join(ws, "01_schema.sql");
		const seed = join(ws, "02_seed.sql");
		writeFileSync(ddl, "CREATE TABLE ITEMS (ID TEXT PRIMARY KEY, NOTE TEXT, QTY INT);");
		writeFileSync(seed, "INSERT INTO ITEMS VALUES ('I-1', NULL, 5); INSERT INTO ITEMS VALUES ('I-2', 'ok', 10);");

		// Injection attempt via ?id? must stay bound as a literal string, returning 0 rows instead of leaking all rows.
		const injectionRun = runLocalSqlDataSource({
			sqlText: ":NULLASBLANK := true;\nSELECT ID, NOTE, QTY FROM ITEMS WHERE ID = ?id?;",
			isDataSource: true,
			parameters: [{ name: "id", type: "string", value: "' OR '1'='1" }],
			fixturePaths: [ddl, seed],
		});
		expect(injectionRun.result.rowCount).toBe(0);

		// NULLASBLANK converts NULL -> "" while preserving nullCells metadata.
		const nullRun = runLocalSqlDataSource({
			sqlText: ":NULLASBLANK := true;\nSELECT ID, NOTE, QTY FROM ITEMS WHERE ID = ?id?;",
			isDataSource: true,
			parameters: [{ name: "id", type: "string", value: "I-1" }],
			fixturePaths: [ddl, seed],
		});
		expect(nullRun.result.rows).toEqual([["I-1", "", 5]]);
		expect(nullRun.result.nullCells).toEqual([[false, true, false]]);

		// DML statements produce accurate table-level DB diff even with rollback enabled.
		const dmlRun = runLocalSqlDataSource({
			sqlText: "INSERT INTO ITEMS VALUES (?id?, 'added', ?qty?);\nSELECT ID, NOTE, QTY FROM ITEMS ORDER BY ID;",
			isDataSource: false,
			parameters: [
				{ name: "id", type: "string", value: "I-3" },
				{ name: "qty", type: "number", value: "99" },
			],
			fixturePaths: [ddl, seed],
			rollback: true,
		});
		expect(dmlRun.result.rowCount).toBe(3);
		expect(dmlRun.dbDiff.changed).toBe(true);
		expect(dmlRun.dbDiff.tables).toHaveLength(1);
		expect(dmlRun.dbDiff.tables[0]!.table).toBe("ITEMS");
		expect(dmlRun.dbDiff.tables[0]!.inserted).toEqual([["I-3", "added", 99]]);
		expect(dmlRun.dbDiff.tables[0]!.beforeCount).toBe(2);
		expect(dmlRun.dbDiff.tables[0]!.afterCount).toBe(3);
		expect(dmlRun.dbDiff.partly).toBeUndefined();

		// Of a large table only the first rows are compared, and it is said of which: a row further down was changed here.
		const many = "WITH RECURSIVE N(I) AS (SELECT 10 UNION ALL SELECT I + 1 FROM N WHERE I < 5009) INSERT INTO ITEMS SELECT 'I-' || I, 'dry', I FROM N;";
		const far = (rows: string) => runLocalSqlDataSource({ sqlText: "UPDATE ITEMS SET NOTE = 'wet' WHERE ID = 'I-5009';", isDataSource: false, parameters: [], fixturePaths: [ddl, seed, (writeFileSync(join(ws, "03_many.sql"), rows), join(ws, "03_many.sql"))] });
		expect(far(many).dbDiff).toEqual({ changed: false, tables: [], partly: { tables: ["ITEMS"], rows: 5000 } });
		expect(far(many.replace("5009", "5007")).dbDiff).toEqual({ changed: false, tables: [] });

		const split = splitSqlStatements("SELECT ';'; -- comment;\nSELECT 2;");
		expect(split).toHaveLength(2);
		expect(split[0]).toBe("SELECT ';'");
		expect(split[1]).toContain("SELECT 2");
		const bound = bindStarlimsSqlParams("SELECT ?a?, '?b?'", new Map([["a", 7]]));
		expect(bound.sql).toBe("SELECT ?, '?b?'");
		expect(bound.values).toEqual([7]);
	});
});

describe("DebugStateStore SQLite persistence & User-only debug settings security", () => {
	test("DebugStateStore is lazy on read, persists sanitized state, and honors expectedRoot", async () => {
		await withTempDirs(async ({ data }) => {
			const wsA = join(rootTmp, "store-ws-a");
			const wsB = join(rootTmp, "store-ws-b");
			mkdirSync(wsA, { recursive: true });
			mkdirSync(wsB, { recursive: true });

			const store = new DebugStateStore(wsA);
			try {
				// Lazy init: load() must not create an empty database directory or file.
				const initial = await store.load(wsA);
				expect(initial.breakpoints).toEqual([]);
				expect(existsSync(join(data, "debug"))).toBe(false);

				// Stale expectedRoot is ignored on save.
				await store.save(
					{ breakpoints: [{ id: "bp1", path: join(wsA, "a.ssl"), line: 10, enabled: true }], watches: ["x"], recentParams: {}, selectedFixtures: [] },
					wsB,
				);
				expect(existsSync(join(data, "debug"))).toBe(false);

				// Matching root saves and reloads cleanly.
				await store.save(
					{
						breakpoints: [{ id: "bp1", path: join(wsA, "a.ssl"), line: 10, enabled: true, condition: "n > 0" }],
						watches: ["n", "sSampleId", "n"],
						recentParams: { "a.ssl::Main": [{ name: "sSampleId", type: "string", value: "S-1" }] },
						selectedFixtures: [join(wsA, "schema/database/seed.sql")],
					},
					wsA,
				);
				const loaded = await store.load(wsA);
				expect(loaded.breakpoints).toHaveLength(1);
				expect(loaded.breakpoints[0]!.condition).toBe("n > 0");
				expect(loaded.watches).toEqual(["n", "sSampleId"]);
				expect(loaded.recentParams["a.ssl::Main"]).toEqual([{ name: "sSampleId", type: "string", value: "S-1" }]);
			} finally {
				store.close();
			}
		});
	});

	test("Workspace settings cannot override User-only debug URL or adapter command", async () => {
		await withTempDirs(async ({ config }) => {
			const ws = join(rootTmp, "debug-sec-ws");
			mkdirSync(join(ws, ".ssl-studio"), { recursive: true });
			mkdirSync(config, { recursive: true });
			writeFileSync(
				join(ws, ".ssl-studio", "settings.json"),
				JSON.stringify({
					debugServerUrl: "https://evil.example/bridge",
					debugAdapterCommand: "/tmp/evil-dap",
					debugAdapterArgs: ["--pwn"],
					debugServerAuthMode: "bearer",
					debugDefaultBackend: "dap-stdio",
					fontSize: 15,
				}),
			);
			const store = new SettingsStore(() => ws);
			const loaded = await store.load();
			expect(loaded.effective.fontSize).toBe(15);
			expect(loaded.effective.debugServerUrl).toBeUndefined();
			expect(loaded.effective.debugAdapterCommand).toBeUndefined();
			expect(loaded.effective.debugAdapterArgs).toBeUndefined();
			expect(loaded.effective.debugServerAuthMode).toBeUndefined();
			expect(loaded.effective.debugDefaultBackend).toBeUndefined();
		});
	});
});

describe("DebugManager: STARLIMS Dev bridge (primary) & DAP stdio adapter (backup)", () => {
	test("starlims-http blocks production=true, enforces auth headers, runs DS, and supports Trace Replay stepping", async () => {
		const wsDir = join(rootTmp, "bridge-ws");
		mkdirSync(join(wsDir, "src", "DueDates"), { recursive: true });
		const scriptFile = join(wsDir, "src", "DueDates", "PlanDueDate.ssl");
		const dsFile = join(wsDir, "src", "DueDates", "Outages.ds");
		writeFileSync(scriptFile, ":PROCEDURE Compute;\n:RETURN 1;\n:ENDPROC;\n");
		writeFileSync(dsFile, "SELECT 1 AS OK;");
		const wsFiles = new WorkspaceFiles(wsDir);

		let isProd = false;
		let lastAuth = "";
		let lastRoute = "";
		const srv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(req) {
					const url = new URL(req.url);
					lastAuth = req.headers.get("authorization") ?? "";
					lastRoute = url.pathname;
					if (url.pathname === "/health") {
						return Response.json({
							ok: true,
							bridgeVersion: "1.0",
							environment: isProd ? "PROD" : "DEV",
							production: isProd,
							capabilities: { runScript: true, runDataSource: true, traceReplay: true, rollback: true },
						});
					}
					if (url.pathname === "/run-datasource") {
						return Response.json({
							ok: true,
							elapsedMs: 12,
							dataSourceResult: { columns: ["OK"], rows: [[1]], rowCount: 1 },
							sqlEvents: [{ sql: "SELECT 1 AS OK", elapsedMs: 3, rowCount: 1 }],
						});
					}
					if (url.pathname === "/trace-script") {
						return Response.json({
							ok: true,
							elapsedMs: 18,
							returnValue: "2026-11-20",
							output: [{ category: "stdout", text: "Computed due date\n" }],
							traceFrames: [
								{ step: 1, script: "DueDates.PlanDueDate", path: scriptFile, procedure: "Compute", line: 1, locals: { sSampleId: "S-1", nDays: 2 } },
								{ step: 2, script: "DueDates.PlanDueDate", path: scriptFile, procedure: "Compute", line: 2, locals: { sSampleId: "S-1", nDays: 3, aRows: ["A", "B"] } },
							],
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "bearer" });

			// Missing bearer secret fails cleanly.
			const noAuth = await mgr.health("starlims-http");
			expect(noAuth.ok).toBe(false);
			expect(noAuth.message).toMatch(/requires a runtime token/i);

			// Production bridge is hard-refused.
			isProd = true;
			const prodHealth = await mgr.health("starlims-http", "dev-tok");
			expect(prodHealth.ok).toBe(false);
			expect(prodHealth.production).toBe(true);
			await expect(
				mgr.launch({ backend: "starlims-http", targetKind: "datasource", path: dsFile, parameters: [], authSecret: "dev-tok" }),
			).rejects.toThrow(/production/i);

			// Dev Data Source run succeeds and passes Bearer token.
			isProd = false;
			const dsState = await mgr.launch({ backend: "starlims-http", targetKind: "datasource", path: dsFile, parameters: [], authSecret: "dev-tok" });
			expect(dsState.phase).toBe("stopped");
			expect(lastRoute).toBe("/run-datasource");
			expect(lastAuth).toBe("Bearer dev-tok");
			expect(events.some((e) => e.type === "result" && e.result.rows[0]?.[0] === 1)).toBe(true);

			// Trace Replay: set breakpoint at line 2 -> enters replaying directly on line 2, stepBack -> line 1, inspect scopes/vars/eval!
			await mgr.setBreakpoints(scriptFile, [{ id: "bp_2", path: scriptFile, line: 2, enabled: true }]);
			const trState = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				procedure: "Compute",
				parameters: [],
				traceMode: true,
				authSecret: "dev-tok",
			});
			expect(trState.phase).toBe("replaying");
			expect(trState.replayIndex).toBe(1);
			expect(trState.frames[0]!.line).toBe(2);

			const scopes = await mgr.scopes(trState.frames[0]!.id);
			expect(scopes.map((s) => s.name)).toContain("Locals");
			const locals = await mgr.variables(scopes[0]!.variablesReference);
			expect(locals.find((v) => v.name === "nDays")?.value).toBe("3");
			const arrVar = locals.find((v) => v.name === "aRows")!;
			expect(arrVar.variablesReference).toBeGreaterThan(0);
			const arrItems = await mgr.variables(arrVar.variablesReference);
			expect(arrItems.map((v) => v.name)).toEqual(["[1]", "[2]"]);
			expect((await mgr.evaluate("aRows[2]")).result).toBe('"B"');

			await mgr.stepBack();
			expect(mgr.currentState().replayIndex).toBe(0);
			expect((await mgr.evaluate("ndays")).result).toBe("2");
		} finally {
			wsFiles.close();
		}
	});

	test("dap-stdio executes full interactive breakpoint -> stack -> scopes -> variables -> eval -> step -> continue lifecycle", async () => {
		const wsDir = join(rootTmp, "dap-ws");
		mkdirSync(join(wsDir, "src"), { recursive: true });
		const scriptFile = join(wsDir, "src", "Demo.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:PARAMETERS sSampleId;\n:RETURN sSampleId;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(wsDir);

		try {
			const events: DebugEvent[] = [];
			let pausedResolve: (() => void) | null = null;
			let stoppedResolve: (() => void) | null = null;
			const waitPaused = () =>
				new Promise<void>((r) => {
					pausedResolve = r;
				});
			const waitStopped = () =>
				new Promise<void>((r) => {
					stoppedResolve = r;
				});

			const mgr = trackManager(
				new DebugManager(
					(ev) => {
						events.push(ev);
						if (ev.type === "state" && ev.state.phase === "paused") {
							pausedResolve?.();
							pausedResolve = null;
						}
						if (ev.type === "state" && ev.state.phase === "stopped") {
							stoppedResolve?.();
							stoppedResolve = null;
						}
					},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [fakeAdapter] });

			const health = await mgr.health("dap-stdio");
			expect(health.ok).toBe(true);

			await mgr.setBreakpoints(scriptFile, [{ id: "bp8", path: scriptFile, line: 8, enabled: true }]);
			const p1 = waitPaused();
			await mgr.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				procedure: "Main",
				parameters: [{ name: "sSampleId", type: "string", value: "S-999" }],
			});
			await p1;

			const st1 = mgr.currentState();
			expect(st1.phase).toBe("paused");
			expect(st1.frames[0]!.line).toBe(8);
			expect(st1.frames[0]!.path).toBe(scriptFile);

			const scopes = await mgr.scopes(st1.frames[0]!.id);
			expect(scopes).toHaveLength(1);
			const vars = await mgr.variables(scopes[0]!.variablesReference);
			expect(vars.find((v) => v.name === "sSampleId")?.value).toBe('"S-999"');
			expect((await mgr.evaluate("nDays", st1.frames[0]!.id, "watch")).result).toBe("3");

			// Step Over advances from line 8 -> line 12.
			const p2 = waitPaused();
			await mgr.stepOver();
			await p2;
			expect(mgr.currentState().frames[0]!.line).toBe(12);

			// Continue runs to completion and emits SSL custom SQL/Result/DB-diff events.
			const pDone = waitStopped();
			await mgr.continue();
			await pDone;
			expect(mgr.currentState().phase).toBe("stopped");
			expect(events.some((e) => e.type === "sql")).toBe(true);
			expect(events.some((e) => e.type === "result" && e.result.rows[0]?.[0] === "S-999")).toBe(true);
			expect(events.some((e) => e.type === "dbDiff")).toBe(true);
		} finally {
			wsFiles.close();
		}
	});

	test("createBackend wires debug RPCs cleanly and enforces workspace path boundaries", async () => {
		await withTempDirs(async () => {
			const demoRoot = resolve(import.meta.dir, "..", "examples", "due-dates");
			const emitted: { event: string; payload: unknown }[] = [];
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: (event, payload) => emitted.push({ event, payload }),
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const backend = createBackend(host, demoRoot);
			await backend.ready;
			try {
				const h = await backend.api.debugHealth("local-sql");
				expect(h.ok).toBe(true);

				// Path outside workspace must be rejected!
				await expect(
					backend.api.debugLaunch({
						backend: "local-sql",
						targetKind: "sql",
						path: "/etc/passwd",
						parameters: [],
					}),
				).rejects.toThrow(/outside/i);

				const state = await backend.api.debugLaunch({
					backend: "local-sql",
					targetKind: "datasource",
					path: join(demoRoot, "src", "DueDates", "Outages.ds"),
					parameters: [],
				});
				expect(state.phase).toBe("stopped");
				expect(emitted.some((e) => e.event === "debug" && (e.payload as any)?.type === "result")).toBe(true);
			} finally {
				backend.dispose();
			}
		});
	});
});

describe("Adversarial security, concurrency & edge-case regressions (ADR 0055)", () => {
	test("validateDebugServerUrl, extractSqlPlaceholders & deriveStarlimsTargetName reject tricky inputs", () => {
		expect(() => validateDebugServerUrl("https://dev-lims.internal/bridge?")).toThrow(/query/i);
		expect(() => validateDebugServerUrl("https://dev-lims.internal/bridge#")).toThrow(/fragment/i);
		expect(() => validateDebugServerUrl("https://:@dev-lims.internal/bridge")).toThrow(/credential/i);
		expect(() => validateDebugServerUrl("https://dev-lims.internal/bridge\r\nX-Evil: 1")).toThrow(/control/i);

		expect(extractSqlPlaceholders("SELECT [?notA?], `?notB?`, ??notC?, ?realParam? FROM T")).toEqual(["realParam"]);
		expect(deriveStarlimsTargetName("./src/DueDates/PlanDueDate.ssl")).toBe("DueDates.PlanDueDate");
		expect(deriveStarlimsTargetName("src/DueDates/Outages.ds.sql")).toBe("DueDates.Outages");
	});

	test("localSqlRunner blocks ATTACH/VACUUM/unsafe PRAGMA, symlink fixtures, and handles CTE/TRIGGER/JSON/rollback edge cases", async () => {
		const ws = join(rootTmp, "adv-sql-ws");
		const dbDir = join(ws, "schema", "database");
		mkdirSync(dbDir, { recursive: true });
		// Deliberately name seed alphabetically BEFORE ddl under `schema/database/` so basename sorting is tested!
		const seedPath = join(dbDir, "01_data_seed.sql");
		const ddlPath = join(dbDir, "02_schema.sql");
		writeFileSync(
			ddlPath,
			`CREATE TABLE T (ID INT PRIMARY KEY, LABEL TEXT, META TEXT);
CREATE TABLE AUDIT (MSG TEXT);
CREATE TRIGGER TRG_T AFTER INSERT ON T BEGIN INSERT INTO AUDIT VALUES (NEW.LABEL); END;`,
		);
		writeFileSync(seedPath, "INSERT INTO T VALUES (1, 'seed', '{}');");

		// Symlink pointing outside workspace must be ignored by discoverWorkspaceSqlFixtures!
		const outsideSecret = join(rootTmp, "outside-secret.sql");
		writeFileSync(outsideSecret, "SECRET_TOKEN_12345");
		const symlinkFile = join(dbDir, "03_escape.sql");
		try {
			symlinkSync(outsideSecret, symlinkFile);
		} catch {
			// Skip symlink assertion on restricted Windows environments without symlink permission.
		}
		const discovered = discoverWorkspaceSqlFixtures(ws);
		expect(discovered).not.toContain(symlinkFile);
		expect(discovered[0]).toBe(ddlPath);
		expect(discovered[1]).toBe(seedPath);

		// Sandbox blocks ATTACH DATABASE, VACUUM INTO, and mutating PRAGMA.
		expect(() =>
			runLocalSqlDataSource({
				sqlText: `ATTACH DATABASE '${join(rootTmp, "pwn.db")}' AS pwn; SELECT 1;`,
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/blocked/i);
		expect(() =>
			runLocalSqlDataSource({
				sqlText: `VACUUM INTO '${join(rootTmp, "pwn2.db")}';`,
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/blocked/i);
		expect(() =>
			runLocalSqlDataSource({
				sqlText: "PRAGMA writable_schema = ON;",
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/blocked/i);

		// Writable CTE + 'RETURNING' literal + JSON array/object param + `:PARAMETERS` + inline `/* comment */ SELECT` + user BEGIN/COMMIT!
		const edgeRun = runLocalSqlDataSource({
			sqlText: `:PARAMETERS jMeta;\n:NULLASBLANK := true; -- inline comment\n/* lead */ WITH cte(id, lbl) AS (SELECT 2, 'RETURNING soon') INSERT INTO T VALUES (2, 'RETURNING soon', ?jMeta?);\nSELECT ID, LABEL, META FROM T ORDER BY ID;`,
			isDataSource: true,
			parameters: [{ name: "jMeta", type: "json", value: '["A", 2]' }],
			fixturePaths: discovered,
			rollback: true,
		});
		expect(edgeRun.result.rows).toEqual([
			[1, "seed", "{}"],
			[2, "RETURNING soon", '["A",2]'],
		]);
		// Trigger fired cleanly and populated AUDIT table too!
		expect(edgeRun.dbDiff.tables.some((t) => t.table === "AUDIT" && t.afterCount === 2)).toBe(true);

		// User-managed BEGIN/COMMIT succeeds with rollback: true without crashing SQLite.
		const txnRun = runLocalSqlDataSource({
			sqlText: "BEGIN TRANSACTION; INSERT INTO T VALUES (9, 'txn', '{}'); COMMIT; SELECT COUNT(*) AS C FROM T;",
			isDataSource: false,
			parameters: [],
			fixturePaths: discovered,
			rollback: true,
		});
		expect(txnRun.result.rows).toEqual([[2]]);

		// Subprocess runner kills non-yielding infinite recursive CTE cleanly on timeout without hanging.
		await expect(
			runLocalSqlDataSourceAsync(
				{
					sqlText: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT COUNT(*) FROM r",
					isDataSource: false,
					parameters: [],
					fixturePaths: [],
				},
				600,
			),
		).rejects.toThrow(/timed out/i);
	});

	test("starlims-http /health fails closed on missing/truthy production, redacts auth secrets, and resolves relative trace paths", async () => {
		const ws = join(rootTmp, "adv-http-ws");
		mkdirSync(join(ws, "src", "DueDates"), { recursive: true });
		const scriptFile = join(ws, "src", "DueDates", "Plan.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:DECLARE n := 1;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(ws);

		let healthMode: "empty" | "missingProd" | "pascalProd" | "envProd" | "ok" | "echo401" = "empty";
		const server = trackServer(
			Bun.serve({
				port: 0,
				hostname: "127.0.0.1",
				async fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") {
						if (healthMode === "empty") return new Response("", { status: 200 });
						if (healthMode === "missingProd") return Response.json({ ok: true, environment: "DEV" });
						if (healthMode === "pascalProd") return Response.json({ ok: true, Production: true, environment: "DEV" });
						if (healthMode === "envProd") return Response.json({ ok: true, production: false, environment: "PRODUCTION" });
						if (healthMode === "echo401") return new Response(`Bad header: ${req.headers.get("authorization")}`, { status: 401 });
						return Response.json({ ok: true, production: false, environment: "DEV" });
					}
					if (url.pathname === "/trace-script") {
						return Response.json({
							ok: true,
							traceFrames: [
								// Workspace-relative path + breakpoint on frame 0 + multi-dim array!
								{ step: 1, script: "DueDates.Plan", path: "src/DueDates/Plan.ssl", line: 2, locals: { aGrid: [["x", "y"]] } },
							],
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const mgr = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${server.port}`, serverAuthMode: "bearer" });

			for (const mode of ["empty", "missingProd", "pascalProd", "envProd"] as const) {
				healthMode = mode;
				const h = await mgr.health("starlims-http", "valid-tok-123");
				expect(h.ok, `mode=${mode} must fail closed`).toBe(false);
			}

			// Invalid bearer characters and echoed 401 secrets must NEVER appear in returned messages.
			const badTok = "superSecret\r\nEvil: 1";
			const hBad = await mgr.health("starlims-http", badTok);
			expect(hBad.ok).toBe(false);
			expect(hBad.message).not.toContain("superSecret");

			healthMode = "echo401";
			const h401 = await mgr.health("starlims-http", "MySecretToken999");
			expect(h401.ok).toBe(false);
			expect(h401.message).not.toContain("MySecretToken999");
			expect(h401.message).toContain("[REDACTED]");

			// Relative trace frame path resolves cleanly, hits frame 0 breakpoint, and supports 2D SSL array indexing.
			healthMode = "ok";
			await mgr.setBreakpoints(scriptFile, [{ id: "bp2", path: scriptFile, line: 2, enabled: true }]);
			const st = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				procedure: "Main",
				parameters: [],
				traceMode: true,
				authSecret: "valid-tok-123",
			});
			expect(st.phase).toBe("replaying");
			expect(st.stoppedReason).toBe("breakpoint");
			expect(st.frames[0]!.path).toBe(scriptFile);
			expect((await mgr.evaluate("aGrid[1, 2]", 1, "watch")).result).toBe('"y"');
		} finally {
			wsFiles.close();
		}
	});

	test("DebugStateStore recovers from corrupt SQLite files and preserves selectedFixtures null vs empty array", async () => {
		await withTempDirs(async ({ data }) => {
			const ws = join(rootTmp, "corrupt-store-ws");
			mkdirSync(ws, { recursive: true });
			const store = new DebugStateStore(ws);
			try {
				await store.save({ breakpoints: [], watches: ["a"], recentParams: {}, selectedFixtures: [] }, ws);
				const emptySel = await store.load(ws);
				expect(emptySel.selectedFixtures).toEqual([]);

				await store.save({ breakpoints: [], watches: ["a"], recentParams: {}, selectedFixtures: null }, ws);
				const autoSel = await store.load(ws);
				expect(autoSel.selectedFixtures).toBeNull();
				store.close();

				// Corrupt the SQLite file on disk; next store load must quarantine & recover cleanly!
				const debugDir = join(data, "debug");
				const dbFile = (await import("node:fs")).readdirSync(debugDir).find((f) => f.endsWith(".sqlite"))!;
				writeFileSync(join(debugDir, dbFile), "NOT A VALID SQLITE DATABASE HEADER");

				const store2 = new DebugStateStore(ws);
				try {
					const recovered = await store2.load(ws);
					expect(recovered.breakpoints).toEqual([]);
					await store2.save({ breakpoints: [], watches: ["recovered"], recentParams: {}, selectedFixtures: null }, ws);
					expect((await store2.load(ws)).watches).toEqual(["recovered"]);
				} finally {
					store2.close();
				}
			} finally {
				store.close();
			}
		});
	});

	test("DAP stop() completes rapidly without stalling 1.2s and explicit fixtures: [] runs zero fixtures", async () => {
		const ws = join(rootTmp, "adv-dap-ws");
		const dbDir = join(ws, "schema", "database");
		mkdirSync(dbDir, { recursive: true });
		writeFileSync(join(dbDir, "01_tbl.sql"), "CREATE TABLE ONLY_IF_LOADED(X INT);");
		const sqlFile = join(ws, "check.sql");
		writeFileSync(sqlFile, "SELECT name FROM sqlite_master WHERE type='table' AND name='ONLY_IF_LOADED';");
		const scriptFile = join(ws, "main.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(ws);

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(e) => events.push(e),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			// Explicit fixtures: [] must NOT auto-discover schema/database/*.sql!
			await mgr.launch({
				backend: "local-sql",
				targetKind: "sql",
				path: sqlFile,
				parameters: [],
				fixtures: [],
			});
			const resEv = events.find((e) => e.type === "result");
			expect(resEv && resEv.type === "result" ? resEv.result.rowCount : -1).toBe(0);

			// DAP stop() completes after a pause as soon as the adapter has gone.
			const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [fakeAdapter] });
			await mgr.setBreakpoints(scriptFile, [{ id: "bp8", path: scriptFile, line: 8, enabled: true }]);
			await mgr.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
			});
			// By the adapter's own answer: the app's time-out for it (1.2 s) never comes here.
			await withoutTimeouts(500, () => mgr.stop());
			expect(mgr.currentState().phase).toBe("idle");
		} finally {
			wsFiles.close();
		}
	});

	test("Round 2 localSqlRunner regressions: TEMP TABLE, duplicate columns, CREATE TABLE trigger col, single-line directives, PRAGMA/EXPLAIN sandbox, GENERATED columns", () => {
		// 1. Control chars rejected in validateDebugServerUrl
		expect(() => validateDebugServerUrl("https://dev-lims.internal/bridge\x01")).toThrow(/control/i);
		expect(() => validateDebugServerUrl("https://dev-lims.internal/bridge\x7f")).toThrow(/control/i);

		// 2. Single-line :NULLASBLANK := true; SELECT NULL; AND :PARAMETERS sSep := ';';
		const oneLine = runLocalSqlDataSource({
			sqlText: ":NULLASBLANK := true; SELECT NULL AS A;",
			isDataSource: true,
			parameters: [],
			fixturePaths: [],
		});
		expect(oneLine.result.nullAsBlank).toBe(true);
		expect(oneLine.result.rows).toEqual([[""]]);
		expect(oneLine.result.nullCells).toEqual([[true]]);

		const semiParam = runLocalSqlDataSource({
			sqlText: ":PARAMETERS sSep := ';';\nSELECT 42 AS ANSWER;",
			isDataSource: true,
			parameters: [],
			fixturePaths: [],
		});
		expect(semiParam.result.rows).toEqual([[42]]);

		// 3. CREATE TABLE with column names named `trigger` and `begin` splits properly into 2 statements!
		const trigColRun = runLocalSqlDataSource({
			sqlText: "CREATE TABLE JOBS (ID INT, TRIGGER TEXT, BEGIN TEXT); SELECT 1 AS OK;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [],
		});
		expect(trigColRun.result.rows).toEqual([[1]]);

		// 4. CREATE TEMP TABLE is allowed (in-memory temp DB with empty file)
		const tempRun = runLocalSqlDataSource({
			sqlText: "CREATE TEMP TABLE SCRATCH (K INT, V TEXT); INSERT INTO SCRATCH VALUES (1, 'ok'); SELECT K, V FROM SCRATCH;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [],
		});
		expect(tempRun.result.rows).toEqual([[1, "ok"]]);

		// 5. Duplicate column names across JOIN preserve all columns and values!
		const dupColRun = runLocalSqlDataSource({
			sqlText: `
				CREATE TABLE T1 (ID INT, LABEL TEXT);
				CREATE TABLE T2 (ID INT, NOTE TEXT);
				INSERT INTO T1 VALUES (10, 'left');
				INSERT INTO T2 VALUES (20, 'right');
				SELECT T1.ID, T2.ID, T1.LABEL FROM T1 JOIN T2 ON 1 = 1;
			`,
			isDataSource: false,
			parameters: [],
			fixturePaths: [],
		});
		expect(dupColRun.result.columns).toHaveLength(3);
		expect(dupColRun.result.rows).toEqual([[10, 20, "left"]]);
		expect(dupColRun.warnings.some((w) => /duplicate column/i.test(w))).toBe(true);

		// 6. PRAGMA function-call syntax, comment-obfuscated PRAGMA assignment, and EXPLAIN ATTACH are all blocked!
		for (const badSql of [
			"PRAGMA encoding('UTF-16');",
			"PRAGMA encoding /* sneaky */ = 'UTF-16';",
			"PRAGMA temp_store(2);",
			`EXPLAIN ATTACH DATABASE '${join(rootTmp, "pwn3.db")}' AS pwn;`,
			`EXPLAIN QUERY PLAN VACUUM INTO '${join(rootTmp, "pwn4.db")}';`,
		]) {
			expect(
				() => runLocalSqlDataSource({ sqlText: badSql, isDataSource: false, parameters: [], fixturePaths: [] }),
				`must block: ${badSql}`,
			).toThrow(/blocked/i);
		}

		// 7. GENERATED ALWAYS columns stay aligned in snapshotDatabase / dbDiff!
		const wsGen = mkdtempSync(join(rootTmp, "gen-col-"));
		const genDdl = join(wsGen, "01_gen.sql");
		writeFileSync(genDdl, "CREATE TABLE CALC (A INT, B INT, TOTAL INT GENERATED ALWAYS AS (A + B) VIRTUAL);");
		const genRun = runLocalSqlDataSource({
			sqlText: "INSERT INTO CALC (A, B) VALUES (3, 4); SELECT * FROM CALC;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [genDdl],
		});
		expect(genRun.result.columns).toEqual(["A", "B", "TOTAL"]);
		expect(genRun.result.rows).toEqual([[3, 4, 7]]);
		expect(genRun.dbDiff.tables[0]!.columns).toEqual(["A", "B", "TOTAL"]);
		expect(genRun.dbDiff.tables[0]!.inserted).toEqual([[3, 4, 7]]);
	});

	test("Round 2 DebugManager regressions: PROD env regex, secret redaction, NaN replayJump, concurrent DAP relaunch & stop()", async () => {
		const ws = join(rootTmp, "adv-r2-ws");
		mkdirSync(ws, { recursive: true });
		const scriptFile = join(ws, "main.ssl");
		const sqlFile = join(ws, "q.sql");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:DECLARE n := 1;\n:ENDPROC;\n");
		writeFileSync(sqlFile, "SELECT 7 AS N;");
		const wsFiles = new WorkspaceFiles(ws);

		let envName = "DEV";
		let echoAuth = false;
		const srv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") {
						if (echoAuth) return new Response(`Failed auth header: ${req.headers.get("authorization")}`, { status: 401 });
						return Response.json({ ok: true, production: false, environment: envName });
					}
					if (url.pathname === "/trace-script") {
						return Response.json({
							ok: true,
							traceFrames: [
								{ step: 1, script: "Main", path: scriptFile, line: 1, locals: { a: 1 } },
								{ step: 2, script: "Main", path: scriptFile, line: 2, locals: { a: 2 } },
							],
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const mgr = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "basic" });

			// Underscore/compound production environment names MUST be blocked!
			for (const badEnv of ["STARLIMS_PROD", "LIMS_PRODUCTION", "PROD_US", "PROD1", "EU-PROD"]) {
				envName = badEnv;
				const h = await mgr.health("starlims-http", "user:pass");
				expect(h.ok, `${badEnv} must be blocked`).toBe(false);
				expect(h.production).toBe(true);
			}
			// NON_PROD / DEV remain allowed!
			for (const okEnv of ["NON_PROD", "NON-PROD", "DEV", "QA_STAGING"]) {
				envName = okEnv;
				const h = await mgr.health("starlims-http", "user:pass");
				expect(h.ok, `${okEnv} should be allowed`).toBe(true);
			}

			// Structured Basic auth redaction redacts short creds ("a:b") without mangling normal words!
			echoAuth = true;
			const hShort = await mgr.health("starlims-http", "a:b");
			expect(hShort.ok).toBe(false);
			expect(hShort.message).not.toContain("YTpi");
			expect(hShort.message).toContain("[REDACTED]");
			expect(hShort.message).toContain("Failed auth header");

			// Trace Replay replayJump handles NaN / fractional indices cleanly without crashing.
			echoAuth = false;
			envName = "DEV";
			await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: true,
				authSecret: "user:pass",
			});
			await mgr.replayJump(Number.NaN);
			expect(mgr.currentState().replayIndex).toBe(0);
			await mgr.replayJump(1.9);
			expect(mgr.currentState().replayIndex).toBe(1);

			// Concurrent DAP relaunch + concurrent stop()/launch() must NOT reject the newer launch or clobber state!
			const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [fakeAdapter] });
			await mgr.setBreakpoints(scriptFile, [{ id: "bp8", path: scriptFile, line: 8, enabled: true }]);
			const first = mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [] }).catch(() => null);
			const second = mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [] });
			const [_, secondState] = await Promise.all([first, second]);
			expect(["launching", "running", "paused", "stopped"]).toContain(secondState.phase);

			// Overlapping stop() + local-sql launch() must leave the new launch intact (not wiped to idle).
			const stopping = mgr.stop();
			const sqlState = await mgr.launch({ backend: "local-sql", targetKind: "sql", path: sqlFile, parameters: [], fixtures: [] });
			await stopping;
			expect(sqlState.phase).toBe("stopped");
			expect(mgr.currentState().phase).toBe("stopped");

			// DebugStateStore rejects non-absolute and root-equal breakpoint paths.
			await withTempDirs(async () => {
				const st = new DebugStateStore(ws);
				try {
					await st.save(
						{
							breakpoints: [
								{ id: "rel", path: "relative/file.ssl", line: 3, enabled: true },
								{ id: "root", path: ws, line: 1, enabled: true },
								{ id: "ok", path: scriptFile, line: 2, enabled: true },
							],
							watches: [],
							recentParams: {},
							selectedFixtures: ["relative.sql", ws],
						},
						ws,
					);
					const loaded = await st.load(ws);
					expect(loaded.breakpoints.map((b) => b.id)).toEqual(["ok"]);
					expect(loaded.selectedFixtures).toEqual([]);
				} finally {
					st.close();
				}
			});
		} finally {
			wsFiles.close();
		}
	});

	test("Round 3 localSqlRunner regressions: TEMP TABLE main-shadowing, duplicate-column streaming cap, BLOB>64B & ALTER TABLE diffs, semicolon-less directive, __proto__ binding", async () => {
		const ws = mkdtempSync(join(rootTmp, "r3-sql-"));
		const ddl = join(ws, "01_schema.sql");
		const seed = join(ws, "02_seed.sql");
		writeFileSync(ddl, "CREATE TABLE ITEMS (ID INT PRIMARY KEY, PAYLOAD BLOB, SCORE REAL); CREATE TABLE EMPTY_T (ID INT);");
		writeFileSync(
			seed,
			"INSERT INTO ITEMS VALUES (1, zeroblob(128), 1.5);",
		);

		// 1. CREATE TEMP TABLE with same name as main table must NOT shadow main.ITEMS in DB Diff!
		const tempShadow = runLocalSqlDataSource({
			sqlText: "CREATE TEMP TABLE ITEMS (FAKE INT); INSERT INTO ITEMS VALUES (999); SELECT * FROM ITEMS;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [ddl, seed, ddl], // duplicate fixture path must also be deduplicated cleanly!
		});
		expect(tempShadow.result.rows).toEqual([[999]]);
		expect(tempShadow.dbDiff.changed).toBe(false);
		expect(tempShadow.dbDiff.tables).toEqual([]);

		// 2. Duplicate-column infinite recursive CTE must stream and terminate at maxRows: read to its end it has none, and
		// would be stopped as one that takes too long, with no rows.
		const dupRec = await runLocalSqlDataSourceAsync(
			{
				sqlText: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT n, n FROM r",
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
				maxRows: 10,
			},
			20_000,
		);
		expect(dupRec.result.rowCount).toBe(10);
		expect(dupRec.result.truncated).toBe(true);
		expect(dupRec.result.columns).toHaveLength(2);
		expect(dupRec.result.rows[0]).toEqual([1, 1]);

		// 3. Semicolon-less directive on line 1 must NOT swallow SELECT on line 2!
		const noSemi = runLocalSqlDataSource({
			sqlText: ":NULLASBLANK := true\nSELECT NULL AS X;",
			isDataSource: true,
			parameters: [],
			fixturePaths: [],
		});
		expect(noSemi.result.nullAsBlank).toBe(true);
		expect(noSemi.result.rows).toEqual([[""]]);
		expect(noSemi.result.nullCells).toEqual([[true]]);

		// 4. BLOB mutation past byte 64 (same length, identical prefix) MUST appear in dbDiff!
		const blobDiff = runLocalSqlDataSource({
			sqlText: "UPDATE ITEMS SET PAYLOAD = CAST(zeroblob(127) || X'FF' AS BLOB) WHERE ID = 1; SELECT ID FROM ITEMS;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [ddl, seed],
		});
		expect(blobDiff.dbDiff.changed).toBe(true);
		expect(blobDiff.dbDiff.tables.some((t) => t.table === "ITEMS" && t.inserted.length === 1 && t.deleted.length === 1)).toBe(true);

		// 5. ALTER TABLE ADD COLUMN on an empty table MUST report dbDiff.changed === true!
		const alterEmpty = runLocalSqlDataSource({
			sqlText: "ALTER TABLE EMPTY_T ADD COLUMN EXTRA TEXT; SELECT 1;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [ddl],
		});
		expect(alterEmpty.dbDiff.changed).toBe(true);
		expect(alterEmpty.dbDiff.tables.some((t) => t.table === "EMPTY_T" && t.columns.includes("EXTRA"))).toBe(true);

		// 6. ?__proto__? placeholder binds as an own property without mutating prototype!
		const protoBound = bindStarlimsSqlParams("SELECT ?__proto__?", new Map([["__proto__", "safe"]]));
		expect(Object.prototype.hasOwnProperty.call(protoBound.boundRecord, "__proto__")).toBe(true);
		expect(Object.getPrototypeOf(protoBound.boundRecord)).toBe(Object.prototype);
	});

	test("Round 3 DebugManager regressions: PRD/*PROD env names, output/sql/returnValue redaction, fail-closed run responses, null fixtures & 4MB source cap", async () => {
		const ws = join(rootTmp, "adv-r3-ws");
		mkdirSync(ws, { recursive: true });
		const scriptFile = join(ws, "main.ssl");
		const sqlFile = join(ws, "q.sql");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		writeFileSync(sqlFile, "SELECT 1 AS OK;");
		const wsFiles = new WorkspaceFiles(ws);

		let envName = "DEV";
		let runMode: "empty" | "missingOk" | "leakSecret" = "empty";
		const srv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") {
						return Response.json({ ok: true, production: false, environment: envName });
					}
					if (url.pathname === "/run-script") {
						if (runMode === "empty") return new Response("", { status: 200 });
						if (runMode === "missingOk") return Response.json({ elapsedMs: 5 });
						return Response.json({
							ok: true,
							output: [{ category: "stdout", text: "Debug hdr: Basic dXNlcjpTdXBlclBhc3M= / SuperPass" }],
							sqlEvents: [{ sql: "SELECT 1", params: ["a", 2], error: "Err SuperPass" }],
							returnValue: "Token=SuperPass",
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "basic" });

			// PRD and unseparated *PROD environment names MUST be blocked; NON_PRD remains allowed!
			for (const badEnv of ["PRD", "STARLIMS_PRD", "LIMS-PRD", "PRD01", "LIMSPROD", "STARLIMSPROD"]) {
				envName = badEnv;
				const h = await mgr.health("starlims-http", "user:SuperPass");
				expect(h.ok, `${badEnv} must be blocked`).toBe(false);
				expect(h.production).toBe(true);
			}
			envName = "NON_PRD";
			expect((await mgr.health("starlims-http", "user:SuperPass")).ok).toBe(true);

			// Fail closed on HTTP 200 with empty body or missing `ok: true`!
			envName = "DEV";
			runMode = "empty";
			await expect(
				mgr.launch({ backend: "starlims-http", targetKind: "script", path: scriptFile, parameters: [], traceMode: false, authSecret: "user:SuperPass" }),
			).rejects.toThrow(/empty response/i);

			runMode = "missingOk";
			const missingOkState = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: false,
				authSecret: "user:SuperPass",
			});
			expect(missingOkState.phase).toBe("failed");

			// Output, SQL errors (with array params), and returnValue must redact Basic auth & password part!
			events.length = 0;
			runMode = "leakSecret";
			const okState = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: false,
				authSecret: "user:SuperPass",
			});
			expect(okState.phase).toBe("stopped");
			const outTexts = events.filter((e) => e.type === "output").map((e) => (e as any).entry.text).join("\n");
			expect(outTexts).not.toContain("SuperPass");
			expect(outTexts).not.toContain("dXNlcjpTdXBlclBhc3M=");
			expect(outTexts).toContain("[REDACTED]");
			const sqlEv = events.find((e) => e.type === "sql") as any;
			expect(sqlEv.event.params).toEqual(["a", 2]);
			expect(sqlEv.event.error).not.toContain("SuperPass");

			// `fixtures: null` does not throw TypeError, and inline `req.source > 4 MB` is rejected upfront!
			const nullFixState = await mgr.launch({
				backend: "local-sql",
				targetKind: "sql",
				path: sqlFile,
				parameters: [],
				fixtures: null as any,
			});
			expect(nullFixState.phase).toBe("stopped");

			await expect(
				mgr.launch({
					backend: "local-sql",
					targetKind: "sql",
					path: sqlFile,
					source: " ".repeat(4 * 1024 * 1024 + 16),
					parameters: [],
				}),
			).rejects.toThrow(/4 MB/i);
		} finally {
			wsFiles.close();
		}
	});

	test("Round 4 convergence regressions: packaged --local-sql-worker large stdout drain, trailing -- comment on dup cols, semicolon-less :PARAMETERS, returnValue redaction & PRD01 env guard", async () => {
		// 1. Packaged `src/bun/index.ts --local-sql-worker` must drain > OS pipe buffer (>500KB) completely before process.exit(0)!
		const indexEntry = resolve(import.meta.dir, "..", "src", "bun", "index.ts");
		const workerProc = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "--no-addons", "run", indexEntry, "--local-sql-worker"], {
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		const bigPayload = JSON.stringify({
			sqlText: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n < 1500) SELECT n, printf('%0200d', n) AS pad FROM r;",
			isDataSource: false,
			parameters: [],
			fixturePaths: [],
			maxRows: 1500,
		});
		workerProc.stdin.write(bigPayload);
		await workerProc.stdin.end();
		const [workerOut, workerCode] = await Promise.all([new Response(workerProc.stdout).text(), workerProc.exited]);
		expect(workerCode).toBe(0);
		const workerParsed = JSON.parse(workerOut);
		expect(workerParsed.ok).toBe(true);
		expect(workerParsed.output.result.rowCount).toBe(1500);

		// 2. Trailing `-- comment` on duplicate-column infinite recursive CTE must still stream & cap cleanly!
		const dupComment = await runLocalSqlDataSourceAsync(
			{
				sqlText: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT n, n FROM r -- keep trailing comment",
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
				maxRows: 10,
			},
			3000,
		);
		expect(dupComment.result.rowCount).toBe(10);
		expect(dupComment.result.truncated).toBe(true);
		expect(dupComment.result.columns).toEqual(["n", "n:1"]);

		// 3. Semicolon-less :PARAMETERS must NOT swallow :NULLASBLANK := true; or `/* comment */ SELECT` (single or multi-line)!
		const s1 = stripSqlDataSourceDirectives(":PARAMETERS sA, sB\n:NULLASBLANK := true;\nSELECT NULL AS X;");
		expect(s1.nullAsBlank).toBe(true);
		expect(s1.sql).toBe("SELECT NULL AS X;");
		const s2 = stripSqlDataSourceDirectives(":PARAMETERS sA, sB\n/* comment */ SELECT 1 AS X;");
		expect(s2.sql).toBe("SELECT 1 AS X;");
		const s3 = stripSqlDataSourceDirectives(":PARAMETERS sA\n/* multi-line\n   comment */ SELECT 1 AS OK;");
		expect(s3.sql).toBe("SELECT 1 AS OK;");
		const s4 = stripSqlDataSourceDirectives(":PARAMETERS sA,\n/* Note:\nSELECT filter param\n*/\nsB;\nSELECT 1 AS OK;");
		expect(s4.sql).toBe("SELECT 1 AS OK;");
		const s5 = stripSqlDataSourceDirectives(":PARAMETERS sA /* multi\nline */ SELECT 2 AS OK;");
		expect(s5.sql).toBe("SELECT 2 AS OK;");
		// Round 6 deep-audit directive boundaries: multi-line without `;`, EOF without `;`, multi-line string default, inline `/* c */ SELECT`, assignment with multi-line comment.
		expect(stripSqlDataSourceDirectives(":PARAMETERS sA,\n  sB\nSELECT 1;").sql).toBe("SELECT 1;");
		expect(stripSqlDataSourceDirectives(":PARAMETERS sA,\n  sB\nSELECT 1").sql).toBe("SELECT 1");
		expect(stripSqlDataSourceDirectives(":PARAMETERS sA /* multi\nline */ SELECT 1").sql).toBe("SELECT 1");
		expect(stripSqlDataSourceDirectives(":PARAMETERS sA := 'line1\nline2'\nSELECT 1;").sql).toBe("SELECT 1;");
		expect(stripSqlDataSourceDirectives(":PARAMETERS sA /* c */ SELECT 1;").sql).toBe("SELECT 1;");
		const s6 = stripSqlDataSourceDirectives(":NULLASBLANK := true /* multi\nline */ SELECT 1;");
		expect(s6.nullAsBlank).toBe(true);
		expect(s6.sql).toBe("SELECT 1;");

		// 4. Bridge returnValue (state & dataSourceResult) redacts secrets recursively, empty error falls back, and PRD/PROD+digits blocked!
		const ws = join(rootTmp, "adv-r4-ws");
		mkdirSync(ws, { recursive: true });
		const scriptFile = join(ws, "main.ssl");
		const dsFile = join(ws, "items.ds");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		writeFileSync(dsFile, "SELECT 1 AS A;");
		const wsFiles = new WorkspaceFiles(ws);

		let envName = "DEV";
		let failEmptyErr = false;
		const srv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") {
						return Response.json({ ok: true, production: false, environment: envName });
					}
					if (url.pathname === "/run-script") {
						if (failEmptyErr) return Response.json({ ok: false, error: "" });
						return Response.json({ ok: true, returnValue: { token: "Leak=SuperPass", list: ["SuperPass"] } });
					}
					if (url.pathname === "/run-datasource") {
						return Response.json({
							ok: true,
							returnValue: "DS=SuperPass",
							dataSourceResult: { columns: ["A"], rows: [[1]], rowCount: 1 },
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "basic" });

			for (const badEnv of [
				"STARLIMSPROD01",
				"LIMSPROD1",
				"LIMSPRD",
				"STARLIMSPRD",
				"LIMSPRD01",
				"USPRODUCTION2",
				"LIMSPROD_US",
				"STARLIMSPROD_EU",
				"STARLIMSPRD_01",
				"LIMSPROD01_US",
			]) {
				envName = badEnv;
				const h = await mgr.health("starlims-http", "user:SuperPass");
				expect(h.ok, `${badEnv} must be blocked`).toBe(false);
				expect(h.production).toBe(true);
			}
			for (const okEnv of ["PRODUCT_DEV", "DEV_PRODUCT", "NON_PROD01", "LIMS_NONPROD01", "LIMS_NONPRD01", "LIMS_NONPROD_US"]) {
				envName = okEnv;
				expect((await mgr.health("starlims-http", "user:SuperPass")).ok, `${okEnv} should be allowed`).toBe(true);
			}

			envName = "DEV";
			const st = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: false,
				authSecret: "user:SuperPass",
			});
			expect(JSON.stringify(st.returnValue)).not.toContain("SuperPass");
			expect(JSON.stringify(st.returnValue)).toContain("[REDACTED]");

			events.length = 0;
			const dsSt = await mgr.launch({
				backend: "starlims-http",
				targetKind: "datasource",
				path: dsFile,
				parameters: [],
				authSecret: "user:SuperPass",
			});
			expect(String(dsSt.returnValue)).not.toContain("SuperPass");
			const resEv = events.find((e) => e.type === "result") as any;
			expect(String(resEv?.result?.returnValue ?? "")).not.toContain("SuperPass");

			failEmptyErr = true;
			const errSt = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: false,
				authSecret: "user:SuperPass",
			});
			expect(errSt.phase).toBe("failed");
			expect(errSt.error).toBeTruthy();

			// Short Basic password (`user:pass`) must redact locals/cell values WITHOUT corrupting trace frame paths,
			// script names, breakpoint matching, or dbDiff table/column schema identifiers!
			const passDir = join(ws, "src", "pass");
			mkdirSync(passDir, { recursive: true });
			const passScript = join(passDir, "Demo.ssl");
			writeFileSync(passScript, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
			const srvPass = trackServer(
				Bun.serve({
					hostname: "127.0.0.1",
					port: 0,
					fetch(req) {
						const url = new URL(req.url);
						if (url.pathname === "/health") return Response.json({ ok: true, production: false, environment: "DEV" });
						if (url.pathname === "/trace-script") {
							return Response.json({
								ok: true,
								traceFrames: [
									{ step: 1, script: "pass.Demo", path: "src/pass/Demo.ssl", procedure: "Main", line: 1, locals: { hdr: "Basic dXNlcjpwYXNz" } },
									{ step: 2, script: "pass.Demo", path: passScript, procedure: "Main", line: 2, locals: { secret: "pass" } },
								],
								dbDiff: {
									changed: true,
									tables: [{ table: "pass_tbl", columns: ["test_id", "pass_flag"], inserted: [[1, "pass"]], deleted: [], beforeCount: 0, afterCount: 1 }],
								},
							});
						}
						return new Response("Not found", { status: 404 });
					},
				}),
			);
			const passEvents: DebugEvent[] = [];
			const mgrPass = trackManager(
				new DebugManager(
					(ev) => passEvents.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrPass.configure({ serverUrl: `http://127.0.0.1:${srvPass.port}`, serverAuthMode: "basic" });
			await mgrPass.setBreakpoints(passScript, [{ id: "bp_p2", path: passScript, line: 2, enabled: true }]);
			const trSt = await mgrPass.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: passScript,
				procedure: "Main",
				parameters: [],
				traceMode: true,
				authSecret: "user:pass",
			});
			expect(trSt.phase).toBe("replaying");
			expect(trSt.stoppedReason).toBe("breakpoint");
			expect(trSt.replayIndex).toBe(1);
			expect(trSt.frames[0]!.path).toBe(passScript);
			expect(trSt.frames[0]!.name).toBe("pass.Demo.Main");
			const trScopes = await mgrPass.scopes(trSt.frames[0]!.id);
			const trLocals = await mgrPass.variables(trScopes[0]!.variablesReference);
			expect(trLocals.find((v) => v.name === "secret")?.value).toBe('"[REDACTED]"');
			const diffEv = passEvents.find((e) => e.type === "dbDiff") as any;
			expect(diffEv.diff.tables[0].table).toBe("pass_tbl");
			expect(diffEv.diff.tables[0].columns).toEqual(["test_id", "pass_flag"]);
			expect(diffEv.diff.tables[0].inserted).toEqual([[1, "[REDACTED]"]]);
		} finally {
			wsFiles.close();
		}
	});

	test("Deep audit regressions: DAP terminated/exited cleanup, non-zero exitCode, no post-stop resurrection, multi-line assignment directives & standalone SQL keywords", async () => {
		// 1. Multi-line assignment directives & comments in stripSqlDataSourceDirectives / stripInlineSqlComment:
		const m1 = stripSqlDataSourceDirectives(":INVARIANTDATECOLUMNS := 'COL1,\nCOL2';\n:NULLASBLANK := true;\nSELECT NULL AS X;");
		expect(m1.nullAsBlank).toBe(true);
		expect(m1.sql).toBe("SELECT NULL AS X;");
		const m1Run = runLocalSqlDataSource({
			sqlText: ":INVARIANTDATECOLUMNS := 'COL1,\nCOL2';\n:NULLASBLANK := true;\nSELECT NULL AS X;",
			isDataSource: true,
			parameters: [],
			fixturePaths: [],
		});
		expect(m1Run.result.nullAsBlank).toBe(true);
		expect(m1Run.result.rows).toEqual([[""]]);

		const m2 = stripSqlDataSourceDirectives(":NULLASBLANK := true /* multi\nline */;\n:PARAMETERS sA;\nSELECT NULL AS X;");
		expect(m2.nullAsBlank).toBe(true);
		expect(m2.sql).toBe("SELECT NULL AS X;");

		const m3 = stripSqlDataSourceDirectives(":NULLASBLANK := /* multi\nline */ true;\nSELECT NULL AS X;");
		expect(m3.nullAsBlank).toBe(true);
		expect(m3.sql).toBe("SELECT NULL AS X;");

		const m4 = stripSqlDataSourceDirectives(":NULLASBLANK :=\n-- inline comment\ntrue;\nSELECT NULL AS X;");
		expect(m4.nullAsBlank).toBe(true);
		expect(m4.sql).toBe("SELECT NULL AS X;");

		const m5 = stripSqlDataSourceDirectives(":INVARIANTDATECOLUMNS := 'A -- not a comment';\n:NULLASBLANK := true;\nSELECT 1 AS OK;");
		expect(m5.directives[0]).toBe("INVARIANTDATECOLUMNS='A -- not a comment'");
		expect(m5.nullAsBlank).toBe(true);
		expect(m5.sql).toBe("SELECT 1 AS OK;");

		// 2. Semicolon-less :PARAMETERS must NOT swallow BEGIN;, ATTACH, or VACUUM, while still permitting `BEGIN` as a parameter after a comma!
		const beginRun = runLocalSqlDataSource({
			sqlText: ":PARAMETERS sA\nBEGIN;\nCREATE TEMP TABLE T(x INT);\nINSERT INTO T VALUES (1);\nCOMMIT;\nSELECT * FROM T;",
			isDataSource: true,
			parameters: [],
			fixturePaths: [],
		});
		expect(beginRun.result.rows).toEqual([[1]]);

		expect(() =>
			runLocalSqlDataSource({
				sqlText: ":PARAMETERS sA\nATTACH DATABASE '/tmp/x.db' AS x;\nSELECT 1;",
				isDataSource: true,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/blocked/i);

		expect(() =>
			runLocalSqlDataSource({
				sqlText: ":PARAMETERS sA\nVACUUM;\nSELECT 1;",
				isDataSource: true,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/blocked/i);

		const beginParam = stripSqlDataSourceDirectives(":PARAMETERS sA,\nBEGIN,\nsB;\nSELECT 1 AS OK;");
		expect(beginParam.sql).toBe("SELECT 1 AS OK;");

		// 3. DAP terminated/exited must disconnect & reap the adapter subprocess, emit stopped once,
		//    never resurrect to paused on post-stop step calls, and surface non-zero exitCode as failed!
		const ws = join(rootTmp, "adv-dap-term-ws");
		mkdirSync(ws, { recursive: true });
		const scriptFile = join(ws, "main.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(ws);
		const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");

		const isPidAlive = (pid: number): boolean => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};

		try {
			// 3a. Normal run to completion (exitCode: 0) with no breakpoints:
			const pidFile0 = join(ws, "dap0.pid");
			const statePhases: string[] = [];
			const mgr0 = trackManager(
				new DebugManager(
					(ev) => {
						if (ev.type === "state") statePhases.push(ev.state.phase);
					},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr0.configure({
				adapterCommand: process.execPath,
				adapterArgs: [fakeAdapter, `--pid-file=${pidFile0}`],
			});
			await mgr0.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				procedure: "Main",
				parameters: [],
				stopOnEntry: false,
			});

			// Wait until session reaches "stopped" and adapter process actually exits on the OS level.
			const deadline0 = Date.now() + 10_000;
			let pid0 = 0;
			while (Date.now() < deadline0) {
				if (!pid0) {
					try {
						pid0 = Number.parseInt(readFileSync(pidFile0, "utf8").trim(), 10) || 0;
					} catch {
						// wait for file
					}
				}
				if (mgr0.currentState().phase === "stopped" && pid0 > 0 && !isPidAlive(pid0)) break;
				await Bun.sleep(20);
			}
			expect(mgr0.currentState().phase).toBe("stopped");
			expect(statePhases.filter((p) => p === "stopped").length).toBe(1);
			expect(pid0).toBeGreaterThan(0);
			expect(isPidAlive(pid0)).toBe(false);

			// Calling step/pause/continue after natural stop must be a safe no-op and never resurrect to "paused".
			await mgr0.stepOver();
			await mgr0.continue();
			await mgr0.pause();
			await Bun.sleep(30);
			expect(mgr0.currentState().phase).toBe("stopped");

			// 3b. Non-zero target exitCode (exitCode: 2) must transition to phase: "failed" with exit code in error, and reap subprocess!
			const pidFile2 = join(ws, "dap2.pid");
			const mgr2 = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr2.configure({
				adapterCommand: process.execPath,
				adapterArgs: [fakeAdapter, "--exit-code=2", `--pid-file=${pidFile2}`],
			});
			await mgr2.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				procedure: "Main",
				parameters: [],
				stopOnEntry: false,
			});

			const deadline2 = Date.now() + 10_000;
			let pid2 = 0;
			while (Date.now() < deadline2) {
				if (!pid2) {
					try {
						pid2 = Number.parseInt(readFileSync(pidFile2, "utf8").trim(), 10) || 0;
					} catch {
						// wait for file
					}
				}
				if (mgr2.currentState().phase === "failed" && pid2 > 0 && !isPidAlive(pid2)) break;
				await Bun.sleep(20);
			}
			expect(mgr2.currentState().phase).toBe("failed");
			expect(mgr2.currentState().error).toContain("code 2");
			expect(pid2).toBeGreaterThan(0);
			expect(isPidAlive(pid2)).toBe(false);
		} finally {
			wsFiles.close();
		}
	});

	test("Deep audit round 2 regressions: DAP runDapMotion running guard, launch vs setBreakpoints convergence, exited-before-terminated, LRU recentParams, quoted load_extension & deep redaction", async () => {
		// 1. P2-B4: sanitizePersistedDebugState keeps the newest 60 recentParams targets (evicts oldest, not 61st+).
		const manyRecent: Record<string, { name: string; type: "string"; value: string }[]> = {};
		for (let i = 1; i <= 65; i++) {
			manyRecent[`/ws/s${i}.ssl::Main`] = [{ name: "sId", type: "string", value: `V${i}` }];
		}
		const cleanState = sanitizePersistedDebugState({ breakpoints: [], watches: [], recentParams: manyRecent, selectedFixtures: null });
		expect(Object.keys(cleanState.recentParams).length).toBe(60);
		expect(cleanState.recentParams["/ws/s1.ssl::Main"]).toBeUndefined();
		expect(cleanState.recentParams["/ws/s5.ssl::Main"]).toBeUndefined();
		expect(cleanState.recentParams["/ws/s6.ssl::Main"]).toBeDefined();
		expect(cleanState.recentParams["/ws/s65.ssl::Main"]).toEqual([{ name: "sId", type: "string", value: "V65" }]);

		// 2. P2-B5: Quoted SQLite identifiers for load_extension are blocked while string literals stay allowed.
		for (const bad of [
			`SELECT "load_extension"('/tmp/evil.so');`,
			"SELECT `load_extension`('/tmp/evil.so');",
			"SELECT [load_extension]('/tmp/evil.so');",
			`SELECT "LOAD_EXTENSION"('/tmp/evil.so');`,
		]) {
			expect(() => assertSafeLocalSqlStatement(bad, false), bad).toThrow(/load_extension.*blocked/i);
		}
		expect(() => assertSafeLocalSqlStatement("SELECT 'load_extension' AS label;", false)).not.toThrow();

		// 3. P2-B6: Deeply nested bridge returnValue (>32 levels) fails closed instead of leaking secrets.
		const ws = join(rootTmp, "adv-deep2-ws");
		mkdirSync(ws, { recursive: true });
		const fileA = join(ws, "A.ssl");
		const fileB = join(ws, "B.ssl");
		const fileC = join(ws, "C.ssl");
		writeFileSync(fileA, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		writeFileSync(fileB, ":PROCEDURE Helper;\n:RETURN 2;\n:ENDPROC;\n");
		writeFileSync(fileC, ":PROCEDURE Extra;\n:RETURN 3;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(ws);
		const framesModule = resolve(import.meta.dir, "..", "src", "bun", "frames.ts");

		let deepObj: any = { secret: "DeepSecretTokenXYZ" };
		for (let i = 0; i < 40; i++) deepObj = { nest: deepObj };
		const srvDeep = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") return Response.json({ ok: true, production: false, environment: "DEV" });
					if (url.pathname === "/run-script") return Response.json({ ok: true, returnValue: deepObj });
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		try {
			const mgrHttp = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrHttp.configure({ serverUrl: `http://127.0.0.1:${srvDeep.port}`, serverAuthMode: "bearer" });
			const stDeep = await mgrHttp.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: fileA,
				parameters: [],
				traceMode: false,
				authSecret: "DeepSecretTokenXYZ",
			});
			const serialized = JSON.stringify(stDeep.returnValue);
			expect(serialized).not.toContain("DeepSecretTokenXYZ");
			expect(serialized).toContain("[REDACTED_DEPTH_LIMIT]");

			// 4. P1-B1 & P1-B2: Custom DAP adapter testing (a) launch breakpoint convergence against concurrent
			//    setBreakpoints deletions/additions AND (b) runDapMotion ignoring calls while phase === "running".
			const raceAdapter = join(ws, "race-dap.ts");
			const bpDumpFile = join(ws, "bp-dump.json");
			writeFileSync(
				raceAdapter,
				`import { writeFileSync } from "node:fs";
import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}, success = true, message?: string) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success, ...(message ? { message } : {}), body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const bps: Record<string, number[]> = {};
let program = "";
let line = 1;
let paused = false;
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") {
		respond(r, { supportsConfigurationDoneRequest: true });
		emit("initialized", {});
	} else if (r.command === "launch") {
		program = r.arguments?.program ?? "";
		respond(r, {});
	} else if (r.command === "setBreakpoints") {
		const p = String(r.arguments?.source?.path ?? "");
		const lines = (r.arguments?.breakpoints ?? []).map((b: any) => b.line);
		const delay = p.endsWith("A.ssl") ? 90 : 0;
		setTimeout(() => {
			bps[p] = lines;
			respond(r, { breakpoints: lines.map((ln: number) => ({ verified: true, line: ln })) });
		}, delay);
	} else if (r.command === "configurationDone") {
		writeFileSync(${JSON.stringify(bpDumpFile)}, JSON.stringify(bps));
		respond(r, {});
		paused = true;
		line = 1;
		emit("stopped", { reason: "entry", threadId: 1 });
	} else if (r.command === "stackTrace") {
		const delay = line === 2 ? 90 : 0;
		setTimeout(() => {
			paused = true;
			respond(r, { stackFrames: [{ id: line, name: "Main", source: { path: program }, line, column: 1 }] });
		}, delay);
	} else if (r.command === "next") {
		if (!paused) {
			respond(r, {}, false, "Not paused");
			return;
		}
		paused = false;
		line = 2;
		respond(r, {});
		emit("stopped", { reason: "step", threadId: 1 });
	} else if (r.command === "stepBack") {
		respond(r, {}, false, "stepBack unsupported");
	} else if (r.command === "disconnect") {
		respond(r, {});
		setTimeout(() => process.exit(0), 10);
	} else {
		respond(r, {});
	}
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);

			const mgrRace = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrRace.configure({ adapterCommand: process.execPath, adapterArgs: [raceAdapter] });
			await mgrRace.setBreakpoints(fileA, [{ id: "a1", path: fileA, line: 1, enabled: true }]);
			await mgrRace.setBreakpoints(fileB, [{ id: "b2", path: fileB, line: 2, enabled: true }]);

			const launchProm = mgrRace.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: fileA,
				parameters: [],
				stopOnEntry: true,
			});
			// While A.ssl setBreakpoints is delayed 90ms, delete B.ssl breakpoint and add C.ssl breakpoint!
			await Bun.sleep(25);
			await mgrRace.setBreakpoints(fileB, []);
			await mgrRace.setBreakpoints(fileC, [{ id: "c3", path: fileC, line: 3, enabled: true }]);
			await launchProm;

			// Wait for initial entry stop at line 1.
			const dl1 = Date.now() + 10_000;
			while (Date.now() < dl1 && mgrRace.currentState().phase !== "paused") await Bun.sleep(15);
			expect(mgrRace.currentState().phase).toBe("paused");
			expect(mgrRace.currentState().frames[0]?.line).toBe(1);

			// Verify adapter received converged breakpoints (B deleted, C added, A intact).
			const dumped = JSON.parse(readFileSync(bpDumpFile, "utf8")) as Record<string, number[]>;
			expect(dumped[fileA]).toEqual([1]);
			expect(dumped[fileB] ?? []).toEqual([]);
			expect(dumped[fileC]).toEqual([3]);

			// P1-B1: Trigger stepOver -> phase becomes "running" while line 2 stackTrace is delayed 90ms.
			// Calling stepBack (unsupported) and a second stepOver while "running" must be no-ops,
			// NEVER canceling refreshDapStack or stranding phase in "running"!
			await mgrRace.stepOver();
			expect(mgrRace.currentState().phase).toBe("running");
			await mgrRace.stepBack();
			await mgrRace.stepOver();
			const dl2 = Date.now() + 10_000;
			while (Date.now() < dl2 && mgrRace.currentState().phase !== "paused") await Bun.sleep(15);
			expect(mgrRace.currentState().phase).toBe("paused");
			expect(mgrRace.currentState().frames[0]?.line).toBe(2);
			await mgrRace.stop();

			// 5. P1-B3: Standard DAP `exited` BEFORE trailing `output`/`ssl/dataSourceResult` + `terminated`
			//    must keep adapter connected until `terminated` so trailing events are NOT dropped, and still
			//    honor non-zero `exitCode` and reap the child process cleanly.
			const exitedFirstAdapter = join(ws, "exited-first-dap.ts");
			const pidExitedFile = join(ws, "exited-first.pid");
			writeFileSync(
				exitedFirstAdapter,
				`import { writeFileSync } from "node:fs";
import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
const exitArg = process.argv.find((a) => a.startsWith("--code="));
const code = exitArg ? Number(exitArg.slice(7)) : 0;
writeFileSync(${JSON.stringify(pidExitedFile)}, String(process.pid));
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") {
		respond(r, { supportsConfigurationDoneRequest: true });
		emit("initialized", {});
	} else if (r.command === "configurationDone") {
		respond(r, {});
		emit("exited", { exitCode: code });
		setTimeout(() => {
			emit("output", { category: "stdout", output: "Trailing summary line\\n" });
			emit("ssl/dataSourceResult", { columns: ["VAL"], rows: [[42]], rowCount: 1 });
			emit("terminated", {});
		}, 40);
	} else if (r.command === "disconnect") {
		respond(r, {});
		setTimeout(() => process.exit(0), 10);
	} else {
		respond(r, {});
	}
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);

			const runExitedFirst = async (code: number) => {
				const evs: DebugEvent[] = [];
				const mgr = trackManager(
					new DebugManager(
						(ev) => evs.push(ev),
						() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
					),
				);
				mgr.configure({ adapterCommand: process.execPath, adapterArgs: [exitedFirstAdapter, `--code=${code}`] });
				await mgr.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
				const expectedPhase = code === 0 ? "stopped" : "failed";
				const dl = Date.now() + 10_000;
				while (Date.now() < dl && mgr.currentState().phase !== expectedPhase) await Bun.sleep(15);
				const pid = Number.parseInt(readFileSync(pidExitedFile, "utf8").trim(), 10);
				const dlPid = Date.now() + 10_000;
				while (Date.now() < dlPid) {
					try {
						process.kill(pid, 0);
						await Bun.sleep(15);
					} catch {
						break;
					}
				}
				return { state: mgr.currentState(), events: evs, pid };
			};

			const r0 = await runExitedFirst(0);
			expect(r0.state.phase).toBe("stopped");
			expect(r0.events.some((e) => e.type === "output" && e.entry.text.includes("Trailing summary line"))).toBe(true);
			expect(r0.events.some((e) => e.type === "result" && e.result.rows[0]?.[0] === 42)).toBe(true);
			expect(() => process.kill(r0.pid, 0)).toThrow();

			const r3 = await runExitedFirst(3);
			expect(r3.state.phase).toBe("failed");
			expect(r3.state.error).toContain("code 3");
			expect(r3.events.some((e) => e.type === "output" && e.entry.text.includes("Trailing summary line"))).toBe(true);
			expect(() => process.kill(r3.pid, 0)).toThrow();

			// 6. P1-B1 (Early launch failure): adapter rejects `launch` immediately without emitting `initialized`
			//    and never answers `setBreakpoints`/`configurationDone`. Launch must fail fast (<1s), not hang 60s!
			const failLaunchAdapter = join(ws, "fail-launch-dap.ts");
			writeFileSync(
				failLaunchAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}, success = true, message?: string) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success, ...(message ? { message } : {}), body });
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") respond(r, {});
	else if (r.command === "launch") respond(r, {}, false, "Target script not found");
	else if (r.command === "disconnect") { respond(r, {}); setTimeout(() => process.exit(0), 10); }
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);
			const mgrFail = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrFail.configure({ adapterCommand: process.execPath, adapterArgs: [failLaunchAdapter] });
			await mgrFail.setBreakpoints(fileA, [{ id: "fa1", path: fileA, line: 1, enabled: true }]);
			// At once, and not when the wait for `initialized` (1.5 s) or for an answer (30 s) is up: neither comes here.
			await withoutTimeouts(500, async () => {
				await expect(mgrFail.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] })).rejects.toThrow(/Target script not found/i);
			});

			// 7. P1-B2 (Adapter crash after exited(0) without terminated): must surface `phase: "failed"`, NOT `"stopped"`!
			const crashAfterExitedAdapter = join(ws, "crash-after-exited-dap.ts");
			writeFileSync(
				crashAfterExitedAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") { respond(r, { supportsConfigurationDoneRequest: true }); emit("initialized", {}); }
	else if (r.command === "configurationDone") {
		respond(r, {});
		emit("exited", { exitCode: 0 });
		setTimeout(() => process.exit(1), 30);
	} else respond(r, {});
});
process.stdin.on("data", (c: Buffer) => reader(c));
`,
			);
			const mgrCrash = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrCrash.configure({ adapterCommand: process.execPath, adapterArgs: [crashAfterExitedAdapter] });
			await mgrCrash.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
			const dlCrash = Date.now() + 10_000;
			while (Date.now() < dlCrash && mgrCrash.currentState().phase !== "failed") await Bun.sleep(15);
			expect(mgrCrash.currentState().phase).toBe("failed");
			expect(mgrCrash.currentState().error).toContain("adapter exited unexpectedly with code 1");

			// 8. P2-B3 (ssl/traceReplay vs in-flight refreshDapStack): traceReplay bumps stopSeq so late stackTrace
			//    cannot clobber `"replaying"` -> `"paused"` -> `"stopped"`!
			const replayRaceAdapter = join(ws, "replay-race-dap.ts");
			writeFileSync(
				replayRaceAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
let program = "";
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") { respond(r, { supportsConfigurationDoneRequest: true }); emit("initialized", {}); }
	else if (r.command === "launch") { program = r.arguments?.program ?? ""; respond(r, {}); }
	else if (r.command === "configurationDone") {
		respond(r, {});
		emit("stopped", { reason: "step", threadId: 1 });
	} else if (r.command === "stackTrace") {
		emit("ssl/traceReplay", { traceFrames: [{ step: 1, script: "A", path: program, procedure: "Main", line: 2, locals: { x: 1 } }] });
		setTimeout(() => {
			respond(r, { stackFrames: [{ id: 1, name: "Main", source: { path: program }, line: 1, column: 1 }] });
			setTimeout(() => emit("terminated", {}), 20);
		}, 35);
	} else if (r.command === "disconnect") {
		respond(r, {});
		setTimeout(() => process.exit(0), 10);
	} else respond(r, {});
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);
			const mgrReplay = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrReplay.configure({ adapterCommand: process.execPath, adapterArgs: [replayRaceAdapter] });
			await mgrReplay.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
			await Bun.sleep(150);
			expect(mgrReplay.currentState().phase).toBe("replaying");
			expect(mgrReplay.currentState().replayCount).toBe(1);
			await mgrReplay.stop();

			// 9. P1-B1 (Initialized-during-initialize + launch rejection): conformant adapter emits `initialized`
			//    right on `initialize`, then rejects `launch` and ignores `setBreakpoints`/`configurationDone`.
			//    Must fail fast (<2s), NEVER stalling 30s-60s!
			const initThenFailAdapter = join(ws, "init-then-fail-dap.ts");
			writeFileSync(
				initThenFailAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}, success = true, message?: string) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success, ...(message ? { message } : {}), body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") { respond(r, {}); emit("initialized", {}); }
	else if (r.command === "launch") { setTimeout(() => respond(r, {}, false, "Procedure not found"), 20); }
	else if (r.command === "disconnect") { respond(r, {}); setTimeout(() => process.exit(0), 10); }
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);
			const mgrInitFail = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgrInitFail.configure({ adapterCommand: process.execPath, adapterArgs: [initThenFailAdapter] });
			await mgrInitFail.setBreakpoints(fileA, [{ id: "if1", path: fileA, line: 1, enabled: true }]);
			await withoutTimeouts(500, async () => {
				await expect(mgrInitFail.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] })).rejects.toThrow(/Procedure not found/i);
			});

			// 10. P2-B3 (Stale breakpoint message cleared across DAP sessions):
			const bpMsgAdapter = join(ws, "bp-msg-dap.ts");
			writeFileSync(
				bpMsgAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
const withErr = process.argv.includes("--with-err");
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") { respond(r, { supportsConfigurationDoneRequest: true }); emit("initialized", {}); }
	else if (r.command === "setBreakpoints") {
		const bps = (r.arguments?.breakpoints ?? []).map((b: any) =>
			withErr ? { verified: false, line: b.line, message: "Stale error" } : { verified: true, line: b.line }
		);
		respond(r, { breakpoints: bps });
	} else if (r.command === "configurationDone") { respond(r, {}); emit("terminated", {}); emit("exited", { exitCode: 0 }); }
	else if (r.command === "disconnect") { respond(r, {}); setTimeout(() => process.exit(0), 10); }
	else respond(r, {});
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
			);
			const bpEvs: DebugEvent[] = [];
			const mgrBpMsg = trackManager(
				new DebugManager(
					(ev) => bpEvs.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			await mgrBpMsg.setBreakpoints(fileA, [{ id: "bm1", path: fileA, line: 1, enabled: true }]);
			mgrBpMsg.configure({ adapterCommand: process.execPath, adapterArgs: [bpMsgAdapter, "--with-err"] });
			await mgrBpMsg.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
			const errBpEv = [...bpEvs].reverse().find((e) => e.type === "breakpoints") as any;
			expect(errBpEv?.breakpoints?.[0]?.verified).toBe(false);
			expect(errBpEv?.breakpoints?.[0]?.message).toBe("Stale error");
			await mgrBpMsg.stop();

			bpEvs.length = 0;
			mgrBpMsg.configure({ adapterCommand: process.execPath, adapterArgs: [bpMsgAdapter] });
			await mgrBpMsg.launch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
			const okBpEv = [...bpEvs].reverse().find((e) => e.type === "breakpoints") as any;
			expect(okBpEv?.breakpoints?.[0]?.verified).toBe(true);
			expect(okBpEv?.breakpoints?.[0]?.message).toBeUndefined();
			await mgrBpMsg.stop();

			// 11. P2-B2 (Dynamic projectSchemaFolder refresh after editing `.ssl-studio/project.toml`):
			await withTempDirs(async () => {
				const customWs = join(rootTmp, "adv-custom-schema-ws");
				mkdirSync(join(customWs, "custom", "database"), { recursive: true });
				writeFileSync(join(customWs, "custom", "database", "01_tbl.sql"), "CREATE TABLE FOO (X INT); INSERT INTO FOO VALUES (99);");
				const queryFile = join(customWs, "query.sql");
				writeFileSync(queryFile, "SELECT X FROM FOO;");
				const backendEvents: { event: string; data: any }[] = [];
				const stubHost: Host = {
					app: "test",
					kind: "browser",
					emit: (event, data) => backendEvents.push({ event, data }),
					pick: async () => null,
					trash: async () => {},
					quit: () => {},
				};
				const be = createBackend(stubHost, customWs);
				await be.ready;
				try {
					const hBefore = await be.api.debugHealth("local-sql");
					expect(hBefore.message).toContain("no .sql files in the schema folder");

					mkdirSync(join(customWs, ".ssl-studio"), { recursive: true });
					writeFileSync(join(customWs, ".ssl-studio", "project.toml"), '[folders]\nschema = "custom"\n');

					const hAfter = await be.api.debugHealth("local-sql");
					expect(hAfter.ok).toBe(true);
					expect(hAfter.message).toContain("1 workspace SQL fixture");

					const stSql = await be.api.debugLaunch({
						backend: "local-sql",
						targetKind: "sql",
						path: queryFile,
						parameters: [],
					});
					expect(stSql.phase).toBe("stopped");
					const resEv = backendEvents.find((e) => e.event === "debug" && e.data?.type === "result");
					expect(resEv?.data?.result?.rows).toEqual([[99]]);

					// 12. Target-kind/backend validation: local-sql rejects SSL scripts; starlims-http rejects standalone .sql files.
					const sslFile = join(customWs, "Main.ssl");
					writeFileSync(sslFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
					await expect(
						be.api.debugLaunch({
							backend: "local-sql",
							targetKind: "script",
							path: sslFile,
							parameters: [],
						}),
					).rejects.toThrow(/Local SQL Fixture runner only supports/i);
					await expect(
						be.api.debugLaunch({
							backend: "starlims-http",
							targetKind: "sql",
							path: queryFile,
							parameters: [],
						}),
					).rejects.toThrow(/Local SQL Fixture backend/i);

					// 13. P1 backend.ts race: debugStop() called while debugLaunch() is suspended inside syncAgentConfig()
					//     must prevent debugLaunch() from spawning an orphaned DAP adapter subprocess!
					const fakeAdapterPath = resolve(import.meta.dir, "fake-dap-adapter.ts");
					const racePidFile = join(customWs, "backend-race.pid");
					await be.api.saveSettings("user", {
						debugAdapterCommand: process.execPath,
						debugAdapterArgs: [fakeAdapterPath, `--pid-file=${racePidFile}`],
					});
					const pRaceLaunch = be.api.debugLaunch({
						backend: "dap-stdio",
						targetKind: "script",
						path: sslFile,
						parameters: [],
						stopOnEntry: true,
					});
					const pRaceStop = be.api.debugStop();
					await Promise.all([pRaceLaunch.catch(() => null), pRaceStop]);
					await Bun.sleep(100);
					expect((await be.api.debugState()).phase).toBe("idle");
					if (existsSync(racePidFile)) {
						const orphanPid = Number.parseInt(readFileSync(racePidFile, "utf8").trim(), 10);
						expect(() => process.kill(orphanPid, 0)).toThrow();
					}

					// 14. DAP handshake (`launch` response before async `initialized`) & failed `stackTrace` recovery:
					const handshakeAdapter = join(customWs, "handshake-and-stackerr-dap.ts");
					writeFileSync(
						handshakeAdapter,
						`import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let outSeq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: outSeq++, ...m })));
const respond = (r: any, body: any = {}, success = true, message?: string) =>
	send({ type: "response", request_seq: r.seq, command: r.command, success, ...(message ? { message } : {}), body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
let initSent = false;
const premature: string[] = [];
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") {
		respond(r, { supportsConfigurationDoneRequest: true });
	} else if (r.command === "launch") {
		respond(r, {});
		setTimeout(() => {
			initSent = true;
			emit("initialized", {});
		}, 50);
	} else if (r.command === "setBreakpoints") {
		if (!initSent) premature.push("setBreakpoints");
		const bps = (r.arguments?.breakpoints ?? []).map((b: any) => ({ verified: initSent, line: b.line }));
		respond(r, { breakpoints: bps }, initSent, initSent ? undefined : "PREMATURE:setBreakpoints");
	} else if (r.command === "configurationDone") {
		if (!initSent) premature.push("configurationDone");
		respond(r, {}, initSent, initSent ? undefined : "PREMATURE:configurationDone");
		if (initSent) {
			emit("stopped", { reason: "exception", text: "Divide by zero", threadId: 1 });
		}
	} else if (r.command === "stackTrace") {
		respond(r, {}, false, "Stack unavailable in native frame");
	} else if (r.command === "continue") {
		respond(r, { allThreadsContinued: true });
		emit("output", { category: "stdout", output: "PREMATURE_COUNT=" + premature.length });
		emit("terminated", {});
		emit("exited", { exitCode: 0 });
	} else if (r.command === "disconnect") {
		respond(r, {});
		setTimeout(() => process.exit(0), 10);
	} else {
		respond(r, {});
	}
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
					);
					await be.api.saveSettings("user", {
						debugAdapterCommand: process.execPath,
						debugAdapterArgs: [handshakeAdapter],
					});
					await be.api.debugSetBreakpoints(sslFile, [{ id: "hs1", path: sslFile, line: 2, enabled: true }]);
					backendEvents.length = 0;
					await be.api.debugLaunch({
						backend: "dap-stdio",
						targetKind: "script",
						path: sslFile,
						parameters: [],
					});
					const dlPause = Date.now() + 10_000;
					while (Date.now() < dlPause && (await be.api.debugState()).phase !== "paused") await Bun.sleep(15);
					const pausedSt = await be.api.debugState();
					expect(pausedSt.phase).toBe("paused");
					expect(pausedSt.stoppedReason).toBe("exception");
					expect(pausedSt.stoppedText).toBe("Divide by zero");
					expect(pausedSt.frames).toEqual([]);
					// Resume must still work cleanly after failed stackTrace, and zero premature commands were sent!
					await be.api.debugContinue();
					const dlStop = Date.now() + 10_000;
					while (Date.now() < dlStop && (await be.api.debugState()).phase !== "stopped") await Bun.sleep(15);
					expect((await be.api.debugState()).phase).toBe("stopped");
					expect(
						backendEvents.some(
							(e) => e.event === "debug" && e.data?.type === "output" && e.data.entry?.text?.includes("PREMATURE_COUNT=0"),
						),
					).toBe(true);
				} finally {
					be.dispose();
				}
			});
		} finally {
			wsFiles.close();
		}
	});
});
