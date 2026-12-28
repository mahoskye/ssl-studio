// The everyday task `commit` (docs/qa/README.md) with branches, in the running app: made, gone to and merged, a conflict
// settled in the file, and a merge given up.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, type RunningApp } from "./runningApp";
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
/** Whether git has exactly this at a place: `:a.md` is what is staged of it, `HEAD:a.md` what is committed. To the byte, line ends and all. */
const has = (app: RunningApp, place: string, text: string) => app.git("rev-parse", place) === createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
const message = async (app: RunningApp) => (await app.look(".git-commit")).match(/textbox "Commit message"(?: \((?:= "(.*?)")?(?:, )?(?:HAS THE KEYBOARD)?\))?$/m)?.[1] ?? "";

const RAIN = "src/v1.2/Rain.ssl";
const readings = (changed: Record<number, string> = {}) => Array.from({ length: 40 }, (_, at) => changed[at + 1] ?? `/* Reading ${at + 1};`).join("\r\n") + "\r\n";
/** Which panel is at the side, by its title. */
const panel = async (app: RunningApp) => (await app.look("aside")).split("\n")[1];
/**
 * Presses the words over the first conflict in sight, until the lines are as they are to be: for half a second after a
 * conflict is settled the words over the next one do nothing yet.
 */
const take = async (app: RunningApp, words: string, then: RegExp) => {
	const done = async () => then.test(await app.look(".monaco-editor"));
	for (let tries = 0; tries < 5 && !(await done()); tries++) {
		let at: { x: number; y: number } | null = null;
		await app.until(`"${words}" stands over a conflict`, async () => Boolean((at = await app.measure(`(() => {
			const top = (each) => each.getBoundingClientRect().top;
			const marks = [...document.querySelectorAll(".view-lines .view-line")].filter((line) => line.textContent.startsWith("<<<<<<<")).map(top);
			const said = [...document.querySelectorAll(".codelens-decoration a")].filter((a) => a.textContent === ${JSON.stringify(words)} && getComputedStyle(a).visibility !== "hidden" && Math.abs(top(a) + a.offsetHeight - Math.min(...marks)) < 12)[0]?.getBoundingClientRect();
			return said ? { x: said.left + said.width / 2, y: said.top + said.height / 2 } : null;
		})()`))));
		await app.click(at!);
		await app.until("the lines are as they are to be", done, 2000).catch(() => {});
	}
	await app.sees(then, ".monaco-editor");
};

/** Two branches from one commit: what each makes of the files, `null` for one it removes. */
const apart = (there: Record<string, string | null>, here: Record<string, string | null>) => (folder: string, git: (...args: string[]) => string) => {
	const commit = (words: string, files: Record<string, string | null>) => {
		for (const [path, text] of Object.entries(files)) text === null ? rmSync(join(folder, path)) : writeFileSync(join(folder, path), text);
		git("commit", "-q", "-a", "-m", words);
	};
	git("switch", "-q", "-c", "WL-8-snow");
	commit("WL-8 Snow", there);
	git("switch", "-q", "main");
	commit("Main went on", here);
};
const merge = async (app: RunningApp) => {
	await app.command("Git: Merge Branch…");
	await app.sees("Merge into main");
	await app.keys("enter");
};

