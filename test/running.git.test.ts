// The everyday task `commit` (docs/qa/README.md), in the running app: what is staged, by file, change and line, what a
// commit takes, the last commit changed and undone, and changes let go.
import { expect, test } from "bun:test";
import { appendFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CTRL, inApp, SHIFT } from "./runningApp";
import { has, message, onRow, row } from "./runningGit";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

const readings = (changed: Record<number, string> = {}) => Array.from({ length: 120 }, (_, at) => changed[at + 1] ?? `/* Reading ${at + 1};`).join("\r\n") + "\r\n";
const RAIN = "src/v1.2/Rain.ssl";

test("one change of three and one line of another are staged, a line is taken out again, and the commit has just the rest", inApp({ files: { [RAIN]: readings() }, git: true, before: (folder) => writeFileSync(join(folder, RAIN), readings({ 5: "/* Five;\r\n/* And a half;", 60: "/* Sixty;", 61: "/* Sixty-one;", 62: "/* Sixty-two;", 110: "/* Last;" })) }, async (app) => {
	const now = app.disk(RAIN);
	const stagedIs = (changed: Record<number, string>) => app.until(() => `staged is ${JSON.stringify(changed)}, not:\n${app.git("diff", "--cached", "-U0")}`, () => has(app, `:${RAIN}`, readings(changed)));
	await app.keys("mod+alt+g");
	await app.click(await row(app, "Changes", "Rain.ssl"));
	await app.sees("/* And a half;");
	await app.keys("alt+f5");
	await app.click("Stage change");
	await stagedIs({ 60: "/* Sixty;", 61: "/* Sixty-one;", 62: "/* Sixty-two;" });
	await app.lists("Staged Changes: Rain.ssl src/v1.2 M | Changes: Rain.ssl src/v1.2 M");
	// The keyboard went on to the change after it. The one before is two lines for one, of which the first is chosen.
	await app.sees("/* Last;", ".diff");
	await app.keys("alt+shift+f5", "home", "shift+end");
	await app.click("Stage change");
	await stagedIs({ 5: "/* Five;", 60: "/* Sixty;", 61: "/* Sixty-one;", 62: "/* Sixty-two;" });

	await app.click(await row(app, "Staged Changes", "Rain.ssl"));
	await app.sees("Staged for the next commit");
	await app.keys("alt+f5");
	// A press on the number takes the line, up to the start of the next one, and that one is not meant.
	await app.click(".modified .active-line-number");
	await app.click("Unstage change");
	await stagedIs({ 5: "/* Five;", 61: "/* Sixty-one;", 62: "/* Sixty-two;" });
	expect(app.disk(RAIN)).toBe(now);

	await app.click("Commit message");
	await app.type("WL-7 The readings are named");
	await app.keys("mod+enter");
	await app.sees("Nothing of Rain.ssl is staged any more.");
	await app.lists("Changes: Rain.ssl src/v1.2 M");
	expect(has(app, `HEAD:${RAIN}`, readings({ 5: "/* Five;", 61: "/* Sixty-one;", 62: "/* Sixty-two;" }))).toBe(true);
	expect([app.git("log", "--format=%s"), await message(app), app.disk(RAIN) === now]).toEqual(["WL-7 The readings are named\nFirst", "", true]);
	expect((await app.front()).notices).toEqual([]);
}));

