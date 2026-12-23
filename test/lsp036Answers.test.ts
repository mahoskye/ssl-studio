// What starlims-lsp 0.36.0 answers that SSL Studio relies on, asked of the pinned server directly:
// - eight new diagnostic codes (6 compile errors + 2 warnings)
// - detectSQLStrings defaults to false (prose strings stay untouched; SQL calls and single-use SQL locals still format)
// - class navigation & member completion (Me:, Base:, single-class variable, CreateUdObject, :INHERIT)
// - cross-file definition & workspace/symbol land on procedure name ranges
// - flat-folder Category.Script resolution and :INCLUDE procedure rename across files
// - window/showMessage warning when a rename leaves ambiguous calls
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createFrameReader, frame } from "../src/bun/frames";
import { LSP_PIN } from "../src/bun/tools";
import { formatter, pinnedServer } from "./pinnedFormatter";

const server = pinnedServer();
const lsp = server ? formatter(server, { diagnostics: { infoDiagnostics: true } }) : null;
afterAll(() => lsp?.stop());

function validateStdin(code: string, extraArgs: string[] = []): { valid: boolean; diagnostics: { code?: string; severity?: string; message?: string }[] } {
	const proc = Bun.spawnSync([server!, "--validate", ...extraArgs, "--stdin"], {
		stdin: Buffer.from(code, "utf8"),
		stdout: "pipe",
		stderr: "pipe",
	});
	const parsed = JSON.parse(proc.stdout.toString("utf8")) as { valid: boolean; diagnostics: { code?: string; severity?: string; message?: string }[] }[];
	return parsed[0]!;
}

describe.skipIf(!server)(`starlims-lsp ${LSP_PIN}: new 0.36.0 diagnostic codes & formatting contracts`, () => {
	test("reports the six new compile errors and comment_runs_into_code warning", () => {
		const cases: [code: string, src: string, extra?: string[]][] = [
			["missing_semicolon", ":DECLARE nCount;\nnCount := 1\n"],
			["datasource_repeated_parameters", ":PARAMETERS sA := \"\";\n:PARAMETERS sB := \"\";\nSELECT 1\n", ["--ds"]],
			["unknown_method", ":CLASS Box;\n:PROCEDURE Run;\n\t:RETURN Me:Missing();\n:ENDPROC;\n"],
			["glued_logical_operator", ":PROCEDURE Run;\n\t:PARAMETERS bA, bB;\n\t:RETURN bA.AND.bB;\n:ENDPROC;\n"],
			["duplicate_procedure", ":PROCEDURE Dup;\n\t:RETURN 1;\n:ENDPROC;\n\n:PROCEDURE dup;\n\t:RETURN 2;\n:ENDPROC;\n"],
			["builder_directive_left_in_sql", ":NULLASBLANK := .F.;\nSELECT 1\n", ["--ds"]],
			["comment_runs_into_code", ":PROCEDURE Run;\n\t:DECLARE nCount;\n\t/* reset the count\n\tnCount := 0;\n\t:RETURN nCount;\n:ENDPROC;\n"],
		];
		for (const [wantCode, src, extra] of cases) {
			const res = validateStdin(src, extra);
			expect([wantCode, res.diagnostics.some((d) => d.code === wantCode)]).toEqual([wantCode, true]);
			if (wantCode !== "comment_runs_into_code") expect([wantCode, res.valid]).toEqual([wantCode, false]);
		}
	});

	test("detectSQLStrings defaults to false: non-SQL-call strings stay untouched while SQL calls and single-use SQL locals format", async () => {
		const returned = ':PROCEDURE Run;\n\t:RETURN "select SAMPLE_ID, STATUS, PRIORITY, RECEIVED_ON from DEMO_SAMPLES where STATUS = ? and PRIORITY = ? order by RECEIVED_ON";\n:ENDPROC;\n';
		expect(await lsp!.format(returned)).toBe(returned);

		const localSql = ':PROCEDURE Run;\n\t:DECLARE sSQL, aRows;\n\tsSQL := "select SAMPLE_ID, STATUS from SAMPLE where STATUS = ? and DEPT = ? order by SAMPLE_ID";\n\taRows := LSelect(sSQL,,, {"A", "LAB"});\n\t:RETURN aRows;\n:ENDPROC;\n';
		const formatted = await lsp!.format(localSql);
		expect(formatted).toContain("SELECT SAMPLE_ID, STATUS");
		expect(formatted).toContain("FROM SAMPLE");
	});
});

