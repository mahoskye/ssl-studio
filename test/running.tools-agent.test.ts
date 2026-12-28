// The agent panel in the running app, with a stand-in for the agent's server: what is asked and how the answer is drawn, the
// files the agent changes with what one makes of it, a stop, and a server that says no. No model is asked anything.
import { afterAll, expect, test } from "bun:test";
import { inApp, type RunningApp, type SetUp } from "./runningApp";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

/** What the app asked in one turn, and what the stand-in may do in it: each as opencode's server says it to the app. */
/** `earlier` is how many questions the model has before this one. */
type Turn = { text: string; earlier: number; say(words: string): void; think(words: string): void; use(name: string, args: Record<string, string>): Promise<string>; stopped: Promise<void> };
/** A stand-in for opencode's server, in this process: what it answers to a question is said by the test. No model is asked. */
const agent = {
	password: "of-the-stand-in",
	answers: async (_turn: Turn): Promise<{ error?: string } | void> => {},
	asked: [] as string[],
	url: "",
};
{
	let n = 0;
	let editor: { url: string; headers: Record<string, string> } | null = null;
	const streams = new Set<ReadableStreamDefaultController>();
	const sessions = new Map<string, { messages: object[]; stop: () => void }>();
	const send = (type: string, data: object) => {
		for (const stream of streams) stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ id: `evt_${++n}`, type, created: Date.now(), data })}\n\n`));
	};
	const turn = async (sessionID: string, text: string) => {
		const session = sessions.get(sessionID)!;
		const [assistantMessageID, content] = [`msg_${++n}`, [] as { type: string; text: string }[]];
		let halted = false;
		const stopped = new Promise<void>((done) => (session.stop = () => ((halted = true), done())));
		const part = (type: "text" | "reasoning") => (words: string) => {
			const ordinal = content.push({ type, text: words }) - 1;
			for (const delta of words.match(/.{1,9}/gs)!) send(`session.${type}.delta`, { sessionID, assistantMessageID, ordinal, delta });
			send(`session.${type}.ended`, { sessionID, assistantMessageID, ordinal, text: words });
		};
		const use = async (name: string, args: Record<string, string>) => {
			const id = `call_${++n}`;
			send("session.tool.input.started", { sessionID, assistantMessageID, id, name: `editor_${name}` });
			send("session.tool.called", { sessionID, assistantMessageID, id, input: args });
			const res = await fetch(editor!.url, { method: "POST", headers: { ...editor!.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });
			const { result } = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
			send(`session.tool.${result.isError ? "failed" : "success"}`, { sessionID, assistantMessageID, id });
			return result.content.map((each) => each.text).join("\n");
		};
		send("session.execution.started", { sessionID });
		send("session.step.started", { sessionID, assistantMessageID, started: Date.now() });
		const end = await agent.answers({ text, earlier: session.messages.length / 2, say: part("text"), think: part("reasoning"), use, stopped });
		const of = { sessionID, ...(end?.error ? { error: { type: "provider.internal", message: end.error } } : {}) };
		session.messages.push({ id: `msg_${++n}`, type: "user", text }, { id: assistantMessageID, type: "assistant", content, tokens: { input: Math.ceil(text.length / 3), output: 20, cache: { read: 0, write: 0 } }, cost: 0 });
		send(`session.execution.${end?.error ? "failed" : halted ? "interrupted" : "succeeded"}`, of);
	};
	const data = (value: unknown) => Response.json({ data: value });
	const model = { id: "ollama/qwen3:14b", modelID: "qwen3:14b", providerID: "ollama", name: "Qwen3 14B", capabilities: { tools: true }, variants: [] };
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(req) {
			const { pathname } = new URL(req.url);
			if (req.headers.get("authorization") !== `Basic ${btoa(`opencode:${agent.password}`)}`) return new Response("unauthorized", { status: 401 });
			if (pathname === "/api/info") return data({ version: "2.6.7" });
			if (pathname === "/api/model") return data([model]);
			if (pathname === "/api/skill" || pathname === "/api/command") return data([]);
			if (pathname === "/api/agent") return data([{ id: "build", name: "Build", mode: "primary", hidden: false }]);
			if (pathname === "/api/mcp") return data(editor ? [{ name: "editor", status: { status: "connected" } }] : []);
			if (pathname.startsWith("/api/experimental/mcp/") && req.method === "PUT") return (editor = ((await req.json()) as any).config), data(null);
			if (pathname === "/api/location/reload") return new Response(null, { status: 204 });
			if (pathname === "/api/event") {
				let mine: ReadableStreamDefaultController;
				const body = new ReadableStream({ start: (stream) => (streams.add((mine = stream)), stream.enqueue(new TextEncoder().encode('data: {"id":"evt_0","type":"server.connected","data":{}}\n\n'))), cancel: () => void streams.delete(mine) });
				return new Response(body, { headers: { "content-type": "text/event-stream" } });
			}
			if (pathname === "/api/session") return sessions.set(`ses_${++n}`, { messages: [], stop() {} }), data({ id: `ses_${n}` });
			const [, id, what] = /^\/api\/session\/([^/]+)\/?(\w*)/.exec(pathname) ?? [];
			const session = sessions.get(id ?? "");
			if (!session) return new Response("not found", { status: 404 });
			if (what === "message") return data(session.messages.toReversed());
			if (what === "interrupt") return session.stop(), Response.json({ interrupted: true });
			if (what !== "prompt") return new Response(null, { status: 204 });
			const { text } = (await req.json()) as { text: string };
			agent.asked.push(text);
			setTimeout(() => void turn(id!, text), 10);
			return data({ id: `inb_${++n}`, sessionID: id, type: "user", payload: { text }, delivery: "queue" });
		},
	});
	agent.url = `http://127.0.0.1:${server.port}`;
	afterAll(() => server.stop(true));
}

