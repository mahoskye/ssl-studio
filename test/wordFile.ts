// A file of Word, put together from its parts: enough of one for the app to read. Used by the tests of imports.
import { deflateRawSync } from "node:zlib";

/** A zip of these files, each deflated. */
export function zipOf(entries: { name: string; data: string | Uint8Array }[]): Uint8Array {
	const enc = new TextEncoder();
	const [locals, centrals]: Uint8Array[][] = [[], []];
	let offset = 0;
	for (const entry of entries) {
		const name = enc.encode(entry.name);
		const raw = typeof entry.data === "string" ? enc.encode(entry.data) : entry.data;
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
		locals!.push(local);
		const central = new Uint8Array(46 + name.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, 8, true);
		cv.setUint32(20, packed.length, true);
		cv.setUint32(24, raw.length, true);
		cv.setUint16(28, name.length, true);
		cv.setUint32(42, offset, true);
		central.set(name, 46);
		centrals!.push(central);
		offset += local.length;
	}
	const size = centrals!.reduce((sum, part) => sum + part.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, size, true);
	ev.setUint32(16, offset, true);
	return new Uint8Array(Buffer.concat([...locals!, ...centrals!, end]));
}

const NAMES =
	'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const words = (text: string) => `<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
export const paragraph = (inner: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${inner}</w:p>`;
/** The nth of the pictures that the file is made with, from 1. */
export const picture = (nth: number) => `<w:r><w:drawing><a:blip r:embed="rId${nth}"/></w:drawing></w:r>`;

/** The file of a document with this body, the pictures that are in it, and the names of its paragraphs' styles by their ids. */
export const wordFile = (body: string, pictures: { name: string; data: string | Uint8Array }[] = [], styles: Record<string, string> = {}): Uint8Array =>
	zipOf([
		{ name: "word/document.xml", data: `<?xml version="1.0"?><w:document ${NAMES}><w:body>${body}</w:body></w:document>` },
		{
			name: "word/_rels/document.xml.rels",
			data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pictures.map(({ name }, at) => `<Relationship Id="rId${at + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`).join("")}</Relationships>`,
		},
		...pictures.map(({ name, data }) => ({ name: `word/media/${name}`, data })),
		{ name: "word/styles.xml", data: `<?xml version="1.0"?><w:styles ${NAMES}>${Object.entries(styles).map(([id, name]) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`).join("")}</w:styles>` },
	]);

/** The parts of a formula, each as Word writes it. */
const part = (name: string, inner: string, props = "") => `<m:${name}>${props ? `<m:${name}Pr>${props}</m:${name}Pr>` : ""}${inner}</m:${name}>`;
const val = (name: string, value: string) => `<m:${name} m:val="${xml(value)}"/>`;
export const math = {
	run: (text: string, props = "") => `<m:r>${props ? `<m:rPr>${props}</m:rPr>` : ""}<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t xml:space="preserve">${xml(text)}</m:t></m:r>`,
	val,
	part,
	over: (above: string, below: string, type = "") => part("f", part("num", above) + part("den", below), type && val("type", type)),
	raised: (base: string, up: string) => part("sSup", part("e", base) + part("sup", up)),
	lowered: (base: string, down: string) => part("sSub", part("e", base) + part("sub", down)),
	both: (base: string, down: string, up: string) => part("sSubSup", part("e", base) + part("sub", down) + part("sup", up)),
	root: (of: string, degree = "") => part("rad", part("deg", degree) + part("e", of), degree ? "" : val("degHide", "1")),
	all: (sign: string, from: string, to: string, of: string, props = "") => part("nary", part("sub", from) + part("sup", to) + part("e", of), (sign && val("chr", sign)) + props),
	held: (parts: string[], begin?: string, end?: string, between?: string) =>
		part("d", parts.map((each) => part("e", each)).join(""), `${begin === undefined ? "" : val("begChr", begin)}${between === undefined ? "" : val("sepChr", between)}${end === undefined ? "" : val("endChr", end)}`),
	matrix: (rows: string[][]) => part("m", rows.map((row) => part("mr", row.map((each) => part("e", each)).join(""))).join("")),
	lines: (each: string[]) => part("eqArr", each.map((line) => part("e", line)).join("")),
	called: (name: string, of: string) => part("func", part("fName", name) + part("e", of)),
	/** A formula in a line of words, and one that Word sets apart. */
	formula: (inner: string) => `<m:oMath>${inner}</m:oMath>`,
	apart: (...each: string[]) => `<m:oMathPara>${each.map((inner) => `<m:oMath>${inner}</m:oMath>`).join("")}</m:oMathPara>`,
};
