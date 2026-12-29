// Everything that is done with git, each of it with the project changing at every place where it waits (test/gitActionsTable.ts).
import { expect, setDefaultTimeout, test } from "bun:test";
import { rounds, wrong, type End, type Run } from "./gitActionsTable";

// Some three hundred runs in each round, all short, but not on a busy machine.
setDefaultTimeout(120_000);

test("[REQ-21] whatever is done with git comes to the end that is written down for it, also when a folder comes to the project at any place where it waits", async () => {
	for (const round of rounds("comes", "beside", "within"))
		expect(await wrong(round, ({ told, said, asked, stands }, end, undisturbed) => [{ git: told, says: said, asked, stands }, { ...end, asked: undisturbed.asked, stands: undisturbed.stands }])).toEqual([]);
});

test("[REQ-21] nor is any of it done in the repository of a folder within, which has the same files and comes to the project at any place where it waits", async () => {
	for (const round of rounds("comes", "beside", "within"))
		expect(
			await wrong({ ...round, ofFiles: true }, ({ told, said, asked, stands, unnamed }, end, undisturbed) => [
				// What git only is asked, the text of a file for one, is of that repository too.
				{ git: told, says: said, asked, stands, unnamed: [...undisturbed.unnamed, ...unnamed] },
				{ ...end, asked: undisturbed.asked, stands: undisturbed.stands, unnamed: [] },
			]),
		).toEqual([]);
});

test("[REQ-21] whatever is done with git ends without another word when another project is opened at any place where it waits", async () => {
	for (const round of rounds("left", "beside")) expect(await wrong(round, ({ since, after, opened }) => [{ since, after, opened }, { since: [], after: [], opened: false }])).toEqual([]);
});

/**
 * What git has done by then is said as ever. What is still to come is not done in any repository, and that is said once,
 * with the name of the one that is gone. Nothing more is asked, nothing opened, and no file of it is called gone.
 */
const stopped = ({ told, said, after, toldSince, askedSince, opened, conflicts }: Run, end: End): [unknown, unknown] => {
	const gone = after.filter((text) => /^! .+: “ours” is not in this project any more\.$/.test(text));
	// A file that is only made for the command, and not by git, is there then, and is not shown any more.
	const over = told.length > 0 && told.length === end.git.length && (told.at(-1)!.startsWith("git") || !gone.length);
	// Of a file whose folder is gone from the window nothing is said there, unless a folder around it is still open.
	const says = end.says.filter((text) => !/changed on disk/.test(text) || said.includes(text));
	// One that was being saved is written all the same: it is where it was.
	const is = { said: over ? said : after.filter((text) => !end.says.includes(text)), done: toldSince.filter((what) => what.startsWith("git")), asked: askedSince, opened, gone: Object.values(conflicts).includes("gone") };
	return [is, { said: over ? says : [gone[0] ?? "that it is gone"], done: [], asked: [], opened: false, gone: false }];
};

test("[REQ-21] nothing is done in the repository around the one that was meant when that one is taken out of the project at any place where it waits, and it is said once", async () => {
	for (const round of rounds("goes", "within")) expect(await wrong(round, stopped)).toEqual([]);
});

test("[REQ-21] nor in the one that becomes the project's first when the first is taken out of it", async () => {
	for (const round of rounds("goes", "beside")) expect(await wrong(round, stopped)).toEqual([]);
});
