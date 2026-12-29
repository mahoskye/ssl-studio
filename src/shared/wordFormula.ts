// A formula of Word (Office Math, `m:oMath`) as the TeX that the app draws. All of a formula is turned into TeX or none
// of it: one with a sign or a part that cannot be drawn comes in as its plain text, and what it was is named. No sign of
// Markdown is left in the TeX (no `|`, no `<`, no "](" or "[["), so that it stands in a table and in a line of prose alike.

/** An element of the XML, or a stretch of text, whose name is "". */
type Node = { name: string; tag: string; text: string; kids: Node[] };
export type WordFormula = {
	/** Between two dollars. "" where the formula is empty, or where something in it cannot be drawn. */
	tex: string;
	/** On one line, as one would type it: "Q = (2/3) b h^1.5". */
	plain: string;
	/** What cannot be drawn, each in a few words. */
	odd: string[];
};

/** Whether what is read is a line of a set of equations, in which a "&" says what stands under one another, and whether it may have a number. */
type Aligned = boolean | "numbered";

/** How deep the parts of a formula may stand in one another. Every part of one is two or three elements deep. */
const MAX_DEPTH = 120;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescaped = (text: string) =>
	text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, ten?: string, sixteen?: string, name?: string) => {
		if (name) return ENTITIES[name] ?? all;
		const code = ten ? Number(ten) : Number.parseInt(sixteen!, 16);
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : "";
	});

/** The elements of a stretch of XML. Null where they are nested without end. A closing tag that fits nothing closes nothing. */
function elements(xml: string): Node | null {
	const top: Node = { name: "all", tag: "", text: "", kids: [] };
	const open = [top];
	let at = 0;
	while (at < xml.length) {
		const lt = xml.indexOf("<", at);
		if (lt !== at) open.at(-1)!.kids.push({ name: "", tag: "", text: unescaped(xml.slice(at, lt < 0 ? xml.length : lt)), kids: [] });
		if (lt < 0) break;
		if (xml.startsWith("<!--", lt)) {
			const end = xml.indexOf("-->", lt + 4);
			at = end < 0 ? xml.length : end + 3;
			continue;
		}
		const gt = xml.indexOf(">", lt);
		if (gt < 0) break;
		at = gt + 1;
		const tag = xml.slice(lt, at);
		const name = /^<\/?([\w:.-]+)/.exec(tag)?.[1];
		if (!name) continue;
		if (tag[1] === "/") {
			if (open.length > 1 && open.at(-1)!.name === name) open.pop();
			continue;
		}
		const node: Node = { name, tag, text: "", kids: [] };
		open.at(-1)!.kids.push(node);
		if (tag.endsWith("/>")) continue;
		open.push(node);
		if (open.length > MAX_DEPTH) return null;
	}
	return top;
}

/** "α \alpha β \beta": each sign and what it is in TeX. */
const table = (pairs: string): Record<string, string> => Object.fromEntries([...pairs.matchAll(/(\S+)\s+(\S+)/g)].map(([, sign, tex]) => [sign!, tex!]));

