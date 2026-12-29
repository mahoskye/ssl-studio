// A reply rendered as Markdown, the way the reading view renders a document:
// marked, then DOMPurify, then the columns that must not wrap (ADR 0008), by the
// same step (editor/markdownHtml.ts), plus clickable [[wikilinks]], ticket keys,
// and file#L12 / file#heading anchors.
import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";
import { snapshot } from "solid-js";
import { escapeHtml } from "../../shared/docExport";
import { findHeadingLine } from "../../shared/markdownEdit";
import { isFenceClose, matchFenceOpen } from "../../shared/markdownFences";
import { docByName, namedLink } from "../../shared/namedLinks";
import { baseName, isInside, relativeTo, resolvePath } from "../../shared/paths";
import type { DocFile, Workspace } from "../../shared/protocol";
import { parseSafeHttpUrl } from "../../shared/safeUrl";
import { backend } from "../backend";
import { DRAWN, finishMarkdown, type NameResolver, type TicketRef } from "../editor/markdownHtml";
import { searchFor } from "../panels/Search";
import { isAllowedContextPath } from "../plan/assist";
import { docs } from "../project";
import { canonical, documents, folderForPath, isInsideWorkspace, openFile, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";

/**
 * A reply is a model's words, and may repeat text it was shown. Nothing in it
 * may load from the network or take input: an image address can carry data out.
 */
const FORBIDDEN = [
	"img", "picture", "source", "video", "audio", "iframe", "object", "embed",
	"form", "input", "button", "select", "textarea", "style", "svg", "math",
	"canvas", "dialog", "area", "track",
];

const FORBIDDEN_ATTRS = [
	"style", "background", "poster", "src", "srcset", "ping",
	"action", "formaction", "popover", "popovertarget", "command", "commandfor",
	"target", "hidden", "bgcolor",
	// How the window's own styles and scripts find things (see replyKeepsAttribute).
	"id", "name",
];

export const REPLY_PURIFY_CONFIG = {
	FORBID_TAGS: FORBIDDEN,
	FORBID_ATTR: FORBIDDEN_ATTRS,
	ALLOW_DATA_ATTR: false,
	// The hyphens are escaped: unescaped, `.-:` was a range (it took in `/` and the digits and left `-` out), so a
	// link to `docs/spec.md` or `spec2.md` lost its address while `ms-msdt:` and `search-ms:` kept theirs.
	// Require `//` + non-slash/backslash host on `http(s):` and `file-ref://`, and reject protocol-relative `//`, UNC `\\`, and mixed `/\`/`\/`.
	ALLOWED_URI_REGEXP: /^(?:(?:https?:\/\/[^/\\]|(?:mailto|ticket|wiki):|file-ref:\/\/)|(?![/\\]{2})[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

/**
 * Whether an element of a reply keeps an attribute the lists above let through. A class is how the window's own
 * styles are given, and a reply is not the window: `<div class="overlay"><div class="dialog">…` drew itself over
 * the whole window as one of the app's dialogs, with a live link in it, and came back with the saved conversation.
 * The classes kept are the two the Markdown renderer writes itself: a code block's language, which the highlighter
 * reads, and the drawn box of a task (`DRAWN`), on a span and spelled exactly as it is written there.
 */
export function replyKeepsAttribute(tag: string, name: string, value: string): boolean {
	const attr = name.toLowerCase();
	if (attr === "id" || attr === "name" || attr === "target") return false;
	if (attr === "href") {
		if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
		const trimmed = value.trim();
		if (/^[/\\]{2}/.test(trimmed)) return false;
		if (/^https?:/i.test(trimmed)) return parseSafeHttpUrl(trimmed) !== null;
		return true;
	}
	const element = tag.toLowerCase();
	// Only the drawn box of a task says what it is, in the words it is written with: a paragraph with a role of its own is a
	// dialog or an alert to a screen reader, and a label of its own is read out in place of what stands there.
	if (attr === "role" || attr.startsWith("aria-")) return element === "span" && (attr === "role" ? value === "img" : attr === "aria-label" && /^(?:Done|Not done)$/.test(value));
	if (attr === "class") {
		return (element === "code" && /^language-[\w+#.-]+$/.test(value)) || (element === "span" && /^task-box(?: checked)?$/.test(value));
	}
	return true;
}

/** The elements that a reply may write as HTML: they lay words out, and show every word that stands in them. */
const LAYS_OUT = "a|abbr|b|blockquote|br|caption|center|code|dd|del|details|div|dl|dt|em|figcaption|figure|h[1-6]|hr|i|ins|kbd|li|mark|ol|p|pre|s|samp|small|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|wbr";
/** A comment with its end. */
const NOTE = "<!--(?:(?!<!--)[^])*?-->";
/** One whole tag of these with its attributes, or a comment. Neither goes on past the next one, so many that are left open are read once. */
const REPLY_HTML = new RegExp(`${NOTE}|</?(${LAYS_OUT})(?:\\s+[a-z_:][\\w.:-]*(?:\\s*=\\s*(?:"[^"<]*"|'[^'<]*'|[^\\s"'=<>\`]+))?)*\\s*/?>`, "iy");
/** The elements that the reply at hand also ends somewhere, by their names, and those that have no end. */
let ended = new Set<string>();

/** Whether HTML that a reply may write begins at `at`. Any other "<" is a sign like the rest of the words. */
function isReplyHtml(text: string, at: number): boolean {
	REPLY_HTML.lastIndex = at;
	const tag = REPLY_HTML.exec(text);
	return tag !== null && (tag[1] === undefined || ended.has(tag[1].toLowerCase()));
}
/** Such HTML without its comments: the sanitiser takes a whole paragraph out that has a comment and a "<" of its words in it. */
const othersAsWords = (written: string) => {
	const html = written.replace(new RegExp(NOTE, "g"), "");
	return html.replace(/</g, (sign, at: number) => (isReplyHtml(html, at) ? sign : "&lt;"));
};

/** What of a token of Markdown is looked at and marked here. */
type Drawn = { type?: string; raw?: string; within?: boolean; tokens?: Drawn[] };
/** Marks all that stands in a link, at whatever depth: one that is written as Markdown, or as HTML between its two ends. */
function markInLink(token: Drawn) {
	let open = token.within || token.type === "link";
	for (const inside of token.tokens ?? []) {
		if (inside.type === "html") open = token.within || token.type === "link" || (/^<a\s/i.test(inside.raw ?? "") ? true : /^<\/a\b/i.test(inside.raw ?? "") ? false : open);
		inside.within = open;
	}
}

/** What a picture is called that the reply gives no words: its file's name as it is read, and nothing where it is written into the reply itself. */
function pictureName(href: string): string {
	if (/^data:/i.test(href)) return "";
	const name = baseName(href.replace(/[?#].*$/s, ""));
	try {
		return decodeURIComponent(name);
	} catch {
		return name;
	}
}

/**
 * Nothing that a reply says is lost without a word. A name in angle brackets (`<gauge>`), a tag that is cut short or that
 * nothing ends, and an element that hides or loads something are shown as the words they are, and what comes after them
 * is laid out like the rest: the sanitiser took such a tag out, and often all that followed it.
 */
const replyMarkdown = new Marked(DRAWN, {
	tokenizer: {
		// False is "as ever", and undefined "no HTML here": the text goes on to the paragraphs, the links and the words.
		html: (text) => (isReplyHtml(text, /^ */.exec(text)![0].length) ? false : undefined),
		tag: (text) => (isReplyHtml(text, 0) ? false : undefined),
	},
	// A picture that stands for the words of a link is those words: a link in a link is none.
	walkTokens: (token) => markInLink(token as Drawn),
	renderer: {
		html: ({ text }) => othersAsWords(text),
		// Nothing in a reply loads by itself (`FORBIDDEN`): a picture is a link to it, with what the reply calls it. One without
		// an address, or that is written into the reply as data, has nowhere to go and is only its words.
		image: ({ href, text, within }: Tokens.Image & Drawn) => {
			const said = escapeHtml(["Picture", text.trim() || pictureName(href)].filter(Boolean).join(": "));
			return within || !href.trim() || /^data:/i.test(href) ? said : `<a href="${escapeHtml(href)}">${said}</a>`;
		},
		// The words in a `<code>` or a `<pre>` that the reply wrote come here as they were written.
		text: (token) => ("escaped" in token && token.escaped ? othersAsWords(token.text) : false),
	},
});

/** A reply's Markdown as HTML, before it is cleaned: what the sanitiser is given. */
export function replyMarkup(text: string): string {
	ended = new Set(["br", "hr", "wbr", ...Array.from(text.matchAll(/<\/([a-z][a-z0-9]*)\s*>/gi), (end) => end[1]!.toLowerCase())]);
	return replyMarkdown.parse(rewriteFileLinksBeforeParse(text), { async: false, gfm: true }) as string;
}

let replySanitizer: typeof DOMPurify | undefined;

/** A sanitiser of the replies' own: the rule above is a hook, and a hook on the shared one would strip the classes of every rendered document. */
function sanitizer(): typeof DOMPurify {
	if (!replySanitizer) {
		replySanitizer = typeof window === "undefined" ? DOMPurify : DOMPurify(window);
		if (replySanitizer !== DOMPurify && typeof replySanitizer.addHook === "function") {
			replySanitizer.addHook("uponSanitizeAttribute", (node, data) => {
				if (!replyKeepsAttribute(node.nodeName, data.attrName, data.attrValue)) data.keepAttr = false;
			});
		}
	}
	return replySanitizer;
}

const WORKSPACE_FILE_EXT = "(?:ssl|srvscr|ds|sql|ddl|pks|pkb|xfd|hl7|astm|ini|config|svg|md|markdown|csv|tsv|tab|json|toml|ya?ml|xml|xsd|txt|ts|tsx|js|css)";
const SINGLE_FILE_COLON_LINK_RE = new RegExp(`\\[([^\\]]+)\\]\\(([^\\s()/:]+\\.${WORKSPACE_FILE_EXT}:\\d+(?:-\\d+)?)\\)`, "gi");
// Require non-whitespace path tokens so prose commands like `` `open foo.ssl` `` are never falsely linkified.
const BACKTICK_PATH_RE = new RegExp("`([A-Za-z0-9_./\\\\-]+\\." + WORKSPACE_FILE_EXT + "(?::\\d+(?:-\\d+)?|#L\\d+(?:-L?\\d+)?)?)`", "gi");

/** Finds `[label](url)` Markdown link ranges on a line so backtick auto-linkification never nests links inside links. */
function existingLinkRanges(line: string): [number, number][] {
	const ranges: [number, number][] = [];
	for (const m of line.matchAll(/\[[^\]]+\]\([^)\n]+\)/g)) {
		if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
	}
	return ranges;
}

/**
 * Protects single-filename `:line` links (`[foo.ssl:42](foo.ssl:42)`) and backticked workspace paths
 * from being mangled as unknown URI schemes by DOMPurify, turning them into clickable `file-ref://` links.
 */
export function rewriteFileLinksBeforeParse(text: string): string {
	// Skip fenced code blocks while rewriting prose lines.
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	let fence: { ch: "`" | "~"; len: number } | null = null;
	const out: string[] = [];
	for (const line of lines) {
		if (!fence) {
			const open = matchFenceOpen(line);
			if (open) {
				fence = open;
				out.push(line);
				continue;
			}
		} else {
			if (isFenceClose(line, fence)) fence = null;
			out.push(line);
			continue;
		}
		let next = line.replace(SINGLE_FILE_COLON_LINK_RE, (_, label: string, ref: string) => `[${label}](file-ref://${encodeURIComponent(ref)})`);
		// Linkify standalone backticked workspace file paths (skipping anything inside existing `[...](...)` links or multi-backtick code spans).
		const linkSpans = next.includes("](") ? existingLinkRanges(next) : [];
		next = next.replace(BACKTICK_PATH_RE, (full, ref: string, offset: number, whole: string) => {
			if ((offset > 0 && whole[offset - 1] === "`") || whole[offset + full.length] === "`") return full;
			if (linkSpans.some(([from, to]) => offset >= from && offset < to)) return full;
			const trimmed = ref.trim();
			if (!trimmed || /^\s|\s$/.test(ref)) return full;
			return `[\`${trimmed}\`](file-ref://${encodeURIComponent(trimmed)})`;
		});
		out.push(next);
	}
	return out.join("\n");
}

export type ReplyLinkIndex = {
	fingerprint: string;
	tickets: TicketRef[];
	named: NameResolver;
};

/** Precomputes ticket and wikilink resolvers once per doc-list metadata change so rendering N replies never re-scans `docs()`. */
export function buildReplyLinkIndex(all: readonly DocFile[], root?: string): ReplyLinkIndex {
	const existing = all.filter((d) => d.exists);
	const tickets: TicketRef[] = [];
	const sigParts: string[] = [root ?? ""];
	for (const d of existing) {
		sigParts.push(`${d.path}\0${d.name}\0${d.title ?? ""}\0${d.status ?? ""}\0${d.group}\0${d.ticket ?? ""}`);
		if (d.group === "tickets" && d.ticket) {
			tickets.push({
				key: d.ticket,
				href: `ticket:${encodeURIComponent(d.ticket)}`,
				about: [d.ticket, d.title, d.status ? `(${d.status})` : ""].filter(Boolean).join(" — "),
			});
		}
	}
	const named: NameResolver = (name) => {
		const parsed = namedLink(name);
		if (!parsed) return null;
		const found = root ? docByName(parsed.name, existing, root) : null;
		if (!found) return null;
		return {
			href: `wiki:${encodeURIComponent(name)}`,
			about: [found.title || found.name, found.status ? `(${found.status})` : ""].filter(Boolean).join(" "),
		};
	};
	return { fingerprint: sigParts.join("\n"), tickets, named };
}

/** Post-processes already-DOMPurify-sanitized reply HTML without running KaTeX `renderMath` (CTR-09, C3-10). */
export function finishReplyHtml(cleanHtml: string, index?: ReplyLinkIndex): string {
	const resolved = index ?? buildReplyLinkIndex(docs(), state.workspace?.root);
	return finishMarkdown(cleanHtml, {
		tickets: resolved.tickets.length ? resolved.tickets : undefined,
		named: resolved.named,
		math: false,
	});
}

/** Clean HTML for a reply. Resolves [[wikilinks]], ticket keys, and workspace file paths as safe clickable links. */
export function renderReply(text: string, index?: ReplyLinkIndex): string {
	const resolved = index ?? buildReplyLinkIndex(docs(), state.workspace?.root);
	const clean = sanitizer().sanitize(replyMarkup(text), REPLY_PURIFY_CONFIG);
	return nameBreaks(finishReplyHtml(clean, resolved));
}

/** Lets a name in a cell of a table go on to a next line after one of its marks: in the side panel's width it was cut within a word. */
export const nameBreaks = (html: string) =>
	html.replace(/<td\b[^>]*>.*?<\/td>/gs, (cell) => cell.replace(/<code>([^<]*)<\/code>/g, (_whole, name: string) => `<code>${name.replace(/([/\\._])(?=[A-Za-z])/g, "$1<wbr>")}</code>`));

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Keyboard activation (Enter / Space) for inline `.md-tag` badges inside rendered agent replies. */
export function followReplyKeyDown(e: KeyboardEvent) {
	if (e.isComposing || e.keyCode === 229) return;
	if (e.key !== "Enter" && e.key !== " ") return;
	const targetEl = e.target as HTMLElement | null;
	const tagEl = targetEl?.closest<HTMLElement>(".md-tag");
	if (!tagEl) return;
	const tag = tagEl.dataset.tag || tagEl.textContent?.trim() || "";
	if (!tag) return;
	e.preventDefault();
	searchFor(tag.startsWith("#") ? tag : `#${tag}`, { include: "", exclude: "", wholeWord: true });
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** True when `targetPath` lives inside an open workspace folder and has no hidden dotfile, `.git`, `.ssl-studio`, or traversal segment (CTR-08, C3-02). */
function isSafeReplyTarget(targetPath: string, ws: Workspace): boolean {
	if (!targetPath || CONTROL_CHAR_RE.test(targetPath)) return false;
	if (!isInsideWorkspace(targetPath, ws)) return false;
	const owner = folderForPath(targetPath, ws);
	if (!owner) return false;
	const ownerRel = relativeTo(owner.path, targetPath).replace(/\\/g, "/");
	return isAllowedContextPath(ownerRel);
}

/** A link in a reply never navigates the app: workspace files, [[wikilinks]], ticket keys, #tags, and #L10-L20 / #heading anchors open cleanly. */
export async function followReplyLink(e: MouseEvent) {
	const targetEl = e.target as HTMLElement | null;
	if (!targetEl) return;

	// Inline #tag badge click -> launch workspace Search with clean scope so stale Code filters don't hide docs.
	const tagEl = targetEl.closest<HTMLElement>(".md-tag");
	if (tagEl) {
		const tag = tagEl.dataset.tag || tagEl.textContent?.trim() || "";
		if (tag) {
			e.preventDefault();
			searchFor(tag.startsWith("#") ? tag : `#${tag}`, { include: "", exclude: "", wholeWord: true });
		}
		return;
	}

	const link = targetEl.closest("a");
	if (!link) return;
	e.preventDefault();
	let href = link.getAttribute("href") ?? "";
	if (!href || CONTROL_CHAR_RE.test(href)) return;
	const ws = snapshot(state).workspace;
	const root = ws?.root;
	const curWsKey = workspaceKey(ws);
	const startReset = workspaceResetEpoch();
	const sameWs = () => workspaceResetEpoch() === startReset && workspaceKey(snapshot(state).workspace) === curWsKey;
	const trimmedHref = href.trim();
	if (/^[/\\]{2}/.test(trimmedHref)) return;
	if (/^https?:/i.test(trimmedHref)) {
		const safe = parseSafeHttpUrl(href);
		if (safe && typeof window !== "undefined" && typeof window.open === "function") {
			window.open(safe, "_blank", "noopener,noreferrer");
		}
		return;
	}

	// Ticket key link injected by finishMarkdown (`data-ticket` or `ticket:` href)
	const rawTicket = link.getAttribute("data-ticket") || (/^ticket:(.+)$/i.exec(href)?.[1] ?? "");
	if (rawTicket) {
		const ticketKey = safeDecode(rawTicket);
		const found = docs().find((d) => d.exists && d.group === "tickets" && d.ticket?.toLowerCase() === ticketKey.toLowerCase());
		if (found) void openFile(found.path);
		return;
	}

	// Wikilink (`wiki:...`, case-insensitive matching ALLOWED_URI_REGEXP)
	if (/^wiki:/i.test(href) && root) {
		const inner = safeDecode(href.slice(5));
		const parsed = namedLink(inner);
		if (!parsed) return;
		const found = docByName(parsed.name, docs(), root);
		if (!found || (ws && !isSafeReplyTarget(found.path, ws))) return;
		if (parsed.heading) {
			const open = documents.get(canonical(found.path));
			const text = open ? open.model.getValue() : await backend.read(found.path).then((r) => r.text, () => "");
			if (!sameWs()) return;
			const line = findHeadingLine(text, parsed.heading);
			void openFile(found.path, line ? { reveal: { line } } : {});
		} else {
			void openFile(found.path);
		}
		return;
	}

	// Internal `file-ref://` links generated from `file.ssl:42` or backticked paths (decoded once only, case-insensitive).
	let alreadyDecoded = false;
	if (/^file-ref:\/\//i.test(href)) {
		href = safeDecode(href.slice("file-ref://".length));
		alreadyDecoded = true;
	}

	if (!href || href.startsWith("#")) return;
	// Ignore external URI schemes (mailto:, ftp:, etc.) while allowing bare filename:line (`SetSampleDueDates.ssl:42`).
	if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[^/:\\]+\.[a-z0-9]{1,8}:\d+/i.test(href)) return;
	if (!root || !ws) return;

	const hashAt = href.indexOf("#");
	const rawPath = hashAt >= 0 ? href.slice(0, hashAt) : href;
	const rawHash = hashAt >= 0 ? href.slice(hashAt + 1) : "";
	const rawPathNoQuery = rawPath.split("?")[0]!;
	let relative = (alreadyDecoded ? rawPathNoQuery : safeDecode(rawPathNoQuery)).replace(/\\/g, "/");
	if (CONTROL_CHAR_RE.test(relative)) return;

	let lineNum: number | undefined;
	let endLineNum: number | undefined;
	const colonRange = /:(\d+)(?:-(\d+))?$/.exec(relative);
	if (colonRange) {
		lineNum = Number(colonRange[1]);
		if (colonRange[2]) endLineNum = Number(colonRange[2]);
		relative = relative.slice(0, colonRange.index);
	}
	if (!relative || CONTROL_CHAR_RE.test(relative)) return;

	const folders = workspaceFolders(ws);
	const cleanRel = relative.replace(/^\/+/, "");
	let target = "";
	const aliasCandidates: string[] = [];

	// 1. Multi-root `<folderName>/<subpath>` prefix match across ALL matching folder aliases (handles duplicate custom aliases; C3-12).
	const slashIdx = cleanRel.indexOf("/");
	if (slashIdx > 0 && folders.length > 1) {
		const prefix = cleanRel.slice(0, slashIdx).toLowerCase();
		const rest = cleanRel.slice(slashIdx + 1);
		if (rest) {
			for (const folder of folders) {
				if (folder.name.toLowerCase() !== prefix) continue;
				const candidate = resolvePath(folder.path, rest);
				if (isInside(folder.path, candidate) && isSafeReplyTarget(candidate, ws)) {
					aliasCandidates.push(candidate);
				}
			}
			if (aliasCandidates.length) target = aliasCandidates[0]!;
		}
	}

	// 2. Direct Primary-root resolution (rejecting `..` traversals and dotfiles/metadata outside allowed context paths).
	const primaryCandidate = resolvePath(root, relative);
	const primaryValid = isInside(root, primaryCandidate) && isSafeReplyTarget(primaryCandidate, ws);
	if (!target && primaryValid) target = primaryCandidate;

	// 3. Verify or fall back via workspace file listing across ALL open folders (supports bare basenames and secondary-root relative paths; B1).
	const needsLookup = !target || !relative.includes("/") || folders.length > 1;
	if (needsLookup) {
		const allFiles = await backend.files().catch(() => []);
		if (!sameWs()) return;
		const inWs = allFiles.filter((f) => isSafeReplyTarget(f, ws));
		const aliasHit = aliasCandidates.length
			? aliasCandidates
					.map((cand) => inWs.find((f) => canonical(f) === canonical(cand)))
					.find((hit): hit is string => Boolean(hit))
			: undefined;
		if (aliasHit) {
			target = aliasHit;
		} else if (target && inWs.some((f) => canonical(f) === canonical(target))) {
			target = inWs.find((f) => canonical(f) === canonical(target))!;
		} else if (!relative.includes("/")) {
			const lower = relative.toLowerCase();
			const rootMatch = target ? inWs.find((f) => canonical(f) === canonical(target)) : undefined;
			const exact = rootMatch ?? inWs.find((f) => f.replace(/\\/g, "/").toLowerCase().endsWith(`/${lower}`));
			if (exact) target = exact;
		} else if (cleanRel && !cleanRel.split("/").some((s) => s === "..")) {
			const lowerRel = cleanRel.toLowerCase();
			// Check each open workspace folder directly, then fall back to suffix match across workspace files.
			let folderHit: string | undefined;
			for (const f of folders) {
				const cand = resolvePath(f.path, cleanRel);
				if (isInside(f.path, cand) && isSafeReplyTarget(cand, ws)) {
					const found = inWs.find((file) => canonical(file) === canonical(cand));
					if (found) {
						folderHit = found;
						break;
					}
				}
			}
			const suffixHit = folderHit ?? inWs.find((f) => f.replace(/\\/g, "/").toLowerCase().endsWith(`/${lowerRel}`));
			if (suffixHit) target = suffixHit;
		}
	}

	if (!target || !isSafeReplyTarget(target, ws)) return;

	if (!lineNum && rawHash) {
		const lineHash = /^L(\d+)(?:-L?(\d+))?$/i.exec(rawHash.trim());
		if (lineHash) {
			lineNum = Number(lineHash[1]);
			if (lineHash[2]) endLineNum = Number(lineHash[2]);
		} else {
			const open = documents.get(canonical(target));
			const text = open ? open.model.getValue() : await backend.read(target).then((r) => r.text, () => "");
			if (!sameWs()) return;
			const foundLine = findHeadingLine(text, safeDecode(rawHash));
			if (foundLine) lineNum = foundLine;
		}
	}
	if (!sameWs()) return;
	void openFile(target, lineNum ? { reveal: { line: lineNum, ...(endLineNum ? { endLine: endLineNum } : {}) } } : {});
}
