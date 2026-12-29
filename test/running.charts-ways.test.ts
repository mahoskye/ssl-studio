// The ways out of a question in the running app: where a new one leads, what it is called, and what is in the way while
// one is drawn; and the ticket of a plan, chosen from those of the project.
import { expect, test } from "bun:test";
import { but, inApp, RIGHT, type RunningApp } from "./runningApp";

/** Two ends, of which the first is for a gauge that nobody knows. */
const LEVELS = `{
  "version": 1,
  "title": "Check the levels",
  "ticket": "WL-7",
  "groups": [],
  "nodes": [
    { "id": "n1", "kind": "start", "text": "Start" },
    { "id": "n2", "kind": "decision", "text": "Is the gauge known?" },
    { "id": "n3", "kind": "end", "text": "UNKNOWN_GAUGE" },
    { "id": "n4", "kind": "step", "text": "Read the gauge" },
    { "id": "n5", "kind": "decision", "text": "Is it dry?" },
    { "id": "n6", "kind": "step", "text": "Mark it dry" },
    { "id": "n7", "kind": "step", "text": "Take the depth" },
    { "id": "n8", "kind": "step", "text": "Write its line" },
    { "id": "n9", "kind": "end", "text": "Written" }
  ],
  "edges": [
    { "from": "n1", "to": "n2" },
    { "from": "n2", "to": "n3", "label": "no" },
    { "from": "n2", "to": "n4", "label": "yes" },
    { "from": "n4", "to": "n5" },
    { "from": "n5", "to": "n7" },
    { "from": "n5", "to": "n6" },
    { "from": "n6", "to": "n8" },
    { "from": "n7", "to": "n8" },
    { "from": "n8", "to": "n9" }
  ]
}
`;
const PLAN = "design/Levels.plan.json";
/** The same with one more way out of a question, which leads to a step that is open. */
const ICE = but(LEVELS,
	[`"text": "Written" }`, `"text": "Written" },\n    { "id": "n10", "kind": "step", "text": "Break the ice" }`],
	[`{ "from": "n8", "to": "n9" }`, `{ "from": "n8", "to": "n9" },\n    { "from": "n5", "to": "n10", "label": "frozen" }`]);
const chosen = (app: RunningApp, words: string) => app.sees(words, ".plan-live");
const step = (words: string) => `.graph-canvas [aria-label^="${words}"]`;
/** The box is open on a way out, with those words in it. */
const asked = (app: RunningApp, words = "") => app.sees(`textbox "The label of this way out" (${words && `= "${words}", `}HAS THE KEYBOARD)`);

/** The same with a word on both ways out of the last question. */
const NAMED = but(LEVELS, [`{ "from": "n5", "to": "n7" }`, `{ "from": "n5", "to": "n7", "label": "no" }`], [`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6", "label": "yes" }`]);

test("a way out of a question takes its word at one click or key, and a new one ends open until it is led on to where the others meet", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	// Two ways have no word. By the keys the arrows go from one to the other, for each letter begins a word there, E and R as well.
	await app.click(step("Is it dry?"));
	await app.keys("e");
	await chosen(app, 'Way out of "Is it dry?" to "Take the depth", no label yet');
	await app.keys("shift+right");
	await app.sees("{Reset manual wire route}", ".plan-float-bar");
	await app.click("Reset manual wire route");
	await app.seesNo("Reset manual wire route", ".plan-float-bar");
	await app.keys("right");
	await chosen(app, 'Way out of "Is it dry?" to "Mark it dry", no label yet');
	await app.keys("left");
	await chosen(app, 'Way out of "Is it dry?" to "Take the depth", no label yet');
	await app.keys("down");
	await app.type("entirely");
	await asked(app, "entirely");
	await app.keys("enter");
	await chosen(app, 'Way out of "Is it dry?" to "Mark it dry", labelled entirely');
	// The other one gets its own by a click on the place.
	await app.click(".plan-label.missing");
	await asked(app);
	await app.type("no");
	await app.keys("enter");
	await chosen(app, 'Way out of "Is it dry?" to "Take the depth", labelled no');
	await app.sees("Clean", ".plan-topbar");
	// The step of a third one has its words first, then the way, and it leads nowhere until it is told to.
	await app.click(step("Is it dry?"));
	await app.keys("b");
	await app.type("Break the ice");
	await app.keys("enter");
	await asked(app, "yes");
	await app.type("frozen");
	await app.keys("enter");
	await chosen(app, "Break the ice, step");
	await app.sees("1 finding", ".plan-topbar");
	await app.seesNo("Clean", ".plan-topbar");
	await app.keys("c");
	await app.sees("Enter leads on to “Write its line”", ".plan-topbar");
	await app.keys("enter");
	await chosen(app, 'Way out of "Break the ice" to "Write its line"');
	await app.sees("Clean", ".plan-topbar");
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS,
		[`"text": "Written" }`, `"text": "Written" },\n    { "id": "n10", "kind": "step", "text": "Break the ice" }`],
		[`{ "from": "n5", "to": "n7" }`, `{ "from": "n5", "to": "n7", "label": "no" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n6", "label": "entirely" }`],
		[`{ "from": "n8", "to": "n9" }`, `{ "from": "n8", "to": "n9" },\n    { "from": "n5", "to": "n10", "label": "frozen" },\n    { "from": "n10", "to": "n8" }`]));
}));

