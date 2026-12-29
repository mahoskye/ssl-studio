// A working day in SSL Studio: an app, a browser and a STARLIMS stand-in of its own for one developer and one of the
// projects here, and a record of what happened that does not depend on what the developer remembers of it.
//
//   bun tools/workday/day.ts app <folder>                          a copy of the app as it is now, for every day of a round
//   bun tools/workday/day.ts start <project> <folder> --app <copy> [--by name] [--knows newcomer|regular|old-hand] [--minutes 45]
//   <folder>/brief.md                                              what the developer is told, and <folder>/day what they use
//   bun tools/workday/day.ts report <folder> [...]                 what the record says
//   bun tools/workday/day.ts compare <folder> <folder> ...         days beside each other
//
// tools/workday/README.md says what is in the folder.
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { Browser, parseCombo } from "./browser";
import { linesOfWork, WORK, type Driver } from "./hand";
import { connectionFor, opencodeConfig, startRelay, type ModelTurn } from "./relay";
import { compare, report } from "./report";

const HERE = import.meta.dir;
const REPO = resolve(HERE, "../..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type ProjectInfo = {
	title: string;
	/** What the clock of the STARLIMS stand-in says all day. */
	clock: string;
	/** Folders with scripts beside the project's own, in the folder of the day. The project's start.ts makes them. */
	beside?: string[];
	/** The SQL files in the project's own tree that make its database, in this order. Without them it is made from dba-tables.sql and dba-seed.sql in `papers/`. */
	schema?: string[];
	/** What happens under way, in this order: when, what is said, and the papers that come with it (in `later/`). `run` is a script in `later/` and its arguments, which gets the folder of the day first: what somebody else does meanwhile. */
	events: { when: string; says: string; papers: string[]; run?: string[] }[];
};
export const projectInfo = (name: string): ProjectInfo => JSON.parse(readFileSync(join(HERE, "projects", name, "project.json"), "utf8"));
/** Where the scripts of a day are: the project's folder, and those beside it, as in PATH. */
export const codeOf = (folder: string, project: string) => [join(folder, project), ...(projectInfo(project).beside ?? []).map((name) => join(folder, name))].join(delimiter);
export const projects = () => readdirSync(join(HERE, "projects")).filter((n) => existsSync(join(HERE, "projects", n, "project.json"))).sort();

export type Entry = { t: number; kind: string; [more: string]: unknown };

const HELP = `You work in SSL Studio through these commands. Each one does what a hand would do, then says where the keyboard is.

  look [css]                 what is on the screen, as text; things that can be used have a number: [12] button "Save"
  shot                       a picture of the screen; it prints the file, which you can open and read
  click <number | "words" | x,y> [--right | --double | --ctrl | --shift | --alt]
  choose <number | "words"> "item"   takes an item from a list that drops down (a select, which says what it can be)
  hover <number | "words" | x,y>
  drag <from> <to>           each a number, "words" or x,y
  type "text"                into whatever has the keyboard, a key at a time. A line break in the text is Enter
  paste "text"               the text put on the clipboard, then Ctrl+V
  key ctrl+shift+p [more]    keys, one after another: key down down enter
  scroll <pixels> [where]    down is positive, over the mouse or over what you name
  wait "words" [seconds]     until the page says them (60 seconds unless you say how long)
  wait agent [seconds]       until the AI agent has finished its turn (110 seconds; ask again while it is at work)
  wait <seconds>
  size 720x800 | theme light | theme dark
  again                      closes the app and opens it again, as on the next morning
  next                       what happens next in the day: news, an answer, a changed ticket
  note <0-3> <kind> "goal" "what happened"
                             your ledger. Weight: 0 none, 1 noticed, 2 annoying the third time, 3 I would leave the app
                             kind: friction | defect | agent | good | missing

Pieces of work that go the same way each time. They make the same presses, wait for what has to come, and stop at a question of the app:

${Object.values(WORK).flatMap((w) => (w.says ? [`  ${w.says}`] : [])).join("\n")}
  work                       several of all these commands, a line each, from what comes in: day work <<'END' … END
                             It stops at the first that fails, that the app asks something about, or that brings an error`;

// ---------------------------------------------------------------- the copy of the app

