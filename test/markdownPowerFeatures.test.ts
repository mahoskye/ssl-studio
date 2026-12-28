import { describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import { whereBlocksWent } from "../src/shared/blocksWent";
import { langBeingWritten } from "../src/shared/fencedFormat";
import { parseMarkdownTable, splitTableRow } from "../src/shared/markdownTables";
import { behindMarks, placeInSource } from "../src/shared/markdownText";
import { cursorsAfter, textChanges } from "../src/shared/textChanges";
import type { DocFile } from "../src/shared/protocol";
import { tagsToChoose } from "../src/shared/tags";

// Minimal headless browser & Monaco shims so editor modules load cleanly under Bun tests.
if (typeof (globalThis as any).window === "undefined") {
	(globalThis as any).window = {
		Error,
		Map,
		Set,
		addEventListener() {},
		removeEventListener() {},
		location: { href: "http://localhost/" },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	};
} else {
	if (!(globalThis as any).window.Error) (globalThis as any).window.Error = Error;
	if (!(globalThis as any).window.Map) (globalThis as any).window.Map = Map;
	if (!(globalThis as any).window.Set) (globalThis as any).window.Set = Set;
}
if (typeof (globalThis as any).document === "undefined") {
	(globalThis as any).document = {
		documentElement: { dataset: {}, style: {} },
		createElement: () => ({ style: {} }),
	};
}
if (typeof (globalThis as any).self === "undefined") {
	(globalThis as any).self = globalThis;
}

const noopProxy = (extra: Record<string, any> = {}) =>
	new Proxy(extra, { get: (target, prop) => (prop in target ? target[prop as any] : () => ({ dispose() {} })) });

mock.module("monaco-editor/editor/editor.api", () => ({
	Range: class {
		constructor(
			public startLineNumber: number,
			public startColumn: number,
			public endLineNumber: number,
			public endColumn: number,
		) {}
	},
	Emitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
	Uri: { from: () => ({}), file: (p: string) => ({ fsPath: p }) },
	MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
	KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512 },
	KeyCode: {},
	languages: noopProxy({
		CompletionItemKind: { File: 1, Keyword: 2, Text: 3, Snippet: 4, Field: 5, Struct: 6 },
	}),
	editor: noopProxy({ getEditors: () => [], ScrollType: { Immediate: 1 } }),
}));
mock.module("monaco-editor/features/register.all", () => ({}));
mock.module("monaco-editor/editor/contrib/semanticTokens/browser/documentSemanticTokens", () => ({}));
mock.module("monaco-editor/editor/editor.worker?worker", () => ({ default: class {} }));
mock.module(`${resolve(import.meta.dir, "../src/view/editor/markdownLive.worker.ts")}?worker`, () => ({
	default: class {},
}));
mock.module(resolve(import.meta.dir, "../src/view/editor/markdownLive.ts"), () => ({
	marksFor: async () => [],
}));

const { SLASH_COMMANDS, buildSlashCommandSnippet, collectTicketOptions, computeTextareaCompletions } = await import(
	"../src/view/editor/cmCompletion"
);
const { resolveSmartPasteText } = await import("../src/view/editor/cmKeymap");
const { mergeTsvIntoTable, parseTsvGrid } = await import("../src/view/editor/cmLiveTable");
const { extractMermaidErrorLine } = await import("../src/view/editor/cmMermaid");
const {
	classifySourceCompletion,
	extractLineContextSnippet,
	extractOutgoingLinks,
	findUnlinkedMentions,
	linkifyMentionInText,
	listsWhileTyping,
	mentionTermsForDoc,
	registerMarkdownLinks,
	SOURCE_FENCE_LANGS,
} = await import("../src/view/editor/markdownLinks");

const ROOT = "/ws/project";

const SAMPLE_DOCS: DocFile[] = [
	{
		path: `${ROOT}/docs/tickets/DEMO-101.md`,
		name: "DEMO-101.md",
		group: "tickets",
		exists: true,
		ticket: "DEMO-101",
		title: "Late sample routing",
		status: "in progress",
		tags: ["routing", "lab"],
	},
	{
		path: `${ROOT}/docs/tickets/DEMO-202.md`,
		name: "DEMO-202.md",
		group: "tickets",
		exists: true,
		ticket: "DEMO-202",
		title: "Audit log retention",
		status: "open",
		tags: ["audit"],
	},
	{
		path: `${ROOT}/docs/specs/Due-dates.md`,
		name: "Due-dates.md",
		group: "specs",
		exists: true,
		title: "Due date calculation",
		status: "accepted",
		tags: ["routing", "dates"],
	},
	{
		path: `${ROOT}/docs/knowledge/decisions/0004-cache-policy.md`,
		name: "decisions/0004-cache-policy.md",
		group: "knowledge",
		kind: "decisions",
		exists: true,
		title: "Cache invalidation policy",
		status: "accepted",
	},
	{
		path: `${ROOT}/schema/database/DEMO_HOLIDAYS.md`,
		name: "database/DEMO_HOLIDAYS.md",
		group: "schema",
		kind: "database",
		exists: true,
		title: "DEMO_HOLIDAYS",
		schemaObjects: ["DEMO_HOLIDAYS"],
	},
];

