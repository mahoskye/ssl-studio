// The formulas of a Word file (ADR 0124): each comes in as TeX that the app draws, or as its plain text with a word on
// what could not be kept. KaTeX itself is asked whether it draws what is written.
import { describe, expect, test } from "bun:test";
import katex from "katex";
import { parseDocxToMarkdown } from "../src/bun/docx";
import { findInlineMathSpans, isSentence } from "../src/shared/markdownText";
import { formulaFromWord } from "../src/shared/wordFormula";
import { math, paragraph, wordFile, words } from "./wordFile";

const { all, apart, both, called, formula, held, lines, lowered, matrix, over, part, raised, root, run, val } = math;
const UPRIGHT = val("sty", "p");
/** As the app has it drawn. A sign like "€" that KaTeX has no measures of is drawn in the letters of the text. */
const drawn = (tex: string) => katex.renderToString(tex, { throwOnError: true, strict: (code: string) => (/^(?:unknownSymbol|symbolNotInFont)$/.test(code) ? "ignore" : "error") });

/** What stands in Word, what it is in TeX, and how it is typed on one line. */
const FORMULAS: [string, string, string][] = [
	[run("Q=") + over(run("2"), run("3")) + run("b") + root(run("2g")) + raised(run("h"), over(run("3"), run("2"))), "Q = \\frac{2}{3}b\\sqrt{2g}h^{\\frac{3}{2}}", "Q=(2/3)b√(2g)h^(3/2)"],
	[root(run("x+1"), run("3")), "\\sqrt[3]{x + 1}", "√[3](x+1)"],
	[both(run("h"), run("0"), run("2")) + lowered(raised(run("a"), run("b")), run("cd")), "h_{0}^{2}{a^{b}}_{cd}", "h_0^2a^b_cd"],
	[all("∑", run("i=1"), run("n"), lowered(run("x"), run("i"))), "\\sum_{i = 1}^{n} x_{i}", "∑_(i=1)^n x_i"],
	[all("∑", "", "", run("x"), val("subHide", "1") + val("supHide", "1")), "\\sum x", "∑ x"],
	[all("", run("0"), run("∞"), run("f") + held([run("t")]) + run("dt")), "\\int_{0}^{\\infty} f\\left(t\\right)dt", "∫_0^(∞) f(t)dt"],
	[all("∮", run("S"), "", run("q"), val("limLoc", "undOvr")), "\\oint\\limits_{S} q", "∮_S q"],
	[run("αβ x≤Ω·Δh") + run("±45°"), "\\alpha\\beta\\ x \\le \\Omega \\cdot \\Delta h \\pm 45{}^{\\circ}", "αβ x≤Ω·Δh±45°"],
	[held([run("a"), run("b")], "⟨", "⟩", ",") + held([run("x")], "|", "|") + held([run("n")], "[", ""), "\\left\\langle a,b\\right\\rangle\\left\\vert x\\right\\vert\\left[n\\right.", "⟨a,b⟩|x|[n"],
	[held([matrix([[run("a"), run("b")], [run("c"), run("d")]])], "[", "]"), "\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}", "[a, b; c, d]"],
	[held([over(run("n"), run("k"), "noBar")]), "\\binom{n}{k}", "((n/k))"],
	[held([lines([run("0,&h<z"), run("k,&h≥z")])], "{", ""), "\\begin{cases}0, & h \\lt z \\\\ k, & h \\ge z\\end{cases}", "{0,h<z; k,h≥z"],
	[lines([run("a&=b"), run("c&=d")]), "\\begin{aligned}a & = b \\\\ c & = d\\end{aligned}", "a=b; c=d"],
	[called(run("sin", UPRIGHT), run("x")) + called(part("limLow", part("e", run("lim", UPRIGHT)) + part("lim", run("t→0"))), run("f")), "\\sin x\\lim_{t \\to 0} f", "sin xlim_(t→0) f"],
	[part("acc", part("e", run("h")), val("chr", "\u0305")) + part("bar", part("e", run("ab")), val("pos", "top")), "\\bar{h}\\overline{ab}", "hab"],
	[raised(run("f"), run("′")) + raised(run("x"), run("2")) + run("'"), "f'x^{2}{}'", "f^(′)x^2'"],
	[run("v=0,5 ") + run("m/s", val("nor", "")) + run("m²"), "v = 0{,}5\\ \\text{m/s}m^{2}", "v=0,5 m/sm²"],
	[run("speed of flow") + run("ab 1", val("sty", "b")) + run("R", val("scr", "double-struck")), "speed\\ of\\ flow\\mathbf{ab}\\ \\mathbf{1}\\mathbb{R}", "speed of flowab 1R"],
	[run("50% & {a} \\ #1 _ ~ ^ $"), "50\\%\\ \\&\\ \\{a\\}\\ \\backslash\\ \\#1\\ \\_ \\sim \\text{\\textasciicircum}\\ \\$", "50% & {a} \\ #1 _ ~ ^ $"],
	[run("p=½ρv² ") + run("3¼", val("nor", "")), "p = \\tfrac{1}{2}\\rho v^{2}\\ \\text{3}\\tfrac{1}{4}", "p=½ρv² 3¼"],
	[run("20℃≙68℉") + run("a≔b⟂c†"), "20{}^{\\circ}\\mathrm{C} \\mathrel{\\widehat{=}} 68{}^{\\circ}\\mathrm{F}a \\coloneqq b \\perp c\\dagger", "20℃≙68℉a≔b⟂c†"],
	[part("sPre", part("sub", run("2")) + part("sup", run("1")) + part("e", run("H"))) + over(run("1"), run("4"), "skw"), "{}_{2}^{1}H{}^{1}\\!/\\!{}_{4}", "_2^1H(1/4)"],
	[held([matrix([[run("a"), run("b")]])], "|", "|") + held([matrix([[run("c")], [run("d")]])], "‖", "‖"), "\\begin{vmatrix}a & b\\end{vmatrix}\\begin{Vmatrix}c \\\\ d\\end{Vmatrix}", "|a, b|‖c; d‖"],
	[part("groupChr", part("e", run("a+b")), val("chr", "⏞") + val("pos", "top")) + part("groupChr", part("e", run("cd"))), "\\overbrace{a + b}\\underbrace{cd}", "a+bcd"],
	[part("limUpp", part("e", run("=")) + part("lim", run("def"))) + part("limLow", part("e", run("AB")) + part("lim", run("n"))), "\\overset{def}{=}\\underset{n}{AB}", "=^(def)AB_(n)"],
];
/** A degree or a limit that is there and not shown, and one of which it is said that it is not hidden. */
const HIDDEN: [string, string, string][] = ["1", "on", "true", ""].flatMap((yes, at): [string, string, string][] => [
	[part("rad", part("deg", run("3")) + part("e", run("x")), val("degHide", yes)) + all("∑", run("i"), run("n"), run("x"), val("subHide", yes)), "\\sqrt{x}\\sum^{n} x", "√(x)∑^n x"],
	...["0", "off", "false"].slice(at, at + 1).map((no): [string, string, string] => [part("rad", part("deg", run("3")) + part("e", run("x")), val("degHide", no)) + all("∑", run("i"), run("n"), run("x"), val("supHide", no)), "\\sqrt[3]{x}\\sum_{i}^{n} x", "√[3](x)∑_i^n x"]),
]);

