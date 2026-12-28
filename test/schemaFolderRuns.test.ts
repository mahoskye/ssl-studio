// A data source is run on this computer against tables made from the project's own .sql files (ADR 0055). Those lie
// where the project keeps them: anywhere in its schema folder, and in the schema folders of the libraries it uses.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DebugManager } from "../src/bun/debug";
import { discoverWorkspaceSqlFixtures, LocalSqlExecutionError, runLocalSqlDataSource } from "../src/bun/localSqlRunner";
import type { DebugEvent, DebugLaunchRequest } from "../src/shared/debugProtocol";

const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A folder of its own with these files in it. */
function folder(files: Record<string, string | Buffer>): string {
	const root = mkdtempSync(join(tmpdir(), "schema-runs-"));
	made.push(root);
	put(root, files);
	return root;
}
function put(root: string, files: Record<string, string | Buffer>) {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true });
		writeFileSync(join(root, name), text);
	}
}

/** Runs a query on what the open folders' schema folders hold. The first is the project's own. */
function run(roots: string[], sqlText: string) {
	return runLocalSqlDataSource({ sqlText, isDataSource: false, parameters: [], fixturePaths: discoverWorkspaceSqlFixtures(roots, "schema", roots[0]), workspaceRoots: roots });
}
/** What a query says that fails. */
function failure(work: () => unknown): LocalSqlExecutionError {
	try {
		work();
	} catch (e) {
		if (e instanceof LocalSqlExecutionError) return e;
		throw e;
	}
	throw new Error("The query ran.");
}

const STATIONS = "CREATE TABLE GAUGE_STATIONS (STATION_ID INT PRIMARY KEY, RIVER TEXT, ZERO_M REAL);\n";
const STATION_ROWS = "INSERT INTO GAUGE_STATIONS VALUES (1, 'Isar', 498.2);\nINSERT INTO GAUGE_STATIONS VALUES (2, 'Inn', 443.7);\n";
const RIVERS = "SELECT RIVER FROM GAUGE_STATIONS ORDER BY STATION_ID";

describe("the tables of a run come from the schema folder", () => {
	test("from every .sql file in it, those that make a table before those that fill it, whatever they are called", () => {
		const root = folder({
			"schema/gauges.sql": STATION_ROWS,
			"schema/tables.sql": STATIONS,
			"schema/levels/daily.sql": "INSERT INTO GAUGE_LEVELS VALUES (1, 212), (2, 187);\n",
			"schema/levels/made.sql": "CREATE TABLE GAUGE_LEVELS (STATION_ID INT, LEVEL_CM INT);\n",
			// Not of the schema folder, and not of the project.
			"src/other.sql": "CREATE TABLE OTHER (ID INT);\n",
			"schema/.old/tables.sql": "CREATE TABLE OLD_STATIONS (ID INT);\n",
			"schema/notes.md": "CREATE TABLE NOTES (ID INT);\n",
		});
		const out = run([root], "SELECT RIVER, LEVEL_CM FROM GAUGE_STATIONS JOIN GAUGE_LEVELS USING (STATION_ID) ORDER BY RIVER");
		expect(out.result.rows).toEqual([["Inn", 187], ["Isar", 212]]);
		expect(out.note).toBeUndefined();
		expect(run([root], "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").result.rows).toEqual([["GAUGE_LEVELS"], ["GAUGE_STATIONS"]]);
	});

	test("a file waits for the table that another one makes, and one written by Windows is read as it was saved", () => {
		const root = folder({
			// Makes a table and fills one that comes later by name.
			"schema/a.sql": "CREATE TABLE RAIN_DAYS (DAY TEXT, MM REAL);\r\nINSERT INTO RAIN_STATIONS VALUES (7, 'Oberau');\r\n",
			"schema/b.sql": Buffer.from("\ufeffCREATE TABLE RAIN_STATIONS (STATION_ID INT, PLACE TEXT);\r\n", "utf16le"),
		});
		const out = run([root], "SELECT PLACE FROM RAIN_STATIONS");
		expect(out.result.rows).toEqual([["Oberau"]]);
		expect(out.note).toBeUndefined();
	});

	test("a library's before the project's own, and each file once", () => {
		const root = folder({
			"schema/a-own.sql": STATIONS,
			"schema/rows.sql": STATION_ROWS,
		});
		// The library lies in the project's schema folder and is open as a folder of its own.
		const library = join(root, "schema", "wells");
		put(library, { "schema/z-wells.sql": "CREATE TABLE WELLS (WELL_ID INT);\n", "schema/z-rows.sql": "INSERT INTO WELLS VALUES (30);\n" });
		symlinkSync(join(library, "schema"), join(root, "schema", "again"), "junction");
		const files = discoverWorkspaceSqlFixtures([root, library], "schema", root);
		expect(files.map((file) => relative(root, file).replaceAll("\\", "/"))).toEqual(["schema/wells/schema/z-rows.sql", "schema/wells/schema/z-wells.sql", "schema/a-own.sql", "schema/rows.sql"]);
		expect(run([root, library], "SELECT (SELECT COUNT(*) FROM WELLS), (SELECT COUNT(*) FROM GAUGE_STATIONS)").result.rows).toEqual([[1, 2]]);
	});
});

