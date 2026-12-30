// Keys pressed before the box, the list or the file that they are meant for has the keyboard (ADR 0130), in the running app.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

const RENAMED = REPORT.replace("DepthOf", "DepthBelow");
const letters = (word: string) => [...word].map((each) => (each === each.toLowerCase() ? each : `shift+${each.toLowerCase()}`));
/** From now on what the page asks the language server under this name goes out so many ms later, or never. */
const late = (app: RunningApp, method: string, ms: number | null) =>
	app.measure(`void ((send) => (WebSocket.prototype.send = function (said) { if (!String(said).includes(${JSON.stringify(method)})) return send.call(this, said); ${ms === null ? "window.neverSent = true;" : `setTimeout(() => send.call(this, said), ${ms});`} }))(WebSocket.prototype.send)`);
const atTheCall = async (app: RunningApp) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
};

test("a new name typed right after F2, with no pause at all, is the new name, and nothing of it goes into the script", inApp({ files: WELLS }, async (app) => {
	await atTheCall(app);
	await app.quickly("f2", "mod+a", ...letters("DepthOver"), "backspace", "backspace", "backspace", "backspace", ...letters("Below"), "enter");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 2 files, which are not saved yet.");
	await app.keys("mod+alt+s");
	await app.saved("src/Reports/Weekly.ssl", RENAMED);
	// The server takes its time: the same.
	await app.goTo(7, 42);
	await late(app, "prepareRename", 700);
	await app.quickly("f2", "mod+a", ...letters("DepthOf"), "enter");
	await app.sees("Renamed “DepthBelow” to “DepthOf” in 2 files");
	await app.keys("mod+alt+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT);
	await app.saved("src/Wells/Depths.ssl", DEPTHS);
}));

test("what is typed for a name that cannot be changed, or after Escape, is written nowhere, and what is typed afterwards is", inApp({ files: WELLS }, async (app) => {
	await atTheCall(app);
	await app.goTo(2, 1);
	await late(app, "prepareRename", 300);
	// There is nothing to rename on an empty line. A shortcut that is pressed meanwhile does what it does.
	await app.quickly("f2", "mod+a", "x", "y", "enter", "mod+b");
	// The editor says it over the line, where the words of the screen do not have it.
	await app.until("it is said that there is nothing to rename", () => app.measure<boolean>(`document.querySelector(".monaco-editor-overlaymessage")?.textContent.includes("Nothing to rename here.") ?? false`));
	await app.until("the side bar is put away", () => app.measure<boolean>("!document.querySelector('aside.sidebar')"));
	await app.goTo(2, 1);
	await app.quickly("f2", "x", "escape", "/", "*", "k", "e", "p", "t", ";");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT.replace("\n\n", "\n/*kept;\n"));
}));

test("a language server that does not answer holds the keys for some seconds and no longer, and it is said that they are lost", inApp({ files: WELLS }, async (app) => {
	await atTheCall(app);
	await late(app, "prepareRename", null);
	await app.quickly("f2", "mod+a", ...letters("Lost"), "enter");
	expect(await app.measure("window.neverSent ?? false")).toBe(true);
	await app.sees("what was typed meanwhile was let go of");
	await app.goTo(2, 1);
	await app.type("/* Kept;");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT.replace("\n\n", "\n/* Kept;\n"));
}));

test("a name that is pasted right after F2 is the new name", inApp({ files: WELLS }, async (app) => {
	await atTheCall(app);
	await app.measure(`navigator.clipboard.writeText("DepthBelow")`);
	await app.quickly("f2", "mod+v", "enter");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 2 files, which are not saved yet.");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", RENAMED);
}));

/** Asks the list at the top of the window for something, and waits only until it is the one that is chosen. */
const askFor = async (app: RunningApp, keys: string, words: string, row: string) => {
	await app.keys(keys);
	await app.until("the list is open", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type(words);
	await app.until(`${row} is chosen`, () => app.measure<boolean>(`document.querySelector("[role=dialog] [role=option][aria-selected=true]")?.textContent.includes(${JSON.stringify(row)}) ?? false`));
};

test("what is typed right after Enter in Go to file goes into that file, a script or a document, and never into the one that one was in", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await askFor(app, "mod+p", "Depths.ssl", "Depths.ssl");
	await app.quickly("enter", "/", "*", "n", "e", "w", ";", "enter");
	await app.sees(/tab "Depths\.ssl, unsaved changes" .*selected/);
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", `/*new;\n${DEPTHS}`);
	// The first document of the day: its editor is only made then.
	await askFor(app, "mod+p", "AGENTS.md", "AGENTS.md");
	await app.quickly("enter", "mod+a", "r", "a", "i", "n", "enter", "s", "n", "o", "w", "left", "backspace");
	await app.keys("mod+s");
	await app.saved("AGENTS.md", "rain\nsnw");
	await app.seesNo("unsaved changes");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
}));

test("what is typed right after Enter in the list of commands goes to what the command opens: a list, a question, or the text again", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await askFor(app, "mod+shift+p", "Preferences: Color Theme", "Color Theme");
	await app.quickly("enter", "s", "t", "u", "d", "i", "o", "space", "l", "i", "g", "h", "t", "enter");
	await app.until("the light theme is chosen", () => app.measure<boolean>("!document.querySelector('[role=dialog]') && document.documentElement.dataset.theme === 'light'"));
	await askFor(app, "mod+shift+p", "View: Toggle Word Wrap", "View: Toggle Word Wrap");
	await app.quickly("enter", "/", "*", "k", ";");
	await app.sees(/tab "Weekly\.ssl, unsaved changes" .*selected/);
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", `/*k;${REPORT}`);
}));

