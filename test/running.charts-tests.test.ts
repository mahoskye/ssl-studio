// The tests of a plan, in the running app: a case written in the Palette, one built by following the chart's branches in the
// Text view, what a run in STARLIMS came to, and the test script a plan names.
import { test } from "bun:test";
import { parsePlan } from "../src/view/plan/model";
import { planHash, testsHash } from "../src/view/plan/assist";
import { inApp, type RunningApp } from "./runningApp";

const LEVELS = `{
  "version": 1,
  "title": "Check the levels",
  "groups": [],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "step", "text": "Read the gauge" },
    { "id": "n3", "kind": "decision", "text": "Is it dry?" },
    { "id": "n4", "kind": "step", "text": "Mark it",   "notes": "In red." },
    { "id": "n5", "kind": "step", "text": "Write its line" },
    { "id": "n6", "kind": "end", "text": "End" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3" },
    { "from": "n3", "to": "n4", "label": "yes" },
    { "from": "n3", "to": "n5", "label": "no" },
    { "from": "n4",   "to": "n5" },
    { "from": "n5", "to": "n6" }
  ]
}
`;
const PLAN = "design/Levels.plan.json";
/** The plan with something put in behind its arrows. */
const and = (more: string) => LEVELS.replace(/\n}\n$/, () => `,\n${more}\n}\n`);
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");
/** The day it is. The app writes that of Greenwich, and should write that of this computer (R41): then the first one goes. */
const today = () => [new Date().toISOString().slice(0, 10), new Date().toLocaleDateString("sv")];

test("a test case written beside the chart is kept with its lines, and a run that failed stands with it until the chart is another", inApp({ files: { [PLAN]: LEVELS }, size: { width: 1440, height: 1300 } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down", "down", "down", "down");
	await chosen(app, "Mark it, step");
	await app.click("TESTS");
	await app.click("Quickly write a test case right here in the sidebar");
	await app.sees('textbox "Test name" (HAS THE KEYBOARD)');
	await app.type('The "North" gauge');
	await app.choose("JourneyNone", "#1 · Mark it — End");
	await app.click("GivenStarting conditions (one per line)");
	await app.type("The gauge reads 0\nIt froze: \\");
	await app.click("ExpectWhat should happen");
	await app.type("It is marked");
	await app.click("Save test");
	const written = String.raw`{ "id": "t1", "title": "The \"North\" gauge", "node": "n4", "journey": 1, "given": "The gauge reads 0\nIt froze: \\", "expect": "It is marked" }`;
	await app.keys("mod+s");
	await app.saved(PLAN, and(`  "tests": [\n    ${written}\n  ]`));
	await app.click('The "North" gauge');
	await app.click("[placeholder^='Optional STARLIMS run note']");
	await app.type("W-03 used");
	// It may be another day when it is pressed than when that is looked at.
	const days = today();
	await app.click("Failed");
	days.push(...today());
	await app.keys("mod+s");
	const run = (day: string) => `"lastRun": {"at":"${day}","result":"failed","note":"W-03 used","planHash":"${planHash(parsePlan(LEVELS).plan!)}"}`;
	await app.saved(PLAN, (text) => days.some((day) => text === and(`  "tests": [\n    ${written.replace(/ }$/, `, ${run(day)} }`)}\n  ]`)));
	const [, day] = /"at":"([^"]*)"/.exec(app.disk(PLAN))!;
	const words = "[aria-label='Selected step']";
	await app.sees(`Failed\n${day}\nW-03 used`, words);
	await app.click('.graph-canvas [aria-label^="Write its line"]');
	await app.keys("f2");
	await app.type("Write two lines");
	await app.keys("enter");
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.sees(`Failed\n${day}\nStale\nW-03 used`, words);
}));

test("the test script a plan names is opened from the plan, and is out of date when the chart says something else", inApp({
	files: { [PLAN]: and(`  "built": {"units":[],"nodes":{},"tests":{"script":"src/Tests/LevelsTests.ssl","hash":"${testsHash(parsePlan(LEVELS).plan!)}"}}`), "src/Tests/LevelsTests.ssl": "/* Tests of the levels;\n", "src/LevelsTests.ssl": "/* Another of that name;\n" },
	size: { width: 1440, height: 1300 },
}, async (app) => {
	await app.chart(PLAN);
	await app.click("TESTS");
	const tests = "[aria-label='Plan tests']";
	/** What is said of the script beside the chart, where it stands when no step is chosen. */
	const said = async (more: "" | " Out of date") => {
		await app.keys("escape");
		await app.sees(`button "LevelsTests.ssl${more}"`, tests);
	};
	await said("");
	// Where a step stands says nothing. The words on an arrow do, and those of a step.
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.keys("shift+left", "mod+s");
	await app.saved(PLAN, (text) => text.includes('"offset": {"x":-12,"y":0}'));
	await said("");
	await app.click('.graph-canvas [aria-label^="Is it dry?"]');
	await app.keys("e", "f2");
	await app.sees('textbox "The label of this way out" (= "yes", HAS THE KEYBOARD)');
	await app.type("nearly");
	// From an arrow it is one step back to what it leads out of, and one more to the plan.
	await app.keys("enter", "escape");
	await said(" Out of date");
	await app.keys("mod+z", "escape");
	await said("");
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.keys("f2");
	await app.type("Mark it red");
	await app.keys("enter");
	await said(" Out of date");
	await app.click("Open src/Tests/LevelsTests.ssl");
	await app.until("the script is open", async () => (await app.keyboard()) === "the code editor");
	await app.sees("Tests of the levels");
}));

test("a case is built by following the branches in the text of a plan, and says by itself what is given and where it ends", inApp({ files: { [PLAN]: LEVELS }, size: { width: 1440, height: 1300 } }, async (app) => {
	await app.chart(PLAN);
	await app.click("Text");
	await app.click('Build a test case for "Is it dry?"');
	const form = "[aria-label='Build a test case']";
	await app.sees("Matches 2 journeys", form);
	await app.sees('button "Save test" (disabled)', form);
	await app.click('Click to choose "yes" for your test scenario');
	await app.sees("Matches Journey #1", form);
	await app.click("GivenStarting conditions");
	await app.toEnd();
	await app.keys("enter");
	await app.type("- A week without rain");
	// Another answer takes the place of the first, and leaves what was written by hand.
	await app.click('Click to choose "no" for your test scenario');
	await app.sees("Matches Journey #2", form);
	await app.click("Test name");
	await app.type("Water stands in it");
	await app.click("Save test");
	await app.keys("mod+s");
	await app.saved(PLAN, and(`  "tests": [\n    { "id": "t1", "title": "Water stands in it", "node": "n3", "journey": 2, "given": "- Read the gauge (Is it dry?): no\\n- A week without rain", "expect": "End" }\n  ]`));
	await app.sees(/Water stands in it\n.*Is it dry\?.*\n.*Journey #2/, "[aria-label='Business test cases']");
}));
