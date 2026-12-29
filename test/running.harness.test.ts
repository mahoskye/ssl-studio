// The harness of the tests in the running app (test/runningApp.ts, ADR 0119): what it promises to the tests, and that nothing of it is
// left when a run is stopped.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "../tools/workday/browser";
import { inApp, MAC, type RunningApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";
import { aRun, leftIn, madeIn, outcomes, until } from "./runningRuns";

/** How long programs may take to come or to go. What does not end by itself is there after it too: the time says nothing of it. */
const AS_LONG_AS_IT_TAKES = 60_000;
const answers = (address: string) => fetch(address).then(() => true, () => false);
/** Where the browser of a run is spoken to. */
const browserOf = (folder: string) => {
	const file = join(folder, madeIn(folder).find((name) => name.includes("browser"))!, "DevToolsActivePort");
	const [port, path] = readFileSync(file, "utf8").split("\n");
	return { http: `http://127.0.0.1:${port}/json/version`, socket: `ws://127.0.0.1:${port}${path!.trim()}` };
};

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
		// Windows holds the folder of a process that is still there, and so tells of the language server too.
		await until(() => `the app, the browser and their folders are gone. There are:\n${leftIn(folder)}`, async () => !(await answers(app)) && !(await answers(browser)) && !made().length, AS_LONG_AS_IT_TAKES);
	});
});

test("scripts/test.ts that is killed takes the tests along that it runs, and the browser that it keeps for them", async () => {
	// A file of several tests: without a word of it they would go on to the last, each in a browser of their own.
	await aRun({ file: "running.git.test" }, async ({ folder, made, kill, ended }) => {
		await until("an app and a browser are there", () => made().length === 2, 60_000);
		const those = made();
		kill();
		await ended;
		// The next test would have a folder within a moment of the first one's end.
		const others = () => made().filter((name) => !those.includes(name));
		let gone = 0;
		await until(() => `their folders are gone. There are:\n${leftIn(folder)}`, () => others().length > 0 || ((gone = made().length ? 0 : gone || Date.now()) > 0 && Date.now() - gone > 1500), AS_LONG_AS_IT_TAKES);
		expect(others()).toEqual([]);
	});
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
	await aRun(`test("one", inApp({ files: { "a.md": "# A\\n" } }, async (app) => {
		await app.open("a.md");
		await app.measure("new Promise(() => {})");
	}));`, async ({ ended }) => {
		const { said } = await ended;
		expect(said).toContain('error: The time of this test is nearly up, and it is still at measure("new Promise(() => {})").');
		expect([/^\[\d+\] tab "a\.md"/m.test(said), outcomes(said)]).toEqual([true, ["one fail"]]);
	}, { SSL_STUDIO_LAST_WORD: "20000" });
});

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