test("letters typed before the list of branches is there choose that branch, from the list of commands and from Source control", inApp({ files: WELLS, git: true, before: (_folder, git) => void git("branch", "WL-9-rain") }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	// git takes its time.
	await late(app, "gitBranches", 700);
	await askFor(app, "mod+shift+p", "Git: Switch Branch", "Switch Branch");
	await app.quickly("enter", ...letters("rain"), "enter");
	await app.sees("Branch WL-9-rain,");
	expect(app.git("branch", "--show-current")).toBe("WL-9-rain");
	await app.seesNo("unsaved changes");
	// By the mouse, from Source control.
	await app.command("View: Show Source Control");
	await app.click("[data-panel=git] .git-branch-name");
	await app.quickly(...letters("main"), "enter");
	await app.sees("Branch main,");
	expect(app.git("branch", "--show-current")).toBe("main");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
}));

test("what is typed before the list for a stash is there chooses from it, and the message that comes after it is taken", inApp({ files: WELLS, git: true, before: (folder) => writeFileSync(join(folder, "AGENTS.md"), "# Rain\n") }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await late(app, "gitStash", 700);
	await askFor(app, "mod+shift+p", "Git: Stash", "Git: Stash");
	await app.quickly("enter", ...letters("changes"), "enter");
	await app.sees("What is it? (optional)");
	await app.keys("mod+a");
	await app.quickly(...letters("rain"), "enter");
	await app.until("it is stashed", () => /: rain$/.test(app.git("stash", "list")));
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
}));

test("a name typed before the box for a new branch is there is the name of the branch", inApp({ files: WELLS, git: true, before: (_folder, git) => {
	git("switch", "-q", "-c", "WL-9-rain");
	git("commit", "-q", "--allow-empty", "-m", "Rain");
	git("switch", "-q", "main");
} }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await late(app, "gitHeadSha", 700);
	await askFor(app, "mod+shift+p", "Git: Create Branch From", "Create Branch From");
	await app.keys("enter");
	await app.sees("WL-9-rain", "[role=dialog]");
	await app.type("WL-9-rain");
	await app.quickly("enter", ...letters("snow"), "enter");
	await app.sees("Branch snow,");
	expect(app.git("rev-parse", "snow")).toBe(app.git("rev-parse", "WL-9-rain"));
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
}));

test("what is typed for the first list and for the one after it, in one go, chooses in both", inApp({ files: WELLS, git: true, beside: { tides: { "Tides.txt": "One\n" } }, before: (folder, git) => {
	git("branch", "WL-9-rain");
	for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "First"]]) git("-C", join(folder, "..", "tides"), ...args);
} }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await late(app, "gitBranches", 700);
	await askFor(app, "mod+shift+p", "Git: Switch Branch", "Switch Branch");
	await app.quickly("enter", ...letters("wells"), "enter", ...letters("rain"), "enter");
	await app.until("wells is on the other branch", () => app.git("branch", "--show-current") === "WL-9-rain");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
	await app.seesNo("unsaved changes");
}));

test("what is typed right after a command for a commit, a tag or a message is for its list or box, and nothing of it is in the script", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("switch", "-q", "-c", "WL-9-rain");
	git("commit", "-q", "--allow-empty", "-m", "Rain");
	git("switch", "-q", "main");
	git("tag", "v1");
	writeFileSync(join(folder, "AGENTS.md"), "# Rain\n");
	git("add", "-A");
} }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	const inList = () => app.measure<string>("document.querySelector('[role=dialog] input')?.value ?? ''");
	for (const command of ["Git: Cherry-Pick", "Git: Revert Commit", "Git: Files Changed Since", "Git: Delete Tag", "Git: Create Branch From"]) {
		await askFor(app, "mod+shift+p", command, command);
		await app.quickly("enter", "z", "q");
		await app.until(`the list of ${command} has what was typed`, async () => (await inList()) === "zq");
		await app.keys("escape");
		await app.until("the script has the keyboard", async () => (await app.keyboard()) === "the code editor");
	}
	// Once more from the box itself: no focus comes from that, and what is typed is for it all the same.
	for (const [word, says] of [["zq", "zq"], ["wx", "wx"]] as const) {
		await askFor(app, "mod+shift+p", "Git: Commit", "Git: Commit");
		await app.quickly("enter", ...letters(word));
		await app.until("the message has what was typed", () => app.measure<boolean>(`document.activeElement.matches("[aria-label='Commit message']") && document.activeElement.value.includes(${JSON.stringify(says)})`));
		await app.keys("mod+a", "backspace");
	}
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
	await app.seesNo("unsaved changes");
}));

test("the terminal that is hidden by its command leaves the keys to the script, and a shortcut right behind them is no hindrance", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await askFor(app, "mod+shift+p", "View: Toggle Terminal", "View: Toggle Terminal");
	await app.keys("enter");
	await app.until("the terminal has the keyboard", () => app.measure<boolean>("Boolean(document.activeElement.closest('[data-panel=terminal] textarea'))"));
	await askFor(app, "mod+shift+p", "View: Toggle Terminal", "View: Toggle Terminal");
	await app.keys("enter");
	await app.until("the script has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("/*k;");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", `/*k;${REPORT}`);
}));

test("a command line that is typed right after the terminal was asked for arrives whole, a new one and the first one alike", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	for (const [at, command] of ["View: Toggle Terminal", "Terminal: Create New Terminal"].entries()) {
		await app.open("Weekly.ssl");
		await askFor(app, "mod+shift+p", command, command);
		await late(app, "terminalCreate", 700);
		const file = `${["one", "two"][at]}.txt`;
		await app.quickly("enter", ..."touch", "space", ...file, "enter");
		await app.until(`${file} was made`, () => app.there(file));
	}
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
	await app.seesNo("unsaved changes");
}));
