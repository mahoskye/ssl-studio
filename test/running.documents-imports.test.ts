// What comes into a project from outside, in the running app (ADR 0124): a Word file with a formula and a picture, an
// export of tickets that is newer than the last one, and a page whose lines were wrapped in another editor.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inApp } from "./runningApp";
import { math, paragraph, picture, words, wordFile } from "./wordFile";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
/** A picture of 40 by 30, all of one blue. */
const STAFF = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAK0lEQVR4nO3NMQ0AAAgDsMlBE+qQigw4mvRvqudExGKxWCwWi8VisVj8N17R+U+sgIY5mAAAAABJRU5ErkJggg==", "base64");

const WEIR = wordFile(
	[
		paragraph(words("The weir at the mill")),
		paragraph(words("The flow is ") + math.formula(math.run("Q=") + math.over(math.run("2"), math.run("3")) + math.run("b") + math.root(math.run("2g")) + math.raised(math.run("h"), math.over(math.run("3"), math.run("2")))) + words(" for a sharp crest.")),
		paragraph(math.apart(math.formula(math.all("∑", math.run("i=1"), math.run("n"), math.lowered(math.run("q"), math.run("i")))))),
		paragraph(words("The staff: ") + picture(1)),
		paragraph(words("The old sheet has ") + math.formula(math.run("a⊞b")) + words(".")),
	].join(""),
	[{ name: "image1.png", data: STAFF }],
);
const HANDBOOK = {
	"README.md": lf("# River gauges", "", "See [the handbook](docs/handbook/gauges.md)."),
	"docs/handbook/gauges.md": lf("# Gauges", "", "![Staff](figures/staff.png)"),
	"docs/handbook/rounds.md": lf("# Rounds", "", "See [the gauges](gauges.md)."),
	"docs/adr/0001-one-datum.md": lf("# One datum"),
};
const withWeir = (folder: string) => {
	for (const [path, data] of [["in/weir.docx", WEIR], ["docs/handbook/figures/staff.png", STAFF]] as const) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), data);
	}
};

test("a Word file comes in where the project has its pages, with its formulas, its picture and a word on what was lost", inApp({ files: HANDBOOK, before: withWeir }, async (app) => {
	await app.command("Import Word");
	await app.click("weir.docx");
	await app.sees("Where does the Markdown of weir.docx go?");
	const offered = [...(await app.look("[role=dialog]")).matchAll(/option "([^"]*)"/g)].map(([, name]) => name!);
	expect(offered).toEqual([expect.stringMatching(/^Beside weir\.docx/), "docs/handbook 2 pages", "docs/adr 1 page", "docs No page yet", "Another folder…"]);
	await app.keys("down", "enter");
	await app.sees(/tab "weir\.md".*\(selected\)/);
	expect(app.disk("docs/handbook/weir.md")).toBe(
		lf("The weir at the mill", "", "The flow is $Q = \\frac{2}{3}b\\sqrt{2g}h^{\\frac{3}{2}}$ for a sharp crest.", "", "$$\\sum_{i = 1}^{n} q_{i}$$", "", "The staff: ![](figures/weir-image1.png)", "", "The old sheet has a⊞b."),
	);
	await app.until("it says where the picture is, and which formula was lost", async () => {
		const { notices } = await app.front();
		return notices.includes("Imported docs/handbook/weir.md from DOCX, with 1 picture in docs/handbook/figures.") && notices.some((each) => /^weir\.md: A formula came in as plain text.*a⊞b/.test(each));
	});
	await app.until("the picture and the formulas are drawn", () => app.measure<boolean>("[...document.querySelectorAll('.cm-content img')].some((each) => each.naturalWidth === 40) && document.querySelectorAll('.cm-content .katex').length >= 2 && !document.querySelector('.cm-content .katex-error')"));
	expect(app.there("docs/attachments")).toBe(false);
}));

const EXPORT = (...rows: [key: string, asks: string][]) => lf("Issue key,Summary,Status,Issue Type,Description", ...rows.map(([key, asks]) => `${key},Gauge ${key.slice(3)},To Do,Task,${asks}`));

