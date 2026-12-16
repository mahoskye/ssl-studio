// What starlims-lsp 0.35.0 answers that the IDE rests on, asked of the pinned server for real: which fixes "Fix All"
// makes (ADR 0059, Amendments), the renames it refuses and why, and the names inside a code block. The IDE applies
// what the server answers and guards none of it, so these tests are what says a later pin still does the same.
import { afterAll, describe, expect, test } from "bun:test";
import { LSP_PIN } from "../src/bun/tools";
import { applyTextEdits } from "../src/view/lsp/edits";
import { formatter, pinnedServer } from "./pinnedFormatter";

const server = pinnedServer();
const lsp = server ? formatter(server, { diagnostics: { infoDiagnostics: true } }) : null;
afterAll(() => lsp?.stop());

type Edit = { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string };
type Action = { title: string; kind: string; isPreferred?: boolean; diagnostics?: { code: string }[]; edit: { changes: Record<string, Edit[]> } };

const START = { line: 0, character: 0 };
const endOf = (text: string) => ({ line: text.split("\n").length - 1, character: 0 });
/** The place `into` characters into the first `word` of the given line. Every text here is ASCII. */
const at = (text: string, line: number, word: string, into = 0) => ({ line, character: text.split("\n")[line]!.indexOf(word) + into });
const editsOf = (answer: { changes: Record<string, Edit[]> }) => Object.values(answer.changes).flat();

async function actions(text: string, only?: string[]): Promise<Action[]> {
	return (await lsp!.at("textDocument/codeAction", text, START, { range: { start: START, end: endOf(text) }, context: { diagnostics: [], ...(only && { only }) } })) ?? [];
}

/** The codes "Fix All" says it repairs in a text, and the text it leaves. */
async function fixAll(text: string): Promise<{ codes: string[]; text: string }> {
	const [action] = await actions(text, ["source.fixAll"]);
	if (!action) return { codes: [], text };
	return { codes: (action.diagnostics ?? []).map((d) => d.code), text: applyTextEdits(text, editsOf(action.edit)) };
}

const CLASS = [
	":CLASS Counter;",
	":DECLARE nCount;",
	"",
	":PROCEDURE Bump;",
	":PARAMETERS nBy;",
	"nCount := nBy;",
	":RETURN nCount + nBy;",
	":ENDPROC;",
	"",
	":PROCEDURE Show;",
	":RETURN nCount;",
	":ENDPROC;",
	"",
].join("\n");

const CASES = [
	":DECLARE nKind, sText;",
	"nKind := 1;",
	":BEGINCASE;",
	":CASE nKind == 1;",
	'	sText := "one";',
	":OTHERWISE;",
	'	sText := "other";',
	"	:EXITCASE;",
	":ENDCASE;",
	"",
].join("\n");

