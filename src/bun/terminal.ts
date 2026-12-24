// Backend integrated terminal manager: detects installed host shells, spawns real
// POSIX PTYs (via python3 pty/termios/TIOCSWINSZ) with a clean piped fallback for
// Windows or environments without python3, coalesces burst output, and guarantees
// leak-free teardown on kill, workspace switch, or backend disposal.
import { spawn as nodeSpawn, type ChildProcessByStdio } from "node:child_process";
import { statSync } from "node:fs";
import { homedir, release } from "node:os";
import type { Readable, Writable } from "node:stream";
import type { Subprocess } from "bun";
import {
	clampTerminalSize,
	normalizePipedTerminalInput,
	sanitizeTerminalEnv,
	sanitizeTerminalTitle,
	shortShellName,
	windowsKillTreeCommand,
	type TerminalCreateRequest,
	type TerminalInfo,
	type TerminalProfile,
} from "../shared/terminal";

/**
 * Self-contained POSIX PTY bridge run under `python3 -u -c`.
 * - stdin: newline-delimited JSON commands from Bun:
 *     {"t":"i","b":"<base64>"}  -> raw bytes written to master PTY
 *     {"t":"r","c":cols,"r":rows} -> TIOCSWINSZ + SIGWINCH to child process group
 * - stdout: raw bytes read from master PTY (unmodified, full VT100/ANSI/truecolor)
 * - exit code: matches the child shell's exit code; escalates stubborn PGIDs to SIGKILL.
 */
const PY_PTY_BRIDGE = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass

def write_all(fd, data):
    view = memoryview(data)
    total = 0
    while total < len(view):
        try:
            n = os.write(fd, view[total:])
            if n <= 0:
                break
            total += n
        except BlockingIOError:
            select.select([], [fd], [], 0.05)
        except InterruptedError:
            continue
        except OSError:
            break

