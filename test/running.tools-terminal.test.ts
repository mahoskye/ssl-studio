// The terminal in the running app: a command and its answer, what it does to the project, put away and there again,
// a second one beside it, and a shell that has ended. The commands are ones that every shell knows.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

const panel = "section[aria-label='Bottom panel']";
/** Waits for the shell to be there to be typed to: it has the keyboard and has written its first line, with the folder or, as a Mac's bash, its own name. */
const ready = async (app: RunningApp) => {
	await app.until("the terminal has the keyboard", async () => (await app.keyboard()) === "the terminal");
	await app.sees(/(wells|bash-[\d.]+)[^\n]*[$>%#] *$/m, panel);
};

test("a command in the terminal is answered there and what it did shows in the app, and put away and opened again it is as it was", inApp({ files: WELLS, git: true }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.keys("ctrl+`");
	await ready(app);
	await app.type("git log --oneline\n");
	await app.sees(/\$ [\da-f]{7,} (\(.*\) )?First\n/, panel);
	await app.type("git switch -c river-gauges\n");
	await app.sees("Branch river-gauges, nothing has changed");
	await app.type("git config -f wells.ini mill.depth 12\n");
	await app.sees("Branch river-gauges, 1 file has changed");
	await app.sees(/treeitem "wells.ini/);
	expect(app.disk("wells.ini")).toBe("[mill]\n\tdepth = 12\n");
	await app.keys("ctrl+`");
	await app.until("the keyboard is in the code again", async () => (await app.keyboard()) === "the code editor");
	await app.seesNo("terminal (");
	await app.type("/* Read in May;\n");
	await app.keys("ctrl+`");
	await app.sees(/First\n[^]*git config -f wells\.ini mill\.depth 12/, panel);
	await app.type("git status --short\n");
	await app.sees(/\$ \?\? wells\.ini\n/, panel);
	await app.keys("ctrl+`", "mod+s");
	await app.saved("src/Wells/Depths.ssl", `/* Read in May;\n${DEPTHS}`);
}));

test("a second terminal is one of its own, killing it leaves the first, and a shell that has ended starts again at Enter", inApp({ files: WELLS, git: true }, async (app) => {
	await app.keys("ctrl+`");
	await ready(app);
	// In quotes: PowerShell answers three words on three lines.
	await app.type('echo "the first one"\n');
	await app.sees(/\n[^\n]*\$ the first one\n/, panel);
	await app.keys("ctrl+shift+`");
	await app.sees(/listbox "Open terminals"/, panel);
	await app.seesNo("the first one", panel);
	await ready(app);
	await app.type('echo "the second one"\n');
	await app.sees(/\n[^\n]*\$ the second one\n/, panel);
	await app.type("exit\n");
	await app.sees(/Process exited with code 0 — press Enter to restart/, panel);
	await app.keys("enter");
	await app.seesNo("the second one", panel);
	await ready(app);
	await app.type("git branch --show-current\n");
	await app.sees(/\n[^\n]*\$ main\n/, panel);
	await app.click("Kill active terminal");
	await app.seesNo("Open terminals", panel);
	await app.sees(/\n[^\n]*\$ the first one\n/, panel);
	await app.click(".xterm");
	await app.type("git rev-parse --is-inside-work-tree\n");
	await app.sees(/\n[^\n]*\$ true\n/, panel);
	await app.sees(/tab "TERMINAL" /, panel);
	expect((await app.front()).notices).toEqual([]);
}));

test("the terminal stays when a document, a table, a plan or a script is opened, and stays away once it is put away", inApp({ files: { ...WELLS, "Gauges.md": "# Gauges of the river\n", "levels.csv": "Well,Depth\nMill,12\n", "design/Round.plan.json": JSON.stringify({ version: 1, name: "Round", nodes: [{ id: "n1", kind: "step", text: "Read the gauge" }], edges: [] }) }, git: true }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.keys("ctrl+`");
	await ready(app);
	await app.type("git log --oneline\n");
	await app.sees(/First\n/, panel);
	for (const [file, words] of [["Gauges.md", "Gauges of the river"], ["levels.csv", "Mill"], ["Round.plan.json", "Read the gauge"], ["Depths.ssl", "Depths of the water"], ["Gauges.md", "Gauges of the river"]] as const) {
		await app.open(file);
		await app.sees(words);
		await app.sees(/git log --oneline[^]*First\n/, panel);
	}
	// Put away beside the document it does not come back with the script.
	await app.click("Close the bottom panel");
	await app.seesNo("terminal (");
	for (const [file, words] of [["Depths.ssl", "Depths of the water"], ["Gauges.md", "Gauges of the river"]] as const) {
		await app.open(file);
		await app.sees(words);
		expect(await app.look()).not.toContain("Close the bottom panel");
	}
	// Problems are the script's: opened there, they go with it.
	await app.open("Depths.ssl");
	await app.command("View: Show Problems");
	await app.sees("Close the bottom panel");
	await app.open("Gauges.md");
	await app.sees("Gauges of the river");
	await app.seesNo("Close the bottom panel");
}));
