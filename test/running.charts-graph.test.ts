// The call graph, in the running app: who calls whom, one procedure with its callers and the called, and the way from
// there to the code and back.
import { expect, test } from "bun:test";
import type { Browser } from "../tools/workday/browser";
import { inApp, type RunningApp } from "./runningApp";
import { REPORT, WELLS } from "./runningProject";

/** The wells, a second script of the name Weekly.ssl, one that calls through two others, and one that nobody calls from outside. */
const FILES: Record<string, string> = {
	...WELLS,
	"src/Rain/Weekly.ssl": '/* The rain of a week;\n\n:PROCEDURE Rain;\n\n\t:RETURN ExecFunction("Reports.Weekly.Weekly");\n:ENDPROC;\n',
	"src/Rain/Snow.v2.ssl": '/* The snow;\n\n:PROCEDURE Deep;\n:PARAMETERS nDays;\n\n\t:RETURN DoProc("Day", {nDays});\n:ENDPROC;\n\n:PROCEDURE Day;\n:PARAMETERS nDay;\n\n\t:RETURN nDay;\n:ENDPROC;\n',
};
/** The procedures that are drawn, each by its name and script. */
const drawn = async (app: RunningApp) => [...(await app.look(".graph")).matchAll(/\] button "(\w+): procedure in ([\w./]+?\.ssl)/g)].map((it) => `${it[2]} ${it[1]}`).sort();
const shows = (app: RunningApp, wanted: string[]) => {
	let now: string[] = [];
	return app.until(() => `drawn are\n${wanted.join("\n")}\nIt is\n${now.join("\n")}`, async () => (now = await drawn(app)).join("\n") === wanted.join("\n"));
};
const choose = async (app: RunningApp, what: string, item: string) => expect((await (app as unknown as { browser: Browser }).browser.page<{ error?: string }>("choose", what, item)).error).toBeUndefined();

const [DAY, DEEP, RAIN, WEEKLY, DEPTH, DRY] = ["src/Rain/Snow.v2.ssl Day", "src/Rain/Snow.v2.ssl Deep", "src/Rain/Weekly.ssl Rain", "src/Reports/Weekly.ssl Weekly", "src/Wells/Depths.ssl DepthOf", "src/Wells/Depths.ssl IsDry"] as [string, string, string, string, string, string];

test("the call graph shows who calls whom, one procedure with those that call it as far as is asked, and opens the code", inApp({ files: FILES }, async (app) => {
	await app.keys("mod+shift+g");
	await shows(app, [DAY, DEEP, RAIN, WEEKLY, DEPTH, DRY]);
	await app.sees("6 procedures, 4 calls");
	await choose(app, "Show", "Scripts nobody calls");
	await shows(app, [DAY, DEEP, RAIN]);
	await choose(app, "Show", "Calls between scripts");
	await shows(app, [RAIN, WEEKLY, DEPTH]);
	// A procedure is found by a part of its name, and is there with what calls it and what it calls.
	await app.keys("mod+f");
	await app.type("dept");
	await app.sees(/option .*DepthOf/);
	await app.keys("enter");
	await shows(app, [WEEKLY, DEPTH, DRY]);
	await app.click("Depth");
	await app.keys("mod+a");
	await app.type("2");
	await app.keys("enter");
	await shows(app, [RAIN, WEEKLY, DEPTH, DRY]);
	await choose(app, "Which way from the focus", "What it calls");
	await shows(app, [DEPTH]);
	await choose(app, "Which way from the focus", "What calls it");
	await shows(app, [RAIN, WEEKLY, DEPTH, DRY]);
	// A click makes it the one that is looked at, and Enter opens it. The way back leads to the graph as it was.
	await app.click("IsDry: procedure in src/Wells/Depths.ssl, table WELLS");
	await shows(app, [DRY]);
	await app.keys("enter");
	await app.sees("Line 13, column");
	expect(await app.keyboard()).toBe("the code editor");
	await app.keys("alt+left");
	await app.until("the procedure has the keyboard", async () => (await app.keyboard()).startsWith('button "IsDry: procedure in src/Wells/Depths.ssl, the focus'));
	await shows(app, [DRY]);
}));

test("a call that is written into a script is in the graph and in its list once they are read again, and leads to the code", inApp({ files: FILES }, async (app) => {
	await app.keys("mod+shift+g");
	await app.sees("6 procedures, 4 calls");
	await app.open("src/Reports/Weekly.ssl");
	await app.keys("mod+end", "up", "up", "up");
	await app.type("\tnDepth := ExecFunction(\"Wells.Depths.IsDry\", {\"W-02\", 9});");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT.replace("(nDepth));\n\n", "(nDepth));\n\tnDepth := ExecFunction(\"Wells.Depths.IsDry\", {\"W-02\", 9});\n"));
	await app.keys("mod+shift+g");
	await app.click("Scripts changed — Refresh Call Graph");
	await app.sees("6 procedures, 5 calls");
	await app.keys("mod+f");
	await app.type("isdry");
	await app.sees(/option .*IsDry/);
	await app.keys("enter");
	await app.click("List");
	await app.sees(/Called by\n1\n.* button "Weekly" .*\n.*\nin src\/Reports\/Weekly\.ssl\nCalls\n1\n.* button "DepthOf"/, ".graph");
	// Two scripts have the name Weekly.ssl: it is the one that calls.
	await app.click("Open Weekly");
	await app.sees("Line 3, column");
	expect(await app.keyboard()).toBe("the code editor");
	await app.sees("The weekly list of the wells", ".monaco-editor");
}));

