// Lazy-loaded theme-aware Mermaid diagram widget for CodeMirror 6 Live & Read views.
// Loads `mermaid` on demand only when a Markdown document contains a ```mermaid fence.
import { isAppMade } from "./appMade";
import { EditorSelection } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import {
	cssHasExternalFetch,
	decodeBasicHtmlEntities,
	liveCallbacksFacet,
	sanitizeHtmlMarkupStream,
	sanitizeSvgStylesheet,
	setRawEditBlockEffect,
	styleWithoutExternalFetches,
	svgAttrHasExternalFetch,
} from "./cmLiveShared";

const LOCAL_SVG_FRAGMENT_RE = /^#[A-Za-z0-9_.:-]+$/;
const UNSAFE_ANCHOR_SCHEME_RE = /^(?:javascript|vbscript|data|blob|file):/i;
export const MERMAID_FORBID_HTML_TAGS = [
	"img",
	"video",
	"audio",
	"source",
	"track",
	"picture",
	"style",
	"link",
	"meta",
	"base",
	"iframe",
	"frame",
	"frameset",
	"object",
	"embed",
	"script",
	"svg",
	"maction",
	"annotation-xml",
	"mglyph",
	"form",
	"input",
	"textarea",
	"select",
	"button",
	"dialog",
	"area",
	"map",
	"canvas",
	"marquee",
	"blink",
	"template",
	"slot",
	"animate",
	"set",
	"animateTransform",
	"animatetransform",
	"animateMotion",
	"animatemotion",
	"animateColor",
	"animatecolor",
	"discard",
	"mpath",
	"feImage",
	"feimage",
	"cursor",
	"color-profile",
	"font-face-uri",
	"noscript",
	"noembed",
	"noframes",
	"xmp",
	"plaintext",
];
export const MERMAID_FORBID_HTML_ATTR = [
	"style",
	"src",
	"srcset",
	"imagesrcset",
	"background",
	"poster",
	"dynsrc",
	"lowsrc",
	"srcdoc",
	"ping",
	"action",
	"formaction",
	"usemap",
	"ismap",
	"popover",
	"popovertarget",
	"popovertargetaction",
	"command",
	"commandfor",
	"autoplay",
];
export const MERMAID_SECURE_KEYS = [
	"secure",
	"securityLevel",
	"startOnLoad",
	"maxTextSize",
	"maxEdges",
	"themeCSS",
	"themeVariables",
	"dompurifyConfig",
	"fontFamily",
	"altFontFamily",
	"actorFontFamily",
	"noteFontFamily",
	"messageFontFamily",
	"taskFontFamily",
	"titleFontFamily",
	"usecaseFontFamily",
	"boundaryFontFamily",
	"componentFontFamily",
	"component_dbFontFamily",
	"component_queueFontFamily",
	"containerFontFamily",
	"container_dbFontFamily",
	"container_queueFontFamily",
	"external_componentFontFamily",
	"external_component_dbFontFamily",
	"external_component_queueFontFamily",
	"external_containerFontFamily",
	"external_container_dbFontFamily",
	"external_container_queueFontFamily",
	"external_personFontFamily",
	"external_systemFontFamily",
	"external_system_dbFontFamily",
	"external_system_queueFontFamily",
	"personFontFamily",
	"systemFontFamily",
	"system_dbFontFamily",
	"system_queueFontFamily",
	"ticketBaseUrl",
];

/** Decodes a YAML/JSON key token (stripping surrounding quotes and `\u`/`\x`/`\U`/backslash escapes) for case-insensitive matching. */
function decodeYamlKeyToken(rawKey: string): string {
	let s = rawKey.trim();
	// Strip YAML explicit-key marker `? ` if present.
	if (s.startsWith("?") && (s.length === 1 || /\s/.test(s[1]!))) {
		s = s.slice(1).trim();
	}
	if (s.length >= 2 && s[0] === "'" && s.at(-1) === "'") {
		return s.slice(1, -1).replace(/''/g, "'").trim().toLowerCase();
	}
	if (s.length >= 2 && s[0] === '"' && s.at(-1) === '"') {
		const inner = s
			.slice(1, -1)
			.replace(/\\\n[ \t]*/g, "")
			.replace(
				/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{2})|([\s\S]))/g,
				(_m, u4?: string, u8?: string, x2?: string, ch?: string) => {
					const hex = u4 ?? u8 ?? x2;
					if (hex !== undefined) {
						const cp = Number.parseInt(hex, 16);
						return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
					}
					return ch ?? "";
				},
			);
		return inner.trim().toLowerCase();
	}
	return s.toLowerCase();
}