const SIGNS = table(`
	α \\alpha β \\beta γ \\gamma δ \\delta ε \\varepsilon ϵ \\epsilon ζ \\zeta η \\eta θ \\theta ϑ \\vartheta ι \\iota κ \\kappa ϰ \\varkappa λ \\lambda
	μ \\mu µ \\mu ν \\nu ξ \\xi ο o π \\pi ϖ \\varpi ρ \\rho ϱ \\varrho σ \\sigma ς \\varsigma τ \\tau υ \\upsilon φ \\varphi ϕ \\phi χ \\chi ψ \\psi ω \\omega
	Γ \\Gamma Δ \\Delta Θ \\Theta Λ \\Lambda Ξ \\Xi Π \\Pi Σ \\Sigma Υ \\Upsilon Φ \\Phi Ψ \\Psi Ω \\Omega Ω \\Omega ∆ \\Delta
	Α \\mathrm{A} Β \\mathrm{B} Ε \\mathrm{E} Ζ \\mathrm{Z} Η \\mathrm{H} Ι \\mathrm{I} Κ \\mathrm{K} Μ \\mathrm{M} Ν \\mathrm{N} Ο \\mathrm{O} Ρ \\mathrm{P} Τ \\mathrm{T} Χ \\mathrm{X}
	ℝ \\mathbb{R} ℕ \\mathbb{N} ℤ \\mathbb{Z} ℚ \\mathbb{Q} ℂ \\mathbb{C} ℙ \\mathbb{P} ℍ \\mathbb{H} ℬ \\mathcal{B} ℰ \\mathcal{E} ℱ \\mathcal{F} ℋ \\mathcal{H} ℐ \\mathcal{I} ℒ \\mathcal{L} ℳ \\mathcal{M} ℛ \\mathcal{R}
	ℎ h ℏ \\hbar ℓ \\ell ℜ \\Re ℑ \\Im ℵ \\aleph ∂ \\partial ∇ \\nabla ∞ \\infty ∅ \\emptyset ∀ \\forall ∃ \\exists ∄ \\nexists ¬ \\neg ∠ \\angle △ \\triangle □ \\square √ \\surd
	… \\dots ⋯ \\cdots ⋮ \\vdots ⋱ \\ddots ⟨ \\langle ⟩ \\rangle 〈 \\langle 〉 \\rangle ⌈ \\lceil ⌉ \\rceil ⌊ \\lfloor ⌋ \\rfloor | \\vert ∣ \\vert ‖ \\Vert
	{ \\{ } \\} % \\% # \\# & \\& _ \\_ $ \\$ \\ \\backslash ( ( ) ) [ [ ] ] . . / / ! ! ? ? : : ; ; , , @ @ ∕ / ⁄ / ∶ : € \\text{€} £ \\text{£} § \\text{§} ‰ \\text{‰} † \\dagger ‡ \\ddagger
	℃ {}^{\\circ}\\mathrm{C} ℉ {}^{\\circ}\\mathrm{F}
	∫ \\int ∬ \\iint ∭ \\iiint ∮ \\oint ∑ \\sum ∏ \\prod ∐ \\coprod ⋃ \\bigcup ⋂ \\bigcap ⋁ \\bigvee ⋀ \\bigwedge ⨁ \\bigoplus ⨂ \\bigotimes ⨀ \\bigodot
`);
/** Those that stand between two things. */
const BETWEEN = table(`
	= = + + - - − - – - ‐ - ‑ - * \\ast ∗ \\ast · \\cdot ⋅ \\cdot ∙ \\bullet • \\bullet × \\times ⨯ \\times ÷ \\div ± \\pm ∓ \\mp ∘ \\circ ⋆ \\star ⊕ \\oplus ⊖ \\ominus ⊗ \\otimes ⊙ \\odot
	< \\lt > \\gt ≤ \\le ≥ \\ge ⩽ \\leqslant ⩾ \\geqslant ≠ \\ne ≈ \\approx ≅ \\cong ≡ \\equiv ∼ \\sim ~ \\sim ≃ \\simeq ≐ \\doteq ∝ \\propto ≪ \\ll ≫ \\gg ≺ \\prec ≻ \\succ ≲ \\lesssim ≳ \\gtrsim
	≔ \\coloneqq ≙ \\mathrel{\\widehat{=}} ≢ \\not\\equiv ⟂ \\perp
	∈ \\in ∉ \\notin ∋ \\ni ⊂ \\subset ⊃ \\supset ⊆ \\subseteq ⊇ \\supseteq ∪ \\cup ∩ \\cap ∖ \\setminus ∧ \\wedge ∨ \\vee ∥ \\parallel ⊥ \\perp ⊢ \\vdash ⊨ \\models ∴ \\therefore ∵ \\because
	→ \\to ← \\leftarrow ↔ \\leftrightarrow ⇒ \\Rightarrow ⇐ \\Leftarrow ⇔ \\Leftrightarrow ↑ \\uparrow ↓ \\downarrow ↦ \\mapsto ⟶ \\longrightarrow ⟵ \\longleftarrow ⟹ \\Longrightarrow ⟺ \\iff ⇌ \\rightleftharpoons
`);
const BLANKS: Record<string, string> = { "\u2003": "\\quad", "\u3000": "\\quad", "\u2002": "\\enspace", "\u2004": "\\;", "\u2005": "\\:", "\u205F": "\\:", "\u2009": "\\,", "\u200A": "\\,", "\u202F": "\\,", "\u2006": "\\,", "\u2008": "\\,", "\u2007": "\\ " };
/** What stands in a formula and is not seen: "apply this function", "times", and the like. */
const UNSEEN = /[\u200B-\u200D\u2060-\u2064\uFEFF\u00AD]/g;

