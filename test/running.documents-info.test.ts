// The panel beside a document: its properties, the tickets it is linked to, its links and its outline. In the running app.
import { expect, test } from "bun:test";
import { inApp, RIGHT, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
const PANEL = "aside[aria-label='Right panel']";
const TICKETS = "[aria-label='Linked tickets']";
const LINKS = "[aria-label='Document links inspector']";
const about = (front: string, title: string, ...more: string[]) => lf("---", front, "status: open", "---", "", `# ${title}`, "", ...more);
/** Two tickets, and one document of each kind that belongs to a ticket. */
const PROJECT = {
	...WELLS,
	"docs/tickets/WL-8.md": lf("---", "ticket: WL-8", "title: The quarry well is read by hand", "status: done", "plans: [design/Reading.plan.json]", "---", "", "# WL-8: The quarry well is read by hand", "", "- [x] A form is there.", "- [ ] It is printed."),
	"docs/knowledge/decisions/0001-metres.md": about("ticket: WL-7", "Depths are in metres"),
	"docs/knowledge/questions/who-reads.md": about("tickets: [WL-7, WL-8]", "Who reads the quarry well?"),
	"docs/knowledge/reference/gauge.md": about("ticket: wl-8", "How a gauge is read", "The Weekly List has it."),
	"docs/knowledge/reference/reading.md": lf("# The steps of a reading"),
	"design/Reading.plan.md": lf("# Reading", "", "By hand."),
	"design/Reading.plan.json": JSON.stringify({ version: 1, name: "Reading", nodes: [], edges: [] }),
};
/** Code with footnotes right under it, one of which goes on in a second line, and a heading in code, which is none. */
const ROUND = lf("# The round", "", "Read it.[^2]", "", "## Noon", "", "At twelve.", "", "### Lunch", "", "```", "eat", "## not one", "```", "", "## Evening", "", "Late.", "", "## Night", "", "```sql", "SELECT 1", "```", "[^2]: A note.", "    It goes on.", "[^3]: More.");
const openInfo = async (app: RunningApp) => {
	await app.click("[title^='Open Document Info panel']");
	await app.sees("Document properties", PANEL);
};

test("a document of every kind names the tickets it belongs to, and one of them opens from there", inApp({ files: PROJECT }, async (app) => {
	const [seven, eight] = ['"WL-7: The weekly list names every well"', '"WL-8: The quarry well is read by hand"'];
	for (const [name, named, not] of [["who-reads.md", [seven, eight], []], ["0001-metres.md", [seven], [eight]], ["gauge.md", [eight], [seven]], ["weekly-list.md", [seven], [eight]], ["Reading.plan.md", [eight], [seven]]] as const) {
		await app.open(name);
		await openInfo(app);
		for (const ticket of named) await app.sees(ticket, TICKETS);
		const list = await app.look(TICKETS);
		for (const ticket of not) expect(`${name}: ${list}`).not.toContain(ticket);
	}
	await app.click(`${TICKETS} .link`);
	await app.sees(/tab "WL-8\.md".*\(selected\)/);
	await app.sees("1/2 tasks", PANEL);
	// One that is linked to none says nothing of tickets it has.
	await app.open("reading.md");
	await openInfo(app);
	await app.sees(/button "PROPERTIES" \(closed\)/, PANEL);
	await app.seesNo("WL-", PANEL);
}));

test("the status and the tags of a document are set in the panel, and the lines of its text stay as they were", inApp({ files: { ...WELLS, "docs/specs/dry.md": "---\r\ntitle: A dry well\r\nstatus:  draft\r\nticket: WL-7\r\n---\r\n\r\n# A dry well\r\n\r\nstatus: draft\r\n" } }, async (app) => {
	const approved = app.disk("docs/specs/dry.md").replace("status:  draft", "status: approved");
	await app.open("dry.md");
	await openInfo(app);
	await app.click("Status: draft. Change it");
	await app.click("approved");
	await app.saved("docs/specs/dry.md", approved);
	await app.sees("Status: approved. Change it", PANEL);
	await app.comesTo('button "Status: approved. Change it"');
	await app.click("Property");
	await app.click("tags");
	await app.sees("New tag name");
	await app.type("dry-season");
	await app.keys("enter", "mod+s");
	const tagged = (tags: string) => approved.replace("ticket: WL-7\r\n", `ticket: WL-7\r\ntags: [${tags}]\r\n`);
	await app.saved("docs/specs/dry.md", tagged("dry-season"));
	// Others stand beside the first, and one that is taken away from between them leaves the two.
	for (const tag of ["#north", "deep"]) {
		// Until the project knows of the first one, no list is offered and a name is asked for at once.
		await app.until("the tags of the project are offered", async () => {
			await app.click("Add value to tags");
			await app.sees(/Enter new tag…|New tag name/);
			if ((await app.look()).includes('option "#dry-season')) return true;
			await app.keys("escape");
			return false;
		});
		// The name is typed in its box, or in the list, which takes it along to the box.
		if (tag === "deep") {
			await app.type(tag);
			await app.keys("enter");
			await app.sees(/textbox "New tag name[^"]*" \(= "deep"/);
		} else {
			await app.click("Enter new tag…");
			await app.sees("New tag name");
			await app.type(tag);
		}
		await app.keys("enter");
		await app.sees(`Remove ${tag.replace("#", "")} from tags`, PANEL);
	}
	await app.keys("mod+s");
	await app.saved("docs/specs/dry.md", tagged("dry-season, north, deep"));
	await app.click("Remove north from tags");
	await app.keys("mod+s");
	await app.saved("docs/specs/dry.md", tagged("dry-season, deep"));
}));

test("a link that leads nowhere is mended, and a mention is made a link in the other document, from the list of links", inApp({ files: { ...PROJECT, "docs/specs/weekly-list.md": `${WELLS["docs/specs/weekly-list.md"]}\nRead [the gauge](notes/gauge.md#At%20noon) and [the web](https://wells.example.test/gauge.md).\n`, "docs/field.md": lf("# Field", "", "`The weekly list` is long. The Weekly List is read at noon.") } }, async (app) => {
	const spec = app.disk("docs/specs/weekly-list.md");
	const field = app.disk("docs/field.md");
	await app.open("weekly-list.md");
	await app.click("[title^='Open Links inspector']");
	await app.sees(/tab "Outgoing \(2\) 1" \(selected\)/, LINKS);
	await app.click("Fix");
	await app.until("it says so", async () => (await app.front()).notices.join() === "Fixed broken link to ../knowledge/reference/gauge.md.");
	await app.sees('tab "Outgoing (2)" (selected)', LINKS);
	await app.keys("mod+s");
	await app.saved("docs/specs/weekly-list.md", spec.replace("(notes/", "(../knowledge/reference/"));
	await app.click("Unlinked (3)");
	await app.sees("field.md", LINKS);
	await app.click('Convert "The Weekly List" into a [[wikilink]] in field.md');
	await app.saved("docs/field.md", field.replace("The Weekly List", "[[weekly-list|The Weekly List]]"));
	await app.sees("Unlinked (2)", LINKS);
	await app.sees("Backlinks (1)", LINKS);
}));

test("the outline leads to a heading, and a section is moved with its code and leaves the footnotes at the end", inApp({ files: { "docs/round.md": ROUND } }, async (app) => {
	const row = (heading: string) => `[aria-label='Outline of this document'] [title^='${heading}']`;
	await app.open("round.md");
	await app.click(row("H2: Night (line 20)"));
	await app.sees("Line 20, column 1");
	await app.comesTo("the document editor");
	await app.click(row("H2: Night"), RIGHT);
	await app.click("Move section up");
	await app.keys("mod+s");
	await app.saved("docs/round.md", lf(...ROUND.split("\n").slice(0, 15), "## Night", "", "```sql", "SELECT 1", "```", "", "## Evening", "", "Late.", "[^2]: A note.", "    It goes on.", "[^3]: More."));
	await app.sees("Line 16, column 1");
	await app.click(row("H2: Noon"), RIGHT);
	await app.click("Demote heading");
	await app.keys("mod+s");
	await app.saved("docs/round.md", (text) => text.includes("\n### Noon\n\nAt twelve.\n\n#### Lunch\n\n```\neat\n## not one\n```\n"));
	await app.keys("mod+z", "mod+z", "mod+s");
	await app.saved("docs/round.md", ROUND);
}));

test("a heading that is renamed keeps every link that leads to it, in its own document and in others", inApp({ files: { "docs/round.md": lf("# The round", "", "Read [below](#at-noon) and [[#At noon]].", "", "## At noon", "", "Read by eye.", "", "## Evening"), "docs/other.md": lf("# Other", "", "See [[round#At noon]], [[round#At noon|then]], [so](round.md#at-noon) and [[round#Evening]].", "", "Not [[second#At noon]] nor `[[round#At noon]]`."), "docs/second.md": lf("# Second", "", "## At noon", "", "[[#At noon]], [here](#at-noon)") } }, async (app) => {
	const other = app.disk("docs/other.md");
	const second = app.disk("docs/second.md");
	await app.open("round.md");
	await app.click("[aria-label='Outline of this document'] [title^='H2: At noon']", RIGHT);
	await app.click("Rename heading across workspace…");
	await app.sees('textbox "Rename heading “At noon” to" (= "At noon", HAS THE KEYBOARD)');
	await app.type("Midday (12:00)");
	await app.keys("enter");
	await app.sees("Rename “At noon” to “Midday (12:00)” and update 5 references across 2 files?");
	expect(app.disk("docs/other.md")).toBe(other);
	await app.keys("enter");
	await app.saved("docs/other.md", lf("# Other", "", "See [[round#Midday (12:00)]], [[round#Midday (12:00)|then]], [so](round.md#midday-1200) and [[round#Evening]].", "", "Not [[second#At noon]] nor `[[round#At noon]]`."));
	await app.saved("docs/round.md", lf("# The round", "", "Read [below](#midday-1200) and [[#Midday (12:00)]].", "", "## Midday (12:00)", "", "Read by eye.", "", "## Evening"));
	expect(app.disk("docs/second.md")).toBe(second);
	await app.until("it says so", async () => (await app.front()).notices.join() === "Renamed heading to “Midday (12:00)” and updated 5 references across 2 files.");
}));

test("a ticket shows the work that belongs to it, and a spec that is begun there is written, named and counted", inApp({ files: PROJECT }, async (app) => {
	const seven = app.disk("docs/tickets/WL-7.md");
	const WORK = "[aria-label='The work for WL-7']";
	await app.open("WL-7.md");
	await openInfo(app);
	for (const piece of ["0/2 tasks", "1 open question", 'button "The weekly list"', 'button "Who reads the quarry well?"', 'button "Depths are in metres"']) await app.sees(piece, WORK);
	await app.click("Create a new spec for WL-7");
	await app.sees('textbox "What the spec is for, in a few words" (HAS THE KEYBOARD)');
	await app.type("The list on paper: v1.2");
	await app.keys("enter");
	await app.sees('textbox "The ticket it is for (leave empty for none)" (= "WL-7", HAS THE KEYBOARD)');
	await app.keys("enter");
	await app.sees(/tab "The-list-on-paper-v1-2\.md".*\(selected\)/);
	expect(app.disk("docs/specs/The-list-on-paper-v1-2.md")).toStartWith('---\ntitle: "The list on paper: v1.2"\nticket: WL-7\nstatus: draft\n---\n\n# The list on paper: v1.2\n');
	await app.comesTo("the document editor");
	await app.open("WL-7.md");
	await app.sees('button "The list on paper: v1.2"', WORK);
	await app.click("STARLIMS transport & release readiness checklist for this ticket");
	for (const piece of ['"0/2 items checked"', '"2 still draft (The list on paper: v1.2)"', '"1 unanswered (Who reads the quarry well?)"']) await app.sees(piece, WORK);
	expect(app.disk("docs/tickets/WL-7.md")).toBe(seven);
}));
