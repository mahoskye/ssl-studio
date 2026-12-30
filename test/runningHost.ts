// What a test in the running app has beside it, each in a process of its own (test/runningApp.ts):
//
//   bun test/runningHost.ts host <port> <page> <folder> [folder …]   the app's own browser host, with a page built for the tests
//   bun test/runningHost.ts browser                                  a browser that keeps nothing
//
// Each says its address in one line. Both are there for one process of tests, which holds the other end of their input:
// that end closes when the process is gone, by whatever it was stopped, and then they end and clear away what they made.
// Where these two are killed as well, nobody is left to do that, and the next run clears their folders away (test/runningApp.ts).
// It takes a `killall -9 bun`, or its like on Windows, and Chrome goes on running then and is to be ended by hand. On Windows
// they are started detached, or the system would end them with every run.
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findChrome, WITH_A_MOUSE } from "../tools/workday/browser";

const [what, ...given] = process.argv.slice(2);

/** Windows lets go of the files of a program that has ended a moment later, and a busy machine much later. What is given up on stays. */
async function clear(folder: string) {
	for (const from = Date.now(); Date.now() - from < 60_000; ) {
		try {
			return rmSync(folder, { recursive: true, force: true });
		} catch {
			await Bun.sleep(100);
		}
	}
}

/** Reads what the tests say until they are gone. */
async function listen(said: (line: string) => void, gone: () => void) {
	// A key pressed in the terminal to stop the tests comes here too. What it does to the tests is what counts.
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, gone);
	for await (const text of Bun.stdin.stream().pipeThrough(new TextDecoderStream())) for (const line of text.split("\n")) if (line) said(line);
	gone();
}

async function host() {
	const { startWebHost } = await import("../src/bun/web");
	// As where the system has no file watch left. A private limit cannot be set on every system, and a real one is everybody's.
	if (process.env.SSL_STUDIO_NO_WATCHES)
		(await import("../src/bun/workspace")).WorkspaceFiles.watchWith = (() => {
			throw Object.assign(new Error("ENOSPC: no space left on device, watch"), { code: "ENOSPC" });
		}) as never;
	// As where it takes long until the language server is started: until the test puts `lsp-may-start` in the base folder.
	// Once `lsp-dies` is there the one that runs is ended, as by a crash, and the next waits for a new `lsp-may-start`.
	if (process.env.SSL_STUDIO_HOLDS_LSP) {
		const { LspProcess } = await import("../src/bun/lsp");
		const start = LspProcess.prototype.start;
		LspProcess.prototype.start = async function () {
			while (!existsSync(join(process.env.SSL_STUDIO_RUNNING!, "lsp-may-start"))) await Bun.sleep(20);
			start.call(this);
			const { proc } = this as unknown as { proc?: { kill(signal: string): void } };
			const dies = join(process.env.SSL_STUDIO_RUNNING!, "lsp-dies");
			const waits = setInterval(() => {
				if (!existsSync(dies)) return;
				clearInterval(waits);
				rmSync(dies);
				rmSync(join(process.env.SSL_STUDIO_RUNNING!, "lsp-may-start"));
				proc?.kill("SIGKILL");
			}, 20);
			waits.unref();
		};
	}
	const [port, page, ...folders] = given;
	const { server, backend, stop } = startWebHost({ port: Number(port), dist: page!, folder: folders.length > 1 ? folders : folders[0]! });
	/** What the page asked for that is not answered yet: the app is closed once what it wrote last is on the disk. */
	let asked = 0;
	let closing = false;
	const api = backend.api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
	for (const [name, call] of Object.entries(api))
		if (typeof call === "function")
			api[name] = async (...args) => {
				// For a page that is loaded again the host starts the language server anew. None is loaded any more.
				if (closing && name === "lspRestart") return;
				asked++;
				try {
					return await call.apply(api, args);
				} finally {
					asked--;
				}
			};
	console.log(`http://127.0.0.1:${server.port}/`);
	const end = () => (stop(), process.exit(0));
	void listen(
		async (line) => {
			closing = true;
			if (line === "close") for (const from = Date.now(); (server.pendingWebSockets || asked) && Date.now() - from < 5000; ) await Bun.sleep(10);
			end();
		},
		async () => {
			if (closing) return;
			closing = true;
			stop();
			process.chdir(tmpdir());
			await clear(process.env.SSL_STUDIO_RUNNING!);
			process.exit(0);
		},
	);
}

