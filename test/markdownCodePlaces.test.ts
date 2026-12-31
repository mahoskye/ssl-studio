import { expect, test } from "bun:test";
import { inflateRawSync } from "node:zlib";
import { marked } from "marked";
import { markdownToDocx } from "../src/bun/docx";
import { demoteMarkdownHeadings, markdownToJira, parseTestRunDocument, transformMarkdownFootnotes } from "../src/shared/docExport";
import { hasCatalogPlace, withFenceClosed } from "../src/shared/catalog";
import { findCodeCitations, refreshCitationExcerpt } from "../src/shared/codeCitations";
import { rewriteHeadingReferences } from "../src/shared/docLinks";
import { codeBlocks } from "../src/shared/markdownCode";
import { diffMarkdownBlocks, segmentMarkdownBlocks } from "../src/shared/markdownDiff";
import { documentHeadings, markdownStats, nextFootnoteNumber } from "../src/shared/markdownEdit";
import { wordRuns } from "../src/shared/markdownWords";
import { protectedMarkdownSpans, replaceErDiagramBlock } from "../src/shared/menuBar";
import { namePlaces } from "../src/shared/namedLinks";
import type { DocFile } from "../src/shared/protocol";
import { extractSchemaColumns, extractSchemaPreview } from "../src/shared/schemaIndex";
import { mergeSqlTablesIntoMarkdown, parseCreateTables } from "../src/shared/sqlSchema";
import { extractTags } from "../src/shared/tags";
import { cut, extractSection } from "../src/shared/workContext";
import { expandTransclusionsMarkdown, extractFootnoteDefinition } from "../src/view/editor/markdownHtml";

const lf = (...lines: string[]) => lines.join("\n");
/** Code that begins on the line of an item, and code four blanks in: each says a heading, a footnote and more that are none. */
const CODE = lf("1. ```sql", "   # not a heading", "   [^1]: not a note", "   ```", "2. The weir", "   - The mill", "", "     ```", "     # nor this", "     ```", "");

/** The document in a Word file. */
function wordXml(markdown: string): string {
	const bytes = Buffer.from(markdownToDocx({ markdown, title: "Levels" } as Parameters<typeof markdownToDocx>[0]));
	for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50; ) {
		const [method, size, name, extra] = [bytes.readUInt16LE(at + 8), bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)];
		const from = at + 30 + name + extra;
		if (bytes.toString("utf8", at + 30, at + 30 + name) === "word/document.xml") {
			const raw = bytes.subarray(from, from + size);
			const xml = (method ? inflateRawSync(raw) : raw).toString("utf8");
			return xml;
		}
		at = from + size;
	}
	throw new Error("no document in it");
}

/** The words of each paragraph of a Word file, with whether it is code. */
const wordLines = (markdown: string) =>
	[...wordXml(markdown).matchAll(/<w:p>.*?<\/w:p>/gs)]
		.map(([one]) => (/Consolas|Courier|mono/i.test(one) ? "code: " : "") + [...one.matchAll(/<w:t[ >][^<]*|<w:br\/>/g)].map(([part]) => (part === "<w:br/>" ? "/" : part.replace(/^<[^>]*>/, ""))).join(""))
		.filter((line) => line.trim());

