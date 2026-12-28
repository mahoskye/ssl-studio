// What a document becomes outside the app, and what comes in: Word and HTML. In the running app.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { inApp } from "./runningApp";
import { WELLS } from "./runningProject";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
/** A picture of 40 by 30, all of one blue. */
const MILL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAK0lEQVR4nO3NMQ0AAAgDsMlBE+qQigw4mvRvqudExGKxWCwWi8VisVj8N17R+U+sgIY5mAAAAABJRU5ErkJggg==", "base64");
const ROUND = lf("---", "status: draft", "---", "", "# The round", "", "Before **it** and [the list](tickets/WL-7.md).", "", "$$q = v A$$", "", "- one", "  1. deep", "", "| Well | Depth |", "| --- | --- |", "| W-01 | 12.5 |", "| W-02 |", "", "![Mill](mill.png)", "", "```sql", "SELECT 1", "  FROM WELLS -- <all>", "```", "", "After.");
const setUp = { files: { ...WELLS, "docs/round.md": ROUND }, before: (folder: string) => writeFileSync(join(folder, "docs", "mill.png"), MILL) };

/** What is packed in a Word file, by name. */
function unpacked(file: string): Map<string, Buffer> {
	const bytes = readFileSync(file);
	const found = new Map<string, Buffer>();
	for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50; ) {
		const [size, name, extra] = [bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)];
		const from = at + 30 + name + extra;
		const data = bytes.subarray(from, from + size);
		found.set(bytes.toString("utf8", at + 30, at + 30 + name), bytes.readUInt16LE(at + 8) ? inflateRawSync(data) : data);
		at = from + size;
	}
	return found;
}
const paragraphs = (xml: string) => [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map(([one]) => [...one.matchAll(/<w:t[^>]*>([^<]*)<|<w:br\/>/g)].map((each) => each[1] ?? "\n").join("")).filter((each) => each.trim());

test("a document is exported to Word whole, with its formula and its picture, and comes back as a copy beside the first", inApp(setUp, async (app) => {
	await app.open("round.md");
	await app.command("Export as Word");
	await app.sees('combobox "File name" (expanded, = "round.docx"');
	await app.keys("enter");
	await app.until("it is written", async () => (await app.front()).notices.join() === "Saved Word document to docs/exports/round.docx.");
	const word = unpacked(app.path("docs/exports/round.docx"));
	expect(paragraphs(word.get("word/document.xml")!.toString())).toEqual(["The round", expect.stringMatching(/^wells · Exported \d{4}-\d\d-\d\d$/), "Status", "draft", "Before it and the list.", "q = v A", "• one", expect.stringMatching(/deep$/), "Well", "Depth", "W-01", "12.5", "W-02", "SELECT 1", "  FROM WELLS -- &lt;all&gt;", "After."]);
	expect(word.get("word/media/image1.png")!.equals(MILL)).toBe(true);
	await app.command("Import Word");
	await app.sees("Import a document");
	await app.type("docs/exports/round.docx");
	await app.keys("enter");
	await app.click("General project documentation");
	await app.sees("docs/round.md already exists.");
	expect(existsSync(app.path("docs/attachments"))).toBe(false);
	await app.click("Save as copy");
	await app.sees(/tab "round-2\.md".*\(selected\)/);
	await app.until("it says so", async () => (await app.front()).notices.includes("Imported docs/round-2.md from DOCX (1 image extracted)."));
	expect(app.disk("docs/round-2.md")).toContain(lf("", "Before **it** and the list.", "", "`q = v A`", "", "- one", "  1. deep", "", "| Well | Depth |", "| --- | --- |", "| W-01 | 12.5 |", "| W-02 |  |", "", "![[round-image1.png]]"));
	expect(readFileSync(app.path("docs/attachments/round-image1.png")).equals(MILL)).toBe(true);
	await app.until("the picture is drawn", async () => app.measure<boolean>("[...document.querySelectorAll('.cm-content img')].some((each) => each.naturalWidth === 40)"));
	expect(app.disk("docs/round.md")).toBe(ROUND);
}));

const STAFF = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30" fill="#69c"/></svg>';
const CODED = lf("# The levels", "", "```c#", "var level = 12; // ![no](mill.png)", "```", "", "```mermaid", "flowchart LR", "  weir[Weir] --> mill[Mill]", "```", "", "~~~.net", "stage", "~~~", "", "![Staff](staff.svg)", "", "Done.");

test("a chart and a drawn picture that stand below code in c# and .net are pictures in Word, and the code is code", inApp({ ...setUp, files: { "docs/levels.md": CODED, "docs/staff.svg": STAFF } }, async (app) => {
	await app.open("levels.md");
	await app.command("Export as Word");
	await app.sees('combobox "File name" (expanded, = "levels.docx"');
	await app.keys("enter");
	await app.until("it is written", async () => (await app.front()).notices.join() === "Saved Word document to docs/exports/levels.docx.");
	const word = unpacked(app.path("docs/exports/levels.docx"));
	const body = word.get("word/document.xml")!.toString();
	expect(paragraphs(body).filter((each) => !/Exported/.test(each))).toEqual(["The levels", "var level = 12; // ![no](mill.png)", "stage", "Done."]);
	// How wide and high each is: the chart is wider than it is high, and the picture is drawn twice as large as it is.
	const sizes = [...word].filter(([name]) => name.startsWith("word/media/")).map(([, png]) => [png.readUInt32BE(16), png.readUInt32BE(20)]);
	expect(sizes).toHaveLength(2);
	expect(sizes.filter(([wide, high]) => wide === 120 && high === 60)).toHaveLength(1);
	expect(body.match(/<w:drawing>/g)).toHaveLength(2);
	expect(app.disk("docs/levels.md")).toBe(CODED);
}));

test("a document is exported as one page that needs nothing beside it, and its text is copied as the wiki has it", inApp({ ...setUp, files: { ...setUp.files, "docs/round.md": ROUND.replace("After.", "```mermaid\nflowchart TD\n  A[Read] --> B[Write]\n```\n\n<script>alert(1)</script>\n\n<b>After</b> it.") } }, async (app) => {
	const round = app.disk("docs/round.md");
	await app.open("round.md");
	await app.command("Export standalone HTML");
	await app.until("it says so", async () => (await app.front()).notices.join() === "Exported round.html to this browser's downloads.");
	const page = readFileSync(join(app.base, "downloads", "round.html"), "utf8");
	const text = page.slice(page.indexOf("<body>"));
	for (const piece of ['<h1 id="the-round">The round</h1>', '<p>Before <strong>it</strong> and <a href="../tickets/WL-7.md">the list</a>.</p>', '<annotation encoding="application/x-tex">q = v A</annotation>', '<td class="short">W-02</td>\n<td class="short"></td>', `<img src="data:image/png;base64,${MILL.toString("base64")}" alt="Mill">`, '<pre><code class="language-sql">SELECT 1\n  FROM WELLS -- &lt;all&gt;\n</code></pre>', "<p><b>After</b> it.</p>"]) expect(text).toContain(piece);
	expect(text.match(/<svg[^>]*flowchart/g)).toHaveLength(1);
	expect(text).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/);
	await app.click("[title^='Open Document Info panel']");
	await app.click("Copy or export this document");
	await app.click("Copy as Jira / Confluence markup");
	await app.until("it is copied", async () => (await app.front()).notices.includes("Copied Jira / Confluence markup."));
	const wiki = await app.clipboard();
	for (const piece of ["h1. The round", "Before *it* and [the list|", "* one\n", "||Well||Depth||\n|W-01|12.5|\n", "{code:sql}\nSELECT 1\n  FROM WELLS -- <all>\n{code}"]) expect(wiki).toContain(piece);
	expect(app.disk("docs/round.md")).toBe(round);
	expect(existsSync(app.path("docs/exports"))).toBe(false);
}));
