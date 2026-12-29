import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { markdownToDocx } from "../src/bun/docx";
import { demoteMarkdownHeadings, markdownToJira, parseTestRunDocument, transformMarkdownFootnotes } from "../src/shared/docExport";
import { hasCatalogPlace, withFenceClosed } from "../src/shared/catalog";
import { findCodeCitations, refreshCitationExcerpt } from "../src/shared/codeCitations";
import { rewriteHeadingReferences } from "../src/shared/docLinks";
import { documentHeadings, markdownStats, nextFootnoteNumber } from "../src/shared/markdownEdit";
import { wordRuns } from "../src/shared/markdownWords";
import { namePlaces } from "../src/shared/namedLinks";
import type { DocFile } from "../src/shared/protocol";
import { extractSchemaColumns, extractSchemaPreview } from "../src/shared/schemaIndex";
import { extractTags } from "../src/shared/tags";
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

/** Code below an item in an item, code in a quote, and code in an item that nobody ended. */
const SET_IN = "- a\n  - b\n\n    ```sql\n    #weir\n    [[mill]]\n    ```\n\n> ```\n> #stage\n> ```\n\n- ```\n  #open\n\n   # Mill\n\nAfter #rain [[round]]\n";

test("tags, names of documents and words to mark are none in code that is set in, in a quote or never ended", () => {
	expect(extractTags(SET_IN)).toEqual(["rain"]);
	expect(namePlaces(SET_IN).length).toBe(1);
	expect(wordRuns(SET_IN).map(([from, to]) => SET_IN.slice(from, to))).toEqual(["a", "b", "After #rain [[round]]"]);
	expect(documentHeadings(SET_IN)).toEqual([]);
});

test("the list of a catalog has its place below an item's code, and code that nobody ends is ended", () => {
	expect(hasCatalogPlace("- ```\n  x\n\n<!-- catalog -->\n<!-- /catalog -->\n")).toBe(true);
	expect(hasCatalogPlace("> ```\n> x\n\n- a\n  - ```\n    <!-- catalog -->\n    ```\n")).toBe(false);
	expect(withFenceClosed("a\n~~~~ sql\nselect 1\n")).toBe("a\n~~~~ sql\nselect 1\n~~~~");
	expect(withFenceClosed("- ```\n  x")).toBe("- ```\n  x");
});
