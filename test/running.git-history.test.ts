// The everyday task `commit` (docs/qa/README.md) with what was done before, in the running app: a commit taken back or
// brought over, changes put aside, the files changed since a delivery, a comparison, who wrote a line, a ticket's commits.
import { expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, RIGHT, type RunningApp } from "./runningApp";
import { REPORT, WELLS } from "./runningProject";

/** Until Source control lists just this, as `Staged Changes: a.md M | Changes: b.md U`. */
const lists = (app: RunningApp, wanted: string) => {
	let now = "";
	return app.until(() => `Source control lists ${wanted || "nothing"}. It lists ${now}`, async () => {
		const sections: string[] = [];
		for (const [, head, row] of (await app.look("[data-panel=git]")).matchAll(/^\[\d+\] (?:button "(Merge Changes|Staged Changes|Changes)"|option "([^"]*)")/gm)) {
			if (head) sections.push(`${head}: `);
			else sections.push(`${sections.pop() ?? ""}${row}, `);
		}
		return (now = sections.map((each) => each.replace(/, $/, "")).join(" | ")) === wanted;
	});
};

type Git = (...args: string[]) => string;
const SEED = WELLS["schema/seed.sql"]!;
/** Writes files and commits everything there is. */
const commit = (folder: string, git: Git, words: string, files: Record<string, string>, ...more: string[]) => {
	for (const [path, text] of Object.entries(files)) writeFileSync(join(folder, path), text);
	git("add", "-A");
	git("commit", "-q", "-m", words, ...more);
};
/** The number `look` gives a row of the graph. */
const commitRow = async (app: RunningApp, words: string) => new RegExp(`^\\[(\\d+)\\] button "${words}`, "m").exec(await app.look("[aria-label='Commit graph']"))?.[1] ?? "no such commit";

test("a commit is taken back from the graph into the staged changes and given up again, and one of another branch comes over with its author", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("switch", "-q", "-c", "maintenance/5.1");
	commit(folder, git, "WL-7 The quarry is deeper", { "schema/seed.sql": SEED.replace("8.1", "8.3") }, "--author", "Kim Holt <kim@example.test>", "--date", "2025-03-01T10:00:00Z");
	commit(folder, git, "Only for 5.1", { "AGENTS.md": "# 5.1\n" });
	git("switch", "-q", "main");
	commit(folder, git, "WL-7 All wells", { "src/Reports/Weekly.ssl": `${REPORT}/* All;\n`, "docs/new v2.md": "# New\n" });
	commit(folder, git, "Later", { "registry/wells.csv": "Well\r\nW-01\r\n" });
} }, async (app) => {
	const tip = app.git("rev-parse", "HEAD");
	await app.open("Weekly.ssl");
	await app.sees("/* All;", "main");
	await app.keys("mod+alt+g");
	await app.sees("WL-7 All wells");
	await app.click(await commitRow(app, "WL-7 All wells"), RIGHT);
	await app.click("Revert Commit…");
	await lists(app, "Staged Changes: new v2.md docs D, Weekly.ssl src/Reports M");
	await app.seesNo("/* All;", "main");
	expect([app.git("rev-parse", "HEAD"), app.disk("src/Reports/Weekly.ssl"), app.there("docs/new v2.md"), app.disk("registry/wells.csv")]).toEqual([tip, REPORT, false, "Well\r\nW-01\r\n"]);
	await app.sees('"Commit message" (= "WL-7 Revert "All wells" This reverts commit');
	await app.command("Git: Abort Merge");
	await app.click("Give up the revert");
	await lists(app, "");
	await app.sees("/* All;", "main");
	expect([app.disk("docs/new v2.md"), app.git("status", "--porcelain")]).toEqual(["# New\n", ""]);

	await app.command("Git: Cherry-Pick…");
	await app.sees("Bring a commit of maintenance/5.1 over to main");
	await app.type("quarry");
	await app.sees("Kim Holt");
	await app.seesNo("Only for 5.1 ");
	await app.keys("enter");
	await app.sees(/Brought [0-9a-f]{7} "WL-7 The quarry is deeper" over to main\./);
	expect(app.git("log", "-1", "--format=%P %an %at %s", "--name-only")).toBe(`${tip} Kim Holt ${Date.UTC(2025, 2, 1, 10) / 1000} WL-7 The quarry is deeper\n\nschema/seed.sql`);
	expect([app.disk("schema/seed.sql"), app.disk("AGENTS.md")]).toEqual([SEED.replace("8.1", "8.3"), WELLS["AGENTS.md"]!]);
}));

