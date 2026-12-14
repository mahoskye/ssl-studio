// Black-box deterministic assurance suite for Markdown Live Preview & Inspector
// (shared pure logic: view modes, stats, editing, tables, fences, links, wikilinks,
// tags, tasks, HTML comments, HTML/TSV import, sections, citations, diff, Templater,
// pairwise knob coverage, and seeded state-machine tests).
// Spec: docs/features/markdown-live-preview-and-inspector.md
import { describe, expect, test } from "bun:test";
import { findCodeCitations, reanchorCitation, refreshCitationExcerpt } from "../src/shared/codeCitations";
import { bareNameTarget, fileLinks, hrefWritten, linkBeingWritten, linkChoices, linkFile, linkLeads, linkWritten, pictureFolders, rewriteHeadingReferences, withLinkFile } from "../src/shared/docLinks";
import { aggregateDocIssues, applyMultiSelectClick, hasAnyDocIssue } from "../src/shared/docSelection";
import { sectionFolder, typedDocument, typedParts } from "../src/shared/docSections";
import { closedHtmlCommentSpans, commentBlockHideLines, isStandaloneHtmlComment } from "../src/shared/htmlComments";
import {
	addToFrontMatterList,
	frontMatter,
	frontMatterRefusal,
	isReservedFrontMatterKey,
	removeFromFrontMatterList,
	replaceInFrontMatterList,
	withFrontMatter,
} from "../src/shared/frontMatter";
import { decodeHtmlEntities, htmlToMarkdown, linkAddress, looksLikeRichHtml, tsvToMarkdownTable } from "../src/shared/htmlToMarkdown";
import { parseListLine } from "../src/shared/listIndent";
import { diffInlineWords, diffMarkdownBlocks, draftCommitMessage, formatTicketChangelog, segmentMarkdownBlocks } from "../src/shared/markdownDiff";
import {
	blockquoteEnter,
	buildCalloutBlock,
	CALLOUT_PRESETS,
	CALLOUT_SPECS,
	documentHeadings,
	findHeadingLine,
	generateToc,
	insertLinkEdit,
	lineSegments,
	markdownStats,
	parseCalloutHeader,
	parseImageExpression,
	pasteUrlOverSelection,
	serializeCalloutBlock,
	smartListBackspace,
	smartListIndent,
	toggleCheckboxLine,
	toggleInlineWrap,
	upsertTocBlock,
	withImageWidth,
} from "../src/shared/markdownEdit";
import { fenceAtLine, findMarkdownCodeFences, replaceFencesInMarkdown } from "../src/shared/fencedFormat";
import { matchFenceOpen, scanFencedBlocks, stripFencedBlocks, unclosedFenceIn } from "../src/shared/markdownFences";
import { liveMarks } from "../src/shared/markdownLive";
import {
	cellValueForEdit,
	createEmptyTable,
	deleteTableColumn,
	deleteTableRow,
	enterTableRow,
	formatTable,
	insertTableColumn,
	insertTableRow,
	moveTableColumn,
	moveTableRow,
	parseMarkdownTable,
	parseTableRaw,
	serializeTableCell,
	setTableAlignment,
	sortTableByColumn,
	stepTableCell,
	tableCellTextEdit,
} from "../src/shared/markdownTables";
import { listEnter } from "../src/shared/markdownText";
import { buildDocNameIndex, docByName, linkedFrom, lookupInIndex, nameBeingWritten, nameChoices, namedLink, nameFor, namePlaces } from "../src/shared/namedLinks";
import { demoteMarkdownSection, markdownSectionTree, moveMarkdownSection, moveMarkdownSectionTo, promoteMarkdownSection } from "../src/shared/outline";
import type { DocFile } from "../src/shared/protocol";
import { extractTags, isLikelyHexColorTag, tagSearchPattern, workspaceTags } from "../src/shared/tags";
import { tasks } from "../src/shared/tasks";
import {
	DEFAULT_TEMPLATES,
	formatTemplateHeaderAttr,
	mergeTemplates,
	parseTemplateFile,
	renderTemplate,
	stripRawTemplateFrontmatter,
	stripTemplateFrontmatter,
} from "../src/shared/templater";
import {
	MARKDOWN_MODE_KEY,
	parseMarkdownViewMode,
	resolveMarkdownMode,
	shouldUpdateDefaultMode,
	type MarkdownViewMode,
} from "../src/shared/viewModes";

// =============================================================================
// 1. View Mode Resolution & Pairwise Matrix [REQ-01] [KNOB-01] [KNOB-07] [STATE-01]
// =============================================================================

