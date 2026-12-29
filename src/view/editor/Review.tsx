// Review of a proposed text against the current one: local-history restores
// and every agent step go through here. Nothing changes until Accept, and
// Accept is an undoable edit, not a save (ADR 0002). The review stays open
// until the accept has worked, so a failed write loses nothing.
import { wrapsLines } from "../project";
import { shownPath } from "../../shared/osWords";
import { appMade } from "./appMade";
import DOMPurify from "dompurify";
import { DEFAULT_CODE_FONT, resolveFontStack } from "../../shared/fonts";
import { frontMatter } from "../../shared/frontMatter";
import { diffMarkdownBlocks, diffPlainTextHtml, type MarkdownDiffRow } from "../../shared/markdownDiff";
import { initialReviewLayout, reviewLayoutKey, type ReviewFormat, type ReviewLayout } from "../../shared/menuBar";
import { formatDiagnosticWithHint } from "../../shared/sslStarterPack";
import { Icon } from "../Icon";
import { Waited } from "../agent/Waited";
import { createEffect, createMemo, createSignal, flush, For, onCleanup, onSettled, Show, snapshot, untrack } from "solid-js";
import { choose } from "../dialogs";
import { session } from "../lsp/session";
import { modalOpen } from "../modal";
import { rowMenuOpen } from "../panels/RowMenu";
import { IconButton } from "../panels/Rows";
import { shellKeysLabel } from "../keys";
import { conflictFrom } from "../../shared/conflicts";
import { activePath, canonical, focusEditor, isInsideWorkspace, isPathReadOnly, keepTab, openFile, relativeInWorkspace, setState, state, notify, workspaceResetEpoch } from "../state";
import type { Workspace } from "../../shared/protocol";
import { baseName, joinPath, relativeTo } from "../../shared/paths";
import { fitTexts, changeAt, chosenOf, partChange, sameLines, type PartChange } from "../../shared/stageParts";
import { recall, remember } from "../graph/canvas";
import { CenterTabStrip } from "./CenterTabStrip";
import { observeMarkerHoverSeverity } from "./hoverSeverity";
import { languageFor } from "./languages";
import { drawnMarkdown, finishMarkdown, hydrateMathInElement } from "./markdownHtml";
import { monaco } from "./monaco";
import { changeSize, changeStops, columnsChanged, CSV_DRAWN, diffCsvTables, filterDiffRows, firstChangeIn, levelHeights, partWith, reviewFlow, rowsDrawn, shouldCloseComparisonOnEscape, type DrawnPart } from "./reviewFlow";
import { focusRenameBoxWhenDrawn } from "./renameBox";

/** `ok: null` is a check that could not be made, or a fact to keep in mind: it is never shown as a pass. */
export type Check = { label: string; ok: boolean | null; detail?: string };
export type Review = {
	/** What is being reviewed, in a few words: "Tidy 2/6 Guards", "Snapshot 12:04". */
	title: string;
	/** The file under review, absolute or relative to the workspace. Shown beside the title. */
	path?: string;
	original: string;
	proposed: string;
	language: string;
	checks?: Check[];
	/** Shown above the diff: the agent's note for this step. */
	note?: string;
	/** The accept button's words when "Accept" would not say enough: "Restore this snapshot". */
	acceptLabel?: string;
	/** The reject/cancel button's words when "Reject" would not say enough: "Close". */
	rejectLabel?: string;
	/** What accepting will do, as a sentence for the header: "Accepting puts the right side into the editor. The file is not saved." */
	effect?: string;
	/** Why this cannot be accepted as it stands: a check it must pass has failed. */
	blocked?: string;
	/** Custom column titles for actionable reviews (e.g. left: "Snapshot 14:02", right: "Current"). */
	sides?: { left: string; right: string };
	/** Which side Accept passes to `onAccept` (defaults to "proposed"). When "original", right side is read-only. */
	acceptSide?: "proposed" | "original";
	/** Force both sides read-only even on actionable reviews. */
	readOnly?: boolean;
	/**
	 * Two texts to look at side by side, with nothing to accept: a file against what git has of it. The names of the
	 * two sides. Neither side can be edited, and the one button closes.
	 */
	compare?: { left: string; right: string };
	/** Gives the comparison again, as what it compares is by now; null where that cannot be told, and it stays as it is. */
	follow?: () => Promise<Compared | null>;
	/** A part of the change can be staged, or taken out again: the chosen lines, of the two texts that are shown. True when it was done. */
	parts?: { unstage: boolean; take: (changes: PartChange[], shown: { original: string; proposed: string }) => Promise<boolean> };
	/** The file at `path` is there to be edited: the comparison has a button that goes to it, at the line looked at. */
	opensFile?: boolean;
	/** True when replacing this review loses nothing (read-only comparisons) and needs no prompt. */
	replaceable?: boolean;
	/** What `note` is, for the line that opens it. */
	noteTitle?: string;
	/** What the language server found in the proposed code: listed, with a way to each line. */
	problems?: Problem[];
	/** May fail: the review then stays open and shows the error. */
	onAccept: (text: string) => void | Promise<void>;
	onReject?: (chosen?: boolean) => void | Promise<void>;
	/** What leaving does, where Esc is not the same as the reject button. */
	leaveSays?: string;
	/** Optional repair handoff shown when a check fails (`ok === false`) or Accept is blocked (ADR 0058). Drafts only — never auto-sends. */
	onFixWithAgent?: (proposedText: string, live?: { checks?: Check[]; note: string | undefined }) => void;
	/** Puts the errors in the proposed code right, in this review: gives the new text, or null when there is none. `wanted` is false once the review is gone. */
	mend?: (proposedText: string, wanted: () => boolean) => Promise<string | null>;
	/** Suppresses zero-token starlims-lsp Quick Fix (e.g. Tidy Step 5 comment-only reviews where code token edits must not occur). */
	disableQuickFix?: boolean;
	/** Optional callback invoked after Quick Fix edits the proposal so caller-specific checks (e.g. No SSL errors, Tidy delta, Plan build) stay accurate. */
	onRefreshChecks?: (proposedText: string) => Promise<{ checks: Check[]; note?: string; hasNote?: boolean; problems?: Problem[] } | null>;
};

/** What a comparison shows that follows what it compares. `same`: that nothing differs, and as what the file then is. */
export type Compared = Pick<Review, "title" | "original" | "proposed" | "compare" | "opensFile"> & { same?: string };

/** A finding of the language server in the proposed code, with every line it was found on. */
export type Problem = { lines: number[]; error: boolean; message: string };
export const problemsOf = (found: readonly { code?: string; severity: number; message: string; line: number }[]): Problem[] => {
	const rows = new Map<string, Problem>();
	for (const d of found.filter((d) => d.severity <= 2).toSorted((a, b) => a.severity - b.severity || a.line - b.line)) {
		const row = rows.get(`${d.severity} ${d.message}`);
		if (row) row.lines.push(d.line);
		else rows.set(`${d.severity} ${d.message}`, { lines: [d.line], error: d.severity === 1, message: d.message });
	}
	return [...rows.values()];
};
/** "4 errors and 1 warning" */
const counted = (problems: readonly Problem[]) => {
	const of = (error: boolean) => problems.reduce((n, p) => n + (p.error === error ? p.lines.length : 0), 0);
	const say = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);
	return [...say(of(true), "error"), ...say(of(false), "warning")].join(" and ");
};
/** What the language server found, in a few words: "2 errors and 1 warning". */
export const foundSaid = (found: Parameters<typeof problemsOf>[0]) => counted(problemsOf(found)) || "nothing found";

export type ComparisonInput = {
	title: string;
	path?: string;
	before: string;
	after: string;
	beforeLabel: string;
	afterLabel: string;
	language?: string;
	effect?: string;
};

const [review, setReview] = createSignal<Review | null>(null);
/** Synchronous mirror of `review()` so Solid 2 deferred writes never cause stale read-after-write in `reviewFlow` or `closeComparison`. */
let currentReview: Review | null = null;
/** True when the Review header should offer the non-sending "Fix with Agent" draft button (ADR 0058, DEF-3). */
export function canShowFixWithAgent(
	r: Pick<Review, "compare" | "onFixWithAgent" | "mend" | "checks" | "blocked">,
	isReadOnly: boolean,
	checksOverride?: Check[],
): boolean {
	const activeChecks = checksOverride ?? r.checks;
	return Boolean(!r.compare && !isReadOnly && (r.onFixWithAgent || r.mend) && (activeChecks?.some((c) => c.ok === false) || r.blocked));
}
/** True when the Review header should offer the zero-token starlims-lsp "Quick Fix (N)" button (Phase B, ADR 0059). */
export function canShowQuickFix(
	r: Pick<Review, "compare" | "language" | "disableQuickFix" | "blocked">,
	isReadOnly: boolean,
	fixCount: number,
): boolean {
	return Boolean(!r.compare && !r.disableQuickFix && !r.blocked && !isReadOnly && r.language === "ssl" && fixCount > 0);
}

/**
 * Rebuilds standard SSL proposal checks (`No SSL errors` / `SSL language server check` / `No errors`)
 * from a fresh `session.analyze()` result using the exact caller severity rules (`ok: errs.length === 0`).
 * When `updateNote` is true (Agent proposals), updates the diagnostic bullet note (clearing to `undefined` when clean).
 */