/** True when `src[idx]` is a YAML scalar-opening quote (`"` or `'`) rather than an in-word apostrophe (`it's`) or inch mark (`5"`). */
function isYamlQuoteStart(src: string, idx: number): boolean {
	return idx === 0 || /[\s,:{[]/.test(src[idx - 1]!);
}

/** Finds the index of the top-level YAML key-value `:` separator on a line/entry (outside quotes/brackets), or -1. */
function findYamlKeyColon(entry: string): number {
	let quote = "";
	let depth = 0;
	for (let i = 0; i < entry.length; i++) {
		const ch = entry[i]!;
		if (quote === '"') {
			if (ch === "\\" && i + 1 < entry.length) i++;
			else if (ch === '"') quote = "";
			continue;
		}
		if (quote === "'") {
			if (ch === "'" && entry[i + 1] === "'") i++;
			else if (ch === "'") quote = "";
			continue;
		}
		if ((ch === '"' || ch === "'") && isYamlQuoteStart(entry, i)) {
			quote = ch;
		} else if (ch === "{" || ch === "[") {
			depth++;
		} else if (ch === "}" || ch === "]") {
			depth = Math.max(0, depth - 1);
		} else if (ch === "#" && (i === 0 || /\s/.test(entry[i - 1]!))) {
			return -1;
		} else if (ch === ":" && depth === 0) {
			return i;
		}
	}
	return -1;
}

/** Splits a YAML flow mapping or comma-separated list at top-level `,` outside quotes and nested brackets/braces. */
function splitTopLevelCommas(src: string): string[] {
	const parts: string[] = [];
	let start = 0;
	let quote = "";
	let depth = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i]!;
		if (quote === '"') {
			if (ch === "\\" && i + 1 < src.length) i++;
			else if (ch === '"') quote = "";
			continue;
		}
		if (quote === "'") {
			if (ch === "'" && src[i + 1] === "'") i++;
			else if (ch === "'") quote = "";
			continue;
		}
		if ((ch === '"' || ch === "'") && isYamlQuoteStart(src, i)) quote = ch;
		else if (ch === "{" || ch === "[" || ch === "(") depth++;
		else if (ch === "}" || ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
		else if (ch === "," && depth === 0) {
			parts.push(src.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(src.slice(start));
	return parts;
}

/** Recursively strips any `img` key inside nested `{ ... }` YAML flow mappings. */
function stripImgFromFlowMapping(body: string): string {
	const entries = splitTopLevelCommas(body);
	const kept: string[] = [];
	for (const rawEntry of entries) {
		const entry = rawEntry.trim();
		if (!entry) continue;
		const colon = findYamlKeyColon(entry);
		if (colon >= 0) {
			const key = decodeYamlKeyToken(entry.slice(0, colon));
			if (key === "img") continue;
			const val = entry.slice(colon + 1).trim();
			if (val.startsWith("{") && val.endsWith("}")) {
				const inner = stripImgFromFlowMapping(val.slice(1, -1));
				if (inner.trim()) kept.push(`${entry.slice(0, colon + 1)} { ${inner} }`);
				continue;
			}
		}
		kept.push(entry);
	}
	return kept.join(", ");
}

/**
 * Strips YAML `# ...` comments outside quotes and detects unquoted YAML anchor (`&name`), alias (`*name`),
 * or explicit mapping key (`? `) constructs that could smuggle an `img` key via js-yaml resolution (MD-C3-P4-1).
 */
function inspectYamlMetadataBody(body: string): {
	noComments: string;
	hasAnchorOrAlias: boolean;
	hasExplicitQuestionKey: boolean;
	hasUnclosedQuote: boolean;
} {
	let noComments = "";
	let q = "";
	let hasAnchorOrAlias = false;
	let hasExplicitQuestionKey = false;
	let atLineStart = true;
	for (let i = 0; i < body.length; i++) {
		const ch = body[i]!;
		if (q === '"') {
			noComments += ch;
			if (ch === "\\" && i + 1 < body.length) noComments += body[++i]!;
			else if (ch === '"') q = "";
			atLineStart = false;
			continue;
		}
		if (q === "'") {
			noComments += ch;
			if (ch === "'" && body[i + 1] === "'") noComments += body[++i]!;
			else if (ch === "'") q = "";
			atLineStart = false;
			continue;
		}
		if ((ch === '"' || ch === "'") && isYamlQuoteStart(body, i)) {
			q = ch;
			noComments += ch;
			atLineStart = false;
			continue;
		}
		if (ch === "#" && (i === 0 || /\s/.test(body[i - 1]!))) {
			const nl = body.indexOf("\n", i);
			if (nl < 0) break;
			noComments += "\n";
			atLineStart = true;
			i = nl;
			continue;
		}
		const prev = i === 0 ? "" : body[i - 1]!;
		const next = i + 1 < body.length ? body[i + 1]! : "";
		if ((ch === "&" || ch === "*") && (atLineStart || /[\s,{[:]/.test(prev)) && Boolean(next) && !/[\s,}\]]/.test(next)) {
			hasAnchorOrAlias = true;
		}
		if (ch === "?" && (atLineStart || /[\n,{[]/.test(prev)) && (!next || /\s/.test(next))) {
			hasExplicitQuestionKey = true;
		}
		noComments += ch;
		if (ch === "\n") atLineStart = true;
		else if (ch !== " " && ch !== "\t") atLineStart = false;
	}
	return { noComments, hasAnchorOrAlias, hasExplicitQuestionKey, hasUnclosedQuote: Boolean(q) };
}

/** True if raw YAML body spells an `img:` key (including `\u`/`\x`/`\U`/backslash/folded-line/comment tricks) or unsafe YAML anchor/alias/explicit-key indirection. */
function yamlBodyHasUnsafeImgOrIndirection(body: string): boolean {
	const info = inspectYamlMetadataBody(body);
	if (info.hasAnchorOrAlias || info.hasExplicitQuestionKey || info.hasUnclosedQuote) {
		return true;
	}
	const decoded = info.noComments
		.replace(/\\\n[ \t]*/g, "")
		.replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{2})|([\s\S]))/g, (_m, u4?: string, u8?: string, x2?: string, ch?: string) => {
			const hex = u4 ?? u8 ?? x2;
			if (hex !== undefined) {
				const cp = Number.parseInt(hex, 16);
				return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
			}
			return ch ?? "";
		});
	return /(?:^|[\n,{;\s])(?:\?\s*)?["']?img["']?\s*:/i.test(decoded);
}

/**
 * Sanitizes the body of a Mermaid v11 `@{ ... }` metadata block:
 * - Returns `{ kind: "verbatim" }` when clean (zero `img` keys, zero YAML anchors/aliases/explicit keys) so harmless text like `"Email user@{host}"` is untouched.
 * - Returns `{ kind: "drop" }` when empty or fail-closed (e.g. YAML `&anchor`/`*alias` indirection or explicit `? img` split keys).
 * - Returns `{ kind: "replace", body }` when `img` entries were cleanly stripped and safe sibling keys remain.
 */
function sanitizeMermaidMetadataBody(body: string): { kind: "verbatim" } | { kind: "drop" } | { kind: "replace"; body: string } {
	if (!yamlBodyHasUnsafeImgOrIndirection(body)) {
		return { kind: "verbatim" };
	}
	const info = inspectYamlMetadataBody(body);
	// Fail closed immediately on YAML anchor/alias indirection (`&k img` / `*k : ...`) or unclosed quotes (MD-C3-P4-1).
	if (info.hasAnchorOrAlias || info.hasExplicitQuestionKey || info.hasUnclosedQuote) {
		return { kind: "drop" };
	}
	if (!body.includes("\n")) {
		const cleaned = stripImgFromFlowMapping(body);
		if (!cleaned.trim() || yamlBodyHasUnsafeImgOrIndirection(cleaned)) return { kind: "drop" };
		return { kind: "replace", body: ` ${cleaned} ` };
	}
	const lines = body.split("\n");
	const keptLines: string[] = [];
	let skipIndent: number | null = null;
	let openQuote: '"' | "'" | "" = "";

	const updateOpenQuote = (line: string, startQuote: '"' | "'" | ""): '"' | "'" | "" => {
		let q = startQuote;
		for (let i = 0; i < line.length; i++) {
			const ch = line[i]!;
			if (q === '"') {
				if (ch === "\\" && i + 1 < line.length) i++;
				else if (ch === '"') q = "";
			} else if (q === "'") {
				if (ch === "'" && line[i + 1] === "'") i++;
				else if (ch === "'") q = "";
			} else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) {
				break;
			} else if ((ch === '"' || ch === "'") && isYamlQuoteStart(line, i)) {
				q = ch;
			}
		}
		return q;
	};

	for (const line of lines) {
		const trimmed = line.trim();
		const indent = line.length - line.trimStart().length;
		if (openQuote) {
			openQuote = updateOpenQuote(line, openQuote);
			continue;
		}
		if (skipIndent !== null) {
			if (!trimmed || indent > skipIndent) continue;
			skipIndent = null;
		}
		if (!trimmed || trimmed.startsWith("#")) {
			keptLines.push(line);
			continue;
		}
		// Handle flow-style comma-separated keys written on a line inside a multi-line `@{ ... }` block.
		const parts = splitTopLevelCommas(line);
		if (parts.length > 1) {
			const cleanedLine = stripImgFromFlowMapping(line);
			if (cleanedLine.trim()) keptLines.push(`${line.slice(0, indent)}${cleanedLine}`);
			continue;
		}
		const colon = findYamlKeyColon(line);
		if (colon >= 0) {
			const key = decodeYamlKeyToken(line.slice(0, colon));
			const afterColon = line.slice(colon + 1);
			if (key === "img") {
				skipIndent = indent;
				openQuote = updateOpenQuote(afterColon, "");
				continue;
			}
			const trimmedVal = afterColon.trim();
			if (trimmedVal.startsWith("{") && trimmedVal.endsWith("}")) {
				const inner = stripImgFromFlowMapping(trimmedVal.slice(1, -1));
				if (inner.trim()) keptLines.push(`${line.slice(0, colon + 1)} { ${inner} }`);
				continue;
			}
		}
		keptLines.push(line);
	}

	const result = keptLines.join("\n");
	const hasContent = keptLines.some((l) => {
		const t = l.trim();
		return Boolean(t && !t.startsWith("#"));
	});
	if (!hasContent || yamlBodyHasUnsafeImgOrIndirection(result)) return { kind: "drop" };
	return { kind: "replace", body: result };
}

/**
 * Strips `img` properties and YAML anchor/alias indirection from EVERY Mermaid v11/v12 `@{ ... }` block
 * (MD-C3-P4-2 / MD-C3-P5-2 / MD-C3-P6-1 / MD-C3-P6-2):
 * - Mirrors Mermaid 12.3.0's exact 4-rule JISON `shapeData` lexer (`@{` enters `shapeData`; ANY `"` toggles
 *   `inShapeDataStr` with no `\"` escape; no `#` comment skip; first `}` outside `inShapeDataStr` closes `shapeData`
 *   with no `{` depth counting) so zero boundary differential exists against Mermaid.
 * - Fails closed when `inShapeDataStr` stays unclosed at EOF (never emitting an unsafe `between` span verbatim).
 * - Emits clean `@{ ... }` blocks byte-for-byte verbatim so prose like `"Email user@{host}"` is untouched.
 */
function stripMermaidMetadataImages(code: string): string {
	let out = "";
	let i = 0;
	while (i < code.length) {
		const ch = code[i]!;
		if (ch === "@" && code[i + 1] === "{") {
			let j = i + 2;
			let inShapeDataStr = false;
			let closedAt = -1;
			while (j < code.length) {
				const c = code[j]!;
				if (c === '"') {
					inShapeDataStr = !inShapeDataStr;
				} else if (c === "}" && !inShapeDataStr) {
					closedAt = j;
					break;
				}
				j++;
			}
			if (closedAt < 0) {
				const nextAt = code.indexOf("@{", i + 2);
				if (nextAt >= 0) {
					const betweenBody = code.slice(i + 2, nextAt);
					if (!betweenBody.includes("}") && !yamlBodyHasUnsafeImgOrIndirection(betweenBody)) {
						// Safe fake unclosed `@{` before a real `@{` (e.g. `A["fake @{"] --> P@{ img: ... }`).
						out += code.slice(i, nextAt);
						i = nextAt;
						continue;
					}
					// Fail closed on unmatched `@{` whose span contains `}` or unsafe `img`/indirection:
					// drop the broken `@{ ... }` up through its closing `}` (keeping graph tokens after `}`), or drop to `nextAt`.
					const closeIdx = betweenBody.lastIndexOf("}");
					if (closeIdx >= 0) {
						out += betweenBody.slice(closeIdx + 1);
					}
					i = nextAt;
					continue;
				}
				const tail = code.slice(i + 2);
				if (yamlBodyHasUnsafeImgOrIndirection(tail)) {
					const closeIdx = tail.indexOf("}");
					if (closeIdx >= 0) {
						i = i + 2 + closeIdx + 1;
						continue;
					}
					break;
				}
				out += code.slice(i);
				break;
			}
			const body = code.slice(i + 2, closedAt);
			const res = sanitizeMermaidMetadataBody(body);
			if (res.kind === "verbatim") {
				out += `@{${body}}`;
			} else if (res.kind === "replace") {
				out += `@{${res.body}}`;
			}
			i = closedAt + 1;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
}

/** Matches a `properties <actor>: {` opener at start-of-statement OR chained after a non-colon/non-semicolon/accDescr/brace prefix (`end properties ...`, `accDescr { x:y } properties ...`, `}properties ...`). */
const PROPERTIES_OPEN_RE =
	/^((?:(?:[^:\n;]*accDescr[ \t]*\{[^}]*\}[ \t]*)+|[^:\n;]*(?:[ \t]|\}[ \t]*))?properties[ \t]+[^/\\+()<>:\n,;\s-][^:\n;]*:[ \t]*)\{/i;
const STYLE_KW_RE = /^(style|classDef|linkStyle)[ \t]+([^\s;]+)(?:([ \t]+)(.+)|[ \t]*)$/i;
const ACC_DESCR_OPEN_RE = /\baccDescr[ \t]*\{/gi;
const TRAILING_ACC_DESCR_KW_RE = /\baccDescr[ \t]*$/i;
/** Characters that legitimately precede a Mermaid double-quoted label (`["`, `("`, `>"`, `[/"`, `[\"`, `(-"`, `--"`, `-."`, `=="`, `~~"`), excluding digits/letters so inch marks (`5"`) never open quotes (MD-C3-P13-2 / MD-C3-P14-2). */
const MERMAID_DQUOTE_PREFIX_RE = /[\s\[({,:=<>\/\\|.~-]/;
const SEQ_ARROW_RE = /-->>|->>|-->|->|--x|-x|--\)|-\)/;
const OPEN_SEQ_DETAILS_OR_PROPS_RE = /(?:^|[ \t;]|\}[ \t]*)(?:details|properties)[ \t]+[^:\n;]*$/i;
const SAFE_SEQ_CLASS_RE = /^[A-Za-z0-9_\- ]+$/;
const SAFE_SEQ_LOCAL_ICON_RE = /^@[A-Za-z0-9_.:-]+$/;

/**
 * Finds a top-level `style` / `classDef` / `linkStyle` directive in `stmt` (MD-C3-P7-1 / MD-C3-P8-3 / MD-C3-P9-3 / MD-C3-P10-2 / MD-C3-P11-3 / MD-C3-P12-3 / MD-C3-P13-2):
 * ignores `:` inside double quotes (`"a:b"`, `a>"x:y"]`, `b[/"x (y"/]`, `b[\"x (y"\]`, matching Mermaid's JISON double-quote rule with no `\"` escape or `'` quote mode),
 * brackets (`a["a:b"]`), parens (`a("a:b")`, `a(a:b)`), braces (`accDescr { x:y }`), flowchart class shorthands (`A:::foo`),
 * `block-beta` composite `block:<id>(:\d+)?`, and non-sequence `:\d+` column spans (even after `-->`),
 * while stopping at an unquoted/unbracketed/unparenthesized `:` (e.g. sequence message `Alice->>Bob: style ...` or `accTitle:`/`accDescr:`).
 */
function matchStyleStatement(
	stmt: string,
	isSequenceDiagram = false,
): { leadingPrefix: string; styleHeader: string; body: string } | null {
	let inDoubleQuote = false;
	let bracketDepth = 0;
	let braceDepth = 0;
	let parenDepth = 0;
	let lastSpanEnd = -1;
	for (let i = 0; i < stmt.length; i++) {
		const ch = stmt[i]!;
		if (inDoubleQuote) {
			// Mermaid JISON string rules (`[^"]*`) never treat `\"` as an escaped quote (MD-C3-P13-2).
			if (ch === '"') inDoubleQuote = false;
			continue;
		}
		if (ch === '"' && (i === 0 || MERMAID_DQUOTE_PREFIX_RE.test(stmt[i - 1]!))) {
			inDoubleQuote = true;
			continue;
		}
		if (ch === "[") {
			bracketDepth++;
			continue;
		}
		if (ch === "]") {
			bracketDepth = Math.max(0, bracketDepth - 1);
			continue;
		}
		if (ch === "{") {
			braceDepth++;
			continue;
		}
		if (ch === "}") {
			braceDepth = Math.max(0, braceDepth - 1);
			continue;
		}
		if (ch === "(") {
			parenDepth++;
			continue;
		}
		if (ch === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
			continue;
		}
		if (bracketDepth === 0 && braceDepth === 0 && parenDepth === 0) {
			if (ch === ":") {
				if (stmt.startsWith(":::", i)) {
					i += 2;
					continue;
				}
				if (!isSequenceDiagram) {
					// `block-beta` composite block header: `block:<id>` or `block:<id>:<spanDigits>` (MD-C3-P12-3).
					if (/(?:^|[\s;}\])])block$/i.test(stmt.slice(0, i))) {
						const blkMatch = /^:[^(\[\n\-)\{\}\s<>:=]+(?::\d+)?/.exec(stmt.slice(i));
						if (blkMatch) {
							lastSpanEnd = i + blkMatch[0].length;
							i = lastSpanEnd - 1;
							continue;
						}
					}
					// `block-beta` column spans (`a["ok"]:2`, `c:2`, `space:2`, even after `-->`, MD-C3-P12-3).
					if (i > 0 && /[\w"'\])}]/.test(stmt[i - 1]!)) {
						const spanMatch = /^:\d+/.exec(stmt.slice(i));
						if (spanMatch) {
							lastSpanEnd = i + spanMatch[0].length;
							i = lastSpanEnd - 1;
							continue;
						}
					}
				}
				return null;
			}
			if (i === 0 || i === lastSpanEnd || /[\s}\])]/.test(stmt[i - 1]!)) {
				const m = STYLE_KW_RE.exec(stmt.slice(i));
				if (m) {
					const leadingPrefix = stmt.slice(0, i);
					const styleHeader = stmt.slice(i, i + m[0].length - (m[4]?.length ?? 0));
					return { leadingPrefix, styleHeader, body: m[4] ?? "" };
				}
			}
		}
	}
	return null;
}

/**
 * Shared prefix validation for genuine `accDescr {` / `accDescr\n{` openers (MD-C3-P12-2 / MD-C3-P13-1 / MD-C3-P14-1 / MD-C3-P15-1):
 * evaluates quote state strictly on `currentStmtPrefix` (after the last `;`) so an unpaired `"` in an earlier
 * `;`-terminated sequence statement (`Alice->>Bob: 5" pipe; accDescr {`, `loop 5" pipe; accDescr { ... }`) can never
 * blind subsequent `accDescr` blocks, while rejecting `accTitle:`/`accDescr:` headers, quotes inside
 * `currentStmtPrefix`, already-open `style`/`classDef`/`linkStyle` directives, open sequence `details`/`properties`
 * actor names before `:`, top-level `:` prefixes, and `box`/`participant`/`actor`/`create`/`note`/`title`/`section`.
 */
function isGenuineAccDescrOpen(slice: string, openIndex: number, isSequenceDiagram = false): boolean {
	const before = slice.slice(0, openIndex);
	if (/^[ \t]*(?:accTitle|accDescr)[ \t]*:/i.test(before)) return false;
	const lastSemi = before.lastIndexOf(";");
	const currentStmtPrefix = lastSemi >= 0 ? before.slice(lastSemi + 1) : before;
	if (/^[ \t]*(?:box|participant|actor|create|note|title|section)\b/i.test(currentStmtPrefix)) return false;
	if (isSequenceDiagram && OPEN_SEQ_DETAILS_OR_PROPS_RE.test(currentStmtPrefix)) return false;
	if (matchStyleStatement(`${currentStmtPrefix}x`, isSequenceDiagram) !== null) return false;
	let q = false;
	let bd = 0;
	let pd = 0;
	for (let k = 0; k < currentStmtPrefix.length; k++) {
		const c = currentStmtPrefix[k]!;
		if (q) {
			if (c === '"') q = false;
			continue;
		}
		if (c === '"' && (k === 0 || MERMAID_DQUOTE_PREFIX_RE.test(currentStmtPrefix[k - 1]!))) {
			q = true;
		} else if (c === "[") {
			bd++;
		} else if (c === "]") {
			bd = Math.max(0, bd - 1);
		} else if (c === "(") {
			pd++;
		} else if (c === ")") {
			pd = Math.max(0, pd - 1);
		} else if (c === ":" && bd === 0 && pd === 0) {
			if (currentStmtPrefix.startsWith(":::", k)) {
				k += 2;
				continue;
			}
			const spanOrBlock = /(?:^|[\s;}\])])block$/i.test(currentStmtPrefix.slice(0, k))
				? /^:[^(\[\n\-)\{\}\s<>:=]+(?::\d+)?/.exec(currentStmtPrefix.slice(k))
				: /^:\d+/.exec(currentStmtPrefix.slice(k));
			if (spanOrBlock) {
				k += spanOrBlock[0].length - 1;
				continue;
			}
			return false;
		}
	}
	return !q;
}

/**
 * Finds the first genuine SINGLE-LINE closed `accDescr { ... }` block (MD-C3-P8-4 / MD-C3-P9-2 / MD-C3-P10-1 / MD-C3-P13-1 / MD-C3-P15-1):
 * requires a closing `}` on the same slice and a clean non-quoted/non-header prefix.
 */
function findClosedAccDescrBlock(slice: string, isSequenceDiagram = false): { start: number; end: number } | null {
	ACC_DESCR_OPEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ACC_DESCR_OPEN_RE.exec(slice)) !== null) {
		if (!isGenuineAccDescrOpen(slice, m.index, isSequenceDiagram)) continue;
		const closeIdx = slice.indexOf("}", m.index + m[0].length);
		if (closeIdx >= 0) {
			return { start: m.index, end: closeIdx + 1 };
		}
	}
	return null;
}

/**
 * True when `slice` opens a genuine multi-line `accDescr {` with no closing `}` on the same line (MD-C3-P12-2 / MD-C3-P13-1 / MD-C3-P15-1).
 * Used STRICTLY as a non-skipping raw-`}` split hint for subsequent lines (never skips sanitizing any line!).
 */
function lineOpensUnclosedAccDescr(slice: string, isSequenceDiagram = false): boolean {
	ACC_DESCR_OPEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ACC_DESCR_OPEN_RE.exec(slice)) !== null) {
		if (!isGenuineAccDescrOpen(slice, m.index, isSequenceDiagram)) continue;
		if (slice.indexOf("}", m.index + m[0].length) < 0) {
			return true;
		}
	}
	return false;
}