describe("View mode resolution & pairwise matrix [REQ-01] [KNOB-01] [KNOB-07] [STATE-01]", () => {
	// 2-way covering array generated via pairwise.py (16 rows covering all 76 pairs of 128 combos)
	const MODE_PAIRWISE: readonly {
		livePreview: boolean;
		savedDefault: MarkdownViewMode | null;
		groupMode: MarkdownViewMode | undefined;
		readOnly: boolean;
		folder: "primary" | "secondary";
	}[] = [
		{ livePreview: false, savedDefault: "live", groupMode: "source", readOnly: false, folder: "secondary" },
		{ livePreview: true, savedDefault: "source", groupMode: "live", readOnly: true, folder: "primary" },
		{ livePreview: false, savedDefault: "read", groupMode: undefined, readOnly: true, folder: "primary" },
		{ livePreview: true, savedDefault: null, groupMode: "read", readOnly: false, folder: "secondary" },
		{ livePreview: false, savedDefault: null, groupMode: "live", readOnly: false, folder: "primary" },
		{ livePreview: true, savedDefault: "read", groupMode: "source", readOnly: true, folder: "secondary" },
		{ livePreview: false, savedDefault: "source", groupMode: "read", readOnly: true, folder: "secondary" },
		{ livePreview: true, savedDefault: "live", groupMode: undefined, readOnly: false, folder: "primary" },
		{ livePreview: true, savedDefault: null, groupMode: undefined, readOnly: true, folder: "secondary" },
		{ livePreview: true, savedDefault: "source", groupMode: "source", readOnly: false, folder: "primary" },
		{ livePreview: false, savedDefault: "live", groupMode: "read", readOnly: true, folder: "primary" },
		{ livePreview: false, savedDefault: "read", groupMode: "live", readOnly: false, folder: "secondary" },
		{ livePreview: true, savedDefault: "live", groupMode: "live", readOnly: true, folder: "primary" },
		{ livePreview: true, savedDefault: "read", groupMode: "read", readOnly: false, folder: "secondary" },
		{ livePreview: false, savedDefault: null, groupMode: "source", readOnly: false, folder: "primary" },
		{ livePreview: true, savedDefault: "source", groupMode: undefined, readOnly: true, folder: "primary" },
	];

	test("[REQ-01] [KNOB-01] [KNOB-07] [STATE-01] Q2: livePreview=false downgrades persisted 'live' default to 'source' while honoring explicit group overrides and 'read'", () => {
		expect(resolveMarkdownMode(undefined, "live", false)).toBe("source");
		expect(resolveMarkdownMode(undefined, "read", false)).toBe("read");
		expect(resolveMarkdownMode(undefined, "source", false)).toBe("source");
		expect(resolveMarkdownMode(undefined, null, false)).toBe("source");
		// Explicit manual click on Live pill in this session still works
		expect(resolveMarkdownMode("live", "live", false)).toBe("live");
		expect(resolveMarkdownMode("live", null, false)).toBe("live");
		// Persisted valid/invalid mode parsing
		expect(parseMarkdownViewMode("source")).toBe("source");
		expect(parseMarkdownViewMode("live")).toBe("live");
		expect(parseMarkdownViewMode("read")).toBe("read");
		expect(parseMarkdownViewMode("invalid")).toBeNull();
		expect(MARKDOWN_MODE_KEY).toBe("view.markdown.mode");
	});

	test.each(MODE_PAIRWISE)(
		"[KNOB-01] [KNOB-07] [CTR-12] [CTR-13] [STATE-01] pairwise mode resolution %j",
		({ livePreview, savedDefault, groupMode, readOnly, folder }) => {
			const resolved = resolveMarkdownMode(groupMode, savedDefault, livePreview);
			if (groupMode) {
				expect(resolved).toBe(groupMode);
			} else if (savedDefault === "live" && !livePreview) {
				expect(resolved).toBe("source");
			} else if (savedDefault) {
				expect(resolved).toBe(savedDefault);
			} else {
				expect(resolved).toBe(livePreview ? "live" : "source");
			}
			// Read-only folder forces effective read-only surface regardless of mode pill
			const effectiveReadOnly = resolved === "read" || readOnly;
			if (readOnly) expect(effectiveReadOnly).toBe(true);
			// Owning folder root determines relative link resolution boundary
			const folderRoot = folder === "primary" ? "/ws-primary" : "/ws-secondary";
			const docPath = `${folderRoot}/docs/note.md`;
			expect(linkLeads("./sibling.md", docPath, folderRoot)).toEqual({ file: `${folderRoot}/docs/sibling.md` });
			expect(linkLeads("../../outside.md", docPath, folderRoot)).toBeNull();
		},
	);

	test("[REQ-18] [KNOB-07] secondary split group does not overwrite global file-type default", () => {
		expect(shouldUpdateDefaultMode(0, 1)).toBe(true);
		expect(shouldUpdateDefaultMode(0, 2)).toBe(true);
		expect(shouldUpdateDefaultMode(undefined, 2)).toBe(true);
		expect(shouldUpdateDefaultMode(1, 2)).toBe(false);
	});
});

// =============================================================================
// 2. Markdown Stats (Q1), Inline Editing, Callouts, Images & ToC [REQ-02] [REQ-04] [REQ-06] [REQ-08] [REQ-09] [REQ-16]
// =============================================================================

