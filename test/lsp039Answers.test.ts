// What starlims-lsp 0.37.0 to 0.39.0 answer that SSL Studio asked for (L17 to L25 and L27 in docs/LSP-REQUESTS.md),
// asked of the pinned server directly. The IDE has nothing in their place: what fails here, no view makes up for.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LSP_PIN } from "../src/bun/tools";
import { applyTextEdits } from "../src/view/lsp/edits";
import { formatter, pinnedServer } from "./pinnedFormatter";

const server = pinnedServer()!;
/** Until the server has read its folder: before that it calls no script unknown. */
const read = async (of: ReturnType<typeof formatter>) => {
	for (let i = 0; (await of.ask("ssl/callGraph", {})).indexing; i++) i < 500 ? await Bun.sleep(20) : expect("the server still reads its folder").toBe("");
};

describe(`starlims-lsp ${LSP_PIN} answers what SSL Studio asked for`, () => {
	const lsp = formatter(server, { diagnostics: { undeclaredVariables: true, sqlParams: true, unknownScripts: true } });
	const plain = formatter(server);
	beforeAll(async () => void (await Promise.all([read(lsp), read(plain)])));
	afterAll(() => (lsp.stop(), plain.stop()));

	let count = 0;
	/** The codes found in a text, and the text as Fix All leaves it. */
	const checked = async (text: string, { of = lsp, ending = ".ssl" } = {}) => {
		const uri = `file:///ws/Asked/Text${++count}${ending}`;
		const found = new Promise<string[]>((done) => of.hear((method, params) => method === "textDocument/publishDiagnostics" && params.uri === uri && done(params.diagnostics.map((d: any) => d.code))));
		await of.open(uri, text);
		const range = { start: { line: 0, character: 0 }, end: { line: text.split("\n").length - 1, character: 0 } };
		const actions = (kind: string) => of.ask("textDocument/codeAction", { textDocument: { uri }, range, context: { diagnostics: [], only: [kind] } });
		const all = (await actions("source.fixAll"))?.[0]?.edit?.changes?.[uri];
		return { codes: [...new Set(await found)], fixed: all ? applyTextEdits(text, all) : text, titles: ((await actions("quickfix")) ?? []).map((a: any) => a.title) as string[] };
	};
	const run = (lines: string) => `:PROCEDURE Run;\n:PARAMETERS sId, aRows;\n:DECLARE i;\n${lines}\n:RETURN i;\n:ENDPROC;\n`;

	test("L17 and L18: a call through :INCLUDE leads to its procedure, and a rename takes Me: and Base: with it", async () => {
		const files = {
			"Rules/Lib.ssl": ":PROCEDURE MaxDays;\n:RETURN 1;\n:ENDPROC;\n",
			"Rules/Use.ssl": ':INCLUDE Rules.Lib;\n:PROCEDURE Use;\n:RETURN DoProc("MaxDays");\n:ENDPROC;\n',
			"Rules/Shape.ssl": ":CLASS Shape;\n:PROCEDURE Area;\n:RETURN 2;\n:ENDPROC;\n:PROCEDURE Twice;\n:RETURN Me:Area() * 2;\n:ENDPROC;\n",
			"Rules/Square.ssl": ":CLASS Square;\n:INHERIT Rules.Shape;\n:PROCEDURE Half;\n:RETURN Base:Area() / 2;\n:ENDPROC;\n",
		};
		// On disk: the server finds a script that is included, or a class, in the folder it was given.
		const root = mkdtempSync(join(tmpdir(), "ssl-lsp039-"));
		const own = formatter(server, {}, pathToFileURL(root).href);
		try {
			mkdirSync(join(root, "Rules"));
			for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
			await read(own);
			const [lib, use, shape, square] = Object.keys(files).map((name) => pathToFileURL(join(root, name)).href) as [string, string, string, string];
			for (const [i, uri] of [lib, use, shape, square].entries()) await own.open(uri, Object.values(files)[i]!);
			const call = { textDocument: { uri: use }, position: { line: 2, character: 17 } };
			expect(await own.ask("textDocument/definition", call)).toMatchObject({ uri: lib, range: { start: { line: 0, character: 11 } } });
			const named = { textDocument: { uri: lib }, position: { line: 0, character: 12 } };
			expect((await own.ask("textDocument/references", { ...named, context: { includeDeclaration: false } })).map((r: any) => r.uri)).toEqual([use]);
			const edges = (await own.ask("ssl/callGraph", {})).edges.filter((e: any) => /MaxDays/i.test(e.target));
			expect(edges.map((e: any) => e.resolved)).toEqual([true]);
			const { changes } = await own.ask("textDocument/rename", { textDocument: { uri: shape }, position: { line: 1, character: 12 }, newName: "Size" });
			expect(Object.fromEntries(Object.entries(changes).map(([uri, edits]: any) => [uri, edits.map((e: any) => e.range.start.line)]))).toEqual({ [shape]: [1, 5], [square]: [3] });
		} finally {
			own.stop();
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("L20: an array of values in the place of another argument is an error", async () => {
		expect((await checked(run('RunSQL("DELETE FROM T WHERE ID = ?", {sId});'), { of: plain })).codes).toEqual(["sql_values_misplaced"]);
		expect((await checked(run('RunSQL("DELETE FROM T WHERE ID = ?",, {sId});'), { of: plain })).codes).toEqual([]);
	});

	test("L21: a keyword without its colon is an error, and Fix All writes the colon", async () => {
		const loop = (last: string) => run(`:FOR i := 1 :TO ALen(aRows);\n${last}\n:NEXT;`);
		expect(await checked(loop("EXITFOR;"), { of: plain })).toMatchObject({ codes: ["bare_keyword_statement"], fixed: loop(":EXITFOR;") });
	});

	test("L22 and L23: the checks that a setting turns on, and that are off without it", async () => {
		const text = run('i := nNowhere;\ni := ExecFunction("Nope.Helpers.Total");\ni := SQLExecute("SELECT A FROM T WHERE ID = ?sIdd?");');
		expect((await checked(text)).codes.sort()).toEqual(["invalid_sql_param", "undeclared_variable", "unknown_script"]);
		expect((await checked(text, { of: plain })).codes).toEqual([]);
	});

	test("L24: :AND. is one finding with a fix, and a comment that swallows code can be ended by hand only", async () => {
		expect(await checked(run("i := sId :AND. aRows;"))).toMatchObject({ codes: ["bare_logical_operator"], fixed: run("i := sId .AND. aRows;") });
		const swallows = run("/* the count */\ni := 1;");
		const { codes, fixed, titles } = await checked(swallows);
		expect(codes).toContain("comment_swallows_code");
		expect(fixed).toBe(swallows);
		expect(titles.some((title) => !title.startsWith("Suppress"))).toBe(true);
	});

	test("L25: a :name in the SQL of a data source is an error, and Fix All writes @name", async () => {
		const sql = (name: string) => `:PARAMETERS sSection := "";\nSELECT A FROM T WHERE SECTION_CODE = ${name}\n`;
		expect(await checked(sql(":sSection"), { ending: ".ds" })).toMatchObject({ codes: ["datasource_sql_colon_placeholder"], fixed: sql("@sSection") });
	});

	test("L27: of a comment with both endings the second is taken away, and a format leaves it where it is", async () => {
		const both = run("/* Get the rows; */\ni := 1;");
		const { codes, fixed } = await checked(both);
		expect(codes).toEqual(["comment_text_after_terminator"]);
		expect(fixed.split("\n").map((line) => line.trimEnd())).toEqual(run("/* Get the rows;\ni := 1;").split("\n"));
		expect(await lsp.format(both)).toContain("/* Get the rows; */\n");
	});
});