function copyApp(to: string) {
	mkdirSync(to, { recursive: true });
	const built = Bun.spawnSync(["node", join(REPO, "node_modules/vite/bin/vite.js"), "build", "--outDir", join(to, "dist"), "--emptyOutDir"], { cwd: REPO, stdout: "pipe", stderr: "pipe" });
	if (built.exitCode !== 0) throw new Error(`The app did not build: ${built.stderr.toString().slice(-1500)}`);
	cpSync(join(REPO, "src"), join(to, "src"), { recursive: true });
	for (const file of ["package.json", "tsconfig.json"]) cpSync(join(REPO, file), join(to, file));
	for (const folder of ["node_modules", "vendor"]) if (!existsSync(join(to, folder))) symlinkSync(join(REPO, folder), join(to, folder));
	const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: REPO }).stdout.toString().trim();
	writeFileSync(join(to, "VERSION"), `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain", "src") ? " with uncommitted changes" : ""}\n`);
	console.log(`The app is in ${to}`);
}

// ---------------------------------------------------------------- starting a day

export const KNOWS = { newcomer: "Newcomer", regular: "Regular", "old-hand": "Old hand" } as const;
export type Knows = keyof typeof KNOWS;

/** How long somebody works in the app. The first days had no end, took one to three hours, and found the most in the first (ADR 0129). */
export const DAY_MINUTES = 45;
/** What can still be done when the time is up: write down what happened, and close. */
const AFTER_HOURS = new Set(["note", "stop", "help"]);
/**
 * Whether there is time left for what is asked. Raises when there is none, and gives what is said beside the answer in the
 * last ten minutes.
 */
export function clock(what: string | undefined, workedMs: number, minutes: number): string {
	const left = Math.ceil(minutes - workedMs / 60_000);
	if (left <= 0 && !AFTER_HOURS.has(what ?? "help")) throw new Error(`The ${minutes} minutes of this day are over. Write what is missing into the ledger (note) and give your report. What is not done is told as not done.`);
	return left > 0 && left <= 10 ? `${left} minute${left === 1 ? "" : "s"} left: commit what works, then leave the note of where things stand.` : "";
}

/** What the developer of a day is told: the skill's text, with this day's folder and what this one knows of the app. */
export function brief(folder: string, knows: Knows, minutes = DAY_MINUTES): string {
	const text = readFileSync(join(REPO, ".agents/skills/ssl-studio-workday/references/developer.md"), "utf8");
	const [told, levels] = text.slice(text.indexOf("\n---\n") + 5).split("\n## What you know\n") as [string, string];
	const level = levels.split(/\n(?=\*\*)/).find((part) => part.trimStart().startsWith(`**${KNOWS[knows]}.**`))!;
	const secret = /<(Do not look[^>]*)>/;
	return `${(knows === "old-hand" ? told.replace(secret, "Of SSL Studio's own files read the four documents named below and nothing else.") : told.replace(secret, "$1")).replaceAll("<folder>", folder).replaceAll("<250>", "250").replaceAll("<45>", String(minutes)).trim()}\n\n## What you know\n\n${level.trim().replaceAll("<repository>", REPO)}\n`;
}

type Start = { knows: Knows; project: string; folder: string; app: string; by: string; model: string; reasoning?: string; minutes: number; size: { width: number; height: number } };

