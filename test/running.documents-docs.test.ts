// The list of a project's documents: what it says of each, what is made and changed from it. In the running app.
import { expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { inApp, RIGHT, type RunningApp, SHIFT } from "./runningApp";
import { WELLS } from "./runningProject";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
const PANEL = "aside[aria-label='Side panel']";
const ticket = (key: string, title: string, status: string, ...body: string[]) => lf("---", `ticket: ${key}`, `title: ${title}`, `status: ${status}`, "---", "", `# ${key}: ${title}`, "", ...body);
const EIGHT = ticket("WL-8", "The quarry well is read by hand", "done", "- [x] A form is there.", "- [ ] The form is printed.", "- [ ] It hangs in the hut.");
const NINE = ticket("WL-9", "Rain beside the depth", "open", "No list yet.");
const PROJECT = { ...WELLS, "docs/tickets/WL-8.md": EIGHT, "docs/tickets/WL-9.md": NINE };
const docs = async (app: RunningApp) => {
	await app.click("[title^='Docs: README']");
	await app.sees("WL-9 Rain beside the depth", PANEL);
};
/** What a row says when the mouse rests on how much of its tasks is done. */
const tasks = (app: RunningApp, key: string) => app.measure<string>(`[...document.querySelectorAll("[role=option]")].find((row) => row.textContent.includes("${key}"))?.querySelector(".doc-tasks")?.title ?? "none"`);

test("the list says of each ticket how far it is, and a status that is set there changes that line of its file alone", inApp({ files: PROJECT }, async (app) => {
	await docs(app);
	await app.sees(/option ".*WL-7 The weekly list names every well 0\/2 in progress"/, PANEL);
	await app.sees('option "WL-8 The quarry well is read by hand 2 open done"', PANEL);
	expect(await Promise.all(["WL-7", "WL-8", "WL-9"].map((key) => tasks(app, key)))).toEqual(["0 of 2 items ticked", "done, with something open: 1 of 3 items ticked", "none"]);
	await app.click("WL-8 The quarry well", RIGHT);
	await app.click("Set status");
	await app.sees(/menuitemcheckbox "done".*checked/i);
	await app.click("in progress");
	await app.saved("docs/tickets/WL-8.md", EIGHT.replace("status: done", "status: in progress"));
	await app.sees('option "WL-8 The quarry well is read by hand 1/3 in progress"', PANEL);
	await app.until("nothing is open any more", async () => (await tasks(app, "WL-8")) === "1 of 3 items ticked");
	// What is ticked in the document is counted in the list once it is saved.
	await app.click("WL-8 The quarry well");
	await app.click(".cm-content input[aria-label='Mark task complete']");
	await app.keys("mod+s");
	await app.sees('option "WL-8 The quarry well is read by hand 2/3 in progress"', PANEL);
	// In a ticket with text that is not saved the status is set in that text, and saved with it.
	await app.click(await app.written("It hangs in the hut."));
	await app.keys("end");
	await app.type(" By May.");
	await app.click("WL-8 The quarry well", RIGHT);
	await app.click("Set status");
	// Until the menu is there, "done" is the line of WL-9.
	await app.sees(/menuitemcheckbox "done"/i);
	await app.click("done");
	await app.sees("Status: done. Change it");
	const ticked = EIGHT.replace("status: done", "status: in progress").replace("[ ] The form", "[x] The form");
	expect(app.disk("docs/tickets/WL-8.md")).toBe(ticked);
	await app.keys("mod+s");
	await app.saved("docs/tickets/WL-8.md", ticked.replace("status: in progress", "status: done").replace("hut.", "hut. By May."));
	await app.sees('option "WL-8 The quarry well is read by hand 1 open done"', PANEL);
	expect((await app.front()).notices).toEqual([]);
}));

test("a document still has its template's text until somebody writes in it, and a decision that is made gets the next number", inApp({ files: { ...PROJECT, "docs/drain.md": lf("# Drain the shaft", "", "One sentence on what this builds, and for whom."), "docs/dry.md": lf("# Dry wells", "", "One sentence on a dry well."), "docs/knowledge/decisions/0007-metres.md": lf("---", "status: accepted", "---", "", "# Depths are in metres") } }, async (app) => {
	await docs(app);
	await app.sees('option "Drain the shaft template"', PANEL);
	await app.sees('option "Dry wells"', PANEL);
	await app.open("drain.md");
	await app.toEnd();
	await app.keys("up", "end", "shift+home");
	await app.type("Pump it dry.");
	await app.keys("mod+s");
	await app.saved("docs/drain.md", lf("# Drain the shaft", "", "Pump it dry."));
	await app.sees('option "Drain the shaft"', PANEL);
	await app.click("New document");
	await app.click("Decision");
	await app.sees("The decision, in a few words");
	await app.type("Read the gauge at 12:00, not later?");
	await app.keys("enter");
	await app.sees('option "Read the gauge at 12:00, not later? template proposed" (selected)', PANEL);
	expect(readdirSync(app.path("docs/knowledge/decisions")).sort()).toEqual(["0007-metres.md", "0008-read-the-gauge-at-12-00-not-later.md"]);
	await app.comesTo("the document editor");
}));

test("tickets that are read in from a list bring what is new, and one that was changed meanwhile is left alone and named", inApp({ files: { ...PROJECT, "incoming/tickets.csv": lf("Issue key,Summary,Status,Issue Type", "WL-8,The quarry well is read by hand,Waiting,Task", '"WL-9","Rain, beside the depth",open,Task', "WL-10,Snow on the gauge,open,Bug") } }, async (app) => {
	await docs(app);
	await app.command("Import tickets");
	await app.click("tickets.csv");
	await app.sees("2 tickets here differ from the export");
	const mine = NINE.replace("No list yet.", "Asked again.");
	writeFileSync(app.path("docs/tickets/WL-9.md"), mine);
	await app.click("Take the 2 where only fields differ");
	const said = ["ERROR WL-9 has changed since the export was read. Import again to compare it as it is now.", "3 tickets: 1 new, 1 updated, 1 kept as yours, where the export differs."];
	await app.until("both are said", async () => (await app.front()).notices.sort().join() === said.sort().join());
	expect(app.disk("docs/tickets/WL-9.md")).toBe(mine);
	expect(app.disk("docs/tickets/WL-8.md")).toBe(EIGHT.replace("status: done\n", "status: Waiting\ntype: Task\n"));
	expect(app.disk("docs/tickets/WL-10.md")).toStartWith("---\nticket: WL-10\ntitle: Snow on the gauge\n");
	await app.sees(/option "WL-10 Snow on the gauge/, PANEL);
}));

test("the tags of the documents are listed without what only looks like one, and a tag shows the documents it is in", inApp({ files: { ...PROJECT, "docs/code.md": lf("# Code", "", ...Array(8).fill("<!-- a remark -->"), "", "```", "#ab", "```", "", "A #frost word, `#none`, and #12."), "docs/ice.md": lf("---", "tags: [frost, Snow-line]", "---", "", "# Ice") } }, async (app) => {
	await docs(app);
	await app.sees('option "#frost 2"', PANEL);
	expect((await app.look(PANEL)).match(/option "#[^"]*"/g)).toEqual(['option "#frost 2"', 'option "#Snow-line 1"']);
	await app.click("[title^='#frost (2 documents)']");
	await app.seesNo("WL-9 Rain", PANEL);
	const rows = (await app.look(PANEL)).match(/option "(?!#)[^"]*"/g);
	expect(rows).toEqual(['option "Code"', 'option "Ice"']);
}));

test("a tag that no document has yet is typed once for the documents that are picked: the box for a new one begins with it", inApp({ files: { ...PROJECT, "docs/code.md": lf("# Code", "", "A #frost mark.") } }, async (app) => {
	await docs(app);
	await app.click("WL-8 The quarry well", SHIFT);
	await app.click("WL-9 Rain beside", SHIFT);
	await app.click("Add tag…");
	await app.sees('option "#frost', "[role=dialog]");
	await app.type("by-hand");
	await app.keys("enter");
	await app.until("the box begins with it", async () => (await app.look("[role=dialog]")).includes('= "by-hand"'));
	await app.keys("enter");
	await app.click("Add #by-hand to 2 documents");
	for (const key of ["WL-8", "WL-9"]) await app.until(`${key} has it`, () => /^tags: \[by-hand\]$/m.test(app.disk(`docs/tickets/${key}.md`)));
}));

test("a document that is made from a template of the project asks for what the template asks for, in a box with no more in it than the template suggests", inApp({ files: { ...PROJECT, "docs/templates/Visit.md": '# <% tp.system.prompt("Which well", null, true) %>\n\nRead by <% tp.system.prompt("By whom", "hand") %>.\n' }, settings: { templatesFolder: "docs/templates" } }, async (app) => {
	await docs(app);
	await app.click("New document");
	await app.click("From template");
	await app.click("Visit");
	await app.sees("Title for new Visit");
	await app.type("Mill visit");
	await app.keys("enter");
	await app.sees('combobox "File name" (expanded, = "Mill-visit.md"');
	await app.keys("enter");
	await app.sees('textbox "Which well" (HAS THE KEYBOARD)');
	await app.type("W-01");
	await app.keys("enter");
	await app.sees('textbox "By whom" (= "hand", HAS THE KEYBOARD)');
	await app.keys("enter", "mod+s");
	await app.saved("docs/Mill-visit.md", "# W-01\n\nRead by hand.\n");
	await app.comesTo("the document editor");
}));