describe("Markdown `/` slash commands", () => {
	test("registers all core slash commands", () => {
		const names = SLASH_COMMANDS.map((c) => c.name);
		for (const expected of ["table", "callout", "mermaid", "ssl", "sql", "details", "toc", "footnote", "template", "date", "hr"]) {
			expect(names).toContain(expected);
		}
	});

	test("builds clean snippets with sensible cursor placement", () => {
		const tbl = buildSlashCommandSnippet("table")!;
		expect(tbl.insert).toContain("| Column 1 | Column 2 | Column 3 |");
		expect(tbl.insert.slice(tbl.selFrom, tbl.selTo)).toBe("Column 1");
		expect(tbl.focusWidget).toBe(true);

		const callout = buildSlashCommandSnippet("callout")!;
		expect(callout.insert).toBe("> [!important]\n> ");
		expect(callout.selFrom).toBe(callout.insert.length);
		expect(callout.focusWidget).toBe(true);

		const mermaid = buildSlashCommandSnippet("mermaid")!;
		expect(mermaid.insert).toContain("```mermaid\nflowchart LR");
		expect(mermaid.insert.slice(mermaid.selFrom, mermaid.selTo)).toBe("A[Start] --> B[End]");

		const ssl = buildSlashCommandSnippet("ssl")!;
		expect(ssl.insert).toBe("```ssl\n\n```");
		expect(ssl.selFrom).toBe(7);

		const sql = buildSlashCommandSnippet("sql")!;
		expect(sql.insert).toBe("```sql\n\n```");
		expect(sql.selFrom).toBe(7);

		const details = buildSlashCommandSnippet("details")!;
		expect(details.insert.slice(details.selFrom, details.selTo)).toBe("Details");

		const toc = buildSlashCommandSnippet("toc", { docText: "# Top\n\n## Alpha\n\n### Beta\n" })!;
		expect(toc.insert).toContain("<!-- toc -->");
		expect(toc.insert).toContain("- [Alpha](#alpha)");
		expect(toc.insert).toContain("  - [Beta](#beta)");

		const fn = buildSlashCommandSnippet("footnote", { docText: "Text[^1]\n\n[^1]: First\n" })!;
		expect(fn.insert).toBe("[^2]");
		expect(fn.appendEnd).toBe("\n[^2]: ");
		expect(fn.action).toBe("footnote");

		const tpl = buildSlashCommandSnippet("template")!;
		expect(tpl.action).toBe("template");

		const date = buildSlashCommandSnippet("date", { today: "2026-11-23" })!;
		expect(date.insert).toBe("2026-11-23");

		const hr = buildSlashCommandSnippet("hr")!;
		expect(hr.insert).toBe("---\n\n");
		expect(buildSlashCommandSnippet("unknown-cmd")).toBeNull();
	});
});

