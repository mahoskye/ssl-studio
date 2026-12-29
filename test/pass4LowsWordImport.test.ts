// The low findings of the pass 4 audit in Word import and export (B11-6, B11-4, B11-11). Each test runs the code it
// names: documents are built in memory, read by `parseDocxToMarkdown`, and what it gives is put through the renderer
// the app uses. Nothing here goes to the network. One test starts a process of its own, to measure memory.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { GFM, parser } from "@lezer/markdown";
import { marked, type Token, type Tokens } from "marked";
import { markdownToDocx, parseDocxToMarkdown } from "../src/bun/docx";
import { growth, LINEAR } from "./growth";

const base = mkdtempSync(join(tmpdir(), "ssl-studio-p4l1-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A zip of these files, each deflated: enough of one for the reader. */
function zip(entries: { name: string; data: string }[]): Uint8Array {
	const enc = new TextEncoder();
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = enc.encode(entry.name);
		const raw = enc.encode(entry.data);
		const packed = new Uint8Array(deflateRawSync(raw));
		const local = new Uint8Array(30 + name.length + packed.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(8, 8, true);
		lv.setUint32(18, packed.length, true);
		lv.setUint32(22, raw.length, true);
		lv.setUint16(26, name.length, true);
		local.set(name, 30);
		local.set(packed, 30 + name.length);
		locals.push(local);
		const central = new Uint8Array(46 + name.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, 8, true);
		cv.setUint32(20, packed.length, true);
		cv.setUint32(24, raw.length, true);
		cv.setUint16(28, name.length, true);
		cv.setUint32(42, offset, true);
		central.set(name, 46);
		centrals.push(central);
		offset += local.length;
	}
	const size = centrals.reduce((sum, part) => sum + part.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, size, true);
	ev.setUint32(16, offset, true);
	return Buffer.concat([...locals, ...centrals, end]);
}

/** The files of a zip that the app wrote, by name: each stands whole after its own header. */
function unzip(bytes: Uint8Array): Map<string, string> {
	const files = new Map<string, string>();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dec = new TextDecoder();
	let at = 0;
	while (at + 30 <= bytes.length && view.getUint32(at, true) === 0x04034b50) {
		const packed = view.getUint32(at + 18, true);
		const nameLength = view.getUint16(at + 26, true);
		const from = at + 30 + nameLength + view.getUint16(at + 28, true);
		files.set(dec.decode(bytes.subarray(at + 30, at + 30 + nameLength)), dec.decode(inflateRawSync(bytes.subarray(from, from + packed))));
		at = from + packed;
	}
	return files;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const documentXml = (body: string) => `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`;
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const run = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${inner}</w:p>`;
/** The Markdown of a document with this body. */
const read = (body: string) => parseDocxToMarkdown(zip([{ name: "word/document.xml", data: documentXml(body) }]), "Sample.docx").markdown;
/** The Markdown of one paragraph that says `text`. */
const readText = (text: string) => read(para(run(xml(text))));

const unhtml = (html: string) => html.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
/** What the renderer of the app makes of this Markdown: the text it shows, and where each link in it goes. */
function shown(markdown: string): { text: string; links: string[]; html: string } {
	const html = marked.parse(markdown, { gfm: true }) as string;
	return {
		text: unhtml(html.replace(/<[^>]+>/g, "")).trim(),
		links: [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => unhtml(m[1]!)),
		html,
	};
}

// ---------------------------------------------------------------------------------------------------------------
// B11-6. An address that the document has in angle brackets
// ---------------------------------------------------------------------------------------------------------------

describe("B11-6 Word import: an address in angle brackets is a link to that address", () => {
	// `<https://support.docs.example>` was written `\<https://support.docs.example>`: the `<` is text then, and the
	// bare address after it takes the `>` for its last character, so the link went to `https://…example%3E`.
	test("the link goes to the address, and the brackets are shown as the document has them", () => {
		const cases: [string, string, string[]][] = [
			["<https://support.docs.example>", "\\<<https://support.docs.example>>", ["https://support.docs.example"]],
			["Contact <https://support.docs.example> today", "Contact \\<<https://support.docs.example>> today", ["https://support.docs.example"]],
			["<ftp://files.docs.example/x_y>", "\\<<ftp://files.docs.example/x_y>>", ["ftp://files.docs.example/x_y"]],
			["<HTTPS://DOCS.EXAMPLE/x>", "\\<<HTTPS://DOCS.EXAMPLE/x>>", ["HTTPS://DOCS.EXAMPLE/x"]],
			["<https://docs.example/q?a=1&b=2#frag>!", "\\<<https://docs.example/q?a=1&b=2#frag>>!", ["https://docs.example/q?a=1&b=2#frag"]],
			// With a sign in it, which was right before and is as it was.
			["<https://docs.example/a*b> and *more*", "\\<<https://docs.example/a*b>> and \\*more\\*", ["https://docs.example/a*b"]],
			// Two of them, and one in round brackets.
			["<https://docs.example/a>, <https://docs.example/b>", "\\<<https://docs.example/a>>, \\<<https://docs.example/b>>", ["https://docs.example/a", "https://docs.example/b"]],
			["(<https://docs.example/a>)", "(\\<<https://docs.example/a>>)", ["https://docs.example/a"]],
			// The `>` need not close a `<` that stands straight before the address: a bare address takes any `>`.
			["<URL:https://docs.example/a>", "\\<URL:<https://docs.example/a>>", ["https://docs.example/a"]],
			['<img src="https://docs.example/x.png">', '\\<img src="<https://docs.example/x.png>">', ["https://docs.example/x.png"]],
			["see https://docs.example/a>b", "see <https://docs.example/a>>b", ["https://docs.example/a"]],
			["<<https://docs.example>>", "<\\<<https://docs.example>>>", ["https://docs.example"]],
		];
		for (const [text, markdown, links] of cases) {
			const got = readText(text);
			const seen = shown(got);
			expect([text, got, seen.links, seen.text]).toEqual([text, markdown, links, text]);
		}
	});

	test("what stands after the address is not taken into it: a full stop, more text, the end of a cell", () => {
		const sentence = shown(readText("See <https://a.docs.example>."));
		expect(sentence.html.trim()).toBe('<p>See &lt;<a href="https://a.docs.example">https://a.docs.example</a>&gt;.</p>');
		const more = shown(readText("Write to <https://a.docs.example>and wait"));
		expect([more.links, more.text]).toEqual([["https://a.docs.example"], "Write to <https://a.docs.example>and wait"]);
		// A heading, a run in bold, and the cells of a table: a pipe in the address stays in its cell and in the link.
		expect(read(para(run(xml("Read <https://docs.example/a> first")), `<w:outlineLvl w:val="0"/>`))).toBe("# Read \\<<https://docs.example/a>> first");
		expect(read(para(run(xml("<https://docs.example/a>"), "<w:b/>")))).toBe("**\\<<https://docs.example/a>>**");
		const cell = (text: string) => `<w:tc>${para(run(xml(text)))}</w:tc>`;
		const table = read(`<w:tbl><w:tr>${cell("See <https://docs.example/a>.")}${cell("<https://docs.example/a|b>")}${cell("<lab@docs.example>")}</w:tr></w:tbl>`);
		expect(table).toBe("| See \\<<https://docs.example/a>>. | \\<<https://docs.example/a\\|b>> | \\<lab@docs.example> |\n| --- | --- | --- |");
		const html = marked.parse(table, { gfm: true }) as string;
		expect([...html.matchAll(/<th>(.*?)<\/th>/g)].map((m) => unhtml(m[1]!.replace(/<[^>]+>/g, "")))).toEqual(["See <https://docs.example/a>.", "<https://docs.example/a|b>", "<lab@docs.example>"]);
		expect(shown(table).links).toEqual(["https://docs.example/a", "https://docs.example/a%7Cb", "mailto:lab@docs.example"]);
		// The test that was there for an address in a cell, as it was: the brackets end before a backslash.
		const withBackslash = read(`<w:tbl><w:tr>${cell("https://docs.example/a*b\\|c")}</w:tr></w:tbl>`);
		expect(withBackslash).toBe("| <https://docs.example/a*b>\\\\\\|c |\n| --- |");
		expect(shown(withBackslash).links).toEqual(["https://docs.example/a*b"]);
	});

	test("a mail address in angle brackets is a link to it, `www.` with a `>` after it is text, and what is no address stays text", () => {
		const mail = shown(readText("mail <lab@docs.example> now"));
		expect([mail.links, mail.text]).toEqual([["mailto:lab@docs.example"], "mail <lab@docs.example> now"]);
		// No scheme, so no angle brackets can hold it: a backslash before its dot, as where a sign follows it.
		expect(readText("<www.docs.example>")).toBe("\\<www\\.docs.example>");
		expect(shown(readText("<www.docs.example>"))).toMatchObject({ links: [], text: "<www.docs.example>" });
		expect(readText("<not a url>")).toBe("\\<not a url>");
		expect(shown(readText("<not a url>"))).toMatchObject({ links: [], text: "<not a url>" });
		// An address cut short by a space ends there, as it did.
		const spaced = shown(readText("<https://docs.example/x y>"));
		expect([spaced.links, spaced.text]).toEqual([["https://docs.example/x"], "<https://docs.example/x y>"]);
	});

	test("an address with no `>` in it is written as it was", () => {
		const cases: [string, string][] = [
			["See https://docs.example/a_b?x=1&y=2. Also www.docs.example.", "See https://docs.example/a_b?x=1&y=2. Also www.docs.example."],
			["a > b, then https://docs.example/a_b and x -> www.docs.example", "a > b, then https://docs.example/a_b and x -> www.docs.example"],
			["at https://docs.example/_private/*x* here", "at <https://docs.example/_private/*x>\\* here"],
			["https://docs.example/a<b>", "<https://docs.example/a>\\<b>"],
			["www.docs.example/_a", "www\\.docs.example/\\_a"],
			["<https://docs.example", "\\<https://docs.example"],
			["a > b and 5 > 3", "a > b and 5 > 3"],
		];
		for (const [text, markdown] of cases) expect([text, readText(text)]).toEqual([text, markdown]);
	});

	// Texts of addresses, angle brackets and what stands around them, through the reader and the renderer: the text
	// is shown as it was written, and no link goes on past a `>`. Of these 600, 12 had such a link.
	test("six hundred texts of addresses and angle brackets: each is shown as written, and no link takes a `>`", () => {
		let seed = 5150;
		const rnd = (n: number) => {
			seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
			return (seed >>> 8) % n;
		};
		const bits = ["<", "<", ">", ">", "https://a.docs.example", "https://a.docs.example/x", "http://b.docs.example/y_z", "ftp://f.docs.example/q", "www.c.docs.example", "https://a.docs.example/a*b", "/p", "?q=1", ".", ",", ")", "(", " ", " ", " ", "see", "word", "*", "_", '"', "'", "!", "URL:", "lab@docs.example", "<b>", "|", "\\", "#x", "="];
		const wrong: string[] = [];
		for (let texts = 0; texts < 600; ) {
			let text = "";
			for (let i = 1 + rnd(7); i > 0; i--) text += bits[rnd(bits.length)];
			text = text.replace(/\s+/g, " ").trim();
			if (!text) continue;
			texts++;
			const inCell = texts % 3 === 0;
			const markdown = inCell ? read(`<w:tbl><w:tr><w:tc>${para(run(xml(text)))}</w:tc></w:tr></w:tbl>`) : readText(text);
			const seen = shown(markdown);
			if (seen.text.replace(/\s+/g, "") !== text.replace(/\s+/g, "") || seen.links.some((link) => /%3E|>/i.test(link))) wrong.push(JSON.stringify({ text, markdown, html: seen.html }));
		}
		expect(wrong.slice(0, 3)).toEqual([]);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// B11-4. A text of nothing but signs
// ---------------------------------------------------------------------------------------------------------------

describe("B11-4 Word import: a text of signs is read in memory in proportion to it", () => {
	// A file of 2 KB that holds two million `*` took 260 MB to read, some 107 bytes a character: a string was joined
	// on for every sign, from a list of where the signs stood. It takes some 10 bytes a character now. Measured in a
	// process of its own, where nothing else has used memory before. macOS counts memory in another way: there the text is
	// asked and the amount is not.
	test("two million signs take a fraction of the memory they took", () => {
		const script = join(base, "signs.ts");
		writeFileSync(
			script,
			`import { deflateRawSync } from "node:zlib";
const { parseDocxToMarkdown } = await import(process.argv[2]);
const chars = 2_000_000;
const enc = new TextEncoder();
const name = enc.encode("word/document.xml");
const raw = enc.encode('<w:document ${W}><w:body><w:p><w:r><w:t>' + "*".repeat(chars) + "</w:t></w:r></w:p></w:body></w:document>");
const packed = new Uint8Array(deflateRawSync(raw));
const local = new Uint8Array(30 + name.length + packed.length);
const lv = new DataView(local.buffer);
lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, packed.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, name.length, true);
local.set(name, 30); local.set(packed, 30 + name.length);
const central = new Uint8Array(46 + name.length);
const cv = new DataView(central.buffer);
cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, packed.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, name.length, true);
central.set(name, 46);
const end = new Uint8Array(22);
const ev = new DataView(end.buffer);
ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true); ev.setUint32(12, central.length, true); ev.setUint32(16, local.length, true);
const bytes = Buffer.concat([local, central, end]);
Bun.gc(true);
const before = process.memoryUsage().rss;
const markdown = parseDocxToMarkdown(bytes, "Signs.docx").markdown;
const after = process.memoryUsage().rss;
console.log(JSON.stringify({ file: bytes.length, length: markdown.length, first: markdown.slice(0, 6), bytesEach: (after - before) / chars }));
`,
		);
		const state = join(base, "state");
		const ran = Bun.spawnSync([process.execPath, "--no-install", script, resolve(import.meta.dir, "../src/bun/docx.ts")], {
			env: { ...process.env, XDG_CONFIG_HOME: join(state, "config"), XDG_DATA_HOME: join(state, "data"), XDG_STATE_HOME: join(state, "state") },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(ran.stderr.toString()).toBe("");
		const told = JSON.parse(ran.stdout.toString()) as { file: number; length: number; first: string; bytesEach: number };
		expect(told.file).toBeLessThan(4000);
		expect([told.length, told.first]).toEqual([4_000_000, "\\*\\*\\*"]);
		// Some 10 now and 107 before, on the machine this was written on: the limit stands well clear of both.
		if (process.platform !== "darwin") expect(told.bytesEach).toBeLessThan(40);
	}, 60_000);

	// What is written is made a string in blocks of 4,096 characters: texts that end at, before and after the edge of
	// a block, and addresses and signs that stand across one, come out as they always did.
	test("long texts come out as they did, whatever stands at the edge of a block", () => {
		for (const length of [1, 2047, 2048, 2049, 4095, 4096, 4097, 8191, 8192, 8193, 30_000]) {
			expect([length, readText("*".repeat(length)) === "\\*".repeat(length)]).toEqual([length, true]);
			// A backslash before a backslash is an escape, and so is the last one, before nothing.
			expect([length, readText("\\".repeat(length)) === "\\\\".repeat(length)]).toEqual([length, true]);
			expect([length, readText(`${"a".repeat(length)}*`) === `${"a".repeat(length)}\\*`]).toEqual([length, true]);
			// Characters of two bytes each, and a `_` that stands beside a space (between two letters it is left alone).
			expect([length, readText("_ 试".repeat(length)) === "\\_ 试".repeat(length)]).toEqual([length, true]);
			expect([length, readText("试_".repeat(length)) === `${"试_".repeat(length - 1)}试\\_`]).toEqual([length, true]);
		}
		for (let lead = 4070; lead < 4100; lead++) {
			const start = "a".repeat(lead);
			expect([lead, readText(`${start} https://docs.example/a_b* c`) === `${start} <https://docs.example/a_b>\\* c`]).toEqual([lead, true]);
			expect([lead, readText(`${start} www.docs.example/_a [x]`) === `${start} www\\.docs.example/\\_a \\[x\\]`]).toEqual([lead, true]);
			expect([lead, readText(`${start} \\https://docs.example/*x*`) === `${start} \\\\<https://docs.example/*x>\\*`]).toEqual([lead, true]);
		}
		// Nothing to escape: the text itself.
		const plain = "The limit is 5 mg/kg at pH = 7.2, SAMPLE_ID kept. ".repeat(400).trim();
		expect(readText(plain)).toBe(plain);
	});

	test("a text of signs is read in the time of a text, not of each sign", () => {
		const markdown = readText("*_`[".repeat(250_000));
		expect(markdown.length).toBe(2_000_000);
		expect(markdown.startsWith("\\*\\_\\`\\[\\*")).toBe(true);
		expect(growth((n) => "*_`[".repeat(n * 40), readText, 4)).toBeLessThan(LINEAR);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// B11-11. A numbered list that the app wrote to Word
// ---------------------------------------------------------------------------------------------------------------

/** The Markdown that comes back from the Word file the app writes of this Markdown. */
const roundTrip = (markdown: string) => parseDocxToMarkdown(markdownToDocx({ title: "Method sheet", markdown, headerFooter: false }), "Method sheet.docx").markdown;

describe("B11-11 Word export: a numbered list is a numbered list of Word, and comes back as one", () => {
	// The number of an item was written as text, "1. first". The reader cannot tell that from a paragraph someone
	// began with "1." in Word, and gave both back as `1\. first`: a list sent out for review came back paragraphs.
	test("a list comes back a list, with the numbers the Markdown has", () => {
		expect(roundTrip("1. first\n2. second\n3. third")).toBe("1. first\n2. second\n3. third");
		expect(roundTrip("Steps:\n\n1. first\n2. second\n\nThen:\n\n5. fifth\n6. sixth")).toBe("Steps:\n\n1. first\n2. second\n\nThen:\n\n5. fifth\n6. sixth");
		// Numbers as the file has them, not as Word would count on: each written `1.`, one left out, one from nought.
		expect(roundTrip("1. one\n1. one again\n1. and again")).toBe("1. one\n1. one again\n1. and again");
		expect(roundTrip("1. one\n2. two\n4. four\n5. five")).toBe("1. one\n2. two\n4. four\n5. five");
		expect(roundTrip("0. nought\n1. one")).toBe("0. nought\n1. one");
		// A list under an item, begun where the file begins it, and begun again under the next item.
		expect(roundTrip("1. first\n   1. under it\n   2. under it too\n2. second\n   1. under the second")).toBe("1. first\n   1. under it\n   2. under it too\n2. second\n   1. under the second");
		// From three it is a list only after an empty line: without one, a page reads it as words of the line above.
		expect(roundTrip("1. first\n\n   3. from three\n   4. four\n2. second")).toBe("1. first\n\n   3. from three\n   4. four\n2. second");
		// A bullet between two items does not send the count back to one.
		expect(roundTrip("1. first\n   - a bullet\n2. second")).toBe("1. first\n   - a bullet\n2. second");
		// The text of an item is text still: what looks like a list in it is not one.
		expect(roundTrip("1. 2. not an inner list\n2. a * b and **bold**")).toBe("1. 2\\. not an inner list\n2. a \\* b and **bold**");
		// A quote keeps its numbers too.
		expect(roundTrip("> 1. quoted first\n> 2. quoted second")).toBe("1. quoted first\n2. quoted second");
	});

	test("the numbers are Word's own, each list counted by itself, and a file with no list has no numbering", () => {
		const files = unzip(markdownToDocx({ title: "Method sheet", markdown: "1. first\n2. second\n   3. under it\n\nBetween.\n\n7. seventh\n8. eighth", headerFooter: false }));
		const body = files.get("word/document.xml")!;
		// No number is written as text, and each item says which list it is of and how deep.
		expect(body).not.toMatch(/>\d+\. /);
		expect([...body.matchAll(/<w:numPr><w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/g)].map((m) => `${m[2]}:${m[1]}`)).toEqual(["1:0", "1:0", "1:1", "2:0", "2:0"]);
		expect(body).toContain(`<w:t xml:space="preserve">first</w:t>`);
		// The indent of an item is what it was.
		expect(body).toContain(`<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:ind w:left="720" w:hanging="280"/><w:spacing w:before="20" w:after="40"/>`);
		// Each list has its own description, which says where each depth begins: 1 and 3, and 7.
		const numbering = files.get("word/numbering.xml")!;
		const starts = [...numbering.matchAll(/<w:abstractNum w:abstractNumId="(\d+)">(.*?)<\/w:abstractNum>/g)].map((m) => [...m[2]!.matchAll(/<w:start w:val="(\d+)"\/>/g)].map((s) => Number(s[1])).slice(0, 2));
		expect(starts).toEqual([
			[1, 3],
			[7, 1],
		]);
		expect([...numbering.matchAll(/<w:num w:numId="(\d+)"><w:abstractNumId w:val="(\d+)"\/><\/w:num>/g)].map((m) => `${m[1]}>${m[2]}`)).toEqual(["1>0", "2>1"]);
		expect(numbering).toContain(`<w:numFmt w:val="decimal"/><w:suff w:val="space"/><w:lvlText w:val="%1."/>`);
		// The part is named where Word looks for it.
		expect(files.get("[Content_Types].xml")).toContain(`<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>`);
		expect(files.get("word/_rels/document.xml.rels")).toMatch(/Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/numbering" Target="numbering\.xml"/);
		// The number of a quoted item is in the colour of the quote, as it was when it was text.
		const quoted = unzip(markdownToDocx({ title: "Method sheet", markdown: "> 1. quoted", headerFooter: false })).get("word/document.xml")!;
		expect(quoted).toMatch(/<w:numPr>.*?<\/w:numPr><w:pBdr>.*?<w:spacing w:before="20" w:after="40"\/><w:rPr><w:color w:val="475569"\/><\/w:rPr><\/w:pPr>/);

		const none = unzip(markdownToDocx({ title: "Method sheet", markdown: "- a bullet\n- [ ] a task\n\nA paragraph.", headerFooter: false }));
		expect(none.has("word/numbering.xml")).toBe(false);
		expect(none.get("[Content_Types].xml")).not.toContain("numbering");
		expect(none.get("word/_rels/document.xml.rels")).not.toContain("numbering");
	});

	test("where Word or the reader cannot keep a number it stays text, as it was", () => {
		// A number Word does not write so, and one it cannot start a list at.
		const odd = unzip(markdownToDocx({ title: "Method sheet", markdown: "007. an agent\n\n40000. a large number", headerFooter: false }));
		expect(odd.has("word/numbering.xml")).toBe(false);
		expect(odd.get("word/document.xml")).toContain(`<w:t xml:space="preserve">007. an agent</w:t>`);
		expect(odd.get("word/document.xml")).toContain(`<w:t xml:space="preserve">40000. a large number</w:t>`);
		// A file is given 2,000 lists and no more. Here every item is written `1.` and so is a list of its own: the
		// items after the 2,000th are written as they all were, with the number as text.
		const many = unzip(markdownToDocx({ title: "Method sheet", markdown: Array.from({ length: 2003 }, (_, at) => `1. step ${at + 1}`).join("\n"), headerFooter: false }));
		expect(many.get("word/numbering.xml")!.match(/<w:num /g)).toHaveLength(2000);
		expect(many.get("word/document.xml")!.match(/<w:numPr>/g)).toHaveLength(2000);
		expect(many.get("word/document.xml")).toContain(`<w:t xml:space="preserve">step 2000</w:t>`);
		expect(many.get("word/document.xml")).toContain(`<w:t xml:space="preserve">1. step 2001</w:t>`);
	});

	test("code and callouts that the app wrote come back as they were, and a table of one cell is a table", () => {
		const code = ["```sql", "SELECT WELL,", "\tDEPTH", "", "", "  FROM WELLS -- <all> `x` | *y* ", "```"];
		const callout = ["> [!warning] Mind the *step* of W_01", "> 1. Read the gauge", "> 2. Write it **down**", ">    - in ink", ">", "> ```", "> a  b", ">", ">   c", "> ```", ">", "> | Well | Depth |", "> | --- | --- |", "> | W-01 | 12.5 |", ">", "> > [!tip]", "> > Within it."];
		const all = ["Before.", "", ...code, "", ...callout, "", "> [!note]", "> No title.", "", "````md", "```", "x", "```", "````", "", "```", "", "```", "", "After."].join("\n");
		expect(roundTrip(all).split("\n")).toEqual(all.split("\n"));
		// Word gives the lines of one paragraph when a person writes on in it, and keeps the style on the first of them.
		const box = (name: string, paragraphs: string) => {
			const styles = `<w:styles ${W}><w:style w:type="paragraph" w:customStyle="1" w:styleId="a1"><w:name w:val="${name}"/></w:style></w:styles>`;
			return parseDocxToMarkdown(zip([{ name: "word/document.xml", data: documentXml(`<w:tbl><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>`) }, { name: "word/styles.xml", data: styles }]), "round.docx").markdown;
		};
		const styled = `<w:pStyle w:val="a1"/>`;
		expect(box("SSL Studio Code ssl", para(run("  nDepth := 12;"), styled) + para(run("nNext := 7;")))).toBe("```ssl\n  nDepth := 12;\nnNext := 7;\n```");
		// Any other style, and words that somebody has struck out in it, make it the table that it is in Word.
		expect(box("Code sheet", para(run("  nDepth := 12;"), styled))).toBe("| nDepth := 12; |\n| --- |");
		const struck = `<w:del><w:r><w:delText>old</w:delText></w:r></w:del>`;
		const added = `<w:ins>${run("  RETURN")}</w:ins>`;
		expect(box("SSL Studio Code ssl", para(`${run("new")}${struck}`, styled))).toBe("| new~~old~~ |\n| --- |");
		expect(box("SSL Studio Code ssl", para(run("nDepth := 12;"), styled) + para(added))).toBe("| nDepth := 12;<br>==RETURN== |\n| --- |");
		// So does a table that somebody has put into the code.
		expect(box("SSL Studio Code ssl", para(run("nDepth := 12;"), styled) + `<w:tbl><w:tr><w:tc>${para(run("W-01"))}</w:tc></w:tr></w:tbl>` + para(run("nNext := 7;")))).toBe("| nDepth := 12;<br>W-01<br>nNext := 7; |\n| --- |");
		// Lines that are ended with Shift+Enter are lines, one of nothing but blanks keeps them, and a tab is one.
		expect(box("SSL Studio Code", para(`${run("IF")}<w:r><w:br/><w:tab/></w:r>${run("x")}`, styled) + para(run("   ")) + para(run(" ")) + para(run("ENDIF")))).toBe("```\nIF\n\tx\n   \n\nENDIF\n```");
	});

	test("a callout comes back with the kind it was written with, and with no title that it had not", () => {
		expect(roundTrip("> [!WARNING]\n> The bank is wet.")).toBe("> [!warning]\n> The bank is wet.");
		expect(roundTrip("> [!Tip] Warning\n> The bank is wet.")).toBe("> [!tip] Warning\n> The bank is wet.");
	});

	test("a callout that folds, code in c# and .net and the side of a table's columns come back from Word", () => {
		const callouts = ["> [!warning]- Mind the step", "> The bank is wet.", ">", "> > [!tip]+", "> > Go round by the weir.", "", "> [!note] Folded", "> This one does not fold."];
		const code = ["```c#", "var level = 12.5m; // at W-01", "```", "", "```.net", "level", "```", "", "```c", "x", "```"];
		const tables = ["| Well | Depth | Dug | Note |", "| :--- | ---: | :---: | --- |", "| W-01 | 12.5 | 1987 | dry |", "| W-02 | 7 |  | |".replace("| |", "|  |"), "", "| Gauge | Level |", "| ---: | --- |"];
		const all = [...callouts, "", ...code, "", ...tables].join("\n");
		expect(roundTrip(all).split("\n")).toEqual(all.split("\n"));
		// What stands behind the language is not a part of its name.
		expect(roundTrip("~~~C#{1,3} title=\"level\"\nx\n~~~")).toBe("```c#\nx\n```");
		// In Word a heading often stands in the middle and its column does not, and a change nobody has accepted is not how it stands.
		const cell = (words: string, side = "", was = "") => `<w:tc>${para(run(words), `${side && `<w:jc w:val="${side}"/>`}${was && `<w:pPrChange w:id="1"><w:pPr><w:jc w:val="${was}"/></w:pPr></w:pPrChange>`}`)}</w:tc>`;
		const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
		const table = `<w:tbl>${row(cell("Well", "center"), cell("Depth", "center"), cell("Dug", "center"), cell("Note", "center"))}${row(cell("W-01", "", "right"), cell("12.5", "end"), cell("1987", "center"), cell("dry", "start"))}${row(cell("W-02"), cell("7", "right"), cell("1991"), cell("wet", "left"))}</w:tbl>`;
		expect(parseDocxToMarkdown(zip([{ name: "word/document.xml", data: documentXml(table) }]), "wells.docx").markdown.split("\n")[1]).toBe("| --- | ---: | --- | :--- |");
	});

	test("a column that a program wrote at the left as it writes every paragraph has no side of its own, and the others keep theirs", () => {
		const files = unzip(markdownToDocx({ title: "Round", markdown: "Read at noon.\n\n| Well | Depth | Dug | Note |\n| :--- | ---: | :---: | --- |\n| W-01 | 12.5 | 1987 | dry |\n| W-02 | 7 |  | wet |", headerFooter: false }));
		const read = (body: string) => parseDocxToMarkdown(zip([...files].map(([name, data]) => ({ name, data: name === "word/document.xml" ? body : data }))), "round.docx").markdown.split("\n").find((line) => /^\| :?-/.test(line));
		// As LibreOffice saves it again.
		const sided = files.get("word/document.xml")!.replace(/<w:p>(<w:pPr>)?(.*?)(?=<\/w:p>)/gs, (all, pPr: string | undefined, rest: string) => (/<w:jc /.test(all) ? all : pPr ? `<w:p><w:pPr>${rest.replace("</w:pPr>", '<w:jc w:val="left"/></w:pPr>')}` : `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${rest}`));
		expect(sided.match(/<w:p[ >]/g)!.length).toBe(sided.match(/<w:jc [^>]*\/><\/w:pPr>/g)!.length);
		expect(read(sided)).toBe("| --- | ---: | :---: | --- |");
		// One paragraph that says nothing, and the side was chosen.
		expect(read(sided.replace(/(<w:p>)<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>/s, "$1"))).toBe("| :--- | ---: | :---: | :--- |");
	});

	test("a picture and a comment that somebody has put into code or into the title of a callout in Word stand right behind it", () => {
		const files = unzip(markdownToDocx({ title: "Method sheet", markdown: "```sql\nSELECT WELL\nFROM WELLS\nORDER BY 1\n```\n\n> [!note] High water\n> Read it *twice*.", headerFooter: false }));
		const drawing = `<w:r><w:drawing><a:blip r:embed="rIdP"/></w:drawing></w:r>`;
		const comment = (id: number) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
		const put = (name: string, ...changes: [string, string][]) => {
			let data = files.get(name)!;
			for (const [was, now] of changes) {
				expect(data.split(was)).toHaveLength(2);
				data = data.replace(was, () => now);
			}
			files.set(name, data);
		};
		const line = (text: string) => `${text}</w:t></w:r>`;
		put(
			"word/document.xml",
			// The first line is two now, so what was the second is the third.
			[line("SELECT WELL"), `${line("SELECT WELL,")}<w:r><w:br/></w:r>${run("  DEPTH")}`],
			[`${line("FROM WELLS")}</w:p>`, `${line("FROM WELLS")}${comment(0)}</w:p>${para(drawing)}`],
			[line("ORDER BY 1"), `${line("ORDER BY 1")}<w:r><w:footnoteReference w:id="7"/></w:r>`],
			[line("High water"), `${line("High water")}${comment(1)}${drawing}`],
		);
		put("word/_rels/document.xml.rels", ["</Relationships>", `<Relationship Id="rIdP" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gauge.png"/></Relationships>`]);
		files.set("word/media/gauge.png", "a picture");
		files.set("word/comments.xml", `<w:comments ${W}>${["Also the dry ones?", "How high?"].map((text, id) => `<w:comment w:id="${id}" w:author="Sam">${para(run(text))}</w:comment>`).join("")}</w:comments>`);
		files.set("word/footnotes.xml", `<w:footnotes ${W}><w:footnote w:id="7">${para(run("By number,"))}${para("")}${para(`<w:r>${"<w:br/>".repeat(3)}</w:r>${run("not by depth.")}`)}${para(`${run("Always")}<w:r>${"<w:br/>".repeat(3)}</w:r>${run("so.")}`)}</w:footnote></w:footnotes>`);
		const { markdown, images } = parseDocxToMarkdown(zip([...files].map(([name, data]) => ({ name, data }))), "round.docx");
		expect(images.map(({ name }) => name)).toEqual(["gauge.png"]);
		expect(markdown.split("\n")).toEqual([
			...["```sql", "SELECT WELL,", "  DEPTH", "FROM WELLS", "ORDER BY 1", "```", ""],
			...["Line 3: [^comment-0]", "", "{{DOCX_IMG:gauge.png}}", "", "Line 4: [^7]", ""],
			...["> [!note] High water", "> [^comment-1] {{DOCX_IMG:gauge.png}}", ">", "> Read it *twice*.", ""],
			...["[^7]: By number, not by depth. Always so.", "[^comment-0]: [QA Comment — Sam]: Also the dry ones?", "[^comment-1]: [QA Comment — Sam]: How high?"],
		]);
	});

	test("a column that is aligned right or centred is so in Word, its head as well", () => {
		const sides = (markdown: string) => {
			const body = unzip(markdownToDocx({ title: "Method sheet", markdown, headerFooter: false })).get("word/document.xml")!;
			return [...body.matchAll(/<w:tc>.*?<\/w:tc>/gs)].map(([cell]) => `${/<w:t(?: [^>]*)?>([^<]*)/.exec(cell)?.[1]}:${[...cell.matchAll(/<w:jc w:val="(\w+)"\/>/g)].map(([, side]) => side)}`);
		};
		expect(sides("| Well | Name | Depth | Dug |\n| :--- | --- | ---: | :-: |\n| W-01 | Mill Lane | 12.5 | yes |\n| W-02 | Quarry | 8 | no |")).toEqual(["Well:left", "Name:", "Depth:right", "Dug:center", "W-01:left", "Mill Lane:", "12.5:right", "yes:center", "W-02:left", "Quarry:", "8:right", "no:center"]);
		// With no bars at the ends of a row, and set in.
		expect(sides("  Well | Depth\n  --- | -:\n  W-01 | 12.5")).toEqual(["Well:", "Depth:right", "W-01:", "12.5:right"]);
	});

	// The other half of the rule, which the fix must not weaken: what someone typed in Word is text.
	test("a paragraph typed in Word that only looks like a list item or a tag comes back as text", () => {
		expect(readText("1. Not a list item")).toBe("1\\. Not a list item");
		expect(readText("#notatag and 12) twelfth")).toBe("\\#notatag and 12) twelfth");
		// Beside a list that Word numbers, in one document: the list is a list, the typed paragraph is text.
		const numbering = `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
		const listed = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`;
		const both = parseDocxToMarkdown(
			zip([
				{ name: "word/document.xml", data: documentXml(para(run("first"), listed) + para(run("second"), listed) + para(run("3. typed by hand")) + para(run("#typed"))) },
				{ name: "word/numbering.xml", data: numbering },
			]),
			"Sample.docx",
		).markdown;
		expect(both).toBe("1. first\n2. second\n\n3\\. typed by hand\n\n\\#typed");
	});
});

// ---------------------------------------------------------------------------------------------------------------
// Lists: what stands under an item is under it for whoever reads the Markdown, too
// ---------------------------------------------------------------------------------------------------------------

/** The lists of a text as a page reads them: "1 Gauge (- Staff, - Time), 2 Well" has two points under its first step. */
function onPage(text: string): string {
	const lists = (tokens: readonly Token[]): string =>
		tokens
			.filter((token): token is Tokens.List => token.type === "list")
			.map((list) =>
				list.items
					.map((item, at) => {
						const words = item.tokens.find((each) => each.type === "text" || each.type === "paragraph")?.raw.trim() ?? "";
						const under = lists(item.tokens);
						return `${list.ordered ? Number(list.start) + at : "-"} ${words}${under ? ` (${under})` : ""}`;
					})
					.join(", "),
			)
			.join(" | ");
	return lists(marked.lexer(text));
}

/** The items of a text as the editor reads them, each with its depth. */
function inEditor(text: string): string[] {
	const found: string[] = [];
	let depth = -1;
	parser.configure(GFM).parse(text).iterate({
		enter: (node) => {
			if (node.name === "ListItem") found.push(`${++depth} ${text.slice(node.from, node.to).split("\n")[0]!.replace(/^(?:[-*+]|\d+\.)\s+/, "")}`);
		},
		leave: (node) => {
			if (node.name === "ListItem") depth--;
		},
	});
	return found;
}

describe("Word import: what stands under a step is under it", () => {
	/** A Word file of these items. Its first numbering has steps, points under them and steps under those; its second has points, and under them steps from three. */
	const wordFile = (items: readonly (readonly [level: number, words: string, numbering?: number])[], start = 1): string => {
		const level = (at: number, format: string, from = 1) => `<w:lvl w:ilvl="${at}"><w:start w:val="${from}"/><w:numFmt w:val="${format}"/></w:lvl>`;
		const kinds = [level(0, "decimal", start) + level(1, "bullet") + level(2, "decimal"), level(0, "bullet") + level(1, "decimal", 3)];
		const numbering = `<w:numbering ${W}>${kinds.map((levels, at) => `<w:abstractNum w:abstractNumId="${at}">${levels}</w:abstractNum>`).join("")}${kinds.map((_, at) => `<w:num w:numId="${at + 1}"><w:abstractNumId w:val="${at}"/></w:num>`).join("")}</w:numbering>`;
		const body = items.map(([at, words, list = 1]) => para(run(words), `<w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${list}"/></w:numPr>`)).join("");
		return parseDocxToMarkdown(zip([{ name: "word/document.xml", data: documentXml(body) }, { name: "word/numbering.xml", data: numbering }]), "Rounds.docx").markdown;
	};

	test("points under a numbered step are its own, and the steps stay one list", () => {
		const text = wordFile([
			[0, "Gauge"],
			[1, "Staff"],
			[1, "Time"],
			[0, "Well"],
			[1, "Tape"],
			[2, "Wet the end"],
			[2, "Read it at the rim"],
			[0, "Home"],
		]);
		expect(text).toBe("1. Gauge\n   - Staff\n   - Time\n2. Well\n   - Tape\n     1. Wet the end\n     2. Read it at the rim\n3. Home");
		expect(onPage(text)).toBe("1 Gauge (- Staff, - Time), 2 Well (- Tape (1 Wet the end, 2 Read it at the rim)), 3 Home");
		expect(inEditor(text)).toEqual(["0 Gauge", "1 Staff", "1 Time", "0 Well", "1 Tape", "2 Wet the end", "2 Read it at the rim", "0 Home"]);
	});

	test("under a step of two digits they are a blank further in", () => {
		const text = wordFile([[0, "Rain station"], [1, "Empty it"], [0, "Snow course"], [1, "Weigh the core"]], 9);
		expect(text).toBe("9. Rain station\n   - Empty it\n10. Snow course\n    - Weigh the core");
		expect(onPage(text)).toBe("9 Rain station (- Empty it), 10 Snow course (- Weigh the core)");
	});

	test("a depth with nothing above it is no code, and steps from three are no words of the item above", () => {
		// In Word an item may stand two depths under the one above it, and the first one at any depth.
		expect(wordFile([[2, "Deep at once"], [0, "Gauge"], [2, "Two under it"]])).toBe("1. Deep at once\n1. Gauge\n   1. Two under it");
		const text = wordFile([[0, "Wells", 2], [1, "The third", 2], [1, "The fourth", 2]]);
		expect(onPage(text)).toBe("- Wells (3 The third, 4 The fourth)");
		expect(inEditor(text)).toEqual(["0 Wells", "1 The third", "1 The fourth"]);
	});
});

describe("Word import: a list has the numbers that Word shows", () => {
	/** A level of a list: its format, what it begins with, how far in it stands, and more that is said of it. */
	const level = (at: number, format: string, { from = 1, left = 360 * (at + 1), more = "" } = {}) =>
		`<w:lvl w:ilvl="${at}"><w:start w:val="${from}"/><w:numFmt w:val="${format}"/>${more}<w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl>`;
	const list = (id: number, levels: string) => `<w:abstractNum w:abstractNumId="${id}">${levels}</w:abstractNum>`;
	const num = (id: number, of: number, more = "") => `<w:num w:numId="${id}"><w:abstractNumId w:val="${of}"/>${more}</w:num>`;
	const anew = (at: number, from = 1) => `<w:lvlOverride w:ilvl="${at}"><w:startOverride w:val="${from}"/></w:lvlOverride>`;
	const item = (words: string, numId: number, at = 0, more = "") => para(words && run(words), `<w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${numId}"/></w:numPr>${more}`);
	const styled = (words: string, style: string, more = "") => para(run(words), `<w:pStyle w:val="${style}"/>${more}`);
	const table = (...rows: string[]) => `<w:tbl>${rows.map((row) => `<w:tr><w:tc>${row}</w:tc></w:tr>`).join("")}</w:tbl>`;
	const word = (body: string, numbering: string, styles = "") =>
		parseDocxToMarkdown(
			zip([
				{ name: "word/document.xml", data: documentXml(body) },
				{ name: "word/numbering.xml", data: `<w:numbering ${W}>${numbering}</w:numbering>` },
				{ name: "word/styles.xml", data: `<w:styles ${W}>${styles}</w:styles>` },
			]),
			"Rounds.docx",
		).markdown;
	const steps = list(0, level(0, "decimal") + level(1, "decimal") + level(2, "bullet"));

	test("the steps go on after a paragraph, a table and a heading, and one with no words has its number too", () => {
		const text = word(
			item("Open the well", 1) + item("Lower the tape", 1) + para(run("Wait until it is still.")) + item("Read the tape", 1) + table(para(run("Tape")), para(run("30 m"))) + item("Close the well", 1) + para(run("Rain"), `<w:outlineLvl w:val="1"/>`) + item("", 1) + item("Empty the gauge", 1),
			steps + num(1, 0),
		);
		expect(text).toBe("1. Open the well\n2. Lower the tape\n\nWait until it is still.\n\n3. Read the tape\n\n| Tape |\n| --- |\n| 30 m |\n\n4. Close the well\n\n## Rain\n\n6. Empty the gauge");
		expect(onPage(text)).toBe("1 Open the well, 2 Lower the tape | 3 Read the tape | 4 Close the well | 6 Empty the gauge");
	});

	test("two numberings of one list count on from one another, and one that says it begins anew does, once", () => {
		const text = word(
			item("Gauge", 1) + item("Well", 2) + para(run("The next day.")) + item("Rain", 3) + item("Snow", 3) + para(run("At the office.")) + item("Note it", 3) + item("Send it", 1),
			steps + num(1, 0) + num(2, 0) + num(3, 0, anew(0)),
		);
		// By what is written: a page counts a list on by itself, whatever number its second item has.
		expect(text).toBe("1. Gauge\n2. Well\n\nThe next day.\n\n1. Rain\n2. Snow\n\nAt the office.\n\n3. Note it\n4. Send it");
	});

	test("a depth begins again under the next step, or goes on where the list says so", () => {
		const under = (more: string) => onPage(word(item("Gauge", 1) + item("Staff", 1, 1) + item("Time", 1, 1) + item("Well", 1) + item("Tape", 1, 1), list(0, level(0, "decimal") + level(1, "decimal", { more })) + num(1, 0)));
		expect(under("")).toBe("1 Gauge (1 Staff, 2 Time), 2 Well (1 Tape)");
		expect(under(`<w:lvlRestart w:val="0"/>`)).toBe("1 Gauge (1 Staff, 2 Time), 2 Well (3 Tape)");
	});

	test("what a paragraph was before a tracked change is not what it is", () => {
		const was = (more: string) => `<w:pPrChange w:id="9" w:author="A"><w:pPr>${more}</w:pPr></w:pPrChange>`;
		const point = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`;
		const text = word(item("Gauge", 1) + para(run("Words now."), was(point)) + item("Well", 1, 0, was(`<w:ind w:left="2000"/>`)), steps + num(1, 0));
		expect(text).toBe("1. Gauge\n\nWords now.\n\n2. Well");
	});

	test("a paragraph and a table between two points of a step are of that step, and one after its last point is not", () => {
		const text = word(item("Open", 1) + item("The lid", 1, 1) + para(run("Mind the wind.")) + table(para(run("Tool"))) + item("The lock", 1, 1) + para(run("Both are heavy.")) + item("Read", 1), steps + num(1, 0));
		expect(text).toBe("1. Open\n   1. The lid\n\n   Mind the wind.\n\n   | Tool |\n   | --- |\n\n   2. The lock\n\nBoth are heavy.\n\n2. Read");
		expect(onPage(text)).toBe("1 Open (1 The lid | 2 The lock) | 2 Read");
		// Points further in, after a list that has ended, are not of its last step, and nor is what stands before them.
		const after = word(item("Open", 1) + item("Read", 1) + para(run("What to take along:")) + item("Tape", 2) + item("Lamp", 2), steps + list(1, level(0, "bullet", { left: 720 })) + num(1, 0) + num(2, 1));
		expect(after).toBe("1. Open\n2. Read\n\nWhat to take along:\n\n- Tape\n- Lamp");
	});

	describe("a list of its own that stands further in is under the step above it", () => {
		const style = (id: string, name: string, more: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr>${more}</w:pPr></w:style>`;
		const numPr = (id: number) => `<w:numPr><w:numId w:val="${id}"/></w:numPr>`;
		const rounds = styled("Gauge", "ListNumber") + styled("Staff", "ListBullet2") + styled("Time", "ListBullet2") + styled("Well", "ListNumber") + styled("Tape", "ListNumber2");

		test("as Word's own styles have it, by the indent of the list or of the style", () => {
			const want = "1. Gauge\n   - Staff\n   - Time\n2. Well\n   1. Tape";
			const own = [list(0, level(0, "decimal")), list(1, level(0, "bullet", { left: 643 })), list(2, level(0, "decimal", { left: 643 })), num(1, 0), num(2, 1), num(3, 2)].join("");
			expect(word(rounds, own, style("ListNumber", "List Number", numPr(1)) + style("ListBullet2", "List Bullet 2", numPr(2)) + style("ListNumber2", "List Number 2", numPr(3)))).toBe(want);
			// The style says it itself, and is heard before the list that comes with it.
			const flat = [list(0, level(0, "decimal")), list(1, level(0, "bullet")), list(2, level(0, "decimal")), num(1, 0), num(2, 1), num(3, 2)].join("");
			const further = `<w:ind w:left="720"/>`;
			expect(word(rounds, flat, style("ListNumber", "List Number", numPr(1)) + style("ListBullet2", "List Bullet 2", numPr(2) + further) + style("ListNumber2", "List Number 2", numPr(3) + further))).toBe(want);
			// A list that a paragraph has itself is heard before its style, and the paragraph's own indent before both.
			const both = own + num(4, 1);
			const wide = style("ListParagraph", "List Paragraph", `<w:ind w:left="1440"/>`);
			const listed = (words: string, id: number, more = "") => styled(words, "ListParagraph", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>${more}`);
			expect(word(listed("Gauge", 1) + listed("Staff", 4) + listed("Well", 1), both, wide)).toBe("1. Gauge\n   - Staff\n2. Well");
			expect(word(listed("Gauge", 1) + listed("Staff", 4, `<w:ind w:left="360"/>`) + listed("Well", 1), both, wide)).toBe("1. Gauge\n- Staff\n\n2. Well");
		});

		test("and beside it where it stands as far in, or as good as", () => {
			for (const left of [360, 380, 300]) expect({ left, text: word(item("Gauge", 1) + item("Staff", 2) + item("Well", 1), steps + list(1, level(0, "bullet", { left })) + num(1, 0) + num(2, 1)) }).toEqual({ left, text: "1. Gauge\n- Staff\n\n2. Well" });
		});
	});
});

describe("Word export: a list is as deep as it is written", () => {
	const body = (markdown: string) => unzip(markdownToDocx({ title: "Rounds", markdown, headerFooter: false })).get("word/document.xml")!;
	/** The depth of each item, by how far in its paragraph stands. */
	const depths = (markdown: string) => [...body(markdown).matchAll(/<w:ind w:left="(\d+)" w:hanging="2[48]0"\/>/g)].map((found) => Number(found[1]) / 360 - 1);

	test("two, three or four blanks a depth, a tab, and numbers and points under each other", () => {
		for (const blanks of ["  ", "   ", "    ", "\t"]) {
			const text = [0, 1, 2, 3, 1, 0].map((depth) => `${blanks.repeat(depth)}- gauge`).join("\n");
			expect({ blanks, depths: depths(text) }).toEqual({ blanks, depths: [0, 1, 2, 3, 1, 0] });
		}
		expect(depths("- a\n  1. b\n     - c\n     - [ ] d\n  2. e\n- f")).toEqual([0, 1, 2, 2, 1, 0]);
		expect(depths("9. a\n   - b\n10. c\n    - d\n      - e")).toEqual([0, 1, 0, 1, 2]);
	});

	test("words set in under an item leave it open, words beside it end it", () => {
		expect(depths("- a\n\n  More of a.\n\n  - b")).toEqual([0, 1]);
		expect(depths("- a\nmore of a\n  - b")).toEqual([0, 1]);
		// The blanks here stand before a list of its own.
		expect(depths("- a\n\nBetween.\n\n  - b\n  - c")).toEqual([0, 0, 0]);
	});

	test("a document that goes out and comes in again has the same lists", () => {
		for (const text of [
			"1. Gauge\n   - Staff\n   - Time\n2. Well\n   - Tape\n3. Home",
			"- Gauge\n  1. Staff\n     - Upper mark\n     - Lower mark\n  2. Time\n- Well",
			"9. Rain\n   - Empty it\n10. Snow\n    - Core\n      1. Weigh it\n      2. Note it\n11. Home",
			"- [ ] Gauge\n  - [x] Staff\n    - Upper mark\n- [ ] Well",
			"1. Gauge\n   1. Staff\n   2. Time\n2. Well\n   1. Tape",
		])
			expect(roundTrip(text)).toBe(text);
		// Written with four blanks it comes back with as many as it needs.
		const wide = "- Gauge\n    - Staff\n        1. Upper mark\n- Well";
		expect(roundTrip(wide)).toBe("- Gauge\n  - Staff\n    1. Upper mark\n- Well");
		expect(onPage(roundTrip(wide))).toBe(onPage(wide));
	});
});
