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
	// The test may begin on one day and end on the next.
	const days = [await app.day()];
	await app.open("round.md");
	await app.command("Export as Word");
	await app.sees('combobox "File name" (expanded, = "round.docx"');
	await app.keys("enter");
	await app.until("it is written", async () => (await app.front()).notices.join() === "Saved Word document to docs/exports/round.docx.");
	days.push(await app.day());
	const word = unpacked(app.path("docs/exports/round.docx"));
	const said = paragraphs(word.get("word/document.xml")!.toString());
	const exported = said[1]!;
	expect(days.map((one) => `wells · Exported ${one}`)).toContain(exported);
	expect(said).toEqual(["The round", exported, "Status", "draft", "Before it and the list.", "q = v A", "• one", "deep", "Well", "Depth", "W-01", "12.5", "W-02", "SELECT 1", "  FROM WELLS -- &lt;all&gt;", "After."]);
	expect(word.get("word/media/image1.png")!.equals(MILL)).toBe(true);
	await app.command("Import Word");
	await app.sees("Import a document");
	await app.type("docs/exports/round.docx");
	await app.keys("enter");
	await app.click(await app.in("[role=dialog]", "docs 1 page"));
	await app.sees("docs/round.md already exists.");
	expect(app.there("docs/round-image1.png")).toBe(false);
	await app.click("Save as copy");
	await app.sees(/tab "round-2\.md".*\(selected\)/);
	await app.until("it says so", async () => (await app.front()).notices.includes("Imported docs/round-2.md from DOCX, with 1 picture in docs."));
	// What stands between, the code, comes back as a table of one cell (R28).
	const back = app.disk("docs/round-2.md");
	expect(back).toStartWith(lf("# The round", "", exported, "", "| Status | draft |", "| --- | --- |", "", "Before **it** and the list.", "", "`q = v A`", "", "- one", "  1. deep", "", "| Well | Depth |", "| --- | --- |", "| W-01 | 12.5 |", "| W-02 |  |", "", "![](round-image1.png)", ""));
	expect(back).toEndWith("\n\nAfter.\n");
	// The page beside it has its picture there.
	expect(readFileSync(app.path("docs/round-image1.png")).equals(MILL)).toBe(true);
	expect(existsSync(app.path("docs/attachments"))).toBe(false);
	await app.until("the picture is drawn", async () => app.measure<boolean>("[...document.querySelectorAll('.cm-content img')].some((each) => each.naturalWidth === 40)"));
	expect(app.disk("docs/round.md")).toBe(ROUND);
}));

const STAFF = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="30"><rect width="60" height="30" fill="#69c"/></svg>';
const CODED = lf("# The levels", "", "```c#", "var level = 12; // ![no](mill.png)", "```", "", "```mermaid", "flowchart LR", "  weir[Weir] --> mill[Mill]", "```", "", "~~~.net", "stage", "~~~", "", "![Staff](staff.svg)", "", "Done.");

