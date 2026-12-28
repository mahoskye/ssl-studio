// Breaks the app on purpose, one feature at a time, and checks that a test notices (ADR 0061). What to break, and
// which test has to fail for it, is in test/breaks.ts.
//
//   bun scripts/breaks.ts                 every break
//   bun scripts/breaks.ts --changed       only those whose code or test differs from main
//   bun scripts/breaks.ts --task rename   only those of one everyday task (docs/qa/README.md)
//   bun scripts/breaks.ts --only "ticket" only those that say this of what breaks
//
// Works in copies of the project in the system's temporary folder: a break is never made in the files you work on. As
// many copies as the machine has processors, four at most, each with one break at a time.
// Each test is run unbroken first. Exits 1 unless every break is noticed, and 2 when there was nothing to run.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { breaks, broken, type Break } from "../test/breaks";

const root = resolve(import.meta.dir, "..");
/** What a break makes of a test that never ends: stopped, and not counted as noticed. */
const LONGEST = 120_000;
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

const asked = (name: string) => {
	const at = process.argv.indexOf(name);
	return at < 0 ? undefined : (process.argv[at + 1] ?? "");
};

let chosen: readonly Break[] = breaks;
const task = asked("--task");
if (task !== undefined) chosen = chosen.filter((each) => each.task === task);
const only = asked("--only")?.toLowerCase();
if (only !== undefined) chosen = chosen.filter((each) => each.what.toLowerCase().includes(only));
if (process.argv.includes("--changed")) {
	// Against where this branch left main, with what is not committed yet.
	const base = Bun.spawnSync(["git", "merge-base", "main", "HEAD"], { cwd: root }).stdout.toString().trim();
	if (!base) throw new Error("no branch called main to compare with");
	const changed = new Set([...git("diff", "--name-only", "-z", base), ...git("ls-files", "-o", "-z", "--exclude-standard")]);
	if (!changed.has("test/breaks.ts")) chosen = chosen.filter((each) => changed.has(each.file) || changed.has(each.test));
}
if (!chosen.length) {
	console.log("No breaks to run: nothing was checked.");
	process.exit(2);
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

/** Where the tests in the running app put the page they build (test/runningApp.ts): 20 MB for each state of the source. */
const pagesOf = (copy: string) => {
	const pages = `${copy}-pages`;
	mkdirSync(pages, { recursive: true });
	return pages;
};

type Outcome = { failed: boolean; passed: number; skipped: boolean; ended: boolean; memory: number };
async function run(copy: string, test: string, name: string): Promise<Outcome> {
	const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const run = Bun.spawn([process.execPath, "test", test, "-t", pattern], { cwd: copy, env: { ...process.env, SSL_STUDIO_PAGES: pagesOf(copy) }, stdout: "pipe", stderr: "pipe" });
	let ended = true;
	const stop = setTimeout(() => {
		ended = false;
		run.kill("SIGKILL");
	}, LONGEST);
	const said = (await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])).slice(0, 2).join("");
	clearTimeout(stop);
	return {
		// The test itself has to fail. Code that no longer loads fails every test there is, and shows nothing of this one.
		failed: said.split("\n").some((line) => line.startsWith("(fail)") && line.includes(name)),
		passed: Number(/^\s*(\d+) pass$/m.exec(said)?.[1] ?? 0),
		skipped: /^\s*[1-9]\d* skip$/m.test(said),
		ended,
		memory: run.resourceUsage()?.maxRSS ?? 0,
	};
}

const unbroken = new Map<string, Promise<Outcome>>();
const missed: string[] = [];
async function tryOut(each: Break, copy: string) {
	const key = `${each.test}\0${each.name}`;
	if (!unbroken.has(key)) unbroken.set(key, run(copy, each.test, each.name));
	const before = await unbroken.get(key)!;
	let why = "";
	if (before.skipped) why = "the test is skipped here";
	else if (before.failed || !before.passed) why = "the test does not pass as the code is";
	else {
		const path = join(copy, each.file);
		const whole = readFileSync(path, "utf8");
		const kept = new Set(readdirSync(pagesOf(copy)));
		writeFileSync(path, broken(whole, each));
		const after = await run(copy, each.test, each.name);
		writeFileSync(path, whole);
		for (const page of readdirSync(pagesOf(copy))) if (!kept.has(page)) rmSync(join(pagesOf(copy), page), { recursive: true, force: true });
		if (!after.ended) why = "the test never ended";
		else if (after.memory > LARGEST) why = `the test took ${(after.memory / 1024 ** 3).toFixed(1)} GB to say it: let it compare words and numbers, not elements of the page`;
		else if (!after.failed) why = after.passed ? "the test still passes" : "the code no longer loads, which shows nothing";
	}
	if (why) missed.push(`${each.what}: ${why} (${each.test}, “${each.name}”)`);
	console.log(`${why ? "MISSED " : "noticed"}  ${each.task.padEnd(12)} ${each.what}${why ? `  <- ${why}` : ""}`);
}
const waiting = [...chosen];
await Promise.all(
	Array.from({ length: Math.min(4, availableParallelism(), chosen.length) }, async (_, at) => {
		const copy = newCopy(String(at));
		for (let each = waiting.shift(); each; each = waiting.shift()) await tryOut(each, copy);
	}),
);
console.log(`\n${chosen.length - missed.length} of ${chosen.length} breaks noticed.`);
if (missed.length) process.exit(1);
