import { describe, expect, test } from "bun:test";
import {
	blockquoteEnter,
	buildCalloutBlock,
	documentHeadings,
	findHeadingLine,
	insertLinkEdit,
	parseCalloutHeader,
	parseImageExpression,
	pasteUrlOverSelection,
	serializeCalloutBlock,
	smartListBackspace,
	smartListIndent,
	toggleCheckboxLine,
	calloutPlaces,
	linesWithoutTasks,
	toggleCheckboxLines,
	toggleInlineWrap,
	undoStep,
	withImageWidth,
} from "../src/shared/markdownEdit";

const apply = (text: string, edit: ReturnType<typeof toggleInlineWrap>) => ({
	text: text.slice(0, edit.changeFrom) + edit.insert + text.slice(edit.changeTo),
	sel: [edit.selFrom, edit.selTo] as [number, number],
});

describe("Obsidian inline wrap toggling", () => {
	test("wraps and unwraps selected text cleanly for bold, italic, code, strike, highlight", () => {
		const wrapped = apply("hello world", toggleInlineWrap("hello world", 6, 11, "**"));
		expect(wrapped).toEqual({ text: "hello **world**", sel: [8, 13] });
		const unwrapped = apply(wrapped.text, toggleInlineWrap(wrapped.text, 8, 13, "**"));
		expect(unwrapped).toEqual({ text: "hello world", sel: [6, 11] });
		// Unwraps when markers themselves are included in the selection.
		const unwrappedIncl = apply(wrapped.text, toggleInlineWrap(wrapped.text, 6, 15, "**"));
		expect(unwrappedIncl).toEqual({ text: "hello world", sel: [6, 11] });
		// Highlight ==text== and inline `code`.
		expect(apply("key fact", toggleInlineWrap("key fact", 0, 8, "==")).text).toBe("==key fact==");
		expect(apply("run foo", toggleInlineWrap("run foo", 4, 7, "`")).text).toBe("run `foo`");
	});

	test("keeps outer spaces outside markers", () => {
		expect(apply("hello world ", toggleInlineWrap("hello world ", 5, 12, "**"))).toEqual({
			text: "hello **world** ",
			sel: [8, 13],
		});
	});

	test("toggles the word under a collapsed cursor, or inserts empty markers on blank space", () => {
		const boldWord = apply("hello world", toggleInlineWrap("hello world", 8, 8, "**"));
		expect(boldWord).toEqual({ text: "hello **world**", sel: [10, 10] });
		const unboldWord = apply(boldWord.text, toggleInlineWrap(boldWord.text, 10, 10, "**"));
		expect(unboldWord).toEqual({ text: "hello world", sel: [8, 8] });
		expect(apply("hello ", toggleInlineWrap("hello ", 6, 6, "**"))).toEqual({ text: "hello ****", sel: [8, 8] });
	});

	test("italic * inside bold **word** wraps as ***word*** instead of breaking bold", () => {
		const res = apply("**word**", toggleInlineWrap("**word**", 2, 6, "*"));
		expect(res.text).toBe("***word***");
	});
});

describe("Obsidian checkbox cycling (Ctrl+L)", () => {
	test("cycles plain text -> unchecked -> checked -> unchecked and converts bullets", () => {
		expect(toggleCheckboxLine("Write spec")).toBe("- [ ] Write spec");
		expect(toggleCheckboxLine("  Indented")).toBe("  - [ ] Indented");
		expect(toggleCheckboxLine("- Bullet item")).toBe("- [ ] Bullet item");
		expect(toggleCheckboxLine("* Star item")).toBe("* [ ] Star item");
		expect(toggleCheckboxLine("- [ ] Task")).toBe("- [x] Task");
		expect(toggleCheckboxLine("- [x] Task")).toBe("- [ ] Task");
		expect(toggleCheckboxLine("> - [ ] Quoted task")).toBe("> - [x] Quoted task");
	});

	test("over several lines only the tasks change, and all to the same", () => {
		expect(toggleCheckboxLines(["## Done", "", "- [ ] one", "- [x] two", "Words"])).toEqual(["## Done", "", "- [x] one", "- [x] two", "Words"]);
		expect(toggleCheckboxLines(["- [x] one", "", "> - [X] two"])).toEqual(["- [ ] one", "", "> - [ ] two"]);
	});

	test("lines without a task become tasks, but no heading and no empty line", () => {
		expect(toggleCheckboxLines(["## To do", "", "- one", "two", "> ", "#tag"])).toEqual(["## To do", "", "- [ ] one", "- [ ] two", "> ", "- [ ] #tag"]);
	});
});