test("changes are put aside with the new file, come back after they were dropped by mistake, and stay aside while they do not fit", inApp({ files: WELLS, git: true }, async (app) => {
	const [mine, fresh] = [`${REPORT}/* Mine;\n`, "# Größe\r\n"];
	writeFileSync(app.path("src/Reports/Weekly.ssl"), mine);
	writeFileSync(app.path("docs/Größe v1.2.md"), fresh);
	await app.open("Weekly.ssl");
	await app.sees("/* Mine;", "main");
	await app.keys("mod+alt+g");
	await lists(app, "Changes: Größe v1.2.md docs U, Weekly.ssl src/Reports M");
	await app.command("Git: Stash…");
	await app.sees("Stash changes… 1 changed file. Größe v1.2.md, which is new, stays");
	await app.click("Stash changes and new files… 1 changed file, 1 new");
	await app.sees("What is it? (optional)");
	await app.type("Before the pumps");
	await app.keys("enter");
	await app.seesNo("/* Mine;", "main");
	await app.click("1 stash Shut.");
	expect([app.disk("src/Reports/Weekly.ssl"), app.there("docs/Größe v1.2.md"), app.git("stash", "list", "--format=%gs")]).toEqual([REPORT, false, "On main: Before the pumps"]);
	await app.click("Before the pumps", RIGHT);
	await app.click("Drop…");
	await app.sees('Drop the stash "Before the pumps"? A change that is only in it goes with it.');
	await app.click("Drop it");
	await app.until("it is dropped", () => app.git("stash", "list") === "");
	await app.click("Undo");
	await app.until("it is in the list again", () => app.git("stash", "list", "--format=%gs") === "On main: Before the pumps");

	writeFileSync(app.path("src/Reports/Weekly.ssl"), `/* Other;\n${REPORT}`);
	await lists(app, "Changes: Weekly.ssl src/Reports M, 1 stash Open., Before the pumps");
	await app.command("Git: Pop Latest Stash");
	// git has put the new file back all the same: that is said, and it is not in the way of the next try.
	await app.sees('Of the stash "Before the pumps" only Größe v1.2.md is back. src/Reports/Weekly.ssl has changes that are not committed. Commit or stash them first.');
	expect([app.disk("src/Reports/Weekly.ssl"), app.disk("docs/Größe v1.2.md"), app.git("stash", "list", "--format=%gs")]).toEqual([`/* Other;\n${REPORT}`, fresh, "On main: Before the pumps"]);
	writeFileSync(app.path("src/Reports/Weekly.ssl"), REPORT);
	await lists(app, "Changes: Größe v1.2.md docs U, 1 stash Open., Before the pumps");
	await app.command("Git: Pop Latest Stash");
	await lists(app, "Changes: Größe v1.2.md docs U, Weekly.ssl src/Reports M");
	await app.sees("/* Mine;", "main");
	expect([app.disk("src/Reports/Weekly.ssl"), app.disk("docs/Größe v1.2.md"), app.git("stash", "list")]).toEqual([mine, fresh, ""]);
}));

