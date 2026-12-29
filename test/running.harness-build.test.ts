// How the page of the tests in the running app is built and shared (test/runningApp.ts, ADR 0119), and how those tests take part in
// scripts/breaks.ts (ADR 0061).
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { canRefuseNewFiles, takesNoNewFile } from "./machine";
import { built } from "./runningApp";
import { aRun, madeIn, outcomes, ROOT, until } from "./runningRuns";

test("the page is the one that is released, without what Solid checks for those who write an app", async () => {
	const page = await built();
	const scripts = readdirSync(join(page, "assets")).filter((name) => name.endsWith(".js"));
	const checks = (text: string) => text.includes("STRICT_READ_UNTRACKED");
	expect(checks(readFileSync(join(ROOT, "node_modules/@solidjs/signals/dist/dev-shared.js"), "utf8"))).toBe(true);
	expect([scripts.length > 5, scripts.filter((name) => checks(readFileSync(join(page, "assets", name), "utf8")))]).toEqual([true, []]);
});

/**
 * A folder for the pages of a run that has none yet, and in place of Vite a program that is done in a moment: it gives the page
 * that is built already, once `go` is there. What `not` says it says the first time instead.
 */
async function pagesOfARun(not: string, work: (pages: { page: string; claim: string; go: () => void; builds: () => string[]; env: Record<string, string> }) => Promise<void>) {
	const real = await built();
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-a-run-")));
	const its = join(folder, "vite");
	const vite = join(its, "vite.mjs");
	mkdirSync(its);
	writeFileSync(vite, `import { appendFileSync, cpSync, existsSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--outDir") + 1], not = ${JSON.stringify(not)}, builds = ${JSON.stringify(join(its, "builds.txt"))};
if (process.argv.includes("--outDir")) {
	const first = !existsSync(builds);
	appendFileSync(builds, \`for \${process.env.NODE_ENV}\\n\`);
	if (first && not) console.error(not), process.exit(1);
	cpSync(${JSON.stringify(real)}, out, { recursive: true });
	// Nobody says "go" any more once the test has failed. Its folder is gone then.
	while (!existsSync(${JSON.stringify(join(its, "go"))})) existsSync(builds) ? await new Promise((done) => setTimeout(done, 20)) : process.exit(1);
	process.exit(0);
}`);
	try {
		await work({
			page: join(folder, basename(real)),
			claim: join(folder, `${basename(real)}.claimed`),
			go: () => writeFileSync(join(its, "go"), ""),
			builds: () => (existsSync(join(its, "builds.txt")) ? readFileSync(join(its, "builds.txt"), "utf8").trim().split("\n") : []),
			env: { SSL_STUDIO_PAGES: folder, NODE_OPTIONS: `--import=${pathToFileURL(vite)}` },
		});
	} finally {
		rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
}
const OPENS = (name: string) => `test("${name}", inApp({ files: { "a.md": "# A\\n" } }, (app) => app.open("a.md")));`;
const HOUR = 3_600_000;
const aged = (path: string, age: number) => utimesSync(path, new Date(Date.now() - age), new Date(Date.now() - age));

test("a page that did not build is built again for the next test, a name that is refused for a moment is asked for again, and what is a day old is cleared away", async () => {
	await pagesOfARun("EPERM: not now", ({ page, claim, go, builds, env }) => aRun(`${OPENS("one")}\n${OPENS("two")}`, async ({ folder, ended }) => {
		const others = { "ssl-studio-browser-Old1": 25, "ssl-studio-running-Old2": 25, "ssl-studio-running-Young": 23, "ssl-studio-other-Old3": 25 };
		for (const [name, hours] of Object.entries(others)) mkdirSync(join(folder, name)), aged(join(folder, name), hours * HOUR);
		await until("the second build is under way", () => builds().length === 2 && existsSync(claim), 60_000);
		const from = statSync(claim).mtimeMs;
		await until("the claim is touched again while it goes on", () => statSync(claim).mtimeMs > from, 10_000);
		// While the folder takes nothing new, nothing in it gets another name either.
		const allow = takesNoNewFile(join(page, ".."));
		go();
		await Bun.sleep(1000);
		const named = existsSync(page);
		allow();
		expect(named && canRefuseNewFiles).toBe(false);
		const { said } = await ended;
		expect([outcomes(said), said.includes("error: The page did not build: EPERM: not now")]).toEqual([["one fail", "two pass"], true]);
		expect(builds()).toEqual(["for production", "for production"]);
		expect([readdirSync(join(page, "assets")).length > 5, existsSync(claim), readdirSync(join(page, "..")).filter((name) => name.includes(".half-"))]).toEqual([true, false, []]);
		expect(Object.keys(others).filter((name) => existsSync(join(folder, name)))).toEqual(["ssl-studio-running-Young", "ssl-studio-other-Old3"]);
		rmSync(join(folder, "ssl-studio-running-Young"), { recursive: true });
	}, env));
});

test("a page that another run builds is waited for, and one that went silent is not", async () => {
	await pagesOfARun("", async ({ page, claim, go, builds, env }) => {
		// This process stands for the other run: it is alive.
		const claims = () => (mkdirSync(claim), writeFileSync(join(claim, "by"), String(process.pid)));
		claims();
		await aRun(OPENS("one"), async ({ folder, ended }) => {
			await Bun.sleep(1500);
			expect([builds(), madeIn(folder)]).toEqual([[], []]);
			cpSync(await built(), `${page}.half`, { recursive: true });
			renameSync(`${page}.half`, page);
			rmSync(claim, { recursive: true });
			expect([outcomes((await ended).said), builds()]).toEqual([["one pass"], []]);
		}, env);
		rmSync(page, { recursive: true });
		claims();
		aged(claim, 40_000);
		go();
		await aRun(OPENS("two"), async ({ ended }) => {
			expect([outcomes((await ended).said), builds().length, existsSync(claim)]).toEqual([["two pass"], 1, false]);
		}, env);
	});
});

type Planned = { what: string; file: string; find: string; replace: string; test: string; name: string };
/** A project of its own with scripts/breaks.ts in it, for breaks of its own. */
async function aProject(files: Record<string, string>, breaks: Planned[], work: (run: (...options: string[]) => Promise<{ code: number; lines: string[]; wrong: string }>) => Promise<void>) {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-a-run-")));
	const all = {
		...files,
		...Object.fromEntries(["breaks.ts", "testTime.ts"].map((name) => [`scripts/${name}`, readFileSync(join(ROOT, "scripts", name), "utf8")])),
		"test/breaks.ts": `export { broken } from ${JSON.stringify(join(ROOT, "test", "breaks"))};\nexport const breaks = ${JSON.stringify(breaks.map((each) => ({ task: "write", ...each })))};\n`,
	};
	try {
		for (const [path, text] of Object.entries(all)) mkdirSync(join(folder, path, ".."), { recursive: true }), writeFileSync(join(folder, path), text);
		Bun.spawnSync(["git", "init", "-q"], { cwd: folder });
		await work(async (...options) => {
			const run = Bun.spawn([process.execPath, "scripts/breaks.ts", ...options], { cwd: folder, env: { ...process.env, SSL_STUDIO_BROWSER: "", AGENT: "0", CLAUDECODE: "0", REPL_ID: "0" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
			const [out, wrong, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
			return { code, lines: out.split("\n").filter(Boolean), wrong };
		});
	} finally {
		rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
}

test("a break counts as noticed when its test fails for it, and not when the page cannot be built or the app does not come up", async () => {
	const planned = (what: string, file: string, find: string, replace: string): Planned => ({ what, file, find, replace, test: "test/running.a.test.ts", name: "the depth is told" });
	await aProject({
		"src/depth.md": "# The depth is 12.5 m\n\nMeasured in May.\n",
		"src/surroundings.json": '{ "page": {}, "app": {} }\n',
		"test/running.a.test.ts": `import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
const depth = readFileSync("src/depth.md", "utf8"), { page, app: env } = JSON.parse(readFileSync("src/surroundings.json", "utf8"));
// The page as it is comes from where it is already. One that is to fail has none yet.
process.env.SSL_STUDIO_PAGES = page.NODE_OPTIONS ? mkdtempSync(process.env.SSL_STUDIO_PAGES.split(${JSON.stringify(delimiter)})[0] + "/none-") : ${JSON.stringify(join(await built(), ".."))};
Object.assign(process.env, page);
const { inApp } = await import(${JSON.stringify(join(ROOT, "test", "runningApp"))});
test("the depth is told", inApp({ files: { "a.md": depth }, env }, async (app) => {
	await app.open("a.md");
	await app.sees("The depth is");
	expect(await app.look("main")).toContain("12.5 m");
}));
`,
	}, [
		planned("The depth is ten times too small", "src/depth.md", "12.5", "1.25"),
		planned("The month is wrong", "src/depth.md", "May", "June"),
		planned("The page is not built", "src/surroundings.json", '"page": {}', '"page": { "NODE_OPTIONS": "--no-such-option" }'),
		planned("The app does not start", "src/surroundings.json", '"app": {}', '"app": { "BUN_OPTIONS": "--preload ./nowhere.ts" }'),
	], async (run) => {
		const { code, lines } = await run();
		const said = (start: string) => lines.filter((line) => line.startsWith(start)).map((line) => line.replace(/^\w+ +write +/, "")).sort();
		expect(said("noticed")).toEqual(["The depth is ten times too small"]);
		expect(said("MISSED")).toEqual([
			"The app does not start  <- the code no longer loads, which shows nothing",
			"The month is wrong  <- the test still passes",
			"The page is not built  <- the code no longer loads, which shows nothing",
		]);
		expect([lines.at(-1), code]).toEqual(["1 of 4 breaks noticed.", 1]);
	});
});

test("the four parts of the breaks have every break once, and as many of the running app each", async () => {
	// Nine states of the code for the running app, of which the third is asked by two tests, and fourteen for the others.
	const planned = (n: number, test: string, name = "a"): Planned => ({ what: `${test} ${n}${name}`, file: "src/a.md", find: String(n), replace: "", test, name });
	const breaks = [...Array.from({ length: 14 }, (_, n) => planned(n, "test/a.test.ts")), ...Array.from({ length: 9 }, (_, n) => planned(n, "test/running.a.test.ts")), planned(2, "test/running.a.test.ts", "b")];
	await aProject({ "src/a.md": "# A\n" }, breaks, async (run) => {
		const parts = [];
		for (const part of [1, 2, 3, 4]) parts.push((await run("--list", "--part", `${part}/4`)).lines);
		expect(parts.flat().sort()).toEqual((await run("--list")).lines.sort());
		expect(parts.map((part) => [part.filter((line) => line.includes("running")).length, part.filter((line) => !line.includes("running")).length])).toEqual([[3, 4], [2, 4], [3, 3], [2, 3]]);
		expect((await run("--list", "--part=3/4")).lines).toEqual(parts[2]!);
		for (const [options, why] of [[["--parts", "3/4"], "'--parts'"], [["--part", "5/4"], '"5/4"'], [["--part"], "--part"], [["3/4"], "'3/4'"]] as const) {
			const { code, lines, wrong } = await run("--list", ...options);
			expect([code, lines, wrong.includes(why)]).toEqual([1, [], true]);
		}
	});
	const listed = (...more: string[]) => Bun.spawnSync([process.execPath, "scripts/breaks.ts", "--list", ...more], { cwd: ROOT }).stdout.toString().split("\n").filter(Boolean);
	const parts = [1, 2, 3, 4].map((part) => listed("--part", `${part}/4`));
	expect(parts.flat().sort()).toEqual(listed().sort());
	expect(parts.every((part) => part.some((line) => line.includes("(test/running.")))).toBe(true);
});
