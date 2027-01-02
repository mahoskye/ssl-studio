// What the app says of the work in the running app: Health of a script and of the project, Output, the notices with the bell
// that keeps them, and the files that Set up project makes.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

const side = "aside[aria-label='Side panel']";
const bottom = "section[aria-label='Bottom panel']";
const NOTES = [
	"/* Levels at the gauges of the river;",
	"",
	":PROCEDURE Shorter;",
	":RETURN 1;",
	":ENDPROC;",
	"",
	":PROCEDURE LevelsOf;",
	":PARAMETERS sGauge;",
	":DECLARE level;",
	"",
	"\t:IF !Empty(sGauge);",
	"\t\tlevel := Today(;",
	"\t:ENDIF;",
	"",
	"\t:RETURN level;",
	":ENDPROC;",
	"",
].join("\n");
/** Presses the thing in one part of the window whose line fits, as the same words stand in others too. */
const press = async (app: RunningApp, within: string, line: RegExp) => {
	await app.until(() => `${line} in ${within}`, async () => line.test(await app.look(within)));
	const found = (await app.look(within)).split("\n").find((l) => line.test(l))!;
	await app.click(/\[(\d+)\]/.exec(found)![1]!);
};

test("Health counts what is wrong in the script in front, leads to its procedures and findings, and says so once it is mended", inApp({ files: { ...WELLS, "src/Rivers/Levels.ssl": NOTES } }, async (app) => {
	await app.open("Levels.ssl");
	await app.click("Close the bottom panel");
	await app.click("Health");
	await app.sees(/tab "Current File 2"[^]*\n1 error\n[^]*Findings\n2\n[^]*"unclosed_delimiter 1"[^]*"hungarian_notation 1"[^]*"PROCEDURES 2"[^]*"LevelsOf 10 lines"[^]*"Shorter 3 lines"/, side);
	await app.click("Shorter 3 lines");
	await app.sees("Line 3, column 1");
	await app.keyboardOn("the code editor");
	await app.click("hungarian_notation 1");
	await app.sees(/tab "PROBLEMS 2"[^]*Variable 'level'/, bottom);
	await app.seesNo("Unclosed '('", bottom);
	await app.click("hungarian_notation only");
	await app.sees(/tab "PROBLEMS 2"[^]*Unclosed '\('[^]*Variable 'level'/, bottom);
	await press(app, bottom, /Variable 'level'/);
	// The name is chosen there, so what is typed takes its place.
	await app.sees("Line 9, column 15");
	await app.keyboardOn("the code editor");
	await app.keys("mod+d", "mod+d");
	await app.type("nLevel");
	await app.sees(/tab "Current File 1"[^]*Findings\n1\n/, side);
	await app.seesNo("hungarian_notation", bottom);
	await app.keys("f8");
	await app.sees("Line 12, column 18");
	await app.keys("escape", "end", "left");
	await app.type(")");
	await app.sees(/tab "Current File" [^]*\nHealthy\n[^]*Findings\n0\nNo findings in this file\./, side);
	await app.sees(/tab "PROBLEMS 0"/, bottom);
	await app.keys("mod+s");
	await app.saved("src/Rivers/Levels.ssl", NOTES.replaceAll("level;", "nLevel;").replace("level := Today(;", "nLevel := Today();"));
}));

const QUOTED = ["# How a depth is read", "", "A well is dry by [Depths.ssl, lines 13 to 20](../src/Wells/Depths.ssl#L13-L20):", "", "```ssl", ...DEPTHS.split("\n").slice(12, 20), "```", "", "- [ ] The rule of the gauges is here as well.", ""].join("\r\n");

