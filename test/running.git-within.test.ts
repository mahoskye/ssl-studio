// The everyday task `commit` (docs/qa/README.md), in the running app, where one repository follows files in a folder that
// has a repository of its own since: each step on a row is of the repository in whose list the row stands. And a commit
// of all that is changed, while other programs go on in the folder.
import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CTRL, inApp, RIGHT, type RunningApp } from "./runningApp";
import { has, message, onRow, row } from "./runningGit";

const [FIRST, SECOND, NOW] = [":RETURN 1;\n", ":RETURN 2;\n", ":RETURN 3;\n"];
const LEVEL = "gauges/Level.ssl";
/** The folder `gauges` in `wells`, which follows its script, gets a repository of its own; both repositories have a change in it. */
const ownSince = (folder: string, git: (...args: string[]) => string) => {
	const gauges = join(folder, "gauges");
	writeFileSync(join(gauges, "Level.ssl"), SECOND);
	git("-C", gauges, "init", "-q");
	git("-C", gauges, "add", ".");
	git("-C", gauges, "commit", "-q", "-m", "Gauges");
	writeFileSync(join(gauges, "Level.ssl"), NOW);
	writeFileSync(join(folder, "Depth.ssl"), NOW);
};
const FILES = { "Depth.ssl": FIRST };
const GAUGES = { "Level.ssl": FIRST };
/** All that git has of the repository within, but the files on the disk. */
const within = (app: RunningApp) => ["log --all --format=%H", "ls-files -s", "stash list"].map((words) => app.git("-C", "gauges", ...words.split(" ")));
/** The folder within comes to the project from another window. */
const comes = (app: RunningApp) =>
	app.measure(`new Promise((done) => {
		const other = new WebSocket("ws://" + location.host + "/backend?token=" + document.querySelector("meta[name=ssl-studio-token]").content);
		other.onopen = () => other.send(JSON.stringify({ id: 1, method: "addWorkspaceFolder", args: [${JSON.stringify(app.path("gauges"))}] }));
		other.onmessage = (said) => JSON.parse(said.data).id === 1 && (other.close(), done(said.data));
	})`);
const inCommit = (app: RunningApp) => app.git("show", "--name-only", "--format=%s").split("\n").filter(Boolean);

test("of a file that two open repositories follow, each step on a row is done in the one in whose list the row stands, and the other one has nothing of it", inApp({ files: FILES, beside: { "wells/gauges": GAUGES }, git: true, before: ownSince }, async (app) => {
	const before = within(app);
	const IN_WELLS = "Level.ssl gauges";
	await app.keys("mod+alt+g");
	await app.lists("Changes: Depth.ssl M, Level.ssl gauges M | Changes: Level.ssl M");

	await app.click(await row(app, "Changes", IN_WELLS));
	await app.sees(":RETURN 1;", ".diff");
	await app.click("Stage change");
	await app.lists("Staged Changes: Level.ssl gauges M | Changes: Depth.ssl M | Changes: Level.ssl M");
	expect(has(app, `:${LEVEL}`, NOW)).toBe(true);
	await app.click(await row(app, "Staged Changes", IN_WELLS));
	await app.sees("Staged for the next commit");
	await app.sees(":RETURN 1;", ".diff");
	await onRow(app, "Staged Changes", IN_WELLS, "Unstage Level.ssl");
	await app.lists("Changes: Depth.ssl M, Level.ssl gauges M | Changes: Level.ssl M");

	await onRow(app, "Changes", IN_WELLS, "Stage Level.ssl");
	await app.lists("Staged Changes: Level.ssl gauges M | Changes: Depth.ssl M | Changes: Level.ssl M");
	await app.click(await row(app, "Staged Changes", IN_WELLS), RIGHT);
	await app.click("Unstage");
	await app.lists("Changes: Depth.ssl M, Level.ssl gauges M | Changes: Level.ssl M");

	// Both rows of wells are chosen, and no row of gauges.
	await app.click(await row(app, "Changes", "Depth.ssl"), CTRL);
	await app.click(await row(app, "Changes", IN_WELLS), CTRL);
	await onRow(app, "Changes", IN_WELLS, "Stage 2 files");
	await app.lists("Staged Changes: Depth.ssl M, Level.ssl gauges M | Changes: Level.ssl M");
	expect(within(app)).toEqual(before);
}));

