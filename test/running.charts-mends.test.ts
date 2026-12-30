// The charts, the blocks and the notes of a ticket in the running app, where a press or a key once went astray: the bar of
// what is chosen, the way from a chart that cannot be read to its text, and what is put in and taken out at the end.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentThreadsStore } from "../src/bun/agentThreads";
import { resolveDirs } from "../src/bun/paths";
import type { Browser } from "../tools/workday/browser";
import { DOUBLE, inApp, SHIFT, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const LEVELS = `{
  "version": 1,
  "title": "Check the levels",
  "groups": [],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "step", "text": "Read the gauge" },
    { "id": "n3", "kind": "step", "text": "Dry the glass" },
    { "id": "n4", "kind": "end", "text": "End" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3" },
    { "from": "n3", "to": "n4" }
  ]
}
`;
const PLAN = "design/Levels.plan.json";
const FILE = "src/Rain/Wet.ssl";
/** A script with its main code first, a region among that and one behind it, and a line end of two characters. */
const WET = `/* Rain of a day;

:DECLARE nRain;
/* region Setup;
nRain := 0;
/* endregion;

nRain := 4;
DoProc("Tell", {nRain});

/* region Snow;

:PROCEDURE Tell;
:PARAMETERS nRain;

	:IF nRain > 2;
		InfoMes("wet");
	:ENDIF;
:ENDPROC;

:PROCEDURE Melt;
	:RETURN 3;
:ENDPROC;

/* endregion;
`.replaceAll("\n", "\r\n");
/** The block that is chosen: how its words begin, after the number of its line. */
const chosen = (app: RunningApp, words: string) => {
	let now = "";
	return app.until(() => `chosen is ${words}. It is ${now}`, async () => {
		now = await app.measure<string>(`(document.querySelector("[aria-label^='Script and procedure'] .selected")?.innerText ?? "").replace(/[\\uE000-\\uF8FF\\s]+/g, " ").trim()`);
		return now.startsWith(words);
	});
};

test("the name of a stage just made is free to be pressed, and a chart that cannot be read leads to the place in its text", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.open(PLAN);
	await app.until("the chart has the keyboard", async () => (await app.keyboard()).startsWith('application "Plan chart'));
	await app.click('.graph-canvas [aria-label^="Read the gauge"]');
	await app.click('.graph-canvas [aria-label^="Dry the glass"]', SHIFT);
	await app.click("Stage: Groups the selected step into a named stage phase on the chart.");
	await app.sees("Stage for these 2 steps");
	await app.type("Reading");
	await app.keys("enter");
	await app.sees('"Align left"', ".plan-float-bar");
	/** Where the name is, and whether the bar of the two steps lies on it. */
	const name = () => app.measure<{ x: number; y: number; hidden: boolean }>(`(() => { const box = document.querySelector(".plan-group-header").getBoundingClientRect(), bar = document.querySelector(".plan-float-bar").getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, hidden: bar.left < box.right && box.left < bar.right && bar.top < box.bottom && box.top < bar.bottom }; })()`);
	expect((await name()).hidden).toBe(false);
	await app.click(await name(), DOUBLE);
	await app.sees("Rename stage");
	await app.keys("mod+a");
	await app.type("Morning");
	await app.keys("enter", "mod+s");
	const staged = LEVELS.replace(`"groups": []`, `"groups": [\n    { "id": "g1", "name": "Morning" }\n  ]`).replace(`gauge" }`, `gauge", "group": "g1" }`).replace(`glass" }`, `glass", "group": "g1" }`);
	await app.saved(PLAN, staged);

	// The comma behind a line is taken away, somewhere else is worked on, and the way back is the one the chart offers.
	await app.click("Source");
	await app.toStart();
	await app.keys("down", "down", "down", "down", "down", "end", "backspace");
	await app.toStart();
	await app.click("Chart");
	await app.sees("Not valid JSON: line 7, column 3: A comma or } is expected here.");
	await app.click("Fix it in the source");
	await app.sees("Line 7, column 3");
	await app.until("the text has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("up", "end");
	await app.type(",");
	await app.keys("mod+s");
	await app.saved(PLAN, staged);
}));