test("each new way out of a question asks for its word after that of its step, and a step put into an arrow asks for none", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	// Nothing is chosen: which question is meant is not guessed.
	await app.click(step("Read the gauge"));
	await app.keys("escape", "b");
	await app.sees("Select a step or decision to branch from.");
	await app.click(step("Read the gauge"));
	await app.keys("b");
	await app.type("Break the ice");
	await app.keys("enter");
	await asked(app, "no");
	await app.type("frozen");
	await app.keys("enter");
	await chosen(app, "Break the ice, step");
	// The word that it was given stays with Enter.
	await app.click(step("Take the depth"));
	await app.keys("b");
	await app.type("Take it twice");
	await app.keys("enter");
	await asked(app, "no");
	await app.keys("enter");
	await chosen(app, "Take it twice, step");
	await app.click(step("Is it dry?"));
	await app.keys("e", "right", "enter");
	await app.type("Look again");
	await app.keys("enter");
	await chosen(app, "Look again, step");
	expect(await app.keyboard()).toStartWith('application "Plan chart');
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS,
		[`"n4", "kind": "step"`, `"n4", "kind": "decision"`],
		[`"n7", "kind": "step"`, `"n7", "kind": "decision"`],
		[`"text": "Written" }`, `"text": "Written" },\n    { "id": "n10", "kind": "step", "text": "Break the ice" },\n    { "id": "n11", "kind": "step", "text": "Take it twice" },\n    { "id": "n12", "kind": "step", "text": "Look again" }`],
		[`{ "from": "n4", "to": "n5" }`, `{ "from": "n4", "to": "n5", "label": "yes" }`],
		[`{ "from": "n5", "to": "n6" }`, `{ "from": "n5", "to": "n12" },\n    { "from": "n12", "to": "n6" }`],
		[`{ "from": "n7", "to": "n8" }`, `{ "from": "n7", "to": "n8", "label": "yes" }`],
		[`{ "from": "n8", "to": "n9" }`, `{ "from": "n8", "to": "n9" },\n    { "from": "n4", "to": "n10", "label": "frozen" },\n    { "from": "n7", "to": "n11", "label": "no" }`]));
}));

