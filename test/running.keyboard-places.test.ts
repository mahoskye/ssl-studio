// Where the keyboard is brought back to (ADR 0121), in the running app: the place that a part of the window names for it,
// the next row, or where one was. The walk in `running.keyboard-*.test.ts` asks of everything whether it is anywhere at all.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { inApp, type RunningApp, type SetUp } from "./runningApp";
import { GROUPS } from "./runningKeyboardParts";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

/** What has the keyboard, by the name a screen reader says. */
const has = (app: RunningApp, what: string) => app.until(`the keyboard is on ${what}`, async () => (await app.keyboard()) === what);
/** Pressed as a hand does it, with the button down for a moment. */
const press = (app: RunningApp, what: string) => app.drag(what, what);
/** Pressed, and let go of beside it: the button has the keyboard, and did nothing. */
const goOn = (app: RunningApp, what: string) => app.drag(what, { x: 700, y: 12 });
/** A key goes down as often as is said, the later times because it is held, and up again. */
const hold = async (app: RunningApp, key: "Enter" | " ", times: number) => {
	const which = key === "Enter" ? { key, code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } : { key, code: "Space", windowsVirtualKeyCode: 32, text: " " };
	for (let i = 0; i < times; i++) await app["browser"].send("Input.dispatchKeyEvent", { type: "keyDown", autoRepeat: i > 0, ...which });
	await app["browser"].send("Input.dispatchKeyEvent", { type: "keyUp", ...which });
};
/** The cursor at the start of a line, as with Ctrl+G. */
const goTo = async (app: RunningApp, line: number) => {
	await app.keys("mod+g");
	await app.type(`${line}`);
	await app.keys("enter");
	await app.sees(`Line ${line}, column 1.`);
};
/** A stand-in for opencode: no model is asked. */
const AGENT: SetUp["env"] = { SSL_STUDIO_OPENCODE: JSON.stringify([process.execPath, join(import.meta.dir, "fake-opencode.ts")]) };

test("a tab that is pressed beside Settings, the call graph that is closed and a file that is opened by a key held too long leave one in the script", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await goTo(app, 8);
	await app.keys("mod+,");
	await app.sees("Interface size");
	await press(app, '.virtual-group [role=tab][title*="Weekly.ssl"]');
	await has(app, "the code editor");
	await app.type("a");
	await app.keys("mod+shift+g");
	await app.sees("IsDry", ".graph");
	await press(app, "[aria-label='Close Call graph']");
	await has(app, "the code editor");
	await app.type("b");

	await app.keys("mod+p");
	await app.type("Depths.ssl");
	await app.sees("Depths.ssl", "[role=dialog]");
	await hold(app, "Enter", 6);
	await app.sees("PROCEDURE DepthOf");
	await has(app, "the code editor");
	await app.type("c");
	await app.keys("mod+alt+s");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", `c${DEPTHS}`);
	await app.open("Weekly.ssl");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT.replace("\taAdd(aLines", "ab\taAdd(aLines"));
}));

const EDITS = [{ path: "src/Wells/Depths.ssl", old_text: "nDepth;", new_text: "nDepth, nOld;" }, { path: "src/Reports/Weekly.ssl", old_text: "\taLines := {};", new_text: "\taLines := {};\n\t/* One line for each well;" }];

test("beside the agent one is back in the question, and after a change is kept at the next file: one press more keeps nothing and sends nothing", inApp({ files: WELLS, git: true, settings: { agentModel: "ollama/qwen3:14b" }, env: { ...AGENT, FAKE_EDITS: JSON.stringify(EDITS) } }, async (app) => {
	await app.open("Weekly.ssl");
	await app.click("[aria-label=Agent]");
	await has(app, 'textbox "Question for the agent"');
	// It asks opencode for its models, and is a list of them from then on.
	await press(app, ".agent-model-name");
	await app.until("the list of models has the keyboard", async () => /"Model"/.test(await app.keyboard()));
	await app.click("[aria-label='Question for the agent']");
	await app.type("Read the depths once");
	await app.keys("enter");
	await app.sees("Undo the change in src/Wells/Depths.ssl");
	await app.until("the answer is there", async () => await app.measure<boolean>("Boolean(document.querySelector('.agent-reply-actions'))"));
	await app.click("[aria-label='Question for the agent']");
	await app.type("Which one is dry?");

	await press(app, "[aria-label='Leave out Weekly.ssl']");
	await has(app, 'textbox "Question for the agent"');
	// By the key: the first file is kept, and the key too many is for no other.
	await goOn(app, "[aria-label='Keep the change in src/Wells/Depths.ssl']");
	await hold(app, "Enter", 1);
	await app.seesNo("Keep the change in src/Wells/Depths.ssl");
	await has(app, 'button "Weekly.ssl src/Reports"');
	await hold(app, "Enter", 1);
	await app.sees("Keep the change in src/Reports/Weekly.ssl");
	await goOn(app, "[aria-label='Keep the change in src/Reports/Weekly.ssl']");
	await hold(app, "Enter", 1);
	await app.seesNo("Keep the change in");
	await has(app, 'textbox "Question for the agent"');
	await hold(app, "Enter", 1);
	await app.type(" Say");
	expect(await app.measure<string>("document.querySelector(\"[aria-label='Question for the agent']\").value")).toBe("Which one is dry? Say");
	await app.keys("enter");
	await app.sees("Which one is dry? Say", ".agent");
}));

