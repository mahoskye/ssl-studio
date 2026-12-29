// The flow chart of a plan, in the running app, worked on with the keyboard: every key ends in a line of the file, and
// only in the lines it is about.
import { expect, test } from "bun:test";
import { but, DOUBLE, inApp, type RunningApp, SHIFT } from "./runningApp";

/** A plan as a person left it: spaced unevenly in places, which no change elsewhere may tidy up. */
const LEVELS = `{
  "version": 1,
  "title": "Check the levels",
  "groups": [ { "id": "g1", "name": "Reading" } ],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "step", "text": "Read the gauge", "group": "g1" },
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
/** Another, with a step of the number that one of the first has as well. */
const NORTH = `{
  "version": 1,
  "title": "North",
  "groups": [],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n4", "kind": "step", "text": "Clear the snow" },
    { "id": "n6", "kind": "end", "text": "End" }
  ],
  "edges": [
    { "from": "n1", "to": "n4" },
    { "from": "n4",  "to": "n6" }
  ]
}
`;
const PLAN = "design/Levels.plan.json";
/** What the chart says is chosen, as a screen reader hears it. */
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");

test("a step is added, branched and renamed with the keys, and the file has those lines changed and its line ends kept", inApp({ files: { [PLAN]: LEVELS.replaceAll("\n", "\r\n") } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down", "down", "down", "down");
	await chosen(app, "Mark it, step");
	await app.keys("enter");
	await app.sees('textbox "The node\'s words" (= "New step", HAS THE KEYBOARD)');
	await app.type('Call "North"');
	await app.keys("enter");
	await chosen(app, 'Call "North", step');
	await app.keys("up", "f2");
	await app.sees('textbox "The node\'s words" (= "Mark it", HAS THE KEYBOARD)');
	await app.type("Paint it red");
	await app.keys("enter");
	await chosen(app, "Paint it red, step");
	await app.keys("up");
	await chosen(app, "Is it dry?, decision");
	await app.keys("b");
	await app.sees('textbox "The node\'s words" (= "New step", HAS THE KEYBOARD)');
	await app.type("Wait a day");
	await app.keys("enter");
	await app.sees('textbox "The label of this way out" (= "option 3", HAS THE KEYBOARD)');
	await app.type("ice");
	await app.keys("enter", "up");
	await chosen(app, "Is it dry?, decision");
	await app.keys("e", "e", "e");
	await chosen(app, 'Way out of "Is it dry?" to "Wait a day", labelled ice');
	await app.keys("f2");
	await app.sees('textbox "The label of this way out" (= "ice", HAS THE KEYBOARD)');
	await app.type("frozen");
	await app.keys("enter", "mod+s");
	const wanted = but(LEVELS,
		[`"text": "Mark it",   `, `"text": "Paint it red",   `],
		[`{ "id": "n6", "kind": "end", "text": "End" }`, `{ "id": "n6", "kind": "end", "text": "End" },\n    { "id": "n7", "kind": "step", "text": "Call \\"North\\"" },\n    { "id": "n8", "kind": "step", "text": "Wait a day" }`],
		[`{ "from": "n4",   "to": "n5" }`, `{ "from": "n7", "to": "n5" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6" },\n    { "from": "n4", "to": "n7" },\n    { "from": "n3", "to": "n8", "label": "frozen" }`]);
	await app.saved(PLAN, wanted.replaceAll("\n", "\r\n"));
	expect((await app.front()).notices).toEqual([]);
}));