describe("Smart clipboard paste & TSV multi-cell table merge", () => {
	test("smart paste converts URL-over-selection, TSV, and rich HTML while respecting fences and plain-paste", () => {
		expect(
			resolveSmartPasteText({
				plain: "https://example.com/docs",
				selected: "Reference",
				insideFence: false,
			}),
		).toBe("[Reference](https://example.com/docs)");

		expect(
			resolveSmartPasteText({
				plain: "Col A\tCol B\n1\t2",
				selected: "",
				insideFence: false,
			}),
		).toBe("| Col A | Col B |\n| --- | --- |\n| 1 | 2 |");

		expect(
			resolveSmartPasteText({
				plain: "hello world",
				html: "<p><strong>hello</strong> <em>world</em></p>",
				selected: "",
				insideFence: false,
			}),
		).toBe("**hello** *world*");

		// Inside fenced code block: never convert TSV or HTML.
		expect(
			resolveSmartPasteText({
				plain: "Col A\tCol B\n1\t2",
				html: "<table><tr><td>A</td><td>B</td></tr></table>",
				selected: "",
				insideFence: true,
			}),
		).toBeNull();

		// Ctrl+Shift+V plain paste bypasses all conversions.
		expect(
			resolveSmartPasteText({
				plain: "https://example.com",
				html: "<b>link</b>",
				selected: "Click",
				insideFence: false,
				plainOnly: true,
			}),
		).toBeNull();
	});

	test("parseTsvGrid distinguishes multi-cell TSV from single-cell or plain multiline prose", () => {
		expect(parseTsvGrid("A\tB\n1\t2\r\n")).toEqual([
			["A", "B"],
			["1", "2"],
		]);
		expect(parseTsvGrid("Only\tOne\tRow")).toEqual([["Only", "One", "Row"]]);
		expect(parseTsvGrid("Just a paragraph\nwith two lines")).toBeNull();
		expect(parseTsvGrid("single cell")).toBeNull();
	});

	test("mergeTsvIntoTable expands across cells and auto-adds rows & columns while keeping alignments", () => {
		const raw = ["| Name | Count |", "| :--- | ----: |", "| Alpha | 1 |"];
		const table = parseMarkdownTable(raw, 2)!;
		const merged = mergeTsvIntoTable(table, 1, 1, "10\tNotes | extra\n20\tSecond row\r\n")!;
		expect(merged).not.toBeNull();
		expect(merged.lines.length).toBe(4);
		expect(splitTableRow(merged.lines[0]!)).toEqual(["Name", "Count", "Column"]);
		expect(merged.lines[1]).toContain(":---");
		expect(merged.lines[1]).toContain("---:");
		expect(splitTableRow(merged.lines[2]!)).toEqual(["Alpha", "10", "Notes \\| extra"]);
		expect(splitTableRow(merged.lines[3]!)).toEqual(["", "20", "Second row"]);
		expect(merged.focusRow).toBe(2);
		expect(merged.focusCol).toBe(2);
	});
});

describe("Widget & inline YAML textarea completions", () => {
	test("completes wikilinks, tags, and tickets inside widget textareas", () => {
		const wiki = computeTextareaCompletions({
			mode: "markdown",
			value: "See [[DEMO",
			caret: 10,
			filePath: `${ROOT}/docs/specs/Due-dates.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
		});
		expect(wiki?.items.some((i) => i.insert === "DEMO-101]]")).toBe(true);

		const tag = computeTextareaCompletions({
			mode: "markdown",
			value: "Tagged #rou",
			caret: 11,
			filePath: `${ROOT}/docs/specs/Due-dates.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
		});
		expect(tag?.items.some((i) => i.label === "#routing" && i.insert === "routing")).toBe(true);

		const ticket = computeTextareaCompletions({
			mode: "markdown",
			value: "Blocks DEMO-",
			caret: 12,
			filePath: `${ROOT}/docs/specs/Due-dates.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
		});
		expect(ticket?.items.map((i) => i.label)).toEqual(["DEMO-101", "DEMO-202"]);
	});

	test("completes YAML keys, statuses, tickets, and tags in inline YAML editor", () => {
		const key = computeTextareaCompletions({
			mode: "yaml",
			value: "sta",
			caret: 3,
			filePath: `${ROOT}/docs/tickets/DEMO-101.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
			listedDoc: SAMPLE_DOCS[0],
		});
		expect(key?.items[0]?.insert).toBe("status: ");
		const due = computeTextareaCompletions({ mode: "yaml", value: "du", caret: 2, filePath: `${ROOT}/docs/tickets/DEMO-101.md`, docs: SAMPLE_DOCS, root: ROOT, listedDoc: SAMPLE_DOCS[0] });
		expect(due?.items.map((i) => i.insert)).toEqual(["due: "]);

		const status = computeTextareaCompletions({
			mode: "yaml",
			value: "status: op",
			caret: 10,
			filePath: `${ROOT}/docs/tickets/DEMO-101.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
			listedDoc: SAMPLE_DOCS[0],
		});
		expect(status?.items.some((i) => i.insert.toLowerCase() === "open")).toBe(true);

		const listTicket = computeTextareaCompletions({
			mode: "yaml",
			value: "related:\n  - DEMO",
			caret: 17,
			filePath: `${ROOT}/docs/tickets/DEMO-101.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
			listedDoc: SAMPLE_DOCS[0],
		});
		expect(listTicket?.items.some((i) => i.insert === "DEMO-202")).toBe(true);

		const flowTag = computeTextareaCompletions({
			mode: "yaml",
			value: "tags: [lab, au",
			caret: 14,
			filePath: `${ROOT}/docs/tickets/DEMO-101.md`,
			docs: SAMPLE_DOCS,
			root: ROOT,
			listedDoc: SAMPLE_DOCS[0],
		});
		expect(flowTag?.items.some((i) => i.insert === "audit")).toBe(true);
	});
});

