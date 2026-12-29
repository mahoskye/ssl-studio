// The flow chart of a plan, in the running app, worked on with the mouse: steps that are moved, arrows that are drawn and
// shapes that are dropped, with what the file then says; and the chart nearer and farther.
import { expect, test } from "bun:test";
import type { Point } from "../tools/workday/browser";
import { but, inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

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
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");
/** Something of the chart, found by how what a screen reader says of it begins: a step, or `way("A", "B")`, an arrow. */
const named = (words: string) => `[...document.querySelectorAll(".graph-canvas [aria-label]")].find((it) => it.getAttribute("aria-label").startsWith(${JSON.stringify(words)}))`;
const way = (from: string, to: string) => `Way out of "${from}" to "${to}"`;
const middle = (app: RunningApp, element: string) => app.measure<Point>(`(() => { const it = ${element}, line = it.querySelector(".g-edge"); if (line) return ((p) => ({ x: p.x, y: p.y }))(line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM())); const box = it.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
/** Where an arrow is drawn: its two ends in the window, and the whole of its line. */
const arrow = (app: RunningApp, from: string, to: string) =>
	app.measure<{ start: Point; end: Point; line: string }>(`(() => { const line = ${named(way(from, to))}.querySelector(".g-edge"); const at = (length) => { const p = line.getPointAtLength(length).matrixTransform(line.getScreenCTM()); return { x: Math.round(p.x), y: Math.round(p.y) }; }; return { start: at(0), end: at(line.getTotalLength()), line: line.getAttribute("d") }; })()`);
/** The plus signs of a step or an arrow, which are there while the pointer is on it: on the way out of it, and beside it. */
const plus = async (app: RunningApp, words: string, which = 0) => {
	await app.hover(await middle(app, named(words)));
	return middle(app, `${named(words)}.querySelectorAll(".plan-port")[${which}].querySelector("circle:last-of-type")`);
};

test("a step moved with the mouse takes the ends of its own arrows along and is where it was left, until it is put back", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	const arrows = async () => [await arrow(app, "Is it dry?", "Mark it"), await arrow(app, "Mark it", "Write its line"), await arrow(app, "Is it dry?", "Write its line"), await arrow(app, "Write its line", "End")] as const;
	const [into, out, ...others] = await arrows();
	const step = await middle(app, named("Mark it"));
	await app.drag(step, { x: step.x - 121, y: step.y + 34 });
	await chosen(app, "Mark it, step");
	const [intoNow, outNow, ...othersNow] = await arrows();
	// It goes from dot to dot, 12 apart. The other end of each arrow stays, and so does every other arrow.
	expect([intoNow.start, intoNow.end]).toEqual([into.start, { x: into.end.x - 120, y: into.end.y + 36 }]);
	expect([outNow.start, outNow.end.y]).toEqual([{ x: out.start.x - 120, y: out.start.y + 36 }, out.end.y]);
	expect(othersNow.map((it) => it.line)).toEqual(others.map((it) => it.line));
	const there = (x: number, y: number) => but(LEVELS, [`"notes": "In red."`, `"notes": "In red.", "offset": {"x":${x},"y":${y}}`]);
	await app.keys("mod+s");
	await app.saved(PLAN, there(-120, 36));
	await app.keys("shift+left", "shift+up", "shift+up", "mod+s");
	await app.saved(PLAN, there(-132, 12));
	await app.keys("mod+z", "mod+s");
	await app.saved(PLAN, there(-132, 24));
	// Another one that is moved stays where it is when the first is put back.
	await app.click('.graph-canvas [aria-label^="Write its line"]');
	await app.keys("shift+right");
	await app.click('.graph-canvas [aria-label^="Mark it"]');
	await app.keys("r", "mod+s");
	await app.saved(PLAN, but(LEVELS, [`"text": "Write its line"`, `"text": "Write its line", "offset": {"x":12,"y":0}`]));
	await app.click('.graph-canvas [aria-label^="Write its line"]');
	await app.keys("r", "mod+s");
	await app.saved(PLAN, LEVELS);
	expect((await arrows()).map((it) => it.line)).toEqual([into, out, ...others].map((it) => it.line));
}));

test("the plus signs of a chart add a step where they are, and one dragged to another step draws an arrow", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	const name = async (words: string) => {
		await app.sees('textbox "The node\'s words" (= "New step", HAS THE KEYBOARD)');
		await app.type(words);
		await app.keys("enter");
		await chosen(app, `${words}, step`);
	};
	await app.click(await plus(app, way("Is it dry?", "Write its line")));
	await name("Look again");
	await app.click(await plus(app, "Read the gauge"));
	await name("Dry the glass");
	// The one beside a step makes a question of it: what led on from it is its yes.
	await app.click(await plus(app, "Mark it", 1));
	await app.sees('textbox "The node\'s words" (= "New step", HAS THE KEYBOARD)');
	await app.type("Tell the office");
	await app.keys("enter");
	await app.sees('textbox "The label of this way out" (= "no", HAS THE KEYBOARD)');
	await app.keys("enter");
	await chosen(app, "Tell the office, step");
	await app.drag(await plus(app, "Tell the office"), await middle(app, named("Read the gauge")));
	await chosen(app, way("Tell the office", "Read the gauge"));
	// One that is drawn from a question asks for its word.
	await app.drag(await plus(app, "Is it dry?"), await middle(app, named("Read the gauge")));
	await app.sees('textbox "The label of this way out" (= "option 3", HAS THE KEYBOARD)');
	await app.type("not sure");
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS,
		[`"n4", "kind": "step"`, `"n4", "kind": "decision"`],
		[`"text": "End" }`, `"text": "End" },\n    { "id": "n7", "kind": "step", "text": "Look again" },\n    { "id": "n8", "kind": "step", "text": "Dry the glass" },\n    { "id": "n9", "kind": "step", "text": "Tell the office" }`],
		[`{ "from": "n2", "to": "n3" }`, `{ "from": "n8", "to": "n3" }`],
		[`{ "from": "n3", "to": "n5", "label": "no" }`, `{ "from": "n3", "to": "n7", "label": "no" },\n    { "from": "n7", "to": "n5" }`],
		[`{ "from": "n4",   "to": "n5" }`, `{ "from": "n4",   "to": "n5",   "label": "yes" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6" },\n    { "from": "n2", "to": "n8" },\n    { "from": "n4", "to": "n9", "label": "no" },\n    { "from": "n9", "to": "n2" },\n    { "from": "n3", "to": "n2", "label": "not sure" }`]));
}));

