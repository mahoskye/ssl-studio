// The everyday task `restore` (docs/qa/README.md), in the running app: what History keeps of a file, and getting it back.
import { expect, test } from "bun:test";
import { inApp, RIGHT, type RunningApp } from "./runningApp";

const LEVELS = "/* Levels of the river;\r\n:PROCEDURE LevelOf;\r\n:PARAMETERS sGauge;\r\n\r\n\t:RETURN 1;\r\n:ENDPROC;\r\n";
/** The entries of the timeline, newest first, without how long ago each was. */
const entries = async (app: RunningApp) => [...(await app.look("[data-panel=history] [role=listbox]")).matchAll(/option "(.*?)"(?= [{(]|$)/gm)].map((row) => row[1]!.replace(/ (just now|\d+ ?\w+ ago|\d+m)$/, ""));

test("of three saved versions the first is compared and restored, and undo brings back what was typed since and not saved", inApp({ files: { "src/Rivers/Levels.ssl": LEVELS, "src/Rivers/Levels.old.ssl": "/* old;\n" } }, async (app) => {
	await app.open("Levels.ssl");
	await app.sees("Levels of the river");
	await app.keys("mod+end");
	const saved = [LEVELS];
	for (const line of ["/* The first;", "/* The second;", "/* The third;"]) {
		await app.type(`${line}\n`);
		await app.keys("mod+s");
		saved.push(`${saved.at(-1)}${line}\r\n`);
		await app.saved("src/Rivers/Levels.ssl", saved.at(-1)!);
	}
	await app.type("/* Not saved;");
	await app.click("History");
	await app.until("three versions", async () => (await entries(app)).join() === "File Saved +1,File Saved +1,File Saved");
	// From the newest, which is the first in the list, down to the oldest.
	await app.click("[data-panel=history] [role=option]");
	await app.sees("Restore this snapshot");
	await app.keys("end", "enter");
	await app.sees("3 lines added or changed");
	const [, then, now] = (await app.look("main")).split(/\] code editor.*\n/);
	expect(then).toContain("7 | /* The first;\n");
	expect(then).not.toContain("The second");
	expect(now).toMatch(/8 \| \/\* The second;\n.*The third;\n.*Not saved;/);
	await app.click("Restore this snapshot");
	await app.sees("Snapshot restored into the editor. Save to keep it; undo to go back.");
	await app.seesNo("The second", ".monaco-editor");
	expect(await app.keyboard()).toBe("the code editor");
	expect(app.disk("src/Rivers/Levels.ssl")).toBe(saved[3]!);
	await app.keys("mod+z");
	await app.sees(/9 \| \/\* The third;\n +10 \| \/\* Not saved;/);
	await app.keys("mod+shift+z");
	await app.seesNo("The second", ".monaco-editor");
	await app.keys("mod+s");
	await app.saved("src/Rivers/Levels.ssl", saved[1]!);
	await app.until("a fourth version", async () => (await entries(app)).length > 3);
	expect(app.disk("src/Rivers/Levels.old.ssl")).toBe("/* old;\n");
}));

const GAUGE = "# Gauge G-01\r\n\r\nZero is at 4.10 m.\r\n";

test("History has commits and saved versions of the open file: any two are compared, a commit is restored, and a version that is named is found by its filter", inApp({
	files: { "docs/G-01.md": GAUGE, "docs/G-02.md": "# Gauge G-02\n" },
	git: true,
	before: async (folder, git) => {
		await Bun.write(`${folder}/docs/G-01.md`, GAUGE.replace("4.10", "4.25"));
		git("commit", "-qam", "Zero set again");
	},
}, async (app) => {
	await app.open("G-01.md");
	await app.sees("Zero is at 4.25 m.");
	await app.keys("mod+end");
	await app.type("Read each hour.");
	await app.keys("mod+s");
	await app.click("History");
	await app.until("two commits and a version", async () => (await entries(app)).join() === "File Saved,Zero set again,First");
	const compares = async (title: RegExp, left: string, right: string) => {
		await app.sees(title, "main");
		await app.until(`${left} beside ${right}`, async () => (await app.look("main")).replace(/\s+/g, " ").includes(`Gauge G-01 ${left} Gauge G-01 ${right}`));
	};
	await app.click("Zero set again");
	await compares(/: Zero set again/, "Zero is at 4.10 m.", "Zero is at 4.25 m.");
	await app.click("Newer revision");
	await compares(/Step 3 of 3: changes from/, "Zero is at 4.25 m.", "Zero is at 4.25 m. Read each hour.");
	await app.click("Exit");
	await app.click("First", RIGHT);
	await app.click("Compare with… (select as base)");
	await app.click("File Saved");
	await compares(/ vs File Saved/, "Zero is at 4.10 m.", "Zero is at 4.25 m. Read each hour");
	await app.click("First", RIGHT);
	await app.click("Compare with current");
	await app.click(`Restore ${app.git("log", "--format=%h", "--abbrev=7").split("\n").at(-1)}`);
	await app.sees("Zero is at 4.10 m.", ".cm-editor");
	await app.keys("mod+s");
	await app.saved("docs/G-01.md", GAUGE);
	await app.click("Save Pinned Checkpoint");
	await app.type("Before the flood");
	await app.keys("enter");
	await app.until("the name is in the list", async () => (await entries(app)).some((entry) => entry.startsWith("Before the flood")));
	await app.click("Filter timeline");
	await app.click("Pinned checkpoints (1)");
	await app.until("only that", async () => (await entries(app)).length === 1 && (await entries(app))[0]!.startsWith("Before the flood"));
	// It is this file's history: the other has its first commit and nothing else.
	await app.click("Clear timeline filter");
	await app.open("G-02.md");
	await app.until("one commit", async () => (await entries(app)).join() === "First");
	expect(app.git("status", "--porcelain")).toBe(" M docs/G-01.md");
}));
