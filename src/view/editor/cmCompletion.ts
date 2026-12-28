// Obsidian-style Markdown autocomplete for CodeMirror 6 Live Preview:
// - `/`            -> slash commands (/table, /callout, /mermaid, /ssl, /sql, /details, /toc, /footnote, /template, /date, /hr)
// - `[[`           -> project documents by name (tickets first), auto-closing `]]`
// - `[[doc#` / `[[#` -> live heading autocomplete in the target or current note
// - `![[`          -> workspace images & document transclusions
// - `](`           -> relative project document & code paths
// - `> [!`         -> Obsidian callout types (`NOTE`, `TIP`, `WARNING`, ...)
// - ```` ``` ````  -> fenced code block languages
// - `#tag`         -> workspace + document tags
// - `TABLE.` / `TABLE` / `TICKET-` -> STARLIMS schema tables/columns & workspace ticket keys
// - Plus lightweight `<textarea>` completion popover for Live Table cells, Callout bodies, and inline YAML.
import { acceptCompletion, autocompletion, closeCompletion, type Completion, type CompletionContext, type CompletionResult, completionStatus, selectedCompletion } from "@codemirror/autocomplete";
import { EditorSelection, type EditorState, type Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { type Command, type EditorView, keymap } from "@codemirror/view";
import { fenced } from "../../shared/catalog";
import { normalizeFenceLang, parseFenceOpen } from "../../shared/codeTokens";
import { localDay } from "../../shared/dates";
import { linkBeingWritten, linkChoices, linkWritten } from "../../shared/docLinks";
import { langBeingWritten } from "../../shared/fencedFormat";
import { CALLOUT_PRESETS, CALLOUT_SPECS, documentHeadings, generateToc, nextFootnoteNumber } from "../../shared/markdownEdit";
import { createEmptyTable } from "../../shared/markdownTables";
import { docByName, nameBeingWritten, nameChoices } from "../../shared/namedLinks";
import { baseName, dirName, isInside, relativePath, relativeTo } from "../../shared/paths";
import { isCatalog } from "../../shared/projectDocs";
import type { DocFile } from "../../shared/protocol";
import { extractSchemaColumns, findSchemaDocForIdentifier } from "../../shared/schemaIndex";
import { isLikelyHexColorTag, tagsToChoose, workspaceTags } from "../../shared/tags";
import { backend } from "../backend";
import { docs, statusesFor } from "../project";
import { canonical, documents, folderForPath, onWorkspaceFullReset, state, workspaceKey, workspaceResetEpoch } from "../state";
import { focusLiveWidgetAt } from "./cmLiveShared";
import { listWorkspaceImages } from "./imageResolve";

export type SlashCommandDef = {
	name: string;
	detail: string;
	block?: boolean;
	focusWidget?: boolean;
	action?: "template" | "footnote";
};

export const SLASH_COMMANDS: readonly SlashCommandDef[] = [
	{ name: "table", detail: "Insert 3x2 Markdown table", block: true, focusWidget: true },
	{ name: "callout", detail: "Insert Obsidian callout card", block: true, focusWidget: true },
	{ name: "mermaid", detail: "Insert Mermaid diagram block", block: true },
	{ name: "ssl", detail: "Insert STARLIMS SSL code block", block: true },
	{ name: "sql", detail: "Insert SQL code block", block: true },
	{ name: "details", detail: "Insert collapsible details block", block: true },
	{ name: "toc", detail: "Insert Table of Contents", block: true },
	{ name: "footnote", detail: "Insert sequential footnote", action: "footnote" },
	{ name: "template", detail: "Insert Markdown template…", action: "template" },
	{ name: "date", detail: "Insert today's ISO date" },
	{ name: "hr", detail: "Insert horizontal divider", block: true },
];

export type SlashSnippetResult = {
	insert: string;
	selFrom: number;
	selTo: number;
	appendEnd?: string;
	block?: boolean;
	focusWidget?: boolean;
	action?: "template" | "footnote";
};

/** Pure snippet builder for Markdown `/` slash commands (tested directly in unit tests). */
export function buildSlashCommandSnippet(
	name: string,
	opts: { docText?: string; today?: string } = {},
): SlashSnippetResult | null {
	const key = name.trim().toLowerCase().replace(/^\/+/, "");
	switch (key) {
		case "table": {
			const tbl = createEmptyTable(3, 2);
			return {
				insert: `${tbl.text}\n`,
				selFrom: tbl.cursorOffset,
				selTo: tbl.cursorOffset + "Column 1".length,
				block: true,
				focusWidget: true,
			};
		}
		case "callout": {
			const insert = "> [!important]\n> ";
			return { insert, selFrom: insert.length, selTo: insert.length, block: true, focusWidget: true };
		}
		case "mermaid": {
			const line2 = "    A[Start] --> B[End]";
			const insert = `\`\`\`mermaid\nflowchart LR\n${line2}\n\`\`\``;
			const selFrom = insert.indexOf("A[Start]");
			const selTo = selFrom + "A[Start] --> B[End]".length;
			return { insert, selFrom, selTo, block: true };
		}
		case "ssl": {
			const insert = "```ssl\n\n```";
			return { insert, selFrom: 7, selTo: 7, block: true };
		}
		case "sql": {
			const insert = "```sql\n\n```";
			return { insert, selFrom: 7, selTo: 7, block: true };
		}
		case "details": {
			const insert = "<details>\n<summary>Details</summary>\n\nContent\n\n</details>";
			const selFrom = "<details>\n<summary>".length;
			return { insert, selFrom, selTo: selFrom + "Details".length, block: true };
		}
		case "toc": {
			const toc = generateToc(opts.docText ?? "");
			const insert = toc ? `<!-- toc -->\n\n${toc}\n\n<!-- /toc -->` : "<!-- toc -->\n\n<!-- /toc -->";
			return { insert, selFrom: insert.length, selTo: insert.length, block: true };
		}
		case "footnote": {
			const docText = opts.docText ?? "";
			const nextNum = nextFootnoteNumber(docText);
			const ref = `[^${nextNum}]`;
			const sep = docText.endsWith("\n\n") ? "" : docText.endsWith("\n") ? "\n" : "\n\n";
			return {
				insert: ref,
				selFrom: ref.length,
				selTo: ref.length,
				appendEnd: `${sep}${ref}: `,
				action: "footnote",
			};
		}
		case "template":
			return { insert: "", selFrom: 0, selTo: 0, action: "template" };
		case "date": {
			const today = opts.today ?? localDay();
			return { insert: today, selFrom: today.length, selTo: today.length };
		}
		case "hr": {
			const insert = "---\n\n";
			return { insert, selFrom: insert.length, selTo: insert.length, block: true };
		}
		default:
			return null;
	}
}

const HEADING_CACHE_MAX = 60;
const headingCache = new Map<string, { at: number; text: string }>();
const LINKABLE_FILE_RE = /\.(md|markdown|ssl|ds|sql|xfd)$/i;
let linkFilesCache: { at: number; epoch: number; treeVer: number; key: string; files: string[] } | null = null;
onWorkspaceFullReset(() => {
	headingCache.clear();
	linkFilesCache = null;
});

async function listWorkspaceLinkFiles(root: string): Promise<string[]> {
	const now = Date.now();
	const ver = state.treeVersion;
	const key = workspaceKey() ?? root;
	const epoch = workspaceResetEpoch();
	if (
		linkFilesCache &&
		linkFilesCache.key === key &&
		linkFilesCache.epoch === epoch &&
		linkFilesCache.treeVer === ver &&
		now - linkFilesCache.at < 5000
	) {
		return linkFilesCache.files;
	}
	try {
		const all = await backend.files();
		const filtered = all.filter((p) => LINKABLE_FILE_RE.test(p));
		if (workspaceResetEpoch() !== epoch || (workspaceKey() ?? state.workspace?.root) !== key) {
			return [];
		}
		linkFilesCache = { at: now, epoch, treeVer: ver, key, files: filtered };
		return filtered;
	} catch {
		return linkFilesCache?.key === key && linkFilesCache.epoch === epoch ? linkFilesCache.files : [];
	}
}

export type RelativeLinkCompletionItem = {
	label: string;
	detail: string;
	insert: string;
	boost: number;
};

/**
 * Pure multi-root-aware candidate builder for relative Markdown `](` completions (CTR-13).
 * Strictly scopes proposed targets to `ownerRoot` so Secondary folders never emit cross-root
 * `../primary/...` paths that `linkLeads()` would reject.
 */
export function buildRelativeLinkCompletions(opts: {
	here: string;
	ownerRoot: string;
	docs: readonly DocFile[];
	workspaceFiles: readonly string[];
}): RelativeLinkCompletionItem[] {
	const hereCanon = canonical(opts.here);
	const scopedDocs = opts.docs.filter((f) => canonical(f.path) !== hereCanon && isInside(opts.ownerRoot, f.path));
	const docChoices = linkChoices(scopedDocs, opts.here, opts.ownerRoot);
	const docPathSet = new Set(scopedDocs.map((f) => canonical(f.path)));
	const items: RelativeLinkCompletionItem[] = docChoices.map((choice, idx) => ({
		label: choice.label,
		detail: choice.detail,
		insert: choice.insert,
		boost: 1000 - Math.min(idx, 500),
	}));
	const hereDir = dirName(opts.here);
	let extraIdx = 0;
	for (const file of opts.workspaceFiles) {
		if (!LINKABLE_FILE_RE.test(file) || !isInside(opts.ownerRoot, file)) continue;
		const canonFile = canonical(file);
		if (canonFile === hereCanon || docPathSet.has(canonFile)) continue;
		const rel = relativeTo(opts.ownerRoot, file).replace(/\\/g, "/");
		const insert = linkWritten(relativePath(hereDir, file).replace(/\\/g, "/"));
		items.push({
			label: baseName(file),
			detail: rel,
			insert,
			boost: (/\.(md|markdown)$/i.test(file) ? 500 : 200) - Math.min(extraIdx++, 200),
		});
	}
	return items;
}

export async function readTargetText(path: string): Promise<string> {
	const key = canonical(path);
	const open = documents.get(key);
	if (open) return open.model.getValue();
	const cached = headingCache.get(key);
	if (cached && Date.now() - cached.at < 4000) {
		headingCache.delete(key);
		headingCache.set(key, cached);
		return cached.text;
	}
	const epoch = workspaceResetEpoch();
	try {
		const res = await backend.read(path);
		if (workspaceResetEpoch() !== epoch) return "";
		headingCache.delete(key);
		headingCache.set(key, { at: Date.now(), text: res.text });
		while (headingCache.size > HEADING_CACHE_MAX) {
			const oldest = headingCache.keys().next().value;
			if (oldest === undefined) break;
			headingCache.delete(oldest);
		}
		return res.text;
	} catch {
		return "";
	}
}

function insideBackticks(lineBefore: string): boolean {
	return (lineBefore.match(/`/g)?.length ?? 0) % 2 === 1;
}

/** Returns the normalized language of the enclosing fenced code block at `pos`, or null if outside fences. */
function enclosingFenceLang(docText: string, pos: number): string | null {
	const fences = fenced(docText);
	const hit = fences.find(([from, to]) => pos >= from && pos <= to);
	if (!hit) return null;
	const firstNl = docText.indexOf("\n", hit[0]);
	const openLine = docText.slice(hit[0], firstNl < 0 ? hit[1] : firstNl);
	const parsed = parseFenceOpen(openLine);
	return normalizeFenceLang(parsed?.lang ?? "");
}

/** Collects documented STARLIMS schema table names from workspace `docs()`. */
function collectSchemaTableOptions(allDocs: readonly DocFile[], prefixLower: string): Completion[] {
	const seen = new Set<string>();
	const options: Completion[] = [];
	for (const d of allDocs) {
		if (!d.exists || d.group !== "schema" || isCatalog(d)) continue;
		const candidates = [
			...(d.schemaObjects ?? []),
			...(d.title && /^[A-Za-z_][\w$.]{1,64}$/.test(d.title.trim()) ? [d.title.trim()] : []),
			(d.name.split(/[\\/]/).pop() ?? d.name).replace(/\.(md|markdown|sql|ddl|pks|pkb)$/i, ""),
		];
		for (const rawName of candidates) {
			const bare = rawName.includes(".") ? rawName.split(".").pop()! : rawName;
			const lower = bare.toLowerCase();
			if (!bare || bare.length < 2 || seen.has(lower)) continue;
			if (prefixLower && !lower.includes(prefixLower)) continue;
			seen.add(lower);
			const isPrefix = lower.startsWith(prefixLower);
			options.push({
				label: bare,
				detail: `Schema · ${d.name}`,
				type: "class",
				boost: isPrefix ? 120 : 60,
			});
		}
	}
	return options;
}

/**
 * What fits a word, with the word itself first where it is one of them: written in full it is what is meant, and not a
 * longer one. It was left out, and Enter after DEMO-1 wrote DEMO-10. Alone it is no list.
 */
function wholeFirst<T>(fitting: readonly T[], isWhole: (each: T) => boolean): T[] {
	const whole = fitting.filter(isWhole);
	return whole.length === fitting.length ? [] : [...whole, ...fitting.filter((each) => !isWhole(each))];
}

/** Collects workspace ticket key completions matching an uppercase typed prefix (e.g. `DEMO-`). */
export function collectTicketOptions(allDocs: readonly DocFile[], typed: string, explicit: boolean): Completion[] {
	const upper = typed.toUpperCase();
	const fitting = allDocs.filter((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket?.toUpperCase().startsWith(upper));
	const sorted = wholeFirst(fitting, (d) => d.ticket!.toUpperCase() === upper);
	return (sorted.length || !explicit ? sorted : fitting).map((d, idx) => ({
		label: d.ticket!,
		detail: d.title ? `${d.title}${d.status ? ` (${d.status})` : ""}` : d.status || "Ticket",
		type: "constant",
		// Less than what a word that fits in full has before one that goes on, whatever their places in the list.
		boost: 220 - Math.min(idx, 90),
	}));
}

function applySlashCommand(view: EditorView, cmd: SlashCommandDef, from: number, to: number) {
	const docText = view.state.doc.toString();
	const spec = buildSlashCommandSnippet(cmd.name, { docText });
	if (!spec) return;
	if (spec.action === "template") {
		view.dispatch({
			changes: { from, to, insert: "" },
			selection: EditorSelection.cursor(from),
			userEvent: "input.complete",
		});
		void import("../templater").then((m) => m.insertMarkdownTemplate());
		return;
	}
	if (spec.action === "footnote" && spec.appendEnd) {
		const docLen = view.state.doc.length;
		const defCursor = docLen + spec.insert.length - (to - from) + spec.appendEnd.length;
		view.dispatch({
			changes: [
				{ from, to, insert: spec.insert },
				{ from: docLen, to: docLen, insert: spec.appendEnd },
			],
			selection: EditorSelection.cursor(defCursor),
			scrollIntoView: true,
			userEvent: "input.complete",
		});
		return;
	}
	const line = view.state.doc.lineAt(from);
	const beforeOnLine = line.text.slice(0, from - line.from);
	const words = (n: number) => n >= 1 && n <= view.state.doc.lines && Boolean(view.state.doc.line(n).text.trim());
	// A line of its own above and below: under a callout the next paragraph was more of it, and `---` under one made it a heading.
	const lead = !spec.block ? "" : beforeOnLine.trim() ? "\n\n" : words(line.number - 1) ? "\n" : "";
	const trail = spec.block && !spec.insert.endsWith("\n") && !line.text.slice(to - line.from).trim() && words(line.number + 1) ? "\n" : "";
	const insert = `${lead}${spec.insert}${trail}`;
	const selFrom = from + lead.length + spec.selFrom;
	const selTo = from + lead.length + spec.selTo;
	view.dispatch({
		changes: { from, to, insert },
		selection: EditorSelection.range(selFrom, selTo),
		scrollIntoView: true,
		userEvent: "input.complete",
	});
	if (spec.focusWidget) {
		const select = selFrom !== selTo;
		if (!focusLiveWidgetAt(view, selFrom, { select })) {
			requestAnimationFrame(() => focusLiveWidgetAt(view, selFrom, { select }));
		}
	}
}

function markdownCompletionSource(filePath: () => string) {
	return async (context: CompletionContext): Promise<CompletionResult | null> => {
		const startEpoch = workspaceResetEpoch();
		const line = context.state.doc.lineAt(context.pos);
		const col = context.pos - line.from;
		const before = line.text.slice(0, col);
		const after = line.text.slice(col);

		// 0. Fenced code block language completion on an opening fence line: ```<lang>
		if (/[`~]{3}[A-Za-z0-9_+-]*$/.test(before)) {
			const typed = langBeingWritten(context.state.doc.toString(), context.pos);
			if (typed !== null) {
				const from = context.pos - typed.length;
				const langs: [string, string][] = [
					["ssl", "STARLIMS Scripting Language"],
					["sql", "SQL query / DDL"],
					["tsql", "SQL Server T-SQL"],
					["plsql", "Oracle PL/SQL"],
					["mermaid", "Mermaid diagram"],
					["json", "JSON payload"],
					["xml", "XML / HL7 / XFD"],
					["yaml", "YAML configuration"],
					["javascript", "JavaScript"],
					["typescript", "TypeScript"],
					["csv", "CSV table"],
					["markdown", "Markdown"],
					["diff", "Unified diff"],
					["bash", "Shell script"],
				];
				return {
					from,
					to: context.pos,
					options: langs.map(([lang, detail], idx) => ({
						label: lang,
						detail,
						type: "keyword",
						boost: 100 - idx,
					})),
					validFor: /^[A-Za-z0-9_+-]*$/,
				};
			}
		}

		const fullText = context.state.doc.toString();
		const allDocs = docs();
		const fenceLang = enclosingFenceLang(fullText, context.pos);

		// 0b. Qualified STARLIMS schema `TABLE.column` completion (works in Markdown prose, inline code, and sql/ssl fences).
		if (fenceLang === null || fenceLang === "sql" || fenceLang === "tsql" || fenceLang === "plsql" || fenceLang === "ssl") {
			const dotMatch = /(?:^|[^\w$./:])([A-Za-z_][\w$]{1,})\.([A-Za-z_][\w$]*)?$/.exec(before);
			if (dotMatch && !/https?:\/\/\S*$/.test(before) && linkBeingWritten(before) === null && nameBeingWritten(before) === null) {
				const tbl = dotMatch[1]!;
				const typed = dotMatch[2] ?? "";
				const tableDoc = findSchemaDocForIdentifier(tbl, allDocs);
				if (tableDoc) {
					const raw = await readTargetText(tableDoc.path);
					if (workspaceResetEpoch() !== startEpoch) return null;
					const cols = raw ? extractSchemaColumns(tableDoc, raw) : [];
					const tblLower = tbl.toLowerCase();
					const scoped = cols.filter((c) => c.table.toLowerCase() === tblLower || c.table.toLowerCase().endsWith(`.${tblLower}`));
					const list = scoped.length ? scoped : cols;
					if (list.length) {
						return {
							from: context.pos - typed.length,
							to: context.pos,
							options: list.map((col, idx) => ({
								label: col.name,
								detail: [col.type, col.table].filter(Boolean).join(" · "),
								info: col.notes || undefined,
								type: "property",
								boost: 120 - Math.min(idx, 100),
							})),
							validFor: /^[A-Za-z0-9_$]*$/,
						};
					}
				}
			}
		}

		// Inside sql/ssl fenced code blocks, also allow bare schema table completion.
		if (fenceLang !== null) {
			if (fenceLang === "sql" || fenceLang === "tsql" || fenceLang === "plsql" || fenceLang === "ssl") {
				const wordMatch = /(?:^|[^\w$])([A-Za-z_][\w$]{1,})$/.exec(before);
				if (wordMatch) {
					const prefix = wordMatch[1]!;
					if (prefix.length >= 3 || prefix.includes("_") || context.explicit) {
						const opts = collectSchemaTableOptions(allDocs, prefix.toLowerCase());
						if (opts.length) {
							return {
								from: context.pos - prefix.length,
								to: context.pos,
								options: opts,
								validFor: /^[A-Za-z0-9_$]*$/,
							};
						}
					}
				}
			}
			return null;
		}

		// 0c. `/` Slash commands at start of line or after whitespace (outside code/URLs).
		const slashMatch = /(?:^|[ \t])\/([a-z0-9_-]*)$/i.exec(before);
		if (slashMatch && !insideBackticks(before.slice(0, slashMatch.index))) {
			const typed = slashMatch[1]!;
			const from = context.pos - typed.length - 1;
			const options: Completion[] = SLASH_COMMANDS.map((cmd, idx) => ({
				label: `/${cmd.name}`,
				detail: cmd.detail,
				type: "keyword",
				boost: 150 - idx,
				apply: (view, _completion, applyFrom, applyTo) => applySlashCommand(view, cmd, applyFrom, applyTo),
			}));
			return {
				from,
				to: context.pos,
				options,
				validFor: /^\/[a-z0-9_-]*$/i,
			};
		}

		// 1. Obsidian callout type completion: `> [!` or `>[!` at start of blockquote line.
		const calloutMatch = /^[ \t]{0,3}>[ \t]*\[!([A-Za-z0-9_-]*)$/.exec(before);
		if (calloutMatch) {
			const typed = calloutMatch[1]!;
			const from = context.pos - typed.length;
			const rest = /^[A-Za-z0-9_-]*/.exec(after)![0].length;
			const hasClose = after.slice(rest).startsWith("]");
			const presetMap = new Map(CALLOUT_PRESETS.map((p, idx) => [p.type, { about: p.about, idx }]));
			const options: Completion[] = Object.values(CALLOUT_SPECS).map((spec, idx) => {
				const preset = presetMap.get(spec.type);
				return {
					label: spec.type.toUpperCase(),
					detail: preset ? preset.about : spec.label,
					type: "keyword",
					boost: preset ? 200 - preset.idx : 100 - idx,
					apply: hasClose ? spec.type.toUpperCase() : `${spec.type.toUpperCase()}] `,
				};
			});
			return { from, to: context.pos + rest, options, validFor: /^[A-Za-z0-9_-]*$/ };
		}

		const root = state.workspace?.root;
		const here = canonical(filePath());
		const ownerRoot = folderForPath(here)?.path ?? root;

		// 1b. Obsidian embed completion: `![[name` -> owning-root workspace images AND project documents (transclusion).
		const imgEmbedMatch = /!\[\[([^[\]|#\n]*)$/.exec(before);
		if (imgEmbedMatch && (ownerRoot || root) && !insideBackticks(before.slice(0, imgEmbedMatch.index))) {
			const typed = imgEmbedMatch[1]!;
			const images = await listWorkspaceImages(ownerRoot);
			if (workspaceResetEpoch() !== startEpoch) return null;
			const docOpts = root ? nameChoices(allDocs.filter((f) => canonical(f.path) !== here), here, root, allDocs) : [];
			const from = context.pos - typed.length;
			const rest = /^[^[\]|#]*/.exec(after)![0].length;
			const closed = /^(?:\|[^[\]]*)?\]\]/.test(after.slice(rest));
			const options: Completion[] = [
				...images.map((imgPath, idx) => {
					const name = baseName(imgPath);
					const rel = relativeTo(folderForPath(imgPath)?.path ?? ownerRoot, imgPath);
					return {
						label: name,
						detail: rel,
						type: "file",
						boost: 600 - idx,
						apply: closed ? name : `${name}]]`,
					};
				}),
				...docOpts.map((choice, idx) => ({
					label: choice.label,
					detail: `Embed · ${choice.detail}`,
					type: "text",
					boost: 400 - idx,
					apply: closed ? choice.name : `${choice.name}]]`,
				})),
			];
			if (options.length) return { from, to: context.pos + (closed ? rest : 0), options, validFor: /^[^[\]|#\n]*$/ };
		}

		// 2. Wikilink heading completion: `[[doc#heading` or `[[#heading`.
		const headingMatch = /\[\[([^[\]|#\n]*)#([^[\]|#\n]*)$/.exec(before);
		if (headingMatch && !insideBackticks(before.slice(0, headingMatch.index))) {
			const docName = headingMatch[1]!.trim();
			const typed = headingMatch[2]!;
			let targetText = "";
			if (!docName) {
				targetText = fullText;
			} else if (root) {
				const found = docByName(docName, allDocs, root);
				if (found) {
					targetText = await readTargetText(found.path);
					if (workspaceResetEpoch() !== startEpoch) return null;
				}
			}
			const headings = documentHeadings(targetText);
			if (!headings.length) return null;
			const from = context.pos - typed.length;
			const rest = /^[^[\]|#]*/.exec(after)![0].length;
			const closed = /^(?:\|[^[\]]*)?\]\]/.test(after.slice(rest));
			const options: Completion[] = headings.map((h, idx) => ({
				label: h.text,
				detail: `H${h.level}`,
				type: "text",
				boost: 100 - idx,
				apply: closed ? h.text : `${h.text}]]`,
			}));
			return { from, to: context.pos + (closed ? rest : 0), options, validFor: /^[^[\]|#\n]*$/ };
		}

		// 3. Wikilink document name completion: `[[name`.
		const nameTyped = nameBeingWritten(before);
		if (nameTyped !== null && root) {
			const from = context.pos - nameTyped.length;
			const rest = /^[^[\]|#]*/.exec(after)![0].length;
			const closed = /^(?:[|#][^[\]]*)?\]\]/.test(after.slice(rest));
			const files = allDocs.filter((f) => canonical(f.path) !== here);
			const choices = nameChoices(files, here, root, allDocs);
			const options: Completion[] = choices.map((choice, idx) => ({
				label: choice.label,
				detail: choice.detail,
				type: "file",
				boost: 1000 - idx,
				apply: closed ? choice.name : `${choice.name}]]`,
			}));
			return { from, to: context.pos + (closed ? rest : 0), options, validFor: /^[^[\]|#\n]*$/ };
		}

		// 4. Relative Markdown link completion: `](path` (owning-folder docs first, then owning-folder `.md`/`.ssl`/`.ds`/`.sql`/`.xfd` files).
		const linkTyped = linkBeingWritten(before);
		if (linkTyped !== null && ownerRoot) {
			const from = context.pos - linkTyped.length;
			const rest = /^[^()<>\s]*/.exec(after)![0].length;
			const workspaceFiles = await listWorkspaceLinkFiles(ownerRoot);
			if (workspaceResetEpoch() !== startEpoch) return null;
			const items = buildRelativeLinkCompletions({ here, ownerRoot, docs: allDocs, workspaceFiles });
			const options: Completion[] = items.map((item) => ({
				label: item.label,
				detail: item.detail,
				type: "file",
				boost: item.boost,
				apply: item.insert,
			}));
			return { from, to: context.pos + rest, options, validFor: /^[^()<>\s]*$/ };
		}

		// 5. #tag completion from tags across this document + all workspace docs (skipping fenced code blocks & hex colors).
		const tagMatch = /(?:^|[\s(])#([A-Za-z][A-Za-z0-9_/-]*)$/.exec(before);
		if (tagMatch && !/^[ \t]{0,3}#/.test(before) && !insideBackticks(before.slice(0, tagMatch.index))) {
			const typed = tagMatch[1]!;
			const typedLower = typed.toLowerCase();
			const tags = tagsToChoose(allDocs, fullText, context.pos - typed.length, context.pos);
			const longer = tags.some((entry) => entry.tag.toLowerCase() !== typedLower && entry.tag.toLowerCase().includes(typedLower));
			const options: Completion[] = (longer ? tags : tags.filter((entry) => entry.tag.toLowerCase() !== typedLower)).map((entry) => ({
				label: `#${entry.tag}`,
				detail: entry.count > 1 ? `${entry.count} docs` : undefined,
				apply: entry.tag,
				type: "keyword",
			}));
			if (options.length) {
				const from = context.pos - typed.length;
				return {
					from,
					options,
					validFor: /^[A-Za-z0-9_/-]*$/,
				};
			}
		}

		// 6. STARLIMS domain completions: bare ticket keys (e.g. `DEMO-`) and documented schema tables (`DEMO_HOLIDAYS`).
		const domainOptions: Completion[] = [];
		let domainFrom = -1;
		let domainValid = /^[A-Za-z0-9_$-]*$/;

		const ticketMatch = /(?:^|[\s([{"'`])([A-Z][A-Z0-9]{1,11}-?[0-9]*)$/.exec(before);
		if (ticketMatch) {
			const typed = ticketMatch[1]!;
			if (typed.includes("-") || typed.length >= 3 || context.explicit) {
				const tOpts = collectTicketOptions(allDocs, typed, context.explicit);
				if (tOpts.length) {
					domainFrom = context.pos - typed.length;
					domainOptions.push(...tOpts);
				}
			}
		}

		const schemaWord = /(?:^|[\s([{"'`,])([A-Za-z_][\w$]{1,})$/.exec(before);
		if (schemaWord) {
			const prefix = schemaWord[1]!;
			if (prefix.includes("_") || prefix.length >= 3 || context.explicit) {
				const sOpts = collectSchemaTableOptions(allDocs, prefix.toLowerCase());
				if (sOpts.length) {
					const sFrom = context.pos - prefix.length;
					if (domainFrom < 0 || domainFrom === sFrom) {
						domainFrom = sFrom;
						domainOptions.push(...sOpts);
					}
				}
			}
		}

		if (domainOptions.length && domainFrom >= 0) {
			return {
				from: domainFrom,
				to: context.pos,
				options: domainOptions,
				validFor: domainValid,
			};
		}

		return null;
	};
}

/** Goes into the list of a code block's languages. Until then nothing in it is marked, and Enter begins the next line. */
const intoLanguages = StateEffect.define<null>();
const inLanguages = StateField.define<boolean>({
	create: () => false,
	update: (was, tr) => tr.effects.some((effect) => effect.is(intoLanguages)) || (was && !tr.docChanged && !tr.selection),
});
/** Whether that list is open and only offered: "```js" and Enter made a block of JSON of it, and "```" one of SSL. */
const languagesOffered = (state: EditorState): boolean => {
	if (completionStatus(state) !== "active" || state.field(inLanguages, false)) return false;
	const { head } = state.selection.main;
	return /[`~]{3}[\w+-]*$/.test(state.sliceDoc(state.doc.lineAt(head).from, head)) && langBeingWritten(state.doc.toString(), head) !== null;
};
const goIntoLanguages: Command = (view) => {
	if (!languagesOffered(view.state)) return false;
	view.dispatch({ effects: intoLanguages.of(null) });
	return true;
};

/** Enter with a word chosen in the list that is typed in full already: the list goes, and the Enter is one in the text. */
export const enterAfterWhole: Command = (view) => {
	if (languagesOffered(view.state)) return closeCompletion(view), false;
	const chosen = selectedCompletion(view.state);
	if (!chosen || typeof chosen.apply === "function") return false;
	const whole = chosen.apply ?? chosen.label;
	const { head } = view.state.selection.main;
	if (view.state.sliceDoc(Math.max(0, head - whole.length), head) === whole) closeCompletion(view);
	return false;
};

export function cmMarkdownCompletion(filePath: () => string): Extension {
	return [
		// Before the list's own keys, which have the same rank.
		Prec.highest(
			keymap.of([
				{ key: "Enter", run: enterAfterWhole },
				// Tab takes what the list has first or marked, as in the Source view.
				{ key: "Tab", run: acceptCompletion },
				{ key: "ArrowDown", run: goIntoLanguages },
				{ key: "ArrowUp", run: goIntoLanguages },
			]),
		),
		inLanguages,
		autocompletion({
			override: [markdownCompletionSource(filePath)],
			activateOnTyping: true,
			icons: false,
			tooltipClass: (state) => (languagesOffered(state) ? "cm-list-offered" : ""),
			maxRenderedOptions: 40,
		}),
	];
}

// --- Lightweight Popover Completion for Live Table, Callout & Inline YAML `<textarea>`s ---

export type TextareaCompletionItem = {
	label: string;
	detail?: string;
	insert: string;
};

export type TextareaCompletionMatch = {
	from: number;
	to: number;
	items: TextareaCompletionItem[];
};

const YAML_KEY_SUGGESTIONS: readonly [string, string][] = [
	["status", "Document / ticket status"],
	["ticket", "Primary ticket key"],
	["tickets", "Linked ticket keys"],
	["type", "Ticket type (Task, Story, Bug…)"],
	["summary", "One-line summary"],
	["tags", "Workspace tags list"],
	["parent", "Parent epic or ticket"],
	["related", "Related tickets"],
	["blocks", "Tickets blocked by this"],
	["blocked-by", "Blocking tickets"],
	["specs", "Linked spec paths"],
	["plans", "Linked plan paths"],
	["source", "Ticket URL or schema SQL path"],
	["date", "ISO date (YYYY-MM-DD)"],
	["asked", "Question asked date"],
	["answered", "Question answered date"],
	["supersedes", "Earlier ADR stem"],
	["superseded-by", "Newer ADR stem"],
	["with", "External interface system"],
	["direction", "in | out | both"],
	["version", "Document version"],
	["owner", "Document owner"],
	["reviewer", "Document reviewer"],
	["release", "Target release / sprint"],
	["priority", "Priority level"],
	["due", "Day the ticket is due (YYYY-MM-DD)"],
];

/** Pure completion resolver for Table cells, Callout bodies, and inline YAML `<textarea>` editors. */
export function computeTextareaCompletions(opts: {
	mode: "markdown" | "yaml";
	value: string;
	caret: number;
	filePath: string;
	explicit?: boolean;
	docs: readonly DocFile[];
	root?: string | null;
	listedDoc?: DocFile;
}): TextareaCompletionMatch | null {
	const { mode, value, caret, filePath, explicit = false, docs: allDocs, root, listedDoc } = opts;
	const lineStart = caret === 0 ? 0 : value.lastIndexOf("\n", caret - 1) + 1;
	const lineEndRaw = value.indexOf("\n", caret);
	const lineEnd = lineEndRaw < 0 ? value.length : lineEndRaw;
	const before = value.slice(lineStart, caret);
	const after = value.slice(caret, lineEnd);

	if (mode === "yaml") {
		// 1. YAML key name at start of line (no colon yet).
		const keyMatch = /^([ \t]*)([A-Za-z0-9_-]*)$/.exec(before);
		if (keyMatch && !after.includes(":") && (keyMatch[2]!.length > 0 || explicit)) {
			const typed = keyMatch[2]!.toLowerCase();
			const items = YAML_KEY_SUGGESTIONS.filter(([k]) => k.startsWith(typed) || k.includes(typed))
				.slice(0, 10)
				.map(([k, detail]) => ({ label: k, detail, insert: `${k}: ` }));
			if (items.length) return { from: caret - keyMatch[2]!.length, to: caret, items };
			return null;
		}

		// 2. YAML value position: either `key: val`, `key: [a, val`, or indented `- val` under `key:`.
		let yamlKey = "";
		let typedVal = "";
		const scalarOrFlow = /^[ \t]*([A-Za-z0-9_-]+)[ \t]*:[ \t]*(?:\[[^\]\n]*,[ \t]*|\[[ \t]*)?([^,\][\s]*)$/.exec(before);
		if (scalarOrFlow) {
			yamlKey = scalarOrFlow[1]!.toLowerCase();
			typedVal = scalarOrFlow[2] ?? "";
		} else {
			const listItem = /^[ \t]*-[ \t]+([^\s]*)$/.exec(before);
			if (listItem) {
				typedVal = listItem[1] ?? "";
				const priorLines = value.slice(0, lineStart).split("\n");
				for (let i = priorLines.length - 1; i >= 0; i--) {
					const m = /^[ \t]*([A-Za-z0-9_-]+)[ \t]*:/.exec(priorLines[i]!);
					if (m) {
						yamlKey = m[1]!.toLowerCase();
						break;
					}
					if (priorLines[i]!.trim() && !/^[ \t]*-/.test(priorLines[i]!)) break;
				}
			}
		}
		if (!yamlKey) return null;
		const typedLower = typedVal.toLowerCase();
		let candidates: TextareaCompletionItem[] = [];
		if (yamlKey === "status") {
			candidates = statusesFor(listedDoc).map((s) => ({ label: s, detail: "Status", insert: s }));
		} else if (["ticket", "tickets", "parent", "related", "blocks", "blocked-by"].includes(yamlKey)) {
			candidates = allDocs
				.filter((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket)
				.map((d) => ({ label: d.ticket!, detail: d.title || d.status, insert: d.ticket! }));
		} else if (yamlKey === "tags" || yamlKey === "tag") {
			candidates = workspaceTags(allDocs).map((t) => ({
				label: t.tag,
				detail: t.count > 1 ? `${t.count} docs` : "tag",
				insert: t.tag,
			}));
		} else if (yamlKey === "direction") {
			candidates = ["in", "out", "both"].map((d) => ({ label: d, detail: "Direction", insert: d }));
		} else if (yamlKey === "type") {
			candidates = ["Task", "Story", "Bug", "Epic", "Sub-task"].map((t) => ({ label: t, detail: "Type", insert: t }));
		} else if (yamlKey === "priority") {
			candidates = ["high", "medium", "low", "critical"].map((p) => ({ label: p, detail: "Priority", insert: p }));
		} else if ((yamlKey === "specs" || yamlKey === "plans") && root) {
			const grp = yamlKey === "specs" ? "specs" : "plans";
			candidates = allDocs
				.filter((d) => d.exists && d.group === grp && !isCatalog(d))
				.map((d) => {
					const rel = relativeTo(root, d.path).replace(/\\/g, "/");
					return { label: d.title || baseName(d.path), detail: rel, insert: rel };
				});
		} else if (yamlKey === "supersedes" || yamlKey === "superseded-by") {
			candidates = allDocs
				.filter((d) => d.exists && d.group === "knowledge" && d.kind === "decisions")
				.map((d) => {
					const stem = baseName(d.path).replace(/\.(md|markdown)$/i, "");
					return { label: stem, detail: d.title || d.name, insert: stem };
				});
		} else if (yamlKey === "date" || yamlKey === "asked" || yamlKey === "answered") {
			const today = localDay();
			candidates = [{ label: today, detail: "Today", insert: today }];
		}

		const fitting = candidates.filter((c) => !typedLower || c.label.toLowerCase().includes(typedLower) || c.insert.toLowerCase().includes(typedLower));
		const sorted = wholeFirst(fitting, (c) => c.insert.toLowerCase() === typedLower);
		const filtered = (sorted.length || !explicit ? sorted : fitting).slice(0, 10);
		if (!filtered.length) return null;
		return { from: caret - typedVal.length, to: caret, items: filtered };
	}

	// Markdown widget mode (`TableWidget` cell / `CalloutWidget` body): `[[wikilinks`, `#tags`, and bare `TICKET-` keys.
	const here = canonical(filePath);
	const nameTyped = nameBeingWritten(before);
	if (nameTyped !== null && root) {
		const rest = /^[^[\]|#]*/.exec(after)![0].length;
		const closed = /^(?:[|#][^[\]]*)?\]\]/.test(after.slice(rest));
		const files = allDocs.filter((f) => canonical(f.path) !== here);
		const q = nameTyped.toLowerCase();
		const items = nameChoices(files, here, root, allDocs)
			.filter((c) => !q || c.label.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.detail.toLowerCase().includes(q))
			.slice(0, 10)
			.map((c) => ({ label: c.label, detail: c.detail, insert: closed ? c.name : `${c.name}]]` }));
		if (items.length) return { from: caret - nameTyped.length, to: caret + (closed ? rest : 0), items };
		return null;
	}

	const tagMatch = /(?:^|[\s(])#([A-Za-z][A-Za-z0-9_/-]*)$/.exec(before);
	if (tagMatch && !/^[ \t]{0,3}#/.test(before) && !insideBackticks(before.slice(0, tagMatch.index))) {
		const typed = tagMatch[1]!;
		if (isLikelyHexColorTag(typed)) return null;
		const q = typed.toLowerCase();
		const fitting = workspaceTags(allDocs).filter((t) => t.tag.toLowerCase().includes(q));
		const sorted = wholeFirst(fitting, (t) => t.tag.toLowerCase() === q);
		const items = (sorted.length || !explicit ? sorted : fitting)
			.slice(0, 10)
			.map((t) => ({ label: `#${t.tag}`, detail: t.count > 1 ? `${t.count} docs` : undefined, insert: t.tag }));
		if (items.length) return { from: caret - typed.length, to: caret, items };
		return null;
	}

	const ticketMatch = /(?:^|[\s([{"'`])([A-Z][A-Z0-9]{1,11}-?[0-9]*)$/.exec(before);
	if (ticketMatch) {
		const typed = ticketMatch[1]!;
		if (typed.includes("-") || typed.length >= 3 || explicit) {
			const upper = typed.toUpperCase();
			const fitting = allDocs.filter((d) => d.exists && d.group === "tickets" && !isCatalog(d) && d.ticket && d.ticket.toUpperCase().startsWith(upper));
			const sorted = wholeFirst(fitting, (d) => d.ticket!.toUpperCase() === upper);
			const items = (sorted.length || !explicit ? sorted : fitting)
				.slice(0, 8)
				.map((d) => ({ label: d.ticket!, detail: d.title || d.status, insert: d.ticket! }));
			if (items.length) return { from: caret - typed.length, to: caret, items };
		}
	}

	return null;
}

export type TextareaCompleter = {
	update: (explicit?: boolean) => void;
	handleKeyDown: (e: KeyboardEvent) => boolean;
	close: () => void;
	isOpen: () => boolean;
	dispose: () => void;
};

/**
 * Attaches a compact keyboard-accessible completion popover to a `<textarea>` (Table cell,
 * Callout body, or inline YAML editor). Call `handleKeyDown(e)` at the top of the textarea's
 * keydown listener, `update()` on input, and `close()` / `dispose()` on blur/teardown.
 */
/**
 * Computes viewport-clamped fixed coordinates for a textarea autocomplete popup, flipping above
 * the anchor when the measured popup height does not fit below it.
 */
export function placeCompleterPopup(
	anchor: { left: number; top: number; bottom: number; width: number },
	popSize: { width: number; height: number },
	viewport: { width: number; height: number },
	margin = 8,
): { left: number; top: number } {
	const popW = Math.min(popSize.width, Math.max(0, viewport.width - margin * 2));
	const popH = Math.min(popSize.height, Math.max(0, viewport.height - margin * 2));
	const maxLeft = Math.max(margin, viewport.width - popW - margin);
	const left = Math.max(margin, Math.min(anchor.left, maxLeft));
	const belowTop = anchor.bottom + 4;
	const fitsBelow = belowTop + popH <= viewport.height - margin;
	const aboveTop = anchor.top - popH - 4;
	const maxTop = Math.max(margin, viewport.height - popH - margin);
	const top = fitsBelow
		? Math.max(margin, Math.min(belowTop, maxTop))
		: aboveTop >= margin
			? aboveTop
			: Math.max(margin, Math.min(belowTop, maxTop));
	return { left, top };
}

export function createTextareaCompleter(
	ta: HTMLTextAreaElement,
	opts: {
		mode: "markdown" | "yaml";
		filePath: () => string;
		getListedDoc?: () => DocFile | undefined;
		onApply?: () => void;
	},
): TextareaCompleter {
	let popEl: HTMLDivElement | null = null;
	let current: TextareaCompletionMatch | null = null;
	let activeIdx = 0;

	const close = () => {
		current = null;
		activeIdx = 0;
		if (popEl) {
			popEl.remove();
			popEl = null;
		}
	};

	const applyItem = (item: TextareaCompletionItem) => {
		if (!current) return;
		const { from, to } = current;
		close();
		ta.setRangeText(item.insert, from, to, "end");
		const pos = from + item.insert.length;
		ta.setSelectionRange(pos, pos);
		opts.onApply?.();
	};

	const render = () => {
		if (!current || !current.items.length || !ta.isConnected || typeof document === "undefined") {
			close();
			return;
		}
		if (!popEl) {
			popEl = document.createElement("div");
			popEl.className = "cm-widget-ac";
			popEl.setAttribute("role", "listbox");
			Object.assign(popEl.style, {
				position: "fixed",
				zIndex: "58",
				minWidth: "200px",
				maxWidth: "360px",
				maxHeight: "210px",
				overflowY: "auto",
				padding: "4px",
				borderRadius: "var(--radius-md, 6px)",
				border: "1px solid var(--input-border, var(--border))",
				background: "var(--side-bg, var(--bg))",
				color: "var(--side-fg, var(--fg))",
				boxShadow: "var(--shadow, 0 8px 24px rgba(0,0,0,0.28))",
				fontFamily: "var(--ui-font, system-ui, sans-serif)",
				fontSize: "var(--text-sm, 12px)",
			});
			document.body.appendChild(popEl);
		}
		popEl.textContent = "";
		current.items.forEach((item, idx) => {
			const row = document.createElement("div");
			row.className = "cm-widget-ac-item";
			row.setAttribute("role", "option");
			row.setAttribute("aria-selected", idx === activeIdx ? "true" : "false");
			Object.assign(row.style, {
				display: "flex",
				alignItems: "baseline",
				gap: "8px",
				padding: "4px 8px",
				borderRadius: "var(--radius-sm, 4px)",
				cursor: "pointer",
				background: idx === activeIdx ? "var(--selected, rgba(128,128,128,0.22))" : "transparent",
				color: idx === activeIdx ? "var(--strong-fg, inherit)" : "inherit",
			});
			const lbl = document.createElement("span");
			lbl.textContent = item.label;
			lbl.style.fontWeight = "500";
			lbl.style.whiteSpace = "nowrap";
			row.appendChild(lbl);
			if (item.detail) {
				const det = document.createElement("span");
				det.textContent = item.detail;
				Object.assign(det.style, {
					marginLeft: "auto",
					fontSize: "11px",
					color: "var(--muted)",
					overflow: "hidden",
					textOverflow: "ellipsis",
					whiteSpace: "nowrap",
				});
				row.appendChild(det);
			}
			row.addEventListener("mousedown", (e) => {
				e.preventDefault();
				e.stopPropagation();
				applyItem(item);
			});
			row.addEventListener("mouseenter", () => {
				if (activeIdx !== idx) {
					activeIdx = idx;
					render();
				}
			});
			popEl!.appendChild(row);
		});

		const rect = ta.getBoundingClientRect();
		const minWidth = Math.min(240, Math.max(180, Math.min(360, rect.width || 220)));
		popEl.style.minWidth = `${minWidth}px`;
		const measuredW = popEl.offsetWidth || Math.min(360, Math.max(220, rect.width || 220));
		const measuredH = popEl.offsetHeight || Math.min(210, current.items.length * 28 + 12);
		const placed = placeCompleterPopup(
			{ left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width },
			{ width: measuredW, height: measuredH },
			{ width: window.innerWidth, height: window.innerHeight },
		);
		popEl.style.left = `${placed.left}px`;
		popEl.style.top = `${placed.top}px`;
	};

	let lastWord = "";
	const update = (explicit = false) => {
		if (!ta.isConnected || ta.selectionStart !== ta.selectionEnd) {
			close();
			return;
		}
		const match = computeTextareaCompletions({
			mode: opts.mode,
			value: ta.value,
			caret: ta.selectionStart ?? 0,
			filePath: opts.filePath(),
			explicit,
			docs: docs(),
			root: state.workspace?.root,
			listedDoc: opts.getListedDoc?.(),
		});
		if (!match || !match.items.length) {
			close();
			return;
		}
		// Another letter is another word: what was chosen for the last one is not what is meant now.
		const word = ta.value.slice(match.from, match.to);
		activeIdx = word === lastWord ? Math.min(activeIdx, match.items.length - 1) : 0;
		lastWord = word;
		current = match;
		render();
	};

	const handleKeyDown = (e: KeyboardEvent): boolean => {
		if (e.isComposing || e.keyCode === 229) return false;
		if ((e.ctrlKey || e.metaKey) && e.code === "Space") {
			e.preventDefault();
			e.stopPropagation();
			update(true);
			return true;
		}
		if (!current || !current.items.length) return false;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			e.stopPropagation();
			activeIdx = (activeIdx + 1) % current.items.length;
			render();
			return true;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			e.stopPropagation();
			activeIdx = (activeIdx - 1 + current.items.length) % current.items.length;
			render();
			return true;
		}
		if (e.key === "Enter" || e.key === "Tab") {
			const picked = current.items[activeIdx];
			// What is typed in full already is not taken from the list: the key does what it does without one.
			if (picked && ta.value.slice(current.from, current.to) === picked.insert) {
				close();
				return false;
			}
			e.preventDefault();
			e.stopPropagation();
			if (picked) applyItem(picked);
			return true;
		}
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			close();
			return true;
		}
		return false;
	};

	return {
		update,
		handleKeyDown,
		close,
		isOpen: () => Boolean(current && current.items.length),
		dispose: close,
	};
}
