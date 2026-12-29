import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { markdownToDocx } from "../src/bun/docx";
import { demoteMarkdownHeadings, markdownToJira, parseTestRunDocument, transformMarkdownFootnotes } from "../src/shared/docExport";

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
