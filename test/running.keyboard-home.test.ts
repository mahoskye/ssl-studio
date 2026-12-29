// The keyboard after what goes away under it (ADR 0121), in the running app: a notice, a panel, a cross, a button at the
// end of its steps. What is typed next is written where one was, or goes on where one is.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, MAC, type RunningApp } from "./runningApp";
import { holdEnter, pressAt } from "./runningKeyboard";
import { REPORT, WELLS } from "./runningProject";

/** What has the keyboard, by the name a screen reader says. */
const has = (app: RunningApp, what: string) => app.until(`the keyboard is on ${what}`, async () => (await app.keyboard()) === what);
/** Pressed as a hand does it, with the button down for a moment. */
const press = (app: RunningApp, what: string) => app.drag(what, what);

/** Pressed, and let go of beside it: the button has the keyboard, and did nothing. */
const goOn = (app: RunningApp, what: string) => app.drag(what, { x: 700, y: 12 });
/** Saves, and then this is the whole file. */
const saveAs = async (app: RunningApp, path: string, text: string) => {
	await app.keys("mod+s");
	await app.saved(path, text);
};

test("after a notice, the list of notices or the panel below is put away, what is typed next stands at the cursor", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(8);
	await app.command("About SSL Studio");
	await press(app, "Copy");
	await has(app, "the code editor");
	await app.type("a");

	// The cross of one, with the key still down as the script has the keyboard.
	await app.keys("mod+shift+t", "f4");
	await app.sees("No search results to navigate.");
	await goOn(app, ".toast-close");
	await holdEnter(app);
	await app.seesNo("No search results to navigate.");
	await has(app, "the code editor");
	await app.type("b");
	// The list behind the bell, put away by the bell. While one is cleared after the other it keeps the keyboard.
	await app.keys("f4");
	await app.click(".status-bell");
	await app.sees("No search results to navigate.", ".notice-list");
	await goOn(app, '[aria-label="Clear this notification"]');
	await app.keys("enter");
	await app.seesNo("No search results to navigate.");
	// The row that is next has it, where a key pressed too often clears and hides nothing.
	await app.keys("enter", "enter");
	await app.sees('dialog "Notifications"');
	await app.keys("tab");
	await has(app, 'button "Clear this notification"');
	await app.click(".status-bell");
	await app.seesNo('dialog "Notifications"');
	await has(app, "the code editor");
	await app.type("c");

	// The panel below, by its cross with the keyboard in it. Its first problem is what was typed here.
	await app.click(".bottom-tabs [role=tab]");
	await app.until("the keyboard is in the panel", async () => /^tab "PROBLEMS/.test(await app.keyboard()));
	await press(app, "Close the bottom panel");
	await app.seesNo("Close the bottom panel");
	await has(app, "the code editor");
	await app.type("d");
	// In a narrow window the agent stands in the side panel, with a way back.
	await app.size(600, 700);
	await app.click("[aria-label=Agent]");
	await has(app, 'textbox "Question for the agent"');
	await press(app, ".narrow-dock-back");
	await has(app, "the code editor");
	await app.type("e");
	await saveAs(app, "src/Reports/Weekly.ssl", REPORT.replace("\taAdd(aLines", "abcde\taAdd(aLines"));
}));

/**
 * From here on a button that is greyed out lets go of the keyboard at once, as in Chrome 151. The standard of HTML has that done with
 * the next picture, and in a browser that does so what is drawn beside the button finds the keyboard taken: there the script could
 * not take it, and this test would ask for nothing.
 */
const letsGoAtOnce = (app: RunningApp) =>
	app.measure(`void (() => {
		const { setAttribute } = Element.prototype;
		Element.prototype.setAttribute = function (name, value) {
			setAttribute.call(this, name, value);
			if (name === "disabled" && document.activeElement === this) this.blur();
		};
	})()`);