describe("Markdown stats (Q1), inline editing, callouts, images & ToC [REQ-02] [REQ-04] [REQ-06] [REQ-08] [REQ-09] [REQ-16]", () => {
	test("[REQ-16] Q1: markdownStats excludes fenced code blocks, supports Unicode words, and matches tasks.ts (ordered + quoted/callout tasks)", () => {
		const md = [
			"---",
			"title: Quality Guide",
			"status: active",
			"---",
			"",
			"Café naïve 日本語 guide",
			"",
			"```ssl",
			":DECLARE sCode;",
			"- [ ] Fake task inside fence",
			"sCode := 'ten twenty thirty forty';",
			"```",
			"",
			"~~~sql",
			"SELECT one, two, three FROM demo_table;",
			"~~~",
			"",
			"- [x] Unordered done",
			"1. [ ] Ordered pending",
			"> [!todo] Follow up",
			"> - [x] Callout done",
			"> 2. [ ] Callout ordered pending",
		].join("\n");

		const stats = markdownStats(md);
		const proseOnly = [
			"---",
			"title: Quality Guide",
			"status: active",
			"---",
			"",
			"Café naïve 日本語 guide",
			"",
			"- [x] Unordered done",
			"1. [ ] Ordered pending",
			"> [!todo] Follow up",
			"> - [x] Callout done",
			"> 2. [ ] Callout ordered pending",
		].join("\n");
		const expectedTasks = tasks(md);
		expect(expectedTasks.length).toBe(4);
		expect(stats.tasksTotal).toBe(expectedTasks.length);
		expect(stats.tasksDone).toBe(expectedTasks.filter((t) => t.done).length);
		// Code fence words (DECLARE, sCode, Fake, task, SELECT, etc.) MUST add 0 words compared to prose-only!
		expect(stats.words).toBe(markdownStats(proseOnly).words);
		// Pure non-ASCII prose still counts words
		const unicodeOnly = markdownStats("日本語 の テスト\n");
		expect(unicodeOnly.words).toBe(3);
	});

	test("[REQ-09] inline wrapping, link insertion, checkbox cycling, and URL-over-selection paste", () => {
		const bold = toggleInlineWrap("hello world", 6, 11, "**");
		expect(bold.insert).toBe("**world**");
		const unwrapped = toggleInlineWrap("hello **world**", 8, 13, "**");
		expect(unwrapped.insert).toBe("world");

		const link = insertLinkEdit("read docs here", 5, 9);
		expect(link.insert).toBe("[docs]()");
		expect(pasteUrlOverSelection("spec", "https://example.com/spec")).toBe("[spec](https://example.com/spec)");
		expect(pasteUrlOverSelection("spec", "not a url")).toBeNull();

		expect(toggleCheckboxLine("plain task")).toBe("- [ ] plain task");
		expect(toggleCheckboxLine("- [ ] plain task")).toBe("- [x] plain task");
		expect(toggleCheckboxLine("- [x] plain task")).toBe("- [ ] plain task");
	});

	test("[REQ-04] callout parsing, serialization, and block building cover all presets", () => {
		expect(CALLOUT_PRESETS.length).toBeGreaterThanOrEqual(6);
		for (const preset of CALLOUT_PRESETS) {
			expect(CALLOUT_SPECS[preset.type]).toBeDefined();
			const built = buildCalloutBlock(preset.type, "", "Body line");
			expect(built.insert).toContain(`> [!${preset.type}]`);
			expect(built.insert).toContain("> Body line");
		}
		const parsed = parseCalloutHeader("> [!warning]- Watch out");
		expect(parsed?.spec.type).toBe("warning");
		expect(parsed?.fold).toBe("-");
		expect(parsed?.title).toBe("Watch out");
		const serialized = serializeCalloutBlock("warning", "Watch out", "-", "Line 1\nLine 2");
		expect(serialized).toBe("> [!warning]- Watch out\n> Line 1\n> Line 2");
	});

	test("[REQ-06] image expression parsing and width updates preserve alt, title, and wikilink format", () => {
		const mdImg = parseImageExpression('![Arch|420](assets/arch.png "Diagram")');
		expect(mdImg).toMatchObject({ kind: "md", alt: "Arch", width: 420, src: "assets/arch.png", title: "Diagram" });
		expect(withImageWidth('![Arch](assets/arch.png "Diagram")', 520)).toBe('![Arch|520](assets/arch.png "Diagram")');
		const wikiImg = parseImageExpression("![[diagram.png|Flow|320]]");
		expect(wikiImg).toMatchObject({ kind: "wiki", src: "diagram.png", alt: "Flow", width: 320 });
		expect(withImageWidth("![[diagram.png|Flow|320]]", null)).toBe("![[diagram.png|Flow]]");
	});

	test("[REQ-09] [REQ-02] ToC generation/upsert, heading lookup, lineSegments, and HTML comments", () => {
		const md = "# Title\n\n## Alpha\n\n### Beta\n\n## Alpha\n";
		const heads = documentHeadings(md);
		expect(heads.map((h) => h.anchor)).toEqual(["title", "alpha", "beta", "alpha-1"]);
		expect(findHeadingLine(md, "alpha-1")).toBe(7);
		expect(generateToc(md)).toContain("[Alpha](#alpha)");
		const up = upsertTocBlock(md);
		expect(up.updated).toBe(true);
		expect(upsertTocBlock(up.text).updated).toBe(false);

		// lineSegments never crosses line breaks
		const segs = lineSegments(2, 12, (pos) => (pos < 6 ? 5 : 15));
		expect(segs).toEqual([
			[2, 5],
			[6, 12],
		]);

		// Standalone & inline HTML comments
		expect(isStandaloneHtmlComment("<!-- note -->")).toBe(true);
		expect(isStandaloneHtmlComment("text <!-- note -->")).toBe(false);
		expect(closedHtmlCommentSpans("a <!-- b --> c <!-- d -->")).toHaveLength(2);
		expect(commentBlockHideLines(["a", "<!-- c -->", "b"], 2, 2, false)).toEqual({ startLine: 2, endLine: 2 });
	});

	test("[REQ-08] list continuation, blockquote enter, and smart list indent/backspace", () => {
		expect(listEnter("- first", 7)).toEqual({ start: "- " });
		expect(listEnter("1. first", 8)).toEqual({ start: "2. " });
		expect(listEnter("- [x] done", 10)).toEqual({ start: "- [ ] " });
		expect(listEnter("- ", 2)).toEqual({ keep: 0 });
		expect(blockquoteEnter("> quote", 7)).toEqual({ start: "> " });
		expect(parseListLine("  - [x] item")).toMatchObject({ kind: "task", checked: true });
		expect(smartListIndent("- item", "indent")?.text).toBe("  - item");
		expect(smartListIndent("  - item", "outdent")?.text).toBe("- item");
		expect(smartListBackspace("- ", 2)).toEqual({ from: 0, to: 2 });
	});
});

