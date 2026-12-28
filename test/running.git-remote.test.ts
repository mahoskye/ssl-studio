// The everyday task `commit` (docs/qa/README.md) with what others have, in the running app: a branch published and pushed,
// a push that is refused, what is new pulled, tags, and a second folder that is locked or has no repository.
import { expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, RIGHT, type RunningApp } from "./runningApp";
import { onRow } from "./runningGit";
import { REPORT, WELLS } from "./runningProject";

type Git = (...args: string[]) => string;
/** Makes `origin.git` beside a folder with a repository, which follows it, and a colleague's clone of it. */
const shared = (folder: string, git: Git) => {
	const beside = (name: string) => join(folder, "..", name);
	const here: Git = (...args) => git("-C", folder, ...args);
	git("init", "-q", "--bare", beside("origin.git"));
	here("remote", "add", "origin", beside("origin.git"));
	here("push", "-q", "-u", "origin", "main");
	git("clone", "-q", beside("origin.git"), beside("colleague"));
};
/** A colleague changes a file, commits and pushes. */
const colleague = (folder: string, git: Git, words: string, path: string, text: string) => {
	const there: Git = (...args) => git("-C", join(folder, "..", "colleague"), ...args);
	writeFileSync(join(folder, "..", "colleague", path), text);
	there("commit", "-q", "-a", "-m", words);
	there("push", "-q");
	return there("rev-parse", "HEAD");
};
/** What the bare remote has of a branch or a tag. */
const onRemote = (app: RunningApp, name: string) => app.git("--git-dir", join(app.folder, "..", "origin.git"), "for-each-ref", "--format=%(objectname) %(*objectname)", `refs/heads/${name}`, `refs/tags/${name}`).trim();

test("a push that is refused pulls first when told to, merges when told to, and then takes both to the remote", inApp({ files: WELLS, git: true, before: (folder, git) => {
	shared(folder, git);
	colleague(folder, git, "WL-8 A colleague", "src/Reports/Weekly.ssl", `/* Theirs;\n${REPORT}`);
	appendFileSync(join(folder, "schema/seed.sql"), "-- Mine\n");
	git("commit", "-q", "-a", "-m", "WL-7 Mine");
} }, async (app) => {
	const [mine, theirs] = [app.git("rev-parse", "main"), onRemote(app, "main")];
	await app.open("Weekly.ssl");
	await app.sees("1 | /* The weekly list");
	await app.keys("mod+alt+g");
	await app.click("Push 1");
	await app.sees("origin/main has commits you don't have yet. Pull them first?");
	await app.click("Cancel");
	expect([app.git("rev-parse", "main"), onRemote(app, "main"), app.disk("src/Reports/Weekly.ssl")]).toEqual([mine, theirs, REPORT]);
	await app.click("Push 1");
	await app.click("Pull");
	await app.sees("origin/main has 1 commit you don't have, and you have 1 commit it doesn't have. Merge the two?");
	expect(app.git("rev-parse", "main")).toBe(mine);
	await app.click("Merge");
	await app.sees("1 | /* Theirs;");
	await app.until("the two are one", () => app.git("log", "-1", "--format=%P") === `${mine} ${theirs}`);
	expect(onRemote(app, "main")).toBe(theirs);
	await app.click("Push 2");
	await app.until("the remote has both", () => onRemote(app, "main") === app.git("rev-parse", "main"));
	// The remote has them before git here writes down that it does, which is the end of the push.
	await app.until("nothing is left to push", () => app.git("status", "--porcelain", "--branch") === "## main...origin/main");
	await app.seesNo(/Push(ing…| 2)/);
	expect((await app.front()).notices).toEqual([]);
}));

test("what a colleague pushed is found by a fetch and pulled into the open file, but never over a change that is not committed", inApp({ files: WELLS, git: true, before: shared }, async (app) => {
	const git: Git = (...args) => app.git(...args);
	await app.open("Weekly.ssl");
	await app.sees("1 | /* The weekly list");
	await app.keys("mod+alt+g");
	await app.sees("Branch main (follows origin/main).");
	const first = colleague(app.folder, git, "WL-8 One", "src/Reports/Weekly.ssl", `/* One;\n${REPORT}`);
	await app.click("Fetch");
	await app.sees("Pull 1");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
	appendFileSync(app.path("AGENTS.md"), "Mine\n");
	await app.lists("Changes: AGENTS.md M");
	await app.click("Pull 1");
	await app.sees("1 | /* One;");
	expect([app.git("rev-parse", "HEAD"), app.git("status", "--porcelain"), app.disk("AGENTS.md")]).toEqual([first, " M AGENTS.md", `${WELLS["AGENTS.md"]}Mine\n`]);

	const second = colleague(app.folder, git, "WL-8 Two", "AGENTS.md", "# Two\n");
	await app.command("Git: Pull");
	await app.sees("Could not pull. AGENTS.md has changes that are not committed. Commit or stash them, then pull again.");
	expect([app.git("rev-parse", "HEAD"), app.git("rev-parse", "origin/main"), app.disk("AGENTS.md")]).toEqual([first, second, `${WELLS["AGENTS.md"]}Mine\n`]);
}));

