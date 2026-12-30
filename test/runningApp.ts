// The app itself, in a browser of its own, for tests that press what a person presses and look at what a person sees
// and at the files on the disk (ADR 0119). Nothing in it stands in for anything: the built page, the app's own backend,
// the language server, git, real keys and a real mouse. Each test has a home folder and a project of its own.
//
//	test("a cell that is changed is the only change in the file", inApp({ files: { "registry/wells.csv": "…" } }, async (app) => {
//		await app.open("wells.csv");
//		…
//	}));
//
// Wait for what you look at (`sees`, `until`), never for a time. What the page throws fails the test.
import { setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { Browser, parseCombo, type Point } from "../tools/workday/browser";

// A start takes two seconds here, and ten on a busy Windows machine.
setDefaultTimeout(120_000);

const ROOT = resolve(import.meta.dir, "..");
/** How long a test waits for what it looks at. Shorter where a fault is planted, for then most of them wait to the end. */
const PATIENCE = Number(process.env.SSL_STUDIO_PATIENCE) || 20_000;
/** Whether the keys are a Mac's. SSL_STUDIO_AS_MAC=1 lets the page take itself for one on a Mac, which shows wrong keys without one. */
export const MAC = process.platform === "darwin" || process.env.SSL_STUDIO_AS_MAC === "1";
/** How many times slower the page is than this machine. SSL_STUDIO_SLOW_PAGE=6 shows here what fails on a Mac that GitHub lends. */
const SLOW = Number(process.env.SSL_STUDIO_SLOW_PAGE) || 1;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Clears a folder away. Windows lets go of the files of a program that has ended a moment later. */
async function clear(folder: string) {
	for (let tries = 0; tries < 40; tries++) {
		try {
			return rmSync(folder, { recursive: true, force: true });
		} catch {
			await sleep(100);
		}
	}
}

/** Every file the page is built from. */
function sources(): string[] {
	const all: string[] = [];
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) walk(path);
			else all.push(path);
		}
	};
	for (const folder of ["src/view", "src/shared"]) walk(join(ROOT, folder));
	return [...all, ...["vite.config.ts", "package.json", "hutch.lock"].map((name) => join(ROOT, name))].sort();
}

/**
 * The page, built from the source as it is now. Kept under what the source says, so that the test files of one run build it
 * once, and a break in a copy of the project (scripts/breaks.ts) has a page of its own. SSL_STUDIO_PAGES says where: in the first
 * folder it is built, and in any others it may be already.
 */
let page: Promise<string> | undefined;
let failures = 0;
/** What failed can have been the machine's doing, so the next test tries once more. After that it is the source's, and nobody waits for it again. */
export const built = () =>
	(page ??= build().catch((why) => {
		if (!failures++) page = undefined;
		throw why;
	}));
/** The app's source as Bun has read it once, for the next start: a third of what a start of the host costs. */
const READ = join(tmpdir(), "ssl-studio-transpiled");
/** Whether the process with that number has ended. */
function ended(pid: number): boolean {
	try {
		return !process.kill(pid, 0);
	} catch (why) {
		return (why as { code?: string }).code === "ESRCH";
	}
}
/** Whether the process that wrote its number there has ended. */
const gone = (file: string) => existsSync(file) && ended(Number(readFileSync(file, "utf8")));
/**
 * Clears away the folders of runs that were killed: each has the number of the process that made it in its name. Its helpers
 * clear up after it (runningHost.ts), unless they were killed as well.
 */