describe("a file that is not made for the run does no harm", () => {
	const tables = { "schema/tables.sql": STATIONS, "schema/rows.sql": STATION_ROWS };

	test("what takes a table, a column or rows away that another file made is left out, and one quiet line says so", () => {
		for (const [text, lost] of [
			["DROP TABLE IF EXISTS GAUGE_STATIONS;", "GAUGE_STATIONS"],
			["ALTER TABLE GAUGE_STATIONS DROP COLUMN RIVER;", "GAUGE_STATIONS.RIVER"],
			["ALTER TABLE GAUGE_STATIONS RENAME TO STATIONS_2024;", "GAUGE_STATIONS"],
			["DELETE FROM GAUGE_STATIONS WHERE RIVER = 'Inn';", "rows of GAUGE_STATIONS"],
		] as const) {
			const out = run([folder({ ...tables, "schema/zz-change.sql": text })], RIVERS);
			expect([text, out.result.rows]).toEqual([text, [["Isar"], ["Inn"]]]);
			expect(out.note).toBe(`Not run in full: schema/zz-change.sql (it takes away ${lost}, which another file made).`);
		}
	});

	test("a file may start its own table afresh, and add a column to another's", () => {
		const root = folder({
			"schema/tables.sql": `DROP TABLE GAUGE_STATIONS;\n${STATIONS}`,
			"schema/rows.sql": `BEGIN;\nDELETE FROM GAUGE_STATIONS;\n${STATION_ROWS}COMMIT;\n`,
			"schema/zz-change.sql": "ALTER TABLE GAUGE_STATIONS ADD COLUMN CATCHMENT TEXT DEFAULT 'Danube';\n",
		});
		const out = run([root], "SELECT RIVER, CATCHMENT FROM GAUGE_STATIONS ORDER BY STATION_ID");
		expect(out.result.rows).toEqual([["Isar", "Danube"], ["Inn", "Danube"]]);
		expect(out.note).toBeUndefined();
	});

	test("a file that fails in the middle, or is written for another database, leaves the rest in the run", () => {
		const root = folder({
			...tables,
			"schema/oracle.sql": "CREATE OR REPLACE VIEW V_STATIONS AS SELECT 1 FROM DUAL;\nCREATE TABLE GAUGE_LEVELS (LEVEL_CM INT);\nINSERT INTO GAUGE_LEVELS VALUES (212);\n",
			// The table is there already: its rows would be there twice.
			"schema/zz-copy.sql": "CREATE TABLE GAUGE_STATIONS (STATION_ID INT, RIVER TEXT, ZERO_M REAL);\nINSERT INTO GAUGE_STATIONS VALUES (3, 'Lech', 389.9);\n",
			"schema/zz-gone.sql": "INSERT INTO SNOW_COURSES VALUES (1);\nINSERT INTO GAUGE_LEVELS VALUES (187);\n",
		});
		const out = run([root], "SELECT RIVER, (SELECT COUNT(*) FROM GAUGE_LEVELS) FROM GAUGE_STATIONS ORDER BY STATION_ID");
		expect(out.result.rows).toEqual([["Isar", 2], ["Inn", 2]]);
		expect(out.note).toBe(
			'Not run in full: schema/oracle.sql (near "OR": syntax error), schema/zz-copy.sql (table GAUGE_STATIONS already exists) and schema/zz-gone.sql (no such table: SNOW_COURSES).',
		);
	});

	test("a file over the size limit is left out, and the run goes on", () => {
		const root = folder({ ...tables, "schema/all-levels.sql": `-- ${"x".repeat(4 * 1024 * 1024)}\n` });
		const out = run([root], RIVERS);
		expect(out.result.rows).toEqual([["Isar"], ["Inn"]]);
		expect(out.note).toBe("Not run in full: schema/all-levels.sql (it is over 4 MB).");
	});
});

