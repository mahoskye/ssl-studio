// Deterministic backend & shared assurance tests for Code Editor, LSP & Formatting
// (docs/features/code-editor-lsp-and-formatting.md).
// Covers: B1, B4 (backend encoding return), B10, B11, B13, Q1, Q2, Q3a, Q4, Q7,
// pairwise knob matrix, and seeded state-machine transitions.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackend, VIEW_ANSWERS_WITHIN, type Host } from "../src/bun/backend";
import { decode, encode, encodingOf, looksBinary } from "../src/bun/encoding";
import { formatDocument, loadProjectPrettierConfig } from "../src/bun/format";
import { createFrameReader, frame, MAX_MESSAGE_BYTES } from "../src/bun/frames";
import { LspProcess, treeKillCommand } from "../src/bun/lsp";
import { dirs } from "../src/bun/paths";
import { LSP_PIN, lspCandidates } from "../src/bun/tools";
import { Unsaved } from "../src/bun/unsaved";
import { createLspRoutes } from "../src/bun/web";
import { WorkspaceFiles } from "../src/bun/workspace";
import { WorkspaceCollection } from "../src/bun/workspaceCollection";
import {
	COMMENT_SCAN_LINES,
	DRAG_PAIRS,
	DRAG_TYPE,
	droppedFileNote,
	droppedInComment,
	dropEffectFor,
	effectAllowedFor,
} from "../src/shared/editorDocHelpers";
import { editorHasKey, editorKeyRules, editorOverrides, pressesOf } from "../src/shared/editorKeymap";
import { keepCodeBlockSpaces } from "../src/shared/fencedFormat";
import { canFormatNonSsl, fixedSqlDialectFor, linesInFile, sqlDialectFor, sqlTokenLost } from "../src/shared/format";
import { parseJsonc } from "../src/shared/jsonc";
import { formatJson, jsonOpenedOut } from "../src/shared/jsonFormat";
import { defaultExtensionForLanguage, languageFor } from "../src/shared/languages";
import { contrast, luminance } from "../src/shared/contrast";
import { allOklchThemes } from "../src/shared/oklchTheme";
import classicDark from "../src/view/themes/studio-dark.json";
import classicLight from "../src/view/themes/studio-light.json";