test("with CRLF in the files and LF in git, as on Windows, a change is staged and committed as git has it, and one let go of leaves the file its own ends", inApp({ files: { [RAIN]: readings(), "registry/wells.csv": WELLS["registry/wells.csv"]!, "AGENTS.md": "# Wells\n" }, git: true, autocrlf: true, before: (folder) => {
	writeFileSync(join(folder, RAIN), readings({ 5: "/* Five;", 60: "/* Sixty;\r\n/* And a half;", 110: "/* Last;" }));
	appendFileSync(join(folder, "registry/wells.csv"), "W-04,Weir,2.00,\r\n");
} }, async (app) => {
	const inGit = (place: string, text: string) => has(app, place, text.replaceAll("\r\n", "\n"));
	const ALL = "Changes: wells.csv registry M, Rain.ssl src/v1.2 M";
	await app.keys("mod+alt+g");
	await app.lists(ALL);
	await app.click(await row(app, "Changes", "Rain.ssl"));
	await app.sees("/* Five;");
	await app.keys("alt+f5");
	await app.click("Stage change");
	const staged = readings({ 60: "/* Sixty;\r\n/* And a half;" });
	await app.until("the second change is staged", () => inGit(`:${RAIN}`, staged));
	// With a part above it the list is another one, and its rows are further down.
	await app.lists("Staged Changes: Rain.ssl src/v1.2 M | Changes: wells.csv registry M, Rain.ssl src/v1.2 M");
	await onRow(app, "Changes", "wells.csv", "Stage wells.csv");
	await app.lists("Staged Changes: wells.csv registry M, Rain.ssl src/v1.2 M | Changes: Rain.ssl src/v1.2 M");
	await app.click("Commit message");
	await app.type("WL-7 The weir");
	await app.keys("mod+enter");
	await app.lists("Changes: Rain.ssl src/v1.2 M");
	const table = `${WELLS["registry/wells.csv"]}W-04,Weir,2.00,\r\n`;
	expect([inGit(`HEAD:${RAIN}`, staged), inGit("HEAD:registry/wells.csv", table), app.git("show", "--name-only", "--format=%s", "HEAD")]).toEqual([true, true, `WL-7 The weir\n\nregistry/wells.csv\n${RAIN}`]);
	expect([app.disk(RAIN), app.disk("registry/wells.csv")]).toEqual([readings({ 5: "/* Five;", 60: "/* Sixty;\r\n/* And a half;", 110: "/* Last;" }), table]);

	await onRow(app, "Changes", "Rain.ssl", "Discard the changes to Rain.ssl");
	await app.click("Discard changes");
	await app.lists("");
	await app.saved(RAIN, staged);
	// What is written in the app then is a change of one line, and no other file has one.
	await app.open("Rain.ssl");
	await app.goTo(2, 4);
	await app.type("My ");
	await app.keys("mod+s");
	await app.lists("Changes: Rain.ssl src/v1.2 M");
	await app.saved(RAIN, staged.replace("/* Reading 2;", "/* My Reading 2;"));
	expect(app.git("diff", "--numstat")).toBe(`1\t1\t${RAIN}`);
	expect((await app.front()).notices).toEqual([]);
}));

