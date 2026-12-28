import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	addCsvColumn,
	csvRow,
	deleteCsvColumn,
	parseClipboardGrid,
	csvDuplicateKeys,
	csvKeyColumns,
	parseCsv,
} from "../src/shared/csv";
import {
	badgeToneForValue,
	CSV_STATUS_PRESETS,
	DEFAULT_CSV_TABLE_CONFIG,
	effectiveCsvTableConfig,
	isUnrecognizedBadgeValue,
	knownBadgeValues,
	rowSaysGone,
	ruleFitsColumn,
	ruleForColumn,
} from "../src/shared/csvFormat";
import {
	cellMatchesQuery,
	compileCellMatcher,
	getTableViewState,
	parseTableViewStateStore,
	replaceCellMatches,
	sanitizeTableViewState,
	serializeTableViewStateStore,
	upsertTableViewState,
} from "../src/shared/tablePower";

describe("Round 5B: CSV 1-column empty row preservation", () => {
	test("csvRow emits quoted empty string for 1-column empty rows so re-parsing keeps them", () => {
		expect(csvRow([""])).toBe('""');
		expect(csvRow([""], "\t")).toBe('""');
		expect(csvRow([""], ";")).toBe('""');
		expect(csvRow([""], "|")).toBe('""');

		// Multi-column empty rows and single non-empty rows stay unchanged
		expect(csvRow(["", ""])).toBe(",");
		expect(csvRow(["alpha"])).toBe("alpha");
		expect(csvRow([])).toBe("");

		const doc = `${csvRow(["name"])}\n${csvRow([""])}\n${csvRow(["beta"])}\n`;
		const parsed = parseCsv(doc);
		expect(parsed.header.map((c) => c.text)).toEqual(["name"]);
		expect(parsed.rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["beta"]]);
	});

	test("deleteCsvColumn preserves rows reduced to a single empty cell or zero cells", () => {
		// Deleting col 1 leaves col 0 empty on row 0
		const leftEmpty = "a,b\n,x\ny,z\n";
		const del1 = deleteCsvColumn(leftEmpty, parseCsv(leftEmpty), 1)!;
		expect(del1).toBe('a\n""\ny\n');
		expect(parseCsv(del1).rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["y"]]);

		// Deleting col 0 leaves col 1 empty on row 0
		const rightEmpty = "a,b\nx,\ny,z\n";
		const del0 = deleteCsvColumn(rightEmpty, parseCsv(rightEmpty), 0)!;
		expect(del0).toBe('b\n""\nz\n');
		expect(parseCsv(del0).rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["z"]]);

		// Row with both cells empty keeps a preserved empty row
		const bothEmpty = "a,b\n,\ny,z\n";
		const delBoth = deleteCsvColumn(bothEmpty, parseCsv(bothEmpty), 1)!;
		expect(delBoth).toBe('a\n""\ny\n');
		expect(parseCsv(delBoth).rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["y"]]);

		// Already-quoted empty remaining cell stays `""` (never double-quoted)
		const alreadyQuoted = 'a,b\n"",x\ny,z\n';
		const delQuoted = deleteCsvColumn(alreadyQuoted, parseCsv(alreadyQuoted), 1)!;
		expect(delQuoted).toBe('a\n""\ny\n');
		expect(parseCsv(delQuoted).rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["y"]]);

		// Ragged 1-cell row losing its only cell still emits `""`
		const ragged = "a,b\nonly\ny,z\n";
		const delRagged = deleteCsvColumn(ragged, parseCsv(ragged), 0)!;
		expect(delRagged).toBe('b\n""\nz\n');
		expect(parseCsv(delRagged).rows.map((r) => r.map((c) => c.text))).toEqual([[""], ["z"]]);
	});
});

describe("Round 5B: addCsvColumn ragged long-row alignment", () => {
	test("inserts the new column after the last header-width cell without hijacking extra trailing cells", () => {
		const raw = [
			"a,b",
			"1,2",
			"3",
			"4,5,extra1,extra2",
			'6,"7, quoted",extra3',
			"8,,extra4",
		].join("\n");
		const added = addCsvColumn(raw, parseCsv(raw), "c", "DEF")!;
		expect(added).toBe(
			[
				"a,b,c",
				"1,2,DEF",
				"3,,DEF",
				"4,5,DEF,extra1,extra2",
				'6,"7, quoted",DEF,extra3',
				"8,,DEF,extra4",
			].join("\n"),
		);

		const reparsed = parseCsv(added);
		expect(reparsed.header.map((c) => c.text)).toEqual(["a", "b", "c"]);
		expect(reparsed.rows.map((r) => r[2]?.text)).toEqual(["DEF", "DEF", "DEF", "DEF", "DEF"]);
		expect(reparsed.rows[2]!.map((c) => c.text)).toEqual(["4", "5", "DEF", "extra1", "extra2"]);
		expect(reparsed.rows[3]!.map((c) => c.text)).toEqual(["6", "7, quoted", "DEF", "extra3"]);
		expect(reparsed.rows[4]!.map((c) => c.text)).toEqual(["8", "", "DEF", "extra4"]);
	});

	test("preserves CRLF, blank lines, and TSV delimiter on long ragged rows", () => {
		const tsv = "k\tv\r\n\r\na\tb\textra\r\n";
		const added = addCsvColumn(tsv, parseCsv(tsv), "status", "found")!;
		expect(added).toBe("k\tv\tstatus\r\n\r\na\tb\tfound\textra\r\n");
	});
});

describe("Round 5B: parseClipboardGrid quoted plain-text safety", () => {
	test("preserves SSL/code expressions and plain quoted strings without stripping quotes", () => {
		expect(parseClipboardGrid('"foo" + "bar"')).toEqual([['"foo" + "bar"']]);
		expect(parseClipboardGrid('"UTF-8"')).toEqual([['"UTF-8"']]);
		expect(parseClipboardGrid('"UTF-8"\r\n')).toEqual([['"UTF-8"']]);
		expect(parseClipboardGrid('""')).toEqual([['""']]);
		expect(parseClipboardGrid('"""')).toEqual([['"""']]);
		expect(parseClipboardGrid('"unclosed quote')).toEqual([['"unclosed quote']]);
		expect(parseClipboardGrid('expr\t"foo" + "bar"\nnext\t"a" + "b"\n')).toEqual([
			["expr", '"foo" + "bar"'],
			["next", '"a" + "b"'],
		]);
		expect(parseClipboardGrid('a\t"unclosed\nb\tc')).toEqual([
			["a", '"unclosed'],
			["b", "c"],
		]);
	});

	test("still parses valid RFC 4180 multiline, tab, escaped-quote, and multi-column clipboard grids", () => {
		expect(parseClipboardGrid('a\t"hello\nworld"\nc\td\n')).toEqual([
			["a", "hello\nworld"],
			["c", "d"],
		]);
		expect(parseClipboardGrid('"Single\nMultiline Cell"')).toEqual([["Single\nMultiline Cell"]]);
		expect(parseClipboardGrid('"Line 1\r\nLine 2"\r\n')).toEqual([["Line 1\nLine 2"]]);
		expect(parseClipboardGrid('"has\ttab"')).toEqual([["has\ttab"]]);
		expect(parseClipboardGrid('"""UTF-8"""')).toEqual([['"UTF-8"']]);
		expect(parseClipboardGrid('"say ""hi"""')).toEqual([['say "hi"']]);
		expect(parseClipboardGrid('"a"\t"b"\n"c"\t"d"')).toEqual([
			["a", "b"],
			["c", "d"],
		]);
	});
});

