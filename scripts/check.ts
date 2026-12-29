// What a change needs while it is worked on, in one command: the types, the tests that have to do with the changed files, and
// the breaks that are new. GitHub runs everything on three systems for each pull request, so nobody waits for that here
// (ADR 0129).
//
//   bun scripts/check.ts          checks it
//   bun scripts/check.ts --list   only says which tests those are
//
// Changed is what differs from where the branch left main, committed or not.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { breaks } from "../test/breaks";

const root = resolve(import.meta.dir, "..");

/** The files of the project that `path` takes in, and those that they take in. */
export function takenIn(path: string, imports: (path: string) => string[], seen = new Set<string>()): Set<string> {
	for (const next of imports(path))
		if (!seen.has(next)) {
			seen.add(next);
			takenIn(next, imports, seen);
		}
	return seen;
}

/** The tests that a changed file can fail: itself, one that takes it in, one that names it in its text, and those that hold a break of it. */
export function testsFor(changed: string[], tests: { path: string; text: string; takesIn: Set<string> }[], held: readonly { file: string; test: string }[]): string[] {
	const is = new Set(changed);
	const byBreak = new Set(held.filter((each) => is.has(each.file)).map((each) => each.test));
	// A test names a file by its path or the end of it: "panels/Debug.tsx", readSrc("src/view/panels/Debug.tsx").
	const ends = changed.filter((path) => !path.startsWith("test/")).map((path) => path.split("/").slice(-2).join("/"));
	const documents = changed.some((path) => path.endsWith(".md"));
	return tests
		.filter(({ path, text, takesIn }) => is.has(path) || byBreak.has(path) || changed.some((file) => takesIn.has(file)) || ends.some((end) => text.includes(end)) || (documents && /\*\.(md\b|\{md)/.test(text)))
		.map(({ path }) => path);
}

/** The most files of the running app's tests that are run here: each starts the app, and twelve take about a minute. */
export const APPS = 12;

/**
 * Which of those run here, and which are left to GitHub: the walks, and what the running app's tests have beyond the first
 * twelve. Those that were changed come first, then those that hold the most breaks of the changed files. A change of what all of
 * them stand on, test/runningApp.ts, is asked of its own tests.
 */
export function runHere(mine: string[], changed: string[], held: readonly { file: string; test: string }[]): { here: string[]; left: string[] } {
	const is = new Set(changed);
	const holds = Map.groupBy(held.filter((each) => is.has(each.file)), (each) => each.test);
	const weight = (path: string) => (is.has(path) ? Infinity : path === "test/running.harness.test.ts" ? 1e6 : (holds.get(path)?.length ?? 0));
	const apps = mine.filter((path) => path.startsWith("test/running.") && (is.has(path) || !path.startsWith("test/running.keyboard-")) && weight(path) > 0);
	const chosen = new Set(apps.toSorted((a, b) => (weight(b) === weight(a) ? 0 : weight(b) - weight(a))).slice(0, APPS));
	const here = mine.filter((path) => !path.startsWith("test/running.") || chosen.has(path));
	return { here, left: mine.filter((path) => !here.includes(path)) };
}

if (import.meta.main) {
	const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).stdout.toString();
	const base = git("merge-base", "main", "HEAD").trim();
	if (!base) throw new Error("no branch called main to compare with");
	const changed = [...new Set([...git("diff", "--name-only", "-z", base).split("\0"), ...git("ls-files", "-o", "-z", "--exclude-standard").split("\0")])].filter(Boolean);
	if (!changed.length) {
		console.log("Nothing differs from main.");
		process.exit(0);
	}
	const known = new Map<string, string[]>();
	const scan = { ts: new Bun.Transpiler({ loader: "ts" }), tsx: new Bun.Transpiler({ loader: "tsx" }) };
	const imports = (path: string) => {
		let found = known.get(path);
		if (!found) {
			found = [];
			if (/\.tsx?$/.test(path) && existsSync(join(root, path)))
				for (const { path: named } of scan[path.endsWith("x") ? "tsx" : "ts"].scanImports(readFileSync(join(root, path), "utf8"))) {
					if (!named.startsWith(".")) continue;
					const at = join(root, dirname(path), named.split("?")[0]!);
					const file = [at, `${at}.ts`, `${at}.tsx`, join(at, "index.ts")].find((each) => /\.\w+$/.test(each) && existsSync(each));
					if (file) found.push(relative(root, file).replaceAll("\\", "/"));
				}
			known.set(path, found);
		}
		return found;
	};
	const tests = readdirSync(join(root, "test"))
		.filter((name) => name.endsWith(".test.ts"))
		.map((name) => ({ path: `test/${name}`, text: readFileSync(join(root, "test", name), "utf8"), takesIn: takenIn(`test/${name}`, imports) }));
	const { here: mine, left } = runHere(testsFor(changed, tests, breaks), changed, breaks);
	if (process.argv.includes("--list")) {
		console.log(mine.join("\n"));
		process.exit(0);
	}
	const began = performance.now();
	const run = async (what: string, ...command: string[]) => {
		const from = performance.now();
		const child = Bun.spawn(command, { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		return { what, ok: code === 0, code, said: `${out}${err}`.trim(), s: Math.round((performance.now() - from) / 1000) };
	};
	const done = await Promise.all([run("types", "node", "node_modules/typescript/bin/tsc", "--noEmit", "-p", "."), mine.length ? run(`${mine.length} test files`, process.execPath, "scripts/test.ts", ...mine) : undefined]);
	// After the tests: both start the app, and a busy machine makes either of them fail for nothing.
	const planted = await run("new breaks", process.execPath, "scripts/breaks.ts", "--new");
	// 2 says that there are none.
	if (planted.code === 2) planted.ok = true;
	const all = [...done.filter((each) => each !== undefined), planted];
	for (const each of all) console.log(each.ok ? `ok      ${each.what}, ${each.s} s: ${each.said.split("\n").findLast((line) => /\d+ pass|breaks/i.test(line)) ?? "nothing to say"}` : `FAILED  ${each.what}, ${each.s} s\n${each.said.split("\n").slice(-60).join("\n")}`);
	console.log(`${all.every((each) => each.ok) ? "All of it holds" : "It does not hold"}, ${Math.round((performance.now() - began) / 1000)} s. The other tests and breaks run on GitHub${left.length ? `, ${left.length} files among them that have to do with this change` : ""}.`);
	process.exit(all.every((each) => each.ok) ? 0 : 1);
}