describe("a whole document made into tasks", () => {
	const page = ["---", "ticket: A-1", "related: []", "---", "", "# A-1", "", "one", "", "```ssl", "x := 1;", "```", "", "| a | b |", "| --- | --- |", "| 1 | 2 |", "", "---", "", "> two", "- three"].join("\n");
	test("its properties, code, tables and rules stay what they are", () => {
		const lines = page.split("\n");
		const without = linesWithoutTasks(page);
		const after = toggleCheckboxLines(lines, (at) => without(at + 1));
		expect(after.filter((line, i) => line !== lines[i])).toEqual(["- [ ] one", "> - [ ] two", "- [ ] three"]);
		// Once more, and the tasks are ticked, nothing else.
		expect(toggleCheckboxLines(after, (at) => without(at + 1)).filter((line, i) => line !== after[i])).toEqual(["- [x] one", "> - [x] two", "- [x] three"]);
	});
	test("the first line of a table that is only begun stays too", () => {
		const without = linesWithoutTasks("words\n| Part | What |\n");
		expect([1, 2].map(without)).toEqual([false, true]);
	});
	test("one line of them alone stays too, and a line that is only words is none of them", () => {
		const without = linesWithoutTasks(page);
		expect(toggleCheckboxLines(["ticket: A-1"], () => without(2))).toEqual(["ticket: A-1"]);
		expect([1, 2, 4, 8, 10, 11, 12, 14, 16, 20].map(without)).toEqual([true, true, true, false, true, true, true, true, true, false]);
	});
});

describe("what is no task in a document", () => {
	const made = (page: string) => {
		const lines = page.split("\n");
		const without = linesWithoutTasks(page);
		return toggleCheckboxLines(lines, (at) => without(at + 1)).filter((line, i) => line !== lines[i]);
	};
	test("a callout keeps its first line, and code in a quote or an item stays code", () => {
		expect(made("> [!note] Title\n> words\n>\n> ```ssl\n> x := 1;\n>\n> ```\n\n- item\n  ```\n  y\n  ```\nlast")).toEqual(["> - [ ] words", "- [ ] item", "- [ ] last"]);
	});
	test("a table without bars at its ends, formulas, comments, underlines and definitions stay what they are", () => {
		expect(made("a | b\n--- | ---\n1 | 2\n\nthis | that\n\n$$\nx = y\n$$\n$$z$$\n")).toEqual(["- [ ] this | that"]);
		expect(made("Title\n=====\n\nSub\n--\n\n<!-- catalog\nmore -->\nwords <!-- why -->\n[1]: https://example.com\n[^2]: a note\n[x] y")).toEqual(["- [ ] Title", "- [ ] Sub", "- [ ] words <!-- why -->", "- [ ] [x] y"]);
	});
	test("code that begins on an item's own line ends where it ends, in a quote as well", () => {
		expect(made("1. ```ssl\n   x := 1;\n   ```\n2. Run it\n\n- Tell the lab\n\nCall them")).toEqual(["2. [ ] Run it", "- [ ] Tell the lab", "- [ ] Call them"]);
		expect(made("> 1. ```ssl\n>    x := 1;\n>    ```\n> 2. Run it\n\nCall them")).toEqual(["> 2. [ ] Run it", "- [ ] Call them"]);
		expect(made("> > [!tip] Within\n> > words\n> > | a | b |\n> > | - | - |\n> after")).toEqual(["> > - [ ] words", "> - [ ] after"]);
	});
	test("a comment that is only named in code is none, and a name in brackets defines no link", () => {
		expect(made("Begin with `<!--` here\none\nEnd with `-->` there")).toEqual(["- [ ] Begin with `<!--` here", "- [ ] one", "- [ ] End with `-->` there"]);
		expect(made('[Ann]: check the limits\n[a]: <b c> "Title"\n[b]: https://example.com (why)')).toEqual(["- [ ] [Ann]: check the limits"]);
	});
	test("an empty line under the properties is no part of them", () => {
		expect(["---\na: 1\n---\n\nwords", "```\nx\n```\n\nwords"].map((page) => linesWithoutTasks(page)(4))).toEqual([false, false]);
	});
});

describe("the places of a callout's words", () => {
	test("each place in the document has one in the box of the title or of the text, and back", () => {
		const lines = ["> [!tip]- When [due] ", "> due one", ">", ">  two"];
		const text = lines.join("\n");
		const places = calloutPlaces(lines);
		expect(["When", "]- ", "due]", "due one", "one"].map((words) => places.at(text.indexOf(words)))).toEqual([{ body: false, at: 0 }, { body: false, at: 0 }, { body: false, at: 6 }, { body: true, at: 0 }, { body: true, at: 4 }]);
		expect(places.at(text.indexOf("two"))).toEqual({ body: true, at: 10 });
		for (const words of ["due one", "one", "two"]) expect(places.from(true, places.at(text.indexOf(words)).at)).toBe(text.indexOf(words));
		expect(places.from(false, 6)).toBe(text.indexOf("due]"));
		expect(places.from(true, 99)).toBe(text.length);
	});
	test("one within an item of a list has the item's indent before it", () => {
		const places = calloutPlaces(["- > [!note] Title", "  > words"], "  ");
		expect(places.at("- > [!note] Title\n  > ".length)).toEqual({ body: true, at: 0 });
		expect(calloutPlaces(["> [!note]"]).from(false, 4)).toBe(9);
	});
});