describe("a formula of Word", () => {
	test("is the same formula in TeX, and is drawn", () => {
		for (const [xml, tex, plain] of [...FORMULAS, ...HIDDEN]) {
			expect(formulaFromWord(xml)).toEqual({ tex, plain, odd: [] });
			expect(drawn(tex)).toContain("katex");
		}
	});

	test("with a number has it apart at its right, and the sign that Word keeps between the two is not shown", () => {
		const numbered = (line: string) => part("eqArr", part("e", line), val("maxDist", "1"));
		expect(formulaFromWord(numbered(run("Q=vA#") + held([run("3")])))).toEqual({ tex: "\\begin{aligned}Q = vA\\qquad\\left(3\\right)\\end{aligned}", plain: "Q=vA (3)", odd: [] });
		expect(drawn(formulaFromWord(numbered(run("a&=b#A.1"))).tex)).toContain("katex");
		// Anywhere else it is a sign as any other.
		expect(formulaFromWord(lines([run("#1")]))).toEqual({ tex: "\\begin{aligned}\\#1\\end{aligned}", plain: "#1", odd: [] });
		expect(formulaFromWord(numbered(lowered(run("n"), run("#"))))).toMatchObject({ tex: "\\begin{aligned}n_{\\#}\\end{aligned}", plain: "n_(#)" });
	});

	test("that has something in it which cannot be drawn comes in as its plain text, and that is named", () => {
		expect(formulaFromWord(run("a⊞b=") + over(run("1"), run("2")))).toEqual({ tex: "", plain: "a⊞b=(1/2)", odd: ["the sign ⊞"] });
		expect(formulaFromWord(run("a\uF0B1"))).toEqual({ tex: "", plain: "a\uFFFD", odd: ["a sign of a font of its own"] });
		expect(formulaFromWord(run("a") + "<m:r><w:drawing/></m:r>").odd).toEqual(["a picture"]);
		expect(formulaFromWord(`<w:del>${run("a")}</w:del><w:ins>${run("b")}</w:ins>`)).toEqual({ tex: "", plain: "b", odd: ["a change that nobody has accepted"] });
		expect(formulaFromWord(`<m:newer>${run("x")}</m:newer>`)).toEqual({ tex: "", plain: "x", odd: ["an element of Word (m:newer)"] });
		expect(formulaFromWord(" ")).toEqual({ tex: "", plain: "", odd: [] });
	});

	test("is drawn and stays one formula of the text, whatever it is made of", () => {
		let seed = 7;
		const pick = <T>(of: readonly T[]): T => of[(seed = (seed * 48271) % 2147483647) % of.length]!;
		const signs = [..."abxyzQ019αβΣπΩ=+-−*·×<>≤≈∈→∞∂'′″°|[](){}!:;,./\\#$%&_~^`\"²₂¹½℃≙† \u2009\u2003€@"];
		const texts = () => Array.from({ length: pick([0, 1, 1, 2, 3, 5]) }, () => pick(signs)).join("");
		const props = ["", "", UPRIGHT, val("sty", "b"), val("sty", "bi"), val("nor", "1"), val("scr", "script")];
		const some = (deep: number): string => Array.from({ length: pick([0, 1, 1, 2, 3]) }, () => one(deep)).join("");
		const one = (deep: number): string => {
			if (!deep) return run(texts(), pick(props));
			const e = () => some(deep - 1);
			return pick([
				() => run(texts(), pick(props)), () => over(e(), e(), pick(["", "lin", "skw", "noBar"])), () => raised(e(), e()), () => lowered(e(), e()), () => both(e(), e(), e()), () => root(e(), pick(["", run("3"), e()])),
				() => all(pick(["", "∑", "∏", "⋃"]), e(), e(), e(), pick(["", val("limLoc", "undOvr"), val("limLoc", "subSup")])), () => held([e(), e()].slice(pick([0, 1])), pick(["", "(", "[", "{", "|", "‖", "⌈"]), pick(["", ")", "]", "}", "|", "⟩"]), pick(["|", ",", ";", ""])),
				() => matrix([[e(), e()], [e(), e()]]), () => lines([e() + run("&=") + e(), e()]), () => held([lines([e() + run("&") + e() + run("&"), e()])], "{", ""), () => called(pick([run("max", UPRIGHT), run("lim"), run("abc"), e()]), e()),
				() => part("limLow", part("e", pick([run("max"), e()])) + part("lim", e())), () => part("acc", part("e", e()), val("chr", pick(["\u0302", "\u0303", "\u20D7", "\u0307"]))), () => part("groupChr", part("e", e()), pick(["", val("chr", "→") + val("pos", "top")])), () => part("sPre", part("sub", e()) + part("sup", e()) + part("e", e())),
			])();
		};
		for (let n = 0; n < 400; n++) {
			const { tex, odd } = formulaFromWord(some(1 + (n % 3)));
			expect(odd).toEqual([]);
			if (!tex) continue;
			expect(() => drawn(tex), tex).not.toThrow();
			const line = `See $${tex}$ here`;
			expect(findInlineMathSpans(line)).toEqual([{ from: 4, to: line.length - 5, tex, display: false }]);
			expect(isSentence(tex)).toBe(false);
			expect(tex).not.toMatch(/\||\[\[|\]\(|==|~~|[\n<>]/);
		}
	});

	test("of any length or depth is read at once", () => {
		const started = performance.now();
		const deep = "<m:rad><m:deg>".repeat(4000) + run("x") + "</m:deg></m:rad>".repeat(4000);
		expect(formulaFromWord(deep)).toEqual({ tex: "", plain: "x", odd: ["parts that are nested too deep"] });
		let nested = run("x");
		for (let n = 0; n < 35; n++) nested = root(nested, nested.length > 4000 ? run("n") : nested);
		formulaFromWord(nested);
		formulaFromWord("<m:t".repeat(50_000));
		expect(formulaFromWord(run("x ").repeat(60_000)).tex.length).toBeGreaterThan(100_000);
		expect(performance.now() - started).toBeLessThan(5000);
	});
});

describe("a Word file with formulas", () => {
	const read = (body: string) => parseDocxToMarkdown(wordFile(body), "Weir.docx");
	const h = formula(raised(run("h"), run("2")));
	test("has each where it stood: between words, on a line of its own, in a list, a heading and a table", () => {
		const list = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
		const cell = (inner: string) => `<w:tc>${paragraph(inner)}</w:tc>`;
		expect(
			read(
				paragraph(words("The zero lies at")) +
					paragraph(apart(run("z=B−") + lowered(run("h"), run("0")))) +
					paragraph(words("with ") + formula(run("B")) + words(" for the height, and ") + h + words(".")) +
					paragraph(words("Then") + apart(run("a=b"), run("c=d")) + words("holds.")) +
					paragraph(words("Point ") + apart(run("a")), list) +
					paragraph(words("On ") + h, '<w:outlineLvl w:val="1"/>') +
					`<w:tbl><w:tr>${cell(words("Of"))}${cell(formula(held([run("x")], "|", "|")))}</w:tr></w:tbl>`,
			),
		).toEqual({
			markdown: "The zero lies at\n\n$$z = B - h_{0}$$\n\nwith $B$ for the height, and $h^{2}$.\n\nThen\n\n$$a = b$$\n\n$$c = d$$\n\nholds.\n\n- Point $a$\n\n## On $h^{2}$\n\n| Of | $\\left\\vert x\\right\\vert$ |\n| --- | --- |",
			images: [],
		});
	});

	test("has a blank where a digit or another formula stands right beside one, or it would be none", () => {
		const { markdown } = read(paragraph(words("Take 2") + h + words("3 times, ") + h + h + words("4 or US$") + h));
		expect(markdown).toBe("Take 2 $h^{2}$ 3 times, $h^{2}$ $h^{2}$ 4 or US\\$ $h^{2}$");
		expect(findInlineMathSpans(markdown)).toHaveLength(4);
	});

	test("has one that Word sets apart in its line where it stands in a change or in a link: a line of its own would tear them", () => {
		const set = apart(run("a=b"), run("c=d"));
		expect(read(paragraph(words("Now ") + `<w:ins>${set}</w:ins>` + words(" and ") + `<w:del>${set}</w:del>`)).markdown).toBe("Now ==$a = b$ $c = d$== and ~~$a = b$ $c = d$~~");
		const page = `<w:hyperlink r:id="rId1">${words("the rule ")}${set}</w:hyperlink>`;
		const linked = { name: "../page", data: "" };
		expect(parseDocxToMarkdown(wordFile(paragraph(words("See ") + page), [linked])).markdown).toBe("See [the rule $a = b$ $c = d$](media/../page)");
	});

	test("has one in the title of a callout, and in code its plain text, of which it is told", () => {
		const style = (id: string) => `<w:pStyle w:val="${id}"/>`;
		const box = (...inside: string[]) => `<w:tbl><w:tr><w:tc>${inside.join("")}</w:tc></w:tr></w:tbl>`;
		const styles = { note: "SSL Studio Callout note", sql: "SSL Studio Code sql" };
		const boxed = (body: string) => parseDocxToMarkdown(wordFile(body, [], styles));
		const { markdown, warnings } = boxed(box(paragraph(words("Mind $v$ at 2") + h + h + words("3"), style("note")), paragraph(words("Above ") + h)) + paragraph("") + box(paragraph(words("select 1 -- ") + apart(run("Q=") + raised(run("h"), run("2"))), style("sql")), paragraph(words("from gauges"))));
		expect(markdown).toBe("> [!note] Mind $v$ at 2 $h^{2}$ $h^{2}$ 3\n> Above $h^{2}$\n\n```sql\nselect 1 -- Q=h^2\nfrom gauges\n```");
		expect(warnings).toEqual(["A formula came in as plain text, since it cannot be drawn here: Q=h^2 (in code)."]);
		expect(boxed(box(paragraph(words("Mind ") + formula(run("a⊞b")), style("note")))).warnings).toEqual(["A formula came in as plain text, since it cannot be drawn here: a⊞b (the sign ⊞)."]);
	});

	test("says which formulas came in as plain text, and why", () => {
		const { markdown, warnings } = read(paragraph(words("So ") + formula(run("a⊞b_c"))) + paragraph(h));
		expect(markdown).toBe("So a⊞b_c\n\n$h^{2}$");
		expect(warnings).toEqual(["A formula came in as plain text, since it cannot be drawn here: a⊞b_c (the sign ⊞)."]);
		expect(read(paragraph(formula(run("⊞")).repeat(5))).warnings).toEqual(["5 formulas came in as plain text, since they cannot be drawn here: ⊞ (the sign ⊞); ⊞ (the sign ⊞); ⊞ (the sign ⊞) and 2 more."]);
	});
});