test("the bar of an open step hides neither its question nor the way to it, and leads on to the step that it names", inApp({ files: { [PLAN]: NAMED }, size: { width: 1200, height: 900 } }, async (app) => {
	await app.chart(PLAN);
	const branch = async () => {
		await app.click(step("Is it dry?"));
		await app.keys("b");
		await app.type("Break the ice");
		await app.keys("enter");
		await app.type("frozen");
		await app.keys("enter");
		await app.sees('button "Lead on to “Write its line”"', ".plan-float-bar");
	};
	/** What a click across the question and on the word of the new way comes to, and whether all of the bar is in the picture. */
	const under = () => app.measure<unknown[]>(`(() => {
		const [question, word, chart, bar] = [document.querySelector('.graph-canvas [aria-label^="Is it dry?"] .node-shape'), [...document.querySelectorAll(".plan-label")].find((it) => it.textContent.includes("frozen")), document.querySelector(".graph-canvas"), document.querySelector(".plan-float-bar")].map((it) => it.getBoundingClientRect());
		const at = (box, part) => document.elementFromPoint(box.x + box.width * part, box.y + box.height / 2);
		return [...[0.3, 0.5, 0.7].map((part) => at(question, part)?.closest(".plan-node")?.getAttribute("aria-label").split(",")[0]), at(word, 0.5)?.closest(".plan-label")?.textContent.trim(), bar.left >= chart.left && bar.right <= chart.right];
	})()`);
	const open = ["Is it dry?", "Is it dry?", "Is it dry?", "frozen", true];
	await branch();
	expect(await under()).toEqual(open);
	await app.size(1600, 900);
	expect(await under()).toEqual(open);
	const lit = () => app.measure<string[]>(`[...document.querySelectorAll(".plan-node.drop-target")].map((it) => it.getAttribute("aria-label").split(",")[0])`);
	await app.hover("Lead on to “Write its line”");
	expect(await lit()).toEqual(["Write its line"]);
	await app.click("Lead on to “Write its line”");
	await chosen(app, 'Way out of "Break the ice" to "Write its line"');
	expect(await lit()).toEqual([]);
	await app.keys("mod+s");
	const led = but(NAMED,
		[`"text": "Written" }`, `"text": "Written" },\n    { "id": "n10", "kind": "step", "text": "Break the ice" }`],
		[`{ "from": "n8", "to": "n9" }`, `{ "from": "n8", "to": "n9" },\n    { "from": "n5", "to": "n10", "label": "frozen" },\n    { "from": "n10", "to": "n8" }`]);
	await app.saved(PLAN, led);
	// Where a way leaves the picture, the box for its word stays in it.
	const { word, left, empty } = await app.measure<{ word: { x: number; y: number }; left: number; empty: { x: number; y: number } }>(`(() => {
		const [word, chart] = [[...document.querySelectorAll(".plan-label")].find((it) => it.textContent.includes("frozen")), document.querySelector(".graph-canvas")].map((it) => it.getBoundingClientRect());
		return { word: { x: word.x + word.width / 2, y: word.y + word.height / 2 }, left: chart.left, empty: { x: chart.right - 30, y: chart.top + 30 } };
	})()`);
	await app.drag(empty, { x: empty.x - (word.x - left - 14), y: empty.y });
	await app.click({ x: left + 14, y: word.y });
	await chosen(app, 'Way out of "Is it dry?" to "Break the ice", labelled frozen');
	await app.keys("f2");
	await asked(app, "frozen");
	expect(await app.measure<boolean>(`document.querySelector(".plan-edit").getBoundingClientRect().left >= document.querySelector(".graph-canvas").getBoundingClientRect().left`)).toBe(true);
	await app.keys("escape");
	await app.click(step("Break the ice"));
	await app.keys("e");
	await chosen(app, 'Way out of "Break the ice" to "Write its line"');
	// The same from the menu of the step, in a window with little room.
	await app.keys("delete");
	await app.size(720, 800);
	await app.click(step("Break the ice"), RIGHT);
	await app.click("Lead on to “Write its line”");
	await chosen(app, 'Way out of "Break the ice" to "Write its line"');
	await app.keys("mod+s");
	await app.saved(PLAN, led);
}));

test("nothing lies over the steps while one is being connected, and the one that is clicked is the one it leads to", inApp({ files: { [PLAN]: ICE }, size: { width: 1000, height: 800 } }, async (app) => {
	await app.chart(PLAN);
	// Each of them is open to a click from its upper edge to its lower one, also those at the top of the chart.
	const hidden = () => app.measure<string[]>(`[...document.querySelectorAll(".graph-canvas .plan-node")].filter((step) => {
		const box = step.querySelector(".node-shape").getBoundingClientRect();
		return [box.top + 3, box.top + box.height / 2, box.bottom - 3].some((y) => document.elementFromPoint(box.x + box.width / 2, y)?.closest(".plan-node, .plan-port") === null);
	}).map((step) => step.getAttribute("aria-label"))`);
	await app.keys("0");
	await app.click(step("Break the ice"));
	await app.keys("c");
	await app.sees("Enter leads on to “Write its line”, or click another step", ".plan-topbar");
	await app.seesNo("finding", ".plan-topbar");
	expect(await hidden()).toEqual([]);
	// The line names the step that Enter leads to, also once the arrow keys have gone to another, and that one is lit.
	const lit = () => app.measure<string[]>(`[...document.querySelectorAll(".plan-node.drop-target")].map((it) => it.getAttribute("aria-label").split(",")[0])`);
	expect(await lit()).toEqual(["Write its line"]);
	await app.keys("up");
	const [there] = await lit();
	expect(there).not.toBe("Write its line");
	await app.sees(`Enter leads on to “${there}”, or click another step`, ".plan-topbar");
	// A way without a word is only chosen by a click now, and takes no letter.
	await app.click(".plan-label.missing");
	await app.keys("x");
	expect(await app.keyboard()).toStartWith('application "Plan chart');
	await app.click(step("Is the gauge known?"));
	await chosen(app, 'Way out of "Break the ice" to "Is the gauge known?"');
	await app.seesNo("Enter leads on", ".plan-topbar");
	await app.click(step("Break the ice"));
	await app.keys("c");
	await app.sees("Click the step it leads to, or arrows and Enter", ".plan-topbar");
	// Now that it leads on, its bar would be over it, on the question that it comes from.
	expect(await hidden()).toEqual([]);
	await app.click("Cancel");
	expect(await hidden()).not.toEqual([]);
	await app.sees("Check the levels", ".plan-topbar");
	await app.keys("mod+s");
	await app.saved(PLAN, but(ICE, [`"to": "n10", "label": "frozen" }`, `"to": "n10", "label": "frozen" },\n    { "from": "n10", "to": "n2" }`]));
}));