const FUNCTIONS = new Set("sin cos tan cot sec csc sinh cosh tanh coth arcsin arccos arctan ln log lg exp lim liminf limsup max min sup inf det dim gcd arg deg hom ker Pr".split(" "));
/** The kinds of letters that Unicode has once more, for formulas, from U+1D400: 26 large ones and 26 small ones of each. */
const LETTERS = ["\\mathbf", "", "\\boldsymbol", "\\mathcal", "\\mathcal", "\\mathfrak", "\\mathbb", "\\mathfrak", "\\mathsf", "\\mathsf", "\\mathsf", "\\mathsf", "\\mathtt"];
const SCRIPTS: Record<string, string> = { "double-struck": "\\mathbb", fraktur: "\\mathfrak", script: "\\mathcal", "sans-serif": "\\mathsf", monospace: "\\mathtt" };
const STYLES: Record<string, string> = { p: "\\mathrm", b: "\\mathbf", bi: "\\boldsymbol" };

const OVER_ALL = table("∑ \\sum ∏ \\prod ∐ \\coprod ∫ \\int ∬ \\iint ∭ \\iiint ∮ \\oint ∯ \\oiint ∰ \\oiiint ⋃ \\bigcup ⋂ \\bigcap ⋁ \\bigvee ⋀ \\bigwedge ⨁ \\bigoplus ⨂ \\bigotimes ⨀ \\bigodot ⨄ \\biguplus ⨆ \\bigsqcup");
const FENCES: Record<string, string> = { "": ".", ...table("( ( ) ) [ [ ] ] { \\{ } \\} | \\vert ∣ \\vert ‖ \\Vert ∥ \\Vert ⟨ \\langle ⟩ \\rangle 〈 \\langle 〉 \\rangle 〈 \\langle 〉 \\rangle ⌈ \\lceil ⌉ \\rceil ⌊ \\lfloor ⌋ \\rfloor / /") };
/** A matrix in a pair of brackets has a name in TeX. */
const MATRICES: Record<string, string> = { "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix", "||": "vmatrix", "‖‖": "Vmatrix" };
/** Over one letter, and over more. */
const ACCENTS: Record<string, readonly [string, string]> = {
	"\u0302": ["\\hat", "\\widehat"], "^": ["\\hat", "\\widehat"], "\u0303": ["\\tilde", "\\widetilde"], "~": ["\\tilde", "\\widetilde"],
	"\u0304": ["\\bar", "\\overline"], "\u0305": ["\\bar", "\\overline"], "¯": ["\\bar", "\\overline"], "\u20D7": ["\\vec", "\\overrightarrow"], "→": ["\\vec", "\\overrightarrow"],
	"\u20D6": ["\\overleftarrow", "\\overleftarrow"], "\u20E1": ["\\overleftrightarrow", "\\overleftrightarrow"], "\u0307": ["\\dot", "\\dot"], "\u0308": ["\\ddot", "\\ddot"], "\u20DB": ["\\dddot", "\\dddot"],
	"\u030C": ["\\check", "\\check"], "\u0306": ["\\breve", "\\breve"], "\u0300": ["\\grave", "\\grave"], "\u0301": ["\\acute", "\\acute"], "\u030A": ["\\mathring", "\\mathring"],
};
const SMALL = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎";
const SMALL_AS = "0123456789+-=()ni0123456789+-=()";

