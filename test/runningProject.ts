// A small project about observation wells, for the tests in the running app: a few files of each kind, all invented.
const lines = (...of: string[]) => of.join("\n") + "\n";

export const DEPTHS = lines(
	"/* Depths of the water in the wells;",
	"",
	"/*",
	" * Procedure: DepthOf",
	" * The depth of a well below its measuring point, in metres;",
	":PROCEDURE DepthOf;",
	":PARAMETERS sWell;",
	':DEFAULT sWell, "";',
	"",
	'\t:RETURN LSelect1("SELECT DEPTH FROM WELLS WHERE WELL = ?", , {sWell});',
	":ENDPROC;",
	"",
	":PROCEDURE IsDry;",
	":PARAMETERS sWell, nBottom;",
	":DECLARE nDepth;",
	"",
	'\tnDepth := DoProc("DepthOf", {sWell});',
	"",
	"\t:RETURN nDepth >= nBottom;",
	":ENDPROC;",
);

export const REPORT = lines(
	"/* The weekly list of the wells;",
	"",
	":PROCEDURE Weekly;",
	":DECLARE aLines, nDepth;",
	"",
	"\taLines := {};",
	'\tnDepth := ExecFunction("Wells.Depths.DepthOf", {"W-01"});',
	'\taAdd(aLines, "W-01 " + LimsString(nDepth));',
	"",
	"\t:RETURN aLines;",
	":ENDPROC;",
);

/** The wells: scripts that call each other, a data source with its table, a registry, a ticket, a specification and a plan. */
export const WELLS: Record<string, string> = {
	"src/Wells/Depths.ssl": DEPTHS,
	"src/Reports/Weekly.ssl": REPORT,
	"src/DataSources/Wells/DeepWells.sql": lines("SELECT WELL, NAME, DEPTH", "FROM WELLS", "WHERE DEPTH > ?nLeast?", "ORDER BY WELL"),
	"schema/tables.sql": lines("CREATE TABLE WELLS (", "\tWELL VARCHAR(10) NOT NULL PRIMARY KEY,", "\tNAME VARCHAR(40),", "\tDEPTH NUMERIC(8,2)", ");"),
	"schema/seed.sql": lines("INSERT INTO WELLS (WELL, NAME, DEPTH) VALUES ('W-01', 'Mill Lane', 12.5);", "INSERT INTO WELLS (WELL, NAME, DEPTH) VALUES ('W-02', 'Quarry', 8.1);", "INSERT INTO WELLS (WELL, NAME, DEPTH) VALUES ('W-03', 'Upper shaft', 31);"),
	"registry/wells.csv": 'Well,Name,Depth,Remark\r\nW-01,"Mill Lane, north",12.50,"deep, slow"\r\nW-02,Quarry,8.10,\r\nW-03,"Upper ""old"" shaft",31.00,capped\r\n',
	"docs/tickets/WL-7.md": lines("---", "ticket: WL-7", "title: The weekly list names every well", "status: in progress", "---", "", "# WL-7: The weekly list names every well", "", "It has one well only. It is written by [the list](../../src/Reports/Weekly.ssl).", "", "## Done when", "", "- [ ] All wells are on the list.", "- [ ] A dry well is marked."),
	"docs/specs/weekly-list.md": lines("---", "status: draft", "ticket: WL-7", "---", "", "# The weekly list", "", "Each well has a line with its **depth** in metres.", "", "| Column | What it is |", "| --- | --- |", "| Well | Its key |", "| Depth | Metres below the measuring point |"),
	"AGENTS.md": lines("# Wells", "", "Scripts are in `src`, tables in `schema`."),
};