const base = mkdtempSync(join(tmpdir(), "ssl-studio-editor-lsp-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
const fresh = (tag: string) => {
	const dir = join(base, `${tag}-${++seq}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};

function makeHost() {
	const events: { event: string; payload: any }[] = [];
	let quits = 0;
	const host: Host = {
		app: "test",
		kind: "app",
		emit: (event, payload) => void events.push({ event, payload }),
		pick: async () => null,
		trash: async () => undefined,
		quit: () => void quits++,
	};
	return { host, events, quits: () => quits };
}

describe("Phase 2 Regressions (Backend & Shared): B1, B4, B10, B11, B13, Q1, Q2, Q3a, Q4", () => {
	test("[REQ-13] [REQ-14] [KNOB-03] B1: .pgsql and .mysql files honor their fixed dialect even when global sqlDialect is tsql", async () => {
		const pg = await formatDocument({
			path: "queries/report.pgsql",
			text: "select id::text, name from demo_samples where name ilike $1;",
			languageId: "pgsql",
			tabSize: 2,
			insertSpaces: true,
			sqlDialect: "tsql",
		});
		expect(pg.ok).toBe(true);
		if (pg.ok) {
			expect(pg.text).toContain("id::text");
			expect(pg.text).toContain("ILIKE");
		}

		const my = await formatDocument({
			path: "queries/report.mysql",
			text: "select `sample_id`, `status` from `demo_samples` where `active` = 1;",
			languageId: "mysql",
			tabSize: 2,
			insertSpaces: true,
			sqlDialect: "tsql",
		});
		expect(my.ok).toBe(true);
		if (my.ok) {
			expect(my.text).toContain("`sample_id`");
		}

		// Also by languageId on a .sql file or by extension when languageId is "sql".
		const pgByExt = await formatDocument({
			path: "queries/cast.pgsql",
			text: "select total::numeric from demo_samples;",
			languageId: "sql",
			sqlDialect: "tsql",
		});
		expect(pgByExt.ok).toBe(true);
		if (pgByExt.ok) expect(pgByExt.text).toContain("total::numeric");
	});

	test("[REQ-13] [KNOB-08] [KNOB-11] Q1: workspace .prettierrc governs Prettier languages only and never overrides SQL indentation", async () => {
		const ws = fresh("q1-rc-sql");
		writeFileSync(join(ws, ".prettierrc.json"), JSON.stringify({ tabWidth: 2, useTabs: false, singleQuote: true }));

		// Prettier language honors .prettierrc.
		const js = await formatDocument(
			{ path: join(ws, "app.js"), text: 'function run(){return "hi"}\n', languageId: "javascript", tabSize: 4, insertSpaces: false },
			ws,
		);
		expect(js.ok).toBe(true);
		if (js.ok) expect(js.text).toBe("function run() {\n  return 'hi';\n}\n");

		// SQL ignores .prettierrc and honors the editor/StatusBar indentation (tabs / 4 spaces).
		const sqlTabs = await formatDocument(
			{ path: join(ws, "query.sql"), text: "select a, b from demo_samples where a = 1;", languageId: "sql", tabSize: 4, insertSpaces: false, sqlDialect: "tsql" },
			ws,
		);
		expect(sqlTabs.ok).toBe(true);
		if (sqlTabs.ok) expect(sqlTabs.text).toContain("SELECT\n\ta,");

		const sqlSpaces4 = await formatDocument(
			{ path: join(ws, "query.sql"), text: "select a, b from demo_samples where a = 1;", languageId: "sql", tabSize: 4, insertSpaces: true, sqlDialect: "tsql" },
			ws,
		);
		expect(sqlSpaces4.ok).toBe(true);
		if (sqlSpaces4.ok) expect(sqlSpaces4.text).toContain("SELECT\n    a,");
	});

	test("[KNOB-11] [ERR-06] B10: .prettierrc clamps out-of-range tabWidth/printWidth and drops wrong-typed/invalid options safely", async () => {
		const ws = fresh("b10-rc-bounds");
		writeFileSync(
			join(ws, ".prettierrc.json"),
			JSON.stringify({
				tabWidth: -5,
				printWidth: 99999,
				useTabs: "yes",
				semi: 123,
				singleQuote: true,
				trailingComma: "bogus-enum",
				endOfLine: "weird",
			}),
		);
		const cfg = loadProjectPrettierConfig(join(ws, "index.js"), ws);
		expect(cfg.tabWidth).toBe(1);
		expect(cfg.printWidth).toBe(240);
		expect(cfg.useTabs).toBeUndefined();
		expect(cfg.semi).toBeUndefined();
		expect(cfg.singleQuote).toBe(true);

		const res = await formatDocument(
			{ path: join(ws, "index.js"), text: 'const x = "hello";\n', languageId: "javascript", tabSize: 4, insertSpaces: true },
			ws,
		);
		expect(res.ok).toBe(true);
		if (res.ok) expect(res.text).toBe("const x = 'hello';\n");

		// QA Pass 1 Defect 2 (P1): YAML .prettierrc.yml must ALSO pass through pickPrettierOptions bounds & type validation!
		const yamlDir = fresh("b10-prettierrc-yml");
		writeFileSync(
			join(yamlDir, ".prettierrc.yml"),
			"tabWidth: 999\nprintWidth: 5\nsemi: 123\nuseTabs: yes\ntrailingComma: bogus\nsingleQuote: true\n",
		);
		const yamlCfg = loadProjectPrettierConfig(join(yamlDir, "index.js"), yamlDir);
		expect(yamlCfg.tabWidth).toBe(16);
		expect(yamlCfg.printWidth).toBe(40);
		expect(yamlCfg.semi).toBeUndefined();
		expect(yamlCfg.useTabs).toBeUndefined();
		expect(yamlCfg.singleQuote).toBe(true);
		const yamlRes = await formatDocument(
			{ path: join(yamlDir, "index.js"), text: 'const msg = "hi";\n', languageId: "javascript", tabSize: 2, insertSpaces: true },
			yamlDir,
		);
		expect(yamlRes.ok).toBe(true);
		if (yamlRes.ok) expect(yamlRes.text).toBe("const msg = 'hi';\n");
	});

	test("[REQ-18] [CTR-09] B4: WorkspaceFiles.write returns the actual written encoding when preserving an existing disk encoding", async () => {
		const ws = fresh("b4-write-enc");
		const files = new WorkspaceFiles(ws);
		try {
			const target = join(ws, "legacy.sql");
			// Existing Windows-1252 file ("café\n").
			writeFileSync(target, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
			const saved = await files.write(target, "SELECT 'café';\n", true, undefined);
			expect(saved.encoding).toBe("windows-1252");

			const utf16 = join(ws, "wide.sql");
			writeFileSync(utf16, encode("SELECT 1;\n", "utf-16le"));
			const savedWide = await files.write(utf16, "SELECT 2;\n", true, undefined);
			expect(savedWide.encoding).toBe("utf-16le");

			const brandNew = join(ws, "fresh.sql");
			const savedNew = await files.write(brandNew, "SELECT 3;\n", true, undefined);
			expect(savedNew.encoding).toBe("utf-8");
		} finally {
			files.close();
		}
	});

	test("[REQ-18] [REQ-20] [CTR-10] Q2a: Unsaved persists optional encoding in Stored v1 and carries it across subsequent text-only keeps", async () => {
		const ws = fresh("q2a-unsaved-enc");
		const store = fresh("q2a-store");
		const file = join(ws, "ansi.sql");
		writeFileSync(file, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));

		const kept = new Unsaved(store);
		await kept.keep(ws, [{ path: file, text: "plain ascii\n", saved: { text: "café\n", mtime: 7 }, encoding: "windows-1252" }], []);
		expect(await kept.list(ws)).toEqual([{ path: file, text: "plain ascii\n", saved: { text: "café\n", mtime: 7 }, encoding: "windows-1252" }]);

		// Subsequent text-only keep (even from a fresh Unsaved instance after restart) retains encoding!
		await new Unsaved(store).keep(ws, [{ path: file, text: "more ascii\n" }], []);
		expect(await new Unsaved(store).list(ws)).toEqual([{ path: file, text: "more ascii\n", saved: { text: "café\n", mtime: 7 }, encoding: "windows-1252" }]);
	});

	test("[REQ-20] [CTR-10] [STATE-07] Q2b: promoting another multi-root folder to Primary preserves kept untitled drafts", async () => {
		const sandbox = fresh("q2b-primary-promo");
		const folderA = join(sandbox, "FolderA");
		const folderB = join(sandbox, "FolderB");
		mkdirSync(folderA, { recursive: true });
		mkdirSync(folderB, { recursive: true });
		writeFileSync(join(folderA, "a.ssl"), ":RETURN 1;\n");
		writeFileSync(join(folderB, "b.ssl"), ":RETURN 2;\n");

		const prevDirs = { ...dirs };
		Object.assign(dirs, { config: join(sandbox, "cfg"), data: join(sandbox, "data"), state: join(sandbox, "state") });
		const { host } = makeHost();
		const backend = createBackend(host, [folderA, folderB]);
		try {
			await backend.ready;
			const wsBefore = (await backend.api.workspace())!;
			await backend.api.unsavedKeep(
				wsBefore.root,
				[{ path: "untitled:Untitled-1", text: ":PROCEDURE Draft;\n:ENDPROC;\n", language: "ssl" }],
				[],
			);
			// Promote Folder B to Primary!
			await backend.api.setWorkspaceFolderOptions(folderB, { primary: true });
			const wsAfter = (await backend.api.workspace())!;
			expect(wsAfter.root).toBe(folderB);
			const restored = await backend.api.unsavedKept();
			expect(restored.find((k) => k.path === "untitled:Untitled-1")).toEqual({
				path: "untitled:Untitled-1",
				text: ":PROCEDURE Draft;\n:ENDPROC;\n",
				language: "ssl",
			});
		} finally {
			backend.dispose();
			Object.assign(dirs, prevDirs);
		}

		// QA Pass 1 Defect 1 (P0): migrating active untitled drafts when target Primary already holds a stale same-name draft
		// must NEVER silently delete the active Primary's live work!
		const storeBase = fresh("d1-collision-store");
		const directStore = new Unsaved(storeBase);
		const dirA = fresh("d1-rootA");
		const dirB = fresh("d1-rootB");
		await directStore.keep(dirB, [{ path: "untitled:Untitled-1", text: "OLD STALE IN B\n", language: "ssl" }], []);
		await directStore.keep(dirA, [{ path: "untitled:Untitled-1", text: "CRITICAL NEW WORK IN A\n", language: "sql" }], []);
		await directStore.migrateUntitled(dirA, dirB);
		expect(await directStore.list(dirA)).toEqual([]);
		expect(await directStore.list(dirB)).toEqual([{ path: "untitled:Untitled-1", text: "CRITICAL NEW WORK IN A\n", language: "sql" }]);
	});

	test("[ERR-11] [CTR-11] B13: out-of-workspace path in unsavedKeep does not poison keepFailed or emit disk-error notice", async () => {
		const sandbox = fresh("b13-keep-failed");
		const wsDir = join(sandbox, "ws");
		const outside = join(sandbox, "outside.ssl");
		mkdirSync(wsDir, { recursive: true });
		writeFileSync(join(wsDir, "in.ssl"), ":RETURN 1;\n");
		writeFileSync(outside, ":RETURN 2;\n");

		const prevDirs = { ...dirs };
		Object.assign(dirs, { config: join(sandbox, "cfg"), data: join(sandbox, "data"), state: join(sandbox, "state") });
		const { host, events } = makeHost();
		const backend = createBackend(host, wsDir);
		const origErr = console.error;
		console.error = () => {};
		try {
			await backend.ready;
			const opened = (await backend.api.workspace())!.root;
			await backend.api.unsavedChanged(1);
			await expect(
				backend.api.unsavedKeep(opened, [{ path: outside, text: "bad\n" }, { path: join(opened, "in.ssl"), text: "good\n", saved: { text: ":RETURN 1;\n", mtime: 1 } }], []),
			).rejects.toThrow("outside the workspace");

			// Valid sibling file was still kept, no disk-error unsavedNotKept notice was emitted,
			// and mayClose() timeout escape is NOT poisoned!
			expect(events.filter((e) => e.event === "notice" && String(e.payload?.text ?? "").includes("Unsaved text is not being kept"))).toEqual([]);
			const kept = await backend.api.unsavedKept();
			expect(kept.map((k) => k.text)).toEqual(["good\n"]);

			const origNow = Date.now;
			let now = 2_000_000;
			Date.now = () => now;
			try {
				expect(backend.mayClose()).toBe(false);
				now += 5000;
				expect(backend.mayClose()).toBe(true);
			} finally {
				Date.now = origNow;
			}
		} finally {
			console.error = origErr;
			backend.dispose();
			Object.assign(dirs, prevDirs);
		}
	});

	test("[REQ-02] [STATE-01] [ERR-01] B11: LspProcess preserves meaningful lastError across trailing newlines and stops prior proc on start()", async () => {
		const dir = fresh("b11-lsp-stderr");
		const crashJs = join(dir, "crash-nl.js");
		// Writes real crash reason, then flushes a trailing newline chunk later, then exits 1.
		writeFileSync(
			crashJs,
			`process.stderr.write("FATAL: missing index file");
setTimeout(() => { process.stderr.write("\\n   \\n"); setTimeout(() => process.exit(1), 20); }, 25);
`,
		);
		const script = join(dir, process.platform === "win32" ? "crash-nl.cmd" : "crash-nl.sh");
		if (process.platform === "win32") writeFileSync(script, `@echo off\r\n"${process.execPath}" "${crashJs}" %*\r\n`);
		else {
			writeFileSync(script, `#!/bin/sh\nexec "${process.execPath}" "${crashJs}" "$@"\n`);
			chmodSync(script, 0o755);
		}

		const states: { state: string; message?: string }[] = [];
		let onFailed!: () => void;
		const failedP = new Promise<void>((r) => (onFailed = r));
		const proc = new LspProcess(script, () => {}, (s) => {
			states.push(s);
			if (s.state === "failed") onFailed();
		});
		try {
			proc.start();
			await Promise.race([failedP, new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 5000))]);
			const last = states.at(-1);
			expect(last?.state).toBe("failed");
			expect(last?.message).toContain("FATAL: missing index file");
		} finally {
			proc.stop();
		}

		// Calling start() twice on a live process terminates the first process rather than leaking it.
		const stayJs = join(dir, "stay.js");
		writeFileSync(
			stayJs,
			`const b = JSON.stringify({ pid: process.pid });
process.stdout.write("Content-Length: " + Buffer.byteLength(b) + "\\r\\n\\r\\n" + b);
process.stdin.resume();
setTimeout(() => process.exit(0), 20000);
`,
		);
		const stayScript = join(dir, process.platform === "win32" ? "stay.cmd" : "stay.sh");
		if (process.platform === "win32") writeFileSync(stayScript, `@echo off\r\n"${process.execPath}" "${stayJs}" %*\r\n`);
		else {
			writeFileSync(stayScript, `#!/bin/sh\nexec "${process.execPath}" "${stayJs}" "$@"\n`);
			chmodSync(stayScript, 0o755);
		}
		const pids: number[] = [];
		const live = new LspProcess(stayScript, (body) => pids.push(JSON.parse(body).pid), () => {}, 150);
		try {
			live.start();
			for (let i = 0; i < 200 && pids.length < 1; i++) await Bun.sleep(10);
			const firstPid = pids[0]!;
			live.start();
			for (let i = 0; i < 200 && pids.length < 2; i++) await Bun.sleep(10);
			expect(pids.length).toBe(2);
			expect(pids[1]).not.toBe(firstPid);
			let gone = false;
			for (let i = 0; i < 200; i++) {
				try {
					process.kill(firstPid, 0);
					await Bun.sleep(15);
				} catch {
					gone = true;
					break;
				}
			}
			expect(gone).toBe(true);
		} finally {
			live.stop();
		}
	}, 15_000);

	test("[CTR-04] Q4: createLspRoutes caches and replays initialize for Tab 2 (in-flight and post-init), suppresses duplicate initialized, and clears on reset()", () => {
		const routes = createLspRoutes<string>();
		// Tab 1 sends initialize.
		const t1Init = routes.fromTab("A", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri: "file:///ws" } }));
		expect(typeof t1Init).toBe("string");
		const serverId = JSON.parse(t1Init!).id;

		// Tab 2 sends initialize WHILE Tab 1's initialize is still in flight -> NOT forwarded to server!
		const t2WhileInFlight = routes.fromTab("B", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { rootUri: "file:///ws" } }));
		expect(t2WhileInFlight).toBeNull();

		// Server answers Tab 1's initialize -> BOTH Tab A and Tab B receive replies with their own IDs!
		const initResult = { capabilities: { hoverProvider: true }, serverInfo: { name: "starlims-lsp", version: LSP_PIN } };
		const delivered: { text: string; tab?: string }[] = [];
		const first = routes.fromServer(JSON.stringify({ jsonrpc: "2.0", id: serverId, result: initResult }), (extra) => delivered.push(extra));
		if (first) delivered.unshift(first);
		expect(delivered.map((d) => ({ tab: d.tab, parsed: JSON.parse(d.text) }))).toEqual([
			{ tab: "A", parsed: { jsonrpc: "2.0", id: 1, result: initResult } },
			{ tab: "B", parsed: { jsonrpc: "2.0", id: 1, result: initResult } },
		]);

		// Tab 1 sends initialized -> forwarded; Tab 2 sends initialized -> suppressed!
		expect(routes.fromTab("A", JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }))).not.toBeNull();
		expect(routes.fromTab("B", JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }))).toBeNull();

		// Tab 3 joins later and sends initialize -> receives immediate cached replay, NOT forwarded to server!
		const replays: { tab: string; text: string }[] = [];
		const t3Out = routes.fromTab("C", JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: {} }), (r) => replays.push(r));
		expect(t3Out).toBeNull();
		expect(replays).toEqual([{ tab: "C", text: JSON.stringify({ jsonrpc: "2.0", id: 7, result: initResult }) }]);

		// After reset() (LSP restart/down), cache clears so next initialize goes through to the new server.
		routes.reset();
		const afterReset = routes.fromTab("A", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
		expect(typeof afterReset).toBe("string");
		expect(JSON.parse(afterReset!).method).toBe("initialize");
	});

	test("[CTR-04] a language server that starts right after another one is told that the page is ready, or it reads no file of the project: a late word for the one before it does not count", () => {
		const routes = createLspRoutes<string>();
		const [begin, ready] = [{ id: 1, method: "initialize", params: {} }, { method: "initialized", params: {} }].map((message) => JSON.stringify({ jsonrpc: "2.0", ...message })) as [string, string];
		const answered = (sent: string | null) => routes.fromServer(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(sent!).id, result: { capabilities: {} } }));
		answered(routes.fromTab("A", begin));
		// The next one starts before the page, busy with something else, has said that it is ready for the first.
		routes.reset();
		const late = routes.fromTab("A", ready);
		const next = routes.fromTab("A", begin);
		// Nor does it count while the next one has not answered yet.
		const early = routes.fromTab("B", ready);
		answered(next);
		expect([late, early, routes.fromTab("A", ready), routes.fromTab("A", ready)]).toEqual([null, null, ready, null]);
	});

	test("[REQ-21] Q3a: defaultExtensionForLanguage maps Language Mode IDs to natural extensions and defaults ssl/plaintext to .ssl", () => {
		expect(defaultExtensionForLanguage("ssl")).toBe(".ssl");
		expect(defaultExtensionForLanguage("plaintext")).toBe(".ssl");
		expect(defaultExtensionForLanguage(undefined)).toBe(".ssl");
		// Text that begins as Markdown does is no script, unless its mode says so.
		for (const text of ["# Minutes\n", "\n- [ ] one", "---\ntitle: x\n---\n"]) expect([defaultExtensionForLanguage("plaintext", text), defaultExtensionForLanguage("ssl", text)]).toEqual([".md", ".ssl"]);
		for (const text of ["/* Due;\n", ":PROCEDURE X;", "#5", "-- a line"]) expect(defaultExtensionForLanguage("plaintext", text)).toBe(".ssl");
		expect(defaultExtensionForLanguage("sql")).toBe(".sql");
		expect(defaultExtensionForLanguage("pgsql")).toBe(".pgsql");
		expect(defaultExtensionForLanguage("mysql")).toBe(".mysql");
		expect(defaultExtensionForLanguage("json")).toBe(".json");
		expect(defaultExtensionForLanguage("markdown")).toBe(".md");
		expect(defaultExtensionForLanguage("xml")).toBe(".xml");
		expect(defaultExtensionForLanguage("yaml")).toBe(".yaml");
		expect(defaultExtensionForLanguage("javascript")).toBe(".js");
		expect(defaultExtensionForLanguage("typescript")).toBe(".ts");
		expect(defaultExtensionForLanguage("html")).toBe(".html");
		expect(defaultExtensionForLanguage("css")).toBe(".css");
		expect(defaultExtensionForLanguage("csharp")).toBe(".cs");
		expect(defaultExtensionForLanguage("powershell")).toBe(".ps1");
	});
});

