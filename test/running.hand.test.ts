// The pieces of work of the day tool (tools/workday/hand.ts), in the running app: a day that takes a wrong step on its own
// says something untrue about the app.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { linesOfWork, WORK, type Driver } from "../tools/workday/hand";
import { CTRL, inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const place = (what: string) => (/^\d+,\d+$/.test(what) ? { x: Number(what.split(",")[0]), y: Number(what.split(",")[1]) } : what);
const handOf = (app: RunningApp, folders: Record<string, string>): Driver => ({
	folders,
	keys: (...combos) => app.keys(...combos),
	type: (text) => app.type(text),
	paste: (text) => app.paste(text),
	click: (what, { button, beside } = {}) => app.click(place(what), { button, ...(beside ? CTRL : {}) }),
	wheel: (by, over) => app.wheel(by, place(over)),
	look: (within) => app.look(within),
	front: () => app.front(),
	measure: (expression) => app.measure(expression),
});
const said = (work: Promise<string>) => work.catch((e: Error) => `FAILED: ${e.message}`);

/** One line of a day's script. */
const working = (app: RunningApp) => {
	const hand = handOf(app, { wells: app.folder });
	return (line: string) => WORK[linesOfWork(line)[0]![0]!]!.do(hand, linesOfWork(line)[0]!.slice(1));
};

test("files are written, staged and committed by the pieces of work of a day", inApp({ files: { ...WELLS, "docs/other/weekly-list.md": "# Another of that name\n" }, git: true }, async (app) => {
	const work = working(app);
	const given = (name: string, text: string) => (writeFileSync(join(app.base, name), text), join(app.base, name));

	// The second of two files with one name, a table, and a script in a folder that is not there yet.
	const page = given("page.md", "---\nstatus: agreed\n---\n\n# The weekly list\n\n- [ ] A \"quoted\" word\n");
	const table = given("wells.csv", 'Well,Name\r\nW-09,"North, low"\r\n');
	const script = given("Dry.ssl", "/* Which wells are dry;\n\n:PROCEDURE Dry;\n:RETURN {};\n:ENDPROC;\n");
	for (const line of [`fill docs/specs/weekly-list.md '${page}'`, `fill registry/wells.csv '${table}'`, `fill src/Dry/Dry.ssl '${script}'`]) await work(line);
	expect(app.disk("docs/specs/weekly-list.md")).toContain("status: agreed");
	expect(app.disk("docs/other/weekly-list.md")).toBe("# Another of that name\n");
	expect(app.disk("registry/wells.csv")).toBe('Well,Name\r\nW-09,"North, low"\r\n');

	await work("stage registry/wells.csv src/Dry/Dry.ssl docs/specs/weekly-list.md");
	await work("unstage docs/specs/weekly-list.md");
	expect(app.git("diff", "--cached", "--name-only")).toBe("registry/wells.csv\nsrc/Dry/Dry.ssl");
	expect(await work('commit "WL-7 The dry wells"')).toContain("WL-7 The dry wells. Left:  M docs/specs/weekly-list.md.");
	expect(app.git("show", "--name-only", "--format=", "HEAD")).toBe("registry/wells.csv\nsrc/Dry/Dry.ssl");
	expect((await app.front()).dialogs).toEqual([]);
}));

test("a question stops the pieces of work of a day until its own words are answered, and what is committed then is pushed", inApp({ files: WELLS, git: true, before: (folder, git) => {
	git("init", "-q", "--bare", join(folder, "..", "origin.git"));
	git("remote", "add", "origin", join(folder, "..", "origin.git"));
	git("push", "-q", "-u", "origin", "main");
	writeFileSync(join(folder, "docs/specs/weekly-list.md"), "# Agreed\n");
} }, async (app) => {
	const work = working(app);
	// With nothing staged the app asks, and nothing else is pressed until the question is answered by its own words.
	expect(await work('commit "WL-7 What was agreed"')).toContain("ASKED:");
	expect(await said(work("open AGENTS.md"))).toContain("Nothing was pressed: this is open in front.");
	expect(await said(work('answer "Discard" "Commit"'))).toContain("Another question is open");
	expect(app.git("log", "--format=%s")).toBe("First");
	await work('answer "Nothing is staged" "Stage"');
	await app.until("the second commit", () => app.git("log", "-1", "--format=%s") === "WL-7 What was agreed");
	await work("push");
	expect(app.git("rev-parse", "origin/main")).toBe(app.git("rev-parse", "main"));
	expect(await said(work("run Git: Pushh"))).toContain('It did not come: the command "Git: Pushh"');
	expect((await app.front()).dialogs).toEqual([]);
}));

test("a ticket is ticked and closed by the pieces of work of a day, and only that ticket", inApp({ files: { ...WELLS, "docs/tickets/WL-71.md": WELLS["docs/tickets/WL-7.md"]!.replaceAll("WL-7", "WL-71") }, beside: { base: { "AGENTS.md": "# Base\n" } } }, async (app) => {
	const hand = handOf(app, { wells: app.folder, base: join(app.base, "work", "base") });
	// Two files of one name, each in a folder of its own.
	for (const path of ["base/AGENTS.md", "AGENTS.md"]) {
		await WORK.open!.do(hand, [path]);
		await app.sees(path === "AGENTS.md" ? "Scripts are in" : "# Base", ".cm-content");
	}
	const ticket = WELLS["docs/tickets/WL-7.md"]!;
	expect(await WORK.tick!.do(hand, ["docs/tickets/WL-7.md"])).toBe("2 ticked in docs/tickets/WL-7.md.");
	expect(app.disk("docs/tickets/WL-7.md")).toBe(ticket.replaceAll("- [ ]", "- [x]"));
	expect(await WORK.close!.do(hand, ["WL-7"])).toContain('Answered "Mark done only".');
	await app.saved("docs/tickets/WL-7.md", (text) => /^status: done$/im.test(text));
	expect(app.disk("docs/tickets/WL-71.md")).toBe(ticket.replaceAll("WL-7", "WL-71"));
}));

test("a script of work is read line by line, with words in quotation marks and without its remarks", () => {
	expect(linesOfWork('# first\nopen docs/a b.md\n\n  commit "WL-7 The \\"dry\\" wells" base\ncommit "WL-7 Gauge #3" base\nfill a.csv \'/tmp/x y.csv\'\n')).toEqual([
		["open", "docs/a", "b.md"],
		["commit", 'WL-7 The "dry" wells', "base"],
		["commit", "WL-7 Gauge #3", "base"],
		["fill", "a.csv", "/tmp/x y.csv"],
	]);
});
