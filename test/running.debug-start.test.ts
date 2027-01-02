// The everyday task `debug` (docs/qa/README.md), in the running app: a run that is asked for before the language server
// has listed the procedures of the script. The bridge to STARLIMS is a stand-in that keeps what it was asked.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const asked: { scriptName: string; procedure: string | null }[] = [];
const bridge = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch: async (req) => {
		if (new URL(req.url).pathname === "/health") return Response.json({ ok: true, bridgeVersion: "1.0", environment: "DEV", production: false, capabilities: { runScript: true, runDataSource: true, traceReplay: true, rollback: true } });
		asked.push((await req.json()) as (typeof asked)[number]);
		return Response.json({ ok: true, elapsedMs: 12, returnValue: 12.5, output: [], traceFrames: [] });
	},
});
bridge.unref();
const setUp = { files: WELLS, settings: { debugServerUrl: `http://127.0.0.1:${bridge.port}` } };

/** From now on the server is not asked for the procedures of a script, until `window.asks()`. */
const holds = (app: RunningApp) => app.measure(`(() => {
	const send = WebSocket.prototype.send, held = [];
	WebSocket.prototype.send = function (text) { return String(text).includes("textDocument/documentSymbol") ? void held.push([this, text]) : send.call(this, text); };
	window.held = held;
	window.asks = () => { WebSocket.prototype.send = send; for (const [socket, text] of held) send.call(socket, text); };
})()`);

const isOfTheProcedure = (press: (app: RunningApp) => Promise<unknown>) => inApp(setUp, async (app) => {
	asked.length = 0;
	await app.open("AGENTS.md");
	await app.command("View: Show Run and Debug");
	await holds(app);
	await app.open("Depths.ssl");
	await app.until("the procedures are asked for", () => app.measure<boolean>("window.held.length > 0"));
	await press(app);
	// Pressed twice it is one run all the same.
	await press(app);
	await Bun.sleep(400);
	expect(asked).toEqual([]);
	await app.measure("window.asks()");
	await app.until("the script was run", () => asked.length > 0);
	await Bun.sleep(300);
	expect(asked.map(({ scriptName, procedure }) => [scriptName, procedure])).toEqual([["Wells.Depths", "DepthOf"]]);
});

test("the run button stays where it is when the procedures of a script are listed", inApp(setUp, async (app) => {
	const top = () => app.measure<number>("document.querySelector('.debug-run-btn').getBoundingClientRect().top");
	const chosen = () => app.measure<string | undefined>("document.querySelector('#debug-proc-select')?.selectedOptions[0]?.textContent");
	await app.open("AGENTS.md");
	await app.command("View: Show Run and Debug");
	await holds(app);
	await app.open("Depths.ssl");
	await app.until("the procedures are asked for", () => app.measure<boolean>("window.held.length > 0"));
	await app.until("the script is the target", () => app.measure<boolean>("document.querySelector('.debug-target-file')?.textContent === 'Depths.ssl'"));
	expect(await chosen()).toBe("Reading the procedures…");
	const before = await top();
	await app.measure("window.asks()");
	await app.until("the procedures are listed", async () => (await chosen()) === "DepthOf (L6)");
	expect(await top()).toBe(before);
}));

test("a run asked for by the button before the procedures of a script are known is one of its procedure, not of the whole script", isOfTheProcedure((app) => app.click(".debug-run-btn")));

test("a run asked for by the command before the procedures of a script are known is one of its procedure, not of the whole script", isOfTheProcedure((app) => app.command("Debug: Run / Debug current file")));

test("the command runs the first procedure of a script that has nothing outside its procedures, while Run and Debug was never open", inApp(setUp, async (app) => {
	const ran = async (count: number) => {
		await app.command("Debug: Run / Debug current file");
		await app.until("the script was run", () => asked.length === count);
	};
	asked.length = 0;
	await app.open("Depths.ssl");
	await ran(1);
	// The next script has a choice of its own, not what the one before it left.
	await app.open("Weekly.ssl");
	await ran(2);
	expect(asked.map(({ scriptName, procedure }) => [scriptName, procedure])).toEqual([["Wells.Depths", "DepthOf"], ["Reports.Weekly", "Weekly"]]);
}));

