// The tests of a plan, in the running app: a case written in the Palette, one built by following the chart's branches in the
// Text view, what a run in STARLIMS came to, and the test script a plan names.
import { expect, test } from "bun:test";
import { parsePlan } from "../src/view/plan/model";
import { planHash, testsHash } from "../src/view/plan/assist";
import type { Browser } from "../tools/workday/browser";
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
const chart = async (app: RunningApp) => {
	await app.open(PLAN);
	await app.until("the chart has the keyboard", async () => (await app.keyboard()).startsWith('application "Plan chart'));
};
/** Chooses from a list the browser draws itself, which nothing pressed can reach. */
const choose = async (app: RunningApp, what: string, item: string) => expect((await (app as unknown as { browser: Browser }).browser.page<{ error?: string }>("choose", what, item)).error).toBeUndefined();

test("a test case written beside the chart is kept with its lines, and a run that failed stands with it until the chart is another", inApp({ files: { [PLAN]: LEVELS }, size: { width: 1440, height: 1300 } }, async (app) => {
	await chart(app);
	await app.keys("down", "down", "down", "down");
	await chosen(app, "Mark it, step");
	await app.click("TESTS");
	await app.click("Quickly write a test case right here in the sidebar");
	await app.sees('textbox "Test name" (HAS THE KEYBOARD)');
	await app.type('The "North" gauge');
	await choose(app, "JourneyNone", "#1 · Mark it — End");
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
	await app.click("Failed");
	await app.keys("mod+s");
	const run = `"lastRun": {"at":"DAY","result":"failed","note":"W-03 used","planHash":"${planHash(parsePlan(LEVELS).plan!)}"}`;
	await app.saved(PLAN, (text) => text.replace(/"at":"\d{4}-\d\d-\d\d"/, '"at":"DAY"') === and(`  "tests": [\n    ${written.replace(/ }$/, `, ${run} }`)}\n  ]`));
	const words = "[aria-label='Selected step']";
	await app.sees(/Failed\n\d{4}-\d\d-\d\d\nW-03 used/, words);
	await app.click('.graph-canvas [aria-label^="Write its line"]');
	await app.keys("f2");
	await app.type("Write two lines");
	await app.keys("enter");
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.sees(/Failed\n\d{4}-\d\d-\d\d\nStale\nW-03 used/, words);
}));

test("the test script a plan names is opened from the plan, and is out of date when the chart says something else", inApp({
	files: { [PLAN]: and(`  "built": {"units":[],"nodes":{},"tests":{"script":"src/Tests/LevelsTests.ssl","hash":"${testsHash(parsePlan(LEVELS).plan!)}"}}`), "src/Tests/LevelsTests.ssl": "/* Tests of the levels;\n", "src/LevelsTests.ssl": "/* Another of that name;\n" },
	size: { width: 1440, height: 1300 },
}, async (app) => {
	await chart(app);
	await app.click("TESTS");
	await app.sees('button "LevelsTests.ssl"', "[aria-label='Plan tests']");
	await app.seesNo("Out of date", "[aria-label='Plan tests']");
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.keys("f2");
	await app.type("Mark it red");
	await app.keys("enter", "escape");
	await app.sees("Out of date", "[aria-label='Plan tests']");
	await app.click("Open src/Tests/LevelsTests.ssl");
	await app.until("the script is open", async () => (await app.keyboard()) === "the code editor");
	await app.sees("Tests of the levels");
}));

test("a case is built by following the branches in the text of a plan, and says by itself what is given and where it ends", inApp({ files: { [PLAN]: LEVELS }, size: { width: 1440, height: 1300 } }, async (app) => {
	await chart(app);
	await app.click("Text");
	await app.click('Build a test case for "Is it dry?"');
	const form = "[aria-label='Build a test case']";
	await app.sees("Matches 2 journeys", form);
	await app.sees('button "Save test" (disabled)', form);
	await app.click('Click to choose "yes" for your test scenario');
	await app.sees("Matches Journey #1", form);
	await app.click("GivenStarting conditions");
	await app.keys("mod+end", "enter");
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