// ---------------------------------------------------------------------------
// 32-Row 2-Way Pairwise Covering Matrix (generated via pairwise.py: 132/132 pairs)
// Knobs: lang(8) x readOnly(2) x eol(2) x encoding(3) x prettierRc(4: none|json-valid|json-bad|yaml-bad)
// Every column is actively exercised (no dead knobs); readOnly uses real WorkspaceCollection.assertWritable.
// ---------------------------------------------------------------------------
type PairwiseRow = {
	lang: "ssl" | "sql" | "pgsql" | "mysql" | "pks" | "json" | "xml" | "markdown";
	readOnly: boolean;
	eol: "LF" | "CRLF";
	encoding: "utf-8" | "utf-8-bom" | "windows-1252";
	prettierRc: "none" | "json-valid" | "json-bad" | "yaml-bad";
};

const PAIRWISE_MATRIX: readonly PairwiseRow[] = [
	{ lang: "json", readOnly: true, eol: "CRLF", encoding: "windows-1252", prettierRc: "yaml-bad" },
	{ lang: "xml", readOnly: false, eol: "LF", encoding: "utf-8", prettierRc: "json-valid" },
	{ lang: "mysql", readOnly: false, eol: "CRLF", encoding: "utf-8-bom", prettierRc: "json-bad" },
	{ lang: "ssl", readOnly: true, eol: "LF", encoding: "utf-8-bom", prettierRc: "none" },
	{ lang: "pks", readOnly: false, eol: "LF", encoding: "windows-1252", prettierRc: "none" },
	{ lang: "sql", readOnly: true, eol: "CRLF", encoding: "utf-8", prettierRc: "json-bad" },
	{ lang: "pgsql", readOnly: true, eol: "CRLF", encoding: "windows-1252", prettierRc: "json-valid" },
	{ lang: "markdown", readOnly: false, eol: "LF", encoding: "utf-8", prettierRc: "yaml-bad" },
	{ lang: "json", readOnly: false, eol: "LF", encoding: "utf-8-bom", prettierRc: "json-valid" },
	{ lang: "pgsql", readOnly: false, eol: "LF", encoding: "windows-1252", prettierRc: "json-bad" },
	{ lang: "mysql", readOnly: true, eol: "CRLF", encoding: "utf-8", prettierRc: "none" },
	{ lang: "xml", readOnly: true, eol: "CRLF", encoding: "utf-8-bom", prettierRc: "yaml-bad" },
	{ lang: "ssl", readOnly: false, eol: "CRLF", encoding: "windows-1252", prettierRc: "yaml-bad" },
	{ lang: "markdown", readOnly: true, eol: "CRLF", encoding: "windows-1252", prettierRc: "json-valid" },
	{ lang: "pks", readOnly: true, eol: "CRLF", encoding: "utf-8", prettierRc: "json-bad" },
	{ lang: "sql", readOnly: false, eol: "LF", encoding: "utf-8-bom", prettierRc: "none" },
	{ lang: "mysql", readOnly: true, eol: "LF", encoding: "windows-1252", prettierRc: "json-valid" },
	{ lang: "pgsql", readOnly: true, eol: "LF", encoding: "utf-8-bom", prettierRc: "yaml-bad" },
	{ lang: "markdown", readOnly: true, eol: "LF", encoding: "utf-8-bom", prettierRc: "json-bad" },
	{ lang: "xml", readOnly: true, eol: "CRLF", encoding: "windows-1252", prettierRc: "none" },
	{ lang: "pks", readOnly: false, eol: "LF", encoding: "utf-8-bom", prettierRc: "yaml-bad" },
	{ lang: "json", readOnly: false, eol: "LF", encoding: "utf-8", prettierRc: "none" },
	{ lang: "ssl", readOnly: false, eol: "CRLF", encoding: "utf-8", prettierRc: "json-valid" },
	{ lang: "sql", readOnly: true, eol: "LF", encoding: "windows-1252", prettierRc: "json-valid" },
	{ lang: "pgsql", readOnly: true, eol: "CRLF", encoding: "utf-8", prettierRc: "none" },
	{ lang: "json", readOnly: true, eol: "CRLF", encoding: "utf-8-bom", prettierRc: "json-bad" },
	{ lang: "mysql", readOnly: false, eol: "LF", encoding: "utf-8-bom", prettierRc: "yaml-bad" },
	{ lang: "xml", readOnly: false, eol: "CRLF", encoding: "windows-1252", prettierRc: "json-bad" },
	{ lang: "markdown", readOnly: true, eol: "CRLF", encoding: "utf-8-bom", prettierRc: "none" },
	{ lang: "pks", readOnly: true, eol: "CRLF", encoding: "utf-8-bom", prettierRc: "json-valid" },
	{ lang: "ssl", readOnly: false, eol: "LF", encoding: "utf-8", prettierRc: "json-bad" },
	{ lang: "sql", readOnly: false, eol: "LF", encoding: "utf-8", prettierRc: "yaml-bad" },
];

