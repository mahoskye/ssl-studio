// How a review opens, is accepted and is rejected. Kept free of the DOM and
// Monaco so it can be tested (test/agentPanel.test.ts); Review.tsx supplies
// the signal that holds the review, the dialog and the toast.
import { csvDelimiterForPath, parseCsv } from "../../shared/csv";
import { alignLines, LINE_CAME, LINE_GONE, LINE_SAME } from "../../shared/lineDiff";

export type Reviewable = {
	title: string;
	/** True when replacing this review loses nothing (e.g. read-only comparisons) and needs no prompt. */
	replaceable?: boolean;
	onAccept: (text: string) => void | Promise<void>;
	/** `chosen`: by the button that says so, and not by leaving the review (Esc, its tab, another in its place). */
	onReject?: (chosen?: boolean) => void | Promise<void>;
};

export type ReviewIO<R> = {
	current: () => R | null;
	show: (review: R | null) => void;
	choose: (title: string, buttons: string[]) => Promise<string | null>;
	/** A failure the user has to see. */
	fail: (text: string) => void;
	/** Optional predicate for reviews that may be replaced without prompting. */
	replaceable?: (review: R) => boolean;
};

export const KEEP = "Keep reviewing";
export const REPLACE = "Replace";
export const LOSE_EDITS = "Reject and lose my edits";

const errorText = (e: unknown) => String((e as { message?: unknown } | null)?.message ?? e);

export function reviewFlow<R extends Reviewable>(io: ReviewIO<R>) {
	/** The review whose accept is running. */
	let accepting: R | null = null;
	/** The review whose reject confirmation is running. */
	let rejecting: R | null = null;
	/** Opens wait their turn: the dialog can hold one question at a time. */
	let queue: Promise<unknown> = Promise.resolve();
	/** Bumped on every force-`close()` so queued or mid-prompt `open()`/`reject()` calls from an earlier workspace never resurface (C3-5). */
	let closeEpoch = 0;

	const isReplaceable = (review: R) => Boolean(review.replaceable || io.replaceable?.(review));

	/** Tells a review's owner it was dropped. A failure in there is shown, not thrown at whoever dropped it. */
	const drop = (review: R, chosen = false) => {
		const failed = (e: unknown) => io.fail(`"${review.title}" was rejected, but its clean-up failed: ${errorText(e)}`);
		try {
			const result = review.onReject?.(chosen);
			if (result instanceof Promise) result.catch(failed);
		} catch (e) {
			failed(e);
		}
	};

	async function open(next: R, startEpoch: number): Promise<boolean> {
		if (startEpoch !== closeEpoch) return false;
		const current = io.current();
		// A review that is being accepted, or a replaceable comparison, gives way without a question.
		if (current && current !== next && current !== accepting) {
			if (isReplaceable(current)) {
				drop(current);
			} else {
				const answer = await io.choose(`"${current.title}" is still open for review. Replace it with "${next.title}"? Replacing rejects the one that is open.`, [KEEP, REPLACE]);
				if (startEpoch !== closeEpoch) return false;
				if (answer !== REPLACE) return false;
				// It may have been accepted or rejected while the question was up.
				if (io.current() === current) drop(current);
			}
		}
		if (startEpoch !== closeEpoch) return false;
		io.show(next);
		return true;
	}

	return {
		/** Shows a review. False: another review is open and the user kept it, so this one was not shown. */
		open(next: R): Promise<boolean> {
			const startEpoch = closeEpoch;
			const result = queue.then(() => open(next, startEpoch));
			queue = result.catch(() => {});
			return result;
		},

		/**
		 * Accepts: the review closes only once `onAccept` has finished. When it
		 * fails the review stays open with the text in it, and the error comes
		 * back to be shown; null means it was accepted.
		 */
		async accept(review: R, text: string): Promise<string | null> {
			if (accepting) return accepting === review ? "It is being accepted." : `"${accepting.title}" is still being accepted.`;
			if (rejecting === review) return "It is being rejected.";
			accepting = review;
			try {
				await review.onAccept(text);
			} catch (e) {
				const message = errorText(e);
				io.fail(`"${review.title}" was not accepted: ${message}${io.current() === review ? ". The review is still open, with the text as you left it." : ""}`);
				return message;
			} finally {
				accepting = null;
			}
			if (io.current() === review) io.show(null);
			return null;
		},

		/** Rejects, after asking when the proposed side was edited. False: the user kept reviewing. */
		async reject(review: R, edited: boolean, chosen = false): Promise<boolean> {
			if (accepting === review || rejecting === review) return false;
			const startEpoch = closeEpoch;
			rejecting = review;
			try {
				if (edited) {
					const answer = await io.choose(`You edited the proposed text of "${review.title}". Rejecting loses those edits.`, [KEEP, LOSE_EDITS]);
					if (startEpoch !== closeEpoch) return false;
					if (answer !== LOSE_EDITS) return false;
				}
				if (startEpoch !== closeEpoch || io.current() !== review) return false;
				io.show(null);
				drop(review, chosen);
				return true;
			} finally {
				if (rejecting === review) rejecting = null;
			}
		},

		/** Force-closes any open review without prompting, cancelling queued opens and notifying its owner via `onReject`. */
		close(): void {
			closeEpoch += 1;
			const current = io.current();
			if (!current) return;
			io.show(null);
			if (current !== accepting) drop(current);
		},
	};
}

