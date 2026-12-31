// Breaks the app on purpose, one feature at a time, and checks that a test notices (ADR 0061). What to break, and
// which test has to fail for it, is in test/breaks.ts.
//
//   bun scripts/breaks.ts                 every break
//   bun scripts/breaks.ts --changed       only those whose code or test differs from main, and those that are new or reworded
//   bun scripts/breaks.ts --new           only those that are new or reworded since main
//   bun scripts/breaks.ts --task rename   only those of one everyday task (docs/qa/README.md)
//   bun scripts/breaks.ts --only "ticket" only those that say this of what breaks
//   bun scripts/breaks.ts --part 2/4      every fourth one, from the second: the four parts have them all
//   … --list                              says which these are, and runs none
//
// Works in copies of the project in the system's temporary folder: a break is never made in the files you work on. As
// many copies as the machine has processors, four at most, each with one break at a time.
// Each test is run unbroken first. Exits 1 unless every break is noticed, and 2 when there was nothing to run.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { breaks, broken, type Break } from "../test/breaks";
import { LONGEST } from "./testTime";

const root = resolve(import.meta.dir, "..");
/** A test that presses the running app (test/runningApp.ts). */
const pressed = (each: Break) => each.test.startsWith("test/running.");
/** What a break makes of a test that never ends: stopped, and not counted as noticed. A page may have to be built first. */
const longest = (each: Break) => (pressed(each) ? 180_000 : 120_000);
/**
 * The most memory a test may take, in bytes. One that compares an element of the page writes down, when it fails, all
 * that hangs on it: 18 GB once, which took GitHub's machine away with everything on it.
 */
const LARGEST = 3 * 1024 ** 3;

const git = (...args: string[]) => {
	const run = Bun.spawnSync(["git", ...args], { cwd: root });
	if (!run.success) throw new Error(`git ${args[0]}: ${run.stderr.toString().trim()}`);
	return run.stdout.toString().split("\0").filter(Boolean);
};

// Raises for one that is not among these: every break would be run in place of those that were meant.
const { task, only, part, changed: changedOnly, new: newOnly, list } = parseArgs({
	options: { new: { type: "boolean" }, task: { type: "string" }, only: { type: "string" }, part: { type: "string" }, changed: { type: "boolean" }, list: { type: "boolean" } },
}).values;

let chosen: readonly Break[] = breaks;
if (task !== undefined) chosen = chosen.filter((each) => each.task === task);
if (only !== undefined) chosen = chosen.filter((each) => each.what.toLowerCase().includes(only.toLowerCase()));
if (changedOnly || newOnly) {
	// Against where this branch left main, with what is not committed yet.
	const base = Bun.spawnSync(["git", "merge-base", "main", "HEAD"], { cwd: root }).stdout.toString().trim();
	if (!base) throw new Error("no branch called main to compare with");
	// The list as it was there. To run all of it because an entry was added cost every mend a quarter of an hour.
	const then = mkdtempSync(join(tmpdir(), "ssl-studio-breaks-then-"));
	let before: readonly Break[];
	try {
		writeFileSync(join(then, "breaks.ts"), Bun.spawnSync(["git", "show", `${base}:test/breaks.ts`], { cwd: root }).stdout.toString());
		before = (await import(join(then, "breaks.ts"))).breaks;
	} finally {
		rmSync(then, { recursive: true, force: true });
	}
	const known = new Set(before.map((each) => JSON.stringify(Object.entries(each).sort())));
	const changed = new Set([...git("diff", "--name-only", "-z", base), ...git("ls-files", "-o", "-z", "--exclude-standard")]);
	chosen = chosen.filter((each) => !known.has(JSON.stringify(Object.entries(each).sort())) || (changedOnly && (changed.has(each.file) || changed.has(each.test))));
}
/** The breaks that change the code in the same way stay together, for they need the same page. Those of the running app take the longest and come first. */
const states = (of: readonly Break[]) => [...Map.groupBy(of, (each) => JSON.stringify([each.file, each.find, each.replace])).values()];
let groups = [chosen.filter(pressed), chosen.filter((each) => !pressed(each))].map(states);
if (part !== undefined) {
	const [, which, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(part)?.map(Number) ?? [];
	if (!which || !of || which > of) throw new Error(`--part is a number of so many, such as 2/4, and not "${part}"`);
	groups = groups.map((kind) => kind.filter((_, at) => at % of === which - 1));
}
const waiting = groups.flat();
chosen = waiting.flat();
if (!chosen.length) {
	console.log("No breaks to run: nothing was checked.");
	process.exit(2);
}
if (list) {
	for (const each of chosen) console.log(`${each.task.padEnd(12)} ${each.what}  (${each.test})`);
	process.exit(0);
}

const copies = mkdtempSync(join(tmpdir(), "ssl-studio-breaks-"));
process.on("exit", () => rmSync(copies, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));
/** Not git's to hold, and touched by no break: linked to. In a worktree they can be links already, which git then lists. */
const linked = ["node_modules", "vendor", ".hutch", "dist"];
const files = [...new Set(git("ls-files", "-co", "-z", "--exclude-standard"))].filter((path) => !linked.includes(path));
// Put there by scripts/assets.ts; the grammar's tests read it.
files.push(join("src", "view", "public", "onig.wasm"));
function newCopy(name: string): string {
	const copy = join(copies, name);
	for (const path of files) {
		if (!existsSync(join(root, path))) continue;
		mkdirSync(dirname(join(copy, path)), { recursive: true });
		cpSync(join(root, path), join(copy, path));
	}
	for (const path of linked) if (existsSync(join(root, path))) symlinkSync(join(root, path), join(copy, path), "junction");
	return copy;
}

/**
 * Where the tests in the running app find the page they press (test/runningApp.ts), 20 MB for each state of the source: that of
 * the code as it is, once for all copies, and in a folder of the copy those of a break, until the next one.
 */
const pages = join(copies, "pages");
const pagesOf = (copy: string) => `${copy}-pages`;
mkdirSync(pages);

type Outcome = { failed: boolean; loads: boolean; passed: number; skipped: boolean; ended: boolean; memory: number; said: string };
/** With `more` in its surroundings beside what they are. */
async function run(copy: string, each: Break, places: string, more: Record<string, string> = {}): Promise<Outcome> {
	const { test, name } = each;
	const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const run = Bun.spawn([process.execPath, "test", ...LONGEST, test, "-t", pattern], { cwd: copy, env: { ...process.env, ...more, SSL_STUDIO_PAGES: places }, stdout: "pipe", stderr: "pipe" });
	let ended = true;
	const stop = setTimeout(() => {
		ended = false;
		run.kill("SIGKILL");
	}, longest(each));
	const said = (await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])).slice(0, 2).join("");
	clearTimeout(stop);
	return {
		// The test itself has to fail. Code that no longer loads fails every test there is, and shows nothing of this one.
		failed: said.split("\n").some((line) => line.startsWith("(fail)") && line.includes(name)),
		// In the running app that comes out within the test, and is said by test/runningApp.ts.
		loads: !/^error: (The page did not build|The app did not come up|Not within \d+ s: the window is drawn)/m.test(said),
		passed: Number(/^\s*(\d+) pass$/m.exec(said)?.[1] ?? 0),
		skipped: /^\s*[1-9]\d* skip$/m.test(said),
		ended,
		memory: run.resourceUsage()?.maxRSS ?? 0,
		said,
	};
}