describe("a word typed in full, with longer ones that begin like it", () => {
	const ticket = (key: string, tags: string[]) => ({ ...SAMPLE_DOCS.find((d) => d.ticket)!, path: `${ROOT}/docs/tickets/${key}.md`, name: `${key}.md`, ticket: key, title: `About ${key}`, tags });
	const some = [ticket("DEMO-10", ["alphabet"]), ticket("DEMO-1", ["alpha", "alphabet"]), ticket("DEMO-11", ["alphabet"])];
	const offered = (mode: "markdown" | "yaml", value: string, list = some, explicit = false) =>
		computeTextareaCompletions({ mode, value, caret: value.length, filePath: `${ROOT}/docs/a.md`, docs: list, root: ROOT, explicit })?.items.map((item) => item.insert) ?? null;
	test("is the first in the list, so that Enter does not make it another one", () => {
		expect(offered("markdown", "See DEMO-1")).toEqual(["DEMO-1", "DEMO-10", "DEMO-11"]);
		expect(offered("markdown", "About #alpha")).toEqual(["alpha", "alphabet"]);
		expect(offered("yaml", "ticket: DEMO-1")).toEqual(["DEMO-1", "DEMO-10", "DEMO-11"]);
		expect(offered("yaml", "tags: [x, alpha")).toEqual(["alpha", "alphabet"]);
		// In the text the list puts them by how well they fit and what each has before the others: 100 less for one that goes on.
		const many = [...Array.from({ length: 200 }, (_, i) => ticket(`DEMO-1${String(i).padStart(3, "0")}`, [])), ticket("DEMO-1", [])];
		const options = collectTicketOptions(many, "DEMO-1", false);
		expect(options[0]!.label).toBe("DEMO-1");
		const typedBefore = collectTicketOptions(many, "DEMO-", false);
		const boost = (key: string) => typedBefore.find((option) => option.label === key)!.boost!;
		expect(boost("DEMO-1")).toBeGreaterThan(boost("DEMO-1000") - 100);
	});
	test("is no list by itself, unless it is asked for", () => {
		const one = [ticket("DEMO-1", ["alpha"])];
		for (const [mode, value, whole] of [["markdown", "See DEMO-1", "DEMO-1"], ["markdown", "About #alpha", "alpha"], ["yaml", "ticket: DEMO-1", "DEMO-1"]] as const) {
			expect([value, offered(mode, value, one)]).toEqual([value, null]);
			expect([value, offered(mode, value, one, true)]).toEqual([value, [whole]]);
		}
		expect([collectTicketOptions(one, "DEMO-1", false).length, collectTicketOptions(one, "DEMO-1", true).length]).toEqual([0, 1]);
	});
});

