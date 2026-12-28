// The tidy sequence (the style guide's six ssl-tidy-* skills) on one file,
// one reviewed step at a time. The skills expect to read the file, search
// the project and keep a context note; the agent here has no file tools
// (M0), so SSL Studio supplies the file, the note and the callers it finds
// through the language server, and keeps the note at the skills' own path,
// design/<name>.tidy.md. Each step's result is checked as the cleanup
// runner did: no new findings, procedures and parameters unchanged, and the
// comments step changing comments only.
import { createStore, snapshot } from "solid-js";
import { localDay } from "../../shared/dates";
import { scanFencedBlocks, stripFencedBlocks } from "../../shared/markdownFences";
import { fallbackSkillPrompt, formatDiagnosticsForPrompt } from "../../shared/sslStarterPack";
import { backend } from "../backend";
import { closeReview, currentReviewSync, openReview, type Check, type Review } from "../editor/Review";
import { monaco } from "../editor/monaco";
import { codeOnly } from "../editor/textmate";
import { diagnostics as lspDiagnostics, session } from "../lsp/session";
import { analyzeStrictly, strictly } from "../lsp/strict";
import { applyText, canonical, documents, folderForPath, historyChanged, isInsideWorkspace, isPathReadOnly, isPrimaryReadOnly, keepTab, log, notify, onWorkspaceFullReset, relativeInWorkspace, save, setState, state, workspaceResetEpoch } from "../state";
import { isAllowedContextPath } from "../plan/assist";
import { procedureSpans } from "../plan/build";
import { createPaidTurnGuard } from "../plan/run";
import { agent, ask, budgetNow, checkedTurnLevel, inOneJob, interrupt, safely } from "./store";
import { whyFailed } from "../../shared/modelTrouble";
import { buildTidyPrompt, changedLines, editsIn, procedureOutline, type StepState } from "./logic";
import { baseName, isInside, joinPath, relativeTo } from "../../shared/paths";
import type { Workspace } from "../../shared/protocol";
import { ticketForFile } from "../../shared/workContext";
import { docs } from "../project";
import { workPrompt } from "../projectDocs";

export type StepKind = "note" | "code" | "report";
export const STEPS: { skill: string; title: string; kind: StepKind; commentsOnly?: boolean }[] = [
	{ skill: "ssl-tidy-context", title: "Context", kind: "note" },
	{ skill: "ssl-tidy-guards", title: "Guards", kind: "code" },
	{ skill: "ssl-tidy-structure", title: "Structure", kind: "code" },
	{ skill: "ssl-tidy-clarity", title: "Clarity", kind: "code" },
	{ skill: "ssl-tidy-comments", title: "Comments", kind: "code", commentsOnly: true },
	{ skill: "ssl-tidy-verify", title: "Verify", kind: "report" },
];
export type { StepState };

export const [tidy, setTidy] = createStore({
	path: null as string | null,
	steps: STEPS.map(() => "pending" as StepState),
	/** Why a step failed, or what it is waiting for; empty otherwise. */
	problems: STEPS.map(() => ""),
});

/** Each step's proposal while it is under review, so it can be shown again if another review took its place. */
const proposals = new Map<number, Review>();
/** Counts the tidy runs: a step that finishes after "Restart" must not mark the new run's steps. */
let generation = 0;
/** Canonical notePath pinned when the current tidy run started so live 1->2 root/alias shifts reset cleanly (C2-11). */
let activeNoteKey: string | null = null;
/** The script as it was when its tidy began: what the last step holds the result against. */
let textAtStart = "";

const rel = (path: string, root: string | undefined = state.workspace?.root, ws?: Workspace | null) => {
	const activeWs = ws !== undefined ? ws : root === state.workspace?.root ? state.workspace : null;
	if (activeWs && ((activeWs.folders?.length ?? 0) > 1 || (root && !isInside(root, path))) && isInsideWorkspace(path, activeWs)) {
		return relativeInWorkspace(path, activeWs).replace(/\\/g, "/");
	}
	return relativeTo(root, path);
};
const base = (path: string) => baseName(path).replace(/\.[^.]+$/, "");

const SAFE_ALIAS_PART_RE = /[\u0000-\u001f\u007f\\/]+/g;

function sanitizeFolderNoteBase(folderName: string, folderIdx: number): string {
	const raw = folderName.trim();
	if (!raw || raw === "." || raw === "..") return `folder-${folderIdx + 1}`;
	const clean = raw.replace(SAFE_ALIAS_PART_RE, "_").replace(/^\.+/, "_");
	if (!clean || clean === "_" || clean === "." || clean === "..") return `folder-${folderIdx + 1}`;
	return clean;
}