test("a procedure from the Palette or the menu stands behind the whole of what holds the chosen block, in a folded region where it is seen, and the end of the file stays as it was", inApp({ files: { [FILE]: WET } }, async (app) => {
	await app.open(FILE);
	await app.click("Blocks");
	await app.until("the blocks have the keyboard", async () => (await app.keyboard()).startsWith('group "Script and procedure workbench'));
	await app.keys("end", "up", "enter", "down", "down");
	await chosen(app, "16 :IF nRain > 2 ;");
	await app.keys("delete");
	await app.sees("Delete lines 16-18, “:IF nRain > 2;” and what follows it? Undo brings it back.");
	await app.click("Delete");
	await app.keys("mod+s");
	await app.saved(FILE, WET.replace(/\t:IF[^]*:ENDIF;\r\n/, ""));
	// Down goes by the lines that the undo brought back.
	await app.keys("mod+z", "down");
	await chosen(app, '17 InfoMes("wet");');

	await app.click("Palette");
	await app.click("Procedure With its doc block");
	await chosen(app, "Name");
	await app.click("Add to script");
	await app.click("New Region…");
	await app.type("Wind");
	await app.keys("enter");
	await chosen(app, "Wind");
	await app.click("[aria-label='Drag region Wind']");
	await app.keys("left");
	await app.sees(/button "Unfold" \(closed\)\nWind\n/);
	await app.click("Add to script");
	await app.click("New Procedure (with doc block)");
	await chosen(app, "Name");
	// The region Setup is a part of the main code, which goes on behind it.
	await app.click("[aria-label='Drag region Setup']");
	await chosen(app, "Setup");
	await app.click("Add to script");
	await app.click("New Procedure (with doc block)");
	await chosen(app, "Name");
	await app.keys("mod+s");
	/** The file with a word for each new procedure, whose own words are the template's. */
	const read = (text: string) => text.replace(/\/\*\r\n \* Procedure: Name\r\n(?:(?!:ENDPROC;)[^])*:ENDPROC;\r\n/g, "NEW\r\n");
	const main = 'DoProc("Tell", {nRain});\r\n\r\n';
	const more = WET.replace(main, `${main}NEW\r\n\r\n`).replace(":PROCEDURE Melt;", "NEW\r\n\r\n:PROCEDURE Melt;");
	await app.saved(FILE, (text) => read(text) === `${more}\r\n/* region Wind;\r\n\r\nNEW\r\n\r\n/* endregion;\r\n`);
	await app.click("[aria-label='Drag region Wind']");
	await app.keys("delete");
	await app.sees("Delete Wind? Undo brings it back.");
	await app.click("Delete");
	await app.keys("mod+s");
	await app.saved(FILE, (text) => read(text) === more);
}));

test("the commits and a conversation that are written into a ticket are called what they are, with the day of this computer", inApp({ files: WELLS, git: true, before: async (folder, git) => {
	writeFileSync(join(folder, "AGENTS.md"), "# Wells\n");
	git("commit", "-qam", "WL-7 Shorter");
	// A conversation of yesterday, where the app keeps them.
	const home = join(folder, "..", "..", "home");
	const { data } = resolveDirs({ XDG_DATA_HOME: join(home, ".local", "share") }, process.platform, home);
	const store = new AgentThreadsStore(folder, join(data, "agent"));
	await store.save({ id: "thr_wells", title: "Which well is dry?", ticket: "WL-7", updatedAt: Date.now() - 86_400_000, entries: [{ role: "user", text: "Which well is dry?" }, { role: "agent", text: "None of the three." }] });
	store.close();
} }, async (app) => {
	// A place where the day is another than in UTC at this hour.
	const timezoneId = new Date().getUTCHours() < 11 ? "Pacific/Pago_Pago" : "Pacific/Kiritimati";
	await (app as unknown as { browser: Browser }).browser.send("Emulation.setTimezoneOverride", { timezoneId });
	const days = [Date.now(), Date.now() + 60_000].map((at) => new Date(at).toLocaleDateString("sv", { timeZone: timezoneId }));
	await app.keys("mod+alt+g");
	await app.click("TICKET COMMITS · WL-7 1");
	await app.click("Append to ticket");
	await app.sees("Appended note to WL-7.");
	const before = WELLS["docs/tickets/WL-7.md"]!;
	const commits = app.disk("docs/tickets/WL-7.md");
	expect(days.map((day) => `${before}\n## Commits (${day})\n`)).toContain(commits.slice(0, before.length + 25));
	await app.click("Agent");
	await app.sees("None of the three.");
	await app.click("More for the agent");
	await app.click("Export conversation…");
	await app.click("Append to WL-7 ticket notes");
	await app.saved("docs/tickets/WL-7.md", (text) => days.some((day) => text === `${commits}\n## Conversation with the agent (${day})\n\n### Question 1\n\nWhich well is dry?\n\n#### Answer\n\nNone of the three.\n`));
}));

