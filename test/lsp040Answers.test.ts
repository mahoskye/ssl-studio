// What starlims-lsp 0.40.0 and 0.40.1 answer that SSL Studio asked for (L28 to L35 in docs/LSP-REQUESTS.md), asked of
// the pinned server directly, with the settings as the style profile sends them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { LSP_PIN } from "../src/bun/tools";
import { HOUSE_STYLE, setPath, wholeStyle } from "../src/shared/styleProfile";
import { formatter, pinnedServer } from "./pinnedFormatter";

const files: Record<string, string> = {
	"Wells/Level.ssl": ":PROCEDURE Depth;\n:PARAMETERS sWell, dDay;\n:RETURN 1;\n:ENDPROC;\n",
	"Wells/Season.ssl": ":PROCEDURE DryDays;\n:RETURN 1;\n:ENDPROC;\n",
	"Rain/Gauge.ssl": ":CLASS Gauge;\n:PROCEDURE Read;\n:RETURN 1;\n:ENDPROC;\n",
	"Snow/Gauge.ssl": ":CLASS Gauge;\n:PROCEDURE Read;\n:RETURN 2;\n:ENDPROC;\n",
	"Wells/Report.ssl": [
		":PROCEDURE SumUp;",
		":DECLARE oGauge, sTitle;",
		'oGauge := CreateUdObject("Snow.Gauge");',
		"nSum := oGauge:Read();",
		'nSum := nSum + ExecFunction("Wells.Level.Depth", {"W-01", Today()});',
		'nSum := nSum + ExecFunction("Wells.DayCount.DryDays");',
		"UsrMes(sTitle);",
		":RETURN nSum;",
		":ENDPROC;",
		"",
	].join("\n"),
};
const small = Array.from({ length: 13 }, (_, i) => `:PROCEDURE Case${i + 1};\n:RETURN ${i};\n:ENDPROC;\n`).join("\n");

describe(`starlims-lsp ${LSP_PIN} answers what SSL Studio asked for`, () => {
	const root = mkdtempSync(join(tmpdir(), "ssl-lsp040-"));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	const uriOf = (name: string) => pathToFileURL(join(root, name)).href;
	const report = uriOf("Wells/Report.ssl");
	const house = wholeStyle(HOUSE_STYLE);
	const lsp = formatter(pinnedServer()!, house, pathToFileURL(root).href);
	const strict = formatter(pinnedServer()!, setPath(setPath(house, "diagnostics.undeclaredAssignments", true), "diagnostics.neverSetVariables", true), pathToFileURL(root).href);
	const ready = async (of: typeof lsp) => {
		for (let i = 0; (await of.ask("ssl/callGraph", {})).indexing; i++) i < 500 ? await Bun.sleep(20) : expect("the server still reads its folder").toBe("");
	};
	beforeAll(async () => {
		await Promise.all([ready(lsp), ready(strict)]);
		await lsp.open(report, files["Wells/Report.ssl"]!);
	});
	afterAll(() => (lsp.stop(), strict.stop(), rmSync(root, { recursive: true, force: true })));
	const found = async (of: typeof lsp, name: string, text: string) => {
		const uri = uriOf(name);
		const said = new Promise<string[]>((done) => of.hear((method, params) => method === "textDocument/publishDiagnostics" && params.uri === uri && done(params.diagnostics.map((d: any) => `${d.range.start.line + 1} ${d.code}`))));
		await of.open(uri, text);
		return said;
	};

	test("L28 and L30: a name that only an assignment makes, and one that nothing sets, are found where the profile asks for it", async () => {
		const wanted = ["2 variable_never_set", "4 undeclared_assignment"];
		const text = files["Wells/Report.ssl"]!;
		const of = (codes: string[]) => codes.filter((c) => /never_set|undeclared_assignment/.test(c)).sort();
		expect(of(await found(strict, "Wells/Strict.ssl", text))).toEqual(wanted);
		expect(of(await found(lsp, "Wells/Plain.ssl", text))).toEqual([]);
	});
	test("L29 and L33: a call goes to what it names, and to nothing where that is not there", async () => {
		const graph = await lsp.ask("ssl/callGraph", { textDocument: { uri: report } });
		// By what stands after the folder: on Windows the server writes the drive as "c%3A", and the test has "C:".
		const after = (uri: string) => uri.slice(uri.indexOf(basename(root)) + basename(root).length);
		const edges = graph.edges.filter((e: any) => after(e.location.uri) === "/Wells/Report.ssl").map((e: any) => [e.target, e.resolved, e.resolved ? after(e.to) : ""]).sort();
		expect(edges).toEqual([
			["Snow.Gauge", true, "/Snow/Gauge.ssl"],
			["Wells.DayCount.DryDays", false, ""],
			["Wells.Level.Depth", true, "/Wells/Level.ssl#depth"],
			["oGauge:Read", true, "/Snow/Gauge.ssl#read"],
		]);
	});
	test("L31: a string says which argument of which call it is", async () => {
		const line = files["Wells/Report.ssl"]!.split("\n")[4]!;
		const { tokens } = await lsp.ask("ssl/lexicalTokens", { textDocument: { uri: report } });
		const well = tokens.find((t: any) => t.kind === "string" && t.range.start.line === 4 && t.range.start.character === line.indexOf('"W-01"'));
		expect(well.context).toEqual({ in: "argument", call: { name: "ExecFunction", argument: 2 }, array: true });
	});
	test("L32: SQL under a banner closed with ; is SQL, and the banner is the finding", async () => {
		expect(await found(lsp, "Wells/Days.ds", "/* Readings;\nSELECT R.WELL, R.DEPTH\nFROM READINGS R\n")).toEqual(["1 datasource_sql_unclosed_comment"]);
		expect(await found(lsp, "Wells/Closed.ds", "/* Readings */\nSELECT R.WELL, R.DEPTH\nFROM READINGS R\n")).toEqual([]);
	});
	test("L34: the hints are the called procedure's own names, without the dispatcher's two", async () => {
		const range = { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } };
		const hints = async () => (await lsp.ask("textDocument/inlayHint", { textDocument: { uri: report }, range })).map((h: any) => `${h.position.line + 1} ${h.label}`);
		expect(await hints()).toEqual(["5 sWell:", "5 dDay:", "7 vCaption:"]);
	});
	test("L35: a script of tests may have as many procedures as it has cases", async () => {
		const review = (codes: string[]) => codes.filter((c) => c.endsWith("script_size_review"));
		expect(review(await found(lsp, "Wells/LevelTests.ssl", small))).toEqual([]);
		expect(review(await found(lsp, "Wells/LevelCases.ssl", small))).toEqual(["1 script_size_review"]);
	});
});