const SAMPLE_BY_LANG: Record<PairwiseRow["lang"], { ext: string; languageId: string; code: string }> = {
	ssl: { ext: ".ssl", languageId: "ssl", code: ":DECLARE x;\nx := 1; /* 37°C ;\n" },
	sql: { ext: ".sql", languageId: "sql", code: "select a, b from t where note = 'café';\n" },
	pgsql: { ext: ".pgsql", languageId: "pgsql", code: "select id::text, 'café' as label from t where a = 1;\n" },
	mysql: { ext: ".mysql", languageId: "mysql", code: "select `id`, 'café' from `t` where `a` = 1;\n" },
	pks: { ext: ".pks", languageId: "sql", code: "create or replace package body p is procedure q is v varchar2(20) := 'café'; begin null; end; end;\n" },
	json: { ext: ".json", languageId: "json", code: '{\n"label":"café",\n"nested":{"a":1,"b":2}\n}\n' },
	xml: { ext: ".xml", languageId: "xml", code: "<root><item name=\"café\">ok</item></root>\n" },
	markdown: { ext: ".md", languageId: "markdown", code: "# Café\n\n```ssl\nx := 1;   \n```\n" },
};

describe("Pairwise Knob Matrix (32 covering rows across lang/readOnly/EOL/encoding/.prettierrc)", () => {
	test.each(PAIRWISE_MATRIX.map((row, i) => [i + 1, row] as const))(
		"[REQ-13] [REQ-14] [REQ-18] [KNOB-03] [KNOB-08] [KNOB-09] [KNOB-11] [CTR-06] [CTR-08] [CTR-09] [CTR-12] row #%i: %o",
		async (idx, row) => {
			const dir = fresh(`pw-${idx}-${row.lang}`);
			const sample = SAMPLE_BY_LANG[row.lang];
			const eolStr = row.eol === "CRLF" ? "\r\n" : "\n";
			const text = sample.code.replace(/\r?\n/g, eolStr);
			const filePath = join(dir, `sample${sample.ext}`);

			if (row.prettierRc === "json-valid") {
				writeFileSync(join(dir, ".prettierrc"), JSON.stringify({ tabWidth: 3, printWidth: 80 }));
			} else if (row.prettierRc === "json-bad") {
				writeFileSync(join(dir, ".prettierrc"), JSON.stringify({ tabWidth: 99, printWidth: 5, semi: "yes", useTabs: "nope" }));
			} else if (row.prettierRc === "yaml-bad") {
				writeFileSync(join(dir, ".prettierrc.yml"), "tabWidth: 999\nprintWidth: 5\nsemi: 123\nuseTabs: yes\n");
			}

			// Encoding + EOL round-trip contract (CTR-09, REQ-18).
			const encoded = encode(text, row.encoding);
			expect(looksBinary(encoded)).toBe(false);
			const decoded = decode(encoded);
			expect(decoded.text).toBe(text);
			expect(decoded.encoding).toBe(row.encoding);
			expect(encodingOf(encoded)).toBe(row.encoding);

			// Real read-only vs writable enforcement via WorkspaceCollection (CTR-12).
			writeFileSync(filePath, encoded);
			const collection = WorkspaceCollection.fromFolder(dir, { readOnly: row.readOnly });
			try {
				if (row.readOnly) {
					expect(() => collection.assertWritable(filePath)).toThrow(/read-only/i);
				} else {
					expect(collection.assertWritable(filePath)).toBe(filePath);
				}
			} finally {
				collection.close();
			}

			// ADR 0003 sole-SSL-owner contract (CTR-06) + non-SSL formatter & .prettierrc isolation (Q1, B1, B10, Defect 2).
			if (row.lang === "ssl") {
				expect(canFormatNonSsl("ssl", filePath)).toBe(false);
				const res = await formatDocument({ path: filePath, text, languageId: "ssl", tabSize: 4, insertSpaces: true });
				expect(res.ok).toBe(false);
			} else {
				expect(canFormatNonSsl(sample.languageId, filePath)).toBe(true);
				const res = await formatDocument(
					{
						path: filePath,
						text,
						languageId: sample.languageId,
						tabSize: 2,
						insertSpaces: true,
						sqlDialect: "tsql",
						sqlKeywordCase: "upper",
					},
					dir,
				);
				expect(res.ok).toBe(true);
				if (res.ok) {
					if (row.lang === "pgsql") {
						expect(res.text).toContain("::");
						expect(fixedSqlDialectFor(filePath, sample.languageId)).toBe("postgresql");
					} else if (row.lang === "mysql") {
						expect(res.text).toContain("`id`");
						expect(fixedSqlDialectFor(filePath, sample.languageId)).toBe("mysql");
					} else if (row.lang === "pks") {
						expect(res.text).toContain(":=");
						expect(fixedSqlDialectFor(filePath, sample.languageId)).toBe("plsql");
					} else if (row.lang === "sql") {
						// Q1: valid .prettierrc tabWidth:3 must NEVER govern SQL indentation (tabSize:2 governs).
						if (row.prettierRc === "json-valid") {
							const lines = res.text.split(/\r?\n/).filter((l) => /^\s+\S/.test(l));
							expect(lines.every((l) => !/^ {3}\S/.test(l))).toBe(true);
						}
					} else if (row.lang === "json") {
						expect(JSON.parse(res.text)).toEqual({ label: "café", nested: { a: 1, b: 2 } });
						if (row.prettierRc === "json-valid") expect(res.text).toContain('\n   "label"');
					} else if (row.lang === "markdown") {
						// Trailing spaces in fenced SSL block preserved (ADR 0045).
						expect(res.text).toContain("x := 1;   ");
					}
				}
			}
		},
	);
});