describe("Round 5B: parseCsv delimiter auto-detection", () => {
	test("detects TSV and semicolon delimiters across multiline quoted headers", () => {
		const multilineTsv = '"Last,\nFirst"\tStatus\nDoe, Jane\tverified\n';
		const tsv = parseCsv(multilineTsv);
		expect(tsv.delimiter).toBe("\t");
		expect(tsv.header.map((c) => c.text)).toEqual(["Last,\nFirst", "Status"]);
		expect(tsv.rows.map((r) => r.map((c) => c.text))).toEqual([["Doe, Jane", "verified"]]);

		const multilineSemi = 'id;"Desc, ""quoted""\r\nwith\ttab";status\r\n1;ok;done\r\n';
		const semi = parseCsv(multilineSemi);
		expect(semi.delimiter).toBe(";");
		expect(semi.header.map((c) => c.text)).toEqual(["id", 'Desc, "quoted"\r\nwith\ttab', "status"]);
		expect(semi.rows.map((r) => r.map((c) => c.text))).toEqual([["1", "ok", "done"]]);
	});

	test("skips leading blank lines after BOM before detecting delimiter and keeps exact source offsets", () => {
		const leadingLf = "\n\nname\tstatus\nA\tdone\n";
		const t1 = parseCsv(leadingLf);
		expect(t1.delimiter).toBe("\t");
		expect(t1.header.map((c) => c.text)).toEqual(["name", "status"]);
		expect(leadingLf.slice(t1.header[0]!.start, t1.header[0]!.end)).toBe("name");

		const bomLeadingCrlf = "\uFEFF\r\n\r\na;b;c\r\n1;2;3\r\n";
		const t2 = parseCsv(bomLeadingCrlf);
		expect(t2.delimiter).toBe(";");
		expect(t2.header.map((c) => c.text)).toEqual(["a", "b", "c"]);
		expect(bomLeadingCrlf.slice(t2.header[0]!.start, t2.header[0]!.end)).toBe("a");
		expect(bomLeadingCrlf.slice(t2.rows[0]![0]!.start, t2.rows[0]![0]!.end)).toBe("1");
	});

	test("detects delimiter on CR-only files without scanning into later rows containing commas", () => {
		const crSemi = "name;status\rA;done, ok\r";
		const tSemi = parseCsv(crSemi);
		expect(tSemi.delimiter).toBe(";");
		expect(tSemi.header.map((c) => c.text)).toEqual(["name", "status"]);
		expect(tSemi.rows.map((r) => r.map((c) => c.text))).toEqual([["A", "done, ok"]]);

		const crTsv = "\r\rname\tstatus\rA\tdone, ok\r";
		const tTsv = parseCsv(crTsv);
		expect(tTsv.delimiter).toBe("\t");
		expect(tTsv.rows.map((r) => r.map((c) => c.text))).toEqual([["A", "done, ok"]]);

		const crPipe = "name|status\rA|done, ok\r";
		const tPipe = parseCsv(crPipe);
		expect(tPipe.delimiter).toBe("|");
		expect(tPipe.rows.map((r) => r.map((c) => c.text))).toEqual([["A", "done, ok"]]);
	});

	test("does not let a stray quote inside an unquoted header field derail delimiter detection", () => {
		const stray = 'Size 12"\tStatus\n1\tdone\n';
		const parsed = parseCsv(stray);
		expect(parsed.delimiter).toBe("\t");
		expect(parsed.header.map((c) => c.text)).toEqual(['Size 12"', "Status"]);
	});
});