test("files that are chosen together are staged as one, a renamed one goes back under both names, and a folder takes only what is in it", inApp({ files: { ...WELLS, "docs/AGENTS.md": "# Docs\n" }, git: true, before: (folder) => {
	rmSync(join(folder, "schema/seed.sql"));
	renameSync(join(folder, "docs/specs/weekly-list.md"), join(folder, "docs/specs/Größe v1.2.md"));
	for (const path of ["AGENTS.md", "docs/AGENTS.md", "registry/wells.csv"]) appendFileSync(join(folder, path), "More\n");
} }, async (app) => {
	const ALL = "AGENTS.md M, AGENTS.md docs M, Größe v1.2.md docs/specs U, weekly-list.md docs/specs D, wells.csv registry M, seed.sql schema D";
	const before = app.git("status", "--porcelain");
	await app.keys("mod+alt+g");
	await app.lists(`Changes: ${ALL}`);
	await app.click(await row(app, "Changes", "weekly-list.md"), CTRL);
	await app.click(await row(app, "Changes", "Größe v1.2.md"), CTRL);
	await app.click("Stage 2 files");
	await app.lists("Staged Changes: Größe v1.2.md docs/specs R | Changes: AGENTS.md M, AGENTS.md docs M, wells.csv registry M, seed.sql schema D");
	await onRow(app, "Staged Changes", "Größe v1.2.md", "Unstage Größe v1.2.md");
	await app.lists(`Changes: ${ALL}`);
	expect(app.git("status", "--porcelain")).toBe(before);

	// From the first to the third with Shift, then all, then none.
	await app.click(await row(app, "Changes", "AGENTS.md M"), CTRL);
	await app.click(await row(app, "Changes", "Größe v1.2.md"), SHIFT);
	await app.click("Stage 3 files");
	await app.lists("Staged Changes: AGENTS.md M, AGENTS.md docs M, Größe v1.2.md docs/specs A | Changes: weekly-list.md docs/specs D, wells.csv registry M, seed.sql schema D");
	await app.hover("Changes");
	await app.click("Stage All Changes");
	await app.lists("Staged Changes: AGENTS.md M, AGENTS.md docs M, Größe v1.2.md docs/specs R, wells.csv registry M, seed.sql schema D");
	await app.hover("Staged Changes");
	await app.click("Unstage All Changes");
	await app.lists(`Changes: ${ALL}`);
	expect(app.git("status", "--porcelain")).toBe(before);

	await app.click("View changes as tree");
	await app.hover("docs 3");
	await app.click("Stage changes in docs");
	await app.until("the folder is staged", () => app.git("diff", "--cached", "--name-status", "--no-renames").split("\n").length === 3);
	expect(app.git("-c", "core.quotePath=false", "status", "--porcelain")).toBe(" M AGENTS.md\nM  docs/AGENTS.md\nR  docs/specs/weekly-list.md -> \"docs/specs/Größe v1.2.md\"\n M registry/wells.csv\n D schema/seed.sql");
}));

test("a commit asks about what is not saved and not staged, keeps its words when a hook of the project refuses it, and takes no other file", inApp({ files: WELLS, git: true, before: (folder) => {
	writeFileSync(join(folder, ".git/hooks/commit-msg"), '#!/bin/sh\ngrep -q "^WL-" "$1" && exit 0\necho "Begin with the key of a ticket" >&2\nexit 1\n', { mode: 0o755 });
	appendFileSync(join(folder, "AGENTS.md"), "More\n");
} }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("The weekly list of the wells");
	await app.toEnd();
	await app.type("/* All wells;\n");
	await app.keys("mod+alt+g");
	await app.lists("Changes: AGENTS.md M");
	await onRow(app, "Changes", "AGENTS.md", "Stage AGENTS.md");
	await app.lists("Staged Changes: AGENTS.md M");
	await app.command("Git: Unstage All Changes");
	await app.lists("Changes: AGENTS.md M");

	await app.click("Commit message");
	await app.type("All wells are on the list");
	await app.keys("mod+enter");
	await app.sees("Weekly.ssl has changes that are not saved.");
	await app.keys("escape");
	expect([app.disk("src/Reports/Weekly.ssl"), app.git("log", "--format=%s"), await message(app)]).toEqual([REPORT, "First", "All wells are on the list"]);
	await app.keys("mod+enter");
	await app.click("Save and commit");
	await app.sees("Nothing is staged. Commit all 2 changed files?");
	await app.keys("escape");
	await app.lists("Changes: AGENTS.md M, Weekly.ssl src/Reports M");
	await onRow(app, "Changes", "Weekly.ssl", "Stage Weekly.ssl");
	await app.lists("Staged Changes: Weekly.ssl src/Reports M | Changes: AGENTS.md M");
	await app.click("Commit (1)");
	await app.until("the refusal is said", async () => (await app.front()).notices.length > 0);
	expect((await app.front()).notices).toEqual(["ERROR Not committed. git said: Begin with the key of a ticket"]);
	expect([app.git("log", "--format=%s"), app.git("status", "--porcelain")]).toEqual(["First", " M AGENTS.md\nM  src/Reports/Weekly.ssl"]);

	// The key is put before the words that are there, and the keyboard is behind them.
	await app.click("+ WL-7:");
	await app.type(" now");
	await app.keys("mod+enter");
	await app.until("the commit is there", () => app.git("log", "-1", "--format=%B") === "WL-7: All wells are on the list now");
	await app.lists("Changes: AGENTS.md M");
	expect([await message(app), has(app, "HEAD:src/Reports/Weekly.ssl", `${REPORT}/* All wells;\n`), app.git("show", "--name-only", "--format=", "HEAD")]).toEqual(["", true, "src/Reports/Weekly.ssl"]);
}));

