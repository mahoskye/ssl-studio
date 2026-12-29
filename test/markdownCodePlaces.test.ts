import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { markdownToDocx } from "../src/bun/docx";
import { demoteMarkdownHeadings, markdownToJira, parseTestRunDocument, transformMarkdownFootnotes } from "../src/shared/docExport";
import { findCodeCitations, refreshCitationExcerpt } from "../src/shared/codeCitations";
import { rewriteHeadingReferences } from "../src/shared/docLinks";
import { markdownStats, nextFootnoteNumber } from "../src/shared/markdownEdit";
import type { DocFile } from "../src/shared/protocol";
import { extractSchemaColumns, extractSchemaPreview } from "../src/shared/schemaIndex";
import { extractSection } from "../src/shared/workContext";

const lf = (...lines: string[]) => lines.join("\n");
/** Code that begins on the line of an item, and code four blanks in: each says a heading, a footnote and more that are none. */
const CODE = lf("1. ```sql", "   # not a heading", "   [^1]: not a note", "   ```", "2. The weir", "   - The mill", "", "     ```", "     # nor this", "     ```", "");

/** The words of each paragraph of a Word file, with whether it is code. */
function wordLines(markdown: string): string[] {
	const bytes = Buffer.from(markdownToDocx({ markdown, title: "Levels" } as Parameters<typeof markdownToDocx>[0]));
	for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50; ) {
		const [method, size, name, extra] = [bytes.readUInt16LE(at + 8), bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)];
		const from = at + 30 + name + extra;
		if (bytes.toString("utf8", at + 30, at + 30 + name) === "word/document.xml") {
			const raw = bytes.subarray(from, from + size);
			const xml = (method ? inflateRawSync(raw) : raw).toString("utf8");
			return [...xml.matchAll(/<w:p>.*?<\/w:p>/gs)]
				.map(([one]) => (/Consolas|Courier|mono/i.test(one) ? "code: " : "") + [...one.matchAll(/<w:t[ >][^<]*|<w:br\/>/g)].map(([part]) => (part === "<w:br/>" ? "/" : part.replace(/^<[^>]*>/, ""))).join(""))
				.filter((line) => line.trim());
		}
		at = from + size;
	}
	throw new Error("no document in it");
}

test("in Jira code of an item is code, and what comes after it is none", () => {
	expect(markdownToJira(`${CODE}\nThe **stage**.\n`).trim()).toBe(
		lf("# {code:sql}", "# not a heading", "[^1]: not a note", "{code}", "# The weir", "#* The mill", "", "{code}", "# nor this", "{code}", "", "The *stage*."),
	);
});

test("in Word code of an item is code, and what comes after it is none", () => {
	const lines = wordLines(`${CODE}\n## The stage\n\nIt rose.[^2]\n\n[^2]: By night.\n`);
	const at = (words: string) => lines.filter((line) => line.includes(words));
	expect(at("# not a heading")).toEqual([expect.stringMatching(/^code: /)]);
	expect(at("nor this").join()).toMatch(/^code: # nor this/);
	expect(at("The stage").at(-1)).toBe("The stage");
	expect(at("It rose.").join()).toMatch(/^It rose\./);
	expect(at("```")).toEqual([]);
	expect(at("[^2]")).toEqual([]);
});

test("headings, footnotes and the table of a test run are found below code of an item, and not in it", () => {
	const text = `${CODE}\n# The stage\n\nIt rose.[^1]\n\n[^1]: By night.\n`;
	const demoted = demoteMarkdownHeadings(text, 3);
	expect(demoted).toContain("\n### The stage\n");
	expect(demoted).toContain("   # not a heading");
	expect(demoted).toContain("     # nor this");
	const noted = transformMarkdownFootnotes(text, "jira");
	expect(noted).toContain("It rose.^[1]^");
	expect(noted).toContain("   [^1]: not a note");
	expect(noted).toContain("1. By night.");
	const run = `---\ntype: test-run\n---\n${CODE}\n| Case | Result |\n| --- | --- |\n| W-1 | pass |\n`;
	expect(parseTestRunDocument("docs/run.md", run)?.cases.map((one) => one.caseId)).toEqual(["W-1"]);
});

test("a section, a count of words and the next footnote go by what stands outside the code of an item", () => {
	const text = `# Answer\n\n${CODE}\nIt rose.[^2]\n\n## The next\n\nMore.\n`;
	expect(extractSection(text, "Answer")).toBe(`${CODE}\nIt rose.[^2]`);
	expect(extractSection(text, "not a heading")).toBe("");
	expect(markdownStats("- ```\n  one two\n  ```\n\nThe mill\n\n> ```\n> three\n> ```\n").words).toBe(2);
	expect(nextFootnoteNumber("- ```\n  a[^7]\n  ```\n\nIt rose.[^2]\n")).toBe(3);
});

test("the columns of a table are read below code in an item that nobody ended", () => {
	const doc = { group: "schema", name: "WELLS.md", path: "/ws/docs/schema/WELLS.md", exists: true, title: "WELLS" } as DocFile;
	const text = "# WELLS\n\n- ```sql\n  select 1\n\n| Column | Type |\n| --- | --- |\n| DEPTH | number |\n";
	expect(extractSchemaColumns(doc, text).map(({ name }) => name)).toEqual(["DEPTH"]);
	expect(extractSchemaPreview(doc, text)).toContain("| DEPTH |");
});

test("a link to a heading follows its new name below code in an item, and not in it", () => {
	const see = "See [the weir](#weir).";
	const renamed = rewriteHeadingReferences(`- a\n  - \`\`\`\n    ${see}\n    \`\`\`\n\n${see}\n`, {
		isSameDoc: true,
		matchesDocHref: () => false,
		matchesWikiTarget: () => false,
		oldHeading: "Weir",
		oldAnchor: "weir",
		newHeading: "Mill",
		newAnchor: "mill",
	});
	expect(renamed).toEqual({ text: `- a\n  - \`\`\`\n    ${see}\n    \`\`\`\n\nSee [the weir](#mill).\n`, count: 1 });
});

test("lines of a script quoted in an item are compared and renewed without the room they stand in", () => {
	const text = "- a\n  - See [the level](level.ssl#L1-L2).\n\n    ```ssl\n    old := 1;\n    ```\n\nafter\n";
	const [citation] = findCodeCitations(text);
	expect(citation!.snippet).toBe("old := 1;");
	expect(refreshCitationExcerpt(text, citation!, "level := 2;\n\tstage := 3;\n")).toBe("- a\n  - See [the level](level.ssl#L1-L2).\n\n    ```ssl\n    level := 2;\n    \tstage := 3;\n    ```\n\nafter\n");
});
