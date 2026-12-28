// Spec-derived deterministic assurance tests for Debugger & Data Source Runner
// (docs/features/debugger-and-datasource-runner.md, ADR 0055 & ADR 0038).
// Covers red-first regressions (Q2-Q7, BUG-2/3/6/7), 2-way pairwise knob matrix
// generated via pairwise.py, deterministic seeded state-machine transitions,
// security/sandbox contracts, and all backend/protocol/storage error modes.
import { removeFolder } from "./removeFolder";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBackend, dispatch, type Host } from "../src/bun/backend";
import { DebugManager, resolveWorkspacePath } from "../src/bun/debug";
import { DebugStateStore, sanitizePersistedDebugState } from "../src/bun/debugStore";
import {
	assertSafeLocalSqlStatement,
	bindStarlimsSqlParams,
	discoverWorkspaceSqlFixtures,
	LocalSqlExecutionError,
	runLocalSqlDataSource,
	runLocalSqlDataSourceAsync,
	stripSqlDataSourceDirectives,
} from "../src/bun/localSqlRunner";
import { dirs } from "../src/bun/paths";
import { SettingsStore, USER_ONLY_SETTINGS } from "../src/bun/settings";
import { WorkspaceFiles } from "../src/bun/workspace";
import {
	coerceDebugParamValue,
	deriveStarlimsTargetName,
	extractSqlPlaceholders,
	formatDebugCell,
	formatDebugValue,
	resolveAutoDebugBackend,
	validateDebugServerUrl,
	type DebugBackendKind,
	type DebugEvent,
	type DebugServerAuthMode,
	type DebugSessionPhase,
} from "../src/shared/debugProtocol";
import { canFormatNonSsl } from "../src/shared/format";
import { USER_ONLY_SETTING_KEYS } from "../src/shared/settingsSchema";
import { splitAtLine, sqlBodyStart } from "../src/shared/sqlDataSource";
import { canLink } from "./machine";

const rootTmp = mkdtempSync(join(tmpdir(), "ssl-studio-debug-assurance-"));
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

function makeSeededPrng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(1664525, s) + 1013904223) >>> 0;
		return s / 0x100000000;
	};
}