async function start(s: Start) {
	const info = projectInfo(s.project);
	const kit = join(HERE, "projects", s.project);
	if (existsSync(s.folder) && readdirSync(s.folder).length) throw new Error(`${s.folder} is not empty. A day starts from nothing.`);
	const desk = join(s.folder, s.project);
	for (const at of [desk, "log/shots", "home/.config/opencode", "home/.config/ssl-studio", "bin"].map((p) => (p === desk ? p : join(s.folder, p)))) mkdirSync(at, { recursive: true });
	cpSync(join(kit, "papers"), join(desk, "_inbox"), { recursive: true });
	const setup = info.schema?.map((file) => join(desk, file)) ?? [join(s.folder, "log", "setup.sql")];
	if (!info.schema) writeFileSync(setup[0]!, readFileSync(join(kit, "papers", "dba-tables.sql"), "utf8") + "\n" + readFileSync(join(kit, "papers", "dba-seed.sql"), "utf8"));
	writeFileSync(join(s.folder, "home", ".gitconfig"), "[user]\n\tname = Developer\n\temail = developer@example.test\n[init]\n\tdefaultBranch = main\n");
	// The user's own choice of model, as the app keeps it: chosen, and named as one that costs nothing.
	writeFileSync(join(s.folder, "home/.config/ssl-studio/settings.json"), JSON.stringify({ agentModel: s.model, agentOwnModels: [s.model], ...(s.reasoning ? { agentReasoningVariant: s.reasoning } : {}) }, null, 1));
	const script = (path: string, text: string) => {
		writeFileSync(path, `#!/bin/sh\n${text}\n`);
		chmodSync(path, 0o755);
	};
	const q = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
	script(join(s.folder, "bin/lims"), `export LIMS_CODE=${q(codeOf(s.folder, s.project))} LIMS_SETUP=${q(setup.join(delimiter))} LIMS_DB=${q(join(s.folder, "log/lims.db"))} LIMS_CLOCK=${q(info.clock)}\nexec ${q(process.execPath)} ${q(join(HERE, "lims.ts"))} "$@"`);
	script(join(s.folder, "day"), `exec ${q(process.execPath)} ${q(join(HERE, "day.ts"))} do ${q(s.folder)} "$@"`);
	writeFileSync(join(s.folder, "log/day.json"), JSON.stringify({ ...s, desk, version: existsSync(join(s.app, "VERSION")) ? readFileSync(join(s.app, "VERSION"), "utf8").trim() : "", begun: new Date().toISOString() }, null, 1));
	writeFileSync(join(s.folder, "brief.md"), brief(s.folder, s.knows, s.minutes));
	const out = Bun.file(join(s.folder, "log/host.log"));
	const host = Bun.spawn([process.execPath, join(HERE, "day.ts"), "host", s.folder], { stdin: "ignore", stdout: out, stderr: out, detached: true } as any);
	host.unref();
	for (let i = 0; i < 300; i++) {
		await sleep(100);
		if (existsSync(join(s.folder, "log/port"))) return console.log(`${s.project} for ${s.by} is open. Its commands: ${join(s.folder, "day")} help`);
		if (host.exitCode !== null) break;
	}
	throw new Error(`The day did not start: ${readFileSync(join(s.folder, "log/host.log"), "utf8").slice(-1500)}`);
}

// ---------------------------------------------------------------- the host of a day

/** Its own group of processes, so that the app's language server, terminals and opencode end with it. */
function startApp(folder: string, day: any, port: number) {
	const home = join(folder, "home");
	const bins = [join(folder, "bin"), dirname(Bun.which("opencode") ?? "/usr/bin/opencode"), "/usr/local/bin", "/usr/bin", "/bin"];
	const out = Bun.file(join(folder, "log/app.log"));
	return Bun.spawn([process.execPath, join(day.app, "src/bun/web.ts"), day.desk], {
		cwd: day.app,
		// Nothing of the user's surroundings goes along: no key, no home folder, no settings.
		env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"), XDG_CACHE_HOME: join(home, ".cache"), PATH: bins.join(":"), PORT: String(port), STARLIMS_LSP: join(day.app, "vendor/starlims-lsp"), LANG: "C.UTF-8", TERM: "xterm-256color", SHELL: "/bin/bash", USER: "developer" },
		stdin: "ignore",
		stdout: out,
		stderr: out,
	});
}

async function freePort(): Promise<number> {
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
	const port = server.port!;
	await server.stop(true);
	return port;
}