/**
 * True when `slice` ends with a genuine standalone/statement-final `accDescr` keyword whose opening `{` may appear
 * on a subsequent line (`accDescr\n{` or `accDescr\n\n{`, matching Mermaid's `/^(?:accDescr\s*\{\s*)/i`, MD-C3-P13-1 / MD-C3-P15-1).
 */
function lineEndsWithAccDescrKeyword(slice: string, isSequenceDiagram = false): boolean {
	const m = TRAILING_ACC_DESCR_KW_RE.exec(slice);
	if (!m) return false;
	return isGenuineAccDescrOpen(slice, m.index, isSequenceDiagram);
}

/**
 * Finds an unmatched top-level closing `}` (closing a multi-line `accDescr { ... }` block) on a line/statement,
 * ignoring `}` inside double quotes/brackets/parens/paired `{...}`, sequence messages (`Alice->>Bob: ... }...`),
 * and sequence `details`/`properties` actor names before `:` (`details Alice }a: ...`) (MD-C3-P11-3 / MD-C3-P13-2 / MD-C3-P15-2).
 */
function findUnmatchedClosingBrace(line: string, isSequenceDiagram = false): number {
	let inDoubleQuote = false;
	let bracketDepth = 0;
	let braceDepth = 0;
	let parenDepth = 0;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (inDoubleQuote) {
			if (ch === '"') inDoubleQuote = false;
			continue;
		}
		if (ch === '"' && (i === 0 || MERMAID_DQUOTE_PREFIX_RE.test(line[i - 1]!))) {
			inDoubleQuote = true;
			continue;
		}
		if (ch === "[") {
			bracketDepth++;
			continue;
		}
		if (ch === "]") {
			bracketDepth = Math.max(0, bracketDepth - 1);
			continue;
		}
		if (ch === "(") {
			parenDepth++;
			continue;
		}
		if (ch === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
			continue;
		}
		if (ch === "{") {
			braceDepth++;
			continue;
		}
		if (ch === "}") {
			if (bracketDepth === 0 && braceDepth === 0 && parenDepth === 0) {
				const prefix = line.slice(0, i);
				if (SEQ_ARROW_RE.test(prefix) && prefix.includes(":")) return -1;
				if (isSequenceDiagram && OPEN_SEQ_DETAILS_OR_PROPS_RE.test(prefix)) return -1;
				return i;
			}
			braceDepth = Math.max(0, braceDepth - 1);
		}
	}
	return -1;
}

/** True when a Mermaid CSS style declaration contains `<` (HTML5 `<svg><style>` breakout risk, MD-C3-P11-1) or an external CSS fetcher. */
function cssDeclUnsafeInMermaid(decl: string): boolean {
	return decl.includes("<") || cssHasExternalFetch(decl, true);
}

/** Strips external CSS fetchers AND any `<`-containing declaration from inline Mermaid `style="..."` / `cssText` for full parity with `<style>` (MD-C3-P15-1). */
function sanitizeMermaidInlineStyle(raw: string): string {
	const kept = styleWithoutExternalFetches(raw).trim();
	if (!kept || !kept.includes("<")) return kept;
	return kept
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part && !part.includes("<"))
		.join("; ");
}

/** Strips comma- and semicolon-separated CSS declarations containing `<` or external fetchers from a style/classDef/linkStyle list (MD-C3-P7-1 / MD-C3-P11-1). */
function sanitizeStyleDeclList(raw: string): string {
	const commaParts = splitTopLevelCommas(raw);
	const safe: string[] = [];
	for (const part of commaParts) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const clean = styleWithoutExternalFetches(trimmed).trim();
		if (clean && !cssDeclUnsafeInMermaid(clean)) {
			safe.push(clean);
		}
	}
	return safe.join(",");
}

/**
 * Splits a Mermaid line into `;`-separated statements (MD-C3-P4-3 / MD-C3-P6-5 / MD-C3-P7-1):
 * - Only protects `;` inside balanced `{ ... }` JSON objects of an active `properties <actor>: { ... }` clause
 *   (whether at line start or keyword-chained after `end` / `sequenceDiagram` / `accDescr { ... }` / etc.).
 * - Everywhere else splits unconditionally on `;` so apostrophes (`it's`), unpaired quotes (`5"`),
 *   mid-line `%%` (`100%%`), and stray `{` in message text can NEVER hide `; properties` / `; details` / `; style`.
 */
function splitMermaidStatements(line: string, isSequenceDiagram = false): string[] {
	const out: string[] = [];
	let start = 0;
	let i = 0;

	const skipLeadingDirectiveOrComment = (): boolean => {
		let k = start;
		while (k < line.length && (line[k] === " " || line[k] === "\t")) k++;
		if (line[k] === "%" && line[k + 1] === "%") {
			if (line[k + 2] === "{") {
				const end = line.indexOf("}%%", k + 3);
				if (end >= 0) {
					i = end + 3;
					return false;
				}
			}
			i = line.length;
			return true;
		}
		return false;
	};

	if (skipLeadingDirectiveOrComment()) {
		return [line];
	}

	while (i < line.length) {
		if (isSequenceDiagram) {
			const sliceFromStart = line.slice(start);
			const propStart = PROPERTIES_OPEN_RE.exec(sliceFromStart);
			if (propStart && start + propStart[0].length - 1 >= i) {
				let j = start + propStart[0].length;
				let depth = 1;
				let inStr = false;
				while (j < line.length && depth > 0) {
					const c = line[j]!;
					if (inStr) {
						if (c === "\\" && j + 1 < line.length) j += 2;
						else {
							if (c === '"') inStr = false;
							j++;
						}
						continue;
					}
					if (c === '"') inStr = true;
					else if (c === "{") depth++;
					else if (c === "}") depth--;
					j++;
				}
				i = j;
				while (i < line.length && line[i] !== ";") i++;
				if (i < line.length && line[i] === ";") {
					out.push(line.slice(start, i));
					start = i + 1;
					i = start;
					if (skipLeadingDirectiveOrComment()) break;
					continue;
				}
				break;
			}
		}
		if (line[i] === ";") {
			out.push(line.slice(start, i));
			start = i + 1;
			i = start;
			if (skipLeadingDirectiveOrComment()) break;
			continue;
		}
		i++;
	}
	out.push(line.slice(start));
	return out;
}

/**
 * Sanitizes a single Mermaid statement against pre-render external fetches & host DOM harvests
 * (`details`, `properties`, `style`, `classDef`, `linkStyle`) — whether at start-of-statement OR keyword-chained
 * on the same line without `;` (e.g. `end details ...`, `sequenceDiagram properties ...`, `accDescr { x:y } classDef ...`)
 * (MD-C3-P6-3 / MD-C3-P6-5 / MD-C3-P7-1).
 */
function sanitizeMermaidStatement(stmt: string, isSequenceDiagram: boolean): string {
	// Peel any leading single-line closed `accDescr { ... }` block (which may legally contain `:` inside `{...}`)
	// so chained `details` / `properties` / `classDef` / `style` after `; accDescr { x:y }` are always inspected.
	const accBlock = findClosedAccDescrBlock(stmt, isSequenceDiagram);
	if (accBlock) {
		const before = stmt.slice(0, accBlock.start);
		const block = stmt.slice(accBlock.start, accBlock.end);
		const after = stmt.slice(accBlock.end);
		const cleanBefore = before ? sanitizeMermaidStatement(before, isSequenceDiagram) : "";
		const cleanAfter = after ? sanitizeMermaidStatement(after, isSequenceDiagram) : "";
		return `${cleanBefore}${block}${cleanAfter}`.trimEnd();
	}

	if (isSequenceDiagram) {
		// 1. Sequence diagram `details <actor>: <dom-id>` (at start or after non-colon/brace prefix like `end`, `sequenceDiagram`, `}details`):
		//    reads arbitrary host DOM element innerHTML -> strip the `details ...` clause while keeping any leading prefix.
		const detailsMatch = /^((?:[^:\n]*(?:[ \t]|\}[ \t]*))?)details[ \t]+[^/\\+()<>:\n,;\s-][^:\n]*:/i.exec(stmt);
		if (detailsMatch) {
			return detailsMatch[1]!.trimEnd();
		}
		// 2. Sequence diagram `properties <actor>: { ... }` (at start or after non-colon/brace prefix like `end`, `}properties`):
		//    use a STRICT 2-key allowlist matching `sequenceDiagram-5NDRBG5M.mjs` (`class` + local `@symbol` `icon`),
		//    dropping ALL other keys unconditionally so DOMPurify comment/tag stripping can never reassemble `"icon"` (MD-C3-P6-3).
		const propMatch = /^((?:[^:\n]*(?:[ \t]|\}[ \t]*))?)(properties[ \t]+[^/\\+()<>:\n,;\s-][^:\n]*:[ \t]*)(.+)$/i.exec(stmt);
		if (propMatch) {
			const leadingPrefix = propMatch[1]!;
			const propHeader = propMatch[2]!;
			const rawJson = propMatch[3]!.trim();
			try {
				const parsed = JSON.parse(rawJson);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					const cleaned: Record<string, string> = Object.create(null);
					if (Object.hasOwn(parsed, "class") && typeof parsed.class === "string") {
						const cls = parsed.class.trim();
						if (cls && SAFE_SEQ_CLASS_RE.test(cls)) cleaned.class = cls;
					}
					if (Object.hasOwn(parsed, "icon") && typeof parsed.icon === "string") {
						const ico = parsed.icon.trim();
						if (SAFE_SEQ_LOCAL_ICON_RE.test(ico)) cleaned.icon = ico;
					}
					if (Object.keys(cleaned).length) {
						return `${leadingPrefix}${propHeader}${JSON.stringify(cleaned)}`;
					}
					return leadingPrefix.trimEnd();
				}
			} catch {
				// Invalid JSON is ignored by Mermaid anyway; drop the `properties` clause fail-closed.
				return leadingPrefix.trimEnd();
			}
			return leadingPrefix.trimEnd();
		}
	}
	// 3. All-diagram `style` / `classDef` / `linkStyle` (flowchart, stateDiagram-v2, classDiagram, erDiagram, block-beta, etc.):
	//    strip declarations with `<` (HTML5 `<svg><style>` breakout) or external CSS fetchers pre-render while preserving safe declarations.
	const styleMatch = matchStyleStatement(stmt, isSequenceDiagram);
	if (styleMatch && styleMatch.body && cssDeclUnsafeInMermaid(styleMatch.body)) {
		const safe = sanitizeStyleDeclList(styleMatch.body);
		return safe ? `${styleMatch.leadingPrefix}${styleMatch.styleHeader}${safe}` : styleMatch.leadingPrefix.trimEnd();
	}
	return stmt;
}

/** Sanitizes a code line (handling `;`-separated statements AND `;`-continuation `classDef`/`style` lists in stateDiagram/block-beta). */
function sanitizeMermaidCodeLine(segment: string, isSequenceDiagram: boolean, initialInStyle = false): string {
	const stmts = splitMermaidStatements(segment, isSequenceDiagram);
	if (stmts.length === 1) {
		const only = stmts[0]!;
		if (initialInStyle && matchStyleStatement(only, isSequenceDiagram) === null && cssDeclUnsafeInMermaid(only)) {
			const safe = sanitizeStyleDeclList(only);
			return safe ? (only.trimStart().startsWith(",") ? `,${safe}` : safe) : "";
		}
		return sanitizeMermaidStatement(only, isSequenceDiagram);
	}
	let anyChanged = false;
	let inStyleDirective = initialInStyle;
	const cleanedStmts: string[] = [];
	for (const s of stmts) {
		let clean: string;
		if (matchStyleStatement(s, isSequenceDiagram) !== null) {
			inStyleDirective = true;
			clean = sanitizeMermaidStatement(s, isSequenceDiagram);
		} else if (inStyleDirective && cssDeclUnsafeInMermaid(s)) {
			// Once a line opens `style`/`classDef`/`linkStyle`, keep guarding trailing `;`-segments against `<` & external CSS
			// fetchers without brittle keyword resets (MD-C3-P10-2 / MD-C3-P11-1 / MD-C3-P12-3); non-fetching statements pass untouched.
			const safe = sanitizeStyleDeclList(s);
			clean = safe ? (s.trimStart().startsWith(",") ? `,${safe}` : safe) : "";
		} else {
			clean = sanitizeMermaidStatement(s, isSequenceDiagram);
		}
		if (clean !== s) anyChanged = true;
		if (clean.trim().length > 0) cleanedStmts.push(clean);
	}
	if (!anyChanged) return segment;
	return cleanedStmts.join(";");
}

/**
 * Mirrors Mermaid 12.3.0's `cleanupText()` HTML attribute-quote rewrite (`src/preprocess.ts`)
 * so `<tag attr="}">` inside `@{ ... }` never creates a quote-boundary differential against Mermaid (MD-C3-P7-3).
 */
function applyMermaidCleanupText(text: string): string {
	return text.replace(
		/<(\w+)([^>]*)>/g,
		(_match, tag: string, attrs: string) => `<${tag}${attrs.replace(/="([^"]*)"/g, "='$1'")}>`,
	);
}