test("a part of the window that is put away with the keyboard in it gives it back to where it was before that, at once", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(8);
	const inPanelBelow = async () => {
		if (!(await app.look()).includes("Close the bottom panel")) await app.command("View: Toggle Panel Visibility");
		await app.click(".bottom-tabs [role=tab]");
		await app.until("the keyboard is in the panel", async () => /^tab "PROBLEMS/.test(await app.keyboard()));
	};
	await inPanelBelow();
	await app.keys("mod+j");
	await has(app, "the code editor");
	await app.type("a");
	// One was in the list of files before, and not in the script.
	const folder = '[data-panel="explorer"] [data-row$="docs"]';
	await app.click(folder);
	await has(app, 'treeitem "docs"');
	await inPanelBelow();
	await app.keys("mod+j");
	await has(app, 'treeitem "docs"');
	// The list goes too, and with it the way back to it.
	await app.keys("mod+b");
	await has(app, "the code editor");
	await app.type("b");
	await app.keys("mod+shift+e");
	await inPanelBelow();
	await app.command("View: Toggle Primary Side Bar Visibility");
	await app.seesNo("EXPLORER");
	await press(app, "Close the bottom panel");
	await has(app, "the code editor");
	await app.type("c");

	// The menu that hides the menu bar goes with it.
	await app.click(".layout-menu > button");
	await app.click("Hide the menu bar");
	await app.sees("The menu bar is hidden");
	await has(app, "the code editor");
	await app.type("d");
	// In a narrow window the agent stands in the side panel, and the key of that panel puts it away.
	await app.size(600, 700);
	await app.click("[aria-label=Agent]");
	await has(app, 'textbox "Question for the agent"');
	await app.keys("mod+b");
	await has(app, "the code editor");
	await app.type("e");
	await saveAs(app, "src/Reports/Weekly.ssl", REPORT.replace("\taAdd(aLines", "abcde\taAdd(aLines"));
}));

test("in History the steps go on under the keys: at each end the other button has the keyboard, and goes back with the press after the next", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	let text = REPORT;
	for (const letter of ["a", "b"]) {
		await app.goTo(8);
		await app.type(letter);
		text = text.replace(/^(.*)(\taAdd)/m, `${letter}$1$2`);
		await saveAs(app, "src/Reports/Weekly.ssl", text);
	}
	await app.click("History");
	await app.sees("At Current · 2 revisions");
	const at = async (step: string, button: string) => {
		await app.sees(step, ".history-scrubber");
		await has(app, `button "${button} revision"`);
	};
	await app.click("[aria-label='Older revision']");
	await at("2 / 2", "Older");
	let pressed = await pressAt(app, " ");
	// The first one: "Older" is greyed out, and whoever presses it once more is not led back.
	await at("1 / 2", "Newer");
	await pressAt(app, " ", pressed + 200);
	await at("1 / 2", "Newer");
	await app.keys("enter");
	await at("2 / 2", "Newer");
	pressed = await pressAt(app, " ");
	await at("Current (2/2)", "Older");
	await pressAt(app, " ", pressed + 200);
	await at("Current (2/2)", "Older");
	await app.keys("space");
	await at("2 / 2", "Older");
	// Compared with the script as it is, the last step closes the comparison. The script does not take the keys then.
	await app.click("vs Current");
	await app.sees("Restore this snapshot");
	// With its text: a comparison that is closed before that has nothing to give the keyboard away for.
	await app.until("the comparison is drawn", () => app.measure<boolean>("document.querySelectorAll('.monaco-diff-editor .view-line').length > 2"));
	await letsGoAtOnce(app);
	await app.click("[aria-label='Newer revision']");
	await app.until("the comparison is closed", () => app.measure<boolean>("!document.querySelector('.monaco-diff-editor')"));
	await at("At Current · 2 revisions", "Older");
	await app.keys("space");
	await at("2 / 2", "Older");
	await app.seesNo("unsaved changes");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(text);
}));

const WET = "/* Which stations are wet;\r\n:PROCEDURE IsWet;\r\n:PARAMETERS nRain, sName;\r\n:DEFAULT sName, \"\";\r\n\r\n\t:IF nRain > 2 AND sName = \"Ridge\";\r\n\t\t:RETURN .T.;\r\n\t:ENDIF;\r\n\r\n\t:RETURN .F.;\r\n:ENDPROC;\r\n";
const LIST = "[aria-label='Problems in workspace']";