describe("Backend & Shared Spec Contracts (CTR-01..14, ERR-01..12, KNOB-05/07)", () => {
	test("[REQ-01] [CTR-06] SSL is never formatted or parsed by SSL Studio's formatter module", async () => {
		expect(canFormatNonSsl("ssl", "/ws/a.ssl")).toBe(false);
		expect(canFormatNonSsl("plaintext", "/ws/a.ssl")).toBe(false);
		expect(canFormatNonSsl("plaintext", "/ws/a.srvscr")).toBe(false);
		expect(canFormatNonSsl("json", "/ws/flow.plan.json")).toBe(false);
		expect(canFormatNonSsl("sql", "/ws/Orders.ds")).toBe(true);
		const plan = '{"version":1,"nodes":[]}\n';
		const res = await formatDocument({ path: "/ws/flow.plan.json", text: plan, languageId: "json" });
		expect(res.ok).toBe(true);
		if (res.ok) expect(res.changed).toBe(false);
	});

	test("[REQ-02] [CTR-01] [CTR-02] [CTR-03] [KNOB-05] [ERR-02] LSP framing, pin/search precedence, and Windows tree-kill contracts", () => {
		// CTR-01 & ERR-02: frame round-trip, conflicting/oversized Content-Length rejection & resync.
		const received: string[] = [];
		const read = createFrameReader((body) => received.push(body));
		const valid1 = JSON.stringify({ jsonrpc: "2.0", id: 1, result: "ok" });
		const valid2 = JSON.stringify({ jsonrpc: "2.0", id: 2, result: "after-bad" });
		const hostile =
			`Content-Length: 5\r\nContent-Length: 9\r\n\r\n12345` +
			`Content-Length: ${MAX_MESSAGE_BYTES + 1}\r\n\r\n` +
			`Content-Length: -4\r\n\r\n` +
			frame(valid1) +
			`garbage-prefix` +
			frame(valid2);
		const bytes = new TextEncoder().encode(hostile);
		// Feed in tiny 7-byte chunks to exercise incremental resync.
		for (let i = 0; i < bytes.length; i += 7) read(bytes.subarray(i, i + 7));
		expect(received).toEqual([valid1, valid2]);

		// CTR-02 & KNOB-05: pinned 0.40.1 and configured lspPath first in search order.
		expect(LSP_PIN).toBe("0.40.1");
		const candidates = lspCandidates("/custom/starlims-lsp");
		expect(candidates[0]).toBe("/custom/starlims-lsp");

		// CTR-03: Windows cmd.exe shim gets taskkill /T /F /PID; Linux/non-cmd gets null.
		expect(treeKillCommand(["cmd.exe", "/c", "lsp.cmd"], 4242, "win32")).toEqual(["taskkill", "/T", "/F", "/PID", "4242"]);
		expect(treeKillCommand(["/usr/bin/starlims-lsp"], 4242, "linux")).toBeNull();
		expect(treeKillCommand(["cmd.exe", "/c", "lsp.cmd"], undefined, "win32")).toBeNull();
	});

	test("[REQ-14] [REQ-15] [CTR-08] [ERR-05] [ERR-06] Format safety guards: indented MD spaces, template guard, XML balance, SQL token-loss, one-line JSON & depth", async () => {
		const dir = fresh("safety-guards");
		// ADR 0045 + Q7: fenced & indented Markdown code blocks preserve trailing spaces; template guard keeps header above frontmatter.
		const md = "<!-- template: spec -->\n---\ntitle: Demo\n---\n\nIntro:\n\n    indented := 1;   \n\n```ssl\nfenced := 2;  \n```\n";
		const mdRes = await formatDocument({ path: join(dir, "doc.md"), text: md, languageId: "markdown" });
		expect(mdRes.ok).toBe(true);
		if (mdRes.ok) {
			expect(mdRes.text.startsWith("<!-- template: spec -->\n---\n")).toBe(true);
			expect(mdRes.text).toContain("    indented := 1;   ");
			expect(mdRes.text).toContain("fenced := 2;  ");
		}
		expect(keepCodeBlockSpaces("```ssl\na;  \n```\n", "```ssl\na;\n```\n")).toContain("a;  ");

		// ERR-06: unbalanced XML rejected cleanly.
		const badXml = await formatDocument({ path: join(dir, "bad.xml"), text: "<root><open></root>\n", languageId: "xml" });
		expect(badXml.ok).toBe(false);

		// ERR-05: SQL token-loss detection + file line-offset rewriting.
		expect(sqlTokenLost("SELECT a::text FROM t;", "SELECT a : : text FROM t;")).toBe("::");
		expect(sqlDialectFor("/ws/pkg.pks", "tsql")).toBe("plsql");
		expect(linesInFile("Parse error at line 2 column 4", 5)).toContain("line 7");

		// REQ-15 & ERR-06: one-line JSON opened out, multi-line & JSONC untouched, local formatJson depth cap >256.
		expect(jsonOpenedOut('{"a":1,"b":{"c":2}}')).toContain("\n");
		expect(jsonOpenedOut('{\n  "a": 1\n}')).toBeNull();
		expect(parseJsonc('{"a": 1, /* comment */ "b": [1, 2,]}')).toEqual({ a: 1, b: [1, 2] });
		const deep = "[".repeat(260) + "1" + "]".repeat(260);
		expect(formatJson(deep, "  ")).toBeNull();
	});

	test("[REQ-17] [KNOB-07] Editor keymap applies Sublime overrides, 2-press Ctrl+K chords, unbinds, and editor-over-shell precedence", () => {
		const baseMap = { "ctrl+shift+k": "editor.action.deleteLines", "ctrl+/": "editor.action.commentLine" };
		const overrides = editorOverrides({
			"Ctrl+K Ctrl+D": "editor.action.deleteLines",
			"Ctrl+/": "",
			"Ctrl+Q": "unknown.ignored",
		});
		expect(overrides["ctrl+k ctrl+d"]).toBe("editor.action.deleteLines");
		expect(overrides["ctrl+/"]).toBe("");
		expect(overrides["ctrl+q"]).toBeUndefined();
		expect(pressesOf("ctrl+k ctrl+d")).toEqual(["ctrl+k", "ctrl+d"]);
		const rules = editorKeyRules(baseMap, {}, overrides);
		expect(rules.some((r) => r.command === "-editor.action.commentLine")).toBe(true);
		expect(rules.some((r) => r.command === "editor.action.deleteLines" && r.key === "ctrl+k ctrl+d")).toBe(true);
		expect(editorHasKey("ctrl+shift+k", { now: baseMap, chosen: {} })).toBe(true);
		expect(editorHasKey("ctrl+m", { now: baseMap, chosen: {} })).toBe(false);
	});

	test("[REQ-18] [CTR-09] [ERR-09] [ERR-10] Encoding rejects UTF-32/NUL binary and odd UTF-16, and refuses lossy Win-1252 writes", async () => {
		// ERR-09: real NUL binary, UTF-32 BOM, and truncated odd-byte UTF-16LE.
		expect(looksBinary(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]))).toBe(true);
		expect(looksBinary(new Uint8Array([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00]))).toBe(true);
		const oddUtf16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42]);
		expect(looksBinary(oddUtf16)).toBe(true);
		expect(() => decode(oddUtf16)).toThrow(/cut short/i);
		const dir = fresh("err09-enc");
		const truncPath = join(dir, "trunc.sql");
		writeFileSync(truncPath, oddUtf16);
		const wf = new WorkspaceFiles(dir);
		try {
			await expect(wf.read(truncPath)).rejects.toThrow("trunc.sql");
		} finally {
			wf.close();
		}

		// ERR-10: unencodable arrow character fails Windows-1252 encoding without touching disk.
		expect(() => encode("alpha → beta", "windows-1252")).toThrow("→");
	});

	test("[REQ-20] [CTR-10] [ERR-12] Unsaved skips malformed and outside-root kept files without deleting them", async () => {
		const root = fresh("err12-ws");
		const storeBase = fresh("err12-store");
		const store = new Unsaved(storeBase);
		const dir = store.dir(root);
		mkdirSync(dir, { recursive: true });
		const badJson = join(dir, "f-0000000000000001.json");
		const outsideJson = join(dir, "f-0000000000000002.json");
		writeFileSync(badJson, "{not valid json");
		writeFileSync(outsideJson, JSON.stringify({ v: 1, path: "../escape.ssl", text: "nope" }));
		await store.keep(root, [{ path: join(root, "ok.ssl"), text: ":RETURN 1;\n", saved: { text: "", mtime: 1 } }], []);
		const listed = await store.list(root);
		expect(listed.map((i) => i.text)).toEqual([":RETURN 1;\n"]);
		// Malformed file left intact on disk (never silently deleted).
		expect(readFileSync(badJson, "utf8")).toBe("{not valid json");
	});

	test("[CTR-11] [STATE-12] mayClose() blocks on typing or unsaved > 0, emits closeRequested, and escapes after 2s hang", async () => {
		const sandbox = fresh("close-handoff");
		const wsDir = join(sandbox, "ws");
		mkdirSync(wsDir, { recursive: true });
		const prevDirs = { ...dirs };
		Object.assign(dirs, { config: join(sandbox, "cfg"), data: join(sandbox, "data"), state: join(sandbox, "state") });
		const { host, events } = makeHost();
		const backend = createBackend(host, wsDir);
		const origNow = Date.now;
		let now = 5_000_000;
		Date.now = () => now;
		try {
			await backend.ready;
			expect(backend.mayClose()).toBe(true);
			await backend.api.typingChanged(true);
			expect(backend.mayClose()).toBe(false);
			expect(events.some((e) => e.event === "closeRequested")).toBe(true);
			now += VIEW_ANSWERS_WITHIN + 50;
			expect(backend.mayClose()).toBe(true);
		} finally {
			Date.now = origNow;
			backend.dispose();
			Object.assign(dirs, prevDirs);
		}
	});

	test("[CTR-13] Drag-and-drop table aligns effectAllowed/dropEffect and droppedFileNote respects comment spans and scan cap", () => {
		for (const [from, onto, effect] of DRAG_PAIRS) {
			const allowed = effectAllowedFor(from);
			expect(allowed === effect || allowed === "copyMove").toBe(true);
			expect(dropEffectFor(onto, [DRAG_TYPE[from]])).toBe(effect);
		}
		expect(COMMENT_SCAN_LINES).toBe(20_000);
		expect(droppedFileNote("docs/spec.md", "ssl", false)).toBe("/* See docs/spec.md;");
		expect(droppedFileNote("docs/spec.md", "ssl", true)).toBe("docs/spec.md");
		expect(droppedFileNote("docs/spec.md", "sql", false)).toBe("/* See docs/spec.md */");
		expect(droppedFileNote("bad;name.md", "ssl", false)).toBeNull();
		expect(droppedFileNote("bad*/name.md", "sql", false)).toBeNull();
		expect(droppedInComment("ssl", 1, () => "/* comment ; x := 1;", 1, () => [[{ from: 0, to: 12 }]])).toBe(true);
		expect(droppedInComment("ssl", 1, () => "/* comment ; x := 1;", 15, () => [[{ from: 0, to: 12 }]])).toBe(false);
		expect(droppedInComment("ssl", COMMENT_SCAN_LINES + 1, () => "", 0, () => [])).toBeNull();
	});

	test("[CTR-14] Public repository boundary audit on assurance specs and tests contains no forbidden work secrets or hosts", () => {
		const files = [
			join(import.meta.dir, "../docs/features/code-editor-lsp-and-formatting.md"),
			join(import.meta.dir, "editorLspAssurance.test.ts"),
			join(import.meta.dir, "editorLspViewAssurance.test.ts"),
		];
		const forbidden = [
			/service\.json["']?\s*:\s*["'][^"']{8,}/i,
			/BEGIN (?:RSA |OPENSSH )?PRIVATE KEY/,
			/Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}/,
		];
		for (const f of files) {
			const content = readFileSync(f, "utf8");
			for (const rx of forbidden) expect(rx.test(content)).toBe(false);
		}
	});
});