/** A blank that was typed, as it is written in TeX. The other ones there are only for who reads the TeX. */
const BLANK = "\\ ";
/** TeX without the blanks around it. */
const bare = (tex: string) => tex.replace(/^(?:\\? )+/, "").replace(/(?:(?<!\\)\\ | )+$/, "");
/**
 * One thing after the other. A command ends where a letter (or "@", which is one to TeX) follows it, and no two signs become one of Markdown's. A blank
 * that was typed beside a sign that has room around it, or behind a comma, says nothing.
 */
const joined = (parts: readonly string[]) => {
	const out: string[] = [];
	for (const each of parts) {
		const last = out.at(-1);
		if (!each) continue;
		if (last === undefined) {
			out.push(each);
			continue;
		}
		const typed = last.endsWith(BLANK);
		if (each === BLANK && (typed || /[ ,;:]$/.test(last))) continue;
		if (each.startsWith(" ") && typed) out[out.length - 1] = last.slice(0, -BLANK.length);
		else if (each.startsWith(" ") && last.endsWith(" ")) {
			out.push(each.slice(1));
			continue;
		}
		const apart = (/^[A-Za-z@]/.test(each) && /\\[A-Za-z]+$/.test(last.slice(-40))) || ["](", "][", "[[", "![", "]:", "=="].includes(last.at(-1)! + each[0]!);
		// A prime is raised, and so is what stands above a letter: two of them are one after the other.
		out.push(`${apart ? " " : ""}${each[0] === "'" && !/[\w']$/.test(last.slice(-1)) ? "{}" : ""}${each}`);
	}
	return out.join("");
};
const group = (tex: string) => `{${bare(tex)}}`;
/** What a small letter is put to: one letter or one name as it is, and anything more held together. */
const base = (tex: string) => (/^(?:[A-Za-z0-9]|\\[A-Za-z]+)$/.test(bare(tex)) ? bare(tex) : group(tex));

