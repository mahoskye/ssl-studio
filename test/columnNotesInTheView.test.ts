// A column that the project's tables do not have, as the window and the agent are told of it (src/view/columnCheck.ts):
// the real view against a backend and a language server that are functions here. The rule has its own tests in
// unknownColumns.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { lineStarts } from "../src/shared/lexicalTokens";
import type { DocFile, SearchHit } from "../src/shared/protocol";
import { asked, connectTestRpc, disconnectTestRpc, documents, files, first, handshake, lsp, openFile, resetAll, type Sent, serverRuns, session, setState, sleep, typeInto } from "./viewWithFakeServer";

const { useProject } = await import("../src/view/project");
const { diagnostics } = await import("../src/view/lsp/session");
const { changes, newProblems, runEditorTool, setChanges } = await import("../src/view/agent/editorTools");

const TABLES = "CREATE TABLE GAUGES (GAUGE_ID INT, RIVER VARCHAR(40), ZERO_M REAL);\nCREATE TABLE LEVELS (GAUGE_ID INT, LEVEL_CM INT);\n";
const SCHEMA = "/ws/schema/tables.sql";
const table = (over: Partial<DocFile> = {}): DocFile => ({ path: SCHEMA, name: "tables.sql", group: "schema", kind: "", exists: true, title: "tables", mtime: files.disk.get(SCHEMA)?.mtime, schemaObjects: ["GAUGES", "LEVELS"], ...over });

let documentsThere: () => DocFile[];
let elsewhere: SearchHit[];
let calls: string[];
let stop: (() => void) | undefined;

/** What the server read as SSL in a text: its strings. Of an SQL data source only the directive above the SQL. */
function lexicalOf(text: string) {
	const starts = lineStarts(text);
	const at = (offset: number) => {
		const line = starts.findLastIndex((start) => start <= offset);
		return { line, character: offset - starts[line]! };
	};
	const read = /^:\w+ := \w+;/.test(text) ? [...text.matchAll(/^:\w+ := \w+;/g)] : /^\s*SELECT/i.test(text) ? [] : [...text.matchAll(/"[^"]*"/g)];
	return read.map((m) => ({ kind: m[0][0] === '"' ? "string" : "keyword", range: { start: at(m.index), end: at(m.index + m[0].length) } }));
}
const open = new Map<string, { version: number; text: string }>();
function answers({ method, params }: Sent): unknown {
	if (method === "initialize") return { ...handshake, capabilities: { ...handshake.capabilities, experimental: { ssl: { lexicalTokens: 1 } } } };
	if (method === "ssl/lexicalTokens") {
		for (const { method: told, params: p } of lsp.sent) if (told === "textDocument/didOpen" && p.textDocument.uri === params.textDocument.uri) open.set(p.textDocument.uri, p.textDocument);
		const now = documents.values().find((d) => d.model.uri.toString() === params.textDocument.uri)?.model;
		const sent = open.get(params.textDocument.uri);
		return { version: now?.getVersionId() ?? sent?.version, tokens: lexicalOf(now?.getValue() ?? sent?.text ?? "") };
	}
	return null;
}

const notesAt = (path: string) => (snapshot(diagnostics)[documents.get(path)!.model.uri.toString()] ?? []).filter((d) => d.source === "schema");
const said = (path: string) => notesAt(path).map((d) => `${d.line}:${d.column} ${d.message}`);
/** Waits until something is so. What follows typing comes half a second after it. */
const soon = async (what: () => unknown, is: unknown) => {
	for (let i = 0; i < 300 && !Bun.deepEquals(what(), is); i++) await sleep(10);
	expect(what()).toEqual(is as any);
};
/** Long enough for a check that says nothing to have been made. */
const settled = () => sleep(700);
const put = async (path: string, text: string) => {
	files.disk.set(path, { text, mtime: (files.disk.get(path)?.mtime ?? 0) + 1 });
	await openFile(path, { keep: true });
	flush();
};
const savedElsewhere = (path: string, text: string) => {
	files.disk.set(path, { text, mtime: (files.disk.get(path)?.mtime ?? 0) + 1 });
	setState((s) => void (s.treeVersion += 1));
	flush();
};

beforeAll(connectTestRpc);
afterAll(async () => {
	stop?.();
	await disconnectTestRpc();
});
beforeEach(async () => {
	stop?.();
	resetAll();
	open.clear();
	calls = [];
	elsewhere = [];
	documentsThere = () => [table()];
	files.disk.set(SCHEMA, { text: TABLES, mtime: 1 });
	first.answers = (method, args) => {
		calls.push(method === "read" ? `read ${args[0]}` : method);
		if (method === "docs") return documentsThere();
		if (method === "searchScan") return { hits: elsewhere, timedOut: false };
		return undefined;
	};
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any;
		s.treeVersion += 1;
	});
	setChanges((s) => void (s.list = []));
	createRoot((dispose) => {
		useProject();
		stop = dispose;
	});
	flush();
	await serverRuns(answers);
});

const SCRIPT = 'x := 1;\r\naRows := LSelect1("SELECT RIVER, STATION FROM GAUGES");\r\n';