/** Assigns a unique, case-insensitive, dot-safe `design/` subfolder segment to every open folder (C3-12, C3-P2-02). */
function resolveFolderNoteSegments(folders: readonly { path: string; name: string }[]): string[] {
	const bases = folders.map((f, idx) => sanitizeFolderNoteBase(f.name, idx));
	const counts = new Map<string, number>();
	for (const b of bases) {
		const k = b.toLowerCase();
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	const used = new Set<string>();
	const assigned = new Array<string>(folders.length);
	// Reserve non-colliding folder aliases first so a suffixed duplicate (e.g. `App-2`) never collides with an existing literal `App-2` folder.
	for (let i = 0; i < folders.length; i++) {
		const b = bases[i]!;
		if ((counts.get(b.toLowerCase()) ?? 0) === 1) {
			assigned[i] = b;
			used.add(b.toLowerCase());
		}
	}
	for (let i = 0; i < folders.length; i++) {
		if (assigned[i] !== undefined) continue;
		const b = bases[i]!;
		let n = i + 1;
		let candidate = `${b}-${n}`;
		while (used.has(candidate.toLowerCase())) {
			n++;
			candidate = `${b}-${n}`;
		}
		assigned[i] = candidate;
		used.add(candidate.toLowerCase());
	}
	return assigned;
}

/** Disambiguates tidy note paths by the script's relative path under Primary `design/` (folder-prefixed, collision-proof, and dot-sanitized in multi-root; B4, C3-12, C3-P2-02). */
export const notePath = (path: string, root: string | undefined = state.workspace?.root, ws?: Workspace | null): string => {
	const activeWs = ws !== undefined ? ws : root === state.workspace?.root ? state.workspace : null;
	const useWsRel = Boolean(activeWs && ((activeWs.folders?.length ?? 0) > 1 || (root && !isInside(root, path))) && isInsideWorkspace(path, activeWs));
	let parts: string[];
	if (useWsRel && activeWs) {
		const folders = activeWs.folders ?? [];
		const owner = folderForPath(path, activeWs);
		if (owner && folders.length > 0) {
			const ownerIdx = Math.max(0, folders.findIndex((f) => canonical(f.path) === canonical(owner.path)));
			const segments = resolveFolderNoteSegments(folders);
			const prefix = segments[ownerIdx] ?? sanitizeFolderNoteBase(owner.name, ownerIdx);
			const innerParts = relativeTo(owner.path, path)
				.replace(/\\/g, "/")
				.split("/")
				.filter((p) => p && p !== "." && p !== "..")
				.map((p) => (p.startsWith(".") ? p.replace(/^\.+/, "_") : p));
			parts = [prefix, ...innerParts];
		} else {
			parts = relativeInWorkspace(path, activeWs)
				.replace(/\\/g, "/")
				.split("/")
				.filter((p) => p && p !== "." && p !== "..")
				.map((p) => (p.startsWith(".") ? p.replace(/^\.+/, "_") : p));
		}
	} else {
		const relPath = root && isInside(root, path) ? relativeTo(root, path).replace(/\\/g, "/") : baseName(path);
		parts = relPath
			.split("/")
			.filter((p) => p && p !== "." && p !== "..")
			.map((p) => (p.startsWith(".") ? p.replace(/^\.+/, "_") : p));
	}
	if (!parts.length) parts.push(baseName(path).replace(/^\.+/, "_") || "script");
	parts[parts.length - 1] = `${parts[parts.length - 1]!.replace(/\.[^.]+$/, "")}.tidy.md`;
	return root ? joinPath(root, "design", ...parts) : joinPath("design", ...parts);
};

/** True when Primary or the resolved `design/<rel>.tidy.md` note target lives inside a read-only folder (C2-02). */
export const tidyNoteReadOnly = (path: string, ws: Workspace | null = state.workspace): boolean => {
	if (!ws) return false;
	if (isPrimaryReadOnly(ws)) return true;
	return isPathReadOnly(notePath(path, ws.root, ws), ws);
};

export function startTidy() {
	if (snapshot(agent).busy) return notify("The agent is still working on the last request.");
	if (snapshot(tidy).steps.includes("review")) return notify("A tidy step is already under review. Accept or reject it first.");
	const cur = snapshot(state);
	const path = cur.groups[cur.activeGroup]?.active ?? null;
	const root = cur.workspace?.root;
	if (!path || documents.get(path)?.model.getLanguageId() !== "ssl") return notify("Open an SSL file to tidy.");
	if (!root || !isInsideWorkspace(path, cur.workspace)) return notify("Open an SSL file inside the workspace to tidy.");
	const owner = folderForPath(path, cur.workspace);
	const ownerRel = owner ? relativeTo(owner.path, path).replace(/\\/g, "/") : relativeTo(root, path).replace(/\\/g, "/");
	if (!isAllowedContextPath(ownerRel)) return notify("Cannot tidy hidden files or workspace metadata.", "error");
	if (isPathReadOnly(path, cur.workspace)) return notify("Cannot tidy a file inside a read-only workspace folder.", "error");
	if (isPrimaryReadOnly(cur.workspace)) return notify("Cannot tidy while the Primary workspace folder is read-only (tidy notes are written to Primary design/).", "error");
	const targetNote = notePath(path, root, cur.workspace);
	if (isPathReadOnly(targetNote, cur.workspace)) return notify("Cannot tidy while the target tidy notes folder (design/) is read-only.", "error");
	generation++;
	activeNoteKey = canonical(targetNote);
	textAtStart = documents.get(path)!.model.getValue();
	// The steps are proposed for this file: its tab stays while they are.
	keepTab(path);
	proposals.clear();
	setTidy((s) => {
		s.path = path;
		s.steps = STEPS.map(() => "pending");
		s.problems = STEPS.map(() => "");
	});
}

/** Clears tidy state, closes any Tidy-owned open review, and clears pending step proposals (e.g. workspace switch or dismiss). */
export function resetTidy() {
	const wasRunning = snapshot(tidy).steps.includes("running");
	const activeRev = currentReviewSync();
	const ownedByTidy = Boolean(activeRev && [...proposals.values()].some((p) => p === activeRev));
	generation++;
	activeNoteKey = null;
	proposals.clear();
	setTidy((s) => {
		s.path = null;
		s.steps = STEPS.map(() => "pending");
		s.problems = STEPS.map(() => "");
	});
	if (ownedByTidy) closeReview();
	if (wasRunning) void interrupt();
}

onWorkspaceFullReset(() => {
	resetTidy();
});

/** Resets Tidy cleanly whenever a live Primary switch, folder removal, or note-path shift invalidates the active tidy target (C2-11). */
export function reconcileTidyWorkspace(nextWs: Workspace | null, primaryChanged: boolean) {
	const curPath = snapshot(tidy).path;
	if (!curPath) return;
	const nextNoteKey = nextWs ? canonical(notePath(curPath, nextWs.root, nextWs)) : null;
	if (!nextWs || primaryChanged || !isInsideWorkspace(curPath, nextWs) || (activeNoteKey !== null && nextNoteKey !== activeNoteKey)) {
		resetTidy();
	}
}

/** The proposal a step has under review, if any: the panel compares it with the review that is open. */
export const proposalOf = (index: number) => proposals.get(index);

/** Opens a step's proposal again, after another review was kept in its place. */
export async function showReview(index: number) {
	const proposal = proposals.get(index);
	if (proposal) await present(index, proposal);
}

/** Shows a proposal. If the user keeps another review open instead, it waits behind the step's "Show review". */
async function present(index: number, proposal: Review) {
	const shown = await openReview(proposal);
	if (proposals.get(index) !== proposal) {
		if (shown && currentReviewSync() === proposal) closeReview();
		return;
	}
	setTidy((s) => {
		s.problems[index] = shown ? "" : "Its proposal is waiting: press Show review when the other review is closed.";
	});
	if (!shown) notify(`${STEPS[index]!.title}: the proposal is kept. Press Show review in the Agent panel to see it.`);
}

async function readNote(path: string, root: string | undefined = state.workspace?.root, ws?: Workspace | null): Promise<string | null> {
	const target = notePath(path, root, ws);
	const open = documents.get(canonical(target));
	if (open) return open.model.getValue();
	try {
		return (await backend.read(target)).text;
	} catch {
		return null;
	}
}

async function writeNoteFile(
	noteFile: string,
	content: string,
	forceSave = false,
	onApplied?: (appliedModelText: string) => void,
	stillActive?: () => boolean,
) {
	const key = canonical(noteFile);
	const open = documents.get(key);
	if (open && !open.model.isDisposed()) {
		const shouldSave = forceSave || !state.dirty[key];
		const alreadyApplied = open.model.getValue() === content;
		if (alreadyApplied || applyText(key, content)) {
			onApplied?.(open.model.getValue());
			if (shouldSave) {
				const saved = await save(key, { format: false });
				if (stillActive && !stillActive()) return;
				if (!saved) throw new Error(`Could not save ${baseName(noteFile)}.`);
			}
			return;
		}
	}
	try {
		await backend.historyKeep(noteFile).catch(() => {});
		if (stillActive && !stillActive()) return;
		await backend.write(noteFile, content);
	} catch (err) {
		if (stillActive && !stillActive()) return;
		throw err;
	}
	if (stillActive && !stillActive()) return;
	historyChanged.fire(key);
	setState((s) => {
		s.treeVersion += 1;
	});
}

function matchesFenceLanguage(actual: string, wanted: string): boolean {
	const a = actual.toLowerCase();
	const w = wanted.toLowerCase();
	if (a === w) return true;
	return (w === "markdown" || w === "md") && (a === "markdown" || a === "md");
}

/**
 * Fence-depth-aware CommonMark extractor for blocks of one language from a reply
 * (`markdown`/`md` aliased, supports ``` and ~~~ of any length >= 3, and only
 * closes on standalone line-start fences so ``` inside SSL comments/strings never truncates).
 */
export function fenced(text: string, language: string): string[] {
	return scanFencedBlocks(text)
		.filter((b) => matchesFenceLanguage(b.lang, language))
		.map((b) => b.code);
}

/**
 * Picks the primary/full-file SSL block from a tidy reply rather than blindly
 * taking a tiny trailing illustrative `.at(-1)` snippet.
 */
export function pickPrimarySslBlock(blocks: readonly string[], originalText: string): string | undefined {
	if (!blocks.length) return undefined;
	if (blocks.length === 1) return blocks[0];
	const maxLen = Math.max(...blocks.map((b) => b.length));
	const substantial = blocks.filter((b) => b.length >= maxLen * 0.5);
	const origNorm = originalText.replace(/\r\n/g, "\n").trim();
	const modified = substantial.filter((b) => b.trim() !== origNorm);
	const pool = modified.length ? modified : substantial;
	const nonEmptyLines = (s: string) => s.split("\n").filter((l) => l.trim().length > 0).length;
	return [...pool].sort((a, b) => b.length - a.length || nonEmptyLines(b) - nonEmptyLines(a))[0];
}

/** True only when the reply explicitly states `UNCHANGED` on its own line outside fenced code blocks. */
export function isExplicitUnchanged(replyText: string): boolean {
	return /^[ \t]*(?:[*_`]*unchanged[*_`]*)[\t .!]*$/im.test(stripFencedBlocks(replyText));
}

/**
 * The callers as the agent is given them. "(none found in the workspace)" is said only when the text search for
 * the script's name read every file: one that ran out of time has found nothing because it did not look, and the
 * agent took a script with callers for one nobody calls. With lines found, the same is said after them.
 */
export function callersSaid(lines: readonly string[], name: string, timedOut: boolean): string {
	const cutShort = `(the text search for "${name}" ran out of time before it had read every file: there may be ${lines.length ? "more callers than are listed" : "callers, though none is listed"})`;
	if (!lines.length) return timedOut ? cutShort : "(none found in the workspace)";
	return timedOut ? `${lines.join("\n")}\n${cutShort}` : lines.join("\n");
}

/** Call sites in other files across all open workspace roots, from the language server's references, plus a text search for the script's name. */
async function callers(path: string, model: monaco.editor.ITextModel, root: string, ws?: Workspace | null): Promise<string> {
	const selfKey = canonical(path);
	const isAllowedCaller = (filePath: string) => {
		if (!root) return false;
		if (canonical(filePath) === selfKey) return false;
		if (isInside(root, filePath)) return isAllowedContextPath(relativeTo(root, filePath));
		const owner = ws ? folderForPath(filePath, ws) : null;
		if (!owner) return false;
		return isAllowedContextPath(relativeTo(owner.path, filePath));
	};
	const lines: string[] = [];
	const procedures: monaco.languages.DocumentSymbol[] = [];
	const walk = (list: monaco.languages.DocumentSymbol[]) =>
		list.forEach((s) => (s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method ? procedures.push(s) : walk(s.children ?? [])));
	walk(await session.documentSymbols(model).catch(() => []));
	const fileLinesCache = new Map<string, string[] | null>();
	const readCallerLine = async (filePath: string, lineIndex: number): Promise<string> => {
		const key = canonical(filePath);
		const open = documents.get(key);
		if (open && !open.model.isDisposed()) {
			const lineNum = lineIndex + 1;
			return lineNum >= 1 && lineNum <= open.model.getLineCount() ? open.model.getLineContent(lineNum).trim() : "";
		}
		if (!fileLinesCache.has(key)) {
			const text = await backend.read(filePath).then(
				(f) => (f.binary ? null : f.text),
				() => null,
			);
			fileLinesCache.set(key, text === null ? null : text.split(/\r?\n/));
		}
		const cached = fileLinesCache.get(key);
		return cached?.[lineIndex]?.trim() ?? "";
	};
	for (const p of procedures) {
		const refs = (await session
			.request("textDocument/references", { textDocument: { uri: model.uri.toString() }, position: { line: p.selectionRange.startLineNumber - 1, character: p.selectionRange.startColumn - 1 }, context: { includeDeclaration: false } })
			.catch(() => [])) as { uri: string; range: any }[];
		for (const r of refs ?? []) {
			const file = monaco.Uri.parse(r.uri).fsPath;
			if (!isAllowedCaller(file)) continue;
			const snippet = await readCallerLine(file, r.range.start.line);
			lines.push(`${p.name} ← ${rel(file, root, ws)}:${r.range.start.line + 1}: ${snippet}`);
		}
	}
	// Asked for with whether the scan read every file (`callersSaid`). A search that fails or gives no answer is, as
	// before, one that found nothing.
	const scan = await backend.searchScan(base(path), { caseSensitive: false }).catch(() => null);
	for (const hit of (scan?.hits ?? []).filter((h) => isAllowedCaller(h.path)).slice(0, 60))
		lines.push(`text "${base(path)}" ← ${rel(hit.path, root, ws)}:${hit.line}: ${hit.text.trim()}`);
	return callersSaid(lines, base(path), Boolean(scan?.timedOut));
}

/** The outline a step is given of its script, or nothing when the language server has none to give. */
async function outlineOf(text: string): Promise<string> {
	try {
		const [tree, calls, unused] = await Promise.all([session.scratchTree(text), session.scratchCalls(text), strictly(text, new Set(["unused_variable"])).catch(() => [])]);
		return procedureOutline(procedureSpans(tree), calls, unused);
	} catch {
		return "";
	}
}

export function prompt(
	step: (typeof STEPS)[number],
	index: number,
	path: string,
	root: string,
	text: string,
	note: string | null,
	found?: string,
	workContext?: string,
	ws?: Workspace | null,
	extra?: { baselineDiagnostics?: string; skillFallback?: string; outline?: string; places?: boolean; changes?: string },
) {
	return buildTidyPrompt({
		step,
		index,
		fileRel: rel(path, root, ws),
		noteRel: relativeTo(root, notePath(path, root, ws)).replace(/\\/g, "/"),
		text,
		note,
		found,
		workContext,
		baselineDiagnostics: extra?.baselineDiagnostics,
		skillFallback: extra?.skillFallback,
		outline: extra?.outline,
		places: extra?.places,
		changes: extra?.changes,
	});
}

function procedureShape(symbols: monaco.languages.DocumentSymbol[]): string[] {
	const out: string[] = [];
	const walk = (list: monaco.languages.DocumentSymbol[]) =>
		list.forEach((s) =>
			s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method ? out.push(`${s.name}(${(s.children ?? []).map((c) => c.name).join(", ")})`) : walk(s.children ?? []),
		);
	walk(symbols);
	return out.sort();
}

export type AnalyzeSnapshot = {
	diagnostics: { code?: string }[];
	symbols: monaco.languages.DocumentSymbol[];
	timedOut: boolean;
};

/** Evaluates tidy verification checks; marks LSP-dependent and grammar-dependent checks as `ok: null` whenever unverified. */
export function evaluateTidyChecks(
	a: AnalyzeSnapshot,
	b: AnalyzeSnapshot,
	before: string,
	after: string,
	commentsOnly: boolean,
	codeOnlyFn: (text: string) => string | null = codeOnly,
): Check[] {
	const count = (list: { code?: string }[]) => list.reduce((m, d) => m.set(d.code ?? "?", (m.get(d.code ?? "?") ?? 0) + 1), new Map<string, number>());
	const ca = count(a.diagnostics);
	const added = [...count(b.diagnostics)].filter(([code, n]) => n > (ca.get(code) ?? 0)).map(([code, n]) => `${code} +${n - (ca.get(code) ?? 0)}`);
	const shapeA = procedureShape(a.symbols).join("; ");
	const shapeB = procedureShape(b.symbols).join("; ");
	// A server that did not answer has found nothing because it said nothing: neither findings nor procedure shapes are verified.
	const silent = a.timedOut || b.timedOut;
	const result: Check[] = [
		silent
			? { label: "The language server did not answer", ok: null, detail: "new findings could not be checked. Reject and run the step again when the server is ready, or check the result yourself." }
			: { label: "No new findings", ok: !added.length, detail: added.join(", ") || `${b.diagnostics.length} findings after, ${a.diagnostics.length} before` },
		silent
			? { label: "Procedures and parameters unchanged", ok: null, detail: "could not be checked because the language server did not answer." }
			: { label: "Procedures and parameters unchanged", ok: shapeA === shapeB, detail: shapeA === shapeB ? undefined : `before: ${shapeA} · after: ${shapeB}` },
	];
	if (commentsOnly) {
		const codeA = codeOnlyFn(before);
		const codeB = codeOnlyFn(after);
		result.push(
			codeA === null || codeB === null
				? { label: "Only comments changed", ok: null, detail: "SSL grammar is not loaded yet; verify manually that only comments changed." }
				: { label: "Only comments changed", ok: codeA === codeB },
		);
	}
	const kb = (s: string) => (new TextEncoder().encode(s).length / 1024).toFixed(1);
	result.push({ label: "Size", ok: null, detail: `${kb(before)} KB → ${kb(after)} KB` });
	return result;
}

async function checks(before: string, after: string, commentsOnly: boolean, name = "text.ssl"): Promise<Check[]> {
	const [a, b] = await Promise.all([analyzeStrictly(before, name), analyzeStrictly(after, name)]);
	return evaluateTidyChecks(a, b, before, after, commentsOnly);
}

/**
 * Whether two texts are the same note. Line ends and the blank end of the file are left out of it: a review shows
 * the proposed side with the note's own line ends, and a note is saved with one line end after its last line.
 */
export function sameNote(a: string, b: string): boolean {
	const lines = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\s*$/, "");
	return lines(a) === lines(b);
}