test("a new branch is published after a question, and a tag goes to the remote when it is asked for, with its words", inApp({ files: WELLS, git: true, before: (folder, git) => {
	shared(folder, git);
	git("switch", "-q", "-c", "WL-7-dry");
	appendFileSync(join(folder, "schema/seed.sql"), "-- Dry\n");
	git("commit", "-q", "-a", "-m", "WL-7 Dry wells");
} }, async (app) => {
	const tip = app.git("rev-parse", "HEAD");
	await app.command("Git: Push");
	await app.sees("The branch WL-7-dry is not on a remote yet. Push it as a new branch?");
	await app.keys("escape");
	expect(onRemote(app, "WL-7-dry")).toBe("");
	await app.command("Git: Push");
	await app.click("Publish branch");
	await app.until("it is there", () => onRemote(app, "WL-7-dry") === tip);
	// The remote has it a moment before git writes down here that the branch follows it.
	await app.until("the branch follows it", () => app.git("status", "--porcelain", "--branch") === "## WL-7-dry...origin/WL-7-dry");

	await app.command("Git: Create Tag…");
	await app.sees("Name of the new tag, at the last commit");
	await app.type("release 5.1");
	await app.keys("enter");
	await app.sees("What does release-5.1 stand for?");
	await app.type("Delivered in week 12");
	await app.keys("enter");
	await app.sees(`Tagged ${tip.slice(0, 7)} "WL-7 Dry wells" as release-5.1.`);
	expect([app.git("for-each-ref", "--format=%(objecttype) %(contents:subject)", "refs/tags/release-5.1"), onRemote(app, "release-5.1")]).toEqual(["tag Delivered in week 12", ""]);
	await app.click("Push tag");
	await app.until("the tag is there", () => onRemote(app, "release-5.1").endsWith(tip));
	await app.command("Git: Delete Tag…");
	await app.sees("Delete a tag");
	await app.keys("enter");
	await app.sees("Delete the tag release-5.1? Its commit stays. A remote that has the tag keeps it.");
	expect(await app.keyboard()).toBe('button "Cancel"');
	await app.click("Delete tag");
	await app.until("the tag is gone", () => app.git("tag") === "");
	expect([onRemote(app, "release-5.1").endsWith(tip), app.git("rev-parse", "HEAD")]).toEqual([true, tip]);
}));