describe("Round 5B: csvFormat case deduplication and manifest/schema statuses", () => {
	test("a column that is called State and has states of its own is no column of slips, and a slip among the app's words is one", () => {
		const own = ruleForColumn(effectiveCsvTableConfig(), "State")!;
		expect(ruleFitsColumn(own, ["IN USE", "FULL", "EMPTY", ""])).toBe(false);
		// One word in common makes it no status column of the app's.
		expect(ruleFitsColumn(own, ["STORED", "OUT", "SENT", "Disposed"])).toBe(false);
		expect(ruleFitsColumn(own, ["verified", "blocked", "verifed"])).toBe(true);
		expect(ruleFitsColumn(own, [])).toBe(true);
		// Whoever has made a rule for the project means it, whatever the column has.
		const made = effectiveCsvTableConfig({ rules: [{ columns: ["State"], values: { "IN USE": "active" } }] });
		expect(ruleFitsColumn(ruleForColumn(made, "State"), ["FULL", "EMPTY"])).toBe(true);
		expect(ruleFitsColumn(null, ["x"])).toBe(false);
	});

	test("a section and a setting name a row together, and one name that is there twice is a slip", () => {
		const settings = "Section,Setting\nMAIL,SENDER\nTEMP,A\nTEMP,B\nTEMP,C\nTRANSPORT,A\nTRANSPORT,B\n";
		expect(csvKeyColumns(parseCsv(settings))).toBe(2);
		expect(csvDuplicateKeys(parseCsv(`${settings}TRANSPORT,b\n`), 0, 1)).toEqual([{ key: "TRANSPORT, B", rows: [5, 6] }]);
		expect(csvKeyColumns(parseCsv(`${settings}TRANSPORT,b\n`))).toBe(2);
		expect(csvKeyColumns(parseCsv("Id,Name\nA-1,x\nA-1,y\nA-2,z\n"))).toBe(1);
		// Two rows copied below, their code forgotten, among many that have one of their own.
		expect(csvKeyColumns(parseCsv(`Id,Name\n${Array.from({ length: 40 }, (_, n) => `A-${n},x\n`).join("")}B-1,x\nB-1,y\nB-2,z\nB-2,w\n`))).toBe(1);
		expect(csvKeyColumns(parseCsv("Id,Name\nA-1,x\nA-1,x\nA-2,z\nA-2,z\n"))).toBe(1);
	});

	test("a setting for one area stands beside the general one, and the area is part of its name", () => {
		const rows = ["APP,VERSION,,2,release", "DIP,JUMP,,0.8,W-1", "DIP,JUMP,VAN,1.2,W-1", "DIP,JUMP,OST,1.5,W-1", "DIP,WARN,,0.4,W-2", "GAP,HOURS,,18,W-2", "GAP,HOURS,KEL,8,W-2", "PAGE,WIDTH,,72,W-3"];
		const read = (...more: string[]) => parseCsv(["Section,Name,Area,SetTo,Ticket", ...more].join("\n") + "\n");
		expect(csvKeyColumns(read(...rows))).toBe(3);
		// Each has a general one and two areas: more rows have an area than have none.
		expect(csvKeyColumns(parseCsv("Section,Name,Area,SetTo\nDIP,JUMP,,1\nDIP,JUMP,OST,2\nDIP,JUMP,VAN,3\nDIP,WARN,,1\nDIP,WARN,OST,2\nDIP,WARN,VAN,3\n"))).toBe(3);
		// Beside many settings that have one row each too, where the first two would nearly do.
		expect(csvKeyColumns(read(...rows, ..."ABCDEFGHIJKLMNOPQRSTUVWX".split("").map((n) => `Z,${n},,1,W-4`)))).toBe(3);
		// In a short list too: one setting of five has a value of its own for a district.
		expect(csvKeyColumns(parseCsv("Part,Name,District,SetTo,Unit,Ticket\nDAY,MAX_GAP_H,,3,h,SN-1\nDAY,MAX_GAP_H,NOR,5,h,SN-2\nLOGGER,STEP,,10,min,SN-1\nMONTH,LEAST,,25,days,SN-1\nWARN,RAIN,,40,mm,SN-1\n"))).toBe(3);
		// Also where the others hold in one district each.
		expect(csvKeyColumns(parseCsv("Part,Name,District,SetTo\nDAY,MAX_GAP_H,,3\nDAY,MAX_GAP_H,NOR,5\nLOGGER,STEP,NOR,10\nMONTH,LEAST,SOU,25\nWARN,RAIN,NOR,40\n"))).toBe(3);
		// The same area twice is a slip, and is said with all three.
		const slip = read(...rows.slice(0, 4), "DIP,JUMP,OST,1.6,W-9", ...rows.slice(4));
		expect([csvKeyColumns(slip), csvDuplicateKeys(slip, 0, 2)]).toEqual([3, [{ key: "DIP, JUMP, OST", rows: [3, 4] }]]);
		// Two values for one name are a slip as well, and the value is no part of the name: there is none without one.
		const values = parseCsv("Section,Name,SetTo,Unit\nDIP,JUMP,1,m\nDIP,JUMP,2,m\nDIP,WARN,3,m\nGAP,A,4,h\nGAP,B,5,h\nGAP,C,6,h\n");
		expect([csvKeyColumns(values), csvDuplicateKeys(values, 0, 1).map((d) => d.key)]).toEqual([2, ["DIP, JUMP"]]);
		// Nor is it one because it was left out once: most have one.
		const leftOut = parseCsv("Section,Name,SetTo,Unit\nDIP,JUMP,,m\nDIP,JUMP,2,m\nDIP,WARN,3,m\nGAP,A,4,h\nGAP,B,5,h\nGAP,C,6,h\n");
		expect([csvKeyColumns(leftOut), csvDuplicateKeys(leftOut, 0, 1).map((d) => d.key)]).toEqual([2, ["DIP, JUMP"]]);
		// A remark, or the number of what came after, is no part of a name: the row that is there twice is what is looked for.
		const said = (text: string) => ((table) => csvDuplicateKeys(table, 0, csvKeyColumns(table) - 1).map((d) => d.key))(parseCsv(text));
		expect(said("ID,Name,Superseded by,Status\nW-1,a,,Open\nW-2,b,,Open\nW-3,c,,Open\nW-4,d,,Open\nW-4,d,W-9,Open\nW-5,e,,Open\n")).toEqual(["W-4"]);
		expect(said("Ticket,Name,After,Status\nW-1,a,,Open\nW-2,b,,Open\nW-2,b,W-7,Open\nW-3,c,,Open\nW-4,d,,Open\nW-4,d,W-9,Open\nW-5,e,,Open\nW-6,f,,Open\nW-7,g,,Open\n")).toEqual(["W-2", "W-4"]);
		expect(said("ID,Name,After,Status\nW-1,a,,Open\nW-1,a,W-7,Open\nW-2,b,,Open\nW-2,b,W-9,Open\nW-3,c,,Open\nW-4,d,,Open\nW-5,e,,Open\nW-6,f,,Open\n")).toEqual(["W-1", "W-2"]);
		// One word or a number is no better, and with what beside it a row has none.
		for (const [name, one, other] of [["State", "corrected", "estimated"], ["ReplacedBy", "W-7", "W-9"]])
			expect([name, said(`Section,Name,${name},SetTo\nDIP,JUMP,,1\nDIP,JUMP,${one},2\nDIP,WARN,,1\nDIP,LOW,,1\nDIP,HIGH,,1\nGAP,DAYS,,1\nGAP,HOURS,,1\nGAP,HOURS,${other},2\nGAP,LEAST,,1\n`)]).toEqual([name, ["DIP, JUMP", "GAP, HOURS"]]);
		// Beside a column that names a row by itself, or names that mostly come once, an area is one more fact about the row.
		expect(said("ID,Name,Area,Status\nW-1,a,,Open\nW-1,a,OST,Open\nW-2,b,,Open\nW-2,b,VAN,Open\nW-3,c,,Open\nW-4,d,,Open\nW-5,e,VAN,Open\nW-6,f,,Open\n")).toEqual(["W-1", "W-2"]);
		expect(said("Gauge,Kind,Area,Level\nFord,float,OST,1\nMill,float,OST,2\nMill,float,VAN,3\nWeir,radar,VAN,4\nLock,radar,KEL,5\nBridge,float,KEL,6\n")).toEqual(["Mill"]);
		// What the column is called says where the row holds, however that is written, and wherever the general one stands.
		for (const name of ["Area", "SiteCode", "for_region", "Valid for", "LAB"]) expect([name, said(`Section,Name,${name},SetTo\nDIP,JUMP,OST,2\nDIP,WARN,VAN north,1\nDIP,JUMP,,1\nDIP,WARN,,1\nDIP,WARN,VAN north,3\n`)]).toEqual([name, ["DIP, WARN, VAN north"]]);
		// A column that this list does not know goes by what is in it, and what is told of a row is no part of its name whatever word is in it.
		const marked = (name: string) => said(`Section,Name,${name},SetTo\nDIP,JUMP,,1\nDIP,JUMP,ost,2\nDIP,WARN,,1\nDIP,LOW,,1\nDIP,HIGH,,1\nGAP,DAYS,,1\nGAP,HOURS,,1\nGAP,HOURS,van,2\nGAP,LEAST,,1\n`);
		for (const name of ["Division", "Wellfield", "Bereich", "Valid in", "Area (empty: all)"]) expect([name, marked(name)]).toEqual([name, []]);
		for (const name of ["Reason for change", "ChangedByUser", "Remark for the office", "Last user", "Location of file", "Note"]) expect([name, marked(name)]).toEqual([name, ["DIP, JUMP", "GAP, HOURS"]]);
		// Most rows have a value there, and two of a pair go without.
		expect(said("Section,Name,Limit,Unit\nDIP,JUMP,,m\nDIP,JUMP,2,m\nDIP,WARN,3,m\nDIP,LOW,4,m\nDIP,HIGH,5,m\nGAP,DAYS,6,d\nGAP,HOURS,,h\nGAP,HOURS,8,h\nGAP,LEAST,9,h\n")).toEqual(["DIP, JUMP", "GAP, HOURS"]);
		const days = (...remarks: string[]) => said(`Well,Date,Remark,Level\n${["G-1", "G-2", "G-3"].flatMap((well, n) => ["01", "02", "03", "04"].map((day) => `${well},2026-01-${day},,3.4\n${day === "02" && remarks[n] ? `${well},2026-01-02,${remarks[n]},3.5\n` : ""}`)).join("")}`);
		expect([days("", "read again"), days("again", "again"), days("read again", "after rain")]).toEqual([["G-2, 2026-01-02"], ["G-1, 2026-01-02", "G-2, 2026-01-02"], ["G-1, 2026-01-02", "G-2, 2026-01-02"]]);
	});

	test("a short list of settings is one before a district has a value beside the general one, and says a real duplicate", () => {
		const keys = (rows: string[], columns = "Part,Name,District,SetTo") => {
			const table = parseCsv([columns, ...rows].join("\r\n") + "\r\n");
			const n = csvKeyColumns(table);
			return [n, csvDuplicateKeys(table, 0, n - 1)];
		};
		const others = ["LOGGER,STEP,,10", "MONTH,LEAST,,25", "WARN,RAIN,,40"];
		expect(keys(["DAY,MAX_GAP_H,,3", "DAY,LEAST_H,,20", ...others])).toEqual([3, []]);
		// One setting has values for its districts and no general one.
		expect(keys(["DAY,MAX_GAP_H,SOU,3", "DAY,MAX_GAP_H,NOR,5", ...others])).toEqual([3, []]);
		// The others hold in one district each, with a general one among them or none, and one name is in two parts.
		expect(keys(["DAY,MAX_GAP_H,SOU,3", "DAY,MAX_GAP_H,NOR,5", "LOGGER,STEP,SOU,10", "MONTH,LEAST,NOR,25", "WARN,STEP,SOU,40"])).toEqual([3, []]);
		expect(keys(["DAY,MAX_GAP_H,SOU,3", "DAY,MAX_GAP_H,NOR,5", "LOGGER,STEP,,10", "MONTH,LEAST,NOR,25", "WARN,RAIN,SOU,40"], "SettingGroup,Name,Site,SetTo")).toEqual([3, []]);
		expect(keys(["DAY,MAX_GAP_H,SOU,3", "DAY,max_gap_h,sou,5", "LOGGER,STEP,SOU,10", "MONTH,LEAST,NOR,25", "WARN,RAIN,SOU,40"])).toEqual([3, [{ key: "DAY, MAX_GAP_H, SOU", rows: [0, 1] }]]);
		// Half of them hold everywhere.
		expect(keys(["DAY,MAX_GAP_H,,3", "DAY,LEAST_H,SOU,20", "WARN,RAIN,,40", "WARN,SNOW,NOR,15"])).toEqual([3, []]);
		// Everywhere may be written out.
		for (const all of ["ALL", "*", "-", "any", "Every", "everywhere", "General", "default"])
			expect([all, ...keys(["DAY,MAX_GAP_H,NOR,5", ...["DAY,MAX_GAP_H,,3", ...others].map((row) => row.replace(",,", `,${all},`))])]).toEqual([all, 3, []]);
		// With a space after each comma, and a first column that says nothing.
		for (const all of ["", "ALL"])
			expect([all, ...keys([`DAY, MAX_GAP_H, ${all}, 3`, "DAY, MAX_GAP_H, NOR, 5", "LOGGER, STEP, , 10", "MONTH, LEAST, , 25", "WARN, RAIN, , 40"], "Program, Name, District, SetTo")]).toEqual([all, 3, []]);
		// The same general one twice: it has no third name, and none is said.
		expect(keys(["DAY,MAX_GAP_H,,3", "DAY,LEAST_H,,20", "DAY,max_gap_h,,4", ...others, "SNOW,STEP,,60"])).toEqual([3, [{ key: "DAY, MAX_GAP_H", rows: [0, 2] }]]);
		expect(keys(["DAY,MAX_GAP_H,,3", "DAY,MAX_GAP_H,,4", ...others])).toEqual([3, [{ key: "DAY, MAX_GAP_H", rows: [0, 1] }]]);
		// Where most stand in a district the first column is what a row is called.
		expect(keys(["Ford,float,,1", "Mill,float,OST,2", "Mill,radar,VAN,3", "Weir,radar,,4", "Lock,radar,KEL,5"], "Gauge,Kind,Area,Level")).toEqual([1, [{ key: "Mill", rows: [1, 2] }]]);
		// A remark before the value is no part of the name.
		expect(keys(["DAY,MAX_GAP_H,,3", "DAY,LEAST_H,,20", "DAY,LEAST_H,dry years,15", ...others], "Part,Name,Remark,SetTo")).toEqual([2, [{ key: "DAY, LEAST_H", rows: [1, 2] }]]);
	});

	test("a well, a gauge or a part that is entered twice is said, though the third column names a place and is mostly empty", () => {
		const said = (columns: string, rows: string[]) => {
			const table = parseCsv([columns, ...rows].join("\r\n") + "\r\n");
			const n = csvKeyColumns(table);
			return [n, csvDuplicateKeys(table, 0, n - 1)];
		};
		const wells = Array.from({ length: 60 }, (_, at) => `W-${at + 1},${at % 2 ? "observation" : "production"},${at % 5 ? "" : "KEL"},${20 + at}`);
		expect(said("Well,Kind,Wellfield,Depth", [...wells, "W-7,observation,,31"])).toEqual([1, [{ key: "W-7", rows: [6, 60] }]]);
		expect(said("Gauge,Kind,Station,Level", ["Ford,float,,1", "Mill,float,,2", "Mill,radar,,3", "Weir,radar,KEL,4", "Lock,radar,KEL,5"])).toEqual([1, [{ key: "Mill", rows: [1, 2] }]]);
		expect(said("Logger,Model,Location,Bought", ["L-1,CR300,,2020", "L-2,CR300,,2020", "L-3,CR1000,Mill,2021", "L-2,CR1000,,2022", "L-4,CR300,,2022"])).toEqual([1, [{ key: "L-2", rows: [1, 3] }]]);
		expect(said("Course,Method,Basin,Since", ["Hut,tube,*,1961", "Pass,tube,*,1970", "Pass,pillow,*,1971", "Lake,tube,*,1980"])).toEqual([1, [{ key: "Pass", rows: [1, 2] }]]);
		// Each with a name of its own, one below the other, and in two regions.
		const stations = ["R-01,Ford,,1961", "R-02,Mill,,1970", "R-02,Lock,,1980", "R-05,Hut,OST,1981"];
		expect(said("Station,Name,Region,Since", stations)).toEqual([1, [{ key: "R-02", rows: [1, 2] }]]);
		expect(said("Station,Name,Region,Since", ["Ford,Old ford,,1961", "Mill,Mill bridge,,1970", "Mill,Mill weir,,1980", "Hut,Pass,OST,1981"])).toEqual([1, [{ key: "Mill", rows: [1, 2] }]]);
		expect(said("Station,Name,Region,Since", ["R-01,Ford,,1961", "R-02,Mill,OST,1970", "R-02,Mill,VAN,1970", "R-04,Lock,,1980", "R-05,Hut,OST,1981"])).toEqual([1, [{ key: "R-02", rows: [1, 2] }]]);
		// A part may be one of a pump. Then it has a number, or a kind that others have too, or its second row is far below.
		expect(said("Part,Name,Location,Stock", ["P-1,Pump,,3", "P-2,Valve,,4", "P-2,Seal,,1", "P-3,Hose,HUT,9"])).toEqual([1, [{ key: "P-2", rows: [1, 2] }]]);
		expect(said("Part,Kind,Location,Stock", ["pump,steel,,3", "valve,steel,,4", "valve,brass,,1", "seal,brass,,7", "hose,rubber,HUT,9"])).toEqual([1, [{ key: "valve", rows: [1, 2] }]]);
		expect(said("Part,Name,Location,Stock", ["pump,big,,3", "valve,ball,,4", "seal,ring,,7", "valve,gate,,1", "hose,long,HUT,9"])).toEqual([1, [{ key: "valve", rows: [1, 3] }]]);
		// A column for the value says that it is a list of settings, however few of them share a part.
		const settings = (n: number) => ["DAY,MAX_GAP_H,,3", "DAY,LEAST_H,,20", ...["LOGGER,STEP", "MONTH,LEAST", "WARN,RAIN", "SNOW,DEPTH", "ICE,THICK"].slice(0, n).map((row) => `${row},,1`)];
		expect([4, 5].map((n) => said("Part,Name,District,SetTo", settings(n)))).toEqual([[3, []], [3, []]]);
		// Without a column for the value it is no list of settings, and most rows with one name are none either way.
		expect(said("Part,Name,District", ["DAY,MAX_GAP_H,", "DAY,LEAST_H,", "LOGGER,STEP,"])).toEqual([1, [{ key: "DAY", rows: [0, 1] }]]);
		expect(said("Gauge,Kind,Station", ["Ford,float,", "Mill,float,", "Mill,float,KEL", "Weir,radar,KEL", "Lock,radar,"])).toEqual([1, [{ key: "Mill", rows: [1, 2] }]]);
		expect(said("Gauge,Kind,Area,Level", ["Mill,float,OST,2", "Mill,radar,VAN,3", "Weir,radar,KEL,4", "Lock,radar,KEL,5"])).toEqual([1, [{ key: "Mill", rows: [0, 1] }]]);
	});

	/** How many columns name a row of a list, and what is said of it: each name that is there twice, with its rows. */
	const namesOf = (columns: string, ...rows: string[]) => {
		const table = parseCsv([columns, ...rows].join("\r\n") + "\r\n");
		const n = csvKeyColumns(table);
		return [n, n ? csvDuplicateKeys(table, 0, n - 1) : []];
	};

	test("a row added at the foot for a section further up changes nothing of what names a row, and a real double there is said", () => {
		const settings = ["RAIN,MIN,1", "RAIN,MAX,9", "SNOW,DEPTH,4", "SNOW,LIMIT,5", "MAIL,SENDER,x", "MAIL,FORMAT,y"];
		expect(namesOf("Section,Setting,Value", ...settings, "RAIN,STEP,8")).toEqual([2, []]);
		expect(namesOf("Section,Setting,Value", ...settings, "RAIN,max,8")).toEqual([2, [{ key: "RAIN, MAX", rows: [1, 6] }]]);
		// Three sections of six, and one of them pasted below: nothing was looked for in it at all.
		const long = ["RAIN", "SNOW", "MAIL"].flatMap((section) => ["A", "B", "C", "D", "E", "F"].map((name) => `${section},${name},1`));
		expect(namesOf("Section,Setting,Set to", ...long, "RAIN,B,2")).toEqual([2, [{ key: "RAIN, B", rows: [1, 18] }]]);
		// No header says of these what names a row: how often a name comes does, in whatever order the rows are.
		const log = ["Ford,2026-01-10,1.0,0", "Mill,2026-01-10,1.0,0", "Weir,2026-01-11,1.1,0", "Ford,2026-04-10,1.0,0", "Mill,2026-04-10,1.0,0", "Weir,2026-04-11,1.1,0"];
		expect(namesOf("Gauge,Date,Slope,Offset", ...log)).toEqual([2, []]);
		expect(namesOf("Gauge,Date,Slope,Offset", ...log, "Mill,2026-01-10,1.2,0")).toEqual([2, [{ key: "Mill, 2026-01-10", rows: [1, 6] }]]);
		const columns = ["RAIN_DAY,ID,number,", "RAIN_DAY,DEPTH,number,", "RAIN_DAY,READ_ON,date,", "WELL,ID,number,", "WELL,NAME,varchar,", "GAUGE,ID,number,"];
		expect(namesOf("Table,Column,Type,Meaning", ...columns, "WELL,ID,varchar,key")).toEqual([2, [{ key: "WELL, ID", rows: [3, 6] }]]);
		// One name stands over nearly all of them.
		expect(namesOf("Screen,Field,Length", "DESK,A,1", "DESK,B,2", "DESK,C,3", "DESK,D,4", "MAP,A,1")).toEqual([2, []]);
	});

	test("a well that is entered once with its wellfield and once without is said to be there twice", () => {
		const wells = ["W-1,observation,KEL,20", "W-2,production,,31", "W-3,observation,OST,22", "W-2,production,KEL,31"];
		expect(namesOf("Well,Kind,Wellfield,Depth", ...wells)).toEqual([1, [{ key: "W-2", rows: [1, 3] }]]);
		expect(namesOf("Logger,Model,Station,Bought", "L-1,CR300,Ford,2020", "L-2,CR300,,2021", "L-2,CR300,Mill,2021", "L-3,CR6,,2022")).toEqual([1, [{ key: "L-2", rows: [1, 2] }]]);
		// A part in a list of what lies in the store, in one kind of it and in another.
		expect(namesOf("Part,Name,Location,Stock", "mast,tall,KEL,5", "mast,short,KEL,8", "valve,ball,SOU,8", "ring,seal,OST,8", "battery,cell,,1")).toEqual([1, [{ key: "mast", rows: [0, 1] }]]);
		// A setting that names itself, set twice.
		expect(namesOf("Setting,Set to,Remark", "STEP,10,", "KEEP_DAYS,30,", "KEEP_DAYS,40,dry years", "FORMAT,A,")).toEqual([1, [{ key: "KEEP_DAYS", rows: [1, 2] }]]);
		expect(namesOf("Setting,Remark,Value", "STEP,,10", "KEEP_DAYS,,30", "KEEP_DAYS,dry years,40", "FORMAT,,A")).toEqual([1, [{ key: "KEEP_DAYS", rows: [1, 2] }]]);
	});

	test("readings are no doubles, though they have a column for the value as settings do", () => {
		const day = (at: number) => `2026-01-${String(at + 1).padStart(2, "0")}`;
		const of = (names: string[], times: number, cells: (at: number) => string) => names.flatMap((name, n) => Array.from({ length: times - n }, (_, at) => `${name},${cells(at)},1.${at}`));
		expect(namesOf("Station,Parameter,Date,Value", ...of(["Ford,level", "Mill,level"], 6, day))).toEqual([0, []]);
		expect(namesOf("Station,Parameter,Date,Value", ...of(["Ford,level"], 30, day))).toEqual([0, []]);
		expect(namesOf("Logger,Channel,Time,Unit,Value", ...of(["L-1,rain", "L-1,air", "L-2,rain"], 9, (at) => `0${at}:00,mm`))).toEqual([0, []]);
		expect(namesOf("Well,Parameter,Depth,Date,Value", ...of(["W-1,temperature,5", "W-1,temperature,10", "W-2,temperature,5"], 9, day))).toEqual([0, []]);
		// What tells them apart need not be a time, and stands behind the unit.
		expect(namesOf("Well,Parameter,Unit,Depth,Value", ...of(["W-1,temperature,C", "W-2,temperature,C"], 5, (at) => String(at * 5)))).toEqual([0, []]);
		// The shortest there is: two gauges, read on two days.
		expect(namesOf("Station,Parameter,Date,Value", ...["Ford", "Mill"].flatMap((name) => [`${name},level,${day(0)},1`, `${name},level,${day(1)},2`]))).toEqual([0, []]);
		// Settings have fewer doubles than that, and three among eight are still said.
		const settings = ["RAIN,MIN,1", "RAIN,MAX,9", "SNOW,DEPTH,4", "SNOW,LIMIT,5", "ICE,THICK,3"];
		expect(namesOf("Section,Setting,Value", ...settings, ...settings.slice(1, 4).map((row) => `${row}0`))).toEqual([2, ["RAIN, MAX", "SNOW, DEPTH", "SNOW, LIMIT"].map((key, at) => ({ key, rows: [at + 1, at + 5] }))]);
		// Pasted a second time as a whole they are all there twice, those of one district too.
		const districts = ["RAIN,MIN,,1", "RAIN,MIN,NOR,2", "SNOW,DEPTH,,4"];
		expect(namesOf("Section,Setting,District,Value", ...districts, ...districts)).toEqual([3, ["RAIN, MIN", "RAIN, MIN, NOR", "SNOW, DEPTH"].map((key, at) => ({ key, rows: [at, at + 3] }))]);
	});

	test("an ID, a setting or a well that is entered twice is said, though its second row has another name, meaning or owner", () => {
		expect(namesOf("ID,Name,Value", "C-1,Depth,1", "C-2,Slope,2", "C-3,Zero,4", "C-1,Depth limit,3")).toEqual([1, [{ key: "C-1", rows: [0, 3] }]]);
		expect(namesOf("ID,Name,Group,Value", "C-1,Depth,A,1", "C-2,Slope,A,2", "C-3,Zero,B,4", "C-1,Depth,B,3")).toEqual([1, [{ key: "C-1", rows: [0, 3] }]]);
		expect(namesOf("Setting,Meaning,Value", "STEP,minutes between two readings,10", "KEEP_DAYS,how long,30", "KEEP_DAYS,how long they are kept,40", "LIMIT,top,5")).toEqual([1, [{ key: "KEEP_DAYS", rows: [1, 2] }]]);
		expect(namesOf("Section,Setting,Owner,Value", "RAIN,MIN,field,1", "RAIN,MAX,field,9", "SNOW,DEPTH,office,4", "SNOW,LIMIT,office,5", "SNOW,LIMIT,field,6")).toEqual([2, [{ key: "SNOW, LIMIT", rows: [3, 4] }]]);
		// With twenty rows it is seen from the list that the first column names them. With fewer it may be a section of two settings.
		const wells = (rows: number) => [...Array.from({ length: rows - 1 }, (_, at) => `W-${at + 1},Ure,${at}`), "W-7,Swale,3"];
		expect(namesOf("Well,River,Zero value", ...wells(20))).toEqual([1, [{ key: "W-7", rows: [6, 19] }]]);
		expect(namesOf("Section,Setting,Value", ...wells(19))).toEqual([2, []]);
	});

	test("one setting that several sections have is no double, whatever the section is called", () => {
		const rows = ["RAIN,ACTIVE,,1", "RAIN,LIMIT,,9", "SNOW,ACTIVE,,1", "MAIL,ACTIVE,,0", "ICE,LIMIT,,4"];
		for (const columns of ["Section,Setting,District,Value", "Module,Setting,Site,Set to", "Topic,Name,Lab,SetTo", "Program,Parameter,Region,Default value", "Screen,Field,Area,Value (mm)"]) {
			expect([columns, ...namesOf(columns, ...rows)]).toEqual([columns, 3, []]);
			expect([columns, ...namesOf(columns, ...rows, "RAIN,LIMIT,NOR,7", "rain,limit,nor,8")]).toEqual([columns, 3, [{ key: "RAIN, LIMIT, NOR", rows: [5, 6] }]]);
		}
		expect(namesOf("Section,Setting,District,Value", "ZONE1,ACTIVE,,1", "ZONE1,LIMIT,,9", "SNOW,DEPTH,,1", "MAIL,SENDER,,0", "ICE,THICK,,4")).toEqual([3, []]);
	});

	test("a few names that come again are slips, and more of them are how the list is made", () => {
		// Two of eight, and two of seven: there it can be either, and only what is the same in both columns is said.
		const loggers = ["L-1,Ford,2020", "L-1,Mill,2021", "L-2,Ford,2020", "L-2,Weir,2022", "L-3,Hut,2020", "L-4,Pass,2020", "L-5,Lock,2020"];
		expect(namesOf("Logger,Stood at,Since", ...loggers, "L-6,Lake,2020")).toEqual([1, [{ key: "L-1", rows: [0, 1] }, { key: "L-2", rows: [2, 3] }]]);
		expect(namesOf("Logger,Stood at,Since", ...loggers)).toEqual([2, []]);
		// A list that was pasted a second time below, one row of it changed since: every one is there twice.
		const gauges = Array.from({ length: 9 }, (_, at) => `G-${at},Ure,${at}`);
		expect(namesOf("Gauge,River,Zero", ...gauges, ...gauges.slice(1), "G-0,Swale,0")).toEqual([1, gauges.map((_, at) => ({ key: `G-${at}`, rows: at ? [at, at + 8] : [0, 17] }))]);
		// So it is where two columns name a row, and with a real double among the rows from before.
		const read = ["Ford,2026-01-10,1.0,0", "Ford,2026-04-10,1.1,0", "Mill,2026-01-10,1.0,0", "Mill,2026-04-10,1.2,0", "Weir,2026-01-11,1.1,0", "Weir,2026-04-11,1.0,0"];
		expect(namesOf("Gauge,Date,Slope,Offset", ...read, ...read, "Weir,2026-04-11,1.3,0")).toEqual([2, read.map((row, at) => ({ key: row.split(",").slice(0, 2).join(", "), rows: [at, at + 6, ...(at === 5 ? [12] : [])] }))]);
		// Three columns name a row, and the third is a day: a factor holds from then on.
		const factors = ["Ford", "Mill"].flatMap((station) => ["rain", "level"].flatMap((what) => ["01", "02", "03"].map((month) => `${station},${what},2026-${month}-01,1.1`)));
		expect(namesOf("Station,Quantity,From,Factor", ...factors, "Mill,rain,2026-02-01,1.3")).toEqual([3, [{ key: "Mill, rain, 2026-02-01", rows: [7, 12] }]]);
		expect(namesOf("Station,Quantity,From,Factor", ...factors, ...factors)).toEqual([3, factors.map((row, at) => ({ key: row.split(",").slice(0, 3).join(", "), rows: [at, at + 12] }))]);
		// A price is no part of a name, though a fee was the same twice; nor is what is told of the row.
		const fees = ["dip,10,2024", "dip,20,2025", "dip,10,2026", "map,30,2024", "map,40,2025", "map,50,2026"].flatMap((fee) => [`STD,${fee}`, `R01,${fee}`]);
		expect(namesOf("List,Work,Fee,Since", ...fees)).toEqual([0, []]);
		// So it is with a price that has cents, and where one is not known yet.
		expect(namesOf("List,Work,Fee,Since", ...fees.map((fee) => fee.replace(/,(\d0),/, ",$1.50,")), "STD,map,,2027")).toEqual([0, []]);
		const skies = ["dry,1", "wet,2", "dry,3", "wet,4", "dry,5", "wet,6"].flatMap((sky) => [`Ford,rain,${sky}`, `Mill,level,${sky}`]);
		expect(namesOf("Station,Quantity,Sky,Read", ...skies)).toEqual([0, []]);
		expect(namesOf("List,Work,Reason,Since", ...fees.map((fee) => fee.replace(/,(\d0),/, ",for $1,")))).toEqual([0, []]);
	});

	test("a few names over many rows each are what the rows belong to, and no key of theirs", () => {
		const prices = `List,Item,Price\n${["STD", "R01", "R02"].flatMap((list) => Array.from({ length: 40 }, (_, n) => `${list},T-${n % 8},${n}\n`)).join("")}`;
		expect(csvKeyColumns(parseCsv(prices))).toBe(0);
		expect(csvKeyColumns(parseCsv("Section,Setting\nMAIL,SENDER\nTEMP,A\nTEMP,B\nTEMP,C\nTRANSPORT,A\nTRANSPORT,B\n"))).toBe(2);
		// Codes, also where all of them were pasted a second time.
		const codes = Array.from({ length: 30 }, (_, n) => `A-${n},x\n`).join("");
		expect(csvKeyColumns(parseCsv(`Id,Name\n${codes}`))).toBe(1);
		expect(csvKeyColumns(parseCsv(`Id,Name\n${codes}${codes}`))).toBe(1);
		// A list with two sides: what stands on one of them only has nothing on the other, and no key is missing.
		const sides = Array.from({ length: 12 }, (_, at) => (at < 9 ? `A${at},B${at},EXACT` : `,C${at},EXTRA`)).join("\n");
		expect(csvKeyColumns(parseCsv(`Sent,Read,Result\n${sides}\n`))).toBe(0);
		// One row that has lost its key among five is told of, and so are two.
		expect(csvKeyColumns(parseCsv("Id,Name\nA1,a\nA2,b\n,c\n,d\nA5,e\n"))).toBe(1);
		expect(csvKeyColumns(parseCsv("Id,Name\nA-1,x\nA-1,y\nA-2,z\n"))).toBe(1);
		// Three among twenty-four are a slip as well, and a register whose new rows have no ID yet is still one.
		const register = (name: string, without: number) => `${name},What\n${Array.from({ length: 24 }, (_, at) => `${at < without ? "" : `REQ-${at}`},w${at}\n`).join("")}`;
		expect([register("Requirement", 3), register("Requirement", 8), register("Req ID", 8)].map((text) => csvKeyColumns(parseCsv(text)))).toEqual([1, 0, 1]);
		// So is one with a number, and one of four wells is no side of a list.
		for (const name of ["No", "Nr.", "Well number"]) expect([name, ...namesOf(`${name},Name,Depth`, "1,Ford,2", "2,Mill,3", ",Weir,4", ",Lock,5", ",Hut,5", "2,Lake,5")]).toEqual([name, 1, [{ key: "2", rows: [1, 5] }]]);
		expect(namesOf("Well,River,Depth", "W-1,Ure,2", ",Ure,3", "W-2,Swale,4", "W-2,Ure,4")).toEqual([1, [{ key: "W-2", rows: [2, 3] }]]);
	});

	test("a list that says a file is deleted does not miss it", () => {
		const list = parseCsv("File,Change,Note\na.ssl,DELETED,\nb.ssl,CHANGED,deleted\nc.ssl,removed,\nd.ssl\n");
		expect(list.rows.map((cells) => rowSaysGone(list.header, cells))).toEqual([true, false, true, false]);
		expect(readFileSync(join(import.meta.dir, "../src/view/editor/TableView.tsx"), "utf8")).toContain("return { path: resolved, missing: notThere && !gone, gone };");
	});

	test("DEFAULT_CSV_TABLE_CONFIG and CSV_STATUS_PRESETS have no case-colliding keys", () => {
		for (const preset of CSV_STATUS_PRESETS) {
			for (const rule of preset.config.rules) {
				const keys = Object.keys(rule.values);
				const lowerKeys = keys.map((k) => k.trim().toLowerCase());
				expect(new Set(lowerKeys).size).toBe(keys.length);
			}
		}
		const defaultKeys = Object.keys(DEFAULT_CSV_TABLE_CONFIG.rules[0]!.values);
		expect(defaultKeys.filter((k) => k.toLowerCase() === "in progress")).toHaveLength(1);
	});

	test("effectiveCsvTableConfig case-deduplicates rule values so edits to 'In Progress' are never shadowed by 'in progress'", () => {
		const cfg = effectiveCsvTableConfig({
			badgeFormatting: true,
			rules: [
				{
					columns: ["status", "STATUS"],
					values: {
						"in progress": "active",
						"In Progress": "warn",
						verified: "done",
					},
					fallback: "waiting",
				},
			],
		});
		const rule = ruleForColumn(cfg, "status")!;
		expect(rule.columns).toEqual(["status"]);
		expect(Object.keys(rule.values).filter((k) => k.toLowerCase() === "in progress")).toHaveLength(1);
		expect(rule.values["In Progress"]).toBe("warn");
		expect(badgeToneForValue(rule, "In Progress")).toBe("warn");
		expect(badgeToneForValue(rule, "in progress")).toBe("warn");
		expect(knownBadgeValues(rule).find((e) => e.value.toLowerCase() === "in progress")).toEqual({
			value: "In Progress",
			tone: "warn",
		});

		// Even on an un-normalized rule object passed directly, later case-colliding value wins.
		const unnormalized = {
			columns: ["status"],
			values: { "in progress": "active" as const, "In Progress": "error" as const },
			fallback: "waiting" as const,
		};
		expect(badgeToneForValue(unnormalized, "In Progress")).toBe("error");
		expect(knownBadgeValues(unnormalized)).toEqual([{ value: "In Progress", tone: "error" }]);
	});

	test("REGISTRY_STATUS_VALUES recognizes 'changed' (warn) and 'gone' (off) without false-positive unrecognized-badge warnings", () => {
		const defaultRule = ruleForColumn(effectiveCsvTableConfig(), "status")!;
		const registryRule = ruleForColumn(CSV_STATUS_PRESETS.find((p) => p.id === "registry")!.config, "status")!;

		for (const rule of [defaultRule, registryRule]) {
			expect(badgeToneForValue(rule, "changed")).toBe("warn");
			expect(badgeToneForValue(rule, "CHANGED")).toBe("warn");
			expect(badgeToneForValue(rule, "gone")).toBe("off");
			expect(badgeToneForValue(rule, "GONE")).toBe("off");
			expect(isUnrecognizedBadgeValue(rule, "changed")).toBe(false);
			expect(isUnrecognizedBadgeValue(rule, "CHANGED")).toBe(false);
			expect(isUnrecognizedBadgeValue(rule, "gone")).toBe(false);
			expect(isUnrecognizedBadgeValue(rule, "GONE")).toBe(false);
		}
	});
});