/** The note with a step's entry after it: what is saved with an accepted step, and what is shown for one that changes no code. */
export function noteWithEntry(note: string, heading: string, entry: string): string {
	// The entry goes under a heading of its own here: one that the agent wrote over it said the same again.
	const said = entry.trim().replace(/^(?:#{1,6} .*\n\s*)+/, "");
	return `${note.replace(/\s*$/, "")}\n\n## ${heading} (${localDay()})\n\n${said}\n`;
}

async function appendToNote(
	path: string,
	heading: string,
	entry: string,
	root: string | undefined = state.workspace?.root,
	stillActive?: () => boolean,
	ws?: Workspace | null,
): Promise<boolean> {
	const target = notePath(path, root, ws);
	const note = (await readNote(path, root, ws)) ?? `# Tidy notes: ${rel(path, root, ws)}\n`;
	if (stillActive && !stillActive()) return false;
	await writeNoteFile(target, noteWithEntry(note, heading, entry), false, undefined, stillActive);
	return !stillActive || stillActive();
}

/** A script up to this many lines is asked for whole: that is as quick, and there is nothing to place. */
const WHOLE_LINES = 60;

/** Runs one step. Whatever goes wrong, the step ends in a state it can be run again from. */
export async function runStep(index: number) {
	const pinnedWs = snapshot(state).workspace;
	const pinnedRoot = pinnedWs?.root;
	const path = snapshot(tidy).path;
	const doc = path ? documents.get(path) : undefined;
	if (!pinnedRoot || !path || !doc) return notify("The file being tidied is not open.");
	if (!isInsideWorkspace(path, pinnedWs)) return notify("The file being tidied is outside the open workspace.");
	if (isPathReadOnly(path, pinnedWs)) return notify("Cannot tidy a file inside a read-only workspace folder.", "error");
	if (isPrimaryReadOnly(pinnedWs)) return notify("Cannot tidy while the Primary workspace folder is read-only.", "error");
	const targetNote = notePath(path, pinnedRoot, pinnedWs);
	if (isPathReadOnly(targetNote, pinnedWs)) return notify("Cannot tidy while the target tidy notes folder (design/) is read-only.", "error");
	if (snapshot(agent).busy || snapshot(tidy).steps.includes("running")) {
		return notify("A tidy step or agent request is already running.");
	}
	const pinnedRootCanon = canonical(pinnedRoot);
	const startResetEpoch = workspaceResetEpoch();
	const startVersion = doc.model.getAlternativeVersionId();
	const stillSameWorkspace = () => {
		if (workspaceResetEpoch() !== startResetEpoch) return false;
		const wsNow = snapshot(state).workspace;
		const root = wsNow?.root;
		return Boolean(root && canonical(root) === pinnedRootCanon && isInsideWorkspace(path, wsNow));
	};
	const step = STEPS[index]!;
	const mine = generation;
	/** Moves the step on, unless the tidy was restarted or the workspace changed meanwhile. */
	const mark = (to: StepState, problem = "") => {
		if (mine !== generation || !stillSameWorkspace()) return;
		if (to !== "review") proposals.delete(index);
		setTidy((s) => {
			s.steps[index] = to;
			s.problems[index] = problem;
		});
	};
	/** Puts a proposal up for review and remembers it until it is accepted or rejected. */
	const propose = async (proposal: Review) => {
		if (mine !== generation || !stillSameWorkspace()) return;
		proposals.set(index, proposal);
		mark("review");
		await present(index, proposal);
	};
	/**
	 * Puts a new text of the context note up for review: the one way anything the agent wrote gets into the note
	 * without a change to the code beside it. `from` is the note as the step read it. What is accepted is written
	 * only over that: a note that has changed since (another step's entry, the user's own lines) was written over
	 * whole. And a text that is the note as it stands is not written at all.
	 */
	const proposeNote = (title: string, from: string, proposed: string, effect: string, states: { accepted: StepState; rejected: StepState }) => {
		let appliedText: string | null = null;
		let retryNeedsSave = false;
		return propose({
			title,
			path: targetNote,
			original: from,
			proposed,
			language: "markdown",
			effect,
			onAccept: async (final) => {
				if (mine !== generation || !stillSameWorkspace()) {
					throw new Error("The workspace or tidy session changed while this tidy step was running.");
				}
				const curWs = snapshot(state).workspace;
				if (isPrimaryReadOnly(curWs) || isPathReadOnly(targetNote, curWs)) {
					throw new Error("Cannot save tidy context note while its workspace folder is read-only.");
				}
				const now = (await readNote(path, pinnedRoot, pinnedWs)) ?? "";
				if (mine !== generation || !stillSameWorkspace()) {
					throw new Error("The workspace or tidy session changed while this tidy step was running.");
				}
				if (appliedText === null && sameNote(now, final)) return mark("unchanged");
				if (!sameNote(now, from) && !(appliedText !== null && sameNote(now, appliedText))) {
					throw new Error(`${relativeTo(pinnedRoot, targetNote)} was changed after this tidy step read it. Reject and run the step again so that change is not written over.`);
				}
				const shouldSave = appliedText === null ? !state.dirty[canonical(targetNote)] : retryNeedsSave;
				await writeNoteFile(
					targetNote,
					final.replace(/\s*$/, "") + "\n",
					shouldSave,
					(actual) => {
						appliedText = actual;
						retryNeedsSave = shouldSave;
					},
					() => mine === generation && stillSameWorkspace(),
				);
				if (mine !== generation || !stillSameWorkspace()) return;
				mark(states.accepted);
			},
			onReject: () => {
				if (mine !== generation) return;
				if (!stillSameWorkspace()) {
					resetTidy();
					return;
				}
				mark(states.rejected);
			},
		});
	};
	await safely(
		`Tidy step ${index + 1} (${step.title}) did not finish`,
		async () => {
			const prevState = snapshot(tidy).steps[index] ?? "pending";
			mark("running");
			const note = await readNote(path, pinnedRoot, pinnedWs);
			if (mine !== generation || !stillSameWorkspace()) return;
			if (index > 0 && !note && step.kind !== "note") {
				mark(prevState);
				return notify("Run the context step first: the later steps rely on its note.");
			}
			const text = doc.model.getValue();
			// Asked to prove changes that nobody made, a model made some up.
			if (step.kind === "report" && sameNote(textAtStart, text)) {
				mark("unchanged");
				return notify("Nothing was changed since this tidy began, so there is nothing to verify.");
			}
			const found = step.kind === "note" ? await callers(path, doc.model, pinnedRoot, pinnedWs) : undefined;
			if (mine !== generation || !stillSameWorkspace()) return;
			const baselineSnap = await session.analyze(text, baseName(path)).catch(() => null);
			if (mine !== generation || !stillSameWorkspace()) return;
			const rawBaseline =
				baselineSnap && !baselineSnap.timedOut
					? baselineSnap.diagnostics
					: (lspDiagnostics?.[doc.model.uri.toString()] ?? []);
			const baselineDiagnostics =
				formatDiagnosticsForPrompt(rawBaseline, rel(path, pinnedRoot, pinnedWs), 25, 2400) ||
				(baselineSnap && !baselineSnap.timedOut
					? `LIVE STARLIMS-LSP DIAGNOSTICS FOR ${rel(path, pinnedRoot, pinnedWs)}: 0 errors, 0 warnings.`
					: "");
			const outline = await outlineOf(text);
			if (mine !== generation || !stillSameWorkspace()) return;
			const rawSkills = await backend.agent("skills", []).catch(() => []);
			if (mine !== generation || !stillSameWorkspace()) return;
			const loadedSkills = Array.isArray(rawSkills)
				? rawSkills.map((s) => (s as { id?: string } | null)?.id ?? "").filter(Boolean)
				: [];
			const hasSkill = loadedSkills.some((id) => id.toLowerCase() === step.skill.toLowerCase());
			const skillFallback = hasSkill ? undefined : (fallbackSkillPrompt(step.skill) ?? undefined);
			if (!hasSkill && skillFallback) {
				log(
					`Tidy ${step.title}: ${step.skill} is not installed in opencode; using SSL Studio built-in starter guidance (install the SSL Starter Pack in Customizations to edit it).`,
					"agent",
					"info",
				);
			}
			// Only attach governing ticket context on Step 0 (Context) using this script's actual linked ticket — never an unrelated active ticket!
			const ownerRoot = folderForPath(path, pinnedWs)?.path ?? pinnedRoot;
			const scriptTicket = index === 0 ? ticketForFile(docs(), path, ownerRoot) : "";
			const work = scriptTicket ? await workPrompt(scriptTicket, { specs: false, budget: budgetNow() }).catch(() => null) : null;
			if (mine !== generation || !stillSameWorkspace()) return;
			const asking = (places: boolean) => ask(
				prompt(step, index, path, pinnedRoot, text, note, found, work?.text, pinnedWs, {
					baselineDiagnostics: baselineDiagnostics || undefined,
					skillFallback,
					outline: outline || undefined,
					places,
					changes: step.kind === "report" ? changedLines(textAtStart, text) : undefined,
				}),
				{
					title: `Tidy ${step.title}: ${rel(path, pinnedRoot, pinnedWs)}`,
					...(hasSkill ? { skills: [step.skill] } : {}),
					show: `Tidy step ${index + 1}, ${step.title.toLowerCase()}: ${rel(path, pinnedRoot, pinnedWs)}`,
					toolLimit: 4,
					variant: checkedTurnLevel(),
					channel: "automation",
				},
			);
			// Writing out a long script to change a few of its lines takes a minute, and is a chance to change others.
			const places = step.kind === "code" && text.split("\n").length > WHOLE_LINES;
			const wanted = () => mine === generation && stillSameWorkspace();
			const replied = await inOneJob(async () => {
				const reply = await asking(places);
				if (!wanted()) return null;
				const edited = reply?.outcome === "succeeded" && step.kind === "code" ? editsIn(text, reply.text) : undefined;
				if (edited !== null && !(places && edited === undefined && reply?.outcome === "succeeded" && !isExplicitUnchanged(reply.text))) return { reply, edited };
				log(`${step.title}: the reply has no edits that can be made in the script as it is. Asking for the whole script instead.`, "agent", "info");
				// The step was begun as one turn: a second one that may cost money is asked for.
				if (!(await createPaidTurnGuard(`${step.title} again, for the whole script`, 1, wanted)(1))) {
					if (wanted()) mark("failed", "The reply has no edits that can be made in the script as it is, and the whole script was not asked for. Try again.");
					return null;
				}
				return { reply: await asking(false), edited: undefined };
			});
			if (!replied || !wanted()) return;
			const { reply, edited } = replied;
			if (!reply) return mark("failed", "The request did not go through: see Output → Agent for details.");
			const why = reply.error ? `: ${whyFailed(reply.error)}` : ".";
			if (reply.outcome !== "succeeded") return mark("failed", reply.outcome === "interrupted" ? `Stopped before it finished${why}` : `The reply ${reply.outcome === "timeout" ? "timed out" : "failed"}${why}`);
			const markdown = fenced(reply.text, "markdown").join("\n\n") || (step.kind === "code" ? "" : reply.text.trim());

			if (step.kind === "note" || step.kind === "report") {
				const current = note ?? "";
				// A reply with nothing in it is not a note: it was put up as one, to be saved over the note that is there.
				if (!markdown.trim()) return mark("failed", "The reply was empty: there is nothing to put in the note. Try again.");
				const proposed = step.kind === "note" ? markdown : `${current.replace(/\s*$/, "")}\n\n## Verify (${localDay()})\n\n${markdown}\n`;
				// The note as it stands, sent back: it was put up for a review with nothing in it to see, and saved again.
				if (sameNote(current, proposed)) {
					mark("unchanged");
					log(`${step.title}: the note is as it was. There is nothing to review, and nothing was written.`, "agent", "info");
					return;
				}
				return proposeNote(`Tidy ${index + 1}/6 ${step.title}`, current, proposed, `Accepting saves the right side as the context note, ${relativeTo(pinnedRoot, targetNote)}.`, { accepted: "accepted", rejected: "rejected" });
			}

			// A reply that says nothing changes may quote the code it means: that is no script.
			const code = edited ?? (isExplicitUnchanged(reply.text) ? undefined : pickPrimarySslBlock(fenced(reply.text, "ssl"), text));
			// The script written out as it is: it was put up for a review in which no lines differ.
			const asItWas = code !== undefined && sameNote(code, text);
			if (!code || asItWas) {
				if (asItWas || isExplicitUnchanged(reply.text)) {
					log(`${step.title}: no changes proposed (UNCHANGED).`, "agent", "info");
					if (!markdown.trim()) return mark("unchanged");
					// The step's entry for the note is the agent's words as much as its code is. It was added to the note's
					// file as it came, unseen, while the agent is told that what it returns is saved after a review: it is
					// shown first, like everything else a step writes. The code is unchanged whatever becomes of the entry.
					const current = note ?? `# Tidy notes: ${rel(path, pinnedRoot, pinnedWs)}\n`;
					return proposeNote(
						`Tidy ${index + 1}/6 ${step.title}: note`,
						note ?? "",
						noteWithEntry(current, `Step ${index + 1}: ${step.title}`, markdown),
						`${rel(path, pinnedRoot, pinnedWs)} stays as it is. Accepting saves the right side as the context note, ${relativeTo(pinnedRoot, targetNote)}.`,
						{ accepted: "unchanged", rejected: "unchanged" },
					);
				}
				const excerpt = reply.text.trim().replace(/\s+/g, " ").slice(0, 240);
				log(`Tidy ${step.title}: reply did not contain an \`\`\`ssl block or UNCHANGED.${excerpt ? ` Excerpt: ${excerpt}` : ""}`, "agent", "warn");
				mark("failed", "The reply contained neither an ```ssl block nor UNCHANGED. See Output → Agent and try again.");
				return;
			}
			const proposed = code.endsWith("\n") || !text.endsWith("\n") ? code : code + "\n";
			const stepChecks = await checks(text, proposed, Boolean(step.commentsOnly), baseName(path));
			if (mine !== generation || !stillSameWorkspace()) return;
			let noteAppended = false;
			await propose({
				title: `Tidy ${index + 1}/6 ${step.title}`,
				path,
				original: text,
				proposed,
				language: "ssl",
				checks: stepChecks,
				note: markdown || undefined,
				noteTitle: "What the agent says it changed (goes into the context note)",
				disableQuickFix: Boolean(step.commentsOnly),
				onRefreshChecks: async (nextText) => ({
					checks: await checks(text, nextText, Boolean(step.commentsOnly), baseName(path)),
					hasNote: false,
				}),
				effect: "Accepting puts the right side into the editor as one edit you can undo. The file is not saved.",
				onFixWithAgent: (editedProposed, live) => {
					void import("./Agent").then((m) =>
						m.draftFixWithAgent({
							path,
							title: `Tidy ${index + 1}/6 ${step.title}`,
							checks: live?.checks ?? stepChecks,
							proposed: editedProposed,
							language: "ssl",
							note: live ? live.note : (markdown || undefined),
						}),
					);
				},
				onAccept: async (final) => {
					if (mine !== generation || !stillSameWorkspace()) {
						throw new Error("The workspace or tidy session changed while this tidy step was running.");
					}
					const curWs = snapshot(state).workspace;
					if (isPathReadOnly(path, curWs)) {
						throw new Error(`Cannot apply tidy step because ${rel(path, pinnedRoot, pinnedWs)} is in a read-only workspace folder.`);
					}
					const currentDoc = documents.get(path);
					if (!currentDoc) throw new Error(`${rel(path, pinnedRoot, pinnedWs)} is no longer open. Open it again, then accept`);
					if (currentDoc.model.getAlternativeVersionId() !== startVersion) {
						throw new Error(`${rel(path, pinnedRoot, pinnedWs)} was edited after this tidy step started. Reject and run the step again so your edits are not overwritten.`);
					}
					// Apply the undoable code edit synchronously first so no await gap sits between the version check and applyText.
					if (!applyText(path, final)) {
						throw new Error(`${rel(path, pinnedRoot, pinnedWs)} could not be updated because its editor was closed.`);
					}
					let noteWarning = "";
					const isActive = () => mine === generation && stillSameWorkspace();
					if (markdown && !noteAppended && isActive()) {
						const noteWs = snapshot(state).workspace;
						if (isPrimaryReadOnly(noteWs) || isPathReadOnly(targetNote, noteWs)) {
							noteWarning = " (Context note skipped because its workspace folder is read-only.)";
						} else {
							try {
								const wrote = await appendToNote(path, `Step ${index + 1}: ${step.title}`, markdown, pinnedRoot, isActive, pinnedWs);
								if (wrote) noteAppended = true;
							} catch (e: any) {
								if (!isActive()) return;
								noteWarning = ` (Context note could not be updated: ${e?.message ?? e})`;
							}
						}
					}
					if (!isActive()) return;
					mark("accepted");
					notify(`${step.title} applied. Review and save the file; undo reverts it.${noteWarning}`, noteWarning ? "error" : "info");
				},
				onReject: () => {
					if (mine !== generation) return;
					if (!stillSameWorkspace()) {
						resetTidy();
						return;
					}
					mark("rejected");
				},
			});
		},
		(message) => mark("failed", message),
	);
}