test("the conflicts of a script are settled with both, what comes in and what is here, and the merge is committed with just that", inApp({ files: { ...WELLS, [RAIN]: readings() }, git: true, before: apart(
	{ [RAIN]: readings({ 3: "/* Three there;", 10: "/* Ten there;\r\n/* And a half;", 30: "/* Thirty there;" }), "AGENTS.md": "# Snow\n" },
	{ [RAIN]: readings({ 3: "/* Three here;", 10: "/* Ten here;", 30: "/* Thirty here;" }) },
) }, async (app) => {
	const [here, there] = [app.git("rev-parse", "main"), app.git("rev-parse", "WL-8-snow")];
	await merge(app);
	await app.sees("Three there");
	await lists(app, "Merge Changes: Rain.ssl src/v1.2 ! | Staged Changes: AGENTS.md M");
	expect((await app.front()).notices).toEqual(["The merge of WL-8-snow into main is not finished: Rain.ssl is in conflict. Settle it, then commit."]);
	await take(app, "Accept both", / 3 \| \/\* Three here;\n +4 \| \/\* Three there;\n +5 \| \/\* Reading 4;/);
	await take(app, "Accept incoming", / 10 \| \/\* Reading 9;\n +11 \| \/\* Ten there;\n +12 \| \/\* And a half;\n +13 \| \/\* Reading 11;/);
	await app.command("Merge Conflict: Next Conflict");
	await app.sees("Thirty there");
	await take(app, "Accept current", / 32 \| \/\* Thirty here;\n +33 \| \/\* Reading 31;/);
	await app.sees("No conflict is left in Rain.ssl.");
	expect(app.disk(RAIN)).toContain("<<<<<<< HEAD");
	await app.click("Save and stage");
	await lists(app, "Staged Changes: AGENTS.md M, Rain.ssl src/v1.2 M");
	// It was the last one: the keyboard is at the message, which is there, and nothing is committed before it is asked for.
	await app.until("the keyboard is at the message", async () => (await app.keyboard()) === 'textbox "Commit message"');
	expect([app.git("rev-parse", "HEAD"), await message(app)]).toEqual([here, "Merge branch 'WL-8-snow'"]);
	await app.keys("mod+enter");
	await lists(app, "");
	const settled = readings({ 3: "/* Three here;\r\n/* Three there;", 10: "/* Ten there;\r\n/* And a half;", 30: "/* Thirty here;" });
	expect([app.git("log", "-1", "--format=%P %s"), has(app, `HEAD:${RAIN}`, settled), app.disk(RAIN) === settled, app.git("status", "--porcelain")]).toEqual([`${here} ${there} Merge branch 'WL-8-snow'`, true, true, ""]);
}));

test("a table in conflict is put right by hand, a file that one side removed is asked about, and no commit is made before both are settled", inApp({ files: { ...WELLS, "registry/wells.csv": "Well,Depth\r\nW-01,1\r\n" }, git: true, before: apart(
	{ "registry/wells.csv": "Well,Depth\r\nW-01,1\r\nW-02,2\r\n", "schema/seed.sql": null },
	{ "registry/wells.csv": "Well,Depth\r\nW-01,1.5\r\n", "schema/seed.sql": "-- Changed\n" },
) }, async (app) => {
	const [here, there] = [app.git("rev-parse", "main"), app.git("rev-parse", "WL-8-snow")];
	await merge(app);
	await app.sees("<<<<<<< HEAD");
	await lists(app, "Merge Changes: wells.csv registry !, seed.sql schema !");
	// The three marks go, and the older of the two lines for W-01.
	await app.keys("mod+home", "down", "mod+shift+k", "down", "mod+shift+k", "mod+shift+k", "down", "mod+shift+k", "mod+s");
	const table = "Well,Depth\r\nW-01,1.5\r\nW-02,2\r\n";
	await app.saved("registry/wells.csv", table);
	await lists(app, "Merge Changes: wells.csv registry, seed.sql schema !");
	await app.click("Commit message");
	await app.keys("mod+enter");
	await app.until("it is said why not", async () => (await app.front()).notices.some((said) => said.startsWith("seed.sql: git could not bring the two sides together.")));
	expect(app.git("rev-parse", "HEAD")).toBe(here);

	await app.click("Go to the conflict");
	await app.sees("Accept current Keep the file as it is here");
	await app.click("Accept incoming Remove it here too");
	await lists(app, "Merge Changes: wells.csv registry | Staged Changes: seed.sql schema D");
	await app.click("Commit message");
	await app.keys("mod+enter");
	await app.sees("wells.csv has no conflict left. Stage it and commit?");
	await app.click("Stage and commit");
	await lists(app, "");
	expect([app.git("log", "-1", "--format=%P"), has(app, "HEAD:registry/wells.csv", table), app.git("ls-files", "schema"), app.there("schema/seed.sql")]).toEqual([`${here} ${there}`, true, "schema/tables.sql", false]);
}));