test("of a newer export only what it changed is asked about, and what was changed only here is one line", inApp({ files: { ...HANDBOOK, "in/first.csv": EXPORT(["RG-1", "Read it daily."], ["RG-2", "Read it daily."], ["RG-3", "Read it daily."]) } }, async (app) => {
	const importOf = async (name: string) => {
		await app.command("Import tickets");
		await app.click(name);
	};
	await importOf("first.csv");
	await app.click("Import as single files");
	await app.until("they are taken in", async () => (await app.front()).notices.some((each) => each.startsWith("3 tickets: 3 new.")));
	for (const key of ["RG-1", "RG-2"]) writeFileSync(app.path(`docs/tickets/${key}.md`), app.disk(`docs/tickets/${key}.md`).replace("status: To Do", "status: Done"));
	writeFileSync(app.path("in/second.csv"), EXPORT(["RG-1", "Read it daily."], ["RG-2", "Read it at noon."], ["RG-3", "Read it daily."]));
	await app.again();
	await importOf("second.csv");
	await app.sees("One ticket here differs from the export");
	const list = await app.look("[role=dialog]");
	expect(list).toContain("RG-2: Gauge 2");
	expect(list).toContain("here meanwhile: status Done");
	expect(list).toContain("1 other was changed only here. The export says nothing new of it.");
	expect(list).not.toContain("RG-1");
	expect(list).not.toContain("RG-3");
	// It is read out with the box that has the keyboard.
	expect(await app.measure<string>("document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.textContent ?? ''")).toContain("1 other was changed only here.");
}));

const WRAPPED = lf("# The marks", "", "Two blanks end this line,  ", "and a backslash this one,\\", "and none this one", "at all.", "", ...Array.from({ length: 500 }, (_, at) => `Mark ${at + 1} was levelled and`), "that is all.");

test("a paragraph that is wrapped in the file flows together in Read and not in Live", inApp({ files: { ...HANDBOOK, "docs/handbook/marks.md": WRAPPED } }, async (app) => {
	await app.open("marks.md");
	/** How far down the page these words begin. */
	const top = (of: string) =>
		app.measure<number | null>(`(() => {
			const walk = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
			const range = document.createRange();
			for (let node; (node = walk.nextNode()); ) {
				const at = node.data.indexOf(${JSON.stringify(of)});
				if (at >= 0) return range.setStart(node, at), range.setEnd(node, at + 3), Math.round(range.getBoundingClientRect().top);
			}
			return null;
		})()`);
	const below = async (...of: string[]) => {
		const tops = await Promise.all(of.map(top));
		return tops.map((at, nth) => (nth && at !== null && tops[nth - 1] !== null ? at > tops[nth - 1]! + 8 : at !== null));
	};
	const words = ["Two blanks", "and a backslash", "and none", "at all."];
	await app.until("Live has each of them on a line of its own", async () => (await below(...words)).join() === "true,true,true,true");
	// The page is taken to a line in the middle of the long paragraph, which is on the top in Read as well.
	const toMark = () => app.measure("(() => { const page = document.querySelector('.cm-md-host'); const line = [...page.querySelectorAll('.cm-line')].find((each) => each.textContent.startsWith('Mark 90 ')); if (line) page.scrollTop += line.getBoundingClientRect().top - page.getBoundingClientRect().top; else page.scrollTop += 300; })()");
	const edge = () => app.measure<number>("document.querySelector('.cm-md-host').getBoundingClientRect().top");
	const onTop = async () => Math.abs(((await top("Mark 90 was")) ?? Infinity) - (await edge())) < 40;
	await app.until("Mark 90 is on the top in Live", async () => (await toMark(), onTop()));
	await app.command("Toggle Markdown Live / Read view");
	await app.until("it is on the top in Read", async () => (await app.measure<boolean>("Boolean(document.querySelector('.cm-md-read'))")) && onTop());
	expect(await below("Mark 90 was", "Mark 91 was", "Mark 92 was")).toContain(false);
	// By hand: what a script scrolls is no wish to be elsewhere, and is put back while the page still takes its measures.
	await app.until("the top of the page is there", async () => (await app.wheel(-3000, ".cm-md-host"), (await app.measure<number>("document.querySelector('.cm-md-host').scrollTop")) === 0));
	await app.until("Read begins a line only where one is ended", async () => (await below(...words)).join() === "true,true,true,false");
	// Going to a line in the middle of it goes there, and not to where the paragraph begins.
	await app.keys("mod+p");
	await app.type("marks.md:406");
	await app.keys("enter");
	await app.until("Mark 400 is near the top", async () => Math.abs(((await top("Mark 400 was")) ?? Infinity) - (await edge())) < 120);
}));

