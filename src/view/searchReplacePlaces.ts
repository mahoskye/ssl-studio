// Where the matches of a search stand in the files that are written in after it. A moment after the last key such a file is
// searched again, by itself and with the same search, and so is an open one that nothing was found in. Until then its text
// keeps the places, as marks that are not drawn: by them a match that is found again is known for the one it was, so that a
// row taken off the list stays off, and F4 goes on from the row it is at.
import type { SearchHit } from "../shared/protocol";
import { textMark } from "../shared/searchPattern";
import { monaco } from "./editor/monaco";

/** A match as it is listed. It keeps its number for as long as its text stands, wherever that goes. */
export type ListedHit = SearchHit & { id: number };
export type Place = { path: string; line: number; column: number };

export type Search = {
	/** One search has one key: the same search made again goes on with all that was known. */
	key: string;
	/** The marks of the texts that were searched, by file (`textMark`). */
	marks: Readonly<Record<string, string>>;
	/** Makes the same search in the text that one file has now. Null when it cannot be made. */
	look: (path: string) => Promise<{ hits: SearchHit[]; mark?: string } | null>;
	/** The open files that were searched, and the version of the text each had. */
	open: ReadonlyMap<monaco.editor.ITextModel, number>;
	/** The path of the open file with this text, if the search is for it, whether or not it was open then. */
	pathOf: (model: monaco.editor.ITextModel) => string | undefined;
	/** Told what is in a file that was written in: all its matches, in their order. */
	found: (path: string, hits: ListedHit[], mark: string | undefined) => void;
};

/** A match that was found, and where it is now. One whose text is gone is not forgotten: an undo brings back the same one. */
type Known = { hit: ListedHit; line: number; column: number; stands: boolean };
type File = {
	path: string;
	mark?: string;
	known: Known[];
	/** Its text, while the file is open, with a mark for each match. */
	model?: monaco.editor.ITextModel;
	marked: string[];
	letGo?: () => void;
	/** Written in since it was searched. */
	due: boolean;
	timer?: ReturnType<typeof setTimeout>;
	looking?: Promise<void>;
};

/** How long after the last key a file is searched again. As long as in VS Code. */
const PAUSE = 250;

let files = new Map<string, File>();
let search: Search | undefined;
let made: monaco.IDisposable | undefined;
/** Waits in each open file that nothing was found in for something to be typed there. */
let waiting: monaco.IDisposable[] = [];
let lastId = 0;

const uriOf = (path: string) => (path.startsWith("untitled:") ? monaco.Uri.parse(path) : monaco.Uri.file(path));

function grouped<T>(all: readonly T[], by: (each: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const each of all) {
		const group = groups.get(by(each));
		if (group) group.push(each);
		else groups.set(by(each), [each]);
	}
	return groups;
}

/** What was known of a file, by where it is now. In one that is not open and has another text by now nobody knows what became of a place. */
const knownNow = ({ mark, known, model, marked }: File, now?: string): Known[] =>
	known.map((each, i) => {
		const range = model?.getDecorationRange(marked[i]!);
		return range ? { ...each, line: range.startLineNumber, column: range.startColumn } : { ...each, stands: each.stands && mark === now };
	});

/** Tells which of the matches found now were known: the one that has stood there, or for a line that was written anew, as an undo and a move do, the one that stood so in it. */
function sameAgain(known: readonly Known[], found: readonly SearchHit[]): Known[] {
	const standing = new Map(known.filter((each) => each.stands).map((each) => [`${each.line}:${each.column}`, each]));
	const stood = found.map((hit) => standing.get(`${hit.line}:${hit.column}`));
	const again = new Set(stood);
	const rest = grouped(known.filter((each) => !again.has(each)), (each) => each.hit.text);
	const listed = found.map((hit, i): Known => {
		const id = (stood[i] ?? rest.get(hit.text)?.shift())?.hit.id ?? ++lastId;
		return { hit: { ...hit, id }, line: hit.line, column: hit.column, stands: true };
	});
	return [...listed, ...[...rest.values()].flat().map((each) => ({ ...each, stands: false }))];
}
const listedOf = (file: File) => file.known.filter((each) => each.stands).map((each) => each.hit);

function markPlaces(file: File) {
	const options = { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges };
	file.marked = file.model?.deltaDecorations(file.marked, file.known.map(({ hit, line, column, stands }) => ({ range: new monaco.Range(line, column, line, column + (stands ? hit.length : 0)), options }))) ?? [];
}

