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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Browser, parseCombo } from "../tools/workday/browser";

// A start takes two seconds here, and ten on a busy Windows machine.
setDefaultTimeout(120_000);

const ROOT = resolve(import.meta.dir, "..");
const PATIENCE = 20_000;
const MAC = process.platform === "darwin";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
	return [...all, join(ROOT, "vite.config.ts"), join(ROOT, "package.json")].sort();
}

/**
 * The page, built from the source as it is now. Kept under what the source says, so that the test files of one run build it
 * once, and a break in a copy of the project (scripts/breaks.ts) has a page of its own.
 */
async function built(): Promise<string> {
	// Without it the page is built all the same, and stays empty.
	if (!existsSync(join(ROOT, "src/view/public/onig.wasm"))) throw new Error("src/view/public/onig.wasm is missing. Run: bun scripts/assets.ts");
	const hash = createHash("sha256");
	for (const path of sources()) hash.update(path.slice(ROOT.length)).update("\0").update(readFileSync(path)).update("\0");
	const name = `ssl-studio-page-${hash.digest("hex").slice(0, 16)}`;
	const pages = process.env.SSL_STUDIO_PAGES || tmpdir();
	const page = join(pages, name);
	const claim = `${page}.claimed`;
	for (const from = Date.now(); !existsSync(page); ) {
		let mine = false;
		try {
			mkdirSync(claim);
			mine = true;
		} catch {
			// Another test file builds it. One that was stopped half way leaves its claim behind.
			if (Date.now() - from > 180_000) rmSync(claim, { recursive: true, force: true });
			await sleep(200);
		}
		if (!mine) continue;
		try {
			if (existsSync(page)) break;
			for (const old of readdirSync(pages)) {
				const path = join(pages, old);
				if (/^ssl-studio-page-[0-9a-f]{16}(\.|$)/.test(old) && old !== `${name}.claimed` && Date.now() - statSync(path).mtimeMs > 24 * 3_600_000) rmSync(path, { recursive: true, force: true });
			}
			const half = mkdtempSync(`${page}.half-`);
			const run = Bun.spawn([Bun.which("node") ?? process.execPath, join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--outDir", half, "--emptyOutDir"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
			const said = await new Response(run.stderr).text();
			if (await run.exited) throw new Error(`The page did not build: ${said.slice(-1500)}`);
			renameSync(half, page);
		} finally {
			rmSync(claim, { recursive: true, force: true });
		}
	}
	return page;
}

async function freePort(): Promise<number> {
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
	const port = server.port!;
	await server.stop(true);
	return port;
}

export type SetUp = {
	/** The project: its files by path, or a folder of this repository to copy. */
	files?: Record<string, string | Uint8Array>;
	from?: string;
	/** Other folders of the workspace, by name. */
	beside?: Record<string, Record<string, string>>;
	/** With git: the files above are its first commit. */
	git?: boolean;
	settings?: Record<string, unknown>;
	size?: { width: number; height: number };
	/** Done in the folder before the app starts. `git` runs git there and gives what it says. */
	before?: (folder: string, git: (...args: string[]) => string) => void | Promise<void>;
	/** More for the app's surroundings, such as a program that stands in for the agent's. */
	env?: Record<string, string>;
};

type How = { button?: "left" | "right"; count?: number; modifiers?: number; pause?: number };
export const RIGHT: How = { button: "right" };
export const DOUBLE: How = { count: 2 };
export const SHIFT: How = { modifiers: 8 };
export const CTRL: How = { modifiers: MAC ? 4 : 2 };

export class RunningApp {
	/** What the page threw. A test ends with none. */
	readonly thrown: string[] = [];
	private browser!: Browser;
	private host?: Bun.Subprocess;
	private port = 0;
	private constructor(readonly base: string, readonly folder: string, private readonly folders: string[], private readonly page: string, private readonly setUp: SetUp) {}

	static async start(setUp: SetUp): Promise<RunningApp> {
		const page = await built();
		const base = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-running-")));
		const folder = join(base, "work", "wells");
		const put = (root: string, files: Record<string, string | Uint8Array>) => {
			for (const [path, text] of Object.entries(files)) {
				mkdirSync(dirname(join(root, path)), { recursive: true });
				writeFileSync(join(root, path), text);
			}
		};
		mkdirSync(folder, { recursive: true });
		if (setUp.from) cpSync(join(ROOT, setUp.from), folder, { recursive: true });
		put(folder, setUp.files ?? {});
		const others = Object.entries(setUp.beside ?? {}).map(([name, files]) => (put(join(base, "work", name), files), join(base, "work", name)));
		const app = new RunningApp(base, folder, [folder, ...others], page, setUp);
		mkdirSync(join(base, "home", ".config", "ssl-studio"), { recursive: true });
		writeFileSync(join(base, "home", ".gitconfig"), "[user]\n\tname = Sam Reed\n\temail = sam@example.test\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n");
		if (setUp.settings) writeFileSync(join(base, "home", ".config", "ssl-studio", "settings.json"), JSON.stringify(setUp.settings));
		if (setUp.git) {
			app.git("init", "-q");
			app.git("add", "-A");
			app.git("commit", "-q", "-m", "First");
		}
		await setUp.before?.(folder, (...args) => app.git(...args));
		await app.serve();
		app.browser = await Browser.open(app.url, join(base, "browser"), setUp.size ?? { width: 1440, height: 900 }, (method, params) => {
			if (method === "Runtime.exceptionThrown") app.thrown.push(String(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text));
		});
		await app.drawn();
		return app;
	}

	private get url() {
		return `http://127.0.0.1:${this.port}/`;
	}
	/** Nothing of the surroundings that could reach an account or a setting of the person whose machine this is. */
	private get surroundings(): Record<string, string> {
		const home = join(this.base, "home");
		const kept = Object.entries(process.env).filter(([name, value]) => value !== undefined && !/key|token|secret|password|opencode|anthropic|openai|^(ssl_studio|git)_/i.test(name)) as [string, string][];
		return {
			...Object.fromEntries(kept),
			HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
			XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
			GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LANG: "C.UTF-8",
			...this.setUp.env,
		};
	}
	private async serve() {
		// The same address each time: a browser keeps what a window remembers by it, the tabs and the layout.
		this.port ||= await freePort();
		// The host serves `dist` beside its own source.
		this.host = Bun.spawn([process.execPath, join(ROOT, "test", "runningHost.ts"), this.page, ...this.folders], {
			cwd: this.base,
			env: { ...this.surroundings, PORT: String(this.port) },
			stdin: "ignore",
			stdout: Bun.file(join(this.base, "host.log")),
			stderr: Bun.file(join(this.base, "host.err")),
		});
		for (const from = Date.now(); !(await fetch(this.url).then((answer) => answer.ok).catch(() => false)); await sleep(50))
			if (Date.now() - from > 60_000 || this.host.exitCode !== null) throw new Error(`The app did not come up. ${readFileSync(join(this.base, "host.err"), "utf8").slice(-1500)}`);
	}
	private async drawn() {
		await this.until("the window is drawn", async () => await this.browser.evaluate<boolean>("document.querySelectorAll('button').length > 5").catch(() => false), 60_000);
		await this.browser.settle();
	}

	/** Runs git in the project, or in the folder of that name beside it, and gives what it says. */
	git(...args: string[]): string {
		const run = Bun.spawnSync(["git", ...args], { cwd: this.folder, env: this.surroundings });
		if (run.exitCode) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
		return run.stdout.toString().trimEnd();
	}

	// ------------------------------------------------------------ what a hand does

	/** Keys, one after another: `keys("mod+p")`, `keys("down", "enter")`. `mod` is Cmd on a Mac and Ctrl elsewhere. */
	async keys(...combos: string[]) {
		for (const combo of combos) {
			const said = combo.replace(/\bmod\b/g, MAC ? "meta" : "ctrl");
			parseCombo(said);
			await this.browser.combo(said);
			await this.browser.settle(1500);
		}
	}
	/** Typed a key at a time. What comes while somebody types, as completion does, comes at a person's pace: 40 ms and more. */
	async type(text: string, pace = 3) {
		await this.browser.type(text, pace);
		await this.browser.settle(1500);
	}
	async paste(text: string) {
		await this.browser.evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
		await this.keys("mod+v");
	}
	clipboard(): Promise<string> {
		return this.browser.evaluate<string>("navigator.clipboard.readText()");
	}
	/** Where to press: the words on a thing (whole, else in part), a selector that starts with a sign of one, or a place. */
	private async at(what: string | { x: number; y: number }): Promise<{ x: number; y: number }> {
		if (typeof what !== "string") return what;
		let why = "";
		let found: { x: number; y: number } | undefined;
		await this.until(
			() => why,
			async () => {
				const at = /^[.#[]/.test(what)
					? await this.browser.evaluate<any>(`(() => { const el = document.querySelector(${JSON.stringify(what)}); if (!el) return { error: ${JSON.stringify(`Nothing fits ${what}.`)} }; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`)
					: await this.browser.page<any>("find", what);
				if (at.error) return (why = at.error), false;
				found = { x: at.x, y: at.y };
				return true;
			},
		);
		return found!;
	}
	async click(what: string | { x: number; y: number }, how: How = {}) {
		await this.browser.click(await this.at(what), how);
		await this.browser.settle(1500);
	}
	async hover(what: string | { x: number; y: number }) {
		await this.browser.move(await this.at(what));
		await this.browser.settle(1500);
	}
	async drag(from: string | { x: number; y: number }, to: string | { x: number; y: number }) {
		await this.browser.drag(await this.at(from), await this.at(to));
		await this.browser.settle(1500);
	}
	async wheel(by: number, over: string | { x: number; y: number }) {
		await this.browser.wheel(by, await this.at(over));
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
	/** Closes the app and opens it again, as on the next morning. */
	async again() {
		await this.browser.send("Page.navigate", { url: "about:blank" });
		await sleep(300);
		this.host!.kill();
		await this.host!.exited;
		await this.serve();
		await this.browser.send("Page.navigate", { url: this.url });
		await this.drawn();
	}
	/** A command by its words in the palette. */
	async command(words: string) {
		await this.keys("mod+shift+p");
		await this.until("the palette is open", async () => (await this.keyboard()).startsWith("combobox"));
		await this.type(words);
		await this.until(`the palette has "${words}"`, async () => (await this.look("[role=dialog]")).toLowerCase().includes(words.toLowerCase()));
		await this.keys("enter");
	}
	/** A file by its name, as with Ctrl+P. */
	async open(name: string) {
		await this.keys("mod+p");
		await this.until("quick open is there", async () => (await this.keyboard()).startsWith("combobox"));
		await this.type(name);
		await this.until(`quick open has ${name}`, async () => (await this.look("[role=dialog]")).split("\n").some((line) => /\boption\b/.test(line) && line.includes(basename(name))));
		await this.keys("enter");
		await this.until(`${name} is open`, async () => (await this.look()).split("\n").some((line) => /\btab\b/.test(line) && /selected/.test(line) && line.includes(basename(name))));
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
	/** For what no person reads off the screen: a colour, a width, where something is scrolled to. */
	measure<T>(expression: string): Promise<T> {
		return this.browser.evaluate<T>(expression);
	}
	async until(what: string | (() => string), holds: () => boolean | Promise<boolean>, most = PATIENCE) {
		for (const from = Date.now(); !(await holds()); await sleep(40))
			if (Date.now() - from > most) throw new Error(`Not within ${most / 1000} s: ${typeof what === "string" ? what : what()}\n${await this.told()}`);
	}
	/** Until the words are on the screen, or in a part of it. */
	async sees(words: string | RegExp, within?: string) {
		await this.until(`on the screen: ${words}`, async () => {
			const text = await this.look(within);
			return typeof words === "string" ? text.includes(words) : words.test(text);
		});
	}
	async seesNo(words: string | RegExp, within?: string) {
		await this.until(`gone from the screen: ${words}`, async () => {
			const text = await this.look(within);
			return !(typeof words === "string" ? text.includes(words) : words.test(text));
		});
	}
	private async told(): Promise<string> {
		const file = join(tmpdir(), `ssl-studio-running-${basename(this.base).slice(-6)}.png`);
		writeFileSync(file, await this.browser.shot());
		const front = await this.front();
		return `Keyboard: ${front.keyboard}. In front: ${front.dialogs.join(" | ") || "nothing"}. Notices: ${front.notices.join(" | ") || "none"}. Thrown: ${this.thrown.join(" | ") || "nothing"}\nPicture: ${file}\n${(await this.look()).slice(0, 9000)}`;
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
		await this.until(() => `${path} is saved as expected. It says:\n${this.there(path) ? this.disk(path) : "(it is not there)"}\n`, holds);
	}

	async close() {
		this.browser?.close();
		this.host?.kill();
		await this.host?.exited;
		for (let tries = 0; ; tries++) {
			try {
				return rmSync(this.base, { recursive: true, force: true });
			} catch {
				// Windows lets go of the files of a program that has ended a moment later.
				if (tries > 40) return;
				await sleep(100);
			}
		}
	}
}

/** A test's work in the running app: started for it, looked after, and gone at its end. */
export const inApp = (setUp: SetUp, work: (app: RunningApp) => Promise<void>) => async () => {
	const app = await RunningApp.start(setUp);
	try {
		await work(app);
		if (app.thrown.length) throw new Error(`The page threw: ${app.thrown.join("\n")}`);
	} finally {
		await app.close();
	}
};
