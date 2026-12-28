// A statement that asks a table for a column it does not have was "no problem" until the script ran, though the project
// describes the table. The rule is in src/shared/unknownColumns.ts. A note that is wrong costs more than a missing one,
// so most of what is asked here is that nothing is said.
import { describe, expect, test } from "bun:test";
import { lineStarts, type LexToken } from "../src/shared/lexicalTokens";
import type { DocFile } from "../src/shared/protocol";
import { KnownTables, readSql, sqlInStrings, tablesChangedIn, tablesDescribedIn, tablesSaidIn } from "../src/shared/unknownColumns";

const TABLES = `
CREATE TABLE GAUGES (
	GAUGE_ID INTEGER NOT NULL PRIMARY KEY, -- STATION, as the old list calls it
	RIVER VARCHAR(40) DEFAULT 'none, yet' NOT NULL,
	ZERO_M NUMERIC(8, 3),
	"OPENED_ON" DATE,
	CONSTRAINT GAUGES_RIVER UNIQUE (RIVER)
);
create table LEVELS (GAUGE_ID INT REFERENCES GAUGES (GAUGE_ID), READ_AT DATETIME, LEVEL_CM INT, NOTE TEXT);
CREATE TABLE WELLS (WELL_NO INT, DEPTH_M REAL);
`;
const known = new KnownTables(tablesSaidIn(TABLES));
const said = (sql: string, tables = known) => readSql([{ from: 0, sql }]).notes(tables).map((note) => note.message);

const doc = (name: string): DocFile => ({ path: `/ws/schema/${name}`, name, group: "schema", kind: "database", exists: true, title: name.replace(/\.\w+$/, "") });