def main():
    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    shell = sys.argv[3]
    args = sys.argv[4:]

    master, slave = pty.openpty()
    set_winsize(slave, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master)
        os.setsid()
        try:
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        except OSError:
            pass
        os.dup2(slave, 0)
        os.dup2(slave, 1)
        os.dup2(slave, 2)
        if slave > 2:
            os.close(slave)
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        try:
            os.execvp(shell, [shell] + args)
        except OSError as exc:
            sys.stderr.write(f"Failed to launch {shell}: {exc}\n")
            os._exit(127)

    os.close(slave)
    os.set_blocking(master, False)
    stdin_fd = sys.stdin.fileno()
    os.set_blocking(stdin_fd, False)

    term_sent_at = [None]
    reaped_status = [None]

    def kill_group(sig):
        try:
            os.killpg(pid, sig)
        except OSError:
            pass

    def forward_term(_signum, _frame):
        if term_sent_at[0] is None:
            term_sent_at[0] = time.monotonic()
        kill_group(signal.SIGHUP)
        kill_group(signal.SIGTERM)

    signal.signal(signal.SIGTERM, forward_term)
    signal.signal(signal.SIGHUP, forward_term)

    MAX_IN_BUF = 1024 * 1024
    MAX_MASTER_OUT = 512 * 1024
    in_buf = bytearray()
    master_out = bytearray()
    stdin_open = True
    master_open = True

    while master_open:
        if term_sent_at[0] is not None and master_out:
            master_out.clear()
        rwatch = [master]
        if stdin_open:
            rwatch.append(stdin_fd)
        wwatch = [master] if (master_out and term_sent_at[0] is None) else []
        try:
            rlist, wlist, _ = select.select(rwatch, wwatch, [], 0.1)
        except InterruptedError:
            continue
        except OSError:
            break

        if master in rlist:
            try:
                chunk = os.read(master, 8192)
                if not chunk:
                    master_open = False
                else:
                    write_all(1, chunk)
            except BlockingIOError:
                pass
            except OSError as exc:
                if exc.errno in (errno.EIO, errno.EBADF):
                    master_open = False
                else:
                    master_open = False

        if stdin_open and stdin_fd in rlist:
            try:
                data = os.read(stdin_fd, 8192)
                if not data:
                    stdin_open = False
                    master_out.clear()
                    forward_term(None, None)
                else:
                    in_buf.extend(data)
                    if len(in_buf) > MAX_IN_BUF:
                        last_nl = in_buf.rfind(b"\n")
                        if last_nl >= 0:
                            del in_buf[:last_nl + 1]
                        else:
                            in_buf.clear()
                    while True:
                        nl = in_buf.find(b"\n")
                        if nl < 0:
                            break
                        line = bytes(in_buf[:nl])
                        del in_buf[:nl + 1]
                        if not line:
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                            if not isinstance(msg, dict):
                                continue
                            kind = msg.get("t")
                            if kind == "i":
                                raw = base64.b64decode(msg.get("b", ""))
                                if raw and term_sent_at[0] is None:
                                    room = MAX_MASTER_OUT - len(master_out)
                                    if room > 0:
                                        master_out.extend(raw[:room])
                            elif kind == "r":
                                c = max(20, min(400, int(msg.get("c", cols))))
                                r = max(4, min(150, int(msg.get("r", rows))))
                                set_winsize(master, r, c)
                                kill_group(signal.SIGWINCH)
                        except Exception:
                            continue
            except BlockingIOError:
                pass
            except OSError:
                stdin_open = False
                master_out.clear()
                forward_term(None, None)

        if master_open and master in wlist and master_out and term_sent_at[0] is None:
            try:
                n = os.write(master, master_out[:4096])
                if n > 0:
                    del master_out[:n]
            except BlockingIOError:
                pass
            except OSError:
                # Stop writing if the slave side closed; let the read path drain remaining output & observe EOF/EIO.
                master_out.clear()

        if term_sent_at[0] is not None:
            try:
                wp, st = os.waitpid(pid, os.WNOHANG)
                if wp == pid:
                    reaped_status[0] = st
                    master_open = False
            except ChildProcessError:
                master_open = False
            if master_open and time.monotonic() - term_sent_at[0] >= 0.6:
                kill_group(signal.SIGKILL)
                master_open = False

        if not master_open:
            break

    try:
        os.close(master)
    except OSError:
        pass

    code = 0
    try:
        status = reaped_status[0]
        if status is None:
            deadline = time.monotonic() + 0.6
            while True:
                wp, st = os.waitpid(pid, os.WNOHANG)
                if wp == pid:
                    status = st
                    break
                if time.monotonic() >= deadline:
                    kill_group(signal.SIGKILL)
                    _, status = os.waitpid(pid, 0)
                    break
                time.sleep(0.02)
        if os.WIFEXITED(status):
            code = os.WEXITSTATUS(status)
        elif os.WIFSIGNALED(status):
            code = 128 + os.WTERMSIG(status)
    except OSError:
        code = 0
    sys.exit(code)

if __name__ == "__main__":
    main()