describe("a table that is missing in the end", () => {
	test("the message says which files the run was made of, and what to do", () => {
		const root = folder({ "schema/tables.sql": STATIONS, "schema/rows.sql": STATION_ROWS });
		expect(failure(() => run([root], "SELECT * FROM SNOW_COURSES")).message).toBe(
			"There is no table SNOW_COURSES in this run, which was made of schema/tables.sql and schema/rows.sql. Put its CREATE TABLE into a .sql file of the schema folder.",
		);
		expect(failure(() => run([folder({ "src/a.sql": "" })], "SELECT * FROM SNOW_COURSES")).message).toBe(
			"There is no table SNOW_COURSES in this run: the schema folder has no .sql file. Put its CREATE TABLE into one there.",
		);
	});

	test("it names the file that has the table and did not run, and that file's reason", () => {
		const root = folder({ "schema/tables.sql": STATIONS, "schema/snow.sql": "CREATE TABLE SNOW_COURSES (ID INT, DEPTH_CM INT) TABLESPACE USERS;\n" });
		const failed = failure(() => run([root], "SELECT * FROM SNOW_COURSES"));
		expect(failed.message).toStartWith("There is no table SNOW_COURSES in this run. schema/snow.sql names it, but was not run in full: near \"USERS\": syntax error. The run was made of schema/");
	});
});

describe("the runner in the app", () => {
	/** Runs a file through the debugger's own backend and gives what the console and the result grid got. */
	async function launch(root: string, path: string, more: Partial<DebugLaunchRequest> = {}) {
		const events: DebugEvent[] = [];
		const manager = new DebugManager(
			(event) => events.push(event),
			() => ({ root, inside: (p) => p }),
		);
		try {
			await manager.launch({ backend: "local-sql", targetKind: "sql", path: join(root, path), parameters: [], ...more }).catch(() => {});
			const health = await manager.health("local-sql");
			return {
				said: events.flatMap((e) => (e.type === "output" ? [[e.entry.category, e.entry.text]] : [])),
				rows: events.flatMap((e) => (e.type === "result" ? [e.result.rows] : []))[0],
				health: health.message,
			};
		} finally {
			await manager.dispose();
		}
	}

	test("the file that did not run is said in the console's quiet tone, also when the query fails", async () => {
		const root = folder({ "schema/tables.sql": STATIONS, "schema/rows.sql": STATION_ROWS, "schema/zz.sql": "DROP TABLE GAUGE_STATIONS;\n", "src/list.sql": RIVERS, "src/wrong.sql": "SELECT LAKE FROM GAUGE_STATIONS" });
		const note = ["console", "Not run in full: schema/zz.sql (it takes away GAUGE_STATIONS, which another file made)."];
		const good = await launch(root, "src/list.sql");
		expect(good.rows).toEqual([["Isar"], ["Inn"]]);
		expect(good.said).toContainEqual(note);
		expect(good.health).toBe("Ready (3 workspace SQL fixtures found).");
		const bad = await launch(root, "src/wrong.sql");
		expect(bad.said).toContainEqual(note);
		expect(bad.said.at(-1)).toEqual(["stderr", "no such column: LAKE"]);
	});

	test("a file of the schema folder that is run itself is not loaded before it as well", async () => {
		const root = folder({ "schema/tables.sql": STATIONS, "schema/rows.sql": `${STATION_ROWS}${RIVERS};\n` });
		const out = await launch(root, "schema/rows.sql");
		expect(out.rows).toEqual([["Isar"], ["Inn"]]);
	});

	test("with files chosen by hand, a missing table points to the list they were chosen in", async () => {
		const root = folder({ "schema/tables.sql": STATIONS, "src/list.sql": RIVERS });
		const out = await launch(root, "src/list.sql", { fixtures: [] });
		expect(out.said.at(-1)).toEqual(["stderr", "There is no table GAUGE_STATIONS in this run: no file is ticked under SQL Fixtures."]);
	});
});