/** The menu of the chart itself: a press beside its steps. */
const menu = async (app: RunningApp) => {
	await app.click(await app.measure<{ x: number; y: number }>(`(() => { const box = document.querySelector(".graph-canvas").getBoundingClientRect(); return { x: box.left + 12, y: box.top + 12 }; })()`), RIGHT);
	await app.sees("Fit chart to view");
};
const ticket = (key: string, title: string, status: string) => ({ [`docs/tickets/${key}.md`]: `---\nkey: ${key}\nstatus: ${status}\n---\n# ${key}: ${title}\n` });
test("the ticket of a plan is chosen from those of the project where the plan shows it, and is taken off there", inApp({ files: { [PLAN]: LEVELS, ...ticket("WL-8", "Mark dry gauges", "Done"), ...ticket("WL-12", "Read the tide gauge twice", "To Do") } }, async (app) => {
	await app.chart(PLAN);
	await app.click("Text");
	// The one it has is not in the project: the place asks for another.
	await app.click("WL-7");
	await app.sees('option "WL-8 — Mark dry gauges Done docs/tickets/WL-8.md" (selected)', "[role=dialog]");
	await app.type("tide");
	await app.keys("enter");
	await app.sees('button "WL-12" {Open ticket WL-12: Read the tide gauge twice} (HAS THE KEYBOARD)', ".plan-text-header");
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS, [`"WL-7"`, `"WL-12"`]));
	await app.click("Change the ticket");
	await app.type("no ticket");
	await app.keys("enter");
	await app.sees('button "Ticket…" {Choose the ticket this plan is for} (HAS THE KEYBOARD)', ".plan-text-header");
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS, [`  "ticket": "WL-7",\n`, ""]));
	// From the menu of the chart, and from the plan's details beside it.
	await app.click("Chart");
	await menu(app);
	await app.click("Choose a ticket…");
	await app.type("dry");
	await app.keys("enter", "mod+s");
	await app.saved(PLAN, but(LEVELS, [`"WL-7"`, `"WL-8"`]));
	await app.click("Choose the ticket…");
	await app.type("tide");
	await app.keys("enter");
	await app.sees('textbox "Ticket" (= "WL-12"', "[data-panel=palette]");
	await app.keys("mod+s");
	await app.saved(PLAN, but(LEVELS, [`"WL-7"`, `"WL-12"`]));
	expect((await app.front()).notices).toEqual([]);
}));

test("a plan keeps its ticket where the project has none to choose from", inApp({ files: { [PLAN]: LEVELS } }, async (app) => {
	await app.chart(PLAN);
	await app.click("Text");
	await app.click("WL-7");
	await app.sees("This project has no tickets in docs/tickets/ yet, so WL-7 is not there either.");
	expect((await app.front()).dialogs).toEqual([]);
	expect(app.disk(PLAN)).toBe(LEVELS);
	await app.sees('button "WL-7"', ".plan-text-header");
}));

const SNOW = "design/Snow.plan.json";
test("in a locked folder a way out without a word is chosen by a click and by the keys, and nothing asks for its word or offers another ticket", inApp({ files: ticket("WL-7", "Check the levels", "To Do"), beside: { stations: { [SNOW]: LEVELS } } }, async (app) => {
	await app.keys("mod+shift+e");
	await app.click(await app.in("[data-panel=explorer]", "stations"), RIGHT);
	await app.click("Mark as Read-Only");
	await app.in("[data-panel=explorer]", "stations Read-only");
	await app.chart(SNOW);
	const refused = async () => (await app.front()).notices.filter((notice) => notice.includes("Unlock"));
	await app.click(".plan-label.missing");
	await chosen(app, 'Way out of "Is it dry?" to "Take the depth", no label yet');
	expect(await refused()).toEqual([]);
	await app.keys("x");
	expect(await refused()).toEqual([]);
	// No letter begins a word here, so E goes on walking.
	await app.click(step("Is it dry?"));
	await app.keys("e", "e");
	await chosen(app, 'Way out of "Is it dry?" to "Mark it dry", no label yet');
	await app.click("Text");
	await app.sees('button "WL-7" {Open ticket WL-7: Check the levels}', ".plan-text-header");
	await app.seesNo("Change the ticket");
	expect(await refused()).toEqual([]);
}));