describe("Fix All keeps what a script does", () => {
	/** One text for each of the twelve, and what "Fix All" writes there. */
	const FIXED: [code: string, text: string, gives: string][] = [
		["keyword_uppercase", ":DECLARE bOk;\nbOk := .T.;\n:if bOk;\n:ENDIF;\n", ":IF bOk;"],
		["bare_logical_operator", ":DECLARE bA, bB;\nbA := .T.;\nbB := bA AND bA;\n", "bA .AND. bA"],
		["endfor_invalid", ":DECLARE nI;\n:FOR nI := 1 :TO 3;\n:ENDFOR;\n", ":NEXT;"],
		["dot_property_access", ":DECLARE oMail, sText;\noMail := Email{};\nsText := oMail.Subject;\n", "oMail:Subject"],
		["not_preferred_operator", ":DECLARE nA, bOk;\nnA := 1;\nbOk := nA <> 2;\n", "nA != 2"],
		["c_style_comment_closer", "/* a note */;\n:DECLARE nA;\nnA := 1;\n", "/* a note;"],
		["spaced_skip_commas", ":DECLARE aList;\naList := {1, , 3};\n", "{1,, 3}"],
		["trailing_skip_commas", ":DECLARE sOut;\nsOut := LimsString(1, , );\n", "LimsString(1);"],
		["class_instantiation_curly", ":DECLARE oMail;\noMail := Email();\n", "Email{}"],
		["createudobject_builtin_misuse", ':DECLARE oMail;\noMail := CreateUdObject("Email");\n', "oMail := Email{};"],
		["direct_procedure_call", ":PROCEDURE Run;\nHelper(1);\n:ENDPROC;\n\n:PROCEDURE Helper;\n:PARAMETERS nBy;\n:RETURN nBy;\n:ENDPROC;\n", 'DoProc("Helper", {1});'],
		["doproc_in_class", ':CLASS Counter;\n\n:PROCEDURE Bump;\n:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE Twice;\n:RETURN DoProc("Bump");\n:ENDPROC;\n', "Me:Bump()"],
	];

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: it makes twelve fixes`, async () => {
		expect(FIXED.length).toBe(12);
		for (const [code, text, gives] of FIXED) {
			const fixed = await fixAll(text);
			expect([code, fixed.codes.includes(code)]).toEqual([code, true]);
			expect(fixed.text).toContain(gives);
		}
	});

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: a missing :EXITCASE; and an unqualified class field are offered one at a time, and not by it`, async () => {
		for (const [text, codes] of [[CASES, ["prefer_exitcase"]], [CLASS, ["unqualified_field_assignment", "unqualified_field_read"]]] as const) {
			expect(await fixAll(text)).toEqual({ codes: [], text });
			const offered = (await actions(text, ["quickfix"])).filter((action) => !/^Suppress /.test(action.title));
			expect([...new Set(offered.flatMap((action) => (action.diagnostics ?? []).map((d) => d.code)))].sort()).toEqual([...codes]);
			// Monaco's "Auto Fix" and the light bulb's first choice go by `isPreferred`.
			expect(offered.filter((action) => action.isPreferred)).toEqual([]);
		}
	});

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: the class-field fix takes every use in the method with it`, async () => {
		const fix = (await actions(CLASS, ["quickfix"])).find((action) => action.diagnostics?.[0]?.code === "unqualified_field_assignment" && !/^Suppress /.test(action.title))!;
		const fixed = applyTextEdits(CLASS, editsOf(fix.edit));
		expect(fixed).toContain("Me:nCount := nBy;\n:RETURN Me:nCount + nBy;");
	});
});

const BLOCK = [
	":PROCEDURE Work;",
	":PARAMETERS nRate;",
	":DECLARE nTotal, nCount, fnScale, aRows;",
	"nTotal := 1;",
	"nCount := nTotal;",
	"fnScale := {|x| x * nRate + nTotal};",
	'aRows := SQLExecute("select a from t where b = ?nCount?", "DB");',
	":LABEL Done;",
	":REGION Query;",
	"nTotal",
	":ENDREGION;",
	":RETURN nTotal;",
	":ENDPROC;",
	"",
	":PROCEDURE Other;",
	":RETURN 1;",
	":ENDPROC;",
	"",
].join("\n");

describe("A rename is refused where it would change what the code means", () => {
	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: a name already in use is refused with an error that names it`, async () => {
		for (const [place, taken] of [
			[at(BLOCK, 4, "nTotal"), "nCount"],
			[at(BLOCK, 0, "Work"), "Other"],
			// The block's own parameter would take the variable's place inside it.
			[at(BLOCK, 5, "nTotal"), "x"],
		] as const) {
			// `renameFailure` (session.ts) looks for how this opens; the rest is said to the user as it stands.
			await expect(lsp!.rename(BLOCK, place, taken)).rejects.toThrow(`cannot rename: '${taken}' is already used where this symbol is`);
		}
		// Its own name in other letters is no conflict.
		expect(editsOf(await lsp!.rename(BLOCK, at(BLOCK, 4, "nTotal"), "NTOTAL")).length).toBe(5);
	});

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: a label, a region, a class and a module path are no names to rename, and no reason comes`, async () => {
		const child = ":CLASS Child;\n:INHERIT Category.Parent;\n";
		for (const [text, place] of [
			[BLOCK, at(BLOCK, 7, "Done")],
			[BLOCK, at(BLOCK, 8, "Query")],
			[child, at(child, 0, "Child")],
			[child, at(child, 1, "Parent")],
		] as const) {
			expect(await lsp!.at("textDocument/prepareRename", text, place)).toBeNull();
			expect(await lsp!.rename(text, place, "NewName")).toBeNull();
		}
	});
});

describe("Names inside a code block", () => {
	const places = (answer: { range: Edit["range"] }[]) => answer.map(({ range }) => [range.start.line, range.start.character]);

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: rename, highlight and go to definition work from inside one`, async () => {
		const inside = at(BLOCK, 5, "nTotal");
		const uses = [[2, 9], [3, 0], [4, 10], [5, 28], [11, 8]];
		expect(places(editsOf(await lsp!.rename(BLOCK, inside, "nSum")))).toEqual(uses);
		expect(places(await lsp!.at("textDocument/documentHighlight", BLOCK, inside))).toEqual(uses);
		const defined = await lsp!.at("textDocument/definition", BLOCK, inside);
		expect((Array.isArray(defined) ? defined[0] : defined).range.start).toEqual({ line: 2, character: 9 });
		// The block's own parameter, in the block alone.
		expect(places(editsOf(await lsp!.rename(BLOCK, at(BLOCK, 5, "x *"), "nEach")))).toEqual([[5, 13], [5, 16]]);
	});

	test.skipIf(!lsp)(`starlims-lsp ${LSP_PIN}: a ?name? placeholder is renamed with its variable`, async () => {
		const renamed = applyTextEdits(BLOCK, editsOf(await lsp!.rename(BLOCK, at(BLOCK, 4, "nCount"), "nSeen")));
		expect(renamed).toContain("where b = ?nSeen?");
		expect(renamed).not.toContain("nCount");
	});
});
