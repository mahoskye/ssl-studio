// Breaks the app on purpose, one feature at a time, and checks that a test notices (ADR 0061). What to break, and
// which test has to fail for it, is in test/breaks.ts.
//
//   bun scripts/breaks.ts                 every break
//   bun scripts/breaks.ts --changed       only those whose code or test differs from main
//   bun scripts/breaks.ts --task rename   only those of one everyday task (docs/qa/README.md)
//   bun scripts/breaks.ts --only "ticket" only those that say this of what breaks
//
// Works in a copy of the project in the system's temporary folder: a break is never made in the files you work on.
// Each test is run unbroken first. Exits 1 unless every break is noticed, and 2 when there was nothing to run.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { breaks, broken, type Break } from "../test/breaks";

const root = resolve(import.meta.dir, "..");
/** What a break makes of a test that never ends: stopped, and not counted as noticed. */
const LONGEST = 120_000;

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

const copy = mkdtempSync(join(tmpdir(), "ssl-studio-breaks-"));
process.on("exit", () => rmSync(copy, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));
/** Not git's to hold, and touched by no break: linked to. In a worktree they can be links already, which git then lists. */
const linked = ["node_modules", "vendor", ".hutch", "dist"];
for (const path of new Set(git("ls-files", "-co", "-z", "--exclude-standard"))) {
	if (linked.includes(path) || !existsSync(join(root, path))) continue;
	mkdirSync(dirname(join(copy, path)), { recursive: true });
	cpSync(join(root, path), join(copy, path));
}
// Put there by scripts/assets.ts; the grammar's tests read it.
const wasm = join("src", "view", "public", "onig.wasm");
if (existsSync(join(root, wasm))) cpSync(join(root, wasm), join(copy, wasm));
for (const path of linked) if (existsSync(join(root, path))) symlinkSync(join(root, path), join(copy, path), "junction");

type Outcome = { failed: boolean; passed: number; skipped: boolean; ended: boolean };
function run(test: string, name: string): Outcome {
	const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const run = Bun.spawnSync([process.execPath, "test", test, "-t", pattern], { cwd: copy, stdout: "pipe", stderr: "pipe", timeout: LONGEST });
	const said = `${run.stdout}${run.stderr}`;
	return {
		// The test itself has to fail. Code that no longer loads fails every test there is, and shows nothing of this one.
		failed: said.split("\n").some((line) => line.startsWith("(fail)") && line.includes(name)),
		passed: Number(/^\s*(\d+) pass$/m.exec(said)?.[1] ?? 0),
		skipped: /^\s*[1-9]\d* skip$/m.test(said),
		ended: run.exitedDueToTimeout !== true,
	};
}

const unbroken = new Map<string, Outcome>();
const missed: string[] = [];
for (const each of chosen) {
	const key = `${each.test}\0${each.name}`;
	if (!unbroken.has(key)) unbroken.set(key, run(each.test, each.name));
	const before = unbroken.get(key)!;
	let why = "";
	if (before.skipped) why = "the test is skipped here";
	else if (before.failed || !before.passed) why = "the test does not pass as the code is";
	else {
		const path = join(copy, each.file);
		const whole = readFileSync(path, "utf8");
		writeFileSync(path, broken(whole, each));
		const after = run(each.test, each.name);
		writeFileSync(path, whole);
		if (!after.ended) why = "the test never ended";
		else if (!after.failed) why = after.passed ? "the test still passes" : "the code no longer loads, which shows nothing";
	}
	if (why) missed.push(`${each.what}: ${why} (${each.test}, “${each.name}”)`);
	console.log(`${why ? "MISSED " : "noticed"}  ${each.task.padEnd(12)} ${each.what}${why ? `  <- ${why}` : ""}`);
}
console.log(`\n${chosen.length - missed.length} of ${chosen.length} breaks noticed.`);
if (missed.length) process.exit(1);