describe("in an open file", () => {
	test("a missing column is a warning at its name, and goes when the table's file has it", async () => {
		await put("/ws/src/Report.ssl", SCRIPT);
		await soon(() => said("/ws/src/Report.ssl"), ["2:34 GAUGES has no column STATION."]);
		expect(notesAt("/ws/src/Report.ssl")[0]).toMatchObject({ severity: 2, code: "unknown-column", source: "schema", endLine: 2, endColumn: 41 });
		savedElsewhere(SCHEMA, `${TABLES}ALTER TABLE GAUGES ADD STATION INT;\n`);
		await soon(() => said("/ws/src/Report.ssl"), []);
	});

	test("it comes when typing has settled, and goes with the file", async () => {
		await put("/ws/src/Report.ssl", "x := 1;\n");
		await settled();
		expect(said("/ws/src/Report.ssl")).toEqual([]);
		typeInto("/ws/src/Report.ssl", 'LSelect("SELECT STATION FROM LEVELS");\n');
		await sleep(100);
		expect(said("/ws/src/Report.ssl")).toEqual([]);
		await soon(() => said("/ws/src/Report.ssl"), ["1:17 LEVELS has no column STATION."]);
		const uri = documents.get("/ws/src/Report.ssl")!.model.uri.toString();
		documents.get("/ws/src/Report.ssl")!.model.dispose();
		expect(snapshot(diagnostics)[uri] ?? []).toEqual([]);
	});

	test("in a data source below its directives, and in a file of SQL", async () => {
		await put("/ws/src/Gauges.ds", ":NULLASBLANK := true;\nSELECT RIVER,\n  STATION FROM GAUGES\n");
		await put("/ws/queries/low.sql", "SELECT GAUGE_ID FROM LEVELS;\nSELECT LEVEL_M FROM LEVELS;\n");
		await soon(() => said("/ws/src/Gauges.ds"), ["3:3 GAUGES has no column STATION."]);
		await soon(() => said("/ws/queries/low.sql"), ["2:8 LEVELS has no column LEVEL_M."]);
	});

	test("what is written into the table's open file counts before it is saved", async () => {
		await put(SCHEMA, TABLES);
		await put("/ws/src/Report.ssl", SCRIPT);
		await soon(() => said("/ws/src/Report.ssl"), ["2:34 GAUGES has no column STATION."]);
		typeInto(SCHEMA, "ALTER TABLE GAUGES ADD STATION INT;\n");
		await soon(() => said("/ws/src/Report.ssl"), []);
	});

	test("nothing is said of a table that a script elsewhere in the project changes, or that cannot be read", async () => {
		elsewhere = [{ path: "/ws/src/Update7.ssl", line: 3, column: 9, length: 18, text: 'RunSQL("ALTER TABLE GAUGES ADD STATION INT");' }];
		await put("/ws/src/Report.ssl", `${SCRIPT}LSelect("SELECT STATION FROM LEVELS");\n`);
		await soon(() => said("/ws/src/Report.ssl"), ["3:17 LEVELS has no column STATION."]);
		files.disk.delete(SCHEMA);
		documentsThere = () => [table({ mtime: 9 })];
		setState((s) => void (s.treeVersion += 1));
		flush();
		await soon(() => said("/ws/src/Report.ssl"), []);
	});

	test("where the project describes no table nothing is asked or read for it", async () => {
		documentsThere = () => [table({ path: "/ws/docs/a.md", name: "a.md", group: "docs", schemaObjects: undefined })];
		savedElsewhere("/ws/docs/a.md", "# A\n");
		await put("/ws/src/Report.ssl", SCRIPT);
		await settled();
		expect(said("/ws/src/Report.ssl")).toEqual([]);
		expect(asked("ssl/lexicalTokens")).toEqual([]);
		expect(calls.filter((call) => call === "searchScan" || call === `read ${SCHEMA}`)).toEqual([]);
	});
});

describe("the agent is told", () => {
	const sound = async <T>(work: () => Promise<T>): Promise<T> => {
		const { analyze, findingsNow } = session;
		session.analyze = (async () => ({ diagnostics: [], symbols: [], timedOut: false })) as any;
		session.findingsNow = (async () => []) as any;
		try {
			return await work();
		} finally {
			Object.assign(session, { analyze, findingsNow });
		}
	};
	const edit = (old_text: string, new_text: string) => runEditorTool({ name: "edit", args: { path: "src/Report.ssl", old_text, new_text } });

	test("of a missing column by its check, which said nothing was wrong", async () => {
		await put("/ws/src/Report.ssl", SCRIPT);
		await soon(() => said("/ws/src/Report.ssl").length, 1);
		await sound(async () => {
			const { text } = await runEditorTool({ name: "check", args: { path: "src/Report.ssl" } });
			expect(text).toBe("Found:\n- WARN Line 2:34 [unknown-column]: GAUGES has no column STATION.");
			await put("/ws/queries/low.sql", "SELECT LEVEL_M FROM LEVELS;\n");
			expect((await runEditorTool({ name: "check", args: { path: "queries/low.sql" } })).text).toContain("LEVELS has no column LEVEL_M.");
		});
	});

	test("of one that its edit brought, and not of one that was there before", async () => {
		await put("/ws/src/Report.ssl", SCRIPT);
		await soon(() => said("/ws/src/Report.ssl").length, 1);
		// The marks on the agent's lines are Monaco's, which this model is not.
		(documents.get("/ws/src/Report.ssl")!.model as any).deltaDecorations = () => [];
		await sound(async () => {
			expect((await edit("x := 1;", "x := 2;")).text).toContain("The language server finds nothing new.");
			await settled();
			const change = () => snapshot(changes).list[0]!;
			expect(newProblems(change())).toEqual([]);
			const { text } = await edit("x := 2;", 'x := LSearch("SELECT LEVEL_M FROM LEVELS", 0);');
			expect(text).toContain("Found since this change:\n- WARN Line 1:22 [unknown-column]: LEVELS has no column LEVEL_M.");
			expect(text).not.toContain("STATION");
			await soon(() => newProblems(change()).map((d) => d.message), ["LEVELS has no column LEVEL_M."]);
		});
	});
});