test("a step taken out of a chain leaves the chain whole, and undo and redo go back over it with the step chosen", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down", "down");
	await chosen(app, "Read the gauge, step");
	await app.keys("delete", "mod+s");
	// The stage it was alone in goes with it.
	const without = but(LEVELS,
		[`[ { "id": "g1", "name": "Reading" } ]`, "[]"],
		[`    { "id": "n2", "kind": "step", "text": "Read the gauge", "group": "g1" },\n`, ""],
		[`    { "from": "n1", "to": "n2" },\n    { "from": "n2", "to": "n3" },\n`, ""],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6" },\n    { "from": "n1", "to": "n3" }`]);
	await app.saved(PLAN, without);
	await chosen(app, "Start, start");
	await app.keys("mod+z");
	await chosen(app, "Read the gauge, step");
	await app.keys("mod+s");
	await app.saved(PLAN, LEVELS);
	await app.keys("mod+y");
	await chosen(app, "Start, start");
	await app.keys("mod+s");
	await app.saved(PLAN, without);
	await app.seesNo("Read the gauge", ".graph-canvas");
	await app.keys("mod+z", "down", "down");
	await chosen(app, "Mark it, step");
	// Two ways lead past this one already: no second arrow is drawn beside the one there is.
	await app.keys("delete", "mod+s");
	await app.saved(PLAN, but(LEVELS, [`    { "id": "n4", "kind": "step", "text": "Mark it",   "notes": "In red." },\n`, ""], [`    { "from": "n3", "to": "n4", "label": "yes" },\n`, ""], [`    { "from": "n4",   "to": "n5" },\n`, ""]));
	await chosen(app, "Is it dry?, decision");
}));

test("steps copied from one plan into another come with the arrow between them, under numbers new to it, and are one undo", inApp({ files: { [PLAN]: LEVELS, "design/North.v2.plan.json": NORTH } }, async (app) => {
	await app.chart(PLAN);
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.click('.graph-canvas [aria-label^="Write its line"]', SHIFT);
	await app.sees("one of 2", "[aria-label='Selected step']");
	await app.keys("mod+c");
	await app.chart("design/North.v2.plan.json");
	await app.keys("mod+v");
	await chosen(app, "Mark it, step");
	await app.keys("mod+s");
	await app.saved("design/North.v2.plan.json", but(NORTH,
		[`"text": "End" }`, `"text": "End" },\n    { "id": "n7", "kind": "step", "text": "Mark it", "notes": "In red." },\n    { "id": "n8", "kind": "step", "text": "Write its line" }`],
		[`{ "from": "n4",  "to": "n6" }`, `{ "from": "n4",  "to": "n6" },\n    { "from": "n7", "to": "n8" }`]));
	await app.keys("mod+z", "mod+s");
	await app.saved("design/North.v2.plan.json", NORTH);
	expect(app.disk(PLAN)).toBe(LEVELS);
}));

test("two steps chosen together are put into a new stage, which is renamed on the chart, and then left by one of them", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.click('.graph-canvas [aria-label^="Write its line"]', SHIFT);
	await app.click("Stage: Groups the selected step into a named stage phase on the chart.");
	await app.sees("Stage for these 2 steps");
	await app.type("Reading, again");
	await app.keys("enter", "mod+s");
	await chosen(app, "Write its line, step");
	const put: [string, string][] = [
		[`"name": "Reading" } ]`, `"name": "Reading" },{ "id": "g2", "name": "Reading, again" } ]`],
		[`"text": "Mark it",`, `"text": "Mark it", "group": "g2",`],
		[`"text": "Write its line" }`, `"text": "Write its line", "group": "g2" }`],
	];
	await app.saved(PLAN, but(LEVELS, ...put));
	await app.keys("escape");
	await app.click(await app.measure<{ x: number; y: number }>(`(() => { const name = [...document.querySelectorAll(".plan-group-header")].find((stage) => stage.textContent.includes("Reading, again")).getBoundingClientRect(); return { x: name.x + name.width / 2, y: name.y + name.height / 2 }; })()`), DOUBLE);
	await app.sees("Rename stage");
	await app.keys("mod+a");
	await app.type("Marking");
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS, ...put).replace("Reading, again", "Marking"));
	// The name of a stage there is puts the step into that one.
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.click("[list=plan-palette-groups]");
	await app.keys("mod+a");
	await app.type("Reading");
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS, ...put).replace("Reading, again", "Marking").replace(`"Mark it", "group": "g2"`, `"Mark it", "group": "g1"`));
}));

test("the chart and the text of a plan stand at the same step, and a text that cannot be read is said and mended without loss", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("mod+f");
	await app.type("line");
	await app.sees(/option .*Write its line/);
	await app.keys("enter");
	await chosen(app, "Write its line, step");
	await app.click("Source");
	await app.sees("Line 10, column");
	await app.until("the text has the keyboard", async () => (await app.keyboard()) === "the code editor");
	// A comma too few, as a hand leaves it.
	await app.keys("up", "end", "backspace");
	await app.click("Chart");
	await app.sees(/This plan's text cannot be read as a chart\.\nNot valid JSON: /);
	await app.click("Fix it in the source");
	// At the place that is meant, and ready for the hand.
	await app.until("the text has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("mod+z");
	await app.click("Chart");
	await chosen(app, "Mark it, step");
	await app.seesNo("unsaved changes");
	expect(app.disk(PLAN)).toBe(LEVELS);
}));