// =============================================================================
// 3. GFM Tables, Fences, Links, Wikilinks, Tags, Citations, Diff & HTML Import
//    [REQ-03] [REQ-05] [REQ-07] [REQ-14] [CTR-05] [CTR-10] [CTR-14] [CTR-16]
// =============================================================================

describe("Tables, fences, links, sections, citations, diff & HTML import [REQ-03] [REQ-05] [REQ-07] [REQ-14] [CTR-05] [CTR-10] [CTR-14] [CTR-16]", () => {
	test("[REQ-03] [CTR-05] table cell minimal edit preserves raw padding & extra overflow cells; structural ops format cleanly", () => {
		const raw = "| A | B |\n| - | - |\n| 1 | 2 | overflow |\n";
		const parsed = parseTableRaw(raw.trim());
		expect(parsed).not.toBeNull();
		expect(parsed!.extra?.[1]).toEqual(["overflow"]);

		// Single cell edit writes only cell slice and preserves overflow column
		const cellEdit = tableCellTextEdit(raw.trim(), parsed!, 1, 0, "10");
		expect(cellEdit).not.toBeNull();
		const patched = raw.trim().slice(0, cellEdit!.from) + cellEdit!.insert + raw.trim().slice(cellEdit!.to);
		expect(patched).toContain("| overflow |");
		expect(patched).toContain("10");

		// Structural operations
		const empty = createEmptyTable(2, 2); // 1 header + 2 body rows = 3 rows
		const tbl = parseMarkdownTable(empty.text.split("\n"), 0)!;
		const withRow = insertTableRow(tbl, 1, "below")!;
		expect(parseTableRaw(withRow.text)!.rows.length).toBe(4);
		const withCol = insertTableColumn(parseTableRaw(withRow.text)!, 0, 1, "right")!;
		expect(parseTableRaw(withCol.text)!.alignments.length).toBe(3);
		const aligned = setTableAlignment(parseTableRaw(withCol.text)!, 0, 0, "right")!;
		expect(parseTableRaw(aligned.text)!.alignments[0]).toBe("right");
		const sorted = sortTableByColumn(parseTableRaw("| K |\n| --- |\n| b |\n| a |")!, 0, 0, "asc")!;
		expect(parseTableRaw(sorted.text)!.rows.map((r) => r[0])).toEqual(["K", "a", "b"]);
		const movedRow = moveTableRow(parseTableRaw("| K |\n| --- |\n| a |\n| b |")!, 2, 0, -1)!;
		expect(parseTableRaw(movedRow.text)!.rows.map((r) => r[0])).toEqual(["K", "b", "a"]);
		const movedCol = moveTableColumn(parseTableRaw("| A | B |\n| --- | --- |\n| 1 | 2 |")!, 0, 0, 1)!;
		expect(parseTableRaw(movedCol.text)!.rows[0]).toEqual(["B", "A"]);
		const stepped = stepTableCell(parseTableRaw("| A | B |\n| --- | --- |\n| 1 | 2 |")!, 1, 1, 1)!;
		expect(parseTableRaw(stepped.text)!.rows.length).toBe(3);
		const entered = enterTableRow(parseTableRaw("| A | B |\n| --- | --- |\n| 1 | 2 |")!, 1, 0)!;
		expect(parseTableRaw(entered.text)!.rows.length).toBe(3);
		const delRow = deleteTableRow(parseTableRaw(entered.text)!, 2, 0)!;
		expect(parseTableRaw(delRow.text)!.rows.length).toBe(2);
		const delCol = deleteTableColumn(parseTableRaw(delRow.text)!, 0, 1)!;
		expect(parseTableRaw(delCol.text)!.alignments.length).toBe(1);
		expect(cellValueForEdit(serializeTableCell("a | b\nc"))).toBe("a | b\nc");
		expect(formatTable(parseTableRaw(delCol.text)!, 0, 0).text).toContain("|");
	});

	test("[REQ-05] [CTR-14] CommonMark §4.5 code fences ignore backtick info strings and format clean blocks", () => {
		const md = "```inline``` text\n\n```sql\nselect 1;\n```\n";
		const fences = findMarkdownCodeFences(md);
		expect(fences).toHaveLength(1);
		expect(fences[0]!.rawLang).toBe("sql");
		expect(fenceAtLine(md, 4)?.rawLang).toBe("sql");
		expect(matchFenceOpen("```inline```")).toBeNull();
		expect(scanFencedBlocks(md)).toHaveLength(1);
		expect(unclosedFenceIn("```inline``` prose\n")).toBeNull();
		expect(stripFencedBlocks(md)).not.toContain("select 1;");
		expect(replaceFencesInMarkdown(md, fences, new Map([[fences[0]!.openLine, "SELECT 1;"]]))).toContain("SELECT 1;");

		// QA-5 (CTR-14): compactForLinkScan (>16 KB doc) & findCodeCitations must NOT open phantom fences on inline ```code```
		const bigDoc =
			"```inline``` prose\n\n" +
			"Filler paragraph with plain words.\n\n".repeat(600) +
			"```\n[fake](./inside-fence.md)\n```\n\nSee [Late Link](./late.md).\n";
		expect(bigDoc.length).toBeGreaterThan(16384);
		const bigLinks = fileLinks(bigDoc).map((l) => l.href);
		expect(bigLinks).toContain("./late.md");
		expect(bigLinks).not.toContain("./inside-fence.md");

		const citWithInlineTicks = "See [Sample.ssl lines 2 to 4](src/Sample.ssl#L2-L4):\n\n```inline``` prose\n\nStill prose\n```\nnot a citation\n```\n";
		const citsTicks = findCodeCitations(citWithInlineTicks);
		expect(citsTicks).toHaveLength(1);
		expect(citsTicks[0]!.snippet).toBeUndefined();
	});

	test("[ERR-03] [CTR-04] multiline YAML block scalar refuses silent in-place mutation (returns null)", () => {
		const multilineDoc = "---\ntitle: Demo\nsummary: |\n  line one\n  line two\n---\n\nBody\n";
		expect(withFrontMatter(multilineDoc, "summary", "single")).toBeNull();
		const foldedList = "---\ntags: >\n  alpha\n  beta\n---\n\nBody\n";
		expect(addToFrontMatterList(foldedList, "tags", "gamma")).toBeNull();
	});

	test("[REQ-07] [CTR-10] [CTR-13] docLinks, namedLinks, pictureFolders, and tags obey escaping & workspace rules", () => {
		expect(linkWritten("dir/my file (1).md")).toBe("dir/my%20file%20%281%29.md");
		expect(hrefWritten("<dir/my file.md>")).toBe("dir/my file.md");
		expect(linkFile("dir/my%20file.md#sec")).toBe("dir/my file.md");
		expect(linkLeads("./b.md#L5", "/ws/docs/a.md", "/ws")).toEqual({ file: "/ws/docs/b.md", lines: { line: 5 } });
		expect(linkLeads("../outside.md", "/ws/a.md", "/ws")).toBeNull();
		expect(linkLeads("https://example.com", "/ws/a.md", "/ws")).toEqual({ web: "https://example.com" });
		expect(linkBeingWritten("see [a](docs/gu")).toBe("docs/gu");
		expect(fileLinks("See [B](./b.md) and [C](c.md).")).toHaveLength(2);
		expect(withLinkFile("See [B](./old.md).", 1, "./old.md", "./new.md")).toBe("See [B](./new.md).");

		const files: DocFile[] = [
			{ group: "specs", name: "alpha.md", path: "/ws/docs/specs/alpha.md", exists: true, title: "Alpha" },
			{ group: "tickets", name: "DEMO-1.md", path: "/ws/docs/tickets/DEMO-1.md", exists: true, ticket: "DEMO-1", title: "Demo Ticket" },
		];
		expect(linkChoices(files, "/ws/docs/specs/beta.md", "/ws").length).toBe(2);
		expect(nameBeingWritten("see [[alp")).toBe("alp");
		expect(namedLink("alpha#Setup|Go")).toEqual({ name: "alpha", heading: "Setup", words: "Go" });
		const idx = buildDocNameIndex(files, "/ws");
		expect(lookupInIndex("alpha", idx)?.path).toBe("/ws/docs/specs/alpha.md");
		expect(docByName("DEMO-1", files, "/ws")?.path).toBe("/ws/docs/tickets/DEMO-1.md");
		expect(nameFor(files[0]!, files, "/ws")).toBe("alpha");
		expect(nameChoices(files, "/ws/docs/specs/beta.md", "/ws", files).length).toBe(2);
		expect(namePlaces("Link [[alpha]] and ![[DEMO-1]]")).toHaveLength(2);
		expect(linkedFrom("/ws/docs/specs/alpha.md", [{ path: "/ws/docs/tickets/DEMO-1.md", line: 3 }], [], files, "/ws")).toHaveLength(1);
		expect(
			rewriteHeadingReferences("See [[alpha#Old]]", {
				isSameDoc: false,
				matchesDocHref: () => false,
				matchesWikiTarget: (n) => n === "alpha",
				oldHeading: "Old",
				oldAnchor: "old",
				newHeading: "New",
				newAnchor: "new",
			}).text,
		).toBe("See [[alpha#New]]");

		// Canonical pictureFolders & bareNameTarget order (configured attachments first, then note/attachments)
		const dirs = pictureFolders("/ws/docs/tickets/DEMO-1", { root: "/ws", docs: "docs", attachments: "media" });
		expect(dirs[0]).toBe("/ws/media");
		expect(dirs).toContain("/ws/docs/tickets/DEMO-1/attachments");
		expect(bareNameTarget("shot.png", "/ws/docs/a.md", ["/ws/docs/attachments/shot.png"], { root: "/ws", docs: "docs" })).toBe("/ws/docs/attachments/shot.png");

		// Tags & hex color filtering
		expect(isLikelyHexColorTag("ff00aa")).toBe(true);
		expect(isLikelyHexColorTag("release")).toBe(false);
		expect(extractTags("Text #release and #ff00aa and #qa/smoke")).toEqual(["release", "qa/smoke"]);
		expect(tagSearchPattern("#release")).toContain("release");
		expect(workspaceTags([{ ...files[0]!, tags: ["release"] }])[0]?.count).toBe(1);
	});

	test("[REQ-08] [REQ-14] [CTR-16] HTML/TSV import, section refactoring, citations, markdownDiff, liveMarks & docSelection", () => {
		expect(decodeHtmlEntities("A &amp; B &lt; C")).toBe("A & B < C");
		expect(linkAddress("javascript:alert(1)")).toBeNull();
		expect(linkAddress("https://example.com")).toBe("https://example.com");
		expect(looksLikeRichHtml("<p><strong>Hello</strong> <em>world</em></p>")).toBe(true);
		expect(htmlToMarkdown("<p><strong>Hello</strong> <em>world</em></p>")).toContain("**Hello**");
		expect(tsvToMarkdownTable("A\tB\n1\t2")).toContain("| A | B |");

		// Section tree & outline refactoring
		const doc = "# Top\n\n## First\nBody 1\n\n## Second\n- [x] Done\n";
		const tree = markdownSectionTree(doc);
		expect(tree).toHaveLength(1);
		expect(tree[0]!.children).toHaveLength(2);
		expect(moveMarkdownSection(doc, 6, "up")?.text.indexOf("## Second")).toBeLessThan(moveMarkdownSection(doc, 6, "up")!.text.indexOf("## First"));
		expect(demoteMarkdownSection(doc, 3).text).toContain("### First");
		expect(promoteMarkdownSection("# Top\n\n### Sub\n", 3).text).toContain("## Sub");
		expect(moveMarkdownSectionTo(doc, 6, 3, "before").changed).toBe(true);
		expect(sectionFolder("knowledge:decisions", { docs: "docs", schema: "schema", plans: "design" })).toBe("docs/knowledge/decisions");
		expect(typedParts("guides/setup")).toEqual({ parts: ["guides", "setup"] });
		expect(typedDocument("guides/My Setup")).toMatchObject({ folders: ["guides"], file: "My Setup.md", title: "My Setup" });

		// Code citations
		const citMd = "See [Sample.ssl lines 2 to 4](src/Sample.ssl#L2-L4):\n\n```ssl\na\nb\n```\n";
		const cits = findCodeCitations(citMd);
		expect(cits).toHaveLength(1);
		expect(reanchorCitation(citMd, cits[0]!, 5, 7)).toContain("#L5-L7");
		expect(refreshCitationExcerpt(citMd, cits[0]!, "line1\nline2\nline3\nline4\n")).toContain("line2");

		// Block diff, commit draft, changelog, Source liveMarks, docSelection
		const diff = diffMarkdownBlocks("# A\n\nOld text\n", "# A\n\nNew text\n");
		expect(diff.stats.modified).toBe(1);
		expect(segmentMarkdownBlocks("# A\n\nPara\n").length).toBe(2);
		expect(diffInlineWords("old value", "new value").after).toContain("<ins");
		expect(draftCommitMessage({ staged: [{ path: "/ws/docs/specs/a.md", staged: "modified" }], root: "/ws", ticketKey: "DEMO-1" })).toContain("DEMO-1:");
		expect(formatTicketChangelog("DEMO-1", [{ sha: "abcdef1234", shortSha: "abcdef1", author: "QA", subject: "Fix", time: Date.UTC(2026, 0, 2), files: [{ path: "a.md", status: "M" }] }])).toContain("abcdef1");
		expect(liveMarks("See [doc](./a.md) and [[Note]]").some((m) => m.kind === "link")).toBe(true);
		expect([...applyMultiSelectClick(new Set(), ["a", "b", "c"], null, "b", { ctrl: true, shift: false }).selected]).toEqual(["b"]);
		const docWithBroken: DocFile = { group: "specs", name: "a.md", path: "/ws/a.md", exists: true, broken: [{ href: "x.md", line: 1, column: 1 }] };
		const issues = aggregateDocIssues([docWithBroken], [], null);
		expect(hasAnyDocIssue(docWithBroken, issues)).toBe(true);
	});
});

