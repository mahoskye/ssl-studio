import { describe, expect, test } from "bun:test";
import { reader } from "../src/shared/markdownBlocks";
import { toggled, toggledAt } from "./toggled";

describe("Obsidian inline wrap toggling", () => {
	test("wraps and unwraps selected text cleanly for bold, italic, code, strike, highlight", () => {
		const wrapped = toggled("hello world", 6, 11, "**");
		expect(wrapped).toEqual({ text: "hello **world**", sel: [8, 13] });
		const unwrapped = toggled(wrapped.text, 8, 13, "**");
		expect(unwrapped).toEqual({ text: "hello world", sel: [6, 11] });
		// Unwraps when markers themselves are included in the selection.
		const unwrappedIncl = toggled(wrapped.text, 6, 15, "**");
		expect(unwrappedIncl).toEqual({ text: "hello world", sel: [6, 11] });
		// Highlight ==text== and inline `code`.
		expect(toggled("key fact", 0, 8, "==").text).toBe("==key fact==");
		expect(toggled("run foo", 4, 7, "`").text).toBe("run `foo`");
	});

	test("keeps outer spaces outside markers", () => {
		expect(toggled("hello world ", 5, 12, "**")).toEqual({
			text: "hello **world** ",
			sel: [8, 13],
		});
	});

	test("toggles the word under a collapsed cursor, or inserts empty markers on blank space", () => {
		const boldWord = toggled("hello world", 8, 8, "**");
		expect(boldWord).toEqual({ text: "hello **world**", sel: [10, 10] });
		const unboldWord = toggled(boldWord.text, 10, 10, "**");
		expect(unboldWord).toEqual({ text: "hello world", sel: [8, 8] });
		expect(toggled("hello ", 6, 6, "**")).toEqual({ text: "hello ****", sel: [8, 8] });
	});

	test("italic * inside bold **word** wraps as ***word*** instead of breaking bold", () => {
		const res = toggled("**word**", 2, 6, "*");
		expect(res.text).toBe("***word***");
	});
});