test("in a plan written on one line the arrows go from step to step, and a change leaves the step chosen and the line one", inApp({ files: { [PLAN]: JSON.stringify(JSON.parse(LEVELS)) } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down");
	await chosen(app, "Start, start");
	await app.keys("down");
	await chosen(app, "Read the gauge, step");
	await app.keys("down", "down");
	await chosen(app, "Mark it, step");
	await app.keys("up", "f2");
	await app.sees('textbox "The node\'s words" (= "Is it dry?", HAS THE KEYBOARD)');
	await app.type("Is it frozen?");
	await app.keys("enter");
	await chosen(app, "Is it frozen?, decision");
	await app.click('.graph-canvas [aria-label^="End"]');
	await chosen(app, "End, end");
	await app.keys("escape", "down");
	await chosen(app, "Start, start");
	await app.keys("mod+s");
	await app.saved(PLAN, JSON.stringify(JSON.parse(LEVELS)).replace("Is it dry?", "Is it frozen?"));
}));

test("keys that come before the chart is drawn anew are not lost: an arrow goes on from the step that came back, and words into the box of a new one", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down", "down", "delete");
	await app.seesNo("Read the gauge", ".graph-canvas");
	await app.quickly("mod+z", "down");
	await chosen(app, "Is it dry?, decision");
	// The keys after an arrow that waits wait with it, also those for the box that one of them opens.
	await app.keys("up", "delete");
	await app.seesNo("Read the gauge", ".graph-canvas");
	await app.quickly("mod+z", "down", "down", "f2", "d", "u", "g", "enter");
	await chosen(app, "dug, step");
	await app.quickly("enter", "f", "i", "l", "l");
	await app.sees('textbox "The node\'s words" (= "fill", HAS THE KEYBOARD)');
	expect(await app.measure<boolean>(`(() => { const box = document.activeElement.getBoundingClientRect(), step = document.querySelector('.graph-canvas [aria-label^="New step"]').getBoundingClientRect(); return getComputedStyle(document.activeElement).opacity === "1" && box.bottom > step.top && box.top < step.bottom; })()`)).toBe(true);
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS,
		[`"text": "Mark it",`, `"text": "dug",`],
		[`"text": "End" }`, `"text": "End" },\n    { "id": "n7", "kind": "step", "text": "fill" }`],
		[`{ "from": "n4",   "to": "n5" }`, `{ "from": "n7", "to": "n5" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6" },\n    { "from": "n4", "to": "n7" }`]));
}));

test("a search result in a plan on one line chooses its step in the chart, or its arrow", inApp({ files: { [PLAN]: JSON.stringify(JSON.parse(LEVELS)) } }, async (app) => {
	await app.chart(PLAN);
	for (const [words, is, named] of [
		["In red", "Mark it, step", "Step › Mark it"],
		['"label":"no"', 'Way out of "Is it dry?" to "Write its line", labelled no', "Edge › Is it dry? -> Write its line"],
		["Write its", "Write its line, step", "Step › Write its line"],
	] as const) {
		await app.keys("mod+shift+f", "mod+a");
		await app.type(words);
		await app.sees("1 result in 1 file");
		await app.sees(words, "[aria-label='Search results']");
		// The list names the step it is in, too, though the whole plan is one line.
		await app.until(`the result is named ${named}`, async () => (await app.measure<string>(`document.querySelector(".search-results .hit")?.title ?? "nothing"`)).endsWith(`\n${named}`));
		await app.click(await app.in("[aria-label='Search results']", "1 "));
		await chosen(app, is);
	}
}));

test("beside the chart the start that is chosen is named, with a cross that goes back to what is said of the plan", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.keys("down");
	await app.sees("Selected start");
	await app.click("Close selected start");
	await app.seesNo("Selected start");
	await app.click('.graph-canvas [aria-label^="End"]');
	await app.sees("Selected end");
	await app.click("Close selected end");
	await app.seesNo("Selected end");
}));