/** The browser that the machine has. Nothing is installed for the tests. */
function installed(): string {
	let found = "";
	try {
		found = findChrome();
	} catch {
		// Said below.
	}
	if (found && existsSync(found)) return found;
	console.error(`The tests in the running app need a browser, and ${found ? `there is none at ${found}, which WORKDAY_CHROME names` : "none was found"}. Install Google Chrome, Chromium or Microsoft Edge, or name the program of one in WORKDAY_CHROME.`);
	process.exit(1);
}

async function browser() {
	const chrome = installed();
	const profile = mkdtempSync(join(tmpdir(), `ssl-studio-browser-${process.pid}-`));
	const said = join(profile, "said.txt");
	const { platform } = process;
	// On Windows it begins a file there for some that it writes, and one stays when it is ended meanwhile. Elsewhere the path of its lock would be too long.
	const temporary = platform === "win32" ? { TEMP: profile, TMP: profile } : {};
	const program = Bun.spawn(
		[
			chrome, "--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars=false", WITH_A_MOUSE,
			// Nothing that a browser does by itself, for its maker or for the person whose browser it is.
			"--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--disable-breakpad", "--mute-audio", "--password-store=basic", "--use-mock-keychain", "--process-per-site",
			"about:blank",
		],
		// A group of its own, by which all that it starts can be ended. Windows would let a detached one outlive a run that is killed.
		{ stdin: "ignore", stdout: "ignore", stderr: Bun.file(said), detached: platform !== "win32", env: { ...process.env, ...temporary } },
	);
	/**
	 * Clears away what it wrote, once it has ended. The programs that it started can go on for a moment, and one of them writes what
	 * it kept into the folder, which is back then. An installed Chrome also has a folder beside it, for its lock.
	 */
	const clearUp = async () => {
		const goOn = () => {
			try {
				return process.kill(-program.pid, "SIGKILL");
			} catch {
				return false;
			}
		};
		// Windows clears no folder away that a program still has open.
		if (platform !== "win32") for (const from = Date.now(); goOn() && Date.now() - from < 10_000; ) await Bun.sleep(5);
		try {
			await clear(dirname(readlinkSync(join(profile, "SingletonSocket"))));
		} catch {
			// It has none.
		}
		await clear(profile);
	};
	let there = false;
	let stopped = false;
	const end = async () => {
		if (stopped) return;
		stopped = true;
		program.kill();
		const sure = setTimeout(() => program.kill("SIGKILL"), 2000);
		await program.exited;
		clearTimeout(sure);
		await clearUp();
		process.exit(0);
	};
	void listen(() => {}, end);
	// Half a second here, and many on a machine that has just been started.
	const file = join(profile, "DevToolsActivePort");
	for (const from = Date.now(); program.exitCode === null && program.signalCode === null; await Bun.sleep(20)) {
		const [port, path] = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
		if (port && path) {
			console.log(`ws://127.0.0.1:${port}${path.trim()}`);
			there = true;
			break;
		}
		if (Date.now() - from > 60_000) program.kill("SIGKILL");
	}
	await program.exited;
	if (stopped) return;
	// It ended by itself: why is in what it wrote. That has the page's console in it too, which can be long and says nothing of this.
	const own = readFileSync(said, "utf8").split(/^(?=\[\d+[:/])/m).filter((entry) => !/^\[[^\]]*:CONSOLE\b/.test(entry)).join("");
	console.error(`${there ? "" : "The browser did not start. "}It ended with ${program.signalCode ?? `code ${program.exitCode}`}. ${own.trim().slice(-600)}`.trim());
	await clearUp();
	process.exit(1);
}

await (what === "browser" ? browser() : host());