test("the impact of a whole script tells two scripts of one name apart, in the panel and in the ticket, where a long path keeps its folder", inApp({ files: WELLS, beside: { upper: { "src/Rain of the stations on the upper river and its side valleys/Daily sums/Weekly.ssl": '/* The rain of a week;\n\n:PROCEDURE RainOfTheStations;\n\n\t:RETURN ExecFunction("Reports.Weekly.Weekly");\n:ENDPROC;\n' } } }, async (app) => {
	await app.keys("ctrl+shift+g");
	// The buttons of the bar keep their place from when the picture is drawn and fitted.
	await app.sees('button "RainOfTheStations: procedure in ');
	await app.click("Impact");
	await app.type("depths");
	await app.sees(/option "Depths Script [^\n]*\(selected\)/);
	await app.keys("enter");
	const panel = "[role=dialog][aria-label^='Impact analysis']";
	await app.sees(/button "Weekly"[^\n]*\nWeekly\.ssl · wells\/Reports\n[^]*button "RainOfTheStations"[^]*\nWeekly\.ssl · upper\/Daily sums\n/, panel);
	await app.click("Append to ticket…");
	await app.sees('option "WL-7');
	await app.keys("enter");
	await app.sees("Appended note to WL-7.");
	const [before, note] = app.disk("docs/tickets/WL-7.md").split(/\n## Impact of (?=[^\n]*\n)/);
	expect(before).toBe(WELLS["docs/tickets/WL-7.md"]!);
	expect(note!.replace(/\d{4}-\d\d-\d\d/, "DAY").split("\n").filter((line) => /DAY|\*\*Target|Weekly/.test(line))).toEqual([
		"wells/src/Wells/Depths.ssl (DAY)",
		"- **Target**: wells/src/Wells/Depths.ssl, 2 nodes across 1 script",
		"| 1 | Caller | `Weekly` (wells/src/Reports/Weekly.ssl) |",
		"| 2 | Entry point | `RainOfTheStations` (upper/…/Daily sums/Weekly.ssl) |",
	]);
}));

test("a flowchart that is selected in a text becomes a plan, and a line that was not understood is named by its place in the text", inApp({ files: { "docs/gauge.mmd": "%% The upper river\r\nflowchart LR\r\n  a --> b\r\n\r\nflowchart TD\r\n  read[Read the gauge; wet --> note[Note]\r\n  read -- yes; now --> tell[Tell]\r\n  tell -- re-read --> wet\r\n" } }, async (app) => {
	await app.open("docs/gauge.mmd");
	await app.toEnd();
	await app.keys("shift+up", "shift+up", "shift+up", "shift+up");
	await app.command("Import Mermaid Flowchart");
	await app.sees('option "Selected text in gauge.mmd');
	await app.keys("enter");
	await app.sees("Name of the imported plan");
	await app.keys("enter");
	await app.sees("Imported Mermaid flowchart to design/gauge.plan.json (4 nodes). Line 6 was not understood.");
	const plan = JSON.parse(app.disk("design/gauge.plan.json"));
	expect([plan.nodes.map((step: { text: string }) => step.text), plan.edges]).toEqual([
		["read", "wet", "Note", "Tell"],
		[{ from: "wet", to: "note" }, { from: "read", to: "tell", label: "yes; now" }, { from: "tell", to: "wet", label: "re-read" }],
	]);
}));