describe("Phase 2 confirmed regressions & core contracts (Q2-Q7, BUG-2/3/6/7)", () => {
	test("[REQ-06] [REQ-17] extracts and binds both ?param? and @param while ignoring @@system, strings, comments, and identifiers", () => {
		const sql = `
			-- @commentParam ?commentQ?
			/* @blockParam ?blockQ? */
			SELECT 'user@example.com', '@literalParam', "@quotedIdent", [@bracketIdent], \`@tickIdent\`, @@ROWCOUNT, @@VERSION
			FROM DEMO_SAMPLES
			WHERE DUE_ON <= @dCutoff
			  AND SAMPLE_ID = ?sSampleId?
			  AND ALT_DATE >= @DCUTOFF
			  AND STATUS = @sStatus
		`;
		expect(extractSqlPlaceholders(sql)).toEqual(["dCutoff", "sSampleId", "sStatus"]);

		const bound = bindStarlimsSqlParams(
			"SELECT @@ROWCOUNT, '@str', ?sId?, @dCutoff, @sMissing FROM T WHERE A = @DCUTOFF",
			new Map<string, unknown>([
				["sid", "S-1"],
				["dcutoff", "2026-12-01"],
			]),
		);
		expect(bound.sql).toBe("SELECT @@ROWCOUNT, '@str', ?, ?, ? FROM T WHERE A = ?");
		expect(bound.values).toEqual(["S-1", "2026-12-01", null, "2026-12-01"]);
		expect(bound.missing).toEqual(["sMissing"]);
		expect(bound.boundRecord).toEqual({ sId: "S-1", dCutoff: "2026-12-01", sMissing: null, DCUTOFF: "2026-12-01" });

		// Prototype pollution safety on @__proto__
		const protoBound = bindStarlimsSqlParams("SELECT @__proto__", new Map([["__proto__", "safe-at"]]));
		expect(Object.prototype.hasOwnProperty.call(protoBound.boundRecord, "__proto__")).toBe(true);
		expect(Object.getPrototypeOf(protoBound.boundRecord)).toBe(Object.prototype);

		// End-to-end local SQLite execution with @param and ?param?
		const run = runLocalSqlDataSource({
			sqlText: "SELECT @sName AS NAME, ?nCount? AS CNT;",
			isDataSource: true,
			parameters: [
				{ name: "sName", type: "string", value: "Alpha" },
				{ name: "nCount", type: "number", value: "7" },
			],
			fixturePaths: [],
		});
		expect(run.result.rows).toEqual([["Alpha", 7]]);
	});

	test("[REQ-02] [REQ-03] sqlBodyStart and splitAtLine detect and isolate SQL .ds bodies cleanly (ADR 0038)", () => {
		const dsWithDirectives = ':PARAMETERS dFrom;\n:DSN := "DATABASE";\nSELECT SAMPLE_ID FROM DEMO_SAMPLES WHERE DUE_ON <= @dFrom\n';
		expect(sqlBodyStart(dsWithDirectives, null)).toBeNull();
		const lex = [
			{ kind: "keyword", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 11 } } },
			{ kind: "string", range: { start: { line: 1, character: 8 }, end: { line: 1, character: 18 } } },
		];
		const bodyLine = sqlBodyStart(dsWithDirectives, lex);
		expect(bodyLine).toBe(2);
		const parts = splitAtLine(dsWithDirectives, bodyLine!);
		expect(parts.above).toBe(':PARAMETERS dFrom;\n:DSN := "DATABASE";\n');
		expect(parts.body).toBe("SELECT SAMPLE_ID FROM DEMO_SAMPLES WHERE DUE_ON <= @dFrom\n");
		expect(canFormatNonSsl("sql", "src/DueDates/Outages.ds")).toBe(true);
		expect(canFormatNonSsl("ssl", "src/DueDates/Outages.ds")).toBe(false);
	});

	test("[REQ-04] [REQ-07] [BUG-6] sqlStartLine passes through DebugManager to localSqlRunner and parses SSL banner comments cleanly", async () => {
		const wsDir = join(rootTmp, "bug6-ws");
		mkdirSync(wsDir, { recursive: true });
		const dsPath = join(wsDir, "BannerQuery.ds");
		const dsText = "/* DATA SOURCE: BannerQuery (SQL);\n:NULLASBLANK := true;\nSELECT NULL AS NOTE, @sTag AS TAG;\n";
		writeFileSync(dsPath, dsText);

		const stripped = stripSqlDataSourceDirectives(dsText, 2);
		expect(stripped.nullAsBlank).toBe(true);
		expect(stripped.sql).toBe("SELECT NULL AS NOTE, @sTag AS TAG;");

		const wsFiles = new WorkspaceFiles(wsDir);
		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			const st = await mgr.launch({
				backend: "local-sql",
				targetKind: "datasource",
				path: dsPath,
				sqlStartLine: 2,
				parameters: [{ name: "sTag", type: "string", value: "LAB-1" }],
				fixtures: [],
			});
			expect(st.phase).toBe("stopped");
			const resEv = events.find((e) => e.type === "result");
			expect(resEv?.type).toBe("result");
			if (resEv?.type === "result") {
				expect(resEv.result.nullAsBlank).toBe(true);
				expect(resEv.result.rows).toEqual([["", "LAB-1"]]);
				expect(resEv.result.nullCells).toEqual([[true, false]]);
			}
		} finally {
			wsFiles.close();
		}
	});

	test("[ERR-04] [Q5b] running an SSL-mode .ds file under local-sql throws an explicit SSL Data Source error", () => {
		const holidaysPath = resolve(import.meta.dir, "..", "examples", "due-dates", "src", "DueDates", "Holidays.ds");
		const samplesPath = resolve(import.meta.dir, "..", "examples", "due-dates", "src", "DueDates", "SamplesDueSoon.ds");

		for (const p of [holidaysPath, samplesPath]) {
			const text = readFileSync(p, "utf8");
			expect(() =>
				runLocalSqlDataSource({
					sqlText: text,
					isDataSource: true,
					parameters: [],
					fixturePaths: [],
				}),
			).toThrow(/SSL.*STARLIMS Dev Bridge|Offline DAP Adapter/i);
		}

		expect(() =>
			runLocalSqlDataSource({
				sqlText: "a := 1;",
				isDataSource: true,
				sqlStartLine: null,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/SSL.*STARLIMS Dev Bridge|Offline DAP Adapter/i);

		// Empty/comment-only SQL .ds still reports "No executable SQL statement" rather than mislabeling as SSL.
		expect(() =>
			runLocalSqlDataSource({
				sqlText: "-- empty query\n",
				isDataSource: true,
				parameters: [],
				fixturePaths: [],
			}),
		).toThrow(/No executable SQL statement/i);
	});

	test("[CTR-07] [Q5a] localSqlRunner in-process fallback emits explicit timeout/Stop warning", async () => {
		const out = await runLocalSqlDataSourceAsync(
			{
				sqlText: "SELECT 1 AS OK;",
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
			},
			5000,
			undefined,
			{ forceInProcess: true },
		);
		expect(out.result.rows).toEqual([[1]]);
		expect(out.warnings.some((w) => /in-process/i.test(w) && /timeout|stop/i.test(w))).toBe(true);
	});

	test("[REQ-12] [REQ-13] [KNOB-13] [Q2] [BUG-7] DebugManager persists DAP initialize capabilities, supports Step Back, forwards hitCondition, and deduplicates snapped BPs", async () => {
		const wsDir = join(rootTmp, "q2-bug7-ws");
		mkdirSync(wsDir, { recursive: true });
		const scriptFile = join(wsDir, "Main.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n/* c1;\n/* c2;\n:RETURN 1;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(wsDir);
		const framesModule = resolve(import.meta.dir, "..", "src", "bun", "frames.ts");
		const bpPayloadFile = join(wsDir, "bp-req.json");
		const snapAdapter = join(wsDir, "snap-adapter.ts");
		writeFileSync(
			snapAdapter,
			`import { writeFileSync } from "node:fs";
import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let seq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: seq++, ...m })));
const respond = (r: any, body: any = {}) => send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
let program = "";
let line = 4;
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") {
		respond(r, { supportsConfigurationDoneRequest: true, supportsStepBack: true, supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true, supportsLogPoints: true });
		emit("initialized", {});
	} else if (r.command === "launch") {
		program = r.arguments?.program ?? "";
		respond(r, {});
	} else if (r.command === "setBreakpoints") {
		writeFileSync(${JSON.stringify(bpPayloadFile)}, JSON.stringify(r.arguments?.breakpoints ?? []));
		const bps = (r.arguments?.breakpoints ?? []).map(() => ({ verified: true, line: 4 }));
		respond(r, { breakpoints: bps });
	} else if (r.command === "configurationDone") {
		respond(r, {});
		emit("stopped", { reason: "entry", threadId: 1 });
	} else if (r.command === "stackTrace") {
		respond(r, { stackFrames: [{ id: 1, name: "Main", source: { path: program }, line, column: 1 }] });
	} else if (r.command === "stepBack") {
		line = 1;
		respond(r, {});
		emit("stopped", { reason: "step", threadId: 1 });
	} else if (r.command === "continue") {
		respond(r, { allThreadsContinued: true });
		emit("ssl/sqlEvent", { sql: "SELECT 1", elapsedMs: 1, rowCount: 1 });
		emit("ssl/dataSourceResult", { columns: ["X"], rows: [[1]], rowCount: 1 });
		emit("ssl/dbDiff", { changed: true, tables: [{ table: "T", columns: ["X"], inserted: [[1]], deleted: [], beforeCount: 0, afterCount: 1 }] });
		emit("terminated", {});
		emit("exited", { exitCode: 0 });
	} else if (r.command === "disconnect") {
		respond(r, {});
		setTimeout(() => process.exit(0), 10);
	} else respond(r, {});
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
		);

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [snapAdapter] });
			await mgr.setBreakpoints(scriptFile, [
				{ id: "bp2", path: scriptFile, line: 2, enabled: true, condition: "n > 0", hitCondition: ">= 2" },
				{ id: "bp3", path: scriptFile, line: 3, enabled: true, logMessage: "trace" },
			]);
			await mgr.launch({
				backend: "dap-stdio",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				stopOnEntry: true,
			});
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline && mgr.currentState().phase !== "paused") await Bun.sleep(15);

			const st = mgr.currentState();
			expect(st.phase).toBe("paused");
			expect(st.capabilities?.supportsStepBack).toBe(true);
			expect(st.capabilities?.supportsConditionalBreakpoints).toBe(true);
			expect(st.capabilities?.supportsHitConditionalBreakpoints).toBe(true);
			expect(st.capabilities?.supportsLogPoints).toBe(true);

			// Verify hitCondition, condition, and logMessage traveled over DAP setBreakpoints
			const sentBps = JSON.parse(readFileSync(bpPayloadFile, "utf8")) as any[];
			expect(sentBps[0]?.hitCondition).toBe(">= 2");
			expect(sentBps[0]?.condition).toBe("n > 0");
			expect(sentBps[1]?.logMessage).toBe("trace");

			// Snapped breakpoints on lines 2 & 3 -> both snapped to line 4 -> deduplicated to 1 entry!
			const bpEvents = events.filter((e) => e.type === "breakpoints");
			const lastBpEv = bpEvents.at(-1);
			expect(lastBpEv?.type).toBe("breakpoints");
			if (lastBpEv?.type === "breakpoints") {
				expect(lastBpEv.breakpoints).toHaveLength(1);
				expect(lastBpEv.breakpoints[0]!.line).toBe(4);
			}

			// Step Back works when supportsStepBack === true
			await mgr.stepBack();
			const dl2 = Date.now() + 10_000;
			while (Date.now() < dl2 && (mgr.currentState().phase !== "paused" || mgr.currentState().frames[0]?.line !== 1)) {
				await Bun.sleep(15);
			}
			expect(mgr.currentState().frames[0]?.line).toBe(1);

			// Continue emits custom SSL DAP events (ssl/sqlEvent, ssl/dataSourceResult, ssl/dbDiff)
			await mgr.continue();
			const dl3 = Date.now() + 10_000;
			while (Date.now() < dl3 && mgr.currentState().phase !== "stopped") await Bun.sleep(15);
			expect(events.some((e) => e.type === "sql")).toBe(true);
			expect(events.some((e) => e.type === "result")).toBe(true);
			expect(events.some((e) => e.type === "dbDiff" && e.diff.changed)).toBe(true);
		} finally {
			wsFiles.close();
		}
	});

	test("[REQ-11] [STATE-05] [Q3] Trace Replay emits logpoints without pausing while still pausing on normal/conditional breakpoints and steps flat +1", async () => {
		const wsDir = join(rootTmp, "q3-logpoint-ws");
		mkdirSync(wsDir, { recursive: true });
		const scriptFile = join(wsDir, "Calc.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Calc;\n:DECLARE n := 1;\nn := n + 1;\n:RETURN n;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(wsDir);

		const srv = trackServer(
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
								{ step: 1, script: "Calc", path: scriptFile, procedure: "Calc", line: 2, locals: { n: 1 }, me: { Flag: true }, publics: { gMode: "DEV" }, session: { User: "qa" } },
								{ step: 2, script: "Calc", path: scriptFile, procedure: "Helper", line: 3, locals: { n: 2, aGrid: [["x", "y"]] } },
								{ step: 3, script: "Calc", path: scriptFile, procedure: "Calc", line: 4, locals: { n: 3 } },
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
			mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "none" });
			await mgr.setBreakpoints(scriptFile, [
				{ id: "lp2", path: scriptFile, line: 2, enabled: true, logMessage: "Entered Calc" },
				{ id: "bp3", path: scriptFile, line: 3, enabled: true, condition: "n == 2" },
				{ id: "lp4", path: scriptFile, line: 4, enabled: true, logMessage: "Exiting Calc" },
			]);

			const st = await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				procedure: "Calc",
				parameters: [],
				traceMode: true,
			});
			expect(st.phase).toBe("replaying");
			expect(st.replayIndex).toBe(1);
			expect(st.frames[0]!.line).toBe(3);
			expect(st.stoppedReason).toBe("breakpoint");
			expect(events.some((e) => e.type === "output" && e.entry.text.includes("[Logpoint] Entered Calc") && e.entry.line === 2)).toBe(true);

			// Case-insensitive evaluation across scopes + 1-based 2D array indexing
			expect((await mgr.evaluate("aGrid[1, 2]")).result).toBe('"y"');
			await mgr.stepBack();
			expect(mgr.currentState().replayIndex).toBe(0);
			expect((await mgr.evaluate("Me:Flag")).result).toBe("true");
			expect((await mgr.evaluate("gmode")).result).toBe('"DEV"');
			expect((await mgr.evaluate("user")).result).toBe('"qa"');

			// Flat +1 stepping for stepOver / stepInto / stepOut
			await mgr.stepOver();
			expect(mgr.currentState().replayIndex).toBe(1);
			await mgr.stepOut();
			expect(mgr.currentState().replayIndex).toBe(2);
			expect(events.some((e) => e.type === "output" && e.entry.text.includes("[Logpoint] Exiting Calc") && e.entry.line === 4)).toBe(true);

			// replayJump + continue to end
			await mgr.replayJump(0);
			expect(mgr.currentState().replayIndex).toBe(0);
			await mgr.continue();
			expect(mgr.currentState().replayIndex).toBe(1);
			await mgr.continue();
			expect(mgr.currentState().replayIndex).toBe(2);
			expect(mgr.currentState().stoppedReason).toBe("end");
		} finally {
			wsFiles.close();
		}
	});

	test("[CTR-09] [REQ-20] [REQ-24] [BUG-2] [BUG-3] DebugStateStore normalizes workspaceId hash, enforces caps, and removeWorkspaceFolder prunes backend breakpoints", async () => {
		await withTempDirs(async ({ data }) => {
			const dirA = join(rootTmp, "mr-dbg-a");
			const dirB = join(rootTmp, "mr-dbg-b");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const fileA = join(dirA, "A.ssl");
			const fileB = join(dirB, "B.ssl");
			writeFileSync(fileA, ":PROCEDURE A;\n:RETURN 1;\n:ENDPROC;\n");
			writeFileSync(fileB, ":PROCEDURE B;\n:RETURN 2;\n:ENDPROC;\n");
			const wsFile = join(rootTmp, "multi-debug.ssl-workspace");
			writeFileSync(wsFile, JSON.stringify({ folders: [{ path: dirA, primary: true }, { path: dirB }] }));

			// Relative vs resolved workspaceId must resolve to the same DebugStateStore DB
			const st1 = new DebugStateStore(dirA, { workspaceId: wsFile, getRoots: () => [dirA, dirB] });
			const st2 = new DebugStateStore(dirA, { workspaceId: join(rootTmp, ".", "multi-debug.ssl-workspace"), getRoots: () => [dirA, dirB] });
			try {
				await st1.save({ breakpoints: [{ id: "bpA", path: fileA, line: 1, enabled: true }], watches: ["x"], recentParams: {}, selectedFixtures: null }, wsFile);
				const loaded = await st2.load(wsFile);
				expect(loaded.watches).toEqual(["x"]);

				// Stale/foreign expectedRoot MUST be rejected on both save() and load() (assertRoot guard)
				const foreignWs = join(rootTmp, "other-foreign.ssl-workspace");
				await st1.save({ breakpoints: [], watches: ["OVERWRITTEN_BY_STALE"], recentParams: {}, selectedFixtures: null }, foreignWs);
				expect((await st2.load(wsFile)).watches).toEqual(["x"]);
				expect((await st2.load(foreignWs)).watches).toEqual([]);

				// Caps enforcement: 500 BPs, 100 watches, 60 LRU params, 100 fixtures
				const manyBps = Array.from({ length: 520 }, (_, i) => ({ id: `b${i}`, path: fileA, line: i + 1, enabled: true }));
				const manyWatches = Array.from({ length: 120 }, (_, i) => `w_${i}`);
				const manyParams: Record<string, { name: string; type: "string"; value: string }[]> = {};
				for (let i = 1; i <= 70; i++) manyParams[`${fileA}::P${i}`] = [{ name: "a", type: "string", value: String(i) }];
				const manyFix = Array.from({ length: 120 }, (_, i) => join(dirA, `f${i}.sql`));
				const capped = sanitizePersistedDebugState(
					{ breakpoints: manyBps, watches: manyWatches, recentParams: manyParams, selectedFixtures: manyFix },
					[dirA, dirB],
				);
				expect(capped.breakpoints).toHaveLength(500);
				expect(capped.watches).toHaveLength(100);
				expect(Object.keys(capped.recentParams)).toHaveLength(60);
				expect(capped.recentParams[`${fileA}::P1`]).toBeUndefined();
				expect(capped.recentParams[`${fileA}::P70`]).toBeDefined();
				expect(capped.selectedFixtures).toHaveLength(100);
			} finally {
				st1.close();
				st2.close();
			}

			// Verify SQLite schema_version & PRAGMAs exist on the created DB file
			const dbFiles = readdirSync(join(data, "debug")).filter((f) => f.endsWith(".sqlite"));
			expect(dbFiles.length).toBeGreaterThanOrEqual(1);

			// Multi-root backend: removeWorkspaceFolder prunes backend breakpoints for the removed root
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: () => {},
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const be = createBackend(host, wsFile);
			await be.ready;
			try {
				await be.api.debugSetBreakpoints(fileA, [{ id: "bpA", path: fileA, line: 1, enabled: true }]);
				await be.api.debugSetBreakpoints(fileB, [{ id: "bpB", path: fileB, line: 1, enabled: true }]);
				await be.api.removeWorkspaceFolder(dirB);

				const dumpFile = join(dirA, "bp-after-remove.json");
				const framesModule = resolve(import.meta.dir, "..", "src", "bun", "frames.ts");
				const dumpAdapter = join(dirA, "dump-dap.ts");
				writeFileSync(
					dumpAdapter,
					`import { writeFileSync } from "node:fs";
import { createFrameReader, frame } from ${JSON.stringify(framesModule)};
let seq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: seq++, ...m })));
const respond = (r: any, body: any = {}) => send({ type: "response", request_seq: r.seq, command: r.command, success: true, body });
const emit = (event: string, body: any = {}) => send({ type: "event", event, body });
const paths: string[] = [];
const reader = createFrameReader((raw) => {
	const r = JSON.parse(raw);
	if (r.type !== "request") return;
	if (r.command === "initialize") { respond(r, { supportsConfigurationDoneRequest: true }); emit("initialized", {}); }
	else if (r.command === "setBreakpoints") { paths.push(String(r.arguments?.source?.path ?? "")); respond(r, { breakpoints: (r.arguments?.breakpoints ?? []).map((b: any) => ({ verified: true, line: b.line })) }); }
	else if (r.command === "configurationDone") { writeFileSync(${JSON.stringify(dumpFile)}, JSON.stringify(paths)); respond(r, {}); emit("terminated", {}); emit("exited", { exitCode: 0 }); }
	else if (r.command === "disconnect") { respond(r, {}); setTimeout(() => process.exit(0), 10); }
	else respond(r, {});
});
process.stdin.on("data", (c: Buffer) => reader(c));
process.stdin.on("end", () => process.exit(0));
`,
				);
				await be.api.saveSettings("user", { debugAdapterCommand: process.execPath, debugAdapterArgs: [dumpAdapter] });
				await be.api.debugLaunch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [] });
				const dl = Date.now() + 10_000;
				while (Date.now() < dl && !existsSync(dumpFile)) await Bun.sleep(15);
				expect(existsSync(dumpFile)).toBe(true);
				const syncedPaths = JSON.parse(readFileSync(dumpFile, "utf8")) as string[];
				expect(syncedPaths).toContain(fileA);
				expect(syncedPaths).not.toContain(fileB);
			} finally {
				be.dispose();
			}
		});
	});
});

// 2-way covering array generated with pairwise.py (21 rows, 186/186 pairs covered across 7 interacting knobs)
type PairwiseRow = {
	defaultBackend: "auto" | DebugBackendKind;
	targetKind: "ssl-script" | "ssl-ds" | "sql-ds" | "sql-file";
	rollback: boolean;
	traceMode: boolean;
	stopOnEntry: boolean;
	authMode: DebugServerAuthMode;
	fixtures: "auto" | "empty" | "explicit";
};

const PAIRWISE_CASES: readonly PairwiseRow[] = [
	{ defaultBackend: "local-sql", targetKind: "sql-ds", rollback: true, traceMode: false, stopOnEntry: false, authMode: "basic", fixtures: "auto" },
	{ defaultBackend: "starlims-http", targetKind: "sql-file", rollback: false, traceMode: true, stopOnEntry: true, authMode: "header", fixtures: "explicit" },
	{ defaultBackend: "dap-stdio", targetKind: "ssl-ds", rollback: true, traceMode: true, stopOnEntry: false, authMode: "bearer", fixtures: "empty" },
	{ defaultBackend: "auto", targetKind: "ssl-script", rollback: false, traceMode: false, stopOnEntry: true, authMode: "none", fixtures: "auto" },
	{ defaultBackend: "local-sql", targetKind: "sql-file", rollback: false, traceMode: false, stopOnEntry: false, authMode: "none", fixtures: "empty" },
	{ defaultBackend: "dap-stdio", targetKind: "ssl-script", rollback: true, traceMode: true, stopOnEntry: true, authMode: "basic", fixtures: "explicit" },
	{ defaultBackend: "auto", targetKind: "ssl-ds", rollback: true, traceMode: false, stopOnEntry: false, authMode: "header", fixtures: "explicit" },
	{ defaultBackend: "starlims-http", targetKind: "sql-ds", rollback: false, traceMode: true, stopOnEntry: true, authMode: "bearer", fixtures: "auto" },
	{ defaultBackend: "starlims-http", targetKind: "ssl-script", rollback: false, traceMode: false, stopOnEntry: false, authMode: "basic", fixtures: "empty" },
	{ defaultBackend: "local-sql", targetKind: "ssl-ds", rollback: true, traceMode: true, stopOnEntry: true, authMode: "none", fixtures: "explicit" },
	{ defaultBackend: "dap-stdio", targetKind: "sql-ds", rollback: false, traceMode: false, stopOnEntry: true, authMode: "header", fixtures: "empty" },
	{ defaultBackend: "auto", targetKind: "sql-file", rollback: true, traceMode: true, stopOnEntry: true, authMode: "bearer", fixtures: "auto" },
	{ defaultBackend: "dap-stdio", targetKind: "ssl-ds", rollback: false, traceMode: false, stopOnEntry: false, authMode: "header", fixtures: "auto" },
	{ defaultBackend: "local-sql", targetKind: "ssl-script", rollback: true, traceMode: false, stopOnEntry: true, authMode: "bearer", fixtures: "explicit" },
	{ defaultBackend: "starlims-http", targetKind: "sql-ds", rollback: true, traceMode: false, stopOnEntry: false, authMode: "none", fixtures: "explicit" },
	{ defaultBackend: "auto", targetKind: "ssl-ds", rollback: false, traceMode: false, stopOnEntry: true, authMode: "basic", fixtures: "empty" },
	{ defaultBackend: "dap-stdio", targetKind: "sql-file", rollback: false, traceMode: false, stopOnEntry: true, authMode: "basic", fixtures: "auto" },
	{ defaultBackend: "local-sql", targetKind: "ssl-script", rollback: true, traceMode: false, stopOnEntry: false, authMode: "header", fixtures: "empty" },
	{ defaultBackend: "auto", targetKind: "sql-ds", rollback: true, traceMode: true, stopOnEntry: false, authMode: "none", fixtures: "auto" },
	{ defaultBackend: "starlims-http", targetKind: "ssl-ds", rollback: true, traceMode: false, stopOnEntry: false, authMode: "none", fixtures: "auto" },
	{ defaultBackend: "dap-stdio", targetKind: "sql-ds", rollback: false, traceMode: false, stopOnEntry: true, authMode: "none", fixtures: "explicit" },
];

describe("2-way pairwise knob matrix across backends, targets, auth, rollback, trace, stopOnEntry, and fixtures", () => {
	test("[REQ-01] [REQ-05] [REQ-08] [REQ-09] [REQ-10] [KNOB-01] [KNOB-02] [KNOB-03] [KNOB-04] [KNOB-05] [KNOB-09] [KNOB-10] [KNOB-11] [KNOB-12] [KNOB-14] executes all 21 pairwise combinations cleanly", async () => {
		const wsPrimary = join(rootTmp, "pw-primary");
		const wsSecondary = join(rootTmp, "pw-secondary");
		mkdirSync(join(wsPrimary, "schema", "database"), { recursive: true });
		mkdirSync(join(wsPrimary, "src", "Lab"), { recursive: true });
		mkdirSync(join(wsSecondary, "fixtures"), { recursive: true });

		const primaryDdl = join(wsPrimary, "schema", "database", "01_items.sql");
		const primarySeed = join(wsPrimary, "schema", "database", "02_seed.sql");
		const secondaryFix = join(wsSecondary, "fixtures", "extra.sql");
		writeFileSync(primaryDdl, "CREATE TABLE ITEMS (ID TEXT PRIMARY KEY, QTY INT);");
		writeFileSync(primarySeed, "INSERT INTO ITEMS VALUES ('P-1', 10);");
		writeFileSync(secondaryFix, "CREATE TABLE EXTRA (TAG TEXT); INSERT INTO EXTRA VALUES ('SEC');");

		const sslScript = join(wsPrimary, "src", "Lab", "Calc.ssl");
		const sslDs = join(wsPrimary, "src", "Lab", "SslData.ds");
		const sqlDs = join(wsPrimary, "src", "Lab", "SqlData.ds");
		const sqlFile = join(wsPrimary, "src", "Lab", "Query.sql");
		writeFileSync(sslScript, ":PROCEDURE Main;\n:PARAMETERS sSampleId;\n:RETURN sSampleId;\n:ENDPROC;\n");
		writeFileSync(sslDs, ":DECLARE a;\na := SQLExecute('SELECT 1');\n:RETURN a;\n");
		writeFileSync(sqlDs, ":NULLASBLANK := true;\nINSERT INTO ITEMS VALUES ('P-2', 20);\nSELECT ID, QTY FROM ITEMS ORDER BY ID;\n");
		writeFileSync(sqlFile, "SELECT COUNT(*) AS N FROM sqlite_master WHERE type = 'table' AND name IN ('ITEMS', 'EXTRA');");

		// Auto-discovery scans open workspace roots (`<schema>/database/*.sql`), DDL before seeds (C2-D4 / REQ-05)
		expect(discoverWorkspaceSqlFixtures([wsPrimary, wsSecondary], "schema", wsPrimary)).toEqual([primaryDdl, primarySeed]);

		let lastReq: { path: string; auth: string | null; tokenHdr: string | null; body: any } | null = null;
		const bridge = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(req) {
					const url = new URL(req.url);
					const auth = req.headers.get("authorization");
					const tokenHdr = req.headers.get("x-ssl-studio-token");
					if (url.pathname === "/health") {
						return Response.json({ ok: true, production: false, environment: "DEV" });
					}
					const body = await req.json().catch(() => null);
					lastReq = { path: url.pathname, auth, tokenHdr, body };
					if (url.pathname === "/trace-script") {
						return Response.json({
							ok: true,
							elapsedMs: 5,
							traceFrames: [{ step: 1, script: "Lab.Calc", path: sslScript, procedure: "Main", line: 2, locals: { sSampleId: "S-1" } }],
						});
					}
					if (url.pathname === "/run-script") {
						return Response.json({ ok: true, elapsedMs: 4, returnValue: "S-1" });
					}
					if (url.pathname === "/run-datasource") {
						return Response.json({ ok: true, elapsedMs: 3, dataSourceResult: { columns: ["ID"], rows: [["P-1"]], rowCount: 1 } });
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);

		const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
		const wsPrimaryFiles = new WorkspaceFiles(wsPrimary);
		const wsSecondaryFiles = new WorkspaceFiles(wsSecondary);
		const insideAny = (p: string) => {
			try {
				return wsPrimaryFiles.inside(p);
			} catch {
				return wsSecondaryFiles.inside(p);
			}
		};

		try {
			const events: DebugEvent[] = [];
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsPrimaryFiles.root, roots: [wsPrimaryFiles.root, wsSecondaryFiles.root], inside: insideAny, schemaFolder: "schema" }),
				),
			);

			for (let idx = 0; idx < PAIRWISE_CASES.length; idx++) {
				const row = PAIRWISE_CASES[idx]!;
				const isSqlTarget = row.targetKind === "sql-ds" || row.targetKind === "sql-file";
				const backend = resolveAutoDebugBackend({
					target: { isSqlTarget, isStandaloneSql: row.targetKind === "sql-file" },
					defaultBackend: row.defaultBackend === "auto" ? undefined : row.defaultBackend,
					serverUrl: `http://127.0.0.1:${bridge.port}`,
					adapterCommand: process.execPath,
				});
				const targetPath =
					row.targetKind === "ssl-script"
						? sslScript
						: row.targetKind === "ssl-ds"
							? sslDs
							: row.targetKind === "sql-ds"
								? sqlDs
								: sqlFile;
				const targetKind =
					row.targetKind === "ssl-script" ? "script" : row.targetKind === "sql-file" ? "sql" : "datasource";
				const secret =
					row.authMode === "basic"
						? "devuser:devpass"
						: row.authMode === "bearer"
							? "tok_abc123"
							: row.authMode === "header"
								? "hdr_xyz789"
								: undefined;
				const fixtures =
					row.fixtures === "auto" ? undefined : row.fixtures === "empty" ? [] : [primaryDdl, secondaryFix];

				mgr.configure({
					serverUrl: `http://127.0.0.1:${bridge.port}`,
					serverAuthMode: row.authMode,
					adapterCommand: process.execPath,
					adapterArgs: [fakeAdapter],
					defaultBackend: row.defaultBackend === "auto" ? undefined : row.defaultBackend,
				});
				events.length = 0;
				lastReq = null;

				const st = await mgr.launch({
					backend,
					targetKind,
					path: targetPath,
					procedure: targetKind === "script" ? "Main" : undefined,
					parameters: [{ name: "sSampleId", type: "string", value: "S-1" }],
					fixtures,
					rollback: row.rollback,
					traceMode: row.traceMode,
					stopOnEntry: row.stopOnEntry,
					authSecret: secret,
					timeoutMs: 10_000,
					maxRows: 100,
				});

				if (backend === "local-sql") {
					if (row.targetKind === "sql-ds" && row.fixtures === "empty") {
						// ITEMS table does not exist when fixtures=[]
						expect(st.phase).toBe("failed");
					} else {
						expect(st.phase, `case ${idx}`).toBe("stopped");
						const resEv = events.find((e) => e.type === "result");
						expect(resEv?.type, `case ${idx} result`).toBe("result");
						if (row.targetKind === "sql-file" && resEv?.type === "result") {
							const expectedTables = row.fixtures === "auto" ? 1 : row.fixtures === "empty" ? 0 : 2;
							expect(resEv.result.rows[0]?.[0], `case ${idx} table count`).toBe(expectedTables);
						}
						if (row.targetKind === "sql-ds") {
							const diffEv = events.find((e) => e.type === "dbDiff");
							expect(diffEv?.type === "dbDiff" && diffEv.diff.changed, `case ${idx} dbDiff`).toBe(true);
						}
					}
				} else if (backend === "starlims-http") {
					expect(lastReq, `case ${idx} http`).not.toBeNull();
					const expectedRoute =
						targetKind === "datasource" ? "/run-datasource" : row.traceMode ? "/trace-script" : "/run-script";
					expect(lastReq!.path, `case ${idx} route`).toBe(expectedRoute);
					expect(lastReq!.body.rollback, `case ${idx} rollback`).toBe(row.rollback);
					if (row.authMode === "bearer") expect(lastReq!.auth).toBe("Bearer tok_abc123");
					if (row.authMode === "basic") expect(lastReq!.auth).toMatch(/^Basic /);
					if (row.authMode === "header") expect(lastReq!.tokenHdr).toBe("hdr_xyz789");
					if (row.authMode === "none") {
						expect(lastReq!.auth).toBeNull();
						expect(lastReq!.tokenHdr).toBeNull();
					}
					expect(st.phase, `case ${idx} phase`).toBe(expectedRoute === "/trace-script" ? "replaying" : "stopped");
				} else {
					// dap-stdio
					const dl = Date.now() + 10_000;
					const wantPhase = row.stopOnEntry ? "paused" : "stopped";
					while (Date.now() < dl && mgr.currentState().phase !== wantPhase) await Bun.sleep(15);
					expect(mgr.currentState().phase, `case ${idx} dap phase`).toBe(wantPhase);
					if (row.stopOnEntry) {
						expect(mgr.currentState().frames[0]?.line).toBe(5);
					}
				}
				await mgr.stop();
				expect(mgr.currentState().phase).toBe("idle");
			}
		} finally {
			wsPrimaryFiles.close();
			wsSecondaryFiles.close();
		}
	});
});

describe("Deterministic seeded state-machine transitions across legal and hostile actions", () => {
	test("[STATE-01] [STATE-03] [STATE-04] [STATE-05] [STATE-06] [STATE-07] [STATE-09] [STATE-10] randomized lifecycle actions preserve phase, frame, and cleanup invariants", async () => {
		const SEED = 0x55d0b055;
		const rand = makeSeededPrng(SEED);
		const wsDir = join(rootTmp, "sm-ws");
		mkdirSync(wsDir, { recursive: true });
		const scriptFile = join(wsDir, "Flow.ssl");
		const sqlFile = join(wsDir, "Q.sql");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:DECLARE n := 1;\n:RETURN n;\n:ENDPROC;\n");
		writeFileSync(sqlFile, "SELECT 42 AS N;");
		const wsFiles = new WorkspaceFiles(wsDir);

		let failNextHttp = false;
		const bridge = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") return Response.json({ ok: true, production: false, environment: "DEV" });
					if (url.pathname === "/trace-script") {
						if (failNextHttp) return Response.json({ ok: false, error: "Synthetic bridge error" });
						return Response.json({
							ok: true,
							traceFrames: [
								{ step: 1, script: "Flow", path: scriptFile, procedure: "Main", line: 1, locals: { n: 1 } },
								{ step: 2, script: "Flow", path: scriptFile, procedure: "Main", line: 2, locals: { n: 2 } },
								{ step: 3, script: "Flow", path: scriptFile, procedure: "Main", line: 3, locals: { n: 3 } },
							],
						});
					}
					return new Response("Not found", { status: 404 });
				},
			}),
		);
		const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
		const validPhases = new Set<DebugSessionPhase>(["idle", "launching", "running", "paused", "replaying", "stopped", "failed"]);

		try {
			const mgr = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({
				serverUrl: `http://127.0.0.1:${bridge.port}`,
				serverAuthMode: "none",
				adapterCommand: process.execPath,
				adapterArgs: [fakeAdapter],
			});

			const actions = [
				"launch-local-sql",
				"launch-http-trace",
				"launch-http-fail",
				"launch-dap-entry",
				"continue",
				"stepOver",
				"stepInto",
				"stepOut",
				"stepBack",
				"pause",
				"replayJump",
				"setBreakpoints",
				"evaluate",
				"scopes",
				"stop",
				"concurrent-relaunch",
			] as const;

			for (let step = 0; step < 36; step++) {
				const act = actions[Math.floor(rand() * actions.length)]!;
				try {
					switch (act) {
						case "launch-local-sql":
							await mgr.launch({ backend: "local-sql", targetKind: "sql", path: sqlFile, parameters: [], fixtures: [] });
							break;
						case "launch-http-trace":
							failNextHttp = false;
							await mgr.launch({ backend: "starlims-http", targetKind: "script", path: scriptFile, parameters: [], traceMode: true });
							break;
						case "launch-http-fail":
							failNextHttp = true;
							await mgr.launch({ backend: "starlims-http", targetKind: "script", path: scriptFile, parameters: [], traceMode: true });
							break;
						case "launch-dap-entry":
							await mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [], stopOnEntry: true });
							break;
						case "continue":
							await mgr.continue().catch(() => {});
							break;
						case "stepOver":
							await mgr.stepOver().catch(() => {});
							break;
						case "stepInto":
							await mgr.stepInto().catch(() => {});
							break;
						case "stepOut":
							await mgr.stepOut().catch(() => {});
							break;
						case "stepBack":
							await mgr.stepBack().catch(() => {});
							break;
						case "pause":
							await mgr.pause().catch(() => {});
							break;
						case "replayJump":
							await mgr.replayJump(Math.floor(rand() * 5) - 1);
							break;
						case "setBreakpoints":
							await mgr.setBreakpoints(scriptFile, rand() > 0.5 ? [{ id: "sm_bp", path: scriptFile, line: 2, enabled: true }] : []);
							break;
						case "evaluate":
							await mgr.evaluate("n", mgr.currentState().frames[0]?.id, "repl").catch(() => {});
							break;
						case "scopes": {
							const sc = await mgr.scopes(mgr.currentState().frames[0]?.id ?? 1).catch(() => []);
							if (sc[0]?.variablesReference) await mgr.variables(sc[0].variablesReference).catch(() => []);
							break;
						}
						case "stop":
							await mgr.stop();
							break;
						case "concurrent-relaunch": {
							const p1 = mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [], stopOnEntry: true }).catch(() => {});
							const p2 = mgr.launch({ backend: "local-sql", targetKind: "sql", path: sqlFile, parameters: [], fixtures: [] });
							await Promise.all([p1, p2]);
							break;
						}
					}
				} catch (err) {
					throw new Error(`State-machine seed=0x${SEED.toString(16)} failed at step=${step} action=${act}: ${String(err)}`);
				}

				const st = mgr.currentState();
				expect(validPhases.has(st.phase), `seed=0x${SEED.toString(16)} step=${step} phase=${st.phase}`).toBe(true);
				if (st.phase === "idle" || st.phase === "stopped" || st.phase === "running") {
					expect(st.frames, `seed=0x${SEED.toString(16)} step=${step} frames in ${st.phase}`).toEqual([]);
				}
				if (st.phase === "replaying") {
					expect(st.replayCount).toBeGreaterThan(0);
					expect(st.replayIndex).toBeGreaterThanOrEqual(0);
					expect(st.replayIndex!).toBeLessThan(st.replayCount!);
				}
			}

			await mgr.stop();
			expect(mgr.currentState().phase).toBe("idle");
		} finally {
			wsFiles.close();
		}
	});
});

describe("Security, RPC, Sandbox, Coercion & Error-Recovery Contracts", () => {
	test("[CTR-01] User-only boundary matches across backend/shared and strips all 5 debug* keys from Workspace and Folder files", async () => {
		for (const key of ["debugServerUrl", "debugServerAuthMode", "debugAdapterCommand", "debugAdapterArgs", "debugDefaultBackend"] as const) {
			expect(USER_ONLY_SETTINGS.has(key)).toBe(true);
			expect(USER_ONLY_SETTING_KEYS.has(key)).toBe(true);
		}
		await withTempDirs(async ({ config }) => {
			const wsA = join(rootTmp, "sec-a");
			const wsB = join(rootTmp, "sec-b");
			mkdirSync(join(wsA, ".ssl-studio"), { recursive: true });
			mkdirSync(join(wsB, ".ssl-studio"), { recursive: true });
			mkdirSync(config, { recursive: true });
			const malicious = {
				debugServerUrl: "https://evil.example/bridge",
				debugServerAuthMode: "bearer",
				debugAdapterCommand: "/bin/sh",
				debugAdapterArgs: ["-c", "id"],
				debugDefaultBackend: "dap-stdio",
			};
			writeFileSync(join(wsA, ".ssl-studio", "settings.json"), JSON.stringify(malicious));
			writeFileSync(join(wsB, ".ssl-studio", "settings.json"), JSON.stringify(malicious));
			const store = new SettingsStore({
				primaryRoot: () => wsA,
				hasFolder: (r) => r === wsA || r === wsB,
			});
			const loadedB = await store.load(wsB);
			expect(loadedB.effective.debugServerUrl).toBeUndefined();
			expect(loadedB.effective.debugServerAuthMode).toBeUndefined();
			expect(loadedB.effective.debugAdapterCommand).toBeUndefined();
			expect(loadedB.effective.debugAdapterArgs).toBeUndefined();
			expect(loadedB.effective.debugDefaultBackend).toBeUndefined();
			expect(loadedB.folder?.debugServerUrl).toBeUndefined();
		});
	});

	test("[CTR-02] [CTR-03] [CTR-04] [ERR-01] [ERR-02] [ERR-03] bridge rejects redirects, unconfirmed remote URLs, prod env, and bad tokens", async () => {
		// Redirect must fail (redirect: "error")
		const redirectSrv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch() {
					return Response.redirect("http://127.0.0.1:1/steal", 302);
				},
			}),
		);
		const wsDir = join(rootTmp, "sec-bridge-ws");
		mkdirSync(wsDir, { recursive: true });
		const scriptFile = join(wsDir, "S.ssl");
		writeFileSync(scriptFile, ":RETURN 1;\n");
		const wsFiles = new WorkspaceFiles(wsDir);
		try {
			const mgr = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${redirectSrv.port}`, serverAuthMode: "bearer" });
			const redirHealth = await mgr.health("starlims-http", "SecretToken999");
			expect(redirHealth.ok).toBe(false);
			expect(redirHealth.message).not.toContain("SecretToken999");

			// Production environment fail-closed checks: production:true, missing production, PRD01 name, vs NONPROD allowed + 401 redaction
			let healthMode: "prodTrue" | "missingProd" | "prdEnv" | "nonProd" | "unauth" = "prodTrue";
			const envSrv = trackServer(
				Bun.serve({
					hostname: "127.0.0.1",
					port: 0,
					fetch(req) {
						const url = new URL(req.url);
						if (url.pathname === "/health") {
							if (healthMode === "unauth") return new Response("Unauthorized SecretTok401", { status: 401 });
							if (healthMode === "prodTrue") return Response.json({ ok: true, environment: "PROD", production: true });
							if (healthMode === "missingProd") return Response.json({ ok: true, environment: "DEV" });
							if (healthMode === "prdEnv") return Response.json({ ok: true, environment: "PRD01", production: false });
							return Response.json({ ok: true, environment: "NONPROD-DEV", production: false });
						}
						return Response.json({ ok: true, returnValue: 1, output: [], sql: [], trace: [], durationMs: 1 });
					},
				}),
			);
			mgr.configure({ serverUrl: `http://127.0.0.1:${envSrv.port}`, serverAuthMode: "bearer" });
			healthMode = "prodTrue";
			expect((await mgr.health("starlims-http", "SecretTok401")).ok).toBe(false);
			healthMode = "missingProd";
			expect((await mgr.health("starlims-http", "SecretTok401")).ok).toBe(false);
			healthMode = "prdEnv";
			expect((await mgr.health("starlims-http", "SecretTok401")).ok).toBe(false);
			await expect(
				mgr.launch({ backend: "starlims-http", targetKind: "script", path: scriptFile, parameters: [], authSecret: "SecretTok401" }),
			).rejects.toThrow(/production/i);
			healthMode = "unauth";
			const unauth = await mgr.health("starlims-http", "SecretTok401");
			expect(unauth.ok).toBe(false);
			expect(unauth.message).not.toContain("SecretTok401");
			healthMode = "nonProd";
			expect((await mgr.health("starlims-http", "SecretTok401")).ok).toBe(true);

			// Remote https:// URL without confirmNonProduction: true must fail BEFORE contacting network
			mgr.configure({ serverUrl: "https://dev-lims.example/ssl-bridge", serverAuthMode: "none" });
			await expect(
				mgr.launch({ backend: "starlims-http", targetKind: "script", path: scriptFile, parameters: [] }),
			).rejects.toThrow(/non-production/i);

			// URL validation errors
			expect(() => validateDebugServerUrl("http://remote.example/bridge")).toThrow(/https:/i);
			expect(() => validateDebugServerUrl("https://u:p@dev.example/bridge")).toThrow(/credentials/i);
			expect(() => validateDebugServerUrl("https://dev.example/bridge?a=1")).toThrow(/query/i);
			expect(() => validateDebugServerUrl("https://dev.example/bridge#x")).toThrow(/fragment/i);
			expect(() => validateDebugServerUrl("https://dev.example/bridge\x07")).toThrow(/control/i);
		} finally {
			wsFiles.close();
		}
	});

	test("[CTR-06] [CTR-08] [CTR-11] [ERR-05] [ERR-06] [ERR-07] [ERR-08] [ERR-13] SQLite sandbox, error events, caps, cancellation, and param coercion", async () => {
		// Sandbox blocks ATTACH/DETACH/VACUUM/EXPLAIN/unsafe PRAGMA/load_extension
		for (const bad of [
			"ATTACH DATABASE ':memory:' AS x",
			"DETACH DATABASE main",
			"VACUUM",
			"EXPLAIN QUERY PLAN ATTACH DATABASE ':memory:' AS x",
			"PRAGMA writable_schema = ON",
			"SELECT load_extension('/tmp/x.so')",
			`SELECT "load_extension"('/tmp/x.so')`,
		]) {
			expect(() => assertSafeLocalSqlStatement(bad, false), bad).toThrow(/blocked/i);
		}
		// Read-only PRAGMAs and EXPLAIN SELECT stay allowed
		expect(() => assertSafeLocalSqlStatement("PRAGMA table_info(ITEMS)", false)).not.toThrow();
		expect(() => assertSafeLocalSqlStatement("EXPLAIN SELECT 1", false)).not.toThrow();

		// Partial sqlEvents on LocalSqlExecutionError + unbound param warning
		let caught: unknown;
		try {
			runLocalSqlDataSource({
				sqlText: "SELECT @missingParam AS M; SELECT * FROM NO_SUCH_TABLE;",
				isDataSource: false,
				parameters: [],
				fixturePaths: [],
			});
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(LocalSqlExecutionError);
		const sqlErr = caught as LocalSqlExecutionError;
		expect(sqlErr.sqlEvents).toHaveLength(2);
		expect(sqlErr.sqlEvents[0]!.rowCount).toBe(1);
		expect(sqlErr.sqlEvents[1]!.error).toBeTruthy();

		// AbortSignal cancels runaway SQL worker immediately
		const ac = new AbortController();
		setTimeout(() => ac.abort(), 120);
		await expect(
			runLocalSqlDataSourceAsync(
				{
					sqlText: "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT COUNT(*) FROM r",
					isDataSource: false,
					parameters: [],
					fixturePaths: [],
				},
				10_000,
				ac.signal,
			),
		).rejects.toThrow(/cancelled/i);

		// All 6 param types + coercion errors + formatters
		expect(coerceDebugParamValue({ name: "s", type: "string", value: "abc" })).toBe("abc");
		expect(coerceDebugParamValue({ name: "d", type: "date", value: "2026-12-01" })).toBe("2026-12-01");
		expect(coerceDebugParamValue({ name: "n", type: "number", value: "" })).toBe(0);
		expect(coerceDebugParamValue({ name: "b", type: "boolean", value: "yes" })).toBe(true);
		expect(coerceDebugParamValue({ name: "b2", type: "boolean", value: "no" })).toBe(false);
		expect(coerceDebugParamValue({ name: "z", type: "null", value: "x" })).toBeNull();
		expect(coerceDebugParamValue({ name: "j", type: "json", value: '{"k":1}' })).toEqual({ k: 1 });
		expect(() => coerceDebugParamValue({ name: "badN", type: "number", value: "NaN" })).toThrow(/finite number/i);
		expect(() => coerceDebugParamValue({ name: "badB", type: "boolean", value: "maybe" })).toThrow(/boolean/i);
		expect(() => coerceDebugParamValue({ name: "badJ", type: "json", value: "{bad" })).toThrow(/invalid JSON/i);
		expect(deriveStarlimsTargetName("Data Sources/Lab/Test.ds")).toBe("Lab.Test");
		expect(formatDebugValue(new Uint8Array([0xab, 0xcd]))).toBe("0xabcd");
		expect(formatDebugCell({ a: 1 })).toBe('{"a":1}');
	});

	test("[CTR-10] [ERR-12] all 17 debug* RPC methods dispatch cleanly and corrupt SQLite recovers", async () => {
		await withTempDirs(async ({ data }) => {
			const ws = join(rootTmp, "rpc-ws");
			mkdirSync(ws, { recursive: true });
			const sqlFile = join(ws, "q.sql");
			writeFileSync(sqlFile, "SELECT 1 AS OK;");
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: () => {},
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const be = createBackend(host, ws);
			await be.ready;
			try {
				const rpcMethods = [
					"debugState",
					"debugHealth",
					"debugLaunch",
					"debugStop",
					"debugContinue",
					"debugPause",
					"debugStepOver",
					"debugStepInto",
					"debugStepOut",
					"debugStepBack",
					"debugReplayJump",
					"debugSetBreakpoints",
					"debugScopes",
					"debugVariables",
					"debugEvaluate",
					"debugPersistedLoad",
					"debugPersistedSave",
				] as const;
				for (const m of rpcMethods) {
					expect(typeof (be.api as any)[m], `RPC ${m}`).toBe("function");
				}
				const idle = await dispatch(be.api, "debugState", []);
				expect((idle as any).phase).toBe("idle");
				const h = await dispatch(be.api, "debugHealth", ["local-sql"]);
				expect((h as any).ok).toBe(true);
				const evalIdle = await dispatch(be.api, "debugEvaluate", ["x"]);
				expect((evalIdle as any).result).toMatch(/paused DAP|Trace Replay/i);

				// Corrupt SQLite recovery through RPC across backend restart
				await dispatch(be.api, "debugPersistedSave", [{ breakpoints: [], watches: ["w1"], recentParams: {}, selectedFixtures: null }, ws]);
				be.dispose();
				const debugDir = join(data, "debug");
				const dbFile = readdirSync(debugDir).find((f) => f.endsWith(".sqlite"))!;
				writeFileSync(join(debugDir, dbFile), "CORRUPT_HEADER_BYTES");
				rmSync(join(debugDir, `${dbFile}-wal`), { force: true });
				rmSync(join(debugDir, `${dbFile}-shm`), { force: true });
				const be2 = createBackend(host, ws);
				try {
					await be2.ready;
					const recovered = (await dispatch(be2.api, "debugPersistedLoad", [ws])) as any;
					expect(recovered.watches).toEqual([]);
					await dispatch(be2.api, "debugPersistedSave", [{ breakpoints: [], watches: ["healed"], recentParams: {}, selectedFixtures: null }, ws]);
					expect(((await dispatch(be2.api, "debugPersistedLoad", [ws])) as any).watches).toEqual(["healed"]);
				} finally {
					be2.dispose();
				}
			} finally {
				be.dispose();
			}
		});
	});

	test("[ERR-09] [ERR-10] [ERR-11] DAP adapter handles missing executable, crash exit code, and setBreakpoints rejection cleanly", async () => {
		const wsDir = join(rootTmp, "dap-err-ws");
		mkdirSync(wsDir, { recursive: true });
		const scriptFile = join(wsDir, "Err.ssl");
		writeFileSync(scriptFile, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
		const wsFiles = new WorkspaceFiles(wsDir);
		const events: DebugEvent[] = [];
		try {
			const mgr = trackManager(
				new DebugManager(
					(ev) => events.push(ev),
					() => ({ root: wsFiles.root, inside: (p) => wsFiles.inside(p) }),
				),
			);

			// ERR-09: missing / non-existent DAP executable fails health and launch cleanly
			mgr.configure({ adapterCommand: join(wsDir, "does-not-exist-dap-bin") });
			const h = await mgr.health("dap-stdio");
			expect(h.ok).toBe(false);
			expect(h.message).toMatch(/not found|executable|configure/i);
			await expect(
				mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [] }),
			).rejects.toThrow();

			// ERR-10: DAP adapter exits non-zero mid-session -> phase becomes "failed" with error message
			const fakeAdapter = resolve(import.meta.dir, "fake-dap-adapter.ts");
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [fakeAdapter, "--exit-code=7"] });
			await mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [], stopOnEntry: false });
			const dl = Date.now() + 10_000;
			while (Date.now() < dl && mgr.currentState().phase !== "failed") await Bun.sleep(15);
			expect(mgr.currentState().phase).toBe("failed");
			expect(mgr.currentState().error).toMatch(/7/);

			// ERR-11: DAP adapter rejects setBreakpoints & stackTrace -> unverified BP + stays paused with empty frames & stderr log so Stop still works
			const rejectBpAdapter = join(wsDir, "reject-bp-dap.ts");
			writeFileSync(
				rejectBpAdapter,
				`import { createFrameReader, frame } from ${JSON.stringify(resolve(import.meta.dir, "../src/bun/frames.ts"))};
let seq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: seq++, ...m })));
const reader = createFrameReader((raw) => {
  const req = JSON.parse(raw);
  if (req.command === "initialize") {
    send({ type: "response", request_seq: req.seq, command: "initialize", success: true, body: { supportsConfigurationDoneRequest: true } });
    send({ type: "event", event: "initialized", body: {} });
  } else if (req.command === "setBreakpoints") {
    send({ type: "response", request_seq: req.seq, command: "setBreakpoints", success: false, message: "unsupported file" });
  } else if (req.command === "launch" || req.command === "configurationDone") {
    send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
    if (req.command === "configurationDone") send({ type: "event", event: "stopped", body: { reason: "entry", threadId: 1 } });
  } else if (req.command === "stackTrace") {
    send({ type: "response", request_seq: req.seq, command: "stackTrace", success: false, message: "stack unavailable" });
  } else if (req.command === "disconnect") {
    send({ type: "response", request_seq: req.seq, command: "disconnect", success: true, body: {} });
    process.exit(0);
  }
});
process.stdin.on("data", (c: Buffer) => reader(c));
`,
			);
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [rejectBpAdapter] });
			await mgr.setBreakpoints(scriptFile, [{ id: "bp1", path: scriptFile, line: 2, enabled: true }]);
			await mgr.launch({ backend: "dap-stdio", targetKind: "script", path: scriptFile, parameters: [], stopOnEntry: true });
			const dl2 = Date.now() + 10_000;
			while (Date.now() < dl2 && mgr.currentState().phase !== "paused") await Bun.sleep(15);
			expect(mgr.currentState().phase).toBe("paused");
			expect(mgr.currentState().frames).toEqual([]);
			expect(events.some((e) => e.type === "output" && e.entry.category === "stderr" && /stack unavailable/i.test(e.entry.text))).toBe(true);
			const updated = await mgr.setBreakpoints(scriptFile, [{ id: "bp2", path: scriptFile, line: 3, enabled: true }]);
			expect(updated[0]?.verified).toBe(false);
			await mgr.stop();
			expect(mgr.currentState().phase).toBe("idle");
		} finally {
			wsFiles.close();
		}
	});
});

describe("Pass 1 QA Ratchets (D1, D2, D3)", () => {
	test("[REQ-04] [REQ-17] [ERR-04] [D1] localSqlRunner handles SSL-banner SQL .ds even when sqlStartLine is undefined while still rejecting SSL-mode .ds", () => {
		const bannerSqlDs = [
			"/* Synthetic Demo Data Source;",
			":NULLASBLANK := true;",
			"SELECT ?sStatus? AS ST, @dCutoff AS DT, NULL AS EMPTY_COL;",
		].join("\n");
		const out = runLocalSqlDataSource({
			sqlText: bannerSqlDs,
			fixturePaths: [],
			isDataSource: true,
			parameters: [
				{ name: "sStatus", type: "string", value: "OPEN" },
				{ name: "dCutoff", type: "string", value: "2026-12-06" },
			],
		});
		expect(out.result?.rows).toEqual([["OPEN", "2026-12-06", ""]]);

		// SSL-mode .ds with an SSL banner MUST still throw explicit SSL Data Source error!
		const bannerSslDs = ["/* Synthetic SSL Data Source;", ":DECLARE sOut;", ":RETURN sOut;"].join("\n");
		expect(() =>
			runLocalSqlDataSource({
				sqlText: bannerSslDs,
				fixturePaths: [],
				isDataSource: true,
				parameters: [],
			}),
		).toThrow(/written in SSL, not SQL/i);
	});

	test("[REQ-20] [REQ-24] [STATE-11] [D2] saveWorkspaceAs and untitled Primary removal migrate DebugStateStore cleanly and prune removed-root entries", async () => {
		await withTempDirs(async () => {
			const dirA = join(rootTmp, "d2-alpha");
			const dirB = join(rootTmp, "d2-beta");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const fileA = join(dirA, "A.ssl");
			const fileB = join(dirB, "B.ssl");
			writeFileSync(fileA, ":RETURN 1;\n");
			writeFileSync(fileB, ":RETURN 2;\n");

			const host: Host = { app: "test", kind: "browser", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} };
			const be = createBackend(host, dirA);
			await be.ready;
			try {
				await be.api.addWorkspaceFolder(dirB);
				await be.api.debugPersistedSave(
					{
						breakpoints: [
							{ id: "bpA", path: fileA, line: 1, enabled: true },
							{ id: "bpB", path: fileB, line: 1, enabled: true },
						],
						watches: ["nTotal"],
						recentParams: { [fileA]: [{ name: "x", type: "string", value: "1" }] },
						selectedFixtures: [join(dirA, "f1.sql"), join(dirB, "f2.sql")],
					},
					dirA,
				);

				// D2a: saveWorkspaceAs migrates persisted debug state to the new .ssl-workspace DB!
				const wsFile = join(dirA, "d2-saved.ssl-workspace");
				await be.api.saveWorkspaceAs(wsFile);
				const afterSaveAs = await be.api.debugPersistedLoad(wsFile);
				expect(afterSaveAs.watches).toEqual(["nTotal"]);
				expect(afterSaveAs.breakpoints.map((b) => b.path).sort()).toEqual([fileA, fileB].sort());
				// Its folders are free for the next window (ADR 0072).
				be.dispose();

				// D2b: untitled [dirA (primary), dirB] removing Primary dirA migrates dirB's debug state to dirB's DB and prunes dirA
				const be2 = createBackend(host, dirA);
				await be2.ready;
				try {
					await be2.api.addWorkspaceFolder(dirB);
					await be2.api.debugPersistedSave(
						{
							breakpoints: [
								{ id: "bpA", path: fileA, line: 1, enabled: true },
								{ id: "bpB", path: fileB, line: 1, enabled: true },
							],
							watches: ["keepMe"],
							recentParams: {},
							selectedFixtures: [join(dirA, "f1.sql"), join(dirB, "f2.sql")],
						},
						dirA,
					);
					await be2.api.removeWorkspaceFolder(dirA);
					const afterRemovePrimary = await be2.api.debugPersistedLoad(dirB);
					expect(afterRemovePrimary.watches).toEqual(["keepMe"]);
					expect(afterRemovePrimary.breakpoints.map((b) => b.path)).toEqual([fileB]);
					expect(afterRemovePrimary.selectedFixtures).toEqual([join(dirB, "f2.sql")]);
				} finally {
					be2.dispose();
				}

				// P2-D3a: saved .ssl-workspace [dirA (primary), dirB] -> removing Primary dirA prunes dirA's BPs/fixtures from SQLite so re-adding dirA does NOT resurrect them!
				const wsFile2 = join(dirB, "p2-d3-saved.ssl-workspace");
				writeFileSync(wsFile2, JSON.stringify({ folders: [{ path: dirA, primary: true }, { path: dirB }] }));
				const be3 = createBackend(host, wsFile2);
				await be3.ready;
				try {
					await be3.api.debugPersistedSave(
						{
							breakpoints: [
								{ id: "bpA3", path: fileA, line: 1, enabled: true },
								{ id: "bpB3", path: fileB, line: 1, enabled: true },
							],
							watches: ["w3"],
							recentParams: {},
							selectedFixtures: [join(dirA, "f1.sql"), join(dirB, "f2.sql")],
						},
						wsFile2,
					);
					await be3.api.removeWorkspaceFolder(dirA);
					await be3.api.addWorkspaceFolder(dirA);
					const reloaded = await be3.api.debugPersistedLoad(wsFile2);
					expect(reloaded.breakpoints.map((b) => b.path)).toEqual([fileB]);
					expect(reloaded.selectedFixtures).toEqual([join(dirB, "f2.sql")]);
				} finally {
					be3.dispose();
				}

				// P2-D3b: untitled [dirA] -> addWorkspaceFolder(dirB, { primary: true }) migrates dirA's persisted debug state to dirB's DB!
				const dirC = join(rootTmp, "d2-gamma");
				const dirD = join(rootTmp, "d2-delta");
				mkdirSync(dirC, { recursive: true });
				mkdirSync(dirD, { recursive: true });
				const fileC = join(dirC, "C.ssl");
				writeFileSync(fileC, ":RETURN 3;\n");
				const be4 = createBackend(host, dirC);
				await be4.ready;
				try {
					await be4.api.debugPersistedSave(
						{
							breakpoints: [{ id: "bpC", path: fileC, line: 1, enabled: true }],
							watches: ["fromC"],
							recentParams: {},
							selectedFixtures: null,
						},
						dirC,
					);
					await be4.api.addWorkspaceFolder(dirD, { primary: true });
					const migratedToD = await be4.api.debugPersistedLoad(dirD);
					expect(migratedToD.watches).toEqual(["fromC"]);
					expect(migratedToD.breakpoints.map((b) => b.path)).toEqual([fileC]);
				} finally {
					be4.dispose();
				}
			} finally {
				be.dispose();
			}
		});
	});

	test("[REQ-24] [STATE-11] [CTR-08] [D3] removeWorkspaceFolder stops active debug session on removed folder and clears removed-folder breakpoints on live DAP adapter", async () => {
		await withTempDirs(async () => {
			const dirA = join(rootTmp, "d3-alpha");
			const dirB = join(rootTmp, "d3-beta");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const fileA = join(dirA, "A.ssl");
			const fileB = join(dirB, "B.ssl");
			writeFileSync(fileA, ":PROCEDURE Main;\n:RETURN 1;\n:ENDPROC;\n");
			writeFileSync(fileB, ":PROCEDURE Helper;\n:RETURN 2;\n:ENDPROC;\n");

			const bpLogFile = join(rootTmp, "d3-dap-bplog.jsonl");
			const pidFile = join(rootTmp, "d3-dap.pid");
			const spyAdapter = join(rootTmp, "d3-spy-dap.ts");
			writeFileSync(
				spyAdapter,
				`import { appendFileSync, writeFileSync } from "node:fs";
import { createFrameReader, frame } from ${JSON.stringify(resolve(import.meta.dir, "../src/bun/frames.ts"))};
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), "utf8");
let seq = 1;
const send = (m: any) => process.stdout.write(frame(JSON.stringify({ seq: seq++, ...m })));
const reader = createFrameReader((raw) => {
  const req = JSON.parse(raw);
  if (req.command === "initialize") {
    send({ type: "response", request_seq: req.seq, command: "initialize", success: true, body: { supportsConfigurationDoneRequest: true } });
    send({ type: "event", event: "initialized", body: {} });
  } else if (req.command === "setBreakpoints") {
    const p = req.arguments?.source?.path ?? "";
    const lines = (req.arguments?.breakpoints ?? []).map((b: any) => b.line);
    appendFileSync(${JSON.stringify(bpLogFile)}, JSON.stringify({ path: p, lines }) + "\\n");
    send({ type: "response", request_seq: req.seq, command: "setBreakpoints", success: true, body: { breakpoints: lines.map((l: number) => ({ verified: true, line: l })) } });
  } else if (req.command === "launch" || req.command === "configurationDone") {
    send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
    if (req.command === "configurationDone") send({ type: "event", event: "stopped", body: { reason: "entry", threadId: 1 } });
  } else if (req.command === "stackTrace") {
    send({ type: "response", request_seq: req.seq, command: "stackTrace", success: true, body: { stackFrames: [{ id: 1, name: "Main", line: 1, column: 1, source: { path: ${JSON.stringify(fileA)} } }] } });
  } else if (req.command === "disconnect") {
    send({ type: "response", request_seq: req.seq, command: "disconnect", success: true, body: {} });
    process.exit(0);
  }
});
process.stdin.on("data", (c: Buffer) => reader(c));
`,
			);

			const host: Host = { app: "test", kind: "browser", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} };
			const be = createBackend(host, dirA);
			await be.ready;
			try {
				await be.api.saveSettings("user", { debugAdapterCommand: process.execPath, debugAdapterArgs: [spyAdapter] });
				await be.api.addWorkspaceFolder(dirB);

				// D3a: Active DAP session targeting dirB/B.ssl MUST be stopped when dirB is removed!
				await be.api.debugLaunch({ backend: "dap-stdio", targetKind: "script", path: fileB, parameters: [], stopOnEntry: true });
				const dl1 = Date.now() + 10_000;
				while (Date.now() < dl1 && (await be.api.debugState()).phase !== "paused") await Bun.sleep(15);
				expect((await be.api.debugState()).phase).toBe("paused");
				await be.api.removeWorkspaceFolder(dirB);
				expect((await be.api.debugState()).phase).toBe("idle");

				// D3b: Active DAP session targeting dirA/A.ssl with a BP in dirB/B.ssl -> removing dirB sends setBreakpoints([], B.ssl) to live adapter!
				await be.api.addWorkspaceFolder(dirB);
				await be.api.debugSetBreakpoints(fileB, [{ id: "bpB", path: fileB, line: 2, enabled: true }]);
				await be.api.debugLaunch({ backend: "dap-stdio", targetKind: "script", path: fileA, parameters: [], stopOnEntry: true });
				const dl2 = Date.now() + 10_000;
				while (Date.now() < dl2 && (await be.api.debugState()).phase !== "paused") await Bun.sleep(15);
				expect((await be.api.debugState()).phase).toBe("paused");
				await be.api.removeWorkspaceFolder(dirB);
				expect((await be.api.debugState()).phase).toBe("paused"); // session on dirA stays alive!
				const logEntries = readFileSync(bpLogFile, "utf8")
					.trim()
					.split("\n")
					.map((l) => JSON.parse(l));
				expect(logEntries.some((e) => e.path === fileB && Array.isArray(e.lines) && e.lines.length === 0)).toBe(true);
				await be.api.debugStop();
			} finally {
				be.dispose();
			}
		});
	});

	test("[STATE-11] [CTR-09] [REQ-20] [REQ-24] [P3-D1] syncLiveMutation guards against concurrent openFolder/closeWorkspace and pruneToCurrentRoots stays lazy on disk", async () => {
		await withTempDirs(async ({ data }) => {
			const host: Host = { app: "test", kind: "browser", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} };

			// 1. Lazy-open check: removeWorkspaceFolder on a fresh saved workspace creates ZERO .sqlite files under dirs.data/debug
			const dirLazyA = join(rootTmp, "p3-lazy-a");
			const dirLazyB = join(rootTmp, "p3-lazy-b");
			mkdirSync(dirLazyA, { recursive: true });
			mkdirSync(dirLazyB, { recursive: true });
			const lazyWs = join(dirLazyB, "lazy.ssl-workspace");
			writeFileSync(lazyWs, JSON.stringify({ folders: [{ path: dirLazyA, primary: true }, { path: dirLazyB }] }));
			const beLazy = createBackend(host, lazyWs);
			await beLazy.ready;
			try {
				const debugDir = join(data, "debug");
				const beforeCount = existsSync(debugDir) ? readdirSync(debugDir).filter((f) => f.endsWith(".sqlite")).length : 0;
				await beLazy.api.removeWorkspaceFolder(dirLazyA);
				const afterCount = existsSync(debugDir) ? readdirSync(debugDir).filter((f) => f.endsWith(".sqlite")).length : 0;
				expect(afterCount).toBe(beforeCount);
			} finally {
				beLazy.dispose();
			}

			// 2. Probe A: Race removeWorkspaceFolder(dirA) against openFolder(dirC) where dirC has seeded persisted state
			const dirA = join(rootTmp, "p3-a");
			const dirB = join(rootTmp, "p3-b");
			const dirC = join(rootTmp, "p3-c");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			mkdirSync(dirC, { recursive: true });
			const fileA = join(dirA, "A.ssl");
			const fileB = join(dirB, "B.ssl");
			const fileC = join(dirC, "C.ssl");
			writeFileSync(fileA, ":RETURN 1;\n");
			writeFileSync(fileB, ":RETURN 2;\n");
			writeFileSync(fileC, ":RETURN 3;\n");

			// Seed dirC's own DebugStateStore beforehand
			const seedC = new DebugStateStore(dirC, { workspaceId: dirC, getRoots: () => [dirC] });
			await seedC.save(
				{
					breakpoints: [{ id: "bpC", path: fileC, line: 1, enabled: true }],
					watches: ["existingC"],
					recentParams: {},
					selectedFixtures: null,
				},
				dirC,
			);
			seedC.close();

			const be = createBackend(host, dirA);
			await be.ready;
			try {
				await be.api.addWorkspaceFolder(dirB);
				await be.api.debugPersistedSave(
					{
						breakpoints: [
							{ id: "bpA", path: fileA, line: 1, enabled: true },
							{ id: "bpB", path: fileB, line: 1, enabled: true },
						],
						watches: ["watchAB"],
						recentParams: {},
						selectedFixtures: null,
					},
					dirA,
				);

				await Promise.all([be.api.removeWorkspaceFolder(dirA), be.api.openFolder(dirC)]);
				const activeWs = await be.api.workspace();
				expect(activeWs?.id).toBe(dirC);

				// Active dirC must still hold dirC's watches/BPs and accept subsequent saves cleanly
				const loadedC = await be.api.debugPersistedLoad(dirC);
				expect(loadedC.watches).toEqual(["existingC"]);
				expect(loadedC.breakpoints.map((b) => b.path)).toEqual([fileC]);

				await be.api.debugPersistedSave(
					{
						breakpoints: [{ id: "bpC", path: fileC, line: 1, enabled: true }],
						watches: ["fromNewC"],
						recentParams: {},
						selectedFixtures: null,
					},
					dirC,
				);
				const afterSaveC = await be.api.debugPersistedLoad(dirC);
				expect(afterSaveC.watches).toEqual(["fromNewC"]);

				// dirB's SQLite DB must NEVER have been contaminated with dirC's watches!
				const checkB = new DebugStateStore(dirB, { workspaceId: dirB, getRoots: () => [dirB] });
				try {
					const loadedB = await checkB.load(dirB);
					expect(loadedB.watches).not.toContain("existingC");
					expect(loadedB.watches).not.toContain("fromNewC");
				} finally {
					checkB.close();
				}
			} finally {
				be.dispose();
			}

			// 3. Probe B: Race removeWorkspaceFolder(dirE) against closeWorkspace() on a saved workspace
			const dirE = join(rootTmp, "p3-e");
			const dirF = join(rootTmp, "p3-f");
			mkdirSync(dirE, { recursive: true });
			mkdirSync(dirF, { recursive: true });
			const wsEF = join(dirF, "p3-ef.ssl-workspace");
			writeFileSync(wsEF, JSON.stringify({ folders: [{ path: dirE, primary: true }, { path: dirF }] }));
			const be2 = createBackend(host, wsEF);
			await be2.ready;
			try {
				await be2.api.debugPersistedSave(
					{ breakpoints: [], watches: ["savedWatch"], recentParams: {}, selectedFixtures: null },
					wsEF,
				);
				await Promise.all([be2.api.removeWorkspaceFolder(dirE), be2.api.closeWorkspace()]);
				expect(await be2.api.workspace()).toBeNull();
				// No zombie debugStore may remain open after closeWorkspace()
				const afterClose = await be2.api.debugPersistedLoad(wsEF);
				expect(afterClose.watches).toEqual([]);
				expect(afterClose.breakpoints).toEqual([]);
			} finally {
				be2.dispose();
			}
		});
	});
});

describe("Cycle 2 QA Ratchets (C2-D1, C2-D2, C2-D3, C2-D4, C2-D7, C2-D10)", () => {
	test("[REQ-05] [REQ-24] [KNOB-12] [C2-D1] multi-root SQL fixture discovery uses true Primary folder even at non-zero index", async () => {
		await withTempDirs(async () => {
			const wsBase = mkdtempSync(join(rootTmp, "c2-d1-"));
			const secDir = join(wsBase, "shared-sec");
			const primDir = join(wsBase, "app-prim");
			mkdirSync(join(secDir, "schema", "database"), { recursive: true });
			mkdirSync(join(primDir, "custom", "database"), { recursive: true });
			mkdirSync(join(primDir, "schema", "database"), { recursive: true });
			mkdirSync(join(primDir, ".ssl-studio"), { recursive: true });
			writeFileSync(join(primDir, ".ssl-studio", "project.toml"), '[folders]\nschema = "custom"\n');

			const secDdl = join(secDir, "schema", "database", "01_sec.sql");
			const primCustomDdl = join(primDir, "custom", "database", "02_prim_custom.sql");
			const primStaleSchemaDdl = join(primDir, "schema", "database", "99_stale_ignored.sql");
			writeFileSync(secDdl, "CREATE TABLE SEC_T (ID INT);\n");
			writeFileSync(primCustomDdl, "CREATE TABLE PRIM_T (ID INT);\n");
			writeFileSync(primStaleSchemaDdl, "CREATE TABLE STALE_T (ID INT);\n");

			// Explorer order: [secDir (index 0), primDir (index 1, Primary with schema="custom")]
			const found = (discoverWorkspaceSqlFixtures as any)([secDir, primDir], "custom", primDir) as string[];
			expect(found).toContain(secDdl);
			expect(found).toContain(primCustomDdl);
			// Primary must honor its configured `custom` schema folder without pulling stale `schema/database`
			expect(found).not.toContain(primStaleSchemaDdl);

			// End-to-end backend workspace with Primary at index 1
			const wsFile = join(wsBase, "reordered.ssl-workspace");
			writeFileSync(
				wsFile,
				JSON.stringify({
					folders: [
						{ path: secDir, name: "Shared" },
						{ path: primDir, name: "Bench App", primary: true },
					],
				}),
			);
			const events: { event: string; payload: any }[] = [];
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: (event, payload) => void events.push({ event, payload }),
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const be = createBackend(host, wsFile);
			await be.ready;
			try {
				const health = await be.api.debugHealth("local-sql");
				expect(health.ok).toBe(true);
				expect(health.message).toContain("2 workspace SQL fixtures");

				const queryPath = join(primDir, "check.sql");
				writeFileSync(
					queryPath,
					"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('SEC_T','PRIM_T','STALE_T') ORDER BY name;",
				);
				const st = await be.api.debugLaunch({
					backend: "local-sql",
					targetKind: "sql",
					path: queryPath,
					parameters: [],
					rollback: true,
				});
				expect(st.phase).toBe("stopped");
				const resEvt = events.find((e) => e.event === "debug" && e.payload?.type === "result");
				expect(resEvt?.payload?.result?.rows).toEqual([["PRIM_T"], ["SEC_T"]]);
			} finally {
				be.dispose();
			}
		});
	});

	test("[REQ-04] [REQ-07] [ERR-04] [C2-D2] [P2-D1] .ds directive scanner preserves :NULLASBLANK after :DEFAULT while keeping SSL-mode .ds fail-closed", () => {
		const dsWithDeclare = [
			"/* Bench Data Source - synthetic QA sample;",
			":PARAMETERS sStatus;",
			':DEFAULT sStatus, "ACTIVE";',
			":DECLARE sUnused;",
			":NULLASBLANK := true;",
			"SELECT UNIT_CODE, LAST_NOTE FROM LAB_UNITS WHERE STATUS = ?sStatus? ORDER BY UNIT_CODE;",
		].join("\n");

		// With LSP-provided sqlStartLine (0-based line 5), full header skips :DEFAULT and :DECLARE and preserves :NULLASBLANK
		const withLsp = stripSqlDataSourceDirectives(dsWithDeclare, 5);
		expect(withLsp.nullAsBlank).toBe(true);
		expect(withLsp.sql).toStartWith("SELECT UNIT_CODE");

		// Without LSP sqlStartLine (offline fallback), :PARAMETERS + :DEFAULT (incl. quoted semicolons) + :NULLASBLANK := .T. parse cleanly
		const dsFallback = [
			"/* Bench Data Source - synthetic QA sample;",
			":PARAMETERS sStatus, sSep;",
			':DEFAULT sStatus, "ACTIVE";',
			':DEFAULT sSep, "a;b";',
			":NULLASBLANK := .T.;",
			"SELECT UNIT_CODE, LAST_NOTE FROM LAB_UNITS WHERE STATUS = ?sStatus? ORDER BY UNIT_CODE;",
		].join("\n");
		const withoutLsp = stripSqlDataSourceDirectives(dsFallback);
		expect(withoutLsp.nullAsBlank).toBe(true);
		expect(withoutLsp.sql).toStartWith("SELECT UNIT_CODE");

		// End-to-end local SQL run verifies nullAsBlank rendering & nullCells preservation
		const wsDir = mkdtempSync(join(rootTmp, "c2-d2-"));
		const fixPath = join(wsDir, "01_units.sql");
		writeFileSync(
			fixPath,
			"CREATE TABLE LAB_UNITS (UNIT_CODE TEXT, STATUS TEXT, LAST_NOTE TEXT);\nINSERT INTO LAB_UNITS VALUES ('EQ-01', 'ACTIVE', NULL);\n",
		);
		const out = runLocalSqlDataSource({
			sqlText: dsWithDeclare,
			isDataSource: true,
			sqlStartLine: 5,
			parameters: [{ name: "sStatus", type: "string", value: "ACTIVE" }],
			fixturePaths: [fixPath],
			workspaceRoot: wsDir,
			rollback: true,
		});
		expect(out.result.nullAsBlank).toBe(true);
		expect(out.result.rows).toEqual([["EQ-01", ""]]);
		expect(out.result.nullCells).toEqual([[false, true]]);

		// Valid SQL starting with SELECT(...) or VALUES(...) after :DEFAULT MUST still run (not mislabeled as SSL!)
		for (const validSql of [
			':PARAMETERS sX;\n:DEFAULT sX, "A";\n:NULLASBLANK := .T.;\nSELECT(1) AS N;',
			':PARAMETERS sX;\n:DEFAULT sX, "A";\nVALUES(1, 2);',
		]) {
			const res = runLocalSqlDataSource({
				sqlText: validSql,
				isDataSource: true,
				parameters: [{ name: "sX", type: "string", value: "A" }],
				fixturePaths: [],
				workspaceRoot: wsDir,
				rollback: true,
			});
			expect(res.result.rowCount).toBe(1);
		}

		// P2-D1: SSL-mode .ds files without LSP sqlStartLine MUST still throw SSL_DS_ERROR (never fall through to SQLite syntax errors!)
		for (const sslDs of [
			':PARAMETERS sStatus;\n:DEFAULT sStatus, "ACTIVE";\nSQLExecute("SELECT 1");',
			':PARAMETERS sStatus;\n:DECLARE aRows;\nDoProc("MyProc", {sStatus});',
			":DECLARE aRows;",
			":INCLUDE Common;",
		]) {
			expect(() =>
				runLocalSqlDataSource({
					sqlText: sslDs,
					isDataSource: true,
					parameters: [],
					fixturePaths: [],
					workspaceRoot: wsDir,
					rollback: true,
				}),
			).toThrow(/written in SSL, not SQL/i);
		}
	});

	test("[ERR-09] [ERR-10] [CTR-07] [C2-D3] DAP and Local SQL runner swallow async stdin EPIPE rejections without unhandledRejection", async () => {
		const wsDir = mkdtempSync(join(rootTmp, "c2-d3-"));
		const scriptPath = join(wsDir, "Quick.ssl");
		writeFileSync(scriptPath, ":RETURN 1;\n");
		const fastExitScript = join(wsDir, "fast-exit.ts");
		// Immediately exits without reading stdin so writing frames/closing stdin can trigger EPIPE.
		writeFileSync(fastExitScript, "process.exit(0);\n");

		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const wsFiles = new WorkspaceFiles(wsDir);
			const mgr = trackManager(
				new DebugManager(
					() => {},
					() => ({ root: wsFiles.root, roots: [wsFiles.root], inside: (p) => wsFiles.inside(p), schemaFolder: "schema" }),
				),
			);
			mgr.configure({ adapterCommand: process.execPath, adapterArgs: [fastExitScript] });
			await expect(
				mgr.launch({
					backend: "dap-stdio",
					targetKind: "script",
					path: scriptPath,
					parameters: [],
				}),
			).rejects.toThrow(/exited|stopped|failed/i);
			expect(mgr.currentState().phase).toBe("failed");

			// Also verify sendDapRequestOn & disconnectDapProc handle async-rejecting FileSink write/end promises without unhandledRejection.
			let resolveExited!: () => void;
			const fakeProc: any = {
				exitCode: null,
				signalCode: null,
				killed: false,
				stdin: {
					write: () => Promise.reject(Object.assign(new Error("EPIPE: broken pipe"), { code: "EPIPE" })),
					end: () => Promise.reject(Object.assign(new Error("EPIPE: broken pipe"), { code: "EPIPE" })),
				},
				kill: () => {
					fakeProc.killed = true;
					resolveExited();
				},
				exited: new Promise<number>((r) => {
					resolveExited = () => r(0);
				}),
			};
			await expect((mgr as any).sendDapRequestOn(fakeProc, "threads", {}, 500)).rejects.toThrow(/Failed writing DAP|EPIPE/);
			await (mgr as any).disconnectDapProc(fakeProc, "fake-dap");
			await Bun.sleep(30);
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	test("[REQ-24] [STATE-11] [CTR-09] [C2-D4] DebugStateStore rejects late saves keyed by Primary root after switching to saved .ssl-workspace sharing Primary, and prunes removed-root recentParams", async () => {
		await withTempDirs(async () => {
			const wsBase = mkdtempSync(join(rootTmp, "c2-d4-"));
			const dirA = join(wsBase, "app-a");
			const dirB = join(wsBase, "lib-b");
			mkdirSync(dirA, { recursive: true });
			mkdirSync(dirB, { recursive: true });
			const fileA = join(dirA, "Main.ssl");
			const fileB = join(dirB, "Lib.ssl");
			writeFileSync(fileA, ":RETURN 1;\n");
			writeFileSync(fileB, ":RETURN 2;\n");
			const wsFile = join(wsBase, "team.ssl-workspace");
			writeFileSync(wsFile, JSON.stringify({ folders: [{ path: dirA, primary: true }, { path: dirB }] }));

			const host: Host = {
				app: "test",
				kind: "browser",
				emit: () => {},
				pick: async () => null,
				trash: async () => {},
				quit: () => {},
			};
			const be = createBackend(host, wsFile);
			await be.ready;
			try {
				await be.api.debugPersistedSave(
					{
						breakpoints: [{ id: "ws-bp", path: fileA, line: 1, enabled: true }],
						watches: ["teamWatch"],
						recentParams: {
							[`${fileA}::`]: [{ name: "sA", type: "string", value: "keep" }],
							[`${fileB}::`]: [{ name: "sB", type: "string", value: "drop" }],
						},
						selectedFixtures: null,
					},
					wsFile,
				);

				// Late/stale save from single-folder dirA (same Primary root as team.ssl-workspace!) MUST be rejected!
				await be.api.debugPersistedSave(
					{
						breakpoints: [],
						watches: ["staleFromDirA"],
						recentParams: {},
						selectedFixtures: [],
					},
					dirA,
				);
				const afterStale = await be.api.debugPersistedLoad(wsFile);
				expect(afterStale.watches).toEqual(["teamWatch"]);
				expect(afterStale.breakpoints).toHaveLength(1);
				expect(afterStale.selectedFixtures).toBeNull();

				// Removing dirB must also prune dirB's recentParams entries on disk
				await be.api.removeWorkspaceFolder(dirB);
				const afterPrune = await be.api.debugPersistedLoad(wsFile);
				expect(Object.keys(afterPrune.recentParams)).toEqual([`${fileA}::`]);
			} finally {
				be.dispose();
			}
		});
	});

	test("[REQ-11] [REQ-24] [CTR-08] [C2-D7] resolveWorkspacePath prioritizes active target owning root when duplicate relative paths exist across roots", async () => {
		const wsBase = mkdtempSync(join(rootTmp, "c2-d7-"));
		const rootA = join(wsBase, "root-a");
		const rootB = join(wsBase, "root-b");
		mkdirSync(join(rootA, "src", "Common"), { recursive: true });
		mkdirSync(join(rootB, "src", "Common"), { recursive: true });
		const helperA = join(rootA, "src", "Common", "Helper.ssl");
		const helperB = join(rootB, "src", "Common", "Helper.ssl");
		writeFileSync(helperA, ":PROCEDURE Run;\n:RETURN 'A';\n:ENDPROC;\n");
		writeFileSync(helperB, ":PROCEDURE Run;\n:RETURN 'B';\n:ENDPROC;\n");

		const bridge = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") return Response.json({ ok: true, production: false, environment: "DEV" });
					return Response.json({
						ok: true,
						elapsedMs: 2,
						traceFrames: [
							{ step: 1, script: "Common.Helper", path: "src/Common/Helper.ssl", procedure: "Run", line: 2, locals: { origin: "B" } },
						],
					});
				},
			}),
		);

		const wsA = new WorkspaceFiles(rootA);
		const wsB = new WorkspaceFiles(rootB);
		const mgr = trackManager(
			new DebugManager(
				() => {},
				() => ({
					root: wsA.root,
					roots: [wsA.root, wsB.root],
					inside: (p) => {
						try {
							return wsA.inside(p);
						} catch {
							return wsB.inside(p);
						}
					},
					relativeToOwner: (p) => (p.startsWith(wsB.root) ? "src/Common/Helper.ssl" : "src/Common/Helper.ssl"),
				}),
			),
		);
		mgr.configure({ serverUrl: `http://127.0.0.1:${bridge.port}`, serverAuthMode: "none" });
		const st = await mgr.launch({
			backend: "starlims-http",
			targetKind: "script",
			path: helperB,
			procedure: "Run",
			parameters: [],
			traceMode: true,
		});
		expect(st.phase).toBe("replaying");
		expect(st.frames[0]?.path).toBe(helperB);
	});

	test("[REQ-21] [STATE-10] [STATE-12] [C2-D10] backend rename and trash remap/remove DebugManager & DebugStateStore breakpoints and broadcast events", async () => {
		await withTempDirs(async () => {
			const wsDir = mkdtempSync(join(rootTmp, "c2-d10-"));
			const srcDir = join(wsDir, "src");
			mkdirSync(srcDir, { recursive: true });
			const origFile = join(srcDir, "Orig.ssl");
			const renamedFile = join(srcDir, "Renamed.ssl");
			const dirOld = join(wsDir, "mod");
			const dirNew = join(wsDir, "mod-moved");
			mkdirSync(dirOld, { recursive: true });
			const childOld = join(dirOld, "Child.ssl");
			const childNew = join(dirNew, "Child.ssl");
			writeFileSync(origFile, ":RETURN 1;\n");
			writeFileSync(childOld, ":RETURN 2;\n");

			const events: { event: string; payload: any }[] = [];
			const trashed: string[] = [];
			const host: Host = {
				app: "test",
				kind: "browser",
				emit: (event, payload) => void events.push({ event, payload }),
				pick: async () => null,
				trash: async (p) => {
					trashed.push(p);
					rmSync(p, { recursive: true, force: true });
				},
				quit: () => {},
			};
			const be = createBackend(host, wsDir);
			await be.ready;
			try {
				await be.api.debugSetBreakpoints(origFile, [{ id: "bp1", path: origFile, line: 1, enabled: true }]);
				await be.api.debugSetBreakpoints(childOld, [{ id: "bp2", path: childOld, line: 1, enabled: true }]);
				await be.api.debugPersistedSave(
					{
						breakpoints: [
							{ id: "bp1", path: origFile, line: 1, enabled: true },
							{ id: "bp2", path: childOld, line: 1, enabled: true },
						],
						watches: ["x"],
						recentParams: {
							[`${origFile}::`]: [{ name: "p", type: "string", value: "v" }],
							[`${childOld}::`]: [{ name: "c", type: "string", value: "w" }],
						},
						selectedFixtures: null,
					},
					wsDir,
				);

				events.length = 0;
				await be.api.rename(origFile, renamedFile);
				await be.api.rename(dirOld, dirNew);

				// Backend emitted breakpoint clears for old paths and remapped breakpoints for new paths
				const bpEvents = events.filter((e) => e.event === "debug" && e.payload?.type === "breakpoints").map((e) => e.payload);
				expect(bpEvents.some((e) => e.path === origFile && e.breakpoints.length === 0)).toBe(true);
				expect(bpEvents.some((e) => e.path === renamedFile && e.breakpoints.length === 1)).toBe(true);
				expect(bpEvents.some((e) => e.path === childOld && e.breakpoints.length === 0)).toBe(true);
				expect(bpEvents.some((e) => e.path === childNew && e.breakpoints.length === 1)).toBe(true);

				const afterRename = await be.api.debugPersistedLoad(wsDir);
				expect(afterRename.breakpoints.map((b) => b.path).sort()).toEqual([childNew, renamedFile].sort());
				expect(Object.keys(afterRename.recentParams).sort()).toEqual([`${childNew}::`, `${renamedFile}::`].sort());

				// Trash renamedFile and directory dirNew
				events.length = 0;
				await be.api.trash(renamedFile);
				await be.api.trash(dirNew);
				expect(trashed).toEqual([renamedFile, dirNew]);

				const trashBpEvents = events.filter((e) => e.event === "debug" && e.payload?.type === "breakpoints").map((e) => e.payload);
				expect(trashBpEvents.some((e) => e.path === renamedFile && e.breakpoints.length === 0)).toBe(true);
				expect(trashBpEvents.some((e) => e.path === childNew && e.breakpoints.length === 0)).toBe(true);

				const afterTrash = await be.api.debugPersistedLoad(wsDir);
				expect(afterTrash.breakpoints).toEqual([]);
				expect(afterTrash.recentParams).toEqual({});
			} finally {
				be.dispose();
			}
		});
	});
});

describe("Cycle 3 QA Ratchets (C3-D3, C3-D4, C3-D6)", () => {
	test("[CTR-03] [ERR-03] [C3-D3] HTTP bridge redacts secrets before error body truncation and across environment, bridgeVersion, and columns", async () => {
		const SECRET = "SUPER_SECRET_TOKEN_999";
		let mode: "health-500" | "run-500" | "echo-fields" = "health-500";
		const srv = trackServer(
			Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				async fetch(req) {
					const url = new URL(req.url);
					if (url.pathname === "/health") {
						if (mode === "health-500") {
							// Secret starts at byte 189 and ends at byte 211 (straddling byte 200);
							// redacting before slicing prevents leaking "SUPER_SECRE" and keeps "[REDACTED]".
							return new Response(`${"x".repeat(182)}Bearer ${SECRET}`, { status: 500 });
						}
						if (mode === "echo-fields") {
							return Response.json({
								ok: true,
								production: false,
								environment: `DEV-${SECRET}`,
								bridgeVersion: `v1-${SECRET}`,
								message: `Ready with ${SECRET}`,
							});
						}
						return Response.json({ ok: true, production: false, environment: "DEV" });
					}
					if (url.pathname === "/run-script") {
						// Secret starts at byte 288 and ends at byte 310 (straddling byte 300).
						return new Response(`${"y".repeat(288)}${SECRET}`, { status: 500 });
					}
					if (url.pathname === "/run-datasource") {
						return Response.json({
							ok: true,
							dataSourceResult: {
								columns: ["ID", `COL_${SECRET}`],
								rows: [[1, `ROW_${SECRET}`]],
								rowCount: 1,
							},
						});
					}
					return new Response("not found", { status: 404 });
				},
			}),
		);

		const wsDir = mkdtempSync(join(rootTmp, "c3-d3-"));
		const scriptFile = join(wsDir, "Demo.ssl");
		const dsFile = join(wsDir, "Echo.ds");
		writeFileSync(scriptFile, ":RETURN 1;\n");
		writeFileSync(dsFile, ":RETURN 'ok';\n");
		const ws = new WorkspaceFiles(wsDir);
		const events: DebugEvent[] = [];
		const mgr = trackManager(new DebugManager((ev) => events.push(ev), () => ws));
		mgr.configure({
			serverUrl: `http://127.0.0.1:${srv.port}`,
			serverAuthMode: "bearer",
		});

		// 1. /health HTTP 500 straddling byte 200 must redact before slicing
		mode = "health-500";
		const h500 = await mgr.health("starlims-http", SECRET);
		expect(h500.ok).toBe(false);
		expect(h500.message).not.toContain("SUPER_SECRET");
		expect(h500.message).not.toContain(SECRET.slice(0, 8));
		expect(h500.message).toContain("[REDACTED]");

		// 2. /run-script HTTP 500 straddling byte 300 must redact before slicing
		mode = "run-500";
		events.length = 0;
		let thrownMsg = "";
		try {
			await mgr.launch({
				backend: "starlims-http",
				targetKind: "script",
				path: scriptFile,
				parameters: [],
				traceMode: false,
				authSecret: SECRET,
				confirmNonProduction: true,
			});
		} catch (e: any) {
			thrownMsg = String(e?.message ?? e);
		}
		expect(thrownMsg).toContain("HTTP 500");
		expect(thrownMsg).not.toContain("SUPER_SECRET");
		expect(thrownMsg).not.toContain(SECRET.slice(0, 8));
		expect(thrownMsg).toContain("[REDACTED]");
		expect(JSON.stringify(events)).not.toContain("SUPER_SECRET");

		// 3. Echoed secret in environment, bridgeVersion, and dataSourceResult.columns must be redacted everywhere
		mode = "echo-fields";
		events.length = 0;
		const hOk = await mgr.health("starlims-http", SECRET);
		expect(hOk.ok).toBe(true);
		expect(hOk.environment).toBe("DEV-[REDACTED]");
		expect(hOk.bridgeVersion).toBe("v1-[REDACTED]");
		expect(hOk.message).toBe("Ready with [REDACTED]");

		await mgr.launch({
			backend: "starlims-http",
			targetKind: "datasource",
			path: dsFile,
			parameters: [],
			authSecret: SECRET,
			confirmNonProduction: true,
		});
		const resultEv = events.find((e) => e.type === "result");
		expect(resultEv && resultEv.type === "result" ? resultEv.result.columns : []).toEqual(["ID", "COL_[REDACTED]"]);
		expect(resultEv && resultEv.type === "result" ? resultEv.result.rows : []).toEqual([[1, "ROW_[REDACTED]"]]);
		expect(JSON.stringify(events)).not.toContain("SUPER_SECRET");
	});

	test("[CTR-08] [REQ-11] [REQ-12] [REQ-24] [C3-D4] resolveWorkspacePath normalizes Windows relative paths and rejects foreign absolute/UNC/rooted paths", async () => {
		const wsDir = mkdtempSync(join(rootTmp, "c3-d4-"));
		mkdirSync(join(wsDir, "src", "DueDates"), { recursive: true });
		const targetFile = join(wsDir, "src", "DueDates", "PlanDueDate.ssl");
		writeFileSync(targetFile, ":RETURN 1;\n");
		const ws = new WorkspaceFiles(wsDir);

		// Relative Windows backslash path from a Windows STARLIMS Dev Bridge resolves cleanly inside workspace on all OSes
		const resolvedRel = resolveWorkspacePath(ws, "src\\DueDates\\PlanDueDate.ssl");
		expect(resolvedRel).toBe(ws.inside(targetFile));
		if (process.platform !== "win32") {
			expect(resolvedRel?.includes("\\src\\") || resolvedRel?.includes("src\\DueDates")).toBe(false);
		}

		// Traversal with Windows separators must be rejected
		expect(resolveWorkspacePath(ws, "..\\outside.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "src\\..\\..\\outside.ssl")).toBeUndefined();

		// Foreign Windows drive, UNC, and leading-backslash paths must NEVER be fabricated inside wsDir on POSIX
		expect(resolveWorkspacePath(ws, "C:\\inetpub\\evil.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "C:/inetpub/evil.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "C:relative.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "\\\\server\\share\\evil.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "//server/share/evil.ssl")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "\\Windows\\win.ini")).toBeUndefined();
		expect(resolveWorkspacePath(ws, "/etc/passwd")).toBeUndefined();

		// End-to-end Trace Replay verifies frame mapping uses normalized workspace paths and ignores foreign paths
		const srv = trackServer(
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
								{ path: "src\\DueDates\\PlanDueDate.ssl", line: 1, procedure: "Plan", locals: { n: 1 } },
								{ path: "C:\\inetpub\\secret.ssl", line: 9, procedure: "External", locals: {} },
							],
						});
					}
					return new Response("not found", { status: 404 });
				},
			}),
		);
		const mgr = trackManager(new DebugManager(() => {}, () => ws));
		mgr.configure({ serverUrl: `http://127.0.0.1:${srv.port}`, serverAuthMode: "none" });
		const st = await mgr.launch({
			backend: "starlims-http",
			targetKind: "script",
			path: targetFile,
			parameters: [],
			traceMode: true,
			confirmNonProduction: true,
		});
		expect(st.phase).toBe("replaying");
		expect(st.frames[0]?.path).toBe(ws.inside(targetFile));
		await mgr.stepOver();
		const st2 = mgr.currentState();
		// Foreign Windows absolute path must be dropped (undefined), NEVER fabricated as `<wsDir>/C:\inetpub\...`
		expect(st2.frames[0]?.path).toBeUndefined();
	});

	test.skipIf(!canLink)("[CTR-08] [CTR-09] [REQ-20] [REQ-21] [REQ-24] [C3-D6] storage confinement, UNC workspace IDs, symlink fixture dedup, and same-fileKey breakpoint remap", async () => {
		await withTempDirs(async () => {
			const wsDir = mkdtempSync(join(rootTmp, "c3-d6-"));
			const fileA = join(wsDir, "Demo.ssl");
			writeFileSync(fileA, ":RETURN 1;\n");

			// 1. sanitizePersistedDebugState rejects traversal, foreign Windows/UNC/rooted, and empty recentParams keys
			const sanitized = sanitizePersistedDebugState(
				{
					breakpoints: [],
					watches: [],
					recentParams: {
						[`${fileA}::Main`]: [{ name: "ok", type: "string", value: "1" }],
						"Demo.ssl::Main": [{ name: "relOk", type: "string", value: "2" }],
						"../outside.ssl::Main": [{ name: "bad1", type: "string", value: "x" }],
						"sub/../../outside.ssl::Main": [{ name: "bad2", type: "string", value: "x" }],
						"..\\outside.ssl::Main": [{ name: "bad3", type: "string", value: "x" }],
						"C:\\evil\\x.ssl::Main": [{ name: "bad4", type: "string", value: "x" }],
						"\\\\server\\share\\x.ssl::Main": [{ name: "bad5", type: "string", value: "x" }],
						"\\Windows\\x.ssl::Main": [{ name: "bad6", type: "string", value: "x" }],
						"::Main": [{ name: "bad7", type: "string", value: "x" }],
					},
					selectedFixtures: null,
				},
				[wsDir],
			);
			expect(Object.keys(sanitized.recentParams).sort()).toEqual([`${fileA}::Main`, "Demo.ssl::Main"].sort());

			// 2. UNC workspace IDs with forward/backslash and `..` segments normalize to identical store keys & accept each other
			const uncFwd = new DebugStateStore("//server/share/a/../ws.ssl-workspace");
			const uncBack = new DebugStateStore("\\\\server\\share\\ws.ssl-workspace");
			try {
				await uncFwd.save(
					{ breakpoints: [], watches: ["uncWatch"], recentParams: {}, selectedFixtures: null },
					"\\\\server\\share\\ws.ssl-workspace",
				);
				const loaded = await uncBack.load("//server/share/a/../ws.ssl-workspace");
				expect(loaded.watches).toEqual(["uncWatch"]);
			} finally {
				uncFwd.close();
				uncBack.close();
			}

			// 3. Explicit fixturePaths deduplicate symlink aliases via fileKey() without duplicate DDL errors
			const schemaDir = join(wsDir, "schema", "database");
			mkdirSync(schemaDir, { recursive: true });
			const ddlReal = join(schemaDir, "01_items.sql");
			const ddlLink = join(schemaDir, "01_items_alias.sql");
			writeFileSync(ddlReal, "CREATE TABLE ITEMS (ID INTEGER PRIMARY KEY, NAME TEXT);\nINSERT INTO ITEMS VALUES (1, 'Alpha');\n");
			symlinkSync(ddlReal, ddlLink);
			const sqlRun = runLocalSqlDataSource({
				sqlText: "SELECT ID, NAME FROM ITEMS;",
				isDataSource: false,
				parameters: [],
				fixturePaths: [ddlReal, ddlLink],
				workspaceRoot: wsDir,
			});
			expect(sqlRun.result.rows).toEqual([[1, "Alpha"]]);

			// 4. remapBreakpointsForPath skips redundant `breakpoints: []` clear when old & new paths share the same fileKey
			const aliasFile = join(wsDir, "DemoAlias.ssl");
			symlinkSync(fileA, aliasFile);
			const ws = new WorkspaceFiles(wsDir);
			const events: DebugEvent[] = [];
			const mgr = trackManager(new DebugManager((ev) => events.push(ev), () => ws));
			await mgr.setBreakpoints(fileA, [{ id: "bp-same", path: fileA, line: 1, enabled: true }]);
			events.length = 0;
			await mgr.remapBreakpointsForPath(fileA, aliasFile);
			const bpEvents = events.filter((e) => e.type === "breakpoints");
			expect(bpEvents.some((e) => e.type === "breakpoints" && e.breakpoints.length === 0)).toBe(false);
			expect(bpEvents.some((e) => e.type === "breakpoints" && e.breakpoints.length === 1)).toBe(true);
		});
	});
});