const VISIT = lf(
	"# The visit",
	"",
	"- The gauge at the weir is",
	"  read at noon and at dusk, but not on the",
	"  14. of May.",
	"",
	"> The wells in the meadow are",
	"> dipped in the morning.",
	"",
	"> [!note] Frost",
	"> The rain gauge is read",
	"> by hand.",
	"",
	"This line is ended here,\\",
	"and this one is not",
	"any more.",
);
/** What the document's page says, each of its lines by itself, with the marks that are drawn before them. */
const SAID = "[...document.querySelectorAll('.cm-content > .cm-line, .cm-content .cm-md-callout')].map((each) => each.innerText.trim().replace(/\\s*\\n\\s*/g, ' / ').replace(/\\s+/g, ' ')).filter(Boolean)";

test("in Read what was wrapped in a list, a quote and a callout flows together without the marks of the file, and is found over the ends of its lines", inApp({ files: { ...HANDBOOK, "docs/handbook/visit.md": VISIT } }, async (app) => {
	await app.open("visit.md");
	const page = () => app.measure<string[]>(SAID);
	/** What the bar counts for these words. */
	const found = async (words: string, count: string) => {
		await app.keys("mod+f");
		await app.until("the bar has the keyboard", () => app.measure<boolean>("document.activeElement?.name === 'search'"));
		await app.keys("mod+a");
		await app.type(words);
		let now: unknown;
		await app.until(() => `the bar says ${count} for "${words}". It says ${JSON.stringify(now)}`, async () => {
			now = await app.measure("[document.querySelector('.cm-find-bar textarea[name=search]').value, document.querySelector('.cm-find-bar [role=status]').textContent, document.querySelector('.cm-find-bar [aria-label=\"Use regular expression\"]').ariaPressed]");
			return JSON.stringify(now) === JSON.stringify([words, count, "false"]);
		});
	};
	await app.until("Live has the callout as it is written", async () => (await page()).some((each) => each.endsWith("The rain gauge is read / by hand.")));
	await found("weir is read at noon", "0/0");
	await app.keys("escape");
	await app.command("Toggle Markdown Live / Read view");
	let now: string[] = [];
	const wanted = [expect.stringMatching(/^The visit/), "The gauge at the weir is read at noon and at dusk, but not on the 14. of May.", "The wells in the meadow are dipped in the morning.", expect.stringMatching(/The rain gauge is read by hand\.$/), "This line is ended here,", "and this one is not any more."];
	await app.until(() => `Read has each as one text. It has ${JSON.stringify(now)}`, async () => (now = await page()).length === wanted.length);
	expect(now).toEqual(wanted);
	await found("weir is read at noon", "1/1");
	await app.until("it is marked over the line's end", () => app.measure<boolean>("[...document.querySelectorAll('.cm-searchMatch')].map((each) => each.textContent).join('').replace(/\\s+/g, ' ').includes('weir is read at noon')"));
	expect(await app.measure<string[]>("[...document.querySelectorAll('.cm-md-soft-break')].map((each) => getComputedStyle(each).backgroundColor === 'rgba(0, 0, 0, 0)' ? 'bare' : 'chosen')")).toEqual(["chosen", "bare", "bare", "bare"]);
	await found("MEADOW ARE DIPPED", "1/1");
	await found("morning. Frost", "0/0");
	await found("on the 14. of may", "1/1");
	// What is found is chosen, and the bar opens with it: it is one line there, and no switch was pressed.
	await app.keys("escape", "mod+f");
	await app.until("the bar has what was found", async () => (await app.measure<string>("[...document.querySelectorAll('.cm-find-bar textarea[name=search], .cm-find-bar [role=status], .cm-find-bar .table-find-toggle')].map((each) => each.ariaPressed ?? each.value ?? each.textContent).join('|')")) === "on the 14. of May|1/1|false|false|false");
	// Back in Live the same words are looked for as they are written there.
	await app.command("Toggle Markdown Live / Read view");
	await app.until("Live finds them on no line", async () => (await app.measure<string>("document.querySelector('.cm-find-bar [role=status]')?.textContent")) === "0/0");
}));
