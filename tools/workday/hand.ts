// Pieces of work that a hand does the same way each time: opening a file, giving it a text, staging, committing, pushing,
// closing a ticket. Each is made of the presses that a person makes, one after another, and the record of a day has them
// all. What a piece of work adds is what a person does without thinking: it looks before it presses, waits for what has to
// come and no longer, types nothing while a question is open, and compares what is on the disk at its end.
//
// None of them answers a question of the app. It says the question and stops; `answer` names the words it is about.
import { existsSync, readFileSync } from "node:fs";
import { basename, posix, resolve } from "node:path";

export type Front = { keyboard: string; dialogs: string[]; notices: string[] };
/** What a hand needs of whoever drives the app: a day (day.ts), or a test in the running app (test/runningApp.ts). */
export type Driver = {
	/** The folders open in the app, by the name each has there. The first is the project. */
	folders: Record<string, string>;
	keys(...combos: string[]): Promise<unknown>;
	type(text: string): Promise<unknown>;
	paste(text: string): Promise<unknown>;
	/** `beside` holds what chooses a row beside those chosen: Ctrl, or Command on a Mac, where Ctrl opens the menu. */
	click(what: string, how?: { button?: "left" | "right"; beside?: boolean }): Promise<unknown>;
	/** Over a place, `x,y`. */
	wheel(by: number, over: string): Promise<unknown>;
	look(within?: string): Promise<string>;
	front(): Promise<Front>;
	measure<T>(expression: string): Promise<T>;
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const BESIDE = { beside: true };
const RIGHT = { button: "right" as const };

/** Until something is so. What was waited for is said when it does not come. */
async function until<T>(what: string, holds: () => Promise<T | false | null | undefined | "">, most = 15_000): Promise<T> {
	for (const from = Date.now(); ; await sleep(60)) {
		const got = await holds();
		if (got) return got;
		if (Date.now() - from > most) throw new Error(`It did not come: ${what}.`);
	}
}
/** The lines of a look, with the number that each thing to press has. */
type Line = { n: string; text: string };
const linesOf = (look: string): Line[] => look.split("\n").map((text) => ({ n: /^\[(\d+)\]/.exec(text)?.[1] ?? "", text }));

/** The question or the dialog that stands in front, with its buttons. */
async function question(d: Driver): Promise<string> {
	const front = await d.front();
	if (!front.dialogs.length) return "";
	const look = await d.look("[role=dialog],[role=alertdialog],[role=menu]");
	return look.split("\n").slice(0, 24).join("\n");
}
async function free(d: Driver) {
	const open = await question(d);
	if (open) throw new Error(`Nothing was pressed: this is open in front.\n${open}`);
}

const git = (folder: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: folder }).stdout.toString().trimEnd();

/** Where a path of the workspace is: `docs/a.md` in the project, `base/docs/a.md` in another folder of that name. */
function placeOf(d: Driver, path: string): { folder: string; root: string; rel: string; full: string } {
	const [first = "", ...rest] = path.split("/");
	const names = Object.keys(d.folders);
	const folder = rest.length && first in d.folders && !existsSync(resolve(d.folders[names[0]!]!, path)) ? first : names[0]!;
	const rel = folder === first ? rest.join("/") : path;
	return { folder, root: d.folders[folder]!, rel, full: resolve(d.folders[folder]!, rel) };
}

/** Whether the file's tab is in front. A look leaves out titles that are long, as a path often is. */
const inFront = async (d: Driver, place: { full: string }) =>
	(await d.measure<string[]>("[...document.querySelectorAll('[role=tab][aria-selected=true]')].map((tab) => tab.title.split('\\n')[0])")).some((title) => title.replaceAll("\\", "/") === place.full.replaceAll("\\", "/"));

