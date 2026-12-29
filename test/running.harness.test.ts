// The harness of the tests in the running app (test/runningApp.ts, ADR 0119): what it promises to the tests, and that nothing of it is
// left when a run is stopped.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "../tools/workday/browser";
import { pressEverything } from "./runningKeyboard";
import { inApp, MAC, NEW_LINE, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";
import { aRun, leftIn, madeIn, outcomes, ROOT, until } from "./runningRuns";

/** How long programs may take to come or to go. What does not end by itself is there after it too: the time says nothing of it. */
const AS_LONG_AS_IT_TAKES = 60_000;
const answers = (address: string) => fetch(address).then(() => true, () => false);
/** Where the browser of a run is spoken to. */
const browserOf = (folder: string) => {
	const file = join(folder, madeIn(folder).find((name) => name.includes("browser"))!, "DevToolsActivePort");
	const [port, path] = readFileSync(file, "utf8").split("\n");
	return { http: `http://127.0.0.1:${port}/json/version`, socket: `ws://127.0.0.1:${port}${path!.trim()}` };
};

/** Until nothing is left of a run that is over. Windows holds the folder of a process that is still there, and so tells of the language server too. */
const cleared = ({ folder, made }: { folder: string; made: () => string[] }) =>
	until(() => `the folders of the run are gone. There are:\n${leftIn(folder)}`, () => !made().length, AS_LONG_AS_IT_TAKES);

test("a run that is killed takes its app, the language server and its browser along, and what they wrote", async () => {
	await aRun(`test("waits", inApp({ files: { "Depths.ssl": "/* Depths;\\n" } }, async (app) => {
		await app.open("Depths.ssl");
		says(await app.measure("location.href"));
		await app.sees("what never comes");
	}));`, async ({ folder, made, kill, ended }) => {
		await until("the app is there", () => existsSync(join(folder, "says.txt")), 60_000);
		const app = readFileSync(join(folder, "says.txt"), "utf8");
		const browser = browserOf(folder).http;
		expect([await answers(app), await answers(browser), made().length]).toEqual([true, true, 2]);
		kill();
		await ended;
		await until("the app and the browser are gone", async () => !(await answers(app)) && !(await answers(browser)), AS_LONG_AS_IT_TAKES);
		await cleared({ folder, made });
	});
});

test("scripts/test.ts that is killed takes the tests along that it runs, and the browser that it keeps for them", async () => {
	// A file of several tests: without a word of it they would go on to the last, each in a browser of their own.
	await aRun({ file: "running.git.test" }, async ({ folder, made, kill, ended }) => {
		// With the app's host, which clears its folder. One that is only being filled goes when the next run starts.
		await until("an app and a browser are there", () => made().length === 2 && ["DevToolsActivePort", "host.err"].every((file) => made().some((name) => existsSync(join(folder, name, file)))), 60_000);
		const [those, browser] = [made(), browserOf(folder).http];
		kill();
		await ended;
		// The next test would have a folder within a moment of the first one's end.
		const others: string[] = [];
		const watch = setInterval(() => others.push(...made().filter((name) => !those.includes(name))), 20);
		await until("the browser is gone", async () => !(await answers(browser)), AS_LONG_AS_IT_TAKES);
		await Bun.sleep(1500);
		clearInterval(watch);
		expect(others).toEqual([]);
		await cleared({ folder, made });
	});
});

test("what a run has left that nobody cleared up after goes when the next one starts, and what belongs to one that goes on stays", async () => {
	await aRun(`test("one", inApp({}, async () => {}));`, async ({ folder, ended, next }) => {
		await ended;
		const over = Bun.spawn([process.execPath, "-e", ""]);
		await over.exited;
		const [left, mine] = [[`ssl-studio-browser-${over.pid}-a1B2c3`, `ssl-studio-running-${over.pid}-d4E5f6`], `ssl-studio-running-${process.pid}-g7H8i9`];
		for (const name of [...left, mine, `ssl-studio-other-${over.pid}-j1K2l3`]) mkdirSync(join(folder, name, "work"), { recursive: true }), writeFileSync(join(folder, name, "work", "a.md"), "# A\n");
		await next();
		// The browser of that next one goes a moment after it.
		const there = () => readdirSync(folder).filter((name) => /^ssl-studio-[a-z]+-\d+-/.test(name)).sort().join();
		await until(() => `only the two that stay are there, and not ${there()}`, () => there() === `ssl-studio-other-${over.pid}-j1K2l3,${mine}`, AS_LONG_AS_IT_TAKES);
		rmSync(join(folder, mine), { recursive: true });
	});
});

test("a browser that is let go takes all its programs along, and leaves nothing of what they wrote", async () => {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "ssl-studio-a-run-")));
	const helper = Bun.spawn([process.execPath, join(ROOT, "test", "runningHost.ts"), "browser"], { cwd: ROOT, env: { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
	let programs: { type: string; id: number }[] = [];
	const goOn = () => programs.filter(({ id }) => {
		try {
			return process.kill(id, 0);
		} catch {
			return false;
		}
	});
	try {
		const { value } = await helper.stdout.getReader().read();
		const socket = new WebSocket(new TextDecoder().decode(value).trim());
		await new Promise((open, no) => {
			socket.onopen = open;
			socket.onerror = () => no(new Error("The browser does not answer."));
		});
		// The one that keeps the pages' files comes a moment after the first.
		const files = () => programs.find(({ type }) => type.includes("NetworkService"));
		await until(() => `the browser has its program for files, and not only ${JSON.stringify(programs)}`, async () => {
			const said = new Promise<MessageEvent>((done) => (socket.onmessage = done));
			socket.send(JSON.stringify({ id: 1, method: "SystemInfo.getProcessInfo" }));
			programs = JSON.parse(String((await said).data)).result.processInfo;
			return !!files();
		}, AS_LONG_AS_IT_TAKES);
		// It is held up, as on a busy machine: it would outlive the first, and write after it.
		if (process.platform !== "win32") process.kill(files()!.id, "SIGSTOP");
		helper.stdin.end();
		await helper.exited;
		// Windows has cleared the folder only once nobody had it open, and the last of them may end a moment later.
		if (process.platform === "win32") await until(() => `its programs have ended, and not ${JSON.stringify(goOn())}`, () => !goOn().length, AS_LONG_AS_IT_TAKES);
		expect([goOn(), readdirSync(folder)]).toEqual([[], []]);
	} finally {
		helper.kill();
		for (const { id } of goOn()) process.kill(id, "SIGKILL");
		rmSync(folder, { recursive: true, force: true });
	}
});

test("a browser that dies fails its test at once and says so, and the next test has another", async () => {
	await aRun(`test("one", inApp({ files: { "a.md": "# A\\n" } }, async (app) => {
		await app.measure("console.error('What the page says.\\\\nIn two lines.')");
		says("there");
		await app.sees("what never comes");
	}));
	test("two", inApp({ files: { "a.md": "# A\\n" } }, (app) => app.open("a.md")));`, async ({ folder, ended }) => {
		await until("the app is there", () => existsSync(join(folder, "says.txt")), 60_000);
		const socket = new WebSocket(browserOf(folder).socket);
		await new Promise((yes) => (socket.onopen = yes));
		socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
		const { said } = await ended;
		expect(said).toContain("error: The browser of these tests has ended, and nothing more can be seen or pressed. It ended with ");
		expect(said).not.toContain("In two lines.\"");
		// Nothing was waited for until patience ran out.
		expect(said).not.toContain("Not within");
		expect([/^\(fail\) one\b/m.test(said), /^\(pass\) two\b/m.test(said)]).toEqual([true, true]);
	});
});

test("after a test that ran out of time, and where the browser that was lent has ended, the next test has one of its own", async () => {
	const two = `test("two", inApp({ files: { "b.md": "# B\\n" } }, (app) => app.open("b.md")));`;
	await aRun(`test("one", inApp({ files: { "a.md": "# A\\n" } }, (app) => app.sees("what never comes")), 7000);\n${two}`, async ({ ended }) => {
		const { said } = await ended;
		expect([outcomes(said), said.includes("this test timed out after 7000ms")]).toEqual([["one fail", "two pass"], true]);
	});
	const nobody = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
	const { port } = nobody;
	await nobody.stop(true);
	await aRun(two, async ({ ended }) => {
		const { code, said } = await ended;
		expect([outcomes(said), code]).toEqual([["two pass"], 0]);
	}, { SSL_STUDIO_BROWSER: `ws://127.0.0.1:${port}/devtools/browser/gone 0` });
});

test("a test that hangs says at what, and what stands in the window, before its time is up", async () => {
	// Its time is up as soon as the app is there, however long that took: what hangs is the first thing it asks for. The page holds
	// on to it: a promise that nobody holds is cleared away by a browser that needs the room, and that is an answer.
	await aRun(`test("one", inApp({ files: { "a.md": "# A\\n" } }, async (app) => {
		await app.measure("window.never = new Promise(() => {})");
	}));`, async ({ ended }) => {
		const { said } = await ended;
		expect(said).toMatch(/^error: The time of this test is nearly up, and it is still at measure\("window\.never = new Promise\(\(\) => \{\}\)"\)\. Its start took \d+ s\.$/m);
		expect([/^\[\d+\] button "Explorer"/m.test(said), outcomes(said)]).toEqual([true, ["one fail"]]);
	}, { SSL_STUDIO_LAST_WORD: "1" });
});

test("a path is found whichever separator the system writes, and a file that somebody holds at this moment is asked for again", inApp({ files: { "src/Rain.ssl": "/* Rain;\n" } }, async (app) => {
	const says = (path: string) => app.measure(`void Object.assign(document.body.appendChild(document.createElement("button")), { textContent: ${JSON.stringify(`It is there: ${path}`)}, style: "position: fixed; inset: 300px auto auto 300px; z-index: 999" })`);
	await says("src\\Wells\\Rain.ssl");
	await app.sees("there: src/Wells/Rain.ssl");
	await app.sees(/there: src\/Wells\/Rain\.ssl"$/m);
	// The words themselves are as the system has them, for a test that asks for its separator.
	expect(await app.look()).toContain("there: src\\Wells\\Rain.ssl");
	const refused = (code: string) => Object.assign(new Error(`${code}: the file is held`), { code });
	let asked = 0;
	const holds = (code: string) => () => {
		if (asked++) return true;
		throw refused(code);
	};
	await app.until("the file is let go of", holds("EBUSY"));
	expect(asked).toBe(2);
	asked = 0;
	expect(await app.until("a file that is not there", holds("ENOENT")).catch((why: Error) => why.message)).toBe("ENOENT: the file is held");
}));

test("without a browser on the machine the tests say what to install", async () => {
	await aRun(`test("one", inApp({}, async () => {}));`, async ({ ended }) => {
		const { code, said } = await ended;
		expect(said).toContain("error: The tests in the running app need a browser, and there is none at ");
		expect(said).toContain("Install Google Chrome, Chromium or Microsoft Edge, or name the program of one in WORKDAY_CHROME.");
		expect(code).toBe(1);
	}, { WORKDAY_CHROME: join(tmpdir(), "no-browser") });
});

test("a test whose own preparation fails says why, and leaves no folder behind", async () => {
	await aRun(`test("one", inApp({ files: { "a.md": "# A\\n" }, before: () => { throw new Error("No gauge is there"); } }, async () => {}));`, async ({ made, ended }) => {
		expect((await ended).said).toContain("error: No gauge is there");
		expect(made()).toEqual([]);
	});
});

test("each app begins with nothing remembered, and one that is opened again has all that its window kept", async () => {
	const kept = (app: RunningApp) => app.measure<string>("[localStorage.getItem('mark'), location.href].join()");
	let address = "";
	await inApp({ files: { "one.ssl": "/* one;\n" } }, async (app) => {
		await app.open("one.ssl");
		address = await app.measure<string>("(localStorage.setItem('mark', 'mine'), navigator.clipboard.writeText('mine').then(() => location.href))");
		await app.again();
		expect(await kept(app)).toBe(`mine,${address}`);
		await app.sees(/tab "one\.ssl".*selected/);
	})();
	await inApp({ files: { "two.ssl": "/* two;\n" } }, async (app) => {
		// At the same address, for which a browser keeps things.
		expect([await kept(app), await app.clipboard()]).toEqual([`,${address}`, ""]);
		await app.sees("No file open");
	})();
});

/** An app with the keys of this system, and after it one with those of a Mac. */
const onBoth = (work: (app: RunningApp) => Promise<void>) => async () => {
	for (const mac of MAC ? [true] : [false, true]) await inApp({ files: { ...WELLS, "docs/pump.md": "# The pump\n\nIt is loud at night.\n" }, git: true, mac }, work)();
};

test("the ends of a text, a word, a line and Back are the keys of this system, and of a Mac", onBoth(async (app) => {
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.toEnd();
	await app.type("/* The end;");
	await app.toStart();
	await app.byWord("right", "choose");
	await app.byWord("right", "choose");
	await app.type("/* All depths");
	await app.goTo(19, 3);
	await app.back();
	await app.sees("Line 1, column 14.");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", `${DEPTHS.replace("/* Depths", "/* All depths")}/* The end;`);
}));

// A word is not in the title: below the app the browser is that of this system, whose own key for it works here beside the Mac's.
test("in a document and in a box, too, the ends of the text are the keys of this system, and of a Mac", onBoth(async (app) => {
	await app.open("pump.md");
	await app.toEnd();
	await app.type("And on Sundays.");
	await app.click(await app.written("loud at"));
	await app.toStart();
	await app.byWord("right");
	await app.byWord("right");
	await app.type(" old");
	await app.keys("mod+s");
	await app.saved("docs/pump.md", (text) => /^# The( old pump| pump old)\n\nIt is loud at night\.\nAnd on Sundays\.\n?$/.test(text));

	// A box that is the browser's own.
	await app.keys("mod+alt+g");
	await app.click("Commit message");
	await app.type("One\ntwo three");
	await app.toStart();
	await app.type("WL-7 ");
	await app.toEnd();
	await app.byWord("left", "choose");
	await app.type("four");
	expect(await app.measure<string>("document.activeElement.value")).toBe("WL-7 One\ntwo four");
}));

test("a file is opened by its name as it is written, and by its folder where two have it", inApp({ files: { "north/rain.ssl": "/* North;\n", "south/Rain.ssl": "/* South;\n", "south/Late Rain.ssl": "/* Late;\n", "north/Snow.ssl": "/* Deep;\n", "south/Snow.ssl": "/* None;\n" } }, async (app) => {
	for (const [name, says] of [["Rain.ssl", "South"], ["south/Snow.ssl", "None"], ["north/Snow.ssl", "Deep"], ["rain.ssl", "North"], ["Late Rain.ssl", "Late"]] as const) {
		await app.open(name);
		await app.sees(`1 | /* ${says};`);
	}
}));

test("a chart takes keys as soon as the harness says that it is there, also on a slow machine", inApp({ files: { "design/Round.plan.json": JSON.stringify({
	version: 1,
	title: "Round",
	groups: [],
	nodes: [{ id: "n1", kind: "start", text: "Start" }, ...Array.from({ length: 60 }, (_, at) => ({ id: `s${at}`, kind: "step", text: `Read well ${at + 1}` }))],
	edges: Array.from({ length: 60 }, (_, at) => ({ from: at ? `s${at - 1}` : "n1", to: `s${at}` })),
}, null, 1) } }, async (app) => {
	// The chart has the keyboard while its places are still worked out, and drops every key until then.
	await (app as unknown as { browser: Browser }).browser.send("Emulation.setCPUThrottlingRate", { rate: 12 });
	await app.chart("Round.plan.json");
	await app.keys("down", "down");
	await app.sees("Read well 1, step", ".plan-live");
}));

test("keys that are pressed quickly come one after the other, and none is waited for", inApp({ files: { "a.md": "" } }, async (app) => {
	await app.open("a.md");
	await app.quickly("r", "a", "i", "n", "mod+a", "s", "enter", "t");
	await app.keys("mod+s");
	await app.saved("a.md", `s${NEW_LINE}t`);
}));

test("a walk through a part of the window that shows less than it is to show fails, and says how much there is", inApp({ files: { "a.md": "" } }, async (app) => {
	const bar = { name: "Status bar", within: ".statusbar", least: 500, open: async () => {} };
	const said = await pressEverything(app, [bar], []).then(() => "It passed.", (why: Error) => why.message);
	expect(said).toMatch(/^Status bar: there are \d+ things to press, and at least 500 are to be there\.$/);
}));

test("a test that asks git for its status leaves the index alone, which the app may be writing", inApp({ files: WELLS, git: true }, async (app) => {
	const index = join(app.folder, ".git", "index");
	// The time of a file that has not changed is all that git would have to write down.
	utimesSync(join(app.folder, "src/Wells/Depths.ssl"), new Date(), new Date(Date.now() - 86_400_000));
	const before = readFileSync(index);
	expect(app.git("status", "--porcelain")).toBe("");
	expect(readFileSync(index).equals(before)).toBe(true);
}));

test("of an event that the page throws it is said what happened, and to what", inApp({ files: { "a.md": "" } }, async (app) => {
	await app.measure(`void new Promise((_, no) => { const picture = new Image(); picture.onerror = no; picture.src = "/no-such-picture.png"; })`);
	await app.until("it is thrown", () => app.thrown.length > 0);
	const [said] = (await app.allThrown()).splice(0);
	expect(said).toStartWith("Event: error, at <img src=\"/no-such-picture.png\">, ");
	expect(said).toContain("Uncaught (in promise)");
}));

test("what fails says why: two files of one name, the line in which a file differs, and an app that has ended", async () => {
	await aRun(`test("one", inApp({ files: { "north/Rain.ssl": "", "south/Rain.ssl": "", "a.md": "# A\\n\\nOne\\nTwo\\n" } }, async (app) => {
		const why = async (work) => work.then(() => "nothing failed", (why) => why.message.split("\\n")[0]);
		const said = [await why(app.open("Rain.ssl")), await why(app.saved("a.md", "# A\\n\\nOne\\nThree\\n"))];
		app.host.kill("SIGKILL");
		says(JSON.stringify([...said, await why(app.until("what never comes", () => false, 60_000))]));
	}));`, async ({ folder, ended }) => {
		await ended;
		expect(JSON.parse(readFileSync(join(folder, "says.txt"), "utf8"))).toEqual([
			"Not within 2 s: Quick Open has 2 files Rain.ssl. It lists: north/Rain.ssl, south/Rain.ssl",
			'Not within 2 s: a.md is saved as expected. Line 4 is "Two" and should be "Three".',
			expect.stringContaining("The app's host has ended (SIGKILL), and nothing more comes."),
		]);
	}, { SSL_STUDIO_PATIENCE: "2000" });
});