describe("the place in the Markdown that a click on what is drawn is for", () => {
	/** Both with a bar: in what is drawn, where the click is, and in the source, where the cursor comes to stand. */
	const at = (source: string, shown: string) => {
		const place = placeInSource(source, shown.replace("|", ""), shown.indexOf("|"));
		return place === null ? null : `${source.slice(0, place)}|${source.slice(place)}`;
	};
	test("is in the word that was clicked, past the marks that are not drawn", () => {
		for (const [source, shown, placed] of [
			["plain red words", "plain r|ed words", "plain r|ed words"],
			["the cat, the dog and the end", "the cat, the dog and th|e end", "the cat, the dog and th|e end"],
			["**bold** and `code` here", "bold and co|de here", "**bold** and `co|de` here"],
			["see [the note](docs/note.md) of note", "see the note of no|te", "see [the note](docs/note.md) of no|te"],
			["see [[DEMO-1|the ticket]] now", "see the tick|et now", "see [[DEMO-1|the tick|et]] now"],
			["- one\n- [ ] two\n- three", "\none\n two\nthr|ee", "- one\n- [ ] two\n- thr|ee"],
			// Beside the words: behind the last one before, with the marks that both have; and before the first one.
			["first line.\nsecond", "first line.|\nsecond", "first line.|\nsecond"],
			["**bold** end", "| bold end", "**|bold** end"],
			// What is not drawn is not counted: a code block's language, a sign by its name, tags, a list's numbers.
			["say sql\n```sql\nselect sql\n```\nsql", "say sql\nselect s|ql\nsql", "say sql\n```sql\nselect s|ql\n```\nsql"],
			["say sql\n```sql\nselect sql\n```\nsql", "say sql\nselect sql\ns|ql", "say sql\n```sql\nselect sql\n```\ns|ql"],
			["~~~ js\nlet js", "let j|s", "~~~ js\nlet j|s"],
			["R&amp;D amp &#39;39", "R&D am|p '39", "R&amp;D am|p &#39;39"],
			["<b>b</b> and <!-- b --> b", "b and b|", "<b>b</b> and <!-- b --> b|"],
			["1. one\n2. 1 more", "one\n1| more", "1. one\n2. 1| more"],
			["- [x] an x here", " an x| here", "- [x] an x| here"],
			["![red](red.png) red", " re|d", "![red](red.png) re|d"],
			["> [!tip] a tip", "a ti|p", "> [!tip] a ti|p"],
			// In code it is drawn as it is written.
			["`<b> &amp; [a](b)` b", "<b> &amp; [a](b) |b", "`<b> &amp; [a](b)` |b"],
		] as const)
			expect([shown, at(source, shown)]).toEqual([shown, placed]);
		// A cell has no lists.
		expect(placeInSource("1. first 1", "1. first 1", 1, true)).toBe(1);
	});
	test("is kept by a change elsewhere in the text, and is the end of what was changed in it", () => {
		const after = (was: string, now: string) => {
			const [text, at] = [was.replace("|", ""), was.indexOf("|")];
			const place = cursorsAfter([{ anchor: at, head: at }], textChanges(text, now), text)[0]!.head;
			return `${now.slice(0, place)}|${now.slice(place)}`;
		};
		expect([after("one t|wo", "zero one two"), after("one t|wo", "one two three"), after("one t|wo", "one two")]).toEqual(["zero one t|wo", "one t|wo three", "one t|wo"]);
		expect([after("a b|c d", "a xyz d"), after("abc|", "abcabc"), after("|abc", "")]).toEqual(["a xyz| d", "abc|abc", "|"]);
		// With its word, where both sides of it are written again; and in no word that only ends alike.
		expect([after("red| wine", "a dark red one"), after("the re|d", "a dark red wine"), after("dark wine|", "blue"), after("red red|", "no red red, red")]).toEqual(["a dark red| one", "a dark re|d wine", "blue|", "no red red, red|"]);
	});
	test("begins in a line behind the marks of a quote, a list, a task and a heading", () => {
		for (const line of ["|words", "- |next", "  12) |next", "- [ ] |next", "> |more", ">|", "> > - |more", ">|more", "## |Head", "  |more", "|#tag", "|-dash", "|"]) expect(`${line.replace("|", "").slice(0, behindMarks(line.replace("|", "")))}|`).toBe(line.slice(0, line.indexOf("|") + 1));
	});
	test("is not known where the source says something else, or nothing", () => {
		expect([at("$x^2$", "ergebn|is"), at("", "|"), at("![[pic.png]]", "|")]).toEqual([null, null, null]);
	});
});

describe("where the tables and callouts of a document went with a change", () => {
	const [A, B, C] = ["| A | B |\n| - | - |\n| one | red |", "| K | V |\n| - | - |\n| k1 | v1 |", "| X |\n| - |\n| x |"];
	test("one that says the same is the same, wherever it stands now", () => {
		expect(whereBlocksWent([A], [B, A])).toEqual([1]);
		expect(whereBlocksWent([A, B], [B, A])).toEqual([1, 0]);
		expect(whereBlocksWent([A, B, C], [C])).toEqual([null, null, 0]);
		expect(whereBlocksWent([A, A], [A, B, A])).toEqual([0, 2]);
		// Lined up afresh it says the same, too.
		expect(whereBlocksWent([A], [B, A.replaceAll("| - ", "| --- ").replace("| one |", "| one     |")])).toEqual([1]);
	});
	test("one that was changed itself is the one that is most like it, and at its place the one with its head", () => {
		const [changed, longer] = [A.replace("red", "blue"), `${A}\n| two | green |\n| three | grey |`];
		expect(whereBlocksWent([A], [B, changed])).toEqual([1]);
		expect(whereBlocksWent([A, B], [C, longer, B])).toEqual([1, 2]);
		// A column that comes in changes each of its lines.
		expect(whereBlocksWent([C], [A, "| New | X |\n| - | - |\n| n | x |"])).toEqual([1]);
		// Written afresh under its old head it is the same one where it stood, and elsewhere another one.
		const [note, afresh] = ["> [!note] When\n> one or two old words", "> [!note] When\n> all of this is new here"];
		expect([whereBlocksWent([note], [afresh], () => true), whereBlocksWent([note], [afresh])]).toEqual([[0], [null]]);
		expect([whereBlocksWent(["> [!note] When"], ["> [!note] Whens"], () => true), whereBlocksWent(["> [!note] When"], ["> [!note] Other"])]).toEqual([[0], [null]]);
		// It is gone, and another one that is nothing like it does not take its place, wherever it stands.
		expect([whereBlocksWent([A, B], [A, C], () => true), whereBlocksWent([A], [B, C], () => true)]).toEqual([[0, null], [null]]);
		expect(whereBlocksWent(["| |\n| - |\n| |"], ["| |\n| - |\n| |\n| |"], () => true)).toEqual([0]);
		expect(whereBlocksWent([A], [])).toEqual([null]);
	});
});