test("one press takes a filter away, also beside an empty box, and the next word is typed into the box or the arrows go through the list", inApp({ files: { ...WELLS, "src/Rain/Wet.ssl": WET } }, async (app) => {
	await app.open("Wet.ssl");
	await app.sees('tab "PROBLEMS 2"');
	const rows = async () => [...(await app.look(LIST)).matchAll(/option ".*? (\w+) (\d+:\d+)"/g)].map(([, rule]) => rule).join();
	const both = "bare_logical_operator,equals_vs_strict_equals";
	const hide = async (what: string, left: string) => {
		await app.click("Filter Problems");
		await app.click(what);
		await app.until(`${left || "nothing"} is left`, async () => (await rows()) === left);
	};
	expect(await rows()).toBe(both);

	// No box is in sight: the list has the keyboard.
	await hide("Show Errors", "equals_vs_strict_equals");
	await press(app, '[title="Remove filter: Errors hidden"]');
	await app.until("both are back", async () => (await rows()) === both);
	await app.keys("down");
	await app.until("a row has the keyboard", async () => /^option /.test(await app.keyboard()));

	// The box is there and empty: it is not put away under the press, and has the keyboard after it.
	await hide("Show Errors", "equals_vs_strict_equals");
	await app.click("Filter Problems");
	await app.click(`Filter by Text… ${MAC ? "Cmd" : "Ctrl"}+F`);
	await has(app, 'search "Filter problems by message, rule code, or file path"');
	await press(app, '[title="Remove filter: Errors hidden"]');
	await app.until("both are back", async () => (await rows()) === both);
	await app.type("strict");
	await app.until("one is left", async () => (await rows()) === "equals_vs_strict_equals");
	// Empty and left for a row, it goes, and the row that was pressed is the one that is gone to.
	await app.keys("escape");
	await app.until("both are back", async () => (await rows()) === both);
	await press(app, "equals_vs_strict_equals");
	await app.sees("Line 6, column 27.");
	await app.seesNo("Filter problems by message");

	await app.click("Reference");
	await app.sees("FUNCTIONS");
	await app.click("Filter the reference");
	await app.type("limsstr");
	await app.sees('treeitem "LimsString"');
	await app.keys("mod+a");
	await app.type("zzqq");
	await app.sees("No entry matches");
	await press(app, "Clear filter");
	await app.type("usrmes");
	await app.sees('treeitem "UsrMes"');

	// The table puts its box away with what was in it, and its rows have the keyboard.
	await app.open("wells.csv");
	await app.click("Table actions");
	await app.click("Filter rows…");
	await has(app, 'search "Filter the rows by what they hold"');
	await app.type("zzqq");
	await app.sees("No rows match");
	await press(app, "Clear filters");
	await app.keys("down");
	await has(app, 'td "W-02"');
	expect(app.disk("src/Rain/Wet.ssl")).toBe(WET);
}));

const STATIONS = Array.from({ length: 40 }, (_, i) => `/* station ${i + 1};`).join("\r\n") + "\r\n";
const CLOSED = STATIONS.replace("station 4;", "station 4 closed;").replace("station 19;", "station 19 closed;");

test("after a button that is greyed out by its own press, a key too many opens, changes and writes nothing", inApp({ files: { ...WELLS, "src/Snow/Stations.ssl": STATIONS }, git: true, settings: { uiScale: 1.1 }, before: async (folder) => void (await Bun.write(`${folder}/src/Snow/Stations.ssl`, CLOSED)) }, async (app) => {
	const staged = () => app.git("diff", "--cached", "-U0").match(/(?<=^\+)[^+\r\n]+/gm)?.join() ?? "";
	await app.click("Source control: 1 pending change");
	await app.click('[data-panel="git"] [role=option]');
	// Until then these words fit the button of the row, "Stage Changes", which takes the whole file.
	await app.sees('button "Stage change"');
	for (const all of ["/* station 4 closed;", "/* station 4 closed;,/* station 19 closed;"]) {
		await app.click("Stage change");
		await app.until(`staged are: ${all}`, () => staged() === all);
		// The change that is next has it, and nothing that could be pressed.
		await has(app, "the code editor");
	}
	await app.keys("space", "space", "mod+s");
	await app.sees('button "Open file"');

	await app.keys("mod+,");
	await app.type("interface size");
	await goOn(app, "Reset");
	const pressed = await pressAt(app, "Enter");
	await app.sees("100%", ".settings-stepper");
	// The button beside it has the keyboard, and the press that was meant for "Reset" makes nothing larger.
	await has(app, 'button "Larger"');
	await pressAt(app, "Enter", pressed + 200);
	await app.sees("100%", ".settings-stepper");
	expect(app.disk("src/Snow/Stations.ssl")).toBe(CLOSED);
}));

test("after the last file that is not staged is staged by a key, the file before it has the keyboard, and not the line of the stashes", inApp({ files: WELLS, git: true, before: (folder, git) => {
	writeFileSync(join(folder, "AGENTS.md"), "# Later\n");
	git("stash", "push", "-q", "-m", "Before the pumps");
	for (const path of ["AGENTS.md", "src/Reports/Weekly.ssl", "src/Wells/Depths.ssl"]) writeFileSync(join(folder, path), ":RETURN 1;\n");
} }, async (app) => {
	await app.keys("mod+alt+g");
	await app.lists("Changes: AGENTS.md M, Weekly.ssl src/Reports M, Depths.ssl src/Wells M, 1 stash Shut.");
	await app.click("Depths.ssl src/Wells");
	await app.keyboardOn('option "Depths.ssl src/Wells M"');
	await goOn(app, "[aria-label='Stage Depths.ssl']");
	await app.keyboardOn('button "Stage Depths.ssl"');
	await app.keys("space");
	await app.lists("Staged Changes: Depths.ssl src/Wells M | Changes: AGENTS.md M, Weekly.ssl src/Reports M, 1 stash Shut.");
	await app.keyboardOn('option "Weekly.ssl src/Reports M"');
}));
