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
	csvKeyIsPair,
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
		expect(csvKeyIsPair(parseCsv(settings))).toBe(true);
		expect(csvDuplicateKeys(parseCsv(`${settings}TRANSPORT,b\n`), 0, 1)).toEqual([{ key: "TRANSPORT, B", rows: [5, 6] }]);
		expect(csvKeyIsPair(parseCsv(`${settings}TRANSPORT,b\n`))).toBe(true);
		expect(csvKeyIsPair(parseCsv("Id,Name\nA-1,x\nA-1,y\nA-2,z\n"))).toBe(false);
		expect(csvKeyIsPair(parseCsv("Id,Name\nA-1,x\nA-2,z\nA-1,y\nA-2,w\n"))).toBe(false);
		// Two rows copied below, their code forgotten, among many that have one of their own.
		expect(csvKeyIsPair(parseCsv(`Id,Name\n${Array.from({ length: 40 }, (_, n) => `A-${n},x\n`).join("")}B-1,x\nB-1,y\nB-2,z\nB-2,w\n`))).toBe(false);
		expect(csvKeyIsPair(parseCsv("Id,Name\nA-1,x\nA-1,x\nA-2,z\nA-2,z\n"))).toBe(false);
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
		expect(said("ID,Name,After,Status\nW-1,a,,Open\nW-1,a,W-7,Open\nW-2,b,,Open\nW-2,b,W-9,Open\n")).toEqual(["W-1", "W-2"]);
		// One word or a number is no better, and with what beside it a row has none.
		for (const [name, one, other] of [["State", "corrected", "estimated"], ["ReplacedBy", "W-7", "W-9"]])
			expect([name, said(`Section,Name,${name},SetTo\nDIP,JUMP,,1\nDIP,JUMP,${one},2\nDIP,WARN,,1\nDIP,LOW,,1\nDIP,HIGH,,1\nGAP,DAYS,,1\nGAP,HOURS,,1\nGAP,HOURS,${other},2\nGAP,LEAST,,1\n`)]).toEqual([name, ["DIP, JUMP", "GAP, HOURS"]]);
		// Beside a column that names a row by itself, or names that mostly come once, an area is one more fact about the row.
		expect(said("ID,Name,Area,Status\nW-1,a,,Open\nW-1,a,OST,Open\nW-2,b,,Open\nW-2,b,VAN,Open\n")).toEqual(["W-1", "W-2"]);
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
