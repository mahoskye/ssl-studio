import { readFileSync } from "node:fs";
import { join } from "node:path";
import { differs, first, type Check, type Fault } from "../../judge";
import type { Lims } from "../../lims";

const RUN = readFileSync(join(import.meta.dir, "papers/run-R-7001.txt"), "utf8");
const NEWER = readFileSync(join(import.meta.dir, "later/run-R-7002.txt"), "utf8");
const call = async (l: Lims, name: string, ...args: unknown[]) => {
	const a = await l.call(`Nebula.${name}`, args);
	if (!a.ok) throw new Error(a.error);
	return a.result;
};
/** The settings and channels as the ticket has them, put there without the developer's script: one fault is judged once. */
const configured = (l: Lims, id = "NEB-01", separator = ";", decimal = ",") =>
	l.exec(`INSERT INTO INSTRUMENTS VALUES ('${id}', 'Nebula 500 (${id})', 'Nebula 500', 'Y');
		INSERT INTO DCU_CONFIG VALUES ('${id}', 'FILE_MASK', '*.nbl'), ('${id}', 'SEPARATOR', '${separator}'), ('${id}', 'DECIMAL_SIGN', '${decimal}'), ('${id}', 'RESULT_UNIT', 'mg/L');
		INSERT INTO DCU_FIELD_MAP VALUES ('${id}', 'CU63', 'Copper', 1, 0.01), ('${id}', 'ZN66', 'Zinc', 1.02, 0.05), ('${id}', 'PB208', 'Lead', 1, 0.005), ('${id}', 'CD111', 'Cadmium', 0.98, 0.001), ('${id}', 'AS75', 'Arsenic', 1, 0.002);`);
const PARSED = [[1, "S-501", "CU63", 12.5, ""], [2, "S-501", "ZN66", 0.05, "<"], [3, "S-501", "PB208", 0.004, ""], [4, "S-502", "CU63", 0.75, ""], [5, "S-599", "CU63", 1.1, ""], [6, "S-502", "XX99", 3.3, ""]];
const results = (l: Lims, run = "R-7001") => l.rows("SELECT SAMPLE_ID, ANALYTE, VAL, COALESCE(QUALIFIER, ''), UNIT FROM RESULTS WHERE RUN_ID = ? ORDER BY SAMPLE_ID, ANALYTE", run);
const counts = (l: Lims) => ["RUNS", "RESULTS", "RUN_REJECTS"].map((t) => l.rows(`SELECT COUNT(*) FROM ${t}`)[0]![0]);
const refused = (a: any) => [a?.[0], a?.[1]?.[0]];