test("a merge that is given up puts its files back and leaves what was changed beside it", inApp({ files: WELLS, git: true, before: (folder, git) => {
	apart({ "AGENTS.md": "# There\n", "schema/seed.sql": "-- There\n" }, { "AGENTS.md": "# Here\n" })(folder, git);
	appendFileSync(join(folder, "registry/wells.csv"), "W-04,Weir,2.00,\r\n");
} }, async (app) => {
	const [here, table] = [app.git("rev-parse", "main"), app.disk("registry/wells.csv")];
	await merge(app);
	await lists(app, "Merge Changes: AGENTS.md ! | Staged Changes: seed.sql schema M | Changes: wells.csv registry M");
	// Staged with the rest, a change that is none of the merge's would go with it.
	await app.command("Git: Stage All Changes");
	const ALL = "Merge Changes: AGENTS.md ! | Staged Changes: wells.csv registry M, seed.sql schema M";
	await lists(app, ALL);
	await app.sees("Not staged: AGENTS.md is still in conflict.");
	await app.command("Git: Abort Merge");
	await app.sees("Give up the merge that is under way? What was settled or changed in its files since is lost, and they are as they were before it. Changes in other files stay.");
	await app.keys("escape");
	await lists(app, ALL);
	await app.command("Git: Abort Merge");
	await app.click("Give up the merge");
	await lists(app, "Changes: wells.csv registry M");
	expect([app.git("rev-parse", "HEAD"), app.disk("AGENTS.md"), app.disk("schema/seed.sql"), app.disk("registry/wells.csv"), await message(app)]).toEqual([here, "# Here\n", WELLS["schema/seed.sql"]!, table, ""]);
	await app.sees("# Here", "main");
	expect((await app.front()).notices).toContain("The merge was given up: its files are as they were before it. What you changed in wells.csv is still there.");
}));

test("a branch is made with its ticket and takes changes along, going back brings the open file with it, and what git would write over stops it", inApp({ files: WELLS, git: true }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("The weekly list of the wells");
	await app.keys("mod+end");
	await app.type("/* Mine;");
	await app.keys("mod+alt+g");
	const goTo = async (words: string) => {
		await app.command("Git: Switch Branch…");
		await app.sees("Switch Git branch (current: ");
		await app.type(words);
		await app.keys("enter");
	};
	await goTo("create new");
	await app.sees("Name of the new branch");
	await app.type("WL-7 dry wells");
	await app.keys("enter");
	await app.until("the branch is there", () => app.git("branch", "--show-current") === "WL-7-dry-wells");
	await app.sees("/* Mine;", "main");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
	await app.keys("mod+s");
	await lists(app, "Changes: Weekly.ssl src/Reports M");
	app.git("commit", "-q", "-a", "-m", "WL-7 Mine");
	await lists(app, "");

	await goTo("main");
	await app.until("main is checked out", () => app.git("branch", "--show-current") === "main");
	await app.seesNo("/* Mine;", "main");
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+end");
	await app.type("/* Other;");
	await goTo("WL-7");
	await app.sees('Weekly.ssl has unsaved changes before switching to branch "WL-7-dry-wells". Save first?');
	await app.click("Save all & continue");
	await app.sees(/changes to the following files would be overwritten by checkout: src\/Reports\/Weekly\.ssl/);
	expect([app.git("branch", "--show-current"), app.disk("src/Reports/Weekly.ssl")]).toEqual(["main", `${REPORT}/* Other;`]);
}));