`;

function isExistingFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function isExistingDir(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

let cachedPythonPath: string | null | undefined;
function findPython3(): string | null {
	if (process.platform === "win32") return null;
	if (cachedPythonPath !== undefined) return cachedPythonPath;
	cachedPythonPath = Bun.which("python3") ?? null;
	return cachedPythonPath;
}

/** Discovers installed interactive shells on the host OS, placing the user's default shell first. */
export function detectShellProfiles(): TerminalProfile[] {
	const profiles: TerminalProfile[] = [];
	const seen = new Set<string>();
	const add = (id: string, label: string, shell: string, args?: string[], isDefault = false) => {
		const key = `${id.toLowerCase()}|${shell.toLowerCase()}`;
		if (seen.has(key)) return;
		if (profiles.some((p) => p.id === id)) return;
		seen.add(key);
		profiles.push({ id, label, shell, ...(args?.length ? { args } : {}), ...(isDefault ? { isDefault: true } : {}) });
	};

	if (process.platform === "win32") {
		const pwsh = Bun.which("pwsh.exe") ?? Bun.which("pwsh");
		const powershell = Bun.which("powershell.exe") ?? Bun.which("powershell");
		const cmd = process.env.ComSpec || Bun.which("cmd.exe") || "cmd.exe";
		const gitBashPaths = [
			"C:\\Program Files\\Git\\bin\\bash.exe",
			"C:\\Program Files (x86)\\Git\\bin\\bash.exe",
		];
		const gitBash = gitBashPaths.find((p) => isExistingFile(p));
		if (pwsh) add("pwsh", "PowerShell", pwsh, ["-NoLogo"], true);
		if (powershell) add("powershell", "Windows PowerShell", powershell, ["-NoLogo"], profiles.length === 0);
		if (gitBash) add("git-bash", "Git Bash", gitBash, ["--login", "-i"], profiles.length === 0);
		add("cmd", "Command Prompt", cmd, [], profiles.length === 0);
		return profiles;
	}

	const envShell = process.env.SHELL?.trim();
	if (envShell && isExistingFile(envShell)) {
		const name = shortShellName(envShell);
		add(name, name, envShell, name === "bash" || name === "zsh" ? ["-i"] : [], true);
	}

	const candidates: { id: string; label: string; paths: string[]; args?: string[] }[] = [
		{ id: "bash", label: "bash", paths: ["/bin/bash", "/usr/bin/bash"], args: ["-i"] },
		{ id: "zsh", label: "zsh", paths: ["/bin/zsh", "/usr/bin/zsh", "/usr/local/bin/zsh"], args: ["-i"] },
		{ id: "fish", label: "fish", paths: ["/usr/bin/fish", "/usr/local/bin/fish", "/opt/homebrew/bin/fish"] },
		{ id: "sh", label: "sh", paths: ["/bin/sh", "/usr/bin/sh"] },
	];

	for (const cand of candidates) {
		const found = cand.paths.find((p) => isExistingFile(p)) ?? Bun.which(cand.id);
		if (found) add(cand.id, cand.label, found, cand.args, profiles.length === 0);
	}

	if (profiles.length === 0) {
		add("sh", "sh", "/bin/sh", [], true);
	}
	return profiles;
}

type ProcessHandle = {
	readonly pid: number | undefined;
	readonly exitCode: number | null;
	readonly signalCode: string | number | null;
	readonly exited: Promise<unknown>;
	/** What is typed, as the shell is to get it. */
	type(text: string): void;
	/** Tells the shell its new size; absent where it has none (pipes). */
	resize?(cols: number, rows: number): void;
	endStdin(): void;
	kill(signal: "SIGTERM" | "SIGKILL"): void;
	pumpStreams(enqueue: (text: string) => void, isDisposed: () => boolean, normalizeStdoutLf: boolean): Promise<unknown>;
};

/** The console's own output comes after the shell is gone, when at all: how long it is waited for. */
const CONSOLE_LAST_WORDS_MS = 500;

/**
 * A shell in a Windows console of its own (ADR 0071). Over pipes PowerShell had no keys but the letters: Ctrl+C
 * stopped nothing, Tab completed nothing, the arrows found no earlier command, and `cls` failed.
 */
function openWindowsConsole(command: string[], options: { cwd: string; env: Record<string, string>; cols: number; rows: number }): ProcessHandle {
	const decoder = new TextDecoder("utf-8");
	let onText: ((text: string) => void) | null = null;
	let early = "";
	let ended = () => {};
	const closed = new Promise<void>((done) => (ended = done));
	const terminal = new Bun.Terminal({
		cols: options.cols,
		rows: options.rows,
		name: "xterm-256color",
		data(_terminal, bytes) {
			const text = decoder.decode(bytes, { stream: true });
			if (onText) onText(text);
			else early += text;
		},
		exit: () => ended(),
	});
	const proc = Bun.spawn(command, { cwd: options.cwd, env: options.env, terminal });
	return {
		get pid() {
			return proc.pid;
		},
		get exitCode() {
			return proc.exitCode;
		},
		get signalCode() {
			return proc.signalCode;
		},
		exited: proc.exited,
		type(text) {
			terminal.write(text);
		},
		resize(cols, rows) {
			terminal.resize(cols, rows);
		},
		// Closing a console ends every program in it, as closing its window does.
		endStdin() {
			terminal.close();
		},
		kill(signal) {
			proc.kill(signal);
		},
		async pumpStreams(enqueue, isDisposed) {
			onText = (text) => {
				if (!isDisposed()) enqueue(text);
			};
			if (early) onText(early);
			early = "";
			await proc.exited;
			await Promise.race([closed, Bun.sleep(CONSOLE_LAST_WORDS_MS)]);
			if (!terminal.closed) terminal.close();
		},
	};
}

function wrapBunSubprocess(proc: Subprocess<"pipe", "pipe", "pipe">, bridge: boolean): ProcessHandle {
	const send = (text: string) => {
		const written = proc.stdin.write(text);
		if (written && typeof (written as any).catch === "function") (written as Promise<unknown>).catch(() => {});
	};
	const pump = async (stream: ReadableStream<Uint8Array>, normalizeLf: boolean, enqueue: (text: string) => void, isDisposed: () => boolean) => {
		const decoder = new TextDecoder("utf-8");
		const reader = stream.getReader();
		try {
			while (true) {
				const { value, done } = await reader.read();
				if (done || isDisposed()) break;
				let text = decoder.decode(value, { stream: true });
				if (normalizeLf) text = text.replace(/\r?\n/g, "\r\n");
				enqueue(text);
			}
			if (!isDisposed()) {
				const tail = decoder.decode();
				if (tail) enqueue(normalizeLf ? tail.replace(/\r?\n/g, "\r\n") : tail);
			}
		} catch {
			// Stream closed during teardown.
		} finally {
			try {
				reader.releaseLock();
			} catch {
				// Already released.
			}
		}
	};
	return {
		get pid() {
			return proc.pid;
		},
		get exitCode() {
			return proc.exitCode;
		},
		get signalCode() {
			return proc.signalCode;
		},
		exited: proc.exited,
		type(text) {
			send(bridge ? `${JSON.stringify({ t: "i", b: Buffer.from(text, "utf8").toString("base64") })}\n` : normalizePipedTerminalInput(text));
		},
		...(bridge ? { resize: (cols: number, rows: number) => send(`${JSON.stringify({ t: "r", c: cols, r: rows })}\n`) } : {}),
		endStdin() {
			const ended = proc.stdin.end();
			if (ended && typeof (ended as any).catch === "function") (ended as Promise<unknown>).catch(() => {});
		},
		kill(signal) {
			proc.kill(signal);
		},
		pumpStreams(enqueue, isDisposed, normalizeStdoutLf) {
			return Promise.allSettled([
				pump(proc.stdout, normalizeStdoutLf, enqueue, isDisposed),
				pump(proc.stderr, true, enqueue, isDisposed),
			]);
		},
	};
}

function wrapPosixDetachedPipe(child: ChildProcessByStdio<Writable, Readable, Readable>): ProcessHandle {
	let code: number | null = null;
	let sig: string | null = null;
	child.stdin.on("error", () => {});
	child.stdout.on("error", () => {});
	child.stderr.on("error", () => {});
	const exited = new Promise<void>((resolve) => {
		let settled = false;
		const done = (c: number | null, s: NodeJS.Signals | null) => {
			if (settled) return;
			settled = true;
			code = c;
			sig = s;
			resolve();
		};
		child.once("exit", done);
		child.once("error", () => done(null, null));
	});
	const pumpNodeStream = (stream: Readable, normalizeLf: boolean, enqueue: (text: string) => void, isDisposed: () => boolean) =>
		new Promise<void>((resolve) => {
			const decoder = new TextDecoder("utf-8");
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				if (!isDisposed()) {
					const tail = decoder.decode();
					if (tail) enqueue(normalizeLf ? tail.replace(/\r?\n/g, "\r\n") : tail);
				}
				resolve();
			};
			stream.on("data", (chunk: Buffer | Uint8Array | string) => {
				if (isDisposed()) return;
				const raw = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
				enqueue(normalizeLf ? raw.replace(/\r?\n/g, "\r\n") : raw);
			});
			stream.once("end", finish);
			stream.once("close", finish);
			stream.once("error", finish);
		});
	return {
		get pid() {
			return child.pid;
		},
		get exitCode() {
			return child.exitCode ?? code;
		},
		get signalCode() {
			return child.signalCode ?? sig;
		},
		exited,
		type(text) {
			if (!child.stdin.destroyed && !child.stdin.writableEnded) {
				child.stdin.write(normalizePipedTerminalInput(text));
			}
		},
		endStdin() {
			if (!child.stdin.destroyed && !child.stdin.writableEnded) {
				child.stdin.end();
			}
		},
		kill(signal) {
			child.kill(signal);
		},
		pumpStreams(enqueue, isDisposed, normalizeStdoutLf) {
			return Promise.allSettled([
				pumpNodeStream(child.stdout, normalizeStdoutLf, enqueue, isDisposed),
				pumpNodeStream(child.stderr, true, enqueue, isDisposed),
			]);
		},
	};
}

export type PosixProcessRow = { pid: number; ppid: number; pgid: number };

/** Parses `ps -e -o pid,ppid,pgid` output across GNU (Linux) and BSD (macOS) userlands. */
export function parsePosixProcessTable(output: string): PosixProcessRow[] {
	const rows: PosixProcessRow[] = [];
	for (const line of output.split(/\r?\n/)) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		const ppid = Number(m[2]);
		const pgid = Number(m[3]);
		if (pid > 0 && ppid >= 0 && pgid >= 0) {
			rows.push({ pid, ppid, pgid });
		}
	}
	return rows;
}

/**
 * Walks a POSIX process snapshot to find every descendant PID and safe non-self PGID owned by
 * `rootPid` (including background children moved into job-control groups or when the runtime
 * left `rootPid` in the parent's PGID). Never targets `pid <= 1`, `selfPid`, or `selfPgid`.
 */
export function collectPosixDescendantTargets(
	rows: readonly PosixProcessRow[],
	rootPid: number,
	selfPid: number,
): { rootPgid: number | null; pids: number[]; pgids: number[] } {
	if (!Number.isInteger(rootPid) || rootPid <= 1 || rootPid === selfPid) {
		return { rootPgid: null, pids: [], pgids: [] };
	}
	const selfPgid = rows.find((r) => r.pid === selfPid)?.pgid ?? null;
	const rootRow = rows.find((r) => r.pid === rootPid);
	const rootPgid = rootRow ? rootRow.pgid : null;

	const byParent = new Map<number, PosixProcessRow[]>();
	for (const row of rows) {
		let list = byParent.get(row.ppid);
		if (!list) {
			list = [];
			byParent.set(row.ppid, list);
		}
		list.push(row);
	}

	const visited = new Set<number>([rootPid]);
	const queue: number[] = [rootPid];
	const pids: number[] = [];
	const pgidSet = new Set<number>();

	const canSignalRootGroup =
		(selfPgid === null || rootPid !== selfPgid) &&
		(rootPgid === rootPid || rows.some((r) => r.pgid === rootPid && r.pid !== selfPid && r.pid > 1));
	if (canSignalRootGroup) {
		pgidSet.add(rootPid);
		// Also seed any orphaned process still belonging to rootPid's process group.
		for (const row of rows) {
			if (row.pgid === rootPid && row.pid !== rootPid && row.pid !== selfPid && row.pid > 1 && !visited.has(row.pid)) {
				visited.add(row.pid);
				pids.push(row.pid);
				queue.push(row.pid);
			}
		}
	}

	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = byParent.get(current);
		if (!children) continue;
		for (const child of children) {
			if (visited.has(child.pid)) continue;
			visited.add(child.pid);
			if (child.pid <= 1 || child.pid === selfPid) continue;
			pids.push(child.pid);
			if (child.pgid === child.pid && child.pgid > 1 && (selfPgid === null || child.pgid !== selfPgid)) {
				pgidSet.add(child.pgid);
			}
			queue.push(child.pid);
		}
	}

	return { rootPgid, pids, pgids: [...pgidSet] };
}

function snapshotPosixTree(rootPid: number): { rootPgid: number | null; pids: number[]; pgids: number[] } {
	if (process.platform === "win32" || !Number.isInteger(rootPid) || rootPid <= 1 || rootPid === process.pid) {
		return { rootPgid: null, pids: [], pgids: [] };
	}
	try {
		const psBin = Bun.which("ps") ?? "/bin/ps";
		const res = Bun.spawnSync([psBin, "-e", "-o", "pid,ppid,pgid"], { stdout: "pipe", stderr: "ignore" });
		if (res.exitCode === 0 && res.stdout) {
			const text = new TextDecoder().decode(res.stdout);
			return collectPosixDescendantTargets(parsePosixProcessTable(text), rootPid, process.pid);
		}
	} catch {
		// Fall back to direct group signaling below when `ps` is unavailable.
	}
	return { rootPgid: rootPid, pids: [], pgids: [rootPid] };
}

function signalPosixTargets(pgids: Iterable<number>, pids: Iterable<number>, signal: "SIGTERM" | "SIGKILL"): void {
	for (const pgid of pgids) {
		try {
			process.kill(-pgid, signal);
		} catch {
			// Process group already exited.
		}
	}
	for (const dpid of [...pids].reverse()) {
		try {
			process.kill(dpid, signal);
		} catch {
			// Descendant already exited.
		}
	}
}

function anyPosixTargetAlive(pgids: Iterable<number>, pids: Iterable<number>): boolean {
	for (const pgid of pgids) {
		try {
			process.kill(-pgid, 0);
			return true;
		} catch {
			// Group gone.
		}
	}
	for (const dpid of pids) {
		try {
			process.kill(dpid, 0);
			return true;
		} catch {
			// Process gone.
		}
	}
	return false;
}

type ManagedSession = {
	info: TerminalInfo;
	proc: ProcessHandle;
	pty: boolean;
	posixGroup: boolean;
	pendingText: string;
	flushTimer: ReturnType<typeof setTimeout> | undefined;
	disposed: boolean;
};

export const MAX_TERMINALS = 12;
export const FLUSH_INTERVAL_MS = 6;
export const FLUSH_MAX_CHARS = 16 * 1024;
/** Upper bound (UTF-8 bytes) per terminalWrite call to block multi-MiB WS OOM payloads & stay strictly inside PTY bridge bounds (C3-D5, C3-P2-D2). */
export const MAX_WRITE_BYTES = 256 * 1024;
export const MAX_WRITE_CHARS = MAX_WRITE_BYTES;
const DEFAULT_KILL_GRACE_MS = 1200;

export type TerminalCallbacks = {
	onData: (id: string, data: string) => void;
	onExit: (id: string, exitCode: number | null, signal?: string | null) => void;
};

export type TerminalManagerOptions = {
	/** Forces the non-PTY piped fallback even when `python3` is installed (used for cross-platform tests). */
	forcePipe?: boolean;
	/** Escalation delay in milliseconds between graceful termination and forced kill. */
	killGraceMs?: number;
};

export class TerminalManager {
	private sessions = new Map<string, ManagedSession>();
	private seq = 0;

	constructor(
		private readonly callbacks: TerminalCallbacks,
		private readonly options: TerminalManagerOptions = {},
	) {}

	profiles(): TerminalProfile[] {
		return detectShellProfiles();
	}

	list(): TerminalInfo[] {
		return [...this.sessions.values()].map((s) => ({ ...s.info }));
	}

	create(req: TerminalCreateRequest = {}, defaultCwd?: string): TerminalInfo {
		const aliveCount = [...this.sessions.values()].filter((s) => s.info.alive).length;
		if (aliveCount >= MAX_TERMINALS) {
			throw new Error(`Maximum of ${MAX_TERMINALS} active terminals reached. Close an existing terminal first.`);
		}

		const safeReq = req && typeof req === "object" ? req : {};
		const profiles = this.profiles();
		const profileId = typeof safeReq.profileId === "string" ? safeReq.profileId : undefined;
		const profile = (profileId ? profiles.find((p) => p.id === profileId) : undefined) ?? profiles[0]!;
		const { cols, rows } = clampTerminalSize(
			typeof safeReq.cols === "number" ? safeReq.cols : 80,
			typeof safeReq.rows === "number" ? safeReq.rows : 24,
		);
		let cwd: string;
		if (safeReq.cwd !== undefined) {
			if (typeof safeReq.cwd !== "string" || !isExistingDir(safeReq.cwd)) {
				throw new Error(`Terminal working directory does not exist or is not a directory: ${String(safeReq.cwd)}`);
			}
			cwd = safeReq.cwd;
		} else if (defaultCwd && isExistingDir(defaultCwd)) {
			cwd = defaultCwd;
		} else {
			cwd = homedir();
		}
		const id = `term-${++this.seq}`;
		const title = sanitizeTerminalTitle(safeReq.title, profile.label);

		const env = sanitizeTerminalEnv(process.env, process.platform);

		const inConsole = process.platform === "win32" && !this.options.forcePipe;
		const python = this.options.forcePipe || inConsole ? null : findPython3();
		const usePty = inConsole || Boolean(python);
		const posixGroup = !usePty && process.platform !== "win32";
		let proc: ProcessHandle;
		if (inConsole) {
			proc = openWindowsConsole([profile.shell, ...(profile.args ?? [])], { cwd, env, cols, rows });
		} else if (posixGroup) {
			// Give POSIX piped fallback its own session/PGID so kill()/disposeAll() reaps background children (C3-D4).
			const child = nodeSpawn(profile.shell, profile.args ?? [], {
				cwd,
				env,
				stdio: ["pipe", "pipe", "pipe"],
				detached: true,
			});
			proc = wrapPosixDetachedPipe(child);
		} else {
			const cmd = usePty
				? [python!, "-u", "-c", PY_PTY_BRIDGE, String(cols), String(rows), profile.shell, ...(profile.args ?? [])]
				: [profile.shell, ...(profile.args ?? [])];
			proc = wrapBunSubprocess(
				Bun.spawn(cmd, {
					cwd,
					env,
					stdin: "pipe",
					stdout: "pipe",
					stderr: "pipe",
				}),
				usePty,
			);
		}

		const info: TerminalInfo = {
			id,
			title,
			profileId: profile.id,
			shell: profile.shell,
			cwd,
			pid: proc.pid,
			pty: usePty,
			alive: true,
			exitCode: null,
			...(inConsole ? { windowsBuild: Number(release().split(".")[2]) || 0 } : {}),
		};

		const session: ManagedSession = {
			info,
			proc,
			pty: usePty,
			posixGroup,
			pendingText: "",
			flushTimer: undefined,
			disposed: false,
		};
		this.sessions.set(id, session);

		const flush = () => {
			if (session.flushTimer !== undefined) {
				clearTimeout(session.flushTimer);
				session.flushTimer = undefined;
			}
			if (!session.pendingText || session.disposed) {
				session.pendingText = "";
				return;
			}
			const payload = session.pendingText;
			session.pendingText = "";
			try {
				this.callbacks.onData(id, payload);
			} catch {
				// Never let a listener failure crash the stdout/stderr pump.
			}
		};

		const enqueue = (text: string) => {
			if (!text || session.disposed) return;
			session.pendingText += text;
			if (session.pendingText.length >= FLUSH_MAX_CHARS) {
				flush();
			} else if (session.flushTimer === undefined) {
				session.flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
			}
		};

		const streamsDone = proc.pumpStreams(enqueue, () => session.disposed, !usePty);

		void Promise.allSettled([streamsDone, proc.exited]).then(() => {
			flush();
			// Release dead Subprocess handle immediately after exit (Q5).
			if (this.sessions.get(id) === session) {
				this.sessions.delete(id);
			}
			if (!session.info.alive) return;
			session.info.alive = false;
			session.info.exitCode = proc.exitCode ?? null;
			if (!session.disposed) {
				try {
					this.callbacks.onExit(id, session.info.exitCode, proc.signalCode == null ? null : String(proc.signalCode));
				} catch {
					// Listener error ignored during teardown.
				}
			}
		});

		return { ...info };
	}

	write(id: string, data: string): void {
		if (typeof id !== "string" || !id || typeof data !== "string" || !data) return;
		if (Buffer.byteLength(data, "utf8") > MAX_WRITE_BYTES) {
			throw new Error(`Terminal write exceeds maximum payload size of ${MAX_WRITE_BYTES} bytes.`);
		}
		const session = this.sessions.get(id);
		if (!session || !session.info.alive || session.disposed) return;
		try {
			session.proc.type(data);
		} catch {
			// Process stdin already closed.
		}
	}

	resize(id: string, cols: number, rows: number): void {
		if (typeof id !== "string" || !id) return;
		const session = this.sessions.get(id);
		if (!session || !session.info.alive || session.disposed || !session.proc.resize) return;
		const clamped = clampTerminalSize(typeof cols === "number" ? cols : 80, typeof rows === "number" ? rows : 24);
		try {
			session.proc.resize(clamped.cols, clamped.rows);
		} catch {
			// Process stdin already closed.
		}
	}

	kill(id: string): void {
		if (typeof id !== "string" || !id) return;
		const session = this.sessions.get(id);
		if (!session) return;
		this.sessions.delete(id);
		this.terminate(session);
	}

	disposeAll(): void {
		const all = [...this.sessions.values()];
		this.sessions.clear();
		for (const session of all) this.terminate(session);
	}

	private terminate(session: ManagedSession): void {
		session.disposed = true;
		session.info.alive = false;
		if (session.flushTimer !== undefined) {
			clearTimeout(session.flushTimer);
			session.flushTimer = undefined;
		}
		session.pendingText = "";
		const proc = session.proc;
		const pid = proc.pid;
		// Snapshot POSIX descendants BEFORE closing stdin or signaling the shell so children cannot
		// reparent to PID 1 before we discover them (handles macOS/BSD job groups & runtime PGID quirks).
		const trackedPids = new Set<number>();
		const trackedPgids = new Set<number>();
		if (session.posixGroup && typeof pid === "number" && pid > 0) {
			const snap = snapshotPosixTree(pid);
			for (const p of snap.pids) trackedPids.add(p);
			for (const g of snap.pgids) trackedPgids.add(g);
		}
		try {
			session.proc.endStdin();
		} catch {
			// Already closed.
		}
		if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
			try {
				const killer = Bun.spawn(windowsKillTreeCommand(pid), { stdout: "ignore", stderr: "ignore" });
				killer.unref();
			} catch {
				// Fallback to direct proc.kill below.
			}
		}
		if (session.posixGroup && typeof pid === "number" && pid > 0) {
			signalPosixTargets(trackedPgids, trackedPids, "SIGTERM");
		}
		try {
			proc.kill("SIGTERM");
		} catch {
			// Already exited.
		}
		const grace = this.options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
		const timer = setTimeout(() => {
			if (session.posixGroup && typeof pid === "number" && pid > 0) {
				if (proc.exitCode === null) {
					const refreshed = snapshotPosixTree(pid);
					for (const p of refreshed.pids) trackedPids.add(p);
					for (const g of refreshed.pgids) trackedPgids.add(g);
				}
				signalPosixTargets(trackedPgids, trackedPids, "SIGKILL");
			}
			if (proc.exitCode === null) {
				try {
					proc.kill("SIGKILL");
				} catch {
					// Already exited.
				}
			}
		}, grace);
		if (typeof timer === "object" && "unref" in timer) timer.unref();
		void proc.exited.finally(() => {
			if (session.posixGroup && typeof pid === "number" && pid > 0) {
				// Only clear early if no tracked process group or descendant still survives.
				if (anyPosixTargetAlive(trackedPgids, trackedPids)) return;
			}
			clearTimeout(timer);
		});
	}
}