describe("one step of undo", () => {
	/** How many steps a row of changes makes: each is the text before and after it, written whole as a box writes it. */
	const steps = (texts: string[], wait = 100, kind: "box" | "other" = "box") => {
		let last: Parameters<typeof undoStep>[0] = null;
		let count = 0;
		texts.slice(1).forEach((inserted, i) => {
			const { step, joins } = undoStep(last, { from: 40, removed: texts[i]!, inserted, kind }, i * wait);
			if (!joins) count++;
			last = step;
		});
		return count;
	};
	test("a word typed in a table's cell or a callout is one, and so is one deleted from its end", () => {
		expect(steps(["> due", "> due t", "> due to", "> due tod", "> due todd"])).toBe(1);
		expect(steps(["> today", "> toda", "> tod", "> to"])).toBe(1);
		// Typed, then deleted: two. After a while, elsewhere in the box, or not typed at all: each its own.
		expect(steps(["a", "ab", "abc", "ab", "a"])).toBe(2);
		expect(steps(["a", "ab", "abc"], 500)).toBe(2);
		expect(steps(["one two", "one two!", "one! two!"])).toBe(2);
		expect(steps(["a", "ab", "abc"], 100, "other")).toBe(2);
	});
	test("in the text itself the letters follow one another by their places", () => {
		const first = undoStep(null, { from: 5, removed: "", inserted: "a", kind: "type" }, 0);
		expect(first).toEqual({ joins: false, step: { kind: "type", at: 6, time: 0 } });
		expect(undoStep(first.step, { from: 6, removed: "", inserted: "b", kind: "type" }, 100).joins).toBe(true);
		expect(undoStep(first.step, { from: 9, removed: "", inserted: "b", kind: "type" }, 100).joins).toBe(false);
		expect(undoStep({ kind: "del", at: 6, time: 0 }, { from: 5, removed: "b", inserted: "", kind: "del" }, 100).joins).toBe(true);
	});
});

describe("Links and smart URL paste", () => {
	test("insertLinkEdit handles selected text, selected URL, and empty cursor", () => {
		expect(apply("see spec", insertLinkEdit("see spec", 4, 8))).toEqual({ text: "see [spec]()", sel: [11, 11] });
		expect(apply("https://example.com", insertLinkEdit("https://example.com", 0, 19))).toEqual({
			text: "[](https://example.com)",
			sel: [1, 1],
		});
		expect(apply("go ", insertLinkEdit("go ", 3, 3))).toEqual({ text: "go []()", sel: [4, 4] });
	});

	test("pasteUrlOverSelection wraps selected prose with pasted URL", () => {
		expect(pasteUrlOverSelection("the spec", "https://example.com/spec")).toBe("[the spec](https://example.com/spec)");
		expect(pasteUrlOverSelection("", "https://example.com")).toBeNull();
		expect(pasteUrlOverSelection("the spec", "not a url")).toBeNull();
		expect(pasteUrlOverSelection("https://old.test", "https://new.test")).toBeNull();
	});
});

describe("Smart list indent and Backspace", () => {
	test("indents and outdents list lines from anywhere on the line", () => {
		expect(smartListIndent("- item", "indent")).toEqual({ text: "  - item", delta: 2 });
		expect(smartListIndent("  - item", "outdent")).toEqual({ text: "- item", delta: -2 });
		expect(smartListIndent("- item", "outdent")).toEqual({ text: "- item", delta: 0 });
		expect(smartListIndent("plain prose", "indent")).toBeNull();
	});

	test("smart Backspace strips task, bullet, heading, and quote prefixes cleanly", () => {
		expect(smartListBackspace("- [ ] task", 6)).toEqual({ from: 2, to: 6 });
		expect(smartListBackspace("- item", 2)).toEqual({ from: 0, to: 2 });
		expect(smartListBackspace("  - item", 4)).toEqual({ from: 2, to: 4 });
		expect(smartListBackspace("## Heading", 3)).toEqual({ from: 0, to: 3 });
		expect(smartListBackspace("> Quote", 2)).toEqual({ from: 0, to: 2 });
		expect(smartListBackspace("- item", 5)).toBeNull();
	});
});