export async function open(d: Driver, path: string): Promise<string> {
	const place = placeOf(d, path);
	if (!existsSync(place.full)) throw new Error(`There is no ${path}.`);
	await free(d);
	if (await inFront(d, place)) return `${path} is in front.`;
	await d.keys("mod+p");
	await until("the box to find a file", async () => (await d.front()).keyboard.startsWith("combobox"));
	// With several folders open a row begins its path with the folder's name.
	const shown = Object.keys(d.folders).length > 1 ? `${place.folder}/${place.rel}` : place.rel;
	await d.type(shown);
	// Of files that have one name, the one in this folder. A row ends in its path, or is nothing but it.
	const row = await until(`${path} among the files found`, async () => {
		const rows = linesOf(await d.look("[role=dialog]")).filter((l) => /\boption\b/.test(l.text));
		return rows.find((l) => [` ${shown}"`, `"${shown}"`].some((end) => l.text.replaceAll("\\", "/").includes(end)));
	});
	await d.click(row.n);
	await until(`${path} in front`, () => inFront(d, place));
	return `${path} is open.`;
}

export async function run(d: Driver, words: string): Promise<string> {
	await free(d);
	await d.keys("mod+shift+p");
	await until("the command palette", async () => (await d.front()).keyboard.startsWith("combobox"));
	await d.type(words);
	const wanted = words.toLowerCase();
	let names: string[] = [];
	try {
		const row = await until(
			`the command "${words}"`,
			async () => {
				// The name of a command, without its keys and what it says of itself.
				names = await d.measure<string[]>("[...document.querySelectorAll('[role=dialog] [role=option]')].map((o) => (o.querySelector('.label') ?? o).textContent.trim())");
				const rows = linesOf(await d.look("[role=dialog]")).filter((l) => /\boption\b/.test(l.text));
				const whole = names.findIndex((name) => name.toLowerCase() === wanted);
				const begun = names.filter((name) => name.toLowerCase().startsWith(wanted));
				return rows[whole >= 0 ? whole : begun.length === 1 ? names.indexOf(begun[0]!) : -1];
			},
			4000,
		);
		await d.click(row.n);
	} catch (e) {
		await d.keys("escape");
		throw new Error(`${(e as Error).message} There are: ${names.slice(0, 6).join("; ") || "none"}.`);
	}
	return (await question(d)) || `Ran "${words}".`;
}

export async function line(d: Driver, n: number): Promise<string> {
	await d.keys("ctrl+g");
	await until("the box for the line", async () => /combobox|textbox/.test((await d.front()).keyboard));
	await d.type(String(n));
	await d.keys("enter");
	return `Line ${n}.`;
}

/** Gives a file the whole text of another, in its text view, saves it, and says whether the disk has it byte for byte. */
export async function fill(d: Driver, path: string, from: string): Promise<string> {
	const place = placeOf(d, path);
	const text = readFileSync(from, "utf8");
	const isNew = !existsSync(place.full);
	if (!isNew) await open(d, path);
	else {
		await run(d, "File: New File…");
		const box = await until("the box for the new file's name", async () => /textbox "New file in ([^"]*)"/.exec(await d.look("[role=dialog]"))?.[1]);
		const at = placeOf(d, box.replaceAll("\\", "/"));
		await d.type(posix.relative(posix.join(at.folder, at.rel || "."), posix.join(place.folder, place.rel)));
		await d.keys("enter");
		await until(`${path} in front`, () => inFront(d, place));
	}
	// Source for a document or a chart, whose Text is an outline; Text for a table, which has no Source.
	const views = linesOf(await d.look());
	const view = views.find((l) => /button "Source"/.test(l.text)) ?? views.find((l) => /button "Text"/.test(l.text));
	if (view && !/\bpressed\b/.test(view.text)) await d.click(view.n);
	const editor = await until("the text of the file", async () => linesOf(await d.look()).find((l) => /\] (code|document) editor/.test(l.text)));
	if (!/HAS THE KEYBOARD/.test(editor.text)) await d.click(editor.n);
	await until("the keyboard in the text", async () => /editor$/.test((await d.front()).keyboard));
	await d.keys("mod+a");
	await d.paste(text);
	await d.keys("mod+s");
	// A file that the app makes has the system's line ends, whichever the text has that was given.
	const lines = (text: string) => (isNew ? text.replaceAll("\r\n", "\n") : text);
	const same = () => existsSync(place.full) && lines(readFileSync(place.full, "utf8")) === lines(text);
	try {
		await until("the file as it was given", async () => same(), 5000);
	} catch {
		const open = await question(d);
		if (open) throw new Error(`${path} is not saved. This is open in front.\n${open}`);
		const [now, given] = [readFileSync(place.full, "utf8").split("\n"), text.split("\n")];
		const at = given.findIndex((l, i) => l !== now[i]);
		throw new Error(`${path} differs from ${from}${at < 0 ? " in its end" : ` in line ${at + 1}: ${JSON.stringify(now[at])} for ${JSON.stringify(given[at])}`}.`);
	}
	return `${path} has the text of ${basename(from)}.`;
}