/** One change of a diff, as the diff editor reports it: an end line of 0 means that side has no lines in it. */
export type LineChange = { originalStartLineNumber: number; originalEndLineNumber: number; modifiedStartLineNumber: number; modifiedEndLineNumber: number };

/** How large a proposed change is, in words: the lines it adds and the lines it takes away. The one line of a side without any text is none. */
export function changeSize(changes: readonly LineChange[] | null | undefined, has: { before: number; after: number } = { before: Infinity, after: Infinity }): string {
	if (!changes) return "";
	const span = (start: number, end: number, last: number) => (end > 0 ? Math.max(0, Math.min(end, last) - start + 1) : 0);
	const removed = changes.reduce((n, c) => n + span(c.originalStartLineNumber, c.originalEndLineNumber, has.before), 0);
	const added = changes.reduce((n, c) => n + span(c.modifiedStartLineNumber, c.modifiedEndLineNumber, has.after), 0);
	if (!added && !removed) return changes.length ? "Only the end of the last line differs" : "No lines differ";
	const lines = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;
	return [added ? `${lines(added)} added or changed` : "", removed ? `${lines(removed)} removed or changed` : ""].filter(Boolean).join(", ");
}

/** Whether a bubble-phase window Escape event should close a read-only comparison or replaceable read-only restore review without interfering with inputs, editors, modals, or menus (ADR 0034; C2-D5). */
export function shouldCloseComparisonOnEscape(ctx: {
	isCompare: boolean;
	isReplaceableReadOnly?: boolean;
	key: string;
	defaultPrevented: boolean;
	isComposing: boolean;
	modalOpen: boolean;
	inInteractiveTarget: boolean;
}): boolean {
	if ((!ctx.isCompare && !ctx.isReplaceableReadOnly) || ctx.key !== "Escape" || ctx.defaultPrevented || ctx.isComposing || ctx.modalOpen || ctx.inInteractiveTarget) {
		return false;
	}
	return true;
}

/** Filters Rendered Markdown or CSV/TSV diff rows when the "Changed sections/rows only" toggle (KNOB-06) is enabled. */
export function filterDiffRows<T extends { kind: string }>(rows: readonly T[], onlyChanged: boolean): T[] {
	return onlyChanged ? rows.filter((row) => row.kind !== "same") : [...rows];
}

