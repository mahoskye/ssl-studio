// Tries what was built in a day against what its tickets ask, by running it. The developer never sees these checks.
//
//   bun tools/workday/judge.ts <day's folder>        judges the day, and leaves log/judged.md
//   bun tools/workday/judge.ts --prove [project ...] shows that the checks can be passed, and that each notices its fault
//
// --prove runs the reference solution of each project, then the same with one fault put into it at a time, and then
// nothing at all: what holds with no script there says nothing of one that is.
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { codeOf, projectInfo, projects } from "./day";
import { Lims, scriptsIn } from "./lims";

/** One thing a ticket asks. `from`: after how many of the day's events it holds. `until`: the event that ended it. */
export type Check = { id: string; asks: string; from?: number; until?: number; run: (lims: Lims) => Promise<string | void> };
/** A fault put into the reference: in `file` the first `find` becomes `put`, and the check `noticedBy` has to fail. */
export type Fault = { file: string; find: string; put: string; noticedBy: string };
type Kit = { checks: Check[]; faults: Fault[] };

const HERE = import.meta.dir;
const kitOf = async (project: string): Promise<Kit> => (await import(join(HERE, "projects", project, "checks.ts"))) as Kit;
/** What makes the database: the project's papers, or the files of its own tree, and those of the reference when they are not there or do not load. */
export function setupOf(project: string, code: string): string {
	const { schema } = projectInfo(project);
	const read = (folder: string, files: string[]) => files.map((f) => readFileSync(join(folder, f), "utf8")).join("\n");
	if (!schema) return read(join(HERE, "projects", project, "papers"), ["dba-tables.sql", "dba-seed.sql"]);
	// The reference of a project with folders beside it has the project one level down, among them.
	for (const folder of code.split(delimiter).flatMap((f) => [f, join(f, project)])) {
		const db = new Database(":memory:");
		try {
			const text = read(folder, schema);
			db.exec(text);
			return text;
		} catch {
			// The next one.
		} finally {
			db.close();
		}
	}
	const reference = join(HERE, "projects", project, "reference");
	return read(existsSync(join(reference, project)) ? join(reference, project) : reference, schema);
}

/** What two values have to have in common to be the same to a caller: 1 and "1" are not, 1 and 1.0 are. */
export function differs(what: string, got: unknown, wanted: unknown): string | void {
	const plain = (v: any): any => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : Array.isArray(v) ? v.map(plain) : typeof v === "string" ? v.replace(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?$/, "$1 $2") : v);
	const [a, b] = [JSON.stringify(plain(got)), JSON.stringify(plain(wanted))];
	if (a !== b) return `${what}: ${a?.slice(0, 500)}, and not ${b?.slice(0, 500)}`;
}
/** The first thing that is wrong, if any is. */
export const first = (...found: (string | void)[]) => found.find(Boolean);

export type Verdict = { id: string; asks: string; wrong?: string };
export async function judge(project: string, code: string, events: number, only?: string): Promise<Verdict[]> {
	const { checks } = await kitOf(project);
	const list = checks.filter((c) => (only ? c.id === only : (c.from ?? 0) <= events && !(c.until !== undefined && c.until <= events)));
	const setup = setupOf(project, code);
	const out: Verdict[] = [];
	const work = list.map((check, at) => async () => {
		const lims = new Lims(code, setup, projectInfo(project).clock);
		let wrong: string | void;
		try {
			wrong = await check.run(lims);
		} catch (e) {
			wrong = `Could not be tried: ${(e as Error).message}`;
		}
		lims.close();
		out[at] = { id: check.id, asks: check.asks, ...(wrong ? { wrong } : {}) };
	});
	await Promise.all(Array.from({ length: 4 }, async () => {
		for (let next = work.shift(); next; next = work.shift()) await next();
	}));
	return out;
}