/** What the language server says of a script here: where its strings and its procedures are, and the comments a test names. */
function tokens(text: string, ...comments: string[]): LexToken[] {
	const starts = lineStarts(text);
	const at = (offset: number) => {
		const line = starts.findLastIndex((start) => start <= offset);
		return { line, character: offset - starts[line]! };
	};
	const token = (kind: string, from: number, length: number): LexToken => ({ kind, range: { start: at(from), end: at(from + length) } });
	const inComment = (from: number) => comments.some((c) => from >= text.indexOf(c) && from < text.indexOf(c) + c.length);
	return [
		...comments.map((c) => token("comment", text.indexOf(c), c.length)),
		...[...text.matchAll(/"[^"]*"|'[^']*'/g)].filter((m) => !inComment(m.index)).map((m) => token("string", m.index, m[0].length)),
		...[...text.matchAll(/:PROCEDURE\b/g)].map((m) => token("keyword", m.index, m[0].length)),
	].sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
const saidOfScript = (text: string, ...comments: string[]) => {
	const lexical = tokens(text, ...comments);
	return readSql(sqlInStrings(text, lexical), tablesChangedIn(text, lexical)).notes(known);
};

describe("a column that its table does not have", () => {
	test("is noted at its name in the script, and the ones the table has are not", () => {
		const text = 'aRows := LSelect1("SELECT RIVER, STATION\r\n\tFROM GAUGES WHERE GAUGE_ID = ?",, {nId});\r\nnLast := LSearch("SELECT MAX(LEVEL_M) FROM LEVELS", 0);\r\n';
		const notes = saidOfScript(text);
		expect(notes.map((note) => note.message)).toEqual(["GAUGES has no column STATION.", "LEVELS has no column LEVEL_M."]);
		expect(notes.map((note) => text.slice(note.from, note.to))).toEqual(["STATION", "LEVEL_M"]);
	});

	test("is found wherever a query names one, and is told by the table before it", () => {
		const wrong: [string, string[]][] = [
			["SELECT G.STATION FROM GAUGES G", ["GAUGES has no column STATION."]],
			["SELECT GAUGES.STATION FROM dbo.GAUGES", ["GAUGES has no column STATION."]],
			["select river, station from gauges", ["GAUGES has no column station."]],
			["SELECT * FROM GAUGES WHERE STATION = 1", ["GAUGES has no column STATION."]],
			["SELECT COUNT(*) FROM GAUGES GROUP BY STATION HAVING COUNT(*) > 1", ["GAUGES has no column STATION."]],
			["SELECT RIVER FROM GAUGES ORDER BY STATION DESC", ["GAUGES has no column STATION."]],
			["SELECT UPPER(COALESCE(STATION, '')) AS S FROM GAUGES", ["GAUGES has no column STATION."]],
			["SELECT CASE WHEN ZERO_M > 1 THEN STATION ELSE RIVER END WHERE_IT_IS FROM GAUGES", ["GAUGES has no column STATION."]],
			["SELECT G.RIVER FROM GAUGES G JOIN LEVELS L ON L.STATION = G.GAUGE_ID", ["LEVELS has no column STATION."]],
			["SELECT STATION FROM GAUGES, LEVELS", ["Neither GAUGES nor LEVELS has a column STATION."]],
			["SELECT STATION FROM GAUGES, LEVELS, WELLS", ["None of the tables GAUGES, LEVELS and WELLS has a column STATION."]],
			["SELECT RIVER FROM GAUGES G WHERE EXISTS (SELECT 1 FROM LEVELS WHERE GAUGE_ID = G.STATION)", ["GAUGES has no column STATION."]],
			["SELECT RIVER FROM GAUGES WHERE GAUGE_ID IN (SELECT STATION FROM LEVELS)", ["Neither LEVELS nor GAUGES has a column STATION."]],
			["SELECT RIVER FROM GAUGES UNION ALL SELECT NAME FROM WELLS", ["WELLS has no column NAME."]],
			["WITH LOW AS (SELECT STATION FROM LEVELS) SELECT * FROM LOW", ["LEVELS has no column STATION."]],
			["DELETE FROM LEVELS WHERE STATION = ?", ["LEVELS has no column STATION."]],
			["UPDATE LEVELS SET NOTE = 'dry' WHERE STATION = ?nId?", ["LEVELS has no column STATION."]],
			["INSERT INTO WELLS (WELL_NO) SELECT STATION FROM GAUGES", ["GAUGES has no column STATION."]],
			["SELECT TOP 5 STATION FROM GAUGES WITH (NOLOCK)", ["GAUGES has no column STATION."]],
			["SELECT 1 FROM WELLS;\nSELECT STATION FROM GAUGES", ["GAUGES has no column STATION."]],
			["CREATE VIEW HIGH AS SELECT STATION FROM GAUGES", ["GAUGES has no column STATION."]],
		];
		expect(wrong.map(([sql]) => [sql, said(sql)])).toEqual(wrong);
	});
});

describe("nothing is said", () => {
	const silent = (sqls: string[]) => expect(sqls.filter((sql) => said(sql).length)).toEqual([]);

	test("of a name that is no column: an alias, a function, a word of the language, a parameter, a text, a comment, a name in quotes", () => {
		silent([
			"SELECT RIVER AS STATION, ZERO_M HEIGHT FROM GAUGES ORDER BY STATION, HEIGHT",
			"SELECT STATION = RIVER FROM GAUGES",
			"SELECT RIVER 'Name of it', COUNT(*) N FROM GAUGES GROUP BY RIVER HAVING COUNT(*) > 1 ORDER BY N",
			"SELECT * FROM GAUGES WHERE ROWNUM <= 1 AND OPENED_ON < SYSDATE",
			"SELECT ROWID, G.ROWID, LEVEL, ORIGREC FROM GAUGES G CONNECT BY PRIOR GAUGE_ID = ZERO_M START WITH GAUGE_ID = 1",
			"SELECT CURRENT_TIMESTAMP, USER, GETDATE(), dbo.NameOf(RIVER) FROM GAUGES",
			"SELECT DATEDIFF(dd, OPENED_ON, GETDATE()), DATEADD(yy, 1, OPENED_ON), CONVERT(VARCHAR(10), OPENED_ON, 120) FROM GAUGES",
			"SELECT CAST(ZERO_M AS DECIMAL(8, 2)), EXTRACT(YEAR FROM OPENED_ON), TRIM(BOTH ' ' FROM RIVER) FROM GAUGES",
			"SELECT OPENED_ON FROM GAUGES WHERE OPENED_ON > DATE '2026-01-01' AND RIVER LIKE 'I%' ESCAPE '\\'",
			"SELECT ROW_NUMBER() OVER (PARTITION BY RIVER ORDER BY GAUGE_ID ROWS UNBOUNDED PRECEDING) FROM GAUGES",
			"SELECT MAX(RIVER) KEEP (DENSE_RANK LAST ORDER BY OPENED_ON), LISTAGG(RIVER, ',') WITHIN GROUP (ORDER BY RIVER) FROM GAUGES",
			"SELECT RIVER FROM GAUGES GROUP BY GROUPING SETS ((RIVER), ())",
			"SELECT RIVER COLLATE Latin1_General_CI_AS FROM GAUGES ORDER BY RIVER COLLATE Latin1_General_BIN NULLS LAST",
			"SELECT RIVER FROM GAUGES ORDER BY 1 OFFSET 5 ROWS FETCH NEXT 5 ROWS ONLY",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ? AND RIVER = ?sRiver? AND ZERO_M = @Height AND OPENED_ON = :since",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = {0}",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = %s",
			"SELECT RIVER, 'STATION, or not' FROM GAUGES -- STATION\nWHERE /* STATION */ GAUGE_ID = 1",
			'SELECT "STATION", [STATION], G.[STATION] FROM GAUGES G',
			"SELECT *, G.*, COUNT(*) FROM GAUGES G",
			"SELECT RIVER FROM GAUGES G, LEVELS L WHERE G.GAUGE_ID = L.GAUGE_ID (+)",
			"SELECT GAUGE_SEQ.NEXTVAL FROM GAUGES",
		]);
	});

	test("where a table is not known, or is made in the statement, or is not the one that is described", () => {
		silent([
			"SELECT STATION FROM RAINFALL",
			"SELECT STATION FROM GAUGES, RAINFALL",
			"SELECT R.STATION, STATION FROM GAUGES G JOIN RAINFALL R ON R.G = G.GAUGE_ID",
			"SELECT STATION FROM (SELECT RIVER STATION FROM GAUGES) S",
			"SELECT S.STATION FROM (SELECT RIVER STATION FROM GAUGES) S",
			"WITH GAUGES AS (SELECT 1 STATION) SELECT STATION FROM GAUGES",
			"SELECT STATION FROM #GAUGES",
			"SELECT STATION FROM @GAUGES",
			"SELECT RIVER INTO LEVELS FROM GAUGES; SELECT STATION FROM LEVELS",
			"SELECT STATION FROM GaugesOf(12) G",
			"SELECT STATION FROM OLD.GAUGES",
			"SELECT STATION FROM ARCHIVE.dbo.GAUGES",
			"SELECT STATION FROM GAUGES@ARCHIVE",
			"SELECT RIVER FROM GAUGES WHERE EXISTS (SELECT 1 FROM RAINFALL WHERE STATION = GAUGE_ID)",
			"SELECT X.STATION FROM GAUGES G",
			"ALTER TABLE GAUGES ADD STATION INT; SELECT STATION FROM GAUGES",
		]);
	});

	test("of what an INSERT names and an UPDATE sets, and of statements that are read no further", () => {
		silent([
			"INSERT INTO GAUGES (GAUGE_ID, STATION) VALUES (1, 2)",
			"UPDATE GAUGES SET STATION = 1 WHERE GAUGE_ID = 2",
			"MERGE INTO GAUGES G USING LEVELS L ON (G.STATION = L.STATION) WHEN MATCHED THEN UPDATE SET STATION = 1",
			"SELECT * FROM GAUGES PIVOT (MAX(ZERO_M) FOR RIVER IN (ISAR, INN)) P WHERE ISAR > 1",
			"CREATE PROCEDURE P AS SELECT STATION FROM GAUGES",
			"DECLARE STATION INT; BEGIN STATION := 1; SELECT RIVER INTO NAME FROM GAUGES WHERE GAUGE_ID = STATION; END;",
			"SELECT RIVER FROM GAUGES SELECT DEPTH_M FROM WELLS",
			"SELECT the station from GAUGES",
			"SELECT RIVER FROM GAUGES WHERE STATION = 'open",
		]);
	});

	test("in a script, of a statement that is put together from parts or changed before it is run", () => {
		const scripts = [
			'LSelect("SELECT " + sCols + " FROM GAUGES");',
			'LSelect("SELECT STATION FROM GAUGES" + sWhere);',
			'LSelect(sWith + "SELECT STATION FROM GAUGES");',
			'sSql := "SELECT STATION FROM GAUGES";\nsSql := sSql + sWhere;\nLSelect(sSql);',
			'sSql := "SELECT STATION FROM GAUGES";\nsSql += sWhere;',
			'sSql := "SELECT STATION FROM GAUGES";\nsSql := StrTran(sSql, "STATION", sColumn);',
			'LSelect(StrTran("SELECT STATION FROM GAUGES", "STATION", sColumn));',
			'aParts[1] := "SELECT STATION FROM GAUGES";',
			'aParts := {"SELECT STATION FROM GAUGES", "WHERE GAUGE_ID = 1"};',
			'usrmes("Select a station from gauges");',
			'RunSQL("ALTER TABLE GAUGES ADD STATION INT");\nLSelect("SELECT STATION FROM GAUGES");',
		];
		expect(scripts.filter((text) => saidOfScript(text).length)).toEqual([]);
		// The same words in a variable that stays as it is are the statement.
		expect(saidOfScript('sSql := "SELECT STATION FROM GAUGES";\nLSelect(sSql);')).toHaveLength(1);
		// What another procedure does with a variable of that name is its own.
		expect(saidOfScript(':PROCEDURE A;\nsSql := "SELECT STATION FROM GAUGES";\n:ENDPROC;\n:PROCEDURE B;\nsSql := sSql + sMore;\n:ENDPROC;')).toHaveLength(1);
		const comment = '/* LSelect("SELECT STATION FROM GAUGES");';
		expect(saidOfScript(`${comment}\nx := 1;`, comment)).toEqual([]);
	});
});

describe("which tables are known to the last column", () => {
	const wrong = "SELECT STATION FROM GAUGES";
	const from = (...said: string[]) => new KnownTables([TABLES, ...said].flatMap(tablesSaidIn));

	test("one that CREATE TABLE makes, with what any other file adds to it", () => {
		expect(said(wrong, from())).toHaveLength(1);
		const more = ["ALTER TABLE GAUGES ADD STATION INT;", "alter table dbo.gauges add (Note TEXT, Station INT)", "CREATE TABLE GAUGES (STATION INT);", "EXEC sp_rename 'GAUGES.RIVER', 'STATION', 'COLUMN';", "CREATE OR REPLACE VIEW GAUGES AS SELECT 1 A FROM WELLS;", "ALTER TABLE WELLS RENAME TO GAUGES;"];
		expect(more.filter((sql) => said(wrong, from(sql)).length)).toEqual([]);
		expect(said(wrong, from("ALTER TABLE WELLS ADD STATION INT;"))).toHaveLength(1);
	});

	test("not one whose list goes on, or is taken from elsewhere", () => {
		const parts = ["CREATE TABLE GAUGES (RIVER INT, ...);", "CREATE TABLE GAUGES (LIKE STATIONS);", "CREATE TABLE GAUGES (RIVER INT) INHERITS (STATIONS);", "CREATE TABLE GAUGES AS SELECT * FROM STATIONS;", "CREATE TABLE GAUGES (RIVER INT", "CREATE TABLE GAUGES (RIVER INT, $MORE);"];
		expect(parts.filter((sql) => said(wrong, new KnownTables(tablesSaidIn(sql))).length)).toEqual([]);
	});

	test("nor one that only a document describes: it adds what it names, and where its table goes on there is no end to it", () => {
		const page = (rows: string) => tablesDescribedIn(doc("GAUGES.md"), `# GAUGES\n\n| Column | Type |\n| --- | --- |\n${rows}\n`);
		expect(said(wrong, new KnownTables(page("| RIVER | text |")))).toEqual([]);
		expect(said(wrong, new KnownTables([...tablesSaidIn(TABLES), ...page("| RIVER | text |")]))).toHaveLength(1);
		expect(said(wrong, new KnownTables([...tablesSaidIn(TABLES), ...page("| STATION | text |")]))).toEqual([]);
		expect(said(wrong, new KnownTables([...tablesSaidIn(TABLES), ...page("| RIVER | text |\n| … | |")]))).toEqual([]);
	});

	test("and one of a schema is that schema's alone", () => {
		const two = new KnownTables(tablesSaidIn("CREATE TABLE NORTH.GAUGES (RIVER INT); CREATE TABLE SOUTH.WELLS (WELL_NO INT);"));
		expect(said("SELECT STATION FROM NORTH.GAUGES", two)).toHaveLength(1);
		expect(said("SELECT STATION FROM SOUTH.GAUGES", two)).toEqual([]);
	});
});
