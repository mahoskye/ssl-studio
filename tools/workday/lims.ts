// The stand-in for STARLIMS in a working day: it runs a project's scripts in the SSL runner, a separate and private
// project (scripts/demo-sandbox.ts says more), on a database made from the DBA's tables. The developer uses it from
// the terminal as `lims`, and the judge uses it to try what was built. It is a compatibility runtime and not STARLIMS.
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";

export type Answer = { ok: boolean; result?: any; error?: string; warnings: string[] };

const RUNNER = resolve(process.env.SSL_RUNNER_DIR ?? join(import.meta.dir, "../../../ssl-cs"));
const CALL = ":PARAMETERS sWhat, aWith; :RETURN ExecFunction(sWhat, aWith);";
/** Folders that hold papers and settings, never scripts to run. */
const NOT_CODE = new Set(["_inbox", "node_modules", "docs", "design", "schema"]);

export function runnerPython(): string {
	const python = join(RUNNER, ".venv", "bin", "python");
	if (!existsSync(python)) throw new Error(`No SSL runner at ${RUNNER} (set SSL_RUNNER_DIR).`);
	return python;
}

/** The runner as `python -m ssl_runner`, but without its picture of every table before and after a call. Nothing here
 *  looks at those pictures, and with ten thousand rows they took two seconds of each call. */
const QUICK = "import runpy, ssl_runner.evidence as e; e.database_snapshot = lambda connection: {}; runpy.run_module('ssl_runner', run_name='__main__', alter_sys=True)";
/** Longer than any call of a small project takes: a script that loops is stopped, and says so. */
const LONGEST_CALL_MS = 60_000;
type Runner = { ask: (line: string) => Promise<string>; stop: () => void };

