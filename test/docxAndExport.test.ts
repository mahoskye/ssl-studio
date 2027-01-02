import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { markdownToDocx, parseDocxToMarkdown } from "../src/bun/docx";
import { parseCsv } from "../src/shared/csv";
import {
	assembleDeploymentManifestCsv,
	assembleDeploymentManifestMarkdown,
	assembleReleaseBundleMarkdown,
	assembleReleaseNotesMarkdown,
	assembleRtmCsv,
	assembleRtmMarkdown,
	assembleTicketPacketMarkdown,
	replaceOutsideCode,
	buildPrintableHtml,
	titledOnce,
	buildRtmRows,
	evaluateTicketReadiness,
	extractExportMeta,
	inlineExportStyles,
	markdownToJira,
	renderFrontMatterSummaryHtml,
} from "../src/shared/docExport";
import { checkTables } from "../src/shared/docTables";
import { htmlToMarkdown, looksLikeRichHtml, tsvToMarkdownTable } from "../src/shared/htmlToMarkdown";
import { codeBlocks } from "../src/shared/markdownCode";
import { documentHeadings } from "../src/shared/markdownEdit";
import type { DocFile } from "../src/shared/protocol";
import { ticketsFromJson, ticketsFromTable } from "../src/shared/ticketImport";

/** Builds minimal valid PNG bytes carrying exact `width` x `height` in its IHDR chunk. */
function makePngBytes(width: number, height: number): Uint8Array {
	const buf = new Uint8Array(33);
	// PNG signature
	buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	const dv = new DataView(buf.buffer);
	dv.setUint32(8, 13, false); // IHDR length
	buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
	dv.setUint32(16, width, false);
	dv.setUint32(20, height, false);
	buf[24] = 8; // bit depth
	buf[25] = 2; // color type RGB
	return buf;
}

/** Unpacks all ZIP entries from `.docx` bytes via local headers for assertions. */
function unpackZip(bytes: Uint8Array): Map<string, Uint8Array> {
	const entries = new Map<string, Uint8Array>();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dec = new TextDecoder();
	let pos = 0;
	while (pos + 30 <= bytes.length && view.getUint32(pos, true) === 0x04034b50) {
		const method = view.getUint16(pos + 8, true);
		const compSize = view.getUint32(pos + 18, true);
		const nameLen = view.getUint16(pos + 26, true);
		const extraLen = view.getUint16(pos + 28, true);
		const name = dec.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
		const dataStart = pos + 30 + nameLen + extraLen;
		const slice = bytes.subarray(dataStart, dataStart + compSize);
		entries.set(name, method === 8 ? new Uint8Array(inflateRawSync(slice)) : new Uint8Array(slice));
		pos = dataStart + compSize;
	}
	return entries;
}