/** What is a block of code in Word, in Jira, and on a page of HTML, without the empty lines. */
const filled = (lines: string[]) => lines.filter((line) => line.trim()).join("\n");
const plain = (xml: string) => xml.replace(/<[^>]*>/g, "").replace(/&(lt|gt|quot|amp);/g, (_, sign: string) => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[sign]!);
/** Lines of code that follow each other are one block: something stands between two boxes. */
const wordCode = (markdown: string) => {
	const all: string[][] = [];
	let open = false;
	for (const [line] of wordXml(markdown).matchAll(/<w:p>.*?<\/w:p>/gs)) {
		const code = line.includes('w:val="SSLStudioCode');
		if (code && !open) all.push([]);
		if (code) all.at(-1)!.push(plain(line));
		open = code;
	}
	return all.map(filled);
};
const jiraCode = (markdown: string) => [...markdownToJira(markdown).matchAll(/^(?:[*#]+ )?\{code(?::[^}\n]*)?\}\n(.*?)^\{code\}$/gms)].map(([, code]) => filled(code!.split("\n")));
const pageCode = (markdown: string) => [...(marked.parse(markdown, { async: false, gfm: true }) as string).matchAll(/<pre><code[^>]*>(.*?)<\/code><\/pre>/gs)].map(([, code]) => filled(plain(code!).split("\n")));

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

test("a comparison has the code of an item with its item, and what comes below as blocks of its own", () => {
	const text = "1. ```sql\n   select 1\n\n   from wells\n   ```\n2. The weir\n\n   - The mill\n\n     ```\n     # stage\n     ```\n\n# After\n\nIt rose.\n";
	expect(segmentMarkdownBlocks(text).map(({ kind, raw }) => [kind, raw.split("\n").length])).toEqual([["list-item", 5], ["list-item", 1], ["list-item", 1], ["code", 3], ["heading", 1], ["paragraph", 1]]);
	expect(segmentMarkdownBlocks(text)[3]!.raw).toBe("```\n# stage\n```");
});

test("a chart of tables in an item is replaced where it stands", () => {
	const text = "- a\n  - ```mermaid\n    %% old\n    erDiagram\n    ```\n\nafter\n";
	expect(replaceErDiagramBlock(text, "```mermaid\nerDiagram\n  WELLS\n```\n")).toEqual({ text: "- a\n  - ```mermaid\n    erDiagram\n      WELLS\n    ```\n\nafter\n", replaced: true });
});

test("below code in an item an address is kept in a replacement, and a footnote and an embedded document are found", async () => {
	const text = "- ```\n  [^1]: no note\n  ![[weir]]\n  ```\n\nSee [a](mill.md).[^1]\n\n[^1]: By night.\n\n![[weir]]\n";
	expect([...protectedMarkdownSpans(text).keys()]).toEqual([6, 8, 10]);
	expect(extractFootnoteDefinition(text, "1")).toEqual({ text: "By night.", line: 8 });
	const asked: string[] = [];
	const shown = await expandTransclusionsMarkdown(text, "/ws/a.md", async (inner) => (asked.push(inner), null));
	expect([asked, shown]).toEqual([["weir"], text]);
});

test("a text cut short below an item's code is not given the end of a block it does not have open", () => {
	const code = "- ```\n  stage\n  ```\n\n";
	expect(cut(`${code}It rose by night`, code.length + 8)).toBe(`${code}It rose … (cut short)`);
	expect(cut("~~~~\nIt rose by night", 13)).toBe("~~~~\nIt rose … (cut short)\n~~~~");
});

test("the columns of a script go into the table that stands below code in an item, and no second table is made", () => {
	const text = "# WELLS\n\n1. ```sql\n   select DEPTH from WELLS\n   ```\n\n| Column | Type | Constraints | Notes |\n| --- | --- | --- | --- |\n| DEPTH | `NUMBER` | — | In metres |\n";
	const merged = mergeSqlTablesIntoMarkdown(text, parseCreateTables("CREATE TABLE WELLS (DEPTH NUMBER, STAGE NUMBER);"));
	expect([merged.addedTables, merged.addedColumns, merged.text.split("| Column |").length - 1]).toEqual([0, 1, 1]);
	expect(merged.text).toContain("In metres");
	expect(merged.text.startsWith(text.slice(0, text.indexOf("| DEPTH")))).toBe(true);
});

test("code with an empty line in it is whole in Word and in Jira, as on a page, and what comes after it is none", () => {
	const after = lf("2. Read **the gauge**.", "", "## After", "", "See [the mill](mill.md).", "", "| Well | Level |", "| --- | --- |", "| W-1 | 12 |", "");
	const cases = [
		lf("1. ```sql", "   SELECT LEVEL", "", "   FROM WELLS", "   ```", after),
		lf("1. ```mermaid", "   graph TD", "", "   A --- B", "   ```", after),
		lf("Do this:", "   - ```sql", "     SELECT 2", "", "     FROM WELLS", "     ```", "", after),
		lf("> ```sql", "> SELECT 3", ">", "> FROM WELLS", "> ```", "", after),
		lf("> 1. ```sql", ">    SELECT 4", ">", ">    FROM WELLS", ">    ```", "> 2. quoted", "", after),
		lf("- > ```sql", "  > SELECT 5", "  >", "  > FROM WELLS", "  > ```", "", after),
		lf("> [!note] Levels", "> - ```sql", ">   SELECT 6", ">", ">   FROM WELLS", ">   ```", "", after),
		lf("- a", "  - b", "", "    - ```sql", "      SELECT 7", "", "      FROM WELLS", "      ```", "", after),
	];
	for (const text of cases) {
		const page = pageCode(text);
		expect(page).toHaveLength(1);
		expect([text, jiraCode(text), wordCode(text)]).toEqual([text, page, page]);
		const jira = markdownToJira(text);
		for (const said of ["Read *the gauge*.", "\nh2. After\n", "[the mill|mill.md]", "||Well||Level||"]) expect(jira).toContain(said);
		expect(jira + wordLines(text).join("\n")).not.toContain("```");
		expect(wordLines(text)).toContain("After");
	}
	expect(markdownToJira(cases[3]!)).toStartWith("{quote}\n{code:sql}\nSELECT 3\n\nFROM WELLS\n{code}\n{quote}\n");
	expect(markdownToJira(cases[4]!)).toStartWith("{quote}\n# {code:sql}\nSELECT 4\n\nFROM WELLS\n{code}\n# quoted\n{quote}\n");
});

/** The same numbers in each run, from 0 up to 1. */
function numbers(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

test("in ten thousand made documents the code in Jira, and in some of them in Word, is that of the document", () => {
	const next = numbers(135);
	const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
	let withCode = 0;
	for (let nth = 0; nth < 10_000; nth++) {
		let line = 0;
		const text = Array.from({ length: 3 + Math.floor(next() * 12) }, () => {
			const before = one(["", "", "", "  ", "   ", "    ", "      ", "- ", "1. ", "2. ", "  - ", "   - ", "> ", "> ", "> - ", ">   ", "- > ", "  > ", "- - ", ">"]);
			return before + one(["```", "```", "```sql", "~~~", "````", "", "", `w${++line}`, `w${++line}`, `# w${++line}`]);
		}).join("\n");
		const code = codeBlocks(text).map((block) => filled(block.code));
		if (code.length) withCode++;
		expect([text, jiraCode(text)]).toEqual([text, code]);
		if (nth % 20 === 0) expect([text, wordCode(text)]).toEqual([text, code]);
	}
	expect(withCode).toBeGreaterThan(5000);
});

test("a comparison marks what changed in the code of an item and of a quote, and shows no tag as text", () => {
	const drawn = (source: string) => marked.parse(source, { async: false, gfm: true }) as string;
	for (const [lead, room] of [["1. ", "   "], ["> ", "> "], ["- a\n\n  - ", "    "], ["> - ", ">   "], ["- a\n  ", "  "]]) {
		const text = (level: number, word: string) => `${lead}\`\`\`sql\n${room}SELECT ${level} < 9\n${room.trimEnd()}\n${room}FROM WELLS\n${room}\`\`\`\n${room}${word}\n`;
		const row = diffMarkdownBlocks(text(1, "noon"), text(2, "night")).rows.find((each) => each.kind === "modified")!;
		const [was, now] = [drawn(row.beforeHighlighted!), drawn(row.afterHighlighted!)];
		expect([lead, was + now]).toEqual([lead, expect.not.stringContaining("&lt;del")]);
		expect(was + now).not.toMatch(/&lt;(?:ins|\/)|```/);
		expect(was).toMatch(/<pre><code class="language-sql">SELECT <del class="md-diff-del">1<\/del> &lt; 9\n\nFROM WELLS<\/code><\/pre>/);
		expect(now).toMatch(/<pre><code class="language-sql">SELECT <ins class="md-diff-ins">2<\/ins> &lt; 9\n\nFROM WELLS<\/code><\/pre>/);
		expect(now).toContain('<ins class="md-diff-ins">night</ins>');
		expect(now.trim()).toMatch(/<\/(?:ol|ul|blockquote)>$/);
	}
	// Code that is new in an item is marked line by line.
	const [added] = diffMarkdownBlocks("- a\n", "- a\n  ```\n  stage\n  ```\n").rows;
	expect(drawn(added!.afterHighlighted!)).toContain('<pre><code><ins class="md-diff-ins">stage</ins></code></pre>');
});