/** Mermaid 12.3.0 exact `directiveRegex` (`src/diagram-api/regexes.ts`) & `cleanupComments` regex (`MD-C3-P5-1`). */
const MERMAID_DIRECTIVE_RE = /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/gi;
const MERMAID_COMMENT_LINE_RE = /^[ \t]*%%(?!\{)[^\n]*\n?/gm;
const STANDALONE_SAFE_DIRECTIVE_LINE_RE = /^[ \t]*%%\{[ \t]*(?:init[ \t]*:|wrap\b)(?:(?!%%\{|\}%%)[\s\S])*\}%%[ \t]*$/i;

/**
 * Mirrors Mermaid's `preprocessDiagram()` (`extractFrontMatter` -> `removeDirectives` -> `cleanupComments`) BEFORE
 * metadata & statement sanitization so inline/mid-token directives (`i%%{a}%%mg`, `det%%{a}%%ails`, `prop%%{a}%%erties`,
 * `{"i%%{a}%%con": ...}`, multi-line/double/`;`-chained directives) and `^\s*%%` comments can NEVER create a parser
 * differential between `sanitizeMermaidSource()` and Mermaid (MD-C3-P5-1).
 */
function preprocessMermaidSource(normalized: string): { frontmatter: string; directives: string[]; body: string } {
	let frontmatter = "";
	let rest = normalized;
	const fmMatch = /^([ \t]*---[ \t]*\n[\s\S]*?\n[ \t]*---[ \t]*(?:\n|$))/.exec(rest);
	if (fmMatch) {
		frontmatter = fmMatch[1]!;
		rest = rest.slice(frontmatter.length);
	}

	const directives: string[] = [];
	const bodyLines: string[] = [];
	for (const line of rest.split("\n")) {
		if (STANDALONE_SAFE_DIRECTIVE_LINE_RE.test(line)) {
			directives.push(line.trim());
		} else {
			bodyLines.push(line);
		}
	}

	let body = bodyLines.join("\n");
	for (let iter = 0; iter < 8; iter++) {
		const next = body.replace(MERMAID_DIRECTIVE_RE, "").replace(MERMAID_COMMENT_LINE_RE, "");
		if (next === body) break;
		body = next;
	}
	return { frontmatter, directives, body };
}

/**
 * Pre-render source sanitizer for Mermaid v11/v12 diagrams (MD-C3-P3-1 / MD-C3-P4-1..3 / MD-C3-P5-1..2 / MD-C3-P6-1..5 / MD-C3-P7-1..3 / CTR-02 / REQ-05):
 * blocks network fetches & DOM reads that Mermaid executes inside `mermaid.render()` BEFORE returning SVG:
 * - Normalizes all Unicode/control line & horizontal whitespace (`\u00A0`, `\f`, `\v`, `\uFEFF`, `\u2028`, `\u2029`)
 * - Mirrors Mermaid's `cleanupText()` HTML attribute-quote rewrite before & after directive stripping
 * - Zero-differential preprocessing mirroring Mermaid's `removeDirectives()` + `cleanupComments()` in a fixed-point loop
 * - Exact Mermaid 12.3.0 JISON `shapeData` automaton stripping `@{ img: ... }` & YAML anchor/alias/explicit-key indirection
 * - Tracks single- and multi-line `accDescr { ... }` blocks so chained statements after `}` are always sanitized
 * - Strict 2-key (`class`, local `@icon`) allowlist on sequence `properties` + full stripping of `details` (including keyword-chained)
 * - All-diagram `style` / `classDef` / `linkStyle` external CSS `url(...)` / `image-set(...)` stripping (including `;`-continuations)
 */
export function sanitizeMermaidSource(code: string): string {
	if (!code) return "";
	const normalized = applyMermaidCleanupText(code.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[^\S\n\t]/g, " "));
	const { frontmatter, directives, body: rawBody } = preprocessMermaidSource(normalized);
	const body = applyMermaidCleanupText(rawBody);
	const isSequenceDiagram = /(?:^|\n)[ \t]*sequenceDiagram\b/i.test(body);
	const withoutMetaImages = stripMermaidMetadataImages(body);
	const lines = withoutMetaImages.split("\n");
	const outLines: string[] = [];
	// Never skip sanitizing any line or prefix (MD-C3-P10-1 / MD-C3-P11-3 / MD-C3-P12-2 / MD-C3-P12-3 / MD-C3-P13-1):
	// `sawUnclosedAccDescr` and `pendingAccDescrKeyword` are strictly non-skipping split hints mirroring Mermaid's
	// `/^(?:accDescr\s*\{\s*)/i` + `/^[^\}]*/` JISON closer (including `accDescr\n{` and `accDescr\n\n{`) so closing
	// lines split cleanly at the first raw `}` while STILL sanitizing BOTH sides, and `initialInStyle` threads active
	// `style`/`classDef`/`linkStyle` state across `}` splits!
	let sawUnclosedAccDescr = false;
	let pendingAccDescrKeyword = false;
	for (const line of lines) {
		if (pendingAccDescrKeyword && !line.trim()) {
			outLines.push("");
			continue;
		}
		let rebuilt = "";
		let pos = 0;
		let initialInStyle = false;
		let handledPendingBrace = false;
		if (pendingAccDescrKeyword) {
			pendingAccDescrKeyword = false;
			if (/^[ \t]*\{/.test(line)) {
				handledPendingBrace = true;
				const openIdx = line.indexOf("{");
				const closeIdx = line.indexOf("}", openIdx + 1);
				if (closeIdx >= 0) {
					const beforeBrace = line.slice(0, closeIdx);
					if (beforeBrace) rebuilt += sanitizeMermaidCodeLine(beforeBrace, isSequenceDiagram, false);
					rebuilt += "}";
					pos = closeIdx + 1;
				} else {
					sawUnclosedAccDescr = true;
				}
			}
		}
		if (!handledPendingBrace) {
			const splitBraceIdx = sawUnclosedAccDescr ? line.indexOf("}") : findUnmatchedClosingBrace(line, isSequenceDiagram);
			if (splitBraceIdx >= 0) {
				if (sawUnclosedAccDescr) sawUnclosedAccDescr = false;
				const beforeBrace = line.slice(0, splitBraceIdx);
				if (beforeBrace) {
					rebuilt += sanitizeMermaidCodeLine(beforeBrace, isSequenceDiagram, false);
					if (splitMermaidStatements(beforeBrace, isSequenceDiagram).some((s) => matchStyleStatement(s, isSequenceDiagram) !== null)) {
						initialInStyle = true;
					}
				}
				rebuilt += "}";
				pos = splitBraceIdx + 1;
			}
		}
		while (pos < line.length) {
			const slice = line.slice(pos);
			const accBlock = findClosedAccDescrBlock(slice, isSequenceDiagram);
			if (accBlock) {
				const before = slice.slice(0, accBlock.start);
				if (before) {
					rebuilt += sanitizeMermaidCodeLine(before, isSequenceDiagram, initialInStyle);
					if (splitMermaidStatements(before, isSequenceDiagram).some((s) => matchStyleStatement(s, isSequenceDiagram) !== null)) {
						initialInStyle = true;
					}
				}
				rebuilt += slice.slice(accBlock.start, accBlock.end);
				pos += accBlock.end;
				continue;
			}
			if (lineOpensUnclosedAccDescr(slice, isSequenceDiagram)) {
				sawUnclosedAccDescr = true;
			} else if (!sawUnclosedAccDescr && lineEndsWithAccDescrKeyword(slice, isSequenceDiagram)) {
				pendingAccDescrKeyword = true;
			}
			rebuilt += sanitizeMermaidCodeLine(slice, isSequenceDiagram, initialInStyle);
			pos = line.length;
		}
		if (rebuilt || !line.trim()) outLines.push(rebuilt);
	}
	const prefix = [frontmatter ? frontmatter.replace(/\n$/, "") : "", ...directives].filter(Boolean).join("\n");
	const sanitizedBody = outLines.join("\n");
	return prefix ? (sanitizedBody ? `${prefix}\n${sanitizedBody}` : prefix) : sanitizedBody;
}

const SAFE_INLINE_RASTER_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);/i;
const ALLOWED_APP_STYLE_IDS = new Set(["studio-code-tokens", "studio-menu-colours"]);
const SVG_NS = "http://www.w3.org/2000/svg";
const SANDBOX_MEDIA_TAGS = new Set(["img", "video", "audio", "source", "track", "iframe", "embed", "script"]);
const SANDBOX_FORBID_ATTRS = new Set([
	"background",
	"poster",
	"srcset",
	"imagesrcset",
	"dynsrc",
	"lowsrc",
	"srcdoc",
	"ping",
	"action",
	"formaction",
	"usemap",
	"ismap",
	"popover",
	"popovertarget",
	"popovertargetaction",
	"command",
	"commandfor",
	"autoplay",
]);
const SVG_INTERNAL_REF_TAGS = new Set([
	"image",
	"use",
	"pattern",
	"lineargradient",
	"radialgradient",
	"filter",
	"textpath",
]);
const SVG_SMIL_AND_FETCH_TAGS = new Set([
	"animate",
	"set",
	"animatetransform",
	"animatemotion",
	"animatecolor",
	"discard",
	"mpath",
	"feimage",
	"cursor",
	"color-profile",
	"font-face-uri",
]);
const MERMAID_FORBID_STREAM_TAGS = new Set([
	"script",
	"iframe",
	"object",
	"embed",
	"link",
	"meta",
	"base",
	"img",
	"video",
	"audio",
	"source",
	"track",
	"picture",
	"dialog",
	"area",
	"map",
	"canvas",
	"marquee",
	"blink",
	"template",
	"slot",
	"maction",
	"annotation-xml",
	"mglyph",
	"form",
	"input",
	"textarea",
	"select",
	"button",
	"option",
	"optgroup",
	"datalist",
	"animate",
	"set",
	"animatetransform",
	"animatemotion",
	"animatecolor",
	"discard",
	"mpath",
	"feimage",
	"cursor",
	"color-profile",
	"font-face-uri",
	"noscript",
	"noembed",
	"noframes",
	"xmp",
	"plaintext",
]);
const SVG_ONLY_WITH_COMMENTS_RE = /^\s*(?:<!--(?:>|->|[\s\S]*?--!?>)\s*)*<svg\b/i;
const TABLE_PARENT_FOR_TAG: Record<string, string> = {
	td: "tr",
	th: "tr",
	tr: "tbody",
	tbody: "table",
	thead: "table",
	tfoot: "table",
	caption: "table",
	colgroup: "table",
	col: "colgroup",
};

let cachedInertSandboxDoc: Document | null = null;
function getInertSandboxDocument(): Document | null {
	if (cachedInertSandboxDoc) return cachedInertSandboxDoc;
	if (typeof document !== "undefined" && typeof document.implementation?.createHTMLDocument === "function") {
		try {
			cachedInertSandboxDoc = document.implementation.createHTMLDocument("");
		} catch {
			cachedInertSandboxDoc = null;
		}
	}
	return cachedInertSandboxDoc;
}

/**
 * Shared DOM sanitizer used by BOTH Layer 2 (browsing-context-less inert `createHTMLDocument("")` fragment parser)
 * and Layer 3 (`sanitizeMermaidSvg` `DOMParser` pass) so browser HTML5 + SVG foreign-content parsing matches Chromium 100%
 * with zero parser differentials and zero speculative network fetches (MD-C3-P11-1 / MD-C3-P11-2 / MD-C3-P11-4).
 */
function sanitizeMermaidDomRoot(
	root: Element | Document,
	nativeHooks?: {
		setAttr?: (el: Element, name: string, value: string) => void;
		setText?: (node: Node, text: string) => void;
	},
): void {
	// Case-insensitive element walk so XML/SVG camelCase tags (`<animateTransform>`, `<animateMotion>`, `<feImage>`, etc.)
	// are always stripped in BOTH `image/svg+xml` and `text/html` documents (MD-C3-P12-1).
	for (const el of [...root.querySelectorAll("*")]) {
		if (MERMAID_FORBID_STREAM_TAGS.has(el.localName.toLowerCase())) {
			el.remove();
		}
	}
	for (const styleEl of [...root.querySelectorAll("*")]) {
		if (styleEl.localName.toLowerCase() !== "style") continue;
		const cleanCss = sanitizeSvgStylesheet(styleEl.textContent ?? "");
		if (cleanCss.trim() && !cleanCss.includes("<")) {
			if (nativeHooks?.setText) nativeHooks.setText(styleEl, cleanCss);
			else styleEl.textContent = cleanCss;
		} else {
			styleEl.remove();
		}
	}
	for (const el of root.querySelectorAll("*")) {
		const tag = el.localName.toLowerCase();
		for (const attr of [...el.attributes]) {
			const name = attr.name.toLowerCase();
			const localAttr = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
			if (name.startsWith("on") || SANDBOX_FORBID_ATTRS.has(localAttr)) {
				el.removeAttribute(attr.name);
				continue;
			}
			if (name === "style") {
				const kept = sanitizeMermaidInlineStyle(attr.value);
				if (kept) {
					if (kept !== attr.value) {
						if (nativeHooks?.setAttr) nativeHooks.setAttr(el, attr.name, kept);
						else el.setAttribute(attr.name, kept);
					}
				} else {
					el.removeAttribute(attr.name);
				}
				continue;
			}
			if (svgAttrHasExternalFetch(localAttr, attr.value)) {
				el.removeAttribute(attr.name);
				continue;
			}
			if (localAttr === "href") {
				if (tag === "a") {
					const compact = attr.value.replace(/[\u0000-\u0020]+/g, "");
					if (UNSAFE_ANCHOR_SCHEME_RE.test(compact)) {
						el.removeAttribute(attr.name);
					}
				} else if (SVG_INTERNAL_REF_TAGS.has(tag)) {
					if (!LOCAL_SVG_FRAGMENT_RE.test(attr.value.trim())) {
						el.removeAttribute(attr.name);
					}
				} else {
					el.removeAttribute(attr.name);
				}
				continue;
			}
			if (localAttr === "src" || localAttr === "srcset" || (tag === "object" && localAttr === "data")) {
				el.removeAttribute(attr.name);
			}
		}
	}
}

/**
 * Single-pass HTML5 element, rawtext (`<style>`/`<script>`), and attribute sanitizer shared by Layer 2
 * (`innerHTML` / `outerHTML` / `insertAdjacentHTML`) and Layer 3 (`sanitizeMermaidSvg`) (MD-C3-P8-1..2 / MD-C3-P9-1,4 / MD-C3-P10-3):
 * - Sanitizes `<style>` rawtext (including `<style title=a'b>`, `</style foo>`, and unclosed `<style>` to EOF) via `sanitizeSvgStylesheet`.
 * - Drops forbidden active/media/overlay/unsafe-MathML tags (handling unquoted apostrophes and nested paired tags) with zero tag regexes.
 * - Decodes numeric & all WHATWG HTML5 ASCII punctuation entities (`&lpar;`, `&rpar;`, `&bsol;`, `&colon;`, etc.) before inspecting attrs.
 * - Preserves prose text nodes (`set background=none`), KaTeX `<math>` elements, and unmodified tags byte-for-byte.
 */