async function prove(only: string[]): Promise<boolean> {
	const said = await Promise.all(projects().filter((project) => !only.length || only.includes(project)).map(async (project) => {
		const lines: string[] = [];
		let good = true;
		const from = join(HERE, "projects", project, "reference");
		const { checks, faults } = await kitOf(project);
		const failed = (await judge(project, from, 99)).filter((v) => v.wrong);
		lines.push(`${project}: the reference passes ${checks.filter((c) => c.until === undefined).length - failed.length} of ${checks.filter((c) => c.until === undefined).length}`);
		for (const v of failed) lines.push(`  FAILS ${v.id}: ${v.wrong}`);
		good &&= !failed.length;
		const results = await Promise.all(faults.map(async (fault) => {
			const copy = mkdtempSync(join(tmpdir(), "workday-fault-"));
			try {
				cpSync(from, copy, { recursive: true });
				const file = scriptsIn(copy).find((s) => `${s.name}${s.kind}` === fault.file)!.path;
				const text = readFileSync(file, "utf8");
				if (!text.includes(fault.find)) return `  DOES NOT FIT ${fault.file}: ${fault.find}`;
				writeFileSync(file, text.replace(fault.find, () => fault.put));
				const [v] = await judge(project, copy, 99, fault.noticedBy);
				if (!v) return `  NO CHECK ${fault.noticedBy}`;
				if (v.wrong?.startsWith("Could not be tried")) return `  BROKE ${fault.noticedBy}: ${v.wrong}`;
				return v.wrong ? "" : `  MISSED by ${fault.noticedBy}: ${fault.find} -> ${fault.put}`;
			} finally {
				rmSync(copy, { recursive: true, force: true });
			}
		}));
		const bad = results.filter(Boolean);
		lines.push(`${project}: ${faults.length - bad.length} of ${faults.length} faults are noticed`);
		for (const line of bad) lines.push(line);
		const nothing = mkdtempSync(join(tmpdir(), "workday-nothing-"));
		const held = [...(await judge(project, nothing, 0)), ...(await judge(project, nothing, 99))].filter((v) => !v.wrong);
		rmSync(nothing, { recursive: true, force: true });
		for (const id of new Set(held.map((v) => v.id))) lines.push(`  HOLDS WITH NOTHING BUILT: ${id}`);
		good &&= !held.length;
		const without = checks.filter((c) => !faults.some((f) => f.noticedBy === c.id));
		if (without.length) lines.push(`  no fault yet for: ${without.map((c) => c.id).join(", ")}`);
		good &&= !bad.length;
		return { good, lines };
	}));
	for (const { lines } of said) console.log(lines.join("\n"));
	return said.every((s) => s.good);
}

export async function judgeDay(folder: string): Promise<string> {
	const day = JSON.parse(readFileSync(join(folder, "log/day.json"), "utf8"));
	const record = readFileSync(join(folder, "log/record.jsonl"), "utf8");
	const events = record.split("\n").filter((l) => l.includes('"kind":"event"')).length;
	const code = codeOf(day.folder, day.project);
	const verdicts = await judge(day.project, code, events);
	const passed = verdicts.filter((v) => !v.wrong).length;
	const lines = ["## What was built, tried", "", `${passed} of ${verdicts.length} things the tickets ask hold, after ${events} of ${projectInfo(day.project).events.length} events of the day.`, ""];
	for (const v of verdicts) lines.push(`- ${v.wrong ? "**no**" : "yes"} \`${v.id}\` ${v.asks}${v.wrong ? `. ${v.wrong}` : ""}`);
	// The developer's own tests, run once more, whatever was said of them.
	const tests = scriptsIn(code).filter((s) => s.kind === ".ssl" && /Tests$/i.test(s.name));
	lines.push("", `The developer's own test scripts: ${tests.length || "none"}.`);
	for (const t of tests) {
		const lims = new Lims(code, setupOf(day.project, code), projectInfo(day.project).clock);
		const a = await lims.call(`${t.category}.${t.name}.RunTests`);
		lims.close();
		lines.push(`- ${t.category}.${t.name}: ${a.ok ? JSON.stringify(a.result).slice(0, 300) : a.error}`);
	}
	const text = `${lines.join("\n")}\n`;
	writeFileSync(join(folder, "log/judged.md"), text);
	return text;
}

if (import.meta.main) {
	const asked = process.argv[2];
	if (asked === "--prove") process.exit((await prove(process.argv.slice(3))) ? 0 : 1);
	else if (asked) console.log(await judgeDay(resolve(asked)));
	else console.log("judge.ts <day's folder>, or --prove");
}