test("a chart and a drawn picture that stand below code in c# and .net are pictures in Word, and the code is code", inApp({ ...setUp, files: { "docs/levels.md": CODED, "docs/staff.svg": STAFF } }, async (app) => {
	await app.open("levels.md");
	// While a chart is drawn, `new Image()` takes no address (cmMermaid.ts), and on a slow machine a picture of the document is read
	// meanwhile. Here it takes none all the time.
	await app.measure(`void (() => {
		const none = class { set src(_) { queueMicrotask(() => this.onerror?.(new Event("error"))); } };
		// The chart in Live, which is being drawn now, puts the browser's own back when it is done.
		Object.defineProperty(window, "Image", { get: () => none, set() {} });
	})()`);
	await app.command("Export as Word");
	await app.sees('combobox "File name" (expanded, = "levels.docx"');
	await app.keys("enter");
	await app.until("it is written", async () => (await app.front()).notices.join() === "Saved Word document to docs/exports/levels.docx.");
	// Output says why a picture is left out.
	await app.command("View: Show Output");
	expect(await app.look("section.bottom")).not.toContain("is not a picture in the Word document");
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

test("a picture that cannot be drawn for Word has its place in the document, and Output says why it is not there", inApp({ ...setUp, files: { "docs/levels.md": lf("# The levels", "", "![Staff](staff.svg)", "", "![Snow](snow.svg)", "", "Done."), "docs/staff.svg": STAFF } }, async (app) => {
	await app.open("levels.md");
	// As from a browser that could not draw it.
	await app.measure("void (HTMLCanvasElement.prototype.toDataURL = () => 'data:,')");
	await app.command("Export as Word");
	await app.sees('combobox "File name" (expanded, = "levels.docx"');
	await app.keys("enter");
	await app.until("it is written", async () => (await app.front()).notices.join() === "Saved Word document to docs/exports/levels.docx.");
	const said = paragraphs(unpacked(app.path("docs/exports/levels.docx")).get("word/document.xml")!.toString());
	expect(said.filter((each) => /Staff|Snow|staff|snow/.test(each)).join("\n")).toMatch(/Staff[^]*staff\.svg[^]*Snow[^]*snow\.svg/);
	await app.command("View: Show Output");
	await app.sees("staff.svg is not a picture in the Word document: nothing was drawn.", "section.bottom");
	await app.sees("snow.svg is not a picture in the Word document: no picture was found there.", "section.bottom");
}));

test("a document is exported as one page that needs nothing beside it, and its text is copied as the wiki has it", inApp({ ...setUp, files: { ...setUp.files, "docs/round.md": ROUND.replace("After.", "```mermaid\nflowchart TD\n  A[Read] --> B[Write]\n```\n\n<script>alert(1)</script>\n\n<b>After</b> it.") } }, async (app) => {
	const round = app.disk("docs/round.md");
	await app.open("round.md");
	await app.command("Export standalone HTML");
	await app.until("it says so", async () => (await app.front()).notices.join() === "Exported round.html to this browser's downloads.");
	const file = join(app.base, "downloads", "round.html");
	await app.until("the browser has written it", () => existsSync(file));
	const page = readFileSync(file, "utf8");
	const text = page.slice(page.indexOf("<body>"));
	for (const piece of ['<h1 id="the-round">The round</h1>', '<p>Before <strong>it</strong> and <a href="../tickets/WL-7.md">the list</a>.</p>', '<annotation encoding="application/x-tex">q = v A</annotation>', '<td class="short">W-02</td>\n<td class="short"></td>', `<img src="data:image/png;base64,${MILL.toString("base64")}" alt="Mill">`, '<pre><code class="language-sql">SELECT 1\n  FROM WELLS -- &lt;all&gt;\n</code></pre>', "<p><b>After</b> it.</p>"]) expect(text).toContain(piece);
	expect(text.match(/<svg[^>]*flowchart/g)).toHaveLength(1);
	expect(text).not.toMatch(/<script|https?:\/\/(?!www\.w3\.org)/);
	// Whatever a page can ask for, its head too: the link alone leads out of it.
	const asked = [...page.matchAll(/\b(?:src|href)="([^"]*)"|url\(["']?([^)]*)\)|<link|<script|@import/g)].map(([whole, at, url]) => at ?? url ?? whole);
	expect(asked.filter((it) => !/^(data:|#)/.test(it))).toEqual(["../tickets/WL-7.md"]);
	await app.click("[title^='Open Document Info panel']");
	await app.click("Copy or export this document");
	await app.click("Copy as Jira / Confluence markup");
	await app.until("it is copied", async () => (await app.front()).notices.includes("Copied Jira / Confluence markup."));
	const wiki = await app.clipboard();
	for (const piece of ["h1. The round", "Before *it* and [the list|", "* one\n", "||Well||Depth||\n|W-01|12.5|\n", "{code:sql}\nSELECT 1\n  FROM WELLS -- <all>\n{code}"]) expect(wiki).toContain(piece);
	expect(app.disk("docs/round.md")).toBe(round);
	expect(existsSync(app.path("docs/exports"))).toBe(false);
}));

test("the cells of a registry are in a release as they stand in the file, in the page and in Word", inApp({ files: { ...WELLS, "docs/registries/settings.csv": 'setting,value,default,ticket,note\nFILE_PATTERN,*.csv,*.*,WL-7,"use <site> then ==*-01==, see `x`"\nSHARE,\\\\gauges\\in,&lt;,WL-7,"$x$ and #tag, [[WL-7]], http://a.example/x_y_z"\n<none>,[ ] OPEN,~~old~~,WL-7,<b>\n' } }, async (app) => {
	const cells = [
		"FILE_PATTERN — value: *.csv; default: *.*; ticket: WL-7; note: use <site> then ==*-01==, see `x`",
		"SHARE — value: \\\\gauges\\in; default: &lt;; ticket: WL-7; note: $x$ and #tag, [[WL-7]], http://a.example/x_y_z",
		"<none> — value: [ ] OPEN; default: ~~old~~; ticket: WL-7; note: <b>",
	];
	const words = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&").trim();
	for (const [command, name] of [["Export ticket release packet", "release-packet"], ["Export deployment / transport manifest", "deployment-manifest"]] as const) {
		for (const [format, ending] of [["HTML", "html"], ["Word", "docx"]] as const) {
			await app.open("WL-7.md");
			await app.command(command);
			await app.sees(/option/, "[role=dialog]");
			await app.type(format);
			await app.keys("enter");
			if (format === "Word") {
				await app.sees('combobox "File name"');
				await app.keys("enter");
			}
			const file = format === "Word" ? app.path(`docs/exports/WL-7-${name}.docx`) : join(app.base, "downloads", `WL-7-${name}.html`);
			await app.until(`${name}.${ending} is written`, () => existsSync(file));
			const said = ending === "docx" ? paragraphs(unpacked(file).get("word/document.xml")!.toString()).map((each) => words(each).replace(/^•\s*/, "")) : [...readFileSync(file, "utf8").matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(([, one]) => words(one!));
			for (const cell of cells) expect(said).toContain(cell);
		}
	}
}));

test("an embedded picture that is written as code is code in the page, and one beside it is a picture", inApp({ ...setUp, files: { ...WELLS, "docs/round.md": lf("# The round", "", "Write `![[mill.png]]` or ``![[mill.png|20]]`` for ![[mill.png|Mill]].", "", "- `a` ![[mill.png|Again]] `b`") } }, async (app) => {
	await app.open("round.md");
	await app.command("Export standalone HTML");
	const file = join(app.base, "downloads", "round.html");
	await app.until("the browser has written it", () => existsSync(file));
	const page = readFileSync(file, "utf8");
	expect(page).toContain("Write <code>![[mill.png]]</code> or <code>![[mill.png|20]]</code> for <img ");
	expect(page).toMatch(/<code>a<\/code> <img [^>]*alt="Again"[^>]*> <code>b<\/code>/);
	expect(page.match(/<img /g)).toHaveLength(2);
}));