function stripUnsafeMermaidMarkupString(markup: string): string {
	return sanitizeHtmlMarkupStream(markup, {
		forbidTags: MERMAID_FORBID_STREAM_TAGS,
		sanitizeStyleCss: sanitizeSvgStylesheet,
		filterAttr: (tag, attr) => {
			const name = attr.name.toLowerCase();
			const localAttr = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
			if (name.startsWith("on") || SANDBOX_FORBID_ATTRS.has(localAttr)) return { keep: false };
			const decoded = decodeBasicHtmlEntities(attr.value);
			if (name === "style") {
				const kept = sanitizeMermaidInlineStyle(decoded);
				return kept ? { keep: true, value: kept } : { keep: false };
			}
			if (svgAttrHasExternalFetch(localAttr, decoded)) return { keep: false };
			if (localAttr === "href") {
				if (tag === "a") {
					const compact = decoded.replace(/[\u0000-\u0020]+/g, "");
					return UNSAFE_ANCHOR_SCHEME_RE.test(compact) ? { keep: false } : { keep: true };
				}
				if (SVG_INTERNAL_REF_TAGS.has(tag)) {
					return LOCAL_SVG_FRAGMENT_RE.test(decoded.trim()) ? { keep: true } : { keep: false };
				}
				// Strip `href` / `xlink:href` unconditionally on MathML (`<math>`, `<mi>`, etc.) & all other non-`<a>` tags (MD-C3-P9-1).
				return { keep: false };
			}
			if (localAttr === "src" || (tag === "object" && localAttr === "data")) {
				return { keep: false };
			}
			return { keep: true };
		},
	});
}

function isMermaidSandboxNode(el: Element, renderId: string): boolean {
	if (el.namespaceURI === SVG_NS) return true;
	if (typeof el.closest === "function") {
		try {
			if (el.closest(`#${renderId}, #d${renderId}`)) return true;
		} catch {
			// Ignore selector issues on unusual synthetic IDs.
		}
	}
	return false;
}

function isMermaidStyleElement(node: unknown): node is Element {
	if (!node || typeof node !== "object") return false;
	const el = node as Partial<Element>;
	const tag = (el.localName ?? el.tagName ?? "").toLowerCase();
	return tag === "style" && !ALLOWED_APP_STYLE_IDS.has(el.id ?? "");
}

function findDescriptorOwner(start: object | null | undefined, prop: string): { owner: object; desc: PropertyDescriptor } | null {
	let cur: object | null = start ?? null;
	while (cur) {
		const desc = Object.getOwnPropertyDescriptor(cur, prop);
		if (desc) return { owner: cur, desc };
		cur = Object.getPrototypeOf(cur);
	}
	return null;
}

/**
 * Layer 2 defense-in-depth runtime containment around `mermaidMod.render(renderId, safeCode)` (MD-C3-P6-1..5 / MD-C3-P7-1..3 / CTR-02):
 * runs inside `runSerialized()` with guaranteed LIFO `try / finally` restoration even if rendering throws:
 * 1. Wraps `globalThis.Image` to block external/SVG `.src` loads without firing any network request (rejects `decode()` cleanly).
 * 2. Confines `document.getElementById` to Mermaid's own render host (`renderId` / `d${renderId}` / `i${renderId}` / descendants)
 *    plus SSL Studio's two CSS `<style>` nodes (`studio-code-tokens`, `studio-menu-colours`), returning `null` for all host DOM IDs.
 * 3. Intercepts ALL `<style>` write sinks (`Element.prototype.innerHTML`, `Node.prototype.textContent`, `HTMLElement.prototype.innerText`,
 *    `Node.prototype.appendChild` / `insertBefore`, `Element.prototype.append` / `prepend` / `replaceChildren`, `Node.prototype.nodeValue`,
 *    `CharacterData.prototype.data`) and sanitizes CSS via `sanitizeSvgStylesheet` BEFORE browser CSS parsing/fetching.
 * 4. Intercepts `CSSStyleDeclaration.prototype.setProperty` / `cssText` and `CSSStyleSheet.prototype.insertRule` against external CSS fetchers.
 * 5. Guards `Element.prototype.setAttribute` / `setAttributeNS` on SVG, Mermaid-host, and detached elements against external `<image>`/`<use>`/`<img>`/`<link>`
 *    links, inline `style` external fetches, and SVG presentation `url(...)` attributes while preserving local `#fragment` SVG references.
 */
export async function withMermaidRenderSandbox<T>(renderId: string, fn: () => Promise<T>): Promise<T> {
	const g = globalThis as unknown as {
		Image?: typeof Image;
		HTMLImageElement?: typeof HTMLImageElement;
		Node?: typeof Node;
		Element?: typeof Element;
		HTMLElement?: typeof HTMLElement;
		CharacterData?: typeof CharacterData;
		CSSStyleDeclaration?: typeof CSSStyleDeclaration;
		CSSStyleSheet?: typeof CSSStyleSheet;
	};
	const restores: Array<() => void> = [];
	const patchedDescriptors = new Map<object, Set<string>>();

	const patchSetter = (
		startProto: object | null | undefined,
		prop: string,
		transform: (self: any, value: unknown) => unknown,
	): void => {
		const found = findDescriptorOwner(startProto, prop);
		if (!found || found.desc.configurable === false || typeof found.desc.set !== "function") return;
		let seen = patchedDescriptors.get(found.owner);
		if (!seen) {
			seen = new Set<string>();
			patchedDescriptors.set(found.owner, seen);
		}
		if (seen.has(prop)) return;
		seen.add(prop);
		const origDesc = found.desc;
		Object.defineProperty(found.owner, prop, {
			...origDesc,
			set(this: any, value: unknown) {
				return origDesc.set!.call(this, transform(this, value));
			},
		});
		restores.push(() => {
			Object.defineProperty(found.owner, prop, origDesc);
		});
	};

	const patchMethod = <K extends string>(
		proto: Record<string, any> | null | undefined,
		name: K,
		wrap: (orig: (...args: any[]) => any) => (...args: any[]) => any,
	): void => {
		if (!proto || typeof proto[name] !== "function") return;
		const hadOwn = Object.hasOwn(proto, name);
		const orig = proto[name];
		proto[name] = wrap(orig);
		restores.push(() => {
			if (hadOwn) proto[name] = orig;
			else delete proto[name];
		});
	};

	try {
		// 1. `globalThis.Image` sandbox
		const origImage = typeof g.Image === "function" ? g.Image : null;
		if (origImage) {
			const SandboxImage = function SandboxImage(width?: number, height?: number) {
				const inst = new origImage(width, height) as HTMLImageElement;
				const nativeSrcDesc = findDescriptorOwner(inst, "src")?.desc;
				let blocked = false;
				let storedSrc = "";

				const rejectExternal = () => {
					blocked = true;
					storedSrc = "";
					queueMicrotask(() => {
						const ev = typeof Event === "function" ? new Event("error") : ({ type: "error" } as Event);
						const isNativeBrowserImage = typeof g.HTMLImageElement === "function" && inst instanceof g.HTMLImageElement;
						if (typeof inst.dispatchEvent === "function") {
							try {
								inst.dispatchEvent(ev);
							} catch {
								// Ignore synthetic EventTarget issues.
							}
						}
						if (!isNativeBrowserImage && typeof inst.onerror === "function") {
							try {
								inst.onerror(ev);
							} catch {
								// Ignore listener error.
							}
						}
					});
				};

				Object.defineProperty(inst, "src", {
					configurable: true,
					enumerable: true,
					get() {
						if (blocked) return "";
						return nativeSrcDesc?.get ? nativeSrcDesc.get.call(inst) : storedSrc;
					},
					set(value: string) {
						const text = String(value ?? "").trim();
						if (!text || !SAFE_INLINE_RASTER_DATA_URL_RE.test(text)) {
							rejectExternal();
							return;
						}
						blocked = false;
						storedSrc = text;
						if (nativeSrcDesc?.set) nativeSrcDesc.set.call(inst, text);
					},
				});

				const nativeInstSetAttr = typeof inst.setAttribute === "function" ? inst.setAttribute.bind(inst) : null;
				if (nativeInstSetAttr) {
					inst.setAttribute = (name: string, value: string) => {
						if (name.toLowerCase() === "src") {
							const text = String(value ?? "").trim();
							if (!text || !SAFE_INLINE_RASTER_DATA_URL_RE.test(text)) {
								rejectExternal();
								return;
							}
							blocked = false;
							storedSrc = text;
						}
						nativeInstSetAttr(name, value);
					};
				}

				const nativeDecode = typeof inst.decode === "function" ? inst.decode.bind(inst) : null;
				inst.decode = () => {
					if (blocked) return Promise.reject(new Error("External image blocked in Mermaid diagram."));
					return nativeDecode ? nativeDecode() : Promise.resolve();
				};
				return inst;
			} as unknown as typeof Image;
			SandboxImage.prototype = origImage.prototype;
			g.Image = SandboxImage;
			restores.push(() => {
				g.Image = origImage;
			});
		}

		// 2. `document.getElementById` confinement (MD-C3-P13-1):
		//    allow ONLY Mermaid's own render host (`renderId` / `d${renderId}` / `i${renderId}` / descendants);
		//    every host DOM ID (including `studio-code-tokens` & `studio-menu-colours`) returns `null` so
		//    sequence `details <actor>: <dom-id>` can never harvest host DOM text.
		if (typeof document !== "undefined" && typeof document.getElementById === "function") {
			const origGetElementById = document.getElementById;
			const hadOwnGetById = Object.hasOwn(document, "getElementById");
			const mermaidDivId = `d${renderId}`;
			const mermaidFrameId = `i${renderId}`;
			document.getElementById = function sandboxGetElementById(lookupId: string): HTMLElement | null {
				if (lookupId === renderId || lookupId === mermaidDivId || lookupId === mermaidFrameId) {
					return origGetElementById.call(document, lookupId);
				}
				const found = origGetElementById.call(document, lookupId);
				if (!found) return null;
				const host = origGetElementById.call(document, mermaidDivId) ?? origGetElementById.call(document, renderId);
				if (host && typeof host.contains === "function" && host.contains(found)) {
					return found;
				}
				return null;
			};
			restores.push(() => {
				if (hadOwnGetById) document.getElementById = origGetElementById;
				else delete (document as Partial<Document>).getElementById;
			});
		}

		// 3. `<style>` content & child-text write sinks (`innerHTML`, `textContent`, `innerText`, `appendChild`, `insertBefore`, `append`/`prepend`/`replaceChildren`, `nodeValue`, `data`)
		const nodeProto = typeof g.Node === "function" ? g.Node.prototype : null;
		const elProto = typeof g.Element === "function" ? g.Element.prototype : null;
		const htmlElProto = typeof g.HTMLElement === "function" ? g.HTMLElement.prototype : null;
		const charDataProto = typeof g.CharacterData === "function" ? g.CharacterData.prototype : null;

		const origInnerHtmlDesc = findDescriptorOwner(elProto, "innerHTML")?.desc;
		const origTextContentDesc = findDescriptorOwner(nodeProto, "textContent")?.desc;
		const origSetAttrFn = elProto && typeof elProto.setAttribute === "function" ? elProto.setAttribute : null;

		const shouldSanitizeHtmlSink = (el: unknown): boolean => {
			if (!el || typeof el !== "object") return false;
			const node = el as Element;
			const tag = (node.localName ?? node.tagName ?? "").toLowerCase();
			if (tag === "textarea") return false;
			if (isMermaidSandboxNode(node, renderId)) return true;
			// What a <template> holds is inert until it is copied out, Mermaid uses none, and every view of the app is
			// made from one: cleaned, it comes out empty, and the interface stops.
			return tag !== "template" && node.isConnected === false && !isAppMade(node);
		};

		// Pre-clean with exact HTML5 stream sanitizer BEFORE parsing inside cached browsing-context-less inert
		// `createHTMLDocument("")` (closing `<!-- c --><svg><style>` sibling DOM breakout, MD-C3-P12-4) while retaining
		// Chromium's own HTML5 + SVG foreign-content fragment parser (zero fetches, zero scripts, zero parser differentials);
		// fall back to `preClean` in non-DOM environments (MD-C3-P11-2).
		const sanitizeSandboxHtml = (target: Element, rawHtml: string, useParentContext: boolean): string => {
			if (!rawHtml) return "";
			const preClean = stripUnsafeMermaidMarkupString(rawHtml);
			if (!preClean) return "";
			const inertDoc = getInertSandboxDocument();
			if (inertDoc && origInnerHtmlDesc?.get && origInnerHtmlDesc?.set) {
				try {
					const ctxEl = useParentContext ? (target.parentElement ?? target) : target;
					const ns = ctxEl.namespaceURI;
					const rawTag = ctxEl.localName || (ctxEl.tagName ? ctxEl.tagName.toLowerCase() : "div");
					const lowerTag = rawTag.toLowerCase();
					let holder: Element;
					if (ns === SVG_NS) {
						const svgTag = lowerTag === "foreignobject" ? "foreignObject" : rawTag || "svg";
						holder = inertDoc.createElementNS(SVG_NS, svgTag);
					} else if (ns === "http://www.w3.org/1998/Math/MathML") {
						holder = inertDoc.createElementNS(ns, lowerTag || "math");
					} else if (useParentContext && !target.parentElement) {
						holder = inertDoc.createElement(TABLE_PARENT_FOR_TAG[lowerTag] ?? "div");
					} else {
						holder = inertDoc.createElement(lowerTag === "html" || lowerTag === "head" || lowerTag === "body" ? "div" : lowerTag);
					}
					origInnerHtmlDesc.set.call(holder, preClean);
					sanitizeMermaidDomRoot(holder, {
						setAttr: origSetAttrFn ? (el, name, value) => origSetAttrFn.call(el, name, value) : undefined,
						setText: origTextContentDesc?.set ? (node, text) => origTextContentDesc.set!.call(node, text) : undefined,
					});
					if (lowerTag !== "svg" && SVG_ONLY_WITH_COMMENTS_RE.test(preClean)) {
						const svgOnly = holder.querySelector("svg");
						return svgOnly ? svgOnly.outerHTML : "";
					}
					return String(origInnerHtmlDesc.get.call(holder) ?? "");
				} catch {
					// Fall through to exact string stream sanitizer on synthetic DOM mocks.
				}
			}
			return preClean;
		};

		patchSetter(elProto, "innerHTML", (self, val) => {
			if (isMermaidStyleElement(self)) {
				return sanitizeSvgStylesheet(String(val ?? ""));
			}
			if (typeof val === "string" && shouldSanitizeHtmlSink(self)) {
				return sanitizeSandboxHtml(self as Element, val, false);
			}
			return val;
		});

		patchSetter(elProto, "outerHTML", (self, val) => {
			if (typeof val === "string" && shouldSanitizeHtmlSink(self)) {
				return sanitizeSandboxHtml(self as Element, val, true);
			}
			return val;
		});

		patchMethod(elProto as Record<string, any> | null, "insertAdjacentHTML", (orig) =>
			function sandboxInsertAdjacentHTML(this: Element, position: InsertPosition, text: string) {
				const posLower = String(position ?? "").toLowerCase();
				const useParent = posLower === "beforebegin" || posLower === "afterend";
				const next = typeof text === "string" && shouldSanitizeHtmlSink(this) ? sanitizeSandboxHtml(this, text, useParent) : text;
				return orig.call(this, position, next);
			},
		);

		patchSetter(nodeProto, "textContent", (self, val) =>
			isMermaidStyleElement(self) ? sanitizeSvgStylesheet(String(val ?? "")) : val,
		);

		patchSetter(htmlElProto, "innerText", (self, val) =>
			isMermaidStyleElement(self) ? sanitizeSvgStylesheet(String(val ?? "")) : val,
		);

		patchSetter(nodeProto, "nodeValue", (self, val) =>
			self && (self as Node).nodeType === 3 && isMermaidStyleElement((self as Node).parentNode)
				? sanitizeSvgStylesheet(String(val ?? ""))
				: val,
		);

		patchSetter(charDataProto, "data", (self, val) =>
			self && (self as Node).nodeType === 3 && isMermaidStyleElement((self as Node).parentNode)
				? sanitizeSvgStylesheet(String(val ?? ""))
				: val,
		);

		const sanitizeStyleChild = (child: any): any => {
			if (typeof child === "string") return sanitizeSvgStylesheet(child);
			if (child && typeof child === "object") {
				if (child.nodeType === 3) {
					const clean = sanitizeSvgStylesheet(String(child.nodeValue ?? ""));
					if (clean !== child.nodeValue) child.nodeValue = clean;
				} else if (child.nodeType === 11 && child.childNodes) {
					for (const sub of Array.from(child.childNodes as ArrayLike<any>)) {
						sanitizeStyleChild(sub);
					}
				}
			}
			return child;
		};

		patchMethod(nodeProto as Record<string, any> | null, "appendChild", (orig) =>
			function sandboxAppendChild(this: Node, child: Node) {
				if (isMermaidStyleElement(this)) sanitizeStyleChild(child);
				return orig.call(this, child);
			},
		);
		patchMethod(nodeProto as Record<string, any> | null, "insertBefore", (orig) =>
			function sandboxInsertBefore(this: Node, child: Node, refNode: Node | null) {
				if (isMermaidStyleElement(this)) sanitizeStyleChild(child);
				return orig.call(this, child, refNode);
			},
		);
		for (const listMethod of ["append", "prepend", "replaceChildren"] as const) {
			patchMethod(elProto as Record<string, any> | null, listMethod, (orig) =>
				function sandboxStyleListWrite(this: Element, ...nodes: Array<Node | string>) {
					if (isMermaidStyleElement(this)) {
						return orig.apply(
							this,
							nodes.map((n) => sanitizeStyleChild(n)),
						);
					}
					return orig.apply(this, nodes);
				},
			);
		}

		// 4. `CSSStyleDeclaration` (`setProperty`, `cssText`) & `CSSStyleSheet` (`insertRule`, `replaceSync`, `replace`)
		const cssDeclProto = typeof g.CSSStyleDeclaration === "function" ? g.CSSStyleDeclaration.prototype : null;
		patchMethod(cssDeclProto as Record<string, any> | null, "setProperty", (orig) =>
			function sandboxSetProperty(this: CSSStyleDeclaration, prop: string, value: string | null, priority?: string) {
				if (value != null && cssDeclUnsafeInMermaid(String(value))) return;
				return orig.call(this, prop, value, priority);
			},
		);
		patchSetter(cssDeclProto, "cssText", (_self, val) => sanitizeMermaidInlineStyle(String(val ?? "")));

		const cssSheetProto = typeof g.CSSStyleSheet === "function" ? g.CSSStyleSheet.prototype : null;
		patchMethod(cssSheetProto as Record<string, any> | null, "insertRule", (orig) =>
			function sandboxInsertRule(this: CSSStyleSheet, rule: string, index?: number) {
				const raw = String(rule ?? "");
				if (cssDeclUnsafeInMermaid(raw)) {
					const clean = sanitizeSvgStylesheet(raw).trim();
					return orig.call(this, clean || ".mermaid-sanitized-noop {}", index);
				}
				return orig.call(this, rule, index);
			},
		);
		patchMethod(cssSheetProto as Record<string, any> | null, "replaceSync", (orig) =>
			function sandboxReplaceSync(this: CSSStyleSheet, text: string) {
				const raw = String(text ?? "");
				return orig.call(this, cssDeclUnsafeInMermaid(raw) ? sanitizeSvgStylesheet(raw) : raw);
			},
		);
		patchMethod(cssSheetProto as Record<string, any> | null, "replace", (orig) =>
			function sandboxReplace(this: CSSStyleSheet, text: string) {
				const raw = String(text ?? "");
				return orig.call(this, cssDeclUnsafeInMermaid(raw) ? sanitizeSvgStylesheet(raw) : raw);
			},
		);

		// 5. `Element.prototype.setAttribute` / `setAttributeNS`
		const filterSandboxAttr = (el: Element, rawName: string, rawValue: string): { allow: boolean; value: string } => {
			const inSandbox = isMermaidSandboxNode(el, renderId);
			const isDetached = !inSandbox && el.isConnected === false && !isAppMade(el);
			if (!inSandbox && !isDetached) return { allow: true, value: rawValue };

			const tag = (el.localName ?? el.tagName ?? "").toLowerCase();
			const name = rawName.toLowerCase();
			const localAttr = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
			const valStr = String(rawValue ?? "");
			const trimmed = valStr.trim();

			if (SVG_SMIL_AND_FETCH_TAGS.has(tag)) return { allow: false, value: "" };
			if (inSandbox && name.startsWith("on")) return { allow: false, value: "" };
			if (SANDBOX_FORBID_ATTRS.has(localAttr)) return { allow: false, value: "" };

			if (name === "style") {
				const kept = sanitizeMermaidInlineStyle(valStr);
				return kept ? { allow: true, value: kept } : { allow: false, value: "" };
			}
			if (svgAttrHasExternalFetch(localAttr, valStr)) {
				return { allow: false, value: "" };
			}

			if (localAttr === "href") {
				if (tag === "a") {
					const compact = valStr.replace(/[\u0000-\u0020]+/g, "");
					return UNSAFE_ANCHOR_SCHEME_RE.test(compact) ? { allow: false, value: "" } : { allow: true, value: rawValue };
				}
				if (SVG_INTERNAL_REF_TAGS.has(tag)) {
					return LOCAL_SVG_FRAGMENT_RE.test(trimmed) ? { allow: true, value: rawValue } : { allow: false, value: "" };
				}
				return { allow: false, value: "" };
			}

			if (localAttr === "src" || (tag === "object" && localAttr === "data")) {
				if (inSandbox) return { allow: false, value: "" };
				if (SANDBOX_MEDIA_TAGS.has(tag) || tag === "object") {
					return SAFE_INLINE_RASTER_DATA_URL_RE.test(trimmed) ? { allow: true, value: rawValue } : { allow: false, value: "" };
				}
			}
			return { allow: true, value: rawValue };
		};

		patchMethod(elProto as Record<string, any> | null, "setAttribute", (orig) =>
			function sandboxSetAttribute(this: Element, name: string, value: string) {
				const check = filterSandboxAttr(this, name, value);
				if (!check.allow) return;
				return orig.call(this, name, check.value);
			},
		);
		patchMethod(elProto as Record<string, any> | null, "setAttributeNS", (orig) =>
			function sandboxSetAttributeNS(this: Element, ns: string | null, name: string, value: string) {
				const check = filterSandboxAttr(this, name, value);
				if (!check.allow) return;
				return orig.call(this, ns, name, check.value);
			},
		);

		return await fn();
	} finally {
		for (let k = restores.length - 1; k >= 0; k--) {
			try {
				restores[k]!();
			} catch {
				// Best-effort guarantee that remaining globals/descriptors are still restored.
			}
		}
	}
}