const inText = (text: string) => text.replace(/[\\{}$%#&_^~<>|`"]/g, (sign) => ({ "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}", "<": "\\textless{}", ">": "\\textgreater{}", "|": "\\textbar{}", "`": "'", '"': "''" })[sign] ?? `\\${sign}`);

/** Reads the formula that stands between `<m:oMath>` and `</m:oMath>`. */
export function formulaFromWord(xml: string): WordFormula {
	const top = elements(xml);
	if (!top) return { tex: "", plain: unescaped([...xml.matchAll(/<m:t(?:\s[^<>]*)?>([^<]*)/g)].map(([, text]) => text).join("")).replace(/\s+/g, " ").trim(), odd: ["parts that are nested too deep"] };
	const odd = new Set<string>();

	const kid = (node: Node | undefined, name: string) => node?.kids.find((each) => each.name === name);
	const kids = (node: Node, name: string) => node.kids.filter((each) => each.name === name);
	/** What a part is set to in its properties: null where nothing is said, and "" where nothing is what is said. */
	const set = (node: Node, what: string): string | null => {
		const said = kid(kid(node, `${node.name}Pr`), `m:${what}`);
		return said ? unescaped(/\bm:val\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(said.tag)?.slice(1).find((value) => value !== undefined) ?? "") : null;
	};
	/** A switch that is there is on, unless it says that it is off. */
	const on = (value: string | null) => value !== null && !/^(?:0|off|false)$/i.test(value);
	const wordsOf = (node: Node | undefined): string => (!node ? "" : node.name === "m:t" ? node.kids.map((each) => each.text).join("") : node.kids.map(wordsOf).join(""));
	/** What stands in a part, but for its properties. */
	const inside = (node: Node | undefined) => (node?.kids ?? []).filter((each) => each.name && !/Pr$/.test(each.name));
	/** The one thing that stands in a part. */
	const only = (node: Node | undefined) => (inside(node).length === 1 ? inside(node)[0] : undefined);

	/** One sign, in a formula. */
	const sign = (ch: string): string => {
		const between = Object.hasOwn(BETWEEN, ch) && BETWEEN[ch];
		if (between) return ` ${between} `;
		if (Object.hasOwn(SIGNS, ch)) return SIGNS[ch]!;
		if (Object.hasOwn(BLANKS, ch)) return BLANKS[ch]!;
		if (/^['’′´]$/.test(ch)) return "'";
		if (ch === "″") return "''";
		if (ch === "‴") return "'''";
		if (ch === "°") return "{}^{\\circ}";
		if (ch === "`" || ch === '"') return `\\text{${ch === '"' ? ch : "‘"}}`;
		if (ch === "^") return "\\text{\\textasciicircum}";
		const [, over, under] = /^(\d+)\u2044(\d+)$/.exec(ch.normalize("NFKC")) ?? [];
		if (under) return `\\tfrac{${over}}{${under}}`;
		const code = ch.codePointAt(0)!;
		if (code >= 0x1d400 && code <= 0x1d7ff) {
			const plain = ch.normalize("NFKC");
			if (/^[0-9]$/.test(plain)) return plain;
			if (/^[A-Za-zıȷ]$/.test(plain)) return plain === "ı" ? "\\imath" : plain === "ȷ" ? "\\jmath" : ((as) => (as ? `${as}{${plain}}` : plain))(LETTERS[Math.floor((code - 0x1d400) / 52)] ?? "");
			return plain === ch ? strange(ch) : sign(plain);
		}
		if (/^\p{L}$/u.test(ch) && ch.normalize("NFKC") === ch && !/\p{Script=Greek}/u.test(ch)) return `\\text{${ch}}`;
		return strange(ch);
	};
	const strange = (ch: string) => (odd.add(/\p{Co}|\p{Cn}|\p{Cc}/u.test(ch) ? "a sign of a font of its own" : `the sign ${ch}`), "");

	/** The small figures that Unicode has, as in "m²". They go to the letter before them, where one is. */
	const small = (figures: string, isLetterBefore: boolean) =>
		(figures.match(/[⁰-ⁿ¹²³]+|[₀-₎]+/g) ?? []).map((run, at) => `${at || !isLetterBefore ? "{}" : ""}${/[₀-₎]/.test(run) ? "_" : "^"}{${[...run].map((each) => SMALL_AS[SMALL.indexOf(each)]).join("")}}`).join("");

	/** The words of a run, in the letters it is set in. */
	const written = (text: string, as: string, aligned: Aligned): string => {
		const parts: string[] = [];
		for (const [piece] of text.replace(UNSEEN, "").matchAll(new RegExp(`[A-Za-z]+|\\d+(?:,\\d+)*|\\s+|[${SMALL}]+|.`, "gsu"))) {
			if (/^[A-Za-z]/.test(piece)) parts.push(as === "\\mathrm" && FUNCTIONS.has(piece) ? `\\${piece}` : as ? `${as}{${piece}}` : piece);
			// A comma in a number has no room after it.
			else if (/^\d/.test(piece)) parts.push(as === "\\mathbf" || as === "\\boldsymbol" ? `\\mathbf{${piece.replaceAll(",", "{,}")}}` : piece.replaceAll(",", "{,}"));
			else if (Object.hasOwn(BLANKS, piece)) parts.push(BLANKS[piece]!);
			else if (/^\s/.test(piece)) parts.push(BLANK);
			else if (SMALL.includes(piece[0]!)) parts.push(small(piece, /\w$/.test(parts.at(-1) ?? "")));
			else if (aligned && piece === "&") parts.push(" & ");
			else if (aligned === "numbered" && piece === "#") parts.push("\\qquad");
			else parts.push(as === "\\mathbf" || as === "\\boldsymbol" ? sign(piece).replace(/^\\([A-Za-z]+)$/, (name) => (/\p{Script=Greek}/u.test(piece) ? `\\boldsymbol{${name}}` : name)) : sign(piece));
		}
		return joined(parts);
	};
	/** Words that are no part of the reckoning, such as "if" or "m/s". */
	const prose = (text: string): string =>
		joined(
			(text.replace(UNSEEN, "").replace(/\s/g, " ").match(/[\p{Script=Latin}\p{Script=Cyrillic}\d .,;:!?()[\]'+=*/@\\{}$%#&_^~<>|`"-]+|[⁰-₎¹²³]+|./gsu) ?? []).map((piece, at, pieces) =>
				/^[\p{Script=Latin}\p{Script=Cyrillic}\d .,;:!?()[\]'+=*/@\\{}$%#&_^~<>|`"-]/u.test(piece) ? `\\text{${inText(piece).replaceAll("](", "]{}(").replaceAll("[[", "[{}[").replaceAll("![", "!{}[").replaceAll("==", "={}=")}}` : SMALL.includes(piece[0]!) ? small(piece, /[\p{L}\d]$/u.test(pieces[at - 1] ?? "")) : bare(sign(piece)),
			),
		);

	const run = (node: Node, aligned: Aligned): string => {
		const said = kid(node, "m:rPr");
		const value = (what: string) => (kid(said, `m:${what}`) ? (/\bm:val\s*=\s*["']([^"']*)/.exec(kid(said, `m:${what}`)!.tag)?.[1] ?? "") : null);
		const as = SCRIPTS[value("scr") ?? ""] ?? STYLES[value("sty") ?? ""] ?? "";
		return joined(
			node.kids.map((each) => {
				if (each.name === "m:t") return on(value("nor")) ? prose(wordsOf(each)) : written(wordsOf(each), as, aligned);
				if (!each.name || /Pr$/.test(each.name) || /^w:(?:br|cr|tab|lastRenderedPageBreak)$/.test(each.name)) return "";
				odd.add(/^w:(?:drawing|pict|object)$/.test(each.name) ? "a picture" : /^w:(?:footnote|endnote|comment)Reference$/.test(each.name) ? "the mark of a note" : `an element of Word (${each.name})`);
				return "";
			}),
		);
	};
	const part = (node: Node | undefined, name: string) => all(kid(node, name));
	const all = (node: Node | undefined, aligned: Aligned = false): string => bare(joined((node?.kids ?? []).map((each) => tex(each, aligned))));
	const rows = (lines: readonly string[]) => lines.map((line, at) => (at && line.startsWith("[") ? `{}${line}` : line)).join(" \\\\ ");
	/** Whether the lines of a set of equations go from side to side: one with a number has it at the right, behind a "#" that Word does not show. */
	const isNumbered = (node: Node) => on(set(node, "maxDist"));
	/** The lines of a set of equations. Where two things only stand beside each other, what would be a third goes on in the second. */
	const lines = (node: Node, most = Infinity) =>
		rows(
			kids(node, "m:e").map((each) => {
				let at = 0;
				return all(each, isNumbered(node) ? "numbered" : true).replace(/(?<!\\)&/g, () => (++at < most ? "&" : "\\quad"));
			}),
		);
	const matrix = (node: Node, name: string) => `\\begin{${name}}${rows(kids(node, "m:mr").map((row) => kids(row, "m:e").map((each) => all(each)).join(" & ")))}\\end{${name}}`;
	const raised = (node: Node | undefined) => {
		const words = wordsOf(node).trim();
		return /^[′″‴'’]+$/.test(words) && only(node)?.name === "m:r" ? words.replace(/″/g, "''").replace(/‴/g, "'''").replace(/[′’]/g, "'") : `^${group(all(node))}`;
	};
	const NAMED = /^\\(?:lim|liminf|limsup|max|min|sup|inf|det|gcd|Pr)$/;

	const tex = (node: Node, aligned: Aligned): string => {
		switch (node.name) {
			case "m:r":
				return run(node, aligned);
			case "m:f": {
				const [over, under, type] = [part(node, "m:num"), part(node, "m:den"), set(node, "type")];
				if (type === "lin") return `${base(over)}/${base(under)}`;
				if (type === "skw") return `{}^${group(over)}\\!/\\!{}_${group(under)}`;
				return type === "noBar" ? `\\genfrac{}{}{0pt}{}${group(over)}${group(under)}` : `\\frac${group(over)}${group(under)}`;
			}
			case "m:sSup":
				return `${base(part(node, "m:e"))}${raised(kid(node, "m:sup"))}`;
			case "m:sSub":
				return `${base(part(node, "m:e"))}_${group(part(node, "m:sub"))}`;
			case "m:sSubSup":
				return `${base(part(node, "m:e"))}_${group(part(node, "m:sub"))}${raised(kid(node, "m:sup"))}`;
			case "m:sPre":
				return `{}_${group(part(node, "m:sub"))}^${group(part(node, "m:sup"))}${base(part(node, "m:e"))}`;
			case "m:rad": {
				const root = on(set(node, "degHide")) ? "" : part(node, "m:deg");
				// KaTeX takes the first and the last brace between the two brackets for a pair, though they may be none.
				return `\\sqrt${root ? `[${/[[\]{}]/.test(root) ? group(root) : root}]` : ""}${group(part(node, "m:e"))}`;
			}
			case "m:nary": {
				const chr = set(node, "chr") ?? "∫";
				const op = Object.hasOwn(OVER_ALL, chr) ? OVER_ALL[chr]! : strange(chr || " ");
				const place = set(node, "limLoc");
				const integral = op.endsWith("int");
				const limits = place === "undOvr" && integral ? "\\limits" : place === "subSup" && !integral ? "\\nolimits" : "";
				const [from, to] = [on(set(node, "subHide")) ? "" : part(node, "m:sub"), on(set(node, "supHide")) ? "" : part(node, "m:sup")];
				return joined([`${op}${from || to ? limits : ""}${from ? `_${group(from)}` : ""}${to ? `^${group(to)}` : ""}`, " ", part(node, "m:e")]);
			}
			case "m:d": {
				const [begin, end, between] = [set(node, "begChr") ?? "(", set(node, "endChr") ?? ")", set(node, "sepChr") ?? "|"];
				const parts = kids(node, "m:e");
				const one = parts.length === 1 ? only(parts[0]) : undefined;
				if (one?.name === "m:m" && Object.hasOwn(MATRICES, begin + end)) return matrix(one, MATRICES[begin + end]!);
				if (one?.name === "m:f" && begin + end === "()" && set(one, "type") === "noBar") return `\\binom${group(part(one, "m:num"))}${group(part(one, "m:den"))}`;
				if (one?.name === "m:eqArr" && begin === "{" && !end) return `\\begin{cases}${lines(one, 2)}\\end{cases}`;
				const fence = (chr: string) => (Object.hasOwn(FENCES, chr) ? FENCES[chr]! : (strange(chr), "."));
				const middle = !between ? " " : "|∣‖∥/".includes(between) ? `\\middle${fence(between)}` : bare(sign(between));
				return joined([`\\left${fence(begin)}`, ...parts.flatMap((each, at) => (at ? [middle, all(each)] : [all(each)])), `\\right${fence(end)}`]);
			}
			case "m:func": {
				const name = kid(node, "m:fName");
				const said = only(name)?.name === "m:r" ? wordsOf(name).replace(UNSEEN, "").trim() : "";
				const called = FUNCTIONS.has(said) ? `\\${said}` : /^[A-Za-z]{2,}$/.test(said) ? `\\operatorname{${said}}` : all(name);
				return joined([called, " ", part(node, "m:e")]);
			}
			case "m:limLow":
			case "m:limUpp": {
				const [under, name, limit] = [node.name === "m:limLow", part(node, "m:e"), part(node, "m:lim")];
				if (FUNCTIONS.has(name)) return `\\${name}${under ? "_" : "^"}${group(limit)}`;
				return NAMED.test(name) || /^\\(?:over|under)brace/.test(name) && only(kid(node, "m:e"))?.name === "m:groupChr" ? `${name}${under ? "_" : "^"}${group(limit)}` : `\\${under ? "under" : "over"}set${group(limit)}${group(name)}`;
			}
			case "m:acc": {
				const [chr, inner] = [set(node, "chr") ?? "\u0302", part(node, "m:e")];
				const accent = Object.hasOwn(ACCENTS, chr) ? ACCENTS[chr]! : (strange(chr || " "), ["", ""]);
				return `${accent[/^(?:[A-Za-z0-9]|\\[A-Za-z]+)$/.test(inner) ? 0 : 1]}${group(inner)}`;
			}
			case "m:bar":
				return `\\${set(node, "pos") === "top" ? "over" : "under"}line${group(part(node, "m:e"))}`;
			case "m:groupChr": {
				const [chr, top] = [set(node, "chr") ?? "⏟", set(node, "pos") === "top"];
				if (chr === "⏟" || chr === "⏞") return `\\${chr === "⏞" ? "over" : "under"}brace${group(part(node, "m:e"))}`;
				return `\\${top ? "over" : "under"}set${group(sign(chr))}${group(part(node, "m:e"))}`;
			}
			case "m:m":
				return matrix(node, "matrix");
			case "m:eqArr":
				return `\\begin{aligned}${lines(node)}\\end{aligned}`;
			case "m:borderBox":
				return `\\boxed${group(part(node, "m:e"))}`;
			case "m:phant":
				return set(node, "show") !== null && !on(set(node, "show")) ? `\\phantom${group(part(node, "m:e"))}` : base(part(node, "m:e"));
			case "m:box":
				return part(node, "m:e");
			case "m:oMath":
			case "w:smartTag":
			case "w:sdt":
			case "w:sdtContent":
				return all(node, aligned);
		}
		if (!node.name || /Pr$/.test(node.name) || /^w:(?:bookmark|proofErr|commentRange|permStart|permEnd)/.test(node.name)) return "";
		odd.add(/^w:(?:ins|del|moveFrom|moveTo)$/.test(node.name) ? "a change that nobody has accepted" : `an element of Word (${node.name})`);
		return "";
	};

	/** The same on one line, as one would type it. */
	const typed = (node: Node | undefined): string => {
		if (!node) return "";
		const of = (name: string) => typed(kid(node, name)).trim();
		const held = (text: string) => (/^(?:[\p{L}\p{N}.,]*|\([^()]*\))$/u.test(text) ? text : `(${text})`);
		switch (node.name) {
			case "m:t":
				return wordsOf(node).replace(UNSEEN, "");
			case "m:f":
				return `(${held(of("m:num"))}/${held(of("m:den"))})`;
			case "m:sSup":
			case "m:sSub":
			case "m:sSubSup":
			case "m:sPre":
			case "m:nary": {
				const small = [["_", "m:sub"], ["^", "m:sup"]].map(([mark, name]) => ((text) => (text && !on(set(node, `${name!.slice(2)}Hide`)) ? `${mark}${held(text)}` : ""))(of(name!))).join("");
				return node.name === "m:nary" ? `${set(node, "chr") ?? "∫"}${small} ${of("m:e")}` : node.name === "m:sPre" ? `${small}${of("m:e")}` : `${of("m:e")}${small}`;
			}
			case "m:rad": {
				const root = on(set(node, "degHide")) ? "" : of("m:deg");
				return `√${root && `[${root}]`}(${of("m:e")})`;
			}
			case "m:d":
				return `${set(node, "begChr") ?? "("}${kids(node, "m:e").map((each) => typed(each).trim()).join(set(node, "sepChr") ?? "|")}${set(node, "endChr") ?? ")"}`;
			case "m:func":
				return `${of("m:fName")} ${of("m:e")}`;
			case "m:limLow":
			case "m:limUpp":
				return `${of("m:e")}${node.name === "m:limLow" ? "_" : "^"}(${of("m:lim")})`;
			case "m:m":
				return kids(node, "m:mr").map((row) => kids(row, "m:e").map((each) => typed(each).trim()).join(", ")).join("; ");
			case "m:eqArr": {
				const line = (part: Node) => (part.name === "m:r" ? typed(part).replace(/&/g, "").replace(/#/g, isNumbered(node) ? " " : "#") : typed(part));
				return kids(node, "m:e").map((row) => row.kids.map(line).join("").trim()).join("; ");
			}
			case "w:del":
			case "w:moveFrom":
				return "";
			case "w:br":
			case "w:tab":
				return " ";
		}
		return /Pr$/.test(node.name) ? "" : node.kids.map(typed).join("");
	};

	const found = all(top);
	const plain = typed(top).replace(/\p{Co}/gu, "\uFFFD").replace(/\s+/g, " ").trim();
	return { tex: odd.size ? "" : found, plain, odd: [...odd] };
}