test("a commit that was refused is made as soon as its words are put right, also while the files are still being read again", inApp({ files: WELLS, git: true, before: (folder) => {
	writeFileSync(join(folder, ".git/hooks/commit-msg"), '#!/bin/sh\ngrep -q "^WL-" "$1" && exit 0\necho "Begin with the key of a ticket" >&2\nexit 1\n', { mode: 0o755 });
	appendFileSync(join(folder, "AGENTS.md"), "More\n");
} }, async (app) => {
	await app.keys("mod+alt+g");
	await onRow(app, "Changes", "AGENTS.md", "Stage AGENTS.md");
	await app.lists("Staged Changes: AGENTS.md M");
	await app.click("Commit message");
	await app.type("More");
	// From now on git says nothing but what comes of a commit.
	await app.measure(`(() => {
		const send = WebSocket.prototype.send, held = [];
		WebSocket.prototype.send = function (text) { return /"method":"git(?!Commit")/.test(String(text)) ? void held.push([this, text]) : send.call(this, text); };
		window.asks = () => { WebSocket.prototype.send = send; for (const [socket, text] of held) send.call(socket, text); };
	})()`);
	await app.keys("mod+enter");
	await app.until("the refusal is said", async () => (await app.front()).notices.some((each) => each.includes("Begin with the key of a ticket")));
	await app.keys("mod+a");
	await app.type("WL-7 More");
	await app.keys("mod+enter");
	await app.until("the commit is there", () => app.git("log", "-1", "--format=%s") === "WL-7 More");
	await app.measure("window.asks()");
	await app.until("the box is empty", async () => (await message(app)) === "");
	expect((await app.front()).notices).toEqual(["ERROR Not committed. git said: Begin with the key of a ticket"]);
}));

test("the last commit takes what is staged and other words, and is undone with its changes staged, until the remote has it", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("init", "-q", "--bare", join(folder, "..", "origin.git"));
	git("remote", "add", "origin", join(folder, "..", "origin.git"));
	git("push", "-q", "-u", "origin", "main");
	appendFileSync(join(folder, "AGENTS.md"), "More\n");
	git("commit", "-q", "-a", "-m", "WL-7 Mroe\n\nThe second paragraph.");
	appendFileSync(join(folder, "schema/seed.sql"), "-- More\n");
} }, async (app) => {
	const first = app.git("rev-parse", "HEAD~1");
	await app.command("Git: Amend Last Commit");
	await app.sees("Changing the last commit: WL-7 Mroe");
	await app.keyboardOn('textbox "Commit message"');
	// "Mroe" is put right, and the paragraph under it stays.
	await app.toStart();
	await app.keys("end", "backspace", "backspace", "backspace");
	await app.type("ore");
	await onRow(app, "Changes", "seed.sql", "Stage seed.sql");
	await app.lists("Staged Changes: seed.sql schema M");
	await app.click("Amend");
	await app.lists("");
	expect([app.git("rev-parse", "HEAD~1"), app.git("log", "-1", "--format=%B"), app.git("show", "--name-only", "--format=", "HEAD"), await message(app)]).toEqual([first, "WL-7 More\n\nThe second paragraph.", "AGENTS.md\nschema/seed.sql", ""]);

	await app.command("Git: Undo Last Commit");
	await app.lists("Staged Changes: AGENTS.md M, seed.sql schema M");
	expect([app.git("rev-parse", "HEAD"), await message(app), await app.keyboard()]).toEqual([first, "WL-7 More The second paragraph.", 'textbox "Commit message"']);
	await app.keys("mod+enter");
	await app.lists("");
	const last = app.git("rev-parse", "HEAD");
	expect(app.git("log", "-1", "--format=%B")).toBe("WL-7 More\n\nThe second paragraph.");

	await app.click("Push 1");
	await app.until("it is on the remote", () => app.git("rev-parse", "origin/main") === last);
	const REFUSED = "The last commit is already on origin/main, where others may have it. Make another commit instead.";
	for (const step of ["Undo", "Amend"]) {
		await app.command(`Git: ${step} Last Commit`);
		await app.until(`${step} is refused`, async () => (await app.front()).notices.join() === REFUSED);
		await app.click("Clear notification");
	}
	expect([app.git("rev-parse", "HEAD"), await message(app)]).toEqual([last, ""]);
}));

