// What git knows of the workspace, asked of the user's own git: what has
// changed, a file as it was, the steps of making a commit, and fetch, pull
// and push when they are asked for (ADR 0022). A commit that is on a remote
// is never rewritten, and nothing is ever forced.
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Subprocess } from "bun";
import { hasConflictMarks, isListOfChanges, namesSaid, newKeys, parseStatus, stashName, type Change, type GitFile, type GitStatus, type GitStep } from "../shared/gitStatus";
import { aboveSaid, cameIn, commits, fetchSaid, inTheWay, lastCommitProblem, remoteTrouble, withoutSecrets, type GitRemoteResult, type LastCommit, type RefsSeen, type RemoteOptions } from "../shared/gitRemote";
import type { GitActionResult, GitBaseOf, GitBlameLine, GitBranchesResult, GitBranchInfo, GitCommit, GitGraphCommit, GitMergeHow, GitMergeResult, GitOwnChanges, GitSides, GitStashAction, GitStashOptions, GitStashResult, StageParts, TicketGitCommit } from "../shared/protocol";
import { takesBack, type FilesSince } from "../shared/filesSince";
import { sameLines, turned, withChanges } from "../shared/stageParts";
import { decode, encode, encodingOf, looksBinary, type Encoding } from "./encoding";

/** Given no keyboard; now and then a text to read. */
type GitProc = Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;
type Ran = { code: number; out: Uint8Array; err: string; truncated?: boolean };
type RunOptions = { stdin?: Uint8Array; timeoutMs?: number; maxStdoutBytes?: number; cwd?: string; /** An index of its own, in place of the repository's. */ index?: string; guard?: () => void };

/** As many paths as one git command is given. */
const BATCH = 100;
const DEFAULT_TIMEOUT_MS = 30_000;
const COMMIT_TIMEOUT_MS = 120_000;
/** A step over the network: long enough for a sign-in window to be answered and a first fetch to come in. */
const REMOTE_TIMEOUT_MS = 300_000;
const MAX_STDOUT_BYTES = 20 * 1024 * 1024;
const MAX_STDERR_BYTES = 1 * 1024 * 1024;
const MAX_SYMLINK_DEPTH = 40;
/** Of so many branches here that follow none it is asked whether the remote's one of their name has gone on. */
const LOOSE_BRANCHES = 20;
const GIT_NO_ANSWER = "Git gave no answer about this branch. Try again.";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** What `LC_ALL` sets besides the language of messages. */
const LOCALE_CATEGORIES = ["LC_CTYPE", "LC_COLLATE", "LC_NUMERIC", "LC_TIME", "LC_MONETARY"];

/**
 * The environment git is run in: the user's own, with git's messages in English whatever language is the
 * user's, and nothing asked at the terminal. What git says is read here ("No local changes to save", "unknown
 * option"), and a git that spoke German said "Keine lokalen Änderungen zum Speichern": a stash that saved
 * nothing was reported as saved. Only the language of messages is fixed (`LC_MESSAGES=C`). The character set
 * stays the user's, for git and for what git starts, such as the checks a repository runs on a commit;
 * `LC_ALL=C` would take that from them too. `LC_ALL` stands above `LC_MESSAGES`, so one that is set is taken
 * apart into what else it stood for. `LANGUAGE` is gettext's own list of languages, and stands above them all.
 */
export function gitEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = { ...env, GIT_TERMINAL_PROMPT: "0" };
	if (out.LC_ALL) for (const category of LOCALE_CATEGORIES) out[category] = out.LC_ALL;
	delete out.LC_ALL;
	delete out.LANGUAGE;
	out.LC_MESSAGES = "C";
	return out;
}

/**
 * A changed file as the status lists it. `repository` marks an entry that is no file: a folder with a git
 * repository of its own, which git here does not look into (it names it with a slash at its end, and lists
 * nothing of what is in it). It came out as one new file among the others, and letting that "file" go sent the
 * whole folder, with its own history, to the trash.
 */
export type GitEntry = GitFile & { repository?: true };

/** On Windows, git hooks and child helpers outlive bare `proc.kill()`; `taskkill /T /F` ends the tree. */
export function gitTreeKillCommand(pid: number | undefined, platform: string = process.platform): string[] | null {
	if (platform !== "win32" || !pid || pid <= 0) return null;
	return ["taskkill", "/T", "/F", "/PID", String(pid)];
}

function isGitProcEnded(proc: GitProc): boolean {
	return proc.exitCode !== null || proc.signalCode !== null;
}

/** Terminates a git child process with Windows tree-kill (`taskkill /T /F`) and POSIX `SIGKILL` escalation. */
function terminateGitProc(proc: GitProc, force = false, graceMs = 450): void {
	if (isGitProcEnded(proc)) return;
	const winCmd = gitTreeKillCommand(proc.pid);
	if (winCmd) {
		try {
			const res = Bun.spawnSync(winCmd, { stdout: "ignore", stderr: "ignore" });
			if (res.exitCode === 0) return;
		} catch {
			// Fall through to direct kill.
		}
	}
	try {
		proc.kill(force && process.platform !== "win32" ? "SIGKILL" : undefined);
	} catch {
		return;
	}
	if (!force && process.platform !== "win32" && !isGitProcEnded(proc)) {
		const timer = setTimeout(() => {
			if (!isGitProcEnded(proc)) {
				try {
					proc.kill("SIGKILL");
				} catch {
					// Already exited.
				}
			}
		}, graceMs);
		timer.unref?.();
		proc.unref?.();
		void proc.exited.finally(() => clearTimeout(timer));
	}
}

/**
 * The nearest folder at or above `from` that holds a `.git` (a folder, or the file a worktree has in its place),
 * as the file system shows it now; null when none does. git is not asked: this is what is looked at, each time
 * the status is asked for, to tell whether what git once said of the repository may no longer be so.
 */
export function nearestDotGit(from: string): string | null {
	for (let dir = resolve(from); ; ) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/** The real path of a folder, or null where there is none. */
function realOf(path: string): string | null {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

/** Whether a path is a folder with a `.git` of its own in it: a repository of its own, whatever git here has of it. */
export function holdsOwnRepository(path: string): boolean {
	try {
		return lstatSync(path).isDirectory() && existsSync(join(path, ".git"));
	} catch {
		return false;
	}
}

/**
 * Git for Windows passes over a file whose whole path is longer than 260 characters unless it is told not to, with a
 * warning on the side: it was in no list of changes, and a commit went out without it.
 */
const LONG_PATHS = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];
/** Two settings of a person's own git that put more, or less, into its answers than was asked for: what is read here is always the same. */
const AS_ASKED = ["-c", "log.showSignature=false", "-c", "diff.relative=false"];

const SKIP_NESTED_GIT_SCAN = new Set(["node_modules", ".ssl-studio", ".hutch"]);

const STASHES_MOVED = "The list of stashes has changed since it was shown.";
const DROP_MOVED = `${STASHES_MOVED} Nothing was dropped.`;

/** Default bounds for the nested-repository scan (F-12): folder depth, directory entries read, repositories reported. */
export const NESTED_REPO_SCAN_LIMITS: Readonly<NestedRepoScanLimits> = { maxDepth: 12, maxEntries: 2000, maxRepos: 20 };
export type NestedRepoScanLimits = { maxDepth: number; maxEntries: number; maxRepos: number };

/** What a bounded nested-repository scan found, and whether it stopped before looking at everything (F-12). */
export type OwnRepositoryScan = { repos: string[]; truncated: boolean };

/** Probes `join(dir, ".git")` distinguishing found, cleanly absent, and unreadable (`EACCES`/`EPERM`) so `0o444` dirs never fail open (C3-P2-3). */
function probeDotGit(dir: string): "found" | "missing" | "unreadable" {
	try {
		lstatSync(join(dir, ".git"));
		return "found";
	} catch (e: any) {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return "missing";
		return "unreadable";
	}
}

/**
 * Finds directories at or beneath `path` that have their own `.git` entry (the folder itself, or nested
 * repositories directly or transitively below it). Breadth-first, bounded by depth, entries read, and repositories
 * reported; never follows symlinks (a `Dirent` for a link is not a directory) and does not descend into a found
 * repository. `truncated` is true when a bound stopped the walk before every folder was looked at, so a caller can
 * say the check was incomplete instead of implying nothing is there (ADR 0009).
 */
export function scanOwnRepositories(path: string, limits: Partial<NestedRepoScanLimits> = {}): OwnRepositoryScan {
	const { maxDepth, maxEntries, maxRepos } = { ...NESTED_REPO_SCAN_LIMITS, ...limits };
	let rootIsDir = false;
	try {
		rootIsDir = lstatSync(path).isDirectory();
	} catch (e: any) {
		// Only ENOENT/ENOTDIR is a clean "not a directory"; EACCES/EPERM means the folder could not be inspected (C3-1).
		const missing = e?.code === "ENOENT" || e?.code === "ENOTDIR";
		return { repos: [], truncated: !missing };
	}
	if (!rootIsDir) return { repos: [], truncated: false };
	const rootProbe = probeDotGit(path);
	if (rootProbe === "found") return { repos: [path], truncated: false };
	if (rootProbe === "unreadable") return { repos: [], truncated: true };
	const found: string[] = [];
	const queue: { dir: string; depth: number }[] = [{ dir: path, depth: 0 }];
	let visited = 0;
	let truncated = false;
	while (queue.length > 0) {
		if (visited >= maxEntries || found.length >= maxRepos) {
			truncated = true;
			break;
		}
		const { dir, depth } = queue.shift()!;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			// An unreadable folder was not looked through: the scan is incomplete, never a silent all-clear (D3).
			truncated = true;
			continue;
		}
		for (let i = 0; i < entries.length; i++) {
			const d = entries[i]!;
			if (visited >= maxEntries || found.length >= maxRepos) {
				truncated = true;
				break;
			}
			visited++;
			if (d.name === ".git") {
				found.push(dir);
				break;
			}
			if (SKIP_NESTED_GIT_SCAN.has(d.name) || !d.isDirectory()) continue;
			const child = join(dir, d.name);
			const childProbe = probeDotGit(child);
			if (childProbe === "found") {
				found.push(child);
				continue;
			}
			if (childProbe === "unreadable") {
				truncated = true;
				continue;
			}
			if (depth + 1 >= maxDepth) {
				truncated = true;
				continue;
			}
			queue.push({ dir: child, depth: depth + 1 });
		}
		if (truncated) break;
	}
	return { repos: found.sort(), truncated };
}

/**
 * Returns directory paths at or beneath `path` that have their own `.git` entry (see `scanOwnRepositories`).
 */
export function findOwnRepositories(path: string, maxDepth = 12, maxEntries = 2000, maxRepos = 20): string[] {
	return scanOwnRepositories(path, { maxDepth, maxEntries, maxRepos }).repos;
}

/**
 * Whether `path` is itself a nested Git repository OR a directory transitively enclosing one (bounded, non-symlink walk).
 * Fails closed when the bounded scan is truncated (depth/entry cap or unreadable subfolder) so `gitDiscard`
 * never silently trashes an unverified subtree that could hold a nested `.git` repository (ADR 0009, C3-1).
 */
export function containsOwnRepository(path: string, maxDepth = 12, maxEntries = 2000): boolean {
	const scan = scanOwnRepositories(path, { maxDepth, maxEntries, maxRepos: 1 });
	return scan.repos.length > 0 || scan.truncated;
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
	if (chunks.length === 0) return new Uint8Array(0);
	if (chunks.length === 1) return chunks[0]!;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function readStreamCapped(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	maxBytes: number,
	onOverflow?: () => void,
	drainAfterCap = false,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			if (truncated) continue;
			if (total + value.byteLength > maxBytes) {
				const remaining = maxBytes - total;
				if (remaining > 0) {
					chunks.push(value.subarray(0, remaining));
					total += remaining;
				}
				truncated = true;
				if (onOverflow) onOverflow();
				if (!drainAfterCap) {
					await reader.cancel().catch(() => {});
					break;
				}
			} else {
				chunks.push(value);
				total += value.byteLength;
			}
		}
	} catch {
		// Stream cancelled or process killed.
	}
	return { bytes: concatChunks(chunks, total), truncated };
}