describe("Round 5B: tablePower regex+wholeWord and view-state sanitization", () => {
	test("compileCellMatcher regex + wholeWord matches patterns with non-word edges like #\\d+ and :RETURN", () => {
		expect(cellMatchesQuery("Issue #42 fixed", "#\\d+", { regex: true, wholeWord: true })).toBe(true);
		expect(cellMatchesQuery("#42", "#\\d+", { regex: true, wholeWord: true })).toBe(true);
		expect(cellMatchesQuery("Issue #42a fixed", "#\\d+", { regex: true, wholeWord: true })).toBe(false);
		expect(cellMatchesQuery("Issue #42_beta", "#\\d+", { regex: true, wholeWord: true })).toBe(false);

		expect(cellMatchesQuery("  :RETURN;", ":RETURN", { regex: true, wholeWord: true })).toBe(true);
		expect(cellMatchesQuery(":RETURN", ":RETURN", { regex: true, wholeWord: true })).toBe(true);
		expect(cellMatchesQuery(":RETURNVALUE", ":RETURN", { regex: true, wholeWord: true })).toBe(false);
		expect(cellMatchesQuery(":RETURN_1", ":RETURN", { regex: true, wholeWord: true })).toBe(false);

		// Trailing non-word character still enforces leading word boundary
		expect(cellMatchesQuery("say foo! now", "foo!", { regex: true, wholeWord: true })).toBe(true);
		expect(cellMatchesQuery("barfoo! now", "foo!", { regex: true, wholeWord: true })).toBe(false);

		// Capture group numbering stays intact under wholeWord wrapping
		expect(replaceCellMatches("See #42 and #99a", "#(\\d+)", "T-$1", { regex: true, wholeWord: true })).toBe(
			"See T-42 and #99a",
		);

		// Unbalanced regex syntax is still rejected cleanly when wholeWord is true
		expect(compileCellMatcher("a)(?:b", { regex: true, wholeWord: true })?.ok).toBe(false);
		expect(compileCellMatcher("[unclosed(", { regex: true, wholeWord: true })?.ok).toBe(false);
	});

	test("sanitizeTableViewState strips hiddenCols from frozenCols (after clamping hiddenCols)", () => {
		const clean = sanitizeTableViewState(
			{
				frozenCols: [0, 1, 2],
				hiddenCols: [1, 2],
			},
			4,
		);
		expect(clean?.hiddenCols).toEqual([1, 2]);
		expect(clean?.frozenCols).toEqual([0]);

		// Without colCount, overlap is still stripped
		const unbounded = sanitizeTableViewState({
			frozenCols: [2, 0],
			hiddenCols: [0],
		});
		expect(unbounded?.hiddenCols).toEqual([0]);
		expect(unbounded?.frozenCols).toEqual([2]);

		// When hiddenCols tries to hide every column, clamping keeps the last column visible,
		// so if that column was frozen it remains frozen.
		const clamped = sanitizeTableViewState(
			{
				frozenCols: [0, 1],
				hiddenCols: [0, 1],
			},
			2,
		);
		expect(clamped?.hiddenCols).toEqual([0]);
		expect(clamped?.frozenCols).toEqual([1]);

		// Round-trip through persisted store never retains frozen/hidden overlap
		let store = parseTableViewStateStore(null);
		store = upsertTableViewState(store, "docs/reg.csv", { frozenCols: [0, 1], hiddenCols: [1] }, 1000);
		const reloaded = parseTableViewStateStore(serializeTableViewStateStore(store));
		expect(getTableViewState(reloaded, "docs/reg.csv", 3)).toEqual({
			colWidths: {},
			frozenCols: [0],
			colOrder: [],
			hiddenCols: [1],
			order: [],
			groupByCol: null,
		});
	});
});