/**
 * Defense-in-depth sanitizer for rendered Mermaid SVGs (MD-C3-D1 / MD-C3-P2-2 / CTR-02):
 * - Sanitizes every `<style>` block (stripping `@import`, `image-set()`, `image()`, `src()`, and any
 *   non-`#fragment` `url(...)`, including CSS-escaped or quote-comment forms) while preserving local `url(#arrowhead)`.
 * - Strips external CSS fetches from inline `style="..."` and SVG presentation attributes (`fill`, `stroke`, `filter`,
 *   `mask`, `clip-path`, `marker-*`, `cursor`, etc.).
 * - Strips `<script>`, `<iframe>`, `<object>`, `<embed>`, `<link>`, `<meta>`, `<base>`, `<img>`, `<video>`, `<audio>`,
 *   `<source>`, `<track>`, `<picture>`, `on*=` event handlers, external `href`/`xlink:href`/`src` on `<image>`/`<feImage>`/`<use>`,
 *   and dangerous anchor schemes (`javascript:`, `vbscript:`, `data:text/html`).
 * - Uses inert `DOMParser` (never detached `innerHTML`) so sanitizing in Chromium never triggers speculative preloads.
 */
export function sanitizeMermaidSvg(svg: string): string {
	if (!svg.trim()) return "";
	const out = stripUnsafeMermaidMarkupString(svg);

	// Inert DOMParser pass in real browser runtimes (no detached innerHTML, zero speculative network loads).
	if (typeof DOMParser !== "undefined") {
		const parser = new DOMParser();
		try {
			const xmlDoc = parser.parseFromString(out, "image/svg+xml");
			if (!xmlDoc.querySelector("parsererror") && xmlDoc.documentElement && xmlDoc.documentElement.localName.toLowerCase() === "svg") {
				sanitizeMermaidDomRoot(xmlDoc);
				if (typeof XMLSerializer !== "undefined") {
					return new XMLSerializer().serializeToString(xmlDoc.documentElement);
				}
			}
			const htmlDoc = parser.parseFromString(out, "text/html");
			if (htmlDoc.body && htmlDoc.body.querySelectorAll("*").length > 0) {
				sanitizeMermaidDomRoot(htmlDoc.body);
				// Never return broken-out sibling HTML elements from `htmlDoc.body.innerHTML` (MD-C3-P11-1).
				const svgEl = htmlDoc.body.querySelector("svg");
				return svgEl ? svgEl.outerHTML : "";
			}
		} catch {
			// Fall back to already-sanitized string output.
		}
	}
	return out;
}

let mermaidMod: typeof import("mermaid").default | null = null;
let lastConfigKey: string | null = null;
let renderSeq = 0;
/** Serializes `mermaid.initialize()` + `mermaid.render()` so concurrent Light export and Dark Live renders never collide. */
let renderQueue: Promise<unknown> = Promise.resolve();

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
	const next = renderQueue.then(fn, fn);
	renderQueue = next.catch(() => {});
	return next;
}

/** A task of its own: what was started together with this has run by then. */
const nextTask = (): Promise<void> =>
	new Promise((resolve) => {
		if (typeof MessageChannel !== "function") return void setTimeout(resolve, 0);
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(0);
	});

type MermaidApi = Pick<typeof import("mermaid").default, "parse" | "render">;
const warmed = new WeakMap<MermaidApi, Set<string>>();

/**
 * Has Mermaid load what it needs for a diagram before the sandbox is up. Loading takes tasks of its own, in which the
 * app goes on drawing itself, and the sandbox is the whole page's. Nothing of the document's is run here: only the
 * word that names the kind of diagram, and one small chart written here, for the layout.
 */
export async function warmMermaid(mermaid: MermaidApi, code: string): Promise<void> {
	const seen = warmed.get(mermaid) ?? new Set<string>();
	warmed.set(mermaid, seen);
	const body = code.replace(/^\s*---[^\S\n]*\n[\s\S]*?\n[^\S\n]*---[^\S\n]*(?:\n|$)/, "").replace(/^\s*%%[^\n]*$/gm, "");
	const kind = /^\s*([A-Za-z][\w-]*)/.exec(body)?.[1] ?? "";
	if (!seen.size) await mermaid.render("ssl-studio-mermaid-warm", "flowchart TD\n  a[A] --> b[B]").catch(() => undefined);
	seen.add("");
	if (kind && !seen.has(kind)) await mermaid.parse(kind, { suppressErrors: true }).catch(() => undefined);
	seen.add(kind);
	if (code.includes("$$")) await import("katex").catch(() => undefined);
}

/** LRU cache of rendered Mermaid SVGs keyed by `${mode}\0${exportFlag}\0${code}` so typing above a diagram never flashes. */
const SVG_CACHE_MAX = 60;
const svgCache = new Map<string, string>();

function cacheSvg(key: string, svg: string) {
	if (svgCache.has(key)) svgCache.delete(key);
	svgCache.set(key, svg);
	if (svgCache.size > SVG_CACHE_MAX) {
		const oldest = svgCache.keys().next().value;
		if (oldest !== undefined) svgCache.delete(oldest);
	}
}

/** Resolves a concrete computed font-family string (never `var(--ui-font)`) so standalone SVG/PNG exports render reliably. */
function resolvedFontFamily(): string {
	const fallback = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
	if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return fallback;
	const target = document.body ?? document.documentElement;
	const computed = getComputedStyle(target).fontFamily?.trim();
	if (computed && !computed.includes("var(")) return computed;
	const uiVar = getComputedStyle(document.documentElement).getPropertyValue("--ui-font").trim();
	if (uiVar && !uiVar.includes("var(")) return uiVar;
	return fallback;
}

