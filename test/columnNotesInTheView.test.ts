// A column that the project's tables do not have, as the window and the agent are told of it (src/view/columnCheck.ts):
// the real view against a backend and a language server that are functions here. The rule has its own tests in
// unknownColumns.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { lineStarts } from "../src/shared/lexicalTokens";
import { createFileFilter } from "../src/shared/fileGlob";
import type { DocFile } from "../src/shared/protocol";
import { searchPattern, type SearchOptions } from "../src/shared/searchPattern";
import { asked, connectTestRpc, disconnectTestRpc, documents, files, first, handshake, lsp, openFile, resetAll, SILENT, type Sent, serverRuns, session, setState, sleep, typeInto } from "./viewWithFakeServer";

const { useProject } = await import("../src/view/project");
const { diagnostics } = await import("../src/view/lsp/session");
const { changes, newProblems, runEditorTool, setChanges, waits } = await import("../src/view/agent/editorTools");

const TABLES = "CREATE TABLE GAUGES (GAUGE_ID INT, RIVER VARCHAR(40), ZERO_M REAL);\nCREATE TABLE LEVELS (GAUGE_ID INT, LEVEL_CM INT);\n";
const SCHEMA = "/ws/schema/tables.sql";
const table = (over: Partial<DocFile> = {}): DocFile => ({ path: SCHEMA, name: "tables.sql", group: "schema", kind: "", exists: true, title: "tables", mtime: files.disk.get(SCHEMA)?.mtime, schemaObjects: ["GAUGES", "LEVELS"], ...over });

let documentsThere: () => DocFile[];
let calls: string[];
let stop: (() => void) | undefined;

/** What the project's search finds, line by line as it does, in the files it is told to look in. */
function hitsOf(query: string, options: SearchOptions) {
	const [takes, sought] = [createFileFilter(options.include), searchPattern(query, options)];
	return [...files.disk].flatMap(([path, { text }]) => (takes(path.slice("/ws/".length)) ? text.split(/\r?\n/).flatMap((line, at) => ((sought.lastIndex = 0), sought.test(line) ? [{ path, line: at + 1, column: 1, length: 1, text: line }] : [])) : []));
}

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
	documentsThere = () => [table()];
	files.disk.set(SCHEMA, { text: TABLES, mtime: 1 });
	first.answers = (method, args) => {
		calls.push(method === "read" ? `read ${args[0]}` : method);
		if (method === "docs") return documentsThere();
		if (method === "searchScan") return { hits: hitsOf(String(args[0]), args[1] as SearchOptions), timedOut: false };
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
		files.disk.set("/ws/src/Update7.ssl", { text: 'RunSQL("ALTER TABLE GAUGES ADD STATION INT");', mtime: 1 });
		await put("/ws/src/Report.ssl", `${SCRIPT}LSelect("SELECT STATION FROM LEVELS");\n`);
		await soon(() => said("/ws/src/Report.ssl"), ["3:17 LEVELS has no column STATION."]);
		files.disk.delete(SCHEMA);
		documentsThere = () => [table({ mtime: 9 })];
		setState((s) => void (s.treeVersion += 1));
		flush();
		await soon(() => said("/ws/src/Report.ssl"), []);
	});

	test("a change of the table counts wherever a script or a file of SQL makes it, also where it is not understood", async () => {
		const changed: [string, string][] = [
			["src/Update7.ssl.txt", 'RunSQL("ALTER TABLE GAUGES ADD STATION INT");'],
			["src/Update8.ds.txt", 'RunSQL("ALTER TABLE\r\n\tGAUGES\r\nADD STATION INT");'],
			["db/07.sql", "PROMPT The gauge's station\r\nALTER TABLE\r\n  GAUGES\r\nADD STATION INT;"],
			["db/08.sql", "BEGIN\n  EXECUTE IMMEDIATE q'[ALTER TABLE GAUGES ADD (STATION NUMBER)]';\nEND;"],
			["db/oracle.sql", "CREATE TABLE GAUGES (GAUGE_ID NUMBER, STATION NUMBER);"],
			["db/names.sql", "CREATE OR REPLACE SYNONYM GAUGES FOR ARCHIVE.STATIONS;"],
			["schema/09.sql", "PROMPT The gauge's station\nALTER TABLE GAUGES ADD STATION INT;"],
		];
		await put("/ws/src/Report.ssl", SCRIPT);
		for (const [path, text] of changed) {
			await soon(() => [path, said("/ws/src/Report.ssl")], [path, ["2:34 GAUGES has no column STATION."]]);
			savedElsewhere(`/ws/${path}`, text);
			await soon(() => [path, said("/ws/src/Report.ssl")], [path, []]);
			files.disk.delete(`/ws/${path}`);
			setState((s) => void (s.treeVersion += 1));
			flush();
		}
	}, 20_000);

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
	const edit = (old_text: string, new_text: string, path = "src/Report.ssl") => runEditorTool({ name: "edit", args: { path, old_text, new_text } });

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

	test("nothing of it by a server that has fallen silent, and its edit is made and answered all the same", async () => {
		await put("/ws/src/Flow.ssl", SCRIPT);
		await soon(() => said("/ws/src/Flow.ssl").length, 1);
		(documents.get("/ws/src/Flow.ssl")!.model as any).deltaDecorations = () => [];
		const usual = { ...waits };
		Object.assign(waits, { server: 200, moment: 100 });
		lsp.answers = () => SILENT;
		try {
			const answer = await Promise.race([edit("x := 1;", 'x := LSearch("SELECT LEVEL_M FROM LEVELS", 0);', "src/Flow.ssl"), sleep(4000).then(() => null)]);
			expect(documents.get("/ws/src/Flow.ssl")!.model.getValue()).toStartWith("x := LSearch(");
			expect(answer?.text).toBe("Changed src/Flow.ssl.\nThe language server did not answer, so this is not checked.");
			// What the columns were before is not known, so none that is noted later is called new.
			lsp.answers = answers;
			typeInto("/ws/src/Flow.ssl", "\n");
			await soon(() => said("/ws/src/Flow.ssl").length, 2);
			expect(newProblems(snapshot(changes).list[0]!)).toEqual([]);
		} finally {
			Object.assign(waits, usual);
		}
	}, 20_000);

	test("nor is a column called new that was there before, where the tables were not looked through in time", async () => {
		// The project's tables are known by now, and what changes this one is not.
		await put("/ws/src/Report.ssl", SCRIPT);
		await soon(() => said("/ws/src/Report.ssl").length, 1);
		const answer = first.answers;
		first.answers = async (method, args) => {
			if (method === "searchScan") await sleep(600);
			return answer(method, args);
		};
		const usual = waits.moment;
		waits.moment = 100;
		try {
			await put("/ws/queries/slow.sql", "SELECT LEVEL_M FROM LEVELS;\n");
			(documents.get("/ws/queries/slow.sql")!.model as any).deltaDecorations = () => [];
			expect((await edit("LEVELS;", "LEVELS;\nSELECT RIVER FROM GAUGES;", "queries/slow.sql")).text).toBe("Changed queries/slow.sql.");
			await soon(() => said("/ws/queries/slow.sql"), ["1:8 LEVELS has no column LEVEL_M."]);
			expect(newProblems(snapshot(changes).list[0]!)).toEqual([]);
		} finally {
			waits.moment = usual;
		}
	}, 20_000);
});
