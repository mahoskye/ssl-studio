// Runs the tests, each file in a process of its own and some at a time: under a minute on Linux with six cores.
//
//   bun scripts/test.ts               every test
//   bun scripts/test.ts rename keys   only the files with that in their name
//   bun scripts/test.ts --no-walks    all but the walks, which press everything that the window shows (running.keyboard-*, ADR 0121)
//   bun scripts/test.ts --walks       the walks alone, about a minute each; with --part 2/3 every third one, from the second
//   ... --list                        only says which files those are
//
// Those that press the running app (test/running.*, ADR 0119) come after the others, two for each that ran at a time, and one on a Mac.
//
// One of them that fails is run once more when all others are done, alone. What passes then is named with what it said the first
// time, and counts as passed: a machine that is busy is no fault of the app. What fails twice has failed (ADR 0128).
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
import { LONGEST } from "./testTime";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dir, "..");
// Bun names the tests it left out, but not to a coding agent, which it knows by these.
const env = { ...process.env, AGENT: "0", CLAUDECODE: "0", REPL_ID: "0" };

const { values: only, positionals: asked } = parseArgs({ allowPositionals: true, options: { walks: { type: "boolean" }, "no-walks": { type: "boolean" }, part: { type: "string" }, list: { type: "boolean" } } });
const [, which, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(only.part ?? "1/1")?.map(Number) ?? [];
if (!which || !of || which > of) throw new Error(`--part is a number of so many, such as 2/3, and not "${only.part}"`);
const all = readdirSync(join(root, "test")).filter((name) => name.endsWith(".test.ts"));
const files = all
	.filter((name) => !asked.length || asked.some((part) => `test/${name}`.includes(part.replaceAll("\\", "/"))))
	.filter((name) => !only[name.startsWith("running.keyboard-") ? "no-walks" : "walks"])
	.sort()
	.filter((_, i) => i % of === which - 1);
if (only.list) {
	console.log(files.join("\n"));
	process.exit(0);
}
for (const part of asked)
	if (!all.some((name) => `test/${name}`.includes(part.replaceAll("\\", "/")))) {
		console.error(`No test file has "${part}" in its name.`);
		process.exit(1);
	}
if (!files.length) {
	console.error("No test file is left to run.");
	process.exit(1);
}
// The largest first, so that none of them is left to run alone at the end.
const size = new Map(files.map((name) => [name, statSync(join(root, "test", name)).size]));
files.sort((a, b) => size.get(b)! - size.get(a)! || a.localeCompare(b));

const started = performance.now();
const total = { pass: 0, skip: 0, fail: 0 };
const leftOut = new Set<string>();
const failed: string[] = [];
/** What passed only the second time. */
const again: string[] = [];

/** What was counted of a file, to be taken off again when it runs a second time. */
const counts = new Map<string, typeof total>();
async function run(name: string, more: Record<string, string> = {}): Promise<boolean> {
	const tests = Bun.spawn([process.execPath, "test", ...LONGEST, `./test/${name}`], { cwd: root, env: { ...env, ...more }, stdin: more.SSL_STUDIO_BROWSER ? "pipe" : "ignore", stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(tests.stdout).text(), new Response(tests.stderr).text(), tests.exited]);
	const said = `${out}${err}`;
	const count = (what: keyof typeof total) => Number(new RegExp(`^\\s*(\\d+) ${what}\\b`, "m").exec(said)?.[1] ?? 0);
	const counted = { pass: count("pass"), skip: count("skip"), fail: count("fail") };
	for (const what of Object.keys(total) as (keyof typeof total)[]) total[what] += counted[what] - (counts.get(name)?.[what] ?? 0);
	counts.set(name, counted);
	for (const [, test] of said.matchAll(/^\((?:skip|todo)\) (.*?)\r?$/gm)) leftOut.add(`${name}: ${test}`);
	// A file that ended before its count, as one that crashed does, says nothing of its tests: that is no pass.
	const whole = /^Ran \d+ tests? across 1 file\./m.test(said);
	if (code === 0 && whole) return true;
	failed.push(name);
	console.log(said.replace(/^\((?:pass|skip|todo)\) .*\n/gm, ""));
	if (!whole) console.log(`test/${name} ended early (${code}).`);
	return false;
}

/**
 * A browser for the files that one worker runs, one after another: to start one for each costs as much as a short test. It and
 * the tests in it end when this process does, whatever stopped it: they see that nobody holds their input any more.
 */
async function browser() {
	// Detached on Windows, which would end it together with this process, before it has cleared up (test/runningApp.ts).
	const helper = Bun.spawn([process.execPath, join(root, "test", "runningHost.ts"), "browser"], { cwd: root, env, stdin: "pipe", stdout: "pipe", stderr: "ignore", detached: process.platform === "win32" });
	const { value } = await helper.stdout.getReader().read();
	// Their apps are at one address, for which the browser reads the app's code once.
	const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
	const port = free.port;
	await free.stop(true);
	// Without one each file starts its own, and says why it cannot.
	return { env: value ? { SSL_STUDIO_BROWSER: `${new TextDecoder().decode(value).trim()} ${port}` } : undefined, end: () => (helper.stdin.end(), helper.exited) };
}

// On Windows half the cores: Defender reads every file the tests write, and takes the other half.
const cores = availableParallelism();
const atOnce = Number(process.env.SSL_STUDIO_TESTS_AT_ONCE) || (process.platform === "win32" ? Math.ceil(cores / 2) : cores);
// The app and its browser wait for most of the time: two on one core took a seventh longer than on a core each, and a run needs
// 0.45 GB of memory. While the others run, which use a core each, there is no room for them. On a Mac they do not wait: the ones
// that GitHub lends have three cores and no graphics card, so the cores draw every window as well. With six apps at a time a test
// took 24 s there, three times as long as elsewhere, and what waits for something that comes late had to wait too long.
const appsAtOnce = Math.min(12, process.platform === "darwin" ? atOnce : 2 * atOnce);
const others = files.filter((name) => !name.startsWith("running."));
const apps = files.filter((name) => name.startsWith("running."));
async function press() {
	let lent: Awaited<ReturnType<typeof browser>> | undefined;
	for (let name = apps.shift(); name; name = apps.shift()) {
		lent ??= await browser();
		if (await run(name, lent.env)) continue;
		// What a test that failed left in it is not the next file's.
		await lent.end();
		lent = undefined;
	}
	await lent?.end();
}
await Promise.all(
	Array.from({ length: atOnce }, async (_, worker) => {
		for (let name = others.shift(); name; name = others.shift()) await run(name);
		await Promise.all(Array.from({ length: appsAtOnce }, (_, app) => (app % atOnce === worker ? press() : undefined)));
	}),
);
// The order is that of the first time. Many failures are no accident: then the first time counts, and nobody waits for another.
const missed = failed.filter((name) => name.startsWith("running."));
if (missed.length <= 5)
	for (const name of missed) {
		console.log(`Once more, alone: test/${name}`);
		failed.splice(failed.indexOf(name), 1);
		const own = await browser();
		if (await run(name, own.env)) again.push(name);
		await own.end();
	}
console.log(`${total.pass} pass, ${total.skip} left out, ${total.fail} fail in ${files.length} files, ${Math.round((performance.now() - started) / 1000)} s`);
if (only["no-walks"]) console.log("The walks were not among them: bun scripts/test.ts --walks");
if (again.length) console.log(`Passed only when run again alone, which is worth a look where it happens twice: ${again.join(" ")}`);
if (failed.length) console.log(`Again, these alone: bun scripts/test.ts ${failed.join(" ")}`);
// A test that did not run has found nothing out: it is no pass. What it needs is said where it is written.
if (total.skip || leftOut.size) console.log(`Left out, which counts as failed:\n${[...leftOut].map((name) => `  ${name}`).join("\n")}`);
process.exit(failed.length || total.skip || leftOut.size ? 1 : 0);
