// The everyday task `data-source` (docs/qa/README.md), in the running app: queries run against the sample data of the
// project, and a script's run gone through step by step, with a stand-in for the bridge to STARLIMS.
import { afterAll, expect, test } from "bun:test";
import { inApp, RIGHT, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

const row = (values: string) => `INSERT INTO READINGS (WELL, READ_ON, DEPTH, REMARK) VALUES (${values});\n`;
const QUERY = "SELECT WELL, READ_ON, DEPTH, REMARK\nFROM READINGS\nWHERE DEPTH >= ?nLeast? AND WELL = @sWell\nORDER BY READ_ON\n";
const PROJECT: Record<string, string> = {
	...WELLS,
	"schema/readings.sql": "CREATE TABLE READINGS (\n\tWELL VARCHAR(10),\n\tREAD_ON DATE,\n\tDEPTH NUMERIC(8,2),\n\tREMARK VARCHAR(40)\n);\n",
	"schema/readings_seed.sql": row(`'W-01', '2026-11-02', 12.5, 'the "low" one'`) + row("'W-02', '2026-11-03', 9, 'dry'") + row("'W-01', '2026-11-09', 9, NULL") + row("'W-01', '2026-11-16', 8.99, 'rain'") + row("'W-01', '2026-11-23', 100, 'cold, dry'") + row("'W-03', '2026-11-24', 9, ''"),
	"src/DataSources/Wells/ReadingsOf.sql": QUERY,
	"src/DataSources/Wells/Remarks.ds": ":NULLASBLANK := true;\nSELECT WELL, REMARK FROM READINGS WHERE DEPTH = ?nDepth? ORDER BY WELL\n",
	"src/DataSources/Wells/Mend.sql": "UPDATE READINGS SET REMARK = 'checked' WHERE REMARK IS NULL;\nDELETE FROM WELLS WHERE WELL = 'W-02';\n",
	"src/DataSources/Wells/Numbers.sql": "WITH RECURSIVE N(I) AS (SELECT 1 UNION ALL SELECT I + 1 FROM N WHERE I < ?nLast?)\nSELECT I FROM N\n",
};

/** Takes one from a list that drops down, which the system draws and no mouse of a page reaches. */
const choose = async (app: RunningApp, list: string, item: string) => {
	await app.look();
	expect(await app.measure(`window.__workday.choose(${JSON.stringify(list)}, ${JSON.stringify(item)}).error ?? ""`)).toBe("");
};
const fill = async (app: RunningApp, box: string, text: string) => {
	await app.click(box);
	await app.keys("mod+a");
	await app.type(text);
};
/** What stands in the grid, cell by cell, without how long it took. */
const grid = async (app: RunningApp, within = ".debug-grid-wrap") => (await app.look(within)).replace(/ · [\d.]+ ms/, "").replace(/\n/g, "|");
const shows = (app: RunningApp, wanted: string) => {
	let now = "";
	return app.until(() => `the grid shows ${wanted}. It shows ${now}`, async () => (now = await grid(app)) === wanted);
};

test("a query is run with its two parameters, and the grid and what is copied of it have just the rows they ask for", inApp({ files: PROJECT }, async (app) => {
	await app.open("ReadingsOf.sql");
	await app.click("Run and Debug");
	await fill(app, "Value for nLeast", "9");
	await choose(app, "Type for nLeast", "number");
	await fill(app, "Value for sWell", "W-01");
	await app.click("Run SQL");
	await shows(app, '3 rows · 4 columns|#|WELL|READ_ON|DEPTH|REMARK|1|W-01|2026-11-02|12.5|the "low" one|2|W-01|2026-11-09|9|NULL|3|W-01|2026-11-23|100|cold, dry');
	await app.click("Copy Result Grid as CSV");
	await app.sees("Copied Result Grid as CSV.");
	expect(await app.clipboard()).toBe('WELL,READ_ON,DEPTH,REMARK\nW-01,2026-11-02,12.5,"the ""low"" one"\nW-01,2026-11-09,9,\nW-01,2026-11-23,100,"cold, dry"\n');
	// From cell to cell by the arrows: Enter copies one.
	await app.click('[data-grid-cell="0:0"]');
	await app.keys("down", "down", "down", "right", "right", "enter");
	expect(await app.clipboard()).toBe("100");

	// What is typed and not saved is what is run. A wrong word is said, and no rows of the run before stay there.
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+home", "mod+right");
	await app.type("S");
	await app.keys("mod+shift+f5");
	await app.sees('near "SELECTS": syntax error', "aside");
	expect(await grid(app)).not.toContain("W-01");
	expect((await app.front()).notices.join()).toContain('ERROR near "SELECTS": syntax error');
	await app.keys("backspace", "mod+shift+f5");
	await app.sees("3 rows", ".debug-grid-wrap");
	await app.seesNo("syntax error", "aside");
	expect(app.disk("src/DataSources/Wells/ReadingsOf.sql")).toBe(QUERY);

	// The next morning the values are still there.
	await app.again();
	await app.open("ReadingsOf.sql");
	await app.click("Run and Debug");
	await app.sees('select "Type for nLeast" (= "number"', "aside");
	await app.sees('textbox "Value for sWell" (= "W-01")', "aside");
	await fill(app, "Value for sWell", "W-02");
	await app.keys("mod+shift+f5");
	await shows(app, "1 row · 4 columns|#|WELL|READ_ON|DEPTH|REMARK|1|W-02|2026-11-03|9|dry");
	// In a data source that asks for it, what the database has nothing for comes as an empty text and is marked.
	await app.open("Remarks.ds");
	await fill(app, "Value for nDepth", "9");
	await app.keys("mod+shift+f5");
	await shows(app, '3 rows · 2 columns · :NULLASBLANK|#|WELL|REMARK|1|W-01|"" (NULL)|2|W-02|dry|3|W-03');
}));

test("a script that writes shows the rows it would change, and the next run finds the sample data as it was", inApp({ files: PROJECT }, async (app) => {
	await app.open("Mend.sql");
	const CHANGED = "READINGS|6 → 6 rows (+1 / -1)|Δ|WELL|READ_ON|DEPTH|REMARK|-|W-01|2026-11-09|9|NULL|+|W-01|2026-11-09|9|checked|WELLS|3 → 2 rows (+0 / -1)|Δ|WELL|NAME|DEPTH|-|W-02|Quarry|8.1";
	await app.keys("mod+shift+f5");
	await app.click("DB Diff 2");
	expect(await grid(app, ".debug-diff-list")).toBe(CHANGED);
	await app.click("Run and Debug");
	await app.click("Rollback writes");
	await app.click("#debug-subtab-console");
	await app.click("Run SQL");
	// A run that gives no rows has what it changed in front.
	await app.sees(/tab "DB Diff 2" \(selected/);
	expect(await grid(app, ".debug-diff-list")).toBe(CHANGED);
	// Without the readings of the sample there is nothing in them to change, and the wells are left out as well.
	await app.click("SQL FIXTURES 4/4");
	for (const file of ["readings_seed.sql", "seed.sql"]) await app.click((await app.look("aside")).match(new RegExp(`\\[(\\d+)\\] checkbox "[^"]*/${file.replace(".", "\\.")}`))?.[1] ?? file);
	await app.sees("SQL FIXTURES 2/4");
	await app.click("Run SQL");
	await app.sees(/tab "Result Grid" \(selected/);
	await app.click("#debug-subtab-console");
	await app.sees(/2 fixtures\)[^]*Completed in [\d.]+ ms \(0 rows\)\./);
	await app.click("#debug-subtab-diff");
	await app.sees("No database rows were inserted, updated, or deleted.");
	for (const [path, text] of Object.entries(PROJECT)) expect([path, app.disk(path)]).toEqual([path, text]);
}));

test("two hundred rows are one page and one more is a second, and past a thousand the grid says that there is more", inApp({ files: PROJECT }, async (app) => {
	await app.open("Numbers.sql");
	await app.click("Run and Debug");
	await choose(app, "Type for nLast", "number");
	const run = async (last: number, says: string) => {
		await fill(app, "Value for nLast", String(last));
		await app.keys("mod+shift+f5");
		await app.sees(says, ".debug-grid-meta");
	};
	await run(200, "200 rows · 1 column");
	expect(await app.look(".debug-grid-meta")).not.toContain("Page");
	await run(201, "201 rows · 1 column");
	await app.click("Next result page");
	await app.sees("Page 2 / 2");
	expect((await app.look(".debug-grid-scroll")).replace(/\n/g, "|")).toBe("#|I|201|201");
	await app.sees('button "Next result page" (disabled)');
	await run(1000, "1000 rows · 1 column");
	await app.sees("Page 1 / 5");
	await run(1001, "1000+ rows (truncated) · 1 column");
}));

/** Stands in for the bridge a team puts on its STARLIMS for development (docs/STARLIMS-DEBUG-BRIDGE.md). */
const bridge = { production: false, asked: [] as [string, any][] };
const step = (at: number, script: string, path: string, procedure: string, line: number, locals: object) => ({ step: at, script, path, procedure, line, locals, me: {}, publics: {}, session: {} });
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(req) {
		const { pathname } = new URL(req.url);
		if (pathname === "/health") return Response.json({ ok: true, bridgeVersion: "1.0", environment: bridge.production ? "PROD" : "DEV", production: bridge.production, capabilities: { runScript: true, runDataSource: true, traceReplay: true, rollback: true } });
		bridge.asked.push([pathname, await req.json()]);
		return Response.json({
			ok: true, elapsedMs: 12, returnValue: true, output: [{ category: "stdout", text: "Well W-01 looked at", line: 17 }],
			traceFrames: [
				step(1, "Reports.Weekly", "src/Reports/Weekly.ssl", "Weekly", 7, {}),
				step(2, "Wells.Depths", "src/Wells/Depths.ssl", "IsDry", 17, { sWell: "W-01", nDepth: null }),
				step(3, "Wells.Depths", "src/Wells/Depths.ssl", "IsDry", 19, { sWell: "W-01", nDepth: 12.5, aSeen: ["W-02", { sName: "Mill Lane" }] }),
				step(4, "Wells.Depths", "src/Wells/Depths.ssl", "IsDry", 20, { sWell: "W-01", nDepth: 12.5 }),
			],
		});
	},
});
afterAll(() => server.stop(true));
const bridged = { debugServerUrl: `http://127.0.0.1:${server.port}` };
/** The breakpoints that the panel lists, with whether they are on. */
const breakpoints = async (app: RunningApp) => [...(await app.look("aside")).matchAll(/Enable breakpoint at (\S+ line \d+)" \((on|off)/g)].map((m) => `${m[1]} ${m[2]}`);
const line = async (app: RunningApp, number: number) => {
	await app.keys("mod+g");
	await app.type(String(number));
	await app.keys("enter");
};

test("a script's run is gone through step by step, each with its line and its values, and none is asked of a production server", inApp({ files: WELLS, settings: bridged }, async (app) => {
	bridge.asked.length = 0;
	bridge.production = true;
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await line(app, 19);
	await app.keys("mod+f9");
	await line(app, 11);
	await app.keys("mod+f9");
	await app.click("Run and Debug");
	await app.sees('select "Procedure"', "aside");
	await app.click("Enable breakpoint at src/Wells/Depths.ssl line 11");
	await choose(app, "Procedure", "IsDry (L13)");
	await fill(app, "Value for sWell", "W-01");
	await choose(app, "Type for nBottom", "number");
	await fill(app, "Value for nBottom", "12");
	await app.click("Run & Trace");
	await app.sees(/production/i, "aside [role=alert]");
	expect(bridge.asked).toEqual([]);

	bridge.production = false;
	await app.click("Run & Trace");
	// It stops at the breakpoint that is on.
	await app.sees("Trace step 3 / 4", "aside");
	expect(bridge.asked).toEqual([["/trace-script", { scriptName: "Wells.Depths", procedure: "IsDry", source: null, parameters: [{ name: "sWell", type: "string", value: "W-01" }, { name: "nBottom", type: "number", value: 12 }], breakpoints: [19], rollback: true, timeoutMs: 60_000 }]]);
	await app.sees("Line 19, column 1");
	await app.click("aSeen : Array(2) array");
	await app.keys("right", "down", "down", "right");
	await app.sees('treeitem "sName : "Mill Lane" string"');
	await app.click("Add watch expression");
	await app.type("nDepth");
	await app.keys("enter");
	const watched = async () => (await app.look("aside")).split("WATCH 1")[1]!.split("\n").slice(2, 5).join(" ");
	await app.until("the depth is watched", async () => (await watched()) === "nDepth : 12.5");
	await app.click("Step Back");
	await app.sees("Line 17, column 1");
	await app.until("the depth is not there yet", async () => (await watched()) === "nDepth : NIL");
	// The step before that is in the script that called it.
	await app.click("Step Back");
	await app.sees(/tab "Weekly.ssl".*\(selected/);
	await app.sees("Line 7, column 1");
	await app.keys("f10");
	await app.sees("Trace step 2 / 4", "aside");
	await app.keys("f5");
	await app.sees("Trace step 3 / 4", "aside");
	await app.keys("f5");
	await app.sees("Trace step 4 / 4", "aside");
	await app.keys("shift+f5");
	await app.sees("Not paused.", "aside");
	await app.seesNo("Trace step", "aside");
	expect(app.disk("src/Wells/Depths.ssl")).toBe(DEPTHS);
}));

test("a breakpoint stays with its line while others come above it, takes a condition, and is there the next morning", inApp({ files: { ...WELLS, "src/v1.2/Depths.ssl": DEPTHS } }, async (app) => {
	await app.open("src/v1.2/Depths.ssl");
	await app.sees("Depths of the water");
	await app.click("Run and Debug");
	for (const at of [10, 17, 19]) await line(app, at), await app.keys("mod+f9");
	await line(app, 16);
	await app.type("/* one;\n/* two;\n");
	const AT = "src/v1.2/Depths.ssl line";
	const are = (wanted: string[]) => app.until(`breakpoints at ${wanted}`, async () => (await breakpoints(app)).join() === wanted.join());
	await are([`${AT} 10 on`, `${AT} 19 on`, `${AT} 21 on`]);
	await app.click(".debug-bp-glyph", RIGHT);
	await app.click("Add Condition…");
	await app.type("sWell == 'W-01'");
	await app.keys("enter");
	await app.sees('button "Depths.ssl src/v1.2 :10 if"', "aside");
	await app.click(`Enable breakpoint at ${AT} 19`);
	await app.click(`Remove breakpoint at ${AT} 21`);
	await are([`${AT} 10 on`, `${AT} 19 off`]);
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+s");
	await app.saved("src/v1.2/Depths.ssl", DEPTHS.replace(":DECLARE nDepth;\n", ":DECLARE nDepth;\n/* one;\n/* two;\n"));
	await app.again();
	await app.click("Run and Debug");
	await are([`${AT} 10 on`, `${AT} 19 off`]);
	await app.click("Depths.ssl src/v1.2 :10 if");
	await app.sees("Line 10, column 1");
	await app.click(".debug-bp-glyph", RIGHT);
	await app.click("Edit Condition…");
	await app.sees('(= "sWell == \'W-01\'"', "[role=dialog]");
}));
