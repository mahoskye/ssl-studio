// Runs the tests, each file in a process of its own and some at a time: under a minute on Linux with six cores.
//
//   bun scripts/test.ts               every test
//   bun scripts/test.ts rename keys   only the files with that in their name
//
// Every test runs on every system, or the run fails: one left out says nothing of what it is there for.
//
// A file has a process to itself because a test here can replace a module, and the next file in the process then got
// that one's. Which file is next is Bun's to choose and differs between machines, so a set that was clean on Linux and
// Windows failed on macOS. (Bun 1.4.4's own `--parallel` and `--isolate` do not keep them apart.)
//
// On Windows it takes minutes: starting git costs 60 ms there and 1 ms on Linux, and Defender reads every file the
// tests write. While working there, name the files.
import { readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
// Bun gives a test five seconds, which one that writes 500 files does not always have beside three others on Windows.
const LONGEST = ["--timeout", "30000"];
// Bun names the tests it left out, but not to a coding agent, which it knows by these.
const env = { ...process.env, AGENT: "0", CLAUDECODE: "0", REPL_ID: "0" };

const asked = process.argv.slice(2);
const all = readdirSync(join(root, "test")).filter((name) => name.endsWith(".test.ts"));
const files = all.filter((name) => !asked.length || asked.some((part) => `test/${name}`.includes(part.replaceAll("\\", "/"))));
for (const part of asked)
	if (!all.some((name) => `test/${name}`.includes(part.replaceAll("\\", "/")))) {
		console.error(`No test file has "${part}" in its name.`);
		process.exit(1);
	}
// The largest first, so that none of them is left to run alone at the end.
const size = new Map(files.map((name) => [name, statSync(join(root, "test", name)).size]));
files.sort((a, b) => size.get(b)! - size.get(a)! || a.localeCompare(b));

const started = performance.now();
const total = { pass: 0, skip: 0, fail: 0 };
const leftOut = new Set<string>();
const failed: string[] = [];

async function run(name: string) {
	const tests = Bun.spawn([process.execPath, "test", ...LONGEST, `./test/${name}`], { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(tests.stdout).text(), new Response(tests.stderr).text(), tests.exited]);
	const said = `${out}${err}`;
	const count = (what: keyof typeof total) => Number(new RegExp(`^\\s*(\\d+) ${what}\\b`, "m").exec(said)?.[1] ?? 0);
	for (const what of Object.keys(total) as (keyof typeof total)[]) total[what] += count(what);
	for (const [, test] of said.matchAll(/^\((?:skip|todo)\) (.*?)\r?$/gm)) leftOut.add(`${name}: ${test}`);
	// A file that ended before its count, as one that crashed does, says nothing of its tests: that is no pass.
	const whole = /^Ran \d+ tests? across 1 file\./m.test(said);
	if (code === 0 && whole) return;
	failed.push(name);
	console.log(said.replace(/^\((?:pass|skip|todo)\) .*\n/gm, ""));
	if (!whole) console.log(`test/${name} ended early (${code}).`);
}

// On Windows half the cores: Defender reads every file the tests write, and takes the other half.
const cores = availableParallelism();
const atOnce = Number(process.env.SSL_STUDIO_TESTS_AT_ONCE) || (process.platform === "win32" ? Math.ceil(cores / 2) : cores);
const waiting = [...files];
await Promise.all(
	Array.from({ length: Math.min(files.length, atOnce) }, async () => {
		for (let next = waiting.shift(); next; next = waiting.shift()) await run(next);
	}),
);
console.log(`${total.pass} pass, ${total.skip} left out, ${total.fail} fail in ${files.length} files, ${Math.round((performance.now() - started) / 1000)} s`);
if (failed.length) console.log(`Again, these alone: bun scripts/test.ts ${failed.join(" ")}`);
// A test that did not run has found nothing out: it is no pass. What it needs is said where it is written.
if (total.skip || leftOut.size) console.log(`Left out, which counts as failed:\n${[...leftOut].map((name) => `  ${name}`).join("\n")}`);
process.exit(failed.length || total.skip || leftOut.size ? 1 : 0);