test("the files changed since a delivery are listed with change and ticket, without the one that differs only in its line ends", inApp({ files: { ...WELLS, "docs/old, v1.md": "# Old\n" }, git: true, before: (folder, git) => {
	git("tag", "-a", "v5.1", "-m", "Delivered");
	commit(folder, git, "Line ends", { "registry/wells.csv": WELLS["registry/wells.csv"]!.replaceAll("\r\n", "\n") });
	commit(folder, git, "WL-7 All wells", { "src/Reports/Weekly.ssl": `${REPORT}/* All;\n`, "docs/new v2.md": "# New\n" });
	git("rm", "-q", "docs/old, v1.md");
	git("commit", "-q", "-m", "Gone");
	appendFileSync(join(folder, "AGENTS.md"), "Not committed\n");
} }, async (app) => {
	await app.command("Git: Files Changed Since…");
	await app.type("v5.1");
	await app.keys("enter");
	await app.sees("4 files have changed since v5.1. One of them differs only in line ends or blanks at line ends.");
	await app.click("Leave out");
	await app.sees('"File name" (expanded, = "changed-since-v5.1.csv"');
	await app.click("Save");
	const gone = app.git("rev-parse", "--short=7", "HEAD");
	await app.until("the list is there", () => app.there("changed-since-v5.1.csv"));
	expect(app.disk("changed-since-v5.1.csv")).toBe(`File,Change,Tickets,Note\ndocs/new v2.md,ADDED,WL-7,\n"docs/old, v1.md",DELETED,,No ticket named in ${gone} Gone\nsrc/Reports/Weekly.ssl,CHANGED,WL-7,\n`);
	await app.sees("Showing 3 /3 rows");
	expect((await app.front()).notices).toEqual(["3 files changed since v5.1, in 2 commits. 1 commit names no ticket: the Note column says which. Changes that are not committed yet are not in it."]);
	expect(app.git("status", "--porcelain")).toBe(" M AGENTS.md\n?? changed-since-v5.1.csv");
}));