test("a commit of all that one of them has changed takes the file within with it, and a discard, a stash and a commit that is looked at are of its texts", inApp({ files: FILES, beside: { "wells/gauges": GAUGES }, git: true, before: ownSince }, async (app) => {
	const before = within(app);
	const IN_WELLS = "Level.ssl gauges";
	await app.keys("mod+alt+g");
	await app.lists("Changes: Depth.ssl M, Level.ssl gauges M | Changes: Level.ssl M");
	await app.click("Commit message for wells");
	await app.type("Deeper");
	await app.keys("mod+enter");
	await app.sees("Nothing is staged. Commit all 2 changed files?", "[role=dialog]");
	await app.keys("enter");
	await app.lists("Changes: Level.ssl M");
	expect(inCommit(app)).toEqual(["Deeper", "Depth.ssl", LEVEL]);
	expect((await app.front()).notices).toEqual([]);

	await app.click(await app.in(".git-graph-row", "Deeper"));
	// The graph is drawn anew when git was asked again, and a press at that moment is on a row that goes. A press more asks for the change anew.
	let pressed = -Infinity;
	await app.until("the commit's change of the file is shown", async () => {
		if (Date.now() - pressed > 5000) {
			await app.click(await app.in(".git-graph-files", "M gauges/Level.ssl"));
			pressed = Date.now();
		}
		return (await app.look()).includes(":RETURN 1;");
	});
	await app.sees(":RETURN 3;", ".diff");

	writeFileSync(app.path(LEVEL), ":RETURN 4;\n");
	await app.lists("Changes: Level.ssl gauges M | Changes: Level.ssl M");
	await app.click(await row(app, "Changes", IN_WELLS), RIGHT);
	await app.click("Stash…");
	await app.sees("Stash Level.ssl. What is it?", "[role=dialog]");
	await app.keys("enter");
	await app.lists("Changes: Level.ssl M");
	expect([app.git("stash", "list").split("\n").filter(Boolean).length, app.disk(LEVEL)]).toEqual([1, NOW]);

	writeFileSync(app.path(LEVEL), ":RETURN 4;\n");
	await onRow(app, "Changes", IN_WELLS, "Discard the changes to Level.ssl");
	await app.sees("Discard the changes to Level.ssl that are not staged?", "[role=dialog]");
	await app.click("Discard changes");
	await app.lists("Changes: Level.ssl M");
	expect(app.disk(LEVEL)).toBe(NOW);
	expect(within(app)).toEqual(before);
}));

test("a conflict of the outer repository in a file that the one within follows too is settled in the outer one, by its marks or by a side", inApp({ files: { ...FILES, "gauges/Dry.ssl": FIRST }, beside: { "wells/gauges": GAUGES }, git: true, before: (folder, git) => {
	const gauges = join(folder, "gauges");
	git("switch", "-q", "-c", "WL-8-snow");
	writeFileSync(join(gauges, "Level.ssl"), SECOND);
	rmSync(join(gauges, "Dry.ssl"));
	git("commit", "-q", "-a", "-m", "WL-8 Snow");
	git("switch", "-q", "main");
	writeFileSync(join(gauges, "Level.ssl"), NOW);
	writeFileSync(join(gauges, "Dry.ssl"), NOW);
	git("commit", "-q", "-a", "-m", "Main went on");
	git("-C", gauges, "init", "-q");
	git("-C", gauges, "add", ".");
	git("-C", gauges, "commit", "-q", "-m", "Gauges");
} }, async (app) => {
	const before = within(app);
	await app.keys("mod+alt+g");
	await app.command("Git: Merge Branch…");
	await app.sees("Select repository");
	// The outer one is the first.
	await app.keys("enter");
	await app.sees("Merge into main");
	await app.keys("enter");
	await app.lists("Merge Changes: Dry.ssl gauges !, Level.ssl gauges ! | Changes: Level.ssl M");
	// The merge opens the first one that has marks.
	await app.sees("<<<<<<<", ".monaco-editor");
	await app.click(await row(app, "Merge Changes", "Level.ssl gauges"), RIGHT);
	await app.click("Accept all incoming");
	await app.click("Save and stage");
	// The next one is asked about at once: there is no text of it to settle.
	await app.sees("Dry.ssl", "[role=dialog]");
	await app.click("Accept incoming");
	await app.lists("Staged Changes: Dry.ssl gauges D, Level.ssl gauges M | Changes: Dry.ssl D, Level.ssl M");
	expect([has(app, `:${LEVEL}`, SECOND), app.disk(LEVEL), app.there("gauges/Dry.ssl")]).toEqual([true, SECOND, false]);
	expect(within(app)).toEqual(before);
}));

