// The stages of a chart in the running app: which of two that lead into each other stands first, and what of that is in
// the file when steps are moved by hand and put back.
import { expect, test } from "bun:test";
import type { Point } from "../tools/workday/browser";
import { but, inApp, type RunningApp } from "./runningApp";

/** "The echo" is only come to from "Line by line", and leads back into it by three ways. */
const SOUNDINGS = `{
  "version": 1,
  "title": "Read the soundings",
  "groups": [
    { "id": "g1", "name": "Line by line" },
    { "id": "g2", "name": "The echo" }
  ],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "decision", "text": "Has it an echo?", "group": "g1" },
    { "id": "n3", "kind": "step", "text": "Take the depth", "group": "g1" },
    { "id": "n4", "kind": "step", "text": "Take the tide off", "group": "g1" },
    { "id": "n5", "kind": "step", "text": "Write the sounding", "group": "g1" },
    { "id": "n6", "kind": "decision", "text": "Is the echo clear?", "group": "g2" },
    { "id": "n7", "kind": "decision", "text": "Is it over the last?", "group": "g2" },
    { "id": "n8", "kind": "end", "text": "Done" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3", "label": "no" },
    { "from": "n2", "to": "n6", "label": "yes" },
    { "from": "n3", "to": "n4" },
    { "from": "n4", "to": "n5" },
    { "from": "n6", "to": "n7", "label": "yes" },
    { "from": "n6", "to": "n3", "label": "no" },
    { "from": "n7", "to": "n4", "label": "yes" },
    { "from": "n7", "to": "n5", "label": "no" },
    { "from": "n5", "to": "n8" }
  ]
}
`;
const PLAN = "design/Soundings.plan.json";
const DEPTH = `"text": "Take the depth", "group": "g1"`;
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");
const step = (words: string) => `.graph-canvas [aria-label^="${words}"]`;
/** Where the steps stand, from the first of them on: the picture may be pushed about, and is no other for that. */
const places = (app: RunningApp) =>
	app.measure<Record<string, Point>>(`(() => {
		const all = [...document.querySelectorAll(".graph-canvas .plan-node")].map((it) => [it.getAttribute("aria-label").split(",")[0], it.querySelector(".node-shape").getBoundingClientRect()]);
		const from = all.find(([name]) => name === "Has it an echo?")[1];
		return Object.fromEntries(all.map(([name, box]) => [name, { x: Math.round(box.x - from.x), y: Math.round(box.y - from.y) }]));
	})()`);
const echoIsBelow = async (app: RunningApp) => (await places(app))["Is the echo clear?"]!.y > 0;

test("a chart whose first step is moved by hand keeps its stages in their order, and says nothing more once the step is back", inApp({ files: { [PLAN]: SOUNDINGS } }, async (app) => {
	await app.chart(PLAN);
	expect(await echoIsBelow(app)).toBe(true);
	const before = await places(app);
	await app.click(step("Take the depth"));
	await app.keys("shift+left", "shift+left", "mod+s");
	await app.saved(PLAN, but(SOUNDINGS, [DEPTH, `${DEPTH}, "offset": {"x":-24,"y":0}`], [`"to": "n8" }\n  ]`, `"to": "n8" }\n  ],\n  "stagesInOrder": true`]));
	expect(await echoIsBelow(app)).toBe(true);
	await app.keys("r", "mod+s");
	await app.saved(PLAN, SOUNDINGS);
	expect(await places(app)).toEqual(before);
}));

test("in a chart that was arranged without the order of its stages only the step moves that is put back, and Auto-layout brings the order", inApp({ files: { [PLAN]: but(SOUNDINGS, [DEPTH, `${DEPTH}, "offset": {"x":-24,"y":0}`]) } }, async (app) => {
	await app.chart(PLAN);
	expect(await echoIsBelow(app)).toBe(false);
	const { "Take the depth": moved, ...others } = await places(app);
	await app.click(step("Take the depth"));
	await app.keys("r", "mod+s");
	await app.saved(PLAN, but(SOUNDINGS, [`"to": "n8" }\n  ]`, `"to": "n8" }\n  ],\n  "stagesInOrder": false`]));
	await chosen(app, "Take the depth, step");
	const { "Take the depth": back, ...othersNow } = await places(app);
	expect(othersNow).toEqual(others);
	expect(back!.x).toBeGreaterThan(moved!.x);
	await app.click("Auto-layout");
	await app.until("the stages stand in their order", () => echoIsBelow(app));
	await app.seesNo("Auto-layout");
	await app.keys("mod+s");
	await app.saved(PLAN, SOUNDINGS);
}));