describe("Headings & Callouts", () => {
	test("extracts headings outside frontmatter and fenced code blocks with unique anchors", () => {
		const doc = ["---", "title: Demo", "---", "# Top", "", "```md", "# Not a heading", "```", "", "## Details", "## Details"].join("\n");
		expect(documentHeadings(doc)).toEqual([
			{ level: 1, text: "Top", anchor: "top", line: 4 },
			{ level: 2, text: "Details", anchor: "details", line: 10 },
			{ level: 2, text: "Details", anchor: "details-1", line: 11 },
		]);
		expect(findHeadingLine(doc, "details-1")).toBe(11);
		expect(findHeadingLine(doc, "Top")).toBe(4);
	});

	test("parses Obsidian/GitHub callout headers including no-space >[!important], custom titles, and fold flags", () => {
		expect(parseCalloutHeader("> [!NOTE]")).toMatchObject({ title: "Note", fold: null, spec: { tone: "info" } });
		expect(parseCalloutHeader(">[!important]")).toMatchObject({ title: "Important", fold: null, spec: { tone: "accent" } });
		expect(parseCalloutHeader(">[!important] Action required")).toMatchObject({ title: "Action required", fold: null, spec: { tone: "accent" } });
		expect(parseCalloutHeader("> [!WARNING]- Watch out")).toMatchObject({ title: "Watch out", fold: "-", spec: { tone: "warning" } });
		expect(parseCalloutHeader("> [!TIP]+ Quick hint")).toMatchObject({ title: "Quick hint", fold: "+", spec: { tone: "ok" } });
		expect(parseCalloutHeader("> plain blockquote")).toBeNull();
	});

	test("builds callout blocks and continues/exits callouts cleanly on Enter", () => {
		expect(buildCalloutBlock("important", "Key deadline")).toEqual({
			insert: "> [!important] Key deadline\n> ",
			cursorOffset: "> [!important] Key deadline\n> ".length,
		});
		expect(buildCalloutBlock("warning", "", "Line one\nLine two").insert).toBe("> [!warning]\n> Line one\n> Line two");
		expect(blockquoteEnter(">[!important] Title", 19)).toEqual({ start: "> " });
		expect(blockquoteEnter("> body line", 11)).toEqual({ start: "> " });
		expect(blockquoteEnter("> ", 2)).toEqual({ keep: 0 });
		expect(blockquoteEnter("plain line", 5)).toBeNull();

		// Interactive callout serialization (type, custom/default title, fold flag, multiline body).
		expect(serializeCalloutBlock("important", "Important", null, "First line\n\n- [ ] Check")).toBe(
			"> [!important]\n> First line\n>\n> - [ ] Check",
		);
		expect(serializeCalloutBlock("warning", "Pre-flight check", "+", "Confirm backups.")).toBe(
			"> [!warning]+ Pre-flight check\n> Confirm backups.",
		);
		expect(serializeCalloutBlock("tip", "Tip", "-", "")).toBe("> [!tip]-");
		expect(serializeCalloutBlock("tip", "Tip", null, "", true)).toBe("> [!tip]\n> ");
		// Trims trailing blank lines on blur/close while keeping internal paragraph breaks intact.
		expect(serializeCalloutBlock("note", "Note", null, "Para 1\n\nPara 2\n\n")).toBe("> [!note]\n> Para 1\n>\n> Para 2");
		expect(serializeCalloutBlock("note", "Note", null, "Para 1\n", true)).toBe("> [!note]\n> Para 1\n>");
	});

	test("parses and resizes Markdown and Obsidian image expressions", () => {
		expect(parseImageExpression("![Flow diagram|420](assets/flow.png)")).toEqual({
			src: "assets/flow.png",
			alt: "Flow diagram",
			width: 420,
			height: undefined,
			kind: "md",
		});
		expect(parseImageExpression("![[shot.png|Sample grid|320x200]]")).toEqual({
			src: "shot.png",
			alt: "Sample grid",
			width: 320,
			height: 200,
			kind: "wiki",
		});
		expect(parseImageExpression("![[diagram.png|500]]")).toEqual({
			src: "diagram.png",
			alt: "",
			width: 500,
			height: undefined,
			kind: "wiki",
		});
		expect(withImageWidth("![Flow diagram](assets/flow.png)", 320)).toBe("![Flow diagram|320](assets/flow.png)");
		expect(withImageWidth("![Flow diagram|320](assets/flow.png)", null)).toBe("![Flow diagram](assets/flow.png)");
		expect(withImageWidth("![[shot.png|Caption|520]]", 320)).toBe("![[shot.png|Caption|320]]");
		expect(withImageWidth("![[shot.png|Caption|520]]", null)).toBe("![[shot.png|Caption]]");
	});
});