test("a shape dropped on an arrow and a script dropped on a step land there, and a file that is no step lands nowhere", inApp({ files: { ...WELLS, [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.drag("Decision", await middle(app, named(way("Read the gauge", "Is it dry?"))), ".plan-edge.drop-target");
	await app.sees('textbox "The node\'s words" (= "Decision?", HAS THE KEYBOARD)');
	await app.type("Is it frozen?");
	await app.keys("enter");
	await app.click("Explorer");
	const row = async (name: string) => {
		await app.sees(`treeitem "${name}"`, "[data-panel=explorer]");
		return /^\[(\d+)\] treeitem/m.exec((await app.look("[data-panel=explorer] [role=tree]")).split("\n").find((line) => line.includes(`treeitem "${name}"`))!)![1]!;
	};
	await app.click(await row("src"));
	await app.click(await row("Wells"));
	await app.drag(await row("Depths.ssl"), await middle(app, named("Mark it")), ".plan-node.drop-target");
	await chosen(app, "Wells.Depths, call");
	await app.drag(await row("AGENTS.md"), await middle(app, named("Mark it")), ".plan-node.drop-target");
	await app.sees("Only a script or a data source can be a step of a chart, and AGENTS.md is neither.");
	await chosen(app, "Wells.Depths, call");
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS,
		[`"text": "End" }`, `"text": "End" },\n    { "id": "n7", "kind": "decision", "text": "Is it frozen?" },\n    { "id": "n8", "kind": "call", "text": "Wells.Depths", "ref": "Wells.Depths" }`],
		[`{ "from": "n2", "to": "n3" }`, `{ "from": "n2", "to": "n7" },\n    { "from": "n7", "to": "n3" }`],
		[`{ "from": "n4",   "to": "n5" }`, `{ "from": "n8", "to": "n5" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6" },\n    { "from": "n4", "to": "n8" }`]));
}));

test("a chart is brought nearer about the pointer, looked over with its map, found as it was left, and put whole into the window", inApp({ files: { [PLAN]: LEVELS, "AGENTS.md": "# Levels\n" }, size: { width: 1100, height: 520 } }, async (app) => {
	await app.chart(PLAN);
	const scale = async () => Number(/Zoom (\d+)%/.exec(await app.look(".plan-float-controls"))![1]);
	const inSight = (words: string) => app.measure<boolean>(`(() => { const it = ${named(words)}.getBoundingClientRect(), all = document.querySelector(".graph-canvas").getBoundingClientRect(); return it.top >= all.top && it.bottom <= all.bottom && it.left >= all.left && it.right <= all.right; })()`);
	const near = (a: Point, b: Point) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(2);
	const mapped = () => app.measure<boolean>(`Boolean(document.querySelector(".picture-map"))`);
	// It opens at a size that can be read, though its end is not in sight. The key puts all of it in.
	const readable = await scale();
	expect([await inSight("Start"), await inSight("End"), await mapped()]).toEqual([true, false, true]);
	await app.keys("0");
	const [whole, start] = [await scale(), await middle(app, named("Start"))];
	expect(whole).toBeLessThan(readable);
	expect([await inSight("Start"), await inSight("End"), await mapped()]).toEqual([true, true, false]);
	for (let notch = 0; notch < 6; notch++) await app.wheel(-120, start);
	near(await middle(app, named("Start")), start);
	const nearer = await scale();
	expect(Math.abs(nearer - whole * 1.1 ** 6)).toBeLessThan(2);
	expect(await inSight("End")).toBe(false);
	// The map shows what is out of sight, and a press on it goes there.
	const map = await app.measure<Point>(`(() => { const map = document.querySelector(".picture-map").getBoundingClientRect(); return { x: map.x + map.width / 2, y: map.bottom - 4 }; })()`);
	await app.click(map);
	expect([await inSight("End"), await inSight("Start"), await scale()]).toEqual([true, false, nearer]);
	// What is seen then has the place that was pressed in its middle, at any scale.
	near(await middle(app, `document.querySelector(".mm-view")`), map);
	const end = await middle(app, named("End"));
	await app.open("AGENTS.md");
	await app.keys("mod+w");
	await app.sees("Check the levels");
	near(await middle(app, named("End")), end);
	// The keyboard brings the step it goes to into sight.
	await app.keys("down");
	await chosen(app, "Start, start");
	expect([await inSight("Start"), await scale()]).toEqual([true, nearer]);
	await app.keys("0");
	expect([await inSight("End"), await scale()]).toEqual([false, readable]);
	await app.keys("0");
	expect([await inSight("Start"), await inSight("End"), await scale()]).toEqual([true, true, whole]);
	// Whole as it was left, and not at the size it opened with.
	await app.open("AGENTS.md");
	await app.keys("mod+w");
	await app.sees("Check the levels");
	expect([await inSight("Start"), await inSight("End"), await scale()]).toEqual([true, true, whole]);
	expect(app.disk(PLAN)).toBe(LEVELS);
}));