async function host(folder: string) {
	const day = JSON.parse(readFileSync(join(folder, "log/day.json"), "utf8"));
	const info = projectInfo(day.project);
	// A host that is started again in the middle of a day goes on where the day was.
	const began = Date.parse(day.begun);
	const before = existsSync(join(folder, "log/record.jsonl")) ? readFileSync(join(folder, "log/record.jsonl"), "utf8").split("\n").filter((line) => line.includes('"kind":"event"')).map((line) => JSON.parse(line).n as number) : [];
	const log = (kind: string, more: Record<string, unknown> = {}) => appendFileSync(join(folder, "log/record.jsonl"), `${JSON.stringify({ t: Date.now() - began, kind, ...more })}\n`);

	const relay = startRelay(connectionFor(day.model), join(folder, "log/model"), (turn: ModelTurn) => log("model", { ...turn, at: turn.at - began }));
	writeFileSync(join(folder, "home/.config/opencode/opencode.json"), JSON.stringify(opencodeConfig(connectionFor(day.model), relay.port!), null, 1));

	// Every call of the page to its backend, and what came of it.
	const calls = new Map<string, { method: string; at: number; what?: string }>();
	let socket = 0;
	let agentBusy = 0;
	const onPage = (method: string, p: any) => {
		if (method === "Network.webSocketCreated") {
			socket++;
			calls.clear();
			agentBusy = 0;
		} else if (method === "Network.webSocketFrameSent" || method === "Network.webSocketFrameReceived") {
			let m: any;
			try {
				m = JSON.parse(p.response.payloadData);
			} catch {
				return;
			}
			if (method === "Network.webSocketFrameSent" && m.method) {
				const first = m.args?.[0];
				const what = m.method === "agent" ? String(first) : undefined;
				calls.set(`${socket}:${m.id}`, { method: m.method, at: Date.now(), what });
				if (what === "ask") {
					agentBusy++;
					const asked = m.args?.[1]?.[0] ?? {};
					log("ask", { title: asked.title, chars: String(asked.text ?? "").length, tools: Boolean(asked.editorTools), text: String(asked.text ?? "").slice(-3000) });
				}
				if (m.method === "lspSend") {
					try {
						const inner = JSON.parse(first);
						if (inner.id && inner.method) calls.set(`${socket}:lsp:${inner.id}`, { method: `lsp ${inner.method}`, at: Date.now() });
					} catch {
						// Not a message to time.
					}
				}
			} else if (m.id !== undefined && m.event === undefined) finish(`${socket}:${m.id}`, m.error);
			else if (m.event === "lsp") {
				try {
					const inner = JSON.parse(m.payload);
					if (inner.id !== undefined && !inner.method) finish(`${socket}:lsp:${inner.id}`, inner.error?.message);
				} catch {
					// Not an answer.
				}
			}
		} else if (method === "Runtime.exceptionThrown") log("exception", { text: String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text).slice(0, 1500) });
		else if (method === "Runtime.consoleAPICalled" && p.type === "error") log("console", { text: p.args.map((a: any) => a.value ?? a.description ?? "").join(" ").slice(0, 1500) });
		else if (method === "Page.javascriptDialogOpening") log("dialog", { text: p.message });
	};
	const finish = (id: string, error?: string) => {
		const call = calls.get(id);
		if (!call) return;
		calls.delete(id);
		if (call.what === "ask") agentBusy = Math.max(0, agentBusy - 1);
		// The line to the language server: what it is asked is timed for itself.
		if (call.method === "lspSend" && !error) return;
		log("call", { method: call.method, ...(call.what ? { what: call.what } : {}), ms: Date.now() - call.at, ...(error ? { error: String(error).slice(0, 600) } : {}) });
	};

	const port = await freePort();
	const url = `http://127.0.0.1:${port}/`;
	let app = startApp(folder, day, port);
	const untilUp = async () => {
		for (let i = 0; i < 200; i++) {
			if (await fetch(url).then((r) => r.ok).catch(() => false)) return;
			await sleep(100);
		}
		throw new Error("The app did not come up.");
	};
	await untilUp();
	const browser = await Browser.open(url, join(folder, "home/browser"), day.size, onPage);
	/** Until there is something to use on the page. Says how long somebody would have waited for it. */
	const untilDrawn = async () => {
		const from = Date.now();
		while (Date.now() - from < 30_000) {
			if (await browser.evaluate<boolean>("document.querySelectorAll('button').length > 5").catch(() => false)) break;
			await sleep(50);
		}
		const ms = Date.now() - from;
		await browser.settle();
		return ms;
	};
	log("begin", { project: day.project, by: day.by, version: day.version, drawnMs: await untilDrawn() });

	let events = Math.max(0, ...before);
	let shots = readdirSync(join(folder, "log/shots")).filter((name) => /^\d+\.png$/.test(name)).length;
	let seen = new Set<string>();
	const point = async (what: string): Promise<{ x: number; y: number; says: string }> => {
		const at = /^(\d+),(\d+)$/.exec(what);
		if (at) return { x: Number(at[1]), y: Number(at[2]), says: what };
		const found = await browser.page<any>("find", what);
		if (found.error) throw new Error(found.error);
		return found;
	};
	/** What a hand did, and how the screen stands after it. */
	const after = async (what: string, more: Record<string, unknown> = {}): Promise<string> => {
		const still = await browser.settle();
		const f = await browser.page<any>("front");
		const fresh = f.notices.filter((n: string) => !seen.has(n));
		seen = new Set(f.notices);
		log("act", { what, ...more, still, keyboard: f.keyboard, dialogs: f.dialogs.length, editors: f.editors, ...(f.stood.length ? { stood: f.stood } : {}) });
		for (const text of fresh) log("notice", { text });
		return [`Keyboard: ${f.keyboard}.`, ...f.dialogs.map((d: string) => `Open in front: ${d}`), ...fresh.map((n: string) => `Notice: ${n}`), ...(agentBusy ? ["The agent is at work."] : [])].join("\n");
	};

	/** The folders of the day that can be open in the app: the project's own first, then those beside it. */
	const folders = () => Object.fromEntries([day.project, ...readdirSync(folder).filter((name) => name !== day.project && (info.beside?.includes(name) || existsSync(join(folder, name, ".git"))))].map((name) => [name, join(folder, name)]));
	const hand: Driver = {
		get folders() {
			return folders();
		},
		keys: (...combos) => act(["key", ...combos.map((combo) => combo.replace(/\bmod\b/g, "ctrl"))]),
		type: (text) => act(["type", text]),
		paste: async (text) => {
			await browser.paste(text);
			return after("paste", { chars: text.length, into: (await browser.page<any>("front")).keyboard });
		},
		click: (what, how = {}) => act(["click", what, ...(how.button === "right" ? ["--right"] : []), ...(how.beside ? ["--ctrl"] : [])]),
		wheel: (by, over) => act(["scroll", String(by), over]),
		look: (within) => browser.page<string>("look", within),
		front: async () => {
			// What was said before stays said: only `after` asks what is new.
			const front = await browser.page<any>("front");
			for (const ms of front.stood) log("act", { what: "work", still: 0, keyboard: front.keyboard, dialogs: front.dialogs.length, editors: front.editors, stood: [ms] });
			return front;
		},
		measure: (expression) => browser.evaluate(expression),
	};

	const act = async (args: string[]): Promise<string> => {
		const [what, ...rest] = args;
		const piece = what ? WORK[what] : undefined;
		if (piece) {
			const from = Date.now();
			const said = await piece.do(hand, rest);
			log("work", { what, ms: Date.now() - from });
			return said;
		}
		const flag = (name: string) => {
			const at = rest.indexOf(`--${name}`);
			if (at >= 0) rest.splice(at, 1);
			return at >= 0;
		};
		switch (what) {
			case undefined:
			case "help":
				return HELP;
			case "work": {
				const said: string[] = [];
				const lines = linesOfWork(rest.join("\n"));
				for (const [at, words] of lines.entries()) {
					let answer: string;
					try {
						answer = await act(words);
					} catch (e) {
						log("miss", { asked: words.join(" ").slice(0, 200), text: String((e as Error).message).slice(0, 400) });
						throw new Error([...said, `STOPPED at: ${words.join(" ").slice(0, 200)}`, (e as Error).message].join("\n"));
					}
					// Where the keyboard is matters only at the end. A question or an error does at once.
					said.push(answer.split("\n").filter((l) => !l.startsWith("Keyboard: ")).join("\n"));
					const next = await browser.page<any>("front");
					const foreseen = answer.startsWith("ASKED") && lines[at + 1]?.[0] === "answer";
					if (!foreseen && /^ASKED|^NOT PUSHED|^Notice: ERROR/m.test(answer)) return [...said.filter(Boolean), `STOPPED after: ${words.join(" ").slice(0, 200)}`, `Keyboard: ${next.keyboard}.`].join("\n");
				}
				return [...said.filter(Boolean), `Keyboard: ${(await browser.page<any>("front")).keyboard}.`].join("\n");
			}
			case "look": {
				const text = await browser.page<string>("look", rest[0]);
				log("look", { chars: text.length });
				return text.length > 24_000 ? `${text.slice(0, 24_000)}\n… (there is more: look at a part with a CSS selector, or take a shot)` : text;
			}
			case "shot": {
				const file = join(folder, "log/shots", `${String(++shots).padStart(3, "0")}.png`);
				writeFileSync(file, await browser.shot());
				log("shot", { file });
				return file;
			}
			case "click": {
				const how = { button: flag("right") ? ("right" as const) : ("left" as const), count: flag("double") ? 2 : 1, modifiers: (flag("ctrl") ? 2 : 0) | (flag("shift") ? 8 : 0) | (flag("alt") ? 1 : 0) };
				const at = await point(rest.join(" "));
				await browser.click(at, how);
				return after("click", { on: at.says });
			}
			case "choose": {
				const chosen = await browser.page<any>("choose", rest[0]!, rest.slice(1).join(" "));
				if (chosen.error) throw new Error(chosen.error);
				return after("choose", { on: chosen.says });
			}
			case "hover": {
				const at = await point(rest.join(" "));
				await browser.move(at);
				await sleep(700);
				return after("hover", { on: at.says });
			}
			case "drag": {
				const [from, to] = [await point(rest[0]!), await point(rest[1]!)];
				await browser.drag(from, to);
				return after("drag", { on: `${from.says} to ${to.says}` });
			}
			case "type": {
				const text = rest.join(" ").replaceAll("\\n", "\n");
				const into = (await browser.page<any>("front")).keyboard;
				await browser.type(text);
				return after("type", { chars: text.length, into });
			}
			case "paste": {
				const text = rest.join(" ").replaceAll("\\n", "\n");
				const into = (await browser.page<any>("front")).keyboard;
				await browser.paste(text);
				return after("paste", { chars: text.length, into });
			}
			case "key": {
				for (const combo of rest) parseCombo(combo);
				for (const combo of rest) {
					await browser.combo(combo);
					if (rest.length > 1) await sleep(60);
				}
				return after("key", { keys: rest.join(" ") });
			}
			case "scroll": {
				await browser.wheel(Number(rest[0]), rest[1] ? await point(rest.slice(1).join(" ")) : undefined);
				return after("scroll");
			}
			case "wait": {
				const last = Number(rest[rest.length - 1]);
				if (rest.length === 1 && Number.isFinite(last)) {
					await sleep(Math.min(last, 120) * 1000);
					return after("wait");
				}
				const most = rest.length > 1 && Number.isFinite(last) ? last : rest[0] === "agent" ? 110 : 60;
				const words = (rest.length > 1 && Number.isFinite(last) ? rest.slice(0, -1) : rest).join(" ");
				// A turn begins with the app gathering what goes with the question, before anything is sent. That is not part of the wait.
				if (words === "agent") for (let i = 0; i < 100 && !agentBusy; i++) await sleep(100);
				const began = Date.now();
				const until = began + most * 1000;
				while (Date.now() < until) {
					if (words === "agent" ? !agentBusy : (await browser.page<string>("text")).toLowerCase().includes(words.toLowerCase())) return after("wait", { for: words, ms: Date.now() - began });
					await sleep(250);
				}
				await after("wait", { for: words, ms: Date.now() - began, gaveUp: true });
				return words === "agent" ? `The agent is still at work after ${most} seconds more.` : `Not within ${most} seconds: ${words}.`;
			}
			case "size": {
				const [width, height] = rest[0]!.split("x").map(Number);
				await browser.size(width!, height!);
				return after("size", { size: rest[0] });
			}
			case "theme":
				await browser.theme(rest[0] === "light" ? "light" : "dark");
				return after("theme", { theme: rest[0] });
			case "again": {
				await browser.send("Page.navigate", { url: "about:blank" });
				await sleep(500);
				app.kill();
				await app.exited;
				app = startApp(folder, day, port);
				await untilUp();
				await browser.send("Page.navigate", { url });
				return after("again", { drawnMs: await untilDrawn() });
			}
			case "next": {
				const event = info.events[events];
				if (!event) return "Nothing more happens today.";
				if (event.run) {
					const ran = Bun.spawnSync([process.execPath, join(HERE, "projects", day.project, "later", event.run[0]!), folder, ...event.run.slice(1)], { stdout: "pipe", stderr: "pipe" });
					if (ran.exitCode !== 0) throw new Error(`What happens next has failed: ${ran.stderr.toString().trim()}`);
				}
				events++;
				for (const paper of event.papers) cpSync(join(HERE, "projects", day.project, "later", paper), join(day.desk, "_inbox", paper));
				log("event", { n: events, says: event.says });
				return `${event.says}${event.papers.length ? `\nIn _inbox: ${event.papers.join(", ")}` : ""}${info.events[events] ? `\n(Ask for the next one ${info.events[events]!.when}.)` : ""}`;
			}
			case "note": {
				const [weight, kind, goal, ...happened] = rest;
				if (!/^[0-3]$/.test(weight ?? "") || !["friction", "defect", "agent", "good", "missing"].includes(kind ?? "") || !goal || !happened.length) return 'note <0-3> <friction|defect|agent|good|missing> "goal" "what happened"';
				log("note", { weight: Number(weight), sort: kind, goal, text: happened.join(" ") });
				return "Written down.";
			}
			case "js": {
				const v = await browser.evaluate<any>(rest.join(" "));
				return typeof v === "string" ? v : JSON.stringify(v);
			}
			case "stop":
				setTimeout(stop, 50);
				return "The day is over.";
			default:
				throw new Error(`There is no command "${what}".\n\n${HELP}`);
		}
	};

	const stop = async () => {
		log("end");
		browser.close();
		app.kill();
		relay.stop(true);
		await Promise.race([app.exited, sleep(4000)]);
		process.exit(0);
	};
	process.on("SIGTERM", stop);

	// One thing at a time: a hand does not click while it types.
	let turn: Promise<unknown> = Promise.resolve();
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 0,
		async fetch(req) {
			const args = (await req.json()) as string[];
			// Only the end of the day does not wait its turn: a wait for the agent can take minutes.
			const mine = (args[0] === "stop" ? Promise.resolve() : turn).then(async () => {
				const hurry = clock(args[0], Date.now() - began, day.minutes);
				return [await act(args), hurry].filter(Boolean).join("\n");
			}).then(
				(text) => new Response(text),
				(e) => {
					log("miss", { asked: args.join(" ").slice(0, 200), text: String(e.message).slice(0, 400) });
					return new Response(String(e.message), { status: 400 });
				},
			);
			turn = mine;
			return mine;
		},
	});
	writeFileSync(join(folder, "log/port"), String(server.port));
}