const unbroken = new Map<string, Promise<Outcome>>();
const missed: string[] = [];
async function tryOut(each: Break, copy: string) {
	const key = `${each.test}\0${each.name}`;
	if (!unbroken.has(key)) unbroken.set(key, run(copy, each, pages));
	const before = await unbroken.get(key)!;
	let why = "";
	if (before.skipped) why = "the test is skipped here";
	else if (before.failed || !before.passed) why = "the test does not pass as the code is";
	else {
		const path = join(copy, each.file);
		const whole = readFileSync(path, "utf8");
		writeFileSync(path, broken(whole, each));
		// Most of these wait in vain for what they look at, and to their end. Unbroken a test waits as long as in any other run.
		const tried = () => run(copy, each, [pagesOf(copy), pages].join(delimiter), { SSL_STUDIO_PATIENCE: "10000" });
		let after = await tried();
		// On a busy machine a fault of the order in which things come can stay out for once. Missed is what is missed twice (ADR 0128).
		if (after.ended && !after.failed && after.passed) after = await tried();
		writeFileSync(path, whole);
		if (!after.ended) why = "the test never ended";
		else if (after.memory > LARGEST) why = `the test took ${(after.memory / 1024 ** 3).toFixed(1)} GB to say it: let it compare words and numbers, not elements of the page`;
		else if (!after.failed && after.passed) why = "the test still passes";
		else if (!after.failed || !after.loads) why = "the code no longer loads, which shows nothing";
	}
	if (why) missed.push(`${each.what}: ${why} (${each.test}, “${each.name}”)`);
	console.log(`${why ? "MISSED " : "noticed"}  ${each.task.padEnd(12)} ${each.what}${why ? `  <- ${why}` : ""}`);
	// Why it fails on this machine is known to this run alone.
	if (before.failed) console.log(before.said.replace(/^\((?:pass|skip|todo)\) .*\n/gm, "").trim());
}
await Promise.all(
	Array.from({ length: Math.min(4, availableParallelism(), waiting.length) }, async (_, at) => {
		const copy = newCopy(String(at));
		for (let group = waiting.shift(); group; group = waiting.shift()) {
			mkdirSync(pagesOf(copy), { recursive: true });
			for (const each of group) await tryOut(each, copy);
			rmSync(pagesOf(copy), { recursive: true, force: true });
		}
	}),
);
console.log(`\n${chosen.length - missed.length} of ${chosen.length} breaks noticed${part ? ` in part ${part}` : ""}.`);
if (missed.length) process.exit(1);