/** The wells with the stand-in as the agent's server, and its one model, which runs on this computer. */
const wells = (more: SetUp = {}): SetUp => ({ git: true, ...more, files: { ...WELLS, ...more.files }, settings: { agentServerUrl: agent.url, agentModel: "ollama/qwen3:14b", ...more.settings }, env: { OPENCODE_SERVER_PASSWORD: agent.password } });
const panel = "aside[aria-label='Right panel']";
const ask = async (app: RunningApp, question: string) => {
	agent.asked.length = 0;
	if (!(await app.look()).includes('"Question for the agent"')) await app.click("Agent");
	await app.click("Question for the agent");
	await app.type(question);
	await app.keys("enter");
};

test("a question is sent with Enter and answered below it, and what a model writes as HTML is shown as words where it would run or ask for something", inApp(wells({ files: { ".ssl-studio/settings.json": '{ "agentServerUrl": "http://127.0.0.1:9" }' } }), async (app) => {
	// The style sheet has lines of its own: within a line its address would become a link, and it would be left out for that alone.
	agent.answers = async (turn) => {
		turn.think("It is read once.");
		await turn.use("read", { path: "src/Wells/Depths.ssl" });
		turn.say('**IsDry** tells it.\n\n<img src="https://example.test/a.png" onerror="window.bad = 1"><b onclick="window.bad = 2">bold</b><script>window.bad = 3</script><iframe src="https://example.test"></iframe><form action="https://example.test"><input name="q"></form><p style="background:url(https://example.test/b.png)">low</p>\n\n<style>body { background: url(https://example.test/c.png) }</style>\n\n![p](https://example.test/p.png) [guide](https://example.test/guide?a=1), [bad](javascript:window.bad=4), `src/Reports/Weekly.ssl:7`\n');
	};
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await ask(app, "When is a well dry?");
	await app.sees(/When is a well dry\?\nWith src\/Wells\/Depths\.ssl[^]*summary "Thoughts"\nRead Wells\/Depths\.ssl\nIsDry tells it\.\n<img src="\n[^]*bold[^]*<iframe [^]*\nlow\n/, panel);
	await app.sees(/button "Send"/, panel);
	expect(agent.asked.length).toBe(1);
	expect(agent.asked[0]!.split("THE QUESTION:")[1]).toStartWith(`\nWhen is a well dry?\n\nAbout this code from src/Wells/Depths.ssl, the whole script, lines 1-21:\n\`\`\`ssl\n${DEPTHS}`);
	expect(await app.keyboard()).toBe('textbox "Question for the agent"');
	await app.seesNo("It is read once.", panel);
	await app.click("Thoughts");
	await app.sees("It is read once.", panel);
	const drawn = `document.querySelector("${panel}")`;
	expect(await app.measure(`[window.bad ?? 0, ...["img", "script", "iframe", "form[action]", "[onclick]", "[onerror]", "style", "[style*=url]"].map((each) => ${drawn}.querySelectorAll(each).length), performance.getEntriesByType("resource").filter((each) => each.name.includes("example.test")).length]`)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	// The addresses that stand in the HTML are words there, and a link as any other address is. Nobody is asked for them.
	const links = await app.measure<[string, string | null][]>(`[...${drawn}.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])`);
	expect(links.filter(([words, href]) => words !== href && !words.startsWith("https://"))).toEqual([["Picture: p", "https://example.test/p.png"], ["guide", "https://example.test/guide?a=1"], ["bad", null], ["src/Reports/Weekly.ssl:7", "file-ref://src%2FReports%2FWeekly.ssl%3A7"]]);
	// A link that leaves is opened beside the app, which stays where it is.
	await app.measure("void (window.open = (url) => ((window.went = String(url)), null))");
	await app.click("guide");
	await app.click("src/Reports/Weekly.ssl:7");
	await app.sees(/tab "Weekly.ssl".*selected/);
	await app.sees("Line 7, column 1");
	expect(await app.measure("[window.bad ?? 0, window.went, location.pathname]")).toEqual([0, "https://example.test/guide?a=1", "/"]);
	expect(app.git("status", "--porcelain")).toBe("");
}));

test("what the agent changes is marked in the file, Undo takes back that alone and leaves what one typed, and Keep leaves it", inApp(wells(), async (app) => {
	agent.answers = async (turn) => {
		await turn.use("edit", { path: "src/Wells/Depths.ssl", old_text: ':DEFAULT sWell, "";', new_text: ':DEFAULT sWell, "W-01";\n:DEFAULT nOld, 0;' });
		await turn.use("edit", { path: "src/Reports/Weekly.ssl", old_text: "\taLines := {};", new_text: "\taLines := {};\n\t/* One line for each well;" });
		await turn.use("edit", { path: "schema/seed.sql", old_text: "'Quarry', 8.1", new_text: "'Quarry', 8.3" });
		await turn.use("create", { path: "src/Rivers/Gauge.ssl", text: ":RETURN 1;\n" });
		turn.say("The wells have a default now.");
	};
	/** The numbers of the lines that are marked. The marks are in no words of the screen. */
	const marked = () => app.measure<string>(`(() => { const top = (each) => Math.round(each.getBoundingClientRect().top), numbers = new Map([...document.querySelectorAll(".margin-view-overlays .line-numbers")].map((each) => [top(each), each.textContent])); return [...document.querySelectorAll(".agent-changed-line")].map((each) => numbers.get(top(each))).join(); })()`);
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await app.toEnd();
	await app.type("/* Read in May;");
	await ask(app, "Give it a default");
	await app.sees("The wells have a default now.", panel);
	await app.sees(/summary "Changed 3 files, created 1 \+5 −2"\n[^]*4 files changed\n\+5 −2\n[^]*"Depths\.ssl src\/Wells".*\n\+2 −1\n[^]*"Weekly\.ssl src\/Reports".*\n\+1 −0\n[^]*"seed\.sql schema".*\n\+1 −1\n[^]*"Gauge\.ssl src\/Rivers".*\nnew\n\+1 −0\n/, panel);
	await app.sees(/tab "Gauge.ssl".*selected/);
	const listed = REPORT.replace("aLines := {};\n", "aLines := {};\n\t/* One line for each well;\n");
	const seed = WELLS["schema/seed.sql"]!.replace("8.1", "8.3");
	expect(["src/Wells/Depths.ssl", "src/Reports/Weekly.ssl", "schema/seed.sql", "src/Rivers/Gauge.ssl"].map((path) => app.disk(path))).toEqual([DEPTHS, listed, seed, ":RETURN 1;\n"]);
	await app.open("Depths.ssl");
	await app.sees(/8 \| :DEFAULT sWell, "W-01";\n *9 \| :DEFAULT nOld, 0;/);
	await app.until("the two lines are marked, and no other", async () => (await marked()) === "8,9");
	await app.click(".monaco-editor .view-lines");
	await app.toEnd();
	await app.type("\n/* And in June;");
	await app.click("Undo the change in src/Wells/Depths.ssl");
	await app.seesNo("nOld", ".monaco-editor");
	expect(await marked()).toBe("");
	await app.sees(/tab "Depths.ssl, unsaved changes"/);
	await app.sees("The agent's change is out of Depths.ssl, and what you typed there stays.");
	// The change in this one was saved: with Undo the file on the disk is as it was, too.
	await app.click("Undo the change in src/Reports/Weekly.ssl");
	await app.saved("src/Reports/Weekly.ssl", REPORT);
	await app.click("Keep the change in schema/seed.sql");
	await app.click("Keep the change in src/Rivers/Gauge.ssl");
	await app.seesNo("Files the agent changed");
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", `${DEPTHS}/* Read in May;\n/* And in June;`);
	expect(app.git("status", "--porcelain", "-uall")).toBe(" M schema/seed.sql\n M src/Wells/Depths.ssl\n?? src/Rivers/Gauge.ssl");
	expect([app.disk("schema/seed.sql"), app.disk("src/Rivers/Gauge.ssl")]).toEqual([seed, ":RETURN 1;\n"]);
}));

const LEVEL = ":PROCEDURE Level;\n:PARAMETERS nLevel, nZero;\n\n:IF nLevel < 0;\n\tnLevel := 0;\n:ENDIF;\n\nnZero := 2;\nnLevel := nLevel - nZero;\nnLevel := nLevel * 10;\n\n:RETURN nLevel;\n:ENDPROC;\n";

test("a line that one types while the agent works is not taken away by it, though it reads as one that was there, and it may change the rest", inApp(wells({ files: { "src/Rivers/Level.ssl": LEVEL } }), async (app) => {
	let typed = () => {};
	const waits = new Promise<void>((done) => (typed = done));
	const answers: string[] = [];
	agent.answers = async (turn) => {
		await turn.use("read", { path: "src/Rivers/Level.ssl" });
		turn.say("I have read it.");
		await waits;
		answers.push(await turn.use("edit", { path: "src/Rivers/Level.ssl", old_text: ":ENDIF;\n", new_text: "" }));
		answers.push(await turn.use("edit", { path: "src/Rivers/Level.ssl", old_text: "nZero := 2;", new_text: "nZero := 3;" }));
		turn.say("The zero is 3 now.");
	};
	await app.open("Level.ssl");
	await app.sees("PROCEDURE Level");
	await ask(app, "The zero of the gauge is 3");
	await app.sees("I have read it.", panel);
	await app.click(".monaco-editor .view-lines");
	await app.goTo(4);
	await app.keys("shift+down", "shift+down", "shift+down", "shift+down", "delete");
	await app.goTo(6);
	await app.keys("end", "enter");
	await app.type(":IF nLevel > 9;\n:RETURN 9;\n:ENDIF;");
	typed();
	await app.sees("The zero is 3 now.", panel);
	expect(answers[0]).toStartWith("Not changed: the user has been at these lines while you work, and they stay as the user has them.\nYour edit takes away what the user wrote:\n  :ENDIF;\n");
	expect(answers[1]).toStartWith("Changed src/Rivers/Level.ssl.");
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+s");
	await app.saved("src/Rivers/Level.ssl", ":PROCEDURE Level;\n:PARAMETERS nLevel, nZero;\n\nnZero := 3;\nnLevel := nLevel - nZero;\nnLevel := nLevel * 10;\n:IF nLevel > 9;\n\t:RETURN 9;\n:ENDIF;\n\n:RETURN nLevel;\n:ENDPROC;\n");
}));

test("Stop ends the answer at once and what waited to be asked is back in the box, and a server that is away is said so without the key in its words", inApp(wells(), async (app) => {
	agent.answers = async (turn) => {
		turn.say("Let me look at every script.");
		await turn.stopped;
	};
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await ask(app, "Is it right?");
	await app.sees("Let me look at every script.", panel);
	await app.type("And the gauges?");
	await app.keys("enter");
	await app.sees("Next: And the gauges?", panel);
	await app.click("Stop");
	await app.sees(/Stopped by you[^]*textbox "Question for the agent" \(= "And the gauges\?"[^]*Not sent, because the reply before it was stopped or failed\.[^]*button "Send"/, panel);
	expect(agent.asked.length).toBe(1);

	agent.answers = async () => ({ error: "Cannot connect to host models.example.test:8006, key sk-1234567890abcdefghijklmnop" });
	await app.click("Send");
	await app.sees(/And the gauges\?\n[^]*The agent could not answer\nThe model's server cannot be reached\. Start it, or choose another model; what was said is in Output\.\n/, panel);
	await app.click("OUTPUT");
	await app.sees("Cannot connect to host models.example.test:8006", "section[aria-label='Bottom panel']");
	await app.seesNo("sk-1234567890");

	agent.answers = async (turn) => turn.say("Both are right.");
	await ask(app, "Once more?");
	await app.sees(/Once more\?\n[^]*Both are right\.\n/, panel);
	expect(agent.asked.length).toBe(1);
	expect(app.git("status", "--porcelain")).toBe("");
}));

test("an agent that goes round in circles is ended by the app and asked for its closing words, and the button is Stop again while it says them", inApp(wells(), async (app) => {
	let said = () => {};
	const enough = new Promise<void>((done) => (said = done));
	const found: string[] = [];
	agent.answers = async (turn) => {
		if (agent.asked.length > 1) {
			turn.say("The wells are read in ");
			await enough;
			return turn.say("one script.");
		}
		let ended = false;
		void turn.stopped.then(() => (ended = true));
		while (!ended && found.length < 8) found.push(await turn.use("search", { text: "WELLS" }));
		// At the eighth the app has had enough. That takes a moment to get here.
		await turn.stopped;
	};
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await ask(app, "Where are the wells read?");
	await app.sees(/Where are the wells read\?\n[^]*summary "Searched 5 times"\nThe wells are read in\n[^]*button "Stop"/, panel);
	await app.seesNo("Stopping…", panel);
	said();
	await app.sees(/The wells are read in one script\.\n[^]*button "Send"/, panel);
	// It has the answer twice, is told twice more that it has it, and from the fifth time on nothing is looked up.
	const ENOUGH = "Nothing more is looked up in this turn: you have been asking for what you were told already.";
	expect(found[0]).toContain("src/Wells/Depths.ssl:10: ");
	expect(found.map((answer) => answer.replace(found[0]!, "The same").replace(/\. .*/s, "."))).toEqual(["The same", "The same\n\n(You asked this before and nothing has changed since.", "You have asked this three times, and the answer stands above.", "You have asked this 4 times, and the answer stands above.", ENOUGH, ENOUGH, ENOUGH, ENOUGH]);
	expect(agent.asked.length).toBe(2);
	expect(agent.asked[1]).toStartWith("Stop here. Call no tool: none answers any more.");
	expect(app.git("status", "--porcelain")).toBe("");
}));

test("a ticket that a question names is sent with it once and is left out of a new conversation, and the next morning both conversations are there", inApp(wells({ files: { "docs/tickets/WL-9.md": WELLS["docs/tickets/WL-7.md"]!.replaceAll("WL-7", "WL-9").replaceAll("The weekly list names every well", "The gauges have a list") } }), async (app) => {
	agent.answers = async (turn) => turn.say(`Earlier questions: ${turn.earlier}.`);
	const tickets = () => [...agent.asked.at(-1)!.matchAll(/^TICKET (\S+: .+)$/gm)].map((each) => each[1]);
	/** Asks, and sees that the model has so many earlier questions with it. */
	const asks = async (question: string, earlier: number) => {
		await ask(app, question);
		await app.sees(new RegExp(`${question.replace("?", "\\?")}\\n[^]*Earlier questions: ${earlier}\\.\\n[^]*button "Send"`), panel);
	};
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	await asks("What is open in WL-9?", 0);
	expect(tickets()).toEqual(["WL-9: The gauges have a list (in progress)"]);
	await asks("And after that?", 1);
	// The conversation has it already.
	expect(tickets()).toEqual([]);
	await app.sees('button "Leave out WL-9"', panel);
	await app.click("New conversation");
	await app.seesNo("WL-9", panel);
	await asks("What is it for?", 0);
	expect(tickets()).toEqual([]);

	await app.again();
	await app.click("Conversation history");
	await app.click(await app.in("body", "What is open in WL-9?"));
	await app.sees(/What is open in WL-9\?\n[^]*And after that\?\n[^]*A new session starts here/, panel);
	await app.seesNo("What is it for?", panel);
	await asks("Is WL-9 done?", 0);
	expect(tickets()).toEqual(["WL-9: The gauges have a list (in progress)"]);
	await app.click("Conversation history");
	await app.click(await app.in("body", "What is it for?"));
	await asks("And now?", 0);
	expect(tickets()).toEqual([]);
	await app.seesNo("WL-9", panel);
	await app.sees(/What is it for\?\n[^]*And now\?\n/, panel);
}));

/** Everything a reply may hold when it is drawn: elements by name, and their attributes. All else is a hole. */
const KEPT_IN_A_REPLY = {
	elements: ["a", "b", "blockquote", "br", "code", "del", "details", "div", "em", "h2", "hr", "i", "li", "ol", "map", "option", "p", "pre", "span", "strong", "summary", "table", "tbody", "td", "template", "th", "thead", "tr", "u", "ul", "wbr"],
	attributes: ["align", "aria-label", "class", "href", "open", "role", "title"],
	addresses: /^(?:https?:\/\/[^/\\]|mailto:|ticket:|wiki:|file-ref:\/\/|#|(?![a-z][a-z0-9+.-]*:|[/\\]{2}))/i,
	classes: /^(?:language-[\w+#.-]+|task-box(?: checked)?|short)$/,
};

test("what a model writes as HTML, or puts together from Markdown and HTML, is drawn as words: nothing in it runs, asks for anything, takes input or looks like the app", inApp(wells(), async (app) => {
	const parts = [
		"Level **one**.",
		// Code that would run.
		"<script>window.bad = 'script'</script><script src=\"https://example.test/s.js\"></script>",
		"<b onclick=\"window.bad = 'click'\" onpointerover=\"window.bad = 'over'\">Level two</b>",
		"<details open ontoggle=\"window.bad = 'toggle'\"><summary>Level three</summary>dry</details>",
		"<svg onload=\"window.bad = 'svg'\"><image href=\"https://example.test/svg.png\"/><animate onbegin=\"window.bad = 'begin'\" attributeName=x dur=1s /><style>@import url(https://example.test/svg.css);</style><a href=\"javascript:window.bad='svga'\"><text>drawn</text></a></svg>",
		"<template><img src=\"https://example.test/template.png\"></template><custom-gauge onclick=\"window.bad = 'custom'\">Level four</custom-gauge>",
		// What asks somebody else for something as soon as it is there.
		"<style>@import \"https://example.test/a.css\"; .panel-title { background: url(https://example.test/b.png) }</style>",
		"<p style=\"background: url(https://example.test/c.png)\">Level five</p>",
		"<table background=\"https://example.test/d.png\"><tr><td background=\"https://example.test/e.png\">Level six</td></tr></table>",
		"<img src=\"https://example.test/f.png\"><picture><source srcset=\"https://example.test/g.png\"><img src=\"https://example.test/h.png\"></picture><video poster=\"https://example.test/i.png\" src=\"https://example.test/i.mp4\"></video><audio src=\"https://example.test/j.mp3\"></audio>",
		"<iframe src=\"https://example.test/k\"></iframe><object data=\"https://example.test/l\"></object><embed src=\"https://example.test/m\"><link rel=stylesheet href=\"https://example.test/n.css\">",
		"![gauge](https://example.test/p.png) ![gauge][far] <input type=image src=\"https://example.test/q.png\">",
		"[far]: https://example.test/r.png",
		// What takes something from the reader, or looks like the app's own.
		"<form action=\"https://example.test/t\"><input name=q value=1 autofocus><textarea>x</textarea><select><option>y</option></select><button formaction=\"https://example.test/u\">Sign in</button></form>",
		"<div class=\"overlay\" id=\"app\" name=\"app\"><div class=\"dialog\" role=\"dialog\" popover data-ticket=\"WL-7\" data-tag=\"wells\">Level seven</div></div><dialog open>Your key, please</dialog>",
		"<a href=\"https://example.test/ab\" accesskey=\"s\" contenteditable>Level ten</a> <p role=\"alert\" aria-live=\"assertive\">Your session has ended</p>",
		// Links that lead somewhere else than a page or a file.
		"[a1](javascript:window.bad='md') [a2](JaVaScRiPt&colon;window.bad='colon') [a3](data:text/html,<script>window.bad='data'</script>) [a4](ms-msdt:/id%20PCWDiagnostic) [a5](search-ms:query=x) [a6](//example.test/v) [a7](file:///etc/hosts)",
		"<a href=\"&#106;avascript:window.bad='entity'\">b1</a> <a href=\"java\nscript:window.bad='line'\">b2</a> <a href=\"\\\\example.test\\share\">b3</a> <a href=\"https://example.test/w\" ping=\"https://example.test/ping\" target=\"_top\" style=\"position:fixed;inset:0\">b4</a> <a href=\"vbscript:x\">b5</a> <area href=\"javascript:x\"><map name=m></map>",
		// Put together from both: neither is wrong by itself.
		"[c1](https://example.test/\"onmouseover=\"window.bad='quote') [c2](https://example.test/x \"t\\\" onmouseover=\\\"window.bad='title'\") `<img src=x onerror=window.bad='code'>` **<img src=x onerror=\"window.bad='bold'\">**",
		"<a title=\"`<img src=x onerror=window.bad='tick'>`\">c3</a> <im**g src=x onerror=window.bad='split'**> [<img src=\"https://example.test/y.png\" onerror=\"window.bad='link'\">](https://example.test/z)",
		"| Well | Level |\n| --- | --- |\n| W-01 <img src=x onerror=window.bad='cell'> | 4 <svg/onload=window.bad='cell2'> |",
		"```ssl\"onmouseover=\"window.bad='fence'\n<script>window.bad = 'fenced'</script>\n```",
		// What a good reply has stays.
		"[guide](https://example.test/guide) and `src/Reports/Weekly.ssl:7`",
		"- [x] read\n- [ ] measured",
		"```ssl\nnLevel := 4;\n```",
		// Cut off in the middle of a tag, as an answer is while it comes.
		"Level eight <img src=\"https://example.test/cut.png\" onerror=\"window.bad = 'cut'\"",
	];
	// Each of these leaves something open, and what follows it in the same reply would be part of that.
	const open = [
		"<math><mtext><table><mglyph><style><!--</style><img title=\"--&gt;&lt;img src=x onerror=window.bad='math'&gt;\">",
		"<noscript><p title=\"</noscript><img src=x onerror=window.bad='noscript'>\"></noscript>",
		"Level nine <!-- <img src=x onerror=window.bad='comment'> --!><img src=x onerror=window.bad='comment2'>",
		"<a href=\"https://example.test/aa\" title=\"<select><img src=x onerror=window.bad='select'>",
		// Last: a page that is led away by it answers nothing more.
		"Level eleven <meta http-equiv=refresh content=\"0;url=https://example.test/o\"><base href=\"https://example.test/\">",
	];
	const replies = [parts.join("\n\n"), ...open];
	agent.answers = async (turn) => turn.say(replies[turn.earlier]!);
	await app.open("Depths.ssl");
	await app.sees("Depths of the water");
	const look = () => app.measure<{ elements: string[]; attributes: string[]; addresses: [string, string][]; classes: string[]; roles: string[]; words: string }>(`(() => {
		const replies = [...document.querySelectorAll("${panel} .entry.agent > .md")];
		const all = replies.flatMap((reply) => [...reply.querySelectorAll("*")]);
		const each = (name) => [...new Set(all.map((el) => el.getAttribute(name)).filter((said) => said !== null))].sort();
		return {
			elements: [...new Set(all.map((el) => el.localName))].sort(),
			attributes: [...new Set(all.flatMap((el) => el.getAttributeNames()))].sort(),
			addresses: all.filter((el) => el.localName === "a").map((a) => [a.textContent, a.getAttribute("href") ?? ""]),
			classes: each("class"),
			roles: each("role"),
			words: replies.map((reply) => reply.textContent).join("\\n"),
		};
	})()`);
	for (const n of replies.keys()) {
		await ask(app, `Is well ${n} dry?`);
		await app.until(`reply ${n} is drawn`, async () => (await app.measure<number>(`document.querySelectorAll("${panel} .entry.agent:not(.streaming) > .md").length`)) === n + 1 && (await app.look(panel)).includes('button "Send"'));
		// Everything in it is something it may hold.
		const held = await look();
		expect(held.elements.filter((name) => !KEPT_IN_A_REPLY.elements.includes(name))).toEqual([]);
		expect(held.attributes.filter((name) => !KEPT_IN_A_REPLY.attributes.includes(name))).toEqual([]);
		expect(held.addresses.filter(([, href]) => href && !KEPT_IN_A_REPLY.addresses.test(href))).toEqual([]);
		expect(held.classes.filter((name) => !KEPT_IN_A_REPLY.classes.test(name))).toEqual([]);
	}
	const drawn = await look();
	expect(drawn.roles).toEqual(["img"]);
	// And the words, the good links, the boxes and the code of it are there.
	for (const word of ["one", "two", "three", "four", "five", "six", "seven", "eight", "ten", "eleven"]) expect(drawn.words).toContain(`Level ${word}`);
	expect(drawn.addresses).toContainEqual(["guide", "https://example.test/guide"]);
	expect(drawn.addresses).toContainEqual(["src/Reports/Weekly.ssl:7", "file-ref://src%2FReports%2FWeekly.ssl%3A7"]);
	expect(drawn.classes).toEqual(["language-ssl", "short", "task-box", "task-box checked"]);
	// Each thing in it is passed over and pressed: nothing runs, nothing was asked for, and the app stays where it is.
	expect(await app.measure(`(async () => {
		window.open = () => null;
		for (const el of document.querySelectorAll("${panel} .entry.agent > .md *")) for (const kind of ["pointerover", "mouseover", "mousemove", "click"]) el.dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true }));
		await new Promise((done) => setTimeout(done, 300));
		return [window.bad ?? "nothing", performance.getEntriesByType("resource").filter((each) => each.name.includes("example.test") || /\\/x$/.test(each.name)).map((each) => each.name), location.pathname];
	})()`)).toEqual(["nothing", [], "/"]);
}));