// ---------------------------------------------------------------- the command line

if (import.meta.main) {
	const [what, ...rest] = process.argv.slice(2);
	const option = (name: string, otherwise = "") => {
		const at = rest.indexOf(`--${name}`);
		return at >= 0 ? rest.splice(at, 2)[1]! : otherwise;
	};
	try {
		if (what === "app") copyApp(resolve(rest[0]!));
		else if (what === "start") {
			// The model is the one the user chose in the app, unless another is named.
			const own = join(process.env.HOME ?? "", ".config/ssl-studio/settings.json");
			const model = option("model") || (existsSync(own) ? JSON.parse(readFileSync(own, "utf8")).agentModel : "");
			if (!model) throw new Error("Name the agent's model: --model provider/model, as in opencode's configuration.");
			const [width, height] = option("size", "1440x900").split("x").map(Number);
			const app = resolve(option("app"));
			const by = option("by", "somebody");
			const reasoning = option("reasoning");
			const minutes = Number(option("minutes", String(DAY_MINUTES)));
			if (!(minutes > 0)) throw new Error("--minutes is how long the day lasts, such as 45.");
			const knows = option("knows", "newcomer") as Knows;
			if (!(knows in KNOWS)) throw new Error(`--knows is one of ${Object.keys(KNOWS).join(", ")}.`);
			if (!existsSync(join(app, "dist/index.html"))) throw new Error(`There is no app in ${app}. Make one: day.ts app <folder>`);
			if (!projects().includes(rest[0]!)) throw new Error(`There is no project "${rest[0]}". There are: ${projects().join(", ")}.`);
			await start({ knows, project: rest[0]!, folder: resolve(rest[1]!), app, by, model, minutes, ...(reasoning ? { reasoning } : {}), size: { width: width!, height: height! } });
		} else if (what === "host") await host(rest[0]!);
		else if (what === "do") {
			const file = join(rest[0]!, "log/port");
			if (!existsSync(file)) throw new Error("This day has not begun.");
			const asked = rest[1] === "work" && rest.length === 2 ? ["work", await Bun.stdin.text()] : rest.slice(1);
			const answer = await fetch(`http://127.0.0.1:${readFileSync(file, "utf8")}`, { method: "POST", body: JSON.stringify(asked), signal: AbortSignal.timeout(1_000_000) }).catch(() => null);
			if (!answer) throw new Error("This day is over.");
			console.log(await answer.text());
			process.exit(answer.ok ? 0 : 1);
		} else if (what === "report") for (const folder of rest) console.log(report(resolve(folder)));
		else if (what === "compare") console.log(compare(rest.map((folder) => resolve(folder))));
		else console.log(readFileSync(import.meta.path, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"));
	} catch (e) {
		console.error((e as Error).message);
		process.exit(1);
	}
}
