// What follows a rename that changed several files: what is said of it, and what undoing it in one of them does.
// The editor has an undo for each file and no more, so a rename taken back where it was asked for used to stand in
// every other file: callers of a name that was gone, and a Save all still offered for them. VS Code asks whether to
// undo it in all the files, and so does this.
import type { monaco } from "./editor/monaco";
import type { Renamed } from "./lsp/session";
import { begunNames, callsLeft, CODE_FILE, scriptCallName, type Moved } from "../shared/callPath";
import { baseName, isInside } from "../shared/paths";
import { namesSaid } from "../shared/gitStatus";
import { SEARCH_LIMIT, searchPattern } from "../shared/searchPattern";
import { backend } from "./backend";
import { choose } from "./dialogs";
import { sslCommentSpans } from "./editor/textmate";
import { snapshot } from "solid-js";
import { session } from "./lsp/session";
import { applyText, canonical, dismiss, documents, isPathReadOnly, isUnsaved, notify, openFile, relativeInWorkspace, saidNow, saveAll, state, workspaceResetEpoch } from "./state";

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

/** A name as a word of its own, in whatever case; in its own case where only the case was changed. */
const wholeWord = (name: string, to = "") => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`, to.toLowerCase() === name.toLowerCase() ? "" : "i");

/** How many comment lines of a script have a name in them. Which text is a comment is the grammar's to say (ADR 0003). */
export function inComments(text: string, name: string, grammar?: Parameters<typeof sslCommentSpans>[1], to = ""): number {
	if (!text.toLowerCase().includes(name.toLowerCase())) return 0;
	const lines = text.split(/\r?\n/);
	const spans = sslCommentSpans(lines, grammar) ?? [];
	const word = wholeWord(name, to);
	return lines.filter((line, i) => (spans[i] ?? []).some((span) => word.test(line.slice(span.from, span.to)))).length;
}

/** Fields of a plan that hold the format's own marks, not words of anyone's: what a step is, and which it leads to. */
const PLAN_MARKS = new Set(["id", "kind", "from", "to", "group", "node", "nodes", "result", "at", "planHash"]);

/** What a plan says in words, each text by itself: in the file they stand between names and signs that are the format's. */
export function planWords(path: string, text: string): string[] {
	if (!/\.json$/i.test(path)) return [text];
	const words: string[] = [];
	const read = (value: unknown, field: string) => {
		if (typeof value === "string") {
			if (!PLAN_MARKS.has(field)) words.push(value);
		} else if (Array.isArray(value)) for (const each of value) read(each, field);
		else if (value && typeof value === "object") for (const [key, each] of Object.entries(value)) read(each, key);
	};
	try {
		read(JSON.parse(text), "");
	} catch {
		return [text];
	}
	return words;
}

/** The plans that name both one of the scripts and the name: a plan of another script can use the same one for its own. */
async function plansNaming(name: string, to: string | undefined, scripts: readonly string[]): Promise<string[]> {
	const plans = ((await backend.files()) ?? []).filter((path) => /\.plan\.(?:json|md)$/i.test(path));
	const stems = scripts.map((script) => baseName(script).replace(/\.[^.]+$/, "").toLowerCase());
	const naming = await Promise.all(
		plans.map(async (path) => {
			const text = documents.get(path)?.model.getValue() ?? (await backend.read(path).then((file) => file.text, () => ""));
			const written = text.toLowerCase();
			return planWords(path, text).some((words) => wholeWord(name, to).test(words)) && stems.some((stem) => written.includes(stem)) ? [path] : [];
		}),
	);
	return naming.flat();
}

const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
const all = (n: number) => (n === 2 ? "both files" : `all ${n} files`);

/**
 * Follows the files of a rename for as long as they are open. `say` says what was renamed, again when it is redone.
 * `notices` are those that stop being so when it is undone.
 */
export function followRename({ files: given, from, to, said }: Renamed, say: () => number[]) {
	let notices = say();
	const quoted = from ? `“${from}”` : "The old name";
	let changed = given.flatMap(({ model, was }): Changed[] => {
		const doc = [...documents.values()].find((each) => each.model === model);
		return doc ? [{ path: doc.path, model, was, now: model.getAlternativeVersionId(), has: true, closed: false }] : [];
	});
	/** Set while this puts the other files where the one at hand is: those steps are not the user's. */
	let ours = false;

	/** The name where no rename goes: comments of the files it changed, and the plans of those scripts. */
	const sayWritten = async () => {
		if (!from) return;
		const at = changed.map((each) => ({ path: each.path, version: each.model.getAlternativeVersionId() }));
		const comments = changed.reduce((sum, each) => sum + inComments(each.model.getValue(), from, undefined, to), 0);
		const plans = await plansNaming(from, to, changed.map((each) => each.path)).catch(() => []);
		// Undone, or written in, while the plans were read.
		if (!changed.length || !changed.every((each, i) => each.has && each.path === at[i]?.path && !each.model.isDisposed() && each.model.getAlternativeVersionId() === at[i]?.version)) return;
		const where = [comments ? `${comments} comment${comments === 1 ? "" : "s"}` : "", ...plans.map((path) => baseName(path))].filter(Boolean);
		if (!where.length) return;
		tell(`${quoted} is still written in ${where.length > 1 ? `${where.slice(0, -1).join(", ")} and ${where.at(-1)}` : where[0]}.`, "info", { label: "Show", run: () => showUses(from) });
	};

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
			const text = `${quoted} is back in ${all(back.length)}${unsaved ? ", which are not saved yet" : ""}.`;
			if (!unsaved) return tell(text);
			const waiting = back.filter((each) => !each.closed && isUnsaved(each.path)).map((each) => each.path);
			// As they are saved it says how many are left, and goes with the last.
			const now = () => {
				const count = waiting.filter((path) => state.dirty[path]).length;
				return !count ? null : count === waiting.length ? text : `${quoted} is back in ${all(back.length)}, ${count} of them not saved yet.`;
			};
			return tell(text, "info", { label: "Save all", run: () => void saveAll() }, now);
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

	// Where calls were left behind that is said, with the same way to see them all.
	if (!said.length) void sayWritten();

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

/**
 * Says where scripts and data sources that were moved or renamed are still called by the name they had. A call is a text
 * in SSL: nothing is wrong with it until it runs. Search has both names then, and what is replaced is gone through there.
 */
export async function sayCallsLeft(pairs: readonly Moved[]) {
	const { workspace, project } = snapshot(state);
	if (!workspace) return;
	const epoch = workspaceResetEpoch();
	const called = (path: string) => scriptCallName(relativeInWorkspace(path, workspace), project?.code ?? "");
	const moved: Moved[] = pairs.filter(({ from }) => CODE_FILE.test(from)).map(({ from, to }) => ({ from: called(from), to: called(to) }));
	const folders = pairs.filter(({ from }) => !CODE_FILE.test(from));
	const scripts = ((await backend.files().catch(() => null)) ?? []).filter((path) => CODE_FILE.test(path));
	for (const path of scripts)
		for (const { from, to } of folders) if (isInside(to, path)) moved.push({ from: called(from + path.slice(to.length)), to: called(path) });
	await sayBegunNames(moved, scripts.map(called), epoch);
	const left = callsLeft(moved);
	if (!left || epoch !== workspaceResetEpoch()) return;
	// Put aside as something that is no code, it goes by no name any more; and another file may still go by the old one.
	const aside = pairs.some(({ from, to }) => CODE_FILE.test(from) && !CODE_FILE.test(to));
	const names = new Set(moved.map(({ from }) => from.toLowerCase()));
	const still = scripts.filter((path) => names.has(called(path).toLowerCase()) && !pairs.some(({ from }) => canonical(from) === canonical(path)));
	if (aside || still.length) delete left.replacement;
	const how = { regex: left.regex, wholeWord: true };
	const word = searchPattern(left.query, how);
	const open = new Map([...documents.values()].filter((doc) => isUnsaved(doc.path)).map((doc) => [canonical(doc.path), doc.model.getValue()]));
	const hits = await backend.search(left.query, how).catch(() => []);
	const saved = hits.map((hit) => canonical(hit.path));
	if (epoch !== workspaceResetEpoch()) return;
	const files = new Set(saved.filter((path) => !open.has(path)));
	for (const [path, text] of open) if (((word.lastIndex = 0), word.test(text))) files.add(path);
	if (!files.size) return;
	const one = moved.length === 1;
	notify(
		`${one ? `“${moved[0]!.from}”` : "The old names"} ${one ? "is" : "are"} still written in ${files.size === 1 ? baseName([...files][0]!) : `${hits.length >= SEARCH_LIMIT ? "at least " : ""}${files.size} files`}.${still.length ? ` ${namesSaid(still)} ${still.length === 1 ? "goes" : "go"} by ${one ? "it" : "them"} too.` : left.replacement === undefined ? "" : one ? ` It is “${moved[0]!.to}” now.` : ""}`,
		"info",
		{ label: left.replacement === undefined ? "Show" : "Replace…", run: () => void import("./panels/Search").then(({ searchFor }) => searchFor(left.query, { ...how, ...(left.replacement === undefined ? {} : { replacement: left.replacement }) })) },
	);
}

/**
 * Says where a class's file was renamed and the class in it still has the old name. Which statement names the class is the
 * server's to say (ADR 0003); one that never had its file's name is left as it is.
 */
export async function sayClassLeft(pairs: readonly Moved[]) {
	const stem = (path: string) => baseName(path).replace(/\.[^.]*$/, "");
	const epoch = workspaceResetEpoch();
	/** The text with the class named after its file, or null where there is nothing to change. */
	const namedAnew = async ({ from, to }: Moved): Promise<string | null> => {
		const open = documents.get(canonical(to))?.model;
		const text = open && !open.isDisposed() ? open.getValue() : await backend.read(to).then((file) => (file.binary ? null : file.text), () => null);
		const word = wholeWord(stem(from), stem(to));
		if (text === null || !word.test(text)) return null;
		const named = await session.classStatement(text).catch(() => null);
		if (!named) return null;
		const lines = text.split("\n");
		const at = (place: { line: number; character: number }) => lines.slice(0, place.line).reduce((sum, line) => sum + line.length + 1, 0) + place.character;
		const [start, end] = [at(named.start), at(named.end)];
		const said = text.slice(start, end);
		return word.test(said) ? text.slice(0, start) + said.replace(word, () => stem(to)) + text.slice(end) : null;
	};
	for (const pair of pairs) {
		if (!CODE_FILE.test(pair.from) || !CODE_FILE.test(pair.to) || stem(pair.from) === stem(pair.to) || isPathReadOnly(pair.to)) continue;
		if ((await namedAnew(pair)) === null || epoch !== workspaceResetEpoch()) continue;
		notify(`The class in ${baseName(pair.to)} is still named “${stem(pair.from)}”.`, "info", {
			label: "Rename it too",
			run: () =>
				void (async () => {
					if (epoch !== workspaceResetEpoch()) return;
					await openFile(pair.to, { keep: true });
					// Read anew: something may have been typed there since.
					const anew = await namedAnew(pair);
					if (anew !== null) applyText(canonical(pair.to), anew);
				})(),
		});
	}
}

/** Says where a name begins with a category that no script has any more: what is put together when it runs is no call yet. */
async function sayBegunNames(moved: readonly Moved[], there: readonly string[], epoch: number) {
	const category = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf(".")));
	const kept = new Set(there.map((name) => category(name).toLowerCase()));
	const gone = [...new Set(moved.map(({ from }) => category(from)))].filter((one) => one && !kept.has(one.toLowerCase()));
	if (!gone.length) return;
	const query = begunNames(gone);
	const word = searchPattern(query, { regex: true });
	const texts = new Map([...documents.values()].filter((doc) => isUnsaved(doc.path)).map((doc) => [canonical(doc.path), doc.model.getValue()]));
	const hits = await backend.search(query, { regex: true }).catch(() => []);
	if (epoch !== workspaceResetEpoch()) return;
	const files = new Set(hits.map((hit) => canonical(hit.path)).filter((path) => CODE_FILE.test(path) && !texts.has(path)));
	for (const [path, text] of texts) if (CODE_FILE.test(path) && ((word.lastIndex = 0), word.test(text))) files.add(path);
	if (!files.size) return;
	notify(
		`${gone.map((one) => `“${one}.”`).join(" and ")} ${gone.length === 1 ? "is" : "are"} the beginning of a text in ${namesSaid([...files])}. A name put together there does not follow the rename.`,
		"info",
		{ label: "Show", run: () => void import("./panels/Search").then(({ searchFor }) => searchFor(query, { regex: true })) },
	);
}

/** Every place that has a name, whole, in Search: from there they are gone through, or replaced. */
export function showUses(name: string) {
	void import("./panels/Search").then(({ searchFor }) => searchFor(name, { wholeWord: true }));
}
