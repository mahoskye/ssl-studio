// What the tests of Source control in the running app have in common: its rows, its message, and what git has.
import { createHash } from "node:crypto";
import type { RunningApp } from "./runningApp";

type Part = "Merge Changes" | "Staged Changes" | "Changes";

/** Whether git has exactly this at a place: `:a.md` is what is staged of it, `HEAD:a.md` what is committed. To the byte, line ends and all. */
export const has = (app: RunningApp, place: string, text: string) => app.git("rev-parse", place) === createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
/** What stands in the box for the message, "" for nothing. */
export const message = async (app: RunningApp) => (await app.look(".git-commit")).match(/textbox "Commit message"(?: \((?:= "(.*?)")?(?:, )?(?:HAS THE KEYBOARD)?\))?$/m)?.[1] ?? "";

/** The number that `look` gives a row of Source control, by the part it is in and how it begins. */
export async function row(app: RunningApp, part: Part, name: string): Promise<string> {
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
/** Presses a button that a row shows under the pointer. Where the list is drawn anew under it, the row is pointed at again. */
export async function onRow(app: RunningApp, part: Part, name: string, button: string) {
	await app.until(`${name} under ${part} shows "${button}"`, async () => {
		await app.hover(await row(app, part, name));
		return (await app.look("[data-panel=git]")).includes(`button "${button}"`);
	});
	await app.click(button);
}