export function refreshSslProposalChecks(
	baseChecks: readonly Check[],
	analysis: { diagnostics: readonly { code?: string; severity: number; message: string; line: number }[]; timedOut: boolean } | null,
	updateNote: boolean,
): { checks: Check[]; note?: string; hasNote?: boolean; problems?: Problem[] } {
	if (!analysis || analysis.timedOut) {
		return {
			checks: baseChecks.map((c) =>
				c.label === "No SSL errors" || c.label === "SSL language server check"
					? { label: "SSL language server check", ok: null, detail: "Language server did not answer; verify manually." }
					: c.label === "No errors"
						? { label: "No errors", ok: null, detail: "Language server did not answer; verify manually." }
						: c,
			),
			...(updateNote ? { note: undefined, hasNote: false } : {}),
		};
	}
	const errs = analysis.diagnostics.filter((d) => d.severity === 1);
	const warns = analysis.diagnostics.filter((d) => d.severity === 2);
	const checks = baseChecks.map((c) => {
		if (c.label === "No SSL errors" || c.label === "SSL language server check") {
			return {
				label: "No SSL errors",
				ok: errs.length === 0,
				detail: errs.length
					? `${errs.length} error${errs.length === 1 ? "" : "s"} — Line ${errs[0]!.line}: ${errs[0]!.message}`
					: warns.length
						? `${warns.length} warning${warns.length === 1 ? "" : "s"}`
						: "0 errors, 0 warnings",
			};
		}
		if (c.label === "No errors") {
			return {
				label: "No errors",
				ok: errs.length === 0,
				detail: foundSaid(analysis.diagnostics),
			};
		}
		return c;
	});
	if (!updateNote) return { checks, hasNote: false };
	const topFindings = [...errs, ...warns].slice(0, 12);
	return {
		checks,
		hasNote: true,
		problems: problemsOf(analysis.diagnostics),
		note: topFindings.length ? topFindings.map((d) => `- ${formatDiagnosticWithHint(d)}`).join("\n") : undefined,
	};
}
/** The comparison in front as it is by now, where that is another than it was opened with. */
const [compared, setCompared] = createSignal<{ of: Review; now: Compared } | null>(null);
let following = 0;
/** The last time it was asked for: only its answer counts. */
let bringing: Promise<void> | undefined;
/** Brings the comparison in front up to date: a commit, a file staged or a save has changed what it compares. */
export const followComparison = (): Promise<void> =>
	(bringing = (async () => {
		const r = currentReview;
		if (!r?.follow) return;
		const mine = ++following;
		const now = await r.follow().catch(() => null);
		if (now && mine === following && currentReview === r) setCompared({ of: r, now });
	})());
/** Until it shows what git has by now, also where somebody else asks for that meanwhile. */
async function broughtUpToDate(): Promise<void> {
	void followComparison();
	for (let last: Promise<void> | undefined; last !== bringing; ) await (last = bringing);
	flush();
}
/** What the review in front shows by now; null when there is none. */
export const reviewNow = (): Compared | null => {
	const r = review();
	const latest = compared();
	return r && latest?.of === r ? latest.now : r;
};
/** Stages or takes out what is chosen in the comparison in front; set while one is drawn that can. */
let takingPart: { unstage: boolean; take: () => void } | null = null;
/** The step on a part of a file that the comparison in front has, or null. */
export const partStep = (): { unstage: boolean; take: () => void } | null => takingPart;

/** Goes to the next change of the comparison in front, or the one before; set while one is drawn. */
let steppingChange: ((back?: boolean) => void) | null = null;
export const changeStep = (): ((back?: boolean) => void) | null => steppingChange;

export const currentReviewSync = (): Review | null => currentReview;
export { review };

const flow = reviewFlow<Review>({
	current: () => currentReview,
	show: (r) => {
		currentReview = r;
		setReview(r);
		if (r && snapshot(state).centerView !== "editors") {
			setState((s) => {
				s.centerView = "editors";
			});
		}
	},
	// Looked up when asked, not when this module loads: state.ts and this file import each other.
	choose: (title, buttons) => choose(title, buttons),
	fail: (text) => notify(text, "error"),
	replaceable: (r) => Boolean(r.replaceable || r.compare),
});

/** Resolves a review target path to its canonical workspace/tab path while preserving `untitled:*` identifiers verbatim. */
export function resolveReviewTargetPath(
	raw: string | undefined,
	wsRoot: string | undefined,
	insideWs: (p: string) => boolean,
	canon: (p: string) => string,
): string | undefined {
	if (!raw) return undefined;
	if (raw.startsWith("untitled:")) return raw;
	if (wsRoot && !insideWs(raw) && !/^[\\/]/.test(raw) && !/^[A-Za-z]:[\\/]/.test(raw)) {
		return canon(joinPath(wsRoot, ...raw.split(/[\\/]/)));
	}
	return canon(raw);
}

/**
 * The file whose change is in front while another one is open behind it: what stands beside the editor (an outline, a
 * document's properties with their buttons) would be that other file's, and be taken for this one's. Null otherwise.
 */
export function otherFileInFront(): string | null {
	const r = state.centerView === "editors" ? review() : null;
	const path = resolveReviewTargetPath(r?.path, state.workspace?.root, isInsideWorkspace, canonical);
	return path && path !== activePath() ? path : null;
}
/** The file that is in front: the one a difference is of, or else the open one. */
export const fileInFront = (): string | null => otherFileInFront() ?? activePath();

/**
 * Opens a review. When another one is open the user is asked first: replacing
 * rejects the open one (its `onReject` runs). Resolves false when the user kept
 * the open one, so this one was not shown.
 */
export const openReview = async (r: Review): Promise<boolean> => {
	const startEpoch = workspaceResetEpoch();
	const opened = await flow.open(r);
	if (!opened) return false;
	if (workspaceResetEpoch() !== startEpoch) {
		if (currentReview === r) flow.close();
		return false;
	}
	// What is accepted here is written into the file's document: a tab it has for a look is kept only once the
	// review is actually shown (never if replacement was cancelled), so the next click cannot drop it under the review.
	if (!r.compare && r.path) {
		const target = resolveReviewTargetPath(r.path, snapshot(state).workspace?.root, isInsideWorkspace, canonical);
		if (target) keepTab(target);
	}
	return true;
};
/** What the review in front does when it is left; set while it is drawn, since only it knows of its edits. */
let leaving: (() => Promise<unknown>) | null = null;
/** Leaves the review in front as its own button and Esc do, asking first when it was edited. False: there is none. */
export function leaveReview(): boolean {
	const r = currentReview;
	if (!r) return false;
	void (leaving ? leaving() : flow.reject(r, false));
	return true;
}
/** Force-closes any open review without prompting, notifying its owner via `onReject`. */
export const closeReview = () => flow.close();
/** Closes any open review whose target file path is no longer inside `ws` (e.g. after Secondary folder removal; C3-5). */
export function closeReviewOutsideWorkspace(ws: Workspace, prevRoot?: string | null): void {
	const cur = currentReview;
	if (!cur?.path || cur.path.startsWith("untitled:")) return;
	const target = resolveReviewTargetPath(cur.path, prevRoot ?? ws.root, (p) => isInsideWorkspace(p, ws), canonical);
	if (target && !isInsideWorkspace(target, ws)) {
		flow.close();
	}
}
/** A comparison gives way to a file that is opened: it holds nothing to lose, and would otherwise stand in front of the file. */
export const closeComparison = () => void (currentReview?.compare && flow.close());
/** Closes a read-only comparison or replaceable preview (e.g. Local History restore diff) when switching/closing tabs (`C3-D8`). */
export const closeReplaceableReview = () => void ((currentReview?.compare || currentReview?.replaceable) && flow.close());

/** Opens a read-only side-by-side comparison (`before` on the left vs `after` on the right) in ReviewView. */
export function openComparison(input: ComparisonInput): Promise<boolean> {
	return openReview({
		title: input.title,
		path: input.path,
		original: input.before,
		proposed: input.after,
		language: input.language ?? (input.path ? languageFor(input.path) : "plaintext"),
		compare: { left: input.beforeLabel, right: input.afterLabel },
		replaceable: true,
		effect: input.effect ?? `${input.beforeLabel} compared with ${input.afterLabel}. Nothing here changes either.`,
		onAccept: () => {},
	});
}
export const compareTexts = openComparison;

const FORBID_TAGS = [
	"script",
	"style",
	"iframe",
	"object",
	"embed",
	"form",
	"input",
	"button",
	"textarea",
	"select",
	"img",
	"picture",
	"source",
	"video",
	"audio",
	"svg",
	"math",
	"canvas",
	"dialog",
	"area",
	"track",
];
const FORBID_ATTR = [
	"style",
	"background",
	"poster",
	"src",
	"srcset",
	"ping",
	"action",
	"formaction",
	"popover",
	"popovertarget",
	"command",
	"commandfor",
];
const REVIEW_PURIFY_CONFIG = { FORBID_TAGS, FORBID_ATTR, ALLOW_DATA_ATTR: false };

