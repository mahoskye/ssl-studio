// What the tests of Source control in the running app have in common: its rows, its message, and what git has.
import { createHash } from "node:crypto";
import type { RunningApp } from "./runningApp";

type Part = "Merge Changes" | "Staged Changes" | "Changes";

/** Whether git has exactly this at a place: `:a.md` is what is staged of it, `HEAD:a.md` what is committed. To the byte, line ends and all. */
export const has = (app: RunningApp, place: string, text: string) => app.git("rev-parse", place) === createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
/** What stands in the box for the message, "" for nothing. */
export const message = async (app: RunningApp) => (await app.look(".git-commit")).match(/textbox "Commit message"(?: \((?:= "(.*?)")?(?:, )?(?:HAS THE KEYBOARD)?\))?$/m)?.[1] ?? "";

/**
 * Until the app has nothing left to ask or to do. After each step Source control asks git at once, and again half a second
 * after git's own files have changed, and each time it draws all its rows anew: a press that is held just then does nothing.
 * Once a row stays for as long as its file is listed, a press has nothing to wait for.
 */
export async function atRest(app: RunningApp) {
	await app.measure(`void (window.git ??= (() => {
		const git = { told: true, asked: new Map(), later: new Set() }, heard = new WeakSet();
		const { setTimeout: wait, clearTimeout: drop } = window, { send } = WebSocket.prototype;
		window.setTimeout = (run, ms, ...rest) => {
			const timer = wait((...all) => (git.later.delete(timer), run(...all)), ms, ...rest);
			if (ms >= 300 && ms <= 600) git.later.add(timer);
			return timer;
		};
		window.clearTimeout = (timer) => (git.later.delete(timer), drop(timer));
		WebSocket.prototype.send = function (words) {
			const { id, method } = JSON.parse(words);
			if (/^git(Stage|StageParts|Unstage|Commit|Amend|UndoCommit)$/.test(method)) git.told = id;
			git.asked.set(id, method);
			if (!heard.has(this)) heard.add(this), this.addEventListener("message", ({ data }) => {
				const { id, event, error, result } = JSON.parse(data);
				if (event === "gitChanged" || (id === git.told && (error || result?.ok === false))) git.told = true;
				git.asked.delete(id);
			});
			return send.call(this, words);
		};
		return git;
	})())`);
	let open = "";
	await app.until(() => `nothing is under way any more. ${open}`, async () => !(open = await app.measure<string>("[git.told === true ? '' : 'Git has not told of its change.', git.asked.size ? `Not answered: ${[...git.asked.values()].join()}.` : '', git.later.size ? `Put off: ${git.later.size}.` : ''].join(' ').trim()")));
}

/** The number that `look` gives a row of Source control, by the part it is in and how it begins. */
export async function row(app: RunningApp, part: Part, name: string): Promise<string> {
	await atRest(app);
	let at: string | undefined;
	await app.until(`${name} is under ${part}`, async () => {
		let under = "";
		for (const [, head, number, says] of (await app.look("[data-panel=git]")).matchAll(/^\[(?:\d+\] button "(Merge Changes|Staged Changes|Changes)"|(\d+)\] option "([^"]*)")/gm)) {
			if (head) under = head;
			else if (under === part && says!.startsWith(name)) return (at = number), true;
		}
		return false;
	});
	return at!;
}
/** Presses a button that a row shows under the pointer. */
export async function onRow(app: RunningApp, part: Part, name: string, button: string) {
	await app.hover(await row(app, part, name));
	await app.click(button);
}