test("a second folder that is locked and behind is pulled after a question of its own, and offers nothing else that would change it", inApp({ files: WELLS, git: true, beside: { stations: { "Rain v1.2.txt": "One\n" } }, before: (folder, git) => {
	const stations = join(folder, "..", "stations");
	for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "First"]]) git("-C", stations, ...args);
	shared(stations, git);
	colleague(stations, git, "WL-8 Two", "Rain v1.2.txt", "One\nTwo\n");
	git("-C", stations, "fetch", "-q");
} }, async (app) => {
	const stations: Git = (...args) => app.git("-C", join(app.folder, "..", "stations"), ...args);
	const before = stations("rev-parse", "HEAD");
	await app.open("Rain v1.2.txt");
	await app.keys("mod+shift+e");
	await app.click("stations", RIGHT);
	await app.click("Mark as Read-Only");
	await app.sees('"Rain v1.2.txt, read-only"', "main");
	await app.keys("mod+alt+g");
	const section = "[aria-label='stations repository']";
	await app.sees("Pull 1", section);
	expect((await app.look(section)).split("\n").filter((line) => /textbox|button "(?!stations|main|Pull 1)/.test(line))).toEqual([]);
	await app.click("Pull 1");
	await app.sees("“stations” is marked read-only. Pull what is new from its remote? The folder stays locked, and nothing of yours is written to it.");
	await app.keys("escape");
	expect([stations("rev-parse", "HEAD"), app.disk("../stations/Rain v1.2.txt")]).toEqual([before, "One\n"]);
	await app.click("Pull 1");
	await app.click("Pull");
	await app.sees("2 | Two", "main");
	// The text is there before the pull is through.
	await app.seesNo("Pulling…", section);
	expect([stations("rev-parse", "HEAD") === stations("rev-parse", "origin/main"), app.disk("../stations/Rain v1.2.txt")]).toEqual([true, "One\nTwo\n"]);

	// It is still locked: a change made outside is shown, and there is no way to stage, discard or commit it.
	writeFileSync(app.path("../stations/Rain v1.2.txt"), "Three\n");
	await app.sees("Rain v1.2.txt M", section);
	await app.hover("Rain v1.2.txt M");
	expect((await app.look(section)).split("\n").filter((line) => /textbox|button "(?!stations|main)/.test(line)).map((line) => line.replace(/^\[\d+\] /, ""))).toEqual(['button "Changes" (expanded)', 'button "Open Rain v1.2.txt" {Open File}']);
	// The menu has what looks and what takes in, and nothing else can be pressed.
	await app.click(await app.in("[aria-label='Source Control Repositories']", "stations"));
	await app.click("More Source Control actions");
	const entries = [...(await app.look("[role=menu]")).matchAll(/^\[\d+\] menuitem\w* "(.*?)"(.*)$/gm)];
	expect(entries.filter(([, , more]) => !more!.includes("(disabled)")).map(([, name]) => name)).toEqual(["Fetch", "Pull", "Switch Branch…", "Review Branch…", "Show Line Commit & Ticket (Blame)", "Files Changed Since…", "Show Repositories", "View as Tree", "Show Graph"]);
	expect(entries.map(([, name]) => name)).toContain("Stash…");
	await app.keys("escape");
	await app.command("Git: Stage All Changes");
	await app.sees("Nothing is changed.");
	expect(stations("status", "--porcelain")).toBe(' M "Rain v1.2.txt"');
}));

test("a folder without a repository gets one from its button and its first commit, and one file can be left out of that", inApp({ files: { "docs/Größe v1.2.md": "# Size\n", "AGENTS.md": "# Wells\n" } }, async (app) => {
	await app.keys("mod+alt+g");
	await app.sees("The folder currently open doesn't have a Git repository. Initialize a local repository to track changes, stage files, and commit directly from SSL Studio.");
	expect(await app.look(".git-empty-repo")).toContain('button "Initialize Repository" {Initialize a local Git repository}');
	await app.click("Initialize Repository");
	await app.lists("Changes: AGENTS.md U, Größe v1.2.md docs U");
	expect(app.there(".git/HEAD")).toBe(true);
	await app.sees("No commits yet on this branch.");
	await app.command("Git: Stage All Changes");
	await app.lists("Staged Changes: AGENTS.md A, Größe v1.2.md docs A");
	await onRow(app, "Staged Changes", "AGENTS.md", "Unstage AGENTS.md");
	await app.lists("Staged Changes: Größe v1.2.md docs A | Changes: AGENTS.md U");
	await app.click("Commit message");
	await app.type("The sizes");
	await app.keys("mod+enter");
	await app.lists("Changes: AGENTS.md U");
	expect([app.git("-c", "core.quotePath=false", "log", "--format=%s", "--name-only"), app.git("branch", "--show-current"), app.disk("AGENTS.md")]).toEqual(["The sizes\n\ndocs/Größe v1.2.md", "main", "# Wells\n"]);
	expect((await app.front()).notices).toEqual([]);
}));

test("of two folders without a repository the locked one says why its button is dead, and the other gets a repository of its own", inApp({ files: { "AGENTS.md": "# Wells\n" }, beside: { stations: { "Rain.txt": "One\n" } } }, async (app) => {
	await app.keys("mod+shift+e");
	await app.click("stations", RIGHT);
	await app.click("Mark as Read-Only");
	await app.keys("mod+alt+g");
	const [open, locked] = ["[aria-label='wells repository']", "[aria-label='stations repository']"];
	await app.sees('button "Initialize Repository" {Unlock this folder to initialize a Git repository} (disabled)', locked);
	expect((await app.look(open)).split("\n").slice(2).map((line) => line.replace(/^\[\d+\] /, ""))).toEqual(["wells doesn't have a Git repository.", 'button "Initialize Repository" {Initialize a local Git repository in wells}']);
	await app.click(`${open} .git-init-btn`);
	await app.sees("AGENTS.md U", open);
	expect([app.there(".git/HEAD"), app.there("../stations/.git"), app.there("../.git")]).toEqual([true, false, false]);
	await app.sees("stations doesn't have a Git repository.", locked);
}));