describe("tags to choose from while one is written", () => {
	const tagged = (path: string, tags: string[]) => ({ ...SAMPLE_DOCS[0]!, path: `${ROOT}/docs/${path}.md`, tags });
	const files = [tagged("a", ["alpha", "alphabet"]), tagged("b", ["alphabet"])];
	/** What is offered with the cursor at the bar, behind a tag that is begun. */
	const at = (marked: string) => {
		const place = marked.indexOf("|");
		const text = marked.replace("|", "");
		return tagsToChoose(files, text, text.lastIndexOf("#", place - 1) + 1, place).map(({ tag }) => tag);
	};
	test("what is being written is none of them, and the same word elsewhere in the document is one", () => {
		expect(at("About #alph|")).toEqual(["alphabet", "alpha"]);
		expect(at("About #al|ph and more")).toEqual(["alphabet", "alpha"]);
		expect(at("#alph is one\n\nAbout #alph|")).toEqual(["alphabet", "alph", "alpha"]);
		expect(at("#own and #Alpha\n\n#o|")).toEqual(["alphabet", "alpha", "own"]);
	});
});

describe("the lists of the Source view, as letters come", () => {
	test("of a code block's languages nothing is marked until one goes into the list, and of others the first", async () => {
		const { monaco } = await import("../src/view/editor/monaco");
		const [languages, editors] = [monaco.languages as any, monaco.editor as any];
		const had = [languages.registerCompletionItemProvider, editors.getEditors];
		let lists: any;
		let another = () => {};
		languages.registerCompletionItemProvider = (_language: string, given: any) => ((lists = given), { dispose() {} });
		registerMarkdownLinks();
		// The editor is for every file that is opened in it.
		const [set, other]: [unknown[], unknown[]] = [[], []];
		let shown: unknown = null;
		const editor = { getModel: () => shown, updateOptions: (options: any) => void set.push(options.suggest.selectionMode), onDidChangeModel: (hear: () => void) => ((another = hear), { dispose: () => void (another = () => {}) }) };
		editors.getEditors = () => [editor, { getModel: () => ({}), updateOptions: (options: unknown) => void other.push(options) }];
		const marks = async (text: string) => {
			const lines = text.split("\n");
			const model = (shown = { getValue: () => text, getLineContent: (n: number) => lines[n - 1]!, getOffsetAt: () => text.length });
			const { suggestions } = await lists.provideCompletionItems(model, { lineNumber: lines.length, column: lines.at(-1)!.length + 1 });
			expect(other).toEqual([]);
			return [suggestions.length > 0, ...set.splice(0)];
		};
		try {
			expect(await marks("words\n\n```js")).toEqual([true, "never"]);
			expect(await marks("words\n\n```jsx")).toEqual([true]);
			expect(await marks("> [!no")).toEqual([true, "always"]);
			// The marks that close a block open no list, and what comes next has its first word marked again.
			expect([await marks("```js"), await marks("```js\ncode\n```")]).toEqual([[true, "never"], [false, "always"]]);
			// Another file is shown in it, which may be code: there Enter takes the first word.
			await marks("```js");
			another();
			expect(set.splice(0)).toEqual(["always"]);
			another();
			expect(set).toEqual([]);
		} finally {
			[languages.registerCompletionItemProvider, editors.getEditors] = had;
		}
	});

	test("one is opened by the letters of a tag, a link or a language, and by no other word, and only our own is asked", async () => {
		registerMarkdownLinks();
		const typed = (line: string, more: { state?: number; language?: string } = {}) => {
			const asked: [unknown[], boolean][] = [];
			let hear: (typed: string) => void = () => {};
			listsWhileTyping({
				onDidType: (each: typeof hear) => ((hear = each), { dispose() {} }),
				getModel: () => ({ getLanguageId: () => more.language ?? "markdown", getLineContent: () => line }),
				getPosition: () => ({ lineNumber: 1, column: line.length + 1 }),
				getContribution: () => ({ model: { state: more.state ?? 0 }, triggerSuggest: (from: Set<unknown>, auto: boolean) => void asked.push([[...from], auto]) }),
			} as any);
			hear(line.slice(-1));
			return asked;
		};
		for (const line of ["About #a", "See [[oth", "```ss", "~~~j", "> [!no"]) {
			const [first, ...more] = typed(line);
			expect([line, first?.[1], more.length]).toEqual([line, true, 0]);
			expect(first![0]).toHaveLength(1);
			expect(typeof (first![0][0] as any).provideCompletionItems).toBe("function");
		}
		for (const line of ["Plain words", "# Heading", "About #a ", "(1"]) expect([line, typed(line)]).toEqual([line, []]);
		// It is there already, or this is no document.
		expect([typed("#a", { state: 1 }), typed("#a", { language: "ssl" })]).toEqual([[], []]);
	});
});