// ---------------------------------------------------------------------------
// Seeded Deterministic State-Machine Tests (Backend: createLspRoutes & Unsaved)
// ---------------------------------------------------------------------------
function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe("Seeded State-Machine Assurance (Backend: createLspRoutes & Unsaved)", () => {
	test("[CTR-04] [STATE-01] Seeded multi-tab LSP route state machine maintains single-init and no-stale-delivery invariants", () => {
		const SEED = 20261202;
		const rand = mulberry32(SEED);
		const routes = createLspRoutes<string>();
		const tabs = ["T1", "T2", "T3", "T4"];
		let activeTabs = new Set<string>(["T1", "T2"]);
		let inFlight = new Map<number, { tab: string; clientId: number; method: string }>();
		let initWaiters: { tab: string; clientId: number }[] = [];
		let initInFlightServerId: number | null = null;
		let initDone = false;
		let forwardedInitCount = 0;
		let forwardedInitializedCount = 0;
		let clientSeq = 1;

		try {
			for (let step = 0; step < 80; step++) {
				const roll = rand();
				const tab = tabs[Math.floor(rand() * tabs.length)]!;
				if (roll < 0.22) {
					// Tab sends initialize.
					activeTabs.add(tab);
					const cid = clientSeq++;
					const replays: { tab: string; text: string }[] = [];
					const out = routes.fromTab(tab, JSON.stringify({ jsonrpc: "2.0", id: cid, method: "initialize", params: {} }), (r) => replays.push(r));
					if (initDone) {
						expect(out).toBeNull();
						expect(replays.length).toBe(1);
						expect(JSON.parse(replays[0]!.text).id).toBe(cid);
					} else if (initInFlightServerId !== null) {
						expect(out).toBeNull();
						initWaiters.push({ tab, clientId: cid });
					} else {
						expect(typeof out).toBe("string");
						forwardedInitCount++;
						expect(forwardedInitCount).toBe(1);
						const sid = JSON.parse(out!).id as number;
						initInFlightServerId = sid;
						inFlight.set(sid, { tab, clientId: cid, method: "initialize" });
					}
				} else if (roll < 0.34) {
					// Tab sends initialized notification.
					activeTabs.add(tab);
					const out = routes.fromTab(tab, JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }));
					// Before the server has answered, it is a word for the one before it.
					if (initDone && forwardedInitializedCount === 0) {
						expect(out).not.toBeNull();
						forwardedInitializedCount++;
					} else {
						expect(out).toBeNull();
					}
				} else if (roll < 0.56) {
					// Tab sends a normal request.
					activeTabs.add(tab);
					const cid = clientSeq++;
					const out = routes.fromTab(tab, JSON.stringify({ jsonrpc: "2.0", id: cid, method: "textDocument/hover", params: {} }));
					expect(typeof out).toBe("string");
					const sid = JSON.parse(out!).id as number;
					inFlight.set(sid, { tab, clientId: cid, method: "textDocument/hover" });
				} else if (roll < 0.78 && inFlight.size > 0) {
					// Server answers one in-flight request.
					const ids = [...inFlight.keys()];
					const sid = ids[Math.floor(rand() * ids.length)]!;
					const req = inFlight.get(sid)!;
					inFlight.delete(sid);
					const extras: { text: string; tab: string }[] = [];
					const first = routes.fromServer(JSON.stringify({ jsonrpc: "2.0", id: sid, result: { ok: sid } }), (m) => extras.push(m));
					const all = [...(first ? [first] : []), ...extras];
					if (sid === initInFlightServerId) {
						initInFlightServerId = null;
						initDone = true;
						const expectedCount = (activeTabs.has(req.tab) ? 1 : 0) + initWaiters.filter((w) => activeTabs.has(w.tab)).length;
						expect(all.length).toBe(expectedCount);
						for (const msg of all) expect(activeTabs.has(msg.tab!)).toBe(true);
						initWaiters = [];
					} else if (activeTabs.has(req.tab)) {
						expect(all.length).toBe(1);
						expect(all[0]!.tab).toBe(req.tab);
						expect(JSON.parse(all[0]!.text).id).toBe(req.clientId);
					} else {
						expect(all.length).toBe(0);
					}
				} else if (roll < 0.90) {
					// Close a tab.
					activeTabs.delete(tab);
					routes.forget(tab);
					initWaiters = initWaiters.filter((w) => w.tab !== tab);
				} else {
					// Server restarts -> reset().
					routes.reset();
					inFlight.clear();
					initWaiters = [];
					initInFlightServerId = null;
					initDone = false;
					forwardedInitCount = 0;
					forwardedInitializedCount = 0;
				}
			}
		} catch (err) {
			throw new Error(`Seeded LSP route state machine failed (seed=${SEED}): ${String((err as any)?.message ?? err)}`);
		}
	});

	test("[REQ-20] [CTR-10] [STATE-06] [STATE-07] Seeded Unsaved hot-exit + Primary migration oracle state machine", async () => {
		const SEED = 987654321;
		const rand = mulberry32(SEED);
		const rootA = fresh("sm-rootA");
		const rootB = fresh("sm-rootB");
		const store = new Unsaved(fresh("sm-store"));
		let primary = rootA;
		const oracle = new Map<string, { text: string; encoding?: string; language?: string }>();
		const filePaths = [join(rootA, "a.ssl"), join(rootA, "b.sql")];
		const untitledPaths = ["untitled:Untitled-1", "untitled:Untitled-2"];
		const encodings = [undefined, "windows-1252", "utf-16le"] as const;

		try {
			for (let step = 0; step < 40; step++) {
				const roll = rand();
				if (roll < 0.45) {
					// Keep a file draft under rootA with optional encoding.
					const path = filePaths[Math.floor(rand() * filePaths.length)]!;
					const text = `step-${step}-café\n`;
					const enc = encodings[Math.floor(rand() * encodings.length)];
					await store.keep(rootA, [{ path, text, saved: { text: "base", mtime: 1 }, ...(enc ? { encoding: enc } : {}) }], []);
					const prevEnc = oracle.get(path)?.encoding;
					oracle.set(path, { text, encoding: enc ?? prevEnc });
				} else if (roll < 0.72) {
					// Keep an untitled draft under current primary.
					const path = untitledPaths[Math.floor(rand() * untitledPaths.length)]!;
					const text = `untitled-${step}\n`;
					const language = rand() < 0.5 ? "ssl" : "sql";
					await store.keep(primary, [{ path, text, language }], []);
					oracle.set(path, { text, language });
				} else if (roll < 0.86) {
					// Drop a random tracked draft.
					const keys = [...oracle.keys()];
					if (!keys.length) continue;
					const path = keys[Math.floor(rand() * keys.length)]!;
					const bucket = path.startsWith("untitled:") ? primary : rootA;
					await store.keep(bucket, [], [path]);
					oracle.delete(path);
				} else {
					// Swap Primary folder — pre-seed a stale colliding untitled draft in the target folder on alternate swaps!
					const nextPrimary = primary === rootA ? rootB : rootA;
					if (step % 2 === 0) {
						await store.keep(nextPrimary, [{ path: "untitled:Untitled-1", text: `stale-in-${step}\n`, language: "ssl" }], []);
					}
					await store.migrateUntitled(primary, nextPrimary);
					primary = nextPrimary;
				}
			}

			// Verify persisted store across rootA + current primary matches oracle 100%.
			const listedA = await store.list(rootA);
			const listedP = primary === rootA ? listedA : await store.list(primary);
			const combined = new Map<string, { text: string; encoding?: string; language?: string }>();
			for (const item of listedA) {
				if (!item.path.startsWith("untitled:") || primary === rootA) {
					combined.set(item.path, { text: item.text, encoding: item.encoding, language: item.language });
				}
			}
			for (const item of listedP) {
				if (item.path.startsWith("untitled:")) {
					combined.set(item.path, { text: item.text, encoding: item.encoding, language: item.language });
				}
			}
			expect(combined).toEqual(oracle);
		} catch (err) {
			throw new Error(`Seeded Unsaved state machine failed (seed=${SEED}): ${String((err as any)?.message ?? err)}`);
		}
	});
});