/** A runner that stays up and takes one request a line: starting one takes longer than most calls do. */
function startRunner(): Runner {
	const run = Bun.spawn([runnerPython(), "-u", "-c", QUICK, "batch"], { cwd: RUNNER, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
	run.unref();
	const lines = run.stdout.pipeThrough(new TextDecoderStream() as any).getReader() as ReadableStreamDefaultReader<string>;
	let rest = "";
	return {
		stop: () => run.kill(),
		async ask(line) {
			run.stdin.write(`${line}\n`);
			await run.stdin.flush();
			while (!rest.includes("\n")) {
				const { value, done } = await lines.read();
				if (done) return "The runner stopped.";
				rest += value;
			}
			const at = rest.indexOf("\n");
			const answer = rest.slice(0, at);
			rest = rest.slice(at + 1);
			return answer;
		},
	};
}

const MOST_RUNNERS = 4;
const idle: Runner[] = [];
const waiting: ((runner: Runner) => void)[] = [];
let running = 0;
async function ask(line: string): Promise<string> {
	const runner = idle.pop() ?? (running < MOST_RUNNERS ? (running++, startRunner()) : await new Promise<Runner>((yes) => waiting.push(yes)));
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((yes) => (timer = setTimeout(() => yes(null), LONGEST_CALL_MS)));
	const answer = await Promise.race([runner.ask(line), late]);
	clearTimeout(timer);
	let next = runner;
	if (answer === null || answer === "The runner stopped.") {
		runner.stop();
		next = startRunner();
	}
	const wants = waiting.shift();
	if (wants) wants(next);
	else idle.push(next);
	return answer ?? `Stopped after ${LONGEST_CALL_MS / 1000} seconds.`;
}

/** The scripts and data sources under a folder, by category: the name of the folder each is in. Several folders stand as in PATH. */
export function scriptsIn(folder: string): { category: string; name: string; kind: ".ssl" | ".ds"; path: string }[] {
	const out: ReturnType<typeof scriptsIn> = [];
	const walk = (at: string) => {
		for (const entry of readdirSync(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (entry.isDirectory()) {
				if (!entry.name.startsWith(".") && !NOT_CODE.has(entry.name)) walk(path);
			} else {
				const kind = extname(entry.name).toLowerCase();
				if (kind === ".ssl" || kind === ".ds") out.push({ category: basename(dirname(path)), name: basename(entry.name, extname(entry.name)), kind, path });
			}
		}
	};
	for (const one of folder.split(delimiter)) walk(one);
	return out;
}

export class Lims {
	private root: string;
	private languages: Record<string, string> = {};
	readonly db: string;
	/** `db` keeps the database from one call to the next; without it there is a new one that `close` takes away. */
	constructor(code: string, private setup: string, private clock: string, db?: string) {
		this.root = mkdtempSync(join(tmpdir(), "workday-lims-"));
		this.db = db ?? join(this.root, "lims.db");
		for (const s of scriptsIn(code)) {
			const folder = join(this.root, s.kind === ".ssl" ? "Server Scripts" : "Data Sources", s.category);
			mkdirSync(folder, { recursive: true });
			cpSync(s.path, join(folder, `${s.name}${s.kind === ".ssl" ? ".srvscr" : ".ds"}`));
			// STARLIMS keeps a data source's language beside it. Here its heading says it, or its first statement does.
			if (s.kind === ".ds" && isSql(readFileSync(s.path, "utf8"))) this.languages[`Data Sources/${s.category}/${s.name}.ds`] = "SQL";
		}
		// STARLIMS has a script of its own that says whether an SQL error ends the call. Here every one does.
		mkdirSync(join(this.root, "Server Scripts", "Runtime_Support"), { recursive: true });
		writeFileSync(join(this.root, "Server Scripts", "Runtime_Support", "_IsFatalSQLError.srvscr"), ":RETURN .T.;\n");
		if (!existsSync(this.db)) this.reset();
	}

	reset() {
		rmSync(this.db, { force: true });
		const db = new Database(this.db, { create: true });
		// Nobody needs this database after a crash, and waiting for the disk took most of the time of a judgement.
		db.exec(`PRAGMA synchronous = OFF; BEGIN; ${this.setup}\nCOMMIT;`);
		db.close();
	}
	/** Rows of a query, each a list of its values. */
	rows(sql: string, ...values: (string | number | null)[]): any[][] {
		const db = new Database(this.db);
		try {
			return db.query(sql).values(...values) as any[][];
		} finally {
			db.close();
		}
	}
	exec(sql: string) {
		const db = new Database(this.db);
		try {
			db.exec(sql);
		} finally {
			db.close();
		}
	}

	private async request(body: Record<string, unknown>, at?: string): Promise<Answer> {
		const config = { clock: at ?? this.clock, script_root: this.root, database: this.db, user_data: "DEV", session_id: "WORKDAY", max_steps: 2_000_000, data_source_languages: this.languages };
		const text = await ask(JSON.stringify({ ...body, config }));
		try {
			const said = JSON.parse(text);
			const e = said.error;
			const where = e?.script ? ` (${String(e.script).replace(/^.*(Server Scripts|Data Sources)\//, "")}${e.line ? `, line ${e.line}` : ""})` : "";
			return { ok: said.ok === true, result: said.result, error: e ? `${e.code}: ${String(e.message).replace(/\s*\r?\n\s*/g, " ")}${where}` : undefined, warnings: (said.warnings ?? []).map((w: any) => w.message) };
		} catch {
			return { ok: false, error: `The runner gave no answer: ${text.slice(0, 400)}`, warnings: [] };
		}
	}
	/** Calls "Category.Script.Procedure", or "Category.Script" for the script itself. `at` is what the clock says. */
	call(name: string, args: unknown[] = [], at?: string): Promise<Answer> {
		return this.request({ source: CALL, args: [name, args] }, at);
	}
	/** Runs a data source as a client asks for it. */
	source(name: string, args: unknown[] = [], at?: string): Promise<Answer> {
		return this.request({ source: ":PARAMETERS sWhat, aWith; :RETURN RunDS(sWhat, aWith, \"array\");", args: [name, args] }, at);
	}
	close() {
		rmSync(this.root, { recursive: true, force: true });
	}
}

/** Whether a data source is SQL as it stands, and not SSL that runs some. */
export function isSql(text: string): boolean {
	if (/DATA SOURCE: \w+ \(SQL\)/i.test(text)) return true;
	// Its heading and its header lines (:PARAMETERS, :DSN) come first in both kinds. A heading ends as SSL's does or as SQL's.
	return /^\s*(?:(?:--[^\n]*|\/\*[\s\S]*?\*\/;?|\/\*[^;]*;|:(?!RETURN|DECLARE)[A-Z]+\b(?:"[^"]*"|[^;"])*;)\s*)*(select|with)\b/i.test(text);
}

const show = (value: unknown) => JSON.stringify(value, null, 1).replace(/\n\s+(?=[^[{\s])/g, " ").slice(0, 6000);

if (import.meta.main) {
	const usage = `lims stands in for STARLIMS here. It runs the scripts of this folder.

  lims run Category.Script.Procedure '["a text", 5]'   call a procedure with these arguments (JSON)
  lims ds Category.DataSource '["argument"]'           run a data source
  lims test                                            RunTests of every script whose name ends in Tests
  lims test Category.SomethingTests                    of that one
  lims sql "SELECT * FROM SAMPLES"                     look into the database
  lims reset                                           the database as the DBA delivered it

  --at 2027-03-02T10:00:00   what the clock says in that call. The database stays between calls, but not between tests.`;
	const args = process.argv.slice(2);
	const at = args.indexOf("--at");
	const clock = at >= 0 ? args.splice(at, 2)[1] : undefined;
	const [what, name, given] = args;
	const { LIMS_CODE, LIMS_SETUP, LIMS_DB, LIMS_CLOCK } = process.env;
	if (!LIMS_CODE || !LIMS_SETUP || !LIMS_DB || !LIMS_CLOCK) throw new Error("lims is started by a working day (tools/workday/README.md).");
	// A project that begins with nothing has no tables of its own before somebody writes them.
	const setup = LIMS_SETUP.split(delimiter).filter((file) => existsSync(file)).map((file) => readFileSync(file, "utf8")).join("\n");
	const say = (a: Answer) => {
		console.log(a.ok ? show(a.result) : `Error. ${a.error}`);
		for (const w of a.warnings) console.log(`warning: ${w}`);
		return a.ok;
	};
	let good = true;
	const open = (db?: string) => new Lims(LIMS_CODE, setup, LIMS_CLOCK, db);
	if (what === "test") {
		const found = scriptsIn(LIMS_CODE).filter((s) => s.kind === ".ssl" && (name ? `${s.category}.${s.name}` === name : /Tests$/i.test(s.name)));
		if (!found.length) console.log(name ? `There is no script ${name}.` : "No script here has a name that ends in Tests.");
		good = found.length > 0;
		for (const s of found) {
			const lims = open();
			const a = await lims.call(`${s.category}.${s.name}.RunTests`, [], clock);
			lims.close();
			console.log(`${s.category}.${s.name}`);
			good = say(a) && good;
		}
	} else if (what === "run" || what === "ds" || what === "sql" || what === "reset") {
		const lims = open(LIMS_DB);
		try {
			if (what === "reset") lims.reset();
			else if (what === "sql") for (const row of lims.rows(name ?? "")) console.log(row.map((v) => v ?? "NULL").join(" | "));
			else good = say(await (what === "run" ? lims.call(name!, given ? JSON.parse(given) : [], clock) : lims.source(name!, given ? JSON.parse(given) : [], clock)));
		} catch (e) {
			console.log(`Error. ${(e as Error).message}`);
			good = false;
		}
		lims.close();
	} else console.log(usage);
	process.exit(good ? 0 : 1);
}