/** Where a review opens: at the front matter where that changed, else at the first block that did; "" where nothing did. */
export function firstChangeIn(frontMatterChanged: boolean, rows: readonly { kind: string }[]): string {
	if (frontMatterChanged) return "fm";
	const first = rows.findIndex((row) => row.kind !== "same");
	return first < 0 ? "" : String(first);
}

/**
 * Where each change begins among all the rows, those that "changed only" hides among them: rows that changed one after
 * another are one change, and stay two where rows between them are hidden. -1 is what stands above the rows: the front
 * matter, or the columns' names.
 */
export function changeStops(above: boolean, rows: readonly { kind: string }[]): number[] {
	const stops = rows.flatMap((row, at) => (row.kind !== "same" && (at === 0 || rows[at - 1]!.kind === "same") ? [at] : []));
	return above ? [-1, ...stops] : stops;
}

/** How many rows of a comparison of tables are drawn at first, and with each step further. */
export const CSV_DRAWN = 500;
/** Of those, how many stand above a change that was gone to. */
export const CSV_ABOVE = 100;
/** The rows of a long table that are drawn: so many, from one on. */
export type DrawnPart = { from: number; many: number };
/** Of so many rows, the first that is drawn and the one after the last. Some always are, also when most were hidden since. */
export function rowsDrawn({ from, many }: DrawnPart, rows: number): { first: number; last: number } {
	const first = Math.min(from, Math.max(0, rows - CSV_DRAWN));
	return { first, last: Math.min(rows, first + many) };
}
/** The part in which a row is drawn: the one that is, where it has it, else one around the row, and not all that is above. */
export function partWith(at: number, part: DrawnPart, rows: number): DrawnPart {
	const { first, last } = rowsDrawn(part, rows);
	return (at < 0 ? first === 0 : at >= first && at < last) ? part : { from: Math.max(0, at - CSV_ABOVE), many: CSV_DRAWN };
}
export const columnsChanged = (diff: { headers: readonly { changed: boolean }[] }): boolean => diff.headers.some((column) => column.changed);

/** What a block takes up in its side: its own height, and the room under it. */
type Taken = { height: number; under: number };
/** The least height each block needs, by its place, for the two sides of a comparison to stand level all the way down; 0 where its own does. */
export function levelHeights(left: readonly Taken[], right: readonly Taken[]): { left: number; right: number }[] {
	return left.slice(0, right.length).map((one, at) => {
		const other = right[at]!;
		const short = one.height + one.under - other.height - other.under;
		return { left: short < 0 ? one.height - short : 0, right: short > 0 ? other.height + short : 0 };
	});
}

export type CsvDiffRow = {
	kind: "same" | "added" | "removed" | "modified";
	oldCells?: string[];
	newCells?: string[];
};

export type CsvTableDiff = {
	headers: { old: string; cur: string; changed: boolean }[];
	rows: CsvDiffRow[];
	stats: { added: number; removed: number; modified: number; same: number };
};

/**
 * Computes a structured row/cell diff between two CSV/TSV texts.
 * Uses column-0 key alignment when keys are unique across both tables; otherwise uses Myers LCS row alignment
 * (`alignLines`) so top/middle insertions never mark all trailing rows modified, with positional fallback if oversized.
 */