test("a branch that only the remote has is told by its last commit, and going to it makes it here, with the change that is under way", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("init", "-q", "--bare", join(folder, "..", "origin.git"));
	git("remote", "add", "origin", join(folder, "..", "origin.git"));
	git("switch", "-q", "-c", "WL-9-frost");
	appendFileSync(join(folder, "AGENTS.md"), "Frost\n");
	git("commit", "-q", "-a", "-m", "WL-9 Frost in the wells");
	git("push", "-q", "origin", "main", "WL-9-frost");
	git("switch", "-q", "main");
	git("branch", "-q", "-D", "WL-9-frost");
	appendFileSync(join(folder, "src/Reports/Weekly.ssl"), "/* Mine;\n");
} }, async (app) => {
	await app.command("Git: Switch Branch…");
	await app.sees("Switch Git branch (current: main)");
	const offered = (await app.look("[role=listbox]")).split("\n").map((line) => /option "([^"]*)"/.exec(line)?.[1]).filter(Boolean);
	expect(offered.slice(0, 2)).toEqual(["main First", "origin/WL-9-frost not here yet WL-9 Frost in the wells"]);
	await app.type("frost");
	await app.keys("enter");
	await app.until("the branch is made here", () => app.git("status", "--porcelain", "--branch") === "## WL-9-frost...origin/WL-9-frost\n M src/Reports/Weekly.ssl");
	expect([app.disk("AGENTS.md"), app.disk("src/Reports/Weekly.ssl")]).toEqual([`${WELLS["AGENTS.md"]}Frost\n`, `${REPORT}/* Mine;\n`]);
	await app.keys("mod+alt+g");
	await app.sees("Branch WL-9-frost (follows origin/WL-9-frost).");
	await lists(app, "Changes: Weekly.ssl src/Reports M");
	expect((await app.front()).notices).toEqual([]);
}));

test("a merge leaves the panel that is in front, a finished branch gets a commit of its own when asked, and only a merge that a hook stops opens Source control", inApp({ files: WELLS, git: true, before: (folder, git) => {
	for (const [branch, path] of [["WL-8-snow", "AGENTS.md"], ["v1.2/rain", "schema/seed.sql"]] as const) {
		git("switch", "-q", "-c", branch, "main");
		appendFileSync(join(folder, path), "-- More\n");
		git("commit", "-q", "-a", "-m", `More on ${branch}`);
	}
	git("switch", "-q", "main");
} }, async (app) => {
	const tip = (name: string) => app.git("rev-parse", name);
	const [main, snow, rain] = [tip("main"), tip("WL-8-snow"), tip("v1.2/rain")];
	await app.keys("mod+shift+e");
	await app.command("Git: Merge Branch…");
	await app.sees("Merge into main");
	await app.type("snow");
	await app.keys("enter");
	await app.sees("main has nothing that WL-8-snow does not have.");
	await app.click("With a merge commit");
	await app.until("it is merged", () => tip("main^2") === snow);
	expect([tip("main^1"), app.disk("AGENTS.md")]).toEqual([main, `${WELLS["AGENTS.md"]}-- More\n`]);
	await app.sees("Merged WL-8-snow into main: 1 commit.");
	expect(await panel(app)).toBe("Explorer");

	const merged = tip("main");
	writeFileSync(app.path(".git/hooks/pre-merge-commit"), "#!/bin/sh\necho 'Not on a Friday' >&2\nexit 1\n", { mode: 0o755 });
	await app.command("Git: Merge Branch…");
	await app.sees("Merge into main");
	await app.type("rain");
	await app.keys("enter");
	await app.sees("v1.2/rain is merged and staged, but git did not commit it. Commit it, or give the merge up. git said: Not on a Friday");
	await lists(app, "Staged Changes: seed.sql schema M");
	rmSync(app.path(".git/hooks/pre-merge-commit"));
	await app.click("Commit message");
	await app.keys("mod+enter");
	await lists(app, "");
	expect(app.git("log", "-1", "--format=%P %s")).toBe(`${merged} ${rain} Merge branch 'v1.2/rain'`);
}));