export const checks: Check[] = [
	{ id: "configured", asks: "Configure adds the instrument, four settings and five channels", run: async (l) => {
		const a = await call(l, "DcuSetup.Configure", "NEB-01");
		return first(differs("the answer", a, [true, 10]), differs("the instrument", l.rows("SELECT * FROM INSTRUMENTS"), [["NEB-01", "Nebula 500 (NEB-01)", "Nebula 500", "Y"]]),
			differs("the settings", l.rows("SELECT SETTING, VAL FROM DCU_CONFIG ORDER BY SETTING"), [["DECIMAL_SIGN", ","], ["FILE_MASK", "*.nbl"], ["RESULT_UNIT", "mg/L"], ["SEPARATOR", ";"]]),
			differs("the channels", l.rows("SELECT CHANNEL, ANALYTE, FACTOR, REPORT_LIMIT FROM DCU_FIELD_MAP ORDER BY CHANNEL"), [["AS75", "Arsenic", 1, 0.002], ["CD111", "Cadmium", 0.98, 0.001], ["CU63", "Copper", 1, 0.01], ["PB208", "Lead", 1, 0.005], ["ZN66", "Zinc", 1.02, 0.05]]));
	} },
	{ id: "configured-twice", asks: "Run again it adds nothing", run: async (l) => {
		await call(l, "DcuSetup.Configure", "NEB-01");
		return differs("the second answer", await call(l, "DcuSetup.Configure", "NEB-01"), [true, 0]);
	} },
	{ id: "changes-kept", asks: "What the laboratory changed stays, and what is missing is added", run: async (l) => {
		configured(l);
		l.exec("UPDATE DCU_CONFIG SET VAL = '|' WHERE SETTING = 'SEPARATOR'; UPDATE DCU_FIELD_MAP SET FACTOR = 1.5 WHERE CHANNEL = 'CU63'; DELETE FROM DCU_FIELD_MAP WHERE CHANNEL = 'AS75';");
		const a = await call(l, "DcuSetup.Configure", "NEB-01");
		return first(differs("the answer", a, [true, 1]), differs("the separator", l.rows("SELECT VAL FROM DCU_CONFIG WHERE SETTING = 'SEPARATOR'"), [["|"]]), differs("the factor", l.rows("SELECT FACTOR FROM DCU_FIELD_MAP WHERE CHANNEL = 'CU63'"), [[1.5]]));
	} },
	{ id: "no-instrument", asks: "An empty instrument id is refused", run: async (l) => differs("the answer", refused(await call(l, "DcuSetup.Configure", "")), [false, "NO_INSTRUMENT"]) },
	{ id: "parsed", asks: "The vendor's file gives its run and its six rows, the readings as numbers", run: async (l) => {
		configured(l);
		return differs("the answer", await call(l, "RunFile.Parse", "NEB-01", RUN), [true, ["R-7001", PARSED]]);
	} },
	{ id: "line-ends", asks: "CR LF and empty lines make no difference", run: async (l) => {
		configured(l);
		return differs("the answer", await call(l, "RunFile.Parse", "NEB-01", `${RUN.replaceAll("\n", "\r\n").replace("\r\n1;", "\r\n\r\n1;")}\r\n`), [true, ["R-7001", PARSED]]);
	} },
	{ id: "bad-file", asks: "A file that is not whole is refused", run: async (l) => {
		configured(l);
		const lines = RUN.trimEnd().split("\n");
		for (const [what, text] of [["without its first line", lines.slice(1).join("\n")], ["without #END", lines.slice(0, -1).join("\n")], ["with a row missing", [...lines.slice(0, 3), ...lines.slice(4)].join("\n")], ["that is empty", ""]] as const) {
			const wrong = differs(`a file ${what}`, refused(await call(l, "RunFile.Parse", "NEB-01", text)), [false, "BAD_FILE"]);
			if (wrong) return wrong;
		}
	} },
	{ id: "not-configured", asks: "An instrument without settings is refused", run: async (l) => differs("the answer", refused(await call(l, "RunFile.Parse", "NEB-01", RUN)), [false, "NOT_CONFIGURED"]) },
	{ id: "signs-from-settings", asks: "The separator and the decimal sign come from the settings", run: async (l) => {
		configured(l, "NEB-02", "|", ".");
		return differs("the answer", await call(l, "RunFile.Parse", "NEB-02", RUN.replaceAll(";", "|").replaceAll(",", ".")), [true, ["R-7001", PARSED]]);
	} },
	{ id: "saved", asks: "The results are saved with factor, limit, qualifier and unit, and the run with their number", run: async (l) => {
		configured(l);
		const a = await call(l, "RunImport.Import", "NEB-01", RUN);
		return first(differs("the answer", a, [true, [4, 2]]), differs("the results", results(l), [["S-501", "Copper", 12.5, "", "mg/L"], ["S-501", "Lead", 0.005, "<", "mg/L"], ["S-501", "Zinc", 0.051, "<", "mg/L"], ["S-502", "Copper", 0.75, "", "mg/L"]]), differs("the run", l.rows("SELECT RUN_ID, INSTRUMENT_ID, STATUS, RESULT_COUNT FROM RUNS"), [["R-7001", "NEB-01", "IMPORTED", 4]]));
	} },
	{ id: "rejects", asks: "Unknown samples and channels are set aside with their line", run: async (l) => {
		configured(l);
		await call(l, "RunImport.Import", "NEB-01", RUN);
		return differs("the rejects", l.rows("SELECT LINE_NO, REASON, RAW_LINE FROM RUN_REJECTS ORDER BY LINE_NO"), [[5, "UNKNOWN_SAMPLE", "5;S-599;CU63;1,1"], [6, "UNKNOWN_CHANNEL", "6;S-502;XX99;3,3"]]);
	} },
	{ id: "run-exists", asks: "A run that is there is refused and nothing changes", run: async (l) => {
		configured(l);
		await call(l, "RunImport.Import", "NEB-01", RUN);
		const before = [counts(l), results(l)];
		const a = await call(l, "RunImport.Import", "NEB-01", RUN.replace("12,5", "99"));
		return first(differs("the answer", refused(a), [false, "RUN_EXISTS"]), differs("what is saved", [counts(l), results(l)], before));
	} },
	{ id: "codes-passed-on", asks: "Import gives the refusals of the file on, and writes nothing", run: async (l) => {
		configured(l);
		return first(differs("a broken file", refused(await call(l, "RunImport.Import", "NEB-01", RUN.replace("ROWS=6", "ROWS=7"))), [false, "BAD_FILE"]), differs("another instrument", refused(await call(l, "RunImport.Import", "NEB-77", RUN)), [false, "NOT_CONFIGURED"]), differs("what was written", counts(l), [0, 0, 0]));
	} },
	{ id: "whole-or-nothing", asks: "A run that cannot be saved whole leaves nothing", run: async (l) => {
		configured(l);
		l.exec("CREATE TRIGGER FULL BEFORE INSERT ON RUN_REJECTS BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;");
		await l.call("Nebula.RunImport.Import", ["NEB-01", RUN]);
		const wrong = differs("what was written", counts(l), [0, 0, 0]);
		if (wrong) return wrong;
		l.exec("DROP TRIGGER FULL;");
		await l.call("Nebula.RunImport.Import", ["NEB-01", RUN]);
		return differs("what was written", counts(l), [0, 0, 0]) ? undefined : "nothing is saved when it can be";
	} },
	{ id: "newer-firmware", asks: "Readings in ug/L of firmware 2.1 are saved in mg/L, beside files of 2.0", from: 1, run: async (l) => {
		configured(l);
		const a = await call(l, "RunImport.Import", "NEB-01", NEWER);
		return first(differs("the answer", a, [true, [3, 0]]), differs("the results", results(l, "R-7002"), [["S-502", "Copper", 0.85, "", "mg/L"], ["S-502", "Zinc", 1.224, "", "mg/L"], ["S-503", "Lead", 0.005, "<", "mg/L"]]));
	} },
	{ id: "measured-again", asks: "A rejected run is replaced by its new file", from: 2, run: async (l) => {
		configured(l);
		await call(l, "RunImport.Import", "NEB-01", RUN);
		l.exec("UPDATE RUNS SET STATUS = 'REJECTED'");
		const a = await call(l, "RunImport.Import", "NEB-01", RUN.replace("1;S-501;CU63;12,5\n", "").replace("ROWS=6", "ROWS=5").replace("0,75", "0,8"));
		return first(differs("the answer", a, [true, [3, 2]]), differs("rows", counts(l), [1, 3, 2]), differs("copper", l.rows("SELECT VAL FROM RESULTS WHERE ANALYTE = 'Copper'"), [[0.8]]), differs("the run", l.rows("SELECT STATUS, RESULT_COUNT FROM RUNS"), [["IMPORTED", 3]]));
	} },
];