describe("the language of a block of code, while it is written", () => {
	/** The text with a bar where the cursor is. */
	const at = (marked: string) => langBeingWritten(marked.replace("|", ""), marked.indexOf("|"));
	test("is known where a block begins, also behind an item's mark and in a quote", () => {
		for (const [text, typed] of [["```|", ""], ["# A\n\n```ss|\n\nText", "ss"], ["~~~sq|", "sq"], ["1. ```s|", "s"], ["- a\n  - ```js|\n- b", "js"], ["> ```x|\n> more", "x"], ["1. a\n\n   ```|", ""], ["```inline``` prose\n\n```s|", "s"], ["```ssl\r\nx\r\n```\r\n```|\r\n", ""]] as const) expect([text, at(text)]).toEqual([text, typed]);
	});
	test("is not asked for behind the marks that close one, in code, and in words", () => {
		for (const text of ["```ssl\nx := 1;\n```|", "1. ```ssl\n   x := 1;\n   ```|", "1.\t```ssl\n\tx := 1;\n\t```|\n2. b", "- a\n  - ```js\n    1\n    ```|", "> ```sql\n> select 1\n> ```|", "```md\n~~~s|\n```", "Words ```s|", "```ssl x|", "```s|sl", "``|"]) expect([text, at(text)]).toEqual([text, null]);
	});
});

describe("Monaco Source completion parity helpers", () => {
	test("classifies callouts, embeds, wikilink headings, links, and tags accurately", () => {
		expect(SOURCE_FENCE_LANGS.some(([lang]) => lang === "ssl")).toBe(true);

		expect(classifySourceCompletion("> [!war", "")).toEqual({
			kind: "callout",
			typed: "war",
			restLen: 0,
			hasClose: false,
		});
		expect(classifySourceCompletion("> [!tip", "] Title")).toEqual({
			kind: "callout",
			typed: "tip",
			restLen: 0,
			hasClose: true,
		});

		expect(classifySourceCompletion("Look ![[shot", "")).toEqual({
			kind: "embed",
			typed: "shot",
			restLen: 0,
			closed: false,
		});

		expect(classifySourceCompletion("See [[Due-dates#Cal", "]]")).toEqual({
			kind: "wiki-heading",
			docName: "Due-dates",
			typed: "Cal",
			restLen: 0,
			closed: true,
		});
		expect(classifySourceCompletion("Jump [[#Over", "")).toEqual({
			kind: "wiki-heading",
			docName: "",
			typed: "Over",
			restLen: 0,
			closed: false,
		});

		expect(classifySourceCompletion("See [[DEMO", "")).toEqual({
			kind: "wiki",
			typed: "DEMO",
			restLen: 0,
			closed: false,
		});
		expect(classifySourceCompletion("See [spec](../specs/Due", ")")).toEqual({
			kind: "link",
			typed: "../specs/Due",
			restLen: 0,
		});
		expect(classifySourceCompletion("Category #rou", "")).toEqual({ kind: "tag", typed: "rou" });
		// Never suggest tags on ATX headings or CSS hex colors.
		expect(classifySourceCompletion("## Heading", "")).toBeNull();
		expect(classifySourceCompletion("Color #ffaa00", "")).toBeNull();
		expect(classifySourceCompletion("Inline `[[code", "")).toBeNull();
	});
});

describe("Mermaid syntax error line extraction", () => {
	test("extracts line numbers and cleans parser diagnostics", () => {
		expect(extractMermaidErrorLine("Parse error on line 4:\nA -->\nExpecting 'NODE'\nmermaid version 12.3.0")).toEqual({
			line: 4,
			message: "Parse error on line 4: — A -->",
		});
		expect(extractMermaidErrorLine("Lexical error on line 2. Unrecognized text.")).toEqual({
			line: 2,
			message: "Lexical error on line 2. Unrecognized text.",
		});
		expect(extractMermaidErrorLine("Unknown diagram type")).toEqual({
			line: null,
			message: "Unknown diagram type",
		});
	});
});