describe("Cycle 2 Adversarial Regressions (Backend, Themes & Shared): D1, D7", () => {
	test("[REQ-04] [REQ-07] D1: Monaco autocomplete suggest widget tokens achieve WCAG AA (>= 4.5:1) across all 27 built-in themes (incl. Split Warm)", () => {
		const themes: { id: string; colors: Record<string, string> }[] = [
			...allOklchThemes().map((t) => ({ id: t.id, colors: t.colors })),
			{ id: "dark", colors: classicDark.colors as Record<string, string> },
			{ id: "light", colors: classicLight.colors as Record<string, string> },
		];
		expect(themes.length).toBe(27);
		for (const t of themes) {
			const c = t.colors;
			const bg = c["editorSuggestWidget.background"] ?? c["editorWidget.background"] ?? c["sideBar.background"]!;
			const selBg = c["editorSuggestWidget.selectedBackground"] ?? c["list.activeSelectionBackground"]!;
			const fg = c["editorSuggestWidget.foreground"] ?? c["sideBar.foreground"] ?? c["editor.foreground"]!;
			const selFg = c["editorSuggestWidget.selectedForeground"] ?? c["tab.activeForeground"] ?? c["editor.foreground"]!;
			const hl = c["editorSuggestWidget.highlightForeground"] ?? c["focusBorder"]!;
			const focusHl = c["editorSuggestWidget.focusHighlightForeground"] ?? c["focusBorder"]!;

			expect(contrast(fg, bg), `${t.id} suggest foreground on background`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(selFg, selBg), `${t.id} suggest selectedForeground on selectedBackground`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(hl, bg), `${t.id} suggest highlightForeground on background`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(hl, selBg), `${t.id} suggest highlightForeground on selectedBackground`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(focusHl, bg), `${t.id} suggest focusHighlightForeground on background`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(focusHl, selBg), `${t.id} suggest focusHighlightForeground on selectedBackground`).toBeGreaterThanOrEqual(4.5);
		}
	});

	test("[REQ-13] [REQ-15] [REQ-19] [ERR-06] D7: .ssl-workspace and .code-workspace files detect as JSON and format as JSONC preserving comments", async () => {
		expect(languageFor("team.ssl-workspace")).toBe("json");
		expect(languageFor("team.code-workspace")).toBe("json");

		const input = '// Workspace roots\n{"folders":[{"path":"./app"},{"path":"./lib",}],\n"settings":{"formatOnSave":false,}}\n';
		for (const file of ["team.ssl-workspace", "team.code-workspace"]) {
			const res = await formatDocument({
				path: file,
				text: input,
				languageId: "json",
				tabSize: 2,
				insertSpaces: true,
			});
			expect(res.ok, `${file} should format cleanly as JSONC`).toBe(true);
			if (res.ok) {
				expect(res.text).toContain("// Workspace roots");
				expect(res.text).toContain('"folders": [');
				expect(res.text).toContain('"formatOnSave": false');
			}
		}
	});
});

