// Runs of tests that a test looks at from outside: what the harness of the running app (test/runningApp.ts) does when a run is
// stopped, when something of it fails, and when two runs want the same page.
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");
/** The folders of an app and of a browser that are there: a picture of a failure stays. */
export const madeIn = (folder: string) => readdirSync(folder).filter((name) => /^ssl-studio-(running|browser)-\d+-\w+$/.test(name));
/** What is left in them, for whoever wonders which program still holds it. */
export const leftIn = (folder: string) => madeIn(folder).map((name) => `${name}: ${(readdirSync(join(folder, name), { recursive: true }) as string[]).slice(0, 12).join(", ") || "empty"}`).join("\n");
/** Until it is so, for a run of tests that is looked at from outside. */
export const until = async (what: string | (() => string), holds: () => boolean | Promise<boolean>, most: number) => {
	for (const from = Date.now(); !(await holds()); await Bun.sleep(50)) if (Date.now() - from > most) throw new Error(`Not within ${most / 1000} s: ${typeof what === "string" ? what : what()}`);
};

/** A run of tests of its own, with a folder for all that it makes: of these tests, or of a file that scripts/test.ts runs. */
export async function aRun(tests: string | { file: string }, work: (run: { folder: string; made: () => string[]; ended: Promise<{ code: number; said: string }>; kill: () => void; next: () => Promise<void> }) => Promise<void>, env: Record<string, string> = {}) {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-a-run-")));
	const write = (name: string, tests: string) => (writeFileSync(join(folder, name), `import { test } from "bun:test";\nimport { writeFileSync } from "node:fs";\nimport { inApp } from ${JSON.stringify(join(ROOT, "test", "runningApp"))};\nconst says = (what) => writeFileSync(${JSON.stringify(join(folder, "says.txt"))}, what);\n${tests}`), join(folder, name));
	const { SSL_STUDIO_BROWSER: _, ...own } = process.env;
	const surroundings = { ...own, TMPDIR: folder, TEMP: folder, TMP: folder, SSL_STUDIO_PAGES: process.env.SSL_STUDIO_PAGES || tmpdir(), AGENT: "0", CLAUDECODE: "0", REPL_ID: "0", ...env };
	const run = Bun.spawn(typeof tests === "string" ? [process.execPath, "test", write("a.test.ts", tests)] : [process.execPath, "scripts/test.ts", tests.file], {
		cwd: ROOT,
		env: surroundings,
		// A run that was lent a browser goes on for as long as somebody holds its input.
		stdin: env.SSL_STUDIO_BROWSER ? "pipe" : "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const ended = Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()]).then(([code, out, err]) => ({ code, said: `${out}${err}` }));
	/** Another run in the same surroundings, with one test that asks nothing. */
	const next = async () => {
		const { SSL_STUDIO_BROWSER: _, ...its } = surroundings as Record<string, string | undefined>;
		const other = Bun.spawn([process.execPath, "test", write("next.test.ts", `test("next", inApp({}, async () => {}));`)], { cwd: ROOT, env: its, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const [code, out, err] = await Promise.all([other.exited, new Response(other.stdout).text(), new Response(other.stderr).text()]);
		if (code) throw new Error(`The next run failed: ${out}${err}`);
	};
	try {
		await work({ folder, made: () => madeIn(folder), ended, kill: () => run.kill("SIGKILL"), next });
	} finally {
		run.kill("SIGKILL");
		await until("what the run made is gone", () => !madeIn(folder).length, 20_000).catch(() => {});
		rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
}
/** How each of its tests came out, as `one pass`. */
export const outcomes = (said: string) => [...said.matchAll(/^\((pass|fail)\) (\w+)/gm)].map(([, how, name]) => `${name} ${how}`);
