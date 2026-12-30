// Files inside one workspace folder. Every path the UI sends is absolute
// and must stay inside the root.
import {
	accessSync,
	chmodSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	watch,
	type FSWatcher,
} from "node:fs";
import { cp, open, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type { Entry, FileText, FolderMoved, SearchHit, SearchScan } from "../shared/protocol";
import {
	excerptForMatch,
	matchesOn,
	REGEX_MAX_LINE_LENGTH,
	replaceIn,
	SEARCH_LIMIT,
	SEARCH_MAX_TEXT,
	searchPattern,
	textMark,
	withGroups,
	type OpenText,
	type SearchOptions,
} from "../shared/searchPattern";
import { createMultiRootFileFilter, globMatcher } from "../shared/fileGlob";
import { replaceSafeInText } from "../shared/menuBar";
import { heldElsewhere, heldError, heldFolderNote, heldNote, renameReplacing, saveReplacing } from "./atomic";
import { decode, encode, encodingOf, isEncoding, looksBinary, textIn, type Encoding } from "./encoding";
import { imageType, sizeText, SNIFF_BYTES } from "../shared/fileKind";
import { languageFor } from "../shared/languages";
import { byName } from "../shared/nameOrder";
import { UNLISTED } from "../shared/paths";
import { Serial } from "./serial";

const SKIP = new Set<string>(UNLISTED);
const TMP_SUFFIX = ".ssl-studio-tmp";
/** What Windows calls a file for the moment in which another one takes its place: `Demo.ssl~RF654fda.TMP`. */
const WINDOWS_REPLACES = /~RF[0-9a-f]+\.TMP$/i;
const OWN_WRITE_TTL_MS = 5000;
const MAX_SYMLINK_DEPTH = 40;
const GITIGNORE_MAX_BYTES = 64 * 1024;

/**
 * Compiles root `.gitignore` patterns into a path predicate when "Use Exclude Settings and Ignore Files" is active.
 * Honors comments, blank lines, `!` negations (last match wins), directory-only trailing `/`, and root-anchored patterns.
 */
function loadGitignoreMatcher(root: string): ((relPath: string) => boolean) | null {
	const ignorePath = join(root, ".gitignore");
	// Refuse symlinked `.gitignore` targets escaping the workspace root or pointing into `.git` metadata (C3-D5).
	if (!isPathInsideRoot(root, ignorePath, true)) return null;
	try {
		const resolvedRoot = resolve(root);
		const realRoot = realpathSync.native(resolvedRoot);
		if (isGitMetadataPath(resolvedRoot, realRoot, ignorePath)) return null;
	} catch {
		return null;
	}
	let raw: string;
	try {
		const st = statSync(ignorePath);
		if (!st.isFile() || st.size === 0 || st.size > GITIGNORE_MAX_BYTES) return null;
		raw = readFileSync(ignorePath, "utf8");
	} catch {
		return null;
	}
	const rules: { negated: boolean; dirOnly: boolean; test: (path: string) => boolean }[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const negated = trimmed.startsWith("!");
		let pat = negated ? trimmed.slice(1).trim() : trimmed;
		if (!pat) continue;
		const dirOnly = pat.endsWith("/");
		pat = pat.replace(/\/+$/, "");
		if (!pat) continue;
		// .gitignore does not support comma lists or `{a,b}` brace globs; escape them literally for `globMatcher`.
		const escaped = pat.replace(/\[([,{}*?[ ])\]|([,{}])/g, (_m, mark?: string, ch?: string) =>
			mark !== undefined ? `[[]${mark === "," || mark === "{" || mark === "}" ? `[${mark}]` : mark}]` : `[${ch}]`,
		);
		rules.push({ negated, dirOnly, test: globMatcher(escaped) });
	}
	if (!rules.length) return null;
	return (relPath: string) => {
		const slash = relPath.lastIndexOf("/");
		const parentDir = slash >= 0 ? relPath.slice(0, slash) : "";
		let ignored = false;
		for (const rule of rules) {
			const hit = rule.dirOnly ? Boolean(parentDir) && rule.test(parentDir) : rule.test(relPath);
			if (hit) ignored = !rule.negated;
		}
		return ignored;
	};
}

const foldPath = (p: string) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);

const foldsCaseKnown = new Map<string, boolean>();

/**
 * Whether names in `root` are compared without case. On Windows and macOS that is the usual answer but not the
 * only one: an APFS volume can be case-sensitive, and so can a Windows folder, and there `proj` and `PROJ` are two
 * folders, one of them outside the workspace. So the folder is asked rather than the platform: its own path with
 * the case of its letters swapped is the same folder (names fold), no folder at all, or another one (they do not).
 * Where it cannot say, the answer is the platform's usual one.
 */
export function foldsCase(root: string): boolean {
	if (process.platform !== "win32" && process.platform !== "darwin") return false;
	const known = foldsCaseKnown.get(root);
	if (known !== undefined) return known;
	const swapped = root.replace(/[a-zA-Z]/g, (ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()));
	let here: ReturnType<typeof statSync>;
	try {
		here = statSync(root);
	} catch {
		return true;
	}
	let folds = true;
	if (swapped !== root) {
		try {
			const there = statSync(swapped);
			folds = here.dev === there.dev && here.ino === there.ino;
		} catch (e: any) {
			if (e?.code === "ENOENT" || e?.code === "ENOTDIR") folds = false;
		}
	}
	foldsCaseKnown.set(root, folds);
	return folds;
}

/**
 * A Windows path with what is never told apart by case folded: the drive's letter, and the server and share of a
 * network path. A folder there can be case-sensitive (one made from WSL, or marked so), and then its paths are
 * compared as written; but `C:` and `c:` are one drive all the same, and the editor writes the letter small in
 * every path it sends. Compared as written to the last letter, each file of such a workspace was "outside the
 * workspace". Other systems have no such part of a path, and theirs come back as they are.
 */
export function foldVolume(p: string, win32 = process.platform === "win32"): string {
	if (!win32) return p;
	const volume = /^(?:[a-zA-Z]:|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/.exec(p)?.[0];
	return volume ? volume.toLowerCase() + p.slice(volume.length) : p;
}

/** How two paths in `root` are compared: without case where its names fold (`foldsCase`), else as written but for the volume. */
const folding = (root: string) => (foldsCase(root) ? (p: string) => p.toLowerCase() : (p: string) => foldVolume(p));

/** Ensures a trailing path separator without doubling root paths like `/` or `C:\`. */
export function withSep(p: string): string {
	return p.endsWith(sep) ? p : p + sep;
}

/**
 * The real path of what is there, by the name it was asked for. macOS works the path out from the file and not from
 * the way it was asked for: of a file with other names (hard links) it now and then gives another of them, which may
 * be in another folder or outside the workspace. A save then waited in the other name's line, a move of the folder it
 * was in did not see it, and it brought the old folder back. Such a file is known by its folder's real path and its
 * own name. What the system says, and whether it is macOS, are handed in by the test.
 */
export function realPathByName(there: string, system: (path: string) => string = realpathSync.native, mac = process.platform === "darwin"): string {
	const real = system(there);
	if (!mac) return real;
	const found = lstatSync(there);
	// A link that leads nowhere, or round to itself, has thrown above already: this comes to an end.
	if (found.isSymbolicLink()) return realPathByName(resolve(system(dirname(there)), readlinkSync(there)), system, mac);
	return found.isFile() && found.nlink > 1 ? join(system(dirname(there)), basename(there)) : real;
}

/**
 * Resolves `target` through symlinks (including dangling symlinks and non-existent descendants),
 * stopping at `MAX_SYMLINK_DEPTH` to defeat symlink loops.
 */
export function resolveRealPath(target: string, origPath = target, depth = 0): string {
	if (depth > MAX_SYMLINK_DEPTH) throw new Error(`outside the workspace: ${origPath}`);
	let realErr: any = null;
	try {
		return realPathByName(target);
	} catch (e: any) {
		realErr = e;
		if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR" && e?.code !== "ELOOP" && e?.code !== "EACCES") throw e;
	}
	// Check whether `target` itself is a dangling/unreadable symlink (or symlink loop) before walking to its parent.
	try {
		const lst = lstatSync(target);
		if (lst.isSymbolicLink()) {
			const linkTarget = readlinkSync(target);
			const parentReal = resolveRealPath(dirname(target), origPath, depth + 1);
			return resolveRealPath(resolve(parentReal, linkTarget), origPath, depth + 1);
		}
	} catch (e: any) {
		if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") throw e;
	}
	if (realErr?.code === "EACCES") throw realErr;
	const parent = dirname(target);
	if (parent === target) return target;
	const parentReal = resolveRealPath(parent, origPath, depth + 1);
	return resolve(parentReal, basename(target));
}

/**
 * Verifies that `target` stays inside `root` both lexically and after resolving existing
 * ancestors and symlinks (including dangling symlinks), without case where the folder's names fold (`foldsCase`).
 * When `strict` is true, `target` equal to `root` is rejected.
 */
export function isPathInsideRoot(root: string, target: string, strict = false): boolean {
	try {
		const resolvedRoot = resolve(root);
		const resolvedTarget = resolve(target);
		const fold = folding(resolvedRoot);
		const rootF = fold(resolvedRoot);
		const targetF = fold(resolvedTarget);
		const lexInside = strict ? targetF.startsWith(withSep(rootF)) : targetF === rootF || targetF.startsWith(withSep(rootF));
		if (!lexInside) return false;
		const realRoot = realpathSync.native(resolvedRoot);
		const realTarget = resolveRealPath(resolvedTarget, target);
		const realRootF = fold(realRoot);
		const realTargetF = fold(realTarget);
		return strict ? realTargetF.startsWith(withSep(realRootF)) : realTargetF === realRootF || realTargetF.startsWith(withSep(realRootF));
	} catch {
		return false;
	}
}

/** Throws if `target` escapes `root` lexically or via any symlink (including dangling symlinks). */
export function assertPathInsideRoot(root: string, target: string, strict = false): string {
	const full = resolve(target);
	if (!isPathInsideRoot(root, full, strict)) {
		throw new Error(`outside the workspace: ${target}`);
	}
	return full;
}

/** True when a single path segment names Git repository metadata (`.git`, honoring case-folding & Win32 NTFS ADS / trailing dots & spaces; D8, D10). */
export function isDotGitSegment(
	seg: string,
	platform: NodeJS.Platform = process.platform,
	caseInsensitive = platform === "win32" || platform === "darwin",
): boolean {
	if (!seg) return false;
	const clean = platform === "win32" ? seg.replace(/:.*$/, "").replace(/[. ]+$/, "") : seg;
	return caseInsensitive ? clean.toLowerCase() === ".git" : clean === ".git";
}

/**
 * Returns `target` relative to `root` by segment-wise folded comparison so Unicode length-changing
 * case folds (e.g. `İ` vs `i\u0307`) and case-sensitive `path.posix.relative` on macOS APFS never
 * shift offsets or skip `.git` segments (`D8`, `D10`), or `null` when `target` is outside `root`.
 */
export function relativeWithinRoot(
	root: string,
	target: string,
	caseInsensitive: boolean,
	platform: NodeJS.Platform = process.platform,
): string | null {
	const fold = caseInsensitive ? (p: string) => p.toLowerCase() : (p: string) => foldVolume(p, platform === "win32");
	const splitPath = (raw: string): { prefix: string; segs: string[] } => {
		const s = raw.replace(/\\/g, "/");
		let prefix = "";
		let rest = s;
		if (s.startsWith("//")) {
			const m = /^(\/\/[^/]+\/[^/]+)(?:\/(.*))?$/.exec(s);
			if (m) {
				prefix = m[1]!;
				rest = m[2] ?? "";
			} else {
				prefix = "//";
				rest = s.slice(2);
			}
		} else if (/^[a-zA-Z]:/.test(s)) {
			prefix = s.slice(0, 2);
			rest = s.slice(2).replace(/^\/+/, "");
		} else if (s.startsWith("/")) {
			prefix = "/";
			rest = s.slice(1);
		}
		return { prefix, segs: rest.split("/").filter(Boolean) };
	};
	const r = splitPath(root);
	const t = splitPath(target);
	if (fold(r.prefix) !== fold(t.prefix)) return null;
	if (t.segs.length < r.segs.length) return null;
	for (let i = 0; i < r.segs.length; i++) {
		if (fold(t.segs[i]!) !== fold(r.segs[i]!)) return null;
	}
	return t.segs.slice(r.segs.length).join("/");
}

/** True when a workspace-relative path addresses `.git` or any entry beneath `.git/`. */
export function isGitMetadataRelative(
	rel: string | null,
	platform: NodeJS.Platform = process.platform,
	caseInsensitive = platform === "win32" || platform === "darwin",
): boolean {
	if (!rel) return false;
	return rel.split(/[\\/]+/).some((seg) => isDotGitSegment(seg, platform, caseInsensitive));
}

/**
 * True when any path segment of `targetPath` or its resolved real/symlink target
 * (including dangling symlinks) names Git repository metadata (`.git`).
 * Used for paths that may originate outside workspace roots (e.g. `saveWorkspaceAs`, settings files; D9).
 */
export function hasDotGitPathSegment(targetPath: string, platform: NodeJS.Platform = process.platform): boolean {
	const caseInsensitive = platform === "win32" || platform === "darwin";
	const check = (p: string) =>
		p
			.replace(/\\/g, "/")
			.split("/")
			.filter(Boolean)
			.some((seg) => isDotGitSegment(seg, platform, caseInsensitive));
	const resolved = resolve(targetPath);
	if (check(resolved)) return true;
	try {
		if (check(resolveRealPath(resolved))) return true;
	} catch {
		// Unresolvable path: lexical check already ran above.
	}
	return false;
}

/**
 * True when `full` addresses `.git` metadata inside `root` either lexically or through its resolved
 * symlink target (including dangling symlinks). Honors `foldsCase(root)` on macOS/Windows and Win32
 * trailing dots/spaces (`D5`, `D7`, `D8`).
 */
export function isGitMetadataPath(
	root: string,
	realRoot: string,
	full: string,
	platform: NodeJS.Platform = process.platform,
	caseInsensitive = platform === "win32" || foldsCase(root),
): boolean {
	const relLex = relativeWithinRoot(root, full, caseInsensitive, platform);
	if (isGitMetadataRelative(relLex, platform, caseInsensitive)) return true;
	let realFull: string | null = null;
	try {
		realFull = resolveRealPath(full);
	} catch {
		realFull = null;
	}
	if (realFull !== null) {
		const relReal = relativeWithinRoot(realRoot, realFull, caseInsensitive, platform);
		if (isGitMetadataRelative(relReal, platform, caseInsensitive)) return true;
	}
	return false;
}

/**
 * The work on each file, one after another. One for the whole process, not for each open folder: a folder opened
 * again is the same files.
 */
const writes = new Serial();

/**
 * A file that has other names (hard links), read or written where it is, one such piece of work after another
 * whatever name each came by. Such a file is not replaced by a save but emptied and filled (`atomicWriteFile`),
 * and `writes` lines the saves up by the name they were asked under, which is one line to each of its names: two
 * saves of it by two names ran at once, and the file was left a mix of the two texts. Here the file is known by
 * what it is on the disk, not by a name.
 *
 * A place here is only ever taken by work that has its place in `writes` already, never the other way round, and
 * what runs here is one reading or one writing of the file, which waits for no line at all: so nothing here can
 * be kept waiting without end. Work on a folder (`held`, `quiet`) looks only at `writes`, and still sees each of
 * these saves there, under the name it came by, until it has ended.
 */
const linked = new Serial();

/** A file's own name in `linked`: the disk it is on and its number there, which every name of it gives alike. */
const linkedKey = (there: { dev: number | bigint; ino: number | bigint }) => `${there.dev}:${there.ino}`;

/**
 * One name for a file however it was reached: through a link to its folder, through a link to itself, or in other
 * capitals where the disk does not tell them apart. Two saves of it by two names wait on each other as two by one do.
 */
export function fileKey(full: string): string {
	// The nearest part of the path that is there has a real name; what is not there yet keeps the name it was given.
	// So a file in a folder still to be made is known by one name before the folder is made and after.
	const rest: string[] = [];
	let there = resolve(full);
	while (!existsSync(there) && dirname(there) !== there) {
		rest.unshift(basename(there));
		there = dirname(there);
	}
	let key = full;
	try {
		key = join(realPathByName(there), ...rest);
	} catch {
		// What has no real name to be asked for keeps the name it was given.
	}
	// The first part that is not there may be a link to a file still to be made. A save through it makes that file
	// (`landing`), so it is that file's name the save waits under, with a save of the file by its own name.
	if (rest.length) {
		try {
			if (lstatSync(join(there, rest[0]!)).isSymbolicLink()) key = resolveRealPath(resolve(full));
		} catch {
			// Nothing of that name, or a link that leads round to itself: the name it was given.
		}
	}
	return process.platform === "win32" || process.platform === "darwin" ? key.toLowerCase() : key;
}

/** True for a folder that is there. */
const isFolder = (full: string) => {
	try {
		return statSync(full).isDirectory();
	} catch {
		return false;
	}
};

const SEARCH_MAX_BYTES = 4 * 1024 * 1024;
/** Up to this size a file is read whole at once; of a larger one the start is looked at first, for whether it is text. */
const SEARCH_ONE_READ = 256 * 1024;
/** Default safety time budget (ms) for a workspace search scan. */
const SEARCH_TIMEOUT_MS = 5000;
/** The largest picture that is sent to the window to be shown. */
const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/**
 * The largest text that is read to be opened. 20 MB is the most the app takes anywhere else (a file dropped on the
 * Explorer, an import, an export, a picture), so what was put into a workspace through the app can be opened in
 * it; it is the size from which the editor itself stops colouring and checking a file; and it leaves room, in the
 * 32 MB the browser host carries in one message, for what JSON adds to a text.
 */
export const READ_MAX_BYTES = 20 * 1024 * 1024;

/** What of this process's own writes the watchers do not tell of, in milliseconds after them. */
const OWN_WRITE_QUIET_MS = 1500;
/** Paths (normalized via fileKey) this process wrote recently, and what stood there then; shared across roots so nested watchers suppress self-writes. */
const sharedOwnWrites = new Map<string, { at: number; left: string }>();

/** What tells the file at a path from what else may come to stand there. */
function standsAt(full: string): string {
	try {
		const now = statSync(full);
		return now.isDirectory() ? "folder" : `${now.ino} ${now.size} ${now.mtimeMs}`;
	} catch {
		return "";
	}
}

/** Called before this process writes a file, and once more when it has. */
export function markProcessOwnWrite(full: string) {
	const now = Date.now();
	for (const [k, { at }] of sharedOwnWrites) {
		if (now - at > OWN_WRITE_TTL_MS) sharedOwnWrites.delete(k);
	}
	sharedOwnWrites.set(fileKey(full), { at: now, left: standsAt(full) });
}

/**
 * Runs `work` while holding serialized write locks on every path in `paths` (and waiting for
 * in-flight saves inside any directory among `paths` to go quiet), shared across all roots.
 */
export async function heldAcrossPaths<T>(paths: string[], work: () => Promise<T> | T, labelRoot?: string): Promise<T> {
	const quiet = async <R>(folders: string[], own: string[], fn: () => Promise<R> | R): Promise<R> => {
		const inside = folders.map((folder) => withSep(fileKey(folder)));
		const until = Date.now() + WorkspaceFiles.quietMs;
		for (;;) {
			const pending = writes.pending((other) => !own.includes(other) && inside.some((folder) => other.startsWith(folder)));
			if (!pending.length) return fn();
			const left = until - Date.now();
			if (left <= 0) {
				const names = folders.map((folder) => (labelRoot ? relative(labelRoot, folder) || basename(folder) : basename(folder))).join(", ");
				throw new Error(`${names} is being saved into without a pause, so nothing was done to it. Try again in a moment.`);
			}
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([Promise.all(pending), new Promise<void>((resolve) => (timer = setTimeout(resolve, left)))]);
			clearTimeout(timer);
		}
	};
	const folders = paths.filter(isFolder);
	const keys = [...new Set(paths.map(fileKey))];
	if (folders.length) await quiet(folders, keys, () => undefined);
	let letGo!: () => void;
	const done = new Promise<void>((resolve) => (letGo = resolve));
	const taken = keys.map((key) => new Promise<void>((got) => void writes.run(key, () => (got(), done))));
	try {
		await Promise.all(taken);
		return await (folders.length ? quiet(folders, keys, work) : work());
	} finally {
		letGo();
	}
}

export function shouldIgnoreWatchEvent(event: string, rel: string): boolean {
	// The `.git` folder itself appearing or going (git init, a clone, a repository removed) is told of, so
	// that source control asks git again; what changes inside it is not.
	const repository = event === "rename" && rel === ".git";
	return !repository && (rel.split(/[\\/]/).some((part) => SKIP.has(part)) || rel.endsWith(TMP_SUFFIX) || WINDOWS_REPLACES.test(rel));
}

/**
 * Whether a change below a `.git` folder says that git has something else to tell: what is staged, where it stands, a
 * merge under way, its branches and tags. Not its objects, its logs, or the locks it holds while it works, but for that of
 * `HEAD`: beside a branch that moves, as in a commit, it is all that changes in that folder itself.
 */
export function isGitState(rel: string): boolean {
	const parts = rel.split(/[\\/]/);
	const at = parts.lastIndexOf(".git");
	return at >= 0 && isGitStateFile(parts.slice(at + 1).join("/"));
}

const isGitStateFile = (name: string) => name === "HEAD.lock" || /^(index|[A-Z_]*HEAD|packed-refs|refs\/.+|rebase-(merge|apply)(\/.*)?)$/.test(name) && !name.endsWith(".lock");

const attempt = <T>(step: () => T): T | undefined => {
	try {
		return step();
	} catch {
		return undefined;
	}
};

/** Which folder stands at a path, whatever its name: "" where there is none. */
function whichFolder(path: string): string {
	const at = statSync(path, { bigint: true, throwIfNoEntry: false });
	return at?.isDirectory() ? `${at.dev} ${at.ino}` : "";
}

/**
 * The way that a path leads by, one part after the other: each link that is met on it, by where it stands, and the place
 * it ends at. The links on the way that a link leads by are met too, for each of them decides where the path ends.
 */
function wayOf(path: string): { links: string[]; end: string } {
	const links: string[] = [];
	const { root } = parse(path);
	const partsOf = (rest: string) => rest.split(sep === "\\" ? /[\\/]+/ : /\/+/).filter(Boolean);
	let end = root;
	for (let ahead = partsOf(path.slice(root.length)); ahead.length; ) {
		const [part, ...rest] = ahead;
		const at = join(end, part!);
		// As the system does it: the way up is from where the link has led, and not from its name.
		if (part === ".." || part === "." || !lstatSync(at).isSymbolicLink()) {
			end = at;
			ahead = rest;
			continue;
		}
		links.push(at);
		if (links.length > MAX_SYMLINK_DEPTH) throw new Error(`too many links: ${path}`);
		const to = readlinkSync(at);
		if (isAbsolute(to)) end = parse(resolve(end, to)).root;
		ahead = [...partsOf(isAbsolute(to) ? resolve(end, to).slice(end.length) : to), ...rest];
	}
	return { links, end };
}

/** The system's reason for not telling of a folder. "No space left on device" is how Linux says that no watch is left, and it reads as if the disk were full. */
function whyNotWatched(e: unknown): string {
	const { code, message } = (e ?? {}) as { code?: string; message?: string };
	if (code === "ENOSPC") return "no file watch is left. How many one user may have is set by fs.inotify.max_user_watches.";
	if (code === "EMFILE" && process.platform === "linux") return "no file watcher is left. How many one user may have is set by fs.inotify.max_user_instances.";
	return (message ?? String(e)).replace(/, watch( '.*')?$/, "").replace(/\.?$/, ".");
}

/** The folder git keeps its own files in, where it is not below `root`: of a folder inside a repository, or of a worktree. */
export function gitFolderOutside(root: string): string | null {
	for (let dir = root; ; dir = dirname(dir)) {
		const at = join(dir, ".git");
		const found = statSync(at, { throwIfNoEntry: false });
		if (found?.isDirectory()) return dir === root ? null : at;
		if (found?.isFile()) {
			const named = /^gitdir: (.+)$/m.exec(readFileSync(at, "utf8"))?.[1]?.trim();
			return named ? resolve(dir, named) : null;
		}
		if (dirname(dir) === dir) return null;
	}
}

/**
 * Whether a file of git's is another one than when it was last told of. The system tells of one change several times, on
 * Windows also a good while later, and each time git would be asked again. Of the lock on `HEAD` every word counts: it is gone
 * by then. For the stashes the list of them is looked at: the file that is told of may be the same, or packed away.
 */
export function gitNews(): (folder: string, name: string) => boolean {
	const seen = new Map<string, string>();
	return (folder, name) => {
		if (name === "HEAD.lock") return true;
		const at = join(folder, name === "refs/stash" ? "logs/refs/stash" : name);
		const now = standsAt(at);
		if (seen.get(at) === now) return false;
		seen.set(at, now);
		return true;
	};
}

/** The folder with what all worktrees of a repository have in common, by the one git keeps for one of them. */
function gitFolderShared(at: string): string {
	const named = attempt(() => readFileSync(join(at, "commondir"), "utf8").trim());
	return named ? resolve(at, named) : at;
}

export class WorkspaceFiles {
	readonly root: string;
	private _realRoot: string;
	/** The links on the way to the folder when it was opened, those that a link leads by among them. They are followed, and no link that stands there since. */
	private readonly links: string[];
	private watcher?: FSWatcher;
	private _unwatched?: string;
	/** Which folder stood here when it was looked at last: another one may be put in its place. None yet, before the first look. */
	private known?: string;
	/** The watch ended by itself: the folder it was for is no more, though the next one may have the number of that one. */
	private ended = false;
	/** Each file with its times and its size as it was looked at last, from when the system does not tell of all. */
	private seen?: Map<string, string>;
	private looking?: Promise<void>;
	private onUnwatched?: () => void;
	private gitWatchers: FSWatcher[] = [];
	private gitTimer?: ReturnType<typeof setTimeout>;
	private watchTimer?: ReturnType<typeof setTimeout>;
	private watchPending = new Set<string>();
	/** What came, went or got another name since what is pending was last told of. */
	private renamed = new Set<string>();
	private askedAgain = new Map<string, ReturnType<typeof setTimeout>>();
	/** How long work on a folder waits for the saves inside it to stop coming, in milliseconds. */
	static quietMs = 10_000;
	/** Safety time budget (ms) for `search()` across workspace files. */
	static searchTimeoutMs = SEARCH_TIMEOUT_MS;
	/** Coalesce window (ms) for deduplicating burst OS watcher events per path. */
	static watchCoalesceMs = 30;
	/** How long after an event for a file that was just saved it is looked at once more, in milliseconds. */
	static askAgainMs = 200;
	/** How the system is asked to tell of changes. Here so that a test can have it refuse, as Linux does with no watch left. */
	static watchWith: typeof watch = watch;
	/** How a folder is moved: the system's rename, once. Here so that a test can make it fail as Windows does. */
	static moveFolder: (from: string, to: string) => void = renameSync;

	constructor(root: string) {
		this.root = resolve(root);
		if (!statSync(this.root).isDirectory()) throw new Error(`not a folder: ${root}`);
		// A way that cannot be told is followed by nobody: no link is known then.
		this.links = attempt(() => wayOf(this.root).links) ?? [];
		this._realRoot = realpathSync.native(this.root);
	}

	/** Where the folder is. Everything that is read or written has to lie in it. Another one only after `follow()`. */
	get realRoot(): string {
		return this._realRoot;
	}

	/**
	 * Where the folder is now. A link that the folder was opened by may lead elsewhere since, and that is the folder that was
	 * asked for. A link that somebody has put in the place of a folder is not followed, wherever on the way it stands: whoever
	 * can write in the project would lead the app out of it.
	 */
	private leads(): string {
		const now = attempt(() => {
			const { links, end } = wayOf(this.root);
			if (!links.every((link) => this.links.includes(link))) return;
			const real = realpathSync.native(end);
			// The system has to come to the same place by itself, after the way was looked at.
			return realpathSync.native(this.root) === real && wayOf(real).links.length === 0 ? real : undefined;
		});
		return now === undefined || this.isHere(now) ? this._realRoot : now;
	}

	private isHere(real: string): boolean {
		const fold = folding(this.root);
		return fold(real) === fold(this._realRoot);
	}

	/** Whether the folder's own path leads elsewhere than to where everything is held to. What goes by the path alone, as git does, has no business there. */
	get astray(): boolean {
		const now = attempt(() => realpathSync.native(this.root));
		return now !== undefined && !this.isHere(now);
	}

	/** Whether the folder is another place now than the one everything is held to (`realRoot`). */
	get turned(): boolean {
		return this.leads() !== this._realRoot;
	}

	/** Holds everything to where the folder is now. */
	follow() {
		this._realRoot = this.leads();
	}

	inside(path: string): string {
		const full = resolve(path);
		// Without case where this folder's names fold: the usual on Windows and macOS, but asked of the folder
		// (`foldsCase`), since on a case-sensitive volume a sibling whose name differs only by case is another folder.
		const fold = folding(this.root);
		const fullF = fold(full);
		const rootF = fold(this.root);
		if (fullF !== rootF && !fullF.startsWith(withSep(rootF))) {
			throw new Error(`outside the workspace: ${path}`);
		}
		// Resolve real path through symlinks (including dangling symlinks and non-existent descendants).
		const resolvedReal = resolveRealPath(full, path);
		const realF = fold(resolvedReal);
		const realRootF = fold(this.realRoot);
		if (realF !== realRootF && !realF.startsWith(withSep(realRootF))) {
			throw new Error(`outside the workspace: ${path}`);
		}
		return full;
	}

	list(dir: string): Entry[] {
		const full = this.inside(dir);
		const out: Entry[] = [];
		const caseInsensitive = process.platform === "win32" || foldsCase(this.root);
		for (const d of readdirSync(full, { withFileTypes: true })) {
			if (isDotGitSegment(d.name, process.platform, caseInsensitive) || SKIP.has(d.name) || d.name.endsWith(TMP_SUFFIX)) continue;
			if (!d.isDirectory() && !d.isFile()) continue;
			const path = join(full, d.name);
			if (d.isDirectory()) {
				out.push({ name: d.name, path, kind: "dir", size: 0 });
			} else {
				try {
					out.push({ name: d.name, path, kind: "file", size: statSync(path).size });
				} catch {
					// File vanished between readdir and stat.
				}
			}
		}
		return out.sort((a, b) => (a.kind === b.kind ? byName(a.name, b.name) : a.kind === "dir" ? -1 : 1));
	}

	/**
	 * A file's text, read as what the file is written in. A picture, or other bytes that are not text, is not read
	 * as text: it comes back with no text, and says what it is.
	 */
	async read(path: string, check?: () => void): Promise<FileText> {
		check?.();
		const full = this.inside(path);
		if (isGitMetadataPath(this.root, this.realRoot, full)) {
			throw new Error("cannot read Git repository metadata (.git)");
		}
		try {
			const st = statSync(full);
			if (!st.isFile()) {
				const err = new Error(`${relative(this.root, full)} is not a file`) as NodeJS.ErrnoException;
				if (st.isDirectory()) err.code = "EISDIR";
				throw err;
			}
			const mtime = st.mtimeMs;
			const image = imageType(full);
			if (image) return { path: full, text: "", mtime, binary: { size: st.size, image } };
			const file = Bun.file(full);
			const sniff = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
			check?.();
			if (isGitMetadataPath(this.root, this.realRoot, full)) {
				throw new Error("cannot read Git repository metadata (.git)");
			}
			if (looksBinary(sniff, true)) return { path: full, text: "", mtime, binary: { size: st.size } };
			// Asked of the file's size before any more of it is read: a text of gigabytes (a dump, a log) was read whole
			// into memory and handed to the window, which could not hold it either.
			if (st.size > READ_MAX_BYTES) {
				const err = new Error(`${relative(this.root, full)} is ${sizeText(st.size)}: too large to open here (the most is ${sizeText(READ_MAX_BYTES)}).`) as NodeJS.ErrnoException;
				err.code = "EFBIG";
				throw err;
			}
			const bytes = st.size <= SNIFF_BYTES && sniff.length === st.size ? sniff : new Uint8Array(await file.arrayBuffer());
			check?.();
			if (isGitMetadataPath(this.root, this.realRoot, full)) {
				throw new Error("cannot read Git repository metadata (.git)");
			}
			const { text, encoding } = decode(bytes);
			return { path: full, text, mtime, encoding };
		} catch (e: any) {
			this.endsHere();
			// What the file system says is left as it says it; what the reading found names the file.
			throw e instanceof Error && !("code" in e) ? new Error(`${relative(this.root, full)}: ${e.message}`) : e;
		}
	}

	/**
	 * Writes through a temporary file, so a crash never leaves half a script (but for a file with other names, and
	 * never over a read-only one: `atomicWriteFile`). A file is written in what it is
	 * written in now, mark and all; a new file in UTF-8. Writes of one file go one after another, in the order
	 * they were asked for: asked for at once (Ctrl+S twice), they used to share the temporary file, and one failed
	 * or the file was left with the older text.
	 */
	async write(path: string, text: string, asText = false, encoding?: string, check?: () => void) {
		const full = this.inside(path);
		return writes.run(fileKey(full), () => {
			check?.();
			return this.writeNow(full, text, asText, encoding, check);
		});
	}

	/**
	 * Atomic serialized binary write inside the workspace (used for `.docx` exports and extracted images).
	 */
	async writeBytes(path: string, bytes: Uint8Array, check?: () => void): Promise<{ path: string; size: number; mtime: number }> {
		const full = this.inside(path);
		return writes.run(fileKey(full), async () => {
			check?.();
			this.inside(full);
			await this.atomicWriteFile(full, bytes, undefined, check);
			return { path: full, size: bytes.byteLength, mtime: statSync(full).mtimeMs };
		});
	}

	/**
	 * Work on one file that no save of it runs beside, and that the saves asked for after it wait for: reading it
	 * and writing it as one step (a replace across files), renaming it, throwing it away. The work is given the
	 * write itself: `write` here would wait for the work it is part of.
	 */
	async alone<T>(
		path: string,
		work: (write: (text: string, asText?: boolean, encoding?: string) => Promise<{ mtime: number }>) => Promise<T> | T,
		check?: () => void,
	): Promise<T> {
		const full = this.inside(path);
		return this.held([full], () => {
			check?.();
			return work((text, asText = false, encoding) => {
				// Re-verify writability/confinement/closed state right before disk write (no TOCTOU across awaits, C3-D2).
				check?.();
				return this.writeNow(full, text, asText, encoding, check);
			});
		});
	}

	/**
	 * Work that has each of these files to itself: no save of any of them runs beside it, and the saves asked for
	 * after it wait. Taken in one order whatever order they are named in, so that two such pieces of work on the
	 * same two files never each wait for the other. A folder among them is waited for first: nothing in it is being
	 * saved when the work starts (moved or thrown away in the middle of a save inside it, the folder would have come
	 * back with that one file in it).
	 */
	private held<T>(paths: string[], work: () => Promise<T> | T): Promise<T> {
		return heldAcrossPaths(paths, work, this.root);
	}

	private markOwnWrite(full: string) {
		markProcessOwnWrite(full);
	}

	/**
	 * Where a write of `full` lands: the file itself, or for a link the file it leads to, there yet or not. The
	 * temporary file renamed over the link's own name left a plain file where the link was, and the file the link
	 * named kept the old text. What the link leads to is looked up here and held to the folder here, so that the
	 * place written is the place that was checked.
	 */
	private landing(full: string): string {
		try {
			if (!lstatSync(full).isSymbolicLink()) return full;
		} catch (e: any) {
			if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") throw e;
			return full;
		}
		const real = resolveRealPath(full);
		const fold = folding(this.root);
		if (!fold(real).startsWith(withSep(fold(this.realRoot)))) throw new Error(`outside the workspace: ${full}`);
		return real;
	}

	private async atomicWriteFile(named: string, bytes: Uint8Array, mode?: number, check?: () => void) {
		check?.();
		this.inside(named);
		if (isGitMetadataPath(this.root, this.realRoot, named)) {
			throw new Error("cannot write Git repository metadata (.git)");
		}
		const full = this.landing(named);
		mkdirSync(dirname(full), { recursive: true });
		let there: ReturnType<typeof lstatSync> | undefined;
		try {
			there = lstatSync(full);
		} catch (e: any) {
			if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") throw e;
		}
		if (there?.isFile()) {
			// A file this user may not write is not written. The temporary file renamed over its name asks the folder
			// and not the file, so a file made read-only on purpose was replaced without a word. Its permissions are
			// the user's to change, not this program's.
			let writable = true;
			try {
				accessSync(full, constants.W_OK);
			} catch (e: any) {
				writable = !(e?.code === "EACCES" || e?.code === "EPERM" || e?.code === "EROFS");
			}
			if (!writable) throw new Error(`${relative(this.root, named)} is read-only: it is not written over from here. Make the file writable, then save again.`);
			// A file with other names (hard links) is written where it is: the temporary file renamed over this name
			// gave the name a file of its own, and the other names kept the old text. What is given up for that is the
			// rename's all-or-nothing: a crash or a full disk part of the way leaves the file cut short under every name,
			// and a reader in that moment sees it so.
			if (there.nlink > 1) {
				// One such write of the file at a time, by whatever names they come (`linked`): the line a save stands
				// in is its name's, and two names of one file are two lines.
				await linked.run(linkedKey(there), async () => {
					check?.();
					// Open without O_TRUNC so a failing post-open `check?.()` never truncates hard-linked files to 0 bytes (C3-P3-D1).
					const fh = await open(full, process.platform === "win32" ? "r+" : constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0)).catch((e) => {
						throw heldElsewhere(e) ? heldError(heldNote(relative(this.root, named), "saved"), e) : e;
					});
					try {
						check?.();
						this.markOwnWrite(full);
						await fh.truncate(0);
						let written = 0;
						while (written < bytes.byteLength) {
							const res = await fh.write(bytes, written, bytes.byteLength - written, written);
							if (res.bytesWritten <= 0) throw new Error(`short write to ${relative(this.root, named)}`);
							written += res.bytesWritten;
						}
					} finally {
						await fh.close();
					}
					this.markOwnWrite(full);
				});
				return;
			}
		}
		// A short name of its own, not the file's name with more after it: a name near the 255 bytes a file system
		// allows could be created and then never saved, since its temporary file's name was longer than any name may
		// be. Still told by what it ends with, which is what the listings and the watcher leave out.
		const temp = join(dirname(full), `.${process.pid}.${randomBytes(6).toString("hex")}${TMP_SUFFIX}`);
		const flags =
			process.platform === "win32"
				? "wx"
				: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
		let created = false;
		try {
			const fh = await open(temp, flags, 0o666).catch((e: any) => {
				// A folder that takes no new file takes no temporary one. What the system says of that names the
				// temporary file, which nobody asked to save and no listing shows: the file that was to be saved is
				// named here, and what stands in the way of it.
				if (e?.code !== "EACCES" && e?.code !== "EPERM" && e?.code !== "EROFS") throw e;
				// The folder is named too: through a link it is another than the one the file is named in (and is then
				// known by its real name, as the workspace's own folder has to be to say where in it that is).
				const folder = dirname(full);
				const within = relative(full === named ? this.root : this.realRoot, folder);
				throw new Error(`${relative(this.root, named)} cannot be saved: the folder ${within || basename(folder)} does not take new files, and a save is written to a new file first. Make the folder writable, then save again.`);
			});
			created = true;
			try {
				await fh.writeFile(bytes);
			} finally {
				await fh.close();
			}
			if (mode !== undefined) {
				try {
					chmodSync(temp, mode);
				} catch {
					// A system that keeps no such thing has nothing to carry over.
				}
			}
			// Re-verify writability/confinement/closed state right before committing rename (C3-P2-D3).
			check?.();
			this.markOwnWrite(full);
			await saveReplacing(temp, full).catch((e) => {
				throw heldElsewhere(e) ? heldError(heldNote(relative(this.root, named), "saved"), e) : e;
			});
			created = false;
			this.markOwnWrite(full);
		} catch (e) {
			if (created) {
				try {
					rmSync(temp, { force: true });
				} catch {
					// Best-effort cleanup of temp file.
				}
			}
			throw e;
		}
	}

	private async writeNow(full: string, text: string, asText: boolean, wanted?: string, check?: () => void) {
		// Re-check containment & `.git` metadata refusal inside the serialized lock before reading disk bytes (D7/P3).
		check?.();
		this.inside(full);
		if (isGitMetadataPath(this.root, this.realRoot, full)) {
			throw new Error("cannot write Git repository metadata (.git)");
		}
		// A picture by its name is never text, even if the file does not exist yet.
		if (imageType(full)) throw new Error(`${relative(this.root, full)} is not text: it is not written over from here.`);

		let encoding: Encoding = "utf-8";
		let bytesNow: Uint8Array | null = null;
		let prevMode: number | undefined;
		try {
			const st = lstatSync(full);
			if (st.isDirectory()) {
				const err = new Error(`EISDIR: illegal operation on a directory, open '${full}'`) as NodeJS.ErrnoException;
				err.code = "EISDIR";
				throw err;
			}
			// The file itself: for a link, the one it leads to.
			let file = st;
			if (st.isSymbolicLink()) {
				const targetStat = statSync(full);
				if (targetStat.isDirectory()) {
					const err = new Error(`EISDIR: illegal operation on a directory, open '${full}'`) as NodeJS.ErrnoException;
					err.code = "EISDIR";
					throw err;
				}
				prevMode = targetStat.mode;
				file = targetStat;
			} else {
				prevMode = st.mode;
			}
			// A file with other names is read between two writes of it and not in the middle of one (`linked`). A
			// save by another of its names empties the file before it fills it: read just then it had no mark and no
			// bytes to tell its encoding by, and this save wrote a UTF-16 file back as plain UTF-8.
			const whole = async () => new Uint8Array(await Bun.file(full).arrayBuffer());
			bytesNow = await (file.nlink > 1 ? linked.run(linkedKey(file), whole) : whole());
		} catch (e: any) {
			if (e?.code !== "ENOENT") throw e;
			// ENOENT: new file, write as UTF-8.
		}
		// Re-verify writability/confinement/closed state after awaiting existing bytes on disk (C3-P2-D3).
		check?.();
		// What is read as bytes has no text here, and text written over it would be the end of it.
		// Other bytes are let be, unless what is written is known to be the file's own text
		// (a zero byte typed into it, and saved, makes it look like bytes from then on).
		if (bytesNow && looksBinary(bytesNow) && !asText) {
			throw new Error(`${relative(this.root, full)} is not text: it is not written over from here.`);
		}
		// In the encoding the text was read in, where the editor says which: VS Code keeps a file's too. Worked out
		// again from the bytes on disk, a Windows-1252 file that a save had left plain ASCII was written as UTF-8 at
		// the next, its "µ" two bytes, while the editor still said Windows-1252.
		if (isEncoding(wanted)) encoding = wanted;
		else if (bytesNow) encoding = encodingOf(bytesNow);
		let bytes: Uint8Array;
		try {
			bytes = encode(text, encoding);
		} catch (e: any) {
			throw new Error(`${relative(this.root, full)}: ${e?.message ?? e}`);
		}
		await this.atomicWriteFile(full, bytes, prevMode, check);
		return { mtime: statSync(full).mtimeMs, encoding, ...(bytesNow ? {} : { made: true as const }) };
	}

	async create(path: string, kind: "file" | "dir", check?: () => void) {
		const full = this.inside(path);
		if (isGitMetadataPath(this.root, this.realRoot, full)) {
			throw new Error("cannot create Git repository metadata (.git)");
		}
		await writes.run(fileKey(full), async () => {
			check?.();
			this.inside(full);
			if (isGitMetadataPath(this.root, this.realRoot, full)) {
				throw new Error("cannot create Git repository metadata (.git)");
			}
			let exists = false;
			try {
				lstatSync(full);
				exists = true;
			} catch (e: any) {
				if (e?.code !== "ENOENT") throw e;
			}
			if (exists) throw new Error(`already exists: ${relative(this.root, full)}`);
			if (kind === "dir") {
				mkdirSync(dirname(full), { recursive: true });
				this.markOwnWrite(full);
				try {
					mkdirSync(full);
				} catch (e: any) {
					if (e?.code === "EEXIST") throw new Error(`already exists: ${relative(this.root, full)}`);
					throw e;
				}
				this.markOwnWrite(full);
			} else {
				mkdirSync(dirname(full), { recursive: true });
				this.markOwnWrite(full);
				try {
					await writeFile(full, "", { flag: "wx" });
				} catch (e: any) {
					if (e?.code === "EEXIST") throw new Error(`already exists: ${relative(this.root, full)}`);
					throw e;
				}
				this.markOwnWrite(full);
			}
		});
	}

	/**
	 * After any save that is under way of the file, or of what has the name it is to take: renamed in the middle of
	 * a save of it, the save would have put the old name back beside the new; renamed onto a name being saved for
	 * the first time, the save would have written the renamed file away.
	 */
	async rename(from: string, to: string, check?: () => void) {
		const source = this.inside(from);
		const target = this.inside(to);
		const rootKey = fileKey(this.root);
		const srcKey = fileKey(source);
		const dstKey = fileKey(target);
		if (srcKey === rootKey || dstKey === rootKey) {
			throw new Error("cannot rename the workspace root");
		}
		if (dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${relative(this.root, source)} cannot be moved into itself`);
		}
		await this.held([source, target], async () => {
			check?.();
			this.inside(source);
			this.inside(target);
			if (isGitMetadataPath(this.root, this.realRoot, source) || isGitMetadataPath(this.root, this.realRoot, target)) {
				throw new Error("cannot rename Git repository metadata (.git)");
			}
			// A change of case alone is a rename of the file onto itself only where the two names are one file. That
			// is asked of the files, not of the platform: on a case-sensitive volume `Report.ssl` and `report.ssl` are
			// two, and renaming one to the other's name without the check below replaced the other.
			let caseOnly = false;
			if (source !== target && source.toLowerCase() === target.toLowerCase()) {
				try {
					const from = lstatSync(source);
					const to = lstatSync(target);
					caseOnly = from.dev === to.dev && from.ino === to.ino;
				} catch {
					// No file of the new name: an ordinary rename.
				}
			}
			if (!caseOnly) {
				let targetExists = false;
				try {
					lstatSync(target);
					targetExists = true;
				} catch (e: any) {
					if (e?.code !== "ENOENT") throw e;
				}
				if (targetExists) throw new Error(`already exists: ${relative(this.root, target)}`);
			}
			// Verify source exists before creating any target parent directories (never leave orphan folders on ENOENT).
			lstatSync(source);
			// A name with a folder in it moves the file there, and the folder is made if it is not there yet.
			mkdirSync(dirname(target), { recursive: true });
			this.markOwnWrite(source);
			this.markOwnWrite(target);
			// A folder is moved in this one turn, with no second try. That nothing in it is being saved was looked at
			// in this turn (`quiet`), and holds only until the turn ends: tried again after a wait, as a file's rename is
			// on Windows, a save asked for in between brought the old folder back with that one file in it, and both
			// the rename and the save said they had been done. A file's own name is held while it is renamed, so its
			// rename can wait and try again.
			if (isFolder(source)) {
				try {
					WorkspaceFiles.moveFolder(source, target);
				} catch (e) {
					throw heldElsewhere(e) ? heldError(heldFolderNote(relative(this.root, source)), e) : e;
				}
			} else
				await renameReplacing(source, target).catch((e) => {
					throw heldElsewhere(e) ? heldError(heldNote(relative(this.root, source), "renamed"), e) : e;
				});
			this.markOwnWrite(source);
			this.markOwnWrite(target);
		});
	}

	/** A picture's bytes, to be shown. Only what is a picture by its name, confined, non-`.git`, and not too large to send. */
	async image(path: string, check?: () => void) {
		check?.();
		const full = this.inside(path);
		if (isGitMetadataPath(this.root, this.realRoot, full)) {
			throw new Error("cannot read Git repository metadata (.git)");
		}
		const type = imageType(full);
		if (!type) throw new Error(`${relative(this.root, full)} is not a picture this can show.`);
		const st = statSync(full);
		if (!st.isFile()) throw new Error(`${relative(this.root, full)} is not a file.`);
		if (st.size > IMAGE_MAX_BYTES) throw new Error(`${relative(this.root, full)} is ${sizeText(st.size)}: too large to show here (the most is ${sizeText(IMAGE_MAX_BYTES)}).`);
		const bytes = Buffer.from(await Bun.file(full).arrayBuffer());
		check?.();
		return { type, base64: bytes.toString("base64") };
	}

	/** Saves a pasted or dropped picture inside the workspace atomically, refusing non-image extensions, `.git`, invalid base64, or oversized payloads. */
	async writeImage(path: string, base64: string, check?: () => void) {
		const full = this.inside(path);
		if (isGitMetadataPath(this.root, this.realRoot, full)) {
			throw new Error("cannot write Git repository metadata (.git)");
		}
		if (!imageType(full)) throw new Error(`${relative(this.root, full)} is not a supported image format.`);
		const maxB64 = Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 4;
		if (base64.length > maxB64 * 2) {
			throw new Error(`${relative(this.root, full)} is too large to save (the most is ${sizeText(IMAGE_MAX_BYTES)}).`);
		}
		const compact = /\s/.test(base64) ? base64.replace(/\s+/g, "") : base64;
		if (!compact.length) {
			throw new Error(`${relative(this.root, full)} image payload is empty.`);
		}
		if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
			throw new Error(`${relative(this.root, full)} image payload is not valid base64.`);
		}
		const pad = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
		const estimated = Math.floor((compact.length * 3) / 4) - pad;
		if (estimated > IMAGE_MAX_BYTES) {
			throw new Error(`${relative(this.root, full)} is ${sizeText(estimated)}: too large to save (the most is ${sizeText(IMAGE_MAX_BYTES)}).`);
		}
		const bytes = Buffer.from(compact, "base64");
		if (!bytes.length) throw new Error(`${relative(this.root, full)} image payload is empty.`);
		if (bytes.length > IMAGE_MAX_BYTES) throw new Error(`${relative(this.root, full)} is ${sizeText(bytes.length)}: too large to save (the most is ${sizeText(IMAGE_MAX_BYTES)}).`);
		return writes.run(fileKey(full), async () => {
			check?.();
			this.inside(full);
			if (isGitMetadataPath(this.root, this.realRoot, full)) {
				throw new Error("cannot write Git repository metadata (.git)");
			}
			await this.atomicWriteFile(full, bytes, undefined, check);
			return { path: full, size: bytes.length };
		});
	}

	/**
	 * A copy of a file, or of a folder and everything in it, under a name nothing has yet. A copy that fails part
	 * of the way is taken away again: nothing was there before it, so nothing is lost by that.
	 */
	async copy(from: string, to: string, check?: () => void) {
		const source = this.inside(from);
		const target = this.inside(to);
		const rootKey = fileKey(this.root);
		const srcKey = fileKey(source);
		const dstKey = fileKey(target);
		if (srcKey === rootKey || dstKey === rootKey) {
			throw new Error("cannot copy the workspace root");
		}
		// A folder copied into itself would be copied into its own copy, without end.
		if (dstKey === srcKey || dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${relative(this.root, source)} cannot be copied into itself`);
		}
		// After a save of the file that is under way, so that the copy is of what was saved; and with the name the
		// copy is to take held too, so that whether it is taken is asked when the copy is made, and what is taken
		// away when a copy fails is only ever what the copy itself put there.
		await this.held([source, target], async () => {
			check?.();
			this.inside(source);
			this.inside(target);
			if (isGitMetadataPath(this.root, this.realRoot, source) || isGitMetadataPath(this.root, this.realRoot, target)) {
				throw new Error("cannot copy Git repository metadata (.git)");
			}
			if (fileKey(source) === rootKey || fileKey(target) === rootKey) {
				throw new Error("cannot copy the workspace root");
			}
			let targetExists = false;
			try {
				lstatSync(target);
				targetExists = true;
			} catch (e: any) {
				if (e?.code !== "ENOENT") throw e;
			}
			if (targetExists) throw new Error(`already exists: ${relative(this.root, target)}`);
			// Verify source exists before creating target parent directories (never leave orphan folders on ENOENT).
			lstatSync(source);
			mkdirSync(dirname(target), { recursive: true });
			this.markOwnWrite(target);
			try {
				await cp(source, target, { recursive: true, errorOnExist: true, force: false });
				this.markOwnWrite(target);
			} catch (e: any) {
				if (e?.code !== "EEXIST" && e?.code !== "ERR_FS_CP_EEXIST") {
					try {
						await rm(target, { recursive: true, force: true });
					} catch {
						// Ignore cleanup errors.
					}
				}
				throw e;
			}
		});
	}

	/**
	 * The files of a folder and of the folders in it. The folder asked for is held to the workspace as every other
	 * path is: `docs`, `src` or another folder of the project may be a link, and one that leads out of the workspace
	 * was listed through, so the Docs panel showed the titles and summaries of documents outside it. A link that
	 * stays inside is followed. Below the folder asked for no link is followed at all (a link is neither a folder
	 * nor a file to the walk), so it cannot go round.
	 */
	*files(dir = this.root): Generator<string> {
		try {
			this.inside(dir);
		} catch {
			return;
		}
		yield* this.walk(dir);
	}

	private *walk(dir: string, includeExcluded = false, skipDirKeys?: ReadonlySet<string>): Generator<string> {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		const caseInsensitive = process.platform === "win32" || foldsCase(this.root);
		// By name, on every system: a disk may give them in any order, and a list that is cut short is cut by it.
		entries.sort((a, b) => byName(a.name, b.name));
		for (const d of entries) {
			if (isDotGitSegment(d.name, process.platform, caseInsensitive) || d.name.endsWith(TMP_SUFFIX)) continue;
			if (!includeExcluded && SKIP.has(d.name)) continue;
			const path = join(dir, d.name);
			if (d.isDirectory()) {
				if (skipDirKeys?.size && skipDirKeys.has(fileKey(path))) continue;
				yield* this.walk(path, includeExcluded, skipDirKeys);
			} else if (d.isFile()) yield path;
		}
	}

	/** A scan's hits alone, for a caller that lists them and has no use for whether the scan ran out of time. */
	async search(query: string, options: SearchOptions): Promise<SearchHit[]> {
		return (await this.searchScan(query, options)).hits;
	}

	/**
	 * The search, and whether its time budget ran out before every file was read. The hits of a scan that timed out
	 * are only those of the files it got to: given back as a bare list they read as all there is, and a replace made
	 * from them left the rest of the workspace as it was without a word.
	 *
	 * `open` is given by the caller that replaces from the hits (the Search panel): the open files with unsaved
	 * changes, as they are in the editor. Each is searched here in place of the file of its name on disk, first and
	 * under the same budget. They used to be searched in the window, with no budget at all: a regular expression
	 * that takes minutes over one line froze the window for as long, and nothing could stop it. With `open`, even
	 * empty, the answer also has `marks`, for each file something was found in a mark of its text as it was searched
	 * (`replaced` holds a replace to it), and a regular expression's hits say where their groups lie. Which open
	 * files are among the files asked for is the caller's to say: every text given is searched.
	 *
	 * The budget is looked at between lines, and for a regular expression between the matches of a line. One match
	 * cannot be cut short: while the expression runs nothing else does, here as anywhere.
	 */
	async searchScan(
		query: string,
		options: SearchOptions,
		open?: readonly OpenText[],
		budget?: { deadline?: number; limit?: number; seenKeys?: Set<string>; folderName?: string; skipOpenScan?: boolean; skipDirKeys?: ReadonlySet<string> },
	): Promise<SearchScan> {
		const marks: Record<string, string> | undefined = open ? {} : undefined;
		let ignored = 0;
		const answer = (hits: SearchHit[], timedOut: boolean): SearchScan => ({ hits, timedOut, ...(marks ? { marks } : {}), ...(ignored ? { ignored } : {}) });
		if (!query) return answer([], false);
		// A text too large to search is searched no more for being open than the file is on disk (`SEARCH_MAX_BYTES`).
		const named = (open ?? []).filter((each) => typeof each?.path === "string");
		const texts = budget?.skipOpenScan ? [] : named.filter((each): each is { path: string; text: string } => typeof each.text === "string" && each.text.length <= SEARCH_MAX_TEXT);
		const noFiles = options.paths !== undefined && options.paths.length === 0;
		if (noFiles && !texts.length) return answer([], false);
		const isRegex = Boolean(options.regex);
		const pattern = open && isRegex ? withGroups(searchPattern(query, options)) : searchPattern(query, options);
		const filter = createMultiRootFileFilter(options.include, options.exclude);
		const normRel = (p: string) => p.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
		const hasPathFilter = options.paths !== undefined;
		const relPathSet = hasPathFilter
			? new Set(options.paths!.filter((p) => !isAbsolute(p)).map((p) => foldPath(normRel(p))))
			: null;
		const absPathSet = hasPathFilter
			? new Set(options.paths!.filter((p) => isAbsolute(p)).map((p) => fileKey(resolve(p))))
			: null;
		// The files that are open with unsaved changes, by canonical key: what is on disk of them is
		// not what the editor shows, and is not read.
		const openKeys = new Set(named.filter((each) => isAbsolute(each.path)).map((each) => fileKey(resolve(each.path))));
		const hits: SearchHit[] = [];
		const unsaved: SearchHit[] = [];
		const deadline = budget?.deadline ?? performance.now() + WorkspaceFiles.searchTimeoutMs;
		const hitLimit = Math.max(0, budget?.limit ?? SEARCH_LIMIT);
		const clock = isRegex ? { until: deadline, late: false } : undefined;
		/** One text's lines, its hits added to `into`. Says why it stopped short: the budget ran out, or the list is full. */
		const scan = (path: string, text: string, into: SearchHit[], maxTotal: number): "time" | "full" | undefined => {
			if (into.length >= maxTotal) return "full";
			const before = into.length;
			try {
				const lines = text.split(/\r?\n/);
				for (let i = 0; i < lines.length; i++) {
					if ((isRegex || (i & 63) === 0) && performance.now() > deadline) return "time";
					const line = lines[i]!;
					if (isRegex && line.length > REGEX_MAX_LINE_LENGTH) continue;
					// The same walk a replace makes over the line: what is listed is what would be replaced.
					for (const match of matchesOn(line, pattern, "", false, maxTotal - into.length, clock)) {
						const { text: excerpt, textOffset } = excerptForMatch(line, match.column, match.length);
						into.push({
							path,
							line: i + 1,
							column: match.column,
							length: match.length,
							text: excerpt,
							...(textOffset > 0 ? { textOffset } : {}),
							...(match.groups ? { groups: match.groups } : {}),
							...(match.named ? { named: match.named } : {}),
						});
						if (into.length >= maxTotal) return "full";
					}
					if (clock?.late) return "time";
				}
				return undefined;
			} finally {
				if (marks && into.length > before) marks[path] = textMark(text);
			}
		};
		// As the window listed them when it searched them itself: after the files on disk, and as many again at most.
		const all = () => (unsaved.length ? [...hits, ...unsaved] : hits);
		for (const each of texts) {
			if (performance.now() > deadline) return answer(all(), true);
			const cut = scan(each.path, each.text, unsaved, SEARCH_LIMIT);
			if (cut === "time") return answer(all(), true);
			if (cut === "full") break;
		}
		if (noFiles || hitLimit <= 0) return answer(all(), false);
		const useExcludes = options.useExcludes !== false;
		const gitignored = useExcludes && !hasPathFilter ? loadGitignoreMatcher(this.root) : null;
		const walkFiles = () => {
			try {
				this.inside(this.root);
			} catch {
				return (function* () {})();
			}
			return this.walk(this.root, !useExcludes, budget?.skipDirKeys);
		};
		const folderPrefix = budget?.folderName ? `${budget.folderName}/` : "";
		for (const path of walkFiles()) {
			if (performance.now() > deadline) return answer(all(), true);
			// Its real name is asked of the disk, which takes as long as reading it: only where something is known by it.
			const key = budget?.seenKeys || absPathSet?.size || openKeys.size ? fileKey(path) : "";
			if (budget?.seenKeys?.has(key)) continue;
			if (imageType(path)) continue;
			const relPath = normRel(relative(this.root, path));
			const prefixedRel = folderPrefix ? `${folderPrefix}${relPath}` : relPath;
			if (hasPathFilter) {
				const matched =
					(absPathSet !== null && absPathSet.has(key)) ||
					(relPathSet !== null &&
						(relPathSet.has(foldPath(relPath)) || (folderPrefix !== "" && relPathSet.has(foldPath(prefixedRel)))));
				if (!matched) continue;
			}
			if (!filter(relPath, folderPrefix ? prefixedRel : undefined)) continue;
			if (gitignored?.(relPath)) {
				ignored++;
				continue;
			}
			budget?.seenKeys?.add(key);
			if (openKeys.size && openKeys.has(key)) continue;
			let bytes: Uint8Array;
			try {
				const st = statSync(path);
				if (!st.isFile() || st.size > SEARCH_MAX_BYTES) continue;
				const file = Bun.file(path);
				// Opened once: opening is most of the time a file takes on Windows. Only a large one is looked into first.
				if (st.size > SEARCH_ONE_READ && looksBinary(new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer()), true)) continue;
				bytes = new Uint8Array(await file.arrayBuffer());
			} catch {
				continue;
			}
			if (looksBinary(bytes.subarray(0, SNIFF_BYTES), true)) continue;
			const text = textIn(bytes);
			if (text.includes("\u0000")) continue;
			const cut = scan(path, text, hits, hitLimit);
			if (cut) return answer(all(), cut === "time");
		}
		return answer(all(), false);
	}

	/**
	 * What a replace holds for one file in a list keyed by path (`linesByPath`, `asSearched`): by the name it was
	 * asked under, by its whole path or by its path in the folder, and where names fold, by any name of the file.
	 */
	private forPath<T>(byPath: Record<string, T>, path: string, full: string): T | undefined {
		const relNorm = relative(this.root, full).replace(/\\/g, "/");
		const direct = byPath[path] ?? byPath[full] ?? byPath[relNorm];
		if (direct !== undefined) return direct;
		// Normalize relative slashes/leading `./` and resolve realpath `fileKey` on ALL platforms (incl. Linux symlinked ancestors, C3-D6).
		const targetKey = fileKey(full);
		const fold = folding(this.root);
		const relNormFolded = fold(relNorm);
		for (const [k, v] of Object.entries(byPath)) {
			const normKey = k.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
			if (normKey === relNorm || fold(normKey) === relNormFolded) return v;
			try {
				if (isAbsolute(k)) {
					if (fileKey(resolve(k)) === targetKey) return v;
				} else {
					if (fileKey(this.inside(resolve(this.root, normKey))) === targetKey) return v;
				}
			} catch {
				// Key refers to another root or non-member path; keep checking.
			}
		}
		return undefined;
	}

	/**
	 * One file as it would be with every match replaced: its text before and after, and how many matches. Null
	 * when it has none, or is a file the search does not look in (too large, or not text).
	 *
	 * With `options.asSearched` the file is held to the text that was searched: where its text now has another
	 * mark, or the file is gone or is no longer text to search, it comes back `changed` with nothing to write. The
	 * lines a replace is allowed on (`linesByPath`) are line numbers of the text that was searched: with a line
	 * added above them since, they named other lines, and a match the user had taken out of the replace was
	 * replaced while the ones kept were left.
	 */
	async replaced(
		path: string,
		query: string,
		replacement: string,
		options: SearchOptions,
	): Promise<{ before: string; after: string; count: number; skippedProtected?: number; invalidJson?: boolean; changed?: boolean } | null> {
		const full = this.inside(path);
		if (!query) return null;
		const held = options.asSearched !== undefined;
		const changed = { before: "", after: "", count: 0, changed: true };
		let size: number;
		try {
			size = statSync(full).size;
		} catch (e: any) {
			if (held && (e?.code === "ENOENT" || e?.code === "ENOTDIR")) return changed;
			throw e;
		}
		if (size > SEARCH_MAX_BYTES) return held ? changed : null;
		const file = await this.read(full);
		if (file.binary || file.text.includes("\u0000")) return held ? changed : null;
		// A file with no mark in a replace that gives marks was not searched: it is left as it is too.
		if (held && this.forPath(options.asSearched!, path, full) !== textMark(file.text)) return changed;

		const listed = options.linesByPath ? this.forPath(options.linesByPath, path, full) : undefined;
		const allowedLines: ReadonlySet<number> | undefined = listed ? new Set(listed) : undefined;

		const isMd = /\.(md|markdown)$/i.test(full);
		const isPlan = /\.plan\.json$/i.test(full);
		const needsSafe = Boolean(options.safeDocs && (isMd || isPlan));

		if (allowedLines || needsSafe) {
			const pattern = searchPattern(query, options);
			const res = replaceSafeInText(file.text, pattern, replacement, Boolean(options.regex), {
				allowedLines,
				isMarkdown: isMd,
				isPlanJson: isPlan,
				safeDocs: Boolean(options.safeDocs),
				preserveCase: Boolean(options.preserveCase),
				maxSamples: 0,
			});
			if (res.invalidJson) {
				return {
					before: file.text,
					after: file.text,
					count: 0,
					invalidJson: true,
					...(res.skippedProtected ? { skippedProtected: res.skippedProtected } : {}),
				};
			}
			if (!res.count) {
				return res.skippedProtected ? { before: file.text, after: file.text, count: 0, skippedProtected: res.skippedProtected } : null;
			}
			return {
				before: file.text,
				after: res.text,
				count: res.count,
				...(res.skippedProtected ? { skippedProtected: res.skippedProtected } : {}),
			};
		}

		const done = replaceIn(file.text, query, replacement, options);
		return done.count ? { before: file.text, after: done.text, count: done.count } : null;
	}

	/** Why the system does not tell of every change in this folder (`onUnwatched` of `watch`), where it does not. */
	get unwatched(): string | undefined {
		return this._unwatched;
	}

	/**
	 * Whether the folder that stood here is gone, or another one stands in its place: by which folder it is and by whether the
	 * watch ended, never by a date. A new date on a folder says that a file was made in it, or nothing at all.
	 */
	get wasReplaced(): boolean {
		return this.known !== undefined && (this.ended || this.known !== whichFolder(this.root) || this.turned);
	}

	/**
	 * Whether there is no folder here now. One that was known is over with that, also where the same one comes back: what was
	 * asked for meanwhile was not there.
	 */
	private endsHere(): boolean {
		if (attempt(() => whichFolder(this.root)) !== "") return false;
		this.ended = Boolean(this.known);
		return true;
	}

	/** The folder that stands here now is the one that is known from here on. */
	know() {
		this.known = whichFolder(this.root);
		this.ended = false;
	}

	/** Whether what changed here has to be looked for. */
	get late(): boolean {
		return this._unwatched !== undefined || this.wasReplaced;
	}

	/** The files that changed since they were looked at last, came or went. All of them, where they never were. */
	async changedSince(): Promise<string[]> {
		await this.looking;
		const before = this.seen ?? new Map<string, string>();
		const now = await this.standing();
		this.seen = now;
		// That it has no watch for a folder the system may be still to say.
		const refused = this._unwatched === undefined && this.refused();
		if (refused) this.notWhole(refused);
		return [...new Set([...before.keys(), ...now.keys()])].filter((path) => before.get(path) !== now.get(path));
	}

	private async standing(): Promise<Map<string, string>> {
		const found = new Map<string, string>();
		const paths = [...this.walk(this.root)];
		for (let i = 0; i < paths.length; i += 100)
			await Promise.all(paths.slice(i, i + 100).map((path) => stat(path).then((at) => found.set(path, `${at.mtimeMs} ${at.ctimeMs} ${at.size}`), () => {})));
		return found;
	}

	/** The folders in which a change is told of: not the skipped ones, and of git's own the one that says where it stands. For the rest of it git is asked each time the window is come back to. */
	private *toldOf(dir = this.root, rel = ""): Generator<string> {
		yield dir;
		// One that cannot be read, or is gone by now, has none.
		const inside = attempt(() => readdirSync(dir, { withFileTypes: true })) ?? [];
		for (const each of inside) {
			const [path, below] = [join(dir, each.name), `${rel}${each.name}/`];
			if (!each.isDirectory()) continue;
			if (each.name === ".git") yield path;
			else if (!shouldIgnoreWatchEvent("change", `${below}x`)) yield* this.toldOf(path, below);
		}
	}

	/** What the system says where it has no watch for a folder that counts. One that is watched already it grants without another. */
	private refused(): unknown {
		for (const dir of this.toldOf())
			try {
				WorkspaceFiles.watchWith(dir, () => {}).on("error", () => {}).close();
			} catch (e) {
				// Not where the folder is gone by now, or is not to be read at all.
				if (/^(ENOSPC|EMFILE)$/.test((e as { code?: string })?.code ?? "")) return e;
			}
	}

	private notWhole(e: unknown) {
		// Of a folder that is gone nothing comes late. When there is one again it is another one (`wasReplaced`).
		if (this.endsHere()) return;
		if (this._unwatched !== undefined) return;
		// Without a watch left the system gives up at the first folder, which may be of git's own store, and names only that.
		if ((e as { code?: string })?.code === "ENOSPC" && !this.refused()) return;
		this._unwatched = whyNotWatched(e);
		if (!this.seen) this.looking = this.standing().then((found) => void (this.seen = found));
		this.onUnwatched?.();
	}

	/**
	 * Tells of each file that changes, and with `onGit` that git has something else to tell, whoever ran it. `onUnwatched`
	 * hears that not every change will be told of (`unwatched` says why). Linux gives out a limited number of watches,
	 * one for each folder within: with too few left some folders are watched, and of the others nothing is heard.
	 */
	watch(onChange: (path: string, folder?: FolderMoved) => void, onGit?: () => void, onUnwatched?: () => void) {
		this.close();
		this.know();
		this.onUnwatched = onUnwatched;
		// One command of git's touches several of its files.
		const gitSoon = () => {
			clearTimeout(this.gitTimer);
			this.gitTimer = setTimeout(() => onGit?.(), 100);
		};
		const gitChanged = gitNews();
		if (onGit) this.watchGitOutside((folder, name) => gitChanged(folder, name) && gitSoon());
		/**
		 * Whether this process wrote the file only just now. What stands there by then may be somebody else's already: a
		 * formatter's, say, that runs on what is saved. In the middle of a save that cannot be told, so it is asked again.
		 */
		const ownJustNow = (path: string): boolean => {
			const key = fileKey(path);
			const own = sharedOwnWrites.get(key);
			if (!own || Date.now() - own.at >= OWN_WRITE_QUIET_MS) return false;
			if (own.left === standsAt(path)) return true;
			clearTimeout(this.askedAgain.get(key));
			this.askedAgain.set(
				key,
				setTimeout(() => {
					this.askedAgain.delete(key);
					if (sharedOwnWrites.get(key)?.left !== standsAt(path)) onChange(path, this.folderMoved(path));
				}, WorkspaceFiles.askAgainMs),
			);
			return true;
		};
		try {
			const watcher = WorkspaceFiles.watchWith(this.root, { recursive: true }, (event, name) => {
				if (this.watcher !== watcher) return;
				if (!name) return;
				const rel = String(name);
				if (onGit && isGitState(rel)) {
					const parts = rel.split(/[\\/]/);
					const at = parts.lastIndexOf(".git") + 1;
					if (gitChanged(join(this.root, ...parts.slice(0, at)), parts.slice(at).join("/"))) gitSoon();
					return;
				}
				if (shouldIgnoreWatchEvent(event, rel)) return;
				const path = join(this.root, rel);
				const own = ownJustNow(path);
				const delay = WorkspaceFiles.watchCoalesceMs;
				if (delay <= 0) {
					if (!own) onChange(path, event === "rename" ? this.folderMoved(path) : undefined);
					return;
				}
				if (event === "rename") this.renamed.add(path);
				if (!own) this.watchPending.add(path);
				if (this.watchTimer !== undefined) return;
				this.watchTimer = setTimeout(() => {
					this.watchTimer = undefined;
					const [batch, renamed] = [[...this.watchPending], new Set(this.renamed)];
					this.watchPending.clear();
					this.renamed.clear();
					/** Whether a folder above it moved as well: what is told of that one is told of all in it. */
					const within = (path: string) => {
						for (let above = dirname(path); above.length > this.root.length; above = dirname(above)) if (renamed.has(above)) return true;
						return false;
					};
					for (const changedPath of batch) {
						if (this.watcher !== watcher) return;
						if (!ownJustNow(changedPath)) onChange(changedPath, renamed.has(changedPath) && !within(changedPath) ? this.folderMoved(changedPath) : undefined);
					}
				}, delay);
			});
			// What is watched of it goes on being told of.
			watcher.on("error", (e) => {
				if (this.watcher === watcher) this.notWhole(e);
			});
			watcher.on("close", () => {
				if (this.watcher === watcher) this.ended = true;
			});
			this.watcher = watcher;
		} catch (e) {
			this.notWhole(e);
		}
	}

	/**
	 * What stands at a path that came, went or got another name, where that is a folder or nothing any more. Of what was in it
	 * the system says nothing by itself, and Windows not of what is in it now either. A link counts as nothing: the language
	 * server would read the scripts that it leads to, wherever they are.
	 */
	private folderMoved(path: string): FolderMoved | undefined {
		if (basename(path) === ".git") return;
		const here = attempt(() => lstatSync(path));
		if (here && !here.isDirectory() && !here.isSymbolicLink()) return;
		if (!here?.isDirectory()) return { here: false, scripts: false };
		for (const file of this.files(path)) if (languageFor(file) === "ssl") return { here: true, scripts: true };
		return { here: true, scripts: false };
	}

	private watchGitOutside(changed: (folder: string, name: string) => void) {
		try {
			const at = gitFolderOutside(this.root);
			if (!at) return;
			const tellOf = (folder: string, below: string, counts: (name: string) => boolean) => {
				const watcher = watch(join(folder, below), (_event, name) => {
					if (this.gitWatchers.includes(watcher) && name && counts(String(name))) changed(folder, below + String(name).replaceAll("\\", "/"));
				});
				watcher.on("error", () => {});
				this.gitWatchers.push(watcher);
			};
			tellOf(at, "", isGitStateFile);
			// The stashes are the whole repository's, also in a worktree. Whichever is dropped, git writes this one file anew.
			tellOf(gitFolderShared(at), "refs/", (name) => name === "stash");
		} catch {
			// Not to be watched: coming back to the window asks git again.
		}
	}

	close() {
		clearTimeout(this.gitTimer);
		for (const watcher of this.gitWatchers.splice(0)) watcher.close();
		if (this.watchTimer !== undefined) {
			clearTimeout(this.watchTimer);
			this.watchTimer = undefined;
		}
		this.watchPending.clear();
		this.renamed.clear();
		for (const timer of this.askedAgain.values()) clearTimeout(timer);
		this.askedAgain.clear();
		// It says that it is closed, and that is not its end by itself.
		const watcher = this.watcher;
		this.watcher = undefined;
		watcher?.close();
		this._unwatched = undefined;
	}
}
