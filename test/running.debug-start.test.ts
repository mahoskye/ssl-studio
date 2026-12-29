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