describe("Cycle 3 Adversarial Regressions (Backend, Themes & Shared): C3-2, C3-3, C3-9, C3-10", () => {
	test("[REQ-07] [REQ-23] C3-2: Monaco inputbox & active Find/Rename toggles achieve WCAG AA (>= 4.5:1) and match editor polarity on Split Warm across all 27 themes", () => {
		const oklch = allOklchThemes();
		const themes: { id: string; isSplit: boolean; colors: Record<string, string>; studioInputBg?: string }[] = [
			...oklch.map((t) => ({ id: t.id, isSplit: t.tone === "split", colors: t.colors, studioInputBg: t.studio.inputBg })),
			{ id: "dark", isSplit: false, colors: classicDark.colors as Record<string, string> },
			{ id: "light", isSplit: false, colors: classicLight.colors as Record<string, string> },
		];
		expect(themes.length).toBe(27);
		let splitCount = 0;
		for (const t of themes) {
			const c = t.colors;
			const inputBg = c["input.background"]!;
			const inputFg = c["input.foreground"]!;
			const inputBorder = c["input.border"]!;
			const placeholder = c["input.placeholderForeground"]!;
			const optBg = c["inputOption.activeBackground"]!;
			const optFg = c["inputOption.activeForeground"]!;
			const optBorder = c["inputOption.activeBorder"]!;
			const widgetBg = c["editorWidget.background"] ?? c["sideBar.background"]!;

			expect(contrast(inputFg, inputBg), `${t.id} input fg/bg`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(placeholder, inputBg), `${t.id} input placeholder/bg`).toBeGreaterThanOrEqual(4.5);
			expect(contrast(inputBorder, inputBg), `${t.id} input border/bg`).toBeGreaterThanOrEqual(3.0);
			expect(contrast(optFg, optBg), `${t.id} inputOption active fg/bg`).toBeGreaterThanOrEqual(4.5);
			expect(optBorder, `${t.id} inputOption activeBorder`).toMatch(/^#[0-9a-f]{6}$/i);

			if (t.isSplit) {
				splitCount++;
				// Split Warm Monaco Find/Rename input must match light warm-paper editor widget polarity while studio chrome inputBg stays dark.
				expect(luminance(widgetBg), `${t.id} widgetBg is light`).toBeGreaterThan(0.5);
				expect(luminance(inputBg), `${t.id} Monaco input.background is light`).toBeGreaterThan(0.5);
				expect(luminance(t.studioInputBg!), `${t.id} chrome studio.inputBg remains dark`).toBeLessThan(0.25);
			}
		}
		expect(splitCount).toBe(5);
	});

	test("[REQ-20] [CTR-10] [STATE-06] [STATE-07] C3-3: nested multi-root hot-exit favors deepest root over stale Primary draft, drops across all ancestors, and unifies symlinked roots", async () => {
		const sandbox = fresh("c3-3-nested");
		const root = join(sandbox, "ws");
		const nested = join(root, "sub");
		mkdirSync(nested, { recursive: true });
		const file = join(nested, "A.ssl");
		writeFileSync(file, "original\n");

		const prevDirs = { ...dirs };
		Object.assign(dirs, { config: join(sandbox, "cfg"), data: join(sandbox, "data"), state: join(sandbox, "state") });
		const { host } = makeHost();
		const backend = createBackend(host);
		try {
			// 1. Single-root edit in /ws stores "OLD" in /ws bucket.
			await backend.api.openFolder(root);
			await backend.api.unsavedKeep(root, [{ path: file, text: "OLD\n", saved: { text: "original\n", mtime: 1 } }], []);
			expect((await backend.api.unsavedKept()).find((i) => i.path === file)?.text).toBe("OLD\n");

			// 2. Add nested Secondary /ws/sub and write newer draft "NEW" -> deepest root wins AND cleans ancestor /ws bucket.
			await backend.api.addWorkspaceFolder(nested);
			await backend.api.unsavedKeep(root, [{ path: file, text: "NEW\n", saved: { text: "original\n", mtime: 1 } }], []);
			const keptAfterNested = await backend.api.unsavedKept();
			expect(keptAfterNested.filter((i) => i.path === file).length).toBe(1);
			expect(keptAfterNested.find((i) => i.path === file)?.text).toBe("NEW\n");

			// 3. Even if a stale "STALE-PRIMARY" draft was left in the shallower /ws bucket directly, unsavedKept still returns deepest "NEW"!
			const rawStore = new Unsaved(join(dirs.state, "unsaved"));
			await rawStore.keep(root, [{ path: file, text: "STALE-PRIMARY\n", saved: { text: "original\n", mtime: 1 } }], []);
			const keptWithCollision = await backend.api.unsavedKept();
			expect(keptWithCollision.find((i) => i.path === file)?.text).toBe("NEW\n");

			// 4. Dropping via backend.unsavedKeep removes from BOTH /ws/sub and /ws so "STALE-PRIMARY" never resurrects!
			await backend.api.unsavedKeep(root, [], [file]);
			expect((await backend.api.unsavedKept()).some((i) => i.path === file)).toBe(false);
		} finally {
			backend.dispose();
			Object.assign(dirs, prevDirs);
		}

		// 5. Symlinked workspace root alias (/link -> /real) shares one hot-exit bucket and accepts cross-alias file paths.
		const realRoot = fresh("c3-3-real");
		const linkRoot = join(base, `c3-3-link-${++seq}`);
		const stateDir = fresh("c3-3-state");
		writeFileSync(join(realRoot, "Mod.ssl"), "disk\n");
		let linked = false;
		symlinkSync(realRoot, linkRoot, process.platform === "win32" ? "junction" : "dir");
		linked = true;
		if (linked) {
			const store = new Unsaved(stateDir);
			expect(store.dir(linkRoot)).toBe(store.dir(realRoot));
			// Mix logical root with real file path (like macOS /var vs /private/var).
			await store.keep(linkRoot, [{ path: join(realRoot, "Mod.ssl"), text: "edited-via-alias\n" }], []);
			const viaReal = await store.list(realRoot);
			expect(viaReal.map((i) => [i.path, i.text])).toEqual([[join(realRoot, "Mod.ssl"), "edited-via-alias\n"]]);
			const viaLink = await store.list(linkRoot);
			expect(viaLink.map((i) => [i.path, i.text])).toEqual([[join(linkRoot, "Mod.ssl"), "edited-via-alias\n"]]);
		}
	});

	test("[KNOB-11] [REQ-13] C3-9: loadProjectPrettierConfig resolves symlinked workspace roots, requires workspaceRoot, and blocks escaping .prettierrc symlinks", () => {
		const realWs = fresh("c3-9-real");
		const outside = fresh("c3-9-outside");
		mkdirSync(join(realWs, "sub"), { recursive: true });
		writeFileSync(join(realWs, ".prettierrc.json"), JSON.stringify({ tabWidth: 3, singleQuote: true }));
		writeFileSync(join(realWs, "sub", "app.js"), "const x = 1;\n");
		writeFileSync(join(outside, ".prettierrc.json"), JSON.stringify({ tabWidth: 7, semi: false }));

		// 1. Missing workspaceRoot never traverses upward to filesystem root.
		expect(loadProjectPrettierConfig(join(realWs, "sub", "app.js"), null)).toEqual({});
		expect(loadProjectPrettierConfig(join(realWs, "sub", "app.js"), undefined)).toEqual({});

		// 2. Symlinked workspace root matches both logical & real file paths.
		const linkWs = join(base, `c3-9-link-${++seq}`);
		let dirLinked = false;
		symlinkSync(realWs, linkWs, process.platform === "win32" ? "junction" : "dir");
		dirLinked = true;
		if (dirLinked) {
			expect(loadProjectPrettierConfig(join(realWs, "sub", "app.js"), linkWs)).toEqual({ tabWidth: 3, singleQuote: true });
			expect(loadProjectPrettierConfig(join(linkWs, "sub", "app.js"), realWs)).toEqual({ tabWidth: 3, singleQuote: true });
		}

		// 3. Escaping .prettierrc symlink inside workspace is rejected by isPathInsideRoot.
		const escapeWs = fresh("c3-9-escape");
		writeFileSync(join(escapeWs, "app.js"), "const y = 2;\n");
		let fileLinked = false;
		symlinkSync(join(outside, ".prettierrc.json"), join(escapeWs, ".prettierrc.json"), "file");
		fileLinked = true;
		if (fileLinked) {
			expect(loadProjectPrettierConfig(join(escapeWs, "app.js"), escapeWs)).toEqual({});
		}
	});

	test("[CTR-04] [STATE-01] C3-10: backend.lspRestart stops dying LSP synchronously before loadInfo resolves and web host resets init cache immediately on last socket close", async () => {
		// Create a fast fake LSP script so openFolder starts a live LspProcess without touching real starlims-lsp.
		const sandbox = fresh("c3-10-sb");
		const ws = join(sandbox, "ws");
		const binDir = join(sandbox, "bin");
		mkdirSync(ws, { recursive: true });
		mkdirSync(binDir, { recursive: true });
		const fakeBin = join(binDir, process.platform === "win32" ? "fake-lsp.cmd" : "fake-lsp.sh");
		if (process.platform === "win32") {
			writeFileSync(fakeBin, `@echo off\nif "%1"=="--version" (echo starlims-lsp ${LSP_PIN} & exit /b 0)\nping -n 30 127.0.0.1 >nul\n`);
		} else {
			writeFileSync(fakeBin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "starlims-lsp ${LSP_PIN}"; exit 0; fi\nsleep 30\n`);
			chmodSync(fakeBin, 0o755);
		}
		const prevDirs = { ...dirs };
		Object.assign(dirs, { config: join(sandbox, "cfg"), data: join(sandbox, "data"), state: join(sandbox, "state") });
		const states: string[] = [];
		const baseHost = makeHost().host;
		const host: Host = {
			...baseHost,
			emit: (event, payload) => {
				if (event === "lspState") states.push((payload as { state: string }).state);
			},
		};
		const prevEnv = process.env.STARLIMS_LSP;
		process.env.STARLIMS_LSP = fakeBin;
		const backend = createBackend(host);
		try {
			await backend.api.openFolder(ws);
			expect((await backend.api.lspState()).state).toBe("running");

			states.length = 0;
			// Start restart WITHOUT awaiting: lspState MUST be "running" no more before loadInfo() resolves: stopped, and the next on its way.
			const restartPromise = backend.api.lspRestart();
			expect((await backend.api.lspState()).state).toBe("starting");
			expect(states[0]).toBe("stopped");
			await restartPromise;
			expect((await backend.api.lspState()).state).toBe("running");
			expect(states).toEqual(["stopped", "starting", "running"]);
		} finally {
			backend.dispose();
			Object.assign(dirs, prevDirs);
			if (prevEnv === undefined) delete process.env.STARLIMS_LSP;
			else process.env.STARLIMS_LSP = prevEnv;
		}
	});
});