/** Resolves a path through symlinks (including missing leaf paths and dangling symlinks) with depth protection. */
function resolveRealPath(target: string, origPath: string, depth = 0): string {
	if (depth > MAX_SYMLINK_DEPTH) throw new Error(`outside the git repository: ${origPath}`);
	let realErr: any = null;
	try {
		return realpathSync.native(target);
	} catch (e: any) {
		realErr = e;
		if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR" && e?.code !== "ELOOP" && e?.code !== "EACCES") throw e;
	}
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

/** A path as a commit names it: from the repository's top, no drive prefix, no leading slash, no `..`/`.` traversal (preserving POSIX literal backslash filenames). */
export function isSafeRepoPath(p: string): boolean {
	if (!p || p.startsWith("/") || p.startsWith("\\") || p.includes("\0") || /^[A-Za-z]:/.test(p)) return false;
	if (/(?:^|[\\/])\.\.?(?:$|[\\/])/.test(p)) return false;
	return true;
}

/** Strict validator for a specific Git stash reference (`stash@{0}`, `stash@{1}`, ...). */
export function isSafeStashRef(ref: string): boolean {
	return /^stash@\{\d+\}$/.test(ref);
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/**
 * A name as it is on disk, from how git prints it where it cannot be asked for the bare name (a blame's
 * `filename`): a name with a quote, a backslash or a control character in it comes between double quotes, with
 * backslash escapes (`"a\tb.txt"`, `\303\251` for a byte). Any other name is printed as it is, and given back so.
 */
export function unquoteGitPath(printed: string): string {
	if (printed.length < 2 || !printed.startsWith('"') || !printed.endsWith('"')) return printed;
	const body = printed.slice(1, -1);
	const bytes: number[] = [];
	const encoder = new TextEncoder();
	for (let at = 0; at < body.length; at++) {
		if (body[at] !== "\\") {
			// Escapes stand for bytes, so everything is put back as bytes and read as one text at the end.
			const plain = /^[^\\]+/.exec(body.slice(at))![0];
			bytes.push(...encoder.encode(plain));
			at += plain.length - 1;
			continue;
		}
		const octal = /^[0-3][0-7]{2}/.exec(body.slice(at + 1, at + 4))?.[0];
		if (octal) {
			bytes.push(Number.parseInt(octal, 8));
			at += 3;
			continue;
		}
		const next = body[++at] ?? "\\";
		bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
	}
	return new TextDecoder().decode(Uint8Array.from(bytes));
}

function isSafeRangeRef(r: string): boolean {
	const clean = r.trim();
	if (!clean) return false;
	if (clean.startsWith("-")) return false;
	if (clean.includes("..")) return false;
	if (/[\x00-\x1f\x7f\s]/.test(clean)) return false;
	return /^[A-Za-z0-9._/~^@+-]+$/.test(clean);
}

function isSafeBranchName(clean: string): boolean {
	if (!clean) return false;
	if (clean.startsWith("-") || clean.startsWith("/") || clean.endsWith("/")) return false;
	if (clean === "@" || clean.includes("..") || clean.includes("//") || clean.includes("@{")) return false;
	if (/[\x00-\x1f\x7f\s~^:?*[\\]/.test(clean)) return false;
	return !clean.split("/").some((seg) => !seg || seg.startsWith(".") || seg.endsWith(".") || seg.endsWith(".lock"));
}

/** A place in the history as the app names it to git: a commit by its id, or a tag or a branch by its whole name. */
const isPlace = (at: string) => /^[0-9a-f]{7,40}$/i.test(at) || (/^refs\/(?:tags|heads|remotes)\//.test(at) && isSafeBranchName(at.replace(/^refs\/[a-z]+\//, "")));

/** Parses `git ... --name-status -z` output cleanly without `.trim()` mangling filenames. */
function parseNameStatusZ(raw: string): { status: string; path: string; oldPath?: string }[] {
	const tokens = raw.split("\0");
	const out: { status: string; path: string; oldPath?: string }[] = [];
	for (let i = 0; i < tokens.length; ) {
		const status = tokens[i]!.replace(/^[\r\n]+/, "").trim();
		if (!status) {
			i++;
			continue;
		}
		i++;
		if (status.startsWith("R") || status.startsWith("C")) {
			const oldPath = tokens[i];
			const newPath = tokens[i + 1];
			i += 2;
			if (newPath) out.push({ status, path: newPath, oldPath });
		} else {
			const filePath = tokens[i];
			i += 1;
			if (filePath) out.push({ status, path: filePath });
		}
	}
	return out;
}

/**
 * Parses `git log --format="%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s[%x1f%b]" --name-status -z`
 * preserving exact filenames (including leading/trailing spaces) and annotating `repoPath` and `inWorkspace`.
 */
function parseCommitLogZ(
	raw: string,
	prefix: string,
	hasBody: boolean,
	filter?: (subject: string, body: string) => boolean,
): TicketGitCommit[] {
	const tokens = raw.split("\0");
	const commits: TicketGitCommit[] = [];
	let i = 0;
	while (i < tokens.length) {
		const headerToken = tokens[i]!.replace(/^[\r\n]+/, "");
		if (!headerToken.startsWith("\x1e")) {
			i++;
			continue;
		}
		i++;
		const fields = headerToken.slice(1).split("\x1f");
		const sha = fields[0] ?? "";
		const shortSha = fields[1] ?? "";
		const ct = fields[2] ?? "";
		const author = fields[3] ?? "";
		const subject = hasBody ? (fields[4] ?? "") : fields.slice(4).join(" ");
		const body = hasBody ? fields.slice(5).join("\x1f") : "";

		const files: TicketGitCommit["files"] = [];
		while (i < tokens.length) {
			const tok = tokens[i]!;
			if (tok === "") {
				i++;
				continue;
			}
			const trimmedStart = tok.replace(/^[\r\n]+/, "");
			if (trimmedStart.startsWith("\x1e")) break;
			const status = trimmedStart.trim();
			i++;
			if (!status) continue;
			let filePath: string | undefined;
			let from: string | undefined;
			if (status.startsWith("R") || status.startsWith("C")) {
				from = tokens[i];
				filePath = tokens[i + 1];
				i += 2;
			} else {
				filePath = tokens[i];
				i += 1;
			}
			if (!filePath) continue;
			const inWorkspace = !prefix || filePath.startsWith(prefix);
			const here = (path: string) => (prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path);
			files.push({ status, path: here(filePath), ...(from ? { from: here(from) } : {}), repoPath: filePath, inWorkspace });
		}
		if (!sha || !shortSha) continue;
		if (filter && !filter(subject, body)) continue;
		commits.push({
			sha,
			shortSha,
			time: (Number(ct) || 0) * 1000,
			author,
			subject,
			files,
		});
	}
	return commits;
}

/**
 * The encoding two versions of a file are both in, null when they are in different ones. A text of plain letters alone
 * reads the same as UTF-8 and as Windows-1252, and says nothing of which it is: then the other one does.
 */
function commonEncoding(a: Uint8Array, b: Uint8Array): Encoding | null {
	const [one, two] = [encodingOf(a), encodingOf(b)];
	if (one === two) return one;
	const plain = (bytes: Uint8Array) => bytes.every((byte) => byte < 0x80);
	const either = (encoding: Encoding) => encoding === "utf-8" || encoding === "windows-1252";
	if (a.length === 0 || (plain(a) && either(two))) return two;
	return b.length === 0 || (plain(b) && either(one)) ? one : null;
}

export class Git {
	private top: string | null | undefined;
	private realTop: string | null = null;
	/** Where the workspace's folder is inside the repository, as git says it: "" at its top, "app/" below it. */
	private prefix = "";
	/** Single deduplicated initialization promise so concurrent callers never observe `top` before `prefix`. */
	private repoInit?: Promise<string | null>;
	/** The nearest folder with a `.git`, as the file system showed it just before git was last asked what the repository is. */
	private sawDotGit: string | null = null;
	/** Where the workspace's folder was then: it may be a link, which another program can turn. */
	private sawRoot: string | null = null;
	/** The question git is answering now, or answered last: the next one waits for it. */
	private last: Promise<unknown> = Promise.resolve();
	/** Active git child processes killed on `dispose()` (removed only once `proc.exited` settles). */
	private active = new Set<GitProc>();
	/** Immediate cancel/kill hooks for active spawns so `dispose()` releases hanging stream reads too. */
	private activeCancels = new Set<() => void>();
	private disposed = false;
	/** Whether the folder's path leads out of what is open here (`WorkspaceFiles.astray`): git goes by the path alone, and would work there. */
	astray: () => boolean = () => false;

	constructor(
		private readonly root: string,
		/** For tests: overrides the default subprocess timeout (30 s). */
		private readonly defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
		/** For tests: overrides the default stdout byte cap (20 MB). */
		private readonly defaultMaxStdoutBytes = MAX_STDOUT_BYTES,
	) {}

	/** Returns the last discovered repository top-level synchronously without spawning git (`undefined` if never probed). */
	peekTop(): string | null | undefined {
		return this.turned() ? undefined : this.top;
	}

	/** Terminates any active git child processes (including Windows trees / POSIX SIGKILL) and prevents new ones from starting. */
	dispose(): void {
		this.disposed = true;
		for (const cancel of [...this.activeCancels]) {
			try {
				cancel();
			} catch {
				// Already settled.
			}
		}
		this.activeCancels.clear();
		for (const proc of [...this.active]) {
			terminateGitProc(proc, true);
		}
	}

	/**
	 * Runs git in the workspace's folder. It is given no keyboard, and told not to ask at the terminal. A file's
	 * name is only ever a name: "report[1].ssl" is that file, not a pattern that is also "report1.ssl".
	 */
	private run(args: string[], options?: RunOptions): Promise<Ran> {
		// One question at a time: two steps at once would meet at git's own lock on the repository, and one would fail.
		const next = this.last.then(
			() => this.spawn(args, options),
			() => this.spawn(args, options),
		);
		this.last = next;
		return next;
	}

	/**
	 * Runs git beside the queue. For what talks to a remote and touches no file and no index: in the queue, a slow
	 * network would have held up every other question, and the panel with it.
	 */
	private async aside(args: string[], options?: RunOptions): Promise<Ran> {
		const timeoutMs = this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? REMOTE_TIMEOUT_MS : this.defaultTimeoutMs;
		try {
			return await this.spawn(args, { timeoutMs, ...options });
		} catch (e: any) {
			if (!/timed out after/.test(String(e?.message))) throw e;
			return { code: 1, out: new Uint8Array(0), err: e.message };
		}
	}

	private async spawn(args: string[], options?: RunOptions): Promise<Ran> {
		if (this.disposed) throw new Error("git helper has been disposed.");
		// Synchronous pre-spawn guard (e.g. read-only / closed-workspace check) runs inside the FIFO queue right before spawning (C3-2).
		options?.guard?.();
		if (this.astray()) throw new Error(`“${basename(this.root)}” leads to another place than the folder that was opened. Git does nothing there. Open the project again to work in it.`);
		const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
		const maxStdoutBytes = options?.maxStdoutBytes ?? this.defaultMaxStdoutBytes;
		const cwd = options?.cwd ?? this.root;
		const proc = Bun.spawn(["git", "--no-optional-locks", "--literal-pathspecs", ...LONG_PATHS, ...AS_ASKED, "-C", cwd, ...args], {
			stdin: options?.stdin ?? "ignore",
			stdout: "pipe",
			stderr: "pipe",
			env: options?.index ? { ...gitEnv(), GIT_INDEX_FILE: options.index } : gitEnv(),
			// The app has no console, and Windows would open a window of one for each git: that takes half as long again.
			windowsHide: true,
		});
		this.active.add(proc);
		void proc.exited.finally(() => {
			this.active.delete(proc);
		});

		const stdoutReader = proc.stdout.getReader();
		const stderrReader = proc.stderr.getReader();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let timedOut = false;
		let abortedByDispose = false;
		let rejectAbort: ((err: Error) => void) | undefined;
		const timeoutLabel = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`;
		const cancelReaders = () => {
			void stdoutReader.cancel().catch(() => {});
			void stderrReader.cancel().catch(() => {});
		};
		const killProc = () => terminateGitProc(proc, false);
		const disposeAbort = () => {
			abortedByDispose = true;
			cancelReaders();
			terminateGitProc(proc, true);
			rejectAbort?.(new Error("git helper has been disposed."));
		};
		this.activeCancels.add(disposeAbort);

		const abortPromise = new Promise<never>((_, reject) => {
			rejectAbort = reject;
			timer = setTimeout(() => {
				timedOut = true;
				cancelReaders();
				terminateGitProc(proc, false, 400);
				// Wait briefly for the killed child to exit so `.git/index.lock` releases before the FIFO queue runs next.
				void Promise.race([
					proc.exited.catch(() => {}),
					new Promise<void>((r) => {
						const wait = setTimeout(r, 900);
						wait.unref?.();
					}),
				]).finally(() => {
					if (!isGitProcEnded(proc)) terminateGitProc(proc, true);
					reject(new Error(`git ${args[0] ?? ""} timed out after ${timeoutLabel}.`));
				});
			}, timeoutMs);
		});

		const work = Promise.all([
			readStreamCapped(stdoutReader, maxStdoutBytes, killProc, false),
			readStreamCapped(stderrReader, MAX_STDERR_BYTES, undefined, true),
			proc.exited,
		]).then(([outRes, errRes, code]): Ran => ({
			code,
			out: outRes.bytes,
			err: text(errRes.bytes),
			...(outRes.truncated ? { truncated: true } : {}),
		}));

		try {
			const result = await Promise.race([work, abortPromise]);
			if (abortedByDispose) throw new Error("git helper has been disposed.");
			if (timedOut) throw new Error(`git ${args[0] ?? ""} timed out after ${timeoutLabel}.`);
			return result;
		} finally {
			clearTimeout(timer);
			this.activeCancels.delete(disposeAbort);
			work.catch(() => {});
		}
	}

	/** Runs git and gives what it said; what it said went wrong, as an error, when it failed. */
	private async done(args: string[], options?: RunOptions): Promise<string> {
		const ran = await this.run(args, options);
		if (ran.truncated) throw new Error(`git ${args[0] ?? ""} output exceeded size limit.`);
		if (ran.code !== 0) throw new Error((ran.err || text(ran.out)).trim() || `git ${args[0]} failed`);
		return text(ran.out);
	}

	/**
	 * Whether what git said of the repository may no longer be so, by a look at the file system and no question to
	 * git: the nearest `.git` is another one than when git was asked (one has appeared, or is gone), or one is
	 * there and git said this was no repository (it was still being made, or there was no git yet to ask).
	 */
	private moved(): boolean {
		const now = nearestDotGit(this.root);
		return now !== this.sawDotGit || (this.top === null && now !== null);
	}

	/** Whether the workspace's folder is another place than when git was asked. One that is gone is not. */
	private turned(): boolean {
		const now = realOf(this.root);
		return now !== null && now !== this.sawRoot;
	}

	/**
	 * The repository's top folder, or null when the workspace is not in one (or there is no git to ask).
	 *
	 * git is asked once, and its answer kept. With `again`, as the status asks, the answer is first held against the
	 * file system (`moved`), and git is asked again where it no longer fits. The first answer used to be kept for as
	 * long as the folder was open: after `git init` in a terminal, or a clone that finished later, the folder stayed
	 * "not in a git repository" until the app was started again, and a folder whose `.git` was removed stayed one.
	 */
	async repository(again = false): Promise<string | null> {
		if (this.disposed) throw new Error("git helper has been disposed.");
		// Asked each time: what a folder is that is read-only, and what lies in the repository, goes by the answer that is kept.
		if (this.top !== undefined && (this.turned() || (again && this.moved()))) {
			this.top = undefined;
			this.repoInit = undefined;
			this.gitDir = undefined;
		}
		if (this.top !== undefined) return this.top;
		if (!this.repoInit) {
			// Looked at before git is asked: a `.git` that appears while git answers is then new the next time.
			this.sawDotGit = nearestDotGit(this.root);
			this.sawRoot = realOf(this.root);
			this.repoInit = (async () => {
				try {
					const ran = await this.run(["rev-parse", "--show-toplevel"]);
					if (ran.truncated) throw new Error("git rev-parse output exceeded size limit.");
					if (ran.code !== 0) {
						const errText = ran.err.trim();
						// Only a clean non-repository / bare-repo exit maps to `null` (STATE-02); real git errors
						// (dubious ownership, corrupt .git, missing binary, timeout, dispose) must surface (ADR 0022, ERR-01, C3-9).
						if (!errText || /not a git repository|must be run in a work tree/i.test(errText)) {
							this.prefix = "";
							this.realTop = null;
							this.top = null;
							return null;
						}
						throw new Error(errText);
					}
					const rawTop = text(ran.out).replace(/\r?\n$/, "");
					const top = rawTop ? resolve(rawTop) : null;
					let prefix = "";
					if (top) {
						const prefRan = await this.run(["-c", "core.quotePath=false", "rev-parse", "--show-prefix", "--absolute-git-dir"]);
						if (prefRan.truncated) throw new Error("git rev-parse output exceeded size limit.");
						if (prefRan.code === 0) {
							// Strip only the trailing newline so leading spaces in folder names survive.
							const said = text(prefRan.out).replace(/\r?\n$/, "");
							const last = said.lastIndexOf("\n");
							prefix = said.slice(0, Math.max(last, 0)).replace(/\r$/, "");
							this.gitDir = said.slice(last + 1);
						}
						this.realTop = realOf(top) ?? top;
					} else {
						this.realTop = null;
					}
					// Commit `prefix` before `top` so no caller ever observes `top` without `prefix`.
					this.prefix = prefix;
					this.top = top;
					return top;
				} catch (e) {
					// Never cache a failed probe (timeout, dispose, missing git binary, git error) as "not a repo".
					this.repoInit = undefined;
					throw e;
				}
			})();
		}
		return this.repoInit;
	}

	/**
	 * Verifies that `path` resolves inside the enclosing git repository's top folder (following symlinks safely)
	 * and returns its resolved absolute path.
	 */
	async insideRepo(path: string): Promise<string> {
		const rel = await this.repoRelativeIfInside(path);
		if (rel === null) throw new Error(`outside the git repository: ${path}`);
		return resolve(path);
	}

	/** Returns the repo-root-relative POSIX path if `path` resolves inside `top`, else null. */
	private async repoRelativeIfInside(path: string): Promise<string | null> {
		const top = await this.repository();
		if (!top || !this.realTop) return null;
		try {
			const resolved = resolveRealPath(resolve(path), path);
			const rel = relative(this.realTop, resolved);
			if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
			return rel.split(sep).join("/");
		} catch {
			return null;
		}
	}

	/** Queries currently staged renames from git's index (`git diff --cached --name-status -M -z`). */
	private async stagedRenames(): Promise<{ oldPath: string; newPath: string }[]> {
		const ran = await this.run(["-c", "core.quotePath=false", "diff", "--cached", "--name-status", "-M", "-z"]);
		if (ran.code !== 0 || ran.truncated) return [];
		return parseNameStatusZ(text(ran.out))
			.filter((e): e is { status: string; path: string; oldPath: string } => e.status.startsWith("R") && Boolean(e.oldPath))
			.map((e) => ({ oldPath: e.oldPath, newPath: e.path }));
	}

	/**
	 * True when `path` resolves inside the enclosing git repository AND is the staged rename source (`from`)
	 * of a file staged within the current workspace folder.
	 */
	async isStagedRenameSource(path: string): Promise<boolean> {
		const repoRel = await this.repoRelativeIfInside(path);
		if (!repoRel) return false;
		const fold = (p: string) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
		const target = fold(repoRel);
		const prefixFold = fold(this.prefix);
		const renames = await this.stagedRenames();
		return renames.some((r) => fold(r.oldPath) === target && (!this.prefix || fold(r.newPath).startsWith(prefixFold)));
	}

	/**
	 * A path as git is given it to act on: from the workspace's folder, where git is run, with forward slashes.
	 * Worked out from the workspace's own folder, not from the top folder as git spells it: the two may be the
	 * same place by different names (a link, a drive letter's case).
	 */
	private async here(path: string): Promise<string> {
		if (!(await this.repository())) throw new Error("This folder is not in a git repository.");
		return relative(this.root, resolve(path)).split(sep).join("/");
	}

	/**
	 * A folder below the workspace's that is a repository of its own and has one of these files; null where they are all of
	 * this one. git is no help there: it says that it has staged a file in such a folder, and stages nothing. A folder whose
	 * files are followed here all the same (it was made a repository later) is this repository's too. So it is to `unstage`
	 * where only the last commit has files of it: that they are left out is what is staged, and it can be taken back.
	 */
	async repositoryWith(paths: readonly string[], unstage = false): Promise<{ folder: string; path: string } | null> {
		const looked = new Set<string>();
		for (const path of paths) {
			const names = relative(this.root, dirname(resolve(path))).split(sep);
			if (names[0] === ".." || isAbsolute(names.join(sep))) continue;
			for (let depth = names.length; depth > 0; depth--) {
				const folder = join(this.root, ...names.slice(0, depth));
				if (folder === this.root || looked.has(folder)) break;
				looked.add(folder);
				if (!existsSync(join(folder, ".git"))) continue;
				// Each entry begins with its mode, and 160000 is that of a repository that is listed here as one entry.
				const files = (list: string) => list.split("\0").some((entry) => entry && !entry.startsWith("160000 "));
				if (files(await this.done(["ls-files", "-s", "-z", "--", await this.here(folder)]))) continue;
				if (unstage && (await this.hasCommit()) && files(await this.done(["ls-tree", "-r", "-z", "HEAD", "--", await this.here(folder)]))) continue;
				// git passes over a `.git` that is none, and so do we.
				const top = await this.run(["rev-parse", "--show-toplevel"], { cwd: folder });
				if (top.code !== 0 || resolveRealPath(resolve(text(top.out).replace(/\r?\n$/, "")), folder) !== this.realTop) return { folder, path };
			}
		}
		return null;
	}

	/** A path as git names it inside a commit: from the repository's top folder, which may be above the workspace's. */
	private async named(path: string): Promise<string> {
		return this.prefix + (await this.here(path));
	}

	/**
	 * Resolves a workspace path to its repo-root-relative path, or — when the path lives outside a subdirectory
	 * workspace but strictly inside the enclosing git repository `top` — verifies containment inside `top` and
	 * returns its repo-root-relative path.
	 */
	private async namedOrRepo(path: string): Promise<string> {
		const top = await this.repository();
		if (!top) throw new Error("This folder is not in a git repository.");
		const relToRoot = relative(this.root, resolve(path));
		if (!relToRoot.startsWith("..") && !isAbsolute(relToRoot)) {
			return this.prefix + relToRoot.split(sep).join("/");
		}
		const repoRel = await this.repoRelativeIfInside(path);
		if (repoRel === null) throw new Error(`outside the git repository: ${path}`);
		return repoRel;
	}

	/**
	 * What has changed in the workspace's folder, each file by its whole path. Null outside a repository. Each time
	 * it is asked, whether this is (still) a repository is looked at again (`repository`).
	 */
	async status(): Promise<(Omit<GitStatus, "files"> & { files: GitEntry[] }) | null> {
		if (this.disposed) throw new Error("git helper has been disposed.");
		const top = await this.repository(true);
		if (!top) return null;
		const ran = await this.run(["status", "--porcelain=v2", "--branch", "--show-stash", "-z", "--untracked-files=all", "--", "."]);
		if (ran.truncated) throw new Error("git status output exceeded size limit.");
		if (ran.code !== 0) throw new Error(ran.err.trim() || "git status failed");
		const status = parseStatus(text(ran.out));
		// Each file by its path under the workspace's folder, as the workspace spells it.
		const whole = (path: string) => (path.startsWith(this.prefix) ? join(this.root, ...path.slice(this.prefix.length).split("/")) : join(top, ...path.split("/")));
		// A commit takes everything that is staged, also above the workspace's folder, where this list does not look.
		// Also surface cross-subdir staged renames whose source lived outside `this.prefix`.
		let stagedOutside = 0;
		const crossSubdirRenames = new Map<string, string>();
		if (this.prefix) {
			const cached = await this.run(["-c", "core.quotePath=false", "diff", "--cached", "--name-status", "-M", "-z"]);
			if (cached.code === 0 && !cached.truncated) {
				for (const entry of parseNameStatusZ(text(cached.out))) {
					if (!entry.path.startsWith(this.prefix)) stagedOutside++;
					else if (entry.status.startsWith("R") && entry.oldPath) crossSubdirRenames.set(entry.path, entry.oldPath);
				}
			}
		}
		const remotes = status.upstream || status.detached || status.initial ? undefined : (await this.remotes()).length;
		// With no commit here git does not count: all that the followed branch has is to come.
		if (status.initial && status.upstream) status.behind = await this.missing("", "@{upstream}");
		const merging = this.merging();
		const conflicts = await this.conflictsOf(status.files, whole, top);
		const last = status.head ? await this.lastSubjects(status.head) : [];
		const begins = await this.newInLists(status.files, top);
		return {
			...status,
			...(last.length ? { last } : {}),
			...(merging ? { merging: merging.said, ...(merging.step ? { step: merging.step } : {}), ...(merging.toCome ? { toCome: merging.toCome } : {}), ...(merging.between ? { between: true as const } : {}) } : {}),
			...(remotes !== undefined ? { remotes } : {}),
			...(stagedOutside ? { stagedOutside } : {}),
			files: status.files.map((file): GitEntry => {
				const crossFrom = !file.from && file.staged === "added" ? crossSubdirRenames.get(file.path) : undefined;
				const from = file.from ?? crossFrom;
				// Untracked folders holding their own `.git` end in `/` under `--untracked-files=all`; tracked submodules
				// already arrive tagged `repository: true` from `parseStatus` (`1 XY S...`).
				const repository = file.repository === true || (file.unstaged === "untracked" && file.path.endsWith("/"));
				const { twoTexts, ...known } = file;
				const found = conflicts.get(file.path);
				return {
					...known,
					...(found ? { twoTexts: true as const } : {}),
					...(found === "settled" ? { settled: true as const } : {}),
					...(begins.has(file.path) ? { begins: begins.get(file.path)! } : {}),
					...(crossFrom ? { staged: "renamed" as const } : {}),
					path: whole(file.path),
					...(from ? { from: whole(from) } : {}),
					...(repository ? { repository: true as const } : {}),
				};
			}),
		};
	}

	/** The first lines of the last three commits, asked for once for each commit that is the last. */
	private async lastSubjects(head: string): Promise<string[]> {
		if (this.lastOf?.head !== head) {
			const ran = await this.run(["log", "-3", "--format=%s", head, "--"]);
			if (ran.code !== 0) return [];
			this.lastOf = { head, subjects: text(ran.out).split("\n").filter(Boolean) };
		}
		return this.lastOf!.subjects;
	}
	private lastOf: { head: string; subjects: string[] } | undefined;

	/** The tickets that new lines of the lists of changes begin with, by the file, where there are any. In a list that is new itself no line is newer than the others. */
	private async newInLists(files: readonly GitFile[], top: string): Promise<Map<string, NonNullable<GitFile["begins"]>>> {
		const found = new Map<string, NonNullable<GitFile["begins"]>>();
		for (const { path, staged, unstaged } of files) {
			if (!isListOfChanges(path) || unstaged === "conflict") continue;
			const keysOf = async (change: Change | null, ...more: string[]) => {
				if (change !== "modified") return [];
				const ran = await this.run(["diff", "--unified=0", "--no-color", "--no-ext-diff", ...more, "--", path], { cwd: top });
				return ran.code === 0 ? newKeys(text(ran.out)) : [];
			};
			const [begins, changed] = [await keysOf(staged, "--cached"), await keysOf(unstaged)];
			if (begins.length || changed.length) found.set(path, { staged: begins, unstaged: changed });
		}
		return found;
	}

	/** Where git keeps what is not in the folder; asked for with the top. */
	private gitDir: string | undefined;

	/**
	 * What git has ready to say of a merge that is under way, or of a commit that is brought over or taken back, without
	 * its notes; undefined when nothing is. Of several commits, which only a terminal begins, `toCome` are those after the
	 * one at hand; `between` two of them nothing is waiting to be committed, and git still waits to be told to go on.
	 */
	private merging(): { said: string; step?: GitStep; toCome?: number; between?: true } | undefined {
		const dir = this.gitDir;
		if (!dir) return undefined;
		if (existsSync(join(dir, "MERGE_HEAD"))) return { said: this.messageReady(dir) };
		const step = existsSync(join(dir, "CHERRY_PICK_HEAD")) ? "cherry-pick" : existsSync(join(dir, "REVERT_HEAD")) ? "revert" : undefined;
		let todo: string[] = [];
		try {
			todo = readFileSync(join(dir, "sequencer", "todo"), "utf8").split(/\r?\n/).filter((line) => /^(?:pick|revert|p) /.test(line));
		} catch {
			// one commit alone has no list
		}
		// The first of the list is the one at hand, also after it was committed.
		const toCome = Math.max(0, todo.length - 1);
		if (step) return { said: this.messageReady(dir), step, ...(toCome ? { toCome } : {}) };
		return toCome ? { said: "", step: todo[0]!.startsWith("revert ") ? "revert" : "cherry-pick", toCome, between: true } : undefined;
	}

	/** The message git has ready, without the list of conflicts it writes under it. A line of the message may begin with "#" itself. */
	private messageReady(dir: string): string {
		try {
			return readFileSync(join(dir, "MERGE_MSG"), "utf8")
				.replace(/\r\n/g, "\n")
				.replace(/(?:^|\n)\S+ -+ >8 -+\n[\s\S]*$/, "")
				.replace(/(?:^|\n)(\S+) Conflicts:\n(?:\1[\t ].*(?:\n|$))*\s*$/, "")
				.trim();
		} catch {
			// git goes on without it, and so does the box
			return "";
		}
	}

	/**
	 * The files in conflict that git put its marks in, and which of them have none left. Not among them are those git
	 * takes for no text (a spreadsheet, a script in UTF-16, one its attributes say so of): it leaves our side in the
	 * folder without a mark, and called settled for that they were staged so, the other side gone without a word. Nor
	 * is one that cannot be read.
	 */
	private async conflictsOf(files: readonly GitFile[], whole: (path: string) => string, top: string): Promise<Map<string, "open" | "settled">> {
		const found = new Map<string, "open" | "settled">();
		for (const { path, twoTexts } of files) {
			if (!twoTexts) continue;
			try {
				const bytes = readFileSync(whole(path));
				if (bytes.includes(0)) continue;
				found.set(path, hasConflictMarks(decode(bytes).text) ? "open" : "settled");
			} catch {}
		}
		const settled = [...found].filter(([, how]) => how === "settled").map(([path]) => path);
		for (let at = 0; at < settled.length; at += BATCH) {
			const ran = await this.run(["check-attr", "-z", "merge", "--", ...settled.slice(at, at + BATCH)], { cwd: top });
			const said = ran.code === 0 ? text(ran.out).split("\0") : [];
			for (let i = 0; i + 2 < said.length; i += 3) if (said[i + 2] === "unset" || said[i + 2] === "binary") found.delete(said[i]!);
		}
		return found;
	}

	/**
	 * A file as it was: in the last commit ("head"), or as it is staged ("index"). Of one in conflict: as it was before
	 * the two went apart, as it is here, or on the other branch. Null when it was not there, or was not text.
	 */
	async base(path: string, from: GitBaseOf): Promise<string | null> {
		const gitPath = await this.namedOrRepo(path);
		const ran = await this.run(["show", `${{ head: "HEAD:", index: ":", before: ":1:", here: ":2:", there: ":3:" }[from]}${gitPath}`]);
		if (ran.truncated || ran.code !== 0 || looksBinary(ran.out)) return null;
		try {
			return decode(ran.out).text;
		} catch {
			return null;
		}
	}

	/** Recent Git commits touching `path` (following renames). Returns `[]` outside a repository or on untracked files. */
	async log(path: string, limit = 25): Promise<GitCommit[]> {
		const top = await this.repository();
		if (!top) return [];
		const cap = Math.max(1, Math.min(100, Math.round(limit)));
		const relHere = await this.here(path);
		const ran = await this.run([
			"-c",
			"core.quotePath=false",
			"log",
			"--follow",
			"-n",
			String(cap),
			"--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s",
			"--name-only",
			"-z",
			"--",
			relHere,
		]);
		if (ran.code !== 0) return [];
		const commits: GitCommit[] = [];
		let lastKnownPath = `${this.prefix}${relHere}`;
		// With -z a name is as it is on disk, ended by a NUL. On lines of its own git puts a name that has a quote, a
		// backslash, a tab or a line break in it between quotes with escapes, and no file in a commit has that name.
		let commit: GitCommit | undefined;
		for (const token of text(ran.out).split("\0")) {
			const header = token.replace(/^[\r\n]+(?=\x1e)/, "");
			if (header.startsWith("\x1e")) {
				const [sha, shortSha, ct, author, ...subjectParts] = header.slice(1).split("\x1f");
				commit = undefined;
				if (!sha || !shortSha) continue;
				// Until its own name follows, the file is where the commit after this one had it.
				commit = { sha, shortSha, time: (Number(ct) || 0) * 1000, author: author ?? "", subject: subjectParts.join(" "), path: lastKnownPath };
				commits.push(commit);
				continue;
			}
			// One line break stands between a commit's header and its file's name; any after it is the name's own.
			const listedPath = token.replace(/^\r?\n/, "");
			if (!listedPath || !commit) continue;
			commit.path = listedPath;
			lastKnownPath = listedPath;
		}
		return commits;
	}

	/** Local Git commits mentioning `ticketKey`, with changed files and statuses (ADR 0022: local only). */
	async ticketLog(ticketKey: string, limit = 30): Promise<TicketGitCommit[]> {
		const cleanKey = ticketKey.trim();
		if (!cleanKey || /[\x00-\x1f\x7f]/.test(cleanKey) || !(await this.repository())) return [];
		const cap = Math.max(1, Math.min(1000, Math.round(limit)));
		const literal = cleanKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const ran = await this.run([
			"-c",
			"core.quotePath=false",
			"log",
			"-n",
			String(cap),
			"-i",
			// The whole key is asked of git too: the commits it stops at are then this ticket's, and not those of every
			// ticket whose key begins with it. A branch goes on with words: "Merge branch 'RGT-10-expiry-check'".
			"--extended-regexp",
			`--grep=(^|[^A-Za-z0-9_-])${literal}($|[^A-Za-z0-9_-]|[_-][A-Za-z])`,
			"--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s%x1f%b",
			// A merge that names the ticket brought what the branch it was made on did not have.
			"--diff-merges=first-parent",
			"--name-status",
			"-z",
			"--",
		]);
		if (ran.code !== 0) return [];
		const wordRe = new RegExp(`(?<![A-Za-z0-9_-])${literal}(?![A-Za-z0-9]|[_-](?![A-Za-z]))`, "i");
		const commits = parseCommitLogZ(text(ran.out), this.prefix, true, (subject, body) => wordRe.test(subject) || wordRe.test(body));
		// "Merge branch 'main' into RGT-10": the ticket's branch was brought up to date, with the work of others.
		return commits.map((commit) => {
			const into = /^(Merge\b.*)\sinto\s(\S+)$/.exec(commit.subject);
			return into && wordRe.test(into[2]!) && !wordRe.test(into[1]!) ? { ...commit, files: [] } : commit;
		});
	}

	/** The commits since a time (in ms) that renamed or removed files, with only those files, newest first. */
	async movesSince(since: number): Promise<TicketGitCommit[]> {
		if (!Number.isFinite(since) || !(await this.repository())) return [];
		const ran = await this.run([
			"-c",
			"core.quotePath=false",
			"log",
			`--since=@${Math.max(0, Math.floor(since / 1000))}`,
			"-M",
			"--diff-filter=DR",
			"--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s",
			"--name-status",
			"-z",
			"--",
		]);
		return ran.code === 0 ? parseCommitLogZ(text(ran.out), this.prefix, false) : [];
	}

	/**
	 * The last commits that HEAD has, those of the branches merged into it too, with ref decorations, parents and
	 * changed files (ADR 0022: local only). Each comes before its parents. A merge has the files it brought.
	 *
	 * `toChoose`: for a list one commit is chosen from. The newest come first, and those of this branch are among them,
	 * however many a merge has brought since.
	 */
	async recentLog(limit = 25, toChoose = false): Promise<GitGraphCommit[]> {
		if (!(await this.repository())) return [];
		if (!toChoose) return this.graphLog(limit, "--topo-order");
		const [all, own] = await Promise.all([this.graphLog(limit, "--date-order"), this.graphLog(limit, "--first-parent")]);
		// The first is always the one the folder stands on, whatever the clocks say.
		const known = new Set([own[0]?.sha]);
		return [...own.slice(0, 1), ...[...all, ...own].filter(({ sha }) => !known.has(sha) && known.add(sha)).sort((a, b) => b.time - a.time)];
	}

	/** The commit with this number, or with the first four or more digits of it, wherever it is. Null where there is none, or more than one. */
	async commitAt(id: string): Promise<GitGraphCommit | null> {
		if (!(await this.repository()) || !/^[0-9a-f]{4,40}$/i.test(id)) return null;
		const [found] = await this.graphLog(1, "--topo-order", id);
		// A branch may be called like a number, and is not what is asked for.
		return found?.sha.startsWith(id.toLowerCase()) ? found : null;
	}

	private async graphLog(limit: number, order: "--topo-order" | "--date-order" | "--first-parent", from = "HEAD"): Promise<GitGraphCommit[]> {
		const cap = Math.max(1, Math.min(2000, Math.round(limit)));
		const ran = await this.run([
			"-c",
			"core.quotePath=false",
			"log",
			order,
			"--decorate=full",
			"--diff-merges=first-parent",
			"-M",
			"-n",
			String(cap),
			"--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%D%x1f%P%x1f%s",
			"--name-status",
			"-z",
			from,
			"--",
		]);
		if (ran.code !== 0) return [];
		const tokens = text(ran.out).split("\0");
		const commits: GitGraphCommit[] = [];
		let i = 0;
		while (i < tokens.length) {
			const headerToken = tokens[i]!.replace(/^[\r\n]+/, "");
			if (!headerToken.startsWith("\x1e")) {
				i++;
				continue;
			}
			i++;
			const fields = headerToken.slice(1).split("\x1f");
			const sha = fields[0] ?? "";
			const shortSha = fields[1] ?? "";
			const ct = fields[2] ?? "";
			const author = fields[3] ?? "";
			const refsRaw = fields[4] ?? "";
			const parentsRaw = fields[5] ?? "";
			const subject = fields.slice(6).join(" ");
			const refs = refsRaw
				? refsRaw
						.split(",")
						.map((r) => r.trim())
						.filter(Boolean)
				: [];
			const parents = parentsRaw
				? parentsRaw
						.trim()
						.split(/\s+/)
						.filter(Boolean)
				: [];
			const files: TicketGitCommit["files"] = [];
			while (i < tokens.length) {
				const tok = tokens[i]!;
				if (tok === "") {
					i++;
					continue;
				}
				const trimmedStart = tok.replace(/^[\r\n]+/, "");
				if (trimmedStart.startsWith("\x1e")) break;
				const status = trimmedStart.trim();
				i++;
				if (!status) continue;
				let filePath: string | undefined;
				if (status.startsWith("R") || status.startsWith("C")) {
					filePath = tokens[i + 1];
					i += 2;
				} else {
					filePath = tokens[i];
					i += 1;
				}
				if (!filePath) continue;
				const inWorkspace = !this.prefix || filePath.startsWith(this.prefix);
				const rel = this.prefix && filePath.startsWith(this.prefix) ? filePath.slice(this.prefix.length) : filePath;
				files.push({ status, path: rel, repoPath: filePath, inWorkspace });
			}
			if (!sha || !shortSha) continue;
			commits.push({
				sha,
				shortSha,
				time: (Number(ct) || 0) * 1000,
				author,
				subject,
				refs,
				parents,
				files,
			});
		}
		return commits;
	}

	/** Initializes a new local Git repository in the workspace folder when none encloses it. */
	async init(guard?: () => void): Promise<GitActionResult> {
		if (await this.repository(true)) {
			return { ok: false, message: "This folder is already inside a Git repository." };
		}
		const ran = await this.run(["init"], { guard });
		const msg = (text(ran.out) || ran.err).trim();
		if (ran.code !== 0) return { ok: false, message: msg || "git init failed." };
		this.top = undefined;
		this.repoInit = undefined;
		return { ok: true, message: msg.split("\n")[0] || "Initialized empty Git repository." };
	}

	/** Reads a file's text at a specific Git commit SHA. Returns null if binary, missing, oversized, or invalid SHA. */
	async show(path: string, sha: string, repoPath?: string): Promise<string | null> {
		if (!/^[0-9a-f]{4,40}(~\d+|\^\d*)?$/i.test(sha.trim())) return null;
		if (!(await this.repository())) return null;
		let gitPath: string;
		if (repoPath !== undefined && repoPath.trim() !== "") {
			if (!isSafeRepoPath(repoPath)) return null;
			gitPath = repoPath;
		} else {
			gitPath = await this.named(path);
		}
		const ran = await this.run(["show", `${sha.trim()}:${gitPath}`]);
		if (ran.truncated || ran.code !== 0 || looksBinary(ran.out)) return null;
		try {
			return decode(ran.out).text;
		} catch {
			return null;
		}
	}

	/**
	 * What the branch that is checked out has and the main one has not: all its commits taken together, against where it
	 * left. On the main branch itself it is what its remote does not have yet. Of the main branch here and that of the
	 * remote the one counts that has more of it: a branch that began at a newer origin/main did not make what is new there.
	 * Of another branch (`of`) it is said why nothing can be told, and one with nothing of its own has 0 commits. Where no
	 * branch is known as the main one, it is held against the one that is checked out.
	 */
	async ownChanges(of?: string): Promise<GitOwnChanges | null> {
		if (!(await this.repository())) return null;
		// Another branch than the one that is checked out, here or as last fetched: a colleague's, looked at from here.
		const other = of === undefined ? null : await this.branchAt(of);
		const branch = of === undefined ? await this.headName() : other?.name;
		if (!branch) return null;
		const tip = other?.ref ?? "HEAD";
		const cannot = (why: string) => {
			if (other) throw new Error(why);
			return null;
		};
		const known = await this.run(["for-each-ref", "--format=%(refname)%00%(upstream)%00%(symref)", "refs/heads/main", "refs/heads/master", ...["HEAD", "main", "master"].map((name) => `refs/remotes/*/${name}`)]);
		if (known.code !== 0) return cannot(GIT_NO_ANSWER);
		const refs = text(known.out).split(/\r?\n/).filter(Boolean).map((line) => line.split("\0")).filter(([ref]) => /^refs\/(?:heads|remotes\/.+)\/(?:HEAD|main|master)$/.test(ref!)); // "master/one" is asked for with "master".
		// The main branch by another name ("develop"), as the remote says it: the one here counts as well.
		const main = refs.flatMap(([ref, , points]) => (points?.startsWith(ref!.slice(0, -4)) ? [points.slice(ref!.length - 4)] : [])).find((name) => !/^(?:main|master)$/.test(name));
		if (main) {
			const named = await this.run(["for-each-ref", "--format=%(refname)%00%(upstream)%00%(symref)", `refs/heads/${main}`]);
			refs.push(...text(named.out).split(/\r?\n/).map((line) => line.split("\0")).filter(([ref]) => ref === `refs/heads/${main}`));
		}
		const own = refs.find(([ref]) => ref === `refs/heads/${branch}`);
		// The main branch that follows none is held against the one of its name, where a remote has it.
		const same = refs.flatMap(([ref, , points]) => [points || ref!]).filter((ref) => ref.startsWith("refs/remotes/") && ref.endsWith(`/${branch}`));
		const bases = (own ? (own[1] ? [own[1]] : same) : refs.flatMap(([ref, upstream, points]) => (points ? [points] : [ref!, upstream!]))).filter((ref) => ref !== tip);
		const from = [...new Set(bases.filter(Boolean))];
		const here = other && !from.length && !own ? await this.headName() : "";
		if (here && `refs/heads/${here}` !== tip) from.push(`refs/heads/${here}`);
		if (here && (await this.run(["rev-parse", "--verify", "--quiet", "HEAD"])).code !== 0) return cannot(`Nothing is committed here yet, so there is nothing to hold ${branch} against.`);
		if (!from.length && own) return cannot(`${branch} is the main branch, and no remote has it: there is nothing to hold it against.`);
		if (!from.length) return cannot(`No branch here is known as the main one, so there is nothing to hold ${branch} against.`);
		const counted = await Promise.all(
			from.map(async (ref) => {
				const ran = await this.run(["rev-list", "--count", `${ref}..${tip}`]);
				return { ref, commits: ran.code === 0 ? Number(text(ran.out)) : Number.NaN };
			}),
		);
		const base = counted.filter((each) => Number.isFinite(each.commits)).sort((a, b) => a.commits - b.commits)[0];
		if (!base) return cannot(GIT_NO_ANSWER);
		const name = base.ref.replace(/^refs\/(?:heads|remotes)\//, "");
		if (other && !base.commits) return { branch, base: name, since: "", sha: "", commits: 0, files: [] };
		// One commit of the branch that is checked out is the first row of the graph already.
		if (!other && base.commits < 2) return null;
		const parted = await this.run(["merge-base", base.ref, tip]);
		const head = await this.run(["rev-parse", tip]);
		if (parted.code === 1) return cannot(`${branch} and ${name} have no commit in common, so there is nothing to compare.`);
		if (parted.code !== 0 || head.code !== 0) return cannot(GIT_NO_ANSWER);
		const [since, sha] = [text(parted.out).trim(), text(head.out).trim()];
		const changed = await this.run(["-c", "core.quotePath=false", "diff", "--no-ext-diff", "--name-status", "-M", "-z", since, sha, "--"]);
		if (changed.code !== 0 || changed.truncated) return cannot(changed.truncated ? `${branch} changes too many files to list.` : GIT_NO_ANSWER);
		const files = parseNameStatusZ(text(changed.out)).map(({ status, path }) => {
			const inWorkspace = !this.prefix || path.startsWith(this.prefix);
			return { status, path: inWorkspace ? path.slice(this.prefix.length) : path, repoPath: path, inWorkspace };
		});
		return { branch, base: name, since, sha, commits: base.commits, files };
	}

	/** Reads a file's text before (`sha~1`, or `since`) and after (`sha`) a specific commit for commit-level diffing, following renames. */
	async commitFile(path: string, sha: string, repoPath?: string, since?: string): Promise<{ before: string | null; after: string | null }> {
		const clean = sha.trim();
		if (!/^[0-9a-f]{4,40}$/i.test(clean) || (since !== undefined && !/^[0-9a-f]{40}$/i.test(since))) return { before: null, after: null };
		if (!(await this.repository())) return { before: null, after: null };
		let gitPath: string;
		if (repoPath !== undefined && repoPath.trim() !== "") {
			if (!isSafeRepoPath(repoPath)) return { before: null, after: null };
			gitPath = repoPath;
		} else {
			gitPath = await this.named(path);
		}
		let parentGitPath = gitPath;
		const diffTree = await this.run([
			"-c",
			"core.quotePath=false",
			"diff-tree",
			"--no-commit-id",
			"-r",
			...(since ? [] : ["-m", "--first-parent"]),
			"-M",
			"--name-status",
			"-z",
			...(since ? [since] : []),
			clean,
		]);
		if (diffTree.code === 0 && !diffTree.truncated) {
			const renamed = parseNameStatusZ(text(diffTree.out)).find((e) => (e.status.startsWith("R") || e.status.startsWith("C")) && e.path === gitPath && e.oldPath);
			if (renamed?.oldPath) parentGitPath = renamed.oldPath;
		}
		const [before, after] = await Promise.all([
			this.show(path, since ?? `${clean}~1`, parentGitPath),
			this.show(path, clean, gitPath),
		]);
		return { before, after };
	}

	/** Local unified diff (staged or working tree), scoped to the workspace folder (or specific paths) and byte-capped. */
	async diff(options: { staged?: boolean; paths?: string[]; maxBytes?: number } = {}): Promise<string> {
		if (!(await this.repository())) return "";
		const args = ["-c", "core.quotePath=false", "diff", "--no-color", "--unified=3"];
		if (options.staged) args.push("--cached");
		if (options.paths?.length) {
			const rels = await Promise.all(options.paths.map((p) => this.here(p)));
			args.push("--", ...rels);
		} else {
			// Always scope to the workspace folder so parent-repo changes outside a subdir workspace are never leaked.
			args.push("--", ".");
		}
		const cap = Math.max(1024, options.maxBytes ?? 60_000);
		const maxStdoutBytes = Math.min(this.defaultMaxStdoutBytes, cap * 4 + 4096);
		const ran = await this.run(args, { maxStdoutBytes });
		if (ran.code !== 0 && !ran.truncated) return "";
		const out = text(ran.out);
		return ran.truncated || out.length > cap ? `${out.slice(0, cap)}\n... (diff truncated at ${cap} chars)` : out;
	}

	/** Local Git tags sorted newest-first by committer/tagger date. */
	async tags(): Promise<{ name: string; sha: string; time: number }[]> {
		if (!(await this.repository())) return [];
		// A tag with a message is an object of its own, whose id is in no history: the commit it is on comes after a `*`.
		const ran = await this.run(["for-each-ref", "--sort=-creatordate", "--format=%(refname:lstrip=2)\x1f%(objectname:short)\x1f%(*objectname:short)\x1f%(creatordate:unix)", "refs/tags"]);
		if (ran.code !== 0) return [];
		const out: { name: string; sha: string; time: number }[] = [];
		for (const line of text(ran.out).split(/\r?\n/)) {
			if (!line.trim()) continue;
			const [name, own, commit, ts] = line.split("\x1f");
			const sha = commit || own;
			if (name && sha) out.push({ name, sha, time: (Number(ts) || 0) * 1000 });
		}
		return out;
	}

	/** Full HEAD commit SHA, or null outside a repository / unborn HEAD. */
	async headSha(): Promise<string | null> {
		if (!(await this.repository())) return null;
		const ran = await this.run(["rev-parse", "--verify", "HEAD"]);
		if (ran.code !== 0) return null;
		const sha = text(ran.out).trim();
		return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
	}

	/** Commits between `from` and `to` (defaults to HEAD) with changed file paths (ADR 0022). */
	async rangeLog(from: string, to = "HEAD", limit = 100): Promise<TicketGitCommit[]> {
		if (!(await this.repository())) return [];
		if (!isSafeRangeRef(from) || !isSafeRangeRef(to)) return [];
		const n = Math.max(1, Math.min(limit, 300));
		const ran = await this.run([
			"-c",
			"core.quotePath=false",
			"log",
			"-n",
			String(n),
			"--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s",
			"--name-status",
			"-z",
			"--end-of-options",
			`${from.trim()}..${to.trim()}`,
			"--",
		]);
		if (ran.code !== 0) return [];
		return parseCommitLogZ(text(ran.out), this.prefix, false);
	}

	/**
	 * The files that differ between a tag, a branch or a commit and the last commit here, and the commits in between with
	 * their whole messages. Where the other side has gone on by itself, it is of that what changed here since the two
	 * parted: what was done over there is not undone here, and a bug mended on both sides alike is no difference. A merge
	 * counts for what it settled itself, not for all it brought in.
	 */
	async filesSince(ref: string): Promise<FilesSince> {
		if (!(await this.repository())) throw new Error("This folder is not in a git repository.");
		const clean = ref.trim();
		const found = clean && !clean.startsWith("-") ? await this.run(["rev-parse", "--verify", "--quiet", "--end-of-options", `${clean}^{commit}`]) : null;
		if (!found || found.code !== 0) throw new Error(`git knows no tag, branch or commit ${clean || "without a name"} here.`);
		const from = text(found.out).trim();
		const parted = await this.run(["merge-base", from, "HEAD"]);
		if (parted.code !== 0) throw new Error(`${clean} and what is here have no commit in common.`);
		const base = text(parted.out).trim();
		const plain = ["-c", "core.quotePath=false"];
		const between = ["--no-renames", "--no-ext-diff", "-z", from, "HEAD", "--", "."];
		const doneHere = from === base ? null : new Set(parseNameStatusZ(await this.done([...plain, "diff", "--name-status", ...between.with(between.indexOf(from), base)])).map(({ path }) => path));
		const changed = parseNameStatusZ(await this.done([...plain, "diff", "--name-status", ...between])).filter(({ path }) => !doneHere || doneHere.has(path));
		// With the ends of lines left out of it, a file that differs in nothing else has no line to count.
		const counted = (await this.done([...plain, "diff", "--numstat", "--ignore-space-at-eol", ...between])).split("\0").map((each) => each.split("\t"));
		const more = new Set(counted.filter(([added, gone]) => added !== "0" || gone !== "0").map((each) => each.slice(2).join("\t")));
		const here = (path: string) => (this.prefix && path.startsWith(this.prefix) ? path.slice(this.prefix.length) : path);
		// Every commit's own changes, and of a merge what it has from none of its parents.
		const log = await this.done([...plain, "log", "-c", "--no-renames", "--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%B", "--name-status", "-z", `${from}..HEAD`, "--"]);
		const commits = parseCommitLogZ(log, this.prefix, false);
		// How many lines a commit put in and took out of each file. Taken back whole, it is the same the other way round.
		const lines = async (sha: string) => new Map((await this.done([...plain, "show", "--format=", "--numstat", "--no-renames", "--no-ext-diff", "-z", sha, "--"])).split("\0").filter((each) => each.includes("\t")).map((each) => { const [added, gone, ...path] = each.trimStart().split("\t"); return [path.join("\t"), [added!, gone!] as const]; }));
		const undone: NonNullable<FilesSince["undone"]> = [];
		for (const { sha: by, subject } of commits) {
			const of = takesBack(subject);
			if (!of || !commits.some((each) => each.sha === of)) continue;
			const [did, back] = await Promise.all([lines(of), lines(by)]);
			undone.push({ by, of, paths: [...did].filter(([path, [added, gone]]) => back.get(path)?.[0] === gone && back.get(path)?.[1] === added).map(([path]) => here(path)) });
		}
		// One that is new and empty has no line to count either, and one whose mode alone changed is changed.
		const modified = changed.filter(({ status }) => status === "M").map(({ path }) => path);
		const modes = modified.some((path) => !more.has(path)) ? text((await this.run([...plain, "diff", "--summary", ...between])).out) : "";
		return {
			files: changed.map(({ status, path }) => ({ path: here(path), change: status === "A" ? "added" : status === "D" ? "deleted" : "changed" })),
			endsOnly: modified.filter((path) => !more.has(path) && !modes.includes(` ${path}`)).map(here),
			commits,
			...(undone.length ? { undone } : {}),
			// One whose change was brought over is here, under another id.
			notHere: Number(await this.done(["rev-list", "--count", "--right-only", "--cherry-pick", `HEAD...${from}`])) || 0,
		};
	}

	/** Paths as git is given them, a hundred to a command: a command line is only so long, on Windows shortest of all. */
	private async batches(paths: string[]): Promise<string[][]> {
		const names = await Promise.all(paths.map((path) => this.here(path)));
		const out: string[][] = [];
		for (let at = 0; at < names.length; at += BATCH) out.push(names.slice(at, at + BATCH));
		return out;
	}

	private async hasCommit(): Promise<boolean> {
		return (await this.run(["rev-parse", "--verify", "-q", "HEAD"])).code === 0;
	}

	/** Puts files into the next commit as they are now: changed, new or gone. */
	async stage(paths: string[], guard?: () => void): Promise<void> {
		for (const some of await this.batches(paths)) await this.done(["add", "-A", "--", ...some], { guard });
	}

	/**
	 * Puts chosen lines of a file's changes into the next commit, or takes them out of it, and leaves the rest and the
	 * file in the folder as they are (ADR 0087). `original` and `proposed` are the two texts the lines were chosen in:
	 * where git or the folder has another one by now it is refused, since the line numbers may mean other lines.
	 */
	async stageParts(path: string, parts: StageParts, guard?: () => void): Promise<void> {
		const { unstage, original, proposed, changes, from } = parts;
		const name = basename(path);
		const does = unstage ? "unstage" : "stage";
		if (!changes.length) throw new Error(`No change is chosen to ${does}.`);
		const gitPath = await this.namedOrRepo(path);
		const top = (await this.repository())!;
		// <mode> <id> <stage> TAB <path>
		const entries = (await this.done(["ls-files", "-s", "-z", "--", gitPath], { cwd: top })).split("\0").filter(Boolean).map((entry) => entry.split("\t")[0]!.split(" "));
		const [mode = "", held = "", side = ""] = entries[0] ?? [];
		if (entries.length > 1 || side !== "0") throw new Error(entries.length ? `${name} is in conflict. Settle it first.` : `Git has no text of ${name} yet: stage the file whole.`);
		if (!mode.startsWith("100")) throw new Error(`${name} is not a text file: ${does} it whole.`);
		const bytes = async (args: string[], missing = false): Promise<Uint8Array> => {
			const ran = await this.run(args);
			if (ran.truncated) throw new Error(`${name} is too large to ${does} in parts: ${does} it whole.`);
			if (ran.code !== 0 && !missing) throw new Error(ran.err.trim() || `git ${args[0]} failed`);
			return ran.code === 0 ? ran.out : new Uint8Array(0);
		};
		const index = await bytes(["cat-file", "blob", held]);
		const other = unstage ? await bytes(["cat-file", "blob", `HEAD:${from ? await this.namedOrRepo(from) : gitPath}`], true) : this.inFolder(path, name);
		if (looksBinary(index) || looksBinary(other)) throw new Error(`${name} is not text: ${does} it whole.`);
		const encoding = unstage ? commonEncoding(index, other) ?? encodingOf(index) : await this.encodingInGit(gitPath, top, index, other, name);
		const staged = decode(index).text;
		const beside = decode(other).text;
		if (!sameLines(staged, unstage ? proposed : original) || !sameLines(beside, unstage ? original : proposed)) throw new Error(`${name} has changed since this was shown. Look again, and choose the lines once more.`);
		const next = withChanges(staged, beside, unstage ? turned(changes) : changes, unstage || /[\r\n]/.test(staged) || !beside.includes("\r\n") ? undefined : await this.endsInGit(gitPath, top));
		// Nothing is left of a file the last commit does not have: it is taken out, and not kept as an empty one.
		if (unstage && !next && !other.length) return this.unstage([path], guard);
		const id = (await this.done(["hash-object", "-w", "--stdin", "--no-filters"], { stdin: encode(next, encoding), guard })).trim();
		await this.done(["update-index", "--cacheinfo", `${mode},${id},${gitPath}`], { cwd: top, guard });
	}

	/** How git ends the lines of a file that has CR LF in the folder: it may be told to keep plain ones. Asked of git itself. */
	private async endsInGit(gitPath: string, top: string): Promise<string | undefined> {
		const idOf = async (line: string, ...how: string[]) => (await this.done(["hash-object", "--stdin", ...how], { cwd: top, stdin: new TextEncoder().encode(line) })).trim();
		return (await idOf("a\r\n", "--path", gitPath)) === (await idOf("a\n", "--no-filters")) ? "\n" : undefined;
	}

	/** A file's bytes as they are in the folder. */
	private inFolder(path: string, name: string): Uint8Array {
		const there = lstatSync(path, { throwIfNoEntry: false });
		if (!there?.isFile()) throw new Error(there ? `${name} is not a text file any more: stage it whole.` : `${name} is no longer in the folder: stage it whole.`);
		return readFileSync(path);
	}

	/**
	 * What a file's text is written in where git holds it. git may be told to keep a file in another form than it has in
	 * the folder: then a line of the folder's cannot be put into git's text as it is.
	 */
	private async encodingInGit(gitPath: string, top: string, index: Uint8Array, folder: Uint8Array, name: string): Promise<Encoding> {
		const said = (await this.done(["check-attr", "-z", "filter", "ident", "working-tree-encoding", "--", gitPath], { cwd: top })).split("\0");
		const set = (attribute: string) => {
			const value = said[said.indexOf(attribute) + 1];
			return Boolean(value) && value !== "unspecified" && value !== "unset";
		};
		if (set("filter") || set("ident")) throw new Error(`Git keeps ${name} in another form than the folder does: stage it whole.`);
		if (set("working-tree-encoding")) return encodingOf(index);
		const both = commonEncoding(index, folder);
		if (!both) throw new Error(`${name} is saved in another encoding than git has it in: stage it whole.`);
		return both;
	}

	/** Takes files out of the next commit, including both sides of staged renames. Their text in the folder stays as it is. */
	async unstage(paths: string[], guard?: () => void): Promise<void> {
		if (!paths.length) return;
		const top = await this.repository();
		if (!top) throw new Error("This folder is not in a git repository.");
		const repoPaths = new Set<string>();
		for (const p of paths) {
			repoPaths.add(await this.namedOrRepo(p));
		}
		const committed = await this.hasCommit();
		if (committed) {
			const renames = await this.stagedRenames();
			for (const r of renames) {
				if (repoPaths.has(r.newPath)) repoPaths.add(r.oldPath);
			}
		}
		const all = [...repoPaths];
		// Before the first commit there is nothing to put the staged file back to: it is only taken out.
		const how = committed ? ["restore", "--staged", "--"] : ["rm", "--cached", "-r", "-q", "--"];
		for (let at = 0; at < all.length; at += BATCH) {
			await this.done([...how, ...all.slice(at, at + BATCH)], { cwd: top, guard });
		}
	}

	/** Makes a commit of what is staged, with the user's own name and any checks their repository runs. Says what git said. */
	async commit(message: string, guard?: () => void): Promise<string> {
		if (!message.trim()) throw new Error("A commit needs a message.");
		const timeoutMs = this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs;
		return (await this.done(["commit", "-m", message], { timeoutMs, guard })).split("\n")[0] ?? "";
	}

	/**
	 * Whether git follows a file, or it is only in the folder. A failure to ask is a failure, and is thrown: it is
	 * not taken for "not followed", on which a file would be sent to the trash.
	 *
	 * A folder with a repository of its own is neither, and is refused: git here has no file of it, so it was "not
	 * followed", and the whole folder went to the trash with its own history, as one new file would.
	 */
	async follows(path: string): Promise<boolean> {
		const scan = scanOwnRepositories(path, { maxRepos: 1 });
		if (scan.repos.length > 0) {
			throw new Error(`${basename(path)} is a folder with a git repository of its own, not a file: nothing of it is discarded or moved to the trash from here.`);
		}
		if (scan.truncated) {
			throw new Error(`${basename(path)} could not be fully checked for nested git repositories: nothing of it is discarded or moved to the trash from here.`);
		}
		return (await this.done(["ls-files", "-z", "--", await this.here(path)])).length > 0;
	}

	/**
	 * Puts a followed file back to what is staged of it (or to the last commit, with nothing staged): the changes
	 * in the folder that are not staged are gone. A file removed from the folder comes back.
	 */
	async discard(path: string, guard?: () => void): Promise<void> {
		await this.done(["restore", "--worktree", "--", await this.here(path)], { guard });
	}

	/**
	 * Settles a file in conflict with one side of it, whole, and stages it: the version here, or the one that comes in.
	 * Where that side has removed the file it is removed.
	 */
	async takeSide(path: string, side: "current" | "incoming", guard?: () => void): Promise<void> {
		const name = await this.here(path);
		// <mode> <id> <stage> TAB <path>: stage 2 is the version here, 3 the one that comes in.
		const held = (await this.done(["ls-files", "-u", "-z", "--", name])).split("\0").map((each) => each.split("\t")[0]!.split(" ")[2]);
		if (!held.some(Boolean)) throw new Error("it is not in conflict any more.");
		if (!held.includes(side === "current" ? "2" : "3")) return void (await this.done(["rm", "-q", "--", name], { guard }));
		await this.done(["checkout", side === "current" ? "--ours" : "--theirs", "--", name], { guard });
		await this.done(["add", "--", name], { guard });
	}

	/** Both sides of a file in conflict, for one that has no marks in it to say so. Null when it is not in conflict. */
	async sides(path: string): Promise<GitSides | null> {
		if (!(await this.repository())) return null;
		const name = await this.here(path);
		const held = new Map((await this.done(["ls-files", "-u", "-z", "--", name])).split("\0").filter(Boolean).map((each) => each.split("\t")[0]!.split(" ")).map(([, id, stage]) => [stage!, id!]));
		if (!held.size) return null;
		const size = async (id?: string) => (id ? Number(await this.done(["cat-file", "-s", id])) : null);
		// As git would store it: its line ends may differ from those in the folder.
		const there = existsSync(path) ? (await this.done(["hash-object", "--", name])).trim() : undefined;
		const folder = there === held.get("2") ? "current" : there === held.get("3") ? "incoming" : "neither";
		return { current: await size(held.get("2")), incoming: await size(held.get("3")), folder };
	}

	/** Single-line Git blame attribution (`git blame -L line,line --porcelain -- <rel>`). Null outside a repo or on untracked files. */
	async blameLine(path: string, line: number): Promise<GitBlameLine | null> {
		const lineNum = Math.floor(Number(line));
		if (!Number.isFinite(lineNum) || lineNum < 1) return null;
		if (!(await this.repository())) return null;
		const relHere = await this.here(path);
		const ran = await this.run(["-c", "core.quotePath=false", "blame", "-L", `${lineNum},${lineNum}`, "--porcelain", "--", relHere]);
		if (ran.code !== 0) return null;
		const lines = text(ran.out).split(/\r?\n/);
		const headMatch = /^([0-9a-f]{40})\b/i.exec(lines[0] ?? "");
		if (!headMatch) return null;
		const sha = headMatch[1]!;
		const shortSha = sha.slice(0, 7);
		let author = "";
		let authorTime = 0;
		let summary = "";
		let filename = "";
		for (const ln of lines.slice(1)) {
			if (ln.startsWith("\t")) break;
			if (ln.startsWith("author ")) author = ln.slice("author ".length).trim();
			else if (ln.startsWith("author-time ")) authorTime = Number(ln.slice("author-time ".length).trim()) || 0;
			else if (ln.startsWith("summary ")) summary = ln.slice("summary ".length).trim();
			else if (ln.startsWith("filename ")) filename = unquoteGitPath(ln.slice("filename ".length));
		}
		const date = authorTime > 0 ? new Date(authorTime * 1000).toISOString().slice(0, 10) : "";
		const ticket = /\b([A-Z]{2,12}-\d+)\b/.exec(summary)?.[1];
		return {
			sha,
			shortSha,
			author,
			date,
			summary,
			...(ticket ? { ticket } : {}),
			...(filename ? { filename } : {}),
		};
	}

	/** Local Git branches sorted with the active branch first, then most recently committed. Null outside a repository. */
	async branches(): Promise<GitBranchesResult | null> {
		if (!(await this.repository())) return null;
		const ran = await this.run([
			"for-each-ref",
			"--sort=-committerdate",
			"--format=%(HEAD)\x1f%(refname:lstrip=2)\x1f%(upstream)\x1f%(upstream:track,nobracket)\x1f%(subject)",
			"refs/heads",
		]);
		if (ran.code !== 0) return null;
		const list: GitBranchInfo[] = [];
		const further: GitBranchesResult["further"] = [];
		for (const ln of text(ran.out).split(/\r?\n/)) {
			if (!ln.trim()) continue;
			const [headMark, name, upstream, track, ...subjectParts] = ln.split("\x1f");
			const cleanName = (name ?? "").trim();
			if (!cleanName) continue;
			const current = (headMark ?? "").trim() === "*";
			const up = (upstream ?? "").trim().replace(/^refs\/(?:heads|remotes)\//, "");
			// What the branch on the remote has gone on by, as last fetched. A branch of this repository is no other place.
			const behind = upstream?.startsWith("refs/remotes/") ? Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0) : 0;
			if (behind) further.push({ name: up, of: cleanName, behind });
			const lastSubject = subjectParts.join(" ").trim();
			list.push({
				name: cleanName,
				current,
				...(up ? { upstream: up } : {}),
				...(lastSubject ? { lastSubject } : {}),
			});
		}
		list.sort((a, b) => Number(b.current) - Number(a.current));
		let current = list.find((b) => b.current)?.name ?? "";
		let alone = 0;
		if (!current) {
			current = await this.headName();
			if (!current) {
				const det = await this.run(["rev-parse", "--short", "HEAD"]);
				if (det.code === 0) current = text(det.out).trim();
				const lone = await this.run(["rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes"]);
				alone = lone.code === 0 ? Number(text(lone.out)) || 0 : 0;
			}
		}
		const all = await this.branchesElsewhere();
		const here = new Map(list.map((each) => [each.name, each]));
		// One that was pushed without being tied to the remote's has gone on there all the same.
		const loose = all.filter((each) => here.has(each.name) && !here.get(each.name)!.upstream).slice(0, LOOSE_BRANCHES);
		const counts = await Promise.all(loose.map((each) => this.run(["rev-list", "--count", `refs/heads/${each.name}..refs/remotes/${each.remote}/${each.name}`])));
		loose.forEach((each, at) => {
			const behind = counts[at]!.code === 0 ? Number(text(counts[at]!.out)) : 0;
			if (behind) further.push({ name: `${each.remote}/${each.name}`, of: each.name, behind });
		});
		return { current, branches: list, remote: all.filter((each) => !here.has(each.name)), further, ...(alone ? { alone } : {}) };
	}

	/**
	 * A branch that is meant, one of here by its name or one of a remote by its whole name (`refs/remotes/origin/labels`),
	 * as last fetched: as git is asked for it, and as people name it. Null where there is none.
	 */
	private async branchAt(said: string): Promise<{ ref: string; name: string; remote: boolean } | null> {
		const clean = said.trim();
		const remote = clean.startsWith("refs/remotes/");
		const name = remote ? clean.slice("refs/remotes/".length) : clean;
		const ref = remote ? clean : `refs/heads/${clean}`;
		return isSafeBranchName(name) && (await this.run(["show-ref", "--verify", "--quiet", ref])).code === 0 ? { ref, name, remote } : null;
	}

	/** What the remotes had when they were asked last. */
	private async branchesElsewhere(): Promise<GitBranchesResult["remote"]> {
		const remotes = await this.remotes();
		if (!remotes.length) return [];
		const ran = await this.run(["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)\x1f%(symref)\x1f%(subject)", "refs/remotes"]);
		if (ran.code !== 0) return [];
		return text(ran.out)
			.split(/\r?\n/)
			.flatMap((line) => {
				const [full = "", points, ...subject] = line.split("\x1f");
				// The name of a remote may have a slash in it, and so may that of a branch.
				const remote = remotes.filter((each) => full.startsWith(`${each}/`)).sort((a, b) => b.length - a.length)[0];
				if (!remote || points) return [];
				const name = full.slice(remote.length + 1);
				return [{ name, remote, ...(subject.join(" ").trim() ? { lastSubject: subject.join(" ").trim() } : {}) }];
			});
	}

	/** Why a branch, a tag or a commit was not switched to, "" where git said nothing. */
	private notSwitched(ran: Ran, locked: boolean): string {
		const said = (ran.err || text(ran.out)).trim();
		return inTheWay("Could not switch.", said, ", then switch again", { locked, prefix: this.prefix }) || said;
	}

	/** Switches to an existing local Git branch, or makes the one a remote has, after validating the ref name safely. */
	async checkout(branch: string, guard?: () => void, remote?: string, locked = false): Promise<GitActionResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const clean = branch.trim();
		if (!isSafeBranchName(clean)) {
			return { ok: false, message: `Invalid branch name: ${branch}` };
		}
		if (remote) {
			if (!(await this.remotes()).includes(remote)) return { ok: false, message: `There is no remote ${remote} here.` };
			const there = `refs/remotes/${remote}/${clean}`;
			if ((await this.run(["show-ref", "--verify", "--quiet", there])).code !== 0) return { ok: false, message: `${remote} has no branch ${clean} any more, as last fetched.` };
			if ((await this.run(["show-ref", "--verify", "--quiet", `refs/heads/${clean}`])).code === 0) return { ok: false, message: `There is a branch ${clean} already.` };
			const made = await this.run(["switch", "-c", clean, "--track", there], { guard });
			if (made.code !== 0) return { ok: false, message: this.notSwitched(made, locked) || `Could not switch to ${remote}/${clean}.` };
			return { ok: true, message: `Switched to ${clean}, made here from ${remote}/${clean}.` };
		}
		const check = await this.run(["show-ref", "--verify", "--quiet", `refs/heads/${clean}`]);
		if (check.code !== 0) return { ok: false, message: `Local branch "${clean}" was not found.` };
		let ran = await this.run(["switch", "--no-guess", "--", clean], { guard });
		if (ran.code !== 0 && /not a git command|unknown option/i.test(ran.err)) {
			ran = await this.run(["checkout", clean, "--"], { guard });
		}
		const msg = (ran.err || text(ran.out)).trim();
		if (ran.code !== 0) return { ok: false, message: this.notSwitched(ran, locked) || `Could not switch to branch '${clean}'.` };
		return { ok: true, message: msg || `Switched to branch '${clean}'.` };
	}

	/** Checks out a tag, a commit or where a branch stands, by itself and on no branch. What is not committed comes along, or git refuses. */
	async checkoutAt(place: string, guard?: () => void, locked = false): Promise<GitActionResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const at = place.trim();
		const said = at.replace(/^refs\/(?:tags|heads|remotes)\//, "");
		if (!isPlace(at) || (await this.run(["rev-parse", "--verify", "--quiet", `${at}^{commit}`])).code !== 0) return { ok: false, message: `There is no ${said} here.` };
		const ran = await this.run(["switch", "--detach", at], { guard });
		if (ran.code !== 0) return { ok: false, message: this.notSwitched(ran, locked) || `Could not switch to ${said}.` };
		const id = text((await this.run(["rev-parse", "--short", "HEAD"])).out).trim();
		return { ok: true, message: `Switched to ${at.startsWith("refs/") ? `${said}, commit ${id}` : id}, on no branch.` };
	}

	/** Makes a branch where the folder stands now, or at a tag, a branch or a commit, and goes to it. What is not committed comes along. */
	async createBranch(branch: string, guard?: () => void, from?: string): Promise<GitActionResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const clean = branch.trim();
		if (!isSafeBranchName(clean)) return { ok: false, message: `${branch || "That"} cannot be a branch's name.` };
		if ((await this.run(["show-ref", "--verify", "--quiet", `refs/heads/${clean}`])).code === 0) return { ok: false, message: `There is a branch ${clean} already.` };
		const start = from?.trim();
		if (start && !isPlace(start)) return { ok: false, message: `There is no ${from} here.` };
		const ran = await this.run(["switch", "--no-track", "-c", clean, ...(start ? [start] : [])], { guard });
		if (ran.code !== 0) return { ok: false, message: inTheWay(`The branch ${clean} was not made.`, ran.err, " first", { prefix: this.prefix }) || ran.err.trim() || `The branch ${clean} could not be made.` };
		return { ok: true, message: `Made the branch ${clean} and switched to it.` };
	}

	/** Brings a branch, one of here or a remote's as last fetched, into the one that is checked out. Where the two changed the same lines, git's marks are left in the files. */
	async merge(branch: string, guard?: () => void, how?: GitMergeHow): Promise<GitMergeResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const other = await this.branchAt(branch);
		if (!other) return { ok: false, message: `There is no branch ${branch.replace(/^refs\/remotes\//, "")} here.` };
		const { ref, name: clean } = other;
		const under = this.merging();
		if (under) return { ok: false, message: `A ${under.step ?? "merge"} is under way. Commit it or give it up first.` };
		const branches = await this.branches();
		const here = branches?.current || "this commit";
		const waiting = await this.missing("HEAD", ref);
		if (!waiting && (await this.hasCommit())) return { ok: true, message: `${here} has all of ${clean} already.` };
		// Nothing of its own: git would move the branch on, and the history would not say that there was another one.
		const onward = (await this.hasCommit()) && (await this.run(["merge-base", "--is-ancestor", "HEAD", ref])).code === 0;
		const isSet = async () => Boolean(await this.setting("merge.ff")) || (branches?.current ? /--(?:no-)?ff\b/.test(await this.setting(`branch.${branches.current}.mergeOptions`)) : false);
		if (onward && !how && !(await isSet())) return { ok: false, forward: true, message: `${here} has nothing that ${clean} does not have.` };
		// By its whole name where a tag, or for one of a remote a branch, is called the same, which would be merged in its
		// place. Else by its own: git writes it at the end of each conflict. The words are git's own for a branch.
		const same = await Promise.all(["tags", ...(other.remote ? ["heads"] : [])].map((kind) => this.run(["show-ref", "--verify", "--quiet", `refs/${kind}/${clean}`])));
		const taken = same.some((ran) => ran.code === 0);
		const words = `Merge ${other.remote ? "remote-tracking " : ""}branch '${clean}'${/^(?:main|master)$/.test(here) ? "" : ` into ${here}`}`;
		const ran = await this.run(["merge", ...(how && onward ? [how === "commit" ? "--no-ff" : "--ff"] : []), "--no-edit", "-m", words, taken ? ref : clean], { guard, timeoutMs: this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs });
		if (ran.code === 0) {
			const moved = onward && (await this.run(["rev-parse", "HEAD"])).out.toString() === (await this.run(["rev-parse", ref])).out.toString();
			const met = await this.putBackSaid();
			if (met) return { ok: false, conflict: true, message: `Merged ${clean} into ${here}. ${met}` };
			return { ok: true, message: moved ? `${here} was moved on to ${clean}: ${commits(waiting)}, and no merge commit.` : `Merged ${clean} into ${here}${waiting ? `: ${commits(waiting)}` : ""}.` };
		}
		const said = `${text(ran.out)}\n${ran.err}`.trim();
		if (/^CONFLICT /m.test(said)) {
			const open = [...new Set(await this.pathsSaid(["diff", "--name-only", "--diff-filter=U", "-z"]))];
			return { ok: false, conflict: true, message: `The merge of ${clean} into ${here} is not finished: ${this.conflictsSaid(open)}` };
		}
		// A hook or a key to sign with can stop the commit alone: the merge is here by then.
		if (this.merging()) return { ok: false, staged: true, message: `${clean} is merged and staged, but git did not commit it. Commit it, or give the merge up. git said: ${said}` };
		return { ok: false, message: inTheWay(`${clean} was not merged.`, said, " first", { prefix: this.prefix, fresh: !(await this.hasCommit()) }) || `${clean} was not merged. git said: ${said}` };
	}

	/**
	 * The commits of a branch whose change is not here, the newest first: what can be brought over one by one. Merges have
	 * no change of their own. Under them are the last of those that were brought over (`brought`), though they have another
	 * id here: one that was taken back since is wanted again, and git does not know of that.
	 */
	async commitsToPick(branch: string, limit = 100): Promise<(TicketGitCommit & { brought?: true })[]> {
		if (!(await this.repository())) throw new Error("This folder is not in a git repository.");
		const from = await this.branchAt(branch);
		if (!from) throw new Error(`There is no branch ${branch.replace(/^refs\/remotes\//, "")} here.`);
		const beside = `HEAD...${from.ref}`;
		const log = async (args: string[]) => parseCommitLogZ(await this.done(["-c", "core.quotePath=false", "log", "--format=%x1e%H%x1f%h%x1f%ct%x1f%an%x1f%s", "--name-status", "-z", ...args]), this.prefix, false);
		const [fresh, marked] = await Promise.all([
			log(["-n", String(Math.max(1, Math.min(limit, 300))), "--no-merges", "--cherry-pick", "--right-only", "--end-of-options", beside, "--"]),
			this.done(["rev-list", "--no-merges", "--cherry-mark", "--right-only", "--end-of-options", beside, "--"]),
		]);
		const same = marked.split(/\r?\n/).filter((line) => line.startsWith("=")).slice(0, 30).map((line) => line.slice(1));
		const brought = same.length ? await log(["--no-walk", "--end-of-options", ...same, "--"]) : [];
		return [...fresh, ...brought.map((commit) => ({ ...commit, brought: true as const }))];
	}

	/** Files in conflict in a sentence: "a.ssl is in conflict. Settle it, then commit." One above the open folder is not in the panel, and that is said. */
	private conflictsSaid(open: readonly string[]): string {
		return `${open.length === 1 ? `${namesSaid(open)} is` : `${open.length} files are`} in conflict. Settle ${open.length === 1 ? "it" : "them"}, then commit.${aboveSaid(open, this.prefix)}`;
	}

	/**
	 * Brings one commit over to the branch that is checked out, with its message and who made it. Conflicts are left in the
	 * files, as with a merge. A commit that a remote's branch has is named in the message, in git's own line for that; the
	 * number of any other says nothing to a colleague, and is another one after the next amend (ADR 0126).
	 */
	async cherryPick(sha: string, guard?: () => void): Promise<GitMergeResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const id = sha.trim();
		const known = /^[0-9a-f]{7,40}$/i.test(id) ? await this.run(["log", "-1", "--format=%h%x1f%P%x1f%s", "--end-of-options", id, "--"]) : null;
		if (!known || known.code !== 0) return { ok: false, message: `There is no commit ${sha} here.` };
		const [short = id, parents = "", subject = ""] = text(known.out).trim().split("\x1f");
		const name = `${short} "${subject}"`;
		if (parents.trim().includes(" ")) return { ok: false, message: `${name} is a merge. Bring its commits over one by one, or merge its branch.` };
		const under = this.merging();
		if (under) return { ok: false, message: `A ${under.step ?? "merge"} is under way. Commit it or give it up first.` };
		const here = (await this.branches())?.current || "this commit";
		const from = (await this.heldBy(id)).remote ? ["-x"] : [];
		const ran = await this.run(["cherry-pick", ...from, "--end-of-options", id], { guard, timeoutMs: this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs });
		if (ran.code === 0) return { ok: true, message: `Brought ${name} over to ${here}.` };
		const said = `${text(ran.out)}\n${ran.err}`.trim();
		const open = [...new Set(await this.pathsSaid(["diff", "--name-only", "--diff-filter=U", "-z"]))];
		if (open.length && this.merging()) return { ok: false, conflict: true, message: `${name} is not yet brought over to ${here}: ${this.conflictsSaid(open)}` };
		if (this.merging()) {
			// A hook or a key to sign with can stop the commit alone: the change is here by then.
			if ((await this.pathsSaid(["diff", "--cached", "--name-only", "-z"])).length) return { ok: false, staged: true, message: `What ${name} changes is here and staged, but git did not commit it. Commit it, or give the cherry-pick up. git said: ${said}` };
			// Its change is here already: git stops with nothing to commit, and is told to go on without it.
			await this.done(["cherry-pick", "--skip"], { guard });
			return { ok: true, message: `${here} has what ${name} changes already.` };
		}
		return { ok: false, message: inTheWay(`${name} was not brought over.`, said, " first", { prefix: this.prefix }) || `${name} was not brought over. git said: ${said}` };
	}

	/**
	 * Takes back what one commit did, and leaves that staged with git's message for it: it is looked at and committed
	 * like any change, or given up. The commit itself stays in the history.
	 */
	async revert(sha: string, guard?: () => void): Promise<GitMergeResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const id = sha.trim();
		const known = /^[0-9a-f]{7,40}$/i.test(id) ? await this.run(["log", "-1", "--format=%h%x1f%P%x1f%s", "--end-of-options", id, "--"]) : null;
		if (!known || known.code !== 0) return { ok: false, message: `There is no commit ${sha} here.` };
		const [short = id, parents = "", subject = ""] = text(known.out).trim().split("\x1f");
		const name = `${short} "${subject}"`;
		if (parents.trim().includes(" ")) return { ok: false, message: `${name} is a merge. Revert its commits one by one.` };
		const under = this.merging();
		if (under) return { ok: false, message: `A ${under.step ?? "merge"} is under way. Commit it or give it up first.` };
		// git would mix the two, and they would be one commit.
		if ((await this.pathsSaid(["diff", "--cached", "--name-only", "-z"])).length) return { ok: false, message: `${name} was not reverted: there are staged changes, which would go into the same commit. Commit or unstage them first.` };
		const ran = await this.run(["revert", "--no-commit", "--end-of-options", id], { guard, timeoutMs: this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs });
		const said = `${text(ran.out)}\n${ran.err}`.trim();
		const open = [...new Set(await this.pathsSaid(["diff", "--name-only", "--diff-filter=U", "-z"]))];
		if (open.length && this.merging()) return { ok: false, conflict: true, message: `What ${name} did is not yet taken back: ${this.conflictsSaid(open)}` };
		if (ran.code !== 0) return { ok: false, message: inTheWay(`${name} was not reverted.`, said, " first", { prefix: this.prefix }) || `${name} was not reverted. git said: ${said}` };
		if (!(await this.pathsSaid(["diff", "--cached", "--name-only", "-z"])).length) {
			await this.done(["revert", "--abort"], { guard });
			return { ok: false, message: `Nothing of what ${name} did is here any more.` };
		}
		return { ok: true, message: `What ${name} did is taken back and staged. Look at it, then commit.` };
	}

	/** Gives a commit a name that stays, the last one when none is said. Only on this machine, until it is pushed. */
	async createTag(tag: string, sha?: string, guard?: () => void, message = ""): Promise<GitActionResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const clean = tag.trim();
		if (!isSafeBranchName(clean)) return { ok: false, message: `${tag || "That"} cannot be a tag's name.` };
		const at = sha?.trim() || "HEAD";
		if (at !== "HEAD" && !/^[0-9a-f]{7,40}$/i.test(at)) return { ok: false, message: `There is no commit ${at} here.` };
		const found = await this.run(["log", "-1", "--format=%h%x1f%s", "--end-of-options", at, "--"]);
		if (found.code !== 0) return { ok: false, message: at === "HEAD" ? "There is no commit to tag yet." : `There is no commit ${at} here.` };
		if ((await this.run(["show-ref", "--verify", "--quiet", `refs/tags/${clean}`])).code === 0) return { ok: false, message: `There is a tag ${clean} already.` };
		// Its words are kept as they are written: git takes a line that begins with # out of them otherwise.
		const says = message.trim() ? ["--annotate", "--cleanup=whitespace", `--message=${message.trim()}`] : [];
		const ran = await this.run(["tag", "--no-sign", ...says, "--end-of-options", clean, at], { guard });
		if (ran.code !== 0) return { ok: false, message: `The tag ${clean} was not made. git said: ${ran.err.trim()}` };
		const [short, subject] = text(found.out).trim().split("\x1f");
		return { ok: true, message: `Tagged ${short} "${subject}" as ${clean}.` };
	}

	/** Takes a tag away on this machine. The commit stays, and so does the tag on a remote that has it. */
	async deleteTag(tag: string, guard?: () => void): Promise<GitActionResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		const clean = tag.trim();
		const at = isSafeBranchName(clean) ? await this.run(["rev-parse", "--short", "--verify", "--quiet", `refs/tags/${clean}^{commit}`]) : null;
		if (!at || at.code !== 0) return { ok: false, message: `There is no tag ${tag} here.` };
		const ran = await this.run(["tag", "-d", "--end-of-options", clean], { guard });
		return ran.code === 0 ? { ok: true, message: `Removed the tag ${clean}, which was at ${text(at.out).trim()}.` } : { ok: false, message: `The tag ${clean} was not removed. git said: ${ran.err.trim()}` };
	}

	/** Sends one tag to a remote: a push of the branch does not take it along. */
	async pushTag(tag: string, to?: string, guard?: () => void): Promise<GitRemoteResult> {
		return this.withRemote(async (remotes) => {
			const clean = tag.trim();
			if (!isSafeBranchName(clean) || (await this.run(["show-ref", "--verify", "--quiet", `refs/tags/${clean}`])).code !== 0) return { ok: false, message: `There is no tag ${tag} here.` };
			const followed = (await this.branchHere())?.remote;
			const remote = to || (followed && remotes.includes(followed) ? followed : remotes.length === 1 ? remotes[0]! : "");
			if (!remote) return { ok: false, stop: "choose", message: "Which remote should it go to?", remotes };
			if (!remotes.includes(remote)) return { ok: false, message: `There is no remote named ${remote}.` };
			const ran = await this.aside(["push", "--end-of-options", remote, `refs/tags/${clean}:refs/tags/${clean}`], { guard });
			const said = withoutSecrets(ran.err);
			if (ran.code !== 0) return /already exists/.test(ran.err) ? { ok: false, message: `${remote} has a tag ${clean} already, at another commit. It was left as it is.`, said } : this.failed("push", ran);
			return { ok: true, message: /Everything up-to-date/i.test(said) ? `${remote} has the tag ${clean} already.` : `Pushed the tag ${clean} to ${remote}.`, said };
		});
	}

	/** The paths a question to git is answered with, from the repository's top. */
	private async pathsSaid(args: string[]): Promise<string[]> {
		return (await this.done(["-c", "core.quotePath=false", ...args])).split("\0").filter(Boolean);
	}

	/**
	 * Files that are staged and are none of the merge's: a change from before it that "Stage all" took along. Giving the
	 * merge up puts every staged file back to the last commit, and that change was gone. A file renamed here is the
	 * merge's where the other side changed it by its old name. The same goes for a commit that is brought over.
	 */
	private async stagedBeside(step?: GitStep): Promise<string[]> {
		// The other side: from where the two parted for a merge, and what the one commit did for the rest.
		const head = step === "cherry-pick" ? "CHERRY_PICK_HEAD" : step === "revert" ? "REVERT_HEAD" : "";
		const merged = new Set(await this.pathsSaid(head ? ["show", "--format=", "--name-only", "--no-renames", "-z", head] : ["diff", "--name-only", "--no-renames", "-z", "HEAD...MERGE_HEAD"]));
		const ours = parseNameStatusZ(await this.done(["-c", "core.quotePath=false", "diff", "--name-status", "-M", "-z", ...(head ? [head, "HEAD"] : ["MERGE_HEAD...HEAD"])]));
		for (const { path, oldPath } of ours) if (oldPath && merged.has(oldPath)) merged.add(path);
		return (await this.pathsSaid(["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=ACDMT", "-z"])).filter((path) => !merged.has(path));
	}

	/** What is staged of some files, in the form git takes it back in. */
	private async stagedAs(paths: readonly string[], top: string): Promise<string> {
		let out = "";
		for (let at = 0; at < paths.length; at += BATCH) {
			const some = paths.slice(at, at + BATCH);
			const held = (await this.done(["ls-files", "-s", "-z", "--", ...some], { cwd: top })).split("\0").filter(Boolean);
			const there = new Set(held.map((entry) => entry.slice(entry.indexOf("\t") + 1)));
			out += [...held, ...some.filter((path) => !there.has(path)).map((path) => `0 ${"0".repeat(40)}\t${path}`)].map((entry) => `${entry}\0`).join("");
		}
		return out;
	}

	/**
	 * Gives a merge that is not finished up, and puts its files back as they were before it, with what was changed in them
	 * since. What else was changed stays, and so do the commits that were brought over or taken back before this one.
	 */
	async abortMerge(guard?: () => void): Promise<GitActionResult> {
		const top = await this.repository();
		const now = top ? this.merging() : undefined;
		if (!top || !now) return { ok: false, message: "No merge is under way." };
		const what = now.step ?? "merge";
		const rest = now.toCome ? ` ${now.toCome === 1 ? "The commit" : `The ${now.toCome} commits`} still to come ${now.toCome === 1 ? "is" : "are"} left out, and those before stay.` : "";
		let before = "";
		try {
			if (now.between) {
				await this.done([what, "--quit"], { guard });
				return { ok: true, message: `The ${what} was given up.${rest}` };
			}
			// Which side of a merge it goes by is known to git alone, and so is which of the staged files are its own.
			if (now.step && (await this.done(["log", "-1", "--format=%P", now.step === "revert" ? "REVERT_HEAD" : "CHERRY_PICK_HEAD"])).trim().includes(" ")) return { ok: false, message: `This ${what} is of a merge, and was begun in a terminal. Commit it, or give it up there: git ${what} --abort` };
			const beside = await this.stagedBeside(now.step);
			// git does not give up a file that was changed again after it was staged. What it is now goes with the rest.
			const again = new Set(await this.pathsSaid(["diff", "--name-only", "--no-renames", "--diff-filter=MDT", "-z"]));
			const mine = (await this.pathsSaid(["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=ACDMT", "-z"])).filter((path) => again.has(path) && !beside.includes(path));
			before = await this.stagedAs([...beside, ...mine], top);
			for (let at = 0; at < beside.length; at += BATCH) await this.done(["restore", "--staged", "--", ...beside.slice(at, at + BATCH)], { cwd: top, guard });
			for (let at = 0; at < mine.length; at += BATCH) await this.done(["add", "-A", "--", ...mine.slice(at, at + BATCH)], { cwd: top, guard });
			// Told to abort one of several, git takes back the commits before it too.
			if (now.toCome) await this.done(["reset", "--merge"], { guard }).then(() => this.done([what, "--quit"], { guard }));
			else await this.done([what, "--abort"], { guard });
			return { ok: true, message: `The ${what} was given up: its files are as they were before it.${rest}${beside.length ? ` What you changed in ${namesSaid(beside)} is still there.` : ""}` };
		} catch (e: any) {
			if (before) await this.run(["update-index", "-z", "--index-info"], { cwd: top, stdin: new TextEncoder().encode(before), guard }).catch(() => undefined);
			return { ok: false, message: `The ${what} could not be given up. git said: ${String(e?.message ?? e).trim()}` };
		}
	}

	/**
	 * Runs a stash of chosen files with nothing else staged, and puts the rest of what was staged back after it. git
	 * stashes all that is staged whatever it is told to take, and a renamed file is two to it, of which the old one is
	 * not to be found while the renaming is staged.
	 */
	private async besideStaged(top: string, chosen: readonly string[], run: (paths: readonly string[]) => Promise<Ran>, guard?: () => void): Promise<Ran> {
		if (!(await this.hasCommit())) return run(chosen);
		const took = new Set(chosen);
		for (const { oldPath, newPath } of await this.stagedRenames()) if (took.has(newPath)) took.add(oldPath);
		const renamed = took.size > chosen.length;
		const staged = await this.pathsSaid(["diff", "--cached", "--name-only", "--no-renames", "-z"]);
		const others = staged.filter((path) => !took.has(path));
		if (!others.length && !renamed) return run(chosen);
		const index = (await this.done(["write-tree"], { guard })).trim();
		const each = async (paths: readonly string[], how: string[]) => {
			for (let at = 0; at < paths.length; at += BATCH) await this.done(["restore", "--staged", ...how, "--", ...paths.slice(at, at + BATCH)], { cwd: top });
		};
		let ran: Ran | undefined;
		try {
			await each(renamed ? staged : others, []);
			ran = await run([...took]);
			return ran;
		} finally {
			await each(ran?.code === 0 ? others : staged, [`--source=${index}`]);
		}
	}

	/**
	 * Pushes, pops, applies (optionally targeting a validated `stash@{n}` ref), or lists local Git stash entries. "drop"
	 * throws one away, and "store" puts that one's commit back in the list, which git keeps for some weeks.
	 */
	async stash(action: GitStashAction, message?: string, guard?: () => void, options: GitStashOptions = {}): Promise<GitStashResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		if (action === "list") {
			const ran = await this.run(["stash", "list", "--format=%gd\x1f%H\x1f%gs"]);
			if (ran.code !== 0) {
				return { ok: false, message: (ran.err || text(ran.out)).trim() || "git stash list failed", entries: [] };
			}
			const entries: { ref: string; message: string; id?: string }[] = [];
			for (const ln of text(ran.out).split(/\r?\n/)) {
				if (!ln.trim()) continue;
				const [ref, id, ...rest] = ln.split("\x1f");
				if (ref?.trim()) entries.push({ ref: ref.trim(), message: rest.join(" ").trim(), id });
			}
			return {
				ok: true,
				message: entries.length ? `${entries.length} stash ${entries.length === 1 ? "entry" : "entries"}.` : "No stash entries.",
				entries,
			};
		}
		if (action === "push") {
			const cleanMsg = message?.trim();
			/**
			 * Below the repository's top a stash takes the workspace's folder and nothing else: without a path it took
			 * every change in the repository, also in folders the workspace does not show. The path is "." read the
			 * usual way, not as a literal name: told to read names literally, git 2.43 stashes the folder's changes
			 * and then throws away the changes outside it. Nor may a stash of everything be told so: what puts the new
			 * files aside is a call of git's own with the path ":/", which then is no file, and they stay where they are.
			 */
			const push = (places: readonly string[]) => this.run([
				"--no-literal-pathspecs",
				"stash",
				"push",
				...(options.untracked ? ["--include-untracked"] : []),
				...(cleanMsg ? ["-m", cleanMsg] : []),
				...(places.length ? ["--", ...places] : []),
			], { guard });
			const chosen = options.paths ? await Promise.all(options.paths.map((path) => this.namedOrRepo(path))) : undefined;
			const top = await this.repository();
			const ran = chosen && top ? await this.besideStaged(top, chosen, (paths) => push(paths.map((path) => `:(top,literal)${path}`)), guard) : await push(this.prefix ? ["."] : []);
			const out = (text(ran.out) || ran.err).trim();
			// A folder in which git follows no file has nothing a stash could hold.
			if (ran.code !== 0 && this.prefix && /did not match any file/i.test(out)) return { ok: false, message: "No local changes to save." };
			if (ran.code !== 0) return { ok: false, message: out || "git stash push failed." };
			if (/no local changes to save/i.test(out)) return { ok: false, message: "No local changes to save." };
			const held = await this.run(["stash", "show", "--include-untracked", "--name-only", "-z", "stash@{0}"]);
			const files = chosen?.length ?? (held.code === 0 ? text(held.out).split("\0").filter(Boolean).length : 0);
			return { ok: true, message: `Stashed ${files ? `the changes of ${files} ${files === 1 ? "file" : "files"}` : "the changes"}${cleanMsg ? `: ${cleanMsg}` : ""}.` };
		}
		if (action === "pop" || action === "apply") {
			const rawRef = message?.trim();
			if (rawRef !== undefined && rawRef !== "" && !isSafeStashRef(rawRef)) {
				return { ok: false, message: `Invalid stash reference: ${message}` };
			}
			const ref = rawRef || "stash@{0}";
			// Of one that was chosen from a list: the same name is another stash as soon as somebody stashes something.
			if (options.id && text((await this.run(["rev-parse", "--verify", "--quiet", ref])).out).trim() !== options.id) return { ok: false, message: `${STASHES_MOVED} Nothing was put back.` };
			const listed = await this.run(["log", "-g", "-1", "--format=%H%x1f%gs", ref]);
			const [id = "", subject = ""] = listed.code === 0 ? text(listed.out).trim().split("\x1f") : [];
			const name = stashName(subject);
			const ran = await this.run(rawRef ? ["stash", action, rawRef] : ["stash", action], { guard });
			const which = name ? `The stash "${name}"` : "The stash";
			if (ran.code !== 0) {
				const said = `${text(ran.out)}\n${ran.err}`.trim();
				if (/^CONFLICT /m.test(said)) return { ok: false, message: `${which} is back, and in some files it met other changes: settle those. The stash is kept until you drop it.` };
				// Its new files git puts back also where a changed one is in the way of the rest.
				const { back, missing } = await this.newFilesOf(ref);
				const barred = inTheWay(back.length ? `Of ${which[0]!.toLowerCase()}${which.slice(1)} only ${namesSaid(back)} ${back.length === 1 ? "is" : "are"} back.` : `${which} was not put back.`, said, " first", { prefix: this.prefix });
				if (barred) return { ok: false, message: barred };
				if (/could not restore untracked files/i.test(said)) {
					// One that is here as the stash has it came back before.
					if (back.length && !missing.length) {
						// All of it is back, so a pop takes it off the list, as git would have if it knew.
						const gone = action === "pop" && (await this.stash("drop", ref, guard, { id })).ok;
						return { ok: true, message: `${which} is back in the files${gone ? "" : ", and kept in the list too"}.` };
					}
					// Git names those in between, among a whole status. A folder in the place of a file, or a file in that of a folder, it does not.
					const named = new Set([...said.matchAll(/^(.+) already exists, no checkout$/gm)].map(([, path]) => path));
					const isHere = missing.length > 0 && missing.every((path) => named.has(path));
					return { ok: false, message: `${which} is back, but not ${missing.length ? namesSaid(missing) : "all of its new files"}: ${isHere ? (missing.length === 1 ? "a file of that name is here already" : "files of those names are here already") : "something else is in the way"}. The stash is kept, with what it has of ${missing.length === 1 ? "it" : "them"}.` };
				}
				if (/No stash entries found/i.test(said)) return { ok: false, message: "Nothing is stashed." };
				return { ok: false, message: said || `git stash ${action} failed.` };
			}
			return { ok: true, message: action === "pop" ? `${which} is back in the files.` : `${which} is back in the files, and kept in the list too.` };
		}
		if (action === "drop" || action === "store") {
			const said = message?.trim() ?? "";
			const id = options.id ?? "";
			if (!/^[0-9a-f]{40,64}$/.test(id) || (action === "drop" && !isSafeStashRef(said))) return { ok: false, message: `Invalid stash reference: ${said || id}` };
			if (action === "store") {
				const ran = await this.run(["stash", "store", "-m", said || "WIP", id], { guard });
				return ran.code === 0 ? { ok: true, message: `The stash "${stashName(said) || "WIP"}" is in the list again.` } : { ok: false, message: ran.err.trim() || "git stash store failed." };
			}
			const now = await this.run(["rev-parse", "--verify", "--quiet", said]);
			if (text(now.out).trim() !== id) return { ok: false, message: DROP_MOVED };
			const name = stashName(text((await this.run(["log", "-g", "-1", "--format=%gs", said])).out).trim());
			const ran = await this.run(["stash", "drop", said], { guard });
			if (ran.code !== 0) return { ok: false, message: ran.err.trim() || "git stash drop failed." };
			// One stashed in between, here or in a terminal, moves the others down: git says which one it took, and that goes back.
			const taken = /\(([0-9a-f]{40,64})\)\s*$/.exec(text(ran.out))?.[1];
			if (!taken || taken === id) return { ok: true, message: `Dropped the stash "${name}".` };
			const subject = text((await this.run(["log", "-1", "--format=%s", taken])).out).trim();
			const back = await this.run(["stash", "store", "-m", subject || "WIP", taken], { guard });
			return { ok: false, message: back.code === 0 ? DROP_MOVED : `The stash "${stashName(subject)}" was dropped in place of the one that was shown. "git stash store ${taken}" in a terminal brings it back.` };
		}
		return { ok: false, message: `Unsupported stash action: ${String(action)}` };
	}

	/** The new files of a stash: those that are here as it has them, and the others. Git tells that itself, with an index of the stash's own: links, line ends and filters are its business. */
	private async newFilesOf(stash: string): Promise<{ back: string[]; missing: string[] }> {
		const top = await this.repository();
		const none = { back: [], missing: [] };
		if (!top) return none;
		const beside = mkdtempSync(join(tmpdir(), "ssl-studio-stash-"));
		const at = { cwd: top, index: join(beside, "index") };
		try {
			if ((await this.run(["read-tree", `${stash}^3`], at)).code !== 0) return none;
			await this.run(["update-index", "-q", "--refresh"], at);
			const [held, other] = [await this.run(["ls-files", "-z"], at), await this.run(["diff-files", "--name-only", "-z"], at)];
			if (held.code !== 0 || other.code !== 0) return none;
			const missing = new Set(text(other.out).split("\0").filter(Boolean));
			return { back: text(held.out).split("\0").filter((path) => path && !missing.has(path)), missing: [...missing] };
		} finally {
			rmSync(beside, { recursive: true, force: true });
		}
	}

	/** A rebase that has begun and not ended, by where git keeps it; also one that was left lying. A `git am` that waits looks the same. */
	private rebasing(): "rebase-merge" | "rebase-apply" | undefined {
		return (["rebase-merge", "rebase-apply"] as const).find((name) => this.gitDir && existsSync(join(this.gitDir, name)));
	}

	/** One value of git's configuration; "" when it is not set. */
	private async setting(key: string): Promise<string> {
		const ran = await this.run(["config", "--get", key]);
		return ran.code === 0 ? text(ran.out).trim() : "";
	}

	/** The remotes this repository knows. A name git would read as an option is not one of them. */
	async remotes(): Promise<string[]> {
		if (!(await this.repository())) return [];
		const ran = await this.run(["remote"]);
		if (ran.code !== 0) return [];
		return text(ran.out).split(/\r?\n/).map((name) => name.trim()).filter((name) => name && !name.startsWith("-"));
	}

	/**
	 * The name of the branch that is checked out, "" for a commit by itself. Not in git's own short form: where a tag
	 * has the same name that is "heads/rel", which is no branch to merge, to follow or to push to.
	 */
	private async headName(): Promise<string> {
		const ran = await this.run(["symbolic-ref", "--quiet", "HEAD"]);
		return ran.code === 0 ? text(ran.out).trim().replace(/^refs\/heads\//, "") : "";
	}

	/** The branch that is checked out, and what it follows. Null when a commit is checked out by itself. */
	private async branchHere(): Promise<{ name: string; remote: string; merge: string } | null> {
		const name = await this.headName();
		if (!name) return null;
		return { name, remote: await this.setting(`branch.${name}.remote`), merge: (await this.setting(`branch.${name}.merge`)).replace(/^refs\/heads\//, "") };
	}

	/** How many commits are in the second and not in the first; without a first, all of them. */
	private async missing(from: string, to: string): Promise<number> {
		const ran = await this.run(["rev-list", "--count", from ? `${from}..${to}` : to, "--"]);
		return ran.code === 0 ? Number(text(ran.out).trim()) || 0 : 0;
	}

	private remoteBusy = false;
	/** One step over the network at a time: a second push while the first waits for a sign-in would only wait too. */
	private async withRemote(work: (remotes: string[]) => Promise<GitRemoteResult>): Promise<GitRemoteResult> {
		if (!(await this.repository())) return { ok: false, message: "This folder is not in a git repository." };
		if (this.remoteBusy) return { ok: false, message: "Git is still busy with the remote." };
		this.remoteBusy = true;
		try {
			const remotes = await this.remotes();
			if (!remotes.length) return { ok: false, message: "This repository has no remote yet. Add one in the terminal with git remote add origin and its address." };
			return await work(remotes);
		} finally {
			this.remoteBusy = false;
		}
	}

	/**
	 * Of changes that git put aside before a step and back after it (its autostash): that they met others. "" where they did
	 * not. Told by the files in conflict, as the step itself is done: each git has other words for it.
	 */
	private async putBackSaid(): Promise<string> {
		return (await this.pathsSaid(["diff", "--name-only", "--diff-filter=U", "-z"])).length ? "What was not committed here met other changes: settle those. All of it is kept as a stash, too." : "";
	}

	private failed(step: "fetch" | "pull" | "push", ran: Ran, locked = false, fresh = false): GitRemoteResult {
		const said = [text(ran.out), ran.err].map((part) => part.trim()).filter(Boolean).join("\n");
		return { ok: false, message: remoteTrouble(step, ran.err.trim() || said, { locked, prefix: this.prefix, fresh }), said: withoutSecrets(said) };
	}

	/** What this machine has of the remotes' branches, and the tags. Null where git does not say. */
	private async refsSeen(): Promise<RefsSeen | null> {
		const ran = await this.run(["for-each-ref", "--sort=-creatordate", "--format=%(refname)%1f%(objectname)%1f%(symref)", "refs/remotes", "refs/tags"]);
		if (ran.code !== 0 || ran.truncated) return null;
		return new Map(text(ran.out).split(/\r?\n/).filter(Boolean).map((line) => {
			const [ref = "", at = "", points] = line.split("\x1f");
			return [ref, { at, ...(points ? { points } : {}) }] as const;
		}));
	}

	/**
	 * Asks the remote what is new, and changes nothing in the folder. What came is told from what was there before and
	 * after: a colleague's new branch is often what is fetched for, and is nothing to the branch that is checked out.
	 */
	async fetch(guard?: () => void): Promise<GitRemoteResult> {
		return this.withRemote(async () => {
			const branch = await this.branchHere();
			const remote = branch?.remote && branch.remote !== "." ? branch.remote : "";
			const before = await this.refsSeen();
			const ran = await this.aside(remote ? ["fetch", "--end-of-options", remote] : ["fetch"], { guard });
			if (ran.code !== 0) return this.failed("fetch", ran);
			const waiting = branch?.merge ? await this.missing((await this.hasCommit()) ? "HEAD" : "", "@{upstream}") : 0;
			const after = before && (await this.refsSeen());
			const followed = branch?.merge ? text((await this.run(["rev-parse", "--symbolic-full-name", "@{upstream}"])).out).trim() : "";
			const came = cameIn(before ?? new Map(), after ?? new Map(), followed);
			const others = Object.values(came).some((names) => names.length);
			return { ok: true, message: fetchSaid(waiting, came), ...(others ? { unseen: true as const } : waiting ? {} : { idle: true as const }), said: withoutSecrets(ran.err) };
		});
	}

	/**
	 * Brings in what the followed branch has. The network's part runs beside the queue; what came is then pulled
	 * from this repository itself, so that the user's own `pull.rebase` and `pull.ff` count as they do in a terminal.
	 */
	async pull(options: RemoteOptions = {}, guard?: () => void): Promise<GitRemoteResult> {
		return this.withRemote(async () => {
			const branch = await this.branchHere();
			if (!branch) return { ok: false, message: "A commit is checked out, not a branch: there is nothing to pull into." };
			if (!branch.remote || !branch.merge) {
				const [same] = (await this.branches())?.further.filter((each) => each.of === branch.name) ?? [];
				return { ok: false, message: `The branch ${branch.name} follows no branch on a remote, so there is nothing to pull.${same ? ` “Merge Branch…” brings in what ${same.name} has.` : ""}` };
			}
			if (branch.remote !== ".") {
				const ran = await this.aside(["fetch", "--end-of-options", branch.remote], { guard });
				if (ran.code !== 0) return this.failed("pull", ran);
			}
			const named = await this.run(["rev-parse", "--symbolic-full-name", "@{upstream}"]);
			const upstream = text(named.out).trim();
			if (named.code !== 0 || !upstream.startsWith("refs/")) return { ok: false, message: `${branch.remote} has no branch ${branch.merge}, as last fetched.` };
			const from = upstream.replace(/^refs\/(remotes|heads)\//, "");
			// Cloned while the other side was empty, the folder has no commit to compare with.
			const born = await this.hasCommit();
			const waiting = await this.missing(born ? "HEAD" : "", upstream);
			if (!waiting) return { ok: true, message: `Nothing to pull: ${from} has nothing new.`, idle: true };
			if (options.locked) {
				const own = await this.missing(upstream, "HEAD");
				if (own) return { ok: false, message: `${from} has ${commits(waiting)} you don't have, and this folder has ${commits(own)} it doesn't have. To bring the two together, unlock the folder first.` };
			}
			const [rebase, merge] = [this.rebasing(), this.merging()];
			const ran = await this.run(["pull", "--no-edit", ...(options.locked ? ["--ff-only"] : options.merge ? ["--no-rebase"] : []), ".", upstream], { guard, timeoutMs: this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs });
			const said = withoutSecrets(`${text(ran.out)}\n${ran.err}`.trim());
			const met = ran.code === 0 && (await this.putBackSaid());
			if (ran.code === 0) return met ? { ok: false, stop: "conflict", message: `Pulled ${commits(waiting)} from ${from}. ${met}`, said } : { ok: true, message: `Pulled ${commits(waiting)} from ${from}.`, said: text(ran.out).trim() };
			if (/^CONFLICT /m.test(said)) {
				const next = /rebase --continue/.test(said) ? "stage them, then run git rebase --continue in the terminal" : "stage them and commit";
				return { ok: false, stop: "conflict", message: `Pulled ${commits(waiting)} from ${from}, and some files are in conflict. Settle them, ${next}.`, said };
			}
			if (/Need to specify how to reconcile/i.test(said)) {
				const here = await this.missing(upstream, "HEAD");
				return { ok: false, stop: "diverged", message: `${from} has ${commits(waiting)} you don't have, and you have ${commits(here)} it doesn't have.`, said };
			}
			// Told to rebase, git may stop with some of the commits on their new place: to pull again is no way on. Not so for a
			// rebase that was there before, which going back would end together with what is not committed here.
			const halfway = rebase ? undefined : this.rebasing();
			if (halfway) {
				const lead = "The pull stopped halfway.";
				const on = "run git rebase --continue in the terminal, or git rebase --abort to go back";
				// The older way of it takes no such step again: it asks for a change to be added.
				const barred = halfway === "rebase-merge" ? inTheWay(lead, said, `, then ${on}`, { prefix: this.prefix }) : inTheWay(`${lead} Run git rebase --abort in the terminal to go back.`, said, ", then pull again", { prefix: this.prefix });
				return { ok: false, message: barred || `${lead} To go on, ${on}. Git said: ${said}`, said };
			}
			// A hook or a key to sign with can stop the commit alone: the merge is here by then.
			if (!merge && this.merging()) return { ok: false, message: `What ${from} has is merged and staged, but git did not commit it. Commit it, or give the merge up. Git said: ${said}`, said };
			return this.failed("pull", ran, options.locked, !born);
		});
	}

	/**
	 * Sends the commits of the branch that is checked out, and of no other, whatever `push.default` would take along.
	 * Never forced. A branch that follows one of another name (made from origin/main, say) is not pushed onto it: as
	 * with git's own default, it is offered a branch of its own name.
	 */
	async push(options: RemoteOptions = {}, guard?: () => void): Promise<GitRemoteResult> {
		return this.withRemote(async (remotes) => {
			const branch = await this.branchHere();
			if (!branch) return { ok: false, message: "A commit is checked out, not a branch: there is nothing to push." };
			if ((await this.run(["rev-parse", "--quiet", "--verify", "HEAD"])).code !== 0) return { ok: false, message: "There is no commit to push yet." };
			const elsewhere = (await this.setting(`branch.${branch.name}.pushRemote`)) || (await this.setting("remote.pushDefault"));
			const followed = branch.remote && branch.remote !== "." && branch.merge ? branch.remote : "";
			const toFollowed = branch.merge !== branch.name && /^(upstream|tracking)$/.test(await this.setting("push.default"));
			let remote = followed;
			let name = branch.name;
			let publish = false;
			if (elsewhere && elsewhere !== followed) remote = elsewhere;
			else if (followed && toFollowed) name = branch.merge;
			else if (!followed || branch.merge !== branch.name) {
				if (!options.publish) {
					const [there] = (await this.branchesElsewhere()).filter((each) => each.name === branch.name && (!followed || each.remote === followed));
					const now = there ? `does not follow ${there.remote}/${there.name}, which is there already` : followed ? `follows ${followed}/${branch.merge}, not a branch of its own name` : "is not on a remote yet";
					return { ok: false, stop: "publish", message: `The branch ${branch.name} ${now}.`, ...(there ? { there: there.remote } : {}) };
				}
				if (options.remote && !remotes.includes(options.remote)) return { ok: false, message: `There is no remote named ${options.remote}.` };
				remote = options.remote || followed || (remotes.length === 1 ? remotes[0]! : "");
				if (!remote) return { ok: false, stop: "choose", message: "Which remote should it go to?", remotes };
				publish = true;
			}
			if (remote.startsWith("-")) return { ok: false, message: `There is no remote named ${remote}.` };
			const there = `refs/remotes/${remote}/${name}`;
			const known = (await this.run(["rev-parse", "--quiet", "--verify", there])).code === 0;
			const sending = known ? await this.missing(there, "HEAD") : 0;
			const ran = await this.aside(["push", ...(publish ? ["--set-upstream"] : []), "--end-of-options", remote, `refs/heads/${branch.name}:refs/heads/${name}`], { guard });
			if (ran.code !== 0) {
				const behind = /\((non-fast-forward|fetch first)\)/.test(ran.err);
				// It is to follow that one, and does so already where its commits have to be pulled first.
				if (behind && publish && !(await this.follow(branch, remote, name, guard))) return { ok: false, message: `${remote} has a branch ${name} with commits you don't have, and this folder is set up to fetch other branches only.`, said: withoutSecrets(ran.err) };
				if (behind) return { ok: false, stop: "behind", message: `${remote}/${name} has commits you don't have yet.`, said: withoutSecrets(ran.err) };
				return this.failed("push", ran);
			}
			const said = withoutSecrets(ran.err);
			if (/Everything up-to-date/i.test(said)) return { ok: true, message: `Nothing to push: ${remote}/${name} has everything.`, idle: true, said };
			return { ok: true, message: publish && !known ? `Pushed ${branch.name} to ${remote}. It follows ${remote}/${name} from now on.` : sending ? `Pushed ${commits(sending)} to ${remote}/${name}.` : `Pushed to ${remote}/${name}.`, said };
		});
	}

	/** Has a branch follow the one called `name` on a remote. False, and all is as before, where a fetch does not bring that one here: a clone of a single branch. */
	private async follow(branch: { name: string; remote: string; merge: string }, remote: string, name: string, guard?: () => void): Promise<boolean> {
		const set = async (values: [string, string][]) => {
			for (const [key, value] of values) await this.run(["config", ...(value ? [`branch.${branch.name}.${key}`, value] : ["--unset", `branch.${branch.name}.${key}`])], { guard });
		};
		await set([["remote", remote], ["merge", `refs/heads/${name}`]]);
		if (text((await this.run(["for-each-ref", "--format=%(upstream)", `refs/heads/${branch.name}`])).out).trim()) return true;
		await set([["remote", branch.remote], ["merge", branch.merge && `refs/heads/${branch.merge}`]]);
		return false;
	}

	/** A commit's whole message. */
	async messageOf(sha: string): Promise<string> {
		if (!(await this.repository()) || !/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error(`There is no commit ${sha} here.`);
		return (await this.done(["log", "-1", "--format=%B", "--end-of-options", sha, "--"])).trim();
	}

	/** A branch of a remote that has the commit, as last fetched, "" where none has it. `unknown`: git could not say, and why. */
	private async heldBy(sha: string): Promise<{ remote: string; unknown?: string }> {
		const ran = await this.run(["for-each-ref", "--count=1", "--contains", sha, "--format=%(refname:short)", "refs/remotes"]);
		return ran.code === 0 ? { remote: text(ran.out).trim() } : { remote: "", unknown: ran.err.trim() };
	}

	/** The last commit, and whether a remote has it, as far as this machine knows. Null before the first one. */
	async lastCommit(): Promise<LastCommit | null> {
		if (!(await this.repository())) return null;
		const ran = await this.run(["log", "-1", "--format=%H%x1f%P%x1f%B"]);
		if (ran.code !== 0) return null;
		const [sha = "", parents = "", ...message] = text(ran.out).split("\x1f");
		if (!sha.trim()) return null;
		const { remote: onRemote, unknown } = await this.heldBy(sha.trim());
		// Not known is not "no": a commit is only changed when git says that no remote has it.
		if (unknown !== undefined) throw new Error(unknown || "git could not say whether the last commit is on a remote");
		return { sha: sha.trim(), message: message.join("\x1f").trim(), parents: parents.split(" ").filter(Boolean).length, ...(onRemote ? { onRemote } : {}) };
	}

	/** The last commit, when it is still the one the user was shown and may still be changed; an error when not. */
	private async mine(sha: string, step: "amend" | "undo"): Promise<LastCommit> {
		const last = await this.lastCommit();
		const problem = lastCommitProblem(last, step);
		if (problem) throw new Error(`${problem}.`);
		if (last!.sha !== sha) throw new Error("Another commit has been made since. Look at it first, then try again.");
		return last!;
	}

	/** Makes the last commit again with what is staged now and this message. Only while no remote has it. */
	async amend(message: string, sha: string, guard?: () => void): Promise<string> {
		if (!message.trim()) throw new Error("A commit needs a message.");
		await this.mine(sha, "amend");
		const timeoutMs = this.defaultTimeoutMs === DEFAULT_TIMEOUT_MS ? COMMIT_TIMEOUT_MS : this.defaultTimeoutMs;
		return (await this.done(["commit", "--amend", "-m", message], { timeoutMs, guard })).split("\n")[0] ?? "";
	}

	/** Takes the last commit back and leaves everything it held staged. No file changes. Gives its message. */
	async undoCommit(sha: string, guard?: () => void): Promise<string> {
		const last = await this.mine(sha, "undo");
		if ((await this.run(["rev-parse", "--quiet", "--verify", "MERGE_HEAD"])).code === 0) throw new Error("A merge is not finished yet. Finish it first.");
		if (last.parents) await this.done(["reset", "--soft", `${sha}^`], { guard });
		else {
			// The oldest commit of a shallow clone shows no parent either: it is not the first, and holds everything.
			if ((await this.done(["rev-parse", "--is-shallow-repository"])).trim() === "true") throw new Error("This clone does not hold the commit before the last one, so it cannot be undone here.");
			await this.done(["update-ref", "-d", "HEAD", sha], { guard });
		}
		return last.message;
	}
}