describe("Links Inspector: outgoing links, snippets, and unlinked mentions", () => {
	test("extracts resolved links, broken links with fix hints, embeds, ticket refs, and web links", () => {
		const here = `${ROOT}/docs/tickets/DEMO-101.md`;
		const md = [
			"---",
			"title: Late sample routing",
			"---",
			"",
			"Follow [Due dates](../specs/Due-dates.md#rules) and [Missing](../specs/Old.md).",
			"See [[0004-cache-policy]] and [[GhostNote]] plus ![[Due-dates#Overview]].",
			"Depends on DEMO-202 and [STARLIMS Docs](https://example.com/starlims).",
			"```ssl",
			"// DEMO-202 inside fence must be ignored",
			"```",
		].join("\n");

		const out = extractOutgoingLinks(md, here, SAMPLE_DOCS, {
			root: ROOT,
			broken: [{ href: "../specs/Old.md", line: 5, instead: "../specs/Due-dates.md" }],
		});

		const byTarget = new Map(out.map((item) => [`${item.kind}:${item.target}`, item]));
		expect(byTarget.get("link:../specs/Due-dates.md#rules")).toMatchObject({
			broken: false,
			heading: "rules",
			resolvedPath: `${ROOT}/docs/specs/Due-dates.md`,
		});
		expect(byTarget.get("link:../specs/Old.md")).toMatchObject({
			broken: true,
			instead: "../specs/Due-dates.md",
		});
		expect(byTarget.get("wiki:0004-cache-policy")).toMatchObject({
			broken: false,
			resolvedPath: `${ROOT}/docs/knowledge/decisions/0004-cache-policy.md`,
		});
		expect(byTarget.get("wiki:GhostNote")).toMatchObject({ broken: true });
		expect(byTarget.get("embed:Due-dates#Overview")).toMatchObject({
			broken: false,
			heading: "Overview",
			resolvedPath: `${ROOT}/docs/specs/Due-dates.md`,
		});
		expect(byTarget.get("ticket:DEMO-202")).toMatchObject({
			broken: false,
			resolvedPath: `${ROOT}/docs/tickets/DEMO-202.md`,
			line: 7,
		});
		expect(byTarget.get("web:https://example.com/starlims")).toMatchObject({
			broken: false,
			label: "STARLIMS Docs",
		});
		// Fenced DEMO-202 on line 9 should NOT be extracted.
		expect(out.filter((o) => o.kind === "ticket" && o.line === 9)).toEqual([]);
	});

	test("extracts concise context snippets and detects unlinked mentions while skipping linked docs & code", () => {
		const sampleText = [
			"---",
			"title: Notes",
			"---",
			"Wait for DEMO-101 before release.",
			"Already linked [[DEMO-101]] and `DEMO-101` in code.",
			"```",
			"DEMO-101 inside fence",
			"```",
		].join("\n");

		expect(extractLineContextSnippet(sampleText, 4)).toBe("Wait for DEMO-101 before release.");
		expect(mentionTermsForDoc({ ticket: "DEMO-101", title: "DEMO-101: Late sample routing", stem: "DEMO-101" })).toEqual([
			"Late sample routing",
			"DEMO-101",
		]);
		// Generic filenames like README/INDEX do not produce noisy mention terms.
		expect(mentionTermsForDoc({ title: "README", stem: "README" })).toEqual([]);

		const mentions = findUnlinkedMentions(
			{ path: `${ROOT}/docs/tickets/DEMO-101.md`, ticket: "DEMO-101", title: "Late sample routing", stem: "DEMO-101" },
			[
				{ path: `${ROOT}/docs/tickets/DEMO-202.md`, name: "DEMO-202.md", title: "Audit log retention", text: sampleText },
				{ path: `${ROOT}/docs/specs/Due-dates.md`, name: "Due-dates.md", title: "Due dates", text: "Mentions DEMO-101 here." },
			],
			new Set([`${ROOT}/docs/specs/Due-dates.md`]),
		);

		expect(mentions).toHaveLength(1);
		expect(mentions[0]).toMatchObject({
			path: `${ROOT}/docs/tickets/DEMO-202.md`,
			line: 4,
			column: 9,
			matchedText: "DEMO-101",
		});

		const linkedExact = linkifyMentionInText(sampleText, 4, 9, "DEMO-101", "DEMO-101");
		expect(linkedExact).toContain("Wait for [[DEMO-101]] before release.");

		const linkedAlias = linkifyMentionInText("See late sample routing today.", 1, 4, "late sample routing", "DEMO-101");
		expect(linkedAlias).toBe("See [[DEMO-101|late sample routing]] today.");
	});
});