test("the impact of a procedure names all that come to it, near and far, and is put at the end of the ticket that is picked", inApp({ files: FILES }, async (app) => {
	const ticket = "docs/tickets/WL-7.md";
	await app.keys("mod+shift+g");
	await app.sees("6 procedures, 4 calls");
	await app.click("DepthOf: procedure in src/Wells/Depths.ssl, table WELLS");
	await app.click("Impact");
	await app.sees("3 callers (2 entries)");
	await app.click("Append to ticket…");
	await app.sees('option "WL-7');
	await app.keys("enter");
	await app.sees("Appended note to WL-7.");
	await app.until("the ticket has the keyboard", async () => (await app.keyboard()) === "the document editor");
	const row = (hop: number, role: string, name: string, file: string) => `| ${hop} | ${role} | \`${name}\` (${file}) |\n`;
	// The place of the table is not compared: it is written as this computer has it, which says nothing to anybody else.
	expect(app.disk(ticket).replace(/\(.*schema.tables\.sql\)/, "(schema/tables.sql)").replace(/\d{4}-\d\d-\d\d/, "DAY")).toBe(
		`${FILES[ticket]}\n## Agent note (DAY)\n\n## Impact Analysis: DepthOf\n\n- **Target**: DepthOf (1 node across 1 script)\n- **Blast radius**: 3 upstream callers (2 entry points), 0 downstream callees, 0 data sources (max 4 hops)\n- **Affected scripts**: 3\n\n` +
			`### Upstream Callers\n\n| Hop | Role | Caller |\n| --- | --- | --- |\n${row(1, "Caller", "Weekly", "Weekly.ssl")}${row(1, "Entry point", "IsDry", "Depths.ssl")}${row(2, "Entry point", "Rain", "Weekly.ssl")}\n` +
			`### Downstream Callees & Data Sources\n\nNone found in the call graph.\n\n### Schema Tables\n\n- \`tables\` (schema/tables.sql)\n\n` +
			`### Governing Docs & Tickets\n\n| Kind | Document |\n| --- | --- |\n| Ticket | WL-7: The weekly list names every well (mentions script) |\n\n### Test Scripts\n\nNone linked.\n`,
	);
}));