/** Code of its own under a declaration, and only declarations and comments: the first is run whole, the second begins with its first procedure. */
const CODE = ':DECLARE nTotal;\n\nnTotal := DoProc("ClearOld", {2019}) + 1;\n:RETURN nTotal;\n\n:PROCEDURE ClearOld;\n:PARAMETERS nYear;\n\t:RETURN nYear;\n:ENDPROC;\n\n:PROCEDURE Second;\n\t:RETURN 2;\n:ENDPROC;\n';
const NONE = CODE.replace('nTotal := DoProc("ClearOld", {2019}) + 1;\n:RETURN nTotal;', "/* The old levels go first;");
const both = { ...setUp, files: { ...WELLS, "src/Wells/Monthly.ssl": CODE, "src/Wells/Yearly.ssl": NONE } };
const runs = (press: (app: RunningApp) => Promise<unknown>) => async (app: RunningApp) => {
	const run = async (count: number) => {
		await press(app);
		await app.until("the script was run", () => asked.length === count);
	};
	asked.length = 0;
	await app.open("Monthly.ssl");
	await run(1);
	await app.open("Yearly.ssl");
	await run(2);
	// It gets code of its own, and what was chosen for it without a word gives way.
	await app.goTo(3);
	await app.type("nTotal := 1;");
	await app.sees("nTotal := 1;");
	await app.until("the panel has read it, where it is open", () => app.measure<boolean>(`(document.querySelector("#debug-proc-select")?.selectedOptions[0]?.textContent ?? "(Top-level script)") === "(Top-level script)"`));
	await run(3);
	expect(asked.map(({ scriptName, procedure }) => [scriptName, procedure])).toEqual([["Wells.Monthly", null], ["Wells.Yearly", "ClearOld"], ["Wells.Yearly", null]]);
};

test("the command runs a script with code outside its procedures whole, and one with only declarations there from its first procedure", inApp(both, runs((app) => app.command("Debug: Run / Debug current file"))));

test("the button runs a script with code outside its procedures whole, and one with only declarations there from its first procedure", inApp(both, async (app) => {
	await app.open("AGENTS.md");
	await app.command("View: Show Run and Debug");
	await runs((on) => on.click(".debug-run-btn"))(app);
	// A procedure that a person chooses is run all the same.
	await app.measure(`(() => { const list = document.querySelector("#debug-proc-select"); list.value = "Second"; list.dispatchEvent(new Event("change", { bubbles: true })); })()`);
	await app.click(".debug-run-btn");
	await app.until("the chosen one was run", () => asked.length === 4);
	expect(asked[3]!.procedure).toBe("Second");
}));

test("a run right behind what was typed goes by the text as it is, with Run and Debug open", inApp(both, async (app) => {
	asked.length = 0;
	await app.open("AGENTS.md");
	await app.command("View: Show Run and Debug");
	await app.open("Yearly.ssl");
	const chosen = () => app.measure<string | undefined>("document.querySelector('#debug-proc-select')?.selectedOptions[0]?.textContent");
	await app.until("its first procedure is chosen", async () => (await chosen())?.startsWith("ClearOld") === true);
	await app.goTo(3);
	await holds(app);
	await app.type("nTotal := 1;");
	await app.command("Debug: Run / Debug current file");
	await Bun.sleep(400);
	expect(asked).toEqual([]);
	await app.measure("window.asks()");
	await app.until("the script was run", () => asked.length > 0);
	expect(asked.map(({ scriptName, procedure }) => [scriptName, procedure])).toEqual([["Wells.Yearly", null]]);
}));