test("a spreadsheet of the outer repository in conflict is shown with whose the one in the folder is, and is taken as it came in", inApp({ files: FILES, beside: { "wells/gauges": { ...GAUGES, "Levels.xlsx": "\0Level 1" } }, git: true, before: (folder, git) => {
	const gauges = join(folder, "gauges");
	git("switch", "-q", "-c", "WL-8-snow");
	writeFileSync(join(gauges, "Levels.xlsx"), "\0Level 2 with snow");
	git("commit", "-q", "-a", "-m", "WL-8 Snow");
	git("switch", "-q", "main");
	writeFileSync(join(gauges, "Levels.xlsx"), "\0Level 3");
	git("commit", "-q", "-a", "-m", "Main went on");
	git("-C", gauges, "init", "-q");
	git("-C", gauges, "add", ".");
	git("-C", gauges, "commit", "-q", "-m", "Gauges");
} }, async (app) => {
	const before = within(app);
	await app.keys("mod+alt+g");
	await app.command("Git: Merge Branch…");
	await app.sees("Select repository");
	await app.keys("enter");
	await app.sees("Merge into main");
	await app.keys("enter");
	await app.sees("Levels.xlsx is in conflict.");
	await app.sees("What is in the folder now is the one from here.");
	await app.click("Accept incoming");
	await app.lists("Staged Changes: Levels.xlsx gauges M | Changes: Levels.xlsx M");
	expect(app.disk("gauges/Levels.xlsx")).toBe("\0Level 2 with snow");
	expect(within(app)).toEqual(before);
}));

for (const [what, begins, ends] of [
	["a commit", async (app: RunningApp) => {
		await app.click("Commit message");
		await app.type("Deeper");
		await app.keys("mod+enter");
		await app.sees("Nothing is staged. Commit all 2 changed files?", "[role=dialog]");
	}, async (app: RunningApp) => {
		await app.keys("enter");
		await app.lists("Changes: Level.ssl M");
		expect([inCommit(app), app.disk(LEVEL)]).toEqual([["Deeper", "Depth.ssl", LEVEL], NOW]);
	}],
	["a discard", async (app: RunningApp) => {
		await onRow(app, "Changes", "Level.ssl gauges", "Discard the changes to Level.ssl");
		await app.sees("Discard the changes to Level.ssl that are not staged?", "[role=dialog]");
	}, async (app: RunningApp) => {
		await app.click("Discard changes");
		await app.lists("Changes: Depth.ssl M | Changes: Level.ssl M");
		expect(app.disk(LEVEL)).toBe(FIRST);
	}],
] as const)
	test(`${what} that asks something is done in the repository it was pressed for, also when a folder within, with a repository of its own, comes to the project meanwhile`, inApp({ files: { ...FILES, [LEVEL]: FIRST }, git: true, before: ownSince }, async (app) => {
		const before = within(app);
		await app.keys("mod+alt+g");
		await app.lists("Changes: Depth.ssl M, Level.ssl gauges M");
		await begins(app);
		await comes(app);
		await app.until("the folder within has its own list", () => app.measure<boolean>(`Boolean(document.querySelector('[aria-label="Commit message for gauges"]'))`));
		await ends(app);
		expect(within(app)).toEqual(before);
	}));

test("of all that a commit was asked about, what is gone or put back by the time of the answer is passed over, what came since stays out, and with nothing left there is no commit and that is said", inApp({ files: { "Depth.ssl": FIRST, "Rain.ssl": FIRST }, git: true, before: (folder) => {
	writeFileSync(join(folder, "Depth.ssl"), SECOND);
	writeFileSync(join(folder, "~$wells.csv"), "x");
	writeFileSync(join(folder, "Rain.ssl"), SECOND);
} }, async (app) => {
	const asks = async (words: string) => {
		await app.click("Commit message");
		await app.type(words);
		await app.keys("mod+enter");
	};
	await app.keys("mod+alt+g");
	await app.lists("Changes: ~$wells.csv U, Depth.ssl M, Rain.ssl M");
	await asks("Deeper");
	await app.sees("Nothing is staged. Commit all 3 changed files?", "[role=dialog]");
	rmSync(app.path("~$wells.csv"));
	writeFileSync(app.path("Rain.ssl"), FIRST);
	writeFileSync(app.path("Snow.ssl"), FIRST);
	await app.keys("enter");
	await app.lists("Changes: Snow.ssl U");
	expect(inCommit(app)).toEqual(["Deeper", "Depth.ssl"]);
	expect((await app.front()).notices).toEqual([]);

	await asks("Snow");
	await app.sees("Nothing is staged. Commit Snow.ssl?", "[role=dialog]");
	rmSync(app.path("Snow.ssl"));
	await app.keys("enter");
	await app.sees("Not committed: Snow.ssl has gone, or has no change any more.");
	await app.lists("");
	expect(inCommit(app)).toEqual(["Deeper", "Depth.ssl"]);
	expect(await message(app)).toBe("Snow");
}));
