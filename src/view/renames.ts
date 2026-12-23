// What follows a rename that changed several files: what is said of it, and what undoing it in one of them does.
// The editor has an undo for each file and no more, so a rename taken back where it was asked for used to stand in
// every other file: callers of a name that was gone, and a Save all still offered for them. VS Code asks whether to
// undo it in all the files, and so does this.
import type { monaco } from "./editor/monaco";
import type { Renamed } from "./lsp/session";
import { baseName } from "../shared/paths";
import { choose } from "./dialogs";
import { snapshot } from "solid-js";
import { dismiss, documents, isPathReadOnly, isUnsaved, notify, saidNow, saveAll, state } from "./state";

type Changed = {
	path: string;
	model: monaco.editor.ITextModel;
	/** The text's version (the alternative one, which an undo goes back to) without the new name, and with it. */
	was: number;
	now: number;
	/** Whether the file has the new name. */
	has: boolean;
	/** Closed, with the new name in the file on disk. One closed without saving has the name it had, and is not kept here. */
	closed: boolean;
};

const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
const all = (n: number) => (n === 2 ? "both files" : `all ${n} files`);

/**
 * Follows the files of a rename for as long as they are open. `say` says what was renamed, again when it is redone.
 * `notices` are those that stop being so when it is undone.
 */
export function followRename({ files: given, from, to }: Renamed, say: () => number[]) {
	let notices = say();
	const quoted = from ? `“${from}”` : "The old name";
	let changed = given.flatMap(({ model, was }): Changed[] => {
		const doc = [...documents.values()].find((each) => each.model === model);
		return doc ? [{ path: doc.path, model, was, now: model.getAlternativeVersionId(), has: true, closed: false }] : [];
	});
	/** Set while this puts the other files where the one at hand is: those steps are not the user's. */
	let ours = false;

	const withdraw = () => {
		for (const id of notices) dismiss(id);
		notices = [];
	};
	const tell = (...given: Parameters<typeof notify>) => {
		notify(...given);
		notices = [...notices, saidNow()];
	};
	/** Why a file cannot go the same way from here; nothing when it can, its last step being the rename, or its undoing. */
	const held = (each: Changed, back: boolean) =>
		each.closed
			? documents.has(each.path) ? "reopened since" : "closed"
			: isPathReadOnly(each.path, snapshot(state).workspace)
				? "read-only"
				: each.model.getAlternativeVersionId() === (back ? each.now : each.was) ? "" : "changed since";
	const ready = (back: boolean) => changed.filter((each) => each.has === back && !held(each, back));
	const move = (back: boolean) => {
		ours = true;
		try {
			for (const each of ready(back)) void (back ? each.model.undo() : each.model.redo());
		} finally {
			ours = false;
		}
	};

	/** Says where the name stands after an undo, with what is left to do about it. */
	const sayUndone = () => {
		withdraw();
		const back = changed.filter((each) => !each.has);
		const still = changed.filter((each) => each.has);
		// One file, which is the one at hand: the undo is plain to see there.
		if (changed.length < 2) return;
		if (!still.length) {
			const unsaved = back.some((each) => !each.closed && isUnsaved(each.path));
			return tell(`${quoted} is back in ${all(back.length)}${unsaved ? ", which are not saved yet" : ""}.`, "info", unsaved ? { label: "Save all", run: () => void saveAll() } : undefined);
		}
		const backUnsaved = back.some((each) => !each.closed && isUnsaved(each.path));
		const names = still.map((each) => [baseName(each.path), held(each, true)].filter(Boolean).join(", ")).join("; ");
		const where = back.length === 1 ? baseName(back[0]!.path) : files(back.length);
		tell(
			`${quoted} is back in ${where}${backUnsaved ? " (not saved yet)" : ""}, and ${files(still.length)} still ${still.length === 1 ? "has" : "have"} “${to}”: ${names}.`,
			"error",
			ready(true).length
				? { label: "Undo there too", run: () => (move(true), sayUndone()) }
				: { label: "Show them", run: () => showUses(to) },
		);
	};

	const undone = async (at: Changed) => {
		// Already not so, whatever is answered: and Save all would write the two halves.
		withdraw();
		const others = changed.filter((each) => each.has);
		if (!others.length) return sayUndone();
		const can = ready(true);
		if (can.length) {
			const everywhere = can.length === others.length && changed.length > 2 ? `Undo in ${all(changed.length)}` : `Undo in ${changed.length === 2 ? "both files" : files(changed.length - others.length + can.length)}`;
			const question =
				can.length === others.length
					? `Undo the rename of ${quoted} to “${to}” in the ${can.length === 1 ? "other file" : `${can.length} other files`} too?`
					: `Undo the rename of ${quoted} to “${to}” in the ${can.length === 1 ? "1 other file" : `${can.length} other files`} that can still be undone too?`;
			const answer = await choose(question, [everywhere, `Only in ${baseName(at.path)}`]);
			if (answer === everywhere) move(true);
			// Cancel calls the undo off, in this file too, where it was made before this could be asked.
			if (answer === null && !at.has && !held(at, false)) {
				ours = true;
				try {
					void at.model.redo();
				} finally {
					ours = false;
				}
				notices = [...notices, ...say()];
				return;
			}
			// Put back by hand while this was asked.
			if (!changed.some((each) => !each.has)) return;
		}
		sayUndone();
	};

	for (const each of changed) {
		const written = each.model.onDidChangeContent((e) => {
			const version = each.model.getAlternativeVersionId();
			if (e.isUndoing && each.has && version === each.was) {
				each.has = false;
				if (!ours) void undone(each);
			} else if (e.isRedoing && !each.has && version === each.now) {
				each.has = true;
				if (ours) return;
				move(false);
				withdraw();
				if (changed.every((other) => other.has)) notices = say();
				else sayUndone();
			}
		});
		const doc = documents.get(each.path)!;
		const savedBefore = doc.savedVersion;
		each.model.onWillDispose(() => {
			written.dispose();
			each.closed = true;
			// Not saved since the rename: on disk it has the old name.
			if (doc.savedVersion === savedBefore) changed = changed.filter((other) => other !== each);
		});
	}
}

/** Every place that has a name, whole, in Search: from there they are gone through, or replaced. */
export function showUses(name: string) {
	void import("./panels/Search").then(({ searchFor }) => searchFor(name, { wholeWord: true }));
}