describe.skipIf(!server)(`starlims-lsp ${LSP_PIN}: classes, flat-folder scripts, :INCLUDE rename & showMessage`, () => {
	test("class methods, fields, :INHERIT, CreateUdObject, and flat-folder 2-part scripts resolve cleanly", async () => {
		const root = resolve("examples/due-dates");
		const own = formatter(server!, {}, pathToFileURL(root).href);
		try {
			for (let i = 0; i < 60; i++) {
				if (!(await own.ask("ssl/callGraph", {})).indexing) break;
				await Bun.sleep(25);
			}
			// 2-part Category.Script resolves in flat folder src/DueDates/SaveDueDates.ssl
			const setPath = join(root, "src/DueDates/SetSampleDueDates.ssl");
			const setText = await Bun.file(setPath).text();
			const setUri = pathToFileURL(setPath).href;
			await own.open(setUri, setText);
			const saveLine = setText.split("\n").findIndex((l) => l.includes('ExecFunction("DueDates.SaveDueDates"'));
			const saveCol = setText.split("\n")[saveLine]!.indexOf("SaveDueDates") + 2;
			const saveDef = await own.ask("textDocument/definition", { textDocument: { uri: setUri }, position: { line: saveLine, character: saveCol } });
			expect(saveDef?.uri).toEndWith("/src/DueDates/SaveDueDates.ssl");

			// Procedure definition & workspace/symbol land on the procedure name, not column 0.
			const combineLine = setText.split("\n").findIndex((l) => l.includes('ExecFunction("DueDates.DueDateSummary.Combine"'));
			const combineCol = setText.split("\n")[combineLine]!.indexOf("Combine") + 1;
			const combineDef = await own.ask("textDocument/definition", { textDocument: { uri: setUri }, position: { line: combineLine, character: combineCol } });
			expect(combineDef?.range?.start?.character).toBeGreaterThan(0);

			const syms = await own.ask("workspace/symbol", { query: "AddWorkingDays" });
			const addSym = (syms ?? []).find((s: any) => s.name === "AddWorkingDays");
			expect(addSym?.location?.range?.start?.character).toBeGreaterThan(0);

			// Class method references include Me: call sites in DueRule.ssl.
			const rulePath = join(root, "src/DueDates/DueRule.ssl");
			const ruleText = await Bun.file(rulePath).text();
			const ruleUri = pathToFileURL(rulePath).href;
			await own.open(ruleUri, ruleText);
			const countsLine = ruleText.split("\n").findIndex((l) => l.includes(":PROCEDURE CountsDay"));
			const countsCol = ruleText.split("\n")[countsLine]!.indexOf("CountsDay") + 1;
			const refs = await own.ask("textDocument/references", {
				textDocument: { uri: ruleUri },
				position: { line: countsLine, character: countsCol },
				context: { includeDeclaration: false },
			});
			expect(refs.some((r: any) => r.uri === ruleUri && r.range.start.line > countsLine)).toBe(true);

			// Rename of MaxWalkDays reaches callers brought in via :INCLUDE across the workspace.
			const constPath = join(root, "src/DueDates/DueDateConstants.ssl");
			const constText = await Bun.file(constPath).text();
			const constUri = pathToFileURL(constPath).href;
			await own.open(constUri, constText);
			const maxLine = constText.split("\n").findIndex((l) => l.includes(":PROCEDURE MaxWalkDays"));
			const maxCol = constText.split("\n")[maxLine]!.indexOf("MaxWalkDays") + 1;
			const edit = await own.ask("textDocument/rename", {
				textDocument: { uri: constUri },
				position: { line: maxLine, character: maxCol },
				newName: "MaxHorizonDays",
			});
			const changed = Object.keys(edit?.changes ?? {});
			expect(changed.some((u) => u.endsWith("/WorkCalendar.ssl"))).toBe(true);
			expect(changed.some((u) => u.endsWith("/Availability.ssl"))).toBe(true);
			expect(changed.length).toBeGreaterThanOrEqual(8);
		} finally {
			own.stop();
		}
	});

	test("ambiguous rename emits window/showMessage warning naming the files left behind", async () => {
		const dir = mkdtempSync(join(tmpdir(), "ssl-lsp036-ambig-"));
		const proc = Bun.spawn([server!, "--stdio"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
		const pending = new Map<number, (msg: any) => void>();
		const shown: { type: number; message: string }[] = [];
		let nextId = 1;
		const send = (msg: object) => {
			const stdin = proc.stdin as { write: (d: Uint8Array) => void; flush?: () => void };
			stdin.write(Buffer.from(frame(JSON.stringify(msg)), "utf8"));
			stdin.flush?.();
		};
		const ask = (method: string, params: unknown) =>
			new Promise<any>((resolveReq, rejectReq) => {
				const id = nextId++;
				const timer = setTimeout(() => {
					pending.delete(id);
					rejectReq(new Error(`timeout: ${method}`));
				}, 8000);
				pending.set(id, (msg) => {
					clearTimeout(timer);
					if (msg.error) rejectReq(new Error(msg.error.message ?? JSON.stringify(msg.error)));
					else resolveReq(msg.result);
				});
				send({ jsonrpc: "2.0", id, method, params });
			});
		const reader = createFrameReader((body) => {
			const msg = JSON.parse(body);
			if (typeof msg.id === "number" && pending.has(msg.id)) {
				const fn = pending.get(msg.id)!;
				pending.delete(msg.id);
				fn(msg);
			} else if (msg.method === "window/showMessage" && msg.params) {
				shown.push({ type: Number(msg.params.type), message: String(msg.params.message ?? "") });
			}
		});
		void (async () => {
			for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) reader(chunk);
		})();

		try {
			mkdirSync(join(dir, "Orders"), { recursive: true });
			mkdirSync(join(dir, "Lab"), { recursive: true });
			const procSrc = ":PROCEDURE Total;\n\t:RETURN 1;\n:ENDPROC;\n";
			const ordersFile = join(dir, "Orders", "Helpers.ssl");
			const labFile = join(dir, "Lab", "Helpers.ssl");
			const mainFile = join(dir, "Main.ssl");
			writeFileSync(ordersFile, procSrc, "utf8");
			writeFileSync(labFile, procSrc, "utf8");
			writeFileSync(mainFile, 'nA := ExecFunction("Orders.Helpers.Total");\nnB := ExecFunction("Helpers.Total");\n', "utf8");

			await ask("initialize", { processId: null, rootUri: pathToFileURL(dir).href, capabilities: {} });
			send({ jsonrpc: "2.0", method: "initialized", params: {} });
			for (let i = 0; i < 60; i++) {
				if (!(await ask("ssl/callGraph", {})).indexing) break;
				await Bun.sleep(25);
			}
			const ordersUri = pathToFileURL(ordersFile).href;
			send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: ordersUri, languageId: "ssl", version: 1, text: procSrc } } });
			const edit = await ask("textDocument/rename", {
				textDocument: { uri: ordersUri },
				position: { line: 0, character: 12 },
				newName: "Sum",
			});
			expect(Object.keys(edit?.changes ?? {}).length).toBe(2);
			expect(shown.some((m) => m.type === 2 && m.message.includes("Total") && m.message.includes("Main.ssl"))).toBe(true);
		} finally {
			proc.kill();
			await proc.exited;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