function isDarkEditorTheme(): boolean {
	if (typeof document === "undefined") return true;
	// Prefer editor surface polarity (`dataset.editorTheme`) so Split Warm renders light diagrams on paper!
	const scheme = document.documentElement.dataset.editorTheme ?? document.documentElement.dataset.theme ?? document.documentElement.style.colorScheme;
	if (scheme === "light") return false;
	if (scheme === "dark") return true;
	const bg = getComputedStyle(document.documentElement).getPropertyValue("--editor-bg").trim();
	if (bg.startsWith("#") && (bg.length === 7 || bg.length === 4)) {
		const hex = bg.length === 4 ? `#${bg[1]}${bg[1]}${bg[2]}${bg[2]}${bg[3]}${bg[3]}` : bg;
		const r = Number.parseInt(hex.slice(1, 3), 16);
		const g = Number.parseInt(hex.slice(3, 5), 16);
		const b = Number.parseInt(hex.slice(5, 7), 16);
		return 0.299 * r + 0.587 * g + 0.114 * b < 140;
	}
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

async function renderMermaidSvg(
	code: string,
	forceMode?: "dark" | "light",
	options?: { forExport?: boolean },
): Promise<{ svg?: string; error?: string }> {
	const trimmed = code.trim();
	const mode = forceMode ?? (isDarkEditorTheme() ? "dark" : "light");
	const forExport = Boolean(options?.forExport);
	const cacheKey = `${mode}\0${forExport ? "export" : "live"}\0${trimmed}`;
	const hit = svgCache.get(cacheKey);
	if (hit) {
		cacheSvg(cacheKey, hit);
		return { svg: hit };
	}
	return runSerialized(async () => {
		const recheck = svgCache.get(cacheKey);
		if (recheck) {
			cacheSvg(cacheKey, recheck);
			return { svg: recheck };
		}
		try {
			if (!mermaidMod) {
				const imported = await import("mermaid");
				mermaidMod = imported.default;
			}
			const font = resolvedFontFamily();
			const configKey = `${mode}:${forExport ? "export" : "live"}:${font}`;
			if (lastConfigKey !== configKey) {
				mermaidMod.initialize({
					startOnLoad: false,
					securityLevel: "strict",
					secure: MERMAID_SECURE_KEYS,
					dompurifyConfig: {
						FORBID_TAGS: MERMAID_FORBID_HTML_TAGS,
						FORBID_ATTR: MERMAID_FORBID_HTML_ATTR,
					},
					suppressErrorRendering: true,
					theme: mode === "dark" ? "dark" : "default",
					fontFamily: font,
					...(forExport ? { htmlLabels: false, flowchart: { htmlLabels: false } } : {}),
				});
				lastConfigKey = configKey;
			}
			const id = `ssl-studio-mermaid-${++renderSeq}`;
			const safeCode = sanitizeMermaidSource(trimmed);
			await warmMermaid(mermaidMod, safeCode);
			await nextTask();
			const { svg: rawSvg } = await withMermaidRenderSandbox(id, () => mermaidMod!.render(id, safeCode));
			const svg = sanitizeMermaidSvg(rawSvg);
			cacheSvg(cacheKey, svg);
			return { svg };
		} catch (e: any) {
			return { error: String(e?.message ?? e) };
		}
	});
}

/** Renders a light-mode export-safe SVG (no `<foreignObject>` HTML labels, resolved font-family) for HTML / Print / Packet exports. */
export async function renderMermaidSvgForExport(code: string, mode: "dark" | "light" = "light"): Promise<string | null> {
	const res = await renderMermaidSvg(code, mode, { forExport: true });
	return res.svg ?? null;
}

function parseAbsoluteSvgLength(attr: string | null | undefined): number {
	if (!attr) return 0;
	const trimmed = attr.trim();
	if (!trimmed || trimmed.endsWith("%")) return 0;
	const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i.exec(trimmed);
	const n = Number.parseFloat(match ? match[1]! : trimmed);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseViewBoxDims(
	viewBox: string | { width?: number; height?: number } | null | undefined,
): { width: number; height: number } | null {
	if (!viewBox) return null;
	if (typeof viewBox === "string") {
		const parts = viewBox
			.trim()
			.split(/[\s,]+/)
			.map((p) => Number.parseFloat(p));
		if (parts.length !== 4) return null;
		const w = Number.isFinite(parts[2]) && parts[2]! > 0 ? parts[2]! : 0;
		const h = Number.isFinite(parts[3]) && parts[3]! > 0 ? parts[3]! : 0;
		return w > 0 || h > 0 ? { width: w, height: h } : null;
	}
	const w = Number.isFinite(viewBox.width) && (viewBox.width ?? 0) > 0 ? viewBox.width! : 0;
	const h = Number.isFinite(viewBox.height) && (viewBox.height ?? 0) > 0 ? viewBox.height! : 0;
	return w > 0 || h > 0 ? { width: w, height: h } : null;
}

/**
 * Resolves concrete pixel dimensions for rasterizing a Mermaid SVG to PNG.
 * Prefers positive `viewBox` dimensions (preventing `width="100%"` from parsing as `100px`),
 * ignores `%`-suffixed attributes, then falls back to numeric `width`/`height` or 800×480.
 */
export function resolveMermaidSvgDimensions(
	svgAttrW: string | null | undefined,
	svgAttrH: string | null | undefined,
	viewBox?: string | { width?: number; height?: number } | null,
): { width: number; height: number } {
	const vb = parseViewBoxDims(viewBox);
	const attrW = parseAbsoluteSvgLength(svgAttrW);
	const attrH = parseAbsoluteSvgLength(svgAttrH);
	const width = (vb && vb.width > 0 ? vb.width : 0) || attrW || 800;
	const height = (vb && vb.height > 0 ? vb.height : 0) || attrH || 480;
	return { width, height };
}

/** Rasterizes a Mermaid SVG string into a 2x PNG Blob for pasting into Jira/Confluence/Teams or downloading. */
export async function mermaidSvgToPngBlob(svg: string, mode?: "dark" | "light"): Promise<Blob | null> {
	if (typeof document === "undefined") return null;
	const holder = document.createElement("div");
	holder.innerHTML = sanitizeMermaidSvg(svg);
	const svgEl = holder.querySelector("svg");
	if (!svgEl) return null;
	if (!svgEl.getAttribute("xmlns")) svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");
	const vb = svgEl.viewBox?.baseVal;
	const vbInput = vb && (vb.width > 0 || vb.height > 0) ? vb : svgEl.getAttribute("viewBox");
	const { width: w, height: h } = resolveMermaidSvgDimensions(
		svgEl.getAttribute("width"),
		svgEl.getAttribute("height"),
		vbInput,
	);
	svgEl.setAttribute("width", String(Math.ceil(w)));
	svgEl.setAttribute("height", String(Math.ceil(h)));
	const xml = new XMLSerializer().serializeToString(svgEl);
	const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
	const dark = mode ? mode === "dark" : isDarkEditorTheme();
	return new Promise<Blob | null>((resolve) => {
		// Not `new Image()`: while another chart is drawn that one takes no address (`withMermaidRenderSandbox`).
		const img = document.createElement("img");
		img.onload = () => {
			try {
				const scale = 2;
				const canvas = document.createElement("canvas");
				canvas.width = Math.max(1, Math.ceil(w * scale));
				canvas.height = Math.max(1, Math.ceil(h * scale));
				const ctx = canvas.getContext("2d");
				if (!ctx) return resolve(null);
				ctx.fillStyle = dark ? "#1e1e1e" : "#ffffff";
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				ctx.scale(scale, scale);
				ctx.drawImage(img, 0, 0, w, h);
				canvas.toBlob((blob) => resolve(blob), "image/png");
			} catch {
				resolve(null);
			}
		};
		img.onerror = () => resolve(null);
		img.src = svgDataUrl;
	});
}

/** What stands around the drawing in its zoom window: the bar above it, and the margins of the stage and the sheet. */
const AROUND = { width: 96, height: 136 };

/** The size of a drawing's own, and how much of that size shows all of it in a window: never more than its own. */
export function mermaidFit(svg: string, windowWidth: number, windowHeight: number): { width: number; fit: number } {
	const own = parseViewBoxDims(/\bviewBox="([^"]+)"/.exec(svg)?.[1]);
	if (!own?.width) return { width: 800, fit: 1 };
	const fit = Math.min(1, (windowWidth - AROUND.width) / own.width, own.height ? (windowHeight - AROUND.height) / own.height : 1);
	return { width: Math.ceil(own.width), fit: Math.max(0.05, Math.floor(fit * 100) / 100) };
}

/** Downloads an SVG or PNG blob via an ephemeral anchor link. */
function downloadMermaidBlob(blob: Blob, filename: string) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copies a rendered Mermaid diagram as PNG to clipboard (re-rendering with `htmlLabels: false` when `code` is provided to prevent canvas taint). */
export async function copyMermaidAsPng(svg: string, code?: string): Promise<"copied" | "downloaded" | "failed"> {
	const mode = isDarkEditorTheme() ? "dark" : "light";
	let exportSvg = svg;
	if (code?.trim()) {
		const rendered = await renderMermaidSvgForExport(code, mode);
		if (rendered) exportSvg = rendered;
	}
	const blob = await mermaidSvgToPngBlob(exportSvg, mode);
	if (!blob) return "failed";
	try {
		if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
			await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
			return "copied";
		}
	} catch {
		// Fall through to file download when clipboard image write is blocked.
	}
	downloadMermaidBlob(blob, "diagram.png");
	return "downloaded";
}

export class MermaidWidget extends WidgetType {
	constructor(
		private readonly code: string,
		private readonly readOnly: boolean,
		private readonly themeVer: number,
	) {
		super();
	}

	/** Intentionally ignores document offsets (`from`/`to`) so typing above a diagram never tears down & flashes the SVG. */
	eq(other: MermaidWidget): boolean {
		return other.code === this.code && other.readOnly === this.readOnly && other.themeVer === this.themeVer;
	}

	toDOM(view: EditorView): HTMLElement {
		const card = document.createElement("div");
		card.className = "cm-md-mermaid-card";
		card.setAttribute("contenteditable", "false");

		const head = document.createElement("div");
		head.className = "cm-md-mermaid-head";
		const badge = document.createElement("span");
		badge.className = "cm-md-code-lang";
		badge.textContent = "mermaid";

		const actions = document.createElement("span");
		actions.className = "cm-md-code-actions";
		let currentSvg = "";

		const openLightbox = () => {
			if (!currentSvg) return;
			view.state.facet(liveCallbacksFacet)?.onOpenMermaidLightbox?.({ svg: currentSvg, code: this.code });
		};

		const zoomBtn = document.createElement("button");
		zoomBtn.type = "button";
		zoomBtn.className = "cm-md-code-btn";
		zoomBtn.textContent = "Zoom";
		zoomBtn.title = "Open interactive Zoom / Pan diagram lightbox";
		zoomBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		zoomBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			openLightbox();
		});
		actions.append(zoomBtn);

		const svgBtn = document.createElement("button");
		svgBtn.type = "button";
		svgBtn.className = "cm-md-code-btn";
		svgBtn.textContent = "SVG";
		svgBtn.title = "Copy rendered SVG markup";
		svgBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		svgBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			const mode = isDarkEditorTheme() ? "dark" : "light";
			void renderMermaidSvgForExport(this.code, mode).then((exportSvg) => {
				const out = exportSvg || currentSvg;
				if (!out) return;
				view.state.facet(liveCallbacksFacet)?.onCopyCode(out);
				if (!svgBtn.isConnected) return;
				svgBtn.textContent = "Copied";
				setTimeout(() => {
					if (svgBtn.isConnected) svgBtn.textContent = "SVG";
				}, 1400);
			});
		});
		actions.append(svgBtn);

		const pngBtn = document.createElement("button");
		pngBtn.type = "button";
		pngBtn.className = "cm-md-code-btn";
		pngBtn.textContent = "PNG";
		pngBtn.title = "Copy diagram as PNG (for Jira / Confluence / Teams)";
		pngBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		pngBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (!currentSvg && !this.code.trim()) return;
			void copyMermaidAsPng(currentSvg, this.code).then((res) => {
				if (!pngBtn.isConnected) return;
				pngBtn.textContent = res === "copied" ? "Copied" : res === "downloaded" ? "Saved" : "Failed";
				setTimeout(() => {
					if (pngBtn.isConnected) pngBtn.textContent = "PNG";
				}, 1400);
			});
		});
		actions.append(pngBtn);

		if (!this.readOnly) {
			const editBtn = document.createElement("button");
			editBtn.type = "button";
			editBtn.className = "cm-md-code-btn";
			editBtn.textContent = "Edit";
			editBtn.title = "Edit Mermaid diagram source";
			editBtn.addEventListener("mousedown", (e) => {
				e.preventDefault();
				e.stopPropagation();
			});
			editBtn.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				const pos = Math.min(view.posAtDOM(card), view.state.doc.length);
				const line = view.state.doc.lineAt(pos);
				view.focus();
				view.dispatch({
					selection: EditorSelection.cursor(line.from),
					effects: setRawEditBlockEffect.of({ from: line.from, to: line.to }),
				});
			});
			actions.append(editBtn);
		}

		const copyBtn = document.createElement("button");
		copyBtn.type = "button";
		copyBtn.className = "cm-md-code-btn";
		copyBtn.textContent = "Source";
		copyBtn.title = "Copy Mermaid source text";
		copyBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		copyBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			view.state.facet(liveCallbacksFacet)?.onCopyCode(this.code);
			copyBtn.textContent = "Copied";
			setTimeout(() => {
				if (copyBtn.isConnected) copyBtn.textContent = "Source";
			}, 1400);
		});
		actions.append(copyBtn);

		head.append(badge, actions);

		const stage = document.createElement("div");
		stage.className = "cm-md-mermaid-stage";
		stage.title = this.readOnly ? "Click to zoom diagram" : "Double-click to zoom diagram";
		stage.addEventListener(this.readOnly ? "click" : "dblclick", (e) => {
			e.preventDefault();
			e.stopPropagation();
			openLightbox();
		});

		const mode = isDarkEditorTheme() ? "dark" : "light";
		const cached = svgCache.get(`${mode}\0live\0${this.code.trim()}`);
		if (cached) {
			currentSvg = cached;
			stage.innerHTML = cached;
		} else {
			const loading = document.createElement("span");
			loading.className = "cm-md-mermaid-loading";
			loading.textContent = "Rendering diagram…";
			stage.append(loading);
			void renderMermaidSvg(this.code, mode).then(({ svg, error }) => {
				if (!stage.isConnected) return;
				if (svg) {
					currentSvg = svg;
					stage.classList.remove("is-error");
					stage.innerHTML = svg;
				} else {
					stage.textContent = "";
					stage.classList.add("is-error");
					const err = document.createElement("div");
					err.className = "cm-md-mermaid-error";
					const parsed = extractMermaidErrorLine(error ?? "syntax error");
					err.textContent = parsed.line
						? `Mermaid syntax error on line ${parsed.line}: ${parsed.message}`
						: `Mermaid diagram could not be rendered: ${parsed.message}`;
					const pre = document.createElement("pre");
					pre.textContent = this.code;
					stage.append(err, pre);
				}
			});
		}

		card.append(head, stage);
		return card;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