// =============================================================================
// 4. Templater Engine & Seeded Table/Mode State-Machine Tests [REQ-15] [CTR-09] [STATE-01] [STATE-03]
// =============================================================================

describe("Templater engine & seeded state-machine tests [REQ-15] [CTR-09] [STATE-01] [STATE-03]", () => {
	test("[REQ-15] [CTR-09] Templater parses headers, overrides built-ins, evaluates <% tp.* %> tags, and handles cancel cleanly", async () => {
		const rawTpl = `<!-- template: ${formatTemplateHeaderAttr("name", "Custom Note")} ${formatTemplateHeaderAttr("group", "Custom")} -->\n---\ntitle: <% tp.file.title %>\nstatus: draft\n---\n\n# <% tp.file.title %>\n\n<% tp.file.cursor() %>\n`;
		const parsed = parseTemplateFile(rawTpl, "Fallback", "custom-note", "/ws/docs/templates/custom-note.md");
		expect(parsed.name).toBe("Custom Note");
		expect(parsed.source).toBe("workspace");

		const merged = mergeTemplates([parsed], DEFAULT_TEMPLATES);
		expect(merged[0]!.id).toBe("custom-note");

		const rendered = await renderTemplate(parsed.content, {
			title: "Release Plan",
			fileName: "release-plan.md",
			relativePath: "docs/release-plan.md",
			folder: "docs",
			projectName: "Demo",
			ticket: "DEMO-1",
			schemaFolder: "schema",
			plansFolder: "design",
			selection: "",
			prompt: async () => "Confirmed",
			suggest: async (labels) => labels[0] ?? null,
			clipboard: async () => "",
		});
		expect(rendered.cancelled).toBe(false);
		expect(rendered.text).toContain("# Release Plan");
		expect(rendered.cursorOffset).not.toBeNull();

		const stripped = stripTemplateFrontmatter(rendered);
		expect(stripped.text.startsWith("---")).toBe(false);
		expect(stripRawTemplateFrontmatter(parsed.content, new Set(["title"]))).not.toContain("title:");

		const cancelled = await renderTemplate("Hello <% await tp.system.prompt('Name') %>", {
			title: "X",
			fileName: "x.md",
			relativePath: "x.md",
			folder: "",
			projectName: "Demo",
			ticket: "",
			schemaFolder: "schema",
			plansFolder: "design",
			selection: "",
			prompt: async () => null,
			suggest: async () => null,
			clipboard: async () => "",
		});
		expect(cancelled.cancelled).toBe(true);
	});

	test("[STATE-03] [REQ-03] [CTR-05] seeded table state-machine preserves valid GFM invariants across 60 randomized operations", () => {
		let seed = 0x51a7f00d;
		const nextInt = (max: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed % max;
		};
		let raw = createEmptyTable(2, 2).text;
		for (let step = 0; step < 60; step++) {
			const tbl = parseTableRaw(raw);
			expect(tbl, `seed=${seed} step=${step} broke table:\n${raw}`).not.toBeNull();
			const rows = tbl!.rows.length;
			const cols = tbl!.alignments.length;
			const r = nextInt(rows);
			const c = nextInt(cols);
			const op = nextInt(7);
			let edit: { text: string } | null = null;
			if (op === 0 && rows < 8) edit = insertTableRow(tbl!, r, nextInt(2) === 0 ? "above" : "below");
			else if (op === 1 && cols < 6) edit = insertTableColumn(tbl!, r, c, nextInt(2) === 0 ? "left" : "right");
			else if (op === 2 && rows > 2 && r > 0) edit = deleteTableRow(tbl!, r, c);
			else if (op === 3 && cols > 1) edit = deleteTableColumn(tbl!, r, c);
			else if (op === 4) edit = setTableAlignment(tbl!, r, c, (["left", "center", "right"] as const)[nextInt(3)]!);
			else if (op === 5) edit = sortTableByColumn(tbl!, r, c, nextInt(2) === 0 ? "asc" : "desc");
			else {
				const cell = tableCellTextEdit(raw, tbl!, r, c, `val-${step}`);
				if (cell) {
					raw = raw.slice(0, cell.from) + cell.insert + raw.slice(cell.to);
					continue;
				}
			}
			if (edit) raw = edit.text;
		}
		const finalTbl = parseTableRaw(raw);
		expect(finalTbl).not.toBeNull();
		expect(finalTbl!.rows.length).toBeGreaterThanOrEqual(2);
		expect(finalTbl!.alignments.length).toBeGreaterThanOrEqual(1);
	});
});