describe("DOCX writer fidelity (images, Mermaid PNGs, hyperlinks, footnotes, metadata, parser fixes)", () => {
	test("embeds local PNG images, Mermaid PNGs, hyperlinks, metadata table, footnotes, and fixes parser bugs", () => {
		const ws = mkdtempSync(join(tmpdir(), "ssl-studio-docx-"));
		const outside = mkdtempSync(join(tmpdir(), "ssl-studio-docx-outside-"));
		try {
			mkdirSync(join(ws, "docs", "attachments"), { recursive: true });
			mkdirSync(join(ws, "docs", "specs"), { recursive: true });
			const shotBytes = makePngBytes(800, 400); // 2:1 aspect ratio
			writeFileSync(join(ws, "docs", "attachments", "shot.png"), shotBytes);
			writeFileSync(join(outside, "secret.png"), makePngBytes(100, 100));

			const mermaidPng = Buffer.from(makePngBytes(1200, 600)).toString("base64"); // wider than page -> clamped!
			const md = [
				"---",
				"ticket: LIMS-204",
				"status: approved",
				"due: 2027-01-21",
				"version: 1.2",
				"owner: Lab Ops",
				"approved-by: QA Lead",
				"approved-date: 2026-11-23",
				"release: v2.4",
				"---",
				"",
				"# Due Date Workflow",
				"",
				"Visit [STARLIMS Docs](https://example.test/docs) or email <mailto:qa@example.test>[^iso].",
				"",
				"Formatting: ==critical==, _italic_, __bold__, ***bold-italic***, and keep `SAMPLE_ID_NUM` and DEMO_SAMPLE_ID unitalicized.",
				"",
				"![[shot.png|300]]",
				"![[missing-shot.png|400]]",
				`![escape](${join("..", "..", "..", outside.split("/").pop()!, "secret.png")})`,
				"",
				"```mermaid",
				"flowchart LR",
				"  A[Login] --> B[Verify]",
				"```",
				"",
				"> Plain blockquote line without a blue Note box.",
				"",
				"> [!warning] Rollback Steps",
				"> - Export XFD backup",
				"> - Run reverse DDL",
				"> ```sql",
				"> DROP VIEW dbo.V_TEMP;",
				"> ```",
				"",
				"| Expression | Meaning |",
				"| --- | --- |",
				"| `a | b` | Bitwise OR inside backticks |",
				"",
				"[^iso]: Per ISO/IEC 17025 clause 7.11.",
			].join("\n");

			const bytes = markdownToDocx({
				title: "Due Date Workflow",
				subtitle: "Lab Project · 2026-11-23",
				markdown: md,
				baseDir: join(ws, "docs", "specs"),
				workspaceRoot: ws,
				mermaidPngs: { "mermaid-0": mermaidPng },
			});

			// Valid PKZIP header
			expect(bytes[0]).toBe(0x50);
			expect(bytes[1]).toBe(0x4b);

			const dec = new TextDecoder();
			const entries = unpackZip(bytes);
			const docXml = dec.decode(entries.get("word/document.xml")!);
			const relsXml = dec.decode(entries.get("word/_rels/document.xml.rels")!);
			const typesXml = dec.decode(entries.get("[Content_Types].xml")!);

			// Embedded images packed in word/media/ and registered in ContentTypes + rels (outside workspace blocked!)
			expect(entries.has("word/media/image1.png")).toBe(true);
			expect(entries.has("word/media/image2.png")).toBe(true);
			expect(entries.has("word/media/image3.png")).toBe(false);
			expect(typesXml).toContain('Extension="png" ContentType="image/png"');
			expect(relsXml).toContain('Target="media/image1.png"');
			expect(relsXml).toContain('Target="media/image2.png"');

			// Aspect-preserving EMU for 800x400 image with `|300` -> cx=300*9525=2857500, cy=1428750
			expect(docXml).toContain("<w:drawing><wp:inline");
			expect(docXml).toContain('cx="2857500" cy="1428750"');
			// 1200x600 Mermaid diagram clamped to page width 5943600 x 2971800
			expect(docXml).toContain('cx="5943600" cy="2971800"');
			expect(docXml).not.toContain("flowchart LR");

			// `![[missing-shot.png|400]]` NEVER turns into literal "400"
			expect(docXml).toContain("[Image: missing-shot.png]");
			expect(docXml).not.toContain(">400<");

			// Real clickable hyperlinks with TargetMode="External"
			expect(relsXml).toContain('Target="https://example.test/docs" TargetMode="External"');
			expect(relsXml).toContain('Target="mailto:qa@example.test" TargetMode="External"');
			expect(docXml).toContain("<w:hyperlink r:id=");
			expect(docXml).toContain("STARLIMS Docs");

			// Ordinary blockquote does NOT render as blue "Note" callout; warning callout keeps nested bullets + SQL
			expect(docXml).toContain("Plain blockquote line without a blue Note box.");
			expect(docXml).not.toContain(">Note<");
			expect(docXml).toContain("Rollback Steps");
			expect(docXml).toContain("Export XFD backup");
			expect(docXml).toContain("DROP VIEW dbo.V_TEMP;");

			// Pipe table with `a | b` stays a 2-column row (no spurious 3rd cell!)
			expect(docXml).toContain("a | b");
			expect(docXml).toContain("Bitwise OR inside backticks");

			// Highlight, _italic_, __bold__, ***bold-italic***, and safe identifier underscores
			expect(docXml).toContain('<w:highlight w:val="yellow"/>');
			expect(docXml).toContain("<w:i/></w:rPr><w:t xml:space=\"preserve\">italic</w:t>");
			expect(docXml).toContain("<w:b/></w:rPr><w:t xml:space=\"preserve\">bold</w:t>");
			expect(docXml).toContain("<w:b/><w:i/></w:rPr><w:t xml:space=\"preserve\">bold-italic</w:t>");
			expect(docXml).toContain("DEMO_SAMPLE_ID");

			// Metadata table + footnotes
			expect(docXml).toContain("Approved by");
			expect(docXml).toMatch(/>Due<[\s\S]{0,600}>2027-01-21</);
			expect(docXml).toContain("QA Lead");
			expect(docXml).toContain("v2.4");
			expect(docXml).toContain('<w:vertAlign w:val="superscript"/>');
			expect(docXml).toContain("Footnotes");
			expect(docXml).toContain("Per ISO/IEC 17025 clause 7.11.");
		} finally {
			rmSync(ws, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});

describe("DOCX pure-TS reader round-trip", () => {
	test("parses headings, bold/italic, hyperlinks, GFM tables, lists, and embedded images back to Markdown", () => {
		const ws = mkdtempSync(join(tmpdir(), "ssl-studio-docx-rt-"));
		try {
			const png = makePngBytes(120, 80);
			writeFileSync(join(ws, "diagram.png"), png);

			const original = [
				"# System Overview",
				"",
				"## Architecture",
				"",
				"Uses **strong** text, _emphasis_, and [Portal](https://lims.example.test/portal).",
				"",
				"![Architecture](diagram.png)",
				"",
				"- First requirement",
				"- Second requirement",
				"",
				"| Column | Type |",
				"| --- | --- |",
				"| SAMPLE_ID | VARCHAR(20) |",
				"| STATUS | VARCHAR(10) |",
			].join("\n");

			const bytes = markdownToDocx({
				title: "System Overview",
				markdown: original,
				baseDir: ws,
				workspaceRoot: ws,
			});

			const parsed = parseDocxToMarkdown(bytes);
			expect(parsed.markdown).toContain("# System Overview");
			expect(parsed.markdown).toContain("## Architecture");
			expect(parsed.markdown).toContain("**strong**");
			expect(parsed.markdown).toContain("*emphasis*");
			expect(parsed.markdown).toContain("[Portal](https://lims.example.test/portal)");
			expect(parsed.markdown).toContain("- First requirement");
			expect(parsed.markdown).toContain("- Second requirement");
			expect(parsed.markdown).toContain("| Column | Type |");
			expect(parsed.markdown).toContain("| --- | --- |");
			expect(parsed.markdown).toContain("| SAMPLE_ID | VARCHAR(20) |");
			expect(parsed.markdown).toContain("{{DOCX_IMG:image1.png}}");
			expect(parsed.images).toHaveLength(1);
			expect(parsed.images[0]!.name).toBe("image1.png");
			expect(parsed.images[0]!.bytes).toEqual(png);
		} finally {
			rmSync(ws, { recursive: true, force: true });
		}
	});

	test("parses native Word <w:numPr> lists, Title style, and multi-run formatted paragraphs", () => {
		const docXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>
  <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Legacy SOP</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Top bullet</w:t></w:r></w:p>
  <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Nested </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p>
</w:body>
</w:document>`;
		// Build a minimal valid ZIP containing word/document.xml using central directory.
		const enc = new TextEncoder();
		const nameBytes = enc.encode("word/document.xml");
		const raw = enc.encode(docXml);
		const comp = new Uint8Array(deflateRawSync(raw));
		const local = new Uint8Array(30 + nameBytes.length + comp.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(8, 8, true);
		lv.setUint32(18, comp.length, true);
		lv.setUint32(22, raw.length, true);
		lv.setUint16(26, nameBytes.length, true);
		local.set(nameBytes, 30);
		local.set(comp, 30 + nameBytes.length);

		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, 8, true);
		cv.setUint32(20, comp.length, true);
		cv.setUint32(24, raw.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint32(42, 0, true);
		central.set(nameBytes, 46);

		const eocd = new Uint8Array(22);
		const ev = new DataView(eocd.buffer);
		ev.setUint32(0, 0x06054b50, true);
		ev.setUint16(8, 1, true);
		ev.setUint16(10, 1, true);
		ev.setUint32(12, central.length, true);
		ev.setUint32(16, local.length, true);

		const zip = new Uint8Array(local.length + central.length + eocd.length);
		zip.set(local, 0);
		zip.set(central, local.length);
		zip.set(eocd, local.length + central.length);

		const parsed = parseDocxToMarkdown(zip);
		expect(parsed.markdown).toBe("# Legacy SOP\n\n- Top bullet\n  - **Nested bold**");
		expect(parsed.images).toEqual([]);
	});
});

describe("htmlToMarkdown and tsvToMarkdownTable", () => {
	test("converts rich HTML (headings, tables, nested lists, code, links, mark, blockquote) cleanly", () => {
		const html = `
			<html><body>
				<h2>Release Notes</h2>
				<p>Updated <strong>due dates</strong> with <mark>rush</mark> support and <a href="https://example.test/spec">Spec</a>.</p>
				<ul>
					<li>Parent item
						<ol><li>Sub step 1</li><li>Sub step 2</li></ol>
					</li>
				</ul>
				<table>
					<tr><th>Key</th><th>Value</th></tr>
					<tr><td>DAYS</td><td><code>3 | 5</code></td></tr>
				</table>
				<pre><code class="language-sql">SELECT * FROM FOLDERS;</code></pre>
			</body></html>
		`;
		expect(looksLikeRichHtml(html)).toBe(true);
		const md = htmlToMarkdown(html);
		expect(md).toContain("## Release Notes");
		expect(md).toContain("**due dates**");
		expect(md).toContain("==rush==");
		expect(md).toContain("[Spec](https://example.test/spec)");
		expect(md).toContain("- Parent item");
		expect(md).toContain("  1. Sub step 1");
		expect(md).toContain("| Key | Value |");
		expect(md).toContain("`3 \\| 5`");
		expect(md).toContain("```sql\nSELECT * FROM FOLDERS;\n```");
	});

	test("converts tabular TSV into GFM tables while rejecting tab-indented code", () => {
		const tsv = "Column\tType\tNotes\nSAMPLE_ID\tVARCHAR(20)\tPrimary | key\nSTATUS\tVARCHAR(10)\tActive\n";
		const table = tsvToMarkdownTable(tsv);
		expect(table).toBe(
			[
				"| Column | Type | Notes |",
				"| --- | --- | --- |",
				"| SAMPLE_ID | VARCHAR(20) | Primary \\| key |",
				"| STATUS | VARCHAR(10) | Active |",
			].join("\n"),
		);
		expect(tsvToMarkdownTable("\tconst a = 1;\n\tconst b = 2;\n")).toBeNull();
	});
});

describe("docExport — KaTeX HTML, Jira fixes, Governance/Test Readiness, Release Bundles, & RTM", () => {
	test("a page has one title: the heading it opens with, and the file's name only where there is none", () => {
		const of = (text: string) => titledOnce(text, "rain-intensity");
		expect(of("# Rain by the *hour*\n\n## How\n\n# Rain by the hour\n")).toEqual({ title: "Rain by the hour", text: "\n## How\n\n# Rain by the hour\n", anchor: "rain-by-the-hour" });
		expect(of("---\nticket: SN-406\n---\n\n# Peaks #\nText")).toEqual({ title: "Peaks", text: "---\nticket: SN-406\n---\n\nText", anchor: "peaks" });
		// Where a link in it leads is no part of the anchor.
		expect(of("# Peaks of [the winter](../winter.md)\nText")).toEqual({ title: "Peaks of the winter", text: "Text", anchor: "peaks-of-the-winter" });
		// Said twice it is one title; a title property that says something else stands above the heading, as it did.
		expect(of("---\ntitle: peaks\n---\n# Peaks\nText")).toEqual({ title: "Peaks", text: "---\ntitle: peaks\n---\nText", anchor: "peaks" });
		const apart = "---\ntitle: For the office\n---\n# Peaks\nText";
		expect(of(apart)).toEqual({ title: "For the office", text: apart });
		// No heading at the top is a title: words before it, a smaller one, or one in a block of code.
		for (const text of ["Words first.\n\n# Peaks\n", "## Peaks\n", "```\n# Peaks\n```\n", ""]) expect(of(text)).toEqual({ title: "rain-intensity", text });
		const xml = new TextDecoder().decode(unpackZip(markdownToDocx({ ...of("# Peaks\n\nText\n"), markdown: of("# Peaks\n\nText\n").text, subtitle: "Rain · 2026-12-28" })).get("word/document.xml")!);
		expect(xml.match(/Peaks/g)).toHaveLength(1);
		expect(xml).not.toContain("rain-intensity");
	});

	test("the title of a page is the words its heading shows, and a note's number is none of them", () => {
		const title = (heading: string, after = "\n\nText.\n") => titledOnce(`# ${heading}${after}`, "rain-intensity").title;
		expect(["Peaks of [[SN-406]]", "Peaks of [[SN-406|the winter]]", "Peaks of [the winter](../winter.md)", "Peaks ==new==", "Rain &amp; snow", "5 \\* 3 mm", "The `Of [x]` of **rain**"].map((heading) => title(heading))).toEqual([
			"Peaks of SN-406",
			"Peaks of the winter",
			"Peaks of the winter",
			"Peaks new",
			"Rain & snow",
			"5 * 3 mm",
			"The Of [x] of rain",
		]);
		// The mark of a note that the page has goes; square brackets without one are words, and so they are in code.
		expect([title("Peaks[^1] since 1961[^from]", "\r\n\r\n[^1]: By hand.\r\n[^from]: By radar.\r\n"), title("Peaks[^1]"), title("Peaks[^1]", "\n\nNot [^1]: a note.\n"), title("Peaks[^1]", "\n\n[^1] is a mark.\n")]).toEqual(["Peaks since 1961", "Peaks[^1]", "Peaks[^1]", "Peaks[^1]"]);
		expect(title("What `[^1]` and \\[^1] mean[^1]", "\n\n[^1]: A note.\n")).toBe("What [^1] and [^1] mean");
	});

	test("words in angle brackets stay in the title of a page, and a tag that marks something does not", () => {
		const title = (heading: string) => titledOnce(`# ${heading}\n\nText.\n`, "rain-intensity").title;
		const words = ["Reading <station>.csv", "How <Category>.<Script> is named", "Every <code>.csv of a <river gauge>", "Level <5 m> of a well", "D&eacute;bit of a spring"];
		expect(words.map((heading) => title(heading))).toEqual(words);
		expect(['<img src="gauge.png"> Rain', "Press <Kbd>F8</kbd>", "Press <Kbd>F8"].map((heading) => title(heading))).toEqual(["Rain", "Press F8", "Press <Kbd>F8"]);
		expect(["A <b>bold</b> <station>", "Rain<br>and <!-- not yet --> snow", "What `<b>` and \\<b> are, <b>both</b>", "Reading \\<station>.csv", "<https://example.org/rain>"].map((heading) => title(heading))).toEqual(["A bold <station>", "Rain and snow", "What <b> and <b> are, both", "Reading <station>.csv", "https://example.org/rain"]);
	});

	test("a title property that says what the heading says is that title, however either of them marks it", () => {
		const page = (property: string, heading: string) => titledOnce(`---\ntitle: "${property}"\n---\n\n# ${heading}\n\nText.\n\n[^1]: By hand.\n`, "rain-intensity");
		const once = (title: string) => [title, false];
		const said = (...both: [string, string]) => {
			const made = page(...both);
			return [made.title, made.text.includes("\n# ")];
		};
		expect(said("Peaks of [[SN-406]]", "Peaks of [[SN-406]]")).toEqual(once("Peaks of SN-406"));
		expect(said("Peaks of SN-406", "Peaks of [[SN-406]][^1]")).toEqual(once("Peaks of SN-406"));
		expect(said("Rain &amp; snow of <station>", "Rain &amp; snow of <station>")).toEqual(once("Rain & snow of <station>"));
		expect(said("Peaks[^1]", "Peaks[^1]")).toEqual(once("Peaks"));
		// Another one stays above it as it is written.
		expect(said("Peaks of [[SN-407]]", "Peaks of [[SN-406]]")).toEqual(["Peaks of [[SN-407]]", true]);
	});

	test("buildPrintableHtml carries no styles of KaTeX, and the summary card of the front matter", () => {
		const meta = extractExportMeta("---\nticket: LIMS-101\nstatus: approved\napproved-by: QA Lead\napproved-date: 2026-11-23\nrelease: v2.4\n---\n\n# Body\n");
		expect(meta).toMatchObject({ Ticket: "LIMS-101", Status: "approved", "Approved by": "QA Lead", Release: "v2.4" });
		const metaHtml = renderFrontMatterSummaryHtml(meta);
		expect(metaHtml).toContain("doc-meta-card");
		expect(metaHtml).toContain("QA Lead");

		// A formula is the browser's to draw (MathML): a copy of KaTeX's rules went out of date with its next version.
		const html = buildPrintableHtml("Formula Spec", '<span class="md-math"><math><mi>x</mi></math></span>', "Lab", metaHtml);
		expect(html).toContain('<span class="md-math"><math><mi>x</mi></math></span>');
		expect(html).not.toMatch(/katex/i);
		expect(html).toContain(".doc-meta-card");
		expect(html).toContain("QA Lead");
	});

	test("a cell that is copied stands where its column is aligned to, whatever else is said of it", () => {
		const styles = (html: string) => [...inlineExportStyles(html).matchAll(/<t[hd] style="([^"]*)"/g)].map(([, style]) => /text-align:([^;]*)/.exec(style!)?.[1]);
		expect(styles('<table><tr><th>Well</th><th align="right" class="short">Depth</th><th class="short" align="center">Dug</th></tr><tr><td align="left">W-01</td><td align="right">12.5</td><td align="center">yes</td></tr></table>')).toEqual(["left", "right", "center", "left", "right", "center"]);
		// A word that is no side is none.
		expect(styles('<td align="char">8</td>')).toEqual(["left"]);
	});

	test("markdownToJira strips folder paths from attachments, formats [[Target#Heading]], and maps mermaid to {code:none}", () => {
		const md = [
			"![Screen](../attachments/due-screen.png)",
			"![[docs/attachments/flow.png|400]]",
			"See [[DueSpec#Holiday Rules]] and [[#Overview]] and [[DueSpec#Holiday Rules|Rules]].",
			"",
			"```mermaid",
			"graph TD",
			"  A --> B",
			"```",
		].join("\n");
		const jira = markdownToJira(md);
		expect(jira).toContain("!due-screen.png!");
		expect(jira).not.toContain("!../attachments/due-screen.png!");
		expect(jira).toContain("!flow.png!");
		expect(jira).not.toContain("docs/attachments/flow.png");
		expect(jira).toContain("DueSpec — Holiday Rules");
		expect(jira).toContain("and Overview and Rules");
		expect(jira).toContain("{code:none}\ngraph TD\n  A --> B\n{code}");
		expect(jira).not.toContain("{code:mermaid}");
	});

	test("code in c# and .net is one block of code in Jira, and what stands below it is none", () => {
		expect(markdownToJira("```c#\nvar level = 12;\n```\n\nThe **weir**.\n\n~~~ .NET\nstage\n~~~\n\n- The mill\n").trim()).toBe("{code:c#}\nvar level = 12;\n{code}\n\nThe *weir*.\n\n{code:.net}\nstage\n{code}\n\n* The mill");
	});

	test("evaluateTicketReadiness checks controlled approvals & test coverage, and manifest CSV stamps owning sub-tickets", () => {
		const docs: DocFile[] = [
			{
				group: "tickets",
				name: "EP-10.md",
				path: "/ws/docs/tickets/EP-10.md",
				exists: true,
				ticket: "EP-10",
				title: "GxP Turnaround",
				status: "done",
				release: "v2.4",
				priority: "High",
				gxpImpact: "direct",
				changeControl: "CAB-2026-44",
				tasks: { done: 2, total: 2 },
			},
			{
				group: "tickets",
				name: "EP-11.md",
				path: "/ws/docs/tickets/EP-11.md",
				exists: true,
				ticket: "EP-11",
				parent: "EP-10",
				title: "Holiday Table",
				status: "done",
			},
			{
				group: "plans",
				name: "CalcDue.plan.json",
				path: "/ws/design/CalcDue.plan.json",
				exists: true,
				heading: "Calc Due Plan",
				tickets: ["EP-10"],
				codeRefs: ["src/CalcDue.ssl"],
				testScripts: ["tests/CalcDue.test.ssl"],
				planTests: [{ name: "Skips weekend", given: "Friday login", expect: "Monday due date" }],
			},
		];

		// Missing approvedBy on direct-GxP ticket triggers warn
		const unapproved = evaluateTicketReadiness(docs, "EP-10")!;
		expect(unapproved.ready).toBe(false);
		expect(unapproved.checks.find((c) => c.label === "Controlled approval")?.level).toBe("warn");
		expect(unapproved.checks.find((c) => c.label === "Test coverage")?.ok).toBe(true);
		expect(unapproved.checks.find((c) => c.label === "Test coverage")?.detail).toContain("1 test script, 1 plan test case");

		// Adding formal approval passes the gate
		docs[0]!.approvedBy = "QA Director";
		docs[0]!.approvedDate = "2026-11-23";
		const approved = evaluateTicketReadiness(docs, "EP-10")!;
		expect(approved.ready).toBe(true);
		expect(approved.checks.find((c) => c.label === "Controlled approval")?.level).toBe("pass");

		// Ticket Packet & Deployment Manifest include tests, HEAD SHA, CAB ID, checksums, and per-subticket CSV stamping
		const packet = assembleTicketPacketMarkdown({
			projectName: "LabCore",
			generatedOn: "2026-11-23",
			ticketKey: "EP-10",
			ticketTitle: "GxP Turnaround",
			status: "done",
			release: "v2.4",
			approvedBy: "QA Director",
			approvedDate: "2026-11-23",
			changeControl: "CAB-2026-44",
			ticketBody: "# EP-10\n\nDetails.",
			specs: [],
			plans: [{ name: "CalcDue.plan.json", title: "Calc Due Plan", scripts: ["src/CalcDue.ssl"], testScripts: ["tests/CalcDue.test.ssl"], planTests: [{ name: "Skips weekend", expect: "Monday" }] }],
			decisions: [],
			questions: [],
			registries: [],
			ticketFiles: [],
		});
		expect(packet).toContain("## Test Coverage & Verification");
		expect(packet).toContain("`tests/CalcDue.test.ssl`");
		expect(packet).toContain("Skips weekend");
		expect(packet).toContain("CAB-2026-44");

		const manifestInput = {
			projectName: "LabCore",
			generatedOn: "2026-11-23",
			ticketKey: "EP-10",
			ticketTitle: "GxP Turnaround",
			headSha: "abcdef1234567890",
			changeControl: "CAB-2026-44",
			targetEnvironment: "QA -> PROD",
			scopeTickets: [
				{ key: "EP-10", title: "GxP Turnaround", status: "done" },
				{ key: "EP-11", title: "Holiday Table", status: "done" },
			],
			scripts: [{ ref: "src/CalcDue.ssl", kind: "SSL Script", ticket: "EP-10" }],
			testScripts: [{ ref: "tests/CalcDue.test.ssl", ticket: "EP-10" }],
			sqlArtifacts: [{ path: "schema/database/holidays.sql", kind: "DDL source", source: "DEMO_HOLIDAYS", ticket: "EP-11" }],
			registries: [{ title: "Database", headers: ["object", "status", "ticket"], rows: [["DEMO_HOLIDAYS", "verified", "EP-11"]] }],
			checksums: [{ path: "src/CalcDue.ssl", sha256: "0123456789abcdef0123456789abcdef" }],
		};
		const manifestMd = assembleDeploymentManifestMarkdown(manifestInput);
		expect(manifestMd).toContain("HEAD Commit SHA");
		expect(manifestMd).toContain("abcdef1234567890");
		expect(manifestMd).toContain("CAB-2026-44");
		expect(manifestMd).toContain("QA -> PROD");
		expect(manifestMd).toContain("## Artifact Checksums");
		expect(manifestMd).toContain("tests/CalcDue.test.ssl");

		const manifestCsv = assembleDeploymentManifestCsv(manifestInput);
		expect(manifestCsv).toContain("DDL source,schema/database/holidays.sql,EP-11,planned,DEMO_HOLIDAYS");
		expect(manifestCsv).toContain("Test Script,tests/CalcDue.test.ssl,EP-10,planned");
		expect(manifestCsv).toContain("Registry: Database,DEMO_HOLIDAYS,EP-11,verified");
	});

	test("assembleReleaseBundleMarkdown deduplicates artifacts and assembleReleaseNotesMarkdown groups changes", () => {
		const input = {
			projectName: "LabCore",
			releaseName: "v2.4",
			generatedOn: "2026-11-23",
			headSha: "998877665544",
			gitRange: { from: "v2.3", to: "HEAD" },
			tickets: [
				{ key: "LIMS-10", title: "Holiday calendar", type: "Story", status: "done", priority: "High", summary: "Skip regional holidays" },
				{ key: "LIMS-11", title: "Fix leap-year calc", type: "Bug", status: "done", priority: "Critical" },
			],
			scripts: [
				{ ref: "src/DueDates.ssl", kind: "SSL Script", ticket: "LIMS-10" },
				{ ref: "src/DueDates.ssl", kind: "SSL Script", ticket: "LIMS-11" },
			],
			testScripts: [
				{ ref: "tests/DueDates.test.ssl", ticket: "LIMS-10" },
				{ ref: "tests/DueDates.test.ssl", ticket: "LIMS-11" },
			],
			sqlArtifacts: [
				{ path: "schema/holidays.sql", kind: "DDL", source: "HOLIDAYS", ticket: "LIMS-10" },
				{ path: "schema/holidays.sql", kind: "DDL", source: "HOLIDAYS", ticket: "LIMS-11" },
			],
			registries: [
				{ title: "Settings", headers: ["name", "status"], rows: [["DUE_DAYS", "verified"], ["DUE_DAYS", "verified"]] },
			],
			rollbackNotes: [
				{ ticket: "LIMS-10", body: "Restore backup package." },
				{ ticket: "LIMS-11", body: "Restore   backup package." },
			],
			commits: [{ sha: "998877665544", shortSha: "9988776", author: "Dev", subject: "LIMS-10 Add holiday table" }],
		};

		const bundle = assembleReleaseBundleMarkdown(input);
		expect(bundle).toContain("# Release Bundle — v2.4");
		expect(bundle).toContain("LIMS-10, LIMS-11");
		// Deduplicated to a single row for DueDates.ssl and DUE_DAYS and rollback note
		expect(bundle.match(/`src\/DueDates\.ssl`/g)?.length).toBe(1);
		expect(bundle.match(/`tests\/DueDates\.test\.ssl`/g)?.length).toBe(1);
		expect(bundle.match(/`schema\/holidays\.sql`/g)?.length).toBe(1);
		expect(bundle.match(/DUE_DAYS/g)?.length).toBe(1);
		expect(bundle.match(/Restore/g)?.length).toBe(1);
		expect(bundle).toContain("## Git Commits in Range");
		expect(bundle).toContain("9988776");

		const notes = assembleReleaseNotesMarkdown(input);
		expect(notes).toContain("# Release Notes — v2.4");
		expect(notes).toContain("## Features & Enhancements");
		expect(notes).toContain("## Bug Fixes");
		expect(notes).toContain("**LIMS-10**: Holiday calendar");
		expect(notes).toContain("**LIMS-11**: Fix leap-year calc");
		expect(notes).toContain("## Commit Highlights (`v2.3..HEAD`)");
	});

	test("buildRtmRows, assembleRtmCsv, and assembleRtmMarkdown trace full lifecycle cleanly", () => {
		const docs: DocFile[] = [
			{
				group: "tickets",
				name: "LIMS-1.md",
				path: "/ws/docs/tickets/LIMS-1.md",
				exists: true,
				ticket: "LIMS-1",
				title: "Sample Intake",
				status: "done",
				release: "v2.4",
				priority: "High",
				tasks: { done: 3, total: 3 },
				approvedBy: "QA Lead",
				approvedDate: "2026-11-23",
				changeControl: "CAB-12",
			},
			{
				group: "specs",
				name: "intake.md",
				path: "/ws/docs/specs/intake.md",
				exists: true,
				title: "Intake Spec",
				tickets: ["LIMS-1"],
				codeRefs: ["src/Intake.ssl"],
			},
			{
				group: "plans",
				name: "Intake.plan.json",
				path: "/ws/design/Intake.plan.json",
				exists: true,
				heading: "Intake Flow",
				tickets: ["LIMS-1"],
				codeRefs: ["src/Intake.ssl"],
				testScripts: ["tests/Intake.test.ssl"],
				planTests: [{ name: "Validates barcode" }],
			},
			{
				group: "knowledge",
				kind: "decisions",
				name: "decisions/0001-barcode.md",
				path: "/ws/docs/knowledge/decisions/0001-barcode.md",
				exists: true,
				title: "Use Code-128",
				tickets: ["LIMS-1"],
			},
			{
				group: "registries",
				name: "settings.csv",
				path: "/ws/docs/registries/settings.csv",
				exists: true,
				tickets: ["LIMS-1"],
				forTickets: [{ key: "LIMS-1", rows: 2, done: 2 }],
			},
		];

		const rows = buildRtmRows(docs, undefined, "1122334455667788");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			ticket: "LIMS-1",
			acceptanceCriteria: "3/3",
			specs: ["Intake Spec"],
			plans: ["Intake Flow"],
			codeScripts: ["src/Intake.ssl"],
			testScripts: ["tests/Intake.test.ssl"],
			planTests: ["Validates barcode"],
			decisions: ["Use Code-128"],
			registries: ["Application settings (2/2)"],
			approval: "QA Lead (2026-11-23)",
			changeControl: "CAB-12",
			headSha: "112233445566",
		});

		const csv = assembleRtmCsv(rows);
		expect(csv).toContain("Ticket,Title,Status,Release,Priority,Acceptance Criteria,Specs,Plans,Code Scripts,Test Scripts,Business Tests,Decisions,Registries,Approval,Change Control,Git SHA");
		expect(csv).toContain("LIMS-1,Sample Intake,done,v2.4,High,3/3,Intake Spec,Intake Flow,src/Intake.ssl,tests/Intake.test.ssl,Validates barcode,Use Code-128,Application settings (2/2),QA Lead (2026-11-23),CAB-12,112233445566");

		const md = assembleRtmMarkdown(rows, "LabCore");
		expect(md).toContain("# Requirements Traceability Matrix — LabCore");
		expect(md).toContain("### LIMS-1: Sample Intake");
		expect(md).toContain("Validates barcode");
		// Every table in RTM Markdown must respect ADR 0008!
		expect(checkTables(md)).toEqual([]);
	});
});

describe("ticketImport metadata preservation (release, priority, tags)", () => {
	test("ticketsFromTable preserves Fix Version/s, Sprint, Iteration Path, Priority, and Labels/Tags/Components", () => {
		const csv = [
			"Issue key,Summary,Status,Priority,Fix Version/s,Sprint,Labels,Labels,Component/s,Description",
			'LIMS-50,Rush intake,Open,High,v2.4,Sprint 12,gxp,due-dates,Intake Core,"h2. Scope\n\nHandle rush samples."',
			'LIMS-51,Fallback sprint,Open,Medium,,"com.atlassian.greenhopper.service.sprint.Sprint@1[id=9,name=Sprint 14,state=ACTIVE]",urgent,,,Plain text.',
		].join("\n");
		const res = ticketsFromTable(parseCsv(csv));
		expect(res.tickets).toHaveLength(2);
		expect(res.tickets[0]!.release).toBe("v2.4");
		expect(res.tickets[0]!.priority).toBe("High");
		expect(res.tickets[0]!.tags).toEqual(["gxp", "due-dates", "Intake-Core"]);
		expect(res.tickets[1]!.release).toBe("Sprint 14");
		expect(res.tickets[1]!.priority).toBe("Medium");
		expect(res.tickets[1]!.tags).toEqual(["urgent"]);

		// Mended in the version that runs and in the next one: both are kept. A ticket that moved on names old sprints too: one.
		const two = ticketsFromTable(parseCsv('Issue key,Summary,Fix Version/s,Fix Version/s,Sprint,Sprint\nLIMS-52,Two lines,6.5.0,6.3.1,,\nLIMS-53,One cell,"6.5.0, 6.3.1",,,\nLIMS-54,Moved on,,,Sprint 12,Sprint 13'));
		expect(two.tickets.map((ticket) => ticket.release)).toEqual(["6.3.1, 6.5.0", "6.3.1, 6.5.0", "Sprint 12"]);
		// The name of one version stays as it is written, and a milestone is no second release beside one.
		const named = ticketsFromTable(parseCsv('Issue key,Summary,Fix Version/s,Release,Milestone\nLIMS-55,A name,"Spring 2026, second drop",,\nLIMS-56,Both,,6.3.1,Go-live\nLIMS-57,Only that,,,Go-live'));
		expect(named.tickets.map((ticket) => ticket.release)).toEqual(["Spring 2026, second drop", "6.3.1", "Go-live"]);
		// Two names that a comma would make one of.
		const both = ticketsFromTable(parseCsv("Issue key,Summary,Fix Version/s,Fix Version/s\nLIMS-58,Two names,Spring 2026,Summer 2026"));
		expect(both.tickets[0]!.release).toBe("Spring 2026; Summer 2026");

		const adoCsv = [
			"Work Item ID,Title,State,Priority,Iteration Path,Tags,Description",
			'701,Audit log,Active,1,LabCore\\R2026.11,"iso17025; audit","<div><table><tr><th>Col</th><th>Val</th></tr><tr><td>A</td><td>1</td></tr></table></div>"',
		].join("\n");
		const ado = ticketsFromTable(parseCsv(adoCsv));
		expect(ado.tickets[0]!.release).toBe("LabCore\\R2026.11");
		expect(ado.tickets[0]!.priority).toBe("1");
		expect(ado.tickets[0]!.tags).toEqual(["iso17025", "audit"]);
		expect(ado.tickets[0]!.description).toContain("| Col | Val |");
	});

	test("ticketsFromJson preserves fixVersions/milestone, priority, and labels/components", () => {
		const jiraJson = {
			issues: [
				{
					key: "LIMS-88",
					fields: {
						summary: "Instrument bridge",
						status: { name: "In Progress" },
						priority: { name: "Major" },
						fixVersions: [{ name: "v3.0" }],
						labels: ["hl7", "bridge"],
						components: [{ name: "Interfaces" }],
						description: "Bridge notes.",
					},
				},
			],
		};
		const jira = ticketsFromJson(jiraJson);
		expect(jira.tickets[0]!.release).toBe("v3.0");
		jiraJson.issues[0]!.fields.fixVersions = [{ name: "v3.0" }, { name: "v2.9.1" }];
		expect(ticketsFromJson(jiraJson).tickets[0]!.release).toBe("v2.9.1, v3.0");
		expect(jira.tickets[0]!.priority).toBe("Major");
		expect(jira.tickets[0]!.tags).toEqual(["hl7", "bridge", "Interfaces"]);

		const ghJson = [
			{
				number: 42,
				title: "Add export tests",
				state: "OPEN",
				milestone: { title: "M5" },
				labels: [{ name: "testing" }, { name: "docs" }],
				body: "Details.",
			},
		];
		const gh = ticketsFromJson(ghJson);
		expect(gh.tickets[0]!.release).toBe("M5");
		expect(gh.tickets[0]!.tags).toEqual(["testing", "docs"]);
		expect(ticketsFromJson([{ ...ghJson[0], release: "6.3.1" }]).tickets[0]!.release).toBe("6.3.1");
	});
});

describe("a document that is exported or copied from the app", () => {
	// Bun has no page to clean HTML in; what comes out here is what the app wrote.
	mock.module("dompurify", () => ({ default: () => ({ isSupported: false, sanitize: (html: string) => html }) }));
	let view: typeof import("./viewWithFakeServer");
	beforeAll(async () => {
		view = await import("./viewWithFakeServer");
		await view.connectTestRpc();
	});
	afterAll(() => view.disconnectTestRpc());

	/** Stands in for the page an export is made in. Of what is written into it, it knows the headings, which get their anchors there. */
	const standInPage = () => {
		const { document: page, NodeFilter: filter } = globalThis;
		const url = URL.createObjectURL;
		const blobs: Blob[] = [];
		const made: any[] = [];
		const element = () => {
			const headings = () =>
				[...(one.innerHTML as string).matchAll(/<(h[1-6]\b[^>]*)>(.*?)<\/h[1-6]>/g)].map(([, tag, inner]) => ({
					textContent: inner!.replace(/<[^>]*>/g, ""),
					set id(anchor: string) {
						one.innerHTML = one.innerHTML.replace(`<${tag}>${inner}`, `<${tag} id="${anchor}">${inner}`);
					},
				}));
			const one: any = { style: {}, innerHTML: "", srcdoc: "", content: { querySelectorAll: (what: string) => (what.startsWith("h1") ? headings() : []) }, querySelectorAll: () => [], setAttribute() {}, addEventListener() {}, click() {}, remove() {} };
			made.push(one);
			return one;
		};
		(globalThis as any).document = { documentElement: { dataset: {}, style: {} }, createElement: element, createTreeWalker: () => ({ nextNode: () => null }), querySelector: () => null, body: { appendChild() {} } };
		(globalThis as any).NodeFilter = { SHOW_TEXT: 4 };
		URL.createObjectURL = (blob) => (blobs.push(blob as Blob), "blob:x");
		const putBack = () => (Object.assign(globalThis, { document: page, NodeFilter: filter }), (URL.createObjectURL = url));
		return { blobs, made, putBack };
	};

	test("each heading of a page that is saved or printed has the anchor that a link in the document leads to, also where it says what the title says", async () => {
		const { exportDocAs } = await import("../src/view/projectDocs");
		const { files, first, resetAll, setState } = view;
		resetAll();
		const path = "/ws/docs/notes/rain.md";
		first.answers = (method) => (method === "docs" ? [] : undefined);
		setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
		const { blobs, made, putBack } = standInPage();
		/** The anchors on the saved page and on the printed one, the title's first. */
		const anchorsOf = async (text: string) => {
			files.disk.set(path, { text, mtime: 1 });
			blobs.length = made.length = 0;
			await exportDocAs(path, "html-download");
			await exportDocAs(path, "print");
			return [await blobs[0]!.text(), made.find((one) => one.srcdoc).srcdoc as string].map((html) => [...html.matchAll(/<h[1-6]\b[^>]* id="([^"]*)">/g)].map((match) => match[1]));
		};
		try {
			const again = "# Rain\n\nSee [the days](#rain-1) and [the hours](#rain-2).\n\n## Rain\n\n## Peaks\n\n### Rain\n\n## Rainfall\n\n### Peaks\n";
			const anchors = ["rain", "rain-1", "peaks", "rain-2", "rainfall", "peaks-1"];
			expect(documentHeadings(again).map((heading) => heading.anchor)).toEqual(anchors);
			expect(await anchorsOf(again)).toEqual([anchors, anchors]);
			// One that is written as HTML has something else in its tag as well.
			expect(await anchorsOf(again.replace("## Rain\n", '<h2 align="center">Rain</h2>\n'))).toEqual([anchors, anchors]);
			// A number of its own is no count.
			expect(await anchorsOf("# Rain\n\n## Rain 1\n\n## Rain 2\n")).toEqual([["rain", "rain-1", "rain-2"], ["rain", "rain-1", "rain-2"]]);
			// Under a title that is none of the headings they are counted from the first.
			expect(await anchorsOf("---\ntitle: For the office\n---\n\n# Rain\n\n## Rain\n")).toEqual([["for-the-office", "rain", "rain-1"], ["for-the-office", "rain", "rain-1"]]);
		} finally {
			putBack();
			resetAll();
		}
	});

	test("one that is saved or printed has its heading as the title once, and what is copied keeps it as its heading", async () => {
		const { exportDocAs } = await import("../src/view/projectDocs");
		const { dialogs, files, first, resetAll, setState, state } = view;
		resetAll();
		const path = "/ws/docs/specs/rain-intensity.md";
		// A link to the heading as the app writes it: with the number of its note, and with the name that a link in it leads by.
		const heading = "# Peaks of [[SN-406|the winter]][^1]";
		const { anchor } = documentHeadings(heading)[0]!;
		expect(anchor).toBe("peaks-of-sn-406the-winter1");
		files.disk.set(path, { text: `---\nstatus: draft\n---\n\n${heading}\n\nSee [above](#${anchor}).\n\n## How\n\n[^1]: By hand.\n`, mtime: 1 });
		let word: any;
		const copied: string[] = [];
		first.answers = (method, args) => {
			if (method === "exportDocx") return (word = args[0]), { path: word.path };
			if (method === "clipboard") return copied.push(String(args[0])), true;
			return method === "docs" ? [] : undefined;
		};
		dialogs.ask = (_title, value) => value ?? null;
		setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
		const { blobs, made, putBack } = standInPage();
		try {
			await exportDocAs(path, "docx");
			const xml = new TextDecoder().decode(unpackZip(markdownToDocx(word)).get("word/document.xml")!);
			expect([word.path, word.title, xml.match(/Peaks of the winter/g)?.length, xml.includes("rain-intensity"), xml.includes("SN-406")]).toEqual(["/ws/docs/exports/rain-intensity.docx", "Peaks of the winter", 1, false, false]);
			await exportDocAs(path, "html-download");
			await exportDocAs(path, "print");
			const printed = made.find((one) => one.srcdoc).srcdoc as string;
			for (const html of [await blobs[0]!.text(), printed]) {
				// The title is what a link to the heading leads to.
				expect(html.match(/<h1[^>]*>.*?<\/h1>/g)).toEqual([`<h1 id="${anchor}">Peaks of the winter</h1>`]);
				expect([html.match(/<title>(.*?)<\/title>/)?.[1], html.includes(`href="#${anchor}"`), html.includes("How</h2>"), html.split("<body")[1]!.match(/Peaks of/g)?.length]).toEqual(["Peaks of the winter", true, true, 1]);
			}
			await exportDocAs(path, "html-copy");
			await exportDocAs(path, "jira-copy");
			expect(copied.map((text) => text.match(/Peaks of/g)?.length)).toEqual([1, 1]);
			expect(copied[0]).toMatch(/^<h1[^>]*>Peaks of .*the winter.*<\/h1>/);
			expect(copied[1]).toMatch(/^h1\. Peaks of the winter\^\[1\]\^\n/);
			expect([state.messages.filter((one) => one.kind === "error"), files.written, made.length > 0]).toEqual([[], [], true]);
		} finally {
			putBack();
			resetAll();
		}
	});
});

describe("code and examples in what is exported", () => {
	test("code whose fence is set in further than its item loses that before each line, and keeps its own steps", () => {
		const fence = (by: string) => `${by}\`\`\`sql\n${by}SELECT 1\n\n${by}  FROM T\n${by}\`\`\``;
		const code = (markdown: string) => codeBlocks(markdown).map((each) => each.code);
		expect(code(`1. One:\n\n${fence("    ")}\n\n- Two:\n\n${fence("    ")}\n\n- Three:\n\n${fence("  ")}\n`)).toEqual(Array.from({ length: 3 }, () => ["SELECT 1", "", "  FROM T"]));
		expect(code(fence("  "))).toEqual([["SELECT 1", "", "  FROM T"]]);
		// Less than the fence is set in, a line has nothing more to lose.
		expect(code("   ```\n SELECT 1\n\tFROM T\n   ```")).toEqual([["SELECT 1", "\tFROM T"]]);
		expect(code("> - a\n>\n>     ```\n>     x\n>     ```")).toEqual([["x"]]);
		expect(markdownToJira(`- Two:\n\n${fence("    ")}\n`)).toContain("{code:sql}\nSELECT 1\n\n  FROM T\n{code}");
	});

	test("a link or a picture that is written as code is none to be changed, and one whose name is code is", () => {
		const text = "| `![x](y)` | ![x](y) |\n\n[`Depths`](a.ssl) \\`![x](y)\\`\n\n```\n![x](y)\n```\n";
		expect(replaceOutsideCode(text, /(!?)\[([^\]]*)\]\(([^)]*)\)/g, (_, bang, name, to) => `${bang}[${name}](../${to})`)).toBe("| `![x](y)` | ![x](../y) |\n\n[`Depths`](../a.ssl) \\`![x](../y)\\`\n\n```\n![x](y)\n```\n");
	});
});