test("a file is let go of only after the question, with what was typed and not what was staged, and what the file had is in its history", inApp({ files: WELLS, git: true, before: (folder, git) => {
	appendFileSync(join(folder, "src/Wells/Depths.ssl"), "/* Staged;\n");
	git("add", "-A");
	for (const path of ["src/Wells/Depths.ssl", "AGENTS.md", "registry/wells.csv"]) appendFileSync(join(folder, path), "/* On the disk;\n");
	writeFileSync(join(folder, "Notes v1.2.txt"), "Mine\n");
} }, async (app) => {
	const DEEP = `${DEPTHS}/* Staged;\n`;
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.toEnd();
	await app.type("/* Typed;");
	await app.keys("mod+alt+g");
	const ALL = "Staged Changes: Depths.ssl src/Wells M | Changes: AGENTS.md M, Notes v1.2.txt U, wells.csv registry M, Depths.ssl src/Wells M";
	await app.lists(ALL);
	await onRow(app, "Changes", "Depths.ssl", "Discard the changes to Depths.ssl");
	await app.sees("The file goes back to what git has of it, and the unsaved changes in the editor go with them.");
	await app.keyboardOn('button "Cancel"');
	await app.keys("escape");
	await app.lists(ALL);
	await app.sees("/* Typed;", "main");
	await onRow(app, "Changes", "Depths.ssl", "Discard the changes to Depths.ssl");
	await app.click("Discard changes");
	await app.lists(ALL.replace(", Depths.ssl src/Wells M", ""));
	await app.seesNo("/* Typed;", "main");
	expect(app.disk("src/Wells/Depths.ssl")).toBe(DEEP);
	const [agents, wells] = [WELLS["AGENTS.md"]!, WELLS["registry/wells.csv"]!];
	const texts = () => ["AGENTS.md", "registry/wells.csv", "Notes v1.2.txt", "src/Wells/Depths.ssl"].map((path) => app.disk(path));
	const discardAll = async () => {
		await app.hover("Changes");
		await app.click("Discard All Changes…");
		await app.sees("Discard unstaged changes? This will restore 2 modified files (each text file is kept in local history first). 1 untracked file is skipped");
		await app.keyboardOn('button "Cancel"');
	};
	await discardAll();
	await app.keys("escape");
	await app.lists(ALL.replace(", Depths.ssl src/Wells M", ""));
	expect(texts()).toEqual([`${agents}/* On the disk;\n`, `${wells}/* On the disk;\n`, "Mine\n", DEEP]);
	await discardAll();
	await app.click("Discard 2 files");
	await app.lists("Staged Changes: Depths.ssl src/Wells M | Changes: Notes v1.2.txt U");
	expect(texts()).toEqual([agents, wells, "Mine\n", DEEP]);
	// Of the script that is open, and what stood in the file: what was only typed is gone.
	await app.command("View: Show History");
	await app.click("Before Discard");
	await app.sees(/21 \| \/\* Staged;\n +22 \| \/\* On the disk;\n +23 \| \n/, "main");
}));