const readings = (changed: Record<number, string> = {}) => Array.from({ length: 120 }, (_, i) => changed[i + 1] ?? `/* Reading ${i + 1};\r\n`).join("");
test("a comparison steps from change to change in both layouts, the file opens at the one in sight, and Escape goes back to the list", inApp({ files: { ...WELLS, "src/v1.2/Rain.ssl": readings() }, git: true }, async (app) => {
	const text = readings({ 5: "/* Changed 5;\r\n", 60: "", 100: "/* Reading 100;\r\n/* New 100a;\r\n" });
	writeFileSync(app.path("src/v1.2/Rain.ssl"), text);
	writeFileSync(app.path("AGENTS.md"), "# Wells\n\nScripts are in `src`.\n");
	const at = (lines: string) => app.until(`the cursor is at ${lines}`, async () => (await app.measure<string[]>("[...document.querySelectorAll('.monaco-editor .active-line-number')].map((e) => e.textContent)")).join() === lines);
	await app.keys("mod+alt+g");
	await app.click("Rain.ssl src/v1.2 M");
	await app.sees("2 lines added or changed, 2 lines removed or changed");
	await at("1,5");
	await app.keys("alt+f5", "alt+f5");
	await app.sees("/* New 100a;", "main");
	await app.click("Inline");
	await app.sees(/"Inline" \{[^}]*\} \(pressed/);
	await at("100");
	await app.keys("alt+f5");
	await at("1,5");
	await app.keys("alt+shift+f5");
	await at("100");
	await app.click("Open file");
	await app.seesNo("Rain.ssl (diff)");
	await at("100");
	await app.until("the file has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("alt+f5");
	await at("5");

	await app.click("AGENTS.md M");
	await app.sees('"Rendered" {Show rendered Markdown diff side by side with inline highlights} (pressed)');
	await app.sees("Scripts are in src .");
	await app.keys("escape");
	await app.seesNo("AGENTS.md (diff)");
	expect([await app.keyboard(), app.disk("src/v1.2/Rain.ssl") === text, app.git("diff", "--cached", "--name-only")]).toEqual(['option "AGENTS.md M"', true, ""]);
}));

test("who wrote a line is told for a file that was renamed since, with what that commit did there and its ticket", inApp({ files: WELLS, git: true, before: (folder, git) => {
	commit(folder, git, "wl-7 The dry wells too", { "src/Reports/Weekly.ssl": REPORT.replace("The weekly list", "The dry wells") }, "--author", "Kim Holt <kim@example.test>", "--date", "2025-03-01T10:00:00Z");
	git("mv", "src/Reports/Weekly.ssl", "src/Reports/Weekly v1.2.ssl");
	git("commit", "-q", "-m", "Renamed");
} }, async (app) => {
	const sha = app.git("rev-parse", "--short=7", "HEAD~1");
	await app.open("Weekly v1.2.ssl");
	await app.sees("The dry wells", "main");
	await app.command("Git: Show Line Commit & Ticket");
	await app.sees(`Weekly v1.2.ssl:1 · ${sha} (Kim Holt, 2025-03-01)`);
	await app.keys("enter");
	await app.sees(`${sha} (Kim Holt, 2025-03-01) — wl-7 The dry wells too. Nothing here changes the file.`);
	await app.sees("1 line added or changed, 1 line removed or changed");
	await app.sees("1 | /* The weekly list of the wells;", "main");
	await app.keys("escape");
	await app.seesNo("(diff)");
	await app.until("the script has the keyboard", async () => (await app.keyboard()) === "the code editor");

	// A line that is in no commit yet says so.
	await app.keys("mod+end");
	await app.type("/* Mine;");
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly v1.2.ssl", `${REPORT.replace("The weekly list", "The dry wells")}/* Mine;`);
	await app.command("Git: Show Line Commit & Ticket");
	await app.sees("Line 12 of Weekly v1.2.ssl has uncommitted local changes.");
	await app.keys("mod+home");
	await app.command("Git: Show Line Commit & Ticket");
	await app.click("Open ticket wl-7 The weekly list names every well");
	await app.sees("It has one well only.", "main");
	expect((await app.look("main")).includes('tab "WL-7.md"')).toBe(true);
}));

test("the commits of a ticket are listed with their files, one is looked at, and they are written into the ticket", inApp({ files: WELLS, git: true, before: (folder, git) => {
	commit(folder, git, "WL-7 The quarry is deeper", { "schema/seed.sql": SEED.replace("8.1", "8.3") });
	commit(folder, git, "WL-70 Another ticket", { "AGENTS.md": "# Seventy\n" });
	commit(folder, git, "wl-7 All wells", { "src/Reports/Weekly.ssl": `${REPORT}/* All;\n`, "docs/new v2.md": "# New\n" });
} }, async (app) => {
	await app.keys("mod+alt+g");
	await app.click("TICKET COMMITS · WL-7 2");
	const [first, last] = [app.git("rev-parse", "--short=7", "HEAD~2"), app.git("rev-parse", "--short=7", "HEAD")];
	const log = "[aria-label='Commits mentioning WL-7']";
	await app.sees("A docs/new v2.md", log);
	expect((await app.look(log)).split("\n").filter((line) => /^[0-9a-f]{7}$/.test(line))).toEqual([last, first]);
	await app.click("M schema/seed.sql");
	await app.sees(`${first} (WL-7 The quarry is deeper) — commit diff for schema/seed.sql. Nothing here changes the file.`);
	await app.sees("2 | INSERT INTO WELLS (WELL, NAME, DEPTH) VALUES ('W-02', 'Quarry', 8.3);", "main");
	const day = (at: string) => app.git("log", "-1", "--format=%as", at);
	const says = `### WL-7 — The weekly list names every well\n\n- \`${last}\` (${day(last)}) wl-7 All wells — \`docs/new v2.md\`, \`src/Reports/Weekly.ssl\`\n- \`${first}\` (${day(first)}) WL-7 The quarry is deeper — \`schema/seed.sql\`\n`;
	await app.click("Copy ticket changelog");
	await app.sees("Copied WL-7 changelog.");
	expect((await app.clipboard()).trimEnd()).toBe(says.trimEnd());
	await app.click("Append to ticket");
	await app.sees("Appended note to WL-7.");
	const ticket = app.disk("docs/tickets/WL-7.md");
	expect([ticket.startsWith(`${WELLS["docs/tickets/WL-7.md"]}\n## `), ticket.endsWith(`\n\n${says}`), app.git("status", "--porcelain")]).toEqual([true, true, " M docs/tickets/WL-7.md"]);
	await app.sees('tab "WL-7.md"', "main");
}));