// =============================================================================
// 6. Cycle 3 Adversarial Ratchets (MD-C3-D2, MD-C3-D6)
// =============================================================================

describe("Cycle 3 shared security & path ratchets [REQ-07] [REQ-11] [CTR-03] [CTR-04] [CTR-13] [ERR-01] [ERR-02] [ERR-03]", () => {
	test("[MD-C3-D2] [REQ-11] [CTR-04] [ERR-01] [ERR-02] [ERR-03] frontMatter prevents prototype pollution and never throws TypeError on reserved or Object.prototype keys", () => {
		const protoListDoc = "---\n__proto__:\n  - boom\n---\nbody";
		const fmList = frontMatter(protoListDoc);
		expect(Object.getPrototypeOf(fmList.values)).toBeNull();
		expect(Object.keys(fmList.values)).toEqual([]);
		expect(({} as Record<string, unknown>).boom).toBeUndefined();

		const mixedDoc = "---\ntags:\n  - safe\n__proto__:\n  - orphan\nconstructor: evil\nprototype: bad\ntitle: Clean\n---\nbody";
		const fmMixed = frontMatter(mixedDoc);
		expect(Object.getPrototypeOf(fmMixed.values)).toBeNull();
		expect(fmMixed.values.title).toBe("Clean");
		expect(fmMixed.values.tags).toEqual(["safe"]);
		expect(Object.hasOwn(fmMixed.values, "__proto__")).toBe(false);
		expect(Object.hasOwn(fmMixed.values, "constructor")).toBe(false);
		expect(Object.hasOwn(fmMixed.values, "prototype")).toBe(false);

		const simpleDoc = "---\ntitle: Hello\n---\nbody";
		for (const reserved of ["__proto__", "constructor", "prototype", "__PROTO__", "Constructor"]) {
			expect(isReservedFrontMatterKey(reserved)).toBe(true);
			expect(withFrontMatter(simpleDoc, reserved, "x")).toBeNull();
			expect(addToFrontMatterList(simpleDoc, reserved, "x")).toBeNull();
			expect(removeFromFrontMatterList(simpleDoc, reserved, "x")).toBeNull();
			expect(replaceInFrontMatterList(simpleDoc, reserved, "a", "b")).toBeNull();
			expect(frontMatterRefusal(simpleDoc, reserved)).toContain("reserved");
		}

		// Non-reserved Object.prototype property names (`toString`, `valueOf`) work cleanly without hitting Object.prototype functions.
		const addedToString = addToFrontMatterList(simpleDoc, "toString", "alpha");
		expect(addedToString).toContain("toString: [alpha]");
		const removedToString = removeFromFrontMatterList(addedToString!, "toString", "alpha");
		expect(removedToString).not.toContain("toString:");
		const addedValueOf = addToFrontMatterList(simpleDoc, "valueOf", "beta");
		expect(addedValueOf).toContain("valueOf: [beta]");
	});

	test("[MD-C3-D6] [REQ-07] [CTR-03] [CTR-13] linkFile & linkLeads reject Windows UNC paths and resolve leading-backslash paths safely inside root", () => {
		expect(linkFile("\\\\server\\share\\secret.md")).toBe("");
		expect(linkLeads("\\\\server\\share\\secret.md", "/ws/docs/a.md", "/ws")).toBeNull();
		expect(linkLeads("//server/share/secret.md", "/ws/docs/a.md", "/ws")).toBeNull();
		expect(linkLeads("mailto:test@example.com", "/ws/docs/a.md", "/ws")).toBeNull();
		expect(linkLeads("javascript:alert(1)", "/ws/docs/a.md", "/ws")).toBeNull();
		expect(linkLeads("data:text/html,<script>alert(1)</script>", "/ws/docs/a.md", "/ws")).toBeNull();

		// Single leading backslash is treated as workspace-root-relative (matching leading `/`), while traversal out of root is rejected.
		expect(linkLeads("\\docs\\target.md", "/ws/docs/sub/a.md", "/ws")).toEqual({ file: "/ws/docs/target.md" });
		expect(linkLeads("\\..\\outside.md", "/ws/docs/a.md", "/ws")).toBeNull();
	});
});