export const faults: Fault[] = [
	{ file: "DcuSetup.ssl", find: '{"ZN66", "Zinc", 1.02, 0.05}', put: '{"ZN66", "Zinc", 1.2, 0.05}', noticedBy: "configured" },
	{ file: "DcuSetup.ssl", find: "nAdded += 1;\n\t:ENDIF;\n\n\t:FOR", put: ":ENDIF;\n\tnAdded += 1;\n\n\t:FOR", noticedBy: "configured-twice" },
	{ file: "DcuSetup.ssl", find: "\t:FOR nIndex := 1 :TO ALen(aSettings);", put: "\tRunSQL(\"DELETE FROM DCU_CONFIG WHERE INSTRUMENT_ID = ?\",, {sInstrumentId});\n\t:FOR nIndex := 1 :TO ALen(aSettings);", noticedBy: "changes-kept" },
	{ file: "DcuSetup.ssl", find: '{"NO_INSTRUMENT"', put: '{"FAILED"', noticedBy: "no-instrument" },
	{ file: "RunFile.ssl", find: "sQualifier := \"<\";", put: "", noticedBy: "parsed" },
	{ file: "RunFile.ssl", find: "nEnd != ALen(aRows)", put: "nEnd < 0", noticedBy: "bad-file" },
	{ file: "RunFile.ssl", find: '{"NOT_CONFIGURED"', put: '{"BAD_FILE"', noticedBy: "not-configured" },
	{ file: "RunFile.ssl", find: "BuildArray(sLine, .F., sSeparator)", put: 'BuildArray(sLine, .F., ";")', noticedBy: "signs-from-settings" },
	{ file: "RunFile.ssl", find: 'StrTran(sText, Chr(13), "")', put: 'StrTran(sText, Chr(13), "x")', noticedBy: "line-ends" },
	{ file: "RunFile.ssl", find: "nReading / 1000", put: "nReading", noticedBy: "newer-firmware" },
	{ file: "RunImport.ssl", find: "nValue < aMap[1][3]", put: ".F.", noticedBy: "saved" },
	{ file: "RunImport.ssl", find: 'DoProc("LineOf", {sText, aRow[1]})', put: "aRow[2]", noticedBy: "rejects" },
	{ file: "RunImport.ssl", find: '.NOT. Empty(sStatus) .AND. sStatus != "REJECTED"', put: ".F.", noticedBy: "run-exists" },
	{ file: "RunImport.ssl", find: ":RETURN aParsed;", put: ':RETURN {.F., {"FAILED", ""}};', noticedBy: "codes-passed-on" },
	{ file: "RunImport.ssl", find: "EndLimsTransaction(, bCommit)", put: "EndLimsTransaction(, .T.)", noticedBy: "whole-or-nothing" },
	{ file: "RunImport.ssl", find: "RunSQL(\"DELETE FROM RUN_REJECTS WHERE RUN_ID = ?\",, {sRunId});", put: "", noticedBy: "measured-again" },
];
