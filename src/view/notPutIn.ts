// What was typed in a box and can go nowhere any more: its line is another's by now, its step is gone.
import { notify } from "./state";

/** Says so (`why`: a whole sentence), with the words themselves, to take along. */
export function sayNotPutIn(why: string, words: string) {
	const said = words.trim().replace(/\s+/g, " ");
	notify(`${why} What you typed is not in it: “${said.length > 120 ? `${said.slice(0, 120)}…` : said}”`, "error", {
		label: "Copy it",
		run: () => void import("./commands").then(({ copyText }) => copyText(words, "Copied what you had typed.")),
	});
}