function writtenIn(file: File) {
	file.due = true;
	clearTimeout(file.timer);
	file.timer = setTimeout(() => void lookIn(file), PAUSE);
}

const lookIn = (file: File) =>
	(file.looking ??= (async () => {
		clearTimeout(file.timer);
		const [asked, model, version] = [search, file.model, file.model?.getVersionId()];
		const now = await asked!.look(file.path).catch(() => null);
		file.looking = undefined;
		if (search !== asked) return;
		// Written in, opened or closed meanwhile: what was found is not what is there.
		if (file.model !== model || model?.getVersionId() !== version) return writtenIn(file);
		file.due = false;
		if (!now) return;
		const listed = file.known.some((each) => each.stands);
		file.known = sameAgain(knownNow(file, now.mark), now.hits);
		file.mark = now.mark;
		markPlaces(file);
		// With nothing found before or now the list is as it was: a long one is not made again for each word typed elsewhere.
		if (listed || now.hits.length) asked!.found(file.path, listedOf(file), now.mark);
	})());

/** The file is open: its text keeps the places. */
function opened(file: File, model: monaco.editor.ITextModel) {
	file.model = model;
	markPlaces(file);
	// Closed with its changes given up, it is written in as well: its text is made that of the file.
	const typed = model.onDidChangeContent(() => writtenIn(file));
	const closed = model.onWillDispose(() => {
		file.known = knownNow(file);
		file.mark = textMark(model.getValue());
		file.letGo!();
	});
	file.letGo = () => {
		typed.dispose();
		closed.dispose();
		if (!model.isDisposed()) model.deltaDecorations(file.marked, []);
		file.model = file.letGo = undefined;
		file.marked = [];
	};
	// Changed on the disk since it was searched, or written in while the search went on.
	if (textMark(model.getValue()) !== file.mark) writtenIn(file);
}

/** Nothing was found in an open file: it is searched again, as the others are, once it is written in, or if it was meanwhile. */
function waitFor(model: monaco.editor.ITextModel, searched = model.getVersionId()) {
	const typedIn = () => {
		const path = search!.pathOf(model);
		if (path === undefined) return;
		typed.dispose();
		const file: File = { path, known: [], marked: [], due: false };
		files.set(model.uri.toString(), file);
		opened(file, model);
	};
	const typed = model.onDidChangeContent(typedIn);
	waiting.push(typed);
	if (model.getVersionId() !== searched) typedIn();
}

/** Follows what a search found in the files that are open, and in those that are opened later. Says what is to be listed. */
export function followMatches(found: readonly SearchHit[], by?: Search): ListedHit[] {
	const before = files;
	const same = Boolean(by) && by!.key === search?.key;
	files = new Map();
	for (const [uri, hits] of grouped(found, (hit) => uriOf(hit.path).toString())) {
		const was = before.get(uri);
		const mark = by?.marks[hits[0]!.path];
		const known = sameAgain(was ? knownNow(was, mark) : [], hits);
		files.set(uri, { path: hits[0]!.path, mark, known: same ? known : known.filter((each) => each.stands), marked: [], due: false });
	}
	for (const [uri, was] of before) {
		if (same && was.known.length && !files.has(uri)) files.set(uri, { path: was.path, known: sameAgain(knownNow(was), []), marked: [], due: false });
		clearTimeout(was.timer);
		was.letGo?.();
	}
	search = by;
	made?.dispose();
	made = by && monaco.editor.onDidCreateModel((model) => {
		const file = files.get(model.uri.toString());
		if (file) opened(file, model);
		else waitFor(model);
	});
	const listed = [...files.values()].flatMap(listedOf);
	for (const file of files.values()) {
		const model = monaco.editor.getModel(uriOf(file.path));
		if (model) opened(file, model);
	}
	for (const typed of waiting) typed.dispose();
	waiting = [];
	if (by) for (const model of monaco.editor.getModels()) if (!files.has(model.uri.toString())) waitFor(model, by.open.get(model));
	return listed;
}

/** Whether a file was written in that has not been searched again yet. */
export const matchesDue = () => [...files.values()].some((file) => file.due);

/** Searches now what was written in, and waits for it. */
export async function matchesNow(): Promise<void> {
	for (let due: File[]; (due = [...files.values()].filter((file) => file.due)).length; ) await Promise.all(due.map(lookIn));
}

/** Where a match stood when its file was searched last, or where that was which is gone since. */
export function placeOfMatch(id: number): Place | undefined {
	for (const file of files.values()) {
		const at = file.known.find(({ hit }) => hit.id === id);
		if (at) return { path: file.path, line: at.line, column: at.column };
	}
}
