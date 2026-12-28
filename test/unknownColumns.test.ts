// A statement that asks a table for a column it does not have was "no problem" until the script ran, though the project
// describes the table. The rule is in src/shared/unknownColumns.ts. A note that is wrong costs more than a missing one,
// so most of what is asked here is that nothing is said.
import { describe, expect, test } from "bun:test";
import { lineStarts, type LexToken } from "../src/shared/lexicalTokens";
import type { DocFile } from "../src/shared/protocol";
import { extractSqlObjects } from "../src/shared/sqlSchema";
import { changesIn, changesSought, KnownTables, readSql, sqlInStrings, tablesChangedIn, tablesDescribedIn, tablesSaidIn } from "../src/shared/unknownColumns";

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
			["SELECT RIVER FROM GAUGES G JOIN LEVELS L ON LEFT(L.NOTE, 3) = G.STATION", ["GAUGES has no column STATION."]],
			["SELECT RIVER FROM GAUGES WHERE GAUGE_ID IS NOT NULL AND STATION IS NULL", ["GAUGES has no column STATION."]],
			["SELECT RIVER FROM GAUGES WHERE ZERO_M IS NOT NAN AND STATION = 1", ["GAUGES has no column STATION."]],
			["SELECT RIVER FROM GAUGES ORDER BY STATION LIMIT 5 OFFSET 2", ["GAUGES has no column STATION."]],
		];
		expect(wrong.map(([sql]) => [sql, said(sql)])).toEqual(wrong);
	});

	test("is found beside a query that stands in a function's brackets, and in that query", () => {
		const wrong: [string, string[]][] = [
			["SELECT STATION, ISNULL((SELECT MAX(LEVEL_CM) FROM LEVELS), 0) FROM GAUGES", ["GAUGES has no column STATION."]],
			["SELECT RIVER, NVL((SELECT MAX(LEVEL_M) FROM LEVELS L WHERE L.GAUGE_ID = G.GAUGE_ID), 0) FROM GAUGES G", ["Neither LEVELS nor GAUGES has a column LEVEL_M."]],
			["SELECT STUFF((SELECT ', ' + NOTE FROM LEVELS L WHERE L.STATION = G.GAUGE_ID FOR XML PATH('')), 1, 2, '') AS NOTES FROM GAUGES G ORDER BY NOTES", ["LEVELS has no column STATION."]],
			["SELECT STUFF((SELECT ', ' + NOTE FROM LEVELS FOR XML PATH(''), TYPE).value('.', 'NVARCHAR(MAX)'), 1, 2, '') AS NOTES, STATION FROM GAUGES ORDER BY NOTES", ["GAUGES has no column STATION."]],
			["((SELECT RIVER FROM GAUGES) UNION (SELECT STATION FROM WELLS)) ORDER BY 1", ["WELLS has no column STATION."]],
		];
		expect(wrong.map(([sql]) => [sql, said(sql)])).toEqual(wrong);
	});

	test("is found after a question mark that stands alone, however many there are", () => {
		const alone = [
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ? AND STATION = ?",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID=?and STATION=?",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID IN (?, ?, ?) AND ZERO_M BETWEEN ? AND ? OR STATION LIKE ?",
			"SELECT ? KM, RIVER FROM GAUGES WHERE RIVER <> 'what?' AND STATION = ? -- why?",
			"SELECT TOP (?) RIVER FROM GAUGES WHERE STATION = ? ORDER BY RIVER OFFSET ? ROWS FETCH NEXT ? ROWS ONLY",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ?nId? AND STATION = ?sRiver? AND ZERO_M > ?",
		];
		expect(alone.map((sql) => [sql, said(sql)])).toEqual(alone.map((sql) => [sql, ["GAUGES has no column STATION."]]));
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

	test("of a variable of the script between two question marks, whatever is done with it there", () => {
		silent([
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ?Val(sId)? AND ZERO_M > ?nMin?",
			"SELECT RIVER FROM GAUGES WHERE RIVER = ?AllTrim(sRiver)?",
			"SELECT RIVER FROM GAUGES WHERE RIVER = ?IIf(bAll .and. nCount > 1, sAny, sRiver)? AND GAUGE_ID = ?",
			"SELECT RIVER FROM GAUGES WHERE RIVER = ?sPrefix + sSuffix? OR RIVER = ? sRiver ?",
			"SELECT RIVER FROM GAUGES WHERE RIVER = ?StrTran(sRiver, 'who?', 'x')?",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ? AND ZERO_M > ?-nLow * nStep?",
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ?aRow[nRow + 1]:nId? AND ZERO_M > ?Left(sZero, nPlaces)?",
			"UPDATE GAUGES SET RIVER = 'Isar' WHERE GAUGE_ID = ?Val(sId)?",
			// It cannot be told which mark is the partner of which.
			"SELECT RIVER FROM GAUGES WHERE GAUGE_ID = ? AND RIVER = sRiver ?",
		]);
	});

	test("of the columns of a query that is joined after another table, nor of an alias that is made beside a column called LIMIT", () => {
		silent([
			"SELECT RIVER, HIGH FROM GAUGES G JOIN LEVELS L ON L.GAUGE_ID = G.GAUGE_ID JOIN (SELECT GAUGE_ID GID, MAX(LEVEL_CM) HIGH FROM LEVELS GROUP BY GAUGE_ID) X ON GID = G.GAUGE_ID WHERE HIGH > 5",
			"UPDATE G SET RIVER = L.NOTE FROM GAUGES G JOIN LEVELS L ON L.GAUGE_ID = G.GAUGE_ID JOIN (SELECT GAUGE_ID GID, MAX(LEVEL_CM) HIGH FROM LEVELS GROUP BY GAUGE_ID) X ON GID = G.GAUGE_ID WHERE HIGH > 5",
			"SELECT RIVER, LIMIT, ZERO_M AS HEIGHT FROM GAUGES ORDER BY HEIGHT",
			"SELECT TOP 5 LIMIT, OFFSET, RIVER NAME FROM GAUGES ORDER BY NAME",
			"SELECT RIVER AS LIMIT, ZERO_M HEIGHT FROM GAUGES ORDER BY LIMIT, HEIGHT",
		]);
	});

	test("of a word that says how something is asked or kept, and of what comes back from the table an INSERT fills", () => {
		silent([
			"SELECT RIVER FROM GAUGES WHERE ZERO_M IS NOT NAN AND RIVER IS NOT EMPTY OR ZERO_M IS INFINITE",
			"SELECT NOTE FROM LEVELS WHERE NOTE IS JSON OR NOTE IS NOT JSON (STRICT WITH UNIQUE KEYS)",
			"SELECT NOTE FROM LEVELS WHERE NOTE IS JSON OBJECT WITH UNIQUE KEYS AND NOTE IS OF TYPE (ONLY NOTE_T)",
			"SELECT NOTE IS JSON OK, NOTE IS NULL MISSING FROM LEVELS ORDER BY OK, MISSING",
			"SELECT LISTAGG(RIVER, ', ' ON OVERFLOW TRUNCATE '...' WITH COUNT) WITHIN GROUP (ORDER BY RIVER) FROM GAUGES",
			"SELECT RIVER FROM GAUGES WHERE ZERO_M > 1 WITH UR",
			"INSERT INTO WELLS (WELL_NO) SELECT GAUGE_ID FROM GAUGES WHERE ZERO_M > 5 RETURNING WELL_NO, DEPTH_M",
			"INSERT INTO WELLS (WELL_NO) SELECT GAUGE_ID FROM GAUGES WHERE ZERO_M > 5 ON CONFLICT (WELL_NO) DO UPDATE SET DEPTH_M = excluded.DEPTH_M",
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

describe("nothing is said of a statement in a script that is not whole yet", () => {
	const J = '" JOIN STATIONS S ON S.G = G.GAUGE_ID"';
	const Q = '"SELECT STATION FROM GAUGES G"';
	const noted = (scripts: string[]) => scripts.filter((text) => saidOfScript(text).length);

	test("where more is put to the list that it is added to", () => {
		expect(noted([
			`aSql := {};\nAAdd(aSql, ${Q});\nAAdd(aSql, "INNER JOIN STATIONS S ON S.G = G.GAUGE_ID");\nSQLExecute(BuildString(aSql, " "));`,
			`aSql := {${Q}};\nAAdd(aSql, sWhere);\nSQLExecute(BuildString(aSql));`,
			`aSql := {sStart, ${Q}};\naSql[3] := sWhere;`,
			`SQLExecute(BuildString({${Q}, sWhere}, " "));`,
			// Only that more is added says it here.
			`AAdd(aSql, ${Q});\nAAdd(aSql, sWhere);\nLSelect(WholeOf(aSql));`,
		])).toEqual([]);
		// Added to a list of its own it is what it is.
		expect(noted([`AAdd(aQueries, ${Q});\nAAdd(aNames, "stations");`])).toHaveLength(1);
	});

	test("where it is one of two, or stands in for one that was not given, and is added to further down", () => {
		const grows = `sSql := sSql + ${J};\nLSelect(sSql);`;
		expect(noted([
			`sSql := IIf(bAll, ${Q}, "SELECT STATION, RIVER FROM GAUGES G");\n${grows}`,
			`sSql := IIf(Empty(sRiver), ${Q}, IIf(bAll, "SELECT STATION, RIVER FROM GAUGES G", ""));\n${grows}`,
			`:PROCEDURE A;\n:PARAMETERS sSql;\n:DEFAULT sSql, ${Q};\n${grows}\n:ENDPROC;`,
			`sSql := ${Q};\nsAll := AllTrim(sSql) + ${J};`,
			`LSelect(IIf(bAll, ${Q}, "SELECT STATION, RIVER FROM GAUGES G") + ${J});`,
		])).toEqual([]);
		expect(noted([
			`sSql := IIf(bAll, ${Q}, "");\nLSelect(sSql);`,
			`:PROCEDURE A;\n:PARAMETERS sSql;\n:DEFAULT sSql, ${Q};\nLSelect(sSql);\n:ENDPROC;`,
			// What grows here is the number that the statement gives, and not the statement.
			`nHigh := LSearch(${Q}, 0);\nnHigh := nHigh + 1;`,
		])).toHaveLength(3);
	});

	test("where another procedure gets it, or may: in a property, as an argument, or given back", () => {
		expect(noted([
			`:PROCEDURE Constructor;\nMe:sSql := ${Q};\n:ENDPROC;\n:PROCEDURE WithStations;\nMe:sSql := Me:sSql + ${J};\n:ENDPROC;`,
			`sSql := ${Q};\nMe:sSql := sSql;`,
			`sSql := ${Q};\naRows := DoProc("WithStations", {sSql});`,
			`aRows := DoProc("WithStations", {nId, ${Q}});`,
			`sSql := ${Q};\naRows := ExecFunction("Rivers.Lists.WithStations", {{nId}, sSql});`,
			`sSql := ${Q};\naRows := Me:WithStations(sSql, nId);`,
			`:PROCEDURE A;\nsSql := ${Q};\n:RETURN sSql;\n:ENDPROC;`,
			`:PROCEDURE A;\n:RETURN ${Q};\n:ENDPROC;`,
		])).toEqual([]);
		expect(noted([
			`:PROCEDURE A;\nsSql := ${Q};\naRows := LSelect(sSql,, {nId});\n:RETURN aRows;\n:ENDPROC;`,
			`:PROCEDURE A;\n:RETURN LSelect(${Q});\n:ENDPROC;`,
			`aRows := DoProc("Rows", {nId});\naMore := LSelect(${Q});`,
		])).toHaveLength(3);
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

	test("nor one whose own comment says that there are more", () => {
		const parts = ["CREATE TABLE GAUGES (\n\tRIVER INT\n\t-- ... and others, see the database\n);", "CREATE TABLE GAUGES (RIVER INT /* … */);", "CREATE TABLE GAUGES (\n\tRIVER INT, -- the name\n\t-- etc.\n\tKM INT);", "CREATE TABLE GAUGES (\n\tRIVER INT\n\t/* and so on */\n);", "CREATE TABLE GAUGES (RIVER INT); -- more columns in the database"];
		expect(parts.filter((sql) => said(wrong, new KnownTables(tablesSaidIn(sql))).length)).toEqual([]);
		const whole = ["CREATE TABLE GAUGES (\n\tRIVER INT, -- Isar, Inn, ...\n\tKM INT -- from the mouth\n);", "CREATE TABLE GAUGES (RIVER INT);\nCREATE TABLE WELLS (WELL_NO INT /* ... */);"];
		expect(whole.map((sql) => said(wrong, new KnownTables(tablesSaidIn(sql))).length)).toEqual([1, 1]);
	});

	test("a line that is said to whoever runs the script is no SQL: an apostrophe in it opens no string", () => {
		const added = ["PROMPT The gauge's station\nALTER TABLE GAUGES ADD STATION INT;", "SET DEFINE OFF\nprompt The gauge's station\r\nALTER TABLE GAUGES ADD STATION INT;", "REM Adds the gauge's station\nREM and no more\nALTER TABLE GAUGES ADD (STATION INT);"];
		expect(added.filter((sql) => said(wrong, from(sql)).length)).toEqual([]);
		expect(added.map((sql) => extractSqlObjects(sql, { includeAlter: true }).map((o) => o.name))).toEqual([["GAUGES"], ["GAUGES"], ["GAUGES"]]);
		// It makes no table either, and a column may have the name of such a line.
		expect(said(wrong, from("PROMPT Create table GAUGES\nSELECT 1 FROM WELLS;"))).toHaveLength(1);
		expect(said("SELECT RIVER,\n\tPROMPT\nFROM GAUGES")).toEqual(["GAUGES has no column PROMPT."]);
	});

	test("where a change of one stands in a text that cannot be read through, nothing is said of it", () => {
		const hidden = ["BEGIN EXECUTE IMMEDIATE q'[ALTER TABLE GAUGES ADD (STATION NUMBER)]'; END;", "BEGIN EXECUTE IMMEDIATE 'ALTER TABLE GAUGES ADD ' || c || ' NUMBER'; END;", "SELECT 'open FROM WELLS;\nALTER TABLE dbo.GAUGES ADD STATION INT;", 'EXEC("ALTER TABLE GAUGES ADD STATION INT")'];
		expect(hidden.filter((sql) => said(wrong, from(sql)).length)).toEqual([]);
	});

	test("of what a search finds in the project, only what is understood counts as read", () => {
		const sought = new RegExp(changesSought(["gauges"]), "i");
		const found = (text: string) => text.split("\n").some((line) => sought.test(line));
		const says = (text: string, sql = true) => (found(text) ? changesIn(["gauges"], text, sql ? tablesSaidIn(text) : []) : []);
		const silent = (text: string, sql = true) => said(wrong, new KnownTables([...tablesSaidIn(TABLES), ...says(text, sql)])).length === 0;
		const changed = [
			"ALTER TABLE GAUGES ADD STATION INT;", "ALTER TABLE\n  dbo.GAUGES\nADD STATION INT;", "ALTER\n  TABLE GAUGES ADD STATION INT;", "alter table [dbo].[gauges] add STATION INT",
			"CREATE TABLE GAUGES (GAUGE_ID INT, STATION INT);", "CREATE OR REPLACE PUBLIC SYNONYM GAUGES FOR ARCHIVE.STATIONS;", "EXEC sp_rename 'GAUGES.RIVER', 'STATION'", "EXEC('ALTER TABLE ' + @owner + '.GAUGES ADD STATION INT')",
		];
		expect(changed.filter((text) => !silent(text))).toEqual([]);
		const scripts = ['RunSQL("ALTER TABLE GAUGES ADD STATION INT");', 'RunSQL("ALTER TABLE\n  GAUGES\nADD STATION INT");', 'RunSQL("ALTER TABLE " + sOwner + ".GAUGES ADD STATION INT");', 'RunSQL("CREATE TABLE GAUGES (STATION INT)");'];
		expect(scripts.filter((text) => !silent(text, false))).toEqual([]);
		// Only named there, or another table's.
		const others = ["ALTER TABLE LEVELS ADD CONSTRAINT L_G FOREIGN KEY (GAUGE_ID) REFERENCES GAUGES (GAUGE_ID);", "CREATE TABLE GAUGES_OLD (STATION INT);", "CREATE VIEW HIGH AS SELECT RIVER FROM GAUGES;", "CREATE TABLE GAUGES (GAUGE_ID INT, RIVER INT);", "SELECT RIVER FROM GAUGES;"];
		expect(others.filter((text) => silent(text))).toEqual([]);
		expect(silent('RunSQL("ALTER TABLE LEVELS ADD CONSTRAINT L_G FOREIGN KEY (GAUGE_ID) REFERENCES GAUGES (GAUGE_ID)");', false)).toBe(false);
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