const swept = () => {
	for (const name of readdirSync(tmpdir())) {
		const by = /^ssl-studio-(?:browser|running)-(\d+)-\w+$/.exec(name)?.[1];
		if (!by || !ended(Number(by))) continue;
		try {
			rmSync(join(tmpdir(), name), { recursive: true, force: true });
		} catch {
			// Somebody holds it still. The next run finds it again.
		}
	}
};
/** Clears away what is a day old: pages that nothing has used since, and what a stopped run has left of its browser and its projects, or of a failure. */
function clearOld(pages: string, but: string) {
	const kinds: [string, RegExp][] = [[pages, /^ssl-studio-page-[0-9a-f]{16}(\.|$)/], [READ, /./], [tmpdir(), /^ssl-studio-(browser|running)-[\w-]+(\.png)?$/]];
	for (const [folder, kind] of kinds)
		for (const name of existsSync(folder) ? readdirSync(folder) : []) {
			if (!kind.test(name) || name === but || Date.now() - (statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < 24 * 3_600_000) continue;
			try {
				rmSync(join(folder, name), { recursive: true, force: true });
			} catch {
				// Somebody holds it still. It is there tomorrow too.
			}
		}
}
/** Gives the built page its name. Windows refuses that while something, such as its virus scanner, still reads one of the files. */
async function named(half: string, page: string) {
	for (const from = Date.now(); ; await sleep(100)) {
		try {
			return renameSync(half, page);
		} catch (why) {
			if (!existsSync(page) && Date.now() - from < 15_000) continue;
			await clear(half);
			// Another run has built the same meanwhile.
			if (existsSync(page)) return;
			throw why;
		}
	}
}
/** The scripts and style sheets that the page names itself: they are read before anything of the app is drawn. */
export const firstFiles = (page: string) => [...readFileSync(join(page, "index.html"), "utf8").matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map(([, file]) => file!);
/** The page with all that comes after the first one held back, until `letCome()` lets it come. */
export function heldBack(page: string, folder: string): string {
	const held = join(folder, "held-page");
	cpSync(page, held, { recursive: true });
	const first = firstFiles(page);
	for (const name of readdirSync(join(held, "assets"))) {
		// The views have names with a capital. What Monaco brings when it needs it is not the app's.
		if (!/^[A-Z].*\.js$/.test(name) || first.includes(`assets/${name}`)) continue;
		const file = join(held, "assets", name);
		writeFileSync(file, `await (globalThis.${LET_COME} ??= Promise.withResolvers()).promise;\n${readFileSync(file, "utf8")}`);
	}
	return held;
}
const LET_COME = "heldBackByTheTest";
async function build(): Promise<string> {
	// Without it the page is built all the same, and stays empty.
	if (!existsSync(join(ROOT, "src/view/public/onig.wasm"))) throw new Error("src/view/public/onig.wasm is missing. Run: bun scripts/assets.ts");
	const hash = createHash("sha256");
	for (const path of sources()) hash.update(path.slice(ROOT.length)).update("\0").update(readFileSync(path)).update("\0");
	const name = `ssl-studio-page-${hash.digest("hex").slice(0, 16)}`;
	const [pages, ...others] = (process.env.SSL_STUDIO_PAGES || tmpdir()).split(delimiter) as [string, ...string[]];
	for (const other of others) if (existsSync(join(other, name))) return join(other, name);
	const page = join(pages, name);
	const claim = `${page}.claimed`;
	const by = join(claim, "by");
	for (const from = Date.now(); !existsSync(page); ) {
		try {
			mkdirSync(claim);
		} catch (why) {
			if ((why as { code?: string }).code === "ENOENT") throw why;
			// Another test file builds it, and touches its claim meanwhile. One that was stopped half way does not.
			const touched = statSync(claim, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
			if (Date.now() - touched > 30_000 || gone(by)) await clear(claim);
			else if (Date.now() - from > 100_000) throw new Error(`The page is built by another run, which has not come to an end in 100 s. Its claim is ${claim}`);
			await sleep(200);
			continue;
		}
		const touch = setInterval(() => {
			try {
				utimesSync(claim, new Date(), new Date());
			} catch {
				// Somebody took this run for a stopped one. Then the page is built twice.
			}
		}, 2000);
		try {
			writeFileSync(by, String(process.pid));
			if (existsSync(page)) break;
			clearOld(pages, basename(claim));
			const half = mkdtempSync(`${page}.half-`);
			// `bun test` sets NODE_ENV to "test", and for that Vite takes the build of Solid that checks what an app does. Released is the other.
			const run = Bun.spawn([Bun.which("node") ?? process.execPath, join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--outDir", half, "--emptyOutDir"], { cwd: ROOT, env: { ...process.env, NODE_ENV: "production" }, stdout: "pipe", stderr: "pipe" });
			const said = await new Response(run.stderr).text();
			if (await run.exited) {
				await clear(half);
				throw new Error(`The page did not build: ${said.slice(-1500)}`);
			}
			await named(half, page);
		} finally {
			clearInterval(touch);
			await clear(claim);
		}
	}
	utimesSync(page, new Date(), new Date());
	return page;
}

const HELPER = join(ROOT, "test", "runningHost.ts");
/** Windows ends what a program has started together with it, but for what is detached: a helper has to clear up after the run that is over. */
const detached = process.platform === "win32";

/** The first line that a helper says: its address. What it says after that is let go. */
async function address(helper: Bun.Subprocess<"pipe", "pipe", any>): Promise<string | undefined> {
	const lines = helper.stdout.pipeThrough(new TextDecoderStream()).getReader();
	let said = "";
	while (!said.includes("\n")) {
		const { value, done } = await lines.read();
		if (done) return undefined;
		said += value;
	}
	void (async () => {
		while (!(await lines.read()).done);
	})();
	return said.slice(0, said.indexOf("\n")).trim();
}

type Heard = (method: string, params: any) => void;
/** Nothing in the page takes this long. One that has not answered by then never will. */
const SILENT = 60_000;
/** How small the browser draws the window while nobody looks. */
const SMALL = 0.02;

/** A browser that scripts/test.ts keeps for the files it runs one after another, and where their apps are. */
let [lent, port] = (process.env.SSL_STUDIO_BROWSER ?? "").split(" ");
// It holds the input of these tests as well, and that closes when it is stopped: then nobody waits for what they find.
if (lent) void Bun.stdin.text().then(() => process.exit(1));
/** Where the last app was. The next one is there too, for the sake of what the browser has read (`Chromium.empty`). */
let last = port ? `http://127.0.0.1:${port}/` : "";

/**
 * The browser of the tests of one file, started once. Each test has a window of its own in it, and a storage that is empty at first.
 * After a test that failed the next one has a new browser. It ends when this process does (runningHost.ts).
 */
class Chromium {
	private static one?: Promise<Chromium>;
	/** Whether a test is at work in it. */
	private static busy = false;
	private next = 1;
	/** The empty page that keeps the browser's process for the app (`empty`). */
	private keeper = "";
	private readonly waiting = new Map<number, { yes: (value: any) => void; no: (why: Error) => void; from?: string }>();
	private readonly windows = new Map<string, Heard>();
	/** Why nothing can be done with it any more. */
	private over?: Promise<Error>;
	private constructor(private readonly socket: WebSocket, private readonly helper?: Bun.Subprocess<"pipe", "pipe", "pipe">) {
		socket.onmessage = (event) => this.hears(JSON.parse(String(event.data)));
		socket.onclose = () => {
			this.over = new Response(helper?.stderr).text().then((why) => new Error(`The browser of these tests has ended, and nothing more can be seen or pressed. ${why}`.trim()));
			void this.over.then((why) => this.fail(why));
		};
	}

	/** For the test that begins now. */
	static now(): Promise<Chromium> {
		// The test before this one ran out of time. Bun then stops what it had started, and that can be the browser.
		if (this.busy) void this.leave(this.one);
		this.busy = true;
		return (this.one ??= this.start());
	}
	/** A test is at its end and has left nothing in it. */
	static done(one?: Promise<Chromium>) {
		if (one === this.one) this.busy = false;
	}
	/** Lets go of one, and the next test has another. A test that ran out of time comes here late: the next one keeps its own. */
	static async leave(one?: Promise<Chromium>) {
		if (one === this.one) (this.one = undefined), (this.busy = false);
		const it = await one?.catch(() => undefined);
		it?.helper?.stdin.end();
		await it?.helper?.exited;
	}
	private static async start(): Promise<Chromium> {
		const theirs = lent && (await this.reach(lent));
		lent = "";
		if (theirs) return new Chromium(theirs);
		// None was lent, or it has ended since the file before this one.
		const helper = Bun.spawn([process.execPath, HELPER, "browser"], { detached, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
		const at = await address(helper);
		const own = at && (await this.reach(at));
		if (own) return new Chromium(own, helper);
		helper.stdin.end();
		throw new Error((await new Response(helper.stderr).text()) || `The browser of these tests was started and does not answer at ${at}.`);
	}
	private static reach(at: string): Promise<WebSocket | undefined> {
		const socket = new WebSocket(at);
		return new Promise((yes) => ((socket.onopen = () => yes(socket)), (socket.onerror = () => yes(undefined))));
	}
	/** Tells whoever waits for an answer, of one window or of all, that none will come. */
	private fail(why: Error, window?: string) {
		for (const { no, from } of [...this.waiting.values()]) if (!window || from === window) no(why);
	}
	private hears(message: any) {
		if (!message.id) return this.windows.get(message.sessionId ?? message.params?.sessionId)?.(message.method, message.params);
		const call = this.waiting.get(message.id);
		this.waiting.delete(message.id);
		if (message.error) {
			const why = new Error(message.error.message);
			// A browser that ends lets its windows go first, and what is asked of one then is told that. Its end is what counts.
			if (/^Session with given id not found/.test(why.message)) void sleep(1000).then(() => this.over ?? why).then((said) => call?.no(said));
			else call?.no(why);
		}
		else call?.yes(message.result);
	}
	async send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
		if (this.over) throw await this.over;
		const id = this.next++;
		let late: Timer | undefined;
		try {
			return await new Promise((yes, no) => {
				this.waiting.set(id, { yes, no, from: sessionId });
				late = setTimeout(() => no(new Error(`The page has not answered for ${SILENT / 1000} s. It is busy with something that does not end.`)), SILENT);
				this.socket.send(JSON.stringify({ id, method, params, sessionId }));
			});
		} finally {
			clearTimeout(late);
			this.waiting.delete(id);
		}
	}

	/** A new window. The hand that presses in it and the eye that reads it are the working day's. */
	async open({ width, height }: { width: number; height: number }, downloads: string, mac: boolean, on: Heard): Promise<Browser> {
		const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
		const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
		let lost: Error | undefined;
		const lose = (why: string) => this.fail((lost = new Error(why)), sessionId);
		// The windows of a browser that ends are closed a moment before it does, and then that is what is said.
		let closed = () => {
			setTimeout(() => this.over ?? lose("The window of this test was closed, and nothing more can be seen or pressed."), 500);
		};
		const tell = (method: string, params: Record<string, any>) => this.send(method, params, sessionId);
		let size: Record<string, any> = {};
		let scale = SMALL;
		/**
		 * Nobody looks at the picture, and to draw it is a third of all the work: the browser draws it very small. The page does not
		 * notice, and its places are where they are. It is drawn in full for the picture of a test that failed, and once the wheel is
		 * turned, which the browser takes by what is drawn there.
		 */
		const draw = () => tell("Emulation.setDeviceMetricsOverride", { ...size, viewport: { x: 0, y: 0, width: size.width, height: size.height, scale } });
		const drawInFull = async () => {
			if (scale === 1) return;
			scale = 1;
			await draw();
			await tell("Runtime.evaluate", { expression: "new Promise((seen) => requestAnimationFrame(() => requestAnimationFrame(seen)))", awaitPromise: true });
		};
		let up: Promise<unknown> = Promise.resolve();
		const send = async (method: string, params: Record<string, any> = {}): Promise<any> => {
			if (lost) throw lost;
			if (method === "Input.dispatchKeyEvent") {
				// A key is let go while the next one goes down already: typing takes half the time. Whatever looks waits for it.
				if (params.type === "keyUp") return void (up = tell(method, params)).catch(() => {});
				const edit = mac && MAC_EDITS[`${params.modifiers & 1 ? "alt+" : ""}${params.modifiers & 4 ? "meta+" : ""}${params.modifiers & 8 ? "shift+" : ""}${params.key.toLowerCase()}`];
				return tell(method, edit ? { ...params, commands: [edit] } : params);
			}
			await up;
			if (method === "Emulation.setDeviceMetricsOverride") return (size = params), draw();
			if (method === "Page.captureScreenshot" || params.type === "mouseWheel") await drawInFull();
			return tell(method, params);
		};
		this.windows.set(sessionId, (method, params) => {
			if (method === "Page.javascriptDialogOpening") void send("Page.handleJavaScriptDialog", { accept: true });
			if (method === "Inspector.targetCrashed") lose("The page of this test has crashed.");
			if (method === "Target.detachedFromTarget") closed();
			on(method, params);
		});
		const window = Object.assign(Object.create(Browser.prototype), {
			mouse: { x: 0, y: 0 },
			send,
			// Until it is gone it can still write into the storage, which is the next test's then.
			close: async () => {
				const gone = new Promise<void>((yes) => (closed = yes));
				if (!this.over) await this.send("Target.closeTarget", { targetId }).then(() => Promise.race([gone, sleep(2000)])).catch(() => {});
				this.windows.delete(sessionId);
			},
		}) as Browser;
		// A browser keeps Ctrl+W, Ctrl+N and a few more for its own tabs and windows, but not in a window that fills the screen.
		const { windowId } = await this.send("Browser.getWindowForTarget", { targetId });
		await this.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "fullscreen" } });
		await Promise.all([
			...["Page", "Runtime", "Inspector"].map((domain) => send(`${domain}.enable`)),
			send("Emulation.setFocusEmulationEnabled", { enabled: true }),
			window.size(width, height),
			// The desktop of whoever runs the tests can be a dark one.
			window.theme("light"),
			...(SLOW > 1 ? [send("Emulation.setCPUThrottlingRate", { rate: SLOW })] : []),
			...(mac && process.platform !== "darwin" ? [send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", platform: "MacIntel" })] : []),
			this.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }),
			// What the app exports from a browser is a download: it lands in the test's own folder, to be read.
			this.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }),
		]);
		return window;
	}
	/**
	 * Empties what the browser keeps for an address. All tests of a file are at one address and in one process of the browser, which
	 * an empty page holds between them: so it reads the app's code once, which is half of what a start costs.
	 */
	async empty(url: string, window: Browser) {
		await window.send("Storage.clearDataForOrigin", { origin: url.slice(0, -1), storageTypes: "all" });
		this.keeper ||= (await this.send("Target.createTarget", { url: `${url}favicon.svg`, background: true })).targetId;
	}
}

/** With "/" in every path. Which separator the window shows is the system's, and is asked of `look()` where it matters. */
const slashed = (text: string) => text.replaceAll("\\", "/");
/** Whether a text has these words. */
const has = (text: string, words: string | RegExp) => (typeof words === "string" ? slashed(text).includes(slashed(words)) : words.test(text) || words.test(slashed(text)));
/** Whether a file could not be read because somebody has it at this moment, as Windows says of one that is just being replaced. */
const isHeld = (why: unknown) => ["EBUSY", "EPERM", "EACCES"].includes((why as { code?: string } | null)?.code ?? "");

export type SetUp = {
	/** The project: its files by path, or a folder of this repository to copy. */
	files?: Record<string, string | Uint8Array>;
	from?: string;
	/** Other folders of the workspace, by name. */
	beside?: Record<string, Record<string, string>>;
	/** With git: the files above are its first commit. */
	git?: boolean;
	/** With git's setting of that name, as Git for Windows is installed: LF in the repository and CRLF in the files it writes. */
	autocrlf?: boolean;
	settings?: Record<string, unknown>;
	size?: { width: number; height: number };
	/** Done in the folder before the app starts. `git` runs git there and gives what it says. */
	before?: (folder: string, git: (...args: string[]) => string) => void | Promise<void>;
	/** More for the app's surroundings, such as a program that stands in for the agent's. */
	env?: Record<string, string>;
	/** With the keys of a Mac, on whatever system this is. */
	mac?: boolean;
	/** What comes after the first page is held back until `letCome()`, after each start (ADR 0136). */
	held?: boolean;
	/** For a test that has more time than the others: when it says where it stands, a little before that is up. */
	lastWord?: number;
};

/** `dim` presses a button that is greyed out too. Otherwise a press waits until it is not, as a person does. */
type How = { button?: "left" | "right"; count?: number; modifiers?: number; pause?: number; dim?: boolean };
export const RIGHT: How = { button: "right" };
export const DOUBLE: How = { count: 2 };
export const SHIFT: How = { modifiers: 8 };
/** The line end of a file that is new: the system's, as in VS Code. A file that was there keeps its own. */
export const NEW_LINE = process.platform === "win32" ? "\r\n" : "\n";
export const CTRL: How = { modifiers: MAC ? 4 : 2 };

/** A cell of a table, both counted from 1 and the row as the file has it: to click, and to look in. */
export const cell = (row: number, column: number) => `[data-row="${row - 1}"] > [data-col="${column - 1}"]`;

/** A file as it was, with these pieces changed and nothing else. Each piece stands in it once. */
export const but = (text: string, ...changes: [from: string, to: string][]) =>
	changes.reduce((now, [from, to]) => {
		if (now.split(from).length !== 2) throw new Error(`This stands ${now.split(from).length - 1} times in the text, not once: ${from}`);
		return now.replace(from, () => to);
	}, text);

/**
 * What a Mac's system does in a box that is the browser's own. A page without a window has no system behind it, so the key says
 * what it is for. The app and its editors come first, as always.
 */
const MAC_EDITS: Record<string, string> = {
	"meta+a": "selectAll", "meta+c": "copy", "meta+v": "paste", "meta+x": "cut", "meta+z": "undo", "meta+shift+z": "redo",
	...Object.fromEntries(
		Object.entries({ "meta+arrowup": "moveToBeginningOfDocument", "meta+arrowdown": "moveToEndOfDocument", "meta+arrowleft": "moveToLeftEndOfLine", "meta+arrowright": "moveToRightEndOfLine", "alt+arrowleft": "moveWordLeft", "alt+arrowright": "moveWordRight" })
			.flatMap(([key, does]) => [[key, does], [key.replace("arrow", "shift+arrow"), `${does}AndModifySelection`]]),
	),
};

export class RunningApp {
	/** What the page threw. A test ends with none. */
	readonly thrown: string[] = [];
	/** What is still being asked about what was thrown. */
	private readonly asking: Promise<unknown>[] = [];
	private browser!: Browser;
	private host?: Bun.Subprocess<"pipe", "pipe", any>;
	private chromium?: Promise<Chromium>;
	private url = "";
	private readonly mac: boolean;
	private static first = 0;
	private constructor(readonly base: string, readonly folder: string, private readonly folders: string[], private readonly page: string, private readonly setUp: SetUp) {
		this.mac = setUp.mac ?? MAC;
	}

	static async start(setUp: SetUp): Promise<RunningApp> {
		const page = await built();
		if (!RunningApp.first++) swept();
		const base = realpathSync(mkdtempSync(join(tmpdir(), `ssl-studio-running-${process.pid}-`)));
		const folder = join(base, "work", "wells");
		const others = Object.entries(setUp.beside ?? {}).map(([name, files]) => [join(base, "work", name), files] as const);
		const app = new RunningApp(base, folder, [folder, ...others.map(([path]) => path)], setUp.held ? heldBack(page, base) : page, setUp);
		const put = (root: string, files: Record<string, string | Uint8Array>) => {
			for (const [path, text] of Object.entries(files)) {
				mkdirSync(dirname(join(root, path)), { recursive: true });
				writeFileSync(join(root, path), text);
			}
		};
		try {
			mkdirSync(folder, { recursive: true });
			if (setUp.from) cpSync(join(ROOT, setUp.from), folder, { recursive: true });
			put(folder, setUp.files ?? {});
			for (const [path, files] of others) put(path, files);
			mkdirSync(join(base, "home", ".config", "ssl-studio"), { recursive: true });
			writeFileSync(join(base, "home", ".gitconfig"), `[user]\n\tname = Sam Reed\n\temail = sam@example.test\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = ${setUp.autocrlf ?? false}\n`);
			if (setUp.settings) writeFileSync(join(base, "home", ".config", "ssl-studio", "settings.json"), JSON.stringify(setUp.settings));
			if (setUp.git) {
				app.git("init", "-q");
				app.git("add", "-A");
				app.git("commit", "-q", "-m", "First");
			}
			await setUp.before?.(folder, (...args) => app.git(...args));
			const chromium = (app.chromium = Chromium.now());
			await Promise.all([app.window(), app.serve()]);
			await (await chromium).empty(app.url, app.browser);
			await app.drawn();
			await app.browser.evaluate("navigator.clipboard.writeText('')");
		} catch (why) {
			await app.failed();
			throw why;
		}
		return app;
	}

	/** A new window of the browser, for the app to be shown in. */
	private async window() {
		const chromium = await this.chromium!;
		this.browser = await chromium.open(this.setUp.size ?? { width: 1440, height: 900 }, join(this.base, "downloads"), this.mac, (method, params) => {
			if (method === "Runtime.exceptionThrown") this.throws(params.exceptionDetails ?? {});
		});
	}

	/** An error says itself what it is. Of an event the browser says that it is one, and no more: it is asked what happened, and to what. */
	private throws({ text, url, lineNumber, stackTrace, exception }: Record<string, any>) {
		const at = this.thrown.push(String(exception?.description ?? text)) - 1;
		if (!exception?.objectId || exception.subtype === "error") return;
		const from = stackTrace?.callFrames?.[0] ?? (url ? { url, lineNumber } : undefined);
		const what = this.browser.send("Runtime.callFunctionOn", { objectId: exception.objectId, returnByValue: true, functionDeclaration: `function () {
			if (!(this instanceof Event)) return JSON.stringify(this)?.slice(0, 300) ?? "";
			const to = this.target;
			return [this.type, this.message, to && "at " + (to.outerHTML?.slice(0, 300) ?? to.constructor.name), to?.url ?? to?.src ?? to?.error?.message].filter(Boolean).join(", ");
		}` });
		this.asking.push(Promise.race([what, sleep(2000)]).then((said) => {
			this.thrown[at] = [`${this.thrown[at]}: ${said?.result?.value || "no more is known of it"}`, text, from && `${from.url}:${from.lineNumber + 1}`].filter(Boolean).join(", ");
		}, () => {}));
	}
	/** All that the page has thrown, once what can be known of it is known. */
	async allThrown() {
		await Promise.all(this.asking);
		return this.thrown;
	}
	/** Nothing of the surroundings that could reach an account, a setting or an agent of the person whose machine this is. */
	private get surroundings(): Record<string, string> {
		const home = join(this.base, "home");
		const kept = Object.entries(process.env).filter(([name, value]) => value !== undefined && !/key|token|secret|password|opencode|anthropic|openai|^(ssl_studio|git)_/i.test(name)) as [string, string][];
		// The app starts the agent that it finds. One that is installed here is left out, unless git is in the same folder.
		const has = (folder: string, program: string) => ["", ".exe", ".cmd"].some((end) => existsSync(join(folder, program + end)));
		const programs = kept.map(([name, value]) => (/^path$/i.test(name) ? [name, value.split(delimiter).filter((folder) => !has(folder, "opencode") || has(folder, "git")).join(delimiter)] : [name, value]));
		return {
			...Object.fromEntries(programs),
			HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
			XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
			GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LANG: "C.UTF-8",
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: READ,
			...this.setUp.env,
		};
	}
	/** Starts the app's own host. It is at the address it had before, for a browser keeps by address what a window remembers. */
	private async serve() {
		let port = new URL(this.url || last || "http://127.0.0.1:0").port || "0";
		for (const from = Date.now(); ; await sleep(100)) {
			// The host serves `dist` beside its own source.
			this.host = Bun.spawn([process.execPath, HELPER, "host", port, this.page, ...this.folders], {
				detached,
				cwd: this.base,
				env: { ...this.surroundings, SSL_STUDIO_RUNNING: this.base },
				stdin: "pipe",
				stdout: "pipe",
				stderr: Bun.file(join(this.base, "host.err")),
			});
			const at = await address(this.host);
			if (at) return void (this.url = last = at);
			await this.host.exited;
			// The system can hold an address a moment longer than the program that had it. A new app may have another as well.
			if (port !== "0" && !this.url) port = "0";
			else if (port === "0" || Date.now() - from > 10_000) throw new Error(`The app did not come up. ${this.hostSaid()}`);
		}
	}
	private hostSaid() {
		return readFileSync(join(this.base, "host.err"), "utf8").trim().slice(-1500);
	}
	/** Tells the host to end, and waits until it has. */
	private async leave(word: "close" | "end") {
		const host = this.host;
		this.host = undefined;
		if (!host) return;
		host.stdin.write(`${word}\n`);
		host.stdin.end();
		const sure = setTimeout(() => host.kill("SIGKILL"), 10_000);
		await host.exited;
		clearTimeout(sure);
	}
	private async drawn() {
		await this.browser.send("Page.navigate", { url: this.url });
		await this.until("the window is drawn", () => this.browser.evaluate<boolean>("document.querySelectorAll('button').length > 5"), 60_000);
		await this.browser.settle();
	}

	/** Runs git in the project, or in the folder of that name beside it, and gives what it says. */
	git(...args: string[]): string {
		// A question that also wrote the index anew would hold it for a moment, and a switch of the app's would be refused in it.
		const run = Bun.spawnSync(["git", ...args], { cwd: this.folder, env: { ...this.surroundings, GIT_OPTIONAL_LOCKS: "0" } });
		if (run.exitCode) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
		return run.stdout.toString().trimEnd();
	}

	// ------------------------------------------------------------ what a hand does

	/** Keys, one after another: `keys("mod+p")`, `keys("down", "enter")`. `mod` is Cmd on a Mac and Ctrl elsewhere. */
	async keys(...combos: string[]) {
		for (const combo of combos) {
			const said = combo.replace(/\bmod\b/g, this.mac ? "meta" : "ctrl");
			parseCombo(said);
			await this.browser.combo(said);
			await this.browser.settle(1500);
		}
	}
	/** One key right after the other, with no wait for what each of them does. */
	async quickly(...combos: string[]) {
		await Promise.all(combos.map((combo) => this.browser.combo(combo.replace(/\bmod\b/g, this.mac ? "meta" : "ctrl"))));
		await this.browser.settle(1500);
	}
	/** Typed a key at a time. What comes while somebody types, as completion does, comes at a person's pace: 40 ms and more. */
	async type(text: string, pace = 3) {
		await this.browser.type(text, pace);
		await this.browser.settle(1500);
	}
	/** To the end of the text the keyboard is in, or of a table. On a Mac an editor has another key for it than a table. */
	toEnd() {
		return this.toEdge("end", "down");
	}
	/** To its beginning. */
	toStart() {
		return this.toEdge("home", "up");
	}
	private async toEdge(key: string, onMac: string) {
		await this.keys(`mod+${this.mac && /^(the (code|document) editor|textbox)/.test(await this.keyboard()) ? onMac : key}`);
	}
	/** Over a word of the text, to the left or to the right, and with `choose` the word is chosen. */
	async byWord(way: "left" | "right", choose?: "choose") {
		await this.keys(`${this.mac ? "alt" : "ctrl"}+${choose ? "shift+" : ""}${way}`);
	}
	/** To a line of the open file, and to a place in it. */
	async goTo(line: number, column = 1) {
		// With the Ctrl key on a Mac too (ADR 0133).
		await this.keys("ctrl+g");
		await this.until("a line is asked for", async () => (await this.keyboard()).startsWith("combobox"));
		await this.type(`${line}:${column}`);
		await this.keys("enter");
		await this.sees(`Line ${line}, column ${column}.`);
	}
	/** Until Source control lists just this, as `Staged Changes: a.md M | Changes: b.md U`. */
	lists(wanted: string) {
		let now = "";
		return this.until(() => `Source control lists ${wanted || "nothing"}. It lists ${now}`, async () => {
			const sections: { head: string; rows: string[] }[] = [];
			for (const [, head, row] of (await this.look("[data-panel=git]")).matchAll(/^\[\d+\] (?:button "(Merge Changes|Staged Changes|Changes)"|option "([^"]*)")/gm)) {
				if (head) sections.push({ head, rows: [] });
				else sections.at(-1)?.rows.push(row!);
			}
			return (now = sections.map(({ head, rows }) => `${head}: ${rows.join(", ")}`).join(" | ")) === wanted;
		});
	}
	/** Go Back, to where the cursor was. */
	async back() {
		await this.keys(this.mac ? "ctrl+-" : "alt+left");
	}
	async paste(text: string) {
		await this.browser.evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		await this.keys("mod+v");
	}
	/** What is copied. Windows gives every line end in it as CR and LF, whoever wrote it: they are as the app wrote them here. */
	async clipboard(): Promise<string> {
		const text = await this.browser.evaluate<string>("navigator.clipboard.readText()");
		return process.platform === "win32" ? text.replaceAll("\r\n", "\n") : text;
	}
	/** Where to press: the words on a thing (whole, else in part), a selector that begins with `.`, `#`, `[` or `name[`, or a place. */
	private async at(what: string | Point, dimToo = true): Promise<Point> {
		if (typeof what !== "string") return what;
		const now = () => this.found<Point>(async () => {
			const at = await (/^([.#[]|[a-z]+\[)/.test(what)
				? this.browser.evaluate<any>(`(() => { const all = [...document.querySelectorAll(${JSON.stringify(what)})], el = all.find((it) => it.getClientRects().length); if (!el) return { error: ${JSON.stringify(`Nothing in sight fits ${what}.`)} }; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, dim: el.matches(":disabled") }; })()`)
				: this.browser.page<any>("find", what));
			return at.dim && !dimToo ? { error: `Greyed out: ${at.says ?? what}` } : at;
		});
		// While the window is still being drawn a thing moves on, and a press would go to what comes to its place.
		let at = await now();
		for (const from = Date.now(); Date.now() - from < 1500; ) {
			await sleep(30);
			const was = at;
			at = await now();
			if (at.x === was.x && at.y === was.y) break;
		}
		return at;
	}
	/** Asks until there is an answer that is no error. */
	private async found<T>(ask: () => Promise<T | { error: string }>): Promise<T> {
		let why = "";
		let answer: T | undefined;
		await this.until(
			() => why,
			async () => {
				const now = await ask();
				if (now && typeof now === "object" && "error" in now) return (why = now.error), false;
				answer = now as T;
				return true;
			},
		);
		return answer!;
	}
	/**
	 * A thing in one part of the window, where its words stand in another part too: `click(await app.in("[data-panel=explorer]", "Depths.ssl"))`.
	 * Its words are whole, else it begins with them. Of several, `which` says the one, counted from 1.
	 */
	async in(within: string, words: string, which?: number): Promise<string> {
		const { number } = await this.found<{ number: string }>(async () => {
			const things = [...(await this.look(within)).matchAll(/^\[(\d+)\] [\w-]+ "(.*?)"(?: \{(.*?)\})?(?= \(|$)/gm)].map(([, number, name, title]) => ({ number: number!, name: name!, title }));
			const whole = things.filter(({ name, title }) => [name, title].some((each) => each !== undefined && slashed(each) === slashed(words)));
			const fit = whole.length ? whole : things.filter(({ name }) => slashed(name).startsWith(slashed(words)));
			if (which ? fit[which - 1] : fit.length === 1) return fit[(which ?? 1) - 1]!;
			return { error: `${fit.length} things in ${within} say "${words}"${which ? `, and number ${which} is asked for` : fit.length ? `: ${fit.map(({ name }) => name).join(", ")}. Say which` : ""}.` };
		});
		return number;
	}
	/** Where words stand in the text of an open file, a script or a document: to click on them or to rest on them. Only what is in sight. */
	written(words: string): Promise<Point> {
		return this.found(() =>
			this.browser.evaluate<any>(`(() => {
				const words = ${JSON.stringify(words)}, top = (it) => it.getBoundingClientRect().top;
				for (const line of [...document.querySelectorAll(".view-lines .view-line, .cm-content .cm-line, .cm-content > :not(.cm-line)")].sort((a, b) => top(a) - top(b))) {
					const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), nodes = [];
					let text = "";
					for (let node; (node = walk.nextNode()); text += node.data) nodes.push([text.length, node]);
					const place = (at) => { const [from, node] = nodes.findLast(([from]) => from <= at); return [node, at - from]; };
					text = text.replace(/\\u00a0/g, " ");
					for (let from = text.indexOf(words); from >= 0; from = text.indexOf(words, from + 1)) {
						const range = document.createRange(), [last, end] = place(from + words.length - 1);
						range.setStart(...place(from));
						range.setEnd(last, end + 1);
						const { left, top, width, height } = range.getBoundingClientRect(), at = { x: left + width / 2, y: top + height / 2 };
						if (width && line.closest(".monaco-editor, .cm-editor").contains(document.elementFromPoint(at.x, at.y))) return at;
					}
				}
				return { error: "Not in sight in the text of an open file: " + words };
			})()`),
		);
	}
	async click(what: string | Point, how: How = {}) {
		// On a Mac the browser makes the menu's button of a press with Ctrl.
		if (this.mac && (how.modifiers ?? 0) & 2) how = { ...how, button: "right" };
		await this.browser.click(await this.at(what, how.dim ?? false), how);
		await this.browser.settle(1500);
	}
	async hover(what: string | Point) {
		await this.browser.move(await this.at(what));
		await this.browser.settle(1500);
	}
	/**
	 * Drags something. What the browser itself carries (a file, a tab, a piece from the palette) is taken only by a place that was
	 * asked: with `shown`, a selector of what the place then shows, the hand rests there until it does.
	 */
	async drag(from: string | Point, to: string | Point, shown?: string) {
		const [start, end] = [await this.at(from), await this.at(to)];
		const mouse = (type: string, at: Point, more: object) => this.browser.send("Input.dispatchMouseEvent", { type, ...at, button: "left", ...more });
		await this.browser.move(start);
		await mouse("mousePressed", start, { clickCount: 1 });
		for (let step = 1; step <= 8; step++) await mouse("mouseMoved", { x: start.x + ((end.x - start.x) * step) / 8, y: start.y + ((end.y - start.y) * step) / 8 }, { buttons: 1 });
		if (shown)
			await this.until(`the place shows that it takes what is held: ${shown}`, async () => {
				for (const x of [end.x + 1, end.x]) await mouse("mouseMoved", { ...end, x }, { buttons: 1 });
				return this.browser.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(shown)}))`);
			});
		await mouse("mouseReleased", end, { clickCount: 1 });
		await this.browser.settle(1500);
	}
	/** Takes one from a list that drops down, which the system draws and no mouse of a page reaches. The first words of the list's name will do. */
	async choose(list: string, item: string) {
		await this.found<{ says: string }>(async () => {
			const lists = [...(await this.look()).matchAll(/^\[(\d+)\] select "(.*?)"(?= [{(])/gm)].filter(([, , name]) => name!.startsWith(list));
			const [one] = lists.filter(([, , name]) => name === list).concat(lists);
			return one ? this.browser.page<{ says: string }>("choose", one[1], item) : { error: `No list that drops down is called "${list}".` };
		});
		await this.browser.settle(1500);
	}
	/** Turns the wheel, and waits until the page has heard of it: a busy browser is told long before it scrolls. */
	async wheel(by: number, over: string | Point) {
		const at = await this.at(over);
		await this.browser.evaluate("void (window.wheelHeard = new Promise((heard) => addEventListener('wheel', () => requestAnimationFrame(() => requestAnimationFrame(() => heard(true))), { once: true, capture: true, passive: true })))");
		await this.browser.wheel(by, at);
		await this.browser.evaluate("window.wheelHeard");
		await this.browser.settle(1500);
	}
	async size(width: number, height: number) {
		await this.browser.size(width, height);
		await this.browser.settle();
	}
	async theme(value: "light" | "dark") {
		await this.browser.theme(value);
		await this.browser.settle();
	}
	/** Closes the app and opens it again, as on the next morning: the same folders, the same settings, and what its window remembers. */
	async again() {
		// The host ends once the window is gone and what it wrote as it went is on the disk.
		const left = this.leave("close");
		await this.browser.send("Page.navigate", { url: "about:blank" });
		await left;
		await this.serve();
		await this.drawn();
	}
	/**
	 * The app ends as in a crash, with nobody told, and is opened again. Its window's own storage is gone: a browser
	 * writes that to the disk when it sees fit, and what it had not written yet is what a crash takes. The app's own files stay.
	 */
	async killed() {
		const host = this.host!;
		this.host = undefined;
		host.kill("SIGKILL");
		await host.exited;
		// The page finds that nobody is there any more, and is gone before it can tell anybody.
		await this.browser.close();
		await Promise.all([this.window(), this.serve()]);
		await (await this.chromium!).empty(this.url, this.browser);
		await this.drawn();
	}
	/** A second tab of the browser with the same project, as one that was copied by hand. The hand is in it for the work, and it is closed then: `first` puts it back into the first tab for a while. */
	async copied(work: (first: (work: () => Promise<void>) => Promise<void>) => Promise<void>) {
		const first = this.browser;
		await this.window();
		const second = this.browser;
		try {
			await this.drawn();
			await work(async (there) => {
				this.browser = first;
				await there();
				this.browser = second;
			});
		} finally {
			await second.close();
			this.browser = first;
		}
	}
	/** Lets what comes after the first page come, where a test holds it back, or has it fail. */
	letCome(how: "resolve" | "reject" = "resolve") {
		// Nobody may have asked for any of it yet: then the page is not to say that a failure went unheard.
		return this.measure<void>(`(() => { const come = (globalThis.${LET_COME} ??= Promise.withResolvers()); come.promise.catch(() => {}); come.${how}(new Error("It is not on the disk.")); })()`);
	}
	/** A command by its words in the palette. */
	async command(words: string) {
		await this.keys("mod+shift+p");
		await this.until("the palette is open", async () => (await this.keyboard()).startsWith("combobox"));
		await this.type(words);
		await this.until(`the palette has "${words}"`, async () => (await this.look("[role=dialog]")).toLowerCase().includes(words.toLowerCase()));
		await this.keys("enter");
	}
	/** A file by its name, as with Ctrl+P. Of two with one name the folder says which: `open("Wells/Depths.ssl")`. */
	async open(name: string) {
		await this.keys("mod+p");
		await this.until("quick open is there", async () => (await this.keyboard()).startsWith("combobox"));
		await this.type(name);
		const { down } = await this.found<{ down: number }>(async () => {
			const rows = await this.browser.evaluate<{ path: string; on: boolean }[]>(`[...document.querySelectorAll("[role=dialog] [role=option]")].map((row) => ({ path: row.querySelector(".detail")?.textContent.split(" · ").at(-1).trim().replaceAll("\\\\", "/") ?? "", on: row.ariaSelected === "true" }))`);
			const whole = rows.filter(({ path }) => path === name);
			const files = whole.length ? whole : rows.filter(({ path }) => path.endsWith(`/${name}`));
			if (files.length === 1) return { down: rows.indexOf(files[0]!) - rows.findIndex(({ on }) => on) };
			return { error: `Quick Open has ${files.length ? `${files.length} files` : "no file"} ${name}. It lists: ${rows.map(({ path }) => path).join(", ") || "nothing"}` };
		});
		await this.keys(...Array.from({ length: Math.abs(down) }, () => (down > 0 ? "down" : "up")), "enter");
		await this.until(`${name} is open`, async () => (await this.look()).split("\n").some((line) => /\btab\b/.test(line) && /selected/.test(line) && line.includes(basename(name))));
	}
	/** The chart of a plan, once it is drawn: until then it has the keyboard already, and drops what is pressed. */
	async chart(plan: string) {
		await this.open(plan);
		await this.until("the chart is drawn and has the keyboard", async () => (await this.keyboard()).startsWith('application "Plan chart') && this.browser.evaluate<boolean>("Boolean(document.querySelector('.graph-canvas .plan-node[aria-label]'))"));
	}

	// ------------------------------------------------------------ what a person sees

	/** What is on the screen, as text, or in a part of it: things to press, words, and the lines of the editors. */
	look(within?: string): Promise<string> {
		return this.browser.page<string>("look", within);
	}
	/** What has the keyboard, what is open in front, and the notices that stand there. */
	front(): Promise<{ keyboard: string; dialogs: string[]; notices: string[] }> {
		return this.browser.page("front");
	}
	async keyboard(): Promise<string> {
		return (await this.front()).keyboard;
	}
	/** Until this has the keyboard: some of it is given a moment after what it is in has come. */
	async keyboardOn(what: string) {
		let has = "";
		await this.until(() => `the keyboard on ${what}. ${has} has it`, async () => (has = await this.keyboard()) === what);
	}
	/** For what no person reads off the screen: a colour, a width, where something is scrolled to. */
	measure<T>(expression: string): Promise<T> {
		return this.browser.evaluate<T>(expression);
	}
	/** The day it is for the app. `bun test` itself counts in UTC, where it is another one for some hours of each day. */
	day() {
		return this.measure<string>("new Date().toLocaleDateString('sv')");
	}
	async until(what: string | (() => string), holds: () => boolean | Promise<boolean>, most = PATIENCE) {
		const does = async () => {
			try {
				return await holds();
			} catch (why) {
				// It says what it says in a moment.
				if (isHeld(why)) return false;
				throw why;
			}
		};
		for (const from = Date.now(); !(await does()); await this.next()) {
			if (this.host && (this.host.exitCode !== null || this.host.signalCode)) throw new Error(`The app's host has ended (${this.host.signalCode ?? `code ${this.host.exitCode}`}), and nothing more comes. ${this.hostSaid()}`);
			if (Date.now() - from > most) throw new Error(`Not within ${most / 1000} s: ${typeof what === "string" ? what : what()}\n${await this.told()}`);
		}
	}
	/** Until something in the window has changed, or a moment has gone: what is waited for can be on the disk. To look costs more than to wait. */
	private async next() {
		await this.browser.evaluate("new Promise((done) => { const seen = () => (clearTimeout(late), watch.disconnect(), setTimeout(done, 25)); const watch = new MutationObserver(seen), late = setTimeout(seen, 100); watch.observe(document, { childList: true, subtree: true, attributes: true, characterData: true }); })").catch(() => sleep(40));
	}
	/** Until the keyboard is there, nothing stands in front, and these notices are there and no other. */
	comesTo(keyboard: string, ...notices: string[]) {
		const wanted = slashed(notices.sort().join("\n"));
		return this.until(`the keyboard on ${keyboard}, and said: ${wanted || "nothing"}`, async () => {
			const now = await this.front();
			return now.keyboard === keyboard && !now.dialogs.length && slashed(now.notices.sort().join("\n")) === wanted;
		});
	}
	/** Until the words are on the screen, or in a part of it. A path has "/" in them, whatever the system writes. */
	async sees(words: string | RegExp, within?: string) {
		await this.until(`on the screen: ${words}`, async () => has(await this.look(within), words));
	}
	async seesNo(words: string | RegExp, within?: string) {
		await this.until(`gone from the screen: ${words}`, async () => !has(await this.look(within), words));
	}
	/** What stands in the window, for whoever reads why a test failed. The words come first: a busy machine takes seconds for the picture, or never draws it. */
	async told(most = 10_000): Promise<string> {
		const [front, look] = [await this.front(), await this.look()];
		const file = join(tmpdir(), `ssl-studio-running-${basename(this.base).slice(-6)}.png`);
		const picture = await Promise.race([this.browser.shot().then((shot) => (writeFileSync(file, shot), file)), sleep(most).then(() => `none within ${most / 1000} s`)]);
		// A notice leaves after ten seconds, and what it said is often why nothing came.
		const bell = await this.measure<string>(`(async () => {
			if (!document.querySelector(".notice-list")) document.querySelector(".status-bell")?.click();
			await new Promise((done) => setTimeout(done, 200));
			return [...document.querySelectorAll(".notice-list .toast, .notice-list-rows > *")].map((each) => each.innerText.replace(/\\s+/g, " ").trim()).filter((each, at, all) => each && all.indexOf(each) === at).join(" | ");
		})()`).catch((why) => `not to be read (${why})`);
		// Which one GitHub has is written nowhere else, and versions differ in when they let go of a greyed-out button.
		const { product } = await this.browser.send("Browser.getVersion").catch(() => ({ product: "a browser that does not say its version" }));
		return `In ${product}. Keyboard: ${front.keyboard}. In front: ${front.dialogs.join(" | ") || "nothing"}. Notices: ${front.notices.join(" | ") || "none"}. Behind the bell: ${bell || "none"}. Thrown: ${(await this.allThrown()).join(" | ") || "nothing"}\nPicture: ${picture}\n${look.slice(0, 9000)}`;
	}

	// ------------------------------------------------------------ what is on the disk

	path(path: string): string {
		return join(this.folder, path);
	}
	disk(path: string): string {
		return readFileSync(this.path(path), "utf8");
	}
	there(path: string): boolean {
		return existsSync(this.path(path));
	}
	/** Until a file says exactly this. What it says instead is told when it does not. */
	async saved(path: string, text: string | ((text: string) => boolean)) {
		const holds = () => this.there(path) && (typeof text === "string" ? this.disk(path) === text : text(this.disk(path)));
		const differs = (now: string, wanted: string) => {
			const [has, should] = [now.split("\n"), wanted.split("\n")];
			const at = should.findIndex((line, n) => line !== has[n]);
			const line = at < 0 ? should.length : at;
			return `Line ${line + 1} is ${JSON.stringify(has[line]) ?? "not there"} and should be ${JSON.stringify(should[line]) ?? "none"}.\n`;
		};
		await this.until(() => (this.there(path) ? `${path} is saved as expected. ${typeof text === "string" ? differs(this.disk(path), text) : ""}It says:\n${this.disk(path)}\n` : `${path} is saved. It is not there.`), holds);
	}

	/** Closes it, and its browser with it: what it has left there is not for the next test. */
	async failed() {
		await this.close();
		await Chromium.leave(this.chromium);
	}
	async close() {
		// The host first: to it a window that goes is one that is loaded again, and it would start the language server for it.
		await this.leave("end");
		await this.browser?.close();
		Chromium.done(this.chromium);
		await clear(this.base);
	}
}

/** When a test says where it stands, a little before Bun ends it without a word of that. */
const LAST_WORD = Number(process.env.SSL_STUDIO_LAST_WORD) || 112_000;
/** Does the work, and fails with what was asked of the app last where that has not come to an end. */
async function within(app: RunningApp, begun: number, lastWord: number, work: (app: RunningApp) => Promise<void>) {
	let last = "nothing yet";
	// Where the time went: one step that does not end, or a machine on which every step takes long.
	const start = Date.now() - begun;
	const steps = new Map<string, { times: number; took: number }>();
	const spent = () => `Its start took ${Math.round(start / 1000)} s${[...steps].filter(([, { times }]) => times).sort(([, a], [, b]) => b.took - a.took).slice(0, 6).map(([name, { times, took }]) => `, ${name} ${(took / 1000).toFixed(1)} s in ${times}`).join("")}.`;
	const timed = (name: string, done: unknown) => {
		if (!(done instanceof Promise)) return done;
		const from = Date.now();
		const step = steps.get(name) ?? { times: 0, took: 0 };
		steps.set(name, step);
		return done.finally(() => (step.times++, (step.took += Date.now() - from)));
	};
	const watched = new Proxy(app, {
		get: (it, name) => {
			const value = Reflect.get(it, name, it);
			if (typeof value !== "function") return value;
			return (...asked: unknown[]) => ((last = `${String(name)}(${asked.map((one) => (typeof one === "string" ? JSON.stringify(one) : typeof one === "function" ? "…" : String(one instanceof RegExp ? one : JSON.stringify(one)))).join(", ").slice(0, 300)})`), timed(String(name), value.apply(it, asked)));
		},
	});
	let clock: Timer | undefined;
	const say = async (no: (why: Error) => void) => no(new Error(`The time of this test is nearly up, and it is still at ${last}. ${spent()}\n${await Promise.race([app.told(2500), sleep(6000).then(() => "The page does not answer.")])}`));
	try {
		await Promise.race([work(watched), new Promise<never>((_, no) => (clock = setTimeout(say, Math.max(0, lastWord - (Date.now() - begun)), no)))]);
	} finally {
		clearTimeout(clock);
	}
}
/** A test's work in the running app: started for it, looked after, and gone at its end. */
export const inApp = (setUp: SetUp, work: (app: RunningApp) => Promise<void>) => async () => {
	const begun = Date.now();
	let app: RunningApp | undefined;
	try {
		app = await RunningApp.start(setUp);
		await within(app, begun, setUp.lastWord ?? LAST_WORD, work);
		if (app.thrown.length) throw new Error(`The page threw: ${(await app.allThrown()).join("\n")}`);
	} catch (why) {
		await app?.failed();
		throw why;
	}
	await app.close();
};