function escapeHtmlText(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderMarkdownBlockHtml(source: string, preRendered?: boolean): string {
	const rawHtml = preRendered ? source : (drawnMarkdown.parse(source, { async: false, gfm: true }) as string);
	const clean = DOMPurify.sanitize(rawHtml, REVIEW_PURIFY_CONFIG);
	return preRendered ? clean : finishMarkdown(clean, { anchors: false });
}

type RenderedMdDiffRow = {
	kind: MarkdownDiffRow["kind"];
	blockKind: MarkdownDiffRow["blockKind"];
	leftHtml: string;
	rightHtml: string;
};

type RenderedMdDiff = {
	fmBeforeHtml: string;
	fmAfterHtml: string;
	fmChanged: boolean;
	rows: RenderedMdDiffRow[];
	stats: { same: number; added: number; removed: number; modified: number };
};

/** Computes aligned, sanitized left/right Rendered Markdown diff blocks + frontmatter diff. */
function buildRenderedMarkdownDiff(beforeText: string, afterText: string): RenderedMdDiff {
	const beforeFmParsed = frontMatter(beforeText);
	const afterFmParsed = frontMatter(afterText);
	const fmBeforeRaw = beforeFmParsed.lines > 0 ? beforeText.split(/\r?\n/).slice(0, beforeFmParsed.lines).join("\n").trim() : "";
	const fmAfterRaw = afterFmParsed.lines > 0 ? afterText.split(/\r?\n/).slice(0, afterFmParsed.lines).join("\n").trim() : "";
	const fmChanged = fmBeforeRaw !== fmAfterRaw;

	let fmBeforeHtml = "";
	let fmAfterHtml = "";
	if (fmBeforeRaw || fmAfterRaw) {
		if (!fmChanged) {
			fmBeforeHtml = escapeHtmlText(fmBeforeRaw);
			fmAfterHtml = escapeHtmlText(fmAfterRaw);
		} else if (fmBeforeRaw && fmAfterRaw) {
			const fmDiff = diffPlainTextHtml(fmBeforeRaw, fmAfterRaw);
			fmBeforeHtml = DOMPurify.sanitize(fmDiff.before, REVIEW_PURIFY_CONFIG);
			fmAfterHtml = DOMPurify.sanitize(fmDiff.after, REVIEW_PURIFY_CONFIG);
		} else if (fmBeforeRaw) {
			fmBeforeHtml = `<del class="md-diff-del">${escapeHtmlText(fmBeforeRaw)}</del>`;
		} else {
			fmAfterHtml = `<ins class="md-diff-ins">${escapeHtmlText(fmAfterRaw)}</ins>`;
		}
	}

	const diff = diffMarkdownBlocks(beforeFmParsed.body, afterFmParsed.body);
	const rows: RenderedMdDiffRow[] = diff.rows.map((row) => {
		if (row.kind === "same") {
			const html = renderMarkdownBlockHtml(row.after ?? row.before ?? "");
			return { kind: row.kind, blockKind: row.blockKind, leftHtml: html, rightHtml: html };
		}
		if (row.kind === "added") {
			return { kind: row.kind, blockKind: row.blockKind, leftHtml: "", rightHtml: renderMarkdownBlockHtml(row.after ?? "") };
		}
		if (row.kind === "removed") {
			return { kind: row.kind, blockKind: row.blockKind, leftHtml: renderMarkdownBlockHtml(row.before ?? ""), rightHtml: "" };
		}
		return {
			kind: row.kind,
			blockKind: row.blockKind,
			leftHtml: renderMarkdownBlockHtml(row.beforeHighlighted ?? row.before ?? "", row.preRendered),
			rightHtml: renderMarkdownBlockHtml(row.afterHighlighted ?? row.after ?? "", row.preRendered),
		};
	});

	return { fmBeforeHtml, fmAfterHtml, fmChanged, rows, stats: diff.stats };
}

/** What a comparison of rows or paragraphs found: only what there is, no list of noughts. */
function DiffCounts(props: { stats: { added: number; removed: number; modified: number; same: number } }) {
	return (
		<>
			<Show when={props.stats.added}>
				<span class="csv-stat added">+{props.stats.added} added</span>
			</Show>
			<Show when={props.stats.removed}>
				<span class="csv-stat removed">−{props.stats.removed} removed</span>
			</Show>
			<Show when={props.stats.modified}>
				<span class="csv-stat modified">~{props.stats.modified} modified</span>
			</Show>
			<Show when={props.stats.same}>
				<span class="meta">{props.stats.same} unchanged</span>
			</Show>
		</>
	);
}

export function ReviewView() {
	let root!: HTMLDivElement;
	let host!: HTMLDivElement;
	let editor: monaco.editor.IStandaloneDiffEditor | undefined;
	let proposedModel: monaco.editor.ITextModel | undefined;
	let untouched = 0;
	const r = untrack(review)!;
	const now = createMemo((): Compared => {
		const latest = compared();
		return latest?.of === r ? latest.now : r;
	});
	const isMdReview = /\.(md|markdown)$/i.test(r.path ?? "") || r.language === "markdown";
	const isCsvReview = /\.(csv|tsv|tab)$/i.test(r.path ?? "") || r.language === "csv";
	const reviewFormat: ReviewFormat = isMdReview ? "markdown" : isCsvReview ? "csv" : "code";
	const layoutKey = reviewLayoutKey(reviewFormat);
	const [busy, setBusy] = createSignal(false);
	const [rejecting, setRejecting] = createSignal(false);
	const [error, setError] = createSignal("");
	/** The lines the proposal adds and takes away, once the diff has been worked out. */
	const [size, setSize] = createSignal("");
	/** Live proposed text synced from Monaco so Rendered / Table views reflect in-review edits. */
	const [liveProposed, setLiveProposed] = createSignal(r.proposed);
	const [liveChecks, setLiveChecks] = createSignal<Check[] | undefined>(r.checks);
	const [liveNote, setLiveNote] = createSignal<string | undefined>(r.note);
	const [liveProblems, setLiveProblems] = createSignal<Problem[]>(r.problems ?? []);
	const takeIn = (refreshed: { checks: Check[]; note?: string; hasNote?: boolean; problems?: Problem[] }) => {
		setLiveChecks(refreshed.checks);
		if (refreshed.hasNote) setLiveNote(refreshed.note);
		if (refreshed.problems) setLiveProblems(refreshed.problems);
	};
	/** The checks as rows. What the list of problems says already is not said twice. */
	const shownChecks = () => (liveChecks() ?? []).filter((c) => !(liveProblems().length && c.label === "No SSL errors"));
	const goTo = (line: number) => {
		const side = editor?.getModifiedEditor();
		if (!side) return;
		if (!isCodeDiff()) chooseLayout("inline");
		side.revealLineInCenter(line);
		side.setPosition({ lineNumber: line, column: 1 });
		side.focus();
	};
	const [quickFixState, setQuickFixState] = createSignal<{ text: string; fixedCount: number; source: string } | null>(null);
	const [quickFixing, setQuickFixing] = createSignal(false);
	const [mending, setMending] = createSignal(false);
	/** Explicit per-format diff layout (ADR 0027): Markdown defaults to Rendered, CSV to Table, code to Split. */
	const [diffLayout, setDiffLayout] = createSignal<ReviewLayout>(// A new file, or one that is gone, has nothing to stand beside: half the width was left empty.
		reviewFormat === "code" && (!r.original || (r.compare && !r.proposed)) ? "inline" : initialReviewLayout(reviewFormat, recall(layoutKey)));
	const [mdOnlyChanged, setMdOnlyChanged] = createSignal(false);
	const [csvOnlyChanged, setCsvOnlyChanged] = createSignal(false);
	const chooseLayout = (next: ReviewLayout) => {
		setDiffLayout(next);
		remember(layoutKey, next);
	};
	const isCodeDiff = () => diffLayout() === "split" || diffLayout() === "inline";
	const renderedDiff = createMemo(() => (isMdReview && diffLayout() === "rendered" ? buildRenderedMarkdownDiff(now().original, liveProposed()) : null));
	const [csvPart, setCsvPart] = createSignal<DrawnPart>({ from: 0, many: CSV_DRAWN });
	const csvDiff = createMemo(() => (isCsvReview && diffLayout() === "table" ? diffCsvTables(now().original, liveProposed(), r.path) : null));
	const targetFullPath = createMemo(() =>
		resolveReviewTargetPath(r.path, state.workspace?.root, isInsideWorkspace, canonical),
	);
	const targetIsReadOnly = createMemo(() => Boolean(!r.compare && targetFullPath() && isPathReadOnly(targetFullPath())));
	const isReadOnly = createMemo(() => Boolean(r.compare || r.readOnly || r.acceptSide === "original" || targetIsReadOnly()));
	const blockedReason = createMemo(
		() => r.blocked ?? (targetIsReadOnly() ? "This file is in a read-only workspace folder. Unlock the folder to apply changes." : undefined),
	);
	const canFixWithAgent = createMemo(() => canShowFixWithAgent(r, isReadOnly(), liveChecks()));
	const canQuickFix = createMemo(() => canShowQuickFix(r, isReadOnly(), quickFixState()?.fixedCount ?? 0));
	const leftLabel = () => now().compare?.left ?? r.sides?.left ?? "Now";
	const rightLabel = () => now().compare?.right ?? r.sides?.right ?? "Proposed";
	const label = r.acceptLabel ?? "Accept";
	const rejectLabel = r.rejectLabel ?? "Reject";
	const file = () => (r.path ? (r.path.startsWith("untitled:") ? r.path : isInsideWorkspace(r.path) ? relativeInWorkspace(r.path) : relativeTo(state.workspace?.root, r.path)) : "");
	const tabTitle = r.path ? (r.compare ? `${baseName(r.path)} (diff)` : `Review: ${baseName(r.path)}`) : r.title;
	const effect = r.effect ?? `"${label}" applies the ${r.acceptSide === "original" ? "left" : "right"} side.`;

	// Bidirectional block-aligned vertical scroll sync between Rendered Markdown diff panes.
	let leftPaneEl: HTMLDivElement | undefined;
	let rightPaneEl: HTMLDivElement | undefined;
	/** Gives what stands across from each other the same height, so that both sides are level wherever they are scrolled to. */
	const levelSides = () => {
		if (!leftPaneEl?.isConnected || !rightPaneEl?.isConnected) return;
		const sides = [leftPaneEl, rightPaneEl].map((pane) => [...pane.querySelectorAll<HTMLElement>("[data-block-idx]")]) as [HTMLElement[], HTMLElement[]];
		for (const block of sides.flat()) block.style.minHeight = "";
		// In a narrow window one side stands under the other: there is nothing to be level with.
		if (sides[0].length !== sides[1].length || leftPaneEl.offsetTop !== rightPaneEl.offsetTop) return;
		const [left, right] = sides.map((blocks) => blocks.map((block) => ({ height: block.getBoundingClientRect().height, under: Number.parseFloat(getComputedStyle(block).marginBottom) || 0 }))) as [{ height: number; under: number }[], { height: number; under: number }[]];
		levelHeights(left, right).forEach((need, at) => {
			if (need.left) sides[0][at]!.style.minHeight = `${need.left}px`;
			if (need.right) sides[1][at]!.style.minHeight = `${need.right}px`;
		});
	};
	let levelled: ResizeObserver | undefined;
	let levelledAt = 0;
	/** Again when the sides get another width, and with it other line breaks. */
	const keepLevel = (pane: HTMLElement) => {
		levelled ??= typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
			const width = leftPaneEl?.clientWidth ?? 0;
			if (width === levelledAt) return;
			levelledAt = width;
			levelSides();
		});
		levelled?.observe(pane);
		// A picture has its height only once it is there; "load" does not bubble.
		pane.addEventListener("load", levelSides, true);
	};
	onCleanup(() => levelled?.disconnect());
	let syncingFrom: "left" | "right" | null = null;
	let syncFrame = 0;
	const syncRenderedScroll = (from: "left" | "right") => {
		const src = from === "left" ? leftPaneEl : rightPaneEl;
		const dst = from === "left" ? rightPaneEl : leftPaneEl;
		if (!src || !dst) return;
		if (syncingFrom && syncingFrom !== from) return;
		syncingFrom = from;
		if (syncFrame) cancelAnimationFrame(syncFrame);

		const maxSrc = Math.max(0, src.scrollHeight - src.clientHeight);
		const maxDst = Math.max(0, dst.scrollHeight - dst.clientHeight);
		if (maxSrc <= 0 || maxDst <= 0) {
			dst.scrollTop = 0;
		} else if (src.scrollTop <= 1) {
			dst.scrollTop = 0;
		} else if (src.scrollTop >= maxSrc - 2) {
			dst.scrollTop = maxDst;
		} else {
			const srcBlocks = [...src.querySelectorAll<HTMLElement>("[data-block-idx]")];
			const dstBlocks = [...dst.querySelectorAll<HTMLElement>("[data-block-idx]")];
			let synced = false;
			if (srcBlocks.length && srcBlocks.length === dstBlocks.length) {
				const top = src.scrollTop;
				let anchorIdx = srcBlocks.length - 1;
				for (let i = 0; i < srcBlocks.length; i++) {
					const el = srcBlocks[i]!;
					if (el.offsetTop + el.offsetHeight > top) {
						anchorIdx = i;
						break;
					}
				}
				const sEl = srcBlocks[anchorIdx]!;
				const dEl = dstBlocks[anchorIdx]!;
				const frac = Math.max(0, Math.min(1, (top - sEl.offsetTop) / Math.max(1, sEl.offsetHeight)));
				dst.scrollTop = Math.min(maxDst, Math.max(0, dEl.offsetTop + frac * dEl.offsetHeight));
				synced = true;
			}
			if (!synced) {
				dst.scrollTop = (src.scrollTop / maxSrc) * maxDst;
			}
		}

		syncFrame = requestAnimationFrame(() => {
			syncFrame = 0;
			syncingFrom = null;
		});
	};

	const changesNow = (): PartChange[] => (editor?.getLineChanges() ?? []).map(partChange);
	/** Whether the changes shown are those of the texts shown, and not still those of the texts before (`fitTexts`). */
	const workedOut = () => {
		const shown = untrack(now);
		return fitTexts(changesNow(), shown.original, shown.proposed);
	};
	/** Called each time the changes have been worked out. */
	let onWorkedOut: (() => void) | undefined;
	/** The changes of the new texts come a moment after these. Until then nothing can be chosen from them. */
	const untilWorkedOut = () =>
		new Promise<void>((done) => {
			const end = () => ((onWorkedOut = undefined), clearTimeout(late), done());
			const late = setTimeout(end, 3000);
			onWorkedOut = () => void (workedOut() && end());
			onWorkedOut();
		});
	/** Whether the cursor is in a change, or lines of one are chosen. */
	const [partHere, setPartHere] = createSignal(false);
	const [taking, setTaking] = createSignal(false);
	/** Set by a part that was staged: the next working out of the changes goes on to the one after it. */
	let stepped = false;
	/** What of the changes is chosen, in the side the keyboard is in: the lines selected or, with none, the whole change the cursor is in. */
	const partsChosen = (): PartChange[] => {
		const before = Boolean(editor?.getOriginalEditor().hasTextFocus());
		const side = before ? editor?.getOriginalEditor() : editor?.getModifiedEditor();
		const at = side?.getSelection();
		if (!at) return [];
		const which = before ? ("before" as const) : ("after" as const);
		if (at.isEmpty()) return [changeAt(changesNow(), at.startLineNumber, which)].filter((each) => each !== undefined);
		// Up to the start of a line is without that line.
		return chosenOf(changesNow(), { first: at.startLineNumber, last: at.endColumn === 1 ? at.endLineNumber - 1 : at.endLineNumber, side: which });
	};
	const choosePart = () => void setPartHere(Boolean(r.parts) && partsChosen().length > 0);
	const takePart = async (changes: PartChange[]) => {
		if (!r.parts || taking()) return;
		if (!isCodeDiff()) {
			chooseLayout("split");
			return notify(`Choose the lines to ${r.parts.unstage ? "unstage" : "stage"} here, then ask again.`);
		}
		if (!changes.length) return notify("The cursor is in no change. Put it in one, or select the lines.");
		if (!workedOut()) return notify("The changes are still being worked out. Ask again in a moment.");
		setTaking(true);
		stepped = true;
		try {
			const shown = untrack(now);
			if (!(await r.parts.take(changes, { original: shown.original, proposed: shown.proposed }))) stepped = false;
			// The texts follow git, and the changes follow the texts: the button is back when both have. Until the texts had, the
			// part that was just staged still stood there as one to stage, and a second press did nothing.
			else {
				await broughtUpToDate();
				if (mountedAlive) await untilWorkedOut();
			}
		} finally {
			if (mountedAlive) setTaking(false);
		}
	};
	/** By the button: the text has the keyboard then, where the change that is next is gone to. A second press takes no other one. */
	const pressPart = () => {
		void takePart(partsChosen());
		if (isCodeDiff()) editor?.getModifiedEditor().focus();
	};
	const step = r.parts && { unstage: r.parts.unstage, take: () => void takePart(partsChosen()) };
	if (step) takingPart = step;
	onCleanup(() => {
		if (takingPart === step) takingPart = null;
	});

	const [empty, setEmpty] = createSignal({ before: false, after: false });
	const stepKeys = (id: string) => {
		const keys = shellKeysLabel(id, state.settings.keys);
		return keys ? ` (${keys})` : "";
	};
	/** Puts the cursor at a change, and the change in sight. */
	const goToChange = (next: monaco.editor.ILineChange) => {
		const side = editor?.getModifiedEditor();
		// In a line longer than the window the change itself may be far to the right: its first letters are brought into view.
		const letter = next.charChanges?.find((change) => change.modifiedStartLineNumber > 0);
		const position = letter ? { lineNumber: letter.modifiedStartLineNumber, column: letter.modifiedStartColumn } : { lineNumber: Math.max(1, next.modifiedStartLineNumber), column: 1 };
		side?.setPosition(position);
		side?.revealPositionInCenterIfOutsideViewport(position);
	};
	/** What is compared where the changes are shown rendered or as a table: the blocks or rows, and whether what stands above them changed too. */
	const comparedRows = () => {
		const [table, doc] = [csvDiff(), renderedDiff()];
		if (table) return { rows: table.rows, above: columnsChanged(table), only: csvOnlyChanged() };
		return { rows: doc?.rows ?? [], above: Boolean(doc?.fmChanged), only: mdOnlyChanged() };
	};
	/** The row or block where a change begins. Of a long table the part around it is drawn, and not all that is above. */
	const drawnAt = (stop: number): HTMLElement | null => {
		const { rows, only } = comparedRows();
		const shown = filterDiffRows(rows, only);
		const at = stop < 0 ? stop : shown.indexOf(rows[stop]!);
		if (diffLayout() !== "table") return root?.querySelector(`.review-rendered-pane:last-child > [data-block-idx="${at < 0 ? "fm" : at}"]`) ?? null;
		setCsvPart(partWith(at, csvPart(), shown.length));
		flush();
		return root?.querySelector(at < 0 ? ".review-csv-table thead > tr" : `.review-csv-table tbody > tr:nth-child(${at - rowsDrawn(csvPart(), shown.length).first + 1})`) ?? null;
	};
	/** Which of the changes one is at. Both of these layouts open at the first. */
	let changeNumber = 0;
	let blockAt: HTMLElement | null = null;
	/** The steps that were asked for before the changes were worked out, a moment after the texts are there. */
	const askedEarly: boolean[] = [];
	const stepToChange = (back = false) => {
		if (isCodeDiff()) {
			if (!editor?.getLineChanges()) return void askedEarly.push(back);
			const changes = (editor?.getLineChanges() ?? []).map((change) => ({ change, start: Math.max(1, change.charChanges?.find((each) => each.modifiedStartLineNumber > 0)?.modifiedStartLineNumber ?? change.modifiedStartLineNumber) }));
			const to = conflictFrom(changes, editor?.getModifiedEditor().getPosition()?.lineNumber ?? 1, back);
			if (to) return goToChange(to.change);
			return notify("Nothing differs here.");
		}
		const { above, rows } = comparedRows();
		const stops = changeStops(above, rows);
		if (!stops.length) return notify("Nothing differs here.");
		changeNumber = (Math.min(changeNumber, stops.length - 1) + (back ? -1 : 1) + stops.length) % stops.length;
		blockAt?.classList.remove("change-here");
		blockAt = drawnAt(stops[changeNumber]!);
		blockAt?.classList.add("change-here");
		blockAt?.scrollIntoView({ block: "center" });
		if (diffLayout() === "rendered") syncRenderedScroll("right");
	};
	steppingChange = stepToChange;
	onCleanup(() => {
		if (steppingChange === stepToChange) steppingChange = null;
	});

	onSettled(() => {
		const begun = untrack(now);
		const original = monaco.editor.createModel(begun.original, r.language);
		const proposed = (proposedModel = monaco.editor.createModel(begun.proposed, r.language));
		if (r.original.includes("\n")) proposed.setEOL(original.getEndOfLineSequence());
		// Keep liveProposed synced to proposedModel's normalized EOL (e.g. CRLF from Windows/Designer originals)
		// BEFORE the Quick Fix probe runs so applyQuickFix's source-equality guard matches cleanly (ADR 0059).
		setLiveProposed(proposed.getValue());
		// The Code font is given here as well as in the effect below: that effect's first run comes before this
		// editor exists, so until a setting changed both sides showed Monaco's own font.
		const codeFont = resolveFontStack(state.settings.codeFont, DEFAULT_CODE_FONT);
		const diff = (editor = monaco.editor.createDiffEditor(host, {
			automaticLayout: true,
			renderSideBySide: diffLayout() !== "inline",
			useInlineViewWhenSpaceIsLimited: false,
			originalEditable: false,
			readOnly: isReadOnly(),
			fontSize: state.settings.fontSize,
			fontFamily: codeFont,
			fixedOverflowWidgets: true,
			selectionClipboard: false,
			diffWordWrap: wrapsLines(r.path, state.settings.wordWrap) ? "on" : "off",
			// What git lists is shown whole: a line set in by one more blank is a change to it too, and can be staged.
			...(r.follow ? { ignoreTrimWhitespace: false, glyphMargin: Boolean(r.parts) } : {}),
			// As in the editor (ADR 0034): the same click adds a cursor on both sides of a comparison.
			multiCursorModifier: state.settings.ctrlClickAddsCursor === false ? "alt" : "ctrlCmd",
		}));
		diff.setModel({ original, modified: proposed });
		// Ctrl+F12 goes to the definition here as it does in the editor: each side is told it is in a web view,
		// which is where the editor keeps that key (see EditorGroup.tsx).
		for (const side of [diff.getOriginalEditor(), diff.getModifiedEditor()]) side.createContextKey("isWeb", true);
		focusRenameBoxWhenDrawn(diff.getModifiedEditor());
		// How large the change is, kept up to date as the right side is edited.
		// The first comparison also brings the first change into view: in a long script the top says nothing.
		let shown = false;
		const sized = diff.onDidUpdateDiff(() => {
			const changes = diff.getLineChanges();
			// The empty line behind the last line end is no line of the file, nor is the one an empty text has.
			const lines = (model: monaco.editor.ITextModel) => model.getLineCount() - (model.getLineMaxColumn(model.getLineCount()) === 1 ? 1 : 0);
			setSize(changeSize(changes, { before: lines(original), after: lines(proposed) }));
			setEmpty({ before: !original.getValueLength(), after: !proposed.getValueLength() });
			drawParts();
			onWorkedOut?.();
			if ((shown && !stepped) || !changes) return;
			// Where a part was just staged, on to the change after it; the first one again behind the last.
			const from = shown ? (diff.getModifiedEditor().getPosition()?.lineNumber ?? 1) : 1;
			shown = true;
			stepped = false;
			const next = changes.find((change) => Math.max(change.modifiedEndLineNumber, change.modifiedStartLineNumber) >= from) ?? changes[0];
			if (next) goToChange(next);
			for (const back of askedEarly.splice(0)) stepToChange(back);
		});
		// Beside each change stands the step that stages it alone, or takes it out again, as VS Code has it.
		const marks = r.parts && diff.getModifiedEditor().createDecorationsCollection();
		const says = r.parts?.unstage ? "Unstage this change" : "Stage this change";
		const drawParts = () => {
			marks?.set(
				changesNow().map((change) => {
					const line = Math.max(1, change.to < change.toEnd ? change.to : change.to - 1);
					return { range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: `part-step codicon codicon-${r.parts!.unstage ? "remove" : "add"}`, glyphMarginHoverMessage: { value: says } } };
				}),
			);
			choosePart();
		};
		const pressed = !r.parts ? [] : [
			diff.getModifiedEditor().onMouseDown((e) => {
				if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.event.leftButton || !e.target.element?.classList.contains("part-step")) return;
				const change = changeAt(changesNow(), e.target.position?.lineNumber ?? 0);
				if (change) void takePart([change]);
			}),
			...[diff.getOriginalEditor(), diff.getModifiedEditor()].flatMap((side) => [
				side.onDidChangeCursorSelection(choosePart),
				side.onDidFocusEditorText(choosePart),
				side.addAction({ id: "ssl-studio.stagePart", label: r.parts!.unstage ? "Unstage Selected Ranges" : "Stage Selected Ranges", contextMenuGroupId: "1_git", run: () => void takePart(partsChosen()) }),
			]),
		];
		const synced = proposed.onDidChangeContent(() => {
			setLiveProposed(proposed.getValue());
			// When Ctrl+Z undoes back to the untouched proposal, restore the initial check badges and note immediately.
			if (proposed.getAlternativeVersionId() === untouched) {
				setLiveChecks(r.checks);
				setLiveNote(r.note);
			}
		});
		const stopHoverSevs = [diff.getOriginalEditor(), diff.getModifiedEditor()].map((side) => observeMarkerHoverSeverity(side));
		untouched = proposed.getAlternativeVersionId();
		// Escape needs the keyboard in here. Typing somewhere else (the agent's composer) is left alone.
		const focused = document.activeElement;
		if (!focused || focused === document.body || root?.contains(focused)) {
			if (isCodeDiff()) diff.getModifiedEditor().focus();
			else root?.focus();
		}
		// Q5 & C2-D5: When opened from Source Control or Timeline, keep sidebar focus for arrow browsing while letting
		// unhandled Escape close read-only comparisons & replaceable read-only restore reviews (respecting ADR 0034).
		const isReplaceableReadOnly = Boolean(r.replaceable && (r.readOnly || r.acceptSide === "original"));
		const canCloseOnWindowEscape = Boolean(r.compare || isReplaceableReadOnly);
		const onWindowEscape = (e: KeyboardEvent) => {
			const target = e.target instanceof Element ? e.target : document.activeElement;
			const inInteractiveTarget = Boolean(
				target?.closest(
					'input, textarea, select, [contenteditable="true"], [contenteditable=""], .monaco-editor, .cm-editor, .term-xterm, .menu-pop, .row-menu, .row-menu-host, .overlay, [role="dialog"], [role="menu"]',
				),
			);
			if (
				!shouldCloseComparisonOnEscape({
					isCompare: Boolean(r.compare),
					isReplaceableReadOnly,
					key: e.key,
					defaultPrevented: e.defaultPrevented,
					isComposing: Boolean(e.isComposing || e.keyCode === 229),
					modalOpen: modalOpen() || rowMenuOpen(),
					inInteractiveTarget,
				})
			) {
				return;
			}
			e.preventDefault();
			void reject();
		};
		if (canCloseOnWindowEscape) window.addEventListener("keydown", onWindowEscape);
		return () => {
			mountedAlive = false;
			probeSeq++;
			const activeBeforeUnmount = document.activeElement;
			const reviewIsland = root?.closest?.(".virtual-group") ?? root;
			const hadFocus = Boolean(activeBeforeUnmount && reviewIsland?.contains(activeBeforeUnmount));
			if (canCloseOnWindowEscape) window.removeEventListener("keydown", onWindowEscape);
			if (syncFrame) cancelAnimationFrame(syncFrame);
			sized.dispose();
			for (const each of pressed) each.dispose();
			synced.dispose();
			for (const stop of stopHoverSevs) stop();
			editor = undefined;
			proposedModel = undefined;
			diff.dispose();
			original.dispose();
			proposed.dispose();
			// Restore focus off document.body when ReviewView closes while focus was inside it, while leaving
			// intact sidebar/external focus untouched (e.g. closing a comparison with Escape from Source Control).
			queueMicrotask(() => {
				if (currentReview) return;
				const activeNow = document.activeElement;
				if (!activeNow || activeNow === document.body || !activeNow.isConnected || (hadFocus && reviewIsland?.contains(activeNow))) {
					focusEditor();
				}
			});
		};
	});
	// What is compared has changed: the texts are changed where they stand, so that the place looked at stays.
	createEffect(now, (latest) => {
		const sides = editor?.getModel();
		if (!sides) return;
		for (const [side, model, text] of [[editor!.getOriginalEditor(), sides.original, latest.original], [editor!.getModifiedEditor(), sides.modified, latest.proposed]] as const) {
			if (sameLines(model.getValue(), text)) continue;
			const at = side.getPosition();
			const top = side.getScrollTop();
			model.setValue(text);
			if (at) side.setPosition(model.validatePosition(at));
			side.setScrollTop(top);
		}
	});
	let hidden = false;
	// Both sides follow the Font size, Code font (including resets to default), read-only state, and explicit Side-by-Side / Inline layout choice.
	createEffect(
		() => ({
			fontSize: state.settings.fontSize,
			fontFamily: resolveFontStack(state.settings.codeFont, DEFAULT_CODE_FONT),
			sideBySide: diffLayout() !== "inline",
			codeDiff: isCodeDiff(),
			readOnly: isReadOnly(),
			wrap: wrapsLines(r.path, state.settings.wordWrap),
		}),
		({ fontSize, fontFamily, sideBySide, codeDiff, readOnly, wrap }) => {
			editor?.updateOptions({
				fontSize,
				fontFamily,
				readOnly,
				renderSideBySide: sideBySide,
				useInlineViewWhenSpaceIsLimited: false,
				diffWordWrap: wrap ? "on" : "off",
			});
			const wasHidden = hidden;
			hidden = !codeDiff;
			if (codeDiff)
				queueMicrotask(() => {
					editor?.layout();
					// Nothing could be brought into view while the rendered one or the table stood in its place.
					const at = wasHidden && editor?.getModifiedEditor().getPosition();
					if (at) editor?.getModifiedEditor().revealPositionInCenterIfOutsideViewport(at);
				});
		},
	);

	// Probe starlims-lsp `source.fixAll` on editable SSL proposals so safe mechanical issues
	// can be fixed in milliseconds with zero LLM tokens before falling back to Fix with Agent.
	let probeSeq = 0;
	let mountedAlive = true;
	let isQuickFixing = false;
	createEffect(
		() => ({
			text: liveProposed(),
			readOnly: isReadOnly(),
			running: state.lsp.state === "running",
			fixAllReady: session.supportsFixAll(),
		}),
		({ text, readOnly, running, fixAllReady }) => {
			const seq = ++probeSeq;
			// Clear any prior quick-fix snapshot synchronously so edits never leave a stale clickable button during debounce.
			setQuickFixState(null);
			if (r.compare || r.disableQuickFix || r.blocked || readOnly || r.language !== "ssl" || !running || !fixAllReady) {
				return;
			}
			const timer = setTimeout(() => {
				const scratchName = r.path ? baseName(r.path) : "proposal.ssl";
				void session
					.scratchFixAll(text, scratchName)
					.then((res) => {
						if (!mountedAlive || seq !== probeSeq || res.fixedCount <= 0 || res.text === text) {
							if (mountedAlive && seq === probeSeq) setQuickFixState(null);
							return;
						}
						setQuickFixState({ text: res.text, fixedCount: res.fixedCount, source: text });
					})
					.catch(() => {
						if (mountedAlive && seq === probeSeq) setQuickFixState(null);
					});
			}, 120);
			return () => clearTimeout(timer);
		},
	);

	const applyQuickFix = async () => {
		if (isBusy || isRejecting || isQuickFixing || busy() || rejecting() || quickFixing() || isReadOnly() || !proposedModel || proposedModel.isDisposed()) return;
		const qf = quickFixState();
		if (!qf || qf.fixedCount <= 0) return;
		const currentText = proposedModel.getValue();
		if (currentText !== qf.source) return;
		isQuickFixing = true;
		setQuickFixing(true);
		try {
			proposedModel.pushStackElement();
			proposedModel.pushEditOperations([], [{ range: proposedModel.getFullModelRange(), text: qf.text }], () => null);
			proposedModel.pushStackElement();
			setQuickFixState(null);
			// Capture the model's actual post-edit text (after Monaco EOL normalization, e.g. CRLF) before async check refresh.
			const appliedText = proposedModel.getValue();
			if (r.onRefreshChecks && state.lsp.state === "running") {
				const refreshed = await r.onRefreshChecks(appliedText).catch(() => null);
				if (!mountedAlive || !proposedModel || proposedModel.isDisposed() || proposedModel.getValue() !== appliedText || !refreshed) {
					return;
				}
				takeIn(refreshed);
			}
		} finally {
			isQuickFixing = false;
			if (mountedAlive) setQuickFixing(false);
		}
	};

	/** Asks the agent for the errors to be put right, and puts its answer into the proposal as one edit that can be undone. */
	const mendHere = async () => {
		if (!r.mend || isBusy || isRejecting || isQuickFixing || isReadOnly() || !proposedModel || proposedModel.isDisposed()) return;
		const before = proposedModel.getValue();
		const wanted = () => mountedAlive && Boolean(proposedModel) && !proposedModel!.isDisposed();
		isQuickFixing = true;
		setQuickFixing(true);
		setMending(true);
		try {
			const mended = await r.mend(before, wanted);
			if (!mended || !wanted()) return;
			if (proposedModel.getValue() !== before) return notify("You edited the proposed code while the agent was fixing it, so the fixes were not applied. Choose Fix with Agent to try again.", "error");
			proposedModel.pushStackElement();
			proposedModel.pushEditOperations([], [{ range: proposedModel.getFullModelRange(), text: mended }], () => null);
			proposedModel.pushStackElement();
			setQuickFixState(null);
			const applied = proposedModel.getValue();
			const refreshed = await r.onRefreshChecks?.(applied).catch(() => null);
			if (!refreshed || !wanted() || proposedModel.getValue() !== applied) return;
			takeIn(refreshed);
		} catch (e: any) {
			if (wanted()) notify(`The errors could not be fixed: ${e?.message ?? e}`, "error");
		} finally {
			isQuickFixing = false;
			if (mountedAlive) {
				setQuickFixing(false);
				setMending(false);
			}
		}
	};

	// Undoing every edit counts as not edited: the version id goes back with the text.
	const edited = () => !isReadOnly() && Boolean(proposedModel && !proposedModel.isDisposed() && proposedModel.getAlternativeVersionId() !== untouched);
	let isBusy = false;
	let isRejecting = false;
	const accept = async () => {
		if (isBusy || isRejecting || busy() || rejecting() || r.blocked || !proposedModel) return;
		if (isQuickFixing || quickFixing()) return;
		if (blockedReason()) return;
		isBusy = true;
		setBusy(true);
		setError("");
		try {
			const nextText = r.acceptSide === "original" ? r.original : proposedModel.getValue();
			const failed = await flow.accept(r, nextText);
			if (failed !== null) setError(failed);
		} finally {
			isBusy = false;
			setBusy(false);
		}
	};
	const reject = async (chosen = false) => {
		if (isBusy || isRejecting || busy() || rejecting()) return;
		if (isQuickFixing || quickFixing()) return;
		isRejecting = true;
		setRejecting(true);
		try {
			await flow.reject(r, edited(), chosen);
		} finally {
			isRejecting = false;
			setRejecting(false);
		}
	};
	const openIt = () => {
		const at = isCodeDiff() ? editor?.getModifiedEditor().getPosition() : null;
		void openFile(r.path!, at ? { reveal: { line: at.lineNumber, column: at.column } } : {});
	};
	leaving = reject;
	onCleanup(() => {
		if (leaving === reject) leaving = null;
	});
	// Monaco takes Escape first when it has a use for it (a find box, a selection) and stops it there.
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
		e.preventDefault();
		void reject();
	};

	return (
		<CenterTabStrip title={tabTitle} tooltip={r.path ?? r.title} icon="split-horizontal" onClose={() => void reject()}>
			<div class="diff" ref={root} tabindex={-1} onKeyDown={onKey}>
				<div class="diff-bar review-bar">
					<div class="review-head">
						<div class="review-what">
							<strong>{now().title}</strong>
							<Show when={file()}>
								<span class="review-path" title={shownPath(r.path ?? "")}>
									{file()}
								</span>
							</Show>
						</div>
						<p class="review-effect">
							{r.compare
								? (now().same ?? r.effect ??
									(diffLayout() === "rendered"
										? "Shown rendered side by side. Nothing here changes either."
										: diffLayout() === "table"
											? "Shown as a structured table diff. Nothing here changes either."
											: diffLayout() === "split"
												? "The two are shown side by side. Nothing here changes either."
												: "Shown inline. Nothing here changes either."))
								: `${effect} ${r.leaveSays ?? `${rejectLabel} (Esc) changes nothing.`}`}
						</p>
					</div>
					<div class="review-actions">
						<div class="mode-switch diff-layout-switch" role="group" aria-label="Diff layout">
							<button class={{ on: diffLayout() === "split" }} aria-pressed={diffLayout() === "split" ? "true" : "false"} title="Show left and right versions side by side" onClick={() => chooseLayout("split")}>
								Side-by-Side
							</button>
							<button class={{ on: diffLayout() === "inline" }} aria-pressed={diffLayout() === "inline" ? "true" : "false"} title="Show changes inline in one column" onClick={() => chooseLayout("inline")}>
								Inline
							</button>
							<Show when={isMdReview}>
								<button
									class={{ on: diffLayout() === "rendered" }}
									aria-pressed={diffLayout() === "rendered" ? "true" : "false"}
									title="Show rendered Markdown diff side by side with inline highlights"
									onClick={() => chooseLayout("rendered")}
								>
									Rendered
								</button>
							</Show>
							<Show when={isCsvReview}>
								<button
									class={{ on: diffLayout() === "table" }}
									aria-pressed={diffLayout() === "table" ? "true" : "false"}
									title="Show structured CSV/TSV row and cell diff"
									onClick={() => chooseLayout("table")}
								>
									Table
								</button>
							</Show>
						</div>
						<Show when={size() !== "No lines differ"}>
							<div class="change-steps" role="group" aria-label="Changes">
								<IconButton label="Previous change" title={`Previous change${stepKeys("previous-change")}`} icon="arrow-up" onClick={() => stepToChange(true)} />
								<IconButton label="Next change" title={`Next change${stepKeys("next-change")}`} icon="arrow-down" onClick={() => stepToChange()} />
							</div>
						</Show>
						<Show
							when={!r.compare}
							fallback={
								<>
									<Show when={r.parts}>
										<button type="button" disabled={isCodeDiff() && (!partHere() || taking())} title={!isCodeDiff() ? "Shows the two side by side, where the change or its lines are chosen" : r.parts?.unstage ? "Take the change the cursor is in, or the lines selected, out of the next commit" : "Put the change the cursor is in, or the lines selected, into the next commit"} onClick={pressPart}>
											{r.parts?.unstage ? "Unstage change" : "Stage change"}
										</button>
									</Show>
									<Show when={now().opensFile && r.path}>
										<button type="button" title="Open the file to edit it, at the line the cursor is on" onClick={openIt}>
											Open file
										</button>
									</Show>
									<button class="primary" title="Close this comparison (Esc)" onClick={() => void reject()}>
										Close
									</button>
								</>
							}
						>
							<Show when={canQuickFix()}>
								<button
									type="button"
									class="review-quickfix-btn"
									disabled={busy() || rejecting() || quickFixing()}
									title="Apply safe preferred starlims-lsp auto-fixes to the proposed SSL locally (0 LLM tokens, undoable)"
									onClick={() => void applyQuickFix()}
								>
									<Icon name="lightbulb" />
									<span>Quick Fix ({quickFixState()?.fixedCount})</span>
								</button>
							</Show>
							<Show when={canFixWithAgent()}>
								<button
									type="button"
									class="review-fix-btn"
									disabled={busy() || rejecting() || quickFixing()}
									title={r.mend ? "Ask the agent to fix the errors listed below in the proposed code. You can undo the change." : "Draft a fix prompt in the Agent panel with these failed checks (does not send automatically)"}
									onClick={() =>
										r.mend
											? void mendHere()
											: r.onFixWithAgent?.(
													proposedModel && !proposedModel.isDisposed() ? proposedModel.getValue() : liveProposed(),
													{ checks: liveChecks(), note: liveNote() },
												)
									}
								>
									<Icon name="wand" />
									<span>{mending() ? "Fixing…" : "Fix with Agent"}</span>
									<Show when={mending()}><Waited /></Show>
								</button>
							</Show>
							<button class="primary" disabled={Boolean(blockedReason()) || busy() || rejecting() || quickFixing()} title={blockedReason() ?? (busy() ? "Accepting…" : effect)} onClick={() => void accept()}>
								{label}
							</button>
							<button disabled={busy() || rejecting() || quickFixing()} title={busy() ? "Wait for the accept to finish." : (r.leaveSays ?? `${rejectLabel}: close this review and change nothing (Esc)`)} onClick={() => void reject(true)}>
								{rejectLabel}
							</button>
						</Show>
					</div>
				</div>
				<Show when={error()}>
					<p class="review-error" role="alert">
						Not accepted: {error().replace(/\.$/, "")}. Nothing was lost: the proposed text is still here. Try again, or reject.
					</p>
				</Show>
				<Show when={shownChecks().length || liveProblems().length || liveNote() || blockedReason()}>
					<div class="review-info">
						<Show when={blockedReason()}>
							<p class="review-blocked">{blockedReason()}</p>
						</Show>
						<Show when={liveProblems().length}>
							<details class="review-more">
								<summary>
									<Icon name={liveProblems().some((p) => p.error) ? "error" : "warning"} class={liveProblems().some((p) => p.error) ? "sev-error" : "sev-warning"} />
									The SSL language server found {counted(liveProblems())} in the proposed code
								</summary>
								<ul class="review-problems">
									<For each={liveProblems()}>
										{(p) => (
											<li>
												<span class="review-lines">
													{p.lines.length > 1 ? "Lines" : "Line"}
													<For each={p.lines}>
														{(line) => <button type="button" class="link" title={`Go to line ${line} of the proposed code`} onClick={() => goTo(line)}>{line}</button>}
													</For>
												</span>
												<span>
													<span class="visually-hidden">{p.error ? "Error: " : "Warning: "}</span>
													{p.message}
												</span>
											</li>
										)}
									</For>
								</ul>
							</details>
						</Show>
						<Show when={shownChecks().length}>
							<ul class="checks">
								<For each={shownChecks()}>
									{(c) => (
										<li class={c.ok === null ? "unknown" : c.ok ? "pass" : "fail"} title={c.detail}>
											{c.ok === null ? "?" : <Icon name={c.ok ? "check" : "close"} />}
											{/* The mark is for the eye: what it says is said in words too. */}
											<span class="visually-hidden">{c.ok === null ? "Not known:" : c.ok ? "Passed:" : "Failed:"}</span> {c.label}
											<Show when={c.detail}>
												<span class="hint"> {c.detail}</span>
											</Show>
										</li>
									)}
								</For>
							</ul>
						</Show>
						<Show when={!liveProblems().length && liveNote()}>
							<details class="review-more">
								<summary>{r.noteTitle ?? "Notes"}</summary>
								<pre class="review-note">{liveNote()}</pre>
							</details>
						</Show>
					</div>
				</Show>
				{/* Column headers bound strictly to the active diff layout (Defect B11 fix). */}
				<Show when={diffLayout() === "split" || diffLayout() === "rendered"}>
					<div class={["diff-sides", { rendered: diffLayout() === "rendered" }]} aria-hidden="true">
						<span>{leftLabel()}</span>
						<span>
							{rightLabel()}{" "}
							<Show when={!isReadOnly() && diffLayout() === "split"}>
								<span class="hint">you can edit this side</span>
							</Show>
							{/* Rendered, the paragraphs are counted below. */}
							<Show when={diffLayout() === "split"}>
								<span class="diff-size">{size()}</span>
							</Show>
						</span>
					</div>
				</Show>
				<Show when={diffLayout() === "inline"}>
					<div class="diff-sides inline" aria-hidden="true">
						<span class="diff-inline-label">
							{leftLabel()}
							<Icon name="arrow-right" class="diff-inline-sep" />
							{rightLabel()}
							<Show when={!isReadOnly()}>
								<span class="hint">you can edit the proposed lines</span>
							</Show>
						</span>
						<span class="diff-size">{size()}</span>
					</div>
				</Show>
				<p class="visually-hidden" role="status">
					{size()}
				</p>
				<div class={["diff-host", { "nothing-before": empty().before, "nothing-after": empty().after }]} ref={host} style={{ display: isCodeDiff() ? undefined : "none" }} />
				<Show when={diffLayout() === "rendered" && renderedDiff()}>
					{(diff) => {
						const visibleRows = () => filterDiffRows(diff().rows, mdOnlyChanged());
						const showFm = () => Boolean((diff().fmBeforeHtml || diff().fmAfterHtml) && (!mdOnlyChanged() || diff().fmChanged));
						const hasAnyVisible = () => visibleRows().length > 0 || showFm();
						let changeShown = false;
						changeNumber = 0;
						createEffect(
							() => (diffLayout() === "rendered" ? visibleRows() : null),
							(rows) => {
								if (!rows || (!rows.length && !diff().fmChanged)) return;
								let alive = true;
								queueMicrotask(() => {
									if (!alive) return;
									if (leftPaneEl?.isConnected) hydrateMathInElement(leftPaneEl);
									if (rightPaneEl?.isConnected) hydrateMathInElement(rightPaneEl);
									levelSides();
									// As in the code comparison: the first change is in view when it opens, not the top of a long note.
									if (!changeShown && rightPaneEl?.isConnected) {
										changeShown = true;
										const first = firstChangeIn(diff().fmChanged, rows);
										const block = rightPaneEl.querySelector(`[data-block-idx="${first}"]`);
										// Front matter stands at the top, and both sides with it: no further down than its first change needs. With
										// the sides under each other, the top is where it stands as it was.
										const across = leftPaneEl?.offsetTop === rightPaneEl.offsetTop;
										if (first === "fm") across && (block?.querySelector(".md-diff-ins, .md-diff-del, ins, del") ?? block)?.scrollIntoView({ block: "nearest" });
										else block?.scrollIntoView({ block: "center" });
										syncRenderedScroll("right");
									}
								});
								return () => {
									alive = false;
								};
							},
						);
						return (
							<div class="review-md-wrap">
								<div class="review-csv-bar">
									<span class="review-csv-stats">
										<DiffCounts stats={diff().stats} />
										<Show when={diff().fmChanged}>
											<span class="csv-stat modified">frontmatter changed</span>
										</Show>
									</span>
									<label class="check review-csv-toggle">
										<input type="checkbox" checked={mdOnlyChanged()} onChange={(e) => setMdOnlyChanged(e.currentTarget.checked)} />
										<span>Changed sections only</span>
									</label>
								</div>
								<Show
									when={hasAnyVisible()}
									fallback={<p class="hint" style={{ padding: "var(--space-5)" }}>No Markdown differences between the two versions.</p>}
								>
									<div
										class="review-rendered-split"
										onClick={(e) => {
											if ((e.target as HTMLElement | null)?.closest("a")) e.preventDefault();
										}}
									>
										<div
											class="review-rendered-pane"
											ref={(el) => keepLevel((leftPaneEl = el))}
											onScroll={() => syncRenderedScroll("left")}
										>
											<div class="review-rendered-pane-label" aria-hidden="true">{leftLabel()}</div>
											<Show when={showFm()}>
												<Show
													when={diff().fmBeforeHtml}
													fallback={<div class="md-diff-placeholder" data-block-idx="fm" aria-hidden="true">Frontmatter added</div>}
												>
													<pre ref={appMade} class="review-md-fm" data-block-idx="fm" innerHTML={diff().fmBeforeHtml} />
												</Show>
											</Show>
											<For each={visibleRows()}>
												{(row, idx) => (
													<Show
														when={row.kind !== "added"}
														fallback={<div class="md-diff-placeholder" data-block-idx={String(idx())} aria-hidden="true">Added</div>}
													>
														<div class={`md-diff-block md-diff-${row.kind}`} data-block-idx={String(idx())}>
															<div ref={appMade} class="md" innerHTML={row.leftHtml} />
														</div>
													</Show>
												)}
											</For>
										</div>
										<div
											class="review-rendered-pane"
											ref={(el) => (rightPaneEl = el)}
											onScroll={() => syncRenderedScroll("right")}
										>
											<div class="review-rendered-pane-label" aria-hidden="true">{rightLabel()}</div>
											<Show when={showFm()}>
												<Show
													when={diff().fmAfterHtml}
													fallback={<div class="md-diff-placeholder" data-block-idx="fm" aria-hidden="true">Frontmatter removed</div>}
												>
													<pre ref={appMade} class="review-md-fm" data-block-idx="fm" innerHTML={diff().fmAfterHtml} />
												</Show>
											</Show>
											<For each={visibleRows()}>
												{(row, idx) => (
													<Show
														when={row.kind !== "removed"}
														fallback={<div class="md-diff-placeholder" data-block-idx={String(idx())} aria-hidden="true">Removed</div>}
													>
														<div class={`md-diff-block md-diff-${row.kind}`} data-block-idx={String(idx())}>
															<div ref={appMade} class="md" innerHTML={row.rightHtml} />
														</div>
													</Show>
												)}
											</For>
										</div>
									</div>
								</Show>
							</div>
						);
					}}
				</Show>
				<Show when={diffLayout() === "table" && csvDiff()}>
					{(diff) => {
						const visibleRows = createMemo(() => filterDiffRows(diff().rows, csvOnlyChanged()));
						const part = () => rowsDrawn(csvPart(), visibleRows().length);
						/** The rows that were in sight stay where they are: those that came are found by going up. */
						const showAbove = (list: Element | null) => {
							const from = Math.max(0, part().first - CSV_DRAWN);
							const [high, top] = [list?.scrollHeight ?? 0, list?.scrollTop ?? 0];
							setCsvPart({ from, many: part().last - from });
							flush();
							if (list) list.scrollTop = top + list.scrollHeight - high;
						};
						// It opens at its first change, as the others do.
						changeNumber = 0;
						queueMicrotask(() => {
							const first = mountedAlive && csvDiff() ? changeStops(columnsChanged(csvDiff()!), csvDiff()!.rows)[0] : undefined;
							if (first !== undefined) drawnAt(first)?.scrollIntoView({ block: "center" });
						});
						return (
							<div class="review-csv-wrap">
								<div class="review-csv-bar">
									<span class="review-csv-stats">
										<DiffCounts stats={diff().stats} />
									</span>
									<label class="check review-csv-toggle">
										<input type="checkbox" checked={csvOnlyChanged()} onChange={(e) => setCsvOnlyChanged(e.currentTarget.checked)} />
										<span>Changed rows only</span>
									</label>
								</div>
								<div class="review-csv-scroll">
									<Show
										when={visibleRows().length > 0 || columnsChanged(diff())}
										fallback={<p class="hint" style={{ padding: "var(--space-5)" }}>No row differences between the two tables.</p>}
									>
										<Show when={part().first > 0}>
											<p class="hint review-csv-more">
												{part().first.toLocaleString("en")} {part().first === 1 ? "row" : "rows"} above.{" "}
												<button type="button" class="link" onClick={(e) => showAbove(e.currentTarget.closest(".review-csv-scroll"))}>
													Show more
												</button>
											</p>
										</Show>
										<table class="review-csv-table">
											<thead>
												<tr>
													<th class="csv-diff-gutter" aria-label="Change" />
													<For each={diff().headers}>
														{(h) => (
															<th class={{ "csv-cell-changed": h.changed }}>
																<Show when={h.changed} fallback={h.cur || h.old}>
																	<del class="csv-diff-old">{h.old || "(empty)"}</del>
																	<span class="csv-diff-arrow" aria-hidden="true">
																		<Icon name="arrow-right" />
																	</span>
																	<ins class="csv-diff-new">{h.cur || "(empty)"}</ins>
																</Show>
															</th>
														)}
													</For>
												</tr>
											</thead>
											<tbody>
												<For each={visibleRows().slice(part().first, part().last)}>
													{(row) => (
														<tr class={`csv-row-${row.kind}`}>
															<td class="csv-diff-gutter">
																{row.kind === "added" ? "+" : row.kind === "removed" ? "-" : row.kind === "modified" ? "~" : ""}
															</td>
															<For each={diff().headers}>
																{(_, colIdx) => {
																	const oldVal = () => row.oldCells?.[colIdx()] ?? "";
																	const newVal = () => row.newCells?.[colIdx()] ?? "";
																	const cellChanged = () => row.kind === "modified" && oldVal() !== newVal();
																	return (
																		<td class={{ "csv-cell-changed": cellChanged() }}>
																			<Show
																				when={cellChanged()}
																				fallback={row.kind === "removed" ? oldVal() : newVal()}
																			>
																				<del class="csv-diff-old">{oldVal() || "(empty)"}</del>
																				<span class="csv-diff-arrow" aria-hidden="true">
																					<Icon name="arrow-right" />
																				</span>
																				<ins class="csv-diff-new">{newVal() || "(empty)"}</ins>
																			</Show>
																		</td>
																	);
																}}
															</For>
														</tr>
													)}
												</For>
											</tbody>
										</table>
									</Show>
									<Show when={visibleRows().length > part().last}>
										<p class="hint review-csv-more">
											{(visibleRows().length - part().last).toLocaleString("en")} {visibleRows().length - part().last === 1 ? "row" : "rows"} below.{" "}
											<button type="button" class="link" onClick={() => setCsvPart({ from: part().first, many: part().last - part().first + CSV_DRAWN })}>
												Show more
											</button>
										</p>
									</Show>
								</div>
							</div>
						);
					}}
				</Show>
			</div>
		</CenterTabStrip>
	);
}
