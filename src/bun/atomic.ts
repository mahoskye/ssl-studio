// Atomic file replacement helpers for cross-platform safety.
import { dlopen } from "bun:ffi";
import { renameSync } from "node:fs";
import { toNamespacedPath } from "node:path";

const WIN_TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Whether Windows refused because another program has the file open. A file there can be held against everyone else:
 * Excel holds a table it shows that way, and what Windows says of it is "operation not permitted", as of a permission.
 */
export const heldElsewhere = (e: any, win32 = process.platform === "win32"): boolean => win32 && WIN_TRANSIENT_RENAME_CODES.has(e?.code);

/** The plain words, with what the system said behind them. */
export const heldError = (note: string, cause: any) => Object.assign(new Error(note, { cause }), { code: cause?.code });

/** What is said then, in place of the system's words, which name two paths and one of them a temporary file. */
export const heldNote = (name: string, what: "saved" | "renamed") =>
	`${name} cannot be ${what}: another program has it open. Close it there, then try again.`;

/** A folder is held by whatever is open in it, a terminal that stands in it included. */
export const heldFolderNote = (name: string) => `${name} cannot be renamed: something in it is open in another program, or a terminal stands in it. Close that, then try again.`;

/**
 * Atomically moves `temp` into place over `target`.
 * On Windows (NTFS), `rename` can transiently fail with `EPERM`, `EACCES`, or `EBUSY`
 * when a concurrent reader (or AV/indexer handle) briefly holds `target` open;
 * retry with short exponential backoff before failing: 1.3 seconds in all, since a virus scanner or OneDrive
 * may take that long over a file it has just seen change.
 */
export async function renameReplacing(
	temp: string,
	target: string,
	options?: { rename?: (from: string, to: string) => void; win32?: boolean; baseDelayMs?: number },
): Promise<void> {
	const doRename = options?.rename ?? renameSync;
	const isWin = options?.win32 ?? process.platform === "win32";
	const baseDelay = options?.baseDelayMs ?? 10;
	const maxAttempts = isWin ? 8 : 1;
	for (let attempt = 0; ; attempt++) {
		try {
			doRename(temp, target);
			return;
		} catch (err: any) {
			const code = typeof err?.code === "string" ? err.code : "";
			if (attempt + 1 < maxAttempts && WIN_TRANSIENT_RENAME_CODES.has(code)) {
				await Bun.sleep(baseDelay * 2 ** attempt);
				continue;
			}
			throw err;
		}
	}
}

/** Windows' own way to put a new file in an old one's place. True when it did. */
type Replace = (temp: string, target: string) => boolean;

let asked: Replace | null | undefined;

/** Null anywhere but on Windows, and where Windows does not give it. */
function windowsReplace(): Replace | null {
	if (asked !== undefined) return asked;
	asked = null;
	if (process.platform !== "win32") return asked;
	try {
		const { ReplaceFileW } = dlopen("kernel32.dll", { ReplaceFileW: { args: ["ptr", "ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" } }).symbols;
		const wide = (path: string) => Buffer.from(`${toNamespacedPath(path)}\0`, "utf16le");
		// What of the old file cannot be carried over does not stop the save.
		const IGNORE_MERGE_ERRORS = 2;
		asked = (temp, target) => ReplaceFileW(wide(target), wide(temp), null, IGNORE_MERGE_ERRORS, null, null) !== 0;
	} catch {
		// A rename is what is left.
	}
	return asked;
}

/**
 * Puts a saved text, written to `temp`, in the place of the file it was read from. On Windows who may open a file is
 * kept with the file, and a rename puts another file there: a script somebody had given a colleague was closed to them
 * by the next save. Windows' own replacement keeps it, and what else is the file's (hidden, the day it was made). Where
 * there is no file yet, or Windows refuses, it is a rename, whose error says what stood in the way.
 */
export async function saveReplacing(temp: string, target: string, replace: Replace | null = windowsReplace(), rename: (from: string, to: string) => void = renameSync): Promise<void> {
	await renameReplacing(temp, target, {
		rename: (from, to) => {
			if (!replace?.(from, to)) rename(from, to);
		},
	});
}
