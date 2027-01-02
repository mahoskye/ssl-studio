// The names shown beside the arguments of a call, in the running app.
import { writeFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";

const LEVEL = ":PROCEDURE Depth;\n:PARAMETERS sWell, dDay;\n\n:RETURN 1;\n:ENDPROC;\n";
const REPORT = ':PROCEDURE SumUp;\n\n:RETURN ExecFunction("Wells.Level.Depth", {"W-01", Today()});\n:ENDPROC;\n';

test("a call into another script shows that one's own parameters, and the new ones as soon as they change there", inApp({ files: { "src/Wells/Level.ssl": LEVEL, "src/Wells/Report.ssl": REPORT } }, async (app) => {
	let now = "";
	const shown = async () => (now = await app.measure<string>(`[...document.querySelectorAll(".monaco-editor .view-line")].map((line) => line.textContent.replace(/\\u00a0/g, " ")).find((line) => line.includes("Wells.Level")) ?? ""`));
	await app.open("src/Wells/Report.ssl");
	await app.until(() => `the call is hinted: ${now}`, async () => (await shown()).includes("sWell:"));
	expect(await shown()).toMatch(/ExecFunction\("Wells\.Level\.Depth", \{sWell:\s*"W-01", dDay:\s*Today\(\)\}\)/);
	// Nothing is done in the report: the other script gets another text, as from git or another editor.
	writeFileSync(app.path("src/Wells/Level.ssl"), LEVEL.replace("sWell", "sStation"));
	await app.until(() => `the hint follows: ${now}`, async () => (await shown()).includes("sStation:"));
}));
