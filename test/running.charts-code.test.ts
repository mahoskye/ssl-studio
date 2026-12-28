// A plan and the code behind its steps, in the running app: a step is linked to a procedure, read beside the chart and
// opened at its line; and a chart as a Mermaid flowchart, out of the plan and into one.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

const LEVELS = `{
  "version": 1,
  "title": "Check the levels",
  "groups": [ { "id": "g1", "name": "Reading" } ],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "call", "text": "Read the depth", "ref": "Wells.Depths.DepthOf", "group": "g1" },
    { "id": "n3", "kind": "decision", "text": "Is it dry?" },
    { "id": "call", "kind": "step", "text": "Mark \\"it\\",\\nthen call",   "notes": "In red." },
    { "id": "n6", "kind": "end", "text": "End" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3" },
    { "from": "n3", "to": "call", "label": "yes" },
    { "from": "n3", "to": "n6", "label": "no; 100%" },
    { "from": "call",   "to": "n6" }
  ]
}
`;
const PLAN = "design/Levels.plan.json";
/** A text with some of its pieces replaced, each of which stands in it once. */
const but = (text: string, ...changes: [string, string][]) =>
	changes.reduce((now, [from, to]) => {
		expect(now.split(from).length, from).toBe(2);
		return now.replace(from, () => to);
	}, text);
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");
const chart = async (app: RunningApp) => {
	await app.open(PLAN);
	await app.until("the chart has the keyboard", async () => (await app.keyboard()).startsWith('application "Plan chart'));
};

test("a step is linked to a procedure found by a part of its name, shows its code beside the chart, and opens it at its line", inApp({ files: { ...WELLS, [PLAN]: LEVELS }, size: { width: 1440, height: 1300 } }, async (app) => {
	await chart(app);
	await app.keys("down", "down");
	await chosen(app, "Read the depth, call");
	const beside = "[aria-label='Selected step'], [aria-label='Selected decision']";
	await app.click("IMPLEMENTATION");
	await app.sees(/Depths\.ssl:6-11\n[^]*\n:PROCEDURE DepthOf;\n[^]*\n11\n:ENDPROC;$/, beside);
	await app.click('.graph-canvas [aria-label^="Is it dry?"]');
	await app.sees("No code is linked to this step yet.", beside);
	await app.click("Link to code…");
	await app.sees('Code behind "Is it dry?"');
	await app.type("isd");
	await app.sees('option "Wells.Depths.IsDry src/Wells/Depths.ssl" (selected)');
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS, [`"text": "Is it dry?" }`, `"text": "Is it dry?", "ref": "Wells.Depths.IsDry" }`]));
	await app.sees(/Depths\.ssl:13-20\n[^]*\nnDepth := DoProc\("DepthOf", \{sWell\}\);\n/, beside);
	// The step has the keyboard again, and G goes to its code.
	await app.keys("g");
	await app.sees("Line 13, column 1.");
	await app.until("the script has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("mod+home");
	await app.type("/* Read each day;\n");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", `/* Read each day;\n${DEPTHS}`);
	await app.keys("mod+w");
	await chosen(app, "Is it dry?, decision");
	await app.click("IMPLEMENTATION");
	await app.sees("Depths.ssl:14-21", beside);
}));

test("a chart copied as Mermaid has its shapes, stages and labels in Mermaid's own spelling, and comes back as the same chart", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await chart(app);
	await app.click("Export or sync chart");
	await app.click("Copy chart as Mermaid");
	await app.sees("Copied chart as Mermaid.");
	// "call" and "end" mean something to Mermaid, and so do ; % and " in a label.
	expect(await app.clipboard()).toBe(`\`\`\`mermaid
flowchart TD
  n1(["Start"])
  subgraph g1["Reading"]
    n2[["Read the depth"]]
  end
  n3{"Is it dry?"}
  node_call["Mark #quot;it#quot;,<br/>then call"]
  n6(["End"])
  n1 --> n2
  n2 --> n3
  n3 -->|yes| node_call
  n3 -->|"no; 100#37;"| n6
  node_call --> n6
\`\`\``);
	await app.command("Plan: Import Mermaid Flowchart as Plan");
	await app.click("Clipboard");
	await app.sees('textbox "Name of the imported plan" (= "Imported Plan", HAS THE KEYBOARD)');
	await app.type("Levels, again");
	await app.keys("enter");
	await app.sees("(5 nodes).");
	await app.until("the new chart has the keyboard", async () => (await app.keyboard()).startsWith('application "Plan chart'));
	expect(app.disk("design/Levels, again.plan.json")).toBe(but(LEVELS.replaceAll('"call"', '"node_call"').replace('"kind": "node_call"', '"kind": "call"'),
		["Check the levels", "Levels, again"],
		[`[ { "id": "g1", "name": "Reading" } ]`, `[\n    { "id": "g1", "name": "Reading" }\n  ]`],
		["Wells.Depths.DepthOf", "Read the depth"],
		[`,   "notes": "In red."`, ""],
		[`"node_call",   "to"`, `"node_call", "to"`]));
	expect(app.disk(PLAN)).toBe(LEVELS);
}));

test("of two flowcharts in a document the one that is chosen becomes a plan, with what a person writes by hand understood", inApp({
	files: {
		"docs/rising.md": "# Rising\n\n```mermaid\ngraph LR\n  A --> B\n```\n\nThe one that counts:\n\n```mermaid\nflowchart TD\n  %% by hand\n  A([Start]) --> ask[Ask the \"North\" station]\n  subgraph Reading the gauge\n    ask --> lvl{Above 3 m?}\n    lvl -- yes --> C[[Wells.Depths.IsDry]] & D(Wait a day)\n  end\n  lvl -->|no| Z([End])\n  C & D --> Z; style C fill:#f96\n  click A call show()\n```\n",
	},
}, async (app) => {
	await app.open("docs/rising.md");
	await app.command("Plan: Import Mermaid Flowchart as Plan");
	await app.click("Flowchart in rising.md, lines 10");
	await app.sees('textbox "Name of the imported plan" (= "rising", HAS THE KEYBOARD)');
	await app.keys("enter");
	await app.sees("Imported Mermaid flowchart to");
	expect(app.disk("design/rising.plan.json")).toBe(`{
  "version": 1,
  "title": "rising",
  "groups": [
    { "id": "g1", "name": "Reading the gauge" }
  ],
  "nodes": [
    { "id": "A", "kind": "start", "text": "Start" },
    { "id": "ask", "kind": "step", "text": "Ask the \\"North\\" station", "group": "g1" },
    { "id": "lvl", "kind": "decision", "text": "Above 3 m?", "group": "g1" },
    { "id": "C", "kind": "call", "text": "Wells.Depths.IsDry", "ref": "Wells.Depths.IsDry", "group": "g1" },
    { "id": "D", "kind": "step", "text": "Wait a day", "group": "g1" },
    { "id": "Z", "kind": "end", "text": "End" }
  ],
  "edges": [
    { "from": "A", "to": "ask" },
    { "from": "ask", "to": "lvl" },
    { "from": "lvl", "to": "C", "label": "yes" },
    { "from": "lvl", "to": "D", "label": "yes" },
    { "from": "lvl", "to": "Z", "label": "no" },
    { "from": "C", "to": "Z" },
    { "from": "D", "to": "Z" }
  ]
}
`);
	await app.sees("Reading the gauge", ".graph-canvas");
}));