/** Turns the wheel over the list of changes. */
async function scroll(d: Driver, by: number) {
	const at = await d.measure<string>("(() => { const r = (document.querySelector('.git-changes-body') ?? document.querySelector('aside[aria-label=\"Side panel\"]')).getBoundingClientRect(); return `${Math.round(r.left + r.width / 2)},${Math.round(r.top + r.height * 0.6)}`; })()");
	await d.wheel(by, at);
}

/** Source control in front, and the part of it that is one repository's. */
async function repository(d: Driver, name: string): Promise<() => Promise<Line[]>> {
	await d.keys("mod+alt+g");
	const panel = () => d.look('aside[aria-label="Side panel"]');
	await until("Source control", async () => (await panel()).includes("Source control"));
	return async () => {
		const all = linesOf(await panel());
		// With one repository its part has no head of its own.
		const several = all.some((l) => l.text.startsWith('== section "Source Control Repositories"'));
		const from = several ? all.findIndex((l) => l.text.startsWith(`== section "${name} repository"`)) : 0;
		if (from < 0) return [];
		const to = all.findIndex((l, i) => i > from && l.text.startsWith("== section "));
		return all.slice(from, to < 0 ? undefined : to);
	};
}

/** Stages files, or takes them back. They are chosen together and staged by the menu of the rows. */
export async function stage(d: Driver, paths: string[], back = false): Promise<string> {
	await free(d);
	const places = paths.map((path) => placeOf(d, path));
	const part = await repository(d, places[0]!.folder);
	const group = back ? "Staged Changes" : "Changes";
	// In a long list the head of a group scrolls out of sight: the rows on top belong to the last head that was seen.
	let under = "";
	const rowOf = async (rel: string) => {
		const lines = await part();
		const heads = lines.flatMap((l, at) => /button "(Merge Changes|Staged Changes|Changes)"/.exec(l.text)?.[1] ? [{ at, name: /button "([^"]+)"/.exec(l.text)![1]! }] : []);
		const own = heads.find((h) => h.name === group);
		const from = own ? own.at : under === group ? 0 : -1;
		if (heads.length) under = heads.at(-1)!.name;
		const folder = posix.dirname(rel);
		return from < 0 ? undefined : lines.slice(from).find((l) => l.text.includes(`option "${basename(rel)}${folder === "." ? "" : ` ${folder}`} `) && /option "[^"]* \S"/.test(l.text));
	};
	let last = "";
	for (const [i, place] of places.entries()) {
		let row = await rowOf(place.rel);
		for (let tries = 0; !row && tries < 25; tries++) {
			await scroll(d, tries ? 160 : -5000);
			row = await rowOf(place.rel);
		}
		if (!row) throw new Error(`${paths[i]} is not among the ${group.toLowerCase()} of ${place.folder}. Nothing was staged.`);
		await d.click(row.n, i ? BESIDE : {});
		last = place.rel;
	}
	const row = (await rowOf(last))!;
	await d.click(row.n, RIGHT);
	const item = await until("the menu of the rows", async () => linesOf(await d.look("[role=menu]")).find((l) => (back ? /menuitem "Unstage/ : /menuitem "Stage/).test(l.text)));
	await d.click(item.n);
	const { root } = places[0]!;
	const staged = () => git(root, "diff", "--cached", "--name-only").split("\n");
	await until(back ? "the files taken back" : "the files staged", async () => places.every((p) => staged().includes(p.rel) !== back));
	return `Staged in ${places[0]!.folder}: ${git(root, "diff", "--cached", "--name-status").replaceAll("\n", ", ").replaceAll("\t", " ") || "nothing"}.`;
}

/** Commits what is staged, or says what is asked first. `answer` goes on from there. */
export async function commit(d: Driver, message: string, folder = Object.keys(d.folders)[0]!): Promise<string> {
	await free(d);
	const root = d.folders[folder];
	if (!root) throw new Error(`There is no folder ${folder}. There are: ${Object.keys(d.folders).join(", ")}.`);
	const before = git(root, "rev-parse", "-q", "--verify", "HEAD");
	const part = await repository(d, folder);
	let box = (await part()).find((l) => /textbox "Commit message/.test(l.text));
	for (let tries = 0; !box && tries < 25; tries++) {
		await scroll(d, tries ? 160 : -5000);
		box = (await part()).find((l) => /textbox "Commit message/.test(l.text));
	}
	if (!box) throw new Error(`There is no box for a commit message of ${folder} in sight.`);
	await d.click(box.n);
	await d.keys("mod+a");
	await d.type(message);
	await d.keys("mod+enter");
	return committed(d, root, before);
}
async function committed(d: Driver, root: string, before: string): Promise<string> {
	return until("a commit, or a question about it", async () => {
		if (git(root, "rev-parse", "-q", "--verify", "HEAD") !== before) return `Committed: ${git(root, "log", "-1", "--format=%h %s")}. Left: ${git(root, "status", "--short").replaceAll("\n", ", ") || "nothing"}.`;
		const asked = await question(d);
		return asked && `ASKED:\n${asked}`;
	});
}

/** Presses a button of the question that is open, when the question has these words in it and no other. */
export async function answer(d: Driver, words: string, button: string): Promise<string> {
	const asked = await question(d);
	if (!asked) throw new Error("No question is open.");
	if (!asked.toLowerCase().includes(words.toLowerCase())) throw new Error(`Another question is open. Nothing was pressed.\n${asked}`);
	const row = linesOf(asked).find((l) => new RegExp(`(button|option|menuitem) "${button.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(l.text));
	if (!row) throw new Error(`The question has no "${button}".\n${asked}`);
	await d.click(row.n);
	await until("the question gone, or the next", async () => (await question(d)) !== asked);
	return (await question(d)) || `Answered "${button}".`;
}

export async function push(d: Driver, folder = Object.keys(d.folders)[0]!): Promise<string> {
	const root = d.folders[folder]!;
	await run(d, "Git: Push");
	if (/Select repository/i.test(await question(d))) {
		const row = await until(`${folder} in the list`, async () => linesOf(await d.look("[role=dialog]")).find((l) => /\boption\b/.test(l.text) && l.text.includes(`"${folder}`)));
		await d.click(row.n);
	}
	const known = new Set((await d.front()).notices);
	return until("the push, or what came of it", async () => {
		const front = await d.front();
		if (front.dialogs.length) return `ASKED:\n${await question(d)}`;
		if (git(root, "rev-list", "--count", "@{u}..HEAD") === "0") return `Pushed: ${git(root, "status", "-sb").split("\n")[0]}.`;
		const fresh = front.notices.filter((n) => !known.has(n));
		return fresh.length ? `NOT PUSHED: ${fresh.join(" ")}` : "";
	}, 40_000);
}

/** Ticks what is not ticked yet in a document, box after box with the mouse, and saves it. */
export async function tick(d: Driver, path: string): Promise<string> {
	const place = placeOf(d, path);
	await open(d, path);
	const live = linesOf(await d.look()).find((l) => /button "Live"/.test(l.text) && !/\bpressed\b/.test(l.text));
	if (live) await d.click(live.n);
	const left = () => readFileSync(place.full, "utf8").match(/^\s*[-*+] \[ \]/gm)?.length ?? 0;
	const before = left();
	// The view draws what is near the cursor: the end first, then upwards.
	await d.keys("mod+end");
	for (let done = 0, tries = 0; done < before && tries < before + 40; tries++) {
		const at = await d.measure<string>("(() => { const box = [...document.querySelectorAll('.cm-content input[type=checkbox]')].filter((e) => !e.checked && e.getClientRects().length).at(-1); if (!box) return ''; box.scrollIntoView({ block: 'center' }); const r = box.getBoundingClientRect(); return `${Math.round(r.left + r.width / 2)},${Math.round(r.top + r.height / 2)}`; })()");
		if (at) {
			await d.click(at);
			done++;
		} else await d.keys("pageup");
	}
	await d.keys("mod+s");
	await until("the document saved with every box ticked", async () => left() === 0, 5000);
	return `${before} ticked in ${path}.`;
}

/** Makes a ticket the active one and closes it, with what the app says of what is still open. */
export async function close(d: Driver, key: string): Promise<string> {
	await free(d);
	await d.keys("mod+alt+k");
	await until("the list of tickets", async () => (await d.front()).keyboard.startsWith("combobox"));
	await d.type(key);
	const row = await until(`${key} among the tickets`, async () => linesOf(await d.look("[role=dialog]")).find((l) => /\boption\b/.test(l.text) && new RegExp(`\\b${key}\\b`).test(l.text)));
	await d.click(row.n);
	await until("the list gone", async () => !(await d.front()).dialogs.length);
	await run(d, "Ticket: Close out active ticket…");
	const asked = await question(d);
	if (!asked.includes(`Close out ${key}`)) throw new Error(`This is not about ${key}. Nothing was pressed.\n${asked}`);
	const says = asked.split("\n").filter((l) => /^(Attention|All )/.test(l)).join(" ");
	return `${says} ${await answer(d, `Close out ${key}`, "Mark done only")}`.trim();
}

/** The words of a script of work, a line each: `commit "SN-1 Two words"`. A line that begins with # says something. */
export function linesOfWork(text: string): string[][] {
	return text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("#"))
		.map((l) => [...l.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(["\\])/g, "$1") : (m[2] ?? m[3]!))));
}

export const WORK: Record<string, { says: string; do: (d: Driver, args: string[]) => Promise<string> }> = {
	open: { says: "open <path>                a file, by quick open", do: (d, [path = ""]) => open(d, path) },
	run: { says: 'run "command"              a command of the palette, by its whole name', do: (d, words) => run(d, words.join(" ")) },
	line: { says: "line <number>              the cursor on that line", do: (d, [n = ""]) => line(d, Number(n)) },
	fill: { says: "fill <path> <file>         the text of a file you wrote elsewhere, into a file of the project, new or not; saved and compared", do: (d, [path = "", from = ""]) => fill(d, path, from) },
	stage: { says: "stage <path> [path …]      and unstage: files of one repository", do: (d, paths) => stage(d, paths) },
	unstage: { says: "", do: (d, paths) => stage(d, paths, true) },
	commit: { says: 'commit "message" [folder]  what is staged; says what the app asks, and presses nothing then', do: (d, [message = "", folder]) => commit(d, message, folder) },
	answer: { says: 'answer "words" "button"    presses a button of the question that is open, if it has these words', do: (d, [words = "", button = ""]) => answer(d, words, button) },
	tick: { says: "tick <document>            every box that is not ticked yet, and saves", do: (d, [path = ""]) => tick(d, path) },
	close: { says: "close <ticket>             makes it the active ticket and closes it (\"Mark done only\")", do: (d, [key = ""]) => close(d, key) },
	push: { says: "push [folder]", do: (d, [folder]) => push(d, folder) },
};
