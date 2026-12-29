// Enter or the blank pressed once more right after it led elsewhere (ADR 0121), in the running app. The second press comes
// 200 ms after the first by the time that the page is told, however long this machine takes for what the first one does.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { Hand, pressAt } from "./runningKeyboard";
import { DEPTHS, WELLS } from "./runningProject";

/** What has the keyboard, by the name a screen reader says. */
const has = (app: RunningApp, what: string) => app.until(`the keyboard is on ${what}`, async () => (await app.keyboard()) === what);
/** Pressed, and let go of beside it: the button has the keyboard, and did nothing. */
const goOn = (app: RunningApp, what: string) => app.drag(what, { x: 700, y: 12 });

test("a second press takes no folder, writes in no cell and opens no list again, and the third one does", inApp({ files: WELLS, git: true, before: (_, git) => void git("branch", "snow") }, async (app) => {
	await app.open("Depths.ssl");
	const roots = async () => (await app.look('[data-panel="explorer"]')).match(/"(?:wells|work)"/g)?.join();
	const one = await roots();
	// A folder of the path leads into the box, where Enter takes the folder that is shown.
	await app.command("Add folder to workspace");
	await app.sees("Home", "[role=dialog]");
	await goOn(app, "[role=dialog] nav button:last-child");
	let at = await pressAt(app, "Enter");
	await has(app, 'combobox "Add a folder to the workspace"');
	await app.sees('option "wells"', "[role=dialog]");
	await pressAt(app, "Enter", at + 200);
	await app.sees('option "wells"', "[role=dialog]");
	expect(await roots()).toBe(one);
	await pressAt(app, "Enter", at + 400);
	await app.seesNo("Home", "[role=dialog]");
	await app.until("the folder was added", async () => (await roots()) !== one);

	// Back in the table its first cell has the keyboard, and the blank writes over it.
	await app.open("wells.csv");
	await app.click("Text");
	await goOn(app, "Table");
	at = await pressAt(app, " ");
	await has(app, 'td "W-01"');
	await pressAt(app, " ", at + 200);
	await has(app, 'td "W-01"');
	await pressAt(app, " ", at + 400);
	await app.until("the cell is written in", async () => /^combobox "Well, row 1/.test(await app.keyboard()));
	await app.keys("escape");

	await app.click('[aria-label^="Source control"]');
	await goOn(app, "Click to switch local branch");
	await pressAt(app, "Enter");
	await app.until("the list of branches is there", async () => /^combobox/.test(await app.keyboard()));
	await app.type("snow");
	at = await pressAt(app, "Enter");
	await app.until("the branch is another one", () => app.git("branch", "--show-current") === "snow");
	const button = 'button "snow"';
	await has(app, button);
	await pressAt(app, "Enter", at + 200);
	await has(app, button);
	await pressAt(app, "Enter", at + 400);
	await app.until("the list is there", async () => /^combobox/.test(await app.keyboard()));
	expect(app.disk("registry/wells.csv")).toBe(WELLS["registry/wells.csv"]!);
}));

test("a quick hand loses no key that it means: into the file that was gone to, down the folders, from box to box, and once a second is over", inApp({ files: WELLS, git: true, before: (_, git) => void git("branch", "snow") }, async (app) => {
	// A few letters and Enter open the table, and the next Enter opens its first cell.
	await app.keys("mod+p");
	await app.until("quick open is there", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type("wells.csv");
	await app.sees("wells.csv", "[role=listbox]");
	let at = await pressAt(app, "Enter");
	await has(app, 'td "W-01"');
	await pressAt(app, "Enter", at + 200);
	await app.until("the cell is open", async () => /^combobox "Well, row 1/.test(await app.keyboard()));
	await app.keys("escape");

	await app.click('[data-panel="explorer"] [data-row$="docs"]');
	await app.until("the folder has it", async () => /^treeitem "docs/.test(await app.keyboard()));
	/** The folders that are open, by their names. */
	let open = "";
	const areOpen = (names: RegExp) => app.until(() => `the open folders fit ${names}. They are ${open}`, async () => names.test((open = await app.measure<string>(`[...document.querySelectorAll('[data-panel="explorer"] [data-row][aria-expanded=true]')].map((row) => row.dataset.row.split(/[\\\\/]/).at(-1)).join()`))));
	await areOpen(/\bdocs\b/);
	at = await pressAt(app, "Enter");
	await areOpen(/^(?!.*\bdocs\b)/);
	await pressAt(app, "Enter", at + 200);
	await app.keys("down");
	await pressAt(app, "Enter", at + 400);
	await areOpen(/\bdocs,specs\b/);

	await app.open("Depths.ssl");
	await app.click('[aria-label^="Run and Debug"]');
	await app.sees("Trace replay");
	const ticked = () => app.measure<string>(`[...document.querySelectorAll('[data-panel="debug"] [type=checkbox]')].map((box) => (box.checked ? 1 : 0)).join("")`);
	const was = await ticked();
	await goOn(app, "Rollback writes");
	at = await pressAt(app, " ");
	await app.keys("tab");
	await pressAt(app, " ", at + 200);
	expect([was, await ticked()]).toEqual(["11", "00"]);

	// The button opens its list again once one has seen for a second that it has the keyboard, and not before.
	await app.click('[aria-label^="Source control"]');
	await goOn(app, "Click to switch local branch");
	await pressAt(app, "Enter");
	await app.until("the list of branches is there", async () => /^combobox/.test(await app.keyboard()));
	await app.type("snow");
	await pressAt(app, "Enter");
	await has(app, 'button "snow"');
	await pressAt(app, "Enter", Date.now() + 1100);
	await app.until("the list is there", async () => /^combobox/.test(await app.keyboard()));
}));

test("after a command one writes on where one was: a blank and a new line are not lost, and a question is not sent by a second Enter", inApp({
	files: WELLS, git: true, settings: { agentModel: "ollama/qwen3:14b" }, env: { SSL_STUDIO_OPENCODE: JSON.stringify([process.execPath, `${import.meta.dir}/fake-opencode.ts`]) },
}, async (app) => {
	const written = (box: string) => app.measure<string>(`document.querySelector(${JSON.stringify(box)}).value`);
	/** A command by its words, and 200 ms later the next key. */
	const commandAnd = async (key: "Enter" | " ") => {
		const was = await app.keyboard();
		await app.keys("mod+shift+p");
		await app.until("the palette is open", async () => (await app.keyboard()).startsWith("combobox"));
		await app.type("reset zoom");
		await app.sees("Reset Zoom", "[role=dialog]");
		const at = await pressAt(app, "Enter");
		await has(app, was);
		await pressAt(app, key, at + 200);
		return at;
	};
	const [MESSAGE, SEARCH, QUESTION] = ["[aria-label='Commit message']", "[data-panel=search] [data-autofocus]", "[aria-label='Question for the agent']"];
	await app.click('[aria-label^="Source control"]');
	await app.click(MESSAGE);
	await app.type("Rain");
	await commandAnd(" ");
	await app.type("and snow");
	await commandAnd("Enter");
	await app.type("By day");
	expect(await written(MESSAGE)).toBe("Rain and snow\nBy day");

	await app.keys("mod+shift+f");
	await app.type("Mill");
	await commandAnd(" ");
	await app.type("Lane");
	expect(await written(SEARCH)).toBe("Mill Lane");

	await app.click('[aria-label^="Agent"]');
	await app.click(QUESTION);
	await app.type("How deep");
	await commandAnd(" ");
	await app.type("is W-01");
	const at = await commandAnd("Enter");
	expect(await written(QUESTION)).toBe("How deep is W-01");
	await pressAt(app, "Enter", at + 400);
	await app.until("it is sent", async () => (await written(QUESTION)) === "");
}));

test("Enter pressed twice on \"Delete snapshot…\" in the menu of a row keeps the snapshot", inApp({ files: WELLS }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("PROCEDURE DepthOf");
	for (const letter of ["a", "b"]) {
		await app.type(letter);
		await app.keys("mod+s");
		await app.until(`${letter} is saved`, () => app.disk("src/Wells/Depths.ssl").includes(letter === "a" ? "a/*" : "ab/*"));
	}
	await app.click("History");
	const rows = async () => (await app.look('[data-panel="history"]')).match(/option "/g)?.length;
	await app.until("two are listed", async () => (await rows()) === 2);
	await app.click('[data-panel="history"] [role=option]', { button: "right" });
	await app.keys("end");
	await app.until("the menu is at its end", async () => /Delete snapshot/.test(await app.keyboard()));
	const at = await pressAt(app, "Enter");
	await has(app, 'button "Cancel"');
	await pressAt(app, "Enter", at + 200);
	await app.until("the row has it", async () => /^option/.test(await app.keyboard()));
	expect(await rows()).toBe(2);
}));

const MILL = { ...WELLS, "docs/mill.md": "# The mill\n\nMill of the river gauge.\n", "docs/snow.md": "Mill hut, snow course.\n" };

test("after a result is dismissed the next one has the keyboard, and the second press does not bring the first back", inApp({ files: MILL }, async (app) => {
	await app.keys("mod+shift+f");
	await app.type("Mill");
	await app.keys("enter");
	const results = async () => (await app.look('[data-panel="search"]')).match(/(?<=treeitem ")\w+\.\w+/g)?.join();
	await app.until("four files are listed", async () => (await results()) === "mill.md,snow.md,wells.csv,seed.sql");
	// Tab leads from the row to its buttons, which show then.
	await app.measure(`["[role=treeitem]", '[aria-label="Dismiss docs/mill.md from results"]'].forEach((each) => document.querySelector('[data-panel="search"] ' + each).focus())`);
	await has(app, 'button "Dismiss docs/mill.md from results"');
	const at = await pressAt(app, "Enter");
	await app.until("three are left", async () => (await results()) === "snow.md,wells.csv,seed.sql");
	await app.until("the next one has it", async () => /^treeitem "snow\.md/.test(await app.keyboard()));
	await pressAt(app, "Enter", at + 200);
	expect(await results()).toBe("snow.md,wells.csv,seed.sql");
	await app.until("it has it still", async () => /^treeitem "snow\.md/.test(await app.keyboard()));
}));

test("a file that is staged by the mouse leaves the keyboard to the next file, and the first Enter shows that one", inApp({ files: WELLS, git: true, before: async (folder) => void (await Promise.all(["AGENTS.md", "docs/specs/weekly-list.md", "src/Wells/Depths.ssl"].map(async (path) => Bun.write(`${folder}/${path}`, `${await Bun.file(`${folder}/${path}`).text()}\n`)))) }, async (app) => {
	await app.click('[aria-label^="Source control"]');
	await app.hover("weekly-list.md");
	await app.click("Stage weekly-list.md");
	await app.until("it is staged", () => app.git("diff", "--cached", "--name-only") === "docs/specs/weekly-list.md");
	await app.until("the next file has it", async () => /^option "Depths\.ssl/.test(await app.keyboard()));
	await pressAt(app, "Enter");
	await app.sees('tab "Depths.ssl (diff)');
}));

const LEVELS = JSON.stringify({ version: 1, title: "Check the levels", groups: [], nodes: [{ id: "n1", kind: "start", text: "Start" }, { id: "n2", kind: "step", text: "Read the gauge" }, { id: "n3", kind: "end", text: "End" }], edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }] }, null, 2);

test("Enter in the words of a shape leads to the chart, where one Ctrl+Z takes them back, and in a number of the settings it stays in the box", inApp({ files: { ...WELLS, "design/Levels.plan.json": LEVELS } }, async (app) => {
	await app.open("Levels.plan.json");
	await app.until("the chart has it", async () => /^application/.test(await app.keyboard()));
	const words = () => app.measure<string>(`document.querySelector('[data-panel="palette"] [placeholder="Describe this step"]')?.value`);
	await app.until("the step is chosen", async () => (await words()) === "Read the gauge" || (await app.keys("down"), false));
	await app.click('[placeholder="Describe this step"]');
	await app.keys("mod+a");
	await app.type("Read the river gauge");
	await app.keys("enter");
	await app.until("the chart has it again", async () => /^application/.test(await app.keyboard()));
	await app.keys("mod+z");
	await app.until("the words are back", async () => (await words()) === "Read the gauge");

	await app.keys("mod+,");
	await app.type("editor font size");
	await app.click("[type=number]");
	const box = await app.keyboard();
	await app.keys("mod+a");
	await app.type("15");
	await app.keys("enter", "up");
	await app.until("it goes on from there", () => app.measure<boolean>(`document.querySelector("[type=number]").value === "16"`));
	await app.keyboardOn(box);
}));

test("Enter goes on when it is held down while the blank before it is let go of", inApp({ files: WELLS }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("PROCEDURE DepthOf");
	const hand = new Hand(app);
	const at = Date.now();
	await hand.send("keyDown", " ", { at });
	await hand.send("keyDown", "Enter", { at: at + 60 });
	await hand.send("keyUp", " ", { at: at + 90 });
	for (let i = 0; i < 3; i++) await hand.send("keyDown", "Enter", { at: at + 500 + 30 * i, autoRepeat: true });
	await hand.send("keyUp", "Enter", { at: at + 600 });
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", (text) => text.split(/\r?\n/).findIndex((line) => line.includes(DEPTHS.split("\n")[0]!)) === 4);
}));
