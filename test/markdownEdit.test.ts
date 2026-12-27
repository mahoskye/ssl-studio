import { describe, expect, test } from "bun:test";
import { linesWithoutTasks, reader } from "../src/shared/markdownBlocks";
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
	indentLines,
	smartListIndent,
	toggleCheckboxLine,
	calloutPlaces,
	toggleCheckboxLines,
	lineChange,
	toggleInlineWrap,
	type UndoChange,
	type UndoStep,
	writeUndoStep,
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

describe("bold and its like over more than one run of words", () => {
	const twice = (text: string, from = 0, to = text.length, marker = "**") => {
		const once = apply(text, toggleInlineWrap(text, from, to, marker));
		return [once.text, apply(once.text, toggleInlineWrap(once.text, ...once.sel, marker)).text, once.text.slice(...once.sel)];
	};
	test("a word that is chosen in a table, a list or a quote gets marks where it stands, and nothing else is written", () => {
		const doc = "one two\n\n| Lot | Day | X |\n| --- | --- | --- |\n| ab | cd | ef |\n\n- first item\n\n> [!note] Title\n> said here\n\n[^1]: a note";
		for (const word of ["two", "Lot", "Day", "X", "ab", "cd", "ef", "first", "item", "said", "here", "note", "b", "c"]) {
			const at = word === "note" ? doc.lastIndexOf(word) : doc.search(new RegExp(word.length > 1 || word === "X" ? `\\b${word}\\b` : word === "b" ? "b \\|" : "cd"));
			for (const marker of ["**", "`"]) {
				const { changeFrom, changeTo, insert, selFrom, selTo } = toggleInlineWrap(doc, at, at + word.length, marker);
				const now = doc.slice(0, changeFrom) + insert + doc.slice(changeTo);
				expect(now).toBe(`${doc.slice(0, at)}${marker}${word}${marker}${doc.slice(at + word.length)}`);
				expect(now.slice(selFrom, selTo)).toBe(word);
			}
		}
	});

	test("each paragraph, item, heading and cell that is chosen gets marks of its own, and loses them again", () => {
		const doc = [
			"---", "title: x", "---", "one", "two", "", "- item", "- [ ] task", "", "> [!note] When", "> text", "", "## Head", "---", "",
			"| A | B |", "| --- | --- |", "| x |  |", "", "```sql", "select 1", "```", "[^1]: a note", "",
		].join("\n");
		const bold = [
			"---", "title: x", "---", "**one", "two**", "", "- **item**", "- [ ] **task**", "", "> [!note] When", "> **text**", "", "## **Head**", "---", "",
			"| **A** | **B** |", "| --- | --- |", "| **x** |  |", "", "```sql", "select 1", "```", "[^1]: **a note**", "",
		].join("\n");
		// All of it stays chosen: a drawn table in it is chosen whole, or not at all.
		expect(twice(doc)).toEqual([bold, doc, bold]);
		// From the middle of one paragraph to the middle of the next, and one that has them already.
		expect(twice("one two\n\nthree four", 4, 14)).toEqual(["one **two**\n\n**three** four", "one two\n\nthree four", "**two**\n\n**three**"]);
		expect(twice("**a**\n\nb")[0]).toBe("**a**\n\n**b**");
		expect(twice("*a*\n\n*b*", 0, 8, "*")[0]).toBe("a\n\nb");
		// One line with its sign, or with its end: the words are what is chosen.
		for (const line of ["- item", "word\n", "## item"]) expect(twice(line)).toEqual([line.replace(/item|word/, "**$&**"), line, line.trim().replace(/^\W+/, "")]);
		expect(twice("```\nx y\n```", 4, 7)[0]).toBe("```\n**x y**\n```");
	});

	const on = (text: string, words: string, marker = "**") => twice(text, text.indexOf(words), text.indexOf(words) + words.length, marker).slice(0, 2);
	test("words of which some have the marks get one pair around all of them, and words within a pair lose it, as in a word processor", () => {
		expect(on("foo **bar** baz", "foo **bar** baz")).toEqual(["**foo bar baz**", "foo bar baz"]);
		expect(on("**foo bar baz**", "bar")).toEqual(["**foo** bar **baz**", "**foo bar baz**"]);
		expect(on("foo **bar** baz", "bar** baz")).toEqual(["foo **bar baz**", "foo bar baz"]);
		expect(on("- one **two**\n- three", "one **two**\n- three")).toEqual(["- **one two**\n- **three**", "- one two\n- three"]);
		// Bold and italic are apart, and what is code or escaped is no mark.
		expect([on("a ***b*** c", "a ***b*** c")[0], on("a ***b*** c", "a ***b*** c", "*")[0]]).toEqual(["**a *b* c**", "*a **b** c*"]);
		expect([on("a `**x**` b", "a `**x**` b")[0], on("a \\*\\*x b", "a \\*\\*x b")[0], on("a `x` b", "a `x` b", "`")[0]]).toEqual(["**a `**x**` b**", "**a \\*\\*x b**", "`a x b`"]);
		// The cells of a row are apart, also where a star stands in each.
		expect([on("| 2*x | 3*y |", "x", "*")[0], on("| **a** | b |", "b")[0], on("> | a \\| **b** | c |", "a \\| **b**")[0]]).toEqual(["| 2**x* | 3*y |", "| **a** | **b** |", "> | **a \\| b** | c |"]);
		// With the cursor in a word.
		const at = "**foo bar**".indexOf("ar");
		expect(apply("**foo bar**", toggleInlineWrap("**foo bar**", at, at, "**"))).toEqual({ text: "**foo** bar", sel: [9, 9] });
		// Every choice in every small text: the letters that are bold are those that were, but for the chosen ones.
		const bold = (text: string) => {
			let [now, out] = [false, ""];
			for (let i = 0; i < text.length; i++) {
				if (text.startsWith("**", i)) (now = !now), i++;
				else out += now ? text[i]!.toUpperCase() : text[i];
			}
			return now ? null : out;
		};
		const parts = ["ab", "c", " ", "**de**", "**f g**"];
		let tried = 0;
		for (const text of new Set(parts.flatMap((a) => parts.flatMap((b) => parts.flatMap((c) => parts.map((d) => a + b + c + d)))))) {
			if (text.includes("****")) continue;
			const was = bold(text)!;
			const places = [...text, ""].flatMap((_, i) => (text[i] === "*" && text[i - 1] === "*" ? [] : [i]));
			for (const from of places)
				for (const to of places) {
					if (to <= from || !/\w/.test(text.slice(from, to))) continue;
					const [a, b] = [from, to].map((at) => text.slice(0, at).replaceAll("**", "").length) as [number, number];
					const chosen = was.slice(a, b);
					const all = !/[a-z]/.test(chosen);
					const should = (bold: boolean) => was.slice(0, a) + (bold ? chosen.toUpperCase() : chosen.toLowerCase()) + was.slice(b);
					const [once, again] = twice(text, from, to) as [string, string, string];
					if (bold(once) !== should(!all) || bold(again) !== should(all)) expect([text, from, to, once, again]).toEqual([]);
					tried++;
				}
		}
		expect(tried).toBeGreaterThan(5000);
	});

	test("other marks beside, around and within the words stay marks, and the second time everything is as it was", () => {
		// Three stars in a row are two marks: which ones, the parser says. Told by their number, each press added more.
		const italic = "Do *this **never** again* today.";
		expect(on(italic, "again")).toEqual(["Do *this **never again*** today.", italic]);
		expect(on("*aa **bb** cc* dd", "aa")).toEqual(["***aa bb** cc* dd", "*aa **bb** cc* dd"]);
		expect(on("***aa** bb* dd", "bb")).toEqual(["***aa bb*** dd", "***aa** bb* dd"]);
		// What is left of a pair stands around words: alone with a colon the stars showed, and beside other marks too.
		expect([on("**Note:** keep it.", "Note")[0], on("**Status: open** text", "Status")[0], on("**aa (bb) cc**", "bb")[0]]).toEqual(["Note: keep it.", "Status: **open** text", "**aa** (bb) **cc**"]);
		expect([on("**aa *bb* cc**", "bb")[0], on("**aa ~~bb cc~~**", "bb")[0]]).toEqual(["**aa** *bb* **cc**", "**aa** ~~bb **cc**~~"]);
		// The address of a link is no words, and a pair does not begin within one and end outside.
		expect([on("**[aa bb](u) cc**", "aa")[0], on("**aa [bb](u)**: cc", "aa")[0]]).toEqual(["[aa **bb**](u) **cc**", "aa **[bb](u)**: cc"]);
		expect([on("**[aa](u)bb**", "bb")[0], on("**bb[aa](u)**", "bb")[0]]).toEqual(["[aa](u)bb", "bb[aa](u)"]);
		// Bold words that go on in the next line.
		expect(on("one **two\nthree** four", "three")).toEqual(["one **two**\nthree four", "one **two**\n**three** four"]);
		// Asked for an earlier place after a later one.
		const doc = "**a *b* c**\n\nd **e** f";
		const off = (words: string) => apply(doc, toggleInlineWrap(doc, doc.indexOf(words), doc.indexOf(words) + 1, "**")).text;
		expect([off("e"), off("c")]).toEqual(["**a *b* c**\n\nd e f", "**a *b*** c\n\nd **e** f"]);
	});

	test("an empty pair of marks goes with the next press, as do marks in code, where they are letters", () => {
		for (const [text, marker] of [["a  b", "**"], ["a  b", "*"], ["a  b", "~~"], ["a  b", "`"], ["a  b", "=="], ["a ****", "*"], ["", "**"]] as const) {
			const at = text === "" ? 0 : text === "a ****" ? 4 : 2;
			const [once, again, chosen] = twice(text, at, at, marker);
			expect([once, again, chosen]).toEqual([text.slice(0, at) + marker + marker + text.slice(at), text, ""]);
		}
		// Of three stars the other two stay.
		expect([apply("*** ***", toggleInlineWrap("*** ***", 3, 4, "**")).text, twice("a ******", 5, 5, "*")[0]]).toEqual(["* *", "a ****"]);
		for (const marker of ["**", "*", "~~", "`", "=="]) {
			expect(on("```\nx y z\n```", "y", marker)).toEqual([`\`\`\`\nx ${marker}y${marker} z\n\`\`\``, "```\nx y z\n```"]);
			if (marker !== "`") expect(on("a `x y z` b", "y", marker)).toEqual([`a \`x ${marker}y${marker} z\` b`, "a `x y z` b"]);
			expect(twice("```\nx yy z\n```", 7, 7, marker).slice(0, 2)).toEqual([`\`\`\`\nx ${marker}yy${marker} z\n\`\`\``, "```\nx yy z\n```"]);
		}
	});

	test("the letters that are bold, italic or struck through are for the parser those that were, but for the chosen word", () => {
		const MARKED: Record<string, [string, string]> = { Emphasis: ["*", "EmphasisMark"], StrongEmphasis: ["**", "EmphasisMark"], Strikethrough: ["~~", "StrikethroughMark"] };
		/** Each letter that is shown, with the marks that it has. */
		const shown = (text: string) => {
			const [has, hidden] = [Array.from(text, () => [] as string[]), new Set<number>()];
			reader.parse(text).iterate({
				enter: ({ name, from, to, node }) => {
					if (name === "LinkMark" || name === "URL") for (let i = from; i < to; i++) hidden.add(i);
					const [marker, marks] = MARKED[name] ?? [];
					if (!marker) return;
					for (let i = from; i < to; i++) has[i]!.push(marker);
					for (const mark of node.getChildren(marks!)) for (let i = mark.from; i < mark.to; i++) hidden.add(i);
				},
			});
			return [...text].flatMap((letter, at) => (hidden.has(at) ? [] : [{ letter, at, has: new Set(has[at]) }]));
		};
		let seed = 7;
		const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
		const make = (depth: number): string =>
			Array.from({ length: 1 + random(3) }, () => {
				const mark = ["", "", "", "", "*", "**", "~~", "**"][random(depth ? 8 : 4)]!;
				return mark ? mark + make(depth - 1) + mark : ["ab", "cd", "e:", "(f)", "gh,", "[ij kl](9)", "[(m) n.](9)"][random(7)]!;
			}).join(" ");
		let tried = 0;
		for (let i = 0; i < 12_000; i++) {
			const text = make(2);
			const was = shown(text);
			// Marks that are none for the parser, as four stars are, are left as they are written.
			if (was.some(({ letter }) => /[*~]/.test(letter)) || text.includes("****")) continue;
			const words = [...text.matchAll(/[a-z]+/g)];
			const { 0: word, index: from } = words[random(words.length)]!;
			const marker = ["*", "**", "~~"][random(3)]!;
			const [once, again] = twice(text, from, from + word.length, marker) as [string, string, string];
			const had = was.find(({ at }) => at === from)!.has.has(marker);
			for (const [now, wanted] of [[once, !had], [again, had]] as const) {
				const is = shown(now);
				const right = is.length === was.length && is.every(({ letter, has }, i) => {
					const old = was[i]!;
					const chosen = old.at >= from && old.at < from + word.length;
					return letter === old.letter && (!/[a-z]/.test(letter) || Object.values(MARKED).every(([each]) => has.has(each) === (chosen && each === marker ? wanted : old.has.has(each))));
				});
				if (!right) expect([text, word, marker, once, again]).toEqual([]);
			}
			tried++;
		}
		expect(tried).toBeGreaterThan(8000);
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
	test("code, quotes and callouts stay in an item of an item, and in one that is indented by four", () => {
		expect(made("- one\n  - two\n\n    ```sql\n    select 1 from dual\n    ```\n    - ```js\n      1\n      ```\nlast")).toEqual(["- [ ] one", "  - [ ] two", "last"].map((line) => (line === "last" ? "- [ ] last" : line)));
		expect(made("1.  one\n\n    > [!note] Title\n    > words\n    >\n    > ```sql\n    > select 1\n    > ```\n\n    | a | b |\n    | - | - |\n    | 1 | 2 |")).toEqual(["1.  [ ] one", "    > - [ ] words"]);
		expect(made("- > [!note] Title\n  > words")).toEqual(["  > - [ ] words"]);
	});
	test("a comment that code names opens none, one that nobody ends is words, and many lines with a bar take no time", () => {
		expect(made("> ```html\n> <!-- x\n> ```\n\nTell the lab\n\n<!-- real -->\n\nCall them")).toEqual(["- [ ] Tell the lab", "- [ ] Call them"]);
		expect(made("one\n\n<!-- begun\n\ntwo\n")).toEqual(["- [ ] one", "- [ ] <!-- begun", "- [ ] two"]);
		const began = performance.now();
		expect(made(Array.from({ length: 8000 }, (_, i) => `${i} this | that`).join("\n"))).toHaveLength(8000);
		expect(performance.now() - began).toBeLessThan(2000);
	});
	test("code that begins on an item's own line ends where it ends, in a quote as well", () => {
		expect(made("1. ```ssl\n   x := 1;\n   ```\n2. Run it\n\n- Tell the lab\n\nCall them")).toEqual(["2. [ ] Run it", "- [ ] Tell the lab", "- [ ] Call them"]);
		expect(made("> 1. ```ssl\n>    x := 1;\n>    ```\n> 2. Run it\n\nCall them")).toEqual(["> 2. [ ] Run it", "- [ ] Call them"]);
		expect(made("> > [!tip] Within\n> > words\n> > | a | b |\n> > | - | - |\n> after | that")).toEqual(["> > - [ ] words", "> - [ ] after | that"]);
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

test("what of a text is another is never half an emoji", () => {
	const [smile, grin, pin] = ["\u{1F600}", "\u{1F601}", "\u{1D600}"];
	for (const [before, after] of [[`a ${smile} b`, `a ${grin} b`], [`${smile}`, `${pin}`], [`${smile}${smile}`, `${smile}`], [smile, ""], ["", grin], ["one", "one"]] as const) {
		const { from, to, insert } = lineChange(before, after);
		expect(before.slice(0, from) + insert + before.slice(to)).toBe(after);
		expect([before.slice(0, from), before.slice(from, to), insert].every((part) => part.isWellFormed())).toBe(true);
	}
});

describe("one step of undo", () => {
	/** The steps a row of changes makes, told by a model that keeps them as the code editor's does: changes up to a close are one. */
	const steps = (changes: (UndoChange & { after?: number })[]) => {
		let [closed, made, now]: [boolean, number, number] = [true, 0, 0];
		let last: UndoStep | null = null;
		const model = { pushStackElement: () => void (closed = true), pushEditOperations: () => (closed && made++, (closed = false)) };
		for (const change of changes) last = writeUndoStep(model, last, change, [], (now += change.after ?? 100));
		return made;
	};
	const type = (from: number, more: Partial<UndoChange & { after: number }> = {}) => ({ kind: "type" as const, from, to: from, at: from + 1, ...more });
	const del = (to: number, more = {}) => ({ kind: "del" as const, from: to - 1, to, at: to - 1, ...more });
	test("letters typed one after another are one, and so are those deleted one before another", () => {
		expect(steps([type(5), type(6), type(7)])).toBe(1);
		expect(steps([del(9), del(8), del(7)])).toBe(1);
		expect(steps([type(5), type(6), del(7), del(6)])).toBe(2);
		// What is typed over words that are chosen is one with what follows.
		expect(steps([type(5), type(6, { from: 2, at: 3 }), type(3), type(4)])).toBe(2);
		// A word that is composed replaces what of it stood there.
		expect(steps([type(5, { composing: true }), type(6, { from: 5, at: 6, composing: true }), type(6, { from: 5, at: 7, composing: true })])).toBe(1);
	});
	test("after a while, elsewhere, in another box, or not typed, each is one of its own", () => {
		expect(steps([type(5), type(6, { after: 450 })])).toBe(2);
		expect(steps([type(5), type(9)])).toBe(2);
		const [one, other] = [{}, {}];
		expect(steps([type(5, { box: one }), type(6, { box: one }), type(7, { box: other }), type(8), type(9)])).toBe(3);
		expect(steps([type(5), { ...type(6), kind: "other" }, type(7)])).toBe(3);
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
	test("in the text of a callout Tab moves the items among the lines that are chosen, or else the lines, and the caret goes along", () => {
		/** `[` and `]` stand for what is chosen, `|` for a caret. */
		const moved = (marked: string, direction: "indent" | "outdent") => {
			const [from, to] = [marked.search(/[[|]/), marked.includes("]") ? marked.indexOf("]") - 1 : marked.indexOf("|")];
			const now = indentLines(marked.replace(/[[\]|]/g, ""), from, to, direction);
			if (!now) return null;
			return now.from === now.to ? `${now.text.slice(0, now.from)}|${now.text.slice(now.from)}` : `${now.text.slice(0, now.from)}[${now.text.slice(now.from, now.to)}]${now.text.slice(now.to)}`;
		};
		for (const [before, after] of [
			["- one\n- tw|o", "- one\n  - tw|o"],
			["words\n[- one\n- two]\n- three", "words\n  [- one\n  - two]\n- three"],
			// The lines between them stay, and a line of which only the beginning is chosen is not one of them.
			["[words\n- one\n]- two", "[words\n  - one\n]- two"],
			["wor|ds\nmore", "  wor|ds\nmore"],
			["|", "  |"],
			["[one\n\ntwo]", "  [one\n\n  two]"],
		] as const) {
			expect(moved(before, "indent")).toBe(after);
			expect(moved(after, "outdent")).toBe(before);
		}
		expect([moved("- on|e", "outdent"), moved("one|", "outdent"), moved("```\n- co|de\n```", "indent")]).toEqual([null, null, null]);
		expect(moved("\tone|", "outdent")).toBe("one|");
		expect(moved(" |- one", "outdent")).toBe("|- one");
	});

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