export function diffCsvTables(originalText: string, proposedText: string, path?: string): CsvTableDiff {
	const opts = path ? { prefer: csvDelimiterForPath(path) } : undefined;
	const left = parseCsv(originalText, opts);
	const right = parseCsv(proposedText, opts);
	const leftHeaders = left.header.map((c) => c.text);
	const rightHeaders = right.header.map((c) => c.text);
	const colCount = Math.max(leftHeaders.length, rightHeaders.length);
	const headers = Array.from({ length: colCount }, (_, i) => {
		const o = leftHeaders[i] ?? "";
		const n = rightHeaders[i] ?? "";
		return { old: o, cur: n, changed: o !== n };
	});

	const pad = (cells: { text: string }[]) => Array.from({ length: colCount }, (_, i) => cells[i]?.text ?? "");
	const oldRows = left.rows.map(pad);
	const newRows = right.rows.map(pad);

	const uniqueKeys = (rows: string[][]) => {
		if (!rows.length) return true;
		const seen = new Set<string>();
		for (const r of rows) {
			const k = (r[0] ?? "").trim().toLowerCase();
			if (!k || seen.has(k)) return false;
			seen.add(k);
		}
		return true;
	};

	const diffRows: CsvDiffRow[] = [];
	const stats = { added: 0, removed: 0, modified: 0, same: 0 };

	if ((oldRows.length > 0 || newRows.length > 0) && uniqueKeys(oldRows) && uniqueKeys(newRows)) {
		const oldByKey = new Map(oldRows.map((r) => [r[0]!.trim().toLowerCase(), r]));
		const matchedOld = new Set<string>();
		for (const nr of newRows) {
			const k = nr[0]!.trim().toLowerCase();
			const or = oldByKey.get(k);
			if (!or) {
				diffRows.push({ kind: "added", newCells: nr });
				stats.added++;
			} else {
				matchedOld.add(k);
				const same = or.every((v, i) => v === nr[i]);
				if (same) {
					diffRows.push({ kind: "same", oldCells: or, newCells: nr });
					stats.same++;
				} else {
					diffRows.push({ kind: "modified", oldCells: or, newCells: nr });
					stats.modified++;
				}
			}
		}
		for (const or of oldRows) {
			const k = or[0]!.trim().toLowerCase();
			if (!matchedOld.has(k)) {
				diffRows.push({ kind: "removed", oldCells: or });
				stats.removed++;
			}
		}
	} else {
		const ops = alignLines(
			oldRows.map((r) => JSON.stringify(r)),
			newRows.map((r) => JSON.stringify(r)),
		);
		if (ops) {
			let oi = 0;
			let ni = 0;
			let goneBuf: string[][] = [];
			let cameBuf: string[][] = [];
			const flushBuffers = () => {
				const paired = Math.min(goneBuf.length, cameBuf.length);
				for (let p = 0; p < paired; p++) {
					diffRows.push({ kind: "modified", oldCells: goneBuf[p], newCells: cameBuf[p] });
					stats.modified++;
				}
				for (let p = paired; p < goneBuf.length; p++) {
					diffRows.push({ kind: "removed", oldCells: goneBuf[p] });
					stats.removed++;
				}
				for (let p = paired; p < cameBuf.length; p++) {
					diffRows.push({ kind: "added", newCells: cameBuf[p] });
					stats.added++;
				}
				goneBuf = [];
				cameBuf = [];
			};
			for (const op of ops) {
				if (op === LINE_GONE) {
					goneBuf.push(oldRows[oi++]!);
				} else if (op === LINE_CAME) {
					cameBuf.push(newRows[ni++]!);
				} else if (op === LINE_SAME) {
					flushBuffers();
					diffRows.push({ kind: "same", oldCells: oldRows[oi++], newCells: newRows[ni++] });
					stats.same++;
				}
			}
			flushBuffers();
		} else {
			const maxLen = Math.max(oldRows.length, newRows.length);
			for (let i = 0; i < maxLen; i++) {
				const or = oldRows[i];
				const nr = newRows[i];
				if (or && nr) {
					const same = or.every((v, idx) => v === nr[idx]);
					if (same) {
						diffRows.push({ kind: "same", oldCells: or, newCells: nr });
						stats.same++;
					} else {
						diffRows.push({ kind: "modified", oldCells: or, newCells: nr });
						stats.modified++;
					}
				} else if (nr) {
					diffRows.push({ kind: "added", newCells: nr });
					stats.added++;
				} else if (or) {
					diffRows.push({ kind: "removed", oldCells: or });
					stats.removed++;
				}
			}
		}
	}
	return { headers, rows: diffRows, stats };
}