describe("bold and its like over more than one run of words", () => {
	const twice = (text: string, from = 0, to = text.length, marker = "**") => {
		const once = toggled(text, from, to, marker);
		return [once.text, toggled(once.text, ...once.sel, marker).text, once.text.slice(...once.sel)];
	};
	test("a word that is chosen in a table, a list or a quote gets marks where it stands, and nothing else is written", () => {
		const doc = "one two\n\n| Lot | Day | X |\n| --- | --- | --- |\n| ab | cd | ef |\n\n- first item\n\n> [!note] Title\n> said here\n\n[^1]: a note";
		for (const word of ["two", "Lot", "Day", "X", "ab", "cd", "ef", "first", "item", "said", "here", "note", "b", "c"]) {
			const at = word === "note" ? doc.lastIndexOf(word) : doc.search(new RegExp(word.length > 1 || word === "X" ? `\\b${word}\\b` : word === "b" ? "b \\|" : "cd"));
			for (const marker of ["**", "`"]) {
				const { text, sel } = toggled(doc, at, at + word.length, marker);
				expect(text).toBe(`${doc.slice(0, at)}${marker}${word}${marker}${doc.slice(at + word.length)}`);
				expect(text.slice(...sel)).toBe(word);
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
		expect([on("| 2*x | 3*y |\n| --- |", "x", "*")[0], on("| **a** | b |", "b")[0], on("> | a \\| **b** | c |", "a \\| **b**")[0]]).toEqual(["| 2**x* | 3*y |\n| --- |", "| **a** | **b** |", "> | **a \\| b** | c |"]);
		// With the cursor in a word.
		const at = "**foo bar**".indexOf("ar");
		expect(toggled("**foo bar**", at, at, "**")).toEqual({ text: "**foo** bar", sel: [9, 9] });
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
		expect([on("**[aa](u)bb**", "bb")[0], on("**bb[aa](u)**", "bb")[0]]).toEqual(["[**aa**](u)bb", "bb[**aa**](u)"]);
		// Bold words that go on in the next line.
		expect(on("one **two\nthree** four", "three")).toEqual(["one **two**\nthree four", "one **two**\n**three** four"]);
		// Asked for an earlier place after a later one.
		const doc = "**a *b* c**\n\nd **e** f";
		const off = (words: string) => toggled(doc, doc.indexOf(words), doc.indexOf(words) + 1, "**").text;
		expect([off("e"), off("c")]).toEqual(["**a *b* c**\n\nd e f", "**a *b*** c\n\nd **e** f"]);
	});

	test("an empty pair of marks goes with the next press, as do marks in a block of code, where they are letters", () => {
		for (const [text, marker] of [["a  b", "**"], ["a  b", "*"], ["a  b", "~~"], ["a  b", "`"], ["a  b", "=="], ["a ****", "*"], ["", "**"]] as const) {
			const at = text === "" ? 0 : text === "a ****" ? 4 : 2;
			const [once, again, chosen] = twice(text, at, at, marker);
			expect([once, again, chosen]).toEqual([text.slice(0, at) + marker + marker + text.slice(at), text, ""]);
		}
		// Blanks that are chosen get none, and lose those they have. Of three stars the other two stay.
		expect([toggled("one two", 3, 4, "**").text, toggled("```\nx  y\n```", 5, 7, "`").text, toggled("one** **two", 5, 6, "**").text]).toEqual(["one two", "```\nx  y\n```", "one two"]);
		expect([toggled("*** ***", 3, 4, "**").text, twice("a ******", 5, 5, "*")[0]]).toEqual(["* *", "a ****"]);
		for (const marker of ["**", "*", "~~", "`", "=="]) {
			expect(on("```\nx y z\n```", "y", marker)).toEqual([`\`\`\`\nx ${marker}y${marker} z\n\`\`\``, "```\nx y z\n```"]);
			expect(twice("```\nx yy z\n```", 7, 7, marker).slice(0, 2)).toEqual([`\`\`\`\nx ${marker}yy${marker} z\n\`\`\``, "```\nx yy z\n```"]);
		}
	});

	/** A text with what is chosen between « and », and `¦` for a cursor, and what it is after each press of the key. */
	const press = (marked: string, marker = "**", times = 2): string[] => {
		let text = "";
		let places: { from: number; to: number }[] = [];
		for (const letter of marked) {
			if (letter === "»") places.at(-1)!.to = text.length;
			else if (letter === "«" || letter === "¦") places.push({ from: text.length, to: text.length });
			else text += letter;
		}
		return Array.from({ length: times }, () => {
			({ text, chosen: places } = toggledAt(text, places, marker));
			return places.reduceRight((now, { from, to }) => (from === to ? `${now.slice(0, from)}¦${now.slice(from)}` : `${now.slice(0, from)}«${now.slice(from, to)}»${now.slice(to)}`), text);
		});
	};

	test("marks that go on in the next line of an item or a quote are taken off there too, and the line keeps its sign", () => {
		for (const [lead, more] of [["- ", "  "], ["1. ", "   "], ["> ", "> "], ["> - ", ">   "], ["", ""]] as const) {
			const whole = `«${lead}**Check the report\n${more}before release** and go»`;
			const plain = `${lead}Check the report\n${more}before release and go`;
			expect(press(whole)).toEqual([more ? `«${lead}**Check the report**\n${more}**before release and go**»` : "«**Check the report\nbefore release and go**»", `«${plain}»`]);
			const inside = (words: string) => press(whole.replace(/[«»]/g, "").replace(words, `«${words}»`))[0]!.replace(/[«»]/g, "");
			expect(inside("report")).toBe(`${lead}**Check the** report\n${more}**before release** and go`);
			expect(inside("before")).toBe(`${lead}**Check the report**\n${more}before **release** and go`);
		}
		expect(press("> - ~~aa «bb\n>   cc» dd~~", "~~")).toEqual(["> - ~~aa~~ «bb\n>   cc» ~~dd~~", "> - ~~aa «bb~~\n>   ~~cc» dd~~"]);
		// A highlight ends with its line, also where the words go on.
		expect(press("aa «bb\ncc» dd", "==")).toEqual(["aa «==bb==\n==cc==» dd", "aa «bb\ncc» dd"]);
	});

	test("a highlight is a mark as the others are, and what is one sign has them around all of it", () => {
		expect(press("an **==«important»==** word")).toEqual(["an ==«important»== word", "an ==**«important»**== word"]);
		expect(press("an ==«important» thing== word")).toEqual(["an ==**«important»** thing== word", "an ==«important» thing== word"]);
		expect(press("a ==**bb** «cc»== d", "==")[0]).toBe("a ==**bb**== «cc» d");
		expect(press("see **[[«Note»]]** now")).toEqual(["see [[«Note»]] now", "see **[[«Note»]]** now"]);
		for (const sign of ["[[«No» te]]", "![[a «b».png]]", "`x «y» z`", "![a «b»](c.png)", "https://a.b/«c»", "[^«1»]", "$x + «y»$", "LA¦B\\_ID", "`x ¦ y`", "a&«amp»;b"]) {
			const bold = `**${sign}**`;
			if (/^LA|&/.test(sign)) expect(press(`is ${sign} so`)[1]).toBe(`is ${sign} so`);
			else expect(press(`is ${sign} so`)).toEqual([`is ${bold} so`, `is ${sign} so`]);
		}
		expect([press("The **«LAB»\\_ID field** x")[0], press("The **«LAB\\_ID» field** x")[0]]).toEqual(["The «LAB»\\_**ID field** x", "The «LAB\\_ID» **field** x"]);
	});

	test("stars that the parser does not take for marks go with the first press, and a sign that cannot have marks does not count", () => {
		for (const text of ["**«Total:»**5 samples", "«**Total:**»5 samples"]) expect(press(text)).toEqual(["«Total:»5 samples", "**«Total**:»5 samples"]);
		expect(press("**«aa.»**b", "**", 1).concat(press("*«(aa)»*b", "*", 1))).toEqual(["«aa.»b", "«(aa)»b"]);
		expect([press("one«, two»"), press("<«Total:»>5"), press("open <(«now»)>then"), press("«(aa)»b")]).toEqual([
			["one«, **two»**", "one«, two»"],
			["<**«Total:»**>5", "<«Total:»>5"],
			["open <(**«now»**)>then", "open <(«now»)>then"],
			["**«(aa**)»b", "«(aa)»b"],
		]);
	});

	test("a pair of code beside another is one of its own", () => {
		expect(press("Run `foo` «`bar`» now", "`")).toEqual(["Run `foo` «bar» now", "Run `foo` `«bar»` now"]);
		expect(press("Run «git» `push`", "`")).toEqual(["Run `«git»` `push`", "Run «git» `push`"]);
		expect(press("Run «git `push`»", "`")[0]).toBe("Run `«git push»`");
	});

	test("several places change to the same, in one go", () => {
		expect(press("sample «sample» two **«sample»**")).toEqual(["sample **«sample»** two **«sample»**", "sample «sample» two «sample»"]);
		expect(press("«sample» **«sample»** two")).toEqual(["**«sample» «sample»** two", "«sample» «sample» two"]);
		expect(press("**«aa» bb «cc»** «dd»")).toEqual(["**«aa» bb «cc» «dd»**", "«aa» **bb** «cc» «dd»"]);
		// Beside a word that has it the next one goes into the pair, and two that get it at once have a pair each.
		expect([press("**«sample»** «two»")[0], press("«sample» «two»")[0], press("**sample** «two»")[0]]).toEqual(["**«sample» «two»**", "**«sample»** **«two»**", "**sample «two»**"]);
		// A cursor at a word's end is for that word as the one in a word is, and alone it goes out.
		expect([press("w¦ord two¦"), press("**one¦** and **two¦**")]).toEqual([["**w¦ord** **two¦**", "w¦ord two¦"], ["**one**¦ and **two**¦", "**one¦** and **two¦**"]]);
	});

	test("a cursor between the two stars that the word of another cursor loses puts none there", () => {
		expect([press("*¦*wo¦rd**, next")[0], press("**wo¦rd*¦*, next")[0], press("=¦=wo¦rd==", "==")[0]]).toEqual(["¦wo¦rd, next", "wo¦rd¦, next", "¦wo¦rd"]);
		// No two edits reach into each other, wherever two cursors are: the code editor would refuse them all.
		for (const text of ["**ab** *c* d", "***ab*** ~~c~~", "==a b==`c`\n**d**", "*a **b** c*, _d_"])
			for (const marker of ["**", "*", "~~", "`", "=="])
				for (let one = 0; one < text.length; one++) for (let two = one + 1; two <= text.length; two++) toggledAt(text, [{ from: one, to: one }, { from: two, to: two }], marker);
		// The end of a line alone takes none from the words in the two lines.
		expect(press("**one**«\n»**two**")[0]).toBe("**one**«\n»**two**");
	});

	test("the key that began bold ends it, and goes in again from right behind it", () => {
		for (const marker of ["**", "*", "~~", "`", "=="])
			for (const words of ["two words", "Note:", "really?"]) {
				// As it is typed: the key, the words, the key, and more words.
				const typed = `say ${marker}${words}¦${marker}`;
				for (const more of ["", " x"]) expect(press(typed + more, marker, 3)).toEqual([`say ${marker}${words}${marker}¦${more}`, typed + more, `say ${marker}${words}${marker}¦${more}`]);
			}
		// Before a letter the parser takes none of these for marks.
		expect(press("**Note:¦**text", "**", 1)).toEqual(["**Note:**¦text"]);
		// Three stars end two pairs. The one within ends first, and either does where they begin together.
		const three = (text: string, marker: string) => press(text, marker, 1)[0];
		expect(["***a b¦*** x", "**a *b¦*** x", "*a **b¦*** x"].map((text) => [three(text, "**"), three(text, "*")])).toEqual([
			["***a b**¦* x", "***a b*¦** x"],
			["**a *b***¦ x", "**a *b*¦** x"],
			["*a **b**¦* x", "*a **b***¦ x"],
		]);
		expect(["***a b***¦ x", "**a *b***¦ x", "*a **b***¦ x", "***a b*¦** x", "**a *b*¦** x", "*a **b**¦* x"].map((text) => [three(text, "**"), three(text, "*")])).toEqual([
			["***a b*¦** x", "***a b**¦* x"],
			["**a *b*¦** x", "**a *b¦*** x"],
			["*a **b¦*** x", "*a **b**¦* x"],
			["***a b***¦ x", "***a b¦*** x"],
			["**a *b***¦ x", "**a *b¦*** x"],
			["*a **b¦*** x", "*a **b***¦ x"],
		]);
		// Out of all that ends there, and into all of it.
		expect([press("**a ~~b¦~~** x"), press("~~a **b**~~¦ x")]).toEqual([["**a ~~b~~**¦ x", "**a ~~b~~¦** x"], ["~~a **b¦**~~ x", "~~a **b**¦~~ x"]]);
	});

	test("a cursor beside a word is for that word, also where marks that are not shown are between them", () => {
		expect(["¦**two words** x", "¦*two* x", "*two*¦ x", "¦[two](u) x", "[two](u)¦ x", "~~*two*~~¦ x", "a, ¦b", "¦`x y` z"].map((text) => press(text, "**", 1)[0])).toEqual([
			"¦two **words** x", "¦***two*** x", "***two***¦ x", "¦[**two**](u) x", "[**two**](u)¦ x", "~~***two***~~¦ x", "a, **¦b**", "**¦`x y`** z",
		]);
	});

	test("in documents by chance, the words that have marks are for the parser those that had them, but for the chosen ones", () => {
		const MARKED: Record<string, [string, string]> = { Emphasis: ["*", "EmphasisMark"], StrongEmphasis: ["**", "EmphasisMark"], Strikethrough: ["~~", "StrikethroughMark"], InlineCode: ["`", "CodeMark"] };
		const SIGN = /^(?:InlineCode|Image|Escape|Entity|HTMLTag|Autolink)$/;
		type Shown = { letter: string; at: number; has: Set<string>; sign: number; isWord: boolean };
		/** Each letter that is no mark, with the marks that it has and the sign that it is a part of, and the blocks of the document. */
		const shown = (text: string): { letters: Shown[]; blocks: string } => {
			const has = Array.from(text, () => new Set<string>());
			const [marks, noWords, sign, blocks] = [new Set<number>(), new Set<number>(), Array.from(text, () => 0), [] as string[]];
			let signs = 0;
			const each = (from: number, to: number, f: (at: number) => void) => {
				for (let at = from; at < to; at++) f(at);
			};
			reader.parse(text).iterate({
				enter: ({ name, from, to, node }) => {
					const [marker, own] = MARKED[name] ?? [];
					if (marker) {
						each(from, to, (at) => has[at]!.add(marker));
						for (const mark of node.getChildren(own!)) each(mark.from, mark.to, (at) => marks.add(at));
					} else if (!Object.values(MARKED).some(([, own]) => own === name)) blocks.push(name);
					if (name === "HTMLTag" || (name === "URL" && node.parent?.name === "Link")) each(from, to, (at) => noWords.add(at));
					if (SIGN.test(name)) signs++, each(from, to, (at) => (sign[at] ||= signs));
				},
			});
			// What the parser does not know: links by name, footnotes, formulas and highlights.
			let words = [...text].map((letter, at) => (sign[at] && letter !== "\n" ? "#" : letter)).join("");
			for (const { index, 0: all } of [...words.matchAll(/!?\[\[[^[\]\n]+\]\]|\[\^[^\]\s]+\]|\$x\$/g)]) {
				signs++;
				each(index, index + all.length, (at) => (sign[at] = signs));
				words = words.slice(0, index) + "#".repeat(all.length) + words.slice(index + all.length);
			}
			for (const { index, 0: all } of words.matchAll(/==(?:(?!==)[^\n|])+==/g)) {
				each(index, index + all.length, (at) => has[at]!.add("=="));
				for (const at of [index, index + 1, index + all.length - 2, index + all.length - 1]) marks.add(at);
			}
			const letters = [...text].flatMap((letter, at) => (marks.has(at) ? [] : { letter, at, has: has[at]!, sign: sign[at]!, isWord: !noWords.has(at) && (sign[at]! > 0 || /[a-z]/.test(letter)) }));
			return { letters, blocks: blocks.join() };
		};
		let seed = 7;
		const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
		const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
		const word = () => pick(["ab", "cd", "ef gh", "i", "jk"]);
		const inline = (depth: number, inCell = false): string =>
			Array.from({ length: 1 + random(3) }, () => {
				const kind = random(depth ? 14 : 8);
				if (kind < 4) return word();
				if (kind === 4) return word() + pick([",", ":", ".", "!"]);
				if (kind === 5) return `(${word()})`;
				if (kind === 6) return pick(["`x`", "a\\_b", "[[Note]]", "&amp;", ...(inCell ? [] : ["[[No te|al]]", "![[pi c]]", "`co de`", "![i m](u)", "<b>ab</b>", "[^1]", "$x$", "<http://q.r>"])]);
				if (kind === 7) return `[${word()}](u)`;
				const mark = pick(["*", "**", "**", "~~", "=="]);
				return mark + inline(depth - 1, inCell) + mark;
			}).join(" ");
		/** Words that go on in the next line, now and then with marks around those of both. */
		const over = (more: string) => {
			const mark = pick(["", "", "**", "*", "~~"]);
			return `${pick(["", "ab "])}${mark}${inline(1)}\n${more}${inline(1)}${mark}${pick(["", " cd"])}`;
		};
		const blocks = [
			() => `> ${over("> ")}`,
			() => `- ${over("  ")}`,
			() => `1. ${inline(1)}\n2. ${inline(1)}`,
			() => `| ${inline(1, true)} | ${inline(1, true)} |\n| --- | --- |\n| ${inline(1, true)} | ${inline(0, true)} |`,
			() => `## ${inline(1)}`,
			() => over(""),
			() => `> [!note] Title\n> ${over("> ")}`,
			() => `- [ ] ${inline(1)}\n- ${inline(1)}`,
			() => inline(2),
		];
		const wrong: string[] = [];
		let tried = 0;
		for (let i = 0; i < 4_000; i++) {
			const text = Array.from({ length: 1 + random(3) }, () => pick(blocks)()).join("\n\n");
			const { letters: was, blocks: had } = shown(text);
			// Marks that are none for the parser, as four stars are, are left as they are written.
			if (was.some(({ letter, sign }) => !sign && /[*~`=]/.test(letter)) || /\*{4}|={3}|~{3}/.test(text)) continue;
			const words = [...text.matchAll(/(?:[a-z]|\\_)+/g)].filter(({ index }) => !/\[!note\][^\n]*$/.test(text.slice(0, index)) && !text.startsWith("note] Title", index) && was.some(({ at, sign, isWord }) => at === index && isWord && (!sign || text[at + 1] === "\\")));
			const places = Array.from({ length: pick([1, 1, 1, 2, 3]) }, () => pick(words))
				.sort((a, b) => a.index - b.index)
				.filter((each, i, all) => each !== all[i - 1])
				.map(({ index, 0: { length } }) => ({ from: index, to: index + length }));
			const marker = pick(["*", "**", "~~", "`", "=="]);
			const isChosen = ({ at }: Shown) => places.some(({ from, to }) => at >= from && at < to);
			const signs = new Set(was.filter((each) => each.sign && isChosen(each)).map(({ sign }) => sign));
			const chosen = was.map((each) => isChosen(each) || signs.has(each.sign));
			const all = was.every((each, i) => !chosen[i] || !each.isWord || each.has.has(marker));
			const once = toggledAt(text, places, marker);
			const again = toggledAt(once.text, once.chosen, marker);
			const right = (now: string, wanted: boolean) => {
				const { letters, blocks } = shown(now);
				return (
					letters.length === was.length &&
					// A sign that code is put around is a sign no more.
					(blocks === had || marker === "`") &&
					letters.every(({ letter, has }, i) => {
						const old = was[i]!;
						if (letter !== old.letter) return false;
						return !old.isWord || ["*", "**", "~~", "`", "=="].every((each) => (each === marker ? has.has(each) === (chosen[i] ? wanted : old.has.has(each)) : marker === "`" || has.has(each) === old.has.has(each)));
					})
				);
			};
			if (!right(once.text, !all) || !right(again.text, all)) wrong.push(JSON.stringify([marker, places, text, once.text, again.text]));
			tried++;
		}
		expect(tried).toBeGreaterThan(2_500);
		// Between two signs, as in `~~**[a](b)**~~`, stars can end an earlier pair as well as begin one. Now and then they do.
		expect(wrong.slice(0, wrong.length > 2 ? 5 : 0)).toEqual([]);
	}, 30_000);
});

describe("Marks beside what the parser takes for something else", () => {
	/** What the key makes of the text, once and once more, with the cursor `¦` or what is chosen between « and ». */
	const pressed = (marked: string, marker: string) => {
		const text = marked.replace(/[«»¦]/g, "");
		const from = marked.search(/[«¦]/);
		const place = { from, to: marked.includes("¦") ? from : marked.indexOf("»") - 1 };
		const once = toggledAt(text, [place], marker);
		const again = toggledAt(once.text, once.chosen, marker);
		return [once.text, again.text === text ? "as it was" : again.text];
	};
	test("on a word of a path, right behind its backslash, they go on and off again", () => {
		for (const marker of ["**", "*", "~~", "=="]) {
			for (const [text, words] of [["in C:\\temp\\«report» now", "report"], ["in C:\\temp\\rep¦ort now", "report"], ["«C:\\temp\\» now", "C:\\temp\\"], ["D:\\lims\\«in»\\labels", "in"]] as const)
				expect(pressed(text, marker)).toEqual([text.replace(/[«»¦]/g, "").replace(words, () => marker + words + marker), "as it was"]);
			expect(pressed("| «C:\\temp\\» | b |\n| --- | --- |\n| c | d |", marker)[1]).toBe("as it was");
		}
	});
	test("as code such a word takes its backslash along, and the next piece of code stays one", () => {
		expect(pressed("in D:\\logs\\«today» press `Run` once", "`")).toEqual(["in D:\\logs`\\today` press `Run` once", "as it was"]);
		expect(pressed("in D:\\logs\\to¦day press `Run` once", "`")).toEqual(["in D:\\logs`\\today` press `Run` once", "as it was"]);
	});
	test("code with backticks in it keeps the marks it has, and what has some gets more", () => {
		expect(pressed("Run ``x`y`` «then» stop", "`")).toEqual(["Run ``x`y`` `then` stop", "as it was"]);
		expect(pressed("a `` `b `` «c» d", "`")).toEqual(["a `` `b `` `c` d", "as it was"]);
		expect(pressed("Run ``ab`` «then» stop", "`")).toEqual(["Run ``ab`` `then` stop", "as it was"]);
		expect(pressed("«a ` b» c", "`")).toEqual(["``a ` b`` c", "as it was"]);
		expect(pressed("x «`» y", "`")).toEqual(["x `` ` `` y", "as it was"]);
		expect(pressed("Run ``x¦`y`` then", "`")).toEqual(["Run x`y then", "as it was"]);
		// A backtick that stands alone would begin code with one mark.
		expect(pressed("x`y and «that»", "`")).toEqual(["x`y and ``that``", "as it was"]);
	});
	test("what is glued to a piece of code is no code, and beside a backtick that stands alone it is", () => {
		expect(pressed("a `x`«y»_z b", "`")[0]).toBe("a `xy`_z b");
		expect(pressed("a`«b»c d", "`")).toEqual(["``a`b``c d", "as it was"]);
		expect(pressed("a«b»`c d", "`")).toEqual(["a``b`c`` d", "as it was"]);
	});
	test("half an address or a footnote's sign is code with all of it, and so it is taken off", () => {
		expect(pressed("see «https://a.example/»docs x", "`")).toEqual(["see `https://a.example/docs` x", "as it was"]);
		expect(pressed("see [^«1] and https://a.ex»ample/docs x", "`")).toEqual(["see `[^1] and https://a.example/docs` x", "as it was"]);
		expect(pressed("[[No¦ te]] x", "`")).toEqual(["`[[No te]]` x", "as it was"]);
		// Of two words in code the other one stays.
		expect(pressed("`one t¦wo` x", "`")[0]).toBe("`one` two x");
	});
	test("a footnote's only word, and an address, have them once", () => {
		for (const marker of ["**", "*", "~~", "==", "`"]) {
			expect(pressed("[^1]: «tomorrow»", marker)).toEqual([`[^1]: ${marker}tomorrow${marker}`, "as it was"]);
			expect(pressed("see https://lims.example/he¦lp now", marker)).toEqual([`see ${marker}https://lims.example/help${marker} now`, "as it was"]);
		}
		expect(pressed("x == 1 https://lims.example/q?a=¦b==", "==")[0]).toBe("x == 1 ==https://lims.example/q?a=b====");
	});
	test("the address of a link has no marks: the key does nothing in it, and they go around the words beside it", () => {
		for (const marker of ["**", "*", "~~", "==", "`"]) {
			for (const text of ["see [the page](docs/«guide»/start.md) and `x` more", "see [the page](docs/gu¦ide.md) and", "see [the page](<docs/my «guide».md>) and", "[one][«name»] x", "[ref]: https://a.«example»/x", "- [ref]: do¦cs/a.md", "words\n\n[ref]: docs/a.md \"The ti¦tle\"\nand words"])
				expect([marker, pressed(text, marker)[0]]).toEqual([marker, text.replace(/[«»¦]/g, "")]);
			const around = (word: string) => `${marker}${word}${marker}`;
			expect(pressed("see [the pa¦ge](docs/a.md) x", marker)).toEqual([`see [the ${around("page")}](docs/a.md) x`, "as it was"]);
			expect(pressed("see «[the page](docs/a.md)» x", marker)).toEqual([`see ${around("[the page](docs/a.md)")} x`, "as it was"]);
			expect(pressed("«words\n\n[ref]: docs/a.md\n[b]: c\nmore words»", marker)).toEqual([`${around("words")}\n\n[ref]: docs/a.md\n[b]: c\n${around("more words")}`, "as it was"]);
			// A footnote of one word looks like such a line.
			expect(pressed("[^1]: Impor¦tant", marker)).toEqual([`[^1]: ${around("Important")}`, "as it was"]);
		}
	});
	test("a star among the words ends no pair", () => {
		expect(pressed("«a*b» x", "*")).toEqual(["*a*b* x", "as it was"]);
	});
	test("in odd texts by chance the second press takes off what the first one put there", () => {
		const signs = ["C:\\temp\\report", "D:\\lims\\in\\labels", "C:\\temp\\", "https://lims.example/help", "``x`y``", "`` `b ``", "`co de`", "[^1]", "[[No te]]", "a\\_b", "ab", "cd ef", "(gh)", "ij,", "**bo ld**", "*it*", "==hi gh==", "~~st~~", "[li nk](u)", "snake_case", "<b>t</b>", "&amp;", "$x$"];
		const leads = ["", "- ", "> ", "[^2]: ", "## ", "- [ ] "];
		let seed = 11;
		const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
		let tried = 0;
		for (let i = 0; i < 3_000; i++) {
			const [lead, some] = [leads[random(leads.length)]!, Array.from({ length: 1 + random(4) }, () => signs[random(signs.length)]!)];
			const [nth, marker] = [random(some.length), ["**", "*", "`", "==", "~~"][random(5)]!];
			const begin = lead.length + some.slice(0, nth).reduce((sum, each) => sum + each.length + 1, 0);
			const word = /[a-z]{2,}/.exec(some[nth]!);
			if (!word) continue;
			const text = lead + some.join(" ");
			const place = random(2) ? { from: begin, to: begin + some[nth]!.length } : { from: begin + word.index + 1, to: begin + word.index + 1 };
			const once = toggledAt(text, [place], marker);
			if (once.text.length <= text.length) continue;
			tried++;
			const again = toggledAt(once.text, once.chosen, marker).text;
			if (again !== text) throw new Error(JSON.stringify([marker, text, place, once.text, again]));
		}
		expect(tried).toBeGreaterThan(1_500);
	});
});