/** Extracts a 1-based diagram line number and clean summary from a Mermaid parser/lexer error message. */
export function extractMermaidErrorLine(rawError: string): { line: number | null; message: string } {
	const text = (rawError || "").replace(/\r\n?/g, "\n").trim();
	if (!text) return { line: null, message: "Syntax error" };
	const lineMatch =
		/(?:parse|lexical|syntax)?\s*error(?:\s+in\s+[^\n:]+)?\s+on\s+line\s+(\d+)/i.exec(text) ??
		/\bline\s+(\d+)\b/i.exec(text);
	const parsedLine = lineMatch ? Number.parseInt(lineMatch[1]!, 10) : NaN;
	const line = Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : null;
	const lines = text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !/^mermaid version\b/i.test(l) && !/^[-^~]+$/.test(l));
	const summary = lines.slice(0, 2).join(" — ");
	return { line, message: summary.length > 220 ? `${summary.slice(0, 219)}…` : summary || "Syntax error" };
}

type LivePreviewCtrl = {
	view: EditorView;
	code: string;
	themeVer: number;
	bodyStartLine: number;
	closeLine: number;
	lastSvg: string;
	reqSeq: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	statusEl: HTMLSpanElement;
	errEl: HTMLDivElement;
	stageEl: HTMLDivElement;
	zoomBtn: HTMLButtonElement;
	scheduleRender: (immediate?: boolean) => void;
};

type LivePreviewDom = HTMLDivElement & { __mermaidLive?: LivePreviewCtrl };

/**
 * Debounced live preview card rendered directly below a ```` ```mermaid ```` fence while editing it.
 * Uses `updateDOM` to keep the last valid SVG visible with zero flicker as the user types, and surfaces
 * extracted Mermaid syntax error line numbers with 1-click jump back to the offending diagram line.
 */
export class MermaidLivePreviewWidget extends WidgetType {
	constructor(
		private readonly code: string,
		private readonly themeVer: number,
		private readonly bodyStartLine: number,
		private readonly closeLine: number,
	) {
		super();
	}

	eq(other: MermaidLivePreviewWidget): boolean {
		return (
			other.code === this.code &&
			other.themeVer === this.themeVer &&
			other.bodyStartLine === this.bodyStartLine &&
			other.closeLine === this.closeLine
		);
	}

	updateDOM(dom: HTMLElement, view: EditorView): boolean {
		const host = dom as LivePreviewDom;
		const ctrl = host.__mermaidLive;
		if (!ctrl) return false;
		const changed = ctrl.code !== this.code || ctrl.themeVer !== this.themeVer;
		ctrl.view = view;
		ctrl.code = this.code;
		ctrl.themeVer = this.themeVer;
		ctrl.bodyStartLine = this.bodyStartLine;
		ctrl.closeLine = this.closeLine;
		if (changed) ctrl.scheduleRender(false);
		return true;
	}

	toDOM(view: EditorView): HTMLElement {
		const card = document.createElement("div") as LivePreviewDom;
		card.className = "cm-md-mermaid-card cm-md-mermaid-live-preview";
		card.setAttribute("contenteditable", "false");

		const head = document.createElement("div");
		head.className = "cm-md-mermaid-head";

		const titleWrap = document.createElement("span");
		titleWrap.className = "cm-md-mermaid-live-title";
		const badge = document.createElement("span");
		badge.className = "cm-md-code-lang";
		badge.textContent = "mermaid";
		const statusEl = document.createElement("span");
		statusEl.className = "cm-md-mermaid-live-status";
		statusEl.textContent = "Live preview";
		titleWrap.append(badge, statusEl);

		const actions = document.createElement("span");
		actions.className = "cm-md-code-actions";

		const zoomBtn = document.createElement("button");
		zoomBtn.type = "button";
		zoomBtn.className = "cm-md-code-btn";
		zoomBtn.textContent = "Zoom";
		zoomBtn.title = "Open interactive Zoom / Pan diagram lightbox";
		zoomBtn.disabled = true;

		const doneBtn = document.createElement("button");
		doneBtn.type = "button";
		doneBtn.className = "cm-md-code-btn";
		doneBtn.textContent = "Done";
		doneBtn.title = "Finish editing Mermaid source and collapse to rendered diagram";

		actions.append(zoomBtn, doneBtn);
		head.append(titleWrap, actions);

		const errEl = document.createElement("div");
		errEl.className = "cm-md-mermaid-err-banner";
		errEl.hidden = true;

		const stageEl = document.createElement("div");
		stageEl.className = "cm-md-mermaid-stage";
		stageEl.title = "Double-click to open diagram zoom viewer";

		card.append(head, errEl, stageEl);

		const ctrl: LivePreviewCtrl = {
			view,
			code: this.code,
			themeVer: this.themeVer,
			bodyStartLine: this.bodyStartLine,
			closeLine: this.closeLine,
			lastSvg: "",
			reqSeq: 0,
			timer: undefined,
			statusEl,
			errEl,
			stageEl,
			zoomBtn,
			scheduleRender: () => {},
		};
		card.__mermaidLive = ctrl;

		const jumpToDiagramLine = (relLine: number) => {
			const doc = ctrl.view.state.doc;
			const targetLineNum = Math.max(1, Math.min(doc.lines, ctrl.bodyStartLine + relLine - 1));
			const ln = doc.line(targetLineNum);
			ctrl.view.focus();
			ctrl.view.dispatch({
				selection: EditorSelection.cursor(ln.from),
				effects: EditorView.scrollIntoView(ln.from, { y: "center" }),
			});
		};

		const showError = (rawError: string) => {
			const parsed = extractMermaidErrorLine(rawError);
			ctrl.errEl.textContent = "";
			const icon = document.createElement("span");
			icon.className = "codicon-glyph";
			icon.setAttribute("aria-hidden", "true");
			icon.textContent = "\uea87";
			ctrl.errEl.append(icon);
			if (parsed.line !== null) {
				const lineBtn = document.createElement("button");
				lineBtn.type = "button";
				lineBtn.className = "cm-md-mermaid-err-line-btn";
				lineBtn.textContent = `Line ${parsed.line}`;
				lineBtn.title = `Jump to diagram line ${parsed.line} (document line ${ctrl.bodyStartLine + parsed.line - 1})`;
				lineBtn.addEventListener("mousedown", (e) => {
					e.preventDefault();
					e.stopPropagation();
				});
				lineBtn.addEventListener("click", (e) => {
					e.preventDefault();
					e.stopPropagation();
					jumpToDiagramLine(parsed.line!);
				});
				ctrl.errEl.append(lineBtn);
			}
			const msg = document.createElement("span");
			msg.className = "cm-md-mermaid-err-msg";
			msg.textContent = parsed.message;
			ctrl.errEl.append(msg);
			ctrl.errEl.hidden = false;
			ctrl.statusEl.textContent = parsed.line !== null ? `Error · line ${parsed.line}` : "Syntax error";
			ctrl.statusEl.classList.add("is-error");
			if (ctrl.lastSvg) {
				ctrl.stageEl.classList.add("is-stale");
			} else {
				ctrl.stageEl.textContent = "";
				ctrl.stageEl.classList.remove("is-stale");
			}
		};

		const applySuccess = (svg: string) => {
			ctrl.lastSvg = svg;
			ctrl.zoomBtn.disabled = false;
			ctrl.errEl.hidden = true;
			ctrl.statusEl.textContent = "Live preview";
			ctrl.statusEl.classList.remove("is-error");
			ctrl.stageEl.classList.remove("is-stale");
			ctrl.stageEl.innerHTML = svg;
		};

		const runRender = (codeSnapshot: string, seq: number) => {
			const trimmed = codeSnapshot.trim();
			if (!trimmed) {
				ctrl.errEl.hidden = true;
				ctrl.statusEl.textContent = "Empty diagram";
				ctrl.statusEl.classList.remove("is-error");
				ctrl.stageEl.classList.remove("is-stale");
				ctrl.stageEl.textContent = "";
				const empty = document.createElement("span");
				empty.className = "cm-md-mermaid-loading";
				empty.textContent = "Type Mermaid syntax above to preview live…";
				ctrl.stageEl.append(empty);
				ctrl.lastSvg = "";
				ctrl.zoomBtn.disabled = true;
				return;
			}
			const mode = isDarkEditorTheme() ? "dark" : "light";
			const cached = svgCache.get(`${mode}\0live\0${trimmed}`);
			if (cached) {
				applySuccess(cached);
				return;
			}
			void renderMermaidSvg(trimmed, mode).then(({ svg, error }) => {
				if (!card.isConnected || seq !== ctrl.reqSeq) return;
				if (svg) applySuccess(svg);
				else showError(error ?? "Syntax error");
			});
		};

		ctrl.scheduleRender = (immediate = false) => {
			clearTimeout(ctrl.timer);
			const seq = ++ctrl.reqSeq;
			const trimmed = ctrl.code.trim();
			const mode = isDarkEditorTheme() ? "dark" : "light";
			if (!trimmed || svgCache.has(`${mode}\0live\0${trimmed}`)) {
				runRender(ctrl.code, seq);
				return;
			}
			ctrl.statusEl.textContent = "Updating…";
			ctrl.statusEl.classList.remove("is-error");
			if (!ctrl.lastSvg) {
				ctrl.stageEl.textContent = "";
				const loading = document.createElement("span");
				loading.className = "cm-md-mermaid-loading";
				loading.textContent = "Rendering preview…";
				ctrl.stageEl.append(loading);
			}
			if (immediate) {
				runRender(ctrl.code, seq);
			} else {
				ctrl.timer = setTimeout(() => {
					ctrl.timer = undefined;
					if (card.isConnected && seq === ctrl.reqSeq) runRender(ctrl.code, seq);
				}, 260);
			}
		};

		zoomBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		zoomBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (!ctrl.lastSvg) return;
			ctrl.view.state.facet(liveCallbacksFacet)?.onOpenMermaidLightbox?.({ svg: ctrl.lastSvg, code: ctrl.code });
		});

		stageEl.addEventListener("dblclick", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (!ctrl.lastSvg) return;
			ctrl.view.state.facet(liveCallbacksFacet)?.onOpenMermaidLightbox?.({ svg: ctrl.lastSvg, code: ctrl.code });
		});

		doneBtn.addEventListener("mousedown", (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		doneBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			const doc = ctrl.view.state.doc;
			if (ctrl.closeLine < doc.lines) {
				const nextLine = doc.line(ctrl.closeLine + 1);
				ctrl.view.focus();
				ctrl.view.dispatch({
					selection: EditorSelection.cursor(nextLine.from),
					effects: [setRawEditBlockEffect.of(null), EditorView.scrollIntoView(nextLine.from, { y: "nearest" })],
				});
			} else {
				const endPos = doc.length;
				ctrl.view.focus();
				ctrl.view.dispatch({
					changes: { from: endPos, to: endPos, insert: "\n" },
					selection: EditorSelection.cursor(endPos + 1),
					effects: setRawEditBlockEffect.of(null),
					userEvent: "input",
				});
			}
		});

		ctrl.scheduleRender(true);
		return card;
	}

	destroy(dom: HTMLElement): void {
		const ctrl = (dom as LivePreviewDom).__mermaidLive;
		if (ctrl?.timer !== undefined) {
			clearTimeout(ctrl.timer);
			ctrl.timer = undefined;
		}
	}

	ignoreEvent(): boolean {
		return true;
	}
}

export const mermaidLivePreviewTheme = EditorView.baseTheme({
	".cm-md-mermaid-live-preview": {
		marginTop: "6px",
		borderStyle: "dashed",
	},
	".cm-md-mermaid-live-title": {
		display: "inline-flex",
		alignItems: "center",
		gap: "8px",
	},
	".cm-md-mermaid-live-status": {
		fontSize: "var(--text-xs, 11px)",
		color: "var(--editor-muted, var(--muted))",
		fontWeight: "500",
	},
	".cm-md-mermaid-live-status.is-error": {
		color: "var(--error)",
	},
	".cm-md-mermaid-err-banner": {
		display: "flex",
		alignItems: "center",
		gap: "6px",
		padding: "6px 10px",
		borderBottom: "1px solid color-mix(in srgb, var(--error) 35%, transparent)",
		backgroundColor: "color-mix(in srgb, var(--error) 10%, transparent)",
		color: "var(--error)",
		fontFamily: "var(--ui-font)",
		fontSize: "var(--text-xs, 12px)",
		lineHeight: "1.4",
	},
	".cm-md-mermaid-err-line-btn": {
		flex: "none",
		padding: "1px 6px",
		borderRadius: "var(--radius-sm, 4px)",
		border: "1px solid color-mix(in srgb, var(--error) 45%, transparent)",
		backgroundColor: "color-mix(in srgb, var(--error) 14%, transparent)",
		color: "var(--error)",
		fontFamily: "var(--code-font, ui-monospace, monospace)",
		fontSize: "11px",
		fontWeight: "600",
		cursor: "pointer",
	},
	".cm-md-mermaid-err-msg": {
		minWidth: "0",
		overflowWrap: "anywhere",
	},
	".cm-md-mermaid-stage.is-stale": {
		opacity: "0.45",
	},
});