const LEVELS = `${JSON.stringify({ version: 1, title: "Read the levels", groups: [], nodes: [{ id: "n1", kind: "start", text: "Start" }, { id: "n2", kind: "step", text: "Read the gauge" }, { id: "n3", kind: "end", text: "End" }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }] }, null, 2)}\n`;

test("in the debugger one goes on at the button that starts it again, and at the head of the list whose last row was taken out", inApp(GROUPS.paused!.setUp, async (app) => {
	await app.open("Depths.ssl");
	await app.click("[aria-label^='Run and Debug']");
	await app.click(".debug-run-btn");
	await app.sees("Step Over", ".debug-toolbar");
	await press(app, "[aria-label=Stop]");
	await has(app, 'button "Run & Trace"');
	await press(app, "[aria-label='Remove sWell']");
	await app.seesNo("Remove sWell");
	expect(await app.keyboard()).not.toMatch(/^nothing|Remove/);
}));

test("in Blocks and in the palette one goes on at what was made, and at what stands for the button that is gone", inApp({ files: { ...WELLS, "design/Levels.plan.json": LEVELS }, env: AGENT, size: { width: 1440, height: 1100 } }, async (app) => {
	const theCards = () => app.until("the cards have the keyboard", async () => /^group "Script and procedure workbench/.test(await app.keyboard()));
	await app.open("Depths.ssl");
	await app.click("[aria-label='View of this script'] button:nth-child(2)");
	await app.sees("IsDry", ".blocks-scroll");
	// The card is drawn anew in another place, and its button with it: what was done is taken back by the next key.
	const names = async () => [...new Set((await app.measure<string>("document.querySelector('.blocks-scroll').innerText")).match(/DepthOf|IsDry/g))].join();
	expect(await names()).toBe("DepthOf,IsDry");
	await app.click(".wb-proc.is-draggable .block-head");
	await app.click(".wb-proc.is-draggable [aria-label='Move down']");
	await app.until("the second procedure is the first", async () => (await names()) === "IsDry,DepthOf");
	await theCards();
	await app.keys("mod+z");
	await app.until("they stand as before", async () => (await names()) === "DepthOf,IsDry");

	await app.click("[aria-label='Add to script']");
	await app.click("New Procedure (with doc block)");
	await theCards();
	await app.keys("down");
	await app.seesNo("New Procedure (with doc block)");

	await app.open("Levels.plan.json");
	await app.sees("3 steps");
	if (!(await app.look()).includes("Collapse process shapes")) await app.click("[aria-label^='Palette']");
	await press(app, "[aria-label='Collapse process shapes to top rail']");
	await has(app, 'button "Expand process shapes"');
	await press(app, "[title='Open the Assistant tab']");
	await has(app, 'tab "Assistant"');
}));

test("a change that is not discarded leaves one at its file and one that is staged at the next, where one press more opens nothing, and a file that is closed at the button that opened it", inApp({ files: { ...WELLS, ".opencode/skills/levels/SKILL.md": "---\nname: levels\ndescription: How levels are read\n---\n\nRead them twice.\n" }, git: true, env: AGENT, before: async (folder) => {
	await Bun.write(`${folder}/src/Wells/Depths.ssl`, DEPTHS.replace("metres", "feet"));
	await Bun.write(`${folder}/src/Reports/Weekly.ssl`, REPORT.replace("W-01", "W-02"));
} }, async (app) => {
	const staged = () => app.git("diff", "--cached", "--name-only");
	await app.click("Source control: 2 pending changes");
	await app.hover('[data-panel="git"] [role=option]');
	await press(app, '[data-panel="git"] [aria-label^="Discard the changes to"]');
	await app.click("Cancel");
	await has(app, 'option "Weekly.ssl src/Reports M"');
	await goOn(app, "[aria-label='Stage Weekly.ssl']");
	await hold(app, "Enter", 1);
	await app.until("one is staged", () => staged() === "src/Reports/Weekly.ssl");
	await has(app, 'option "Depths.ssl src/Wells M"');
	await hold(app, "Enter", 1);
	// It is the last one. What the press before this one did is there once this one is done.
	await app.keys("down");
	await has(app, 'option "Depths.ssl src/Wells M"');
	await app.seesNo('tab "Depths.ssl');

	await app.command("Configure Customizations");
	await app.click(".cust-nav-item:nth-child(2)");
	await press(app, ".cust-card-acts button:nth-child(2)");
	await app.sees("Close editor");
	await press(app, "Close editor");
	await has(app, 'button "Edit"');
	expect(staged()).toBe("src/Reports/Weekly.ssl");
}));