test("the project's Health ticks a task in its ticket and moves a citation to where its lines are now, and changes nothing else in either", inApp({ files: { ...WELLS, "docs/depth.md": QUOTED }, git: true }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.type("/* Read twice a year;\n\n");
	await app.keys("mod+s");
	await app.click("1 drifted citation");
	await app.sees("Citation src/Wells/Depths.ssl#L13-L20 moved to L15-L22.", side);
	// The row has its button under the pointer.
	await app.hover(await app.in(side, "Citation src/Wells/Depths.ssl#L13-L20"));
	await app.click("Re-anchor");
	const moved = QUOTED.replace("lines 13 to 20", "lines 15 to 22").replace("#L13-L20", "#L15-L22");
	await app.saved("docs/depth.md", moved);
	await app.seesNo("Citation", side);
	await press(app, side, /tab "Project 3"/);
	await press(app, side, /"OPEN TASKS 3"/);
	await app.click("Mark done: The rule of the gauges is here as well.");
	await app.saved("docs/depth.md", moved.replace("[ ] The rule", "[x] The rule"));
	await app.sees("OPEN TASKS 2", side);
	await app.click("Mark done: A dry well is marked.");
	await app.saved("docs/tickets/WL-7.md", WELLS["docs/tickets/WL-7.md"]!.replace("[ ] A dry", "[x] A dry"));
	await app.sees(/tab "Project 1"[^]*"OPEN TASKS 1"/, side);
	await press(app, side, /option "WL-7 All wells are on the list."/);
	await app.sees(/tab "WL-7.md".*selected/);
	expect(app.git("status", "--porcelain", "-uall")).toBe(" M docs/depth.md\n M docs/tickets/WL-7.md\n M src/Wells/Depths.ssl");
	expect((await app.front()).notices).toEqual(["Re-anchored citation to L15-L22."]);
}));

test("Set up project makes the files that it names and no more, its notice waits at the bell, and Undo leaves the one that was written in", inApp({ files: WELLS, git: true }, async (app) => {
	const all = () => app.git("status", "--porcelain", "-uall").split("\n").map((line) => line.slice(3)).sort();
	await app.open("Depths.ssl");
	await app.command("Set up project");
	await app.sees("These 3 files will be created, and nothing that exists is changed", "[role=dialog]");
	await app.keys("escape");
	expect(app.git("status", "--porcelain")).toBe("");
	await app.command("Set up project");
	await app.sees("These 3 files will be created", "[role=dialog]");
	await app.keys("enter");
	await app.sees(/tab "README.md".*selected/);
	expect(all()).toEqual([".ssl-studio/project.toml", "README.md", "tests/INDEX.md"]);
	expect(app.disk(".ssl-studio/project.toml")).toContain('\nname = "wells"\n');
	expect(app.git("diff")).toBe("");
	const said = "Created .ssl-studio/project.toml, tests/INDEX.md, README.md.";
	expect((await app.front()).notices).toEqual([said]);
	await app.toStart();
	await app.keys("down", "down", "shift+end");
	await app.type("The depth of the water in six wells.");
	await app.keys("mod+s");
	await app.saved("README.md", (text) => text.startsWith("# wells\n\nThe depth of the water in six wells.\n\n## What is here\n"));
	// The first is for a list of words, if one came with the typing.
	await app.keys("escape", "escape");
	expect((await app.front()).notices).toEqual([]);
	await press(app, ".statusbar", /button "[^"]*otification/);
	await app.sees(said, "[role=dialog]");
	await app.click("Undo");
	const kept = "Removed .ssl-studio/project.toml, tests/INDEX.md. Kept, because it has been changed since: README.md.";
	await app.sees(kept);
	expect(all()).toEqual(["README.md"]);
	expect([app.there(".ssl-studio"), app.there("tests")]).toEqual([false, false]);
	await press(app, ".statusbar", /button "[^"]*otification/);
	await app.click("Clear all notifications");
	await app.seesNo(kept);
	// Output has all of it, in the channel of whoever said it.
	await app.click("Bottom panel");
	await app.click("OUTPUT");
	await app.sees(new RegExp(`Studio\\n${said.replaceAll(".", "\\.")}\\n[^]*Studio\\n${kept.replaceAll(".", "\\.")}`), bottom);
	await press(app, bottom, /button "Output channel: All Channels"/);
	await press(app, "[role=menu]", /"Git/);
	await app.sees("Repository ready on main", bottom);
	await app.seesNo("Created", bottom);
}));

test("in a project without documents Health says which script is called and is not there, as its count does", inApp({ files: { "src/Wells/Level.ssl": ":PROCEDURE Depth;\n:RETURN 1;\n:ENDPROC;\n", "src/Wells/Report.ssl": ':PROCEDURE SumUp;\n:RETURN ExecFunction("Wells.DayCount.DryDays");\n:ENDPROC;\n' } }, async (app) => {
	await app.open("src/Wells/Report.ssl");
	await app.click("Health");
	await press(app, side, /tab "Project/);
	await app.sees("1 warning", side);
	await app.sees("Wells.DayCount is not here, and Report.ssl calls it.", side);
}));
